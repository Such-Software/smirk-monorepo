/** Explicit imports never infer a birthday or turn absent history into height zero. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from './crypto';
import type { UnlockedWallet } from './keystore';
import type { BootstrapAuthResult } from './wallet-flow';
import type { SmirkApi, BackendCapabilities, RestoreAsset, RestoreLimits, RestorePlanAsset } from './api';
import { pinBackend, type PinnedBackend } from './api/sign-in-backend';
import { requireRestoreState } from './restore-state';
import { requiredRestorePowBits, solveRestorePow, type RestorePowPolicy } from './pow';

export type { RestoreAsset } from './api/restore';
export type RestoreSelection = { kind: 'skip' } | { kind: 'resume' } | { kind: 'height'; startHeight: number };
export type ImportIntent = { kind: 'import'; assets: Record<RestoreAsset, RestoreSelection> };
export type OnboardingIntent = { kind: 'create' } | ImportIntent;
const ASSETS: readonly RestoreAsset[] = ['xmr', 'wow', 'grin'];
const POLICIES = ['existing-only', 'create-only', 'bounded', 'unlimited'];
const BLOCK_REASONS = new Set(['height_above_tip', 'resume_height_mismatch', 'history_unknown', 'use_saved_history', 'height_required', 'existing_admission_required', 'height_below_policy']);

export function validateOnboardingIntent(value: unknown): asserts value is OnboardingIntent {
  const v = value as OnboardingIntent;
  if (!v || typeof v !== 'object' || !['create', 'import'].includes(v.kind)) throw new Error('Invalid onboarding intent.');
  if (v.kind === 'create') {
    if (Object.keys(v).some(k => k !== 'kind')) throw new Error('Invalid create intent fields.');
    return;
  }
  if (Object.keys(v).some(k => !['kind', 'assets'].includes(k)) || !v.assets
    || Object.keys(v.assets).some(k => !ASSETS.includes(k as RestoreAsset))) throw new Error('Invalid import assets.');
  for (const asset of ASSETS) {
    const s = v.assets[asset];
    if (!s || typeof s !== 'object') throw new Error(`Choose how to restore ${asset.toUpperCase()}.`);
    if ((s.kind === 'resume' || s.kind === 'skip') && Object.keys(s).every(k => k === 'kind')) continue;
    if (s.kind === 'height' && validHeight(s.startHeight) && Object.keys(s).every(k => ['kind', 'startHeight'].includes(k))) continue;
    throw new Error(`Invalid ${asset.toUpperCase()} restore height. Use a whole block index, including zero.`);
  }
}

/** Retained local Create time is a birthday claim, never scan permission. */
export function onboardingWalletBirthday(intent: OnboardingIntent | undefined, retained: number | undefined, known: boolean): number | undefined {
  if (retained !== undefined && (intent?.kind !== 'create' || !Number.isSafeInteger(retained)
    || retained <= 0 || retained > Math.floor(Date.now() / 1000))) throw new Error('Invalid retained Create birthday. Review creation recovery.');
  return known || intent?.kind === 'import' ? undefined : retained ?? Math.floor(Date.now() / 1000);
}

export function buildKeysList(wallet: Pick<UnlockedWallet, 'keys'>) {
  return [
    { asset: 'btc', publicKey: bytesToHex(wallet.keys.btc.publicKey) },
    { asset: 'ltc', publicKey: bytesToHex(wallet.keys.ltc.publicKey) },
    { asset: 'xmr', publicKey: bytesToHex(wallet.keys.xmr.publicSpendKey) },
    { asset: 'wow', publicKey: bytesToHex(wallet.keys.wow.publicSpendKey) },
    { asset: 'grin', publicKey: bytesToHex(wallet.keys.grin.publicKey) },
  ];
}

export function supportsRestorePlanning(caps: BackendCapabilities | null | undefined, asset?: RestoreAsset): boolean {
  const p = caps?.restore?.planning ?? (asset === 'grin' ? undefined : caps?.restore?.cryptonote_planning);
  return p?.version === 1 && p.deferred_import === true && p.date_selection === false;
}
/** This narrow capability permits existing Grin history only. It grants no scan creation. */
export function supportsGrinRetainedOrigin(caps: BackendCapabilities | null | undefined): boolean {
  return caps?.features?.grin_retained_origin_v2 === true;
}
function legacyGrinSelectionSupported(caps: BackendCapabilities, intent: ImportIntent): boolean {
  return intent.assets.grin.kind === 'skip' || intent.assets.grin.kind === 'resume' && supportsGrinRetainedOrigin(caps);
}
type GrinCoverageProof = { startHeight: number; scanHeight: number; generation: number; completed: number };
class GrinHistoryPendingError extends Error {
  readonly code = 'GRIN_HISTORY_PENDING';
  constructor() { super('Grin history is still being scanned. Existing restore choices are unchanged. Retry shortly.'); }
}
async function retainedGrinOrigin(api: SmirkApi, pin: PinnedBackend, key: string, requireCompleted = true): Promise<GrinCoverageProof> {
  const response = await api.getGrinRestoreOrigin(key); pin.assertCurrent();
  const origin = response.data;
  if (response.error || !origin || origin.version !== 2 || origin.exists !== true
    || !validHeight(origin.start_height) || !validHeight(origin.scan_height)
    || !validHeight(origin.scan_generation) || !Number.isSafeInteger(origin.completed_scan_generation)
    || origin.completed_scan_generation === null || origin.completed_scan_generation < -1
    || origin.completed_scan_generation > origin.scan_generation
    || origin.completed_scan_generation === origin.scan_generation && origin.scan_height < origin.start_height) {
    throw new Error('Grin saved scan origin could not be verified. No scan was created. Retry or review restore choices.');
  }
  if (requireCompleted && origin.completed_scan_generation !== origin.scan_generation) {
    throw new GrinHistoryPendingError();
  }
  return { startHeight: origin.start_height, scanHeight: origin.scan_height, generation: origin.scan_generation, completed: origin.completed_scan_generation };
}
function validHeight(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function enabled(caps: BackendCapabilities): RestoreAsset[] {
  if (supportsRestorePlanning(caps)) {
    for (const asset of ASSETS) {
      const chain = caps.chains?.[asset];
      if (!chain || typeof chain.enabled !== 'boolean' || (chain.enabled && supportsRestorePlanning(caps, asset) && (typeof chain.network !== 'string' || !chain.network))) throw new Error(`The server did not declare the ${asset.toUpperCase()} restore network and availability.`);
    }
  }
  return ASSETS.filter(a => caps.chains?.[a]?.enabled !== false);
}
async function capabilities(api: SmirkApi, pin: PinnedBackend): Promise<BackendCapabilities> {
  const result = await api.getCapabilities(); pin.assertCurrent();
  if (result.error || !result.data) throw new Error('Could not read the selected server restore capabilities. Retry before importing.');
  return result.data;
}
type Identity = Parameters<SmirkApi['checkRestore']>[0];

/** Auth uses this guard even when the caller skipped the onboarding preflight. */
export async function importAuthMode(api: SmirkApi, identity: Identity, intent: OnboardingIntent | undefined,
  restore: Awaited<ReturnType<typeof requireRestoreState>>): Promise<'import' | undefined> {
  if (intent === undefined) return undefined;
  validateOnboardingIntent(intent);
  if (intent.kind !== 'import') return undefined;
  const pin = pinBackend(api);
  const caps = await capabilities(api, pin);
  if (!supportsRestorePlanning(caps, 'grin') && enabled(caps).includes('grin') && !legacyGrinSelectionSupported(caps, intent)) throw new Error('This server cannot verify the requested Grin restore history. Skip Grin or choose a restore-capable server.');
  if (supportsRestorePlanning(caps)) return 'import';
  if (!restore.exists || restore.keysValid !== true || !identity.fingerprint
    || enabled(caps).some(a => intent.assets[a].kind === 'height')) {
    throw new Error('This server cannot safely import unknown history. Choose a restore-capable server or resume a matching registered wallet.');
  }
  return undefined;
}

/** Explicit Import only. This performs public reads, never auth, registration or local writes. */
export async function preflightImport(api: SmirkApi, identity: Identity, intent: ImportIntent,
  options: { verifyRetainedGrin?: boolean; grinRewindHash?: string } = {}) {
  validateOnboardingIntent(intent);
  if (intent.kind !== 'import') throw new Error('Import preflight requires import intent.');
  const pin = pinBackend(api);
  const caps = await capabilities(api, pin);
  const planningSupported = supportsRestorePlanning(caps);
  const needsHistory = !planningSupported || enabled(caps).some(a => intent.assets[a].kind === 'resume');
  const restore = needsHistory ? await requireRestoreState(api, identity) : { exists: false };
  pin.assertCurrent();
  if (!planningSupported && !restore.exists) throw new Error('This server cannot safely import an unknown wallet. Choose a restore-capable server.');
  if (!supportsRestorePlanning(caps, 'grin') && enabled(caps).includes('grin') && !legacyGrinSelectionSupported(caps, intent)) throw new Error('This legacy server cannot verify Grin restore history. Skip Grin or choose a restore-capable server.');
  for (const asset of enabled(caps)) {
    const s = intent.assets[asset];
    if (s.kind === 'skip') continue;
    if (s.kind === 'resume') {
      if (!restore.exists) throw new Error(`${asset.toUpperCase()} has no registered history on this server. Choose a permitted start height or another server.`);
      continue;
    }
    if (!supportsRestorePlanning(caps, asset)) throw new Error('This server does not support explicit historical imports.');
    const r = await api.getRestoreLimits(asset); pin.assertCurrent();
    if (r.error || !r.data) throw new Error(`Could not check ${asset.toUpperCase()} restore limits. Retry before importing.`);
    validateLimits(r.data, asset, caps);
    if (!['bounded', 'unlimited'].includes(r.data.policy)) throw new Error(`${asset.toUpperCase()} historical imports are disabled on this server.`);
    if (s.startHeight < r.data.minimum_start_height || s.startHeight > r.data.maximum_start_height) {
      throw new Error(`${asset.toUpperCase()} restore height must be between ${r.data.minimum_start_height} and ${r.data.maximum_start_height}.`);
    }
  }
  if (options.verifyRetainedGrin && intent.assets.grin.kind === 'resume' && enabled(caps).includes('grin')) {
    const key = options.grinRewindHash;
    if (!key) throw new Error('Grin scan identity is unavailable. Existing restore choices were not changed.');
    if (supportsRestorePlanning(caps, 'grin')) {
      const result = await api.planWalletRestore({ selections: [{ asset: 'grin', mode: 'resume', scan_key: key }] }); pin.assertCurrent();
      const plan = result.data;
      if (result.error || !plan || plan.version !== 1 || plan.height_unit !== 'block-index' || !plan.backend_url
        || !Array.isArray(plan.assets) || plan.assets.length !== 1 || plan.assets[0]?.asset !== 'grin') throw new Error('Grin saved scan origin could not be verified. Existing restore choices were not changed.');
      validatePlanRow(plan.assets[0], { kind: 'resume' }, caps);
      if (plan.assets[0].result !== 'permitted') throw new Error('Grin saved scan origin is not admitted. Existing restore choices were not changed.');
    } else {
      if (!supportsGrinRetainedOrigin(caps)) throw new Error('Grin retained-origin resume is unavailable.');
      await retainedGrinOrigin(api, pin, key);
    }
  }
  return Object.freeze({ backendUrl: pin.url, fingerprint: identity.fingerprint,
    backendGeneration: api.getBackendGeneration(), planningSupported, existing: restore.exists });
}
function validateBounds(r: Pick<RestoreLimits, 'tip_height' | 'minimum_start_height' | 'maximum_start_height' | 'policy' | 'network'>,
  asset: RestoreAsset, caps: BackendCapabilities) {
  if (![r.tip_height, r.minimum_start_height, r.maximum_start_height].every(validHeight)
    || r.minimum_start_height > r.maximum_start_height || r.maximum_start_height > r.tip_height
    || !POLICIES.includes(r.policy) || typeof r.network !== 'string' || !r.network
    || (caps.chains?.[asset]?.network && caps.chains[asset].network !== r.network)) throw new Error(`Invalid ${asset.toUpperCase()} restore bounds from this server.`);
}
function validateLimits(r: RestoreLimits, asset: RestoreAsset, caps: BackendCapabilities) {
  if (r.version !== 1 || r.asset !== asset || r.height_unit !== 'block-index' || r.date_selection !== false) throw new Error('Unsupported restore limits response.');
  validateBounds(r, asset, caps);
}
function digest(asset: RestoreAsset, key: string): string {
  if (typeof key !== 'string' || !key || key.length > 1024) throw new Error(`Missing ${asset.toUpperCase()} scan identity.`);
  return bytesToHex(sha256(new TextEncoder().encode(`smirk:restore-identity:v1:${asset}:${key}`)));
}

export interface RestoreAssetContext {
  readonly asset: RestoreAsset;
  readonly mode: 'resume' | 'height';
  readonly startHeight: number | null;
  readonly identityDigest: string;
  readonly network: string;
  readonly policy: RestorePowPolicy;
  readonly grinCoverage?: Readonly<GrinCoverageProof>;
}
/** Public metadata only. A deserialized or caller-constructed object is not an admitted context. */
export interface RestoreContext {
  readonly backendUrl: string;
  readonly backendGeneration: number;
  readonly fingerprint: string;
  readonly legacyReadOnly: boolean;
  readonly skippedAssets: readonly RestoreAsset[];
  readonly assets: Readonly<Partial<Record<RestoreAsset, RestoreAssetContext>>>;
}
type LiveContext = { api: SmirkApi; pin: PinnedBackend; admitted: boolean; caps: BackendCapabilities; backendIdentity?: string };
const contexts = new WeakMap<RestoreContext, LiveContext>();

/** Invalidate retained callbacks when the host locks, changes backend or reviews new choices. */
export function revokeRestoreContext(context: RestoreContext): void {
  contexts.delete(context);
}

export async function planImportRestore(api: SmirkApi, wallet: UnlockedWallet, intent: ImportIntent,
  options: { grinRewindHash?: string; backendGeneration?: number } = {}): Promise<RestoreContext> {
  validateOnboardingIntent(intent);
  if (intent.kind !== 'import') throw new Error('Restore planning requires import intent.');
  const pin = pinBackend(api);
  if (options.backendGeneration !== undefined && options.backendGeneration !== api.getBackendGeneration()) throw new Error('The selected backend changed before restore planning.');
  const caps = await capabilities(api, pin);
  const selected = enabled(caps).filter(a => intent.assets[a].kind !== 'skip');
  const skippedAssets = ASSETS.filter(a => !selected.includes(a));
  const legacy = !supportsRestorePlanning(caps);
  const scanKey = (a: RestoreAsset) => a === 'grin' ? options.grinRewindHash ?? '' : wallet.addresses[a];
  const assets: Partial<Record<RestoreAsset, RestoreAssetContext>> = {};
  let backendIdentity: string | undefined;
  if (legacy) {
    const restore = await requireRestoreState(api, { fingerprint: wallet.fingerprint, keys: buildKeysList(wallet) }); pin.assertCurrent();
    await importAuthMode(api, { fingerprint: wallet.fingerprint, keys: buildKeysList(wallet) }, intent, restore); pin.assertCurrent();
    for (const a of selected) {
      if (a === 'grin') {
        if (!supportsGrinRetainedOrigin(caps) || intent.assets.grin.kind !== 'resume') throw new Error('Grin retained-origin resume is unavailable.');
        digest(a, scanKey(a));
        const proof = await retainedGrinOrigin(api, pin, scanKey(a));
        assets[a] = Object.freeze({ asset: a, mode: 'resume', startHeight: proof.startHeight, grinCoverage: Object.freeze(proof), identityDigest: digest(a, scanKey(a)), network: caps.chains?.grin?.network ?? 'unknown', policy: Object.freeze({}) });
        continue;
      }
      const h = a === 'xmr' ? restore.xmrStartHeight : restore.wowStartHeight;
      assets[a] = Object.freeze({ asset: a, mode: 'resume', startHeight: h ?? null,
        identityDigest: digest(a, scanKey(a)), network: caps.chains?.[a]?.network ?? 'unknown', policy: Object.freeze({}) });
    }
  } else {
    const plannedAssets = selected.filter(asset => supportsRestorePlanning(caps, asset));
    if (selected.includes('grin') && !plannedAssets.includes('grin')) {
      if (!legacyGrinSelectionSupported(caps, intent)) throw new Error('Grin retained-origin resume is unavailable.');
      const key = scanKey('grin');
      digest('grin', key);
      const proof = await retainedGrinOrigin(api, pin, key);
      assets.grin = Object.freeze({ asset: 'grin', mode: 'resume', startHeight: proof.startHeight,
        grinCoverage: Object.freeze(proof), identityDigest: digest('grin', key),
        network: caps.chains?.grin?.network ?? 'unknown', policy: Object.freeze({}) });
    }
    const selections = plannedAssets.map(asset => {
      const s = intent.assets[asset];
      if (s.kind === 'skip') throw new Error('Skipped asset entered restore planning.');
      digest(asset, scanKey(asset));
      const viewKey = (caps.restore?.planning ?? caps.restore?.cryptonote_planning)?.privacy_view_key === true && asset !== 'grin'
        ? bytesToHex(wallet.keys[asset].privateViewKey) : undefined;
      return { asset, mode: s.kind, scan_key: scanKey(asset),
        ...(viewKey !== undefined ? { view_key: viewKey } : {}),
        ...(s.kind === 'height' ? { start_height: s.startHeight } : {}) };
    });
    if (selections.length) {
      const result = await api.planWalletRestore({ selections }); pin.assertCurrent();
      const r = result.data;
      if (result.error || !r || r.version !== 1 || r.height_unit !== 'block-index'
        || typeof r.backend_url !== 'string' || !r.backend_url || !Array.isArray(r.assets)
        || r.assets.length !== plannedAssets.length) throw new Error('The selected server did not return a valid restore plan.');
      backendIdentity = r.backend_url;
      for (const row of r.assets) {
        if (!plannedAssets.includes(row.asset) || assets[row.asset]) throw new Error('The restore plan contains unexpected or duplicate assets.');
        validatePlanRow(row, intent.assets[row.asset], caps);
        if (row.result !== 'permitted') {
          const reason = typeof row.blocked_reason === 'string' && BLOCK_REASONS.has(row.blocked_reason) ? ` (${row.blocked_reason})` : '';
          throw new Error(`${row.asset.toUpperCase()} restore is not admitted${reason}. Choose another height or server.`);
        }
        assets[row.asset] = Object.freeze({ asset: row.asset, mode: row.mode, startHeight: row.effective_start_height,
          identityDigest: digest(row.asset, scanKey(row.asset)), network: row.network,
          policy: Object.freeze({ ...caps.restore, policy: row.policy, max_depth_days: caps.restore?.assets?.[row.asset]?.max_depth_days ?? caps.restore?.max_depth_days }) });
      }
    }
  }
  pin.assertCurrent();
  const context = Object.freeze({ backendUrl: pin.url, backendGeneration: api.getBackendGeneration(), fingerprint: wallet.fingerprint,
    legacyReadOnly: legacy, skippedAssets: Object.freeze(skippedAssets), assets: Object.freeze(assets) });
  contexts.set(context, { api, pin, caps, admitted: false, ...(backendIdentity !== undefined ? { backendIdentity } : {}) });
  return context;
}
function validatePlanRow(row: RestorePlanAsset, selection: RestoreSelection, caps: BackendCapabilities) {
  validateBounds(row, row.asset, caps);
  if (selection.kind === 'skip') throw new Error('Server planned a skipped asset.');
  if (row.mode !== selection.kind || !['permitted', 'blocked'].includes(row.result)
    || !(row.saved_start_height === null || validHeight(row.saved_start_height))
    || !(row.effective_start_height === null || validHeight(row.effective_start_height))) throw new Error('Invalid restore plan selection.');
  if (row.result === 'blocked') return;
  if (row.saved_start_height !== null && row.saved_start_height > row.tip_height) throw new Error('Saved restore height is ahead of the selected chain.');
  if (selection.kind === 'height' && row.saved_start_height !== null && selection.startHeight > row.saved_start_height) throw new Error('Use the earlier saved restore origin to preserve this wallet history.');
  if (selection.kind === 'height' && selection.startHeight !== row.saved_start_height && !['bounded', 'unlimited'].includes(row.policy)) throw new Error('This server does not permit a new historical scan.');
  const h = row.effective_start_height;
  if (!validHeight(h) || h > row.tip_height || (selection.kind === 'height' && h !== selection.startHeight)
    || (selection.kind === 'resume' && h !== row.saved_start_height)
    || (selection.kind === 'height' && h !== row.saved_start_height && h < row.minimum_start_height)) throw new Error('The server changed the requested restore origin.');
}
function live(context: RestoreContext, api: Pick<SmirkApi, 'getBaseUrl'>, requireAdmitted: boolean): LiveContext {
  const state = contexts.get(context);
  if (!state || state.api !== api) throw new Error('Restore context does not belong to this client session. Recheck the import.');
  state.pin.assertCurrent();
  if (requireAdmitted && !state.admitted) throw new Error('Restore registration is still pending. Retry import admission before reading balances or spending.');
  return state;
}
export function assertRestoreContext(context: RestoreContext, api: SmirkApi, wallet: UnlockedWallet, grinRewindHash?: string,
  requireAdmitted = true): void {
  live(context, api, requireAdmitted);
  if (context.fingerprint !== wallet.fingerprint) throw new Error('Restore context belongs to a different wallet.');
  for (const a of ASSETS) {
    const c = context.assets[a]; if (!c) continue;
    const key = a === 'grin' ? grinRewindHash ?? '' : wallet.addresses[a];
    if (digest(a, key) !== c.identityDigest) throw new Error(`Restore context does not match the ${a.toUpperCase()} wallet.`);
  }
}
/** Host action/history gate, called before invoking a skipped privacy asset's handlers. */
export function assertRestoreAssetReady(context: RestoreContext, api: Pick<SmirkApi, 'getBaseUrl'>, asset: string): void {
  live(context, api, true);
  if (!ASSETS.includes(asset as RestoreAsset)) return;
  if (context.skippedAssets.includes(asset as RestoreAsset) || !context.assets[asset as RestoreAsset]) {
    throw new Error(`${asset.toUpperCase()} is not restored. Select and admit its restore history before use.`);
  }
}
export function grinRestoreSelection(context: RestoreContext, api: Pick<SmirkApi, 'getBaseUrl'>, rewindHash: string) {
  live(context, api, true);
  const c = context.assets.grin;
  if (!c || !validHeight(c.startHeight)) throw new Error('Grin history is unknown on this server. Select and admit an explicit restore height.');
  if (digest('grin', rewindHash) !== c.identityDigest) throw new Error('Restore context does not match the Grin wallet.');
  return { startHeight: c.startHeight, restoreMode: 'resume' as const, assertCurrent: () => { live(context, api, true); } };
}

/** Admission completes only after every enabled asset acknowledges its scan origin.
 * Partial success retains the original choices. A retry asks for the same origin;
 * the backend rechecks existing bindings and must never rewind a cursor implicitly. */
export async function admitImportRestore(api: SmirkApi, wallet: UnlockedWallet, bootstrap: BootstrapAuthResult,
  context: RestoreContext, grinRewindHash?: string): Promise<void> {
  assertRestoreContext(context, api, wallet, grinRewindHash, false);
  const state = live(context, api, false);
  if (state.admitted) return;
  for (const a of ASSETS) {
    const c = context.assets[a]; if (!c) continue;
    assertRestoreContext(context, api, wallet, grinRewindHash, false);
    if (context.legacyReadOnly || c.grinCoverage) {
      if (a === 'grin') {
        if (!supportsGrinRetainedOrigin(state.caps) || c.mode !== 'resume' || !validHeight(c.startHeight)) throw new Error('Grin retained-origin resume is unavailable.');
        const proof = await retainedGrinOrigin(api, state.pin, grinRewindHash!);
        assertRestoreContext(context, api, wallet, grinRewindHash, false);
        if (proof.startHeight !== c.startHeight || !c.grinCoverage || proof.generation !== c.grinCoverage.generation
          || proof.completed !== c.grinCoverage.completed || proof.scanHeight < c.grinCoverage.scanHeight) throw new Error('Grin saved origin changed. Review restore choices before continuing.');
        continue;
      }
      const r = await api.getLwsBalance(a, wallet.addresses[a], bytesToHex(wallet.keys[a].privateViewKey));
      assertRestoreContext(context, api, wallet, grinRewindHash, false);
      if (r.error || !r.data || !validHeight(r.data.start_height) || (c.startHeight !== null && c.startHeight !== r.data.start_height)) throw new Error(`${a.toUpperCase()} existing scan history could not be confirmed. No registration was requested.`);
      continue;
    }
    if (!validHeight(c.startHeight)) throw new Error(`${a.toUpperCase()} scan origin is unknown.`);
    const key = a === 'grin' ? grinRewindHash! : wallet.addresses[a];
    let nonce: number | undefined;
    if (c.policy.pow_days_per_bit) {
      const tipResult = await api.getBlockchainHeights(); assertRestoreContext(context, api, wallet, grinRewindHash, false);
      const tip = tipResult.data?.[a];
      if (tipResult.error || !validHeight(tip)) throw new Error(`Could not read ${a.toUpperCase()} height to price restore admission.`);
      nonce = await solveRestorePow(a, key, c.startHeight, requiredRestorePowBits(a, c.startHeight, tip, c.policy));
      assertRestoreContext(context, api, wallet, grinRewindHash, false);
    }
    if (a === 'grin') {
      const r = await api.scanGrin({ rewindHash: key, startHeight: c.startHeight, restoreMode: c.mode, ...(nonce !== undefined ? { restorePowNonce: nonce } : {}) });
      assertRestoreContext(context, api, wallet, grinRewindHash, false);
      if (r.code === 'SCAN_SYNCING') {
        await confirmGrinAcknowledgement(api, state.pin, state.caps, key, {
          mode: c.mode, startHeight: c.startHeight, backendIdentity: state.backendIdentity,
        });
      } else if (r.error || !r.data || !Array.isArray(r.data.outputs)) throw new Error('Grin scan admission was not acknowledged. Retry the retained restore choices.');
    } else {
      const r = await api.registerLws(bootstrap.userId, a, key, bytesToHex(wallet.keys[a].privateViewKey), c.startHeight, undefined, nonce, c.mode);
      assertRestoreContext(context, api, wallet, grinRewindHash, false);
      if (r.error || r.data?.success !== true || r.data.start_height !== c.startHeight) throw new Error(`${a.toUpperCase()} scan registration did not acknowledge the requested origin. Retry the retained restore choices.`);
    }
  }
  assertRestoreContext(context, api, wallet, grinRewindHash, false);
  state.admitted = true;
}

/** SCAN_SYNCING alone is not an ACK. The authenticated plan must confirm the
 * durable same-key origin written only after the upstream scanner acknowledged it. */
async function confirmGrinAcknowledgement(api: SmirkApi, pin: PinnedBackend, caps: BackendCapabilities, key: string,
  expected?: { mode: 'resume' | 'height'; startHeight: number; backendIdentity?: string | undefined }): Promise<void> {
  const mode = expected?.mode ?? 'resume';
  const result = await api.planWalletRestore({ selections: [{ asset: 'grin', mode, scan_key: key,
    ...(expected ? { start_height: expected.startHeight } : {}) }] });
  pin.assertCurrent();
  const r = result.data;
  if (result.error || !r || r.version !== 1 || r.height_unit !== 'block-index' || !r.backend_url
    || (expected?.backendIdentity !== undefined && r.backend_url !== expected.backendIdentity)
    || !Array.isArray(r.assets) || r.assets.length !== 1 || r.assets[0]?.asset !== 'grin') {
    throw new Error('Grin scan registration remains unconfirmed. Retry the retained choices.');
  }
  const row = r.assets[0];
  validatePlanRow(row, mode === 'height' ? { kind: 'height', startHeight: expected!.startHeight } : { kind: 'resume' }, caps);
  if (row.result !== 'permitted' || !validHeight(row.saved_start_height)
    || row.saved_start_height !== row.effective_start_height
    || (expected && row.saved_start_height !== expected.startHeight)) {
    throw new Error('Grin has not retained the acknowledged scan origin. Retry the retained choices.');
  }
}

export interface CreateScanOptions {
  /** Host session lifetime, checked before and after asynchronous work. */
  assertCurrent?: () => void;
  /** Public origins retained before any legacy scanner creation request. */
  startHeights?: Partial<Record<RestoreAsset, number>>;
  retainStartHeight?: (asset: RestoreAsset, height: number) => Promise<void>;
  /** Called after a legacy Grin scanner acknowledges an origin for this Create. */
  retainAcknowledgedGrinOrigin?: (height: number) => Promise<void>;
}
/** Explicit Create completion only, before caching the session. Planning-capable
 * servers retain a separate origin intent before upstream registration. Legacy
 * servers receive the same client-retained heights on every retry. */
export async function admitCreatedWalletScans(api: SmirkApi, wallet: UnlockedWallet,
  bootstrap: BootstrapAuthResult, grinRewindHash?: string, options: CreateScanOptions = {}): Promise<void> {
  if (bootstrap.creationRequested !== true || bootstrap.restorePending || !bootstrap.userId) {
    throw new Error('Scan creation requires the explicit Create onboarding flow. Imports must use restore admission.');
  }
  const pin = pinBackend(api);
  const assertCurrent = () => { pin.assertCurrent(); options.assertCurrent?.(); };
  assertCurrent();
  const caps = await capabilities(api, pin); assertCurrent();
  const selected = enabled(caps);
  // Mixed deployments preserve durable create origins for every legacy client.
  const planning = supportsRestorePlanning(caps, 'grin');
  const legacyHeights = { ...options.startHeights };
  if (!planning && selected.length) {
    if (!options.retainStartHeight) throw new Error('Legacy scan creation requires durable origin storage. Retry Create completion.');
    const missing = selected.filter(asset => legacyHeights[asset] === undefined);
    if (missing.length) {
      const tips = await api.getBlockchainHeights(); assertCurrent();
      for (const asset of missing) {
        const height = tips.data?.[asset];
        if (tips.error || !validHeight(height)) throw new Error(`Could not read the ${asset.toUpperCase()} creation height. Retry Create completion.`);
        await options.retainStartHeight(asset, height); assertCurrent();
        legacyHeights[asset] = height;
      }
    }
    for (const asset of selected) if (!validHeight(legacyHeights[asset])) throw new Error('Invalid retained creation origin.');
  }
  for (const asset of selected) {
    assertCurrent();
    const startHeight = planning ? undefined : legacyHeights[asset];
    let nonce: number | undefined;
    if (startHeight !== undefined && caps.restore?.pow_days_per_bit) {
      const tipResult = await api.getBlockchainHeights(); assertCurrent();
      const tip = tipResult.data?.[asset];
      if (tipResult.error || !validHeight(tip)) throw new Error(`Could not price the retained ${asset.toUpperCase()} creation origin.`);
      const key = asset === 'grin' ? grinRewindHash : wallet.addresses[asset];
      if (!key) throw new Error('Scan creation needs the unlocked wallet scan identity.');
      nonce = await solveRestorePow(asset, key, startHeight, requiredRestorePowBits(asset, startHeight, tip, caps.restore));
      assertCurrent();
    }
    if (asset === 'grin') {
      let acknowledgedStart = startHeight;
      if (!grinRewindHash) throw new Error('Grin creation needs the unlocked wallet scan identity.');
      const scan = await api.scanGrin({ rewindHash: grinRewindHash, ...(startHeight !== undefined ? { startHeight } : {}), ...(nonce !== undefined ? { restorePowNonce: nonce } : {}) });
      assertCurrent();
      const retainedOrigin = !planning && supportsGrinRetainedOrigin(caps);
      if (planning && scan.code === 'SCAN_SYNCING') {
        await confirmGrinAcknowledgement(api, pin, caps, grinRewindHash); assertCurrent();
      } else if (!(retainedOrigin && scan.code === 'SCAN_SYNCING')
        && (scan.error || !scan.data || !Array.isArray(scan.data.outputs))) {
        throw new Error('Grin did not acknowledge the new wallet scan. Retry Create completion.');
      }
      if (retainedOrigin && (scan.code === 'SCAN_SYNCING' || options.retainAcknowledgedGrinOrigin)) {
        const origin = await retainedGrinOrigin(api, pin, grinRewindHash, false); assertCurrent();
        if (startHeight === undefined || origin.startHeight > startHeight) {
          throw new Error('Grin has not retained the acknowledged creation origin. Retry Create completion.');
        }
        acknowledgedStart = origin.startHeight;
      }
      // Earlier outputs from a legacy response without origin evidence mean
      // this account was not known to be fresh. Keep its ordinary coverage.
      const verifiedHeight = acknowledgedStart;
      if (verifiedHeight !== undefined &&
          (retainedOrigin || !scan.data?.outputs?.some(output => output.height < verifiedHeight))) {
        await options.retainAcknowledgedGrinOrigin?.(verifiedHeight);
        assertCurrent();
      }
    } else {
      const viewKey = bytesToHex(wallet.keys[asset].privateViewKey);
      const registration = await api.registerLws(bootstrap.userId, asset, wallet.addresses[asset], viewKey, startHeight, undefined, nonce);
      assertCurrent();
      if (registration.error || registration.data?.success !== true
        || (planning && !validHeight(registration.data.start_height))) throw new Error(`${asset.toUpperCase()} did not acknowledge scan creation. Retry Create completion.`);
      const observed = await api.getLwsBalance(asset, wallet.addresses[asset], viewKey);
      assertCurrent();
      if (observed.error || !observed.data || !validHeight(observed.data.start_height)
        || (planning && observed.data.start_height !== registration.data.start_height)
        || (startHeight !== undefined && observed.data.start_height > startHeight)) throw new Error(`${asset.toUpperCase()} new scan origin could not be confirmed. Retry Create completion.`);
    }
  }
}
