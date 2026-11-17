import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFinancialReview,selectedFinancialReview,reviewedFundingOperations,FINANCIAL_PURPOSE,
 ORIGINAL_CAMPAIGN,FUNDING_BACKEND,fundingDigest,FinancialOwnerRefusal,financialFundingOwnerAdmissions,financialOwnerFailureCause } from '../controlled-browser-stock-funding-financial.mjs';
const home='/Users/jw',now=100000,sha='a'.repeat(64);
const copy=value=>JSON.parse(JSON.stringify(value));
test('each source-admitted financial review is selectable and immutable',()=>{
 if(financialFundingOwnerAdmissions===null){assert.throws(()=>selectedFinancialReview(sha));return;}
 assert.ok(Array.isArray(financialFundingOwnerAdmissions)&&Object.isFrozen(financialFundingOwnerAdmissions));
 for(const row of financialFundingOwnerAdmissions){assert.ok(Object.isFrozen(row));assert.equal(selectedFinancialReview(row.reviewSha256),row);}
});
function fixture(){
 const review={schema:1,kind:'controlled-stock-funding-financial-review',purpose:FINANCIAL_PURPOSE,wallet:'alice',financialAuthority:false,
 reviewedAt:now-1000,validUntil:now+60000,maxRunMs:1000,out:home+'/Build/run/funding',codeSha256:sha,runtime:{schema:1},
 publicReviewPath:home+'/Build/run/policy.json',publicReviewSha256:sha,inputAssessmentPath:home+'/Build/run/assessment.json',inputAssessmentSha256:sha,
 backendReceiptPath:home+'/Build/run/backend.json',backendReceiptSha256:sha,receiveTargetsPath:home+'/Build/run/targets.json',receiveTargetsSha256:sha,
 budgetDirectory:home+'/Library/Application Support/Smirk-controlled-funding/campaign-20261018',
 outboxDirectory:home+'/Library/Application Support/Smirk-controlled-funding/outboxes/exact-operation',
 memoryProducerPath:home+'/Build/run/memory-producer.mjs',memoryProducerSha256:sha,memoryProducerManifestSha256:sha,walletDirectory:home+'/Build/run/wallet',
 remoteSourceDirectory:'/home/jw/src/reviewed-source',remoteReviewPath:'/home/jw/Build/run/review.json',remoteReviewSha256:sha};
 const operation={asset:'ltc',sourceAddress:'sourceLTC',destination:'targetLTC',amountAtomic:'110000',maxSourceFeeAtomic:'2000',
 review:{caseId:'reviewed-case',reviewId:sha,operationId:'campaign:ltc-1',walletFingerprint:sha,backendUrl:FUNDING_BACKEND,validUntil:now+30000}};
 const policy={schema:1,campaign:copy(ORIGINAL_CAMPAIGN),walletFingerprint:sha,backendUrl:FUNDING_BACKEND,saltHex:'b'.repeat(64),operations:[operation]};
 const publicReview={policy,inputAssessment:{sha256:sha},backendAdmission:{receiptSha256:sha},reviewedAt:now-1000,validUntil:now+40000,maxRunMs:1000,ltcFeeRateSatPerVb:1};
 const assessment={walletFingerprint:sha,authenticatedPublicKeysSha256:sha,ltc:{sourceAddress:'sourceLTC'},wow:{sourceAddress:'sourceWOW'}};
 const targets={schema:1,kind:'ordinary-stock-inventory-observation',peer:'peer-b',reviewSha256:sha,case32:sha,enginePid:12345,
 custodyVerified:false,settlementConfirmation:'unknown',financialAuthority:false,observedAt:Math.floor((now-500)/1000),receiveTargets:{LTC:{coin:'LTC',network:'mainnet',address:'targetLTC',addressSha256:fundingDigest('targetLTC')}},wallets:{LTC:{expected_seed:true}}};
 return{review,publicReview,assessment,targets};
}
test('financial owner is source-closed before public files, credentials or network',()=>{
 assert.throws(()=>selectedFinancialReview(sha,null),error=>error instanceof FinancialOwnerRefusal&&error.cause==='funding_source_closed');
 const row=Object.freeze({schema:1,reviewSha256:sha,codeSha256:sha,activationEvidenceSha256:sha});
 assert.equal(selectedFinancialReview(sha,Object.freeze([row])),row);
 assert.throws(()=>selectedFinancialReview('b'.repeat(64),Object.freeze([row])));
 assert.throws(()=>selectedFinancialReview(sha,Object.freeze([row,row])));
 assert.throws(()=>selectedFinancialReview(sha,[row]));
});
test('review binds exact local durable campaign and bounded public remote paths',()=>{
 const {review}=fixture();assert.equal(validateFinancialReview(review,sha,null,now,home),review);
 for(const [key,value] of [['wallet','bob'],['financialAuthority',true],['validUntil',now],['reviewedAt',now+1],['maxRunMs',300001],
 ['budgetDirectory',home+'/Library/Application Support/Smirk-controlled-funding/fresh-budget'],['outboxDirectory',review.budgetDirectory],
 ['remoteSourceDirectory','/home/jw/src/../foreign'],['remoteReviewPath','/home/jw/Build/../foreign'],['memoryProducerPath','/tmp/code.mjs'],['extra',true]]){
  assert.throws(()=>validateFinancialReview({...review,[key]:value},sha,null,now,home),undefined,key);
 }
});
test('policy targets the original campaign, authenticated source and observed stock destination',()=>{
 const f=fixture(),policyHash=()=>sha;
 const selected=reviewedFundingOperations(f.publicReview,f.review,f.assessment,f.targets,policyHash,now);
 assert.deepEqual(selected.operationIds,['campaign:ltc-1']);assert.equal(selected.policyHash,sha);
 const changes=[
  x=>{x.publicReview.policy.campaign.caps.LTC='99999999';},
  x=>{x.publicReview.policy.operations[0].sourceAddress='foreign';},
  x=>{x.publicReview.policy.operations[0].destination='foreign';},
  x=>{x.targets.wallets.LTC.expected_seed=false;},
  x=>{x.targets.kind='unowned-json';},x=>{x.targets.peer='foreign-peer';},x=>{x.targets.observedAt=now;},
  x=>{x.targets.receiveTargets.LTC.addressSha256='b'.repeat(64);},
  x=>{x.assessment.authenticatedPublicKeysSha256=null;},
  x=>{x.publicReview.inputAssessment.sha256='b'.repeat(64);},
  x=>{x.publicReview.backendAdmission.receiptSha256='b'.repeat(64);},
  x=>{x.publicReview.policy.operations.push(copy(x.publicReview.policy.operations[0]));},
  x=>{x.publicReview.policy.operations[0].review.validUntil=now;},
 ];
 for(const change of changes){const altered=copy(f);change(altered);assert.throws(()=>reviewedFundingOperations(altered.publicReview,altered.review,altered.assessment,altered.targets,policyHash,now));}
 let invoked=false;assert.throws(()=>reviewedFundingOperations(f.publicReview,f.review,f.assessment,f.targets,()=>{invoked=true;throw new Error('owning policy validator refusal');},now));assert.equal(invoked,true);
});

test('owner-attested pair binds native LTC and stock WOW without claiming inventory custody',()=>{
 const f=fixture(),first=f.publicReview.policy.operations[0],second=copy(first);
 second.asset='wow';second.sourceAddress='sourceWOW';second.destination='stockWOW';second.review.operationId='campaign:wow-1';
 f.publicReview.policy.operations=[first,second];
 const receipt={schema:1,kind:'owner-attested-smirk-stock-recipients',observedAt:Math.floor((now-500)/1000),sourceReceiptSha256:sha,
  financialAuthority:false,custodyVerified:false,settlementConfirmation:'unknown',recipients:{LTC:{side:'smirk',address:'targetLTC',addressSha256:fundingDigest('targetLTC')},
  WOW:{side:'stock',address:'stockWOW',addressSha256:fundingDigest('stockWOW')}}};
 assert.equal(reviewedFundingOperations(f.publicReview,f.review,f.assessment,receipt,()=>sha,now).operationIds.length,2);
 for(const change of [x=>{x.recipients.LTC.side='stock';},x=>{x.recipients.WOW.side='smirk';},
  x=>{x.recipients.LTC.address='changed';},x=>{x.sourceReceiptSha256='';},x=>{x.financialAuthority=true;},x=>{x.custodyVerified=true;},
  x=>{x.settlementConfirmation='confirmed';},
  x=>{x.observedAt=Math.floor(now/1000)+1;},x=>{x.extra=true;},x=>{x.recipients.WOW.extra=true;}]){
  const changed=copy(receipt);change(changed);assert.throws(()=>reviewedFundingOperations(f.publicReview,f.review,f.assessment,changed,()=>sha,now));
 }
 const duplicate=copy(f.publicReview);duplicate.policy.operations[1].asset='ltc';duplicate.policy.operations[1].sourceAddress='sourceLTC';duplicate.policy.operations[1].destination='targetLTC';
 assert.throws(()=>reviewedFundingOperations(duplicate,f.review,f.assessment,receipt,()=>sha,now));
 const missing=copy(f.publicReview);missing.policy.operations.pop();assert.throws(()=>reviewedFundingOperations(missing,f.review,f.assessment,receipt,()=>sha,now));
});
test('inverse owner-attested pair binds stock LTC and Smirk WOW only',()=>{
 const f=fixture(),first=f.publicReview.policy.operations[0],second=copy(first);first.destination='stockLTC';second.asset='wow';second.sourceAddress='sourceWOW';second.destination='smirkWOW';second.review.operationId='campaign:wow-2';f.publicReview.policy.operations=[first,second];
 const receipt={schema:2,kind:'owner-attested-smirk-stock-recipients-inverse',observedAt:Math.floor((now-500)/1000),sourceReceiptSha256:sha,financialAuthority:false,custodyVerified:false,settlementConfirmation:'unknown',recipients:{LTC:{side:'stock',address:'stockLTC',addressSha256:fundingDigest('stockLTC')},WOW:{side:'smirk',address:'smirkWOW',addressSha256:fundingDigest('smirkWOW')}}};
 assert.equal(reviewedFundingOperations(f.publicReview,f.review,f.assessment,receipt,()=>sha,now).operationIds.length,2);
 for(const mutate of [x=>x.schema=1,x=>x.kind='owner-attested-smirk-stock-recipients',x=>x.recipients.LTC.side='smirk',x=>x.recipients.WOW.side='stock',x=>x.recipients.LTC.address='other',x=>x.custodyVerified=true,x=>x.settlementConfirmation='confirmed',x=>x.extra=true]){const changed=copy(receipt);mutate(changed);assert.throws(()=>reviewedFundingOperations(f.publicReview,f.review,f.assessment,changed,()=>sha,now));}
 const duplicate=copy(f.publicReview);duplicate.policy.operations[1].asset='ltc';duplicate.policy.operations[1].sourceAddress='sourceLTC';duplicate.policy.operations[1].destination='stockLTC';assert.throws(()=>reviewedFundingOperations(duplicate,f.review,f.assessment,receipt,()=>sha,now));
 const excessive=copy(f.publicReview);excessive.policy.operations.push(copy(excessive.policy.operations[0]));assert.throws(()=>reviewedFundingOperations(excessive,f.review,f.assessment,receipt,()=>sha,now));
});

test('fixed dispatcher joins durable outcomes after revocation and refuses new admission',async()=>{
 const {fixedRemoteDispatcher}=await import('../controlled-browser-stock-funding-financial.mjs');
 const events=[];let release;const gate=new Promise(resolve=>{release=resolve;});
 const outbox={inspect:()=>({policySha256:sha}),async admit(value){events.push('admit');await gate;return{admissionId:'one'};},
 async prepare(value){events.push('prepare');return{status:'durable'};},async recordOutcome(value,outcome){events.push(outcome);return{status:'durable'};}};
 const decode=raw=>{const value=JSON.parse(raw);assert.ok(['admit','prepare','outcome'].includes(value.operation));return value;};
 const bridge=fixedRemoteDispatcher(outbox,sha,['campaign:ltc-1'],()=>events.push('current'),decode);
 const request=operation=>JSON.stringify({operation,payload:{review:{operationId:'campaign:ltc-1'}},outcome:'unknown'});
 const first=bridge.dispatch(request('admit'));
 assert.equal((await bridge.dispatch(request('prepare'))).ok,false);
 bridge.revoke();release();assert.equal((await first).ok,false);
 assert.equal((await bridge.dispatch(request('admit'))).ok,false);
 assert.equal((await bridge.dispatch(request('outcome'))).ok,true);
 assert.ok(events.includes('unknown'));bridge.retired();assert.equal((await bridge.dispatch(request('outcome'))).ok,false);
 assert.equal(events.filter(value=>value==='admit').length,1);
});
test('actual dispatcher routes an exact fee plan only to its authorizer and refuses unknown operations',async()=>{
 const {fixedRemoteDispatcher}=await import('../controlled-browser-stock-funding-financial.mjs');
 const calls=[],ack={status:'authorized',admissionId:'synthetic-admission',operationId:'campaign:ltc-1',planSha256:sha};
 const outbox={inspect:()=>({policySha256:sha}),async admit(payload){calls.push({method:'admit',payload});return ack;},
 async authorizeFeePlan(payload,plan){calls.push({method:'fee-plan',payload,plan});return ack;},
 async prepare(payload){calls.push({method:'prepare',payload});return ack;},
 async recordOutcome(payload,outcome){calls.push({method:'outcome',payload,outcome});return ack;}};
 const bridge=fixedRemoteDispatcher(outbox,sha,['campaign:ltc-1'],()=>{},JSON.parse);
 const payload={review:{operationId:'campaign:ltc-1'}},plan={asset:'ltc',sourceAddress:'source',destination:'destination',amountAtomic:'1000',maxFeeAtomic:'100',inputIds:['1'.repeat(64)+':0'],sweep:false};
 for(const operation of ['admit','fee-plan','prepare','outcome']){
  const request={operation,payload,...operation==='fee-plan'?{plan}:{},...operation==='outcome'?{outcome:'unknown'}:{}};
  const before=calls.length,reply=await bridge.dispatch(JSON.stringify(request));assert.equal(reply.ok,true);assert.equal(reply.value,ack);
  assert.deepEqual(calls.slice(before),[{method:operation,payload,...operation==='fee-plan'?{plan}:{},...operation==='outcome'?{outcome:'unknown'}:{}}]);
 }
 for(const operation of ['other','',null,undefined]){const before=calls.length;assert.equal((await bridge.dispatch(JSON.stringify({operation,payload}))).ok,false);assert.equal(calls.length,before);}
 bridge.revoke();const before=calls.length;assert.equal((await bridge.dispatch(JSON.stringify({operation:'fee-plan',payload,plan}))).ok,false);assert.equal(calls.length,before);
 assert.equal((await bridge.dispatch(JSON.stringify({operation:'outcome',payload,outcome:'unknown'}))).ok,true);
 bridge.retired();assert.equal((await bridge.dispatch(JSON.stringify({operation:'outcome',payload,outcome:'unknown'}))).ok,false);
});
test('pending fee authorization is single flight and a late acknowledgment cannot outlive revocation',async()=>{
 const {fixedRemoteDispatcher}=await import('../controlled-browser-stock-funding-financial.mjs');let release,authorizations=0,outcomes=0;
 const gate=new Promise(resolve=>{release=resolve;}),outbox={inspect:()=>({policySha256:sha}),async authorizeFeePlan(){authorizations++;await gate;return {status:'authorized'};},async recordOutcome(){outcomes++;return {status:'durable'};}};
 const bridge=fixedRemoteDispatcher(outbox,sha,['campaign:ltc-1'],()=>{},JSON.parse),raw=JSON.stringify({operation:'fee-plan',payload:{review:{operationId:'campaign:ltc-1'}},plan:{}});
 const first=bridge.dispatch(raw);assert.equal((await bridge.dispatch(raw)).ok,false);bridge.revoke();release();assert.equal((await first).ok,false);
 assert.equal(authorizations,1);assert.equal(outcomes,0);
});
test('reported submission must agree with authoritative retained Outbox outcome and complete browser retirement',async()=>{
 const {assertOutboxReports,assertFundingReports,knownRemoteRetirement}=await import('../controlled-browser-stock-funding-financial.mjs');
 const reports=[{operationId:'campaign:ltc-1',status:'submitted_unconfirmed',txid:'f'.repeat(64)}];
 const summary={policySha256:sha,settlementVerified:false,operations:[{operationId:'campaign:ltc-1',phase:'prepared',reportedOutcome:'submitted',txid:'f'.repeat(64)}]};
 assertOutboxReports(summary,sha,reports,['campaign:ltc-1']);
 for(const change of [x=>{x.operations[0].reportedOutcome='unknown';},x=>{x.operations[0].txid='e'.repeat(64);},x=>{x.operations=[];}]){
  const value=copy(summary);change(value);assert.throws(()=>assertOutboxReports(value,sha,reports,['campaign:ltc-1']));
 }
 assert.throws(()=>assertFundingReports([],['campaign:ltc-1'],true));
 const retirement={schema:1,kind:'retained-funding-browser-retirement',processGroup:4321,directChildTerminal:true,groupAbsent:true,cdpDisconnected:true,
 callbackTerminal:true,originalProfileRetained:true,normalExit:true,terminal:true,retirementErrors:0,signals:[]};
 assert.equal(knownRemoteRetirement({retirement}),true);
 for(const key of ['directChildTerminal','groupAbsent','cdpDisconnected','callbackTerminal','originalProfileRetained','normalExit','terminal'])
  assert.equal(knownRemoteRetirement({retirement:{...retirement,[key]:false}}),false,key);
 assert.equal(knownRemoteRetirement({retirement:{...retirement,signals:['SIGTERM']}}),false);
 for(const processGroup of [undefined,null,1,-1,'4321'])assert.equal(knownRemoteRetirement({retirement:{...retirement,processGroup}}),false);
});

test('actual financial CLI refuses an unselected review before reading an arbitrary file',async()=>{
 const {spawnSync}=await import('node:child_process');
 const path=new URL('../controlled-browser-stock-funding-owner.mjs',import.meta.url);
 const selected=new Set(Array.isArray(financialFundingOwnerAdmissions)?financialFundingOwnerAdmissions.map(row=>row.reviewSha256):[]);
 let n=0,candidate;do{candidate=fundingDigest('fictional-unselected-review-'+n++);}while(selected.has(candidate));
 let expected;try{selectedFinancialReview(candidate);assert.fail('unselected review unexpectedly admitted');}catch(error){assert.ok(error instanceof FinancialOwnerRefusal);expected=financialOwnerFailureCause(error);}
 const result=spawnSync(process.execPath,[path.pathname,'--fund','--review','/unread/owner.json','--expect-review',candidate],
  {encoding:'utf8',timeout:5000,env:{HOME:'/Users/jw',PATH:'/usr/bin:/bin'}});
 assert.equal(result.status,1);assert.equal(result.stdout,'');
 assert.deepEqual(JSON.parse(result.stderr),{ok:false,cause:expected,financialAuthority:false});
});
test('unrecognized private or provider text is withheld from public causes',async()=>{
 const {financialOwnerFailureCause}=await import('../controlled-browser-stock-funding-financial.mjs');
 assert.equal(financialOwnerFailureCause(new Error('public-synthetic-private-text')),'funding_owner_refused_or_unknown');
 assert.equal(financialOwnerFailureCause(Object.assign(new Error('withheld'),{code:'ENOENT'})),'funding_storage_enoent');
 assert.equal(financialOwnerFailureCause(new FinancialOwnerRefusal('funding_review_changed')),'funding_review_changed');
});

test('known no-browser failure may retire only an entirely empty authoritative Outbox',async()=>{
 const {knownNoBrowserRetirement}=await import('../controlled-browser-stock-funding-financial.mjs');
 const result={ok:false,reports:[],retirement:{schema:1,kind:'retained-funding-browser-not-started',browserAttempted:false,terminal:true}};
 const outbox={policySha256:sha,settlementVerified:false,operations:[]};
 assert.equal(knownNoBrowserRetirement(result,outbox,sha),true);
 for(const changed of [{...result,ok:true},{...result,reports:[{}]},
   {...result,retirement:{...result.retirement,browserAttempted:true}},{...result,retirement:{...result.retirement,extra:true}}])
  assert.equal(knownNoBrowserRetirement(changed,outbox,sha),false);
 assert.equal(knownNoBrowserRetirement(result,{...outbox,operations:[{operationId:'admitted'}]},sha),false);
});

test('budget preflight detects retained IDs and cumulative capacity without reserving',async()=>{
 const {assertBudgetCapacity}=await import('../controlled-browser-stock-funding-financial.mjs');
 const {publicReview}=fixture();
 const snapshot={campaign:copy(ORIGINAL_CAMPAIGN),reservations:[],cumulativeReserved:{LTC:'1000',WOW:'0'}};
 const before=JSON.stringify(snapshot);assertBudgetCapacity(snapshot,publicReview.policy);assert.equal(JSON.stringify(snapshot),before);
 assert.throws(()=>assertBudgetCapacity({...snapshot,reservations:[{intent:{intentId:'campaign:ltc-1'}}]},publicReview.policy));
 assert.throws(()=>assertBudgetCapacity({...snapshot,cumulativeReserved:{LTC:ORIGINAL_CAMPAIGN.caps.LTC,WOW:'0'}},publicReview.policy));
});
test('real CLI admission stays ahead of file access for closed and finite source data',async t=>{
 const {mkdtemp,mkdir,copyFile,symlink,writeFile,rm,realpath}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path'),{fileURLToPath}=await import('node:url'),{spawnSync}=await import('node:child_process');
 const root=await realpath(await mkdtemp(join(tmpdir(),'funding-selector-test-')));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'scripts/lib'),{recursive:true});
 for(const name of ['controlled-browser-stock-funding-owner.mjs','controlled-browser-stock-funding-financial.mjs'])await copyFile(fileURLToPath(new URL('../'+name,import.meta.url)),join(root,'scripts',name));
 await copyFile(fileURLToPath(new URL('../lib/controlled-funding-assessment-selection.mjs',import.meta.url)),join(root,'scripts/lib/controlled-funding-assessment-selection.mjs'));
 await symlink(fileURLToPath(new URL('../../packages',import.meta.url)),join(root,'packages'));
 const expectedId='b'.repeat(64),unknown='c'.repeat(64),file=join(root,'scripts/lib/controlled-funding-financial-selection.mjs');
 for(const [data,cause] of [['Object.freeze([])','funding_source_closed'],[`Object.freeze([Object.freeze({schema:1,reviewSha256:"${expectedId}",codeSha256:"${sha}",activationEvidenceSha256:"${sha}"})])`,'funding_review_not_selected']]){
  await writeFile(file,'export const financialFundingOwnerAdmissions='+data+';\n');
  const run=spawnSync(process.execPath,[join(root,'scripts/controlled-browser-stock-funding-owner.mjs'),'--fund','--review','/unread/owner.json','--expect-review',unknown],{encoding:'utf8',timeout:5000,env:{HOME:'/Users/jw',PATH:'/usr/bin:/bin'}});
  assert.equal(run.status,1);assert.equal(run.stdout,'');assert.deepEqual(JSON.parse(run.stderr),{ok:false,cause,financialAuthority:false});
 }
});
