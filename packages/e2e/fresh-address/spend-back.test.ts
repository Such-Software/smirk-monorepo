import '../../extension/src/popup/__tests__/_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HDKey } from '@scure/bip32';
import { p2wpkh, RawTx, Transaction } from '@scure/btc-signer';
import { deriveBip84KeyAt, utxoAddressAt, type BackendCapabilities } from '@smirk/core';
import { fromAtomic, toAtomic } from '../fixtures/live-send';
import { examples, type Evidence } from './replay';
import { claimMockReturn, verifyMockReturn, type Coin } from './spend-back';

function sample(coin: Coin) {
  const xpub = () => HDKey.fromMasterSeed(randomBytes(32)).publicExtendedKey;
  const wallets = {alice:xpub(),bob:xpub(),carol:xpub()};
  const recipient = coin==='btc'?'bob':'carol';
  const owner = wallets[recipient], index = 7;
  const issued = utxoAddressAt(coin,owner,0,index), alice = utxoAddressAt(coin,wallets.alice,0,0);
  const key = (account:string,i:number)=>deriveBip84KeyAt(account,0,i).publicKey;
  const amount = toAtomic(coin,examples[coin].amount), fee = 222n;
  const input = (txid:Uint8Array,i:number)=>({txid,index:i,sequence:0xfffffffd,finalScriptSig:new Uint8Array()});
  const output = (pub:Uint8Array,value:bigint)=>({script:p2wpkh(pub).script,amount:value});
  // Dummy witness bytes only. Neither wire is signed or broadcastable.
  const fields = {version:2,segwitFlag:true,lockTime:0};
  const payment = RawTx.encode({...fields,inputs:[input(randomBytes(32),0)],
    witnesses:[[Uint8Array.of(1),key(wallets.alice,0)]],
    outputs:[output(key(wallets.alice,1),amount),output(key(owner,index),amount)]});
  const funded = Transaction.fromRaw(payment).id;
  const spend = RawTx.encode({...fields,inputs:[input(Buffer.from(funded,'hex'),1)],
    witnesses:[[Uint8Array.of(1),key(owner,index)]],outputs:[output(key(wallets.alice,0),amount-fee)]});
  const returned = Transaction.fromRaw(spend).id;
  const scope = '0596bc83-d10a-4393-9a70-d1d018f26d37';
  const capabilities = {chains:{[coin]:{enabled:true,network:'mainnet'}},receive:{[coin]:{
    allocation_scope:scope,allocation_version:2,allocation_max_index:999,activity_multi:true,max_addresses:32,
  }}} as unknown as BackendCapabilities;
  const point = funded+':1';
  const scan = (profile:string)=>({profile,wallet:recipient,capabilities,complete:true,
    outputs:[{txid:funded,input:point,account:0,index,amount,unlocked:true}]});
  const show = (value:bigint)=>fromAtomic(coin,value)+' '+coin.toUpperCase();
  const leg = (txid:string,destination:string,amount:bigint)=>({coin,txid,destination,amount,fee,confirmations:1,
    submissions:1,message:['Send '+show(amount)+' to '+destination,'Maximum network fee: '+show(fee),
      'Total debit: '+show(amount+fee)].join('\n')});
  const evidence: Evidence = {scope,recipient,grant:{index,primary:utxoAddressAt(coin,owner,0,0),
    displayed:issued,derived:issued},returnAddress:alice,openingBalance:0n,funding:leg(funded,issued,amount),
    before:scan('original'),restored:scan('clean'),sweep:{...leg(returned,alice,amount-fee),inputs:[point],profile:'clean'},
    returned:{txid:returned,credit:amount-fee,recipientRemainder:0n},nextIndex:index+1};
  return {wallets,evidence,wire:{funding:Buffer.from(payment).toString('hex'),spend:Buffer.from(spend).toString('hex'),feeRate:2}};
}

for (const coin of ['btc','ltc'] as const) {
  test(coin+' exact funded outpoint returns to Alice after restore',()=>{
    const {wallets,evidence,wire} = sample(coin);
    verifyMockReturn(coin,wallets,evidence,wire);
    assert.throws(()=>verifyMockReturn(coin,{...wallets,bob:wallets.carol,carol:wallets.bob},evidence,wire));
    assert.throws(()=>verifyMockReturn(coin,wallets,{...evidence,recipient:'alice'},wire));
    const forged = structuredClone(evidence);
    // All three observations claim vout 0, which has the same amount but is change.
    const change = forged.funding.txid+':0';
    forged.before.outputs[0]!.input = forged.restored.outputs[0]!.input = forged.sweep.inputs[0] = change;
    assert.throws(()=>verifyMockReturn(coin,wallets,forged,wire),/Wire/);
    const refuse = (mutate:(tx:ReturnType<typeof RawTx.decode>)=>void)=>{
      const tx = RawTx.decode(Buffer.from(wire.spend,'hex'));
      mutate(tx);
      const changed = RawTx.encode(tx), e = structuredClone(evidence);
      // Keep both receipts consistent with the forged wire. The immutable
      // plan, not a txid disagreement, must still refuse it.
      e.sweep.txid = e.returned.txid = Transaction.fromRaw(changed).id;
      assert.throws(()=>verifyMockReturn(coin,wallets,e,{...wire,spend:Buffer.from(changed).toString('hex')}),/Wire/);
    };
    refuse(tx=>{ tx.inputs[0]!.index=0; });
    refuse(tx=>{ tx.inputs.push({...tx.inputs[0]!,index:0}); tx.witnesses!.push(tx.witnesses![0]!); });
    refuse(tx=>{ tx.outputs.push(tx.outputs[0]!); });
    refuse(tx=>{ tx.outputs[0]!.amount--; });
    refuse(tx=>{ tx.outputs[0]!.script=p2wpkh(deriveBip84KeyAt(wallets.alice,0,1).publicKey).script; });
    refuse(tx=>{ tx.witnesses![0]![1]=deriveBip84KeyAt(wallets.alice,0,0).publicKey; });
  });
}

test('a failed or interrupted mock attempt cannot be repeated in the campaign',()=>{
  const dir = mkdtempSync(join(tmpdir(),'fresh-return-'));
  try {
    claimMockReturn(dir,'btc');
    assert.throws(()=>claimMockReturn(dir,'btc'),/reconcile/);
    claimMockReturn(dir,'ltc');
    assert.throws(()=>claimMockReturn(dir,'ltc'),/reconcile/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
