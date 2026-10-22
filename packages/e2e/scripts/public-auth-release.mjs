/** Explicit fixed-origin auth acceptance. Financial requests remain refused. */
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { Resolver } from 'node:dns/promises';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE, assertFundlessEnvironment, backendBuildTarget, backendBinaryProof, proveRelease } from '../fixtures/fundless-release.mjs';
import { availablePort, privateCommand, proveSandbox, sandboxProfile } from '../fixtures/fundless-sandbox.mjs';
import { ownedProcesses } from '../fixtures/fundless-processes.mjs';
import { PUBLIC_AUTH, requirePublicAuthArm, admitPublicAddresses, publicProxySandbox } from '../fixtures/public-auth-policy.mjs';
import { derivePublicAuthAssets } from '../fixtures/public-auth-assets.mjs';
import { publicAuthSourceProof, publicAuthPostgresProof } from '../fixtures/public-auth-source.mjs';
import { publicAuthFixtureIdentity } from '../fixtures/public-auth-admission.mjs';
import { bindPublicAuthChild, publicAuthBinding } from '../fixtures/public-auth-owner-ipc.mjs';
import { FundlessRefusal, privateFailureReason } from '../fixtures/fundless-error.mjs';

const SELF = fileURLToPath(import.meta.url), E2E = dirname(dirname(SELF));
const require = createRequire(import.meta.url);
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...fields].sort().join(',');
const fail = (reason = 'Public auth owned lifecycle contract differs.') => { throw new FundlessRefusal(reason + ' Private values withheld.'); };
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const positive = (value, field) => { if (!exact(value, [field]) || value[field] !== true) fail('Owned child acknowledgment is missing or differs.'); };
const empty = value => { if (!exact(value, [])) fail('Owned child command contains unexpected fields.'); };
const digest = file => {
  const info = lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o022) || ![0, process.getuid?.()].includes(info.uid)) fail('Admitted executable file custody differs.');
  return createHash('sha256').update(readFileSync(file)).digest('hex');
};
const canonicalDirectory = value => {
  if (typeof value !== 'string' || !value.startsWith('/') || realpathSync(value) !== value || !lstatSync(value).isDirectory()) fail('Admitted tool or source directory is not canonical.');
  return value;
};
function assertBackend(source) {
  canonicalDirectory(source);
  const git = args => execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-C', source, ...args], {
    env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (git(['rev-parse', 'HEAD']) !== RELEASE.backendSource || git(['status', '--porcelain', '--untracked-files=all'])) fail('Backend source is dirty or differs from its reviewed commit.');
  for (let directory = source; ; directory = dirname(directory)) {
    if (existsSync(join(directory, '.env'))) fail('Backend source or an ancestor contains dotenv input.');
    if (dirname(directory) === directory) break;
  }
}
function privateJson(file) {
  const parent = lstatSync(dirname(file)), before = lstatSync(file);
  if (realpathSync(file) !== file || !parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o777) !== 0o700 ||
      !before.isFile() || before.isSymbolicLink() || before.uid !== process.getuid?.() || before.nlink !== 1 ||
      ![0o400, 0o600].includes(before.mode & 0o777) || before.size > 2 * 1024 * 1024) fail('Retained controller plan custody or byte limit differs.');
  return JSON.parse(readFileSync(file, 'utf8'));
}
function privateDirectoryIdentity(path) {
  const value = lstatSync(path);
  if (!value.isDirectory() || value.isSymbolicLink() || value.uid !== process.getuid?.() || (value.mode & 0o7777) !== 0o700 || realpathSync(path) !== path) fail('Private fixture directory custody differs.');
  return `${value.dev}:${value.ino}:${value.uid}:${value.gid}:${value.mode}`;
}
async function input() {
  const chunks = []; let length = 0;
  for await (const chunk of process.stdin) { length += chunk.length; if (length > 16384) fail('Public auth input exceeds its byte limit.'); chunks.push(chunk); }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!exact(value, ['sourceSha256', 'releaseZip', 'backendSource', 'pgBin', 'gameSource', 'fleetSource', 'deploymentPlan', 'completion', 'planSha256', 'completionSha256', 'fleetCommit']) ||
      !['sourceSha256', 'planSha256', 'completionSha256'].every(key => sha(value[key])) || !/^[0-9a-f]{40}$/.test(value.fleetCommit) ||
      !['releaseZip', 'backendSource', 'pgBin', 'gameSource', 'fleetSource', 'deploymentPlan', 'completion'].every(key => typeof value[key] === 'string' && value[key].startsWith('/') && !value[key].includes('\0'))) fail('Public auth input fields or fixed digest shapes differ.');
  return value;
}
function processStamp(pid, expectedParent) {
  if (!Number.isInteger(pid) || pid <= 1) fail('Owned child PID is invalid.');
  const raw = execFileSync('/bin/ps', ['-o', 'ppid=,lstart=', '-p', String(pid)], {
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' }, encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  const match = /^(\d+)\s+([A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d\d:\d\d:\d\d \d{4})$/.exec(raw);
  if (!match || Number(match[1]) !== expectedParent) fail('Owned worker ancestry is absent or differs.');
  process.kill(pid, 0);
  return createHash('sha256').update(raw).digest('hex');
}
const runtimeFields = ['status', 'scope', 'identities', 'publicAuthPassed', 'continuityEqual', 'explicitPrompts', 'requestGuardPassed', 'expectedPublicAccountRetention', 'serverErasurePerformed', 'localCleanupComplete'];
function runtimeProof(value) {
  if (!exact(value, runtimeFields) || value.status !== 'passed' || value.scope !== 'owned-public-auth-runtime' || value.identities !== 1 || value.explicitPrompts !== 7 ||
      value.serverErasurePerformed !== false || !['publicAuthPassed', 'continuityEqual', 'requestGuardPassed', 'expectedPublicAccountRetention', 'localCleanupComplete'].every(key => value[key] === true)) fail('Runtime completion evidence is missing or differs.');
  return value;
}
function ownedChild(profile, script, flag, root, onUnexpected) {
  const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, process.execPath, script, flag], {
    cwd: root, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { HOME: root, TMPDIR: root, MAC_CHROMIUM_TMPDIR: root, PATH: '/opt/homebrew/bin:/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
  });
  let tracker, expected = false, trackingFailed = false, draining;
  const monitor = setInterval(() => { try { tracker?.discover(); } catch { trackingFailed = true; onUnexpected(); } }, 100);
  let leaderExit, ipcDisconnected = false, resolveExit;
  const exited = new Promise(resolve => { resolveExit = resolve; });
  const finishExit = () => { if (leaderExit && ipcDisconnected) resolveExit(leaderExit); };
  child.once('disconnect', () => { ipcDisconnected = true; finishExit(); });
  child.once('error', () => {
    if (!child.pid) { leaderExit = { code: null, signal: 'spawn-error' }; try { if (child.connected) child.disconnect(); } catch {} finishExit(); }
    if (!expected) onUnexpected();
  });
  child.once('exit', (code, signal) => {
    clearInterval(monitor); leaderExit = { code, signal };
    if (!expected || code !== 0 || signal) onUnexpected(); finishExit();
  });
  try { if (child.pid) tracker = ownedProcesses(child.pid); } catch { trackingFailed = true; onUnexpected(); }
  return { child, exited, expected: () => { expected = true; }, drain() { return draining ??= (async () => {
    clearInterval(monitor);
    if (!tracker) {
      if (!child.pid && leaderExit?.signal === 'spawn-error' && ipcDisconnected) return;
      if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
      fail('Owned child process-group or IPC cleanup is unknown.');
    }
    await tracker.terminate(); await bounded(exited, 5000); if (trackingFailed) fail();
  })(); } };
}
async function bounded(promise, ms) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new FundlessRefusal('Owned public auth deadline expired; private details withheld.')), ms); })]); }
  finally { clearTimeout(timer); }
}
async function fixedPublicAddresses() {
  const deadline = performance.now() + 3000, resolvers = [], queries = [];
  let timer, agreed, primary;
  const expired = () => new FundlessRefusal('Fixed public DNS resolution deadline expired; private answers withheld.');
  const requireTime = () => { if (performance.now() >= deadline) throw expired(); };
  const deadlineFailure = new Promise((_, reject) => {
    timer = setTimeout(() => reject(expired()), Math.max(0, deadline - performance.now()));
  });
  deadlineFailure.catch(() => {});
  try {
    // Independent fixed peers bypass workstation split DNS without adopting its answers.
    for (const server of ['1.1.1.1', '8.8.8.8']) {
      requireTime();
      const resolver = new Resolver({ timeout: 3000, tries: 1 }); resolvers.push(resolver);
      resolver.setServers([server]);
    }
    for (const resolver of resolvers) {
      const query = (async () => {
        requireTime();
        const raw = await resolver.resolve4(PUBLIC_AUTH.host);
        requireTime();
        return admitPublicAddresses(Array.isArray(raw) && raw.length <= 16 ? raw.map(address => ({ family: 4, address })) : null).sort();
      })();
      query.catch(() => {}); queries.push(query);
    }
    requireTime();
    const answers = await Promise.race([Promise.all(queries), deadlineFailure]);
    requireTime();
    if (JSON.stringify(answers[0]) !== JSON.stringify(answers[1])) throw new FundlessRefusal('Fixed public DNS peers disagree; private answers withheld.');
    agreed = answers[0];
  } catch (error) {
    primary = error instanceof FundlessRefusal ? error : new FundlessRefusal('Fixed public DNS resolution unavailable; private answers withheld.');
  } finally {
    let cancellationFailed = false;
    for (const resolver of resolvers) { try { resolver.cancel(); } catch { cancellationFailed = true; } }
    // Observe every started query; a nonsettling cancellation cannot strand cleanup.
    try { await Promise.race([Promise.allSettled(queries), deadlineFailure]); }
    catch { primary ??= expired(); }
    clearTimeout(timer);
    if (cancellationFailed) primary = new FundlessRefusal('Fixed public DNS resolver cleanup refused; private answers withheld.');
  }
  if (primary) throw primary;
  requireTime();
  return agreed;
}
async function main() {
  requirePublicAuthArm(process.argv.slice(2)); assertFundlessEnvironment();
  if (process.platform !== 'darwin') fail('Public auth requires the reviewed macOS native boundary.');
  const selected = await input();
  const assertSource = () => { if (publicAuthSourceProof().sha256 !== selected.sourceSha256) fail('Public auth source changed after its reviewed freeze.'); };
  assertSource(); assertBackend(selected.backendSource);
  const assets = derivePublicAuthAssets(selected.gameSource);
  canonicalDirectory(selected.pgBin);
  const postgresSha256 = publicAuthPostgresProof(selected.pgBin);
  const plan = privateJson(selected.deploymentPlan);
  if (plan.fleet_commit !== selected.fleetCommit) fail('Retained deployment plan belongs to another Fleet commit.');
  const deployment = JSON.parse(execFileSync('/usr/bin/python3', ['-I', '-B', join(E2E, 'public-auth', 'deployment.py')], {
    input: JSON.stringify({ fleetSource: selected.fleetSource, deploymentPlan: selected.deploymentPlan, completion: selected.completion,
      planSha256: selected.planSha256, completionSha256: selected.completionSha256, candidate: PUBLIC_AUTH.candidate, artifactSha256: PUBLIC_AUTH.artifactSha256 }),
    env: { PATH: '/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1', ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) }, timeout: 180000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
  }));
  if (!exact(deployment, ['deploymentVerified', 'planSha256', 'completionSha256']) || deployment.deploymentVerified !== true || deployment.planSha256 !== selected.planSha256 || deployment.completionSha256 !== selected.completionSha256) fail('Owning Fleet deployment verification is missing or differs.');
  const { chromium } = require('@playwright/test');
  const browser = realpathSync(chromium.executablePath()), browserHash = digest(browser), nodeHash = digest(realpathSync(process.execPath));
  const root = mkdtempSync('/private/tmp/smirk-fundless-');
  const rootIdentity = publicAuthFixtureIdentity(root);
  let primary, result, runtime, proxy, runtimePeer, proxyPeer, normalRuntime = false, normalProxy = false;
  let lifecycleFailed = false, resolveFailure, resolveResult, completion, postgresIdentity;
  const failure = new Promise(resolve => { resolveFailure = resolve; });
  const completed = new Promise(resolve => { resolveResult = resolve; });
  const lost = () => {
    if (lifecycleFailed) return; lifecycleFailed = true; resolveFailure(false);
    runtimePeer?.revoke(); proxyPeer?.revoke();
    void proxy?.drain().catch(() => {});
  };
  const signal = () => lost();
  process.once('SIGTERM', signal); process.once('SIGINT', signal);
  try {
    mkdirSync(join(root, 'socket'), { mode: 0o700 });
    const artifact = proveRelease(selected.releaseZip, join(root, 'extension')); copyFileSync(selected.releaseZip, join(root, 'release.zip'));
    const ports = [];
    while (ports.length < 4) { const port = await availablePort(); if (!ports.includes(port)) ports.push(port); }
    const [backend, proxyPort, debug, denied] = ports;
    const network = await proveSandbox({ ports: [backend, proxyPort, debug], forbiddenPort: denied, socketDir: join(root, 'socket') });
    const target = backendBuildTarget(process.env.HOME);
    await privateCommand('cargo', ['build', '--locked', '--offline', '--bin', 'smirk-backend-core', '--target-dir', target], {
      cwd: selected.backendSource, timeout: 900000, diagnose: true, env: { HOME: process.env.HOME,
        PATH: `${join(process.env.HOME, '.cargo', 'bin')}:/opt/homebrew/bin:/usr/bin:/bin`,
        CARGO_HOME: join(process.env.HOME, '.cargo'), RUSTUP_HOME: join(process.env.HOME, '.rustup') },
    });
    assertBackend(selected.backendSource); assertSource();
    if (lifecycleFailed) fail('Public auth was canceled before public-host admission.');
    const backendProof = backendBinaryProof(target);
    // Resolve only this fixed host, before either native child exists.
    const addresses = await fixedPublicAddresses();
    if (lifecycleFailed) fail('Public auth was canceled during public-host resolution.');
    const context = { schema: 'smirk-public-auth-live-binding-v1', root, rootIdentity,
      sourceSha256: selected.sourceSha256, deployment: { fleetCommit: selected.fleetCommit, planSha256: selected.planSha256, completionSha256: selected.completionSha256 },
      gameSource: selected.gameSource, assetsManifestSha256: assets.manifestSha256,
      backend: { source: selected.backendSource, binary: join(target, 'debug', 'smirk-backend-core'), sha256: backendProof.sha256 },
      toolchain: { pgBin: selected.pgBin, postgresSha256, chromium: browser, chromiumSha256: browserHash, nodeSha256: nodeHash },
      ports: { backend, proxy: proxyPort, debug, denied }, addresses, releaseZipSha256: RELEASE.zipSha256, candidateArtifactSha256: PUBLIC_AUTH.artifactSha256 };
    publicAuthBinding(context);
    proxy = ownedChild(publicProxySandbox([backend, proxyPort], join(root, 'socket'), addresses), join(E2E, 'fixtures', 'public-auth-proxy.mjs'), '--owned-public-auth-proxy', root, lost);
    proxyPeer = await bindPublicAuthChild(proxy.child, 'proxy', context, {}, () => { if (!normalProxy) lost(); });
    positive(await proxyPeer.request('READY'), 'ready');
    if (lifecycleFailed) fail('Public auth lost its owned proxy before runtime launch.');
    let cliPid, cliStamp, workerPid, workerStamp, armed = false, stopped = false, runtimeStarted = false;
    const assertRuntime = () => { assertSource(); runtimePeer.assertLive(); if (!runtimeStarted || lifecycleFailed || !runtime || runtime.child.exitCode !== null || runtime.child.signalCode !== null) fail('Owned runtime or source channel is no longer live.'); };
    runtime = ownedChild(sandboxProfile([backend, proxyPort, debug], join(root, 'socket')), join(E2E, 'scripts', 'public-auth-runtime.mjs'), '--owned-public-auth-runtime', root, lost);
    runtimePeer = await bindPublicAuthChild(runtime.child, 'runtime', context, {
      PG_CREATED: value => {
        assertRuntime(); if (!exact(value, ['identity']) || postgresIdentity || value.identity !== privateDirectoryIdentity(join(root, 'postgres'))) fail('Private PostgreSQL registration or directory identity differs.');
        postgresIdentity = value.identity; return { registered: true };
      },
      CLI_CREATED: value => {
        assertRuntime(); if (!exact(value, ['pid']) || cliPid) fail('Playwright CLI registration is invalid or repeated.');
        cliStamp = processStamp(value.pid, runtime.child.pid); cliPid = value.pid; return { registered: true };
      },
      PROVE_WORKER: value => {
        assertRuntime(); if (!exact(value, ['pid', 'cliPid']) || !cliPid || value.cliPid !== cliPid || workerPid || processStamp(cliPid, runtime.child.pid) !== cliStamp) fail('Playwright worker registration or CLI ancestry differs.');
        workerStamp = processStamp(value.pid, cliPid); workerPid = value.pid; return { proved: true };
      },
      ARM: value => {
        empty(value); assertRuntime();
        if (!workerPid || armed || stopped || processStamp(cliPid, runtime.child.pid) !== cliStamp || processStamp(workerPid, cliPid) !== workerStamp) fail('Public activation is repeated, stopped or lacks the admitted live worker.');
        // Set one-shot intent before the asynchronous proxy acknowledgment.
        armed = true;
        return proxyPeer.request('ARM').then(value => { positive(value, 'armed'); assertRuntime(); if (stopped) fail('Public activation completed after revocation.'); return { armed: true }; });
      },
      REVOKE: async value => {
        empty(value); stopped = true;
        positive(await proxyPeer.request('REVOKE', {}, 300), 'revoked'); return { revoked: true };
      },
      RUNTIME_RESULT: value => {
        assertRuntime(); if (!armed || !stopped || completion) fail('Runtime completion precedes required activation and revocation or is repeated.');
        completion = runtimeProof(value); resolveResult(true); return { accepted: true };
      },
    }, () => { if (!normalRuntime) lost(); });
    runtimeStarted = true; positive(await runtimePeer.request('START'), 'started');
    if (!await bounded(Promise.race([completed, failure]), 420000) || lifecycleFailed || !completion) fail('Runtime completion was absent or lost its owned channel.');
    positive(await runtimePeer.request('CLOSE'), 'closed'); normalRuntime = true; runtime.expected(); runtimePeer.revoke();
    const runtimeExit = await bounded(runtime.exited, 5000); if (runtimeExit.code !== 0 || runtimeExit.signal) fail('Owned runtime did not exit successfully after cleanup.');
    const proxyResult = await proxyPeer.request('CLOSE');
    if (!exact(proxyResult, ['closed', 'counts']) || proxyResult.closed !== true || !exact(proxyResult.counts, ['localAuthRequests', 'publicTlsTunnels', 'refusedRequests']) ||
        !Number.isSafeInteger(proxyResult.counts.localAuthRequests) || proxyResult.counts.localAuthRequests < 1 ||
        !Number.isSafeInteger(proxyResult.counts.publicTlsTunnels) || proxyResult.counts.publicTlsTunnels < 1 || proxyResult.counts.refusedRequests !== 0) fail('Proxy cleanup, positive local/public control or zero-refusal evidence differs.');
    normalProxy = true; proxy.expected(); proxyPeer.revoke();
    const proxyExit = await bounded(proxy.exited, 5000); if (proxyExit.code !== 0 || proxyExit.signal || lifecycleFailed) fail('Owned proxy did not exit successfully or its channel was lost.');
    assertSource();
    result = { status: 'passed', scope: 'fixed-public-origin-fresh-unfunded-auth-only', release: RELEASE, candidate: PUBLIC_AUTH,
      sourceSha256: selected.sourceSha256, deployment, artifact, network, runtime: completion, proxy: proxyResult.counts };
  } catch (error) { primary = error; }
  finally {
    normalRuntime = true; normalProxy = true; runtimePeer?.revoke(); proxyPeer?.revoke();
    const drained = await Promise.allSettled([runtime?.drain(), proxy?.drain()]);
    let cleanupUnknown = Boolean(primary?.ownedProcessesRemaining) || Boolean(runtime && completion?.localCleanupComplete !== true) || drained.some(item => item.status === 'rejected');
    try { if (publicAuthFixtureIdentity(root) !== rootIdentity) cleanupUnknown = true; }
    catch { cleanupUnknown = true; }
    if (!cleanupUnknown && existsSync(join(root, 'postgres'))) {
      try { if (!postgresIdentity || privateDirectoryIdentity(join(root, 'postgres')) !== postgresIdentity) cleanupUnknown = true; }
      catch { cleanupUnknown = true; }
    }
    if (!cleanupUnknown) {
      if (existsSync(join(root, 'postgres', 'postmaster.pid'))) {
        try { if (publicAuthPostgresProof(selected.pgBin) !== postgresSha256) fail(); await privateCommand(join(selected.pgBin, 'pg_ctl'), ['-D', join(root, 'postgres'), '-m', 'immediate', '-w', 'stop'], { env: { HOME: root, PATH: '/usr/bin:/bin' } }); }
        catch { cleanupUnknown = true; }
      }
      if (existsSync(join(root, 'cleanup-unknown'))) cleanupUnknown = true;
    }
    if (cleanupUnknown) { primary = new FundlessRefusal('Owned public auth cleanup is unknown; private fixture retained.'); primary.ownedProcessesRemaining = true; }
    else {
      if (publicAuthFixtureIdentity(root) !== rootIdentity || (postgresIdentity && privateDirectoryIdentity(join(root, 'postgres')) !== postgresIdentity)) fail();
      rmSync(root, { recursive: true, force: true });
    }
    process.removeListener('SIGTERM', signal); process.removeListener('SIGINT', signal);
  }
  if (primary) throw primary;
  if (lifecycleFailed) fail('Public auth lifecycle was canceled or lost during owned cleanup.');
  if (!result) fail('Public auth has no completed result.');
  console.log(JSON.stringify({ ...result, ownedLocalCleanup: true }));
}
main().catch(error => { console.error(privateFailureReason(error)); process.exitCode = 1; });
