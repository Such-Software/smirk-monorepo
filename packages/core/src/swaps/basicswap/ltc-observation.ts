import { bech32 } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import type { ApiResponse, BoundedReadOptions, WalletApiStyle } from '../../api/client';
import type { SmirkApi } from '../../api';
import type { ChainProviderRegistry } from '../../chain/registry';
import { utxoProviderGeneration } from '../../chain/registry';
import type { UtxoChainProvider } from '../../chain/provider';
import { smirkBackendBinding } from '../../chain/smirk-backend';

const TOTAL_MS = 15_000;
const MAX_MONEY = 8_400_000_000_000_000;
const HEX32 = /^[0-9a-f]{64}$/;
const DOMAIN = new TextEncoder().encode('Smirk/BasicSwap/v7/ltc-wow-mainnet/ltc-lock-observation-target/v1\0');

/** Public descriptor from the native validated graph. A digest is structural identity, never authority. */
export interface LtcLockObservationTarget {
  readonly schema: 1;
  readonly asset: 'ltc';
  readonly network: 'mainnet';
  readonly graphDigest: string;
  readonly txid: string;
  readonly vout: number;
  readonly scriptPubkey: string;
  readonly valueAtoms: number;
  readonly address: string;
  readonly targetDigest: string;
}
export type ObservationCause = 'invalid_target' | 'unsupported_registry' | 'unsupported_provider' |
  'routing_changed' | 'invalid_backend' | 'aborted' | 'stale' | 'invalid_clock' | 'clock_rollback' | 'transport_failure' |
  'unauthorized' | 'rate_limited' | 'body_limit' | 'body_unavailable' | 'request_timeout' |
  'malformed_response' | 'unknown_tip' | 'inconsistent_response' | 'inconsistent_target_height';
class ObservationFailure extends Error {
  constructor(readonly cause: ObservationCause) { super(cause); }
}
const fail = (cause: ObservationCause): never => { throw new ObservationFailure(cause); };
const integer = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= low && value <= high;
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail('malformed_response');
  return value as Record<string, unknown>;
}

/** Validate the fixed-width native projection without inventing chain or graph admission. */
export function validateLtcObservationTarget(input: LtcLockObservationTarget): Readonly<LtcLockObservationTarget> {
  try {
    if (!input || input.schema !== 1 || input.asset !== 'ltc' || input.network !== 'mainnet' ||
        !HEX32.test(input.graphDigest) || !HEX32.test(input.txid) || !HEX32.test(input.targetDigest) ||
        !integer(input.vout, 0, 0xffff_ffff) || !integer(input.valueAtoms, 0, MAX_MONEY) ||
        !/^0020[0-9a-f]{64}$/.test(input.scriptPubkey) || typeof input.address !== 'string' ||
        input.address.length < 1 || input.address.length > 90 || !/^[\x21-\x7e]+$/.test(input.address)) return fail('invalid_target');
    const script = hexToBytes(input.scriptPubkey);
    const expected = bech32.encode('ltc', [0, ...bech32.toWords(script.subarray(2))]);
    if (input.address !== expected) return fail('invalid_target');
    const bytes = new Uint8Array(DOMAIN.length + 32 + 32 + 4 + 8 + 34 + 1 + 90);
    let cursor = DOMAIN.length;
    bytes.set(DOMAIN); bytes.set(hexToBytes(input.graphDigest), cursor); cursor += 32;
    // Hex decoding here deliberately uses displayed txid order, not wire hash order.
    bytes.set(hexToBytes(input.txid), cursor); cursor += 32;
    const view = new DataView(bytes.buffer);
    view.setUint32(cursor, input.vout, false); cursor += 4;
    view.setBigUint64(cursor, BigInt(input.valueAtoms), false); cursor += 8;
    bytes.set(script, cursor); cursor += 34;
    bytes[cursor++] = input.address.length;
    bytes.set(new TextEncoder().encode(input.address), cursor);
    if (bytesToHex(sha256(bytes)) !== input.targetDigest) return fail('invalid_target');
    // Copy only known public fields. Extra caller fields cannot enter a receipt.
    return Object.freeze({ schema: 1, asset: 'ltc', network: 'mainnet', graphDigest: input.graphDigest,
      txid: input.txid, vout: input.vout, scriptPubkey: input.scriptPubkey, valueAtoms: input.valueAtoms,
      address: input.address, targetDigest: input.targetDigest });
  } catch { return fail('invalid_target'); }
}

export type ReportedHistory = Readonly<{ state: 'not_listed_in_response' }> |
  Readonly<{ state: 'backend_reported_unconfirmed'; rawHeight: number }> |
  Readonly<{ state: 'backend_reported_at_height'; height: number }>;
export type ReportedOutput = Readonly<{ state: 'not_listed_in_response' }> |
  Readonly<{ state: 'backend_reported_unspent_unconfirmed'; height: 0; valueAtoms: number }> |
  Readonly<{ state: 'backend_reported_unspent_at_height'; height: number; valueAtoms: number }>;
export interface LtcObservationReceipt {
  readonly schema: 1;
  readonly trust: 'backend_relative';
  readonly target: Readonly<LtcLockObservationTarget>;
  readonly backend: Readonly<{ url: string; dialect: WalletApiStyle; clientGeneration: number; providerGeneration: number }>;
  readonly interval: Readonly<{ startedAt: number; completedAt: number; expiresAt: number; elapsedMs: number }>;
  readonly tipBefore: number;
  readonly tipAfter: number;
  readonly coverage: 'non_atomic_complete' | 'non_atomic_incomplete';
  readonly snapshot: 'equal_reported_tips' | 'unstable_snapshot';
  readonly scriptAssociation: 'local_graph_and_backend_address_query';
  readonly history: ReportedHistory;
  readonly output: ReportedOutput;
  readonly backendRelativeDepth?: number;
}
export type LtcObservationResult = Readonly<{ status: 'observed'; receipt: LtcObservationReceipt }> |
  Readonly<{ status: 'unknown'; cause: ObservationCause }>;
interface Routing {
  registry: ChainProviderRegistry; provider: UtxoChainProvider; client: SmirkApi;
  providerGeneration: number; clientGeneration: number; url: string; dialect: WalletApiStyle;
}
function capture(registry: ChainProviderRegistry): Routing {
  const generation = utxoProviderGeneration(registry, 'ltc');
  if (!integer(generation, 0, Number.MAX_SAFE_INTEGER)) return fail('unsupported_registry');
  const provider = registry.utxo('ltc');
  const binding = smirkBackendBinding(provider);
  if (!binding || binding.asset !== 'ltc' || provider.asset !== 'ltc') return fail('unsupported_provider');
  const client = binding.client;
  const clientGeneration = client.getBackendGeneration();
  if (!integer(clientGeneration, 0, Number.MAX_SAFE_INTEGER)) return fail('routing_changed');
  const url = client.getBaseUrl();
  const dialect = client.getWalletApiStyle();
  // Preserve exact public routing. URL parsing alone silently removes some whitespace,
  // and empty query, fragment or userinfo delimiters still change route semantics.
  if (typeof url !== 'string' || url.length === 0 || url.length > 2048 || new TextEncoder().encode(url).byteLength > 2048 ||
      /[\u0000-\u0020\u007f]/.test(url) || url.includes('\\') || url.includes('?') || url.includes('#') ||
      !/^https?:\/\//i.test(url) || (dialect !== 'flat' && dialect !== 'namespaced')) return fail('invalid_backend');
  try {
    const parsed = new URL(url);
    const authority = url.slice(url.indexOf('://') + 3).split('/')[0]!;
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.hostname.length === 0 ||
        parsed.username !== '' || parsed.password !== '' || authority.length === 0 || authority.includes('@')) return fail('invalid_backend');
  } catch { return fail('invalid_backend'); }
  return { registry, provider, client, providerGeneration: generation, clientGeneration, url, dialect };
}
function checkRouting(route: Routing): void {
  const binding = smirkBackendBinding(route.provider);
  if (route.registry.utxo('ltc') !== route.provider || utxoProviderGeneration(route.registry, 'ltc') !== route.providerGeneration ||
      binding?.client !== route.client || binding.asset !== 'ltc' || route.provider.asset !== 'ltc' ||
      route.client.getBackendGeneration() !== route.clientGeneration || route.client.getBaseUrl() !== route.url ||
      route.client.getWalletApiStyle() !== route.dialect) fail('routing_changed');
}
interface Lifetime { startWall: number; startMono: number; lastWall: number; lastMono: number; expiresAt: number }
function clocks(): { wall: number; mono: number } {
  const wall = Date.now(); const mono = performance.now();
  if (!integer(wall, 0, Number.MAX_SAFE_INTEGER) || !Number.isFinite(mono) || mono < 0) return fail('invalid_clock');
  return { wall, mono };
}
function checkpoint(route: Routing, life: Lifetime, signal: AbortSignal): { wall: number; mono: number; remaining: number } {
  if (signal.aborted) return fail('aborted');
  checkRouting(route);
  const now = clocks();
  if (now.wall < life.lastWall || now.mono < life.lastMono) return fail('clock_rollback');
  life.lastWall = now.wall; life.lastMono = now.mono;
  const remaining = Math.min(life.expiresAt - now.wall, TOTAL_MS - (now.mono - life.startMono));
  if (remaining <= 0) return fail('stale');
  return { ...now, remaining };
}
function data(response: ApiResponse<unknown>): unknown {
  if (response.error !== undefined || response.data === undefined ||
      !integer(response.status, 200, 299)) {
    if (response.status === 401 || response.status === 403) return fail('unauthorized');
    if (response.status === 429) return fail('rate_limited');
    if (response.code === 'BOUNDED_BODY_LIMIT') return fail('body_limit');
    if (response.code === 'BOUNDED_BODY_UNAVAILABLE') return fail('body_unavailable');
    if (response.code === 'BOUNDED_TIMEOUT') return fail('request_timeout');
    return fail('transport_failure');
  }
  return response.data;
}
function tip(response: ApiResponse<unknown>): number {
  const height = object(data(response))['height'];
  if (height === null) return fail('unknown_tip');
  if (!integer(height, 0, Number.MAX_SAFE_INTEGER)) return fail('malformed_response');
  return height;
}
function rows(response: ApiResponse<unknown>, target: LtcLockObservationTarget, key: 'transactions' | 'utxos'): Record<string, unknown>[] {
  const body = object(data(response));
  if (body['asset'] !== 'ltc' || body['address'] !== target.address) return fail('inconsistent_response');
  const list = body[key];
  if (!Array.isArray(list) || list.length > 4096) return fail('malformed_response');
  return list.map(object);
}
function normalize(historyRows: Record<string, unknown>[], outputRows: Record<string, unknown>[], target: LtcLockObservationTarget, endingTip: number):
  { history: ReportedHistory; output: ReportedOutput; coverage: LtcObservationReceipt['coverage']; depth?: number } {
  let history: ReportedHistory = Object.freeze({ state: 'not_listed_in_response' });
  let output: ReportedOutput = Object.freeze({ state: 'not_listed_in_response' });
  let historyHeight: number | undefined; let outputHeight: number | undefined;
  const seenHistory = new Set<string>(); const seenOutputs = new Set<string>();
  for (const row of historyRows) {
    const { txid, height } = row;
    if (typeof txid !== 'string' || !HEX32.test(txid) || !integer(height, Number.MIN_SAFE_INTEGER, endingTip)) return fail('malformed_response');
    if (seenHistory.has(txid)) return fail('inconsistent_response');
    seenHistory.add(txid);
    // Optional best-effort history amounts and fees are intentionally unused.
    if (txid === target.txid) {
      historyHeight = height;
      history = Object.freeze(height <= 0 ? { state: 'backend_reported_unconfirmed', rawHeight: height } : { state: 'backend_reported_at_height', height });
    }
  }
  for (const row of outputRows) {
    const { txid, vout, value, height } = row;
    if (typeof txid !== 'string' || !HEX32.test(txid) || !integer(vout, 0, 0xffff_ffff) ||
        !integer(value, 0, MAX_MONEY) || !integer(height, 0, endingTip)) return fail('malformed_response');
    const identity = `${txid}:${vout}`;
    if (seenOutputs.has(identity)) return fail('inconsistent_response');
    seenOutputs.add(identity);
    if (txid === target.txid && vout === target.vout) {
      if (value !== target.valueAtoms) return fail('inconsistent_response');
      outputHeight = height;
      output = Object.freeze(height === 0 ? { state: 'backend_reported_unspent_unconfirmed', height: 0, valueAtoms: value } :
        { state: 'backend_reported_unspent_at_height', height, valueAtoms: value });
    }
  }
  const complete = historyHeight !== undefined && outputHeight !== undefined;
  if (historyHeight !== undefined && outputHeight !== undefined && !((historyHeight <= 0 && outputHeight === 0) || (historyHeight > 0 && historyHeight === outputHeight))) return fail('inconsistent_target_height');
  const depth = historyHeight !== undefined && outputHeight !== undefined && historyHeight > 0 ? endingTip - historyHeight + 1 : undefined;
  if (depth !== undefined && !Number.isSafeInteger(depth)) return fail('malformed_response');
  return { history, output, coverage: complete ? 'non_atomic_complete' : 'non_atomic_incomplete', ...(depth === undefined ? {} : { depth }) };
}
const receiptOrigins = new WeakMap<LtcObservationReceipt, { route: Routing; life: Lifetime; originalSignal: AbortSignal }>();

/** Explicit one-shot invocation only. No discovery, retry, polling, or app import. */
export async function observeLtcLock(registry: ChainProviderRegistry, input: LtcLockObservationTarget, signal: AbortSignal): Promise<LtcObservationResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort!: (reason: ObservationFailure) => void;
  let timeout = false;
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  void aborted.catch(() => {});
  const onCallerAbort = () => { controller.abort(); rejectAbort(new ObservationFailure('aborted')); };
  signal.addEventListener('abort', onCallerAbort, { once: true });
  try {
    const start = clocks();
    if (!Number.isSafeInteger(start.wall + TOTAL_MS)) return fail('invalid_clock');
    const life: Lifetime = { startWall: start.wall, startMono: start.mono, lastWall: start.wall, lastMono: start.mono, expiresAt: start.wall + TOTAL_MS };
    const target = validateLtcObservationTarget(input);
    const route = capture(registry);
    const check = () => { if (timeout) return fail('stale'); return checkpoint(route, life, signal); };
    check();
    timer = setTimeout(() => { timeout = true; controller.abort(); rejectAbort(new ObservationFailure('stale')); }, check().remaining);
    const read = async <T>(limit: number, invoke: (options: BoundedReadOptions) => Promise<ApiResponse<T>>): Promise<ApiResponse<T>> => {
      const remaining = check().remaining;
      const pending = invoke({ signal: controller.signal, timeoutMs: Math.min(10_000, remaining), maxResponseBytes: limit });
      const response = await Promise.race([pending, aborted]);
      check();
      // Fail immediately so a failed concurrent read cancels its sibling before any next stage.
      data(response);
      return response;
    };
    const tipBefore = tip(await read(16_384, (options) => route.provider.getHeight(options)));
    check();
    const [historyResponse, outputResponse] = await Promise.all([
      read(1_048_576, (options) => route.provider.getHistory(target.address, options)),
      read(1_048_576, (options) => route.provider.listOutputs(target.address, options)),
    ]);
    check();
    const historyRows = rows(historyResponse, target, 'transactions');
    const outputRows = rows(outputResponse, target, 'utxos');
    normalize(historyRows, outputRows, target, Number.MAX_SAFE_INTEGER);
    const tipAfter = tip(await read(16_384, (options) => route.provider.getHeight(options)));
    check();
    const normalized = normalize(historyRows, outputRows, target, tipAfter);
    const end = check();
    const receipt: LtcObservationReceipt = Object.freeze({ schema: 1, trust: 'backend_relative', target,
      backend: Object.freeze({ url: route.url, dialect: route.dialect, clientGeneration: route.clientGeneration, providerGeneration: route.providerGeneration }),
      interval: Object.freeze({ startedAt: life.startWall, completedAt: end.wall, expiresAt: life.expiresAt, elapsedMs: end.mono - life.startMono }),
      tipBefore, tipAfter, coverage: normalized.coverage, snapshot: tipBefore === tipAfter ? 'equal_reported_tips' : 'unstable_snapshot',
      scriptAssociation: 'local_graph_and_backend_address_query', history: normalized.history, output: normalized.output,
      ...(tipBefore === tipAfter && normalized.depth !== undefined ? { backendRelativeDepth: normalized.depth } : {}) });
    check();
    receiptOrigins.set(receipt, { route, life, originalSignal: signal });
    return Object.freeze({ status: 'observed', receipt });
  } catch (error) {
    return Object.freeze({ status: 'unknown', cause: error instanceof ObservationFailure ? error.cause : 'malformed_response' });
  } finally {
    controller.abort();
    if (timer !== undefined) clearTimeout(timer);
    signal.removeEventListener('abort', onCallerAbort);
  }
}

/** Freshness is same-realm and routing-relative. Serialized receipts cannot acquire it. */
export function isLtcObservationCurrent(receipt: LtcObservationReceipt, registry: ChainProviderRegistry, signal: AbortSignal): boolean {
  const origin = receiptOrigins.get(receipt);
  if (!origin || origin.route.registry !== registry || origin.originalSignal.aborted) return false;
  try { checkpoint(origin.route, origin.life, signal); return true; } catch { return false; }
}
export type ObservationComparison = Readonly<{ comparable: false }> |
  Readonly<{ comparable: true; warnings: readonly ('tip_regression' | 'history_changed' | 'output_changed')[] }>;
/** Equal-height block replacement remains undetectable without a block hash. */
export function compareLtcObservations(previous: LtcObservationReceipt, next: LtcObservationReceipt): ObservationComparison {
  const a = receiptOrigins.get(previous); const b = receiptOrigins.get(next);
  if (!a || !b || a.route.client !== b.route.client || a.route.provider !== b.route.provider ||
      previous.target.targetDigest !== next.target.targetDigest || previous.backend.url !== next.backend.url ||
      previous.backend.dialect !== next.backend.dialect || previous.backend.clientGeneration !== next.backend.clientGeneration ||
      previous.backend.providerGeneration !== next.backend.providerGeneration) return Object.freeze({ comparable: false });
  const warnings: ('tip_regression' | 'history_changed' | 'output_changed')[] = [];
  if (next.tipAfter < previous.tipAfter) warnings.push('tip_regression');
  if (JSON.stringify(previous.history) !== JSON.stringify(next.history)) warnings.push('history_changed');
  if (JSON.stringify(previous.output) !== JSON.stringify(next.output)) warnings.push('output_changed');
  return Object.freeze({ comparable: true, warnings: Object.freeze(warnings) });
}
