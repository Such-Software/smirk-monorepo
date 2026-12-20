import { Fragment } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { api, type WalletState } from '@smirk/core';
import {
  BrowserShell,
  IframeBrowserContent,
  ApprovalScreen,
  formatAmountWithTicker,
  type ApprovalApproval,
  type ApprovalRequest as UiApprovalRequest,
} from '@smirk/ui';
import {
  createWalletHandler,
  type ApprovalRequest as DappApprovalRequest,
} from '@such-software/smirk-dapp-api';
import { store, walletKeystore } from '../singletons';
import { normalizePaymentAmount } from '../format';
import { ensureWasmInit } from '../wasm-init';
import { send } from '../send-handler';
import { claimPublicTip } from '../tip-claim-handler';
import { readBootstrapCache } from '../bootstrap-cache';
import { rememberedBackendAccounts } from '../../backend-accounts';
import { bindDocumentEffect, documentPermissions } from '../../dapp-popup/document-permissions';
import type { BrowserControllerGlobal, IframeBrowserController } from '../browser-controller';
import { chromeStoragePermissionStore, grantEpoch } from '../../background/dapp/permissions';
import { nip05HomeDomain } from '../nip05';
import { getPrivateTransportController } from '../private-transport-controller';
import {
  createInPopupApprovalQueue,
  createLiveWalletProvider,
  createPageRequestBridge,
  executeApproval,
} from '../../dapp-popup';

// ============================================================================
// Browse tab: desktop-only, mounted via globalThis.__smirk_browser__
// ============================================================================


/**
 * BrowseTab wires the embedded-browser controller (provided by the
 * Tauri desktop shell on the `__smirk_browser__` global) to the
 * wallet's dapp surface. Three concerns live here:
 *
 *  1. **Open the browser** (`controller.open()`) and seed a first
 *     tab so the user lands somewhere useful instead of a blank
 *     frame slot.
 *  2. **Wire the page-RPC bridge** so `window.smirk` calls inside
 *     embedded pages route through the same `WalletHandler` the
 *     extension SW uses: full method parity (connect / signMessage
 *     / requestPayment / claimPublicTip). No SW round-trip; the
 *     unlocked wallet stays in this React tree.
 *  3. **Render the approval modal** on top of the browser shell
 *     when a dapp request needs user consent. Single-pending queue:
 *     a second concurrent request gets a deny so the user can't be
 *     tricked into approving the wrong thing.
 *
 * The provider + permission store are reused verbatim from the
 * extension's chrome-shim-backed factories; the chrome-shim turns
 * `chrome.storage.*` into the fixed native snapshot owner, so the same code
 * persists per-origin permissions on desktop.
 *
 * `walletStateRef` lets the approval handler read the latest unlock
 * state at the moment the user clicks Approve (which may be many
 * seconds after the request arrived). A user who locks mid-decision
 * gets a clear "wallet locked" error instead of a stale signature.
 */
type BrowseTabProps = {
  controller: BrowserControllerGlobal;
  walletStateRef: { current: WalletState | null };
};

export function BrowseTab(props: BrowseTabProps) {
  if (getPrivateTransportController()?.restartRequired?.()) {
    return <p role="status" style={{ padding: 16 }}>Browse requires a direct connection. Switch to Direct in Connections and restart Smirk to use it.</p>;
  }
  return <ActiveBrowseTab {...props} />;
}

function ActiveBrowseTab({ controller, walletStateRef }: BrowseTabProps) {
  const requiresEffectGuard=(controller as typeof controller & {requiresEffectGuard?:boolean}).requiresEffectGuard===true || !!(window as Window & {__TAURI_INTERNALS__?:unknown}).__TAURI_INTERNALS__;
  const [opened, setOpened] = useState(false);
  const [pending, setPending] = useState<DappApprovalRequest | null>(null);

  // Approval queue + wallet handler: created once per BrowseTab
  // mount. The queue's listener wiring lives in its own effect
  // below so the React subscriber unsubscribes on unmount.
  const queue = useMemo(() => createInPopupApprovalQueue(), []);

  useEffect(() => queue.subscribe(setPending), [queue]);

  // BrowserShell suspends native placement while approval UI is visible.
  // Resizes and page-load completion cannot raise the page over the wallet.

  useEffect(() => {
    // Desktop uses a LIVE provider that reads `walletStateRef`
    // directly, not the chrome-shim-backed public cache: BrowseTab has
    // direct access to the unlocked wallet in this React tree, so going
    // through a cache adds a stale-read failure mode for no benefit.
    // (This used to cite a second reason, that auto-lock 0 stamped the
    // cache as already expired and made every desktop dapp call return
    // `LOCKED`. That write is fixed, see `dappPublicCacheFor`.) The
    // permission store still uses the chrome-shim: per-origin
    // permissions DO want to persist across wallet locks.
    const provider = createLiveWalletProvider(() => {
      const ws = walletStateRef.current;
      return ws && ws.kind === 'unlocked' ? ws.wallet : null;
    });
    void controller.setPageRequestHandler(async (req) => {
      const nativeEffect=(req as typeof req & {effect?:Readonly<{signal:AbortSignal;commit():Promise<void>}>}).effect;
      if (requiresEffectGuard && !nativeEffect) throw Error('Desktop request authority unavailable.');
      const effect=nativeEffect?bindDocumentEffect(nativeEffect,()=>({url:api.getBaseUrl(),generation:api.getBackendGeneration(),style:api.getWalletApiStyle(),wallet:walletStateRef.current?.kind==='unlocked'?walletStateRef.current.wallet:null,walletGeneration:walletStateRef.current?.kind==='unlocked'?walletKeystore.captureSessionGeneration():null})):undefined;
      const permissions = chromeStoragePermissionStore(await grantEpoch());
      const guardedPermissions = effect ? documentPermissions(permissions,()=>effect.commit()) : permissions;
      const dispatch=createWalletHandler({provider,permissions:guardedPermissions,approval:effect?queue.handlerFor(effect):queue.handler,...(effect?{commitEffect:()=>effect.commit()}:{})});
      return createPageRequestBridge(dispatch)(req);
    });

    let cancelled = false;
    void controller.open().then(() => {
      if (cancelled) return;
      setOpened(true);
      void controller
        .listTabs()
        .then((tabs) => {
          if (cancelled) return;
          if (tabs.length === 0) {
            // The configured instance's own domain, not ours. Opening
            // smirk.cash by default sends a self-hoster's users to a site
            // their operator does not run.
            void controller.newTab(`https://${nip05HomeDomain()}`);
          }
        })
        .catch(() => undefined);
    });
    return () => {
      cancelled = true;
      // Unregister the page-request handler on unmount so a
      // re-mounted BrowseTab (different controller instance, or
      // simply hot-reload during dev) doesn't end up with a stale
      // listener pointing at a dead React tree.
      void controller.setPageRequestHandler(null);
      // Leave the controller's tabs OPEN across mounts so navigation
      // state persists when the user toggles back to Home and back
      // to Browse.
    };
  }, [controller, queue]);

  const handleApprove = async (approval: ApprovalApproval) => {
    if (!pending) return;
    // Convert the dapp's human decimal amount to atomic units once (wallet owns the
    // per-asset decimals). A malformed amount surfaces on the ApprovalScreen.
    const { request, amountError } = normalizePaymentAmount(pending);
    if (amountError) throw new Error(amountError);
    if (!queue.claimExecution(pending)) return;
    const ws = walletStateRef.current;
    if (!ws || ws.kind !== 'unlocked') {
      // Wallet locked between request arrival and approve click.
      // Resolve as denied so the page sees USER_REJECTED rather
      // than hanging on the modal that just disappeared.
      queue.resolveRequest(pending,{ approved: false });
      return;
    }
    try {
      const effect=queue.guardFor(pending);
      if (requiresEffectGuard && !effect) throw Error('Desktop request authority unavailable.');
      const freeze=(value:any):any=>{if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
      const result = await executeApproval(freeze(request), freeze(structuredClone(approval)), {
        wallet: ws.wallet,
        ...(effect?{commitEffect:()=>effect.commit(),effectSignal:effect.signal}:{}),
        authorizeOperation,
        assertOperationSession,
        ensureWasmInit,
        send,
        claimPublicTip,
        // Only the sign-in cached for the backend this window points at.
        readBootstrapCache: (fingerprint) => readBootstrapCache(fingerprint, api.getBaseUrl()),
        knownBackends: rememberedBackendAccounts,
        api,
        loadState: () => store.load(),
        updateState: (m) => store.update(m),
      });
      if (approval.kind !== 'requestPayment' && approval.kind !== 'claimPublicTip') assertOperationSession(ws.wallet);
      queue.resolveRequest(pending,result);
    } catch (e) {
      console.error('[BrowseTab] executeApproval threw:', e);
      queue.resolveRequest(pending,{ approved: false });
    }
  };

  const handleDeny = () => {
    if(pending)queue.resolveRequest(pending,{ approved: false });
  };

  // BrowserShell must render UNWRAPPED so its content-frame
  // `getBoundingClientRect` returns the same rect the parent
  // AppShell gave it; any extra flex/grid wrapper collapses the
  // measured slot and the embedded WebviewWindow ends up
  // positioned over a zero-size area (i.e. invisible).
  //
  // The approval modal renders as a sibling at `position: fixed`,
  // overlaying the entire wallet window (sidebar included). That's
  // intentional: while a dapp approval is pending, the only
  // sensible actions are Approve / Deny / close-wallet; letting
  // the user click the Home tab and forget the request open is a
  // worse UX.
  // When the controller advertises `inlineMode` (currently the
  // `IframeBrowserController` used on Linux desktop), pass an
  // `IframeBrowserContent` into `BrowserShell`'s frame slot so the
  // iframe elements live inside the React tree. For native-WebView
  // controllers (Tauri WebviewWindow on macOS / Windows) the slot
  // stays empty and the controller overlays its own native window
  // via `setFrameRect`. Same component for both: only the slot
  // content differs.
  const isInlineController =
    (controller as { inlineMode?: boolean }).inlineMode === true;
  const slotContent = isInlineController ? (
    <IframeBrowserContent
      controller={controller as unknown as IframeBrowserController}
    />
  ) : null;

  return (
    <Fragment>
      {!opened ? (
        <div style={{ padding: 24, textAlign: 'center', opacity: 0.6 }}>
          Loading browser…
        </div>
      ) : (
        <BrowserShell controller={controller} slotContent={slotContent} frameVisible={!pending} />
      )}
      {pending && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
          }}
          role="dialog"
          aria-modal="true"
        >
          <div
            style={{
              maxWidth: 420,
              width: '90%',
              maxHeight: '90%',
              overflow: 'auto',
              background: 'var(--smirk-bg)',
              border: '1px solid var(--smirk-border)',
              borderRadius: 8,
            }}
          >
            <ApprovalScreen
              request={normalizePaymentAmount(pending).request as unknown as UiApprovalRequest}
              onApprove={handleApprove}
              onDeny={handleDeny}
              formatAmount={(asset, atomic) => {
                try {
                  return formatAmountWithTicker(BigInt(atomic), asset);
                } catch {
                  return atomic;
                }
              }}
            />
          </div>
        </div>
      )}
    </Fragment>
  );
}
import { authorizeOperation, assertOperationSession } from '../operation-auth';
