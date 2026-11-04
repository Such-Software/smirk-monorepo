import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { WalletKeystore } from '../keystore';
import { ChromeLocalStorage, InMemoryStorage, capturedChromeLocalStorageMatches } from '../state/platform';
import { FirstNativeLeaderRefusal } from '../internal/native-first-leader-admission';
import { currentFirstDesktopLeaderAdmission, firstDesktopLeaderAdmission, firstDesktopLeaderRequiresLedger } from '../internal/native-first-desktop-leader-admission';

test('desktop source policy is closed before wallet storage password or platform work',async()=>{
  assert.equal(firstDesktopLeaderAdmission,null);assert.equal(firstDesktopLeaderRequiresLedger('1'.repeat(64)),false);
  assert.throws(currentFirstDesktopLeaderAdmission,error=>error instanceof FirstNativeLeaderRefusal&&error.cause==='closed');
  const owner=new WalletKeystore(new InMemoryStorage());let custody=0;
  owner.getUnlocked=()=>{custody++;throw Error('must not read custody');};
  owner.verifyPassword=async()=>{custody++;};
  await assert.rejects(owner.captureFirstDesktopLeaderEnrollment('',new AbortController().signal),error=>error instanceof FirstNativeLeaderRefusal&&error.cause==='closed');
  assert.equal(custody,0);
});

test('captured storage identity refuses copied properties and a second area or event bus',()=>{
  const area={async get(){return{};},async set(){},async remove(){}},events={addListener(){},removeListener(){}};
  const storage=new ChromeLocalStorage({storage:{local:area,onChanged:events}});
  assert(capturedChromeLocalStorageMatches(storage,area,events));
  assert.equal(capturedChromeLocalStorageMatches(Object.assign(Object.create(ChromeLocalStorage.prototype),storage),area,events),false);
  assert.equal(capturedChromeLocalStorageMatches(storage,{...area},events),false);
  assert.equal(capturedChromeLocalStorageMatches(storage,area,{...events}),false);
});

/** Execute the production methods with RAM-only custody and a private IPC stand-in. */
async function model(){
  const source=ts.createSourceFile('keystore.ts',await readFile(new URL('../keystore.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const declaration=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='WalletKeystore');assert(declaration&&ts.isClassDeclaration(declaration));
  const names=['captureFirstDesktopLeaderEnrollment','assertFirstNativeLeaderEnrollment','checkFirstNativeLeaderEnrollment','closeFirstNativeLeaderEnrollment','consumeFirstNativeLeaderInstallation','assertFirstNativeLeaderInstallation','completeFirstNativeLeaderInstallation','bindFirstNativeLeaderOriginal','claimFirstNativeLeaderHost','assertFirstNativeLeaderHost','consumeFirstNativeLeaderFunding','assertFirstNativeLeaderFunding'];
  const methods=names.map(name=>{const node=declaration.members.find(n=>n.name?.getText(source)===name);assert(node);return node.getText(source);}).join('\n').replace("await import('@smirk/internal/native-first-leader-platform')",'await desktopPlatform()');
  const functions=['revokeFirstNativeLeaderEnrollment','firstNativeLeaderCurrent'].map(name=>{const node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(source);}).join('\n');
  class Area {value={fingerprint:'1'.repeat(64),encrypted:'inert ciphertext'};listeners=new Set<(key:string)=>void>();subscribe(fn:(key:string)=>void){this.listeners.add(fn);return()=>{this.listeners.delete(fn);};}}
  const storage=new Area(),wallet={fingerprint:storage.value.fingerprint,sessionExpiresAtMs:50000};
  const digest=()=>bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(storage.value))));
  const policy={surface:'native-desktop-macos',walletFingerprint:wallet.fingerprint,encryptedHeaderDigest32:digest()};let selected=policy;
  let passwordHold:Promise<void>|undefined,beginHold:Promise<void>|undefined,checkHold:Promise<void>|undefined,closeHold:Promise<void>|undefined;
  let passwordEnter:(()=>void)|undefined,beginEnter:(()=>void)|undefined,checkEnter:(()=>void)|undefined;
  let failPassword=false,failClose=false,failCheck=false,wall=1000,mono=100;let beginAction:(()=>void)|undefined;
  const calls={password:0,begin:0,check:0,close:0},nativeRef=Object.freeze({}),owners=new WeakMap(),enrollments=new WeakMap(),wallets=new WeakMap(),attempts=new WeakSet();
  const platform={assertNativeFirstLeaderStorage(s:object){assert.equal(s,storage);},async beginNativeFirstLeaderEnrollment(binding:object){calls.begin++;assert.deepEqual(binding,{walletFingerprint:wallet.fingerprint,encryptedHeaderDigest:policy.encryptedHeaderDigest32});beginEnter?.();beginAction?.();await beginHold;return nativeRef;},async checkNativeFirstLeaderEnrollment(ref:object){assert.equal(ref,nativeRef);calls.check++;checkEnter?.();await checkHold;if(failCheck)throw undefined;},async closeNativeFirstLeaderEnrollment(ref:object){assert.equal(ref,nativeRef);calls.close++;await closeHold;if(failClose)throw undefined;}};
  const code=ts.transpileModule(functions+'\nclass WalletKeystore {lockGeneration=0;sessionResources=new AbortController();syntheticLeaderOrigin=false;constructor(storage,wallet){this.storage=storage;this.cached=wallet;}getUnlocked(){return this.cached;}assertUnlockedWallet(wallet){if(this.cached!==wallet||this.sessionResources.signal.aborted)throw new FirstNativeLeaderRefusal("wallet");}async loadKeystore(){return this.storage.value;}async verifyPassword(){await verify();}'+methods+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  const values={ChromeLocalStorage:Area,FirstNativeLeaderRefusal,currentFirstDesktopLeaderAdmission:()=>selected,currentFirstNativeLeaderAdmission:()=>{throw Error('browser policy used');},firstNativeLeaderEnrollments:enrollments,firstNativeLeaderWallets:wallets,firstNativeLeaderAttempts:attempts,syntheticLeaderWallets:new WeakMap(),ltcWalletOwners:owners,KEYSTORE_KEY:'keystore',sha256,bytesToHex,canonicalJson:JSON.stringify,desktopPlatform:async()=>platform,verify:async()=>{calls.password++;passwordEnter?.();await passwordHold;if(failPassword)throw undefined;},Date:{now:()=>wall},performance:{now:()=>mono}};
  const Actual=new Function(...Object.keys(values),code+';return WalletKeystore;')(...Object.values(values)),owner=new Actual(storage,wallet);owners.set(wallet,owner);
  return {Actual,owner,wallet,storage,policy,calls,attempts,owners,select(){selected={...policy};},onBegin(action:()=>void){beginAction=action;},failPassword(){failPassword=true;},failClose(){failClose=true;},failCheck(){failCheck=true;},clock(w:number,m:number){wall=w;mono=m;},hold(kind:'password'|'begin'|'check'|'close'){
    let release!:()=>void,enter!:()=>void;const work=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{enter=r;});
    if(kind==='password'){passwordHold=work;passwordEnter=enter;}if(kind==='begin'){beginHold=work;beginEnter=enter;}if(kind==='check'){checkHold=work;checkEnter=enter;}if(kind==='close'){closeHold=work;enter();}
    return{release,ready};
  }};
}

test('desktop enrollment keeps one-use installation original host and funding associations',async()=>{
  const f=await model(),controller=new AbortController(),ref=await f.owner.captureFirstDesktopLeaderEnrollment('inert password',controller.signal),parent={},host={},funding={};
  assert.equal(await f.Actual.checkFirstNativeLeaderEnrollment(ref,f.wallet,controller.signal),f.policy);
  assert.throws(()=>f.Actual.assertFirstNativeLeaderEnrollment({...ref},f.wallet));
  assert.throws(()=>f.Actual.assertFirstNativeLeaderEnrollment(ref,{...f.wallet}));
  f.Actual.consumeFirstNativeLeaderInstallation(f.wallet,f.owner,f.storage);assert.throws(()=>f.Actual.consumeFirstNativeLeaderInstallation(f.wallet,f.owner,f.storage));
  f.Actual.completeFirstNativeLeaderInstallation(f.wallet,f.owner,f.storage);f.Actual.bindFirstNativeLeaderOriginal(ref,f.wallet,controller.signal,parent);
  assert.throws(()=>f.Actual.bindFirstNativeLeaderOriginal(ref,f.wallet,controller.signal,{}));f.Actual.claimFirstNativeLeaderHost(ref,f.wallet,parent,host);
  f.Actual.consumeFirstNativeLeaderFunding(ref,f.wallet,parent,host,funding);assert.throws(()=>f.Actual.consumeFirstNativeLeaderFunding(ref,f.wallet,parent,host,{}));
  await f.Actual.closeFirstNativeLeaderEnrollment(ref);await f.Actual.closeFirstNativeLeaderEnrollment(ref);assert.equal(f.calls.close,1);assert.equal(f.storage.listeners.size,0);
  assert.throws(()=>f.Actual.assertFirstNativeLeaderFunding(ref,f.wallet,parent,host,funding));
});

test('password awaits cannot substitute source header wallet session deadline or adapter',async()=>{
  for(const fault of ['source','header','wallet','generation','expiry','adapter','cancel','password']){
    const f=await model(),controller=new AbortController(),held=f.hold('password');
    if(fault==='password')f.failPassword();
    const work=f.owner.captureFirstDesktopLeaderEnrollment('inert password',controller.signal);void work.catch(()=>{});await held.ready;
    if(fault==='source')f.select();if(fault==='header')f.storage.value={...f.storage.value,encrypted:'different ciphertext'};
    if(fault==='wallet')f.owner.cached={...f.wallet};if(fault==='generation')f.owner.lockGeneration++;if(fault==='expiry')f.wallet.sessionExpiresAtMs++;
    if(fault==='adapter')f.owner.storage={...f.storage};if(fault==='cancel')controller.abort();held.release();await assert.rejects(work);
    assert.equal(f.calls.begin,0);assert.equal(f.storage.listeners.size,0);
  }
});

test('late native acquisition retires before cancellation rejects and excludes overlapping capture',async()=>{
  const f=await model(),controller=new AbortController(),begin=f.hold('begin'),close=f.hold('close');
  const work=f.owner.captureFirstDesktopLeaderEnrollment('inert password',controller.signal);void work.catch(()=>{});await begin.ready;controller.abort();
  await assert.rejects(f.owner.captureFirstDesktopLeaderEnrollment('inert password',new AbortController().signal));assert.equal(f.calls.password,1);
  begin.release();let settled=false;void work.catch(()=>{settled=true;});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.calls.close,1);assert.equal(settled,false);close.release();await assert.rejects(work);assert.equal(f.calls.close,1);assert.equal(f.attempts.has(f.owner),false);
});

test('failed native retirement stays joined and excludes reenrollment',async()=>{
  const f=await model(),controller=new AbortController(),begin=f.hold('begin');f.failClose();
  const work=f.owner.captureFirstDesktopLeaderEnrollment('inert password',controller.signal);void work.catch(()=>{});await begin.ready;controller.abort();begin.release();
  await assert.rejects(work,AggregateError);assert(f.attempts.has(f.owner));await assert.rejects(f.owner.captureFirstDesktopLeaderEnrollment('inert password',new AbortController().signal));assert.equal(f.calls.close,1);
});

test('native freshness rechecks local identity and header after its await and never renews expiry',async()=>{
  for(const fault of ['header','source','wallet','deadline','native']){
    const f=await model(),controller=new AbortController(),ref=await f.owner.captureFirstDesktopLeaderEnrollment('inert password',controller.signal),held=f.hold('check');
    const check=f.Actual.checkFirstNativeLeaderEnrollment(ref,f.wallet,controller.signal);void check.catch(()=>{});await held.ready;
    if(fault==='header')f.storage.value={...f.storage.value,encrypted:'changed'};if(fault==='source')f.select();if(fault==='wallet')f.owner.cached={...f.wallet};if(fault==='deadline')f.wallet.sessionExpiresAtMs++;if(fault==='native')f.failCheck();held.release();
    await assert.rejects(check);await f.Actual.closeFirstNativeLeaderEnrollment(ref);assert.equal(f.calls.close,1);assert.throws(()=>f.Actual.assertFirstNativeLeaderEnrollment(ref,f.wallet));
  }
});

test('synchronous cancellation inside native begin still retires the late lease exactly once',async()=>{
  const f=await model(),controller=new AbortController();f.onBegin(()=>controller.abort());
  await assert.rejects(f.owner.captureFirstDesktopLeaderEnrollment('inert password',controller.signal));
  assert.equal(f.calls.begin,1);assert.equal(f.calls.close,1);assert.equal(f.storage.listeners.size,0);
});

test('an async local refusal joins native retirement before rejecting',async()=>{
  const f=await model(),controller=new AbortController(),ref=await f.owner.captureFirstDesktopLeaderEnrollment('inert password',controller.signal),held=f.hold('close');
  f.owner.cached={...f.wallet};const check=f.Actual.checkFirstNativeLeaderEnrollment(ref,f.wallet);let settled=false;void check.catch(()=>{settled=true;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.close,1);assert.equal(settled,false);
  held.release();await assert.rejects(check);await f.Actual.closeFirstNativeLeaderEnrollment(ref);assert.equal(f.calls.close,1);
});
