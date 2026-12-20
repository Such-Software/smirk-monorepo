import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { transform } from 'esbuild';
import ts from 'typescript';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import type { NativeSettlementBackupMetadata } from '../settlement-backup';
import type { NativeSettlementAcknowledgement } from '../protocol-bridge-host';
import type { SettlementDescriptor } from '../settlement-record';
import { sha256 } from '@noble/hashes/sha256';
import { ProtocolDatabase, ProtocolStoreError } from '../protocol-indexeddb';
import { api } from '../../../api';
import { privacySpendKind } from '../../../payments/wow-spend-ledger-record';
import { nativePairFromAlgorithm, type NativePrivacyAsset } from '../chain-pair';
import { createProtocolBridgeHost, createProtocolFollowerSibling, claimHost, liveSnapshot, acquireCreate, loadUnderGrant,
  captureLeaderReadyBackupExport, consumeLeaderReadyBackupArchive, discardLeaderReadyBackupExport, prepareLeaderReadyBackupFile, saveLeaderReadyBackupFile, reopenLeaderReadyBackupFile, verifyLeaderReadyBackupFile, closeLeaderReadyBackupFile, leaderReadyBackupFileView, collectLeaderSettlementBackupComponents, leaderSettlementBackupComponents, leaderSettlementBackupSnapshot, registerLeaderRecovery, completeLeaderRecovery, captureNativeRecoveryCatalog, completeLeaderCreated, completeLeaderInitialAdmission, consumeCreatedLeaderBinding, compareReplace, readbackUnderGrant, checkLive, revoke, quiesceAndRelease } from '../protocol-bridge-host';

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
test('a genuine parent plus copied follower terms cannot mint funding while native origin support is closed',async()=>{
 await inert(async()=>{
  const f=make();claimHost(f.host);const grant=await acquireCreate(f.host,1n,bytes());
  await compareReplace(f.host,2n,bytes(),grant.fence!,null,new Uint8Array(64).fill(7));await readbackUnderGrant(f.host,3n,bytes(),grant.fence!);
  let callbacks=0;const hostile=()=>{callbacks++;throw Error('PRIVATE_CANARY');};
  const source={sourceCommit40:'12'.repeat(20),nativeInputsDigest32:'23'.repeat(32),productWasmDigest32:'34'.repeat(32),productGlueDigest32:'45'.repeat(32),walletWasmDigest32:'56'.repeat(32),algorithmId:'BasicSwap/LTC-WOW/follower-recovery/v1'};
  const terms={surface:'browser',wallet:{fingerprint:'11'.repeat(32)},walletScope32:'22'.repeat(32),gate:{},source,
   native:{recoveryPreparation:hostile,recoveryLtcRequest:hostile,recoveryWatchRequest:hostile,issueRecovery:hostile},
   transport:{client:api,signal:new AbortController().signal,assertCurrent:hostile,trackTerminal:hostile},
   policyJson:'{}',negotiatedFeeRateCeiling:'1',maxFee:'1',feeMask:'1',assertOwner:hostile,action:hostile,claimRecoveryAction:hostile,captureBackupCodec:hostile};
  assert.throws(()=>createProtocolFollowerSibling(f.host,bytes(8),bytes(9),900n,terms as never,{type:'copied-origin'}),canary);
  assert.equal(callbacks,0);await quiesceAndRelease(f.host,3n);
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


/** Actual private data/retirement bodies only. This never creates a genuine host or backup capability. */
async function privateBackupDataAndRetirement() {
  const source = await readFile(new URL('../protocol-bridge-host.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('host.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const names = ['readyBackupSource', 'readyBackupNativeMetadata', 'assertReadyBackupMetadataBinding', 'backupJob', 'backupFileJob', 'closeBackupFile', 'attachBackupFileOwner'];
  const bodies = names.map(name => {
    const node = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert(node); return node.getText(ast);
  });
  const imports = `import {nativePairFromAlgorithm} from ${JSON.stringify(new URL('../chain-pair.ts', import.meta.url).href)};
import {backupFail,backupMetadata,NATIVE_SETTLEMENT_BACKUP_ALGORITHM} from ${JSON.stringify(new URL('../settlement-backup.ts', import.meta.url).href)};
import {settlementObject,settlementHash,validateSettlementPolicy} from ${JSON.stringify(new URL('../settlement-record.ts', import.meta.url).href)};
import {closeReadyBackupFileFlow} from ${JSON.stringify(new URL('../settlement-backup-file-flow.ts', import.meta.url).href)};
import {sha256} from ${JSON.stringify(import.meta.resolve('@noble/hashes/sha256'))};
import {bytesToHex,concatBytes,hexToBytes} from ${JSON.stringify(import.meta.resolve('@noble/hashes/utils'))};`;
  const output = await transform(imports + bodies.join('\n') + `\nexport {${names.join(',')}};`, {loader: 'ts', format: 'esm', target: 'node22'});
  const directory = await mkdtemp(join(tmpdir(), 'smirk-backup-data-unit-')), path = join(directory, 'actual-private-bodies.mjs');
  try {
    await writeFile(path, output.code, {flag: 'wx', mode: 0o600}); const api = await import(pathToFileURL(path).href);
    return {api, cleanup: () => rm(directory, {recursive: true})};
  } catch (error) {await rm(directory, {recursive: true}); throw error;}
}
const publicHash = (n: number) => n.toString(16).padStart(64, '0');
function publicBackupData() {
  const h = publicHash, prep = h(31), origin = h(32);
  const capsule = bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-leader/funding-origin/v1\0'), hexToBytes(prep), hexToBytes(origin))));
  const fields = {session32: h(1), graphDigest32: h(2), reservationOperation32: h(3), planDigest32: h(4), authorityHistory32: h(5),
    sourceV5Digest32: h(6), readyPreparedDigest32: h(7), unsignedLockTxid: h(8)};
  const descriptor = {...fields, policyJson: JSON.stringify({schema: 1, wowDestination: 'W'.repeat(97), wowMaxFee: '1000', wowFeePerWeight: '100', wowFeeMask: '10',
    wowRestoreOrigin: '10', fundingValidUntil: '2000000000', wowMinConfirmations: 10, ltcLockMinConfirmations: 6, ltcReleaseMarginSeconds: 3600, refundSpendMinConfirmations: 6})} as SettlementDescriptor;
  const acknowledgement = {...fields, preparationDigest32: prep, originWatchReceiptDigest32: origin, capsuleDigest32: capsule,
    checkpointDigest32: h(11), checkpointRevision: '4'} as NativeSettlementAcknowledgement;
  const metadata: NativeSettlementBackupMetadata = {schema: 1, tag: 'leader-settlement', session32: fields.session32, graphDigest32: fields.graphDigest32,
    preparationDigest32: prep, capsuleDigest32: capsule, checkpointDigest32: h(11), checkpointRevision: '4', unsignedLockTxid: fields.unsignedLockTxid,
    fundingReady: false, fundingObserved: false, watchAcknowledged: true, messageExpiresAt: {msg4: '2000000000', msg5: '2000000000'},
    fundingValidUntil: '2000000000', wowWatchAddress: 'W'.repeat(97), wowRestoreOrigin: '10',
    effects: ['msg4', 'msg5', 'refund', 'refund-spend'].map((kind, n) => ({kind, digest32: h(20 + n), attempts: 0, state: 'prepared'}))};
  return {descriptor, acknowledgement, metadata};
}
test('backup API labels, wrong host and hostile codec getters cannot create any original data reference', async () => {
  const f = make(); claimHost(f.host);
  const host = {type: 'native-leader-settlement-host'} as const, exportRef = {type: 'leader-ready-backup-export'} as const, file = {type: 'leader-ready-backup-file'} as const;
  let touched = false;
  const codec = Object.defineProperties({}, Object.fromEntries(['seal', 'open', 'signal', 'assertCurrent', 'fingerprint'].map(key => [key, {get() {touched = true; throw Error('PRIVATE_CANARY');}}]))) as never;
  try {
    for (const candidate of [host, f.host as never, {...host}]) {
      assert.throws(() => captureLeaderReadyBackupExport(candidate, codec, {} as never, 'PRIVATE_CANARY'));
      assert.throws(() => prepareLeaderReadyBackupFile(candidate, exportRef));
      assert.throws(() => verifyLeaderReadyBackupFile(candidate, file, codec, {} as never, 'PRIVATE_CANARY'));
    }
    assert.throws(() => consumeLeaderReadyBackupArchive(exportRef)); discardLeaderReadyBackupExport(exportRef);
    assert.throws(() => saveLeaderReadyBackupFile(file)); assert.throws(() => reopenLeaderReadyBackupFile(file)); assert.throws(() => leaderReadyBackupFileView(file));
    await assert.rejects(closeLeaderReadyBackupFile(file)); assert.equal(touched, false);
  } finally {await quiesceAndRelease(f.host, 0n);}
});
test('actual pure metadata binding requires retained acknowledgement, origin capsule, graph, tx, policy and exact checkpoint', async () => {
  const helper = await privateBackupDataAndRetirement(), f = publicBackupData();
  const check = (metadata: NativeSettlementBackupMetadata, acknowledgement = f.acknowledgement) => helper.api.assertReadyBackupMetadataBinding(metadata, f.descriptor, publicHash(11), 4, acknowledgement);
  try {
    const parsed = helper.api.readyBackupNativeMetadata(JSON.stringify(f.metadata)); check(parsed);
    for (const key of ['session32', 'graphDigest32', 'unsignedLockTxid', 'preparationDigest32', 'capsuleDigest32', 'checkpointDigest32'] as const)
      assert.throws(() => check({...f.metadata, [key]: publicHash(99)}));
    for (const key of ['fundingValidUntil', 'wowRestoreOrigin', 'checkpointRevision'] as const) assert.throws(() => check({...f.metadata, [key]: '9'}));
    for (const key of ['session32', 'graphDigest32', 'reservationOperation32', 'planDigest32', 'authorityHistory32', 'sourceV5Digest32', 'readyPreparedDigest32', 'unsignedLockTxid', 'preparationDigest32', 'originWatchReceiptDigest32', 'capsuleDigest32', 'checkpointDigest32'] as const)
      assert.throws(() => check(f.metadata, {...f.acknowledgement, [key]: publicHash(99)}));
    assert.throws(() => check(f.metadata, {...f.acknowledgement, checkpointRevision: '5'}));
    for (const metadata of [{...f.metadata, watchAcknowledged: false}, {...f.metadata, fundingObserved: true},
      {...f.metadata, effects: f.metadata.effects.map((row, i) => i ? row : {...row, attempts: 1})},
      {...f.metadata, effects: f.metadata.effects.map((row, i) => i ? row : {...row, state: 'intent'})}])
      assert.throws(() => helper.api.readyBackupNativeMetadata(JSON.stringify(metadata)));
    assert.throws(() => helper.api.readyBackupNativeMetadata('PRIVATE_CANARY'));
  } finally {await helper.cleanup();}
});
test('source data uses closed own fields and never invokes a copied source accessor', async () => {
  const helper = await privateBackupDataAndRetirement();
  const source = {sourceCommit40: '01'.repeat(20), nativeInputsDigest32: publicHash(1), productWasmDigest32: publicHash(2),
    productGlueDigest32: publicHash(3), walletWasmDigest32: publicHash(4), algorithmId: 'BasicSwap/LTC-WOW/leader-settlement/v1'};
  try {
    assert.deepEqual(helper.api.readyBackupSource(source), source);
    let touched = false; assert.throws(() => helper.api.readyBackupSource({...source, get walletWasmDigest32() {touched = true; throw Error('PRIVATE_CANARY');}})); assert.equal(touched, false);
    for (const changed of [{...source, extra: true}, {...source, algorithmId: 'other'}, {...source, sourceCommit40: 'short'}, {...source, walletWasmDigest32: 'bad'}])
      assert.throws(() => helper.api.readyBackupSource(changed));
  } finally {await helper.cleanup();}
});
test('file jobs are published before synchronous work/reentry and retain falsy primary after terminal', async () => {
  const helper = await privateBackupDataAndRetirement();
  const file = {stamp: {state: {}}, jobs: new Set<Promise<unknown>>(), failures: [] as unknown[], closed: false, phase: 'ready-to-save'};
  try {
    let sawPending = false;
    const task = helper.api.backupFileJob(file, async () => {sawPending = file.jobs.size > 0; throw undefined;});
    let caught = false; try {await task;} catch (error) {caught = true; assert.equal(error, undefined);}
    assert(caught); assert.equal(sawPending, true); assert.deepEqual(file.failures, [undefined]); assert.equal(file.phase, 'failed'); assert.equal(file.jobs.size, 0);
  } finally {await helper.cleanup();}
});
test('a failed file gesture retires the old flow without turning cancellation into cleanup failure',async()=>{
  const helper=await privateBackupDataAndRetirement();
  try {
    for(const phase of ['ready-to-save','needs-reopen']){
      const file={stamp:{state:{}},jobs:new Set(),failures:[],controller:new AbortController(),setup:Promise.resolve(),closed:false,phase};
      await assert.rejects(helper.api.backupFileJob(file,async()=>{throw Error('selection');},true),/selection/);
      assert.equal(file.phase,'failed');assert.equal(file.jobs.size,0);assert.deepEqual(file.failures,[]);
      await helper.api.closeBackupFile(file);assert.equal(file.phase,'closed');
    }
  }finally{await helper.cleanup();}
});
test('file close joins setup and actual jobs, is reentrant, and preserves operation plus independent cleanup failure', async () => {
  const helper = await privateBackupDataAndRetirement(), setup = terminalGate(), pending = terminalGate(), resources = new Set();
  let reentered: Promise<void> | undefined;
  const file = {stamp: {state: {backupResources: resources}}, controller: {abort() {reentered = helper.api.closeBackupFile(file); throw false;}},
    phase: 'pending-verification', closed: false, setup: setup.promise, jobs: new Set([pending.promise]), failures: [undefined], proof: {}, bundle: {ciphertext: 'public inert fixture'}};
  resources.add(file);
  try {
    const closing = helper.api.closeBackupFile(file) as Promise<void>; assert.equal(closing, reentered); assert.equal(file.closed, true); assert.equal(file.phase, 'closed');
    let done = false; const outcome = assert.rejects(closing, error => error instanceof AggregateError && error.errors[0] === undefined && error.errors[1] === false).then(() => {done = true;});
    await nextTurn(); assert.equal(done, false); setup.resolve(); await nextTurn(); assert.equal(done, false);
    pending.resolve(); await outcome; assert.equal(resources.has(file), false); assert.equal(Object.hasOwn(file, 'proof'), false); assert.equal(Object.hasOwn(file, 'bundle'), false);
  } finally {setup.resolve(); pending.resolve(); await helper.cleanup();}
});
test('host close independently joins enumerable resource failures, pending backup work and store/runtime terminals', async () => {
  const helper = await privateSettlementClose(), job = terminalGate(), store = terminalGate(), resource = terminalGate();
  const calls: string[] = [], state = {closed: false, runtime: {revoke() {calls.push('revoke');}, close() {calls.push('runtime');}}, store: {close() {calls.push('store'); return store.promise;}},
    backupJobs: new Set([job.promise]), backupResources: new Set([{close() {calls.push('resource'); return resource.promise;}}, {close() {calls.push('failed-resource'); throw undefined;}}])};
  try {
    const closing = helper.close(state); let done = false;
    const outcome = assert.rejects(closing, error => error instanceof AggregateError && error.errors.includes(undefined)).then(() => {done = true;});
    assert(calls.includes('runtime')); assert(calls.includes('store')); assert(calls.includes('resource')); assert(calls.includes('failed-resource'));
    resource.resolve(); store.resolve(); await nextTurn(); assert.equal(done, false); job.resolve(); await outcome;
  } finally {resource.resolve(); store.resolve(); job.resolve(); await helper.cleanup();}
});

test('captured original abort closes only its file, joins late setup and IO, and revokes its verified data', async () => {
  const helper = await privateBackupDataAndRetirement();
  try {
    for (const phase of ['setup', 'io']) {
      const owner = new AbortController(), setup = terminalGate(), io = terminalGate(), resources = new Set();
      let revoked = false;
      const file = {stamp: {state: {backupResources: resources}}, controller: new AbortController(), phase: 'pending-verification', closed: false,
        setup: setup.promise, jobs: new Set([io.promise]), failures: [], proof: {}, bundle: {}, verifiedResource: {async close() {revoked = true;}}};
      resources.add(file);
      const signal = helper.api.attachBackupFileOwner(file, owner.signal);
      if (phase === 'io') setup.resolve();
      owner.abort(); assert.equal(signal.aborted, true); assert.equal(file.closed, true); assert.equal(file.phase, 'closed');
      let done = false; const closing = helper.api.closeBackupFile(file).then(() => {done = true;});
      await nextTurn(); assert.equal(done, false); assert.equal(revoked, false);
      setup.resolve(); await nextTurn(); assert.equal(done, false); io.resolve(); await closing;
      assert.equal(revoked, true); assert.equal(resources.has(file), false); assert.equal(Object.hasOwn(file, 'verifiedResource'), false);
      assert.equal(Object.hasOwn(file, 'proof'), false); assert.equal(Object.hasOwn(file, 'bundle'), false);
    }
    assert.throws(() => helper.api.attachBackupFileOwner({}, undefined));
    const expired = new AbortController(); expired.abort(); assert.throws(() => helper.api.attachBackupFileOwner({}, expired.signal));
  } finally {await helper.cleanup();}
});
test('file close retains a falsy verified-resource cleanup failure after all owned work terminates', async () => {
  const helper = await privateBackupDataAndRetirement();
  const file = {stamp: {state: {backupResources: new Set()}}, controller: new AbortController(), phase: 'verified', closed: false,
    setup: Promise.resolve(), jobs: new Set(), failures: [undefined], verifiedResource: {async close() {throw false;}}};
  try {await assert.rejects(helper.api.closeBackupFile(file), error => error instanceof AggregateError && error.errors.includes(undefined) && error.errors.includes(false));}
  finally {await helper.cleanup();}
});

/** Actual private transition bodies with inert owners/store rows; never a genuine host or release admission. */
async function privateFundingContinuityModel() {
  const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');const ast=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const names=['claimFundingWatch','fundingWatchCall','completeFundingWatchCall','beginFundingWatchCas','finishFundingWatchCas','settlementComponentFacts','assertInitialFundingRelease','projectInitialFundingReleaseRefusal','compareReplaceLeaderSettlement','settlementSafeRevision','settlementSnapshot','checkedSettlementAcknowledgement','completeLeaderSettlement','fundingContinuity','finishLeaderFundingWatch','readyBackupNativeMetadata','assertReadyBackupMetadataBinding','backupJob','consumeNativeFundingBinding'];
  const bodies=names.map(name=>{const node=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(node);return node.getText(ast).replace(/^export /,'');});
  const declarations=ast.statements.filter(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>ts.isIdentifier(item.name)&&['initialFundingReleases','initialFundingReleaseDenials','initialFundingReleaseRefusals'].includes(item.name.text))).map(node=>node.getText(ast));
  const compiled=await transform(['const ordinaryLeaderWitnesses=new WeakMap(),syntheticLeaderHosts=new WeakMap(),firstNativeLeaderHosts=new WeakMap();async function checkFirstSettlementState(){}',...declarations,...bodies].join('\n'),{loader:'ts',format:'esm',target:'node22'});
  const {canonicalJson}=await import('../../../state/session-state');const {serializeBackupEnvelope}=await import('../settlement-backup');
  const refusal=()=>new ProtocolStoreError('ConfirmedNotWritten',0n,'arguments','NotSubmitted');
  const {settlementObject,settlementHash,settlementDigest,validateSettlementPolicy,MAX_SETTLEMENT_CAPSULE}=await import('../settlement-record');
  const {copyBytes}=await import('../protocol-indexeddb'),{backupMetadata}=await import('../settlement-backup');
  let leaseConsumptions=0,leaseInvalid=false;const model:{state?:unknown}={},host={},references=new WeakMap(),bindings=new WeakMap();
  const api=new Function('canonicalJson','serializeBackupEnvelope','bytesToHex','hexToBytes','sha256','refused','fundingContinuityOwner','readyBackupFilePlatform','settlementOwner','settlementObject','settlementHash','settlementDigest','validateSettlementPolicy','copyBytes','MAX_SETTLEMENT_CAPSULE','fundingContinuities','fundingBindings','backupMetadata','backupFail','concatBytes','consumeLtcFundingLeaseContinuity','assertLtcSpendLease','assertLtcFundingLeaseContinuity',compiled.code+`;return {${names.join(',')}};`)(canonicalJson,serializeBackupEnvelope,bytesToHex,hexToBytes,sha256,refusal,(saved:{failed:boolean;state:{fundingContinuity:unknown}})=>{if(saved.failed||saved.state.fundingContinuity!==saved)throw refusal();},()=> 'browser',()=>model.state,settlementObject,settlementHash,settlementDigest,validateSettlementPolicy,copyBytes,MAX_SETTLEMENT_CAPSULE,references,bindings,backupMetadata,()=>{throw refusal();},concatBytes,()=>{leaseConsumptions++;},()=>{if(leaseInvalid)throw refusal();},()=>{});
  const h=publicHash,envelope=(kind:string,id:string,revision:number,byte:number)=>({schema:1,kind,namespace:h(90),genesis:h(91),id,revision,ciphertext:new Uint8Array(80).fill(byte)});
  let rows={anchor:envelope('anchor','anchor',1,1),index:envelope('index','index',5,2),cases:[envelope('case',h(92),7,3)]};
  const state:{id:string;store:{snapshotCiphertextsForBackup:()=>Promise<typeof rows>};fundingContinuity?:unknown;watchCurrent?:()=>void;capabilitiesCurrent?:()=>void;ltcPreflightCurrent?:()=>void;watchReceiptDigest32?:string;ltcPreflightDigest32?:string}={id:h(92),store:{snapshotCiphertextsForBackup:async()=>structuredClone(rows)}};
  const capability={},consent={action:'register-wow-watch'},grant={};
  const saved={state,capability,consent,phase:'watching',failed:false,watchCalls:0,ltcCalls:0,casCalls:0,readbacks:0,completions:0,
    facts:{schema:1,file:{flow:{}},stamp:{revision:7,checkpoint:h(20),sourceDigest:h(21),source:{algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'}},components:{settlement:api.settlementComponentFacts(rows)}}};state.fundingContinuity=saved;model.state=state;const reference={};references.set(reference,saved);
  return{api,state,saved,capability,consent,grant,host,reference,rows,get leaseConsumptions(){return leaseConsumptions;},invalidateLease(){leaseInvalid=true;},prepareConsumption(){const binding={},lease={},proof={},acknowledgement={checkpointDigest32:h(97),checkpointRevision:'8'},watchCurrent=()=>{},capabilitiesCurrent=()=>{},ltcPreflightCurrent=()=>{};Object.assign(saved,{phase:'ready',lease,leaseProof:proof,binding,acknowledgement,watchCurrent,capabilitiesCurrent,ltcPreflightCurrent});Object.assign(state,{fundingBinding:binding,readback:h(97),revision:8,watchCurrent,capabilitiesCurrent,ltcPreflightCurrent});const original={leader:{trade:{assertFundingAction:()=>100}},createdPlan:{},createdAssociation:{}};Object.assign(state,{original});bindings.set(binding,{state,acknowledgement});return{binding,lease};},setupCase(){const data=publicBackupData();const metadata={...data.metadata,checkpointDigest32:h(20),checkpointRevision:'7'};const acknowledgement={...data.acknowledgement,schema:1,tag:'leader-settlement-prepared',v6PreparedDigest32:h(58),checkpointDigest32:h(20),checkpointRevision:'7',watchReceiptDigest32:h(59),ltcPreflightDigest32:h(60)};Object.assign(saved.facts.stamp,{metadata});Object.assign(saved.facts,{acknowledgement});const descriptorJson=JSON.stringify(data.descriptor);Object.assign(state,{descriptor:data.descriptor,descriptorJson,original:{leader:{trade:{assertFundingAction:()=>100}}},preparationDigest32:metadata.preparationDigest32,originWatchReceiptDigest32:acknowledgement.originWatchReceiptDigest32,revision:7,committed:h(20),readback:h(20)});let capsule=h(20),capsuleHex='00'.repeat(80);Object.assign(state.store,{readCase:async()=>({descriptor:descriptorJson,phase:'Ready',revision:rows.cases[0]!.revision,capsule:{digest32:capsule,ciphertextHex:capsuleHex}}),compareReplace:async(_id:string,expected:number,digest:string,bytes:Uint8Array)=>{assert.equal(expected,7);assert.equal(digest,h(20));rows={anchor:rows.anchor,index:envelope('index','index',6,4),cases:[envelope('case',h(92),8,5)]};capsule=bytesToHex(sha256(bytes));capsuleHex=bytesToHex(bytes);return{descriptor:descriptorJson,phase:'Ready',revision:8,capsule:{digest32:capsule}};}});return{metadata,acknowledgement,get capsule(){return capsule;}};},next(){rows={anchor:rows.anchor,index:envelope('index','index',6,4),cases:[envelope('case',h(92),8,5)]};},get current(){return rows;}};
}
test('funding continuity rejects copied foreign and historical data labels before reading attacker properties',async()=>{
  const api=await import('../protocol-bridge-host');let touched=false;const forged=Object.defineProperty({},'type',{get(){touched=true;throw Error('PRIVATE_CANARY');}});
  assert.throws(()=>api.beginLeaderFundingWatch(forged as never,forged as never,forged as never));
  assert.throws(()=>api.finishLeaderFundingWatch(forged as never,'PRIVATE_CANARY'));
  assert.throws(()=>api.bindLeaderFundingLease(forged as never,forged as never));
  assert.throws(()=>api.consumeNativeFundingBinding(forged as never,forged as never));api.abandonLeaderFundingContinuity(forged as never);assert.equal(touched,false);
});
test('funding continuity private transition requires one genuine-slot Watch and positive reads before its exact case/index successor',async()=>{
  const f=await privateFundingContinuityModel();f.api.claimFundingWatch(f.state,f.capability,f.consent,f.grant);
  f.api.fundingWatchCall(f.state,f.grant,'watch');Object.assign(f.state,{watchCurrent:()=>{},capabilitiesCurrent:()=>{},watchReceiptDigest32:publicHash(30)});f.api.completeFundingWatchCall(f.state,f.grant,'watch');
  f.api.fundingWatchCall(f.state,f.grant,'ltc');Object.assign(f.state,{ltcPreflightCurrent:()=>{},ltcPreflightDigest32:publicHash(31)});f.api.completeFundingWatchCall(f.state,f.grant,'ltc');
  assert.equal(await f.api.beginFundingWatchCas(f.state,7,8,publicHash(20)),f.saved);f.next();await f.api.finishFundingWatchCas(f.saved,8);assert.equal(f.saved.phase,'cas-committed');assert.equal(f.saved.failed,false);
  // Correctly observed data remains independently ineligible for release admission.
  assert.throws(()=>f.api.assertInitialFundingRelease(f.saved));
});
test('funding continuity missing repeated foreign callbacks and changed index or anchor poison the same path',async()=>{
  for(const fault of ['missing-positive-watch','repeat-grant','foreign-grant','second-watch','index','anchor']as const){
    const f=await privateFundingContinuityModel();f.api.claimFundingWatch(f.state,f.capability,f.consent,f.grant);
    if(fault==='repeat-grant'){assert.throws(()=>f.api.claimFundingWatch(f.state,f.capability,f.consent,f.grant));assert.equal(f.saved.failed,true);continue;}
    if(fault==='foreign-grant'){assert.throws(()=>f.api.fundingWatchCall(f.state,{},'watch'));assert.equal(f.saved.failed,true);continue;}
    f.api.fundingWatchCall(f.state,f.grant,'watch');
    if(fault==='missing-positive-watch'){assert.throws(()=>f.api.fundingWatchCall(f.state,f.grant,'ltc'));assert.equal(f.saved.failed,true);continue;}
    if(fault==='second-watch'){assert.throws(()=>f.api.fundingWatchCall(f.state,f.grant,'watch'));assert.equal(f.saved.failed,true);continue;}
    Object.assign(f.state,{watchCurrent:()=>{},capabilitiesCurrent:()=>{},watchReceiptDigest32:publicHash(30)});f.api.completeFundingWatchCall(f.state,f.grant,'watch');f.api.fundingWatchCall(f.state,f.grant,'ltc');Object.assign(f.state,{ltcPreflightCurrent:()=>{},ltcPreflightDigest32:publicHash(31)});f.api.completeFundingWatchCall(f.state,f.grant,'ltc');
    await f.api.beginFundingWatchCas(f.state,7,8,publicHash(20));f.next();
    if(fault==='index')f.current.index.revision++;else f.current.anchor.ciphertext.fill(99);
    await assert.rejects(f.api.finishFundingWatchCas(f.saved,8));assert.equal(f.saved.failed,true);
  }
});

test('funding continuity actual CAS readback and checked acknowledgement permit only the observed metadata successor',async()=>{
  const f=await privateFundingContinuityModel(),data=f.setupCase();f.api.claimFundingWatch(f.state,f.capability,f.consent,f.grant);f.api.fundingWatchCall(f.state,f.grant,'watch');Object.assign(f.state,{watchCurrent:()=>{},capabilitiesCurrent:()=>{},watchReceiptDigest32:publicHash(30)});f.api.completeFundingWatchCall(f.state,f.grant,'watch');f.api.fundingWatchCall(f.state,f.grant,'ltc');Object.assign(f.state,{ltcPreflightCurrent:()=>{},ltcPreflightDigest32:publicHash(31)});f.api.completeFundingWatchCall(f.state,f.grant,'ltc');
  await f.api.compareReplaceLeaderSettlement(f.host,'7',publicHash(20),'8',new Uint8Array(80).fill(8));assert.equal(f.saved.phase,'cas-committed');await f.api.settlementSnapshot(f.host,true);assert.equal(f.saved.phase,'readback');
  const ack={...data.acknowledgement,checkpointDigest32:data.capsule,checkpointRevision:'8',watchReceiptDigest32:publicHash(30),ltcPreflightDigest32:publicHash(31)};await f.api.completeLeaderSettlement(f.host,JSON.stringify(ack));assert.equal(f.saved.phase,'completed');
  const metadata={...data.metadata,checkpointDigest32:data.capsule,checkpointRevision:'8'};await f.api.finishLeaderFundingWatch(f.reference,JSON.stringify(metadata));assert.equal(f.saved.phase,'finished');
  await assert.rejects(f.api.completeLeaderSettlement(f.host,JSON.stringify(ack)));assert.equal(f.saved.failed,true);
});

test('funding continuity independent empty Core gate spends the genuine-slot attempt before refusing and never rearms',async()=>{
 const f=await privateFundingContinuityModel(),context=f.prepareConsumption();assert.throws(()=>f.api.consumeNativeFundingBinding(context.binding,context.lease));assert.equal(f.saved.phase,'consumed');assert.equal(f.saved.failed,true);assert.equal(f.leaseConsumptions,1);assert.throws(()=>f.api.consumeNativeFundingBinding(context.binding,context.lease));assert.equal(f.leaseConsumptions,1);
});

test('only the actual final release denial projects after all synchronous continuity guards in the private model',async()=>{
 const f=await privateFundingContinuityModel(),context=f.prepareConsumption();let denied:unknown;
 try{f.api.consumeNativeFundingBinding(context.binding,context.lease);}catch(error){denied=error;}
 const projection=f.api.projectInitialFundingReleaseRefusal(denied);assert.deepEqual(projection,{kind:'fundless-continuity-boundary',stage:'release-table',continuityValidated:true,bindingConsumed:true,releaseGranted:false});assert(Object.isFrozen(projection));assert.equal(f.saved.phase,'consumed');assert.equal(f.saved.failed,true);assert.equal(f.leaseConsumptions,1);
 assert.throws(()=>f.api.consumeNativeFundingBinding(context.binding,context.lease));assert.equal(f.api.projectInitialFundingReleaseRefusal({}),undefined);
 const real=await import('../protocol-bridge-host');assert.equal(real.projectInitialFundingReleaseRefusal(denied),undefined,'model values cannot enter the product private registry');
});
test('late owner lease ACK and receipt failures remain unbranded with the attempt already consumed',async()=>{
 for(const fault of ['owner','lease','ack','receipt','watch-current','capabilities-current','ltc-current']){
  const f=await privateFundingContinuityModel(),context=f.prepareConsumption();
  if(fault==='owner')f.saved.failed=true;else if(fault==='lease')f.invalidateLease();else if(fault==='ack')Object.assign(f.state,{revision:9});else if(fault==='receipt')Object.assign(f.state,{ltcPreflightCurrent:()=>{}});else Object.assign(f.state,{[fault==='watch-current'?'watchCurrent':fault==='capabilities-current'?'capabilitiesCurrent':'ltcPreflightCurrent']:()=>{throw undefined;}});
  // Bind the throwing receipt itself so this reaches the actual current assertion.
  if(fault.endsWith('-current'))Object.assign(f.saved,{watchCurrent:f.state.watchCurrent,capabilitiesCurrent:f.state.capabilitiesCurrent,ltcPreflightCurrent:f.state.ltcPreflightCurrent});
  let caught=false,primary:unknown;try{f.api.consumeNativeFundingBinding(context.binding,context.lease);}catch(error){caught=true;primary=error;}
  assert(caught);assert.equal(f.api.projectInitialFundingReleaseRefusal(primary),undefined);assert.equal(f.saved.phase,'consumed');assert.equal(f.saved.failed,true);assert.throws(()=>f.api.consumeNativeFundingBinding(context.binding,context.lease));
 }
});
test('readonly final-release projection never reads forged copied or hostile error fields',async()=>{
 const {projectInitialFundingReleaseRefusal}=await import('../protocol-bridge-host');let reads=0;const getter=Object.defineProperty({},'kind',{get(){reads++;throw Error('PRIVATE_CANARY');}}),proxy=new Proxy({},{get(){reads++;throw Error('PRIVATE_CANARY');},ownKeys(){reads++;throw Error('PRIVATE_CANARY');}});
 for(const value of [undefined,false,null,new Error('PRIVATE_CANARY'),getter,proxy,{kind:'fundless-continuity-boundary',stage:'release-table',continuityValidated:true,bindingConsumed:true,releaseGranted:false}])assert.equal(projectInitialFundingReleaseRefusal(value),undefined);assert.equal(reads,0);
});

test('synthetic leader host claim requires an actual settlement owner before creation consumption',async()=>{
 const {claimSyntheticLeaderQualificationHost}=await import('../protocol-bridge-host');const f=make();
 for(const host of[{} as never,f.host as never])assert.throws(()=>claimSyntheticLeaderQualificationHost(host,{type:'synthetic-leader-creation'}));
 f.abort.abort();
});

/** Actual association bodies with isolated private registries; this models no native/MV3 provenance. */
async function firstHostAssociationModel(releases:readonly object[]=[],surface:'browser'|'desktop'='browser'){
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const names=['bindFirstNativeLeaderOriginal','assertFirstNativeLeaderOriginal','claimFirstNativeLeaderHost','assertInitialFundingRelease'];
 const bodies=names.map(name=>{const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(tree).replace(/^export /,'');});
 const compiled=ts.transpileModule(bodies.join('\n'),{compilerOptions:{module:ts.ModuleKind.None,target:ts.ScriptTarget.ES2022}}).outputText;
 const {nativeLeaderApprovalCommitment,assertFirstNativeLeaderPlan}=await import('../../../internal/native-first-leader-admission'),{settlementObject,settlementHash,validateSettlementPolicy}=await import('../settlement-record');
 const policy={surface:surface==='desktop'?'native-desktop-macos':'persistent-browser-mv3',proposal:{protocol_version:'7',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'900',lock_type:'2',lock_value:'172800',swap_type:'5',fee_from:'1000',fee_to:'260000000',deadline:'2000000000',message_nets:'nostr'},fees:{fundingAtoms:'100',successAtoms:'1000',refundAtoms:'101000',refundSpendAtoms:'101000',wowSweepAtoms:'100'},ltcAllocationAtoms:'203100',relayUrls:['wss://relay.example.invalid/'],backend:{url:'https://backend.example.invalid/api/v1',dialect:'namespaced',identity32:publicHash(4)},source:{sourceCommit40:'1'.repeat(40),nativeInputsDigest32:publicHash(5),productWasmDigest32:publicHash(6),productGlueDigest32:publicHash(7),walletWasmDigest32:publicHash(8),algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'}};
 const signal=new AbortController(),wallet={fingerprint:publicHash(1)},parent={admission:{signal:signal.signal,assertCurrent(){if(signal.signal.aborted)throw undefined;}},supervisor:{checkLive(){}},grant:{},namespace:new Uint8Array(32).fill(3),deadline:2000000000n,committedDigest:bytes(),readbackDigest:bytes(),stopped:false},host={},enrollment={},hosts=new WeakMap([[host,parent]]),settlements=new WeakMap(),originals=new WeakMap(),cases=new WeakMap();
 let installs=0,claims=0,spent:object|undefined,current=true;
 const guard=()=>{if(!current)throw undefined;return policy;};
 const values={sameBytes:(a:Uint8Array,b:Uint8Array)=>bytesToHex(a)===bytesToHex(b),owner:(value:object)=>{const result=hosts.get(value);if(!result)throw new ProtocolStoreError('ConfirmedNotWritten',0n,'arguments','NotSubmitted');return result;},settlementOwner:(value:object)=>{const result=settlements.get(value);if(!result)throw Error('unowned');return result;},refused:()=>new ProtocolStoreError('ConfirmedNotWritten',0n,'arguments','NotSubmitted'),WalletKeystore:{assertFirstNativeLeaderEnrollment:(ref:object,w:object)=>{assert.equal(ref,enrollment);assert.equal(w,wallet);return guard();},bindFirstNativeLeaderOriginal(){installs++;},claimFirstNativeLeaderHost(){claims++;},assertFirstNativeLeaderHost:guard,consumeFirstNativeLeaderFunding(_ref:unknown,_w:unknown,_parent:unknown,_host:unknown,attempt:object){if(spent)throw Error('already spent');spent=attempt;},assertFirstNativeLeaderFunding(_ref:unknown,_w:unknown,_parent:unknown,_host:unknown,attempt:object){assert.equal(spent,attempt);}},firstNativeLeaderOriginals:originals,firstNativeLeaderHosts:cases,syntheticLeaderHosts:new WeakMap(),ordinaryLeaderWitnesses:new WeakMap(),currentFirstNativeLeaderAdmission:guard,settlementObject,settlementHash,validateSettlementPolicy,validateRecoveryDescriptor:JSON.parse,nativeLeaderApprovalCommitment,assertFirstNativeLeaderPlan,sha256,concatBytes,hexToBytes,bytesToHex,canonicalJson:JSON.stringify,api:{getBaseUrl:()=>policy.backend.url,getWalletApiStyle:()=>policy.backend.dialect},readyBackupFilePlatform:()=>surface,initialFundingReleases:releases,initialFundingReleaseDenials:new WeakSet()};
 const api=new Function(...Object.keys(values),compiled+`;return {${names.join(',')}};`)(...Object.values(values));
 const scope=bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(wallet.fingerprint),new Uint8Array([1])))),descriptor={schema:1,kdfVersion:1,codec:'owned-offer-v2',network:'mainnet',role:'leader',direction:'ltc-for-wow',walletScope32:scope,approvalID32:publicHash(2),approvalCommitment32:nativeLeaderApprovalCommitment(scope,publicHash(2),policy.proposal),backendIdentity32:policy.backend.identity32,storeNamespace32:bytesToHex(parent.namespace)};
 return{api,host,parent,wallet,enrollment,policy,descriptor,source:policy.source,originals,cases,signal,get installs(){return installs;},get claims(){return claims;},get spent(){return spent;},invalidate(){current=false;},descendant(otherParent=parent){const h={},data=publicBackupData(),state={wallet,completed:false,original:{leader:{parent:otherParent,approval:hexToBytes(descriptor.approvalCommitment32),trade:{wallet}},createdPlan:{amountAtoms:'101000',feeAtoms:'100',feeRate:1},reservation:{}},descriptor:{...data.descriptor,backendIdentity32:policy.backend.identity32,policyJson:JSON.stringify({...JSON.parse(data.descriptor.policyJson),wowMaxFee:'100'}),recoveryDescriptorJson:JSON.stringify({ownerDescriptorJson:JSON.stringify(descriptor)})},relayUrls:policy.relayUrls};settlements.set(h,state);return{host:h,state};}};
}
test('real-case original association requires private initialized parent exact descriptor source and actual descendant',async()=>{
 const actual=await import('../protocol-bridge-host');let reads=0;const hostile=Object.defineProperty({},'schema',{get(){reads++;throw Error('PRIVATE_CANARY');}});
 assert.throws(()=>actual.bindFirstNativeLeaderOriginal({} as never,hostile as never,hostile as never,hostile,hostile as never));assert.throws(()=>actual.claimFirstNativeLeaderHost({} as never,hostile as never));assert.equal(reads,0);
 const f=await firstHostAssociationModel();
 for(const descriptor of [{...f.descriptor,approvalCommitment32:publicHash(20)},{...f.descriptor,backendIdentity32:publicHash(20)},{...f.descriptor,walletScope32:publicHash(20)}])assert.throws(()=>f.api.bindFirstNativeLeaderOriginal(f.host,f.enrollment,f.wallet,descriptor,f.source));
 assert.throws(()=>f.api.bindFirstNativeLeaderOriginal(f.host,f.enrollment,f.wallet,f.descriptor,{...f.source,nativeInputsDigest32:publicHash(20)}));assert.equal(f.installs,0);
 f.api.bindFirstNativeLeaderOriginal(f.host,f.enrollment,f.wallet,f.descriptor,f.source);assert.equal(f.installs,1);assert.throws(()=>f.api.bindFirstNativeLeaderOriginal(f.host,f.enrollment,f.wallet,f.descriptor,f.source));f.api.assertFirstNativeLeaderOriginal(f.host,f.enrollment,f.wallet);
 const foreign=f.descendant({...f.parent});assert.throws(()=>f.api.claimFirstNativeLeaderHost(foreign.host,f.enrollment));const own=f.descendant();f.api.claimFirstNativeLeaderHost(own.host,f.enrollment);assert.equal(f.claims,1);assert.throws(()=>f.api.claimFirstNativeLeaderHost(own.host,f.enrollment));
 const saved={state:own.state,facts:{host:own.host,schema:1,file:{flow:{}},stamp:{source:f.source,sourceDigest:publicHash(10)}}};
 assert.throws(()=>f.api.assertInitialFundingRelease(saved));assert.equal(f.spent,saved);assert.throws(()=>f.api.assertInitialFundingRelease(saved));assert.equal(f.spent,saved);
 assert.throws(()=>f.api.assertInitialFundingRelease({...saved}));f.invalidate();assert.throws(()=>f.api.assertFirstNativeLeaderOriginal(f.host,f.enrollment,f.wallet));
});

test('a matching release row still requires the exact original case and rejects copied continuity',async()=>{
 const algorithm='BasicSwap/LTC-WOW/leader-settlement/v1',sourceDigest32=publicHash(10);
 for(const surface of ['browser','desktop']) {
  const f=await firstHostAssociationModel([{schema:1,algorithm,sourceDigest32,surface}]);
  f.api.bindFirstNativeLeaderOriginal(f.host,f.enrollment,f.wallet,f.descriptor,f.source);
  const own=f.descendant();f.api.claimFirstNativeLeaderHost(own.host,f.enrollment);
  const saved={state:own.state,facts:{host:own.host,schema:1,file:{flow:{}},stamp:{source:f.source,sourceDigest:sourceDigest32}}};
  if(surface==='desktop')assert.throws(()=>f.api.assertInitialFundingRelease(saved));
  else {
   f.api.assertInitialFundingRelease(saved);f.api.assertInitialFundingRelease(saved);
   assert.equal(f.spent,saved);assert.throws(()=>f.api.assertInitialFundingRelease({...saved}));
   f.cases.delete(own.state);assert.throws(()=>f.api.assertInitialFundingRelease(saved));
  }
 }
});

test('active follower child retains the actual long original cutoff, readback and revocation',async()=>{
 for(const invalid of [false,true])await inert(async()=>{
  let now=100;const signal=new AbortController(),parent=createProtocolBridgeHost(bytes(31),bytes(32),7n,{signal:signal.signal,validUntil:172900,now:()=>now,assertCurrent(){if(signal.signal.aborted)throw Error('PRIVATE_CANARY');}});claimHost(parent);
  const grant=await acquireCreate(parent,1n,bytes(31));await compareReplace(parent,2n,bytes(31),grant.fence!,null,new Uint8Array(64).fill(7));await readbackUnderGrant(parent,3n,bytes(31),grant.fence!);
  if(invalid){assert.throws(()=>createProtocolFollowerSibling(parent,bytes(33),bytes(34),172901n),canary);await quiesceAndRelease(parent,3n);return;}
  const child=createProtocolFollowerSibling(parent,bytes(33),bytes(34),172900n);claimHost(child);now=4000;
  assert.equal(liveSnapshot(child).now,4000n);assert.equal(liveSnapshot(child).deadline,172900n);signal.abort();assert.throws(()=>liveSnapshot(child),canary);
  await quiesceAndRelease(child,0n);await quiesceAndRelease(parent,3n);
 });
});


test('follower funding public-shaped bindings and ordinary hosts cannot enter recovery or funding', async () => {
  const host = await import('../protocol-bridge-host');
  const shaped = Object.freeze({ type: 'native-follower-wow-funding' as const });
  const wallet = {} as never, admission = {} as never, reference = { type: 'wow-spend-operation', operation32: '01'.repeat(32) } as never;
  for (const phase of ['query','reserve','prepare','sign','broadcast','reconcile'] as const)
    assert.throws(() => host.assertNativeFollowerWowFundingBinding(shaped,wallet,admission,reference,phase),canary);
  assert.throws(() => host.associateNativeFollowerWowFundingOperation(shaped,wallet,admission,reference,'02'.repeat(32)),canary);
  const f=make();claimHost(f.host);
  assert.throws(()=>host.createNativeFollowerWowFundingBinding(f.host,admission),canary);
  await assert.rejects(host.prepareFollowerRecovery(f.host),canary);
  await assert.rejects(host.completeFollowerC1Reservation(f.host,admission,reference),canary);
  await assert.rejects(host.completeFollowerSignedDeposit(f.host,admission,reference),canary);
  const observed=await host.beginSuccessor(f.host,1n,bytes());assert.equal(observed.tag,'error');
  await quiesceAndRelease(f.host,1n);
});

/** Actual fixed consumer bodies in an isolated model; no native owner or financial grant is minted. */
async function followerFundingConsumerModel(asset: NativePrivacyAsset = 'wow') {
  const text=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
  const ast=ts.createSourceFile('host.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const names=new Set(['assertNativeFollowerWowFundingBinding','associateNativeFollowerWowFundingOperation','completeFollowerC1ReservationWork','completeFollowerSignedDepositWork','followerAction','followerInputDigest','validateFollowerRow','followerHash']);
  const bodies=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name&&names.has(node.name.text)).map(node=>node.getText(ast).replace(/^export /,''));
  const compiled=await transform(bodies.join('\n')+'\nreturn {assertNativeFollowerWowFundingBinding,associateNativeFollowerWowFundingOperation,completeFollowerC1ReservationWork,completeFollowerSignedDepositWork,followerAction,followerInputDigest}',{loader:'ts',target:'es2022'});
  let clock=Date.now(),mono=performance.now(), nativeCalls=0, legacyCalls=0, metadataReads=0, associated=false;
  const action={kind:'fund-wow',signal:new AbortController().signal,deadline:clock+30000,monotonicDeadline:mono+30000,assertCurrent(){}};
  const original={}, wallet={fingerprint:'ab'.repeat(32)},admission={assertCurrent(){}},reference={};
  const purpose={schema:1,bindingDigest32:'11'.repeat(32),targetDigest32:'22'.repeat(32),recoveryPolicyDigest32:'33'.repeat(32),baseCapsuleDigest32:'44'.repeat(32)};
  let row:any={operation32:'55'.repeat(32),kind:privacySpendKind(asset,'Follower'),walletFingerprint:wallet.fingerprint,recipient:{address:'synthetic',amount:'10'},feeMask:'1',feeRate:'1',maxFee:'100',phase:'Reserved',purpose:{...purpose,queryDigest32:'66'.repeat(32)},planDigest32:'77'.repeat(32),attempts:[]};
  const recovery:any={original,purpose,preparation:{address:'synthetic',amount:'10'},base:{baseCapsuleDigest32:'44'.repeat(32)},busy:false,
    native:{fundingCurrent(){legacyCalls++;nativeCalls++},fundingMetadata(){nativeCalls++;return "combined-native-metadata"},async reserveOnce(){associated=true},async signedDepositOnce(){associated=true}}};
  const state:any={recovery,wallet,admission,action,purpose,reference,query:'66'.repeat(32)};
  const terms={action:()=>action,source:{algorithmId:asset==='xmr'?'BasicSwap/BTC-XMR/follower-recovery/v1':'BasicSwap/LTC-WOW/follower-recovery/v1'},gate:{asset},feeMask:'1',negotiatedFeeRateCeiling:'1000',maxFee:'100',assertOwner(){}};
  const valid=()=>state;
  const meta=(_state:unknown,read?:()=>string)=>{if(read){metadataReads++;assert.equal(read(),'combined-native-metadata')}return {c1:associated?{operation32:row.operation32,planDigest32:row.planDigest32,purposeDigest32:'88'.repeat(32)}:null,
    signedDeposit:associated?{transaction32:row.txid32,wireDigest32:row.wireDigest32}:null}};
  const factory=new Function('assertOrdinaryFollowerInitial','followerActionPins','actualFollowerBinding','followerTerms','assertOwnedOperation','nativePairFromAlgorithm','privacySpendKind','recoveryMetadata','actualRecovery','nativeFollowerPurposeDigest','canonicalJson','refused','stop','Date','performance','bytesToHex','sha256','concatBytes',compiled.code);
  const api=factory(()=>{},new WeakMap(),valid,()=>terms,()=>row,nativePairFromAlgorithm,privacySpendKind,meta,()=>recovery,()=> '88'.repeat(32),JSON.stringify,()=>new Error('refused'),()=>{}, {now:()=>clock},{now:()=>mono},bytesToHex,sha256,concatBytes);
  return {api,state,recovery,row:()=>row,replace:(next:any)=>{row=next},action,reference,wallet,admission,nativeCalls:()=>nativeCalls,legacyCalls:()=>legacyCalls,metadataReads:()=>metadataReads,
    advance(){clock+=30001;mono+=30001},terms};
}
test('original follower funding binds the wallet ledger role and asset to the recovery source through signing and broadcast', async () => {
  for (const asset of ['xmr', 'wow'] as const) {
    const f = await followerFundingConsumerModel(asset);
    const associate = () => f.api.associateNativeFollowerWowFundingOperation({}, f.wallet, f.admission, f.reference, f.state.query);
    const owned = f.row();
    const other = asset === 'xmr' ? 'wow' : 'xmr';
    for (const kind of [privacySpendKind(other, 'Follower'), privacySpendKind(asset, 'Ordinary'), privacySpendKind(asset, 'Controlled')]) {
      f.replace({...owned, kind});
      assert.throws(associate);
      assert.equal(f.recovery.row, undefined);
    }
    f.replace(owned);
    f.terms.gate.asset = other;
    assert.throws(associate);
    f.terms.gate.asset = asset;
    associate();
    f.recovery.reserved = owned.operation32;
    f.replace({...owned, phase:'Prepared'});
    const check = (phase: string) => f.api.assertNativeFollowerWowFundingBinding({}, f.wallet, f.admission, f.reference, phase);
    check('sign');
    f.replace({...f.row(), kind:privacySpendKind(other, 'Follower')});
    assert.throws(() => check('sign'));
    const broadcast = await followerFundingConsumerModel(asset);
    broadcast.action.kind = 'broadcast-wow';
    broadcast.recovery.row = owned;
    broadcast.replace({...owned,phase:'Signed',txid32:'99'.repeat(32),wireDigest32:'aa'.repeat(32)});
    broadcast.recovery.signed = broadcast.recovery.archive = broadcast.row().wireDigest32;
    const checkBroadcast = () => broadcast.api.assertNativeFollowerWowFundingBinding({}, broadcast.wallet, broadcast.admission, broadcast.reference, 'broadcast');
    checkBroadcast();
    broadcast.replace({...broadcast.row(), kind:privacySpendKind(other, 'Follower')});
    assert.throws(checkBroadcast);
  }
});
test('follower funding consumer reads combined native metadata and rechecks clocks after that callback',async()=>{
  const f=await followerFundingConsumerModel();
  assert.doesNotThrow(()=>f.api.assertNativeFollowerWowFundingBinding({},f.wallet,f.admission,null,'query'));
  assert.equal(f.nativeCalls(),1);assert.equal(f.metadataReads(),1);assert.equal(f.legacyCalls(),0);
  const original=f.recovery.native.fundingMetadata;
  f.recovery.native.fundingMetadata=()=>{f.advance();return original()};
  assert.throws(()=>f.api.assertNativeFollowerWowFundingBinding({},f.wallet,f.admission,null,'query'));
  assert.equal(f.legacyCalls(),0);
});
test('follower consumer retains captured action identity and final clocks after source callbacks',async()=>{
  const f=await followerFundingConsumerModel();
  assert.doesNotThrow(()=>f.api.followerAction({},f.action));
  f.terms.action=()=>({...f.action});assert.throws(()=>f.api.followerAction({},f.action));
  const g=await followerFundingConsumerModel();g.action.assertCurrent=()=>g.advance();assert.throws(()=>g.api.followerAction({},g.action));
});
test('follower initial association only accepts Reserved and later immutable row checks run before native funding',async()=>{
  const f=await followerFundingConsumerModel();f.replace({...f.row(),phase:'Signed'});
  assert.throws(()=>f.api.associateNativeFollowerWowFundingOperation({},f.wallet,f.admission,f.reference,'66'.repeat(32)));
  assert.equal(f.nativeCalls(),0);
});
test('follower prepare/sign refuse missing native reservation and broadcast refuses missing Signed archive',async()=>{
  const f=await followerFundingConsumerModel();
  assert.throws(()=>f.api.assertNativeFollowerWowFundingBinding({},f.wallet,f.admission,f.reference,'prepare'));
  assert.equal(f.nativeCalls(),0);
  f.recovery.reserved=f.row().operation32;f.replace({...f.row(),phase:'Prepared'});
  assert.doesNotThrow(()=>f.api.assertNativeFollowerWowFundingBinding({},f.wallet,f.admission,f.reference,'sign'));
  f.action.kind='broadcast-wow';f.replace({...f.row(),phase:'Signed',txid32:'99'.repeat(32),wireDigest32:'aa'.repeat(32)});
  f.recovery.signed='aa'.repeat(32);assert.throws(()=>f.api.assertNativeFollowerWowFundingBinding({},f.wallet,f.admission,f.reference,'broadcast'));
});


test('actual follower job owner is registered before acquisition and remains retained until the held operation terminates',async()=>{
  const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),ast=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const node=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='ownedFollowerJob');assert.ok(node);
  const js=ts.transpileModule(node.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const own=new Function('refused',js+';return ownedFollowerJob')(()=>new Error('refused'));
  const state:any={stopped:false},hold=terminalGate();let invoked=false;
  const pending=own(state,()=>{invoked=true;assert.equal(state.followerJobs.size,1);return hold.promise});
  assert.equal(invoked,true);state.stopped=true;assert.throws(()=>own(state,()=>Promise.resolve()));
  assert.equal(state.followerJobs.size,1);let terminal=false;void pending.then(()=>terminal=true);
  await Promise.resolve();assert.equal(terminal,false);hold.resolve();await pending;assert.equal(state.followerJobs.size,0);
});


test('actual reservation ACK body exposes no association before native terminal and rejects late admission revocation',async()=>{
  const f=await followerFundingConsumerModel(),hold=terminalGate();f.recovery.row=f.row();
  const native=f.recovery.native.reserveOnce;let entered=false;
  f.recovery.native.reserveOnce=async(json:string)=>{entered=true;assert.deepEqual(JSON.parse(json),{operation32:f.row().operation32,planDigest32:f.row().planDigest32,purposeDigest32:'88'.repeat(32)});await hold.promise;return native()};
  let done=false;const pending=f.api.completeFollowerC1ReservationWork({},f.admission,f.reference);void pending.then(()=>done=true,()=>done=true);
  assert.equal(entered,true);assert.equal(f.recovery.reserved,undefined);assert.equal(done,false);
  f.admission.assertCurrent=()=>{throw new Error('revoked')};hold.resolve();await assert.rejects(pending);
  assert.equal(f.recovery.reserved,undefined);assert.equal(f.recovery.busy,false);
});
test('actual reservation ACK body records only the same readback row after native acknowledgement',async()=>{
  const f=await followerFundingConsumerModel();f.recovery.row=f.row();
  await f.api.completeFollowerC1ReservationWork({},f.admission,f.reference);
  assert.equal(f.recovery.reserved,f.row().operation32);
  await assert.rejects(f.api.completeFollowerC1ReservationWork({},f.admission,f.reference));
});
test('action clock and deadline mutation remains refused even after the mutable value is restored',async()=>{
  const f=await followerFundingConsumerModel();f.api.followerAction({},f.action);
  const deadline=f.action.deadline;f.action.deadline++;assert.throws(()=>f.api.followerAction({},f.action));
  f.action.deadline=deadline;assert.throws(()=>f.api.followerAction({},f.action));
});


/** Actual host Watch and actual transport bodies, isolated SDK/registry model only. */
async function followerWatchModel(mode:'success'|'reject'|'missing'|'terminal-reject') {
  const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const names=new Set(['ownFollowerWatchTerminals','followerWatchRefusal','registerFollowerRecoveryWatchWork','registerFollowerRecoveryWatch','ownedFollowerJob']);
  const js=ts.transpileModule(tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name&&names.has(n.name.text)).map(n=>n.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const state:any={stopped:false,lastOperation:1n},hold=terminalGate(),controller=new AbortController(),parent=new Set<Promise<void>>();
  const prepared={action:{},request:{digest:'11'.repeat(32),address:'synthetic-watch',amount:'10',origin:1}};
  let entered=false;
  const transport=await import('../settlement-transport');
  const terms:any={transport:{signal:controller.signal,assertCurrent(){if(state.stopped||controller.signal.aborted)throw new Error('revoked')},trackTerminal(t:Promise<void>){parent.add(t);void t.catch(()=>{})},client:{getWalletApiStyle:()=> 'namespaced',async registerWowSwapWatch(request:any,read:any){
    entered=true;assert.ok(state.followerJobs.size>0,'source ownership precedes SDK entry');
    if(mode!=='missing')read.trackTerminal(mode==='terminal-reject'?Promise.reject(new Error('PRIVATE_CANARY')):hold.promise);
    if(mode==='reject')throw new Error('PRIVATE_CANARY');
    return {data:{preparation_digest:request.preparation_digest,address:request.address,restore_origin:request.restore_origin,start_height:1,scanned_height:2,tip_height:2,tip_hash:'22'.repeat(32)}};
  }}}};
  const factory=new Function('owner','followerPreparations','followerAction','followerJson','copyBytes','transportWatch','canonicalJson','refused','ProtocolStoreError',js+';return registerFollowerRecoveryWatch');
  const run=factory(()=>state,new WeakMap([[state,prepared]]),()=>{terms.transport.assertCurrent();return terms},JSON.parse,(v:Uint8Array,n:number)=>{assert.equal(v.length,n);return new Uint8Array(v)},transport.registerSettlementWowWatch,JSON.stringify,()=>new ProtocolStoreError('ConfirmedNotWritten',1n,'arguments','NotSubmitted'),ProtocolStoreError);
  const view=new Uint8Array(32).fill(7),pending:Promise<string>=run({},JSON.stringify({schema:1,preparationDigest32:prepared.request.digest,address:prepared.request.address,restoreOrigin:'1'}),view);
  void pending.catch(()=>{});let settled=false;void pending.then(()=>settled=true,()=>settled=true);
  await new Promise<void>(yes=>setImmediate(yes));
  return {state,hold,controller,parent,prepared,view,pending,settled:()=>settled,entered:()=>entered};
}
test('Watch affirmative response waits for actual transport terminal and wipes both transferred views before ACK',async()=>{
  const f=await followerWatchModel('success');assert.equal(f.entered(),true);assert.equal(f.settled(),false);assert.ok(f.view.every(x=>x===0));
  f.hold.resolve();const ack=JSON.parse(await f.pending);assert.equal(ack.address,'synthetic-watch');assert.equal(f.state.followerJobs.size,0);
});
test('Watch API refusal preserves bounded primary while joining a held terminal',async()=>{
  const f=await followerWatchModel('reject');assert.equal(f.settled(),false);f.hold.resolve();
  await assert.rejects(f.pending,(error:unknown)=>{assert.ok(error instanceof ProtocolStoreError);assert.equal(error.kind,'OutcomeUnknown');assert.ok(!error.message.includes('PRIVATE_CANARY'));return true});
  assert.equal(f.state.followerJobs.size,0);
});
for(const mode of ['missing','terminal-reject'] as const) test(`Watch ${mode} terminal returns UNKNOWN without ACK or clean retirement`,async()=>{
  const f=await followerWatchModel(mode);let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    await assert.rejects(Promise.race([f.pending,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('Watch did not return its finite refusal')),1000);
    })]),(error:unknown)=>{
      assert.ok(error instanceof AggregateError);assert.ok(error.errors.length>0);
      assert.ok(error.errors.every((e:unknown)=>e instanceof ProtocolStoreError&&e.kind==='OutcomeUnknown'&&e.notWritten===undefined));
      assert.ok(!String(error).includes('PRIVATE_CANARY'));return true;
    });
  } finally {if(timer!==undefined)clearTimeout(timer);}
  assert.equal(f.settled(),true);assert.equal('acknowledged' in f.prepared,false);
  assert.ok(f.view.every(value=>value===0));assert.ok(f.state.followerJobs.size>0);
  for(const job of f.state.followerJobs)assert.ok(f.parent.has(job));
  let closed=false;void Promise.allSettled([...f.state.followerJobs]).then(()=>closed=true);
  f.state.stopped=true;f.controller.abort();
  await new Promise<void>(yes=>setImmediate(yes));assert.equal(closed,false);
  assert.equal('acknowledged' in f.prepared,false);assert.ok(f.state.followerJobs.size>0);
});
test('native cancellation cannot report host closure until the held Watch terminal and actual callback settle',async()=>{
  const f=await followerWatchModel('success');f.state.stopped=true;f.controller.abort();
  let closed=false;const close=Promise.allSettled([...f.state.followerJobs]).then(()=>closed=true);
  await Promise.resolve();assert.equal(closed,false);f.hold.resolve();await assert.rejects(f.pending);await close;
  assert.equal(closed,true);assert.equal(f.state.followerJobs.size,0);
});


test('browser and desktop original continuity both terminate at the unchanged empty release table',async()=>{
 for(const surface of ['browser','desktop'] as const){const f=await firstHostAssociationModel([],surface);
  f.api.bindFirstNativeLeaderOriginal(f.host,f.enrollment,f.wallet,f.descriptor,f.source);
  const own=f.descendant();f.api.claimFirstNativeLeaderHost(own.host,f.enrollment);
  const saved={state:own.state,facts:{host:own.host,schema:1,file:{flow:{}},stamp:{source:f.source,sourceDigest:publicHash(10)}}};
  assert.throws(()=>f.api.assertInitialFundingRelease(saved));assert.equal(f.spent,saved);
  assert.throws(()=>f.api.assertInitialFundingRelease({...saved}));
 }
});

/** Actual private registry and callback bodies; inert transport never contacts a backend. */
async function depositDiscoveryHostModel(mode:string){
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const names=new Set(['checkSettlementConsent','settlementGrant','settlementTransport','discoverSettlementWowDeposits']);
 const js=ts.transpileModule(tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name&&names.has(n.name.text)).map(n=>n.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const host={},grant={},grants=new WeakMap(),view=new Uint8Array(32).fill(7);let live=true,calls=0;
 const runtime={signal:new AbortController().signal,client:{},observe:()=>({now:100n,monotonicMs:100n}),trackTerminal:()=>{}};
 const state={runtime,descriptor:{policyJson:'{}'},preparationDigest32:'11'.repeat(32),watchReceiptDigest32:'22'.repeat(32)};
 const consent={state,action:mode==='wrong-action'?'register-wow-watch':'discover-wow',signal:new AbortController().signal,
  deadline:1000n,monotonicDeadline:1000n,assertConsent(){if(!live)throw Error('changed')}};
 if(mode!=='foreign-grant')grants.set(grant,consent);
 const run=new Function('settlementOwner','settlementOwnerFromState','actionGrants','settlementPair','requireSettlementCapabilities','validateSettlementPolicy','settlementHash','transportDiscoverWow','refused',
  'const settlementTransportOwners=new WeakMap();'+js+';return discoverSettlementWowDeposits')(
  (value:unknown)=>{assert.equal(value,host);return state;},()=>{if(!live)throw Error('changed');},grants,()=>({utxoAsset:'ltc',privacyAsset:'wow'}),
  async(_state:unknown,scope:any)=>{scope.assertCurrent();if(mode==='changed-generation')live=false;},()=>({wowRestoreOrigin:'10'}),()=>{},
  async(scope:any,request:any)=>{calls++;scope.assertCurrent();request.joint_view_key.fill(0);if(mode==='changed-backend')live=false;return {data:{schema:1,preparationDigest32:state.preparationDigest32,candidates:['33'.repeat(32)],verified:false}};},()=>Error('refused'));
 const pending=run(host,grant,'W'.repeat(97),view,'10',mode==='wrong-preparation'?'44'.repeat(32):state.preparationDigest32);
 return {pending,view,calls:()=>calls};
}
test('native deposit callback accepts only its own discovery grant and retires transfer on every refusal',async()=>{
 for(const mode of ['foreign-grant','wrong-action','wrong-preparation','changed-generation','changed-backend']){
  const f=await depositDiscoveryHostModel(mode);await assert.rejects(f.pending);assert.ok(f.view.every(n=>n===0));
  assert.equal(f.calls(),mode==='changed-backend'?1:0);
 }
 const f=await depositDiscoveryHostModel('valid');assert.equal(JSON.parse(await f.pending).verified,false);assert.equal(f.calls(),1);assert.ok(f.view.every(n=>n===0));
});


test('actual historical recipient opening binds selected pair, destination and durable funding inventory',async()=>{
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const names=new Set(['bindHistoricalLeaderRecipient','settlementPair']);
 const js=ts.transpileModule(tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name&&names.has(n.name.text)).map(n=>n.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const {nativePairFromDirection}=await import('../chain-pair');
 async function opening(direction:string,coins:number[],destinationAsset:'wow'|'xmr',fundingAmount='100'){
  const descriptor={session32:'session',recoveryDescriptorJson:'recovery',policyJson:'policy'};
  const wallet={addresses:{wow:'owned-wow',xmr:'owned-xmr'}};
  const state:any={descriptor,wallet,readback:'checkpoint',committed:'checkpoint',revision:2,descriptorJson:'descriptor',id:'case',store:{async readCase(){return {descriptor:'descriptor',phase:'Ready',revision:2,capsule:{digest32:'checkpoint'}}}}};
  const metadata={capsuleDigest32:'capsule'},funding={capsuleDigest32:'capsule',amountAtoms:fundingAmount};
  const selected:string[]=[];let closed=0;const recipients=new WeakMap(),hosts=new WeakMap();
  const run=new Function('settlementOwner','historicalRecipientHosts','historicalRecipientMetadata','validateSettlementPolicy','validateRecoveryDescriptor','nativePairFromDirection','WalletKeystore','historicalSettlementFunding','canonicalJson','settlementDigest','historicalRecipients','refused',js+';return bindHistoricalLeaderRecipient')(
   ()=>state,hosts,()=>metadata,()=>({wowDestination:wallet.addresses[destinationAsset],wowMaxFee:'2'}),()=>({ownerDescriptorJson:JSON.stringify({direction}),publicContextJson:JSON.stringify({maker:{numbers:[8,...coins,100,200,1,1,1,1,1]}})}),nativePairFromDirection,
   {utxoSpendGateFor(actual:unknown,asset:string){assert.equal(actual,wallet);selected.push(asset);return {async openBackupSnapshot(){return {async read(){return {}},async close(){closed++}}}}}},()=>funding,JSON.stringify,()=> 'digest',recipients,()=>new Error('refused'));
  const pending=run({},'metadata');
  return {pending,selected,recipients,closed:()=>closed};
 }
 for(const [direction,coins,asset,utxo] of [['ltc-for-wow',[3,9],'wow','ltc'],['wow-for-ltc',[3,9],'wow','ltc'],['btc-for-xmr',[2,6],'xmr','btc'],['xmr-for-btc',[2,6],'xmr','btc']] as const){
  const f=await opening(direction,[...coins],asset);const binding=await f.pending;
  assert.deepEqual(f.selected,[utxo]);assert.equal(f.closed(),1);assert.equal(f.recipients.get(binding).destination,'owned-'+asset);assert.equal(f.recipients.get(binding).principalAtoms,'200');
 }
 for(const [coins,asset] of [[[3,9],'xmr'],[[2,9],'xmr'],[[3,6],'xmr'],[[2,6],'wow']] as const){
  const f=await opening('btc-for-xmr',[...coins],asset);await assert.rejects(f.pending);assert.deepEqual(f.selected,[]);
 }
 const mismatch=await opening('btc-for-xmr',[2,6],'xmr','99');await assert.rejects(mismatch.pending);assert.equal(mismatch.closed(),1);
});
