import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { transform } from 'esbuild';
import { sha256 } from '@noble/hashes/sha256';
import { ProtocolDatabase, ProtocolStoreError } from '../protocol-indexeddb';
import { createProtocolBridgeHost, createProtocolFollowerSibling, claimHost, liveSnapshot, acquireCreate, loadUnderGrant,
  collectLeaderSettlementBackupComponents, leaderSettlementBackupComponents, leaderSettlementBackupSnapshot, registerLeaderRecovery, completeLeaderRecovery, captureNativeRecoveryCatalog, completeLeaderCreated, completeLeaderInitialAdmission, consumeCreatedLeaderBinding, compareReplace, readbackUnderGrant, checkLive, revoke, quiesceAndRelease } from '../protocol-bridge-host';

const bytes = (n = 1): Uint8Array => new Uint8Array(32).fill(n);
function make(generation = 1n) {
  let time = 100; let current = true;
  const abort = new AbortController();
  const host = createProtocolBridgeHost(bytes(), bytes(), generation, { signal: abort.signal, validUntil: 1000,
    now: () => time, assertCurrent() { if (!current) throw new Error('PRIVATE_CANARY'); } });
  return { host, abort, time(n: number) { time = n; }, stale() { current = false; } };
}
function canary(error: unknown): boolean {
  assert.ok(error instanceof ProtocolStoreError); assert.ok(!error.message.includes('PRIVATE_CANARY')); return true;
}

/** Unit-only inert backing. Real IDB and Web Locks are exercised by the browser fixture. */
async function inert(work: (saved: { fence?: Uint8Array; record?: Uint8Array; held: boolean }) => Promise<void>) {
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prototype = ProtocolDatabase.prototype;
  const original = { open: prototype.open, create: prototype.create, load: prototype.load, replace: prototype.replace,
    release: prototype.release, drain: prototype.drain, close: prototype.close, revoke: prototype.revoke };
  const saved: { fence?: Uint8Array; record?: Uint8Array; held: boolean } = { held: false };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: {
    async request(_name: string, _options: unknown, callback: (lock: object) => Promise<void>) {
      saved.held = true;
      try { await callback({}); } finally { saved.held = false; }
    },
  } } });
  prototype.open = async () => {};
  prototype.create = async (_op, fence) => { saved.fence = new Uint8Array(fence); };
  prototype.load = async () => saved.record === undefined ? null : new Uint8Array(saved.record);
  prototype.replace = async (_op, _fence, _expected, next) => { saved.record = new Uint8Array(next); return sha256(next); };
  prototype.release = async () => {};
  prototype.drain = async () => {};
  prototype.close = () => {};
  prototype.revoke = () => {};
  try { await work(saved); }
  finally {
    Object.assign(prototype, original);
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator); else Reflect.deleteProperty(globalThis, 'navigator');
  }
}

test('only the original host can attach once, and public binding copies cannot mutate it', async () => {
  const f = make((1n << 64n) - 1n);
  assert.throws(() => claimHost({ ...f.host }), canary);
  const binding = claimHost(f.host); binding.epoch.fill(0); binding.namespace.fill(9); binding.session.fill(9);
  const snapshot = liveSnapshot(f.host);
  assert.equal(snapshot.generation, (1n << 64n) - 1n);
  assert.ok(snapshot.epoch.some(Boolean)); assert.deepEqual(snapshot.namespace, bytes()); assert.deepEqual(snapshot.session, bytes());
  assert.throws(() => claimHost(f.host), canary);
  assert.throws(() => liveSnapshot(f.host), canary);
  await quiesceAndRelease(f.host, 0n);
});

test('host constructor, clock and session errors reveal no arbitrary callback value', async () => {
  for (const generation of [-1n, 1n << 64n, 1 as unknown as bigint]) {
    assert.throws(() => make(generation), canary);
  }
  assert.throws(() => createProtocolBridgeHost(bytes(), bytes(), 1n, { signal: new AbortController().signal,
    validUntil: 1000, now() { throw new Error('PRIVATE_CANARY'); }, assertCurrent() {} }), canary);
  for (const change of ['clock', 'session'] as const) {
    const f = make(); claimHost(f.host);
    if (change === 'clock') f.time(99); else f.stale();
    assert.throws(() => liveSnapshot(f.host), canary);
    await quiesceAndRelease(f.host, 0n);
  }
});

test('exact platform fence and BigInt operation survive the host boundary, with owned ciphertext copies', async () => {
  await inert(async saved => {
    const f = make(); const binding = claimHost(f.host); const first = (1n << 53n) + 1n;
    const grant = await acquireCreate(f.host, first, bytes());
    assert.equal(grant.tag, 'acquired'); assert.equal(grant.operation, first); assert.ok(grant.fence);
    assert.deepEqual(grant.fence, saved.fence); assert.deepEqual(grant.epoch, binding.epoch);
    const fence = new Uint8Array(grant.fence!); grant.fence!.fill(9);
    assert.equal(checkLive(f.host, bytes(), fence).tag, 'live');
    const input = new Uint8Array(64).fill(7);
    const writing = compareReplace(f.host, first + 1n, bytes(), fence, null, input);
    input.fill(8); const ack = await writing;
    assert.equal(ack.tag, 'committed'); assert.equal(ack.operation, first + 1n);
    assert.deepEqual(saved.record, new Uint8Array(64).fill(7));
    const loaded = await loadUnderGrant(f.host, first + 2n, bytes(), fence);
    assert.equal(loaded.tag, 'loaded');
    const readback = await readbackUnderGrant(f.host, first + 3n, bytes(), fence);
    assert.equal(readback.tag, 'readback');
    const released = await quiesceAndRelease(f.host, first + 3n);
    assert.equal(released.tag, 'released'); assert.equal(saved.held, false);
  });
});

test('foreign namespace, lossy and stale operation IDs cannot reach storage', async () => {
  await inert(async saved => {
    for (const id of [0n, -1n, 1n << 64n, 1 as unknown as bigint]) {
      const f = make(); claimHost(f.host);
      const result = await acquireCreate(f.host, id, bytes());
      assert.equal(result.tag, 'error'); assert.equal(saved.fence, undefined);
      await quiesceAndRelease(f.host, 0n);
    }
    const f = make(); claimHost(f.host);
    const foreign = await acquireCreate(f.host, 1n, bytes(3));
    assert.equal(foreign.tag, 'error'); assert.equal(saved.fence, undefined);
    await quiesceAndRelease(f.host, 1n);
  });
});

test('late host work remains owned after revocation until its terminal promise drains', async () => {
  await inert(async saved => {
    let release!: () => void;
    let entered!: () => void;
    const began = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    ProtocolDatabase.prototype.replace = async (_op, _fence, _expected, next) => { entered(); await gate; saved.record = new Uint8Array(next); return sha256(next); };
    const f = make(); claimHost(f.host); const grant = await acquireCreate(f.host, 1n, bytes());
    const pending = compareReplace(f.host, 2n, bytes(), grant.fence!, null, new Uint8Array(64));
    await began; revoke(f.host);
    const outcome = await pending; assert.equal(outcome.tag, 'error');
    let done = false; const cleanup = quiesceAndRelease(f.host, 2n).then(value => { done = true; return value; });
    await Promise.resolve(); assert.equal(done, false); assert.equal(saved.held, true);
    release(); const released = await cleanup;
    assert.equal(released.tag, 'released'); assert.equal(saved.held, false);
  });
});

test('terminal cleanup retires an abandoned host after outward quiescence timed out', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await inert(async saved => {
    let release!: () => void; let entered!: () => void;
    const began = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    ProtocolDatabase.prototype.replace = async (op, _fence, _expected, next) => {
      op.submitted = true; entered(); await gate; saved.record = new Uint8Array(next); return sha256(next);
    };
    // Observe this private registry's real add/delete behavior without exposing a product debug API.
    const originalAdd = Set.prototype.add;
    let registry: Set<unknown> | undefined; let entry: unknown;
    Set.prototype.add = function(value: unknown) {
      if (value && typeof value === 'object' && 'supervisor' in value && 'lastOperation' in value) {
        registry = this; entry = value;
      }
      return originalAdd.call(this, value);
    };
    const f = make();
    try { claimHost(f.host); } finally { Set.prototype.add = originalAdd; }
    assert.ok(registry?.has(entry));
    const grant = await acquireCreate(f.host, 1n, bytes());
    const pending = compareReplace(f.host, 2n, bytes(), grant.fence!, null, new Uint8Array(64));
    await began;
    const cleanup = quiesceAndRelease(f.host, 2n);
    t.mock.timers.tick(10_001);
    const timed = await cleanup; assert.equal(timed.tag, 'error');
    assert.equal((await pending).tag, 'error');
    assert.ok(registry?.has(entry)); assert.equal(saved.held, true);
    release();
    for (let turn = 0; turn < 40 && registry?.has(entry); turn++) await Promise.resolve();
    assert.equal(saved.held, false); assert.equal(registry?.has(entry), false);
    assert.throws(() => liveSnapshot(f.host), canary);
  });
});

test('idle admission abort retires the claimed host without another host call', async () => {
  await inert(async saved => {
    const originalAdd = Set.prototype.add;
    let registry: Set<unknown> | undefined; let entry: unknown;
    Set.prototype.add = function(value: unknown) {
      if (value && typeof value === 'object' && 'supervisor' in value && 'lastOperation' in value) {
        registry = this; entry = value;
      }
      return originalAdd.call(this, value);
    };
    const f = make();
    try { claimHost(f.host); } finally { Set.prototype.add = originalAdd; }
    const grant = await acquireCreate(f.host, 1n, bytes());
    assert.equal(grant.tag, 'acquired'); assert.ok(registry?.has(entry));
    f.abort.abort();
    for (let turn = 0; turn < 40 && registry?.has(entry); turn++) await Promise.resolve();
    assert.equal(saved.held, false); assert.equal(registry?.has(entry), false);
  });
});

test('leader sibling requires the actual claimed outbox grant and derives the V3 namespace', async () => {
  const { createProtocolLeaderSibling, leaderSnapshot } = await import('../protocol-bridge-host');
  assert.throws(() => createProtocolLeaderSibling({type:'protocol-bridge-host'},bytes(2),bytes(3),bytes(4),{
    signal:new AbortController().signal,validUntil:900,now:()=>100,assertCurrent(){} }),canary);
  await inert(async () => {
    const parent=make();claimHost(parent.host);await acquireCreate(parent.host,1n,bytes());
    const child=createProtocolLeaderSibling(parent.host,bytes(2),bytes(3),bytes(4),{signal:parent.abort.signal,validUntil:900,now:()=>100,assertCurrent(){}});
    const binding=claimHost(child);const expected=sha256(new Uint8Array([...new TextEncoder().encode('Smirk/protocol-vault/async-namespace/v3\0'),...bytes(2)]));
    assert.deepEqual(binding.namespace,expected);
    const sample=leaderSnapshot(child);assert.deepEqual(sample.ownerScope,bytes());assert.deepEqual(sample.ownerApproval,bytes(3));assert.deepEqual(sample.planCommitment,bytes(4));assert.equal(sample.now,100n);
    sample.ownerScope.fill(0);sample.planCommitment.fill(0);assert.deepEqual(leaderSnapshot(child).planCommitment,bytes(4));
    revoke(parent.host);assert.throws(()=>leaderSnapshot(child),canary);
    await quiesceAndRelease(child,0n);await quiesceAndRelease(parent.host,1n);
  });
});
test('a sibling observation cannot expose a mixed snapshot after its callback revokes the original grant', async () => {
  const { createProtocolLeaderSibling, leaderSnapshot } = await import('../protocol-bridge-host');
  await inert(async () => {
    const parent=make();claimHost(parent.host);await acquireCreate(parent.host,1n,bytes());let changed=false;
    const child=createProtocolLeaderSibling(parent.host,bytes(2),bytes(3),bytes(4),{signal:parent.abort.signal,validUntil:900,now:()=>100,
      assertCurrent(){if(changed)revoke(parent.host);}});
    claimHost(child);changed=true;assert.throws(()=>leaderSnapshot(child),canary);
    await quiesceAndRelease(child,0n);await quiesceAndRelease(parent.host,1n);
  });
});

test('raw Created labels and genuine nontrade hosts cannot mint a reservation binding',async()=>{
 const f=make();claimHost(f.host);
 assert.throws(()=>completeLeaderCreated({...f.host},{graphDigest32:'11'.repeat(32)}));
 assert.throws(()=>completeLeaderCreated(f.host,{schema:1,tag:'leader-prepared'}));
 assert.throws(()=>completeLeaderInitialAdmission(f.host,{operationId:'11'.repeat(32),planDigest:'22'.repeat(32)}));
 assert.throws(()=>completeLeaderInitialAdmission({...f.host},{operationId:'11'.repeat(32),planDigest:'22'.repeat(32)}));
 assert.throws(()=>consumeCreatedLeaderBinding({type:'committed-created-leader'},{} as never));
 await quiesceAndRelease(f.host,0n);
});


test('copied recovery hosts and nontrade owners cannot register or acknowledge catalog facts',async()=>{
 const f=make();claimHost(f.host);
 try{
  for(const host of [{...f.host},f.host]){
   await assert.rejects(registerLeaderRecovery(host,'{}'),canary);
   await assert.rejects(completeLeaderRecovery(host,'{}'),canary);
  }
  await assert.rejects(captureNativeRecoveryCatalog({fingerprint:'11'.repeat(32)} as never));
 }finally{await quiesceAndRelease(f.host,0n);}
});

test('follower child requires the original terminal readback and cannot be created twice', async () => {
  for (const readback of [false,true]) await inert(async () => {
    const f=make();claimHost(f.host);
    const grant=await acquireCreate(f.host,1n,bytes());assert.ok(grant.fence);
    await compareReplace(f.host,2n,bytes(),grant.fence!,null,new Uint8Array(64).fill(7));
    if(!readback){
      assert.throws(()=>createProtocolFollowerSibling(f.host,bytes(8),bytes(9),900n),canary);
      await quiesceAndRelease(f.host,2n);return;
    }
    await readbackUnderGrant(f.host,3n,bytes(),grant.fence!);
    const child=createProtocolFollowerSibling(f.host,bytes(8),bytes(9),900n);
    const actual=claimHost(child);
    assert.deepEqual(actual.session,bytes(8));assert.equal(actual.deadline,900n);
    assert.notDeepEqual(actual.namespace,bytes());assert.equal(actual.generation,1n);
    assert.throws(()=>createProtocolFollowerSibling({...f.host},bytes(8),bytes(9),900n),canary);
    assert.throws(()=>createProtocolFollowerSibling(f.host,bytes(8),bytes(9),900n),canary);
    assert.throws(()=>liveSnapshot(child),canary,'revocation of the original parent invalidates the child');
    await quiesceAndRelease(child,0n);await quiesceAndRelease(f.host,3n);
  });
});
test('follower child keeps the original parent clock and cannot widen its deadline', async () => {
  for(const wide of [false,true])await inert(async()=>{
    const f=make();claimHost(f.host);
    const grant=await acquireCreate(f.host,1n,bytes());assert.ok(grant.fence);
    await compareReplace(f.host,2n,bytes(),grant.fence!,null,new Uint8Array(64).fill(7));
    await readbackUnderGrant(f.host,3n,bytes(),grant.fence!);
    if(wide){assert.throws(()=>createProtocolFollowerSibling(f.host,bytes(8),bytes(9),1001n),canary);}
    else{
      const child=createProtocolFollowerSibling(f.host,bytes(8),bytes(9),900n);claimHost(child);
      f.time(901);assert.throws(()=>liveSnapshot(child),canary);
      f.time(100);assert.throws(()=>liveSnapshot(child),canary);
      await quiesceAndRelease(child,0n);
    }
    await quiesceAndRelease(f.host,3n);
  });
});


test('backup component labels or an ordinary protocol owner cannot select an original settlement host', async () => {
  const original = make(); claimHost(original.host);
  for (const candidate of [{ type: 'native-leader-settlement-host' }, original.host, { ...original.host }, null])
    await assert.rejects(collectLeaderSettlementBackupComponents(candidate as never));
  assert.throws(() => leaderSettlementBackupComponents({ type: 'native-settlement-backup-components' }));
  assert.throws(() => leaderSettlementBackupSnapshot({ type: 'native-settlement-backup-components' }));
  await quiesceAndRelease(original.host, 0n);
});


/** Compile the exact private cleanup body only, never a host constructor or capability. */
async function privateSettlementClose() {
  const source = await readFile(new URL('../protocol-bridge-host.ts', import.meta.url), 'utf8');
  const first = source.indexOf('function closeSettlementState('), end = source.indexOf('\nexport function closeLeaderSettlement(', first);
  if (first < 0 || end <= first) throw Error('Private settlement retirement body unavailable');
  const result = await transform(source.slice(first, end) + '\nexport { closeSettlementState };', { loader: 'ts', format: 'esm', target: 'node22' });
  const directory = await mkdtemp(join(tmpdir(), 'smirk-settlement-retirement-unit-')), path = join(directory, 'cleanup.mjs');
  try {
    await writeFile(path, result.code, { flag: 'wx', mode: 0o600 });
    const api = await import(pathToFileURL(path).href);
    return { close: api.closeSettlementState as (state: object) => Promise<void>, cleanup: () => rm(directory, { recursive: true }) };
  } catch (error) { await rm(directory, { recursive: true }); throw error; }
}
function terminalGate() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));

test('private settlement close publishes before revoke reentry and joins runtime and store before success', async () => {
  const helper = await privateSettlementClose(), runtime = terminalGate(), store = terminalGate();
  let reentered: Promise<void> | undefined, runtimeCalls = 0, storeCalls = 0;
  const state = { closed: false, runtime: { revoke() { reentered = helper.close(state); }, close() { runtimeCalls++; return runtime.promise; } }, store: { close() { storeCalls++; return store.promise; } } };
  try {
    const closing = helper.close(state); assert.equal(closing, reentered); assert.equal(helper.close(state), closing); assert.equal(state.closed, true);
    let done = false; const outcome = closing.then(() => { done = true; }); await nextTurn();
    assert.equal(runtimeCalls, 1); assert.equal(storeCalls, 1); assert.equal(done, false);
    runtime.resolve(); await nextTurn(); assert.equal(done, false); store.resolve(); await outcome; assert.equal(done, true);
  } finally { runtime.resolve(); store.resolve(); await helper.cleanup(); }
});

test('private host retirement independently attempts sync failures and holds its failure until the other terminal', async () => {
  for (const failing of ['runtime', 'store']) {
    const helper = await privateSettlementClose(), gate = terminalGate();
    const revokeCause = new Error('PRIVATE_CANARY revoke'), closeCause = new Error('PRIVATE_CANARY close');
    let runtimeCalls = 0, storeCalls = 0;
    const state = { closed: false, runtime: { revoke() { throw revokeCause; }, close() { runtimeCalls++; if (failing === 'runtime') throw closeCause; return gate.promise; } },
      store: { close() { storeCalls++; if (failing === 'store') throw closeCause; return gate.promise; } } };
    try {
      const closing = helper.close(state); assert.equal(helper.close(state), closing); let done = false;
      const outcome = assert.rejects(closing, error => { assert.ok(error instanceof AggregateError); assert.ok(!error.message.includes('PRIVATE_CANARY'));
        assert.ok(error.errors.includes(revokeCause)); assert.ok(error.errors.includes(closeCause)); return true; }).then(() => { done = true; });
      await nextTurn(); assert.equal(runtimeCalls, 1); assert.equal(storeCalls, 1); assert.equal(done, false);
      gate.resolve(); await outcome; assert.equal(done, true);
    } finally { gate.resolve(); await helper.cleanup(); }
  }
});
