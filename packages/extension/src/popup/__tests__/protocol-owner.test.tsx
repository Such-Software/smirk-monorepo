/** Real disposable wallet and foreground controller guards, no browser storage actor. */
import './_chrome-stub';
import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {initialize} from '@smirk/wasm';
import {generateMnemonicPhrase,api,writeBackendConfig} from '@smirk/core';
import {walletKeystore,storage} from '../singletons';
import {createOwnedFollower,inspectNativeFollowerOffer,claimFollowerOwner,claimFollowerStage,observeFollowerStage,claimFollowerSibling,claimHistoricalPrepared,openHistoricalPrepared,openNativeSettlement,createNativeMaker,createOwnedJournal,createTradeOwnedJournal,claimTradeStage,observeOwnedJournal,claimOwner,claimMessagingPreparation,claimLeaderPreparation,claimLeaderSibling,ProtocolOwnerRefusal} from '../protocol-owner';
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
   await assert.rejects(createOwnedFollower(new TextEncoder().encode('{}'),value as AbortSignal),check('arguments'));
 assert.equal(body.childNodes.length,0);
});
