/** Fundless tests only. Synthetic receipts grant no native proof or live capture. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync,existsSync,readdirSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {build} from 'esbuild';
import {chromium} from '@playwright/test';
import * as policy from './native-p8-live-policy.mjs';
import {requirePrivateP8ReceiptCapture,validateCompletedReceiptBinding,inspectCompletedReceiptRegion} from './native-p8-receipt-capture.mjs';
const directory=fileURLToPath(new URL('.',import.meta.url)),root=resolve(directory,'../..'),h=n=>n.toString(16).padStart(64,'0');
const hashes=['session32','transaction32','wireDigest32','recipientAddressSha256','tipHash32','settlementCaseId32','descriptorDigest32','openedCheckpointDigest32','checkpointDigest32','graphDigest32','sourceV5Digest32','backendIdentity32','operation32','planDigest32','authorityHistory32','fundingTxid32','fundingWireDigest32','capsuleDigest32'];
function fixture(pairId='ltc-wow'){
 const scope=policy.pairScope(pairId),wallet=pairId==='ltc-wow'?'alice':'bob';
 const review={pairId,wallet,case32:h(30),amounts:scope.amounts,feeCaps:scope.feeCaps,offer:{offerId28:'a'.repeat(56)},extensionId:'a'.repeat(32),walletFingerprint:h(31),clientSourceCommit40:'a'.repeat(40),nativeBuildSourceCommit40:'b'.repeat(40),nativeCanonicalSourceCommit40:'c'.repeat(40),nativeTuple:{algorithmId:'test-fixture'},validUntil:Date.now()+120000};
 const receipt={schema:1,kind:'historical-native-wow-recipient-credit',asset:scope.privacy,pairId,...Object.fromEntries(hashes.map((key,i)=>[key,h(i+1)])),receivedAtoms:String(BigInt(scope.amounts.privacyAtoms)-1n),feeAtoms:'1',principalAtoms:scope.amounts.privacyAtoms,fundingAsset:scope.utxo,fundingPrincipalAtoms:scope.amounts.utxoAtoms,fundingFeeAtoms:'1',confirmations:10,inclusionHeight:100,tipHeight:109,recipientOwnershipVerified:true,amountCommitmentsVerified:true,canonicalTransactionHashVerified:true,nativeSignedWireMatched:true,chainTrust:'selected-backend-daemon',chainworkVerified:false,canFund:false,financialAuthority:false};
 const stockStatus={schema:1,phase:'bid-status',case32:review.case32,pairId,direction:scope.direction,protocol:8,sourceCommit:'d9313b20fc131251b50a4cf1cbcabeefbb006656',offerId28:review.offer.offerId28,bidId28:'b'.repeat(56),bidState:8,completed:true,stockAssertionOnly:true,confirmationDepth:null,financialAuthority:false,settlementVerified:false};
 const completion={schema:1,kind:'private-product-ui-p8-completion',walletRole:wallet,pairId,utxoAsset:scope.utxo,privacyAsset:scope.privacy,financialAuthority:false,releaseQualified:false,session32:receipt.session32,graphDigest32:receipt.graphDigest32,utxoFundingTxid32:receipt.fundingTxid32,utxoPrincipalAtoms:receipt.fundingPrincipalAtoms,utxoFundingFeeAtoms:receipt.fundingFeeAtoms,chainTrust:'selected-backend-daemon',chainworkVerified:false,privacyRecipientTransaction32:receipt.transaction32,recipientReceiptSha256:policy.hash(policy.canonicalBytes(receipt)),offerId28:stockStatus.offerId28,bidId28:stockStatus.bidId28,utxoClaimTxid32:h(33),utxoClaimConfirmations:6,stockStatusSha256:policy.hash(policy.canonicalBytes(stockStatus))};
 return {review,receipt,stockStatus,completion};
}
const bind=f=>validateCompletedReceiptBinding(f);
test('source closed refuses before any page, output, or runtime object is trusted',async()=>{
 const closed={...fixture(),review:{...fixture().review,pairId:'unknown-pair'}};
 assert.throws(()=>requirePrivateP8ReceiptCapture(closed.review),/source-closed/);
 const {capturePrivateP8CompletedReceipt}=await import('./native-p8-receipt-capture.mjs');
 await assert.rejects(capturePrivateP8CompletedReceipt({...closed,page:new Proxy({},{get(){throw Error('page touched');}})}),/source-closed/);
});
for(const pair of ['ltc-wow','btc-xmr'])test(`${pair} binds actual same-case public proof without granting capture`,()=>{const f=fixture(pair),b=bind(f);assert.equal(b.case32,f.review.case32);assert.equal(b.receiptSha256,f.completion.recipientReceiptSha256);assert.equal(Object.isFrozen(b),true);});
for(const [label,change]of [
 ['foreign case',f=>f.stockStatus.case32=h(70)],['foreign recipient',f=>f.completion.privacyRecipientTransaction32=h(71)],['foreign owner',f=>f.completion.walletRole='foreign'],['mismatched completion fee',f=>f.completion.utxoFundingFeeAtoms='2'],['wrong pair',f=>f.receipt.pairId='btc-xmr'],['unconfirmed claim',f=>f.completion.utxoClaimConfirmations=5],['unconfirmed recipient',f=>f.receipt.confirmations=9],['unverified receipt',f=>f.receipt.recipientOwnershipVerified=false],['fee excess',f=>f.receipt.fundingFeeAtoms='999999999'],['extra private field',f=>f.receipt.privateMaterial='test-only-sentinel'],['stock-only settlement',f=>f.stockStatus.settlementVerified=true],['old protocol',f=>f.stockStatus.protocol=7],['different retained hash',f=>f.completion.recipientReceiptSha256=h(74)]
])test(`binding refuses ${label}`,()=>{const f=fixture();change(f);assert.throws(()=>bind(f));});

// Only this isolated VM replaces source authority and clocks. No production test override exists.
async function captureRealm(f,{drift=false,aborted=false,secret=false,frameLimit=100,admitted=true,sourceDrift=false}={}){
 let clock=Date.now(),inspections=0,captured,closed=false,encoded=false,frames=0;
 const temp=realpathSync(mkdtempSync(join(tmpdir(),'smirk-p8-receipt-test-')));f.review.out=temp;f.review.validUntil=clock+120000;
 const context=vm.createContext({Buffer,process,Date:class extends Date{static now(){return clock;}},setTimeout,console});
 const make=(exports)=>new vm.SyntheticModule(Object.keys(exports),function(){for(const [key,value]of Object.entries(exports))this.setExport(key,value);},{context});
 const realFs=await import('node:fs'),realPath=await import('node:path');
 const dependencies={
 'node:fs':realFs,'node:path':realPath,'node:perf_hooks':{performance:{now:()=>clock}},'node:timers/promises':{setTimeout:async ms=>{clock+=ms;}},
 './native-p8-live-selection.mjs':{privateP8ReceiptCapture:Object.freeze({'ltc-wow':true,'btc-xmr':true}),privateAliceP8Policy:()=>sourceDrift?{...f.review,case32:h(90)}:f.review},
 './native-p8-live-policy.mjs':{...policy,validatePolicy:()=>{},isBoundRuntimeReview:value=>admitted&&value===f.review,pairScope:id=>({...policy.pairScope(id),walletRole:id==='ltc-wow'?'alice':'bob'})},
 './native-p2p-public-record.mjs':{RECORD_LIMITS:{frames:frameLimit,bytes:10000},boundedTimeline:()=>({status:()=>({exhausted:false})}),encodePublicObservation:()=>{encoded=true;return 'test-only-video';}},
 '../fixtures/E-swaps-policy.mjs':{HOLD:{resultMs:1000}}
 };
 const module=new vm.SourceTextModule(readFileSync(join(directory,'native-p8-receipt-capture.mjs'),'utf8'),{context});await module.link(name=>{assert.ok(dependencies[name],name);return make(dependencies[name]);});await module.evaluate();
 const details={count:async()=>1,evaluate:async()=>true};
 const target={count:async()=>1,locator:()=>details,scrollIntoViewIfNeeded:async()=>{},screenshot:async()=>{captured=Buffer.from('synthetic fixture pixels');return captured;}};
 const browserContext={pages:()=>[page]},page={context:()=>browserContext,getByTestId:()=>target,isClosed:()=>false,evaluate:async()=>{inspections++;return {eligible:true,revision:drift&&inspections>2?'2':'1',timeOrigin:1,raw:JSON.stringify(f.receipt,null,2),text:'Verified public payment receipt',values:[JSON.stringify(f.receipt,null,2)],box:{x:0,y:0,width:500,height:800}};}};
 class Timeline{constructor(){this.data={};}frame(){frames++;}hold(v){assert.ok(v.until-v.from>=v.requiredMs);}close(){closed=true;}}
 try{
  const result=await module.namespace.capturePrivateP8CompletedReceipt({...f,page,context:browserContext,origin:'chrome-extension://'+f.review.extensionId,assertCurrent:()=>{},signal:{aborted},footageTypes:{WalletTimeline:Timeline},canary:{hit:()=>secret}});
  return {result,closed,encoded,frames,zeroed:captured.every(v=>v===0),receiptSaved:existsSync(join(temp,'05-public-completion','receipt-capture.json'))};
 }catch(error){return {error,closed,encoded,frames,zeroed:captured?.every(v=>v===0),created:existsSync(join(temp,'05-public-completion'))};}
 finally{rmSync(temp,{recursive:true,force:true});}
}
test('caller JSON cannot replace actual runtime admission',async()=>{const r=await captureRealm(fixture(),{admitted:false});assert.match(r.error.message,/unadmitted-runtime/);assert.equal(r.created,false);});
test('different source-selected case refuses before DOM/output',async()=>{const r=await captureRealm(fixture(),{sourceDrift:true});assert.match(r.error.message,/source-binding/);assert.equal(r.created,false);});
test('owned receipt-only clip holds result, joins child timeline, and zeroes transient JPEG',async()=>{const r=await captureRealm(fixture());assert.ifError(r.error);assert.ok(r.frames>0);assert.equal(r.closed,true);assert.equal(r.encoded,true);assert.equal(r.zeroed,true);assert.equal(r.receiptSaved,true);assert.equal(r.result.privateSavedViewportRecorded,false);});
test('post-screenshot revision drift discards pixels and joins without encoding',async()=>{const r=await captureRealm(fixture(),{drift:true});assert.match(r.error.message,/epoch-changed/);assert.equal(r.frames,0);assert.equal(r.zeroed,true);assert.equal(r.closed,true);assert.equal(r.encoded,false);});
test('retired owner never creates capture output',async()=>{const r=await captureRealm(fixture(),{aborted:true});assert.match(r.error.message,/owner-retired/);assert.equal(r.created,false);assert.equal(r.frames,0);});
test('known secret canary refuses before output',async()=>{const r=await captureRealm(fixture(),{secret:true});assert.match(r.error.message,/known-secret/);assert.equal(r.created,false);});
test('existing frame cap stops retained clip without success or encode',async()=>{const r=await captureRealm(fixture(),{frameLimit:1});assert.match(r.error.message,/frame-bound/);assert.equal(r.frames,1);assert.equal(r.closed,true);assert.equal(r.encoded,false);});

test('actual public receipt component is admitted only while isolated, visible, and same owned DOM',async t=>{
 const temp=mkdtempSync(join(tmpdir(),'smirk-p8-receipt-component-'));let browser;
 try{
  const f=fixture(),binding={...bind(f),origin:'null//'};
  const component=join(root,'ui/src/components/NativeSwapReceivedWow.tsx');
  const entry=`import {h,render} from 'preact';import {NativeSwapReceivedWow} from ${JSON.stringify(component)};const receipt=${JSON.stringify(f.receipt)};render(h(NativeSwapReceivedWow,{result:{state:'verified',receipt},backendLabel:'Fixture selected backend',busy:false,onCheck:()=>{},onClose:()=>{}}),document.getElementById('receipt'));`;
  const output=await build({stdin:{contents:entry,resolveDir:root,sourcefile:'public-receipt-fixture.tsx',loader:'tsx'},bundle:true,write:false,format:'iife',jsx:'automatic',jsxImportSource:'preact',alias:{'@smirk/assets':join(root,'assets/src/index.ts')}});
  browser=await chromium.launch({headless:true});let page;
  const reset=async()=>{await page?.close();page=await browser.newPage({viewport:{width:1100,height:1600}});await page.route('**/*',route=>route.abort());await page.setContent(`<style>*{box-sizing:border-box}body{margin:0;padding:20px;font:14px sans-serif}.native-swap-card{width:800px;overflow-wrap:anywhere}textarea{width:100%}</style><section data-testid="native-swap-route" data-native-private-wallet-admitted="true" data-native-swap-busy="false" data-native-swap-revision="1"><section data-testid="native-swap-settlement" data-native-session="${binding.session32}" data-native-graph="${binding.graphDigest32}" data-native-lock-txid="${binding.fundingTxid32}"></section><div id="receipt"></div></section>`);await page.addScriptTag({content:output.outputFiles[0].text});await page.locator('summary').click();};
  await reset();binding.origin=await page.evaluate(()=>location.protocol+'//'+location.host);
  assert.equal((await page.evaluate(inspectCompletedReceiptRegion,binding)).eligible,true);
  for(const [label,mutate]of [
   ['wrong session',()=>document.querySelector('[data-native-session]').setAttribute('data-native-session','f'.repeat(64))],
   ['visible password',()=>{const n=document.createElement('input');n.type='password';document.body.append(n);}],
   ['dialog',()=>{const n=document.createElement('div');n.setAttribute('role','dialog');n.textContent='Private consent';document.body.append(n);}],
   ['thin overlapping overlay',()=>{const n=document.createElement('div');n.style.cssText='position:fixed;left:35px;top:23px;width:3px;height:100px;background:red';document.body.append(n);}],
   ['offscreen card',()=>document.querySelector('.native-swap-card').style.marginTop='1500px'],
   ['extra private control',()=>{const n=document.createElement('input');document.querySelector('.native-swap-card').append(n);}],
   ['too many nodes',()=>{const n=document.createElement('div');for(let i=0;i<4100;i++)n.append(document.createElement('i'));document.body.append(n);}],
   ['busy transition',()=>document.querySelector('[data-testid="native-swap-route"]').setAttribute('data-native-swap-busy','true')]
  ])await t.test(label,async()=>{await reset();await page.evaluate(mutate);assert.equal((await page.evaluate(inspectCompletedReceiptRegion,binding)).eligible,false);});
  assert.deepEqual(readdirSync(temp),[]);
 }finally{await browser?.close();rmSync(temp,{recursive:true,force:true});}
});
