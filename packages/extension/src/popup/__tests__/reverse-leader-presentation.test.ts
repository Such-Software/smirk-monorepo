import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR','nativePairFromAssets','nativeChainPair','nativePairCompletionBudgetSeconds',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds,...values);};
/** Actual private presentation/registration bodies with modeled native metadata and store reads. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {makerSettlementRequest} from '../native-maker-settlement-policy';
import {ordinaryLeaderActionProjection as actualActionProjection} from '../native-ordinary-leader-admission';

async function model(actualProjection=false){
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=new Set(['leaderSettlementPresentation','ordinaryLeaderPresentation','refreshLeaderPresentation','dispatchLeaderSettlement','registerLeaderSettlementIn','refreshOrdinaryLeaderPresentation','dispatchOrdinaryLeaderSettlement','ordinaryReverseLeaderPresentation','refreshOrdinaryReverseLeaderPresentation','dispatchOrdinaryReverseLeaderSettlement','historicalLeaderMap','historicalLeaderPresentation','refreshHistoricalLeaderPresentation','dispatchHistoricalLeaderSettlement']);
 const nodes=tree.statements.filter(row=>ts.isFunctionDeclaration(row)&&row.name&&names.has(row.name.text)||ts.isVariableStatement(row)&&row.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&['reverseLeaderOwners','historicalSettlementSources'].includes(d.name.text)));
 const code=ts.transpileModule(nodes.map(row=>row.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const ordinarySettlementOwners=new WeakMap(),ordinaryMakerOwners=new WeakMap(),ordinaryMakerSessions=new WeakMap();
 let blocked=false,readGate:Promise<void>=Promise.resolve(),effectGate:Promise<void>=Promise.resolve(),effectEntered:()=>void=()=>{},nativeBusy=false,funded=0,reads=0,observed=0,fundingPhase='ReservedUnsigned';
 const metadata={session32:'11'.repeat(32),graphDigest32:'22'.repeat(32),unsignedLockTxid:'33'.repeat(32),capsuleDigest32:'44'.repeat(32),watchAcknowledged:false,checkpointDigest32:'55'.repeat(32),checkpointRevision:'1',fundingObserved:false,effects:[]};
 const native={metadata:()=>{if(nativeBusy)throw Error('native busy');return metadata;}},host={},session={checkOwner(){if(blocked)throw Error('revoked');}},source={initial:{limits:{ltcPrincipalAtoms:'1000',ltcFundingFeeAtoms:'100'}},check(_initial:boolean){if(blocked)throw Error('revoked');}};
 const effect=async(watch:boolean)=>{nativeBusy=true;effectEntered();try{await effectGate;if(watch)Object.assign(metadata,{watchAcknowledged:true,capsuleDigest32:'66'.repeat(32),checkpointDigest32:'77'.repeat(32),checkpointRevision:'2'});}finally{nativeBusy=false;}};
 const handle={metadata:()=>native.metadata(),readyBackupFileView:()=>({phase:'verified'}),async fundLock(){funded++;return {ok:true};},async registerWowWatch(){await effect(true);},async observeWowDeposit(){observed++;await effect(false);}};
 const deps={ProtocolOwnerRefusal:Error,ordinarySettlementOwners,ordinaryMakerOwners,ordinaryMakerSessions,nativeSwapSettlementView:(value:unknown)=>value,ordinaryLeaderActionProjection:actualProjection?actualActionProjection:(_metadata:unknown,phase:string,original:boolean,verified:boolean)=>phase==='ReservedUnsigned'&&original&&verified?['fund-lock']:[],makerSettlementRequest,canonicalJson:JSON.stringify,async readLeaderSettlementFundingPhase(actualHost:unknown){assert.equal(actualHost,host);reads++;await readGate;return {state:fundingPhase,capsuleDigest32:null};},fail(cause:string){throw Error(cause);}};
 const api=compileWithPair(...Object.keys(deps),code+';return {reverseLeaderOwners,registerLeaderSettlementIn,ordinaryLeaderPresentation,ordinaryReverseLeaderPresentation,refreshOrdinaryLeaderPresentation,refreshOrdinaryReverseLeaderPresentation,dispatchOrdinaryLeaderSettlement,dispatchOrdinaryReverseLeaderSettlement,historicalSettlementSources,historicalLeaderPresentation,refreshHistoricalLeaderPresentation,dispatchHistoricalLeaderSettlement};')(...Object.values(deps));
 return {api,metadata,native,host,session,source,handle,ordinarySettlementOwners,ordinaryMakerOwners,ordinaryMakerSessions,revoke(){blocked=true;},hold(promise:Promise<void>){readGate=promise;},holdEffect(promise:Promise<void>,entered:()=>void){effectGate=promise;effectEntered=entered;},setPhase(value:string){fundingPhase=value;},counts:()=>({funded,reads,observed})};
}

/** Actual Session view/policy/snapshot bodies with only surrounding state modeled. */
async function sessionViewModel(f:any,kind:'forward'|'reverse'|'historical',owner:object){
 const source=await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('session.ts',source,ts.ScriptTarget.Latest,true),klass=tree.statements.find(row=>ts.isClassDeclaration(row)&&row.name?.text==='NativeSwapSession');assert.ok(klass&&ts.isClassDeclaration(klass));
 const methods=['#settlementPolicy','view','#snapshot'].map(name=>{const node=klass.members.find(row=>ts.isMethodDeclaration(row)&&row.name.getText(tree)===name);assert.ok(node);return node.getText(tree);}).join('\n');
 const body=`class SessionView {
 pair=LEGACY_NATIVE_CHAIN_PAIR;
  #closing=false;#maker;#firstCaseOwner;#reverseLeaderOwner;#settlement;#backupFile={phase:'not-prepared',platform:'browser'};#scopeKey='scope';#revision=1;#busy=true;#foregroundJobs=0;#backend={url:'http://127.0.0.1'};#style='namespaced';
  #reverseMaker;#reverseMakerMaxFee;#reverseRequester;#reverseLeader;#reverseOffers=new Map();#taker;#takerTerms;#authorizedFollower;#continuationPaused=false;#followerRecovery;#offers=new Map();#offerScan='idle';#settlementView={state:'ready'};#fundedRecoveryView=null;#recoveries={state:'not-loaded'};#relays=[];#proposal=null;#notice=null;#backupPreparationFailure;
  constructor(handle,kind,owner){this.#settlement=handle;if(kind==='forward')this.#maker={view:()=>({phase:'active'})};if(kind==='reverse')this.#reverseLeaderOwner=owner;}
  // Public follower claims and private Alice continuation and history are outside this modeled role view.
  #privateContinuation=null;#privateDepositObservation=null;#privateRetainedHistory=null;
  #currentDepositCandidates(){return Object.freeze([])}
  #privateAliceAvailable(){return false}
  #privateRetainedHistoryAvailable(){return false}
  #canPublicFollowerClaim(){return false}
  #check(){} #firstTerms(){return null} #firstPresentation(){throw Error('unexpected first case')} #readBackupFile(){} #availability(){return {state:'ready'}} #firstAvailability(){return {state:'ready'}} #reverseReady(){return 'unavailable'} #reverseCurrent(){return 'unavailable'} #captureCase(){return null} #takerAvailability(){return 'unavailable'}
  ${methods}
 }`;
 const code=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const Class=compileWithPair('ordinaryLeaderPresentation','ordinaryReverseLeaderPresentation','historicalLeaderPresentation','settlementBackendIdentity','readNativeReverseSourcePolicy',code+';return SessionView;')(f.api.ordinaryLeaderPresentation,f.api.ordinaryReverseLeaderPresentation,f.api.historicalLeaderPresentation,()=> 'synthetic',()=>({historicalMaker:'unavailable',historicalRequester:'unavailable'}));
 return new Class(f.handle,kind,owner);
}

test('actual Session snapshots remain unavailable while native actions run, then validate their result for every role map',async()=>{
 for(const kind of ['forward','reverse','historical'] as const){
  const f=await model(true),owner={};
  if(kind==='forward')await f.api.registerLeaderSettlementIn(f.ordinarySettlementOwners,f.handle,f.native,f.host,f.session,f.source,true);
  else if(kind==='reverse'){f.api.reverseLeaderOwners.registerContinuation(owner,f.session,f.source);await f.api.reverseLeaderOwners.registerSettlement(f.handle,f.native,f.host,f.session,f.source);}
  else {f.setPhase('Submitted');f.metadata.fundingObserved=true;const source={initial:null,check(initial:boolean){assert.equal(initial,false);f.session.checkOwner();}};await f.api.registerLeaderSettlementIn(f.api.reverseLeaderOwners.settlements,f.handle,f.native,f.host,f.session,source,false);f.api.historicalSettlementSources.set(f.handle,{reverse:true,source});}
  const manager=await sessionViewModel(f,kind,owner);let release!:()=>void,entered!:()=>void;const started=new Promise<void>(yes=>{entered=yes;}),gate=new Promise<void>(yes=>{release=yes;});f.holdEffect(gate,entered);
  const pending=kind==='forward'?f.api.dispatchOrdinaryLeaderSettlement(f.handle,{action:'register-wow-watch'}):kind==='reverse'?f.api.dispatchOrdinaryReverseLeaderSettlement(f.handle,{action:'register-wow-watch'}):f.api.dispatchHistoricalLeaderSettlement(f.handle,{action:'observe-wow',transaction32:'88'.repeat(32)});
  await started;assert.throws(()=>f.native.metadata(),/native busy/);const during=manager.view();assert.equal(during.settlementPreparation,'unavailable');assert.deepEqual(during.settlementActions,[]);release();assert.equal(await pending,true);
  const after=manager.view();assert.equal(after.privateContinuationAvailable,false);assert.deepEqual(after.wowDepositCandidates,[]);assert.equal(after.settlementPreparation,'available');if(kind!=='historical')assert.ok(after.settlementActions.includes('register-wow-watch'));else assert.ok(after.settlementActions.includes('observe-wow'));
  f.metadata.capsuleDigest32='99'.repeat(32);assert.throws(()=>manager.view());
 }
});

test('reverse presentation requires its private continuation and settlement registration, with no forward alias',async()=>{
 const f=await model(),owner={};
 assert.equal(f.api.ordinaryReverseLeaderPresentation(owner).settlementPreparation,'unavailable');
 f.api.reverseLeaderOwners.registerContinuation(owner,f.session,f.source);
 assert.equal(f.api.ordinaryReverseLeaderPresentation(owner).settlementPreparation,'available');
 assert.equal(f.api.ordinaryReverseLeaderPresentation({...owner}).settlementPreparation,'unavailable');
 assert.equal(f.api.ordinaryLeaderPresentation(owner).settlementPreparation,'unavailable');
 await f.api.reverseLeaderOwners.registerSettlement(f.handle,f.native,f.host,f.session,f.source);
 assert.ok(f.api.ordinaryReverseLeaderPresentation(owner,f.handle).settlementActions.includes('fund-lock'));
 assert.equal(f.api.ordinaryLeaderPresentation(undefined,f.handle).settlementPreparation,'unavailable');
 assert.equal(f.api.ordinaryReverseLeaderPresentation(owner,{...f.handle}).settlementPreparation,'unavailable');
 assert.throws(()=>f.api.reverseLeaderOwners.registerContinuation({},f.session,f.source));
 await assert.rejects(f.api.registerLeaderSettlementIn(f.ordinarySettlementOwners,f.handle,f.native,f.host,f.session,f.source,true));
 f.revoke();assert.throws(()=>f.api.ordinaryReverseLeaderPresentation(owner,f.handle));
});

test('overlapping cross-role registrations cannot overwrite the first admitted handle',async()=>{
 const f=await model();let release!:()=>void;f.hold(new Promise<void>(yes=>{release=yes;}));
 const reverse=f.api.reverseLeaderOwners.settlements;
 const first=f.api.registerLeaderSettlementIn(f.ordinarySettlementOwners,f.handle,f.native,f.host,f.session,f.source,true);
 const second=f.api.registerLeaderSettlementIn(reverse,f.handle,f.native,f.host,f.session,f.source,true);
 release();const results=await Promise.allSettled([first,second]);
 assert.equal(results[0].status,'fulfilled');assert.equal(results[1].status,'rejected');
 assert.ok(f.ordinarySettlementOwners.has(f.handle));assert.equal(reverse.has(f.handle),false);
});

test('dispatch stays within the selected private role map and rechecks revocation before an effect',async()=>{
 const f=await model(),owner={};f.api.reverseLeaderOwners.registerContinuation(owner,f.session,f.source);
 await f.api.reverseLeaderOwners.registerSettlement(f.handle,f.native,f.host,f.session,f.source);
 await assert.rejects(f.api.dispatchOrdinaryLeaderSettlement(f.handle,{action:'fund-lock'}));assert.equal(f.counts().funded,0);
 assert.equal(await f.api.dispatchOrdinaryReverseLeaderSettlement(f.handle,{action:'fund-lock'}),true);assert.equal(f.counts().funded,1);
 let release!:()=>void;f.hold(new Promise<void>(yes=>{release=yes;}));
 const pending=f.api.dispatchOrdinaryReverseLeaderSettlement(f.handle,{action:'fund-lock'});f.revoke();release();
 await assert.rejects(pending);assert.equal(f.counts().funded,1);
});


test('historical reverse registration remains usable with initial source absent and never permits initial funding',async()=>{
 const f=await model(),source={initial:null,check(initial:boolean){assert.equal(initial,false);f.session.checkOwner();}};
 await f.api.registerLeaderSettlementIn(f.api.reverseLeaderOwners.settlements,f.handle,f.native,f.host,f.session,source,false);
 f.api.historicalSettlementSources.set(f.handle,{reverse:true,source});
 assert.equal(f.api.historicalLeaderPresentation(f.handle).settlementPreparation,'available');
 assert(!f.api.historicalLeaderPresentation(f.handle).settlementActions.includes('fund-lock'));
 assert.equal(f.api.historicalLeaderPresentation({...f.handle}).settlementPreparation,'unavailable');
 await assert.rejects(f.api.dispatchHistoricalLeaderSettlement(f.handle,{action:'fund-lock'}));assert.equal(f.counts().funded,0);
 await f.api.refreshHistoricalLeaderPresentation(f.handle);f.revoke();assert.throws(()=>f.api.historicalLeaderPresentation(f.handle));
});
test('historical dispatch cannot borrow an original owner or a different role registration',async()=>{
 const f=await model(),owner={};f.api.reverseLeaderOwners.registerContinuation(owner,f.session,f.source);
 await f.api.reverseLeaderOwners.registerSettlement(f.handle,f.native,f.host,f.session,f.source);
 assert.equal(f.api.historicalLeaderPresentation(f.handle).settlementPreparation,'unavailable');
 await assert.rejects(f.api.dispatchHistoricalLeaderSettlement(f.handle,{action:'fund-lock'}));
 f.api.historicalSettlementSources.set(f.handle,{reverse:false,source:f.source});assert.throws(()=>f.api.historicalLeaderPresentation(f.handle));
 f.api.historicalSettlementSources.set(f.handle,{reverse:true,source:f.source});assert.throws(()=>f.api.historicalLeaderPresentation(f.handle));assert.equal(f.counts().funded,0);
});


test('submitted reverse recovery keeps actual conservative continuation with all initial funding absent',async()=>{
 const f=await model(true),source={initial:null,check(initial:boolean){assert.equal(initial,false);f.session.checkOwner();}};
 f.setPhase('Submitted');f.metadata.fundingObserved=true;
 await f.api.registerLeaderSettlementIn(f.api.reverseLeaderOwners.settlements,f.handle,f.native,f.host,f.session,source,false);
 f.api.historicalSettlementSources.set(f.handle,{reverse:true,source});
 const view=f.api.historicalLeaderPresentation(f.handle);assert(view.settlementActions.includes('observe-wow'));assert(!view.settlementActions.includes('fund-lock'));
 assert.equal(await f.api.dispatchHistoricalLeaderSettlement(f.handle,{action:'observe-wow',transaction32:'88'.repeat(32)}),true);
 assert.equal(f.counts().observed,1);assert.equal(f.counts().funded,0);
});
