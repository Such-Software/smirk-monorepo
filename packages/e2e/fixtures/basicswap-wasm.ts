import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { secp256k1 } from '@noble/curves/secp256k1';
import { WalletKeystore } from '../../core/src/keystore';
import { generateMnemonicPhrase } from '../../core/src/hd';
import { WebLocalStorage } from '../../core/src/state/platform';
import { BasicSwapSession, type BrowserModule, type WasmOutbox } from '../../core/src/swaps/basicswap/session';
import { IndexedDbCheckpointStore } from '../../core/src/swaps/basicswap/indexeddb';

const NOW = 1_800_000_000n;
const encoder = new TextEncoder();
const check = (ok: boolean, reason: string): void => { if (!ok) throw new Error(reason); };
async function refused(operation: () => Promise<unknown>): Promise<void> {
  try { await operation(); } catch { return; }
  throw new Error('Operation unexpectedly succeeded.');
}
let module: BrowserModule;
let keystore: WalletKeystore;
let session: BasicSwapSession;

export async function initializeModule(): Promise<void> {
  const url = '/swap_core.js';
  const loaded = await import(url);
  await loaded.default({ module_or_path: '/swap_core_bg.wasm' });
  module = loaded;
}
export async function wallet(password: string, create: boolean): Promise<void> {
  keystore = new WalletKeystore(new WebLocalStorage());
  const unlocked = create
    ? await keystore.createWallet({ mnemonic: generateMnemonicPhrase(), password, iterations: 1_000 })
    : await keystore.unlock(password);
  session = await BasicSwapSession.open(module, keystore, unlocked,
    { enabled: true, network: 'regtest', initialize: create, now: NOW });
}
export async function publicKey(): Promise<string> { return bytesToHex(await session.messagingPublicKey()); }
export async function request(event: unknown, discovery: number[]): Promise<string> {
  const key = new Uint8Array(discovery);
  try { await session.beginRequest(encoder.encode(JSON.stringify(event)), key, NOW); }
  finally { key.fill(0); discovery.fill(0); }
  return finish();
}
async function finish(now = NOW): Promise<string> {
  while (!await session.advanceWork()) await new Promise((resolve) => setTimeout(resolve, 0));
  return session.commitDraft(now);
}
export async function ack(event: unknown, now: number): Promise<string> {
  await session.beginAck(encoder.encode(JSON.stringify(event)), BigInt(now));
  return finish(BigInt(now));
}
export async function delivery(now: number) { return session.nextDelivery(BigInt(now)); }
export async function receipt(id: string, now: number): Promise<void> { await session.relayAccepted(id, BigInt(now)); }
export async function accept(id: string, event: unknown, now: number): Promise<void> {
  await session.acceptAck(id, encoder.encode(JSON.stringify(event)), BigInt(now));
}
export async function statuses() { return session.sessions(); }
export async function closeWallet(): Promise<void> { await keystore.lock(); }
export async function rejectCandidate(): Promise<void> {
  await refused(() => session.beginAck(encoder.encode('{}'), NOW));
  await session.sessions();
}

export async function rawChecks(): Promise<string[]> {
  const passed: string[] = [];
  const mark = (value: string): void => { passed.push(value); console.info(`wasm-check: ${value}`); };
  const key = crypto.getRandomValues(new Uint8Array(32));
  const messaging = secp256k1.utils.randomPrivateKey();
  const scope = crypto.getRandomValues(new Uint8Array(32));
  const handles: WasmOutbox[] = [];
  const stores: IndexedDbCheckpointStore[] = [];
  async function storage(namespace = scope) {
    const controller = new AbortController();
    const store = await IndexedDbCheckpointStore.open(namespace, { signal: controller.signal, assertCurrent() {} }, true);
    stores.push(store);
    return store;
  }
  function handle(store: { load: () => Promise<Uint8Array | null>; replace: (expected: Uint8Array | null, bytes: Uint8Array) => Promise<void>; close: () => void }, storageKey = key, namespace = scope) {
    const value = new module.BrowserOutbox(store, storageKey, messaging, namespace, true, 'regtest');
    handles.push(value);
    return value;
  }
  try {
    const firstStore = await storage();
    let disabled = false;
    try { new module.BrowserOutbox(firstStore, key, messaging, scope, false, 'regtest'); } catch { disabled = true; }
    check(disabled && await firstStore.load() === null, 'Disabled constructor touched storage.');
    const first = handle(firstStore);
    await first.initialize(true, NOW);
    check((await first.sessions()).length === 0, 'Fresh outbox is not empty.');
    const initial = await firstStore.load();
    check(initial !== null && initial.length > 40, 'Encrypted checkpoint is missing.');
    mark('real Rust checkpoint creation');

    await refused(() => first.begin_ack(encoder.encode('{}'), NOW, 3600));
    await first.sessions();
    await refused(() => first.next_delivery(NOW - 1n));
    await first.sessions();
    mark('invalid input preserves usable state');

    const wrongKey = crypto.getRandomValues(new Uint8Array(32));
    try { await refused(() => handle(firstStore, wrongKey).initialize(false, NOW)); }
    finally { wrongKey.fill(0); }
    const secondStore = await storage();
    const recovered = handle(secondStore);
    await recovered.initialize(false, NOW);
    const stale = handle(await storage());
    await stale.initialize(false, NOW);
    const writes = await Promise.allSettled([recovered.next_delivery(NOW), stale.next_delivery(NOW)]);
    check(writes.filter((value) => value.status === 'fulfilled').length === 1, 'Stale Rust writer was admitted.');
    await refused(() => (writes[0]!.status === 'rejected' ? recovered : stale).sessions());
    mark('wrong key refusal and stale Rust writer exclusion');

    const corruptStore = await storage();
    const before = (await corruptStore.load())!;
    const corrupt = before.slice(); corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 1;
    await corruptStore.replace(sha256(before), corrupt);
    await refused(() => handle(corruptStore).initialize(false, NOW));
    const absentScope = crypto.getRandomValues(new Uint8Array(32));
    await refused(async () => handle(await storage(absentScope), key, absentScope).initialize(false, NOW));
    mark('tampering and missing scope refuse recovery');

    for (const phase of ['before', 'after', 'error-after'] as const) {
      const ns = crypto.getRandomValues(new Uint8Array(32));
      const store = await storage(ns);
      let pause = false;
      let reached!: () => void;
      const reachedPromise = new Promise<void>((resolve) => { reached = resolve; });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const controlled = {
        load: () => store.load(), close: () => store.close(),
        async replace(expected: Uint8Array | null, bytes: Uint8Array) {
          if (pause && phase === 'before') { reached(); await gate; }
          await store.replace(expected, bytes);
          if (pause && phase !== 'before') { reached(); await gate; }
          if (pause && phase === 'error-after') throw new Error('Injected receipt failure.');
        },
      };
      const outbox = handle(controlled, key, ns);
      await outbox.initialize(true, NOW);
      const prior = bytesToHex(sha256((await store.load())!));
      pause = true;
      const pending = outbox.next_delivery(NOW + 1n);
      const rejected = refused(() => pending);
      await reachedPromise;
      if (phase !== 'error-after') outbox.close();
      else release();
      await rejected; // Cancellation must finish even while the host Promise waits.
      release();
      await refused(() => outbox.sessions());
      const restoredStore = await storage(ns);
      const restored = handle(restoredStore, key, ns);
      await restored.initialize(false, NOW);
      check((bytesToHex(sha256((await restoredStore.load())!)) === prior) === (phase === 'before'), 'Commit boundary differs after recovery.');
      await restored.sessions();
      mark(`${phase} commit cancellation or refusal requires recovery`);
    }

    let loadStarted!: () => void;
    const started = new Promise<void>((resolve) => { loadStarted = resolve; });
    const hanging = handle({ load: () => { loadStarted(); return new Promise(() => {}); }, replace: async () => {}, close() {} });
    const opening = refused(() => hanging.initialize(false, NOW));
    await started;
    hanging.close();
    await opening;
    mark('close cancels an unresponsive host promise');
  } finally {
    for (const value of handles) { value.close(); value.free(); }
    for (const value of stores) value.close();
    key.fill(0); messaging.fill(0);
  }
  return passed;
}

export async function lockDuringCommit(password: string): Promise<void> {
  session.close();
  const original = IndexedDbCheckpointStore.prototype.replace;
  let pause = false;
  let reached!: () => void;
  const started = new Promise<void>((resolve) => { reached = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  IndexedDbCheckpointStore.prototype.replace = async function(expected, bytes) {
    if (pause) { reached(); await gate; }
    await original.call(this, expected, bytes);
  };
  try {
    session = await BasicSwapSession.open(module, keystore, keystore.getUnlocked(),
      { enabled: true, network: 'regtest', initialize: false, now: NOW });
    pause = true;
    const pending = refused(() => session.nextDelivery(NOW + 100n));
    await started;
    await keystore.lock();
    await pending;
    release();
    await refused(() => session.sessions());
  } finally { release(); IndexedDbCheckpointStore.prototype.replace = original; }
  await wallet(password, false);
  await session.sessions();
}
