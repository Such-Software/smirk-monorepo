import { WalletKeystore } from '../../core/src/keystore';
import { generateMnemonicPhrase } from '../../core/src/hd';
import { WebLocalStorage } from '../../core/src/state/platform';
import { BasicSwapSession, type ConnectionStatus } from '../../core/src/swaps/basicswap/session';
import { BasicSwapRuntime } from '../../core/src/swaps/basicswap/runtime';
import { basicSwapWorkerModule } from '../../core/src/swaps/basicswap/worker-module';
import { IndexedDbCheckpointStore } from '../../core/src/swaps/basicswap/indexeddb';
import { bytesToHex } from '@noble/hashes/utils';
import { createFixtureClock } from './basicswap-clock.mjs';

const module = basicSwapWorkerModule(new URL('/worker.js', location.href), new URL('/swap_core.js', location.href));
let keystore: WalletKeystore;
let session: BasicSwapSession;
let runtime: BasicSwapRuntime;
let initial: ConnectionStatus[] = [];
const clock = createFixtureClock(1_800_000_000);
let ticks = 0;
setInterval(() => { ticks++; }, 1);
export function time(value: number): void { clock.set(value); }
export function realTime(minimum: number): void { clock.followWallClock(minimum); }
export async function wallet(password: string, create: boolean, url: string): Promise<void> {
  keystore = new WalletKeystore(new WebLocalStorage());
  const unlocked = create ? await keystore.createWallet({ mnemonic: generateMnemonicPhrase(), password, iterations: 1000 })
    : await keystore.unlock(password);
  session = await BasicSwapSession.open(module, keystore, unlocked, { enabled: true, network: 'regtest', initialize: create, now: BigInt(clock.now()) });
  initial = await session.sessions();
  runtime = new BasicSwapRuntime(session, { enabled: true, network: 'regtest', urls: [url], allowLoopback: true }, () => clock.now() * 1000);
}
export async function publicKey(): Promise<string> { return bytesToHex(await session.messagingPublicKey()); }
export function start(): void { runtime.start(); }
export function status() { return runtime.status(); }
export async function sessions() { return runtime.status().connections ?? initial; }
export async function prepare(event: unknown, discovery?: number[]): Promise<{ id: string; responsive: boolean }> {
  const key = discovery ? new Uint8Array(discovery) : undefined;
  const before = ticks;
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(event));
    const id = await runtime.prepare(key ? { event: bytes, discoveryKey: key } : { event: bytes });
    return { id, responsive: ticks > before };
  } finally { key?.fill(0); discovery?.fill(0); }
}
export async function lock(): Promise<void> { await keystore.lock(); }
export async function step(): Promise<void> { await runtime.step(); }
export async function lockAfterReservation(): Promise<void> {
  const original = session.nextDelivery.bind(session);
  session.nextDelivery = async (at) => { const value = await original(at); await keystore.lock(); return value; };
}
export async function lockDuringStorage(password: string): Promise<void> {
  runtime.close();
  await keystore.unlock(password);
  let reached!: () => void;
  const started = new Promise<void>((resolve) => { reached = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let pause = false;
  const original = IndexedDbCheckpointStore.prototype.replace;
  IndexedDbCheckpointStore.prototype.replace = async function(expected, bytes) {
    if (pause) { reached(); await gate; }
    await original.call(this, expected, bytes);
  };
  try {
    session = await BasicSwapSession.open(module, keystore, keystore.getUnlocked(),
      { enabled: true, network: 'regtest', initialize: false, now: BigInt(clock.now()) });
    pause = true;
    const pending = session.nextDelivery(BigInt(clock.now())).then(() => false, () => true);
    await started; await keystore.lock();
    if (!await pending) throw new Error('Worker released a result after wallet lock.');
  } finally { release(); IndexedDbCheckpointStore.prototype.replace = original; }
}
