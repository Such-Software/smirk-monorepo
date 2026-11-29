import {swapSuspendsOnBlur} from '../swap-focus-policy';
import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';
/** Actual manager class with inert lifecycle boundaries only, never genuine wallet/native authority. */
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';
import ts from 'typescript';
let identity=0;
const turn=()=>new Promise<void>(yes=>setImmediate(yes));
function gate(){let resolve!:()=>void,reject!:(value:unknown)=>void;const promise=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}
async function model(t:TestContext,phase='ready-to-save',expiry?:number){
 const cleanup:Array<()=>void>=[];
 const wallet={seed:new Uint8Array(64),fingerprint:'01'.repeat(32),sessionExpiresAtMs:expiry},walletAbort=new AbortController(),binding:{client?:unknown;asset:string}={asset:'ltc'},provider={asset:'ltc'};
 const m={wallet,walletAbort,phase,available:true,current:true,suspended:false,makerClosed:false,metadataReads:0,calls:[]as string[],save:gate(),reopen:gate(),verify:gate(),pause:gate(),closing:gate(),observation:gate(),holdClose:false,
  changed:undefined as ((key?:string)=>void)|undefined,backupRefusal:undefined as Error|undefined,captureCase:'02'.repeat(32),pin:false};
 const api={getBackendGeneration:()=>1,getBaseUrl:()=> 'https://inert.example.invalid',getWalletApiStyle:()=> 'namespaced'};binding.client=api;
 const key='__inertBackupManager'+identity++;Object.defineProperty(globalThis,key,{value:{m,api,provider,binding,swapSuspendsOnBlur,LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds},configurable:true});cleanup.push(()=>{Reflect.deleteProperty(globalThis,key);});
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window'),previousDocument=Object.getOwnPropertyDescriptor(globalThis,'document');
 const window=new EventTarget(),document=Object.assign(new EventTarget(),{visibilityState:'visible'});
 Object.defineProperty(globalThis,'window',{configurable:true,value:window});Object.defineProperty(globalThis,'document',{configurable:true,value:document});
 cleanup.push(()=>{if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else Reflect.deleteProperty(globalThis,'window');if(previousDocument)Object.defineProperty(globalThis,'document',previousDocument);else Reflect.deleteProperty(globalThis,'document');});
 const source=await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),ast=ts.createSourceFile('manager.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const body=ast.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>{
  const text=node.getText(ast);if(!ts.isClassDeclaration(node)||node.name?.text!=='NativeSwapSession')return text;
  // Test-only attachment to the actual private lifecycle, never part of production compilation.
  const attach=`fixtureFile(handle:OwnedSettlementHandle,maker:NativeMakerCoordinator){this.#settlement=handle;this.#maker=maker;this.#readBackupFile(handle);this.#removeMakerListener=maker.subscribe(()=>this.#emit());}
  fixtureReadonly(handle:OwnedSettlementHandle){this.#settlement=undefined;this.#maker=undefined;this.#fundedRecovery=handle;this.#fundedRecoveryView={id:'02'.repeat(32),result:{state:'checking'}};this.#recoveries={state:'ready',summaries:[{id:'02'.repeat(32),phase:'Ready',backendIdentity32:'01'.repeat(32),unsignedLockTxid:'03'.repeat(32),fundingValidUntil:'2000000000'}]};}
  fixtureCold(handle:OwnedSettlementHandle){this.#maker=undefined;this.#settlement=handle;m.coldHandle=handle;}
  fixtureRevision(){this.#emit();}
  fixturePrivateCapture(){const view=()=>({phase:'awaiting-accept',busy:false,foregroundSuspended:false}),close=async()=>{};this.#reverseRequester={view,close};this.#reverseRequesterOwner={transportBinding:()=>({offerEventId32:m.captureCase})};}`;
  return text.slice(0,-1)+attach+'}';
 }).join('\n');
 const prefix=`const{m,api,provider,binding,swapSuspendsOnBlur,LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds}=globalThis[${JSON.stringify(key)}];
 const chainProviders={utxo:()=>provider},utxoProviderGeneration=()=>1,smirkBackendBinding=()=>binding;
 const walletKeystore={assertUnlockedWallet(w){if(w!==m.wallet||m.walletAbort.signal.aborted)throw Error('Inert wallet revoked');},captureSessionSignal:()=>m.walletAbort.signal,captureSessionGeneration:()=>1};
 const storage={subscribe(fn){m.changed=fn;return()=>{m.changed=undefined;};}},BACKEND_CONFIG_KEY='backend';
 const backendScope=()=>({url:api.getBaseUrl(),current:()=>m.current});const settlementBackendIdentity=()=> '01'.repeat(32);
 const historicalLeaderPresentation=handle=>({settlementPreparation:handle===m.coldHandle?'available':'unavailable',settlementActions:[]});const refreshHistoricalLeaderPresentation=async()=>{};const dispatchHistoricalLeaderSettlement=async()=>{throw Error('Inert historical dispatch unavailable');};
 const ORDINARY_LEADER_BUILD_SURFACE='browser';const readNativeReverseSourcePolicy=()=>({historicalRequester:true});
 const activePrivateBrowserCandidate=()=>m.pin?{walletFingerprint:m.wallet.fingerprint,initial:{source:{algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'}}}:null;
 const FIRST_ORIGINAL_LEADER_SURFACE='browser',readFirstDesktopLeaderTerms=()=>null,readFirstNativeLeaderTerms=()=>null;
 const readNativeSwapRecoverySourcePolicy=()=>({historicalRecovery:'available',followerRecovery:'available'});const readNativeSwapSourcePolicy=()=>({makerAuthoring:m.available?'available':'unavailable',settlementPreparation:m.available?'available':'unavailable',settlementActions:[],historicalRecovery:'available'});const ordinaryLeaderPresentation=()=>readNativeSwapSourcePolicy();const refreshOrdinaryLeaderPresentation=async()=>{};const dispatchOrdinaryLeaderSettlement=async()=>{throw Error('Inert ordinary dispatch unavailable');};const nativeMakerRelaySelection=x=>x;const observeOwnedHistoricalRecipient=()=>m.observation.promise;const isActionPopup=()=>false;
 class ProtocolOwnerRefusal extends Error{static backupPreparationDiagnostic(error){return error===m.backupRefusal?'prior-cases':undefined;}constructor(cause){super('Inert owner refused');this.cause=cause;}}class NativeMakerSettlementPolicyRefusal extends Error{}class NativeFollowerCoordinatorRefusal extends Error{}class NativeReverseRefusal extends Error{}
 `;
 const output=await transform(prefix+body,{loader:'ts',format:'esm',target:'node22'});
 const loaded=await import('data:text/javascript;base64,'+Buffer.from(output.code).toString('base64')+'#'+identity++);
 const handle={readyBackupFileView:()=>({phase:m.phase,platform:['unavailable','not-prepared'].includes(m.phase)?null:'browser'}),
  metadata(){m.metadataReads++;throw Error('PRIVATE_METADATA_CANARY');},
  async prepareReadyBackupFile(){m.calls.push('prepare');if(m.backupRefusal)throw m.backupRefusal;m.phase='ready-to-save';},
  saveReadyBackupFile(){m.calls.push('save');return m.save.promise.then(()=>{m.phase='needs-reopen';});},
  reopenReadyBackupFile(){m.calls.push('reopen');return m.reopen.promise.then(()=>{m.phase='pending-verification';});},
  verifyReadyBackupFile(){m.calls.push('verify');return m.verify.promise.then(()=>{m.phase='verified';});},
  close(){m.calls.push('handle-close');return m.holdClose?m.closing.promise:Promise.resolve();}};
 const maker={view:()=>({phase:m.makerClosed?'closed':'settlement-ready',foregroundSuspended:m.suspended}),subscribe(fn:()=>void){m.changed=fn;return()=>{};},
  suspendForeground(){m.calls.push('pause');m.suspended=true;m.changed?.();return m.pause.promise;},
  resumeForeground(){assert(m.suspended);m.calls.push('resume');m.suspended=false;m.changed?.();},close(){m.calls.push('maker-close');return Promise.resolve();}};
 const manager=new loaded.NativeSwapSession(wallet);manager.fixtureFile(handle,maker);
 t.after(async()=>{m.save.resolve();m.reopen.resolve();m.verify.resolve();m.pause.resolve();m.closing.resolve();await manager.close().catch(()=>{});assert.equal(m.metadataReads,0);for(const retire of cleanup.reverse())retire();});
 return{m,manager,handle,window};
}
test('inert file manager invokes the fixed save synchronously and owns blur without metadata or handle closure',async t=>{
 const{m,manager,window}=await model(t);assert.equal(manager.view().firstMaker,null);await assert.rejects(manager.initializeFirstMaker(),{cause:'unavailable'});assert.deepEqual(m.calls,[]);const pending=manager.saveReadyBackupFile();assert.deepEqual(m.calls,['save']);assert.equal(manager.view().busy,true);await assert.rejects(manager.requestSettlement({},{}),{cause:'busy'});
 window.dispatchEvent(new Event('blur'));await turn();assert(m.suspended);assert(!m.calls.includes('handle-close'));assert.equal(m.metadataReads,0);
 m.save.resolve();await pending;assert.equal(manager.view().busy,true);assert.equal(manager.view().backupFile.phase,'needs-reopen');assert(manager.view().maker.foregroundSuspended);
 m.pause.resolve();await turn();assert.equal(manager.view().busy,false);
});
test('inert file manager reopens synchronously while paused and explicit Resume joins physical pause before verify',async t=>{
 const{m,manager}=await model(t,'needs-reopen');m.suspended=true;
 const pending=manager.reopenReadyBackupFile();assert.deepEqual(m.calls,['reopen']);m.reopen.resolve();await pending;assert.equal(manager.view().backupFile.phase,'pending-verification');assert(!m.calls.includes('verify'));
 const resumed=manager.resumeForeground();await turn();assert(m.calls.includes('pause'));assert(!m.calls.includes('resume'));assert(!m.calls.includes('verify'));
 m.pause.resolve();await turn();assert(m.calls.indexOf('resume')>m.calls.indexOf('pause'));assert(m.calls.indexOf('verify')>m.calls.indexOf('resume'));
 m.verify.resolve();await resumed;assert.equal(manager.view().backupFile.phase,'verified');
});
test('inert explicit verification without picker blur never resumes an already healthy maker',async t=>{
 const{m,manager}=await model(t,'pending-verification');const pending=manager.resumeForeground();await turn();assert(m.calls.includes('verify'));assert(!m.calls.includes('pause'));assert(!m.calls.includes('resume'));m.verify.resolve();await pending;
});
test('inert manager close joins both the file task and actual handle retirement; late result cannot revive it',async t=>{
 const{m,manager}=await model(t);m.holdClose=true;const pending=manager.saveReadyBackupFile(),refused=assert.rejects(pending);const closing=manager.close();let done=false;void closing.then(()=>{done=true;});
 await turn();assert.equal(done,false);assert(m.calls.includes('handle-close'));m.closing.resolve();await turn();assert.equal(done,false);m.save.resolve();await refused;await closing;
 assert.equal(manager.view().closed,true);assert.equal(manager.view().backupFile.phase,'closed');assert.throws(()=>manager.reopenReadyBackupFile());
});
test('inert wallet/backend revocation prevents late file result and never reads native metadata',async t=>{
 for(const kind of ['wallet','backend'])await t.test(kind,async t=>{
  const{m,manager}=await model(t);const pending=manager.saveReadyBackupFile(),refused=assert.rejects(pending);
  if(kind==='wallet')m.walletAbort.abort();else{m.current=false;m.changed?.('backend');manager.view();}
  m.save.resolve();await refused;await manager.close();assert.equal(manager.view().closed,true);
 });
});
test('inert historical, default-closed and wrong-phase requests never invoke a fixed file operation',async t=>{
 for(const phase of ['unavailable','not-prepared','preserved','verified'])await t.test(phase,async t=>{
  const{m,manager}=await model(t,phase);if(phase==='not-prepared')m.available=false;
  for(const action of ['prepareReadyBackupFile','saveReadyBackupFile','reopenReadyBackupFile']){let refused=false;try{await manager[action]();}catch{refused=true;}assert(refused);}
  assert.deepEqual(m.calls,[]);
 });
});
test('inert synchronous falsy file failure remains primary and duplicate dispatch stays busy',async t=>{
 const{m,manager,handle}=await model(t);handle.saveReadyBackupFile=()=>{m.calls.push('save');throw undefined;};
 let caught=false;try{await manager.saveReadyBackupFile();}catch(error){caught=true;assert.ok(error===undefined);}assert(caught);assert.equal(manager.view().busy,false);assert.equal(manager.view().notice,'outcome-unknown');
});

test('inert duplicate file clicks cannot dispatch a second fixed action',async t=>{
 const{m,manager}=await model(t);const first=manager.saveReadyBackupFile();await assert.rejects(manager.saveReadyBackupFile(),{cause:'busy'});assert.deepEqual(m.calls,['save']);m.save.resolve();await first;
});

test('inert original preparation stays queued and file capture retains no metadata polling',async t=>{
 const{m,manager}=await model(t,'not-prepared');const pending=manager.prepareReadyBackupFile();assert.deepEqual(m.calls,[]);await pending;
 assert.deepEqual(m.calls,['prepare']);assert.equal(manager.view().backupFile.phase,'ready-to-save');
});
test('failed backup preparation publishes a finite diagnostic without polling private data',async t=>{
 const{m,manager}=await model(t,'not-prepared');
 m.pin=true;manager.fixturePrivateCapture();
 m.backupRefusal=Error('PRIVATE_BACKUP_CANARY');
 await assert.rejects(manager.prepareReadyBackupFile(),error=>error===m.backupRefusal);
 const view=manager.view();
 assert.equal(view.backupPreparationRefusal,'prior-cases');
 assert.equal(view.backupFile.phase,'not-prepared');
 assert(!JSON.stringify(view).includes('PRIVATE_BACKUP_CANARY'));
 assert.deepEqual(m.calls,['prepare']);
 m.captureCase='03'.repeat(32);
 assert.equal(manager.view().backupPreparationRefusal,undefined);
 m.pin=false;
 assert.equal(manager.view().backupPreparationRefusal,undefined);
 m.pin=true;m.captureCase='02'.repeat(32);
 assert.equal(manager.view().backupPreparationRefusal,undefined);
 await assert.rejects(manager.prepareReadyBackupFile(),error=>error===m.backupRefusal);
 assert.equal(manager.view().backupPreparationRefusal,'prior-cases');
 m.backupRefusal=undefined;
 const next=manager.prepareReadyBackupFile();
 assert.equal(manager.view().backupPreparationRefusal,undefined);
 await next;
 assert.equal(manager.view().backupPreparationRefusal,undefined);
 m.phase='not-prepared';m.backupRefusal=Error('PRIVATE_BACKUP_CANARY');
 await assert.rejects(manager.prepareReadyBackupFile(),error=>error===m.backupRefusal);
 assert.equal(manager.view().backupPreparationRefusal,'prior-cases');
 await manager.close();
 assert.equal(manager.view().backupPreparationRefusal,undefined);
});
test('inert immutable wallet expiry rejects a late file result rather than extending custody',async t=>{
 const now=Date.now(),{m,manager}=await model(t,'ready-to-save',now+60000);const pending=manager.saveReadyBackupFile(),refused=assert.rejects(pending);
 t.mock.method(Date,'now',()=>now+120000);m.save.resolve();await refused;await manager.close();assert.equal(manager.view().closed,true);
});
test('inert malformed readonly file DTO refuses accessors before any operation and reports failure',async t=>{
 const{m,manager,handle}=await model(t);let touched=false;handle.readyBackupFileView=()=>({get phase():string{touched=true;throw Error('PRIVATE_CANARY');},platform:'browser'});
 assert.throws(()=>manager.saveReadyBackupFile(),{cause:'record'});assert.equal(touched,false);assert.deepEqual(m.calls,[]);assert.equal(manager.view().backupFile.phase,'failed');
});

test('inert original file/controller closure never leaves a cached verified view',async t=>{
 for(const cause of ['file','maker'])await t.test(cause,async t=>{
  const{m,manager}=await model(t,'verified');assert.equal(manager.view().backupFile.phase,'verified');
  if(cause==='file')m.phase='closed';else m.makerClosed=true;
  assert.equal(manager.view().backupFile.phase,'closed');assert.equal(m.metadataReads,0);
  if(cause==='maker')assert.throws(()=>manager.saveReadyBackupFile(),{cause:'closed'});else await assert.rejects(manager.saveReadyBackupFile(),{cause:'phase'});
  assert.deepEqual(m.calls,[]);
 });
});

test('repeated public view reads preserve the actual active or unavailable backup phase',async t=>{
 for(const phase of ['unavailable','ready-to-save','needs-reopen','pending-verification','verified'])await t.test(phase,async t=>{
  const{m,manager}=await model(t,phase);if(phase==='unavailable')m.available=false;
  for(let read=0;read<3;read++){const view=manager.view();assert.equal(view.backupFile.phase,phase);assert.equal(view.closed,false);assert.equal(view.fundedRecovery,null);}
  assert.deepEqual(m.calls,[]);assert.equal(m.metadataReads,0);
 });
});

test('read-only recovery view clears and joins its owner on foreground, wallet or backend loss',async t=>{
 for(const cause of ['foreground','wallet','backend'])await t.test(cause,async t=>{
  const{m,manager,handle}=await model(t);manager.fixtureReadonly(handle);m.holdClose=true;
  assert.equal(manager.view().fundedRecovery.result.state,'checking');
  if(cause==='foreground')void manager.suspendForeground();else if(cause==='wallet')m.walletAbort.abort();else{m.current=false;manager.view();}
  const closing=manager.close();let done=false;void closing.then(()=>{done=true;});await turn();
  assert.equal(done,false);assert.equal(manager.view().fundedRecovery,null);assert(m.calls.includes('handle-close'));
  m.closing.resolve();await closing;assert.equal(manager.view().fundedRecovery,null);
 });
});
test('a read-only result cannot publish through a changed manager revision',async t=>{
 const{m,manager,handle}=await model(t);manager.fixtureReadonly(handle);
 const pending=manager.checkReceivedWow('02'.repeat(32),[]);const refused=assert.rejects(pending,{cause:'changed'});await turn();
 manager.fixtureRevision();m.observation.resolve();await refused;
 assert.notEqual(manager.view().fundedRecovery?.result.state,'verified');assert(m.calls.includes('handle-close'));
});


test('cold manager presentation remains separate from disabled original authoring',async t=>{
 const {m,manager,handle}=await model(t);manager.fixtureCold(handle);m.available=false;
 const view=manager.view();assert.equal(view.settlementPreparation,'available');
 assert.deepEqual(view.settlementActions,[]);assert.equal(m.metadataReads,0);assert.deepEqual(m.calls,[]);
});

test('a cold verification receipt applies only to the same preserved file and active settlement',async t=>{
  const {m,manager,handle}=await model(t,'preserved');
  const request={file32:'12'.repeat(32),nonce32:'13'.repeat(32)};
  Object.assign(handle,{createdColdChallenge:()=>request,async acceptCreatedColdReadback(tag:string){m.calls.push('cold-accepted');assert.equal(tag,'14'.repeat(32));m.phase='verified';}});
  const response={kind:'created-cold-archive-verification',phase:'verify',archiveDigest32:request.file32,resourcesRetired:true,tag:'14'.repeat(32)};
  const file=(value:unknown)=>new File([JSON.stringify(value)],'receipt.json');
  assert.deepEqual(manager.createdRecoveryChallenge(),request);
  for(const change of [{archiveDigest32:'15'.repeat(32)},{resourcesRetired:false},{phase:'import'},{extra:true},{tag:'invalid'}]){
    await assert.rejects(manager.acceptCreatedRecoveryFile(file({...response,...change})));
  }
  assert(!m.calls.includes('cold-accepted'));
  await manager.acceptCreatedRecoveryFile(file(response));assert.equal(manager.view().backupFile.phase,'verified');
  assert.throws(()=>manager.createdRecoveryChallenge());assert(m.calls.includes('cold-accepted'));
});
