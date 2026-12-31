import type { NativePrivacyAsset } from '../swaps/basicswap/chain-pair';
import { assertLedgerHistoryBudget } from './spend-ledger-backup';
/** Closed encrypted WOW ledger records. Structural validity grants no signing authority. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { canonicalJson } from '../state/session-state';

export const WOW_LEDGER_MAX_BYTES = 32 * 1024 * 1024;
export const WOW_LEDGER_MAX_OPERATIONS = 256;
export const WOW_LEDGER_MAX_PREPARATION = 4 * 1024 * 1024;
export const WOW_LEDGER_MAX_WIRE = 1_000_000;
export const WOW_LEDGER_MAX_INPUTS = 64;
export const WOW_LEDGER_RING_SIZE = 22;
export class WowLedgerRefusal extends Error {
  constructor(readonly cause: string, message = `WOW spend refused: ${cause}.`) { super(message); }
}

type OrdinaryQueryStage = 'outputs' | 'decoys';
type OrdinaryQueryReason = 'timeout' | 'authentication' | 'rate-limited' | 'server' | 'response-limit' | 'invalid-response' | 'unavailable';

/** A closed diagnostic for reads made before signing. Never retain the backend error text or request. */
export class OrdinaryPrivacyQueryRefusal extends WowLedgerRefusal {
  readonly reason: OrdinaryQueryReason;
  constructor(readonly asset: NativePrivacyAsset, readonly stage: OrdinaryQueryStage, response?: { code?: string; status?: number }) {
    const status = response?.code === 'BOUNDED_HTTP_ERROR' ? response.status : undefined;
    const reason: OrdinaryQueryReason = response?.code === 'BOUNDED_TIMEOUT' ? 'timeout'
      : response?.code === 'BOUNDED_BODY_LIMIT' ? 'response-limit'
      : response?.code === 'LWS_INVALID_RANDOM_OUTS' ? 'invalid-response'
      : status === 401 || status === 403 ? 'authentication'
      : status === 429 ? 'rate-limited'
      : status !== undefined && status >= 500 && status <= 599 ? 'server' : 'unavailable';
    const action: Record<OrdinaryQueryReason, string> = {
      timeout: 'Your wallet server took too long. Wait a moment and try again.',
      authentication: 'Reconnect to your wallet server in Settings, then try again.',
      'rate-limited': 'Your wallet server is busy. Wait a moment and try again.',
      server: 'Your wallet server is unavailable. Wait a moment and try again.',
      'response-limit': 'Your wallet server returned too much data. Check Settings > Backend.',
      'invalid-response': 'Your wallet server returned invalid payment data. Check Settings > Backend.',
      unavailable: 'Your wallet server couldn’t load the payment data. Check your connection and try again.',
    };
    super('ordinary_query_unavailable', `No ${asset.toUpperCase()} was sent. ${action[reason]}`);
    this.reason = reason;
  }
}
export const wowLedgerFail = (cause: string): never => { throw new WowLedgerRefusal(cause); };
const encoder = new TextEncoder();
export const wowLedgerDigest = (value: Uint8Array): string => bytesToHex(sha256(value));
export function privacyLedgerAsset(value: unknown): NativePrivacyAsset {
  if(value === 'wow' || value === 'xmr') return value;
  return wowLedgerFail('asset_scope');
}
export function privacyLedgerNamespace(fingerprint: string, asset: NativePrivacyAsset): string {
  hash(fingerprint); privacyLedgerAsset(asset);
  return wowLedgerDigest(new Uint8Array([...encoder.encode(`Smirk/wallet/${asset.toUpperCase()}/mainnet/spend-ledger/v1\0`), ...hexToBytes(fingerprint)]));
}
export function wowLedgerNamespace(fingerprint: string): string { return privacyLedgerNamespace(fingerprint,'wow'); }
export function privacyRecordAsset(value: unknown): NativePrivacyAsset {
  if(!value || typeof value !== 'object') return wowLedgerFail('asset_scope');
  const field=Object.getOwnPropertyDescriptor(value,'asset');
  if(!field)return 'wow';
  if(!Object.hasOwn(field,'value') || field.value!=='xmr')return wowLedgerFail('asset_scope');
  return 'xmr';
}
export const privacyAssetHeader=(asset:NativePrivacyAsset):Readonly<{asset?:'xmr'}> => privacyLedgerAsset(asset)==='xmr'?{asset:'xmr'}:{};
export const WOW_SPEND_ALGORITHM32 = wowLedgerDigest(encoder.encode('Smirk/wallet/WOW/mainnet/type8-ring22/CLSAG-BPplus/signable-v1/ChaCha20/wow-C8-normalize-v1/single-plus-verify-v1\0'));
export const XMR_SPEND_ALGORITHM32 = wowLedgerDigest(encoder.encode('Smirk/wallet/XMR/mainnet/type6-ring16/CLSAG-BPplus/signable-v1/ChaCha20/monero-C-direct-v1/single-plus-verify-v1\0'));
export const privacySpendAlgorithm=(asset:NativePrivacyAsset):string => privacyLedgerAsset(asset)==='wow'?WOW_SPEND_ALGORITHM32:XMR_SPEND_ALGORITHM32;
export const privacySpendKind=(asset:NativePrivacyAsset,role:'Ordinary'|'Controlled'|'Follower'):WowSpendRecord['kind'] => `${role}${privacyLedgerAsset(asset)==='wow'?'Wow':'Xmr'}`;
export interface WowRingMember { readonly globalIndex: string; readonly key32: string; readonly commitment32: string }
export interface WowPlanInput {
  readonly publicKey32: string; readonly transactionPublicKey32: string; readonly outputIndex: number;
  readonly globalIndex: string; readonly amount: string; readonly commitment32: string;
  readonly subaddress: Readonly<{ major: number; minor: number }>;
  readonly keyImage32: string;
  readonly source: Readonly<{ transaction32: string; height: string; blockHash32: string }> | null;
  readonly ring: readonly WowRingMember[];
}
export interface WowSpendPlan {
  readonly schema: 1; readonly asset: NativePrivacyAsset; readonly network: 'mainnet'; readonly algorithm32: string;
  readonly walletPublicSpend32: string; readonly walletPublicView32: string;
  readonly inputs: readonly WowPlanInput[]; readonly recipient: Readonly<{ address: string; amount: string }>;
  readonly change: Readonly<{ address: string; subaddress: Readonly<{ major: number; minor: number }> }>;
  readonly feeRate: string; readonly feeMask: string; readonly maxFee: string; readonly unlockTime: '0'; readonly memo: null;
}
export interface WowRoutingAuthority {
  readonly session32: string; readonly walletGeneration: number; readonly providerGeneration: number; readonly clientGeneration: number;
  readonly backendIdentity32: string; readonly url: string; readonly dialect: 'namespaced' | 'flat';
  readonly fence: string; readonly reservationRevision: number; readonly validUntil: string;
}
export interface WowSpendPreparation {
  readonly algorithm32: string; readonly completeContext32: string; readonly digest32: string; readonly recipeHex: string;
  readonly feeAtoms: string; readonly keyImages: readonly string[]; readonly unsignedDigest32: string;
}
export interface WowBroadcastAttempt {
  readonly id32: string; readonly wireDigest32: string; readonly authority: WowRoutingAuthority;
  readonly state: 'intent' | 'submitted' | 'unknown';
}
export interface WowRetryCheckpoint {
  readonly count: number; readonly previous32: string; readonly id32: string; readonly wireDigest32: string;
  readonly authority: WowRoutingAuthority; readonly state: 'intent' | 'submitted' | 'unknown';
}
export interface WowSignedIntent {
  readonly wireHex: string; readonly txid: string; readonly wireDigest32: string; readonly preparationDigest32: string;
  readonly attempts: readonly WowBroadcastAttempt[];
}
export interface WowSpendObservation {
  readonly kind: 'confirmed-own' | 'conflicting-spend'; readonly transaction32: string; readonly sourceAnchor32: string;
  readonly keyImages: readonly string[];
}
export type WowSpendPhase = 'Reserved' | 'PreparingStarted' | 'Prepared' | 'SigningStarted' | 'Signed' | 'ReleasedBeforePreparation' | 'ReleasedBeforeSigning';
/** Authenticated requirement data only, never an initial funding or recovery grant. */
export interface WowFollowerPurpose {
  readonly schema: 1; readonly bindingDigest32: string; readonly targetDigest32: string;
  readonly recoveryPolicyDigest32: string; readonly baseCapsuleDigest32: string; readonly queryDigest32: string;
}
export function validateWowFollowerPurpose(value: unknown): WowFollowerPurpose {
  const v = object(value, ['schema', 'bindingDigest32', 'targetDigest32', 'recoveryPolicyDigest32', 'baseCapsuleDigest32', 'queryDigest32']);
  if (v.schema !== 1) return wowLedgerFail('follower_purpose');
  return { schema: 1, bindingDigest32: hash(v.bindingDigest32), targetDigest32: hash(v.targetDigest32),
    recoveryPolicyDigest32: hash(v.recoveryPolicyDigest32), baseCapsuleDigest32: hash(v.baseCapsuleDigest32), queryDigest32: hash(v.queryDigest32) };
}
export interface WowSpendRecord {
  readonly id32: string; readonly kind: 'OrdinaryWow' | 'ControlledWow' | 'FollowerWow' | 'OrdinaryXmr' | 'ControlledXmr' | 'FollowerXmr'; readonly purpose?: WowFollowerPurpose; readonly sweep?: true; readonly phase: WowSpendPhase;
  readonly plan: WowSpendPlan; readonly planDigest32: string; readonly authorityHistory: readonly WowRoutingAuthority[];
  readonly preparation: WowSpendPreparation | null; readonly signed: WowSignedIntent | null; readonly observation: WowSpendObservation | null;
  readonly retry?: WowRetryCheckpoint;
}
export interface WalletWowLedgerSnapshot {
  readonly asset?: 'xmr';
  readonly schema: 1 | 2 | 3; readonly namespace: string; readonly genesis: string; readonly revision: number; readonly fence: string;
  readonly operations: readonly WowSpendRecord[];
  /** Immutable, bounded pages. They retain full signed data and permanent exclusions. */
  readonly history?: readonly WalletWowLedgerSnapshot[];
}
export interface WalletWowLedgerEnvelope {
  readonly asset?: 'xmr';
  readonly schema: 1 | 2; readonly namespace: string; readonly genesis: string; readonly revision: number; readonly fence: string;
  readonly ciphertext: Uint8Array;
  readonly history?: readonly WalletWowLedgerEnvelope[];
}
function object(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return wowLedgerFail('record_schema');
  const properties = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(properties).length !== fields.length || fields.some(field => !properties[field] || !Object.hasOwn(properties[field]!, 'value')))
    return wowLedgerFail('record_schema');
  return value as Record<string, unknown>;
}
function array(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) return wowLedgerFail('record_bounds');
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).length !== value.length + 1) return wowLedgerFail('record_schema');
  for (let index = 0; index < value.length; index++) if (!fields[index] || !Object.hasOwn(fields[index]!, 'value')) return wowLedgerFail('record_schema');
  return value;
}
function hash(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value) || !/[1-9a-f]/.test(value)) return wowLedgerFail('hash'); return value;
}
function uint(value: unknown, max = Number.MAX_SAFE_INTEGER, positive = false): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (positive ? 1 : 0) || value > max) return wowLedgerFail('integer'); return value;
}
function atoms(value: unknown, positive = false): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > 0xffff_ffff_ffff_ffffn
    || positive && value === '0') return wowLedgerFail('canonical_u64'); return value;
}
function address(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{1,256}$/.test(value)) return wowLedgerFail('address'); return value;
}
function hex(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2 * max || value.length % 2 || !/^[0-9a-f]+$/.test(value)) return wowLedgerFail('wire_bounds'); return value;
}
function authority(value: unknown, revision: number): WowRoutingAuthority {
  const v = object(value, ['session32', 'walletGeneration', 'providerGeneration', 'clientGeneration', 'backendIdentity32', 'url', 'dialect', 'fence', 'reservationRevision', 'validUntil']);
  if (typeof v.url !== 'string' || v.url.length > 2048 || typeof v.dialect !== 'string' || !['namespaced', 'flat'].includes(v.dialect)) return wowLedgerFail('source');
  let url: URL; try { url = new URL(v.url); } catch { return wowLedgerFail('source'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return wowLedgerFail('source');
  return { session32: hash(v.session32), walletGeneration: uint(v.walletGeneration), providerGeneration: uint(v.providerGeneration),
    clientGeneration: uint(v.clientGeneration), backendIdentity32: hash(v.backendIdentity32), url: v.url,
    dialect: v.dialect as 'namespaced' | 'flat', fence: hash(v.fence), reservationRevision: uint(v.reservationRevision, revision, true), validUntil: atoms(v.validUntil, true) };
}
export function validateWowSpendPlan(value: unknown): WowSpendPlan {
  const v = object(value, ['schema', 'asset', 'network', 'algorithm32', 'walletPublicSpend32', 'walletPublicView32', 'inputs', 'recipient', 'change', 'feeRate', 'feeMask', 'maxFee', 'unlockTime', 'memo']);
  const asset=privacyLedgerAsset(v.asset),ringSize=asset==='wow'?22:16;
  if (v.schema !== 1 || v.network !== 'mainnet' || v.unlockTime !== '0' || v.memo !== null || v.algorithm32 !== privacySpendAlgorithm(asset))
    return wowLedgerFail('plan_scope');
  const subaddress = (value: unknown) => {
    const s = object(value, ['major', 'minor']);
    return { major: uint(s.major, 0xffff_ffff), minor: uint(s.minor, 0xffff_ffff) };
  };
  const inputs = array(v.inputs, WOW_LEDGER_MAX_INPUTS).map(raw => {
    const input = object(raw, ['publicKey32', 'transactionPublicKey32', 'outputIndex', 'globalIndex', 'amount', 'commitment32', 'subaddress', 'keyImage32', 'source', 'ring']);
    const ring = array(input.ring, ringSize).map(rawMember => {
      const member = object(rawMember, ['globalIndex', 'key32', 'commitment32']);
      return { globalIndex: atoms(member.globalIndex), key32: hash(member.key32), commitment32: hash(member.commitment32) };
    });
    if (ring.length !== ringSize || ring.some((member, index) => index > 0 && BigInt(member.globalIndex) <= BigInt(ring[index - 1]!.globalIndex)))
      return wowLedgerFail('ring_order');
    let source: WowPlanInput['source'] = null;
    if (input.source !== null) {
      const s = object(input.source, ['transaction32', 'height', 'blockHash32']);
      source = { transaction32: hash(s.transaction32), height: atoms(s.height), blockHash32: hash(s.blockHash32) };
    }
    const out = { publicKey32: hash(input.publicKey32), transactionPublicKey32: hash(input.transactionPublicKey32), outputIndex: uint(input.outputIndex, 0xffff_ffff),
      globalIndex: atoms(input.globalIndex), amount: atoms(input.amount, true), commitment32: hash(input.commitment32),
      subaddress: subaddress(input.subaddress), keyImage32: hash(input.keyImage32), source, ring };
    const real = ring.find(member => member.globalIndex === out.globalIndex);
    if (!real || real.key32 !== out.publicKey32 || real.commitment32 !== out.commitment32) return wowLedgerFail('ring_real');
    return out;
  });
  if (!inputs.length || new Set(inputs.map(input => input.keyImage32)).size !== inputs.length
    || new Set(inputs.map(input => input.publicKey32)).size !== inputs.length
    || new Set(inputs.map(input => input.globalIndex)).size !== inputs.length
    || new Set(inputs.map(input => `${input.transactionPublicKey32}:${input.outputIndex}`)).size !== inputs.length) return wowLedgerFail('duplicate_input');
  const total = inputs.reduce((sum, input) => sum + BigInt(input.amount), 0n), recipient = object(v.recipient, ['address', 'amount']);
  const amount = atoms(recipient.amount, true), maxFee = atoms(v.maxFee, true), change = object(v.change, ['address', 'subaddress']);
  if (total > 0xffff_ffff_ffff_ffffn || total <= BigInt(amount) || BigInt(amount) + BigInt(maxFee) > 0xffff_ffff_ffff_ffffn) return wowLedgerFail('plan_balance');
  return { schema: 1, asset, network: 'mainnet', algorithm32: privacySpendAlgorithm(asset),
    walletPublicSpend32: hash(v.walletPublicSpend32), walletPublicView32: hash(v.walletPublicView32), inputs,
    recipient: { address: address(recipient.address), amount }, change: { address: address(change.address), subaddress: subaddress(change.subaddress) },
    feeRate: atoms(v.feeRate, true), feeMask: atoms(v.feeMask, true), maxFee, unlockTime: '0', memo: null };
}
export const wowSpendPlanDigest = (plan: WowSpendPlan): string => wowLedgerDigest(concatBytes(
  encoder.encode(`Smirk/wallet/${privacyLedgerAsset(plan.asset).toUpperCase()}/mainnet/spend-plan/v1\0`), encoder.encode(canonicalJson(validateWowSpendPlan(plan)))));
export const wowSpendPreparationDigest = (recipe: Uint8Array, asset:NativePrivacyAsset='wow'): string => wowLedgerDigest(concatBytes(
  encoder.encode(`Smirk/wallet/${privacyLedgerAsset(asset).toUpperCase()}/mainnet/preparation-digest/v1\0`), recipe));
export const wowWalletPublicIdentity = (plan: WowSpendPlan): string => wowLedgerDigest(concatBytes(
  encoder.encode(`Smirk/wallet/${privacyLedgerAsset(plan.asset).toUpperCase()}/mainnet/public-identity/v1\0`), hexToBytes(hash(plan.walletPublicSpend32)), hexToBytes(hash(plan.walletPublicView32))));
export function validateWowLedgerSnapshot(value: unknown, namespace: string): WalletWowLedgerSnapshot {
  hash(namespace);
  const asset=privacyRecordAsset(value);
  const version = value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, 'schema')?.value : undefined;
  const v = object(value, ['schema', ...(asset==='xmr'?['asset']:[]), 'namespace', 'genesis', 'revision', 'fence', 'operations', ...(version === 3 ? ['history'] : [])]);
  if ((v.schema !== 1 && v.schema !== 2 && v.schema !== 3) || v.namespace !== namespace) return wowLedgerFail('namespace');
  const revision = uint(v.revision, Number.MAX_SAFE_INTEGER, true);
  let privateBytes = 0;
  const operations = array(v.operations, WOW_LEDGER_MAX_OPERATIONS).map(raw => {
    const kind = raw && typeof raw === 'object' ? Object.getOwnPropertyDescriptor(raw, 'kind')?.value : undefined;
    const fields = ['id32', 'kind', 'phase', 'plan', 'planDigest32', 'authorityHistory', 'preparation', 'signed', 'observation'];
    const hasSweep = raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'sweep');
    if (hasSweep) fields.push('sweep');
    const hasRetry = raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'retry');
    if (hasRetry) fields.push('retry');
    const row = object(raw, kind === privacySpendKind(asset,'Follower') ? [...fields, 'purpose'] : fields);
    if (hasSweep && (row.sweep !== true || ![privacySpendKind(asset,'Ordinary'), privacySpendKind(asset,'Controlled')].includes(kind as WowSpendRecord['kind']))) return wowLedgerFail('operation_scope');
    const purpose = kind === privacySpendKind(asset,'Follower') ? validateWowFollowerPurpose(row.purpose) : undefined;
    if (![privacySpendKind(asset,'Ordinary'),privacySpendKind(asset,'Controlled'),privacySpendKind(asset,'Follower')].includes(row.kind as WowSpendRecord['kind']) || typeof row.phase !== 'string' || !['Reserved', 'PreparingStarted', 'Prepared', 'SigningStarted', 'Signed', 'ReleasedBeforePreparation', 'ReleasedBeforeSigning'].includes(row.phase))
      return wowLedgerFail('operation_scope');
    const plan = validateWowSpendPlan(row.plan), planDigest32 = hash(row.planDigest32);
    if (plan.asset!==asset || wowSpendPlanDigest(plan) !== planDigest32) return wowLedgerFail('plan_digest');
    if (hasSweep && BigInt(plan.recipient.amount) + BigInt(plan.maxFee) !== plan.inputs.reduce((sum, input) => sum + BigInt(input.amount), 0n)) return wowLedgerFail('plan_balance');
    const history = array(row.authorityHistory, 32).map(entry => authority(entry, revision));
    if (!history.length) return wowLedgerFail('authority_history');
    let preparation: WowSpendPreparation | null = null, signed: WowSignedIntent | null = null, observation: WowSpendObservation | null = null;
    if (row.preparation !== null) {
      const p = object(row.preparation, ['algorithm32', 'completeContext32', 'digest32', 'recipeHex', 'feeAtoms', 'keyImages', 'unsignedDigest32']);
      const recipeHex = hex(p.recipeHex, WOW_LEDGER_MAX_PREPARATION); privateBytes += recipeHex.length;
      if (privateBytes > WOW_LEDGER_MAX_BYTES) return wowLedgerFail('snapshot_bounds');
      const keyImages = array(p.keyImages, WOW_LEDGER_MAX_INPUTS).map(hash);
      if (p.algorithm32 !== plan.algorithm32 || p.digest32 !== wowSpendPreparationDigest(hexToBytes(recipeHex),asset)
        || keyImages.length !== plan.inputs.length || keyImages.some((key, index) => key !== plan.inputs[index]!.keyImage32)
        || BigInt(atoms(p.feeAtoms, true)) > BigInt(plan.maxFee) || hasSweep && p.feeAtoms !== plan.maxFee
        || BigInt(atoms(p.feeAtoms, true)) + BigInt(plan.recipient.amount) > plan.inputs.reduce((sum, input) => sum + BigInt(input.amount), 0n)) return wowLedgerFail('preparation_binding');
      preparation = { algorithm32: hash(p.algorithm32), completeContext32: hash(p.completeContext32), digest32: hash(p.digest32), recipeHex,
        feeAtoms: atoms(p.feeAtoms, true), keyImages, unsignedDigest32: hash(p.unsignedDigest32) };
    }
    if (row.signed !== null) {
      if (!preparation) return wowLedgerFail('preparation_missing');
      const s = object(row.signed, ['wireHex', 'txid', 'wireDigest32', 'preparationDigest32', 'attempts']);
      const wireHex = hex(s.wireHex, WOW_LEDGER_MAX_WIRE); privateBytes += wireHex.length;
      if (privateBytes > WOW_LEDGER_MAX_BYTES || s.wireDigest32 !== wowLedgerDigest(hexToBytes(wireHex)) || s.preparationDigest32 !== preparation.digest32)
        return wowLedgerFail('signed_binding');
      const attempts = array(s.attempts, 8).map(rawAttempt => {
        const a = object(rawAttempt, ['id32', 'wireDigest32', 'authority', 'state']);
        if (a.wireDigest32 !== s.wireDigest32 || typeof a.state !== 'string' || !['intent', 'submitted', 'unknown'].includes(a.state)) return wowLedgerFail('attempt_binding');
        return { id32: hash(a.id32), wireDigest32: hash(a.wireDigest32), authority: authority(a.authority, revision), state: a.state as WowBroadcastAttempt['state'] };
      });
      if (new Set(attempts.map(attempt => attempt.id32)).size !== attempts.length) return wowLedgerFail('duplicate_attempt');
      if (attempts.some(attempt => !history.some(item => canonicalJson(item) === canonicalJson(attempt.authority)))) return wowLedgerFail('attempt_authority');
      signed = { wireHex, txid: hash(s.txid), wireDigest32: hash(s.wireDigest32), preparationDigest32: preparation.digest32, attempts };
    }
    if (row.phase === 'ReleasedBeforeSigning' && row.kind !== privacySpendKind(asset,'Ordinary')) return wowLedgerFail('operation_scope');
    const prepared = ['Prepared', 'SigningStarted', 'Signed'].includes(row.phase);
    if (prepared !== (preparation !== null) || (row.phase === 'Signed') !== (signed !== null)) return wowLedgerFail('phase');
    if (row.observation !== null) {
      if (!signed) return wowLedgerFail('signed_missing');
      const o = object(row.observation, ['kind', 'transaction32', 'sourceAnchor32', 'keyImages']);
      const keyImages = array(o.keyImages, WOW_LEDGER_MAX_INPUTS).map(hash);
      if (typeof o.kind !== 'string' || !['confirmed-own', 'conflicting-spend'].includes(o.kind) || !keyImages.length || new Set(keyImages).size !== keyImages.length
        || keyImages.some(key => !plan.inputs.some(input => input.keyImage32 === key)) || o.kind === 'confirmed-own' && o.transaction32 !== signed.txid)
        return wowLedgerFail('observation_binding');
      observation = { kind: o.kind as WowSpendObservation['kind'], transaction32: hash(o.transaction32), sourceAnchor32: hash(o.sourceAnchor32), keyImages };
    }
    let retry: WowRetryCheckpoint | undefined;
    if (hasRetry) {
      if (v.schema === 1 || row.kind !== privacySpendKind(asset,'Ordinary') || row.phase !== 'Signed' || !signed || !signed.attempts.length) return wowLedgerFail('retry_scope');
      const r = object(row.retry, ['count', 'previous32', 'id32', 'wireDigest32', 'authority', 'state']);
      if (!['intent', 'submitted', 'unknown'].includes(String(r.state)) || r.wireDigest32 !== signed.wireDigest32) return wowLedgerFail('retry_binding');
      const a = authority(r.authority, revision), origin = history[0]!;
      if (a.url !== origin.url || a.dialect !== origin.dialect || a.backendIdentity32 !== origin.backendIdentity32) return wowLedgerFail('original_operation_route');
      retry = { count: uint(r.count, Number.MAX_SAFE_INTEGER, true), previous32: hash(r.previous32), id32: hash(r.id32), wireDigest32: hash(r.wireDigest32), authority: a, state: r.state as WowRetryCheckpoint['state'] };
    }
    return { id32: hash(row.id32), kind: row.kind as WowSpendRecord['kind'], ...(purpose ? { purpose } : {}), ...(hasSweep ? { sweep: true as const } : {}), phase: row.phase as WowSpendPhase, plan, planDigest32,
      authorityHistory: history, preparation, signed, observation, ...(retry ? { retry } : {}) };
  });
  if (new Set(operations.map(row => row.id32)).size !== operations.length) return wowLedgerFail('duplicate_operation');
  const held = operations.filter(row => row.phase !== 'ReleasedBeforePreparation' && row.phase !== 'ReleasedBeforeSigning').flatMap(row => row.plan.inputs.map(input => input.keyImage32));
  if (new Set(held).size !== held.length) return wowLedgerFail('conflicting_holds');
  const history: WalletWowLedgerSnapshot[] | undefined = v.schema === 3 ? [] : undefined;
  if (history) assertLedgerHistoryBudget(array(v.history, 64*1024*1024/256), raw => {
    if (!raw || typeof raw !== 'object' || ![1, 2].includes(Object.getOwnPropertyDescriptor(raw, 'schema')?.value)) return wowLedgerFail('history_schema');
    const page = validateWowLedgerSnapshot(raw, namespace);
    if (privacyRecordAsset(page)!==asset || page.genesis !== v.genesis || page.revision >= revision || !page.operations.length || page.operations.some(row => !wowHistoryEligible(row))) return wowLedgerFail('history_binding');
    history.push(page); return encoder.encode(canonicalJson(page)).length;
  }, wowLedgerFail);
  const all = [...operations, ...(history ?? []).flatMap(page => page.operations)];
  if (new Set(all.map(row => row.id32)).size !== all.length) return wowLedgerFail('duplicate_operation');
  const exclusions = all.filter(row => !wowReleasedUnsigned(row)).flatMap(row => row.plan.inputs.map(input => input.keyImage32));
  if (new Set(exclusions).size !== exclusions.length) return wowLedgerFail('conflicting_holds');
  const result: WalletWowLedgerSnapshot = { ...privacyAssetHeader(asset), schema: v.schema as 1 | 2 | 3, namespace, genesis: hash(v.genesis), revision, fence: hash(v.fence), operations, ...(history ? { history } : {}) };
  if (encoder.encode(canonicalJson({ ...result, ...(history ? { history: [] } : {}) })).length > WOW_LEDGER_MAX_BYTES) return wowLedgerFail('snapshot_bounds');
  return result;
}
/** History eligibility is storage classification, never permission to spend an input. */
export const wowReleasedUnsigned = (row: WowSpendRecord): boolean =>
  row.phase === 'ReleasedBeforePreparation' || row.phase === 'ReleasedBeforeSigning';
export const wowHistoryEligible = (row: WowSpendRecord): boolean => row.kind !== privacySpendKind(row.plan.asset,'Follower') &&
  (wowReleasedUnsigned(row) || row.phase === 'Signed' && row.signed !== null && row.observation?.kind === 'confirmed-own' &&
    row.observation.transaction32 === row.signed.txid && row.signed.attempts.length > 0);
export const allWowLedgerRows = (state: WalletWowLedgerSnapshot): readonly WowSpendRecord[] =>
  [...state.operations, ...(state.history ?? []).flatMap(page => page.operations)];
/** Called only after the owner has persisted positive evidence or an unsigned release. */
export function archiveWowLedgerRows(state: WalletWowLedgerSnapshot, freshlyConfirmed: ReadonlySet<string> = new Set()): WalletWowLedgerSnapshot {
  const selected = (row: WowSpendRecord) => wowHistoryEligible(row) && (wowReleasedUnsigned(row) || freshlyConfirmed.has(row.id32));
  const rows = state.operations.filter(selected);
  if (!rows.length) return state;
  const page: WalletWowLedgerSnapshot = { ...privacyAssetHeader(privacyRecordAsset(state)), schema: 2, namespace: state.namespace, genesis: state.genesis,
    revision: state.revision, fence: state.fence, operations: rows };
  return validateWowLedgerSnapshot({ ...state, schema: 3, revision: state.revision + 1,
    operations: state.operations.filter(row => !selected(row)), history: [...(state.history ?? []), page] }, state.namespace);
}
export function validateWowLedgerEnvelope(value: unknown, namespace: string): WalletWowLedgerEnvelope {
  const asset=privacyRecordAsset(value);
  const version = value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, 'schema')?.value : undefined;
  const v = object(value, ['schema', ...(asset==='xmr'?['asset']:[]), 'namespace', 'genesis', 'revision', 'fence', 'ciphertext', ...(version === 2 ? ['history'] : [])]);
  if ((v.schema !== 1 && v.schema !== 2) || v.namespace !== namespace || !(v.ciphertext instanceof Uint8Array) || v.ciphertext.length < 29
    || v.ciphertext.length > WOW_LEDGER_MAX_BYTES + 28) return wowLedgerFail('envelope');
  if (v.schema === 2) assertLedgerHistoryBudget(array(v.history, Number.MAX_SAFE_INTEGER), page => { const bytes = page && typeof page === 'object' ? Object.getOwnPropertyDescriptor(page, 'ciphertext')?.value : null; return bytes instanceof Uint8Array ? bytes.byteLength : NaN; }, wowLedgerFail);
  const history = v.schema === 2 ? array(v.history, Number.MAX_SAFE_INTEGER).map(raw => {
    if (!raw || typeof raw !== 'object' || Object.getOwnPropertyDescriptor(raw, 'schema')?.value !== 1) return wowLedgerFail('history_schema');
    const page = validateWowLedgerEnvelope(raw, namespace);
    if (privacyRecordAsset(page)!==asset || page.genesis !== v.genesis || page.revision >= Number(v.revision)) return wowLedgerFail('history_binding');
    return page;
  }) : undefined;
  return { ...privacyAssetHeader(asset), schema: v.schema as 1 | 2, namespace: hash(v.namespace), genesis: hash(v.genesis), revision: uint(v.revision, Number.MAX_SAFE_INTEGER, true),
    fence: hash(v.fence), ciphertext: new Uint8Array(v.ciphertext), ...(history ? { history } : {}) };
}
export function wowLedgerAad(value: Omit<WalletWowLedgerEnvelope, 'ciphertext'>): Uint8Array {
  const asset=privacyRecordAsset(value);
  const header = { ...privacyAssetHeader(asset), schema: value.schema, namespace: value.namespace, genesis: value.genesis, revision: value.revision, fence: value.fence,
    ...(value.schema === 2 ? { history: (value.history ?? []).map(page => wowLedgerDigest(concatBytes(wowLedgerAad(page), page.ciphertext))) } : {}) };
  return encoder.encode(`Smirk/wallet/${asset.toUpperCase()}/mainnet/spend-ledger-envelope/v1\0` + canonicalJson(header));
}

/** Public native context is derived from the authenticated ledger, never caller JSON. */
export function wowSpendContext(snapshot: WalletWowLedgerSnapshot, row: WowSpendRecord): string {
  const checked = validateWowLedgerSnapshot(snapshot, snapshot.namespace);
  const actual = allWowLedgerRows(checked).find(value => value.id32 === row.id32);
  if (!actual || canonicalJson(actual) !== canonicalJson(row)) return wowLedgerFail('operation_binding');
  return canonicalJson({ schema: 1, algorithm32: privacySpendAlgorithm(actual.plan.asset), namespace32: checked.namespace,
    genesis32: checked.genesis, operation32: actual.id32, planDigest32: actual.planDigest32,
    walletPublicIdentity32: wowWalletPublicIdentity(actual.plan), plan: actual.plan });
}
export interface WowNativeSummary {
  readonly schema: 1; readonly algorithm32: string; readonly namespace32: string; readonly genesis32: string;
  readonly operation32: string; readonly planDigest32: string; readonly walletPublicIdentity32: string;
  readonly completeContext32: string; readonly preparationDigest32: string; readonly unsignedDigest32: string;
  readonly fee: string; readonly keyImages32: readonly string[]; readonly txid32?: string; readonly wireDigest32?: string;
}
/** Closed summary, including every context/recipe/wire binding, with no recipe decoder. */
export function validateWowNativeSummary(raw: unknown, snapshot: WalletWowLedgerSnapshot, row: WowSpendRecord,
  recipe: Uint8Array, wire?: Uint8Array): WowNativeSummary {
  if (typeof raw !== 'string' || raw.length > 16384) return wowLedgerFail('native_summary_bounds');
  let input: unknown; try { input = JSON.parse(raw); } catch { return wowLedgerFail('native_summary_schema'); }
  const fields = ['schema', 'algorithm32', 'namespace32', 'genesis32', 'operation32', 'planDigest32', 'walletPublicIdentity32',
    'completeContext32', 'preparationDigest32', 'unsignedDigest32', 'fee', 'keyImages32'];
  if (wire) fields.push('txid32', 'wireDigest32');
  const v = object(input, fields); wowSpendContext(snapshot, row);
  if (!(recipe instanceof Uint8Array) || !recipe.length || recipe.length > WOW_LEDGER_MAX_PREPARATION
    || v.schema !== 1 || v.algorithm32 !== privacySpendAlgorithm(row.plan.asset) || v.namespace32 !== snapshot.namespace || v.genesis32 !== snapshot.genesis
    || v.operation32 !== row.id32 || v.planDigest32 !== row.planDigest32 || v.walletPublicIdentity32 !== wowWalletPublicIdentity(row.plan)
    || v.preparationDigest32 !== wowSpendPreparationDigest(recipe,row.plan.asset)) return wowLedgerFail('native_summary_binding');
  const images = array(v.keyImages32, WOW_LEDGER_MAX_INPUTS).map(hash), fee = atoms(v.fee, true);
  if (images.length !== row.plan.inputs.length || images.some((value, index) => value !== row.plan.inputs[index]!.keyImage32)
    || BigInt(fee) > BigInt(row.plan.maxFee) || row.sweep === true && fee !== row.plan.maxFee || BigInt(fee) + BigInt(row.plan.recipient.amount) > row.plan.inputs.reduce((sum, value) => sum + BigInt(value.amount), 0n))
    return wowLedgerFail('native_summary_binding');
  const result: WowNativeSummary = { schema: 1, algorithm32: hash(v.algorithm32), namespace32: hash(v.namespace32), genesis32: hash(v.genesis32),
    operation32: hash(v.operation32), planDigest32: hash(v.planDigest32), walletPublicIdentity32: hash(v.walletPublicIdentity32),
    completeContext32: hash(v.completeContext32), preparationDigest32: hash(v.preparationDigest32), unsignedDigest32: hash(v.unsignedDigest32), fee, keyImages32: images };
  if (row.preparation && (row.preparation.completeContext32 !== result.completeContext32 || row.preparation.digest32 !== result.preparationDigest32
    || row.preparation.unsignedDigest32 !== result.unsignedDigest32 || row.preparation.feeAtoms !== fee)) return wowLedgerFail('native_preparation_changed');
  if (wire) {
    if (!wire.length || wire.length > WOW_LEDGER_MAX_WIRE || v.wireDigest32 !== wowLedgerDigest(wire)) return wowLedgerFail('native_wire_binding');
    return Object.freeze({ ...result, keyImages32: Object.freeze(images), txid32: hash(v.txid32), wireDigest32: hash(v.wireDigest32) });
  }
  return Object.freeze({ ...result, keyImages32: Object.freeze(images) });
}
/** The only C1 transitions. Started without a full recipe cannot re-enter preparation. */
export function transitionWowSpendRecord(row: WowSpendRecord, phase: WowSpendPhase,
  preparation: WowSpendPreparation | null = row.preparation, signed: WowSignedIntent | null = row.signed): WowSpendRecord {
  const allowed: Record<WowSpendPhase, readonly WowSpendPhase[]> = {
    Reserved: ['PreparingStarted', 'ReleasedBeforePreparation'], PreparingStarted: ['Prepared', 'ReleasedBeforeSigning'],
    Prepared: ['SigningStarted', 'ReleasedBeforeSigning'], SigningStarted: ['Signed', 'ReleasedBeforeSigning'],
    Signed: [], ReleasedBeforePreparation: [], ReleasedBeforeSigning: [],
  };
  if (!allowed[row.phase].includes(phase)) return wowLedgerFail('operation_transition');
  if (phase === 'ReleasedBeforeSigning') {
    // No signed bytes were ever saved, so nothing can be submitted. The unsigned
    // recipe is discarded with the hold; a released row can never be signed.
    if (row.kind !== privacySpendKind(row.plan.asset,'Ordinary') || row.signed !== null || signed !== null) return wowLedgerFail('operation_transition');
    return { ...row, phase, preparation: null, signed: null };
  }
  if (phase === 'Prepared' ? !preparation || row.preparation !== null : preparation !== row.preparation) return wowLedgerFail('preparation_transition');
  if (phase === 'Signed' ? !signed || row.signed !== null : signed !== row.signed) return wowLedgerFail('signed_transition');
  return { ...row, phase, preparation, signed };
}


/** Exact Signed bytes and immutable attempt prefixes survive every later ledger revision. */
export function assertWowBroadcastTransition(before: WowSpendRecord, after: WowSpendRecord): void {
  // Every phase preserves purpose and sweep intent; the native recipe context does not commit these fields.
  if (before.sweep !== after.sweep) return wowLedgerFail('operation_scope');
  if (before.kind !== after.kind || canonicalJson(before.purpose ?? null) !== canonicalJson(after.purpose ?? null)) return wowLedgerFail('follower_purpose_changed');
  const previous = before.signed, next = after.signed;
  if (!previous) { if (next?.attempts.length) wowLedgerFail('attempt_transition'); return; }
  if (!next || canonicalJson({ ...previous, attempts: [] }) !== canonicalJson({ ...next, attempts: [] })) return wowLedgerFail('signed_transition');
  if (canonicalJson(after.authorityHistory.slice(0, before.authorityHistory.length)) !== canonicalJson(before.authorityHistory)) return wowLedgerFail('attempt_authority');
  const old = previous.attempts, rows = next.attempts;
  if (rows.length < old.length || rows.length > old.length + 1 || rows.length > old.length && old.length !== 0) return wowLedgerFail('attempt_transition');
  for (let index = 0; index < old.length; index++) {
    const a = old[index]!, b = rows[index]!;
    if (canonicalJson({ ...a, state: 'intent' }) !== canonicalJson({ ...b, state: 'intent' })
      || a.state !== b.state && (a.state !== 'intent' || !['submitted', 'unknown'].includes(b.state))) return wowLedgerFail('attempt_transition');
  }
  if (rows.length > old.length && rows.at(-1)!.state !== 'intent') return wowLedgerFail('attempt_transition');
  const prior = before.retry, retry = after.retry;
  if (prior && !retry) return wowLedgerFail('retry_transition');
  if (retry && !prior) {
    if (before.kind !== privacySpendKind(before.plan.asset,'Ordinary') || before.phase !== 'Signed' || !old.length || retry.count !== 1 || retry.state !== 'intent' || retry.previous32 !== wowRetryAnchor(before)) return wowLedgerFail('retry_transition');
  } else if (prior && retry) {
    if (retry.count === prior.count) {
      if (canonicalJson({ ...prior, state: 'intent' }) !== canonicalJson({ ...retry, state: 'intent' }) || (prior.state !== retry.state && (prior.state !== 'intent' || !['submitted', 'unknown'].includes(retry.state)))) return wowLedgerFail('retry_transition');
    } else if (retry.count !== prior.count + 1 || prior.state === 'submitted' || retry.state !== 'intent' || retry.id32 === prior.id32 || retry.previous32 !== wowRetryDigest(prior,before.plan.asset)) return wowLedgerFail('retry_transition');
  }
}
/** Compact authenticated chain: it commits prior checkpoints without claiming their reconstruction. */
export function wowRetryDigest(value: WowRetryCheckpoint,asset:NativePrivacyAsset='wow'): string {
  return wowLedgerDigest(encoder.encode(`Smirk/wallet/${privacyLedgerAsset(asset).toUpperCase()}/mainnet/retry-checkpoint/v1\0` + canonicalJson(value)));
}
export function wowRetryAnchor(row: WowSpendRecord): string {
  if (!row.signed) return wowLedgerFail('signed_missing');
  return wowLedgerDigest(encoder.encode(`Smirk/wallet/${privacyLedgerAsset(row.plan.asset).toUpperCase()}/mainnet/retry-anchor/v1\0` + canonicalJson({ id32: row.id32, signed: row.signed, authorityHistory: row.authorityHistory })));
}
export function appendWowBroadcastIntent(row: WowSpendRecord, attempt: WowBroadcastAttempt): WowSpendRecord {
  if (row.phase !== 'Signed' || !row.signed || row.signed.attempts.length || attempt.state !== 'intent'
    || attempt.wireDigest32 !== row.signed.wireDigest32
    || canonicalJson(row.authorityHistory.at(-1)) !== canonicalJson(attempt.authority)) return wowLedgerFail('attempt_binding');
  hash(attempt.id32);
  const next = { ...row, signed: { ...row.signed, attempts: [attempt] } };
  assertWowBroadcastTransition(row, next); return next;
}
export function settleWowBroadcastIntent(row: WowSpendRecord, id32: string, state: 'submitted' | 'unknown'): WowSpendRecord {
  if (row.phase !== 'Signed' || !row.signed || !['submitted', 'unknown'].includes(state)) return wowLedgerFail('attempt_binding');
  const attempt = row.signed.attempts.at(-1);
  if (!attempt || attempt.id32 !== id32) return wowLedgerFail('attempt_binding');
  const next = { ...row, signed: { ...row.signed, attempts: [...row.signed.attempts.slice(0, -1), { ...attempt, state }] } };
  assertWowBroadcastTransition(row, next); return next;
}
