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
// inert extension page. Exercise both the packaged Send popup and the tip composer.
const args = process.argv.slice(2);
const upgrade = args[0] === '--upgrade-from';
if (upgrade && (!args[1] || args.length > 3)) {
  throw Error('Use --upgrade-from <release Chrome zip> [candidate extension directory]');
}
const candidate = resolve((upgrade ? args[2] : args.find(arg => arg !== '--themes' && arg !== '--pay-only')) ||
  process.env.EXTENSION_DIST || join(root, 'packages/extension/dist'));
const candidateVersion = JSON.parse(await readFile(join(root, 'packages/extension/manifest.json'), 'utf8')).version;
const temp = await mkdtemp(join(tmpdir(), 'smirk-unsigned-'));
const previous = join(temp, 'previous');
const source = join(temp, 'source');
const ext = upgrade ? join(temp, 'extension') : candidate;

const baselines = new Map([
  ['438f082c25a3800d329cfbc7446a57f628c8dcdd2047d82e061704aa9945fdaa',
    {version: '0.3.7', source: '156788fbb7f76a4ff21d7a49292292593c65ede5'}],
  ['5be34861898791bc4a922613d30d3baf16744c340bfdafa4142c2e711feec0fb',
    {version: '0.3.5', source: '3242ae022d01121d869ec34e3f51a1e8260d04fa'}],
  ['3ff18b6da77e9571f3a6d9c2f57a77171e4e5273dba1bd81b5e056ec03e22672',
    {version: '0.3.6', source: 'a450214a9347def8c087000728e30af24c1d2212'}],
]);
let baseline;
// Bind interruption injection to the source and WASM of the public release.
// Never run an arbitrary archive or patch either popup.
async function prepareUpgrade() {
  const zip = await readFile(resolve(args[1]));
  baseline = baselines.get(createHash('sha256').update(zip).digest('hex'));
  if (!baseline) {
    console.error('Archive digest mismatch. Use the published Smirk 0.3.5, 0.3.6 or 0.3.7 Chrome zip.');
    throw Error('Unexpected baseline');
  }
  if (candidateVersion.localeCompare(baseline.version, 'en', { numeric: true }) <= 0) {
    console.error('Upgrade requires a newer checkout and candidate than the interrupted release.');
    throw Error('Expected a newer candidate');
  }
  await mkdir(source);
  const archive = execFileSync('git', ['archive', baseline.source,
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
  console.log('Verified Chrome recovery baseline', baseline.version);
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
          // An interruption stands for a popup that died at that point, so nothing ran
          // afterward. The cleanup scenario is the one case where the popup survives.
          b.onLoad({ filter: /wow-payment-recovery\.ts$/ }, async ({ path }) => {
            const source = await readFile(path, 'utf8');
            const entry = 'export async function releaseUnsignedTo(wallet: UnlockedWallet, asset: NativePrivacyAsset, recipient: string, signal: AbortSignal): Promise<boolean> {';
            assert.equal(source.split(entry).length, 2);
            return { loader: 'ts', contents: source.replace(entry, entry +
              "if((globalThis as {interrupt?:string;popupSurvives?:boolean}).interrupt&&!(globalThis as {popupSurvives?:boolean}).popupSurvives)throw Error('Synthetic interruption');") };
          });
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
async function checkTipBounds(page) {
  const themes = await page.evaluate(() => window.probe.themes());
  for (const [width, height] of [[320,568],[380,600],[390,844],[844,390],[1180,820],[1280,720],[1512,982],[1920,1080]]) {
    await page.setViewportSize({width,height});
    for (const theme of themes) {
      const ok = await page.evaluate(async id => {
        window.probe.theme(id);
        const panel = document.querySelector('[data-testid="tip-payment-review"]');
        await document.fonts.ready;
        const dialog = document.querySelector('[data-testid="action-dialog"]');
        if (!dialog || dialog.scrollWidth > dialog.clientWidth + 1 ||
          dialog.getBoundingClientRect().height > innerHeight) return false;
        return panel.scrollWidth <= panel.clientWidth + 1 &&
          [...panel.querySelectorAll('button,summary'), ...dialog.querySelectorAll('button')].every(el => {
            const rect = el.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= innerWidth + 1 && rect.height >= 44;
          });
      }, theme);
      if (!ok) console.error('Tip review bounds', width, theme);
      assert(ok);
    }
  }
  await page.setViewportSize({width:380,height:600});
  await page.evaluate(() => window.probe.theme('default'));
  console.log('Tip review bounds passed', themes.length, 'themes at 8 sizes');
}

async function exercise(asset, script, phase, reselect, initial = script, fromTip = false) {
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
    ctx = await chromium.launchPersistentContext(join(temp, asset + phase + (fromTip ? '-tip' : '')), {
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
          json: { contract_version: 1, chains: { xmr: { enabled: true }, wow: { enabled: true } }, features: { tips: true } },
          headers: { 'access-control-allow-origin': '*' },
        });
      if (url.includes('submit_tx')) relays++;
      return route.abort();
    });
    const p = await ctx.newPage();
    p.on('pageerror', error => {
      pageErrors++;
      console.error(asset, phase, 'page error at', failureSite(error) ?? 'unknown');
    });
    p.setDefaultTimeout(12000);
    await p.goto(new URL('manifest.json', worker.url()).href);
    const id = new URL(worker.url()).host;
    originalId ??= id;
    assert.equal(id, originalId);
    assert.equal(await worker.evaluate(() => chrome.runtime.getManifest().version),
      upgrade && create ? baseline.version : candidateVersion);
    await p.evaluate(create ? initial : script);
    await p.evaluate(
      ([password, asset, create]) => window.openFixture(password, asset, create),
      [password, asset, create],
    );
    return p;
  }
  async function unlock(p) {
    await p.getByTestId('lockscreen-password-input').fill(password);
    await p.getByRole('button', { name: 'Unlock', exact: true }).click();
    await p.getByTestId('lockscreen-password-input').waitFor({ state: 'hidden' });
  }
  async function openReview(p, viaHome) {
    if (viaHome) {
      await p.getByTestId('nav-tab-home').click();
      await p.getByTestId('nav-tab-home').click();
      const panel = p.getByTestId('wallet-review');
      await panel.locator('summary').click();
      const entry = panel.getByTestId('review-' + asset);
      await entry.getByText('Unsigned payment', {exact:false}).waitFor();
      await entry.click();
      console.log(asset, 'found unsigned reservation on Home');
    }
    await p
      .getByTestId(asset + '-payment-recovery')
      .locator('summary')
      .click();
    await p.getByTestId(asset + '-recovery-read').click();
    return p.getByTestId(asset + '-recovery-release');
  }
  async function reviewInPopup(p, phase, viaHome) {
    await p.evaluate(() => window.probe.cache());
    await p.goto(new URL('popup.html?ctx=tab', p.url()).href);
    await unlock(p);
    const release = await openReview(p, viaHome && phase === 'Reserved');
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
    return p;
  }
  try {
    let p = await open(true);
    if (phase === 'pay') {
      await p.evaluate(() => window.probe.cache());
      await p.goto(new URL('popup.html?ctx=popup', p.url()).href);
      await unlock(p);
      await p.getByTestId('send-pay-handle').click();
      await p.getByTestId('tip-recipient-input').waitFor();
      assert.equal(await p.getByTestId('tip-submit-btn').isDisabled(), true);
      assert.equal(await p.getByTestId('tip-anonymous-toggle').count(), 0);
      await p.getByTestId('tip-recipient-input').fill('33'.repeat(32));
      await p.getByTestId('tip-recipient-hint').getByText(/^npub1/).waitFor();
      await p.reload();
      const lost = p.getByText('Payment unavailable.', { exact: false });
      const lock = p.getByTestId('lockscreen-password-input');
      await lock.or(lost).waitFor();
      if (await lock.isVisible()) await unlock(p);
      await lost.waitFor();
      assert.equal(await p.getByTestId('tip-submit-btn').count(), 0);
      assert.equal(pageErrors + relays, 0);
      console.log(asset, 'Send opens Pay, lost context refuses link fallback');
      return;
    }
    if (phase === 'cleanup') {
      // The popup survives this failure, so the tip must free its hold and cancel its draft.
      await p.evaluate(() => {
        window.interrupt = 'PreparingStarted';
        window.pending = window.probe.failTip();
      });
      await p.getByTestId('action-dialog-continue').click();
      assert.equal(await p.evaluate(() => window.pending), 'cleaned');
      assert.deepEqual(await p.evaluate(() => window.probe.rows()), []);
      assert.equal(await p.evaluate(() => window.probe.posts()), 0);
      assert.equal(pageErrors, 0);
      assert.equal(relays, 0);
      console.log(asset, 'failed tip released its hold and canceled its draft');
      return;
    }
    if (phase === 'history') {
      await p.evaluate(() => { window.pending = window.probe.priorPayment(); });
      await p.getByTestId('action-dialog-continue').click();
      assert.equal(await p.evaluate(() => window.pending), true);
      const prior = ['Signed/submitted'];
      const held = [...prior, 'PreparingStarted/none'];
      const states = () => p.evaluate(() => window.probe.states());
      assert.deepEqual(await states(), prior);
      await p.evaluate(() => {
        window.interrupt = 'PreparingStarted';
        window.pending = window.probe.start();
      });
      await p.getByTestId('action-dialog-continue').click();
      assert.equal(await p.evaluate(() => window.pending), 'stopped');
      assert.deepEqual(await states(), held);
      assert.equal(await p.evaluate(() => window.probe.posts()), 0);
      console.log(asset, 'interrupted with a prior locally acknowledged payment');

      // Closing the popup before consent must leave both operations intact.
      await p.evaluate(() => window.probe.cache());
      await p.goto(new URL('popup.html?ctx=popup', p.url()).href);
      await unlock(p);
      await (await openReview(p, true)).click();
      await p.getByTestId('action-dialog-continue').waitFor();
      await p.close();
      await ctx.close();
      p = await open(false);
      assert.deepEqual(await states(), held);
      assert.equal(await p.evaluate(() => window.probe.start()), 'blocked');
      assert.equal(await p.evaluate(() => window.probe.posts()), 0);

      // Reopen the payment, lock with the saved records visible, then unlock.
      await p.evaluate(() => window.probe.cache());
      await p.goto(new URL('popup.html?ctx=popup', p.url()).href);
      await unlock(p);
      for (let cycle = 0; cycle < 3; cycle++) {
        const heldRelease = await openReview(p, true);
        await heldRelease.waitFor();
        // Lock retires the sign-in. Simulate a fresh server session without
        // exporting any wallet data or retaining a token across the lock.
        await p.evaluate(async () => {
          const key = 'smirk_bootstrap_cache_v1';
          const { fingerprint, backendUrl, bootstrap: { userId } } = (await chrome.storage.session.get(key))[key];
          window.mockSignIn = async () => {
            if ((await chrome.storage.session.get(key))[key]) throw Error('Lock retained the sign-in');
            await chrome.storage.session.set({ [key]: {
              fingerprint, backendUrl, accessToken: crypto.randomUUID(),
              bootstrap: { userId, isNew: false }, cachedAt: Date.now(),
            } });
          };
        });
        await p.getByRole('button', {name: 'Lock wallet', exact: true}).click();
        await p.getByTestId('lockscreen-password-input').waitFor();
        assert.equal(await heldRelease.count(), 0);
        await p.evaluate(() => window.mockSignIn());
        await unlock(p);
        await p.getByTestId('header-identity-switcher').waitFor();
      }
      const release = await openReview(p, true);
      await release.click();
      await p.getByTestId('action-dialog-continue').click();
      // Close before waiting for the result. Either the write committed, or
      // the original unsigned hold must still be recoverable. Never auto-send.
      await p.close();
      await ctx.close();
      p = await open(false);
      const afterClose = await states();
      if (afterClose.length === held.length) {
        assert.deepEqual(afterClose, held);
        assert.equal(await p.evaluate(() => window.probe.start()), 'blocked');
        assert.equal(await p.evaluate(() => window.probe.posts()), 0);
        await p.evaluate(() => window.probe.cache());
        await p.goto(new URL('popup.html?ctx=popup', p.url()).href);
        await unlock(p);
        const retryRelease = await openReview(p, true);
        await retryRelease.click();
        await p.getByTestId('action-dialog-continue').click();
        await p.getByText(/payment released. Nothing was sent/).waitFor();
        assert.equal(await retryRelease.count(), 0);
        await ctx.close();
        p = await open(false);
        console.log(asset, 'close after consent retained the hold, explicit release succeeded');
      } else {
        assert.deepEqual(afterClose, prior);
        console.log(asset, 'release committed before popup closed');
      }
      assert.deepEqual(await states(), prior);
      await p.evaluate(() => { window.pending = window.probe.start(); });
      await p.getByTestId('action-dialog-continue').click();
      assert.equal(await p.evaluate(() => window.pending), 'stopped');
      assert.equal(await p.evaluate(() => window.probe.beforeRelay()), 1);
      assert.deepEqual(await states(), [...prior, 'Signed/none']);
      assert.equal(await p.evaluate(() => window.probe.start()), 'blocked');
      assert.equal(await p.evaluate(() => window.probe.posts()), 0);
      assert.equal(pageErrors, 0);
      assert.equal(relays, 0);
      console.log(asset, 'history preserved through popup close and wallet lock, replacement signed once');
      return;
    }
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
    await p.evaluate(([phase, fromTip]) => {
      window.interrupt = phase;
      window.pending = fromTip ? window.probe.interruptTip() : window.probe.start();
    }, [phase, fromTip]);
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
    {
      await p.evaluate(() => window.probe.tip());
      await p.getByTestId('tip-amount-input').fill('1');
      await p.getByTestId('tip-submit-btn').click();
      await p.locator('[data-testid="tip-error"],[data-testid="tip-payment-review"]').first().waitFor();
      const drafts = await p.evaluate(() => window.probe.drafts());
      console.log(asset, phase, 'draft attempts while blocked', drafts);
      assert.equal(drafts, 0);
      await p.getByTestId(asset + '-recovery-read').click();
      if (phase === 'Signed') {
        await p.getByText(/Review this saved payment in Send/).waitFor();
        assert.equal(await p.getByTestId(asset + '-recovery-release').count(), 0);
      } else await p.getByTestId(asset + '-recovery-release').waitFor();
      for (const unsafe of ['sign', 'broadcast', 'retry'])
        assert.equal(await p.getByTestId(asset + '-recovery-' + unsafe).count(), 0);
      if (fromTip) {
        const css = (await readFile(join(candidate, 'popup.html'), 'utf8')).match(/href="(\/assets\/popup-[^"]+\.css)"/);
        assert(css);
        await p.addStyleTag({url: new URL(css[1], p.url()).href});
        const release = p.getByTestId(asset + '-recovery-release');
        await release.click();
        await p.getByRole('button', { name: 'Release hold' }).waitFor();
        await checkTipBounds(p);
        await p.getByTestId('action-dialog-cancel').click();
        assert.deepEqual(await p.evaluate(() => window.probe.rows()), ['Reserved']);
        await release.click();
        await p.getByTestId('action-dialog-continue').click();
        await p.getByText(/payment released. Nothing was sent/).waitFor();
        assert.equal(await p.evaluate(() => window.probe.drafts()), 0);
        await p.getByTestId('tip-return').click();
        assert.equal(await p.getByTestId('tip-amount-input').inputValue(), '1');
        await p.getByTestId('tip-submit-btn').click();
        await p.getByTestId('tip-error').waitFor();
        assert.equal(await p.evaluate(() => window.probe.drafts()), 1);
        assert.equal(await p.evaluate(() => window.probe.posts()), 0);
        assert.equal(relays, 0);
        assert.equal(pageErrors, 0);
        await ctx.close();
        p = await open(false);
        assert.deepEqual(await p.evaluate(() => window.probe.rows()), []);
        console.log(asset, 'released directly from tip, explicit retry, persisted after restart');
        return;
      }
    }
    p = await reviewInPopup(p, phase, !upgrade);
    if (phase === 'Signed') return;
    {
      await p.evaluate(() => window.probe.tip());
      await p.getByTestId('tip-amount-input').fill('1');
      await p.getByTestId('tip-submit-btn').click();
      await p.getByTestId('tip-error').waitFor();
      assert.equal(await p.evaluate(() => window.probe.drafts()), 1);
    }
    await p.evaluate(() => {
      window.pending = window.probe.start();
    });
    await p.getByTestId('action-dialog-cancel').click();
    assert.equal(await p.evaluate(() => window.pending), 'stopped');
    assert.equal(await p.evaluate(() => window.probe.posts()), 0);
    assert.deepEqual(await p.evaluate(() => window.probe.rows()), []);
    assert.equal(relays, 0);
    assert.equal(pageErrors, 0);
    // A second interruption in the same profile must not resurrect the first
    // reservation or block the next signed payment. Reuse the same synthetic inputs.
    const second = phase === 'Reserved' ? 'PreparingStarted' : 'Reserved';
    await p.evaluate(next => {
      window.interrupt = next;
      window.pending = window.probe.start();
    }, second);
    await p.getByTestId('action-dialog-continue').click();
    assert.equal(await p.evaluate(() => window.pending), 'stopped');
    assert.deepEqual(await p.evaluate(() => window.probe.rows()), [second]);
    assert.equal(await p.evaluate(() => window.probe.start()), 'blocked');
    assert.equal(await p.evaluate(() => window.probe.posts()), 0);
    await ctx.close();
    p = await open(false);
    assert.deepEqual(await p.evaluate(() => window.probe.rows()), [second]);
    p = await reviewInPopup(p, second, true);
    assert.equal(await p.evaluate(() => window.probe.beforeRelay()), 0);
    await p.evaluate(() => { window.pending = window.probe.start(); });
    await p.getByTestId('action-dialog-continue').click();
    assert.equal(await p.evaluate(() => window.pending), 'stopped');
    assert.deepEqual(await p.evaluate(() => window.probe.rows()), ['Signed']);
    assert.equal(await p.evaluate(() => window.probe.start()), 'blocked');
    assert.equal(await p.evaluate(() => window.probe.beforeRelay()), 1);
    assert.equal(await p.evaluate(() => window.probe.posts()), 0);
    await ctx.close();
    p = await open(false);
    assert.deepEqual(await p.evaluate(() => window.probe.rows()), ['Signed']);
    assert.equal(await p.evaluate(() => window.probe.refused(false)), 'release_after_preparation');
    assert.equal(await p.evaluate(() => window.probe.start()), 'blocked');
    assert.equal(await p.evaluate(() => window.probe.posts()), 0);
    assert.equal(relays, 0);
    assert.equal(pageErrors, 0);
    console.log(asset, phase, second, 'released twice, replacement signed and protected after restart, zero relays');
  } finally {
    await ctx?.close();
  }
}
try {
  if (upgrade) await prepareUpgrade();
  const script = await bundle(root, candidate);
  const initial = upgrade ? await bundle(source, previous) : script;
  if (process.argv.includes('--themes')) await exercise('xmr', script, 'themes', false);
  else for (const asset of ['wow', 'xmr']) {
    if (!upgrade) await exercise(asset, script, 'pay', false);
    if (args.includes('--pay-only')) continue;
    if (!upgrade) await exercise(asset, script, 'history', false);
    if (!upgrade) await exercise(asset, script, 'cleanup', false);
    if (!upgrade) await exercise(asset, script, 'Reserved', false, initial, true);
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
