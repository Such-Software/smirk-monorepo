import './_chrome-stub';
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {NETWORK,p2wpkh,Transaction} from '@scure/btc-signer';
import {secp256k1} from '@noble/curves/secp256k1';
import {hex} from '@scure/base';
import {sha256} from '@noble/hashes/sha256';
import {concatBytes} from '@noble/hashes/utils';
import {WalletKeystore,chainProviders,createUtxoSpendPlan,generateMnemonicPhrase,validateSignedLtcPlan} from '@smirk/core';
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
 await walletKeystore.destroy();const password=crypto.randomUUID();const wallet=await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password,iterations:1000});t.after(()=>walletKeystore.destroy());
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
 return {wallet,reopen:()=>walletKeystore.unlock(password),key,address,plan,database,codec,wires,counts:()=>({reads,signs,posts}),uncertain(){unknown=true;},
  state:()=>codec.open(database.read() as Parameters<typeof codec.open>[0]),
  invoke:(sourceKey=key,sourceAddress=address)=>sweepUtxoKey(asset,sourceKey,sourceAddress,wallet,{authorize:async()=>{}})};
}
for(const asset of ['btc','ltc'] as const){
 test(`${asset} a fresh ordinary send retires only a previous unsigned review`,async t=>{
  const f=await fixture(t,asset),gate=WalletKeystore.utxoSpendGateFor(f.wallet,asset);
  const original=await gate.enterForSend(f.wallet);
  const plan=createUtxoSpendPlan(asset,{inputs:[{...input,ownerAddress:f.wallet.addresses[asset]}],destination:f.wallet.addresses[asset],amount:99779,fee:221,feeRate:2});
  await original.reserve(plan);await original.close();
  const next=await gate.enterForSend(f.wallet);
  try {
    assert.equal(next.excludedInputs().has(`${input.txid}:0`),false);
    await next.reserve(plan);
    assert.equal(f.counts().signs,0);assert.equal(f.counts().posts,0);
  } finally {await next.close();}
 });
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

test('EigenSwap selects and reserves ordinary BTC receive and change paths and persists the exact signed lock before relay',async t=>{
 const {reserveEigenBitcoinLock,readEigenBitcoinCoins,utxoAddressAt,bip84MasterPath}=await import('@smirk/core');
 const f=await fixture(t,'btc');
 const xpub=f.wallet.keys.btc!.accountXpub!;
 const refs=([0,1] as const).map((branch,i)=>({masterPath:bip84MasterPath('btc',branch,i+2),address:utxoAddressAt('btc',xpub,branch,i+2)}));
 const rows=refs.map((ref,i)=>({...ref,txid:(i?'bb':'aa').repeat(32),vout:i,value:60000,height:100}));
 const provider=chainProviders.utxo('btc');
 t.mock.method(provider,'listOutputsMulti',async()=>({status:200,data:{asset:'btc',address:'',utxos:rows}}));
 const lease=await walletKeystore.beginUtxoSpend(f.wallet,'btc');
 try {
   const publicKey=()=>hex.encode(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey()));
   const order=await reserveEigenBitcoinLock(f.wallet,lease,refs,{swapId:'ab'.repeat(16),makerKey:publicKey(),takerKey:publicKey(),principal:100000,fee:500,maximumFee:1000,tipHeight:200,returnPath:bip84MasterPath('btc',1,3)});
   assert.equal((await readEigenBitcoinCoins(f.wallet,lease,refs)).length,0);
   assert.equal(f.state().operations[0]!.state,'ReservedUnsigned');
   const tag=sha256(new TextEncoder().encode('eigenwallet/utxo-ownership/v1'));
   const identity=order.plan.eigenLock!;
   const challenge=sha256(concatBytes(tag,tag,hex.decode(identity.swapId),hex.decode(identity.makerKey),hex.decode(identity.takerKey),sha256(sha256(hex.decode(order.unsignedTx)))));
   const proofs=order.ownershipProofs();
   assert.equal(new Set(proofs.map(proof=>proof.publicKey)).size,2);
   for(const proof of proofs) assert.ok(secp256k1.verify(hex.decode(proof.signature),challenge,hex.decode(proof.publicKey),{format:'der',lowS:true,prehash:false}));
   await assert.rejects(order.submitReviewedLock('00'.repeat(32),async()=>assert.fail('Unexpected recovery callback')),/negotiated transaction/);
   assert.equal(f.counts().posts,0);
   assert.equal((await order.submitReviewedLock(order.txid,async(wire,txid)=>{
     assert.equal(txid,order.txid);
     assert.equal(f.state().operations[0]!.wire,wire);
     assert.equal(f.state().operations[0]!.state,'ExactBroadcastIntent');
   })).ok,true);
   const tx=Transaction.fromRaw(hex.decode(f.wires[0]!));
   assert.equal(tx.id,order.txid);assert.equal(tx.lockTime,200);
   assert.equal(tx.inputsLength,2);
   assert.notDeepEqual(tx.getInput(0).finalScriptWitness![1],tx.getInput(1).finalScriptWitness![1]);
   await assert.rejects(order.releaseBeforeIntent());
 } finally {await lease.close();}
});

test('Bitcoin Core mines an EigenSwap lock signed from two ordinary wallet paths',
 {skip:!process.env.SMIRK_EIGEN_REGTEST_BITCOIND},async t=>{
 const {isolatedBitcoinNode}=await import('./eigenswap-bitcoin-node');
 const node=await isolatedBitcoinNode(t,process.env.SMIRK_EIGEN_REGTEST_BITCOIND!);
 const {reserveEigenBitcoinLock,utxoAddressAt,bip84MasterPath}=await import('@smirk/core');
 const f=await fixture(t,'btc');
 const {deriveBip84KeyAt}=await import('@smirk/core');
 const xpub=f.wallet.keys.btc!.accountXpub!;
 const regtest={...NETWORK,bech32:'bcrt'};
 const refs=([0,1] as const).map((branch,i)=>{
   const index=i+2,publicKey=deriveBip84KeyAt(xpub,branch,index).publicKey;
   return {masterPath:bip84MasterPath('btc',branch,index),address:utxoAddressAt('btc',xpub,branch,index),testAddress:p2wpkh(publicKey,regtest).address!};
 });
 for(const ref of refs) await node.rpc('sendtoaddress',[ref.testAddress,0.0006],true);
 await node.mine();
 const provider=chainProviders.utxo('btc');
 const selected=await node.rpc<{height:number;unspents:{txid:string;vout:number;amount:number;height:number;scriptPubKey:string}[]}>('scantxoutset',['start',refs.map(ref=>'addr('+ref.testAddress+')')]);
 assert.equal(selected.unspents.length,2);
 const rows=selected.unspents.map(coin=>{
   const ref=refs.find((_,i)=>coin.scriptPubKey===hex.encode(p2wpkh(deriveBip84KeyAt(xpub,i as 0|1,i+2).publicKey).script))!;
   return {...ref,txid:coin.txid,vout:coin.vout,height:coin.height,value:Math.round(coin.amount*1e8)};
 });
 t.mock.method(provider,'listOutputsMulti',async()=>({status:200,data:{asset:'btc',address:'',utxos:rows}}));
 t.mock.method(provider,'broadcast',async(wire:string)=>{
   assert.equal(f.state().operations[0]!.wire,wire);
   assert.equal(f.state().operations[0]!.state,'ExactBroadcastIntent');
   return {status:200,data:{txid:await node.rpc<string>('sendrawtransaction',[wire])}} as never;
 });
 const lease=await walletKeystore.beginUtxoSpend(f.wallet,'btc');
 try {
   const maker=secp256k1.utils.randomPrivateKey(),taker=secp256k1.utils.randomPrivateKey();
   const makerKey=hex.encode(secp256k1.getPublicKey(maker)),takerKey=hex.encode(secp256k1.getPublicKey(taker));
   const order=await reserveEigenBitcoinLock(f.wallet,lease,refs,{swapId:'cd'.repeat(16),makerKey,takerKey,principal:100000,fee:500,maximumFee:1000,tipHeight:selected.height,returnPath:refs[1]!.masterPath});
   assert.equal(order.ownershipProofs().length,2);
   assert.equal((await order.submitReviewedLock(order.txid,async(wire,txid)=>{
     assert.equal(txid,order.txid);
     assert.equal(f.state().operations[0]!.wire,wire);
     assert.equal(f.state().operations[0]!.state,'ExactBroadcastIntent');
   })).ok,true);
   await node.mine();
   const mined=await node.rpc<{confirmations:number;vin:{txinwitness:string[]}[];vout:{value:number;scriptPubKey:{hex:string}}[]}>('getrawtransaction',[order.txid,true]);
   assert.ok(mined.confirmations>=1);
   const {verifyEigenBitcoinSpend}=await import('@smirk/core');
   const blockHash=await node.rpc<string>('getbestblockhash');
   const block=await node.rpc<{height:number;tx:string[]}>('getblock',[blockHash]);
   assert.deepEqual(block.tx.slice(1),[order.txid]);
   const proof={raw:await node.rpc<string>('getrawtransaction',[order.txid]),
     header:await node.rpc<string>('getblockheader',[blockHash,false]),
     position:1,merkle:[block.tx[0]!],height:block.height};
   const source=order.plan.inputs[0]!;
   const expected={txid:order.txid, height:block.height,blockHash,fundingTxid:source.txid,vout:source.vout};
   assert.equal(verifyEigenBitcoinSpend(proof,expected).inputIndex,0);
   const {api,readEigenBitcoinSpend}=await import('@smirk/core');
   const previousStyle=api.getWalletApiStyle();
   api.setWalletApiStyle('namespaced');
   t.after(()=>api.setWalletApiStyle(previousStyle));
   let replaced=false;
   t.mock.method(api,'getBitcoinHeader',async(height:number)=>({status:200,data:{height,header:replaced?'00'.repeat(80):proof.header}}));
   const readProof=t.mock.method(api,'getConfirmedBitcoinTransaction',async()=>({status:200,data:proof}));
   const signal=new AbortController().signal;
   assert.equal((await readEigenBitcoinSpend(expected,signal,()=>{})).inputIndex,0);
   readProof.mock.mockImplementationOnce(async()=>{replaced=true;return {status:200,data:proof};});
   await assert.rejects(readEigenBitcoinSpend(expected,signal,()=>{}));
   assert.throws(()=>verifyEigenBitcoinSpend({...proof,position:0},expected));
   assert.throws(()=>verifyEigenBitcoinSpend(proof,{...expected,blockHash:'00'.repeat(32)}));
   assert.throws(()=>verifyEigenBitcoinSpend(proof,{...expected,vout:999}));
   const witnessScript=hex.decode('21'+makerKey+'ad21'+takerKey+'ac');
   const redeem=new Transaction({allowUnknownInputs:true,allowUnknownOutputs:true});
   redeem.addInput({txid:order.txid,index:0,sequence:0xfffffffd});
   redeem.addOutput({script:hex.decode(order.plan.outputs[1]!.script),amount:99500n});
   const sighash=redeem.preimageWitnessV0(0,witnessScript,1,100000n);
   const signature=(key:Uint8Array)=>concatBytes(secp256k1.sign(sighash,key,{lowS:true,prehash:false}).toDERRawBytes(),Uint8Array.of(1));
   redeem.updateInput(0,{finalScriptWitness:[signature(taker),signature(maker),witnessScript]});
   const redeemWire=hex.encode(redeem.toBytes(true,true));
   assert.equal(await node.rpc('sendrawtransaction',[redeemWire]),redeem.id);
   await node.mine();
   const active=await node.rpc<string>('getbestblockhash');
   const redeemBlock=await node.rpc<{height:number;tx:string[]}>('getblock',[active]);
   assert.deepEqual(redeemBlock.tx.slice(1),[redeem.id]);
   const readHeader=async(height:number)=>node.rpc<string>('getblockheader',[await node.rpc<string>('getblockhash',[height]),false]);
   api.getBitcoinHeader=async(height)=>({status:200,data:{height,header:await readHeader(height)}});
   readProof.mock.mockImplementation(async()=>({status:200,data:{height:redeemBlock.height,position:1,merkle:[redeemBlock.tx[0]!],
     raw:redeemWire,header:await readHeader(redeemBlock.height)}}));
   const script=order.plan.outputs[0]!.script;
   t.mock.method(provider,'getHistory',async(address:string)=>{
     assert.ok(address.startsWith('bcrt1q'));
     return {status:200,data:{asset:'btc',address,transactions:[{txid:redeem.id,height:redeemBlock.height}]}};
   });
   const {inspectEigenBitcoinGraph}=await import('@smirk/core');
   const graph=[{kind:'Redeem',txid:redeem.id,fundingTxid:order.txid,vout:0}];
   await assert.rejects(inspectEigenBitcoinGraph(script,graph,signal,()=>{},'Mainnet'));
   const inspect=()=>inspectEigenBitcoinGraph(script,graph,signal,()=>{},'Regtest');
   const confirmed=await inspect();
   assert.deepEqual(confirmed,[{kind:'Redeem',height:redeemBlock.height,txid:redeem.id,blockHash:active}]);
   assert.deepEqual(await inspect(),confirmed);
   t.diagnostic('Regtest lock '+order.txid+' at '+mined.confirmations+' confirmation(s).');
   assert.deepEqual(mined.vout.map(out=>[Math.round(out.value*1e8),out.scriptPubKey.hex]),order.plan.outputs.map(out=>[Number(out.valueAtoms),out.script]));
   assert.deepEqual(new Set(mined.vin.map(input=>input.txinwitness[1])),new Set(refs.map((_,i)=>hex.encode(deriveBip84KeyAt(xpub,i as 0|1,i+2).publicKey))));
 } finally {await lease.close();}
});

// Regression for leaving the final review. The test wallet owns one
// spendable input. A new lease must distinguish abandoned unsigned reviews
// from prior signed intents, independently of what the UI could clean up.
for (const exit of ['decline','navigate','timeout','lock','restart']) {
  test('EigenSwap returns unsigned BTC after ' + exit, async t => {
    const {reserveEigenBitcoinLock, readEigenBitcoinCoins, bip84MasterPath, WalletKeystore} = await import('@smirk/core');
    const f=await fixture(t,'btc'), provider=chainProviders.utxo('btc');
    t.mock.method(provider,'listOutputs',async()=>({status:200,data:{asset:'btc',address:f.wallet.addresses.btc,utxos:[input]}}));
    const signal=new AbortController();
    const lease=await WalletKeystore.utxoSpendGateFor(f.wallet,'btc').enterForSend(f.wallet,signal.signal);
    const pub=()=>hex.encode(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey()));
    try {
      const order=await reserveEigenBitcoinLock(f.wallet,lease,undefined,{swapId:'de'.repeat(16),makerKey:pub(),takerKey:pub(),principal:90000,
        fee:500,maximumFee:1000,tipHeight:20,returnPath:bip84MasterPath('btc',0,0)});
      if (exit==='navigate') signal.abort();
      if (exit==='timeout') {
        const expired=Date.now()+91_000;
        t.mock.method(Date,'now',()=>expired);
      }
      if (exit==='lock') await walletKeystore.lock();
      if (exit==='decline') await order.releaseBeforeIntent();
      else if (exit!=='restart') await assert.rejects(order.releaseBeforeIntent());
      await lease.close();
      const wallet=exit==='lock'?await f.reopen():f.wallet;
      const fresh=await WalletKeystore.utxoSpendGateFor(wallet,'btc').enterForSend(wallet);
      try {
        assert.equal((await readEigenBitcoinCoins(wallet,fresh,undefined)).length,1);
        assert.equal(f.counts().posts,0);
        assert.throws(()=>order.ownershipProofs());
        const codec=await walletKeystore.captureUtxoLedgerCodec(wallet,'btc');
        const state=codec.open(f.database.read() as Parameters<typeof codec.open>[0]);
        assert.equal(state.operations[0]!.state,'ReleasedBeforeIntent');
      } finally { await fresh.close(); }
    } finally { await lease.close(); }
  });
}

test('a failed EigenSwap recovery write keeps the signed intent and prevents relay',async t=>{
 const {reserveEigenBitcoinLock,bip84MasterPath}=await import('@smirk/core');
 const f=await fixture(t,'btc'),provider=chainProviders.utxo('btc');
 t.mock.method(provider,'listOutputs',async()=>({status:200,data:{asset:'btc',address:f.wallet.addresses.btc,utxos:[input]}}));
 const lease=await walletKeystore.beginUtxoSpend(f.wallet,'btc');
 try {
   const pub=()=>hex.encode(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey()));
   const order=await reserveEigenBitcoinLock(f.wallet,lease,undefined,{swapId:'de'.repeat(16),makerKey:pub(),takerKey:pub(),principal:90000,fee:500,maximumFee:1000,tipHeight:20,returnPath:bip84MasterPath('btc',0,0)});
   const result=await order.submitReviewedLock(order.txid,async()=>{throw Error('Fixture recovery storage unavailable.');});
   assert.equal(result.ok,false);assert.equal(f.counts().posts,0);
   assert.equal(f.state().operations[0]!.txid,order.txid);
   assert.equal(f.state().operations[0]!.state,'Unknown');
   await assert.rejects(order.releaseBeforeIntent());
   await lease.close();
   const {signedEigenBitcoinLocks,readEigenBitcoinCoins}=await import('@smirk/core');
   const fresh=await walletKeystore.beginUtxoSpend(f.wallet,'btc');
   try {
     assert.equal((await readEigenBitcoinCoins(f.wallet,fresh,undefined)).length,0);
     const locks=signedEigenBitcoinLocks(fresh,f.wallet);
     assert.equal(locks.length,1);
     assert.equal(locks[0]!.txid,order.txid);
     assert.equal(locks[0]!.state,'Unknown');
     assert.equal(locks[0]!.id,'de'.repeat(16));
     assert.ok(!('wire' in locks[0]!));
     assert.equal(f.counts().posts,0);
   } finally {await fresh.close();}
 } finally {await lease.close();}
});

// Keep the ordinary Desktop review, wallet, encrypted ledger and Bitcoin node in
// one test. Mock the native channel, discovery and XMR. Adapt BTC to regtest RPC.
// The installed private-chain run covers the actual maker and sealed archive.
for (const lostReply of [false, true]) {
  test(`Desktop EigenSwap review to mined lock, relay reply ${lostReply ? 'lost' : 'received'}`,
    { skip: !process.env.SMIRK_EIGEN_REGTEST_BITCOIND, timeout: 45_000 }, async t => {
      const { isolatedBitcoinNode } = await import('./eigenswap-bitcoin-node');
      const { installEigenSetup, submitEigenSetup } = await import('../eigenswap-setup');
      const { installEigenCheckpointReader, eigenCheckpointReader } = await import('../eigenswap-checkpoint');
      const { api } = await import('@smirk/core');
      const node = await isolatedBitcoinNode(t, process.env.SMIRK_EIGEN_REGTEST_BITCOIND!);
      const f = await fixture(t, 'btc');
      await storage.set(`smirk:utxo-addressbook:v1:${f.wallet.fingerprint}:btc`, {
        version: 1, usedReceiveHigh: 0, receiveHigh: 0, changeNext: 0, changeUsedHigh: -1,
      });
      const owner = p2wpkh(f.wallet.keys.btc!.publicKey, { ...NETWORK, bech32: 'bcrt' });
      const source = await node.rpc<string>('sendtoaddress', [owner.address, 0.0005], true);
      await node.mine();
      const scan = await node.rpc<{ height: number; unspents: { txid: string; vout: number; height: number; amount: number }[] }>(
        'scantxoutset', ['start', ['addr(' + owner.address + ')']]);
      assert.equal(scan.unspents.length, 1);
      const coin = scan.unspents[0]!;
      assert.equal(coin.txid, source);
      const provider = chainProviders.utxo('btc');
      const genesis = await node.rpc('getblockhash', [0]);
      const header = await node.rpc('getblockheader', [genesis, false]);
      t.mock.method(api, 'getBitcoinHeader', async (height: number) => ({ status: 200, data: { height, header } }));
      t.mock.method(api, 'getCapabilities', async () => ({ status: 200, data: {} }));
      t.mock.method(provider, 'getHeight', async () => ({ status: 200, data: { height: scan.height } }));
      t.mock.method(chainProviders.lws('xmr'), 'getHeight', async () => ({ status: 200, data: { height: 100 } }));
      t.mock.method(provider, 'listOutputs', async () => ({ status: 200, data: {
        address: f.wallet.addresses.btc, asset: 'btc', utxos: [{ ...coin, value: Math.round(coin.amount * 1e8) }],
      } }));
      const events: string[] = [];
      let expected = '', id = '', mined = '';
      installEigenCheckpointReader(async request => {
        assert.equal(hex.encode(request.slice(33, 49)), id);
        const operation = request[0]!;
        events.push('saved-' + operation);
        if (operation === 5) {
          assert.equal(request[81], 2);
          assert.ok(hex.encode(request.slice(82, 104)) === hex.encode(owner.script));
          const size = new DataView(request.buffer, request.byteOffset).getUint32(104);
          assert.ok(hex.encode(request.slice(108, 108 + size)) === f.state().operations.at(-1)!.wire);
          assert.equal(request[108 + size], 95);
          return { swap_id: id, txid: expected };
        }
        assert.ok(hex.encode(request.slice(81)) === expected);
        return { operation, txid: expected };
      });
      const reader = eigenCheckpointReader(walletKeystore, f.wallet)!;
      t.mock.method(provider, 'broadcast', async (wire: string) => {
        events.push('relay');
        assert.equal(f.state().operations.at(-1)!.state, 'ExactBroadcastIntent');
        assert.ok(f.state().operations.at(-1)!.wire === wire);
        mined = await node.rpc<string>('sendrawtransaction', [wire]);
        if (lostReply) throw Error('Reply lost after Bitcoin Core accepted the lock');
        return { status: 200, data: { txid: mined } };
      });
      const publicKey = () => hex.encode(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey()));
      const makerKey = publicKey(), takerKey = publicKey();
      installEigenSetup(async (order, handle) => {
        id = String(order.id);
        const drafted = Promise.withResolvers<void>();
        const signed = Promise.withResolvers<void>();
        void handle({ action: 'fund', id, makerKey, takerKey, principal: '20000', ratePerKvb: '2000' }, async response => {
          const draft = response as { unsignedTx: string; proofs: unknown[] };
          assert.equal(draft.proofs.length, 1);
          expected = hex.encode(sha256(sha256(hex.decode(draft.unsignedTx))).reverse());
          events.push('draft');
          drafted.resolve();
        }).catch(drafted.reject);
        await drafted.promise;
        void handle({ action: 'approve', txid: expected, principal: '20000', fee: '500', deposit: '0',
          xmr: '20000000000', redeemFee: '300', refundFee: '400', earlyRefundFee: '200', punishFee: '400' },
        async decision => {
          assert.equal(decision,true);
          void handle({action:'sign',txid:expected},async wire => {
          assert.equal(Transaction.fromRaw(hex.decode(String(wire))).id, expected);
          events.push('signed');
          signed.resolve();
          }).catch(signed.reject);
        }).catch(signed.reject);
        await signed.promise;
        return { archive: btoa('a'.repeat(128)), context: btoa('b'.repeat(100)) };
      }, 'Regtest');
      const run = (accept: boolean) => submitEigenSetup(reader, 'fixture', 'peer', {
        makerPeer: 'peer', priceSatPerXmr: '1000000', minSat: '20000', maxSat: '20000', depositRatio: '0',
      }, 20000, 500, new AbortController().signal, async terms => {
        assert.equal(terms.txid, expected);
        assert.equal(f.state().operations.at(-1)!.state, 'ReservedUnsigned');
        events.push('review');
        return accept;
      });
      // A decline releases the same input for a fresh order without a relay.
      await assert.rejects(run(false), /Order canceled/);
      assert.deepEqual(events, ['draft', 'review']);
      assert.equal(f.state().operations.at(-1)!.state, 'ReleasedBeforeIntent');
      assert.deepEqual(await node.rpc('getrawmempool'), []);
      const declinedId = id;
      events.length = 0;
      if (lostReply) await assert.rejects(run(true), /uncertain/);
      else assert.deepEqual(await run(true), { id, txid: expected });
      assert.notEqual(id, declinedId);
      assert.deepEqual(events, ['draft', 'review', 'signed', 'saved-5', 'saved-6', 'relay', ...(lostReply ? [] : ['saved-7'])]);
      assert.equal(mined, expected);
      assert.deepEqual(await node.rpc('getrawmempool'), [expected]);
      assert.equal(f.state().operations.at(-1)!.state, lostReply ? 'Unknown' : 'Submitted');
      await node.mine();
      const proof = await node.rpc<{ confirmations: number; vin: {txid:string;vout:number}[]; vout: {value:number;scriptPubKey:{hex:string}}[] }>(
        'getrawtransaction', [expected, true]);
      assert.equal(proof.confirmations, 1);
      assert.equal(proof.vin.length, 1);
      assert.equal(proof.vin[0]!.txid, source);
      assert.equal(proof.vin[0]!.vout, coin.vout);
      assert.deepEqual(proof.vout.map(o => Math.round(o.value * 1e8)), [20000, 29500]);
      assert.equal(proof.vout[0]!.scriptPubKey.hex, '0020' + hex.encode(sha256(hex.decode('21'+makerKey+'ad21'+takerKey+'ac'))));
      assert.equal(proof.vout[1]!.scriptPubKey.hex, hex.encode(owner.script));
      // Reopening the lease must not make an uncertain input spendable again.
      const lease = await walletKeystore.beginUtxoSpend(f.wallet, 'btc');
      try { assert.ok(lease.excludedInputs().has(source + ':' + coin.vout)); }
      finally { await lease.close(); }
    });
}

for (const late of [false,true]) {
  test('EigenSwap persists before relay when recovery '+(late?'misses the deadline':'takes 65 seconds'), async t => {
    const {reserveEigenBitcoinLock, WalletKeystore, bip84MasterPath}=await import('@smirk/core');
    const f=await fixture(t,'btc'), provider=chainProviders.utxo('btc');
    t.mock.method(provider,'listOutputs',async()=>({status:200,data:{asset:'btc',address:f.wallet.addresses.btc,utxos:[input]}}));
    t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
    const id='bc'.repeat(16);
    const lease=await WalletKeystore.utxoSpendGateFor(f.wallet,'btc').enterForSend(f.wallet,undefined,id);
    try {
      await assert.rejects(lease.reserve(f.plan));
      const pub=()=>hex.encode(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey()));
      const order=await reserveEigenBitcoinLock(f.wallet,lease,undefined,{swapId:id,makerKey:pub(),takerKey:pub(),principal:90000,
        fee:500,maximumFee:1000,tipHeight:20,returnPath:bip84MasterPath('btc',0,0)});
      t.mock.timers.tick(45_000);
      const saving=Promise.withResolvers<void>(),saved=Promise.withResolvers<void>();
      const submission=order.submitReviewedLock(order.txid,async()=>{ saving.resolve(); await saved.promise; });
      await saving.promise;
      t.mock.timers.tick(late?100_001:65_000);
      assert.equal(f.counts().posts,0);
      if(late)assert.equal((await submission).ok,false);
      saved.resolve();
      assert.equal((await submission).ok,!late);
      assert.equal(f.counts().posts,late?0:1);
      assert.equal(f.state().operations[0]!.state,late?'Unknown':'Submitted');
    } finally { t.mock.timers.reset(); await lease.close(); }
  });
}

test('restart between signing and recovery preserves the exact intent and never replays it', async t => {
  const {reserveEigenBitcoinLock, readEigenBitcoinCoins, signedEigenBitcoinLocks, bip84MasterPath}=await import('@smirk/core');
  const f=await fixture(t,'btc'), provider=chainProviders.utxo('btc');
  t.mock.method(provider,'listOutputs',async()=>({status:200,data:{asset:'btc',address:f.wallet.addresses.btc,utxos:[input]}}));
  const lease=await walletKeystore.beginUtxoSpend(f.wallet,'btc');
  const pub=()=>hex.encode(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey()));
  const order=await reserveEigenBitcoinLock(f.wallet,lease,undefined,{swapId:'fe'.repeat(16),makerKey:pub(),takerKey:pub(),principal:90000,
    fee:500,maximumFee:1000,tipHeight:20,returnPath:bip84MasterPath('btc',0,0)});
  const started=Promise.withResolvers<void>(),archive=Promise.withResolvers<void>();
  const pending=order.submitReviewedLock(order.txid,async()=>{started.resolve();await archive.promise;});
  await started.promise;
  await lease.close();
  const fresh=await walletKeystore.beginUtxoSpend(f.wallet,'btc');
  try {
    const [lock]=signedEigenBitcoinLocks(fresh,f.wallet);
    assert.equal(lock?.state,'ExactBroadcastIntent');
    assert.equal(lock?.txid,order.txid);
    assert.equal((await readEigenBitcoinCoins(f.wallet,fresh,undefined)).length,0);
    archive.resolve();
    assert.equal((await pending).ok,false);
    assert.equal(f.counts().posts,0);
    assert.equal(f.state().operations[0]!.state,'ExactBroadcastIntent');
  } finally { archive.resolve(); await fresh.close(); }
});
