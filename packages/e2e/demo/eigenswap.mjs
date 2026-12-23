#!/usr/bin/env node
/**
 * node packages/e2e/demo/eigenswap.mjs --check    (no capture)
 * node packages/e2e/demo/eigenswap.mjs --capture  (also save the scripted simulation)
 *
 * Independent, offline browser lane for the actual EigenSwap component.
 * No wallet profile, release artifact, native transport or live chain.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright-core';
import { assertPrivateCapture, failureSite } from '../capture-policy.mjs';
import { PRIVATE_TEXT, secretSurface } from './guard.mjs';

const root = join(import.meta.dirname, '../../..');
const demo = 'packages/e2e/demo/';
const pop = 'packages/extension/src/popup/';
const icon = async (name, type = 'svg+xml') =>
  'data:image/' + type + ';base64,' + await readFile(join(root, 'packages/extension/icons', name), 'base64');
let step = 'offline bundle';
function check(ok) {
  if (ok) return;
  const error = Error('Simulation invariant failed.');
  Error.captureStackTrace(error, check);
  throw error;
}

async function bundle() {
  // The runtime dependency allowlist excludes keystore, Tauri, wallet, RPC, and WASM code.
  const options = { absWorkingDir: root, bundle: true, write: false, logLevel: 'silent' };
  const js = await build({
    ...options, metafile: true,
    stdin: { resolveDir: root, contents: `
      import './packages/e2e/demo/eigenswap-fixture';
      import { nativeSwapLayoutCss } from './packages/extension/src/popup/native-swap-layout';
      document.head.appendChild(document.createElement('style')).textContent = nativeSwapLayoutCss;
    ` },
    jsx: 'automatic', jsxImportSource: 'preact',
    alias: { '@smirk/assets': join(root, 'packages/assets/src/index.ts') },
  });
  for (const path of Object.keys(js.metafile.inputs)) {
    check(path === '<stdin>' || path === demo + 'eigenswap-fixture.tsx' || path.startsWith('node_modules/preact/') ||
      path.startsWith('packages/ui/src/themes/') || path.startsWith('packages/assets/src/') ||
      ['format.ts', 'icons.ts', 'native-swap-layout.ts', 'operation-cancellation.ts', 'eigenswap-setup.ts', 'eigenswap-quote-panel.tsx', 'eigenswap-journey.tsx']
        .some(name => path === pop + name));
  }
  const css = await build({ ...options, entryPoints: [pop + 'styles.css'] });
  const coins = {
    'icons/coins/bitcoin.svg': await icon('coins/bitcoin.svg'),
    'icons/coins/monero.svg': await icon('coins/monero.svg'),
  };
  const html = `<!doctype html><html lang="en" data-surface="desktop"><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">
  <style>${css.outputFiles[0].text}
  ${await readFile(join(root, demo, 'eigenswap-stage.css'), 'utf8')}</style>
  <div id="scene">
    <div id="orbits"></div>
    <aside id="story">
      <div id="brand"><img width="42" height="42" alt="" src="${await icon('icon-128.png', 'png')}">Smirk <span>Desktop</span></div>
      <div id="pair">Bitcoin <b>→</b> Monero</div>
      <div id="title">EigenSwap</div>
      <div id="chapters"><i></i><i></i><i></i><i></i></div>
      <div id="caption"></div>
      <div id="badge">Simulation · No real funds</div>
    </aside>
    <div id="frame"><div id="panel" class="native-swap-page"></div></div>
    <div id="pointer"><svg viewBox="0 0 25 25"><path d="M2 2L21 12L13 14L10 22Z" stroke="#2a145e" stroke-width="1.5" stroke-linejoin="round" fill="white"/></svg></div>
  </div></html>`;
  return { html, coins, code: js.outputFiles[0].text };
}

async function guard(page) {
  check(await page.evaluate(secretSurface, PRIVATE_TEXT) === null);
  check(await page.evaluate(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 &&
        r.right <= innerWidth && r.bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1;
    };
    const badge = document.querySelector('#badge');
    return badge.innerText === 'Simulation · No real funds' &&
      ['#badge', '#panel', '#caption', '#title'].every(id => visible(document.querySelector(id))) &&
      [...document.querySelectorAll('img')].every(img => img.complete && img.naturalWidth > 0);
  }));
}

// Guard each new frame. ffmpeg repeats identical pixels for reading holds.
// Publish the local file atomically only after every assertion has passed.
async function recorder(page, directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'EigenSwap-simulation-' + Date.now() + '.mp4');
  const partial = path + '.partial.mp4';
  const encoder = spawn('ffmpeg', [
    '-n', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', '30', '-c:v', 'png', '-i', '-',
    '-an', '-c:v', 'libx264', '-threads', '4', '-preset', 'fast', '-crf', '15',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', partial,
  ], { stdio: ['pipe', 'ignore', 'ignore'] });
  await once(encoder, 'spawn');
  const closed = once(encoder, 'close');
  let error = false;
  encoder.stdin.on('error', () => { error = true; });
  return {
    async hold(frames) {
      await guard(page);
      const png = await page.screenshot({ caret: 'hide' });
      for (let i = 0; i < frames; ++i) {
        check(!error && encoder.stdin.writable);
        if (!encoder.stdin.write(png)) await once(encoder.stdin, 'drain');
      }
    },
    async finish(ok) {
      encoder.stdin.end();
      const [status] = await closed;
      if (!ok || status !== 0 || error) {
        await unlink(partial).catch(() => {});
        check(!ok);
        return;
      }
      await rename(partial, path);
      console.log(path);
    },
  };
}

async function mount(page, { html, coins, code }) {
  await page.setContent(html);
  await page.evaluate(map => {
    // The blank page can lack secure-context APIs. This ID is never persisted.
    globalThis.crypto.randomUUID ??= () => '00000000-0000-4000-8000-000000000001';
    globalThis.chrome ??= {};
    globalThis.chrome.runtime = { getURL: key => map[key] };
  }, coins);
  await page.addScriptTag({ content: code });
  await page.evaluate(() => Promise.all([...document.images].map(img => img.decode())));
  await page.getByTestId('eigen-quote').waitFor();
}

// Exercise controls exactly as a person does. The optional pointer and captions
// belong to the outer scene. They never modify a wallet control or its state.
async function journey(page, movie, negative) {
  const byId = key => page.getByTestId('eigen-' + key);
  const panel = byId('quote');
  const alert = panel.getByRole('alert');
  const hold = async frames => movie ? movie.hold(frames) : guard(page);
  const { peer, address, stages } = await page.evaluate(() => window.demo);
  const counts = async (setups, commits, polls) => {
    const demo = await page.evaluate(() => window.demo);
    check(demo.setups === setups && demo.commits === commits && demo.polls === polls);
  };
  async function caption(n, copy) {
    await page.evaluate(([chapter, text]) => {
      document.querySelector('#caption').textContent = text;
      document.querySelectorAll('#chapters i').forEach((el, i) => el.classList.toggle('lit', i < chapter));
    }, [n, copy]);
  }
  let x = 1100, y = 580;
  async function click(target) {
    const control = typeof target === 'string' ? byId(target) : target;
    if (!movie) return control.click();
    await control.waitFor();
    const box = await control.boundingBox();
    check(box && box.width > 0 && box.height > 0);
    const a = box.x + box.width / 2, b = box.y + box.height / 2;
    for (let i = 1; i <= 12; i++) {
      const t = (1 - Math.cos(Math.PI * i / 12)) / 2;
      const point = [x + (a - x) * t, y + (b - y) * t];
      await page.mouse.move(...point);
      await page.evaluate(([left, top]) => {
        const pointer = document.querySelector('#pointer');
        pointer.style.display = 'block';
        pointer.style.transform = 'translate(' + left + 'px, ' + top + 'px)';
      }, point);
      await hold(1);
    }
    x = a; y = b;
    await page.locator('#pointer').evaluate(el => el.classList.add('hit'));
    await hold(4);
    await control.click();
    await page.locator('#pointer').evaluate(el => { el.style.display = 'none'; el.classList.remove('hit'); });
  }
  async function enter(key, value) {
    await click(key);
    let prefix = '';
    for (const character of value) {
      prefix += character;
      await byId(key).fill(prefix);
      await hold(4);
    }
  }

  step = 'maker';
  await caption(1, 'Start with a maker’s address and peer ID.');
  await click(panel.locator(':scope > summary'));
  check(await byId('check-quote').isDisabled());
  await hold(40);
  await click('address');
  await byId('address').fill(address);
  check(await byId('check-quote').isDisabled());
  await hold(16);
  await click('peer');
  if (negative) {
    await byId('peer').fill('unknown');
    await click('check-quote');
    await alert.waitFor();
    check(await byId('amount').count() === 0);
  }
  await byId('peer').fill(peer);
  await hold(19);
  await click('check-quote');

  step = 'quote';
  await byId('amount').waitFor();
  await caption(2, 'Enter BTC to preview the XMR amount.');
  check((await panel.innerText()).includes('1 XMR = 0.004 BTC'));
  check((await panel.innerText()).includes('1%'));
  await hold(38);
  if (negative) {
    await byId('amount').fill('0.0001');
    await click('review');
    await alert.waitFor();
    await byId('amount').fill('0.01');
    await byId('fee').fill('0.5');
    await click('review');
    await alert.waitFor();
    await counts(0, 0, 0);
  }
  await enter('amount', '0.01');
  check((await panel.innerText()).includes('2.5 XMR'));
  await hold(13);
  await enter('fee', '500');
  await hold(16);
  await click(panel.getByRole('button', { name: 'Check wallet funding' }));
  check((await panel.innerText()).includes('0.05 BTC'));
  await hold(40);

  if (negative) {
    step = 'changed fee';
    await page.evaluate(() => { window.demo.changeFee = true; });
    await click('review');
    await alert.waitFor();
    check(await byId('confirm').count() === 0);
    await counts(1, 0, 0);
    await page.evaluate(() => { window.demo.changeFee = false; });

    step = 'cancel before signing';
    await click('review');
    await click('decline');
    await alert.waitFor();
    check((await alert.innerText()).includes('canceled'));
    await counts(2, 0, 0);

    step = 'review stays open until a maker or user decision';
    await click('review');
    await byId('confirm').waitFor();
    await page.clock.fastForward(240001);
    check(await byId('confirm').isVisible());
    await counts(3, 0, 0);
    await click('decline');
    await alert.waitFor();
    check((await alert.innerText()).includes('canceled'));
    check(await byId('confirm').count() === 0);
    await counts(3, 0, 0);

    step = 'uncertain submission';
    await page.evaluate(() => { window.demo.uncertain = true; });
    await click('review');
    await click('confirm');
    await alert.waitFor();
    check((await alert.innerText()).includes('Saved EigenSwaps'));
    check(await byId('review').count() === 0 && await byId('confirm').count() === 0);
    await click(panel.getByRole('button', { name: 'Open saved swaps' }));
    check(await page.evaluate(() => window.demo.savedRequested));
    await counts(4, 1, 1);
    return;
  }

  step = 'final review';
  await click('review');
  await byId('confirm').waitFor();
  await caption(3, 'Check fees, refund risks and the total before confirming.');
  const review = await byId('final-review').innerText();
  for (const value of ['0.01 BTC', '2.5 XMR', '500 sat', '0.010005 BTC', '10,000 sat', peer]) check(review.includes(value));
  await counts(1, 0, 0);
  step = 'final review';
  await hold(150);

  step = 'approval';
  await click('confirm');
  await caption(4, 'Follow both locks as the swap progresses.');
  await page.clock.runFor(200);
  for (const [index, stage] of stages.entries()) {
    step = stage;
    if (index) await page.clock.runFor(10000);
    const done = stage === 'complete';
    await byId('progress').waitFor();
    check(await byId('progress').getAttribute('data-stage') === stage);
    check(await byId('receipt').isVisible() === done);
    await counts(1, 1, index + 1);
    if (stage === 'preparing-sweep') await caption(4, 'Track the payout through confirmation.');
    if (done) {
      check((await byId('receipt').innerText()).includes('XMR payout confirmed'));
      await caption(4, 'Payout confirmed. Check Monero activity for the net amount.');
      await page.clock.fastForward(10000);
      await counts(1, 1, stages.length);
    }
    await hold(done ? 105 : 44);
  }
}

async function run(engine, app, capture) {
  step = 'launch ' + engine.name();
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 810 }, deviceScaleFactor: 4 / 3, offline: true, serviceWorkers: 'block',
    });
    let healthy = true;
    await context.route('**/*', async route => {
      healthy = false;
      await route.abort();
    });
    for (const negative of [true, false]) {
      step = 'load ' + engine.name();
      const page = await context.newPage();
      page.setDefaultTimeout(4500);
      page.on('pageerror', () => { healthy = false; });
      await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
      await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
      await mount(page, app);
      check(healthy);
      const movie = capture && !negative ? await recorder(page, join(homedir(), 'Build/smirk-v036')) : undefined;
      let ok = false;
      try {
        await journey(page, movie, negative);
        check(healthy);
        ok = true;
      } finally {
        await movie?.finish(ok);
      }
      await page.close();
      console.log(engine.name(), negative ? 'guard paths passed' : 'simulated swap passed');
    }
  } finally {
    await browser.close();
  }
}

try {
  assertPrivateCapture();
  if (process.argv.length !== 3 || !['--capture', '--check'].includes(process.argv[2])) {
    console.error('Choose --check or --capture. No wallet paths or other arguments are accepted.');
    process.exitCode = 1;
  } else {
    const app = await bundle();
    await run(webkit, app, false);
    await run(chromium, app, process.argv[2] === '--capture');
  }
} catch (error) {
  console.error('EigenSwap simulation stopped at', step, failureSite(error) ?? 'before browser startup');
  process.exitCode = 1;
}
