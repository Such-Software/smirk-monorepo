import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { api, WalletLockedError, type WalletState } from '@smirk/core';
import {
  applyTheme,
  defaultTheme,
  getTheme,
  formatAmountWithTicker,
  LockScreen,
  ApprovalScreen,
  type ApprovalApproval,
  type ApprovalRequest as UiApprovalRequest,
} from '@smirk/ui';
import type { ApprovalResult as DappApprovalResult } from '@such-software/smirk-dapp-api';
import { store, walletKeystore, sessionStorage } from '../singletons';
import { subscribeWalletLock } from '../session-lock';
import { normalizePaymentAmount } from '../format';
import { tryRestoreSessionCache, writeSessionCache } from '../session-cache';
import { tryRestoreFlowGrace, startFlowGrace, clearFlowGrace, scopeOf, flowGraceSeconds } from '../flow-grace';
import { dappPublicCacheFor } from '../dapp-public-cache';
import { readBootstrapCache } from '../bootstrap-cache';
import { rememberedBackendAccounts } from '../../backend-accounts';
import { ensureWasmInit } from '../wasm-init';
import { send } from '../send-handler';
import { claimPublicTip } from '../tip-claim-handler';
import { approvalPopupBridge, type PendingApproval } from '../../background/dapp/approval';
import { writeDappPublicCache, clearDappPublicCache } from '../../background/dapp/provider';
import { executeApproval } from '../../dapp-popup';

interface ApprovalAppProps {
  approvalId: string;
}

export function ApprovalApp({ approvalId }: ApprovalAppProps) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const previous = root.getAttribute('data-surface');
    root.setAttribute('data-surface', 'approval');
    return () => {
      if (root.getAttribute('data-surface') !== 'approval') return;
      if (previous === null) root.removeAttribute('data-surface');
      else root.setAttribute('data-surface', previous);
    };
  }, []);
  const [walletState, setWalletState] = useState<WalletState | null>(null);
  const [pending, setPending] = useState<PendingApproval | null>(null);
  const [missing, setMissing] = useState(false);
  const payment = useRef<Promise<DappApprovalResult> | null>(null);
  const paymentLifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    paymentLifetime.current = controller;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const abort = () => controller.abort();
    window.addEventListener('pagehide', abort, { once: true });
    void approvalPopupBridge.readPending(approvalId).then((record) => {
      if (record?.request.kind !== 'requestPayment' || controller.signal.aborted) return;
      const stopAt = (record.paymentDeadline ?? record.createdAt) + 30_000;
      // Keep the original MV3 reply channel active while this user-initiated
      // payment is awaiting an answer from the browser or wallet.
      const ping = () => {
        if (Date.now() >= stopAt) clearInterval(heartbeat);
        else void chrome.runtime.sendMessage({ type: 'PING' }).catch(() => {});
      };
      heartbeat = setInterval(ping, 15_000);
      ping();
    }).catch(() => {});
    return () => {
      abort();
      window.removeEventListener('pagehide', abort);
      clearInterval(heartbeat);
    };
  }, [approvalId]);

  // Mirror the main App's theme bootstrap; without this the
  // approval popup renders with NO `--smirk-*` CSS variables set,
  // so ApprovalScreen's themed colors (asset-chip background,
  // origin text contrast, etc.) all fall back to "undefined" and
  // the popup looks like an unstyled white-on-black mess (the
  // exact bug shown in the connect-prompt screenshot).
  useEffect(() => {
    const apply = (themeId: string) => {
      applyTheme(getTheme(themeId) ?? defaultTheme);
    };
    void store.load().then((s) => apply(s.ui.theme ?? 'default'));
    return store.subscribe((s) => apply(s.ui.theme ?? 'default'));
  }, []);

  const refresh = async (): Promise<WalletState> => {
    const p = await approvalPopupBridge.readPending(approvalId);
    // The sign-in flow grace serves only a request from the site and tab
    // that unlocked it; it is tried before the general session cache, which
    // is empty under "lock every time".
    if (p) await tryRestoreFlowGrace(scopeOf(p.request.origin));
    await tryRestoreSessionCache();
    const ks = await walletKeystore.getState();
    setWalletState(ks);
    if (!p) {
      // SW already cleaned it up (race), or never wrote it. Show
      // "no longer valid" and close shortly.
      setMissing(true);
      return ks;
    }
    setPending(p);
    return ks;
  };

  useEffect(() => {
    // A lock in any wallet window (Lock, Settings, auto-lock) ends this
    // window's session too, so the next tap asks for the password.
    const unsubscribe = subscribeWalletLock(walletKeystore, sessionStorage, async () => {
      await refresh();
    });
    void refresh();
    return unsubscribe;
  }, []);

  // A restored session (sign-in flow grace or auto-lock cache) keeps its
  // original deadline, which the keystore enforces. Lock at that moment, as
  // the main popup does, so the window shows the password screen instead of
  // failing the next Approve with "Wallet is locked". Local only: the flow
  // grace belongs to this window, and every other window arms its own timer
  // for the shared auto-lock deadline.
  useEffect(() => {
    if (walletState?.kind !== 'unlocked') return;
    const expiry = walletState.wallet.sessionExpiresAtMs;
    if (expiry === undefined) return;
    const timer = setTimeout(() => {
      void walletKeystore.lock().then(refresh);
    }, Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [walletState]);

  // Cache public material on unlock just like the main app does, so
  // the SW provider stays consistent even if the user first unlocked
  // inside an approval flow. Threads `autoLockMinutes` through so
  // the SW provider's session-expiry check works (Finding 13).
  useEffect(() => {
    if (walletState?.kind === 'unlocked') {
      let active = true;
      const wallet = walletState.wallet;
      const ready = wallet.mnemonic && !wallet.sessionSecrets?.grin ? ensureWasmInit() : Promise.resolve();
      void Promise.all([store.load(), ready]).then(async ([s]) => {
        if (!active || walletKeystore.getUnlocked() !== wallet) return;
        await writeDappPublicCache(dappPublicCacheFor(wallet, s.ui.autoLockMinutes ?? 0));
      }).catch(async () => { if (active) await clearDappPublicCache(); });
      return () => { active = false; };
    }
  }, [walletState]);

  if (missing) {
    return (
      <div style={{ padding: 24, textAlign: 'center', opacity: 0.7 }}>
        This approval is no longer valid.
        <div style={{ marginTop: 12 }}>
          <button onClick={() => window.close()} style={{ padding: '6px 12px' }}>
            Close
          </button>
        </div>
      </div>
    );
  }

  if (!walletState || !pending) {
    return (
      <div style={{ padding: 24, textAlign: 'center', opacity: 0.6 }}>Loading…</div>
    );
  }

  if (walletState.kind === 'empty') {
    return (
      <div style={{ padding: 24, textAlign: 'center', opacity: 0.7 }}>
        No wallet — open Smirk to create one, then approve again.
        <div style={{ marginTop: 12 }}>
          <button onClick={() => window.close()} style={{ padding: '6px 12px' }}>
            Close
          </button>
        </div>
      </div>
    );
  }

  if (walletState.kind === 'locked') {
    return (
      <LockScreen
        iconUrl={chrome.runtime.getURL('icons/icon-128.png')}
        onUnlock={async (password) => {
          const wallet = await walletKeystore.unlock(password);
          const ui = (await store.load()).ui;
          const minutes = ui.autoLockMinutes ?? 0;
          await writeSessionCache(wallet, minutes);
          // "Lock every time": let the rest of this site's flow in this tab
          // reuse the unlock for a short, fixed window (see flow-grace.ts).
          const scope = scopeOf(pending?.request.origin);
          if (scope) {
            await startFlowGrace(wallet, scope, minutes, flowGraceSeconds(ui.dappFlowGraceSeconds)).catch((e) => {
              console.warn('[smirk] sign-in flow grace not started:', e);
            });
          }
          // No legacy m/44' sweep convergence here. Its reads need a session
          // token and this window does not sign in at unlock, so it only ever
          // sent refused reads; the main window converges after its own
          // password unlock signs in.
          await refresh();
        }}
      />
    );
  }

  const wallet = walletState.wallet;

  // Dapps quote a human decimal amount (e.g. "9" WOW); the wallet converts it to
  // atomic units ONCE here (it owns each asset's decimals), so the confirmation
  // display and the executed tx agree and `BigInt()` never chokes on a decimal.
  const { request, amountError } = normalizePaymentAmount(pending.request);

  // atomic units -> "9 WOW" for the confirmation; robust if a value is malformed.
  const formatAmount = (asset: string, atomic: string): string => {
    try {
      return formatAmountWithTicker(BigInt(atomic), asset);
    } catch {
      return atomic;
    }
  };

  const finish = async (result: DappApprovalResult) => {
    await approvalPopupBridge.writeResult(approvalId, result);
    // Give the SW a tick to pick up the storage change before the
    // window disappears: chrome.storage.onChanged fires async.
    setTimeout(() => window.close(), 50);
  };

  const handleApprove = async (approval: ApprovalApproval) => {
    // A malformed dapp amount is surfaced here (ApprovalScreen shows the error and
    // stays open) instead of proceeding with a bad payment.
    if (amountError) throw new Error(amountError);
    // Delegate to the shared executor used by every wallet-foreground
    // approval surface (extension popup window AND Tauri desktop's
    // BrowseTab modal). The executor calls `ensureWasmInit()` itself,
    // computes signatures with the unlocked wallet, performs payments
    // / claims, and returns the result envelope to pass back to the
    // SW via `approvalPopupBridge.writeResult`.
    const lifetime = paymentLifetime.current;
    if (approval.kind === 'requestPayment' && (!lifetime || lifetime.signal.aborted)) {
      throw Error('This payment approval is no longer active.');
    }
    const execute = () => executeApproval(request, approval, {
      wallet,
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
      ...(approval.kind === 'requestPayment' && lifetime ? {
        commitEffect: async () => { await approvalPopupBridge.assertPaymentActive(approvalId); },
        beforePaymentBroadcast: () => approvalPopupBridge.beginPayment(approvalId),
        effectSignal: lifetime.signal,
      } : {}),
    });
    let result: DappApprovalResult;
    try {
      if (approval.kind === 'requestPayment') {
        // A failed reply write can be retried without invoking send again.
        payment.current ??= execute().catch((error: unknown) => {
          if (error instanceof WalletLockedError) throw error;
          return { kind: 'requestPayment', approved: true,
            result: { success: false, error: error instanceof Error ? error.message : 'Payment could not start.' } };
        });
        result = await payment.current;
      } else {
        result = await execute();
      }
      if (approval.kind !== 'requestPayment' && approval.kind !== 'claimPublicTip') assertOperationSession(wallet);
    } catch (e) {
      if (!(e instanceof WalletLockedError)) throw e;
      if (approval.kind === 'requestPayment') payment.current = null;
      // The session ended between render and tap (deadline passed while the
      // timer was throttled, or another window locked). Every session check
      // precedes a broadcast, so nothing went out and no result is written:
      // re-render, which asks for the password and then returns to this same
      // request. A session restored meanwhile is not a fresh unlock, so the
      // user taps Approve again rather than this attempt signing with it.
      const next = await refresh();
      if (next.kind === 'unlocked') throw new Error('The wallet session changed. Tap Approve again.');
      return;
    }
    await finish(result);
  };

  // Translate the dapp-api ApprovalRequest into the UI's shape. They
  // line up 1:1 by design; this is just a name-spaced cast that
  // keeps the UI package decoupled from the protocol package.
  const uiRequest = request as unknown as UiApprovalRequest;

  return (
    <ApprovalScreen
      request={uiRequest}
      onApprove={handleApprove}
      onDeny={() => {
        // A denied step ends the flow: the next request asks for the password.
        const result = payment.current ?? Promise.resolve({ approved: false } as const);
        void clearFlowGrace().catch(() => {}).then(() => result).then(finish).catch(() => {});
      }}
      formatAmount={formatAmount}
    />
  );
}
import { authorizeOperation, assertOperationSession } from '../operation-auth';
