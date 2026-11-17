import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativePairFromAssets } from '../chain-pair';
import { SmirkApi } from '../../../api/index';
import { createWalletLwsMethods } from '../../../api/wallet-lws';
import { readSettlementWowEvidence, settlementWowEvidenceFailure, type SettlementTransportScope } from '../settlement-transport';
import { wowEvidenceNativeDiagnostic, wowEvidenceResponseDiagnostic } from '../settlement-wow-diagnostic';
const transaction = 'ab'.repeat(32);
function source() { return { schema_version: 1, transaction, transaction_blob: '00', inclusion_height: 10,
  output_indices: [7], tip_height: 20, tip_hash: 'cd'.repeat(32),
  blocks: [{height:10,hash:'ef'.repeat(32),blob:'00'}], outputs: [], ring: [] }; }
function fixture() {
  const client = new SmirkApi('https://selected.invalid'), abort = new AbortController(), terminals: Promise<void>[] = [];
  client.setWalletApiStyle('namespaced');
  const scope: SettlementTransportScope = { client, signal: abort.signal, assertCurrent() {}, trackTerminal(t) { terminals.push(t); } };
  return {client,abort,terminals,scope};
}
async function fetching(body: typeof fetch, run: () => Promise<void>) {
  const old = globalThis.fetch; globalThis.fetch = body;
  try { await run(); } finally { globalThis.fetch = old; }
}
test('actual WOW and XMR SDK and bounded transport preserve HTTP categories while withholding response bodies', async () => {
  for (const asset of ['wow', 'xmr'] as const) for (const status of [401, 429, 503]) {
    const f=fixture(), scope={...f.scope, pair:nativePairFromAssets('ltc', asset)};
    await fetching(async (_url, init) => {
      assert.equal(new URL(String(_url)).pathname, `/wallet/lws/${asset}_evidence`);
      assert.equal(init?.method,'POST'); assert.equal(init?.redirect,'error');
      assert.deepEqual(JSON.parse(String(init?.body)),{transaction,ring_indices:[]});
      return new Response(JSON.stringify({code:'NODE_UNAVAILABLE',message:'private-untrusted-detail'}),{status});
    },async()=>{
      const result=await readSettlementWowEvidence(scope,{transaction});
      assert.equal(settlementWowEvidenceFailure(result),`wow-evidence-http-${status}`);
      assert.equal(result.data,undefined);assert.ok(!JSON.stringify(result).includes('private-untrusted-detail'));
      assert.equal(settlementWowEvidenceFailure({...result}),undefined);
      await Promise.all(f.terminals);
    });
  }
});
test('actual WOW response mapping distinguishes schema, malformed JSON, and native proof rejection', async()=>{
  for(const [body,cause] of [
    [JSON.stringify({...source(),inclusion_height:Number.MAX_SAFE_INTEGER+1}),'wow-evidence-schema'],
    ['{','wow-evidence-transport-or-json'],
  ]) {
    const f=fixture();await fetching(async()=>new Response(body),async()=>{
      const result=await readSettlementWowEvidence(f.scope,{transaction});
      assert.equal(settlementWowEvidenceFailure(result),cause);await Promise.all(f.terminals);
    });
  }
  const f=fixture();await fetching(async()=>new Response(JSON.stringify(source())),async()=>{
    const result=await readSettlementWowEvidence(f.scope,{transaction});
    assert.deepEqual(result.data,source());assert.equal(settlementWowEvidenceFailure(result),undefined);await Promise.all(f.terminals);
  });
  const refused={schema:1,kind:'Refused',cause:'WOW evidence binding differs',operation:0n,notWritten:null};
  assert.equal(wowEvidenceNativeDiagnostic(refused),'wow-evidence-proof-binding');
  for(const mutation of [{...refused,kind:'OutcomeUnknown'},{...refused,cause:'private message'},{...refused,operation:1n},
    {...refused,get cause(){throw new Error('must not execute');}}, {...refused,extra:'field'}]) {
    assert.equal(wowEvidenceNativeDiagnostic(mutation),undefined);
  }
});
test('actual WOW SDK keeps the timeout active after headers and joins body cancellation', async()=>{
  const f=fixture();let canceled=false;
  await fetching(async()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{'));},cancel(){canceled=true;}})),async()=>{
    const result=await createWalletLwsMethods(f.client).getWowEvidence({transaction},{signal:f.abort.signal,
      timeoutMs:15,maxResponseBytes:4096,trackTerminal:t=>f.terminals.push(t)});
    assert.equal(wowEvidenceResponseDiagnostic(result),'wow-evidence-timeout');
    assert.equal(result.data,undefined);await Promise.all(f.terminals);assert.ok(canceled);
  });
});
test('untracked SDK cannot return success and unknown error text never becomes a category',async()=>{
  const f=fixture();f.client.getWowEvidence=async()=>({data:source()});
  const result=await readSettlementWowEvidence(f.scope,{transaction});
  assert.equal(settlementWowEvidenceFailure(result),'wow-evidence-untracked-io');assert.equal(result.data,undefined);
  assert.equal(wowEvidenceResponseDiagnostic({code:'private-secret',error:'private-secret'}),'wow-evidence-unknown');
  assert.equal(wowEvidenceResponseDiagnostic({code:'BOUNDED_HTTP_ERROR',status:999}),'wow-evidence-http-unknown');
});

test('native maturity diagnostics preserve the precise bounded ring failure',()=>{
 for(const [cause,suffix]of [['WOW deposit confirmations insufficient','deposit-confirmations'],['WOW ring output locked','ring-locked'],['WOW ring output confirmations insufficient','ring-young'],['WOW ring output keys duplicate','ring-duplicate-keys']]){
  assert.equal(wowEvidenceNativeDiagnostic({schema:1,kind:'Refused',cause,operation:0n,notWritten:null}),'wow-evidence-proof-'+suffix);
 }
});
