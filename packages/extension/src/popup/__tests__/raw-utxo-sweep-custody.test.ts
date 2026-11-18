import './_chrome-stub';
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {NETWORK,p2wpkh,Transaction} from '@scure/btc-signer';
import {secp256k1} from '@noble/curves/secp256k1';
import {hex} from '@scure/base';
import {chainProviders,createUtxoSpendPlan,generateMnemonicPhrase,validateSignedLtcPlan} from '@smirk/core';
import {walletKeystore,storage} from '../singletons';
import {sweepUtxoKey} from '../tip-claim-handler';

const LTC={bech32:'ltc',pubKeyHash:0x30,scriptHash:0x32,wif:0xb0};
const input={txid:'ab'.repeat(32),vout:0,value:100000,height:10};
// This terminal in-memory IDB adapter exercises actual encrypted Core CAS and
// lease ownership. It does not qualify browser persistence or crash durability.
function memoryDatabase(t:TestContext,initial:unknown){
 let row=structuredClone(initial),closed=0;
 const db={version:1,objectStoreNames:{length:1,contains:(name:string)=>name==='wallets'},close(){closed++;},onversionchange:null,
  transaction(_store:string,_mode:string,options?:{durability:string}){
   let pending=0,aborted=false;
   const tx={durability:options?.durability,oncomplete:null as null|(()=>void),onabort:null as null|(()=>void),onerror:null,
    abort(){aborted=true;queueMicrotask(()=>tx.onabort?.());},objectStore:()=>({
     get:()=>request(structuredClone(row)),put:(value:unknown)=>{row=structuredClone(value);return request(undefined);},
    })};
   function request(result:unknown){pending++;const req={result,onsuccess:null as null|(()=>void),onerror:null};queueMicrotask(()=>{if(aborted)return;req.onsuccess?.();pending--;if(!pending)queueMicrotask(()=>{if(!aborted&&!pending)tx.oncomplete?.();});});return req;}
   return tx;
  }};
 const old=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
 Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open(){const request={result:db,onsuccess:null as null|(()=>void)};queueMicrotask(()=>request.onsuccess?.());return request;}}});
 t.after(()=>{if(old)Object.defineProperty(globalThis,'indexedDB',old);else Reflect.deleteProperty(globalThis,'indexedDB');});
 return {read:()=>structuredClone(row),closed:()=>closed};
}
async function fixture(t:TestContext,asset:'btc'|'ltc'){
 await walletKeystore.destroy();const wallet=await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password:'synthetic-only',iterations:1000});t.after(()=>walletKeystore.destroy());
 const codec=await walletKeystore.captureUtxoLedgerCodec(wallet,asset),genesis='11'.repeat(32);
 const state={...(asset==='btc'?{asset:'btc' as const}:{}),schema:1 as const,namespace:codec.namespace,genesis,revision:0,fence:'22'.repeat(32),operations:[]};
 const database=memoryDatabase(t,codec.seal(state));
 await storage.set(`smirk_${asset}_spend_required_v1:${wallet.fingerprint}`,{schema:1,fingerprint:wallet.fingerprint,namespace:codec.namespace,genesis,state:'Enrolled'});
 const provider=chainProviders.utxo(asset);let reads=0,signs=0,posts=0,unknown=false;const wires:string[]=[];
 t.mock.method(provider,'listOutputs',async()=>{reads++;return {status:200,data:{utxos:[input]}} as never;});
 t.mock.method(provider,'estimateFee',async()=>({status:200,data:{model:'rate-estimate',fast:3,normal:2,slow:1}}));
 t.mock.method(provider,'broadcast',async(wire:string)=>{posts++;wires.push(wire);const retained=codec.open(database.read() as Parameters<typeof codec.open>[0]).operations[0]!;assert.equal(retained.state,'ExactBroadcastIntent');assert.equal(retained.attempted,true);assert.equal(retained.wire,wire);if(unknown)throw Error('Synthetic uncertain submission');return {status:200,data:{txid:Transaction.fromRaw(hex.decode(wire)).id}} as never;});
 const original=Transaction.prototype.sign;t.mock.method(Transaction.prototype,'sign',function(this:Transaction,...args:Parameters<typeof original>){signs++;return original.apply(this,args);});
 t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected external request');});
 const key=new Uint8Array(32).fill(7),address=p2wpkh(secp256k1.getPublicKey(key,true),asset==='btc'?NETWORK:LTC).address!;
 const plan=createUtxoSpendPlan(asset,{inputs:[{...input,ownerAddress:address}],destination:wallet.addresses[asset],amount:99779,fee:221,feeRate:2});
 return {wallet,key,address,plan,database,codec,wires,counts:()=>({reads,signs,posts}),uncertain(){unknown=true;},
  state:()=>codec.open(database.read() as Parameters<typeof codec.open>[0]),
  invoke:(sourceKey=key,sourceAddress=address)=>sweepUtxoKey(asset,sourceKey,sourceAddress,wallet,{authorize:async()=>{}})};
}
for(const asset of ['btc','ltc'] as const){
 test(`${asset} raw sweep cannot sign a reserved current-wallet outpoint`,async t=>{
  const f=await fixture(t,asset),lease=await walletKeystore.beginUtxoSpend(f.wallet,asset);assert.equal(lease.mode,'ledger');
  await lease.reserve(createUtxoSpendPlan(asset,{inputs:[{...input,ownerAddress:f.wallet.addresses[asset]}],destination:f.wallet.addresses[asset],amount:99779,fee:221,feeRate:2}));await lease.close();
  const result=await f.invoke(f.wallet.keys[asset].privateKey,f.wallet.addresses[asset]);assert.equal(result.ok,false);assert.equal(f.counts().signs,0);assert.equal(f.counts().posts,0);
  const reopened=await walletKeystore.beginUtxoSpend(f.wallet,asset);assert.ok(reopened.excludedInputs().has(`${input.txid}:0`));await reopened.close();assert.ok(f.database.closed()>0);
 });
 test(`${asset} external tip records the exact signed plan before submission and retains unknown`,async t=>{
  const f=await fixture(t,asset);f.uncertain();const result=await f.invoke();assert.equal(result.ok,false);assert.equal(f.counts().posts,1);assert.equal(f.counts().signs,1);
  const row=f.state().operations[0]!;assert.equal(row.state,'Unknown');assert.equal(row.attempted,true);assert.equal(row.wire,f.wires[0]);assert.equal(row.txid,validateSignedLtcPlan(f.plan,row.wire!).txid);
  const again=await f.invoke();assert.equal(again.ok,false);assert.equal(f.counts().posts,1);assert.equal(f.counts().signs,1);assert.equal(f.state().operations[0]!.wire,row.wire);
 });
 test(`${asset} external tip succeeds while mismatched key/address refuses before provider and closes`,async t=>{
  const f=await fixture(t,asset);await assert.rejects(f.invoke(new Uint8Array(32).fill(8)));assert.deepEqual(f.counts(),{reads:0,signs:0,posts:0});
  const result=await f.invoke();assert.equal(result.ok,true);assert.equal(f.counts().signs,1);assert.equal(f.counts().posts,1);assert.equal(f.state().operations[0]!.state,'Submitted');
  const reopened=await walletKeystore.beginUtxoSpend(f.wallet,asset);await reopened.close();
 });
}
