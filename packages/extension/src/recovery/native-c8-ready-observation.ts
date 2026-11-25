/// <reference path="../popup/native-swap-product-config.d.ts" />
/** Standalone original-profile read. There is no popup, transport or restore entry. */
import { api, chainProviders, ChromeLocalStorage, SmirkUtxoProvider, WalletKeystore, readBackendConfig } from '@smirk/core';
import {walletWasmArtifactDigest} from '@smirk/wasm';
import {c8ReadyObservationAvailable,observeOriginalC8Ready} from '../../../core/dist/swaps/basicswap/native-c8-ready-observation.js';
import {configuration} from '@smirk/internal/native-swap-product-config';
import {ensureWasmInit} from '../popup/wasm-init';
import initializeProduct from '../popup/native-swap-product-loader';

type C8Input = { password: string; archive: string; requestIdentity: string; ownedInput: string };
type C8ReadyResult = Awaited<ReturnType<typeof observeOriginalC8Ready>>;
type C8Refusal = Readonly<{schema:1;kind:'private-c8-ready-observation-refused';stage:string;financialAuthority:false}>;
let attempted=false;
const refused=(stage:string):C8Refusal=>Object.freeze({schema:1,kind:'private-c8-ready-observation-refused',stage,financialAuthority:false});
function require(value:unknown):asserts value { if(!value)throw new Error('c8-diagnostic-page-refused'); }
function boundedBytes(value:unknown,max:number):Uint8Array{
 require(typeof value==='string'&&value.length>0&&value.length<=Math.ceil(max/3)*4);
 const decoded=Uint8Array.from(atob(value),char=>char.charCodeAt(0));
 require(decoded.length<=max);return decoded;
}
export async function runC8ReadyObservation(input:C8Input):Promise<C8ReadyResult|C8Refusal>{
 if(attempted)return refused('attempted');
 attempted=true;
 if(!c8ReadyObservationAvailable())return refused('closed');
 const controller=new AbortController(),revoke=()=>controller.abort();
 const url=location.href,current=()=>{
  controller.signal.throwIfAborted();
  require(location.href===url&&document.visibilityState==='visible'&&document.hasFocus());
 };
 const visibility=()=>{if(document.visibilityState!=='visible')revoke();};
 let archive:Uint8Array|undefined,requestIdentity:Uint8Array|undefined,ownedInput:Uint8Array|undefined;
 let owner:WalletKeystore|undefined,result:C8ReadyResult|C8Refusal|undefined;
 let stage='input',password='';
 try{
  require(url==='chrome-extension://'+chrome.runtime.id+'/recovery.html'&&configuration.enabled);
  current();
  const fields=Object.getOwnPropertyDescriptors(input);
  require(Reflect.ownKeys(input).length===4&&['password','archive','requestIdentity','ownedInput']
    .every(key=>fields[key]&&Object.hasOwn(fields[key]!,'value')));
  require(typeof input.password==='string'&&input.password.length>0&&input.password.length<=1024);
  password=input.password;
  archive=boundedBytes(input.archive,32*1024*1024);
  requestIdentity=boundedBytes(input.requestIdentity,4096);
  ownedInput=boundedBytes(input.ownedInput,4096);
  window.addEventListener('pagehide',revoke);window.addEventListener('blur',revoke);
  document.addEventListener('visibilitychange',visibility);
  stage='existing-wallet';
  const storage=new ChromeLocalStorage();
  owner=new WalletKeystore(storage);
  require((await owner.getState()).kind==='locked');current();
  const backend=await readBackendConfig(storage);current();
  require(backend?.url==='https://api.smirk.cash/api/v1'&&backend.apiStyle==='namespaced');
  api.setBaseUrl(backend.url);api.setWalletApiStyle(backend.apiStyle);
  chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));
  stage='initialize';
  await ensureWasmInit();current();require(walletWasmArtifactDigest().state==='ready');
  await initializeProduct();current();
  stage='unlock';
  const wallet=await owner.unlockForNative(password,owner.captureNativeUnlockAdmission(controller.signal));
  password='';current();
  stage='read-ready';
  result=await observeOriginalC8Ready(owner,wallet,{archive,requestIdentity,ownedInput,signal:controller.signal});current();
 }catch{
  result=refused(stage);
 }finally{
  password='';archive?.fill(0);requestIdentity?.fill(0);ownedInput?.fill(0);
  try{
   if(owner){await owner.lock();require((await owner.getState()).kind==='locked');}
  }catch{result=refused('relock');}
  document.removeEventListener('visibilitychange',visibility);
  window.removeEventListener('blur',revoke);window.removeEventListener('pagehide',revoke);
 }
 try{current();}catch{return refused('retired-owner');}
 return result??refused('unknown');
}
Object.defineProperty(window,'runC8ReadyObservation',{value:runC8ReadyObservation,configurable:false,writable:false});
