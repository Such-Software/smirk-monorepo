import {h,render} from 'preact';
import {swapApprovalDescription} from '../native-swap-approval-copy';
import { TakerWatchReviewPending } from '../native-watch-consent';
import {LEGACY_NATIVE_CHAIN_PAIR,nativePairCompletionBudgetSeconds,nativeChainPair,nativeOfferAmountsAccepted} from '@smirk/core';
import '../../../../core/src/__tests__/closed-native-source-fixture.mjs';
/** Real disposable wallet and foreground controller guards, no browser storage actor. */
import './_chrome-stub';
import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {build as esbuild,type BuildOptions} from 'esbuild';
// Match the owning browser module alias in nested source-only fixture bundles.
const build=(options:BuildOptions)=>esbuild({...options,plugins:[{name:'fixed-browser-platform',setup(builder){
 const root=resolve(fileURLToPath(new URL('../../../../../',import.meta.url)));
 const aliases:Record<string,string>={'@smirk/core':'packages/core/dist/index.js','@smirk/core/internal/wallet-authority':'packages/core/dist/internal/wallet-authority.js',
  '@smirk/core/internal/captured-storage':'packages/core/dist/state/platform.js','@smirk/core/internal/send-broadcast-checkpoint':'packages/core/dist/payments/send-broadcast-checkpoint.js',
  ...Object.fromEntries(['assets','ui','dapp-api','dapp-browser','messages','nostr'].map(name=>['@smirk/'+name,'packages/'+name+'/src/index.ts'])),
  '@smirk/wasm':'packages/wasm/dist/index.js'};
 builder.onResolve({filter:/^@smirk\//},args=>aliases[args.path]?{path:resolve(root,aliases[args.path]!)}:undefined);
 builder.onResolve({filter:/^@smirk\/internal\/native-ordinary-leader-platform$/},()=>({path:fileURLToPath(new URL('../native-ordinary-leader-platform.ts',import.meta.url))}));
 }},...(options.plugins??[])]});
import ts from 'typescript';
import {spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import {DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE,DISABLED_READY_BACKUP_CONTINUITY_MODULE} from '../../../native-swap-product-disabled-config';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
const {initialize} = await import('@smirk/wasm');
const {generateMnemonicPhrase,api,writeBackendConfig} = await import('@smirk/core');
const {walletKeystore,storage} = await import('../singletons');
const {createInitialActiveOwnedFollower,claimInitialActiveFollowerOwner,createOwnedFollower,inspectNativeFollowerOffer,claimFollowerOwner,claimFollowerStage,observeFollowerStage,claimFollowerSibling,claimHistoricalPrepared,openHistoricalPrepared,openNativeSettlement,openNativeFundedSettlement,inspectPrivateOriginalLtcInput,inspectPrivateRetainedHistory,privateRetainedHistoryPreflightAvailable,observeOwnedHistoricalLeaderFunding,observeOwnedHistoricalLeaderClaim,observeOwnedHistoricalLeaderSweep,probeNativeSettlementRestart,createNativeMaker,createNativeReverseMaker,createNativeReverseRequester,createOwnedJournal,createTradeOwnedJournal,claimTradeStage,observeOwnedJournal,claimOwner,claimMessagingPreparation,claimLeaderPreparation,claimLeaderSibling,ProtocolOwnerRefusal,qualifyOriginalFundingContinuity,createFirstNativeLeaderMaker,createFirstDesktopLeaderMaker,readFirstDesktopLeaderTerms} = await import('../protocol-owner');
const {advanceBackendGeneration} = await import('../backend-generation');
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
test('funded historical entry and read-only observers reject copied or unowned handles without I/O',async()=>{
 for(const read of [observeOwnedHistoricalLeaderFunding,observeOwnedHistoricalLeaderClaim,observeOwnedHistoricalLeaderSweep])assert.throws(()=>read({} as never),check('capability'));
 const abort=new AbortController();abort.abort();await assert.rejects(openNativeFundedSettlement('aa'.repeat(32),['wss://relay.example.invalid'],abort.signal),check('canceled'));
});

test('strict committed-field parser rejects forged authority and unbound destination input',async()=>{
 for(const bad of [{...p(),destination:'PRIVATE_CANARY'},{...p(),amount_from:'100000'},{...p(),approved:true},{...p(),fee_from:'0'}])await assert.rejects(createOwnedJournal(bad),check('arguments'));
 assert.throws(()=>claimOwner({type:'foreground-owner-capability'}),check('capability'));
 await assert.rejects(observeOwnedJournal(undefined),check('arguments'));
});
test('unresolved backend refuses before a prompt or network access',{timeout:5_000},async t=>{
 // Close any unexpected dialog so a regression cannot outlive this test.
 t.after(()=>{const cancel=byTestId(body,'protocol-owner-cancel');if(cancel)click(cancel);});
 const previous=api.getBaseUrl();
 try{
  // An unconfigured default URL is valid. A nondefault client with no saved selection is unresolved.
  api.setBaseUrl('https://unselected.example.invalid/api/v1');
  await storage.remove('smirk_backend_v1');
  await assert.rejects(createOwnedJournal(p()),check('backend'));
  assert.equal(body.childNodes.length,0);
 }finally{api.setBaseUrl(previous);}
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
test('closed retained history check refuses before reading caller inputs or opening the wallet',async()=>{
  const poison=new Proxy({},{get(){throw Error('unexpected inspection input');}});
  assert.equal(privateRetainedHistoryPreflightAvailable(),false);
  await assert.rejects(inspectPrivateRetainedHistory(poison as never,poison as never),check('capability'));
  assert.equal(body.childNodes.length,0);
});
test('closed original LTC input inspection never opens the wallet or requests consent',async()=>{
  const poison=new Proxy({},{get(){throw Error('unexpected inspection input');}});
  await assert.rejects(inspectPrivateOriginalLtcInput(poison as never,poison as never),check('capability'));
  assert.equal(body.childNodes.length,0);
});
test('closed maker refuses before caller arguments, wallet prompts or cancellation listeners are inspected',async()=>{
 let reads=0;const poison=new Proxy({},{get(){reads++;throw Error('PRIVATE_CANARY');}});
 await assert.rejects(createNativeMaker(poison as never,poison as never,poison as never,poison as never),check('capability'));
 for(const relays of [[],['https://relay.example.invalid'],['wss://relay.example.invalid','wss://relay.example.invalid']])
  await assert.rejects(createNativeMaker(p(),relays,'02'+'11'.repeat(32)),check('capability'));
 assert.equal(reads,0);assert.equal(body.childNodes.length,0);
});
test('trade journal uses the original saved backend and actual pending wallet confirmation',async()=>{
 await select();const opening=createTradeOwnedJournal(p());
 const refused=assert.rejects(opening,check('canceled'));const cancel=await prompt();click(cancel);await refused;
 assert.equal(body.childNodes.length,0);
});
test('trade journal confirmation cannot revive the original backend after an A-B-A generation change',async()=>{
 await select();const opening=createTradeOwnedJournal(p());
 const refused=assert.rejects(opening,check('backend'));await prompt();advanceBackendGeneration();
 const confirm=byTestId(body,'protocol-owner-confirm');assert.ok(confirm);click(confirm);await refused;
});
test('blur cancels pending native confirmation without renewing or locking the wallet',async()=>{
 await select();const previous=Object.getOwnPropertyDescriptor(globalThis,'window'),surface=new EventTarget();
 Object.defineProperty(globalThis,'window',{configurable:true,value:surface});
 try{
  const wallet=walletKeystore.getUnlocked(),generation=walletKeystore.captureSessionGeneration();
  const pending=createTradeOwnedJournal(p());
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
  const pending=createTradeOwnedJournal(p());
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
test('closed maker never exposes initial custody for either canceled or live manager signals',async()=>{
 await select();const wallet=walletKeystore.getUnlocked(),generation=walletKeystore.captureSessionGeneration();
 const canceled=new AbortController();canceled.abort();const active=new AbortController();
 for(const signal of [canceled.signal,active.signal])await assert.rejects(createNativeMaker(p(),['wss://relay.example.invalid'],'02'+'11'.repeat(32),signal),check('capability'));
 assert.equal(body.childNodes.length,0);assert.equal(walletKeystore.getUnlocked(),wallet);assert.equal(walletKeystore.captureSessionGeneration(),generation);
});
test('closed maker does not attach a manager cancellation listener or require later detachment',async context=>{
 await select();const controller=new AbortController();let attached=false,detached=false;
 const add=controller.signal.addEventListener.bind(controller.signal),remove=controller.signal.removeEventListener.bind(controller.signal);
 context.mock.method(controller.signal,'addEventListener',(...args:Parameters<AbortSignal['addEventListener']>)=>{attached=true;add(...args);});
 context.mock.method(controller.signal,'removeEventListener',(...args:Parameters<AbortSignal['removeEventListener']>)=>{detached=true;remove(...args);});
 await assert.rejects(createNativeMaker(p(),['wss://relay.example.invalid'],'02'+'11'.repeat(32),controller.signal),check('capability'));
 assert.equal(attached,false);assert.equal(detached,false);assert.equal(controller.signal.aborted,false);assert.equal(body.childNodes.length,0);
});
test('default-closed historical entry refuses before prompts, native loading or network',async()=>{
 await select();const wallet=walletKeystore.getUnlocked(),generation=walletKeystore.captureSessionGeneration();let nativeLoads=0;
 const hook=registerHooks({resolve(name,context,next){if(name==='@smirk/internal/protocol-owner-wasm'){nativeLoads++;throw Error('Unexpected native load');}return next(name,context);}});
 try{
  for(const open of [openNativeSettlement,openNativeFundedSettlement])await assert.rejects(open('11'.repeat(32),['wss://relay.example.invalid'],new AbortController().signal),check('capability'));
  assert.equal(body.childNodes.length,0);assert.equal(nativeLoads,0);assert.equal(outbound,0);
  assert.ok(walletKeystore.getUnlocked()===wallet);assert.equal(walletKeystore.captureSessionGeneration(),generation);
 }finally{hook.deregister();}
});
/** Synthetic UI eligibility only. The real Session/opener run with disabled config and unchanged Core admission. */
test('synthetic UI eligibility preserves actual historical manager cancellation before native acquisition',async()=>{
 const root=resolve(fileURLToPath(new URL('../../../../../',import.meta.url))),source=resolve(root,'packages/extension/src/popup/protocol-owner.tsx');
 const before=await readFile(source),directory=await mkdtemp(join(homedir(),'Build','smirk-historical-cancel-'));
 let presentationSeamUsed=false;
 const entry=`
import assert from 'node:assert/strict';import{readFile}from'node:fs/promises';import{randomBytes}from'node:crypto';import{registerHooks}from'node:module';
import{createFixtureWebLocks}from ${JSON.stringify(resolve(root,'packages/extension/src/popup/__tests__/web-locks.ts'))};
import*as mini from ${JSON.stringify(resolve(root,'packages/ui/src/components/__tests__/mini-dom.ts'))};
const area=()=>{const values=new Map();return{async get(keys){return Object.fromEntries((keys===null?[...values.keys()]:typeof keys==='string'?[keys]:keys??[]).filter(k=>values.has(k)).map(k=>[k,values.get(k)]));},async set(items){for(const[k,v]of Object.entries(items))values.set(k,v);},async remove(keys){for(const k of typeof keys==='string'?[keys]:keys)values.delete(k);}};};
globalThis.chrome={storage:{local:area(),session:area(),onChanged:{addListener(){},removeListener(){}}}};
const locks=createFixtureWebLocks();Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks}});globalThis.window=new EventTarget();
const restore=mini.installMiniDom(),body=mini.miniDocument.createElement('body');globalThis.document={...mini.miniDocument,body,currentScript:null,visibilityState:'visible',hasFocus:()=>true};
let phase='imports',walletOwner,nativeLoads=0,http=0;const hook=registerHooks({resolve(name,context,next){if(name==='@smirk/internal/protocol-owner-wasm'){nativeLoads++;throw Error('Unexpected native product');}return next(name,context);}});
globalThis.fetch=async()=>{http++;throw Error('Unexpected HTTP');};
try{
 phase='core-import';const core=await import('@smirk/core'),wasm=await import('@smirk/wasm');
 phase='singleton-import';const {walletKeystore,storage}=await import(${JSON.stringify(resolve(root,'packages/extension/src/popup/singletons.ts'))});walletOwner=walletKeystore;
 phase='owner-import';const owner=await import(${JSON.stringify(source)}),config=await import('@smirk/internal/native-swap-product-config');
 assert.equal(config.configuration.enabled,false);assert(Object.isFrozen(config.configuration));await assert.rejects(config.loadProduct());
 phase='wallet-runtime';await wasm.initializeWithArtifactDigest(await readFile(process.argv[2]));
 phase='wallet-create';const password=randomBytes(32).toString('hex');const wallet=await walletKeystore.createWallet({mnemonic:core.generateMnemonicPhrase(),password,iterations:1000});
 phase='backend';const cfg={url:'https://historical-cancel.example.invalid/api/v1',apiStyle:'namespaced',chosenAt:Date.now()};core.api.setBaseUrl(cfg.url);core.api.setWalletApiStyle(cfg.apiStyle);await core.writeBackendConfig(storage,cfg);
 phase='initial-rows';const initialRows=[
  await import(${JSON.stringify(resolve(root,'packages/core/dist/internal/native-ordinary-leader-admission.js'))}),
  await import(${JSON.stringify(resolve(root,'packages/core/dist/internal/native-ordinary-follower-admission.js'))}),
  await import(${JSON.stringify(resolve(root,'packages/core/dist/internal/native-ordinary-reverse-admission.js'))}),
 ];
 for(const rows of initialRows)for(const [name,row]of Object.entries(rows))if(name.startsWith('reviewedOrdinary'))assert(row===null);
 phase='confirmation';
 for(const open of [owner.openNativeSettlement,owner.openNativeFundedSettlement]){
  const generation=walletKeystore.captureSessionGeneration(),controller=new AbortController();
  const pending=open('11'.repeat(32),['wss://relay.example.invalid'],controller.signal);
  const refused=assert.rejects(pending,error=>error instanceof owner.ProtocolOwnerRefusal&&error.cause==='canceled');
  let cancel;for(let n=0;n<200&&!cancel;n++){cancel=mini.byTestId(body,'settlement-cancel');if(!cancel)await new Promise(resolve=>setTimeout(resolve,5));}
  assert(cancel);assert.equal(nativeLoads,0);assert.equal(http,0);controller.abort();await refused;
  assert.equal(body.childNodes.length,0);assert(walletKeystore.getUnlocked()===wallet);assert.equal(walletKeystore.captureSessionGeneration(),generation);
 }
 assert.equal(nativeLoads,0);assert.equal(http,0);await walletKeystore.lock();await locks.assertDrained();
 console.log(JSON.stringify({ok:true,scope:'synthetic UI eligibility, actual Session cancellation, no native qualification',nativeLoads,http}));
}catch{console.log(JSON.stringify({ok:false,phase}));process.exitCode=1;}
finally{try{await walletOwner?.lock();await locks.assertDrained();}catch{process.exitCode=3;}hook.deregister();restore();}
`;
 try{
  const bundle=await build({absWorkingDir:root,stdin:{contents:entry,resolveDir:root,loader:'ts'},bundle:true,write:false,format:'esm',platform:'node',jsx:'automatic',jsxImportSource:'preact',metafile:true,
   external:['@smirk/internal/protocol-owner-wasm'],plugins:[{name:'historical-ui-cancel-only',setup(builder){
    builder.onResolve({filter:/^@smirk\/internal\/ready-backup-continuity-qualification$/},()=>({path:'production-disabled-continuity',namespace:'historical-disabled-continuity'}));
    builder.onLoad({filter:/.*/,namespace:'historical-disabled-continuity'},()=>({contents:DISABLED_READY_BACKUP_CONTINUITY_MODULE,loader:'js'}));
    builder.onResolve({filter:/^@smirk\/internal\/native-swap-product-config$/},()=>({path:'production-disabled-config',namespace:'historical-disabled-config'}));
    builder.onLoad({filter:/.*/,namespace:'historical-disabled-config'},()=>({contents:DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE,loader:'js'}));
    // Only the production UI owner's policy dependency gets synthetic presentation eligibility.
    builder.onResolve({filter:/^\.\/native-swap-policy$/},args=>{
     if(args.importer!==source)return;presentationSeamUsed=true;return{path:'synthetic-ui-eligibility',namespace:'historical-ui-only'};
    });
    builder.onLoad({filter:/.*/,namespace:'historical-ui-only'},()=>({contents:"export const readNativeSwapRecoverySourcePolicy=()=>Object.freeze({historicalRecovery:'available'});",loader:'js'}));
   }}]});
  assert(presentationSeamUsed);const inputs=Object.keys(bundle.metafile!.inputs).map(path=>resolve(root,path));assert(inputs.includes(source));
  for(const path of inputs.filter(path=>/[/\\]packages[/\\](core|wasm)[/\\](src|dist)[/\\]/.test(path)))assert(path.startsWith(root+'/')&&!/[/\\](core|wasm)[/\\]src[/\\]/.test(path));
  const output=join(directory,'cancel.mjs');await writeFile(output,bundle.outputFiles[0]!.contents);
  const withoutHostLocks='data:text/javascript,'+encodeURIComponent("Object.defineProperty(globalThis,'navigator',{configurable:true,value:{}});");
  const result=spawnSync(process.execPath,['--import',withoutHostLocks,output,resolve(root,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm')],{encoding:'utf8',timeout:20000,maxBuffer:16384});
  let status:{ok?:boolean;phase?:string;nativeLoads?:number;http?:number}={};try{status=JSON.parse(result.stdout);}catch{/* No raw child output or wallet data. */}
  assert(result.status===0&&status.ok,'Actual historical cancellation refused at '+(status.phase??'startup'));
  assert.equal(status.nativeLoads,0);assert.equal(status.http,0);assert.deepEqual(await readFile(source),before);
 }finally{await rm(directory,{recursive:true,force:true});}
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
 const priorNode=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='capturePriorSettledProofs');assert(priorNode);
 const relayNode=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='settlementRelaySelection');assert(relayNode);
 const priorBody=priorNode.getText(tree);
 const priorFixture=`export function fixturePriorLifetime(session,wait,entered,closeWait=Promise.resolve()){let opened=0,closed=0,retired=0,priorRetirementUnknown=false;const unknownPriorRetirements=new Set(),historicalProofHandles=new WeakMap();
  const fail=cause=>{throw Error(cause);};${relayNode.getText(tree)}
  const setTimeout=(fn,ms)=>globalThis.setTimeout(fn,ms===10000?1:ms),clearTimeout=globalThis.clearTimeout;
  const openNativeSettlementOwned=async(id,relays,signal,funded,check)=>{check();settlementRelaySelection(relays);opened++;let done=false;const handle={async close(){if(!done){done=true;await closeWait;closed++;}}};historicalProofHandles.set(handle,{native:{},host:{},recipient:{}});return handle;};
  const observeHistoricalSettledSources=async()=>{entered();await wait;return {};};const closeNativeSettledSourceProof=()=>{retired++;};
  ${priorBody}
  const scope=session.foregroundEpoch.capture(),binding='11'.repeat(32),check=()=>{scope.assertCurrent();session.assertStage('maker-read-test',binding);};
  return {run:()=>capturePriorSettledProofs(['first','second'],()=>['wss://relay.example.invalid'],check,scope.signal),stats:()=>({opened,closed,retired})};}`;
 const failureFixture=`export function fixtureFileFailure(close,file){let backupFailed=false,retirementFailed=false,verifiedBackup,closed=false,backupMode='single',createdFile,backupFile=file;const original={checkOwner(){}},closeLeaderReadyBackupFile=close;const ${failureBody};return{run:failBackupFile,state:()=>({backupFailed,retirementFailed,backupFile,backupMode})};}`;
 const exportFixture=`export function fixtureArchiveBoundary(invalidate){let busy=false,closed=false,canFund=true,invalid=false,consumed=false,discarded=false;const host={},archive=new Uint8Array([1]),ref={};const own=work=>work();const backupStage=async(action,work)=>{await work({}, {}, '{}', [], ()=>{}, new AbortController().signal);if(invalidate)queueMicrotask(()=>{invalid=true;});return()=>{if(invalid)throw new ProtocolOwnerRefusal('clock');};};const captureLeaderReadyBackupExport=async()=>ref,consumeLeaderReadyBackupArchive=actual=>{if(actual!==ref)throw Error('Wrong private export');consumed=true;return archive;},discardLeaderReadyBackupExport=actual=>{if(actual!==ref)throw Error('Wrong private export');discarded=true;if(!consumed)archive.fill(0);};const run=${exportBody};return{run,state:()=>({busy,consumed,discarded,archiveByte:archive[0]})};}`;


 try{
  // Public metadata from reviewed combined artifact R2, used only in missing-host refusal tests.
  const backupArtifactMetadata={"schema":1,"selector":"browser-funded-leader,browser-owned-follower","bindingsVersion":"0.2.121","buildSourceCommit":"51b989ed105a310e1d5269440f38fd6f0ff05a65","admissionSha256":"ba5c648770e58a00564a49ed0b79ad11d6433f27c1ebfd02d3b7eb3ae0afeb03","sourceManifestSha256":"ed198d6a4da113d0a78c83a2fae1bb8d0c22e4ee652d52aab4c8047003d75262","qualificationSha256":"3e883b860fb86737ce3234e76400382cd6d4af8218bfede79c454a20b98d1005","moduleSha256":"e0dad51405535c884894508ab5f5f683ae25a1eb87f66bbc8c932050610809e1","wasmSha256":"d27f4f835847de473d8e9d3e102e0e5956ff746bb1bbcf2964b42f7cad49ad60","wasmBytes":5548337};
  const entry=`
import assert from 'node:assert/strict';import{readFile}from'node:fs/promises';import{randomBytes}from'node:crypto';
import{createFixtureWebLocks}from ${JSON.stringify(resolve(root,'packages/extension/src/popup/__tests__/web-locks.ts'))};
const area=()=>{const values=new Map();return{async get(keys){return Object.fromEntries((keys===null?[...values.keys()]:typeof keys==='string'?[keys]:keys??[]).filter(k=>values.has(k)).map(k=>[k,values.get(k)]));},async set(items){for(const[k,v]of Object.entries(items))values.set(k,v);},async remove(keys){for(const k of typeof keys==='string'?[keys]:keys)values.delete(k);}};};
globalThis.chrome={storage:{local:area(),session:area(),onChanged:{addListener(){},removeListener(){}}}};
const locks=createFixtureWebLocks();Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks}});
globalThis.document={currentScript:null,visibilityState:'visible',hasFocus:()=>true,addEventListener(){},removeEventListener(){}};globalThis.window=new EventTarget();
let phase='imports',cleanupSession,cleanupWallet,finishFetch;try{
 const core=await import('@smirk/core'),wasm=await import('@smirk/wasm');
 const {walletKeystore,storage}=await import(${JSON.stringify(resolve(root,'packages/extension/src/popup/singletons.ts'))});
 cleanupWallet=walletKeystore;
 const owner=await import(${JSON.stringify(source)});
 phase='wasm';
 await wasm.initializeWithArtifactDigest(await readFile(process.argv[2]));
 assert.equal(wasm.walletWasmArtifactDigest().state,'ready');
 phase='wallet';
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
 phase='prior-session-lifetime';
 {const current=await create();let enteredPrior,releasePrior;const entered=new Promise(resolve=>{enteredPrior=resolve;}),wait=new Promise(resolve=>{releasePrior=resolve;});
  const fixture=owner.fixturePriorLifetime(current.session,wait,enteredPrior),pending=fixture.run();await entered;current.session.dispose();releasePrior();
  await assert.rejects(pending);await current.session.drain();assert.deepEqual(fixture.stats(),{opened:1,closed:1,retired:1});}
 {const current=await create();let enteredPrior,releasePrior,releaseClose;const entered=new Promise(resolve=>{enteredPrior=resolve;}),wait=new Promise(resolve=>{releasePrior=resolve;}),closeWait=new Promise(resolve=>{releaseClose=resolve;});
  const fixture=owner.fixturePriorLifetime(current.session,wait,enteredPrior,closeWait),pending=fixture.run();await entered;current.session.dispose();releasePrior();
  await assert.rejects(pending,AggregateError);assert.deepEqual(fixture.stats(),{opened:1,closed:0,retired:1});releaseClose();await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(fixture.stats().closed,1);await assert.rejects(fixture.run());assert.equal(fixture.stats().opened,1);await current.session.drain();}
 {const current=await create();let enteredPrior,releasePrior,rejectClose;const entered=new Promise(resolve=>{enteredPrior=resolve;}),wait=new Promise(resolve=>{releasePrior=resolve;}),closeWait=new Promise((_,reject)=>{rejectClose=reject;});
  const fixture=owner.fixturePriorLifetime(current.session,wait,enteredPrior,closeWait),pending=fixture.run();await entered;current.session.dispose();releasePrior();rejectClose(Error('synthetic close refusal'));
  await assert.rejects(pending,AggregateError);assert.deepEqual(fixture.stats(),{opened:1,closed:0,retired:1});await assert.rejects(fixture.run());assert.equal(fixture.stats().opened,1);await current.session.drain();}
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
 const originalFunded=new owner.ProtocolOwnerRefusal('storage');let first='stage-timer-fired',fundedCaught;
 try{await owner.fixtureRetainFundedFailure(originalFunded,()=>first,async()=>{first='controller-aborted';},value=>value);}catch(error){fundedCaught=error;}
 assert.equal(fundedCaught,originalFunded);assert.equal(owner.ProtocolOwnerRefusal.fundedPreparationDiagnostic(fundedCaught),'stage-timer-fired');
 const nativeError=new owner.ProtocolOwnerRefusal('peer');let observed='unknown',unchanged;
 try{await owner.fixtureRetainFundedFailure(nativeError,()=>observed,async()=>{observed='stage-timer-fired';},value=>value);}catch(error){unchanged=error;}
 assert.equal(unchanged,nativeError);assert.equal(owner.ProtocolOwnerRefusal.fundedPreparationDiagnostic(unchanged),'unknown');

 let cleanupCaught;const cleanupError=Error('cleanup');try{await owner.fixtureRetainFundedFailure(originalFunded,()=> 'unknown',async()=>{throw cleanupError;},value=>value);}catch(error){cleanupCaught=error;}
 assert.equal(cleanupCaught,cleanupError);assert.equal(owner.ProtocolOwnerRefusal.fundedPreparationDiagnostic(cleanupError),undefined);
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
 const rollbackMono=baseMono()-1;materialSession=await local();materialSession.consumeStage('materialize-leader',binding);Object.defineProperty(performance,'now',{configurable:true,value:()=>rollbackMono});await new Promise(resolve=>setTimeout(resolve,5));assert.throws(()=>materialSession.requireStage(),e=>e.cause==='clock');await closeLocal(materialSession);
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
 phase='file-gesture-retry';
 for(const cleanupFails of [false,true]){
  const file={},lifecycle=owner.fixtureFileFailure(async actual=>{assert.equal(actual,file);if(cleanupFails)throw Error('cleanup');},file);
  await assert.rejects(lifecycle.run(Error('Wrong file'),undefined,true));
  const after=lifecycle.state();assert.equal(after.backupFailed,cleanupFails);
  assert.equal(after.retirementFailed,cleanupFails);
  assert.equal(after.backupFile,cleanupFails?file:undefined);
  assert.equal(after.backupMode,cleanupFails?'single':undefined);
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
 for(const historical of [true,false,'funded']){
  current=await create();current.session.endStage();const readCalls=calls;let freed=0,watchCalls=0;
  const future=String(Math.floor(Date.now()/1000)+600);
  const metadata=JSON.stringify({schema:1,tag:'leader-settlement',session32:'11'.repeat(32),graphDigest32:'22'.repeat(32),preparationDigest32:'23'.repeat(32),capsuleDigest32:'33'.repeat(32),checkpointDigest32:'34'.repeat(32),checkpointRevision:'1',unsignedLockTxid:'44'.repeat(32),fundingReady:false,fundingObserved:false,watchAcknowledged:false,messageExpiresAt:{msg4:future,msg5:future},fundingValidUntil:future,wowWatchAddress:'W'.repeat(97),wowRestoreOrigin:'100',effects:['msg4','msg5','refund','refund-spend'].map((kind,n)=>({kind,digest32:(n+10).toString(16).padStart(2,'0').repeat(32),attempts:0,state:'prepared'}))});
  const native={metadata(){return metadata;},registerWowWatch(){watchCalls++;throw Error('Watch must not be started by export');},async close(){},free(){freed++;}};
  // No host or native authority is fabricated; both refusals precede collection/artifact lookup.
  const handle=owner.fixtureOwned(native,undefined,current.session,!historical,undefined,historical==='funded'?{}:undefined);
  assert.equal(handle.readyBackupFileView().phase,historical?'unavailable':'not-prepared');
  for(const operation of [()=>handle.saveReadyBackupFile(),()=>handle.reopenReadyBackupFile(),()=>handle.verifyReadyBackupFile()])await assert.rejects(operation(),e=>e.cause==='capability');
  await assert.rejects(handle.exportReadyBackup(),e=>e.cause===(historical?'capability':'storage'));
  if(historical)await assert.rejects(handle.prepareReadyBackupFile(),e=>e.cause==='capability');
  if(historical==='funded'){await assert.rejects(handle.fundLock(),e=>e.cause==='capability');await assert.rejects(handle.retryFundingIntent(),e=>e.cause==='capability');}
  assert.equal(watchCalls,0);assert.equal(calls,readCalls);assert.equal(document.body?.childNodes?.length??0,0);
  await assert.rejects(handle.close(),e=>e.cause==='retirement');assert.equal(freed,1);
 }
 phase='owned-retirement';
 for(const fault of ['none','dispose','native','free']){
  current=await create();const original=current.session,dispose=original.dispose,readPresence=storage.readPresence.bind(storage);
  let enteredCapture,releaseCapture;const captureBegan=new Promise(resolve=>{enteredCapture=resolve;}),captureGate=new Promise(resolve=>{releaseCapture=resolve;});
  storage.readPresence=async key=>{if(key===core.BACKEND_CONFIG_KEY){enteredCapture();await captureGate;}return readPresence(key);};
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
  assert.equal(frees,1);assert.equal(earlyFree,false);assert.equal(previewCalls,0);assert.equal(watchCalls,0);assert.equal(calls,readCalls);storage.readPresence=readPresence;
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
  assert.ok(capturedCap*1000<=original);assert.notEqual(current.session.firstFailure(),'unknown','Captured expiry must retain its refusal reason');
 }finally{clearTimeout(expiryTimer);expirySignal.removeEventListener('abort',onExpiry);release?.();finishFetch=undefined;current.session.dispose();await current.session.drain();}
 await walletKeystore.lock();await locks.assertDrained();console.log(JSON.stringify({ok:true,scope:'actual private read/Session functions, synthetic wallet and inert HTTP; no native protocol authority'}));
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
    assert.equal(args.path,source);const fixtureSource=(await readFile(args.path,'utf8')).replace('const prior=await readLeaderPriorBackupCases(host);',"const prior=host===undefined?[]:await readLeaderPriorBackupCases(host);");return{contents:fixtureSource+'\nexport {capture as fixtureCapture,configureMakerPolicy as fixtureConfigure,readMakerWowTip as fixtureTip,readMakerWowQuote as fixtureQuote,retireSettlementPreparation as fixtureRetire,ownedSettlement as fixtureOwned,retainContinuationFailure as fixtureRetainFailure,retainFundedPreparationFailure as fixtureRetainFundedFailure,continuationFailures as fixtureFailureRecords,materializeLeaderResult as fixtureMaterializeResult,backupActions as fixtureBackupActions,assertOriginalBackupAction as fixtureAssertBackup,fundingActions as fixtureFundingActions,assertOriginalFundingAction as fixtureAssertFunding};\n'+failureFixture+exportFixture+priorFixture,loader:'tsx',resolveDir:dirname(args.path)};
   });}}]});
  const inputs=Object.keys(bundle.metafile!.inputs).map(path=>resolve(root,path));assert(inputs.includes(source));
  for(const path of inputs.filter(path=>/[/\\]packages[/\\](core|wasm)[/\\](src|dist)[/\\]/.test(path)))assert(path.startsWith(root+'/')&&!/[/\\](core|wasm)[/\\]src[/\\]/.test(path));
  const path=join(directory,'read.mjs');await writeFile(path,bundle.outputFiles[0]!.contents);
  // Child processes do not inherit the parent's --import shims. Start without host Web Locks.
  const withoutHostLocks='data:text/javascript,'+encodeURIComponent("Object.defineProperty(globalThis,'navigator',{configurable:true,value:{}});");
  const result=spawnSync(process.execPath,['--import',withoutHostLocks,path,resolve(root,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm')],{encoding:'utf8',timeout:20000,maxBuffer:65536});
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
 return{async funding(){return new Function('original','assertMakerInitialFundingAdmission','const firstMakerCases=new WeakMap(),ordinarySettlementOwners=new WeakMap(),reverseLeaderOwners={settlements:new WeakMap()},handle={};'+(await compile('fundLock')).code+';return operation;');},async verification(){return new Function('backupStage','verifyLeaderReadyBackupFile','failBackupFile','fail','host','createdFile','withPriorProofs','verifyLeaderCreatedArchiveFile','let busy=false,closed=false,canFund=true,backupFile={},verifiedBackup,backupMode="single";'+(await compile('verifyReadyBackupFile')).code+';return {run:operation,read:()=>verifiedBackup,busy:()=>busy};');}};
}
test('funding continuity fixed initial maker path refuses before source prompts or signing',async()=>{
 const helper=await privateFundingControllerMethods(),factory=await helper.funding();const {assertMakerInitialFundingAdmission,NativeMakerSettlementPolicyRefusal}=await import('../native-maker-settlement-policy');
 const work=factory({makerPolicy:{}},assertMakerInitialFundingAdmission);await assert.rejects(work(),(error:unknown)=>error instanceof NativeMakerSettlementPolicyRefusal&&error.cause==='funding');
});
test('preservation verification leaves the funding handle unset',async()=>{
 const methods=await privateFundingControllerMethods(),create=await methods.verification();
 const file={},host={},codec={},proofs=Object.freeze([{},{}]);let reads=0;
 const operation=create(async(_action:unknown,run:Function)=>{await run(codec,{},'source',['first','second'],()=>{},new AbortController().signal);return ()=>{};},
   ()=>assert.fail('ordinary verification'),(e:unknown)=>{throw e;},()=>assert.fail('unexpected refusal'),host,file,
   async(_ids:unknown,_check:unknown,_signal:unknown,run:Function)=>run({transfer:()=>proofs}),
   async(h:object,owned:object,reader:object,_source:unknown,_text:string,p:unknown)=>{assert.equal(h,host);assert.equal(owned,file);
     assert.equal(reader,codec);assert.equal(p,proofs);reads++;return {financialAuthority:false};});
 await operation.run();assert.equal(reads,1);assert.equal(operation.read(),undefined);assert.equal(operation.busy(),false);
});
test('funding continuity controller retains only the returned data reference after its final await check',async()=>{
 const factory=await(await privateFundingControllerMethods()).verification(),reference={type:'inert-verified-data'};
 for(const invalidate of [false,true]){let caught=false;const value=factory(async(_action:string,work:(...args:unknown[])=>Promise<void>)=>{await work({},{} ,'',[],()=>{},new AbortController().signal);return()=>{if(invalidate)throw false;};},async()=>reference,async(error:unknown)=>{throw error;},()=>{throw Error('Inert capability refusal');},{});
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
async function initialFundingPrefixModel(fault?:string,primary?:unknown,cleanup?:unknown,multi=false){
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let initializer:ts.Expression|undefined;
 const visit=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='withInitialFunding')initializer=node.initializer;ts.forEachChild(node,visit);};visit(tree);assert(initializer);
 const code=ts.transpile('const prefix='+initializer.getText(tree)+';',{target:ts.ScriptTarget.ES2022}),events:string[]=[],file={},verified={},host={},denial={},projection=boundaryProjection(),fundingActions=new WeakMap<object,unknown>();let operationReads=0,sourceLive=true;
 const metadata={watchAcknowledged:true,fundingValidUntil:'1000',messageExpiresAt:{msg4:'1000',msg5:'1000'},capsuleDigest32:'12'.repeat(32),wowWatchAddress:'inert'},lease={mode:'ledger',assertCurrent(){events.push('lease-current');},reserveProtocolFunding(){events.push('reserve');if(fault==='unexpected-operation')return new Proxy({},{get(){operationReads++;throw Error('PRIVATE_CANARY');}});throw denial;}};
 const original={pair:LEGACY_NATIVE_CHAIN_PAIR,wallet:{},settlementRelays:Object.freeze(['wss://relay.example.invalid/']),mode:multi?'multi':'single',foregroundEpoch:{capture:()=>({signal:new AbortController().signal,assertCurrent(){if(fault==='epoch')throw primary;}})},checkOwner:()=>100,beginStage:()=>events.push('begin'),consumeStage:()=>events.push('consume'),assertStage:()=>events.push('stage'),acquireLedger:async()=>{events.push('acquire');return lease;},releaseLedger:async()=>{events.push('release');if(fault==='cleanup')throw cleanup;},endStage:()=>events.push('end')};
 const dependencies={original,host,fundingActions,readLeaderPriorBackupCases:async()=>multi?['prior']:[],canonicalJson:JSON.stringify,capturePriorSettledProofs:async(_ids:unknown,relaySource:()=>readonly string[])=>{assert.deepEqual(relaySource(),original.settlementRelays);events.push('observe');if(fault==='prior')throw primary;return {transfer(){events.push('transfer');return [{}];},async close(){events.push('actor-close');}};},ensureSessionSecrets:async(value:unknown)=>{assert.equal(value,original.wallet);events.push('signing-keys');if(fault==='signing-keys')throw primary;if(fault==='source-after-signing-keys')sourceLive=false;},leaderReadyBackupFileView:()=>({phase:'verified'}),settlementBackupArtifact:async()=>({assertCurrent(){if(!sourceLive)throw primary;}}),current:()=>metadata,previewLeaderFunding:()=>({amountAtoms:'1',feeAtoms:'1',changeAtoms:'1',lockTxid:'34'.repeat(32)}),foreground:()=>{},uint:BigInt,settlementConfirmation:async()=>{events.push('confirm');if(fault==='confirmation')throw primary;},amount:()=>'',api:{getBaseUrl:()=>''},authorizeSwapSettlement:async()=>{events.push('password');if(fault==='source-after-password')sourceLive=false;},readyBackupMetadata:()=>metadata,native:{metadata:()=>'',assertFundingWindow:()=>events.push('window'),takeFundingBinding:()=>{events.push('take');return{};}},assertBackupMetadataUnchanged:()=>{},refreshForFunding:async(_session:unknown,_capsule:unknown,action:{continuity:object;takePriorProofs?:()=>unknown})=>{if(multi)action.takePriorProofs?.();events.push('watch');action.continuity={};},bindLeaderFundingLease:async()=>{events.push('bind');},projectInitialFundingReleaseRefusal:(error:unknown)=>error===denial?projection:undefined,abandonLeaderFundingContinuity:()=>events.push('abandon'),fail:(cause:string)=>{throw new ProtocolOwnerRefusal(cause as never);},refusal:(error:unknown)=>error};
 const actual=new Function(...Object.keys(dependencies),'let busy=false,closed=false,backupFailed=false,canFund=true,backupFile=arguments[0].file,verifiedBackup=arguments[0].verified,backupMode=arguments[0].mode,retirementFailed=false;'+code+';return {run:prefix,state:()=>({busy,retirementFailed})};');
 Object.assign(original,{file,verified});const model=actual(...Object.values(dependencies));
 return{events,projection,denial,model,fundingActions,original,reads:()=>operationReads};
}
test('actual shared prefix reaches reserve only after Watch lease and final window then retires before publishing the denial',async()=>{
 const value=await initialFundingPrefixModel();const result=await value.model.run(true,async()=>{assert.fail('no operation from final denial');},(projection:unknown)=>{value.events.push('publish');return projection;});assert.equal(result,value.projection);
 const position=(name:string)=>{const i=value.events.indexOf(name);assert(i>=0);return i;};
 for(const [before,after]of [['confirm','password'],['password','signing-keys'],['signing-keys','watch'],['watch','acquire'],['acquire','bind'],['bind','window'],['window','take'],['take','reserve'],['reserve','abandon'],['abandon','release'],['release','end'],['end','publish']] as const)assert(position(before)<position(after));
 assert.equal(value.fundingActions.has(value.original),false);assert.deepEqual(value.model.state(),{busy:false,retirementFailed:false});
});
test('multicase funding observes after consent and retires actors after the lease check',async()=>{
 const value=await initialFundingPrefixModel(undefined,undefined,undefined,true);await value.model.run(true,async()=>assert.fail('closed release'),()=>{});
 const at=(name:string)=>{const i=value.events.indexOf(name);assert(i>=0,name);return i;};
 for(const [a,b] of [['password','observe'],['observe','transfer'],['transfer','watch'],['watch','acquire'],['bind','abandon'],['abandon','actor-close'],['actor-close','release']] as const)assert(at(a)<at(b));
 const stopped=await initialFundingPrefixModel('prior',new Error('revoked'),undefined,true);await assert.rejects(stopped.model.run(true,async()=>assert.fail('no operation'),()=>{}));
 assert(!stopped.events.includes('watch'));assert(!stopped.events.includes('reserve'));
});
test('qualification refuses an unexpected operation without inspecting or invoking it',async()=>{
 const value=await initialFundingPrefixModel('unexpected-operation');await assert.rejects(value.model.run(true,async()=>{throw new ProtocolOwnerRefusal('capability');},()=>assert.fail('no denial marker')),check('capability'));assert.equal(value.reads(),0);assert(value.events.includes('release'));assert(value.events.includes('end'));
});
test('shared prefix preserves first falsy refusal and independently joins cleanup on source or context loss',async()=>{
 for(const primary of [undefined,false,null])for(const fault of ['confirmation','source-after-password','epoch','signing-keys','source-after-signing-keys']){
  const value=await initialFundingPrefixModel(fault,primary);let caught=false;try{await value.model.run(true,async()=>assert.fail('no operation'),()=>assert.fail('no denial'));}catch(error){caught=true;assert.equal(error,primary);}assert(caught);assert.equal(value.events.includes('reserve'),false);assert(value.events.includes('release'));assert(value.events.includes('end'));assert.equal(value.model.state().busy,false);
 }
 const value=await initialFundingPrefixModel('cleanup',false,undefined);await assert.rejects(value.model.run(true,async()=>assert.fail('no operation'),()=>assert.fail('no publication before cleanup')),(error:unknown)=>error instanceof AggregateError&&error.errors[0]===value.denial&&error.errors[1]===undefined);assert.equal(value.model.state().retirementFailed,true);assert(value.events.includes('end'));
});

test('synthetic factories refuse closed source before observing wallet or creating a native owner',async()=>{
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 for(const name of ['createSyntheticLeaderQualificationMaker','createSyntheticFollowerFundingQualificationMaker','createSyntheticSettlementQualificationJournal']){
 const declaration=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(declaration);
 const code=ts.transpileModule(declaration.getText(source).replace('export ',''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const primary=Object.freeze({});let touched=0;
 const actual=new Function('currentNativeLeaderFundingQualification','walletKeystore',code+';return '+name+';')(()=>{throw primary;},{getUnlocked(){touched++;throw Error('Unexpected wallet observation');}});
 await assert.rejects(actual({}, {}, [], '',new AbortController().signal),error=>error===primary);assert.equal(touched,0);
 }
});

test('fixed real-maker default refuses before foreground password storage or native construction',async()=>{
 const before=body.childNodes.length;assert.equal(readFirstDesktopLeaderTerms(),null);await assert.rejects(createFirstDesktopLeaderMaker(new AbortController().signal));await assert.rejects(createFirstNativeLeaderMaker(new AbortController().signal));assert.equal(body.childNodes.length,before);assert.equal(outbound,0);
});
/** Private dialog lifetime model. No source, persistent MV3 surface or enrollment is minted. */
async function firstPasswordLifetimeModel(kind:'browser'|'desktop'='browser',retirement:Promise<void>=Promise.resolve()){
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='confirmFirstMakerPassword');assert(node);
 const transformed=ts.transform(node,[context=>root=>{const visit=(n:ts.Node):ts.VisitResult<ts.Node>=>{if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword){assert.equal(n.arguments[0]?.getText(source),"'./operation-password-dialog'");return ts.factory.createCallExpression(ts.factory.createIdentifier('loadDialog'),undefined,[]);}return ts.visitEachChild(n,visit,context);};return ts.visitNode(root,visit) as ts.FunctionDeclaration;}]);
 const code=ts.transpileModule(ts.createPrinter().printNode(ts.EmitHint.Unspecified,transformed.transformed[0]!,source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;transformed.dispose();
 let finish!:(ref:object)=>void,verify!:(password:string)=>Promise<void>,cancel!:(error:unknown)=>void,ready!:()=>void,revoked=0,active=true,dialogCalls=0;const entered=new Promise<void>(r=>{ready=r;}),held=new Promise<object>(r=>{finish=r;}),pending=new Set<Promise<unknown>>(),captures:string[]=[],policy={surface:kind==='desktop'?'native-desktop-macos':'persistent-browser-mv3'},wallet={},controller=new AbortController();
 const session={wallet,controller,foregroundEpoch:{capture:()=>({signal:controller.signal,assertCurrent(){if(!active)throw false;}})},checkOwner(){if(!active)throw false;},trackTerminal(p:Promise<unknown>){pending.add(p);}};
 const values={loadDialog:async()=>({promptOperationPassword:(_message:string,callback:typeof verify)=>{dialogCalls++;verify=callback;ready();return new Promise<void>((_yes,no)=>{cancel=no;});}}),walletKeystore:{captureFirstNativeLeaderEnrollment:()=>{captures.push('browser');return held;},captureFirstDesktopLeaderEnrollment:()=>{captures.push('desktop');return held;}},WalletKeystore:{async closeFirstNativeLeaderEnrollment(){revoked++;await retirement;},assertFirstNativeLeaderEnrollment:()=>policy},ProtocolOwnerRefusal,fail:(cause:string)=>{throw new ProtocolOwnerRefusal(cause as never);}};
 const run=new Function(...Object.keys(values),code+';return confirmFirstMakerPassword;')(...Object.values(values));
 return{run:()=>run(session,policy),entered,start:()=>verify('inert-password'),cancel(error:unknown){active=false;cancel(error);},finish,revoked:()=>revoked,pending,captures,dialogs:()=>dialogCalls};
}
test('actual password continuation owns late verification and revokes it before exposing a canceled dialog',async()=>{
 for(const primary of [undefined,false,null]){const f=await firstPasswordLifetimeModel(),work=f.run();void work.catch(()=>{});await f.entered;const verify=f.start();void verify.catch(()=>{});assert.equal(f.pending.size,1);f.cancel(primary);let done=false;void work.finally(()=>{done=true;}).catch(()=>{});await Promise.resolve();assert.equal(done,false);f.finish({});await assert.rejects(work,error=>error===primary);await assert.rejects(verify);assert(f.revoked()>0);assert.equal(f.dialogs(),1);}
});

test('actual journal failure retirement keeps falsy primary and attempts all cleanup before held drain',async()=>{
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='retireJournalInitialization');assert(node);
 const code=ts.transpileModule(node.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 for(const primary of [undefined,false,null])for(const hasLife of [false,true]){
  const events:string[]=[];let release!:()=>void;const held=new Promise<void>(r=>{release=r;}),session={controller:new AbortController(),dispose(){events.push('dispose');throw false;},async drain(){events.push('drain');await held;}},life={async close(){events.push('life');await held;}};
  const run=new Function('firstMakerCases','WalletKeystore',code+';return retireJournalInitialization;')(new WeakMap([[session,{enrollment:{}}]]),{async closeFirstNativeLeaderEnrollment(){events.push('revoke');}});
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
 const values={async checkFirstMakerCase(){check();},encoder:new TextEncoder(),firstMakerCases:cases,firstMakerSessions:sessions,firstMakerPublications:publications,ordinaryMakerOwners:new WeakMap(),ordinaryMakerPublications:new WeakMap(),assertFirstMakerCase(s:unknown){check();if(cases.get(s as object)!==saved)fail();return saved;},assertFirstNativeLeaderOriginal(h:unknown,e:unknown,w:unknown){hostChecks++;check();if(h!==parent||e!==enrollment||w!==wallet)fail();},loadConfiguration:async()=>{if(configGate)await configGate;return{configuration};},inspectNativeFollowerOffer:async()=>{decodes++;if(decoderGate)await decoderGate;return Object.freeze({...offer,proposal:Object.freeze({...offer.proposal})});},fail,sha256,bytesToHex,canonicalJson:JSON.stringify,NativeMakerRelay:Relay,ProtocolOwnerRefusal:Error,assertMakerAccept:fail,confirmTradeStage:async()=>{},authorizeSwapSettlement:async()=>{},clock:()=>Date.now()};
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

/** Actual source bodies under synthetic sessions/native dependencies, no browser or original-wallet qualification. */
async function followerBridgeFixture(confirmTradeStage = async () => {}, authorizeOperation = async () => {}) {
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const functions=['plain','uint','u64','h32','followerHex','followerWire','followerParts','followerJson','followerDeadline','followerExpose','checkFollowerStage','claimFollowerConstruction','claimFollowerOwner','claimInitialActiveFollowerOwner','claimFollowerStage','observeFollowerStage','claimFollowerSibling','followerBinding','followerPartsDigest','initialActiveFollowerCutoff','throwFollowerFailure','followerRead','followerRefusal','followerFrame','followerCandidate','followerLockSpend','followerLtcRequest','followerLtcSnapshot','createFollower','configureFollowerRecovery','followerOwnedHandle'];
 const nodes=source.statements.filter(n=>ts.isFunctionDeclaration(n)&&functions.includes(n.name?.text??''));for(const name of functions)assert(nodes.some(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name));
 const factory=nodes.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='followerOwnedHandle')!;let run:ts.FunctionDeclaration|undefined,handle:ts.VariableDeclaration|undefined;const recoveryFunctions:ts.FunctionDeclaration[]=[];
 const visit=(n:ts.Node)=>{if(ts.isFunctionDeclaration(n)&&n.name?.text==='run')run=n;if(ts.isFunctionDeclaration(n)&&['configureRecovery','recoveryAction','economicAction','withFollowerWowAdmission','prepareWowDeposit','broadcastWowDeposit','reconcileWowDeposit'].includes(n.name?.text??''))recoveryFunctions.push(n);if(ts.isVariableDeclaration(n)&&n.name.getText(source)==='handle')handle=n;ts.forEachChild(n,visit);};visit(factory);assert(run&&handle?.initializer);
 const refusal=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeFollowerRefusal');assert(refusal);
 let causes:ts.VariableDeclaration|undefined;for(const n of source.statements)if(ts.isVariableStatement(n))for(const d of n.declarationList.declarations)if(d.name.getText(source)==='followerNativeCauses')causes=d;assert(causes);
 const fixture=`const encoder=new TextEncoder(),MAX_U64=(1n<<64n)-1n,FOLLOWER_COMPLETION_SECONDS=11400;const d=t=>encoder.encode(t+'\0');
const followerOwners=new WeakMap(),followerParents=new WeakMap(),followerStages=new WeakMap(),followerScopes=new WeakMap(),followerFailures=new WeakMap(),recoveryClaims=new WeakMap(),issued=new Set();
const followerActions=new Set(['prepare-connect','prepare-bid','materialize-bid','prepare-msg3','retain-msg4','retain-ltc-evidence']);const ${causes.getText(source)};
${refusal.getText(source)}
${nodes.map(n=>n.getText(source).replace(/^export /,'')).join('\n')}
function handles(current,native,managed){const p={},wallet={};const configureRecovery=maximum=>configureFollowerRecovery(current,p,wallet,()=>managed.close(),maximum,native);const s=current.session,observe=()=>({prepareConnectBinding32:'66'.repeat(32),materializeBidBinding32:'77'.repeat(32)});
const ack=value=>followerCandidate(native.inspectAck(value),'ack',s),candidate=parts=>followerCandidate(native.inspectAcceptCandidate(parts[0],parts.slice(1)),'accept',s);
${run.getText(source)}
${recoveryFunctions.map(n=>n.getText(source)).join('\n')}
return ${handle.initializer.getText(source)};}
return {handles,cutoff:initialActiveFollowerCutoff,binding:followerBinding,claim:claimFollowerOwner,claimActive:claimInitialActiveFollowerOwner,
claimStage:claimFollowerStage,create:createFollower,owner:state=>{const cap={};followerOwners.set(cap,state);return cap;},failure:error=>followerFailures.get(error)};`;
 const code=ts.transpileModule(fixture,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const hashes=await import('@noble/hashes/sha256'),utils=await import('@noble/hashes/utils'),kdf=await import('@noble/hashes/hkdf');
 let artifactReads=0;const captures:unknown[]=[],wallet={seed:new Uint8Array(64).fill(7),fingerprint:utils.bytesToHex(hashes.sha256(hashes.sha256(new Uint8Array(64).fill(7))))};
 const deps={LEGACY_NATIVE_CHAIN_PAIR,nativePairCompletionBudgetSeconds,nativeChainPair,ProtocolOwnerRefusal,NativeSwapForegroundRefusal:class extends Error{},fail:(cause:string):never=>{throw new ProtocolOwnerRefusal(cause as never);},sha256:hashes.sha256,hkdf:kdf.hkdf,...utils,
 crypto:{getRandomValues(value:Uint8Array){value.fill(11);return value;}},createProtocolBridgeHost(...args:unknown[]){captures.push(args);return Object.freeze({});},
 walletKeystore:{getUnlocked:()=>wallet,assertUnlockedWallet(value:unknown){assert.equal(value,wallet);}},clock:()=>900000,artifact:async()=>{artifactReads++;throw Error('Synthetic artifact boundary');},
 confirmTradeStage,authorizeOperation,foreground:()=>{}};
 const api=new Function('deps',`const{${Object.keys(deps).join(',')}}=deps;${code}`)(deps);
 return {api,wallet,captures,artifactReads:()=>artifactReads,utils,hashes};
}
test('ordinary reverse maker is closed before input getters, wallet prompts or network',async()=>{
 let reads=0;const poison=new Proxy({},{get(){reads++;throw Error('PRIVATE_CANARY');}});
 await assert.rejects(createNativeReverseMaker(poison,poison as never,poison as never),check('capability'));
 assert.equal(reads,0);assert.equal(body.childNodes.length,0);assert.equal(outbound,0);
});
test('ordinary reverse requester is closed before input getters, wallet prompts or network',async()=>{
 let reads=0;const poison=new Proxy({},{get(){reads++;throw Error('PRIVATE_CANARY');}});
 await assert.rejects(createNativeReverseRequester(poison as never,poison as never),check('capability'));
 assert.equal(reads,0);assert.equal(body.childNodes.length,0);assert.equal(outbound,0);
});
/** Actual private lifecycle bodies; inert native actors supply no protocol or financial authority. */
test('reverse continuation reentrant close joins native retirement before free and preserves failure',async()=>{
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8');
 const ast=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=['manage','reverseLeaderContinuation'];
 const declarations=names.map(name=>{const node=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(node);return node.getText(ast);});
 const js=ts.transpileModule(declarations.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 for(const failure of [false,true]){
  let release!:()=>void,closed=0,freed=0,revoked=false,policy=false,registered=false,child:any,reentered:Promise<void>|undefined;
  const terminal=new Promise<void>(resolve=>{release=resolve;});const controller=new AbortController();
  const native={async close(){closed++;await terminal;if(failure)throw Error('Controlled native retirement failure');},free(){assert.equal(closed,1);freed++;}};
  const session={controller,dispose(){if(!revoked){revoked=true;controller.abort();reentered=child.close();}},async drain(){},checkOwner(){if(revoked)throw Error('Revoked');}};
  const deps={ProtocolOwnerRefusal,firstMakerCases:new WeakMap(),WalletKeystore:{},configureMakerPolicy(){policy=true;},
   reversePublication:()=>({clear(){},authorize(){},assertIdle(){}}),reverseLeaderOwners:{registerContinuation(){assert(policy);registered=true;}},
   fail:(cause:string):never=>{throw new ProtocolOwnerRefusal(cause as never);}};
  const create=new Function('deps',`const{${Object.keys(deps).join(',')}}=deps;${js};return (...args)=>reverseLeaderContinuation(...args,manage(args[0],args[1]));`)(deps);
  child=create(native,session,{}, {}, {}, [],{check(){}},()=>{},async()=>{});assert(registered);
  const closing=child.close();assert.equal(reentered,closing);assert.equal(child.close(),closing);assert.equal(closed,1);assert.equal(freed,0);
  let finished=false;void closing.then(()=>{finished=true;},()=>{finished=true;});await Promise.resolve();assert.equal(finished,false);release();
  if(failure)await assert.rejects(closing,error=>error instanceof AggregateError&&error.errors.some(value=>value instanceof ProtocolOwnerRefusal&&value.cause==='retirement'));
  else await closing;assert.equal(freed,1);assert.equal(child.close(),closing);
 }
});
test('reverse factory parent retains a late raw child or failed constructed wrapper through retirement',async()=>{
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const manageNode=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='manage');assert(manageNode);
 for(const factory of ['createNativeReverseMaker','createNativeReverseRequester'])for(const failedClose of [false,true])for(const beforeCopy of [false,true]){
  const owner=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===factory);assert(owner&&ts.isFunctionDeclaration(owner)&&owner.body);
  const declarations=owner.body.statements.filter(ts.isVariableStatement).flatMap(node=>[...node.declarationList.declarations]);
  const closeNode=declarations.find(node=>node.name.getText(ast)==='close');assert(closeNode?.initializer);
  const wrapper=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===(factory==='createNativeReverseMaker'?'followerOwnedHandle':'reverseLeaderContinuation'));assert(wrapper);
  const js=ts.transpileModule(manageNode.getText(ast)+'\n'+wrapper.getText(ast)+'\nconst close='+closeNode.initializer.getText(ast)+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  const constructionFailure=Error('Controlled wrapper construction failure');
  let release!:()=>void,calls=0,frees=0,coreCloses=0,retired=false;const terminal=new Promise<void>(yes=>{release=yes;}),controller=new AbortController();
  const nativeChild={observe(){throw constructionFailure;},async close(){calls++;await terminal;retired=true;if(failedClose)throw Error('Controlled child retirement failure');},free(){assert(retired);frees++;}};
  const s={controller,dispose(){controller.abort();},async drain(){}};
  const deps={ProtocolOwnerRefusal,firstMakerCases:new WeakMap(),WalletKeystore:{},s,nativeChild,constructionFailure,configureMakerPolicy(){throw constructionFailure;},followerRead:(run:()=>unknown)=>run(),followerMetadata:(value:unknown)=>value,retireReverseOwnerCapability:async()=>{coreCloses++;}};
  const construct=factory==='createNativeReverseMaker'?'followerOwnedHandle(nativeChild,{session:s},childManaged,{},{})':'reverseLeaderContinuation(nativeChild,s,{},{},{},[],{},()=>{},async()=>{},childManaged)';
  const create=new Function('deps',`const{${Object.keys(deps).join(',')}}=deps;let closing,child,managed,native,root,cancelSignal;const cap={},abort=()=>{};const childNative=nativeChild;${js};const childManaged=${beforeCopy?'undefined':'manage(nativeChild,s)'};let refused=false;try{${beforeCopy?'throw constructionFailure':construct};}catch(error){if(error!==constructionFailure)throw error;refused=true;}if(!refused)throw Error('Construction unexpectedly succeeded');return close;`);
  const close=create(deps);const pending=close();assert.equal(close(),pending);assert.equal(calls,1);assert.equal(frees,0);release();
  if(failedClose)await assert.rejects(pending,check('retirement'));else await pending;
  assert.equal(calls,1);assert.equal(frees,1);assert.equal(coreCloses,1);
 }
});
test('reverse publication requires exact issued frames and a live bounded approval lease',async()=>{
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const node=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='reversePublication');assert(node);
 const js=ts.transpileModule(node.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {NativeMakerIssuedFrames}=await import('../native-maker-issued-frames'),{sha256}=await import('@noble/hashes/sha256'),{bytesToHex}=await import('@noble/hashes/utils');
 for(const mode of ['approved','denied','revoked','changed','expired']){
  let wall=100000,mono=1000,prompts=0,authorizations=0,live=true;const timers=new Set<unknown>(),controller=new AbortController();
  const current=()=>{if(!live||controller.signal.aborted)throw new ProtocolOwnerRefusal('canceled');};
  const scope={signal:controller.signal,assertCurrent:current};const session={controller,wallet:{},deadline:1000,foregroundEpoch:{capture:()=>scope},checkOwner(){current();return Math.floor(wall/1000);}};
  const frame={wire:new TextEncoder().encode(JSON.stringify({id:'12'.repeat(32),created_at:90})),eventId:'12'.repeat(32),expires:500,semanticDeadline:500};
  const deps={MakerFrames:NativeMakerIssuedFrames,sha256,bytesToHex,clock:()=>wall,performance:{now:()=>mono},fail:(cause:string):never=>{throw new ProtocolOwnerRefusal(cause as never);},
   setTimeout(run:()=>void){const ticket={run};timers.add(ticket);return ticket;},clearTimeout(ticket:unknown){timers.delete(ticket);},
   async confirmTradeStage(){prompts++;if(mode==='denied')throw new ProtocolOwnerRefusal('canceled');},
   async authorizeSwapSettlement(){authorizations++;if(mode==='revoked')live=false;}};
  const create=new Function('deps',`const{${Object.keys(deps).join(',')}}=deps;${js};return reversePublication;`)(deps),publication=create(session,[],current);
  publication.remember('offer',[frame]);const submitted={...frame,wire:new Uint8Array(frame.wire)};
  if(mode==='changed')submitted.wire[0]^=1;
  if(['denied','revoked','changed'].includes(mode)){
   await assert.rejects(publication.authorize([submitted]));assert.equal(timers.size,0);
   if(mode==='changed')assert.equal(prompts,0);if(mode==='denied')assert.equal(authorizations,0);
  }else{
   const lease=await publication.authorize([submitted]);lease.assertCurrent();assert.equal(authorizations,1);
   assert.throws(()=>publication.assertIdle(),check('busy'));assert.throws(()=>publication.remember('ack',[frame]),check('busy'));
   if(mode==='expired'){wall+=30000;mono+=30000;assert.throws(()=>lease.assertCurrent(),check('clock'));}
   else{controller.abort();assert.throws(()=>lease.assertCurrent(),check('capability'));}
   lease.close();assert.equal(timers.size,0);assert.throws(()=>lease.assertCurrent(),check('capability'));
  }
  publication.clear();assert.equal(timers.size,0);assert.equal(frame.wire[0],123);
 }
});
test('reverse public projections preserve offer order and independently bind the actual native role',async()=>{
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const functions=new Set(['plain','uint','h32','followerJson','followerDeadline','reverseProposal','reverseView','reverseTransport']);
 const constants=new Set(['digits','proposalKeys','MAX_U64']);
 const nodes=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name&&functions.has(node.name.text)||ts.isVariableStatement(node)&&node.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&constants.has(d.name.text)));
 const js=ts.transpileModule(nodes.map(node=>node.getText(ast)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {hexToBytes}=await import('@noble/hashes/utils');const deps={nativeChainPair,nativeOfferAmountsAccepted,encoder:new TextEncoder(),hexToBytes,fail:(cause:string):never=>{throw new ProtocolOwnerRefusal(cause as never);}};
 const api=new Function('deps',`const{${Object.keys(deps).join(',')}}=deps;${js};return {reverseProposal,reverseView,reverseTransport};`)(deps);
 const proposal={...p(),protocol_version:'8',coin_from:'9',coin_to:'3',amount_from:'50000000000',amount_to:'101000',min_bid_amount:'50000000000',fee_from:'260000000',fee_to:'1000',deadline:'10000'};
 const checked=api.reverseProposal(proposal);assert(Object.isFrozen(checked));assert.equal(checked.amount_from,proposal.amount_from);
 for(const wrong of [{...proposal,protocol_version:'7'},{...proposal,coin_from:'3',coin_to:'9'},{...proposal,amount_from:proposal.amount_to,amount_to:proposal.amount_from},{...proposal,approved:true},{...proposal,fee_to:'0'}])assert.throws(()=>api.reverseProposal(wrong));
 let invoked=0;const getter={...proposal};Object.defineProperty(getter,'fee_to',{get(){invoked++;return '1000';}});assert.throws(()=>api.reverseProposal(getter));assert.equal(invoked,0);
 const session={deadline:10000,checkOwner:()=>9000};
 for(const [participant,origin,role] of [['maker','reverse-maker-follower-v1','follower'],['requester','reverse-requester-leader-v1','leader']]){
  const raw={schema:1,origin,direction:'wow-for-ltc',protocolRole:role,economicAmounts:{ltcAtoms:proposal.amount_to,wowAtoms:proposal.amount_from},offerAmounts:{coinFrom:'9',coinTo:'3',amountFrom:proposal.amount_from,amountTo:proposal.amount_to},phase:'fresh',validUntil:'10000'};
  const view=api.reverseView(JSON.stringify(raw),checked,session,participant);assert.equal(view.validUntil,10000);assert.equal(view.economicAmounts.ltcAtoms,proposal.amount_to);assert(Object.isFrozen(view.economicAmounts));
  for(const wrong of [{...raw,direction:'ltc-for-wow'},{...raw,protocolRole:role==='leader'?'follower':'leader'},{...raw,validUntil:'10001'},{...raw,economicAmounts:{ltcAtoms:proposal.amount_from,wowAtoms:proposal.amount_to}},{...raw,origin:'copied-forward-record'}])assert.throws(()=>api.reverseView(JSON.stringify(wrong),checked,session,participant));
 }
 const transport={offerEventId32:'11'.repeat(32),peerAuthor32:'22'.repeat(32)};assert.deepEqual(api.reverseTransport(JSON.stringify(transport),session),transport);
 assert.throws(()=>api.reverseTransport(JSON.stringify({...transport,peerAuthor32:'00'.repeat(32)}),session));
 assert.throws(()=>api.reverseTransport(JSON.stringify(transport),{...session,checkOwner(){throw new ProtocolOwnerRefusal('backend');}}),check('backend'));
});
test('fresh active follower stays source-closed before argument or custody access',async()=>{
 let reads=0;const poison=new Proxy({},{get(){reads++;throw Error('PRIVATE_CANARY');}});
 await assert.rejects(createInitialActiveOwnedFollower(poison as never),check('capability'));assert.equal(reads,0);
 for(const value of [{},{approved:true}])assert.throws(()=>claimInitialActiveFollowerOwner(value),check('capability'));
 assert.equal(body.childNodes.length,0);
});
test('actual active cutoff refuses absent or insufficient original expiry before artifact and prompt',async()=>{
 const f=await followerBridgeFixture();
 for(const expiry of [undefined,NaN,Infinity,900000,900000+7800*1000]){
  Object.assign(f.wallet,{sessionExpiresAtMs:expiry});await assert.rejects(f.api.create(new Uint8Array([1]),undefined,true),check('clock'));
 }
 assert.equal(f.artifactReads(),0);assert.equal(body.childNodes.length,0);
 const original=900000+200000*1000;Object.assign(f.wallet,{sessionExpiresAtMs:original});
 assert.equal(f.api.cutoff(f.wallet,900000),900+172800);assert.equal((f.wallet as any).sessionExpiresAtMs,original);
 Object.assign(f.wallet,{sessionExpiresAtMs:900000+12000*1000});assert.equal(f.api.cutoff(f.wallet,900000),12900);
});
test('actual active binding fixes source identity before policy hashing and rejects copied construction',async()=>{
 const f=await followerBridgeFixture(),now=900,backend=new Uint8Array(32).fill(3),session={wallet:f.wallet,deadline:100000,generation:5n,backend,
  controller:new AbortController(),checkOwner:()=>now,foregroundEpoch:{capture:()=>({assertCurrent(){}})}};
 const wire=new Uint8Array([1]),offer={digest32:f.utils.bytesToHex(f.hashes.sha256(wire))},terms={...p(),deadline:'100000'};
 const actual=f.api.binding(session,terms,offer,wire,new Uint8Array(20).fill(4),true);
 const {createHash}=await import('node:crypto');const hash=(domain:string,...values:Uint8Array[])=>{const h=createHash('sha256').update(domain+'\0');for(const value of values)h.update(value);return new Uint8Array(h.digest());};
 const n=(value:bigint)=>{const out=new Uint8Array(8);new DataView(out.buffer).setBigUint64(0,value,false);return out;};
 const bytes=f.utils.hexToBytes,hex=f.utils.bytesToHex,wallet=bytes(actual.descriptor.walletScope32),id=bytes(actual.descriptor.approvalID32),destination=new Uint8Array(20).fill(4);
 const original=hash('Smirk/native-follower/local-approval/v1',wallet,id,destination,n(100000n),...['protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type'].map(k=>n(BigInt((terms as any)[k]))),n(BigInt(terms.message_nets.length)),new TextEncoder().encode(terms.message_nets));
 const source=hash('Smirk/native-active-follower/source-session/v1',wallet,id,backend,n(5n),n(100000n),bytes(offer.digest32));
 const policy=hash('Smirk/native-follower/initial-active-policy/v1',original,backend,source,bytes(offer.digest32),n(5n),n(100000n),n(BigInt(terms.fee_from)),n(BigInt(terms.fee_to)));
 const intent=hash('Smirk/native-follower/initial-active-intent/v1',original,policy),approved=hash('Smirk/native-active-follower/owner-approval/v1',intent,bytes(offer.digest32),n(BigInt(terms.fee_from)),n(BigInt(terms.fee_to)));
 assert.equal(actual.ownerSession32,hex(source));assert.equal(actual.intent32,hex(intent));assert.equal(actual.descriptor.approvalCommitment32,hex(approved));
 assert.equal(actual.descriptor.storeNamespace32,hex(hash('Smirk/native-active-follower-outbox-namespace/v1',wallet,id,approved,backend)));assert.equal(actual.descriptor.codec,'owned-request-active-v1');
 const cap=f.api.owner(actual);assert.throws(()=>f.api.claim({...cap}),check('capability'));assert.throws(()=>f.api.claim(cap),check('capability'));
 const claimed=f.api.claimActive(cap);assert.equal(JSON.parse(claimed.claim).session32,hex(source));assert(actual.root.every((v:number)=>v===0));claimed.root.fill(0);assert.throws(()=>f.api.claimActive(cap),check('capability'));
 const g=await followerBridgeFixture(),prototype=g.api.binding({...session,wallet:g.wallet},terms,offer,wire,destination,false),oldApproval=hash('Smirk/native-follower/owner-approval/v1',original,bytes(offer.digest32),n(BigInt(terms.fee_from)),n(BigInt(terms.fee_to)));
 assert.equal(prototype.descriptor.approvalCommitment32,hex(oldApproval));assert.equal(prototype.descriptor.codec,'owned-request-v1');prototype.root.fill(0);
});

function followerBridgeModel(f:any,nowValue:number,pair=LEGACY_NATIVE_CHAIN_PAIR) {
 let now=nowValue,live=true,stage:any,returned=false,hook:(()=>void)|undefined,closeWork:()=>Promise<void>=async()=>{};
 const state:any={protocolSession32:'11'.repeat(32),initialActive:true,busy:false,snapshotExposed:false};
 const scope={assertCurrent(){if(returned&&hook){const work=hook;hook=undefined;work();}if(!live)throw new ProtocolOwnerRefusal('wallet');}};
 const session:any={pair,deadline:100000,generation:5n,controller:new AbortController(),checkOwner(){if(!live||session.controller.signal.aborted)throw new ProtocolOwnerRefusal('wallet');return now;},
  foregroundEpoch:{resume(){},capture:()=>scope},drain:async()=>{},beginStage(action:string,binding:string){stage={action,binding,until:now+30,used:false};returned=false;return stage.until;},
  consumeStage(action:string,binding:string){assert.equal(stage.action,action);assert.equal(stage.binding,binding);assert.equal(stage.used,false);stage.used=true;return stage.until;},
  assertStage(action:string,binding:string){assert.equal(stage.action,action);assert.equal(stage.binding,binding);assert(stage.used);if(now>=stage.until)throw new ProtocolOwnerRefusal('clock');return session.checkOwner();},finishFollowerStage(action:string,binding:string){return session.assertStage(action,binding);},endStage(){stage=undefined;}};
 state.session=session;let inspect=0,msg3Writes=0,snapshotWrites=0,closed=0,msg4=false,savedRaw:string|undefined,snapshot:string|undefined;
 const binding='44'.repeat(32),frame={schema:1,tag:'msg3',wire:Array.from(new TextEncoder().encode(JSON.stringify({id:'22'.repeat(32)}))),id:'33'.repeat(28),eventId:'22'.repeat(32),sent:'900',expires:'100000',validUntil:'100000',fundingReady:false};
 const receipt={schema:1,kind:'verified-msg4',session32:state.protocolSession32,graph32:'55'.repeat(32),bidId28:'61'.repeat(28),acceptId28:'62'.repeat(28),msg3Id28:'63'.repeat(28),messageId28:'64'.repeat(28),eventId32:'65'.repeat(32),frameDigest32:'66'.repeat(32),receiptDigest32:'67'.repeat(32),validUntil:'100000',fundingReady:false};
 const native={inspectAcceptCandidate(){inspect++;if(now>=1000)throw new ProtocolOwnerRefusal('clock');return JSON.stringify({schema:1,kind:'accept',digest32:binding,graphDigest32:'55'.repeat(32),validUntil:'1000'});},
 async prepareRefundOnce(cap:object){f.api.claimStage(cap,'prepare-msg3',binding);if(!msg3Writes)msg3Writes++;returned=true;return JSON.stringify(frame);},
 async retainLockSpend(cap:object,wire:Uint8Array){f.api.claimStage(cap,'retain-msg4',f.utils.bytesToHex(f.hashes.sha256(wire)));msg4=true;returned=true;return JSON.stringify(receipt);},
 ltcLockEvidenceRequest(){if(!msg4)throw new ProtocolOwnerRefusal('peer');return JSON.stringify({lock_txid:'71'.repeat(32),lock_script_pubkey:'0020'+'72'.repeat(32),refund_txid:'73'.repeat(32),refund_script_pubkey:'0014'+'74'.repeat(20),claim_txid:'75'.repeat(32)});},
 async retainLtcLockEvidenceOnce(cap:object,raw:string){f.api.claimStage(cap,'retain-ltc-evidence',f.utils.bytesToHex(f.hashes.sha256(new TextEncoder().encode(raw))));if(!msg4||savedRaw!==undefined&&savedRaw!==raw)throw new ProtocolOwnerRefusal('peer');
 if(snapshot===undefined){savedRaw=raw;snapshotWrites++;snapshot=JSON.stringify({schema:1,kind:'follower-ltc-lock-snapshot',session32:state.protocolSession32,graph32:receipt.graph32,msg4Receipt32:receipt.receiptDigest32,receiptDigest32:'81'.repeat(32),requestDigest32:'82'.repeat(32),targetDigest32:'83'.repeat(32),wowAddress:'Wo3psjU5eCdJ8QgRfFWTzmJ8QgRfFWTzmJ8QgRfFWTzmJ8QZTJpRac5J8QgRfFWTzmJ8QgRfFWTzmJ8QgRfFWTzm1szXk6ZRW',amountAtoms:'50000000000',feeRateCeiling:'260000000',sourceId32:'84'.repeat(32),tipHeight:'105',tipHash32:'85'.repeat(32),observedAt:String(now),validUntil:'100000',fundingReady:false,requiresFreshEvidence:true});}
 returned=true;return snapshot;}};
 const handle=f.api.handles(state,native,{async close(){closed++;live=false;await closeWork();}});
 return {handle,state,native,parts:[new Uint8Array([1]),[1,2,3,4].map(n=>new Uint8Array([n+1]))] as const,
 time(value:number){now=value;},hook(work:()=>void){hook=work;},close(work:()=>Promise<void>){closeWork=work;},revoke(){live=false;},
 counts:()=>({inspect,msg3Writes,snapshotWrites,closed}),session};
}
test('reviewed local bid preparation consumes one confirmation in the same foreground and still checks wallet security',async()=>{
 const calls:string[]=[];
 const f=await followerBridgeFixture(async()=>{calls.push('review');},async()=>{
   calls.push('wallet policy');
   throw new Error('stop before native work');
 });
 const m=followerBridgeModel(f,990);
 const signal=new AbortController().signal;
 m.session.foregroundEpoch.capture=()=>({signal,assertCurrent(){}});
 m.state.reviewedBidPreparation={foreground:{signal},remaining:new Set(['materialize-bid'])};
 await assert.rejects(m.handle.materializeBid());
 assert.deepEqual(calls,['wallet policy']);
 calls.length=0;
 await assert.rejects(m.handle.materializeBid());
 assert.deepEqual(calls,['review','wallet policy']);
 calls.length=0;
 m.state.reviewedBidPreparation.remaining.add('materialize-bid');
 m.session.foregroundEpoch.capture=()=>({signal:new AbortController().signal,assertCurrent(){}});
 await assert.rejects(m.handle.materializeBid());
 assert.deepEqual(calls,['review','wallet policy']);
});

test('actual controller keeps the first MSG3 short cutoff and joins failure cleanup',async()=>{
 const f=await followerBridgeFixture(),m=followerBridgeModel(f,990);let release!:()=>void,entered!:()=>void;
 const joined=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
 m.close(async()=>{entered();await gate;throw undefined;});m.hook(()=>m.time(1000));
 const pending=m.handle.prepareRefundOnce(...m.parts);let settled=false;void pending.finally(()=>{settled=true;}).catch(()=>{});
 await joined;assert.equal(settled,false);assert.equal(m.state.msg3Exposed,undefined);release();
 let caught:unknown;try{await pending;}catch(error){caught=error;}assert(caught instanceof ProtocolOwnerRefusal);assert.equal(caught.cause,'clock');
 const failure=f.api.failure(caught);assert.equal(failure.primary,caught);assert.deepEqual(failure.cleanup,[undefined]);assert.equal(m.counts().closed,1);
});
test('actual controller permits only accepted exact historical MSG3 retry',async()=>{
 const f=await followerBridgeFixture(),m=followerBridgeModel(f,990),first=await m.handle.prepareRefundOnce(...m.parts),before=m.counts();
 m.time(2000);assert.deepEqual(await m.handle.prepareRefundOnce(...m.parts),first);assert.equal(m.counts().inspect,before.inspect);assert.equal(m.counts().msg3Writes,1);
 await assert.rejects(m.handle.prepareRefundOnce(new Uint8Array([9]),m.parts[1]),check('peer'));
});
test('actual controller blocks reentrant first snapshot and retains the completion margin',async()=>{
 const f=await followerBridgeFixture(),m=followerBridgeModel(f,88590);await m.handle.retainLockSpend(new Uint8Array([8]));let nested:Promise<unknown>|undefined;
 m.hook(()=>{const work:Promise<unknown>=m.handle.retainLtcLockEvidenceOnce('{}');nested=work;void work.catch(()=>{});m.time(88600);});
 await assert.rejects(m.handle.retainLtcLockEvidenceOnce('{}'),check('clock'));assert(nested);await assert.rejects(nested,check('busy'));
 assert.equal(m.state.snapshotExposed,false);assert.equal(m.counts().snapshotWrites,1);assert.equal(m.counts().closed,1);
});
test('actual controller returns fixed historical query/snapshot data and accepted retry',async()=>{
 const f=await followerBridgeFixture(),m=followerBridgeModel(f,88590);await assert.rejects(m.handle.retainLtcLockEvidenceOnce('{}'));
 const live=followerBridgeModel(f,88590);await live.handle.retainLockSpend(new Uint8Array([8]));assert.equal(live.handle.ltcLockEvidenceRequest().lock_txid,'71'.repeat(32));
 const first=await live.handle.retainLtcLockEvidenceOnce('{}');assert.equal(first.fundingReady,false);assert.equal(first.requiresFreshEvidence,true);assert.equal(first.fundingDeadline,88600);live.time(88600);
 assert.deepEqual(await live.handle.retainLtcLockEvidenceOnce('{}'),first);assert.equal(live.counts().snapshotWrites,1);
 const ordinary=followerBridgeModel(f,900);ordinary.state.initialActive=false;await assert.rejects(ordinary.handle.retainLockSpend(new Uint8Array([1])),check('capability'));assert.throws(()=>ordinary.handle.ltcLockEvidenceRequest(),check('capability'));
});
test('verified peer lock deadline leaves the completion window for each negotiated pair',async()=>{
 const f=await followerBridgeFixture();
 for(const [from,to,budget] of [['2','6',13200],['2','9',16800],['3','6',7800],['3','9',11400]] as const){
  const pair=nativeChainPair(from,to).pair;
  const m=followerBridgeModel(f,900,pair);
  await m.handle.retainLockSpend(new Uint8Array([8]));
  const snapshot=await m.handle.retainLtcLockEvidenceOnce('{}');
  assert.equal(snapshot.fundingDeadline,Number(snapshot.validUntil)-budget);
 }
});
test('actual controller preserves unknown first failure separately from cleanup and revocation',async()=>{
 const f=await followerBridgeFixture(),m=followerBridgeModel(f,990);m.native.prepareRefundOnce=async()=>{throw false;};m.close(async()=>{throw undefined;});let caught:unknown;
 try{await m.handle.prepareRefundOnce(...m.parts);}catch(error){caught=error;}const failure=f.api.failure(caught);assert.equal(failure.primary,false);assert.deepEqual(failure.cleanup,[undefined]);
 for(const signal of [false,true]){const n=followerBridgeModel(f,990);n.hook(()=>{if(signal)n.session.controller.abort();else n.revoke();});await assert.rejects(n.handle.prepareRefundOnce(...n.parts),check('wallet'));assert.equal(n.state.msg3Exposed,undefined);assert.equal(n.counts().closed,1);}
});
test('actual Rust facade exposure guard keeps first cutoffs and historical retry distinct',async()=>{
 const source=await readFile(new URL('../../../../../crates/swap-core/src/basicswap/protocol_vault_async/browser_follower.rs',import.meta.url),'utf8');
 const start=source.indexOf('#[derive(Clone, Copy)]\nstruct Msg3Exposure'),end=source.indexOf('fn parts_digest',start);assert(start>=0&&end>start);
 const declaration=source.slice(start,end),evidence=await readFile(new URL('../../../../../crates/swap-core/src/basicswap/protocol_vault_async/ltc_evidence.rs',import.meta.url),'utf8');
 const constant=evidence.match(/pub\(super\) const COMPLETION_BUDGET_SECONDS: u64 =[^;]+;/);assert(constant);
 const harness=`use std::cell::{Cell,RefCell};mod basicswap{#[derive(Debug)]pub struct Error(pub &'static str);pub type Result<T>=std::result::Result<T,Error>;}use basicswap::Error;mod ltc_evidence{${constant[0]}}
${declaration}
fn main(){
 let msg3=RefCell::new(None);let snapshot=Cell::new(false);let first=Msg3Exposure{input:[1;32],binding:[2;32],until:1000};
 assert!(Exposure::Msg3(first).accept(ltc_evidence::COMPLETION_BUDGET_SECONDS,1000,Some(100000),&msg3,&snapshot).is_err());assert!(msg3.borrow().is_none());
 Exposure::Msg3(first).accept(ltc_evidence::COMPLETION_BUDGET_SECONDS,990,Some(100000),&msg3,&snapshot).unwrap();Exposure::Msg3(first).accept(ltc_evidence::COMPLETION_BUDGET_SECONDS,2000,Some(100000),&msg3,&snapshot).unwrap();assert_eq!(msg3.borrow().unwrap().input,first.input);assert_eq!(msg3.borrow().unwrap().binding,first.binding);
 assert!(Exposure::Snapshot.accept(ltc_evidence::COMPLETION_BUDGET_SECONDS,88600,Some(100000),&msg3,&snapshot).is_err());assert!(!snapshot.get());assert!(Exposure::Snapshot.accept(ltc_evidence::COMPLETION_BUDGET_SECONDS,u64::MAX,Some(u64::MAX),&msg3,&snapshot).is_err());
 Exposure::Snapshot.accept(ltc_evidence::COMPLETION_BUDGET_SECONDS,88590,Some(100000),&msg3,&snapshot).unwrap();Exposure::Snapshot.accept(ltc_evidence::COMPLETION_BUDGET_SECONDS,88600,Some(100000),&msg3,&snapshot).unwrap();Exposure::Ordinary.accept(ltc_evidence::COMPLETION_BUDGET_SECONDS,0,None,&msg3,&snapshot).unwrap();}
`;
 const directory=await mkdtemp(join(homedir(),'Build','smirk-follower-facade-guard-'));try{const input=join(directory,'guard.rs'),output=join(directory,'guard');await writeFile(input,harness,{mode:0o600});
 const compiled=spawnSync('rustc',['+1.97.1','--edition=2021',input,'-o',output],{encoding:'utf8',timeout:20000,maxBuffer:16384});assert.equal(compiled.status,0,compiled.stderr);
 const ran=spawnSync(output,[],{encoding:'utf8',timeout:5000,maxBuffer:4096});assert.equal(ran.status,0,ran.stderr);
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('actual follower projections cannot widen the original parent cutoff',async()=>{
 const f=await followerBridgeFixture();
 for(const method of ['retainLockSpend','retainLtcLockEvidenceOnce'] as const){const m=followerBridgeModel(f,88590);
  if(method==='retainLtcLockEvidenceOnce')await m.handle.retainLockSpend(new Uint8Array([8]));
  const original=m.native[method].bind(m.native);(m.native as any)[method]=async(...args:any[])=>{const raw=await(original as any)(...args),changed=JSON.parse(raw);changed.validUntil='100001';return JSON.stringify(changed);};
  if(method==='retainLockSpend')await assert.rejects(m.handle.retainLockSpend(new Uint8Array([8])),check('artifact'));
  else await assert.rejects(m.handle.retainLtcLockEvidenceOnce('{}'),check('artifact'));
  assert.equal(m.counts().closed,1);assert.equal(m.state.snapshotExposed,false);
 }
});

test('active follower failures retain only fixed source-known native causes',async()=>{
 const f=await followerBridgeFixture();
 for(const cause of ['initial active follower identity differs','initial active follower policy differs','initial active follower clock overflow','initial active follower cutoff is not later','reverse requester checkpoint uncertain','reverse follower origin refused','reverse leader proof parent differs']){
  const m=followerBridgeModel(f,990);m.native.prepareRefundOnce=async()=>{throw{kind:'Refused',cause};};
  await assert.rejects(m.handle.prepareRefundOnce(...m.parts),(error:unknown)=>{assert(error instanceof ProtocolOwnerRefusal);assert.equal((error as any).nativeCause,cause);return true;});
 }
 for(const cause of ['reverse leader origin already consumed or missing','reverse requester checkpoint uncertain','reverse connection delivery admission differs','reverse connection delivery reservation missing','reverse connection delivery readback differs','reverse connection delivery owner changed']){
  const model=followerBridgeModel(f,990);model.native.prepareRefundOnce=async()=>{throw{schema:1,kind:'Refused',cause,operation:0n,notWritten:null};};
  await assert.rejects(model.handle.prepareRefundOnce(...model.parts),(error:unknown)=>{assert(error instanceof ProtocolOwnerRefusal);assert.equal(error.storage?.cause,cause);return true;});
 }
 let coerced=0;const foreign=followerBridgeModel(f,990);foreign.native.prepareRefundOnce=async()=>{throw{schema:1,kind:{toString(){coerced++;return 'Refused';}},cause:'reverse follower origin refused',operation:0n,notWritten:null};};
 await assert.rejects(foreign.handle.prepareRefundOnce(...foreign.parts),check('artifact'));assert.equal(coerced,0);
 const m=followerBridgeModel(f,990);m.native.prepareRefundOnce=async()=>{throw{kind:'Refused',cause:'PRIVATE_CANARY'};};await assert.rejects(m.handle.prepareRefundOnce(...m.parts),check('artifact'));
 const prefixOnly=followerBridgeModel(f,990);prefixOnly.native.prepareRefundOnce=async()=>{throw{schema:1,kind:'Refused',cause:'reverse connection delivery PRIVATE_CANARY',operation:0n,notWritten:null};};await assert.rejects(prefixOnly.handle.prepareRefundOnce(...prefixOnly.parts),check('artifact'));
 let getters=0;const accessor=followerBridgeModel(f,990);accessor.native.prepareRefundOnce=async()=>{throw{schema:1,kind:'Refused',get cause(){getters++;return 'reverse connection delivery owner changed';},operation:0n,notWritten:null};};await assert.rejects(accessor.handle.prepareRefundOnce(...accessor.parts),check('artifact'));assert.equal(getters,0);
});

test('actual Rust follower control retires external cancellation without joining itself',async()=>{
 const source=await readFile(new URL('../../../../../crates/swap-core/src/basicswap/protocol_vault_async/browser_follower.rs',import.meta.url),'utf8');
 const block=(marker:string)=>{const start=source.indexOf(marker);assert(start>=0);let i=source.indexOf('{',start)+1,depth=1;while(depth){if(source[i]==='{')depth++;if(source[i]==='}')depth--;i++;}return source.slice(start,i);};
 const start=source.indexOf('#[derive(Clone, Copy)]\nstruct Msg3Exposure'),end=source.indexOf('fn parts_digest',start);assert(start>=0&&end>start);
 const prefix=String.raw`
use std::{cell::{Cell,RefCell},rc::Rc,pin::Pin,future::Future,task::{Context,Poll,Wake,Waker}};
mod basicswap {#[derive(Debug)] pub struct Error(pub &'static str);pub type Result<T>=std::result::Result<T,Error>;}
use basicswap::Error;mod ltc_evidence {pub const COMPLETION_BUDGET_SECONDS:u64=11400;}
#[derive(Clone)] struct JsValue;impl JsValue {const UNDEFINED:Self=Self;}
#[derive(Clone)] struct StoreError;enum Failure {Storage(StoreError),Test}
type Result<T>=std::result::Result<T,Failure>;
mod serde_json {pub struct Value;}
fn refused(_: &str)->JsValue {JsValue}
fn failure(_:Failure)->JsValue {JsValue}
fn cutoff(_: &serde_json::Value)->std::result::Result<Option<u64>,JsValue> {Ok(None)}
fn json(_: &serde_json::Value)->std::result::Result<JsValue,JsValue> {Ok(JsValue)}
struct PromiseState {result:Option<std::result::Result<JsValue,JsValue>>,task:Option<Pin<Box<dyn Future<Output=std::result::Result<JsValue,JsValue>>>>>}
#[derive(Clone)]struct Promise(Rc<RefCell<PromiseState>>);
#[derive(Clone)]struct JsFunction {promise:Promise,reject:bool}
impl JsFunction {fn call1(&self,_:&JsValue,v:&JsValue)->std::result::Result<JsValue,JsValue> {self.promise.0.borrow_mut().result=Some(if self.reject{Err(v.clone())}else{Ok(v.clone())});Ok(JsValue)}}
impl Promise {fn reject(value:&JsValue)->Self{Self(Rc::new(RefCell::new(PromiseState{result:Some(Err(value.clone())),task:None})))}fn new(work:&mut impl FnMut(JsFunction,JsFunction))->Self {let p=Self(Rc::new(RefCell::new(PromiseState{result:None,task:None})));work(JsFunction{promise:p.clone(),reject:false},JsFunction{promise:p.clone(),reject:true});p}fn terminal(&self)->bool{self.0.borrow().result.is_some()}}
thread_local!{static TASKS:RefCell<Vec<Promise>>=const{RefCell::new(Vec::new())};}
fn future_to_promise(f:impl Future<Output=std::result::Result<JsValue,JsValue>>+'static)->Promise {let p=Promise(Rc::new(RefCell::new(PromiseState{result:None,task:Some(Box::pin(f))})));TASKS.with(|v|v.borrow_mut().push(p.clone()));p}
struct JsFuture(Promise);impl From<Promise>for JsFuture{fn from(p:Promise)->Self{Self(p)}}
impl Future for JsFuture {type Output=std::result::Result<JsValue,JsValue>;fn poll(self:Pin<&mut Self>,_:&mut Context<'_>)->Poll<Self::Output>{self.0.0.borrow().result.clone().map_or(Poll::Pending,Poll::Ready)}}
struct AbortHandle(Rc<Cell<bool>>);struct Registration(Rc<Cell<bool>>);
impl AbortHandle {fn new_pair()->(Self,Registration){let flag=Rc::new(Cell::new(false));(Self(flag.clone()),Registration(flag))}fn abort(&self){self.0.set(true);}}
struct Abortable<F>{inner:Pin<Box<F>>,registration:Registration}
impl<F> Abortable<F>{fn new(inner:F,registration:Registration)->Self{Self{inner:Box::pin(inner),registration}}}
impl<F:Future>Future for Abortable<F>{type Output=std::result::Result<F::Output,()>;fn poll(self:Pin<&mut Self>,cx:&mut Context<'_>)->Poll<Self::Output>{let this=self.get_mut();if this.registration.0.get(){Poll::Ready(Err(()))}else{this.inner.as_mut().poll(cx).map(Ok)}}}
#[derive(Clone)]struct BrowserFencedStore{allow:Rc<Cell<bool>>,entered:Rc<Cell<bool>>}
impl BrowserFencedStore{fn failure(&self)->Option<StoreError>{None}async fn close(&self)->std::result::Result<(),StoreError>{self.entered.set(true);std::future::poll_fn(|_|if self.allow.get(){Poll::Ready(Ok(()))}else{Poll::Pending}).await}async fn quiesce_and_release(&self)->std::result::Result<(),StoreError>{Ok(())}}
struct Stage;struct Lifetime{store:BrowserFencedStore,protocol:RefCell<Option<BrowserFencedStore>>,closed:Cell<bool>,stage:RefCell<Option<Stage>>}
impl Lifetime {fn completion_budget_seconds(&self)->basicswap::Result<u64>{Ok(ltc_evidence::COMPLETION_BUDGET_SECONDS)}fn revoke(&self){self.closed.set(true);}fn activate(&self,_:&JsValue,_:&str,_:[u8;32])->std::result::Result<(),JsValue>{Ok(())}fn stage_current(&self)->basicswap::Result<u64>{Ok(990)}}
struct NativeOwner;impl NativeOwner{fn close(&self){}}
struct Noop;impl Wake for Noop{fn wake(self:std::sync::Arc<Self>){}}
fn drive(){let jobs=TASKS.with(|v|v.borrow().clone());let wake=Waker::from(std::sync::Arc::new(Noop));let mut cx=Context::from_waker(&wake);for p in jobs{let task=p.0.borrow_mut().task.take();if let Some(mut task)=task{match task.as_mut().poll(&mut cx){Poll::Ready(result)=>p.0.borrow_mut().result=Some(result),Poll::Pending=>p.0.borrow_mut().task=Some(task)}}}}
`;
 const suffix=String.raw`pub fn scenario(external:bool)->(bool,bool,bool){TASKS.with(|v|v.borrow_mut().clear());let allow=Rc::new(Cell::new(false));let entered=Rc::new(Cell::new(false));let c=Rc::new(Control{life:Rc::new(Lifetime{store:BrowserFencedStore{allow:allow.clone(),entered:entered.clone()},protocol:RefCell::new(None),closed:Cell::new(false),stage:RefCell::new(None)}),owner:Rc::new(NativeOwner),abort:RefCell::new(None),active:RefCell::new(None),closing:RefCell::new(None),activating:Cell::new(false),msg3_exposed:RefCell::new(None),snapshot_exposed:Cell::new(false)});
let p=if external{c.run(&JsValue,"retain-ltc-evidence",[1;32],Exposure::Ordinary,std::future::pending::<Result<serde_json::Value>>())}else{c.run(&JsValue,"retain-ltc-evidence",[1;32],Exposure::Ordinary,async{Err(Failure::Test)})};drive();let q=if external{c.close()}else{for _ in 0..4{drive();}c.closing.borrow().clone().unwrap()};for _ in 0..8{drive();}let before=p.terminal();allow.set(true);for _ in 0..8{drive();}(before,p.terminal(),q.terminal())}
}
fn main(){let a=subject::scenario(true);let b=subject::scenario(false);println!("{{\"externalOperationTerminalBeforeStore\":{},\"externalOperationTerminalAfterStore\":{},\"externalCloseTerminalAfterStore\":{},\"selfOperationWaitsForStore\":{},\"selfOperationTerminalAfterStore\":{},\"selfCloseTerminalAfterStore\":{}}}",a.0,a.1,a.2,!b.0,b.1,b.2);}
`;
 const harness=prefix+'\nmod subject {use super::*;\n'+source.slice(start,end)+'\n'+block('struct Control {')+'\n'+block('impl Control {')+'\n'+suffix;
 const directory=await mkdtemp(join(homedir(),'Build','smirk-follower-control-retire-'));try{const input=join(directory,'retire.rs'),output=join(directory,'retire');await writeFile(input,harness,{mode:0o600});
 const compiled=spawnSync('rustc',['+1.97.1','--edition=2021',input,'-o',output],{encoding:'utf8',timeout:20000,maxBuffer:16384});assert.equal(compiled.status,0,compiled.stderr);
 const ran=spawnSync(output,[],{encoding:'utf8',timeout:5000,maxBuffer:4096});assert.equal(ran.status,0,ran.stderr);const value=JSON.parse(ran.stdout);
 assert.equal(value.externalOperationTerminalBeforeStore,true);assert.equal(value.externalOperationTerminalAfterStore,true);assert.equal(value.externalCloseTerminalAfterStore,true);
 assert.equal(value.selfOperationWaitsForStore,true);assert.equal(value.selfOperationTerminalAfterStore,true);assert.equal(value.selfCloseTerminalAfterStore,true);
 }finally{await rm(directory,{recursive:true,force:true});}
});
test('actual follower final guard observes clocks after wallet callbacks',async()=>{
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const capture=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='capture');assert(capture);let checkExpression:ts.Expression|undefined,finish:ts.FunctionDeclaration|undefined;
 const visit=(n:ts.Node)=>{if(ts.isVariableDeclaration(n)&&n.name.getText(source)==='check')checkExpression=n.initializer;if(ts.isFunctionDeclaration(n)&&n.name?.text==='finalFollowerObservation')finish=n;ts.forEachChild(n,visit);};visit(capture);assert(checkExpression);
 const functions=['checkFollowerStage','followerExpose'].map(name=>{const n=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(n);return n.getText(source);}).join('\n');
 const code=ts.transpileModule('const check='+checkExpression.getText(source)+';'+(finish?.getText(source)??'')+';'+functions+';return{check,followerExpose,finish:'+(finish?'finalFollowerObservation':'undefined')+'};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 for(const mode of ['msg3','snapshot','wall-rollback','mono-rollback','mono-expiry','owner-expiry']){
  let wall=mode==='snapshot'?88590000:990000,mono=mode==='mono-rollback'?10:0,calls=0;const target=mode==='snapshot'?88600000:1000000,controller=new AbortController(),signal=new AbortController().signal,wallet={sessionExpiresAtMs:100000000};
  const deps={nativePairCompletionBudgetSeconds,clock:()=>wall,performance:{now:()=>mono},last:-1,lastMono:-1,monoUntil:100000000,controller,signal,wallet,walletExpiryMs:100000000,raw:1,scope:{current:()=>true},api:{getWalletApiStyle:()=>1,getBackendGeneration:()=>1},style:1,trade:true,clientGeneration:1,tradeRoute:undefined,until:100000,foregroundEpoch:{assertCurrent(){}},stage:{action:'fixed',binding:'fixed',until:mode==='snapshot'?88620:1020,monoUntil:30000},stageConsumed:true,
   failed:(cause:string):never=>{throw new ProtocolOwnerRefusal(cause as never);},remember:()=>{},ProtocolOwnerRefusal,fail:(cause:string):never=>{throw new ProtocolOwnerRefusal(cause as never);},uint:(v:string)=>BigInt(v),FOLLOWER_COMPLETION_SECONDS:11400,
   walletKeystore:{captureSessionSignal:()=>signal,captureSessionGeneration:()=>1,assertUnlockedWallet(){if(++calls===2){if(mode==='wall-rollback')wall-=1000;else if(mode==='mono-rollback')mono=9;else if(mode==='mono-expiry')mono=30000;else if(mode==='owner-expiry')wall=100000000;else wall=target;}}}};
  const api=new Function(...Object.keys(deps),'const followerActions=new Set([\"fixed\"]);'+code)(...Object.values(deps)),state:any={busy:true,session:{pair:LEGACY_NATIVE_CHAIN_PAIR,deadline:100000,assertStage:()=>api.check(),checkOwner:()=>api.check(false),finishFollowerStage:api.finish}};
  const stage={owner:state,claimed:true,action:'fixed',binding:'fixed',deadline:mode==='snapshot'?88620:1020,foreground:{assertCurrent(){}}};state.active=stage;
  assert.throws(()=>api.followerExpose({validUntil:'100000'},state.session,stage,mode==='msg3'?1000:undefined,mode==='snapshot'),check('clock'));if(!['msg3','snapshot'].includes(mode))assert.equal(controller.signal.aborted,true);
 }
});


// Recovery startup uses the actual production body with controlled custody and clocks.
async function recoveryStartupFixture() {
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8');
 const tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const node=tree.statements.find(value=>ts.isFunctionDeclaration(value)&&value.name?.text==='recoveryObservation');
 assert.ok(node&&ts.isFunctionDeclaration(node));
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const session=new AbortController(),wallet:{sessionExpiresAtMs?:number;scoped?:boolean}={sessionExpiresAtMs:12000};
 let wall=10000,mono=100,generation=1,backend=1,currentWallet=wallet,timer:(()=>void)|undefined,delay=0,cleared=false,captures=0,initializations=0;
 let finish!:()=>void,reject!:(error:unknown)=>void;const held=new Promise<void>((yes,no)=>{finish=yes;reject=no;});void held.catch(()=>{});
 const catalog={closed:0,async close(){this.closed++;}};
 const fail=(cause:string)=>{throw new ProtocolOwnerRefusal(cause as never);};
 const dependencies={walletKeystore:{getUnlocked:()=>currentWallet,assertUnlockedWallet(value:unknown){if(value!==currentWallet)fail('wallet');},captureSessionSignal:()=>session.signal,captureSessionGeneration:()=>generation},
  api:{getBackendGeneration:()=>backend},clock:()=>wall,performance:{now:()=>mono},setTimeout(callback:()=>void,ms:number){timer=callback;delay=ms;return 1;},clearTimeout(){cleared=true;},fail,
  async ensureSessionSecrets(value:unknown){assert.equal(value,wallet);initializations++;await held;wallet.scoped=true;},
  async captureNativeRecoveryCatalog(value:unknown){assert.equal(value,wallet);assert.equal(wallet.scoped,true,'scoped initialization must finish before catalog custody capture');captures++;return catalog;}};
 const run=new Function(...Object.keys(dependencies),code+';return recoveryObservation;')(...Object.values(dependencies));
 return{run,wallet,session,catalog,finish,reject,advance(w:number,m:number){wall=w;mono=m;},replace(){currentWallet={};},generation(){generation++;},backend(){backend++;},fire(){timer?.();},view:()=>({delay,cleared,captures,initializations})};
}
test('recovery initializes scoped custody before catalog capture under the original clock',async()=>{
 const f=await recoveryStartupFixture();const pending=f.run();void pending.catch(()=>{});await Promise.resolve();
 assert.equal(f.view().initializations,1);assert.equal(f.view().captures,0);assert.equal(f.view().delay,2000);
 f.advance(11000,1100);f.finish();const observation=await pending;
 assert.equal(observation.wallet,f.wallet);assert.equal(observation.deadline,12);assert.equal(f.view().captures,1);
 observation.close();await observation.catalog.close();assert.equal(f.view().cleared,true);assert.equal(f.catalog.closed>0,true);
});
test('recovery initialization failure retains the first reason and never opens the catalog',async()=>{
 for(const primary of [undefined,false,new Error('synthetic initializer refusal')]){
  const f=await recoveryStartupFixture();const pending=f.run();void pending.catch(()=>{});await Promise.resolve();
  f.reject(primary);let rejected=false;try{await pending;}catch(error){rejected=true;assert.equal(error,primary);}
  assert.equal(rejected,true);assert.equal(f.view().captures,0);assert.equal(f.view().cleared,true);
 }
});
test('recovery initialization cannot revive changed custody or a captured expiry',async()=>{
 for(const mutation of ['signal','generation','wallet','backend','expiry-removed','wall-budget','mono-budget'] as const){
  const f=await recoveryStartupFixture();if(mutation.endsWith('budget'))delete f.wallet.sessionExpiresAtMs;
  const pending=f.run();void pending.catch(()=>{});await Promise.resolve();
  if(mutation==='signal')f.session.abort();else if(mutation==='generation')f.generation();else if(mutation==='wallet')f.replace();else if(mutation==='backend')f.backend();
  else if(mutation==='expiry-removed'){delete f.wallet.sessionExpiresAtMs;f.advance(12000,2100);}
  else if(mutation==='wall-budget')f.advance(40000,100);else f.advance(10000,30100);
  f.finish();await assert.rejects(pending,error=>error instanceof ProtocolOwnerRefusal);
  assert.equal(f.view().captures,0);assert.equal(f.view().cleared,true);
 }
});
test('recovery startup timer abort stays owned while initialization is held',async()=>{
 const f=await recoveryStartupFixture();const pending=f.run();void pending.catch(()=>{});await Promise.resolve();f.fire();
 let terminal=false;void pending.finally(()=>{terminal=true;}).catch(()=>{});await Promise.resolve();assert.equal(terminal,false);assert.equal(f.view().captures,0);
 f.finish();await assert.rejects(pending,error=>error instanceof ProtocolOwnerRefusal&&error.cause==='clock');assert.equal(f.view().captures,0);assert.equal(f.view().cleared,true);
});

test('existing scoped initializer fast path does not touch full-root or WASM inputs',async()=>{
 const text=await readFile(new URL('../session-signing.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('session-signing.ts',text,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(value=>ts.isFunctionDeclaration(value)&&value.name?.text==='ensureSessionSecrets');assert.ok(node);
 const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const secrets=Object.freeze({syntheticScopedIdentity:true});let checked=0,privateReads=0;
 const run=new Function('sessionSecretsUsable','ensureWasmInit',code+';return ensureSessionSecrets;')((value:unknown,fingerprint:unknown)=>{checked++;assert.equal(value,secrets);assert.equal(fingerprint,'fixed-synthetic');return true;},()=>{throw new Error('WASM must not initialize on a usable scoped session');});
 const wallet={sessionSecrets:secrets,fingerprint:'fixed-synthetic',get mnemonic(){privateReads++;throw new Error('unexpected full-root read');},get seed(){privateReads++;throw new Error('unexpected full-root read');}};
 assert.equal(await run(wallet),secrets);assert.equal(checked,1);assert.equal(privateReads,0);
});


/** Actual fixed controller orchestration with typed-port models, no native or funding grant. */
async function followerWowControllerModel(authReview?:{
 capture():{url:string;sameDestination():boolean;current():boolean}|null;review?(label:string,description?:string):void; renderDialog?:boolean;
}){
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),selected:ts.FunctionDeclaration[]=[];
 const names=['withFollowerWowAdmission','prepareWowDeposit','broadcastWowDeposit','reconcileWowDeposit','recoveryAction'];
 const visit=(node:ts.Node)=>{if(ts.isFunctionDeclaration(node)&&names.includes(node.name?.text??''))selected.push(node);ts.forEachChild(node,visit)};visit(source);
 for(const name of names)assert(selected.some(node=>node.name?.text===name));
 const text=selected.map(node=>node.getText(source)).join('\n'),js=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const prompts:string[]=[],passwordChecks:string[]=[];
 const events:string[]=[],failures:Array<{primary:unknown;cleanup:readonly unknown[]}>=[],abort=new AbortController(),tracked=new Set<Promise<unknown>>();let wall=900000;
 const scope={signal:abort.signal,assertCurrent(){if(abort.signal.aborted)throw new ProtocolOwnerRefusal('canceled')}};
 const current:any={initialActive:true,sibling:{},recoveryHost:{},recoveryTerms:{maxFee:'100'},busy:false},s:any={pair:{utxo:'ltc',privacy:'wow',utxoDecimals:8,privacyDecimals:11},wallet:{addresses:{ltc:'fixture-recipient'}},deadline:100000,controller:abort,foregroundEpoch:{resume(){},capture:()=>scope},drain:async()=>{},trackTerminal(task:Promise<unknown>){tracked.add(task);void task.finally(()=>tracked.delete(task)).catch(()=>{})},checkOwner(){scope.assertCurrent()},endStage(){}};
 const admission:any={async close(){events.push('close')}},reference={},summary={operation32:'11'.repeat(32),planDigest32:'22'.repeat(32),phase:'Signed'};
 const gate:any={async reserveFollower(){events.push('reserve');return {reference,summary:{...summary,phase:'Reserved'}}},async prepareFollowerAndSignExact(){events.push('sign');return summary},async resumeFollower(_a:unknown,_b:unknown,id:string){assert.equal(id,current.wowDepositOperation32);events.push('resume');return reference},async broadcastFollowerSignedOnce(){events.push('broadcast');return {operation32:summary.operation32,state:'unknown'}},async reconcileFollowerSignedAttempt(){events.push('reconcile');return {operation32:summary.operation32,state:'unknown'}}};
 const ports:any={async refreshFollowerFunding(){events.push('refresh')},async completeFollowerC1Reservation(){events.push('native-reserved')},async completeFollowerSignedDeposit(){events.push('native-signed')}};
 const deps={swapApprovalDescription,TakerWatchReviewPending,current,s,api:{captureAuthenticatedBackend:()=>authReview?.capture()},p:{amount_to:'1000',amount_from:'50'},amount:(v:string)=>v,managed:{async close(){events.push('owner-close')}},walletKeystore:{async beginPrivacySpend(_wallet:unknown,asset:string){assert.equal(asset,'wow');events.push('enter');return admission}},WalletKeystore:{privacySpendGateFor:(_wallet:unknown,asset:string)=>{assert.equal(asset,'wow');return gate}},createNativeFollowerWowFundingBinding(){events.push('binding');return{}},...Object.fromEntries(Object.keys(ports).map(name=>[name,(...args:unknown[])=>ports[name](...args)])),foreground(){},confirmTradeStage:async(label:string,_session:unknown,description?:string)=>{prompts.push(label);authReview?.review?.(label,description)},authorizeOperation:async(_op:string,_wallet:unknown,label:string)=>{passwordChecks.push(label)},clock:()=>wall,performance:{now:()=>100},recoveryClaims:new WeakMap(),ProtocolOwnerRefusal,fail(cause:string){throw new ProtocolOwnerRefusal(cause as never)},throwFollowerFailure(primary:unknown,cleanup:readonly unknown[],stopped=false){failures.push({primary,cleanup});throw new ProtocolOwnerRefusal(stopped?'deposit-preparation-stopped':'artifact')}};
 if(authReview?.renderDialog){
  const dialog=source.statements.find((node):node is ts.FunctionDeclaration=>ts.isFunctionDeclaration(node)&&node.name?.text==='confirmTradeStage')!;
  const compiled=ts.transpileModule(dialog.getText(source),{fileName:'dialog.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,jsxFactory:'h'}}).outputText;
  deps.confirmTradeStage=new Function('h','render','foreground',`let promptOpen=false;${compiled};return confirmTradeStage;`)(h,render,()=>{});
 }
 const api=new Function('deps',`const{${Object.keys(deps).join(',')}}=deps;${js};return {prepareWowDeposit,broadcastWowDeposit,reconcileWowDeposit,recoveryAction}`)(deps);
 return {api,current,prompts,passwordChecks,admission,gate,ports,events,failures,abort,tracked,keystore:deps.walletKeystore,advance(){wall+=30001}};
}
test('a fresh offer watch approval only covers its own authenticated recovery registration',async()=>{
 const run = async (mode:'same'|'changed-offer'|'changed-session'|'changed-auth'|'during-register'|'historical')=>{
  const f=await followerWowControllerModel();
  let authenticated=true, sent=0;
  f.current.offerDigest32='ab'.repeat(32);f.current.ownerSession32='cd'.repeat(32);
  if(mode!=='historical')f.current.watchConsent={offerDigest32:f.current.offerDigest32,
   ownerSession32:f.current.ownerSession32,backend:{url:'https://selected.example/api',sameDestination:()=>true,current:()=>authenticated}};
  // Matching interest in an offer only records consent. Registration occurs inside native preparation.
  assert.equal(sent,0);
  if(mode==='changed-offer')f.current.offerDigest32='ef'.repeat(32);
  if(mode==='changed-session')f.current.ownerSession32='12'.repeat(32);
  if(mode==='changed-auth')authenticated=false;
  const action=f.api.recoveryAction('prepare-recovery','Prepare recovery',async()=>{
   if(mode==='during-register')authenticated=false;
   // The real bounded watch writer invokes this same original action authority immediately before fetch.
   f.current.recoveryAction.assertCurrent();sent++;
  });
  if(mode==='same'||mode==='historical'){
   await action;assert.equal(sent,1);
   assert.deepEqual(f.prompts,mode==='historical'?['Prepare recovery']:[]);
   assert.deepEqual(f.passwordChecks,['Prepare recovery']);
  }else{
   await assert.rejects(action);assert.equal(sent,0);
  }
 };
 for(const mode of ['same','changed-offer','changed-session','changed-auth','during-register','historical'] as const)await run(mode);
});
test('same-offer credential refresh requires explicit current-session approval before any watch write',async()=>{
 const url='https://selected.example/api';
 let accepted=false, issued=0, permitted=true, writes=0, destination=true;
 const refreshed={url,sameDestination:()=>destination,current:()=>permitted&&destination};
 const f=await followerWowControllerModel({
  capture(){issued++;return permitted?refreshed:null},
  review(label){assert.equal(label,'Review swap deposit access');if(!accepted)throw new Error('declined');},
 });
 f.current.offerDigest32='ab'.repeat(32);f.current.ownerSession32='cd'.repeat(32);
 f.current.watchConsent={offerDigest32:f.current.offerDigest32,ownerSession32:f.current.ownerSession32,
  backend:{url,sameDestination:()=>destination,current:()=>false}};
 const register=()=>f.api.recoveryAction('prepare-recovery','Prepare recovery',async()=>{
  f.current.recoveryAction.assertCurrent();writes++;
 });
 permitted=false;await assert.rejects(register());
 assert.deepEqual(f.prompts,[]);assert.equal(writes,0);
 permitted=true;await assert.rejects(register());
 assert.deepEqual(f.prompts,['Review swap deposit access']);assert.equal(writes,0);
 assert.ok(!f.events.includes('owner-close'));
 accepted=true;await register();
 assert.equal(writes,1);assert.equal(issued,3);assert.equal(f.current.watchConsent.backend,refreshed);
 assert.deepEqual(f.passwordChecks,['Prepare recovery']);
 destination=false;await assert.rejects(register());assert.equal(writes,1);assert.equal(issued,3);
});
test('approved funding covers the exact signed broadcast and preserves the wallet password policy',async()=>{
 const f=await followerWowControllerModel();
 await f.api.prepareWowDeposit(true);
 await f.api.broadcastWowDeposit();
 assert.deepEqual(f.prompts,['Approve funding and claim']);
 assert.equal(f.passwordChecks.length,2);
 assert.equal(f.current.approvedFunding.operation32,f.current.wowDepositOperation32);
 const changed=await followerWowControllerModel();
 await changed.api.prepareWowDeposit(true);
 changed.current.recoveryTerms = {...changed.current.recoveryTerms,maxFee:'200'};
 await assert.rejects(changed.api.broadcastWowDeposit());
 assert.equal(changed.events.includes('broadcast'),false);
 const g=await followerWowControllerModel();
 await g.api.prepareWowDeposit();
 await g.api.broadcastWowDeposit();
 assert.equal(g.prompts.length,2,'manual signing grants no later action');
});

test('an expired preparation keeps the reservation and never broadcasts or authorizes another signature',async()=>{
 const f=await followerWowControllerModel();
 f.ports.completeFollowerC1Reservation=async()=>{f.advance();f.current.recoveryAction.assertCurrent();};
 await assert.rejects(f.api.prepareWowDeposit(true),(error:any)=>error.cause==='deposit-preparation-stopped');
 assert.ok(f.current.wowDepositOperation32);
 assert.equal(f.current.wowDepositSigned,undefined);
 assert.equal(f.current.approvedFunding,undefined);
 await assert.rejects(f.api.prepareWowDeposit());
 await assert.rejects(f.api.broadcastWowDeposit());
 assert.equal(f.events.filter(x=>x==='reserve').length,1);
 assert.ok(!f.events.includes('sign')&&!f.events.includes('broadcast'));
 assert.ok(f.events.includes('close')&&f.events.includes('owner-close'));
});

test('a signed ledger row without native acknowledgment cannot trigger funding or broadcast again',async()=>{
 const f=await followerWowControllerModel();
 f.ports.completeFollowerSignedDeposit=async()=>{throw Error('modeled native readback refusal');};
 await assert.rejects(f.api.prepareWowDeposit(true),(error:any)=>error.cause==='deposit-preparation-stopped');
 assert.equal(f.current.approvedFunding,undefined);
 await assert.rejects(f.api.prepareWowDeposit());
 await assert.rejects(f.api.broadcastWowDeposit());
 assert.equal(f.events.filter(x=>x==='sign').length,1);
 assert.equal(f.events.filter(x=>x==='reserve').length,1);
 assert.ok(!f.events.includes('broadcast'));
});
test('fixed follower controller prepares Signed only after native reservation and Signed ACK, then closes admission',async()=>{
 const f=await followerWowControllerModel();const signed=await f.api.prepareWowDeposit();assert.equal(signed.phase,'Signed');
 assert.deepEqual(f.events,['refresh','enter','binding','reserve','native-reserved','sign','native-signed','close']);
 assert.equal(f.current.wowDepositOperation32,signed.operation32);assert.equal(f.current.busy,false);
 await assert.rejects(f.api.prepareWowDeposit());assert.equal(f.events.filter(x=>x==='reserve').length,1);
});
test('fixed follower controller awaits native reservation before signing and preserves first failure through failed admission close',async()=>{
 const f=await followerWowControllerModel();let release!:()=>void;const held=new Promise<void>(yes=>release=yes);
 f.ports.completeFollowerC1Reservation=async()=>{f.events.push('native-held');await held;throw undefined};f.admission.close=async()=>{f.events.push('close');throw false};
 const pending=f.api.prepareWowDeposit();void pending.catch(()=>{});await new Promise<void>(yes=>setImmediate(yes));
 assert.ok(!f.events.includes('sign'));assert.ok(!f.events.includes('close'));release();await assert.rejects(pending);
 assert.equal(f.failures[0]?.primary,undefined);assert.deepEqual(f.failures[0]?.cleanup,[false]);assert.ok(f.events.includes('close'));
});
test('deposit dialogs distinguish local signing, network submission and a read-only outcome check',async()=>{
 const f=await followerWowControllerModel({capture:()=>null,renderDialog:true});
 for(const [method,expected] of [
  ['prepareWowDeposit',/Sign the WOW swap deposit on this device/],
  ['broadcastWowDeposit',/Send the signed deposit to the WOW network.*locks your WOW/],
  ['reconcileWowDeposit',/Look up the existing WOW deposit.*will not submit it again/],
 ] as const){
  const pending=f.api[method]();await new Promise<void>(yes=>setImmediate(yes));
  const approve=byTestId(body,'protocol-stage-confirm');assert.ok(approve);
  assert.match(body.textContent,expected);assert.doesNotMatch(body.textContent,/No funds move/);
  click(approve);await pending;
 }
});
test('fixed follower broadcast resumes only its retained operation once and later reconciliation never calls broadcast',async()=>{
 const f=await followerWowControllerModel();f.current.wowDepositOperation32='11'.repeat(32);f.current.wowDepositSigned=true;
 const first=await f.api.broadcastWowDeposit();assert.equal(first.state,'unknown');await assert.rejects(f.api.broadcastWowDeposit());
 await f.api.reconcileWowDeposit();assert.deepEqual(f.events,['refresh','enter','binding','resume','broadcast','close','refresh','enter','binding','resume','reconcile','close']);
 assert.ok(!f.events.includes('reserve'));assert.ok(!f.events.includes('sign'));
});
test('follower admission close finishes before successful controller exposure',async()=>{
 const f=await followerWowControllerModel();let release!:()=>void;const hold=new Promise<void>(yes=>release=yes);let returned=false;
 f.admission.close=async()=>{f.events.push('held-close');await hold};const pending=f.api.prepareWowDeposit();void pending.then(()=>returned=true);
 await new Promise<void>(yes=>setImmediate(yes));assert.equal(returned,false);assert.ok(f.events.includes('native-signed'));release();await pending;assert.equal(returned,true);
});


test('actual follower file replacement joins the old verified file before creating the Signed archive',async()=>{
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let method:ts.MethodDeclaration|undefined;
 const visit=(node:ts.Node)=>{if(ts.isMethodDeclaration(node)&&node.name.getText(source)==='prepareRecoveryBackupFile')method=node;ts.forEachChild(node,visit)};visit(source);assert(method);
 const js=ts.transpileModule('const handle={'+method.getText(source)+'};return handle',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const old={},fresh={},current:any={sibling:{},recoveryHost:{},recoveryFile:old},events:string[]=[];let release!:()=>void;
 const held=new Promise<void>(yes=>release=yes);
 const factory=new Function('current','recoveryAction','followerRecoveryBackupFileView','closeFollowerRecoveryBackupFile','prepareFollowerRecoveryBackupFile','fail',js);
 const handle=factory(current,(_kind:string,_label:string,work:()=>Promise<void>)=>work(),()=>({phase:'verified'}),async(ref:object)=>{assert.equal(ref,old);events.push('close');await held},async()=>{events.push('create');return fresh},()=>{throw new Error('refused')});
 const pending=handle.prepareRecoveryBackupFile();await Promise.resolve();assert.deepEqual(events,['close']);assert.equal(current.recoveryFile,old);
 release();await pending;assert.deepEqual(events,['close','create']);assert.equal(current.recoveryFile,fresh);
});


test('late follower WOW admission is owned before acquisition and expired original action closes it before any reservation',async()=>{
 const f=await followerWowControllerModel();let release!:()=>void;const held=new Promise<void>(yes=>release=yes);
 f.keystore.beginPrivacySpend=async()=>{f.events.push('held-enter');assert.equal(f.tracked.size,1);await held;return f.admission};
 const pending=f.api.prepareWowDeposit();void pending.catch(()=>{});await new Promise<void>(yes=>setImmediate(yes));
 assert.equal(f.tracked.size,1);f.advance();release();await assert.rejects(pending);
 assert.ok(f.events.includes('close'));assert.ok(!f.events.includes('binding'));assert.ok(!f.events.includes('reserve'));assert.equal(f.tracked.size,0);
});


/** Actual controller action bodies and methods with modeled private Core ports. */
async function followerEconomicControllerModel(){
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=['recoveryAction','economicAction','plain','followerJson','followerWire','followerHex'],selected:ts.FunctionDeclaration[]=[],methods:ts.MethodDeclaration[]=[];
 const actions=new Map([['observeDeposit','observe-deposit'],['prepareClaim','prepare-claim'],['prepareSwipe','prepare-swipe'],['prepareSweep','prepare-sweep'],['signSweep','sign-sweep'],['dispatchClaim','dispatch-claim'],['dispatchSwipe','dispatch-swipe'],['dispatchWowSweep','dispatch-wow-sweep']]);
 const visit=(node:ts.Node)=>{if(ts.isFunctionDeclaration(node)&&names.includes(node.name?.text??''))selected.push(node);if(ts.isMethodDeclaration(node)&&actions.has(node.name.getText(source)))methods.push(node);ts.forEachChild(node,visit)};visit(source);
 for(const name of names)assert(selected.some(node=>node.name?.text===name));for(const name of actions.keys())assert(methods.some(node=>node.name.getText(source)===name));
 const js=ts.transpileModule(selected.map(node=>node.getText(source)).join('\n')+';const handle={'+methods.map(node=>node.getText(source)).join(',')+'};return handle;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const {nativeFollowerRecoveryMetadata}=await import('../../../../core/src/swaps/basicswap/follower-backup');
 const events:string[]=[],abort=new AbortController(),scope={signal:abort.signal,assertCurrent(){if(abort.signal.aborted)throw new ProtocolOwnerRefusal('canceled')}};let wall=900000,mono=100,live=true;
 const current:any={initialActive:true,sibling:{},recoveryHost:{},recoveryTerms:{},descriptor:{walletScope32:'11'.repeat(32)},protocolSession32:'22'.repeat(32),busy:false};
 const s:any={pair:{utxo:'ltc',privacy:'wow'},wallet:{},deadline:100000,controller:abort,foregroundEpoch:{resume(){},capture:()=>scope},async drain(){events.push('drain')},checkOwner(){scope.assertCurrent();if(!live)throw new ProtocolOwnerRefusal('wallet')},endStage(){}};
 const metadata:any={schema:1,kind:'follower-recovery',wallet32:current.descriptor.walletScope32,session32:current.protocolSession32,v4Revision:'1',revision:'2',c1:{operation32:'33'.repeat(32),planDigest32:'44'.repeat(32),purposeDigest32:'55'.repeat(32)},signedDeposit:{transaction32:'66'.repeat(32),wireDigest32:'77'.repeat(32)}};
 for(const field of ['graph32','source32','artifact32','v4Digest32','msg4Receipt32','baseCapsuleDigest32','checkpointDigest32','policyDigest32','watchReceiptDigest32','targetDigest32','originalLtcProof32'])metadata[field]='88'.repeat(32);
 const captures:Array<{action:string;frame:Uint8Array|undefined;retained:Uint8Array|undefined;reference:object;preview:any}>=[],executions:object[]=[];
 const ports={async confirm(){events.push('confirm')},async authorize(){events.push('authorize')},capture(host:object,action:string,frame?:Uint8Array){assert.equal(host,current.sibling);assert.equal(current.busy,false);events.push('capture:'+action);const row={action,frame,retained:frame?new Uint8Array(frame):undefined,reference:{},preview:{wireDigest32:'99'.repeat(32),localId:'aa'.repeat(32)}};captures.push(row);return row},async execute(host:object,ref:object){assert.equal(host,current.sibling);const row=captures.find(row=>row.reference===ref);assert(row);assert.equal(current.recoveryAction.kind,row.action);current.recoveryAction.assertCurrent();events.push('execute:'+row.action);executions.push(ref);return row.action.startsWith('dispatch-')?JSON.stringify({schema:1,kind:row.action.slice('dispatch-'.length),wireDigest32:row.preview.wireDigest32,localId:row.preview.localId,outcome:'unknown',metadataJson:JSON.stringify(metadata)}):JSON.stringify(metadata)}};
 const deps={swapApprovalDescription,current,s,managed:{async close(){events.push('close')}},foreground(){},confirmTradeStage:(..._args:unknown[])=>ports.confirm(),authorizeOperation:(..._args:unknown[])=>ports.authorize(),clock:()=>wall,performance:{now:()=>mono},recoveryClaims:new WeakMap(),followerStages:new WeakMap(),encoder:new TextEncoder(),nativeFollowerRecoveryMetadata,captureFollowerRecoveryAction:(host:object,action:string,frame?:Uint8Array)=>ports.capture(host,action,frame),executeFollowerRecoveryAction:(host:object,ref:object)=>ports.execute(host,ref),ProtocolOwnerRefusal,fail(cause:string){throw new ProtocolOwnerRefusal(cause as never)},throwFollowerFailure(primary:unknown,cleanup:unknown[]){if(cleanup.length)throw new AggregateError([primary,...cleanup]);throw primary}};
 const handle=new Function('deps',`const{${Object.keys(deps).join(',')}}=deps;${js}`)(deps);
 return {handle,actions,current,events,ports,metadata,captures,executions,abort,revoke(){live=false},advance(){wall+=30001;mono+=30001}};
}
test('follower economic methods capture native facts before consent and use the exact private action reference',async()=>{
 const f=await followerEconomicControllerModel();
 for(const [method,action]of f.actions){
  const result=await f.handle[method](...(method==='prepareClaim'?[new Uint8Array([1,2,3])]:[]));
  const captured=f.captures.at(-1)!;assert.equal(captured.action,action);assert.equal(f.executions.at(-1),captured.reference);
  assert.equal(result.metadata.wallet32,f.current.descriptor.walletScope32);assert(Object.isFrozen(result)&&Object.isFrozen(result.metadata));
  if(action.startsWith('dispatch-')){assert.equal(result.effect.kind,action.slice('dispatch-'.length));assert.equal(result.effect.outcome,'unknown');assert(Object.isFrozen(result.effect))}else assert.equal(result.effect,null);
  if(captured.frame){assert(captured.frame.every(value=>value===0));assert.deepEqual([...captured.retained!],[1,2,3])}
  assert.equal(f.current.busy,false);assert.equal(f.current.recoveryAction,undefined);
 }
 assert.equal(f.events.filter(event=>event==='authorize').length,[...f.actions.values()].filter(action=>action!=='observe-deposit').length);
 assert.equal(f.events.filter(event=>event==='confirm').length,[...f.actions.values()].filter(action=>action!=='observe-deposit').length);
});
test('deposit monitoring keeps foreground and original action checks without prompting for a send',async()=>{
 const f=await followerEconomicControllerModel();await f.handle.observeDeposit();assert.deepEqual(f.events,['capture:observe-deposit','drain','execute:observe-deposit']);
 const g=await followerEconomicControllerModel();g.revoke();await assert.rejects(g.handle.observeDeposit(),check('wallet'));assert.equal(g.executions.length,0);assert(!g.events.includes('authorize'));
});
test('economic consent cannot revive an expired original owner or allocate another private action',async()=>{
 for(const mode of ['revoked','cancelled']){
  const f=await followerEconomicControllerModel();let release!:()=>void;const held=new Promise<void>(yes=>release=yes);f.ports.confirm=async()=>{f.events.push('confirm-held');await held};
  const pending=f.handle.prepareClaim(new Uint8Array([4,5]));void pending.catch(()=>{});await new Promise<void>(yes=>setImmediate(yes));
  await assert.rejects(f.handle.prepareSwipe());assert.equal(f.captures.length,1);
  if(mode==='revoked')f.revoke();else f.abort.abort();release();await assert.rejects(pending);
  assert.equal(f.executions.length,0);assert.equal(f.current.recoveryAction,undefined);assert.equal(f.current.busy,false);assert(f.events.includes('close'));
 }
});
test('late native economic completion is rejected at the original30-second boundary',async()=>{
 const f=await followerEconomicControllerModel(),execute=f.ports.execute;let release!:()=>void;const held=new Promise<void>(yes=>release=yes);
 f.ports.execute=async(host,ref)=>{const result=await execute(host,ref);await held;return result};
 const pending=f.handle.signSweep();void pending.catch(()=>{});await new Promise<void>(yes=>setImmediate(yes));f.advance();release();await assert.rejects(pending,check('clock'));
 assert.equal(f.executions.length,1);assert.equal(f.current.recoveryAction,undefined);assert(f.events.includes('close'));
});
test('economic result projection refuses mismatched wallet, session and dispatch identity or outcome',async()=>{
 for(const mode of ['wallet','session','wire','local','kind','outcome']){
  const f=await followerEconomicControllerModel(),execute=f.ports.execute;
  f.ports.execute=async(host,ref)=>{const raw=await execute(host,ref),row=JSON.parse(raw);if(mode==='wallet'||mode==='session'){const metadata=JSON.parse(row.metadataJson);metadata[mode+'32']='bb'.repeat(32);row.metadataJson=JSON.stringify(metadata)}else row[mode==='wire'?'wireDigest32':mode==='local'?'localId':mode]=mode==='kind'?'other':mode==='outcome'?'success':'bb'.repeat(32);return JSON.stringify(row)};
  await assert.rejects(f.handle.dispatchClaim(),check('artifact'));assert(f.events.includes('close'));assert.equal(f.current.busy,false);
 }
});
test('claim capture rejects shared memory and owns its copied frame before an asynchronous consent',async()=>{
 const f=await followerEconomicControllerModel();await assert.rejects(f.handle.prepareClaim(new Uint8Array(new SharedArrayBuffer(2))),check('arguments'));assert.equal(f.captures.length,0);
 let release!:()=>void;const held=new Promise<void>(yes=>release=yes);f.ports.confirm=async()=>{await held};const input=new Uint8Array([5,6]);const task=f.handle.prepareClaim(input);input.fill(9);await new Promise<void>(yes=>setImmediate(yes));
 assert.deepEqual([...f.captures[0]!.retained!],[5,6]);assert(f.captures[0]!.frame!.every(value=>value===0));release();await task;
});

test('fresh follower qualification maker binds purpose, custody, fixed terms and the original48-hour window',async()=>{
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='createSyntheticFollowerFundingQualificationMaker');assert.ok(node);
 const body=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace('export async function','async function');
 const now=2000000000,creation={},wallet={sessionExpiresAtMs:(now+172860)*1000},config={purpose:'synthetic-native-follower-funding',origin:'http://127.0.0.1:9000'},relay=config.origin.replace('http:','ws:')+'/relay',sentinel={};let forwarded=0;
 const invoke=new Function('currentNativeLeaderFundingQualification','walletKeystore','WalletKeystore','proposal','clock','api','fail','createNativeMakerOwned',body+';return createSyntheticFollowerFundingQualificationMaker;')(()=>config,{getUnlocked:()=>wallet},{assertSyntheticLeaderCreation:(value:unknown)=>{if(value!==creation)throw sentinel;}},(value:unknown)=>value,()=>now*1000,{getBaseUrl:()=>config.origin+'/api/v1',getWalletApiStyle:()=>'namespaced'},(cause:string)=>{throw new ProtocolOwnerRefusal(cause as never);},(...args:unknown[])=>{assert.equal(args[4],creation);forwarded++;return sentinel;});
 const fixed={...p(),protocol_version:'8',lock_value:'172800',deadline:String(now+172800)};
 assert.equal(await invoke(creation,fixed,[relay],'03'+'11'.repeat(32),new AbortController().signal),sentinel);assert.equal(forwarded,1);
 for(const bad of [{...fixed,time_valid:'1200'},{...fixed,amount_from:'2'},{...fixed,deadline:String(now+172739)},{...fixed,deadline:String(now+172801)},{...fixed,message_nets:'caller'}])await assert.rejects(invoke(creation,bad,[relay],'03'+'11'.repeat(32),new AbortController().signal));
 await assert.rejects(invoke({},fixed,[relay],'03'+'11'.repeat(32),new AbortController().signal),error=>error===sentinel);
 config.purpose='synthetic-native-leader-postsign';await assert.rejects(invoke(creation,fixed,[relay],'03'+'11'.repeat(32),new AbortController().signal));assert.equal(forwarded,1);
});


test('fixed desktop password continuation selects native capture and joins late enrollment retirement',async()=>{
 let release!:()=>void;const retirement=new Promise<void>(yes=>{release=yes;}),f=await firstPasswordLifetimeModel('desktop',retirement);
 const work=f.run();const failed=assert.rejects(work,error=>error===false);await f.entered;
 const verify=f.start();const verificationFailed=assert.rejects(verify);f.cancel(false);f.finish({});
 let done=false;void failed.then(()=>{done=true;});await new Promise<void>(yes=>setImmediate(yes));
 assert.deepEqual(f.captures,['desktop']);assert(f.revoked()>0);assert.equal(done,false);
 release();await Promise.all([failed,verificationFailed]);
});

test('settlement qualification requires its own purpose, fresh custody, fixed terms and exact selected loopback services',async()=>{
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='createSyntheticSettlementQualificationJournal');assert.ok(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace('export async function','async function');
 const now=2000000000,creation={},wallet={sessionExpiresAtMs:(now+7200)*1000},configuration={purpose:'synthetic-native-settlement-wallet',origin:'http://127.0.0.1:39572'},relay=configuration.origin.replace('http:','ws:')+'/relay';
 let base=configuration.origin+'/api/v1',forwarded=0,closed=false,suspends=0,resumes=0,drained=false;const session={checkOwner(){if(closed)throw Error('Closed owner');},foregroundEpoch:{suspend(){suspends++;},resume(){resumes++;}},async drain(){drained=true;}};
 const invoke=new Function('currentNativeLeaderFundingQualification','walletKeystore','WalletKeystore','proposal','clock','api','fail','createJournal','foreground',code+';return createSyntheticSettlementQualificationJournal;')(()=>configuration,{getUnlocked:()=>wallet},{assertSyntheticLeaderCreation:(value:unknown)=>{if(value!==creation)throw Error('Unbranded custody');}},(value:unknown)=>value,()=>now*1000,{getBaseUrl:()=>base,getWalletApiStyle:()=>'namespaced'},(cause:string)=>{throw new ProtocolOwnerRefusal(cause as never);},async(...args:any[])=>{assert.equal(args[1],true);assert.equal(args[5].creation,creation);args[5].opened(session);forwarded++;return {close(){closed=true;}};},()=>{});
 const fixed={...p(),protocol_version:'8',lock_value:'172800',deadline:String(now+7200)},signal=new AbortController().signal;
 for(const purpose of ['synthetic-native-leader-postsign','synthetic-native-follower-funding']){configuration.purpose=purpose;await assert.rejects(invoke(creation,fixed,[relay],signal));}
 configuration.purpose='synthetic-native-settlement-wallet';
 await assert.rejects(invoke({},fixed,[relay],signal));
 for(const bad of [{...fixed,amount_from:'2'},{...fixed,time_valid:'1200'},{...fixed,lock_value:'7680'},{...fixed,deadline:String(now+7201)},{...fixed,deadline:String(now+599)},{...fixed,message_nets:'caller'}])await assert.rejects(invoke(creation,bad,[relay],signal));
 for(const url of ['https://backend.example.invalid/api/v1','http://127.0.0.1:39573/api/v1']){base=url;await assert.rejects(invoke(creation,fixed,[relay],signal));}base=configuration.origin+'/api/v1';
 for(const relays of [[],[relay,relay],['wss://relay.example.invalid'],[relay.replace('39572','39573')]])await assert.rejects(invoke(creation,fixed,relays,signal));
 const canceled=new AbortController();canceled.abort();await assert.rejects(invoke(creation,fixed,[relay],canceled.signal));assert.equal(forwarded,0);
 const handle=await invoke(creation,fixed,[relay],signal);assert.equal(forwarded,1);assert.throws(()=>handle.resumeForeground());
 const first=handle.suspendForeground();assert.equal(handle.suspendForeground(),first);await first;assert.equal(suspends,1);assert.equal(drained,true);handle.resumeForeground();assert.equal(resumes,1);
 handle.close();assert.throws(()=>handle.suspendForeground());
});

test('cancel during synthetic settlement suspension joins native retirement and cannot resume the owner',async()=>{
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const code=ts.transpileModule(['manage','createSyntheticSettlementQualificationJournal'].map(name=>{const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert.ok(node);return node.getText(tree).replace(/^export /,'');}).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const now=2000000000,creation={},wallet={},config={purpose:'synthetic-native-settlement-wallet',origin:'http://127.0.0.1:39572'},cancel=new AbortController(),controller=new AbortController();let release!:()=>void,closed=0,freed=0,resumed=0;
 const drain=new Promise<void>(resolve=>{release=resolve;}),session={controller,foregroundEpoch:{suspend(){},resume(){resumed++;}},checkOwner(){if(controller.signal.aborted)throw new ProtocolOwnerRefusal('canceled');},dispose(){controller.abort();},drain:()=>drain};
 const values={currentNativeLeaderFundingQualification:()=>config,walletKeystore:{getUnlocked:()=>wallet},WalletKeystore:{assertSyntheticLeaderCreation(reference:unknown){assert.equal(reference,creation);}},proposal:(value:unknown)=>value,clock:()=>now*1000,api:{getBaseUrl:()=>config.origin+'/api/v1',getWalletApiStyle:()=>'namespaced'},fail:(cause:string)=>{throw new ProtocolOwnerRefusal(cause as never);},foreground:()=>{},firstMakerCases:new WeakMap(),ProtocolOwnerRefusal};
 const actual=new Function(...Object.keys(values),code+';return {manage,createSyntheticSettlementQualificationJournal};')(...Object.values(values));
 // Use the actual manager and the same cancellation binding as createJournal.
 const open=async(...args:any[])=>{cancel.signal.addEventListener('abort',()=>session.dispose(),{once:true});const life=actual.manage({async close(){closed++;},free(){freed++;}},session);args[5].opened(session);return {close:life.close};};
 const invoke=new Function(...Object.keys(values),'createJournal',code+';return createSyntheticSettlementQualificationJournal;')(...Object.values(values),open);
 const handle=await invoke(creation,{...p(),protocol_version:'8',lock_value:'172800',deadline:String(now+7200)},[config.origin.replace('http:','ws:')+'/relay'],cancel.signal);
 const suspended=handle.suspendForeground(),refused=assert.rejects(suspended);cancel.abort();let retired=false;const closing=handle.close().then(()=>{retired=true;});
 await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(closed,1);assert.equal(freed,0);assert.equal(retired,false);assert.throws(()=>handle.resumeForeground());
 release();await Promise.all([refused,closing]);assert.equal(freed,1);assert.equal(retired,true);assert.equal(resumed,0);await handle.close();assert.equal(freed,1);
});


test('reverse leader tail preserves fixed native leader and catalog causes after awaited retirement',async()=>{
 const text=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=['plain','refusal','makerPolicyFailure','followerRefusal','throwReverseLeaderFailure'];
 const declarations=names.map(name=>{const node=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(node);return node.getText(ast);});
 const nativeClass=ast.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='NativeFollowerRefusal');assert(nativeClass);
 let causes:ts.VariableDeclaration|undefined,owned:ts.VariableDeclaration|undefined;
 for(const node of ast.statements)if(ts.isVariableStatement(node))for(const declaration of node.declarationList.declarations)if(declaration.name.getText(ast)==='followerNativeCauses')causes=declaration;
 const continuation=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='reverseLeaderContinuation');assert(continuation);
 const visit=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='failOwned')owned=node;ts.forEachChild(node,visit);};visit(continuation);assert(causes&&owned?.initializer);
 const source=`const MAX_U64=(1n<<64n)-1n,followerFailures=new WeakMap();const ${causes.getText(ast)};${nativeClass.getText(ast)};${declarations.join('\n')}
 return {async run(primary,retireParent){const failOwned=${owned.initializer.getText(ast)};return failOwned(primary);},record:error=>followerFailures.get(error)};`;
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {NativeMakerSettlementPolicyRefusal}=await import('../native-maker-settlement-policy'),{NativeSwapForegroundRefusal}=await import('../native-swap-foreground');
 const deps={ProtocolOwnerRefusal,NativeMakerSettlementPolicyRefusal,NativeSwapForegroundRefusal,fail:(cause:string):never=>{throw new ProtocolOwnerRefusal(cause as never);}};
 const f=new Function('deps',`const{${Object.keys(deps).join(',')}}=deps;${js}`)(deps);
 const envelope=(cause:string)=>({schema:1,kind:'Refused',cause,operation:0n,notWritten:null});
 for(const cause of ['leader admission differs','leader preparation refused','catalog identity','catalog unknown','reverse connection delivery owner changed']){
  const primary=envelope(cause),cleanup=Error('Controlled cleanup failure');let release!:()=>void,finished=false;
  const terminal=new Promise<void>(resolve=>{release=resolve;});const pending=f.run(primary,async()=>{await terminal;throw cleanup;});
  const checked=assert.rejects(pending,(error:unknown)=>{assert(error instanceof ProtocolOwnerRefusal);assert.equal(error.storage?.cause,cause);assert.equal(f.record(error).primary,primary);assert.deepEqual(f.record(error).cleanup,[cleanup]);return true;});void checked.then(()=>{finished=true;});
  await Promise.resolve();assert.equal(finished,false);release();await checked;
 }
 let getters=0;
 for(const primary of [envelope('catalog PRIVATE_CANARY'),envelope('leader PRIVATE_CANARY'),envelope('reverse PRIVATE_CANARY'),{schema:1,kind:'Refused',get cause(){getters++;return 'catalog identity';},operation:0n,notWritten:null}]){
  await assert.rejects(f.run(primary,async()=>{}),(error:unknown)=>{assert(error instanceof ProtocolOwnerRefusal);assert.equal(error.storage,undefined);assert.ok(!error.message.includes('PRIVATE_CANARY'));assert.equal(f.record(error).primary,primary);return true;});
 }
 assert.equal(getters,0);
 const branded=new ProtocolOwnerRefusal('capability');await assert.rejects(f.run(branded,async()=>{}),error=>error===branded);
});

/** Actual ordinary maker publication and public export bodies with isolated fake native and relay seams. */
async function ordinaryMakerPublicModel(){
 const {createHash}=await import('node:crypto');
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=['captureOrdinaryMakerPublicOffer','retainOrdinaryMakerPublicOffer','exportOrdinaryMakerPublicOffer','makerIo'];
 const nodes=names.map(name=>{const node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node;});
 const code=ts.transpileModule(nodes.map(n=>ts.createPrinter().printNode(ts.EmitHint.Unspecified,n,source).replace(/^export /gm,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 let active=true,phase='awaiting-connect',busy=false,delivery:'submitted'|'unknown'='submitted',observed=false,hold:Promise<void>|undefined;
 const now=Math.floor(Date.now()/1000),controller=new AbortController(),wire=new Uint8Array([1,2,3]),event='1'.repeat(64);
 const sha256=(bytes:Uint8Array)=>new Uint8Array(createHash('sha256').update(bytes).digest()),bytesToHex=(bytes:Uint8Array)=>Buffer.from(bytes).toString('hex');
 const proposal={...p(),time_valid:'900',deadline:String(now+1000)},{deadline:_deadline,...terms}=proposal;
 const offer={schema:1,kind:'offer',digest32:bytesToHex(sha256(wire)),eventId32:event,offerId28:'2'.repeat(56),sender33:'03'+'3'.repeat(64),route32:'4'.repeat(64),validUntil:String(now+900),proposal:terms};
 const sourceValue={productWasmDigest32:'b'.repeat(64)},nativeSource={...sourceValue};
 const check=()=>{if(!active)throw new Error('source changed');return now;},scope={signal:controller.signal,assertCurrent:check};
 const session={controller,deadline:now+1000,checkOwner:check,foregroundEpoch:{assertCurrent:check,capture:()=>scope},trackTerminal(){}};
 const owner={initial:{},proposal,source:{value:sourceValue},check:check};
 const maker={view:()=>({phase,busy,foregroundSuspended:false,offerEvent:event,deliveries:observed?[{stage:'offer',eventId:event,outcome:delivery}]:[]})};
 const owners=new WeakMap<object,unknown>([[session,owner]]),sessions=new WeakMap<object,unknown>([[maker,session]]),publications=new WeakMap();
 class Relay{async publish(){return {eventId:event,outcome:delivery,relayAcknowledgements:delivery==='submitted'?1:0};}async close(){}}
 const fail=()=>{throw new Error('ordinary maker refused');};
 const values={ordinaryMakerOwners:owners,ordinaryMakerSessions:sessions,ordinaryMakerPublications:publications,firstMakerCases:new WeakMap(),firstMakerPublications:new WeakMap(),
  encoder:new TextEncoder(),sha256,bytesToHex,canonicalJson:JSON.stringify,fail,ProtocolOwnerRefusal:Error,NativeMakerRelay:Relay,assertMakerAccept:fail,
  checkFirstMakerCase:async()=>{},confirmTradeStage:async()=>{},authorizeSwapSettlement:async()=>{},clock:()=>Date.now(),
  inspectNativeFollowerOffer:async()=>{if(hold)await hold;check();return offer;},ordinaryPublicNativeSource:async()=>({source:nativeSource,assertCurrent:check})};
 const actual=new Function(...Object.keys(values),code+';return {captureOrdinaryMakerPublicOffer,retainOrdinaryMakerPublicOffer,exportOrdinaryMakerPublicOffer,makerIo};')(...Object.values(values));
 const frame={wire,eventId:event,expires:now+900,semanticDeadline:now+900};
 const publish=async()=>{const out=await actual.makerIo(session,{historyStart:now,take:()=>[frame]},['wss://relay.example.invalid/']).publish('offer');observed=true;return out;};
 return{actual,maker,session,frame,offer,owners,publications,nativeSource,publish,setDelivery(value:'submitted'|'unknown'){delivery=value;},setPhase(value:string){phase=value;},setBusy(value:boolean){busy=value;},revoke(){active=false;},hold(value:Promise<void>){hold=value;}};
}
test('actual ordinary maker publication exposes only a retained native-inspected submitted offer',async()=>{
 const f=await ordinaryMakerPublicModel();await assert.rejects(f.actual.exportOrdinaryMakerPublicOffer(f.maker));
 let touched=0;const foreign=new Proxy({},{get(){touched++;throw Error('foreign');}});await assert.rejects(f.actual.exportOrdinaryMakerPublicOffer(foreign));assert.equal(touched,0);
 await f.publish();assert(f.frame.wire.every(v=>v===0));const value=await f.actual.exportOrdinaryMakerPublicOffer(f.maker);
 assert.equal(value.offer.eventId32,f.offer.eventId32);assert(Object.isFrozen(value.offer)&&Object.isFrozen(value.offer.proposal));value.assertCurrent();
 f.setPhase('awaiting-bid');assert.throws(()=>value.assertCurrent());await assert.rejects(f.actual.exportOrdinaryMakerPublicOffer(f.maker));
});
test('ordinary maker unknown, mismatched, stale and foreign outcomes do not expose facts',async()=>{
 const unknown=await ordinaryMakerPublicModel();unknown.setDelivery('unknown');await unknown.publish();await assert.rejects(unknown.actual.exportOrdinaryMakerPublicOffer(unknown.maker));
 const changed=await ordinaryMakerPublicModel();changed.frame.eventId='5'.repeat(64);await assert.rejects(changed.publish());assert.equal(changed.publications.has(changed.session),false);
 const stale=await ordinaryMakerPublicModel();let finish!:()=>void;stale.hold(new Promise<void>(r=>{finish=r;}));const task=stale.publish(),caught=assert.rejects(task);await new Promise(r=>setTimeout(r,0));stale.revoke();finish();await caught;assert.equal(stale.publications.has(stale.session),false);
 const busy=await ordinaryMakerPublicModel();await busy.publish();const value=await busy.actual.exportOrdinaryMakerPublicOffer(busy.maker);busy.setBusy(true);assert.throws(()=>value.assertCurrent());
 const source=await ordinaryMakerPublicModel();await source.publish();source.nativeSource.productWasmDigest32='c'.repeat(64);await assert.rejects(source.actual.exportOrdinaryMakerPublicOffer(source.maker));
 const terms=await ordinaryMakerPublicModel();terms.offer.proposal.amount_from='102000';await assert.rejects(terms.publish());assert.equal(terms.publications.has(terms.session),false);
 const removed=await ordinaryMakerPublicModel();await removed.publish();const retained=await removed.actual.exportOrdinaryMakerPublicOffer(removed.maker);removed.owners.delete(removed.session);assert.throws(()=>retained.assertCurrent());
});

test('canceling a swap interrupts a queued privacy admission before another owner releases the lock', async () => {
 const f=await followerWowControllerModel();
 const name='follower privacy admission cancellation';
 let release!:()=>void, acquired!:()=>void;
 const held=new Promise<void>(yes=>release=yes), ready=new Promise<void>(yes=>acquired=yes);
 const blocker=navigator.locks.request(name,{mode:'exclusive'},async()=>{acquired();await held;});
 await ready;
 const queued=Promise.withResolvers<void>();
 f.keystore.beginPrivacySpend=async(_wallet:unknown,_asset:string,signal?:AbortSignal)=>{
  const waiter=navigator.locks.request(name,{signal},()=>f.admission);
  queued.resolve();
  return waiter;
 };
 const pending=f.api.prepareWowDeposit();
 const refused=assert.rejects(pending);
 try {
  await queued.promise;
  f.abort.abort();
  const outcome=await Promise.race([refused.then(()=> 'refused'),new Promise(resolve=>setImmediate(()=>resolve('still queued')))]);
  assert.equal(outcome,'refused');
  assert.ok(!f.events.includes('reserve'));
 } finally {
  release();await blocker;await refused;
 }
});
