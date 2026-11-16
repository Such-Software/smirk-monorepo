import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {bytesToHex,hexToBytes} from '@noble/hashes/utils';

test('fixed child batch writes atomically and verifies complete key set',async()=>{
 const source=await readFile(new URL('../protocol-indexeddb.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('indexeddb.ts',source,ts.ScriptTarget.Latest,true);
 const cls=tree.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='ProtocolDatabase');assert(cls&&ts.isClassDeclaration(cls));
 const names=['restoreReleasedManyFromNativeBackup','verifyReleasedManyFromNativeBackup','verifyReleasedMany'];
 const methods=names.map(name=>{const n=cls.members.find(m=>ts.isMethodDeclaration(m)&&m.name.getText(tree)===name);assert(n);return n.getText(tree);});
 const code=ts.transpileModule('class Harness {key; constructor(key){this.key=key;} current(){} async open(){} revoke(){} '+methods.join('\n')+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const keys=['1'.repeat(64),'2'.repeat(64)],children=keys.map((namespace32,n)=>({namespace32,fence:{present:true,value:{version:1,token32:String(n+3).repeat(64),state:'released'}},record:{present:true,ciphertextHex:String(n+5).repeat(160)}}));
 let claimed=false,live=true;const ref={},fences=new Map<string,unknown>(),records=new Map<string,unknown>(),held=new Set<string>(),acquired:string[]=[];
 const prior=Object.getOwnPropertyDescriptor(globalThis,'navigator');Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{async request(key:string,_options:unknown,fn:(v:object|null)=>Promise<unknown>){acquired.push(key);if(held.has(key))return fn(null);held.add(key);try{return await fn({});}finally{held.delete(key);}}}}});
 class Refusal extends Error{constructor(_kind:string,_op:bigint,readonly cause:string){super(cause);}}
 const claim=(r:unknown)=>{if(r!==ref||claimed)throw Error('claim');claimed=true;return children;};
 const read=(r:unknown)=>{if(r!==ref||!claimed)throw Error('read');return children;};
 const current=(r:unknown)=>{if(r!==ref||!live)throw Error('revoked');};
 const Harness=new Function('claimNativeRestoreChildren','readNativeRestoreChildren','assertNativeRestoreCurrent','ProtocolStoreError','PROTOCOL_DB','FENCES','RECORDS','hexToBytes','sameBytes','fence','record',code+';return Harness;')(
  claim,read,current,Refusal,'protocol','fences','records',hexToBytes,(a:Uint8Array,b:Uint8Array)=>bytesToHex(a)===bytesToHex(b),
  (v:any)=>v&&{state:v.state,token:v.token},(v:any)=>v);
 const instance:any=new Harness(keys[0]);
 instance.transact=async(_op:unknown,mode:string,action:(tx:any,done:(v:unknown)=>void,fail:(e:unknown)=>void)=>void)=>new Promise((resolve,reject)=>{
  const f=new Map(fences),r=new Map(records);let finished=false;
  const event=(result:unknown)=>{const req:any={result};queueMicrotask(()=>req.onsuccess?.());return req;};
  const store=(name:string)=>{const map=name==='fences'?f:r;return {keyPath:null,autoIncrement:false,indexNames:[],
   count:()=>event(map.size),getAllKeys:()=>event([...map.keys()].sort()),get:(key:string)=>event(map.get(key)),add:(value:unknown,key:string)=>{if(map.has(key))throw Error('duplicate');map.set(key,value);}};};
  const done=(v:unknown)=>{if(finished)return;finished=true;if(mode==='readwrite'){fences.clear();records.clear();for(const e of f)fences.set(...e);for(const e of r)records.set(...e);}resolve(v);};
  const fail=(e:unknown)=>{if(!finished){finished=true;reject(e);}};try{action({objectStore:store},done,fail);}catch(e){fail(e);}
 });
 try{
  await instance.restoreReleasedManyFromNativeBackup(ref,new AbortController().signal);
  assert.deepEqual([...fences.keys()],keys);assert.deepEqual([...records.keys()],keys);assert.equal(held.size,0);
  assert.deepEqual(acquired.slice(0,2),keys.map(key=>'protocol:'+key));
  await instance.verifyReleasedManyFromNativeBackup(ref,new AbortController().signal);
  records.set('3'.repeat(64),new Uint8Array([1]));await assert.rejects(instance.verifyReleasedManyFromNativeBackup(ref,new AbortController().signal),/orphan/);
  assert.equal(held.size,0);
  // A new quarantined attempt with any preexisting row must not write either child.
  fences.clear();records.clear();fences.set('3'.repeat(64),{state:'released',token:new Uint8Array(32)});claimed=false;
  await assert.rejects(instance.restoreReleasedManyFromNativeBackup(ref,new AbortController().signal),/orphan/);
  assert.deepEqual([...fences.keys()],['3'.repeat(64)]);assert.equal(records.size,0);assert.equal(held.size,0);
 }finally{if(prior)Object.defineProperty(globalThis,'navigator',prior);else Reflect.deleteProperty(globalThis,'navigator');}
});
