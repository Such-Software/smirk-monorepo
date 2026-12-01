/**
 * Popup-wide singletons: the persistent stores + router the whole popup shares.
 * Extracted from index.tsx so route components can import them directly instead of
 * reaching back into the entry point (which would be a circular import). One
 * instance each, created at module load.
 */

import {
  ChromeLocalStorage,
  ChromeSessionStorage,
  SessionStateStore,
  DEFAULT_SESSION_STATE,
  RouteController,
  WalletKeystore,
} from '@smirk/core';

/** Durable UI/session state in `chrome.storage.local`. Holds no secrets: only
 *  view state + wizard form fields (recipient/amount), which aren't
 *  privacy-regressing if persisted. */
export const storage = new ChromeLocalStorage();
import { UiDraftStore } from './ui-drafts';
export const IS_DESKTOP = chrome.runtime?.id === 'smirk-desktop';
export const DESKTOP_AUTO_LOCK_MINUTES = 5;
export const store = new SessionStateStore(storage, undefined, undefined, IS_DESKTOP ? {
  ...DEFAULT_SESSION_STATE,
  ui: { ...DEFAULT_SESSION_STATE.ui, autoLockMinutes: DESKTOP_AUTO_LOCK_MINUTES },
} : undefined);
export const router = new RouteController(store);

/**
 * Persistent encrypted-keystore storage in `chrome.storage.local`: survives
 * browser restart, NEVER holds plaintext seed material (the seed is
 * XChaCha20-Poly1305 encrypted under a PBKDF2-stretched password before write).
 * Each wallet window owns its live keystore. Reopening restores complete scoped
 * keys from the optional grace-period cache until its original deadline. A
 * background-worker restart does not change an open window's unlock state.
 */
export const walletKeystore = new WalletKeystore(storage);

/** Ephemeral `chrome.storage.session` cache (cleared on browser close): the
 *  balance snapshots and complete scoped-key grace-period caches live here. */
export const sessionStorage = new ChromeSessionStorage();

/** Form drafts that survive the popup closing on blur. Cleared on lock. See ui-drafts.ts. */
export const uiDrafts = new UiDraftStore(sessionStorage);

/** Fixed custodian composition; callers cannot substitute a per-send sink. */
export const ltcSpendLedger = Object.freeze({
  begin: (wallet: Parameters<WalletKeystore['beginLtcSpend']>[0]) => walletKeystore.beginLtcSpend(wallet),
});

/** The selected asset fixes the wallet custodian; sends cannot replace its sink. */
export const utxoSpendLedger=Object.freeze({
 begin:(wallet:Parameters<WalletKeystore['beginUtxoSpend']>[0],asset:'btc'|'ltc',signal?:AbortSignal)=>walletKeystore.beginUtxoSpend(wallet,asset,signal),
 beginForSend(wallet: Parameters<WalletKeystore['beginUtxoSpend']>[0], asset: 'btc' | 'ltc', signal?: AbortSignal) {
   walletKeystore.assertUnlockedWallet(wallet);
   return WalletKeystore.utxoSpendGateFor(wallet, asset).enterForSend(wallet, signal);
 },
});
