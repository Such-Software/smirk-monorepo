/** Verify retained BTC/XMR books before accounting in a distinct successor. */
import {createHash} from 'node:crypto';
import path from 'node:path';
import {verifyCampaignBaseline} from '../fixtures/basicswap-mainnet-budget.mjs';
import {
 decodeReviewedStockEvidence,nativePrechargeRows,publicStockCanonical,
 verifyFailedDebianStockPredecessor,
} from './basicswap-public-stock-budget.mjs';

const failedCase='d92ffdbe81f9376d4c85c92c904345d206232451c3d80373951d642db3b61a0d';
const expiredCase='be7ead09492658fa47955cc8d5b8cf063e170645a6d2bbb2b142873eb9ee046f';
const offer='000000006b060d6fd5c745ea2a30d4dca472e5dbdb1aaf1f7987bbbb';
const remoteIntent='3ef079a2c28bb4dc64b7d3b991f633c6e4d10743449b8769e1153bc19509a6d9';
const expirySource='e176db46ec7dd5962802290fbbe20435fcf1d099';
const expiryTime=1795573165;
const receivedCase='f15b3eead20b621d5a1fbf0a5265fa4911c9b27a3bbda26bdcd76fb35ff01ebe';
const receivedSource='d8369ee9ef949ff6d8123b941b87beede252d64e';
const receivedOffer='000000006b06567d3006476a1e48f8caed06a38cc97b60005e5f4234';
const receivedBid='000000006b0667297ad3c635b0faefab97830afe01891fd16ec31a17';
const receivedProposal='88f406f26f07898774d1539c857499b98ab82114b1aec346f5cebff63eb9edc2';
const evidenceKeys=['checkpoint','macIntent','stockDetail','revokePlan','relayRevoke','expiry'];
const verified=new WeakMap(),refusals=new WeakMap();
const hash=data=>createHash('sha256').update(data).digest('hex');
const same=(left,right)=>publicStockCanonical(left)===publicStockCanonical(right);
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)&&value!=='0'.repeat(64);
const absolute=value=>typeof value==='string'&&path.isAbsolute(value)&&path.resolve(value)===value&&!/[\x00-\x1f\x7f]/.test(value);
export function btcSuccessorAccountingCause(error){return refusals.get(error)??null;}
function need(ok,cause){
 if(ok)return;
 const code='btc-successor-'+cause,error=new Error(code);refusals.set(error,code);throw error;
}
function exact(value,keys,cause){
 need(value&&typeof value==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(value)),cause);
 const fields=Object.getOwnPropertyDescriptors(value);
 need(Reflect.ownKeys(fields).length===keys.length&&keys.every(key=>Object.hasOwn(fields[key]??{},'value')),cause);
}
function reference(ref){exact(ref,['path','sha256'],'reference');need(absolute(ref.path)&&digest(ref.sha256),'reference');return ref;}
function decoded(raw,ref){need(Buffer.isBuffer(raw)&&hash(raw)===ref.sha256,'retained-reference');return decodeReviewedStockEvidence(raw);}

/** The owning adapter must supply an exact selection row. No row is selected here. */
export function btcSuccessorReferences(admission,selected,profile,home){
 need(admission!==null&&admission!==undefined,'closed');
 const hasReceived=admission.kind==='btc-xmr-retained-three-predecessors';
 exact(admission,['schema','kind','case32','evidence','readiness',...(hasReceived?['received']:[])],'selection');
 need(admission.schema===1&&(hasReceived||admission.kind==='btc-xmr-retained-two-predecessors')
  &&selected.pairId==='btc-xmr'&&profile.pairId==='btc-xmr'&&digest(admission.case32)
  &&selected.failedDebianPredecessor?.case32===admission.case32&&profile.cases?.length===1
  &&profile.cases[0].caseId===admission.case32&&absolute(home)
  &&![failedCase,expiredCase,...(hasReceived?[receivedCase]:[])].some(id=>id.slice(0,12)===admission.case32.slice(0,12)),'selection');
 exact(admission.evidence,evidenceKeys,'evidence-fields');
 exact(selected.failedDebianPredecessor.evidence,['checkpoint','macIntent','debianIntent','refusal'],'first-evidence-fields');
 const expired=Object.fromEntries(evidenceKeys.map(key=>[key,reference(admission.evidence[key])]));
 const failed=Object.fromEntries(Object.entries(selected.failedDebianPredecessor.evidence).map(([key,ref])=>[key,reference(ref)]));
 const baseline=reference(profile.campaignBaseline),readiness=reference(admission.readiness);
 const support=path.join(home,'Library/Application Support');
 need(expired.checkpoint.path===path.join(support,'Smirk-controlled-funding','btc-xmr-'+expiredCase.slice(0,12),'checkpoint.json')
  &&expired.macIntent.path===path.join(support,'Smirk-stock-maker-'+expiredCase,'publish.intent.json')
  &&selected.campaignDirectory===path.join(support,'Smirk-controlled-funding','btc-xmr-'+admission.case32.slice(0,12))
  &&baseline.path.startsWith(path.join(home,'Build')+path.sep)
  &&new Set([...Object.values(expired),...Object.values(failed),baseline,readiness].map(ref=>ref.path)).size===12,'owner-paths');
 if(!hasReceived)return {failed,expired,baseline,readiness};
 exact(admission.received,['checkpoint','terminal'],'received-evidence-fields');
 const received={checkpoint:reference(admission.received.checkpoint),terminal:reference(admission.received.terminal)};
 need(received.checkpoint.path===path.join(support,'Smirk-controlled-funding','btc-xmr-'+receivedCase.slice(0,12),'checkpoint.json')
  &&received.terminal.path.startsWith(path.join(home,'Build')+path.sep)
  &&new Set([...Object.values(expired),...Object.values(failed),baseline,readiness,...Object.values(received)].map(ref=>ref.path)).size===14,'received-owner-paths');
 return {failed,expired,baseline,readiness,received};
}

function expiredHistory(rows,refs,now){
 const {macIntent,stockDetail,revokePlan,relayRevoke,expiry}=rows;
 exact(macIntent,['schema','case_sha256','operation','path','body','body_sha256','review_sha256','state'],'expired-intent');
 need(macIntent.schema===1&&macIntent.operation==='publish'&&macIntent.path==='/json/offers/new'
  &&macIntent.state==='submission_may_occur'&&digest(macIntent.case_sha256)&&digest(macIntent.review_sha256)
  &&hash(publicStockCanonical(macIntent.body))===macIntent.body_sha256,'expired-intent');
 exact(stockDetail,['acknowledgementRetained','case32','cause','check','createdAt','evidenceSha256','financialAuthority',
  'offerId28','operation','outcome','remoteIntentSha256','settlementVerified','validUntil'],'stock-detail');
 const checks=['amountMatches','budgetMatches','createdAndExpiryMatch','fromFeeMatches','idMatches','locksMatch',
  'noAutoAccept','nostr','oneFill','ownPublicActive','pairAndTypeMatch','ratesFixed','senderAndDestinationMatch','toFeeMatches'];
 exact(stockDetail.check,checks,'stock-detail-checks');
 need(stockDetail.case32===expiredCase&&stockDetail.offerId28===offer&&stockDetail.validUntil===expiryTime
  &&Number.isSafeInteger(stockDetail.createdAt)&&stockDetail.createdAt>0&&stockDetail.createdAt<expiryTime
  &&stockDetail.remoteIntentSha256===remoteIntent&&stockDetail.operation==='publish'&&digest(stockDetail.evidenceSha256)
  &&stockDetail.outcome==='stock-offer-observed-detail-refused'&&stockDetail.acknowledgementRetained===false
  &&stockDetail.settlementVerified===false&&stockDetail.financialAuthority===false
  &&checks.every(key=>stockDetail.check[key]===(key!=='toFeeMatches')),'stock-detail');
 exact(revokePlan,['schema','kind','case32','offerId28','sourceCommit','method','endpoint','body','noTargetBid',
  'signedFeeProofSha256','stockDetailProofSha256','macPublishIntentSha256','remotePublishIntentSha256','validUntil','financialAuthority'],'revoke-plan');
 need(revokePlan.schema===1&&revokePlan.kind==='exact-btc-xmr-unstarted-offer-revoke'&&revokePlan.case32===expiredCase
  &&revokePlan.offerId28===offer&&revokePlan.sourceCommit===expirySource&&revokePlan.method==='POST'
  &&revokePlan.endpoint==='/json/revokeoffer/'+offer&&same(revokePlan.body,{refuse_if_negotiating:true})
  &&revokePlan.noTargetBid===true&&digest(revokePlan.signedFeeProofSha256)
  &&revokePlan.stockDetailProofSha256===refs.stockDetail.sha256&&revokePlan.macPublishIntentSha256===refs.macIntent.sha256
  &&revokePlan.remotePublishIntentSha256===remoteIntent&&revokePlan.validUntil===expiryTime
  &&revokePlan.financialAuthority===false,'revoke-plan');
 exact(relayRevoke,['canonicalEventSha256','financialAuthority','kind','localStockInactiveVerified','matchingSmsgSender',
  'offerId28','revocationEventId32','revocationSignatureVerified'],'relay-revoke');
 need(relayRevoke.kind==='same-offer-native-signed-relay-revocation'&&relayRevoke.offerId28===offer
  &&relayRevoke.revocationSignatureVerified===true&&relayRevoke.matchingSmsgSender===true
  &&relayRevoke.localStockInactiveVerified===false&&relayRevoke.financialAuthority===false
  &&digest(relayRevoke.canonicalEventSha256)&&digest(relayRevoke.revocationEventId32),'relay-revoke');
 exact(expiry,['schema','kind','sourceCommit','case32','offerId28','validUntil','observedAt','relayRevokeProofSha256',
  'revokePlanSha256','remotePublishIntentSha256','macPublishIntentSha256','detailProofSha256','expiredStockDetailSha256',
  'localStockExpired','localStockMarkedRevoked','retainedInactiveOwnOfferCount','noBidsOrChainWork','financialAuthority'],'expiry-proof');
 need(expiry.schema===1&&expiry.kind==='exact-btc-xmr-retained-obsolete-offer'&&expiry.sourceCommit===expirySource
  &&expiry.case32===expiredCase&&expiry.offerId28===offer&&expiry.validUntil===expiryTime
  &&Number.isSafeInteger(expiry.observedAt)&&expiryTime<=expiry.observedAt&&expiry.observedAt<=now
  &&expiry.relayRevokeProofSha256===refs.relayRevoke.sha256&&expiry.revokePlanSha256===refs.revokePlan.sha256
  &&expiry.remotePublishIntentSha256===remoteIntent&&expiry.macPublishIntentSha256===refs.macIntent.sha256
  &&expiry.detailProofSha256===refs.stockDetail.sha256&&digest(expiry.expiredStockDetailSha256)
  &&expiry.localStockExpired===true&&expiry.noBidsOrChainWork===true&&expiry.financialAuthority===false
  &&typeof expiry.localStockMarkedRevoked==='boolean'
  &&expiry.retainedInactiveOwnOfferCount===(expiry.localStockMarkedRevoked?0:1),'expiry-proof');
 return expiry.observedAt;
}

function heldRows(checkpoint,case32,stockXmr,inventory){
 exact(checkpoint,['version','campaign','reservations'],'historical-book');
 exact(checkpoint.campaign,['campaignId','reviewDigest','network','caps'],'historical-campaign');
 const expectedCaps={BTC:'220002',XMR:(100000000n+BigInt(stockXmr)).toString()};
 need(checkpoint.version===1&&checkpoint.campaign.campaignId==='smirk-btc-xmr-'+case32.slice(0,12)
  &&checkpoint.campaign.network==='mainnet'&&digest(checkpoint.campaign.reviewDigest)
  &&same(checkpoint.campaign.caps,expectedCaps)&&Array.isArray(checkpoint.reservations)&&checkpoint.reservations.length===4,'historical-book');
 const amounts={'native:BTC':'110001','native:XMR':'100000000','stock:BTC':'110001','stock:XMR':stockXmr};
 const owners=Object.create(null);
 for(const row of checkpoint.reservations){
  exact(row,['intent','reportedTransactionId'],'historical-row');
  const {intent}=row;
  exact(intent,['intentId','caseId','asset','amount','maxSourceFee','sourceWalletScope','backend','targetIdentity'],'historical-intent');
  const role=intent.caseId==='native-'+case32?'native':'stock',key=role+':'+intent.asset;
  need(Object.hasOwn(amounts,key)&&!Object.hasOwn(owners,key)&&intent.caseId===(role==='native'?'native-':'')+case32
   &&intent.intentId===role+'-'+case32+'-'+intent.asset&&intent.targetIdentity===role+'-case:'+case32
   &&intent.amount===amounts[key]&&intent.maxSourceFee==='0'&&row.reportedTransactionId===null
   &&typeof intent.sourceWalletScope==='string'&&intent.sourceWalletScope.startsWith(intent.asset+':')
   &&digest(intent.sourceWalletScope.slice(intent.asset.length+1))
   &&(role==='stock'?intent.backend==='stock:'+inventory:/^native:[a-f0-9]{64}$/.test(intent.backend)),'historical-intent');
  owners[key]={sourceWalletScope:intent.sourceWalletScope,backend:intent.backend};
 }
 return owners;
}

function receivedBidHistory(evidence,refs,owner,inventory,now){
 exact(evidence,['checkpoint','terminal'],'received-evidence');
 const checkpoint=decoded(evidence.checkpoint,refs.received.checkpoint);
 need(same(heldRows(checkpoint,receivedCase,'1250000001',inventory),owner),'received-owner-drift');
 const result=decoded(evidence.terminal,refs.received.terminal);
 need(evidence.terminal.equals(Buffer.from(publicStockCanonical(result)+'\n')),'received-canonical');
 exact(result,['schema','kind','stock','history','financialAuthority','settlementVerified'],'received-observation');
 need(result.schema===1&&result.kind==='f15-original-offer-and-retained-books'
  &&result.financialAuthority===false&&result.settlementVerified===false,'received-disposition');
 const {stock,history}=result;
 exact(history,['retirementSha256','signedOfferSha256','checkpointSha256','proposalSha256','priorCheckpoints',
  'priorBe7ExpirySha256','reservedRowCount','totalReservedAtoms','reservationReleases'],'received-accounting');
 need(history.proposalSha256===receivedProposal
  &&history.retirementSha256==='4312bae6706f336ee588155bd203b451aca66f5740d1e7e766e6749aa736c767'
  &&history.signedOfferSha256==='1a58ba6f84b514fab569b7b599ad5d82e4d15e62e65a5bf31a4286ac565a5157'
  &&history.checkpointSha256===refs.received.checkpoint.sha256&&history.priorBe7ExpirySha256===refs.expired.expiry.sha256
  &&same(history.priorCheckpoints,{d92Checkpoint:refs.failed.checkpoint.sha256,be7Checkpoint:refs.expired.checkpoint.sha256})
  &&history.reservedRowCount===12&&history.reservationReleases===0
  &&same(history.totalReservedAtoms,{BTC:'660006',XMR:'3900000003'}),'received-book-history');
 exact(stock,['schema','kind','case32','protectedSource','observedAt','offerId28','bidId28','proposalSha256',
  'bidExpiry','stockOfferExpiry','nativeOfferExpiry','offerDetailSha256','bidDetailSha256','journalFileHashes',
  'offerState','bidState','bidHistorySha256','sqlOfferCount','sqlBidCount','sqlTransactionCount','financialAuthority'],'received-stock');
 exact(stock.journalFileHashes,['binding.json','publish.intent.json','publish.receipt.json'],'received-journal');
 need(stock.schema===1&&stock.kind==='btc-xmr-f15-pre-go-offer-expiry-observed'&&stock.case32===receivedCase
  &&stock.protectedSource===receivedSource&&stock.proposalSha256===receivedProposal
  &&stock.offerId28===receivedOffer&&stock.bidId28===receivedBid
  &&stock.bidExpiry===1795585260&&stock.stockOfferExpiry===1795591868&&stock.nativeOfferExpiry===1795591869
  &&Number.isSafeInteger(stock.observedAt)&&stock.nativeOfferExpiry<=stock.observedAt&&stock.observedAt<=now
  &&stock.offerState===4&&stock.bidState===31&&stock.sqlOfferCount===2&&stock.sqlBidCount===1&&stock.sqlTransactionCount===0
  &&[stock.offerDetailSha256,stock.bidDetailSha256,stock.bidHistorySha256,...Object.values(stock.journalFileHashes)].every(digest)
  &&stock.financialAuthority===false,'received-stock-history');
 return stock.observedAt;
}

/** Pure preflight over the exact prior records and the new book's retained empty baseline. */
export function verifyBtcSuccessorAccounting({admission=null,selected,profile,evidence,now,home}){
 const refs=btcSuccessorReferences(admission,selected,profile,home);
 exact(evidence,Object.keys(refs),'evidence');
 exact(evidence.failed,Object.keys(refs.failed),'first-evidence');
 exact(evidence.expired,evidenceKeys,'expired-evidence');
 const case32=admission.case32;
 const refusedAt=verifyFailedDebianStockPredecessor(selected,evidence.failed,case32,now,home);
 const expired=Object.fromEntries(evidenceKeys.map(key=>[key,decoded(evidence.expired[key],refs.expired[key])]));
 need(evidence.expired.expiry.equals(Buffer.from(publicStockCanonical(expired.expiry)+'\n')),'expiry-canonical');
 const expiredAt=expiredHistory(expired,refs.expired,now);
 need(expiredAt>=refusedAt,'history-order');
 const first=heldRows(decoded(evidence.failed.checkpoint,refs.failed.checkpoint),failedCase,'1100000001',selected.stockPlanSha256);
 const second=heldRows(expired.checkpoint,expiredCase,'1250000001',selected.stockPlanSha256);
 need(same(first,second),'historical-owner-drift');
 const latest=refs.received?receivedBidHistory(evidence.received,refs,first,selected.stockPlanSha256,now):expiredAt;
 need(latest>=expiredAt,'history-order');
 const readiness=decoded(evidence.readiness,refs.readiness);
 const {lockCapacity:capacity}=readiness;
 exact(readiness,['schema','kind','pairId','sourceCommit','originalInventorySha256','enginePid','engineStartTicks',
  'acceptedSocketVerified','makerPublishReadiness','observedAt','financialAuthority','lockCapacity'],'readiness-shape');
 exact(capacity,['balanceAtoms','maxLockAmountAtoms','principalAtoms','feeCeilingAtoms','topupAckSha256','predecessorCase32'],'lock-capacity');
 need(readiness.schema===1&&readiness.kind==='debian-btc-xmr-stock-preflight'&&readiness.pairId==='btc-xmr'
  &&/^[a-f0-9]{40}$/.test(readiness.sourceCommit)&&readiness.originalInventorySha256===selected.stockPlanSha256
  &&Number.isSafeInteger(readiness.enginePid)&&readiness.enginePid>1
  &&Number.isSafeInteger(readiness.engineStartTicks)&&readiness.engineStartTicks>0
  &&Number.isSafeInteger(readiness.observedAt)&&latest<=readiness.observedAt&&readiness.observedAt<=now
  &&profile.notAfter<=readiness.observedAt+86400&&hash(publicStockCanonical(readiness))===selected.debianPreflightSha256
  &&readiness.acceptedSocketVerified===true&&readiness.makerPublishReadiness===true&&readiness.financialAuthority===false
  &&capacity.balanceAtoms==='1250000001'&&capacity.principalAtoms==='1000000001'&&capacity.feeCeilingAtoms==='250000000'
  &&typeof capacity.maxLockAmountAtoms==='string'&&/^[1-9][0-9]{9}$/.test(capacity.maxLockAmountAtoms)
  &&BigInt(capacity.maxLockAmountAtoms)>=1000000001n&&BigInt(capacity.maxLockAmountAtoms)<=1250000001n
  &&capacity.predecessorCase32===failedCase&&digest(capacity.topupAckSha256),'readiness-binding');
 const native=nativePrechargeRows(profile,selected);
 need(native.every(row=>same(first['native:'+row.asset],{sourceWalletScope:row.sourceWalletScope,backend:row.backend})),'successor-native-owner-drift');
 const stock=['BTC','XMR'].map(asset=>({
  intentId:'stock-'+case32+'-'+asset,caseId:case32,asset,amount:selected.maxExposure[asset],maxSourceFee:'0',
  ...first['stock:'+asset],targetIdentity:'stock-case:'+case32,
 }));
 const baseline=decoded(evidence.baseline,refs.baseline);
 verifyCampaignBaseline(baseline,baseline,profile.oldCampaignIntentIds);
 need(same(baseline.campaign,selected.campaign)&&baseline.reservations.length===0
  &&same(baseline.cumulativeReserved,{BTC:'0',XMR:'0'})&&profile.oldCampaignIntentIds.length===0,'third-book-baseline');
 const proof=Object.freeze({case32,retainedReservations:refs.received?12:8,observedAt:latest,financialAuthority:false,sendPermission:false});
 verified.set(proof,{baseline,native,stock,enginePid:readiness.enginePid});
 return proof;
}

/** Compare the actual writer snapshot at each existing owner checkpoint. */
export function inspectBtcSuccessorBook(proof,snapshot,controller=null,operation='publish'){
 const binding=verified.get(proof);
 need(binding,'proof');
 const {baseline,native,stock,enginePid}=binding;
 verifyCampaignBaseline(snapshot,baseline,[]);
 if(controller!==null){
  const c=controller.case;
  const wireOperation=operation==='publish-recovery'?'publish':operation;
  need((wireOperation==='publish'||wireOperation==='accept')&&controller.schema===5&&controller.action?.operation===wireOperation&&c?.pairId==='btc-xmr'
   &&c.case_id===proof.case32&&c.engine_pid===enginePid&&c.stock_side==='Maker'
   &&c.stock_role==='Follower'&&c.direction==='XmrForBtc'
   &&stock.every((row,index)=>{const slot=index===0?'ltc':'wow';return row.amount===c['max_'+slot+'_exposure_atoms']
    &&row.sourceWalletScope===row.asset+':'+c[slot+'_address_sha256'];}),'successor-stock-owner-drift');
 }
 const rows=snapshot.reservations;
 const expected=rows.length===0?[]:rows.length===native.length?native:[...native,...stock];
 need(rows.length===expected.length&&expected.every(intent=>rows.some(row=>row.reportedTransactionId===null&&same(row.intent,intent))),'third-book-rows');
 const state=rows.length===0?'empty':rows.length===native.length?'native-precharged':'stock-reserved';
 if(controller!==null){
  if(operation==='accept')need(state==='stock-reserved','accept-original-stock-rows');
  else if(operation==='publish-recovery')need(state==='stock-reserved','publish-recovery-original-stock-rows');
  else need(state==='native-precharged','publication-book-not-fresh');
 }
 return Object.freeze({state,
  stockRows:Object.freeze(stock.map(row=>Object.freeze({...row}))),financialAuthority:false,sendPermission:false});
}
