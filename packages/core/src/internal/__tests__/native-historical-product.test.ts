import test from 'node:test';import assert from 'node:assert/strict';
import {currentHistoricalFollowerSupport} from '../native-ordinary-follower-admission';
import {sameNativeHistoricalTuple,nativeHistoricalTupleMatches,currentNativeHistoricalProduct,assertNativeHistoricalProduct,assertNativeSavedFollowerProduct,matchesV032FundedFollowerProducts} from '../native-historical-product';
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
  "nativeInputsDigest32": "087ecaed66d9558a7b0a3021f3dbb9d9a27fa34b360a3756ea71aceb4d0a23e3",
  "productWasmDigest32": "4e876d82b3778e584b41be04a20400abda713c6a39c170fdaa7490fce422e038",
  "productGlueDigest32": "7a749645d76a9eb20d293f466e8715ea910ccf1323782eeafc4f105c004d0bcb",
  "walletWasmDigest32": "0338277d290498ffb87c85abd0f3631b0c4ff498ef94a20bc63e1b904c84457b",
  "algorithmId": "BasicSwap/LTC-WOW/follower-recovery/v1"
};

 const btcXmr=nativePairFromAssets('btc','xmr');
 const btcSource={...archived,algorithmId:'BasicSwap/BTC-XMR/follower-recovery/v1'};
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
