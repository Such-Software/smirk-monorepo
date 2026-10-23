import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { constants } from 'node:fs';
import { open, lstat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium, firefox } from '@playwright/test';
import { admit as storageAdmission, bounded, withProfile } from './basicswap-protocol-storage.mjs';
import { runCheck } from './basicswap-suite.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const owned = new Set();
let interrupted = false;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const phases = new Set(['not_started', 'create_reserve_materialize', 'readback_refusals', 'terminal_abort',
  'commit_then_revoke', 'queued_cancel', 'ignored_promise', 'cleanup_timeout', 'quota_durability_fence',
  'bigint_orphan_reentrancy', 'complete']);

export function admit(args, env = process.env) {
  storageAdmission([], env);
  if (args.length !== 2 || args[0] !== '--pkg' || !isAbsolute(args[1])) {
    throw new Error('Bridge runner requires exactly one absolute --pkg path.');
  }
  return { pkg: resolve(args[1]), browsers: ['chromium', 'firefox'] };
}
export function allowedRequest(url, origin) {
  try {
    const v = new URL(url);
    return v.origin === origin && !v.username && !v.password && !v.search && !v.hash
      && ['/', '/fixture.js', '/swap_core_bg.wasm'].includes(v.pathname);
  } catch { return false; }
}
async function bytes(path, max) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size <= 0n || before.size > BigInt(max)) throw new Error('Bridge artifact size or kind refused.');
    const result = await handle.readFile(); const after = await handle.stat({ bigint: true });
    if (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some(key => before[key] !== after[key]) || BigInt(result.length) !== before.size) {
      throw new Error('Bridge artifact changed while reading.');
    }
    return result;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Bridge artifact')) throw error;
    const cause = ['ENOENT', 'EACCES', 'ELOOP', 'ENOTDIR'].includes(error?.code) ? error.code : 'unknown';
    throw new Error(`Bridge artifact unavailable (${cause}).`);
  } finally { await handle?.close(); }
}
export async function artifacts(pkg) {
  let directory;
  try { directory = await lstat(pkg); } catch { throw new Error('Bridge package directory unavailable.'); }
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('Bridge package directory kind refused.');
  const js = await bytes(join(pkg, 'swap_core.js'), 4 * 1024 * 1024);
  const wasm = await bytes(join(pkg, 'swap_core_bg.wasm'), 16 * 1024 * 1024);
  let module;
  try { module = await WebAssembly.compile(wasm); } catch { throw new Error('Bridge WASM artifact is invalid.'); }
  const exports = new Set(WebAssembly.Module.exports(module).filter(value => value.kind === 'function').map(value => value.name));
  for (const name of ['protocol_bridge_decoder_checks', 'protocol_bridge_fixture_namespace', 'protocol_bridge_fixture_observe',
    'protocolvaultbridgefixture_new', 'protocolvaultbridgefixture_create', 'protocolvaultbridgefixture_reserve',
    'protocolvaultbridgefixture_materialize', 'protocolvaultbridgefixture_cancel', 'protocolvaultbridgefixture_quiesce']) {
    if (!exports.has(name)) throw new Error('Bridge WASM fixture exports are absent.');
  }
  return { js, wasm, manifest: { javascript: { sha256: sha256(js), bytes: js.length }, wasm: { sha256: sha256(wasm), bytes: wasm.length } } };
}

export async function bundle(pkg, admitted) {
  const host = join(root, 'packages/core/src/swaps/basicswap/protocol-bridge-host.ts');
  const driver = join(root, 'packages/e2e/fixtures/basicswap-protocol-vault-bridge.ts');
  // One bundle means the generated Rust imports and the fixture share the same sealed registry.
  const source = `import * as wasm from 'smirk-fixture-wasm-module';
    import { createProtocolBridgeHost } from ${JSON.stringify(host)};
    import { bind } from ${JSON.stringify(driver)};
    globalThis.protocolVaultBridgeReady = (async () => {
      const response = await fetch('/swap_core_bg.wasm', {cache:'no-store'});
      if (!response.ok) throw new Error('Bridge WASM route unavailable.');
      await wasm.default({module_or_path:await response.arrayBuffer()});
      globalThis.protocolVaultBridge = bind(wasm, createProtocolBridgeHost);
      return true;
    })();`;
  const result = await build({ stdin: { contents: source, loader: 'ts', resolveDir: root }, bundle: true,
    write: false, format: 'esm', platform: 'browser', alias: { '@smirk/internal/protocol-bridge-host': host },
    plugins: [{ name: 'admitted-wasm-bindings', setup(builder) {
      builder.onResolve({ filter: /^smirk-fixture-wasm-module$/ }, () => ({ path: 'bindings', namespace: 'admitted' }));
      builder.onLoad({ filter: /^bindings$/, namespace: 'admitted' }, () => ({ contents: admitted.js, loader: 'js', resolveDir: pkg }));
    } }] });
  // Recheck both inputs after bundling; no different generated module may be admitted silently.
  const after = await artifacts(pkg);
  assert.deepEqual(after.manifest, admitted.manifest, 'Bridge artifacts changed during bundling.');
  return result.outputFiles[0].contents;
}
async function serve(script, wasm) {
  const files = new Map([
    ['/', ['<script type="module" src="/fixture.js"></script>', 'text/html']],
    ['/fixture.js', [script, 'text/javascript']], ['/swap_core_bg.wasm', [wasm, 'application/wasm']],
  ]);
  const server = createServer((request, response) => {
    const content = files.get(request.url);
    if (request.method !== 'GET' || !content) { response.writeHead(404).end(); return; }
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('Content-Type', content[1]);
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'");
    response.end(content[0]);
  });
  await bounded(new Promise((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes); }), 'bridge fixture listen');
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
async function pageAt(context, origin) {
  await context.route('**/*', route => allowedRequest(route.request().url(), origin) ? route.continue() : route.abort());
  const page = await context.newPage(); await page.goto(origin);
  assert.equal(await bounded(page.evaluate(() => globalThis.protocolVaultBridgeReady), 'bridge initialization'), true);
  return page;
}
function engine(name) {
  return { async launchPersistentContext(...args) {
    if (interrupted) throw new Error('Bridge runner interrupted.');
    const context = await { chromium, firefox }[name].launchPersistentContext(...args);
    owned.add(context); context.once('close', () => owned.delete(context)); return context;
  } };
}
export async function main(args = process.argv.slice(2)) {
  const options = admit(args); const admitted = await artifacts(options.pkg); const script = await bundle(options.pkg, admitted);
  const { server, origin } = await serve(script, admitted.wasm); const results = [];
  try {
    for (const name of options.browsers) {
      const properties = []; let version;
      await withProfile(engine(name), async (context, restart) => {
        const page = await pageAt(context, origin); version = context.browser()?.version() ?? await page.evaluate(() => navigator.userAgent);
        console.log(JSON.stringify({ engine: name, version, phase: 'started', headless: true, artifacts: admitted.manifest }));
        try { properties.push(...await bounded(page.evaluate(() => protocolVaultBridge.localChecks()), `${name} Rust bridge properties`, 60_000)); }
        catch {
          let phase = 'unknown';
          try { const value = await bounded(page.evaluate(() => protocolVaultBridge.phase()), 'bridge phase observation', 2000); if (phases.has(value)) phase = value; } catch { /* Unknown remains unknown. */ }
          console.error(JSON.stringify({ engine: name, phase, result: 'failed' }));
          throw new Error('Actual Rust browser storage property failed; bounded phase retained.');
        }
        const other = await pageAt(context, origin); const pages = [page, other];
        const acquired = await Promise.all(pages.map(p => p.evaluate(() => protocolVaultBridge.hold(50))));
        assert.equal(acquired.filter(Boolean).length, 1, 'Two real Rust actors acquired one namespace.');
        await pages[acquired[0] ? 0 : 1].evaluate(() => protocolVaultBridge.releaseHeld());
        assert.ok((await Promise.all([page.evaluate(() => protocolVaultBridge.hold(51)), other.evaluate(() => protocolVaultBridge.hold(52))])).every(Boolean));
        await Promise.all(pages.map(p => p.evaluate(() => protocolVaultBridge.releaseHeld())));
        properties.push('two same-origin real Rust actors permit one namespace author and independent distinct namespaces');
        const before = await page.evaluate(() => protocolVaultBridge.observe(50));
        const restarted = await pageAt(await restart(), origin);
        await restarted.evaluate(() => protocolVaultBridge.createRefuses(50));
        await restarted.evaluate(() => protocolVaultBridge.createRefuses(194));
        assert.deepEqual(await restarted.evaluate(() => protocolVaultBridge.observe(50)), before);
        properties.push('browser restart authenticates the Rust checkpoint and cannot reopen record or orphan for authoring');
      });
      for (const method of ['lateOpen', 'blockedOpen']) {
        await withProfile(engine(name), async context => {
          const page = await pageAt(context, origin);
          if (method === 'blockedOpen') { assert.equal(await page.evaluate(() => protocolVaultBridge.hold(72)), true); await page.evaluate(() => protocolVaultBridge.releaseHeld()); }
          await bounded(page.evaluate(key => protocolVaultBridge[key](), method), `${name} ${method}`);
        });
        properties.push(method === 'lateOpen' ? 'canceled late open remains host-owned and creates no late Rust fence'
          : 'blocked open remains host-owned through actual terminal version failure');
      }
      const result = { engine: name, version, properties, headless: true, actualRustAsyncVault: true,
        sameRealm: true, syntheticKeysOnly: true, physicalDurabilityQualified: false, walletCustodyQualified: false,
        applicationActivation: false, fundingAuthority: false, artifacts: admitted.manifest, bundleSha256: sha256(script) };
      results.push(result); console.log(JSON.stringify(result));
    }
    return results;
  } finally {
    server.closeAllConnections(); await bounded(new Promise(resolve => server.close(resolve)), 'bridge server cleanup unknown', 5000);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args[0] === '--owned-browser-child') {
    const stop = () => { interrupted = true; for (const context of owned) void bounded(context.close(), 'interrupted cleanup unknown', 5000).catch(() => {}); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    main(args.slice(1)).catch(error => { console.error(error instanceof Error ? error.message : 'Bridge runner failed.'); process.exitCode = 1; })
      .finally(() => { process.off('SIGINT', stop); process.off('SIGTERM', stop); });
  } else {
    try {
      admit(args); await artifacts(resolve(args[1]));
      await runCheck({ id: 'rust-protocol-browser-storage', command: process.execPath,
        args: [fileURLToPath(import.meta.url), '--owned-browser-child', ...args] }, { timeoutMs: 240_000 });
    } catch (error) { console.error(error instanceof Error ? error.message : 'Bridge runner refused.'); process.exitCode = 1; }
  }
}
