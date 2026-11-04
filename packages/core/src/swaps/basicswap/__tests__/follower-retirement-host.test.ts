import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

// Execute the host's actual lifecycle bodies with inert store and native gates.
// No wallet, database, or native artifact is loaded.
const sourceUrl = new URL('../protocol-bridge-host.ts', import.meta.url);
function gate() {
  let resolve!: () => void, reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

async function lifecycle() {
  const source = await readFile(sourceUrl, 'utf8');
  const tree = ts.createSourceFile('host.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const selected = new Set(['u64', 'owner', 'observeRetirement', 'drain', 'stop', 'claimHost', 'revoke',
    'quiesceAndRelease', 'ownedFollowerJob', 'restoredFollowerNativeRetirement']);
  const bodies = tree.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && selected.has(node.name.text))
    .map(node => node.getText(tree).replace(/^export /, '')).join('\n');
  const code = ts.transpileModule(bodies, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const hosts = new WeakMap<object, any>(), retained = new Set<any>();
  const dependencies = { hosts, retained, MAX_U64: (1n << 64n) - 1n, refused: () => new Error('retirement refused'),
    common: (_state: unknown, _operation: bigint, tag: string) => ({ tag }),
    errorReceipt: () => ({ tag: 'error' }), closeFollowerFileState: async () => {} };
  const api: any = new Function(...Object.keys(dependencies), code + `\nreturn {claimHost,revoke,quiesceAndRelease,drain,ownedFollowerJob,restoredFollowerNativeRetirement};`)(...Object.values(dependencies));
  const lease = gate(), terminal = gate();
  let revokes = 0;
  const supervisor = { binding: () => ({}), revoke() { revokes++; void lease.promise.then(() => terminal.resolve()); },
    observeTerminalCleanup: () => terminal.promise,
    async quiesceAndRelease() { await lease.promise; terminal.resolve(); } };
  const host = {}, childHost = {};
  const state: any = { supervisor, stopped: false, claimed: false, lastOperation: 0n,
    epoch: new Uint8Array(32), namespace: new Uint8Array(32), session: new Uint8Array(32),
    generation: 1n, deadline: 100n, now: 1, fence: null };
  const child: any = { ...state, supervisor: { binding: () => ({}), revoke() {},
    observeTerminalCleanup: () => Promise.resolve(), quiesceAndRelease: async () => {} }, stopped: false, claimed: true };
  hosts.set(host, state); hosts.set(childHost, child);
  api.claimHost(host);
  return { api, host, childHost, state, child, retained, lease, terminal, revokes: () => revokes };
}

test('native error callback releases the store while outer recovery execution still owns cleanup', async () => {
  const f = await lifecycle();
  let outer!: Promise<void>, closes = 0, frees = 0;
  f.state.followerRecovery = { host: f.childHost, resources: new Set(), native: {
    async close() { closes++; await outer; }, free() { frees++; },
  } };
  outer = f.api.ownedFollowerJob(f.state, async () => {
    const result = await f.api.quiesceAndRelease(f.host, 0n);
    assert.equal(result.tag, 'released');
  });
  f.lease.resolve();
  await Promise.race([outer, turn().then(() => { throw new Error('store callback joined its own native execution'); })]);
  assert.equal(f.retained.has(f.state), true);
  await f.state.retirement;
  assert.equal(f.retained.has(f.state), false);
  assert.equal(closes, 1); assert.equal(frees, 1);
});

test('full retirement waits for independent outer work and SDK terminal before free', async () => {
  const f = await lifecycle(), outer = gate(), sdk = gate();
  let frees = 0, closes = 0;
  f.state.followerRecovery = { host: f.childHost, resources: new Set(), native: {
    async close() { closes++; }, free() { frees++; },
  } };
  const job = f.api.ownedFollowerJob(f.state, () => outer.promise);
  f.state.followerJobs.add(sdk.promise);
  f.api.revoke(f.host); f.lease.resolve(); await turn();
  assert.equal(f.retained.has(f.state), true); assert.equal(frees, 0);
  outer.resolve(); await job; await turn();
  assert.equal(f.retained.has(f.state), true); assert.equal(frees, 0);
  sdk.resolve(); await f.state.retirement;
  assert.equal(f.retained.has(f.state), false); assert.equal(closes, 1); assert.equal(frees, 1);
});

test('claim-time retirement retains a late native cleanup failure', async () => {
  const f = await lifecycle(), failure = new Error('synthetic native close failure');
  let frees = 0;
  f.state.followerRecovery = { host: f.childHost, resources: new Set(), native: {
    async close() { throw failure; }, free() { frees++; },
  } };
  f.api.revoke(f.host); f.lease.resolve();
  await assert.rejects(f.state.retirement);
  assert.equal(f.retained.has(f.state), true); assert.equal(frees, 1);
});

test('reentrant revoke and release start cleanup once', async () => {
  const f = await lifecycle();
  let closes = 0, frees = 0;
  f.state.followerRecovery = { host: f.childHost, resources: new Set(), native: {
    async close() { closes++; f.api.revoke(f.host); }, free() { frees++; },
  } };
  f.api.revoke(f.host); f.api.revoke(f.host);
  const first = f.api.quiesceAndRelease(f.host, 0n), second = f.api.quiesceAndRelease(f.host, 0n);
  f.lease.resolve(); assert.equal((await first).tag, 'released'); assert.equal((await second).tag, 'released');
  await f.state.retirement;
  assert.equal(closes, 1); assert.equal(frees, 1); assert.equal(f.retained.has(f.state), false);
});

test('a rejected economic job remains owned but does not turn successful cleanup into failure', async () => {
  const f = await lifecycle(), outer = gate(), sdk = gate();
  const primary = new Error('synthetic economic operation failure');
  let closes = 0, frees = 0;
  const native = { async close() { closes++; }, free() { frees++; } };
  f.state.restoredFollowerCleanup = f.api.restoredFollowerNativeRetirement([f.state], f.state, Promise.resolve(), () => native);
  const job = f.api.ownedFollowerJob(f.state, () => outer.promise);
  f.state.followerJobs.add(sdk.promise);
  f.api.revoke(f.host); f.lease.resolve(); await turn();
  assert.equal(f.retained.has(f.state), true); assert.equal(frees, 0);
  outer.reject(primary); await assert.rejects(job, error => error === primary);
  await turn(); assert.equal(f.retained.has(f.state), true); assert.equal(frees, 0);
  sdk.resolve(); await f.state.retirement;
  assert.equal(f.retained.has(f.state), false); assert.equal(closes, 1); assert.equal(frees, 1);
});

test('restored wrapper remains owned through late factory return, close rejection, and outer terminal', async () => {
  const f = await lifecycle(), ready = gate(), outer = gate(), sdk = gate();
  let native: any, closes = 0, frees = 0;
  const retireNative = f.api.restoredFollowerNativeRetirement([f.state], f.state, ready.promise, () => native);
  f.state.restoredFollowerCleanup = retireNative;
  const job = f.api.ownedFollowerJob(f.state, () => outer.promise);
  f.state.followerJobs.add(sdk.promise);
  f.api.revoke(f.host); await turn();
  assert.equal(f.retained.has(f.state), true);
  native = { async close() { closes++; throw new Error('synthetic native close failure'); }, free() { frees++; } };
  ready.resolve(); await turn();
  assert.equal(closes, 1); assert.equal(frees, 0);
  outer.resolve(); await job; await turn(); assert.equal(frees, 0);
  sdk.resolve(); await turn(); assert.equal(frees, 0);
  f.lease.resolve(); await assert.rejects(f.state.retirement);
  assert.equal(frees, 1); assert.equal(f.retained.has(f.state), true);
  await assert.rejects(retireNative()); assert.equal(closes, 1); assert.equal(frees, 1);
});
