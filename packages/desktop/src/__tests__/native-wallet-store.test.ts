import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
let serial=0;
async function fixture() {
  const key=`__syntheticStorage${serial++}`,calls:Array<{command:string;args:any}>=[];
  const values=Object.fromEntries([['null',null],['__proto__',{synthetic:true}],['preserved',7]]);
  let gate:Promise<void>|undefined,refused=false,readRefused=false,readFailure:unknown;
  const callback=async(command:string,args:any)=>{
    calls.push({command,args});
    if(command==='smirk_wallet_store_read' && readRefused) throw readFailure;
    if(command==='smirk_wallet_store_read') return Object.fromEntries((args.keys??Object.keys(values)).filter((k:string)=>Object.hasOwn(values,k)).map((k:string)=>[k,values[k]]));
    if(command!=='smirk_wallet_store_mutate')throw Error('Unexpected command');
    await gate;if(refused)throw {cause:'wallet-store-directory-sync',outcome_unknown:true};
    const changes=Object.create(null),m=args.mutation;
    for(const k of m.kind==='set'?Object.keys(m.items):m.keys){
      changes[k]=Object.hasOwn(values,k)?{oldValue:values[k]}:{};
      if(m.kind==='set'){Object.defineProperty(values,k,{value:m.items[k],writable:true,enumerable:true,configurable:true});changes[k].newValue=m.items[k];}
      else delete values[k];
    }
    return changes;
  };
  (globalThis as any)[key]=callback;
  const result=await build({entryPoints:[fileURLToPath(new URL('../chrome-shim.ts',import.meta.url))],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent',plugins:[{name:'synthetic-ipc',setup(p){
    p.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'fixture'}));
    p.onLoad({filter:/^ipc$/,namespace:'fixture'},()=>({contents:`export const invoke=(...args)=>globalThis[${JSON.stringify(key)}](...args);`}));
  }}]});
  const api=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0]!.contents).toString('base64')+'#'+serial);
  const previous=(globalThis as any).chrome;delete (globalThis as any).chrome;api.installChromeShim();const chrome=(globalThis as any).chrome;
  return {chrome,calls,values,hold(){let release!:()=>void;gate=new Promise<void>(r=>{release=r;});return release;},refuse(){refused=true;},refuseRead(value:unknown){readRefused=true;readFailure=value;},close(){(globalThis as any).chrome=previous;delete (globalThis as any)[key];}};
}
test('actual desktop storage uses one fixed native snapshot for keyed/default reads',async()=>{
  const f=await fixture();try{
    assert.deepEqual(await f.chrome.storage.local.get({null:'fallback',absent:'fallback'}),{null:null,absent:'fallback'});
    assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0],{command:'smirk_wallet_store_read',args:{keys:['null','absent']}});
    const value=await f.chrome.storage.local.get('__proto__');assert(Object.hasOwn(value,'__proto__'));assert.equal(Object.getPrototypeOf(value),Object.prototype);
  }finally{f.close();}
});
test('actual desktop batch emits changes only after durable commit and preserves null',async()=>{
  const f=await fixture();try{
    const changes:any[]=[];f.chrome.storage.onChanged.addListener((c:any)=>changes.push(c));const release=f.hold();
    const pending=f.chrome.storage.local.set({null:1,other:2});await Promise.resolve();assert.equal(changes.length,0);assert.equal(f.values.null,null);
    release();await pending;assert.equal(changes.length,1);assert.deepEqual(changes[0].null,{oldValue:null,newValue:1});
    assert.equal(f.calls.filter(c=>c.command==='smirk_wallet_store_mutate').length,1);
    await f.chrome.storage.local.remove(['null','other']);assert(!Object.hasOwn(f.values,'null'));assert.equal(f.values.preserved,7);
  }finally{f.close();}
});
test('uncertain native commit refuses without events, fallback or a second mutation',async()=>{
  const f=await fixture();try{
    let changed=false;f.chrome.storage.onChanged.addListener(()=>{changed=true;});f.refuse();
    await assert.rejects(f.chrome.storage.local.set({preserved:9}),/outcome is unknown/);
    assert.equal(changed,false);assert.equal(f.values.preserved,7);assert.equal(f.calls.length,1);
  }finally{f.close();}
});

test('actual desktop shim classifies only fixed release-mode native read IPC refusals',async()=>{
  for(const [value,expected] of [
    ['Command smirk_wallet_store_read not allowed by ACL','wallet-store-ipc-acl-denied'],
    ['Command smirk_wallet_store_read not found','wallet-store-ipc-command-not-found'],
    [{cause:'wallet-store-bundled-main-required'},'wallet-store-bundled-main-required'],
  ] as const){
    const f=await fixture();try{f.refuseRead(value);await assert.rejects(f.chrome.storage.local.get('key'),(error:unknown)=>error instanceof Error && error.message===`Wallet storage refused: ${expected}.`);assert.equal(f.calls.length,1);}finally{f.close();}
  }
  for(const value of ['Command smirk_wallet_store_read not found PRIVATE_CANARY','Command smirk_wallet_store_mutate not found','PRIVATE_CANARY']){
    const f=await fixture();try{f.refuseRead(value);await assert.rejects(f.chrome.storage.local.get('key'),(error:unknown)=>error instanceof Error && error.message==='Native wallet storage is unavailable. No replacement store was opened.');assert.equal(f.calls.length,1);}finally{f.close();}
  }
});
