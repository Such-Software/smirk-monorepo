import { bounded, referencePeer } from './basicswap-peer.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { chromium, firefox } from '@playwright/test';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';

const { values } = parseArgs({ options: {
  pkg: { type: 'string' }, python: { type: 'string' }, reference: { type: 'string' },
  browsers: { type: 'string', default: 'chromium,firefox' },
} });
if (!values.pkg || !values.python || !values.reference) throw new Error('--pkg, --python and --reference are required.');
const engines = values.browsers.split(',');
if (!engines.length || engines.some((name) => !['chromium', 'firefox'].includes(name))) throw new Error('Unsupported browser selection.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const NOW = 1_800_000_000;
const { outputFiles } = await build({ entryPoints: [join(root, 'packages/e2e/fixtures/basicswap-wasm.ts')],
  bundle: true, write: false, format: 'iife', globalName: 'wasmFixture', platform: 'browser' });
const files = new Map([
  ['/fixture.js', [outputFiles[0].contents, 'text/javascript']],
  ['/swap_core.js', [await readFile(join(values.pkg, 'swap_core.js')), 'text/javascript']],
  ['/swap_core_bg.wasm', [await readFile(join(values.pkg, 'swap_core_bg.wasm')), 'application/wasm']],
  ['/', ['<script src="/fixture.js"></script>', 'text/html']],
]);
const server = createServer((request, response) => {
  const file = files.get(request.url);
  if (!file) { response.writeHead(404).end(); return; }
  response.setHeader('Cache-Control', 'no-store'); response.setHeader('Content-Type', file[1]); response.end(file[0]);
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const origin = `http://127.0.0.1:${server.address().port}`;
try {
  for (const name of engines) {
    const engine = { chromium, firefox }[name];
    const profile = await mkdtemp(join(tmpdir(), 'smirk-basicswap-wasm-'));
    const peer = referencePeer(root, values.python, values.reference);
    const password = randomUUID(); // Unfunded test wallet, retained only in this process.
    const discovery = secp256k1.utils.randomPrivateKey();
    let context;
    async function browser() {
      context = await engine.launchPersistentContext(profile, { headless: true, timeout: 30_000 });
      context.setDefaultTimeout(15_000);
      const page = await context.newPage();
      page.on('console', (message) => { if (message.text().startsWith('wasm-check: ')) console.log(`${name}: ${message.text()}`); });
      await page.goto(origin);
      await page.evaluate(() => wasmFixture.initializeModule());
      return page;
    }
    try {
      let page = await browser();
      await bounded(page.evaluate(() => wasmFixture.rawChecks()), `${name} Rust storage`);
      await bounded(page.evaluate((password) => wasmFixture.wallet(password, true), password), 'wallet creation');
      const offer = await peer.request({ operation: 'offer', recipient: bytesToHex(secp256k1.getPublicKey(discovery, true)) });
      const id = await bounded(page.evaluate(({ event, discovery }) => wasmFixture.request(event, discovery),
        { event: offer.event, discovery: Array.from(discovery) }), 'WASM request');
      discovery.fill(0);
      const first = await page.evaluate((now) => wasmFixture.delivery(now), NOW);
      assert.ok(first !== null && first.eventId === id);
      const firstEvent = JSON.parse(Buffer.from(first.bytes).toString());
      const ack = await peer.request({ operation: 'ack', event: firstEvent, now: NOW + 1 });
      await page.evaluate(({ id, now }) => wasmFixture.receipt(id, now), { id, now: NOW });
      assert.ok((await page.evaluate(() => wasmFixture.statuses())).every((status) => status.peerKey === null));
      console.log(`${name}: reference validates WASM request; relay receipt does not establish peer consent`);

      await context.close();
      page = await browser();
      await page.evaluate((password) => wasmFixture.wallet(password, false), password);
      const retry = await page.evaluate((now) => wasmFixture.delivery(now), NOW + 5);
      assert.ok(retry?.eventId === id && Buffer.from(retry.bytes).equals(Buffer.from(first.bytes)));
      const restored = await page.evaluate(() => wasmFixture.statuses());
      assert.ok(restored.some((status) => status.eventId === id && status.attempts === 2));
      await page.evaluate(() => wasmFixture.rejectCandidate());
      await page.evaluate(({ id, event, now }) => wasmFixture.accept(id, event, now), { id, event: ack.event, now: NOW + 5 });
      assert.ok((await page.evaluate(() => wasmFixture.statuses())).some((status) => status.eventId === id && status.peerKey !== null));
      assert.equal(await page.evaluate((now) => wasmFixture.delivery(now), NOW + 10), null);
      console.log(`${name}: browser restart preserves exact event, retry budget and authenticated ACK`);
      await bounded(page.evaluate((password) => wasmFixture.lockDuringCommit(password), password), 'wallet revocation');
      console.log(`${name}: wallet lock cancels pending WASM commit`);

      const publicKey = await page.evaluate(() => wasmFixture.publicKey());
      const request = await peer.request({ operation: 'request', recipient: publicKey, now: NOW + 20 });
      const ackId = await bounded(page.evaluate(({ event, now }) => wasmFixture.ack(event, now), { event: request.event, now: NOW + 20 }), 'WASM ACK');
      const outboundAck = await page.evaluate((now) => wasmFixture.delivery(now), NOW + 20);
      assert.ok(outboundAck?.eventId === ackId);
      const validated = await peer.request({ operation: 'check_ack', event: JSON.parse(Buffer.from(outboundAck.bytes).toString()) });
      assert.ok(validated.accepted);
      await page.evaluate(({ id, now }) => wasmFixture.receipt(id, now), { id: ackId, now: NOW + 20 });
      assert.equal(await page.evaluate((now) => wasmFixture.delivery(now), NOW + 25), null);
      await page.evaluate(() => wasmFixture.closeWallet());
      await assert.rejects(() => page.evaluate(() => wasmFixture.statuses()));
      console.log(`${name}: reference validates WASM ACK; closed wallet refuses further operations`);
    } finally { discovery.fill(0); peer.close(); await context?.close(); await rm(profile, { recursive: true, force: true }); }
  }
} finally { await new Promise((resolve) => server.close(resolve)); }
