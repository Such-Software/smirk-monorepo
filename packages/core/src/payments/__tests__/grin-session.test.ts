import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { WalletKeystore } from '../../keystore';
import { generateMnemonicPhrase } from '../../hd';
import { InMemoryStorage } from '../../state/platform';
import {
  grinSessionOriginalDigest, grinSessionSignedDigest, grinSessionDigest,
  validateGrinSessionRecord, GrinSessionRefusal, type GrinSessionRecord,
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
    await store.close(); await store.close();
    await assert.rejects(store.read({ namespace: codec.namespace, slateId: id }), error => error instanceof GrinSessionRefusal && error.cause === 'closed');
  } finally { await store.close(); owner.lock(); }
});
