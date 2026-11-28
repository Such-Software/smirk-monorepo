import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceProbeResult, transientEvidenceError } from '../native-evidence-probe';

test('a mempool 503 NODE_UNAVAILABLE is pending, a network failure is unreachable, and neither is a refusal',()=>{
 assert.equal(evidenceProbeResult({error:'mined transaction height is unknown',code:'NODE_UNAVAILABLE',status:503}),'pending');
 assert.equal(evidenceProbeResult({error:'HTTP 503',code:'BOUNDED_HTTP_ERROR',status:503}),'pending');
 assert.equal(evidenceProbeResult({},'wow-evidence-http-503'),'pending');
 assert.equal(evidenceProbeResult({},'wow-evidence-http-502'),'pending');
 assert.equal(evidenceProbeResult({error:'timeout',code:'BOUNDED_TIMEOUT'}),'unreachable');
 assert.equal(evidenceProbeResult({},'wow-evidence-transport-or-json'),'unreachable');
 assert.equal(evidenceProbeResult(undefined),'unreachable');
 assert.equal(evidenceProbeResult({data:{schema_version:1}}),'ready');
 assert.equal(evidenceProbeResult({},'wow-evidence-http-400'),'refused');
 assert.equal(evidenceProbeResult({},'wow-evidence-schema'),'refused');
 assert.equal(transientEvidenceError(Error('Native taker evidence is unavailable.')),true);
 assert.equal(transientEvidenceError(Error('Protocol journal refused: artifact')),false);
});

test('readable evidence below ten confirmations is pending; the count comes from the answer or tip minus inclusion plus one',async()=>{
 const { probeOutcome, evidenceConfirmations, depositNotYet } = await import('../native-evidence-probe');
 assert.equal(evidenceConfirmations({inclusion_height:100,tip_height:108}),9);
 assert.equal(evidenceConfirmations({confirmations:4,inclusion_height:100,tip_height:200}),4);
 assert.equal(evidenceConfirmations({tip_height:108}),null);
 assert.deepEqual(probeOutcome({data:{inclusion_height:100,tip_height:108}},undefined),{state:'pending',confirmations:9});
 assert.deepEqual(probeOutcome({data:{inclusion_height:100,tip_height:109}},undefined),{state:'ready',confirmations:10});
 assert.deepEqual(probeOutcome({data:{schema_version:1}},undefined),{state:'pending',confirmations:null},'no count is not enough');
 assert.deepEqual(probeOutcome(undefined,undefined),{state:'unreachable',confirmations:null});
 assert.equal(depositNotYet({kind:'Refused',cause:'WOW deposit confirmations insufficient'}),true);
 assert.equal(depositNotYet({kind:'Refused',cause:'WOW output amount differs'}),false);
 assert.equal(transientEvidenceError(new TypeError('Failed to fetch: Request throttled')),true);
});
