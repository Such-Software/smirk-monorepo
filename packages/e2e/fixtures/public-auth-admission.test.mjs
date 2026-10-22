/** Live setup-to-worker admission stays local, single-use, and revocable. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fork, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import * as fs from 'node:fs';
import fsDefault from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPublicAuthAdmission, assertPublicAuthSetupChannel } from './public-auth-admission.mjs';
import { startPublicAuthProxy } from './public-auth-proxy.mjs';
import { ownedProcesses } from './fundless-processes.mjs';
import { availablePort, sandboxProfile } from './fundless-sandbox.mjs';

const SELF = fileURLToPath(import.meta.url);
const E2E = dirname(dirname(SELF));
const REPO = dirname(dirname(E2E));
const HELPER = pathToFileURL(join(E2E, 'fixtures/public-auth-admission.mjs')).href;
const CLI = join(REPO, 'node_modules/@playwright/test/cli.js');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const randomHex = () => randomBytes(32).toString('hex');
const makeRoot = () => {
  const root = fs.mkdtempSync('/private/tmp/smirk-fundless-');
  fs.chmodSync(root, 0o700);
  fs.mkdirSync(join(root, 'socket'), { mode: 0o700 });
  fs.chmodSync(join(root, 'socket'), 0o700);
  return root;
};

function privateWrite(path, value) {
  fs.writeFileSync(path, value, { flag: 'wx', mode: 0o600 });
  fs.chmodSync(path, 0o600);
}

function nodeEnvironment(root, extra = {}) {
  return { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin:/opt/homebrew/bin', PUBLIC_AUTH_ROOT: root, ...extra };
}

function waitExit(child, timeoutMs = 20000) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('Owned admission child did not exit within its fixed deadline.')); }, timeoutMs);
    const cleanup = () => { clearTimeout(timer); child.removeListener('exit', finish); };
    const finish = () => { cleanup(); resolve(); };
    child.once('exit', finish);
  });
}

async function stopOwned(child, tracker) {
  if (child && child.exitCode === null && child.signalCode === null) await tracker.terminate(500);
  await waitExit(child, 5000);
}

async function listen(server, address, port) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, address, resolve); });
}

async function closeServer(server) {
  if (!server?.listening) return;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

function proxyHttp(port, url) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, method: 'GET', path: url }, response => {
      response.resume(); response.once('end', () => resolve(response.statusCode));
    });
    request.once('error', reject); request.end();
  });
}

function processParentIs(pid, parentPid) {
  const result = spawnSync('/bin/ps', ['-o', 'ppid=', '-p', String(pid)], {
    encoding: 'utf8', timeout: 2000, env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result.status !== 0 || result.error) return false;
  return Number(result.stdout.trim()) === parentPid;
}

function writePlaywrightFixture(root, { port, helper = HELPER, setupBody, workerBody }) {
  const setupPath = join(root, 'owned-setup.mjs');
  const workerPath = join(root, 'owned-worker.spec.mjs');
  const configPath = join(root, 'owned.config.mjs');
  privateWrite(setupPath, `import { claimPublicAuthSetup } from ${JSON.stringify(helper)};\nexport default async function globalSetup() {\n${setupBody}\n}\n`);
  privateWrite(workerPath, `import { test } from ${JSON.stringify(pathToFileURL(join(REPO, 'node_modules/@playwright/test/index.mjs')).href)};\nimport { claimPublicAuthWorker } from ${JSON.stringify(helper)};\ntest('owned admission worker', async () => {\n${workerBody}\n});\n`);
  privateWrite(configPath, `export default { testDir: ${JSON.stringify(root)}, testMatch: '**/owned-worker.spec.mjs', globalSetup: ${JSON.stringify(setupPath)}, outputDir: ${JSON.stringify(join(root, 'output'))}, reporter: 'dot', workers: 1, retries: 0, timeout: 10000 };\n`);
  return { setupPath, workerPath, configPath, port };
}

async function launchCli({ root, port, onArm = async () => {}, onRevoke = () => {}, proveWorker = processParentIs,
  setupBody = 'await claimPublicAuthSetup();', workerBody, replaceSocketDirectory }) {
  const bindingHash = createHash('sha256').update(randomBytes(32)).digest('hex');
  const fixture = writePlaywrightFixture(root, { port, setupBody, workerBody });
  const admission = await createPublicAuthAdmission({ root, bindingHash, proveWorker, arm: onArm, revoke: onRevoke });
  const issued = admission.environment();
  const profile = sandboxProfile([port], join(root, 'socket'));
  const child = fork(CLI, ['test', '--config', fixture.configPath], {
    cwd: E2E,
    detached: true,
    execPath: '/usr/bin/sandbox-exec',
    execArgv: ['-p', profile, process.execPath],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: nodeEnvironment(root, { ...issued, PUBLIC_AUTH_ROOT: root, PUBLIC_AUTH_LOOPBACK_PORT: String(port) }),
  });
  const tracker = ownedProcesses(child.pid);
  admission.attachCLI(child);
  if (replaceSocketDirectory) await replaceSocketDirectory(root);
  return { child, tracker, admission, fixture };
}

async function waitFor(predicate, timeoutMs = 3000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (predicate()) return true;
    await pause(10);
  }
  return false;
}

test('direct setup and fabricated socket files cannot claim live admission', async () => {
  const env = { PUBLIC_AUTH_SETUP_CAP: randomHex(), PUBLIC_AUTH_BINDING_SHA256: randomHex(),
    PUBLIC_AUTH_ADMISSION_SOCKET: '/private/tmp/smirk-fundless-A/socket/public-auth-admission.sock' };
  assert.throws(() => assertPublicAuthSetupChannel(env));

  const root = makeRoot(), socketPath = join(root, 'socket/public-auth-admission.sock');
  privateWrite(socketPath, 'not-a-socket');
  const worker = join(root, 'fabricated-worker.mjs');
  privateWrite(worker, `import { claimPublicAuthWorker } from ${JSON.stringify(HELPER)};\ntry { await claimPublicAuthWorker(); process.exitCode = 7; } catch { process.exitCode = 0; }\n`);
  const child = spawn(process.execPath, [worker], {
    detached: true, stdio: 'ignore', env: nodeEnvironment(root, { PUBLIC_AUTH_WORKER_CAP: randomHex(), PUBLIC_AUTH_BINDING_SHA256: randomHex(),
      PUBLIC_AUTH_ADMISSION_SOCKET: socketPath }),
  });
  const tracker = ownedProcesses(child.pid);
  try {
    await waitExit(child, 5000);
    assert.equal(child.exitCode, 0);
  } finally {
    await stopOwned(child, tracker);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a setup claim with a wrong one-use capability revokes the listener', async () => {
  const root = makeRoot(), bindingHash = randomHex();
  let revocations = 0, child;
  const admission = await createPublicAuthAdmission({ root, bindingHash, proveWorker: () => true,
    arm: () => {}, revoke: () => { revocations++; } });
  const issued = admission.environment();
  const script = join(root, 'wrong-claim.mjs');
  privateWrite(script, `process.send({ type: 'SETUP', cap: process.env.PUBLIC_AUTH_SETUP_CAP, bindingHash: process.env.PUBLIC_AUTH_BINDING_SHA256 });\nsetTimeout(() => process.exit(0), 2500);\n`);
  child = fork(script, [], { cwd: E2E, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: nodeEnvironment(root, { ...issued, PUBLIC_AUTH_ROOT: root, PUBLIC_AUTH_SETUP_CAP: randomHex() }) });
  const tracker = ownedProcesses(child.pid);
  try {
    admission.attachCLI(child);
    assert.equal(await waitFor(() => revocations > 0), true);
    child.kill('SIGTERM');
    await stopOwned(child, tracker);
  } finally {
    admission.revoke();
    try { await admission.close(); } catch {}
    await stopOwned(child, tracker);
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.ok(revocations > 0);
});

test('ARM owner callback is not dispatched after the monotonic deadline has elapsed', async t => {
  const root = makeRoot(), bindingHash = randomHex();
  let armCalls = 0, revocations = 0, workerProofs = 0, child;
  const admission = await createPublicAuthAdmission({ root, bindingHash,
    proveWorker: () => { workerProofs++; return true; },
    arm: () => { armCalls++; }, revoke: () => { revocations++; } });
  const issued = admission.environment(), script = join(root, 'deadline-worker.mjs');
  privateWrite(script, `import { claimPublicAuthSetup, claimPublicAuthWorker } from ${JSON.stringify(HELPER)};\nawait claimPublicAuthSetup();\nconst worker = await claimPublicAuthWorker();\nawait worker.arm();\nprocess.exitCode = 9;\n`);
  child = fork(script, [], { cwd: E2E, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: nodeEnvironment(root, { ...issued, PUBLIC_AUTH_ROOT: root }) });
  const tracker = ownedProcesses(child.pid);
  try {
    admission.attachCLI(child);
    const originalNow = globalThis.performance.now.bind(globalThis.performance);
    const clock = [100, 101, 102, 300, 2300];
    let clockReads = 0;
    t.mock.method(globalThis.performance, 'now', () => clockReads < clock.length ? clock[clockReads++] : originalNow());
    await waitExit(child, 5000);
    assert.equal(child.exitCode === 0, false);
    assert.equal(clockReads >= 5, true);
    assert.equal(workerProofs, 1);
    assert.equal(armCalls, 0);
    assert.equal(await waitFor(() => revocations > 0), true);
  } finally {
    t.mock.restoreAll();
    admission.revoke();
    try { await admission.close(); } catch {}
    await stopOwned(child, tracker);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('chmod success followed by listener identity refusal closes the owned socket', async t => {
  const root = makeRoot(), socketPath = join(root, 'socket/public-auth-admission.sock');
  const realChmod = fs.chmodSync, realLstat = fs.lstatSync;
  let chmodSucceeded = false;
  t.mock.method(fsDefault, 'chmodSync', function (path, mode, ...rest) {
    const result = realChmod.call(this, path, mode, ...rest);
    if (path === socketPath && mode === 0o600) chmodSucceeded = true;
    return result;
  });
  t.mock.method(fsDefault, 'lstatSync', function (path, ...args) {
    const value = realLstat.call(this, path, ...args);
    if (path === socketPath) {
      const forged = Object.create(value);
      forged.isSocket = () => false;
      return forged;
    }
    return value;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(createPublicAuthAdmission({ root, bindingHash: randomHex(), proveWorker: () => true, arm: () => {}, revoke: () => {} }));
    assert.equal(chmodSucceeded, true);
    const server = createNetServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
    await closeServer(server);
    assert.equal(fs.existsSync(socketPath), false);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('actual pinned Playwright CLI hands single-use setup authority to one contained worker', { skip: process.platform !== 'darwin' }, async () => {
  assert.equal(fs.existsSync(CLI), true);
  const root = makeRoot(), port = await availablePort();
  const backend = createHttpServer((request, response) => {
    if (request.url !== '/worker-canary') { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'content-type': 'text/plain' }); response.end('owned');
  });
  await listen(backend, '127.0.0.1', port);
  let launched, arms = 0, revocations = 0, workerProofs = 0;
  try {
    const workerBody = `
  const worker = await claimPublicAuthWorker();
  let replayRefused = false;
  try { await claimPublicAuthWorker(); } catch { replayRefused = true; }
  if (!replayRefused || process.env.PUBLIC_AUTH_SETUP_REPLAY_REFUSED !== '1') throw new Error('single-use handoff failed');
  worker.assertLive();
  const response = await fetch('http://127.0.0.1:' + process.env.PUBLIC_AUTH_LOOPBACK_PORT + '/worker-canary');
  if (response.status !== 200 || await response.text() !== 'owned') throw new Error('owned loopback probe failed');
  await worker.arm(); await worker.stop(); await worker.complete();`;
    launched = await launchCli({ root, port, proveWorker: (...args) => { workerProofs++; return processParentIs(...args); },
      onArm: () => { arms++; }, onRevoke: () => { revocations++; }, workerBody,
      setupBody: `await claimPublicAuthSetup();\ntry { await claimPublicAuthSetup(); process.env.PUBLIC_AUTH_SETUP_REPLAY_REFUSED = '0'; } catch { process.env.PUBLIC_AUTH_SETUP_REPLAY_REFUSED = '1'; }` });
    await waitExit(launched.child, 20000);
    let completion = null;
    try { completion = launched.admission.assertComplete(); } catch {}
    assert.deepEqual({ exit: launched.child.exitCode, signal: launched.child.signalCode, workerProofs, arms, revocations,
      complete: completion !== null }, { exit: 0, signal: null, workerProofs: 1, arms: 1, revocations: 1, complete: true });
    assert.deepEqual(completion, { liveSetupClaimed: true, soleWorkerClaimed: true, publicArmedOnce: true,
      publicRevokedBeforeCleanup: true, workerCompleted: true });
    assert.equal(arms, 1);
    assert.equal(revocations, 1);
    await launched.admission.close();
    await stopOwned(launched.child, launched.tracker);
  } finally {
    if (launched) {
      try { launched.admission.revoke(); } catch {}
      try { await launched.admission.close(); } catch {}
      await stopOwned(launched.child, launched.tracker);
    }
    await closeServer(backend);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('worker detects socket-directory replacement after claim and remains revoked after restoration', { skip: process.platform !== 'darwin' }, async () => {
  const root = makeRoot(), port = await availablePort();
  let revocations = 0;
  const backend = createHttpServer((_request, response) => { response.writeHead(200); response.end('owned'); });
  await listen(backend, '127.0.0.1', port);
  const launched = await launchCli({ root, port, workerBody: `
  const fs = await import('node:fs');
  const root = process.env.PUBLIC_AUTH_ROOT, socketDir = root + '/socket', held = root + '/socket-held';
  let losses = 0, replacementRefused = false, restorationRefused = false;
  const worker = await claimPublicAuthWorker({ onLoss: () => { losses++; } });
  worker.assertLive();
  fs.renameSync(socketDir, held); fs.mkdirSync(socketDir, { mode: 0o700 }); fs.chmodSync(socketDir, 0o700);
  try { worker.assertLive(); } catch { replacementRefused = true; }
  fs.rmdirSync(socketDir); fs.renameSync(held, socketDir);
  try { worker.assertLive(); } catch { restorationRefused = true; }
  if (!replacementRefused || !restorationRefused || losses !== 1) throw new Error('worker custody revocation failed');`,
    onArm: () => {}, onRevoke: () => { revocations++; } });
  try {
    await waitExit(launched.child, 10000);
    assert.equal(launched.child.exitCode, 0);
    assert.equal(await waitFor(() => revocations > 0), true);
    assert.throws(() => launched.admission.assertComplete());
  } finally {
    launched.admission.revoke();
    try { await launched.admission.close(); } catch {}
    await stopOwned(launched.child, launched.tracker);
    await closeServer(backend);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('delayed ARM cannot revive revoked local proxy after worker channel loss', { skip: process.platform !== 'darwin' }, async () => {
  const root = makeRoot(), backendPort = await availablePort(), proxyPort = await availablePort();
  let backendHits = 0;
  const backend = createHttpServer((_request, response) => { backendHits++; response.writeHead(200); response.end('owned'); });
  await listen(backend, '127.0.0.1', backendPort);
  let proxy, armStartedResolve, releaseArmResolve, launched;
  const armStarted = new Promise(resolve => { armStartedResolve = resolve; });
  const releaseArm = new Promise(resolve => { releaseArmResolve = resolve; });
  let stickyArmed = false;
  try {
    proxy = await startPublicAuthProxy({ port: proxyPort, backend: `http://127.0.0.1:${backendPort}/api/v1`,
      addresses: ['1.1.1.1'], armed: () => stickyArmed });
    const backendUrl = `http://127.0.0.1:${backendPort}/api/v1`;
    const positiveStatus = await proxyHttp(proxyPort, backendUrl + '/capabilities');
    const backendHitsBeforeRevoke = backendHits;
    assert.equal(positiveStatus, 200);
    launched = await launchCli({ root, port: backendPort,
      workerBody: `const worker = await claimPublicAuthWorker(); worker.assertLive(); await worker.arm();`,
      onArm: async () => { armStartedResolve(); await releaseArm; stickyArmed = true; },
      onRevoke: () => proxy.revoke() });
    const reachedArm = await Promise.race([armStarted.then(() => true), pause(5000).then(() => false)]);
    assert.deepEqual({ reachedArm, exit: launched.child.exitCode, signal: launched.child.signalCode }, { reachedArm: true, exit: null, signal: null });
    await stopOwned(launched.child, launched.tracker);
    assert.equal(await waitFor(() => proxy.revoked()), true);
    releaseArmResolve();
    await pause(50);
    assert.equal(stickyArmed, true);
    assert.equal(proxy.revoked(), true);

    const refusedStatus = await proxyHttp(proxyPort, backendUrl + '/capabilities');
    assert.equal(refusedStatus, 403);
    assert.equal(backendHitsBeforeRevoke, 1);
    assert.equal(backendHits, backendHitsBeforeRevoke);
    assert.equal(proxy.counts.publicTlsTunnels, 0);
    assert.equal(proxy.counts.refusedRequests, 1);
  } finally {
    releaseArmResolve?.();
    if (launched) {
      launched.admission.revoke();
      try { await launched.admission.close(); } catch {}
      await stopOwned(launched.child, launched.tracker);
    }
    await proxy?.close();
    await closeServer(backend);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
