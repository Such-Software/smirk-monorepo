import assert from 'node:assert/strict';
import test from 'node:test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { WalletKeystore } from '../../../keystore';
import { InMemoryStorage } from '../../../state/platform';
import { SettlementStore } from '../settlement-store';
import { SettlementRefusal, settlementNamespace, settlementCaseId, settlementDigest,
  validateSettlementRecord, validateSettlementDescriptor, validateSettlementPolicy, type SettlementCodec, type SettlementCase } from '../settlement-record';

const hash = (n: number) => n.toString(16).padStart(64, '0');
const policy = JSON.stringify({ schema: 1, wowDestination: 'W'.repeat(97), wowMaxFee: '1000000000', wowFeePerWeight: '260000', wowFeeMask: '10000', wowRestoreOrigin: '883200', fundingValidUntil: '2000000000', wowMinConfirmations: 10, ltcLockMinConfirmations: 6, ltcReleaseMarginSeconds: 3600, refundSpendMinConfirmations: 6 });
const originalDescriptor = JSON.stringify({ schema: 1 });
const descriptor = JSON.stringify({ schema: 1, session32: hash(1), graphDigest32: hash(2), sourceV5Digest32: hash(3),
  readyLocatorId: hash(4), readyPreparedDigest32: hash(5), settlementNamespace32: hash(6),
  readyAcknowledgementDigest32: hash(7), reservationOperation32: hash(8), planDigest32: hash(9),
  authorityHistory32: hash(10), backendIdentity32: hash(11), unsignedLockTxid: hash(12), policyJson: policy, policyDigest32: settlementDigest(new TextEncoder().encode(policy)), recoveryDescriptorJson: originalDescriptor, recoveryDescriptorDigest32: settlementDigest(new TextEncoder().encode(originalDescriptor)) });
const namespace = settlementNamespace(hash(13));
const pending = (): SettlementCase => ({ schema: 1, kind: 'case', namespace, genesis: hash(14),
  id: settlementCaseId(namespace, descriptor), revision: 1, descriptor, phase: 'Pending', capsule: null });
const refused = (error: unknown) => { assert.ok(error instanceof SettlementRefusal); assert.ok(!error.message.includes('PRIVATE_CANARY')); return true; };

async function fixture() {
  const keystore = new WalletKeystore(new InMemoryStorage());
  const wallet = await keystore.createWallet({ mnemonic: generateMnemonic(wordlist), password: crypto.randomUUID(), iterations: 1000 });
  const codec = await keystore.captureSettlementCodec(wallet);
  return { keystore, wallet, codec };
}
function install(name: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  return () => { if (previous) Object.defineProperty(globalThis, name, previous); else Reflect.deleteProperty(globalThis, name); };
}

test('settlement records preserve Pending and reject a capsule until its exact digest is present', () => {
  const value = pending();
  assert.equal(validateSettlementRecord(value, namespace).kind, 'case');
  assert.throws(() => validateSettlementRecord({ ...value, phase: 'Ready' }, namespace), refused);
  assert.throws(() => validateSettlementRecord({ ...value, capsule: {} }, namespace), refused);
  const bytes = new Uint8Array(40).fill(23), ciphertextHex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
  const ready = { ...value, phase: 'Ready', capsule: { ciphertextHex, digest32: settlementDigest(bytes) } };
  const validated = validateSettlementRecord(ready, namespace);
  assert.equal(validated.kind, 'case');
  if (validated.kind === 'case') assert.equal(validated.phase, 'Ready');
  assert.throws(() => validateSettlementRecord({ ...ready, capsule: { ciphertextHex, digest32: hash(90) } }, namespace), refused);
});

test('every retained association contributes to the exact descriptor and capsule scope', () => {
  const value = pending();
  for (const key of ['session32', 'reservationOperation32']) {
    const altered = JSON.stringify({ ...JSON.parse(descriptor), [key]: hash(99) });
    assert.notEqual(settlementCaseId(namespace, altered), value.id);
    assert.throws(() => validateSettlementRecord({ ...value, descriptor: altered }, namespace), refused);
  }
  assert.throws(() => validateSettlementDescriptor(JSON.stringify({ ...JSON.parse(descriptor), approved: true })), refused);
  assert.throws(() => validateSettlementRecord(value, settlementNamespace(hash(90))), refused);
});

test('sealed index rejects duplicates, ordering changes and unbounded declared capsule sizes', () => {
  const index = { schema: 1, kind: 'index', namespace, genesis: hash(14), id: 'index', revision: 1,
    entries: [{ id: hash(1), envelopeDigest32: hash(2), byteLength: 80 }] };
  assert.equal(validateSettlementRecord(index, namespace).kind, 'index');
  for (const entries of [[...index.entries, ...index.entries],
    [{ id: hash(3), envelopeDigest32: hash(4), byteLength: 80 }, ...index.entries],
    [{ ...index.entries[0]!, byteLength: Number.MAX_SAFE_INTEGER }]])
    assert.throws(() => validateSettlementRecord({ ...index, entries }, namespace), refused);
});

test('record accessors are rejected before invoking foreign code', () => {
  let touched = false;
  const value = { ...pending(), get descriptor() { touched = true; throw new Error('PRIVATE_CANARY'); } };
  assert.throws(() => validateSettlementRecord(value, namespace), refused);
  assert.equal(touched, false);
});

test('actual wallet codec seals with fixed settlement purpose and authenticates every header', async () => {
  const f = await fixture();
  try {
    const anchor = { schema: 1 as const, kind: 'anchor' as const, id: 'anchor' as const,
      namespace: f.codec.namespace, genesis: hash(14), revision: 1, fingerprint: f.wallet.fingerprint };
    const sealed = f.codec.seal(anchor);
    assert.deepEqual(f.codec.open(sealed), anchor);
    for (const change of [{ revision: 2 }, { genesis: hash(99) }, { kind: 'index', id: 'index' }])
      assert.throws(() => f.codec.open({ ...sealed, ...change } as typeof sealed), refused);
    const recovery = await f.keystore.captureNativeRecoveryCatalogCodec(f.wallet);
    assert.throws(() => recovery.open(sealed as never));
  } finally { f.keystore.lock(); }
});

test('store requires the actual wallet and exact original codec brand', async () => {
  const f = await fixture();
  try {
    assert.throws(() => new SettlementStore(f.wallet, { ...f.codec }), refused);
    assert.throws(() => new SettlementStore({ ...f.wallet }, f.codec), refused);
    assert.throws(() => new SettlementStore(f.wallet, {} as SettlementCodec), refused);
    const store = new SettlementStore(f.wallet, f.codec); await store.close();
    await assert.rejects(store.readCase(hash(1)), refused);
  } finally { f.keystore.lock(); }
});

test('wallet lock revokes retained settlement encryption and inspection', async () => {
  const f = await fixture(), store = new SettlementStore(f.wallet, f.codec);
  f.keystore.lock(); await store.close();
  assert.throws(() => f.codec.assertCurrent(), refused);
  await assert.rejects(store.list(), refused);
});

test('missing platform support cannot be mistaken for an empty funded history', async () => {
  const f = await fixture(), restore = install('indexedDB', undefined), store = new SettlementStore(f.wallet, f.codec);
  try {
    await assert.rejects(store.enroll(), refused); await assert.rejects(store.list(), refused);
    await assert.rejects(store.observeCase(hash(1)), refused);
  } finally { await store.close(); restore(); f.keystore.lock(); }
});

test('blocked native opens retain their lock until the actual late request is retired', async () => {
  const f = await fixture(); let held = false, closed = 0, opened!: () => void;
  const started = new Promise<void>(resolve => { opened = resolve; });
  const request = { result: undefined as unknown, onsuccess: null as (() => void) | null };
  const db = { version: 1, objectStoreNames: { length: 2, contains: (name: string) => ['authority', 'cases'].includes(name) }, close() { closed++; } };
  const restores = [install('indexedDB', { open() { opened(); return request; } }), install('IDBKeyRange', {}),
    install('navigator', { locks: { async request(_name: string, _options: unknown, body: (lock: object) => Promise<unknown>) {
      held = true; try { return await body({}); } finally { held = false; }
    } } })];
  const store = new SettlementStore(f.wallet, f.codec);
  try {
    const reading = assert.rejects(store.list(), refused); await started;
    let retired = false; const closing = store.close().then(() => { retired = true; });
    await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(retired, false); assert.equal(held, true);
    request.result = db; request.onsuccess!(); await reading; await closing;
    assert.equal(held, false); assert.ok(closed > 0); assert.equal(retired, true);
  } finally { for (const reset of restores.reverse()) reset(); f.keystore.lock(); }
});


test('first-cell policy cannot lower confirmations or margins, add flags or rewrite canonical quantities', () => {
  assert.equal(validateSettlementPolicy(policy).wowMinConfirmations, 10);
  for (const change of [{ wowMinConfirmations: 1 }, { ltcLockMinConfirmations: 0 }, { ltcReleaseMarginSeconds: 600 },
    { refundSpendMinConfirmations: 1 }, { wowFeeMask: '0' }, { wowMaxFee: '01' }, { fundingValidUntil: '18446744073709551616' },
    { approved: true }]) assert.throws(() => validateSettlementPolicy(JSON.stringify({ ...JSON.parse(policy), ...change })), refused);
  assert.throws(() => validateSettlementPolicy(' ' + policy), refused);
  const changed = JSON.stringify({ ...JSON.parse(descriptor), policyJson: policy.replace('2000000000', '2000000001') });
  assert.throws(() => validateSettlementDescriptor(changed), refused);
});
