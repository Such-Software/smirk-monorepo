import assert from 'node:assert/strict';
import test from 'node:test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { WalletKeystore, type WalletWowLedgerCodec } from '../../../keystore';
import { InMemoryStorage } from '../../../state/platform';
import { canonicalJson } from '../../../state/session-state';
import { decodeNativeBackup } from '../settlement-backup';
import { authenticateNativeFollowerBackupBundle, validateCurrentFollowerCheckpointBundle, decodeNativeFollowerBackup, encodeNativeFollowerBackupBody,
  nativeFollowerBackupSourceFacts, nativeFollowerPurposeDigest, NativeFollowerBackupRefusal,
  NATIVE_FOLLOWER_BACKUP_ALGORITHM, NATIVE_FOLLOWER_BACKUP_PURPOSE, PORTABLE_FOLLOWER_BACKUP_PURPOSE,
  validateNativeFollowerBackupBundle } from '../follower-backup';

const h = (n: number) => n.toString(16).padStart(64, '0');
const encoder = new TextEncoder();
const digest = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
const closed = (error: unknown) => { assert.ok(error instanceof Error); assert.ok(!error.message.includes('PRIVATE_CANARY')); return true; };
/** Random disposable custody and opaque inner bytes, not a native recovery or funding proof. */
async function fixture(storage = new InMemoryStorage()) {
  const owner = new WalletKeystore(storage), written = new Set<string>();
  const unsubscribe = storage.subscribe(key => { written.add(key); });
  const wallet = await owner.createWallet({ mnemonic: generateMnemonic(wordlist), password: crypto.randomUUID(), iterations: 1000 });
  unsubscribe(); let keystoreKey: string | undefined;
  for (const key of written) {
    const value = await storage.get<{ fingerprint?: string; encryptedMnemonic?: string }>(key);
    if (value?.fingerprint === wallet.fingerprint && typeof value.encryptedMnemonic === 'string') keystoreKey = key;
  }
  assert.ok(keystoreKey, 'creation must persist an encrypted keystore for the actual wallet');
  const ledger = await owner.captureWowLedgerCodec(wallet);
  const snapshot = { schema: 1 as const, namespace: ledger.namespace, genesis: h(1), revision: 1, fence: h(2), operations: [] };
  const envelope = ledger.seal(snapshot), { ciphertext, ...header } = envelope;
  const checkpoint = crypto.getRandomValues(new Uint8Array(96));
  const source = { sourceCommit40: '01'.repeat(20), nativeInputsDigest32: h(3), productWasmDigest32: h(4), productGlueDigest32: h(5), walletWasmDigest32: h(6), algorithmId: NATIVE_FOLLOWER_BACKUP_ALGORITHM };
  const facts = nativeFollowerBackupSourceFacts(source);
  const wallet32 = digest(concatBytes(encoder.encode('Smirk/native-wallet-scope/v1\0'), hexToBytes(wallet.fingerprint), new Uint8Array([1])));
  const metadata = { schema: 1, kind: 'follower-recovery', wallet32, session32: h(7), graph32: h(8), ...facts,
    v4Digest32: h(9), v4Revision: '4', msg4Receipt32: h(10), baseCapsuleDigest32: h(11), checkpointDigest32: digest(checkpoint), revision: '1',
    policyDigest32: h(12), watchReceiptDigest32: h(13), targetDigest32: h(14), originalLtcProof32: h(15), c1: null, signedDeposit: null };
  const bundle = validateNativeFollowerBackupBundle({ schema: 1, kind: 'native-follower-backup', fingerprint: wallet.fingerprint, source,
    native: { schema: 1, locatorJson: canonicalJson({ wallet32, scope32: h(16), session32: metadata.session32, capsule32: metadata.baseCapsuleDigest32, namespace32: h(17) }),
      checkpointHex: bytesToHex(checkpoint), metadataJson: canonicalJson(metadata) },
    wow: { ledger: { ...header, ciphertextHex: bytesToHex(ciphertext) }, latch: { schema: 1, fingerprint: wallet.fingerprint, namespace: ledger.namespace, genesis: snapshot.genesis, state: 'Enrolled' } } });
  return { owner, wallet, storage, keystoreKey, ledger, snapshot, metadata, bundle, async close() { await owner.lock(); } };
}

test('actual follower archive codec separates purpose and authenticates the complete wallet ledger', async () => {
  const f = await fixture();
  try {
    const codec = await f.owner.captureNativeFollowerBackupCodec(f.wallet);
    WalletKeystore.assertNativeFollowerBackupCodec(codec, f.wallet);
    assert.equal(codec.generation,f.owner.captureSessionGeneration());
    assert.doesNotThrow(()=>codec.authenticate(f.bundle));
    const first = codec.seal(f.bundle), second = codec.seal(f.bundle);
    assert.notDeepEqual(first, second);
    assert.equal(decodeNativeFollowerBackup(first).header.purpose, NATIVE_FOLLOWER_BACKUP_PURPOSE);
    assert.deepEqual(codec.open(first), f.bundle);
    assert.throws(() => decodeNativeBackup(first), closed);
    assert.throws(() => WalletKeystore.assertNativeFollowerBackupCodec({ ...codec }, f.wallet), closed);
    codec.close(); assert.throws(() => codec.open(first), closed);
    assert.throws(()=>codec.authenticate(f.bundle),closed);
  } finally { await f.close(); }
});

test('portable archive keeps all three predecessor records and binds its version', async () => {
  const f = await fixture();
  try {
    const locator = JSON.parse(f.bundle.native.locatorJson);
    const original = digest(concatBytes(encoder.encode('Smirk/protocol-vault/async-namespace/v2\0'), hexToBytes(locator.session32)));
    const protocol = [
      { role: 'outbox', namespace32: locator.scope32, fence: { version: 1, token32: h(51), state: 'held' }, ciphertextHex: 'ab'.repeat(48) },
      { role: 'original', namespace32: original, fence: { version: 1, token32: h(52), state: 'held' }, ciphertextHex: 'cd'.repeat(48) },
      { role: 'recovery', namespace32: locator.namespace32, fence: { version: 1, token32: h(53), state: 'held' }, ciphertextHex: f.bundle.native.checkpointHex },
    ];
    const backend = { url: 'http://127.0.0.1:12345', apiStyle: 'namespaced' };
    const bundle = validateNativeFollowerBackupBundle({ ...f.bundle, schema: 2, protocol, backend });
    const codec = await f.owner.captureNativeFollowerBackupCodec(f.wallet);
    try {
      const archive = codec.seal(bundle);
      assert.equal(decodeNativeFollowerBackup(archive).header.purpose, PORTABLE_FOLLOWER_BACKUP_PURPOSE);
      assert.deepEqual(codec.open(archive), bundle);
      const successor = crypto.getRandomValues(new Uint8Array(112));
      const current = { ...bundle.native, checkpointHex: bytesToHex(successor),
        metadataJson: canonicalJson({ ...f.metadata, checkpointDigest32: digest(successor), revision: '2' }) };
      assert.throws(() => validateNativeFollowerBackupBundle({ ...bundle, native: current }), closed);
      const authenticated = validateCurrentFollowerCheckpointBundle(bundle, current, bundle.wow);
      assert.equal(authenticated.schema, 1);
      assert.equal(authenticated.native.checkpointHex, bytesToHex(successor));
      assert.doesNotThrow(() => codec.authenticate(authenticated));
      for (const change of [
        (copy: typeof protocol) => { copy[2]!.ciphertextHex = 'aa'.repeat(48); },
        (copy: typeof protocol) => { copy[1]!.namespace32 = h(80); },
        (copy: typeof protocol) => { copy[0]!.fence.state = 'released'; },
        (copy: typeof protocol) => { copy.pop(); },
      ]) {
        const copy = structuredClone(protocol); change(copy);
        assert.throws(() => validateNativeFollowerBackupBundle({ ...f.bundle, schema: 2, protocol: copy, backend }), closed);
      }
    } finally { codec.close(); }
  } finally { await f.close(); }
});

test('archive ciphertext corruption, foreign custody and ledger tampering refuse', async () => {
  const f = await fixture(), foreign = await fixture();
  try {
    const codec = await f.owner.captureNativeFollowerBackupCodec(f.wallet), other = await foreign.owner.captureNativeFollowerBackupCodec(foreign.wallet);
    const archive = codec.seal(f.bundle);
    for (const index of [0, 12, archive.length - 1]) {
      const changed = new Uint8Array(archive); changed[index] = changed[index]! ^ 1;
      assert.throws(() => codec.open(changed), closed);
    }
    assert.throws(() => codec.open(archive.subarray(0, archive.length - 1)), closed);
    assert.throws(() => other.open(archive), closed);
    const changed = structuredClone(f.bundle), ciphertext = hexToBytes(changed.wow.ledger.ciphertextHex);
    ciphertext[0] = ciphertext[0]! ^ 1;
    (changed.wow.ledger as { ciphertextHex: string }).ciphertextHex = bytesToHex(ciphertext);
    assert.notDeepEqual(changed, f.bundle);
    assert.throws(() => codec.seal(changed), closed);
    assert.throws(()=>codec.authenticate(changed),closed);
    codec.close(); other.close();
  } finally { await f.close(); await foreign.close(); }
});

test('native source, original association and canonical bounded archive data remain exact', async () => {
  const f = await fixture();
  try {
    for (const change of [
      (v: any) => { v.source.productWasmDigest32 = h(90); },
      (v: any) => { const checkpoint = hexToBytes(v.native.checkpointHex); checkpoint[0] = checkpoint[0]! ^ 1; v.native.checkpointHex = bytesToHex(checkpoint); },
      (v: any) => { v.native.locatorJson = canonicalJson({ ...JSON.parse(v.native.locatorJson), session32: h(90) }); },
      (v: any) => { v.wow.latch.genesis = h(90); },
      (v: any) => { v.native.metadataJson = canonicalJson({ ...JSON.parse(v.native.metadataJson), readiness: true }); },
      (v: any) => { v.native.metadataJson = canonicalJson({ ...JSON.parse(v.native.metadataJson), revision: '01' }); },
    ]) { const changed = structuredClone(f.bundle); change(changed); assert.notDeepEqual(changed, f.bundle); assert.throws(() => validateNativeFollowerBackupBundle(changed), closed); }
    const getter = { ...f.bundle }; Object.defineProperty(getter, 'source', { get() { throw new Error('PRIVATE_CANARY'); } });
    assert.throws(() => validateNativeFollowerBackupBundle(getter), closed);
    assert.throws(() => encodeNativeFollowerBackupBody({ ...f.bundle, extra: f.bundle }), closed);
    const nested = { ...f.bundle, extra: {} as unknown }; nested.extra = nested;
    assert.throws(() => validateNativeFollowerBackupBundle(nested), closed);
  } finally { await f.close(); }
});

test('copied expiry cannot renew a captured follower archive codec', async () => {
  const f = await fixture(), wall = Date.now;
  try {
    const began = wall(); f.wallet.sessionExpiresAtMs = began + 1000;
    const codec = await f.owner.captureNativeFollowerBackupCodec(f.wallet);
    delete f.wallet.sessionExpiresAtMs; Date.now = () => began + 1001;
    assert.throws(() => codec.assertCurrent(), closed);
    Date.now = wall;
    assert.throws(() => codec.assertCurrent(), closed);
    codec.close();
  } finally { Date.now = wall; await f.close(); }
});

test('wallet lock and encrypted-keystore replacement retire captured archive custody', async () => {
  for (const action of ['lock', 'replace'] as const) {
    const f = await fixture();
    try {
      const codec = await f.owner.captureNativeFollowerBackupCodec(f.wallet);
      if (action === 'lock') await f.owner.lock(); else await f.storage.set(f.keystoreKey, null);
      assert.throws(() => codec.seal(f.bundle), closed); codec.close();
    } finally { await f.close(); }
  }
});

test('model ledger association checks exact follower purpose and Signed transaction without minting authority', async () => {
  const f = await fixture();
  try {
    const purpose = { schema: 1, bindingDigest32: h(40), targetDigest32: f.metadata.targetDigest32, recoveryPolicyDigest32: f.metadata.policyDigest32,
      baseCapsuleDigest32: f.metadata.baseCapsuleDigest32, queryDigest32: h(41) };
    const meta = { ...f.metadata, c1: { operation32: h(42), planDigest32: h(43), purposeDigest32: nativeFollowerPurposeDigest(purpose) },
      signedDeposit: { transaction32: h(44), wireDigest32: h(45) } };
    const bundle = { ...f.bundle, native: { ...f.bundle.native, metadataJson: canonicalJson(meta) } };
    const row = { id32: h(42), kind: 'FollowerWow', phase: 'Signed', planDigest32: h(43), purpose, signed: { txid: h(44), wireDigest32: h(45) } };
    // This codec models the already authenticated row only; no genuine native signature is claimed.
    const codec = { fingerprint: f.wallet.fingerprint, namespace: f.ledger.namespace, open: () => ({ ...f.snapshot, operations: [row] }) } as unknown as WalletWowLedgerCodec;
    assert.ok(authenticateNativeFollowerBackupBundle(bundle, codec));
    for (const change of [() => { row.kind = 'OrdinaryWow'; }, () => { row.signed.txid = h(90); }, () => { row.purpose.queryDigest32 = h(90); }]) {
      const copy = structuredClone(row); change(); assert.throws(() => authenticateNativeFollowerBackupBundle(bundle, codec), closed); Object.assign(row, copy);
    }
  } finally { await f.close(); }
});

test('actual expired-keystore guard reports follower custody loss and cannot revive', async () => {
  const f = await fixture(), wall = Date.now;
  try {
    const began = wall(); f.wallet.sessionExpiresAtMs = began + 1000;
    const codec = await f.owner.captureNativeFollowerBackupCodec(f.wallet);
    Date.now = () => began + 1001;
    assert.throws(() => codec.assertCurrent(), error => error instanceof NativeFollowerBackupRefusal && error.cause === 'wallet_changed');
    Date.now = wall;
    assert.throws(() => codec.assertCurrent(), closed); codec.close();
  } finally { Date.now = wall; await f.close(); }
});

test('capture preserves known or unknown first cause when retirement also refuses', async () => {
  class FaultStorage extends InMemoryStorage {
    readFault: 'none' | 'missing' | 'unknown' = 'none'; failDetach = false;
    override async readPresence<T>(key: string) {
      if (this.readFault === 'missing') return { present: false as const };
      if (this.readFault === 'unknown') throw undefined;
      return super.readPresence<T>(key);
    }
    override subscribe(listener: (key: string) => void) {
      const detach = super.subscribe(listener);
      return () => { detach(); if (this.failDetach) throw new Error('PRIVATE_CANARY'); };
    }
  }
  for (const fault of ['missing', 'unknown'] as const) {
    const storage = new FaultStorage(), f = await fixture(storage);
    try {
      storage.readFault = fault; storage.failDetach = true;
      await assert.rejects(f.owner.captureNativeFollowerBackupCodec(f.wallet), error => {
        assert.ok(error instanceof AggregateError);
        assert.ok(error.errors[0] instanceof NativeFollowerBackupRefusal);
        assert.equal(error.errors[0].cause, fault === 'missing' ? 'keystore_missing' : 'capture');
        assert.ok(error.errors[1] instanceof NativeFollowerBackupRefusal);
        assert.equal(error.errors[1].cause, 'retirement');
        assert.ok(!String(error).includes('PRIVATE_CANARY')); return true;
      });
    } finally { storage.readFault = 'none'; storage.failDetach = false; await f.close(); }
  }
});
