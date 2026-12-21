import fundedV035 from '../v035-chrome-funded-followers.json' with {type:'json'};
import successors from '../v032-chrome-follower-successors.json' with {type:'json'};
import fundedV034 from '../v034-chrome-funded-followers.json' with {type:'json'};
import fundedV033 from '../v033-chrome-funded-followers.json' with {type:'json'};
import receiptTargets from '../v033-chrome-receipt-successors.json' with {type:'json'};
import test from 'node:test';import assert from 'node:assert/strict';
import {currentHistoricalFollowerSupport} from '../native-ordinary-follower-admission';
import {sameNativeHistoricalTuple,nativeHistoricalTupleMatches,currentNativeHistoricalProduct,assertNativeHistoricalProduct,assertNativeSavedFollowerProduct,matchesV035FundedFollowerProducts,matchesV034FundedFollowerProducts,matchesV033FundedFollowerProducts,matchesV033ClaimReceiptProducts,matchesV032FundedFollowerProducts} from '../native-historical-product';
const policy=currentHistoricalFollowerSupport('browser')!;
const old=policy.source,fresh={...old,walletWasmDigest32:'f'.repeat(64)};
test('retained generation supports its exact tuple and surface only, with no source data rewrite',()=>{
 const original=JSON.stringify(policy);assert.equal(currentNativeHistoricalProduct('follower','browser',old),true);
 assert.equal(currentNativeHistoricalProduct('follower','browser',fresh),false);assert.equal(currentNativeHistoricalProduct('follower','desktop',old),false);
 assert.doesNotThrow(()=>assertNativeHistoricalProduct('follower','browser',old,old));
 assert.throws(()=>assertNativeHistoricalProduct('follower','browser',old,fresh));assert.equal(JSON.stringify(policy),original);
});
test('copied labels and missing or accessor identity cannot advertise or authorize retained support',()=>{
 for(const input of [undefined,null,{},fresh,{...fresh,publicRoles:{historical:['reviewedHistoricalBrowserFollowerSupport']}}]){
  assert.equal(currentNativeHistoricalProduct('follower','browser',input),false);assert.throws(()=>assertNativeHistoricalProduct('follower','browser',old,input));
 }
 let touched=false;const getter={...old,get walletWasmDigest32(){touched=true;throw Error('must not read getter');}};
 assert.equal(sameNativeHistoricalTuple(old,getter),false);assert.equal(touched,false);
 assert.equal(nativeHistoricalTupleMatches(policy,old,'other' as never),false);assert.equal(currentNativeHistoricalProduct('copied-label' as never,'browser',old),false);
});

import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets} from '../../swaps/basicswap/chain-pair';
test('v032 funded follower migration binds both native products and the original role, surface, and algorithm',()=>{
 const archived={
  "sourceCommit40": "13f72c649bad450c39eaf4d6d85ca734296cf2f6",
  "nativeInputsDigest32": "9651aa7bbe1c58aace0ded07b81e2fdc17b644aca46e52ab11fca46e8d4e8a6d",
  "productWasmDigest32": "e046b6418de8d6b8547bc3d0e81ff9eaa6e8827d594a1b5a4a32c6ee21af7d1b",
  "productGlueDigest32": "d732baa3f230bd922a4c6627e8714f5a373ab4120a566ebc9a61288a8dda2ab1",
  "walletWasmDigest32": "d986cbcc324aed244b948ef28f9b5ae78429f8baf61aab72ace26e952c8f310f",
  "algorithmId": "BasicSwap/LTC-WOW/follower-recovery/v1"
};
 const successor={
  "nativeInputsDigest32": "e92747b54e4406cb8c1c026e18d96234436d29c909ecb8f759a78bf207aa9079",
  "productWasmDigest32": "f99588393a38a894ca872c40fe7d669e8891acde1a16325d4e885422aacb8d2e",
  "productGlueDigest32": "66ec8eb221f6b75f29ee11286822ceb356e0d478497b82b98c3fe4798d1df376",
  "walletWasmDigest32": "0338277d290498ffb87c85abd0f3631b0c4ff498ef94a20bc63e1b904c84457b",
  "algorithmId": "BasicSwap/LTC-WOW/follower-recovery/v1"
};

 const linux={
  "nativeInputsDigest32": "e92747b54e4406cb8c1c026e18d96234436d29c909ecb8f759a78bf207aa9079",
  "productWasmDigest32": "1cbe655983af7c22e9aa3608a2e69e734f19e2ec9a61ca9e24995a22698953b9",
  "productGlueDigest32": "5358f2c644b0608356afd3f298755f860e3509269eaf7d231aec5b146eccae64",
  "walletWasmDigest32": "7dcbd380beeeb03c2e5ac6500420862f8196d01158c0bde1af82054bb6301723"
};
 const deterministicLinux = {
  "nativeInputsDigest32": "6e632069773bcc5445613e51ae678c29de242dd0a5ebedaaaa3ab3075412ba64",
  "productWasmDigest32": "b3948c00625bb0bfc0b8ab5f9857ce6c304507ba687124c58e0bb3f8fbadb279",
  "productGlueDigest32": "5358f2c644b0608356afd3f298755f860e3509269eaf7d231aec5b146eccae64",
  "walletWasmDigest32": "2d0588355c7c9a7b228c2e14442e0521cd02bf08494b286c95d8938790f4a5e7"
};
 const btcXmr=nativePairFromAssets('btc','xmr');
 const btcSource={...archived,algorithmId:'BasicSwap/BTC-XMR/follower-recovery/v1'};
 for (const [pair, source] of [[LEGACY_NATIVE_CHAIN_PAIR,archived],[btcXmr,btcSource]] as const) {
  const matches=(product:unknown)=>matchesV032FundedFollowerProducts('follower','browser',source,product,pair);
  const target={...linux,algorithmId:source.algorithmId};
  for (const successor of successors) {
    const current = {...successor, algorithmId: source.algorithmId};
    assert.ok(matches(current));
    assert.equal(matches({...current, productWasmDigest32: '0'.repeat(64)}), false);
  }
  assert.ok(matches(target));
  const deterministic = {...deterministicLinux, algorithmId:source.algorithmId};
  assert.ok(matches(deterministic));
  assert.equal(matches({...deterministic, walletWasmDigest32:linux.walletWasmDigest32}), false);
  assert.equal(matches({...deterministic, nativeInputsDigest32:linux.nativeInputsDigest32}), false);
  for(const key of ['productGlueDigest32','walletWasmDigest32','productWasmDigest32'] as const){
   assert.equal(matches({...target,[key]:successor[key]}),false,key);
  }
 }
 const btcTarget={...successor,algorithmId:btcSource.algorithmId};
 assert.ok(matchesV032FundedFollowerProducts('follower','browser',btcSource,btcTarget,btcXmr));
 for (const other of [LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets('ltc','xmr'),nativePairFromAssets('btc','wow')]) {
  assert.equal(matchesV032FundedFollowerProducts('follower','browser',btcSource,btcTarget,other),false);
 }
 for(const other of [nativePairFromAssets('ltc','xmr'),nativePairFromAssets('btc','wow')]){
  const algorithmId='BasicSwap/'+other.id.toUpperCase()+'/follower-recovery/v1';
  assert.equal(matchesV032FundedFollowerProducts('follower','browser',{...archived,algorithmId},{...successor,algorithmId},other),false);
 }
 assert.equal(matchesV032FundedFollowerProducts('follower','browser',btcSource,successor,btcXmr),false);
 assert.equal(matchesV032FundedFollowerProducts('reverse-maker','browser',btcSource,btcTarget,btcXmr),false);
 assert.equal(matchesV032FundedFollowerProducts('follower','desktop',btcSource,btcTarget,btcXmr),false);
 const pair=LEGACY_NATIVE_CHAIN_PAIR;
 const match=(left:unknown,right:unknown)=>matchesV032FundedFollowerProducts('follower','browser',left,right,pair);
 assert.ok(match(archived,successor));
 for(const key of Object.keys(archived))assert.equal(match({...archived,[key]:'f'.repeat(64)},successor),false,key);
 for(const key of Object.keys(successor))assert.equal(match(archived,{...successor,[key]:'f'.repeat(64)}),false,key);
 assert.equal(match(successor,archived),false);
 assert.equal(matchesV032FundedFollowerProducts('reverse-maker','browser',archived,successor,pair),false);
 assert.equal(matchesV032FundedFollowerProducts('follower','desktop',archived,successor,pair),false);
 assert.equal(matchesV032FundedFollowerProducts('follower','browser',archived,successor,nativePairFromAssets('btc','xmr')),false);
 for(const funded of [true,false])assert.throws(()=>assertNativeSavedFollowerProduct('follower','browser',archived,successor,pair,funded));
});


test('21009 BTC receipt admission requires both exact products, original Chrome commit, role and algorithm',()=>{
 const algorithmId='BasicSwap/BTC-XMR/follower-recovery/v1',pair=nativePairFromAssets('btc','xmr');
 const donor={algorithmId,sourceCommit40:'0a430e5c6fc7c5c0b889f0c03dabcb85bf17d890',
  nativeInputsDigest32:'6e632069773bcc5445613e51ae678c29de242dd0a5ebedaaaa3ab3075412ba64',productWasmDigest32:'b3948c00625bb0bfc0b8ab5f9857ce6c304507ba687124c58e0bb3f8fbadb279',
  productGlueDigest32:'5358f2c644b0608356afd3f298755f860e3509269eaf7d231aec5b146eccae64',walletWasmDigest32:'2d0588355c7c9a7b228c2e14442e0521cd02bf08494b286c95d8938790f4a5e7'};
 assert.ok(receiptTargets.length>0);
 for(const receiptTarget of receiptTargets){
 const target={...receiptTarget,algorithmId};
 assert.ok(matchesV033ClaimReceiptProducts('follower','browser',donor,target,pair));
 for(const k of ['sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId']){
  assert.equal(matchesV033ClaimReceiptProducts('follower','browser',{...donor,[k]:'f'.repeat(64)},target,pair),false);
  if(k!=='sourceCommit40')assert.equal(matchesV033ClaimReceiptProducts('follower','browser',donor,{...target,[k]:'f'.repeat(64)},pair),false);
 }
 assert.equal(matchesV033ClaimReceiptProducts('follower','desktop',donor,target,pair),false);
 assert.equal(matchesV033ClaimReceiptProducts('reverse-maker','browser',donor,target,pair),false);
 assert.equal(matchesV033ClaimReceiptProducts('follower','browser',donor,target,LEGACY_NATIVE_CHAIN_PAIR),false);
 assert.throws(()=>assertNativeSavedFollowerProduct('follower','browser',donor,target,pair,false));
 }
});


for(const [version,funded,matches,commit] of [
 ['0.3.3',fundedV033,matchesV033FundedFollowerProducts,'59a2fdd57450b735597577c2a86e96143a95c421'],
 ['0.3.4',fundedV034,matchesV034FundedFollowerProducts,'78d881465fd56884cbc91c988bf3668414bec9b1'],
 ['0.3.5',fundedV035,matchesV035FundedFollowerProducts,'0227e1fc091b646f1a7d73f4b5894cb5ded9a179'],
] as const){
 test(version+' original Chrome follower archives require their exact wrapper, pair and qualified successor',()=>{
 assert.equal(funded.donor.sourceCommit40,commit);
 assert.ok(funded.successors.length>0);
 for(const row of funded.successors){
  for(const pair of [LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets('btc','xmr')]){
   const algorithmId='BasicSwap/'+pair.id.toUpperCase()+'/follower-recovery/v1';
   const donor={...funded.donor,algorithmId},target={...row,algorithmId};
   assert.ok(matches('follower','browser',donor,target,pair));
   for(const key of Object.keys(donor)){
    assert.equal(matches('follower','browser',{...donor,[key]:'f'.repeat(64)},target,pair),false,key);
    if(key!=='sourceCommit40')assert.equal(matches('follower','browser',donor,{...target,[key]:'f'.repeat(64)},pair),false,key);
   }
   for(const other of [nativePairFromAssets('ltc','xmr'),nativePairFromAssets('btc','wow')])
    assert.equal(matches('follower','browser',donor,target,other),false);
   for(const role of ['leader','reverse-maker','reverse-requester'] as const)
    assert.equal(matches(role,'browser',donor,target,pair),false);
   assert.equal(matches('follower','desktop',donor,target,pair),false);
   assert.throws(()=>assertNativeSavedFollowerProduct('follower','browser',donor,target,pair,false));
  }
 }
});
}
