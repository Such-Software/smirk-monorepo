import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR','nativePairFromAssets','nativeChainPair','nativePairCompletionBudgetSeconds',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds,...values);};
/** Actual Session methods with modeled retained owner/source, never a funding effect. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

const digest='11'.repeat(32),event='22'.repeat(32);
const artifact={nativeInputsDigest32:digest,productWasmDigest32:digest,productGlueDigest32:digest,walletWasmDigest32:digest};
class SessionRefusal extends Error {constructor(readonly cause:string){super(cause);}}
const refuse=(cause:string):never=>{throw new SessionRefusal(cause);};
function fixture(){
 let initial=false,historical=true,product=true,source=true,wallet=true,owner=true,reverse=false,funded=true,suspended=false,historyVersion=1;
 let releaseGesture:(()=>void)|undefined,onEmit=()=>{};const calls:string[]=[];
 const native={observe(){if(!owner)throw Error('owner revoked');return {offerDigest32:digest};}};
 const taker:any={view:()=>({phase:'deposit-observed',foregroundSuspended:suspended,signedDeposit:funded?{txid32:digest}:null,depositOutcome:funded?'submitted':'none'}),
  captureOfferEvent:(d:string,e:string)=>{if(!owner||suspended||d!==digest||e!==event)throw Error('owner mismatch');return e;},
  fileGesture:()=>{calls.push('file');return new Promise<void>(resolve=>{releaseGesture=resolve;});}};
 for(const name of ['prepareConnect','acceptAck','prepareBid','verifyAccept','prepareMsg3','retainLock','prepareRecovery','prepareFile','verifyFile','prepareDeposit','broadcastDeposit','reconcileDeposit','observeDeposit','prepareClaim','observeClaimCredit','prepareSwipe','prepareSweep','signSweep','resumeForeground','stopListening'])taker[name]=async()=>{calls.push(name);};
 taker.resumeForeground=async()=>{calls.push('resumeForeground');suspended=false;};taker.listen=()=>{calls.push('listen');};taker.publish=async()=>{calls.push('publish');};taker.dispatch=async()=>{calls.push('dispatch');};
 const policy=()=>historical?{source:artifact,version:historyVersion}:null;
 const f={taker,native,calls,policy,initial:()=>initial,product:()=>product,source:()=>source,wallet:()=>wallet,reverse:()=>reverse,
  emit:()=>onEmit(),setOnEmit:(fn:()=>void)=>{onEmit=fn;},setInitial:(v:boolean)=>{initial=v;},setHistory:(v:boolean)=>{historical=v;},setProduct:(v:boolean)=>{product=v;},setSource:(v:boolean)=>{source=v;},setWallet:(v:boolean)=>{wallet=v;},setOwner:(v:boolean)=>{owner=v;},setReverse:(v:boolean)=>{reverse=v;},setSuspended:(v:boolean)=>{suspended=v;},setFunded:(v:boolean)=>{funded=v;},changeHistory:()=>{historyVersion++;},releaseGesture:()=>releaseGesture?.()};
 return f;
}
async function model(f:ReturnType<typeof fixture>){
 const tree=ts.createSourceFile('session.ts',await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const original=tree.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='NativeSwapSession');assert(original&&ts.isClassDeclaration(original));
 const extract=(name:string)=>{const member=original.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(tree)===name);assert(member);return member.getText(tree);};
 const methods=['#run','#takerContext','#forwardFollowerHistorical','#takerAvailability','requestTaker','takerFileGesture'].map(extract).join('\n');
 const code=ts.transpileModule(`class ActualSession {
 pair=LEGACY_NATIVE_CHAIN_PAIR;
 #style='namespaced';#continuationPaused=false;#controller=new AbortController();#walletSignal=new AbortController().signal;
 #authorizedFollower;#taker=f.taker;#reverseMaker=undefined;#forwardTakerCapture={digest32:digest,eventId32:event,offer:{},owner:f.native,coordinator:f.taker,historicalIdentity:JSON.stringify(f.policy()),source:{source:artifact,assertCurrent(){if(!f.source())throw Error('source changed');}}};
 #scopeKey='scope';#revision=0;#closing=undefined;#busy=false;#foregroundJobs=0;#notice=null;#backupPreparationFailure;#jobs=new Set();#wallet={seed:new Uint8Array(64)};#walletExpiry=Date.now()+20000000;
 #check(){if(!f.wallet())throw Error('wallet changed');}#hasReverse(){return f.reverse();}#reverseCurrent(){return false;}#emit(){f.emit();return ++this.#revision;}#recordFailure(){}
 context(){return {scopeKey:this.#scopeKey,revision:this.#revision};} availability(){return this.#takerAvailability();}
 dropCapture(){this.#forwardTakerCapture=undefined;}replaceFollower(){this.#taker={...f.taker};} ${methods}
 }`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const Session=compileWithPair('f','digest','event','artifact','currentHistoricalFollowerSupport','readNativeSwapSourcePolicy','readNativeReverseSourcePolicy','isActionPopup','NativeSwapSessionRefusal','refuse','takerActions',code+';return ActualSession;')(
  f,digest,event,artifact,f.policy,()=>({takerAuthoring:f.initial()?'available':'unavailable',followerRecovery:f.product()?'available':'unavailable'}),()=>({historicalMaker:false}),()=>false,SessionRefusal,refuse,
  new Set(['prepare-connect','publish-connect','accept-ack','prepare-bid','publish-bid','verify-accept','prepare-msg3','publish-msg3','listen','stop-listening','retain-lock','prepare-recovery','prepare-file','verify-file','prepare-deposit','broadcast-deposit','reconcile-deposit','observe-deposit','prepare-claim','dispatch-claim','observe-claim-credit','prepare-swipe','dispatch-swipe','prepare-sweep','sign-sweep','dispatch-wow-sweep','resume']));
 return new Session();
}

test('funded genuine forward follower retains claim, observation and backup actions with historical source only',async()=>{
 for(const [action,expected,id] of [['observe-deposit','observeDeposit',undefined],['prepare-claim','prepareClaim',digest],['dispatch-claim','dispatch',undefined],['observe-claim-credit','observeClaimCredit',undefined],['prepare-sweep','prepareSweep',undefined],['prepare-file','prepareFile',undefined]] as const){
  const f=fixture(),s=await model(f);assert.equal(s.availability(),'available');await s.requestTaker(action,s.context(),id);assert.deepEqual(f.calls,[expected]);
 }
});
test('historical-only never starts a new negotiation or prepares or broadcasts a deposit',async()=>{
 for(const action of ['prepare-connect','publish-connect','prepare-bid','prepare-deposit','broadcast-deposit']){const f=fixture(),s=await model(f);await assert.rejects(s.requestTaker(action,s.context()),{cause:'unavailable'});assert.deepEqual(f.calls,[]);}
 const f=fixture(),s=await model(f);f.setInitial(true);await s.requestTaker('prepare-deposit',s.context());assert.deepEqual(f.calls,['prepareDeposit']);
});
test('historical actions require funded retained owner, unchanged history, product, wallet and source',async()=>{
 for(const change of ['unfunded','history','history-drift','product','source','wallet','owner','reverse','capture','follower'] as const){
  const f=fixture(),s=await model(f);if(change==='unfunded')f.setFunded(false);else if(change==='history')f.setHistory(false);else if(change==='history-drift')f.changeHistory();else if(change==='product')f.setProduct(false);else if(change==='source')f.setSource(false);else if(change==='wallet')f.setWallet(false);else if(change==='owner')f.setOwner(false);else if(change==='reverse')f.setReverse(true);else if(change==='capture')s.dropCapture();else s.replaceFollower();
  await assert.rejects(async()=>s.requestTaker('observe-claim-credit',s.context()),change);assert.deepEqual(f.calls,[],change);
 }
});
test('real Session file gesture uses historical source and refuses revocation during the gesture',async()=>{
 const f=fixture(),s=await model(f);const pending=s.takerFileGesture('save',s.context());assert.deepEqual(f.calls,['file']);f.releaseGesture();await pending;
 const g=fixture(),other=await model(g);const changed=other.takerFileGesture('reopen',other.context());g.setSource(false);g.releaseGesture();await assert.rejects(changed);assert.deepEqual(g.calls,['file']);
 const h=fixture(),blocked=await model(h);h.setFunded(false);await assert.rejects(blocked.takerFileGesture('save',blocked.context()),{cause:'unavailable'});assert.deepEqual(h.calls,[]);
});


test('queued historical action refuses source withdrawal before the retained owner is called',async()=>{
 const f=fixture(),s=await model(f);f.setOnEmit(()=>f.setSource(false));await assert.rejects(s.requestTaker('observe-claim-credit',s.context()));assert.deepEqual(f.calls,[]);
});


test('an observation whose source changes while pending is not returned as current',async()=>{
 const f=fixture(),s=await model(f);let release!:()=>void;
 f.taker.observeClaimCredit=()=>{f.calls.push('observeClaimCredit');return new Promise<void>(resolve=>{release=resolve;});};
 const pending=s.requestTaker('observe-claim-credit',s.context());await new Promise<void>(resolve=>setImmediate(resolve));
 f.setSource(false);release();await assert.rejects(pending);assert.deepEqual(f.calls,['observeClaimCredit']);
});


test('historical-only suspended follower can resume but cannot run recovery before resumption',async()=>{
 const f=fixture(),s=await model(f);f.setSuspended(true);
 await assert.rejects(s.requestTaker('observe-claim-credit',s.context()),{cause:'unavailable'});assert.deepEqual(f.calls,[]);
 await s.requestTaker('resume',s.context());assert.deepEqual(f.calls,['resumeForeground']);
 await s.requestTaker('observe-claim-credit',s.context());assert.deepEqual(f.calls,['resumeForeground','observeClaimCredit']);
});
