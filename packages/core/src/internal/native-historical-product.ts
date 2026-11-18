import { LEGACY_NATIVE_CHAIN_PAIR, type NativeChainPair } from '../swaps/basicswap/chain-pair';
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
