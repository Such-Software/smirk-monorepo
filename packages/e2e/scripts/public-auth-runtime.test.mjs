import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { createServer } from 'node:net';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const E2E = dirname(dirname(SELF));
const RUNTIME_PATH = join(E2E, 'scripts', 'public-auth-runtime.mjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const appendTrace = (path, label) => appendFileSync(path, `${label}\n`);
const traceLines = path => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean) : [];
const rawPpid = pid => {
  const raw = execFileSync('/bin/ps', ['-o', 'ppid=,lstart=', '-p', String(pid)], {
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' }, encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  const match = /^(\d+)\s+[A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d\d:\d\d:\d\d \d{4}$/.exec(raw);
  assert.ok(match);
  return Number(match[1]);
};
const bounded = async (promise, ms = 6000) => {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('bounded runtime test timed out')), ms); })]); }
  finally { clearTimeout(timer); }
};

function releaseMockSource(release) {
  return `export const RELEASE = Object.freeze(${JSON.stringify(release)});\n` +
    `export function assertFundlessEnvironment(env = process.env) { if (Object.keys(env).some(k => /MNEMONIC|PRIVATE_KEY|SEED_PHRASE|^E2E_WALLET|^E2E_LIVE/.test(k))) throw new Error('test environment refused'); }\n` +
    `export function localEndpoint(value, path) { let parsed; try { parsed = new URL(value); } catch { throw new Error('endpoint refused'); } if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || parsed.pathname !== path || parsed.search || parsed.hash || !/^[1-9][0-9]{3,4}$/.test(parsed.port)) throw new Error('endpoint refused'); return { url: value, port: Number(parsed.port) }; }\n`;
}

function writeRuntimeMocks(mockDir, release, assetSha) {
  const releasePath = join(mockDir, 'fundless-release.mjs');
  const sandboxPath = join(mockDir, 'fundless-sandbox.mjs');
  const buildPath = join(mockDir, 'E-swaps-build.mjs');
  const gamePath = join(mockDir, 'fundless-game.mjs');
  const assetsPath = join(mockDir, 'public-auth-assets.mjs');
  const childProcessPath = join(mockDir, 'child-process-runtime.mjs');
  const modulePath = join(mockDir, 'module-runtime.mjs');
  const admissionPath = join(mockDir, 'admission-runtime.mjs');
  writeFileSync(releasePath, releaseMockSource(release), { mode: 0o600, flag: 'wx' });
  writeFileSync(sandboxPath, `
    import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
    import { basename, join } from 'node:path';
    const record = value => appendFileSync(process.env.PAUTH_TEST_TRACE, value + '\\n');
    const hold = async label => {
      record(label + '-pending');
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { clearInterval(poll); reject(new Error('owned test effect release timed out')); }, 3000);
        const poll = setInterval(() => { if (existsSync(join(process.env.PAUTH_TEST_ROOT, 'release-effect'))) { clearInterval(poll); clearTimeout(timer); resolve(); } }, 10);
      });
      record(label + '-settled');
    };
    export async function assertNativeDenials() { record('native-denials'); }
    export async function privateCommand(command, args, { env = {} } = {}) {
      const name = basename(command), root = process.env.PAUTH_TEST_ROOT, pg = join(root, 'postgres');
      if (name === 'initdb') {
        record('initdb');
        if (process.env.PAUTH_TEST_SCENARIO === 'loss-during-initdb') await hold('initdb');
        if (process.env.PAUTH_TEST_SCENARIO === 'owned-processes-remaining') {
          const error = new Error('synthetic cleanup uncertainty'); error.ownedProcessesRemaining = true; throw error;
        }
        return;
      }
      if (name === 'createdb') { record('createdb'); if (process.env.PAUTH_TEST_SCENARIO === 'loss-during-createdb') await hold('createdb'); return; }
      if (name !== 'pg_ctl') throw new Error('unknown fixture command');
      if (args.includes('start')) {
        record('pg-start');
        if (process.env.PAUTH_TEST_SCENARIO === 'loss-during-pg-start') await hold('pg-start');
        if (process.env.PAUTH_TEST_SCENARIO === 'replace-pg') { renameSync(pg, pg + '-held'); mkdirSync(pg, { mode: 0o700 }); return; }
        if (process.env.PAUTH_TEST_SCENARIO === 'replace-root') { renameSync(root, root + '-held'); mkdirSync(root, { mode: 0o700 }); return; }
        writeFileSync(join(pg, 'mock-running'), 'running', { flag: 'wx', mode: 0o600 });
        return;
      }
      if (args.includes('stop')) { record('pg-stop'); try { rmSync(join(pg, 'mock-running')); } catch (e) { if (e.code !== 'ENOENT') throw e; } return; }
      throw new Error('unknown postgres action');
    }
  `, { mode: 0o600, flag: 'wx' });
  writeFileSync(buildPath, `import { appendFileSync } from 'node:fs'; export function proveBuild() { appendFileSync(process.env.PAUTH_TEST_TRACE, 'prove-build\\n'); return { manifestVersion: ${JSON.stringify(release.version)}, zip: { matchesDist: true, sha256: ${JSON.stringify(release.zipSha256)} } }; }\n`, { mode: 0o600, flag: 'wx' });
  writeFileSync(gamePath, `import { appendFileSync } from 'node:fs'; export function assertGameSource() { appendFileSync(process.env.PAUTH_TEST_TRACE, 'game-source\\n'); return { source: ${JSON.stringify('6fca51695b941f3ef495912cc77b73790b490888')} }; }\n`, { mode: 0o600, flag: 'wx' });
  writeFileSync(assetsPath, `import { appendFileSync } from 'node:fs'; export function derivePublicAuthAssets() { appendFileSync(process.env.PAUTH_TEST_TRACE, 'derive-assets\\n'); return { candidate: ${JSON.stringify('6fca51695b941f3ef495912cc77b73790b490888')}, manifestSha256: ${JSON.stringify(assetSha)}, assets: [] }; }\n`, { mode: 0o600, flag: 'wx' });
  writeFileSync(childProcessPath, `
    import { spawn as realSpawn, execFileSync as realExecFileSync } from 'node:child_process';
    import { appendFileSync, existsSync } from 'node:fs';
    import { basename, join } from 'node:path';
    export function spawn(command, args, options = {}) {
      if (command === process.env.PAUTH_TEST_BACKEND_BINARY && process.env.PAUTH_TEST_SCENARIO === 'backend-spawn-error') {
        appendFileSync(process.env.PAUTH_TEST_TRACE, 'backend-spawn-attempt\\n');
        command = join(process.env.PAUTH_TEST_ROOT, 'missing-backend-CANARY');
      }
      if (command === process.env.PAUTH_TEST_BACKEND_BINARY || options?.env?.PUBLIC_AUTH_ADMISSION_SOCKET) options = { ...options, env: { ...options.env, PAUTH_TEST_TRACE: process.env.PAUTH_TEST_TRACE } };
      return realSpawn(command, args, options);
    }
    const record = value => appendFileSync(process.env.PAUTH_TEST_TRACE, value + '\\n');
    const output = (options, value) => options?.encoding ? value : Buffer.from(value);
    export function execFileSync(command, args = [], options = {}) {
      if (command === '/usr/bin/git') {
        if (args.includes('rev-parse')) return output(options, process.env.PAUTH_TEST_BACKEND_COMMIT + '\\n');
        if (args.includes('status')) return output(options, '');
      }
      if (basename(command) === 'pg_ctl' && args.at(-1) === 'status') {
        record('pg-status');
        const directory = args[args.indexOf('-D') + 1];
        if (existsSync(join(directory, 'mock-running'))) return output(options, '');
        const error = new Error('fixture postgres stopped'); error.status = 3; throw error;
      }
      if (basename(command) === 'psql') { record('psql'); return output(options, 't\\n'); }
      return realExecFileSync(command, args, options);
    }
  `, { mode: 0o600, flag: 'wx' });
  writeFileSync(modulePath, `
    import { createRequire as nativeCreateRequire } from 'node:module';
    export function createRequire(url) {
      const native = nativeCreateRequire(url);
      return { resolve(specifier) {
        if (specifier === '@playwright/test/cli') return process.env.PAUTH_TEST_CLI;
        return native.resolve(specifier);
      } };
    }
  `, { mode: 0o600, flag: 'wx' });
  writeFileSync(admissionPath, `
    export * from ${JSON.stringify(new URL('../fixtures/public-auth-admission.mjs', import.meta.url).href)};
    import { createPublicAuthAdmission as actual } from ${JSON.stringify(new URL('../fixtures/public-auth-admission.mjs', import.meta.url).href)};
    import { appendFileSync, existsSync, renameSync, mkdirSync } from 'node:fs';
    import { join } from 'node:path';
    const record = value => appendFileSync(process.env.PAUTH_TEST_TRACE, value + '\\n');
    export async function createPublicAuthAdmission(options) {
      const owned = await actual(options);
      record('admission-produced');
      if (process.env.PAUTH_TEST_SCENARIO === 'loss-during-admission') {
        record('admission-pending');
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { clearInterval(poll); reject(new Error('owned listener test release timed out')); }, 3000);
          const poll = setInterval(() => { if (existsSync(join(options.root, 'release-effect'))) { clearInterval(poll); clearTimeout(timer); resolve(); } }, 10);
        });
        record('admission-settled');
      }
      return { ...owned, environment() {
        if (process.env.PAUTH_TEST_SCENARIO === 'root-replace-at-admission') {
          renameSync(options.root, options.root + '-held'); mkdirSync(options.root, { mode: 0o700 });
          throw new Error('private admission failure CANARY');
        }
        return owned.environment();
      }, async close() { record('admission-close'); await owned.close(); record('admission-closed'); } };
    }
  `, { mode: 0o600, flag: 'wx' });
  return { releasePath, sandboxPath, buildPath, gamePath, assetsPath, childProcessPath, modulePath, admissionPath };
}

function loaderSource({ runtimeUrl, releaseUrl, releaseMockUrl, ownerIpcUrl, runtimeRedirects, childProcessMockUrl, moduleMockUrl }) {
  const redirects = JSON.stringify(runtimeRedirects);
  return `
    import { registerHooks } from 'node:module';
    import { appendFileSync } from 'node:fs';
    process.once('disconnect', () => appendFileSync(process.env.PAUTH_TEST_TRACE, 'runtime-process-disconnect\\n'));
    process.on('uncaughtExceptionMonitor', () => appendFileSync(process.env.PAUTH_TEST_TRACE, 'uncaught-exception\\n'));
    process.once('beforeExit', () => appendFileSync(process.env.PAUTH_TEST_TRACE, 'runtime-before-exit\\n'));
    const runtimeUrl = ${JSON.stringify(runtimeUrl)};
    const releaseUrl = ${JSON.stringify(releaseUrl)};
    const releaseMockUrl = ${JSON.stringify(releaseMockUrl)};
    const runtimeRedirects = new Map(${redirects});
    const childProcessMockUrl = ${JSON.stringify(childProcessMockUrl)};
    const moduleMockUrl = ${JSON.stringify(moduleMockUrl)};
    const ownerIpcUrl = ${JSON.stringify(ownerIpcUrl)};
    registerHooks({
      load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (url !== ownerIpcUrl) return loaded;
        const original = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString('utf8');
        let source = "import { appendFileSync as __pauthTrace } from 'node:fs';\\n" + original;
        source = source.replace('if (terminal) return; terminal = true;', "if (terminal) { __pauthTrace(process.env.PAUTH_TEST_TRACE, 'ipc-lose-already-terminal\\\\n'); return; } __pauthTrace(process.env.PAUTH_TEST_TRACE, 'ipc-lose-first\\\\n'); terminal = true;");
        source = source.replace("try { Promise.resolve(onLoss()).catch(() => {}); } catch {}", "try { Promise.resolve(onLoss()).then(() => __pauthTrace(process.env.PAUTH_TEST_TRACE, 'ipc-onloss-returned\\\\n'), () => __pauthTrace(process.env.PAUTH_TEST_TRACE, 'ipc-onloss-rejected\\\\n')); } catch { __pauthTrace(process.env.PAUTH_TEST_TRACE, 'ipc-onloss-threw\\\\n'); }");
        return { ...loaded, source };
      },
      resolve(specifier, context, nextResolve) {
      if (context.parentURL === runtimeUrl) appendFileSync(process.env.PAUTH_TEST_TRACE, 'runtime-import\\n');
      if (specifier === 'node:child_process' && context.parentURL === runtimeUrl) return { url: childProcessMockUrl, shortCircuit: true };
      if (specifier === 'node:module' && context.parentURL === runtimeUrl) return { url: moduleMockUrl, shortCircuit: true };
      const result = nextResolve(specifier, context);
      if (result.url === releaseUrl) return { url: releaseMockUrl, shortCircuit: true };
      if (context.parentURL === runtimeUrl && runtimeRedirects.has(result.url)) return { url: runtimeRedirects.get(result.url), shortCircuit: true };
      return result;
    } });
  `;
}

function writeFakeCli(packageDir) {
  const worker = join(packageDir, 'public-auth-worker.cjs');
  const cli = join(packageDir, 'cli.js');
  writeFileSync(worker, `
    const net = require('node:net');
    const socket = net.createConnection(process.env.PUBLIC_AUTH_ADMISSION_SOCKET);
    let buffer = '', done = false;
    const record = value => require('node:fs').appendFileSync(process.env.PAUTH_TEST_TRACE, value + '\\n');
    const stop = code => { if (done) return; done = true; record(code === 0 ? 'worker-exit-ok' : 'worker-exit-failed'); socket.destroy(); process.exit(code); };
    const send = value => socket.write(JSON.stringify(value) + '\\n');
    socket.on('connect', () => { record('worker-connected'); send({ type: 'CLAIM', cap: process.env.PUBLIC_AUTH_WORKER_CAP, bindingHash: process.env.PUBLIC_AUTH_BINDING_SHA256, pid: process.pid }); });
    socket.on('data', bytes => {
      buffer += bytes.toString('utf8');
      for (;;) {
        const at = buffer.indexOf('\\n'); if (at < 0) break;
        let message; try { message = JSON.parse(buffer.slice(0, at)); } catch { stop(2); return; }
        buffer = buffer.slice(at + 1);
        if (message.type === 'CLAIMED') { record('worker-claimed'); send({ type: 'ARM' }); }
        else if (message.type === 'ARMED') { record('worker-armed'); send({ type: 'STOP' }); }
        else if (message.type === 'STOPPED') { record('worker-stopped'); send({ type: 'DONE' }); }
        else if (message.type === 'DONE') { record('worker-done'); socket.end(); }
        else { stop(3); return; }
      }
    });
    socket.on('close', () => stop(0));
    socket.on('error', () => stop(4));
    setTimeout(() => stop(5), 5000).unref();
  `, { mode: 0o600, flag: 'wx' });
  writeFileSync(cli, `
    const { spawn } = require('node:child_process');
    const { writeFileSync, appendFileSync } = require('node:fs');
    const { join } = require('node:path');
    let received = false;
    const record = value => appendFileSync(process.env.PAUTH_TEST_TRACE, value + '\\n');
    const fail = () => { record('cli-failed'); process.exit(6); };
    process.on('message', message => {
      if (received || !message || message.type !== 'SETUP_ADMITTED' || typeof message.workerCap !== 'string' || !/^[0-9a-f]{64}$/.test(message.workerCap)) { fail(); return; }
      received = true;
      record('cli-admitted');
      const worker = spawn(process.execPath, [join(__dirname, 'public-auth-worker.cjs')], { stdio: 'ignore', env: {
        PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
        PAUTH_TEST_TRACE: process.env.PAUTH_TEST_TRACE,
        PUBLIC_AUTH_ROOT: process.env.PUBLIC_AUTH_ROOT,
        PUBLIC_AUTH_ADMISSION_SOCKET: process.env.PUBLIC_AUTH_ADMISSION_SOCKET,
        PUBLIC_AUTH_BINDING_SHA256: process.env.PUBLIC_AUTH_BINDING_SHA256,
        PUBLIC_AUTH_WORKER_CAP: message.workerCap,
      } });
      worker.once('error', fail);
      worker.once('close', code => {
        record(code === 0 ? 'cli-worker-exit-ok' : 'cli-worker-exit-failed');
        if (code !== 0) fail();
        writeFileSync(join(process.env.PUBLIC_AUTH_ROOT, 'public-auth-result.json'), JSON.stringify({
          publicAuthPassed: true, continuityEqual: true, explicitPrompts: 7,
          workerGuard: { workersGuarded: true, deniedRequests: 1, guardedBeforeResume: 1, resumedWorkers: 1 },
          requestGuardPassed: true, expectedPublicAccountRetention: true, serverErasurePerformed: false,
        }), { flag: 'wx', mode: 0o600 });
        process.disconnect(); process.exit(0);
      });
    });
    process.send({ type: 'SETUP', cap: process.env.PUBLIC_AUTH_SETUP_CAP, bindingHash: process.env.PUBLIC_AUTH_BINDING_SHA256 }, error => { if (error) fail(); });
    record('cli-setup-sent');
    setTimeout(fail, 5000).unref();
  `, { mode: 0o600, flag: 'wx' });
  return cli;
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function makeFixture(scratch, scenario, release, sourceProof, publicAuthFixtureIdentity, publicAuth) {
  const root = mkdtempSync('/private/tmp/smirk-fundless-');
  chmodSync(root, 0o700);
  const socketDir = join(root, 'socket'), extension = join(root, 'extension');
  mkdirSync(socketDir, { mode: 0o700 }); mkdirSync(extension, { mode: 0o700 });
  chmodSync(socketDir, 0o700); chmodSync(extension, 0o700);
  writeFileSync(join(root, 'release.zip'), 'synthetic release bytes', { mode: 0o600, flag: 'wx' });
  writeFileSync(join(extension, 'manifest.json'), JSON.stringify({ name: 'fixture', version: release.version }), { mode: 0o600, flag: 'wx' });

  const trace = join(scratch, `trace-${scenario}.txt`);
  writeFileSync(trace, '', { mode: 0o600, flag: 'wx' });
  const backendSource = join(scratch, `backend-source-${scenario}`);
  mkdirSync(backendSource, { mode: 0o700 }); chmodSync(backendSource, 0o700);
  const gameSource = join(scratch, `game-source-${scenario}`);
  mkdirSync(gameSource, { mode: 0o700 }); chmodSync(gameSource, 0o700);
  const backendServer = join(scratch, `backend-${scenario}.cjs`);
  writeFileSync(backendServer, `
    const http = require('node:http');
    const fs = require('node:fs');
    const caps = ${JSON.stringify({ contract_version: 1, features: { nostr_native_auth: true }, registration: { payment_required: false, invite_required: false },
      chains: { btc: { enabled: false }, ltc: { enabled: false }, xmr: { enabled: false }, wow: { enabled: false }, grin: { enabled: false } } })};
    http.createServer((request, response) => { if (request.url !== '/api/v1/capabilities') { response.writeHead(404).end(); return; }
      fs.appendFileSync(process.env.PAUTH_TEST_TRACE, 'backend-request\\n');
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(caps));
    }).listen(Number(process.env.SERVER_PORT), '127.0.0.1', () => fs.appendFileSync(process.env.PAUTH_TEST_TRACE, 'backend-listening\\n'));
  `, { mode: 0o600, flag: 'wx' });
  const backendBinary = join(scratch, `backend-launch-${scenario}`);
  writeFileSync(backendBinary, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(backendServer)}\n`, { mode: 0o700, flag: 'wx' });
  chmodSync(backendBinary, 0o700);

  const pgBin = join(scratch, `pgbin-${scenario}`);
  mkdirSync(pgBin, { mode: 0o700 }); chmodSync(pgBin, 0o700);
  for (const name of ['initdb', 'pg_ctl', 'createdb', 'psql', 'postgres']) {
    const path = join(pgBin, name);
    writeFileSync(path, '#!/bin/sh\nexit 0\n', { mode: 0o700, flag: 'wx' }); chmodSync(path, 0o700);
  }
  const ports = [];
  while (ports.length < 4) { const port = await freePort(); if (!ports.includes(port)) ports.push(port); }
  const [backend, proxy, debug, denied] = ports;
  const browser = realpathSync(process.execPath);
  const context = {
    schema: 'smirk-public-auth-live-binding-v1', root, rootIdentity: publicAuthFixtureIdentity(root),
    sourceSha256: sourceProof,
    deployment: { fleetCommit: '1'.repeat(40), planSha256: '2'.repeat(64), completionSha256: '3'.repeat(64) },
    gameSource, assetsManifestSha256: sha256(Buffer.from('synthetic assets manifest')),
    backend: { source: backendSource, binary: backendBinary, sha256: sha256(readFileSync(backendBinary)) },
    toolchain: { pgBin, postgresSha256: '', chromium: browser, chromiumSha256: sha256(readFileSync(browser)), nodeSha256: sha256(readFileSync(browser)) },
    ports: { backend, proxy, debug, denied }, addresses: ['1.1.1.1'],
    releaseZipSha256: release.zipSha256, candidateArtifactSha256: publicAuth.artifactSha256,
  };
  return { root, trace, backendSource, gameSource, backendBinary, pgBin, context, scratch, scenario };
}

function makeParentHandlers(state, runtimePeer, eagerClose) {
  const assertNotInitialized = () => assert.ok(!traceLines(state.trace).includes('initdb'));
  return {
    START: value => {
      assert.deepEqual(value, {});
      assertNotInitialized();
      state.startAuthorized = true;
      appendTrace(state.trace, 'parent-start-ack');
      return { started: true };
    },
    PG_CREATED: async value => {
      appendTrace(state.trace, 'parent-pg-enter');
      appendTrace(state.trace, state.startAuthorized ? 'parent-start-state-true' : 'parent-start-state-false');
      assert.ok(state.startAuthorized);
      appendTrace(state.trace, 'parent-pg-started');
      assert.deepEqual(Object.keys(value).sort(), ['identity']);
      appendTrace(state.trace, 'parent-pg-shape');
      assert.match(value.identity, /^\d+:\d+:\d+:\d+:\d+$/);
      const stat = lstatSync(join(state.root, 'postgres'));
      assert.ok(stat.isDirectory());
      appendTrace(state.trace, 'parent-pg-directory');
      assert.equal(value.identity, `${stat.dev}:${stat.ino}:${stat.uid}:${stat.gid}:${stat.mode}`);
      appendTrace(state.trace, 'parent-pg-identity');
      assertNotInitialized();
      await delay(60);
      assertNotInitialized();
      state.pgRegistered = true;
      appendTrace(state.trace, 'parent-pg-ack');
      return { registered: true };
    },
    CLI_CREATED: async value => {
      appendTrace(state.trace, 'parent-cli-enter');
      assert.ok(state.pgRegistered);
      assert.deepEqual(Object.keys(value).sort(), ['pid']);
      assert.ok(Number.isInteger(value.pid) && value.pid > 1);
      appendTrace(state.trace, rawPpid(value.pid) === state.runtimePid ? 'parent-cli-ppid-ok' : 'parent-cli-ppid-mismatch');
      assert.ok(rawPpid(value.pid) === state.runtimePid);
      await delay(80);
      state.cliPid = value.pid;
      state.cliRegistered = true;
      appendTrace(state.trace, 'parent-cli-ack');
      return { registered: true };
    },
    PROVE_WORKER: value => {
      assert.ok(state.cliRegistered, 'worker proof must wait for CLI_CREATED acknowledgement');
      assert.deepEqual(Object.keys(value).sort(), ['cliPid', 'pid']);
      assert.equal(value.cliPid, state.cliPid);
      assert.ok(rawPpid(value.pid) === value.cliPid);
      state.workerProved = true;
      return { proved: true };
    },
    ARM: value => {
      assert.deepEqual(value, {});
      assert.ok(state.workerProved);
      if (state.scenario === 'drop-after-arm') {
        runtimePeer.revoke();
        return { armed: true };
      }
      state.armed = true;
      return { armed: true };
    },
    REVOKE: value => {
      assert.deepEqual(value, {});
      state.revoked = true;
      return { revoked: true };
    },
    RUNTIME_RESULT: value => {
      appendTrace(state.trace, 'parent-runtime-result');
      state.result = value;
      state.resultSeen = true;
      state.resolveResult(value);
      if (eagerClose) {
        // Queue CLOSE ahead of the RUNTIME_RESULT acknowledgement. The child
        // must wait for its acknowledged result before accepting CLOSE.
        appendTrace(state.trace, 'parent-close-requested');
        state.closePromise = runtimePeer.request('CLOSE').then(value => {
          appendTrace(state.trace, 'parent-close-acknowledged'); state.closeSeen = true; return value;
        });
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
      return { accepted: true };
    },
    CLOSE: value => {
      appendTrace(state.trace, 'parent-close');
      assert.deepEqual(value, {});
      assert.ok(state.resultSeen);
      state.closeSeen = true;
      return { closed: true };
    },
  };
}

async function runRuntimeCase(fixture, loaderPath, { eagerClose = false } = {}) {
  const { context, root, trace, scenario, scratch } = fixture;
  let resolveResult;
  const resultPromise = new Promise(resolve => { resolveResult = resolve; });
  const state = { root, trace, scenario, resolveResult, runtimePid: 0, startAuthorized: false, pgRegistered: false,
    cliRegistered: false, workerProved: false, armed: false, revoked: false, resultSeen: false, closeSeen: false };
  const env = {
    HOME: '/private/tmp', TMPDIR: '/private/tmp', PATH: '/usr/bin:/bin:/opt/homebrew/bin', LANG: 'C', LC_ALL: 'C',
    NODE_PATH: join(scratch, 'node_modules'), PAUTH_TEST_ROOT: root, PAUTH_TEST_TRACE: trace, PAUTH_TEST_BACKEND_BINARY: fixture.backendBinary,
    PAUTH_TEST_CLI: join(scratch, 'node_modules', '@playwright', 'test', 'cli.js'),
    PAUTH_TEST_SCENARIO: scenario, PAUTH_TEST_BACKEND_COMMIT: 'c'.repeat(40),
  };
  const child = spawn(process.execPath, ['--import', loaderPath, RUNTIME_PATH, '--owned-public-auth-runtime'], {
    cwd: root, env, detached: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  state.runtimePid = child.pid;
  let exitResolve, leaderExit, ipcDisconnected = false;
  const exited = new Promise(resolve => { exitResolve = resolve; });
  const finishExit = () => { if (leaderExit && ipcDisconnected) exitResolve(leaderExit); };
  child.once('exit', (code, signal) => { leaderExit = { code, signal }; appendTrace(trace, code === 0 && signal === null ? 'runtime-parent-exit-zero' : 'runtime-parent-exit-failed'); finishExit(); });
  child.once('disconnect', () => { ipcDisconnected = true; appendTrace(trace, 'runtime-parent-disconnect'); finishExit(); });
  child.once('error', () => { leaderExit = { code: null, signal: 'spawn-error' }; finishExit(); });
  let peer;
  try {
    const { bindPublicAuthChild } = await import('../fixtures/public-auth-owner-ipc.mjs');
    const control = { revoke: () => peer?.revoke(), request: (...args) => peer?.request(...args) };
    peer = await bindPublicAuthChild(child, 'runtime', context, makeParentHandlers(state, control, eagerClose), () => {});
    state.peer = peer;
    // Authorize before dispatch, matching the real outer owner. The child's
    // PG_CREATED request may race the parent's START-ack continuation.
    state.startAuthorized = true;
    const start = await peer.request('START');
    assert.deepEqual(start, { started: true });
    state.startAuthorized = true;
    appendTrace(trace, 'parent-start-ack');
    if (scenario.startsWith('loss-during-')) {
      const label = { 'loss-during-initdb': 'initdb', 'loss-during-pg-start': 'pg-start',
        'loss-during-createdb': 'createdb', 'loss-during-admission': 'admission' }[scenario];
      assert.ok(label);
      const until = Date.now() + 3000;
      while (!traceLines(trace).includes(label + '-pending') && Date.now() < until) await delay(10);
      assert.ok(traceLines(trace).includes(label + '-pending'));
      peer.revoke();
      while (!traceLines(trace).includes('ipc-lose-first') && Date.now() < until) await delay(10);
      assert.ok(traceLines(trace).includes('ipc-lose-first'));
      assert.ok(!traceLines(trace).includes('pg-stop'));
      assert.equal(state.resultSeen, false);
      writeFileSync(join(root, 'release-effect'), 'owned synthetic release\n', { flag: 'wx', mode: 0o600 });
      const outcome = await bounded(exited);
      assert.ok(outcome.code !== 0 || outcome.signal !== null);
      const calls = traceLines(trace);
      assert.ok(calls.includes(label + '-settled'));
      assert.equal(state.resultSeen, false); assert.equal(state.closeSeen, false);
      assert.ok(!calls.includes('cli-setup-sent')); assert.ok(!calls.includes('parent-runtime-result'));
      if (label === 'initdb') assert.ok(!calls.includes('pg-start') && !calls.includes('pg-stop'));
      else assert.ok(calls.indexOf(label + '-settled') < calls.indexOf('pg-stop'));
      assert.ok(calls.includes('pg-status'));
      assert.equal(existsSync(join(root, 'postgres', 'mock-running')), false);
      assert.equal(existsSync(join(root, 'cleanup-unknown')), false);
      if (label === 'admission') {
        assert.ok(calls.includes('admission-produced') && calls.includes('admission-closed'));
        assert.equal(existsSync(join(root, 'socket', 'public-auth-admission.sock')), false);
      } else assert.ok(!calls.includes('backend-listening'));
      return { outcome, state, calls };
    }

    if (scenario === 'replace-pg' || scenario === 'replace-root' || scenario === 'drop-after-arm' || scenario === 'root-replace-at-admission') {
      const outcome = await bounded(exited);
      assert.ok(outcome.code !== 0 || outcome.signal !== null);
      assert.equal(state.resultSeen, false);
      assert.equal(state.closeSeen, false);
      const calls = traceLines(trace);
      assert.ok(calls.includes('pg-start'));
      if (scenario === 'drop-after-arm') {
        assert.ok(calls.includes('pg-stop') && calls.includes('pg-status'));
      } else {
        assert.ok(!calls.includes('pg-stop') && !calls.includes('pg-status'));
      }
      if (scenario === 'replace-pg') {
        assert.ok(existsSync(join(root, 'cleanup-unknown')));
        assert.equal(readFileSync(join(root, 'cleanup-unknown'), 'utf8'), '{"status":"cleanup-unknown"}\n');
      }
      if (scenario === 'replace-root' || scenario === 'root-replace-at-admission') {
        assert.ok(existsSync(root + '-held'));
        assert.ok(!existsSync(join(root, 'cleanup-unknown')));
      }
      if (scenario === 'root-replace-at-admission') {
        assert.equal(calls.filter(value => value === 'admission-close').length, 1);
        assert.ok(calls.includes('ipc-lose-first') && calls.includes('admission-produced'));
      }
      return { outcome, state, calls };
    }

    if (scenario === 'owned-processes-remaining') {
      const deadline = Date.now() + 5000;
      while (!existsSync(join(root, 'cleanup-unknown')) && Date.now() < deadline) await delay(25);
      assert.ok(existsSync(join(root, 'cleanup-unknown')));
      assert.equal(readFileSync(join(root, 'cleanup-unknown'), 'utf8'), '{"status":"cleanup-unknown"}\n');
      assert.equal(state.resultSeen, false);
      const calls = traceLines(trace);
      assert.ok(calls.includes('initdb'));
      assert.ok(!calls.includes('pg-start'));
      assert.ok(!calls.includes('pg-stop'));
      const outcome = await bounded(exited);
      assert.ok(outcome.code !== 0 || outcome.signal !== null);
      return { outcome, state, calls };
    }

    if (scenario === 'backend-spawn-error') {
      const outcome = await bounded(exited);
      assert.ok(outcome.code !== 0 || outcome.signal !== null);
      assert.equal(state.resultSeen, false);
      assert.equal(state.closeSeen, false);
      const calls = traceLines(trace);
      assert.ok(calls.includes('backend-spawn-attempt'));
      assert.ok(calls.includes('pg-stop') && calls.includes('pg-status'));
      assert.ok(!existsSync(join(root, 'cleanup-unknown')));
      assert.ok(!calls.includes('uncaught-exception'));
      assert.equal(existsSync(join(root, 'postgres', 'mock-running')), false);
      return { outcome, state, calls };
    }

    const result = await bounded(Promise.race([resultPromise, exited.then(outcome => {
      throw new Error(`runtime exited before result (${outcome.code ?? outcome.signal ?? 'unknown'})`);
    }), delay(5000).then(() => {
      throw new Error(`runtime result delayed, cleanup marker ${existsSync(join(root, 'cleanup-unknown')) ? 'present' : 'absent'}`);
    })]));
    assert.deepEqual(result, {
      status: 'passed', scope: 'owned-public-auth-runtime', identities: 1,
      publicAuthPassed: true, continuityEqual: true, explicitPrompts: 7,
      requestGuardPassed: true, expectedPublicAccountRetention: true,
      serverErasurePerformed: false, localCleanupComplete: true,
    });
    if (eagerClose) await bounded(state.closePromise);
    else {
      assert.deepEqual(await peer.request('CLOSE'), { closed: true });
      state.closeSeen = true;
    }
    assert.ok(state.closeSeen);
    appendTrace(trace, 'parent-close-reply-received');
    peer.revoke();
    appendTrace(trace, 'parent-channel-revoked');
    const outcome = await bounded(exited, 5000);
    appendTrace(trace, 'runtime-exit-observed');
    assert.deepEqual(outcome, { code: 0, signal: null });
    const calls = traceLines(trace);
    assert.ok(calls.indexOf('initdb') < calls.indexOf('pg-start'));
    assert.ok(calls.indexOf('pg-start') < calls.indexOf('createdb'));
    assert.ok(calls.indexOf('createdb') < calls.indexOf('psql'));
    assert.ok(calls.includes('initdb') && calls.includes('pg-start') && calls.includes('createdb') && calls.includes('psql'));
    assert.ok(calls.includes('pg-stop') && calls.includes('pg-status'));
    assert.ok(state.cliRegistered && state.workerProved && state.armed && state.revoked);
    assert.ok(!existsSync(join(root, 'cleanup-unknown')));
    return { outcome, state, calls };
  } catch (error) {
    try { peer?.revoke(); } catch {}
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    await bounded(exited).catch(() => {});
    throw error;
  }
}

test('owned runtime main enforces start, ownership, ack, and cleanup boundaries with local test doubles', async t => {
  const scratch = mkdtempSync('/private/tmp/public-auth-runtime-test-');
  chmodSync(scratch, 0o700);
  let hook;
  const roots = [];
  try {
    const zipBytes = Buffer.from('synthetic release bytes');
    const release = { run: 1, version: '0.3.1', zipSha256: sha256(zipBytes), declaredApprovedSource: 'b'.repeat(40), backendSource: 'c'.repeat(40) };
    const mockDir = join(scratch, 'mocks'), nodeModules = join(scratch, 'node_modules', '@playwright', 'test');
    mkdirSync(mockDir, { mode: 0o700 }); mkdirSync(join(scratch, 'node_modules', '@playwright'), { recursive: true, mode: 0o700 }); mkdirSync(nodeModules, { mode: 0o700 });
    const assetSha = sha256(Buffer.from('synthetic assets manifest'));
    const mocks = writeRuntimeMocks(mockDir, release, assetSha);
    const fakeCli = writeFakeCli(nodeModules);
    const runtimeUrl = pathToFileURL(RUNTIME_PATH).href;
    const ownerIpcUrl = pathToFileURL(join(E2E, 'fixtures', 'public-auth-owner-ipc.mjs')).href;
    const releasePath = join(E2E, 'fixtures', 'fundless-release.mjs');
    const releaseUrl = pathToFileURL(releasePath).href;
    const releaseMockUrl = pathToFileURL(mocks.releasePath).href;
    const globalResolveHook = registerHooks({ resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (result.url === releaseUrl) return { url: releaseMockUrl, shortCircuit: true };
      return result;
    } });
    hook = globalResolveHook;

    const { PUBLIC_AUTH } = await import('../fixtures/public-auth-policy.mjs');
    const { publicAuthFixtureIdentity } = await import('../fixtures/public-auth-admission.mjs');
    const { publicAuthSourceProof, publicAuthPostgresProof } = await import('../fixtures/public-auth-source.mjs');
    const { bindPublicAuthChild } = await import('../fixtures/public-auth-owner-ipc.mjs');
    const sourceProof = publicAuthSourceProof().sha256;
    const runtimeRedirects = new Map([
      [pathToFileURL(join(E2E, 'fixtures', 'fundless-sandbox.mjs')).href, pathToFileURL(mocks.sandboxPath).href],
      [pathToFileURL(join(E2E, 'fixtures', 'E-swaps-build.mjs')).href, pathToFileURL(mocks.buildPath).href],
      [pathToFileURL(join(E2E, 'fixtures', 'fundless-game.mjs')).href, pathToFileURL(mocks.gamePath).href],
      [pathToFileURL(join(E2E, 'fixtures', 'public-auth-assets.mjs')).href, pathToFileURL(mocks.assetsPath).href],
      [pathToFileURL(join(E2E, 'fixtures', 'public-auth-admission.mjs')).href, pathToFileURL(mocks.admissionPath).href],
    ]);
    const loaderPath = join(scratch, 'runtime-test-loader.mjs');
    writeFileSync(loaderPath, loaderSource({ runtimeUrl, releaseUrl, releaseMockUrl, ownerIpcUrl,
      runtimeRedirects: [...runtimeRedirects.entries()], childProcessMockUrl: pathToFileURL(mocks.childProcessPath).href,
      moduleMockUrl: pathToFileURL(mocks.modulePath).href }), { mode: 0o600, flag: 'wx' });

    const fixtures = [];
    for (const scenario of ['normal', 'replace-pg', 'replace-root', 'drop-after-arm', 'owned-processes-remaining', 'backend-spawn-error',
      'loss-during-initdb', 'loss-during-pg-start', 'loss-during-createdb', 'loss-during-admission', 'root-replace-at-admission']) {
      const fixture = await makeFixture(scratch, scenario, release, sourceProof, publicAuthFixtureIdentity, PUBLIC_AUTH);
      roots.push(fixture.root); fixtures.push(fixture);
      fixture.context.toolchain.postgresSha256 = publicAuthPostgresProof(fixture.pgBin);
    }
    // Rewrite the mocked proof source before the runtime is spawned. This is
    // a test-only import seam; the actual runtime entrypoint remains untouched.
    const sandboxSource = readFileSync(mocks.sandboxPath, 'utf8');
    assert.ok(sandboxSource.includes("process.env.PAUTH_TEST_SCENARIO"));
    const runtimeLoader = readFileSync(loaderPath, 'utf8');
    assert.ok(runtimeLoader.includes('registerHooks'));

    for (const fixture of fixtures) {
      // Each child receives its actual hashed tool manifest as the parent-held binding.
      const actualPgHash = publicAuthPostgresProof(fixture.pgBin);
      fixture.context.toolchain.postgresSha256 = actualPgHash;
      t.diagnostic('owned runtime fixture scenario: ' + fixture.scenario);
      const closeRace = fixture.scenario === 'normal';
      let result;
      try { result = await runRuntimeCase(fixture, loaderPath, { eagerClose: closeRace }); }
      catch (error) {
        const phases = traceLines(fixture.trace).filter(value => /^[a-z-]+$/.test(value));
        t.diagnostic('owned runtime fixed phases: ' + phases.join(','));
        error.message = `scenario ${fixture.scenario} failed; ${error.message}; observed fixed phases: ${phases.join(',')}`;
        throw error;
      }
      assert.ok(result.outcome);
    }
  } finally {
    hook?.deregister();
    for (const root of roots) {
      try { rmSync(root, { recursive: true, force: true }); } catch {}
      try { rmSync(root + '-held', { recursive: true, force: true }); } catch {}
    }
    try { rmSync(scratch, { recursive: true, force: true }); } catch {}
  }
});
