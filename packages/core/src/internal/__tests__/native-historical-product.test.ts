import test from 'node:test';import assert from 'node:assert/strict';
import {currentHistoricalFollowerSupport} from '../native-ordinary-follower-admission';
import {sameNativeHistoricalTuple,nativeHistoricalTupleMatches,currentNativeHistoricalProduct,assertNativeHistoricalProduct} from '../native-historical-product';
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
