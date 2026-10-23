import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { WalletKeystore } from '../../keystore';
import { generateMnemonicPhrase } from '../../hd';
import { InMemoryStorage } from '../../state/platform';
import {
  grinSessionOriginalDigest, grinSessionSignedDigest, grinSessionReplyDigest, grinSessionDigest,
  validateGrinSessionRecord, validateGrinAuthority, grinReservationProjection, grinObservationRetires,
  type GrinReservationAuthority, type GrinReservationObservation, GrinSessionRefusal, type GrinSessionRecord, type GrinSessionCodec,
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

function authority(codec: GrinSessionCodec): GrinReservationAuthority {
  return { schema: 1, namespace: codec.namespace, genesis: randomBytes(32).toString('hex'), revision: 0,
    kind: 'manifest', state: 'ready', cursor: null, entries: [] };
}
function observedRecord(template: GrinSessionRecord) {
  const record = selectionRecord(template, 'initiator', 'send', 'awaiting_response', [selectionInput()]);
  record.original.ownOutputJson = JSON.stringify({ commitment_hex: '08' + randomBytes(32).toString('hex'), amount: 42 });
  record.original.counterparty = { channel: 'manual', backendUrl: 'https://selected-public.test', apiStyle: 'flat' };
  record.originalDigest = grinSessionOriginalDigest(record.original);
  return record;
}
function observation(record: GrinSessionRecord): GrinReservationObservation {
  const scanCommits = grinReservationProjection(record).ownOutputs;
  return { backendUrl: 'https://selected-public.test', apiStyle: 'flat', ownerGeneration: 1, backendGeneration: 1,
    providerGeneration: 1, observedAt: 100, scanCommits, scanDigest: grinSessionDigest(JSON.stringify(scanCommits)) };
}
test('fixed owner authority codec binds kind, namespace, generation and complete active projection', async () => {
  const { owner, codec, record } = await fixture();
  try {
    const pending = observedRecord(record), projection = grinReservationProjection(pending), manifest = authority(codec);
    manifest.entries = [{ slateId: pending.slateId, genesis: pending.genesis, originalDigest: pending.originalDigest,
      descriptorDigest: projection.digest, inputCount: projection.spentCommits.length }];
    const envelope = codec.sealAuthority(manifest);
    assert.deepEqual(codec.openAuthority(envelope), manifest);
    assert.throws(() => codec.openAuthority({ ...envelope, kind: 'anchor' }), GrinSessionRefusal);
    assert.throws(() => codec.openAuthority({ ...envelope, revision: 1 }), GrinSessionRefusal);
    const damaged = structuredClone(envelope); damaged.ciphertext[damaged.ciphertext.length - 1]! ^= 1;
    assert.throws(() => codec.openAuthority(damaged), GrinSessionRefusal);
    owner.lock(); assert.throws(() => codec.openAuthority(envelope));
  } finally { owner.lock(); }
});
test('active authority bounds entries and aggregate inputs independently from retained history', async () => {
  const { owner, codec, record } = await fixture();
  try {
    const manifest = authority(codec), pending = observedRecord(record), projection = grinReservationProjection(pending);
    const entry = { slateId: pending.slateId, genesis: pending.genesis, originalDigest: pending.originalDigest,
      descriptorDigest: projection.digest, inputCount: 1 };
    assert.ok(validateGrinAuthority(manifest, codec.namespace));
    const entries = Array.from({ length: 257 }, () => ({ ...entry, slateId: randomUUID() })).sort((a, b) => a.slateId.localeCompare(b.slateId));
    assert.throws(() => validateGrinAuthority({ ...manifest, entries }, codec.namespace), error => error instanceof GrinSessionRefusal && error.cause === 'capacity' && /active/.test(error.message));
    assert.throws(() => validateGrinAuthority({ ...manifest, entries: [{ ...entry, inputCount: 4097 }] }, codec.namespace), error => error instanceof GrinSessionRefusal && error.cause === 'capacity' && /input/.test(error.message));
    assert.throws(() => validateGrinAuthority({ ...manifest, entries: [entry, entry] }, codec.namespace));
  } finally { owner.lock(); }
});
test('reservation projection preserves omitted coinbase and refuses malformed input authority', async () => {
  const { owner, record } = await fixture();
  try {
    const input = selectionInput(), { is_coinbase: _omitted, ...legacy } = input;
    const pending = selectionRecord(record, 'initiator', 'send', 'legacy_preserved', [legacy]);
    assert.deepEqual(grinReservationProjection(pending).spentCommits, [input.commitment_hex]);
    for (const inputs of [[], {}, [null], [input, input], [{ ...input, path: [0, 0] }], [{ ...input, is_coinbase: 'false' }], [{ ...input, amount: 0 }]]) {
      const invalid = selectionRecord(record, 'initiator', 'send', 'awaiting_response', inputs);
      assert.throws(() => grinReservationProjection(invalid), GrinSessionRefusal);
    }
    for (const excluded of [selectionRecord(record, 'initiator', 'send', 'cancelled', [input]), selectionRecord(record, 'initiator', 'invoice', 'awaiting_response', [])])
      assert.equal(grinReservationProjection(excluded).required, false);
  } finally { owner.lock(); }
});
test('retirement requires affirmative exact outputs and input absence for the selected route', async () => {
  const { owner, codec, record } = await fixture();
  try {
    const pending = observedRecord(record), observed = observation(pending), projection = grinReservationProjection(pending);
    assert.equal(grinObservationRetires(pending, observed), true);
    for (const invalid of [{ ...observed, scanCommits: [] }, { ...observed, scanCommits: [...observed.scanCommits, ...projection.spentCommits] },
      { ...observed, backendUrl: 'https://other-public.test' }]) assert.equal(grinObservationRetires(pending, invalid), false);
    const noChange = structuredClone(pending); noChange.original.ownOutputJson = 'null';
    assert.equal(grinObservationRetires(noChange, observed), false);
    const retired: GrinSessionRecord = { ...pending, reservationRetirement: { descriptorDigest: projection.digest,
      authorityGenesis: authority(codec).genesis, authorityRevision: 2, observation: observed } };
    assert.equal(grinReservationProjection(codec.open(codec.seal(retired))).required, false);
    assert.equal(retired.phase, pending.phase);
    assert.equal(retired.original.contextJson, pending.original.contextJson);
    assert.throws(() => codec.seal({ ...retired, reservationRetirement: { ...retired.reservationRetirement!, descriptorDigest: randomBytes(32).toString('hex') } }));
  } finally { owner.lock(); }
});
test('retired records retain cached reply and signed bytes but refuse first producer transitions', async () => {
  const { owner, codec, record } = await fixture();
  const store = new GrinSessionStore(codec);
  let current = observedRecord(record);
  const internal = store as unknown as { mutate(ref: unknown, mutation: (prior: GrinSessionRecord) => { record: GrinSessionRecord }): Promise<GrinSessionRecord> };
  internal.mutate = async (_ref, mutation) => mutation(current).record;
  const retire = () => { current = { ...current, reservationRetirement: { descriptorDigest: grinReservationProjection(current).digest,
    authorityGenesis: authority(codec).genesis, authorityRevision: 1, observation: observation(current) } }; };
  try {
    retire(); const ref = { namespace: codec.namespace, slateId: current.slateId };
    const response = JSON.stringify({ id: current.slateId, sta: 'S2' });
    await assert.rejects(store.bindResponse(ref, 0, response), error => error instanceof GrinSessionRefusal && error.cause === 'phase');
    current = { ...current, phase: 'response_bound', response: { slateJson: response, digest: grinSessionDigest(response) } };
    const exact = { txJson: '{}', txBytesHex: '0102', responseDigest: current.response!.digest,
      slateJson: JSON.stringify({ id: current.slateId, sta: 'S3' }), kernelExcessHex: '08' + randomBytes(32).toString('hex') };
    const signed = { ...exact, digest: grinSessionSignedDigest(exact) };
    await assert.rejects(store.commitSigned(ref, 0, signed), error => error instanceof GrinSessionRefusal && error.cause === 'phase');
    current = { ...current, phase: 'signed', signed };
    assert.deepEqual((await store.commitSigned(ref, 0, signed)).signed, signed);
    current = selectionRecord(record, 'responder', 'invoice', 'responder_prepared', [selectionInput()]);
    current.original.ownOutputJson = 'null'; retire();
    const reply = { slateJson: JSON.stringify({ id: current.slateId, sta: 'I2' }), armored: 'synthetic exact reply', contextJson: '{}', ownOutputJson: 'null', kernelExcessHex: '08' + randomBytes(32).toString('hex') };
    const cached = { ...reply, digest: grinSessionReplyDigest(reply) };
    await assert.rejects(store.commitReply({ namespace: codec.namespace, slateId: current.slateId }, 0, cached), GrinSessionRefusal);
    current = { ...current, phase: 'reply_committed', reply: cached };
    assert.deepEqual((await store.commitReply({ namespace: codec.namespace, slateId: current.slateId }, 0, cached)).reply, cached);
  } finally { await store.close(); owner.lock(); }
});



test('named cancellation preserves exact retry semantics and refuses stale or producer-bearing records', async () => {
  const { owner, codec, record } = await fixture(), store = new GrinSessionStore(codec);
  const cancelled = { ...observedRecord(record), phase: 'cancelled' as const, revision: 3 };
  const internal = store as unknown as { cancellation(record: GrinSessionRecord, revision: number): { record: GrinSessionRecord; write: boolean } };
  try {
    const repeated = internal.cancellation(cancelled, 2);
    assert.equal(repeated.write, false); assert.deepEqual(repeated.record, cancelled);
    assert.throws(() => internal.cancellation(cancelled, 0), error => error instanceof GrinSessionRefusal && error.cause === 'revision');
    const pending = observedRecord(record), changed = internal.cancellation(pending, pending.revision);
    assert.equal(changed.record.phase, 'cancelled'); assert.deepEqual(changed.record.original, pending.original);
    assert.equal(changed.record.genesis, pending.genesis);
    assert.throws(() => internal.cancellation(pending, pending.revision + 1), error => error instanceof GrinSessionRefusal && error.cause === 'revision');
    for (const forbidden of [selectionRecord(record, 'initiator', 'send', 'legacy_preserved', [selectionInput()]),
      selectionRecord(record, 'initiator', 'send', 'submission_unknown', [selectionInput()]),
      selectionRecord(record, 'responder', 'invoice', 'reply_committed', [selectionInput()]),
      { ...selectionRecord(record, 'responder', 'invoice', 'responder_prepared', [selectionInput()]), exposed: true as const }])
      assert.throws(() => internal.cancellation(forbidden, forbidden.revision), error => error instanceof GrinSessionRefusal && error.cause === 'phase');
  } finally { await store.close(); await owner.lock(); }
});


test('closed cached recovery preserves signed identity and requires the exact route, revision and attempt', async () => {
  const { owner, codec, record } = await fixture(), store = new GrinSessionStore(codec);
  const internal = store as unknown as { recoveryChange(record: GrinSessionRecord, transition: {
    kind: 'exactRetry' | 'submissionResult'; revision?: number; backend?: { backendUrl: string; apiStyle: 'namespaced' };
    attemptId?: string; result?: 'submitted' | 'submission_unknown';
  }): { record: GrinSessionRecord; createdIntent: boolean; write: boolean } };
  try {
    const prior = selectionRecord(record, 'initiator', 'send', 'submission_unknown', [selectionInput()]);
    const backend = { backendUrl: prior.submission!.backendUrl, apiStyle: 'namespaced' as const };
    assert.throws(() => internal.recoveryChange(prior, { kind: 'exactRetry', revision: prior.revision + 1, backend }), error => error instanceof GrinSessionRefusal && error.cause === 'revision');
    assert.throws(() => internal.recoveryChange(prior, { kind: 'exactRetry', revision: prior.revision, backend: { ...backend, backendUrl: 'https://other-public.test' } }), GrinSessionRefusal);
    const retry = internal.recoveryChange(prior, { kind: 'exactRetry', revision: prior.revision, backend });
    assert.equal(retry.createdIntent, true); assert.equal(retry.record.phase, 'submission_intent');
    assert.ok(JSON.stringify(retry.record.signed) === JSON.stringify(prior.signed));
    assert.ok(JSON.stringify(retry.record.original) === JSON.stringify(prior.original));
    assert.equal(grinReservationProjection(retry.record).digest, grinReservationProjection(prior).digest);
    const duplicate = internal.recoveryChange(retry.record, { kind: 'exactRetry', revision: prior.revision, backend });
    assert.equal(duplicate.createdIntent, false); assert.equal(duplicate.write, false);
    assert.throws(() => internal.recoveryChange(retry.record, { kind: 'submissionResult', attemptId: randomBytes(32).toString('hex'), result: 'submitted' }), GrinSessionRefusal);
    const result = internal.recoveryChange(retry.record, { kind: 'submissionResult', attemptId: retry.record.submission!.attemptId, result: 'submitted' });
    assert.equal(result.record.phase, 'submitted'); assert.equal(result.createdIntent, false);
    assert.equal(result.record.signed?.digest, prior.signed?.digest);
  } finally { await store.close(); await owner.lock(); }
});
