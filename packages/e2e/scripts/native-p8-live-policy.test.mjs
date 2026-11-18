import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,chmodSync,writeFileSync,readFileSync,symlinkSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir,homedir} from 'node:os';
import {join} from 'node:path';
import {alicePrivateChromeP8Policy} from './native-p8-live-selection.mjs';
import {PURPOSE,AMOUNTS,FEE_CAPS,STOCK,canonicalBytes,decodePublic,hash,validatePolicy,validateRuntimeReview,createEffectJournal,publicFile,readBoundRuntime,isBoundRuntimeReview} from './native-p8-live-policy.mjs';
const h=n=>String(n).repeat(64),source='a'.repeat(40),now=1800000000000;
function fixture(){
 const root='/home/jw/Build/synthetic-private-p8';
 const nativeTuple={nativeInputsDigest32:h(1),productWasmDigest32:h(2),productGlueDigest32:h(3),walletWasmDigest32:h(4),algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'};
 const campaign={campaignId:'synthetic-p8',reviewDigest:h(8),network:'mainnet',caps:{LTC:'1000000',WOW:'100000000000'}};
 const policy={schema:1,purpose:PURPOSE,pairId:'ltc-wow',amounts:AMOUNTS,feeCaps:FEE_CAPS,case32:h(1),profileIdentitySha256:h(2),runtimeSha256:h(3),assetsSha256:h(4),chromiumSha256:h(5),nativeBuildSourceCommit40:'b'.repeat(40),nativeCanonicalSourceCommit40:'d'.repeat(40),clientSourceCommit40:'c'.repeat(40),artifactSha256:h(2),activationReviewSha256:h(5),walletFingerprint:h(6),extensionId:'a'.repeat(32),candidateEvidenceSha256:h(7),nativeTuple,backend:'https://public.example.invalid/api/v1',relayUrls:['wss://public.example.invalid/'],custodyConsumerSha256:h(8),stockOwnerSha256:h(9),campaignDirectory:root+'/campaign',campaign,oldIntentIds:['old-intent-must-be-owned-reconciled']};
 const review={schema:1,purpose:PURPOSE,pairId:'ltc-wow',mode:'run',remoteSourceDirectory:'/home/jw/src/synthetic-private-p8',remoteReviewPath:root+'/runtime.json',catalogMode:'open',storeMode:'open',case32:h(1),createdAt:now-1000,validUntil:now+86400000-1000,controllerSourceCommit40:source,clientSourceCommit40:policy.clientSourceCommit40,nativeBuildSourceCommit40:policy.nativeBuildSourceCommit40,nativeCanonicalSourceCommit40:policy.nativeCanonicalSourceCommit40,artifactSha256:h(2),artifactDirectory:root+'/artifact',profile:root+'/profile',out:root+'/out',wallet:'alice',walletFingerprint:policy.walletFingerprint,extensionId:policy.extensionId,nativeTuple,amounts:AMOUNTS,feeCaps:FEE_CAPS,backend:policy.backend,relayUrls:policy.relayUrls,stockReference:{...STOCK,observedAt:Math.floor(now/1000)-100,validUntil:Math.floor(now/1000)+80000,receiptPath:root+'/stock.json',receiptSha256:h(3)},offer:{eventId32:h(4),digest32:h(5),offerId28:'6'.repeat(56),sender33:'02'+h(7),validUntil:Math.floor(now/1000)+80000},campaign,associationApproval:root+'/association.json',stockAcceptReview:{path:root+'/accept.json',sha256:h(8)},stockInspectReview:{path:root+'/inspect.json',sha256:h(9)}};
 return {policy,review};
}
test('private caller source is closed and fresh runtime data cannot activate another scope',()=>{
 assert.equal(alicePrivateChromeP8Policy,null);assert.throws(()=>validatePolicy(alicePrivateChromeP8Policy));
 const {policy,review}=fixture();validatePolicy(policy);validateRuntimeReview(review,policy,source,now);
 for(const change of [r=>r.wallet='bob',r=>r.walletFingerprint=h(9),r=>r.controllerSourceCommit40='b'.repeat(40),r=>r.amounts={...AMOUNTS,utxoAtoms:'110001'},r=>r.feeCaps={...FEE_CAPS,privacySweepAtoms:'2000000001'},r=>r.stockReference.protocol=7,r=>r.stockReference.source='b'.repeat(40),r=>r.stockReference.validUntil=Math.floor(now/1000),r=>r.validUntil=r.createdAt+86400001,r=>r.backend='https://foreign.invalid/',r=>r.relayUrls=['wss://foreign.invalid/'],r=>r.oldIntents=[{intentId:policy.oldIntentIds[0],state:'retired-unstarted',evidenceSha256:h(1)}]]){
  const bad=structuredClone(review);change(bad);assert.throws(()=>validateRuntimeReview(bad,policy,source,now));
 }
});
test('canonical public input refuses duplicate fields, links and oversized bytes',t=>{
 const directory=mkdtempSync(join(realpathSync(tmpdir()),'smirk-p8-public-'));chmodSync(directory,0o700);t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const file=join(directory,'review.json'),raw=canonicalBytes({schema:1,public:true});writeFileSync(file,raw,{mode:0o600});assert.deepEqual(publicFile(file),raw);assert.deepEqual(decodePublic(raw),{public:true,schema:1});
 assert.throws(()=>decodePublic(Buffer.from('{"schema":1,"schema":1}\n')));
 assert.throws(()=>publicFile(file,raw.length-1));const link=join(directory,'linked.json');symlinkSync(file,link);assert.throws(()=>publicFile(link));
});
test('unknown effect consumes one attempt and retains product recovery identity without replay',t=>{
 const directory=mkdtempSync(join(realpathSync(tmpdir()),'smirk-p8-intent-'));chmodSync(directory,0o700);t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const identity={pairId:'ltc-wow',controllerSourceCommit40:source,clientSourceCommit40:'c'.repeat(40),nativeBuildSourceCommit40:'b'.repeat(40),nativeCanonicalSourceCommit40:'d'.repeat(40),artifactSha256:h(2),profile:'/synthetic/retained-profile',walletFingerprint:h(3),nativeCase32:h(4),session32:h(5),graphDigest32:h(6),fundingTxid32:h(7),offerId28:'8'.repeat(56),bidId28:'9'.repeat(56),backup:{path:'/synthetic/original-encrypted-product-backup',sha256:h(8)}};
 const owner=createEffectJournal(directory,h(9)),ticket=owner.before('fund-lock',identity),intent=readFileSync(ticket.intentPath);
 identity.fundingTxid32=h(1);assert.notEqual(ticket.recovery.fundingTxid32,identity.fundingTxid32);
 owner.outcome(ticket,'unknown');const result=JSON.parse(readFileSync(join(directory,'fund-lock.result.json')));
 assert.equal(result.state,'unknown');assert.equal(result.normalProductRecoveryRequired,true);assert.equal(result.blindReplayAllowed,false);assert.equal(result.settlementVerified,false);assert.equal(result.releaseQualified,false);assert.deepEqual(result.recovery,ticket.recovery);
 assert.throws(()=>owner.before('fund-lock',ticket.recovery));assert.throws(()=>owner.outcome(ticket,'observed'));assert.deepEqual(readFileSync(ticket.intentPath),intent);
 assert.throws(()=>owner.before('refund',ticket.recovery));assert.equal(hash(intent),hash(readFileSync(ticket.intentPath)));
});

test('bound runtime is a deeply immutable data snapshot, not a caller approval label',t=>{
 const directory=mkdtempSync(join(realpathSync(tmpdir()),'smirk-p8-runtime-'));chmodSync(directory,0o700);t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const {policy,review}=fixture(),file=join(directory,'review.json'),raw=canonicalBytes(review);writeFileSync(file,raw,{mode:0o600});
 const bound=readBoundRuntime(file,hash(raw),policy,source,now);assert.equal(isBoundRuntimeReview(bound),true);assert.equal(isBoundRuntimeReview(review),false);
 for(const change of [()=>bound.offer.sender33='03'+'f'.repeat(64),()=>bound.nativeTuple.walletWasmDigest32='f'.repeat(64),()=>bound.relayUrls.push('wss://foreign.invalid/'),()=>bound.campaign.caps.LTC='99999999',()=>bound.stockAcceptReview.path='/foreign/review'])assert.throws(change);
 assert.deepEqual(bound,review);
});

test('same fixed Alice assessment has no stock or effect scope',()=>{const {policy,review}=fixture();review.mode='assess';for(const key of ['offer','stockReference','stockAcceptReview','stockInspectReview','associationApproval'])review[key]=null;validateRuntimeReview(review,policy,source,now);for(const key of ['offer','stockReference','stockAcceptReview','stockInspectReview','associationApproval']){const bad=structuredClone(review);bad[key]={fake:'scope'};assert.throws(()=>validateRuntimeReview(bad,policy,source,now));}});
