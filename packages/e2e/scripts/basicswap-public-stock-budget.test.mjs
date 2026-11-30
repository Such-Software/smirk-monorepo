import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';
import {inspectPrivateP8Ac2Checkpoint,readPrivateP8RetainedAc2,provePrivateP8RetainedAc2,readPrivateP8RetainedC8,inspectPrivateP8C8Checkpoint} from './basicswap-public-stock-budget.mjs';
import {spawnSync} from 'node:child_process';
import {STOCK_REFERENCE_SHA256,STOCK_REFERENCE} from './basicswap-stock-reference.mjs';
import {MainnetCampaignBudget} from '../fixtures/basicswap-mainnet-budget.mjs';
import {provePrivateP8RefundedStockCase,provePrivateP8UnfundedStockCase,decodePublicStockJson,validatePublicStockPlan,reservePublicStockExposure,checkPublicStockExposure,verifyPublicStockIntent,verifyPublicStockCustodyProof,publicStockCanonical,publicStockCaseBinding,publicStockCause,stockMessagingAddress,validatePublicStockInventory,verifyPublicStockInventoryResult,compareForwardFollowerClaim,validatePublicStockCredit,verifyPublicStockCreditResult,selectPublicStockCompletedHistory,verifyPublicStockCompletedBudget,verifyPublicStockCompletedCustodyProof,decodeReviewedStockEvidence,nativePrechargeRows,checkNativePrechargeCapacity,verifyNativePrecharge,publicStockCell,publicStockPair} from './basicswap-public-stock-budget.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex'),h=n=>String(n).repeat(64),id=n=>String(n).repeat(56);
function fixture(side='Maker',reverse=true){
 const source={algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1',sourceCommit40:'a'.repeat(40),nativeInputsDigest32:h(1),productWasmDigest32:h(2),productGlueDigest32:h(3),walletWasmDigest32:h(4)};
 const selected={schema:1,kind:'ordinary-stock-owner-profile',nodeSha256:h(1),python:'/public/python',pythonSha256:h(2),childSha256:h(3),makerSha256:h(4),observerSha256:h(5),helperSha256:h(6),stockPlanSha256:h(7),budgetModuleSha256:h(8),comparisonModuleSha256:h(9),campaignDirectory:'/public/campaign',campaign:{campaignId:'public-campaign',reviewDigest:h(8),network:'mainnet',caps:{LTC:'1000',WOW:'10000'}},maxExposure:{LTC:'500',WOW:'5000'},clientSourceCommit40:'b'.repeat(40),source};
 const role=side==='Maker'?(reverse?'Follower':'Leader'):(reverse?'Leader':'Follower');
 const c={case_id:h(1),review_id:h(2),source_commit:'277b46b0278f1cc76199f7e847988647a1b36e38',peer:'peer-b',engine_pid:123,valid_until:2000,directory:'/public/home/Library/Application Support/Smirk-stock-'+side.toLowerCase()+'-'+h(1),direction:reverse?'WowForLtc':'LtcForWow',stock_side:side,stock_role:role,native_role:role==='Leader'?'Follower':'Leader',network:'mainnet',protocol:7,ltc_atoms:'100',wow_atoms:'1000',ltc_fee_reserve_atoms:'10',wow_fee_reserve_atoms:'100',max_ltc_exposure_atoms:'500',max_wow_exposure_atoms:'5000',ltc_address_sha256:h(3),wow_address_sha256:h(4),local_messaging_address:'PublicLocalMessagingAddressMarker1',peer_messaging_address:'PublicPeerMessagingAddressMarker1',ltc_fee_rate:'2',wow_fee_rate:'3',max_ltc_fee_rate:'2',max_wow_fee_rate:'3',offer_ttl_secs:600,lock_secs:7200};
 const sources={self_sha256:side==='Maker'?selected.makerSha256:selected.childSha256,observer_path:'/public/observer',observer_sha256:selected.observerSha256,helper_path:'/public/helper',helper_sha256:selected.helperSha256,stock_plan_path:'/public/plan',stock_plan_sha256:selected.stockPlanSha256};
 const controller={schema:4,sources,case:c,action:side==='Maker'?{operation:'publish'}:{operation:'take',offer_id:id(5)}};
 const plan={schema:3,kind:'ordinary-stock-operation',controller:{path:'/public/controller',sha256:h(9)},nativeFacts:null,valid_until:2000};
 const proposal={protocol_version:'7',coin_from:reverse?'9':'3',coin_to:reverse?'3':'9',amount_from:reverse?'1000':'100',amount_to:reverse?'100':'1000',min_bid_amount:reverse?'1000':'100',time_valid:'600',lock_type:'2',lock_value:'7200',swap_type:'5',fee_from:reverse?'3':'2',fee_to:reverse?'2':'3',message_nets:'nostr'};
 const facts={schema:1,kind:'native-ordinary-stock-case',role:side==='Maker'?(reverse?'reverse-requester-leader':'forward-requester-follower'):(reverse?'reverse-maker-follower':'forward-maker-leader'),direction:c.direction,offer:{schema:1,kind:'offer',digest32:h(1),eventId32:h(2),offerId28:id(5),sender33:'0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',route32:h(4),validUntil:'2500',proposal},phase:'awaiting-connect',economicAmounts:{ltcAtoms:'100',wowAtoms:'1000'},submittedBid:null,acceptedBid:null,walletFingerprint:h(5),backendIdentity32:h(6),relayUrls:['wss://public.invalid/'],source,clientSourceCommit40:selected.clientSourceCommit40,financialAuthority:false,stockReceiptVerified:false};
 const accept=()=>{facts.phase='awaiting-accept';controller.action={operation:'accept',offer_id:id(5),bid_id:id(6)};facts.submittedBid={id28:id(6),eventId32:h(7),frameDigest32:h(8)};plan.nativeFacts={path:'/public/facts',sha256:h(9)};};
 if(side==='Taker')plan.nativeFacts={path:'/public/facts',sha256:h(9)};
 return {selected,controller,plan,facts,accept,validate:()=>validatePublicStockPlan(selected,plan,controller,plan.nativeFacts===null?null:facts,1000,'/public/home')};
}
function budget(t,f){const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'ordinary-budget-'));fs.chmodSync(dir,0o700);const location=path.join(dir,'campaign');let owner=MainnetCampaignBudget.create(location,f.selected.campaign);t.after(()=>{owner.close();fs.rmSync(dir,{recursive:true,force:true});});return {get owner(){return owner;},reopen(){owner.close();owner=MainnetCampaignBudget.open(location,f.selected.campaign);},bytes:()=>fs.readFileSync(path.join(location,'checkpoint.json'))};}
test('legacy selection cannot adopt a modern tuple, and unverified modern evidence stays closed',()=>{
 const f=fixture();f.validate();f.controller.case.source_commit='d9313b20fc131251b50a4cf1cbcabeefbb006656';f.controller.case.protocol=8;assert.throws(f.validate);
 f.selected.schema=2;f.selected.reference={id:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,moduleSha256:h(1)};f.controller.schema=5;
 assert.throws(f.validate);
 f.selected.reference.contractSha256=h(9);assert.throws(f.validate,error=>publicStockCause(error)==='public-stock-reference');
});
test('profile schema cannot invoke an accessor',()=>{
 const f=fixture();let invoked=false;Object.defineProperty(f.selected,'schema',{get(){invoked=true;return 2}});assert.throws(f.validate);assert.equal(invoked,false);
});
test('modern discovery derives the pinned stock SMSG address and refuses invalid keys',()=>{
 const r=STOCK_REFERENCE['modern-0192'];assert.equal(stockMessagingAddress(r.discoveryPublicKey33,r),'PuwLwszCnY6ZXAsBZPvE5EieosFdsVzDWb');assert.throws(()=>stockMessagingAddress('02'+'0'.repeat(64),r));assert.throws(()=>stockMessagingAddress(r.discoveryPublicKey33,{...r,messagingPrefix:0}));
});
test('modern inventory frame binds the observation to the exact read-only plan',()=>{
 const f=fixture(),r=STOCK_REFERENCE['modern-0192'],case32=h(8),selected={...f.selected,schema:2,helperSha256:r.configuration.helperSha256,reference:{id:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,moduleSha256:h(1)}};
 const proc=(pid,ppid)=>({pid,uid:501,ruid:501,ppid,started_seconds:10,started_micros:1,executable:'/public/python',executable_sha256:h(1)});
 const referenceObservation={schema:1,kind:'stock-reference-observation',case32,referenceId:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,stockPlanSha256:selected.stockPlanSha256,helperSha256:r.configuration.helperSha256,observerSha256:f.selected.observerSha256,sourceCommit:r.sourceCommit,version:r.version,protocol:r.protocol,peer:r.peer,profileNode:{device:'1',inode:'2'},configurationReceiptSha256:h(2),configurationState:r.configuration.state,configHashes:Object.fromEntries(r.configuration.boundFiles.map(p=>[p,h(3)])),database:{version:42,dataVersion:11},engine:proc(123,122),supervisor:proc(122,1),observedAt:1000,validUntil:2000,financialAuthority:false};
 const counters=['num_swapping','num_network_offers','num_sent_offers','num_sent_active_offers','num_recv_bids','num_sent_bids','num_sent_active_bids','num_recv_active_bids','num_available_bids','num_watched_outputs'],wallet=coin=>({coin,balance_native:'0',unconfirmed_native:'0',expected_seed:true,blocks:1,wallet_blocks:1,deposit_address_sha256:null,evidence:'Peer assertions only; not custody, inclusion, independent chain confirmation or spend authority.'});
 const frame={schema:2,phase:'inventory',case32,reviewSha256:case32,peer:r.peer,enginePid:123,observedAt:1000,summary:{network:'mainnet',network_evidence:'engine_assertion_only',...Object.fromEntries(counters.map(k=>[k,0]))},networks:{enabled:true,active:true,key_pending_restart:false,restart_required:false,relays_receiving:0,relays:[{url:'wss://public.invalid/',connected:false,receiving:false}]},wallets:{LTC:wallet('LTC'),WOW:wallet('WOW')},financialAuthority:false,settlementConfirmation:'unknown',custodyVerified:false,referenceObservation};
 const review={schema:4,peer:r.peer,engine_pid:123,valid_until:2000};const verify=()=>verifyPublicStockInventoryResult(frame,review,case32,['wss://public.invalid/'],1000000,1000100,selected,'/public/home');
 assert.equal(verify().financialAuthority,false);frame.referenceObservation.case32=h(9);assert.throws(verify);frame.referenceObservation.case32=case32;frame.referenceObservation.database.version=40;assert.throws(verify);frame.referenceObservation.database.version=42;let invoked=false;Object.defineProperty(frame.referenceObservation,'observedAt',{get(){invoked=true;return 1000;}});assert.throws(verify);assert.equal(invoked,false);
});
test('modern observation binds source, database, configuration and actual case before reservations',t=>{
 const f=fixture(),r=STOCK_REFERENCE['modern-0192'];f.selected.schema=2;f.selected.helperSha256=r.configuration.helperSha256;f.selected.reference={id:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,moduleSha256:h(1)};
 f.controller.schema=5;Object.assign(f.controller.case,{source_commit:r.sourceCommit,protocol:r.protocol,peer:r.peer,peer_messaging_address:stockMessagingAddress(r.discoveryPublicKey33,r)});f.controller.sources.helper_sha256=r.configuration.helperSha256;
 const process=(pid,ppid)=>({pid,uid:501,ruid:501,ppid,started_seconds:10,started_micros:1,executable:'/public/python',executable_sha256:h(1)});
 const row={schema:1,kind:'stock-reference-observation',case32:f.controller.case.case_id,referenceId:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,stockPlanSha256:f.selected.stockPlanSha256,helperSha256:r.configuration.helperSha256,observerSha256:f.selected.observerSha256,sourceCommit:r.sourceCommit,version:r.version,protocol:r.protocol,peer:r.peer,profileNode:{device:'1',inode:'2'},configurationReceiptSha256:h(2),configurationState:r.configuration.state,configHashes:Object.fromEntries(r.configuration.boundFiles.map(p=>[p,h(3)])),database:{version:r.dbSchema.version,dataVersion:r.dbSchema.dataVersion},engine:process(123,122),supervisor:process(122,1),observedAt:900,validUntil:2000,financialAuthority:false};
 const bytes=()=>Buffer.from(publicStockCanonical(row));f.controller.referenceEvidence={path:'/public/home/Build/smirk-stock-reference-evidence/'+f.controller.case.case_id+'.json',sha256:hash(bytes())};
 const validate=()=>validatePublicStockPlan(f.selected,f.plan,f.controller,null,1000,'/public/home',bytes());
 const b=budget(t,f);assert.throws(()=>reservePublicStockExposure(b.owner,f.selected,f.controller));validate();reservePublicStockExposure(b.owner,f.selected,f.controller);
 for(const alter of [x=>x.sourceCommit='277b46b0278f1cc76199f7e847988647a1b36e38',x=>x.version='0.19.0',x=>x.protocol=7,x=>x.peer='peer-b',x=>x.observerSha256=h(9),x=>x.database.version=40,x=>delete x.configHashes['basicswap.json'],x=>x.engine.pid=124,x=>x.validUntil=999]){const before=structuredClone(row);alter(row);f.controller.referenceEvidence.sha256=hash(bytes());assert.throws(validate);Object.assign(row,before);}
 const binding=publicStockCaseBinding(f.controller);assert.equal(binding.referenceEvidence,f.controller.referenceEvidence);assert.notEqual(hash(publicStockCanonical(binding)),hash(publicStockCanonical({case:f.controller.case,sources:f.controller.sources})));
});
test('all remaining cells require the fixed role, amount order and action-specific native facts',()=>{
 for(const [side,reverse]of [['Maker',false],['Maker',true],['Taker',true],['Taker',false]]){const f=fixture(side,reverse);f.validate();if(side==='Maker'){f.accept();f.validate();}for(const mutate of [f=>f.controller.case.stock_role='unknown',f=>f.facts.economicAmounts.ltcAtoms='101',f=>f.facts.offer.proposal.coin_from='0',f=>f.facts.source={...f.facts.source,productWasmDigest32:h(9)},f=>f.facts.financialAuthority=true]){const g=fixture(side,reverse);if(side==='Maker')g.accept();mutate(g);assert.throws(g.validate);}}
});
test('publication is explicitly pre-native; accept and take cannot proceed with missing or already-accepted facts',()=>{
 const f=fixture();f.validate();f.plan.nativeFacts={path:'/public/facts',sha256:h(9)};assert.throws(f.validate);f.accept();f.facts.submittedBid=null;assert.throws(f.validate);
 const t=fixture('Taker');t.facts.acceptedBid={id28:id(6),frameDigest32:h(9)};assert.throws(t.validate);t.facts.acceptedBid=null;t.plan.nativeFacts=null;assert.throws(t.validate);
});
test('runtime terms cannot exceed source exposure and ordinary caller records cannot invoke getters',()=>{
 const f=fixture();f.controller.case.max_wow_exposure_atoms='5001';assert.throws(f.validate);const g=fixture();let called=false;Object.defineProperty(g.plan,'nativeFacts',{enumerable:true,get(){called=true;throw Error('private');}});assert.throws(()=>validatePublicStockPlan(g.selected,g.plan,g.controller,null,1000,'/public/home'));assert.equal(called,false);
});
test('full wallet envelope remains charged after close and is reused only for the exact later acceptance',t=>{
 const f=fixture(),b=budget(t,f);const captured=reservePublicStockExposure(b.owner,f.selected,f.controller),bytes=b.bytes();assert.deepEqual(captured.snapshot.cumulativeReserved,{LTC:'500',WOW:'5000'});b.reopen();assert.deepEqual(b.bytes(),bytes);f.accept();const again=reservePublicStockExposure(b.owner,f.selected,f.controller);checkPublicStockExposure(b.owner,again);assert.deepEqual(b.bytes(),bytes);f.controller.case.max_ltc_exposure_atoms='499';assert.throws(()=>reservePublicStockExposure(b.owner,f.selected,f.controller));
});
test('unresolved same wallet or engine needs qualified custody reconciliation even when budget capacity remains',t=>{
 const f=fixture(),b=budget(t,f);reservePublicStockExposure(b.owner,f.selected,f.controller);b.reopen();const before=b.bytes();
 f.controller.case.case_id=h(9);for(const changed of ['same','different-wallet']){if(changed==='different-wallet'){f.controller.case.ltc_address_sha256=h(6);f.controller.case.wow_address_sha256=h(7);}assert.throws(()=>reservePublicStockExposure(b.owner,f.selected,f.controller),e=>publicStockCause(e)==='public-stock-custody-reconciliation-required');assert.deepEqual(b.bytes(),before);}
});
test('partial reservations, replay, changed campaign and reported transactions never become a fresh operation',t=>{
 const f=fixture(),b=budget(t,f);const c=reservePublicStockExposure(b.owner,f.selected,f.controller);assert.throws(()=>reservePublicStockExposure(b.owner,f.selected,f.controller));b.owner.recordReportedTransaction(c.rows[0].intentId,h(6));f.accept();assert.throws(()=>reservePublicStockExposure(b.owner,f.selected,f.controller));assert.throws(()=>checkPublicStockExposure(b.owner,c));
});
test('parent independently checks canonical durable maker publication and accept bodies',()=>{
 const f=fixture(),c=f.controller.case,d=h(9);const body={coin_from:9,coin_to:3,swap_type:'adaptor_sig',amt_from:'0.00000001000',amt_to:'0.00000100',amt_bid_min:'0.00000001000',addr_from:'PublicLocalMessagingAddressMarker1',addr_to:'PublicPeerMessagingAddressMarker1',automation_strat_id:-1,offer_mode:'one_time',lockseconds:7200,valid_for_seconds:600,fee_rate_from:'0.00000000003',fee_rate_to:'0.00000002'};
 const record={schema:1,case_sha256:hash(publicStockCanonical({case:c,sources:f.controller.sources})),operation:'publish',path:'/json/offers/new',body,body_sha256:hash(publicStockCanonical(body)),review_sha256:d,state:'submission_may_occur'};
 const check=()=>verifyPublicStockIntent(Buffer.from(publicStockCanonical(record)),f.controller,d);check();record.body.automation_strat_id=1;record.body_sha256=hash(publicStockCanonical(record.body));assert.throws(check);
 f.accept();Object.assign(record,{operation:'accept',path:'/json/bids/'+id(6),body:{accept:true},body_sha256:hash(publicStockCanonical({accept:true}))});check();record.path='/json/bids/'+id(7);assert.throws(check);
});

test('duplicate, alternate encoding and malformed public JSON cannot change reviewed meaning',()=>{
 for(const raw of ['{"x":1,"x":2}','{"x":1,"\\u0078":2}','{ "x":1}','{"x":NaN}'])assert.throws(()=>decodePublicStockJson(Buffer.from(raw)));
 assert.throws(()=>decodePublicStockJson(Buffer.from([0xff])));assert.deepEqual(decodePublicStockJson(Buffer.from('{"x":1}')),{x:1});
});
test('accept never accepts a different native bid or fee and source dates are admission-only data',()=>{
 const f=fixture();f.accept();f.facts.submittedBid.id28=id(7);assert.throws(f.validate);f.facts.submittedBid.id28=id(6);f.facts.offer.proposal.fee_to='3';assert.throws(f.validate);
 const g=fixture();g.plan.valid_until=1000;g.controller.case.valid_until=1000;assert.throws(g.validate);
});

test('native offer TTL may reflect the actual publication clamp but cannot exceed the review',()=>{
 const f=fixture();f.accept();f.controller.case.offer_ttl_secs=1800;f.facts.offer.proposal.time_valid='1200';f.validate();
 f.facts.offer.proposal.time_valid='1801';assert.throws(f.validate);f.facts.offer.proposal.time_valid='599';assert.throws(f.validate);
});

test('native sender must be a real compressed secp256k1 point and phase must match the pending operation',()=>{
 for(const side of ['Maker','Taker']){const f=fixture(side);if(side==='Maker')f.accept();f.validate();
  const sender=f.facts.offer.sender33;for(const bad of [null,{},'04'+sender.slice(2),'02'+'f'.repeat(64),'02'+'0'.repeat(64),sender.toUpperCase()]){f.facts.offer.sender33=bad;assert.throws(f.validate);}
  f.facts.offer.sender33=sender;for(const bad of [null,{},'awaiting','closed','handed-off',side==='Maker'?'awaiting-connect':'awaiting-accept']){f.facts.phase=bad;assert.throws(f.validate);}
 }
});

test('the actual six-field native artifact source cannot be omitted or weakened even by matching inputs',()=>{
 for(const change of [s=>delete s.algorithmId,s=>s.algorithmId='other',s=>s.sourceCommit40='0'.repeat(40),s=>s.nativeInputsDigest32='0'.repeat(64),s=>delete s.productGlueDigest32,s=>s.extra=true]){
  const f=fixture();f.accept();change(f.selected.source);assert.throws(f.validate);
 }
});

test('native relay facts use the actual normalized bounded public selection',()=>{
 const f=fixture();f.accept();for(const urls of [['wss://public.invalid/'],['ws://127.0.0.1:1234/','ws://[::1]:1234/'],Array.from({length:5},(_,i)=>`wss://r${i}.invalid/`)]){f.facts.relayUrls=urls;f.validate();}
 for(const urls of [[],['wss://public.invalid'],['ws://public.invalid/'],['wss://user:pass@public.invalid/'],['wss://public.invalid/?'],['wss://public.invalid/#'],['wss://public.invalid/','wss://public.invalid/'],Array.from({length:6},(_,i)=>`wss://r${i}.invalid/`),[{}]]){f.facts.relayUrls=urls;assert.throws(f.validate);}
});


test('pending unsigned reuse charges new exposure without clearing old rows; only exact child proof compares',t=>{
 const f=fixture(),b=budget(t,f),old=structuredClone(f.controller);reservePublicStockExposure(b.owner,f.selected,f.controller);const oldRows=b.owner.snapshot().reservations;
 f.controller.case.case_id=h(2);f.controller.case.engine_pid=222;const retired={source:{path:'/public/retirement',sha256:h(4)},prior:[{controller:{path:'/public/old',sha256:h(3)}}]};
 const pending=reservePublicStockExposure(b.owner,f.selected,f.controller,{retired,prior:[old],offerIds:[id(3)]});assert.deepEqual(b.owner.snapshot().cumulativeReserved,{LTC:'1000',WOW:'10000'});assert.deepEqual(b.owner.snapshot().reservations.slice(0,2),oldRows);assert.deepEqual(pending.pendingCustody,[old.case.case_id]);
 const runtime={schema:1,kind:'ordinary-stock-runtime-owner',case_id:f.controller.case.case_id,case_sha256:hash(publicStockCanonical({case:f.controller.case,sources:f.controller.sources})),engine:{pid:222,ppid:220},supervisor:{pid:220},groups:[222,223,224],profile_node:{device:'1',inode:'2'},stock_plan_sha256:f.selected.stockPlanSha256};
 const runtimeRaw=Buffer.from(publicStockCanonical(runtime)),proof={schema:1,kind:'ordinary-stock-unsigned-custody',case_id:f.controller.case.case_id,operation:'publish',retained_sha256:hash(publicStockCanonical(retired)),runtime_sha256:hash(runtimeRaw),retired_case_ids:[old.case.case_id],retired_offer_ids:[id(3)],financial_authority:false,reservations_released:false};
 const verify=()=>verifyPublicStockCustodyProof(Buffer.from(publicStockCanonical(proof)),runtimeRaw,pending,f.controller);
 assert.equal(verify().financialAuthority,false);for(const field of ['case_id','retained_sha256','runtime_sha256']){const saved=proof[field];proof[field]=h(9);assert.throws(verify);proof[field]=saved;}
 proof.retired_offer_ids=[id(4)];assert.throws(verify);proof.retired_offer_ids=[id(3)];proof.reservations_released=true;assert.throws(verify);proof.reservations_released=false;proof.retired_case_ids=[h(8)];assert.throws(verify);assert.deepEqual(b.owner.snapshot(),pending.snapshot);
});
test('retired reservations cannot hide reported transactions, changed wallet scope, or a missing asset',t=>{
 const f=fixture(),b=budget(t,f),old=structuredClone(f.controller),captured=reservePublicStockExposure(b.owner,f.selected,f.controller);f.controller.case.case_id=h(2);
 const verify=()=>reservePublicStockExposure(b.owner,f.selected,f.controller,{retired:{prior:[{}]},prior:[old],offerIds:[id(3)]});old.case.max_ltc_exposure_atoms='499';assert.throws(verify);old.case.max_ltc_exposure_atoms='500';b.owner.recordReportedTransaction(captured.rows[0].intentId,h(7));assert.throws(verify);assert.equal(b.owner.snapshot().reservations.length,2);
});


test('exact pre-intent accounting reuse neither releases nor appends charged rows',t=>{
 const f=fixture(),b=budget(t,f);reservePublicStockExposure(b.owner,f.selected,f.controller);const snapshot=b.owner.snapshot(),before=b.bytes();
 const captured=reservePublicStockExposure(b.owner,f.selected,f.controller,null,snapshot);checkPublicStockExposure(b.owner,captured);assert.deepEqual(b.bytes(),before);
 const changed=structuredClone(snapshot);changed.reservations[0].intent.amount='1';assert.throws(()=>reservePublicStockExposure(b.owner,f.selected,f.controller,null,changed));
 f.controller.case.max_ltc_exposure_atoms='499';assert.throws(()=>reservePublicStockExposure(b.owner,f.selected,f.controller,null,snapshot));
 assert.deepEqual(b.bytes(),before);
});


test('inventory admission is exact source scope without fictitious wallet or funding facts',()=>{
 const f=fixture();const selected=Object.fromEntries(['schema','nodeSha256','python','pythonSha256','childSha256','makerSha256','observerSha256','helperSha256','stockPlanSha256','budgetModuleSha256','comparisonModuleSha256','campaignDirectory','campaign'].map(k=>[k,f.selected[k]]));selected.kind='ordinary-stock-inventory-profile';selected.notAfter=3000;
 const plan={schema:3,kind:'ordinary-stock-inventory',sources:{...f.controller.sources,self_sha256:selected.childSha256},peer:'peer-b',engine_pid:123,valid_until:2000};
 assert.equal(validatePublicStockInventory(selected,plan,1000).financialAuthority,false);
 const r=STOCK_REFERENCE['modern-0192'],modern={...selected,schema:2,helperSha256:r.configuration.helperSha256,reference:{id:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,moduleSha256:h(1)}};
 const modernPlan={...plan,schema:4,peer:r.peer,sources:{...plan.sources,helper_sha256:r.configuration.helperSha256}};
 assert.equal(validatePublicStockInventory(modern,modernPlan,1000).financialAuthority,false);
 for(const bad of [{...modernPlan,peer:'peer-b'},{...modernPlan,schema:3}])assert.throws(()=>validatePublicStockInventory(modern,bad,1000));
 assert.throws(()=>validatePublicStockInventory(selected,modernPlan,1000));
 for(const notAfter of [undefined,0,999,1000,1999,Number.NaN])assert.throws(()=>validatePublicStockInventory({...selected,notAfter},plan,1000));
 assert.equal(validatePublicStockInventory({...selected,notAfter:2000},plan,1000).financialAuthority,false);
 const primaryPlan={...plan,includeWowPrimary:true};assert.throws(()=>validatePublicStockInventory(selected,primaryPlan,1000));
 const primarySelection={...selected,wowPrimaryTarget:'existing-wow-mainnet-primary-v1'};assert.equal(validatePublicStockInventory(primarySelection,primaryPlan,1000).financialAuthority,false);
 for(const value of [false,null,'yes'])assert.throws(()=>validatePublicStockInventory(primarySelection,{...plan,includeWowPrimary:value},1000));
 for(const value of [false,null,'other'])assert.throws(()=>validatePublicStockInventory({...selected,wowPrimaryTarget:value},primaryPlan,1000));
 const targets={...plan,expectedReceiveAddressSha256:{LTC:h(1),WOW:h(2)}};assert.throws(()=>validatePublicStockInventory(selected,targets,1000));
 const disclosure={...selected,receiveTargets:'existing-ltc-wow-mainnet'};assert.equal(validatePublicStockInventory(disclosure,targets,1000).financialAuthority,false);
 for(const mode of [true,'any',null])assert.throws(()=>validatePublicStockInventory({...selected,receiveTargets:mode},targets,1000));
 for(const hashes of [{LTC:h(1)},{LTC:h(1),WOW:'0'.repeat(64)},{LTC:h(1),WOW:h(2),XMR:h(3)}])assert.throws(()=>validatePublicStockInventory(disclosure,{...targets,expectedReceiveAddressSha256:hashes},1000));
 for(const mutate of [x=>x.sources.stock_plan_sha256=h(9),x=>x.peer='foreign',x=>x.engine_pid=0,x=>x.valid_until=999,x=>x.kind='ordinary-stock-operation',x=>x.financialAuthority=true]){const v=structuredClone(plan);mutate(v);assert.throws(()=>validatePublicStockInventory(selected,v,1000));}
 let called=false;const v=structuredClone(plan);Object.defineProperty(v,'peer',{get(){called=true;return 'peer-b';}});assert.throws(()=>validatePublicStockInventory(selected,v,1000));assert.equal(called,false);
});


function forwardClaimComparison(t){
 const f=fixture('Maker',false),b=budget(t,f);reservePublicStockExposure(b.owner,f.selected,f.controller);f.accept();
 const raw=x=>Buffer.from(publicStockCanonical(x)),caseHash=hash(publicStockCanonical({case:f.controller.case,sources:f.controller.sources})),review=h(9);
 const publish={schema:1,case_sha256:caseHash,operation:'publish',path:'/json/offers/new',body:{coin_from:3,coin_to:9,swap_type:'adaptor_sig',amt_from:'0.00000100',amt_to:'0.00000001000',amt_bid_min:'0.00000100',addr_from:f.controller.case.local_messaging_address,addr_to:f.controller.case.peer_messaging_address,automation_strat_id:-1,offer_mode:'one_time',lockseconds:7200,valid_for_seconds:600,fee_rate_from:'0.00000002',fee_rate_to:'0.00000000003'},review_sha256:review,state:'submission_may_occur'};publish.body_sha256=hash(publicStockCanonical(publish.body));
 const accept={schema:1,case_sha256:caseHash,operation:'accept',path:'/json/bids/'+id(6),body:{accept:true},body_sha256:hash(publicStockCanonical({accept:true})),review_sha256:review,state:'submission_may_occur'};
 const publication={schema:1,case_sha256:caseHash,operation:'publish',offer_id:id(5),state:'unverified_stock_acknowledgement'},acceptance={schema:1,case_sha256:caseHash,operation:'accept',offer_id:id(5),bid_id:id(6),state:'unverified_stock_acknowledgement'};
 const claim={schema:1,kind:'native-ordinary-follower-claim-observation',role:'forward-requester-follower',direction:'LtcForWow',offerId28:id(5),offerEventId32:f.facts.offer.eventId32,walletFingerprint:f.facts.walletFingerprint,backendIdentity32:f.facts.backendIdentity32,relayUrls:structuredClone(f.facts.relayUrls),source:structuredClone(f.facts.source),clientSourceCommit40:f.facts.clientSourceCommit40,financialAuthority:false,stockReceiptVerified:false,completedStockCustody:false,observation:{schema:1,kind:'forward-follower-claim-observation',session32:h(1),checkpointDigest32:h(2),offerDigest32:f.facts.offer.digest32,bid:structuredClone(f.facts.submittedBid),recovery:{wallet32:h(3),graph32:h(4),checkpointDigest32:h(5),msg4Receipt32:h(6),depositWireDigest32:h(7)},deposit:{operation32:h(8),txid32:h(9),feeAtoms:'1'},claim:{state:'verified',transaction32:h(1),receivedAtoms:'99',feeAtoms:'1',confirmations:6,minimumConfirmations:6,chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false,wireDigest32:h(2)},observedAt:1100,financialAuthority:false,stockReceiptVerified:false}};
 const call=()=>{f.plan.controller.sha256=hash(raw(f.controller));f.plan.nativeFacts.sha256=hash(raw(f.facts));return compareForwardFollowerClaim({selected:f.selected,plan:f.plan,controller:f.controller,factsRaw:raw(f.facts),claimRaw:raw(claim),publishIntentRaw:raw(publish),publishReceiptRaw:raw(publication),acceptIntentRaw:raw(accept),acceptReceiptRaw:raw(acceptance),publishReviewDigest:review,acceptReviewDigest:review,acceptedAt:1000,now:1100,home:'/public/home',budget:b.owner});};
 return {f,b,claim,publish,accept,publication,acceptance,call};
}
test('forward claim comparison binds both journal actions, genuine-shape facts and unchanged charged budget without authorizing custody',t=>{
 const x=forwardClaimComparison(t),before=x.b.bytes(),result=x.call();assert.deepEqual(result,{consistent:true,financialAuthority:false,stockReceiptVerified:false,completedStockCustody:false,reservationsReleased:false,chainworkVerified:false});assert.deepEqual(x.b.bytes(),before);
});
test('forward claim comparison refuses foreign sessions, wrong journal identities, stale or unverified claims and changed ledger',t=>{
 const changes=[x=>x.claim.role='reverse-maker-follower',x=>x.claim.walletFingerprint=h(3),x=>x.claim.backendIdentity32=h(3),x=>x.claim.source.productWasmDigest32=h(9),x=>x.claim.offerEventId32=h(9),x=>x.claim.observation.offerDigest32=h(9),x=>x.claim.observation.bid.frameDigest32=h(9),x=>x.claim.observation.observedAt=1069,x=>x.claim.observation.observedAt=1101,x=>x.claim.observation.claim.receivedAtoms='98',x=>x.claim.observation.claim.state='waiting',x=>x.claim.observation.claim.chainworkVerified=true,x=>x.claim.observation.recovery.graph32='0'.repeat(64),x=>x.claim.completedStockCustody=true,x=>x.acceptance.bid_id=id(7),x=>x.publication.offer_id=id(7),x=>x.accept.body.accept=false,x=>x.publish.review_sha256=h(8),x=>x.b.owner.recordReportedTransaction('stock-'+x.f.controller.case.case_id+'-LTC',h(2))];
 for(const [index,change] of changes.entries()){const x=forwardClaimComparison(t);change(x);assert.throws(x.call,`Mutation ${index} must be refused`);}
});


test('stock credit remains read-only and binds the selected case, recipient, amount and chain observation',()=>{
 const f=fixture(),inventory=Object.fromEntries(['schema','nodeSha256','python','pythonSha256','childSha256','makerSha256','observerSha256','helperSha256','stockPlanSha256','budgetModuleSha256','comparisonModuleSha256','campaignDirectory','campaign'].map(k=>[k,f.selected[k]]));
 inventory.kind='ordinary-stock-inventory-profile';inventory.notAfter=3000;
 const ref=(name,n)=>({path:'/public/'+name,sha256:h(n)}),selected={inventory,original:f.selected,creditSource:ref('credit',1),retirement:ref('retirement',2),worker:ref('worker',3),support:{lifecycle:ref('helper',6),observer:ref('observer',5),cached_reader:ref('cached',4),http_reader:ref('http',8)},mainAddressSha256:h(1),depositAddressSha256:h(2)};
 const native={role:'forward-requester-follower',direction:'LtcForWow',offerId28:id(5),bidId28:id(6),session32:h(4),depositTransaction32:h(5),depositWireDigest32:h(6)};
 const candidate={case32:h(7),offerId28:id(5),bidId28:id(6),native,ltcAtoms:'100',wowAtoms:'1000',maxSweepFeeAtoms:'10'};
 const evidence={acceptPlan:ref('accept-plan',1),publishReview:ref('publish-review',2),publishIntent:ref('publish-intent',3),publishReceipt:ref('publish-receipt',4),acceptIntent:ref('accept-intent',5),acceptReceipt:ref('accept-receipt',6),claim:ref('claim',7),acceptedAt:900};
 const sources={self_sha256:h(3),observer_path:'/public/observer',observer_sha256:h(5),helper_path:'/public/helper',helper_sha256:h(6),stock_plan_path:'/public/plan',stock_plan_sha256:h(7)};
 const plan={schema:3,kind:'ordinary-stock-credit',sources,peer:'peer-b',engine_pid:123,valid_until:2000,candidate,evidence};
 assert.equal(validatePublicStockCredit(selected,plan,1000).financialAuthority,false);
 const r=STOCK_REFERENCE['modern-0192'],reference={id:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,moduleSha256:h(1)};
 const modern={...selected,inventory:{...inventory,schema:2,helperSha256:r.configuration.helperSha256,reference},original:{...f.selected,schema:2,helperSha256:r.configuration.helperSha256,reference},support:{...selected.support,lifecycle:{...selected.support.lifecycle,sha256:r.configuration.helperSha256}}};
 const modernPlan={...plan,schema:4,peer:r.peer,sources:{...sources,helper_sha256:r.configuration.helperSha256}};
 assert.equal(validatePublicStockCredit(modern,modernPlan,1000).financialAuthority,false);
 assert.throws(()=>validatePublicStockCredit(modern,{...modernPlan,peer:'peer-b'},1000));assert.throws(()=>validatePublicStockCredit({...modern,original:f.selected},modernPlan,1000));
 const receipt={schema:1,kind:'stock-leader-wow-recipient-comparison',case32:candidate.case32,offerId28:candidate.offerId28,bidId28:candidate.bidId28,session32:native.session32,recipientAddressSha256:selected.mainAddressSha256,financialAuthority:false,chainworkVerified:false,nonOwnedOutputAmountsVerified:false,stockOwnerVerified:false,nativeCausalityVerified:false,stockCustodyVerified:false,settlementVerified:false,recipientOwnershipVerified:true,ownedAmountCommitmentsVerified:true,wireDigestMatched:true,canonicalTransactionHashVerified:true,daemonWireDigestMatched:true,stockGraphDataMatched:true,transaction32:h(1),wireDigest32:h(2),tipHash32:h(3),chainTrust:'selected-backend-daemon',confirmations:10,inclusionHeight:100,tipHeight:109,unownedOutputCount:1,outputs:[{index:0,publicKey32:h(8),amountAtoms:'995'}],principalAtoms:'1000',receivedAtoms:'995',feeAtoms:'5'};
 const message={schema:1,phase:'credit',case32:h(9),reviewSha256:h(9),receipt};
 assert.equal(verifyPublicStockCreditResult(message,plan,h(9),selected,1000000,1000100).settlementVerified,false);
 for(const change of [v=>v.candidate.native.role='leader',v=>v.candidate.bidId28=id(7),v=>v.peer='peer-a',v=>v.sources.stock_plan_sha256=h(9)]){const value=structuredClone(plan);change(value);assert.throws(()=>validatePublicStockCredit(selected,value,1000));}
 for(const change of [v=>v.receipt.financialAuthority=true,v=>v.receipt.nativeCausalityVerified=true,v=>v.receipt.recipientAddressSha256=h(9),v=>v.receipt.receivedAtoms='996',v=>v.receipt.confirmations=9]){const value=structuredClone(message);change(value);assert.throws(()=>verifyPublicStockCreditResult(value,plan,h(9),selected,1000000,1000100));}
 assert.throws(()=>verifyPublicStockCreditResult(message,plan,h(9),selected,1000000,1030000));
});

function completedHistory(current,previous,snapshots){
 const reference=name=>({path:'/public/'+name,sha256:h(7)});
 const prior=previous.map((f,index)=>({case_id:f.controller.case.case_id,review_id:f.controller.case.review_id,
  offer_id:f.controller.action.offer_id,bid_id:f.controller.action.operation==='accept'?f.controller.action.bid_id:id(index?8:6),...Object.fromEntries(['direction','stock_side','stock_role','native_role','network','protocol','ltc_atoms','wow_atoms'].map(key=>[key,f.controller.case[key]])),
  transactions:{ltc_lock:h([1,5,9][index]),ltc_redeem:h([2,6,'a'][index]),wow_lock:h([3,7,'b'][index]),wow_claim:h([4,8,'c'][index]),ltc_refund:null,ltc_refund_spend:null},
  evidence:Object.fromEntries(['case_review','stock_completion','ltc_settlement','wow_settlement','campaign_snapshot'].map(key=>[key,reference(key+index)]))}));
 const baseline={schema:1,kind:'ordinary-stock-completed-history',reviewed_at:900,valid_until:2000,campaign_id:current.selected.campaign.campaignId,
  stock:{plan_sha256:current.selected.stockPlanSha256,peer:'peer-b',profile_node:{device:'1',inode:'2'},ltc_address_sha256:current.controller.case.ltc_address_sha256,wow_address_sha256:current.controller.case.wow_address_sha256,initial_inventory:reference('initial')},prior,rows:{sentoffers:prior.filter(row=>row.stock_side==='Maker').map(row=>({offer_id:row.offer_id})),bids:prior.map(row=>({was_sent:Number(row.stock_side==='Taker'),was_received:Number(row.stock_side==='Maker')}))},quiet_inventory:reference('quiet'),
  successor:{...Object.fromEntries(['case_id','direction','stock_side','stock_role','native_role','network','protocol','ltc_atoms','wow_atoms'].map(key=>[key,current.controller.case[key]])),messaging_rows:[]}};
 const references=[baseline.stock.initial_inventory,baseline.quiet_inventory,...prior.flatMap(old=>Object.keys(old.evidence).sort().map(key=>old.evidence[key]))];
 const approval={schema:1,kind:'independent-ordinary-stock-completed-history-review',baseline_sha256:hash(publicStockCanonical(baseline)),decision:'accept-exact-baseline-for-successor',evidence_sha256:hash(publicStockCanonical(references)),limitations:'Fictional immutable evidence; no live settlement.'};
 const inputs=previous.map((f,i)=>({plan:f.plan,controller:f.controller,snapshot:snapshots[i]}));
 return {baseline,approval,inputs,verify:()=>verifyPublicStockCompletedBudget(current.selected,current.controller,baseline,approval,inputs,1000)};
}
test('modern completed history binds retained observation without renewing its admission',t=>{
 const a=fixture('Maker',false),b=fixture('Taker',true),r=STOCK_REFERENCE['modern-0192'];b.controller.case.case_id=h(9);a.controller.case.valid_until=950;a.plan.valid_until=950;
 const prepare=f=>{f.selected.schema=2;f.selected.helperSha256=r.configuration.helperSha256;f.selected.reference={id:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,moduleSha256:h(1)};f.controller.schema=5;Object.assign(f.controller.case,{source_commit:r.sourceCommit,protocol:r.protocol,peer:r.peer,peer_messaging_address:stockMessagingAddress(f.controller.case.stock_side==='Maker'?r.discoveryPublicKey33:f.facts.offer.sender33,r)});f.controller.sources.helper_sha256=r.configuration.helperSha256;
  const proc=(pid,ppid)=>({pid,uid:501,ruid:501,ppid,started_seconds:10,started_micros:1,executable:'/public/python',executable_sha256:h(1)}),row={schema:1,kind:'stock-reference-observation',case32:f.controller.case.case_id,referenceId:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,stockPlanSha256:f.selected.stockPlanSha256,helperSha256:r.configuration.helperSha256,observerSha256:f.selected.observerSha256,sourceCommit:r.sourceCommit,version:r.version,protocol:r.protocol,peer:r.peer,profileNode:{device:'1',inode:'2'},configurationReceiptSha256:h(2),configurationState:r.configuration.state,configHashes:Object.fromEntries(r.configuration.boundFiles.map(p=>[p,h(3)])),database:{version:r.dbSchema.version,dataVersion:r.dbSchema.dataVersion},engine:proc(123,122),supervisor:proc(122,1),observedAt:900,validUntil:f.controller.case.valid_until,financialAuthority:false};
  const raw=Buffer.from(publicStockCanonical(row));f.controller.referenceEvidence={path:'/public/home/Build/smirk-stock-reference-evidence/'+f.controller.case.case_id+'.json',sha256:hash(raw)};return raw;};
 const raw=prepare(a),nextRaw=prepare(b);a.selected.campaign.caps={LTC:'1500',WOW:'15000'};b.selected.campaign.caps={LTC:'1500',WOW:'15000'};b.controller.case.directory='/public/home/Library/Application Support/Smirk-stock-taker-'+b.controller.case.case_id;b.facts.offer.proposal.protocol_version='8';
 const book=budget(t,a);validatePublicStockPlan(a.selected,a.plan,a.controller,null,925,'/public/home',raw);const discovery=a.controller.case.peer_messaging_address;a.controller.case.peer_messaging_address='SyntheticWrongPeerAddressMarker';assert.throws(()=>validatePublicStockPlan(a.selected,a.plan,a.controller,null,925,'/public/home',raw));a.controller.case.peer_messaging_address=discovery;validatePublicStockPlan(a.selected,a.plan,a.controller,null,925,'/public/home',raw);reservePublicStockExposure(book.owner,a.selected,a.controller);const original=structuredClone(a.controller),before=book.bytes();const peer=b.controller.case.peer_messaging_address;b.controller.case.peer_messaging_address=discovery;assert.throws(()=>validatePublicStockPlan(b.selected,b.plan,b.controller,b.facts,1000,'/public/home',nextRaw));b.controller.case.peer_messaging_address=peer;validatePublicStockPlan(b.selected,b.plan,b.controller,b.facts,1000,'/public/home',nextRaw);
 const pending={retired:{prior:[{reference_observation:original.referenceEvidence}]},prior:[original],offerIds:[id(5)],observations:[Buffer.from('changed')]};assert.throws(()=>reservePublicStockExposure(book.owner,b.selected,b.controller,pending,null,null,'/public/home'));assert.deepEqual(book.bytes(),before);pending.observations=[raw];reservePublicStockExposure(book.owner,b.selected,b.controller,pending,null,null,'/public/home');a.accept();const history=completedHistory(b,[a],[book.owner.snapshot()]);
 history.baseline.schema=2;history.baseline.stock.peer=r.peer;history.baseline.prior[0].evidence.reference_observation=a.controller.referenceEvidence;history.inputs[0].referenceEvidence=raw;
 const references=[history.baseline.stock.initial_inventory,history.baseline.quiet_inventory,...Object.keys(history.baseline.prior[0].evidence).sort().map(k=>history.baseline.prior[0].evidence[k])];history.approval.baseline_sha256=hash(publicStockCanonical(history.baseline));history.approval.evidence_sha256=hash(publicStockCanonical(references));
 assert.ok(verifyPublicStockCompletedBudget(b.selected,b.controller,history.baseline,history.approval,history.inputs,1000,'/public/home'));
 history.inputs[0].referenceEvidence=Buffer.from('changed');assert.throws(()=>verifyPublicStockCompletedBudget(b.selected,b.controller,history.baseline,history.approval,history.inputs,1000,'/public/home'));
});
test('completed-history source stays closed and only exact fixed successor references can be selected',()=>{
 const f=fixture(),home='/public/home',root='/public/source';f.plan.completed={source:{path:root+'/scripts/verify-basicswap-public-case-history.py',sha256:h(1)},baseline:{path:home+'/Build/smirk-stock-completed-history-20261109/'+f.controller.case.case_id+'/baseline.json',sha256:h(2)},independentReview:{path:home+'/Build/smirk-stock-completed-history-20261109/'+f.controller.case.case_id+'/independent-review.json',sha256:h(3)}};
 const selection=[{case_id:f.controller.case.case_id,helperSha256:h(1),baselineSha256:h(2),independentReviewSha256:h(3)}];
 assert.throws(()=>selectPublicStockCompletedHistory(null,f.plan,f.controller,home,root));
 assert.equal(selectPublicStockCompletedHistory(selection,f.plan,f.controller,home,root),selection[0]);
 const other=[{...selection[0],case_id:h(4)},{...selection[0],case_id:h(5)}];assert.equal(selectPublicStockCompletedHistory([...selection,...other],f.plan,f.controller,home,root),selection[0]);
 assert.throws(()=>selectPublicStockCompletedHistory([...selection,...other,{...selection[0],case_id:h(6)}],f.plan,f.controller,home,root));
 assert.throws(()=>selectPublicStockCompletedHistory([...selection,selection[0]],f.plan,f.controller,home,root));
 for(const key of ['source','baseline','independentReview']){const old=f.plan.completed[key].sha256;f.plan.completed[key].sha256=h(9);assert.throws(()=>selectPublicStockCompletedHistory(selection,f.plan,f.controller,home,root));f.plan.completed[key].sha256=old;}
 f.plan.retired={};assert.throws(()=>selectPublicStockCompletedHistory(selection,f.plan,f.controller,home,root));
});
test('one genuine book retains all charged rows across three exact completed role baselines',t=>{
 const a=fixture('Maker',false),b=fixture('Taker',true),c=fixture('Maker',true);
 for(const f of [a,b,c])f.selected.campaign.caps={LTC:'1500',WOW:'15000'};
 b.controller.case.case_id=h(9);c.controller.case.case_id=h(8);
 const book=budget(t,a);reservePublicStockExposure(book.owner,a.selected,a.controller);a.accept();const first=book.owner.snapshot();
 const second=completedHistory(b,[a],[first]),proof=second.verify();book.reopen();
 reservePublicStockExposure(book.owner,b.selected,b.controller,null,null,proof);
 const two=book.owner.snapshot();assert.deepEqual(two.reservations.slice(0,first.reservations.length),first.reservations);
 b.controller.action.offer_id=id(7);
 const third=completedHistory(c,[a,b],[first,two]);const last=third.verify();book.reopen();
 reservePublicStockExposure(book.owner,c.selected,c.controller,null,null,last);
 assert.deepEqual(book.owner.snapshot().cumulativeReserved,{LTC:'1500',WOW:'15000'});
 assert.deepEqual(book.owner.snapshot().reservations.slice(0,two.reservations.length),two.reservations);
 assert.throws(()=>reservePublicStockExposure(book.owner,c.selected,c.controller));
});
test('completed baseline mismatches refuse before new reservations or reductions',t=>{
 const a=fixture('Maker',false),b=fixture('Taker',true);b.controller.case.case_id=h(9);
 const book=budget(t,a);reservePublicStockExposure(book.owner,a.selected,a.controller);a.accept();const old=book.owner.snapshot(),before=book.bytes();
 for(const mutate of [x=>x.approval.decision='other',x=>x.approval.evidence_sha256=h(9),x=>x.baseline.successor.case_id=h(8),x=>x.baseline.stock.wow_address_sha256=h(9),x=>x.inputs[0].controller.case.review_id=h(9)]){
  const f=completedHistory(b,[{selected:structuredClone(a.selected),controller:structuredClone(a.controller),plan:structuredClone(a.plan)}],[old]);mutate(f);assert.throws(f.verify);assert.deepEqual(book.bytes(),before);
 }
 const f=completedHistory(b,[a],[old]),proof=f.verify();assert.throws(()=>reservePublicStockExposure(book.owner,b.selected,b.controller,null,null,{...proof}));
 book.owner.recordReportedTransaction(old.reservations.find(row=>row.intent.asset==='LTC').intent.intentId,h(9));
 assert.throws(()=>reservePublicStockExposure(book.owner,b.selected,b.controller,null,null,proof));
 assert.deepEqual(book.owner.snapshot().cumulativeReserved,old.cumulativeReserved);
});

test('completed pre-post proof binds runtime, exact prior identities and derived totals before financial GO',t=>{
 const a=fixture('Maker',false),b=fixture('Taker',true);b.controller.case.case_id=h(9);
 const book=budget(t,a);reservePublicStockExposure(book.owner,a.selected,a.controller);a.accept();
 const f=completedHistory(b,[a],[book.owner.snapshot()]),proof=f.verify(),c=b.controller.case;
 const runtime={schema:1,kind:'ordinary-stock-runtime-owner',case_id:c.case_id,case_sha256:hash(publicStockCanonical({case:c,sources:b.controller.sources})),engine:{pid:c.engine_pid,ppid:120},supervisor:{pid:120},groups:[123],profile_node:{device:'1',inode:'2'},stock_plan_sha256:b.controller.sources.stock_plan_sha256};
 const runtimeRaw=Buffer.from(publicStockCanonical(runtime)),v={schema:1,kind:'ordinary-stock-completed-history-custody',case_id:c.case_id,operation:'take',baseline_sha256:hash(publicStockCanonical(f.baseline)),independent_review_sha256:hash(publicStockCanonical(f.approval)),runtime_sha256:hash(runtimeRaw),snapshot_sha256:h(8),prior_case_ids:[a.controller.case.case_id],prior_offer_ids:[a.controller.action.offer_id],stage:'new_offer',expected_summary:{num_sent_offers:1,num_sent_bids:0,num_recv_bids:1,num_network_offers:1,num_sent_active_offers:0,num_sent_active_bids:0,num_recv_active_bids:0,num_available_bids:0,num_swapping:0,num_watched_outputs:0},financial_authority:false,reservations_released:false};
 const check=()=>verifyPublicStockCompletedCustodyProof(Buffer.from(publicStockCanonical(v)),runtimeRaw,proof,b.controller);check();
 for(const key of ['baseline_sha256','independent_review_sha256','runtime_sha256']){const saved=v[key];v[key]=h(9);assert.throws(check);v[key]=saved;}
 v.expected_summary.num_sent_bids++;assert.throws(check);v.expected_summary.num_sent_bids--;
 v.prior_case_ids=[];assert.throws(check);v.prior_case_ids=[a.controller.case.case_id];
 v.reservations_released=true;assert.throws(check);
});

test('known reported success transactions preserve charges and original caps still refuse a third envelope',t=>{
 const a=fixture('Maker',false),b=fixture('Taker',true),c=fixture('Maker',true);b.controller.case.case_id=h(9);c.controller.case.case_id=h(8);
 const book=budget(t,a),reserved=reservePublicStockExposure(book.owner,a.selected,a.controller);
 for(const row of reserved.rows)book.owner.recordReportedTransaction(row.intentId,row.asset==='LTC'?h(1):h(3));
 a.accept();const first=book.owner.snapshot(),second=completedHistory(b,[a],[first]);
 reservePublicStockExposure(book.owner,b.selected,b.controller,null,null,second.verify());
 const two=book.owner.snapshot();b.controller.action.offer_id=id(7);
 const third=completedHistory(c,[a,b],[first,two]),before=book.bytes();
 assert.throws(()=>reservePublicStockExposure(book.owner,c.selected,c.controller,null,null,third.verify()));
 assert.deepEqual(book.bytes(),before);assert.deepEqual(book.owner.snapshot().cumulativeReserved,{LTC:'1000',WOW:'10000'});
});
test('a known refund transaction is not a completed-success allowance and changes no charge',t=>{
 const a=fixture('Maker',false),b=fixture('Taker',true);b.controller.case.case_id=h(9);
 const book=budget(t,a),reserved=reservePublicStockExposure(book.owner,a.selected,a.controller);
 book.owner.recordReportedTransaction(reserved.rows.find(row=>row.asset==='LTC').intentId,h(9));a.accept();
 const old=book.owner.snapshot(),f=completedHistory(b,[a],[old]);f.baseline.prior[0].transactions.ltc_refund=h(9);f.approval.baseline_sha256=hash(publicStockCanonical(f.baseline));
 const proof=f.verify(),before=book.bytes();
 assert.throws(()=>reservePublicStockExposure(book.owner,b.selected,b.controller,null,null,proof));assert.deepEqual(book.bytes(),before);
});

test('existing pretty receipt bytes decode without rewriting while duplicate keys and malformed data refuse',()=>{
 const value={version:1,snapshot:{z:[1,true,null],a:'public evidence'}},raw=Buffer.from(JSON.stringify(value,null,2)+'\n');
 const before=Buffer.from(raw);assert.deepEqual(decodeReviewedStockEvidence(raw),value);assert.deepEqual(raw,before);
 for(const text of ['{"a":1, "a":2}','{"a":1, "\\u0061":2}','{"a":1} tail','{"n":1e999}','[1,]'])assert.throws(()=>decodeReviewedStockEvidence(Buffer.from(text)));
 assert.throws(()=>decodeReviewedStockEvidence(Buffer.from([0xff])));
});


test('forward maker take checks original offer, role, exact bid body and every source binding',()=>{
 const f=fixture('Taker',false);f.validate();
 for(const mutate of [x=>x.facts.role='reverse-maker-follower',x=>x.facts.phase='awaiting-accept',x=>x.facts.acceptedBid={id28:id(4),frameDigest32:h(4)},x=>x.facts.submittedBid={id28:id(4),eventId32:h(4),frameDigest32:h(4)},x=>x.facts.offer.offerId28=id(4),x=>x.facts.offer.proposal.amount_to='1',x=>x.facts.clientSourceCommit40='c'.repeat(40),x=>x.controller.case.stock_role='Leader']){const g=fixture('Taker',false);mutate(g);assert.throws(g.validate);}
 const body={offer_id:id(5),addr_from:f.controller.case.local_messaging_address,amount_from:'0.00000100',amount_to:'0.00000001000',valid_for_seconds:600},record={schema:1,case_id:f.controller.case.case_id,review_sha256:h(9),operation:'take',path:'/json/bids/new',body,body_sha256:hash(publicStockCanonical(body)),state:'submission_may_occur'};
 const check=()=>verifyPublicStockIntent(Buffer.from(publicStockCanonical(record)),f.controller,h(9));check();
 for(const [key,bad] of [['offer_id',id(4)],['amount_from','0.00000200'],['amount_to','0.00000002000']]){const old=record.body[key];record.body[key]=bad;record.body_sha256=hash(publicStockCanonical(record.body));assert.throws(check);record.body[key]=old;}
});

test('fourth case binds three distinct prior roles while preserving every charged row',t=>{
 const a=fixture('Maker',false),b=fixture('Taker',true),c=fixture('Maker',true),d=fixture('Taker',false);
 for(const f of [a,b,c,d])f.selected.campaign.caps={LTC:'2000',WOW:'20000'};
 b.controller.case.case_id=h(9);c.controller.case.case_id=h(8);d.controller.case.case_id=h(7);
 const book=budget(t,a);reservePublicStockExposure(book.owner,a.selected,a.controller);a.accept();const first=book.owner.snapshot();
 reservePublicStockExposure(book.owner,b.selected,b.controller,null,null,completedHistory(b,[a],[first]).verify());b.controller.action.offer_id=id(7);const two=book.owner.snapshot();
 reservePublicStockExposure(book.owner,c.selected,c.controller,null,null,completedHistory(c,[a,b],[first,two]).verify());c.accept();c.controller.action.offer_id=id(8);c.controller.action.bid_id=id(9);const three=book.owner.snapshot();
 const future=completedHistory(d,[a,b,c],[first,two,three]);const before=book.bytes(),proof=future.verify();assert.deepEqual(book.bytes(),before);
 for(const mutate of [x=>x.baseline.prior[2].offer_id=x.baseline.prior[0].offer_id,x=>x.baseline.prior[2].transactions.wow_lock=x.baseline.prior[0].transactions.wow_lock,x=>x.inputs[2].controller.case.wow_address_sha256=h(9),x=>x.inputs[2].snapshot.reservations[0].intent.amount='1']){
  const previous=[a,b,c].map(x=>({selected:structuredClone(x.selected),controller:structuredClone(x.controller),plan:structuredClone(x.plan)}));const copy=completedHistory(d,previous,[first,two,three].map(x=>structuredClone(x)));mutate(copy);if(copy.baseline!==undefined)copy.approval.baseline_sha256=hash(publicStockCanonical(copy.baseline));
  if(copy.inputs[2].snapshot.reservations[0].intent.amount==='1'){const cp=copy.verify();assert.throws(()=>reservePublicStockExposure(book.owner,d.selected,d.controller,null,null,cp));}else assert.throws(copy.verify);
  assert.deepEqual(book.bytes(),before);
 }
 reservePublicStockExposure(book.owner,d.selected,d.controller,null,null,proof);const after=book.owner.snapshot();
 assert.deepEqual(after.reservations.slice(0,three.reservations.length),three.reservations);assert.deepEqual(after.cumulativeReserved,{LTC:'2000',WOW:'20000'});
});


test('same three-case baseline is read by actual Python history and Node budget owners',t=>{
 const a=fixture('Maker',false),b=fixture('Taker',true),c=fixture('Maker',true),d=fixture('Taker',false);
 for(const f of [a,b,c,d])f.selected.campaign.caps={LTC:'2000',WOW:'20000'};
 b.controller.case.case_id=h(9);c.controller.case.case_id=h(8);d.controller.case.case_id=h(7);
 const book=budget(t,a);reservePublicStockExposure(book.owner,a.selected,a.controller);a.accept();const first=book.owner.snapshot();
 reservePublicStockExposure(book.owner,b.selected,b.controller,null,null,completedHistory(b,[a],[first]).verify());b.controller.action.offer_id=id(7);const two=book.owner.snapshot();
 reservePublicStockExposure(book.owner,c.selected,c.controller,null,null,completedHistory(c,[a,b],[first,two]).verify());c.accept();c.controller.action.offer_id=id(8);c.controller.action.bid_id=id(9);const three=book.owner.snapshot();
 const comparison=completedHistory(d,[a,b,c],[first,two,three]);
 const code=String.raw`import copy, importlib.util, json, pathlib, sys
path=pathlib.Path.cwd()/'scripts/tests/test_basicswap_public_case_history.py'
spec=importlib.util.spec_from_file_location('cross_language_history',path);mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
body=json.load(sys.stdin);body['rows']={name:[] for name in mod.COLUMNS}
for old in body['prior']:
    own=old['stock_side']=='Maker'; rows=body['rows']
    rows['offers'].append(mod.row('offers',offer_id=old['offer_id']))
    rows['xmr_offers'].append(mod.row('xmr_offers',offer_id=old['offer_id']))
    if own: rows['sentoffers'].append(mod.row('sentoffers',offer_id=old['offer_id']))
    rows['bids'].append(mod.row('bids',bid_id=old['bid_id'],offer_id=old['offer_id'],state=8,in_progress=0,amount=int(old['ltc_atoms']),amount_to=int(old['wow_atoms']),was_sent=int(not own),was_received=int(own)))
    rows['xmr_swaps'].append(mod.row('xmr_swaps',bid_id=old['bid_id']))
    rows['transactions'].append(mod.row('transactions',bid_id=old['bid_id'],tx_type=7,txid=old['transactions']['ltc_lock'],vout=0,spend_txid=old['transactions']['ltc_redeem']))
checked=mod.m.validate_candidate(body,mod.COLUMNS,1000)
case=mod.current_case(body,('LtcForWow','Taker','Follower','Leader')); rows,summary,offer,bid=mod.current_rows(body,case,'new_sent_bid')
for row in rows['offers']:
    if row['offer_id']==offer: row['created_at'],row['expire_at']=900,1800
assert mod.m.assert_stage(checked,rows,summary,case,'new_sent_bid',offer,bid,now=1000)['baseline_preserved']
bad=copy.deepcopy(body);bad['rows']['transactions'].append(mod.row('transactions',bid_id='0'*56))
try: mod.m.validate_candidate(bad,mod.COLUMNS,1000)
except mod.m.Refusal: pass
else: raise AssertionError('foreign history accepted')
print(json.dumps(body,separators=(',',':')))
`;
 const run=spawnSync('python3',['-B','-c',code],{input:JSON.stringify(comparison.baseline),encoding:'utf8',maxBuffer:1024*1024,env:{PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(run.status,0,run.stderr);const baseline=JSON.parse(run.stdout);Object.assign(comparison.baseline,baseline);
 comparison.approval.baseline_sha256=hash(publicStockCanonical(comparison.baseline));const before=book.bytes(),proof=comparison.verify();
 reservePublicStockExposure(book.owner,d.selected,d.controller,null,null,proof);
 assert.notDeepEqual(book.bytes(),before);assert.deepEqual(book.owner.snapshot().reservations.slice(0,three.reservations.length),three.reservations);
});


test('native exposure batch is exact across all four cases and preserves stock rows',t=>{
 const f=fixture('Maker',false),b=budget(t,f),roles=['forward-requester-follower','forward-maker-leader','reverse-requester-leader','reverse-maker-follower'];
 const profile={schema:1,kind:'ordinary-native-exposure-profile',nodeSha256:f.selected.nodeSha256,python:f.selected.python,pythonSha256:f.selected.pythonSha256,campaignDirectory:f.selected.campaignDirectory,campaign:f.selected.campaign,clientSourceCommit40:f.selected.clientSourceCommit40,source:f.selected.source,notAfter:4102444800,cases:roles.map((role,i)=>({caseId:h(i+1),role,walletFingerprint:h(5),backendIdentity32:h(6),ltcAddressSha256:h(8),wowAddressSha256:h(9),ltcAtoms:'100',wowAtoms:'1000',ltcFeeCap:'10',wowFeeCap:'100',ltcExposure:'110',wowExposure:'1100'}))};
 const rows=nativePrechargeRows(profile,f.selected);assert.equal(rows.length,8);
 assert.throws(()=>verifyNativePrecharge(b.owner,profile,f.selected,f.controller,null,publicStockCell(f.controller)));
 assert.equal(b.owner.reserveBatch(rows).status,'reserved');
 for(const [index,[side,reverse]] of [['Maker',false],['Taker',false],['Maker',true],['Taker',true]].entries()){
  const candidate=fixture(side,reverse);candidate.controller.case.case_id=h(index+1);
  if(side==='Maker')candidate.accept();
  verifyNativePrecharge(b.owner,profile,candidate.selected,candidate.controller,candidate.facts,publicStockCell(candidate.controller));
 }
 verifyNativePrecharge(b.owner,profile,f.selected,f.controller,null,publicStockCell(f.controller));
 const before=b.owner.snapshot();const captured=reservePublicStockExposure(b.owner,f.selected,f.controller);assert.equal(captured.rows.length,2);
 assert.deepEqual(captured.snapshot.reservations.slice(0,8),before.reservations);
 f.accept();verifyNativePrecharge(b.owner,profile,f.selected,f.controller,f.facts,publicStockCell(f.controller));
 for(const change of [p=>p.cases[0].ltcExposure='111',p=>p.cases[0].ltcFeeCap='0',p=>p.cases[1].wowFeeCap='0',p=>p.cases[0].ltcFeeCap='111',p=>p.cases[1].wowFeeCap='1101',p=>p.cases[0].wowExposure='999',p=>p.cases[1].ltcExposure='99',p=>p.cases[0].ltcAtoms='101',p=>p.cases[0].ltcAddressSha256=h(3),p=>p.cases[0].wowAddressSha256=h(4),p=>p.cases[0].role=roles[1],p=>p.cases[1].caseId=p.cases[0].caseId,p=>p.source={...p.source,productWasmDigest32:h(9)},p=>p.cases[0].walletFingerprint=h(7)]){
  const altered=structuredClone(profile);change(altered);assert.throws(()=>verifyNativePrecharge(b.owner,altered,f.selected,f.controller,f.facts,publicStockCell(f.controller)));
 }
 for(const mutate of [bad=>bad.backendIdentity32=h(9),bad=>bad.clientSourceCommit40='c'.repeat(40),bad=>bad.source.productWasmDigest32=h(9)]){const bad=structuredClone(f.facts);mutate(bad);assert.throws(()=>verifyNativePrecharge(b.owner,profile,f.selected,f.controller,bad,publicStockCell(f.controller)));}
 b.owner.reserve({...rows[0],intentId:'unexpected-extra-native-row',amount:'1'});
 assert.throws(()=>verifyNativePrecharge(b.owner,profile,f.selected,f.controller,f.facts,publicStockCell(f.controller)));
});


test('initial native precharge leaves all four stock ceilings and refuses started cases',()=>{
 const selected={campaign:{caps:{LTC:'1000',WOW:'10000'}},maxExposure:{LTC:'100',WOW:'1000'}};
 const profile={cases:[1,2,3,4].map(n=>({caseId:h(n)}))};
 const snapshot={campaign:selected.campaign,cumulativeReserved:{LTC:'100',WOW:'1000'},reservations:[]};
 const rows=[{asset:'LTC',amount:'100',maxSourceFee:'0'},{asset:'WOW',amount:'1000',maxSourceFee:'0'}];
 checkNativePrechargeCapacity(snapshot,rows,selected,profile);
 const low=structuredClone(selected);low.maxExposure.LTC='201';assert.throws(()=>checkNativePrechargeCapacity(snapshot,rows,low,profile));
 const lowWow=structuredClone(selected);lowWow.campaign.caps.WOW='5999';const matching={...snapshot,campaign:lowWow.campaign};assert.throws(()=>checkNativePrechargeCapacity(matching,rows,lowWow,profile));
 const started={...snapshot,reservations:[{intent:{caseId:h(3)}}]};assert.throws(()=>checkNativePrechargeCapacity(started,rows,selected,profile));
});

test('private Alice P8 precharge selects one reverse requester and preserves cumulative accounting',t=>{
 const f=fixture('Maker',true);f.selected.schema=2;f.selected.reference={id:'modern-0192'};
 f.selected.campaign.caps={LTC:'1000000',WOW:'100000000000'};
 f.selected.maxExposure={LTC:'120000',WOW:'13000000000'};
 const profile={schema:2,kind:'private-alice-p8-native-exposure-profile',nodeSha256:f.selected.nodeSha256,python:f.selected.python,pythonSha256:f.selected.pythonSha256,campaignDirectory:f.selected.campaignDirectory,campaign:f.selected.campaign,clientSourceCommit40:f.selected.clientSourceCommit40,source:f.selected.source,notAfter:4102444800,cases:[{caseId:h(1),role:'reverse-requester-leader',walletFingerprint:h(5),backendIdentity32:h(6),ltcAddressSha256:h(8),wowAddressSha256:h(9),ltcAtoms:'110000',wowAtoms:'11000000000',ltcFeeCap:'10000',wowFeeCap:'2000000000',ltcExposure:'120000',wowExposure:'2000000000'}]};
 const b=budget(t,f),rows=nativePrechargeRows(profile,f.selected),before=b.owner.snapshot();
 assert.deepEqual(new Set(rows.map(row=>row.asset)),new Set(['LTC','WOW']));
 assert(rows.every(row=>row.caseId==='native-'+profile.cases[0].caseId));
 checkNativePrechargeCapacity(before,rows,f.selected,profile);
 assert.equal(b.owner.reserveBatch(rows).status,'reserved');
 assert.equal(b.owner.reserveBatch(rows).status,'reconcile_only');
 assert.deepEqual(b.owner.snapshot().reservations.map(row=>row.intent),rows);
 for(const mutate of [p=>p.cases[0].role='forward-maker-leader',p=>p.cases.push({...p.cases[0],caseId:h(2)}),p=>p.cases[0].ltcAtoms='110001',p=>p.cases[0].wowAtoms='11000000001',p=>p.cases[0].ltcFeeCap='10001',p=>p.cases[0].wowFeeCap='2000000001',p=>p.cases[0].ltcExposure='120001',p=>p.cases[0].wowExposure='2000000001']){
  const bad=structuredClone(profile),bytes=b.bytes();mutate(bad);assert.throws(()=>nativePrechargeRows(bad,f.selected));assert.deepEqual(b.bytes(),bytes);
 }
 const legacy=structuredClone(f.selected);legacy.schema=1;assert.throws(()=>nativePrechargeRows(profile,legacy));
});

function btcFixture(side='Maker',reverse=true){
 const f=fixture(side,reverse),r=STOCK_REFERENCE['modern-0192'];
 f.selected.schema=2;f.selected.pairId='btc-xmr';f.selected.source.algorithmId='BasicSwap/BTC-XMR/leader-settlement/v1';f.selected.feeCaps={utxoFundingAtoms:'10000',privacyDepositAtoms:'100000000',privacySweepAtoms:'100000000'};
 f.selected.campaign.caps={BTC:'1000000',XMR:'10000000000'};f.selected.maxExposure={BTC:'110001',XMR:'1100000001'};
 f.selected.helperSha256=r.configuration.helperSha256;f.selected.reference={id:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,moduleSha256:h(1)};
 f.controller.schema=5;Object.assign(f.controller.case,{pairId:'btc-xmr',direction:reverse?'XmrForBtc':'BtcForXmr',source_commit:r.sourceCommit,protocol:8,peer:r.peer,ltc_atoms:'100001',wow_atoms:'1000000001',ltc_fee_reserve_atoms:'10000',wow_fee_reserve_atoms:'100000000',max_ltc_exposure_atoms:'110001',max_wow_exposure_atoms:'1100000001',...(side==='Maker'?{peer_messaging_address:stockMessagingAddress(r.discoveryPublicKey33,r)}:{})});
 f.controller.sources.helper_sha256=r.configuration.helperSha256;
 Object.assign(f.facts,{direction:f.controller.case.direction,economicAmounts:{ltcAtoms:'100001',wowAtoms:'1000000001'}});
 Object.assign(f.facts.offer.proposal,{protocol_version:'8',coin_from:reverse?'6':'2',coin_to:reverse?'2':'6',amount_from:reverse?'1000000001':'100001',amount_to:reverse?'100001':'1000000001',min_bid_amount:reverse?'1000000001':'100001'});
 if(side==='Taker')f.controller.case.peer_messaging_address=stockMessagingAddress(f.facts.offer.sender33,r);
 const proc=(pid,ppid)=>({pid,uid:501,ruid:501,ppid,started_seconds:10,started_micros:1,executable:'/public/python',executable_sha256:h(1)});
 const row={schema:1,kind:'stock-reference-observation',case32:f.controller.case.case_id,referenceId:'modern-0192',contractSha256:STOCK_REFERENCE_SHA256,stockPlanSha256:f.selected.stockPlanSha256,helperSha256:r.configuration.helperSha256,observerSha256:f.selected.observerSha256,sourceCommit:r.sourceCommit,version:r.version,protocol:r.protocol,peer:r.peer,profileNode:{device:'1',inode:'2'},configurationReceiptSha256:h(2),configurationState:r.configuration.state,configHashes:Object.fromEntries(r.configuration.boundFiles.map(p=>[p,h(3)])),database:{version:r.dbSchema.version,dataVersion:r.dbSchema.dataVersion},engine:proc(123,122),supervisor:proc(122,1),observedAt:900,validUntil:2000,financialAuthority:false};
 const evidence=Buffer.from(publicStockCanonical(row));f.controller.referenceEvidence={path:'/public/home/Build/smirk-stock-reference-evidence/'+f.controller.case.case_id+'.json',sha256:hash(evidence)};
 f.validate=()=>validatePublicStockPlan(f.selected,f.plan,f.controller,f.plan.nativeFacts===null?null:f.facts,1000,'/public/home',evidence);return f;
}
test('explicit BTC/XMR binds modern actual coin IDs and keeps charged rows after acceptance',t=>{
 const f=btcFixture(),b=budget(t,f);f.validate();const captured=reservePublicStockExposure(b.owner,f.selected,f.controller),bytes=b.bytes();
 assert.deepEqual(captured.snapshot.cumulativeReserved,{BTC:'110001',XMR:'1100000001'});assert(captured.rows.every(row=>['BTC','XMR'].includes(row.asset)));b.reopen();assert.deepEqual(b.bytes(),bytes);
 f.accept();f.validate();reservePublicStockExposure(b.owner,f.selected,f.controller);assert.deepEqual(b.bytes(),bytes);
 for(const mutate of [f=>f.selected.source.algorithmId='BasicSwap/LTC-WOW/leader-settlement/v1',f=>f.controller.case.direction='WowForLtc',f=>f.facts.offer.proposal.coin_from='9',f=>delete f.controller.case.pairId,f=>f.selected.campaign.caps.LTC='1',f=>f.selected.feeCaps.privacyDepositAtoms='100000001',f=>f.controller.case.wow_fee_reserve_atoms='100000001']){const bad=btcFixture();bad.accept();mutate(bad);assert.throws(bad.validate);assert.deepEqual(b.bytes(),bytes);}
 for(const direction of [false,true])for(const side of ['Maker','Taker']){const g=btcFixture(side,direction);if(side==='Maker')g.accept();g.validate();}
});
test('canonical stock rows apply each limit to its named BTC or XMR fee',()=>{
 const canonicalRoundTrip=value=>decodePublicStockJson(Buffer.from(publicStockCanonical(value)));
 const btc=btcFixture();
 btc.selected.feeCaps=canonicalRoundTrip(btc.selected.feeCaps);
 assert.equal(btc.validate().role,'reverse-requester-leader');
 const legacy=fixture();
 Object.assign(legacy.selected,canonicalRoundTrip(legacy.selected));
 assert.equal(legacy.validate().role,'reverse-requester-leader');

 for(const privacy of ['privacyDepositAtoms','privacySweepAtoms']){
  const changed=btcFixture();
  const fees=changed.selected.feeCaps;
  [fees.utxoFundingAtoms,fees[privacy]]=[fees[privacy],fees.utxoFundingAtoms];
  changed.selected.feeCaps=canonicalRoundTrip(fees);
  assert.throws(changed.validate,error=>publicStockCause(error)==='public-stock-reviewed-fee-cap');
 }
});

test('BTC native precharge uses independent reviewed maxima and real BTC/XMR asset names',t=>{
 const f=btcFixture(),p={schema:2,kind:'private-p8-native-exposure-profile',pairId:'btc-xmr',nodeSha256:f.selected.nodeSha256,python:f.selected.python,pythonSha256:f.selected.pythonSha256,campaignDirectory:f.selected.campaignDirectory,campaign:f.selected.campaign,clientSourceCommit40:f.selected.clientSourceCommit40,source:f.selected.source,notAfter:4102444800,cases:[{caseId:h(1),role:'reverse-requester-leader',walletFingerprint:h(5),backendIdentity32:h(6),ltcAddressSha256:h(8),wowAddressSha256:h(9),ltcAtoms:'100001',wowAtoms:'1000000001',ltcFeeCap:'10000',wowFeeCap:'100000000',ltcExposure:'110001',wowExposure:'100000000'}]};
 const b=budget(t,f),rows=nativePrechargeRows(p,f.selected);checkNativePrechargeCapacity(b.owner.snapshot(),rows,f.selected,p);b.owner.reserveBatch(rows);const bytes=b.bytes();assert.equal(b.owner.reserveBatch(rows).status,'reconcile_only');assert.deepEqual(b.bytes(),bytes);assert.deepEqual(new Set(rows.map(r=>r.asset)),new Set(['BTC','XMR']));
 for(const change of [p=>p.kind='private-alice-p8-native-exposure-profile',p=>p.pairId='ltc-wow',p=>p.cases[0].ltcAtoms='110001',p=>p.cases[0].wowAtoms='11000000000',p=>p.cases[0].wowFeeCap='100000001']){const bad=structuredClone(p);change(bad);assert.throws(()=>nativePrechargeRows(bad,f.selected));assert.deepEqual(b.bytes(),bytes);}
 for(const pairId of ['btc-wow','ltc-xmr','__proto__',null])assert.throws(()=>publicStockPair(pairId));
});
test('actual Python controllers map BTC/XMR normal terms, wallet precision and unverified status',()=>{
 const program=`import importlib.util, json, time
from pathlib import Path
p=Path('scripts/control-basicswap-stock-taker.py').resolve()
spec=importlib.util.spec_from_file_location('stock',p);t=importlib.util.module_from_spec(spec);spec.loader.exec_module(t);m=t.m
c={'pairId':'btc-xmr','direction':'XmrForBtc','ltc_atoms':'100000','wow_atoms':'1000000000','ltc_fee_rate':'1000','wow_fee_rate':'2000','max_ltc_fee_rate':'1000','max_wow_fee_rate':'2000','local_messaging_address':'Local','peer_messaging_address':'Remote','offer_ttl_secs':600,'lock_secs':7200,'valid_until':int(time.time())+3600,'case_id':'1'*64,'source_commit':m.modern_reference().reference()['sourceCommit'],'protocol':8,'stock_role':'Follower','max_ltc_exposure_atoms':'110000','max_wow_exposure_atoms':'1100000000','ltc_fee_reserve_atoms':'10000','wow_fee_reserve_atoms':'100000000'}
assert m.public_mapping(c)[2:]==(6,2,'Monero','Bitcoin',12,8,True)
body=m.offer_body(c,int(time.time()));assert body['coin_from']==6 and body['coin_to']==2 and body['amt_from']=='0.001000000000' and body['amt_to']=='0.00100000'
w=t.public_wallet_projection({'balance':'0.001000000001','unconfirmed':'0.000000000000','expected_seed':True,'blocks':100,'wallet_blocks':100,'deposit_address':'public'},'XMR',12);assert w['balance_native']=='1000000001'
a={'operation':'accept','offer_id':'a'*56,'bid_id':'b'*56};review={'case':c,'action':a}
raw={'offer_id':'a'*56,'coin_from':'Monero','coin_to':'Bitcoin','addr_from':'Remote','message_nets':'nostr','amt_from':'0.001000000000','amt_to':'0.00100000','was_received':True,'was_sent':None,'reverse_bid':True,'bid_state_ind':11}
v=t.public_bid_status(raw,review,'b'*56,int(time.time()),'Remote');assert v['confirmationDepth'] is None and v['privacyLockObserved'] and not v['settlementVerified']
for key,value in [('coin_from','Wownero'),('offer_id','c'*56),('bid_state_ind',19),('amt_from','0.001000000001')]:
 bad=dict(raw);bad[key]=value
 try:t.public_bid_status(bad,review,'b'*56,int(time.time()),'Remote')
 except t.Refusal:pass
 else:raise AssertionError('foreign or failed status admitted')
assert m.allowed('GET','/json/wallets/BTC') and m.allowed('GET','/json/wallets/XMR') and not m.allowed('POST','/json/wallets/BTC')
class Checked(Exception):pass
from types import SimpleNamespace
def stopped():raise Checked()
for direction,amount_from,amount_to in [('BtcForXmr','0.00100000','0.001000000001'),('XmrForBtc','0.001000000001','0.00100000')]:
 body={'offer_id':'a'*56,'addr_from':'A'*34,'amount_from':amount_from,'amount_to':amount_to,'valid_for_seconds':600}
 try:t.post_bid(None,None,SimpleNamespace(check=lambda:1),body,stopped,direction)
 except Checked:pass
 else:raise AssertionError('did not reach existing pretransport owner boundary')
`;
 const result=spawnSync('python3',['-B','-c',program],{cwd:new URL('../../..',import.meta.url),encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:10000});assert.equal(result.status,0,result.stderr);
});

test('Debian BTC/XMR stock evidence binds the original inventory and the exact authenticated check', t => {
 const f = btcFixture();
 const c = f.controller.case;
 const baseline = '56e706bcc1a7c5a9cb014c57cfe84913d2f75ee43686f5893fbe57b85f263a9e';
 f.selected.stockPlanSha256 = baseline;
 f.controller.sources.stock_plan_sha256 = baseline;
 const proof = {schema:1, kind:'debian-btc-xmr-stock-preflight', pairId:'btc-xmr',
  sourceCommit:'a'.repeat(40), originalInventorySha256:baseline, enginePid:c.engine_pid,
  engineStartTicks:123, acceptedSocketVerified:true, makerPublishReadiness:true,
  observedAt:900, financialAuthority:false};
 const reference = STOCK_REFERENCE['modern-0192'];
 const evidence = {schema:1, kind:'stock-reference-observation', platform:'debian-stock-peer',
  case32:c.case_id, sourceCommit:reference.sourceCommit, version:reference.version,
  protocol:reference.protocol, peer:reference.peer, stockPlanSha256:baseline,
  observedAt:900, validUntil:c.valid_until, preflight:proof, financialAuthority:false};
 f.selected.debianPreflightSha256 = hash(publicStockCanonical(proof));
 const validate = () => {
  const raw = Buffer.from(publicStockCanonical(evidence));
  f.controller.referenceEvidence.sha256 = hash(raw);
  return validatePublicStockPlan(f.selected,f.plan,f.controller,null,1000,'/public/home',raw);
 };
 validate();
 const book = budget(t,f);
 const exposure = reservePublicStockExposure(book.owner,f.selected,f.controller);
 assert.equal(exposure.snapshot.cumulativeReserved.XMR,'1100000001');
 for (const [target,key,unexpected] of [[proof,'engineStartTicks',124],[proof,'acceptedSocketVerified',false],
  [evidence,'case32',h(9)],[evidence,'validUntil',999],[evidence,'financialAuthority',true]]) {
  const previous = target[key]; target[key] = unexpected;
  assert.throws(validate); target[key] = previous;
 }
 delete f.selected.debianPreflightSha256;
 assert.throws(validate);
});

test('only the proven Debian BTC/XMR successor has a larger stock fee; Bob keeps his sweep ceiling', t => {
 const f=btcFixture(),c=f.controller.case;
 const prior='d92ffdbe81f9376d4c85c92c904345d206232451c3d80373951d642db3b61a0d';
 const inventory='56e706bcc1a7c5a9cb014c57cfe84913d2f75ee43686f5893fbe57b85f263a9e';
 const home='/public/home',owners=path.join(home,'Library/Application Support');
 const books=path.join(owners,'Smirk-controlled-funding');
 const newName='btc-xmr-'+c.case_id.slice(0,12);
 const files={
  checkpoint:path.join(books,'btc-xmr-d92ffdbe81f9','checkpoint.json'),
  macIntent:path.join(owners,'Smirk-stock-maker-'+prior,'publish.intent.json'),
  debianIntent:path.join(home,'Build','debian-publish.intent.json'),
  refusal:path.join(home,'Build','debian-refusal.json'),
 };
 Object.assign(f.selected,{
  campaignDirectory:path.join(books,newName),
  campaign:{campaignId:'smirk-'+newName,reviewDigest:h(8),network:'mainnet',caps:{BTC:'220002',XMR:'1350000001'}},
  stockPlanSha256:inventory,maxExposure:{BTC:'110001',XMR:'1250000001'},
  feeCaps:{utxoFundingAtoms:'10000',privacyDepositAtoms:'250000000',privacySweepAtoms:'100000000'},
 });
 Object.assign(c,{wow_fee_reserve_atoms:'250000000',max_wow_exposure_atoms:'1250000001'});
 f.controller.sources.stock_plan_sha256=inventory;
 const reference=STOCK_REFERENCE['modern-0192'];
 const proof={schema:1,kind:'debian-btc-xmr-stock-preflight',pairId:'btc-xmr',
  sourceCommit:'a'.repeat(40),originalInventorySha256:inventory,enginePid:c.engine_pid,
  engineStartTicks:123,acceptedSocketVerified:true,makerPublishReadiness:true,
  observedAt:900,financialAuthority:false,lockCapacity:{balanceAtoms:'1250000001',
   maxLockAmountAtoms:'1072790001',principalAtoms:'1000000001',feeCeilingAtoms:'250000000',
   topupAckSha256:h(6),predecessorCase32:prior}};
 const observation={schema:1,kind:'stock-reference-observation',platform:'debian-stock-peer',
  case32:c.case_id,sourceCommit:reference.sourceCommit,version:reference.version,
  protocol:reference.protocol,peer:reference.peer,stockPlanSha256:inventory,
  observedAt:900,validUntil:c.valid_until,preflight:proof,financialAuthority:false};
 const checkpoint={version:1,campaign:{campaignId:'smirk-btc-xmr-d92ffdbe81f9',reviewDigest:h(5),
  network:'mainnet',caps:{BTC:'220002',XMR:'1200000001'}},reservations:[
   ['native','BTC','110001'],['native','XMR','100000000'],
   ['stock','BTC','110001'],['stock','XMR','1100000001'],
  ].map(([role,asset,amount])=>({reportedTransactionId:null,intent:{
   intentId:role+'-'+prior+'-'+asset,caseId:(role==='native'?'native-':'')+prior,asset,amount,
   maxSourceFee:'0',sourceWalletScope:asset+':'+h(3),backend:role+':'+(role==='stock'?inventory:h(4)),
   targetIdentity:role+'-case:'+prior}}))};
 const body={coin_from:6,coin_to:2};
 const macIntent={schema:1,case_sha256:h(1),operation:'publish',path:'/json/offers/new',body,
  body_sha256:hash(publicStockCanonical(body)),review_sha256:h(3),state:'submission_may_occur'};
 const debianIntent={...macIntent,case_sha256:h(2),body:{...body}};
 const refusal={schema:1,kind:'debian-btc-xmr-stock-publication-refused',case32:prior,
  sourceCommit:'448bf30aebefe396c9182f6ef8aaf8b8d8267c12',macIntentSha256:null,debianIntentSha256:null,
  originalInventorySha256:inventory,observedAt:890,balanceAtoms:'1100000001',principalAtoms:'1000000001',
  requiredFeeAtoms:'177210000',shortfallAtoms:'77210000',counts:{offers:0,bids:0,transactions:0},
  macOwnerRetired:true,debianOwnerRetired:true,financialAuthority:false};
 const encode=value=>Buffer.from(publicStockCanonical(value));
 const prepare=()=>{
  f.selected.debianPreflightSha256=hash(encode(proof));
  const current=encode(observation);
  f.controller.referenceEvidence.sha256=hash(current);
  const retained={checkpoint:encode(checkpoint),macIntent:encode(macIntent),debianIntent:encode(debianIntent)};
  refusal.macIntentSha256=hash(retained.macIntent);
  refusal.debianIntentSha256=hash(retained.debianIntent);
  retained.refusal=encode(refusal);
  f.selected.failedDebianPredecessor={case32:c.case_id,evidence:Object.fromEntries(
   Object.entries(retained).map(([key,value])=>[key,{path:files[key],sha256:hash(value)}]))};
  return {current,retained};
 };
 const validate=()=>{
  const {current,retained}=prepare();
  return validatePublicStockPlan(f.selected,f.plan,f.controller,null,1000,home,current,retained);
 };
 validate();
 const book=budget(t,f);
 const exposure=reservePublicStockExposure(book.owner,f.selected,f.controller);
 assert.equal(exposure.snapshot.cumulativeReserved.XMR,'1250000001');
 const p={schema:2,kind:'private-p8-native-exposure-profile',pairId:'btc-xmr',
  nodeSha256:f.selected.nodeSha256,python:f.selected.python,pythonSha256:f.selected.pythonSha256,
  campaignDirectory:f.selected.campaignDirectory,campaign:f.selected.campaign,
  clientSourceCommit40:f.selected.clientSourceCommit40,source:f.selected.source,notAfter:2000,
  campaignBaseline:{path:'/public/home/Build/empty.json',sha256:h(6)},oldCampaignIntentIds:[],
  cases:[{caseId:c.case_id,role:'reverse-requester-leader',walletFingerprint:h(5),backendIdentity32:h(6),
   ltcAddressSha256:h(8),wowAddressSha256:h(9),ltcAtoms:'100001',wowAtoms:'1000000001',ltcFeeCap:'10000',
   wowFeeCap:'100000000',ltcExposure:'110001',wowExposure:'100000000'}]};
 assert.equal(nativePrechargeRows(p,f.selected).find(row=>row.asset==='XMR').amount,'100000000');
 for(const [target,key,bad] of [[checkpoint.reservations[3].intent,'amount','0'],
  [debianIntent,'review_sha256',h(4)],[refusal,'debianOwnerRetired',false],[refusal.counts,'offers',1],
  [refusal,'observedAt',901],[proof.lockCapacity,'maxLockAmountAtoms','1000000000'],
  [f.selected.feeCaps,'privacySweepAtoms','250000000']]){
  const value=target[key];
  target[key]=bad;
  assert.throws(validate);
  target[key]=value;
 }
 const {current}=prepare();
 assert.throws(()=>validatePublicStockPlan(f.selected,f.plan,f.controller,null,1000,home,current));
 delete f.selected.failedDebianPredecessor;
 assert.throws(()=>validatePublicStockPlan(f.selected,f.plan,f.controller,null,1000,home,current),
  error=>publicStockCause(error)==='public-stock-reviewed-fee-cap');
});

test('successive unfunded predecessors keep distinct acknowledgements, terminal snapshots, and reservations',()=>{
 const f=fixture(),r=STOCK_REFERENCE['modern-0192'];
 const active={...f.controller,schema:5,referenceEvidence:{path:'/public/ref',sha256:h(7)},
   case:{...f.controller.case,case_id:h(1),pairId:'ltc-wow',source_commit:r.sourceCommit,protocol:8,peer:r.peer}};
 const refunded={...active,case:{...active.case,case_id:h(2)}};
 const old={...active,case:{...active.case,case_id:h(3)}};
 const encode=value=>Buffer.from(publicStockCanonical(value));
 const line=value=>Buffer.concat([encode(value),Buffer.from('\n')]);
 const ref=(name,bytes)=>({path:'/public/'+name,sha256:hash(bytes)});
 const refs=rows=>Object.fromEntries(Object.entries(rows).map(([name,bytes])=>[name,ref(name,bytes)]));
 const rowsFor=({case:c})=>['LTC','WOW'].map(asset=>({intent:{intentId:'stock-'+c.case_id+'-'+asset,caseId:c.case_id,asset,
    amount:c['max_'+asset.toLowerCase()+'_exposure_atoms'],maxSourceFee:'0',sourceWalletScope:asset+':'+c[asset.toLowerCase()+'_address_sha256'],
    backend:'stock:'+f.selected.stockPlanSha256,targetIdentity:'stock-case:'+c.case_id},reportedTransactionId:null}));
 const rowsRefund=rowsFor(refunded),rowsOld=rowsFor(old),snapshot={reservations:[...rowsRefund,...rowsOld]};
 const ack=(c,operation,offer,bid)=>encode({schema:1,operation,offer_id:offer,case_sha256:hash(encode(publicStockCaseBinding(c))),
   state:'unverified_stock_acknowledgement',...(bid?{bid_id:bid}:{})});
 const refundData={controller:encode(refunded),published:ack(refunded,'publish',id(1)),accepted:ack(refunded,'accept',id(1),id(2)),
   funded:line({schema:1,case32:h(2),pairId:'ltc-wow',stockAcceptObserved:true,fundingUiObserved:true,browserRetired:true,fundingPrincipalAtoms:'100'}),
   refund:line({schema:1,case32:h(2),exactStockLockJoined:true,refundSpend:'exact-wire-observed',chainHeight:20,confirmations:6,outputAtoms:99,financialAuthority:false})};
 const refundProof=provePrivateP8RefundedStockCase(snapshot,f.selected,active,{case32:h(2),offerId28:id(1),bidId28:id(2),
   reservationsSha256:hash(encode(rowsRefund)),evidence:refs(refundData)},refundData);
 const body={accept:true},caseDigest=hash(encode(publicStockCaseBinding(old))),terminalSnapshot={offerCount:3,bidCount:5,transactionCount:1,sha256:h(9)};
 const acceptIntent=encode({schema:1,operation:'accept',case_sha256:caseDigest,review_sha256:h(8),path:'/json/bids/'+id(4),body,
   body_sha256:hash(encode(body)),state:'submission_may_occur'});
 const actualFacts=encode({offer:{offerId28:id(3)},submittedBid:{id28:id(4)}});
 const acceptReadback=line({case32:h(3),stockBidState:30,sameAuthenticatedReceivedBid:true,stockAcceptReceipt:false,acceptMessageCount:5,exactBidTransactions:0,
   acceptIntentSha256:hash(acceptIntent),actualNativeFactsSha256:hash(actualFacts),expectedAbandonedRowSha256:h(5)});
 const nativeRetirement=line({case32:h(3),browserNormalExit:true,ownerLockAbsent:true,profileBrowserAbsent:true,nativeFundingIntentAbsent:true,originalRunnerRestored:true,
   actualNativeFactsSha256:hash(Buffer.concat([actualFacts,Buffer.from('\n')])),financialAuthority:false});
 const abandoned=encode({schema:1,case32:h(3),bidState:22,terminalBidObserved:true,noOnChainEffects:true,actualBidRowSha256:h(5),
   acceptReadbackSha256:hash(acceptReadback),nativeRetirementSha256:hash(nativeRetirement),acceptIntentSha256:hash(acceptIntent),financialAuthority:false});
 const expiry={schema:1,ok:true,case32:h(3),noOnChainEffects:true,kind:'ltc-wow-accepted-unfunded-case-expired',financialAuthority:false,
   nativeRetirementSha256:hash(nativeRetirement),acceptReadbackSha256:hash(acceptReadback),abandonmentReceiptSha256:hash(abandoned),bidRowSha256:h(5),
   offerExpiredAt:900,observedAt:901,offerRowSha256:h(6),terminalSnapshot};
 const evidence={controller:encode(old),published:ack(old,'publish',id(3)),acceptIntent,actualFacts,acceptReadback,nativeRetirement,abandoned,expiredOffer:line(expiry)};
 const verify=(values=evidence,currentSnapshot=terminalSnapshot)=>provePrivateP8UnfundedStockCase(snapshot,f.selected,active,{schema:1,case32:h(3),
   offerId28:id(3),bidId28:id(4),reservationsSha256:hash(encode(rowsOld)),evidence:refs(values)},values,refundProof,currentSnapshot,1000);
 assert.deepEqual(verify(),{case32:h(1),retainedCase32:h(2),retainedUnfundedCase32:h(3)});
 assert.equal(snapshot.reservations.length,4);
 assert.throws(()=>verify({...evidence,expiredOffer:line({...expiry,offerExpiredAt:902})}));
 assert.throws(()=>verify({...evidence,expiredOffer:line({...expiry,bidRowSha256:h(6)})}));
 assert.throws(()=>verify({...evidence,actualFacts:encode({offer:{offerId28:id(3)},submittedBid:{id28:id(5)}})}));
 assert.throws(()=>verify(evidence,{...terminalSnapshot,bidCount:6}));

 const next={...active,case:{...active.case,case_id:h(4)}};
 const nextRows=rowsFor(next),nextSnapshot={reservations:[...snapshot.reservations,...nextRows]};
 const nextTerminal={offerCount:4,bidCount:6,transactionCount:1,sha256:h('a')};
 const nextAck=ack(next,'accept',id(5),id(6));
 const nextIntent=encode({...decodePublicStockJson(acceptIntent),case_sha256:hash(encode(publicStockCaseBinding(next))),path:'/json/bids/'+id(6)});
 const nextFacts=encode({offer:{offerId28:id(5)},submittedBid:{id28:id(6)}});
 const nextReadback=line({...decodeReviewedStockEvidence(acceptReadback),case32:h(4),stockAcceptReceipt:true,
   acceptIntentSha256:hash(nextIntent),actualNativeFactsSha256:hash(nextFacts),expectedAbandonedRowSha256:h('b'),
   ackSha256:hash(nextAck),stockSwapping:0,watchedOutputs:0});
 const nextNative=line({...decodeReviewedStockEvidence(nativeRetirement),case32:h(4),
   actualNativeFactsSha256:hash(Buffer.concat([nextFacts,Buffer.from('\n')])),nativeUnsignedReservationRetained:true});
 const nextAbandoned=encode({...decodePublicStockJson(abandoned),case32:h(4),actualBidRowSha256:h('b'),
   acceptIntentSha256:hash(nextIntent),acceptReadbackSha256:hash(nextReadback),nativeRetirementSha256:hash(nextNative)});
 const nextExpiry={...expiry,case32:h(4),offerExpiredAt:950,observedAt:951,offerRowSha256:h('c'),bidRowSha256:h('b'),
   acceptReadbackSha256:hash(nextReadback),nativeRetirementSha256:hash(nextNative),abandonmentReceiptSha256:hash(nextAbandoned),
   stockAcceptAckSha256:hash(nextAck),priorTerminalSnapshot:terminalSnapshot,terminalSnapshot:nextTerminal};
 const nextEvidence={controller:encode(next),published:ack(next,'publish',id(5)),acceptIntent:nextIntent,actualFacts:nextFacts,
   acceptReadback:nextReadback,nativeRetirement:nextNative,abandoned:nextAbandoned,expiredOffer:line(nextExpiry),acceptAck:nextAck};
 const first=verify();
 const verifyNext=(values=nextEvidence,earlier=first,priorTerminalSnapshot=terminalSnapshot,currentSnapshot=nextTerminal)=>
   provePrivateP8UnfundedStockCase(nextSnapshot,f.selected,active,{schema:1,case32:h(4),offerId28:id(5),bidId28:id(6),
     reservationsSha256:hash(encode(nextRows)),evidence:refs(values),priorTerminalSnapshot},values,earlier,currentSnapshot,1000);
 const final=verifyNext();
 assert.deepEqual(final,{...first,retainedSuccessorUnfundedCase32:h(4)});
 assert.deepEqual(nextSnapshot.reservations,[...rowsRefund,...rowsOld,...nextRows]);
 assert.throws(()=>verifyNext(nextEvidence,refundProof));
 assert.throws(()=>verifyNext(nextEvidence,final));
 assert.throws(()=>verifyNext(nextEvidence,first,nextTerminal));
 assert.throws(()=>verifyNext(nextEvidence,first,terminalSnapshot,terminalSnapshot));
 assert.throws(()=>verifyNext({...nextEvidence,acceptAck:ack(next,'accept',id(5),id(4))}));
 assert.throws(()=>verifyNext({...nextEvidence,expiredOffer:line({...nextExpiry,priorTerminalSnapshot:nextTerminal})}));
 assert.throws(()=>verifyNext({...nextEvidence,expiredOffer:line({...nextExpiry,observedAt:850,offerExpiredAt:849})}));
 assert.throws(()=>verifyNext({...nextEvidence,expiredOffer:line({...nextExpiry,terminalSnapshot:{...nextTerminal,transactionCount:2}})},
   first,terminalSnapshot,{...nextTerminal,transactionCount:2}));
});

test('ac2 retained incoming observation joins both clocks, the previous original history and each unchanged lock',()=>{
 const case32=h(8),previousSnapshot={
  "bidCount": 7,
  "offerCount": 5,
  "refundedBidId28": "000000006b03e0bd6dd555c585e9520fa9a07bbee7aa0be25ed17282",
  "refundedOfferId28": "000000006b03b13453f1c472fa67489554d5bb30cc44f4805920a15b",
  "retainedUnsignedBidId28": "000000006b04d9aedcf6964757d0073bcdb1e662e2bd642202997662",
  "retainedUnsignedLockRowSha256": "9ba982d3238aab51f1b8c09e6c9c5cf6369550685cfa742235a71b24c33ad9bf",
  "sha256": "86adcb94f73830c4d8cc7f5f1052659f224dae55d91851e2af91955e68581be5",
  "transactionCount": 2
};
 // Model the observer's output in memory. A future protected admission must bind the actual observed bytes.
 const terminalSnapshot={...previousSnapshot,offerCount:6,bidCount:8,sha256:h(7)};
 const quiet={case32,device:16777233,inode:377128465,terminalSnapshot};
 const at=1795579761;
 const row={schema:1,kind:'ltc-wow-ac2-original-incoming-bid-and-offer-expired',
  case32:'ac2dc5f5a9ce9aac5c3df0d0cca01b3a6c7aa358f8fca132342ab4e7eb8f8a5c',observedAt:at,
  offerExpiredAt:at-1,bidExpiredAt:at-30,offerState:4,bidState:31,device:quiet.device,inode:quiet.inode,
  previousSnapshot,terminalSnapshot,retainedReservations:36,acceptPostDispatched:false,stockTransactionsAdded:0,financialAuthority:false,
retirementSha256:'3bfeed72b15af417ad4a2fa3d186d562bad7041a66658321f1fee446a1c73b02',
 stockState3Sha256:'065e3d84bac8655f1927e157d2f54ea1feff5606232a70308c40fbb9ea3d2af3',
 guardReadbackSha256:'97173ea344070be6634b62702bdd4797f33da3204217624c890408964d095e65',
 originalFactsSha256:'fb5b9600c3d05d4e846471a0a446884195792ee678e2811f279801afbced2816',
 signedOfferSha256:'cb62def2204cf15ae4bc0f3df7cd19b9579a7d52e5fd30f9886d42da59de08a2',
 retainedCheckpointSha256:'2c87b5192ac86399b3b6742a759508765fe62ad418cac9e777ebfc8b03d8a7dd',
 };
 const read=(row,expected=quiet,clock=at)=>{
  const raw=Buffer.from(JSON.stringify(row)+'\n');
  return readPrivateP8RetainedAc2({schema:1,kind:'ltc-wow-retained-ac2-incoming',case32,expiry:{path:'/fixture/expiry',sha256:hash(raw)}},raw,case32,expected,clock);
 };
 const observed=read(row);
 assert.equal(observed.case32,case32);
 assert.throws(()=>provePrivateP8RetainedAc2({},case32,{case32},observed));
 for(const bad of [{bidState:3},{offerState:1},{observedAt:at-2},{bidExpiredAt:at},
   {previousSnapshot:{...previousSnapshot,refundedBidId28:id(5)}},{retirementSha256:h(4)},{acceptPostDispatched:true},
   {stockTransactionsAdded:1},{financialAuthority:true}])assert.throws(()=>read({...row,...bad}));
 assert.throws(()=>read(row,{...quiet,inode:quiet.inode+1}));
 assert.throws(()=>read(row,quiet,at-1));
 const changed={...terminalSnapshot,retainedUnsignedLockRowSha256:h(3)};
 assert.throws(()=>read({...row,terminalSnapshot:changed},{...quiet,terminalSnapshot:changed}));
 assert.throws(()=>inspectPrivateP8Ac2Checkpoint({reservations:[]},case32));
});

test('C8 stock retention refuses incomplete evidence and caller-minted accounting proofs',()=>{
 const case32=h(2),empty=Buffer.from('{}'),evidence=Object.fromEntries(
  ['controller','facts','signedOffer','terminal','expiry'].map(key=>[key,empty]));
 const admission={schema:1,kind:'ltc-wow-retained-c8-accepted-unfunded',case32,
  evidence:Object.fromEntries(Object.keys(evidence).map(key=>[key,{path:'/fixture/'+key,sha256:hash(empty)}]))};
 assert.throws(()=>readPrivateP8RetainedC8(admission,evidence,case32,{case32},1795590715),
  error=>publicStockCause(error)==='private-p8-c8-exact-predecessor');
 const snapshot={reservations:[]},forged={case32};
 assert.throws(()=>inspectPrivateP8C8Checkpoint(snapshot,forged),error=>publicStockCause(error)==='private-p8-c8-stock-proof');
 assert.throws(()=>inspectPrivateP8Ac2Checkpoint(snapshot,case32,forged),error=>publicStockCause(error)==='private-p8-c8-stock-proof');
});
