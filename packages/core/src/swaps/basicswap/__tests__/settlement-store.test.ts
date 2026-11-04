import assert from 'node:assert/strict';
import test from 'node:test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { WalletKeystore } from '../../../keystore';
import { InMemoryStorage } from '../../../state/platform';
import { SettlementStore } from '../settlement-store';
import { SettlementRefusal, settlementNamespace, settlementCaseId, settlementDigest, settlementEnvelopeDigest,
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
    assert.deepEqual(await store.readRecoverySummaries(), { state: 'unknown', reason: 'unavailable' });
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

/** Inert IDB transport only. Authentication uses the genuine wallet codec above. */
function summaryDatabase(codec: SettlementCodec, records: readonly SettlementCase[], options: { missing?: boolean; corrupt?: boolean; busy?: boolean; lockAtCursor?: () => void } = {}) {
  const genesis = hash(14), rows = records.map(record => [ `${codec.namespace}:${record.id}`, codec.seal(record) ] as const).sort((a, b) => a[0].localeCompare(b[0]));
  const index = codec.seal({ schema: 1, kind: 'index', namespace: codec.namespace, genesis, id: 'index', revision: 1,
    entries: rows.map(([key, envelope]) => ({ id: key.slice(-64), envelopeDigest32: settlementEnvelopeDigest(envelope), byteLength: envelope.ciphertext.length })) });
  const anchor = codec.seal({ schema: 1, kind: 'anchor', namespace: codec.namespace, genesis, id: 'anchor', revision: 1, fingerprint: codec.fingerprint });
  if (options.corrupt && rows.at(-1)) rows.at(-1)![1].ciphertext[40] ^= 1;
  const modes: string[] = []; let cursors = 0, opened = 0, writes = 0;
  const db = { version: 1, objectStoreNames: { length: 2, contains: (name: string) => ['authority', 'cases'].includes(name) }, close() {},
    transaction(_stores: unknown, mode: string) {
      modes.push(mode); assert.equal(mode, 'readonly'); let pending = 0, ended = false;
      const tx = { durability: 'strict', error: null, onerror: null, onabort: null as (() => void) | null, oncomplete: null as (() => void) | null,
        abort() { if (!ended) { ended = true; queueMicrotask(() => tx.onabort?.()); } },
        objectStore(name: string) {
          const request = (value: unknown) => { const req = { result: value, onsuccess: null as (() => void) | null }; pending++;
            queueMicrotask(() => { if (!ended) req.onsuccess?.(); pending--; queueMicrotask(() => { if (!ended && pending === 0) { ended = true; tx.oncomplete?.(); } }); }); return req; };
          return { keyPath: null, autoIncrement: false, indexNames: { length: 0 },
            get(key: string) { return request(options.missing ? undefined : key.endsWith(':anchor') ? anchor : index); },
            getAllKeys() { return request(rows.map(([key]) => key)); },
            openCursor() { cursors++; options.lockAtCursor?.(); let at = 0; const req = request(null) as ReturnType<typeof request>;
              const advance = () => { const row = rows[at++]; req.result = row ? { key: row[0], value: row[1], continue: () => { pending++; queueMicrotask(() => { if (!ended) { advance(); req.onsuccess?.(); } pending--; queueMicrotask(() => { if (!ended && pending === 0) { ended = true; tx.oncomplete?.(); } }); }); } } : null; };
              advance(); return req;
            },
            put() { writes++; throw new Error('readonly test transport'); }, add() { writes++; throw new Error('readonly test transport'); },
          };
        },
      }; return tx;
    },
  };
  const resets = [install('indexedDB', { open() { opened++; const req = { result: db, onsuccess: null as (() => void) | null }; queueMicrotask(() => req.onsuccess?.()); return req; } }),
    install('IDBKeyRange', { bound: (...values: unknown[]) => values }), install('navigator', { locks: { request: async (_name: string, _opts: unknown, body: (value: object | null) => unknown) => body(options.busy ? null : {}) } })];
  return { modes, stats: () => ({ cursors, opened, writes }), restore: () => { for (const reset of resets.reverse()) reset(); } };
}
function walletCase(codec: SettlementCodec, operation: number, phase: 'Pending' | 'Ready'): SettlementCase {
  const text = JSON.stringify({ ...JSON.parse(descriptor), reservationOperation32: hash(operation) });
  const bytes = new Uint8Array(40).fill(23);
  return { ...pending(), namespace: codec.namespace, id: settlementCaseId(codec.namespace, text), descriptor: text, phase,
    capsule: phase === 'Ready' ? { ciphertextHex: Array.from(bytes, n => n.toString(16).padStart(2, '0')).join(''), digest32: settlementDigest(bytes) } : null };
}

test('summary inspection serially authenticates all rows in one readonly snapshot without exposing retained payloads', async () => {
  const f = await fixture(), records = [walletCase(f.codec, 30, 'Pending'), walletCase(f.codec, 31, 'Ready')], db = summaryDatabase(f.codec, records), store = new SettlementStore(f.wallet, f.codec);
  try {
    const first = await store.readRecoverySummaries(), second = await store.readRecoverySummaries();
    assert.deepEqual(first, second); assert.equal(first.state, 'ready');
    if (first.state !== 'ready') return;
    assert.deepEqual(first.summaries.map(row => row.phase).sort(), ['Pending', 'Ready']);
    for (const row of first.summaries) {
      assert.deepEqual(Object.keys(row).sort(), ['backendIdentity32', 'fundingValidUntil', 'id', 'phase', 'unsignedLockTxid'].sort());
      assert.equal(row.backendIdentity32, hash(11)); assert.equal(row.fundingValidUntil, '2000000000'); assert.ok(Object.isFrozen(row));
    }
    assert.ok(Object.isFrozen(first.summaries)); assert.equal(db.stats().writes, 0); assert.equal(db.stats().cursors, 2);
    assert.deepEqual(db.modes, ['readonly', 'readonly']);
  } finally { await store.close(); db.restore(); f.keystore.lock(); }
});

test('only an authenticated empty catalog reports no records; unavailable, busy, corrupt and locked reads remain distinct unknowns', async () => {
  for (const expected of ['empty', 'unavailable', 'conflict', 'corrupt', 'locked'] as const) {
    const f = await fixture(); const records = expected === 'empty' ? [] : [walletCase(f.codec, 30, 'Pending'), walletCase(f.codec, 31, 'Ready')];
    const db = summaryDatabase(f.codec, records, { missing: expected === 'unavailable', busy: expected === 'conflict', corrupt: expected === 'corrupt', lockAtCursor: expected === 'locked' ? () => f.keystore.lock() : undefined });
    const store = new SettlementStore(f.wallet, f.codec);
    try {
      const result = await store.readRecoverySummaries();
      assert.deepEqual(result, expected === 'empty' ? { state: 'ready', summaries: [] } : { state: 'unknown', reason: expected });
      assert.equal(db.stats().writes, 0);
      if (expected === 'locked') assert.deepEqual(await store.readRecoverySummaries(), { state: 'unknown', reason: 'locked' });
    } finally { await store.close(); db.restore(); f.keystore.lock(); }
  }
});


test('backup snapshot never treats unsupported storage or a revoked actual wallet as empty', async () => {
  const f = await fixture(), restore = install('indexedDB', undefined), store = new SettlementStore(f.wallet, f.codec);
  try {
    await assert.rejects(store.snapshotCiphertextsForBackup(), refused);
    f.keystore.lock(); await assert.rejects(store.snapshotCiphertextsForBackup(), refused);
  } finally { await store.close(); restore(); f.keystore.lock(); }
});

test('settlement import refuses caller labels without recreating missing authority',async()=>{
 const f=await fixture(),store=new SettlementStore(f.wallet,f.codec),restore=install('indexedDB',undefined);
 try{await assert.rejects(store.restoreNativeBackupRows({type:'native-settlement-restore'}));await assert.rejects(store.verifyNativeBackupRows({type:'native-settlement-restore'}));}
 finally{await store.close();restore();await f.keystore.lock();}
});

test('readonly restart labels cannot bypass the SettlementStore actual wallet codec',async()=>{
 const f=await fixture(),store=new SettlementStore(f.wallet,f.codec);try{await assert.rejects(store.verifyNativeRestartRows({type:'native-settlement-restart'}));}finally{await store.close();await f.keystore.lock();}
});
