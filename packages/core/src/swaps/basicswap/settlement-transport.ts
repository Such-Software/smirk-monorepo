import { BASICSWAP_MAX_RELAYS } from './relay-presets';
import {nativePairFromAssets,LEGACY_NATIVE_CHAIN_PAIR,type NativeChainPair} from './chain-pair';
import { wowEvidenceResponseDiagnostic, type WowEvidenceDiagnostic } from './settlement-wow-diagnostic';
/** Fixed I/O only. The private host owns custody, consent, native phases and proof checks. */
import { refreshSettlementTransportNative } from './protocol-bridge-host';
import type { SmirkApi } from '../../api/index';
import { SETTLEMENT_WATCH_REGISTRATION_TIMEOUT_MS, type ApiResponse, type BoundedReadOptions } from '../../api/client';

export interface SettlementTransportScope {
  readonly pair?: NativeChainPair;
  readonly client: SmirkApi;
  readonly signal: AbortSignal;
  assertCurrent(): void;
  trackTerminal(terminal: Promise<void>): void;
}
interface TrackedRead extends BoundedReadOptions { readonly trackTerminal: (terminal: Promise<void>) => void; wasTracked(): boolean; finish():void }
export interface LtcEvidenceRequest {
  lock_txid: string; lock_script_pubkey: string; refund_txid: string;
  refund_script_pubkey: string; claim_txid: string;
  refund_spend_txid?: string; swipe_txid?: string;
  prior_tip_height?: string; prior_tip_hash?: string;
}
export interface LtcHeaderSample { height: string; hex: string }
interface LtcInclusion { height: string; header: string; block_hash: string; position: string; merkle: string[] }
export interface LtcTransactionEvidence { transaction: string; raw: string; inclusion: LtcInclusion | null; birth_previous_headers: LtcHeaderSample[] }
interface LtcUnspent { script_pubkey: string; rows: Array<{ transaction: string; index: string; value: string; height: string }> }
export interface LtcChainEvidence {
  asset?: 'btc';
  schema_version: 1; source_id: string;
  tip: { height: string; hash: string; headers: LtcHeaderSample[] };
  prior_anchor: { height: string; hash: string; hex: string } | null;
  lock: LtcTransactionEvidence | null; refund: LtcTransactionEvidence | null; claim: LtcTransactionEvidence | null;
  refund_spend?: LtcTransactionEvidence | null; swipe?: LtcTransactionEvidence | null;
  unspent: { lock: LtcUnspent; refund: LtcUnspent };
}
export interface WowEvidenceRequest { transaction: string; prior_tip_height?: number; ring_indices?: number[] }
export interface WowChainEvidence {
  asset?: 'xmr';
  schema_version: 1; transaction: string; transaction_blob: string; inclusion_height: number;
  output_indices: number[]; tip_height: number; tip_hash: string;
  blocks: Array<{ height: number; hash: string; blob: string }>;
  outputs: Array<{ global_index: number; key: string; commitment: string; transaction: string; height: number; unlocked_report: boolean }>;
  ring: WowChainEvidence['outputs'];
}
export interface WowSwapWatchAcknowledgement {
  asset?: 'xmr';
  preparation_digest: string; address: string; restore_origin: number; start_height: number;
  scanned_height: number; tip_height: number; tip_hash: string; registration_id?: string;
}
export interface SettlementWowWatchRequest {
  preparation_digest: string; address: string; joint_view_key: Uint8Array;
  restore_origin: number; restore_pow_nonce?: number;
}
export interface WowDepositCandidates { readonly schema:1; readonly preparationDigest32:string; readonly candidates:readonly string[]; readonly verified:false }
interface WowApi {
  getUnspentOuts(asset:'wow'|'xmr',address:string,viewKey:string,read:TrackedRead):Promise<ApiResponse<{outputs:Array<{tx_hash?:string}>}>>;
  getPrivacyEvidence?(asset:'wow'|'xmr',request:WowEvidenceRequest,read:TrackedRead):Promise<ApiResponse<WowChainEvidence>>;
  registerPrivacySwapWatch?(asset:'wow'|'xmr',request: Omit<SettlementWowWatchRequest, 'joint_view_key'> & {joint_view_key:string},read:TrackedRead):Promise<ApiResponse<WowSwapWatchAcknowledgement>>;
  registerWowSwapWatch(request: Omit<SettlementWowWatchRequest, 'joint_view_key'> & { joint_view_key: string }, read: TrackedRead): Promise<ApiResponse<WowSwapWatchAcknowledgement>>;
  getWowEvidence(request: WowEvidenceRequest, read: TrackedRead): Promise<ApiResponse<WowChainEvidence>>;
}
export type SettlementDispatchKind = 'msg4' | 'msg5' | 'refund' | 'refund-spend' | 'wow-sweep';
export interface SettlementDispatchResult { schema: 1; kind: SettlementDispatchKind; localId: string; outcome: 'submitted' | 'unknown' }
const MAX_SOURCE = 8 * 1024 * 1024;
const MAX_EVENT = 72 * 1024;
const wallClock = Date.now.bind(Date);
function frameLive(expiration: bigint): boolean { const now=wallClock(); return Number.isSafeInteger(now)&&now>=0&&BigInt(Math.floor(now/1000))<expiration; }
const failure = <T>(): ApiResponse<T> => ({ error: 'Settlement transport unavailable', code: 'SETTLEMENT_UNKNOWN' });
const hex = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max * 2 && v.length % 2 === 0 && /^[0-9a-f]+$/.test(v);
const hash = (v: unknown): v is string => typeof v === 'string' && v.length === 64 && hex(v, 32);
const decimal = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) && BigInt(v) <= 18446744073709551615n;
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
function object(v: unknown, keys: readonly string[]): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => keys.includes(k)) && keys.every(k => Object.hasOwn(v, k));
}
function selectedPair(scope:SettlementTransportScope):Readonly<NativeChainPair>{const pair=scope.pair??LEGACY_NATIVE_CHAIN_PAIR;const fixed=nativePairFromAssets(pair.utxoAsset,pair.privacyAsset);if(pair.id!==fixed.id)throw new Error('Settlement pair unavailable');return fixed;}
function check(scope: SettlementTransportScope): void {
  scope.assertCurrent();
  if (scope.signal.aborted || scope.client.getWalletApiStyle() !== 'namespaced') throw new Error('Settlement scope unavailable');
}
function limits(scope: SettlementTransportScope, maxResponseBytes: number, timeoutMs = 10_000): TrackedRead {
  let tracked = false, release!: () => void, refuse!: (error:Error) => void;
  // A missing terminal callback is a finite unknown retirement, never a successful close.
  const terminal=new Promise<void>((resolve,reject) => { release = resolve; refuse=reject; });
  void terminal.catch(()=>{});scope.trackTerminal(terminal);
  return { signal: scope.signal, timeoutMs, maxResponseBytes,
    assertCurrent: () => check(scope), wasTracked: () => tracked, finish:()=>{if(!tracked)refuse(new Error('Settlement I/O retirement unavailable'));},
    trackTerminal: terminal => { tracked = true; scope.trackTerminal(terminal); void terminal.then(release, release); } };
}
function toHex(bytes: Uint8Array): string { return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join(''); }
async function post<T>(scope: SettlementTransportScope, path: string, body: object, cap: number): Promise<ApiResponse<T>> {
  let read:TrackedRead|undefined;try {
    check(scope);
    await refreshSettlementTransportNative(scope);check(scope);
    read = limits(scope, cap);
    const response = await scope.client.request<T>(path, { method: 'POST', redirect: 'error', cache: 'no-store',
      body: JSON.stringify(body), boundedRead: read });
    check(scope);
    return response.error || !read.wasTracked() ? failure() : response;
  } catch { return failure(); } finally {read?.finish();}
}
function samples(v: unknown, count: number): v is LtcHeaderSample[] {
  return Array.isArray(v) && v.length === count && v.every(r => object(r, ['height', 'hex']) && decimal(r.height) && typeof r.hex === 'string' && r.hex.length === 160 && hex(r.hex, 80));
}
function tx(v: unknown, expected: string, birth: boolean): boolean {
  if (v === null) return true;
  if (!object(v, ['transaction', 'raw', 'inclusion', 'birth_previous_headers']) || v.transaction !== expected || !hex(v.raw, 100_000)) return false;
  if (v.inclusion === null) return samples(v.birth_previous_headers, 0);
  const i = v.inclusion;
  return object(i, ['height', 'header', 'block_hash', 'position', 'merkle']) && decimal(i.height) &&
    typeof i.header === 'string' && i.header.length === 160 && hex(i.header, 80) && hash(i.block_hash) && decimal(i.position) &&
    Array.isArray(i.merkle) && i.merkle.length <= 32 && i.merkle.every(hash) && samples(v.birth_previous_headers, birth ? 11 : 0);
}
function unspent(v: unknown, script: string): boolean {
  return object(v, ['script_pubkey', 'rows']) && v.script_pubkey === script && Array.isArray(v.rows) && v.rows.length <= 256 &&
    v.rows.every(row => object(row, ['transaction', 'index', 'value', 'height']) && hash(row.transaction) && decimal(row.index) && decimal(row.value) && decimal(row.height));
}
function ltcResponse(v: unknown, request: LtcEvidenceRequest): v is LtcChainEvidence {
  const recovery = request.refund_spend_txid !== undefined;
  if (!object(v, ['schema_version', 'source_id', 'tip', 'prior_anchor', 'lock', 'refund', 'claim', 'unspent',
    ...(recovery ? ['refund_spend', 'swipe'] : [])]) || v.schema_version !== 1 || !hash(v.source_id)) return false;
  const tip = v.tip, anchor = v.prior_anchor;
  return object(tip, ['height', 'hash', 'headers']) && decimal(tip.height) && hash(tip.hash) && samples(tip.headers, 11) &&
    (request.prior_tip_height === undefined ? anchor === null : object(anchor, ['height', 'hash', 'hex']) && anchor.height === request.prior_tip_height && anchor.hash === request.prior_tip_hash && typeof anchor.hex === 'string' && anchor.hex.length === 160 && hex(anchor.hex, 80)) &&
    tx(v.lock, request.lock_txid, true) && tx(v.refund, request.refund_txid, true) && tx(v.claim, request.claim_txid, false) &&
    (!recovery || tx(v.refund_spend, request.refund_spend_txid!, false) && tx(v.swipe, request.swipe_txid!, false)) &&
    object(v.unspent, ['lock', 'refund']) && unspent(v.unspent.lock, request.lock_script_pubkey) && unspent(v.unspent.refund, request.refund_script_pubkey);
}
export async function readSettlementLtcEvidence(scope: SettlementTransportScope, request: LtcEvidenceRequest): Promise<ApiResponse<LtcChainEvidence>> {
  const r = { lock_txid: request.lock_txid, lock_script_pubkey: request.lock_script_pubkey, refund_txid: request.refund_txid,
    refund_script_pubkey: request.refund_script_pubkey, claim_txid: request.claim_txid,
    ...(request.refund_spend_txid === undefined ? {} : { refund_spend_txid: request.refund_spend_txid }),
    ...(request.swipe_txid === undefined ? {} : { swipe_txid: request.swipe_txid }),
    ...(request.prior_tip_height === undefined ? {} : { prior_tip_height: request.prior_tip_height }),
    ...(request.prior_tip_hash === undefined ? {} : { prior_tip_hash: request.prior_tip_hash }) };
  const roles = [r.lock_txid, r.refund_txid, r.claim_txid,
    ...(r.refund_spend_txid === undefined ? [] : [r.refund_spend_txid]), ...(r.swipe_txid === undefined ? [] : [r.swipe_txid])];
  if ((r.refund_spend_txid === undefined) !== (r.swipe_txid === undefined) || !roles.every(hash) || new Set(roles).size !== roles.length ||
      ![r.lock_script_pubkey, r.refund_script_pubkey].every(s => typeof s === 'string' && s.length === 68 && s.startsWith('0020') && hex(s, 34)) ||
      r.lock_script_pubkey === r.refund_script_pubkey || (r.prior_tip_height === undefined) !== (r.prior_tip_hash === undefined) ||
      (r.prior_tip_height !== undefined && !decimal(r.prior_tip_height)) || (r.prior_tip_hash !== undefined && !hash(r.prior_tip_hash))) return failure();
  const asset=selectedPair(scope).utxoAsset;
  const response = await post<unknown>(scope, asset==='ltc'?'/wallet/utxo/ltc_evidence':'/wallet/utxo/btc_evidence', r, MAX_SOURCE);
  if(asset==='btc'){const data=response.data as Record<string,unknown>|undefined;if(!data||data.asset!=='btc')return failure();const {asset:_asset,...legacy}=data;try{check(scope);return ltcResponse(legacy,r)?{data:legacy}:failure();}catch{return failure();}}
  try { check(scope); return ltcResponse(response.data, r) ? { data: response.data } : failure(); } catch { return failure(); }
}
export async function registerSettlementWowWatch(scope: SettlementTransportScope, request: SettlementWowWatchRequest): Promise<ApiResponse<WowSwapWatchAcknowledgement>> {
  let read:TrackedRead|undefined;try {
    check(scope);
    const asset=selectedPair(scope).privacyAsset;
    if (!(request.joint_view_key instanceof Uint8Array) || request.joint_view_key.length !== 32) return failure();
    const r = { preparation_digest: request.preparation_digest, address: request.address,
      joint_view_key: toHex(request.joint_view_key), restore_origin: request.restore_origin,
      ...(request.restore_pow_nonce === undefined ? {} : { restore_pow_nonce: request.restore_pow_nonce }) };
    const api = scope.client as unknown as WowApi;
    if (asset==='wow'?typeof api.registerWowSwapWatch !== 'function':typeof api.registerPrivacySwapWatch!=='function') return failure();
    await refreshSettlementTransportNative(scope);check(scope);
    read = limits(scope, 4096, SETTLEMENT_WATCH_REGISTRATION_TIMEOUT_MS);
    const response = asset==='wow'?await api.registerWowSwapWatch(r, read):await api.registerPrivacySwapWatch!('xmr',r,read);
    check(scope);
    const a = response.data;
    if (!read.wasTracked() || response.error || !a || (asset==='xmr'&&a.asset!=='xmr') || (asset==='wow'&&a.asset!==undefined) || a.preparation_digest !== r.preparation_digest || a.address !== r.address || a.restore_origin !== r.restore_origin ||
        !integer(a.start_height) || !integer(a.scanned_height) || !integer(a.tip_height) || a.start_height > r.restore_origin ||
        a.scanned_height < r.restore_origin || a.scanned_height > a.tip_height || !hash(a.tip_hash)) return failure();
    if (asset === 'xmr') {
      const {asset: _asset, ...nativeAcknowledgement} = a;
      return {...response, data: nativeAcknowledgement};
    }
    return response;
  } catch { return failure(); }
  finally { read?.finish();if (request.joint_view_key instanceof Uint8Array) request.joint_view_key.fill(0); }
}
/** Backend transaction IDs are hints only. No output or balance is admitted here. */
export async function discoverSettlementWowDeposits(scope:SettlementTransportScope,request:SettlementWowWatchRequest):Promise<ApiResponse<WowDepositCandidates>> {
  let read:TrackedRead|undefined;
  try {
    check(scope);
    const asset=selectedPair(scope).privacyAsset;
    if(!hash(request.preparation_digest)||!integer(request.restore_origin)
      ||typeof request.address!=='string'||request.address.length<90||request.address.length>128
      ||!(request.joint_view_key instanceof Uint8Array)||request.joint_view_key.length!==32)return failure();
    await refreshSettlementTransportNative(scope);check(scope);
    const api=scope.client as unknown as WowApi;
    if(typeof api.getUnspentOuts!=='function')return failure();
    read=limits(scope,64*1024);
    const response=await api.getUnspentOuts(asset,request.address,toHex(request.joint_view_key),read);
    check(scope);
    if(!read.wasTracked()||response.error||!response.data||!Array.isArray(response.data.outputs)||response.data.outputs.length>64)return failure();
    const ids=new Set<string>();
    for(const output of response.data.outputs){
      if(!output||typeof output!=='object'||!hash(output.tx_hash))return failure();
      ids.add(output.tx_hash);if(ids.size>16)return failure();
    }
    check(scope);
    return {data:Object.freeze({schema:1,preparationDigest32:request.preparation_digest,candidates:Object.freeze([...ids].sort()),verified:false})};
  }catch{return failure();}
  finally{read?.finish();if(request.joint_view_key instanceof Uint8Array)request.joint_view_key.fill(0);}
}
const wowFailures = new WeakMap<object, WowEvidenceDiagnostic>();
function wowFailure(cause: WowEvidenceDiagnostic): ApiResponse<WowChainEvidence> {
  const result: ApiResponse<WowChainEvidence> = { error: 'WOW evidence unavailable', code: 'WOW_EVIDENCE_REFUSED' };
  wowFailures.set(result, cause); return result;
}
export function settlementWowEvidenceFailure(response: unknown): WowEvidenceDiagnostic | undefined {
  return response && typeof response === 'object' ? wowFailures.get(response) : undefined;
}
export async function readSettlementWowEvidence(scope: SettlementTransportScope, request: WowEvidenceRequest): Promise<ApiResponse<WowChainEvidence>> {
  let read:TrackedRead|undefined;try {
    check(scope); const api = scope.client as unknown as WowApi;
    const asset=selectedPair(scope).privacyAsset;
    if (asset==='wow'?typeof api.getWowEvidence !== 'function':typeof api.getPrivacyEvidence!=='function') return wowFailure('wow-evidence-api-unavailable');
    const r = { transaction: request.transaction, ...(request.prior_tip_height === undefined ? {} : { prior_tip_height: request.prior_tip_height }),
      ...(request.ring_indices === undefined ? {} : { ring_indices: request.ring_indices.slice() }) };
    await refreshSettlementTransportNative(scope);check(scope);
    read = limits(scope, MAX_SOURCE);
    const result = asset==='wow'?await api.getWowEvidence(r, read):await api.getPrivacyEvidence!('xmr',r,read);
    if (result.error) return wowFailure(wowEvidenceResponseDiagnostic(result));
    if (asset === 'xmr' ? result.data?.asset !== 'xmr' : result.data?.asset !== undefined) return wowFailure('wow-evidence-schema');
    check(scope);
    if (!read.wasTracked()) return wowFailure('wow-evidence-untracked-io');
    if (result.data?.transaction !== r.transaction) return wowFailure('wow-evidence-schema');
    if (asset === 'xmr') {
      const {asset: _asset, ...nativeEvidence} = result.data;
      return {...result, data: nativeEvidence};
    }
    return result;
  } catch { return wowFailure(scope.signal.aborted ? 'wow-evidence-aborted' : 'wow-evidence-scope-or-transport'); } finally {read?.finish();}
}
const realIndexCollision = 'SETTLEMENT_RING_CONTAINS_REAL_INDEX';
/** Existing weighted LWS sampling, only before native durable sweep preparation. */
export async function sampleSettlementWowRingIndices(scope: SettlementTransportScope, realGlobalIndex: number): Promise<ApiResponse<{ ring_indices: number[] }>> {
  if (!integer(realGlobalIndex)) return failure();
  const asset=selectedPair(scope).privacyAsset,count=asset==='wow'?21:15;
  const response = await post<{ asset: string; amount_outs: Array<{ amount: string; outputs: Array<{ global_index: number }> }> }>(
    scope, '/wallet/lws/random_outs', { asset, count, amounts: ['0'] }, 64 * 1024);
  try {
    check(scope);
    const data = response.data;
    if (!data || data.asset !== asset || !Array.isArray(data.amount_outs) || data.amount_outs.length !== 1) return failure();
    const group = data.amount_outs[0];
    if (!group || group.amount !== '0' || !Array.isArray(group.outputs) || group.outputs.length !== count ||
        !group.outputs.every(row => row !== null && typeof row === 'object' && integer(row.global_index))) return failure();
    const indices = group.outputs.map(row => row.global_index);
    if (new Set(indices).size !== indices.length) return failure();
    if (indices.includes(realGlobalIndex)) {
      return { error: 'The weighted decoy draw contains the real output.', code: realIndexCollision };
    }
    indices.push(realGlobalIndex); indices.sort((a, b) => a - b);
    return { data: { ring_indices: indices } };
  } catch { return failure(); }
}
/** Complete weighted draws only. Eligibility screening is read-only and precedes native durable preparation. */
export async function readSettlementWowSweepEvidence(scope: SettlementTransportScope,
  request: Omit<WowEvidenceRequest, 'ring_indices'>, realGlobalIndex: number): Promise<ApiResponse<WowChainEvidence>> {
  try {
    check(scope);
    if (!hash(request.transaction) || !integer(realGlobalIndex) ||
      request.prior_tip_height !== undefined && (!integer(request.prior_tip_height) || request.prior_tip_height === 0)) return wowFailure('wow-evidence-proof-binding');
    let rejected: WowEvidenceDiagnostic = 'wow-evidence-proof-ring-locked';
    for (let attempt = 0; attempt < 3; attempt++) {
      const sampled = await sampleSettlementWowRingIndices(scope, realGlobalIndex); check(scope);
      if (sampled.code === realIndexCollision) {
        rejected = 'wow-evidence-ring-real-index';
        continue;
      }
      if (sampled.error || !sampled.data) return wowFailure('wow-evidence-schema');
      const indices = sampled.data.ring_indices;
      const result = await readSettlementWowEvidence(scope, {...request, ring_indices: indices}); check(scope);
      if (result.error || !result.data) return result;
      const source = result.data;
      const validOutput = (v: WowChainEvidence['outputs'][number]) => v && integer(v.global_index) && hash(v.key) &&
        hash(v.commitment) && hash(v.transaction) && integer(v.height) && v.height > 0 && v.height <= source.tip_height && typeof v.unlocked_report === 'boolean';
      if (source.schema_version !== 1 || !integer(source.tip_height) || !integer(source.inclusion_height) || source.inclusion_height === 0 ||
        source.inclusion_height > source.tip_height || !hash(source.tip_hash) || !Array.isArray(source.outputs) || !Array.isArray(source.output_indices) ||
        source.outputs.length !== source.output_indices.length || !source.outputs.every(validOutput) ||
        !Array.isArray(source.ring) || source.ring.length !== indices.length || !source.ring.every(validOutput) ||
        source.ring.some((row, index) => row.global_index !== indices[index])) return wowFailure('wow-evidence-proof-binding');
      const position = source.output_indices.indexOf(realGlobalIndex), output = source.outputs[position], real = source.ring.find(row => row.global_index === realGlobalIndex);
      if (position < 0 || !output || !real || output.global_index !== realGlobalIndex || real.key !== output.key || real.commitment !== output.commitment ||
        real.transaction !== request.transaction || output.transaction !== request.transaction || real.height !== source.inclusion_height || output.height !== source.inclusion_height ||
        real.unlocked_report !== output.unlocked_report) return wowFailure('wow-evidence-proof-binding');
      if (!real.unlocked_report) return wowFailure('wow-evidence-proof-ring-locked');
      // Wownero5518c764 config uses4, while the separately admitted deposit confirmation floor remains native policy.
      if (source.tip_height - real.height + 1 < 4) return wowFailure('wow-evidence-proof-ring-young');
      const keys = new Set<string>(); let cause: WowEvidenceDiagnostic | undefined;
      for (const row of source.ring) {
        if (keys.has(row.key)) { cause = 'wow-evidence-proof-ring-duplicate-keys'; break; }
        keys.add(row.key);
        if (!row.unlocked_report) { cause = 'wow-evidence-proof-ring-locked'; break; }
        if (source.tip_height - row.height + 1 < 4) { cause = 'wow-evidence-proof-ring-young'; break; }
      }
      if (!cause) return result;
      rejected = cause;
      // No subset picking or sorted-pool truncation: another request draws a complete weighted ring.
    }
    return wowFailure(rejected);
  } catch { return wowFailure(scope.signal.aborted ? 'wow-evidence-aborted' : 'wow-evidence-scope-or-transport'); }
}

export async function broadcastSettlementLtc(scope: SettlementTransportScope, wire: Uint8Array, localId: string): Promise<ApiResponse<{ txid: string }>> {
  if (!(wire instanceof Uint8Array) || wire.length === 0 || wire.length > 100_000 || !hash(localId)) return failure();
  const result = await post<{ txid: string }>(scope, '/wallet/utxo/broadcast', { asset: selectedPair(scope).utxoAsset, tx_hex: toHex(wire) }, 4096);
  return result.data?.txid === localId ? result : failure();
}
export async function broadcastSettlementWow(scope: SettlementTransportScope, wire: Uint8Array): Promise<ApiResponse<{ ok: true }>> {
  if (!(wire instanceof Uint8Array) || wire.length === 0 || wire.length > 1_000_000) return failure();
  const result = await post<{ ok: true }>(scope, '/wallet/lws/submit_tx', { asset: selectedPair(scope).privacyAsset, tx_hex: toHex(wire) }, 4096);
  return result.data?.ok === true ? result : failure();
}
function relayUrl(value: string): boolean {
  try {
    if (value.length > 2048) return false;
    const url = new URL(value);
    if (url.username || url.password || url.hash || url.search) return false;
    return url.protocol === 'wss:' || (url.protocol === 'ws:' &&
      (url.hostname === '127.0.0.1' && /^ws:\/\/127\.0\.0\.1(?=[:/]|$)/.test(value) || url.hostname === '[::1]' && value.startsWith('ws://[::1]')));
  } catch { return false; }
}
function publishOne(scope: SettlementTransportScope, url: string, frame: string, eventId: string, expiration: bigint): Promise<boolean> {
  let terminalResolve!: () => void;
  const terminal = new Promise<void>(resolve => { terminalResolve = resolve; });
  scope.trackTerminal(terminal);
  return new Promise(resolve => {
    let socket: WebSocket | undefined, finished = false;
    const timer = setTimeout(() => finish(false), 10_000);
    const revoke = () => finish(false);
    const finish = (submitted: boolean) => {
      if (finished) return; finished = true; clearTimeout(timer);
      scope.signal.removeEventListener('abort', revoke);
      try { socket?.close(); } catch { /* A missing close event remains nonterminal. */ }
      if (!socket) terminalResolve();
      resolve(submitted);
    };
    try {
      check(scope); scope.signal.addEventListener('abort', revoke, { once: true });
      socket = new WebSocket(url);
      socket.addEventListener('close', () => { terminalResolve(); finish(false); });
      socket.addEventListener('error', () => finish(false));
      socket.addEventListener('open', () => {
        const refresh=(async()=>{
          try { check(scope);await refreshSettlementTransportNative(scope);check(scope);
            if (!frameLive(expiration)) { finish(false); return; } if (!finished) socket!.send(frame);
          } catch { finish(false); }
        })();
        scope.trackTerminal(refresh);
      });
      socket.addEventListener('message', event => {
        if (finished) return;
        try {
          check(scope);
          if (typeof event.data !== 'string' || event.data.length > 4096) { finish(false); return; }
          const response: unknown = JSON.parse(event.data);
          if (Array.isArray(response) && response[0] === 'OK' && response[1] === eventId && response[2] === true) finish(true);
          else if (Array.isArray(response) && response[0] === 'OK' && response[1] === eventId) finish(false);
        } catch { finish(false); }
      });
    } catch { finish(false); }
  });
}
export async function dispatchSettlementWire(scope: SettlementTransportScope, kind: SettlementDispatchKind, wire: Uint8Array, localId: string,
  relayUrls: readonly string[] = []): Promise<SettlementDispatchResult> {
  const result: SettlementDispatchResult = { schema: 1, kind, localId, outcome: 'unknown' };
  try {
    check(scope);
    if (!hash(localId)) return result;
    if (kind === 'refund' || kind === 'refund-spend') {
      if ((await broadcastSettlementLtc(scope, wire, localId)).data) result.outcome = 'submitted';
    } else if (kind === 'wow-sweep') {
      if ((await broadcastSettlementWow(scope, wire)).data) result.outcome = 'submitted';
    } else if (kind === 'msg4' || kind === 'msg5') {
      if (!(wire instanceof Uint8Array) || wire.length === 0 || wire.length > MAX_EVENT || relayUrls.length < 1 || relayUrls.length > BASICSWAP_MAX_RELAYS ||
          !relayUrls.every(relayUrl) || new Set(relayUrls.map(v => new URL(v).href)).size !== relayUrls.length) return result;
      const eventJson = new TextDecoder('utf-8', { fatal: true }).decode(wire);
      const event: unknown = JSON.parse(eventJson);
      if (!event || typeof event !== 'object' || Array.isArray(event)) return result;
      const e = event as Record<string, unknown>;
      if (e.id !== localId || !hash(e.pubkey) || !hex(e.sig, 64) || e.sig.length !== 128 || e.kind !== 4859 ||
          !integer(e.created_at) || typeof e.content !== 'string' || !Array.isArray(e.tags) ||
          !e.tags.some(tag => Array.isArray(tag) && tag[0] === 't' && tag[1] === 'bsx')) return result;
      const expirations=e.tags.filter(tag=>Array.isArray(tag)&&tag[0]==='expiration');
      if(expirations.length!==1||!Array.isArray(expirations[0])||expirations[0].length!==2||!decimal(expirations[0][1]))return result;
      const expiration=BigInt(expirations[0][1]);if(!frameLive(expiration))return result;
      const frame = '["EVENT",' + eventJson + ']';
      const replies = await Promise.all(relayUrls.map(url => publishOne(scope, url, frame, localId, expiration)));
      if (replies.some(Boolean)) result.outcome = 'submitted';
    }
    check(scope); return result;
  } catch { return { ...result, outcome: 'unknown' }; }
}
