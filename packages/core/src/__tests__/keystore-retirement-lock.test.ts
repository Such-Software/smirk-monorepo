import test from 'node:test';
import assert from 'node:assert/strict';
import {locks} from 'node:worker_threads';
import {randomBytes} from 'node:crypto';
import {WalletKeystore} from '../keystore';
import {generateMnemonicPhrase} from '../hd';
import {ChromeLocalStorage} from '../state/platform';
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};};
async function setup(){
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');Object.defineProperty(globalThis,'navigator',{value:{locks},configurable:true});
 const values:Record<string,unknown>={},events={addListener(){},removeListener(){}};
 let onRead:(key:string)=>Promise<void>=async()=>{},onRemove:(key:string)=>Promise<void>=async()=>{};let writes=0,removals=0;
 const area={async get(key:string|null){if(key)await onRead(key);return key===null?structuredClone(values):Object.hasOwn(values,key)?{[key]:structuredClone(values[key])}:{};},async set(rows:Record<string,unknown>){Object.assign(values,structuredClone(rows));if(Object.hasOwn(rows,'smirk_keystore_v1'))writes++;},async remove(key:string){await onRemove(key);delete values[key];removals++;}};
 const first=new WalletKeystore(new ChromeLocalStorage({storage:{local:area,onChanged:events}})),second=new WalletKeystore(new ChromeLocalStorage({storage:{local:area,onChanged:events}}));
 const pwd=randomBytes(24).toString('hex'),next=randomBytes(24).toString('hex');await first.createWallet({mnemonic:generateMnemonicPhrase(),password:pwd,iterations:1000});values.walletState={encryptedSeed:'ab'.repeat(120),seedSalt:'cd'.repeat(16),derivationVersion:2};await second.unlock(pwd);
 return {first,second,pwd,next,values,get writes(){return writes;},get removals(){return removals;},read(fn:typeof onRead){onRead=fn;},remove(fn:typeof onRemove){onRemove=fn;},restore(){if(descriptor)Object.defineProperty(globalThis,'navigator',descriptor);else Reflect.deleteProperty(globalThis,'navigator');}};
}

test('real two-owner Web Locks exclude destroy while rotation is waiting on durable proof',async()=>{
 const f=await setup(),entered=deferred(),release=deferred();let holding=false;
 try{f.read(async key=>{if(key==='smirk_keystore_v1'&&f.writes>1&&!holding){holding=true;entered.resolve();await release.promise;}});
 const rotation=f.first.changePassword({currentPassword:f.pwd,newPassword:f.next,iterations:1000});await entered.promise;
 await assert.rejects(f.second.destroy(),/busy/);assert.equal(f.removals,0);assert.ok(Object.hasOwn(f.values,'smirk_keystore_v1'));assert.ok(Object.hasOwn(f.values.walletState as object,'encryptedSeed'));
 release.resolve();await rotation;assert.equal(Object.hasOwn(f.values.walletState as object,'encryptedSeed'),false);
 await f.second.destroy();assert.equal(Object.hasOwn(f.values,'smirk_keystore_v1'),false);assert.equal(f.removals,1);
 }finally{release.resolve();f.restore();}
});

test('destroy-first excludes stale rotation and leaves the legacy seed envelope untouched',async()=>{
 const f=await setup(),entered=deferred(),release=deferred();
 try{f.remove(async key=>{if(key==='smirk_keystore_v1'){entered.resolve();await release.promise;}});
 const destruction=f.second.destroy();await entered.promise;const before=f.writes;
 await assert.rejects(f.first.changePassword({currentPassword:f.pwd,newPassword:f.next,iterations:1000}),/busy/);assert.equal(f.writes,before);assert.ok(Object.hasOwn(f.values.walletState as object,'encryptedSeed'));
 release.resolve();await destruction;
 await assert.rejects(f.first.changePassword({currentPassword:f.pwd,newPassword:f.next,iterations:1000}),/No wallet/);assert.equal(f.writes,before);assert.ok(Object.hasOwn(f.values.walletState as object,'encryptedSeed'));
 }finally{release.resolve();f.restore();}
});
