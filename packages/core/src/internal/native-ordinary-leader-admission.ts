/** Reviewed source data only. Parsing or copying it never creates an owner capability. */
import type { NativeSettlementBackupBundle } from '../swaps/basicswap/settlement-backup';
export interface OrdinaryLeaderSupport {
  readonly schema:1; readonly purpose:'ordinary-native-ltc-leader'|'historical-native-ltc-leader';
  readonly reviewSha256:string; readonly network:'mainnet'; readonly role:'leader';
  readonly coinFrom:'LTC'; readonly coinTo:'WOW'; readonly protocol:7; readonly swapType:5;
  readonly surface:'persistent-browser-mv3'; readonly extensionId:string;
  readonly source:Omit<NativeSettlementBackupBundle['source'],'sourceCommit40'>;
}
export interface OrdinaryLeaderAdmission extends OrdinaryLeaderSupport {
  readonly purpose:'ordinary-native-ltc-leader';
  readonly limits:Readonly<{ltcPrincipalAtoms:string;wowPrincipalAtoms:string;ltcFundingFeeAtoms:string;wowSweepFeeAtoms:string}>;
}
export const reviewedOrdinaryLeaderAdmission:OrdinaryLeaderAdmission|null=null;
export const reviewedHistoricalLeaderSupport:OrdinaryLeaderSupport|null=null;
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
const common=['schema','purpose','reviewSha256','network','role','coinFrom','coinTo','protocol','swapType','surface','extensionId','source'];
/** Pure shape validation. Runtime admission reads only the two fixed source constants. */
export function parseOrdinaryLeaderSupport(value:unknown,historical:boolean):Readonly<OrdinaryLeaderSupport|OrdinaryLeaderAdmission>{
  const row=record(value,historical?common:[...common,'limits']);
  if(row.schema!==1||row.purpose!==(historical?'historical-native-ltc-leader':'ordinary-native-ltc-leader')||row.network!=='mainnet'||row.role!=='leader'
    ||row.coinFrom!=='LTC'||row.coinTo!=='WOW'||row.protocol!==7||row.swapType!==5||row.surface!=='persistent-browser-mv3'
    ||typeof row.extensionId!=='string'||!/^[a-p]{32}$/.test(row.extensionId))return fail('schema');
  const source=record(row.source,['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId']);
  if(source.algorithmId!=='BasicSwap/LTC-WOW/leader-settlement/v1')return fail('schema');
  const base:OrdinaryLeaderSupport={schema:1,purpose:historical?'historical-native-ltc-leader':'ordinary-native-ltc-leader',reviewSha256:hash(row.reviewSha256),network:'mainnet',role:'leader',coinFrom:'LTC',coinTo:'WOW',protocol:7,swapType:5,surface:'persistent-browser-mv3',extensionId:row.extensionId,
    source:Object.freeze({nativeInputsDigest32:hash(source.nativeInputsDigest32),productWasmDigest32:hash(source.productWasmDigest32),productGlueDigest32:hash(source.productGlueDigest32),walletWasmDigest32:hash(source.walletWasmDigest32),algorithmId:source.algorithmId})};
  if(historical)return Object.freeze(base);
  const limits=record(row.limits,['ltcPrincipalAtoms','wowPrincipalAtoms','ltcFundingFeeAtoms','wowSweepFeeAtoms']);
  return Object.freeze({...base,purpose:'ordinary-native-ltc-leader',limits:Object.freeze({ltcPrincipalAtoms:atoms(limits.ltcPrincipalAtoms),wowPrincipalAtoms:atoms(limits.wowPrincipalAtoms),ltcFundingFeeAtoms:atoms(limits.ltcFundingFeeAtoms),wowSweepFeeAtoms:atoms(limits.wowSweepFeeAtoms)})});
}
export function currentOrdinaryLeaderAdmission():Readonly<OrdinaryLeaderAdmission>|null {
  return reviewedOrdinaryLeaderAdmission===null?null:parseOrdinaryLeaderSupport(reviewedOrdinaryLeaderAdmission,false) as OrdinaryLeaderAdmission;
}
export function currentHistoricalLeaderSupport():Readonly<OrdinaryLeaderSupport>|null {
  return reviewedHistoricalLeaderSupport===null?null:parseOrdinaryLeaderSupport(reviewedHistoricalLeaderSupport,true);
}
export function assertOrdinaryLeaderTerms(policy:OrdinaryLeaderAdmission,proposal:Readonly<Record<string,string>>):void{
  if(proposal.protocol_version!=='7'||proposal.coin_from!=='3'||proposal.coin_to!=='9'||proposal.swap_type!=='5')return fail('terms');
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
