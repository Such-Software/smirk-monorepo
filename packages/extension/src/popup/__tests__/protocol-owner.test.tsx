/** Real disposable wallet and foreground controller guards, no browser storage actor. */
import './_chrome-stub';
import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {build} from 'esbuild';
import ts from 'typescript';
import {spawnSync} from 'node:child_process';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {initialize} from '@smirk/wasm';
import {generateMnemonicPhrase,api,writeBackendConfig} from '@smirk/core';
import {walletKeystore,storage} from '../singletons';
import {createOwnedFollower,inspectNativeFollowerOffer,claimFollowerOwner,claimFollowerStage,observeFollowerStage,claimFollowerSibling,claimHistoricalPrepared,openHistoricalPrepared,openNativeSettlement,probeNativeSettlementRestart,createNativeMaker,createOwnedJournal,createTradeOwnedJournal,claimTradeStage,observeOwnedJournal,claimOwner,claimMessagingPreparation,claimLeaderPreparation,claimLeaderSibling,ProtocolOwnerRefusal,qualifyOriginalFundingContinuity,createFirstNativeLeaderMaker} from '../protocol-owner';
import {advanceBackendGeneration} from '../backend-generation';
import {installMiniDom,miniDocument,MiniElement,byTestId,click} from '../../../../ui/src/components/__tests__/mini-dom';
const p=()=>({protocol_version:'7',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'3600',lock_type:'2',lock_value:'7680',swap_type:'5',message_nets:'nostr',fee_from:'1000',fee_to:'260000000',deadline:String(Math.floor(Date.now()/1000)+7200)});
const check=(cause:string)=>(error:unknown)=>{assert.ok(error instanceof ProtocolOwnerRefusal);assert.equal(error.cause,cause);assert.ok(!error.message.includes('PRIVATE_CANARY'));return true;};
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const originalFetch=globalThis.fetch;let outbound=0;
let restore:()=>void;const body=miniDocument.createElement('body');
before(async()=>{
 globalThis.fetch=async()=>{outbound++;throw new Error('Unexpected test network request.');};
 restore=installMiniDom();Object.assign(globalThis,{document:{...miniDocument,body,visibilityState:'visible',hasFocus:()=>true}});
 await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm',import.meta.url)));
 const random=crypto.getRandomValues(new Uint8Array(32));
 try{await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password:Array.from(random,n=>n.toString(16).padStart(2,'0')).join('')});}finally{random.fill(0);}
});
after(()=>{walletKeystore.lock();restore();globalThis.fetch=originalFetch;assert.equal(outbound,0);});
async function prompt(){for(let n=0;n<200;n++){const b=byTestId(body,'protocol-owner-cancel');if(b)return b;await sleep(5);}throw new Error('Real foreground prompt did not appear.');}
async function select(){const cfg={url:'https://backend.example.invalid/api/v1',apiStyle:'namespaced' as const,chosenAt:Date.now()};api.setBaseUrl(cfg.url);api.setWalletApiStyle(cfg.apiStyle);await writeBackendConfig(storage,cfg);}
test('strict committed-field parser rejects forged authority and unbound destination input',async()=>{
 for(const bad of [{...p(),destination:'PRIVATE_CANARY'},{...p(),amount_from:'100000'},{...p(),approved:true},{...p(),fee_from:'0'}])await assert.rejects(createOwnedJournal(bad),check('arguments'));
 assert.throws(()=>claimOwner({type:'foreground-owner-capability'}),check('capability'));
 await assert.rejects(observeOwnedJournal(undefined),check('arguments'));
});
test('unresolved backend refuses before a prompt or network access',async()=>{
 await storage.remove('smirk_backend_v1');await assert.rejects(createOwnedJournal(p()),check('backend'));assert.equal(body.childNodes.length,0);
});
test('raw keystore generation zero is admitted but real confirmation cancellation creates no owner',async()=>{
 assert.equal(walletKeystore.captureSessionGeneration(),0);await select();
 const pending=createOwnedJournal(p());const refused=assert.rejects(pending,check('canceled'));const cancel=await prompt();
 assert.match(body.textContent,/0\.00101000 LTC/);assert.match(body.textContent,/0\.50000000000 WOW/);assert.match(body.textContent,/7680 seconds/);assert.match(body.textContent,/virtual bytes/);
 click(cancel);await refused;assert.equal(body.childNodes.length,0);
});
test('backend A-B-A generation cannot revive a pending foreground confirmation',async()=>{
 await select();const pending=createOwnedJournal(p());const refused=assert.rejects(pending,check('backend'));await prompt();advanceBackendGeneration();
 const yes=byTestId(body,'protocol-owner-confirm');assert.ok(yes);click(yes);await refused;
});
test('the initialize-only prompt and public labels cannot mint messaging consent',async()=>{
 await select();const opening=createOwnedJournal(p());const refused=assert.rejects(opening,check('canceled'));await prompt();
 for(const capability of [{},{type:'foreground-messaging-preparation'},{approved:true,recipient:'02'+'00'.repeat(32)}])assert.throws(()=>claimMessagingPreparation(capability),check('capability'));
 const cancel=byTestId(body,'protocol-owner-cancel');assert.ok(cancel);click(cancel);await refused;
});
test('raw leader labels cannot claim a template or sibling host',()=>{
 for(const capability of [{},{type:'foreground-leader-preparation'},{approved:true}]){
  assert.throws(()=>claimLeaderPreparation(capability),check('capability'));
  assert.throws(()=>claimLeaderSibling(capability,'11'.repeat(32),'22'.repeat(32),'33'.repeat(32),'100'),check('capability'));
 }
});
test('the original monotonic owner deadline expires even while the wall clock does not advance',async context=>{
 await select();const short={...p(),deadline:String(Math.floor(Date.now()/1000)+2)};
 const pending=createOwnedJournal(short);const refused=assert.rejects(pending,check('clock'));await prompt();
 const current=performance.now();context.mock.method(performance,'now',()=>current+3000);
 try{const confirm=byTestId(body,'protocol-owner-confirm');assert.ok(confirm);click(confirm);await refused;}
 finally{context.mock.restoreAll();}
});
test('new trade cutoff cannot exceed the actual finite wallet custody lifetime',async()=>{
 await select();const wallet=walletKeystore.getUnlocked(),before=wallet.sessionExpiresAtMs;
 wallet.sessionExpiresAtMs=Date.now()+60000;
 try{await assert.rejects(createTradeOwnedJournal(p()),check('clock'));assert.equal(body.childNodes.length,0);}
 finally{if(before===undefined)delete wallet.sessionExpiresAtMs;else wallet.sessionExpiresAtMs=before;}
});
test('raw named stage labels cannot mint or revive a trade grant',()=>{
 for(const action of ['adopt-unsigned','materialize-leader','prepare-v5'])assert.throws(()=>claimTradeStage('11'.repeat(32),action,'22'.repeat(32)),check('capability'));
});
test('copied historical labels cannot import custody and malformed locator refuses before prompts',async()=>{
 for(const value of [{},{type:'historical-prepared-observation'},{approved:true,descriptor:'{}'}])assert.throws(()=>claimHistoricalPrepared(value),check('capability'));
 await assert.rejects(openHistoricalPrepared('PRIVATE_CANARY'),check('arguments'));
 assert.equal(body.childNodes.length,0);
});
test('maker factory rejects noncanonical relay and recipient input before wallet capture or a prompt',async()=>{
 for(const relays of [[],['https://relay.example.invalid'],['wss://relay.example.invalid','wss://relay.example.invalid']])
   await assert.rejects(createNativeMaker(p(),relays,'02'+'11'.repeat(32)));
 await assert.rejects(createNativeMaker(p(),['wss://relay.example.invalid'],'PRIVATE_CANARY'),check('arguments'));
 assert.equal(body.childNodes.length,0);
});
test('maker factory uses the original saved backend and actual pending wallet confirmation',async()=>{
 await select();const opening=createNativeMaker(p(),['wss://relay.example.invalid'],'02'+'11'.repeat(32));
 const refused=assert.rejects(opening,check('canceled'));const cancel=await prompt();click(cancel);await refused;
 assert.equal(body.childNodes.length,0);
});
test('maker confirmation cannot revive the original backend after an A-B-A generation change',async()=>{
 await select();const opening=createNativeMaker(p(),['wss://relay.example.invalid'],'02'+'11'.repeat(32));
 const refused=assert.rejects(opening,check('backend'));await prompt();advanceBackendGeneration();
 const confirm=byTestId(body,'protocol-owner-confirm');assert.ok(confirm);click(confirm);await refused;
});
test('blur cancels pending native confirmation without renewing or locking the wallet',async()=>{
 await select();const previous=Object.getOwnPropertyDescriptor(globalThis,'window'),surface=new EventTarget();
 Object.defineProperty(globalThis,'window',{configurable:true,value:surface});
 try{
  const wallet=walletKeystore.getUnlocked(),generation=walletKeystore.captureSessionGeneration();
  const pending=createNativeMaker(p(),['wss://relay.example.invalid'],'02'+'11'.repeat(32));
  const refused=assert.rejects(pending,check('canceled'));await prompt();surface.dispatchEvent(new Event('blur'));await refused;
  assert.equal(body.childNodes.length,0);assert.equal(walletKeystore.getUnlocked(),wallet);
  assert.equal(walletKeystore.captureSessionGeneration(),generation);
 }finally{if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window');}
});
test('blur cancels the actual native password wait before any actor is created',async()=>{
 await select();const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 const previousElement=Object.getOwnPropertyDescriptor(globalThis,'HTMLElement');
 const previousFocus=Object.getOwnPropertyDescriptor(MiniElement.prototype,'focus'),surface=new EventTarget();
 Object.defineProperty(globalThis,'window',{configurable:true,value:surface});
 Object.defineProperty(globalThis,'HTMLElement',{configurable:true,value:MiniElement});
 Object.defineProperty(MiniElement.prototype,'focus',{configurable:true,value(){}});
 await storage.set('smirk.security.operation-password.v1',{requirePasswordForSends:true,requirePasswordForSigning:false});
 try{
  const wallet=walletKeystore.getUnlocked(),generation=walletKeystore.captureSessionGeneration();
  const pending=createNativeMaker(p(),['wss://relay.example.invalid'],'02'+'11'.repeat(32));
  const refused=assert.rejects(pending,check('password'));await prompt();
  const approve=byTestId(body,'protocol-owner-confirm');assert.ok(approve);click(approve);
  let password:ReturnType<typeof byTestId>=null;
  for(let n=0;n<200&&!password;n++){password=byTestId(body,'operation-password');if(!password)await sleep(5);}
  assert.ok(password);surface.dispatchEvent(new Event('blur'));await refused;
  assert.equal(body.childNodes.length,0);assert.equal(walletKeystore.getUnlocked(),wallet);
  assert.equal(walletKeystore.captureSessionGeneration(),generation);
 }finally{
  await storage.remove('smirk.security.operation-password.v1');
  if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else Reflect.deleteProperty(globalThis,'window');
  if(previousElement)Object.defineProperty(globalThis,'HTMLElement',previousElement);else Reflect.deleteProperty(globalThis,'HTMLElement');
  if(previousFocus)Object.defineProperty(MiniElement.prototype,'focus',previousFocus);else Reflect.deleteProperty(MiniElement.prototype,'focus');
 }
});
test('manager cancellation retires an initial factory before exposing native custody',async()=>{
 await select();const wallet=walletKeystore.getUnlocked(),generation=walletKeystore.captureSessionGeneration();
 const canceled=new AbortController();canceled.abort();
 await assert.rejects(createNativeMaker(p(),['wss://relay.example.invalid'],'02'+'11'.repeat(32),canceled.signal),check('canceled'));
 assert.equal(body.childNodes.length,0);
 const active=new AbortController();
 const pending=createNativeMaker(p(),['wss://relay.example.invalid'],'02'+'11'.repeat(32),active.signal);
 const refused=assert.rejects(pending,check('canceled'));await prompt();active.abort();await refused;
 assert.equal(body.childNodes.length,0);assert.equal(walletKeystore.getUnlocked(),wallet);
 assert.equal(walletKeystore.captureSessionGeneration(),generation);
});
test('failed factory detaches its manager cancellation listener',async context=>{
 await select();const controller=new AbortController();let detached=false;
 const remove=controller.signal.removeEventListener.bind(controller.signal);
 context.mock.method(controller.signal,'removeEventListener',(...args:Parameters<AbortSignal['removeEventListener']>)=>{detached=true;remove(...args);});
 const pending=createNativeMaker(p(),['wss://relay.example.invalid'],'02'+'11'.repeat(32),controller.signal);
 const refused=assert.rejects(pending,check('canceled'));const cancel=await prompt();click(cancel);await refused;
 assert.equal(detached,true);assert.equal(controller.signal.aborted,false);assert.equal(body.childNodes.length,0);
});
test('manager cancellation retires historical opening without waiting for a hidden prompt',async()=>{
 await select();const wallet=walletKeystore.getUnlocked(),generation=walletKeystore.captureSessionGeneration();
 const controller=new AbortController();
 const pending=openNativeSettlement('11'.repeat(32),['wss://relay.example.invalid'],controller.signal);
 const refused=assert.rejects(pending,check('canceled'));let cancel:ReturnType<typeof byTestId>=null;
 for(let n=0;n<200&&!cancel;n++){cancel=byTestId(body,'settlement-cancel');if(!cancel)await sleep(5);}
 assert.ok(cancel);controller.abort();await refused;
 assert.equal(body.childNodes.length,0);assert.equal(walletKeystore.getUnlocked(),wallet);
 assert.equal(walletKeystore.captureSessionGeneration(),generation);
});
test('restart probe refuses copied import/restart labels before native acquisition or any request',async()=>{
 walletKeystore.assertUnlockedWallet(walletKeystore.getUnlocked());
 for(const ref of [{type:'native-settlement-restart'},{type:'native-settlement-restore'},{approved:true}])await assert.rejects(probeNativeSettlementRestart(ref as never),check('capability'));
 assert.equal(outbound,0);assert.equal(body.childNodes.length,0);
});

test('wallet lock synchronously cancels the pending real confirmation and refuses further creation',async()=>{
 await select();const pending=createOwnedJournal(p());const refused=assert.rejects(pending,check('canceled'));await prompt();walletKeystore.lock();await refused;
 await assert.rejects(createOwnedJournal(p()),check('wallet'));
});

test('F1 rejects raw owner/stage/scope/parent labels without capturing custody',()=>{
 for(const value of [{},{type:'foreground-follower-owner-capability'},{approved:true}]){
  assert.throws(()=>claimFollowerOwner(value),check('capability'));
  assert.throws(()=>claimFollowerStage(value,'prepare-connect','11'.repeat(32)),check('capability'));
  assert.throws(()=>observeFollowerStage(value),check('capability'));
 }
 assert.throws(()=>claimFollowerSibling({type:'protocol-bridge-host'},'11'.repeat(32),'22'.repeat(32),'33'.repeat(32),'100'),check('capability'));
});
test('F1 rejects unbounded and shared input before artifact loading or prompts',async()=>{
 for(const value of [new Uint8Array(),new Uint8Array(72*1024+1),new Uint8Array(new SharedArrayBuffer(1))]){
  await assert.rejects(createOwnedFollower(value),check('arguments'));
  await assert.rejects(inspectNativeFollowerOffer(value),check('arguments'));
 }
 assert.equal(body.childNodes.length,0);
 const canceled=new AbortController();canceled.abort();
 await assert.rejects(createOwnedFollower(new Uint8Array([1]),canceled.signal),check('canceled'));
});

test('F1 default-disabled artifact cannot capture a wallet or open a confirmation from bounded wire',async()=>{
 const value=new TextEncoder().encode('{}');
 await assert.rejects(inspectNativeFollowerOffer(value),check('artifact'));
 await assert.rejects(createOwnedFollower(value),check('artifact'));
 assert.equal(body.childNodes.length,0);
});

test('F1 malformed cancellation signals refuse before artifact loading or Session capture',async()=>{
 for(const value of [{aborted:false},{addEventListener(){throw new Error('Signal method must not run');}},{}])
   await assert.rejects(createOwnedFollower(new TextEncoder().encode('{}'),value as unknown as AbortSignal),check('arguments'));
 assert.equal(body.childNodes.length,0);
});


/** Actual private source-read functions with real synthetic custody, no native actor/grant/funding claim. */
test('maker reads retain actual wallet/source/stage lifetime and drain late HTTP work',async()=>{
 const root=resolve(fileURLToPath(new URL('../../../../../',import.meta.url)));
 const source=resolve(root,'packages/extension/src/popup/protocol-owner.tsx');
 const before=await readFile(source),directory=await mkdtemp(join(homedir(),'Build','smirk-maker-policy-read-'));
 const tree=ts.createSourceFile('owner.tsx',before.toString('utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let failureBody:string|undefined,exportBody:string|undefined;
 const visit=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='failBackupFile')failureBody=node.getText(tree);if(ts.isPropertyAssignment(node)&&ts.isIdentifier(node.name)&&node.name.text==='exportReadyBackup')exportBody=node.initializer.getText(tree);ts.forEachChild(node,visit);};visit(tree);assert(failureBody);assert(exportBody);
 const failureFixture=`export function fixtureFileFailure(close,file){let backupFailed=false,retirementFailed=false,verifiedBackup;const backupFile=file,closeLeaderReadyBackupFile=close;const ${failureBody};return{run:failBackupFile,state:()=>({backupFailed,retirementFailed})};}`;
 const exportFixture=`export function fixtureArchiveBoundary(invalidate){let busy=false,closed=false,canFund=true,invalid=false,consumed=false,discarded=false;const host={},archive=new Uint8Array([1]),ref={};const own=work=>work();const backupStage=async(action,work)=>{await work({}, {}, '{}');if(invalidate)queueMicrotask(()=>{invalid=true;});return()=>{if(invalid)throw new ProtocolOwnerRefusal('clock');};};const captureLeaderReadyBackupExport=async()=>ref,consumeLeaderReadyBackupArchive=actual=>{if(actual!==ref)throw Error('Wrong private export');consumed=true;return archive;},discardLeaderReadyBackupExport=actual=>{if(actual!==ref)throw Error('Wrong private export');discarded=true;if(!consumed)archive.fill(0);};const run=${exportBody};return{run,state:()=>({busy,consumed,discarded,archiveByte:archive[0]})};}`;


 try{
  // Public metadata from reviewed combined artifact R2, used only in missing-host refusal tests.
  const backupArtifactMetadata={"schema":1,"selector":"browser-funded-leader,browser-owned-follower","bindingsVersion":"0.2.121","buildSourceCommit":"51b989ed105a310e1d5269440f38fd6f0ff05a65","admissionSha256":"ba5c648770e58a00564a49ed0b79ad11d6433f27c1ebfd02d3b7eb3ae0afeb03","sourceManifestSha256":"ed198d6a4da113d0a78c83a2fae1bb8d0c22e4ee652d52aab4c8047003d75262","qualificationSha256":"3e883b860fb86737ce3234e76400382cd6d4af8218bfede79c454a20b98d1005","moduleSha256":"e0dad51405535c884894508ab5f5f683ae25a1eb87f66bbc8c932050610809e1","wasmSha256":"d27f4f835847de473d8e9d3e102e0e5956ff746bb1bbcf2964b42f7cad49ad60","wasmBytes":5548337};
  const entry=`
import assert from 'node:assert/strict';import{readFile}from'node:fs/promises';import{randomBytes}from'node:crypto';
const area=()=>{const values=new Map();return{async get(keys){return Object.fromEntries((keys===null?[...values.keys()]:typeof keys==='string'?[keys]:keys??[]).filter(k=>values.has(k)).map(k=>[k,values.get(k)]));},async set(items){for(const[k,v]of Object.entries(items))values.set(k,v);},async remove(keys){for(const k of typeof keys==='string'?[keys]:keys)values.delete(k);}};};
globalThis.chrome={storage:{local:area(),session:area(),onChanged:{addListener(){},removeListener(){}}}};
globalThis.document={currentScript:null,visibilityState:'visible',hasFocus:()=>true,addEventListener(){},removeEventListener(){}};globalThis.window=new EventTarget();
let phase='imports',cleanupSession,cleanupWallet,finishFetch;try{
 const core=await import('@smirk/core'),wasm=await import('@smirk/wasm');
 const {walletKeystore,storage}=await import(${JSON.stringify(resolve(root,'packages/extension/src/popup/singletons.ts'))});
 cleanupWallet=walletKeystore;
 const owner=await import(${JSON.stringify(source)});
 await wasm.initializeWithArtifactDigest(await readFile(process.argv[2]));
 assert.equal(wasm.walletWasmArtifactDigest().state,'ready');
 const password=randomBytes(32).toString('hex');
 const wallet=await walletKeystore.createWallet({mnemonic:core.generateMnemonicPhrase(),password,iterations:1000});
 const url='https://maker-source.example.invalid/api/v1';core.api.setBaseUrl(url);core.api.setWalletApiStyle('namespaced');await core.writeBackendConfig(storage,{url,apiStyle:'namespaced',chosenAt:Date.now()});
 let mode='positive',calls=0,entered,release;
 const response=(input,value,status=200)=>{const r=new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});Object.defineProperty(r,'url',{value:String(input)});return r;};
 globalThis.fetch=async(input,options)=>{
  calls++;assert(String(input).startsWith(url+'/'));assert.equal(options.redirect,'error');
  if(mode==='pending'){entered();return new Promise(resolve=>{release=()=>resolve(response(input,{btc:null,ltc:null,xmr:null,wow:202,grin:null}));finishFetch=release;});}
  if(mode==='missing')return response(input,{error:'PRIVATE_CANARY'},404);
  if(options.method==='POST'){
   const body=JSON.parse(options.body);assert(body.asset==='wow'&&body.address===wallet.addresses.wow,'Quote wallet association differs');
   const hex=Array.from(wallet.keys.wow.privateViewKey,b=>b.toString(16).padStart(2,'0')).join('');assert(body.view_key===hex,'Quote view association differs');
   return response(input,{outputs:[],per_byte_fee:4,fee_mask:1000});
  }
  return response(input,{btc:null,ltc:null,xmr:null,wow:201,grin:null});
 };
 const create=async(deadline=Math.floor(Date.now()/1000)+120)=>{
  const session=await owner.fixtureCapture(deadline,true);cleanupSession=session;session.beginStage('maker-read-test','11'.repeat(32));session.consumeStage('maker-read-test','11'.repeat(32));
  return{session,grant:session.captureMakerRead('maker-read-test','11'.repeat(32))};
 };
 phase='first-refusal-diagnostics';
 const originalMono=performance.now.bind(performance);let diagnosticSession=await create();
 try{
  Object.defineProperty(performance,'now',{configurable:true,value:()=>originalMono()+31000});
  assert.throws(()=>diagnosticSession.session.requireStage(),e=>e.cause==='clock');
  assert.equal(diagnosticSession.session.firstFailure(),'stage-monotonic-expired');
 }finally{Object.defineProperty(performance,'now',{configurable:true,value:originalMono});diagnosticSession.session.dispose();await diagnosticSession.session.drain();}
 assert.equal(diagnosticSession.session.firstFailure(),'stage-monotonic-expired');
 const realSetTimeout=globalThis.setTimeout;let stageTimer;
 try{
  globalThis.setTimeout=(callback,ms,...args)=>{if(ms<=30000)stageTimer=()=>callback(...args);return realSetTimeout(callback,ms,...args);};
  diagnosticSession=await create();assert(stageTimer);stageTimer();
  assert.equal(diagnosticSession.session.firstFailure(),'stage-timer-fired');
  assert.throws(()=>diagnosticSession.session.requireStage());assert.equal(diagnosticSession.session.firstFailure(),'stage-timer-fired');
 }finally{globalThis.setTimeout=realSetTimeout;diagnosticSession.session.dispose();await diagnosticSession.session.drain();}
 let getterCalls=0;const forged=Object.create(owner.ProtocolOwnerRefusal.prototype);Object.defineProperty(forged,'cause',{get(){getterCalls++;throw Error('PRIVATE_CANARY');}});
 assert.equal(owner.ProtocolOwnerRefusal.continuationDiagnostic(forged),undefined);assert.equal(getterCalls,0);
 let retained;try{owner.fixtureRetainFailure(undefined,'unknown',()=>{throw false;});}catch(error){retained=error;}
 assert(retained instanceof owner.ProtocolOwnerRefusal);assert.equal(owner.fixtureFailureRecords.get(retained).primary,undefined);assert.equal(owner.fixtureFailureRecords.get(retained).cleanup,false);
 assert.deepEqual(owner.ProtocolOwnerRefusal.continuationDiagnostic(retained),{firstSubcause:'unknown',cleanupFailed:true});
 const actual=new owner.ProtocolOwnerRefusal('canceled');let same;try{owner.fixtureRetainFailure(actual,'foreground',()=>{});}catch(error){same=error;}
 assert.equal(same,actual);assert.deepEqual(owner.ProtocolOwnerRefusal.continuationDiagnostic(actual),{firstSubcause:'foreground',cleanupFailed:false});
 const {NativeMakerSettlementPolicyRefusal}=await import(${JSON.stringify(resolve(root,'packages/extension/src/popup/native-maker-settlement-policy.ts'))});
 const policy=new NativeMakerSettlementPolicyRefusal('height');let policyCaught;try{owner.fixtureRetainFailure(policy,'unknown',()=>{throw false;});}catch(error){policyCaught=error;}
 assert.equal(policyCaught,policy);assert.equal(owner.fixtureFailureRecords.get(policy).primary,policy);assert.equal(owner.fixtureFailureRecords.get(policy).cleanup,false);
 assert.deepEqual(owner.ProtocolOwnerRefusal.continuationDiagnostic(policy),{firstSubcause:'unknown',cleanupFailed:true});
 let disposed=0,reflection=0;const hostile=new Proxy({},{getPrototypeOf(){reflection++;assert.equal(disposed,1);throw undefined;}});let fallback;
 try{owner.fixtureRetainFailure(hostile,'unknown',()=>{disposed++;});}catch(error){fallback=error;}
 assert.equal(disposed,1);assert.equal(reflection,1);assert(fallback instanceof owner.ProtocolOwnerRefusal);assert.equal(owner.fixtureFailureRecords.get(fallback).primary,hostile);
 assert.equal(owner.fixtureFailureRecords.get(fallback).normalizationFailed,true);assert.equal(owner.fixtureFailureRecords.get(fallback).normalization,undefined);
 assert.deepEqual(owner.ProtocolOwnerRefusal.continuationDiagnostic(fallback),{firstSubcause:'unknown',cleanupFailed:false});

 phase='bounded-local-materialization';
 const binding='11'.repeat(32),baseMono=performance.now.bind(performance);let materialSession;
 const local=async(deadline=Math.floor(Date.now()/1000)+600)=>{const value=await owner.fixtureCapture(deadline,true);cleanupSession=value;value.beginMaterialization(binding);return value;};
 const closeLocal=async value=>{Object.defineProperty(performance,'now',{configurable:true,value:baseMono});value.dispose();await value.drain();};
 materialSession=await local();materialSession.consumeStage('materialize-leader',binding);
 Object.defineProperty(performance,'now',{configurable:true,value:()=>baseMono()+31000});assert.doesNotThrow(()=>materialSession.assertStage('materialize-leader',binding));
 Object.defineProperty(performance,'now',{configurable:true,value:()=>baseMono()+120001});assert.throws(()=>materialSession.assertStage('materialize-leader',binding),e=>e.cause==='clock');await closeLocal(materialSession);
 materialSession=await local(Math.floor(Date.now()/1000)+60);assert(materialSession.consumeStage('materialize-leader',binding)<=materialSession.deadline);
 Object.defineProperty(performance,'now',{configurable:true,value:()=>baseMono()+61000});assert.throws(()=>materialSession.requireStage(),e=>e.cause==='clock');await closeLocal(materialSession);
 materialSession=await local();materialSession.consumeStage('materialize-leader',binding);Object.defineProperty(performance,'now',{configurable:true,value:()=>baseMono()-1});assert.throws(()=>materialSession.requireStage(),e=>e.cause==='clock');await closeLocal(materialSession);
 for(const action of ['materialize-leader','prepare-v5','fund-lock']){const value=await owner.fixtureCapture(Math.floor(Date.now()/1000)+600,true);cleanupSession=value;value.beginStage(action,binding);value.consumeStage(action,binding);Object.defineProperty(performance,'now',{configurable:true,value:()=>baseMono()+31000});assert.throws(()=>value.requireStage(),e=>e.cause==='clock');await closeLocal(value);}
 const originalExpiry=wallet.sessionExpiresAtMs;wallet.sessionExpiresAtMs=Date.now()+61000;
 materialSession=await local(Math.floor(wallet.sessionExpiresAtMs/1000));assert(materialSession.consumeStage('materialize-leader',binding)<=Math.floor(wallet.sessionExpiresAtMs/1000));await closeLocal(materialSession);if(originalExpiry===undefined)delete wallet.sessionExpiresAtMs;else wallet.sessionExpiresAtMs=originalExpiry;
 phase='private-materialization-result';
 const now=Math.floor(Date.now()/1000),preview={graphDigest32:'31'.repeat(32),session32:'32'.repeat(32),storeNamespace32:'33'.repeat(32),validUntil:now+500};
 const message=()=>({schema:1,tag:'leader-committed',...preview,checkpointDigest32:'34'.repeat(32),fundingReady:false,proofDigest32:'35'.repeat(32),envelopes:Array.from({length:5},(_,i)=>({wire:[i+1,2,3],id:(i+1).toString(16).padStart(2,'0').repeat(28),eventId:(i+11).toString(16).padStart(2,'0').repeat(32),sent:now,expires:now+500,validUntil:now+500}))});
 const guarded=async(value,actor,initial=true)=>{try{return await owner.fixtureMaterializeResult(value,actor,preview,binding,value.foregroundEpoch.capture(),initial);}catch(error){return owner.fixtureRetainFailure(error,value.firstFailure(),()=>value.dispose());}};
 materialSession=await local();let ownerCalls=0,secondEntered,releaseSecond;
 const enteredSecond=new Promise(resolve=>{secondEntered=resolve;});const secondHeld=new Promise(resolve=>{releaseSecond=resolve;});
 const actualReceiver={async materializeLeader(){assert.equal(this,actualReceiver);const until=materialSession.consumeStage('materialize-leader',binding);ownerCalls++;if(ownerCalls===1){assert(until>Math.floor(Date.now()/1000)+30);return message();}assert(until<=Math.floor(Date.now()/1000)+30);secondEntered();await secondHeld;return message();}};
 let exposed=false;const privateResult=guarded(materialSession,actualReceiver).then(result=>{exposed=true;return result;});await enteredSecond;assert.equal(exposed,false);releaseSecond();const released=await privateResult;assert.equal(released.checkpointDigest32,'34'.repeat(32));assert.equal(ownerCalls,2);await closeLocal(materialSession);
 for(const mutation of ['checkpoint','wire','deadline','second-failure','blur','expiry','first-failure','first-copy-expiry','second-copy-expiry']){
  materialSession=await local();let calls=0;const marker=new owner.ProtocolOwnerRefusal('canceled');let rawEnd;
  if(mutation==='blur'||mutation==='expiry'){rawEnd=materialSession.endStage;materialSession.endStage=()=>{rawEnd();if(mutation==='blur')window.dispatchEvent(new Event('blur'));else Object.defineProperty(performance,'now',{configurable:true,value:()=>baseMono()+700000});};}
  const actor={async materializeLeader(){assert.equal(this,actor);materialSession.consumeStage('materialize-leader',binding);calls++;if(calls===1&&mutation==='first-failure')throw undefined;if(calls===2&&mutation==='second-failure')throw marker;const raw=message();
   if((calls===1&&mutation==='first-copy-expiry')||(calls===2&&mutation==='second-copy-expiry')){const wire=raw.envelopes[0].wire,original=wire.some;Object.defineProperty(wire,'some',{value:function(...args){Object.defineProperty(performance,'now',{configurable:true,value:()=>baseMono()+(calls===1?121001:31001)});return original.apply(wire,args);}});}
   if(calls===1)return raw;if(mutation==='checkpoint')raw.checkpointDigest32='36'.repeat(32);if(mutation==='wire')raw.envelopes[0].wire[0]^=1;if(mutation==='deadline')raw.validUntil--;return raw;}};
  let refused=false;try{await guarded(materialSession,actor);}catch(error){refused=true;if(mutation==='second-failure')assert.equal(error,marker);}assert.equal(refused,true);assert.equal(materialSession.controller.signal.aborted,true);if(['blur','expiry','first-failure','first-copy-expiry'].includes(mutation))assert.equal(calls,1);if(rawEnd)materialSession.endStage=rawEnd;await closeLocal(materialSession);
 }
 materialSession=await owner.fixtureCapture(Math.floor(Date.now()/1000)+600,true);cleanupSession=materialSession;materialSession.beginStage('materialize-leader',binding);let cacheReads=0;
 const cachedActor={async materializeLeader(){assert.equal(this,cachedActor);assert(materialSession.consumeStage('materialize-leader',binding)<=Math.floor(Date.now()/1000)+30);cacheReads++;return message();}};
 await guarded(materialSession,cachedActor,false);assert.equal(cacheReads,1);await closeLocal(materialSession);
 phase='unmarked';let current=await create();await assert.rejects(owner.fixtureTip(current.session,current.grant),e=>e.cause==='capability');assert.equal(calls,0);current.session.dispose();await current.session.drain();
 phase='positive';current=await create();owner.fixtureConfigure(current.session,Object.freeze(['wss://relay.example.invalid/']));
 assert.equal(await owner.fixtureTip(current.session,current.grant),200);assert.deepEqual(await owner.fixtureQuote(current.session,current.grant),{feePerWeight:'4',feeMask:'1000'});current.session.dispose();await current.session.drain();
 phase='closed-cause';current=await create();owner.fixtureConfigure(current.session,Object.freeze(['wss://relay.example.invalid/']));mode='missing';
 await assert.rejects(owner.fixtureTip(current.session,current.grant),e=>e.cause==='height'&&e.status===404&&e.sourceCode==='BOUNDED_HTTP_ERROR'&&!e.message.includes('PRIVATE_CANARY'));current.session.dispose();await current.session.drain();
 phase='prepared-retirement';
 for(const fault of ['none','dispose','native','store','drain','drain-sync','free']){
  let nativeDone=false,storeDone=false,sessionDone=false,frees=0,earlyFree=false,releaseNative,releaseStore,releaseSession;
  const nativeGate=new Promise(resolve=>{releaseNative=resolve;}),storeGate=new Promise(resolve=>{releaseStore=resolve;}),sessionGate=new Promise(resolve=>{releaseSession=resolve;});
  const session={dispose(){if(fault==='dispose')throw Error('controlled disposal');},drain(){if(fault==='drain-sync'){sessionDone=true;throw Error('controlled session drain');}return sessionGate.then(()=>{sessionDone=true;if(fault==='drain')throw Error('controlled session drain');});},settlementStore:{async close(){await storeGate;storeDone=true;if(fault==='store')throw Error('controlled store');}}};
  const native={async close(){await nativeGate;nativeDone=true;if(fault==='native')throw Error('controlled native');},free(){frees++;earlyFree=!nativeDone||!storeDone||!sessionDone;if(fault==='free')throw Error('controlled free');}};
  const pending=owner.fixtureRetire(session,native,undefined),outcome=fault==='none'?pending:assert.rejects(pending,e=>e.cause==='retirement');
  releaseNative();await Promise.resolve();assert.equal(frees,0);releaseStore();await Promise.resolve();assert.equal(frees,0);releaseSession();await outcome;assert.equal(frees,1);assert.equal(earlyFree,false);
 }
 phase='archive-final-await-boundary';
 for(const invalid of [false,true]){
  // Actual export method body, inert archive transport only, no genuine host or codec claim.
  const boundary=owner.fixtureArchiveBoundary(invalid);
  if(invalid)await assert.rejects(boundary.run(),e=>e.cause==='clock');else assert.deepEqual(await boundary.run(),new Uint8Array([1]));
  assert.equal(boundary.state().consumed,!invalid);assert.equal(boundary.state().discarded,true);
  assert.equal(boundary.state().busy,false);assert.equal(boundary.state().archiveByte,invalid?0:1);
 }
 phase='file-late-failure-retirement';
 for(const primary of [undefined,new Error('PRIVATE_CANARY'),new AggregateError([false])]){
  for(const cleanupFails of [false,true]){
   let release,entered=false;const gate=new Promise(resolve=>{release=resolve;}),file={};
   const lifecycle=owner.fixtureFileFailure(async actual=>{assert.equal(actual,file);entered=true;await gate;if(cleanupFails)throw false;},file);
   let done=false;const task=lifecycle.run(primary),outcome=assert.rejects(task,e=>e instanceof owner.ProtocolOwnerRefusal&&e.cause===(cleanupFails?'retirement':'storage')).then(()=>{done=true;});
   assert.equal(lifecycle.state().backupFailed,true);assert.equal(entered,true);await Promise.resolve();assert.equal(done,false);
   release();await outcome;assert.equal(lifecycle.state().retirementFailed,cleanupFails||primary instanceof AggregateError);
  }
 }
 phase='backup-action-association';
 {
  current=await create();const session=current.session;session.endStage();
  const host={},action='export-ready-backup',capsule='31'.repeat(32),metadataDigest='32'.repeat(32),sourceDigest='33'.repeat(32);
  session.settlementHost=host;session.beginStage(action,capsule);session.consumeStage(action,capsule);
  let observations=0;
  const binding=Object.freeze({host,action,capsule32:capsule,metadataDigest32:metadataDigest,sourceDigest32:sourceDigest,assertCurrent(){session.checkOwner();observations++;}});
  owner.fixtureBackupActions.set(session,binding);
  // Private association model only. This plain token is not a genuine Core settlement host.
  const actualStage=session.assertStage;let checks=0,lastStage;
  session.assertStage=(...args)=>{const now=actualStage(...args);checks++;lastStage=now+checks;return lastStage;};
  const observed=owner.fixtureAssertBackup(session,action,capsule,metadataDigest,sourceDigest);
  assert.equal(checks,2);assert.equal(observed,lastStage);assert.equal(observations,1);session.assertStage=actualStage;
  for(const values of [['verify-ready-backup',capsule,metadataDigest,sourceDigest],[action,'41'.repeat(32),metadataDigest,sourceDigest],[action,capsule,'42'.repeat(32),sourceDigest],[action,capsule,metadataDigest,'43'.repeat(32)]])
   assert.throws(()=>owner.fixtureAssertBackup(session,...values),e=>e.cause==='capability');
  assert.equal(observations,1);session.settlementHost={};assert.throws(()=>owner.fixtureAssertBackup(session,action,capsule,metadataDigest,sourceDigest),e=>e.cause==='capability');
  session.settlementHost=host;
  owner.fixtureBackupActions.set(session,{...binding,assertCurrent(){owner.fixtureBackupActions.delete(session);}});
  assert.throws(()=>owner.fixtureAssertBackup(session,action,capsule,metadataDigest,sourceDigest),e=>e.cause==='capability');
  owner.fixtureBackupActions.set(session,binding);session.endStage();
  assert.throws(()=>owner.fixtureAssertBackup(session,action,capsule,metadataDigest,sourceDigest));owner.fixtureBackupActions.delete(session);
  session.dispose();await session.drain();
 }
 phase='backup-refusals';
 for(const historical of [true,false]){
  current=await create();current.session.endStage();const readCalls=calls;let freed=0,watchCalls=0;
  const future=String(Math.floor(Date.now()/1000)+600);
  const metadata=JSON.stringify({schema:1,tag:'leader-settlement',session32:'11'.repeat(32),graphDigest32:'22'.repeat(32),preparationDigest32:'23'.repeat(32),capsuleDigest32:'33'.repeat(32),checkpointDigest32:'34'.repeat(32),checkpointRevision:'1',unsignedLockTxid:'44'.repeat(32),fundingReady:false,fundingObserved:false,watchAcknowledged:false,messageExpiresAt:{msg4:future,msg5:future},fundingValidUntil:future,wowWatchAddress:'W'.repeat(97),wowRestoreOrigin:'100',effects:['msg4','msg5','refund','refund-spend'].map((kind,n)=>({kind,digest32:(n+10).toString(16).padStart(2,'0').repeat(32),attempts:0,state:'prepared'}))});
  const native={metadata(){return metadata;},registerWowWatch(){watchCalls++;throw Error('Watch must not be started by export');},async close(){},free(){freed++;}};
  // No host or native authority is fabricated; both refusals precede collection/artifact lookup.
  const handle=owner.fixtureOwned(native,undefined,current.session,!historical);
  assert.equal(handle.readyBackupFileView().phase,historical?'unavailable':'not-prepared');
  for(const operation of [()=>handle.saveReadyBackupFile(),()=>handle.reopenReadyBackupFile(),()=>handle.verifyReadyBackupFile()])await assert.rejects(operation(),e=>e.cause==='capability');
  await assert.rejects(handle.exportReadyBackup(),e=>e.cause===(historical?'capability':'storage'));
  if(historical)await assert.rejects(handle.prepareReadyBackupFile(),e=>e.cause==='capability');
  assert.equal(watchCalls,0);assert.equal(calls,readCalls);assert.equal(document.body?.childNodes?.length??0,0);
  await assert.rejects(handle.close(),e=>e.cause==='retirement');assert.equal(freed,1);
 }
 phase='owned-retirement';
 for(const fault of ['none','dispose','native','free']){
  current=await create();const original=current.session,dispose=original.dispose,storageGet=storage.get.bind(storage);
  let enteredCapture,releaseCapture;const captureBegan=new Promise(resolve=>{enteredCapture=resolve;}),captureGate=new Promise(resolve=>{releaseCapture=resolve;});
  storage.get=async key=>{if(key===core.BACKEND_CONFIG_KEY){enteredCapture();await captureGate;}return storageGet(key);};
  let releaseNative,nativeDone=false,frees=0,operationDone=false,earlyFree=false,reentered,handle,previewCalls=0,watchCalls=0;const readCalls=calls;
  const nativeGate=new Promise(resolve=>{releaseNative=resolve;});
  const future=String(Math.floor(Date.now()/1000)+600),metadata=JSON.stringify({schema:1,tag:'leader-settlement',session32:'11'.repeat(32),graphDigest32:'22'.repeat(32),capsuleDigest32:'33'.repeat(32),unsignedLockTxid:'44'.repeat(32),watchAcknowledged:false,messageExpiresAt:{msg4:future,msg5:future},fundingValidUntil:future,wowWatchAddress:'W'.repeat(97),wowRestoreOrigin:'100'});
  const native={metadata(){return metadata;},previewAction(){previewCalls++;throw Error('No producer preview admitted');},registerWowWatch(){watchCalls++;throw Error('No watch admitted');},async close(){await nativeGate;nativeDone=true;if(fault==='native')throw Error('controlled native');},free(){frees++;earlyFree=!nativeDone||!operationDone;if(fault==='free')throw Error('controlled free');}};
  // No host is supplied: Core must refuse host closure. This proves cleanup attempts, never authority.
  handle=owner.fixtureOwned(native,undefined,original,false);
  original.dispose=()=>{dispose();reentered=handle.close();if(fault==='dispose')throw Error('controlled disposal');};
  const operation=handle.registerWowWatch();operation.then(()=>{operationDone=true;},()=>{operationDone=true;});
  const rejected=assert.rejects(operation,e=>e.cause==='wallet');await captureBegan;
  const closing=handle.close(),retired=assert.rejects(closing,e=>e.cause==='retirement');assert.equal(closing,reentered);assert.equal(handle.close(),closing);
  releaseNative();await Promise.resolve();assert.equal(frees,0);releaseCapture();await rejected;await retired;
  assert.equal(frees,1);assert.equal(earlyFree,false);assert.equal(previewCalls,0);assert.equal(watchCalls,0);assert.equal(calls,readCalls);storage.get=storageGet;
 }
 phase='backup-owned-cleanup';
 {
  const mini=await import(${JSON.stringify(resolve(root,'packages/ui/src/components/__tests__/mini-dom.ts'))});
  const restoreMini=mini.installMiniDom(),body=mini.miniDocument.createElement('body'),oldElement=globalThis.HTMLElement;
  globalThis.document={...mini.miniDocument,body,visibilityState:'visible',hasFocus:()=>true,addEventListener(){},removeEventListener(){}};
  globalThis.HTMLElement=mini.MiniElement;mini.MiniElement.prototype.focus=()=>{};
  const control=async id=>{for(let n=0;n<200;n++){const node=mini.byTestId(body,id);if(node)return node;await new Promise(r=>setTimeout(r,5));}throw Error('Backup confirmation control missing');};
  const approve=async()=>{
   mini.click(await control('settlement-approve'));const input=await control('operation-password');input.value=password;
   const event={type:'input',target:input,currentTarget:input,preventDefault(){},stopPropagation(){}};
   for(const listener of input.listeners.get('input')??[])listener.call(input,event);
   await new Promise(r=>setTimeout(r,0));let form=input.parentNode;while(form&&form.localName!=='form')form=form.parentNode;assert(form);
   for(const listener of form.listeners.get('submit')??[])listener.call(form,{...event,type:'submit',currentTarget:form});
  };
  try{
   for(const fault of ['held-capture-close','codec-close']){
    current=await create();current.session.endStage();let frees=0,nativeClosed=false,operationDone=false,earlyFree=false,codecClosed=0,archiveExposed=false;
    const future=String(Math.floor(Date.now()/1000)+600),metadata=JSON.stringify({schema:1,tag:'leader-settlement',session32:'11'.repeat(32),graphDigest32:'22'.repeat(32),preparationDigest32:'23'.repeat(32),capsuleDigest32:'33'.repeat(32),checkpointDigest32:'34'.repeat(32),checkpointRevision:'1',unsignedLockTxid:'44'.repeat(32),fundingReady:false,fundingObserved:false,watchAcknowledged:true,messageExpiresAt:{msg4:future,msg5:future},fundingValidUntil:future,wowWatchAddress:'W'.repeat(97),wowRestoreOrigin:'100',effects:['msg4','msg5','refund','refund-spend'].map((kind,n)=>({kind,digest32:(n+10).toString(16).padStart(2,'0').repeat(32),attempts:0,state:'prepared'}))});
    const native={metadata(){return metadata;},async close(){nativeClosed=true;},free(){frees++;earlyFree=!nativeClosed||!operationDone;}};
    const handle=owner.fixtureOwned(native,undefined,current.session,true),captureCodec=walletKeystore.captureNativeSettlementBackupCodec.bind(walletKeystore);
    let releaseCapture,entered;const captureBegan=new Promise(r=>{entered=r;}),gate=new Promise(r=>{releaseCapture=r;});
    walletKeystore.captureNativeSettlementBackupCodec=async w=>{
     const actual=await captureCodec(w);entered();if(fault==='held-capture-close')await gate;
     return Object.freeze({...actual,close(){codecClosed++;actual.close();if(fault==='codec-close')throw Error('Controlled codec retirement');}});
    };
    let operation;
    try{
     operation=handle.exportReadyBackup();operation.then(()=>{archiveExposed=true;operationDone=true;},()=>{operationDone=true;});
     const rejected=assert.rejects(operation,e=>e.cause===(fault==='codec-close'?'retirement':'wallet')&&(fault!=='codec-close'||e.primaryCause==='storage'));
     await approve();await captureBegan;
     if(fault==='held-capture-close'){
      const closing=handle.close(),refused=assert.rejects(closing,e=>e.cause==='retirement');
      await Promise.resolve();assert.equal(frees,0);releaseCapture();await rejected;await refused;
     }else{
      await rejected;await assert.rejects(handle.close(),e=>e.cause==='retirement');
     }
     assert.equal(archiveExposed,false);assert.equal(codecClosed,1);assert.equal(frees,1);assert.equal(earlyFree,false);
     assert.equal(body.childNodes.length,0);
    }finally{
     releaseCapture();walletKeystore.captureNativeSettlementBackupCodec=captureCodec;
     await operation?.catch(()=>{});await handle.close().catch(()=>{});
    }
   }
  }finally{restoreMini();globalThis.HTMLElement=oldElement;}
 }
 phase='source-aba';current=await create();owner.fixtureConfigure(current.session,Object.freeze(['wss://relay.example.invalid/']));mode='pending';let began=new Promise(resolve=>{entered=resolve;});
 let pending=owner.fixtureTip(current.session,current.grant);await began;core.api.setBaseUrl('https://other-source.example.invalid/api/v1');core.api.setBaseUrl(url);release();finishFetch=undefined;await assert.rejects(pending);current.session.dispose();await current.session.drain();
 phase='foreground-drain';current=await create();owner.fixtureConfigure(current.session,Object.freeze(['wss://relay.example.invalid/']));began=new Promise(resolve=>{entered=resolve;});
 pending=owner.fixtureTip(current.session,current.grant);await began;window.dispatchEvent(new Event('blur'));await assert.rejects(pending);
 let drained=false;const drain=current.session.drain().then(()=>{drained=true;});await Promise.resolve();assert.equal(drained,false);release();finishFetch=undefined;await drain;assert.equal(drained,true);
 current.session.foregroundEpoch.resume();assert.throws(()=>current.grant.assertCurrent());current.session.dispose();await current.session.drain();
 phase='funding-callback';current=await create();const fundHost={},fundFile={},fundVerified={},capsule='12'.repeat(32);current.session.settlementHost=fundHost;current.session.endStage();
 current.session.beginStage('fund-lock',capsule);current.session.consumeStage('fund-lock',capsule);let sourceChecks=0;
 const fundBinding={host:fundHost,file:fundFile,verified:fundVerified,capsule32:capsule,assertCurrent(){sourceChecks++;current.session.assertStage('fund-lock',capsule);}};
 owner.fixtureFundingActions.set(current.session,fundBinding);assert.equal(typeof owner.fixtureAssertFunding(current.session,capsule),'number');assert.equal(sourceChecks,1);
 assert.throws(()=>owner.fixtureAssertFunding({...current.session},capsule));
 owner.fixtureFundingActions.set(current.session,{...fundBinding,assertCurrent(){owner.fixtureFundingActions.delete(current.session);}});assert.throws(()=>owner.fixtureAssertFunding(current.session,capsule));
 current.session.endStage();current.session.dispose();await current.session.drain();
 phase='original-expiry';wallet.sessionExpiresAtMs=Date.now()+4000;const original=wallet.sessionExpiresAtMs,capturedCap=Math.floor(original/1000);
 // Derive the owner cap from the captured wallet expiry.
 current=await create(capturedCap);owner.fixtureConfigure(current.session,Object.freeze(['wss://relay.example.invalid/']));assert.equal(current.session.walletExpiryMs,original);wallet.sessionExpiresAtMs=Date.now()+60000;
 const expirySignal=current.session.controller.signal;let expiryTimer,onExpiry;
 const aborted=new Promise(resolve=>{onExpiry=resolve;if(expirySignal.aborted)resolve();else expirySignal.addEventListener('abort',onExpiry,{once:true});});
 const expiryBound=new Promise((_,reject)=>{expiryTimer=setTimeout(()=>reject(Error('Captured wallet cap did not abort the read')),Math.max(0,original-Date.now())+1000);});void expiryBound.catch(()=>{});
 began=new Promise(resolve=>{entered=resolve;});pending=owner.fixtureTip(current.session,current.grant);const expired=assert.rejects(pending);void expired.catch(()=>{});
 try{
  await Promise.race([began,expiryBound]);await Promise.race([Promise.all([expired,aborted]),expiryBound]);
  assert.equal(current.session.walletExpiryMs,original);assert.equal(current.session.deadline,capturedCap);assert.equal(expirySignal.aborted,true);
  assert.ok(capturedCap*1000<=original);assert.ok(['owner-timer-fired','owner-wall-expired','owner-monotonic-expired'].includes(current.session.firstFailure()));
 }finally{clearTimeout(expiryTimer);expirySignal.removeEventListener('abort',onExpiry);release?.();finishFetch=undefined;current.session.dispose();await current.session.drain();}
 await walletKeystore.lock();console.log(JSON.stringify({ok:true,scope:'actual private read/Session functions, synthetic wallet and inert HTTP; no native protocol authority'}));
}catch{console.log(JSON.stringify({ok:false,phase}));process.exitCode=1;}
finally{finishFetch?.();cleanupSession?.dispose();try{await cleanupSession?.drain();await cleanupWallet?.lock();}catch{process.exitCode=3;}}
`;
  const bundle=await build({absWorkingDir:root,stdin:{contents:entry,resolveDir:root,loader:'ts'},bundle:true,write:false,format:'esm',platform:'node',jsx:'automatic',jsxImportSource:'preact',metafile:true,
   external:['@smirk/internal/protocol-owner-wasm'],plugins:[{name:'private-maker-read-test',setup(builder){
    builder.onResolve({filter:/^@smirk\/internal\/ready-backup-continuity-qualification$/},()=>({path:'fixed-disabled-continuity',namespace:'private-disabled-continuity'}));
    builder.onLoad({filter:/.*/,namespace:'private-disabled-continuity'},()=>({contents:'export const configuration=Object.freeze({enabled:false});',loader:'js'}));
    builder.onResolve({filter:/^@smirk\/internal\/native-swap-product-config$/},()=>({path:'fixed-backup-refusal-metadata',namespace:'private-backup-config'}));
    builder.onLoad({filter:/.*/,namespace:'private-backup-config'},()=>({contents:'export const configuration='+JSON.stringify({enabled:true,metadata:backupArtifactMetadata})+';',loader:'js'}));
    builder.onLoad({filter:/[/\\]protocol-owner\.tsx$/},async args=>{
    assert.equal(args.path,source);return{contents:(await readFile(args.path,'utf8'))+'\nexport {capture as fixtureCapture,configureMakerPolicy as fixtureConfigure,readMakerWowTip as fixtureTip,readMakerWowQuote as fixtureQuote,retireSettlementPreparation as fixtureRetire,ownedSettlement as fixtureOwned,retainContinuationFailure as fixtureRetainFailure,continuationFailures as fixtureFailureRecords,materializeLeaderResult as fixtureMaterializeResult,backupActions as fixtureBackupActions,assertOriginalBackupAction as fixtureAssertBackup,fundingActions as fixtureFundingActions,assertOriginalFundingAction as fixtureAssertFunding};\n'+failureFixture+exportFixture,loader:'tsx',resolveDir:dirname(args.path)};
   });}}]});
  const inputs=Object.keys(bundle.metafile!.inputs).map(path=>resolve(root,path));assert(inputs.includes(source));
  for(const path of inputs.filter(path=>/[/\\]packages[/\\](core|wasm)[/\\](src|dist)[/\\]/.test(path)))assert(path.startsWith(root+'/')&&!/[/\\](core|wasm)[/\\]src[/\\]/.test(path));
  const path=join(directory,'read.mjs');await writeFile(path,bundle.outputFiles[0]!.contents);
  const result=spawnSync(process.execPath,[path,resolve(root,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm')],{encoding:'utf8',timeout:20000,maxBuffer:65536});
  let status:{ok?:boolean;phase?:string}={};try{status=JSON.parse(result.stdout);}catch{/* Metadata only. */}
  assert(result.status===0&&status.ok,'Actual private maker reads refused at '+(status.phase??'startup'));
  assert.deepEqual(await readFile(source),before);
 }finally{await rm(directory,{recursive:true,force:true});}
});

/** Actual fixed method bodies with inert results only; no host, file proof or funding admission is minted. */
async function privateFundingControllerMethods() {
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8');const ast=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const owned=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ownedSettlement');assert(owned);
 const actions=new Map<string,ts.Node>();const visit=(node:ts.Node)=>{if(ts.isPropertyAssignment(node)&&['fundLock','verifyReadyBackupFile'].includes(node.name.getText(ast))&&ts.isArrowFunction(node.initializer)&&ts.isCallExpression(node.initializer.body)){const work=node.initializer.body.arguments[0];assert(work&&ts.isArrowFunction(work));actions.set(node.name.getText(ast),work);}ts.forEachChild(node,visit);};visit(owned);
 const compile=async(name:string)=>{const work=actions.get(name);assert(work);return(await import('esbuild')).transform('const operation='+work.getText(ast)+';', {loader:'ts',format:'esm',target:'node22'});};
 return{async funding(){return new Function('original','assertMakerInitialFundingAdmission','const firstMakerCases=new WeakMap();'+(await compile('fundLock')).code+';return operation;');},async verification(){return new Function('backupStage','verifyLeaderReadyBackupFile','failBackupFile','fail','host','let busy=false,closed=false,canFund=true,backupFile={},verifiedBackup;'+(await compile('verifyReadyBackupFile')).code+';return {run:operation,read:()=>verifiedBackup,busy:()=>busy};');}};
}
test('funding continuity fixed initial maker path refuses before source prompts or signing',async()=>{
 const helper=await privateFundingControllerMethods(),factory=await helper.funding();const {assertMakerInitialFundingAdmission,NativeMakerSettlementPolicyRefusal}=await import('../native-maker-settlement-policy');
 const work=factory({makerPolicy:{}},assertMakerInitialFundingAdmission);await assert.rejects(work(),(error:unknown)=>error instanceof NativeMakerSettlementPolicyRefusal&&error.cause==='funding');
});
test('funding continuity controller retains only the returned data reference after its final await check',async()=>{
 const factory=await(await privateFundingControllerMethods()).verification(),reference={type:'inert-verified-data'};
 for(const invalidate of [false,true]){let caught=false;const value=factory(async(_action:string,work:(...args:unknown[])=>Promise<void>)=>{await work({},{} ,'');return()=>{if(invalidate)throw false;};},async()=>reference,async(error:unknown)=>{throw error;},()=>{throw Error('Inert capability refusal');},{});
  try{await value.run();}catch(error){caught=true;assert.equal(error,false);}assert.equal(caught,invalidate);assert.equal(value.read(),invalidate?undefined:reference);assert.equal(value.busy(),false);
 }
});

/** Local AST model only. Its registry and callbacks cannot mint a product handle or Core denial. */
async function qualificationEntryModel(profile:unknown){
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const bodies=['finishFundingQualification','qualifyOriginalFundingContinuity'].map(name=>{const item=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(item);return item.getText(tree).replace(/^export /,'');}).join('\n');
 const importSite="import('@smirk/internal/ready-backup-continuity-qualification')";assert.equal(bodies.split(importSite).length,2);
 const code=ts.transpile(bodies.replace(importSite,'loadProfile()'),{target:ts.ScriptTarget.ES2022}),owners=new WeakMap<object,unknown>();
 const api=new Function('fundingQualificationOwners','loadProfile','ProtocolOwnerRefusal','fail',code+';return qualifyOriginalFundingContinuity;')(owners,async()=>({configuration:profile}),ProtocolOwnerRefusal,(cause:string)=>{throw new ProtocolOwnerRefusal(cause as never);});return{owners,run:api};
}
const boundaryProjection=()=>Object.freeze({kind:'fundless-continuity-boundary',stage:'release-table',continuityValidated:true,bindingConsumed:true,releaseGranted:false});
const qualificationGate=()=>{let yes!:(value?:unknown)=>void,no!:(error:unknown)=>void;const promise=new Promise<unknown>((resolve,reject)=>{yes=resolve;no=reject;});return{promise,yes,no};};
test('actual qualification entry refuses foreign copied historical and accessor handles without reading them',async()=>{
 let reads=0;const foreign=Object.defineProperty({},'metadata',{get(){reads++;throw Error('PRIVATE_CANARY');}}),proxy=new Proxy({},{get(){reads++;throw Error('PRIVATE_CANARY');},getPrototypeOf(){reads++;throw Error('PRIVATE_CANARY');}});
 for(const value of [foreign,proxy,{type:'owned-settlement'},{metadata:()=>''}])await assert.rejects(qualifyOriginalFundingContinuity(value as never),check('capability'));assert.equal(reads,0);
});
test('default-disabled qualification model claims once before await and retires without prompts or a tracked task',async()=>{
 const model=await qualificationEntryModel({enabled:false}),handle={};let claimed=0,runs=0,closes=0;
 model.owners.set(handle,{claim(){claimed++;},async run(){runs++;return boundaryProjection();},async close(){closes++;}});
 const work=model.run(handle);assert.equal(claimed,1);await assert.rejects(model.run(handle),check('capability'));await assert.rejects(work,check('capability'));assert.equal(runs,0);assert.equal(closes,1);
 await assert.rejects(qualifyOriginalFundingContinuity(handle as never),check('capability'),'local model registration is not product authority');
});
test('qualification model waits tracked work before outer close and publishes only after that terminal',async()=>{
 const model=await qualificationEntryModel({enabled:true,purpose:'synthetic-ready-saved-file-continuity'}),handle={},task=qualificationGate(),terminal=qualificationGate();let workSettled=false,closeCalls=0,done=false;
 model.owners.set(handle,{claim(){},async run(){try{return await task.promise;}finally{workSettled=true;}},async close(){assert.equal(workSettled,true);closeCalls++;await terminal.promise;}});
 const pending=model.run(handle).then((value:unknown)=>{done=true;return value;});await sleep(0);assert.equal(closeCalls,0);task.yes(boundaryProjection());await sleep(0);assert.equal(closeCalls,1);assert.equal(done,false);terminal.yes();const value=await pending;assert.deepEqual(value,{...boundaryProjection(),ownerRetired:true});assert(Object.isFrozen(value));await assert.rejects(model.run(handle),check('capability'));
});
test('qualification model preserves falsy first errors and cleanup rejection without rearming',async()=>{
 for(const primary of [undefined,false,null])for(const cleanupFails of [false,true]){
  const model=await qualificationEntryModel({enabled:true,purpose:'synthetic-ready-saved-file-continuity'}),handle={};let closes=0;
  model.owners.set(handle,{claim(){},async run(){throw primary;},async close(){closes++;if(cleanupFails)throw false;}});
  let caught=false;try{await model.run(handle);}catch(error){caught=true;if(cleanupFails){assert(error instanceof AggregateError);assert.deepEqual(error.errors,[primary,false]);}else assert.equal(error,primary);}assert(caught);assert.equal(closes,1);await assert.rejects(model.run(handle),check('capability'));
 }
 const model=await qualificationEntryModel({enabled:true,purpose:'synthetic-ready-saved-file-continuity'}),handle={};let ran=false;
 model.owners.set(handle,{claim(){throw undefined;},async run(){ran=true;},async close(){throw false;}});await assert.rejects(model.run(handle),(error:unknown)=>error instanceof AggregateError&&error.errors[0]===undefined&&error.errors[1]===false);assert.equal(ran,false);
});

/** Actual shared prefix with inert collaborators. Local denials and leases are never product authority. */
async function initialFundingPrefixModel(fault?:string,primary?:unknown,cleanup?:unknown){
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let initializer:ts.Expression|undefined;
 const visit=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='withInitialFunding')initializer=node.initializer;ts.forEachChild(node,visit);};visit(tree);assert(initializer);
 const code=ts.transpile('const prefix='+initializer.getText(tree)+';',{target:ts.ScriptTarget.ES2022}),events:string[]=[],file={},verified={},host={},denial={},projection=boundaryProjection(),fundingActions=new WeakMap<object,unknown>();let operationReads=0,sourceLive=true;
 const metadata={watchAcknowledged:true,fundingValidUntil:'1000',messageExpiresAt:{msg4:'1000',msg5:'1000'},capsuleDigest32:'12'.repeat(32),wowWatchAddress:'inert'},lease={mode:'ledger',assertCurrent(){events.push('lease-current');},reserveProtocolFunding(){events.push('reserve');if(fault==='unexpected-operation')return new Proxy({},{get(){operationReads++;throw Error('PRIVATE_CANARY');}});throw denial;}};
 const original={wallet:{},foregroundEpoch:{capture:()=>({signal:new AbortController().signal,assertCurrent(){if(fault==='epoch')throw primary;}})},checkOwner:()=>100,beginStage:()=>events.push('begin'),consumeStage:()=>events.push('consume'),assertStage:()=>events.push('stage'),acquireLedger:async()=>{events.push('acquire');return lease;},releaseLedger:async()=>{events.push('release');if(fault==='cleanup')throw cleanup;},endStage:()=>events.push('end')};
 const dependencies={original,host,fundingActions,leaderReadyBackupFileView:()=>({phase:'verified'}),settlementBackupArtifact:async()=>({assertCurrent(){if(!sourceLive)throw primary;}}),current:()=>metadata,previewLeaderFunding:()=>({amountAtoms:'1',feeAtoms:'1',changeAtoms:'1',lockTxid:'34'.repeat(32)}),foreground:()=>{},uint:BigInt,settlementConfirmation:async()=>{events.push('confirm');if(fault==='confirmation')throw primary;},amount:()=>'',api:{getBaseUrl:()=>''},authorizeSwapSettlement:async()=>{events.push('password');if(fault==='source-after-password')sourceLive=false;},readyBackupMetadata:()=>metadata,native:{metadata:()=>'',assertFundingWindow:()=>events.push('window'),takeFundingBinding:()=>{events.push('take');return{};}},assertBackupMetadataUnchanged:()=>{},refreshForFunding:async(_session:unknown,_capsule:unknown,action:{continuity:object})=>{events.push('watch');action.continuity={};},bindLeaderFundingLease:async()=>{events.push('bind');},projectInitialFundingReleaseRefusal:(error:unknown)=>error===denial?projection:undefined,abandonLeaderFundingContinuity:()=>events.push('abandon'),fail:(cause:string)=>{throw new ProtocolOwnerRefusal(cause as never);},refusal:(error:unknown)=>error};
 const actual=new Function(...Object.keys(dependencies),'let busy=false,closed=false,backupFailed=false,canFund=true,backupFile=arguments[0].file,verifiedBackup=arguments[0].verified,retirementFailed=false;'+code+';return {run:prefix,state:()=>({busy,retirementFailed})};');
 Object.assign(original,{file,verified});const model=actual(...Object.values(dependencies));
 return{events,projection,denial,model,fundingActions,original,reads:()=>operationReads};
}
test('actual shared prefix reaches reserve only after Watch lease and final window then retires before publishing the denial',async()=>{
 const value=await initialFundingPrefixModel();const result=await value.model.run(true,async()=>{assert.fail('no operation from final denial');},(projection:unknown)=>{value.events.push('publish');return projection;});assert.equal(result,value.projection);
 const position=(name:string)=>{const i=value.events.indexOf(name);assert(i>=0);return i;};
 for(const [before,after]of [['confirm','password'],['password','watch'],['watch','acquire'],['acquire','bind'],['bind','window'],['window','take'],['take','reserve'],['reserve','abandon'],['abandon','release'],['release','end'],['end','publish']] as const)assert(position(before)<position(after));
 assert.equal(value.fundingActions.has(value.original),false);assert.deepEqual(value.model.state(),{busy:false,retirementFailed:false});
});
test('qualification refuses an unexpected operation without inspecting or invoking it',async()=>{
 const value=await initialFundingPrefixModel('unexpected-operation');await assert.rejects(value.model.run(true,async()=>{throw new ProtocolOwnerRefusal('capability');},()=>assert.fail('no denial marker')),check('capability'));assert.equal(value.reads(),0);assert(value.events.includes('release'));assert(value.events.includes('end'));
});
test('shared prefix preserves first falsy refusal and independently joins cleanup on source or context loss',async()=>{
 for(const primary of [undefined,false,null])for(const fault of ['confirmation','source-after-password','epoch']){
  const value=await initialFundingPrefixModel(fault,primary);let caught=false;try{await value.model.run(true,async()=>assert.fail('no operation'),()=>assert.fail('no denial'));}catch(error){caught=true;assert.equal(error,primary);}assert(caught);assert.equal(value.events.includes('reserve'),false);assert(value.events.includes('release'));assert(value.events.includes('end'));assert.equal(value.model.state().busy,false);
 }
 const value=await initialFundingPrefixModel('cleanup',false,undefined);await assert.rejects(value.model.run(true,async()=>assert.fail('no operation'),()=>assert.fail('no publication before cleanup')),(error:unknown)=>error instanceof AggregateError&&error.errors[0]===value.denial&&error.errors[1]===undefined);assert.equal(value.model.state().retirementFailed,true);assert(value.events.includes('end'));
});

test('fixed synthetic maker refuses closed source before observing wallet or creating a coordinator',async()=>{
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const declaration=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='createSyntheticLeaderQualificationMaker');assert(declaration);
 const code=ts.transpileModule(declaration.getText(source).replace('export ',''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const primary=Object.freeze({});let touched=0;
 const actual=new Function('currentNativeLeaderFundingQualification','walletKeystore',code+';return createSyntheticLeaderQualificationMaker;')(()=>{throw primary;},{getUnlocked(){touched++;throw Error('Unexpected wallet observation');}});
 await assert.rejects(actual({}, {}, [], '',new AbortController().signal),error=>error===primary);assert.equal(touched,0);
});

test('fixed real-maker default refuses before foreground password storage or native construction',async()=>{
 const before=body.childNodes.length;await assert.rejects(createFirstNativeLeaderMaker(new AbortController().signal));assert.equal(body.childNodes.length,before);assert.equal(outbound,0);
});
/** Private dialog lifetime model. No source, persistent MV3 surface or enrollment is minted. */
async function firstPasswordLifetimeModel(){
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='confirmFirstMakerPassword');assert(node);
 const transformed=ts.transform(node,[context=>root=>{const visit=(n:ts.Node):ts.VisitResult<ts.Node>=>{if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword){assert.equal(n.arguments[0]?.getText(source),"'./operation-password-dialog'");return ts.factory.createCallExpression(ts.factory.createIdentifier('loadDialog'),undefined,[]);}return ts.visitEachChild(n,visit,context);};return ts.visitNode(root,visit) as ts.FunctionDeclaration;}]);
 const code=ts.transpileModule(ts.createPrinter().printNode(ts.EmitHint.Unspecified,transformed.transformed[0]!,source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;transformed.dispose();
 let finish!:(ref:object)=>void,verify!:(password:string)=>Promise<void>,cancel!:(error:unknown)=>void,ready!:()=>void,revoked=0,active=true,dialogCalls=0;const entered=new Promise<void>(r=>{ready=r;}),held=new Promise<object>(r=>{finish=r;}),pending=new Set<Promise<unknown>>(),policy={},wallet={},controller=new AbortController();
 const session={wallet,controller,foregroundEpoch:{capture:()=>({signal:controller.signal,assertCurrent(){if(!active)throw false;}})},checkOwner(){if(!active)throw false;},trackTerminal(p:Promise<unknown>){pending.add(p);}};
 const values={loadDialog:async()=>({promptOperationPassword:(_message:string,callback:typeof verify)=>{dialogCalls++;verify=callback;ready();return new Promise<void>((_yes,no)=>{cancel=no;});}}),walletKeystore:{captureFirstNativeLeaderEnrollment:()=>held},WalletKeystore:{revokeFirstNativeLeaderEnrollment(){revoked++;},assertFirstNativeLeaderEnrollment:()=>policy},ProtocolOwnerRefusal,fail:(cause:string)=>{throw new ProtocolOwnerRefusal(cause as never);}};
 const run=new Function(...Object.keys(values),code+';return confirmFirstMakerPassword;')(...Object.values(values));
 return{run:()=>run(session,policy),entered,start:()=>verify('inert-password'),cancel(error:unknown){active=false;cancel(error);},finish,revoked:()=>revoked,pending,dialogs:()=>dialogCalls};
}
test('actual password continuation owns late verification and revokes it before exposing a canceled dialog',async()=>{
 for(const primary of [undefined,false,null]){const f=await firstPasswordLifetimeModel(),work=f.run();void work.catch(()=>{});await f.entered;const verify=f.start();void verify.catch(()=>{});assert.equal(f.pending.size,1);f.cancel(primary);let done=false;void work.finally(()=>{done=true;}).catch(()=>{});await Promise.resolve();assert.equal(done,false);f.finish({});await assert.rejects(work,error=>error===primary);await assert.rejects(verify);assert(f.revoked()>0);assert.equal(f.dialogs(),1);}
});

test('actual journal failure retirement keeps falsy primary and attempts all cleanup before held drain',async()=>{
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='retireJournalInitialization');assert(node);
 const code=ts.transpileModule(node.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 for(const primary of [undefined,false,null])for(const hasLife of [false,true]){
  const events:string[]=[];let release!:()=>void;const held=new Promise<void>(r=>{release=r;}),session={controller:new AbortController(),dispose(){events.push('dispose');throw false;},async drain(){events.push('drain');await held;}},life={async close(){events.push('life');await held;}};
  const run=new Function('firstMakerCases','WalletKeystore',code+';return retireJournalInitialization;')(new WeakMap([[session,{enrollment:{}}]]),{revokeFirstNativeLeaderEnrollment(){events.push('revoke');}});
  let done=false;const work=run(session,hasLife?life:undefined,()=>{events.push('detach');throw undefined;},primary);const refused=assert.rejects(work,(error:unknown)=>error instanceof AggregateError&&error.errors[0]===primary&&error.errors.includes(false)&&error.errors.includes(undefined)).then(()=>{done=true;});
  await Promise.resolve();assert.equal(done,false);assert(events.includes('revoke'));assert(events.includes('detach'));assert(events.includes('dispose'));assert(events.includes(hasLife?'life':'drain'));release();await refused;
 }
});

/** Actual private guard/publication bodies with inert host/decoder seams, not a real enrollment. */
async function firstPublicCaseModel(){
 const {createHash}=await import('node:crypto'),source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=['firstMakerPublicOriginal','firstMakerPublicClientSource','captureFirstMakerPublicOffer','copyFirstMakerPublicCase','retainFirstMakerPublicOffer','exportFirstNativeLeaderPublicCase','makerIo'];
 const nodes=names.map(name=>{const n=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(n);return n;});
 const transformed=ts.transform(nodes,[context=>node=>{const visit=(n:ts.Node):ts.VisitResult<ts.Node>=>{if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword){assert.equal(n.arguments[0]?.getText(source),"'@smirk/internal/native-swap-product-config'");return ts.factory.createCallExpression(ts.factory.createIdentifier('loadConfiguration'),undefined,[]);}return ts.visitEachChild(n,visit,context);};return ts.visitNode(node,visit) as ts.FunctionDeclaration;}]);
 const code=ts.transpileModule(transformed.transformed.map(n=>ts.createPrinter().printNode(ts.EmitHint.Unspecified,n,source).replace(/^export /gm,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;transformed.dispose();
 let current=true,primary:unknown=undefined,phase='awaiting-connect',busy=false,configGate:Promise<unknown>|undefined,decoderGate:Promise<void>|undefined,hostChecks=0,decodes=0,posts=0,failPost=false;
 const now=Math.floor(Date.now()/1000),controller=new AbortController(),wallet={},parent={},enrollment={},event='1'.repeat(64),wire=new Uint8Array([1,2,3]);
 const sha256=(bytes:Uint8Array)=>new Uint8Array(createHash('sha256').update(bytes).digest()),bytesToHex=(bytes:Uint8Array)=>Buffer.from(bytes).toString('hex');
 const proposal={...p(),time_valid:'900',deadline:String(now+1000)}, {deadline:_deadline,...terms}=proposal;
 const offer={schema:1,kind:'offer',digest32:bytesToHex(sha256(wire)),eventId32:event,offerId28:'2'.repeat(56),sender33:'03'+'3'.repeat(64),route32:'4'.repeat(64),validUntil:String(now+900),proposal:terms};
 const policy={case32:'5'.repeat(64),campaign32:'6'.repeat(64),allocationDigest32:'7'.repeat(64),clientSourceCommit40:'8'.repeat(40),proposal,relayUrls:['wss://relay.example.invalid/'],discoveryRecipient33:'03'+'9'.repeat(64)};
 const configuration={enabled:true,clientSourceCommit40:policy.clientSourceCommit40},saved={enrollment,policy,parent,descriptor:{schema:1,walletScope32:'a'.repeat(64)},source:{value:{productWasmDigest32:'b'.repeat(64)},assertCurrent(){if(!current)throw primary;}}};
 const check=()=>{if(!current)throw primary;return now;},scope={signal:controller.signal,assertCurrent:check};
 const session={wallet,controller,deadline:now+1000,checkOwner:check,foregroundEpoch:{assertCurrent:check,capture:()=>scope},trackTerminal(){}};
 const maker={view:()=>({phase,busy})},cases=new WeakMap<object,unknown>([[session,saved]]),sessions=new WeakMap<object,unknown>([[maker,session]]),publications=new WeakMap();
 class Relay{async publish(){posts++;if(failPost)throw primary;return{eventId:event,outcome:'unknown',relayAcknowledgements:0};}async close(){}}
 const fail=()=>{throw new Error('Inert public-case refusal');};
 const values={encoder:new TextEncoder(),firstMakerCases:cases,firstMakerSessions:sessions,firstMakerPublications:publications,assertFirstMakerCase(s:unknown){check();if(cases.get(s as object)!==saved)fail();return saved;},assertFirstNativeLeaderOriginal(h:unknown,e:unknown,w:unknown){hostChecks++;check();if(h!==parent||e!==enrollment||w!==wallet)fail();},loadConfiguration:async()=>{if(configGate)await configGate;return{configuration};},inspectNativeFollowerOffer:async()=>{decodes++;if(decoderGate)await decoderGate;return Object.freeze({...offer,proposal:Object.freeze({...offer.proposal})});},fail,sha256,bytesToHex,canonicalJson:JSON.stringify,NativeMakerRelay:Relay,ProtocolOwnerRefusal:Error,assertMakerAccept:fail,confirmTradeStage:async()=>{},authorizeSwapSettlement:async()=>{},clock:()=>Date.now()};
 const actual=new Function(...Object.keys(values),code+';return {captureFirstMakerPublicOffer,retainFirstMakerPublicOffer,exportFirstNativeLeaderPublicCase,makerIo};')(...Object.values(values));
 const frame={wire,eventId:event,expires:now+900,semanticDeadline:now+900};
 return{actual,session,maker,saved,configuration,frame,cases,sessions,publications,policy,offer,counts:()=>({hostChecks,decodes,posts}),revoke(value:unknown){current=false;primary=value;},setPhase(value:string){phase=value;},setBusy(value:boolean){busy=value;},holdConfig(value:Promise<unknown>){configGate=value;},holdDecoder(value:Promise<void>){decoderGate=value;},failPost(value:unknown){primary=value;failPost=true;},io:()=>actual.makerIo(session,{historyStart:now,take:()=>[frame]},policy.relayUrls)};
}
test('actual private public-export path admits only the known original and never reflects unknown maker fields',async()=>{
 const m=await firstPublicCaseModel();let reads=0;const unknown=new Proxy({}, {get(){reads++;throw undefined;},getPrototypeOf(){reads++;throw undefined;}});
 await assert.rejects(m.actual.exportFirstNativeLeaderPublicCase(unknown));await assert.rejects(m.actual.exportFirstNativeLeaderPublicCase({...m.maker}));assert.equal(reads,0);assert.equal(m.counts().decodes,0);
 await assert.rejects(m.actual.exportFirstNativeLeaderPublicCase(m.maker));
 const foreign=await firstPublicCaseModel();foreign.saved.parent={};await assert.rejects(foreign.actual.captureFirstMakerPublicOffer(foreign.session,[foreign.frame]));assert.equal(foreign.counts().decodes,0);
 const ordinary=await firstPublicCaseModel();ordinary.cases.delete(ordinary.session);await assert.rejects(ordinary.actual.captureFirstMakerPublicOffer(ordinary.session,[ordinary.frame]));assert.equal(ordinary.counts().decodes,0);
});
test('actual own publication retains only public copies and preserves unknown submission rather than stock receipt',async()=>{
 const m=await firstPublicCaseModel(),io=m.io();const deliveries=await io.publish('offer');assert.equal(deliveries[0].outcome,'unknown');assert(m.frame.wire.every(v=>v===0));
 const first=await m.actual.exportFirstNativeLeaderPublicCase(m.maker),second=await m.actual.exportFirstNativeLeaderPublicCase(m.maker);
 assert.notEqual(first,second);assert.notEqual(first.offer,second.offer);assert.notEqual(first.source,second.source);assert(Object.isFrozen(first)&&Object.isFrozen(first.offer.proposal));
 assert.equal(first.offer.offerId28,m.offer.offerId28);assert.equal(first.offer.route32,m.offer.route32);assert.equal(first.discoveryRecipient33,m.policy.discoveryRecipient33);
 assert.equal(first.publication.outcome,'unknown');assert.equal(first.stockReceiptVerified,false);assert.equal(first.financialAuthority,false);assert.equal(m.counts().posts,1);assert.equal(m.counts().decodes,1);assert(m.counts().hostChecks>1);
 for(const key of ['wire','wallet','enrollment','parent','password','seed','key','capsule'])assert(!Object.hasOwn(first,key));
 m.setPhase('awaiting-bid');await assert.rejects(m.actual.exportFirstNativeLeaderPublicCase(m.maker));
});
test('actual capture and exposure recheck source and original across held reads and preserve falsy failures',async()=>{
 const m=await firstPublicCaseModel();let release!:()=>void;m.holdDecoder(new Promise<void>(r=>{release=r;}));const task=m.actual.captureFirstMakerPublicOffer(m.session,[m.frame]);const refused=assert.rejects(task,error=>error===false);await new Promise(r=>setTimeout(r,0));m.revoke(false);release();await refused;
 const n=await firstPublicCaseModel();await n.io().publish('offer');let resume!:()=>void;n.holdConfig(new Promise<void>(r=>{resume=r;}));const exposed=n.actual.exportFirstNativeLeaderPublicCase(n.maker);const caught=assert.rejects(exposed,error=>error===undefined);n.revoke(undefined);resume();await caught;assert.equal(n.publications.has(n.session),false);
});
test('actual publication failure has no public case and a changed client cannot reach relay transport',async()=>{
 const m=await firstPublicCaseModel();m.failPost(undefined);let caught=false;try{await m.io().publish('offer');}catch(error){caught=true;assert.equal(error,undefined);}assert(caught);assert.equal(m.publications.has(m.session),false);assert(m.frame.wire.every(v=>v===0));
 const n=await firstPublicCaseModel();n.configuration.clientSourceCommit40='c'.repeat(40);await assert.rejects(n.io().publish('offer'));assert.equal(n.counts().posts,0);assert.equal(n.publications.has(n.session),false);
});
