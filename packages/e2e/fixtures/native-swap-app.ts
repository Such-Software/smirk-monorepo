/** Actual App entry qualification. Synthetic custody stays in the disposable browser. */
import '../../extension/src/popup/styles.css';
import { initialize } from '@smirk/wasm';
import { api, generateMnemonicPhrase, writeBackendConfig } from '@smirk/core';
import { installPublicAmountObserver } from './native-public-amount-observer.mjs';
import { authoritativeChromeStorage } from './authoritative-chrome-storage';
let publicAmounts: ReturnType<typeof installPublicAmountObserver> | undefined;
let walletSigns = 0, publicWritesCompleted = 0, publicTabRequests = 0, publicWriteEpochChanged = false;
let phase = 'setup', initializations = 0, preparations = 0, frees = 0, observedAcquisitions = 0;
let holdKeystore = false, holdClose = false, observeAcquisitions = false, nativeUnlockInFlight = 0, nativeUnlocks = 0, nativePermits = 0;
let ordinaryReplacement: object | undefined;
let loadedManagers = new WeakSet<object>();
const restorers: (() => void)[] = [];
const check = (value: unknown, cause: string): void => { if (!value) throw new Error(cause); };
export const currentPhase = () => phase;
async function control(path: string, body?: unknown): Promise<unknown> {
 const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
 check(response.ok, 'app_fixture_control_refused'); return response.json();
}
function chromeAdapter() {
 const listeners = new Set<(changes: Record<string, unknown>, area: string) => void>(), session = new Map<string, unknown>();
 const emit = (keys: string[], area: string) => { const changes = Object.fromEntries(keys.map(key => [key, {}])); for (const listener of listeners) listener(changes, area); };
 const actualLocal = authoritativeChromeStorage('smirk-native-app-fixture-local-v1', keys => emit(keys, 'local')).area;
 const local = { ...actualLocal, async get(keys: Parameters<typeof actualLocal.get>[0]) {
  const eligible = holdKeystore && nativeUnlockInFlight > 0;
  const result = await actualLocal.get(keys);
  const encrypted = typeof keys === 'string' ? result[keys] : null;
  if (eligible && encrypted && typeof encrypted === 'object' && Object.hasOwn(encrypted, 'encryptedMnemonic')) { holdKeystore = false; await control('/fixture/keystore-hold'); }
  return result;
 } };
 const publicKey = 'smirk:native-public-intent';
 const sessionArea = {
  async get(key: string) {
   if (key === publicKey) { const value = await control('/fixture/public-session'); return value === null ? {} : { [key]: value }; }
   return session.has(key) ? { [key]: structuredClone(session.get(key)) } : {};
  },
  async set(values: Record<string, unknown>) {
   for (const [key, value] of Object.entries(values)) {
    if (key === publicKey) { publicAmounts?.markSlot(value); const before = api.getBackendGeneration(); await control('/fixture/public-session', value); publicWriteEpochChanged = api.getBackendGeneration() !== before; publicWritesCompleted++; publicAmounts?.markDOM('write-terminal'); }
    else session.set(key, structuredClone(value));
   }
   emit(Object.keys(values), 'session');
  },
  async remove(key: string) { check(key !== publicKey, 'public_preference_remove_forbidden'); session.delete(key); emit([key], 'session'); },
 };
 const messages = new Set<unknown>();
 Object.assign(globalThis, { chrome: {
  runtime: { id: 'smirk-native-app-fixture', getURL: (path: string) => new URL('/' + path.replace(/^\//, ''), location.origin).href,
   sendMessage: async (message: { type?: string }) => { if (message.type === 'DM_WATCH_CLEAR') return; throw Error('Unsupported fundless fixture background operation.'); },
   onMessage: { addListener: (listener: unknown) => messages.add(listener), removeListener: (listener: unknown) => messages.delete(listener) } },
  extension: { getViews: () => new URL(location.href).searchParams.get('ctx') === 'popup' ? [window] : [] },
  tabs: { create: async ({ url }: { url: string }) => { publicTabRequests++; check(new URL(url).origin === location.origin && new URL(url).pathname === '/popup.html', 'app_tab_route_refused'); return control('/fixture/open-tab', { url }); } },
  storage: { local, session: sessionArea, onChanged: { addListener: (listener: never) => listeners.add(listener), removeListener: (listener: never) => listeners.delete(listener) } },
 } });
}
/** Bootstrap is a declared synthetic warm backend session, never an auth qualification. */
export async function boot(input: { password: string; relay: string; locked?: boolean }): Promise<unknown> {
 check(typeof input.password === 'string' && input.password.length === 64, 'app_fixture_password');
 check(input.relay === location.origin.replace('http:', 'ws:') + '/relay', 'app_fixture_relay'); chromeAdapter();
 const { Transaction } = await import('@scure/btc-signer'); const originalSign = Transaction.prototype.signIdx;
 Transaction.prototype.signIdx = function(...args: Parameters<typeof originalSign>) { walletSigns++; return originalSign.apply(this, args); };
 restorers.push(() => { Transaction.prototype.signIdx = originalSign; });
 const response = await fetch('/wasm/smirk_wasm_bg.wasm', { cache: 'no-store' }); check(response.ok, 'app_wallet_artifact'); await initialize(await response.arrayBuffer());
 const { storage, store, walletKeystore } = await import('../../extension/src/popup/singletons');
 const { writeSessionCache, tryRestoreSessionCache } = await import('../../extension/src/popup/session-cache');
 const { ensureSessionSecrets } = await import('../../extension/src/popup/session-signing');
 const { writeBootstrapCache } = await import('../../extension/src/popup/bootstrap-cache');
 const { NativeSwapSession } = await import('../../extension/src/popup/native-swap-session');
 const { configuration, loadProduct } = await import('@smirk/internal/native-swap-product-config');
 const before = await walletKeystore.getState();
 let fingerprint: string;
 if (input.locked) {
  check(before.kind === 'locked', 'app_target_not_locked'); fingerprint = before.kind === 'locked' ? before.keystore.fingerprint : '';
 } else {
  const wallet = before.kind === 'empty'
   ? await walletKeystore.createWallet({ mnemonic: generateMnemonicPhrase(), password: input.password, iterations: 1000 })
   : await walletKeystore.unlock(input.password);
  fingerprint = wallet.fingerprint; await ensureSessionSecrets(wallet); await store.update(value => { value.ui.autoLockMinutes = 30; });
  await writeSessionCache(wallet, 30); walletKeystore.lock(); await tryRestoreSessionCache();
  const restored = walletKeystore.getUnlocked(); check(restored.fingerprint === fingerprint && restored.seed === undefined, 'app_scoped_restore_missing');
 }
 const saved = await storage.get<{ url: string; apiStyle: 'namespaced'; chosenAt: number }>('smirk_backend_v1');
 const config = saved ?? { url: location.origin + '/api/v1', apiStyle: 'namespaced' as const, chosenAt: Date.now() };
 check(config.url === location.origin + '/api/v1' && config.apiStyle === 'namespaced', 'app_saved_backend_mismatch');
 api.setBaseUrl(config.url); api.setWalletApiStyle(config.apiStyle); if (!saved) await writeBackendConfig(storage, config);
 await writeBootstrapCache({ fingerprint, backendUrl: config.url, accessToken: crypto.randomUUID(), bootstrap: { userId: crypto.randomUUID(), isNew: false, restoreState: 'existing' } });
 if (configuration.enabled) {
  // Load only the admitted generated JS for observation. The real App factory
  // must initialize its own verified WASM later, after full custody/adoption.
  const product = await loadProduct(), prototype = product.PlatformOwnedJournal.prototype;
  const originalInitialize = prototype.initialize, originalPrepare = prototype.prepareOfferOnce!, originalFree = prototype.free;
  prototype.initialize = function(...args: Parameters<typeof originalInitialize>) { initializations++; return originalInitialize.apply(this, args); };
  prototype.prepareOfferOnce = function(...args: Parameters<typeof originalPrepare>) { preparations++; return originalPrepare.apply(this, args); };
  prototype.free = function() { frees++; return originalFree.call(this); };
  restorers.push(() => { prototype.initialize = originalInitialize; prototype.prepareOfferOnce = originalPrepare; prototype.free = originalFree; });
 }
 const keystorePrototype = Object.getPrototypeOf(walletKeystore) as typeof walletKeystore;
 const originalPermit = keystorePrototype.captureNativeUnlockAdmission, originalUnlock = keystorePrototype.unlockForNative;
 keystorePrototype.captureNativeUnlockAdmission = function(...args: Parameters<typeof originalPermit>) { nativePermits++; return originalPermit.apply(this, args); };
 keystorePrototype.unlockForNative = function(...args: Parameters<typeof originalUnlock>) {
  nativeUnlocks++; nativeUnlockInFlight++; const result = originalUnlock.apply(this, args);
  void result.then(() => { nativeUnlockInFlight--; }, () => { nativeUnlockInFlight--; }); return result;
 };
 restorers.push(() => { keystorePrototype.captureNativeUnlockAdmission = originalPermit; keystorePrototype.unlockForNative = originalUnlock; });
 const originalClose = NativeSwapSession.prototype.close, originalLoad = NativeSwapSession.prototype.loadRecoveries;
 NativeSwapSession.prototype.close = function() {
  const result = originalClose.call(this);
  return holdClose ? result.then(async () => { await control('/fixture/close-hold'); }) : result;
 };
 NativeSwapSession.prototype.loadRecoveries = function() {
  if (observeAcquisitions && !loadedManagers.has(this)) { loadedManagers.add(this); observedAcquisitions++; }
  return originalLoad.call(this);
 };
 restorers.push(() => { NativeSwapSession.prototype.close = originalClose; NativeSwapSession.prototype.loadRecoveries = originalLoad; });
 publicAmounts = installPublicAmountObserver({ Input: HTMLInputElement, document, readEpoch: () => api.getBackendGeneration(), now: () => performance.now() });
 restorers.push(() => publicAmounts?.restore());
 phase = 'actual_app_mount'; await import('../../extension/src/popup/index');
 return { schema: 1, productAvailable: configuration.enabled, scopedRestored: !input.locked,
  platformStorage: { local: 'indexeddb-backed-e2e-adapter', session: 'memory-with-public-preference-loopback-slot', privilegedChromeStorage: false },
  syntheticWarmBootstrap: true };
}
export async function contextAba(): Promise<void> {
 const original = api.getBaseUrl(); api.setBaseUrl(location.origin + '/other-api/v1'); api.setBaseUrl(original);
}
export function setPhase(value: string): void { check(/^[a-z_]{1,64}$/.test(value), 'app_phase_invalid'); phase = value; }
export function holdKeystoreRead(value: boolean): void { holdKeystore = value; }
export function holdManagerClose(value: boolean): void { holdClose = value; }
export function observeManagerAcquisition(): void { observeAcquisitions = true; observedAcquisitions = 0; loadedManagers = new WeakSet(); }
export async function installSyntheticLedger(): Promise<void> {
 const { walletKeystore } = await import('../../extension/src/popup/singletons'); const wallet = walletKeystore.getUnlocked();
 check(wallet.seed instanceof Uint8Array && wallet.seed.length === 64, 'app_full_custody_missing'); await walletKeystore.installLtcSpendLedger(wallet);
}
export async function installOrdinaryReplacement(password: string): Promise<void> {
 const { walletKeystore } = await import('../../extension/src/popup/singletons'); ordinaryReplacement = await walletKeystore.unlock(password);
}
export async function stats(): Promise<unknown> {
 const { walletKeystore } = await import('../../extension/src/popup/singletons'); const state = await walletKeystore.getState();
 return { walletSigns, publicWritesCompleted, publicTabRequests, publicWriteEpochChanged, generation: walletKeystore.captureSessionGeneration(), initializations, preparations, frees, observedAcquisitions, nativePermits, nativeUnlocks, ordinaryReplacementCurrent: state.kind === 'unlocked' && state.wallet === ordinaryReplacement, wallet: state.kind, fullCustody: state.kind === 'unlocked' && state.wallet.seed instanceof Uint8Array && state.wallet.seed.length === 64 };
}
export function restoreObservations(): void { for (const restore of restorers.reverse()) restore(); restorers.length = 0; }

export function publicAmountMark(kind: 'dom-review' | 'before-open'): unknown { publicAmounts?.markDOM(kind); return publicAmountTrace(); }
export function publicAmountTrace(): unknown { return publicAmounts?.snapshot() ?? { schema: 1, unavailable: true, overflow: false, events: [] }; }
