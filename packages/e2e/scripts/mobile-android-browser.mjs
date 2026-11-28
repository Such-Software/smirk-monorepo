// Exercises the bundled mobile UI on a disposable Android emulator. Requires a
// booted AVD named SmirkReleaseMobile and a previously built @smirk/mobile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

const serial = process.env.ANDROID_SERIAL;
assert.match(serial ?? '', /^emulator-\d+$/, 'Set ANDROID_SERIAL to the disposable emulator.');
const serverPort = process.env.ANDROID_ADB_SERVER_PORT ?? '5037';
const adb = (...args) => execFileSync(process.env.ADB ?? 'adb', ['-P', serverPort, '-s', serial, ...args], {
  encoding: 'utf8', timeout: 15000,
}).trim();
assert.equal(adb('emu', 'avd', 'name').split(/\r?\n/)[0], 'SmirkReleaseMobile');
assert.equal(adb('shell', 'getprop', 'sys.boot_completed'), '1', 'Wait for Android to finish booting.');
assert.match(adb('shell', 'pm', 'path', 'com.android.chrome'), /package:/, 'This AVD needs Chrome.');

const dist = fileURLToPath(new URL('../../mobile/dist/', import.meta.url));
const assets = new Map();
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
for (const file of await readdir(dist, { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue;
  const path = join(file.parentPath, file.name);
  assets.set('/' + relative(dist, path), { type: mime[extname(path)], bytes: await readFile(path) });
}
assert.ok(assets.has('/index.html'), 'Build @smirk/mobile before running this probe.');
const server = createServer((req, res) => {
  const asset = assets.get(req.url === '/' ? '/index.html' : req.url);
  res.writeHead(asset ? 200 : 404, { 'Content-Type': asset?.type ?? 'application/octet-stream' });
  res.end(asset?.bytes);
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const port = server.address().port;
let devicePort, devtoolsPort, browser;
try {
  devicePort = adb('reverse', 'tcp:0', 'tcp:' + port);
  devtoolsPort = adb('forward', 'tcp:0', 'localabstract:chrome_devtools_remote');
  const origin = 'http://127.0.0.1:' + devicePort;
  async function open() {
    adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', origin + '/', '-p', 'com.android.chrome');
    const endpoint = 'http://127.0.0.1:' + devtoolsPort;
    let connected = false;
    for (let i = 0; i < 240; i++) {
      try {
        if ((await fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(1000) })).ok) { connected = true; break; }
      } catch { /* Chrome opens its debugging socket during startup. */ }
      await delay(250);
    }
    assert.ok(connected, 'Chrome DevTools did not start. Complete Chrome first-run on this test AVD.');
    browser = await chromium.connectOverCDP(endpoint, {timeout:15000});
    const context = browser.contexts()[0];
    const page = context.pages().find(p => p.url().startsWith(origin + '/')) ?? await context.newPage();
    page.setDefaultTimeout(15000);
    if (!page.url().startsWith(origin + '/')) await page.goto(origin);
    await page.bringToFront();
    return page;
  }

  let page = await open();
  await expect(page.getByRole('heading', { name: 'Swap inbox' })).toBeVisible();
  const reviewedAmounts = await page.getByLabel('Swap amounts').innerText();
  assert.match(reviewedAmounts, /0\.00101\s+LTC/i);
  assert.match(reviewedAmounts, /0\.5\s+WOW/i);
  await page.getByTestId('review-request').click();
  await expect(page.getByRole('heading', { name: 'Review swap' })).toBeVisible();
  adb('shell', 'am', 'force-stop', 'com.android.chrome');
  page = await open();
  await expect(page.getByRole('heading', { name: 'Review swap' })).toBeVisible();
  assert.equal(await page.getByLabel('Swap amounts').innerText(), reviewedAmounts);
  await page.getByTestId('decline-request').click();
  await expect(page.getByTestId('request-status')).toHaveText('Sample request declined');
  adb('shell', 'am', 'force-stop', 'com.android.chrome');
  page = await open();
  await expect(page.getByTestId('request-status')).toHaveText('Sample request declined');
  assert.equal(await page.getByLabel('Swap amounts').innerText(), reviewedAmounts);
  assert.equal(await page.getByTestId('accept-request').count(), 0);
  await page.getByTestId('new-sample').click();
  await expect(page.getByTestId('review-request')).toBeVisible();
  await page.getByRole('link', {name:'View previous sample'}).click();
  await expect(page.getByTestId('request-status')).toHaveText('Sample request declined');
  await expect(page.getByTestId('new-sample')).toHaveCount(0);
  const { width, overflow, touch } = await page.evaluate(() => ({
    width: innerWidth,
    overflow: document.documentElement.scrollWidth > innerWidth,
    touch: navigator.maxTouchPoints,
  }));
  assert.ok(touch > 0 && !overflow, 'Expected a usable Android touch viewport.');
  console.log(JSON.stringify({ android: adb('shell','getprop','ro.build.version.release'), api: adb('shell','getprop','ro.build.version.sdk'),
    browser: browser.version(), viewportCssWidth: width, reviewAfterRestart: true, declinedAfterRestart: true, previousDeclineVisible: true }));
} finally {
  if (browser?.isConnected()) await browser.close();
  if (devtoolsPort) adb('forward', '--remove', 'tcp:' + devtoolsPort);
  if (devicePort) adb('reverse', '--remove', 'tcp:' + devicePort);
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
