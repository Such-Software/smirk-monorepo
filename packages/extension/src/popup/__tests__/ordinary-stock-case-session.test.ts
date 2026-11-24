import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR','nativePairFromAssets','nativeChainPair','nativePairCompletionBudgetSeconds',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds,...values);};
/** Exercises the actual Session method and scheduler with modeled owner observations only. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

const id='12'.repeat(32),digest='34'.repeat(32),offerId='56'.repeat(28);
const proposal=(reverse:boolean)=>Object.freeze({coin_from:reverse?'9':'3',coin_to:reverse?'3':'9',amount_from:reverse?'300':'200',amount_to:reverse?'200':'300',fee_from:'7',fee_to:'8'});
const offer=(reverse:boolean)=>Object.freeze({schema:1,kind:'offer',digest32:digest,eventId32:id,offerId28:offerId,sender33:'02'+'78'.repeat(32),route32:'9a'.repeat(32),validUntil:'4102444800',proposal:proposal(reverse)});
const ownerView=(maker:boolean)=>Object.freeze({schema:1,origin:maker?'reverse-maker-follower-v1':'reverse-requester-leader-v1',direction:'wow-for-ltc',protocolRole:maker?'follower':'leader',economicAmounts:{ltcAtoms:'200',wowAtoms:'300'},offerAmounts:{coinFrom:'9',coinTo:'3',amountFrom:'300',amountTo:'200'},phase:'offered',validUntil:4102444800});
const binding=Object.freeze({offerEventId32:id,peerAuthor32:null});
function fixture(role:'forward'|'maker'|'requester'|'forwardMaker'){
 let valid=true,sourceCurrent=true,offerRead:()=>Promise<any>=async()=>offer(role!=='forwardMaker'),sourceWait:()=>Promise<void>=async()=>{},revision=0;
 const makerView={phase:'awaiting-connect',busy:false,foregroundSuspended:false,offerEvent:id,deliveries:[{stage:'offer',eventId:id,outcome:'submitted'}]};
 const forwardMaker={view:()=>({...makerView})};
 const forwardOwner={observe:()=>({phase:'initialized',offerDigest32:digest,session32:null,checkpointDigest32:null})};
 const forward={publicSubmittedBid:()=>null,view:()=>({phase:'selected',busy:false,foregroundSuspended:false}),captureOfferEvent:(d:string,e:string)=>{if(!valid||d!==digest||e!==id)throw Error('changed');return id;}};
 const reverseOwner={observe:()=>ownerView(role==='maker'),transportBinding:()=>binding};
 const reverseView=()=>({phase:'awaiting-connect',busy:false,foregroundSuspended:false,deliveries:[{stage:'offer',eventId:id,outcome:'submitted'}]});
 const reverse={view:reverseView,publicAcceptedIntent:()=>null,publicSubmittedIntent:()=>null,publicSubmittedOffer:()=>offerRead()};
 return {role,forwardOwner,forward,forwardMaker,makerView,reverseOwner,reverse,valid:()=>valid,source:()=>sourceCurrent,revision:()=>revision,
  revoke:()=>{valid=false;},revokeSource:()=>{sourceCurrent=false;},changeRevision:()=>{revision++;},setOfferRead:(fn:()=>Promise<any>)=>{offerRead=fn;},readOffer:()=>offerRead(),sourceWait:()=>sourceWait(),setSourceWait:(fn:()=>Promise<void>)=>{sourceWait=fn;}};
}
async function model(f:ReturnType<typeof fixture>){
 const source=ts.createSourceFile('session.ts',await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const cls=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeSwapSession');assert(cls&&ts.isClassDeclaration(cls));
 const methods=['#matchesPair','#publicDirection','publicOrdinaryStockCase','#run'].map(name=>{const n=cls.members.find(x=>ts.isMethodDeclaration(x)&&x.name.getText(source)===name);assert(n);return n.getText(source);});
 const code=ts.transpileModule(`class ActualSession{
 pair=LEGACY_NATIVE_CHAIN_PAIR;
 #maker;#taker;#forwardTakerCapture;#reverseMaker;#reverseMakerOwner;#reverseRequester;#reverseRequesterOwner;#reverseRequesterOffer;#reverseLeader;
 #wallet={fingerprint:'wallet'};#backend={url:'backend'};#style='test';#relays=Object.freeze(['relay']);#revision=0;#busy=false;#foregroundJobs=0;#notice=null;#backupPreparationFailure;#jobs=new Set();
 constructor(){if(f.role==='forwardMaker'){this.#maker=f.forwardMaker;}else if(f.role==='forward'){this.#taker=f.forward;this.#forwardTakerCapture={digest32:digest,eventId32:id,offer:offer(false),owner:f.forwardOwner};}else if(f.role==='maker'){this.#reverseMaker=f.reverse;this.#reverseMakerOwner=f.reverseOwner;}else{this.#reverseRequester=f.reverse;this.#reverseRequesterOwner=f.reverseOwner;this.#reverseRequesterOffer=offer(true);}}
 #check(){if(!f.valid())throw Error('closed');}#takerForeground(){this.#check();}#reverseCurrent(){return f.valid();}#emit(){return ++this.#revision;}#recordFailure(){}
 changeRevision(){this.#revision++;} replaceMaker(){this.#maker={};} ${methods.join('\n')}
 }`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const policy=()=>({source:{nativeInputsDigest32:id,productWasmDigest32:id,productGlueDigest32:id,walletWasmDigest32:id}});
 const clsModel=compileWithPair('f','digest','id','offer','ordinaryPublicNativeSource','readNativeSwapSourcePolicy','settlementBackendIdentity','NativeSwapSessionRefusal','refuse','currentOrdinaryFollowerAdmission','currentHistoricalFollowerSupport','currentOrdinaryReverseMakerAdmission','currentHistoricalReverseMakerSupport','currentOrdinaryReverseRequesterAdmission','currentHistoricalReverseRequesterSupport','ORDINARY_LEADER_BUILD_SURFACE','currentOrdinaryLeaderAdmission','currentHistoricalLeaderSupport','exportOrdinaryMakerPublicOffer',code+';return ActualSession;')(
 f,digest,id,offer,async()=>{await f.sourceWait();return {source:Object.freeze({sourceCommit40:'ab'.repeat(20),...policy().source}),clientSourceCommit40:'cd'.repeat(20),assertCurrent(){if(!f.source())throw Error('source');}};},
 ()=>({takerAuthoring:'available',makerAuthoring:'available'}),()=>id,Error,()=>{throw Error('refused');},policy,policy,policy,policy,policy,policy,'browser',policy,policy,async(maker:unknown)=>{assert.equal(maker,f.forwardMaker);const value=await f.readOffer();return {offer:value,assertCurrent(){if(!f.valid())throw Error('owner');}};});
 return new clsModel();
}
for(const [role,expected] of [['forward','forward-requester-follower'],['forwardMaker','forward-maker-leader'],['maker','reverse-maker-follower'],['requester','reverse-requester-leader']] as const){
 test(`actual Session public facts retain ${role} ownership and chain amounts`,async()=>{
  const f=fixture(role),s=await model(f),value=await s.publicOrdinaryStockCase();assert.equal(value.role,expected);assert.equal(value.offer.eventId32,id);assert.equal(value.offer.offerId28,offerId);
  assert.deepEqual(value.economicAmounts,{ltcAtoms:'200',wowAtoms:'300'});assert.equal(value.financialAuthority,false);assert.equal(value.stockReceiptVerified,false);assert(Object.isFrozen(value));
  assert(!('sign' in value));assert(!('budget' in value));assert(!('wire' in value));
 });
}
test('actual Session facts refuse stale wallet, changed source, copied receiver and caller arguments',async()=>{
 const f=fixture('forward'),s=await model(f);f.revoke();await assert.rejects(s.publicOrdinaryStockCase());
 const g=fixture('forward'),t=await model(g);g.revokeSource();await assert.rejects(t.publicOrdinaryStockCase());
 const h=fixture('forward'),u=await model(h);await assert.rejects(u.publicOrdinaryStockCase.call({}));
 let touched=false;const arg=new Proxy({}, {get(){touched=true;throw Error('getter');}});await assert.rejects(u.publicOrdinaryStockCase(arg));assert.equal(touched,false);
});
test('actual Session facts reject an owner or revision changed during the retained offer read',async()=>{
 const f=fixture('maker'),s=await model(f);let finish!:(v:any)=>void;f.setOfferRead(()=>new Promise(r=>{finish=r;}));const pending=s.publicOrdinaryStockCase();
 await new Promise(r=>setImmediate(r));f.revoke();finish(offer(true));await assert.rejects(pending);
 const g=fixture('maker'),t=await model(g);g.setOfferRead(()=>new Promise(r=>{finish=r;}));const stale=t.publicOrdinaryStockCase();await new Promise(r=>setImmediate(r));t.changeRevision();finish(offer(true));await assert.rejects(stale);
});

test('actual forward maker Session refuses unknown delivery, owner mutation and stale revision',async()=>{
 for(const change of ['unknown','event','phase','busy','suspended'] as const){
  const f=fixture('forwardMaker'),s=await model(f);
  if(change==='unknown')f.makerView.deliveries[0]!.outcome='unknown';
  else if(change==='event')f.makerView.offerEvent='cd'.repeat(32);
  else if(change==='phase')f.makerView.phase='awaiting-bid';
  else if(change==='busy')f.makerView.busy=true;
  else f.makerView.foregroundSuspended=true;
  await assert.rejects(s.publicOrdinaryStockCase());
 }
 const f=fixture('forwardMaker'),s=await model(f);let finish!:()=>void;
 f.setSourceWait(()=>new Promise<void>(resolve=>{finish=resolve;}));const pending=s.publicOrdinaryStockCase();
 await new Promise(resolve=>setImmediate(resolve));f.makerView.offerEvent='cd'.repeat(32);finish();await assert.rejects(pending);
 const changed=fixture('forwardMaker'),v=await model(changed);changed.setSourceWait(()=>new Promise<void>(resolve=>{finish=resolve;}));const foreign=v.publicOrdinaryStockCase();
 await new Promise(resolve=>setImmediate(resolve));v.replaceMaker();finish();await assert.rejects(foreign);
 const g=fixture('forwardMaker'),t=await model(g);g.setSourceWait(()=>new Promise<void>(resolve=>{finish=resolve;}));const stale=t.publicOrdinaryStockCase();
 await new Promise(resolve=>setImmediate(resolve));t.changeRevision();finish();await assert.rejects(stale);
 const h=fixture('forwardMaker'),u=await model(h);h.revokeSource();await assert.rejects(u.publicOrdinaryStockCase());
 await assert.rejects(u.publicOrdinaryStockCase.call({}));
 let touched=false;const arg=new Proxy({}, {get(){touched=true;throw Error('getter');}});await assert.rejects(u.publicOrdinaryStockCase(arg));assert.equal(touched,false);
});

test('actual submitted reverse offer reader rejects unknown, expired and changed cached frames',async()=>{
 const {createHash}=await import('node:crypto');const hash=(wire:Uint8Array)=>createHash('sha256').update(wire).digest('hex');
 const source=ts.createSourceFile('coordinator.ts',await readFile(new URL('../native-reverse-coordinators.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const cls=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeReverseMakerCoordinator');assert(cls&&ts.isClassDeclaration(cls));
 const method=cls.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(source)==='publicSubmittedOffer');assert(method);
 const body=method.getText(source).replace("await import('./protocol-owner')",'await loadInspector()');assert.notEqual(body,method.getText(source));
 const code=ts.transpileModule(`class ActualReader{frames=new Map();deliveries=new Map();busy=false;receiving=false;emitting=false;now=100;check(){return this.now;} ${body}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 let inspect=async(wire:Uint8Array)=>({digest32:hash(wire),eventId32:id});
 const Reader=compileWithPair('loadInspector','reverseHash','reverseRefuse',code+';return ActualReader;')(()=>Promise.resolve({inspectNativeReverseOffer:(wire:Uint8Array)=>inspect(wire)}),hash,()=>{throw Error('refused');});
 const reader=new Reader(),wire=new Uint8Array([1,2,3]),frame={wire,eventId:id,expires:200,semanticDeadline:200};reader.frames.set('offer',frame);
 reader.deliveries.set('offer',{eventId:id,outcome:'unknown'});await assert.rejects(reader.publicSubmittedOffer());
 reader.deliveries.set('offer',{eventId:id,outcome:'submitted'});assert.equal((await reader.publicSubmittedOffer()).digest32,hash(wire));
 reader.now=200;await assert.rejects(reader.publicSubmittedOffer());reader.now=100;
 let finish!:(v:any)=>void;inspect=()=>new Promise(r=>{finish=r;});const pending=reader.publicSubmittedOffer();await new Promise(r=>setImmediate(r));wire[0]=9;finish({digest32:hash(new Uint8Array([1,2,3])),eventId32:id});await assert.rejects(pending);
});

for(const role of ['forward','maker','requester'] as const){
 test(`actual ${role} Session facts refuse owner mutation and source drift during the read`,async()=>{
  const f=fixture(role),s=await model(f);let finish!:()=>void;f.setSourceWait(()=>new Promise<void>(r=>{finish=r;}));
  const pending=s.publicOrdinaryStockCase();await new Promise(r=>setImmediate(r));
  if(role==='forward')f.forwardOwner.observe=()=>({phase:'connect',offerDigest32:digest,session32:null,checkpointDigest32:null});
  else f.reverseOwner.observe=()=>({...ownerView(role==='maker'),phase:'changed'});
  finish();await assert.rejects(pending);
  const g=fixture(role),t=await model(g);g.setSourceWait(()=>new Promise<void>(r=>{finish=r;}));
  const drift=t.publicOrdinaryStockCase();await new Promise(r=>setImmediate(r));g.revokeSource();finish();await assert.rejects(drift);
 });
}
