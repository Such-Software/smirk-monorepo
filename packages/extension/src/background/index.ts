/**
 * Smirk background service worker.
 *
 * Four jobs:
 *   1. The dapp bridge: relays `window.smirk` calls from content
 *      scripts into the `@such-software/smirk-dapp-api` wallet-handler, which
 *      checks permissions and opens approval popups as needed.
 *   2. Generic service-worker commands (`PING`), which share the message
 *      channel with the dapp bridge but never overlap: the dispatcher filters
 *      by message discriminator and the PING listener is registered first so
 *      it is never starved.
 *   3. The jobs coordinator: the background job system (PoW solve, swap
 *      polls), over message + Port listeners.
 *   4. The DM watcher: an alarm-driven poll of the Nostr relay for encrypted
 *      gift-wraps, raising notifications. No key here; the popup decrypts.
 *
 * MV3 service workers can't statically import WASM; `@smirk/wasm`
 * imports must stay dynamic (`await import('@smirk/wasm')`). When
 * the SW grows crypto-using flows that don't go through the popup,
 * follow that pattern.
 */

import { installLinkedSocketWorker } from '../linked-sockets';
import { api, CORE_PACKAGE_VERSION } from '@smirk/core';

import { restoreLinkedEgress } from '../linked-egress';
import { bootBackendSelection } from '../backend-boot';
import { installDappBridge } from './dapp/dispatch';
import { clearDappPublicCache } from './dapp/provider';
import { installDmWatcher } from './dm-watch';
import {installSwapReminders} from './swap-reminders';
import { installJobsCoordinator } from './jobs/coordinator';

// Point the API at the configured backend: build default → durable user
// selection → re-applied on a cross-context switch. See backend-boot.ts.
installLinkedSocketWorker();
void bootBackendSelection();

// Diagnostic breadcrumbs at SW startup + install. `console.debug`
// keeps these out of the default extension console view; developers
// debugging the service worker see them with "Verbose" enabled.
console.debug('[smirk] background worker starting', {
  core: CORE_PACKAGE_VERSION,
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'update') void restoreLinkedEgress().catch(() => console.warn('[smirk] Could not restore desktop link network isolation.'));
  console.debug('[smirk] installed; api base:', (api as unknown as { baseUrl: string }).baseUrl);

  // Open setup in a tab on a fresh install, never on update or on a browser
  // profile sync. Onboarding cannot run in the action popup: the browser
  // destroys it on blur, and the recovery phrase is held in memory only, so a
  // user who steps away to write the phrase down comes back to a rebuilt popup
  // and a second, different seed. See popup/onboarding-surface.ts.
  if (details.reason !== 'install') return;
  void chrome.tabs
    ?.create({ url: `${chrome.runtime.getURL('popup.html')}?ctx=tab`, active: true })
    .catch((e: unknown) => {
      // Not fatal: the popup shows a hand-off card that opens the same tab.
      console.debug('[smirk] could not open the setup tab:', e);
    });
});

// A browser restart means there is no unlocked popup session, by definition:
// the keys live in `chrome.storage.session`, which the browser drops on exit.
// The dapp public cache lives in `chrome.storage.local` and therefore does
// survive, so clear it here. Without this, an entry written under the default
// auto-lock of 0 (which carries no `sessionExpiresAtMs`, see provider.ts) would
// outlive the restart and report `isUnlocked: true` to a previously-connected
// origin, handing it the user's addresses and npub before any unlock.
chrome.runtime.onStartup.addListener(() => {
  void restoreLinkedEgress().catch(() => console.warn('[smirk] Could not restore desktop link network isolation.'));
  void clearDappPublicCache().catch((e: unknown) => {
    console.debug('[smirk] startup cache clear failed:', e);
  });
});

// PING listener: registered FIRST so the dapp bridge's
// `return true` (keep-channel-open) semantics never starve the
// synchronous PING reply. Order matters here: Chrome calls
// listeners in registration order and stops at the first one that
// returns truthy.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'PING') {
    sendResponse({ ok: true, core: CORE_PACKAGE_VERSION });
    return true;
  }
  // Not a PING: fall through to other listeners (the dapp bridge).
  return false;
});

installDappBridge();

// Jobs coordinator: drives the background job system (PoW solve,
// future Grin finalize, swap polls, etc.). Installs message + Port
// listeners; no synchronous side effects until a popup connects.
installJobsCoordinator();

// Background DM delivery: alarm-driven poll of the Nostr relay for encrypted
// gift-wraps (+ notifications). No key here; the popup decrypts. No-op until the
// popup sets a watch config on unlock.
installDmWatcher();

// Public snapshots only; dormant until the owner explicitly enables reminders.
installSwapReminders();
