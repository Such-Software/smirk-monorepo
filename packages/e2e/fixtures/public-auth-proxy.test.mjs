import assert from 'node:assert/strict';
import test from 'node:test';
import { request, createServer } from 'node:http';
import http from 'node:http';
import { fork } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { bindPublicAuthChild } from './public-auth-owner-ipc.mjs';
import { publicAuthFixtureIdentity } from './public-auth-admission.mjs';
import { PUBLIC_AUTH } from './public-auth-policy.mjs';
import { RELEASE } from './fundless-release.mjs';
import { FundlessRefusal } from './fundless-error.mjs';
import { startPublicAuthProxy } from './public-auth-proxy.mjs';
import { availablePort } from './fundless-sandbox.mjs';

// Owned loopback fixtures only. CONNECT remains closed, so tests never reach public addresses.
const through = (port, path, method = 'GET') => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path, method }, response => {
    response.resume(); response.once('end', () => resolve(response.statusCode));
  });
  req.on('connect', response => resolve(response.statusCode)); req.once('error', reject); req.end();
});

test('public proxy is closed until worker readiness and refuses alternate authorities and money routes', async () => {
  const local = createServer((_request, response) => response.end('{}'));
  await new Promise(resolve => local.listen(0, '127.0.0.1', resolve));
  const backend = `http://127.0.0.1:${local.address().port}/api/v1`;
  const port = await availablePort();
  const proxy = await startPublicAuthProxy({ port, backend, addresses: ['8.8.8.8'] });
  try {
    assert.equal(await through(port, backend + '/capabilities'), 200);
    for (const [path, method] of [[backend + '/send', 'POST'], ['https://play.wowne.ro/health/ready', 'GET'],
      ['play.wowne.ro:443', 'CONNECT'], ['play.wowne.ro:80', 'CONNECT'], ['other.example:443', 'CONNECT']]) {
      assert.equal(await through(port, path, method), 403);
    }
    assert.equal(proxy.counts.publicTlsTunnels, 0);
  } finally { await proxy.close(); await new Promise(resolve => local.close(resolve)); }
});


test('revocation drains owned local connections and cannot be reversed by a later arm', async () => {
  let reached;
  const observed = new Promise(resolve => { reached = resolve; });
  const local = createServer((_request, _response) => { reached(); });
  await new Promise(resolve => local.listen(0, '127.0.0.1', resolve));
  const backend = `http://127.0.0.1:${local.address().port}/api/v1`;
  const port = await availablePort();
  let armed = false;
  const proxy = await startPublicAuthProxy({ port, backend, addresses: ['8.8.8.8'], armed: () => armed });
  const pending = through(port, backend + '/capabilities').then(() => false, () => true);
  try {
    await observed;
    proxy.revoke(); armed = true;
    assert.equal(await pending, true);
    assert.equal(proxy.revoked(), true);
    assert.equal(await through(port, 'play.wowne.ro:443', 'CONNECT'), 403);
    assert.equal(proxy.counts.publicTlsTunnels, 0);
    assert.equal(await through(port, backend + '/capabilities'), 403);
  } finally {
    await proxy.close(); local.closeAllConnections(); await new Promise(resolve => local.close(resolve));
  }
});

const nativeRequest = http.request;
const proxyCLI = fileURLToPath(new URL('./public-auth-proxy.mjs', import.meta.url));
const refused = error => error instanceof FundlessRefusal;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function within(promise, timeout = 3000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Owned local proxy fixture deadline refused.')), timeout);
    })]);
  } finally { clearTimeout(timer); }
}
const closeLocal = server => new Promise((resolve, reject) => {
  server.closeAllConnections();
  server.close(error => error ? reject(error) : resolve());
});
const closedSocket = socket => socket.closed ? Promise.resolve() : new Promise(resolve => socket.once('close', resolve));

// The child preload only delays its own HTTP listener. Separate pipes contain
// fixed readiness notices and one release byte, never the IPC binding/context.
const heldListen = `
import http from 'node:http';
import { createReadStream, writeSync } from 'node:fs';
const listen = http.Server.prototype.listen;
let held, released = false;
const notice = value => writeSync(4, value + '\\n');
http.Server.prototype.listen = function (...args) {
  if (held) throw new Error('Owned listener fixture reused');
  held = () => { listen.apply(this, args); notice('RELEASED'); };
  notice('HELD');
  if (released) held();
  return this;
};
process.on('message', value => { if (value?.type === 'request' && value.command === 'READY') notice('READY_SEEN'); });
const input = createReadStream(null, { fd: 5 });
input.once('data', bytes => {
  input.destroy();
  if (bytes.length !== 1 || bytes[0] !== 1) throw new Error('Owned listener fixture release refused');
  released = true; if (held) held();
});
`;

function controlNotices(stream) {
  const seen = new Set(), pending = new Map(); let raw = '', bytes = 0;
  stream.on('data', chunk => {
    bytes += chunk.length;
    if (bytes > 256) { stream.destroy(); return; }
    raw += chunk.toString('utf8');
    while (raw.includes('\n')) {
      const at = raw.indexOf('\n'), value = raw.slice(0, at); raw = raw.slice(at + 1);
      if (!['HELD', 'READY_SEEN', 'RELEASED'].includes(value)) { stream.destroy(); return; }
      seen.add(value); pending.get(value)?.(); pending.delete(value);
    }
  });
  return value => seen.has(value) ? Promise.resolve() : within(new Promise(resolve => pending.set(value, resolve)));
}

async function ownedCLI(t, { holdListen = false } = {}) {
  const root = mkdtempSync('/private/tmp/smirk-fundless-'); chmodSync(root, 0o700);
  let child, peer, exited, exitObserved = false;
  const local = createServer((_request, response) => { backendHits++; response.end('{}'); });
  let backendHits = 0;
  t.after(async () => {
    peer?.revoke();
    if (child) {
      if (!exitObserved) child.kill('SIGTERM');
      try { await within(exited, 1000); }
      catch { child.kill('SIGKILL'); await within(exited, 1000); }
      try { if (child.connected) child.disconnect(); } catch {}
      for (const pipe of child.stdio.slice(4)) {
        if (!pipe) continue;
        const done = closedSocket(pipe); pipe.destroy(); await within(done, 1000);
      }
      if (!exitObserved || child.connected) throw new Error('Owned proxy CLI cleanup unknown; fixture retained.');
    }
    await closeLocal(local);
    rmSync(root, { recursive: true });
  });
  await new Promise((resolve, reject) => { local.once('error', reject); local.listen(0, '127.0.0.1', resolve); });
  const ports = { backend: local.address().port };
  for (const name of ['proxy', 'debug', 'denied']) {
    do { ports[name] = await availablePort(); } while (Object.entries(ports).some(([key, value]) => key !== name && value === ports[name]));
  }
  const context = {
    schema: 'smirk-public-auth-live-binding-v1', root, rootIdentity: publicAuthFixtureIdentity(root),
    sourceSha256: '1'.repeat(64), assetsManifestSha256: '2'.repeat(64), gameSource: '/synthetic/game-source',
    deployment: { fleetCommit: '3'.repeat(40), planSha256: '4'.repeat(64), completionSha256: '5'.repeat(64) },
    backend: { source: '/synthetic/backend-source', binary: '/synthetic/backend-binary', sha256: '6'.repeat(64) },
    toolchain: { pgBin: '/synthetic/pg-bin', postgresSha256: '9'.repeat(64), chromium: '/synthetic/chromium',
      chromiumSha256: '7'.repeat(64), nodeSha256: '8'.repeat(64) },
    ports, addresses: ['1.1.1.1'], releaseZipSha256: RELEASE.zipSha256, candidateArtifactSha256: PUBLIC_AUTH.artifactSha256,
  };
  child = fork(proxyCLI, ['--owned-public-auth-proxy'], {
    execArgv: holdListen ? ['--import', 'data:text/javascript,' + encodeURIComponent(heldListen)] : [],
    stdio: holdListen ? ['ignore', 'ignore', 'ignore', 'ipc', 'pipe', 'pipe'] : ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root },
  });
  child.on('error', () => {});
  exited = new Promise(resolve => child.once('exit', () => { exitObserved = true; resolve(); }));
  const notice = holdListen ? controlNotices(child.stdio[4]) : undefined;
  peer = await bindPublicAuthChild(child, 'proxy', context);
  return { child, peer, ports, notice, backend: `http://127.0.0.1:${ports.backend}/api/v1`, hits: () => backendHits,
    release: () => child.stdio[5].end(Buffer.from([1])), exit: () => within(exited) };
}

async function assertClosedPort(port) {
  const result = await within(new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolve(false); });
    socket.once('error', error => { socket.destroy(); resolve(error.code === 'ECONNREFUSED'); });
    socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
  }));
  assert.equal(result, true);
}

async function closeHealthyCLI(f) {
  const reply = await f.peer.request('CLOSE');
  assert.equal(reply.closed, true);
  assert.equal(reply.counts.publicTlsTunnels, 0);
  await assertClosedPort(f.ports.proxy);
  f.peer.revoke(); await f.exit();
  assert.equal(f.child.exitCode, 0); assert.equal(f.child.signalCode, null);
}

test('actual proxy CLI READY waits real listener startup; CLOSE drains before ACK and exits zero', { timeout: 10000 }, async t => {
  const f = await ownedCLI(t, { holdListen: true });
  await f.notice('HELD');
  let readyReturned = false;
  const ready = f.peer.request('READY').then(value => { readyReturned = true; return value; });
  ready.catch(() => {});
  await f.notice('READY_SEEN'); await pause(20);
  assert.equal(readyReturned, false);
  f.release();
  assert.deepEqual(await ready, { ready: true });
  assert.equal(await through(f.ports.proxy, f.backend + '/capabilities'), 200);
  assert.equal(f.hits(), 1);
  assert.deepEqual(await f.peer.request('ARM'), { armed: true });
  await closeHealthyCLI(f);
});

test('actual proxy CLI duplicate ARM refuses, revokes and closes its owned listener', { timeout: 10000 }, async t => {
  const f = await ownedCLI(t);
  await f.peer.request('READY'); await f.peer.request('ARM');
  assert.equal(await through(f.ports.proxy, f.backend + '/capabilities'), 200);
  const before = f.hits();
  await assert.rejects(f.peer.request('ARM'), refused);
  await f.exit(); assert.notEqual(f.child.exitCode, 0);
  await assertClosedPort(f.ports.proxy); assert.equal(f.hits(), before);
  await assert.rejects(f.peer.request('READY'), refused);
});

test('actual proxy CLI REVOKE stays closed to late ARM and creates no later backend request', { timeout: 10000 }, async t => {
  const f = await ownedCLI(t);
  await f.peer.request('READY'); await f.peer.request('ARM');
  assert.equal(await through(f.ports.proxy, f.backend + '/capabilities'), 200);
  const before = f.hits();
  assert.deepEqual(await f.peer.request('REVOKE'), { revoked: true });
  await assert.rejects(f.peer.request('ARM'), refused);
  await f.exit(); await assertClosedPort(f.ports.proxy); assert.equal(f.hits(), before);
});

test('owner channel loss during pending listen cannot leave a late active proxy server', { timeout: 10000 }, async t => {
  const f = await ownedCLI(t, { holdListen: true });
  await f.notice('HELD'); f.peer.revoke(); f.release();
  await f.exit(); assert.notEqual(f.child.exitCode, 0);
  await assertClosedPort(f.ports.proxy); assert.equal(f.hits(), 0);
});

for (const boundary of ['REVOKE', 'CLOSE']) {
  test(`late assigned local upstream socket is destroyed after ${boundary}`, { timeout: 10000 }, async () => {
    let hits = 0, proxy, lateSocket, pending, heldRequest;
    const local = createServer((_request, response) => { hits++; response.end('{}'); });
    const peers = new Set(); let resolveDrained;
    local.on('connection', socket => { peers.add(socket); socket.once('close', () => { peers.delete(socket); if (!peers.size) resolveDrained?.(); }); });
    await new Promise(resolve => local.listen(0, '127.0.0.1', resolve));
    const backend = `http://127.0.0.1:${local.address().port}/api/v1`, port = await availablePort();
    let assigned;
    const held = new Promise(resolve => { assigned = resolve; });
    try {
      proxy = await startPublicAuthProxy({ port, backend, addresses: ['1.1.1.1'] });
      assert.equal(await through(port, backend + '/capabilities'), 200);
      assert.equal(hits, 1);
      http.request = function (target, options, callback) {
        if (target instanceof URL && target.href === backend + '/capabilities') {
          // A real ClientRequest waits for its agent assignment. No upstream socket
          // exists until we explicitly deliver the owned late local socket below.
          const agent = { protocol: 'http:', defaultPort: 80, addRequest(value) { heldRequest = value; assigned(); } };
          return nativeRequest(target, { ...options, agent }, callback);
        }
        return nativeRequest.apply(this, arguments);
      };
      syncBuiltinESMExports();
      pending = through(port, backend + '/capabilities').then(() => false, () => true);
      await within(held);
      if (boundary === 'CLOSE') await proxy.close(); else proxy.revoke();
      assert.equal(await within(pending), true);
      assert.equal(heldRequest.destroyed, true);
      const accepted = new Promise(resolve => local.once('connection', resolve));
      lateSocket = createConnection({ host: '127.0.0.1', port: local.address().port });
      lateSocket.on('error', () => {});
      await within(Promise.all([accepted, new Promise(resolve => lateSocket.once('connect', resolve))]));
      const gone = closedSocket(lateSocket);
      // Exercise the production listener with a real socket notification arriving
      // after revocation. Agent cancellation alone cannot satisfy this assertion.
      heldRequest.emit('socket', lateSocket);
      assert.equal(lateSocket.destroyed, true);
      await within(gone); assert.equal(hits, 1); assert.equal(proxy.revoked(), true);
      await within(new Promise(resolve => { resolveDrained = resolve; if (!peers.size) resolve(); }));
      assert.equal(await new Promise((resolve, reject) => local.getConnections((error, count) => error ? reject(error) : resolve(count))), 0);
    } finally {
      http.request = nativeRequest; syncBuiltinESMExports();
      lateSocket?.destroy(); heldRequest?.destroy();
      await proxy?.close(); await closeLocal(local);
      if (pending) await within(pending);
    }
  });
}
