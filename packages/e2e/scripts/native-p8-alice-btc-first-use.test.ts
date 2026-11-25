import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {assessFirstUseFeeTemplate,matchFirstUseChainInventory,readAliceBtcFirstUse,verifyFirstUseLiveBtcListing} from './native-p8-alice-btc-first-use';
import {estimateP2wpkhVsize} from '../../core/src/payments/utxo-size';

const candidate=(prefix:string, value:number)=>({id:prefix.repeat(64),value});
test('unselected Alice/BTC refuses before touching custody, evidence, or UI',async()=>{
  const forbidden=new Proxy({}, {get(){throw Error('unexpected owner or evidence read');}});
  await assert.rejects(readAliceBtcFirstUse(forbidden as never,forbidden as never,forbidden as never,
    ()=>{throw Error('unexpected owner check');}),/alice-btc-first-use-closed/);
});

test('BTC first-use fee uses the actual input count and normal dust behavior',()=>{
  const first=candidate('a',62153),topup=candidate('b',47848);
  assert.throws(()=>assessFirstUseFeeTemplate([first],1000n),/insufficient/);
  const two=assessFirstUseFeeTemplate([topup,first],1000n);
  assert.deepEqual(two,{inputCount:2,feeAtoms:String(estimateP2wpkhVsize(2,[43,31])),financialAuthority:false});
  const preferred=assessFirstUseFeeTemplate([first,candidate('b',110001)],1000n);
  assert.equal(preferred.inputCount,1);
  assert.equal(preferred.feeAtoms,String(estimateP2wpkhVsize(1,[43,31])));
  const oneWithDust=assessFirstUseFeeTemplate([candidate('a',100500)],1000n);
  assert.equal(oneWithDust.feeAtoms,'499');
});
test('duplicate inputs, shortfall, and over-cap computed fee refuse',()=>{
  assert.throws(()=>assessFirstUseFeeTemplate([candidate('a',62153),candidate('a',47848)],1000n),/input-template/);
  assert.throws(()=>assessFirstUseFeeTemplate([candidate('a',50000),candidate('b',50001)],1000n),/insufficient/);
  assert.throws(()=>assessFirstUseFeeTemplate([candidate('a',200000)],100000n),/fee-cap/);
});
const encode=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value));
const base={
  schema:1,kind:'alice-owned-btc-chain-watch',network:'bitcoin-mainnet',financialAuthority:false,
  minConfirmations:1,chainGenesis:'000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f',
  tipHeight:42,tipSha256:'1'.repeat(64),addressSha256:'2'.repeat(64),publicProofSha256:'3'.repeat(64),
  transaction:null,txidSha256:null,currentUnconfirmedUnspentCount:0,immatureCoinbaseCount:0,
  newOnly:false,currentOutpointDigests:['a'.repeat(64)],currentConfirmedUnspentCount:1,
  eligibleUnspentCount:1,eligibleAggregateSats:62153,
};
const full={...base,tipHeight:43,tipSha256:'4'.repeat(64),currentOutpointDigests:[...base.currentOutpointDigests,'b'.repeat(64)],
  currentConfirmedUnspentCount:2,eligibleUnspentCount:2,eligibleAggregateSats:162153};
const topUp={...full,newOnly:true,eligibleUnspentCount:1,eligibleAggregateSats:100000};
test('private first-use accepts exactly the fresh full watch and same-tip new-output delta',()=>{
  const match=(before:typeof base, added:typeof topUp, after:typeof full)=>
    matchFirstUseChainInventory(encode(before),encode(added),encode(after));
  assert.equal(match(base,topUp,full).eligibleAggregateSats,162153);
  assert.throws(()=>match(base,{...topUp,tipHeight:44},full),/receipts-differ/);
  assert.throws(()=>match(base,{...topUp,tipSha256:'5'.repeat(64)},full),/receipts-differ/);
  assert.throws(()=>match({...base,currentOutpointDigests:['c'.repeat(64)]},topUp,full),/receipts-differ/);
  assert.throws(()=>match(base,{...topUp,eligibleAggregateSats:99999},full),/chain-inventory/);
  assert.throws(()=>match(base,topUp,{...full,immatureCoinbaseCount:1}),/mainnet|witness/);
});

test('a later stable BTC height requires the identical confirmed inputs and aggregate',()=>{
  const address='fixture-primary';
  const first={txid:'1'.repeat(64),vout:0,value:62153,height:41};
  const added={txid:'2'.repeat(64),vout:1,value:100000,height:43};
  const proofId=(row:typeof first)=>{
    const index=Buffer.alloc(4);
    index.writeUInt32BE(row.vout);
    return createHash('sha256').update(Buffer.from(row.txid,'hex')).update(index).digest('hex');
  };
  const old={...base,currentOutpointDigests:[proofId(first)]};
  const sameTip={...full,currentOutpointDigests:[proofId(first),proofId(added)]};
  const chain=matchFirstUseChainInventory(encode(old),encode({...sameTip,newOnly:true,eligibleUnspentCount:1,eligibleAggregateSats:100000}),encode(sameTip));
  const listing={asset:'btc',address,utxos:[first,added]};
  const verify=(before:number,after:number,rows=listing.utxos)=>
    verifyFirstUseLiveBtcListing(chain,{...listing,utxos:rows},address,before,after);
  assert.equal(verify(44,44),2);
  assert.throws(()=>verify(42,42),/listing-scope/);
  assert.throws(()=>verify(44,45),/listing-scope/);
  assert.throws(()=>verify(44,44,[first,{...added,vout:2}]),/outpoints-changed/);
  assert.throws(()=>verify(44,44,[first,{...added,value:100001}]),/outpoints-changed/);
  assert.throws(()=>verify(44,44,[first,{...added,height:0}]),/listing-output/);
});
