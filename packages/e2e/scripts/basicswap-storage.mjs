import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, firefox } from '@playwright/test';

// Opaque synthetic checkpoint bytes only. No wallet, relay or funded backend.
async function bounded(operation, label) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out.`)), 30_000);
    })]);
  } finally { clearTimeout(timer); }
}
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../fixtures/basicswap-storage.ts', import.meta.url))],
  bundle: true, write: false, format: 'iife', globalName: 'storageFixture', platform: 'browser',
});
const server = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', request.url === '/fixture.js' ? 'text/javascript' : 'text/html');
  response.end(request.url === '/fixture.js' ? outputFiles[0].contents : '<script src="/fixture.js"></script>');
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const origin = `http://127.0.0.1:${server.address().port}`;
try {
  for (const [name, engine] of Object.entries({ chromium, firefox })) {
    const profile = await mkdtemp(join(tmpdir(), 'smirk-basicswap-storage-'));
    let context;
    try {
      context = await engine.launchPersistentContext(profile, { headless: true, timeout: 30_000 });
      context.setDefaultTimeout(15_000);
      console.log(`${name}: browser started`);
      const page = await context.newPage();
      page.on('console', (message) => { if (message.text().startsWith('storage-check: ')) console.log(`${name}: ${message.text()}`); });
      await page.goto(origin);
      await bounded(page.evaluate(() => storageFixture.localChecks()), `${name} storage suite`);

      const peer = await context.newPage();
      await peer.goto(origin);
      await Promise.all([page.evaluate(() => storageFixture.open(9)), peer.evaluate(() => storageFixture.open(9))]);
      const outcomes = await Promise.all([
        page.evaluate(() => storageFixture.replace(null, 10)),
        peer.evaluate(() => storageFixture.replace(null, 11)),
      ]);
      assert.ok(outcomes.filter(Boolean).length === 1, 'Two tabs must not both commit from the same revision.');
      const expected = await page.evaluate((winner) => storageFixture.expectedRevision(winner), outcomes[0] ? 10 : 11);
      assert.equal(await peer.evaluate(() => storageFixture.revision()), expected);
      console.log(`${name}: cross-tab compare-and-replace`);
      await context.close();
      context = await engine.launchPersistentContext(profile, { headless: true, timeout: 30_000 });
      const reopened = await context.newPage();
      await reopened.goto(origin);
      await reopened.evaluate(() => storageFixture.open(9));
      assert.equal(await reopened.evaluate(() => storageFixture.revision()), expected);
      console.log(`${name}: browser restart recovery`);
      await bounded(reopened.evaluate(() => storageFixture.versionChange()), `${name} version change`);
      console.log(`${name}: version change revokes storage`);
    } finally { await context?.close(); await rm(profile, { recursive: true, force: true }); }
  }
} finally { await new Promise((resolve) => server.close(resolve)); }
