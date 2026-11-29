import { LEGACY_NATIVE_CHAIN_PAIR, nativePairFromAssets, nativePairAlgorithm, type NativeChainPair } from '../swaps/basicswap/chain-pair';
/** Exact retained-generation compatibility, never initial funding authority. */
import {currentHistoricalLeaderSupport} from './native-ordinary-leader-admission';
import {currentHistoricalFollowerSupport} from './native-ordinary-follower-admission';
import {currentHistoricalReverseMakerSupport,currentHistoricalReverseRequesterSupport} from './native-ordinary-reverse-admission';
export type NativeHistoricalRole='leader'|'follower'|'reverse-maker'|'reverse-requester';
export type NativeHistoricalSurface='browser'|'desktop';
const tupleKeys=['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'] as const;
export interface NativeHistoricalTuple {readonly nativeInputsDigest32:string;readonly productWasmDigest32:string;readonly productGlueDigest32:string;readonly walletWasmDigest32:string}
export function sameNativeHistoricalTuple(left:unknown,right:unknown):boolean {
 if(!left||!right||typeof left!=='object'||typeof right!=='object')return false;
 const a=Object.getOwnPropertyDescriptors(left),b=Object.getOwnPropertyDescriptors(right);
 return tupleKeys.every(key=>a[key]&&b[key]&&'value'in a[key]!&&'value'in b[key]!
  &&typeof a[key]!.value==='string'&&/^[a-f0-9]{64}$/.test(a[key]!.value)&&/[1-9a-f]/.test(a[key]!.value)&&a[key]!.value===b[key]!.value);
}
export function nativeHistoricalTupleMatches(policy:unknown,tuple:unknown,surface:NativeHistoricalSurface):boolean {
 if(!policy||typeof policy!=='object'||!['browser','desktop'].includes(surface))return false;
 const fields=Object.getOwnPropertyDescriptors(policy),platform=fields.surface,source=fields.source;
 return Boolean(platform&&source&&'value'in platform&&'value'in source
  &&(surface==='browser'?['browser','persistent-browser-mv3'].includes(platform.value):['desktop','native-desktop'].includes(platform.value))
  &&sameNativeHistoricalTuple(source.value,tuple));
}
export function currentNativeHistoricalProduct(role:NativeHistoricalRole,surface:NativeHistoricalSurface,tuple:unknown,pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR):boolean {
 if(!['browser','desktop'].includes(surface))return false;
 try{
  const policy=role==='leader'?currentHistoricalLeaderSupport(surface,pair):role==='follower'?currentHistoricalFollowerSupport(surface,pair)
   :role==='reverse-maker'?currentHistoricalReverseMakerSupport(surface,pair):role==='reverse-requester'?currentHistoricalReverseRequesterSupport(surface,pair):null;
  return nativeHistoricalTupleMatches(policy,tuple,surface);
 }catch{return false;}
}
export class NativeHistoricalProductRefusal extends Error {
 constructor(){super('Keep your recovery file. This build cannot resume this swap generation; use a verified compatible recovery build.');}
}
export function assertNativeHistoricalProduct(role:NativeHistoricalRole,surface:NativeHistoricalSurface,expected:unknown,loaded:unknown,pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR):void {
 if(!sameNativeHistoricalTuple(expected,loaded)||!currentNativeHistoricalProduct(role,surface,loaded,pair))throw new NativeHistoricalProductRefusal();
}

// The signed c598 Chrome package was built from 13f72c64. Its native source
// identity is authenticated inside the saved checkpoint and must stay intact.
const v032ChromeFollower = Object.freeze({
 sourceCommit40:'13f72c649bad450c39eaf4d6d85ca734296cf2f6',
 nativeInputsDigest32:'9651aa7bbe1c58aace0ded07b81e2fdc17b644aca46e52ab11fca46e8d4e8a6d',
 productWasmDigest32:'e046b6418de8d6b8547bc3d0e81ff9eaa6e8827d594a1b5a4a32c6ee21af7d1b',
 productGlueDigest32:'d732baa3f230bd922a4c6627e8714f5a373ab4120a566ebc9a61288a8dda2ab1',
 walletWasmDigest32:'d986cbcc324aed244b948ef28f9b5ae78429f8baf61aab72ace26e952c8f310f',
});
// Exact native and wallet products from the 68879aae Chrome native product.
const v033ChromeFollower = Object.freeze({
 nativeInputsDigest32:'e92747b54e4406cb8c1c026e18d96234436d29c909ecb8f759a78bf207aa9079',
 productWasmDigest32:'f99588393a38a894ca872c40fe7d669e8891acde1a16325d4e885422aacb8d2e',
 productGlueDigest32:'66ec8eb221f6b75f29ee11286822ceb356e0d478497b82b98c3fe4798d1df376',
 walletWasmDigest32:'0338277d290498ffb87c85abd0f3631b0c4ff498ef94a20bc63e1b904c84457b',
});
export function matchesV032FundedFollowerProducts(role:NativeHistoricalRole,surface:NativeHistoricalSurface,
 expected:unknown,loaded:unknown,pair:NativeChainPair):boolean {
 if(role!=='follower'||surface!=='browser'||(pair!==LEGACY_NATIVE_CHAIN_PAIR && pair!==nativePairFromAssets('btc','xmr'))
  ||!sameNativeHistoricalTuple(expected,v032ChromeFollower)||!sameNativeHistoricalTuple(loaded,v033ChromeFollower))return false;
 const algorithm=nativePairAlgorithm(pair,'follower-recovery');
 const archived=Object.getOwnPropertyDescriptors(expected as Record<string,unknown>),current=Object.getOwnPropertyDescriptors(loaded as Record<string,unknown>);
 return archived.sourceCommit40?.value===v032ChromeFollower.sourceCommit40
  &&archived.algorithmId?.value===algorithm&&current.algorithmId?.value===algorithm;
}
function currentChromeWalletPage():boolean {
 const browser=(globalThis as typeof globalThis & {chrome?:{runtime?:{id?:string;getManifest?():{manifest_version?:number}}}}).chrome?.runtime;
 return typeof location!=='undefined'&&location.protocol==='chrome-extension:'&&typeof browser?.id==='string'
  &&/^[a-p]{32}$/.test(browser.id)&&location.hostname===browser.id&&browser.getManifest?.().manifest_version===3
  &&typeof window!=='undefined'&&window.top===window;
}
export function assertNativeSavedFollowerProduct(role:NativeHistoricalRole,surface:NativeHistoricalSurface,
 expected:unknown,loaded:unknown,pair:NativeChainPair,fundedSameProfile:boolean):void {
 if(fundedSameProfile&&matchesV032FundedFollowerProducts(role,surface,expected,loaded,pair)
  &&currentChromeWalletPage()&&currentNativeHistoricalProduct(role,surface,loaded,pair))return;
 assertNativeHistoricalProduct(role,surface,expected,loaded,pair);
}
