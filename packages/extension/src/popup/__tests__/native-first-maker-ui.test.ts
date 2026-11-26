import {extensionPageOkFor} from './extension-page-fixture';
import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR','nativePairFromAssets','nativeChainPair','nativePairCompletionBudgetSeconds',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds,...values);};
/** Actual private bodies with inert collaborators. Local registries grant no product authority. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { makerSettlementContext, makerSettlementRequest, makerSettlementViewContext, assertMakerSettlementContext, NativeMakerSettlementPolicyRefusal } from '../native-maker-settlement-policy';
import { nativeSwapSettlementView } from '../native-swap-settlement-view';

const hash=(n:number)=>n.toString(16).padStart(64,'0');
class Refusal extends Error {constructor(readonly cause:string){super('Synthetic refusal');}}
const fail=(cause:string):never=>{throw new Refusal(cause);};
const gate=()=>{let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});return{promise,release};};
const terms=()=>Object.freeze({case32:hash(10),proposal:Object.freeze({amount_from:'101000',amount_to:'50000000000',deadline:'2000000000'}),
  relays:Object.freeze(['wss://fixed.example.invalid/']),wowSweepFeeAtoms:'1000',walletFingerprint:hash(1),backendUrl:'https://fixed.example.invalid/',backendDialect:'namespaced',backendIdentity32:hash(2)});
const metadata=()=>({schema:1,tag:'leader-settlement',session32:hash(3),graphDigest32:hash(4),preparationDigest32:hash(5),capsuleDigest32:hash(6),
  checkpointDigest32:hash(7),checkpointRevision:'1',unsignedLockTxid:hash(8),fundingReady:false,fundingObserved:false,watchAcknowledged:false,
  messageExpiresAt:{msg4:'2000000000',msg5:'2000000000'},fundingValidUntil:'1999999900',wowWatchAddress:'W'.repeat(97),wowRestoreOrigin:'10',effects:[]});
async function source(name:string){const text=await readFile(new URL('../'+name,import.meta.url),'utf8');return ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);}
const compile=(text:string)=>ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;

async function sessionModel(){
  const tree=await source('native-swap-session.ts'),node=tree.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeSwapSession');assert(node);
  const registry=tree.statements.find(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text==='syntheticHistoricalSessions'));assert(registry);
  const body=node.getText(tree).replace(/^export /,'');
  const code=compile(registry.getText(tree)+'\n'+body.slice(0,-1)+`
    fixtureHandle(handle){this.#settlement=handle;this.#settlementView={state:'ready',value:JSON.parse(handle.metadata())};}
    fixtureOwner(owner){this.#maker=owner;}
    fixtureRevision(){this.#emit();}
  }`);
  const selected=terms(),wallet={fingerprint:selected.walletFingerprint,seed:new Uint8Array(64)},signal=new AbortController();
  let policy:(Omit<ReturnType<typeof terms>,'backendUrl'>&{backendUrl:string})|null=selected,epoch=0,generation=0,provider={asset:'ltc'},live=true,creates=0,closed=0,actions=0,verifications=0,filePhase='not-prepared',held:ReturnType<typeof gate>|undefined;
  const owners=new WeakMap<object,object>(),handles=new WeakMap<object,object>();
  const api={getBackendGeneration:()=>epoch,getWalletApiStyle:()=>selected.backendDialect};
  const binding={asset:'ltc',client:api},backend={url:selected.backendUrl,current:()=>true};
  const owner={view:()=>({phase:'local'}),subscribe:()=>()=>{},async close(){closed++;},async prepareSettlement(){return handle;}};
  const handle={metadata:()=>JSON.stringify(metadata()),readyBackupFileView:()=>({phase:filePhase,platform:filePhase==='not-prepared'?null:'browser'}),async verifyReadyBackupFile(){verifications++;filePhase='verified';},async fundLock(){actions++;return{ok:true};},async close(){}};
  const projection=(maker:object,settlement?:object)=>{if(!owners.has(maker)||!live||(settlement!==undefined&&handles.get(settlement)!==maker))fail('capability');return{terms:selected,settlementActions:settlement?['fund-lock']:[]};};
  const values={api,chainProviders:{utxo:()=>provider},utxoProviderGeneration:()=>generation,smirkBackendBinding:()=>binding,
    backendScope:()=>backend,storage:{subscribe:()=>()=>{}},walletKeystore:{assertUnlockedWallet(value:unknown){if(value!==wallet||signal.signal.aborted)fail('wallet');},captureSessionSignal:()=>signal.signal,captureSessionGeneration:()=>0},
    ordinaryLeaderPresentation:()=>({settlementPreparation:'unavailable',settlementActions:[]}),isActionPopup:()=>false,readNativeSwapSourcePolicy:()=>({productAvailable:true,makerAuthoring:'unavailable',settlementPreparation:'unavailable',settlementActions:[],takerAuthoring:'unavailable'}),
    FIRST_ORIGINAL_LEADER_SURFACE:'browser',readFirstDesktopLeaderTerms:()=>null,createFirstDesktopLeaderMaker:()=>fail('surface'),
    readFirstNativeLeaderTerms:()=>policy,firstNativeLeaderMakerPresentation:projection,async createFirstNativeLeaderMaker(){creates++;if(held)await held.promise;owners.set(owner,{});return owner;},
    settlementBackendIdentity:()=>selected.backendIdentity32,NativeSwapSessionRefusal:Refusal,ProtocolOwnerRefusal:Refusal,NativeFollowerCoordinatorRefusal:Refusal,NativeMakerSettlementPolicyRefusal,
    makerSettlementRequest,makerSettlementViewContext,makerSettlementContext,assertMakerSettlementContext,nativeSwapSettlementView,refuse:fail};
  const Actual=compileWithPair(...Object.keys(values),code+';return NativeSwapSession;')(...Object.values(values)),manager=new Actual(wallet);
  return{manager,wallet,owner,handle,get creates(){return creates;},get closed(){return closed;},get actions(){return actions;},select(value:typeof policy){policy=value;},
    hold(){held=gate();return held;},invalidate(kind:string){if(kind==='wallet')signal.abort();else if(kind==='backend')epoch++;else if(kind==='provider')generation++;else live=false;},
    attach(){handles.set(handle,owner);manager.fixtureHandle(handle);},pendingFile(){filePhase='pending-verification';},get verifications(){return verifications;},context(){const view=manager.view();return makerSettlementContext(view.scopeKey,view.revision,metadata() as never);}};
}

test('first entry is distinct from ordinary availability and refuses absent or mismatched terms before acquisition',async()=>{
  for(const mode of ['closed','wallet','backend','identity']){
    const f=await sessionModel();f.select(mode==='closed'?null:{...terms(),...(mode==='wallet'?{walletFingerprint:hash(9)}:mode==='backend'?{backendUrl:'https://other.example.invalid/'}:{backendIdentity32:hash(99)})});
    await assert.rejects(f.manager.initializeFirstMaker());assert.equal(f.creates,0);await f.manager.close();
  }
  const f=await sessionModel();assert.equal(f.manager.view().availability.state,'unavailable');assert.equal(f.manager.view().firstMaker.availability.state,'ready');
  await assert.rejects(f.manager.initializeFirstDesktopMaker(),{cause:'unavailable'});assert.equal(f.creates,0);
  await assert.rejects(f.manager.initializeFirstMaker({proposal:'forged'}));assert.equal(f.creates,0);
  await f.manager.initializeFirstMaker();assert.deepEqual(f.manager.view().proposal,terms().proposal);assert.deepEqual(f.manager.view().relays,terms().relays);await f.manager.close();
});
test('queued first entry rechecks wallet backend provider and rendered revision before acquiring an owner',async()=>{
  for(const kind of ['wallet','backend','provider','revision']){
    const f=await sessionModel();let changed=false;
    f.manager.subscribe((view:{busy:boolean})=>{if(view.busy&&!changed){changed=true;if(kind==='revision')f.manager.fixtureRevision();else f.invalidate(kind);}});
    await assert.rejects(f.manager.initializeFirstMaker());assert.equal(f.creates,0);await f.manager.close();
  }
});
test('revocation during acquisition retires the late owner instead of retaining it',async()=>{
  for(const kind of ['wallet','backend','provider','revision','terms']){
    const f=await sessionModel(),held=f.hold();const rejected=assert.rejects(f.manager.initializeFirstMaker());
    while(!f.creates)await new Promise<void>(resolve=>setImmediate(resolve));
    if(kind==='revision')f.manager.fixtureRevision();else if(kind==='terms')f.select({...terms(),case32:hash(99)});else f.invalidate(kind);
    held.release();await rejected;assert.equal(f.closed,1);await f.manager.close();
  }
});
test('first-case dispatch rechecks genuine owner handle and view context at its queued boundary',async()=>{
  for(const fault of ['none','context','owner','admission','revision','handle']){
    const f=await sessionModel();await f.manager.initializeFirstMaker();f.attach();const context=f.context();
    if(fault==='context'){await assert.rejects(async()=>f.manager.requestSettlement({action:'fund-lock'},{...context,capsuleDigest32:hash(99)}));}
    else{
      let changed=false;f.manager.subscribe((view:{busy:boolean})=>{if(view.busy&&!changed){changed=true;
        if(fault==='owner')f.manager.fixtureOwner({...f.owner});else if(fault==='admission')f.invalidate('admission');else if(fault==='revision')f.manager.fixtureRevision();else if(fault==='handle')f.manager.fixtureHandle({...f.handle});}});
      const work=f.manager.requestSettlement({action:'fund-lock'},context);if(fault==='none')await work;else await assert.rejects(work);
    }
    assert.equal(f.actions,fault==='none'?1:0);await f.manager.close().catch(()=>{});
  }
});
test('first-case file verification reuses the retained handle while general preparation remains closed',async()=>{
  const f=await sessionModel();await f.manager.initializeFirstMaker();f.attach();f.pendingFile();
  assert.equal(f.manager.view().backupFile.phase,'pending-verification');await f.manager.resumeForeground();
  assert.equal(f.verifications,1);assert.equal(f.manager.view().backupFile.phase,'verified');await f.manager.close();
});
test('foreground retirement stays visibly busy until the owned suspension settles',async()=>{
  const f=await sessionModel(),held=gate();await f.manager.initializeFirstMaker();
  Object.assign(f.owner,{async suspendForeground(){await held.promise;}});
  const pending=f.manager.suspendForeground();assert.equal(f.manager.view().busy,true);
  held.release();await pending;assert.equal(f.manager.view().busy,false);await f.manager.close();
});
test('actual App first-case callback never selects draft terms and rechecks acquisition context',async()=>{
  const tree=await source('index.tsx');let body:ts.Expression|undefined;
  const visit=(node:ts.Node)=>{if(ts.isPropertyAssignment(node)&&node.name.getText(tree)==='onInitializeFirst')body=node.initializer;ts.forEachChild(node,visit);};visit(tree);assert(body);
  const code=compile('const invoke='+body.getText(tree)+';');
  for(const fault of ['none','wallet','backend','popup']){
    const first={seed:new Uint8Array(64)},owner={},selected={current:()=>true},held=gate();let wallet=first,epoch=0,acquired=0,initialized=0;
    const values={FIRST_ORIGINAL_LEADER_SURFACE:'browser',nativeCurrentWallet:()=>wallet,nativeOwnerNow:()=>owner,backendScope:()=>selected,api:{getBackendGeneration:()=>epoch,getWalletApiStyle:()=> 'namespaced'},ACTION_POPUP:fault==='popup',
      async ensureNativeManager(){acquired++;await held.promise;return{async initializeFirstMaker(){assert.equal(arguments.length,0);initialized++;},async initializeFirstDesktopMaker(){assert.fail('Browser callback selected the desktop entry');}};},sameNativeContextOwner:(a:object,b:object)=>a===b};
    const invoke=compileWithPair(...Object.keys(values),code+';return invoke;')(...Object.values(values));
    const work=invoke();if(fault==='wallet')wallet={seed:new Uint8Array(64)};if(fault==='backend')epoch++;held.release();
    if(fault==='none')await work;else await assert.rejects(work);
    assert.equal(initialized,fault==='none'?1:0);if(fault==='popup')assert.equal(acquired,0);
  }
});

test('actual projection recognizes private original associations and never promotes copied or historical handles',async()=>{
  const tree=await source('protocol-owner.tsx');
  const names=['assertFirstMakerCase','firstMakerPublicOriginal','firstMakerTerms','firstMakerBrowserSurface','readFirstNativeLeaderTerms','firstNativeLeaderMakerPresentation','ownedSettlement'];
  const code=compile(names.map(name=>{const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(tree).replace(/^export /,'');}).join('\n'));
  const selected=terms(),policy={case32:selected.case32,extensionId:'a'.repeat(32),proposal:selected.proposal,relayUrls:selected.relays,fees:{wowSweepAtoms:selected.wowSweepFeeAtoms},walletFingerprint:selected.walletFingerprint,
    backend:{url:selected.backendUrl,dialect:selected.backendDialect,identity32:selected.backendIdentity32}};
  const cases=new WeakMap(),makers=new WeakMap(),settlements=new WeakMap(),signal=new AbortController();let live=true,closed=false,readError:unknown;
  const session={wallet:{},controller:signal,settlementHost:{},checkOwner(){if(!live)fail('wallet');},dispose(){},async releaseLedger(){},async drain(){}};
  const maker={},enrollment={},parent={},saved={policy,enrollment,parent,descriptor:{},source:{assertCurrent(){if(!live)fail('artifact');}}};makers.set(maker,session);cases.set(session,saved);
  let enrollmentClosed=false,enrollmentCloses=0,enrollmentPolicy:object=policy;
  const WalletKeystore={assertFirstNativeLeaderEnrollment(reference:object,wallet:object,actualSignal:AbortSignal){assert.equal(reference,enrollment);assert.equal(wallet,session.wallet);assert.equal(actualSignal,signal.signal);if(enrollmentClosed)fail('capability');return enrollmentPolicy;},
    async closeFirstNativeLeaderEnrollment(reference:object){assert.equal(reference,enrollment);enrollmentClosed=true;enrollmentCloses++;}};
  class Area{}
  const values={ChromeLocalStorage:Area,storage:new Area(),location:{protocol:'chrome-extension:',hostname:policy.extensionId},chrome:{runtime:{id:policy.extensionId,getManifest:()=>({manifest_version:3})}},
    currentFirstNativeLeaderAdmission:()=>{if(readError)throw readError;return policy;},FirstNativeLeaderRefusal:Refusal,firstMakerCases:cases,firstMakerSessions:makers,firstMakerSettlements:settlements,
    WalletKeystore,api:{getBaseUrl:()=>policy.backend.url,getWalletApiStyle:()=>policy.backend.dialect},assertFirstMakerConstraints(actual:object){assert.equal(actual,policy);},
    assertFirstNativeLeaderOriginal(actualParent:object,reference:object,wallet:object){assert.equal(actualParent,parent);assert.equal(reference,enrollment);assert.equal(wallet,session.wallet);},fail,settlementMetadata:()=>metadata(),
    walletKeystore:{captureSessionSignal:()=>signal.signal,assertUnlockedWallet(){if(!live)fail('wallet');}},fundingQualificationOwners:new WeakMap(),fundingActions:new WeakMap(),backupActions:new WeakMap(),closeLeaderSettlement:async()=>{}};
  const actual=compileWithPair(...Object.keys(values),'extensionPageOk',code+';return {readFirstNativeLeaderTerms,firstNativeLeaderMakerPresentation,ownedSettlement};')(...Object.values(values),extensionPageOkFor(values.location));
  readError=new Refusal('closed');assert.equal(actual.readFirstNativeLeaderTerms(),null);readError=new Refusal('schema');assert.throws(()=>actual.readFirstNativeLeaderTerms(),error=>error===readError);readError=undefined;
  assert.deepEqual(actual.readFirstNativeLeaderTerms(),selected);
  enrollmentPolicy={...policy};assert.throws(()=>actual.firstNativeLeaderMakerPresentation(maker),error=>error instanceof Refusal&&error.cause==='capability');enrollmentPolicy=policy;
  let touched=false;const forged=new Proxy({},{get(){touched=true;throw Error('No counterfeit property should be read');}});
  assert.throws(()=>actual.firstNativeLeaderMakerPresentation(forged));assert.equal(touched,false);
  const terminal=gate();let nativeCloses=0;
  const native={metadata:()=>JSON.stringify(metadata()),async close(){nativeCloses++;await terminal.promise;closed=true;},free(){}};
  const original=actual.ownedSettlement(native,session.settlementHost,session,true),historical=actual.ownedSettlement(native,{},session,false);
  assert(actual.firstNativeLeaderMakerPresentation(maker,original).settlementActions.includes('fund-lock'));
  for(const handle of [forged,{...original},historical])assert.throws(()=>actual.firstNativeLeaderMakerPresentation(maker,handle));
  assert.equal(touched,false);await assert.rejects(historical.fundLock());assert.equal(enrollmentCloses,0);
  const closing=original.close();let retired=false;void closing.then(()=>{retired=true;});await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(retired,false);assert.equal(closed,false);assert(enrollmentClosed);assert.throws(()=>actual.firstNativeLeaderMakerPresentation(maker,original));
  terminal.release();await closing;await original.close();assert(closed);assert.equal(enrollmentCloses,1);assert.equal(nativeCloses,1);
});
test('browser preview requires the genuine MV3 facts and never presents a desktop shim as admitted',async()=>{
 const tree=await source('protocol-owner.tsx'),node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='firstMakerBrowserSurface');assert(node);
 const code=compile(node.getText(tree));class Area{};const id='a'.repeat(32),policy={extensionId:id};
 const actual=(storage:object,location:object,chrome:object)=>compileWithPair('ChromeLocalStorage','storage','location','chrome','FirstNativeLeaderRefusal','extensionPageOk',code+';return firstMakerBrowserSurface;')(Area,storage,location,chrome,Refusal,extensionPageOkFor(location));
 const browser={protocol:'chrome-extension:',hostname:id},runtime={id,getManifest:()=>({manifest_version:3})};
 assert.equal(actual(new Area(),browser,{runtime})(policy),true);
 for(const [area,location,host] of [[{},browser,{runtime}],[new Area(),{protocol:'tauri:',hostname:id},{runtime}],[new Area(),browser,{runtime:{...runtime,id:'b'.repeat(32)}}],[new Area(),browser,{runtime:{...runtime,getManifest:()=>({manifest_version:2})}}]] as const)
  assert.equal(actual(area,location,host)(policy),false);
 assert.throws(()=>actual(new Area(),browser,{runtime:{...runtime,getManifest(){throw Error('PRIVATE_CANARY');}}})(policy),error=>error instanceof Refusal&&error.cause==='surface');
});
