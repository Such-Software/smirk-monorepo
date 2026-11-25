import test from 'node:test';
import assert from 'node:assert/strict';
import {privateP8BackupRefusalCode,validateActualAliceStockFacts,verifyAliceP8Completion,verifyP8FundingDialog,waitForPrivateP8RecoveryReply,depositObservation,waitForPrivateP8Deposit} from './native-p8-alice-ui.mjs';
import {AMOUNTS,FEE_CAPS,PAIR_SCOPES} from './native-p8-live-policy.mjs';
const h=n=>String(n).repeat(64);
function fixture(){
 const nativeTuple={nativeInputsDigest32:h(1),productWasmDigest32:h(2),productGlueDigest32:h(3),walletWasmDigest32:h(4),algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'};
 const offer={eventId32:h(5),digest32:h(6),offerId28:'7'.repeat(56),sender33:'02'+h(8),proposal:{protocol_version:'8',coin_from:'9',coin_to:'3'}};
 const review={pairId:'ltc-wow',case32:h(1),backend:'https://synthetic.invalid/',walletFingerprint:h(9),controllerSourceCommit40:'c'.repeat(40),clientSourceCommit40:'a'.repeat(40),nativeBuildSourceCommit40:'b'.repeat(40),nativeCanonicalSourceCommit40:'d'.repeat(40),amounts:AMOUNTS,feeCaps:FEE_CAPS,nativeTuple,relayUrls:['wss://synthetic.invalid/'],offer};
 const facts={schema:1,kind:'native-ordinary-stock-case',role:'reverse-requester-leader',direction:'WowForLtc',phase:'awaiting-accept',offer,economicAmounts:{ltcAtoms:AMOUNTS.utxoAtoms,wowAtoms:AMOUNTS.privacyAtoms},submittedBid:{id28:'1'.repeat(56),eventId32:h(2),frameDigest32:h(3)},acceptedBid:null,walletFingerprint:review.walletFingerprint,clientSourceCommit40:review.clientSourceCommit40,backendIdentity32:h(4),relayUrls:review.relayUrls,source:{...nativeTuple,sourceCommit40:review.nativeBuildSourceCommit40,algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'},financialAuthority:false,stockReceiptVerified:false};
 const metadata={session32:h(5),graphDigest32:h(6),unsignedLockTxid:h(7)};
 const receipt={schema:1,kind:'historical-native-wow-recipient-credit',asset:'wow',pairId:'ltc-wow',session32:metadata.session32,graphDigest32:metadata.graphDigest32,fundingTxid32:metadata.unsignedLockTxid,fundingWireDigest32:h(8),backendIdentity32:facts.backendIdentity32,transaction32:h(9),principalAtoms:AMOUNTS.privacyAtoms,receivedAtoms:AMOUNTS.privacyAtoms,feeAtoms:'0',fundingAsset:'ltc',fundingPrincipalAtoms:AMOUNTS.utxoAtoms,fundingFeeAtoms:'10000',confirmations:10,recipientOwnershipVerified:true,amountCommitmentsVerified:true,canonicalTransactionHashVerified:true,nativeSignedWireMatched:true,canFund:false,financialAuthority:false,chainTrust:'selected-backend-daemon',chainworkVerified:false};
 const claim={schema:1,kind:'historical-native-ltc-claim-readiness',status:'ready',session32:metadata.session32,fundingTxid32:metadata.unsignedLockTxid,claimTxid32:h(1),confirmations:6,nativeVerificationRequired:true,canFund:false,financialAuthority:false};
 const stock={schema:1,phase:'bid-status',case32:review.case32,pairId:review.pairId,direction:'WowForLtc',sourceCommit:'d9313b20fc131251b50a4cf1cbcabeefbb006656',offerId28:offer.offerId28,bidId28:facts.submittedBid.id28,protocol:8,bidState:8,completed:true,confirmationDepth:null,stockAssertionOnly:true,settlementVerified:false,financialAuthority:false};
 return {review,facts,metadata,claim,receipt,stock};
}
test('actual public case join excludes another wallet, offer, protocol, role and tuple',()=>{
 const f=fixture();validateActualAliceStockFacts(f.facts,f.review);
 for(const mutate of [v=>v.role='reverse-maker-follower',v=>v.walletFingerprint=h(1),v=>v.offer.digest32=h(2),v=>v.offer.proposal.protocol_version='7',v=>v.source.walletWasmDigest32=h(3),v=>v.submittedBid=null,v=>v.economicAmounts={ltcAtoms:'110001',wowAtoms:AMOUNTS.privacyAtoms}]){const bad=structuredClone(f.facts);mutate(bad);assert.throws(()=>validateActualAliceStockFacts(bad,f.review));}
});
test('completion requires same accepted case, real native identities, recipient arithmetic and stock completion',()=>{
 const f=fixture(),value=verifyAliceP8Completion(f);assert.equal(value.privacyRecipientTransaction32,f.receipt.transaction32);assert.equal(value.utxoFundingTxid32,f.metadata.unsignedLockTxid);assert.equal(value.releaseQualified,false);assert.equal(value.chainworkVerified,false);assert.equal(value.stockDepositTransaction32,null);
 for(const mutate of [v=>v.receipt.session32=h(1),v=>v.receipt.graphDigest32=h(2),v=>v.receipt.fundingTxid32=h(3),v=>v.receipt.backendIdentity32=h(4).replace(/4/g,'5'),v=>v.receipt.nativeSignedWireMatched=false,v=>v.receipt.receivedAtoms='1',v=>v.receipt.principalAtoms='1',v=>v.receipt.fundingFeeAtoms='10001',v=>v.receipt.fundingPrincipalAtoms='110001',v=>v.receipt.confirmations=9,v=>v.receipt.chainworkVerified=true,v=>v.stock.bidState=13,v=>v.stock.offerId28='2'.repeat(56),v=>v.stock.bidId28='3'.repeat(56),v=>v.stock.protocol=7,v=>v.claim.confirmations=5,v=>v.claim.fundingTxid32=h(9),v=>v.claim.nativeVerificationRequired=false]){const bad=structuredClone(f);mutate(bad);assert.throws(()=>verifyAliceP8Completion(bad));}
});

test('BTC/XMR stays its actual source pair, privacy decimals and authenticated proof asset',()=>{
 const f=fixture(),scope=PAIR_SCOPES['btc-xmr'];Object.assign(f.review,{pairId:'btc-xmr',amounts:scope.amounts,feeCaps:scope.feeCaps});f.review.nativeTuple.algorithmId='BasicSwap/BTC-XMR/reverse-settlement/v1';Object.assign(f.facts,{direction:scope.direction,economicAmounts:{ltcAtoms:scope.amounts.utxoAtoms,wowAtoms:scope.amounts.privacyAtoms}});f.facts.offer.proposal={protocol_version:'8',coin_from:'6',coin_to:'2'};f.facts.source.algorithmId='BasicSwap/BTC-XMR/leader-settlement/v1';Object.assign(f.receipt,{asset:'xmr',fundingAsset:'btc',pairId:'btc-xmr',fundingPrincipalAtoms:scope.amounts.utxoAtoms,principalAtoms:scope.amounts.privacyAtoms,receivedAtoms:scope.amounts.privacyAtoms});Object.assign(f.stock,{pairId:'btc-xmr',direction:scope.direction});assert.equal(verifyAliceP8Completion(f).privacyAsset,'xmr');f.receipt.asset='wow';assert.throws(()=>verifyAliceP8Completion(f));
});
test('actual funding confirmation stays inside selected principal, fee, tx and backend',()=>{
 const f=fixture(),dialog={title:'Fund P2P swap',amount:'0.0011 LTC',fee:'0.0001 LTC',transaction:f.metadata.unsignedLockTxid,backend:f.review.backend};assert.equal(verifyP8FundingDialog(dialog,f.review,f.metadata).principalAtoms,'110000');
 for(const mutate of [v=>v.amount='0.0012 LTC',v=>v.fee='0.00010001 LTC',v=>v.transaction=h(1),v=>v.backend='https://foreign.invalid/',v=>v.amount='0.0011 BTC',v=>v.fee='1e-4 LTC']){const bad=structuredClone(dialog);mutate(bad);assert.throws(()=>verifyP8FundingDialog(bad,f.review,f.metadata));}
});
test('only precise pre-native source hint permits bounded readonly waiting',()=>{
 const metadata={session32:h(1),graphDigest32:h(2),checkpointDigest32:h(3)},tx=h(4),hint={state:'waiting',transaction32:tx,...metadata,minimumConfirmations:10,trust:'untrusted-selected-backend-hint',nativeVerificationRequired:true,verified:false,canFund:false,financialAuthority:false};assert.equal(depositObservation(hint,metadata,tx),'waiting');for(const mutate of [v=>v.state='unknown',v=>v.checkpointDigest32=h(5),v=>v.verified=true,v=>v.nativeVerificationRequired=false,v=>v.trust='native-deposit-admission']){const bad=structuredClone(hint);mutate(bad);assert.throws(()=>depositObservation(bad,metadata,tx));}assert.equal(depositObservation({...hint,state:'verified',checkpointDigest32:h(5),trust:'native-deposit-admission',nativeVerificationRequired:false,verified:true},metadata,tx),'verified');
});

test('source-hint waiting refreshes the genuine owner phase before retry; native errors never retry',async()=>{
 const metadata={session32:h(1),graphDigest32:h(2),checkpointDigest32:h(3)},tx=h(4),events=[];let phase='observe-wow',attempts=0,view;
 const run=()=>waitForPrivateP8Deposit({current(){},readMetadata:async()=>{events.push('metadata');return metadata;},observe:async()=>{assert.equal(phase,'observe-wow');events.push('observe');attempts++;if(attempts===1){phase=undefined;view={state:'waiting',transaction32:tx,...metadata,minimumConfirmations:10,trust:'untrusted-selected-backend-hint',nativeVerificationRequired:true,verified:false,canFund:false,financialAuthority:false};throw Error('private source hint');}view={...view,state:'verified',trust:'native-deposit-admission',nativeVerificationRequired:false,verified:true};},projection:async()=>view,refresh:async()=>{events.push('refresh');assert.equal(phase,undefined);phase='observe-wow';},wait:async()=>events.push('wait'),deadline:Date.now()+5000,transaction32:tx});await run();assert.equal(attempts,2);assert.deepEqual(events,['metadata','observe','refresh','metadata','wait','metadata','observe','metadata']);
 for(const state of ['unknown','waiting']){let retried=false;await assert.rejects(waitForPrivateP8Deposit({current(){},readMetadata:async()=>metadata,observe:async()=>{throw Error('actual native stopped');},projection:async()=>({...view,state,trust:'unknown',verified:false,nativeVerificationRequired:true}),refresh:async()=>{retried=true;},wait:async()=>{retried=true;},deadline:Date.now()+5000,transaction32:tx}));assert.equal(retried,false);}
});

test('private backup refusal reports a new exact-case stage and discards foreign or arbitrary content',()=>{
 const case32=h(1),observation={case32,revision:'7',refusal:'prior-cases'};
 assert.equal(privateP8BackupRefusalCode(observation,case32,'6'),'p8-recovery-backup-prior-cases');
 assert.equal(privateP8BackupRefusalCode({...observation,refusal:'original-ready'},case32,'6'),'p8-recovery-backup-original-ready');
 for(const refusal of [null,'','raw wallet data','constructor','p8-ambiguous'])
  assert.equal(privateP8BackupRefusalCode({...observation,refusal},case32,'6'),'p8-recovery-backup-cause-unknown');
 assert.equal(privateP8BackupRefusalCode(observation,h(2),'6'),'p8-recovery-backup-cause-unknown');
 for(const before of [null,'7','8','Infinity'])
  assert.equal(privateP8BackupRefusalCode(observation,case32,before),'p8-recovery-backup-cause-unknown');
});


function peerReplyFixture({readyAt=Infinity,retiredAt=30000,ambiguous=false,interrupt=false,deadline=90000}={}){
 let time=0,until=retiredAt;
 const clicks=[];
 const controls={
  'reverse-leader-prepare-recovery':{count:async()=>ambiguous?2:Number(time>=readyAt&&time<until),isVisible:async()=>true,isEnabled:async()=>true},
  'reverse-leader-listen':{count:async()=>1,isVisible:async()=>true,isEnabled:async()=>time>=until,click:async()=>{
   assert.ok(time>=until,'prior listener must retire');clicks.push(time);until=time+30000;
  }},
 };
 const panel={count:async()=>1,isVisible:async()=>true,getByTestId:id=>{assert.ok(Object.hasOwn(controls,id));return controls[id];}};
 const page={getByTestId:id=>{assert.equal(id,'native-reverse-leader-panel');return panel;},
  locator:selector=>{assert.match(selector,/dialog/);assert.match(selector,/alert/);return {count:async()=>Number(interrupt)};}};
 return {clicks,run:()=>waitForPrivateP8RecoveryReply({page,current(){},deadline,now:()=>time,wait:async ms=>{time+=ms;}})};
}
test('a late msg3 becomes available after multiple bounded receive windows',async()=>{
 const late=peerReplyFixture({readyAt:68000,retiredAt:35000});await late.run();
 assert.deepEqual(late.clicks,[35000,65000]);
 const early=peerReplyFixture({readyAt:12000});await early.run();assert.deepEqual(early.clicks,[]);
});
test('listener refresh cannot pass the owner deadline, select ambiguous replies, or acknowledge a modal',async()=>{
 const timeout=peerReplyFixture({deadline:60000});
 await assert.rejects(timeout.run(),/p8-peer-message-unknown/);assert.deepEqual(timeout.clicks,[30000]);
 for(const issue of [{ambiguous:true},{interrupt:true}]){
  const f=peerReplyFixture(issue);await assert.rejects(f.run(),/p8-ambiguous-peer-response|p8-recovery-listen-interrupted/);assert.deepEqual(f.clicks,[]);
 }
});
