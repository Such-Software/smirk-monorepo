import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import ts from 'typescript';
const source=readFileSync(new URL('../../packages/e2e/fixtures/controlled-funding-memory-producer.ts',import.meta.url),'utf8'),parsed=ts.createSourceFile('memory.ts',source,ts.ScriptTarget.Latest,true);
const body=parsed.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(parsed)).join('\n'),emitted=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
function model({lockError=false}={}){
 const effects={created:0,locked:0,cleared:0},privateKey=new Uint8Array(32).fill(13),keys=Object.fromEntries(['btc','ltc','xmr','wow','grin'].map(asset=>[asset,{privateKey,publicKey:new Uint8Array([1,2]),publicSpendKey:new Uint8Array([3,4])}]));
 const wallet={fingerprint:'modeled-original',addresses:{ltc:'modeled-ltc',wow:'modeled-wow'},keys},expected={walletFingerprint:wallet.fingerprint,sourceAddresses:{...wallet.addresses},authenticatedPublicKeysSha256:createHash('sha256').update(canonical(['btc','ltc','xmr','wow','grin'].map(asset=>({asset,public_key:Buffer.from(asset==='xmr'||asset==='wow'?keys[asset].publicSpendKey:keys[asset].publicKey).toString('hex')})))).digest('hex')};
 const runtime={walletKeystore:{createWallet:async()=>{effects.created++;return wallet;},assertUnlockedWallet:value=>assert.equal(value,wallet),lock:async()=>{effects.locked++;if(lockError)throw Error('modeled retirement refusal');}},clear:()=>{effects.cleared++;}},exports={};
 const fakeHash=()=>({update:()=>({digest:()=> '6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0'})});
 let calls=0;const hash=algorithm=>++calls===1?fakeHash():createHash(algorithm);
 new Function('exports','randomBytes','createHash','loadMemoryProducer','btcLtcFreshAddrsEnabled','globalThis',emitted)(exports,randomBytes,hash,async()=>runtime,()=>false,{});
 return{...exports,effects,expected};
}
test('synchronous single borrow zeros the actual handed-off copy and retires RAM owners',async()=>{
 const owner=model();let borrowed;const result=await owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,borrow=>{borrow(key=>{borrowed=key;assert.equal(key.length,32);});assert.throws(()=>borrow(()=>{}));return 42;});
 assert.equal(result,42);assert.ok(borrowed.every(value=>value===0));assert.deepEqual(owner.effects,{created:1,locked:1,cleared:1});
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
 const owner=model({lockError:true});await assert.rejects(owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,borrow=>borrow(()=>{})),/modeled retirement refusal/);assert.deepEqual(owner.effects,{created:1,locked:1,cleared:1});
});
test('unborrowed roots and asynchronous owner callbacks refuse',async()=>{
 for(const callback of[()=>42,borrow=>{borrow(()=>{});return Promise.resolve();}]){const owner=model();await assert.rejects(owner.withExistingOutboxRoot('fictional',new Uint8Array(1),owner.expected,callback));assert.deepEqual(owner.effects,{created:1,locked:1,cleared:1});}
});
