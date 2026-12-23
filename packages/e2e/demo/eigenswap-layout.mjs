/** Offline renderer and interaction audit. Run with node packages/e2e/demo/eigenswap-layout.mjs */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright-core';
import { assertPrivateCapture } from '../capture-policy.mjs';

assertPrivateCapture();
const root = resolve(import.meta.dirname, '../../..');
const popup = 'packages/extension/src/popup';
const options = {absWorkingDir: root, write:false, bundle:true};
const css = await build({...options, entryPoints:[popup + '/styles.css']});
const js = await build({
  ...options, jsx:'automatic', jsxImportSource:'preact',
  alias:{'@smirk/assets': resolve(root,'packages/assets/src/index.ts')},
  stdin:{resolveDir:root, contents:`
    import { applyTheme, listThemes } from './packages/ui/src/themes/index';
    import { nativeSwapLayoutCss } from './packages/extension/src/popup/native-swap-layout';
    import './packages/e2e/demo/eigenswap-fixture';
    import { h, render } from 'preact';
    import { EigenRecoveryPanel } from './packages/extension/src/popup/eigenswap-recovery-panel';
    document.head.appendChild(document.createElement('style')).textContent = nativeSwapLayoutCss;
    window.showRecovery = () => {
      const saved = {
        swap_id:'ab'.repeat(16), version:1, stage:'awaiting-cancel', terminal:false, ordinary_execution:true,
        btc_lock_sat:'1000000', xmr_lock_piconero:'2500000000000',
        funding_recovery:{payout:'X'.repeat(95), txid:'f'.repeat(64), network:'Regtest', spends:{}},
      };
      window.resumeCount = 0;
      const reader = {
        walletId:'fixture', list:async () => [saved.swap_id], read:async () => saved,
        async signedLocks() {
          return [{ id:'ce'.repeat(16), txid:'f'.repeat(64), state:'Unknown', async inspect() { return undefined; } }];
        },
        async resumeOrdinary() { window.resumeCount++; return {...saved, stage:'cancel-due'}; },
        async verify() { return {trade:saved, restore:async () => saved}; },
        async folder() { return {enabled:true, needsAttention:true}; },
      };
      render(h(EigenRecoveryPanel,{reader}), document.getElementById('panel'));
    };
    window.themes = listThemes().map(t => t.id);
    window.selectTheme = id => applyTheme(listThemes().find(t => t.id === id));
  `},
});
const coins = {};
for (const name of ['bitcoin','monero']) {
  const key = 'icons/coins/' + name + '.svg';
  coins[key] = 'data:image/svg+xml;base64,' + await readFile(resolve(root,'packages/extension',key), 'base64');
}

async function audit(page, step) {
  const issues = await page.evaluate(async () => {
    const panel = document.getElementById('panel');
    const findings = [];
    for (const theme of window.themes) {
      window.selectTheme(theme);
      void panel.offsetWidth;
      await document.fonts.ready;
      if (panel.scrollWidth > panel.clientWidth + 1) findings.push(theme + ' horizontal overflow');
      const targets = [...panel.querySelectorAll('input, button, summary')].filter(el => el.offsetHeight);
      const folderActions = targets.filter(el =>
        el.textContent === 'Change backup folder' || el.textContent === 'Disconnect folder');
      if (folderActions.length) {
        if (folderActions.length !== 2) findings.push(theme + ' missing folder action');
        else {
          const [a,b] = folderActions.map(el => el.getBoundingClientRect());
          if (Math.max(b.left - a.right, b.top - a.bottom) < 5.99) findings.push(theme + ' folder action spacing');
        }
      }
      for (const target of targets) {
        const rect = target.getBoundingClientRect();
        const label = theme + ' ' + (target.dataset.testid || target.tagName);
        if (rect.width < 44 || rect.height < 44) findings.push(label + ' small target');
        if (target.tagName !== 'INPUT' && target.scrollWidth > target.clientWidth + 1) findings.push(label + ' clipped');
        if (rect.left < 0 || rect.right > innerWidth + 1) findings.push(label + ' outside');
        if (targets.some(other => {
          if (target === other) return false;
          const box = other.getBoundingClientRect();
          return rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top;
        })) findings.push(label + ' overlaps');
      }
      for (const node of panel.querySelectorAll('code, strong, .eigen-steps span')) {
        if (node.clientWidth && node.scrollWidth > node.clientWidth + 1) findings.push(theme + ' value clipped');
      }
    }
    return findings;
  });
  assert.deepEqual(issues, [], step + ' at ' + page.viewportSize().width + 'dp ' + issues.join(', '));
}

for (const engine of [webkit,chromium]) {
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({deviceScaleFactor:2, serviceWorkers:'block'});
    const unexpected = [];
    await context.route('**/*', route => {
      const url = route.request().url();
      if (url === 'https://fixture.invalid/') return route.fulfill({contentType:'text/html',body:'<!doctype html>'});
      for (const font of ['press-start-2p.woff2','lilita-one.ttf']) {
        if (url === 'https://fixture.invalid/fonts/' + font)
          return route.fulfill({path:resolve(root,'packages/extension/assets/fonts',font)});
      }
      unexpected.push('unexpected request');
      return route.abort();
    });
    for (const [width, height] of [[320,480], [380,600], [1018,723], [1600,900]]) {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.setViewportSize({width,height});
      await page.clock.install({time:new Date('2026-01-01T00:00:00Z')});
      await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
      await page.goto('https://fixture.invalid/');
      await page.setContent(`<!doctype html><html data-surface="desktop"><style>${css.outputFiles[0].text}
        main { overflow-y:auto; padding:16px; height:100%; box-sizing:border-box; }
        </style><main><section class="native-swap-page" id="panel"></section></main></html>`);
      await page.evaluate(map => {
        globalThis.chrome ??= {};
        globalThis.chrome.runtime = {getURL:key => map[key]};
      }, coins);
      await page.addScriptTag({content:js.outputFiles[0].text});
      const el = id => page.getByTestId('eigen-' + id);
      const demo = await page.evaluate(() => window.demo);
      assert.equal(await page.evaluate(() => window.themes.length), 12);
      await page.locator('summary').press('Enter');
      await el('address').fill(demo.address);
      await el('peer').fill(demo.peer);
      await audit(page,'maker');
      await el('check-quote').press('Enter');
      await el('amount').fill('0.01');
      await el('fee').fill('310');
      await el('review').press('Enter');
      assert.match(await page.getByRole('alert').innerText(), /at least 500 sat/);
      assert.equal(await page.evaluate(() => window.demo.setups), 0);
      await audit(page,'lock minimum');
      await el('fee').fill('500');
      assert.match(await el('total').innerText(), /0\.010005 BTC/);
      assert.match(await el('readiness').innerText(), /Backup folder connected/);
      await page.evaluate(() => { window.demo.available = '1000000'; });
      await page.getByRole('button', {name:'Check wallet funding'}).press('Enter');
      await el('available').filter({hasText:'Short by 0.000005 BTC'}).waitFor();
      await el('review').press('Enter');
      await page.getByRole('alert').filter({hasText:'Lower the amount'}).waitFor();
      assert.equal(await page.evaluate(() => window.demo.setups), 0);
      await audit(page,'funding shortfall');
      await page.evaluate(() => {
        window.demo.folder.needsAttention = true;
        window.demo.available = '5000000';
      });
      await el('refresh').press('Enter');
      await el('readiness').filter({hasText:'Backup folder needs attention'}).waitFor();
      assert.equal(await el('available').count(), 0);
      assert.equal(await el('amount').inputValue(), '0.01');
      assert.equal(await el('fee').inputValue(), '500');
      await page.getByRole('button', {name:'Check wallet funding'}).press('Enter');
      await el('available').filter({hasText:'0.05 BTC'}).waitFor();
      await audit(page,'wallet checked');
      await page.evaluate(() => { window.demo.higherFloor = true; });
      await el('review').press('Enter');
      await page.getByRole('alert').filter({hasText:'at least 612 sat'}).waitFor();
      assert.equal(await el('fee').inputValue(), '500');
      assert.equal(await page.evaluate(() => window.demo.commits), 0);
      await audit(page,'negotiated minimum');
      await page.evaluate(() => { window.demo.higherFloor = false; window.demo.rateRefused = true; });
      await el('review').press('Enter');
      await page.getByRole('alert').filter({hasText:'Wallet accepts 1.063–6.378 sat/vB'}).waitFor();
      assert.equal(await el('confirm').count(), 0);
      assert.equal(await page.evaluate(() => window.demo.commits), 0);
      await audit(page,'maker fee rate refused');
      await page.evaluate(() => { window.demo.rateRefused = false; });
      await el('fee').fill('500');
      await audit(page,'quote');
      await el('review').press('Enter');
      await el('confirm').waitFor();
      await audit(page,'review');
      await el('confirm').press('Enter');
      await page.clock.runFor(200);
      await el('progress').waitFor();
      await audit(page,'tracking');
      assert.equal(await el('repeat').count(), 0);
      assert.equal(await page.evaluate(() => window.demo.polls), 1);
      for (let i = 1; i < demo.stages.length; ++i) await page.clock.runFor(10000);
      await el('receipt').waitFor();
      await audit(page,'receipt');
      await page.evaluate(() => { window.demo.offline = true; });
      await el('repeat').press('Enter');
      await page.getByRole('alert').filter({hasText:'Could not connect'}).waitFor();
      assert.equal(await el('receipt').count(), 1);
      await page.evaluate(() => { window.demo.offline = false; });
      const beforeRepeat = await page.evaluate(() => window.demo.setups);
      await el('repeat').press('Enter');
      await el('amount').waitFor();
      assert.equal(await el('amount').inputValue(), '0.01');
      assert.equal(await el('fee').inputValue(), '');
      assert.equal(await el('available').count(), 0);
      assert.equal(await page.evaluate(() => window.demo.setups), beforeRepeat);
      assert.equal(await page.evaluate(() => window.demo.commits), 1);
      await page.evaluate(() => window.showRecovery());
      await el('recovery').locator(':scope > summary').press('Enter');
      await page.getByRole('button', {name:'Check Bitcoin lock'}).press('Enter');
      await el('pending-lock').getByRole('status').waitFor();
      assert.equal(await page.evaluate(() => window.resumeCount), 0);
      await audit(page,'signed lock without archive');
      await page.getByRole('button', {name:/Open swap/}).press('Enter');
      await page.clock.runFor(200);
      await page.locator('[data-stage="cancel-due"]').waitFor();
      await page.locator('summary').filter({hasText:'Backup folder'}).press('Enter');
      await audit(page,'recovery');
      await el('file').setInputFiles({name:'demo.eigenswap', mimeType:'application/octet-stream', buffer:Buffer.from('fixture')});
      await page.getByRole('button', {name:'Restore this swap'}).waitFor();
      await page.clock.runFor(200);
      await page.clock.fastForward(8001);
      await audit(page,'backup preview');
      assert.equal(await page.evaluate(() => window.resumeCount), 1);
      await page.close();
    }
    assert.deepEqual(unexpected, []);
    console.log(engine.name(), 'passed · 12 themes × 4 viewports × 13 stages');
  } finally { await browser.close(); }
}
