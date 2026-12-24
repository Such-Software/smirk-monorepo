import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { HDKey } from '@scure/bip32';
import { p2wpkh, RawTx } from '@scure/btc-signer';
import { utxoAddressAt, deriveBip84KeyAt } from '@smirk/core';
import { authorize } from './payment';
import { campaignTerms, verifiedReply, approvedFee, chooseInput, inventory, proveWire, terms, type Activity } from './payment-terms';
import { fromAtomic } from '../fixtures/live-send';

const read=async()=>new Response();
const relay=async()=>new Response();
for(const asset of ['btc','ltc'] as const){
  const config=campaignTerms(asset,{asset,prior:asset==='btc'?820:12000});
  test(asset+' requires a bounded matching private baseline',()=>{
    for(const prior of [undefined,-1,'0',0.5,terms[asset].fund,NaN]) assert.throws(()=>campaignTerms(asset,{asset,prior}));
    assert.throws(()=>campaignTerms(asset,{asset:'other',prior:0}));
    assert.equal(campaignTerms(asset,{asset,prior:0}).prior,0);
  });
  test(asset+' payment stages require distinct callbacks and explicit amount opt-in',()=>{
    assert.equal(authorize('check',asset,{read},{}),false);
    assert.throws(()=>authorize('check-back',asset,{read,relay},{}));
    assert.throws(()=>authorize('verify',asset,{read},{E2E_LIVE_MONEY:'1'}));
    for(const leg of ['fund','back'] as const){
      const env={E2E_LIVE:'1',E2E_LIVE_MONEY:'1',E2E_FRESH_PAYMENT:asset+'-'+leg+'-'+config[leg]};
      assert.equal(authorize(leg,asset,{read,relay},env),true);
      assert.throws(()=>authorize(leg,asset,{read,relay:read},env));
      assert.throws(()=>authorize(leg,asset,{read},env));
      assert.throws(()=>authorize(leg,asset,{read,relay},{...env,E2E_LIVE_MONEY:'0'}));
      assert.throws(()=>authorize(leg,asset,{read,relay},{...env,E2E_FRESH_PAYMENT:env.E2E_FRESH_PAYMENT+'0'}));
      const show=(n:number)=>fromAtomic(asset,BigInt(n))+' '+asset.toUpperCase();
      const message=(fee:number)=>'Send '+show(config[leg])+' to fixture\nMaximum network fee: '+show(fee)+'\nTotal debit: '+show(config[leg]+fee);
      assert.equal(approvedFee(asset,leg,'fixture',message(config.feeCap)),config.feeCap);
      assert.throws(()=>approvedFee(asset,leg,'fixture',message(config.feeCap+1)));
      assert.throws(()=>approvedFee(asset,leg,'different',message(config.feeCap)));
    }
  });

  test(asset+' previous dust stays out of a unique confirmed return',()=>{
    const xpub=HDKey.fromMasterSeed(randomBytes(32)).publicExtendedKey;
    const address=(b:0|1,i:number)=>utxoAddressAt(asset,xpub,b,i);
    const rows=new Map<string,Activity>();
    for(const branch of [0,1] as const)for(let i=0;i<24;i++){
      const confirmed=branch===0&&i===0?config.prior:branch===0&&i===3?config.fund:0;
      const a=address(branch,i);
      rows.set(a,{address:a,used:confirmed>0||branch===1&&i===2,confirmed,unconfirmed:0});
    }
    const scan=inventory(asset,xpub,rows);
    assert.equal(scan.change,address(1,3));
    const funded={txid:'ab'.repeat(32),vout:0,height:123,address:address(0,3),value:config.fund};
    const previous={txid:'cd'.repeat(32),vout:0,height:100,address:address(0,0),value:config.prior};
    const outputs=[previous,funded];
    assert.deepEqual(chooseInput(asset,'back',141,scan,outputs,config.prior,funded),funded);
    assert.throws(()=>chooseInput(asset,'back',141,scan,outputs,config.prior,{...funded,vout:1}));
    assert.throws(()=>chooseInput(asset,'back',141,scan,[{...previous,height:0},funded],config.prior,funded));
    assert.throws(()=>chooseInput(asset,'back',141,scan,[funded],config.prior,funded));
    assert.throws(()=>chooseInput(asset,'back',141,scan,[previous,previous,funded],config.prior,funded));
    const pub=(b:0|1,i:number)=>deriveBip84KeyAt(xpub,b,i).publicKey;
    const review={asset,leg:'back' as const,input:funded,owner:funded.address,fee:141,target:address(0,4),change:scan.change};
    const wire={version:2,segwitFlag:true,lockTime:0,inputs:[{txid:Buffer.from(funded.txid,'hex'),
      index:0,finalScriptSig:new Uint8Array(),sequence:0xfffffffd}],witnesses:[[Uint8Array.of(1),pub(0,3)]],
      outputs:[{script:p2wpkh(pub(0,4)).script,amount:BigInt(config.back)},
        {script:p2wpkh(pub(1,3)).script,amount:BigInt(config.fund-config.back-141)}]};
    const attempt=()=>proveWire(review,{asset,tx_hex:Buffer.from(RawTx.encode(wire)).toString('hex')});
    // Matched prevout and outputs with dummy witness bytes must still fail.
    assert.throws(attempt);
    wire.outputs[1]!.amount--;
    assert.throws(attempt,/raw fee/);
    wire.inputs.push({...wire.inputs[0]!,index:1});
    wire.witnesses.push(wire.witnesses[0]!);
    assert.throws(attempt,/input count/);
    rows.delete(address(0,15));
    assert.throws(()=>inventory(asset,xpub,rows));
  });
}

test('canonical txid-only reply still requires exact raw identity and success status',()=>{
  const txid='ab'.repeat(32);
  assert.equal(verifiedReply('btc',txid,200,{txid}),true);
  assert.equal(verifiedReply('ltc',txid,200,{txid,asset:'ltc'}),true);
  assert.equal(verifiedReply('btc',txid,200,{txid,asset:'ltc'}),false);
  assert.equal(verifiedReply('btc',txid,503,{txid}),false);
  assert.equal(verifiedReply('btc',txid,200,{txid:'cd'.repeat(32)}),false);
  assert.equal(verifiedReply('btc',txid,200,{txid,error:'ambiguous'}),false);
});
