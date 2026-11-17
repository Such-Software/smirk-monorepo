import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MainnetCampaignBudget } from '../../packages/e2e/fixtures/basicswap-mainnet-budget.mjs';
import { FundingOutbox, fundingPolicySha256, type FundingOutboxPolicy } from '../basicswap-funding-outbox';
import { admitControlledSend, preparedSend, submitControlled } from '../../packages/core/src/payments/send-broadcast-checkpoint';
import { fixedBrowserFundingBridge } from '../lib/controlled-browser-funding-bridge';
import { browserFundingSink, decodeFundingBridgeRequest, fundingBridgeCanonical, FUNDING_BRIDGE_MAX_BYTES } from '../lib/controlled-browser-funding-wire';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function fixture(t: { after(callback: () => void): void }) {
 const directory = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-controlled-bridge-'));
 const wallet = hash('public fictional wallet'), review = hash('public fictional review');
 const campaign = { campaignId: 'public-bridge-fixture', reviewDigest: review, network: 'mainnet' as const, caps: { WOW: '100000', LTC: '100000' } };
 let budget = MainnetCampaignBudget.create(join(directory, 'budget'), campaign);
 budget.reserve({ intentId: 'prior-reservation', caseId: 'prior-case', asset: 'LTC', amount: '100', maxSourceFee: '10', sourceWalletScope: 'prior-source', backend: 'prior-backend', targetIdentity: 'prior-target' });
 budget.close(); budget = MainnetCampaignBudget.open(join(directory, 'budget'), campaign);
 const operation = { asset: 'wow' as const, sourceAddress: 'PublicSyntheticSource', destination: 'PublicSyntheticTarget', amountAtomic: '1000', maxSourceFeeAtomic: '100',
   review: { caseId: 'public-case', reviewId: review, operationId: 'public-operation', walletFingerprint: wallet, backendUrl: 'https://fixture.invalid', validUntil: Date.now() + 60000 } };
 const policy: FundingOutboxPolicy = { schema: 1, campaign, walletFingerprint: wallet, backendUrl: operation.review.backendUrl, saltHex: hash('public fixture salt'), operations: [operation] };
 let current = true; const key = randomBytes(32);
 const outbox = FundingOutbox.create({ directory: join(directory, 'outbox'), policy, expectedPolicySha256: fundingPolicySha256(policy), budget,
   borrowKey: use => use(key), assertCurrent() { if (!current) throw Error('PRIVATE_OWNER_FAILURE_CANARY'); } });
 const popupUrl = 'chrome-extension://' + 'a'.repeat(32) + '/popup.html'; let url = popupUrl;
 const frame = { url: () => url }, page = { mainFrame: () => frame };
 const bridge = fixedBrowserFundingBridge({ page, popupUrl, policy, outbox, assertCurrent() { if (!current) throw Error('PRIVATE_OWNER_FAILURE_CANARY'); } });
 const source = { page, frame }, sink = browserFundingSink(raw => bridge.dispatch(source, raw));
 const admitted = admitControlledSend({ mode: 'durable-required', review: operation.review, sink }, wallet, policy.backendUrl, () => {},
   { asset: operation.asset, sourceAddress: operation.sourceAddress, destination: operation.destination, requestedAmountAtomic: operation.amountAtomic, sweep: false });
 t.after(() => { bridge.retired(); outbox.close(); budget.close(); key.fill(0); rmSync(directory, { recursive: true, force: true }); });
 return { directory, budget, outbox, bridge, source, admitted, operation, policy, sink, key, navigate(value: string) { url = value; }, revokeOwner() { current = false; } };
}
async function statement(f: ReturnType<typeof fixture>) {
 await f.admitted.authorizeFeePlan({asset:'wow',sourceAddress:f.operation.sourceAddress,destination:f.operation.destination,amountAtomic:'1000',maxFeeAtomic:'10',inputIds:[hash('fictional input')],sweep:false});
 return preparedSend(f.admitted, { asset: 'wow', walletFingerprint: f.policy.walletFingerprint, sourceAddress: f.operation.sourceAddress,
   destination: f.operation.destination, amountAtomic: '1000', feeAtomic: '10', inputIds: [hash('fictional input')],
   signedWire: 'deadbeef', txid: hash('fictional transaction') });
}
test('private bridge retains existing cumulative book and exact encrypted prepare before one synthetic POST', async t => {
 const f = fixture(t); await f.admitted.admit(); const prepared = await statement(f); let posts = 0;
 const result = await submitControlled(f.admitted, prepared, async () => {
  const observed = f.outbox.inspect().operations[0]!; assert.equal(observed.phase, 'prepared');
  assert.equal(observed.wireSha256, prepared.wireSha256); assert.equal(posts++, 0); return true;
 });
 assert.equal(result.ok, true); assert.equal(posts, 1);
 assert.deepEqual(f.budget.snapshot().cumulativeReserved, { LTC: '110', WOW: '1100' });
 assert.equal(f.outbox.inspect().operations[0]!.reportedOutcome, 'submitted');
 const bytes = readFileSync(join(f.directory, 'outbox/checkpoint.aesgcm'));
 assert.equal(bytes.includes(Buffer.from(prepared.signedWire)), false); assert.equal(bytes.includes(f.key), false);
 await assert.rejects(f.sink.admit(f.admitted.context)); assert.equal(posts, 1);
});
test('private bridge rejects every foreign frame page route and operation before a reservation', async t => {
 const f = fixture(t), request = fundingBridgeCanonical({ schema: 1, operation: 'admit', payload: f.admitted.context });
 for (const source of [{ page: f.source.page, frame: { url: () => f.source.frame.url() } }, { page: { mainFrame: () => f.source.frame }, frame: f.source.frame }])
  assert.equal((await f.bridge.dispatch(source, request)).ok, false);
 const foreign = structuredClone(f.admitted.context); (foreign.review as { operationId: string }).operationId = 'foreign-operation';
 assert.equal((await f.bridge.dispatch(f.source, fundingBridgeCanonical({ schema: 1, operation: 'admit', payload: foreign }))).ok, false);
 for (const url of ['about:blank', 'chrome-extension://' + 'b'.repeat(32) + '/popup.html', f.source.frame.url() + '?changed=1']) {
  f.navigate(url); assert.equal((await f.bridge.dispatch(f.source, request)).ok, false);
 }
 assert.equal(f.budget.snapshot().cumulativeReserved.WOW, '0');
});
test('bridge revocation after admission denies prepare while preserving original reservation', async t => {
 const f = fixture(t); await f.admitted.admit(); const prepared=await statement(f); f.bridge.revoke();
 const result = await f.bridge.dispatch(f.source, fundingBridgeCanonical({ schema: 1, operation: 'prepare', payload: prepared }));
 assert.equal(result.ok, false); assert.equal(f.outbox.inspect().operations[0]!.phase, 'admitted');
 assert.equal(f.budget.snapshot().cumulativeReserved.WOW, '1100');
});
test('immutable outcome recording can finish after revocation but never grants another prepare', async t => {
 const f = fixture(t); await f.admitted.admit(); const prepared = await statement(f); await f.sink.prepare(prepared);
 f.bridge.revoke(); await f.sink.recordOutcome(prepared, 'unknown');
 assert.equal(f.outbox.inspect().operations[0]!.reportedOutcome, 'unknown');
 await assert.rejects(f.sink.prepare(prepared)); assert.equal(f.budget.snapshot().cumulativeReserved.WOW, '1100');
});
test('unknown owner failure is projected without diagnostics and grants no admission', async t => {
 const f = fixture(t); f.revokeOwner();
 const result = await f.bridge.dispatch(f.source, fundingBridgeCanonical({ schema: 1, operation: 'admit', payload: f.admitted.context }));
 assert.deepEqual(result, { ok: false, cause: 'bridge_owner_unknown' }); assert.equal(JSON.stringify(result).includes('PRIVATE_'), false);
 assert.equal(f.budget.snapshot().cumulativeReserved.WOW, '0');
});
test('wire boundary refuses duplicate fields malformed records unknown operations and oversize before dispatch', () => {
 for (const raw of ['{}', '{"schema":1,"schema":1,"operation":"admit","payload":{}}', JSON.stringify({ schema: 1, operation: 'sign', payload: {} }), 'x'.repeat(FUNDING_BRIDGE_MAX_BYTES + 1)])
  assert.throws(() => decodeFundingBridgeRequest(raw));
});
