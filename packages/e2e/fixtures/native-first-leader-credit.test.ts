import test from 'node:test';
import assert from 'node:assert/strict';
import{readFileSync}from'node:fs';
import{createHash}from'node:crypto';
import{fileURLToPath}from'node:url';
import{sha256}from'@noble/hashes/sha256';
import{bytesToHex,hexToBytes}from'@noble/hashes/utils';
import{ed25519}from'@noble/curves/ed25519';
import{wowAddress}from'../../core/dist/address.js';
import{firstNativeCreditFixture,creditFixtureBlock}from'./native-first-leader-credit-fixture';
import{verifyStockWowRecipientCredit,verifyNativeWowCredit}from'../../core/src/swaps/basicswap/native-wow-recipient-credit';
import{inspectWowneroCreditBlock,nativeWowCreditFailure,verifyFirstNativeWowCredit}from'./native-first-leader-credit';
const root=fileURLToPath(new URL('../../../',import.meta.url)),reference=JSON.parse(readFileSync(new URL('./native-first-leader-credit-reference.json',import.meta.url),'utf8'));
function failed(f:ReturnType<typeof firstNativeCreditFixture>,cause:string){assert.throws(()=>verifyFirstNativeWowCredit(f.identity,f.evidence,f.keys),error=>nativeWowCreditFailure(error)===cause);}
test('recipient, committed amounts, fees and canonical transaction identity match the independent vendored Rust scanner',()=>{
 for(const[path,digest]of Object.entries(reference.sources))assert.equal(createHash('sha256').update(readFileSync(root+path)).digest('hex'),digest,'Regenerate the public reference from its owning sources.');
 assert.equal(reference.signatureValid,false);assert.equal(reference.financialAuthority,false);
 const f=firstNativeCreditFixture(),receipt=verifyFirstNativeWowCredit(f.identity,f.evidence,f.keys);
 assert.equal(receipt.transaction32,reference.reference.transaction32);assert.equal(receipt.feeAtoms,reference.reference.feeAtoms);assert.deepEqual(receipt.outputs,reference.reference.outputs);
 assert.equal(BigInt(receipt.receivedAtoms)+BigInt(receipt.feeAtoms),BigInt(f.identity.principalAtoms));assert.equal(receipt.chainworkVerified,false);assert.equal(receipt.chainTrust,'selected-backend-daemon');assert.equal(receipt.recipientOwnershipVerified,true);assert.equal(receipt.amountCommitmentsVerified,true);assert.equal(receipt.nativeSignedWireMatched,true);assert.equal(receipt.financialAuthority,false);
});
test('a backend-selected hash or changed signed wire cannot replace the native sweep',()=>{
 for(const change of [(f:ReturnType<typeof firstNativeCreditFixture>)=>{f.evidence.transaction='f'.repeat(64);},(f:ReturnType<typeof firstNativeCreditFixture>)=>{f.evidence.transaction_blob+='00';}]){const f=firstNativeCreditFixture();change(f);assert.throws(()=>verifyFirstNativeWowCredit(f.identity,f.evidence,f.keys));}
 const f=firstNativeCreditFixture();f.evidence.transaction_blob+='00';f.identity.wireDigest32=bytesToHex(sha256(hexToBytes(f.evidence.transaction_blob)));failed(f,'credit-transaction-hash');
});
test('wrong recipient or private view binding cannot claim credit',()=>{
 const f=firstNativeCreditFixture();f.identity.destination+='1';failed(f,'credit-recipient');
 const g=firstNativeCreditFixture();g.keys.privateViewKey[0]=9;failed(g,'credit-recipient');
 const h=firstNativeCreditFixture();h.keys.publicSpendKey=ed25519.ExtendedPoint.BASE.multiply(17n).toRawBytes();h.identity.destination=wowAddress(h.keys.publicSpendKey,h.keys.publicViewKey);failed(h,'credit-output-ownership');
});
test('insufficient, unknown or malformed inclusion remains unqualified',()=>{
 const f=firstNativeCreditFixture({tipHeight:108});failed(f,'credit-confirmation-floor');
 for(const height of [0,-1,NaN,Infinity]){const g=firstNativeCreditFixture();g.evidence.inclusion_height=height;failed(g,'credit-inclusion-unknown');}
 const g=firstNativeCreditFixture();g.evidence.blocks=[];failed(g,'credit-inclusion-source');
 const h=firstNativeCreditFixture();h.evidence.blocks[1]!.hash='f'.repeat(64);failed(h,'credit-inclusion-source');
});
test('net payment and every fee remain inside the original reviewed bounds',()=>{
 const f=firstNativeCreditFixture();f.identity.maxFeeAtoms='500';failed(f,'credit-fee');
 const g=firstNativeCreditFixture();g.identity.principalAtoms='11000000001';failed(g,'credit-net-amount');
 assert.throws(()=>verifyFirstNativeWowCredit(firstNativeCreditFixture().identity,firstNativeCreditFixture().evidence,firstNativeCreditFixture().keys,1));
});
test('truncated, noncanonical and unsupported transactions refuse without exposing input data',()=>{
 for(const raw of ['0200','PRIVATE_CANARY','00','0200010200']){const f=firstNativeCreditFixture();f.evidence.transaction_blob=raw;if(/^(?:[0-9a-f]{2})+$/.test(raw))f.identity.wireDigest32=bytesToHex(sha256(hexToBytes(raw)));assert.throws(()=>verifyFirstNativeWowCredit(f.identity,f.evidence,f.keys),error=>{assert.ok(!String(error).includes('PRIVATE_CANARY'));return nativeWowCreditFailure(error)!==null;});}
 let reads=0;assert.equal(nativeWowCreditFailure(Object.create(null,{message:{get(){reads++;return'PRIVATE_CANARY';}}})),null);assert.equal(reads,0);
});

test('type-8 divided commitments verify, while full Monero commitments under type 8 refuse',()=>{
 const valid=firstNativeCreditFixture();const receipt=verifyFirstNativeWowCredit(valid.identity,valid.evidence,valid.keys);
 assert.equal(BigInt(receipt.receivedAtoms)+BigInt(receipt.feeAtoms),BigInt(valid.identity.principalAtoms));
 const full=firstNativeCreditFixture({fullCommitment:true});failed(full,'credit-commitment');
 const monero=firstNativeCreditFixture({rctType:6});failed(monero,'credit-rct-type');
});
test('a deterministic amount commitment failure is checked before waiting for confirmations',()=>{
 const f=firstNativeCreditFixture({fullCommitment:true,tipHeight:108});failed(f,'credit-commitment');
 const g=firstNativeCreditFixture({tipHeight:108});failed(g,'credit-confirmation-floor');
});


test('Rust WowneroBlock independently agrees on synthetic and public block serialization and hashes',()=>{
 const fixture=firstNativeCreditFixture(),publicBlocks=JSON.parse(readFileSync(root+'crates/swap-core/tests/fixtures/wownero-hf20-public-evidence.json','utf8')).blocks;
 const input=[...fixture.evidence.blocks,creditFixtureBlock(100,['ab'.repeat(32),'cd'.repeat(32)]),...publicBlocks];assert.equal(reference.reference.blocks.length,input.length);
 for(const [index,row]of input.entries()){const actual=inspectWowneroCreditBlock(row.blob),expected=reference.reference.blocks[index];
  assert.equal(actual.height,row.height);assert.equal(actual.hash,row.hash);assert.equal(actual.height,expected.height);assert.equal(actual.hash,expected.hash);assert.deepEqual(actual.transactions,expected.transactions);}
});
test('credit requires the exact transaction in the canonical inclusion block and a decoded matching tip',()=>{
 const missing=firstNativeCreditFixture();missing.evidence.blocks[0]=creditFixtureBlock(100,['ab'.repeat(32),'cd'.repeat(32)]);failed(missing,'credit-inclusion-source');
 const cases=[
  (f:ReturnType<typeof firstNativeCreditFixture>)=>{f.evidence.blocks[0]!.blob='00';},
  (f:ReturnType<typeof firstNativeCreditFixture>)=>{const row=f.evidence.blocks[0]!;row.blob='9400'+row.blob.slice(2);},
  (f:ReturnType<typeof firstNativeCreditFixture>)=>{f.evidence.blocks[0]!.hash='ff'.repeat(32);},
  (f:ReturnType<typeof firstNativeCreditFixture>)=>{const row=f.evidence.blocks[0]!;row.blob=row.blob.slice(0,-2)+(row.blob.endsWith('00')?'01':'00');},
  (f:ReturnType<typeof firstNativeCreditFixture>)=>{f.evidence.blocks[0]=creditFixtureBlock(101,[f.identity.transaction32]);f.evidence.blocks[0]!.height=100;},
  (f:ReturnType<typeof firstNativeCreditFixture>)=>{f.evidence.blocks[1]=creditFixtureBlock(110,['cd'.repeat(32)]);f.evidence.blocks[1]!.height=109;f.evidence.tip_hash=f.evidence.blocks[1]!.hash;},
  (f:ReturnType<typeof firstNativeCreditFixture>)=>{f.evidence.blocks[1]!.blob+='00';},
  (f:ReturnType<typeof firstNativeCreditFixture>)=>{f.evidence.blocks.push({...f.evidence.blocks[0]!});},
  (f:ReturnType<typeof firstNativeCreditFixture>)=>{f.evidence.blocks[0]=creditFixtureBlock(100,[f.identity.transaction32,f.identity.transaction32]);},
 ];
 for(const mutate of cases){const f=firstNativeCreditFixture();mutate(f);failed(f,'credit-inclusion-source');}
});


test('stock zero dummy and both-owned outputs match the independent Rust scanner without changing native policy',()=>{
 const f=firstNativeCreditFixture({stockDummy:true}),result=verifyStockWowRecipientCredit(f.identity,f.evidence,f.keys);
 assert.equal(result.transaction32,reference.stockReference.transaction32);assert.deepEqual(result.outputs,reference.stockReference.outputs);assert.equal(result.unownedOutputCount,1);
 assert.equal(result.ownedAmountCommitmentsVerified,true);assert.equal(result.nonOwnedOutputAmountsVerified,false);assert.equal(result.stockOwnerVerified,false);assert.equal(result.settlementVerified,false);assert.equal(result.chainworkVerified,false);assert.equal(result.financialAuthority,false);
 assert.ok(!('nativeSignedWireMatched' in result));assert.ok(!('amountCommitmentsVerified' in result));assert.throws(()=>verifyNativeWowCredit(f.identity,f.evidence,f.keys),e=>nativeWowCreditFailure(e)==='credit-output-ownership');
 const both=firstNativeCreditFixture(),bothResult=verifyStockWowRecipientCredit(both.identity,both.evidence,both.keys);assert.deepEqual(bothResult.outputs,reference.reference.outputs);assert.equal(bothResult.unownedOutputCount,0);
 const zero=firstNativeCreditFixture({ownedZero:true}),zeroResult=verifyStockWowRecipientCredit(zero.identity,zero.evidence,zero.keys);assert.deepEqual(zeroResult.outputs,reference.stockOwnedZeroReference.outputs);assert.ok(zeroResult.outputs.some(output=>output.amountAtoms==='0'));assert.throws(()=>verifyNativeWowCredit(zero.identity,zero.evidence,zero.keys),e=>nativeWowCreditFailure(e)==='credit-output-ownership');
});
test('stock recipient scanning refuses unknown ownership, nonzero foreign amount and malformed commitments or inclusion',()=>{
 for(const mutation of [(f:ReturnType<typeof firstNativeCreditFixture>)=>{f.identity.session32='0'.repeat(64);},(f:ReturnType<typeof firstNativeCreditFixture>)=>{f.identity.principalAtoms='011000000000';},(f:ReturnType<typeof firstNativeCreditFixture>)=>{f.identity.maxFeeAtoms='01000';}]){const f=firstNativeCreditFixture({stockDummy:true});mutation(f);assert.throws(()=>verifyStockWowRecipientCredit(f.identity,f.evidence,f.keys),e=>nativeWowCreditFailure(e)==='credit-stock-identity');}
 const extra=firstNativeCreditFixture({stockDummy:true,foreignNonzero:true});assert.throws(()=>verifyStockWowRecipientCredit(extra.identity,extra.evidence,extra.keys),e=>nativeWowCreditFailure(e)==='credit-net-amount');
 const fee=firstNativeCreditFixture({stockDummy:true});fee.identity.maxFeeAtoms='500';assert.throws(()=>verifyStockWowRecipientCredit(fee.identity,fee.evidence,fee.keys),e=>nativeWowCreditFailure(e)==='credit-fee');
 const wrong=firstNativeCreditFixture({stockDummy:true,fullCommitment:true});assert.throws(()=>verifyStockWowRecipientCredit(wrong.identity,wrong.evidence,wrong.keys),e=>nativeWowCreditFailure(e)==='credit-commitment');
 const missing=firstNativeCreditFixture({stockDummy:true});missing.keys.publicSpendKey=ed25519.ExtendedPoint.BASE.multiply(17n).toRawBytes();missing.identity.destination=wowAddress(missing.keys.publicSpendKey,missing.keys.publicViewKey);assert.throws(()=>verifyStockWowRecipientCredit(missing.identity,missing.evidence,missing.keys),e=>nativeWowCreditFailure(e)==='credit-net-amount');
 const duplicate=firstNativeCreditFixture({stockDummy:true});duplicate.evidence.blocks[0]=creditFixtureBlock(100,[duplicate.identity.transaction32,duplicate.identity.transaction32]);assert.throws(()=>verifyStockWowRecipientCredit(duplicate.identity,duplicate.evidence,duplicate.keys),e=>nativeWowCreditFailure(e)==='credit-inclusion-source');
 for(const options of [{stockDummy:true,duplicateOutput:true},{stockDummy:true,duplicateCommitment:true}] as const){const f=firstNativeCreditFixture(options);assert.throws(()=>verifyStockWowRecipientCredit(f.identity,f.evidence,f.keys),e=>nativeWowCreditFailure(e)==='credit-duplicate-output');}
 for(const count of [1,3] as const){const f=firstNativeCreditFixture({stockDummy:true,outputCount:count});assert.throws(()=>verifyStockWowRecipientCredit(f.identity,f.evidence,f.keys),e=>nativeWowCreditFailure(e)==='credit-outputs');}
 const truncated=firstNativeCreditFixture({stockDummy:true});truncated.evidence.transaction_blob='0200';truncated.identity.wireDigest32=bytesToHex(sha256(hexToBytes('0200')));assert.throws(()=>verifyStockWowRecipientCredit(truncated.identity,truncated.evidence,truncated.keys));
});
