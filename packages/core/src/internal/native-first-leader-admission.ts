/** Fixed first-maker constraints only. Data never grants custody or funding. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import type { NativeSettlementBackupBundle } from '../swaps/basicswap/settlement-backup';
import { nativeOfferAmountsAccepted } from '../swaps/basicswap/offer-amount-limits';
const numericTerms = ['protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type','fee_from','fee_to','deadline'] as const;
export type FirstNativeLeaderProposal = Readonly<Record<typeof numericTerms[number] | 'message_nets', string>>;
export interface FirstNativeLeaderAdmission {
  readonly schema: 1; readonly purpose: 'first-native-ltc-leader';
  readonly campaign32: string; readonly case32: string; readonly allocationDigest32: string;
  readonly walletFingerprint: string; readonly extensionId: string; readonly surface: 'persistent-browser-mv3';
  readonly ltcAllocationAtoms: string; readonly wowAllocationAtoms: string;
  readonly proposal: FirstNativeLeaderProposal; readonly relayUrls: readonly string[]; readonly discoveryRecipient33: string;
  readonly backend: Readonly<{url: string; dialect: 'namespaced' | 'flat'; identity32: string}>;
  readonly source: NativeSettlementBackupBundle['source']; readonly clientSourceCommit40: string;
  readonly fees: Readonly<{fundingAtoms: string; successAtoms: string; refundAtoms: string; refundSpendAtoms: string; wowSweepAtoms: string}>;
}
export class FirstNativeLeaderRefusal extends Error {
  constructor(readonly cause: 'closed'|'schema'|'source'|'surface'|'wallet'|'lifetime'|'storage'|'installation'|'association'|'funding'|'budget') {
    super(`First maker enrollment refused: ${cause}.`);
  }
}
const refuse = (cause: ConstructorParameters<typeof FirstNativeLeaderRefusal>[0]): never => { throw new FirstNativeLeaderRefusal(cause); };
export const firstNativeLeaderAdmission: Readonly<Omit<FirstNativeLeaderAdmission, 'clientSourceCommit40'>> | null = null;
/** A separately reviewed fixed build producer must establish full client provenance. */
const clientSourceIdentity=(import.meta as ImportMeta & {readonly __SMIRK_FIRST_NATIVE_LEADER_CLIENT_SOURCE_COMMIT40__?:unknown}).__SMIRK_FIRST_NATIVE_LEADER_CLIENT_SOURCE_COMMIT40__;
export function firstNativeLeaderClientSourceIdentity(): string | null {
  return typeof clientSourceIdentity==='string'&&/^[0-9a-f]{40}$/.test(clientSourceIdentity)&&/[1-9a-f]/.test(clientSourceIdentity)?clientSourceIdentity:null;
}
const validatedPolicies = new WeakMap<object, Readonly<FirstNativeLeaderAdmission>>();
const caseFields = ['schema','purpose','campaign32','case32','allocationDigest32','walletFingerprint','extensionId','surface','ltcAllocationAtoms','wowAllocationAtoms','proposal','relayUrls','discoveryRecipient33','backend','source','fees'] as const;
function data(value: unknown, names: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype,null].includes(Object.getPrototypeOf(value))) return refuse('schema');
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== names.length || names.some(name => !fields[name] || !Object.hasOwn(fields[name]!, 'value'))) return refuse('schema');
  return Object.fromEntries(names.map(name => [name, fields[name]!.value]));
}
function hash(value: unknown, length = 64): string {
  if (typeof value !== 'string' || value.length !== length || !/^[0-9a-f]+$/.test(value) || !/[1-9a-f]/.test(value)) return refuse('schema');
  return value;
}
function atoms(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value) || BigInt(value) > (1n << 64n)-1n) return refuse('schema');
  return value;
}
function endpoint(value: unknown, relay = false): string {
  if (typeof value !== 'string' || value.length > 2048) return refuse('schema');
  let url:URL;try{url=new URL(value);}catch{return refuse('schema');}
  if (url.username || url.password || url.search || url.hash || url.href !== value
    || !(relay ? ['wss:','ws:'] : ['https:','http:']).includes(url.protocol)
    || ['http:','ws:'].includes(url.protocol) && !['127.0.0.1','localhost','[::1]'].includes(url.hostname)) return refuse('schema');
  return value;
}
/** Pure bounded validation, including a complete budget. It mints no provenance. */
export function validateFirstNativeLeaderAdmission(input: unknown): Readonly<FirstNativeLeaderAdmission> {
  const p = data(input, [...caseFields, 'clientSourceCommit40']);
  if (p.schema !== 1 || p.purpose !== 'first-native-ltc-leader' || p.surface !== 'persistent-browser-mv3'
    || typeof p.extensionId !== 'string' || !/^[a-p]{32}$/.test(p.extensionId)) return refuse('schema');
  return Object.freeze({...validateFirstOriginalLeaderTerms(p),extensionId:p.extensionId,surface:'persistent-browser-mv3'});
}
/** Pure shared economics and source validation. No surface or custody authority. */
export function validateFirstOriginalLeaderTerms(p: Record<string, unknown>): Omit<FirstNativeLeaderAdmission,'extensionId'|'surface'> {
  const raw = data(p.proposal, [...numericTerms,'message_nets']);
  const proposal = Object.freeze(Object.fromEntries([...numericTerms.map(name => [name,atoms(raw[name])]),['message_nets',raw.message_nets]])) as FirstNativeLeaderProposal;
  if (proposal.protocol_version !== '7' || proposal.coin_from !== '3' || proposal.coin_to !== '9' || proposal.min_bid_amount !== proposal.amount_from
    || !nativeOfferAmountsAccepted({ utxo: 'ltc', privacy: 'wow' }, BigInt(proposal.amount_from), BigInt(proposal.amount_to))
    || BigInt(proposal.time_valid) < 600n || BigInt(proposal.time_valid) > 172800n || proposal.lock_type !== '2'
    || BigInt(proposal.deadline)>8640000000000n || proposal.lock_value !== '172800' || proposal.swap_type !== '5' || proposal.message_nets !== 'nostr') return refuse('schema');
  const fee = data(p.fees,['fundingAtoms','successAtoms','refundAtoms','refundSpendAtoms','wowSweepAtoms']);
  const fees = Object.freeze(Object.fromEntries(Object.keys(fee).map(name => [name,atoms(fee[name])]))) as FirstNativeLeaderAdmission['fees'];
  const ltcAllocationAtoms = atoms(p.ltcAllocationAtoms), wowAllocationAtoms = atoms(p.wowAllocationAtoms);
  if (BigInt(fees.refundAtoms)<BigInt(proposal.amount_from)||BigInt(fees.refundSpendAtoms)<BigInt(proposal.amount_from)
    || BigInt(ltcAllocationAtoms) < 2n*BigInt(proposal.amount_from) + BigInt(fees.fundingAtoms) + BigInt(fees.successAtoms)
    || BigInt(wowAllocationAtoms) < BigInt(proposal.amount_to) + BigInt(fees.wowSweepAtoms)) return refuse('budget');
  const backend = data(p.backend,['url','dialect','identity32']);
  if (!['namespaced','flat'].includes(backend.dialect as string)) return refuse('schema');
  const source = data(p.source,['sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId']);
  if (source.algorithmId !== 'BasicSwap/LTC-WOW/leader-settlement/v1') return refuse('schema');
  for (const name of ['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32']) hash(source[name]);
  hash(source.sourceCommit40,40);
  if (!Array.isArray(p.relayUrls) || p.relayUrls.length < 1 || p.relayUrls.length > 8) return refuse('schema');
  const relayFields = Object.getOwnPropertyDescriptors(p.relayUrls);
  if (Reflect.ownKeys(p.relayUrls).length !== p.relayUrls.length+1) return refuse('schema');
  const relayUrls = Object.freeze(Array.from({length:p.relayUrls.length},(_,i) => {
    const field=relayFields[String(i)];if (!field || !Object.hasOwn(field,'value')) return refuse('schema');return endpoint(field.value,true);
  }));
  if (new Set(relayUrls).size !== relayUrls.length || typeof p.discoveryRecipient33 !== 'string' || !/^(02|03)[0-9a-f]{64}$/.test(p.discoveryRecipient33)) return refuse('schema');
  return Object.freeze({schema:1,purpose:'first-native-ltc-leader',campaign32:hash(p.campaign32),case32:hash(p.case32),allocationDigest32:hash(p.allocationDigest32),
    walletFingerprint:hash(p.walletFingerprint),ltcAllocationAtoms,wowAllocationAtoms,proposal,relayUrls,
    discoveryRecipient33:p.discoveryRecipient33,backend:Object.freeze({url:endpoint(backend.url),dialect:backend.dialect as 'flat'|'namespaced',identity32:hash(backend.identity32)}),
    source:Object.freeze({...source}) as unknown as FirstNativeLeaderAdmission['source'],clientSourceCommit40:hash(p.clientSourceCommit40,40),fees});
}

function selectedFirstNativeLeaderAdmission(): Readonly<FirstNativeLeaderAdmission> | null {
  const input = firstNativeLeaderAdmission;if (input === null) return null;
  const source = firstNativeLeaderClientSourceIdentity();if (source === null) return refuse('source');
  let selected=validatedPolicies.get(input);
  if (!selected) {
    selected=validateFirstNativeLeaderAdmission({...data(input,caseFields),clientSourceCommit40:source});
    validatedPolicies.set(input,selected);
  }
  return selected;
}
export function currentFirstNativeLeaderAdmission(): Readonly<FirstNativeLeaderAdmission> {
  const selected=selectedFirstNativeLeaderAdmission();if (!selected) return refuse('closed');
  if (firstNativeLeaderClientSourceIdentity() !== selected.clientSourceCommit40) return refuse('source');return selected;
}
/** A configured wallet can require managed spending, never permit a spend. */
export function firstNativeLeaderRequiresLedger(fingerprint: string): boolean {
  const input=firstNativeLeaderAdmission;if (input === null) return false;
  // A missing producer identity cannot restore unmanaged spending for the configured wallet.
  return hash(data(input,caseFields).walletFingerprint) === fingerprint;
}
/** Existing v2 commitment encoding shared by the original controller and Core. */
export function nativeLeaderApprovalCommitment(walletScope32: string, approvalID32: string, proposal: FirstNativeLeaderProposal): string {
  const u64=(value:string)=>{if (!/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value)>(1n<<64n)-1n) return refuse('schema');const bytes=new Uint8Array(8);new DataView(bytes.buffer).setBigUint64(0,BigInt(value),false);return bytes;};
  return bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/owned-offer/approval/v2\0'),hexToBytes(hash(walletScope32)),hexToBytes(hash(approvalID32)),
    ...numericTerms.map(name=>u64(proposal[name])),new TextEncoder().encode(proposal.message_nets))));
}

/** Conservative combined recovery-fee reserve, not exact graph fees or live capacity. */
export function assertFirstNativeLeaderPlan(policy:Readonly<Omit<FirstNativeLeaderAdmission,'extensionId'|'surface'>>,plan:Readonly<{amountAtoms:string;feeAtoms:string}>):void {
  const lock=BigInt(atoms(plan.amountAtoms));
  if(plan.amountAtoms!==policy.proposal.amount_from||BigInt(atoms(plan.feeAtoms))>BigInt(policy.fees.fundingAtoms)
    ||BigInt(policy.fees.refundAtoms)<lock||BigInt(policy.fees.refundSpendAtoms)<lock
    ||BigInt(policy.ltcAllocationAtoms)<lock+BigInt(policy.fees.fundingAtoms)+BigInt(policy.fees.successAtoms)+lock)refuse('budget');
}
