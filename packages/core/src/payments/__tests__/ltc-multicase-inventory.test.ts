import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

test('multi-case inventory needs each live opaque proof and retains all signed holds',async()=>{
 const source=await readFile(new URL('../utxo-spend-ledger.ts',import.meta.url),'utf8');
 const ast=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const names=['assertLtcMultiBackupInventoryUnfunded','assertLtcMultiSnapshotUnfunded'];
 const functions=ast.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name&&names.includes(n.name.text));assert.equal(functions.length,2);
 const js=ts.transpileModule(functions.map(fn=>fn.getText(ast).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const wallet={fingerprint:'wallet'},inventory={fingerprint:'wallet'},selected={id:'new',state:'ReservedUnsigned'},
  old=(id:string)=>({id,state:'Submitted',planDigest:id+'plan',txid:id+'tx',wireDigest:id+'wire',funding:{authorityHistory32:id+'history'},
   protocol:{association:{session:id+'session',graph:id+'graph',namespace:id+'namespace'}}});
 const state={operations:[selected,old('a'),old('b')]},before=JSON.stringify(state),map=new WeakMap<object,unknown>();let live=true;
 const inventories=new WeakMap([[inventory,{state,current(){if(!live)throw Error('revoked');}}]]),a={},b={};map.set(a,'a');map.set(b,'b');
 const checkProof=(p:object,w:unknown,expected:any)=>{if(w!==wallet||map.get(p)!==expected.operation32)throw Error('proof');};
 const check=new Function('backupInventories','authenticateNativeBackupAssociation','assertNativeBackupUnsignedOperation','assertNativeSettledSourceProof','fail',js+';return assertLtcMultiBackupInventoryUnfunded;')(
  inventories,()=>{},()=>{},checkProof,(cause:string)=>{throw Error(cause);});
 const descriptor={reservationOperation32:'new'};check(inventory,descriptor,wallet,[a,b]);assert.equal(JSON.stringify(state),before);
 for(const proofs of [[a],[a,a],[a,{}],[a,b,{}]])assert.throws(()=>check(inventory,descriptor,wallet,proofs));
 assert.throws(()=>check({...inventory},descriptor,wallet,[a,b]));assert.throws(()=>check(inventory,descriptor,{},[a,b]));
 let reads=0;const hostile=[a,b];Object.defineProperty(hostile,'0',{get(){reads++;throw Error('getter');}});
 assert.throws(()=>check(inventory,descriptor,wallet,hostile));assert.equal(reads,0);
 live=false;assert.throws(()=>check(inventory,descriptor,wallet,[a,b]));assert.equal(JSON.stringify(state),before);
});

test('held multicase continuity keeps checking live proofs and cannot rearm after revocation',async()=>{
 const source=await readFile(new URL('../utxo-spend-ledger.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='Session');assert(node);
 const js=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const predecessor={revision:4,fence:'old',operations:[{id:'selected'}]},successor={...predecessor,revision:5,fence:'new'};
 let live=true,checks=0;const wallet={},proof={};
 const Session=new Function('HEX32','envelopeDigest','ledgerStateIdentity','copyLedgerState','assertNativeBackupReservation','assertLtcMultiSnapshotUnfunded','assertNativeBackupUnsignedOperation','fail',js+';return Session;')(
  /^[a-f0-9]{64}$/,()=> 'successor',JSON.stringify,(v:unknown)=>structuredClone(v),()=>{throw Error('wrong v1 path');},
  (_state:unknown,_descriptor:unknown,w:unknown,p:unknown[])=>{checks++;if(!live||w!==wallet||p[0]!==proof)throw Error('stale');},()=>{},(why:string)=>{throw Error(why);});
 const session:any=Object.create(Session.prototype);Object.assign(session,{current(){},acquisition:{predecessorDigest32:'a'.repeat(64),predecessor,successorDigest32:'successor',successor},
  mutations:0,record:{},state:successor,fundingAbort:new AbortController()});
 const cursor=session.claimFundingContinuity({},'a'.repeat(64),{reservationOperation32:'selected'},{wallet,proofs:[proof]});
 assert.equal(checks,2);session.assertFundingContinuity(cursor);assert.equal(checks,3);
 live=false;assert.throws(()=>session.assertFundingContinuity(cursor),/stale/);live=true;
 assert.throws(()=>session.assertFundingContinuity(cursor),/funding_continuity_changed/);assert.equal(cursor.dead,true);
 assert.equal(predecessor.fence,'old');assert.equal(predecessor.revision,4);
});

test('mixed-asset funding inventory retains its sibling lock until in-flight reads and session retirement join',async()=>{
 const source=await readFile(new URL('../utxo-spend-ledger.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true);
 const cls=tree.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='Session');assert(cls);
 const helper=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='acquireSiblingInventory');assert(helper);
 const compile=(text:string)=>ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const failRead of [false,true]){
  const events:string[]=[];let release!:()=>void,reading!:()=>void;const held=new Promise<void>(r=>release=r),began=new Promise<void>(r=>reading=r);
  const codec={namespace:'btc-only'},wallet={},storage={},cursor={};let live=true;
  const owner={async captureUtxoLedgerCodec(w:unknown,asset:string){assert.equal(w,wallet);assert.equal(asset,'btc');events.push('codec');return codec;}};
  const database={async close(){events.push('sibling-db-close');}};
  const acquire=new Function('backupLock','Database','readOwnedLtcBackupInventory',compile(helper.getText(tree))+';return acquireSiblingInventory;')(
   async(name:string)=>{assert(name.endsWith(codec.namespace));events.push('sibling-lock');return{async close(){events.push('sibling-lock-close');}};},
   {async open(_signal:unknown,_snapshot:unknown,_create:unknown,asset:string){assert.equal(asset,'btc');events.push('sibling-db');return database;}},
   async(_storage:unknown,_fingerprint:unknown,c:unknown,db:unknown,current:()=>void)=>{assert.equal(c,codec);assert.equal(db,database);events.push('read');reading();await held;current();if(failRead)throw Error('synthetic-read');return {asset:'btc'};});
  const Session=new Function('acquireSiblingInventory','utxoRecordAsset','fail',compile(cls.getText(tree))+';return Session;')(acquire,()=> 'ltc',(cause:string)=>{throw Error(cause);});
  const session:any=Object.create(Session.prototype);Object.assign(session,{state:{},fundingRoute:{signal:new AbortController().signal},siblingReads:new Set(),siblingInventories:new Map(),fundingIo:new Set(),tail:Promise.resolve(),
   assertFundingContinuity(value:unknown){assert.equal(value,cursor);if(!live)throw Error('retired');},stopFunding(){live=false;events.push('stop');},database:{async close(){events.push('selected-db-close');}}});
  const read=session.readSiblingInventory(owner,storage,wallet,'btc',cursor);void read.catch(()=>{});await began;
  if(failRead){const close=session.close();await Promise.resolve();assert(!events.includes('sibling-lock-close'));release();await assert.rejects(read);await close;}
  else{release();assert.deepEqual(await read,{asset:'btc'});assert(!events.includes('sibling-lock-close'));await session.close();}
  assert(events.indexOf('read')<events.indexOf('sibling-db-close'));assert(events.indexOf('sibling-db-close')<events.indexOf('sibling-lock-close'));assert(events.indexOf('sibling-lock-close')<events.indexOf('selected-db-close'));
 }
});

test('sibling acquisition revocation retires opened database and lock before refusing',async()=>{
 const source=await readFile(new URL('../utxo-spend-ledger.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true);
 const helper=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='acquireSiblingInventory');assert(helper);
 const code=ts.transpileModule(helper.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const events:string[]=[];let live=true;
 const acquire=new Function('backupLock','Database','readOwnedLtcBackupInventory',code+';return acquireSiblingInventory;')(
  async()=>({async close(){events.push('lock-close');}}),{async open(){live=false;return{async close(){events.push('db-close');}};}},()=>{throw Error('read after revoked');});
 await assert.rejects(acquire({async captureUtxoLedgerCodec(){return{namespace:'btc-only'};}},{},{},'btc',()=>{if(!live)throw Error('revoked');},new AbortController().signal));
 assert.deepEqual(events,['db-close','lock-close']);
});
