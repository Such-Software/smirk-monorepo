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
