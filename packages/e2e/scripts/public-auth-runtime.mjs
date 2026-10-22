/** Owned, loopback-only runtime for one parent-admitted public-auth worker. */
import { randomBytes, createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { constants as fsConstants, existsSync, lstatSync, fstatSync, mkdirSync, openSync, closeSync, readSync, readFileSync, realpathSync, unlinkSync, writeFileSync, fsyncSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_AUTH } from '../fixtures/public-auth-policy.mjs';
import { acceptPublicAuthBootstrap, publicAuthBinding } from '../fixtures/public-auth-owner-ipc.mjs';
import { createPublicAuthAdmission, publicAuthFixtureIdentity } from '../fixtures/public-auth-admission.mjs';
import { derivePublicAuthAssets } from '../fixtures/public-auth-assets.mjs';
import { publicAuthSourceProof, publicAuthPostgresProof } from '../fixtures/public-auth-source.mjs';
import { RELEASE, assertFundlessEnvironment, localEndpoint } from '../fixtures/fundless-release.mjs';
import { proveBuild } from '../fixtures/E-swaps-build.mjs';
import { assertNativeDenials, privateCommand } from '../fixtures/fundless-sandbox.mjs';
import { assertGameSource } from '../fixtures/fundless-game.mjs';
import { ownedProcesses } from '../fixtures/fundless-processes.mjs';
import { FundlessRefusal } from '../fixtures/fundless-error.mjs';

const SELF = fileURLToPath(import.meta.url);
const E2E = dirname(dirname(SELF));
const require = createRequire(import.meta.url);
const fail = () => { throw new FundlessRefusal('Owned public-auth runtime refused; private values and subprocess output withheld.'); };
const isSha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...fields].sort().join(',');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function fileSha256(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o022) !== 0 || stat.size < 1 || stat.size > 1024 * 1024 * 1024) fail();
  const fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.dev !== stat.dev || before.ino !== stat.ino || before.size !== stat.size) fail();
    const hash = createHash('sha256'), chunk = Buffer.allocUnsafe(1024 * 1024);
    let total = 0;
    for (;;) {
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (!count) break;
      total += count;
      if (total > 1024 * 1024 * 1024) fail();
      hash.update(chunk.subarray(0, count));
    }
    const afterFd = fstatSync(fd), afterPath = lstatSync(path);
    for (const key of ['dev', 'ino', 'uid', 'gid', 'mode', 'size', 'mtimeMs', 'ctimeMs']) {
      if (before[key] !== afterFd[key] || before[key] !== afterPath[key]) fail();
    }
    if (total !== before.size) fail();
    return hash.digest('hex');
  } finally { closeSync(fd); }
}

function assertExecutable(path, expectedSha = undefined) {
  if (typeof path !== 'string' || !path.startsWith('/')) fail();
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o111) === 0 || (stat.mode & 0o022) !== 0) fail();
  const hash = fileSha256(path);
  if (expectedSha !== undefined && (!isSha(expectedSha) || hash !== expectedSha)) fail();
  return hash;
}

function assertBackendSource(source) {
  const git = args => execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-C', source, ...args], {
    encoding: 'utf8', timeout: 10000, maxBuffer: 65536, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' },
  }).trim();
  try {
    const stat = lstatSync(source);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0 ||
        realpathSync(source) !== source || git(['rev-parse', 'HEAD']) !== RELEASE.backendSource ||
        git(['status', '--porcelain', '--untracked-files=all'])) fail();
    for (let at = source; ; at = dirname(at)) {
      if (existsSync(join(at, '.env'))) fail();
      if (dirname(at) === at) break;
    }
  } catch { fail(); }
}

function assertSourceBinding(context) {
  const proof = publicAuthSourceProof();
  if (proof.sha256 !== context.sourceSha256) fail();
}

function assertRuntimePins(context, root, ownedDirectories) {
  assertSourceBinding(context);
  assertBackendSource(context.backend.source);
  const backendHash = assertExecutable(context.backend.binary, context.backend.sha256);
  if (backendHash !== context.backend.sha256) fail();
  const nodeHash = assertExecutable(process.execPath, context.toolchain.nodeSha256);
  if (nodeHash !== context.toolchain.nodeSha256) fail();
  assertExecutable(context.toolchain.chromium, context.toolchain.chromiumSha256);
  const pgDir = lstatSync(context.toolchain.pgBin);
  if (!pgDir.isDirectory() || pgDir.isSymbolicLink() || realpathSync(context.toolchain.pgBin) !== context.toolchain.pgBin) fail();
  for (const name of ['initdb', 'pg_ctl', 'createdb', 'psql']) assertExecutable(join(context.toolchain.pgBin, name));
  if (publicAuthPostgresProof(context.toolchain.pgBin) !== context.toolchain.postgresSha256) fail();
  assertPrivateDirectoryIdentity(join(root, 'socket'), ownedDirectories.socket);
  assertPrivateDirectoryIdentity(join(root, 'extension'), ownedDirectories.extension);
  const source = assertGameSource(context.gameSource);
  const assets = derivePublicAuthAssets(context.gameSource);
  if (assets.candidate !== PUBLIC_AUTH.candidate || assets.manifestSha256 !== context.assetsManifestSha256 || source.source !== PUBLIC_AUTH.candidate) fail();
  const zipPath = join(root, 'release.zip');
  if (fileSha256(zipPath) !== RELEASE.zipSha256) fail();
  const build = proveBuild({ distDir: join(root, 'extension'), zipPath, expectZipSha256: RELEASE.zipSha256 });
  if (build.manifestVersion !== RELEASE.version || build.zip?.matchesDist !== true || build.zip.sha256 !== RELEASE.zipSha256) fail();
  assertPrivateDirectoryIdentity(join(root, 'extension'), ownedDirectories.extension);
  assertPrivateDirectoryIdentity(join(root, 'socket'), ownedDirectories.socket);
  return assets;
}

function privateDirectory(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o700 || realpathSync(path) !== path) fail();
  return { dev: stat.dev, ino: stat.ino, uid: stat.uid, gid: stat.gid, mode: stat.mode };
}

function assertPrivateDirectoryIdentity(path, expected) {
  const current = privateDirectory(path);
  if (!expected || ['dev', 'ino', 'uid', 'gid', 'mode'].some(key => current[key] !== expected[key])) fail();
  return current;
}

function assertRootIdentity(root, expected) {
  if (publicAuthFixtureIdentity(root) !== expected) fail();
}

function markCleanupUnknown(root, rootIdentity) {
  if (publicAuthFixtureIdentity(root) !== rootIdentity) fail();
  const path = join(root, 'cleanup-unknown');
  const bytes = Buffer.from('{"status":"cleanup-unknown"}\n');
  const fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0), 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1 || (stat.mode & 0o7777) !== 0o600 || stat.size !== bytes.length) fail();
  } finally { closeSync(fd); }
}

function writePrivateJson(path, value) {
  const bytes = Buffer.from(JSON.stringify(value));
  const fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0), 0o600);
  try {
    writeFileSync(fd, bytes);
  } finally { closeSync(fd); }
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || stat.nlink !== 1 || (stat.mode & 0o7777) !== 0o600 || stat.size !== bytes.length) fail();
}

async function boundedJson(url, { timeout = 5000, maxBytes = 32768 } = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
  if (!response.ok || !response.body) fail();
  const reader = response.body.getReader();
  let body = '', bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > maxBytes) fail();
      body += Buffer.from(next.value).toString('utf8');
    }
    return JSON.parse(body);
  } finally { try { await reader.cancel(); } catch { /* Preserve the primary refusal. */ } }
}

async function assertBackendCapabilities(backend) {
  const caps = await boundedJson(`${backend}/capabilities`);
  if (typeof caps.contract_version !== 'number' || caps.features?.nostr_native_auth !== true ||
      caps.registration?.payment_required !== false || caps.registration?.invite_required !== false ||
      ['btc', 'ltc', 'xmr', 'wow', 'grin'].some(asset => caps.chains?.[asset]?.enabled !== false)) fail();
}

function startOwned(command, args, { cwd, env, ipc = false } = {}) {
  const child = spawn(command, args, { cwd, env, detached: true, stdio: ipc ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore' });
  let tracker, trackingFailed = false, spawnFailed = false, leaderExit, ipcDisconnected = !ipc, resolveExit;
  const exited = new Promise(resolve => { resolveExit = resolve; });
  let resolveStarted, spawnTimer;
  const started = new Promise(resolve => { resolveStarted = resolve; spawnTimer = setTimeout(() => { spawnFailed = true; resolve(false); }, 2000); });
  const finishStart = value => { clearTimeout(spawnTimer); resolveStarted(value); };
  const finish = () => { if (leaderExit && ipcDisconnected) resolveExit(leaderExit); };
  // Failed spawn may have no PID and emits error asynchronously. Own every
  // observation before validating PID or attempting process-group tracking.
  child.once('disconnect', () => { ipcDisconnected = true; finish(); });
  child.once('exit', (code, signal) => { leaderExit = { code, signal }; finish(); });
  child.once('spawn', () => finishStart(true));
  child.once('error', () => {
    spawnFailed = true; finishStart(false);
    if (!child.pid) {
      leaderExit = { code: null, signal: 'spawn-error' };
      try { if (child.connected) child.disconnect(); } catch {}
      finish();
    }
  });
  if (Number.isInteger(child.pid) && child.pid > 1) {
    try { tracker = ownedProcesses(child.pid); } catch { trackingFailed = true; }
  }
  return { child, tracker, exited, started, get spawnFailed() { return spawnFailed || trackingFailed || !child.pid; },
    get absentChildProved() { return spawnFailed && !child.pid && ipcDisconnected; } };
}

async function waitForExit(entry, timeoutMs) {
  let timer;
  const result = await Promise.race([
    entry.exited,
    new Promise(resolve => { timer = setTimeout(() => resolve(undefined), timeoutMs); }),
  ]);
  clearTimeout(timer);
  if (result) return result;
  await terminateOwned(entry);
  fail();
}

async function terminateOwned(entry) {
  if (!entry) return;
  if (!entry.tracker) {
    if (entry.absentChildProved) return;
    if (entry.child.pid > 1) { try { process.kill(-entry.child.pid, 'SIGKILL'); } catch {} }
    const refusal = new FundlessRefusal('Owned child process-group or IPC cleanup is unknown.');
    refusal.ownedProcessesRemaining = true; throw refusal;
  }
  await entry.tracker.terminate(1500);
  let timer;
  try {
    const closed = await Promise.race([entry.exited.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 5500); })]);
    if (!closed) fail();
  } finally { clearTimeout(timer); }
  entry.tracker.discover();
}

function readPrivateJson(path, maxBytes) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || stat.nlink !== 1 ||
      (stat.mode & 0o7777) !== 0o600 || stat.size < 2 || stat.size > maxBytes || realpathSync(path) !== path) fail();
  const value = JSON.parse(readFileSync(path, 'utf8'));
  const after = lstatSync(path);
  for (const key of ['dev', 'ino', 'uid', 'gid', 'mode', 'size', 'mtimeMs', 'ctimeMs']) if (stat[key] !== after[key]) fail();
  return value;
}

function assertProvisional(value) {
  if (!exact(value, ['publicAuthPassed', 'continuityEqual', 'explicitPrompts', 'workerGuard', 'requestGuardPassed', 'expectedPublicAccountRetention', 'serverErasurePerformed']) ||
      value.publicAuthPassed !== true || value.continuityEqual !== true || value.explicitPrompts !== 7 ||
      value.requestGuardPassed !== true || value.expectedPublicAccountRetention !== true || value.serverErasurePerformed !== false ||
      !exact(value.workerGuard, ['workersGuarded', 'deniedRequests', 'guardedBeforeResume', 'resumedWorkers']) ||
      value.workerGuard.workersGuarded !== true || value.workerGuard.deniedRequests !== 1 ||
      !Number.isSafeInteger(value.workerGuard.guardedBeforeResume) || value.workerGuard.guardedBeforeResume < 1 ||
      !Number.isSafeInteger(value.workerGuard.resumedWorkers) || value.workerGuard.resumedWorkers < 1) fail();
}

function assertResultReply(value) {
  if (!exact(value, ['accepted']) || value.accepted !== true) fail();
}
function assertSimpleReply(value, key, expected = true) {
  if (!exact(value, [key]) || value[key] !== expected) fail();
}

async function runtime(context, parent, startGate, bindLifecycle) {
  if (!await startGate) fail();
  parent.assertLive();
  if (process.platform !== 'darwin') fail();
  assertFundlessEnvironment(process.env);
  if (context.sourceSha256 !== publicAuthSourceProof().sha256) fail();
  const rootIdentity = publicAuthFixtureIdentity(context.root);
  const rootStat = lstatSync(context.root);
  if (rootIdentity !== context.rootIdentity || rootStat.uid !== process.getuid?.() || (rootStat.mode & 0o7777) !== 0o700 || realpathSync(context.root) !== context.root) fail();
  for (const name of ['postgres', 'assets.json', 'public-auth-result.json', 'private-result.jsonl', 'test-results', 'cleanup-unknown']) {
    if (existsSync(join(context.root, name))) fail();
  }

  const sourcePeer = parent;
  let failedByParent = false, closeAcknowledged = false, resultAccepted = false, cliRegistered = false;
  let markCliRegistered, markResultAccepted;
  const cliRegistrationGate = new Promise(resolve => { markCliRegistered = resolve; });
  const resultAcceptanceGate = new Promise(resolve => { markResultAccepted = resolve; });
  let parentDisconnectedResolve;
  const parentDisconnected = new Promise(resolve => { parentDisconnectedResolve = resolve; });
  let admission, cli, pgMayRun = false, admissionClosed = false, cleanupPromise, cleanupError, inheritedCleanupUnknown = false;
  let backendEntry, cliEntry, startupSealed = false;
  const startupEffects = new Set();
  let armStarted = false, proxyArmed = false, proxyRevoked = false;
  const createdSocketIdentity = new Map();
  const parentRequest = async (command, payload) => {
    sourcePeer.assertLive();
    return sourcePeer.request(command, payload, 3000);
  };
  const requestArm = async () => {
    requireParentAlive();
    if (armStarted || proxyArmed || proxyRevoked) fail();
    armStarted = true;
    assertSourceBinding(context);
    const reply = await parentRequest('ARM', {});
    assertSimpleReply(reply, 'armed');
    requireParentAlive();
    proxyArmed = true;
  };
  const requestRevoke = async () => {
    if (proxyRevoked) return;
    proxyRevoked = true;
    const reply = await parentRequest('REVOKE', {});
    assertSimpleReply(reply, 'revoked');
  };

  const socketDirectory = join(context.root, 'socket');
  const socketIdentity = privateDirectory(socketDirectory);
  const extensionDirectory = join(context.root, 'extension');
  const extensionIdentity = privateDirectory(extensionDirectory);
  const postgresDirectory = join(context.root, 'postgres');
  let postgresIdentity, admissionSocketPath;
  const pgBin = context.toolchain.pgBin;
  const pgCtl = join(pgBin, 'pg_ctl');
  const env = { HOME: context.root, TMPDIR: context.root, MAC_CHROMIUM_TMPDIR: context.root,
    PATH: '/usr/bin:/bin:/opt/homebrew/bin', LANG: 'C', LC_ALL: 'C' };
  const dbEnv = { ...env, PGHOST: socketDirectory, PGUSER: 'fixture', PGDATABASE: 'fixture', PGPORT: '5432' };
  const assertPgCustody = () => {
    assertRootIdentity(context.root, context.rootIdentity);
    assertPrivateDirectoryIdentity(postgresDirectory, postgresIdentity);
    if (publicAuthPostgresProof(pgBin) !== context.toolchain.postgresSha256) fail();
  };

  const cleanup = () => {
    startupSealed = true;
    return cleanupPromise ??= Promise.resolve().then(async () => {
    const errors = [];
    let effectsDrained = true;
    if (startupEffects.size) {
      let timer;
      try {
        effectsDrained = await Promise.race([
          Promise.allSettled([...startupEffects]).then(() => true),
          new Promise(resolve => { timer = setTimeout(() => resolve(false), 30000); }),
        ]);
      } finally { clearTimeout(timer); }
      if (!effectsDrained) errors.push('startup-effects-unknown');
    }
    if (admission) {
      try {
        if (!admissionCompleted && !proxyRevoked && !failedByParent) await requestRevoke();
        if (!admissionCompleted) admission.revoke();
      } catch { errors.push('admission-revoke'); }
    }
    for (const entry of [cliEntry, backendEntry]) {
      try { await terminateOwned(entry); } catch { errors.push('owned-process-stop'); }
    }
    try {
      if (admission) { await admission.close(); admissionClosed = true; }
    } catch { errors.push('admission-listener-close'); }
    if (effectsDrained && pgMayRun) {
      try {
        assertPgCustody();
        await privateCommand(pgCtl, ['-D', postgresDirectory, '-m', 'fast', '-w', 'stop'], { env: dbEnv, timeout: 15000 });
        pgMayRun = false;
      }
      catch {
        try {
          assertPgCustody();
          await privateCommand(pgCtl, ['-D', postgresDirectory, '-m', 'immediate', '-w', 'stop'], { env: dbEnv, timeout: 15000 });
          pgMayRun = false;
        }
        catch { errors.push('postgres-stop'); }
      }
    }
    if (effectsDrained && !pgMayRun && postgresIdentity) {
      try {
        assertPgCustody();
        execFileSync(pgCtl, ['-D', postgresDirectory, 'status'], { env: dbEnv, timeout: 5000, stdio: 'ignore' });
        errors.push('postgres-still-running');
      } catch (error) {
        if (error.status !== 3) errors.push('postgres-status-unknown');
      }
    }
    if (!errors.length && admissionSocketPath) {
      try {
        assertRootIdentity(context.root, context.rootIdentity);
        assertPrivateDirectoryIdentity(socketDirectory, socketIdentity);
        assertPrivateDirectoryIdentity(extensionDirectory, extensionIdentity);
        const expected = createdSocketIdentity.get(admissionSocketPath);
        try {
          const stat = lstatSync(admissionSocketPath);
          if (expected && stat.isSocket() && stat.uid === process.getuid?.() && stat.dev === expected.dev && stat.ino === expected.ino && stat.nlink === 1) unlinkSync(admissionSocketPath);
          else errors.push('foreign-admission-socket');
        } catch (error) {
          if (error.code !== 'ENOENT' || !admissionClosed) errors.push('admission-socket-cleanup');
        }
      } catch { errors.push('admission-socket-custody'); }
    }
    if (postgresIdentity) {
      try { assertPgCustody(); }
      catch { errors.push('postgres-directory-custody'); }
    }
    if (inheritedCleanupUnknown) errors.push('inherited-owned-process-cleanup-unknown');
    if (errors.length) {
      try { markCleanupUnknown(context.root, context.rootIdentity); }
      catch { /* The outer owner also treats any existing marker as a retention signal. */ }
      throw new FundlessRefusal('Owned local runtime cleanup refused; private fixture retained.');
    }
    }).catch(error => { cleanupError = error; throw error; });
  };

  let admissionCompleted = false;
  const handleClose = async value => {
      if (!exact(value, [])) fail();
      if (!resultAccepted) {
        let timer;
        const accepted = await Promise.race([
          resultAcceptanceGate,
          new Promise(resolve => { timer = setTimeout(() => resolve(false), 1000); }),
        ]);
        clearTimeout(timer);
        if (!accepted || failedByParent) fail();
      }
      await cleanup();
      if (cleanupError) fail();
      closeAcknowledged = true;
      return { closed: true };
  };
  const onParentLoss = async () => {
    if (!closeAcknowledged || !resultAccepted) failedByParent = true;
    parentDisconnectedResolve();
    if (!closeAcknowledged) { try { await cleanup(); } catch { /* Retain the original channel loss as the failure. */ } }
  };
  bindLifecycle({ close: handleClose, onLoss: onParentLoss });

  const requireParentAlive = () => {
    if (failedByParent || startupSealed) fail();
    sourcePeer.assertLive();
  };
  const startupEffect = action => {
    requireParentAlive();
    // Register before invoking a resource producer. Its owned result must be
    // published before this promise settles, so cleanup cannot miss it.
    const pending = Promise.resolve().then(() => { requireParentAlive(); return action(); }).catch(error => {
      if (error?.ownedProcessesRemaining) inheritedCleanupUnknown = true;
      throw error;
    });
    startupEffects.add(pending);
    pending.then(() => startupEffects.delete(pending), () => startupEffects.delete(pending));
    return pending;
  };
  try {
    assertRuntimePins(context, context.root, { socket: socketIdentity, extension: extensionIdentity });
    await startupEffect(() => assertNativeDenials(context.ports.denied));
    requireParentAlive();
    mkdirSync(postgresDirectory, { mode: 0o700 });
    postgresIdentity = privateDirectory(postgresDirectory);
    const postgresRegistration = `${postgresIdentity.dev}:${postgresIdentity.ino}:${postgresIdentity.uid}:${postgresIdentity.gid}:${postgresIdentity.mode}`;
    assertRootIdentity(context.root, context.rootIdentity);
    assertPrivateDirectoryIdentity(postgresDirectory, postgresIdentity);
    const registeredPostgres = await parentRequest('PG_CREATED', { identity: postgresRegistration });
    assertSimpleReply(registeredPostgres, 'registered');
    requireParentAlive();
    const assets = derivePublicAuthAssets(context.gameSource);
    if (assets.manifestSha256 !== context.assetsManifestSha256) fail();
    writePrivateJson(join(context.root, 'assets.json'), assets.assets);
    const initdb = join(pgBin, 'initdb'), createdb = join(pgBin, 'createdb'), psql = join(pgBin, 'psql');
    assertPgCustody();
    await startupEffect(() => privateCommand(initdb, ['-D', postgresDirectory, '--auth-local=trust', '--auth-host=reject', '--no-locale', '--encoding=UTF8', '-U', 'fixture'], { env, timeout: 30000 }));
    requireParentAlive(); assertPgCustody();
    await startupEffect(() => {
      pgMayRun = true;
      return privateCommand(pgCtl, ['-D', postgresDirectory, '-o', `-k ${socketDirectory} -h '' -p 5432`, '-l', '/dev/null', '-w', 'start'], { env: dbEnv, timeout: 30000, managedDaemon: true });
    });
    requireParentAlive(); assertPgCustody();
    await startupEffect(() => privateCommand(createdb, ['fixture'], { env: dbEnv }));
    requireParentAlive();

    const backendUrl = `http://127.0.0.1:${context.ports.backend}/api/v1`;
    backendEntry = startOwned(context.backend.binary, [], { cwd: context.root, env: {
      ...env, ENVIRONMENT: 'development', SERVER_HOST: '127.0.0.1', SERVER_PORT: String(context.ports.backend),
      DATABASE_URL: `postgresql://fixture@localhost/fixture?host=${encodeURIComponent(socketDirectory)}&port=5432`,
      PUBLIC_API_URL: backendUrl, RUST_LOG: 'off', FEATURE_NOSTR_IDENTITY: 'true', REGISTRATION_REQUIRE_INVITE: 'false',
      REGISTRATION_REQUIRE_PAYMENT: 'false', FEATURE_POW: 'false', POW_REQUIRED: 'false',
      ...Object.fromEntries(['FEATURE_BTC', 'FEATURE_LTC', 'FEATURE_XMR', 'FEATURE_WOW', 'FEATURE_GRIN', 'FEATURE_PRICES',
        'FEATURE_TIPS', 'FEATURE_TARGETED_TIPS', 'FEATURE_GRIN_RELAY', 'RELAY_ENABLED', 'PREMIUM_ENABLED', 'FEED_ENABLED',
        'ADMIN_ENABLED', 'ERASURE_ENABLED', 'PUBLIC_LANDING_ENABLED', 'PUBLIC_STATS_ENABLED', 'SMIRK_SWAPS_THORCHAIN_ENABLED',
        'SWAPS_NONLOGS_ENABLED'].map(key => [key, 'false'])),
      ...Object.fromEntries(['JWT_SECRET', 'SEED_FINGERPRINT_PEPPER', 'REFRESH_TOKEN_PEPPER', 'IP_SALT'].map(key => [key, randomBytes(32).toString('hex')])),
    } });
    if (!await startupEffect(() => backendEntry.started) || backendEntry.spawnFailed) fail();
    requireParentAlive();
    let ready = false;
    for (let attempt = 0; attempt < 200; attempt++) {
      requireParentAlive();
      if (backendEntry.spawnFailed || backendEntry.child.exitCode !== null || backendEntry.child.signalCode !== null) fail();
      try { await startupEffect(() => assertBackendCapabilities(backendUrl)); ready = true; } catch { /* bounded loopback startup wait */ }
      requireParentAlive();
      if (ready) break;
      await pause(100);
    }
    if (!ready) fail();
    await startupEffect(() => assertNativeDenials(context.ports.denied));
    requireParentAlive();

    await startupEffect(async () => {
      admission = await createPublicAuthAdmission({ root: context.root, bindingHash: publicAuthBinding(context),
      proveWorker: async (pid, cliPid) => {
        await cliRegistrationGate;
        if (!cliRegistered || cliPid !== cli?.pid) fail();
        const reply = await parentRequest('PROVE_WORKER', { pid, cliPid });
        assertSimpleReply(reply, 'proved');
        return true;
      }, arm: requestArm, revoke: requestRevoke });
    // Attach after spawn but before the CLI can complete its global setup handoff.
    admissionSocketPath = join(context.root, 'socket', 'public-auth-admission.sock');
    const socketStat = lstatSync(admissionSocketPath);
    if (!socketStat.isSocket() || socketStat.uid !== process.getuid?.() || socketStat.nlink !== 1 || (socketStat.mode & 0o7777) !== 0o600) fail();
    createdSocketIdentity.set(admissionSocketPath, { dev: socketStat.dev, ino: socketStat.ino });
      // A late producer remains ours even if the parent sealed startup meanwhile.
      if (startupSealed) { admission.revoke(); await admission.close(); admissionClosed = true; }
    });
    requireParentAlive();

    const admissionEnvironment = admission.environment();
    const cliPath = require.resolve('@playwright/test/cli');
    const backendEndpoint = localEndpoint(backendUrl, '/api/v1');
    const proxyUrl = `http://127.0.0.1:${context.ports.proxy}`;
    const envCli = {
      ...env, ...admissionEnvironment,
      PUBLIC_AUTH_ROOT: context.root,
      PUBLIC_AUTH_BACKEND: backendEndpoint.url,
      PUBLIC_AUTH_PROXY: proxyUrl,
      PUBLIC_AUTH_CHROMIUM: context.toolchain.chromium,
      PUBLIC_AUTH_DEBUG_PORT: String(context.ports.debug),
      PUBLIC_AUTH_DENIED_PORT: String(context.ports.denied),
      PUBLIC_AUTH_GAME_SOURCE: context.gameSource,
      PUBLIC_AUTH_ASSETS_SHA256: context.assetsManifestSha256,
      E2E_PRIVATE_LOG: join(context.root, 'private-result.jsonl'),
      PLAYWRIGHT_NO_COPY_PROMPT: '1', E2E_MIN_EXECUTED: 'selected',
    };
    cliEntry = startOwned(process.execPath, [cliPath, 'test', '-c', join(E2E, 'public-auth.config.ts')], { cwd: context.root, env: envCli, ipc: true });
    cli = cliEntry.child;
    if (!await startupEffect(() => cliEntry.started) || cliEntry.spawnFailed) fail();
    requireParentAlive();
    admission.attachCLI(cli);
    const registered = await parentRequest('CLI_CREATED', { pid: cli.pid });
    assertSimpleReply(registered, 'registered');
    requireParentAlive();
    cliRegistered = true;
    markCliRegistered(true);
    const cliExit = await waitForExit(cliEntry, 330000);
    if (cliExit.code !== 0 || cliExit.signal !== null) fail();
    admission.assertComplete();
    admissionCompleted = true;
    requireParentAlive();

    assertRuntimePins(context, context.root, { socket: socketIdentity, extension: extensionIdentity });
    const result = readPrivateJson(join(context.root, 'public-auth-result.json'), 8192);
    assertProvisional(result);
    assertPgCustody();
    const identity = execFileSync(psql, ['-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t', '-c', 'SELECT count(*) = 1 FROM users'], {
      env: { ...dbEnv, PGOPTIONS: '-c statement_timeout=3000 -c lock_timeout=1000 -c default_transaction_read_only=on' },
      timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16,
    }).trim();
    if (identity !== 't') fail();
    await startupEffect(() => assertBackendCapabilities(backendUrl));
    requireParentAlive();
    assertRuntimePins(context, context.root, { socket: socketIdentity, extension: extensionIdentity });
    await cleanup();
    const summary = { status: 'passed', scope: 'owned-public-auth-runtime', identities: 1,
      publicAuthPassed: true, continuityEqual: true, explicitPrompts: 7, requestGuardPassed: true,
      expectedPublicAccountRetention: true, serverErasurePerformed: false, localCleanupComplete: true };
    const response = await parentRequest('RUNTIME_RESULT', summary);
    assertResultReply(response);
    resultAccepted = true;
    markResultAccepted(true);
    let closeTimer;
    try { await Promise.race([parentDisconnected, new Promise((_, reject) => { closeTimer = setTimeout(() => reject(new FundlessRefusal('Parent close handshake timed out.')), 12000); })]); }
    finally { clearTimeout(closeTimer); }
    if (!closeAcknowledged || failedByParent || cleanupError) fail();
  } catch (error) {
    if (error?.ownedProcessesRemaining) {
      inheritedCleanupUnknown = true;
      try { markCleanupUnknown(context.root, context.rootIdentity); } catch { /* The outer owner also requires a complete positive local-cleanup attestation. */ }
    }
    try { await cleanup(); } catch { /* Preserve refusal; root retains the private fixture. */ }
    const refusal = new FundlessRefusal('Owned public-auth runtime failed closed; private values and subprocess output withheld.');
    if (inheritedCleanupUnknown || cleanupError) refusal.ownedProcessesRemaining = true;
    throw refusal;
  }
}

async function main() {
  if (process.argv.slice(2).length !== 1 || process.argv[2] !== '--owned-public-auth-runtime') fail();
  let lifecycle = { close: async () => { fail(); }, onLoss: async () => {} };
  let started = false, parentLost = false;
  let startResolve;
  const startGate = new Promise(resolve => { startResolve = resolve; });
  const accepted = await acceptPublicAuthBootstrap('runtime', {
    START: value => {
      if (!exact(value, []) || started) {
        parentLost = true;
        if (!started) { started = true; startResolve(false); }
        fail();
      }
      started = true;
      startResolve(true);
      return { started: true };
    },
    CLOSE: value => lifecycle.close(value),
  }, async () => {
    parentLost = true;
    if (!started) { started = true; startResolve(false); }
    await lifecycle.onLoss();
  });
  if (parentLost) fail();
  try { await runtime(accepted.context, accepted.peer, startGate, value => { lifecycle = value; }); }
  catch (error) { accepted.peer.revoke(); throw error; }
}

if (process.argv[1] && realpathSync(process.argv[1]) === SELF) {
  main().catch(() => {
    process.stderr.write('Owned public-auth runtime refused; private values and subprocess output withheld.\n');
    process.exitCode = 1;
  });
}
