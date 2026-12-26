import type { NativePrivacyAsset } from '../swaps/basicswap/chain-pair';
import { assertOrdinaryLedgerBudget } from './spend-ledger-backup';
import { encodeSpendLedgerBackup, decodeSpendLedgerBackup } from './spend-ledger-backup';
/** Wallet-wide WOW admission, ordinary operation production, and encrypted recovery state. */
import { assertNativeFollowerWowFundingBinding, associateNativeFollowerWowFundingOperation, type NativeFollowerWowFundingBinding, type NativeFollowerWowFundingPhase } from '../swaps/basicswap/protocol-bridge-host';
import { followerWowSourceOutputs, selectFollowerWowInputs, buildFollowerWowPlan, normalizeFollowerWowDecoys } from './wow-follower-plan';
import { fetchDecoyRings } from '../decoy-ring';
import { verifyWowOrdinaryInclusion, verifyPrivacyOrdinaryInclusion } from './wow-ordinary-inclusion';
import { verifyWowOrdinaryConflict, verifyPrivacyOrdinaryConflict } from './wow-ordinary-conflict';
import type { NativeFollowerBackupBundle } from '../swaps/basicswap/follower-backup';
import type { LwsUnspent, LwsRandomOuts } from '../chain/types';
import { WalletKeystore, type UnlockedWallet, type WalletWowLedgerCodec, type PortableFollowerRestoreRef } from '../keystore';
import { ChromeLocalStorage, InMemoryStorage, type PlatformStorage, type StoragePresence } from '../state/platform';
import { WALLET_SPEND_PROFILE_LOCK } from './utxo-spend-ledger';
import type { LwsChainProvider } from '../chain/provider';
import type { BoundedReadOptions } from '../api/client';
import { ownOrdinaryXmrDecoyRead } from '../api/ordinary-xmr-decoy-read';
import { chainProviders, lwsProviderGeneration } from '../chain/registry';
import { smirkBackendBinding } from '../chain/smirk-backend';
import { api } from '../api';
import { BACKEND_CONFIG_KEY, readBackendConfig, readEffectiveBackendConfig } from '../api/backend-config';
import { canonicalJson } from '../state/session-state';
import { ed25519 } from '@noble/curves/ed25519';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { monero, walletWowSpend, walletPrivacySpend, walletWasmArtifactDigest } from '@smirk/wasm';
import { wowAddress, wowSubaddress, xmrAddress, xmrSubaddress } from '../address';
import { keccak_256 } from '@noble/hashes/sha3';
import { generateMnemonicPhrase } from '../hd';
import { applyBackendConfig, writeBackendConfig } from '../api/backend-config';
import { assertAdmittedSendOwner, preparedSend, submitControlled, type AdmittedSend } from './send-broadcast-checkpoint';
import { WOW_LEDGER_QUALIFICATION_BUILD } from './wow-spend-ledger-qualification';
import { WOW_SPEND_LEDGER_INSTALLATION_ENABLED } from './wow-spend-ledger-policy';
export { WOW_SPEND_LEDGER_INSTALLATION_ENABLED } from './wow-spend-ledger-policy';
import { WOW_ORDINARY_SEND_QUALIFICATION_BRIDGE } from './wow-ordinary-send-qualification-bridge';
import { privacyLedgerAsset, privacyRecordAsset, privacyAssetHeader, privacySpendKind, wowLedgerFail as fail, wowLedgerDigest, wowLedgerAad, validateWowLedgerEnvelope, WowLedgerRefusal, OrdinaryPrivacyQueryRefusal,
  validateWowSpendPlan, validateWowLedgerSnapshot, wowSpendPlanDigest, wowSpendContext, validateWowNativeSummary, transitionWowSpendRecord,
  WOW_SPEND_ALGORITHM32, WOW_LEDGER_MAX_OPERATIONS, WOW_LEDGER_MAX_INPUTS, WOW_LEDGER_MAX_PREPARATION, WOW_LEDGER_MAX_WIRE,
  assertWowBroadcastTransition, appendWowBroadcastIntent, settleWowBroadcastIntent, wowRetryAnchor, wowRetryDigest,
  validateWowFollowerPurpose, allWowLedgerRows, archiveWowLedgerRows, wowHistoryEligible, wowReleasedUnsigned, type WowFollowerPurpose,
  type WowSpendPlan, type WowSpendRecord, type WowRoutingAuthority, type WalletWowLedgerEnvelope, type WalletWowLedgerSnapshot } from './wow-spend-ledger-record';

export const WOW_LEDGER_DB = 'smirk-wallet-wow-spend-ledger-v1';
export const privacyLedgerDatabase=(asset:NativePrivacyAsset):string=>`smirk-wallet-${privacyLedgerAsset(asset)}-spend-ledger-v1`;
export const privacyLedgerLatchKey=(fingerprint:string,asset:NativePrivacyAsset):string=>`smirk_${privacyLedgerAsset(asset)}_spend_required_v1:${fingerprint}`;
const STORE = 'wallets';
export const wowLedgerLatchKey = (fingerprint: string): string => privacyLedgerLatchKey(fingerprint,'wow');
const requiredProfiles = new Set<string>();
const randomId = (): string => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
const digestEnvelope = (value: WalletWowLedgerEnvelope): string => wowLedgerDigest(concatBytes(
  wowLedgerAad(value),
  value.ciphertext,
));
const equalEnvelope = (a: WalletWowLedgerEnvelope | null, b: WalletWowLedgerEnvelope | null): boolean =>
  a === null || b === null ? a === b : digestEnvelope(a) === digestEnvelope(b);

interface Marker { schema: 1; fingerprint: string; namespace: string; genesis: string; state: 'Installing' | 'Enrolled' }
function marker(value: unknown, codec: WalletWowLedgerCodec): Marker {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return fail('enrollment_schema');
  const v = value as Record<string, unknown>, fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).length !== 5 || ['schema', 'fingerprint', 'namespace', 'genesis', 'state'].some(key => !fields[key] || !Object.hasOwn(fields[key]!, 'value'))
    || v.schema !== 1 || v.fingerprint !== codec.fingerprint || v.namespace !== codec.namespace
    || typeof v.genesis !== 'string' || !/^[0-9a-f]{64}$/.test(v.genesis) || !/[1-9a-f]/.test(v.genesis)
    || !['Installing', 'Enrolled'].includes(String(v.state))) return fail('enrollment_schema');
  return { schema: 1, fingerprint: codec.fingerprint, namespace: codec.namespace, genesis: v.genesis, state: v.state as Marker['state'] };
}
function storageAuthority(storage: PlatformStorage): 'persistent' | 'memory' {
  if (Object.getPrototypeOf(storage) === ChromeLocalStorage.prototype) return 'persistent';
  if (Object.getPrototypeOf(storage) === InMemoryStorage.prototype) return 'memory';
  return fail('storage_authority_required');
}
async function presence(storage: PlatformStorage, key: string): Promise<StoragePresence> {
  if (typeof storage.readPresence !== 'function') return fail('enrollment_unknown');
  let value: unknown;
  try { value = await storage.readPresence(key); } catch { return fail('enrollment_unknown'); }
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return fail('enrollment_unknown');
  const fields = Object.getOwnPropertyDescriptors(value), p = value as Record<string, unknown>;
  if (!fields.present || !Object.hasOwn(fields.present, 'value')) return fail('enrollment_unknown');
  if (p.present === false && Reflect.ownKeys(fields).length === 1) return { present: false };
  if (p.present === true && Reflect.ownKeys(fields).length === 2 && fields.value && Object.hasOwn(fields.value, 'value')) return { present: true, value: p.value };
  return fail('enrollment_unknown');
}
interface LockLease { close(): Promise<void> }
async function lock(name: string, mode: 'shared' | 'exclusive', signal: AbortSignal): Promise<LockLease> {
  const locks = globalThis.navigator?.locks;
  if (!locks || typeof locks.request !== 'function') return fail('web_locks_required');
  if (signal.aborted) return fail('wallet_changed');
  let release!: () => void, yes!: () => void, no!: (error: unknown) => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const acquired = new Promise<void>((resolve, reject) => { yes = resolve; no = reject; });
  let pending: Promise<void>;
  try {
    pending = locks.request<void>(name, { mode, signal }, async grant => {
      if (!grant) return fail('lock_unavailable');
      yes(); await held;
    });
  } catch { return fail('lock_unavailable'); }
  void pending.catch(no);
  await acquired;
  // The acquired callback owns the lock until its actual terminal promise settles.
  if (signal.aborted) { release(); await pending; return fail('wallet_changed'); }
  let closing: Promise<void> | undefined;
  return { close: () => closing ??= (async () => { release(); await pending; })() };
}
const DB_ERRORS = new Set(['AbortError', 'ConstraintError', 'DataError', 'InvalidStateError', 'NotFoundError', 'QuotaExceededError', 'ReadOnlyError', 'SecurityError', 'TransactionInactiveError', 'UnknownError', 'VersionError', 'TimeoutError']);
function databaseCause(prefix: string, error: unknown): string {
  const name = error && typeof error === 'object' ? (error as { name?: unknown }).name : undefined;
  return typeof name === 'string' && DB_ERRORS.has(name) ? `${prefix}:${name}` : prefix;
}
class Database {
  private pending = new Set<Promise<unknown>>();
  private closing: Promise<void> | undefined;
  private constructor(private db: IDBDatabase) {}
  /** An absence probe aborts creation and waits for the request's terminal event. */
  static open(signal: AbortSignal, create = false,asset:NativePrivacyAsset='wow'): Promise<Database | null> {
    if (!globalThis.indexedDB) return Promise.reject(new WowLedgerRefusal('indexeddb_required'));
    if (signal.aborted) return Promise.reject(new WowLedgerRefusal('wallet_changed'));
    return new Promise((resolve, reject) => {
      let request: IDBOpenDBRequest, absent = false, cause: string | undefined;
      try { request = create ? indexedDB.open(privacyLedgerDatabase(asset), 1) : indexedDB.open(privacyLedgerDatabase(asset)); }
      catch (error) { reject(new WowLedgerRefusal(databaseCause('database_open', error))); return; }
      // A blocked/timed-out request cannot be canceled. Retain both locks until it terminates.
      const abort = () => { cause ??= 'database_open_revoked'; try { request.transaction?.abort(); } catch { /* Terminal event still owns cleanup. */ } };
      const timer = setTimeout(() => { cause ??= 'database_open_timeout'; abort(); }, 10000);
      const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); };
      signal.addEventListener('abort', abort, { once: true });
      request.onblocked = () => { cause ??= 'database_blocked'; };
      request.onupgradeneeded = event => {
        if (!create) absent = event.oldVersion === 0;
        if (!create || cause || signal.aborted) { request.transaction?.abort(); return; }
        if (event.oldVersion !== 0) { cause = 'database_schema'; request.transaction?.abort(); return; }
        request.result.createObjectStore(STORE);
      };
      request.onerror = () => {
        finish();
        if (absent && request.error?.name === 'AbortError' && !cause && !signal.aborted) resolve(null);
        else reject(new WowLedgerRefusal(cause ?? databaseCause('database_open', request.error)));
      };
      request.onsuccess = () => {
        finish(); const db = request.result;
        if (cause || signal.aborted) { db.close(); reject(new WowLedgerRefusal(cause ?? 'database_open_revoked')); return; }
        if (db.version !== 1 || db.objectStoreNames.length !== 1 || !db.objectStoreNames.contains(STORE)) {
          db.close(); reject(new WowLedgerRefusal('database_schema')); return;
        }
        db.onversionchange = () => db.close();
        resolve(new Database(db));
      };
      if (signal.aborted) abort();
    });
  }
  private track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work); void work.finally(() => this.pending.delete(work)).catch(() => {}); return work;
  }
  read(namespace: string, onPresent?: () => void): Promise<WalletWowLedgerEnvelope | null> {
    if (this.closing) return Promise.reject(new WowLedgerRefusal('database_closed'));
    return this.track(new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try { tx = this.db.transaction(STORE, 'readonly'); }
      catch (error) { reject(new WowLedgerRefusal(databaseCause('database_read', error))); return; }
      let value: unknown, key: IDBValidKey | undefined, cause: string | undefined;
      tx.onerror = event => { cause ??= databaseCause('database_read', (event.target as IDBRequest | null)?.error ?? tx.error); };
      tx.onabort = () => reject(new WowLedgerRefusal(cause ?? databaseCause('database_read', tx.error)));
      tx.oncomplete = () => {
        if (cause) { reject(new WowLedgerRefusal(cause)); return; }
        try {
          if (key === undefined && value !== undefined || key !== undefined && key !== namespace) return fail('database_presence_inconsistent');
          if (key !== undefined) onPresent?.();
          resolve(key === undefined ? null : validateWowLedgerEnvelope(value, namespace));
        }
        catch (error) { reject(error); }
      };
      try {
        const store = tx.objectStore(STORE), request = store.get(namespace), presence = store.getKey(namespace);
        request.onsuccess = () => { value = request.result; };
        presence.onsuccess = () => { key = presence.result; };
      }
      catch (error) { cause = databaseCause('database_read', error); tx.abort(); }
    }));
  }
  compareReplace(namespace: string, expected: WalletWowLedgerEnvelope | null, next: WalletWowLedgerEnvelope): Promise<void> {
    if (this.closing) return Promise.reject(new WowLedgerRefusal('database_closed'));
    return this.track(new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try { tx = this.db.transaction(STORE, 'readwrite', { durability: 'strict' }); }
      catch (error) { reject(new WowLedgerRefusal(databaseCause('strict_durability_required', error))); return; }
      let cause: string | undefined;
      tx.onerror = event => { cause ??= databaseCause('database_write_unknown', (event.target as IDBRequest | null)?.error ?? tx.error); };
      tx.onabort = () => reject(new WowLedgerRefusal(cause ?? databaseCause('database_write_unknown', tx.error)));
      tx.oncomplete = () => cause ? reject(new WowLedgerRefusal(cause)) : resolve();
      try {
        if (tx.durability !== 'strict') { cause = 'strict_durability_required'; tx.abort(); return; }
        const store = tx.objectStore(STORE), request = store.get(namespace), presence = store.getKey(namespace);
        let valueDone = false, keyDone = false;
        const replace = () => {
          if (!valueDone || !keyDone) return;
          try {
            if (presence.result === undefined && request.result !== undefined || presence.result !== undefined && presence.result !== namespace) { cause = 'database_presence_inconsistent'; tx.abort(); return; }
            const actual = presence.result === undefined ? null : validateWowLedgerEnvelope(request.result, namespace);
            if (!equalEnvelope(actual, expected)) { cause = 'revision_conflict'; tx.abort(); return; }
            store.put(next, namespace);
          } catch (error) { cause = databaseCause('database_write_unknown', error); tx.abort(); }
        };
        request.onsuccess = () => { valueDone = true; replace(); };
        presence.onsuccess = () => { keyDone = true; replace(); };
      } catch (error) { cause = databaseCause('database_write_unknown', error); tx.abort(); }
    }));
  }
  /** Pristine target only. The inventory and insertion share one strict transaction. */
  createPortableFollower(envelope: WalletWowLedgerEnvelope, current: () => void): Promise<void> {
    if (this.closing) return Promise.reject(new WowLedgerRefusal('database_closed'));
    return this.track(new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try { current(); tx = this.db.transaction(STORE, 'readwrite', { durability: 'strict' }); }
      catch (error) { reject(new WowLedgerRefusal(databaseCause('database_write_unknown', error))); return; }
      let failure: unknown;
      const abort = (error: unknown) => { failure ??= error; try { tx.abort(); } catch { /* Terminal event owns the result. */ } };
      tx.onerror = event => { failure ??= new WowLedgerRefusal(databaseCause('database_write_unknown', (event.target as IDBRequest | null)?.error ?? tx.error)); };
      tx.onabort = () => reject(failure ?? new WowLedgerRefusal(databaseCause('database_write_unknown', tx.error)));
      tx.oncomplete = () => {
        try { if (failure) throw failure; current(); resolve(); }
        catch (error) { reject(error); }
      };
      try {
        if (tx.durability !== 'strict') return abort(new WowLedgerRefusal('strict_durability_required'));
        const store = tx.objectStore(STORE);
        if (store.keyPath !== null || store.autoIncrement || store.indexNames.length) return abort(new WowLedgerRefusal('database_schema'));
        const count = store.count();
        count.onsuccess = () => {
          try {
            current();
            if (count.result !== 0) return abort(new WowLedgerRefusal('ledger_occupied'));
            store.add(envelope, envelope.namespace);
          } catch (error) { abort(error); }
        };
      } catch (error) { abort(error); }
    }));
  }
  onlyNamespace(namespace: string): Promise<void> {
    if (this.closing) return Promise.reject(new WowLedgerRefusal('database_closed'));
    return this.track(new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE, 'readonly'), request = tx.objectStore(STORE).openKeyCursor();
      let count = 0, invalid = false;
      tx.onabort = () => reject(new WowLedgerRefusal('qualification_inventory'));
      tx.onerror = () => {};
      tx.oncomplete = () => count === 1 && !invalid ? resolve() : reject(new WowLedgerRefusal('qualification_inventory'));
      request.onsuccess = () => {
        const cursor = request.result; if (!cursor) return;
        if (++count > 1 || cursor.key !== namespace) { invalid = true; tx.abort(); return; }
        cursor.continue();
      };
    }));
  }
  close(): Promise<void> {
    return this.closing ??= (async () => { await Promise.allSettled([...this.pending]); this.db.close(); })();
  }
}

/** Internal follower import. It preserves every authenticated reservation and attempt. */
export async function restorePortableFollowerWow(ref: PortableFollowerRestoreRef, signal: AbortSignal): Promise<void> {
  const custody = WalletKeystore.claimPortableFollowerRestore(ref, 'wow');
  const current = () => {
    custody.current();
    if (!(signal instanceof AbortSignal) || signal.aborted) return fail('wallet_changed');
  };
  current();
  const row = custody.bundle.wow.ledger, latch = custody.bundle.wow.latch;
  const envelope = validateWowLedgerEnvelope(decodeSpendLedgerBackup(row), row.namespace);
  if (storageAuthority(custody.storage) !== 'persistent') return fail('persistent_storage_required');
  const key = wowLedgerLatchKey(custody.bundle.fingerprint), before = await presence(custody.storage, key);
  current(); if (before.present) return fail('ledger_occupied');
  const database = await Database.open(signal, true);
  if (!database) return fail('database_open');
  try {
    await database.createPortableFollower(envelope, current); current();
    await database.onlyNamespace(row.namespace); current();
    const back = await database.read(row.namespace); current();
    if (!back || !equalEnvelope(back, envelope)) return fail('ledger_readback');
    const again = await presence(custody.storage, key); current();
    if (again.present) return fail('ledger_occupied');
    await custody.storage.set(key, latch); current();
    const confirmed = await presence(custody.storage, key); current();
    if (!confirmed.present || canonicalJson(confirmed.value) !== canonicalJson(latch)) return fail('latch_readback');
    requiredProfiles.add(key);
  } finally { await database.close(); }
}

async function retireAdmission(unsubscribe: () => void, database: Database | null, wallet: LockLease | undefined, profile: LockLease): Promise<void> {
  let cause: string | undefined;
  try { unsubscribe(); } catch { cause = 'observer_retirement_failed'; }
  try { await database?.close(); } catch { cause ??= 'database_retirement_failed'; }
  try { await wallet?.close(); } catch { cause ??= 'wallet_lock_retirement_failed'; }
  try { await profile.close(); } catch { cause ??= 'profile_lock_retirement_failed'; }
  if (cause) return fail(cause);
}
export interface WowSpendAdmission {
  readonly asset: NativePrivacyAsset;
  readonly mode: 'legacy' | 'ledger';
  readonly walletFingerprint: string;
  assertCurrent(): void;
  assertLegacySpend(): void;
  excludedKeyImages(): ReadonlySet<string>;
  close(): Promise<void>;
}
/** Enables ordinary ledger operations; enrollment and each send still require owner consent. */
const WOW_ORDINARY_OPERATION_PRODUCER_ENABLED = true;
export interface WowSpendOperationRef { readonly type: 'wow-spend-operation'; readonly operation32: string }
export interface WowSpendOperationSummary {
  readonly operation32: string; readonly planDigest32: string; readonly phase: WowSpendRecord['phase'];
  readonly feeAtoms?: string; readonly txid32?: string; readonly wireDigest32?: string; readonly preparationDigest32?: string;
}
/** Public details from an authenticated wallet ledger. No recipe, wire, key image or authority is exposed. */
export interface WowOrdinaryRecoverySummary {
  readonly operation32: string; readonly planDigest32: string;
  readonly kind: 'OrdinaryWow' | 'ControlledWow' | 'OrdinaryXmr' | 'ControlledXmr'; readonly phase: WowSpendRecord['phase'];
  readonly recipient: string; readonly amountAtomic: string; readonly maxFeeAtomic: string; readonly feeAtomic: string | null;
  readonly transaction32: string | null; readonly attempt: 'none' | 'intent' | 'submitted' | 'unknown' | 'confirmed' | 'conflict';
}
export interface WowSignedBroadcastSummary {
  readonly operation32: string; readonly attempt32: string | null; readonly txid32: string;
  readonly wireDigest32: string; readonly state: 'unattempted' | 'submitted' | 'unknown';
}
interface OperationSession {
  listOutputs: LwsChainProvider['listOutputs']; getRandomOutputs: LwsChainProvider['getRandomOutputs']; getHistory: LwsChainProvider['getHistory'];
  followerBindings: Map<string, { binding: NativeFollowerWowFundingBinding; reference: WowSpendOperationRef }>;
  controlledBindings: Map<string, AdmittedSend>;
  provider: LwsChainProvider; broadcast: LwsChainProvider['broadcast']; signal: AbortSignal; deadline: number; monotonicDeadline: number;
  gate: WalletWowSpendGate; wallet: UnlockedWallet; codec: WalletWowLedgerCodec; database: Database;
  snapshot: WalletWowLedgerSnapshot; envelope: WalletWowLedgerEnvelope; admission: WowSpendAdmission;
  current(): void; reviewNeedsRenewal(): boolean; reviewBinding: readonly unknown[];
  authority(revision: number, prior?: WowRoutingAuthority): WowRoutingAuthority; excluded: Set<string>;
  tasks: Set<Promise<unknown>>; confirmedOrdinary: Set<string>; busy: boolean; poisoned: boolean; rotated: boolean;
}
const sessions = new WeakMap<WowSpendAdmission, OperationSession>();
const operationRefs = new WeakMap<WowSpendOperationRef, { session: OperationSession; id: string }>();
const controlledRefs = new WeakMap<WowSpendOperationRef, AdmittedSend>();
const controlledClaims = new WeakMap<AdmittedSend, { session: OperationSession; reference: WowSpendOperationRef | null; state: 'query' | 'reserved' | 'refused' }>();
const controlledQueryPermit = Symbol('controlled-wow-query');
const makerOrderPermit = Symbol('xmr-maker-order');
function xmrMakerOperationId(fingerprint: string, orderId: string): string {
  if (!/^[0-9a-f]{32}$/.test(orderId)) return fail('operation_identity');
  return wowLedgerDigest(new TextEncoder().encode(`Smirk/eigenswap/maker/xmr/v1\0${fingerprint}\0${orderId}`));
}
function operationSummary(row: WowSpendRecord): WowSpendOperationSummary {
  return Object.freeze({ operation32: row.id32, planDigest32: row.planDigest32, phase: row.phase,
    ...(row.preparation ? { feeAtoms: row.preparation.feeAtoms, preparationDigest32: row.preparation.digest32 } : {}),
    ...(row.signed ? { txid32: row.signed.txid, wireDigest32: row.signed.wireDigest32 } : {}) });
}
function operationRef(session: OperationSession, id: string): WowSpendOperationRef {
  const ref = Object.freeze({ type: 'wow-spend-operation' as const, operation32: id }); operationRefs.set(ref, { session, id }); return ref;
}
function operationRow(session: OperationSession, ref: WowSpendOperationRef): WowSpendRecord {
  const bound = operationRefs.get(ref);
  if (!bound || bound.session !== session) return fail('operation_reference_required');
  const row = allWowLedgerRows(session.snapshot).find(row => row.id32 === bound.id);
  if (!row || ![privacySpendKind(session.gate.asset,'Ordinary'),privacySpendKind(session.gate.asset,'Controlled'),privacySpendKind(session.gate.asset,'Follower')].includes(row.kind)) return fail('operation_missing'); return row;
}
function ordinaryOperationRow(session: OperationSession, reference: WowSpendOperationRef): WowSpendRecord {
  const row = operationRow(session, reference); if (row.kind !== privacySpendKind(row.plan.asset,'Ordinary') && row.kind !== privacySpendKind(row.plan.asset,'Controlled')) return fail('follower_binding_required'); return row;
}
function assertNoUnresolvedOrdinary(session: OperationSession): void {
  session.current();
  if (session.snapshot.operations.some(row => row.kind !== privacySpendKind(row.plan.asset,'Follower') && row.phase !== 'ReleasedBeforePreparation' && row.phase !== 'ReleasedBeforeSigning'
    && (row.phase !== 'Signed' || !row.signed?.attempts.some(attempt => attempt.state === 'submitted') && row.retry?.state !== 'submitted' && !session.confirmedOrdinary?.has(row.id32)))) return fail('ordinary_operation_unresolved');
}
function assertControlledWow(session: OperationSession, admitted: AdmittedSend, recipient: string, amount: string, sweep: boolean): AdmittedSend {
  const owned = assertAdmittedSendOwner(admitted), context = owned.context;
  session.current();
  if (context.asset !== session.gate.asset || context.walletFingerprint !== session.wallet.fingerprint
    || context.sourceAddress !== session.wallet.addresses[session.gate.asset] || context.destination !== recipient
    || context.requestedAmountAtomic !== amount || context.sweep !== sweep
    || context.backendUrl !== api.getBaseUrl()) return fail('controlled_binding_changed');
  return owned;
}
function assertControlledReference(session: OperationSession, admitted: AdmittedSend, reference: WowSpendOperationRef): void {
  const claim = controlledClaims.get(admitted);
  if (!claim || claim.session !== session || claim.state !== 'reserved' || claim.reference !== reference || controlledRefs.get(reference) !== admitted)
    return fail('controlled_reference_required');
}
export interface WowOwnedOperationView extends WowSpendOperationSummary {
  readonly kind: WowSpendRecord['kind']; readonly purpose: WowFollowerPurpose | null;
  readonly walletFingerprint: string; readonly namespace32: string; readonly genesis32: string; readonly ledgerRevision: number;
  readonly recipient: Readonly<{ address: string; amount: string }>; readonly feeRate: string; readonly feeMask: string; readonly maxFee: string;
  readonly authority: Readonly<WowRoutingAuthority>; readonly attempts: readonly Readonly<{ id32: string; state: 'intent' | 'submitted' | 'unknown'; wireDigest32: string }>[];
}
/** Facts from actual private ownership. The returned values confer no operation grant. */
export function assertOwnedOperation(wallet: UnlockedWallet, admission: WowSpendAdmission, reference: WowSpendOperationRef): Readonly<WowOwnedOperationView> {
  assertWowSpendAdmission(admission, wallet); const session = sessions.get(admission);
  if (!session || session.wallet !== wallet || session.gate !== WalletKeystore.privacySpendGateFor(wallet,session.gate.asset) || admission.mode !== 'ledger') return fail('operation_reference_required');
  session.current(); const row = operationRow(session, reference);
  const result = Object.freeze({ ...operationSummary(row), kind: row.kind, purpose: row.purpose ? Object.freeze({ ...row.purpose }) : null,
    walletFingerprint: wallet.fingerprint, namespace32: session.snapshot.namespace, genesis32: session.snapshot.genesis, ledgerRevision: session.snapshot.revision,
    recipient: Object.freeze({ ...row.plan.recipient }), feeRate: row.plan.feeRate, feeMask: row.plan.feeMask, maxFee: row.plan.maxFee,
    authority: Object.freeze(session.authority(session.snapshot.revision)), attempts: Object.freeze((row.signed?.attempts ?? []).map(attempt => Object.freeze({ id32: attempt.id32, state: attempt.state, wireDigest32: attempt.wireDigest32 }))) });
  session.current(); return result;
}
function followerFacts(session: OperationSession, binding: NativeFollowerWowFundingBinding, reference: WowSpendOperationRef | null, phase: NativeFollowerWowFundingPhase) {
  session.current(); const facts = assertNativeFollowerWowFundingBinding(binding, session.wallet, session.admission, reference, phase);
  session.current();
  if (facts.signal.aborted || !Number.isSafeInteger(facts.deadline) || !Number.isFinite(facts.monotonicDeadline)
    || Date.now() >= facts.deadline || performance.now() >= facts.monotonicDeadline) return fail('follower_lifetime');
  return facts;
}
function followerRow(session: OperationSession, row: WowSpendRecord, phase: NativeFollowerWowFundingPhase) {
  if (row.kind !== privacySpendKind(row.plan.asset,'Follower')) return undefined;
  const saved = session.followerBindings.get(row.id32); if (!saved || !row.purpose) return fail('follower_binding_required');
  const facts = followerFacts(session, saved.binding, saved.reference, phase);
  if (canonicalJson(validateWowFollowerPurpose({ ...facts.purpose, queryDigest32: row.purpose.queryDigest32 })) !== canonicalJson(row.purpose)
    || row.plan.recipient.address !== facts.target.address || row.plan.recipient.amount !== facts.target.amount
    || row.plan.maxFee !== facts.target.maxFee || BigInt(row.plan.feeRate) * 1000n > BigInt(facts.target.feeRateCeiling)) return fail('follower_purpose_changed');
  return facts;
}
function requireFollowerReference(session: OperationSession, row: WowSpendRecord, reference: WowSpendOperationRef, binding: NativeFollowerWowFundingBinding, phase: NativeFollowerWowFundingPhase): void {
  const saved = session.followerBindings.get(row.id32);
  if (row.kind !== privacySpendKind(row.plan.asset,'Follower') || !saved || saved.binding !== binding || saved.reference !== reference) return fail('follower_binding_required');
  followerRow(session, row, phase);
}
/** A bounded request is not retired merely because its response promise settled. */
function ownWowBoundedIo(session: Pick<OperationSession, 'tasks'>) {
  let release!: () => void;
  const ownership = new Promise<void>(resolve => { release = resolve; });
  session.tasks.add(ownership);
  const terminals = new Set<Promise<void>>();
  return {
    trackTerminal(terminal: Promise<void>) { terminals.add(terminal); void terminal.catch(() => {}); },
    async finish(invoked: boolean): Promise<unknown[]> {
      if (invoked && terminals.size === 0) return [new WowLedgerRefusal('io_terminal_unobserved')];
      const cleanup = (await Promise.allSettled([...terminals])).filter((value): value is PromiseRejectedResult => value.status === 'rejected').map(value => value.reason);
      // Missing or rejected terminal evidence keeps the obligation and real owner locks.
      // Only physical context retirement can settle an unobserved I/O owner.
      if (!cleanup.length) { release(); session.tasks.delete(ownership); }
      return cleanup;
    },
  };
}
async function followerQuery(session: OperationSession, binding: NativeFollowerWowFundingBinding, kind: 'outputs' | 'decoys', viewKeyHex: string, count: number): Promise<LwsUnspent | LwsRandomOuts> {
  const facts = followerFacts(session, binding, null, 'query');
  // Monero decoy sampling (15 random outs per input plus one) routinely takes longer than 10 s on the LWS;
  // the ordinary send path already allows 30 s for it. A swap deposit hit the 10 s cap live (499 at 10.9 s).
  const ownedXmrDecoys = kind === 'decoys' && session.gate.asset === 'xmr' && api.getWalletApiStyle() === 'namespaced';
  const timeoutMs = Math.min(ownedXmrDecoys ? 30000 : 10000, session.deadline - Date.now(), session.monotonicDeadline - performance.now(), facts.deadline - Date.now(), facts.monotonicDeadline - performance.now());
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return fail('follower_lifetime');
  const io = ownWowBoundedIo(session); let invoked = false;
  const options: BoundedReadOptions = { signal: AbortSignal.any([session.signal, facts.signal]), timeoutMs, maxResponseBytes: 1024 * 1024,
    assertCurrent: () => { followerFacts(session, binding, null, 'query'); }, trackTerminal: io.trackTerminal };
  if (ownedXmrDecoys) ownOrdinaryXmrDecoyRead(options);
  let result: Awaited<ReturnType<LwsChainProvider['listOutputs']>> | Awaited<ReturnType<LwsChainProvider['getRandomOutputs']>> | undefined;
  let caught = false, primary: unknown;
  try {
    followerFacts(session, binding, null, 'query');
    invoked = true;
    result = kind === 'outputs'
      ? await session.listOutputs.call(session.provider, session.wallet.addresses[session.gate.asset], viewKeyHex, options)
      : await session.getRandomOutputs.call(session.provider, count, options);
    followerFacts(session, binding, null, 'query');
  } catch (error) { caught = true; primary = error; }
  const cleanup = await io.finish(invoked);
  if (caught) { if (cleanup.length) throw new AggregateError([primary, ...cleanup], 'Follower query failed with cleanup refusal.'); throw primary; }
  if (cleanup.length) throw new AggregateError(cleanup, 'Follower query cleanup refused.');
  followerFacts(session, binding, null, 'query');
  if (!result || result.error || !result.data) return fail('follower_query_unavailable');
  return result.data;
}
async function ordinaryQuery(session: OperationSession, kind: 'outputs' | 'decoys', viewKeyHex: string, count: number): Promise<LwsUnspent | LwsRandomOuts> {
  session.current();
  // Decoy sampling shares the session deadline with the rest of the operation.
  const ownedXmrDecoys = kind === 'decoys' && session.gate.asset === 'xmr' && api.getWalletApiStyle() === 'namespaced';
  const timeoutMs = Math.min(ownedXmrDecoys ? 30000 : 10000, session.deadline - Date.now(), session.monotonicDeadline - performance.now());
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return fail('operation_lifetime_or_module_changed');
  const io = ownWowBoundedIo(session); let invoked = false;
  const options: BoundedReadOptions = { signal: session.signal, timeoutMs, maxResponseBytes: 1024 * 1024,
    assertCurrent: session.current, trackTerminal: io.trackTerminal };
  if (ownedXmrDecoys) ownOrdinaryXmrDecoyRead(options);
  let result: Awaited<ReturnType<LwsChainProvider['listOutputs']>> | Awaited<ReturnType<LwsChainProvider['getRandomOutputs']>> | undefined;
  let caught = false, primary: unknown;
  try {
    session.current(); invoked = true;
    result = kind === 'outputs'
      ? await session.listOutputs.call(session.provider, session.wallet.addresses[session.gate.asset], viewKeyHex, options)
      : await session.getRandomOutputs.call(session.provider, count, options);
    session.current();
  } catch (error) { caught = true; primary = error; }
  const cleanup = await io.finish(invoked);
  if (caught) { if (cleanup.length) throw new AggregateError([primary, ...cleanup], 'WOW ordinary query failed with cleanup refusal.'); throw primary; }
  if (cleanup.length) throw new AggregateError(cleanup, 'WOW ordinary query cleanup refused.');
  session.current();
  if (!result || result.error || !result.data) throw new OrdinaryPrivacyQueryRefusal(session.gate.asset, kind, result);
  return result.data;
}
function ordinaryFee(inputCount: number, source: LwsUnspent): bigint {
  if (!Number.isSafeInteger(inputCount) || inputCount < 1 || inputCount > WOW_LEDGER_MAX_INPUTS) return fail('operation_capacity');
  let value: unknown;
  try { value = JSON.parse(monero.estimateFee(inputCount, 2, BigInt(source.per_byte_fee), BigInt(source.fee_mask))); }
  catch { return fail('ordinary_fee_unavailable'); }
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 || (value as { success?: unknown }).success !== true
    || !Number.isSafeInteger((value as { data?: unknown }).data) || (value as { data: number }).data <= 0) return fail('ordinary_fee_unavailable');
  return BigInt((value as { data: number }).data);
}
/** The decoy ring is sampled again on a new lease. Bind every payment and real-input field. */
function ordinaryReviewTerms(plan: WowSpendPlan): string {
  return canonicalJson({ ...plan, inputs: plan.inputs.map(({ ring, ...input }) => input) });
}
const exactOrdinarySweepPlans = new WeakSet<WowSpendPlan>();
/** Quote only an unsigned, memory-only candidate. No reservation or signing authority escapes. */
function exactOrdinarySweepPlan(session: OperationSession, input: WowSpendPlan): WowSpendPlan {
  session.current(); assertNoUnresolvedOrdinary(session); assertLocalOrdinaryOwnership(session, input);
  const total = input.inputs.reduce((sum, value) => sum + BigInt(value.amount), 0n);
  const ceiling = BigInt(input.maxFee), id32 = randomId();
  let plan = input;
  for (let attempt = 0; attempt < 3; attempt++) {
    session.current();
    const row: WowSpendRecord = { id32, kind: privacySpendKind(session.gate.asset,'Ordinary'), phase: 'Reserved', plan, planDigest32: wowSpendPlanDigest(plan),
      authorityHistory: [session.authority(session.snapshot.revision + 1)], preparation: null, signed: null, observation: null };
    // This candidate snapshot is validated but never installed as session state or persisted.
    const candidate = validateWowLedgerSnapshot({ ...session.snapshot, revision: session.snapshot.revision + 1,
      operations: [...session.snapshot.operations, row] }, session.snapshot.namespace);
    const context = wowSpendContext(candidate, row);
    const view = new Uint8Array(session.wallet.keys[session.gate.asset].privateViewKey), spend = new Uint8Array(session.wallet.keys[session.gate.asset].privateSpendKey);
    let prepared: ReturnType<typeof walletWowSpend.prepare> | undefined;
    try {
      session.current(); prepared = walletPrivacySpend.forAsset(session.gate.asset).prepare(context, view, spend); session.current();
      if (!prepared || !(prepared.prepared instanceof Uint8Array) || !prepared.prepared.length
        || prepared.prepared.length > WOW_LEDGER_MAX_PREPARATION) return fail('native_preparation_result');
      const summary = validateWowNativeSummary(prepared.summary, candidate, row, prepared.prepared);
      const checked = walletPrivacySpend.forAsset(session.gate.asset).validatePreparation(context, prepared.prepared, view, spend); session.current();
      if (canonicalJson(validateWowNativeSummary(checked, candidate, row, prepared.prepared)) !== canonicalJson(summary)) return fail('native_preparation_changed');
      const fee = BigInt(summary.fee);
      if (fee <= 0n || fee > ceiling || fee >= total) return fail('ordinary_fee_unavailable');
      if (BigInt(plan.recipient.amount) + fee === total) {
        // Final durable preparation must use this exact fee, never retain a quote's recipe.
        const exact = validateWowSpendPlan({ ...plan, maxFee: fee.toString() });
        exactOrdinarySweepPlans.add(exact); return exact;
      }
      plan = validateWowSpendPlan({ ...plan, recipient: { ...plan.recipient, amount: (total - fee).toString() } });
    } finally {
      try { if (prepared?.prepared instanceof Uint8Array) prepared.prepared.fill(0); }
      finally { view.fill(0); spend.fill(0); }
    }
  }
  return fail('ordinary_fee_unavailable');
}
async function ordinaryFundingOutputs(session: OperationSession, excluded: ReadonlySet<string>) {
  let viewKeyHex = ''; const view = new Uint8Array(session.wallet.keys[session.gate.asset].privateViewKey);
  try { if (view.length !== 32) return fail('wallet_identity'); viewKeyHex = bytesToHex(view); } finally { view.fill(0); }
  try {
    const source = await ordinaryQuery(session, 'outputs', viewKeyHex, 0) as LwsUnspent;
    const outputs = followerWowSourceOutputs(source), images = new Map<string, string>();
    const spend = new Uint8Array(session.wallet.keys[session.gate.asset].privateSpendKey);
    try {
      if (spend.length !== 32) return fail('wallet_identity');
      for (const output of outputs) {
        session.current();
        const raw = monero.deriveOutputKeyImage(viewKeyHex, bytesToHex(spend), output.tx_pub_key, output.index, output.public_key, output.subaddr_index!.major, output.subaddr_index!.minor);
        session.current();
        if (typeof raw !== 'string' || raw.length > 1024) return fail('input_ownership_or_conflict');
        let value: unknown; try { value = JSON.parse(raw); } catch { return fail('input_ownership_or_conflict'); }
        if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 || (value as { success?: unknown }).success !== true
          || typeof (value as { data?: unknown }).data !== 'string') return fail('input_ownership_or_conflict');
        images.set(output.public_key, (value as { data: string }).data);
      }
    } finally { spend.fill(0); }
    const identities = new Set<string>();
    for (const output of outputs) {
      const ids = [`key:${output.public_key}`, `index:${output.global_index}`,
        `image:${images.get(output.public_key)}`, `out:${output.tx_pub_key}:${output.index}`];
      if (ids.some(id => identities.has(id))) return fail('duplicate_input');
      for (const id of ids) identities.add(id);
    }
    const unavailable = new Set([...excluded, ...session.excluded]);
    const eligible = outputs.filter(output => {
      const image = images.get(output.public_key);
      return image && !unavailable.has(image) && !output.spend_key_images.includes(image);
    });
    session.current();
    return {source, outputs, images, unavailable, eligible};
  } finally { viewKeyHex = ''; }
}
async function queryOrdinaryPlan(session: OperationSession, recipient: string, requested: bigint, sweep: boolean, excluded: ReadonlySet<string>, feeLimit?: bigint): Promise<WowSpendPlan> {
  const {source, outputs, images, unavailable, eligible} = await ordinaryFundingOutputs(session, excluded);
    if (!eligible.length || sweep && eligible.length > WOW_LEDGER_MAX_INPUTS) return fail('ordinary_inputs_unavailable');
    const rate = BigInt(source.per_byte_fee) * 1000n;
    if (rate <= 0n || rate > 0xffff_ffff_ffff_ffffn) return fail('ordinary_fee_unavailable');
    const feeFor = (count: number) => {
      const estimate = ordinaryFee(count, source);
      return feeLimit !== undefined && feeLimit < estimate ? feeLimit : estimate;
    };
    let amount = requested, fee = feeFor(sweep ? eligible.length : 1);
    if (sweep) {
      const total = eligible.reduce((sum, output) => sum + BigInt(output.amount), 0n);
      if (total > 0xffff_ffff_ffff_ffffn || total <= 1n) return fail('ordinary_inputs_unavailable');
      // Leave a positive provisional recipient amount so the native quote can
      // decide whether this balance covers its fee. Never raise the ceiling.
      if (fee >= total) fee = total - 1n;
      amount = total - fee;
    }
    let selection: ReturnType<typeof selectFollowerWowInputs> | undefined, stable = false;
    for (let attempt = 0; attempt < WOW_LEDGER_MAX_INPUTS; attempt++) {
      selection = selectFollowerWowInputs({ ...source, outputs: [...outputs] }, images, unavailable,
        { address: recipient, amount: amount.toString(), negotiatedRatePer1000: rate.toString(), maxFee: fee.toString() });
      const next = feeFor(selection.inputs.length);
      if (sweep || next === fee) { stable = true; break; }
      fee = next;
    }
    if (!selection || !stable) return fail('ordinary_fee_unavailable');
    session.current();
    // Reuse the same bounded replenishment as the legacy sender. Validate all
    // returned rows, including duplicates, before they enter the shared pool.
    const seen = new Map<number, { public_key: string; rct: string }>();
    const rings = await fetchDecoyRings(async count => {
      const response = await ordinaryQuery(session, 'decoys', '', count) as LwsRandomOuts;
      session.current();
      const outputs = normalizeFollowerWowDecoys(response);
      for (const row of outputs) {
        const prior = seen.get(row.global_index);
        if (prior && (prior.public_key !== row.public_key || prior.rct !== row.rct)) return fail('follower_decoy_conflict');
        seen.set(row.global_index, row);
      }
      return { data: { outputs } };
    }, selection.inputs.map(row => Number(row.globalIndex)), session.gate.asset==='wow'?21:15);
    session.current();
    if (!rings.ok) return fail('follower_decoy_capacity');
    const random: LwsRandomOuts = { outputs: rings.rings.flat() };
    const payment = { address: recipient, amount: amount.toString(), negotiatedRatePer1000: rate.toString(), maxFee: fee.toString() };
    const built = buildFollowerWowPlan(selection, random, { walletPublicSpend32: bytesToHex(session.wallet.keys[session.gate.asset].publicSpendKey),
      walletPublicView32: bytesToHex(session.wallet.keys[session.gate.asset].publicViewKey), changeAddress: session.wallet.addresses[session.gate.asset] }, payment,session.gate.asset);
    session.current(); return sweep ? exactOrdinarySweepPlan(session, built.plan) : built.plan;
}
async function queryFollowerPlan(session: OperationSession, binding: NativeFollowerWowFundingBinding) {
  const facts = followerFacts(session, binding, null, 'query');
  const payment = { address: facts.target.address, amount: facts.target.amount, negotiatedRatePer1000: facts.target.feeRateCeiling, maxFee: facts.target.maxFee };
  let viewKeyHex = ''; const view = new Uint8Array(session.wallet.keys[session.gate.asset].privateViewKey);
  try { if (view.length !== 32) return fail('wallet_identity'); viewKeyHex = bytesToHex(view); } finally { view.fill(0); }
  try {
    const source = await followerQuery(session, binding, 'outputs', viewKeyHex, 0) as LwsUnspent;
    const outputs = followerWowSourceOutputs(source), images = new Map<string, string>();
    // Only the view-key string required by the existing LWS protocol crosses an await.
    const spend = new Uint8Array(session.wallet.keys[session.gate.asset].privateSpendKey);
    try {
      if (spend.length !== 32) return fail('wallet_identity');
      for (const output of outputs) {
        followerFacts(session, binding, null, 'query');
        const raw = monero.deriveOutputKeyImage(viewKeyHex, bytesToHex(spend), output.tx_pub_key, output.index, output.public_key, output.subaddr_index!.major, output.subaddr_index!.minor);
        followerFacts(session, binding, null, 'query');
        if (typeof raw !== 'string' || raw.length > 1024) return fail('input_ownership_or_conflict');
        let value: unknown; try { value = JSON.parse(raw); } catch { return fail('input_ownership_or_conflict'); }
        if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 || (value as { success?: unknown }).success !== true
          || typeof (value as { data?: unknown }).data !== 'string') return fail('input_ownership_or_conflict');
        images.set(output.public_key, (value as { data: string }).data);
      }
    } finally { spend.fill(0); }
    const selection = selectFollowerWowInputs({ ...source, outputs: [...outputs] }, images, session.excluded, payment);
    const random = await followerQuery(session, binding, 'decoys', '', (session.gate.asset==='wow'?21:15) * (selection.inputs.length + 1)) as LwsRandomOuts;
    const current = followerFacts(session, binding, null, 'reserve');
    if (canonicalJson(current.target) !== canonicalJson(facts.target) || canonicalJson(current.purpose) !== canonicalJson(facts.purpose)) return fail('follower_purpose_changed');
    const result = buildFollowerWowPlan(selection, random, { walletPublicSpend32: bytesToHex(session.wallet.keys[session.gate.asset].publicSpendKey),
      walletPublicView32: bytesToHex(session.wallet.keys[session.gate.asset].publicViewKey), changeAddress: session.wallet.addresses[session.gate.asset] }, payment,session.gate.asset);
    assertLocalOrdinaryOwnership(session, result.plan); followerFacts(session, binding, null, 'reserve');
    return { ...result, purpose: validateWowFollowerPurpose({ ...facts.purpose, queryDigest32: result.queryDigest32 }) };
  } finally { viewKeyHex = ''; }
}
function queueOperation<T>(session: OperationSession, work: () => Promise<T>): Promise<T> {
  session.current(); if (session.busy || session.poisoned) return Promise.reject(new WowLedgerRefusal('operation_queue_unavailable'));
  session.busy = true;
  // Register before invoking any storage/codec work, including synchronous revocation.
  const task = Promise.resolve().then(async () => { session.current(); return work(); }).catch(error => {
    session.poisoned = true; void session.admission.close().catch(() => {}); throw error;
  }).finally(() => { session.busy = false; session.tasks.delete(task); });
  session.tasks.add(task); void task.catch(() => {}); return task;
}
interface FollowerWriteContext {
  readonly binding: NativeFollowerWowFundingBinding; readonly reference: WowSpendOperationRef | null; readonly phase: NativeFollowerWowFundingPhase;
}
async function persistOperationSnapshot(session: OperationSession, next: WalletWowLedgerSnapshot, follower?: FollowerWriteContext): Promise<void> {
  const check = () => { session.current(); if (follower) followerFacts(session, follower.binding, follower.reference, follower.phase); };
  check(); const checked = validateWowLedgerSnapshot(next, session.codec.namespace); check();
  if (checked.schema < session.snapshot.schema) return fail('ledger_schema_downgrade');
  const priorPages = session.snapshot.history ?? [], nextPages = checked.history ?? [];
  if (nextPages.length < priorPages.length || priorPages.some((page, index) => canonicalJson(page) !== canonicalJson(nextPages[index]))) return fail('history_changed');
  const nextRows = new Map(allWowLedgerRows(checked).map(row => [row.id32,row]));
  for (const prior of allWowLedgerRows(session.snapshot)) {
    const next = nextRows.get(prior.id32);
    if (!next) return fail('operation_missing');
    assertWowBroadcastTransition(prior, next);
  }
  for (const row of checked.operations) {
    const prior = session.snapshot.operations.find(value => value.id32 === row.id32);
    if (row.kind === privacySpendKind(row.plan.asset,'Follower') && (!prior || canonicalJson(prior) !== canonicalJson(row)) && !follower) return fail('follower_binding_required');
    if (row.retry && row.retry.count !== prior?.retry?.count
      && (row.retry.authority.fence !== checked.fence || row.retry.authority.reservationRevision !== checked.revision)) return fail('retry_authority_binding');
  }
  check(); const envelope = session.codec.seal(checked); check();
  const changed = checked.operations.find(row => {
    const prior = session.snapshot.operations.find(old => old.id32 === row.id32);
    return !prior || canonicalJson(prior) !== canonicalJson(row);
  });
  const qualification = qualificationWallets.get(session.wallet);
  if (qualification?.fault === 'cas-conflict') {
    qualification.fault = null; qualification.faultObserved = true;
    await session.database.compareReplace(session.codec.namespace, null, envelope);
    return qualificationRefuse('qualification_conflict_not_refused');
  }
  await session.database.compareReplace(session.codec.namespace, session.envelope, envelope); check();
  qualificationBoundary(session, "write", changed); check();
  const readback = await session.database.read(session.codec.namespace); check();
  if (!readback || !equalEnvelope(readback, envelope)) return fail('exact_readback_required');
  const actual = session.codec.open(readback); check();
  if (canonicalJson(actual) !== canonicalJson(checked)) return fail('exact_readback_required');
  session.envelope = readback; session.snapshot = actual;
  qualificationBoundary(session, "readback", changed); check();
  session.excluded.clear(); for (const row of allWowLedgerRows(actual)) if (row.phase !== 'ReleasedBeforePreparation' && row.phase !== 'ReleasedBeforeSigning')
    for (const input of row.plan.inputs) session.excluded.add(input.keyImage32);
}
async function rotateOperationFence(session: OperationSession, follower?: FollowerWriteContext): Promise<void> {
  if (session.rotated) return;
  await persistOperationSnapshot(session, { ...session.snapshot, revision: session.snapshot.revision + 1, fence: randomId() }, follower);
  session.rotated = true;
}
async function persistOperationRow(session: OperationSession, row: WowSpendRecord, phase?: NativeFollowerWowFundingPhase): Promise<void> {
  if (!session.snapshot.operations.some(value => value.id32 === row.id32)) return fail('historical_operation_read_only');
  const action = phase ?? (row.phase === 'PreparingStarted' || row.phase === 'Prepared' ? 'prepare' : row.phase === 'SigningStarted' || row.phase === 'Signed' ? 'sign' : 'reserve');
  followerRow(session, row, action);
  const saved = row.kind === privacySpendKind(row.plan.asset,'Follower') ? session.followerBindings.get(row.id32) : undefined;
  await persistOperationSnapshot(session, { ...session.snapshot, revision: session.snapshot.revision + 1,
    operations: session.snapshot.operations.map(value => value.id32 === row.id32 ? row : value) }, saved ? { binding: saved.binding, reference: saved.reference, phase: action } : undefined);
  if (row.kind === privacySpendKind(row.plan.asset,'Follower')) followerRow(session, operationRow(session, session.followerBindings.get(row.id32)!.reference), action);
}
/** Existing deterministic prepare/sign sequence; follower checks add no new nonce path. */
async function prepareSignOperation(session: OperationSession, reference: WowSpendOperationRef): Promise<WowSpendOperationSummary> {
      let row = operationRow(session, reference);
      if (row.phase === 'Reserved') {
        await persistOperationRow(session, transitionWowSpendRecord(row, 'PreparingStarted')); row = operationRow(session, reference);
        const result = nativeOperation(session, 'prepare', row);
        if (typeof result === 'string' || !('prepared' in result)) return fail('native_preparation_result');
        try {
          if (!(result.prepared instanceof Uint8Array) || result.prepared.length > WOW_LEDGER_MAX_PREPARATION) return fail('native_preparation_bounds');
          const summary = validateWowNativeSummary(result.summary, session.snapshot, row, result.prepared);
          if (row.sweep === true && summary.fee !== row.plan.maxFee) return fail('native_preparation_changed');
          const preparation = { algorithm32: summary.algorithm32, completeContext32: summary.completeContext32,
            digest32: summary.preparationDigest32, recipeHex: bytesToHex(result.prepared), feeAtoms: summary.fee, keyImages: [...summary.keyImages32], unsignedDigest32: summary.unsignedDigest32 };
          result.prepared.fill(0);
          await persistOperationRow(session, transitionWowSpendRecord(row, 'Prepared', preparation));
        } finally { result.prepared.fill(0); }
        row = operationRow(session, reference);
      }
      if (row.phase === 'PreparingStarted' || row.phase === 'ReleasedBeforePreparation' || row.phase === 'ReleasedBeforeSigning') return fail('preparation_not_replayable');
      if (!row.preparation) return fail('preparation_missing');
      const recipe = hexToBytes(row.preparation.recipeHex);
      try {
        const validated = nativeOperation(session, 'validate-preparation', row, recipe);
        validateWowNativeSummary(validated, session.snapshot, row, recipe);
        if (row.phase === 'Signed') {
          const wire = hexToBytes(row.signed!.wireHex);
          try { const checked = nativeOperation(session, 'validate-signed', row, recipe, wire); const summary = validateWowNativeSummary(checked, session.snapshot, row, recipe, wire);
            if (summary.txid32 !== row.signed!.txid || summary.wireDigest32 !== row.signed!.wireDigest32) return fail('signed_cache_binding');
          } finally { wire.fill(0); }
          return operationSummary(row);
        }
        if (row.kind !== privacySpendKind(row.plan.asset,'Follower')) ordinaryWowStorageBudget(session.snapshot);
        if (row.phase === 'Prepared') { await persistOperationRow(session, transitionWowSpendRecord(row, 'SigningStarted')); row = operationRow(session, reference); }
        if (row.phase !== 'SigningStarted') return fail('operation_phase');
        const signed = nativeOperation(session, 'sign', row, recipe);
        if (typeof signed === 'string' || !('wire' in signed)) return fail('native_signed_result');
        try {
          if (!(signed.wire instanceof Uint8Array) || signed.wire.length > WOW_LEDGER_MAX_WIRE) return fail('native_wire_bounds');
          const summary = validateWowNativeSummary(signed.summary, session.snapshot, row, recipe, signed.wire);
          const candidate = { ...row, signed: { wireHex: bytesToHex(signed.wire), txid: summary.txid32!, wireDigest32: summary.wireDigest32!, preparationDigest32: summary.preparationDigest32, attempts: [] } };
          // Validation selects only the exact produced txid/wire; it creates no transaction entropy.
          const checked = nativeOperation(session, 'validate-signed', row, recipe, signed.wire, summary.txid32);
          if (canonicalJson(validateWowNativeSummary(checked, session.snapshot, row, recipe, signed.wire)) !== canonicalJson(summary)) return fail('native_signed_changed');
          signed.wire.fill(0); signed.paymentReceipt.fill(0);
          await persistOperationRow(session, transitionWowSpendRecord(row, 'Signed', row.preparation, candidate.signed));
          return operationSummary(operationRow(session, reference));
        } finally { signed.wire.fill(0); signed.paymentReceipt.fill(0); }
      } finally { recipe.fill(0); }

}
/** Native validation only: this path never prepares or signs a transaction. */
function validateCachedSigned(session: OperationSession, row: WowSpendRecord): void {
  if (row.phase !== 'Signed' || !row.preparation || !row.signed) return fail('signed_missing');
  const recipe = hexToBytes(row.preparation.recipeHex), wire = hexToBytes(row.signed.wireHex);
  try {
    const preparation = nativeOperation(session, 'validate-preparation', row, recipe);
    validateWowNativeSummary(preparation, session.snapshot, row, recipe);
    const result = nativeOperation(session, 'validate-signed', row, recipe, wire);
    const summary = validateWowNativeSummary(result, session.snapshot, row, recipe, wire);
    if (summary.txid32 !== row.signed.txid || summary.wireDigest32 !== row.signed.wireDigest32) return fail('signed_cache_binding');
    session.current();
  } finally { recipe.fill(0); wire.fill(0); }
}
function signedBroadcastSummary(row: WowSpendRecord): WowSignedBroadcastSummary {
  if (!row.signed) return fail('signed_missing');
  const attempt = row.retry ?? row.signed.attempts.at(-1);
  return Object.freeze({ operation32: row.id32, attempt32: attempt?.id32 ?? null, txid32: row.signed.txid,
    wireDigest32: row.signed.wireDigest32, state: !attempt ? 'unattempted' : attempt.state === 'submitted' ? 'submitted' : 'unknown' });
}
async function reconcileCachedSigned(session: OperationSession, reference: WowSpendOperationRef): Promise<WowSignedBroadcastSummary> {
  let row = operationRow(session, reference); validateCachedSigned(session, row);
  const retry = row.retry;
  if (retry?.state === 'intent') {
    await persistOperationRow(session, { ...row, retry: { ...retry, state: 'unknown' } }, 'reconcile');
    row = operationRow(session, reference);
  }
  const attempt = row.signed!.attempts.at(-1);
  if (!retry && attempt?.state === 'intent') {
    await persistOperationRow(session, settleWowBroadcastIntent(row, attempt.id32, 'unknown'), 'reconcile');
    row = operationRow(session, reference);
  }
  session.current(); return signedBroadcastSummary(row);
}
/** A selected-node report is usable only for the exact locally authenticated signed wire. */
async function observeOrdinaryInclusion(session: OperationSession, row: WowSpendRecord): Promise<Readonly<{sourceAnchor32:string;confirmations:number}> | null> {
  const asset=session.gate.asset;if(row.plan.asset!==asset)return fail('asset_scope');
  if(row.kind===privacySpendKind(row.plan.asset,'Follower')||row.phase!=='Signed'||!row.signed)return fail('signed_missing');
  validateCachedSigned(session,row);session.current();
  if(asset==='wow'?typeof api.getWowEvidence!=='function':typeof api.getPrivacyEvidence!=='function')return null;
  const timeoutMs=Math.min(10000,session.deadline-Date.now(),session.monotonicDeadline-performance.now());
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0)return fail('operation_lifetime_or_module_changed');
  const io=ownWowBoundedIo(session);let invoked=false,result:Awaited<ReturnType<typeof api.getWowEvidence>>|undefined;
  let caught=false,primary:unknown;
  try{session.current();invoked=true;result=await (asset==='wow'?api.getWowEvidence.bind(api):api.getPrivacyEvidence.bind(api,'xmr'))({transaction:row.signed.txid},{signal:session.signal,timeoutMs,maxResponseBytes:8*1024*1024,assertCurrent:session.current,trackTerminal:io.trackTerminal});session.current();}
  catch(error){caught=true;primary=error;}
  const cleanup=await io.finish(invoked);
  if(cleanup.length){if(caught)throw new AggregateError([primary,...cleanup],'WOW confirmation read and retirement failed.');throw new AggregateError(cleanup,'WOW confirmation read retirement failed.');}
  session.current();if(caught||!result||result.error||!result.data)return null;
  try {const verified=(asset==='wow'?verifyWowOrdinaryInclusion:verifyPrivacyOrdinaryInclusion.bind(null,'xmr'))({transaction32:row.signed.txid,wireDigest32:row.signed.wireDigest32,wireHex:row.signed.wireHex},result.data);
    session.current();return Object.freeze({sourceAnchor32:verified.sourceAnchor32,confirmations:verified.confirmations});
  } catch {session.current();return null;}
}
/** LWS history only nominates candidate txids; its spent-output claims grant no authority. */
async function ordinaryConflictCandidates(session:OperationSession,row:WowSpendRecord):Promise<readonly string[]>{
  session.current();if(typeof session.getHistory!=='function')return [];
  const timeoutMs=Math.min(10000,session.deadline-Date.now(),session.monotonicDeadline-performance.now());
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0)return fail('operation_lifetime_or_module_changed');
  const view=new Uint8Array(session.wallet.keys[session.gate.asset].privateViewKey);let viewHex='';
  try{if(view.length!==32)return fail('wallet_identity');viewHex=bytesToHex(view);}finally{view.fill(0);}
  const io=ownWowBoundedIo(session);let invoked=false,result:Awaited<ReturnType<LwsChainProvider['getHistory']>>|undefined,caught=false,primary:unknown;
  try{session.current();invoked=true;result=await session.getHistory.call(session.provider,session.wallet.addresses[session.gate.asset],viewHex,{signal:session.signal,timeoutMs,maxResponseBytes:1024*1024,assertCurrent:session.current,trackTerminal:io.trackTerminal});session.current();}
  catch(error){caught=true;primary=error;}finally{viewHex='';}
  const cleanup=await io.finish(invoked);if(cleanup.length){if(caught)throw new AggregateError([primary,...cleanup],'WOW history and retirement failed.');throw new AggregateError(cleanup,'WOW history retirement failed.');}
  session.current();if(caught||!result||result.error||!result.data||result.data.asset!==session.gate.asset||!Array.isArray(result.data.transactions)||result.data.transactions.length>5000)return [];
  const held=new Set(row.plan.inputs.map(input=>input.keyImage32)),candidates=new Set<string>();
  for(const tx of result.data.transactions){
    if(!tx||typeof tx.txid!=='string'||!/^[0-9a-f]{64}$/.test(tx.txid)||tx.txid===row.signed?.txid||!Array.isArray(tx.spent_outputs)||tx.spent_outputs.length>64)continue;
    if(tx.spent_outputs.some(output=>output&&typeof output.key_image==='string'&&held.has(output.key_image)))candidates.add(tx.txid);
    if(candidates.size>=8)break;
  }
  return Object.freeze([...candidates]);
}
async function observeOrdinaryConflict(session:OperationSession,row:WowSpendRecord,transaction32:string):Promise<Readonly<{transaction32:string;sourceAnchor32:string;confirmations:number;keyImages32:readonly string[]}>|null>{
  const asset=session.gate.asset;if(row.plan.asset!==asset)return fail('asset_scope');
  if(row.kind===privacySpendKind(row.plan.asset,'Follower')||row.phase!=='Signed'||!row.signed||!/^[0-9a-f]{64}$/.test(transaction32)||transaction32===row.signed.txid)return null;
  validateCachedSigned(session,row);session.current();if(asset==='wow'?typeof api.getWowEvidence!=='function':typeof api.getPrivacyEvidence!=='function')return null;
  const timeoutMs=Math.min(10000,session.deadline-Date.now(),session.monotonicDeadline-performance.now());if(!Number.isFinite(timeoutMs)||timeoutMs<=0)return fail('operation_lifetime_or_module_changed');
  const io=ownWowBoundedIo(session);let invoked=false,result:Awaited<ReturnType<typeof api.getWowEvidence>>|undefined,caught=false,primary:unknown;
  try{session.current();invoked=true;result=await (asset==='wow'?api.getWowEvidence.bind(api):api.getPrivacyEvidence.bind(api,'xmr'))({transaction:transaction32},{signal:session.signal,timeoutMs,maxResponseBytes:8*1024*1024,assertCurrent:session.current,trackTerminal:io.trackTerminal});session.current();}catch(error){caught=true;primary=error;}
  const cleanup=await io.finish(invoked);if(cleanup.length){if(caught)throw new AggregateError([primary,...cleanup],'WOW conflict read and retirement failed.');throw new AggregateError(cleanup,'WOW conflict read retirement failed.');}
  session.current();if(caught||!result||result.error||!result.data)return null;
  try{const proof=(asset==='wow'?verifyWowOrdinaryConflict:verifyPrivacyOrdinaryConflict.bind(null,'xmr'))(row.plan.inputs.map(input=>input.keyImage32),result.data);session.current();return Object.freeze({transaction32:proof.transaction32,sourceAnchor32:proof.sourceAnchor32,confirmations:proof.confirmations,keyImages32:proof.keyImages32});}catch{session.current();return null;}
}
/** Capacity is freed only by retained unsigned release or a new positive observation. */
/** Reserve worst-case recipe/wire growth before an ordinary signer can be reached. */
function ordinaryWowStorageBudget(snapshot: WalletWowLedgerSnapshot, plan?: WowSpendPlan): void {
  let future = plan ? 2 * (WOW_LEDGER_MAX_PREPARATION + WOW_LEDGER_MAX_WIRE) + 16384 : 0;
  for (const row of snapshot.operations) {
    if (row.phase === 'Reserved' || row.phase === 'PreparingStarted') future += 2 * (WOW_LEDGER_MAX_PREPARATION + WOW_LEDGER_MAX_WIRE) + 16384;
    else if (row.phase === 'Prepared' || row.phase === 'SigningStarted') future += 2 * WOW_LEDGER_MAX_WIRE + 16384;
  }
  assertOrdinaryLedgerBudget(new TextEncoder().encode(canonicalJson(snapshot)).length + (plan ? new TextEncoder().encode(canonicalJson(plan)).length : 0), future, snapshot.history?.length ?? 0, fail);
}
async function makeOrdinaryHistorySpace(session: OperationSession): Promise<void> {
  session.current(); const freshlyConfirmed = new Set<string>();
  if (!session.snapshot.operations.some(row => row.kind !== privacySpendKind(row.plan.asset,'Follower') && (row.phase === 'ReleasedBeforePreparation' || row.phase === 'ReleasedBeforeSigning'))) {
    for (const row of session.snapshot.operations) {
      if (row.kind === privacySpendKind(row.plan.asset,'Follower') || row.phase !== 'Signed' || !row.signed
        || !row.signed.attempts.length || row.observation?.kind === 'conflicting-spend') continue;
      const evidence = await observeOrdinaryInclusion(session, row); session.current();
      if (evidence) {
        await persistOperationRow(session, { ...row, observation: { kind: 'confirmed-own', transaction32: row.signed.txid,
          sourceAnchor32: evidence.sourceAnchor32, keyImages: row.plan.inputs.map(input => input.keyImage32) } }, 'reconcile');
        freshlyConfirmed.add(row.id32); break;
      }
    }
  }
  const next = archiveWowLedgerRows(session.snapshot, freshlyConfirmed);
  if (next.operations.length >= WOW_LEDGER_MAX_OPERATIONS) return fail('operation_capacity');
  await persistOperationSnapshot(session, next);
}
async function refreshObservedOrdinary(session: OperationSession): Promise<void> {
  session.current();
  session.confirmedOrdinary.clear();
  const rows = session.snapshot.operations.filter(row => {
    if (row.kind === privacySpendKind(row.plan.asset, 'Follower') || row.phase !== 'Signed' || !row.observation) return false;
    // Admission already accepts a submitted ordinary payment. Rechecking its
    // own inclusion cannot change that decision. Keep its inputs excluded and
    // leave explicit status checks and archival evidence reads independent.
    if (row.kind === privacySpendKind(row.plan.asset, 'Ordinary') && row.observation.kind === 'confirmed-own'
      && (row.signed?.attempts.some(attempt => attempt.state === 'submitted') || row.retry?.state === 'submitted')) return false;
    return true;
  });
  // Independent evidence reads only. Bound response memory, drain both owners
  // on failure and never reuse observations across admissions.
  const verified: string[] = [];
  for (let i = 0; i < rows.length; i += 2) {
    session.current();
    const batch = await Promise.allSettled(rows.slice(i, i + 2).map(async row => {
      const observation = row.observation!;
      const evidence = observation.kind === 'confirmed-own'
        ? await observeOrdinaryInclusion(session, row)
        : await observeOrdinaryConflict(session, row, observation.transaction32);
      return evidence ? row.id32 : null;
    }));
    session.current();
    for (const result of batch) {
      if (result.status === 'rejected') throw result.reason;
      if (result.value) verified.push(result.value);
    }
  }
  for (const id of verified) session.confirmedOrdinary.add(id);
}
async function broadcastCachedSigned(session: OperationSession, reference: WowSpendOperationRef): Promise<WowSignedBroadcastSummary> {
  let row = operationRow(session, reference); const follower = followerRow(session, row, 'broadcast'); validateCachedSigned(session, row);
  if (row.signed!.attempts.length || row.observation) return fail('broadcast_already_attempted');
  if (row.authorityHistory.length >= 32) return fail('original_operation_route');
  const authority = session.authority(session.snapshot.revision + 1, row.authorityHistory[0]);
  row = appendWowBroadcastIntent({ ...row, authorityHistory: [...row.authorityHistory, authority] },
    { id32: randomId(), wireDigest32: row.signed!.wireDigest32, authority, state: 'intent' });
  await persistOperationRow(session, row, 'broadcast');
  row = operationRow(session, reference); session.current(); followerRow(session, row, 'broadcast');
  const timeoutMs = Math.min(10000, session.deadline - Date.now(), session.monotonicDeadline - performance.now(), follower ? follower.deadline - Date.now() : Infinity, follower ? follower.monotonicDeadline - performance.now() : Infinity);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return fail('operation_lifetime_or_module_changed');
  const io = ownWowBoundedIo(session); let invoked = false;
  const options: BoundedReadOptions = { signal: follower ? AbortSignal.any([session.signal, follower.signal]) : session.signal, timeoutMs, maxResponseBytes: 4096,
    assertCurrent: () => { session.current(); followerRow(session, row, 'broadcast'); }, trackTerminal: io.trackTerminal };
  let acknowledged = false, caught = false, primary: unknown;
  try {
    session.current();
    followerRow(session, row, 'broadcast'); invoked = true;
    const result = await session.broadcast.call(session.provider, row.signed!.wireHex, options);
    session.current();
    acknowledged = authority.dialect === 'namespaced' && !result.error && result.data?.success === true && result.data.status === 'OK';
  } catch (error) { caught = true; primary = error; }
  // Admission close owns this queued operation and these terminals. Never await close here.
  const cleanup = await io.finish(invoked);
  if (caught) {
    if (cleanup.length) throw new AggregateError([primary, ...cleanup], 'WOW broadcast failed with cleanup refusal.');
    throw primary;
  }
  if (cleanup.length) throw new AggregateError(cleanup, 'WOW broadcast cleanup refused.');
  session.current();
  const attempt = row.signed!.attempts.at(-1)!;
  await persistOperationRow(session, settleWowBroadcastIntent(row, attempt.id32, acknowledged ? 'submitted' : 'unknown'), 'broadcast');
  session.current(); return signedBroadcastSummary(operationRow(session, reference));
}

/** No async boundary while these owned custody copies or native returned buffers are live. */
function assertLocalOrdinaryOwnership(session: OperationSession, plan: WowSpendPlan): void {
  session.current(); if(plan.asset!==session.gate.asset || privacyRecordAsset(session.snapshot)!==session.gate.asset)return fail('asset_scope'); const wallet = session.wallet, view = new Uint8Array(wallet.keys[session.gate.asset].privateViewKey), spend = new Uint8Array(wallet.keys[session.gate.asset].privateSpendKey);
  try {
    if (view.length !== 32 || spend.length !== 32) return fail('wallet_identity');
    const publicScalar = (key: Uint8Array): string => {
      let value = 0n; for (let index = 31; index >= 0; index--) value = value * 256n + BigInt(key[index]!);
      if (value === 0n || value >= ed25519.CURVE.n) return fail('wallet_identity');
      return bytesToHex(ed25519.ExtendedPoint.BASE.multiply(value).toRawBytes());
    };
    if (publicScalar(spend) !== plan.walletPublicSpend32 || publicScalar(view) !== plan.walletPublicView32
      || bytesToHex(wallet.keys[session.gate.asset].publicSpendKey) !== plan.walletPublicSpend32 || bytesToHex(wallet.keys[session.gate.asset].publicViewKey) !== plan.walletPublicView32)
      return fail('wallet_identity');
    const { major, minor } = plan.change.subaddress;
    const change = major === 0 && minor === 0 ? (session.gate.asset==='wow'?wowAddress:xmrAddress)(wallet.keys[session.gate.asset].publicSpendKey, wallet.keys[session.gate.asset].publicViewKey)
      : (session.gate.asset==='wow'?wowSubaddress:xmrSubaddress)(wallet.keys[session.gate.asset].publicSpendKey, view, major, minor);
    if (change !== plan.change.address) return fail('change_ownership');
    for (const input of plan.inputs) {
      session.current(); const derived = monero.deriveOutputKeyImage(bytesToHex(view), bytesToHex(spend), input.transactionPublicKey32,
        input.outputIndex, input.publicKey32, input.subaddress.major, input.subaddress.minor);
      session.current();
      if (typeof derived !== 'string' || derived.length > 1024) return fail('input_ownership_or_conflict');
      let checked: unknown; try { checked = JSON.parse(derived); } catch { return fail('input_ownership_or_conflict'); }
      if (!checked || typeof checked !== 'object' || Object.keys(checked).length !== 2 || (checked as { success?: unknown }).success !== true
        || (checked as { data?: unknown }).data !== input.keyImage32 || session.excluded.has(input.keyImage32)) return fail('input_ownership_or_conflict');
    }
    session.current();
  } finally { view.fill(0); spend.fill(0); }
}
function nativeOperation(session: OperationSession, kind: 'prepare' | 'validate-preparation' | 'sign' | 'validate-signed', row: WowSpendRecord,
  recipe?: Uint8Array, wire?: Uint8Array, signedTxid?: string): ReturnType<typeof walletWowSpend.prepare> | ReturnType<typeof walletWowSpend.signExact> | string {
  session.current(); followerRow(session, row, kind === 'sign' ? 'sign' : kind === 'prepare' ? 'prepare' : row.phase === 'Signed' ? 'reconcile' : 'prepare');
  // A reopened signed row may be checked for reconciliation. It cannot regain
  // prepare, sign or broadcast authority from the persisted reference.
  if (row.kind === privacySpendKind(row.plan.asset,'Controlled') && (row.phase !== 'Signed' || kind === 'prepare' || kind === 'sign')) {
    const controlled = session.controlledBindings.get(row.id32);
    if (!controlled) return fail('controlled_reference_required');
    assertControlledWow(session, controlled, row.plan.recipient.address, controlled.context.requestedAmountAtomic, controlled.context.sweep);
  }
  const context = wowSpendContext(session.snapshot, row);
  const view = new Uint8Array(session.wallet.keys[session.gate.asset].privateViewKey), spend = new Uint8Array(session.wallet.keys[session.gate.asset].privateSpendKey);
  let result: ReturnType<typeof walletWowSpend.prepare> | ReturnType<typeof walletWowSpend.signExact> | string | undefined;
  try {
    qualificationBoundary(session, kind, row);
    if (kind === 'prepare') result = walletPrivacySpend.forAsset(session.gate.asset).prepare(context, view, spend);
    else if (kind === 'validate-preparation') result = walletPrivacySpend.forAsset(session.gate.asset).validatePreparation(context, recipe!, view, spend);
    else if (kind === 'sign') result = walletPrivacySpend.forAsset(session.gate.asset).signExact(context, recipe!, view, spend);
    else result = walletPrivacySpend.forAsset(session.gate.asset).validateSigned(context, recipe!, wire!, signedTxid ?? row.signed!.txid, view, spend);
    session.current(); followerRow(session, row, kind === 'sign' ? 'sign' : kind === 'prepare' ? 'prepare' : row.phase === 'Signed' ? 'reconcile' : 'prepare');
    const qualification = qualificationWallets.get(session.wallet);
    if (qualification && kind === 'sign' && result && typeof result !== 'string' && 'wire' in result) {
      const digest = wowLedgerDigest(result.wire);
      if (qualification.fault === 'returned-sign:SigningStarted') qualification.interruptedWire32 = digest;
      else if (qualification.interruptedWire32 && qualification.replayingSign && digest !== qualification.interruptedWire32)
        return qualificationRefuse('qualification_exact_retry');
    }
    qualificationBoundary(session, "returned-" + kind, row); return result;
  } catch (error) {
    if (result && typeof result !== 'string') {
      if ('prepared' in result) result.prepared.fill(0);
      else { result.wire.fill(0); result.paymentReceipt.fill(0); }
    }
    throw error;
  } finally { view.fill(0); spend.fill(0); }
}
const admissions = new WeakMap<WowSpendAdmission, UnlockedWallet>();
export function assertWowSpendAdmission(admission: WowSpendAdmission, wallet: UnlockedWallet): WowSpendAdmission {
  if (admissions.get(admission) !== wallet) return fail('admission_required');
  admission.assertCurrent(); return admission;
}
export function assertPrivacySpendAdmission(admission:WowSpendAdmission,wallet:UnlockedWallet,asset:NativePrivacyAsset):WowSpendAdmission {
  privacyLedgerAsset(asset);const held=assertWowSpendAdmission(admission,wallet);const session=sessions.get(held);if(held.asset!==asset||(session&&session.gate.asset!==asset))return fail('asset_scope');return held;
}
/** Source identity comes from scalar multiplication, never the supplied address. */
export function assertDistinctWowSweepSource(wallet: UnlockedWallet, sourceSpendKey: Uint8Array, asset:NativePrivacyAsset='wow'): void {
  WalletKeystore.privacySpendGateFor(wallet,asset);
  const publicKey = (key: Uint8Array): string => {
    if (!(key instanceof Uint8Array) || key.length !== 32) return fail('sweep_source_key');
    let scalar = 0n;
    for (let index = 31; index >= 0; index--) scalar = (scalar << 8n) | BigInt(key[index]!);
    scalar %= ed25519.CURVE.n;
    if (scalar === 0n) return fail('sweep_source_key');
    return bytesToHex(ed25519.ExtendedPoint.BASE.multiply(scalar).toRawBytes());
  };
  const owned = publicKey(wallet.keys[asset].privateSpendKey);
  if (owned !== bytesToHex(wallet.keys[asset].publicSpendKey)) return fail('wallet_identity');
  if (publicKey(sourceSpendKey) === owned) return fail('current_wallet_requires_wow_spend_gate');
}
/** Selected-asset external sweep check; no legacy asset default at new call sites. */
export function assertDistinctPrivacySweepSource(wallet:UnlockedWallet,sourceSpendKey:Uint8Array,asset:NativePrivacyAsset):void {assertDistinctWowSweepSource(wallet,sourceSpendKey,privacyLedgerAsset(asset));}
export class WalletWowSpendGate {
  constructor(private owner: WalletKeystore, private storage: PlatformStorage,readonly asset:NativePrivacyAsset='wow') { privacyLedgerAsset(asset); }
  async enter(wallet: UnlockedWallet,cancelSignal?:AbortSignal): Promise<WowSpendAdmission> {
    if (WalletKeystore.privacySpendGateFor(wallet,this.asset) !== this) return fail('custodian_admission_required');
    if(this.asset==='xmr')walletPrivacySpend.forAsset('xmr');
    const storageKind = storageAuthority(this.storage);
    const codec = await this.owner.capturePrivacyLedgerCodec(wallet,this.asset), walletSignal = this.owner.captureSessionSignal(wallet), signal=cancelSignal?AbortSignal.any([walletSignal,cancelSignal]):walletSignal;
    WalletKeystore.assertWowLedgerCodec(codec, wallet);
    const profile = await lock(WALLET_SPEND_PROFILE_LOCK, 'shared', signal);
    let walletLock: LockLease | undefined, database: Database | null = null, closed = false, closing: Promise<void> | undefined;
    let unsubscribe = () => {};
    try {
      walletLock = await lock(`smirk-wow-ledger-owner:${codec.namespace}`, 'exclusive', signal);
      codec.assertCurrent();
      const provider = chainProviders.lws(this.asset), binding = smirkBackendBinding(provider), epoch = lwsProviderGeneration(chainProviders, this.asset);
      const client = binding?.client, clientEpoch = client?.getBackendGeneration(), url = client?.getBaseUrl(), dialect = client?.getWalletApiStyle();
      const list = provider.listOutputs, random = provider.getRandomOutputs, broadcast = provider.broadcast, history = provider.getHistory;
      const clientList = client?.getUnspentOuts, clientRandom = client?.getRandomOuts, clientSubmit = client?.submitLwsTx, clientEvidence = client?.getWowEvidence, clientPrivacyEvidence=client?.getPrivacyEvidence, clientHistory = client?.getLwsHistory, clientRequest = client?.request;
      const key = privacyLedgerLatchKey(codec.fingerprint,this.asset);
      let revoked = false;
      const current = () => {
        try {
          if (closed || revoked || signal.aborted) return fail('admission_revoked');
          WalletKeystore.assertWowLedgerCodec(codec, wallet);
          if (binding?.asset !== this.asset || client !== api || provider.asset !== this.asset || epoch === undefined
            || chainProviders.lws(this.asset) !== provider || lwsProviderGeneration(chainProviders, this.asset) !== epoch
            || smirkBackendBinding(provider) !== binding || client.getBackendGeneration() !== clientEpoch
            || client.getBaseUrl() !== url || client.getWalletApiStyle() !== dialect
            || provider.listOutputs !== list || provider.getRandomOutputs !== random || provider.broadcast !== broadcast || provider.getHistory !== history
            || client.getUnspentOuts !== clientList || client.getRandomOuts !== clientRandom || client.submitLwsTx !== clientSubmit || client.getWowEvidence !== clientEvidence || client.getPrivacyEvidence!==clientPrivacyEvidence || client.getLwsHistory !== clientHistory || client.request !== clientRequest) return fail('routing_changed');
        } catch (error) { revoked = true; throw error; }
      };
      unsubscribe = this.storage.subscribe(changed => { if (changed === key || changed === BACKEND_CONFIG_KEY) revoked = true; });
      current();
      // A profile that never chose a backend runs on the default one; see readEffectiveBackendConfig.
      const selected = await readEffectiveBackendConfig(this.storage, { url: url ?? '', apiStyle: dialect ?? 'flat' }); current();
      if (!selected || selected.url !== url || selected.apiStyle !== dialect || !Number.isSafeInteger(selected.chosenAt)) return fail('backend_selection_required');
      const p = await presence(this.storage, key); current();
      if (p.present) requiredProfiles.add(key);
      let enrolled: Marker | undefined;
      if (p.present || requiredProfiles.has(key)) {
        requiredProfiles.add(key);
        if (storageKind !== 'persistent') return fail('persistent_storage_required');
        if (!p.present) return fail('enrollment_missing');
        enrolled = marker(p.value, codec);
        if (enrolled.state !== 'Enrolled') return fail('installation_incomplete');
      }
      database = await Database.open(signal,false,this.asset); current();
      const saved = database ? await database.read(codec.namespace, () => requiredProfiles.add(key)) : null; current();
      let authenticated: WalletWowLedgerSnapshot | undefined;
      let mode: WowSpendAdmission['mode'] = 'legacy';
      const excluded = new Set<string>();
      if (enrolled) {
        if (!saved || saved.genesis !== enrolled.genesis) return fail('ledger_genesis_missing');
        const state = codec.open(saved); authenticated = state;
        for (const row of allWowLedgerRows(state)) if (row.phase !== 'ReleasedBeforePreparation' && row.phase !== 'ReleasedBeforeSigning') for (const input of row.plan.inputs) excluded.add(input.keyImage32);
        mode = 'ledger';
      } else if (saved) {
        requiredProfiles.add(key); return fail('orphan_ledger');
      } else if (WOW_SPEND_LEDGER_INSTALLATION_ENABLED) return fail('ledger_enrollment_required');
      const tasks = new Set<Promise<unknown>>();
      const capturedModule = walletWasmArtifactDigest(), moduleMethods = [walletPrivacySpend.forAsset(this.asset).prepare, walletPrivacySpend.forAsset(this.asset).validatePreparation, walletPrivacySpend.forAsset(this.asset).signExact, walletPrivacySpend.forAsset(this.asset).validateSigned, monero.deriveOutputKeyImage, monero.estimateFee];
      const began = Date.now(), beganMono = performance.now(), generation = this.owner.captureSessionGeneration();
      let session32: string | undefined;
      let last = began, lastMono = beganMono;
      const validUntil = Math.min(began + 30000, wallet.sessionExpiresAtMs ?? Infinity);
      const operationCurrent = (checkReviewBudget = false): boolean => {
        current(); const qualification = qualificationWallets.get(wallet); if (qualification) qualificationCurrent(qualification);
        const now = Date.now(), mono = performance.now();
        if (!Number.isSafeInteger(began) || began < 0 || !Number.isFinite(beganMono) || beganMono < 0 || !Number.isSafeInteger(now) || now < last || !Number.isFinite(mono) || mono < lastMono
          || this.owner.captureSessionGeneration() !== generation
          || canonicalJson(walletWasmArtifactDigest()) !== canonicalJson(capturedModule)
          || moduleMethods.some((fn, index) => fn !== [walletPrivacySpend.forAsset(this.asset).prepare, walletPrivacySpend.forAsset(this.asset).validatePreparation, walletPrivacySpend.forAsset(this.asset).signExact, walletPrivacySpend.forAsset(this.asset).validateSigned, monero.deriveOutputKeyImage, monero.estimateFee][index])) {
          revoked = true; return fail('operation_lifetime_or_module_changed');
        }
        last = now; lastMono = mono;
        const expired = now >= validUntil || mono - beganMono >= validUntil - began;
        if (expired && (!checkReviewBudget || validUntil === wallet.sessionExpiresAtMs)) {
          revoked = true; return fail('operation_lifetime_or_module_changed');
        }
        // Leave at least half the operation budget for the durable signing path.
        return Math.min(validUntil - now, validUntil - began - (mono - beganMono)) < 15_000;
      };
      const admission: WowSpendAdmission = Object.freeze({ asset:this.asset, mode, walletFingerprint: codec.fingerprint, assertCurrent: current,
        assertLegacySpend: () => { current(); if (WalletKeystore.isPortableFollowerOnly(wallet)) return fail('follower_recovery_only');
          if (mode !== 'legacy') return fail('fixed_wallet_producer_unavailable'); },
        excludedKeyImages: () => { current(); return new Set(excluded); },
        close: () => {
          if (closing) return closing;
          closed = true; excluded.clear();
          // Publish the cleanup promise before listener retirement can reenter.
          closing = Promise.resolve().then(async () => { await Promise.allSettled([...tasks]); await retireAdmission(unsubscribe, database, walletLock, profile); });
          return closing;
        },
      });
      admissions.set(admission, wallet);
      if (authenticated && saved && database) sessions.set(admission, {
        provider, broadcast, listOutputs: list, getRandomOutputs: random, getHistory: history, followerBindings: new Map(), controlledBindings: new Map(), signal, deadline: validUntil, monotonicDeadline: beganMono + validUntil - began,
        gate: this, wallet, codec, database, snapshot: authenticated, envelope: saved, admission, current: () => { operationCurrent(); },
        reviewNeedsRenewal: () => operationCurrent(true),
        reviewBinding: [wallet, generation, authenticated.genesis, provider, epoch, binding, clientEpoch, canonicalJson(selected),
          list, random, broadcast, history, clientList, clientRandom, clientSubmit, clientEvidence, clientPrivacyEvidence, clientHistory, clientRequest,
          canonicalJson(capturedModule), ...moduleMethods],
        authority: (revision, prior) => {
          operationCurrent();
          // Legacy signed records include the selection timestamp in their hash.
          // Carry that identifier forward only on the exact authenticated route.
          if (prior && (prior.url !== url || prior.dialect !== dialect)) return fail('original_operation_route');
          return { session32: session32 ??= randomId(), walletGeneration: generation, providerGeneration: epoch!, clientGeneration: clientEpoch!,
          backendIdentity32: prior?.backendIdentity32 ?? wowLedgerDigest(new TextEncoder().encode(canonicalJson({url:selected.url,apiStyle:selected.apiStyle}))), url: url!, dialect: dialect!, fence: sessions.get(admission)!.snapshot.fence,
          reservationRevision: revision, validUntil: String(Math.floor(validUntil / 1000)) }; },
        excluded, tasks, confirmedOrdinary: new Set(), busy: false, poisoned: false, rotated: false,
      });
      return admission;
    } catch (error) {
      closed = true;
      await retireAdmission(unsubscribe, database, walletLock, profile);
      throw error;
    }
  }
  /** Fixed read-only archive source. Returns only authenticated ciphertext after releasing both locks. */
  async captureFollowerBackupSnapshot(wallet: UnlockedWallet): Promise<NativeFollowerBackupBundle['wow']> {
    let admission: WowSpendAdmission | undefined;
    let result: NativeFollowerBackupBundle['wow'] | undefined;
    let failed = false, primary: unknown;
    const cleanup: unknown[] = [];
    try {
      admission = await this.enter(wallet);
      const session = sessions.get(admission);
      if (admission.mode !== 'ledger' || !session || session.gate !== this || session.wallet !== wallet) return fail('ledger_enrollment_required');
      admission.assertCurrent();
      const latch = await presence(this.storage, privacyLedgerLatchKey(wallet.fingerprint,this.asset)); admission.assertCurrent();
      if (!latch.present) return fail('enrollment_missing');
      const enrolled = marker(latch.value, session.codec);
      if (enrolled.state !== 'Enrolled' || enrolled.genesis !== session.snapshot.genesis) return fail('enrollment_schema');
      const envelope = await session.database.read(session.codec.namespace); admission.assertCurrent();
      if (!envelope || !equalEnvelope(envelope, session.envelope)) return fail('ledger_snapshot_changed');
      session.codec.open(envelope); admission.assertCurrent();
      result = Object.freeze({ ledger: Object.freeze(encodeSpendLedgerBackup(envelope)),
        latch: Object.freeze({ ...enrolled, state: 'Enrolled' as const }) });
    } catch (error) { failed = true; primary = error; }
    finally { try { await admission?.close(); } catch (error) { cleanup.push(error); } }
    if (failed) { if (cleanup.length) throw new AggregateError([primary, ...cleanup], 'WOW snapshot and retirement failed'); throw primary; }
    if (cleanup.length) throw new AggregateError(cleanup, 'WOW snapshot retirement failed');
    if (!result) return fail('ledger_snapshot_missing');
    return result;
  }
  private operationSession(admission: WowSpendAdmission, binding?: NativeFollowerWowFundingBinding, reference: WowSpendOperationRef | null = null, phase: NativeFollowerWowFundingPhase = 'query'): OperationSession {
    const owned = sessions.get(admission);
    if (owned && WalletKeystore.isPortableFollowerOnly(owned.wallet)) return fail('follower_recovery_only');
    // Source-owned closure only. No caller option, JSON or configured module enables it.
    if (!WOW_ORDINARY_OPERATION_PRODUCER_ENABLED && !qualifiedAdmission(this, admission) && !binding) return fail('ordinary_operation_source_closed');
    const session = sessions.get(admission);
    if (!session || session.gate !== this || WalletKeystore.privacySpendGateFor(session.wallet,this.asset) !== this || admission.mode !== 'ledger') return fail('admission_required');
    session.current(); if (binding) followerFacts(session, binding, reference, phase);
    if (session.poisoned) return fail('operation_queue_unavailable');
    if (walletWasmArtifactDigest().state !== 'ready') return fail('wallet_module_unqualified');
    return session;
  }
  reserveOrdinary(admission: WowSpendAdmission, input: WowSpendPlan, controlled?: AdmittedSend, queryPermit?: typeof controlledQueryPermit, maker?: {permit: typeof makerOrderPermit; operation32: string}): { readonly reference: WowSpendOperationRef; readonly committed: Promise<WowSpendOperationSummary> } {
    const session = this.operationSession(admission);
    let claim: ReturnType<typeof controlledClaims.get>;
    if (controlled) {
      const owned = assertAdmittedSendOwner(controlled);
      assertControlledWow(session, owned, owned.context.destination, owned.context.requestedAmountAtomic, owned.context.sweep);
      claim = controlledClaims.get(owned);
      if (claim) {
        if (queryPermit !== controlledQueryPermit || claim.session !== session || claim.state !== 'query') return fail('controlled_reference_required');
      } else {
        if (queryPermit === controlledQueryPermit) return fail('controlled_reference_required');
        claim = { session, reference: null, state: 'query' };
        controlledClaims.set(owned, claim);
      }
    }
    try {
      const sweep = exactOrdinarySweepPlans.delete(input);
      const plan = validateWowSpendPlan(input);
      if (session.busy || session.snapshot.operations.length >= WOW_LEDGER_MAX_OPERATIONS && !session.snapshot.operations.some(row => wowHistoryEligible(row) && wowReleasedUnsigned(row))) return fail('operation_capacity');
      if (controlled) {
        assertControlledWow(session, controlled, plan.recipient.address, controlled.context.requestedAmountAtomic, controlled.context.sweep);
        if (!controlled.context.sweep && plan.recipient.amount !== controlled.context.requestedAmountAtomic) return fail('controlled_binding_changed');
      }
      const qualification = qualifiedAdmission(this, admission);
      if (!qualification) assertNoUnresolvedOrdinary(session);
      assertLocalOrdinaryOwnership(session, plan);
      ordinaryWowStorageBudget(session.snapshot, plan);
      if (maker && (maker.permit !== makerOrderPermit || this.asset !== 'xmr' || !controlled ||
          !/^[0-9a-f]{64}$/.test(maker.operation32) || allWowLedgerRows(session.snapshot).some(row => row.id32 === maker.operation32)))
        return fail('controlled_reference_required');
      const id = maker?.operation32 ?? randomId(), reference = operationRef(session, id);
      if (controlled && claim) {
        claim.reference = reference; claim.state = 'reserved';
        controlledRefs.set(reference, controlled); session.controlledBindings.set(id, controlled);
      }
      const committed = queueOperation(session, async () => {
        await rotateOperationFence(session); session.current();
        if (session.snapshot.operations.length >= WOW_LEDGER_MAX_OPERATIONS) await persistOperationSnapshot(session, archiveWowLedgerRows(session.snapshot));
        if (!qualification) assertNoUnresolvedOrdinary(session);
        if (controlled) {
          assertControlledReference(session, controlled, reference);
          assertControlledWow(session, controlled, plan.recipient.address, controlled.context.requestedAmountAtomic, controlled.context.sweep);
        }
        const row: WowSpendRecord = { id32: id, kind: privacySpendKind(this.asset,controlled?'Controlled':'Ordinary'), ...(sweep ? { sweep: true as const } : {}), phase: 'Reserved', plan, planDigest32: wowSpendPlanDigest(plan),
          authorityHistory: [session.authority(session.snapshot.revision + 1)], preparation: null, signed: null, observation: null };
        await persistOperationSnapshot(session, { ...session.snapshot, revision: session.snapshot.revision + 1, operations: [...session.snapshot.operations, row] });
        return operationSummary(operationRow(session, reference));
      });
      return Object.freeze({ reference, committed });
    } catch (error) {
      if (claim?.state === 'query') claim.state = 'refused';
      throw error;
    }
  }
  /** Observe owned, unreserved XMR inputs, under the same lease and selection rules as funding. */
  inspectXmrMakerInventory(admission: WowSpendAdmission, excluded: ReadonlySet<string>, orderId?: string) {
    const session = this.operationSession(admission);
    if (this.asset !== 'xmr') return fail('asset_scope');
    return queueOperation(session, async () => {
      if (orderId !== undefined) {
        const operation = xmrMakerOperationId(session.wallet.fingerprint, orderId);
        const saved = session.snapshot.operations.find(row => row.id32 === operation);
        if (saved) {
          if (saved.kind !== 'ControlledXmr' || saved.signed?.attempts.length || saved.retry)
            return fail('controlled_binding_changed');
          return saved.plan.inputs.map(input => Object.freeze({globalIndex:Number(input.globalIndex),
            publicKey32:input.publicKey32, commitment32:input.commitment32, keyImage32:input.keyImage32, amount:input.amount}));
        }
      }
      await refreshObservedOrdinary(session);
      assertNoUnresolvedOrdinary(session);
      const { eligible, images } = await ordinaryFundingOutputs(session, excluded);
      return eligible.map(output => Object.freeze({
        globalIndex: output.global_index, publicKey32: output.public_key,
        commitment32: output.rct, keyImage32: images.get(output.public_key)!, amount: output.amount,
      }));
    });
  }
  /** Check before creating an external draft. No reservation, signing or funding authority.
   * reserveOrdinaryWalletSend independently checks again under its own admission. */
  async checkOrdinaryAvailability(admission: WowSpendAdmission): Promise<void> {
    const session = this.operationSession(admission);
    if (session.busy) return fail('ordinary_operation_unresolved');
    await refreshObservedOrdinary(session);
    assertNoUnresolvedOrdinary(session);
  }
  /** The fixed wallet producer reads the pinned WOW source and reserves its exact inputs. */
  async reserveOrdinaryWalletSend(admission: WowSpendAdmission, request: Readonly<{ recipient: string; amountAtomic: string; sweep: boolean; excludedKeyImages: ReadonlySet<string>; authorizeFee?: (planJson: string) => Promise<void | (() => void)> }>, controlled?: AdmittedSend): Promise<Readonly<{ admission: WowSpendAdmission; reference: WowSpendOperationRef; summary: WowSpendOperationSummary; amountAtomic: string }>> {
    let session = this.operationSession(admission), renewed: WowSpendAdmission | undefined;
    if (!controlled && typeof request?.authorizeFee !== 'function') return fail('ordinary_fee_consent_required');
    const authorizeFee = request?.authorizeFee;
    if (typeof request?.recipient !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{1,256}$/.test(request.recipient)
      || typeof request.amountAtomic !== 'string' || !(request.sweep ? /^(0|[1-9][0-9]{0,19})$/ : /^[1-9][0-9]{0,19}$/).test(request.amountAtomic)
      || BigInt(request.amountAtomic) > 0xffff_ffff_ffff_ffffn || typeof request.sweep !== 'boolean'
      || !(request.excludedKeyImages instanceof Set) || [...request.excludedKeyImages].some(value => !/^[0-9a-f]{64}$/.test(value))) return fail('ordinary_request_scope');
    if (controlled) {
      assertControlledWow(session, controlled, request.recipient, request.amountAtomic, request.sweep);
      if (controlledClaims.has(controlled)) return fail('controlled_reference_required');
      controlledClaims.set(controlled, { session, reference: null, state: 'query' });
    }
    const { recipient, sweep } = request;
    const amount = BigInt(request.amountAtomic), excluded = new Set(request.excludedKeyImages);
    const planFor = async (candidate: OperationSession) => {
      if (candidate.busy) return fail('ordinary_operation_unresolved');
      await refreshObservedOrdinary(candidate); candidate.current();
      assertNoUnresolvedOrdinary(candidate);
      if (candidate.snapshot.operations.length >= WOW_LEDGER_MAX_OPERATIONS) await queueOperation(candidate, () => makeOrdinaryHistorySpace(candidate));
      return queryOrdinaryPlan(candidate, recipient, amount, sweep, excluded);
    };
    try {
      let plan = await planFor(session);
      session.current(); const planJson = JSON.stringify(plan);
      let commitFeeApproval: void | (() => void) = undefined;
      if (controlled) await controlled.authorizeFeePlan({asset:this.asset,sourceAddress:session.wallet.addresses[this.asset],destination:plan.recipient.address,
        amountAtomic:plan.recipient.amount,maxFeeAtomic:plan.maxFee,inputIds:plan.inputs.map(input=>input.keyImage32),sweep});
      else commitFeeApproval = await authorizeFee!(planJson);
      if (request.authorizeFee !== authorizeFee || JSON.stringify(plan) !== planJson) return fail('ordinary_fee_plan_changed');

      // A slow review can use one fresh lease. This branch runs before calling reserve,
      // where even a rejected commit may already have written a durable reservation.
      if (!controlled && session.reviewNeedsRenewal()) {
        const binding = session.reviewBinding, terms = ordinaryReviewTerms(plan);
        await admission.close();
        renewed = await this.enter(session.wallet, session.signal);
        session = this.operationSession(renewed);
        if (binding.some((value, index) => value !== session.reviewBinding[index])) return fail('ordinary_fee_review_source_changed');
        const refreshed = await planFor(session);
        // Send Max computes the exact fee from a particular set of decoys.
        // Recheck ownership, available inputs and fee policy, then keep the
        // reviewed ring and amount together if only the new sample differed.
        if (sweep) {
          const sameReview = { ...refreshed, maxFee:plan.maxFee,
            recipient:{...refreshed.recipient,amount:plan.recipient.amount} };
          if (ordinaryReviewTerms(sameReview) !== terms ||
              BigInt(refreshed.recipient.amount)+BigInt(refreshed.maxFee) !==
              BigInt(plan.recipient.amount)+BigInt(plan.maxFee)) return fail('ordinary_fee_plan_changed');
        } else plan = refreshed;
        if (ordinaryReviewTerms(plan) !== terms) return fail('ordinary_fee_plan_changed');
      }
      session.current();
      if (session.busy) return fail('ordinary_operation_unresolved');
      assertNoUnresolvedOrdinary(session);
      commitFeeApproval?.();
      const held = renewed ?? admission;
      const reserved = this.reserveOrdinary(held, plan, controlled, controlled ? controlledQueryPermit : undefined);
      return Object.freeze({ admission: held, reference: reserved.reference, summary: await reserved.committed, amountAtomic: plan.recipient.amount });
    } catch (error) {
      const claim = controlled && controlledClaims.get(controlled);
      if (claim?.state === 'query') claim.state = 'refused';
      try { await renewed?.close(); } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'Privacy fee review and retirement failed.');
      }
      throw error;
    }
  }
  /** Read only the unresolved ordinary rows of this authenticated wallet and current selected source. */
  listOrdinaryRecovery(admission: WowSpendAdmission, page = 0, operationId32?: string): readonly WowOrdinaryRecoverySummary[] {
    const session = this.operationSession(admission); session.current();
    if (!Number.isSafeInteger(page) || page < 0 || operationId32 !== undefined && !/^[0-9a-f]{64}$/.test(operationId32)) return fail('operation_identity');
    const selected = operationId32 ? allWowLedgerRows(session.snapshot).filter(row => row.id32 === operationId32)
      : page === 0 ? session.snapshot.operations : session.snapshot.history?.[page - 1]?.operations ?? [];
    const rows = selected.filter(row => row.kind !== privacySpendKind(row.plan.asset,'Follower')
      && row.phase !== 'ReleasedBeforePreparation' && row.phase !== 'ReleasedBeforeSigning')
      .map(row => Object.freeze({ operation32: row.id32, planDigest32: row.planDigest32,
        kind: row.kind as WowOrdinaryRecoverySummary['kind'], phase: row.phase, recipient: row.plan.recipient.address,
        amountAtomic: row.plan.recipient.amount, maxFeeAtomic: row.plan.maxFee, feeAtomic: row.preparation?.feeAtoms ?? null,
        transaction32: row.signed?.txid ?? null, attempt: row.observation?.kind === 'confirmed-own' ? 'confirmed' as const :
          row.observation?.kind === 'conflicting-spend' ? 'conflict' as const :
          row.retry?.state ?? row.signed?.attempts.at(-1)?.state ?? 'none' }));
    session.current(); return Object.freeze(rows);
  }
  /** Retire only an interrupted ordinary reservation. This produces no spend
   * reference and grants no authority to prepare, sign or submit. */
  releaseUnsignedOrdinary(admission: WowSpendAdmission, expected: WowOrdinaryRecoverySummary): Promise<void> {
    const session = this.operationSession(admission);
    const { operation32, planDigest32, phase, kind } = expected;
    return queueOperation(session, async () => {
      const row = session.snapshot.operations.find(item => item.id32 === operation32);
      if (!row || row.planDigest32 !== planDigest32 || row.phase !== phase || row.kind !== kind)
        return fail('ledger_snapshot_changed');
      if (row.kind !== privacySpendKind(this.asset, 'Ordinary') || row.plan.asset !== this.asset ||
          (phase !== 'Reserved' && phase !== 'PreparingStarted') || row.preparation !== null || row.signed !== null)
        return fail('release_after_preparation');
      const origin = row.authorityHistory.at(-1)!;
      const current = session.authority(session.snapshot.revision + 1);
      if (origin.url !== current.url || origin.dialect !== current.dialect) return fail('original_operation_route');
      await rotateOperationFence(session);
      const released = phase === 'Reserved' ? 'ReleasedBeforePreparation' : 'ReleasedBeforeSigning';
      await persistOperationRow(session, transitionWowSpendRecord(row, released));
    });
  }
  resumeOrdinary(admission: WowSpendAdmission, operationId32: string): Promise<WowSpendOperationRef> {
    const session = this.operationSession(admission);
    if (typeof operationId32 !== 'string' || !/^[0-9a-f]{64}$/.test(operationId32)) return fail('operation_identity');
    return queueOperation(session, async () => {
      const original = allWowLedgerRows(session.snapshot).find(row => row.id32 === operationId32);
      if (!original || ![privacySpendKind(this.asset,'Ordinary'),privacySpendKind(this.asset,'Controlled')].includes(original.kind) || (original.phase === 'ReleasedBeforePreparation' || original.phase === 'ReleasedBeforeSigning')) return fail('operation_missing');
      if (original.kind === privacySpendKind(original.plan.asset,'Controlled') && original.phase !== 'Signed') return fail('controlled_reference_required');
      const source = original.authorityHistory.at(-1)!, actual = session.authority(session.snapshot.revision + 1, source);
      if (source.url !== actual.url || source.dialect !== actual.dialect || source.backendIdentity32 !== actual.backendIdentity32)
        return fail('original_operation_route');
      if (!session.snapshot.operations.some(row => row.id32 === operationId32)) {
        if (original.phase !== 'Signed') return fail('historical_operation_read_only');
        session.current(); return operationRef(session, operationId32);
      }
      await rotateOperationFence(session);
      // Signed ordinary recovery needs no unbounded authority-history append. Schema 2
      // makes old writers refuse before any retry checkpoint is recorded.
      if (original.kind === privacySpendKind(original.plan.asset,'Ordinary') && original.phase === 'Signed') {
        if (session.snapshot.schema === 1) await persistOperationSnapshot(session, { ...session.snapshot, schema: 2, revision: session.snapshot.revision + 1 });
        session.current(); return operationRef(session, operationId32);
      }
      if (original.authorityHistory.length >= 32) return fail('original_operation_route');
      const row = { ...original, authorityHistory: [...original.authorityHistory, session.authority(session.snapshot.revision + 1, source)] };
      await persistOperationRow(session, row);
      return operationRef(session, operationId32);
    });
  }
  reserveFollower(admission: WowSpendAdmission, binding: NativeFollowerWowFundingBinding): Promise<Readonly<{ reference: WowSpendOperationRef; summary: WowSpendOperationSummary }>> {
    const session = this.operationSession(admission, binding);
    return queueOperation(session, async () => {
      if (session.snapshot.operations.length >= WOW_LEDGER_MAX_OPERATIONS) return fail('operation_capacity');
      const queried = await queryFollowerPlan(session, binding); followerFacts(session, binding, null, 'reserve');
      await rotateOperationFence(session, { binding, reference: null, phase: 'reserve' }); followerFacts(session, binding, null, 'reserve');
      const id = randomId(), reference = operationRef(session, id);
      const row: WowSpendRecord = { id32: id, kind: privacySpendKind(this.asset,'Follower'), purpose: queried.purpose, phase: 'Reserved', plan: queried.plan,
        planDigest32: wowSpendPlanDigest(queried.plan), authorityHistory: [session.authority(session.snapshot.revision + 1)], preparation: null, signed: null, observation: null };
      await persistOperationSnapshot(session, { ...session.snapshot, revision: session.snapshot.revision + 1, operations: [...session.snapshot.operations, row] }, { binding, reference: null, phase: 'reserve' });
      followerFacts(session, binding, null, 'reserve');
      associateNativeFollowerWowFundingOperation(binding, session.wallet, admission, reference, queried.queryDigest32);
      session.followerBindings.set(id, { binding, reference }); followerRow(session, operationRow(session, reference), 'reserve');
      return Object.freeze({ reference, summary: operationSummary(operationRow(session, reference)) });
    });
  }
  resumeFollower(admission: WowSpendAdmission, binding: NativeFollowerWowFundingBinding, operationId32: string): Promise<WowSpendOperationRef> {
    const session = this.operationSession(admission, binding, null, 'reconcile');
    return queueOperation(session, async () => {
      followerFacts(session, binding, null, 'reconcile');
      if (!/^[0-9a-f]{64}$/.test(operationId32)) return fail('operation_identity');
      const row = session.snapshot.operations.find(value => value.id32 === operationId32);
      if (!row || row.kind !== privacySpendKind(row.plan.asset,'Follower') || !row.purpose) return fail('follower_binding_required');
      const reference = operationRef(session, row.id32);
      associateNativeFollowerWowFundingOperation(binding, session.wallet, admission, reference, row.purpose.queryDigest32);
      session.followerBindings.set(row.id32, { binding, reference }); followerRow(session, row, 'reconcile');
      const original = row.authorityHistory.at(-1)!, actual = session.authority(session.snapshot.revision + 1, original);
      if (original.url !== actual.url || original.dialect !== actual.dialect || original.backendIdentity32 !== actual.backendIdentity32 || row.authorityHistory.length >= 32) return fail('original_operation_route');
      await rotateOperationFence(session, { binding, reference, phase: 'reconcile' }); followerRow(session, operationRow(session, reference), 'reconcile');
      await persistOperationRow(session, { ...row, authorityHistory: [...row.authorityHistory, session.authority(session.snapshot.revision + 1, original)] }, 'reconcile');
      followerRow(session, operationRow(session, reference), 'reconcile'); return reference;
    });
  }
  prepareFollowerAndSignExact(admission: WowSpendAdmission, reference: WowSpendOperationRef, binding: NativeFollowerWowFundingBinding): Promise<WowSpendOperationSummary> {
    const session = this.operationSession(admission, binding, reference, 'prepare');
    requireFollowerReference(session, operationRow(session, reference), reference, binding, 'prepare');
    return queueOperation(session, () => prepareSignOperation(session, reference));
  }
  broadcastFollowerSignedOnce(admission: WowSpendAdmission, reference: WowSpendOperationRef, binding: NativeFollowerWowFundingBinding): Promise<WowSignedBroadcastSummary> {
    const session = this.operationSession(admission, binding, reference, 'broadcast');
    requireFollowerReference(session, operationRow(session, reference), reference, binding, 'broadcast');
    return queueOperation(session, () => broadcastCachedSigned(session, reference));
  }
  reconcileFollowerSignedAttempt(admission: WowSpendAdmission, reference: WowSpendOperationRef, binding: NativeFollowerWowFundingBinding): Promise<WowSignedBroadcastSummary> {
    const session = this.operationSession(admission, binding, reference, 'reconcile');
    requireFollowerReference(session, operationRow(session, reference), reference, binding, 'reconcile');
    return queueOperation(session, () => reconcileCachedSigned(session, reference));
  }
  prepareAndSignExact(admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<WowSpendOperationSummary> {
    const session = this.operationSession(admission), row = ordinaryOperationRow(session, reference);
    if (row.kind === privacySpendKind(row.plan.asset,'Controlled')) {
      const controlled = controlledRefs.get(reference);
      if (!controlled) return fail('controlled_reference_required');
      assertControlledReference(session, controlled, reference);
      assertControlledWow(session, controlled, row.plan.recipient.address, controlled.context.requestedAmountAtomic, controlled.context.sweep);
    }
    return queueOperation(session, () => {
      if (row.kind === privacySpendKind(row.plan.asset,'Controlled')) {
        const controlled = controlledRefs.get(reference)!;
        assertControlledReference(session, controlled, reference);
        assertControlledWow(session, controlled, row.plan.recipient.address, controlled.context.requestedAmountAtomic, controlled.context.sweep);
      }
      return prepareSignOperation(session, reference);
    });
  }
  broadcastSignedOnce(admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<WowSignedBroadcastSummary> {
    const session = this.operationSession(admission), row = ordinaryOperationRow(session, reference);
    if (row.kind === privacySpendKind(row.plan.asset,'Controlled')) return fail('controlled_reference_required');
    return queueOperation(session, () => broadcastCachedSigned(session, reference));
  }
  /** Reserve or reopen the exact funding transaction for a privately authenticated maker order. */
  async reserveXmrMakerDraft(admission: WowSpendAdmission, orderId: string, controlled: AdmittedSend,
    excluded: ReadonlySet<string>, feeLimit: bigint, verifyInputs: (inputs: readonly WowSpendPlan['inputs'][number][]) => Promise<void>) {
    const session = this.operationSession(admission);
    if (this.asset !== 'xmr' || !/^[0-9a-f]{32}$/.test(orderId) || controlled.context.sweep || feeLimit <= 0n || feeLimit > 0xffff_ffff_ffff_ffffn ||
        controlled.review.operationId !== orderId || controlledClaims.has(controlled)) return fail('controlled_reference_required');
    const {destination, requestedAmountAtomic} = controlled.context;
    assertControlledWow(session, controlled, destination, requestedAmountAtomic, false);
    const id = xmrMakerOperationId(session.wallet.fingerprint, orderId);
    const prior = allWowLedgerRows(session.snapshot).find(row => row.id32 === id);
    if (prior && (prior.kind !== 'ControlledXmr' || prior.plan.recipient.address !== destination ||
        prior.plan.recipient.amount !== requestedAmountAtomic || prior.signed?.attempts.length || prior.retry ||
        !['Reserved', 'Prepared', 'SigningStarted', 'Signed'].includes(prior.phase))) return fail('controlled_binding_changed');
    if (prior) {
      const original = prior.authorityHistory[0]!, actual = session.authority(session.snapshot.revision + 1, original);
      if (actual.backendIdentity32 !== original.backendIdentity32 || actual.url !== original.url || actual.dialect !== original.dialect)
        return fail('original_operation_route');
    } else {
      await refreshObservedOrdinary(session);
      assertNoUnresolvedOrdinary(session);
      if (session.snapshot.operations.length >= WOW_LEDGER_MAX_OPERATIONS) await queueOperation(session, () => makeOrdinaryHistorySpace(session));
    }
    const plan = prior?.plan ?? await queryOrdinaryPlan(session, destination, BigInt(requestedAmountAtomic), false, excluded, feeLimit);
    await verifyInputs(plan.inputs);
    session.current(); controlled.assertCurrent();
    await controlled.authorizeFeePlan({asset:'xmr', sourceAddress:session.wallet.addresses.xmr, destination,
      amountAtomic:requestedAmountAtomic, maxFeeAtomic:plan.maxFee, inputIds:plan.inputs.map(input => input.keyImage32), sweep:false});
    if (!prior) {
      const reserved = this.reserveOrdinary(admission, plan, controlled, undefined, {permit:makerOrderPermit, operation32:id});
      await reserved.committed;
      return reserved.reference;
    }
    const reference = operationRef(session, id);
    session.current();
    controlledClaims.set(controlled, {session, reference, state:'reserved'});
    controlledRefs.set(reference, controlled);
    session.controlledBindings.set(id, controlled);
    return reference;
  }
  /** Mirror the native maker host's write-ahead relay and exact daemon acknowledgment. */
  acknowledgeXmrMakerRelay(admission: WowSpendAdmission, orderId: string, txid: string, amount: string, submitted: boolean) {
    const session = this.operationSession(admission);
    if (this.asset !== 'xmr') return fail('asset_scope');
    return queueOperation(session, async () => {
      const id = xmrMakerOperationId(session.wallet.fingerprint, orderId);
      const row = session.snapshot.operations.find(value => value.id32 === id);
      if (!row || row.kind !== 'ControlledXmr' || row.phase !== 'Signed' || row.signed?.txid !== txid ||
          row.plan.recipient.amount !== amount || row.retry) return fail('signed_binding');
      validateCachedSigned(session, row);
      const original = row.authorityHistory[0]!, authority = session.authority(session.snapshot.revision + 1, original);
      if (original.backendIdentity32 !== authority.backendIdentity32 || original.url !== authority.url || original.dialect !== authority.dialect)
        return fail('original_operation_route');
      const attempt = row.signed.attempts.at(-1);
      if (attempt?.state === 'submitted' || !submitted && attempt) return;
      if (submitted && attempt?.state === 'unknown') {
        const evidence = await observeOrdinaryInclusion(session, row);
        session.current();
        if (evidence) {
          const observation = {kind:'confirmed-own' as const, transaction32:txid,
            sourceAnchor32:evidence.sourceAnchor32, keyImages:row.plan.inputs.map(input => input.keyImage32)};
          await persistOperationRow(session, {...row, observation}, 'reconcile');
          session.confirmedOrdinary.add(row.id32);
        }
        return;
      }
      if (submitted) {
        if (!attempt || attempt.state !== 'intent') return fail('attempt_binding');
        await persistOperationRow(session, settleWowBroadcastIntent(row, attempt.id32, 'submitted'), 'broadcast');
      } else {
        const next = appendWowBroadcastIntent({...row, authorityHistory:[...row.authorityHistory, authority]}, {
          id32:randomId(), wireDigest32:row.signed.wireDigest32, authority, state:'intent'});
        await persistOperationRow(session, next, 'broadcast');
      }
    });
  }
  /** Deliver the unrelayed wire and its verified transfer key to the maker checkpoint owner. */
  checkpointControlledXmrDraft(admission: WowSpendAdmission, reference: WowSpendOperationRef,
    controlled: AdmittedSend, checkpoint: (txid: string, wire: Uint8Array, proof: Uint8Array, fee: string) => Promise<void>): Promise<void> {
    const session = this.operationSession(admission);
    return queueOperation(session, async () => {
      const row = ordinaryOperationRow(session, reference);
      if (this.asset !== 'xmr' || row.kind !== privacySpendKind('xmr', 'Controlled') ||
          row.phase !== 'Signed' || !row.signed || !row.preparation || row.signed.attempts.length || row.retry)
        return fail('controlled_reference_required');
      assertControlledReference(session, controlled, reference);
      assertControlledWow(session, controlled, row.plan.recipient.address, row.plan.recipient.amount, false);
      validateCachedSigned(session, row);
      const recipe = hexToBytes(row.preparation.recipeHex), wire = hexToBytes(row.signed.wireHex);
      const view = new Uint8Array(session.wallet.keys.xmr.privateViewKey);
      const spend = new Uint8Array(session.wallet.keys.xmr.privateSpendKey);
      let proof: Uint8Array | undefined;
      try {
        proof = walletPrivacySpend.recoverXmrTransferProof(wowSpendContext(session.snapshot, row),
          recipe, wire, row.signed.txid, view, spend);
        recipe.fill(0); view.fill(0); spend.fill(0);
        session.current(); controlled.assertCurrent();
        assertControlledReference(session, controlled, reference);
        await checkpoint(row.signed.txid, wire, proof, row.preparation.feeAtoms);
        session.current();
      } finally {
        recipe.fill(0); wire.fill(0); proof?.fill(0); view.fill(0); spend.fill(0);
      }
    });
  }
  broadcastControlledSignedOnce(admission: WowSpendAdmission, reference: WowSpendOperationRef, controlled: AdmittedSend): Promise<Readonly<{ outcome: Awaited<ReturnType<typeof submitControlled>>; broadcast: WowSignedBroadcastSummary }>> {
    const session = this.operationSession(admission), row = ordinaryOperationRow(session, reference);
    if (row.kind !== privacySpendKind(row.plan.asset,'Controlled')) return fail('controlled_reference_required');
    assertControlledReference(session, controlled, reference);
    assertControlledWow(session, controlled, row.plan.recipient.address, controlled.context.requestedAmountAtomic, controlled.context.sweep);
    return queueOperation(session, async () => {
      const saved = ordinaryOperationRow(session, reference);
      if (saved.kind !== privacySpendKind(saved.plan.asset,'Controlled') || saved.phase !== 'Signed' || !saved.signed || !saved.preparation)
        return fail('controlled_reference_required');
      assertControlledReference(session, controlled, reference);
      assertControlledWow(session, controlled, saved.plan.recipient.address, controlled.context.requestedAmountAtomic, controlled.context.sweep);
      const statement = preparedSend(controlled, { asset: this.asset, walletFingerprint: session.wallet.fingerprint,
        sourceAddress: session.wallet.addresses[this.asset], destination: saved.plan.recipient.address,
        amountAtomic: saved.plan.recipient.amount, feeAtomic: saved.preparation.feeAtoms,
        inputIds: saved.plan.inputs.map(input => input.keyImage32), signedWire: saved.signed.wireHex, txid: saved.signed.txid });
      if (statement.wireSha256 !== saved.signed.wireDigest32) return fail('signed_binding');
      const outcome = await submitControlled(controlled, statement, async () => {
        const sent = await broadcastCachedSigned(session, reference);
        return sent.state === 'submitted';
      });
      return Object.freeze({ outcome, broadcast: signedBroadcastSummary(operationRow(session, reference)) });
    });
  }
  /** Explicitly re-submit only the authenticated wire already held by this ordinary operation. */
  retryOrdinarySigned(admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<WowSignedBroadcastSummary> {
    const session = this.operationSession(admission), initial = ordinaryOperationRow(session, reference);
    if (initial.kind !== privacySpendKind(initial.plan.asset,'Ordinary')) return Promise.reject(new WowLedgerRefusal('ordinary_retry_required'));
    return queueOperation(session, async () => {
      let row = ordinaryOperationRow(session, reference); validateCachedSigned(session, row);
      if (session.snapshot.schema === 1 || row.observation || !row.signed!.attempts.length || row.signed!.attempts.some(item => item.state === 'submitted') || row.retry?.state === 'submitted') return fail('retry_unavailable');
      const origin = row.authorityHistory[0]!, actual = session.authority(session.snapshot.revision + 1, origin);
      if (origin.url !== actual.url || origin.dialect !== actual.dialect || origin.backendIdentity32 !== actual.backendIdentity32) return fail('original_operation_route');
      const prior = row.retry;
      if (prior && prior.count >= Number.MAX_SAFE_INTEGER) return fail('retry_counter_exhausted');
      const retry = { count: prior ? prior.count + 1 : 1, previous32: prior ? wowRetryDigest(prior,row.plan.asset) : wowRetryAnchor(row), id32: randomId(), wireDigest32: row.signed!.wireDigest32, authority: actual, state: 'intent' as const };
      await persistOperationRow(session, { ...row, retry }, 'broadcast');
      row = ordinaryOperationRow(session, reference); validateCachedSigned(session, row); session.current();
      const timeoutMs = Math.min(10000, session.deadline - Date.now(), session.monotonicDeadline - performance.now());
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return fail('operation_lifetime_or_module_changed');
      const io = ownWowBoundedIo(session); let invoked = false, acknowledged = false, caught = false, primary: unknown;
      const options: BoundedReadOptions = { signal: session.signal, timeoutMs, maxResponseBytes: 4096, assertCurrent: session.current, trackTerminal: io.trackTerminal };
      try { session.current(); invoked = true; const result = await session.broadcast.call(session.provider, row.signed!.wireHex, options); session.current();
        acknowledged = actual.dialect === 'namespaced' && !result.error && result.data?.success === true && result.data.status === 'OK';
      } catch (error) { caught = true; primary = error; }
      const cleanup = await io.finish(invoked);
      if (caught) { if (cleanup.length) throw new AggregateError([primary, ...cleanup], 'WOW retry failed with cleanup refusal.'); throw primary; }
      if (cleanup.length) throw new AggregateError(cleanup, 'WOW retry cleanup refused.');
      session.current(); const saved = ordinaryOperationRow(session, reference);
      if (!saved.retry || saved.retry.id32 !== retry.id32 || saved.retry.state !== 'intent') return fail('retry_binding');
      await persistOperationRow(session, { ...saved, retry: { ...saved.retry, state: acknowledged ? 'submitted' : 'unknown' } }, 'broadcast');
      session.current(); return signedBroadcastSummary(ordinaryOperationRow(session, reference));
    });
  }
  reconcileSignedAttempt(admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<WowSignedBroadcastSummary> {
    const session = this.operationSession(admission); ordinaryOperationRow(session, reference);
    return queueOperation(session, () => reconcileCachedSigned(session, reference));
  }
  /** Recheck the exact saved signature and block membership; an absent report remains unknown. */
  observeOrdinarySigned(admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<Readonly<{state:'confirmed'|'conflicted'|'unknown';confirmations:number|null;chainworkVerified:false}>> {
    const session=this.operationSession(admission),row=ordinaryOperationRow(session,reference);
    if(row.kind===privacySpendKind(row.plan.asset,'Follower')||row.phase!=='Signed'||!row.signed?.attempts.length)return fail('operation_phase');
    return queueOperation(session,async()=>{
      let saved=ordinaryOperationRow(session,reference);
      const historical = !session.snapshot.operations.some(row => row.id32 === saved.id32);
      if(saved.signed?.attempts.at(-1)?.state==='intent'){await reconcileCachedSigned(session,reference);saved=ordinaryOperationRow(session,reference);}
      const evidence=await observeOrdinaryInclusion(session,saved);session.current();
      if(evidence){const observation={kind:'confirmed-own' as const,transaction32:saved.signed!.txid,sourceAnchor32:evidence.sourceAnchor32,keyImages:saved.plan.inputs.map(input=>input.keyImage32)};
        if (!historical) await persistOperationRow(session,{...saved,observation},'reconcile');session.current();session.confirmedOrdinary.add(saved.id32);
        return Object.freeze({state:'confirmed' as const,confirmations:evidence.confirmations,chainworkVerified:false as const});}
      for(const candidate of await ordinaryConflictCandidates(session,saved)){
        const conflict=await observeOrdinaryConflict(session,saved,candidate);session.current();if(!conflict)continue;
        const observation={kind:'conflicting-spend' as const,transaction32:conflict.transaction32,sourceAnchor32:conflict.sourceAnchor32,keyImages:conflict.keyImages32};
        if (!historical) await persistOperationRow(session,{...saved,observation},'reconcile');session.current();session.confirmedOrdinary.add(saved.id32);
        return Object.freeze({state:'conflicted' as const,confirmations:conflict.confirmations,chainworkVerified:false as const});
      }
      session.confirmedOrdinary.delete(saved.id32);return Object.freeze({state:'unknown' as const,confirmations:null,chainworkVerified:false as const});
    });
  }
  releaseBeforePreparation(admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<void> {
    const session = this.operationSession(admission); ordinaryOperationRow(session, reference);
    return queueOperation(session, async () => { const row = operationRow(session, reference);
      if (row.phase !== 'Reserved') return fail('release_after_preparation');
      await persistOperationRow(session, transitionWowSpendRecord(row, 'ReleasedBeforePreparation'));
    });
  }
  /** The saved phase proves preparation began, but signing never started. */
  releaseInterruptedPreparation(admission: WowSpendAdmission, reference: WowSpendOperationRef): Promise<void> {
    const session = this.operationSession(admission); ordinaryOperationRow(session, reference);
    return queueOperation(session, async () => {
      const row = operationRow(session, reference);
      if (row.kind !== privacySpendKind(row.plan.asset,'Ordinary') || row.phase !== 'PreparingStarted' || row.preparation || row.signed)
        return fail('release_after_preparation');
      await persistOperationRow(session, transitionWowSpendRecord(row, 'ReleasedBeforeSigning'));
    });
  }
  async install(wallet: UnlockedWallet, cancelSignal?: AbortSignal): Promise<void> {
    if (cancelSignal?.aborted) return fail('admission_revoked');
    if (WalletKeystore.isPortableFollowerOnly(wallet)) return fail('follower_recovery_only');
    const campaign=this.asset==='wow'&&WalletKeystore.consumeForwardCampaignInstallation(wallet,this.owner,this.storage,'wow');
    if (!WOW_SPEND_LEDGER_INSTALLATION_ENABLED && !qualifiedWallet(this, wallet) && !campaign) return fail('installation_closed');
    if (WalletKeystore.privacySpendGateFor(wallet,this.asset) !== this) return fail('custodian_admission_required');
    if (storageAuthority(this.storage) !== 'persistent') return fail('persistent_storage_required');
    if (!wallet.seed && !wallet.mnemonic) return fail('enrollment_password_unlock_required');
    const codec = await this.owner.capturePrivacyLedgerCodec(wallet,this.asset), parentSignal = campaign?WalletKeystore.forwardCampaignInstallationSignal(wallet,this.owner,this.storage,'wow'):this.owner.captureSessionSignal(wallet);
    const signal = cancelSignal ? AbortSignal.any([parentSignal, cancelSignal]) : parentSignal;
    if (signal.aborted) return fail('admission_revoked');
    const profile = await lock(WALLET_SPEND_PROFILE_LOCK, 'exclusive', signal);
    let database: Database | null = null;
    const check = () => { if (signal.aborted) return fail('admission_revoked'); if(campaign)WalletKeystore.assertForwardCampaignInstallation(wallet,this.owner,this.storage,'wow'); const qualification = qualificationWallets.get(wallet); if (qualification) qualificationCurrent(qualification); WalletKeystore.assertWowLedgerCodec(codec, wallet); if (WalletKeystore.privacySpendGateFor(wallet,this.asset) !== this) return fail('custodian_admission_required'); };
    try {
      check();
      const key = privacyLedgerLatchKey(codec.fingerprint,this.asset), prior = await presence(this.storage, key); check();
      const interrupted = prior.present ? marker(prior.value, codec) : null;
      if (interrupted ? interrupted.state !== 'Installing' : requiredProfiles.has(key))
        return fail('enrollment_already_required');
      database = await Database.open(signal,false,this.asset); check();
      const existing = database && await database.read(codec.namespace, () => requiredProfiles.add(key));
      if (existing) {
        requiredProfiles.add(key);
        if (!interrupted) return fail('orphan_ledger');
        const genesis = codec.open(existing);
        if (genesis.genesis !== interrupted.genesis || genesis.revision !== 1 ||
            genesis.operations.length || genesis.history?.length) return fail('unexpected_ledger');
      }
      check(); await database?.close(); database = null;
      const installing: Marker = interrupted ?? { schema: 1, fingerprint: codec.fingerprint, namespace: codec.namespace, genesis: randomId(), state: 'Installing' };
      requiredProfiles.add(key);
      await this.storage.set(key, installing); check();
      const written = await presence(this.storage, key); check();
      if (!written.present || canonicalJson(marker(written.value, codec)) !== canonicalJson(installing)) return fail('enrollment_readback');
      database = await Database.open(signal, true,this.asset); check();
      if (!database) return fail('database_missing');
      const priorEnvelope = await database.read(codec.namespace, () => requiredProfiles.add(key));
      if (!equalEnvelope(priorEnvelope,existing)) return fail('unexpected_ledger');
      check();
      const state: WalletWowLedgerSnapshot = { ...privacyAssetHeader(this.asset), schema: 1, namespace: codec.namespace, genesis: installing.genesis, revision: 1, fence: randomId(), operations: [] };
      const envelope = existing ?? codec.seal(state);
      if (!existing) await database.compareReplace(codec.namespace, null, envelope);
      check();
      const readback = await database.read(codec.namespace, () => requiredProfiles.add(key)); check();
      if (!equalEnvelope(readback, envelope)) return fail('exact_readback_required');
      codec.open(readback!);
      const enrolled: Marker = { ...installing, state: 'Enrolled' };
      await this.storage.set(key, enrolled); check();
      const done = await presence(this.storage, key); check();
      if (!done.present || canonicalJson(marker(done.value, codec)) !== canonicalJson(enrolled)) return fail('enrollment_readback');
    } finally { try { await database?.close(); } finally { await profile.close(); } }
  }
}


// A build-selected synthetic owner never brands an externally supplied wallet or admission.
interface QualificationOwner {
  owner: WalletKeystore; gate: WalletWowSpendGate; wallet: UnlockedWallet; signal: AbortSignal;
  generation: number; module: string; active: boolean; case: typeof QUALIFICATION_CASES[number] | 'conflict'; began: number; interruptedWire32: string | null; replayingSign?: boolean; events: QualificationEvent[];
  fault: string | null; faultObserved: boolean;
}
interface QualificationEvent { readonly case: typeof QUALIFICATION_CASES[number] | 'conflict'; readonly boundary: string; readonly phase: WowSpendRecord['phase']; readonly elapsedMs: number }
const qualificationWallets = new WeakMap<UnlockedWallet, QualificationOwner>();
const qualificationErrors = new WeakMap<object, string>();
let qualificationAttempted = false;
const qualificationFaults = new WeakSet<object>();
function qualificationRefuse(cause: string): never {
  const error = new WowLedgerRefusal(cause); qualificationErrors.set(error, cause); throw error;
}
function canonicalQualificationLedgerCause(error: unknown): string | undefined {
  try {
    if (!error || typeof error !== 'object' || Object.getPrototypeOf(error) !== WowLedgerRefusal.prototype) return undefined;
    const cause = Object.getOwnPropertyDescriptor(error, 'cause');
    return cause && Object.hasOwn(cause, 'value') && typeof cause.value === 'string' ? cause.value : undefined;
  } catch { return undefined; }
}
function expectedQualificationLedgerRefusal(error: unknown, cause: string): boolean {
  return canonicalQualificationLedgerCause(error) === cause;
}
const QUALIFICATION_LEDGER_CAUSES = new Set([
  'address', 'admission_required', 'admission_revoked', 'attempt_binding',
  'authority_history', 'backend_selection_required', 'canonical_u64', 'change_ownership',
  'conflicting_holds', 'current_wallet_requires_wow_spend_gate', 'custodian_admission_required', 'database_blocked',
  'database_closed', 'database_missing', 'database_open', 'database_open_revoked',
  'database_open_timeout', 'database_presence_inconsistent', 'database_read', 'database_retirement_failed',
  'database_schema', 'database_write_unknown', 'duplicate_attempt', 'duplicate_input',
  'duplicate_operation', 'enrollment_already_required', 'enrollment_missing', 'enrollment_password_unlock_required',
  'enrollment_readback', 'enrollment_schema', 'enrollment_unknown', 'envelope',
  'exact_readback_required', 'fixed_wallet_producer_unavailable', 'hash', 'indexeddb_required',
  'input_ownership_or_conflict', 'installation_closed', 'installation_incomplete', 'integer',
  'ledger_enrollment_required', 'ledger_genesis_missing', 'ledger_header', 'lock_unavailable',
  'namespace', 'native_preparation_bounds', 'native_preparation_changed', 'native_preparation_result',
  'native_signed_changed', 'native_signed_result', 'native_summary_binding', 'native_summary_bounds',
  'native_summary_schema', 'native_wire_binding', 'native_wire_bounds', 'observation_binding',
  'observer_retirement_failed', 'operation_binding', 'operation_capacity', 'ordinary_fee_consent_required', 'ordinary_fee_plan_changed', 'operation_identity',
  'operation_lifetime_or_module_changed', 'operation_missing', 'operation_phase', 'operation_queue_unavailable',
  'operation_reference_required', 'operation_scope', 'operation_transition', 'ordinary_operation_source_closed',
  'ordinary_query_unavailable', 'ordinary_inputs_unavailable', 'follower_decoy_capacity', 'follower_decoy_conflict', 'qualification_send_refused',
  'original_operation_route', 'orphan_ledger', 'persistent_storage_required', 'phase',
  'plan_balance', 'plan_digest', 'plan_scope', 'preparation_binding',
  'preparation_missing', 'preparation_not_replayable', 'preparation_transition', 'profile_lock_retirement_failed',
  'record_bounds', 'record_schema', 'release_after_preparation', 'revision_conflict',
  'ring_order', 'ring_real', 'routing_changed', 'signed_binding',
  'signed_cache_binding', 'signed_missing', 'signed_transition', 'snapshot_bounds',
  'source', 'storage_authority_required', 'strict_durability_required', 'sweep_source_key',
  'unexpected_ledger', 'wallet_changed', 'wallet_identity', 'wallet_lock_retirement_failed',
  'wallet_module_unqualified', 'web_locks_required', 'wire_bounds',
]);
const QUALIFICATION_DATABASE_CAUSES = new Set(['database_open', 'database_read', 'database_write_unknown', 'strict_durability_required']);
export function wowOrdinaryLedgerQualificationFailure(error: unknown): Readonly<{ cause: string }> {
  try {
    const owned = error && typeof error === 'object' ? qualificationErrors.get(error) : undefined;
    if (owned) return Object.freeze({ cause: owned });
    const cause = canonicalQualificationLedgerCause(error), parts = cause?.split(':');
    if (cause && (QUALIFICATION_LEDGER_CAUSES.has(cause) || parts?.length === 2
      && QUALIFICATION_DATABASE_CAUSES.has(parts[0]!) && DB_ERRORS.has(parts[1]!))) return Object.freeze({ cause });
  } catch { /* Uninspectable values remain withheld. */ }
  return Object.freeze({ cause: 'qualification_failed' });
}
function qualificationBuild(): string {
  const build = WOW_LEDGER_QUALIFICATION_BUILD;
  if (!build || build.schema !== 1 || !/^[0-9a-f]{40}$/.test(build.sourceCommit)
    || [build.walletJavascript32, build.walletWasm32, build.nativeAdmission32].some(value => !/^[0-9a-f]{64}$/.test(value)))
    return qualificationRefuse('qualification_closed');
  const module = walletWasmArtifactDigest();
  if (module.state !== 'ready' || module.digest32 !== build.walletWasm32) return qualificationRefuse('qualification_module');
  return canonicalJson(build);
}
function qualificationCurrent(q: QualificationOwner): void {
  if (!q.active || q.signal.aborted || q.owner.captureSessionGeneration() !== q.generation
    || WalletKeystore.wowSpendGateFor(q.wallet) !== q.gate || qualificationBuild() !== q.module)
    return qualificationRefuse('qualification_revoked');
}
function qualifiedWallet(gate: WalletWowSpendGate, wallet: UnlockedWallet): boolean {
  const q = qualificationWallets.get(wallet);
  if (!q || q.gate !== gate) return false;
  qualificationCurrent(q); return true;
}
function qualifiedAdmission(gate: WalletWowSpendGate, admission: WowSpendAdmission): boolean {
  const session = sessions.get(admission);
  return !!session && qualifiedWallet(gate, session.wallet);
}
function qualificationBoundary(session: OperationSession, boundary: string, row?: WowSpendRecord): void {
  const q = qualificationWallets.get(session.wallet); if (!q || !row) return;
  qualificationCurrent(q);
  if (q.events.length >= 512) return qualificationRefuse('qualification_observation_bound');
  q.events.push(Object.freeze({ case: q.case, boundary, phase: row.phase, elapsedMs: performance.now() - q.began }));
  if (q.fault === boundary + ':' + row.phase) {
    q.fault = null; q.faultObserved = true;
    const error = new WowLedgerRefusal('qualification_interruption'); qualificationFaults.add(error); throw error;
  }
}
const QUALIFICATION_CASES = ['released', 'reserved', 'preparing', 'prepare-returned', 'prepared', 'sign-returned', 'signed-readback', 'primary', 'subaddress'] as const;
const QUALIFICATION_PHASES = ['ReleasedBeforePreparation', 'Reserved', 'PreparingStarted', 'PreparingStarted', 'Prepared', 'SigningStarted', 'Signed', 'Signed', 'Signed'] as const;
export interface WowLedgerQualificationAssociation {
  readonly schema: 1; readonly build32: string; readonly wallet32: string; readonly namespace32: string; readonly genesis32: string;
  readonly fixture32: string; readonly rows32: string; readonly interruptedWire32: string | null;
}
export interface WowLedgerQualificationResult {
  readonly schema: 1; readonly kind: 'wow-ordinary-ledger-qualification'; readonly phase: 'create' | 'resume';
  readonly association: WowLedgerQualificationAssociation; readonly events: readonly QualificationEvent[];
  readonly cachedSigned32: string; readonly resourcesRetired: true; readonly financialActivation: false;
}
function qualificationAssociation(q: QualificationOwner, snapshot: WalletWowLedgerSnapshot): WowLedgerQualificationAssociation {
  if (snapshot.operations.length !== QUALIFICATION_CASES.length || snapshot.operations.some((row, i) => row.phase !== QUALIFICATION_PHASES[i]
    || row.kind !== 'OrdinaryWow' || row.plan.inputs.length !== 1 || row.plan.inputs.some(input => input.source !== null)
    || row.plan.inputs[0]!.subaddress.major !== 0 || row.plan.inputs[0]!.subaddress.minor !== (i === QUALIFICATION_CASES.length - 1 ? 1 : 0)))
    return qualificationRefuse('qualification_original_inventory');
  const digest = (value: unknown) => {
    const bytes = new TextEncoder().encode(canonicalJson(value));
    try { return wowLedgerDigest(bytes); } finally { bytes.fill(0); }
  };
  return Object.freeze({ schema: 1, build32: digest(q.module), wallet32: q.wallet.fingerprint,
    namespace32: snapshot.namespace, genesis32: snapshot.genesis,
    fixture32: digest({ domain: 'Smirk/C1/nonchain-complete-fixture/v1', cases: QUALIFICATION_CASES,
      plans: snapshot.operations.map(row => ({ id: row.id32, plan: row.plan, digest: row.planDigest32 })) }), rows32: digest(snapshot.operations), interruptedWire32: q.interruptedWire32 });
}
function assertQualificationAssociation(actual: WowLedgerQualificationAssociation, expected: unknown): void {
  if (!expected || typeof expected !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(expected))) return qualificationRefuse('qualification_original_association');
  const fields = Object.getOwnPropertyDescriptors(expected), names = Object.keys(actual);
  if (Reflect.ownKeys(fields).length !== names.length || names.some(name => !fields[name] || !('value' in fields[name]!)
    || fields[name]!.value !== actual[name as keyof typeof actual])) return qualificationRefuse('qualification_original_association');
}
/** Consumes only private module-owned scratch; caller custody never enters this helper. */
function consumeQualificationHash(input: Uint8Array): bigint {
  let digest: Uint8Array | undefined;
  try {
    digest = keccak_256(input);
    let value = 0n;
    for (let i = digest.length - 1; i >= 0; i--) value = value * 256n + BigInt(digest[i]!);
    return value % ed25519.CURVE.n;
  } finally { input.fill(0); digest?.fill(0); }
}
/** Synthetic nonchain output construction, using only this original wallet's private custody. */
function qualificationPlan(q: QualificationOwner, subaddress: boolean): WowSpendPlan {
  qualificationCurrent(q);
  const P = ed25519.ExtendedPoint, L = ed25519.CURVE.n, G = P.BASE,
    H = P.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
  const le = (bytes: Uint8Array): bigint => { let n = 0n; for (let i = bytes.length - 1; i >= 0; i--) n = n * 256n + BigInt(bytes[i]!); return n; };
  const scalarBytes = (n: bigint): Uint8Array => { const b = new Uint8Array(32); for (let i = 0; i < 32; i++) { b[i] = Number(n & 255n); n >>= 8n; } return b; };
  const scalar = (): bigint => { const bytes = crypto.getRandomValues(new Uint8Array(64)); try { return le(bytes) % L || 1n; } finally { bytes.fill(0); } };
  const hs = consumeQualificationHash;
  const view = new Uint8Array(q.wallet.keys.wow.privateViewKey), spend = new Uint8Array(q.wallet.keys.wow.privateSpendKey);
  let encoded: Uint8Array | undefined, mBytes: Uint8Array | undefined;
  try {
    const a = le(view), b = le(spend), r = scalar(), minor = subaddress ? 1 : 0;
    const index = new Uint8Array(8); index[4] = minor;
    const m = subaddress ? hs(concatBytes(new TextEncoder().encode('SubAddr\0'), view, index)) : 0n;
    const D = G.multiply((b + m) % L), R = (subaddress ? D : G).multiply(r);
    const shared = hs(concatBytes(R.multiply(a * 8n % L).toRawBytes(), new Uint8Array([0])));
    encoded = scalarBytes(shared); mBytes = concatBytes(new TextEncoder().encode('commitment_mask'), encoded);
    const key = D.add(G.multiply(shared)).toRawBytes(), mask = hs(mBytes), amount = 1_000_000_000_000n;
    const commitment = G.multiply(mask).add(H.multiply(amount)).toRawBytes();
    const result: unknown = JSON.parse(monero.deriveOutputKeyImage(bytesToHex(view), bytesToHex(spend), bytesToHex(R.toRawBytes()), 0, bytesToHex(key), 0, minor));
    if (!result || typeof result !== 'object' || (result as { success?: unknown }).success !== true
      || typeof (result as { data?: unknown }).data !== 'string') return qualificationRefuse('qualification_input_ownership');
    const ring = Array.from({ length: 22 }, (_, i) => ({ globalIndex: String(i), key32: bytesToHex(i === 7 ? key : G.multiply(scalar()).toRawBytes()),
      commitment32: bytesToHex(i === 7 ? commitment : G.multiply(scalar()).add(H.multiply(3_000_000n)).toRawBytes()) }));
    return validateWowSpendPlan({ schema: 1, asset: 'wow', network: 'mainnet', algorithm32: WOW_SPEND_ALGORITHM32,
      walletPublicSpend32: bytesToHex(q.wallet.keys.wow.publicSpendKey), walletPublicView32: bytesToHex(q.wallet.keys.wow.publicViewKey),
      inputs: [{ publicKey32: bytesToHex(key), transactionPublicKey32: bytesToHex(R.toRawBytes()), outputIndex: 0, globalIndex: '7', amount: String(amount),
        commitment32: bytesToHex(commitment), subaddress: { major: 0, minor }, keyImage32: (result as { data: string }).data, source: null, ring }],
      recipient: { address: wowAddress(G.multiply(scalar()).toRawBytes(), G.multiply(scalar()).toRawBytes()), amount: '500000000000' },
      change: { address: wowAddress(q.wallet.keys.wow.publicSpendKey, q.wallet.keys.wow.publicViewKey), subaddress: { major: 0, minor: 0 } },
      feeRate: '1', feeMask: '1', maxFee: '1000000000', unlockTime: '0', memo: null });
  } finally { view.fill(0); spend.fill(0); encoded?.fill(0); mBytes?.fill(0); }
}

interface QualificationChrome {
  runtime: { id: string };
  storage: { local: { get(keys: null): Promise<Record<string, unknown>> }; session: { get(keys: null): Promise<Record<string, unknown>> } };
}
function qualificationPlatform(phase: 'import' | 'verify'): QualificationChrome {
  const chrome = (globalThis as typeof globalThis & { chrome?: QualificationChrome }).chrome;
  if (!chrome?.runtime || !chrome.storage?.local || !chrome.storage.session || !globalThis.location)
    return qualificationRefuse('qualification_platform');
  const url = new URL(location.href);
  if (new URL(chrome.runtime.getURL('/')).origin!==url.origin || url.pathname !== '/recovery.html'
    || url.search !== '?phase=' + phase || url.hash || url.username || url.password)
    return qualificationRefuse('qualification_origin');
  return chrome;
}
async function qualificationInventory(chrome: QualificationChrome, create: boolean, namespace?: string): Promise<void> {
  const local = await chrome.storage.local.get(null), session = await chrome.storage.session.get(null);
  if (!local || !session || Object.keys(session).length || localStorage.length || sessionStorage.length
    || typeof indexedDB.databases !== 'function') return qualificationRefuse('qualification_inventory');
  const dbs = await indexedDB.databases();
  if (create) {
    if (Object.keys(local).length || dbs.length) return qualificationRefuse('qualification_inventory');
  } else {
    if (!namespace || Object.keys(local).sort().join(',') !== [BACKEND_CONFIG_KEY, 'smirk_keystore_v1', namespace].sort().join(',')
      || dbs.length !== 1 || dbs[0]?.name !== WOW_LEDGER_DB || dbs[0]?.version !== 1)
      return qualificationRefuse('qualification_inventory');
  }
}
/** No externally supplied wallet, codec, row, plan, producer or fault is accepted. */
async function runQualification(password: string, signal: AbortSignal, create: boolean, expected?: WowLedgerQualificationAssociation): Promise<WowLedgerQualificationResult> {
  if (qualificationAttempted) return qualificationRefuse('qualification_attempt');
  qualificationAttempted = true;
  const module = qualificationBuild();
  if (typeof password !== 'string' || password.length < 16 || password.length > 256
    || !(signal instanceof AbortSignal) || signal.aborted) return qualificationRefuse('qualification_attempt');
  const chrome = qualificationPlatform(create ? 'import' : 'verify'), storage = new ChromeLocalStorage(), owner = new WalletKeystore(storage);
  let wallet: UnlockedWallet | undefined, q: QualificationOwner | undefined, inventoryLock: LockLease | undefined,
    database: Database | null = null, admission: WowSpendAdmission | undefined, detach = () => {};
  let primaryCaught = false, primary: unknown, primaryCause = 'qualification_failed', result: Omit<WowLedgerQualificationResult, 'resourcesRetired'> | undefined;
  const cachedSigned: WowSpendOperationSummary[] = [];
  const aborted = () => { if (q) q.active = false; };
  signal.addEventListener('abort', aborted, { once: true });
  try {
    inventoryLock = await lock(WALLET_SPEND_PROFILE_LOCK, 'exclusive', signal);
    if (create) await qualificationInventory(chrome, true);
    if (signal.aborted) return qualificationRefuse('qualification_revoked');
    // Real wallet creation acquires this same profile lock itself. Reacquire and
    // authenticate the complete new inventory before making the private brand.
    if (create) { await inventoryLock.close(); inventoryLock = undefined; }
    wallet = create ? await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password }) : await owner.unlock(password);
    if (create) {
      inventoryLock = await lock(WALLET_SPEND_PROFILE_LOCK, 'exclusive', signal);
      const local = await chrome.storage.local.get(null), session = await chrome.storage.session.get(null), state = await owner.getState();
      if (!local || !session || Object.keys(local).length !== 1 || !Object.hasOwn(local, 'smirk_keystore_v1')
        || Object.keys(session).length || localStorage.length || sessionStorage.length || typeof indexedDB.databases !== 'function'
        || (await indexedDB.databases()).length !== 0 || state.kind !== 'unlocked' || state.wallet !== wallet
        || state.keystore.fingerprint !== wallet.fingerprint || signal.aborted) return qualificationRefuse('qualification_inventory');
    }
    const gate = WalletKeystore.wowSpendGateFor(wallet), codec = await owner.captureWowLedgerCodec(wallet);
    WalletKeystore.assertWowLedgerCodec(codec, wallet);
    q = { owner, wallet, gate, signal, module, generation: owner.captureSessionGeneration(), active: true,
      case: 'conflict', began: performance.now(), interruptedWire32: null, events: [], fault: null, faultObserved: false };
    qualificationCurrent(q);
    if (!create) {
      // Full keyset and complete original row inventory authenticate before the private brand.
      await qualificationInventory(chrome, false, wowLedgerLatchKey(codec.fingerprint)); qualificationCurrent(q);
      database = await Database.open(signal); qualificationCurrent(q);
      if (!database) return qualificationRefuse('qualification_inventory');
      await database.onlyNamespace(codec.namespace); qualificationCurrent(q);
      const saved = await database.read(codec.namespace); qualificationCurrent(q);
      if (!saved) return qualificationRefuse('qualification_inventory');
      const original = codec.open(saved); qualificationCurrent(q);
      const enrollment = await presence(storage, wowLedgerLatchKey(codec.fingerprint)); qualificationCurrent(q);
      if (!enrollment.present) return qualificationRefuse('qualification_inventory');
      const enrolled = marker(enrollment.value, codec);
      const selected = await readBackendConfig(storage); qualificationCurrent(q);
      if (enrolled.state !== 'Enrolled' || enrolled.genesis !== original.genesis || !selected
        || selected.url !== 'http://127.0.0.1:1/api/v1' || selected.apiStyle !== 'namespaced')
        return qualificationRefuse('qualification_original_association');
      const interrupted = expected && Object.getOwnPropertyDescriptor(expected, 'interruptedWire32');
      if (!interrupted || !('value' in interrupted) || typeof interrupted.value !== 'string' || !/^[0-9a-f]{64}$/.test(interrupted.value))
        return qualificationRefuse('qualification_original_association');
      q.interruptedWire32 = interrupted.value;
      assertQualificationAssociation(qualificationAssociation(q, original), expected);
    }
    await database?.close(); database = null;
    if (!inventoryLock) return qualificationRefuse('qualification_inventory');
    await inventoryLock.close(); inventoryLock = undefined;
    qualificationCurrent(q);
    qualificationWallets.set(wallet, q);
    detach = storage.subscribe(key => { if (key === 'smirk_keystore_v1') { if (q) q.active = false; } });
    if (create) {
      const selected = { url: 'http://127.0.0.1:1/api/v1', apiStyle: 'namespaced' as const, chosenAt: Date.now() };
      applyBackendConfig(selected); await writeBackendConfig(storage, selected); qualificationCurrent(q);
      await owner.installWowSpendLedger(wallet); qualificationCurrent(q);
    } else {
      const selected = await readBackendConfig(storage); qualificationCurrent(q);
      if (!selected || selected.url !== 'http://127.0.0.1:1/api/v1' || selected.apiStyle !== 'namespaced')
        return qualificationRefuse('qualification_backend');
      applyBackendConfig(selected);
    }
    // Sequential actual owners prove neither ledger retains the shared profile transition lease.
    const ltc = await owner.beginLtcSpend(wallet); await ltc.close(); qualificationCurrent(q);
    const open = async () => { admission = await owner.beginWowSpend(wallet!); qualificationCurrent(q!); return admission; };
    const close = async () => { const value = admission; admission = undefined; await value?.close(); qualificationCurrent(q!); };
    if (create) {
      // A real compare-and-swap conflict poisons only its admission; nothing is seeded or removed.
      await open(); q.fault = 'cas-conflict';
      const conflict = gate.reserveOrdinary(admission!, qualificationPlan(q, false));
      let refused = false;
      try { await conflict.committed; } catch (error) {
        if (!expectedQualificationLedgerRefusal(error, 'revision_conflict')) throw error;
        refused = true;
      }
      if (!refused || !q.faultObserved) return qualificationRefuse('qualification_conflict_not_refused');
      await close();
      for (const name of QUALIFICATION_CASES) {
        q.case = name;
        await open(); const plan = qualificationPlan(q, name === 'subaddress'), reserved = gate.reserveOrdinary(admission!, plan);
        await reserved.committed; qualificationCurrent(q);
        if (!admission!.excludedKeyImages().has(plan.inputs[0]!.keyImage32)) return qualificationRefuse('qualification_hold_missing');
        const fault = name === 'preparing' ? 'readback:PreparingStarted' : name === 'prepare-returned' ? 'returned-prepare:PreparingStarted'
          : name === 'prepared' ? 'readback:Prepared' : name === 'sign-returned' ? 'returned-sign:SigningStarted'
            : name === 'signed-readback' ? 'write:Signed' : null;
        q.fault = fault; q.faultObserved = false;
        if (name === 'released') {
          await gate.releaseBeforePreparation(admission!, reserved.reference);
          if (admission!.excludedKeyImages().has(plan.inputs[0]!.keyImage32)) return qualificationRefuse('qualification_release_readback');
        } else if (name !== 'reserved') {
          let caught = false;
          try { await gate.prepareAndSignExact(admission!, reserved.reference); }
          catch (error) { if (!fault || !error || typeof error !== 'object' || !qualificationFaults.has(error)) throw error; caught = true; }
          if (fault && (!caught || !q.faultObserved)) return qualificationRefuse('qualification_fault_not_reached');
        }
        await close();
      }
    } else {
      await open(); const original = sessions.get(admission!)!.snapshot;
      assertQualificationAssociation(qualificationAssociation(q, original), expected);
      await close();
      for (const [index, row] of original.operations.entries()) {
        q.case = QUALIFICATION_CASES[index]!;
        await open();
        const excluded = admission!.excludedKeyImages().has(row.plan.inputs[0]!.keyImage32);
        if (excluded !== (row.phase !== 'ReleasedBeforePreparation')) return qualificationRefuse('qualification_hold_missing');
        if (row.phase === 'ReleasedBeforePreparation') { await close(); continue; }
        const reference = await gate.resumeOrdinary(admission!, row.id32), start = q.events.length;
        if (row.phase === 'Reserved') {
          await gate.releaseBeforePreparation(admission!, reference);
          if (admission!.excludedKeyImages().has(row.plan.inputs[0]!.keyImage32)) return qualificationRefuse('qualification_release_readback');
        }
        else {
          q.replayingSign = index === QUALIFICATION_CASES.indexOf('sign-returned');
          let refused = false;
          try {
            const summary = await gate.prepareAndSignExact(admission!, reference);
            if (summary.phase !== 'Signed') return qualificationRefuse('qualification_exact_retry');
            if (row.phase === 'Signed') {
              if (canonicalJson(summary) !== canonicalJson(operationSummary(row))) return qualificationRefuse('qualification_exact_retry');
              cachedSigned.push(summary);
            }
          }
          catch (error) {
            if (row.phase !== 'PreparingStarted' || !expectedQualificationLedgerRefusal(error, 'preparation_not_replayable')) throw error;
            refused = true;
          }
          q.replayingSign = false;
          const events = q.events.slice(start);
          if (row.phase === 'PreparingStarted' && !refused || events.some(event => event.boundary === 'prepare')
            || row.phase === 'Signed' && (!events.some(event => event.boundary === 'validate-preparation')
              || !events.some(event => event.boundary === 'validate-signed') || events.some(event => event.boundary === 'sign')))
            return qualificationRefuse('qualification_exact_retry');
          if (row.phase === 'PreparingStarted') {
            // The failed no-replay admission is poisoned; retire it before reacquiring the same row.
            await close(); await open();
            const current = await gate.resumeOrdinary(admission!, row.id32);
            await gate.releaseInterruptedPreparation(admission!, current);
            if (admission!.excludedKeyImages().has(row.plan.inputs[0]!.keyImage32)) return qualificationRefuse('qualification_release_readback');
          }
        }
        await close();
      }
    }
    if (create) for (const name of ['primary', 'subaddress'] as const) {
      const events = q.events.filter(event => event.case === name);
      for (const [boundary, phase, predecessor] of [
        ['prepare', 'PreparingStarted', 'PreparingStarted'], ['sign', 'SigningStarted', 'SigningStarted'],
        ['validate-signed', 'SigningStarted', 'Prepared'],
      ] as const) {
        const index = events.findIndex(event => event.boundary === boundary && event.phase === phase);
        if (index < 0 || !events.slice(0, index).some(event => event.boundary === 'readback' && event.phase === predecessor))
          return qualificationRefuse('qualification_durable_order');
      }
      const sign = events.findIndex(event => event.boundary === 'sign');
      if (!events.slice(0, sign).some(event => event.boundary === 'readback' && event.phase === 'Prepared')
        || !events.slice(sign + 1).some(event => event.boundary === 'readback' && event.phase === 'Signed'))
        return qualificationRefuse('qualification_durable_order');
    }
    await open(); const final = sessions.get(admission!)!; await final.database.onlyNamespace(final.codec.namespace); final.current();
    const association = create ? qualificationAssociation(q, final.snapshot) : expected!;
    result = { schema: 1, kind: 'wow-ordinary-ledger-qualification', phase: create ? 'create' : 'resume',
      association, events: Object.freeze([...q.events]),
      cachedSigned32: wowLedgerDigest(new TextEncoder().encode(canonicalJson(create ? final.snapshot.operations.filter(row => row.phase === 'Signed').map(operationSummary) : cachedSigned))),
      financialActivation: false };
  } catch (error) {
    primaryCaught = true; primary = error; primaryCause = wowOrdinaryLedgerQualificationFailure(error).cause;
    if (error && typeof error === 'object') qualificationErrors.set(error, primaryCause);
  }
  const cleanup: unknown[] = []; let cleanupCause = 'qualification_failed';
  const retainCleanup = (error: unknown) => {
    if (!cleanup.length) cleanupCause = wowOrdinaryLedgerQualificationFailure(error).cause;
    cleanup.push(error);
  };
  // Revoke before callbacks. Every actual store/lock task retires before custody is dropped.
  if (q) q.active = false;
  try { signal.removeEventListener('abort', aborted); } catch (error) { retainCleanup(error); }
  try { detach(); } catch (error) { retainCleanup(error); }
  try { await admission?.close(); } catch (error) { retainCleanup(error); }
  try { await database?.close(); } catch (error) { retainCleanup(error); }
  try { await inventoryLock?.close(); } catch (error) { retainCleanup(error); }
  try { await owner.lock(); } catch (error) { retainCleanup(error); }
  if (wallet) qualificationWallets.delete(wallet);
  if (primaryCaught || cleanup.length) {
    if (cleanup.length) {
      const error = new AggregateError(primaryCaught ? [primary, ...cleanup] : cleanup, 'C1 ownership retirement failed.');
      qualificationErrors.set(error, primaryCaught ? primaryCause : cleanupCause); throw error;
    }
    throw primary;
  }
  if (!result) return qualificationRefuse('qualification_result');
  if (signal.aborted || qualificationBuild() !== module) return qualificationRefuse('qualification_revoked');
  return Object.freeze({ ...result, resourcesRetired: true });
}
let syntheticSendStage: string | null = null;
/** Fixed synthetic-only execution stage, never a wallet or payment authority. */
export function wowOrdinarySendQualificationStage(): string | null { return syntheticSendStage; }
/** Dedicated build only: a fixed fixture owns the singleton and the rendered Send gesture. */
export async function runWowOrdinarySendQualification(password: string, signal: AbortSignal): Promise<Readonly<{
  schema: 1; kind: 'wow-ordinary-send-qualification'; inputCount: number; randomRequests: readonly number[];
  submissionCount: number; nativeParsed: boolean; amountAtomic: string; feeAtomic: string; txid32: string;
  journalReadback: boolean; ledgerReadback: true; resourcesRetired: true; financialActivation: false;
}>> {
  syntheticSendStage = 'admission';
  if (qualificationAttempted) return qualificationRefuse('qualification_attempt');
  qualificationAttempted = true;
  syntheticSendStage = 'qualification-module'; const module = qualificationBuild(), loadBridge = WOW_ORDINARY_SEND_QUALIFICATION_BRIDGE;
  if (!loadBridge || typeof loadBridge !== 'function') return qualificationRefuse('qualification_closed');
  if (typeof password !== 'string' || password.length < 16 || password.length > 256 || !(signal instanceof AbortSignal) || signal.aborted)
    return qualificationRefuse('qualification_attempt');
  syntheticSendStage = 'platform'; const chrome = qualificationPlatform('import'), storage = new ChromeLocalStorage();
  syntheticSendStage = 'bridge-load'; const bridge = await loadBridge();
  if (signal.aborted || qualificationBuild() !== module) return qualificationRefuse('qualification_revoked');
  if (!bridge || !Object.isFrozen(bridge) || typeof bridge.owner !== 'function' || typeof bridge.run !== 'function') return qualificationRefuse('qualification_closed');
  syntheticSendStage = 'bridge-owner'; const owner = bridge.owner();
  let wallet: UnlockedWallet | undefined, q: QualificationOwner | undefined, inventoryLock: LockLease | undefined, admission: WowSpendAdmission | undefined;
  let primaryCaught = false, primary: unknown, result: Awaited<ReturnType<typeof bridge.run>> | undefined;
  const aborted = () => { if (q) q.active = false; };
  signal.addEventListener('abort', aborted, { once: true });
  try {
    syntheticSendStage = 'empty-inventory'; inventoryLock = await lock(WALLET_SPEND_PROFILE_LOCK, 'exclusive', signal);
    await qualificationInventory(chrome, true);
    if (signal.aborted) return qualificationRefuse('qualification_revoked');
    await inventoryLock.close(); inventoryLock = undefined;
    syntheticSendStage = 'create-wallet'; wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password });
    inventoryLock = await lock(WALLET_SPEND_PROFILE_LOCK, 'exclusive', signal);
    syntheticSendStage = 'created-inventory'; const local = await chrome.storage.local.get(null), session = await chrome.storage.session.get(null), state = await owner.getState();
    if (!local || !session || Object.keys(local).length !== 1 || !Object.hasOwn(local, 'smirk_keystore_v1')
      || Object.keys(session).length || localStorage.length || sessionStorage.length || typeof indexedDB.databases !== 'function'
      || (await indexedDB.databases()).length !== 0 || state.kind !== 'unlocked' || state.wallet !== wallet
      || state.keystore.fingerprint !== wallet.fingerprint || signal.aborted) return qualificationRefuse('qualification_inventory');
    syntheticSendStage = 'wallet-codec'; const gate = WalletKeystore.wowSpendGateFor(wallet), codec = await owner.captureWowLedgerCodec(wallet);
    WalletKeystore.assertWowLedgerCodec(codec, wallet);
    q = { owner, wallet, gate, signal, module, generation: owner.captureSessionGeneration(), active: true,
      case: 'primary', began: performance.now(), interruptedWire32: null, events: [], fault: null, faultObserved: false };
    qualificationCurrent(q); await inventoryLock.close(); inventoryLock = undefined;
    qualificationWallets.set(wallet, q);
    const selected = { url: 'http://127.0.0.1:1/api/v1', apiStyle: 'namespaced' as const, chosenAt: Date.now() };
    syntheticSendStage = 'backend'; applyBackendConfig(selected); await writeBackendConfig(storage, selected); qualificationCurrent(q);
    // The rendered first Send must exercise the real installation owner itself.
    const outputs: import('../chain/types').LwsUnspentOutput[] = [], decoys: import('../chain/types').LwsRandomOutput[] = [];
    syntheticSendStage = 'synthetic-outputs'; for (let i = 0; i < 30; i++) {
      const plan = qualificationPlan(q, false), input = plan.inputs[0]!;
      outputs.push({ amount: input.amount, public_key: input.publicKey32, tx_pub_key: input.transactionPublicKey32,
        index: input.outputIndex, global_index: 1000 + i, height: 1, rct: input.commitment32, spend_key_images: [], subaddr_index: { major: 0, minor: 0 } });
      for (const member of input.ring) if (member.globalIndex !== input.globalIndex)
        decoys.push({ global_index: 9000 + decoys.length, public_key: member.key32, rct: member.commitment32 });
      qualificationCurrent(q);
    }
    if (decoys.length !== 630) return qualificationRefuse('qualification_inventory');
    syntheticSendStage = 'rendered-send'; result = await bridge.run(wallet, Object.freeze(outputs), Object.freeze(decoys), signal); qualificationCurrent(q);
    syntheticSendStage = 'ledger-reopen'; admission = await owner.beginWowSpend(wallet); qualificationCurrent(q);
    const ledgerSession = sessions.get(admission), row = ledgerSession?.snapshot.operations[0];
    if (!ledgerSession || ledgerSession.snapshot.operations.length !== 1 || !row || row.kind !== 'OrdinaryWow' || row.phase !== 'Signed'
      || row.plan.inputs.length !== outputs.length || row.plan.recipient.address !== wallet.addresses.wow
      || row.plan.change.address !== wallet.addresses.wow || !row.preparation || !row.signed
      || row.signed.txid !== result.txid32 || row.preparation.feeAtoms !== result.feeAtomic || row.plan.recipient.amount !== result.amountAtomic
      || BigInt(row.plan.recipient.amount) + BigInt(row.plan.maxFee) !== 30000000000000n || BigInt(row.preparation.feeAtoms) > BigInt(row.plan.maxFee)
      || row.signed.attempts.length !== 1 || row.signed.attempts[0]?.state !== 'submitted'
      || result.inputCount !== outputs.length || result.randomRequests.length < 2 || result.randomRequests.length > 3
      || result.randomRequests.some(count => count !== 651) || result.submissionCount !== 1 || result.nativeParsed !== true || result.journalReadback !== true)
      return qualificationRefuse('qualification_result');
    syntheticSendStage = 'ledger-readback'; await ledgerSession.database.onlyNamespace(ledgerSession.codec.namespace); ledgerSession.current();
  } catch (error) { primaryCaught = true; primary = error; }
  const cleanup: unknown[] = [];
  if (q) q.active = false;
  try { signal.removeEventListener('abort', aborted); } catch (error) { cleanup.push(error); }
  try { await admission?.close(); } catch (error) { cleanup.push(error); }
  try { await inventoryLock?.close(); } catch (error) { cleanup.push(error); }
  try { await owner.lock(); } catch (error) { cleanup.push(error); }
  if (wallet) qualificationWallets.delete(wallet);
  if (primaryCaught || cleanup.length) {
    if (cleanup.length) throw new AggregateError(primaryCaught ? [primary, ...cleanup] : cleanup, 'Synthetic WOW owner retirement failed.');
    throw primary;
  }
  if (!result || signal.aborted || qualificationBuild() !== module) return qualificationRefuse('qualification_revoked');
  return Object.freeze({ schema: 1, kind: 'wow-ordinary-send-qualification', ...result,
    ledgerReadback: true, resourcesRetired: true, financialActivation: false });
}

export function createWowOrdinaryLedgerQualification(password: string, signal: AbortSignal): Promise<WowLedgerQualificationResult> {
  return runQualification(password, signal, true);
}
export function resumeWowOrdinaryLedgerQualification(password: string, expected: WowLedgerQualificationAssociation, signal: AbortSignal): Promise<WowLedgerQualificationResult> {
  return runQualification(password, signal, false, expected);
}
