import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WalletKeystore, NativeUnlockRefusal, InvalidPasswordError } from '../keystore';
import { generateMnemonicPhrase } from '../hd';
import { InMemoryStorage } from '../state/platform';
import { api } from '../api';
import { BACKEND_CONFIG_KEY } from '../api/backend-config';

async function fixture() {
  const storage = new InMemoryStorage(), owner = new WalletKeystore(storage), password = crypto.randomUUID();
  const wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password, iterations: 1000 });
  return { owner, wallet, storage, password };
}
const reason = (cause: NativeUnlockRefusal['cause']) => (error: unknown): boolean => error instanceof NativeUnlockRefusal && error.cause === cause;
function deferred() {
  let resolve!: () => void;
  return { promise: new Promise<void>(yes => { resolve = yes; }), resolve: () => resolve() };
}

test('a genuine one-use native admission installs full custody and revokes only its prior session', async () => {
  const { owner, wallet, password } = await fixture(), cancel = new AbortController();
  try {
    const originalSignal = owner.captureSessionSignal(wallet), permit = owner.captureNativeUnlockAdmission(cancel.signal);
    const installed = await owner.unlockForNative(password, permit);
    assert.ok(owner.getUnlocked() === installed);
    assert.ok(installed.seed instanceof Uint8Array && installed.seed.some(byte => byte !== 0));
    assert.ok(originalSignal.aborted);
    await assert.rejects(owner.unlockForNative(password, permit), reason('admission'));
    assert.ok(owner.getUnlocked() === installed);
  } finally { cancel.abort(); await owner.lock(); }
});
test('locked-wallet admission permits explicit full unlock, never an automatic restore', async () => {
  const { owner, password } = await fixture(), cancel = new AbortController();
  try {
    await owner.lock();
    const permit = owner.captureNativeUnlockAdmission(cancel.signal);
    const installed = await owner.unlockForNative(password, permit);
    assert.ok(owner.getUnlocked() === installed);
  } finally { cancel.abort(); await owner.lock(); }
});
test('copied, foreign-owner and canceled permits cannot install or consume another valid admission', async () => {
  const { owner, wallet, password } = await fixture(), other = await fixture(), cancel = new AbortController();
  try {
    const permit = owner.captureNativeUnlockAdmission(cancel.signal);
    await assert.rejects(owner.unlockForNative(password, { ...permit }), reason('admission'));
    await assert.rejects(other.owner.unlockForNative(other.password, permit), reason('admission'));
    cancel.abort();
    await assert.rejects(owner.unlockForNative(password, permit), reason('canceled'));
    assert.ok(owner.getUnlocked() === wallet);
  } finally { cancel.abort(); await owner.lock(); await other.owner.lock(); }
});
test('a canceled slow native unlock cannot replace a later successful ordinary unlock', async t => {
  const { owner, password } = await fixture(), cancel = new AbortController(), entered = deferred(), release = deferred();
  const derive = crypto.subtle.deriveBits.bind(crypto.subtle); let first = true;
  t.mock.method(crypto.subtle, 'deriveBits', async (...args: Parameters<SubtleCrypto['deriveBits']>) => {
    const result = await derive(...args);
    if (first) { first = false; entered.resolve(); await release.promise; }
    return result;
  });
  let pending: Promise<unknown> | undefined;
  try {
    const permit = owner.captureNativeUnlockAdmission(cancel.signal);
    pending = owner.unlockForNative(password, permit);
    await entered.promise; cancel.abort();
    const later = await owner.unlock(password), laterSignal = owner.captureSessionSignal(later);
    release.resolve();
    await assert.rejects(pending, reason('canceled'));
    assert.ok(owner.getUnlocked() === later);
    assert.ok(!laterSignal.aborted);
    assert.ok(later.seed?.some(byte => byte !== 0));
  } finally { release.resolve(); await pending?.catch(() => {}); cancel.abort(); await owner.lock(); }
});
test('an uncanceled slow admission also refuses after another session replaces its original owner', async t => {
  const { owner, password } = await fixture(), cancel = new AbortController(), entered = deferred(), release = deferred();
  const derive = crypto.subtle.deriveBits.bind(crypto.subtle); let first = true;
  t.mock.method(crypto.subtle, 'deriveBits', async (...args: Parameters<SubtleCrypto['deriveBits']>) => {
    const result = await derive(...args);
    if (first) { first = false; entered.resolve(); await release.promise; }
    return result;
  });
  let pending: Promise<unknown> | undefined;
  try {
    pending = owner.unlockForNative(password, owner.captureNativeUnlockAdmission(cancel.signal));
    await entered.promise;
    const later = await owner.unlock(password), signal = owner.captureSessionSignal(later);
    release.resolve(); await assert.rejects(pending, reason('session'));
    assert.ok(owner.getUnlocked() === later && !signal.aborted);
  } finally { release.resolve(); await pending?.catch(() => {}); cancel.abort(); await owner.lock(); }
});
test('backend A-B-A and durable selection changes revoke native unlock before installation', async () => {
  const { owner, wallet, password, storage } = await fixture(), initialUrl = api.getBaseUrl(), cancel = new AbortController();
  try {
    const permit = owner.captureNativeUnlockAdmission(cancel.signal);
    api.setBaseUrl('https://fixture.invalid/api/v1'); api.setBaseUrl(initialUrl);
    await assert.rejects(owner.unlockForNative(password, permit), reason('backend'));
    assert.ok(owner.getUnlocked() === wallet);
    const next = owner.captureNativeUnlockAdmission(cancel.signal);
    await storage.set(BACKEND_CONFIG_KEY, { url: initialUrl, apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() });
    await assert.rejects(owner.unlockForNative(password, next), reason('canceled'));
    assert.ok(owner.getUnlocked() === wallet);
  } finally { api.setBaseUrl(initialUrl); cancel.abort(); await owner.lock(); }
});
test('wrong passwords consume the attempt without replacing the live wallet', async () => {
  const { owner, wallet } = await fixture(), cancel = new AbortController();
  try {
    const permit = owner.captureNativeUnlockAdmission(cancel.signal);
    await assert.rejects(owner.unlockForNative('fixture-wrong-password', permit), InvalidPasswordError);
    assert.ok(owner.getUnlocked() === wallet);
    await assert.rejects(owner.unlockForNative('fixture-wrong-password', permit), reason('admission'));
  } finally { cancel.abort(); await owner.lock(); }
});
test('the thirty-second native unlock deadline cannot be renewed', async () => {
  const { owner, wallet, password } = await fixture(), cancel = new AbortController(), originalNow = Date.now;
  try {
    const now = originalNow(); wallet.sessionExpiresAtMs = now + 60000;
    Date.now = () => now;
    const permit = owner.captureNativeUnlockAdmission(cancel.signal);
    wallet.sessionExpiresAtMs = now + 120000; Date.now = () => now + 30001;
    await assert.rejects(owner.unlockForNative(password, permit), reason('clock'));
    Date.now = originalNow;
    assert.ok(owner.getUnlocked() === wallet);
    await assert.rejects(owner.unlockForNative(password, permit), reason('admission'));
  } finally { Date.now = originalNow; cancel.abort(); await owner.lock(); }
});
test('synchronous revocation callbacks cannot install stale decrypted material after a new lock', async () => {
  const { owner, wallet, password } = await fixture(), cancel = new AbortController();
  try {
    const original = owner.captureSessionSignal(wallet), permit = owner.captureNativeUnlockAdmission(cancel.signal);
    original.addEventListener('abort', () => { void owner.lock(); }, { once: true });
    await assert.rejects(owner.unlockForNative(password, permit), reason('session'));
    assert.throws(() => owner.getUnlocked());
  } finally { cancel.abort(); await owner.lock(); }
});

test('a shorter original wallet TTL remains binding after settings extend it', async () => {
  const { owner, wallet, password } = await fixture(), cancel = new AbortController(), originalNow = Date.now;
  try {
    const now = originalNow(); wallet.sessionExpiresAtMs = now + 1000;
    const permit = owner.captureNativeUnlockAdmission(cancel.signal);
    wallet.sessionExpiresAtMs = now + 120000; Date.now = () => now + 1001;
    await assert.rejects(owner.unlockForNative(password, permit), reason('clock'));
    Date.now = originalNow; assert.ok(owner.getUnlocked() === wallet);
  } finally { Date.now = originalNow; cancel.abort(); await owner.lock(); }
});
test('backward wall time refuses an outstanding native unlock', async () => {
  const { owner, wallet, password } = await fixture(), cancel = new AbortController(), originalNow = Date.now;
  try {
    const now = originalNow(), permit = owner.captureNativeUnlockAdmission(cancel.signal);
    Date.now = () => now - 1;
    await assert.rejects(owner.unlockForNative(password, permit), reason('clock'));
    Date.now = originalNow; assert.ok(owner.getUnlocked() === wallet);
  } finally { Date.now = originalNow; cancel.abort(); await owner.lock(); }
});
test('observer retirement failure cannot install a wallet behind a rejected unlock promise', async t => {
  const { owner, wallet, storage, password } = await fixture(), cancel = new AbortController();
  const subscribe = storage.subscribe.bind(storage);
  t.mock.method(storage, 'subscribe', (listener: (key: string) => void) => {
    const stop = subscribe(listener);
    return () => { stop(); throw new Error('Synthetic observer retirement failure.'); };
  });
  try {
    const signal = owner.captureSessionSignal(wallet), permit = owner.captureNativeUnlockAdmission(cancel.signal);
    await assert.rejects(owner.unlockForNative(password, permit), /Synthetic observer retirement failure/);
    assert.ok(owner.getUnlocked() === wallet && !signal.aborted);
  } finally { cancel.abort(); await owner.lock(); }
});
