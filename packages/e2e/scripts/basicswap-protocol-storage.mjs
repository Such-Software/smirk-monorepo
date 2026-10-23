import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium, firefox } from '@playwright/test';
import { runCheck } from './basicswap-suite.mjs';

const ownedContexts = new Set();
let interrupted = false;

export function admit(args, env = process.env) {
  if (args.length) throw new Error('Protocol storage runner accepts no options.');
  for (const name of ['PWDEBUG', 'DEBUG', 'NODE_OPTIONS', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH', 'PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH']) {
    if (env[name]) throw new Error('Protocol storage runner refuses execution overrides.');
  }
  return ['chromium', 'firefox'];
}

export function allowedRequest(url, origin) {
  try {
    const value = new URL(url);
    return value.origin === origin && !value.username && !value.password && !value.search && !value.hash
      && ['/', '/fixture.js', '/worker.js'].includes(value.pathname);
  } catch { return false; }
}

export async function bounded(work, label, timeoutMs = 30_000) {
  let timer;
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: deadline exceeded.`)), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

export async function withProfile(engine, work, cleanupMs = 5000) {
  const profile = await mkdtemp(join(tmpdir(), 'smirk-protocol-storage-'));
  let context;
  const close = async () => {
    if (!context) return;
    await bounded(context.close(), 'browser cleanup unknown', cleanupMs);
    ownedContexts.delete(context);
  };
  const restart = async () => {
    if (interrupted) throw new Error('Protocol storage runner interrupted.');
    await close();
    context = await engine.launchPersistentContext(profile, { headless: true, timeout: 30_000, serviceWorkers: 'block' });
    ownedContexts.add(context);
    context.setDefaultTimeout(15_000);
    return context;
  };
  try { return await work(await restart(), restart); }
  finally {
    // Keep the disposable profile when closure is unknown; deletion is not cleanup evidence.
    await close();
    await bounded(rm(profile, { recursive: true, force: true }), 'profile cleanup unknown', cleanupMs);
  }
}

async function serve() {
  const bundles = new Map();
  for (const [url, file, format, globalName] of [
    ['/fixture.js', 'basicswap-protocol-storage.ts', 'iife', 'protocolStorageFixture'],
    ['/worker.js', 'basicswap-protocol-storage-worker.ts', 'esm', undefined],
  ]) {
    const result = await build({ entryPoints: [fileURLToPath(new URL(`../fixtures/${file}`, import.meta.url))],
      bundle: true, write: false, format, globalName, platform: 'browser' });
    bundles.set(url, result.outputFiles[0].contents);
  }
  const server = createServer((request, response) => {
    const content = request.url === '/' ? '<script src="/fixture.js"></script>' : bundles.get(request.url);
    if (request.method !== 'GET' || content === undefined) { response.writeHead(404); response.end(); return; }
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', request.url === '/' ? 'text/html' : 'text/javascript');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'none'");
    response.end(content);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function pageAt(context, origin) {
  await context.route('**/*', (route) => allowedRequest(route.request().url(), origin) ? route.continue() : route.abort());
  const page = await context.newPage(); await page.goto(origin);
  return page;
}

export async function main(args = process.argv.slice(2)) {
  const names = admit(args);
  const { server, origin } = await serve();
  const results = [];
  try {
    for (const name of names) {
      const engine = { chromium, firefox }[name];
      const properties = [];
      let version;
      await withProfile(engine, async (context, restart) => {
        const page = await pageAt(context, origin);
        version = context.browser()?.version() ?? await page.evaluate(() => navigator.userAgent);
        console.log(JSON.stringify({ engine: name, version, phase: 'started', headless: true }));
        properties.push(...await bounded(page.evaluate(() => protocolStorageFixture.localChecks()), `${name} transaction properties`));
        try {
          properties.push(...await bounded(page.evaluate(() => protocolStorageFixture.workerChecks()), `${name} worker properties`));
        } catch (error) {
          let phase = 'unknown';
          try {
            const observed = await bounded(page.evaluate(() => protocolStorageFixture.workerPhase()), 'worker phase observation', 2000);
            if (['not_started', 'worker_ready', 'grant_reply', 'queued_write_submission', 'foreign_blocker_completion',
              'queued_abort_event', 'terminal_handler_drain', 'message_binding_refusals', 'complete'].includes(observed)) phase = observed;
          } catch { /* A failed diagnostic remains unknown and cannot change the test failure. */ }
          console.error(JSON.stringify({ engine: name, version, phase: 'worker_properties_failed', workerPhase: phase }));
          throw error;
        }
        const other = await pageAt(context, origin);
        const candidates = [page, other];
        const granted = await Promise.all(candidates.map((p) => p.evaluate(() => protocolStorageFixture.hold(50))));
        assert.equal(granted.filter(Boolean).length, 1, 'Same storage bucket must have one namespace grant.');
        const winner = candidates[granted[0] ? 0 : 1];
        await winner.evaluate(() => protocolStorageFixture.releaseHeld(true));
        await Promise.all([page.evaluate(() => protocolStorageFixture.hold(51)), other.evaluate(() => protocolStorageFixture.hold(52))])
          .then((values) => assert.ok(values.every(Boolean), 'Distinct namespaces must remain independent.'));
        await Promise.all(candidates.map((p) => p.evaluate(() => protocolStorageFixture.releaseHeld())));
        properties.push('two same-origin pages coordinate one namespace and isolate distinct namespaces');

        // A whole-host crash is separate from worker termination; no abort is inferred.
        const doomed = await pageAt(context, origin);
        assert.equal(await doomed.evaluate(() => protocolStorageFixture.hold(60)), true);
        await other.evaluate(() => protocolStorageFixture.startBlocker());
        await doomed.evaluate(() => protocolStorageFixture.abandonQueuedWrite());
        await doomed.close(); await other.evaluate(() => protocolStorageFixture.stopBlocker());
        await page.evaluate(() => protocolStorageFixture.createRefuses(60));
        const crash = await page.evaluate(() => protocolStorageFixture.stored(60));
        assert.ok(crash.state === 'held' || crash.state === 'released');
        properties.push('host termination during queued I/O cannot reauthorize the fenced namespace');

        const reopened = await pageAt(await restart(), origin);
        await reopened.evaluate(() => protocolStorageFixture.createRefuses(50));
        await reopened.evaluate(() => protocolStorageFixture.createRefuses(11));
        const digest = await reopened.evaluate(() => protocolStorageFixture.observe(50));
        assert.equal(digest, createHash('sha256').update(new Uint8Array(64).fill(19)).digest('hex'));
        properties.push('browser restart observes exact committed bytes but cannot create over record or orphan');
      });
      for (const [method, property] of [
        ['lateOpen', 'canceled late successful open remains tracked and mints no fence'],
        ['blockedOpen', 'blocked open retains accounting until terminal version failure'],
        ['versionChange', 'version change revokes and retains an uncertain release marker'],
      ]) {
        await withProfile(engine, async (context) => {
          const page = await pageAt(context, origin);
          // The fresh schema is created by the real adapter, not by a fixture migration.
          if (method === 'blockedOpen') { await page.evaluate(() => protocolStorageFixture.hold(41)); await page.evaluate(() => protocolStorageFixture.releaseHeld()); }
          await bounded(page.evaluate((key) => protocolStorageFixture[key](), method), `${name} ${method}`);
        });
        properties.push(property);
      }
      results.push({ engine: name, version, properties, headless: true, opaqueSyntheticRecordsOnly: true,
        physicalDurabilityQualified: false, applicationActivation: false });
      console.log(JSON.stringify(results.at(-1)));
    }
    return results;
  } finally {
    server.closeAllConnections();
    await bounded(new Promise((resolve) => server.close(resolve)), 'fixture server cleanup unknown', 5000);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--owned-browser-child') {
    const stop = () => {
      interrupted = true;
      for (const context of ownedContexts) void bounded(context.close(), 'interrupted browser cleanup unknown', 5000).catch(() => {});
    };
    process.once('SIGTERM', stop); process.once('SIGINT', stop);
    main([]).catch((error) => { console.error(error instanceof Error ? error.message : 'Protocol storage runner failed.'); process.exitCode = 1; })
      .finally(() => { process.off('SIGTERM', stop); process.off('SIGINT', stop); });
  } else {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGTERM', stop); process.once('SIGINT', stop);
    Promise.resolve().then(() => {
      admit(args);
      return runCheck({ id: 'protocol-storage', command: process.execPath,
        args: [fileURLToPath(import.meta.url), '--owned-browser-child'] },
      { timeoutMs: 240_000, cleanupGraceMs: 10_000, signal: controller.signal });
    }).catch((error) => { console.error(error instanceof Error ? error.message : 'Protocol storage runner failed.'); process.exitCode = 1; })
      .finally(() => { process.off('SIGTERM', stop); process.off('SIGINT', stop); });
  }
}
