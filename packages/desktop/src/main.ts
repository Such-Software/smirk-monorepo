/**
 * Smirk Wallet desktop entry point.
 *
 * Install order is load-bearing:
 *  1. Install `chrome.*` shim FIRST: the popup's module top-level
 *     code calls `chrome.storage.local.get(...)` etc. at import time,
 *     so a `chrome` global must already exist before we dynamic-import
 *     the popup module.
 *  2. Install the embedded-browser controller on
 *     `globalThis.__smirk_browser__`. The popup's BottomNav surfaces
 *     a Browse tab only when this global is present, which keeps
 *     the extension build's UI untouched.
 *  3. Install native HTTP for swaps and, when the user chose Tor, the
 *     private transport (before any backend request), then dynamic-import
 *     the popup.
 *     This runs the popup's mount logic
 *     against our shimmed globals; the wallet UI takes over from
 *     there.
 *
 * No code-splitting in this entry: keep it under 100 LOC so a future
 * reader can follow the hand-off in one read.
 */

// FIRST: libraries read the global WebSocket when their modules load, so
// the switchable one must be in place before anything else is imported.
import './websocket-switch';
import './wallet-fetch-install';
import { getPageApiInjectionScript } from '@such-software/smirk-dapp-api';
import {
  IframeBrowserController,
  type DappBrowserController,
} from '@smirk/dapp-browser';

import { installChromeShim } from './chrome-shim';
import {currentOrdinaryLeaderAdmission,currentHistoricalLeaderSupport} from '../../core/dist/internal/native-ordinary-leader-admission.js';
import {currentOrdinaryFollowerAdmission,currentHistoricalFollowerSupport} from '../../core/dist/internal/native-ordinary-follower-admission.js';
import {currentOrdinaryReverseMakerAdmission,currentHistoricalReverseMakerSupport,currentOrdinaryReverseRequesterAdmission,currentHistoricalReverseRequesterSupport} from '../../core/dist/internal/native-ordinary-reverse-admission.js';
import {initializeOrdinaryLeaderPlatform} from './native-ordinary-leader-platform';
import { installDesktopLocalSwaps } from './local-swaps';
import type { BrowserStatusController } from '../../extension/src/popup/browser-status-settings';
import { installDesktopHttp } from './native-http';
import { Channel, invoke } from '@tauri-apps/api/core';
import { installEigenOrder, type EigenOrderReport, type OrderInvoke } from '../../extension/src/popup/eigenswap-regtest-panel';
import { getIdentifier } from '@tauri-apps/api/app';
import { installEigenResume } from '../../extension/src/popup/eigenswap-checkpoint';
import { installEigenSetup } from '../../extension/src/popup/eigenswap-setup';
import { installEigenQuoteReader, type EigenQuote } from '../../extension/src/popup/eigenswap-quote-panel';
import { installDeskWriter } from '../../extension/src/popup/desk-status';
import { installEigenCheckpointReader } from '../../extension/src/popup/eigenswap-checkpoint';
import { api } from '@smirk/core';
import { createDesktopEgress } from './private-egress';
import { chromeChoiceStore, installPrivateTransport } from './private-transport';
import { showStartupError, type StartupStage } from './startup-error';
import {
  TauriBrowserController,
  TAURI_DAPP_RPC_EVENT,
} from './dapp/tauri-browser-controller';

installChromeShim();

/**
 * Linux desktop uses an iframe-backed controller; macOS / Windows
 * use the native Tauri WebviewWindow path. The split exists because
 * WebKitGTK on X11 loses its compositor surface on parent-window
 * resize (tauri-apps/tauri#7537, tauri-apps/wry#1727), leaving the
 * embedded WebView black until the tab is destroyed. WKWebView
 * (macOS) and WebView2 (Windows) don't have this failure mode, so
 * they keep the canonical "native WebView per tab" architecture
 * that other wallets (MetaMask, Phantom) use on mobile.
 *
 * `navigator.userAgent` is the runtime platform signal at hand;
 * Tauri's `os` plugin would be cleaner but pulls in another command
 * roundtrip + capability. The UA-string check is fine here because
 * we run in our own WebView; UA spoofing isn't a threat surface.
 */
function isLinuxDesktop(): boolean {
  return /\bLinux\b/i.test(navigator.userAgent);
}

async function installTauriController(): Promise<TauriBrowserController> {
  const controller = new TauriBrowserController();
  try {
    const script = getPageApiInjectionScript({
      transport: { kind: 'tauri', event: TAURI_DAPP_RPC_EVENT },
    });
    await controller.setInitScripts([script]);
  } catch {
    console.warn('[smirk-desktop] Browser wallet provider could not be installed.');
  }
  return controller;
}

function installIframeController(): IframeBrowserController {
  // Linux has browsing only. The opaque iframe cannot expose a wallet provider.
  return new IframeBrowserController({ homeUrl: 'https://smirk.cash', browsingOnly: true });
}

async function installBrowserController(): Promise<void> {
  const controller: DappBrowserController = isLinuxDesktop()
    ? installIframeController()
    : await installTauriController();
  (globalThis as { __smirk_browser__?: DappBrowserController }).__smirk_browser__ =
    controller;
}

// The popup lives in `@smirk/extension`. Vite resolves the workspace
// alias to its source `index.tsx`, which mounts the wallet via
// `render(<App />, root)` at module evaluation. Catch any throw so
// we can show a recovery hint instead of a blank window.
async function boot(): Promise<void> {
  const startupMessage = document.getElementById('desktop-startup');
  let stage: StartupStage = 'native HTTP';
  try {
    installDesktopHttp();
    // Before the wallet's first backend request: a user who chose Tor gets
    // it back now, and nothing goes out directly meanwhile. A build without
    // the native plugin installs nothing.
    stage = 'private transport';
    const transport = await installPrivateTransport(api, chromeChoiceStore(), undefined, undefined, createDesktopEgress(document), choice => {
      if (startupMessage) startupMessage.textContent = choice.mode === 'managed'
        ? 'Connecting to Tor…' : 'Connecting to your local Tor proxy…';
    });
    if (startupMessage) startupMessage.textContent = 'Opening Smirk…';
    (globalThis as { __smirk_private_transport_startup__?: typeof transport }).__smirk_private_transport_startup__ = transport;
    (globalThis as { __smirk_browser_status__?: BrowserStatusController }).__smirk_browser_status__ = {
      enabled: () => invoke('plugin:browser-status|enabled'),
      set: choice => invoke('plugin:browser-status|set', { choice }),
      readEnabled: () => invoke('plugin:browser-status|read_enabled'),
      allowRead: allow => invoke('plugin:browser-status|allow_read', { allow }),
      customRegistration: !/Win/i.test(navigator.platform),
    };
    installDeskWriter(snapshot => invoke<void>('smirk_publish_desk_status', { snapshot }));
    installEigenCheckpointReader(async request => {
      try { return await invoke('smirk_eigenswap_checkpoint', request); }
      catch (e) {
        const code = e && typeof e === 'object' && 'cause' in e ? e.cause : null;
        throw Error(code === 'eigenswap-checkpoint-already-present'
          ? 'A different checkpoint is already saved for this swap.'
          : 'The checkpoint could not be verified for this wallet. Reopen the wallet and check the file.');
      }
    }, /Mac/i.test(navigator.platform) ? async (action, fingerprint) => {
      try { return await invoke('smirk_eigenswap_backup_folder', { action, fingerprint }); }
      catch (error) {
        if (action === 'choose' && error && typeof error === 'object' &&
            'cause' in error && error.cause === 'backup-folder-canceled') {
          return invoke('smirk_eigenswap_backup_folder', { action: 'status', fingerprint });
        }
        throw Error('Could not access the backup folder. Check its permissions or choose another folder.');
      }
    } : undefined);
    stage = 'browser services';
    await installBrowserController();
    await installDesktopLocalSwaps();
    if (transport !== 'absent') {
      const walletProduct=await getIdentifier();
      if(walletProduct==='cash.smirk.wallet'||walletProduct==='cash.smirk.wallet.eigen-regtest') {
        const authentication=()=>{
          const token=api.getAccessToken();
          if(!token) throw Error('Unlock this wallet and connect to its backend.');
          return {base:api.getBaseUrl(),token};
        };
        installEigenResume((fingerprint,id,key,sweepApproval)=>invoke('plugin:private-transport|eigen_resume',{fingerprint,id,key,sweepApproval,...authentication()}));
        installEigenSetup(async(order,handle)=>{
        type Request=Parameters<typeof handle>[0];
        const signer=new Channel<{nonce:string;request:Request}>();
        signer.onmessage=async({nonce,request})=>{
          let sent=false;
          const reply=async(value:unknown)=>{
            if(sent)throw Error('The setup response was already sent.');
            sent=true;await invoke('plugin:private-transport|eigen_setup_reply',{nonce,value});
          };
          try {await handle(request,reply);}
          catch {if(!sent)await reply(null).catch(()=>{});}
        };
        return invoke('plugin:private-transport|eigen_setup',{order:{...order,...authentication()},signer});
      },walletProduct==='cash.smirk.wallet'?'Mainnet':'Regtest');
      }
      installEigenQuoteReader((address, peer) =>
        invoke<EigenQuote>('plugin:private-transport|eigen_quote', { address, peer }));
    }
    // Failed runtime metadata leaves native authoring closed; ordinary wallet startup still works.
    try{if(currentOrdinaryLeaderAdmission('desktop')||currentHistoricalLeaderSupport('desktop')||currentOrdinaryFollowerAdmission('desktop')||currentHistoricalFollowerSupport('desktop')||currentOrdinaryReverseMakerAdmission('desktop')||currentHistoricalReverseMakerSupport('desktop')||currentOrdinaryReverseRequesterAdmission('desktop')||currentHistoricalReverseRequesterSupport('desktop'))await initializeOrdinaryLeaderPlatform();}catch{/* Source/platform admission remains unavailable. */}
    const eigenOrder: OrderInvoke = async (request, sign, makerSign) => {
      const command = 'plugin:eigen-regtest|order';
      if (makerSign) {
        const signer = new Channel<{nonce:string; request:Parameters<typeof makerSign>[0]}>();
        signer.onmessage = async ({nonce, request: challenge}) => {
          let response: Uint8Array | undefined;
          try {
            response = await makerSign(challenge);
            const {bytesToHex} = await import('@noble/hashes/utils');
            await invoke(command, {request:{action:'maker-response', nonce, wire:bytesToHex(response)}});
          } catch {
            await invoke(command, {request:{action:'maker-response', nonce, wire:''}}).catch(() => {});
          } finally { response?.fill(0); }
        };
        return invoke<EigenOrderReport>(command, {request,signer});
      }
      if (!sign) return invoke<EigenOrderReport>(command, { request });
      const signer = new Channel<{nonce: string; request: Parameters<typeof sign>[0]}>();
      signer.onmessage = ({nonce,request: funding}) => {
        let wire = '';
        try { wire = sign(funding); } catch { /* An empty response refuses this signature. */ }
        void invoke(command, {request:{action:'funding-signature', nonce, wire}}).catch(() => {});
      };
      return invoke<EigenOrderReport>(command, {request,signer});
    };
    await eigenOrder({ action: 'available' }).then(
      () => installEigenOrder(eigenOrder),
      () => { /* Private-chain test builds alone install the order panel. */ },
    );
    stage = 'wallet interface';
    await import('@smirk/extension/popup');
    if (/Mac|Linux|Win/i.test(navigator.platform)) {
      void import('./keyless-signer-platform').then(m => m.installKeylessSigner()).catch(() => {});
    }
  } catch {
    console.error(`[smirk-desktop] Startup failed at ${stage}.`);
    const root = document.getElementById('root');
    if (root) showStartupError(root, stage);
  } finally {
    startupMessage?.remove();
  }
}

void boot();
