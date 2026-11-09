import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import ts from 'typescript';
const source=readFileSync(new URL('../../packages/e2e/fixtures/controlled-funding-memory-producer.ts',import.meta.url),'utf8'),parsed=ts.createSourceFile('memory.ts',source,ts.ScriptTarget.Latest,true);
const body=parsed.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(parsed)).join('\n'),emitted=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
function model({lockError=false,load,entropyError=false,key=new Uint8Array(32).fill(13)}={}){
 const effects={created:0,locked:0,cleared:0},privateKey=key,keys=Object.fromEntries(['btc','ltc','xmr','wow','grin'].map(asset=>[asset,{privateKey,publicKey:new Uint8Array([1,2]),publicSpendKey:new Uint8Array([3,4])}]));
 const wallet={fingerprint:'modeled-original',addresses:{ltc:'modeled-ltc',wow:'modeled-wow'},keys},expected={walletFingerprint:wallet.fingerprint,sourceAddresses:{...wallet.addresses},authenticatedPublicKeysSha256:createHash('sha256').update(canonical(['btc','ltc','xmr','wow','grin'].map(asset=>({asset,public_key:Buffer.from(asset==='xmr'||asset==='wow'?keys[asset].publicSpendKey:keys[asset].publicKey).toString('hex')})))).digest('hex')};
 const runtime={walletKeystore:{createWallet:async()=>{effects.created++;return wallet;},assertUnlockedWallet:value=>assert.equal(value,wallet),lock:async()=>{effects.locked++;if(lockError)throw Error('modeled retirement refusal');}},clear:()=>{effects.cleared++;}},exports={};
 const fakeHash=()=>({update:()=>({digest:()=> '6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0'})});
 let calls=0;const hash=algorithm=>++calls===1?fakeHash():createHash(algorithm);
 new Function('exports','randomBytes','createHash','loadMemoryProducer','btcLtcFreshAddrsEnabled','globalThis',emitted)(exports,entropyError?()=>{throw Error("modeled entropy failure");}:randomBytes,hash,async bytes=>{if(load)await load(bytes);return runtime;},()=>false,{});
 return{...exports,effects,expected};
}
test('synchronous single borrow zeros the actual handed-off copy and retires RAM owners',async()=>{
 const owner=model();let borrowed;const result=await owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,borrow=>{borrow(key=>{borrowed=key;assert.equal(key.length,32);});assert.throws(()=>borrow(()=>{}));return undefined;});
 assert.equal(result,undefined);assert.ok(borrowed.every(value=>value===0));assert.deepEqual(owner.effects,{created:1,locked:1,cleared:1});
 await assert.rejects(owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,()=>{}),/already_attempted/);
});
test('mismatched authenticated facts cannot borrow but still retire the temporary wallet',async()=>{
 const owner=model();let used=false;await assert.rejects(owner.withExistingOutboxRoot('fictional',new Uint8Array(1),{...owner.expected,authenticatedPublicKeysSha256:'wrong'},()=>{used=true;}),/authenticated_keys_binding/);
 assert.equal(used,false);assert.deepEqual(owner.effects,{created:1,locked:1,cleared:1});
});
test('callback failure or async borrow is refused and the handed-off bytes are zeroed',async()=>{
 for(const mode of['throw','async']){const owner=model();let borrowed;await assert.rejects(owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,borrow=>borrow(key=>{borrowed=key;if(mode==='throw')throw Error('modeled owner refusal');return Promise.resolve();})));assert.ok(borrowed.every(value=>value===0));assert.deepEqual(owner.effects,{created:1,locked:1,cleared:1});}
});
test('failure to lock still clears RAM state and refuses successful retirement',async()=>{
 const owner=model({lockError:true});await assert.rejects(owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,borrow=>borrow(()=>{})),error=>error.message==='funding_memory_cleanup_unknown'&&error.errors.some(item=>item.message==='modeled retirement refusal'));assert.deepEqual(owner.effects,{created:1,locked:1,cleared:1});
});
test('unborrowed roots and asynchronous owner callbacks refuse',async()=>{
 for(const callback of[()=>42,borrow=>{borrow(()=>{});return Promise.resolve();}]){const owner=model();await assert.rejects(owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,callback));assert.deepEqual(owner.effects,{created:1,locked:1,cleared:1});}
});

test('wallet module bytes are captured before an asynchronous loader can observe caller mutation',async()=>{
 let release,retained;const held=new Promise(resolve=>{release=resolve;}),owner=model({load:async bytes=>{retained=bytes;await held;}}),input=new Uint8Array([1,2,3]);
 const task=owner.withExistingOutboxRoot('fictional',input,owner.expected,borrow=>borrow(()=>{}));input.fill(9);assert.deepEqual([...retained],[1,2,3]);release();await task;assert.deepEqual([...retained],[1,2,3]);
});

test('malformed or zero BTC root never reaches the trusted callback',async()=>{
 for(const key of[new Uint8Array(31).fill(1),new Uint8Array(32),Array(32).fill(1)]){const owner=model({key});let used=false;await assert.rejects(owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,borrow=>borrow(()=>{used=true;})),/funding_memory_btc_key_shape/);assert.equal(used,false);assert.deepEqual(owner.effects,{created:1,locked:1,cleared:1});}
});

test('entropy failure occurs inside cleanup scope and primary survives a simultaneous lock failure',async()=>{
 for(const lockError of[false,true]){const owner=model({entropyError:true,lockError});let caught;try{await owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,()=>{});}catch(error){caught=error;}
  assert.ok(caught);assert.equal(lockError?caught.cause.message:caught.message,'modeled entropy failure');assert.deepEqual(owner.effects,{created:0,locked:1,cleared:1});if(lockError)assert.ok(caught.errors.some(error=>error.message==='modeled retirement refusal'));
 }
});

function modeledLoader({failAt=0,replaceAt=0,clearError=false}={}){
 const input=readFileSync(new URL('../fund-basicswap-from-smirk.ts',import.meta.url),'utf8'),file=ts.createSourceFile('fund.ts',input,ts.ScriptTarget.Latest,true),fn=file.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='loadMemoryProducer');
 const transformed=ts.transform(fn,[context=>root=>{const visit=node=>ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword?context.factory.createCallExpression(context.factory.createIdentifier('importForMemoryTest'),undefined,node.arguments):ts.visitEachChild(node,visit,context);return ts.visitNode(root,visit);}]);
 const emitted=ts.transpileModule('let producer;let producerRetired=false;'+ts.createPrinter().printNode(ts.EmitHint.Unspecified,transformed.transformed[0],file),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;transformed.dispose();
 const owned={},foreign={},realm={},effects={cleared:0},primary=Error('modeled initialization failure');let calls=0;const exports={};
 const importer=async()=>{calls++;if(calls===replaceAt)Object.defineProperty(realm,'chrome',{value:foreign,configurable:true});if(calls===failAt)throw primary;return{initialize:async()=>{},send:()=>{}};};
 new Function('exports','memoryChrome','globalThis','need','importForMemoryTest','ROOT','join','sourceFile','FundingRefusal',emitted)(exports,()=>({api:owned,clear:()=>{effects.cleared++;if(clearError)throw Error('modeled clear failure');}}),realm,(ok,cause)=>{if(!ok)throw Error(cause);},importer,'/unused',()=>'',()=>{throw Error('unadmitted default bytes');},Error);
 return{load:exports.loadMemoryProducer,realm,owned,foreign,effects,primary};
}
test('actual loader body retires its adapter on each failed dependency import',async()=>{
 for(const failAt of[1,2,3]){const owner=modeledLoader({failAt});await assert.rejects(owner.load(new Uint8Array([1])),error=>error===owner.primary);assert.equal(owner.realm.chrome,undefined);assert.equal(owner.effects.cleared,1);}
});
test('actual loader preserves initialization cause and refuses replaced global ownership',async()=>{
 const owner=modeledLoader({failAt:2,replaceAt:2,clearError:true});let caught;try{await owner.load(new Uint8Array([1]));}catch(error){caught=error;}
 assert.equal(caught.cause,owner.primary);assert.ok(caught.errors.includes(owner.primary));assert.ok(caught.errors.some(error=>error.message==='modeled clear failure'));assert.equal(owner.realm.chrome,owner.foreign);
});
test('successful loader clear removes only its own exact adapter',async()=>{
 const owner=modeledLoader(),runtime=await owner.load(new Uint8Array([1]));assert.equal(owner.realm.chrome,owner.owned);Object.defineProperty(owner.realm,'chrome',{value:owner.foreign,configurable:true});assert.throws(()=>runtime.clear());assert.equal(owner.effects.cleared,1);assert.equal(owner.realm.chrome,owner.foreign);Object.defineProperty(owner.realm,'chrome',{value:owner.owned,configurable:true});runtime.clear();assert.equal(owner.realm.chrome,undefined);
});

test('Buffer subclass inputs are copied before hashing and private borrowing',async()=>{
 let release,retained;const held=new Promise(resolve=>{release=resolve;}),key=Buffer.alloc(32,17),owner=model({key,load:async bytes=>{retained=bytes;await held;}}),input=Buffer.from([1,2,3]);let borrowed;
 const task=owner.withExistingOutboxRoot('fictional',input,owner.expected,borrow=>borrow(bytes=>{borrowed=bytes;}));input.fill(9);assert.deepEqual([...retained],[1,2,3]);release();await task;assert.ok(borrowed.every(value=>value===0));assert.ok(key.every(value=>value===17));
});

test('a cleared or failed loader is permanently retired within its process',async()=>{
 const success=modeledLoader(),runtime=await success.load(new Uint8Array([1]));runtime.clear();await assert.rejects(success.load(new Uint8Array([1])),/memory_producer_retired/);
 const failed=modeledLoader({failAt:1});await assert.rejects(failed.load(new Uint8Array([1])));await assert.rejects(failed.load(new Uint8Array([1])),/memory_producer_retired/);
});

test('rejecting prohibited async callbacks are observed after immediate key zeroing and cleanup',async()=>{
 for(const mode of['borrow','owner']){const owner=model();let keyRef;const rejected=async()=>{await new Promise(resolve=>setImmediate(resolve));throw Error('modeled prohibited async failure');};
  await assert.rejects(owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,borrow=>{if(mode==='owner')return rejected();return borrow(key=>{keyRef=key;return rejected();});}));
  if(keyRef)assert.ok(keyRef.every(value=>value===0));assert.deepEqual(owner.effects,{created:1,locked:1,cleared:1});await new Promise(resolve=>setImmediate(resolve));
 }
});
