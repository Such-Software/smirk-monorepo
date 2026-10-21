/** Explicit Mac-only disposable lane. --check never launches a wallet/browser. */
import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE, assertFundlessEnvironment, backendBuildTarget, backendBinaryProof, proveRelease } from '../fixtures/fundless-release.mjs';
import { availablePort, assertSandboxInheritance, privateCommand, proveSandbox, sandboxProfile } from '../fixtures/fundless-sandbox.mjs';
import { startFundlessProxy } from '../fixtures/fundless-proxy.mjs';
import { permissionOriginHtml } from '../fixtures/fundless-origin.mjs';
import { FundlessRefusal, privateFailureReason } from '../fixtures/fundless-error.mjs';
import { assertGameSource, assertInvoiceGameSource, gameEnvironment, assertGameHealth, gameDatabaseAssertion } from '../fixtures/fundless-game.mjs';
import { startInvoiceRpc, invoiceEnvironment, assertInvoiceHealth, invoiceDatabaseAssertion } from '../fixtures/fundless-invoice.mjs';
import { safeErrorClass, describeErrorClass, safeLabel } from '../fixtures/failure-record.mjs';

const SELF = fileURLToPath(import.meta.url);
const E2E = dirname(dirname(SELF));
const require = createRequire(import.meta.url);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fail = reason => { throw new FundlessRefusal(reason); };
let privateRoot, phase = 'input';
const PHASES = new Set(['input', 'source', 'network', 'artifact', 'game-dependencies', 'build', 'postgres-init', 'postgres-start', 'database-create', 'backend-start', 'game-start', 'origin-proxy', 'browser', 'database-check', 'cleanup']);

function noDotenv(directory) {
  for (let at = directory; ; at = dirname(at)) {
    if (existsSync(join(at, '.env'))) fail('The fixture refuses a dotenv file in its working directory or ancestors.');
    if (dirname(at) === at) break;
  }
}

function assertBackendSource(source) {
  const git = args => execFileSync('/usr/bin/git', ['-C', source, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' } }).trim();
  try {
    if (git(['rev-parse', 'HEAD']) !== RELEASE.backendSource || git(['status', '--porcelain', '--untracked-files=all'])) {
      fail('Backend source must be a clean separate worktree at the reviewed fixture pin.');
    }
  } catch { fail('Backend source is not a clean readable worktree at the reviewed fixture pin.'); }
  noDotenv(source);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  let timer;
  const clean = await Promise.race([exited.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })]);
  clearTimeout(timer);
  if (!clean) {
    child.kill('SIGKILL');
    let killTimer;
    const killed = await Promise.race([exited.then(() => true), new Promise(resolve => { killTimer = setTimeout(() => resolve(false), 5000); })]);
    clearTimeout(killTimer);
    if (!killed) fail('The private backend process did not exit during cleanup.');
  }
}

async function inside(root) {
  if (!/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+$/.test(root) || realpathSync(root) !== root ||
      (lstatSync(root).mode & 0o077) !== 0 || lstatSync(root).uid !== process.getuid?.()) fail('A new owner-only private fixture directory is required.');
  privateRoot = root;
  writeFileSync(join(root, 'runtime-started.json'), JSON.stringify({ phase: 'input' }), { flag: 'wx', mode: 0o600 });
  const state = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8'));
  const { ports, forbiddenPort, source, pgBin, chromium, cargoHome, rustupHome, path, stage, buildHome, gameSource, npmCache } = state;
  const withInvoice = stage === 'invoice-denial' || stage === 'invoice-browser-check';
  const withGame = stage === 'game-login' || stage === 'game-browser-check' || withInvoice;
  const invoiceLinked = stage === 'invoice-denial';
  const health = withInvoice ? assertInvoiceHealth : assertGameHealth;
  const sourceAdmission = withInvoice ? assertInvoiceGameSource : assertGameSource;
  const backendUrl = `http://127.0.0.1:${ports[0]}/api/v1`;
  const originUrl = `http://127.0.0.1:${ports[1]}`;
  const socketDir = join(root, 'socket');
  const env = { HOME: root, TMPDIR: root, MAC_CHROMIUM_TMPDIR: root, PATH: path, LANG: 'C', LC_ALL: 'C' };
  phase = 'source'; assertBackendSource(source); noDotenv(root);
  if (withGame) sourceAdmission(gameSource);
  phase = 'network';
  await assertSandboxInheritance(ports[0], forbiddenPort, join(root, 'native-inherited-failure.json'));
  // Source-only artifact proof is repeated inside the inherited boundary.
  phase = 'artifact';
  const { proveBuild } = await import('../fixtures/E-swaps-build.mjs');
  proveBuild({ distDir: join(root, 'extension'), zipPath: join(root, 'release.zip'), expectZipSha256: RELEASE.zipSha256 });
  let gameDependencies;
  if (withGame) {
    phase = 'game-dependencies';
    const before = sourceAdmission(gameSource);
    const userConfig = join(root, 'npm-user.rc'), globalConfig = join(root, 'npm-global.rc');
    writeFileSync(userConfig, '', { flag: 'wx', mode: 0o600 });
    writeFileSync(globalConfig, '', { flag: 'wx', mode: 0o600 });
    await privateCommand('npm', ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: join(gameSource, 'src'), timeout: 120000, diagnose: true, env: { ...env,
        NPM_CONFIG_CACHE: npmCache, NPM_CONFIG_USERCONFIG: userConfig, NPM_CONFIG_GLOBALCONFIG: globalConfig,
        NPM_CONFIG_LOGS_MAX: '0', NPM_CONFIG_LOGS_DIR: join(root, 'npm-logs'), NPM_CONFIG_UPDATE_NOTIFIER: 'false',
      },
    });
    const after = sourceAdmission(gameSource);
    if (after.lockSha256 !== before.lockSha256) fail('Wowngeon lockfile changed during offline dependency installation.');
    gameDependencies = { ...after, verification: 'npm-ci-offline-ignore-scripts' };
  }
  const target = backendBuildTarget(buildHome);
  phase = 'build';
  await privateCommand('cargo', ['build', '--locked', '--offline', '--bin', 'smirk-backend-core', '--target-dir', target], {
    cwd: source, env: { ...env, CARGO_HOME: cargoHome, RUSTUP_HOME: rustupHome }, timeout: 900000, diagnose: true,
  });
  assertBackendSource(source);
  writeFileSync(join(root, 'backend-build.json'), JSON.stringify(backendBinaryProof(target)), { flag: 'wx', mode: 0o600 });
  const pgDir = join(root, 'postgres');
  const pgCtl = join(pgBin, 'pg_ctl');
  const dbEnv = { ...env, PGHOST: socketDir, PGUSER: 'fixture', PGDATABASE: 'fixture', PGPORT: '5432' };
  let pgMayRun = false, backend, game, proxy, origin, invoiceRpc, primary;
  let gameFailed = false;
  const assertGameAlive = () => {
    if (withGame && (!game || gameFailed || game.exitCode !== null || game.signalCode !== null)) fail('The intended disposable Wowngeon process is not alive.');
  };
  const cleanup = [];
  try {
    phase = 'postgres-init';
    await privateCommand(join(pgBin, 'initdb'), ['-D', pgDir, '--auth-local=trust', '--auth-host=reject', '--no-locale', '--encoding=UTF8', '-U', 'fixture'], { env });
    phase = 'postgres-start';
    pgMayRun = true;
    await privateCommand(pgCtl, ['-D', pgDir, '-o', `-k ${socketDir} -h '' -p 5432`, '-l', '/dev/null', '-w', 'start'], { env, managedDaemon: true });
    phase = 'database-create';
    await privateCommand(join(pgBin, 'createdb'), ['fixture'], { env: dbEnv });
    const backendEnv = {
      ...env, ENVIRONMENT: 'development', SERVER_HOST: '127.0.0.1', SERVER_PORT: String(ports[0]),
      DATABASE_URL: `postgresql://fixture@localhost/fixture?host=${encodeURIComponent(socketDir)}&port=5432`,
      PUBLIC_API_URL: backendUrl, RUST_LOG: 'off', FEATURE_NOSTR_IDENTITY: 'true',
      REGISTRATION_REQUIRE_INVITE: 'false', REGISTRATION_REQUIRE_PAYMENT: 'false', FEATURE_POW: 'false', POW_REQUIRED: 'false',
      ...Object.fromEntries(['FEATURE_BTC', 'FEATURE_LTC', 'FEATURE_XMR', 'FEATURE_WOW', 'FEATURE_GRIN', 'FEATURE_PRICES',
        'FEATURE_TIPS', 'FEATURE_TARGETED_TIPS', 'FEATURE_GRIN_RELAY', 'RELAY_ENABLED', 'PREMIUM_ENABLED', 'FEED_ENABLED',
        'ADMIN_ENABLED', 'ERASURE_ENABLED', 'PUBLIC_LANDING_ENABLED', 'PUBLIC_STATS_ENABLED', 'SMIRK_SWAPS_THORCHAIN_ENABLED', 'SWAPS_NONLOGS_ENABLED'].map(key => [key, 'false'])),
      ...Object.fromEntries(['JWT_SECRET', 'SEED_FINGERPRINT_PEPPER', 'REFRESH_TOKEN_PEPPER', 'IP_SALT'].map(key => [key, randomBytes(32).toString('hex')])),
    };
    phase = 'backend-start';
    backend = spawn(join(target, 'debug', 'smirk-backend-core'), [], { cwd: root, env: backendEnv, stdio: 'ignore' });
    let failed = false; backend.once('error', () => { failed = true; });
    let ready = false;
    for (let attempt = 0; attempt < 200; attempt++) {
      if (failed || backend.exitCode !== null || backend.signalCode !== null) fail('The private backend exited before capabilities were available.');
      try { ready = (await fetch(`${backendUrl}/capabilities`, { signal: AbortSignal.timeout(500), redirect: 'error' })).ok; } catch { /* Bounded startup wait. */ }
      if (ready) break;
      await sleep(100);
    }
    if (!ready) fail('The private backend capability endpoint did not become ready.');
    if (withGame) {
      phase = 'game-start';
      await privateCommand(join(pgBin, 'createdb'), ['wowngeon'], { env: dbEnv });
      if (withInvoice) invoiceRpc = await startInvoiceRpc(ports[3]);
      game = spawn(process.execPath, [join(gameSource, 'src', 'index.js')], {
        cwd: join(gameSource, 'src'), env: withInvoice
          ? invoiceEnvironment(env, { socketDir, port: ports[1], origin: originUrl, rpcUrl: invoiceRpc.url })
          : gameEnvironment(env, { socketDir, port: ports[1], origin: originUrl }), stdio: 'ignore',
      });
      game.once('error', () => { gameFailed = true; });
      let ready = false, lastHealthFailure = 'local readiness has not been observed';
      for (let attempt = 0; attempt < 300; attempt++) {
        assertGameAlive();
        try { await health(originUrl); ready = true; } catch (error) { lastHealthFailure = privateFailureReason(error); }
        if (ready) break;
        await sleep(100);
      }
      if (!ready) fail(`Wowngeon did not establish readiness before the browser stage: ${lastHealthFailure}`);
    }
    phase = 'origin-proxy';
    if (!withGame) {
      origin = createServer((_request, response) => { response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }); response.end(permissionOriginHtml(backendUrl)); });
      await new Promise((resolve, reject) => { origin.once('error', reject); origin.listen(ports[1], '127.0.0.1', resolve); });
    }
    proxy = await startFundlessProxy({ port: ports[2], backendUrl, originUrl });
    phase = 'browser';
    assertGameAlive();
    if (failed || backend.exitCode !== null || backend.signalCode !== null) fail('The intended disposable backend exited before the browser stage.');
    await privateCommand(process.execPath, [require.resolve('@playwright/test/cli'), 'test', '-c', join(E2E, withInvoice ? 'fundless-invoice.config.ts' : 'fundless-release.config.ts')], {
      cwd: root, timeout: withInvoice ? 330000 : 240000, env: {
        ...env, FUNDLESS_ROOT: root, FUNDLESS_BACKEND_URL: backendUrl, FUNDLESS_ORIGIN_URL: originUrl,
        FUNDLESS_PROXY_URL: proxy.server, FUNDLESS_CHROMIUM: chromium, FUNDLESS_DENIED_PORT: String(forbiddenPort),
        FUNDLESS_STAGE: stage,
        E2E_PRIVATE_LOG: join(root, 'private-result.jsonl'),
        PLAYWRIGHT_NO_COPY_PROMPT: '1', E2E_MIN_EXECUTED: 'selected',
      },
    }).catch(error => {
      if (error.ownedProcessesRemaining) throw error;
      // Consume only the existing private reporter's shaped class/source fields.
      // No subprocess output, assertion values, DOM or request data is read.
      const file = join(root, 'private-result.jsonl');
      if (existsSync(file) && lstatSync(file).size <= 65536) {
        const records = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
        const record = records.find(value => value.type === 'failure' || value.type === 'runner-error');
        if (record?.errors?.length) {
          const cause = describeErrorClass(safeErrorClass(record.errors[0]));
          const at = record.failedCall?.at;
          const site = typeof at === 'string' && /^[A-Za-z0-9_.-]{1,72}\.[cm]?[jt]sx?:\d{1,6}$/.test(at) ? `; call at ${at}` : '';
          const steps = (Array.isArray(record.steps) ? record.steps : []).slice(-8)
            .map(step => safeLabel(step?.label)).filter(Boolean);
          const refusal = new FundlessRefusal(`Private browser check refused: ${cause}${site}${steps.length ? `; steps ${steps.join(' / ')}` : ''}.`);
          refusal.ownedProcessesRemaining = error.ownedProcessesRemaining;
          throw refusal;
        }
      }
      throw error;
    });
    if (failed || backend.exitCode !== null || backend.signalCode !== null) fail('The intended disposable backend exited during the browser stage.');
    assertGameAlive();
    if (proxy.counts.matchedFinancialPaths !== 0) fail('The fixture proxy observed a blocked financial-path request.');
    // Only public counts leave the DB. User/account values never leave it.
    phase = 'database-check';
    const expected = stage === 'permissions' || stage === 'game-login' || invoiceLinked ? 1 : 0;
    const count = execFileSync(join(pgBin, 'psql'), ['-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t', '-c', `SELECT count(*) = ${expected} FROM users`], {
      env: { ...dbEnv, PGOPTIONS: '-c statement_timeout=3000 -c lock_timeout=1000 -c default_transaction_read_only=on' },
      timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (count !== 't') fail('The disposable backend identity count differs from the selected fixture stage.');
    if (withGame) {
      await health(originUrl);
      const gameCount = execFileSync(join(pgBin, 'psql'), ['-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t', '-c', withInvoice ? invoiceDatabaseAssertion(invoiceLinked) : gameDatabaseAssertion(stage === 'game-login')], {
        env: { ...dbEnv, PGDATABASE: 'wowngeon', PGOPTIONS: '-c statement_timeout=3000 -c lock_timeout=1000 -c default_transaction_read_only=on' },
        timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (gameCount !== 't') fail('Wowngeon private database identity/challenge evidence or zero-money assertion failed.');
      assertGameAlive(); sourceAdmission(gameSource);
    }
    if (invoiceRpc && (invoiceRpc.counts.addresses !== 1 || invoiceRpc.counts.refused !== 0 || invoiceRpc.counts.sendOrRelay !== 0)) fail('The local invoice RPC did not observe exactly one allocation and zero refused or send/relay calls.');
    if (failed || backend.exitCode !== null || backend.signalCode !== null) fail('The intended disposable backend exited before the database assertion completed.');
    writeFileSync(join(root, 'runtime-result.json'), JSON.stringify({ identities: expected, intendedBackendAlive: true,
      ...(withGame ? { game: { source: gameDependencies.source, dependencies: gameDependencies, intendedProcessAlive: true, databaseAssertions: true, linkedUsers: stage === 'game-login' || invoiceLinked ? 1 : 0 } } : {}),
      ...(withInvoice ? { independentLocalFixture: true, pendingInvoices: 1, rpcDouble: { ...invoiceRpc.counts } } : {}),
      proxyObservedMatchedFinancialPaths: proxy.counts.matchedFinancialPaths }), { flag: 'wx', mode: 0o600 });
  } catch (error) { primary = error; }
  finally {
    if (primary?.ownedProcessesRemaining) writeFileSync(join(root, 'cleanup-unknown'), '1', { mode: 0o600 });
    try { await proxy?.close(); } catch { cleanup.push('proxy close failed'); }
    if (origin) try { origin.closeAllConnections(); await new Promise((resolve, reject) => origin.close(error => error ? reject(error) : resolve())); } catch { cleanup.push('origin close failed'); }
    try { await stopChild(backend); } catch { cleanup.push('backend stop failed'); }
    try { await stopChild(game); } catch { cleanup.push('Wowngeon stop failed'); }
    try { await invoiceRpc?.close(); } catch { cleanup.push('local invoice RPC close failed'); }
    if (pgMayRun) {
      try { await privateCommand(pgCtl, ['-D', pgDir, '-m', 'fast', '-w', 'stop'], { env }); }
      catch {
        cleanup.push('private PostgreSQL stop failed');
        try { await privateCommand(pgCtl, ['-D', pgDir, '-m', 'immediate', '-w', 'stop'], { env }); } catch { /* Preserve the first cleanup refusal. */ }
      }
    }
  }
  if (primary) {
    if (cleanup.length) fail(`${privateFailureReason(primary)} Cleanup also refused: ${cleanup.join(', ')}.`);
    throw primary;
  }
  if (cleanup.length) fail(`Fixture cleanup refused: ${cleanup.join(', ')}.`);
}

async function main() {
  const [mode, zipPath, source, pgBin, gameSource] = process.argv.slice(2);
  if (mode === '--inside') { await inside(zipPath); return; }
  if (!['--check', '--browser-check', '--permissions', '--game-browser-check', '--game-login', '--invoice-browser-check', '--invoice-denial'].includes(mode) || !zipPath) fail('Use --check RELEASE_ZIP or --browser-check/--permissions RELEASE_ZIP CLEAN_PINNED_BACKEND_SOURCE PG_BIN; --game-browser-check/--game-login also require CLEAN_PINNED_GAME_SOURCE; separate --invoice-browser-check/--invoice-denial use an independent local RPC double.');
  const withInvoice = mode === '--invoice-denial' || mode === '--invoice-browser-check';
  const withGame = mode === '--game-login' || mode === '--game-browser-check' || withInvoice;
  const sourceAdmission = withInvoice ? assertInvoiceGameSource : assertGameSource;
  if (process.platform !== 'darwin') fail('This explicit fundless release lane is macOS-only.');
  assertFundlessEnvironment();
  const root = mkdtempSync('/private/tmp/smirk-fundless-');
  let primary, result, cleanupComplete = false;
  try {
    noDotenv(root); mkdirSync(join(root, 'socket'), { mode: 0o700 });
    phase = 'artifact';
    const proof = proveRelease(zipPath, join(root, 'extension'));
    const ports = [];
    while (ports.length < (withInvoice ? 5 : 4)) { const port = await availablePort(); if (!ports.includes(port)) ports.push(port); }
    const forbiddenPort = ports.pop();
    phase = 'network';
    const network = await proveSandbox({ ports, forbiddenPort, socketDir: join(root, 'socket') });
    if (mode !== '--check') {
      if (!source || !pgBin) fail('A clean pinned backend source and PostgreSQL binary directory are required.');
      assertBackendSource(source);
      if (withGame) sourceAdmission(gameSource);
      for (const file of ['initdb', 'pg_ctl', 'createdb', 'psql']) if (!existsSync(join(pgBin, file))) fail('Required PostgreSQL fixture tools are missing.');
      const { chromium } = require('@playwright/test');
      const browser = chromium.executablePath();
      if (!existsSync(browser)) fail('The pinned Playwright Chromium installation is unavailable.');
      copyFileSync(zipPath, join(root, 'release.zip'));
      writeFileSync(join(root, 'state.json'), JSON.stringify({ ports, forbiddenPort, source, pgBin, chromium: browser,
        stage: mode.slice(2), ...(withGame ? { gameSource } : {}),
        npmCache: join(process.env.HOME, '.npm'),
        buildHome: process.env.HOME, path: process.env.PATH ?? '/usr/bin:/bin', cargoHome: process.env.CARGO_HOME ?? join(process.env.HOME, '.cargo'), rustupHome: process.env.RUSTUP_HOME ?? join(process.env.HOME, '.rustup') }), { mode: 0o600, flag: 'wx' });
      try {
        phase = 'runtime-launch';
        await privateCommand('/usr/bin/sandbox-exec', ['-p', sandboxProfile(ports, join(root, 'socket')), process.execPath, SELF, '--inside', root], { timeout: 1500000, processGroup: true, diagnose: true, label: 'sandbox-runtime' });
      } catch (error) {
        if (error.ownedProcessesRemaining) throw error;
        const file = join(root, 'safe-failure.json');
        if (existsSync(file)) {
          const receipt = JSON.parse(readFileSync(file, 'utf8'));
          if (PHASES.has(receipt.phase) && typeof receipt.reason === 'string') {
            const refusal = new FundlessRefusal(`Private ${receipt.phase} phase refused: ${receipt.reason}`);
            refusal.ownedProcessesRemaining = error.ownedProcessesRemaining;
            throw refusal;
          }
        }
        throw new FundlessRefusal(`Private runtime launch refused (${existsSync(join(root, 'runtime-started.json')) ? 'child entered' : 'child entry unconfirmed'}): ${privateFailureReason(error)}`);
      }
    }
    // This is emitted only after all child cleanup succeeded.
    result = { status: 'passed', scope: withInvoice ? (mode === '--invoice-denial' ? 'independent-local-app-invoice-denial-only' : 'prewallet-independent-local-invoice-only') : mode === '--check' ? 'artifact-and-native-network-only' : mode === '--browser-check' ? 'prewallet-backend-selection-only' : mode === '--game-browser-check' ? 'prewallet-game-readiness-only' : mode === '--game-login' ? 'fresh-wowngeon-login-only' : 'fresh-permissions-only', release: RELEASE, artifact: proof, network };
    if (mode !== '--check') {
      result.backendBuild = JSON.parse(readFileSync(join(root, 'backend-build.json'), 'utf8'));
      result.runtime = JSON.parse(readFileSync(join(root, 'runtime-result.json'), 'utf8'));
    }
  } catch (error) { primary = error; }
  finally {
    let postgresStopped = true;
    // The outer owner retains cleanup intent if the sandbox child times out.
    if (mode !== '--check' && pgBin && existsSync(join(root, 'postgres', 'postmaster.pid'))) {
      try {
        await privateCommand(join(pgBin, 'pg_ctl'), ['-D', join(root, 'postgres'), '-m', 'immediate', '-w', 'stop'], { env: { HOME: root, PATH: '/usr/bin:/bin' } });
      } catch (error) { postgresStopped = false; if (!primary) primary = error; }
    }
    try {
      if (postgresStopped && !primary?.ownedProcessesRemaining && !existsSync(join(root, 'cleanup-unknown'))) {
        rmSync(root, { recursive: true, force: true });
        cleanupComplete = true;
      }
      else {
        // Preserve all private files while any owned-process cleanup is unknown.
        primary = new FundlessRefusal(`${privateFailureReason(primary)} Private fixture retained for cleanup.`);
      }
    } catch (error) { if (!primary) primary = error; }
  }
  if (primary) {
    if (cleanupComplete) throw new FundlessRefusal(`${privateFailureReason(primary)} Cleanup completed: owned children reaped, private PostgreSQL stopped or absent, fixture removed.`);
    throw primary;
  }
  console.log(JSON.stringify(result));
}

main().catch(error => {
  // All children are silent. Never forward backend/browser/subprocess errors.
  if (privateRoot) writeFileSync(join(privateRoot, 'safe-failure.json'), JSON.stringify({ phase, reason: privateFailureReason(error) }), { mode: 0o600 });
  console.error(privateFailureReason(error));
  process.exitCode = 1;
});
