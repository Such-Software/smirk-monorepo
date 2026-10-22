/** Real owned-child IPC properties. No browser, wallet, DNS or public connection. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fork } from 'node:child_process';
import { chmodSync, mkdtempSync, renameSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acceptPublicAuthBootstrap, bindPublicAuthChild, publicAuthBinding } from './public-auth-owner-ipc.mjs';
import { publicAuthFixtureIdentity } from './public-auth-admission.mjs';
import { PUBLIC_AUTH } from './public-auth-policy.mjs';
import { RELEASE } from './fundless-release.mjs';
import { FundlessRefusal } from './fundless-error.mjs';

const SELF = fileURLToPath(import.meta.url);
const CANARY = 'owned IPC failure diagnostic must remain withheld';
const safeRefusal = error => error instanceof FundlessRefusal && !error.message.includes(CANARY);
const noticeTypes = new Set(['LISTENING', 'RESULT', 'LOSS', 'BEFORE_READY', 'LATE_SEND', 'ARM_ENTERED']);

function context(root) {
  return {
    schema: 'smirk-public-auth-live-binding-v1', root, rootIdentity: publicAuthFixtureIdentity(root),
    sourceSha256: '1'.repeat(64), assetsManifestSha256: '2'.repeat(64), gameSource: '/synthetic/game-source',
    deployment: { fleetCommit: '3'.repeat(40), planSha256: '4'.repeat(64), completionSha256: '5'.repeat(64) },
    backend: { source: '/synthetic/backend-source', binary: '/synthetic/backend-binary', sha256: '6'.repeat(64) },
    toolchain: { pgBin: '/synthetic/pg-bin', postgresSha256: '9'.repeat(64), chromium: '/synthetic/chromium', chromiumSha256: '7'.repeat(64), nodeSha256: '8'.repeat(64) },
    ports: { backend: 33001, proxy: 33002, debug: 33003, denied: 33004 }, addresses: ['1.1.1.1'],
    releaseZipSha256: RELEASE.zipSha256, candidateArtifactSha256: PUBLIC_AUTH.artifactSha256,
  };
}

function notices(stream) {
  const events = [], waiting = new Set();
  let buffer = '', total = 0, failed = false;
  const refuse = () => {
    failed = true;
    for (const item of waiting) item.reject(new Error('Owned IPC fixture notice refused.'));
    waiting.clear();
  };
  stream.on('error', refuse);
  stream.on('data', bytes => {
    total += bytes.length;
    if (failed || total > 8192) { refuse(); return; }
    buffer += bytes.toString('utf8');
    while (buffer.includes('\n')) {
      const at = buffer.indexOf('\n'), line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      let value;
      try { value = JSON.parse(line); } catch { refuse(); return; }
      if (!value || !noticeTypes.has(value.type) || Object.entries(value).some(([key, item]) =>
        key !== 'type' && (typeof item !== 'boolean' && !(Number.isInteger(item) && item >= 0 && item <= 64)))) { refuse(); return; }
      events.push(value);
      for (const item of waiting) if (item.type === value.type) { waiting.delete(item); item.resolve(value); }
    }
  });
  return {
    wait(type, timeout = 3500) {
      if (failed) return Promise.reject(new Error('Owned IPC fixture notice refused.'));
      const existing = events.find(value => value.type === type);
      if (existing) return Promise.resolve(existing);
      let timer, item;
      return new Promise((resolve, reject) => {
        item = { type, resolve, reject }; waiting.add(item);
        timer = setTimeout(() => { waiting.delete(item); reject(new Error('Owned IPC fixture notice timed out.')); }, timeout);
      }).finally(() => clearTimeout(timer));
    },
  };
}

function fixture(t) {
  const root = mkdtempSync('/private/tmp/smirk-fundless-'); chmodSync(root, 0o700);
  const children = new Set();
  t.after(async () => {
    // Reap the owned process, disconnect IPC and close our separate notice pipe.
    // ChildProcess.close alone also depends on stdio closure and is not a kill receipt.
    const within = async promise => {
      let timer;
      try { return await Promise.race([promise.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 1000); })]); }
      finally { clearTimeout(timer); }
    };
    for (const item of children) {
      if (!item.exitObserved()) item.child.kill('SIGTERM');
      if (!await within(item.exited)) {
        item.child.kill('SIGKILL');
        if (!await within(item.exited)) throw new Error('Owned IPC process cleanup unknown; private fixture retained.');
      }
      try { if (item.child.connected) item.child.disconnect(); } catch {}
      const pipe = item.child.stdio[4];
      const pipeClosed = pipe.closed ? Promise.resolve() : new Promise(resolve => pipe.once('close', resolve));
      pipe.destroy();
      if (!await within(pipeClosed) || item.child.connected || !item.exitObserved()) {
        throw new Error('Owned IPC resource cleanup unknown; private fixture retained.');
      }
    }
    rmSync(root, { recursive: true });
  });
  return {
    root, context: context(root),
    async launch(mode) {
      const child = fork(SELF, [], {
        execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc', 'pipe'],
        env: { PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root, SMIRK_OWNER_IPC_TEST_CHILD: mode },
      });
      let channelErrors = 0;
      child.on('error', () => { channelErrors++; });
      let exitObserved = false;
      const exited = new Promise(resolve => child.once('exit', () => { exitObserved = true; resolve(); }));
      const observed = notices(child.stdio[4]);
      const item = { child, exited, exitObserved: () => exitObserved, observed, channelErrors: () => channelErrors }; children.add(item);
      await observed.wait('LISTENING');
      return item;
    },
  };
}

async function childMain(mode) {
  const report = (type, fields = {}) => writeSync(4, JSON.stringify({ type, ...fields }) + '\n');
  let losses = 0, calls = 0;
  const loss = () => { losses++; report('LOSS', { losses, connected: process.connected }); };
  if (mode === 'raw-ready-barrier' || mode === 'raw-late-ready') {
    process.once('message', message => {
      const ready = () => process.send({ type: 'bootstrap-ready', bindingHash: message.bindingHash }, error => {
        if (mode === 'raw-late-ready') report('LATE_SEND', { refused: Boolean(error), connected: process.connected });
      });
      if (mode === 'raw-late-ready') setTimeout(ready, 2300);
      else { process.once('message', ready); report('BEFORE_READY'); }
    });
    report('LISTENING'); return;
  }
  const originalSend = process.send.bind(process);
  if (mode === 'child-ready-throws') process.send = (message, ...args) => {
    if (message?.type === 'bootstrap-ready') throw new Error(CANARY);
    return originalSend(message, ...args);
  };
  let revoked = false, armed = false, releaseArm;
  const accepting = acceptPublicAuthBootstrap('proxy', {
    READY: () => { calls++; return { ready: true }; },
    ARM: async () => {
      calls++;
      if (mode === 'concurrent') { report('ARM_ENTERED'); await new Promise(resolve => { releaseArm = resolve; }); }
      if (!revoked) armed = true;
      return { armed, revoked };
    },
    REVOKE: () => { calls++; revoked = true; armed = false; releaseArm?.(); return { revoked }; },
    CLOSE: () => { calls++; return { closed: true }; },
  }, loss);
  report('LISTENING');
  try {
    await accepting;
    report('RESULT', { accepted: true, connected: process.connected, losses, calls });
  } catch (error) {
    let retryRefused = false;
    try { await acceptPublicAuthBootstrap('proxy'); } catch (retryError) { retryRefused = safeRefusal(retryError); }
    report('RESULT', { accepted: false, connected: process.connected, losses, calls, safe: safeRefusal(error), retryRefused });
  }
}

if (process.env.SMIRK_OWNER_IPC_TEST_CHILD) {
  await childMain(process.env.SMIRK_OWNER_IPC_TEST_CHILD);
} else {
  test('actual owned IPC bootstrap and role-scoped RPC complete without invoking a public resource', { timeout: 8000 }, async t => {
    const f = fixture(t), owned = await f.launch('cooperative'); let losses = 0;
    const peer = await bindPublicAuthChild(owned.child, 'proxy', f.context, {}, () => { losses++; });
    assert.deepEqual(await peer.request('READY'), { ready: true });
    assert.equal(peer.bindingHash === publicAuthBinding(f.context), true);
    peer.assertLive(); peer.revoke(); peer.revoke();
    assert.equal(losses, 1); assert.equal(owned.child.connected, false);
    await assert.rejects(peer.request('READY'), safeRefusal);
  });

  test('child bootstrap send throw after peer creation rejects and revokes exactly once', { timeout: 8000 }, async t => {
    const f = fixture(t), owned = await f.launch('child-ready-throws');
    owned.child.send({ type: 'bootstrap', role: 'proxy', context: f.context, bindingHash: publicAuthBinding(f.context) });
    const result = await owned.observed.wait('RESULT');
    assert.deepEqual(result, { type: 'RESULT', accepted: false, connected: false, losses: 1, calls: 0, safe: true, retryRefused: true });
    assert.equal(owned.channelErrors(), 0);
  });

  test('malformed and deadline-late child bootstrap never acquire or regain a peer', { timeout: 10000 }, async t => {
    for (const late of [false, true]) {
      const f = fixture(t), owned = await f.launch('cooperative');
      if (!late) owned.child.send({ type: 'bootstrap', role: 'proxy', context: f.context, bindingHash: '0'.repeat(64), extra: true });
      const result = await owned.observed.wait('RESULT');
      assert.equal(result.accepted, false); assert.equal(result.connected, false);
      assert.equal(result.safe, true); assert.equal(result.retryRefused, true);
      assert.equal(result.losses, 1); assert.equal(result.calls, 0);
      if (late) {
        const refused = await new Promise(resolve => owned.child.send({ type: 'bootstrap', role: 'proxy', context: f.context,
          bindingHash: publicAuthBinding(f.context) }, error => resolve(Boolean(error))));
        assert.equal(refused, true);
      }
    }
  });

  test('parent rejects valid READY after real root custody replacement without an uncaught error', { timeout: 8000 }, async t => {
    const f = fixture(t), owned = await f.launch('raw-ready-barrier'); let losses = 0;
    const binding = bindPublicAuthChild(owned.child, 'proxy', f.context, {}, () => { losses++; });
    const refused = assert.rejects(binding, safeRefusal);
    await owned.observed.wait('BEFORE_READY');
    const held = f.root + '-held'; renameSync(f.root, held);
    try { owned.child.send({ continue: true }); await refused; }
    finally { renameSync(held, f.root); }
    assert.equal(losses, 1); assert.equal(owned.child.connected, false); assert.equal(owned.channelErrors(), 0);
  });

  test('parent late bootstrap callback revokes an already returned peer permanently', { timeout: 8000 }, async t => {
    const f = fixture(t), owned = await f.launch('cooperative'); let callback, losses = 0;
    const send = owned.child.send.bind(owned.child);
    owned.child.send = (message, done) => {
      if (message.type === 'bootstrap') { callback = done; return send(message, () => {}); }
      return send(message, done);
    };
    const peer = await bindPublicAuthChild(owned.child, 'proxy', f.context, {}, () => { losses++; });
    assert.equal(typeof callback, 'function'); callback(new Error(CANARY));
    assert.equal(losses, 1); assert.equal(owned.child.connected, false);
    assert.throws(peer.assertLive, safeRefusal); await assert.rejects(peer.request('READY'), safeRefusal);
  });

  test('parent bootstrap timeout burns admission before an actual late READY send', { timeout: 8000 }, async t => {
    const f = fixture(t), owned = await f.launch('raw-late-ready'); let losses = 0;
    await assert.rejects(bindPublicAuthChild(owned.child, 'proxy', f.context, {}, () => { losses++; }), safeRefusal);
    const late = await owned.observed.wait('LATE_SEND');
    assert.deepEqual(late, { type: 'LATE_SEND', refused: true, connected: false });
    assert.equal(losses, 1); assert.equal(owned.channelErrors(), 0);
  });

  test('RPC reply settlement cannot beat channel revocation before success continuation', { timeout: 8000 }, async t => {
    const f = fixture(t), owned = await f.launch('cooperative'); let losses = 0;
    const peer = await bindPublicAuthChild(owned.child, 'proxy', f.context, {}, () => { losses++; });
    owned.child.on('message', message => { if (message.type === 'reply') queueMicrotask(peer.revoke); });
    await assert.rejects(peer.request('READY'), safeRefusal);
    assert.equal(losses, 1); assert.throws(peer.assertLive, safeRefusal);
  });

  test('RPC post-settlement monotonic deadline rejects even before its timer callback', { timeout: 8000 }, async t => {
    const f = fixture(t), owned = await f.launch('cooperative'); let losses = 0, offset = 0;
    const peer = await bindPublicAuthChild(owned.child, 'proxy', f.context, {}, () => { losses++; });
    const descriptor = Object.getOwnPropertyDescriptor(performance, 'now'), now = performance.now.bind(performance);
    Object.defineProperty(performance, 'now', { configurable: true, value: () => now() + offset });
    try {
      owned.child.on('message', message => { if (message.type === 'reply') queueMicrotask(() => { offset = 10000; }); });
      await assert.rejects(peer.request('READY', {}, 1000), safeRefusal);
      assert.equal(losses, 1); assert.throws(peer.assertLive, safeRefusal);
    } finally {
      if (descriptor) Object.defineProperty(performance, 'now', descriptor); else delete performance.now;
    }
  });

  test('concurrent REVOKE is dispatched while ARM awaits, preserving the handler revocation', { timeout: 8000 }, async t => {
    const f = fixture(t), owned = await f.launch('concurrent');
    const peer = await bindPublicAuthChild(owned.child, 'proxy', f.context);
    const arm = peer.request('ARM');
    await owned.observed.wait('ARM_ENTERED');
    assert.deepEqual(await peer.request('REVOKE'), { revoked: true });
    assert.deepEqual(await arm, { armed: false, revoked: true });
    peer.assertLive(); peer.revoke();
  });

  test('wrong outbound direction and artifact mismatch refuse before dispatch and remain closed', { timeout: 8000 }, async t => {
    const f = fixture(t), owned = await f.launch('cooperative'); let sent = 0;
    const send = owned.child.send.bind(owned.child);
    owned.child.send = (...args) => { sent++; return send(...args); };
    await assert.rejects(bindPublicAuthChild(owned.child, 'proxy', { ...f.context, releaseZipSha256: '0'.repeat(64) }), safeRefusal);
    assert.equal(sent, 0);
    const peer = await bindPublicAuthChild(owned.child, 'proxy', f.context);
    await assert.rejects(peer.request('RUNTIME_RESULT'), safeRefusal);
    assert.equal(owned.child.connected, false); await assert.rejects(peer.request('READY'), safeRefusal);
  });
}
