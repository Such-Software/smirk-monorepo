import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

import { assertPrivateCapture, failureSite } from '../capture-policy.mjs';

assertPrivateCapture();
const root = fileURLToPath(new URL('../../../', import.meta.url));
// A separate empty browser profile for each case. Seed the real ledger on an
// inert extension page. Only the packaged popup can perform a successful release.
const args = process.argv.slice(2);
const upgrade = args[0] === '--upgrade-from';
if (upgrade && (!args[1] || args.length > 3)) {
  throw Error('Use --upgrade-from <release Chrome zip> [candidate extension directory]');
}
const candidate = resolve((upgrade ? args[2] : args.find(arg => arg !== '--themes')) ||
  process.env.EXTENSION_DIST || join(root, 'packages/extension/dist'));
const temp = await mkdtemp(join(tmpdir(), 'smirk-unsigned-'));
const previous = join(temp, 'previous');
const source = join(temp, 'source');
const ext = upgrade ? join(temp, 'extension') : candidate;

// Bind interruption injection to the source and WASM of the public release.
// Never run an arbitrary archive or patch either popup.
async function prepareUpgrade() {
  const zip = await readFile(resolve(args[1]));
  if (createHash('sha256').update(zip).digest('hex') !==
      '5be34861898791bc4a922613d30d3baf16744c340bfdafa4142c2e711feec0fb') {
    console.error('Archive digest mismatch. Use the published Smirk 0.3.5 Chrome zip.');
    throw Error('Unexpected baseline');
  }
  await mkdir(source);
  const archive = execFileSync('git', ['archive', '3242ae022d01121d869ec34e3f51a1e8260d04fa',
    'packages/core/src', 'packages/assets/src', 'packages/extension/src', 'packages/wasm/src',
    'packages/ui/src', 'packages/swap/src', 'packages/e2e/fixtures/privacy-unsigned.tsx',
    'packages/e2e/fixtures/privacy-payment-fixture.ts', 'tsconfig.base.json'],
    { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-', '-C', source], { input: archive });
  await symlink(join(root, 'node_modules'), join(source, 'node_modules'), 'dir');
  await symlink('src', join(source, 'packages/core/dist'), 'dir');
  const file = join(temp, 'release.zip');
  await writeFile(file, zip);
  execFileSync('unzip', ['-q', file, '-d', previous]);
  console.log('Verified 0.3.5 Chrome archive for upgrade to 0.3.6');
}

async function bundle(root, ext) {
  const aliases = Object.fromEntries(
    ['native-first-leader-platform', 'native-ordinary-leader-platform', 'ready-backup-file-platform'].map((name) => [
      '@smirk/internal/' + name,
      join(
        root,
        'packages/extension/src/popup',
        name === 'ready-backup-file-platform' ? 'native-ready-backup-file-platform.ts' : name + '.ts',
      ),
    ]),
  );
  for (const [name, path] of Object.entries({
    'core/internal/wallet-authority': 'core/src/internal/wallet-authority',
    'core/internal/captured-storage': 'core/src/state/platform',
    'core/internal/send-broadcast-checkpoint': 'core/src/payments/send-broadcast-checkpoint',
    core: 'core/src/index',
    wasm: 'wasm/src/index',
    ui: 'ui/src/index',
    assets: 'assets/src/index',
  }))
    aliases['@smirk/' + name] = join(root, 'packages', path + '.ts');
  const pkg = join(ext, 'wasm');
  const js = await readFile(join(pkg, 'smirk_wasm.js'), 'utf8');
  if (!js.includes('prepare_wallet_xmr_spend') || !js.includes('prepare_wallet_wow_spend'))
    console.error('Missing payment WASM. Run make wasm WASM_WOW_SPEND_PREPARATION=1 and rebuild the extension.');
  assert(
    js.includes('prepare_wallet_xmr_spend') && js.includes('prepare_wallet_wow_spend'),
    'Build the extension with make wasm WASM_WOW_SPEND_PREPARATION=1 first.',
  );
  let interruptions = 0;
  const built = await build({
    absWorkingDir: root,
    entryPoints: ['packages/e2e/fixtures/privacy-unsigned.tsx'],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    define: { 'import.meta': '{}' },
    alias: aliases,
    external: ['@smirk/internal/protocol-owner-wasm'],
    plugins: [
      {
        name: 'interrupt-before-preparation',
        setup(b) {
          b.onResolve({ filter: /smirk_wasm\.js$/ }, () => ({ path: join(pkg, 'smirk_wasm.js') }));
          b.onLoad({ filter: /wow-spend-ledger\.ts$/ }, async ({ path }) => {
            const source = await readFile(path, 'utf8');
            const point = "const result = nativeOperation(session, 'prepare', row);";
            interruptions++;
            assert.equal(source.split(point).length, 2);
            const reserved =
              "await persistOperationRow(session, transitionWowSpendRecord(row, 'PreparingStarted'));";
            assert.equal(source.split(reserved).length, 2);
            const fault = (phase) =>
              "if(globalThis.interrupt === '" + phase + "')throw Error('Synthetic interruption');";
            return {
              loader: 'ts',
              contents: source
                .replace(reserved, fault('Reserved') + reserved)
                .replace(point, fault('PreparingStarted') + point),
            };
          });
        },
      },
    ],
  });
  assert.equal(interruptions, 1);
  return built.outputFiles[0].text;
}
async function exercise(asset, script, phase, reselect, initial = script) {
  if (upgrade) {
    await rm(ext, { recursive: true, force: true });
    await cp(previous, ext, { recursive: true });
  }
  let originalId;
  let relays = 0,
    pageErrors = 0;
  const password = randomUUID();
  let ctx;
  async function open(create) {
    ctx = await chromium.launchPersistentContext(join(temp, asset + phase), {
      executablePath: chromium.executablePath(),
      headless: true,
      viewport: { width: 380, height: 600 },
      args: [
        '--disable-extensions-except=' + ext,
        '--load-extension=' + ext,
        '--proxy-server=http://127.0.0.1:1',
        '--proxy-bypass-list=<-loopback>',
        '--disable-background-networking',
      ],
    });
    const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 8000 }));
    await ctx.route(/^https?:/, (route) => {
      const url = route.request().url();
      if (url.endsWith('/capabilities'))
        return route.fulfill({
          json: { contract_version: 1, chains: { xmr: { enabled: true }, wow: { enabled: true } }, features: {} },
          headers: { 'access-control-allow-origin': '*' },
        });
      if (url.includes('submit_tx')) relays++;
      return route.abort();
    });
    const p = await ctx.newPage();
    p.on('pageerror', () => pageErrors++);
    p.setDefaultTimeout(12000);
    await p.goto(new URL('manifest.json', worker.url()).href);
    const id = new URL(worker.url()).host;
    originalId ??= id;
    assert.equal(id, originalId);
    if (upgrade) {
      assert.equal(await worker.evaluate(() => chrome.runtime.getManifest().version), create ? '0.3.5' : '0.3.6');
    }
    await p.evaluate(create ? initial : script);
    await p.evaluate(
      ([password, asset, create]) => window.openFixture(password, asset, create),
      [password, asset, create],
    );
    return p;
  }
  try {
    let p = await open(true);
    if (phase === 'themes') {
      await p.evaluate(() => window.probe.cache());
      await p.goto(new URL('popup.html?ctx=popup', p.url()).href);
      await p.getByTestId('lockscreen-password-input').fill(password);
      await p.getByRole('button', { name: 'Unlock', exact: true }).click();
      await p.getByTestId('nav-tab-home').click();
      await p.getByTestId('nav-tab-home').click();
      await (await import('./packaged-themes.mjs')).checkThemes(p);
      assert.equal(relays, 0);
      assert.equal(pageErrors, 0);
      return;
    }
    await p.evaluate((phase) => {
      window.interrupt = phase;
      window.pending = window.probe.start();
    }, phase);
    await p.getByTestId('action-dialog-continue').click();
    assert.equal(await p.evaluate(() => window.pending), 'stopped');
    assert.deepEqual(await p.evaluate(() => window.probe.rows()), [phase]);
    assert.equal(await p.evaluate(() => window.probe.start()), 'blocked');
    assert.equal(await p.evaluate(() => window.probe.posts()), 0);
    console.log(asset, phase, 'duplicate blocked');
    if (phase === 'Signed') {
      assert.equal(await p.evaluate(() => window.probe.refused(false)), 'release_after_preparation');
    } else {
      assert.equal(await p.evaluate(() => window.probe.refused(true)), 'ledger_snapshot_changed');
      if (reselect) {
        await p.evaluate(() => window.probe.reselect(true));
        assert.equal(await p.evaluate(() => window.probe.refused(false)), 'original_operation_route');
        await p.evaluate(() => window.probe.reselect(false));
      }
    }
    assert.deepEqual(await p.evaluate(() => window.probe.rows()), [phase]);
    await ctx.close();
    if (upgrade) {
      // The unpacked extension ID depends on the path. Preserve it and the complete browser profile.
      await rm(ext, { recursive: true });
      await cp(candidate, ext, { recursive: true });
    }
    p = await open(false);
    assert.deepEqual(await p.evaluate(() => window.probe.rows()), [phase]);
    assert.equal(await p.evaluate(() => window.probe.start()), 'blocked');
    if (reselect) {
      await p.evaluate(() => window.probe.reselect(true));
      assert.equal(await p.evaluate(() => window.probe.refused(false)), 'original_operation_route');
      await p.evaluate(() => window.probe.reselect(false));
    }
    await p.evaluate(() => window.probe.cache());
    await p.goto(new URL('popup.html?ctx=tab', p.url()).href);
    await p.getByTestId('lockscreen-password-input').fill(password);
    await p.getByRole('button', { name: 'Unlock', exact: true }).click();
    await p.getByTestId('lockscreen-password-input').waitFor({ state: 'hidden' });
    await p
      .getByTestId(asset + '-payment-recovery')
      .locator('summary')
      .click();
    await p.getByTestId(asset + '-recovery-read').click();
    const release = p.getByTestId(asset + '-recovery-release');
    if (phase === 'Signed') {
      await p.getByTestId(asset + '-recovery-broadcast').waitFor();
      assert.equal(await release.count(), 0);
      assert.equal(relays, 0);
      assert.equal(pageErrors, 0);
      await ctx.close();
      p = await open(false);
      assert.deepEqual(await p.evaluate(() => window.probe.rows()), ['Signed']);
      console.log(asset, 'signed payment retained');
      return;
    }
    await release.click();
    await p.getByTestId('action-dialog-cancel').click();
    await p.getByTestId(asset + '-recovery-read').click();
    await release.click();
    await p.getByTestId('action-dialog-continue').click();
    const status = p.getByTestId(asset + '-payment-recovery').getByRole('status');
    await status.waitFor();
    const acknowledged =
      (await status.textContent()) === 'Unsigned ' + asset.toUpperCase() + ' payment released. Nothing was sent.';
    const cleared = (await release.count()) === 0;
    assert.equal(relays, 0);
    assert.equal(pageErrors, 0);
    await ctx.close();
    p = await open(false);
    assert.deepEqual(
      await p.evaluate(() => window.probe.rows()),
      [],
      'Unsigned reservation remained after Continue and restart',
    );
    assert(acknowledged && cleared, 'The popup must confirm release and remove the saved row');
    await p.evaluate(() => {
      window.pending = window.probe.start();
    });
    await p.getByTestId('action-dialog-cancel').click();
    assert.equal(await p.evaluate(() => window.pending), 'stopped');
    assert.equal(await p.evaluate(() => window.probe.posts()), 0);
    assert.deepEqual(await p.evaluate(() => window.probe.rows()), []);
    assert.equal(relays, 0);
    assert.equal(pageErrors, 0);
    console.log(asset, phase, 'released across restarts and next send ready');
  } finally {
    await ctx?.close();
  }
}
try {
  if (upgrade) await prepareUpgrade();
  const script = await bundle(root, candidate);
  const initial = upgrade ? await bundle(source, previous) : script;
  if (process.argv.includes('--themes')) await exercise('xmr', script, 'themes', false);
  else for (const asset of ['xmr', 'wow']) {
    await exercise(asset, script, 'PreparingStarted', true, initial);
    await exercise(asset, script, 'Reserved', false, initial);
    await exercise(asset, script, 'Signed', false, initial);
  }
} catch (error) {
  console.error(process.argv.includes('--themes') ? 'Packaged theme check failed at' : 'Payment recovery test failed at', failureSite(error) ?? 'setup');
  process.exitCode = 1;
} finally {
  await rm(temp, { recursive: true, force: true });
}
