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
import { WebSocketServer } from 'ws';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { bounded, referencePeer } from './basicswap-peer.mjs';

const { values } = parseArgs({ options: { pkg: { type: 'string' }, python: { type: 'string' }, reference: { type: 'string' },
  browsers: { type: 'string', default: 'chromium,firefox' } } });
if (!values.pkg || !values.python || !values.reference) throw new Error('--pkg, --python and --reference are required.');
const engines = values.browsers.split(',');
if (!engines.length || engines.some((name) => !['chromium', 'firefox'].includes(name))) throw new Error('Unsupported browser selection.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const NOW = 1_800_000_000;
async function until(check, label) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await bounded(Promise.resolve().then(check), label, 2_000)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(label + ' timed out.');
}
const [fixture, worker] = await Promise.all([
  build({ entryPoints: [join(root, 'packages/e2e/fixtures/basicswap-runtime.ts')], bundle: true, write: false, format: 'iife', globalName: 'runtimeFixture', platform: 'browser' }),
  build({ entryPoints: [join(root, 'packages/core/src/swaps/basicswap/worker-entry.ts')], bundle: true, write: false, format: 'esm', platform: 'browser' }),
]);
const files = new Map([
  ['/', ['<script src="/fixture.js"></script>', 'text/html']],
  ['/fixture.js', [fixture.outputFiles[0].contents, 'text/javascript']],
  ['/worker.js', [worker.outputFiles[0].contents, 'text/javascript']],
  ['/swap_core.js', [await readFile(join(values.pkg, 'swap_core.js')), 'text/javascript']],
  ['/swap_core_bg.wasm', [await readFile(join(values.pkg, 'swap_core_bg.wasm')), 'application/wasm']],
]);
const server = createServer((request, response) => {
  const file = files.get(request.url); if (!file) { response.writeHead(404).end(); return; }
  response.setHeader('Cache-Control', 'no-store'); response.setHeader('Content-Type', file[1]); response.end(file[0]);
});
const relay = new WebSocketServer({ server, maxPayload: 80 * 1024 });
let sockets = new Set();
let publications = [];
let accept = false;
relay.on('connection', (socket) => {
  sockets.add(socket); socket.on('close', () => sockets.delete(socket));
  socket.on('message', (bytes) => {
    const text = bytes.toString(); const frame = JSON.parse(text);
    if (frame[0] === 'EVENT') {
      publications.push({ text, event: frame[1] });
      if (accept) socket.send(JSON.stringify(['OK', frame[1].id, true, '']));
      else socket.close();
    }
  });
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const origin = 'http://127.0.0.1:' + server.address().port;
const relayUrl = 'ws://127.0.0.1:' + server.address().port;
function broadcast(event) { for (const socket of sockets) socket.send(JSON.stringify(['EVENT', 'smirk-bsx-regtest', event])); }
try {
  for (const name of engines) {
    publications = []; accept = false;
    const profile = await mkdtemp(join(tmpdir(), 'smirk-basicswap-runtime-'));
    const peer = referencePeer(root, values.python, values.reference);
    const password = randomUUID(); const discovery = secp256k1.utils.randomPrivateKey();
    let context;
    async function browser(create, now) {
      context = await { chromium, firefox }[name].launchPersistentContext(profile, { headless: true, timeout: 30_000 });
      const page = await context.newPage(); await page.goto(origin);
      await bounded(page.evaluate(async ({ password, create, now, url }) => {
        runtimeFixture.time(now); await runtimeFixture.wallet(password, create, url);
      }, { password, create, now, url: relayUrl }), 'worker wallet startup');
      return page;
    }
    try {
      let page = await browser(true, NOW);
      const offer = await peer.request({ operation: 'offer', recipient: bytesToHex(secp256k1.getPublicKey(discovery, true)) });
      const request = await bounded(page.evaluate(({ event, discovery }) => runtimeFixture.prepare(event, discovery),
        { event: offer.event, discovery: Array.from(discovery) }), 'worker request');
      discovery.fill(0); assert.ok(request.responsive);
      await page.evaluate(() => runtimeFixture.start());
      await until(() => publications.some((entry) => entry.event.id === request.id), 'first publication');
      const first = publications.find((entry) => entry.event.id === request.id);
      const ack = await peer.request({ operation: 'ack', event: first.event, now: NOW + 1 });
      await context.close();
      accept = true; page = await browser(false, NOW + 5);
      await page.evaluate(() => runtimeFixture.start());
      await until(() => publications.filter((entry) => entry.event.id === request.id).length >= 2, 'restored retry');
      assert.ok(publications.filter((entry) => entry.event.id === request.id).every((entry) => entry.text === first.text));
      await until(async () => (await page.evaluate(() => runtimeFixture.sessions())).some((status) => status.eventId === request.id && status.relayAccepted), 'relay receipt');
      assert.ok((await page.evaluate(() => runtimeFixture.sessions())).every((status) => status.peerKey === null));
      const corrupted = { ...ack.event, sig: ack.event.sig.split('').reverse().join('') };
      broadcast(corrupted);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.ok(!(await page.evaluate(() => runtimeFixture.status())).closed);
      broadcast(ack.event);
      await until(async () => (await page.evaluate(() => runtimeFixture.sessions())).some((status) => status.eventId === request.id && status.peerKey !== null), 'authenticated ACK');
      console.log(name + ': dedicated worker remains responsive; restart resends exact bytes; corrupted ACK cannot suppress the valid copy');

      // Use a fresh owner for explicit actions, with no automatic scheduler racing the call.
      await context.close(); page = await browser(false, NOW + 20);
      const incoming = await peer.request({ operation: 'request', recipient: await page.evaluate(() => runtimeFixture.publicKey()), now: NOW + 20 });
      const response = await bounded(page.evaluate((event) => runtimeFixture.prepare(event), incoming.event), 'worker ACK');
      await page.evaluate(() => runtimeFixture.start());
      await until(() => publications.some((entry) => entry.event.id === response.id), 'ACK publication');
      const publishedAck = publications.find((entry) => entry.event.id === response.id);
      assert.ok((await peer.request({ operation: 'check_ack', event: publishedAck.event })).accepted);
      await until(async () => (await page.evaluate(() => runtimeFixture.sessions())).some((status) => status.eventId === response.id && status.relayAccepted), 'ACK relay receipt');
      console.log(name + ': loopback relay carries a reference-validated worker ACK');

      await context.close(); page = await browser(false, NOW + 30);
      const another = await peer.request({ operation: 'request', recipient: await page.evaluate(() => runtimeFixture.publicKey()), now: NOW + 30 });
      const pending = await bounded(page.evaluate((event) => runtimeFixture.prepare(event), another.event), 'revocation fixture ACK');
      await page.evaluate(() => runtimeFixture.lockAfterReservation());
      await page.evaluate(() => runtimeFixture.start());
      await until(async () => (await page.evaluate(() => runtimeFixture.status())).closed, 'revocation after reservation');
      assert.ok(publications.every((entry) => entry.event.id !== pending.id));
      await context.close(); page = await browser(false, NOW + 31);
      assert.ok((await page.evaluate(() => runtimeFixture.sessions())).some((status) => status.eventId === pending.id && status.attempts === 1));
      await bounded(page.evaluate((password) => runtimeFixture.lockDuringStorage(password), password), 'worker storage cancellation');
      assert.ok(publications.every((entry) => entry.event.id !== pending.id));
      console.log(name + ': lock after durable reservation prevents send; lock terminates a worker awaiting host storage');
    } finally {
      discovery.fill(0); peer.close(); await context?.close();
      for (const socket of sockets) socket.terminate();
      await rm(profile, { recursive: true, force: true });
    }
  }
} finally { for (const socket of sockets) socket.terminate(); await new Promise((resolve) => relay.close(resolve)); await new Promise((resolve) => server.close(resolve)); }
