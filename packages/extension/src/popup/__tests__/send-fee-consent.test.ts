import './_chrome-stub';
import test from 'node:test';
import {api,chainProviders,type UnlockedWallet} from '@smirk/core';
import {walletKeystore} from '../singletons';
import assert from 'node:assert/strict';
import {approveExactFeeWith,captureSendFeeScope} from '../send-fee-consent';
import {exactCryptonoteFeePlan} from '../cryptonote-fee-plan';
import {assertUnsignedUtxoFeePlan} from '../utxo-fee-plan';
import {Transaction,p2wpkh,NETWORK} from '@scure/btc-signer';
import {base64} from '@scure/base';
import {secp256k1} from '@noble/curves/secp256k1';
import {randomBytes} from 'node:crypto';
import {feeLimitedMoneroOperations} from '@smirk/wasm';
const deferred=()=>{let resolve!:(value:boolean)=>void;const promise=new Promise<boolean>(r=>{resolve=r;});return {promise,resolve};};
const details={asset:'wow' as const,destination:'public recipient',amountAtomic:'100',maxFeeAtomic:'10'};

test('fee approval binds construction and refuses duplicate signing, canceled or revoked consent',async()=>{
 for(const fault of ['cancel','revoked','changed-inputs','changed-recipient','changed-sweep','duplicate','none']){
  let live=true,signs=0;const wait=deferred(),scope={current(){if(!live)throw Error('session changed');}};
  const internal=JSON.stringify({inputs:['one'],destination:'public recipient',sweep:true,amount:'100',fee:'10'});
  const pending=approveExactFeeWith(scope,details,internal,()=>wait.promise);
  if(fault==='revoked')live=false;wait.resolve(fault!=='cancel');
  const perform=async()=>{const approval=await pending;let actual=internal;if(fault.startsWith('changed'))actual=JSON.stringify({fault});approval.consume(actual);signs++;if(fault==='duplicate')approval.consume(actual);};
  if(fault==='none'){await perform();assert.equal(signs,1);}else {await assert.rejects(perform());assert.equal(signs,fault==='duplicate'?1:0);}
 }
});

test('fee review contains only payment facts and decimal totals, never the private plan',async()=>{
 let message='';const privatePlan=JSON.stringify({privateInput:'DO_NOT_DISPLAY',internalDigest:'not-display-evidence'});
 const approval=await approveExactFeeWith({current(){}},details,privatePlan,async value=>{message=value;return true;});
 assert.ok(message.includes(details.destination));assert.match(message,/Maximum network fee/);assert.match(message,/Total debit/);assert.equal(message.includes('DO_NOT_DISPLAY'),false);assert.equal(message.includes('internalDigest'),false);approval.consume(privatePlan);
});

test('exact native sweep quote owns its parameters, fixes recipient amount, and refuses malformed drift',()=>{
 const parameters={inputs:[{output:{amount:'1000'},decoys:[]}],destinations:[{address:'public recipient',amount:'800'}],fee_per_byte:1,fee_mask:1};let calls=0;
 const result=exactCryptonoteFeePlan(parameters,true,json=>{calls++;const parsed=JSON.parse(json);parameters.destinations[0]!.address='foreign recipient';return JSON.stringify({success:true,data:{fee_atomic:'10',input_atomic:'1000',recipient_atomic:parsed.destinations[0].amount}});});
 const frozen=JSON.parse(result.parametersJson);assert.equal(calls,2);assert.equal(frozen.destinations[0].address,'public recipient');assert.equal(frozen.destinations[0].amount,'990');assert.equal(frozen.max_fee,'10');
 for(const data of [{fee_atomic:'1001',input_atomic:'1000',recipient_atomic:'800'},{fee_atomic:'10',input_atomic:'1001',recipient_atomic:'800'},{fee_atomic:'10',input_atomic:'1000',recipient_atomic:'799'},{fee_atomic:'0',input_atomic:'1000',recipient_atomic:'800'}])
  assert.throws(()=>exactCryptonoteFeePlan(parameters,false,()=>JSON.stringify({success:true,data})));
 assert.throws(()=>exactCryptonoteFeePlan(parameters,false,()=>JSON.stringify({success:false})));assert.throws(()=>exactCryptonoteFeePlan(parameters,false,()=>'{malformed'));
});

test('owning wrapper refuses an isolated old API and forwards mandatory max_fee through the current API',()=>{
 let signs=0,seen='';const old=feeLimitedMoneroOperations({sign_transaction(){signs++;return '{}';}});
 assert.throws(()=>old.quoteTransaction('{}'),/cannot quote/);assert.throws(()=>old.signTransaction('{}'),/cannot enforce/);assert.equal(signs,0);
 const current=feeLimitedMoneroOperations({quote_transaction(){return '{}';},sign_transaction(json:string){signs++;seen=json;return '{}';}});
 assert.throws(()=>current.signTransaction('{}'),/maximum fee/);assert.equal(signs,0);
 const approved=JSON.stringify({max_fee:'10',inputs:[],destinations:[]});current.signTransaction(approved);assert.equal(signs,1);assert.equal(seen,approved);
});

test('actual unsigned PSBT fee, input and recipient mutations refuse before signing',()=>{
 const owner=p2wpkh(secp256k1.getPublicKey(randomBytes(32),true),NETWORK),recipient=p2wpkh(secp256k1.getPublicKey(randomBytes(32),true),NETWORK),foreign=p2wpkh(secp256k1.getPublicKey(randomBytes(32),true),NETWORK);
 const input={txid:randomBytes(32).toString('hex'),vout:0,value:10000,ownerAddress:owner.address!};
 const plan={asset:'btc' as const,inputs:[input],destination:recipient.address!,amount:7000,changeAddress:owner.address!,change:2000,fee:1000};
 const psbt=(fault:string)=>{const tx=new Transaction();tx.addInput({txid:input.txid,index:0,witnessUtxo:{script:owner.script,amount:BigInt(fault==='input-value'?10001:10000)}});if(fault==='input-count')tx.addInput({txid:randomBytes(32).toString('hex'),index:0,witnessUtxo:{script:owner.script,amount:1n}});tx.addOutputAddress(fault==='recipient'?foreign.address!:recipient.address!,7000n,NETWORK);tx.addOutputAddress(owner.address!,BigInt(fault==='fee'?1999:2000),NETWORK);return base64.encode(tx.toPSBT());};
 assert.doesNotThrow(()=>assertUnsignedUtxoFeePlan(psbt('none'),plan));for(const fault of ['fee','input-value','input-count','recipient'])assert.throws(()=>assertUnsignedUtxoFeePlan(psbt(fault),plan));
});

test('wallet, backend, provider epoch and native document changes revoke pending fee consent',async t=>{
 t.mock.method(walletKeystore,'assertUnlockedWallet',()=>{});
 const wallet={fingerprint:'public-fixture',keys:{},addresses:{wow:'public-source'}} as unknown as UnlockedWallet;
 const original=chainProviders.lws('wow'),backend=api.getBaseUrl();
 try{for(const fault of ['wallet','backend','provider','document']){
  const controller=new AbortController(),scope=captureSendFeeScope(wallet,'wow',controller.signal),wait=deferred();
  const pending=approveExactFeeWith(scope,details,'private plan',()=>wait.promise);
  if(fault==='wallet')wallet.fingerprint+='-changed';
  if(fault==='backend'){api.setBaseUrl('https://fee-source.invalid/api');api.setBaseUrl(backend);}
  if(fault==='provider'){chainProviders.setLws('wow',{...original} as typeof original);chainProviders.setLws('wow',original);}
  if(fault==='document')controller.abort();
  wait.resolve(true);await assert.rejects(pending);wallet.fingerprint='public-fixture';
 }}finally{api.setBaseUrl(backend);chainProviders.setLws('wow',original);}
});
