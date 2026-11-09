import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import ts from 'typescript';
import { register } from 'tsx/esm/api';
import { assertWowOrdinaryLedgerResult, wowOrdinaryLedgerFailure, admitWowOrdinaryLedger, runWowOrdinaryLedger } from './wow-ordinary-ledger.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');
const source = readFileSync(new URL('./wow-ordinary-ledger.mjs', import.meta.url), 'utf8');
const ast = ts.createSourceFile('runner.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
function privateOwner(name, dependencies) {
  const node = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name); assert.ok(node);
  return new Function(...Object.keys(dependencies), node.getText(ast) + ';return ' + name)(...Object.values(dependencies));
}
const association = Object.freeze({ schema: 1, ...Object.fromEntries(['build32','wallet32','namespace32','genesis32','fixture32','rows32','interruptedWire32'].map(name => [name,hash(name)])) });
function result(phase, overrides = {}) { return { ok: true, result: { schema: 1, kind: 'wow-ordinary-ledger-qualification', phase, association,
  events: [{ case:'primary',boundary:'readback',phase:'Signed',elapsedMs:1 }],cachedSigned32:hash('cached-signed'),financialActivation:false,resourcesRetired:true,...overrides } }; }
test('only exact closed entry summaries pass, with ordered bounded observations', () => {
  assert.equal(assertWowOrdinaryLedgerResult(result('create'), 'create').association.rows32, association.rows32);
  const wrong = [result('resume'),result('create',{resourcesRetired:false}),result('create',{financialActivation:true}),
    result('create',{association:{...association,extra:true}}),result('create',{events:[{case:'primary',boundary:'PRIVATE_CANARY',phase:'Signed',elapsedMs:1}]}),
    result('create',{events:[{case:'primary',boundary:'readback',phase:'Signed',elapsedMs:5},{case:'primary',boundary:'sign',phase:'Signed',elapsedMs:1}]})];
  for (const value of wrong) assert.throws(() => assertWowOrdinaryLedgerResult(value,'create'));
});
test('accessors, raw failures and forged labels disclose no private payload', () => {
  let called = false; const value = result('create'); Object.defineProperty(value.result,'association',{get(){called=true;throw new Error('PRIVATE_CANARY');}});
  assert.throws(() => assertWowOrdinaryLedgerResult(value,'create')); assert.equal(called,false);
  for (const error of [undefined,false,null,new Error('PRIVATE_CANARY'),{get cause(){throw new Error('PRIVATE_CANARY');}},new Proxy({}, {get(){throw new Error('PRIVATE_CANARY');}})])
    assert.equal(JSON.stringify(wowOrdinaryLedgerFailure(error)).includes('PRIVATE_CANARY'),false);
  assert.throws(() => assertWowOrdinaryLedgerResult({ok:false,refusal:{cause:'qualification_original_association'}},'create'),error => wowOrdinaryLedgerFailure(error).cause === 'qualification_original_association');
  assert.throws(() => assertWowOrdinaryLedgerResult({ok:false,refusal:{cause:'PRIVATE_CANARY'}},'create'),error => !JSON.stringify(wowOrdinaryLedgerFailure(error)).includes('PRIVATE_CANARY'));
});
test('CLI refuses arbitrary selectors and copied admission before any browser', async () => {
  for (const args of [[],['--fault','Signed'],['--wallet','PRIVATE_CANARY'],['--build','relative','--build-sha256','0'.repeat(64),'--case-directory','relative','--out','relative']])
    assert.throws(() => admitWowOrdinaryLedger(args,{}));
  await assert.rejects(runWowOrdinaryLedger({}), error => wowOrdinaryLedgerFailure(error).cause === 'original-admission');
});
function model() {
  const records = new WeakMap(), phases = [], receipts = [], closes = [];
  class Refusal extends Error { constructor(cause,errors=[],report) { super('fixed');records.set(this,{cause,errors,report}); } }
  const need = (value,cause) => { if(!value)throw new Refusal(cause); };
  const project = error => records.has(error) ? {cause:records.get(error).cause} : wowOrdinaryLedgerFailure(error);
  const run = privateOwner('runWithSupervisor',{randomBytes,hash,need,QualificationRefusal:Refusal,wowOrdinaryLedgerFailure:project,assertWowOrdinaryLedgerResult});
  let failure, cleanupFailure, recheckFailure, heldClose, entryValue;
  let settledClose;
  const owner = { async runPhase(phase,work,observe) {
    phases.push(phase); const frame={},url='chrome-extension://'+'a'.repeat(32)+'/recovery.html?phase='+phase;
    const page={mainFrame:()=>frame,url:()=>url,evaluate:async(_fn,input)=>{
      if(failure?.caught)throw failure.value;
      if(phase==='verify')assert.deepEqual(input.association,association);
      return entryValue ?? result(phase==='import'?'create':'resume');
    }};
    await work({page});const receipt={ok:true,pendingTasks:0,profile:{retained:true},profileDeleted:false};receipts.push(receipt);await observe(receipt);
  }, async close(){closes.push('close');if(heldClose)await heldClose;if(cleanupFailure?.caught)throw cleanupFailure.value;} };
  return { run:()=>run({caseDirectory:'/owned/case'},{extensionDirectory:'/owned/extension',artifactDigest32:hash('extension')},async()=>owner,async()=>{if(recheckFailure?.caught)throw recheckFailure.value;}),
    phases,receipts,closes,records,setFailure:value=>failure={caught:true,value},setCleanup:value=>cleanupFailure={caught:true,value},
    setCheck:value=>recheckFailure={caught:true,value},setEntry:value=>entryValue=value,holdClose(){heldClose=new Promise(resolve=>{settledClose=resolve;});return()=>settledClose();} };
}
test('private source model enforces import retirement before verify and withholds RAM association from report', async () => {
  const m=model(),report=await m.run();assert.deepEqual(m.phases,['import','verify']);assert.deepEqual(m.closes,['close']);
  assert.equal(report.status,'passed');assert.equal(report.financialActivation,false);
  assert.equal(JSON.stringify(report).includes(association.wallet32),false);assert.equal(report.observations[0].associationDigest32,report.observations[1].associationDigest32);
});
test('falsy first work failure remains first through actual finalizer cleanup aggregation', async () => {
  for(const primary of [undefined,false,null]){
    const m=model();m.setFailure(primary);const cleanup=new Error('PRIVATE_CANARY');m.setCleanup(cleanup);
    await assert.rejects(m.run(), error=>{const record=m.records.get(error);assert.equal(record.errors[0],primary);assert.equal(record.errors[1],cleanup);assert.equal(record.report.status,'failed');return true;});
    assert.deepEqual(m.phases,['import']);
  }
});
test('a fixed entry refusal survives browser retirement without exposing arbitrary payloads', async () => {
  const m=model();m.setEntry({ok:false,refusal:{cause:'qualification_inventory'}});
  await assert.rejects(m.run(),error=>{const record=m.records.get(error);assert.equal(record.report.entryFailure.cause,'qualification_inventory');assert.equal(record.report.status,'failed');return true;});
  const unknown=model();unknown.setEntry({ok:false,refusal:{cause:'PRIVATE_CANARY'}});
  await assert.rejects(unknown.run(),error=>!JSON.stringify(unknown.records.get(error).report.entryFailure).includes('PRIVATE_CANARY'));
});
test('held actual owner close prevents successful report and late failure stays failed', async () => {
  const m=model(),release=m.holdClose();let settled=false;const pending=m.run().finally(()=>{settled=true;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
  m.setCleanup(false);release();await assert.rejects(pending,error=>m.records.get(error).errors[0]===false);
});
test('preflight failure retires without launch and never advances second process', async () => {
  const m=model();m.setCheck(undefined);await assert.rejects(m.run());assert.deepEqual(m.phases,[]);assert.deepEqual(m.closes,[]);
});

test('closed runner preserves actual own compiled known ledger guards and withholds unknown labels', async t => {
  const loader=register({namespace:'wow-c1-own-compiled-guard'});t.after(()=>loader.unregister());
  const { wowOrdinaryLedgerQualificationFailure: project }=await loader.import('../../core/dist/payments/wow-spend-ledger.js',import.meta.url);
  const { WowLedgerRefusal }=await loader.import('../../core/dist/payments/wow-spend-ledger-record.js',import.meta.url);
  for(const cause of ['revision_conflict','operation_lifetime_or_module_changed','exact_readback_required','native_summary_binding','database_read:UnknownError']){
    const refusal=project(new WowLedgerRefusal(cause));assert.equal(refusal.cause,cause);
    assert.throws(()=>assertWowOrdinaryLedgerResult({ok:false,refusal},'create'),error=>wowOrdinaryLedgerFailure(error).cause===cause);
  }
  for(const cause of ['PRIVATE_CANARY','database_read:PRIVATE_CANARY','database_read:UnknownError:PRIVATE_CANARY']){
    assert.throws(()=>assertWowOrdinaryLedgerResult({ok:false,refusal:{cause}},'create'),error=>!JSON.stringify(wowOrdinaryLedgerFailure(error)).includes('PRIVATE_CANARY'));
  }
});
