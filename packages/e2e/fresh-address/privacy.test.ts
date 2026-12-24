import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import { keccak_256 } from '@noble/hashes/sha3';
import { concatBytes } from '@noble/hashes/utils';
import { initializeWithArtifactDigest } from '@smirk/wasm';
import { xmrAddress, wowAddress } from '@smirk/core';
import { wowLedgerDigest } from '../../core/src/payments/wow-spend-ledger-record';
import { creditFixtureBlock, firstNativeCreditFixture } from '../fixtures/native-first-leader-credit-fixture';
import { toAtomic } from '../fixtures/live-send';
import { authorizePrivacy } from './privacy-payment';
import { unrelatedRing, type Source, proposedLargest, select, verifyCredit, hex, terms, type CoinOutput, type Asset } from './privacy-proof';

const G=ed25519.ExtendedPoint.BASE;
const point=(n:number)=>hex(G.multiply(BigInt(n)).toRawBytes());
function output(asset:Asset,amount:bigint,n:number):CoinOutput{
  return {amount:String(amount),image:point(n),public_key:point(n+1),tx_pub_key:point(n+2),
    tx_hash:'ab'.repeat(32),rct:point(n+3),global_index:n,index:1,height:100,
    subaddr_index:{major:0,minor:asset==='wow'?3:4},spend_key_images:[]};
}
const read=async()=>new Response(),relay=async()=>new Response();

for(const asset of ['wow','xmr'] as const){
  const incoming=toAtomic(asset,terms[asset].fund);
  test(asset+' preflight rejects competing largest prior outputs and pending wrong approvals',()=>{
    assert.equal(proposedLargest(asset,[]),true);
    assert.equal(proposedLargest(asset,[{amount:String(incoming-1n)}]),true);
    for(const amount of [incoming,incoming+1n])assert.equal(proposedLargest(asset,[{amount:String(amount)}]),false);
    assert.equal(authorizePrivacy('check',asset,{read},{}),false);
    assert.throws(()=>authorizePrivacy('check-back',asset,{read,relay},{}));
    assert.throws(()=>authorizePrivacy('verify',asset,{read},{E2E_LIVE_MONEY:'1'}));
    const env={E2E_LIVE:'1',E2E_LIVE_MONEY:'1',E2E_PRIVACY_PAYMENT:asset+'-fund-'+terms[asset].fund};
    assert.equal(authorizePrivacy('fund',asset,{read,relay},env),true);
    assert.throws(()=>authorizePrivacy('back',asset,{read,relay},env));
    assert.throws(()=>authorizePrivacy('fund',asset,{read,relay:read},env));
  });
  test(asset+' reuses stock selection, refuses a larger tip, ties, co-spends or a different origin',async()=>{
    await initializeWithArtifactDigest(new Uint8Array(readFileSync(new URL('../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm',import.meta.url))));
    const destination=(asset==='wow'?wowAddress:xmrAddress)(G.multiply(11n).toRawBytes(),G.multiply(12n).toRawBytes());
    const fresh=output(asset,incoming,4);
    const choose=(incomingRow:CoinOutput,other:CoinOutput,expected:CoinOutput,rate=10)=>{
      const eligible=[other,incomingRow],images=new Map(eligible.map(o=>[o.public_key,o.image]));
      return select(asset,'back',destination,{eligible,images,source:{asset,outputs:eligible,fee_mask:1,per_byte_fee:rate}},expected);
    };
    const old=output(asset,incoming-1n,16);
    assert.equal(choose(fresh,old,fresh).input.image,fresh.image);
    assert.throws(()=>choose(fresh,old,{...fresh,index:0}));
    assert.throws(()=>choose(fresh,old,{...fresh,tx_hash:'ff'.repeat(32)}));
    assert.throws(()=>choose(fresh,old,fresh,100000000));
    assert.throws(()=>choose(fresh,output(asset,incoming,16),fresh));
    assert.throws(()=>choose(fresh,output(asset,incoming+1n,16),fresh));
    assert.throws(()=>choose(output(asset,incoming/2n,4),output(asset,incoming/2n,16),fresh),/Co-spend/);
  });
  test(asset+' scanner identity alone cannot prove the funded output',()=>{
    // Fictional wire with no signature, for post-submit membership parsing only.
    const f=firstNativeCreditFixture({asset,stockDummy:true});
    const ring=asset==='wow'?22:16,base=G.toRawBytes(),zero=new Uint8Array(32);
    const proof=concatBytes(Uint8Array.of(1),base,base,base,zero,zero,zero,Uint8Array.of(0,0),
      ...Array.from({length:ring+1},()=>zero),base,base);
    const transaction=hex(keccak_256(concatBytes(keccak_256(f.prefix),keccak_256(f.base),keccak_256(proof))));
    const wire=concatBytes(f.prefix,f.base,proof),wireDigest=wowLedgerDigest(wire);
    const inclusion=creditFixtureBlock(100,[transaction],asset),tip=creditFixtureBlock(109,['ab'.repeat(32)],asset);
    const evidence={...f.evidence,transaction,transaction_blob:hex(wire),tip_hash:tip.hash,blocks:[inclusion,tip]};
    const i=6+ring+32+1+35+2;
    const tx={...output(asset,incoming,4),tx_hash:transaction,global_index:2,public_key:hex(f.prefix.subarray(i,i+32))};
    verifyCredit(asset,tx,wireDigest,evidence);
    assert.throws(()=>verifyCredit(asset,tx,wireDigest,{...evidence,tip_height:108}));
    assert.throws(()=>verifyCredit(asset,tx,wireDigest,{...evidence,output_indices:[1,3]}));
    assert.throws(()=>verifyCredit(asset,tx,'ab'.repeat(32),evidence));
    assert.throws(()=>verifyCredit(asset,{...tx,public_key:point(4)},wireDigest,evidence));
    assert.throws(()=>verifyCredit(asset,{...tx,index:0},wireDigest,evidence));
  });
}

test('read-only settlement can distinguish a pending ring from a wallet spend',()=>{
  const o=output('wow',1234n,7);
  const source={outputs:[o]} as unknown as Source;
  const images=new Map([[o.public_key,o.image],[point(42),point(43)]]);
  const candidate={key_image:point(22),amount:o.amount,tx_pub_key:o.tx_pub_key,out_index:o.index,subaddr_index:o.subaddr_index};
  const row={hash:'ed'.repeat(32),mempool:true,height:0,total_received:'0',spent_outputs:[candidate]};
  assert.equal(unrelatedRing(row,{source,images}),true);
  for(const bad of [{key_image:o.image},{key_image:point(43)},{key_image:'bad'},{tx_pub_key:point(56)},
    {out_index:2},{subaddr_index:undefined},{amount:'999'},{subaddr_index:{major:0,minor:0}}]){
    assert.equal(unrelatedRing({...row,spent_outputs:[candidate,{...candidate,...bad}]},{source,images}),false);
  }
  for(const bad of [{mempool:false},{height:100},{total_received:'1'},{spent_outputs:[]}]){
    assert.equal(unrelatedRing({...row,...bad},{source,images}),false);
  }
  assert.equal(unrelatedRing(row,{source,images:new Map()}),false);
  assert.equal(unrelatedRing(row,{source:{...source,outputs:[o,o]},images}),false);
});
