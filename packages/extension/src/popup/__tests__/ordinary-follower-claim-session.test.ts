import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR','nativePairFromAssets','nativeChainPair','nativePairCompletionBudgetSeconds',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds,...values);};
/** Actual Session method and scheduler with modeled owner observations, no financial effects. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
const id='11'.repeat(32),digest='22'.repeat(32),offerId='33'.repeat(28),bidId='44'.repeat(28);
function fixture(){
 let valid=true,sourceCurrent=true,policyCurrent=true,revision=0,observationVersion=0,wait=async()=>{};
 const offer={offerId28:offerId,eventId32:id,digest32:digest,validUntil:'1',proposal:{coin_from:'3',coin_to:'9',amount_from:'200',amount_to:'300'}};
 const claim=()=>({schema:1,kind:'forward-follower-claim-observation',offerDigest32:digest,session32:id,checkpointDigest32:id,
  bid:{id28:bidId,eventId32:id,frameDigest32:id},deposit:{txid32:id},claim:{state:'verified',transaction32:id,receivedAtoms:'199',feeAtoms:'1',confirmations:6,minimumConfirmations:6,chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false},observedAt:100,version:observationVersion,financialAuthority:false,stockReceiptVerified:false});
 const taker={publicForwardClaimObservation:claim,captureOfferEvent:(d:string,e:string)=>{if(d!==digest||e!==id)throw Error('changed');return e;}};
 return {offer,taker,valid:()=>valid,source:()=>sourceCurrent,policy:()=>policyCurrent,revision:()=>revision,wait:()=>wait(),
  revoke:()=>{valid=false;},revokeSource:()=>{sourceCurrent=false;},revokePolicy:()=>{policyCurrent=false;},changeRevision:()=>{revision++;},changeObservation:()=>{observationVersion++;},setWait:(fn:()=>Promise<void>)=>{wait=fn;}};
}
async function model(f:ReturnType<typeof fixture>){
 const source=ts.createSourceFile('session.ts',await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const cls=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeSwapSession');assert(cls&&ts.isClassDeclaration(cls));
 const methods=['#matchesPair','#publicDirection','publicOrdinaryFollowerClaimObservation','#run'].map(name=>{const n=cls.members.find(x=>ts.isMethodDeclaration(x)&&x.name.getText(source)===name);assert(n);return n.getText(source);});
 const code=ts.transpileModule(`class ActualSession {
 pair=LEGACY_NATIVE_CHAIN_PAIR;
 #taker=f.taker;#forwardTakerCapture={digest32:digest,eventId32:id,offer:f.offer};#relays=Object.freeze(['wss://relay.invalid/']);
 #wallet={fingerprint:'wallet'};#backend={url:'backend'};#style='test';#revision=0;#busy=false;#foregroundJobs=0;#notice=null;#backupPreparationFailure;#jobs=new Set();
 #check(){if(!f.valid())throw Error('closed');}#takerForeground(){this.#check();}#hasReverse(){return false;}#emit(){return ++this.#revision;}#recordFailure(){}
 changeRevision(){this.#revision++;} ${methods.join('\n')}
 }`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const sourceFields={nativeInputsDigest32:id,productWasmDigest32:id,productGlueDigest32:id,walletWasmDigest32:id};
 const Session=compileWithPair('f','digest','id','ordinaryPublicNativeSource','readNativeSwapSourcePolicy','settlementBackendIdentity','NativeSwapSessionRefusal','refuse','currentHistoricalFollowerSupport',code+';return ActualSession;')(
  f,digest,id,async()=>{await f.wait();return {source:sourceFields,clientSourceCommit40:'ab'.repeat(20),assertCurrent(){if(!f.source())throw Error('source');}};},
  ()=>({followerRecovery:'available'}),()=>id,Error,()=>{throw Error('refused');},()=>f.policy()?{source:sourceFields}:null);
 return new Session();
}
test('actual Session publishes only recent retained follower claim data, including after offer expiry',async()=>{
 const f=fixture(),session=await model(f),value=await session.publicOrdinaryFollowerClaimObservation();
 assert.equal(value.offerId28,offerId);assert.equal(value.observation.bid.id28,bidId);assert.equal(value.observation.claim.receivedAtoms,'199');
 assert.equal(value.financialAuthority,false);assert.equal(value.stockReceiptVerified,false);assert.equal(value.completedStockCustody,false);assert(Object.isFrozen(value));
 assert(!('sign' in value));assert(!('wire' in value));assert(!('budget' in value));
});
test('actual Session refuses stale wallet, copied receiver, arguments and policy closure',async()=>{
 const f=fixture(),s=await model(f);f.revoke();await assert.rejects(s.publicOrdinaryFollowerClaimObservation());
 const g=fixture(),t=await model(g);g.revokePolicy();await assert.rejects(t.publicOrdinaryFollowerClaimObservation());
 const h=fixture(),u=await model(h);await assert.rejects(u.publicOrdinaryFollowerClaimObservation.call({}));
 let touched=false;const arg=new Proxy({}, {get(){touched=true;throw Error('getter');}});await assert.rejects(u.publicOrdinaryFollowerClaimObservation(arg));assert.equal(touched,false);
});
for(const change of ['wallet','source','policy','revision','observation'] as const){
 test(`actual Session refuses ${change} drift across its artifact read`,async()=>{
  const f=fixture(),s=await model(f);let release!:()=>void;f.setWait(()=>new Promise<void>(yes=>{release=yes;}));
  const pending=s.publicOrdinaryFollowerClaimObservation();await new Promise<void>(yes=>setImmediate(yes));
  if(change==='wallet')f.revoke();else if(change==='source')f.revokeSource();else if(change==='policy')f.revokePolicy();else if(change==='revision')s.changeRevision();else f.changeObservation();
  release();await assert.rejects(pending);
 });
}

test('actual completed-claim availability follows historical support and the retained owner, not initial trade admission',async()=>{
 const source=ts.createSourceFile('session.ts',await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const cls=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeSwapSession');assert(cls&&ts.isClassDeclaration(cls));
 const method=cls.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(source)==='#canPublicFollowerClaim');assert(method);
 const code=ts.transpileModule(`class ActualAvailability {
 pair=LEGACY_NATIVE_CHAIN_PAIR;
 #closing=false;#busy=false;#foregroundJobs=0;#taker=f.taker;#forwardTakerCapture={digest32:digest,eventId32:id};
 #hasReverse(){return f.reverse;}#takerForeground(){if(!f.foreground)throw Error('background');}
 setBusy(){this.#busy=true;}setJobs(){this.#foregroundJobs=1;}available(){return this.#canPublicFollowerClaim();}${method.getText(source)}
 }`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const f={reverse:false,foreground:true,historical:true,product:true,taker:{publicForwardClaimObservation:()=>({offerDigest32:digest}),captureOfferEvent:(d:string,e:string)=>d===digest?e:''}};
 const Session=compileWithPair('f','digest','id','currentHistoricalFollowerSupport','readNativeSwapSourcePolicy',code+';return ActualAvailability;')(
  f,digest,id,()=>f.historical?{}:null,()=>({followerRecovery:f.product?'available':'unavailable',takerAuthoring:'unavailable'}));
 assert.equal(new Session().available(),true);
 for(const change of ['historical','product','foreground','reverse','owner'] as const){
  f.historical=true;f.product=true;f.foreground=true;f.reverse=false;f.taker.publicForwardClaimObservation=()=>({offerDigest32:digest});
  if(change==='historical')f.historical=false;else if(change==='product')f.product=false;else if(change==='foreground')f.foreground=false;else if(change==='reverse')f.reverse=true;else f.taker.publicForwardClaimObservation=()=>{throw Error('stale owner');};
  assert.equal(new Session().available(),false);
 }
 f.historical=true;f.product=true;f.foreground=true;f.reverse=false;f.taker.publicForwardClaimObservation=()=>({offerDigest32:digest});
 const busy=new Session();busy.setBusy();assert.equal(busy.available(),false);const jobs=new Session();jobs.setJobs();assert.equal(jobs.available(),false);
});
