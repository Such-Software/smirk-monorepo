import assert from 'node:assert/strict';
import test from 'node:test';
import { ProtocolDatabase } from '../protocol-indexeddb';
test('copied restore labels cannot open a database, acquire a lease or change a fence',async()=>{
 let opens=0;const db=new ProtocolDatabase(new Uint8Array(32),()=>{},()=>{});const previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
 Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open(){opens++;throw Error('Unexpected source write');}}});
 try{await assert.rejects(db.restoreReleasedFromNativeBackup({type:'native-settlement-restore'},new AbortController().signal));assert.equal(opens,0);await db.drain();}
 finally{db.close();if(previous)Object.defineProperty(globalThis,'indexedDB',previous);else Reflect.deleteProperty(globalThis,'indexedDB');}
});

test('readonly restart labels cannot open the released child or revive an import reference',async()=>{
 let opens=0;const db=new ProtocolDatabase(new Uint8Array(32),()=>{},()=>{}),previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open(){opens++;throw Error('Unexpected source read');}}});
 try{await assert.rejects(db.verifyReleasedFromRestart({type:'native-settlement-restart'}));assert.equal(opens,0);}
 finally{db.close();if(previous)Object.defineProperty(globalThis,'indexedDB',previous);else Reflect.deleteProperty(globalThis,'indexedDB');}
});

// Controlled IDB delivery executes the real pair/transaction/CAS methods below.
// This proves source ordering, not a browser's crash durability.
function successorDatabase() {
 type Row = {version:number;token:Uint8Array;state:string};
 let saved: Row | undefined={version:1,token:new Uint8Array(32).fill(4),state:'released'},record:Uint8Array|undefined=new Uint8Array(64).fill(7),current=true;
 const transactions:Array<{deliver():void;complete():void;abort():void;puts:Array<{store:string;value:unknown}>;mode:IDBTransactionMode}>=[];
 const fake={close(){},transaction(_stores:unknown,mode:IDBTransactionMode,options:{durability:string}){
  assert.equal(options.durability,'strict');const requests:Array<{store:string;request:{result?:unknown;onsuccess?:()=>void}}>=[],puts:Array<{store:string;value:unknown}>=[];let aborted=false,ended=false;
  const tx={durability:'strict',oncomplete:undefined as undefined|(()=>void),onabort:undefined as undefined|(()=>void),onerror:undefined as undefined|(()=>void),objectStore(store:string){return {get(){const request:{result?:unknown;onsuccess?:()=>void}={};requests.push({store,request});return request;},put(value:unknown){puts.push({store,value:structuredClone(value)});}};},abort(){if(ended)throw Error('already terminal');aborted=true;queueMicrotask(()=>{if(!ended){ended=true;tx.onabort?.();}});}};
  const control={mode,puts,deliver(){for(const item of requests){item.request.result=structuredClone(item.store==='fences'?saved:record);item.request.onsuccess?.();}},complete(){if(ended||aborted)return;for(const item of puts){if(item.store==='fences')saved=structuredClone(item.value) as Row;else record=structuredClone(item.value) as Uint8Array;}ended=true;tx.oncomplete?.();},abort(){tx.abort();}};transactions.push(control);return tx;
 }};
 const db=new ProtocolDatabase(new Uint8Array(32).fill(2),()=>{if(!current)throw Error('PRIVATE_CANARY');},()=>{});
 (db as unknown as {db:unknown}).db=fake;
 const finish=async<T>(promise:Promise<T>)=>{const tx=transactions.at(-1)!;tx.deliver();tx.complete();return promise;};
 return {db,transactions,finish,saved:()=>saved,record:()=>record,setFence(value:Row|undefined){saved=value;},setRecord(value:Uint8Array|undefined){record=value;},stale(){current=false;}};
}

test('actual successor transaction rotates only exact observed fence after terminal and readback',async()=>{
 for(const state of ['held','released']){
  const f=successorDatabase();f.setFence({version:1,token:new Uint8Array(32).fill(4),state});
  const snapshot=await f.finish(f.db.snapshotSuccessor({id:1n,submitted:false}));const before=new Uint8Array(f.record()!);
  assert.equal(f.transactions.at(-1)!.puts.length,0);assert.equal(snapshot.predecessorReleased,state==='released');
  const token=new Uint8Array(32).fill(8),op={id:2n,submitted:false};let settled=false;
  const rotation=f.db.rotateSuccessor(op,snapshot,token).then(()=>{settled=true;});const tx=f.transactions.at(-1)!;
  token.fill(99);snapshot.predecessorFence.fill(99);snapshot.ciphertext.fill(99);
  tx.deliver();await Promise.resolve();assert.equal(settled,false,'request success does not expose a terminal grant');assert.equal(f.saved()!.token[0],4);assert.equal(op.submitted,true);
  assert.deepEqual(tx.puts.map(p=>p.store),['fences']);tx.complete();await rotation;
  assert.equal(f.saved()!.token[0],8);assert.deepEqual(f.record(),before);
  await f.finish(f.db.readbackSuccessor({id:3n,submitted:false},new Uint8Array(32).fill(8),{predecessorFence:new Uint8Array(32).fill(4),predecessorReleased:state==='released',ciphertext:before}));
  await f.db.drain();f.db.close();
 }
});

test('actual successor CAS refuses changed or orphan pairs and cannot restore an old fence',async()=>{
 const mutants=[(f:ReturnType<typeof successorDatabase>)=>f.setFence({version:1,token:new Uint8Array(32).fill(9),state:'released'}),
  (f:ReturnType<typeof successorDatabase>)=>f.setFence({version:1,token:new Uint8Array(32).fill(4),state:'held'}),
  (f:ReturnType<typeof successorDatabase>)=>f.setFence(undefined),
  (f:ReturnType<typeof successorDatabase>)=>f.setRecord(undefined),
  (f:ReturnType<typeof successorDatabase>)=>f.setRecord(new Uint8Array(64).fill(10))];
 for(const mutate of mutants){const f=successorDatabase(),snapshot=await f.finish(f.db.snapshotSuccessor({id:1n,submitted:false}));mutate(f);const before=structuredClone([f.saved(),f.record()]);
  const pending=f.db.rotateSuccessor({id:2n,submitted:false},snapshot,new Uint8Array(32).fill(8));const refused=assert.rejects(pending);const tx=f.transactions.at(-1)!;tx.deliver();await refused;
  assert.equal(tx.puts.length,0);assert.deepEqual([f.saved(),f.record()],before);await f.db.drain();f.db.close();}
});

test('actual successor commit and late authority failure remain unknown with unchanged ciphertext',async()=>{
 const f=successorDatabase(),snapshot=await f.finish(f.db.snapshotSuccessor({id:1n,submitted:false}));const pending=f.db.rotateSuccessor({id:2n,submitted:false},snapshot,new Uint8Array(32).fill(8));
 const refused=assert.rejects(pending,(error:unknown)=>{assert.equal((error as {kind:string}).kind,'OutcomeUnknown');return true;});const tx=f.transactions.at(-1)!;tx.deliver();f.stale();tx.complete();await refused;
 assert.equal(f.saved()!.token[0],8);assert.deepEqual(f.record(),snapshot.ciphertext);await f.db.drain();f.db.close();
});

test('old-token writes refuse after a real successor fence transaction',async()=>{
 const f=successorDatabase(),snapshot=await f.finish(f.db.snapshotSuccessor({id:1n,submitted:false}));await f.finish(f.db.rotateSuccessor({id:2n,submitted:false},snapshot,new Uint8Array(32).fill(8)));
 const pending=f.db.replace({id:3n,submitted:false},snapshot.predecessorFence,new Uint8Array(32),new Uint8Array(64).fill(13)),refused=assert.rejects(pending,(error:unknown)=>{assert.equal((error as {kind:string}).kind,'LeaseLost');return true;});f.transactions.at(-1)!.deliver();await refused;
 assert.equal(f.transactions.at(-1)!.puts.length,0);assert.deepEqual(f.record(),snapshot.ciphertext);await f.db.drain();f.db.close();
});

test('actual predecessor write committed first invalidates the captured successor pair',async()=>{
 const f=successorDatabase();f.setFence({version:1,token:new Uint8Array(32).fill(4),state:'held'});
 const snapshot=await f.finish(f.db.snapshotSuccessor({id:1n,submitted:false}));
 const {sha256}=await import('@noble/hashes/sha256');const changed=new Uint8Array(64).fill(42);
 await f.finish(f.db.replace({id:2n,submitted:false},snapshot.predecessorFence,sha256(snapshot.ciphertext),changed));
 const attempt=f.db.rotateSuccessor({id:3n,submitted:false},snapshot,new Uint8Array(32).fill(8)),denied=assert.rejects(attempt);f.transactions.at(-1)!.deliver();await denied;
 assert.deepEqual(f.record(),changed);assert.equal(f.saved()!.token[0],4);assert.equal(f.transactions.at(-1)!.puts.length,0);await f.db.drain();f.db.close();
});

test('malformed or missing predecessor state never produces a successor candidate',async()=>{
 for(const change of [(f:ReturnType<typeof successorDatabase>)=>f.setFence({version:2,token:new Uint8Array(32).fill(4),state:'held'}),
  (f:ReturnType<typeof successorDatabase>)=>f.setFence({version:1,token:new Uint8Array(32),state:'held'}),
  (f:ReturnType<typeof successorDatabase>)=>f.setFence({version:1,token:new Uint8Array(31).fill(4),state:'held'}),
  (f:ReturnType<typeof successorDatabase>)=>f.setRecord(new Uint8Array(39)),
  (f:ReturnType<typeof successorDatabase>)=>f.setRecord(undefined)]){
  const f=successorDatabase();change(f);const read=f.db.snapshotSuccessor({id:1n,submitted:false}),denied=assert.rejects(read);const tx=f.transactions.at(-1)!;tx.deliver();await denied;assert.equal(tx.puts.length,0);await f.db.drain();f.db.close();
 }
});
