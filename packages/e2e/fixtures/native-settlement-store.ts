/** Disposable actual-wallet/IndexedDB storage checks. No native settlement or spending authority. */
import { initialize } from '../../wasm/src/index';
import { WalletKeystore } from '../../core/src/keystore';
import { ChromeLocalStorage } from '../../core/src/state/platform';
import { generateMnemonicPhrase } from '../../core/src/hd';
import { authoritativeChromeStorage } from './authoritative-chrome-storage';
import { SettlementStore } from '../../core/src/swaps/basicswap/settlement-store';
import { SETTLEMENT_DB, SettlementRefusal, settlementDigest, settlementCaseId } from '../../core/src/swaps/basicswap/settlement-record';

const check = (value: unknown, cause: string) => { if (!value) throw new Error(cause); };
const hash = (n: number) => n.toString(16).padStart(64, '0');
let phase = 'initialize';
export const currentPhase = () => phase;
async function denied(pending: Promise<unknown>, outcome?: SettlementRefusal['outcome']) {
  try { await pending; } catch (error) { check(error instanceof SettlementRefusal, 'refusal_type');
    if (outcome) check((error as SettlementRefusal).outcome === outcome, 'refusal_outcome'); return; }
  throw new Error('refusal_missing');
}
async function raw<T>(stores: string | string[], mode: IDBTransactionMode,
  body: (tx: IDBTransaction, done: (value: T) => void) => void): Promise<T> {
  const db = await new Promise<IDBDatabase>((yes, no) => { const open = indexedDB.open(SETTLEMENT_DB, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore('authority'); open.result.createObjectStore('cases'); };
    open.onsuccess = () => yes(open.result); open.onerror = () => no(new Error('fixture_open')); });
  try { return await new Promise<T>((yes, no) => { const tx = db.transaction(stores, mode, { durability: 'strict' });
    let result!: T; tx.oncomplete = () => yes(result); tx.onabort = () => no(new Error('fixture_abort'));
    body(tx, value => { result = value; }); }); } finally { db.close(); }
}
function abortNext(mode: IDBTransactionMode) {
  const original = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function(...args: Parameters<IDBDatabase['transaction']>) {
    const tx = original.apply(this, args);
    if (this.name === SETTLEMENT_DB && args[1] === mode) {
      IDBDatabase.prototype.transaction = original;
      queueMicrotask(() => tx.abort());
    }
    return tx;
  };
  return () => { IDBDatabase.prototype.transaction = original; };
}
export async function run(): Promise<string[]> {
  const properties: string[] = [];
  const local = authoritativeChromeStorage('smirk-settlement-storage-fixture-wallet-v1', () => {}).area;
  Object.assign(globalThis, { chrome: { runtime: { getURL: () => new URL('/smirk_wasm_bg.wasm', location.href).href },
    storage: { local, onChanged: { addListener() {}, removeListener() {} } } } });
  const response = await fetch('/smirk_wasm_bg.wasm'); check(response.ok, 'wallet_artifact'); await initialize(await response.arrayBuffer());
  const storage = new ChromeLocalStorage(), owner = new WalletKeystore(storage);
  const passwordBytes = crypto.getRandomValues(new Uint8Array(32));
  let password = Array.from(passwordBytes, n => n.toString(16).padStart(2, '0')).join(''); passwordBytes.fill(0);
  let store: SettlementStore | undefined;
  try {
    const wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password, iterations: 1000 });
    const codec = await owner.captureSettlementCodec(wallet); store = new SettlementStore(wallet, codec);
    phase = 'complete_namespace_prefix';
    for (const suffix of ['\u0080', '~extra', `${hash(99)}:extra`]) {
      const key = `${codec.namespace}:${suffix}`;
      await raw<void>('cases', 'readwrite', tx => { tx.objectStore('cases').put('orphan fixture', key); });
      await denied(store.enroll());
      const absent = await raw<boolean>('authority', 'readonly', (tx, done) => {
        const a = tx.objectStore('authority').get(`${codec.namespace}:anchor`), i = tx.objectStore('authority').get(`${codec.namespace}:index`);
        i.onsuccess = () => done(a.result === undefined && i.result === undefined);
      });
      check(absent, 'orphan_enrolled_authority');
      await raw<void>('cases', 'readwrite', tx => { tx.objectStore('cases').delete(key); });
    }
    properties.push('all high-suffix and extra-component orphan rows refuse before enrollment writes');
    phase = 'enroll_pending_ready'; await store.enroll(); await denied(store.enroll());
    const policy = JSON.stringify({ schema: 1, wowDestination: wallet.addresses.wow, wowMaxFee: '1000000000',
      wowFeePerWeight: '260000', wowFeeMask: '10000', wowRestoreOrigin: '883200', fundingValidUntil: '2000000000',
      wowMinConfirmations: 10, ltcLockMinConfirmations: 6, ltcReleaseMarginSeconds: 3600, refundSpendMinConfirmations: 6 });
    const original = JSON.stringify({ schema: 1 });
    // Storage tests retain opaque ciphertext only. Native parsing is a separate integration check.
    const descriptor = JSON.stringify({ schema: 1, session32: hash(1), graphDigest32: hash(2), sourceV5Digest32: hash(3),
      readyLocatorId: hash(4), readyPreparedDigest32: hash(5), settlementNamespace32: hash(6), readyAcknowledgementDigest32: hash(7),
      reservationOperation32: hash(8), planDigest32: hash(9), authorityHistory32: hash(10), backendIdentity32: hash(11),
      unsignedLockTxid: hash(12), policyJson: policy, policyDigest32: settlementDigest(new TextEncoder().encode(policy)),
      recoveryDescriptorJson: original, recoveryDescriptorDigest32: settlementDigest(new TextEncoder().encode(original)) });
    const id = settlementCaseId(codec.namespace, descriptor); check(await store.observeCase(id) === null, 'proven_absence');
    const pending = await store.registerPending(descriptor);
    check(pending.phase === 'Pending' && pending.capsule === null, 'pending_not_ready');
    const first = crypto.getRandomValues(new Uint8Array(80));
    const ready = await store.compareReplace(id, pending.revision, null, first);
    check(ready.phase === 'Ready' && ready.capsule?.digest32 === settlementDigest(first), 'ready_readback');
    await denied(store.compareReplace(id, pending.revision, null, first), 'Conflict');
    properties.push('actual strict CAS acknowledges Pending and encrypted Ready; stale revision cannot replace it');
    phase = 'acknowledged_write_readback_abort';
    const second = crypto.getRandomValues(new Uint8Array(80)), restore = abortNext('readonly');
    try { await denied(store.compareReplace(id, ready.revision, ready.capsule!.digest32, second), 'OutcomeUnknown'); }
    finally { restore(); }
    await store.close();
    store = new SettlementStore(wallet, await owner.captureSettlementCodec(wallet));
    const observed = await store.readCase(id);
    check(observed.capsule?.digest32 === settlementDigest(second), 'new_read_after_unknown');
    properties.push('committed ciphertext plus failed separate read remains unknown to its caller; fresh read observes the saved result');
    phase = 'terminal_abort_before_write';
    const third = crypto.getRandomValues(new Uint8Array(80)), restoreWrite = abortNext('readwrite');
    try { await denied(store.compareReplace(id, observed.revision, observed.capsule!.digest32, third), 'ConfirmedNotWritten'); }
    finally { restoreWrite(); }
    check((await store.readCase(id)).capsule?.digest32 === observed.capsule?.digest32, 'aborted_write_changed_record');
    properties.push('actual pre-commit transaction abort preserves the previous exact ciphertext');
    phase = 'fresh_wallet_custody'; await store.close(); owner.lock();
    const fresh = new WalletKeystore(storage), reopened = await fresh.unlock(password);
    const nextStore = new SettlementStore(reopened, await fresh.captureSettlementCodec(reopened));
    try { check((await nextStore.readCase(id)).capsule?.digest32 === observed.capsule?.digest32, 'fresh_custody_read');
      fresh.lock(); await denied(nextStore.readCase(id)); }
    finally { await nextStore.close(); fresh.lock(); }
    properties.push('fresh wallet unlock authenticates saved records; a real lock revokes the old owner');
    phase = 'complete'; return properties;
  } finally { password = ''; owner.lock(); await store?.close(); }
}
Object.assign(globalThis, { settlementStorageFixture: { run, currentPhase } });
