import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir, homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {MainnetCampaignBudget} from '../../packages/e2e/fixtures/basicswap-mainnet-budget.mjs';
import {canonical, hash, checkRequest, reserveRequest, publicCause} from '../reserve-basicswap-return-budget.mjs';

const bridge = resolve('scripts/reserve-basicswap-return-budget.mjs');
const source = resolve('packages/e2e/fixtures/basicswap-mainnet-budget.mjs');
function request(home = homedir()) {
  const now = Date.now();
  return {
    schema:1,planSha256:'a'.repeat(64),
    campaignDirectory:join(home,'Library/Application Support/Smirk-controlled-funding/synthetic-campaign'),
    campaign:{campaignId:'synthetic-campaign',reviewDigest:'b'.repeat(64),network:'mainnet',caps:{LTC:'10000',WOW:'10000'}},
    intent:{intentId:'synthetic-return-ltc',caseId:'synthetic-case',asset:'LTC',amount:'100',maxSourceFee:'10',sourceWalletScope:'c'.repeat(64),backend:'d'.repeat(64),targetIdentity:'LsyntheticDestination'},
    budgetSourceSha256:hash(readFileSync(source)),reviewedAt:now-1000,validUntil:now+60000,
  };
}
function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(),'smirk-return-budget-')));
  const r = request(home);
  mkdirSync(join(home,'Library/Application Support/Smirk-controlled-funding'),{recursive:true,mode:0o700});
  return {home,r,options:{home},cleanup:()=>rmSync(home,{recursive:true,force:true})};
}
function create(r) { const b=MainnetCampaignBudget.create(r.campaignDirectory,r.campaign);b.close(); }
function snapshot(r) { const b=MainnetCampaignBudget.open(r.campaignDirectory,r.campaign);try{return b.snapshot();}finally{b.close();} }

test('default CLI check validates public stdin without opening a missing campaign',()=>{
  const r=request();
  r.campaignDirectory += '-absent-' + process.pid;
  assert.equal(existsSync(r.campaignDirectory),false);
  const out=spawnSync(process.execPath,[bridge],{input:canonical(r),encoding:'utf8',timeout:10000});
  assert.equal(out.status,0,out.stderr+out.stdout);
  const result=JSON.parse(out.stdout);
  assert.equal(result.status,'check_only');
  assert.equal(result.intentSha256,hash(canonical(r.intent)));
  assert.equal(existsSync(r.campaignDirectory),false);
});
test('explicit review mismatch refuses before opening campaign',async()=>{
  const f=fixture();try{
    await assert.rejects(reserveRequest(f.r,'e'.repeat(64),f.options),e=>e.code==='return_budget_explicit_review_required');
    assert.equal(existsSync(f.r.campaignDirectory),false);
  }finally{f.cleanup();}
});
test('reserve never creates missing campaign state',async()=>{
  const f=fixture();try{
    await assert.rejects(reserveRequest(f.r,f.r.planSha256,f.options),e=>Boolean(e.code));
    assert.equal(existsSync(f.r.campaignDirectory),false);
  }finally{f.cleanup();}
});
test('fresh reservation persists the conservative amount plus maximum fee',async()=>{
  const f=fixture();try{
    create(f.r);
    const result=await reserveRequest(f.r,f.r.planSha256,f.options);
    assert.equal(result.status,'reserved');
    assert.equal(result.planSha256,f.r.planSha256);
    assert.equal(result.campaignSha256,hash(canonical(f.r.campaign)));
    const state=snapshot(f.r);
    assert.equal(state.sendPermission,false);
    assert.equal(state.cumulativeReserved.LTC,'110');
    assert.deepEqual(state.reservations.find(r=>r.intent.intentId===f.r.intent.intentId).intent,f.r.intent);
    assert.equal(existsSync(join(f.r.campaignDirectory,'writer.lock')),false);
  }finally{f.cleanup();}
});
test('duplicate reservation refuses and never frees existing capacity',async()=>{
  const f=fixture();try{
    create(f.r);
    await reserveRequest(f.r,f.r.planSha256,f.options);
    await assert.rejects(reserveRequest(f.r,f.r.planSha256,f.options),e=>e.code==='return_budget_intent_requires_reconciliation');
    assert.equal(snapshot(f.r).cumulativeReserved.LTC,'110');
    assert.equal(existsSync(join(f.r.campaignDirectory,'writer.lock')),false);
  }finally{f.cleanup();}
});
test('prior funding reservations remain counted by the shared actual ledger',async()=>{
  const f=fixture();try{
    create(f.r);
    const b=MainnetCampaignBudget.open(f.r.campaignDirectory,f.r.campaign);
    b.reserve({...f.r.intent,intentId:'prior-funding',amount:'9000',maxSourceFee:'100'});b.close();
    await reserveRequest(f.r,f.r.planSha256,f.options);
    assert.equal(snapshot(f.r).cumulativeReserved.LTC,'9210');
    const next={...f.r,intent:{...f.r.intent,intentId:'over-cap',amount:'800',maxSourceFee:'10'}};
    await assert.rejects(reserveRequest(next,next.planSha256,f.options),e=>Boolean(e.code));
    assert.equal(snapshot(f.r).cumulativeReserved.LTC,'9210');
  }finally{f.cleanup();}
});
test('source mismatch refuses before a campaign lease or reservation',async()=>{
  const f=fixture();try{
    create(f.r);f.r.budgetSourceSha256='f'.repeat(64);
    await assert.rejects(reserveRequest(f.r,f.r.planSha256,f.options),e=>e.code==='return_budget_source_changed');
    assert.equal(snapshot(f.r).cumulativeReserved.LTC,'0');
  }finally{f.cleanup();}
});
test('expired, excessive, non-mainnet and unexpected public inputs refuse',()=>{
  const now=Date.now();
  for(const mutate of [
    r=>r.validUntil=now,
    r=>r.validUntil=r.reviewedAt+86400001,
    r=>r.reviewedAt=now+60000,
    r=>r.campaign.network='testnet',
    r=>r.intent.amount='10000',
    r=>r.intent.amount='01',
    r=>r.intent.maxSourceFee='18446744073709551616',
    r=>r.intent.extra='unexpected',
    r=>r.campaignDirectory='/private/tmp/unbound-campaign',
    r=>r.intent.backend='https://source.invalid',
  ]){const r=request();mutate(r);assert.throws(()=>checkRequest(r,{now}),e=>Boolean(e.code));}
});
test('scope mismatch and held lease cannot be adopted or cleared',async()=>{
  const f=fixture();try{
    create(f.r);
    const b=MainnetCampaignBudget.open(f.r.campaignDirectory,f.r.campaign);
    try{
      await assert.rejects(reserveRequest(f.r,f.r.planSha256,f.options),e=>Boolean(e.code));
      assert.equal(existsSync(join(f.r.campaignDirectory,'writer.lock')),true);
    }finally{b.close();}
    const changed={...f.r,campaign:{...f.r.campaign,caps:{LTC:'10001',WOW:'10000'}}};
    await assert.rejects(reserveRequest(changed,changed.planSha256,f.options),e=>Boolean(e.code));
    assert.equal(snapshot(f.r).cumulativeReserved.LTC,'0');
  }finally{f.cleanup();}
});
test('CLI flags and oversize input refuse without emitting input values',()=>{
  const secretMarker='synthetic-input-marker';
  for(const [args,input] of [
    [['--reserve'],''],
    [['--reserve','--expect-plan','not-a-hash'],''],
    [[],JSON.stringify({value:secretMarker,padding:'x'.repeat(33000)})],
  ]){
    const out=spawnSync(process.execPath,[bridge,...args],{input,encoding:'utf8',timeout:10000});
    assert.equal(out.status,1);
    assert.equal(JSON.parse(out.stdout).ok,false);
    assert.equal((out.stdout+out.stderr).includes(secretMarker),false);
  }
  assert.equal(publicCause(new Error(secretMarker)).includes(secretMarker),false);
});
test('stdin refuses duplicate fields and alternate encodings',()=>{
  const r=request();
  for(const input of [JSON.stringify(r,null,2),canonical(r).replace('{','{"schema":1,')]){
    const out=spawnSync(process.execPath,[bridge],{input,encoding:'utf8',timeout:10000});
    assert.equal(out.status,1);
    assert.equal(JSON.parse(out.stdout).cause,'return_budget_canonical_json_required');
  }
});
