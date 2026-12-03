import assert from 'node:assert/strict';
import test from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1';
import { btcAddress, signBitcoinMessage } from '@smirk/core';
import { DESKTOP_LINK_KEY, DESKTOP_LINK_ORIGIN, readDesktopLink } from '../../desktop-link-state';
import { currentDesktopLinkIdentity, desktopLinkAction, pairingCode, startDesktopLink, verifyLinkProof, withLocalWalletMode } from '../desktop-link';

test('empty browser pairing, signed identity, reconnect, and retryable revocation', async () => {
  const storage: Record<string, unknown> = {};
  const secrets = new Map<string, string>();
  const secret = secp256k1.utils.randomPrivateKey();
  const address = btcAddress(secp256k1.getPublicKey(secret));
  let nativeState = 'paired';
  let signingKey = secret;
  let calls = 0;
  let profileBusy = false;
  let networkBlocked = false;
  const mock = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, value });
  mock('location', { origin: DESKTOP_LINK_ORIGIN });
  mock('navigator', { platform: 'MacIntel', userAgent: 'Chrome/130', locks: { request: (_: string, options: object | (() => unknown), work?: (lock: object | null) => unknown) => typeof options === 'function' ? options() : work!(profileBusy ? null : {}) } });
  mock('localStorage', { setItem: (k: string, v: string) => secrets.set(k, v), getItem: (k: string) => secrets.get(k), removeItem: (k: string) => secrets.delete(k) });
  mock('chrome', {
    storage: { local: { get: async () => storage, set: async (v: object) => Object.assign(storage, v), remove: async (k: string) => { delete storage[k]; } } },
    permissions: { request: async () => true },
    declarativeNetRequest: { RuleActionType: { BLOCK: 'block' }, updateDynamicRules: async (rules: { addRules?: object[] }) => { networkBlocked = !!rules.addRules?.length; } },
    runtime: { sendMessage: async () => ({ blocked: networkBlocked }), getURL: () => DESKTOP_LINK_ORIGIN + '/', id: DESKTOP_LINK_ORIGIN.split('/').at(-1), connectNative(host: string) {
      assert.equal(host, 'cash.smirk.wallet_signer');
      let receive: (reply: unknown) => void;
      return {
        onMessage: { addListener: (fn: typeof receive) => { receive = fn; }, removeListener() {} },
        onDisconnect: { addListener() {}, removeListener() {} }, disconnect() {},
        postMessage(payload: { action: string; challenge?: string; recipient?: string; amountSats?: string; linkToken: string; origin?: string }) {
          calls++;
          assert.ok([...secrets.values()].includes(payload.linkToken));
          if (payload.action === 'signProof' || payload.action === 'receivePrimaryBtc') {
            assert.equal(payload.origin, DESKTOP_LINK_ORIGIN);
            const currentAddress = btcAddress(secp256k1.getPublicKey(signingKey));
            const primary = payload.action === 'receivePrimaryBtc';
            const msg = primary ? 'Smirk desktop primary receive v1\nOrigin: ' + payload.origin + '\nChallenge: ' + payload.challenge + '\nAddress: ' + currentAddress : 'Smirk desktop link proof v1\nOrigin: ' + payload.origin + '\nChallenge: ' + payload.challenge;
            const signature = signBitcoinMessage(msg, signingKey);
            assert.equal(verifyLinkProof(payload.challenge!, currentAddress, signature, !primary), false);
            assert.equal(verifyLinkProof('invalid', address, signature), false);
            assert.equal(verifyLinkProof('0'.repeat(64), address, signature), false);
            queueMicrotask(() => receive({ version: 1, state: primary ? 'receiveAddress' : 'signed', asset: 'btc', address: currentAddress, signature }));
          } else if (payload.action === 'openBtcPaymentDraft') {
            assert.equal(payload.recipient, address);
            assert.equal(payload.amountSats, '1000');
            assert.equal(payload.origin, DESKTOP_LINK_ORIGIN);
            assert.match(payload.challenge!, /^[0-9a-f]{64}$/);
            queueMicrotask(() => receive({ version: 1, state: 'draftOpened' }));
          } else queueMicrotask(() => receive({ version: 1, state: nativeState }));
        },
      };
    } },
  });
  const act = (action: Parameters<typeof desktopLinkAction>[0]) => desktopLinkAction(action, new AbortController().signal);
  await assert.rejects(startDesktopLink(async () => { throw Error('existing wallet'); }), /existing wallet/);
  assert.equal(await readDesktopLink(), null);
  profileBusy = true;
  await assert.rejects(startDesktopLink(async () => {}), /recovery in the other window/);
  assert.equal(secrets.size, 0);
  profileBusy = false;
  await startDesktopLink(async () => {});
  assert.equal(networkBlocked, true);
  const code = await pairingCode();
  assert.match(code, /^[a-f0-9]{8}$/);
  await startDesktopLink(async () => { throw Error('unreachable'); });
  assert.equal(await pairingCode(), code);
  assert.equal(calls, 0);
  await assert.rejects(withLocalWalletMode(async () => {}), /Disconnect/);
  nativeState = 'denied';
  await assert.rejects(act('pair'), /declined/);
  assert.equal((await readDesktopLink())?.stage, 'pending');
  nativeState = 'paired';
  await act('pair');
  await act('status');
  nativeState = 'pairedTor';
  await act('requireTor');
  assert.equal((await readDesktopLink())?.requireTor,true);
  nativeState = 'torRequired';
  await assert.rejects(act('status'),/requires Tor/);
  nativeState = 'paired';
  await act('useDesktopNetwork');
  assert.equal((await readDesktopLink())?.requireTor,undefined);
  await act('signProof');
  assert.equal(await act('receivePrimaryBtc'), address);
  const draft = (recipient: string, amountSats: string) => desktopLinkAction('openBtcPaymentDraft', new AbortController().signal, { recipient, amountSats });
  for (const amount of ['0', '1.5', '-2', '01', '2100000000000001'])
    await assert.rejects(draft(address, amount), /whole number/);
  await assert.rejects(draft('invalid', '3'), /recipient/);
  assert.match(await draft(address, '1000'), /Draft opened in Desktop/);
  signingKey = secp256k1.utils.randomPrivateKey();
  await assert.rejects(act('receivePrimaryBtc'), /does not match/);
  assert.deepEqual(storage[DESKTOP_LINK_KEY], { stage: 'paired', address });
  nativeState = 'unavailable';
  await assert.rejects(act('revoke'), /unlock/);
  assert.equal((await readDesktopLink())?.stage, 'revoking');
  await assert.rejects(act('signProof'), /unavailable/);
  nativeState = 'unpaired';
  await act('revoke');
  assert.equal(await readDesktopLink(), null);
  assert.equal(networkBlocked, false);
  assert.equal(secrets.size, 0);
});


test('Firefox requires the installed add-on ID and this profile’s actual extension origin', () => {
  const origin = 'moz-extension://fde654a1-59a6-4457-b11e-f8834951aebf';
  const mock = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, value });
  const runtime = { id: 'wallet@smirk.cash', getURL: () => origin + '/' };
  mock('chrome', { runtime });
  mock('navigator', { platform: 'Win32', userAgent: 'Firefox/145' });
  mock('location', { origin });
  assert.equal(currentDesktopLinkIdentity(), 'firefox-addon:wallet@smirk.cash');
  runtime.id = 'other@example.org';
  assert.equal(currentDesktopLinkIdentity(), null);
  runtime.id = 'wallet@smirk.cash';
  mock('location', { origin: 'moz-extension://another' });
  assert.equal(currentDesktopLinkIdentity(), null);
});
