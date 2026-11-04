/** Inert IPC lifecycle tests only. No native picker, wallet or user file. */
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
let identity=0;
const deferred=()=>{let resolve!:(value:unknown)=>void,reject!:(error:unknown)=>void;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
type RawChannelMessage={index:number;message?:string;end?:true};
async function model(t:TestContext) {
  const save=deferred(),cancel=deferred();const calls:{command:string;body:unknown;options:unknown}[]=[];
  const callbacks=new Map<number,(raw:RawChannelMessage)=>void>(),capturedCallbacks=new Map<number,(raw:RawChannelMessage)=>void>(),indexes=new Map<number,number>();
  const unregistered:number[]=[];
  const state={available:true,listener:undefined as ((value:string)=>void)|undefined,save,cancel,calls,callbacks,capturedCallbacks,indexes,unregistered,
    lastId:0,unregisterCaught:false,unregisterFailure:undefined as unknown,beforeUnregister:undefined as (()=>void)|undefined};
  let nextId=122;
  const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window'),previousTauri=Object.getOwnPropertyDescriptor(globalThis,'isTauri');
  // Only this inert registry is modeled. The imported pinned Channel is bundled unchanged.
  const internals={
    transformCallback(callback:(raw:RawChannelMessage)=>void){
      const id=++nextId;state.lastId=id;callbacks.set(id,callback);capturedCallbacks.set(id,callback);indexes.set(id,0);
      state.listener=value=>{const index=indexes.get(id)!;indexes.set(id,index+1);callbacks.get(id)?.({index,message:value});};return id;
    },
    unregisterCallback(id:number){unregistered.push(id);state.beforeUnregister?.();if(state.unregisterCaught)throw state.unregisterFailure;callbacks.delete(id);},
    invoke(command:string,body:unknown,options:unknown){
      calls.push({command,body,options});
      if(command==='plugin:native-ready-backup|save_readback')return state.save.promise;
      if(command==='plugin:native-ready-backup|cancel_readback')return state.cancel.promise;
      throw Error('Unexpected inert native command');
    },
  };
  Object.defineProperty(globalThis,'window',{configurable:true,value:{__TAURI_INTERNALS__:internals}});
  Object.defineProperty(globalThis,'isTauri',{configurable:true,get:()=>state.available});
  t.after(()=>{
    state.save.resolve(undefined);state.cancel.resolve(undefined);callbacks.clear();
    if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else Reflect.deleteProperty(globalThis,'window');
    if(previousTauri)Object.defineProperty(globalThis,'isTauri',previousTauri);else Reflect.deleteProperty(globalThis,'isTauri');
  });
  const output=await build({stdin:{contents:`export {saveNativeReadyBackupFile} from './native-ready-backup-file';export {Channel as ActualChannel} from '@tauri-apps/api/core';`,resolveDir:fileURLToPath(new URL('../',import.meta.url)),loader:'ts'},bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});
  const api=await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0]!.contents).toString('base64')+'#'+identity++) as {
    saveNativeReadyBackupFile:(bytes:Uint8Array,signal:AbortSignal)=>Promise<Uint8Array>;
    ActualChannel:{prototype:object};
  };
  return{state,run:api.saveNativeReadyBackupFile,Channel:api.ActualChannel};
}

test('adapter refuses cold, invalid or canceled input before invoking any native command',async t=>{
 const m=await model(t);m.state.available=false;await assert.rejects(m.run(new Uint8Array([1]),new AbortController().signal));m.state.available=true;
 const canceled=new AbortController();canceled.abort();await assert.rejects(m.run(new Uint8Array([1]),canceled.signal));
 await assert.rejects(m.run(new Uint8Array(),new AbortController().signal));assert.deepEqual(m.state.calls,[]);
});
test('fixed commands receive only owned ciphertext and channel ordering, returning an independent readback',async t=>{
 const m=await model(t),archive=new Uint8Array([1,2,3]),raw=archive.slice().buffer;
 const task=m.run(archive,new AbortController().signal);assert.equal(m.state.calls[0]!.command,'plugin:native-ready-backup|save_readback');
 const body=m.state.calls[0]!.body as Uint8Array;assert.notEqual(body,archive);assert.deepEqual(body,archive);
 assert.deepEqual(m.state.calls[0]!.options,{headers:{'Smirk-Backup-Started':'__CHANNEL__:123'}});
 m.state.listener!('active');m.state.save.resolve(raw);const returned=await task;
 assert.deepEqual(returned,archive);assert.notEqual(returned.buffer,raw);assert(body.every(byte=>byte===0));assert(new Uint8Array(raw).every(byte=>byte===0));assert.deepEqual(archive,new Uint8Array([1,2,3]));
});
test('early abort waits for native active acknowledgement, then joins both terminals and blocks late-cancel reuse',async t=>{
 const m=await model(t),abort=new AbortController(),archive=new Uint8Array([4,5]),raw=archive.slice().buffer;
 let done=false;const task=assert.rejects(m.run(archive,abort.signal)).then(()=>{done=true;});abort.abort();await turn();
 assert.equal(m.state.calls.length,1);assert.equal(done,false);m.state.listener!('active');await turn();
 assert.equal(m.state.calls[1]!.command,'plugin:native-ready-backup|cancel_readback');assert.deepEqual(m.state.calls[1]!.body,{});
 m.state.save.resolve(raw);await turn();assert.equal(done,false);await assert.rejects(m.run(archive,new AbortController().signal));
 m.state.cancel.resolve(undefined);await task;assert(new Uint8Array(raw).every(byte=>byte===0));
 // A completed cancellation does not poison a later operation.
 m.state.save=deferred();m.state.cancel=deferred();const next=m.run(archive,new AbortController().signal);m.state.listener!('active');m.state.save.resolve(archive.slice().buffer);assert.deepEqual(await next,archive);
});
test('falsy primary and cancel failure remain distinct while all owned bytes retire',async t=>{
 const m=await model(t),abort=new AbortController();const task=m.run(new Uint8Array([7]),abort.signal);
 m.state.listener!('active');abort.abort();await turn();m.state.save.reject(undefined);m.state.cancel.reject(false);
 await assert.rejects(task,error=>error instanceof AggregateError&&error.errors[0]===undefined&&error.errors[1]===false);
 assert((m.state.calls[0]!.body as Uint8Array).every(byte=>byte===0));
});
test('missing or duplicate acknowledgement and changed readback never expose a backup result',async t=>{
 for(const mode of ['missing','duplicate','changed'])await t.test(mode,async t=>{
  const m=await model(t);const task=m.run(new Uint8Array([8,9]),new AbortController().signal);
  if(mode!=='missing')m.state.listener!('active');if(mode==='duplicate')m.state.listener!('active');await turn();
  m.state.save.resolve(mode==='changed'?new Uint8Array([8,10]).buffer:new Uint8Array([8,9]).buffer);m.state.cancel.resolve(undefined);await assert.rejects(task);
 });
});
test('array readback supports the pinned macOS transport but never invokes response accessors',async t=>{
 const m=await model(t),raw=[11,12];const task=m.run(new Uint8Array(raw),new AbortController().signal);m.state.listener!('active');m.state.save.resolve(raw);assert.deepEqual(await task,new Uint8Array([11,12]));assert.deepEqual(raw,[0,0]);
 m.state.save=deferred();let getters=0;const hostile=[13];Object.defineProperty(hostile,'0',{get(){getters++;throw Error('PRIVATE_CANARY');}});
 const denied=m.run(new Uint8Array([13]),new AbortController().signal);m.state.listener!('active');m.state.save.resolve(hostile);await assert.rejects(denied);assert.equal(getters,0);
});


test('response proxy property reads cannot run while validating or wiping raw IPC arrays',async t=>{
 const m=await model(t);let reads=0;const raw=new Proxy([14],{get(_target,key){if(key==='then')return undefined;reads++;throw Error('PRIVATE_CANARY');}});
 const task=m.run(new Uint8Array([14]),new AbortController().signal);m.state.listener!('active');m.state.save.resolve(raw);
 assert.deepEqual(await task,new Uint8Array([14]));assert.equal(reads,0);
});

test('actual pinned Channel callback retires when native refuses before creating a channel',async t=>{
 for(const primary of [undefined,false,Object.freeze({stage:'plugin-unavailable'})])await t.test(String(primary),async t=>{
  const m=await model(t),task=m.run(new Uint8Array([21]),new AbortController().signal),id=m.state.lastId;
  assert(m.state.callbacks.has(id));m.state.save.reject(primary);
  let caught=false;try{await task;}catch(error){caught=true;assert.equal(error,primary);}assert.equal(caught,true);
  assert.equal(m.state.callbacks.has(id),false);assert(m.state.unregistered.includes(id));
  m.state.capturedCallbacks.get(id)!({index:0,message:'active'});await turn();
  assert.equal(m.state.calls.some(call=>call.command==='plugin:native-ready-backup|cancel_readback'),false);
  assert((m.state.calls[0]!.body as Uint8Array).every(byte=>byte===0));
 });
});

test('actual Channel native end and explicit owned retirement are safely idempotent',async t=>{
 const m=await model(t),archive=new Uint8Array([22]),task=m.run(archive,new AbortController().signal),id=m.state.lastId;
 m.state.listener!('active');m.state.capturedCallbacks.get(id)!({index:1,end:true});assert.equal(m.state.callbacks.has(id),false);
 m.state.save.resolve(archive.slice().buffer);assert.deepEqual(await task,archive);
 assert(m.state.unregistered.filter(value=>value===id).length>=2);assert.equal(m.state.callbacks.has(id),false);
});

test('Channel remains owned until held save and cancel IPC terminals both join',async t=>{
 const m=await model(t),abort=new AbortController(),task=assert.rejects(m.run(new Uint8Array([23]),abort.signal));
 const id=m.state.lastId;m.state.listener!('active');abort.abort();await turn();m.state.save.resolve(new Uint8Array([23]).buffer);await turn();
 assert(m.state.callbacks.has(id));await assert.rejects(m.run(new Uint8Array([24]),new AbortController().signal));
 m.state.cancel.resolve(undefined);await task;assert.equal(m.state.callbacks.has(id),false);
});

test('setter, unregister and abort-detach failures cannot skip wipes or revive a retired operation',async t=>{
 const m=await model(t),abort=new AbortController(),raw=new Uint8Array([25]).buffer;
 const onmessage=Object.getOwnPropertyDescriptor(m.Channel.prototype,'onmessage')!;
 const task=m.run(new Uint8Array([25]),abort.signal),id=m.state.lastId,late=m.state.capturedCallbacks.get(id)!;
 m.state.listener!('active');
 Object.defineProperty(m.Channel.prototype,'onmessage',{configurable:true,set(){throw false;}});
 m.state.unregisterCaught=true;m.state.unregisterFailure=null;
 Object.defineProperty(abort.signal,'removeEventListener',{configurable:true,value:()=>{throw 0;}});
 // Reentry happens before callback deletion, after the adapter's terminal latch.
 m.state.beforeUnregister=()=>{late({index:1,message:'active'});};
 m.state.save.resolve(raw);
 await assert.rejects(task,error=>error instanceof AggregateError&&error.errors[0]===false&&error.errors[1]===null&&error.errors[2]===0);
 assert((m.state.calls[0]!.body as Uint8Array).every(byte=>byte===0));assert(new Uint8Array(raw).every(byte=>byte===0));
 assert(m.state.callbacks.has(id),'unregister failure remains unknown, never falsely claimed absent');
 Object.defineProperty(m.Channel.prototype,'onmessage',onmessage);m.state.unregisterCaught=false;m.state.beforeUnregister=undefined;
 m.state.save=deferred();m.state.cancel=deferred();const next=m.run(new Uint8Array([26]),new AbortController().signal);
 abort.abort();late({index:2,message:'active'});await turn();
 assert.equal(m.state.calls.some(call=>call.command==='plugin:native-ready-backup|cancel_readback'),false);
 m.state.listener!('active');m.state.save.resolve(new Uint8Array([26]).buffer);assert.deepEqual(await next,new Uint8Array([26]));
});

test('falsy primary and cancel errors precede actual Channel retirement failures',async t=>{
 const m=await model(t),abort=new AbortController(),task=m.run(new Uint8Array([27]),abort.signal);
 m.state.listener!('active');abort.abort();await turn();m.state.unregisterCaught=true;m.state.unregisterFailure=0;
 m.state.save.reject(false);m.state.cancel.reject(undefined);
 await assert.rejects(task,error=>error instanceof AggregateError&&error.errors[0]===false&&error.errors[1]===undefined&&error.errors[2]===0);
 assert((m.state.calls[0]!.body as Uint8Array).every(byte=>byte===0));
});

test('unavailable or accessor private runtime cleanup refuses before constructing a Channel',async t=>{
 const m=await model(t),original=Object.getOwnPropertyDescriptor(m.Channel.prototype,'cleanupCallback')!;let getters=0;
 for(const replacement of [{configurable:true,value:undefined},{configurable:true,get(){getters++;throw Error('PRIVATE_CANARY');}}]){
  Object.defineProperty(m.Channel.prototype,'cleanupCallback',replacement);
  await assert.rejects(m.run(new Uint8Array([28]),new AbortController().signal));assert.equal(m.state.callbacks.size,0);assert.deepEqual(m.state.calls,[]);
 }
 assert.equal(getters,0);Object.defineProperty(m.Channel.prototype,'cleanupCallback',original);
 const task=m.run(new Uint8Array([29]),new AbortController().signal);m.state.listener!('active');m.state.save.resolve(new Uint8Array([29]).buffer);assert.deepEqual(await task,new Uint8Array([29]));
});
