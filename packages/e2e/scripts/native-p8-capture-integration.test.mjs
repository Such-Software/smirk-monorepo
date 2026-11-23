/** Fundless caller boundary checks. No profile, private capture, RPC, or financial action. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,realpathSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mainPrivateP8} from './native-p8-live.mjs';
import {privateP8ReceiptCapture} from './native-p8-live-selection.mjs';
import {requirePrivateP8ReceiptCapture,validateCompletedReceiptBinding} from './native-p8-receipt-capture.mjs';
import {verifyAliceP8Completion} from './native-p8-alice-ui.mjs';
import {NativeRecordRefusal} from './native-p2p-public-record.mjs';
import {savePrivateP8StockViews} from './native-p8-stock-view.mjs';
import {pairScope,need,P8Refusal,hash,canonicalBytes} from './native-p8-live-policy.mjs';

import {assertStaticLabel} from '../fixtures/E-swaps-guard.mjs';

test('native capture captions satisfy the live recorder policy',()=>{
 const source=new URL('./native-p8-alice-ui.mjs',import.meta.url);
 const ast=ts.createSourceFile('caller.mjs',readFileSync(source,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const checked=new Set();
 function visit(node){
  if(ts.isCallExpression(node)){
   const name=node.expression.getText(ast);
   const captionIndex={tap:1,effect:2,'footage.settled':0,'footage.result':0,'footage.secret':0}[name];
   if(captionIndex!==undefined){
    const label=node.arguments[captionIndex];
    // The effect helper forwards the caption from its already checked call site.
    if(name==='tap'&&ts.isIdentifier(label)&&label.text==='label'&&node.arguments[0]?.getText(ast)==='id')return;
    assert.ok(ts.isStringLiteral(label),name+' must use a fixed caption');
    assertStaticLabel(label.text);
    checked.add(name);
   }
  }
  ts.forEachChild(node,visit);
 }
 visit(ast);
 for(const name of ['tap','effect','footage.secret','footage.settled','footage.result'])assert.ok(checked.has(name));
});

test('a post-funding recording refusal leaves a receipt without blocking the protocol',async t=>{
 const out=realpathSync(mkdtempSync(join(tmpdir(),'smirk-p8-capture-admission-')));
 t.after(()=>rmSync(out,{recursive:true,force:true}));
 const url=new URL('./native-p8-alice-ui.mjs',import.meta.url);
 const ast=ts.createSourceFile('caller.mjs',readFileSync(url,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const owner=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='drivePrivateAliceP8Ui');
 const recorder=owner.body.statements.filter(ts.isVariableStatement)
  .flatMap(node=>[...node.declarationList.declarations]).find(node=>node.name.getText(ast)==='startClip');
 const refusal=new NativeRecordRefusal('synthetic unstable public surface');
 let sameCase=true;
 const realm=vm.createContext({
  clip:null,review:{out,offer:{eventId32:'a'.repeat(64)}},
  origin:'chrome-extension://'+'a'.repeat(32),context:{},end:Date.now()+60000,signal:{aborted:false},
  mkdirSync,join,writeFileSync,need,canonicalBytes,Date,Math,NativeRecordRefusal,
  nativeP2PCaptureRestriction:()=>({}),async awaitPublicCase(){throw refusal;},
  current(){need(sameCase,'p8-original-public-page-changed');},
 });
 const module=new vm.SourceTextModule('export const '+recorder.getText(ast),{context:realm});
 await module.link(()=>assert.fail('recording admission imported another owner'));await module.evaluate();
 const startClip=module.namespace.startClip;
 await assert.rejects(startClip('01-request'),error=>error===refusal);
 await startClip('03-funding-message',{allowUnavailable:true});
 const path=join(out,'03-funding-message','capture-status.json');
 assert.deepEqual(JSON.parse(readFileSync(path)),{schema:1,recorded:false,reason:'public-case-not-admitted'});
 sameCase=false;
 await assert.rejects(startClip('04-deposit-release',{allowUnavailable:true}),P8Refusal);
 assert.equal(existsSync(join(out,'04-deposit-release','capture-status.json')),false);
});

const h=n=>n.toString(16).padStart(64,'0');
async function guardRealm(selection){
 const context=vm.createContext({sourceSelection:selection,need,validatePolicy(){assert.fail('closed capture touched source policy');}});
 const guard=new vm.SourceTextModule(`export ${requirePrivateP8ReceiptCapture.toString()}`,{context});await guard.link(()=>assert.fail('guard imported runtime'));await guard.evaluate();return guard.namespace.requirePrivateP8ReceiptCapture;
}
test('missing and false receipt capture flags refuse the actual CLI before any custody or capture owner',async()=>{
 assert.ok(Object.isFrozen(privateP8ReceiptCapture));
 for(const pairId of ['ltc-wow','btc-xmr']){
  if(pairId==='btc-xmr')assert.equal(privateP8ReceiptCapture[pairId],false);
  const disabled=Object.freeze({...privateP8ReceiptCapture,[pairId]:false});
  for(const selection of [{},{privateP8ReceiptCapture:disabled}])for(const mode of ['--run','--owner','--stock-server','--check','--custody-binding']){
   const guard=await guardRealm(selection),review={mode:'run',pairId};let runtimeBound=false,captureGuarded=false,imports=0;
   const context=vm.createContext({ROOT:'/synthetic/source',parsePrivateP8Args:()=>({mode,pairId}),privateAliceP8Policy:()=>({}),validatePolicy(){},environment(){},privateAliceSourceJoin:()=>({controllerSourceCommit40:'a'.repeat(40)}),admitPrivateP8Request(){runtimeBound=true;return review;},requirePrivateP8ReceiptCapture(value){assert.equal(runtimeBound,true);assert.equal(value,review);captureGuarded=true;return guard(value);}});
   const entry=new vm.SourceTextModule(`export ${mainPrivateP8.toString()}`,{context,importModuleDynamically(){imports++;assert.fail('closed capture reached custody/runtime owner');}});await entry.link(()=>assert.fail('unexpected source import'));await entry.evaluate();
   await assert.rejects(entry.namespace.mainPrivateP8([]),error=>error instanceof P8Refusal);
   assert.equal(captureGuarded,true);assert.equal(imports,0);
  }
 }
});

function fixture(out,pairId){
 const scope=pairScope(pairId),nativeTuple={nativeInputsDigest32:h(40),productWasmDigest32:h(41),productGlueDigest32:h(42),walletWasmDigest32:h(43),algorithmId:`BasicSwap/${scope.utxoTicker}-${scope.privacyTicker}/reverse-settlement/v1`};
 const review={mode:'run',pairId,wallet:scope.walletRole,case32:h(44),out,amounts:scope.amounts,feeCaps:scope.feeCaps,offer:{eventId32:h(45),digest32:h(46),offerId28:'a'.repeat(56),sender33:'02'+h(47)},extensionId:'a'.repeat(32),walletFingerprint:h(48),clientSourceCommit40:'b'.repeat(40),nativeBuildSourceCommit40:'c'.repeat(40),nativeTuple,backend:'https://public.example.invalid/api/v1',relayUrls:['wss://public.example.invalid/'],validUntil:Date.now()+3600000};
 const fields=['session32','transaction32','wireDigest32','recipientAddressSha256','tipHash32','settlementCaseId32','descriptorDigest32','openedCheckpointDigest32','checkpointDigest32','graphDigest32','sourceV5Digest32','backendIdentity32','operation32','planDigest32','authorityHistory32','fundingTxid32','fundingWireDigest32','capsuleDigest32'];
 const receipt={schema:1,kind:'historical-native-wow-recipient-credit',asset:scope.privacy,pairId,...Object.fromEntries(fields.map((key,i)=>[key,h(i+1)])),receivedAtoms:String(BigInt(scope.amounts.privacyAtoms)-1n),feeAtoms:'1',principalAtoms:scope.amounts.privacyAtoms,fundingAsset:scope.utxo,fundingPrincipalAtoms:scope.amounts.utxoAtoms,fundingFeeAtoms:'1',confirmations:10,inclusionHeight:100,tipHeight:109,recipientOwnershipVerified:true,amountCommitmentsVerified:true,canonicalTransactionHashVerified:true,nativeSignedWireMatched:true,chainTrust:'selected-backend-daemon',chainworkVerified:false,canFund:false,financialAuthority:false};
 const metadata={session32:receipt.session32,graphDigest32:receipt.graphDigest32,unsignedLockTxid:receipt.fundingTxid32};
 const facts={schema:1,kind:'native-ordinary-stock-case',role:'reverse-requester-leader',direction:scope.direction,phase:'awaiting-accept',financialAuthority:false,stockReceiptVerified:false,walletFingerprint:review.walletFingerprint,clientSourceCommit40:review.clientSourceCommit40,economicAmounts:{ltcAtoms:scope.amounts.utxoAtoms,wowAtoms:scope.amounts.privacyAtoms},relayUrls:review.relayUrls,offer:{...review.offer,proposal:{protocol_version:'8',coin_from:String(scope.coinFrom),coin_to:String(scope.coinTo)}},source:{...nativeTuple,sourceCommit40:review.nativeBuildSourceCommit40,algorithmId:`BasicSwap/${scope.utxoTicker}-${scope.privacyTicker}/leader-settlement/v1`},submittedBid:{id28:'b'.repeat(56),eventId32:h(49),frameDigest32:h(50)},acceptedBid:null,backendIdentity32:receipt.backendIdentity32};
 const claim={schema:1,kind:'historical-native-ltc-claim-readiness',status:'ready',session32:receipt.session32,fundingTxid32:receipt.fundingTxid32,claimTxid32:h(51),confirmations:6,nativeVerificationRequired:true,canFund:false,financialAuthority:false};
 const stockStatus={schema:1,phase:'bid-status',case32:review.case32,pairId,direction:scope.direction,protocol:8,sourceCommit:'d9313b20fc131251b50a4cf1cbcabeefbb006656',offerId28:review.offer.offerId28,bidId28:facts.submittedBid.id28,bidState:8,completed:true,stockAssertionOnly:true,confirmationDepth:null,financialAuthority:false,settlementVerified:false,privacyLockObserved:true,observedAt:Math.floor(Date.now()/1000),stateUpdatedAt:null};
 const stockPrivacyLock={...stockStatus,bidState:11,completed:false,observedAt:stockStatus.observedAt-10};
 return {review,receipt,facts,metadata,claim,stockStatus,stockPrivacyLock};
}

async function completionTail(f,{captureFailure=false,foreignCase=false}={}){
 const raw=readFileSync(new URL('./native-p8-alice-ui.mjs',import.meta.url),'utf8'),ast=ts.createSourceFile('caller.mjs',raw,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const owner=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='drivePrivateAliceP8Ui');assert.ok(owner);
 const block=owner.body.statements.find(ts.isTryStatement).tryBlock.statements;
 const start=block.findIndex(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(decl=>ts.isIdentifier(decl.name)&&decl.name.text==='completion'));
 assert.ok(start>=0);const code=block.slice(start).map(node=>node.getText(ast)).join('\n');
 let captureCalls=0,proofChecks=0;const page={},context={},signal={aborted:false},sentinel=new Error('synthetic capture refusal'),password='fundless-canary-placeholder';
 class Canary{addLiteral(value){this.passwordBound=value===password;}}
 const current=()=>{};
 const realm=vm.createContext({...f,Buffer,Date,join,hash,canonicalBytes,writeFileSync,savePrivateP8StockViews,page,context,origin:'chrome-extension://'+f.review.extensionId,current,signal,password,footageTypes:{Canary},privateStartedAt:Date.now(),recovery:()=>({syntheticReadOnlyRecovery:true}),clips:[],encodePublicObservation(){assert.fail('no existing clips in this fixture');},verifyAliceP8Completion(value){proofChecks++;return verifyAliceP8Completion(value);},async capturePrivateP8CompletedReceipt(args){
  captureCalls++;assert.equal(args.page,page);assert.equal(args.context,context);assert.equal(args.review,f.review);assert.equal(args.receipt,f.receipt);assert.equal(args.stockStatus,f.stockStatus);assert.equal(args.assertCurrent,current);assert.equal(args.signal,signal);assert.equal(args.canary.passwordBound,true);assert.equal(Object.hasOwn(args,'password'),false);
  assert.deepEqual(JSON.parse(readFileSync(join(f.review.out,'completion.json'))),JSON.parse(JSON.stringify(args.completion)));
  assert.deepEqual(JSON.parse(readFileSync(join(f.review.out,'verified-recipient-public.json'))),f.receipt);
  validateCompletedReceiptBinding(foreignCase?{...args,stockStatus:{...args.stockStatus,case32:h(70)}}:args);
  if(captureFailure)throw sentinel;
  return {out:join(f.review.out,'05-public-completion')};
 }});
 const module=new vm.SourceTextModule(`export async function finish(){${code}}`,{context:realm});await module.link(()=>assert.fail('unexpected tail import'));await module.evaluate();return {run:module.namespace.finish,state:()=>({captureCalls,proofChecks}),sentinel};
}
for(const pair of ['ltc-wow','btc-xmr'])test(`${pair} actual completion tail saves verified proof before the receipt clip and stock views`,async t=>{
 const out=realpathSync(mkdtempSync(join(tmpdir(),'smirk-p8-capture-integration-')));t.after(()=>rmSync(out,{recursive:true,force:true}));const f=fixture(out,pair),tail=await completionTail(f),result=await tail.run();
 assert.ok(result.clips.some(clip=>clip.directory===join(out,'05-public-completion')&&clip.releaseQualified===false));assert.equal(result.completion.walletRole,f.review.wallet);assert.equal(result.completion.financialAuthority,false);assert.equal(result.withheldSavedContinuation.recorded,false);assert.equal(tail.state().captureCalls,1);
 const stockView=JSON.parse(readFileSync(join(out,'stock-status','observations.json')));
 assert.equal(stockView.fundingTxid32,result.completion.utxoFundingTxid32);
 assert.equal(stockView.frames.find(frame=>frame.state===8).stockStatusSha256,result.completion.stockStatusSha256);
});
for(const failure of ['capture-refusal','foreign-case','native-proof-refusal'])test(`${failure} cannot erase completion proof or replay funding for video`,async t=>{
 const out=realpathSync(mkdtempSync(join(tmpdir(),'smirk-p8-capture-refusal-')));t.after(()=>rmSync(out,{recursive:true,force:true}));const f=fixture(out,'btc-xmr');if(failure==='native-proof-refusal')f.receipt.nativeSignedWireMatched=false;
 const tail=await completionTail(f,{captureFailure:failure==='capture-refusal',foreignCase:failure==='foreign-case'});await assert.rejects(tail.run());
 if(failure==='native-proof-refusal'){assert.equal(tail.state().captureCalls,0);assert.equal(existsSync(join(out,'completion.json')),false);return;}
 const files=['completion.json','verified-recipient-public.json'],before=files.map(name=>readFileSync(join(out,name)));await assert.rejects(tail.run());
 for(const [i,name]of files.entries())assert.deepEqual(readFileSync(join(out,name)),before[i]);assert.equal(tail.state().captureCalls,1);
});
