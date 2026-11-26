import { LEGACY_NATIVE_CHAIN_PAIR, nativeChainPair, nativePairAlgorithm, nativePairFromAlgorithm, type NativeChainPair } from '../swaps/basicswap/chain-pair';
/** Fixed reviewed source data for the forward WOW-paying requester. No policy value mints an owner. */
import type {NativeFollowerBackupSource} from '../swaps/basicswap/follower-backup';
import { nativeBuildRow } from './native-build-admission';
export type OrdinaryFollowerSurface = 'browser' | 'desktop';
interface OrdinaryFollowerCommon {
  readonly schema: 1;
  readonly purpose: 'ordinary-forward-follower' | 'historical-forward-follower';
  readonly reviewSha256: string;
  readonly source: Omit<NativeFollowerBackupSource,'sourceCommit40'|'algorithmId'> & Readonly<{algorithmId:string}>;
}
export type OrdinaryFollowerSupport = OrdinaryFollowerCommon & (
 Readonly<{surface:'browser';extensionId:string}> |
 Readonly<{surface:'desktop';appIdentifier:string;appVersion:string;windowLabel:'main';bundleTypes:readonly ('app'|'appimage'|'deb'|'rpm'|'msi'|'nsis')[]}>
);
export type OrdinaryFollowerAdmission = OrdinaryFollowerSupport & {
  readonly purpose: 'ordinary-forward-follower';
  readonly limits: Readonly<{ltcPrincipalAtoms:string;wowPrincipalAtoms:string;wowDepositFeeAtoms:string}>;
};
// Each platform and each historical/initial purpose requires its own reviewed evidence.
export const reviewedOrdinaryBrowserFollowerAdmission: OrdinaryFollowerAdmission | null =null;
export const reviewedHistoricalBrowserFollowerSupport: OrdinaryFollowerSupport | null = {
  "extensionId": "gcloijobmhcjmacnogighdjaphmimhbl",
  "purpose": "historical-forward-follower",
  "reviewSha256": "bf5967566fd9c2465a275edf5d819efa1aac6f36cdaecfb912dc7adc0d86f0fb",
  "schema": 1,
  "source": {
    "algorithmId": "BasicSwap/LTC-WOW/follower-recovery/v1",
    "nativeInputsDigest32": "db33426dd5edd7fab8eb55d027b84c912a97927d442d978874c1eb99cb00998e",
    "productGlueDigest32": "79019ac5460ba421fd3e8da3328f474f80eb41b1c7c2bd045c94fde4cf5d255a",
    "productWasmDigest32": "652d9f3212d33aab9d5d406f51fb7772898201e96d4e6d02ffadc89ab17754d9",
    "walletWasmDigest32": "4ed2ceb28e6b061b6729fabac6ca01d03c32b81deb6544c0901c252652d7c468"
  },
  "surface": "browser"
};
export const reviewedOrdinaryDesktopFollowerAdmission: OrdinaryFollowerAdmission | null = null;
export const reviewedHistoricalDesktopFollowerSupport: OrdinaryFollowerSupport | null = null;
export class OrdinaryFollowerAdmissionRefusal extends Error {
  constructor(readonly cause:'schema'|'surface'|'terms'|'limits') { super(`Ordinary follower admission refused: ${cause}.`); }
}
const fail=(cause:OrdinaryFollowerAdmissionRefusal['cause']):never=>{throw new OrdinaryFollowerAdmissionRefusal(cause);};
function record(value:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return fail('schema');
  const descriptors=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(descriptors).length!==keys.length||keys.some(key=>!descriptors[key]||!Object.hasOwn(descriptors[key]!,'value')))return fail('schema');
  return Object.fromEntries(keys.map(key=>[key,descriptors[key]!.value]));
}
function digest(value:unknown,length=64):string{
  if(typeof value!=='string'||value.length!==length||!/^[0-9a-f]+$/.test(value)||!/[1-9a-f]/.test(value))return fail('schema');return value;
}
function atoms(value:unknown):string{
  if(typeof value!=='string'||!/^[1-9][0-9]{0,19}$/.test(value)||BigInt(value)>0xffffffffffffffffn)return fail('schema');return value;
}
function bundles(value:unknown):readonly ('app'|'appimage'|'deb'|'rpm'|'msi'|'nsis')[]{
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)return fail('schema');
  const fields=Object.getOwnPropertyDescriptors(value) as unknown as Record<string,PropertyDescriptor>,length=fields.length?.value;
  if(!Number.isSafeInteger(length)||length<1||length>6||Reflect.ownKeys(fields).length!==length+1)return fail('schema');
  const result:('app'|'appimage'|'deb'|'rpm'|'msi'|'nsis')[]=[];
  for(let index=0;index<length;index++){const field=fields[String(index)];
    if(!field||!Object.hasOwn(field,'value')||typeof field.value!=='string'||!['app','appimage','deb','rpm','msi','nsis'].includes(field.value)||result.includes(field.value as (typeof result)[number]))return fail('schema');
    result.push(field.value as (typeof result)[number]);
  }return Object.freeze(result);
}
export function parseOrdinaryFollowerSupport(input:unknown,historical:boolean):Readonly<OrdinaryFollowerSupport|OrdinaryFollowerAdmission>{
  const surface=input&&typeof input==='object'?Object.getOwnPropertyDescriptor(input,'surface')?.value:undefined;
  const platform=surface==='browser'?['extensionId']:surface==='desktop'?['appIdentifier','appVersion','windowLabel','bundleTypes']:fail('schema');
  const row=record(input,['schema','purpose','reviewSha256','surface',...platform,'source',...(!historical?['limits']:[])]);
  if(row.schema!==1||row.purpose!==(historical?'historical-forward-follower':'ordinary-forward-follower'))return fail('schema');
  let target:Pick<Extract<OrdinaryFollowerSupport,{surface:'browser'}>,'surface'|'extensionId'>|Pick<Extract<OrdinaryFollowerSupport,{surface:'desktop'}>,'surface'|'appIdentifier'|'appVersion'|'windowLabel'|'bundleTypes'>;
  if(surface==='browser'){if(typeof row.extensionId!=='string'||!/^[a-p]{32}$/.test(row.extensionId))return fail('schema');target={surface,extensionId:row.extensionId};}
  else{if(row.appIdentifier!=='cash.smirk.wallet'||typeof row.appVersion!=='string'||!/^0\.[0-9]+\.[0-9]+$/.test(row.appVersion)||row.windowLabel!=='main')return fail('schema');
    target={surface:'desktop',appIdentifier:row.appIdentifier,appVersion:row.appVersion,windowLabel:'main',bundleTypes:bundles(row.bundleTypes)};}
  const raw=record(row.source,['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId']);
  try{nativePairFromAlgorithm(raw.algorithmId,'follower-recovery');}catch{return fail('schema');}
  const source:OrdinaryFollowerSupport['source']=Object.freeze({nativeInputsDigest32:digest(raw.nativeInputsDigest32),productWasmDigest32:digest(raw.productWasmDigest32),productGlueDigest32:digest(raw.productGlueDigest32),walletWasmDigest32:digest(raw.walletWasmDigest32),algorithmId:raw.algorithmId as string});
  const base:OrdinaryFollowerSupport={schema:1,purpose:historical?'historical-forward-follower':'ordinary-forward-follower',reviewSha256:digest(row.reviewSha256),...target,source};
  if(historical)return Object.freeze(base);
  const limits=record(row.limits,['ltcPrincipalAtoms','wowPrincipalAtoms','wowDepositFeeAtoms']);
  return Object.freeze({...base,purpose:'ordinary-forward-follower',limits:Object.freeze({ltcPrincipalAtoms:atoms(limits.ltcPrincipalAtoms),wowPrincipalAtoms:atoms(limits.wowPrincipalAtoms),wowDepositFeeAtoms:atoms(limits.wowDepositFeeAtoms)})});
}
export function currentOrdinaryFollowerAdmission(surface:OrdinaryFollowerSurface,pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR):Readonly<OrdinaryFollowerAdmission>|null{
  if(surface!=='browser'&&surface!=='desktop')return fail('surface');
  const selected=nativeBuildRow(surface,surface,nativePairAlgorithm(pair,'follower-recovery'),'ordinary-forward-follower',['ltcPrincipalAtoms','wowPrincipalAtoms','wowDepositFeeAtoms'],pair)
    ??(surface==='browser'?reviewedOrdinaryBrowserFollowerAdmission:reviewedOrdinaryDesktopFollowerAdmission);
  if(selected===null)return null;const value=parseOrdinaryFollowerSupport(selected as never,false) as OrdinaryFollowerAdmission;
  if(value.surface!==surface)return fail('surface');if(value.source.algorithmId!==nativePairAlgorithm(pair,'follower-recovery'))return null;return value;
}
export function currentHistoricalFollowerSupport(surface:OrdinaryFollowerSurface,pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR):Readonly<OrdinaryFollowerSupport>|null{
  if(surface!=='browser'&&surface!=='desktop')return fail('surface');
  const selected=nativeBuildRow(surface,surface,nativePairAlgorithm(pair,'follower-recovery'),'historical-forward-follower',null,pair)
    ??(surface==='browser'?reviewedHistoricalBrowserFollowerSupport:reviewedHistoricalDesktopFollowerSupport);
  if(selected===null)return null;const value=parseOrdinaryFollowerSupport(selected as never,true);
  if(value.surface!==surface)return fail('surface');if(value.source.algorithmId!==nativePairAlgorithm(pair,'follower-recovery'))return null;return value;
}
export function assertOrdinaryFollowerTerms(policy:OrdinaryFollowerAdmission,terms:Readonly<Record<string,string>>,maxFee:string):void{
  const {pair,utxoFirst}=nativeChainPair(terms.coin_from,terms.coin_to);
  if(terms.protocol_version!=='8'||!utxoFirst||policy.source.algorithmId!==nativePairAlgorithm(pair,'follower-recovery')||terms.swap_type!=='5')return fail('terms');
  if(BigInt(atoms(terms.amount_from))>BigInt(policy.limits.ltcPrincipalAtoms)||BigInt(atoms(terms.amount_to))>BigInt(policy.limits.wowPrincipalAtoms)||BigInt(atoms(maxFee))>BigInt(policy.limits.wowDepositFeeAtoms))return fail('limits');
}
