import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNativeEvidenceSupport, NativeEvidenceBackendRefusal } from '../native-evidence-backend';

const pair = { utxo: 'ltc', privacy: 'wow' } as const;
const refusal = async (capabilities: Parameters<typeof assertNativeEvidenceSupport>[1]) => {
  try { await assertNativeEvidenceSupport(pair, capabilities); } catch (error) { return error; }
  return null;
};

test('a failed capabilities request refuses a new bid', async () => {
  const thrown = await refusal(async () => { throw new Error('network down'); });
  assert.ok(thrown instanceof NativeEvidenceBackendRefusal);
  assert.equal(thrown.reason, 'request-failed');
  assert.match(thrown.message, /^This backend can't verify LTC\/WOW swaps yet\./);
  assert.match(thrown.message, /Nothing was sent\. Try again\./);
  const errored = await refusal(async () => ({ data: null }));
  assert.ok(errored instanceof NativeEvidenceBackendRefusal && errored.reason === 'request-failed');
});

test('an omitted evidence field refuses a new bid', async () => {
  const thrown = await refusal(async () => ({ data: { features: { native_ltc_evidence: true } } }));
  assert.ok(thrown instanceof NativeEvidenceBackendRefusal);
  assert.equal(thrown.reason, 'not-affirmed');
  assert.deepEqual(thrown.missing, ['wow']);
  assert.match(thrown.message, /^This backend can't verify LTC\/WOW swaps yet\. It does not report WOW chain evidence\./);
});

test('an explicit false or non-boolean value refuses, and affirmative support for both chains passes', async () => {
  const off = await refusal(async () => ({ data: { features: { native_ltc_evidence: false, native_wow_evidence: 'true' } } }));
  assert.ok(off instanceof NativeEvidenceBackendRefusal);
  assert.deepEqual(off.missing, ['ltc', 'wow']);
  assert.equal(await refusal(async () => ({ data: { features: { native_ltc_evidence: true, native_wow_evidence: true } } })), null);
});
