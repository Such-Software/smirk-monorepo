import { LEGACY_NATIVE_CHAIN_PAIR, nativeChainPair, nativePairAlgorithm, nativePairFromAssets, type NativeChainPair } from '../swaps/basicswap/chain-pair';
/** Reviewed source data only. Parsing or copying it never creates an owner capability. */
import type { NativeSettlementBackupBundle } from '../swaps/basicswap/settlement-backup';
interface OrdinaryLeaderCommon {
  readonly schema:1; readonly purpose:'ordinary-native-ltc-leader'|'historical-native-ltc-leader';
  readonly reviewSha256:string; readonly network:'mainnet'; readonly role:'leader';
  readonly coinFrom:'BTC'|'LTC'; readonly coinTo:'XMR'|'WOW'; readonly protocol:8; readonly swapType:5;
  readonly source:Omit<NativeSettlementBackupBundle['source'],'sourceCommit40'|'algorithmId'> & Readonly<{algorithmId:string}>;
}
import { nativeBuildRow } from './native-build-admission';
export type OrdinaryDesktopBundle='app'|'appimage'|'deb'|'rpm'|'msi'|'nsis';
export type OrdinaryLeaderSupport=OrdinaryLeaderCommon & (
  Readonly<{surface:'persistent-browser-mv3';extensionId:string}> |
  Readonly<{surface:'native-desktop';appIdentifier:string;appVersion:string;windowLabel:'main';bundleTypes:readonly OrdinaryDesktopBundle[]}>
);
export type OrdinaryLeaderAdmission = OrdinaryLeaderSupport & {
  readonly purpose:'ordinary-native-ltc-leader';
  readonly limits:Readonly<{ltcPrincipalAtoms:string;wowPrincipalAtoms:string;ltcFundingFeeAtoms:string;wowSweepFeeAtoms:string}>;
}
export const reviewedOrdinaryLeaderAdmission:OrdinaryLeaderAdmission|null =null;
export const reviewedHistoricalLeaderSupport:OrdinaryLeaderSupport|null = {
  "coinFrom": "LTC",
  "coinTo": "WOW",
  "extensionId": "gcloijobmhcjmacnogighdjaphmimhbl",
  "network": "mainnet",
  "protocol": 8,
  "purpose": "historical-native-ltc-leader",
  "reviewSha256": "bf5967566fd9c2465a275edf5d819efa1aac6f36cdaecfb912dc7adc0d86f0fb",
  "role": "leader",
  "schema": 1,
  "source": {
    "algorithmId": "BasicSwap/LTC-WOW/leader-settlement/v1",
    "nativeInputsDigest32": "db33426dd5edd7fab8eb55d027b84c912a97927d442d978874c1eb99cb00998e",
    "productGlueDigest32": "79019ac5460ba421fd3e8da3328f474f80eb41b1c7c2bd045c94fde4cf5d255a",
    "productWasmDigest32": "652d9f3212d33aab9d5d406f51fb7772898201e96d4e6d02ffadc89ab17754d9",
    "walletWasmDigest32": "4ed2ceb28e6b061b6729fabac6ca01d03c32b81deb6544c0901c252652d7c468"
  },
  "surface": "persistent-browser-mv3",
  "swapType": 5
};
export const reviewedOrdinaryDesktopLeaderAdmission:OrdinaryLeaderAdmission|null=null;
export const reviewedHistoricalDesktopLeaderSupport:OrdinaryLeaderSupport|null=null;
export class OrdinaryLeaderAdmissionRefusal extends Error {
  constructor(readonly cause:'schema'|'closed'|'source'|'surface'|'terms'|'limits'){super(`Ordinary leader admission refused: ${cause}.`);}
}
const fail=(cause:OrdinaryLeaderAdmissionRefusal['cause']):never=>{throw new OrdinaryLeaderAdmissionRefusal(cause);};
function record(value:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return fail('schema');
  const fields=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(fields).length!==keys.length||keys.some(key=>!fields[key]||!Object.hasOwn(fields[key]!,'value')))return fail('schema');
  return Object.fromEntries(keys.map(key=>[key,fields[key]!.value]));
}
const hash=(value:unknown,length=64):string=>{if(typeof value!=='string'||value.length!==length||!/^[0-9a-f]+$/.test(value)||!/[1-9a-f]/.test(value))return fail('schema');return value;};
function atoms(value:unknown):string {if(typeof value!=='string'||!/^[1-9][0-9]{0,19}$/.test(value)||BigInt(value)>(1n<<64n)-1n)return fail('schema');return value;}
function bundleTypes(value:unknown):readonly OrdinaryDesktopBundle[]{
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)return fail('schema');
  const fields=Object.getOwnPropertyDescriptors(value) as unknown as Record<string,PropertyDescriptor>,length=fields.length?.value;
  if(!Number.isSafeInteger(length)||length<1||length>6||Reflect.ownKeys(fields).length!==length+1)return fail('schema');
  const copy:OrdinaryDesktopBundle[]=[];
  for(let index=0;index<length;index++){
    const field=fields[String(index)];if(!field||!Object.hasOwn(field,'value')||typeof field.value!=='string'
      ||!['app','appimage','deb','rpm','msi','nsis'].includes(field.value)||copy.includes(field.value as OrdinaryDesktopBundle))return fail('schema');
    copy.push(field.value as OrdinaryDesktopBundle);
  }
  return Object.freeze(copy);
}
const common=['schema','purpose','reviewSha256','network','role','coinFrom','coinTo','protocol','swapType','surface','source'];
/** Pure shape validation. Runtime admission reads only fixed per-surface source selectors. */
export function parseOrdinaryLeaderSupport(value:unknown,historical:boolean):Readonly<OrdinaryLeaderSupport|OrdinaryLeaderAdmission>{
  const surface=value&&typeof value==='object'?Object.getOwnPropertyDescriptor(value,'surface')?.value:undefined;
  const platform=surface==='persistent-browser-mv3'?['extensionId']:surface==='native-desktop'?['appIdentifier','appVersion','windowLabel','bundleTypes']:fail('schema');
  const keys=[...common,...platform];
  const row=record(value,historical?keys:[...keys,'limits']);
  if(row.schema!==1||row.purpose!==(historical?'historical-native-ltc-leader':'ordinary-native-ltc-leader')||row.network!=='mainnet'||row.role!=='leader'
    ||!['BTC','LTC'].includes(String(row.coinFrom))||!['XMR','WOW'].includes(String(row.coinTo))||row.protocol!==8||row.swapType!==5)return fail('schema');
  let target: Pick<Extract<OrdinaryLeaderSupport,{surface:'persistent-browser-mv3'}>,'surface'|'extensionId'> | Pick<Extract<OrdinaryLeaderSupport,{surface:'native-desktop'}>,'surface'|'appIdentifier'|'appVersion'|'windowLabel'|'bundleTypes'>;
  if(surface==='persistent-browser-mv3'){
    if(typeof row.extensionId!=='string'||!/^[a-p]{32}$/.test(row.extensionId))return fail('schema');
    target={surface,extensionId:row.extensionId};
  }else{
    if(row.appIdentifier!=='cash.smirk.wallet'||typeof row.appVersion!=='string'||!/^0\.[0-9]+\.[0-9]+$/.test(row.appVersion)||row.windowLabel!=='main')return fail('schema');
    target={surface:'native-desktop',appIdentifier:row.appIdentifier,appVersion:row.appVersion,windowLabel:'main',bundleTypes:bundleTypes(row.bundleTypes)};
  }
  const source=record(row.source,['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId']);
  const pair=nativePairFromAssets(String(row.coinFrom).toLowerCase(),String(row.coinTo).toLowerCase());
  if(source.algorithmId!==nativePairAlgorithm(pair,'leader-settlement'))return fail('schema');
  const base:OrdinaryLeaderSupport={schema:1,purpose:historical?'historical-native-ltc-leader':'ordinary-native-ltc-leader',reviewSha256:hash(row.reviewSha256),network:'mainnet',role:'leader',coinFrom:row.coinFrom as 'BTC'|'LTC',coinTo:row.coinTo as 'XMR'|'WOW',protocol:8,swapType:5,...target,
    source:Object.freeze({nativeInputsDigest32:hash(source.nativeInputsDigest32),productWasmDigest32:hash(source.productWasmDigest32),productGlueDigest32:hash(source.productGlueDigest32),walletWasmDigest32:hash(source.walletWasmDigest32),algorithmId:source.algorithmId as string})};
  if(historical)return Object.freeze(base);
  const limits=record(row.limits,['ltcPrincipalAtoms','wowPrincipalAtoms','ltcFundingFeeAtoms','wowSweepFeeAtoms']);
  return Object.freeze({...base,purpose:'ordinary-native-ltc-leader',limits:Object.freeze({ltcPrincipalAtoms:atoms(limits.ltcPrincipalAtoms),wowPrincipalAtoms:atoms(limits.wowPrincipalAtoms),ltcFundingFeeAtoms:atoms(limits.ltcFundingFeeAtoms),wowSweepFeeAtoms:atoms(limits.wowSweepFeeAtoms)})});
}
function leaderBuildRow(surface:'browser'|'desktop',pair:NativeChainPair,historical:boolean):Record<string,unknown>|null{
  const row=nativeBuildRow(surface,surface==='desktop'?'native-desktop':'persistent-browser-mv3',nativePairAlgorithm(pair,'leader-settlement'),
    historical?'historical-native-ltc-leader':'ordinary-native-ltc-leader',historical?null:['ltcPrincipalAtoms','wowPrincipalAtoms','ltcFundingFeeAtoms','wowSweepFeeAtoms'],pair);
  if(!row)return null;
  return {...row,network:'mainnet',role:'leader',coinFrom:pair.utxoAsset.toUpperCase(),coinTo:pair.privacyAsset.toUpperCase(),protocol:8,swapType:5};
}
export function currentOrdinaryLeaderAdmission(surface:'browser'|'desktop'='browser',pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR):Readonly<OrdinaryLeaderAdmission>|null {
  if(surface!=='browser'&&surface!=='desktop')return fail('surface');
  const selected=leaderBuildRow(surface,pair,false)??(surface==='desktop'?reviewedOrdinaryDesktopLeaderAdmission:reviewedOrdinaryLeaderAdmission);
  if(selected===null)return null;
  const policy=parseOrdinaryLeaderSupport(selected,false) as OrdinaryLeaderAdmission;
  if(policy.surface!==(surface==='desktop'?'native-desktop':'persistent-browser-mv3'))return fail('surface');
  if(policy.source.algorithmId!==nativePairAlgorithm(pair,'leader-settlement'))return null;
  return policy;
}
export function currentHistoricalLeaderSupport(surface:'browser'|'desktop'='browser',pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR):Readonly<OrdinaryLeaderSupport>|null {
  if(surface!=='browser'&&surface!=='desktop')return fail('surface');
  const selected=leaderBuildRow(surface,pair,true)??(surface==='desktop'?reviewedHistoricalDesktopLeaderSupport:reviewedHistoricalLeaderSupport);
  if(selected===null)return null;
  const policy=parseOrdinaryLeaderSupport(selected,true);
  if(policy.surface!==(surface==='desktop'?'native-desktop':'persistent-browser-mv3'))return fail('surface');
  if(policy.source.algorithmId!==nativePairAlgorithm(pair,'leader-settlement'))return null;
  return policy;
}
export function assertOrdinaryLeaderTerms(policy:OrdinaryLeaderAdmission,proposal:Readonly<Record<string,string>>):void{
  const {pair,utxoFirst}=nativeChainPair(proposal.coin_from,proposal.coin_to);
  if(proposal.protocol_version!=='8'||!utxoFirst||policy.source.algorithmId!==nativePairAlgorithm(pair,'leader-settlement')||proposal.swap_type!=='5')return fail('terms');
  if(BigInt(atoms(proposal.amount_from))>BigInt(policy.limits.ltcPrincipalAtoms)||BigInt(atoms(proposal.amount_to))>BigInt(policy.limits.wowPrincipalAtoms))return fail('limits');
}

export type OrdinaryLeaderProposal=Readonly<Record<'protocol_version'|'coin_from'|'coin_to'|'amount_from'|'amount_to'|'min_bid_amount'|'time_valid'|'lock_type'|'lock_value'|'swap_type'|'message_nets'|'fee_from'|'fee_to'|'deadline',string>>;
/** Informational terms only; their native approval commitment is checked by the genuine Core owner. */
export function ordinaryLeaderProposal(value:unknown):OrdinaryLeaderProposal{
  const row=record(value,['protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type','message_nets','fee_from','fee_to','deadline']);
  if(row.message_nets!=='nostr')return fail('terms');
  for(const [key,value]of Object.entries(row))if(key!=='message_nets'&&(typeof value!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(value)||BigInt(value)>(1n<<64n)-1n))return fail('terms');
  return Object.freeze(row) as OrdinaryLeaderProposal;
}

/** Content identity only. The original actor separately captures and binds actual producer provenance. */
export function ordinaryLeaderArtifactMatches(policy:OrdinaryLeaderSupport,source:NativeSettlementBackupBundle['source']):boolean{
  const {sourceCommit40,...content}=source;
  return /^[0-9a-f]{40}$/.test(sourceCommit40)&&/[1-9a-f]/.test(sourceCommit40)
    &&Object.keys(content).length===Object.keys(policy.source).length&&Object.entries(policy.source).every(([key,value])=>content[key as keyof typeof content]===value);
}
