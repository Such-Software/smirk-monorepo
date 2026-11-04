/// <reference path="../popup/native-swap-product-config.d.ts" />
/** Inert storage qualification only. This entry accepts no archive, password or wallet command. */
import { ChromeLocalStorage, ChromeSessionStorage } from '@smirk/core';
import { walletWasmArtifactDigest } from '@smirk/wasm';
import initializeProduct from '../popup/native-swap-product-loader';
import { configuration } from '@smirk/internal/native-swap-product-config';
import { ensureWasmInit } from '../popup/wasm-init';

const CANARY_KEY = 'smirk.recovery.storage-smoke.v1';
const CANARY = 'public-inert-restart-canary-v1';
const DATABASE = 'smirk-native-recovery-storage-smoke-v1';
const STORE = 'canary';
const LOCK = 'smirk-native-recovery-storage-smoke-v1';
let attempted = false;
const fail = (cause: string): never => { throw new Error('Recovery storage check refused: ' + cause + '.'); };
const check = (value: unknown, cause: string): void => { if (!value) fail(cause); };
const emptyArea = (value: unknown): boolean => !!value && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).length === 0;
function canaryArea(value: unknown): boolean {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  const fields = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(value).length === 1 && !!fields[CANARY_KEY] && 'value' in fields[CANARY_KEY]!
    && fields[CANARY_KEY]!.value === CANARY;
}
interface SmokeCommon {
  readonly schema: 1;
  readonly kind: 'native-settlement-recovery-storage-smoke';
  readonly state: 'complete';
  readonly extensionIdDigest32: string;
  readonly productWasmDigest32: string;
  readonly walletWasmDigest32: string;
}
export type NativeRecoveryStorageSmoke = SmokeCommon & (
  Readonly<{ phase: 'import'; initialApplicationStorageEmpty: true; localRoundTrip: true;
    sessionRoundTrip: true; idbTerminalRoundTrip: true; webLockExclusion: true }>
  | Readonly<{ phase: 'verify'; localCanaryPersisted: true; idbCanaryPersisted: true;
    sessionAreaEmpty: true; webLockAvailable: true }>
);
/** One call in each fresh process; both phases retain their public canaries. */
export async function runNativeSettlementRecoverySmoke(): Promise<NativeRecoveryStorageSmoke> {
  check(arguments.length === 0 && !attempted, 'one fixed attempt required'); attempted = true;
  const currentUrl = new URL(location.href), phase = currentUrl.searchParams.get('phase');
  check(currentUrl.protocol === 'chrome-extension:' && currentUrl.host === chrome.runtime.id
    && currentUrl.pathname === '/recovery.html' && !currentUrl.hash && !currentUrl.username && !currentUrl.password
    && currentUrl.searchParams.size === 1 && (phase === 'import' || phase === 'verify'), 'fixed extension page required');
  const startWall = Date.now(), startMono = performance.now(); let lastWall = startWall, lastMono = startMono;
  const current = () => {
    const wall = Date.now(), mono = performance.now();
    check(Number.isSafeInteger(wall) && wall >= lastWall && wall - startWall < 30000
      && Number.isFinite(mono) && mono >= lastMono && mono - startMono < 30000, 'clock or deadline changed');
    lastWall = wall; lastMono = mono;
    check(location.href === currentUrl.href && document.visibilityState === 'visible' && document.hasFocus(), 'foreground changed');
  };
  current();
  check(configuration.enabled && typeof navigator.locks?.request === 'function'
    && typeof indexedDB.databases === 'function' && !!chrome.storage?.local && !!chrome.storage.session, 'required platform unavailable');
  const locks = await navigator.locks.query(); current();
  check(locks.held?.length === 0 && locks.pending?.length === 0, 'origin lock inventory occupied');
  let database: IDBDatabase | undefined;
  try {
    await navigator.locks.request(LOCK, { mode: 'exclusive', ifAvailable: true }, async lock => {
      check(lock, 'profile lock unavailable'); current();
      await navigator.locks.request(LOCK, { mode: 'exclusive', ifAvailable: true }, probe => {
        check(probe === null, 'exclusive lock admitted a competitor');
      }); current();
      const local = new ChromeLocalStorage(), session = new ChromeSessionStorage();
      const priorLocal = await chrome.storage.local.get(null); current();
      const priorSession = await chrome.storage.session.get(null); current();
      const inventory = await indexedDB.databases(); current();
      check(emptyArea(priorSession) && sessionStorage.length === 0, 'session did not start empty');
      if (phase === 'import') {
        check(emptyArea(priorLocal) && localStorage.length === 0 && inventory.length === 0, 'fresh profile storage occupied');
      } else {
        check(canaryArea(priorLocal) && localStorage.length === 1 && localStorage.getItem(CANARY_KEY) === CANARY
          && inventory.length === 1 && inventory[0]?.name === DATABASE && inventory[0]?.version === 1,
          'retained storage inventory differs');
      }
      // Existing product loaders initialize code only; this entry never constructs a native actor.
      await ensureWasmInit(); current();
      const wallet = walletWasmArtifactDigest(); check(wallet.state === 'ready', 'wallet module is untracked');
      await initializeProduct(); current();
      const walletAfter = walletWasmArtifactDigest();
      check(wallet.state === 'ready' && walletAfter.state === 'ready' && walletAfter.digest32 === wallet.digest32,
        'wallet module identity changed');
      database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DATABASE, 1); let abandoned = false;
        const refuse = () => { abandoned = true; reject(new Error('Recovery storage check refused: database open failed.')); };
        request.onblocked = refuse; request.onerror = refuse;
        request.onupgradeneeded = event => {
          try { current(); check(phase === 'import' && event.oldVersion === 0, 'unexpected database creation');
            request.result.createObjectStore(STORE); }
          catch { request.transaction?.abort(); refuse(); }
        };
        request.onsuccess = () => { if (abandoned) request.result.close(); else resolve(request.result); };
      });
      current(); check(database.version === 1 && database.objectStoreNames.length === 1
        && database.objectStoreNames.contains(STORE), 'database schema differs');
      if (phase === 'import') {
        await local.set(CANARY_KEY, CANARY); current();
        localStorage.setItem(CANARY_KEY, CANARY);
        await new Promise<void>((resolve, reject) => {
          const transaction = database!.transaction(STORE, 'readwrite', { durability: 'strict' });
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(new Error('Recovery storage check refused: canary commit aborted.'));
          transaction.onerror = () => {};
          transaction.objectStore(STORE).add(CANARY, 'restart');
        }); current();
      }
      await new Promise<void>((resolve, reject) => {
        const transaction = database!.transaction(STORE, 'readonly');
        const keys = transaction.objectStore(STORE).getAllKeys(), values = transaction.objectStore(STORE).getAll();
        transaction.oncomplete = () => {
          if (keys.result.length === 1 && keys.result[0] === 'restart' && values.result.length === 1 && values.result[0] === CANARY) resolve();
          else reject(new Error('Recovery storage check refused: canary readback differs.'));
        };
        transaction.onabort = () => reject(new Error('Recovery storage check refused: canary read aborted.'));
        transaction.onerror = () => {};
      }); current();
      check(canaryArea(await chrome.storage.local.get(null)) && await local.get(CANARY_KEY) === CANARY
        && localStorage.length === 1 && localStorage.getItem(CANARY_KEY) === CANARY, 'persistent readback differs'); current();
      if (phase === 'import') {
        await session.set(CANARY_KEY, CANARY); current();
        sessionStorage.setItem(CANARY_KEY, CANARY);
        check(canaryArea(await chrome.storage.session.get(null)) && await session.get(CANARY_KEY) === CANARY
          && sessionStorage.length === 1 && sessionStorage.getItem(CANARY_KEY) === CANARY, 'session readback differs'); current();
      } else check(emptyArea(await chrome.storage.session.get(null)) && sessionStorage.length === 0, 'session gained unknown state');
      current();
    });
  } finally { database?.close(); }
  current();
  await navigator.locks.request(LOCK, { mode: 'exclusive', ifAvailable: true }, lock => {
    check(lock, 'released lock unavailable');
  }); current();
  const finalLocks = await navigator.locks.query(); current();
  check(finalLocks.held?.length === 0 && finalLocks.pending?.length === 0, 'origin lock not retired');
  const wallet = walletWasmArtifactDigest(); check(wallet.state === 'ready', 'wallet module changed');
  if (wallet.state !== 'ready' || !configuration.enabled || (phase !== 'import' && phase !== 'verify')) return fail('result unavailable');
  document.getElementById('status')!.textContent = 'Storage readback verified.';
  const extensionIdDigest32 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(chrome.runtime.id))), byte => byte.toString(16).padStart(2, '0')).join(''); current();
  const common = { schema: 1 as const, kind: 'native-settlement-recovery-storage-smoke' as const, state: 'complete' as const,
    extensionIdDigest32, productWasmDigest32: configuration.metadata.wasmSha256, walletWasmDigest32: wallet.digest32 };
  return phase === 'import'
    ? Object.freeze({ ...common, phase, initialApplicationStorageEmpty: true, localRoundTrip: true,
      sessionRoundTrip: true, idbTerminalRoundTrip: true, webLockExclusion: true })
    : Object.freeze({ ...common, phase, localCanaryPersisted: true, idbCanaryPersisted: true,
      sessionAreaEmpty: true, webLockAvailable: true });
}
