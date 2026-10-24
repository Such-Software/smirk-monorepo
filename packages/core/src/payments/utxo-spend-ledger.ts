/** Wallet-wide LTC holds and exact, single-attempt signed intents. Installation is closed. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { Address, OutScript, Script, Transaction, p2wpkh } from '@scure/btc-signer';
import { WalletKeystore, type UnlockedWallet, type WalletLtcLedgerCodec } from '../keystore';
import { ChromeLocalStorage, InMemoryStorage, type PlatformStorage, type StoragePresence } from '../state/platform';
import { chainProviders, utxoProviderGeneration } from '../chain/registry';
import { smirkBackendBinding } from '../chain/smirk-backend';
import { api } from '../api';
import { consumeCreatedLeaderBinding, type CreatedLeaderBinding } from '../swaps/basicswap/protocol-bridge-host';
import { prepareLtcBookInstallation } from '../utxo-addressbook';
/** Only an isolated fundless test build may transform this initializer. */
export const LTC_SPEND_LEDGER_INSTALLATION_ENABLED = false;
export const LTC_LEDGER_DB = 'smirk-wallet-ltc-spend-ledger-v1';
const STORE = 'wallets';
const PROFILE_LOCK = 'smirk-wallet-ltc-spend-profile-transition-v1';
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_OPS = 2048;
const MONEY = 8400000000000000;
const HEX32 = /^[0-9a-f]{64}$/;
const LTC = {
  bech32: 'ltc', pubKeyHash: 0x30, scriptHash: 0x32, wif: 0xb0
} as const;
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const digest = (value: Uint8Array) => bytesToHex(sha256(value));
const randomID = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
export class LtcLedgerRefusal extends Error {
  constructor(readonly cause: string) { super(`LTC spend refused: ${cause}`); }
}
const fail = (cause: string): never => { throw new LtcLedgerRefusal(cause); };
const integer = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
const amount = (value: unknown): value is string => typeof value === 'string' && value.length <= 16 && /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) <= BigInt(MONEY);
const hex = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && /^(?:[0-9a-f]{2})*$/.test(value);
function plain(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return fail('invalid_record');
  return value as Record<string, unknown>;
}
export function ltcLedgerNamespace(fingerprint: string): string {
  if (!HEX32.test(fingerprint))
    return fail('wallet_identity');
  return digest(new Uint8Array([...new TextEncoder().encode('Smirk/wallet/LTC/mainnet/spend-ledger/v1\0'), ...hexToBytes(fingerprint)]));
}
export const ltcLedgerLatchKey = (fingerprint: string) => `smirk_ltc_spend_required_v1:${fingerprint}`;
export type LtcPlanInput = Readonly<{
  txid: string;
  vout: number;
  valueAtoms: string;
  ownerScript: string;
  sequence: number;
}>;
export interface LtcSpendPlan {
  readonly schema: 1;
  readonly version: 2;
  readonly lockTime: 0;
  readonly inputs: readonly LtcPlanInput[];
  readonly outputs: readonly Readonly<{
    script: string;
    valueAtoms: string;
  }>[];
  readonly amountAtoms: string;
  readonly feeAtoms: string;
  readonly feeRate: number;
}
export function createLtcSpendPlan(args: {
  inputs: readonly {
    txid: string;
    vout: number;
    value: number;
    ownerAddress: string;
    sequence?: number;
  }[];
  destination: string;
  amount: number;
  changeAddress?: string;
  change?: number;
  fee: number;
  feeRate: number;
  memo?: string;
}): LtcSpendPlan {
  const script = (address: string) => bytesToHex(OutScript.encode(Address(LTC).decode(address)));
  const outputs = [{
      script: script(args.destination), valueAtoms: String(args.amount)
    }];
  if (args.change)
    outputs.push({
      script: script(args.changeAddress ?? fail('change_address')), valueAtoms: String(args.change)
    });
  if (args.memo !== undefined) {
    const memo = new TextEncoder().encode(args.memo);
    if (memo.length < 1 || memo.length > 80)
      return fail('memo_bounds');
    outputs.push({
      script: bytesToHex(Script.encode(['RETURN', memo])), valueAtoms: '0'
    });
  }
  return validateLtcSpendPlan({
    schema: 1, version: 2, lockTime: 0,
    inputs: args.inputs.map(i => ({
      txid: i.txid, vout: i.vout, valueAtoms: String(i.value), ownerScript: script(i.ownerAddress), sequence: i.sequence ?? 0xfffffffd
    })),
    outputs, amountAtoms: String(args.amount), feeAtoms: String(args.fee), feeRate: args.feeRate
  });
}
export function validateLtcSpendPlan(value: unknown): LtcSpendPlan {
  const p = plain(value);
  if (p.schema !== 1 || p.version !== 2 || p.lockTime !== 0 || !Array.isArray(p.inputs) || p.inputs.length < 1 || p.inputs.length > 4096
    || !Array.isArray(p.outputs) || p.outputs.length < 1 || p.outputs.length > 3 || !amount(p.amountAtoms) || BigInt(p.amountAtoms) === 0n || !amount(p.feeAtoms)
    || typeof p.feeRate !== 'number' || !Number.isFinite(p.feeRate) || p.feeRate <= 0)
    return fail('invalid_plan');
  const seen = new Set<string>();
  const inputs = p.inputs.map(value => {
    const i = plain(value);
    if (typeof i.txid !== 'string' || !HEX32.test(i.txid) || !integer(i.vout, 0xffffffff) || !amount(i.valueAtoms) || typeof i.ownerScript !== 'string' || !/^0014[0-9a-f]{40}$/.test(i.ownerScript) || !integer(i.sequence, 0xffffffff))
      return fail('invalid_plan');
    const id = `${i.txid}:${i.vout}`;
    if (seen.has(id))
      return fail('duplicate_input');
    seen.add(id);
    return Object.freeze({
      txid: i.txid, vout: i.vout, valueAtoms: i.valueAtoms, ownerScript: i.ownerScript, sequence: i.sequence
    });
  });
  const outputs = p.outputs.map(value => {
    const o = plain(value);
    if (!hex(o.script, 10000) || !amount(o.valueAtoms))
      return fail('invalid_plan');
    return Object.freeze({
      script: o.script, valueAtoms: o.valueAtoms
    });
  });
  const total = inputs.reduce((s, i) => s + BigInt(i.valueAtoms), 0n), paid = outputs.reduce((s, o) => s + BigInt(o.valueAtoms), 0n);
  if (total > BigInt(MONEY) || paid > total || total - paid !== BigInt(p.feeAtoms) || outputs[0]!.valueAtoms !== p.amountAtoms)
    return fail('plan_totals');
  return Object.freeze({
    schema: 1, version: 2, lockTime: 0, inputs: Object.freeze(inputs), outputs: Object.freeze(outputs), amountAtoms: p.amountAtoms, feeAtoms: p.feeAtoms, feeRate: p.feeRate
  });
}
export function validateSignedLtcPlan(plan: LtcSpendPlan, wire: string): {
  txid: string;
  wireDigest: string;
} {
  if (!hex(wire, 2 * 1024 * 1024) || wire.length === 0)
    return fail('invalid_signed_wire');
  try {
    const tx = Transaction.fromRaw(hexToBytes(wire), {
      allowUnknownOutputs: true
    });
    if (tx.version !== plan.version || tx.lockTime !== plan.lockTime || tx.inputsLength !== plan.inputs.length || tx.outputsLength !== plan.outputs.length || !tx.isFinal)
      return fail('signed_plan_mismatch');
    for (let n = 0; n < plan.inputs.length; n++) {
      const actual = tx.getInput(n), expected = plan.inputs[n]!;
      if (!actual.txid || bytesToHex(actual.txid) !== expected.txid || actual.index !== expected.vout || actual.sequence !== expected.sequence
        || (actual.finalScriptSig?.length ?? 0) !== 0 || actual.finalScriptWitness?.length !== 2 || bytesToHex(p2wpkh(actual.finalScriptWitness[1]!, LTC).script) !== expected.ownerScript)
        return fail('signed_plan_mismatch');
    }
    for (let n = 0; n < plan.outputs.length; n++) {
      const actual = tx.getOutput(n), expected = plan.outputs[n]!;
      if (!actual.script || bytesToHex(actual.script) !== expected.script || actual.amount !== BigInt(expected.valueAtoms))
        return fail('signed_plan_mismatch');
    }
    return {
      txid: tx.id, wireDigest: digest(hexToBytes(wire))
    };
  }
  catch (e) {
    if (e instanceof LtcLedgerRefusal)
      throw e;
    return fail('invalid_signed_wire');
  }
}
export type LedgerOperationState = 'ReservedUnsigned' | 'ExactBroadcastIntent' | 'Submitted' | 'Unknown' | 'Consumed' | 'ReleasedBeforeIntent';
interface RoutingAuthority {
  session: string;
  generation: number;
  providerGeneration: number;
  clientGeneration: number;
  url: string;
  dialect: 'flat' | 'namespaced';
  fence: string;
  reservationRevision: number;
  validUntil: number;
}
export interface ProtocolReservationAssociation {
  readonly ownerScope: string;
  readonly makerApproval: string;
  readonly session: string;
  readonly graph: string;
  readonly template: string;
  readonly namespace: string;
  readonly checkpoint: string;
  readonly checkpointRevision: string;
}
interface StoredProtocolReservation {
  association: ProtocolReservationAssociation;
  adoptions: RoutingAuthority[];
}
interface StoredOperation {
  authority: RoutingAuthority;
  protocol?: StoredProtocolReservation;
  id: string;
  state: LedgerOperationState;
  plan: LtcSpendPlan;
  planDigest: string;
  attempted: boolean;
  wire: string | null;
  txid: string | null;
  wireDigest: string | null;
}
export interface WalletLtcLedgerSnapshot {
  schema: 1;
  namespace: string;
  genesis: string;
  revision: number;
  fence: string;
  operations: StoredOperation[];
}
export interface WalletLtcLedgerEnvelope {
  schema: 1;
  namespace: string;
  genesis: string;
  revision: number;
  fence: string;
  ciphertext: Uint8Array;
}
function validateAuthority(value: unknown, revision: number): RoutingAuthority {
  const a = plain(value);
  if (!HEX32.test(String(a.session)) || !integer(a.generation) || !integer(a.providerGeneration) || !integer(a.clientGeneration)
    || !safeBackend(a.url) || !['flat', 'namespaced'].includes(String(a.dialect)) || !HEX32.test(String(a.fence))
    || !integer(a.validUntil) || !integer(a.reservationRevision) || a.reservationRevision > revision) return fail('invalid_authority');
  return { session: a.session as string, generation: a.generation as number, providerGeneration: a.providerGeneration as number,
    clientGeneration: a.clientGeneration as number, url: a.url as string, dialect: a.dialect as RoutingAuthority['dialect'],
    fence: a.fence as string, reservationRevision: a.reservationRevision as number, validUntil: a.validUntil as number };
}
function validateProtocolAssociation(value: unknown): ProtocolReservationAssociation {
  const p = plain(value), keys = ['ownerScope', 'makerApproval', 'session', 'graph', 'template', 'namespace', 'checkpoint'] as const;
  if (keys.some(k => typeof p[k] !== 'string' || !HEX32.test(p[k] as string))
    || typeof p.checkpointRevision !== 'string' || (!/^[1-9][0-9]{0,19}$/.test(p.checkpointRevision) || BigInt(p.checkpointRevision) > (1n << 64n)-1n)) return fail('protocol_association');
  return Object.freeze({ ownerScope: p.ownerScope as string, makerApproval: p.makerApproval as string, session: p.session as string,
    graph: p.graph as string, template: p.template as string, namespace: p.namespace as string, checkpoint: p.checkpoint as string,
    checkpointRevision: p.checkpointRevision });
}
export function validateLtcLedgerSnapshot(value: unknown, namespace: string): WalletLtcLedgerSnapshot {
  const s = plain(value);
  if (s.schema !== 1 || s.namespace !== namespace || typeof s.genesis !== 'string' || !HEX32.test(s.genesis) || !integer(s.revision)
    || typeof s.fence !== 'string' || !HEX32.test(s.fence) || !Array.isArray(s.operations) || s.operations.length > MAX_OPS)
    return fail('invalid_record');
  const ids = new Set<string>(), holds = new Set<string>();
  const operations = s.operations.map(value => {
    const o = plain(value), plan = validateLtcSpendPlan(o.plan), a = validateAuthority(o.authority, s.revision as number);
    let protocol: StoredProtocolReservation | undefined;
    if (Object.hasOwn(o, 'protocol')) {
      const p = plain(o.protocol), association = validateProtocolAssociation(p.association);
      if (!Array.isArray(p.adoptions) || p.adoptions.length > 32) return fail('adoption_capacity');
      const adoptions = p.adoptions.map(v => validateAuthority(v, s.revision as number));
      let revision = a.reservationRevision;
      for (const next of adoptions) {
        if (next.reservationRevision <= revision || next.url !== a.url || next.dialect !== a.dialect) return fail('adoption_history');
        revision = next.reservationRevision;
      }
      protocol = { association, adoptions };
    }
    if (typeof o.id !== 'string' || !HEX32.test(o.id) || ids.has(o.id) || !['ReservedUnsigned', 'ExactBroadcastIntent', 'Submitted', 'Unknown', 'Consumed', 'ReleasedBeforeIntent'].includes(String(o.state))
      || o.planDigest !== digest(encode(plan)) || typeof o.attempted !== 'boolean')
      return fail('invalid_record');
    ids.add(o.id);
    const intent = !['ReservedUnsigned', 'ReleasedBeforeIntent'].includes(String(o.state));
    if (intent !== o.attempted || (intent ? !hex(o.wire, 2 * 1024 * 1024) || !HEX32.test(String(o.txid)) || !HEX32.test(String(o.wireDigest)) : o.wire !== null || o.txid !== null || o.wireDigest !== null))
      return fail('invalid_record');
    if (intent) {
      const actual = validateSignedLtcPlan(plan, o.wire as string);
      if (actual.txid !== o.txid || actual.wireDigest !== o.wireDigest)
        return fail('invalid_record');
    }
    if (o.state !== 'ReleasedBeforeIntent')
      for (const input of plan.inputs) {
        const id = `${input.txid}:${input.vout}`;
        if (holds.has(id))
          return fail('conflicting_holds');
        holds.add(id);
      }
    return {
      authority: {
        session: a.session as string, generation: a.generation as number, providerGeneration: a.providerGeneration as number, clientGeneration: a.clientGeneration as number, url: a.url as string, dialect: a.dialect as RoutingAuthority['dialect'], fence: a.fence as string, reservationRevision: a.reservationRevision as number, validUntil: a.validUntil as number
      }, ...(protocol ? { protocol } : {}), id: o.id, state: o.state as LedgerOperationState, plan, planDigest: o.planDigest as string, attempted: o.attempted, wire: o.wire as string | null, txid: o.txid as string | null, wireDigest: o.wireDigest as string | null
    };
  });
  const result: WalletLtcLedgerSnapshot = {
    schema: 1, namespace, genesis: s.genesis, revision: s.revision, fence: s.fence, operations
  };
  if (encode(result).length > MAX_BYTES)
    return fail('ledger_capacity');
  return result;
}
function envelope(value: unknown, namespace: string): WalletLtcLedgerEnvelope {
  const e = plain(value);
  if (e.schema !== 1 || e.namespace !== namespace || typeof e.genesis !== 'string' || !HEX32.test(e.genesis) || !integer(e.revision)
    || typeof e.fence !== 'string' || !HEX32.test(e.fence) || !(e.ciphertext instanceof Uint8Array) || e.ciphertext.length < 40 || e.ciphertext.length > MAX_BYTES + 40)
    return fail('invalid_envelope');
  return {
    schema: 1, namespace, genesis: e.genesis, revision: e.revision, fence: e.fence, ciphertext: new Uint8Array(e.ciphertext)
  };
}
export function validateLtcLedgerEnvelope(value: unknown, namespace: string): WalletLtcLedgerEnvelope { return envelope(value, namespace); }
export function ltcLedgerAad(e: Omit<WalletLtcLedgerEnvelope, 'ciphertext'>): Uint8Array {
  return encode(['Smirk/wallet/LTC/mainnet/spend-ledger-envelope/v1', e.schema, e.namespace, e.genesis, e.revision, e.fence]);
}
const envelopeDigest = (e: WalletLtcLedgerEnvelope) => digest(concatBytes(ltcLedgerAad(e), e.ciphertext));
interface LockLease {
  close(): Promise<void>;
}
async function lock(name: string, mode: 'shared' | 'exclusive', signal: AbortSignal, required: boolean): Promise<LockLease> {
  const locks = globalThis.navigator?.locks;
  if (!locks || typeof locks.request !== 'function') {
    if (required)
      return fail('web_locks_required');
    return {
      async close() { }
    };
  }
  let release!: () => void, yes!: () => void, no!: (e: unknown) => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const acquired = new Promise<void>((resolve, reject) => { yes = resolve; no = reject; });
  const pending = locks.request(name, {
    mode, signal
  }, async (grant) => {
    if (!grant)
      throw new LtcLedgerRefusal('lock_unavailable');
    yes();
    await held;
  });
  void pending.catch(no);
  await acquired;
  return {
    async close() { release(); await pending; }
  };
}
const DOM_CAUSES = new Set(['AbortError', 'ConstraintError', 'DataError', 'InvalidStateError', 'NotFoundError', 'QuotaExceededError', 'ReadOnlyError', 'SecurityError', 'TransactionInactiveError', 'UnknownError', 'VersionError', 'TimeoutError']);
function databaseCause(prefix: string, error: unknown): string {
  const name = error && typeof error === 'object' ? (error as {
    name?: unknown;
  }).name : undefined;
  return typeof name === 'string' && DOM_CAUSES.has(name) ? `${prefix}:${name}` : prefix;
}
class Database {
  private constructor(private db: IDBDatabase) { }
  private pending = new Set<Promise<unknown>>();
  static async open(signal: AbortSignal): Promise<Database> {
    if (!globalThis.indexedDB)
      return fail('indexeddb_required');
    if (signal.aborted)
      return fail('wallet_changed');
    return new Promise((resolve, reject) => {
      let refused = false, settled = false;
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(LTC_LEDGER_DB, 1);
      }
      catch (error) {
        reject(new LtcLedgerRefusal(databaseCause('database_open', error)));
        return;
      }
      const finish = (cause?: string, database?: Database) => {
        if (settled)
          return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (cause) {
          refused = true;
          reject(new LtcLedgerRefusal(cause));
        }
        else
          resolve(database!);
      };
      const abort = () => finish('database_open_revoked');
      const timer = setTimeout(() => finish('database_open_timeout'), 10000);
      signal.addEventListener('abort', abort, {
        once: true
      });
      request.onupgradeneeded = () => {
        if (refused || signal.aborted) {
          request.transaction?.abort();
          return;
        }
        request.result.createObjectStore(STORE);
      };
      request.onerror = () => finish(databaseCause('database_open', request.error));
      request.onblocked = () => finish('database_blocked');
      request.onsuccess = () => {
        const db = request.result;
        if (refused || signal.aborted) {
          db.close();
          finish('database_open_revoked');
          return;
        }
        if (db.version !== 1 || !db.objectStoreNames.contains(STORE)) {
          db.close();
          finish('database_schema');
          return;
        }
        db.onversionchange = () => db.close();
        finish(undefined, new Database(db));
      };
      if (signal.aborted)
        abort();
    });
  }
  private track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work)).catch(() => { });
    return work;
  }
  read(namespace: string): Promise<WalletLtcLedgerEnvelope | null> {
    return this.track(new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = this.db.transaction(STORE, 'readonly');
      }
      catch (error) {
        reject(new LtcLedgerRefusal(databaseCause('database_read', error)));
        return;
      }
      let result: unknown, cause: string | undefined;
      tx.onerror = event => { cause ??= databaseCause('database_read', (event.target as IDBRequest | null)?.error ?? tx.error); };
      tx.onabort = () => reject(new LtcLedgerRefusal(cause ?? databaseCause('database_read', tx.error)));
      tx.oncomplete = () => {
        if (cause) {
          reject(new LtcLedgerRefusal(cause));
          return;
        }
        try {
          resolve(result === undefined ? null : envelope(result, namespace));
        }
        catch (error) {
          reject(error);
        }
      };
      try {
        const req = tx.objectStore(STORE).get(namespace);
        req.onsuccess = () => { result = req.result; };
        req.onerror = () => { cause = databaseCause('database_read', req.error); };
      }
      catch (error) {
        cause = databaseCause('database_read', error);
        tx.abort();
      }
    }));
  }
  write(namespace: string, expected: WalletLtcLedgerEnvelope | null, next: WalletLtcLedgerEnvelope): Promise<void> {
    return this.track(new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = this.db.transaction(STORE, 'readwrite', {
          durability: 'strict'
        });
      }
      catch (error) {
        reject(new LtcLedgerRefusal(databaseCause('strict_durability_required', error)));
        return;
      }
      let cause: string | undefined;
      tx.onerror = event => { cause ??= databaseCause('database_write_unknown', (event.target as IDBRequest | null)?.error ?? tx.error); };
      tx.onabort = () => reject(new LtcLedgerRefusal(cause ?? databaseCause('database_write_unknown', tx.error)));
      tx.oncomplete = () => cause ? reject(new LtcLedgerRefusal(cause)) : resolve();
      try {
        if (tx.durability !== 'strict') {
          cause = 'strict_durability_required';
          tx.abort();
          return;
        }
        const store = tx.objectStore(STORE), req = store.get(namespace);
        req.onerror = () => { cause = databaseCause('database_write_unknown', req.error); };
        req.onsuccess = () => {
          try {
            const actual = req.result === undefined ? null : envelope(req.result, namespace);
            if ((actual === null) !== (expected === null) || (actual && expected && envelopeDigest(actual) !== envelopeDigest(expected))) {
              cause = 'revision_conflict';
              tx.abort();
              return;
            }
            const write = store.put(next, namespace);
            write.onerror = () => { cause = databaseCause('database_write_unknown', write.error); };
          }
          catch (error) {
            cause = databaseCause('database_write_unknown', error);
            tx.abort();
          }
        };
      }
      catch (error) {
        cause = databaseCause('database_write_unknown', error);
        tx.abort();
      }
    }));
  }
  async close(): Promise<void> { await Promise.allSettled([...this.pending]); this.db.close(); }
}
interface Latch {
  schema: 1;
  fingerprint: string;
  namespace: string;
  genesis: string;
  state: 'Installing' | 'Enrolled';
}
const requiredProfiles = new Set<string>();
/** The fixed app host supplies shared persistent Chrome/Tauri storage. */
function storageAuthority(storage: PlatformStorage): 'persistent' | 'memory' {
  if (Object.getPrototypeOf(storage) === ChromeLocalStorage.prototype) return 'persistent';
  if (Object.getPrototypeOf(storage) === InMemoryStorage.prototype) return 'memory';
  return fail('storage_authority_required');
}
async function presence(storage: PlatformStorage, key: string): Promise<StoragePresence> {
  if (typeof storage.readPresence !== 'function')
    return fail('enrollment_unknown');
  let value: unknown;
  try {
    value = await storage.readPresence(key);
  }
  catch {
    return fail('enrollment_unknown');
  }
  const p = plain(value);
  if (p.present === false && Reflect.ownKeys(p).length === 1)
    return {
      present: false
    };
  if (p.present === true && Object.hasOwn(p, 'value'))
    return {
      present: true, value: p.value
    };
  return fail('enrollment_unknown');
}
function latch(value: unknown, fingerprint: string, namespace: string): Latch {
  const l = plain(value);
  if (l.schema !== 1 || l.fingerprint !== fingerprint || l.namespace !== namespace || typeof l.genesis !== 'string' || !HEX32.test(l.genesis) || !['Installing', 'Enrolled'].includes(String(l.state)))
    return fail('enrollment_corrupt');
  return l as unknown as Latch;
}
/** Reuse only a genuine held profile lease to avoid nested-lock inversion. */
export async function withLtcBookMutation<T>(storage: PlatformStorage, fingerprint: string, work: (enrolled: boolean) => Promise<T>, lease?: LtcSpendLease): Promise<T> {
  if (lease && (leases.get(lease)?.storage !== storage || leases.get(lease)?.wallet.fingerprint !== fingerprint))
    return fail('book_lease_mismatch');
  const authority = storageAuthority(storage);
  lease?.assertCurrent();
  const profile = lease ? undefined : await lock(PROFILE_LOCK, 'shared', new AbortController().signal, false);
  let book: LockLease | undefined;
  try {
    const key = ltcLedgerLatchKey(fingerprint), p = await presence(storage, key);
    const required = p.present || requiredProfiles.has(key);
    if (required) {
      requiredProfiles.add(key);
      if (authority !== 'persistent') return fail('persistent_storage_required');
      if (!p.present || latch(p.value, fingerprint, ltcLedgerNamespace(fingerprint)).state !== 'Enrolled')
        return fail('book_enrollment_unavailable');
      book = await lock(`smirk-ltc-address-book:${ltcLedgerNamespace(fingerprint)}`, 'exclusive', new AbortController().signal, true);
    }
    lease?.assertCurrent();
    const result = await work(required);
    lease?.assertCurrent();
    return result;
  }
  finally {
    await book?.close();
    await profile?.close();
  }
}
export interface LtcSpendOperation {
  readonly id: string;
  readonly planDigest: string;
  submit(wire: string): Promise<{
    ok: boolean;
    txid: string;
    error?: string;
  }>;
  releaseBeforeIntent(): Promise<void>;
}
export interface ProtocolUnsignedRef {
  readonly operationId: string;
  readonly planDigest: string;
}
export interface ProtocolUnsignedReceipt extends ProtocolUnsignedRef {
  readonly fundingReady: false;
  readonly authorityCount: number;
}
export interface ProtocolUnsignedReservation {
  readonly reference: ProtocolUnsignedRef;
  readonly committed: Promise<ProtocolUnsignedReceipt>;
}
interface UnsignedIdentity {
  gate: WalletLtcSpendGate;
  fingerprint: string;
  association: ProtocolReservationAssociation;
  plan: LtcSpendPlan;
  id: string;
  planDigest: string;
  history: string | null;
  uncertain: boolean;
  busy: boolean;
  initialCompletion: boolean;
  assertOwner(): void;
  assertAction(): void;
}
const unsignedReferences = new WeakMap<ProtocolUnsignedRef, UnsignedIdentity>();
/** Relative fixed bridge consumer only; no package export or spend authority. */
export function consumeProtocolUnsignedCompletion(reference: ProtocolUnsignedRef, wallet: UnlockedWallet,
  association: ProtocolReservationAssociation): Readonly<{ operationId: string; planDigest: string; authorityHistory: string }> {
  const identity = unsignedReferences.get(reference);
  if (!identity || identity.gate !== WalletKeystore.ltcSpendGateFor(wallet) || identity.fingerprint !== wallet.fingerprint
    || digest(encode(identity.association)) !== digest(encode(association))) return fail('protocol_reference_required');
  identity.assertOwner(); identity.assertAction();
  if (identity.uncertain || identity.busy || identity.history === null || identity.initialCompletion)
    return fail('reservation_unresolved');
  identity.initialCompletion = true;
  return Object.freeze({ operationId: identity.id, planDigest: identity.planDigest, authorityHistory: identity.history });
}
export interface LtcSpendLease {
  readonly mode: 'legacy' | 'ledger';
  readonly walletFingerprint: string;
  readonly provider: ReturnType<typeof chainProviders.utxo>;
  assertCurrent(): void;
  excludedInputs(): ReadonlySet<string>;
  reserve(plan: LtcSpendPlan): Promise<LtcSpendOperation>;
  reserveProtocolUnsigned(binding: CreatedLeaderBinding): ProtocolUnsignedReservation;
  adoptProtocolUnsigned(reference: ProtocolUnsignedRef): Promise<ProtocolUnsignedReceipt>;
  close(): Promise<void>;
}
const leases = new WeakMap<LtcSpendLease, {
  wallet: UnlockedWallet;
  gate: WalletLtcSpendGate;
  storage: PlatformStorage;
}>();
const retainedCleanup = new Set<Promise<void>>();
export function assertLtcSpendLease(value: LtcSpendLease | undefined, wallet: UnlockedWallet): LtcSpendLease {
  if (!value || leases.get(value)?.wallet !== wallet || leases.get(value)?.gate !== WalletKeystore.ltcSpendGateFor(wallet))
    return fail('custodian_admission_required');
  value.assertCurrent();
  return value;
}
function safeBackend(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || new TextEncoder().encode(value).length > 2048 || /[\u0000-\u0020\u007f?#\\]/.test(value))
    return false;
  try {
    const u = new URL(value);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !value.slice(value.indexOf('://') + 3).split('/')[0]!.includes('@');
  }
  catch {
    return false;
  }
}
async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new LtcLedgerRefusal('outcome_timeout')), ms); })]);
  }
  finally {
    clearTimeout(timer);
  }
}
class Session {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(readonly codec: WalletLtcLedgerCodec, readonly database: Database, private record: WalletLtcLedgerEnvelope, private state: WalletLtcLedgerSnapshot, private current: () => void) { }
  excluded(): Set<string> { return new Set(this.state.operations.filter(o => o.state !== 'ReleasedBeforeIntent').flatMap(o => o.plan.inputs.map(i => `${i.txid}:${i.vout}`))); }
  private mutate(change: (s: WalletLtcLedgerSnapshot) => void): Promise<void> {
    const work = this.tail.then(async () => {
      this.current();
      const next = validateLtcLedgerSnapshot(JSON.parse(JSON.stringify(this.state)), this.codec.namespace);
      if (!Number.isSafeInteger(next.revision + 1))
        return fail('ledger_capacity');
      next.revision++;
      change(next);
      const sealed = this.codec.seal(next);
      this.current();
      await this.database.write(this.codec.namespace, this.record, sealed);
      this.current();
      const readback = await this.database.read(this.codec.namespace);
      this.current();
      if (!readback || envelopeDigest(readback) !== envelopeDigest(sealed))
        return fail('exact_readback_required');
      this.state = this.codec.open(readback);
      this.record = readback;
    });
    this.tail = work;
    return work;
  }
  reserveProtocol(binding: CreatedLeaderBinding, lease: LtcSpendLease, gate: WalletLtcSpendGate,
    authority: Omit<RoutingAuthority, 'fence' | 'reservationRevision'>): ProtocolUnsignedReservation {
    this.current();
    const created = consumeCreatedLeaderBinding(binding, lease);
    const plan = validateLtcSpendPlan(created.plan), association = validateProtocolAssociation(created.association);
    const id = randomID(), planDigest = digest(encode(plan));
    const reference: ProtocolUnsignedRef = Object.freeze({ operationId: id, planDigest });
    const identity: UnsignedIdentity = { gate, fingerprint: lease.walletFingerprint, association, plan, id, planDigest,
      history: null, uncertain: false, busy: true, initialCompletion: false, assertOwner: created.assertOwner, assertAction: created.assertAction };
    unsignedReferences.set(reference, identity);
    // The returned identity is available before CAS. Failure never creates a replacement ID.
    const committed = this.mutate(s => {
      identity.assertAction();
      if (s.operations.length >= MAX_OPS) return fail('ledger_capacity');
      const held = new Set(s.operations.filter(o => o.state !== 'ReleasedBeforeIntent').flatMap(o => o.plan.inputs.map(i => `${i.txid}:${i.vout}`)));
      if (plan.inputs.some(i => held.has(`${i.txid}:${i.vout}`))) return fail('input_reserved');
      s.operations.push({ authority: { ...authority, fence: s.fence, reservationRevision: s.revision },
        protocol: { association, adoptions: [] }, id, state: 'ReservedUnsigned', plan, planDigest,
        attempted: false, wire: null, txid: null, wireDigest: null });
    }).then(() => {
      identity.assertAction();
      const op = this.state.operations.find(o => o.id === id)!;
      identity.history = digest(encode({ authority: op.authority, protocol: op.protocol }));
      return Object.freeze({ ...reference, fundingReady: false as const, authorityCount: 1 });
    }).catch(error => { identity.uncertain = true; throw error; }).finally(() => { identity.busy = false; });
    return Object.freeze({ reference, committed });
  }
  async adoptProtocol(reference: ProtocolUnsignedRef, lease: LtcSpendLease, gate: WalletLtcSpendGate,
    authority: Omit<RoutingAuthority, 'fence' | 'reservationRevision'>): Promise<ProtocolUnsignedReceipt> {
    this.current();
    const identity = unsignedReferences.get(reference);
    if (!identity || identity.gate !== gate || identity.fingerprint !== lease.walletFingerprint) return fail('protocol_reference_required');
    identity.assertOwner(); identity.assertAction();
    if (identity.uncertain || identity.busy || identity.history === null) return fail('reservation_unresolved');
    identity.busy = true;
    try {
      await this.mutate(s => {
        identity.assertAction();
        const op = s.operations.find(o => o.id === identity.id);
        if (!op || !op.protocol || op.state !== 'ReservedUnsigned' || op.attempted || op.wire !== null || op.txid !== null || op.wireDigest !== null
          || op.planDigest !== identity.planDigest || digest(encode(op.plan)) !== identity.planDigest
          || digest(encode(op.protocol.association)) !== digest(encode(identity.association))
          || digest(encode({ authority: op.authority, protocol: op.protocol })) !== identity.history
          || op.authority.url !== authority.url || op.authority.dialect !== authority.dialect) return fail('protocol_reservation_differs');
        if (op.protocol.adoptions.length >= 32) return fail('adoption_capacity');
        op.protocol.adoptions.push({ ...authority, fence: s.fence, reservationRevision: s.revision });
      });
      identity.assertOwner(); identity.assertAction(); this.current();
      const op = this.state.operations.find(o => o.id === identity.id)!;
      identity.history = digest(encode({ authority: op.authority, protocol: op.protocol }));
      return Object.freeze({ operationId: identity.id, planDigest: identity.planDigest, fundingReady: false,
        authorityCount: 1 + op.protocol!.adoptions.length });
    } catch (error) { identity.uncertain = true; throw error; }
    finally { identity.busy = false; }
  }
  async reserve(input: LtcSpendPlan, broadcast: (wire: string) => ReturnType<LtcSpendLease['provider']['broadcast']>, authority: Omit<RoutingAuthority, 'fence' | 'reservationRevision'>): Promise<LtcSpendOperation> {
    const plan = validateLtcSpendPlan(input), id = randomID(), planDigest = digest(encode(plan));
    await this.mutate(s => {
      if (s.operations.length >= MAX_OPS)
        return fail('ledger_capacity');
      const held = new Set(s.operations.filter(o => o.state !== 'ReleasedBeforeIntent').flatMap(o => o.plan.inputs.map(i => `${i.txid}:${i.vout}`)));
      if (plan.inputs.some(i => held.has(`${i.txid}:${i.vout}`)))
        return fail('input_reserved');
      s.operations.push({
        authority: {
          ...authority, fence: s.fence, reservationRevision: s.revision
        }, id, state: 'ReservedUnsigned', plan, planDigest, attempted: false, wire: null, txid: null, wireDigest: null
      });
    });
    let attempted = false;
    return Object.freeze({
      id, planDigest,
      releaseBeforeIntent: async () => {
        this.current();
        if (attempted)
          return fail('intent_retained');
        await this.mutate(s => {
          const op = s.operations.find(o => o.id === id);
          if (!op || op.protocol || op.state !== 'ReservedUnsigned' || op.attempted)
            return fail('intent_retained');
          op.state = 'ReleasedBeforeIntent';
        });
      },
      submit: async (wire: string) => {
        this.current();
        if (attempted)
          return fail('submission_already_reserved');
        attempted = true;
        const actual = validateSignedLtcPlan(plan, wire);
        await this.mutate(s => {
          const op = s.operations.find(o => o.id === id);
          if (!op || op.protocol || op.state !== 'ReservedUnsigned' || op.attempted || op.planDigest !== planDigest)
            return fail('intent_retained');
          Object.assign(op, {
            state: 'ExactBroadcastIntent', attempted: true, wire, txid: actual.txid, wireDigest: actual.wireDigest
          });
        });
        this.current();
        let submitted = false;
        try {
          const response = await bounded(broadcast(wire), 10000);
          submitted = !response.error && response.data?.txid === actual.txid;
        }
        catch { /* Retain the exact intent. */ }
        try {
          await bounded(this.mutate(s => {
            const op = s.operations.find(o => o.id === id);
            if (!op || !op.attempted || op.txid !== actual.txid)
              return fail('intent_retained');
            op.state = submitted ? 'Submitted' : 'Unknown';
          }), 10000);
        }
        catch {
          return {
            ok: false, txid: actual.txid, error: 'LTC submission outcome unknown; retained intent requires reconciliation.'
          };
        }
        return submitted ? {
          ok: true, txid: actual.txid
        } : {
          ok: false, txid: actual.txid, error: 'LTC submission outcome unknown; retained intent requires reconciliation.'
        };
      },
    });
  }
  async close(): Promise<void> { await this.tail.catch(() => { }); await this.database.close(); }
}
interface BookInstallationGrant {
  readonly storage: PlatformStorage;
  readonly fingerprint: string;
  readonly owner: WalletKeystore;
  readonly wallet: UnlockedWallet;
  readonly transition: LockLease;
  assertCurrent(): void;
}
const bookInstallationGrants = new WeakMap<object, BookInstallationGrant>();
/** Internal validation only. Grants are minted inside the exclusive installer. */
export function assertLtcBookInstallationPermit(permit: unknown, storage: PlatformStorage, fingerprint: string): void {
  const grant = permit && typeof permit === 'object' ? bookInstallationGrants.get(permit) : undefined;
  if (!grant || grant.storage !== storage || grant.fingerprint !== fingerprint) return fail('book_installation_permit_required');
  grant.owner.assertUnlockedWallet(grant.wallet);
  grant.assertCurrent();
}
export class WalletLtcSpendGate {
  constructor(private owner: WalletKeystore, private storage: PlatformStorage) { }
  async enter(wallet: UnlockedWallet): Promise<LtcSpendLease> {
    const authority = storageAuthority(this.storage);
    const codec = await this.owner.captureLtcLedgerCodec(wallet), signal = this.owner.captureSessionSignal(wallet), fingerprint = codec.fingerprint;
    const profile = await lock(PROFILE_LOCK, 'shared', signal, false);
    let walletLock: LockLease | undefined, session: Session | undefined, database: Database | undefined, closed = false, closing: Promise<void> | undefined;
    try {
      const provider = chainProviders.utxo('ltc'), epoch = utxoProviderGeneration(chainProviders, 'ltc'), binding = smirkBackendBinding(provider);
      const broadcastMethod = provider.broadcast;
      const broadcast = (wire: string) => broadcastMethod.call(provider, wire);
      const sessionId = randomID(), generation = this.owner.captureSessionGeneration();
      const client = binding?.client, url = client?.getBaseUrl(), dialect = client?.getWalletApiStyle(), clientEpoch = client?.getBackendGeneration();
      let last = Date.now(), lastMono = performance.now();
      const start = last, mono = lastMono;
      let revoked = false;
      const current = () => {
        if (revoked)
          return fail('authority_revoked');
        try {
          if (closed)
            return fail('lease_closed');
          codec.assertCurrent();
          const now = Date.now();
          const nowMono = performance.now();
          if (!integer(now) || now < last || now - start >= 90000 || !Number.isFinite(nowMono) || nowMono < lastMono || nowMono - mono >= 90000)
            return fail('spend_expired');
          last = now;
          lastMono = nowMono;
          if (provider.asset !== 'ltc' || smirkBackendBinding(provider) !== binding || provider.broadcast !== broadcastMethod || chainProviders.utxo('ltc') !== provider || utxoProviderGeneration(chainProviders, 'ltc') !== epoch || (client && (client.getBaseUrl() !== url || client.getWalletApiStyle() !== dialect || client.getBackendGeneration() !== clientEpoch || smirkBackendBinding(provider)?.client !== client)))
            return fail('routing_changed');
        }
        catch (error) {
          revoked = true;
          throw error;
        }
      };
      current();
      const key = ltcLedgerLatchKey(fingerprint), p = await presence(this.storage, key);
      current();
      const required = p.present || requiredProfiles.has(key);
      if (required) {
        requiredProfiles.add(key);
        if (authority !== 'persistent') return fail('persistent_storage_required');
        if (!p.present)
          return fail('enrollment_missing');
        const marker = latch(p.value, fingerprint, codec.namespace);
        if (marker.state !== 'Enrolled')
          return fail('installation_incomplete');
        if (!safeBackend(url))
          return fail('backend_identity');
        if (!binding || binding.asset !== 'ltc' || client !== api || !integer(epoch) || !integer(clientEpoch) || !['flat', 'namespaced'].includes(String(dialect)))
          return fail('reviewed_provider_required');
        walletLock = await lock(`smirk-ltc-ledger-owner:${codec.namespace}`, 'exclusive', signal, true);
        current();
        database = await Database.open(signal);
        current();
        const stored = await database.read(codec.namespace);
        current();
        if (!stored || stored.genesis !== marker.genesis)
          return fail('ledger_genesis_missing');
        const state = codec.open(stored);
        state.fence = randomID();
        state.revision++;
        const next = codec.seal(state);
        await database.write(codec.namespace, stored, next);
        current();
        const readback = await database.read(codec.namespace);
        current();
        if (!readback || envelopeDigest(readback) !== envelopeDigest(next))
          return fail('exact_readback_required');
        session = new Session(codec, database, readback, codec.open(readback), current);
      }
      const lease: LtcSpendLease = Object.freeze({
        mode: required ? 'ledger' : 'legacy', walletFingerprint: fingerprint, provider, assertCurrent: current,
        excludedInputs: () => { current(); return session?.excluded() ?? new Set<string>(); },
        reserve: async (plan: LtcSpendPlan) => {
          current();
          if (!session)
            return fail('ledger_not_enrolled');
          return session.reserve(plan, broadcast, {
            session: sessionId, generation, providerGeneration: epoch!, clientGeneration: clientEpoch!, url: url!, dialect: dialect!, validUntil: Math.min(start + 90000, wallet.sessionExpiresAtMs ?? Number.MAX_SAFE_INTEGER)
          });
        },
        reserveProtocolUnsigned: (binding: CreatedLeaderBinding) => {
          current(); if (!session) return fail('ledger_not_enrolled');
          return session.reserveProtocol(binding, lease, this, { session: sessionId, generation,
            providerGeneration: epoch!, clientGeneration: clientEpoch!, url: url!, dialect: dialect!,
            validUntil: Math.min(start + 90000, wallet.sessionExpiresAtMs ?? Number.MAX_SAFE_INTEGER) });
        },
        adoptProtocolUnsigned: async (reference: ProtocolUnsignedRef) => {
          current(); if (!session) return fail('ledger_not_enrolled');
          return session.adoptProtocol(reference, lease, this, { session: sessionId, generation,
            providerGeneration: epoch!, clientGeneration: clientEpoch!, url: url!, dialect: dialect!,
            validUntil: Math.min(start + 90000, wallet.sessionExpiresAtMs ?? Number.MAX_SAFE_INTEGER) });
        },
        close: () => {
          if (closing)
            return closing;
          closed = true;
          const cleanup = (async () => {
            try {
              if (session)
                await session.close();
              else
                await database?.close();
            }
            finally {
              await walletLock?.close();
              await profile.close();
            }
          })();
          closing = cleanup;
          retainedCleanup.add(cleanup);
          void cleanup.finally(() => retainedCleanup.delete(cleanup)).catch(() => { });
          return cleanup;
        },
      });
      leases.set(lease, {
        wallet, gate: this, storage: this.storage
      });
      return lease;
    }
    catch (e) {
      closed = true;
      await database?.close();
      await walletLock?.close();
      await profile.close();
      throw e;
    }
  }
  async install(wallet: UnlockedWallet): Promise<void> {
    if (!LTC_SPEND_LEDGER_INSTALLATION_ENABLED)
      return fail('installation_closed');
    if (storageAuthority(this.storage) !== 'persistent') return fail('persistent_storage_required');
    if (!wallet.mnemonic && !wallet.seed)
      return fail('enrollment_password_unlock_required');
    const codec = await this.owner.captureLtcLedgerCodec(wallet), signal = this.owner.captureSessionSignal(wallet);
    const transition = await lock(PROFILE_LOCK, 'exclusive', signal, true);
    let database: Database | undefined, bookPermit: object | undefined;
    try {
      codec.assertCurrent();
      if (WalletKeystore.ltcSpendGateFor(wallet) !== this) return fail('custodian_admission_required');
      const key = ltcLedgerLatchKey(codec.fingerprint), prior = await presence(this.storage, key);
      codec.assertCurrent();
      if (prior.present || requiredProfiles.has(key))
        return fail('enrollment_already_required');
      const marker: Latch = {
        schema: 1, fingerprint: codec.fingerprint, namespace: codec.namespace, genesis: randomID(), state: 'Installing'
      };
      bookPermit = Object.freeze({});
      bookInstallationGrants.set(bookPermit, {
        storage: this.storage, fingerprint: codec.fingerprint, owner: this.owner, wallet, transition,
        assertCurrent: () => {
          codec.assertCurrent();
          if (WalletKeystore.ltcSpendGateFor(wallet) !== this) return fail('custodian_admission_required');
        },
      });
      await prepareLtcBookInstallation(this.storage, codec.fingerprint, bookPermit);
      codec.assertCurrent();
      requiredProfiles.add(key);
      await this.storage.set(key, marker);
      codec.assertCurrent();
      const written = await presence(this.storage, key);
      if (!written.present || JSON.stringify(written.value) !== JSON.stringify(marker))
        return fail('enrollment_readback');
      database = await Database.open(signal);
      codec.assertCurrent();
      if (await database.read(codec.namespace))
        return fail('unexpected_ledger');
      const state: WalletLtcLedgerSnapshot = {
        schema: 1, namespace: codec.namespace, genesis: marker.genesis, revision: 0, fence: randomID(), operations: []
      };
      const sealed = codec.seal(state);
      await database.write(codec.namespace, null, sealed);
      codec.assertCurrent();
      const readback = await database.read(codec.namespace);
      if (!readback || envelopeDigest(readback) !== envelopeDigest(sealed))
        return fail('exact_readback_required');
      codec.open(readback);
      marker.state = 'Enrolled';
      await this.storage.set(key, marker);
      codec.assertCurrent();
      const done = await presence(this.storage, key);
      if (!done.present || JSON.stringify(done.value) !== JSON.stringify(marker))
        return fail('enrollment_readback');
    }
    finally {
      if (bookPermit) bookInstallationGrants.delete(bookPermit);
      await database?.close();
      await transition.close();
    }
  }
}
