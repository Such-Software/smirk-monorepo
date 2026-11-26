import {extensionPageOkFor} from './extension-page-fixture';
/**
 * Tests for the 2026-06-13 wrapped-key session-cache hardening.
 *
 * Audit finding: keystore.ts header used to claim mnemonics were
 * never persisted, but the session-cache flow wrote them to
 * chrome.storage.session via the SessionCacheEntry shape. The fix
 * dropped the mnemonic from the cache shape entirely (Approach B;
 * the workflow rationale lives in the maintainer's internal
 * security log, which is not part of this repository). These
 * tests pin the resulting behaviour so a future commit can't
 * accidentally re-introduce the plaintext mnemonic.
 */

import { sessionCacheFixture, sessionSecretsFixture, SESSION_TEST_MNEMONIC } from './session-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileWriteLocks } from './profile-write-locks';
import { WALLET_SPEND_PROFILE_LOCK } from '../payments/utxo-spend-ledger';
import { followerBackupFail } from '../swaps/basicswap/follower-backup';

import {
  AUTO_LOCK_MAX_MINUTES,
  WalletKeystore,
  WalletLockedError,
  clampAutoLockMinutes,
  deriveAddresses,
  parseSessionCache,
  restoreUnlockedFromCache,
  serializeForSessionCache,
  reviveForSessionCache,
  derivedKeysUsable,
  type SessionCachePayload,
  type UnlockedWallet,
} from '../keystore';
import { deriveAllKeys } from '../hd';
import {
  deriveNostrIdentity,
  nostrIdentityFromPrivkey,
  signNostrEvent,
  verifyNostrEventId,
} from '../nostr/identity';

const TEST_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

function toHex(b: Uint8Array): string {
  return Array.from(b)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
}

// --- session-cache Uint8Array round-trip (the auto-unlock sign-in bug) --------

/** Simulate chrome.storage.session, which serializes a Uint8Array into a plain
 *  numeric-keyed object: the exact mangling that broke restore. */
const throughStorage = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

function fakeKeys() {
  return {
    btc: { privateKey: new Uint8Array(32).fill(1), publicKey: new Uint8Array(33).fill(2) },
    ltc: { privateKey: new Uint8Array(32).fill(3), publicKey: new Uint8Array(33).fill(4) },
    xmr: { privateSpendKey: new Uint8Array(32).fill(5), publicSpendKey: new Uint8Array(32).fill(6) },
  };
}

test('serialize -> storage-mangle -> revive restores Uint8Array key material', () => {
  const keys = fakeKeys();
  const restored = reviveForSessionCache(
    throughStorage(serializeForSessionCache(keys)),
  ) as ReturnType<typeof fakeKeys>;
  assert.ok(restored.btc.privateKey instanceof Uint8Array, 'btc privkey is Uint8Array');
  assert.equal(restored.btc.privateKey.length, 32);
  assert.deepEqual(Array.from(restored.btc.privateKey), Array.from(keys.btc.privateKey));
  assert.ok(restored.xmr.privateSpendKey instanceof Uint8Array);
  assert.deepEqual(Array.from(restored.ltc.publicKey), Array.from(keys.ltc.publicKey));
});

test('revive self-heals a legacy numeric-object cache (no __u8 marker)', () => {
  // A pre-fix cache stored the raw Uint8Array, which chrome flattened to {0:..}.
  const broken = throughStorage(fakeKeys()) as Record<string, { privateKey: unknown }>;
  assert.ok(broken.btc);
  assert.ok(!(broken.btc.privateKey instanceof Uint8Array)); // precondition: mangled
  const revived = reviveForSessionCache(broken) as ReturnType<typeof fakeKeys>;
  assert.ok(revived.btc.privateKey instanceof Uint8Array);
  assert.equal(revived.btc.privateKey.length, 32);
});

test('derivedKeysUsable requires every supported key family as usable bytes', () => {
  const complete = deriveAllKeys(TEST_MNEMONIC, '', 3);
  assert.equal(derivedKeysUsable(complete), true);
  assert.equal(derivedKeysUsable(fakeKeys() as never), false);
  assert.equal(derivedKeysUsable(throughStorage(complete) as never), false);
  assert.equal(derivedKeysUsable(undefined), false);
  complete.wow.privateViewKey.fill(0);
  assert.equal(derivedKeysUsable(complete), false);
});

// --- clampAutoLockMinutes ----------------------------------------

test('clampAutoLockMinutes: rejects negative values to the cap (legacy -1 = "Never" → 24h)', () => {
  // Pre-2026-06-13 v0.2.4 wrote -1 to mean "Never (until browser
  // closes)". After this fix that sentinel self-heals to the cap
  // with no migration script needed.
  assert.equal(clampAutoLockMinutes(-1), AUTO_LOCK_MAX_MINUTES);
  assert.equal(clampAutoLockMinutes(-100), AUTO_LOCK_MAX_MINUTES);
});

test('clampAutoLockMinutes: clamps values over the cap', () => {
  assert.equal(clampAutoLockMinutes(Number.MAX_SAFE_INTEGER), AUTO_LOCK_MAX_MINUTES);
  assert.equal(clampAutoLockMinutes(AUTO_LOCK_MAX_MINUTES + 1), AUTO_LOCK_MAX_MINUTES);
  assert.equal(clampAutoLockMinutes(99_999), AUTO_LOCK_MAX_MINUTES);
});

test('clampAutoLockMinutes: passes through in-band values unchanged', () => {
  assert.equal(clampAutoLockMinutes(0), 0);
  assert.equal(clampAutoLockMinutes(10), 10);
  assert.equal(clampAutoLockMinutes(60), 60);
  assert.equal(clampAutoLockMinutes(AUTO_LOCK_MAX_MINUTES), AUTO_LOCK_MAX_MINUTES);
});

test('clampAutoLockMinutes: NaN / Infinity / non-number → 0 (no cache)', () => {
  assert.equal(clampAutoLockMinutes(NaN), 0);
  assert.equal(clampAutoLockMinutes(Infinity), 0);
  assert.equal(clampAutoLockMinutes(-Infinity), 0);
  assert.equal(clampAutoLockMinutes('60'), 0);
  assert.equal(clampAutoLockMinutes(undefined), 0);
  assert.equal(clampAutoLockMinutes(null), 0);
});

test('clampAutoLockMinutes: floors fractional inputs', () => {
  assert.equal(clampAutoLockMinutes(10.7), 10);
  assert.equal(clampAutoLockMinutes(60.999), 60);
});

// --- parseSessionCache -------------------------------------------

function makePayload(): SessionCachePayload {
  return { ...sessionCacheFixture('fp-abcd'), expiresAtMs: 1_700_000_000_000 };
}

test('parseSessionCache: accepts a well-formed v3 payload', () => {
  const p = makePayload();
  const parsed = parseSessionCache(p);
  assert.notEqual(parsed, null);
  assert.equal(parsed!.fingerprint, 'fp-abcd');
  assert.equal(parsed!.expiresAtMs, 1_700_000_000_000);
});

test('parseSessionCache: REJECTS a legacy v0.2.x payload (has mnemonic)', () => {
  // This is THE regression guard for the audit finding. If a future
  // commit reintroduces a `mnemonic` field in the cache shape, this
  // test fails.
  const legacy = {
    mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    fingerprint: 'fp-abcd',
    expiresAtMs: 1_700_000_000_000,
  };
  assert.equal(parseSessionCache(legacy), null);
});

test('parseSessionCache: REJECTS a v2 payload with a smuggled mnemonic field', () => {
  // Defence-in-depth: even if a future code path tries to add the
  // mnemonic alongside the v2 brand, the presence-check kills it.
  const smuggled = {
    ...makePayload(),
    mnemonic: 'attacker injected mnemonic',
  };
  assert.equal(parseSessionCache(smuggled), null);
});

test('parseSessionCache: REJECTS an unknown cache version', () => {
  const futurish = { ...makePayload(), version: 4 };
  assert.equal(parseSessionCache(futurish), null);
});

test('parseSessionCache: REJECTS without the _noMnemonic brand', () => {
  const noBrand = { ...makePayload(), _noMnemonic: false };
  assert.equal(parseSessionCache(noBrand), null);
  const undefBrand: Record<string, unknown> = { ...makePayload() };
  delete undefBrand._noMnemonic;
  assert.equal(parseSessionCache(undefBrand), null);
});

test('parseSessionCache: REJECTS non-finite expiresAtMs', () => {
  const inf = { ...makePayload(), expiresAtMs: Infinity };
  assert.equal(parseSessionCache(inf), null);
  const nan = { ...makePayload(), expiresAtMs: NaN };
  assert.equal(parseSessionCache(nan), null);
});

test('parseSessionCache: REJECTS missing keys / addresses', () => {
  const noKeys: Record<string, unknown> = { ...makePayload() };
  delete noKeys.keys;
  assert.equal(parseSessionCache(noKeys), null);
  const noAddrs: Record<string, unknown> = { ...makePayload() };
  delete noAddrs.addresses;
  assert.equal(parseSessionCache(noAddrs), null);
});

test('parseSessionCache: REJECTS non-object / falsy inputs', () => {
  assert.equal(parseSessionCache(null), null);
  assert.equal(parseSessionCache(undefined), null);
  assert.equal(parseSessionCache(42), null);
  assert.equal(parseSessionCache('payload'), null);
  assert.equal(parseSessionCache([]), null); // arrays are typeof 'object' but don't have the fields
});

// --- restoreUnlockedFromCache ------------------------------------

test('restoreUnlockedFromCache: returned wallet has NO mnemonic and NO seed', () => {
  const w: UnlockedWallet = restoreUnlockedFromCache({
    keys: {} as UnlockedWallet['keys'],
    addresses: {} as UnlockedWallet['addresses'],
    fingerprint: 'fp-xyz',
  });
  assert.equal(w.mnemonic, undefined, 'mnemonic must be undefined');
  assert.equal(w.seed, undefined, 'seed must be undefined');
  assert.equal(w.fingerprint, 'fp-xyz');
});

test('restoreUnlockedFromCache: any future field that would carry the seed is omitted by construction', () => {
  // Inspect the returned object's own keys: if the implementation
  // ever adds a `mnemonic` or `seed` property here, this test
  // fails. (Object.keys excludes prototype props.)
  const w = restoreUnlockedFromCache({
    keys: {} as UnlockedWallet['keys'],
    addresses: {} as UnlockedWallet['addresses'],
    fingerprint: 'fp-1',
  });
  assert.equal(Object.hasOwn(w, 'mnemonic'), false);
  assert.equal(Object.hasOwn(w, 'seed'), false);
});

// --- cached nostr key survives restore + signs (the chat-signing bug) --------

test('parseSessionCache: REJECTS a v2 payload missing the cached nostr key', () => {
  // A pre-nostr v2 cache must be rejected so it self-heals with one re-unlock;
  // otherwise `wallet.keys.nostr` is absent and nostr signing throws on restore.
  const noNostr: { keys: Record<string, unknown> } & Record<string, unknown> = {
    ...makePayload(),
    keys: { btc: {}, ltc: {}, xmr: {}, wow: {}, grin: {} },
  };
  assert.equal(parseSessionCache(noNostr), null);
});

test('restoreUnlockedFromCache: cached nostr key survives the round-trip and signs a kind-1 event', () => {
  // End-to-end: derive → session-cache serialize → storage-mangle → revive →
  // parse → restore, then sign a kind-1 note with the restored (mnemonic-less)
  // wallet, exactly as signNostrEventWithUnlocked does in the extension.
  const keys = deriveAllKeys(TEST_MNEMONIC, '', 3);
  const addresses = deriveAddresses(keys);
  const payload: SessionCachePayload = {
    version: 3,
    _noMnemonic: true,
    fingerprint: 'fp-roundtrip',
    sessionSecrets: sessionSecretsFixture('fp-roundtrip', TEST_MNEMONIC),
    lockId: null,
    keys,
    addresses,
    expiresAtMs: Date.now() + 3_600_000,
  };

  const revived = reviveForSessionCache(throughStorage(serializeForSessionCache(payload)));
  const parsed = parseSessionCache(revived);
  assert.notEqual(parsed, null, 'payload carrying the nostr key must parse');

  const wallet = restoreUnlockedFromCache({
    keys: parsed!.keys,
    addresses: parsed!.addresses,
    fingerprint: parsed!.fingerprint,
  });

  // Audit invariant holds: NO mnemonic, NO seed on a cache restore.
  assert.equal(wallet.mnemonic, undefined, 'mnemonic must stay undefined');
  assert.equal(wallet.seed, undefined, 'seed must stay undefined');

  // The nostr keypair rode through storage as real bytes.
  assert.ok(wallet.keys.nostr.privateKey instanceof Uint8Array, 'nostr privkey revived');
  assert.equal(wallet.keys.nostr.privateKey.length, 32);
  assert.ok(wallet.keys.nostr.publicKey instanceof Uint8Array, 'nostr pubkey revived');
  assert.equal(wallet.keys.nostr.publicKey.length, 32);

  // Sign a kind-1 event from the cached key and verify the schnorr signature.
  const identity = nostrIdentityFromPrivkey(wallet.keys.nostr.privateKey);
  const signed = signNostrEvent(
    { kind: 1, content: 'gm from a restored session', tags: [] },
    identity,
  );
  assert.equal(signed.kind, 1);
  assert.ok(verifyNostrEventId(signed.sig, signed.id, signed.pubkey), 'signature must verify');
  // The restored identity is the wallet's real account-0 nostr identity.
  assert.equal(signed.pubkey, deriveNostrIdentity(TEST_MNEMONIC, 0).pubkeyHex);
});

test('deriveAllKeys().nostr matches deriveNostrIdentity(mnemonic, 0) across all versions (no drift)', () => {
  // The nostr path is version-independent and shares ONE derivation with
  // deriveNostrIdentity; this guards against the two ever diverging.
  const identity = deriveNostrIdentity(TEST_MNEMONIC, 0);
  for (const version of [1, 2, 3] as const) {
    const fromAll = deriveAllKeys(TEST_MNEMONIC, '', version).nostr;
    assert.deepEqual(
      Array.from(fromAll.privateKey),
      Array.from(identity.privateKey),
      `v${version} nostr privkey must equal deriveNostrIdentity`,
    );
    assert.equal(toHex(fromAll.publicKey), identity.pubkeyHex, `v${version} nostr pubkey`);
  }
});

// Fixed catalog codec, with runtime-only existing session fixture material.
// These public descriptors exercise codec structure, not native producer admission.
import { InMemoryStorage } from '../state/platform';
import { nativeRecoveryLocatorId, recoveryDigest, NativeRecoveryRefusal,
  type NativeRecoveryCatalogCodec, type NativeRecoveryLocator } from '../swaps/basicswap/protocol-recovery';

function catalogReadyFixture(codec: NativeRecoveryCatalogCodec): NativeRecoveryLocator {
  const hash = (n: number) => n.toString(16).repeat(64);
  const encode = (text: string) => new TextEncoder().encode(text);
  const session32 = hash(2), walletScope32 = hash(3);
  const descriptor = JSON.stringify({ schema: 1,
    ownerDescriptorJson: JSON.stringify({ schema: 1, kdfVersion: 1, codec: 'owned-offer-v2', network: 'mainnet',
      role: 'leader', direction: 'ltc-for-wow', walletScope32, approvalID32: hash(4), approvalCommitment32: hash(5),
      backendIdentity32: hash(6), storeNamespace32: hash(7) }),
    session: { walletScope32, scope32: hash(8), offerId28: 'a'.repeat(56), leaderMessaging33: 'b'.repeat(66),
      followerMessaging33: 'c'.repeat(66), leaderRoute32: hash(9), followerRoute32: hash(10), deadline: '100' },
    publicContextJson: '{}', session32,
    protocolNamespace32: recoveryDigest(new Uint8Array([...encode('Smirk/protocol-vault/async-namespace/v3\0'),
      ...new Uint8Array(32).fill(0x22)])), graphDigest32: hash(11), templateCommitment32: hash(12), peerViewCommitment32: hash(13),
    createdCheckpointDigest32: hash(14), createdCheckpointRevision: '1', sourceV3Digest32: hash(15), sourceV3Revision: '2',
    msg3Digest32: hash(1), reservation: { operationId: hash(2), planDigest: hash(3), authorityHistory: hash(4) } });
  const d = JSON.parse(descriptor), id = nativeRecoveryLocatorId(descriptor), descriptorDigest32 = recoveryDigest(encode(descriptor));
  return Object.freeze({ schema: 1, kind: 'locator', namespace: codec.namespace, genesis: hash(5), id, revision: 2,
    phase: 'Ready', descriptor, descriptorDigest32,
    prepared: Object.freeze({ schema: 1, locatorId: id, descriptorDigest32, session32,
      protocolNamespace32: d.protocolNamespace32, graphDigest32: d.graphDigest32, msg3Digest32: d.msg3Digest32,
      sourceV3Digest32: d.sourceV3Digest32, operation32: hash(6), intent32: hash(7), preparedDigest32: hash(8),
      checkpointRevision: '3', checkpointDigest32: hash(9) }) });
}
async function catalogCodecFixture() {
  const storage = new InMemoryStorage(), keystore = new WalletKeystore(storage), password = crypto.randomUUID();
  const wallet = await keystore.createWallet({ mnemonic: SESSION_TEST_MNEMONIC, password, iterations: 1000 });
  const codec = await keystore.captureNativeRecoveryCatalogCodec(wallet);
  return { keystore, wallet, codec, password, storage };
}

test('native recovery codec opens frozen Ready records across fresh full and scoped custody of the same wallet', async () => {
  const f = await catalogCodecFixture();
  try {
    const ready = catalogReadyFixture(f.codec), envelope = f.codec.seal(ready);
    assert.deepEqual(f.codec.open(envelope), ready);
    assert.ok(Object.isFrozen(ready)); assert.ok(Object.isFrozen(ready.prepared));
    const cache = sessionCacheFixture(f.wallet.fingerprint);
    await f.keystore.lock();
    assert.equal(f.codec.signal.aborted, true);
    assert.throws(() => f.codec.open(envelope));
    const scoped = restoreUnlockedFromCache({ keys: cache.keys, addresses: cache.addresses, fingerprint: cache.fingerprint,
      sessionSecrets: cache.sessionSecrets, sessionExpiresAtMs: Date.now() + 60000 });
    assert.equal(scoped.seed, undefined); assert.equal(scoped.mnemonic, undefined);
    assert.equal(f.keystore.admitRestoredSession(scoped, f.keystore.captureSessionGeneration(), scoped.fingerprint, true), scoped);
    const scopedCodec = await f.keystore.captureNativeRecoveryCatalogCodec(scoped);
    assert.deepEqual(scopedCodec.open(envelope), ready);
    const resealed = scopedCodec.seal(ready);
    await f.keystore.lock();
    const full = await f.keystore.unlock(f.password), fullCodec = await f.keystore.captureNativeRecoveryCatalogCodec(full);
    assert.deepEqual(fullCodec.open(resealed), ready);
    assert.throws(() => f.codec.open(resealed), 'old generation never revives after fresh unlock');
    assert.throws(() => scopedCodec.open(resealed), 'scoped generation remains revoked');
  } finally { await f.keystore.lock(); }
});

test('native recovery codec refuses substituted headers, ciphertext, wrong-wallet and copied codec identities', async () => {
  const f = await catalogCodecFixture(), otherStore = new WalletKeystore(new InMemoryStorage());
  try {
    const ready = catalogReadyFixture(f.codec), envelope = f.codec.seal(ready);
    for (const modified of [{ ...envelope, revision: 3 }, { ...envelope, genesis: '6'.repeat(64) },
      { ...envelope, id: '7'.repeat(64) }, { ...envelope, namespace: '8'.repeat(64) }]) {
      assert.throws(() => f.codec.open(modified), NativeRecoveryRefusal);
    }
    const ciphertext = new Uint8Array(envelope.ciphertext); ciphertext[0] = ciphertext[0]! ^ 1;
    assert.throws(() => f.codec.open({ ...envelope, ciphertext }), NativeRecoveryRefusal);
    // A distinct runtime-derived account, with no material printed or persisted outside its disposable store.
    const other = await otherStore.createWallet({ mnemonic: (await import('../hd')).generateMnemonicPhrase(), password: crypto.randomUUID(), iterations: 1000 });
    const otherCodec = await otherStore.captureNativeRecoveryCatalogCodec(other);
    assert.notEqual(otherCodec.namespace, f.codec.namespace);
    assert.throws(() => otherCodec.open(envelope), NativeRecoveryRefusal);
    assert.throws(() => otherCodec.open({ ...envelope, namespace: otherCodec.namespace }), NativeRecoveryRefusal);
    assert.throws(() => WalletKeystore.assertNativeRecoveryCatalogCodec({ ...f.codec }, f.wallet), NativeRecoveryRefusal);
    assert.throws(() => WalletKeystore.assertNativeRecoveryCatalogCodec(f.codec, other), NativeRecoveryRefusal);
  } finally { await f.keystore.lock(); await otherStore.lock(); }
});

test('native recovery scoped codec keeps the original finite session deadline', async () => {
  const f = await catalogCodecFixture();
  try {
    const cache = sessionCacheFixture(f.wallet.fingerprint);
    await f.keystore.lock();
    const scoped = restoreUnlockedFromCache({ keys: cache.keys, addresses: cache.addresses, fingerprint: cache.fingerprint,
      sessionSecrets: cache.sessionSecrets, sessionExpiresAtMs: Date.now() + 60000 });
    assert.ok(f.keystore.admitRestoredSession(scoped, f.keystore.captureSessionGeneration(), scoped.fingerprint, true));
    const codec = await f.keystore.captureNativeRecoveryCatalogCodec(scoped), record = catalogReadyFixture(codec);
    const envelope = codec.seal(record);
    scoped.sessionExpiresAtMs = Date.now() - 1;
    assert.throws(() => codec.open(envelope)); assert.throws(() => codec.seal(record));
    assert.equal(codec.signal.aborted, true);
  } finally { await f.keystore.lock(); }
});


test('native recovery codec cannot outlive captured finite custody after settings extend or remove its deadline', async context => {
  for (const mode of ['extend', 'remove']) {
    const f = await catalogCodecFixture();
    try {
      const now = Date.now(), originalExpiry = now + 60000;
      f.wallet.sessionExpiresAtMs = originalExpiry;
      const codec = await f.keystore.captureNativeRecoveryCatalogCodec(f.wallet), record = catalogReadyFixture(codec), envelope = codec.seal(record);
      if (mode === 'extend') f.wallet.sessionExpiresAtMs = originalExpiry + 60000;
      else delete f.wallet.sessionExpiresAtMs;
      context.mock.method(Date, 'now', () => originalExpiry + 1);
      assert.throws(() => codec.assertCurrent(), NativeRecoveryRefusal);
      assert.throws(() => codec.open(envelope), NativeRecoveryRefusal);
      assert.throws(() => codec.seal(record), NativeRecoveryRefusal);
    } finally { context.mock.restoreAll(); await f.keystore.lock(); }
  }
});


// Fixed backup encryption is not a complete-capture or recovery admission.
test('backup codec requires full original custody and never accepts a scoped session as recovery custody', async () => {
  const f = await catalogCodecFixture();
  try {
    const codec = await f.keystore.captureNativeSettlementBackupCodec(f.wallet); codec.assertCurrent();
    const cache = sessionCacheFixture(f.wallet.fingerprint); await f.keystore.lock();
    assert.throws(() => codec.assertCurrent());
    const scoped = restoreUnlockedFromCache({ keys: cache.keys, addresses: cache.addresses, fingerprint: cache.fingerprint,
      sessionSecrets: cache.sessionSecrets, sessionExpiresAtMs: Date.now() + 60000 });
    f.keystore.admitRestoredSession(scoped, f.keystore.captureSessionGeneration(), scoped.fingerprint, true);
    await assert.rejects(f.keystore.captureNativeSettlementBackupCodec(scoped));
  } finally { await f.keystore.lock(); }
});

test('backup codec captured deadline survives later extension/deletion using actual elapsed monotonic time', async () => {
  for (const mode of ['extend', 'remove']) {
    const f = await catalogCodecFixture();
    try {
      const expiry = Date.now() + 900; f.wallet.sessionExpiresAtMs = expiry;
      const codec = await f.keystore.captureNativeSettlementBackupCodec(f.wallet);
      if (mode === 'extend') f.wallet.sessionExpiresAtMs = expiry + 60000; else delete f.wallet.sessionExpiresAtMs;
      await new Promise<void>(resolve => setTimeout(resolve, 1000));
      assert.throws(() => codec.assertCurrent()); codec.close();
    } finally { await f.keystore.lock(); }
  }
});

test('backup codec binds current encrypted wallet record and closes without retaining a usable key', async () => {
  const f = await catalogCodecFixture();
  try {
    const codec = await f.keystore.captureNativeSettlementBackupCodec(f.wallet);
    const storage = f.storage;
    const encrypted = await storage.get<Record<string, unknown>>('smirk_keystore_v1'); assert.ok(encrypted);
    await storage.set('smirk_keystore_v1', { ...encrypted, createdAt: Number(encrypted.createdAt) + 1 });
    assert.throws(() => codec.assertCurrent()); codec.close(); codec.close();
    assert.throws(() => codec.open(new Uint8Array(100)));
  } finally { await f.keystore.lock(); }
});


test('backup codec expires on advancing monotonic time even while the wall clock remains stationary', async context => {
  const f = await catalogCodecFixture();
  try {
    f.wallet.sessionExpiresAtMs = Date.now() + 900;
    const codec = await f.keystore.captureNativeSettlementBackupCodec(f.wallet), capturedWall = Date.now();
    context.mock.method(Date, 'now', () => capturedWall);
    await new Promise<void>(resolve => setTimeout(resolve, 1100));
    assert.throws(() => codec.assertCurrent()); codec.close();
  } finally { context.mock.restoreAll(); await f.keystore.lock(); }
});


import { NativeSettlementBackupRefusal } from '../swaps/basicswap/settlement-backup';
function traceBackupAbortObserver(signal: AbortSignal, failRemoval = false) {
  const added: unknown[] = [], removed: unknown[] = [];
  const priorAdd = Object.getOwnPropertyDescriptor(signal, 'addEventListener'), priorRemove = Object.getOwnPropertyDescriptor(signal, 'removeEventListener');
  const add = signal.addEventListener.bind(signal), remove = signal.removeEventListener.bind(signal);
  Object.defineProperty(signal, 'addEventListener', { configurable: true, value(type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions) {
    if (type === 'abort') added.push(listener); add(type, listener, options);
  } });
  Object.defineProperty(signal, 'removeEventListener', { configurable: true, value(type: string, listener: EventListenerOrEventListenerObject, options?: EventListenerOptions) {
    if (type === 'abort') removed.push(listener); remove(type, listener, options);
    if (type === 'abort' && failRemoval) throw new Error('PRIVATE_CANARY');
  } });
  return { assertDetached() { assert.ok(added.every(listener => removed.includes(listener)), 'every acquired abort observer was detached'); },
    restore() { if (priorAdd) Object.defineProperty(signal, 'addEventListener', priorAdd); else Reflect.deleteProperty(signal, 'addEventListener');
      if (priorRemove) Object.defineProperty(signal, 'removeEventListener', priorRemove); else Reflect.deleteProperty(signal, 'removeEventListener'); } };
}

test('backup capture retires abort observation when actual storage subscription throws or revokes synchronously', async () => {
  for (const mode of ['throw', 'revoke']) {
    const f = await catalogCodecFixture(), trace = traceBackupAbortObserver(f.keystore.captureSessionSignal(f.wallet));
    const subscribe = f.storage.subscribe.bind(f.storage); let lateDetached = false;
    try {
      f.storage.subscribe = listener => {
        if (mode === 'throw') throw new Error('PRIVATE_CANARY');
        const detach = subscribe(listener); listener('smirk_keystore_v1');
        return () => { lateDetached = true; detach(); };
      };
      await assert.rejects(f.keystore.captureNativeSettlementBackupCodec(f.wallet), error => error instanceof NativeSettlementBackupRefusal && !error.message.includes('PRIVATE_CANARY'));
      trace.assertDetached(); if (mode === 'revoke') assert.equal(lateDetached, true);
    } finally { f.storage.subscribe = subscribe; trace.restore(); await f.keystore.lock(); }
  }
});

test('backup close clears detach handles before reentry and reports unsubscribe retirement separately', async () => {
  for (const mode of ['reenter', 'throw', 'abort-remove']) {
    const f = await catalogCodecFixture(), trace = traceBackupAbortObserver(f.keystore.captureSessionSignal(f.wallet), mode === 'abort-remove');
    const subscribe = f.storage.subscribe.bind(f.storage); let codec: Awaited<ReturnType<WalletKeystore['captureNativeSettlementBackupCodec']>> | undefined;
    let detachCalls = 0;
    try {
      f.storage.subscribe = listener => { const detach = subscribe(listener); return () => {
        detachCalls++; if (mode === 'reenter') codec!.close(); detach(); if (mode === 'throw') throw new Error('PRIVATE_CANARY');
      }; };
      codec = await f.keystore.captureNativeSettlementBackupCodec(f.wallet);
      if (mode !== 'reenter') {
        assert.throws(() => codec!.close(), error => error instanceof NativeSettlementBackupRefusal && error.cause === 'retirement');
        assert.throws(() => codec!.assertCurrent(), error => error instanceof NativeSettlementBackupRefusal && error.cause === 'retirement');
      } else { codec.close(); codec.close(); }
      assert.equal(detachCalls, 1); trace.assertDetached(); assert.throws(() => codec!.assertCurrent());
    } finally { f.storage.subscribe = subscribe; trace.restore(); await f.keystore.lock(); }
  }
});

test('backup capture preserves its original refusal only when every retirement succeeds', async () => {
  for (const failRetirement of [false, true]) {
    const f = await catalogCodecFixture(), trace = traceBackupAbortObserver(f.keystore.captureSessionSignal(f.wallet));
    const subscribe = f.storage.subscribe.bind(f.storage), read = f.storage.readPresence.bind(f.storage);
    try {
      f.storage.readPresence = async () => ({ present: true, value: undefined });
      f.storage.subscribe = listener => { const detach = subscribe(listener); return () => { detach(); if (failRetirement) throw new Error('PRIVATE_CANARY'); }; };
      await assert.rejects(f.keystore.captureNativeSettlementBackupCodec(f.wallet), error => error instanceof NativeSettlementBackupRefusal
        && error.cause === (failRetirement ? 'retirement' : 'keystore_undefined') && !error.message.includes('PRIVATE_CANARY'));
      trace.assertDetached();
    } finally { f.storage.subscribe = subscribe; f.storage.readPresence = read; trace.restore(); await f.keystore.lock(); }
  }
});

test('restore staging refuses unsupported storage and malformed framing before any write',async()=>{
 const {InMemoryStorage}=await import('../state/platform');const storage=new InMemoryStorage();let writes=0;const set=storage.set.bind(storage);storage.set=async(key,value)=>{writes++;await set(key,value);};
 const owner=new WalletKeystore(storage);await assert.rejects(owner.stageNativeSettlementRestoreHeader(new Uint8Array(64),'0'.repeat(64),new AbortController().signal));assert.equal(writes,0);
 await assert.rejects(owner.prepareNativeSettlementRestore({} as never,{type:'native-settlement-restore-target'},{} as never));assert.equal(writes,0);
});

test('readonly restart capture requires genuine full persistent custody and cannot adopt caller labels',async()=>{
 const {InMemoryStorage}=await import('../state/platform');const {generateMnemonic}=await import('@scure/bip39');const {wordlist}=await import('@scure/bip39/wordlists/english.js');
 const owner=new WalletKeystore(new InMemoryStorage()),wallet=await owner.createWallet({mnemonic:generateMnemonic(wordlist),password:crypto.randomUUID(),iterations:1000});
 try{await assert.rejects(owner.captureNativeSettlementRestart(wallet,new Uint8Array(64),'0'.repeat(64),{} as never,new AbortController().signal));}
 finally{await owner.lock();}
});

test('synthetic leader creation is closed before storage or mnemonic work and copied witnesses have no authority',async()=>{
 const {InMemoryStorage}=await import('../state/platform');const storage=new InMemoryStorage();let touched=0;
 storage.get=async()=>{touched++;throw undefined;};
 const owner=new WalletKeystore(storage),fake={type:'synthetic-leader-creation'} as const,wallet={} as never;
 await assert.rejects(owner.createSyntheticLeaderQualification(crypto.randomUUID(),new AbortController().signal));
 assert.equal(touched,0);assert.throws(()=>owner.getUnlocked());
 for(const ref of[fake,{...fake}]){
  assert.throws(()=>WalletKeystore.assertSyntheticLeaderCreation(ref,owner,wallet));
  assert.throws(()=>WalletKeystore.claimSyntheticLeaderHost(ref,wallet,{}));
  assert.throws(()=>WalletKeystore.consumeSyntheticLeaderFunding(ref,wallet,{}));
 }
 assert.throws(()=>WalletKeystore.consumeSyntheticLeaderInstallation(wallet,owner,storage));assert.equal(touched,0);
});

async function syntheticCreationModel(purpose='synthetic-native-leader-postsign'){
 const ts=(await import('typescript')).default,{readFile}=await import('node:fs/promises');
 const source=ts.createSourceFile('keystore.ts',await readFile(new URL('../keystore.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const owner=source.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WalletKeystore');assert(owner&&ts.isClassDeclaration(owner));
 const selected=['createWallet','createWalletMaterial','createSyntheticLeaderQualification','assertSyntheticLeaderCreation','consumeSyntheticLeaderInstallation','claimSyntheticLeaderHost','consumeSyntheticLeaderFunding','assertSyntheticLeaderFunding'];
 const members=selected.map(name=>{const member=owner.members.find(node=>node.name?.getText(source)===name);assert(member);return member.getText(source);}).join('\n');
 const globals=['revokeSyntheticLeaderCreation','syntheticLeaderCurrent'].map(name=>{const declaration=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(declaration);return declaration.getText(source);}).join('\n');
 const marker=source.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>ts.isIdentifier(item.name)&&item.name.text==='FOLLOWER_ONLY_MARKER'));assert(marker);
 const code=ts.transpileModule(marker.getText(source)+'\n'+globals+`\nclass WalletKeystore {cached=null;lockGeneration=0;sessionResources=new AbortController();constructor(storage){this.storage=storage;}captureSessionGeneration(){return this.lockGeneration;}captureSessionSignal(wallet){this.assertUnlockedWallet(wallet);return this.sessionResources.signal;}assertUnlockedWallet(wallet){if(this.cached!==wallet||this.sessionResources.signal.aborted)throw Error('Stale inert custody');}async loadKeystore(){return this.storage.value;}revokeSessionResources(){this.sessionResources.abort();this.sessionResources=new AbortController();return this.sessionResources.signal;}\n${members}\n}`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const config=Object.freeze({purpose});let cleared=0,hold:Promise<void>|undefined,entered:(()=>void)|undefined;
 class Area {value:unknown=undefined;listeners=new Set<unknown>();async assertEmpty(){assert.equal(this.value,undefined);}async readPresence(key:string){return key==='keystore'&&this.value!==undefined?{present:true,value:this.value}:{present:false};}async set(_key:string,value:unknown){this.value=value;}subscribe(fn:unknown){this.listeners.add(fn);return()=>{this.listeners.delete(fn);};}}
 const values={currentNativeLeaderFundingQualification:()=>config,ChromeLocalStorage:Area,WALLET_SPEND_PROFILE_LOCK,followerBackupFail,WalletLockedError,syntheticLeaderCreations:new WeakMap(),syntheticLeaderWallets:new WeakMap(),syntheticLeaderAttempts:new WeakSet(),ltcWalletOwners:new WeakMap(),KEYSTORE_KEY:'keystore',PBKDF2_ITERATIONS:1,generateMnemonicPhrase:()=>'',createKeystore:async()=>Object.freeze({schema:1}),unlockKeystore:async()=>{entered?.();await hold;return {};},clearUnlockedWallet:()=>{cleared++;},canonicalJson:JSON.stringify};
 const Actual=new Function(...Object.keys(values),code+';return WalletKeystore;')(...Object.values(values));
 return{Actual,Area,cleared:()=>cleared,hold(){let release!:()=>void;hold=new Promise<void>(resolve=>{release=resolve;});let announce!:()=>void;const ready=new Promise<void>(resolve=>{announce=resolve;});entered=announce;return{ready,release};}};
}
test('actual synthetic creator stamps only its committed wallet and independently consumes installation host and funding',async t=>{
 profileWriteLocks(t);
 const f=await syntheticCreationModel(),storage=new f.Area(),owner=new f.Actual(storage),signal=new AbortController();
 const reference=await owner.createSyntheticLeaderQualification(crypto.randomUUID(),signal.signal),wallet=owner.cached,host={};
 f.Actual.assertSyntheticLeaderCreation(reference,owner,wallet);
 assert.throws(()=>f.Actual.assertSyntheticLeaderCreation({...reference},owner,wallet));
 assert.throws(()=>f.Actual.claimSyntheticLeaderHost(reference,wallet,host));
 f.Actual.consumeSyntheticLeaderInstallation(wallet,owner,storage);assert.throws(()=>f.Actual.consumeSyntheticLeaderInstallation(wallet,owner,storage));
 f.Actual.claimSyntheticLeaderHost(reference,wallet,host);assert.throws(()=>f.Actual.claimSyntheticLeaderHost(reference,wallet,{}));
 f.Actual.consumeSyntheticLeaderFunding(reference,wallet,host);assert.throws(()=>f.Actual.consumeSyntheticLeaderFunding(reference,wallet,host));
 f.Actual.assertSyntheticLeaderFunding(reference,wallet,host);signal.abort();assert.throws(()=>f.Actual.assertSyntheticLeaderFunding(reference,wallet,host));assert.equal(storage.listeners.size,0);
 const ordinary=new f.Actual(new f.Area());await ordinary.createWallet({mnemonic:'',password:crypto.randomUUID()});assert.throws(()=>f.Actual.consumeSyntheticLeaderInstallation(ordinary.cached,ordinary,ordinary.storage));
});
test('canceled actual synthetic creation retains partial encrypted target but cannot install or stamp its late wallet',async t=>{
 profileWriteLocks(t);
 const f=await syntheticCreationModel(),storage=new f.Area(),owner=new f.Actual(storage),signal=new AbortController(),held=f.hold();
 const work=assert.rejects(owner.createSyntheticLeaderQualification(crypto.randomUUID(),signal.signal));await held.ready;signal.abort();held.release();await work;
 assert(storage.value);assert.equal(owner.cached,null);assert.equal(f.cleared(),1);assert.equal(storage.listeners.size,0);
});
test('synthetic enrollment refuses both unlocked and locked existing wallets without changing their encrypted target',async t=>{
 profileWriteLocks(t);
 const f=await syntheticCreationModel(),storage=new f.Area(),owner=new f.Actual(storage);
 await owner.createWallet({mnemonic:'',password:crypto.randomUUID()});const retained=storage.value,wallet=owner.cached;
 await assert.rejects(owner.createSyntheticLeaderQualification(crypto.randomUUID(),new AbortController().signal));
 assert.equal(storage.value,retained);assert.equal(owner.cached,wallet);
 owner.cached=null;
 await assert.rejects(owner.createSyntheticLeaderQualification(crypto.randomUUID(),new AbortController().signal));
 assert.equal(storage.value,retained);assert.equal(owner.cached,null);assert.equal(storage.listeners.size,0);
});

import {FirstNativeLeaderRefusal} from '../internal/native-first-leader-admission';
test('real-case enrollment defaults closed before password custody or storage observation',async()=>{
 const owner=new WalletKeystore(new InMemoryStorage());let reads=0;
 owner.getUnlocked=()=>{reads++;throw Error('PRIVATE_CANARY');};
 await assert.rejects(owner.captureFirstNativeLeaderEnrollment('',new AbortController().signal),error=>error instanceof FirstNativeLeaderRefusal&&error.cause==='closed');assert.equal(reads,0);
 assert.throws(()=>WalletKeystore.assertFirstNativeLeaderEnrollment({type:'first-native-leader-enrollment'},{} as never));
});
/** Actual private enrollment/verification bodies with inert surface/storage and RAM-only unlock stand-in. */
async function firstEnrollmentModel(){
 const ts=(await import('typescript')).default,source=ts.createSourceFile('keystore.ts',await(await import('node:fs/promises')).readFile(new URL('../keystore.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const declaration=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='WalletKeystore');assert(declaration&&ts.isClassDeclaration(declaration));
 const names=['captureFirstNativeLeaderEnrollment','verifyPassword','assertFirstNativeLeaderEnrollment','consumeFirstNativeLeaderInstallation','assertFirstNativeLeaderInstallation','firstNativeLeaderInstallationSignal','completeFirstNativeLeaderInstallation','bindFirstNativeLeaderOriginal','claimFirstNativeLeaderHost','assertFirstNativeLeaderHost','consumeFirstNativeLeaderFunding','assertFirstNativeLeaderFunding','revokeFirstNativeLeaderEnrollment'];
 const methods=names.map(name=>{const node=declaration.members.find(n=>n.name?.getText(source)===name);assert(node);return node.getText(source);}).join('\n');
 const functions=['revokeFirstNativeLeaderEnrollment','firstNativeLeaderCurrent'].map(name=>{const node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(source);}).join('\n');
 const code=ts.transpileModule(functions+'\nclass WalletKeystore {lockGeneration=0;sessionResources=new AbortController();syntheticLeaderOrigin=false;constructor(storage,wallet){this.storage=storage;this.cached=wallet;}getUnlocked(){return this.cached;}assertUnlockedWallet(wallet){if(this.cached!==wallet||this.sessionResources.signal.aborted)throw new FirstNativeLeaderRefusal("wallet");}async loadKeystore(){return this.storage.value;}'+methods+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 class Area{value={fingerprint:'1'.repeat(64),encrypted:'ciphertext'};listeners=new Set<(key:string)=>void>();subscribe(fn:(key:string)=>void){this.listeners.add(fn);return()=>{this.listeners.delete(fn);};}}
 const policy=Object.freeze({walletFingerprint:'1'.repeat(64)}),wallet={fingerprint:policy.walletFingerprint},storage=new Area(),owners=new WeakMap(),enrollments=new WeakMap(),wallets=new WeakMap();
 let hold:Promise<void>|undefined,enter:(()=>void)|undefined,unlockFailure=false,cleared=0,wall=1000,mono=100;
 const values={FirstNativeLeaderRefusal,currentFirstNativeLeaderAdmission:()=>policy,firstNativeLeaderSurface:()=>{},firstNativeLeaderEnrollments:enrollments,firstNativeLeaderWallets:wallets,firstNativeLeaderAttempts:new WeakSet(),syntheticLeaderWallets:new WeakMap(),ltcWalletOwners:owners,KEYSTORE_KEY:'keystore',bytesToHex:(value:Uint8Array)=>Buffer.from(value).toString('hex'),sha256:(await import('@noble/hashes/sha256')).sha256,canonicalJson:JSON.stringify,unlockKeystore:async()=>{enter?.();await hold;if(unlockFailure)throw new FirstNativeLeaderRefusal('wallet');return{};},clearUnlockedWallet:()=>{cleared++;},WalletLockedError:Error,Date:{now:()=>wall},performance:{now:()=>mono}};
 const Actual=new Function(...Object.keys(values),code+';return WalletKeystore;')(...Object.values(values)),owner=new Actual(storage,wallet);owners.set(wallet,owner);
 return{Actual,owner,wallet,storage,policy,cleared:()=>cleared,now(value:number){wall=value;mono=value;},wrong(){unlockFailure=true;},hold(){let release!:()=>void,announce!:()=>void;hold=new Promise<void>(r=>{release=r;});const ready=new Promise<void>(r=>{announce=r;});enter=announce;return{release,ready};}};
}
test('actual enrollment bodies keep install original host and first funding consumption separate and one-use',async()=>{
 const f=await firstEnrollmentModel(),signal=new AbortController(),ref=await f.owner.captureFirstNativeLeaderEnrollment('inert-password',signal.signal),parent={},host={},attempt={};
 assert.equal(f.cleared(),1);assert.equal(f.Actual.assertFirstNativeLeaderEnrollment(ref,f.wallet,signal.signal),f.policy);
 assert.throws(()=>f.Actual.assertFirstNativeLeaderEnrollment({...ref},f.wallet));assert.throws(()=>f.Actual.assertFirstNativeLeaderEnrollment(ref,{...f.wallet}));assert.throws(()=>f.Actual.assertFirstNativeLeaderEnrollment(ref,f.wallet,new AbortController().signal));
 assert.throws(()=>f.Actual.bindFirstNativeLeaderOriginal(ref,f.wallet,signal.signal,parent));f.Actual.consumeFirstNativeLeaderInstallation(f.wallet,f.owner,f.storage);
 assert.throws(()=>f.Actual.consumeFirstNativeLeaderInstallation(f.wallet,f.owner,f.storage));f.Actual.completeFirstNativeLeaderInstallation(f.wallet,f.owner,f.storage);
 f.Actual.bindFirstNativeLeaderOriginal(ref,f.wallet,signal.signal,parent);assert.throws(()=>f.Actual.bindFirstNativeLeaderOriginal(ref,f.wallet,signal.signal,{}));
 f.Actual.claimFirstNativeLeaderHost(ref,f.wallet,parent,host);assert.throws(()=>f.Actual.claimFirstNativeLeaderHost(ref,f.wallet,parent,{}));
 f.Actual.consumeFirstNativeLeaderFunding(ref,f.wallet,parent,host,attempt);f.Actual.assertFirstNativeLeaderFunding(ref,f.wallet,parent,host,attempt);assert.throws(()=>f.Actual.consumeFirstNativeLeaderFunding(ref,f.wallet,parent,host,{}));assert.throws(()=>f.Actual.assertFirstNativeLeaderFunding(ref,f.wallet,parent,host,{}));
 signal.abort();assert.throws(()=>f.Actual.assertFirstNativeLeaderFunding(ref,f.wallet,parent,host,attempt));assert.equal(f.storage.listeners.size,0);
});
test('actual enrollment late cancellation password failure replacement storage drift and expiry cannot stamp custody',async()=>{
 for(const fault of ['cancel','generation','replacement','storage','synthetic','password','expiry']){
  const f=await firstEnrollmentModel(),signal=new AbortController();if(fault==='synthetic')f.owner.syntheticLeaderOrigin=true;if(fault==='password')f.wrong();
  if(fault==='synthetic'){await assert.rejects(f.owner.captureFirstNativeLeaderEnrollment('inert-password',signal.signal));continue;}
  const held=f.hold(),work=f.owner.captureFirstNativeLeaderEnrollment('inert-password',signal.signal);void work.catch(()=>{});await held.ready;
  if(fault==='cancel')signal.abort();if(fault==='generation')f.owner.lockGeneration++;if(fault==='replacement')f.owner.cached={...f.wallet};if(fault==='storage')for(const fn of [...f.storage.listeners])fn('keystore');if(fault==='expiry')f.now(32000);
  held.release();await assert.rejects(work);assert.equal(f.storage.listeners.size,0);assert.throws(()=>f.Actual.consumeFirstNativeLeaderInstallation(f.wallet,f.owner,f.storage));
 }
});

test('actual password verification retains original custody and never creates enrollment by itself',async()=>{
 const f=await catalogCodecFixture(),wallet=f.keystore.getUnlocked(),generation=f.keystore.captureSessionGeneration(),expiry=wallet.sessionExpiresAtMs;
 try{await f.keystore.verifyPassword(f.password,wallet);await assert.rejects(f.keystore.verifyPassword(crypto.randomUUID(),wallet));assert.equal(f.keystore.getUnlocked(),wallet);assert.equal(f.keystore.captureSessionGeneration(),generation);assert.equal(wallet.sessionExpiresAtMs,expiry);assert.throws(()=>WalletKeystore.consumeFirstNativeLeaderInstallation(wallet,f.keystore,f.storage));}
 finally{await f.keystore.lock();}
});
test('actual persistent-surface guard rejects foreign storage wrong extension and non-MV3 models',async()=>{
 const ts=(await import('typescript')).default,source=ts.createSourceFile('keystore.ts',await(await import('node:fs/promises')).readFile(new URL('../keystore.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='firstNativeLeaderSurface');assert(node);
 const code=ts.transpileModule(node.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 class Area{};class Derived extends Area{};const id='a'.repeat(32),runtime={id,getManifest:()=>({manifest_version:3})},location={protocol:'chrome-extension:',hostname:id};
 const guard=new Function('ChromeLocalStorage','location','globalThis','FirstNativeLeaderRefusal','extensionPageOk',code+';return firstNativeLeaderSurface;')(Area,location,{chrome:{runtime}},FirstNativeLeaderRefusal,extensionPageOkFor(location));
 guard(new Area(),{extensionId:id});assert.throws(()=>guard(new Derived(),{extensionId:id}));assert.throws(()=>guard({}, {extensionId:id}));runtime.id='b'.repeat(32);assert.throws(()=>guard(new Area(),{extensionId:id}));runtime.id=id;runtime.getManifest=()=>({manifest_version:2});assert.throws(()=>guard(new Area(),{extensionId:id}));
});

test('maker I/O creation can install its actual ledger but cannot claim or consume any funding host',async t=>{
 profileWriteLocks(t);const f=await syntheticCreationModel('synthetic-native-maker-io'),storage=new f.Area(),owner=new f.Actual(storage),signal=new AbortController();
 const reference=await owner.createSyntheticLeaderQualification(crypto.randomUUID(),signal.signal),wallet=owner.cached,host={};
 f.Actual.consumeSyntheticLeaderInstallation(wallet,owner,storage);
 assert.throws(()=>f.Actual.claimSyntheticLeaderHost(reference,wallet,host));
 assert.throws(()=>f.Actual.consumeSyntheticLeaderFunding(reference,wallet,host));
 assert.throws(()=>f.Actual.assertSyntheticLeaderFunding(reference,wallet,host));
 assert.throws(()=>f.Actual.assertSyntheticLeaderCreation({...reference},owner,wallet));
 f.Actual.assertSyntheticLeaderCreation(reference,owner,wallet);signal.abort();assert.throws(()=>f.Actual.assertSyntheticLeaderCreation(reference,owner,wallet));
});
