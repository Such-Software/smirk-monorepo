import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { WalletKeystore } from '../../keystore';
import { generateMnemonicPhrase } from '../../hd';
import { InMemoryStorage } from '../../state/platform';
import {
  grinSessionOriginalDigest, grinSessionSignedDigest, grinSessionReplyDigest, grinSessionDigest,
  validateGrinSessionRecord, GrinSessionRefusal, type GrinSessionRecord, type GrinSessionCodec, type GrinSessionEnvelope, type GrinSessionRef,
} from '../grin-session';
import { GrinSessionStore } from '../grin-session-store';
const id = '00000000-0000-4000-8000-000000000001';
async function fixture() {
  const owner = new WalletKeystore(new InMemoryStorage());
  const password = randomBytes(32).toString('hex');
  const wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password });
  const codec = await owner.captureGrinSessionCodec(wallet);
  const original = { slateJson: JSON.stringify({ id, sta: 'I1' }), contextJson: JSON.stringify({ private: randomBytes(32).toString('hex') }), armored: 'synthetic original envelope', inputsJson: '[]', ownOutputJson: '{}' };
  const record: GrinSessionRecord = { schema: 1, namespace: codec.namespace, slateId: id, genesis: randomBytes(32).toString('hex'), revision: 0, flow: 'invoice', role: 'initiator', phase: 'awaiting_response', original, originalDigest: grinSessionOriginalDigest(original) };
  return { owner, wallet, codec, record, password };
}
test('Grin context is sealed under actual wallet custody and authenticates every envelope identity', async () => {
  const { owner, codec, record, password } = await fixture();
  try {
    const envelope = codec.seal(record);
    assert.ok(!new TextDecoder().decode(envelope.ciphertext).includes(record.original.contextJson));
    assert.ok(codec.open(envelope).original.contextJson === record.original.contextJson);
    for (const changed of [{ ...envelope, revision: 1 }, { ...envelope, slateId: '00000000-0000-4000-8000-000000000002' }, { ...envelope, genesis: randomBytes(32).toString('hex') }])
      assert.throws(() => codec.open(changed), GrinSessionRefusal);
    const corrupted = structuredClone(envelope); corrupted.ciphertext[corrupted.ciphertext.length - 1]! ^= 1;
    assert.throws(() => codec.open(corrupted), GrinSessionRefusal);
    const foreign = await fixture();
    try { assert.throws(() => foreign.codec.open(envelope), GrinSessionRefusal); }
    finally { foreign.owner.lock(); }
    owner.lock();
    assert.throws(() => codec.open(envelope));
    const unlocked = await owner.unlock(password), fresh = await owner.captureGrinSessionCodec(unlocked);
    assert.ok(fresh.open(envelope).original.contextJson === record.original.contextJson);
    assert.throws(() => codec.open(envelope));
  } finally { owner.lock(); }
});
test('Grin record rejects unbound response and signed bytes without losing original context', async () => {
  const { owner, codec, record } = await fixture();
  try {
    const response = { slateJson: JSON.stringify({ id, sta: 'I2' }), digest: '' };
    response.digest = grinSessionDigest(response.slateJson);
    const bound: GrinSessionRecord = { ...record, revision: 1, phase: 'response_bound', response };
    assert.ok(validateGrinSessionRecord(bound, codec.namespace).originalDigest === record.originalDigest);
    assert.throws(() => validateGrinSessionRecord({ ...bound, response: { ...response, slateJson: JSON.stringify({ id, sta: 'S2' }) } }, codec.namespace));
    assert.throws(() => validateGrinSessionRecord({ ...record, original: { ...record.original, contextJson: '{}' } }, codec.namespace));
    const unsignedDigest = { txJson: '{}', txBytesHex: '0102', responseDigest: response.digest, slateJson: JSON.stringify({ id, sta: 'I3' }), kernelExcessHex: '08' + randomBytes(32).toString('hex') };
    const signed = { ...unsignedDigest, digest: grinSessionSignedDigest(unsignedDigest) };
    const committed: GrinSessionRecord = { ...bound, revision: 2, phase: 'signed', signed };
    assert.ok(codec.open(codec.seal(committed)).signed?.txBytesHex === signed.txBytesHex);
    for (const delta of [{ txBytesHex: '0304' }, { responseDigest: randomBytes(32).toString('hex') }, { txJson: '{"changed":true}' }])
      assert.throws(() => validateGrinSessionRecord({ ...committed, signed: { ...signed, ...delta } }, codec.namespace));
    assert.throws(() => validateGrinSessionRecord({ ...committed, phase: 'awaiting_response' }, codec.namespace));
    assert.throws(() => validateGrinSessionRecord({ ...record, role: 'responder' }, codec.namespace));
  } finally { owner.lock(); }
});
test('Grin phases require durable attempt binding and reject credential-bearing backend URLs', async () => {
  const { owner, codec, record } = await fixture();
  try {
    assert.throws(() => validateGrinSessionRecord({ ...record, phase: 'submitted' }, codec.namespace));
    assert.throws(() => validateGrinSessionRecord({ ...record, unexpected: true }, codec.namespace));
    const response = { slateJson: JSON.stringify({ id, sta: 'I2' }), digest: '' }; response.digest = grinSessionDigest(response.slateJson);
    const initialSigned = { txJson: '{}', txBytesHex: '0102', responseDigest: response.digest, slateJson: JSON.stringify({ id, sta: 'I3' }), kernelExcessHex: '08' + randomBytes(32).toString('hex') };
    const signed = { ...initialSigned, digest: grinSessionSignedDigest(initialSigned) };
    const state: GrinSessionRecord = { ...record, revision: 3, phase: 'submission_unknown', response, signed, submission: { attemptId: randomBytes(32).toString('hex'), backendUrl: 'https://backend.example.invalid/api/v1', apiStyle: 'namespaced' } };
    assert.ok(codec.open(codec.seal(state)).phase === 'submission_unknown');
    for (const backendUrl of ['https://backend.example.invalid/api/v1?token=synthetic', 'https://backend.example.invalid/api/v1#fragment', 'file:///api/v1'])
      assert.throws(() => validateGrinSessionRecord({ ...state, submission: { ...state.submission, backendUrl } }, codec.namespace));
  } finally { owner.lock(); }
});
test('Missing IndexedDB and WebLocks refuse without any process-local persistence fallback', async () => {
  const { owner, codec, record } = await fixture();
  const store = new GrinSessionStore(codec);
  try {
    await assert.rejects(store.create({ slateId: record.slateId, flow: record.flow, original: record.original }), error => error instanceof GrinSessionRefusal && error.cause === 'unsupported');
    await assert.rejects(store.listSelectionHolds(), error => error instanceof GrinSessionRefusal && error.cause === 'unsupported');
    await store.close(); await store.close();
    await assert.rejects(store.read({ namespace: codec.namespace, slateId: id }), error => error instanceof GrinSessionRefusal && error.cause === 'closed');
  } finally { await store.close(); owner.lock(); }
});

test('Responder preparation and exact reply remain sealed with every producer input', async () => {
  const { owner, codec, record } = await fixture();
  try {
    const original = { ...record.original, slateJson: JSON.stringify({ id, sta: 'I1', amt: '100', fee: '0' }), contextJson: 'null', inputsJson: '[]', ownOutputJson: 'null' };
    const prepared = { inputSlateJson: original.slateJson, inputsJson: '[]', outputPath: [0, 0, 7, 0] as [number, number, number, number],
      kernelNonceHex: randomBytes(32).toString('hex'), kernelOffsetHex: randomBytes(32).toString('hex'),
      bpRewindNonceHex: randomBytes(32).toString('hex'), bpPrivateNonceHex: randomBytes(32).toString('hex'),
      address: 'synthetic-public-address', peerAddress: null, amount: 100, approvedFee: 23_000_000 };
    const pending: GrinSessionRecord = { ...record, original, originalDigest: grinSessionOriginalDigest(original), role: 'responder', phase: 'responder_prepared', prepared };
    const reopened = codec.open(codec.seal(pending));
    assert.ok(reopened.prepared?.kernelNonceHex === prepared.kernelNonceHex);
    assert.ok(reopened.prepared?.kernelOffsetHex === prepared.kernelOffsetHex);
    assert.throws(() => codec.seal({ ...pending, prepared: { ...prepared, unexpected: true } } as GrinSessionRecord));
    assert.throws(() => codec.seal({ ...pending, phase: 'reply_committed' }));
    assert.throws(() => codec.seal({ ...pending, role: 'initiator' }));
  } finally { owner.lock(); }
});

test('Public initiator round exposure does not imply signature exposure or permit cancelled finalization', async () => {
  const { owner, codec, record } = await fixture();
  try {
    const cancelled: GrinSessionRecord = { ...record, exposed: true, phase: 'cancelled', revision: 1 };
    assert.ok(codec.open(codec.seal(cancelled)).phase === 'cancelled');
    assert.throws(() => codec.seal({ ...cancelled, phase: 'response_bound' }));
  } finally { owner.lock(); }
});

test('A writable durability downgrade refuses before body execution and waits for terminal abort', async () => {
  const { owner, codec } = await fixture();
  const store = new GrinSessionStore(codec);
  let aborted = false, bodyCalled = false, settled = false;
  const tx = { durability: 'relaxed', onabort: null as (() => void) | null, onerror: null, oncomplete: null,
    abort() { aborted = true; }, objectStore() { bodyCalled = true; throw new Error('Synthetic downgraded body executed'); } };
  try {
    const internal = store as unknown as { transact(db: unknown, mode: IDBTransactionMode, body: () => void): Promise<unknown> };
    const pending = internal.transact({ transaction: () => tx }, 'readwrite', () => { bodyCalled = true; });
    const result = pending.then(() => { settled = true; }, error => { settled = true; throw error; });
    void result.catch(() => undefined);
    await Promise.resolve();
    assert.ok(aborted && !bodyCalled && !settled);
    tx.onabort!();
    await assert.rejects(result, error => error instanceof GrinSessionRefusal && error.cause === 'unsupported');
  } finally { await store.close(); owner.lock(); }
});

// A controlled transaction/cursor host isolates enumeration and native-terminal
// ordering. Actual wallet codecs authenticate every record; browser IDB/locks
// remain covered by the separate persistence lane.
type SelectionRow = { key: unknown; value: unknown };
function selectionHost(codec: GrinSessionCodec, rows: SelectionRow[], options: { autoComplete?: boolean; earlyCompleteAt?: number } = {}) {
  const rangeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange');
  Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: { bound: () => ({}) } });
  const store = new GrinSessionStore(codec);
  let position = 0, aborted = false, cursorEnded = false;
  const request = { result: null as unknown, onsuccess: null as (() => void) | null };
  const tx = {
    onabort: null as (() => void) | null, onerror: null as (() => void) | null,
    oncomplete: null as (() => void) | null, durability: 'strict',
    abort() { aborted = true; queueMicrotask(() => tx.onabort?.()); },
    objectStore() { return { openCursor() { queueMicrotask(advance); return request; } }; },
  };
  function advance() {
    if (aborted) return;
    if (options.earlyCompleteAt === position) { tx.oncomplete?.(); return; }
    const row = rows[position];
    request.result = row ? { key: row.key, value: row.value, continue() { position++; queueMicrotask(advance); } } : null;
    if (!row) cursorEnded = true;
    request.onsuccess?.();
    if (!row && options.autoComplete !== false) queueMicrotask(() => tx.oncomplete?.());
  }
  const db = { transaction: () => tx } as unknown as IDBDatabase;
  const internal = store as unknown as { locked<T>(ref: GrinSessionRef, work: (db: IDBDatabase) => Promise<T>): Promise<T> };
  internal.locked = async (_ref, work) => await work(db);
  return {
    store, complete: () => tx.oncomplete?.(), cursorEnded: () => cursorEnded,
    restore() {
      if (rangeDescriptor) Object.defineProperty(globalThis, 'IDBKeyRange', rangeDescriptor);
      else Reflect.deleteProperty(globalThis, 'IDBKeyRange');
    },
  };
}
const selectionInput = () => ({ path: [0, 0, 1, 0], amount: 100,
  commitment_hex: '08' + randomBytes(32).toString('hex'), is_coinbase: false });
function selectionRecord(template: GrinSessionRecord, role: GrinSessionRecord['role'], flow: GrinSessionRecord['flow'],
  phase: GrinSessionRecord['phase'], inputs: unknown): GrinSessionRecord {
  const slateId = randomUUID();
  const original = { ...template.original, slateJson: JSON.stringify({ id: slateId, sta: flow === 'send' ? 'S1' : 'I1', amt: '100', fee: '0' }),
    inputsJson: JSON.stringify(inputs), ownOutputJson: 'null' };
  const record: GrinSessionRecord = { schema: 1, namespace: template.namespace, slateId,
    genesis: randomBytes(32).toString('hex'), revision: 0, role, flow, phase, original,
    originalDigest: grinSessionOriginalDigest(original) };
  if (role === 'responder') {
    record.prepared = { inputSlateJson: original.slateJson, inputsJson: original.inputsJson,
      outputPath: [0, 0, 2, 0], kernelNonceHex: randomBytes(32).toString('hex'), kernelOffsetHex: randomBytes(32).toString('hex'),
      bpRewindNonceHex: randomBytes(32).toString('hex'), bpPrivateNonceHex: randomBytes(32).toString('hex'),
      address: 'synthetic-public-address', peerAddress: null, amount: 100, approvedFee: 0 };
    if (phase === 'reply_committed') {
      const reply = { slateJson: JSON.stringify({ id: slateId, sta: flow === 'send' ? 'S2' : 'I2' }), armored: 'synthetic reply',
        contextJson: '{}', ownOutputJson: 'null', kernelExcessHex: '08' + randomBytes(32).toString('hex') };
      record.reply = { ...reply, digest: grinSessionReplyDigest(reply) };
    }
  }
  if (phase === 'submission_unknown') {
    const slateJson = JSON.stringify({ id: slateId, sta: flow === 'send' ? 'S2' : 'I2' });
    record.response = { slateJson, digest: grinSessionDigest(slateJson) };
    const signed = { txJson: '{}', txBytesHex: '0102', responseDigest: record.response.digest,
      slateJson: JSON.stringify({ id: slateId, sta: flow === 'send' ? 'S3' : 'I3' }), kernelExcessHex: '08' + randomBytes(32).toString('hex') };
    record.signed = { ...signed, digest: grinSessionSignedDigest(signed) };
    record.submission = { attemptId: randomBytes(32).toString('hex'), backendUrl: 'https://backend.example.invalid/api/v1', apiStyle: 'namespaced' };
  }
  return record;
}
function selectionRow(codec: GrinSessionCodec, record: GrinSessionRecord): SelectionRow {
  return { key: [record.namespace, record.slateId], value: codec.seal(record) };
}

test('selection holds authenticate all history and project only unresolved spend commitments', async () => {
  const { owner, codec, record } = await fixture();
  const legacyInput = selectionInput();
  const { is_coinbase: _omitted, ...legacyWithoutFlag } = legacyInput;
  const holding = [
    selectionRecord(record, 'initiator', 'send', 'awaiting_response', [selectionInput()]),
    selectionRecord(record, 'initiator', 'send', 'legacy_preserved', [legacyWithoutFlag]),
    selectionRecord(record, 'initiator', 'send', 'submission_unknown', [selectionInput()]),
    selectionRecord(record, 'responder', 'invoice', 'responder_prepared', [selectionInput()]),
    selectionRecord(record, 'responder', 'invoice', 'reply_committed', [selectionInput()]),
  ];
  const excluded = [
    selectionRecord(record, 'initiator', 'send', 'cancelled', [selectionInput()]),
    selectionRecord(record, 'initiator', 'invoice', 'awaiting_response', []),
    selectionRecord(record, 'responder', 'send', 'reply_committed', []),
  ];
  const host = selectionHost(codec, [...holding, ...excluded].map(value => selectionRow(codec, value)), { autoComplete: false });
  try {
    let escaped = false;
    const pending = host.store.listSelectionHolds().then(value => { escaped = true; return value; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(host.cursorEnded());
    assert.equal(escaped, false, 'even a complete cursor waits for transaction completion');
    host.complete();
    const holds = await pending, byId = new Map(holds.map(value => [value.sessionRef.slateId, value]));
    for (const expected of holding) {
      const hold = byId.get(expected.slateId);
      assert.ok(hold);
      assert.deepEqual(hold.sessionRef, { namespace: codec.namespace, slateId: expected.slateId });
      assert.deepEqual(hold.spentCommits, JSON.parse(expected.original.inputsJson).map((input: { commitment_hex: string }) => input.commitment_hex));
      assert.ok(Object.keys(hold).every(key => key === 'sessionRef' || key === 'spentCommits'));
    }
    for (const expected of excluded) assert.ok(!byId.has(expected.slateId));
  } finally { await host.store.close(); host.restore(); owner.lock(); }
});

test('selection hold capacity counts cancelled owner history and refuses rather than truncating', async () => {
  const { owner, codec, record } = await fixture();
  const records = [selectionRecord(record, 'initiator', 'send', 'awaiting_response', [selectionInput()]),
    selectionRecord(record, 'initiator', 'send', 'cancelled', [selectionInput()])];
  const host = selectionHost(codec, records.map(value => selectionRow(codec, value)));
  try {
    await assert.rejects(host.store.listSelectionHolds(1), error => error instanceof GrinSessionRefusal && error.cause === 'capacity');
    for (const limit of [0, -1, 257, 1.5, Number.NaN])
      await assert.rejects(host.store.listSelectionHolds(limit), error => error instanceof GrinSessionRefusal && error.cause === 'arguments');
  } finally { await host.store.close(); host.restore(); owner.lock(); }
});

test('selection holds refuse an incomplete cursor even after a valid row was read', async () => {
  const { owner, codec, record } = await fixture();
  const records = [selectionRecord(record, 'initiator', 'send', 'awaiting_response', [selectionInput()]),
    selectionRecord(record, 'initiator', 'send', 'awaiting_response', [selectionInput()])];
  const host = selectionHost(codec, records.map(value => selectionRow(codec, value)), { earlyCompleteAt: 1 });
  try {
    await assert.rejects(host.store.listSelectionHolds(), error => error instanceof GrinSessionRefusal && error.cause === 'outcome_unknown');
  } finally { await host.store.close(); host.restore(); owner.lock(); }
});

test('selection holds authenticate corrupt cancelled and nonholding rows instead of skipping them', async () => {
  const { owner, codec, record } = await fixture();
  try {
    for (const skipped of [selectionRecord(record, 'initiator', 'send', 'cancelled', [selectionInput()]),
      selectionRecord(record, 'initiator', 'invoice', 'awaiting_response', [])]) {
      const send = selectionRecord(record, 'initiator', 'send', 'awaiting_response', [selectionInput()]);
      const corrupt = selectionRow(codec, skipped), envelope = corrupt.value as GrinSessionEnvelope;
      envelope.ciphertext[envelope.ciphertext.length - 1]! ^= 1;
      const host = selectionHost(codec, [selectionRow(codec, send), corrupt]);
      try {
        await assert.rejects(host.store.listSelectionHolds(), error => error instanceof GrinSessionRefusal && error.cause === 'authentication');
      } finally { await host.store.close(); host.restore(); }
    }
  } finally { owner.lock(); }
});

test('selection holds refuse incomplete or conflicting input descriptions and misplaced records', async () => {
  const { owner, codec, record } = await fixture();
  try {
    const duplicate = selectionInput();
    for (const inputs of [[], {}, [null], [duplicate, duplicate], [{ ...selectionInput(), commitment_hex: 'invalid' }],
      [{ ...selectionInput(), amount: 0 }], [{ ...selectionInput(), path: [0, 0] }],
      [{ ...selectionInput(), is_coinbase: 'false' }], [{ ...selectionInput(), path: [0, 0, -1, 0] }]]) {
      const pending = selectionRecord(record, 'initiator', 'send', 'awaiting_response', inputs);
      const host = selectionHost(codec, [selectionRow(codec, pending)]);
      try { await assert.rejects(host.store.listSelectionHolds(), error => error instanceof GrinSessionRefusal && error.cause === 'schema'); }
      finally { await host.store.close(); host.restore(); }
    }
    const pending = selectionRecord(record, 'initiator', 'send', 'awaiting_response', [selectionInput()]);
    const row = selectionRow(codec, pending); row.key = [codec.namespace, randomUUID()];
    const host = selectionHost(codec, [row]);
    try { await assert.rejects(host.store.listSelectionHolds(), error => error instanceof GrinSessionRefusal && error.cause === 'schema'); }
    finally { await host.store.close(); host.restore(); }
  } finally { owner.lock(); }
});
