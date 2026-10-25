/** Wallet-wide WOW admission and encrypted state. No transaction producer is exposed. */
import { WalletKeystore, type UnlockedWallet, type WalletWowLedgerCodec } from '../keystore';
import { ChromeLocalStorage, InMemoryStorage, type PlatformStorage, type StoragePresence } from '../state/platform';
import { WALLET_SPEND_PROFILE_LOCK } from './utxo-spend-ledger';
import { chainProviders, lwsProviderGeneration } from '../chain/registry';
import { smirkBackendBinding } from '../chain/smirk-backend';
import { api } from '../api';
import { BACKEND_CONFIG_KEY, readBackendConfig } from '../api/backend-config';
import { canonicalJson } from '../state/session-state';
import { ed25519 } from '@noble/curves/ed25519';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { wowLedgerFail as fail, wowLedgerDigest, wowLedgerAad, validateWowLedgerEnvelope, WowLedgerRefusal,
  type WalletWowLedgerEnvelope, type WalletWowLedgerSnapshot } from './wow-spend-ledger-record';

/** Activation requires separate source, storage, signer and recovery qualification. */
export const WOW_SPEND_LEDGER_INSTALLATION_ENABLED = false;
export const WOW_LEDGER_DB = 'smirk-wallet-wow-spend-ledger-v1';
const STORE = 'wallets';
export const wowLedgerLatchKey = (fingerprint: string): string => `smirk_wow_spend_required_v1:${fingerprint}`;
const requiredProfiles = new Set<string>();
const randomId = (): string => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
const digestEnvelope = (value: WalletWowLedgerEnvelope): string => wowLedgerDigest(concatBytes(
  wowLedgerAad({ schema: value.schema, namespace: value.namespace, genesis: value.genesis, revision: value.revision, fence: value.fence }),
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
  static open(signal: AbortSignal, create = false): Promise<Database | null> {
    if (!globalThis.indexedDB) return Promise.reject(new WowLedgerRefusal('indexeddb_required'));
    if (signal.aborted) return Promise.reject(new WowLedgerRefusal('wallet_changed'));
    return new Promise((resolve, reject) => {
      let request: IDBOpenDBRequest, absent = false, cause: string | undefined;
      try { request = create ? indexedDB.open(WOW_LEDGER_DB, 1) : indexedDB.open(WOW_LEDGER_DB); }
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
  close(): Promise<void> {
    return this.closing ??= (async () => { await Promise.allSettled([...this.pending]); this.db.close(); })();
  }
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
  readonly mode: 'legacy' | 'ledger';
  readonly walletFingerprint: string;
  assertCurrent(): void;
  assertLegacySpend(): void;
  excludedKeyImages(): ReadonlySet<string>;
  close(): Promise<void>;
}
const admissions = new WeakMap<WowSpendAdmission, UnlockedWallet>();
export function assertWowSpendAdmission(admission: WowSpendAdmission, wallet: UnlockedWallet): WowSpendAdmission {
  if (admissions.get(admission) !== wallet) return fail('admission_required');
  admission.assertCurrent(); return admission;
}
/** Source identity comes from scalar multiplication, never the supplied address. */
export function assertDistinctWowSweepSource(wallet: UnlockedWallet, sourceSpendKey: Uint8Array): void {
  WalletKeystore.wowSpendGateFor(wallet);
  const publicKey = (key: Uint8Array): string => {
    if (!(key instanceof Uint8Array) || key.length !== 32) return fail('sweep_source_key');
    let scalar = 0n;
    for (let index = 31; index >= 0; index--) scalar = (scalar << 8n) | BigInt(key[index]!);
    scalar %= ed25519.CURVE.n;
    if (scalar === 0n) return fail('sweep_source_key');
    return bytesToHex(ed25519.ExtendedPoint.BASE.multiply(scalar).toRawBytes());
  };
  const owned = publicKey(wallet.keys.wow.privateSpendKey);
  if (owned !== bytesToHex(wallet.keys.wow.publicSpendKey)) return fail('wallet_identity');
  if (publicKey(sourceSpendKey) === owned) return fail('current_wallet_requires_wow_spend_gate');
}
export class WalletWowSpendGate {
  constructor(private owner: WalletKeystore, private storage: PlatformStorage) {}
  async enter(wallet: UnlockedWallet): Promise<WowSpendAdmission> {
    if (WalletKeystore.wowSpendGateFor(wallet) !== this) return fail('custodian_admission_required');
    const storageKind = storageAuthority(this.storage);
    const codec = await this.owner.captureWowLedgerCodec(wallet), signal = this.owner.captureSessionSignal(wallet);
    WalletKeystore.assertWowLedgerCodec(codec, wallet);
    const profile = await lock(WALLET_SPEND_PROFILE_LOCK, 'shared', signal);
    let walletLock: LockLease | undefined, database: Database | null = null, closed = false, closing: Promise<void> | undefined;
    let unsubscribe = () => {};
    try {
      walletLock = await lock(`smirk-wow-ledger-owner:${codec.namespace}`, 'exclusive', signal);
      codec.assertCurrent();
      const provider = chainProviders.lws('wow'), binding = smirkBackendBinding(provider), epoch = lwsProviderGeneration(chainProviders, 'wow');
      const client = binding?.client, clientEpoch = client?.getBackendGeneration(), url = client?.getBaseUrl(), dialect = client?.getWalletApiStyle();
      const list = provider.listOutputs, random = provider.getRandomOutputs, broadcast = provider.broadcast;
      const clientList = client?.getUnspentOuts, clientRandom = client?.getRandomOuts, clientSubmit = client?.submitLwsTx;
      const key = wowLedgerLatchKey(codec.fingerprint);
      let revoked = false;
      const current = () => {
        try {
          if (closed || revoked) return fail('admission_revoked');
          WalletKeystore.assertWowLedgerCodec(codec, wallet);
          if (binding?.asset !== 'wow' || client !== api || provider.asset !== 'wow' || epoch === undefined
            || chainProviders.lws('wow') !== provider || lwsProviderGeneration(chainProviders, 'wow') !== epoch
            || smirkBackendBinding(provider) !== binding || client.getBackendGeneration() !== clientEpoch
            || client.getBaseUrl() !== url || client.getWalletApiStyle() !== dialect
            || provider.listOutputs !== list || provider.getRandomOutputs !== random || provider.broadcast !== broadcast
            || client.getUnspentOuts !== clientList || client.getRandomOuts !== clientRandom || client.submitLwsTx !== clientSubmit) return fail('routing_changed');
        } catch (error) { revoked = true; throw error; }
      };
      unsubscribe = this.storage.subscribe(changed => { if (changed === key || changed === BACKEND_CONFIG_KEY) revoked = true; });
      current();
      const selected = await readBackendConfig(this.storage); current();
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
      database = await Database.open(signal); current();
      const saved = database ? await database.read(codec.namespace, () => requiredProfiles.add(key)) : null; current();
      let mode: WowSpendAdmission['mode'] = 'legacy';
      const excluded = new Set<string>();
      if (enrolled) {
        if (!saved || saved.genesis !== enrolled.genesis) return fail('ledger_genesis_missing');
        const state = codec.open(saved);
        for (const row of state.operations) if (row.phase !== 'ReleasedBeforePreparation') for (const input of row.plan.inputs) excluded.add(input.keyImage32);
        mode = 'ledger';
      } else if (saved) {
        requiredProfiles.add(key); return fail('orphan_ledger');
      } else if (WOW_SPEND_LEDGER_INSTALLATION_ENABLED) return fail('ledger_enrollment_required');
      const admission: WowSpendAdmission = Object.freeze({ mode, walletFingerprint: codec.fingerprint, assertCurrent: current,
        assertLegacySpend: () => { current(); if (mode !== 'legacy') return fail('fixed_wallet_producer_unavailable'); },
        excludedKeyImages: () => { current(); return new Set(excluded); },
        close: () => {
          if (closing) return closing;
          closed = true; excluded.clear();
          // Publish the cleanup promise before listener retirement can reenter.
          closing = Promise.resolve().then(() => retireAdmission(unsubscribe, database, walletLock, profile));
          return closing;
        },
      });
      admissions.set(admission, wallet);
      return admission;
    } catch (error) {
      closed = true;
      await retireAdmission(unsubscribe, database, walletLock, profile);
      throw error;
    }
  }
  async install(wallet: UnlockedWallet): Promise<void> {
    if (!WOW_SPEND_LEDGER_INSTALLATION_ENABLED) return fail('installation_closed');
    if (WalletKeystore.wowSpendGateFor(wallet) !== this) return fail('custodian_admission_required');
    if (storageAuthority(this.storage) !== 'persistent') return fail('persistent_storage_required');
    if (!wallet.seed && !wallet.mnemonic) return fail('enrollment_password_unlock_required');
    const codec = await this.owner.captureWowLedgerCodec(wallet), signal = this.owner.captureSessionSignal(wallet);
    const profile = await lock(WALLET_SPEND_PROFILE_LOCK, 'exclusive', signal);
    let database: Database | null = null;
    const check = () => { WalletKeystore.assertWowLedgerCodec(codec, wallet); if (WalletKeystore.wowSpendGateFor(wallet) !== this) return fail('custodian_admission_required'); };
    try {
      check();
      const key = wowLedgerLatchKey(codec.fingerprint), prior = await presence(this.storage, key); check();
      if (prior.present || requiredProfiles.has(key)) return fail('enrollment_already_required');
      database = await Database.open(signal); check();
      if (database && await database.read(codec.namespace, () => requiredProfiles.add(key))) { requiredProfiles.add(key); return fail('orphan_ledger'); }
      check(); await database?.close(); database = null;
      const installing: Marker = { schema: 1, fingerprint: codec.fingerprint, namespace: codec.namespace, genesis: randomId(), state: 'Installing' };
      requiredProfiles.add(key);
      await this.storage.set(key, installing); check();
      const written = await presence(this.storage, key); check();
      if (!written.present || canonicalJson(marker(written.value, codec)) !== canonicalJson(installing)) return fail('enrollment_readback');
      database = await Database.open(signal, true); check();
      if (!database) return fail('database_missing');
      if (await database.read(codec.namespace, () => requiredProfiles.add(key))) return fail('unexpected_ledger');
      check();
      const state: WalletWowLedgerSnapshot = { schema: 1, namespace: codec.namespace, genesis: installing.genesis, revision: 1, fence: randomId(), operations: [] };
      const envelope = codec.seal(state);
      await database.compareReplace(codec.namespace, null, envelope); check();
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
