import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,chmodSync,writeFileSync,readFileSync,symlinkSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir,homedir} from 'node:os';
import {join} from 'node:path';
import {alicePrivateChromeP8Policy,privateAliceP8Policy,privateP8CaptureScopes,privateP8ReceiptCapture} from './native-p8-live-selection.mjs';
import {PURPOSE,AMOUNTS,FEE_CAPS,STOCK,canonicalBytes,decodePublic,hash,validatePolicy,validateRuntimeReview,createEffectJournal,publicFile,readBoundRuntime,isBoundRuntimeReview,PAIR_SCOPES,validatePrivateP8PolicyTable,privateP8MachineSelection,requirePrivateP8ExactCase} from './native-p8-live-policy.mjs';
const h=n=>String(n).repeat(64),source='a'.repeat(40),now=1800000000000;
test('machine custody refuses malformed routing and selects only the exact wallet case',t=>{
 const root=mkdtempSync(join(realpathSync(tmpdir()),'smirk-machine-selection-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const directory=join(root,'packages/e2e/scripts');
 mkdirSync(directory,{recursive:true});
 const selector=join(directory,'native-p8-machine-selection.json');
 const select=value=>writeFileSync(selector,canonicalBytes(value),{mode:0o600});
 const review={pairId:'ltc-wow',case32:h(1)};
 select(null);
 assert.equal(privateP8MachineSelection(root,review),null);
 const bob={pairId:'btc-xmr',case32:h(3),runnerSha256:h(4)};
 select(bob);
 assert.equal(privateP8MachineSelection(root,review),null);
 assert.deepEqual(privateP8MachineSelection(root,{pairId:'btc-xmr',case32:h(3)}),bob);
 assert.throws(()=>privateP8MachineSelection(root,{pairId:'btc-xmr',case32:h(1)}));
 select({...bob,pairId:'foreign'});
 assert.throws(()=>privateP8MachineSelection(root,review));
 const row={pairId:'ltc-wow',case32:h(1),runnerSha256:h(2)};
 select(row);
 assert.deepEqual(privateP8MachineSelection(root,review),row);
 assert.equal(privateP8MachineSelection(root,{...review,pairId:'btc-xmr'}),null);
 assert.throws(()=>privateP8MachineSelection(root,{...review,case32:h(3)}));
});
function fixture(){
 const root='/home/jw/Build/synthetic-private-p8';
 const nativeTuple={nativeInputsDigest32:h(1),productWasmDigest32:h(2),productGlueDigest32:h(3),walletWasmDigest32:h(4),algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'};
 const campaign={campaignId:'synthetic-p8',reviewDigest:h(8),network:'mainnet',caps:{LTC:'1000000',WOW:'100000000000'}};
 const policy={schema:1,purpose:PURPOSE,pairId:'ltc-wow',custody:{walletRole:'alice',profile:root+'/profile',ownerDirectory:root+'/owner'},amounts:AMOUNTS,feeCaps:FEE_CAPS,case32:h(1),profileIdentitySha256:h(2),runtimeSha256:h(3),assetsSha256:h(4),chromiumSha256:h(5),nativeBuildSourceCommit40:'b'.repeat(40),nativeCanonicalSourceCommit40:'d'.repeat(40),clientSourceCommit40:'c'.repeat(40),artifactSha256:h(2),activationReviewSha256:h(5),walletFingerprint:h(6),extensionId:'a'.repeat(32),candidateEvidenceSha256:h(7),nativeTuple,backend:'https://public.example.invalid/api/v1',relayUrls:['wss://public.example.invalid/'],custodyConsumerSha256:h(8),stockOwnerSha256:h(9),campaignDirectory:root+'/campaign',campaign,oldIntentIds:['old-intent-must-be-owned-reconciled']};
 const review={schema:1,purpose:PURPOSE,pairId:'ltc-wow',mode:'run',remoteSourceDirectory:'/home/jw/src/synthetic-private-p8',remoteReviewPath:root+'/runtime.json',catalogMode:'open',storeMode:'open',case32:h(1),createdAt:now-1000,validUntil:now+86400000-1000,controllerSourceCommit40:source,clientSourceCommit40:policy.clientSourceCommit40,nativeBuildSourceCommit40:policy.nativeBuildSourceCommit40,nativeCanonicalSourceCommit40:policy.nativeCanonicalSourceCommit40,artifactSha256:h(2),artifactDirectory:root+'/artifact',profile:root+'/profile',out:root+'/out',wallet:'alice',walletFingerprint:policy.walletFingerprint,extensionId:policy.extensionId,nativeTuple,amounts:AMOUNTS,feeCaps:FEE_CAPS,backend:policy.backend,relayUrls:policy.relayUrls,stockReference:{...STOCK,observedAt:Math.floor(now/1000)-100,validUntil:Math.floor(now/1000)+80000,receiptPath:root+'/stock.json',receiptSha256:h(3)},offer:{eventId32:h(4),digest32:h(5),offerId28:'6'.repeat(56),sender33:'02'+h(7),validUntil:Math.floor(now/1000)+80000},campaign,associationApproval:root+'/out/stock-association.json',stockAcceptReview:{path:root+'/accept.json',sha256:h(8)},stockInspectReview:{path:root+'/inspect.json',sha256:h(9)}};
 return {policy,review};
}
test('a one-second signed offer offset cannot extend the source-bound stock runtime',()=>{
 const {policy,review}=fixture();
 const ceiling=review.stockReference.validUntil*1000;
 review.offer.validUntil=review.stockReference.validUntil+1;
 review.stockInspectReview.sha256=review.stockReference.receiptSha256;
 review.validUntil=ceiling;
 const scopeFor=(candidate,fields={})=>Object.freeze({
  schema:1,kind:'private-alice-ltc-wow-qualification-scope',case32:candidate.case32,
  clientSourceCommit40:candidate.clientSourceCommit40,artifactSha256:candidate.artifactSha256,
  profileIdentitySha256:policy.profileIdentitySha256,runtimeSha256:policy.runtimeSha256,
  publishedOffer:candidate.offer,stockAcceptReviewSha256:candidate.stockAcceptReview.sha256,
  stockObservationSha256:candidate.stockReference.receiptSha256,fundingPrincipalAtoms:candidate.amounts.utxoAtoms,
  privacyPrincipalAtoms:candidate.amounts.privacyAtoms,utxoFeeCeilingAtoms:candidate.feeCaps.utxoFundingAtoms,
  privacyFeeCeilingAtoms:candidate.feeCaps.privacySweepAtoms,runtimeCeilingMs:ceiling,...fields,
 });
 const check=(candidate,scope=scopeFor(candidate))=>requirePrivateP8ExactCase(candidate,
  {...policy,activationReviewSha256:hash(canonicalBytes(scope))},scope);
 check(review);
 check({...review,validUntil:ceiling-1});
 for(const bad of [
  {...review,validUntil:ceiling+1},
  {...review,stockReference:{...review.stockReference,validUntil:review.stockReference.validUntil+1}},
  {...review,offer:{...review.offer,validUntil:review.offer.validUntil+1}},
  {...review,offer:{...review.offer,validUntil:review.offer.validUntil-1}},
 ])assert.throws(()=>check(bad));
 assert.throws(()=>check(review,scopeFor(review,{runtimeCeilingMs:ceiling+1000})));
 const minimum={...review,case32:'a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf',validUntil:1795651023000,
  stockReference:{...review.stockReference,validUntil:1795654325,receiptSha256:'32a4f3fce7b749b5f539361f22413c84c2a0212e30077029b0175dadddd9a892'},
  stockInspectReview:{...review.stockInspectReview,sha256:'32a4f3fce7b749b5f539361f22413c84c2a0212e30077029b0175dadddd9a892'},
  offer:{...review.offer,validUntil:1795651023,digest32:'75190d73430507a3d56b299cc78c888b92a2918330420f9c42f6a1599bb33e33',
   eventId32:'b99cdc1887eb340a38b4593e61f3886e9254ec3bf730be15b38b96b9abdd34ea'}};
 const minimumScope=candidate=>scopeFor(candidate,{runtimeCeilingMs:1795651023000});
 check(minimum,minimumScope(minimum));
 for(const change of [{validUntil:minimum.validUntil+1},{stockReference:{...minimum.stockReference,validUntil:1795654324}},
  {offer:{...minimum.offer,validUntil:1795651024}},{offer:{...minimum.offer,eventId32:h(5)}},{offer:{...minimum.offer,digest32:h(3)}}]){
  const altered={...minimum,...change};assert.throws(()=>check(altered,minimumScope(altered)));
 }
 assert.throws(()=>check(minimum,scopeFor(minimum,{runtimeCeilingMs:minimum.stockReference.validUntil*1000})));
 const c8={...review,case32:'c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b',validUntil:1795590713000,
  stockReference:{...review.stockReference,validUntil:1795608559},
  offer:{...review.offer,digest32:'216563a36fbc471fd3318427e2c1c667a58e4db59d8311db4c9a86c5612962c8',validUntil:1795590715}};
 const c8Scope=(candidate,extra={})=>scopeFor(candidate,{runtimeCeilingMs:1795590713000,...extra});
 check(c8,c8Scope(c8));
 for(const change of [{validUntil:1795590713001},{offer:{...c8.offer,validUntil:1795590715+1}},
  {offer:{...c8.offer,digest32:h(1)}}]){
  const changed={...c8,...change};assert.throws(()=>check(changed,c8Scope(changed)));
 }
 assert.throws(()=>check(c8,c8Scope(c8,{runtimeCeilingMs:undefined})));
 assert.throws(()=>check(c8,c8Scope(c8,{runtimeCeilingMs:1795590715000})));
});
test('source selection binds each admitted wallet and runtime cannot activate another scope',()=>{
 const selected=privateAliceP8Policy('ltc-wow');validatePolicy(selected);
 assert.equal(selected.custody.walletRole,'alice');const bob=privateAliceP8Policy('btc-xmr');
 if(bob){validatePolicy(bob);assert.equal(bob.custody.walletRole,'bob');assert.notEqual(bob.walletFingerprint,selected.walletFingerprint);assert.equal(bob.case32,privateP8CaptureScopes['btc-xmr'].case32);}
 assert.throws(()=>validatePolicy(null));
 for(const [pair,scope] of Object.entries(privateP8CaptureScopes))assert.equal(privateP8ReceiptCapture[pair],scope!==null);
 for(const [ticker,principal]of [['LTC',selected.amounts.utxoAtoms],['WOW',selected.amounts.privacyAtoms]])assert.ok(BigInt(selected.campaign.caps[ticker])>=BigInt(principal));
 assert.ok(selected.oldIntentIds.length>0);
 assert.throws(()=>{selected.campaign.caps.LTC='99999999';});assert.throws(()=>{alicePrivateChromeP8Policy.custody.walletRole='bob';});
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

test('BTC/XMR uses only the stock-valid one-atom successor with unchanged fee ceilings',()=>{
 const {policy,review}=fixture(),scope=PAIR_SCOPES['btc-xmr'];
 Object.assign(policy,{pairId:'btc-xmr',custody:{walletRole:'bob',profile:'/home/jw/Build/btc-private/profile',ownerDirectory:'/home/jw/Build/btc-private/owner'},amounts:scope.amounts,feeCaps:scope.feeCaps,campaign:{...policy.campaign,caps:{BTC:'110001',XMR:'1100000001'}}});
 policy.nativeTuple.algorithmId='BasicSwap/BTC-XMR/reverse-settlement/v1';
 Object.assign(review,{pairId:'btc-xmr',wallet:'bob',profile:policy.custody.profile,amounts:policy.amounts,feeCaps:policy.feeCaps,campaign:policy.campaign,nativeTuple:policy.nativeTuple});
 assert.equal(policy.amounts.utxoAtoms,'100001');assert.equal(policy.amounts.privacyAtoms,'1000000001');
 assert.deepEqual(policy.feeCaps,{utxoFundingAtoms:'10000',privacyDepositAtoms:'100000000',privacySweepAtoms:'100000000'});
 validatePolicy(policy);validateRuntimeReview(review,policy,source,now);
 for(const [key,value]of [['wallet','alice'],['profile','/home/jw/Build/synthetic-private-p8/profile']])assert.throws(()=>validateRuntimeReview({...review,[key]:value},policy,source,now));
 for(const key of ['utxoAtoms','privacyAtoms'])for(const delta of [-1n,1n])assert.throws(()=>validatePolicy({...policy,amounts:{...policy.amounts,[key]:String(BigInt(policy.amounts[key])+delta)}}));
 for(const key of Object.keys(policy.feeCaps))assert.throws(()=>validatePolicy({...policy,feeCaps:{...policy.feeCaps,[key]:String(BigInt(policy.feeCaps[key])+1n)}}));
});
test('fixed two-pair source table refuses shared wallets, cases, custody roots, or campaign books',()=>{
 const a=fixture().policy,b=structuredClone(a),scope=PAIR_SCOPES['btc-xmr'];
 Object.assign(b,{pairId:'btc-xmr',case32:h(2),walletFingerprint:h(7),profileIdentitySha256:h(8),custody:{walletRole:'bob',profile:'/home/jw/Build/independent-btc/profile',ownerDirectory:'/home/jw/Build/independent-btc/owner'},campaignDirectory:'/home/jw/Build/independent-btc/book',amounts:scope.amounts,feeCaps:scope.feeCaps,campaign:{...b.campaign,caps:{BTC:'110001',XMR:'1100000001'}}});b.nativeTuple.algorithmId='BasicSwap/BTC-XMR/reverse-settlement/v1';
 const table={'ltc-wow':a,'btc-xmr':b};validatePrivateP8PolicyTable(table);validatePrivateP8PolicyTable({'ltc-wow':null,'btc-xmr':null});
 for(const change of [b=>b.walletFingerprint=a.walletFingerprint,b=>b.case32=a.case32,b=>b.profileIdentitySha256=a.profileIdentitySha256,b=>b.custody.walletRole='alice',b=>b.custody.profile=a.custody.profile,b=>b.custody.ownerDirectory=a.custody.profile+'/nested',b=>b.campaignDirectory=a.campaignDirectory]){const bad=structuredClone(table);change(bad['btc-xmr']);assert.throws(()=>validatePrivateP8PolicyTable(bad));}
 assert.throws(()=>validatePrivateP8PolicyTable({...table,'btc-wow':b}));
});
