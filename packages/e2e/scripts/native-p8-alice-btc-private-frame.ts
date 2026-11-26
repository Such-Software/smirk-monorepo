import { h, render } from 'preact';
import { LockScreen } from '@smirk/ui';
import { api, ChromeLocalStorage, initSmirkApi, readBackendConfig } from '@smirk/core';
import { AliceBtcFirstUseKeystore, privateAliceBtcLockedFingerprint, readAliceBtcFirstUse,
  validatePrivateAliceBtcEvidence, type PrivateOwnerEvidence } from './native-p8-alice-btc-first-use';

const backend = 'https://api.smirk.cash/api/v1';
export const aliceBtcProofEvent = 'smirk-private-alice-btc-first-use-proof';
type Result = Awaited<ReturnType<typeof readAliceBtcFirstUse>>;

function evidenceFromCarrier(raw: unknown): PrivateOwnerEvidence {
  if (typeof raw !== 'string' || raw.length > 32_768) throw new Error('private-proof-shape');
  const row = JSON.parse(raw);
  const fields = ['pairId', 'walletRole', 'case32', 'previousLtcRetirementSha256', 'baseline', 'chainWitness', 'currentInventory', 'historicalXmrJoin'];
  if (!row || Object.getPrototypeOf(row) !== Object.prototype || Object.keys(row).length !== fields.length ||
      fields.some(name => typeof row[name] !== 'string')) throw new Error('private-proof-shape');
  const encode = (value: string) => new TextEncoder().encode(value);
  return Object.freeze({pairId:row.pairId, walletRole:row.walletRole, case32:row.case32,
    previousLtcRetirementSha256:row.previousLtcRetirementSha256, baseline:encode(row.baseline),
    chainWitness:encode(row.chainWitness), currentInventory:encode(row.currentInventory),
    historicalXmrJoin:encode(row.historicalXmrJoin)});
}

/** A dedicated page. There is no route into the ordinary wallet or swap UI. */
export function mountPrivateAliceBtcRead(): void {
  const root = document.getElementById('root');
  if (!root) return;
  const message = (text: string) => render(h('p', {role:'status'}, text), root);
  const init = async () => {
    const expected = privateAliceBtcLockedFingerprint();
    const storage = new ChromeLocalStorage();
    const owner = new AliceBtcFirstUseKeystore(storage);
    const saved = await readBackendConfig(storage);
    if (!saved || saved.url !== backend || saved.apiStyle !== 'namespaced' ||
        !Number.isSafeInteger(saved.chosenAt) || saved.chosenAt < 0 || api.getAccessToken() !== null)
      throw new Error('btc-existing-backend');
    initSmirkApi({baseUrl:backend, walletApiStyle:'namespaced'});
    const stop = new AbortController();
    const checkLocked = async () => {
      const state = await owner.getState();
      if (state.kind !== 'locked' || state.keystore.fingerprint !== expected || api.getAccessToken() !== null)
        throw new Error('private-alice-btc-lock');
    };
    await checkLocked();
    let proof: PrivateOwnerEvidence | undefined;
    let proofOffered = false, attempted = false;
    const focus = () => {
      stop.signal.throwIfAborted();
      if (privateAliceBtcLockedFingerprint() !== expected || document.visibilityState !== 'visible' ||
          !document.hasFocus() || api.getBaseUrl() !== backend || api.getWalletApiStyle() !== 'namespaced')
        throw new Error('private-alice-btc-focus');
    };
    const invalidate = () => stop.abort();
    const hidden = () => { if (document.visibilityState !== 'visible') invalidate(); };
    const unsubscribe = storage.subscribe(key => {
      if (key === 'smirk_keystore_v1' || key === 'smirk_backend_v1') invalidate();
    });
    const receive = (event: Event) => {
      if (proofOffered) return;
      proofOffered = true;
      try {
        focus();
        if (event.target !== root || !(event instanceof CustomEvent)) throw new Error('private-proof-target');
        const candidate = evidenceFromCarrier(event.detail);
        validatePrivateAliceBtcEvidence(candidate);
        window.addEventListener('blur', invalidate);
        document.addEventListener('visibilitychange', hidden);
        proof = candidate;
        root.dataset.firstUseProof = 'admitted';
      } catch { invalidate(); }
    };
    const cleanup = () => {
      proof = undefined;
      delete root.dataset.firstUseProof;
      window.removeEventListener('blur', invalidate);
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', pagehide);
      root.removeEventListener(aliceBtcProofEvent, receive);
      unsubscribe();
    };
    const pagehide = () => { invalidate(); if (!attempted) cleanup(); };
    window.addEventListener('pagehide', pagehide, {once:true});
    root.addEventListener(aliceBtcProofEvent, receive, {once:true});
    const run = async (password: string) => {
      if (attempted || !proof || stop.signal.aborted) {
        message('Private BTC proof unavailable');
        return;
      }
      attempted = true;
      delete root.dataset.firstUseProof;
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(60000)]);
      const current = () => { signal.throwIfAborted(); focus(); };
      let wallet: ReturnType<AliceBtcFirstUseKeystore['getUnlocked']> | undefined;
      let result: Result | undefined;
      try {
        current();
        await checkLocked();
        current();
        wallet = await owner.unlockForNative(password, owner.captureNativeUnlockAdmission(signal));
        password = '';
        current();
        owner.assertUnlockedWallet(wallet);
        if (wallet.fingerprint !== expected) throw new Error('private-alice-btc-wallet');
        render(h('p', {'data-testid':'private-alice-btc-reading'}, 'Reading primary BTC'), root);
        result = await readAliceBtcFirstUse(owner, proof, signal, current);
        current();
      } catch { result = undefined; }
      finally {
        password = '';
        try {
          if (wallet) {
            let live;
            try { live = owner.getUnlocked(); } catch { /* Checked below. */ }
            if (live && live !== wallet) throw new Error('private-alice-btc-wallet-changed');
            if (live === wallet) await owner.lock();
          }
          await checkLocked();
          if (result) {
            try { current(); } catch { result = undefined; }
          }
        } finally {
          invalidate();
          cleanup();
        }
      }
      render(h('section', {'data-testid':'private-alice-btc-relocked','data-wallet-unlocked':String(Boolean(wallet))},
        result ? h('output', {'data-testid':'private-alice-btc-read-result'}, JSON.stringify(result))
          : h('p', {role:'status'}, 'BTC read refused')), root);
    };
    render(h(LockScreen, {onUnlock:async password => {
      try { await run(password); } catch { message('BTC lock readback unavailable'); }
    }}), root);
  };
  void init().catch(() => message('Private BTC assessment unavailable'));
}
