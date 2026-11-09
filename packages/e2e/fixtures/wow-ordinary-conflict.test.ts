import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ed25519 } from '@noble/curves/ed25519';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex,concatBytes } from '@noble/hashes/utils';
import { firstNativeCreditFixture,creditFixtureBlock } from './native-first-leader-credit-fixture';
import { inspectWowOrdinaryConflictWire,verifyWowOrdinaryConflict } from '../../core/src/payments/wow-ordinary-conflict';

/** Structurally parseable synthetic proof. It has no valid signature. */
function fixture(){
 const f=firstNativeCreditFixture({stockDummy:true}),point=ed25519.ExtendedPoint.BASE.toRawBytes(),zero=new Uint8Array(32);
 const proof=concatBytes(new Uint8Array([1]),point,point,point,zero,zero,zero,new Uint8Array([0,0]),...Array.from({length:23},()=>zero),point,point);
 const wire=concatBytes(f.prefix,f.base,proof),transaction32=bytesToHex(keccak_256(concatBytes(keccak_256(f.prefix),keccak_256(f.base),keccak_256(proof))));
 return {wire,transaction32,scalarOffset:f.prefix.length+f.base.length+1+3*32};
}
test('type-8 parser hashes the exact three sections and extracts only public input images',()=>{
 const f=fixture(),result=inspectWowOrdinaryConflictWire(bytesToHex(f.wire));assert.equal(result.transaction32,f.transaction32);assert.equal(result.signatureVerified,false);assert.ok(result.keyImages32.length>0);
});
test('parser matches the real native signer on a generated fictional wallet transaction',async()=>{
 const fixture=JSON.parse(await readFile(new URL('./wow-ordinary-conflict-native-vector.json',import.meta.url),'utf8'));
 assert.equal(fixture.kind,'fictional-native-wow-wire');assert.equal(fixture.financialAuthority,false);
 const result=inspectWowOrdinaryConflictWire(fixture.wireHex);assert.equal(result.transaction32,fixture.transaction32);assert.deepEqual(result.keyImages32,fixture.keyImages32);
 assert.throws(()=>inspectWowOrdinaryConflictWire(fixture.wireHex+'00'));
});
test('conflict needs the held image, the exact native-signed wire and source block membership',async()=>{
 const v=JSON.parse(await readFile(new URL('./wow-ordinary-conflict-native-vector.json',import.meta.url),'utf8'));
 const inclusion=creditFixtureBlock(100,[v.transaction32]),tip=creditFixtureBlock(109,['ab'.repeat(32)]);
 const evidence={schema_version:1 as const,transaction:v.transaction32,transaction_blob:v.wireHex,inclusion_height:100,output_indices:[],tip_height:109,tip_hash:tip.hash,blocks:[inclusion,tip],outputs:[],ring:[]};
 const result=verifyWowOrdinaryConflict(v.keyImages32,evidence);assert.deepEqual(result.keyImages32,v.keyImages32);assert.equal(result.signatureVerified,false);assert.equal(result.chainworkVerified,false);
 assert.throws(()=>verifyWowOrdinaryConflict(['ab'.repeat(32)],evidence));
 assert.throws(()=>verifyWowOrdinaryConflict(v.keyImages32,{...evidence,transaction:'ab'.repeat(32)}));
 assert.throws(()=>verifyWowOrdinaryConflict(v.keyImages32,{...evidence,transaction_blob:v.wireHex+'00'}));
 assert.throws(()=>verifyWowOrdinaryConflict(v.keyImages32,{...evidence,blocks:[creditFixtureBlock(100,['ab'.repeat(32)]),tip]}));
});
test('truncation, trailing bytes, bad type, noncanonical varints and scalars refuse',()=>{
 const f=fixture(),hex=bytesToHex(f.wire),badType=f.wire.slice(),badScalar=f.wire.slice();badType[0]=1;badScalar.fill(255,f.scalarOffset,f.scalarOffset+32);
 for(const value of [hex.slice(0,-2),hex+'00',bytesToHex(badType),'8200'+hex.slice(2),bytesToHex(badScalar)])assert.throws(()=>inspectWowOrdinaryConflictWire(value));
});
