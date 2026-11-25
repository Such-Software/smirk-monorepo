import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {inspectBtcSuccessorBook,verifyBtcSuccessorAccounting} from './basicswap-btc-successor-accounting.mjs';
import {nativePrechargeRows,publicStockCanonical} from './basicswap-public-stock-budget.mjs';

const h=number=>number.toString(16).padStart(64,'0');
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const encode=value=>Buffer.from(publicStockCanonical(value));
const d92='d92ffdbe81f9376d4c85c92c904345d206232451c3d80373951d642db3b61a0d';
const be7='be7ead09492658fa47955cc8d5b8cf063e170645a6d2bbb2b142873eb9ee046f';
const offer='000000006b060d6fd5c745ea2a30d4dca472e5dbdb1aaf1f7987bbbb';
const remoteIntent='3ef079a2c28bb4dc64b7d3b991f633c6e4d10743449b8769e1153bc19509a6d9';
const originalInventory='56e706bcc1a7c5a9cb014c57cfe84913d2f75ee43686f5893fbe57b85f263a9e';
const home='/public/home',support=path.join(home,'Library/Application Support'),now=1795574000;
function checkpoint(case32,stockXmr){
 const campaign={campaignId:'smirk-btc-xmr-'+case32.slice(0,12),network:'mainnet',reviewDigest:h(1),
  caps:{BTC:'220002',XMR:String(BigInt(stockXmr)+100000000n)}};
 const reservations=[['native','BTC','110001',h(2)],['native','XMR','100000000',h(3)],
  ['stock','BTC','110001',h(4)],['stock','XMR',stockXmr,h(5)]].map(([role,asset,amount,wallet])=>({
  reportedTransactionId:null,intent:{intentId:role+'-'+case32+'-'+asset,caseId:(role==='native'?'native-':'')+case32,
   amount,asset,maxSourceFee:'0',sourceWalletScope:asset+':'+wallet,backend:role+':'+(role==='native'?h(6):originalInventory),
   targetIdentity:role+'-case:'+case32},
 }));
 return {version:1,campaign,reservations};
}
function fixture(){
 const case32='f'.repeat(64);
 const failed={checkpoint:checkpoint(d92,'1100000001')},expired={checkpoint:checkpoint(be7,'1250000001')};
 const intent=(caseDigest,review)=>({schema:1,case_sha256:caseDigest,operation:'publish',path:'/json/offers/new',
  body:{coin_from:6,coin_to:2},body_sha256:hash(encode({coin_from:6,coin_to:2})),review_sha256:review,state:'submission_may_occur'});
 failed.macIntent=intent(h(11),h(12));failed.debianIntent=intent(h(13),h(12));
 failed.refusal={schema:1,kind:'debian-btc-xmr-stock-publication-refused',case32:d92,
  sourceCommit:'448bf30aebefe396c9182f6ef8aaf8b8d8267c12',originalInventorySha256:originalInventory,observedAt:now-10000,
  balanceAtoms:'1100000001',principalAtoms:'1000000001',requiredFeeAtoms:'177210000',shortfallAtoms:'77210000',
  counts:{offers:0,bids:0,transactions:0},macOwnerRetired:true,debianOwnerRetired:true,financialAuthority:false};
 expired.macIntent=intent(h(21),h(22));
 const sourceCommit='e176db46ec7dd5962802290fbbe20435fcf1d099',validUntil=1795573165;
 expired.stockDetail={acknowledgementRetained:false,case32:be7,cause:'fee-diff',
  check:Object.fromEntries(['amountMatches','budgetMatches','createdAndExpiryMatch','fromFeeMatches','idMatches','locksMatch','noAutoAccept',
   'nostr','oneFill','ownPublicActive','pairAndTypeMatch','ratesFixed','senderAndDestinationMatch','toFeeMatches'].map(k=>[k,k!=='toFeeMatches'])),
  createdAt:validUntil-4000,evidenceSha256:h(23),financialAuthority:false,offerId28:offer,operation:'publish',
  outcome:'stock-offer-observed-detail-refused',remoteIntentSha256:remoteIntent,settlementVerified:false,validUntil};
 expired.revokePlan={schema:1,kind:'exact-btc-xmr-unstarted-offer-revoke',case32:be7,offerId28:offer,sourceCommit,
  method:'POST',endpoint:'/json/revokeoffer/'+offer,body:{refuse_if_negotiating:true},noTargetBid:true,signedFeeProofSha256:h(24),
  remotePublishIntentSha256:remoteIntent,validUntil,financialAuthority:false};
 expired.relayRevoke={canonicalEventSha256:h(25),financialAuthority:false,kind:'same-offer-native-signed-relay-revocation',
  localStockInactiveVerified:false,matchingSmsgSender:true,offerId28:offer,revocationEventId32:h(26),revocationSignatureVerified:true};
 expired.expiry={schema:1,kind:'exact-btc-xmr-retained-obsolete-offer',sourceCommit,case32:be7,offerId28:offer,validUntil,
  observedAt:validUntil+60,remotePublishIntentSha256:remoteIntent,expiredStockDetailSha256:h(27),localStockExpired:true,
  localStockMarkedRevoked:false,retainedInactiveOwnOfferCount:1,noBidsOrChainWork:true,financialAuthority:false};
 const readiness={schema:1,kind:'debian-btc-xmr-stock-preflight',pairId:'btc-xmr',sourceCommit:'a'.repeat(40),
  originalInventorySha256:originalInventory,enginePid:1000,engineStartTicks:50,acceptedSocketVerified:true,makerPublishReadiness:true,
  observedAt:validUntil+120,financialAuthority:false,lockCapacity:{balanceAtoms:'1250000001',maxLockAmountAtoms:'1072790001',
   principalAtoms:'1000000001',feeCeilingAtoms:'250000000',topupAckSha256:h(31),predecessorCase32:d92}};
 const base='btc-xmr-'+case32.slice(0,12),campaign={...expired.checkpoint.campaign,campaignId:'smirk-'+base};
 const baseline={version:1,campaign,reservations:[],cumulativeReserved:{BTC:'0',XMR:'0'},
  sendPermission:false,chainConfirmation:'unknown'};
 const selected={schema:2,pairId:'btc-xmr',reference:{id:'modern-0192'},stockPlanSha256:originalInventory,campaign,
  campaignDirectory:path.join(support,'Smirk-controlled-funding',base),clientSourceCommit40:'c'.repeat(40),
  source:{algorithmId:'BasicSwap/BTC-XMR/leader-settlement/v1'},python:'/usr/bin/python3',pythonSha256:h(32),nodeSha256:h(33),
  maxExposure:{BTC:'110001',XMR:'1250000001'},feeCaps:{utxoFundingAtoms:'10000',privacyDepositAtoms:'250000000',privacySweepAtoms:'100000000'}};
 const profile={schema:2,kind:'private-p8-native-exposure-profile',pairId:'btc-xmr',nodeSha256:selected.nodeSha256,
  python:selected.python,pythonSha256:selected.pythonSha256,campaignDirectory:selected.campaignDirectory,campaign,
  clientSourceCommit40:selected.clientSourceCommit40,source:selected.source,notAfter:now+3600,oldCampaignIntentIds:[],
  cases:[{caseId:case32,role:'reverse-requester-leader',walletFingerprint:h(34),backendIdentity32:h(6),
   ltcAddressSha256:h(2),wowAddressSha256:h(3),ltcAtoms:'100001',wowAtoms:'1000000001',
   ltcFeeCap:'10000',wowFeeCap:'100000000',ltcExposure:'110001',wowExposure:'100000000'}]};
 const controller={schema:5,case:{pairId:'btc-xmr',case_id:case32,engine_pid:1000,stock_side:'Maker',stock_role:'Follower',
  direction:'XmrForBtc',ltc_address_sha256:h(4),wow_address_sha256:h(5),max_ltc_exposure_atoms:'110001',max_wow_exposure_atoms:'1250000001'},
  action:{operation:'publish'}};
 function prepare(){
  const raw=(key,value)=>key==='expiry'?Buffer.from(publicStockCanonical(value)+'\n'):encode(value);
  const rf=(file,value,key)=>({path:file,sha256:hash(raw(key,value))});
  failed.refusal.macIntentSha256=hash(encode(failed.macIntent));failed.refusal.debianIntentSha256=hash(encode(failed.debianIntent));
  expired.revokePlan.stockDetailProofSha256=hash(encode(expired.stockDetail));
  expired.revokePlan.macPublishIntentSha256=hash(encode(expired.macIntent));
  Object.assign(expired.expiry,{macPublishIntentSha256:hash(encode(expired.macIntent)),revokePlanSha256:hash(encode(expired.revokePlan)),
   detailProofSha256:hash(encode(expired.stockDetail)),relayRevokeProofSha256:hash(encode(expired.relayRevoke))});
  const refs=(data,id)=>Object.fromEntries(Object.entries(data).map(([key,value])=>[key,rf(
   key==='checkpoint'?path.join(support,'Smirk-controlled-funding','btc-xmr-'+id.slice(0,12),'checkpoint.json'):
   key==='macIntent'?path.join(support,'Smirk-stock-maker-'+id,'publish.intent.json'):
   path.join(home,'Build',id,key+'.json'),value,key)]));
  selected.failedDebianPredecessor={case32,evidence:refs(failed,d92)};
  selected.debianPreflightSha256=hash(encode(readiness));
  profile.campaignBaseline=rf(path.join(home,'Build','new-book-baseline.json'),baseline);
  const admission={schema:1,kind:'btc-xmr-retained-two-predecessors',case32,evidence:refs(expired,be7),
   readiness:rf(path.join(home,'Build','readiness.json'),readiness)};
  const encodeSet=data=>Object.fromEntries(Object.entries(data).map(([key,value])=>[key,raw(key,value)]));
  return {admission,selected,profile,now,home,evidence:{failed:encodeSet(failed),expired:encodeSet(expired),
   baseline:encode(baseline),readiness:encode(readiness)}};
 }
 return {failed,expired,readiness,baseline,selected,profile,controller,prepare};
}
function withRows(baseline,intents){
 const cumulativeReserved={BTC:'0',XMR:'0'};
 for(const row of intents)cumulativeReserved[row.asset]=String(BigInt(cumulativeReserved[row.asset])+BigInt(row.amount));
 return {...baseline,reservations:intents.map(intent=>({intent,reportedTransactionId:null})),cumulativeReserved};
}
test('both historical books and readiness bind one separately capped third book without send authority',()=>{
 const f=fixture(),input=f.prepare(),proof=verifyBtcSuccessorAccounting(input);
 assert.equal(proof.retainedReservations,8);
 assert.equal(proof.financialAuthority,false);
 assert.equal(inspectBtcSuccessorBook(proof,f.baseline).state,'empty');
 const native=nativePrechargeRows(f.profile,f.selected);
 const precharged=inspectBtcSuccessorBook(proof,withRows(f.baseline,native),f.controller);
 assert.equal(precharged.state,'native-precharged');
 assert.equal(precharged.sendPermission,false);
 const both=withRows(f.baseline,[...native,...precharged.stockRows]);
 assert.deepEqual(both.cumulativeReserved,{BTC:'220002',XMR:'1350000001'});
 assert.equal(inspectBtcSuccessorBook(proof,both).state,'stock-reserved');
 assert.throws(()=>inspectBtcSuccessorBook(proof,both,f.controller),/publication-book-not-fresh/);
 assert.throws(()=>inspectBtcSuccessorBook(proof,f.baseline,f.controller),/publication-book-not-fresh/);
 assert.throws(()=>inspectBtcSuccessorBook({...proof},both),/btc-successor-proof/);
 assert.throws(()=>inspectBtcSuccessorBook(proof,withRows(f.baseline,[...native,precharged.stockRows[0]])),/third-book-rows/);
 assert.throws(()=>inspectBtcSuccessorBook(proof,withRows(f.baseline,native),{...f.controller,action:{operation:'accept'}}),/stock-owner-drift/);
 assert.throws(()=>inspectBtcSuccessorBook(proof,withRows(f.baseline,native),
  {...f.controller,case:{...f.controller.case,ltc_address_sha256:h(42)}}),/stock-owner-drift/);
});

test('publish recovery requires the original unpaid stock rows and publish payload',()=>{
 const f=fixture(),proof=verifyBtcSuccessorAccounting(f.prepare());
 const native=nativePrechargeRows(f.profile,f.selected),precharged=withRows(f.baseline,native);
 const {stockRows}=inspectBtcSuccessorBook(proof,precharged,f.controller);
 const held=withRows(f.baseline,[...native,...stockRows]);
 const original=structuredClone(held);
 const recovered=inspectBtcSuccessorBook(proof,held,f.controller,'publish-recovery');
 assert.equal(recovered.state,'stock-reserved');
 assert.deepEqual(recovered.stockRows,stockRows);
 assert.deepEqual(held,original);
 assert.equal(recovered.sendPermission,false);
 assert.throws(()=>inspectBtcSuccessorBook(proof,precharged,f.controller,'publish-recovery'),/original-stock-rows/);
 const drift=structuredClone(held);
 drift.reservations.at(-1).reportedTransactionId=h(42);
 assert.throws(()=>inspectBtcSuccessorBook(proof,drift,f.controller,'publish-recovery'),/third-book-rows/);
 assert.throws(()=>inspectBtcSuccessorBook(proof,held,{...f.controller,action:{operation:'accept'}},'publish-recovery'),/stock-owner-drift/);
});

test('acceptance only reuses the exact publication rows in the original third book',()=>{
 const f=fixture(),proof=verifyBtcSuccessorAccounting(f.prepare());
 const native=nativePrechargeRows(f.profile,f.selected),precharged=withRows(f.baseline,native);
 const stocked=inspectBtcSuccessorBook(proof,precharged,f.controller).stockRows;
 const controller={...f.controller,action:{operation:'accept'}};
 const after=withRows(f.baseline,[...native,...stocked]);
 assert.equal(inspectBtcSuccessorBook(proof,after,controller,'accept').state,'stock-reserved');
 assert.throws(()=>inspectBtcSuccessorBook(proof,precharged,controller,'accept'),/accept-original-stock-rows/);
 assert.throws(()=>inspectBtcSuccessorBook(proof,after,f.controller,'accept'),/stock-owner-drift/);
 assert.throws(()=>inspectBtcSuccessorBook(proof,after,{...controller,case:{...controller.case,engine_pid:2}},'accept'),/stock-owner-drift/);
});

test('the unselected mode, mixed pair, swapped files and aliased old checkpoint refuse',()=>{
 const f=fixture(),input=f.prepare();
 assert.throws(()=>verifyBtcSuccessorAccounting({...input,admission:null}),/closed/);
 assert.throws(()=>verifyBtcSuccessorAccounting({...input,selected:{...input.selected,pairId:'ltc-wow'}}),/selection/);
 assert.throws(()=>verifyBtcSuccessorAccounting({...input,evidence:{...input.evidence,
  expired:{...input.evidence.expired,checkpoint:input.evidence.failed.checkpoint}}}),/retained-reference/);
 input.admission.evidence.checkpoint=input.selected.failedDebianPredecessor.evidence.checkpoint;
 assert.throws(()=>verifyBtcSuccessorAccounting(input),/owner-paths/);
});
test('changed holds, relay-only disposition, bid ambiguity, stale readiness and nonempty baseline refuse even if rehashed',()=>{
 for(const change of [
  f=>{f.expired.checkpoint.reservations[0].intent.amount='100000';},
  f=>{f.expired.checkpoint.reservations[2].intent.sourceWalletScope='BTC:'+h(40);},
  f=>{f.expired.checkpoint.reservations[2].reportedTransactionId=h(40);},
  f=>{f.expired.expiry.localStockExpired=false;},
  f=>{f.expired.expiry.noBidsOrChainWork=false;},
  f=>{f.expired.expiry.retainedInactiveOwnOfferCount=0;},
  f=>{f.expired.expiry.observedAt=f.expired.expiry.validUntil-1;},
  f=>{f.expired.relayRevoke.revocationSignatureVerified=false;},
  f=>{f.expired.revokePlan.noTargetBid=false;},
  f=>{f.readiness.observedAt=f.expired.expiry.observedAt-1;},
  f=>{f.readiness.lockCapacity.maxLockAmountAtoms='1000000000';},
  f=>{f.profile.cases[0].ltcAddressSha256=h(40);},
  f=>{f.baseline.cumulativeReserved.BTC='1';},
  f=>{f.profile.oldCampaignIntentIds=['some-other-case'];},
 ]){
  const f=fixture();change(f);
  assert.throws(()=>verifyBtcSuccessorAccounting(f.prepare()));
 }
});

test('one naturally expired received bid keeps all twelve historical reservations in a distinct fourth case',()=>{
 const f=fixture(),observed=1795591870,source='d8369ee9ef949ff6d8123b941b87beede252d64e';
 const receivedCase='f15b3eead20b621d5a1fbf0a5265fa4911c9b27a3bbda26bdcd76fb35ff01ebe';
 const proposal='88f406f26f07898774d1539c857499b98ab82114b1aec346f5cebff63eb9edc2';
 f.readiness.observedAt=observed+1;
 f.profile.notAfter=observed+7200;
 const older=f.prepare();
 const raw=encode(checkpoint(receivedCase,'1250000001'));
 const history={retirementSha256:'4312bae6706f336ee588155bd203b451aca66f5740d1e7e766e6749aa736c767',
  signedOfferSha256:'1a58ba6f84b514fab569b7b599ad5d82e4d15e62e65a5bf31a4286ac565a5157',
  checkpointSha256:hash(raw),proposalSha256:proposal,priorBe7ExpirySha256:older.admission.evidence.expiry.sha256,
  priorCheckpoints:{d92Checkpoint:older.selected.failedDebianPredecessor.evidence.checkpoint.sha256,
   be7Checkpoint:older.admission.evidence.checkpoint.sha256},reservedRowCount:12,
  totalReservedAtoms:{BTC:'660006',XMR:'3900000003'},reservationReleases:0};
 const stock={schema:1,kind:'btc-xmr-f15-pre-go-offer-expiry-observed',case32:receivedCase,protectedSource:source,
  observedAt:observed,offerId28:'000000006b06567d3006476a1e48f8caed06a38cc97b60005e5f4234',
  bidId28:'000000006b0667297ad3c635b0faefab97830afe01891fd16ec31a17',proposalSha256:proposal,
  bidExpiry:1795585260,stockOfferExpiry:1795591868,nativeOfferExpiry:1795591869,offerDetailSha256:h(58),bidDetailSha256:h(59),
  journalFileHashes:{'binding.json':h(60),'publish.intent.json':h(61),'publish.receipt.json':h(62)},
  offerState:4,bidState:31,bidHistorySha256:h(63),sqlOfferCount:2,sqlBidCount:1,sqlTransactionCount:0,financialAuthority:false};
 const result={schema:1,kind:'f15-original-offer-and-retained-books',stock,history,financialAuthority:false,settlementVerified:false};
 function inputs(value,checkpointBytes=raw){
  const terminal=Buffer.from(publicStockCanonical(value)+'\n'),admission={...older.admission,kind:'btc-xmr-retained-three-predecessors',
   received:{terminal:{path:path.join(home,'Build','f15-offer-expiry.json'),sha256:hash(terminal)},
    checkpoint:{path:path.join(support,'Smirk-controlled-funding','btc-xmr-'+receivedCase.slice(0,12),'checkpoint.json'),
     sha256:hash(checkpointBytes)}}};
  return {...older,now:observed+2,admission,evidence:{...older.evidence,received:{terminal,checkpoint:checkpointBytes}}};
 }
 const proof=verifyBtcSuccessorAccounting(inputs(result));
 assert.equal(proof.retainedReservations,12);
 assert.equal(proof.observedAt,observed);
 assert.equal(proof.financialAuthority,false);
 assert.equal(inspectBtcSuccessorBook(proof,f.baseline).state,'empty');
 for(const patch of [{bidState:3},{sqlBidCount:0},{sqlTransactionCount:1},{offerState:2},
  {observedAt:observed-2},{kind:'btc-xmr-f15-pre-go-bid-expiry-observed'},{bidId28:'f'.repeat(56)}]){
  assert.throws(()=>verifyBtcSuccessorAccounting(inputs({...result,stock:{...stock,...patch}})),/received-stock-history/);
 }
 for(const patch of [{retirementSha256:h(113)},{reservedRowCount:8},{reservationReleases:1}]){
  assert.throws(()=>verifyBtcSuccessorAccounting(inputs({...result,history:{...history,...patch}})),/received-book-history/);
 }
 const wrong=checkpoint(receivedCase,'1250000001');
 wrong.reservations[0].intent.sourceWalletScope='BTC:'+h(1234);
 const changed=encode(wrong);
 assert.throws(()=>verifyBtcSuccessorAccounting(inputs({...result,history:{...history,checkpointSha256:hash(changed)}},changed)),/received-owner-drift/);
 const old=inputs(result);old.admission.kind='btc-xmr-retained-two-predecessors';
 assert.throws(()=>verifyBtcSuccessorAccounting(old),/selection/);
});
