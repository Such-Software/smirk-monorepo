import test from 'node:test';
import assert from 'node:assert/strict';
import { firstNativeCreditFixture, creditFixtureBlock } from './native-first-leader-credit-fixture';
import { verifyWowOrdinaryInclusion } from '../../core/src/payments/wow-ordinary-inclusion';

function fixture(){
  const f=firstNativeCreditFixture({stockDummy:true});
  return {saved:{transaction32:f.identity.transaction32,wireDigest32:f.identity.wireDigest32,wireHex:f.evidence.transaction_blob},evidence:f.evidence};
}
test('source blocks contain the exact saved public test wire without claiming chainwork or native signing',()=>{
  const f=fixture(),result=verifyWowOrdinaryInclusion(f.saved,f.evidence);
  assert.equal(result.transaction32,f.saved.transaction32);assert.equal(result.sourceAnchor32,f.evidence.tip_hash);
  assert.ok(result.confirmations>=10);assert.equal(result.chainworkVerified,false);
});
test('a pruned source proves inclusion by transaction id and still refuses a block without it',()=>{
  const f=fixture();f.evidence.transaction_blob='';
  assert.ok(verifyWowOrdinaryInclusion(f.saved,f.evidence).confirmations>=10);
  const absent=fixture();absent.evidence.transaction_blob='';absent.evidence.blocks[0]=creditFixtureBlock(100,['ab'.repeat(32)]);
  assert.throws(()=>verifyWowOrdinaryInclusion(absent.saved,absent.evidence));
});
test('changed wire, identity, block membership, tip, duplicate source or immature depth refuse',()=>{
  const mutations:Array<(f:ReturnType<typeof fixture>)=>void>=[
    f=>{f.saved.transaction32='a'.repeat(64);},f=>{f.saved.wireDigest32='a'.repeat(64);},
    f=>{f.saved.wireHex='00';},f=>{f.evidence.transaction_blob='00';},
    f=>{f.evidence.tip_hash='a'.repeat(64);},f=>{f.evidence.blocks[0]=creditFixtureBlock(100,['ab'.repeat(32)]);},
    f=>{f.evidence.blocks.push(f.evidence.blocks[0]!);},f=>{f.evidence.tip_height=f.evidence.inclusion_height+8;},
  ];
  for(const mutate of mutations){const f=fixture();mutate(f);assert.throws(()=>verifyWowOrdinaryInclusion(f.saved,f.evidence));}
});
