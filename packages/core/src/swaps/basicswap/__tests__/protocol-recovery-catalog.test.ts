import assert from 'node:assert/strict';
import test from 'node:test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { WalletKeystore } from '../../../keystore';
import { InMemoryStorage } from '../../../state/platform';
import { NativeRecoveryCatalog } from '../protocol-recovery-catalog';
import { NativeRecoveryRefusal, type NativeRecoveryCatalogCodec } from '../protocol-recovery';

const id = '1'.repeat(64);
async function walletFixture() {
  const keystore = new WalletKeystore(new InMemoryStorage());
  const wallet = await keystore.createWallet({ mnemonic: generateMnemonic(wordlist), password: crypto.randomUUID(), iterations: 1000 });
  const codec = await keystore.captureNativeRecoveryCatalogCodec(wallet);
  return { keystore, wallet, codec };
}
function refused(error: unknown): boolean {
  assert.ok(error instanceof NativeRecoveryRefusal);
  assert.ok(!error.message.includes('PRIVATE_CANARY'));
  return true;
}
function install(name: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  return () => { if (previous) Object.defineProperty(globalThis, name, previous); else Reflect.deleteProperty(globalThis, name); };
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

/** Unit-only native-event model. These tests do not claim actual IndexedDB durability or Web Locks execution. */
function nativeEvents() {
  let held = false, closes = 0, aborts = 0;
  let opened!: () => void;
  const openStarted = new Promise<void>(resolve => { opened = resolve; });
  const request = { result: undefined as unknown, error: undefined as unknown,
    onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
  const tx = { durability: 'strict', error: null,
    onabort: null as (() => void) | null, oncomplete: null as (() => void) | null, onerror: null as (() => void) | null,
    abort() { aborts++; },
    objectStore() { return { keyPath: null, autoIncrement: false, indexNames: { length: 0 },
      get() { return {}; }, openCursor() { return {}; } }; },
  };
  const db = { version: 1, objectStoreNames: { length: 2, contains: (name: string) => ['authority', 'locators'].includes(name) },
    transaction() { return tx; }, close() { closes++; }, onversionchange: null, onclose: null };
  const restore = [install('indexedDB', { open() { opened(); return request; } }),
    install('IDBKeyRange', { bound() { return {}; } }),
    install('navigator', { locks: { async request(_name: string, _options: unknown, body: (lock: object) => Promise<unknown>) {
      held = true; try { return await body({}); } finally { held = false; }
    } } })];
  return { request, tx, db, openStarted, held: () => held, closes: () => closes, aborts: () => aborts,
    restore: () => { for (const reset of restore.reverse()) reset(); } };
}

test('catalog requires the original actual-wallet codec, not copied capability labels', async () => {
  const f = await walletFixture();
  try {
    assert.throws(() => new NativeRecoveryCatalog(f.wallet, { ...f.codec }), refused);
    assert.throws(() => new NativeRecoveryCatalog({ ...f.wallet }, f.codec), refused);
    const catalog = new NativeRecoveryCatalog(f.wallet, f.codec);
    await catalog.close();
    await assert.rejects(catalog.read(id), refused);
  } finally { await f.keystore.lock(); }
});

test('unsupported storage refuses enrollment and discovery without calling a storage replacement', async () => {
  const f = await walletFixture(), restore = install('indexedDB', undefined);
  const catalog = new NativeRecoveryCatalog(f.wallet, f.codec);
  try {
    await assert.rejects(catalog.enroll(), refused);
    await assert.rejects(catalog.list(), refused);
    await assert.rejects(catalog.read(id), refused);
    await assert.rejects(catalog.assertCapacity(), refused);
  } finally { await catalog.close(); restore(); await f.keystore.lock(); }
});

test('pagination bounds and accessor-bearing cursors refuse before storage or user getters', async () => {
  const f = await walletFixture(), catalog = new NativeRecoveryCatalog(f.wallet, f.codec);
  try {
    for (const limit of [0, -1, 33, NaN, Infinity, 1.5]) await assert.rejects(catalog.list(null, limit), refused);
    let touched = false;
    const cursor = { revision: 1, indexDigest32: id, get after(): string { touched = true; throw new Error('PRIVATE_CANARY'); } };
    await assert.rejects(catalog.list(cursor), refused);
    assert.equal(touched, false);
  } finally { await catalog.close(); await f.keystore.lock(); }
});

test('closed Prepared acknowledgement metadata rejects getters before asynchronous storage', async () => {
  const f = await walletFixture(), catalog = new NativeRecoveryCatalog(f.wallet, f.codec);
  try {
    let touched = false;
    const ack = { get schema() { touched = true; throw new Error('PRIVATE_CANARY'); } };
    await assert.rejects(catalog.completeReady(id, ack as never), refused);
    assert.equal(touched, false);
  } finally { await catalog.close(); await f.keystore.lock(); }
});

test('close keeps a blocked open and its Web Lock owned until the actual late open retires', async () => {
  const f = await walletFixture(), events = nativeEvents(), catalog = new NativeRecoveryCatalog(f.wallet, f.codec);
  try {
    const reading = assert.rejects(catalog.read(id), refused);
    await events.openStarted;
    let drained = false;
    const closing = catalog.close().then(() => { drained = true; });
    await turn(); assert.equal(drained, false); assert.equal(events.held(), true);
    events.request.result = events.db; events.request.onsuccess!();
    await reading; await closing;
    assert.equal(events.held(), false); assert.equal(drained, true);
    assert.ok(events.closes() > 0, 'late native connection is closed before drain');
  } finally { events.restore(); await f.keystore.lock(); }
});

test('a request error and abort invocation do not retire a native transaction or release its lock', async () => {
  const f = await walletFixture(), events = nativeEvents(), catalog = new NativeRecoveryCatalog(f.wallet, f.codec);
  try {
    const reading = assert.rejects(catalog.read(id), refused);
    await events.openStarted;
    events.request.result = events.db; events.request.onsuccess!(); await turn();
    assert.ok(events.tx.onerror);
    events.tx.onerror!();
    let drained = false;
    const closing = catalog.close().then(() => { drained = true; });
    await turn(); assert.ok(events.aborts() > 0); assert.equal(events.held(), true); assert.equal(drained, false);
    events.tx.onabort!(); await reading; await closing;
    assert.equal(events.held(), false); assert.equal(drained, true);
  } finally { events.restore(); await f.keystore.lock(); }
});

test('a fresh wallet lock revokes catalog access and copied labels cannot restore it', async () => {
  const f = await walletFixture(), catalog = new NativeRecoveryCatalog(f.wallet, f.codec);
  await f.keystore.lock();
  await catalog.close();
  await assert.rejects(catalog.read(id), refused);
  assert.throws(() => new NativeRecoveryCatalog(f.wallet, f.codec), refused);
  assert.throws(() => new NativeRecoveryCatalog(f.wallet, {} as NativeRecoveryCatalogCodec), refused);
});


test('backup snapshot close still owns a blocked native open until its real terminal', async () => {
  const f = await walletFixture(), events = nativeEvents(), catalog = new NativeRecoveryCatalog(f.wallet, f.codec);
  try {
    const read = assert.rejects(catalog.snapshotCiphertextsForBackup(), refused); await events.openStarted;
    let retired = false; const close = catalog.close().then(() => { retired = true; });
    await turn(); assert.equal(retired, false); assert.equal(events.held(), true);
    events.request.result = events.db; events.request.onsuccess!(); await read; await close;
    assert.equal(events.held(), false); assert.equal(retired, true);
  } finally { events.restore(); await f.keystore.lock(); }
});

test('catalog restore refuses caller labels before any database or enrollment work',async()=>{
 const f=await walletFixture(),catalog=new NativeRecoveryCatalog(f.wallet,f.codec);const restore=install('indexedDB',undefined);
 try{await assert.rejects(catalog.restoreNativeBackupRows({type:'native-settlement-restore'}));await assert.rejects(catalog.verifyNativeBackupRows({type:'native-settlement-restore'}));}
 finally{await catalog.close();restore();await f.keystore.lock();}
});

test('readonly restart labels cannot bypass the NativeRecoveryCatalog actual wallet codec',async()=>{
 const f=await walletFixture(),store=new NativeRecoveryCatalog(f.wallet,f.codec);try{await assert.rejects(store.verifyNativeRestartRows({type:'native-settlement-restart'}));}finally{await store.close();await f.keystore.lock();}
});


test('expiry inside authenticated catalog read retains wallet cause and actual terminal abort', async () => {
  const f = await walletFixture();
  const catalog = new NativeRecoveryCatalog(f.wallet, f.codec);
  const header = { schema: 1 as const, namespace: f.codec.namespace, genesis: '2'.repeat(64), revision: 1 };
  const anchor = f.codec.seal({ ...header, kind: 'anchor', id: 'anchor', fingerprint: f.wallet.fingerprint });
  const index = f.codec.seal({ ...header, kind: 'index', id: 'index', entries: [] });
  const requests: Array<{ result: unknown; onsuccess?: () => void }> = [];
  let aborts = 0, writes = 0, armed = false, checks = 0, settled = false;
  const originalAssert = f.keystore.assertUnlockedWallet.bind(f.keystore);
  f.keystore.assertUnlockedWallet = wallet => {
    if (armed && ++checks === 2) wallet.sessionExpiresAtMs = Date.now() - 1;
    originalAssert(wallet);
  };
  const request = (result: unknown) => { const value = { result }; requests.push(value); return value; };
  const tx = { durability: 'strict', error: null, onabort: undefined as (() => void) | undefined,
    oncomplete: undefined as (() => void) | undefined, onerror: undefined as (() => void) | undefined,
    abort() { aborts++; },
    objectStore(name: string) { return { keyPath: null, autoIncrement: false, indexNames: { length: 0 },
      get(key: unknown[]) { return request(key[1] === 'anchor' ? anchor : index); },
      openCursor() { return request(null); }, add() { writes++; }, put() { writes++; }, delete() { writes++; } }; },
  };
  const restore = install('IDBKeyRange', { bound() { return {}; } });
  try {
    // Exercise the real readSnapshot -> snapshot -> authenticated -> codec.open path.
    const reading = (catalog as unknown as { readSnapshot(db: unknown): Promise<unknown> })
      .readSnapshot({ transaction() { return tx; } });
    const observed = reading.then(() => { settled = true; return undefined; }, error => { settled = true; return error; });
    for (const entry of requests.slice(0, -1)) entry.onsuccess!();
    armed = true; requests.at(-1)!.onsuccess!();
    await turn(); assert.ok(aborts > 0); assert.equal(settled, false, 'abort invocation alone is not terminal');
    tx.onabort!(); const error = await observed;
    assert.ok(error instanceof NativeRecoveryRefusal);
    assert.equal(error.cause, 'wallet_changed'); assert.equal(error.outcome, 'ConfirmedNotWritten');
    assert.equal(error.notWritten, 'TerminalAbort'); assert.equal(writes, 0);
    assert.equal(f.codec.signal.aborted, true); assert.ok(checks >= 2);
  } finally { restore(); await catalog.close(); await f.keystore.lock(); }
});

test('catalog codec retains its captured expiry after the mutable wallet deadline is removed', async () => {
  const f = await walletFixture(); const realNow = Date.now; const now = realNow();
  try {
    f.wallet.sessionExpiresAtMs = now + 2000;
    const codec = await f.keystore.captureNativeRecoveryCatalogCodec(f.wallet);
    delete f.wallet.sessionExpiresAtMs;
    Date.now = () => now + 2001;
    assert.throws(() => codec.assertCurrent(), error => error instanceof NativeRecoveryRefusal && error.cause === 'wallet_changed');
    assert.equal(f.keystore.getUnlocked(), f.wallet, 'captured observation expiry does not fabricate a new wallet session');
  } finally { Date.now = realNow; await f.keystore.lock(); }
});
