import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { publicStockCanonical, publicStockCaseBinding } from './basicswap-public-stock-budget.mjs';
import { MainnetCampaignBudget } from '../fixtures/basicswap-mainnet-budget.mjs';

import { main, compareFourthBtcPublishedAccept, validatePrivateP8AcceptSuccessor, stockOperatorCause, verifyStockBudgetBinding, readCompletedPublicStockPrior,decodeStockChildFrame,readerDiagnostic,stockChildStdio,retainedMakerSource,verifyPrivateP8StockStatus,verifyStockAcceptanceReadback,openPrivateP8StockOwner,validatePrivateP8StockOperation,verifyPrivateP8AcceptSuccessor } from './basicswap-native-mainnet-leader.mjs';
const digest = value => createHash('sha256').update(value).digest('hex');
const caseId = 'a'.repeat(64), oldCase = 'old-case-retained';
test('only known historical maker sources are admitted for retained journals',()=>{
 const current='1'.repeat(64),prior='74764e1e60224e825990c9458562bc40123ffd34e378583b5bae13e4eb911c63',legacy='2adfa1c8d550d8e6b4e7ac5caca5b9a645e3895e15ba83df67e19b7f45eea8ae';
 for(const schema of [4,5]){assert.ok(retainedMakerSource(schema,current,current));assert.ok(retainedMakerSource(schema,prior,current));assert.equal(retainedMakerSource(schema,'f'.repeat(64),current),false);}
 assert.ok(retainedMakerSource(4,legacy,current));assert.equal(retainedMakerSource(5,legacy,current),false);assert.equal(retainedMakerSource(6,prior,current),false);
});
test('acceptance readback binds exact intent, bid and current signed source summary',()=>{
 const canonical = value => Buffer.from(publicStockCanonical(value));
 const offer='1'.repeat(56),bid='2'.repeat(56),review='3'.repeat(64),now=1000;
 const controller={schema:5,case:{case_id:caseId,pairId:'ltc-wow',network:'mainnet',protocol:8,source_commit:'d9313b20fc131251b50a4cf1cbcabeefbb006656',peer:'peer-a',stock_side:'Maker',stock_role:'Follower',native_role:'Leader',direction:'WowForLtc'},sources:{},referenceEvidence:{},action:{operation:'accept',offer_id:offer,bid_id:bid}};
 const body={accept:true};
 const intent=Buffer.from(JSON.stringify({body,body_sha256:digest(JSON.stringify(body)),case_sha256:digest(canonical(publicStockCaseBinding(controller))),operation:'accept',path:'/json/bids/'+bid,review_sha256:review,schema:1,state:'submission_may_occur'}));
 const proof={schema:1,kind:'owned-stock-accept-readback',case32:caseId,reviewSha256:review,intentSha256:digest(intent),offerId28:offer,bidId28:bid,bidState:30,observedAt:now,wireIdsSha256:'4'.repeat(64),acknowledgementRetained:false,settlementVerified:false};
 const exact=canonical(proof);
 assert.doesNotThrow(()=>verifyStockAcceptanceReadback(exact,intent,controller,review,digest(exact),now));
 for(const change of [{bidId28:'5'.repeat(56)},{bidState:3},{observedAt:now-30},{intentSha256:'6'.repeat(64)},{acknowledgementRetained:true}]){
  const changed=canonical({...proof,...change});
  assert.throws(()=>verifyStockAcceptanceReadback(changed,intent,controller,review,digest(changed),now));
 }
});
test('stock child retains its existing public channels without a tty',()=>{
 const legacy=stockChildStdio(null),interactive=stockChildStdio({fd:3});
 assert.deepEqual(legacy,['ignore','pipe','pipe','pipe','pipe']);
 assert.deepEqual(interactive.slice(0,5),legacy);assert.equal(interactive[5],'pipe');
});
test('native input diagnostics admit only fixed bounded public fields',()=>{
 const value={schema:1,kind:'stock-hidden-input-refused',cause:'stock_hidden_input_timeout',nativeErrno:null,cleanupFailed:true,cleanup:[{cause:'stock_hidden_tty_restore_unknown',nativeErrno:5}]};
 assert.deepEqual(readerDiagnostic(Buffer.from(JSON.stringify(value))),value);
 assert.equal(readerDiagnostic(Buffer.from(JSON.stringify({...value,cause:'arbitrary'}))),null);
 assert.equal(readerDiagnostic(Buffer.from(JSON.stringify({...value,extra:'private'}))),null);
 assert.equal(readerDiagnostic(Buffer.alloc(2049)),null);
});
test('inventory observation clock excludes only admitted prompt while retaining absolute and regression bounds',async()=>{
 const vm=await import('node:vm');let wall=100000,mono=1000;
 const source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8');
 const slice=source.slice(source.indexOf('function startInventoryClock('),source.indexOf('function ownBoundary('));
 const module=new vm.SourceTextModule(`${slice}\nexport {startInventoryClock,checkInventoryClock,pauseInventoryForAuth,resumeInventoryAfterAuth}`,{context:vm.createContext({Date:{now:()=>wall},performance:{now:()=>mono},Number,Math,need(ok){if(!ok)throw Error('clock refused');}})});
 await module.link(()=>{throw Error('unexpected import');});await module.evaluate();
 const {startInventoryClock,checkInventoryClock,pauseInventoryForAuth,resumeInventoryAfterAuth}=module.namespace, review={valid_until:1000};
 const clock=startInventoryClock(review);pauseInventoryForAuth(clock,review);assert.throws(()=>pauseInventoryForAuth(clock,review));
 wall+=45000;mono+=45000;resumeInventoryAfterAuth(clock,review);assert.equal(clock.startedAtMs,wall);checkInventoryClock(clock,review);
 wall-=1;assert.throws(()=>checkInventoryClock(clock,review));wall+=1;
 wall+=30000;mono+=30000;assert.throws(()=>checkInventoryClock(clock,review));
 wall=100000;mono=1000;const absolute=startInventoryClock(review);pauseInventoryForAuth(absolute,review);wall+=90000;mono+=90000;assert.throws(()=>resumeInventoryAfterAuth(absolute,review));
});
test('only modern inventory result frames may exceed the original bound',()=>{
 const frame=JSON.stringify({schema:2,phase:'inventory',padding:'x'.repeat(5000)});assert.equal(decodeStockChildFrame(frame,true).phase,'inventory');assert.throws(()=>decodeStockChildFrame(frame,false));assert.throws(()=>decodeStockChildFrame(JSON.stringify({schema:1,phase:'inventory',padding:'x'.repeat(5000)}),true));assert.throws(()=>decodeStockChildFrame(JSON.stringify({schema:2,phase:'bound',padding:'x'.repeat(5000)}),true));assert.throws(()=>decodeStockChildFrame(JSON.stringify({schema:2,phase:'inventory',padding:'x'.repeat(8200)}),true));
});
function syntheticCase() {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'stock-budget-public-')); fs.chmodSync(directory, 0o700);
  const location = path.join(directory, 'campaign');
  const campaign = { campaignId: 'existing-public-campaign', reviewDigest: 'b'.repeat(64), network: 'mainnet', caps: { LTC: '10000000', WOW: '100000000000000' } };
  const makeIntent = (asset, amount, fee, id, selected = caseId) => ({ intentId: id, caseId: selected, asset, amount, maxSourceFee: fee, sourceWalletScope: 'test-wallet-' + asset, backend: 'public-backend', targetIdentity: 'public-target' });
  const older = [makeIntent('LTC','1400000','2000','historic-ltc',oldCase),makeIntent('WOW','1400000000000','2000000000','historic-wow',oldCase)];
  const current = [makeIntent('LTC','101000','1000','current-ltc'),makeIntent('WOW','50000000000','1000000000','current-wow')];
  let owner = MainnetCampaignBudget.create(location, campaign);
  for (const row of older) owner.reserve(row);
  owner.reserve(current[0]); const allocation = Buffer.from(JSON.stringify(owner.reserve(current[1])) + '\n');
  const snapshot = owner.snapshot(); owner.close(); owner = MainnetCampaignBudget.open(location, campaign);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(location, 'checkpoint.json')));
  const publicCase = { case32: caseId, campaign32: campaign.reviewDigest, allocationDigest32: digest(allocation), proposal: { amount_from: '101000', amount_to: '50000000000',time_valid:'3600' } };
  const review = { budget_scope: { campaign, intents: current }, allocation: { sha256: publicCase.allocationDigest32 } };
  return { directory, location, campaign, owner, allocation, checkpoint, publicCase, review, snapshot,
    close() { owner.close(); fs.rmSync(directory, { recursive: true }); } };
}
function check(value) { return verifyStockBudgetBinding(value.review, value.publicCase, value.allocation, value.checkpoint, value.snapshot, value.owner.snapshot()); }

test('null admission refuses before arguments, files or child activity', async () => {
  const denied = new Error('Closed case admission');
  const { SourceTextModule, createContext } = await import('node:vm');
  const module = new SourceTextModule(`const ADMISSION = null; const PUBLIC_ADMISSION = null; const PUBLIC_NATIVE_PRECHARGE_ADMISSION=null; const PUBLIC_INVENTORY_ADMISSION=null; const PUBLIC_CREDIT_ADMISSION=null; export ${main.toString()}`, {
    context: createContext({ need(ok, cause) {
      assert.equal(cause, 'case-admission-unavailable');
      if (!ok) throw denied;
    } }),
  });
  await module.link(() => { throw Error('Closed admission imported a dependency'); });
  await module.evaluate();
  const closedMain = module.namespace.main;
  for (const args of [[], ['--review','/missing/public.json','--expect-review','c'.repeat(64)], ['--budget', 'forged']])
    await assert.rejects(closedMain(args), error => error === denied);
});
test('private publish requires the selected pair and exact review before reading files', async () => {
  for(const pair of ['btc-xmr','ltc-wow'])for(const operation of ['--private-p8-publish','--private-p8-precharge'])
    await assert.rejects(main([operation,'--pair',pair,'--review','/missing','--expect-review',caseId]),
      error => ['private-p8-source-admission-unavailable','private-p8-reviewed-stock-operation'].includes(stockOperatorCause(error)));
  await assert.rejects(main(['--private-p8-session','--pair','ltc-wow','--review','/missing','--expect-review',caseId]),
    error => ['private-p8-source-admission-unavailable','private-p8-stock-session-closed','fixed-node-launch-required'].includes(stockOperatorCause(error)));
  const profile={schema:2,kind:'private-alice-p8-native-exposure-profile',campaignBaseline:{},cases:[{caseId}]};
  const controller={schema:5,case:{case_id:caseId},action:{operation:'publish'}},cell={role:'reverse-requester-leader'};
  assert.doesNotThrow(()=>validatePrivateP8StockOperation(profile,controller,cell,'publish'));
  assert.throws(()=>validatePrivateP8StockOperation(profile,controller,cell,'accept'));
  assert.throws(()=>validatePrivateP8StockOperation(profile,{...controller,case:{case_id:oldCase}},cell,'publish'));
  assert.throws(()=>validatePrivateP8StockOperation(profile,controller,{role:'reverse-maker-follower'},'publish'));
});

test('real existing budget retains its exclusive owner without reserving again', () => {
  const value = syntheticCase();
  try {
    const before = fs.readFileSync(path.join(value.location,'checkpoint.json'));
    const result = check(value); assert.equal(result.financialAuthority,false); assert.equal(result.sendPermission,false);
    assert.throws(() => MainnetCampaignBudget.open(value.location,value.campaign));
    assert.deepEqual(fs.readFileSync(path.join(value.location,'checkpoint.json')),before);
    assert.equal(value.owner.snapshot().reservations.filter(row => row.intent.caseId === oldCase).length,2);
  } finally { value.close(); }
});
test('complete original WOW bytes, both case intents, history and caps are independently compared', () => {
  const value=syntheticCase();
  try {
    check(value);
    for (const change of [
      v => {v.publicCase.allocationDigest32='d'.repeat(64);},
      v => {v.publicCase.campaign32='e'.repeat(64);},
      v => {v.publicCase.case32='f'.repeat(64);},
      v => {v.review.budget_scope.intents[0].maxSourceFee='1001';},
      v => {v.checkpoint.reservations.pop();},
      v => {v.snapshot.cumulativeReserved.WOW='1';},
      v => {v.snapshot.sendPermission=true;},
      v => {v.checkpoint.reservations[0].reportedTransactionId='9'.repeat(64);},
    ]) {
      const copy = { ...value, review: structuredClone(value.review), publicCase: structuredClone(value.publicCase),checkpoint: structuredClone(value.checkpoint),snapshot:structuredClone(value.snapshot) };
      change(copy); assert.throws(() => check(copy));
    }
    const recoded={...value,allocation:Buffer.from(JSON.stringify(JSON.parse(value.allocation)))};
    assert.throws(()=>check(recoded));
  } finally {value.close();}
});
test('actual storage drift loses the real owner and cannot mint a second dispatch snapshot', () => {
  const value=syntheticCase();
  try {
    fs.appendFileSync(path.join(value.location,'checkpoint.json'),' ');
    assert.throws(()=>check(value));assert.throws(()=>value.owner.snapshot());
  } finally {value.close();}
});
test('public comparator refuses accessor fields without invoking them', () => {
  const value=syntheticCase();let touched=false;
  try {
    Object.defineProperty(value.review.budget_scope,'campaign',{get(){touched=true;throw new Error('not observed');}});
    assert.throws(()=>check(value));assert.equal(touched,false);
    assert.equal(stockOperatorCause(new Error('untrusted payload')),'underlying-cause-withheld');
  } finally {value.close();}
});

// Actual private body with a real budget and an inert, joined child. No admission replacement.
async function childModel(value, behavior, ordinary = null, attempts = false, inventory = false, creditSelection = null, modern = false, authCrash = false, session = null) {
  const ordinaryHelpers=await import('./basicswap-public-stock-budget.mjs');
  const vm=await import('node:vm'); const {EventEmitter}=await import('node:events');const {PassThrough}=await import('node:stream');
  assert.equal(typeof vm.SourceTextModule,'function','Run the lifecycle lane with --experimental-vm-modules');
  const sourcePath=new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url);
  const reviewPath=path.join(value.directory,'review.json');const snapshotPath=path.join(value.directory,'snapshot.json');
  fs.writeFileSync(snapshotPath,JSON.stringify({snapshot:value.snapshot}),{mode:0o600});
  const ref=file=>({path:file,sha256:digest(fs.readFileSync(file))});
  value.review.valid_until??=Math.floor(Date.now()/1000)+3600;
  value.review.campaign_checkpoint=ref(path.join(value.location,'checkpoint.json'));value.review.campaign_snapshot=ref(snapshotPath);
  fs.writeFileSync(reviewPath,JSON.stringify(value.review),{mode:0o600});
  const binding={reviewPath,reviewDigest:digest(fs.readFileSync(reviewPath)),allocation:value.allocation,refs:[],localSender:'public-local'};
  if(ordinary)Object.assign(binding,{ordinary:true,operation:ordinary.action.operation,controller:ordinary,exposure:{snapshot:value.owner.snapshot(),pendingCustody:[],retiredOfferIds:[],retainedDigest32:null},childSha256:digest(fs.readFileSync(new URL('../../../scripts/control-basicswap-stock-taker.py',sourcePath)))});
  if(session)Object.assign(binding,{session:true,onSession:session});
  const child=new EventEmitter();child.pid=1900000000;child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdio=[null,child.stdout,child.stderr,new PassThrough(),new PassThrough(),...(modern?[new PassThrough()]:[])];
  const sent=[],signals=[],helperSignals=[];let stop,terminalRestored=false;
  child.stop=()=>{child.emit('close',0,null);};
  const processModel=Object.assign(new EventEmitter(),{getuid:process.getuid,execPath:process.execPath,argv:[process.execPath,'/not-the-entry']});
  processModel.kill=(_pid,signal)=>{signals.push(signal);if(signal===0 && Object.hasOwn(child,'groupError'))throw child.groupError;if(signal===0 && child.groupVisible)return true;if(signal!==0){queueMicrotask(()=>child.emit('close',null,signal));return true;}const e=new Error('no owned process');e.code='ESRCH';throw e;};
  const context=vm.createContext({Object,JSON,Buffer,URL,setTimeout,clearTimeout,process:processModel,console,testRestored:()=>{terminalRestored=true;}});
  let spawns=0;
  const childProcess={execFileSync(){throw new Error('unexpected tty operation');},spawn(){if(++spawns===1){queueMicrotask(()=>child.stdio[3].write(JSON.stringify({schema:1,phase:'bound',case32:inventory?binding.reviewDigest:caseId,reviewSha256:binding.reviewDigest})+'\n'));return child;}assert.ok(authCrash);const helper=new EventEmitter();helper.stderr=new PassThrough();helper.kill=signal=>{helperSignals.push(signal);queueMicrotask(()=>{helper.emit('exit',null,signal);helper.stderr.end();helper.emit('close',null,signal);});};queueMicrotask(()=>{if(authCrash==='reported')child.stdio[3].write(JSON.stringify({schema:1,phase:'failure',cause:'stock_fixed_child_refusal',cleanupFailed:true})+'\n');child.emit('close',null,'SIGKILL');});return helper;}};
  const namespaces={ 'node:child_process':childProcess,'node:os':{default:{homedir:()=>value.directory}},'../fixtures/basicswap-mainnet-budget.mjs':{MainnetCampaignBudget,verifyCampaignBaseline:(await import('../fixtures/basicswap-mainnet-budget.mjs')).verifyCampaignBaseline} };
  const module=new vm.SourceTextModule(fs.readFileSync(sourcePath,'utf8')+(authCrash?'\nopenStockTty=()=>({fd:3});retireStockTty=()=>testRestored();':'')+'\nexport {runOwnedStockChild,retireStockBudget,assertSelectedRuntime,inspectPreIntentAttempt,beginPreIntentAttempt};export const holdsOwner=owner=>retainedOwners.has(owner);export const wrapRetirement=error=>retired(true,error,[]);', {context,initializeImportMeta(meta){meta.url=sourcePath.href;}});
  await module.link(async name=>{const values=namespaces[name]??await import(name);return new vm.SyntheticModule(Object.keys(values),function(){for(const key of Object.keys(values))this.setExport(key,values[key]);},{context});});await module.evaluate();
  function frame(value){child.stdio[3].write(JSON.stringify(value)+'\n');}
  function durableIntent(){
    if(ordinary){
      const {publicStockCanonical:canonical}=ordinaryHelpers,c=ordinary.case,operation=ordinary.action.operation;
      fs.mkdirSync(c.directory,{recursive:true,mode:0o700});
      const body=operation==='accept'?{accept:true}:operation==='take'?{offer_id:ordinary.action.offer_id,addr_from:c.local_messaging_address,amount_from:'0.50000000000',amount_to:'0.00101000',valid_for_seconds:600}:{coin_from:9,coin_to:3,swap_type:'adaptor_sig',amt_from:'0.50000000000',amt_to:'0.00101000',amt_bid_min:'0.50000000000',addr_from:c.local_messaging_address,addr_to:c.peer_messaging_address,automation_strat_id:-1,offer_mode:'one_time',lockseconds:c.lock_secs,valid_for_seconds:600,fee_rate_from:'0.00000000003',fee_rate_to:'0.00000002'};
      const data={schema:1,...(operation==='take'?{case_id:caseId}:{case_sha256:digest(canonical(ordinaryHelpers.publicStockCaseBinding(ordinary)))}),review_sha256:binding.reviewDigest,operation,path:operation==='publish'?'/json/offers/new':operation==='accept'?'/json/bids/'+ordinary.action.bid_id:'/json/bids/new',body,body_sha256:digest(canonical(body)),state:'submission_may_occur'};
      const file=path.join(c.directory,operation+'.intent.json');fs.writeFileSync(file,canonical(data),{mode:0o600});return digest(fs.readFileSync(file));
    }
    const folder=path.join(value.directory,'Library/Application Support','Smirk-stock-taker-'+caseId);fs.mkdirSync(folder,{recursive:true,mode:0o700});
    const body={offer_id:'1'.repeat(56),addr_from:'public-local',amount_from:'0.00101000',amount_to:'0.50000000000',valid_for_seconds:600};
    const stable=v=>v&&typeof v==='object'&&!Array.isArray(v)?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
    const data={schema:1,case_id:caseId,review_sha256:binding.reviewDigest,operation:'take',path:'/json/bids/new',body,body_sha256:digest(stable(body)),state:'submission_may_occur'};
    const file=path.join(folder,'take.intent.json');fs.writeFileSync(file,JSON.stringify(data),{mode:0o600});return digest(fs.readFileSync(file));
  }
  value.publicCase.offer={offerId28:'1'.repeat(56)};
  child.stdio[4].on('data',raw=>{const message=JSON.parse(String(raw));sent.push(message);behavior({message,frame,durableIntent,child,value,binding,processModel});});
  const selected={python:'/unused/python',path:'/unused',stockPlanSha256:'7'.repeat(64),nodeSha256:'8'.repeat(64),...(modern?{schema:2}:{})};
  if(inventory){if(Object.hasOwn(value.review,'expectedReceiveAddressSha256'))selected.receiveTargets='existing-ltc-wow-mainnet';if(Object.hasOwn(value.review,'includeWowPrimary'))selected.wowPrimaryTarget='existing-wow-mainnet-primary-v1';Object.assign(binding,{inventory:true,inventoryRelays:['ws://127.0.0.1:1234'],operation:'inspect'});value.publicCase.case32=binding.reviewDigest;}
  if(creditSelection)Object.assign(binding,{credit:true,creditSelection,creditSelectionDigest:'9'.repeat(64)});
  if(attempts){
    value.review.controller={sha256:digest(JSON.stringify(ordinary))};
    fs.writeFileSync(reviewPath,JSON.stringify(value.review),{mode:0o600});binding.reviewDigest=digest(fs.readFileSync(reviewPath));
    if(attempts.successor) selected.nodeSha256='e'.repeat(64);
    const attempt=module.namespace.inspectPreIntentAttempt(selected,value.review,ordinary,{file:reviewPath,digest:binding.reviewDigest},value.owner,attempts.recovery);
    binding.attempt=module.namespace.beginPreIntentAttempt(attempt,ordinary,binding.exposure);
  }
  const task=module.namespace.runOwnedStockChild(selected,value.review,value.publicCase,binding,value.owner);
  return {task,sent,signals,helperSignals,terminalRestored:()=>terminalRestored,child,processModel,verifyRuntime:module.namespace.assertSelectedRuntime,diagnostic:module.namespace.stockOperatorDiagnostic,retireBudget:module.namespace.retireStockBudget,holdsOwner:module.namespace.holdsOwner,wrapRetirement:module.namespace.wrapRetirement};
}

test('reported child refusal during input retains its cause and cleanup status',async()=>{
 const value=syntheticCase();
 try{
  const model=await childModel(value,({message,frame,binding})=>{if(message.phase==='bound-go')frame({schema:1,phase:'auth-required',case32:caseId,reviewSha256:binding.reviewDigest});},null,false,false,null,true,'reported');
  let failure;try{await model.task;}catch(error){failure=error;}
  assert.ok(failure);const diagnostic=model.diagnostic(failure);assert.equal(diagnostic.cause,'stock_fixed_child_refusal');assert.equal(diagnostic.cleanupFailed,true);assert.ok(model.helperSignals.includes('SIGTERM'));assert.equal(model.terminalRestored(),true);
 }finally{value.close();}
});
test('stock child exit during input retires reader and restores terminal promptly',async()=>{
 const value=syntheticCase();
 try{
  const model=await childModel(value,({message,frame,binding})=>{if(message.phase==='bound-go')frame({schema:1,phase:'auth-required',case32:caseId,reviewSha256:binding.reviewDigest});},null,false,false,null,true,true);
  await assert.rejects(model.task);assert.ok(model.helperSignals.includes('SIGTERM'));assert.equal(model.terminalRestored(),true);assert.ok(!model.sent.some(x=>x.phase==='auth-ready'));
 }finally{value.close();}
});

test('generated modern mode completes without opening a terminal',async()=>{
 const value=syntheticCase();
 try{
  const model=await childModel(value,({message,frame,durableIntent,child,binding})=>{
   if(message.phase==='bound-go')frame({schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32:durableIntent()});
   else{frame({schema:1,phase:'result',offerId28:'1'.repeat(56),bidId28:'2'.repeat(56)});setImmediate(()=>child.stop());}
  },null,false,false,null,true);
  await model.task;assert.equal(model.child.stdio[5].destroyed,true);
 }finally{value.close();}
});

test('actual child body retains real budget through held terminal and dispatches only after durable intent',async()=>{
  const value=syntheticCase();let release,seen;const boundary=new Promise(resolve=>{seen=resolve;});
  try {
    const model=await childModel(value,({message,frame,durableIntent,child,binding})=>{
      if(message.phase==='bound-go'){const intent=durableIntent();frame({schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32:intent});}
      else {assert.equal(message.phase,'go');assert.throws(()=>MainnetCampaignBudget.open(value.location,value.campaign));frame({schema:1,phase:'result',offerId28:'1'.repeat(56),bidId28:'2'.repeat(56)});release=()=>child.stop();seen();}
    });
    let finished=false;model.task.finally(()=>{finished=true;});await boundary;await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);
    release();const result=await model.task;assert.equal(result.stockAcknowledgementOnly,true);assert.equal(result.financialAuthority,false);
    assert.deepEqual(model.sent.map(value=>value.phase),['bound-go','go']);assert.deepEqual(model.signals,[0]);
  }finally{value.close();}
});
test('actual storage drift at durable boundary revokes child without GO and retains accounting',async()=>{
  const value=syntheticCase();
  try {
    const model=await childModel(value,({message,frame,durableIntent,binding})=>{
      if(message.phase==='bound-go'){const intent=durableIntent();fs.appendFileSync(path.join(value.location,'checkpoint.json'),' ');frame({schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32:intent});}
    });
    await assert.rejects(model.task);assert.equal(model.sent.some(value=>value.phase==='go'),false);assert.ok(model.signals.includes('SIGTERM'));
    assert.throws(()=>value.owner.snapshot());assert.equal(JSON.parse(fs.readFileSync(path.join(value.location,'checkpoint.json'))).reservations.length,value.checkpoint.reservations.length);
  }finally{value.close();}
});
test('duplicate pre-POST frames permanently refuse with at most one dispatch and joined child',async()=>{
  const value=syntheticCase();
  try {
    const model=await childModel(value,({message,frame,durableIntent,binding})=>{
      if(message.phase==='bound-go'){const intent=durableIntent();const request={schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32:intent};frame(request);frame(request);}
    });await assert.rejects(model.task);assert.ok(model.sent.filter(value=>value.phase==='go').length<=1);assert.ok(model.signals.includes('SIGTERM'));
    assert.equal(value.owner.snapshot().sendPermission,false);
  }finally{value.close();}
});

test('undefined first child failure remains unknown despite a later known retirement refusal',async()=>{
  const value=syntheticCase();
  try {
    const model=await childModel(value,({message,child})=>{if(message.phase==='bound-go'){child.groupVisible=true;child.emit('error',undefined);}});
    await assert.rejects(model.task,error=>{const diagnostic=model.diagnostic(error);assert.equal(diagnostic.primaryCaught,true);assert.equal(diagnostic.cause,'underlying-cause-withheld');assert.equal(diagnostic.cleanupFailed,true);assert.equal(diagnostic.retirementKnown,false);return true;});
  }finally{value.close();}
});

test('actual parent cancellation joins its child without GO or rearming',async()=>{
 const value=syntheticCase();try{
  const model=await childModel(value,({message,processModel})=>{if(message.phase==='bound-go')processModel.emit('SIGTERM');});
  await assert.rejects(model.task,error=>{assert.equal(model.diagnostic(error).cause,'owner-canceled');return true;});
  assert.equal(model.sent.some(value=>value.phase==='go'),false);assert.ok(model.signals.includes('SIGTERM'));
 }finally{value.close();}
});

test('denied and unknown final group probes retain the actual budget owner',async()=>{
 for(const outcome of ['EPERM','unknown']){const value=syntheticCase();try{
  const model=await childModel(value,({message,frame,durableIntent,child,binding})=>{
   if(message.phase==='bound-go'){const intent=durableIntent();frame({schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32:intent});}
   else {child.groupError=outcome==='EPERM'?Object.assign(new Error('public denied probe'),{code:'EPERM'}):undefined;frame({schema:1,phase:'result',offerId28:'1'.repeat(56),bidId28:'2'.repeat(56)});child.stop();}
  });
  let failure;await assert.rejects(model.task,error=>{failure=error;assert.equal(model.diagnostic(error).retirementKnown,false);return true;});
  const cleanup=[];assert.equal(model.retireBudget(value.owner,true,failure,cleanup),true);assert.equal(model.holdsOwner(value.owner),true);
  assert.throws(()=>MainnetCampaignBudget.open(value.location,value.campaign));assert.equal(value.owner.snapshot().sendPermission,false);
 }finally{value.close();}}
});
test('genuine ESRCH permits actual owning budget retirement',async()=>{
 const value=syntheticCase();try{
  const model=await childModel(value,({message,frame,durableIntent,child,binding})=>{
   if(message.phase==='bound-go'){const intent=durableIntent();frame({schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32:intent});}
   else{frame({schema:1,phase:'result',offerId28:'1'.repeat(56),bidId28:'2'.repeat(56)});child.stop();}
  });await model.task;const cleanup=[];assert.equal(model.retireBudget(value.owner,false,undefined,cleanup),false);assert.deepEqual(cleanup,[]);
  const replacement=MainnetCampaignBudget.open(value.location,value.campaign);replacement.close();
 }finally{value.close();}
});
test('delivered child primary and cleanup bit survive actual Node wrapping and terminal join',async()=>{
 const value=syntheticCase();try{
  const model=await childModel(value,({message,frame,child})=>{if(message.phase==='bound-go'){frame({schema:1,phase:'failure',cause:'fixed_parent_revoked',cleanupFailed:true});queueMicrotask(()=>child.emit('close',2,null));}});
  await assert.rejects(model.task,error=>{for(const current of [error,model.wrapRetirement(error)]){const diagnostic=model.diagnostic(current);assert.equal(diagnostic.cause,'fixed_parent_revoked');assert.equal(diagnostic.childCleanupFailed,true);assert.equal(diagnostic.cleanupFailed,true);}return true;});
 }finally{value.close();}
});

test('last diagnostic channel close fault remains cleanup failure after earlier clean failure frame',async()=>{
 const value=syntheticCase();try{
  const model=await childModel(value,({message,frame,child})=>{if(message.phase==='bound-go'){frame({schema:1,phase:'failure',cause:'fixed_parent_revoked',cleanupFailed:false});queueMicrotask(()=>child.emit('close',2,null));}});
  await assert.rejects(model.task,error=>{const diagnostic=model.diagnostic(model.wrapRetirement(error));assert.equal(diagnostic.cause,'fixed_parent_revoked');assert.equal(diagnostic.childCleanupFailed,true);assert.equal(diagnostic.cleanupFailed,true);return true;});
 }finally{value.close();}
});

test('runtime check pins canonical interpreter bytes while retaining the reviewed venv path',async()=>{
 const value=syntheticCase();
 try {
  const nodeImage=path.join(value.directory,'node-image'),pythonImage=path.join(value.directory,'python-image'),nodeAlias=path.join(value.directory,'node-alias'),pythonAlias=path.join(value.directory,'python-alias');
  fs.writeFileSync(nodeImage,'public-node-fixture',{mode:0o600});fs.writeFileSync(pythonImage,'public-python-fixture',{mode:0o600});
  fs.symlinkSync(nodeImage,nodeAlias);fs.symlinkSync(pythonImage,pythonAlias);
  const model=await childModel(value,()=>{});
  model.processModel.execPath=nodeAlias;
  const selected={nodeSha256:digest('public-node-fixture'),python:pythonAlias,pythonSha256:digest('public-python-fixture')};
  assert.doesNotThrow(()=>model.verifyRuntime(selected));
  fs.writeFileSync(pythonImage,'changed-public-image');
  assert.throws(()=>model.verifyRuntime(selected),error=>model.diagnostic(error).cause==='selected-interpreter-changed');
  model.child.stop();await assert.rejects(model.task);
 } finally {value.close();}
});

for(const operation of ['publish','accept','take'])test(`ordinary actual parent body requires durable ${operation} intent and joins child`,async()=>{
 const value=syntheticCase(),controller={schema:4,sources:{reviewed:'public'},case:{case_id:caseId,directory:path.join(value.directory,'ordinary-'+operation),network:'mainnet',protocol:7,direction:'WowForLtc',stock_side:operation==='take'?'Taker':'Maker',stock_role:operation==='take'?'Leader':'Follower',native_role:operation==='take'?'Follower':'Leader',local_messaging_address:'public-local',peer_messaging_address:'public-peer',ltc_atoms:'101000',wow_atoms:'50000000000',ltc_fee_rate:'2',wow_fee_rate:'3',offer_ttl_secs:600,lock_secs:7200},action:{operation,...(operation==='publish'?{}:{offer_id:'1'.repeat(56)}),...(operation==='accept'?{bid_id:'2'.repeat(56)}:{})}};
 try{const before=value.owner.snapshot();const model=await childModel(value,({message,frame,durableIntent,child,binding})=>{
  if(message.phase==='bound-go')frame({schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32:durableIntent()});
  else{assert.equal(message.phase,'go');frame({schema:1,phase:'result',operation,offerId28:'1'.repeat(56),bidId28:operation==='publish'?null:'2'.repeat(56)});setImmediate(()=>child.stop());}
 },controller);const result=await model.task;assert.equal(result.operation,operation);assert.equal(result.settlementVerified,false);assert.deepEqual(value.owner.snapshot(),before);assert.deepEqual(model.sent.map(x=>x.phase),['bound-go','go']);}finally{value.close();}
});

for(const unknown of [false,true])test(`real storage fault preserves budget lease until child retirement is ${unknown?'unknown':'confirmed'}`,async()=>{
 const value=syntheticCase(),surface=path.join(value.location,'unexpected-public-evidence');const before=fs.readFileSync(path.join(value.location,'checkpoint.json'));
 try{const model=await childModel(value,({message,frame,durableIntent,child,binding})=>{
  if(message.phase==='bound-go'){const intent=durableIntent();fs.writeFileSync(surface,'public', {mode:0o600});child.groupVisible=unknown;frame({schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32:intent});}
 });let failure;await assert.rejects(model.task,error=>{failure=error;assert.equal(model.diagnostic(error).retirementKnown,!unknown);return true;});
 assert.equal(model.sent.some(x=>x.phase==='go'),false);assert.throws(()=>value.owner.snapshot());assert(fs.existsSync(path.join(value.location,'writer.lock')));
 fs.unlinkSync(surface);assert.throws(()=>MainnetCampaignBudget.open(value.location,value.campaign));
 const cleanup=[];assert.equal(model.retireBudget(value.owner,true,failure,cleanup),unknown);assert.deepEqual(cleanup,[]);
 if(unknown){assert.equal(model.holdsOwner(value.owner),true);assert(fs.existsSync(path.join(value.location,'writer.lock')));assert.throws(()=>MainnetCampaignBudget.open(value.location,value.campaign));}
 else{assert(!fs.existsSync(path.join(value.location,'writer.lock')));const reopened=MainnetCampaignBudget.open(value.location,value.campaign);try{assert.deepEqual(reopened.snapshot().cumulativeReserved,value.snapshot.cumulativeReserved);}finally{reopened.close();}}
 assert.deepEqual(fs.readFileSync(path.join(value.location,'checkpoint.json')),before);
 }finally{value.close();}
});


for(const bad of [false,true])test(`actual parent checks unsigned child proof before GO, changed proof=${bad}`,async()=>{
 const value=syntheticCase(),canonical=(await import('./basicswap-public-stock-budget.mjs')).publicStockCanonical;
 const controller={schema:4,sources:{stock_plan_sha256:'4'.repeat(64)},case:{case_id:caseId,engine_pid:222,directory:path.join(value.directory,'ordinary-custody'),network:'mainnet',protocol:7,direction:'WowForLtc',stock_side:'Maker',stock_role:'Follower',native_role:'Leader',local_messaging_address:'public-local',peer_messaging_address:'public-peer',ltc_atoms:'101000',wow_atoms:'50000000000',ltc_fee_rate:'2',wow_fee_rate:'3',offer_ttl_secs:600,lock_secs:7200},action:{operation:'publish'}};
 const before=value.owner.snapshot();
 try{const model=await childModel(value,({message,frame,durableIntent,child,binding})=>{
  if(message.phase==='bound-go'){
   const intentDigest32=durableIntent();binding.exposure.pendingCustody=['5'.repeat(64)];binding.exposure.retiredOfferIds=['8'.repeat(56)];binding.exposure.retainedDigest32='6'.repeat(64);
   const runtime={schema:1,kind:'ordinary-stock-runtime-owner',case_id:caseId,case_sha256:digest(canonical({case:controller.case,sources:controller.sources})),engine:{pid:222,ppid:220},supervisor:{pid:220},groups:[222,223,224],profile_node:{device:'1',inode:'2'},stock_plan_sha256:controller.sources.stock_plan_sha256};
   const runtimeRaw=Buffer.from(canonical(runtime));fs.writeFileSync(path.join(controller.case.directory,'runtime-owner.json'),runtimeRaw,{mode:0o600});
   const proof={schema:1,kind:'ordinary-stock-unsigned-custody',case_id:caseId,operation:'publish',retained_sha256:bad?'7'.repeat(64):binding.exposure.retainedDigest32,runtime_sha256:digest(runtimeRaw),retired_case_ids:binding.exposure.pendingCustody,retired_offer_ids:['8'.repeat(56)],financial_authority:false,reservations_released:false},raw=Buffer.from(canonical(proof));
   fs.writeFileSync(path.join(controller.case.directory,'publish.custody.json'),raw,{mode:0o600});frame({schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32,custodyDigest32:digest(raw)});
  }else{assert.equal(message.phase,'go');frame({schema:1,phase:'result',operation:'publish',offerId28:'1'.repeat(56),bidId28:null});setImmediate(()=>child.stop());}
 },controller);
 if(bad){await assert.rejects(model.task);assert.deepEqual(model.sent.map(x=>x.phase),['bound-go']);}else{await model.task;assert.deepEqual(model.sent.map(x=>x.phase),['bound-go','go']);}
 assert.deepEqual(value.owner.snapshot(),before);
 }finally{value.close();}
});


test('private parent records joined pre-intent retirement and resumes exact case without recharging',async()=>{
 const value=syntheticCase(),directory=path.join(value.directory,'case');
 const controller={schema:4,sources:{},case:{case_id:caseId,directory},action:{operation:'publish'}};
 const before=fs.readFileSync(path.join(value.location,'checkpoint.json'));
 try{
  for(let attempt=0;attempt<2;attempt++){
   const model=await childModel(value,({message,frame,child})=>{
    if(message.phase==='bound-go'){
     assert.equal(message.preIntentResume===null,attempt===0);
     if(attempt===0){fs.mkdirSync(directory,{mode:0o700});fs.writeFileSync(path.join(directory,'binding.json'),'{}',{mode:0o600});}
     frame({schema:1,phase:'failure',cause:'public_runtime_temporarily_unavailable',cleanupFailed:false});
     setImmediate(()=>child.emit('close',1,null));
    }
   },controller,true);
   await assert.rejects(model.task);
   const proof=JSON.parse(fs.readFileSync(directory+'.owner-publish/'+String(attempt).padStart(3,'0')+'.retired.json'));
   assert.equal(proof.dispatched,false);assert.equal(proof.retirement,'joined-group-absent-clean');assert.equal(model.sent.some(x=>x.phase==='go'),false);
   assert.deepEqual(fs.readFileSync(path.join(value.location,'checkpoint.json')),before);
  }
  fs.writeFileSync(path.join(directory,'publish.intent.json'),'{}',{mode:0o600});
  await assert.rejects(childModel(value,()=>assert.fail('intent-present case spawned'),controller,true));
 }finally{value.close();}
});
test('reviewed publication recovery joins exact retirement and the original reservation once',async()=>{
 const value=syntheticCase(),directory=path.join(value.directory,'case');
 const controller={schema:4,sources:{},case:{case_id:caseId,directory},action:{operation:'publish'}};
 const before=fs.readFileSync(path.join(value.location,'checkpoint.json'));
 const ownerDir=directory+'.owner-publish';
 const refusal=({message,frame,child})=>{
  if(message.phase==='bound-go'){
   frame({schema:1,phase:'failure',cause:'fixed_parent_entry_required',cleanupFailed:false});
   setImmediate(()=>child.emit('close',1,null));
  }
 };
 try{
  await assert.rejects((await childModel(value,refusal,controller,true)).task);
  const names=['binding.json','000.intent.json','000.retired.json'];
  const recovery=Object.fromEntries(names.map(name=>[name,digest(fs.readFileSync(path.join(ownerDir,name)))]));
  const forbidSpawn=()=>assert.fail('unverified publication started');
  await assert.rejects(childModel(value,forbidSpawn,controller,{successor:true}));
  await assert.rejects(childModel(value,forbidSpawn,controller,{successor:true,recovery:{...recovery,'000.retired.json':'f'.repeat(64)}}));
  let resumed=false;
  const successor=await childModel(value,params=>{
   if(params.message.phase==='bound-go'){
    assert.equal(params.message.preIntentResume,recovery['000.retired.json']);resumed=true;
   }
   refusal(params);
  },controller,{successor:true,recovery});
  await assert.rejects(successor.task);
  assert.ok(resumed);
  assert.deepEqual(fs.readFileSync(path.join(value.location,'checkpoint.json')),before);
  for(const name of names)assert.equal(digest(fs.readFileSync(path.join(ownerDir,name))),recovery[name]);
  await assert.rejects(childModel(value,forbidSpawn,controller,{successor:true,recovery}));
 }finally{value.close();}
});
test('unknown child retirement and changed cutoff cannot create pre-intent retry authority',async()=>{
 for(const kind of ['unknown','dirty','cutoff','no-pid','incomplete-marker']){
  const value=syntheticCase(),directory=path.join(value.directory,'case');
  const controller={schema:4,sources:{},case:{case_id:caseId,directory},action:{operation:'publish'}};
  try{
   const model=await childModel(value,({message,frame,child})=>{
    if(message.phase==='bound-go'){
     if(kind==='unknown')child.groupVisible=true;
     if(kind==='no-pid')delete child.pid;
     if(kind==='incomplete-marker')fs.writeFileSync(directory+'.owner-publish/000.retired.json','{',{mode:0o600});
     frame({schema:1,phase:'failure',cause:'public_runtime_temporarily_unavailable',cleanupFailed:kind==='dirty'});
     setImmediate(()=>child.emit('close',1,null));
    }
   },controller,true);await assert.rejects(model.task);
   if(kind==='cutoff')value.review.valid_until+=1;
   else if(kind!=='incomplete-marker')assert.equal(fs.existsSync(directory+'.owner-publish/000.retired.json'),false);
   await assert.rejects(childModel(value,()=>assert.fail('unqualified retry spawned'),controller,true));
  }finally{value.close();}
 }
});


test('actual parent inventory flow never sends financial GO or changes campaign rows',async()=>{
 for(const bad of [false,true,'stale','future','wall-regression','monotonic-regression','expired','targets-valid','targets-hash','targets-unasked','primary-valid','primary-hash','primary-seed','primary-unasked']){
  const value=syntheticCase(),before=fs.readFileSync(path.join(value.location,'checkpoint.json'));
  value.review.peer='peer-b';value.review.engine_pid=123;
  const addresses={LTC:'ltc1'+'q'.repeat(39),WOW:'W'+'a'.repeat(96)},hashes=Object.fromEntries(Object.entries(addresses).map(([coin,address])=>[coin,digest(address)]));
  const targets=typeof bad==='string'&&bad.startsWith('targets-'),primary=typeof bad==='string'&&bad.startsWith('primary-');
  if(targets&&bad!=='targets-unasked')value.review.expectedReceiveAddressSha256=hashes;
  if(primary&&bad!=='primary-unasked')value.review.includeWowPrimary=true;
  try{
   const ordinary={schema:4,sources:{},case:{case_id:caseId},action:{operation:'inspect'}};
   const model=await childModel(value,({message,frame,child,binding})=>{
    if(message.phase==='bound-go'){
     const summary={network:'mainnet',network_evidence:'engine_assertion_only'};
     for(const key of ['num_swapping','num_network_offers','num_sent_offers','num_sent_active_offers','num_recv_bids','num_sent_bids','num_sent_active_bids','num_recv_active_bids','num_available_bids','num_watched_outputs'])summary[key]=0;
     const wallet=coin=>({coin,balance_native:'0',unconfirmed_native:'0',expected_seed:bad!=='primary-seed'||coin!=='WOW',blocks:1,wallet_blocks:coin==='WOW'?1:null,deposit_address_sha256:targets?hashes[coin]:null,evidence:'Peer assertions only; not custody, inclusion, independent chain confirmation or spend authority.'});
     if(bad==='wall-regression')binding.inventoryClock.lastWall=Date.now()+1000;
     if(bad==='monotonic-regression')binding.inventoryClock.lastMono=Number.MAX_SAFE_INTEGER;
     if(bad==='expired')binding.inventoryClock.monotonicDeadline=0;
     frame(bad===true?{schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32:'8'.repeat(64)}:{schema:1,phase:'inventory',case32:binding.reviewDigest,reviewSha256:binding.reviewDigest,peer:'peer-b',enginePid:123,observedAt:bad==='stale'?1:Math.floor(Date.now()/1000)+(bad==='future'?60:0),summary,networks:{enabled:true,active:true,key_pending_restart:false,restart_required:false,relays_receiving:1,relays:[{url:'ws://127.0.0.1:1234',connected:true,receiving:true}]},wallets:{LTC:wallet('LTC'),WOW:wallet('WOW')},financialAuthority:false,settlementConfirmation:'unknown',custodyVerified:false,...(targets?{receiveTargets:Object.fromEntries(Object.entries(addresses).map(([coin,address])=>[coin,{coin,network:'mainnet',address,addressSha256:bad==='targets-hash'?'7'.repeat(64):hashes[coin]}]))}:{}),...(primary?{wowPrimary:{coin:'WOW',network:'mainnet',address:'W'+'b'.repeat(96),addressSha256:bad==='primary-hash'?'7'.repeat(64):digest('W'+'b'.repeat(96))}}:{})});
     if(!bad||bad==='targets-valid'||bad==='primary-valid')setImmediate(()=>child.stop());
    }
   },ordinary,false,true);
   if(bad&&bad!=='targets-valid'&&bad!=='primary-valid')await assert.rejects(model.task);else{const v=await model.task;assert.equal(v.financialAuthority,false);assert.equal(v.custodyVerified,false);assert.equal(v.settlementConfirmation,'unknown');assert.equal(Object.hasOwn(v,'stockAcknowledgementOnly'),false);assert.equal(Object.hasOwn(v,'receiveTargets'),bad==='targets-valid');if(bad==='targets-valid')assert.equal(model.sent[0].receiveTargets,'existing-ltc-wow-mainnet');assert.equal(Object.hasOwn(v,'wowPrimary'),bad==='primary-valid');if(bad==='primary-valid')assert.equal(model.sent[0].wowPrimaryTarget,'existing-wow-mainnet-primary-v1');}
   assert.equal(model.sent.some(v=>v.phase==='go'),false);assert.deepEqual(fs.readFileSync(path.join(value.location,'checkpoint.json')),before);
  }finally{value.close();}
 }
});



test('actual parent joins read-only credit without a financial GO or changed campaign rows',async()=>{
 for(const bad of [false,true]){
  const value=syntheticCase(),before=fs.readFileSync(path.join(value.location,'checkpoint.json'));
  const h=n=>String(n).repeat(64),id=n=>String(n).repeat(56),candidate={case32:h(7),offerId28:id(5),bidId28:id(6),wowAtoms:'1000',maxSweepFeeAtoms:'10',native:{session32:h(4)}};
  value.review.candidate=candidate;const selected={mainAddressSha256:h(1)};
  const ordinary={schema:4,sources:{},case:{case_id:caseId},action:{operation:'inspect'}};
  try{
   const model=await childModel(value,({message,frame,child,binding})=>{if(message.phase==='bound-go'){
    assert.equal(message.creditNodeSha256,'8'.repeat(64));assert.equal(message.creditSelectionSha256,'9'.repeat(64));
    const receipt={schema:1,kind:'stock-leader-wow-recipient-comparison',case32:candidate.case32,offerId28:candidate.offerId28,bidId28:candidate.bidId28,session32:candidate.native.session32,recipientAddressSha256:selected.mainAddressSha256,financialAuthority:false,chainworkVerified:false,nonOwnedOutputAmountsVerified:false,stockOwnerVerified:false,nativeCausalityVerified:false,stockCustodyVerified:false,settlementVerified:bad,recipientOwnershipVerified:true,ownedAmountCommitmentsVerified:true,wireDigestMatched:true,canonicalTransactionHashVerified:true,daemonWireDigestMatched:true,stockGraphDataMatched:true,transaction32:h(1),wireDigest32:h(2),tipHash32:h(3),chainTrust:'selected-backend-daemon',confirmations:10,inclusionHeight:100,tipHeight:109,unownedOutputCount:1,outputs:[{index:0,publicKey32:h(8),amountAtoms:'995'}],principalAtoms:'1000',receivedAtoms:'995',feeAtoms:'5'};
    frame({schema:1,phase:'credit',case32:binding.reviewDigest,reviewSha256:binding.reviewDigest,receipt});if(!bad)setImmediate(()=>child.stop());
   }},ordinary,false,true,selected);
   if(bad)await assert.rejects(model.task);else{const result=await model.task;assert.equal(result.settlementVerified,false);assert.equal(result.nativeCausalityVerified,false);}
   assert.equal(model.sent.some(v=>v.phase==='go'),false);assert.deepEqual(fs.readFileSync(path.join(value.location,'checkpoint.json')),before);
  }finally{value.close();}
 }
});

test('expired inventory source refuses before parsing or reading a runtime envelope',async()=>{
 const vm=await import('node:vm'),sourcePath=new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url);
 const source=fs.readFileSync(sourcePath,'utf8').replace('const PUBLIC_INVENTORY_ADMISSION = stockInventorySelection();','const PUBLIC_INVENTORY_ADMISSION = {notAfter:1};');
 let fileTouched=false;const context=vm.createContext({process:{argv:[]},URL});
 const module=new vm.SourceTextModule(source,{context,initializeImportMeta(meta){meta.url=sourcePath.href;}});
 await module.link(async name=>{const values=name==='node:fs'?{default:new Proxy({}, {get(){fileTouched=true;throw Error('file access before source admission');}})}:await import(name.startsWith('.')?new URL(name,sourcePath).href:name);
  return new vm.SyntheticModule(Object.keys(values),function(){for(const key of Object.keys(values))this.setExport(key,values[key]);},{context});});
 await module.evaluate();await assert.rejects(module.namespace.main([]),error=>module.namespace.stockOperatorCause(error)==='inventory-source-window-expired');assert.equal(fileTouched,false);
});

for(const fault of ['none','missing-digest','changed-summary'])test('actual parent requires authenticated completed-history custody before GO '+fault,async()=>{
 const value=syntheticCase(),helpers=await import('./basicswap-public-stock-budget.mjs'),canonical=helpers.publicStockCanonical,h=n=>String(n).repeat(64),id=n=>String(n).repeat(56);
 const c={case_id:caseId,review_id:h(7),source_commit:'277b46b0278f1cc76199f7e847988647a1b36e38',peer:'peer-b',engine_pid:222,directory:path.join(value.directory,'completed-custody'),network:'mainnet',protocol:7,direction:'WowForLtc',stock_side:'Maker',stock_role:'Follower',native_role:'Leader',local_messaging_address:'public-local',peer_messaging_address:'public-peer',ltc_atoms:'101000',wow_atoms:'50000000000',ltc_fee_rate:'2',wow_fee_rate:'3',offer_ttl_secs:600,lock_secs:7200,valid_until:2000,ltc_address_sha256:h(3),wow_address_sha256:h(4)};
 const controller={schema:4,sources:{stock_plan_sha256:h(4)},case:c,action:{operation:'publish'}},prior={schema:4,sources:controller.sources,case:{...c,case_id:h(5),review_id:h(6),direction:'LtcForWow',stock_role:'Leader',native_role:'Follower'},action:{operation:'accept',offer_id:id(8),bid_id:id(9)}};
 const ref=name=>({path:'/public/'+name,sha256:h(7)}),old={...Object.fromEntries(['case_id','review_id','direction','stock_side','stock_role','native_role','network','protocol','ltc_atoms','wow_atoms'].map(key=>[key,prior.case[key]])),offer_id:id(8),bid_id:id(9),transactions:{ltc_lock:h(1),ltc_redeem:h(2),wow_lock:h(3),wow_claim:h(4),ltc_refund:null,ltc_refund_spend:null},evidence:Object.fromEntries(['case_review','stock_completion','ltc_settlement','wow_settlement','campaign_snapshot'].map(key=>[key,ref(key)]))};
 const baseline={schema:1,kind:'ordinary-stock-completed-history',reviewed_at:900,valid_until:2000,campaign_id:value.campaign.campaignId,stock:{plan_sha256:h(4),peer:'peer-b',profile_node:{device:'1',inode:'2'},ltc_address_sha256:h(3),wow_address_sha256:h(4),initial_inventory:ref('initial')},prior:[old],rows:{sentoffers:[{offer_id:id(8)}],bids:[{was_sent:0,was_received:1}]},quiet_inventory:ref('quiet'),successor:{...Object.fromEntries(['case_id','direction','stock_side','stock_role','native_role','network','protocol','ltc_atoms','wow_atoms'].map(key=>[key,c[key]])),messaging_rows:[]}};
 const approval={schema:1,kind:'independent-ordinary-stock-completed-history-review',baseline_sha256:digest(canonical(baseline)),decision:'accept-exact-baseline-for-successor',evidence_sha256:digest(canonical([baseline.stock.initial_inventory,baseline.quiet_inventory,...Object.keys(old.evidence).sort().map(key=>old.evidence[key])])),limitations:'Fictional public framing model, no real completed history.'};
 const before=value.owner.snapshot(),completed=helpers.verifyPublicStockCompletedBudget({campaign:value.campaign,stockPlanSha256:h(4)},controller,baseline,approval,[{plan:{schema:3,kind:'ordinary-stock-operation'},controller:prior,snapshot:before}],1000);
 try{
  const model=await childModel(value,({message,frame,durableIntent,child,binding})=>{
   if(message.phase==='bound-go'){
    const intentDigest32=durableIntent();binding.completed=completed;
    const runtime={schema:1,kind:'ordinary-stock-runtime-owner',case_id:caseId,case_sha256:digest(canonical({case:c,sources:controller.sources})),engine:{pid:222,ppid:220},supervisor:{pid:220},groups:[222],profile_node:{device:'1',inode:'2'},stock_plan_sha256:h(4)},runtimeRaw=Buffer.from(canonical(runtime));
    fs.writeFileSync(path.join(c.directory,'runtime-owner.json'),runtimeRaw,{mode:0o600});
    const proof={schema:1,kind:'ordinary-stock-completed-history-custody',case_id:caseId,operation:'publish',baseline_sha256:digest(canonical(baseline)),independent_review_sha256:digest(canonical(approval)),runtime_sha256:digest(runtimeRaw),snapshot_sha256:h(7),prior_case_ids:[h(5)],prior_offer_ids:[id(8)],stage:'publish',expected_summary:{num_sent_offers:1,num_sent_bids:0,num_recv_bids:1,num_network_offers:0,num_sent_active_offers:0,num_sent_active_bids:0,num_recv_active_bids:0,num_available_bids:0,num_swapping:0,num_watched_outputs:0},financial_authority:false,reservations_released:false};
    if(fault==='changed-summary')proof.expected_summary.num_sent_bids++;
    const bytes=Buffer.from(canonical(proof));fs.writeFileSync(path.join(c.directory,'publish.custody.json'),bytes,{mode:0o600});
    frame({schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32,...(fault==='missing-digest'?{}:{custodyDigest32:digest(bytes)})});
   }else{assert.equal(message.phase,'go');frame({schema:1,phase:'result',operation:'publish',offerId28:'1'.repeat(56),bidId28:null});setImmediate(()=>child.stop());}
  },controller);
  if(fault==='none'){await model.task;assert.deepEqual(model.sent.map(row=>row.phase),['bound-go','go']);}
  else{await assert.rejects(model.task);assert.deepEqual(model.sent.map(row=>row.phase),['bound-go']);}
  assert.deepEqual(value.owner.snapshot(),before);
 }finally{value.close();}
});


test('completed parent reads and retains original native facts before any budget writer opens', () => {
 const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'stock-prior-native-facts-'));fs.chmodSync(directory,0o700);
 try{
  const canonical=value=>value&&typeof value==='object'&&!Array.isArray(value)?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
  const put=(name,value)=>{const file=path.join(directory,name),raw=Buffer.from(canonical(value));fs.writeFileSync(file,raw,{mode:0o600});return {path:file,sha256:digest(raw)};};
  const controller=put('controller.json',{schema:4}),facts=put('facts.json',{kind:'fictional-original-native-facts'}),snapshot=put('snapshot.json',{snapshot:'fictional-retained-book'});
  let plan=put('plan.json',{controller,nativeFacts:facts});
  const old={evidence:{case_review:plan,campaign_snapshot:snapshot,stock_completion:facts,ltc_settlement:facts,wow_settlement:facts}},refs=[];
  readCompletedPublicStockPrior(old,refs);
  assert.ok(refs.some(row=>row.value.path===facts.path&&row.value.sha256===facts.sha256&&row.privateFile===true));
  fs.writeFileSync(facts.path,'{}');assert.throws(()=>readCompletedPublicStockPrior(old,[]));
  fs.unlinkSync(facts.path);assert.throws(()=>readCompletedPublicStockPrior(old,[]));
  old.evidence.case_review=put('plan.json',{controller,nativeFacts:null});assert.throws(()=>readCompletedPublicStockPrior(old,[]));
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});


test('actual parent reads three exact prior sources before budget acquisition and refuses out-of-bounds lists',async()=>{
 const {readCompletedPublicStockPriors}=await import('./basicswap-native-mainnet-leader.mjs');
 const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'stock-three-priors-'));fs.chmodSync(directory,0o700);
 try{
  const canonical=value=>value&&typeof value==='object'&&!Array.isArray(value)?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
  const put=(name,value)=>{const file=path.join(directory,name),raw=Buffer.from(canonical(value));fs.writeFileSync(file,raw,{mode:0o600});return {path:file,sha256:digest(raw)};};
  const prior=[];for(let i=0;i<3;i++){const controller=put(`controller-${i}`,{schema:4,index:i}),facts=put(`facts-${i}`,{kind:'fictional',index:i}),snapshot=put(`snapshot-${i}`,{snapshot:{index:i}}),plan=put(`plan-${i}`,{schema:3,kind:'ordinary-stock-operation',controller,nativeFacts:facts});prior.push({evidence:{case_review:plan,campaign_snapshot:snapshot,stock_completion:facts,ltc_settlement:facts,wow_settlement:facts}});}
  const refs=[],found=readCompletedPublicStockPriors({prior},refs);assert.deepEqual(found.map(row=>row.controller.index),[0,1,2]);
  for(const old of prior)assert.ok(refs.some(ref=>ref.value.path===old.evidence.case_review.path));
  assert.throws(()=>readCompletedPublicStockPriors({prior:[]},[]));assert.throws(()=>readCompletedPublicStockPriors({prior:[...prior,prior[0]]},[]));
  fs.unlinkSync(prior[2].evidence.case_review.path);assert.throws(()=>readCompletedPublicStockPriors({prior},[]));
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('modern reference sources are verified before the parent can read a review',async()=>{
 const vm=await import('node:vm'),source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8');
 const start=source.indexOf('function stockReferenceSources('),end=source.indexOf('async function inventoryMain(',start);assert.ok(start>=0&&end>start);
 const seen=[],context=vm.createContext({path,ROOT:'/fixed',exact(value,keys){assert.equal(Object.keys(value).sort().join(','),Array.from(keys).sort().join(','));},reference(value,privateFile){seen.push({path:value.path,privateFile});if(value.sha256==='changed')throw Error('changed source');}});
 const module=new vm.SourceTextModule(source.slice(start,end)+'\nexport {stockReferenceSources};',{context});await module.link(()=>{});await module.evaluate();
 assert.equal(module.namespace.stockReferenceSources({schema:1}).length,0);
 const selected={schema:2,reference:{id:'modern-0192',contractSha256:'fixed',moduleSha256:'changed'}};assert.throws(()=>module.namespace.stockReferenceSources(selected));
 assert.deepEqual(seen.map(row=>row.path),['/fixed/scripts/basicswap-stock-reference.json','/fixed/packages/e2e/scripts/basicswap-stock-reference.mjs']);assert.ok(seen.every(row=>row.privateFile===false));
});
test('owned stock observation is private, create-only and retains exact bytes',async()=>{
 const vm=await import('node:vm'),source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8');
 const own=source.slice(source.indexOf('function identity('),source.indexOf('function parse(')),writer=source.slice(source.indexOf('function privateDirectory('),source.indexOf('function preIntentJournal(')),persist=source.slice(source.indexOf('function persistStockReferenceObservation('),source.indexOf('async function inventoryMain('));
 const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'stock-reference-test-'));fs.chmodSync(dir,0o700);fs.mkdirSync(path.join(dir,'Build'),{mode:0o700});
 try{const context=vm.createContext({fs,path,process,Buffer,HASH:/^[0-9a-f]{64}$/,need(ok){if(!ok)throw Error('refused');},hash:bytes=>createHash('sha256').update(bytes).digest('hex'),stable:value=>JSON.stringify(value)});
  const module=new vm.SourceTextModule(own+writer+persist+'\nexport {persistStockReferenceObservation};',{context});await module.link(()=>{});await module.evaluate();
  const id='1'.repeat(64),result=module.namespace.persistStockReferenceObservation(dir,id,{schema:1});assert.equal(fs.statSync(result.path).mode&0o777,0o600);assert.equal(fs.readFileSync(result.path,'utf8'),'{"schema":1}');assert.throws(()=>module.namespace.persistStockReferenceObservation(dir,id,{schema:2}));assert.equal(fs.readFileSync(result.path,'utf8'),'{"schema":1}');
  const other=path.join(dir,'other'),linkHome=path.join(dir,'link-home');fs.mkdirSync(other,{mode:0o700});fs.mkdirSync(linkHome,{mode:0o700});fs.symlinkSync(other,path.join(linkHome,'Build'));assert.throws(()=>module.namespace.persistStockReferenceObservation(linkHome,'2'.repeat(64),{schema:1}));assert.equal(fs.readdirSync(other).length,0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('modern inventory persists only after child and budget retirement succeed',async()=>{
 const vm=await import('node:vm'),source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8');
 const body=source.slice(source.indexOf('async function inventoryMain('),source.indexOf('async function creditMain('));
 for(const fail of [false,true]){const steps=[],selection={schema:2,childSha256:'1',makerSha256:'2',budgetModuleSha256:'3',comparisonModuleSha256:'4',stockPlanSha256:'5',campaignDirectory:'/campaign',campaign:{}},review={sources:{observer_path:'/observer',observer_sha256:'6',helper_path:'/helper',helper_sha256:'7',stock_plan_path:'/plan',stock_plan_sha256:'5'}};
  const context=vm.createContext({PUBLIC_INVENTORY_ADMISSION:selection,ADMISSION:null,process:{platform:'darwin',execArgv:[],env:{},argv:['node','/owner']},path,os:{homedir:()=>'/home'},fileURLToPath:()=>'/owner',ROOT:'/root',CHILD:'/child',Buffer,Date,
   need(ok){if(!ok)throw Error('refused');},assertInventorySelectionWindow(){},assertSelectedRuntime(){},stockReferenceSources:()=>[],parse:()=>({file:'/review',digest:'case'}),readOwned:()=>Buffer.from('x'),hash:()=> 'case',decodePublicStockJson:()=>review,validatePublicStockInventory(){},reference:()=>Buffer.from('{"relays":[]}'),identity:()=>'',fs:{lstatSync:()=>({})},
   MainnetCampaignBudget:{open(){return {snapshot:()=>({})}}},async runOwnedStockChild(){steps.push('child');if(fail)throw Error('failed');return {referenceObservation:{schema:1}};},retireStockBudget(){steps.push('retire');return false;},retired(_caught,error){return error;},persistStockReferenceObservation(){steps.push('persist');return {path:'/fixed',sha256:'x'}}});
  const module=new vm.SourceTextModule(body+'\nexport {inventoryMain};',{context,initializeImportMeta(meta){meta.url='file:///owner';}});await module.link(()=>{});await module.evaluate();
  if(fail){await assert.rejects(module.namespace.inventoryMain([]));assert.deepEqual(steps,['child','retire']);}else{await module.namespace.inventoryMain([]);assert.deepEqual(steps,['child','retire','persist']);}
 }
});
test('actual ordinary parent checks native accounting before every stock operation',async()=>{
 const vm=await import('node:vm');const source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8');
 const start=source.indexOf('function c8HistoryInput('),end=source.indexOf('async function nativePrechargeMain(',start);
 assert.ok(start>=0&&end>start);const body=source.slice(start,end);
 for(const operation of ['publish','accept','take']){
  const sentinel=new Error('native accounting refused');let opened=0,verified=0,reserved=0,spawned=0,closed=0,decodes=0;
  const controller={case:{case_id:'a'.repeat(64)},sources:{observer_path:'/observer',observer_sha256:'1'.repeat(64),helper_path:'/helper',helper_sha256:'2'.repeat(64),stock_plan_path:'/plan',stock_plan_sha256:'3'.repeat(64)},action:{operation}};
  const review={controller:{},nativeFacts:null},selection={campaignDirectory:'/campaign',campaign:{},budgetModuleSha256:'4'.repeat(64),comparisonModuleSha256:'5'.repeat(64),childSha256:'6'.repeat(64),makerSha256:'7'.repeat(64)};
  const context=vm.createContext({LTC_MINIMUM_PUBLICATION:{case32:'0'.repeat(64)},PUBLIC_ADMISSION:selection,PUBLIC_NATIVE_PRECHARGE_ADMISSION:{},ADMISSION:null,PUBLIC_COMPLETED_HISTORY_ADMISSION:null,
   process:{platform:'darwin',execArgv:[],env:{},argv:['node','/owner']},path,os:{homedir:()=>'/home'},fileURLToPath:()=>'/owner',ROOT:'/root',CHILD:'/child',
   need(ok){if(!ok)throw new Error('unexpected admission');},assertSelectedRuntime(){},stockReferenceSources:()=>[],parse:()=>({file:'/review',digest:'x'}),readOwned:()=>Buffer.from('x'),hash:()=> 'x',
   decodePublicStockJson:()=>++decodes===1?review:controller,exact(){},reference(){},identity:()=>'',fs:{lstatSync:()=>({})},
   validatePublicStockPlan:()=>({operation}),selectPublicStockCompletedHistory:()=>null,
   MainnetCampaignBudget:{open(){opened++;return {close(){closed++;}};}},
   verifyNativePrecharge(){verified++;throw sentinel;},inspectPreIntentAttempt(){throw Error('attempt must not start');},
   reservePublicStockExposure(){reserved++;},runOwnedStockChild(){spawned++;},retireStockBudget(owner){owner.close();return false;},retired(_caught,error){return error;},Date});
  const module=new vm.SourceTextModule(body+'\nexport {ordinaryMain};',{context,initializeImportMeta(meta){meta.url='file:///owner';}});await module.link(()=>{});await module.evaluate();
  await assert.rejects(module.namespace.ordinaryMain([]),error=>error===sentinel);
  assert.equal(opened,1);assert.equal(verified,1);assert.equal(closed,1);assert.equal(reserved,0);assert.equal(spawned,0);
 }
});

test('actual expired precharge only observes a complete exact batch and never creates missing rows',async()=>{
 const vm=await import('node:vm');const source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8');
 const start=source.indexOf('function c8HistoryInput('),end=source.indexOf('export async function main(',start);assert.ok(start>=0&&end>start);
 for(const mode of ['existing','missing','source-drift']){
  const present=mode!=='missing';let writes=0,sourceChecks=0;const profile={campaignDirectory:'/campaign',campaign:{},notAfter:1000,cases:[{caseId}]};const rows=Array.from({length:8},()=>({}));
  const review={schema:1,kind:'ordinary-native-exposure-precharge',selectionSha256:'x',valid_until:800};
  const context=vm.createContext({PUBLIC_ADMISSION:{budgetModuleSha256:'1',comparisonModuleSha256:'2'},PUBLIC_NATIVE_PRECHARGE_ADMISSION:profile,ADMISSION:null,ROOT:'/root',fs:{lstatSync:()=>({})},reference(){if(++sourceChecks===3&&mode==='source-drift')throw Error('source-drift');},identity:()=>'',
   process:{platform:'darwin',execArgv:[],env:{},argv:['node','/owner']},path,fileURLToPath:()=>'/owner',
   need(ok){if(!ok)throw Error('refused');},assertSelectedRuntime(){},parse:()=>({file:'/review',digest:'x'}),readOwned:()=>Buffer.from('x'),hash:()=> 'x',stable:()=>'',decodePublicStockJson:()=>review,exact(){},
   Date:{now:()=>900000},nativePrechargeRows:()=>rows,nativePrechargePresent:()=>present,
   MainnetCampaignBudget:{open(){return {snapshot:()=>({cumulativeReserved:{LTC:'1',WOW:'1'}}),reserveBatch(){writes++;return {status:'reconcile_only',reservations:rows.map(()=>({reportedTransactionId:null}))};},close(){}};}},
   retireStockBudget(owner){owner.close();return false;},retired(_caught,error){return error;},Buffer});
  const module=new vm.SourceTextModule(source.slice(start,end)+'\nexport {nativePrechargeMain};',{context,initializeImportMeta(meta){meta.url='file:///owner';}});await module.link(()=>{});await module.evaluate();
  if(mode==='existing'){const result=await module.namespace.nativePrechargeMain([]);assert.equal(result.status,'reconcile_only');assert.equal(result.financialAuthority,false);assert.equal(result.selectionSha256,'x');assert.equal(result.reviewSha256,'x');assert.equal(result.campaignSnapshotSha256,'x');assert.equal(result.cumulativeReserved.LTC,'1');assert.equal(writes,1);}
  else{await assert.rejects(module.namespace.nativePrechargeMain([]));assert.equal(writes,mode==='source-drift'?1:0);}
 }
});

test('actual precharge parent persists the full reviewed batch in the real temporary campaign',async()=>{
 const vm=await import('node:vm'),helpers=await import('./basicswap-public-stock-budget.mjs'),value=syntheticCase();value.owner.close();
 const source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8'),start=source.indexOf('function c8HistoryInput('),end=source.indexOf('export async function main(',start);
 const now=Math.floor(Date.now()/1000),artifact={algorithmId:'public-test'},selected={nodeSha256:'1'.repeat(64),python:'/python',pythonSha256:'2'.repeat(64),campaignDirectory:value.location,campaign:value.campaign,clientSourceCommit40:'a'.repeat(40),source:artifact,maxExposure:{LTC:'500',WOW:'5000'},budgetModuleSha256:'3'.repeat(64),comparisonModuleSha256:'4'.repeat(64)};
 const roles=['forward-requester-follower','forward-maker-leader','reverse-requester-leader','reverse-maker-follower'];
 const profile={schema:1,kind:'ordinary-native-exposure-profile',...Object.fromEntries(['nodeSha256','python','pythonSha256','campaignDirectory','campaign','clientSourceCommit40','source'].map(key=>[key,selected[key]])),notAfter:now+3600,cases:roles.map((role,index)=>({caseId:String(index+1).repeat(64),role,walletFingerprint:'5'.repeat(64),backendIdentity32:'6'.repeat(64),ltcAddressSha256:'7'.repeat(64),wowAddressSha256:'8'.repeat(64),ltcAtoms:'100',wowAtoms:'1000',ltcFeeCap:'10',wowFeeCap:'100',ltcExposure:'110',wowExposure:'1100'}))};
 const stable=v=>Array.isArray(v)?'['+v.map(stable).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
 const review={schema:1,kind:'ordinary-native-exposure-precharge',selectionSha256:digest(Buffer.from(stable(profile))),valid_until:now+1800},raw=Buffer.from(JSON.stringify(review)),reviewDigest=digest(raw);
 const context=vm.createContext({PUBLIC_ADMISSION:selected,PUBLIC_NATIVE_PRECHARGE_ADMISSION:profile,ADMISSION:null,ROOT:'/root',fs:{lstatSync:()=>({})},reference(){},identity:()=>'',
  process:{platform:'darwin',execArgv:[],env:{},argv:['node','/owner']},path,fileURLToPath:()=>'/owner',need(ok){if(!ok)throw Error('refused');},assertSelectedRuntime(){},parse:()=>({file:'/review',digest:reviewDigest}),readOwned:()=>raw,hash:digest,stable,decodePublicStockJson:()=>review,exact(){},
  Date,nativePrechargeRows:helpers.nativePrechargeRows,checkNativePrechargeCapacity:helpers.checkNativePrechargeCapacity,nativePrechargePresent:helpers.nativePrechargePresent,MainnetCampaignBudget,
  retireStockBudget(owner){owner.close();return false;},retired(_caught,error){return error;},Buffer});
 try{
  const module=new vm.SourceTextModule(source.slice(start,end)+'\nexport {nativePrechargeMain};',{context,initializeImportMeta(meta){meta.url='file:///owner';}});await module.link(()=>{});await module.evaluate();
  selected.maxExposure.LTC='3000000';await assert.rejects(module.namespace.nativePrechargeMain([]));
  const before=MainnetCampaignBudget.open(value.location,value.campaign);try{assert.deepEqual(before.snapshot(),value.snapshot);}finally{before.close();}selected.maxExposure.LTC='500';
  const first=await module.namespace.nativePrechargeMain([]);assert.equal(first.status,'reserved');assert.equal(first.selectionSha256,review.selectionSha256);assert.equal(first.reviewSha256,reviewDigest);assert.equal((await module.namespace.nativePrechargeMain([])).status,'reconcile_only');
  const owner=MainnetCampaignBudget.open(value.location,value.campaign);try{const snapshot=owner.snapshot();assert.equal(first.campaignSnapshotSha256,digest(Buffer.from(stable(snapshot))));assert.deepEqual(first.cumulativeReserved,snapshot.cumulativeReserved);assert.equal(snapshot.reservations.length,value.snapshot.reservations.length+8);assert.deepEqual(snapshot.reservations.slice(0,value.snapshot.reservations.length),value.snapshot.reservations);}finally{owner.close();}
 }finally{fs.rmSync(value.directory,{recursive:true,force:true});}
});

test('active precharge dispatch checks source and runtime before reading the review',async()=>{
 const vm=await import('node:vm'),sentinel=new Error('source refused');let touched=false;
 const context=vm.createContext({PUBLIC_NATIVE_PRECHARGE_ADMISSION:{},assertNativePrechargeEntry(){throw sentinel;},parse(){touched=true;},readOwned(){touched=true;}});
 const module=new vm.SourceTextModule(`export ${main.toString()}`,{context});await module.link(()=>{});await module.evaluate();
 await assert.rejects(module.namespace.main([]),error=>error===sentinel);assert.equal(touched,false);
});

test('private stock status binds same P8 case and remains a hint with unknown confirmations',()=>{
 const controller={schema:5,case:{pairId:'btc-xmr',case_id:'1'.repeat(64),source_commit:'d'.repeat(40),protocol:8,direction:'XmrForBtc'},action:{operation:'accept',offer_id:'2'.repeat(56),bid_id:'3'.repeat(56)}};
 const value={schema:1,phase:'bid-status',case32:controller.case.case_id,sourceCommit:controller.case.source_commit,protocol:8,pairId:'btc-xmr',direction:'XmrForBtc',offerId28:controller.action.offer_id,bidId28:controller.action.bid_id,observedAt:1000,stateUpdatedAt:999,bidState:11,privacyLockObserved:true,completed:false,confirmationDepth:null,stockAssertionOnly:true,financialAuthority:false,settlementVerified:false};
 assert.equal(verifyPrivateP8StockStatus(value,controller,1001).confirmationDepth,null);
 for(const mutate of [v=>v.pairId='ltc-wow',v=>v.sourceCommit='e'.repeat(40),v=>v.protocol=7,v=>v.bidId28='4'.repeat(56),v=>v.offerId28='5'.repeat(56),v=>v.confirmationDepth=10,v=>v.completed=true,v=>v.financialAuthority=true,v=>v.observedAt=950,v=>v.bidState=19]){const bad=structuredClone(value);mutate(bad);assert.throws(()=>verifyPrivateP8StockStatus(bad,controller,1001));}
 const done={...value,bidState:8,completed:true};assert.equal(verifyPrivateP8StockStatus(done,controller,1001).settlementVerified,false);
});
test('an unselected private stock owner refuses before files or runtime interpretation',async()=>{
 const vm=await import('node:vm');
 const refusal=new Error('session closed');
 const context=vm.createContext({
  privateP8StockSelection:()=>({'btc-xmr':null}),
  publicStockPair:pairId=>({pairId}),
  need(condition){if(!condition)throw refusal;},
  selectPrivateP8Admission(){assert.fail('closed source was interpreted');},
  readOwned(){assert.fail('review file was opened');},
 });
 const module=new vm.SourceTextModule(`export ${openPrivateP8StockOwner.toString()}`,{context});
 await module.link(()=>{});await module.evaluate();
 assert.throws(()=>module.namespace.openPrivateP8StockOwner({pairId:'btc-xmr',reviewPath:'/nonexistent',reviewSha256:'1'.repeat(64)}),
  error=>error===refusal);
});

for(const foreign of [false,true])test(`real parent retains one accepted stock owner through normal status stream, foreign=${foreign}`,async()=>{
 const value=syntheticCase(),events=[],controller={schema:5,referenceEvidence:{path:'/public/reference',sha256:'1'.repeat(64)},sources:{reviewed:'public'},case:{case_id:caseId,directory:path.join(value.directory,'private-observer'),network:'mainnet',protocol:8,source_commit:'d9313b20fc131251b50a4cf1cbcabeefbb006656',peer:'peer-a',direction:'WowForLtc',stock_side:'Maker',stock_role:'Follower',native_role:'Leader',local_messaging_address:'public-local',peer_messaging_address:'public-peer'},action:{operation:'accept',offer_id:'1'.repeat(56),bid_id:'2'.repeat(56)}};
 try{
  const model=await childModel(value,({message,frame,durableIntent,child,binding})=>{
   if(message.phase==='bound-go'){assert.equal(message.observeBid,true);frame({schema:1,phase:'pre-post',case32:caseId,reviewSha256:binding.reviewDigest,intentDigest32:durableIntent()});}
   else{assert.equal(message.phase,'go');frame({schema:1,phase:'result',operation:'accept',offerId28:'1'.repeat(56),bidId28:'2'.repeat(56)});
    const status={schema:1,phase:'bid-status',case32:caseId,sourceCommit:controller.case.source_commit,protocol:8,pairId:'ltc-wow',direction:'WowForLtc',offerId28:'1'.repeat(56),bidId28:foreign?'3'.repeat(56):'2'.repeat(56),observedAt:Math.floor(Date.now()/1000),stateUpdatedAt:null,bidState:11,privacyLockObserved:true,completed:false,confirmationDepth:null,stockAssertionOnly:true,financialAuthority:false,settlementVerified:false};
    frame(status);if(!foreign){frame({...status,bidState:8,completed:true});setImmediate(()=>child.stop());}
   }
  },controller,false,false,null,true,false,value=>events.push(value));
  if(foreign){await assert.rejects(model.task);assert.equal(events.some(e=>e.phase==='bid-status'),false);}
  else{await model.task;assert(events.some(e=>e.phase==='bid-status'&&e.completed));assert(events.every(e=>e.phase==='result'||e.confirmationDepth===null&&e.financialAuthority===false));}
  assert.equal(model.sent.filter(e=>e.phase==='go').length,1);assert.deepEqual(value.owner.snapshot(),value.snapshot);
 }finally{value.close();}
});

for(const finish of ['completed','unknown'])test(`private facade keeps native TTY and retains terminal retirement ${finish}`,async()=>{
 const vm=await import('node:vm'),{EventEmitter}=await import('node:events'),{PassThrough}=await import('node:stream');
 const text=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8'),start=text.indexOf('export function openPrivateP8StockOwner('),end=text.indexOf('export async function main(',start);
 const controller={schema:5,case:{case_id:'1'.repeat(64),source_commit:'d'.repeat(40),protocol:8,direction:'XmrForBtc',pairId:'btc-xmr'},action:{operation:'accept',offer_id:'2'.repeat(56),bid_id:'3'.repeat(56)}};
 const facts={original:'public Native facts'},review={controller:{key:'controller'},nativeFacts:{key:'facts'}},child=new EventEmitter();child.pid=123456;child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdio=[null,child.stdout,child.stderr,new PassThrough()];let options,kills=0;
 child.kill=()=>{kills++;queueMicrotask(()=>{child.stderr.write(JSON.stringify({ok:false,retirementKnown:finish!=='unknown',cleanupFailed:false,cause:'owner-canceled'}));child.emit('exit',1,null);child.emit('close',1,null);});return true;};
 const context=vm.createContext({Object,JSON,Buffer,Set,Promise,Error,AggregateError,setTimeout,clearTimeout,process:{execPath:'/node'},ROOT:'/root',os:{homedir:()=>'/home'},privateP8StockSelection:()=>({'btc-xmr':{session:true}}),selectPrivateP8Admission:(pair,caseId)=>{assert.equal(pair,'btc-xmr');assert(caseId===null||caseId===controller.case.case_id);return {owner:{},precharge:{}};},publicStockPair:(await import('./basicswap-public-stock-budget.mjs')).publicStockPair,verifyPrivateP8StockStatus,need(ok){if(!ok)throw Error('refused');},parse:()=>({file:'/review',digest:'x'}),readOwned:()=>Buffer.from(JSON.stringify(review)),hash:()=> 'x',decodePublicStockJson:bytes=>JSON.parse(bytes.toString()),reference:ref=>Buffer.from(JSON.stringify(ref.key==='controller'?controller:facts)),same:(a,b)=>JSON.stringify(a)===JSON.stringify(b),fileURLToPath:()=>'/fixed-owner',exact(row,keys){assert.deepEqual(Object.keys(row).sort(),[...keys].sort());},failures:new WeakMap(),spawn(_exe,_args,opts){options=opts;queueMicrotask(()=>{child.stdio[3].write(JSON.stringify({schema:1,phase:'result',operation:'accept',offerId28:'2'.repeat(56),bidId28:'3'.repeat(56)})+'\n');if(finish==='completed'){const value={schema:1,phase:'bid-status',case32:controller.case.case_id,sourceCommit:controller.case.source_commit,protocol:8,pairId:'btc-xmr',direction:'XmrForBtc',offerId28:'2'.repeat(56),bidId28:'3'.repeat(56),observedAt:Math.floor(Date.now()/1000),stateUpdatedAt:null,bidState:8,privacyLockObserved:true,completed:true,confirmationDepth:null,stockAssertionOnly:true,financialAuthority:false,settlementVerified:false};child.stdio[3].write(JSON.stringify(value)+'\n');child.emit('exit',0,null);child.emit('close',0,null);}});return child;}});
 const module=new vm.SourceTextModule(text.slice(start,end),{context,initializeImportMeta(meta){meta.url='file:///fixed-owner';}});await module.link(()=>{});await module.evaluate();
 const owner=module.namespace.openPrivateP8StockOwner({pairId:'btc-xmr',reviewPath:'/review',reviewSha256:'x'});await owner.accept(facts);assert.equal(options.detached,false);
 if(finish==='completed'){const hint=await owner.waitCompleted();assert.equal(hint.confirmationDepth,null);await owner.close();await owner.close();assert.equal(kills,0);}
 else{await assert.rejects(owner.close());await assert.rejects(owner.close());assert.equal(kills,1);}
});

test('private two-case source lookup admits both exact pairs without adopting caller profiles',async()=>{
 const vm=await import('node:vm'),text=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8'),start=text.indexOf('function selectPrivateP8Admission('),end=text.indexOf('export function openPrivateP8StockOwner(',start);
 const entry=(pair,caseId)=>({owner:{schema:2,kind:'ordinary-stock-owner-profile',pairId:pair},precharge:{schema:2,kind:pair==='ltc-wow'?'private-alice-p8-native-exposure-profile':'private-p8-native-exposure-profile',pairId:pair,campaignBaseline:{},cases:[{caseId}]}}),table={'ltc-wow':entry('ltc-wow','1'.repeat(64)),'btc-xmr':entry('btc-xmr','2'.repeat(64))};
 const context=vm.createContext({Object,Array,HASH:/^[0-9a-f]{64}$/,privateP8StockSelection:()=>Object.fromEntries(Object.entries(table).map(([key,terms])=>[key,terms===null?null:{terms}])),isPrivateP8Precharge:(await import('./basicswap-public-stock-budget.mjs')).isPrivateP8Precharge,publicStockPair:(await import('./basicswap-public-stock-budget.mjs')).publicStockPair,need(ok){if(!ok)throw Error('refused');},exact(row,keys){assert.deepEqual(Object.keys(row).sort(),[...keys].sort());}});
 const module=new vm.SourceTextModule(text.slice(start,end)+'export {selectPrivateP8Admission};',{context});await module.link(()=>{});await module.evaluate();const choose=module.namespace.selectPrivateP8Admission;
 assert.equal(choose('ltc-wow','1'.repeat(64)),table['ltc-wow']);assert.equal(choose('btc-xmr','2'.repeat(64)),table['btc-xmr']);assert.throws(()=>choose('btc-xmr','1'.repeat(64)));assert.throws(()=>choose('btc-wow'));table['btc-xmr'].precharge.pairId='ltc-wow';assert.throws(()=>choose('btc-xmr'));table['ltc-wow']=null;assert.throws(()=>choose('ltc-wow'));
});

test('LTC accept-only successor requires the original publication, exact wire and new browser client',()=>{
 const bytes=value=>Buffer.from(publicStockCanonical(value)),offer='1'.repeat(56),review='2'.repeat(64);
 const controller={schema:5,case:{case_id:caseId,pairId:'ltc-wow',stock_side:'Maker',stock_role:'Follower',
  network:'mainnet',protocol:8,source_commit:'d9313b20fc131251b50a4cf1cbcabeefbb006656',peer:'peer-a',
  native_role:'Leader',direction:'WowForLtc',ltc_atoms:'110000',wow_atoms:'11000000000',
  ltc_fee_rate:'1000',wow_fee_rate:'250000000',local_messaging_address:'fixture-owner',peer_messaging_address:'fixture-discovery',
  offer_ttl_secs:14400,lock_secs:21600},sources:{},referenceEvidence:{},action:{operation:'accept',offer_id:offer,bid_id:'3'.repeat(56)}};
 const body={coin_from:9,coin_to:3,swap_type:'adaptor_sig',amt_from:'0.11000000000',amt_to:'0.00110000',amt_bid_min:'0.11000000000',
  addr_from:'fixture-owner',addr_to:'fixture-discovery',automation_strat_id:-1,offer_mode:'one_time',lockseconds:21600,
  valid_for_seconds:3600,fee_rate_from:'0.00250000000',fee_rate_to:'0.00001000'};
 const binding=digest(bytes(publicStockCaseBinding(controller))),client='e'.repeat(40),wire='f'.repeat(64);
 const intent=bytes({schema:1,case_sha256:binding,operation:'publish',path:'/json/offers/new',body,body_sha256:digest(bytes(body)),
  review_sha256:review,state:'submission_may_occur'});
 const receipt=bytes({schema:1,case_sha256:binding,operation:'publish',offer_id:offer,state:'unverified_stock_acknowledgement'});
 const selected={case32:caseId,caseBindingSha256:binding,clientSourceCommit40:client,publishReviewSha256:review,
  publishIntentSha256:digest(intent),publishReceiptSha256:digest(receipt),offerId28:offer,offerWireDigest32:wire};
 const facts={clientSourceCommit40:client,offer:{offerId28:offer,digest32:wire}};
 verifyPrivateP8AcceptSuccessor(selected,controller,facts,intent,receipt);
 assert.throws(()=>verifyPrivateP8AcceptSuccessor(selected,{...controller,case:{...controller.case,lock_secs:22000}},facts,intent,receipt));
 assert.throws(()=>verifyPrivateP8AcceptSuccessor(selected,controller,{...facts,clientSourceCommit40:'7'.repeat(40)},intent,receipt));
 assert.throws(()=>verifyPrivateP8AcceptSuccessor(selected,controller,{...facts,offer:{...facts.offer,digest32:'4'.repeat(64)}},intent,receipt));
 const otherReceipt=bytes({...JSON.parse(receipt),offer_id:'4'.repeat(56)});
 assert.throws(()=>verifyPrivateP8AcceptSuccessor({...selected,publishReceiptSha256:digest(otherReceipt)},controller,facts,intent,otherReceipt));
 assert.throws(()=>verifyPrivateP8AcceptSuccessor({...selected,publishReviewSha256:'5'.repeat(64)},controller,facts,intent,receipt));
});

test('an accept-only stock entry refuses both old owner effect switches',async()=>{
 const {SourceTextModule,createContext}=await import('node:vm');
 const entry={acceptSuccessor:{},session:true,publish:null,precharge:null};
 let accepts=0;
 const module=new SourceTextModule(`export ${main.toString()}`,{context:createContext({
  privateP8StockSelection:()=>({'ltc-wow':entry}),selectPrivateP8Admission:()=>({}),parse:()=>({digest:caseId}),
  need(ok,cause){if(!ok)throw Error(cause);},nativePrechargeMain(){assert.fail('recharged');},
  ordinaryMain(_args,session){assert.equal(session,true);accepts++;}
 })});
 await module.link(()=>assert.fail('runtime import'));await module.evaluate();
 const run=mode=>module.namespace.main([mode,'--pair','ltc-wow','--review','/missing','--expect-review',caseId]);
 for(const mode of ['--private-p8-publish','--private-p8-precharge'])
  await assert.rejects(run(mode),/private-p8-reviewed-stock-operation/);
 await run('--private-p8-session');assert.equal(accepts,1);
});

test('actual BTC owner publication path reserves one batch before the existing one-shot child',async()=>{
 const vm=await import('node:vm');
 const source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('function reserveBtcAccountingPublication('),source.indexOf('function assertNativePrechargeEntry('));
 const selected={schema:2,pairId:'btc-xmr',campaignDirectory:'/book',campaign:{}};
 const profile={};
 const fixtureHome='/fixture';
 const referenceRow={path:path.join(fixtureHome,'Build','smirk-stock-reference-evidence',caseId+'.json'),sha256:'r'};
 const controller={schema:5,case:{case_id:caseId,pairId:'btc-xmr',directory:'/case'},action:{operation:'publish'},referenceEvidence:referenceRow,
  sources:Object.fromEntries(['observer','helper','stock_plan'].flatMap(name=>[[name+'_path','/'+name],[name+'_sha256','x']]))};
 const inputReview={schema:3,kind:'ordinary-stock-operation',controller:{path:'/controller'},nativeFacts:null,valid_until:1000};
 const proof={case32:caseId},nativeRows=[{intent:'native BTC'},{intent:'native XMR'}],stockRows=[{intent:'stock BTC'},{intent:'stock XMR'}];
 for(const scenario of ['valid','history-refused','old-attempt','journal-present','reference-changed','book-already-charged','expired']){
  const seen=[];let snapshot={reservations:nativeRows},referenceChecks=0,closed=0;
  const owner={snapshot:()=>snapshot,reserveBatch(rows){
   assert.deepEqual(rows,stockRows);seen.push('atomic stock batch');snapshot={reservations:[...nativeRows,...stockRows]};return {status:'reserved'};
  }};
  const context=vm.createContext({
   LTC_MINIMUM_PUBLICATION:{case32:'0'.repeat(64)},ADMISSION:null,PUBLIC_ADMISSION:null,PUBLIC_NATIVE_PRECHARGE_ADMISSION:null,PUBLIC_COMPLETED_HISTORY_ADMISSION:null,ROOT:'/root',CHILD:'/child',HASH:/^[a-f0-9]{64}$/,
   path,os:{homedir:()=>fixtureHome},process:{platform:'darwin',execArgv:[],env:{},argv:['node','/owner']},fileURLToPath:()=>'/owner',
   exact(){},need(ok,cause){if(!ok)throw Error(cause);},identity:node=>node.id,fs:{lstatSync(){return {id:'kept'};}},
   Date:{now:()=>scenario==='expired'?1000000:999000},assertSelectedRuntime(){},stockReferenceSources:()=>[],
   parse:()=>({file:'/review',digest:'x'}),readOwned:()=>Buffer.from('review'),hash:()=> 'x',decodePublicStockJson:bytes=>Buffer.isBuffer(bytes)&&bytes.toString()==='review'?inputReview:bytes,
   reference(ref){if(ref.path==='/controller')return controller;if(ref.path==='/old-book'&&++referenceChecks===2&&scenario==='reference-changed')throw Error('reference drift');return Buffer.from('ref');},
   btcAccountingInputs(selection,case32,now,refs){
    assert.equal(case32,caseId);assert.equal(selection.btcAccountingSuccessor.case32,caseId);seen.push('retained history');
    if(scenario==='history-refused')throw Error('retained history refused');
    refs.push({value:{path:'/old-book'},privateFile:true,identity:'kept'});return {proof,failed:Buffer.from('old')};
   },
   validatePublicStockPlan(_owner,_review,_controller,_facts,_now,_home,_observation,failed){assert(Buffer.isBuffer(failed));return {operation:'publish'};},
   validatePrivateP8StockOperation(){seen.push('original plan verified');},selectPublicStockCompletedHistory:()=>null,
   MainnetCampaignBudget:{open(){seen.push('open third book');return owner;}},
   verifyNativePrecharge(){seen.push('verify native rows');},
   inspectPreIntentAttempt(){return {refs:[],index:scenario==='old-attempt'?1:0,resume:scenario==='old-attempt'?'old':null};},
   preIntentJournal:()=>scenario==='journal-present'?{}:null,
   inspectBtcSuccessorBook(actual,budget,expectedController){
    assert.equal(actual,proof);
    if(expectedController){
     assert.equal(expectedController,controller);
     if(scenario==='book-already-charged')throw Error('stock rows already charged');
     assert.deepEqual(budget.reservations,nativeRows);
     return {state:'native-precharged',stockRows};
    }
    assert.deepEqual(budget.reservations,[...nativeRows,...stockRows]);return {state:'stock-reserved'};
   },
   reservePublicStockExposure(){assert.fail('legacy reservation path');},
   beginPreIntentAttempt(_attempt,_controller,exposure){assert.equal(exposure.snapshot,snapshot);seen.push('durable intent');},
   runOwnedStockChild(_selection,_review,_case,binding){
    assert(binding.btcAccounting&&binding.refs.some(row=>row.value.path==='/old-book'));seen.push('owning child');return {ok:true};
   },
   retireStockBudget(){closed++;return false;},retired(_caught,error){return error;},
  });
  const module=new vm.SourceTextModule(code+'\nexport {ordinaryMain};',{context,initializeImportMeta(meta){meta.url='file:///owner';}});
  await module.link(()=>assert.fail('runtime import'));await module.evaluate();
  const reserve=()=>module.namespace.ordinaryMain([],false,{owner:selected,precharge:profile,btcAccountingSuccessor:{case32:caseId}});
  if(scenario==='valid'){
   assert.deepEqual({...await reserve()},{ok:true});
   assert.deepEqual(seen,['retained history','original plan verified','open third book','verify native rows','atomic stock batch','durable intent','owning child']);
  }else{
   await assert.rejects(reserve());
   assert(!seen.includes('atomic stock batch')&&!seen.includes('owning child'));
  }
  assert.equal(closed,scenario==='history-refused'?0:1);
 }
});

test('actual BTC precharge checks retained inputs and exact book rows before any native batch',async()=>{
 const vm=await import('node:vm'),source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('function c8HistoryInput('),source.indexOf('export async function main('));
 const profile={campaignDirectory:'/book',campaign:{},notAfter:1000,cases:[{caseId}]},selected={pairId:'btc-xmr',campaignDirectory:'/book',campaign:{}};
 const nativeRows=[{intentId:'BTC'},{intentId:'XMR'}];
 for(const scenario of ['valid','history-refused','foreign-book-rows','reference-changed']){
  const seen=[];const retainedProof={case32:caseId};
  let snapshot={reservations:[],cumulativeReserved:{BTC:'0',XMR:'0'}};
  const context=vm.createContext({
   ADMISSION:null,ROOT:'/root',Buffer,path,Date:{now:()=>900000},process:{platform:'darwin',execArgv:[],env:{},argv:['node','/owner']},
   fileURLToPath:()=>'/owner',need(ok,cause){if(!ok)throw Error(cause);},assertSelectedRuntime(){},
   parse:()=>({file:'/review',digest:'x'}),readOwned:()=>Buffer.from('review'),hash:()=> 'x',exact(){},stable:()=> '',
   decodePublicStockJson:()=>({schema:1,kind:'ordinary-native-exposure-precharge',selectionSha256:'x',valid_until:990}),
   nativePrechargeRows:()=>nativeRows,nativePrechargePresent:()=>snapshot.reservations.length===nativeRows.length,
   checkNativePrechargeCapacity(){seen.push('capacity');},
   btcAccountingInputs(_selection,case32,_now,refs){
    assert.equal(case32,caseId);seen.push('retained history');
    if(scenario==='history-refused')throw Error('retained history refused');
    refs.push({value:{path:'/old-book'},identity:'same'});return {proof:retainedProof};
   },
   fs:{lstatSync(){return {}; }},identity:()=> 'same',reference(ref){
    if(ref.path==='/old-book'&&scenario==='reference-changed')throw Error('reference drift');
   },
   inspectBtcSuccessorBook(proof,current){
    assert.equal(proof,retainedProof);assert.equal(current,snapshot);seen.push('book verified');
    if(scenario==='foreign-book-rows')throw Error('third book has foreign rows');
   },
   MainnetCampaignBudget:{open(){seen.push('open third book');return {snapshot:()=>snapshot,reserveBatch(rows){
    assert.deepEqual(rows,nativeRows);seen.push('atomic native batch');
    snapshot={reservations:rows.map(intent=>({intent,reportedTransactionId:null})),cumulativeReserved:{BTC:'1',XMR:'1'}};
    return {status:'reserved',reservations:snapshot.reservations};
   }};}},
   retireStockBudget(){return false;},retired(_caught,error){return error;},
  });
  const module=new vm.SourceTextModule(code+'\nexport {nativePrechargeMain};',{context,initializeImportMeta(meta){meta.url='file:///owner';}});
  await module.link(()=>assert.fail('runtime import'));await module.evaluate();
  const charge=()=>module.namespace.nativePrechargeMain([],{owner:selected,precharge:profile,btcAccountingSuccessor:{case32:caseId}});
  if(scenario==='valid'){
   const result=await charge();assert.equal(result.status,'reserved');assert.equal(result.sendPermission,false);
   assert.deepEqual(seen,['retained history','open third book','book verified','capacity','atomic native batch','book verified']);
  }else{
   await assert.rejects(charge());
   assert(!seen.includes('atomic native batch'));
  }
 }
});

test('BTC successor cannot use a missing selector or the old stock case to bypass two predecessors',async()=>{
 const vm=await import('node:vm'),source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('function privateP8StockSelection('),source.indexOf('function stockInventorySelection('));
 const legacy='be7ead09492658fa47955cc8d5b8cf063e170645a6d2bbb2b142873eb9ee046f';
 const prospective='f'.repeat(64),hashGate=code.match(/hash\(bytes\)==='([a-f0-9]{64})'/)[1];
 let selected,typed;
 const context=vm.createContext({ROOT:'/root',path,HASH:/^[a-f0-9]{64}$/,BTC_RETAINED_PUBLICATION_CASE:legacy,
  get BTC_ACCOUNTING_SUCCESSOR_CASE(){return typed;},readOwned:()=>Buffer.alloc(0),hash:()=>hashGate,
  decodePublicStockJson:()=>({schema:1,pairs:{'btc-xmr':selected,'ltc-wow':null}}),
  exact(row,keys){assert.deepEqual(Object.keys(row).sort(),Array.from(keys).sort());},
  need(value,cause){if(!value)throw Error(cause);},
 });
 const module=new vm.SourceTextModule(code+'\nexport {privateP8StockSelection};',{context});
 await module.link(()=>assert.fail('runtime import'));await module.evaluate();
 const check=module.namespace.privateP8StockSelection;
 const build=(case32,extra={})=>({terms:{precharge:{cases:[{caseId:case32}]}},publish:prospective,precharge:prospective,session:false,...extra});
 typed=null;selected=build(legacy);assert.equal(check()['btc-xmr'],selected);
 selected=build(prospective);assert.throws(check,/private-p8-btc-accounting-successor-closed/);
 selected=build(prospective,{btcAccountingSuccessor:{case32:prospective}});
 assert.throws(check,/private-p8-btc-accounting-successor-closed/);
 typed=prospective;assert.equal(check()['btc-xmr'],selected);
 selected=build(prospective,{session:true,btcAccountingSuccessor:{case32:prospective}});
 assert.throws(check,/private-p8-btc-accounting-successor-closed/);
 selected=build(legacy,{btcAccountingSuccessor:{case32:prospective}});
 assert.throws(check,/private-p8-btc-accounting-successor-closed/);
});

test('stock-reserved publication recovery preserves the snapshot and never reserves again',async()=>{
 const vm=await import('node:vm');
 const source=fs.readFileSync(new URL('./basicswap-native-mainnet-leader.mjs',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('function reserveBtcAccountingPublication('),source.indexOf('function ac2HistoryInput('));
 const retirement='a'.repeat(64),snapshot=Object.freeze({reserved:true}),stockRows=Object.freeze([]);
 const controller={case:{case_id:'b'.repeat(64)}},accounting={proof:{}},review={valid_until:Math.floor(Date.now()/1000)+60};
 const exactAttempt={index:1,resume:retirement},selection={'000.retired.json':retirement};
 let journal=null;
 const context=vm.createContext({
  preIntentJournal:()=>journal,
  inspectBtcSuccessorBook(proof,actual,input,operation){
   assert.equal(proof,accounting.proof);assert.equal(actual,snapshot);
   if(input){assert.equal(input,controller);assert.equal(operation,'publish-recovery');}
   return {stockRows,state:'stock-reserved'};
  },
  need(value,cause){if(!value)throw Error(cause);},
 });
 const m=new vm.SourceTextModule(code+'\nexport {reserveBtcAccountingPublication};',{context});
 await m.link(()=>assert.fail('runtime import'));await m.evaluate();
 const reserve=m.namespace.reserveBtcAccountingPublication;
 const owner={snapshot:()=>snapshot,reserveBatch:()=>assert.fail('recovery must retain the original charge')};
 const invoke=attempt=>reserve(owner,accounting,controller,attempt,review,[],selection);
 assert.equal(invoke(exactAttempt).snapshot,snapshot);
 assert.throws(()=>invoke({...exactAttempt,index:2}),/already-attempted/);
 assert.throws(()=>invoke({...exactAttempt,resume:'c'.repeat(64)}),/already-attempted/);
 journal={node:'different'};
 assert.throws(()=>invoke(exactAttempt),/already-attempted/);
});

test('a fourth stock acceptance needs the original publication and its unchanged accounting',()=>{
 const case32='9356bbb2956ec6903f0cd52866dbe826de0e1d7787a953d5025045b3b2816aa4',client='a'.repeat(40);
 const digest=v=>createHash('sha256').update(publicStockCanonical(v)).digest('hex');
 const owner={pairId:'btc-xmr',clientSourceCommit40:client,childSha256:digest('published-child')};
 const precharge={pairId:'btc-xmr',clientSourceCommit40:client,cases:[{caseId:case32}],notAfter:2000};
 const accounting={case32,received:{terminal:{sha256:'83d114992ae5c7e5cfd012ba9f66e5a56748421b368fb19fd20c6da86529c301'}}};
 const row={schema:1,kind:'btc-xmr-fourth-published-accept',case32,clientSourceCommit40:client,
  caseBindingSha256:digest('case'),publishReviewSha256:digest('review'),publishIntentSha256:digest('intent'),
  publishReceiptSha256:digest('receipt'),offerWireDigest32:digest('wire'),offerExpiresAt:1900,offerId28:'a'.repeat(56)};
 const publication={rowSha256:digest(row),publicationChildSha256:owner.childSha256,
  publicationInputsSha256:digest({owner,precharge,accounting})};
 const entry={session:true,publish:null,precharge:null,acceptSuccessor:row,btcAccountingSuccessor:accounting,
  terms:{owner:{...owner,childSha256:digest('accept-child')},precharge}};
 assert.throws(()=>validatePrivateP8AcceptSuccessor('btc-xmr',entry));
 assert.equal(compareFourthBtcPublishedAccept('btc-xmr',entry,publication),row);
 for(const changed of [{session:false},{publish:digest('republish')},{precharge:digest('reserve')},
   {acceptSuccessor:{...row,offerId28:'b'.repeat(56)}},{acceptSuccessor:{...row,publishReceiptSha256:digest('other')}},
   {btcAccountingSuccessor:{...accounting,received:{terminal:{sha256:digest('wrong predecessor')}}}},
   {terms:{owner:entry.terms.owner,precharge:{...precharge,notAfter:3000}}}]){
  assert.throws(()=>compareFourthBtcPublishedAccept('btc-xmr',{...entry,...changed},publication));
 }
 assert.throws(()=>compareFourthBtcPublishedAccept('ltc-wow',entry,publication));
});
