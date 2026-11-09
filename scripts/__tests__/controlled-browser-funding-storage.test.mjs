import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const parsed=ts.createSourceFile('storage.ts',readFileSync(new URL('../../packages/e2e/fixtures/controlled-browser-funding-storage.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const body=parsed.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(parsed)).join('\n');
const emitted=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const id='a'.repeat(32),fingerprint='b'.repeat(64),latch='public-latch',namespace='public-namespace',database='public-database';
function model({marker=false,record=false,present=false,keystore=true,schema=true,changed=false,blocked=false,api=true,keyStall=false,databaseStall=false,transactionStall=false}={}){
 const counts={values:0,opens:0,getKeys:0,keys:0,closes:0,writes:0,activeLocks:0,aborts:0},listeners=new Set(),locks=[],timers=new Set();let late,lateMetadata,lateTransaction;
 const chrome={runtime:{id},storage:{local:{get(){counts.values++;throw Error('record values forbidden');},...(api?{async getKeys(){counts.keys++;if(keyStall)return await new Promise(resolve=>{lateMetadata=resolve;});if(changed)for(const listener of listeners)listener({[latch]:{}},'local');return[...(keystore?['smirk_keystore_v1']:[]),...(marker?[latch]:[])];}}:{})},onChanged:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)}}};
 const indexedDB={async databases(){if(databaseStall)return await new Promise(resolve=>{lateMetadata=resolve;});return present?[{name:database,version:1}]:[];},open(){counts.opens++;const request={transaction:{abort(){counts.writes++;}}};
  const db={version:1,objectStoreNames:{length:schema?1:2,contains:name=>name==='wallets'},close(){counts.closes++;},transaction(name,mode){assert.equal(name,'wallets');assert.equal(mode,'readonly');const tx={abort(){counts.aborts++;},objectStore(){return{get(){counts.values++;throw Error('record values forbidden');},getKey(key){counts.getKeys++;assert.equal(key,namespace);const result={result:record?namespace:undefined};if(transactionStall)lateTransaction=()=>{result.onsuccess();tx.onabort();};else setImmediate(()=>{result.onsuccess();setImmediate(()=>tx.oncomplete());});return result;}};}};return tx;}};
  const success=()=>{request.result=db;request.onsuccess();};if(blocked){late=success;setImmediate(()=>request.onblocked());}else setImmediate(success);return request;}};
 const bindings={exports:{},WOW_LEDGER_DB:database,WOW_SPEND_LEDGER_INSTALLATION_ENABLED:false,wowLedgerLatchKey:()=>latch,wowLedgerNamespace:()=>namespace,WALLET_SPEND_PROFILE_LOCK:'public-profile-lock',
  location:{protocol:'chrome-extension:',hostname:id,pathname:'/controlled-stock-funding.html',search:'',hash:''},chrome,indexedDB,
  navigator:{locks:{async request(name,options,work){locks.push({name,mode:options.mode});if(options.signal.aborted)throw Error('aborted');counts.activeLocks++;try{return await work();}finally{counts.activeLocks--;}}}},
  setTimeout:fn=>{timers.add(fn);return fn;},clearTimeout:fn=>timers.delete(fn)};
 new Function(...Object.keys(bindings),emitted)(...Object.values(bindings));
 return{inspect:()=>bindings.exports.inspectLockedStockFundingStorage({mode:'locked-storage-readback-v1',extensionId:id,walletFingerprint:fingerprint}),counts,listeners,locks,timers,release:()=>late(),releaseMetadata:()=>lateMetadata([]),retireTransaction:()=>lateTransaction(),expire:()=>{for(const fn of [...timers])fn();}};
}
test('positive absent latch/database classifies only a legacy candidate and never opens values',async()=>{
 const f=model(),result=await f.inspect();assert.equal(result.classification,'legacy-candidate');assert.equal(result.financialAuthority,false);assert.equal(result.walletIdentityAuthenticated,false);
 assert.equal(f.counts.opens,0);assert.equal(f.counts.values,0);assert.equal(f.counts.writes,0);assert.deepEqual(f.locks,[{name:'public-profile-lock',mode:'shared'},{name:'smirk-wow-ledger-owner:'+namespace,mode:'exclusive'}]);assert.equal(f.listeners.size,0);assert.equal(f.timers.size,0);
});
test('existing database uses only readonly getKey and distinguishes marker/namespace states',async()=>{
 for(const [marker,record,classification]of[[false,false,'legacy-candidate'],[false,true,'orphan-namespace-present'],[true,false,'incomplete-enrollment'],[true,true,'enrollment-present-unverified']]){
  const f=model({marker,record,present:true}),result=await f.inspect();assert.equal(result.classification,classification);assert.equal(result.ledgerAuthenticated,false);assert.equal(f.counts.values,0);assert.equal(f.counts.writes,0);assert.ok(f.counts.getKeys>0);assert.equal(f.counts.opens,f.counts.closes);
 }
});
test('missing keystore or metadata API refuses before any database value access',async()=>{
 for(const options of[{keystore:false},{api:false}]){const f=model(options);await assert.rejects(f.inspect());assert.equal(f.counts.opens,0);assert.equal(f.counts.values,0);}
});
test('storage changes and unknown schema refuse instead of claiming legacy health',async()=>{
 for(const options of[{changed:true},{present:true,schema:false}]){const f=model(options);await assert.rejects(f.inspect());assert.equal(f.counts.values,0);assert.equal(f.counts.writes,0);assert.equal(f.listeners.size,0);}
});
test('a blocked native open expires without eligibility and its late database is retired',async()=>{
 const f=model({present:true,blocked:true}),task=f.inspect();let terminal=false;void task.then(()=>{terminal=true;},()=>{terminal=true;});await new Promise(resolve=>setImmediate(resolve));
 f.expire();await assert.rejects(task);assert.equal(terminal,true);f.release();assert.equal(f.counts.closes,1);assert.equal(f.counts.values,0);assert.equal(f.counts.writes,0);assert.equal(f.listeners.size,0);
});

test('stalled storage and database metadata expire and late completion cannot publish eligibility',async()=>{
 for(const options of[{keyStall:true},{databaseStall:true}]){
  const f=model(options),task=f.inspect();await new Promise(resolve=>setImmediate(resolve));f.expire();await assert.rejects(task);
  f.releaseMetadata();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.counts.values,0);assert.equal(f.counts.writes,0);assert.equal(f.listeners.size,0);assert.equal(f.timers.size,0);
 }
});


test('deadline retains both locks until an already-started readonly transaction aborts',async()=>{
 const f=model({present:true,transactionStall:true}),task=f.inspect();let terminal=false,published=false;
 void task.then(()=>{terminal=true;published=true;},()=>{terminal=true;});
 for(let turn=0;turn<10&&!f.counts.getKeys;turn++)await new Promise(resolve=>setImmediate(resolve));assert.ok(f.counts.getKeys>0);assert.equal(f.counts.activeLocks,2);
 f.expire();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.counts.aborts,1);assert.equal(terminal,false);assert.equal(f.counts.activeLocks,2);
 f.retireTransaction();await assert.rejects(task);assert.equal(f.counts.activeLocks,0);assert.equal(published,false);assert.equal(f.counts.values,0);assert.equal(f.listeners.size,0);assert.equal(f.counts.closes,1);
});
