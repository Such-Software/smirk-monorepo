import type { FirstOriginalLeaderAdmission } from '../../../core/dist/internal/first-original-leader-admission.js';
/** Public calculations and closed request parsing. These values grant no execution authority. */
import { validateSettlementPolicy } from '@smirk/core/internal/wallet-authority';
import type { NativeSwapSettlementMetadata, NativeSwapSettlementRequest } from '@smirk/ui';

const readCodes=new Set(['BOUNDED_ABORTED','BOUNDED_AUTHORITY_CHANGED','BOUNDED_BODY_LIMIT','BOUNDED_BODY_UNAVAILABLE',
  'BOUNDED_HTTP_ERROR','BOUNDED_INVALID_OPTIONS','BOUNDED_TIMEOUT','BOUNDED_TRANSPORT_OR_JSON']);
export class NativeMakerSettlementPolicyRefusal extends Error {
  readonly status?:number;readonly sourceCode?:string;
  constructor(readonly cause:'height'|'fee'|'cap'|'origin'|'deadline'|'destination'|'request'|'context'|'funding',status?:number,code?:unknown) {
    const http=typeof status==='number'&&Number.isInteger(status)&&status>=100&&status<=599?status:undefined;
    const sourceCode=typeof code==='string'&&readCodes.has(code)?code:undefined;
    super(cause==='funding'?'Maker LTC funding is unavailable: complete backup/restore, inventory, monitor and case admission are required.':
      `Maker settlement policy refused: ${cause}${sourceCode?' '+sourceCode:''}${http?' (HTTP '+http+')':''}.`);
    if(http!==undefined)this.status=http;if(sourceCode!==undefined)this.sourceCode=sourceCode;
  }
}
const refuse=(cause:ConstructorParameters<typeof NativeMakerSettlementPolicyRefusal>[0]):never=>{throw new NativeMakerSettlementPolicyRefusal(cause);};
const U64=(1n<<64n)-1n;
function positive(value:unknown,cause:'cap'|'deadline'):bigint {
  if(typeof value!=='string'||!/^[1-9][0-9]{0,19}$/.test(value))return refuse(cause);
  const n=BigInt(value);if(n>U64)return refuse(cause);return n;
}
function safe(value:unknown,cause:'height'|'fee'|'deadline'):number {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<=0)return refuse(cause);return value;
}
function data(value:unknown,keys:readonly string[],cause:'request'|'context'):Record<string,unknown>{
  if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return refuse(cause);
  const fields=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(value).length!==keys.length||keys.some(key=>!fields[key]||!Object.hasOwn(fields[key]!,'value')))return refuse(cause);
  return Object.fromEntries(keys.map(key=>[key,fields[key]!.value]));
}
/** WOW get_info.height is a block count, not a zero-based tip index. */
export function makerWowTip(blockCount:unknown):number {
  const height=safe(blockCount,'height');if(height<=1)return refuse('height');return height-1;
}
export function makerWowFeeQuote(value:unknown):Readonly<{feePerWeight:string;feeMask:string}>{
  if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return refuse('fee');
  const fields=Object.getOwnPropertyDescriptors(value);
  for(const key of ['outputs','per_byte_fee','fee_mask'])if(!fields[key]||!Object.hasOwn(fields[key]!,'value'))return refuse('fee');
  if(!Array.isArray(fields.outputs!.value))return refuse('fee');
  // Owned outputs are irrelevant to this maker's sweep quote, including an empty list.
  return Object.freeze({feePerWeight:String(safe(fields.per_byte_fee!.value,'fee')),feeMask:String(safe(fields.fee_mask!.value,'fee'))});
}
export function assertMakerOrigin(origin:number,currentTip:number,previousTip=origin):void {
  safe(origin,'height');safe(currentTip,'height');safe(previousTip,'height');
  if(previousTip<origin||currentTip<previousTip||currentTip-origin>32)return refuse('origin');
}
export interface MakerSettlementPolicyInput {
  readonly destination:string;readonly maxFeeAtoms:string;readonly amountWowAtoms:string;
  readonly feePerWeight:string;readonly feeMask:string;readonly restoreOrigin:number;readonly currentTip:number;
  readonly nowSeconds:number;readonly ownerDeadlineSeconds:number;readonly peerDeadlineSeconds:number;
  readonly originalWalletExpiryMs?:number;
}
/** Structural cap validation is separate from the still-required case-budget admission. */
export function makerSweepFeeCap(maxFeeAtoms:unknown,amountWowAtoms:unknown):string {
  const maximum=positive(maxFeeAtoms,'cap'),amount=positive(amountWowAtoms,'cap');
  if(maximum>=amount)return refuse('cap');return maximum.toString();
}
/** No reviewed case/backup/monitor admission exists in this source cut. */
export function assertMakerInitialFundingAdmission():never {return refuse('funding');}
export function makerSettlementPolicy(input:MakerSettlementPolicyInput):string {
  const maximum=makerSweepFeeCap(input.maxFeeAtoms,input.amountWowAtoms);
  assertMakerOrigin(input.restoreOrigin,input.currentTip);
  const now=BigInt(safe(input.nowSeconds,'deadline'));
  let until=[now+600n,BigInt(safe(input.ownerDeadlineSeconds,'deadline')),BigInt(safe(input.peerDeadlineSeconds,'deadline'))].reduce((a,b)=>a<b?a:b);
  if(input.originalWalletExpiryMs!==undefined){const expiry=safe(input.originalWalletExpiryMs,'deadline');until=until<BigInt(Math.floor(expiry/1000))?until:BigInt(Math.floor(expiry/1000));}
  if(until<=now)return refuse('deadline');
  if(typeof input.destination!=='string'||input.destination.length<64||input.destination.length>256||!/^[1-9A-HJ-NP-Za-km-z]+$/.test(input.destination))return refuse('destination');
  const text=JSON.stringify({schema:1,wowDestination:input.destination,wowMaxFee:maximum,
    wowFeePerWeight:positive(input.feePerWeight,'cap').toString(),wowFeeMask:positive(input.feeMask,'cap').toString(),
    wowRestoreOrigin:String(input.restoreOrigin),fundingValidUntil:until.toString(),wowMinConfirmations:10,
    ltcLockMinConfirmations:6,ltcReleaseMarginSeconds:3600,refundSpendMinConfirmations:6});
  validateSettlementPolicy(text);return text;
}
/** Closed public action DTO only. The manager retains and checks the actual handle. */
export function makerSettlementRequest(input:unknown):NativeSwapSettlementRequest {
  if(!input||typeof input!=='object')return refuse('request');
  const action=Object.getOwnPropertyDescriptor(input,'action');if(!action||!Object.hasOwn(action,'value'))return refuse('request');
  const name=action.value;
  if(['discover-wow','register-wow-watch','fund-lock','retry-funding-intent','prepare-wow-sweep'].includes(name)){
    data(input,['action'],'request');return Object.freeze({action:name}) as NativeSwapSettlementRequest;
  }
  if(name==='observe-wow'){
    const row=data(input,['action','transaction32'],'request');
    if(typeof row.transaction32!=='string'||!/^[0-9a-f]{64}$/.test(row.transaction32))return refuse('request');
    return Object.freeze({action:name,transaction32:row.transaction32});
  }
  if(name==='publish-msg4'||name==='release-msg5'){
    const row=data(input,['action','retry'],'request');if(typeof row.retry!=='boolean')return refuse('request');
    return Object.freeze({action:name,retry:row.retry});
  }
  if(name==='publish-recovery'){
    const row=data(input,['action','kind','retry'],'request');
    if(typeof row.kind!=='string'||!['refund','refund-spend','wow-sweep'].includes(row.kind)||typeof row.retry!=='boolean')return refuse('request');
    return Object.freeze({action:name,kind:row.kind as 'refund'|'refund-spend'|'wow-sweep',retry:row.retry});
  }
  return refuse('request');
}
export interface MakerSettlementViewContext {
  readonly scopeKey:string;readonly revision:number;readonly session32:string;readonly graphDigest32:string;
  readonly capsuleDigest32:string;readonly checkpointDigest32:string;readonly checkpointRevision:string;readonly unsignedLockTxid:string;
}
const contextKeys=['scopeKey','revision','session32','graphDigest32','capsuleDigest32','checkpointDigest32','checkpointRevision','unsignedLockTxid'];
export function makerSettlementViewContext(input:unknown):Readonly<MakerSettlementViewContext>{
  const row=data(input,contextKeys,'context');
  if(typeof row.scopeKey!=='string'||row.scopeKey.length===0||row.scopeKey.length>128||typeof row.revision!=='number'||!Number.isSafeInteger(row.revision)||row.revision<0)return refuse('context');
  for(const key of ['session32','graphDigest32','capsuleDigest32','checkpointDigest32','unsignedLockTxid'])if(typeof row[key]!=='string'||!/^[0-9a-f]{64}$/.test(row[key] as string))return refuse('context');
  positive(row.checkpointRevision,'deadline');return Object.freeze({...row}) as unknown as MakerSettlementViewContext;
}
export function makerSettlementContext(scopeKey:string,revision:number,metadata:NativeSwapSettlementMetadata):Readonly<MakerSettlementViewContext>{
  return makerSettlementViewContext({scopeKey,revision,session32:metadata.session32,graphDigest32:metadata.graphDigest32,
    capsuleDigest32:metadata.capsuleDigest32,checkpointDigest32:metadata.checkpointDigest32,checkpointRevision:metadata.checkpointRevision,unsignedLockTxid:metadata.unsignedLockTxid});
}

/** Equality of public case/view labels only; callers still need the actual retained handle. */
export function assertMakerSettlementContext(expected:MakerSettlementViewContext,current:MakerSettlementViewContext):void {
  const a=makerSettlementViewContext(expected),b=makerSettlementViewContext(current);
  for(const key of contextKeys)if(a[key as keyof MakerSettlementViewContext]!==b[key as keyof MakerSettlementViewContext])return refuse('context');
}

/** Exact public constraints only. The original controller and Core retain authority. */
export function assertFirstMakerConstraints(policy:Readonly<FirstOriginalLeaderAdmission>,proposal:unknown,backendUrl:string,dialect:string,
  relayUrls:readonly string[],walletFingerprint:string,ownerDeadline:number):void {
  const terms=data(proposal,Object.keys(policy.proposal),'request');
  if(Object.keys(policy.proposal).some(key=>terms[key]!==policy.proposal[key as keyof typeof policy.proposal])
    ||backendUrl!==policy.backend.url||dialect!==policy.backend.dialect||walletFingerprint!==policy.walletFingerprint
    ||ownerDeadline!==Number(policy.proposal.deadline)||relayUrls.length!==policy.relayUrls.length
    ||relayUrls.some((url,i)=>url!==policy.relayUrls[i]))refuse('context');
}
export function assertFirstMakerFundingCaps(policy:Readonly<FirstOriginalLeaderAdmission>,amountAtoms:string,feeAtoms:string,wowMaximum?:string):void {
  const lock=positive(amountAtoms,'cap'),fee=positive(feeAtoms,'cap');
  if(amountAtoms!==policy.proposal.amount_from||fee>BigInt(policy.fees.fundingAtoms)
    ||BigInt(policy.fees.refundAtoms)<lock||BigInt(policy.fees.refundSpendAtoms)<lock
    ||BigInt(policy.ltcAllocationAtoms)<lock+BigInt(policy.fees.fundingAtoms)+BigInt(policy.fees.successAtoms)+lock
    ||wowMaximum!==undefined&&wowMaximum!==policy.fees.wowSweepAtoms)refuse('cap');
}
