import { h, render } from 'preact';
import { LockScreen } from '@smirk/ui';
import { api, ChromeLocalStorage, initSmirkApi, readBackendConfig } from '@smirk/core';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { assessAdmittedBobBtcPrimary, bobBtcRetainedPacketMaxBytes, privateBobLockedFingerprint,
  PrivateBobKeystore, verifyPrivateBobPacket } from './native-p8-bob-btc-readonly';

const backend = 'https://api.smirk.cash/api/v1';
type Result = Awaited<ReturnType<typeof assessAdmittedBobBtcPrimary>>;

/** Dedicated private entry. Only a real locked wallet may be unlocked, and only for one bounded read. */
export function mountPrivateBobBtcRead(): void {
  const root = document.getElementById('root');
  if (!root) return;
  const message = (text: string) => render(h('p', {role: 'status'}, text), root);
  const init = async () => {
    const expected = privateBobLockedFingerprint();
    const storage = new ChromeLocalStorage();
    const owner = new PrivateBobKeystore(storage);
    const stop = new AbortController();
    let attempted = false;
    let packet: Uint8Array | undefined;
    let packetClaimed = false;
    const invalidate = () => { stop.abort(); packet?.fill(0); };
    const unsubscribe = storage.subscribe(key => {
      if (key === 'smirk_keystore_v1' || key === 'smirk_backend_v1') invalidate();
    });
    window.addEventListener('pagehide', invalidate, {once:true});
    const assertScope = () => {
      stop.signal.throwIfAborted();
      if (privateBobLockedFingerprint() !== expected || document.visibilityState !== 'visible' || !document.hasFocus() ||
          api.getBaseUrl() !== backend || api.getWalletApiStyle() !== 'namespaced') throw new Error('bob-btc-cold-owner');
    };
    const hidden = () => { if (document.visibilityState !== 'visible') invalidate(); };
    const checkLocked = async () => {
      const state = await owner.getState();
      if (state.kind !== 'locked' || state.keystore.fingerprint !== expected || api.getAccessToken() !== null)
        throw new Error('bob-btc-cold-lock');
    };
    const saved = await readBackendConfig(storage);
    if (saved !== null && (saved.url !== backend || saved.apiStyle !== 'namespaced' ||
        !Number.isSafeInteger(saved.chosenAt) || saved.chosenAt < 0)) throw new Error('bob-btc-saved-backend');
    if (api.getAccessToken() !== null) throw new Error('bob-btc-cold-session');
    initSmirkApi({baseUrl:backend, walletApiStyle:'namespaced'});
    await checkLocked();
    stop.signal.throwIfAborted();
    const choose = async (input: HTMLInputElement) => {
      if (attempted || packetClaimed || input.files?.length !== 1) return;
      packetClaimed = true;
      const file = input.files[0]!;
      input.value = '';
      try {
        assertScope();
        if (!file.size || file.size > bobBtcRetainedPacketMaxBytes) throw new Error('bob-btc-packet-size');
        packet = new Uint8Array(await file.arrayBuffer());
        assertScope();
        verifyPrivateBobPacket(packet);
        input.disabled = true;
        input.dataset.verified = 'true';
      } catch { invalidate(); message('BTC input refused'); }
    };
    const run = async (password: string) => {
      if (attempted || !packet || stop.signal.aborted) throw new Error('BTC input unavailable');
      attempted = true;
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(60000)]);
      const current = () => { signal.throwIfAborted(); assertScope(); };
      const submitted = packet;
      let wallet: ReturnType<PrivateBobKeystore['getUnlocked']> | undefined;
      let result: Result | undefined;
      try {
        current();
        verifyPrivateBobPacket(submitted);
        window.addEventListener('blur', invalidate);
        document.addEventListener('visibilitychange', hidden);
        await checkLocked();
        current();
        wallet = await owner.unlockForNative(password, owner.captureNativeUnlockAdmission(signal));
        password = '';
        current();
        owner.assertUnlockedWallet(wallet);
        if (wallet.fingerprint !== expected) throw new Error('bob-btc-cold-owner');
        const digest = bytesToHex(sha256(new TextEncoder().encode(wallet.addresses.btc)));
        render(h('p', {'data-testid':'private-bob-btc-reading', 'data-primary-sha256': digest}, 'Reading primary BTC'), root);
        result = await assessAdmittedBobBtcPrimary(owner, submitted, signal, current);
        current();
      } catch { result = undefined; }
      finally {
        password = '';
        submitted.fill(0);
        try {
          if (wallet) {
            let live: typeof wallet | undefined;
            try { live = owner.getUnlocked(); } catch { /* Prove an already retired wallet below. */ }
            if (live && live !== wallet) throw new Error('bob-btc-cold-owner-changed');
            if (live === wallet) await owner.lock();
          }
          // An unreturned unlock cannot authorize locking a different live wallet.
          await checkLocked();
          if (result) {
            try { current(); } catch { result = undefined; }
          }
        } finally {
          invalidate();
          window.removeEventListener('blur', invalidate);
          window.removeEventListener('pagehide', invalidate);
          document.removeEventListener('visibilitychange', hidden);
          unsubscribe();
        }
      }
      render(h('section', { 'data-testid':'private-bob-btc-relocked', 'data-wallet-unlocked':Boolean(wallet).toString() }, result
        ? h('output', {'data-testid':'private-bob-btc-read-result'}, JSON.stringify(result))
        : h('p', {role:'status'}, 'BTC read refused')), root);
    };
    render(h('section', null,
      h('label', null, 'Review BTC inputs', h('input', {type:'file', accept:'.json,application/json',
        'data-testid':'private-bob-btc-read-packet', onChange:event => void choose(event.currentTarget)})),
      h(LockScreen, {onUnlock: async password => {
        try { await run(password); } catch { message('BTC lock readback unavailable'); }
      }})), root);
  };
  void init().catch(() => message('Private BTC assessment unavailable'));
}
