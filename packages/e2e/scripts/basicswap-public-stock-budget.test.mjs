import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';
import {MainnetCampaignBudget} from '../fixtures/basicswap-mainnet-budget.mjs';
import {decodePublicStockJson,validatePublicStockPlan,reservePublicStockExposure,checkPublicStockExposure,verifyPublicStockIntent,verifyPublicStockCustodyProof,publicStockCanonical,publicStockCause,validatePublicStockInventory,compareForwardFollowerClaim,validatePublicStockCredit,verifyPublicStockCreditResult} from './basicswap-public-stock-budget.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex'),h=n=>String(n).repeat(64),id=n=>String(n).repeat(56);
function fixture(side='Maker',reverse=true){
 const source={algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1',sourceCommit40:'a'.repeat(40),nativeInputsDigest32:h(1),productWasmDigest32:h(2),productGlueDigest32:h(3),walletWasmDigest32:h(4)};
 const selected={schema:1,kind:'ordinary-stock-owner-profile',nodeSha256:h(1),python:'/public/python',pythonSha256:h(2),childSha256:h(3),makerSha256:h(4),observerSha256:h(5),helperSha256:h(6),stockPlanSha256:h(7),budgetModuleSha256:h(8),comparisonModuleSha256:h(9),campaignDirectory:'/public/campaign',campaign:{campaignId:'public-campaign',reviewDigest:h(8),network:'mainnet',caps:{LTC:'1000',WOW:'10000'}},maxExposure:{LTC:'500',WOW:'5000'},clientSourceCommit40:'b'.repeat(40),source};
 const role=side==='Maker'?(reverse?'Follower':'Leader'):'Leader';
 const c={case_id:h(1),review_id:h(2),source_commit:'277b46b0278f1cc76199f7e847988647a1b36e38',peer:'peer-b',engine_pid:123,valid_until:2000,directory:'/public/home/Library/Application Support/Smirk-stock-'+side.toLowerCase()+'-'+h(1),direction:reverse?'WowForLtc':'LtcForWow',stock_side:side,stock_role:role,native_role:role==='Leader'?'Follower':'Leader',network:'mainnet',protocol:7,ltc_atoms:'100',wow_atoms:'1000',ltc_fee_reserve_atoms:'10',wow_fee_reserve_atoms:'100',max_ltc_exposure_atoms:'500',max_wow_exposure_atoms:'5000',ltc_address_sha256:h(3),wow_address_sha256:h(4),local_messaging_address:'PublicLocalMessagingAddressMarker1',peer_messaging_address:'PublicPeerMessagingAddressMarker1',ltc_fee_rate:'2',wow_fee_rate:'3',max_ltc_fee_rate:'2',max_wow_fee_rate:'3',offer_ttl_secs:600,lock_secs:7200};
 const sources={self_sha256:side==='Maker'?selected.makerSha256:selected.childSha256,observer_path:'/public/observer',observer_sha256:selected.observerSha256,helper_path:'/public/helper',helper_sha256:selected.helperSha256,stock_plan_path:'/public/plan',stock_plan_sha256:selected.stockPlanSha256};
 const controller={schema:4,sources,case:c,action:side==='Maker'?{operation:'publish'}:{operation:'take',offer_id:id(5)}};
 const plan={schema:3,kind:'ordinary-stock-operation',controller:{path:'/public/controller',sha256:h(9)},nativeFacts:null,valid_until:2000};
 const proposal={protocol_version:'7',coin_from:reverse?'9':'3',coin_to:reverse?'3':'9',amount_from:reverse?'1000':'100',amount_to:reverse?'100':'1000',min_bid_amount:reverse?'1000':'100',time_valid:'600',lock_type:'2',lock_value:'7200',swap_type:'5',fee_from:reverse?'3':'2',fee_to:reverse?'2':'3',message_nets:'nostr'};
 const facts={schema:1,kind:'native-ordinary-stock-case',role:side==='Maker'?(reverse?'reverse-requester-leader':'forward-requester-follower'):'reverse-maker-follower',direction:c.direction,offer:{schema:1,kind:'offer',digest32:h(1),eventId32:h(2),offerId28:id(5),sender33:'0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',route32:h(4),validUntil:'2500',proposal},phase:'awaiting-connect',economicAmounts:{ltcAtoms:'100',wowAtoms:'1000'},submittedBid:null,acceptedBid:null,walletFingerprint:h(5),backendIdentity32:h(6),relayUrls:['wss://public.invalid/'],source,clientSourceCommit40:selected.clientSourceCommit40,financialAuthority:false,stockReceiptVerified:false};
 const accept=()=>{facts.phase='awaiting-accept';controller.action={operation:'accept',offer_id:id(5),bid_id:id(6)};facts.submittedBid={id28:id(6),eventId32:h(7),frameDigest32:h(8)};plan.nativeFacts={path:'/public/facts',sha256:h(9)};};
 if(side==='Taker')plan.nativeFacts={path:'/public/facts',sha256:h(9)};
 return {selected,controller,plan,facts,accept,validate:()=>validatePublicStockPlan(selected,plan,controller,plan.nativeFacts===null?null:facts,1000,'/public/home')};
}
function budget(t,f){const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'ordinary-budget-'));fs.chmodSync(dir,0o700);const location=path.join(dir,'campaign');let owner=MainnetCampaignBudget.create(location,f.selected.campaign);t.after(()=>{owner.close();fs.rmSync(dir,{recursive:true,force:true});});return {get owner(){return owner;},reopen(){owner.close();owner=MainnetCampaignBudget.open(location,f.selected.campaign);},bytes:()=>fs.readFileSync(path.join(location,'checkpoint.json'))};}
test('all remaining cells require the fixed role, amount order and action-specific native facts',()=>{
 for(const [side,reverse]of [['Maker',false],['Maker',true],['Taker',true]]){const f=fixture(side,reverse);f.validate();if(side==='Maker'){f.accept();f.validate();}for(const mutate of [f=>f.controller.case.stock_role='unknown',f=>f.facts.economicAmounts.ltcAtoms='101',f=>f.facts.offer.proposal.coin_from='0',f=>f.facts.source={...f.facts.source,productWasmDigest32:h(9)},f=>f.facts.financialAuthority=true]){const g=fixture(side,reverse);if(side==='Maker')g.accept();mutate(g);assert.throws(g.validate);}}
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
 const f=fixture();f.accept();for(const urls of [['wss://public.invalid/'],['ws://127.0.0.1:1234/','ws://[::1]:1234/']]){f.facts.relayUrls=urls;f.validate();}
 for(const urls of [[],['wss://public.invalid'],['ws://public.invalid/'],['wss://user:pass@public.invalid/'],['wss://public.invalid/?'],['wss://public.invalid/#'],['wss://public.invalid/','wss://public.invalid/'],Array.from({length:4},(_,i)=>`wss://r${i}.invalid/`),[{}]]){f.facts.relayUrls=urls;assert.throws(f.validate);}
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
 const receipt={schema:1,kind:'stock-leader-wow-recipient-comparison',case32:candidate.case32,offerId28:candidate.offerId28,bidId28:candidate.bidId28,session32:native.session32,recipientAddressSha256:selected.mainAddressSha256,financialAuthority:false,chainworkVerified:false,nonOwnedOutputAmountsVerified:false,stockOwnerVerified:false,nativeCausalityVerified:false,stockCustodyVerified:false,settlementVerified:false,recipientOwnershipVerified:true,ownedAmountCommitmentsVerified:true,wireDigestMatched:true,canonicalTransactionHashVerified:true,daemonWireDigestMatched:true,stockGraphDataMatched:true,transaction32:h(1),wireDigest32:h(2),tipHash32:h(3),chainTrust:'selected-backend-daemon',confirmations:10,inclusionHeight:100,tipHeight:109,unownedOutputCount:1,outputs:[{index:0,publicKey32:h(8),amountAtoms:'995'}],principalAtoms:'1000',receivedAtoms:'995',feeAtoms:'5'};
 const message={schema:1,phase:'credit',case32:h(9),reviewSha256:h(9),receipt};
 assert.equal(verifyPublicStockCreditResult(message,plan,h(9),selected,1000000,1000100).settlementVerified,false);
 for(const change of [v=>v.candidate.native.role='leader',v=>v.candidate.bidId28=id(7),v=>v.peer='peer-a',v=>v.sources.stock_plan_sha256=h(9)]){const value=structuredClone(plan);change(value);assert.throws(()=>validatePublicStockCredit(selected,value,1000));}
 for(const change of [v=>v.receipt.financialAuthority=true,v=>v.receipt.nativeCausalityVerified=true,v=>v.receipt.recipientAddressSha256=h(9),v=>v.receipt.receivedAtoms='996',v=>v.receipt.confirmations=9]){const value=structuredClone(message);change(value);assert.throws(()=>verifyPublicStockCreditResult(value,plan,h(9),selected,1000000,1000100));}
 assert.throws(()=>verifyPublicStockCreditResult(message,plan,h(9),selected,1000000,1030000));
});
