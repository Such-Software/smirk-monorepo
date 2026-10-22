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
import { WebSocketServer, WebSocket } from 'ws';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { bounded } from './basicswap-peer.mjs';
import { liveTransportPeer } from './basicswap-live-peer.mjs';

const { values } = parseArgs({ options: { pkg: { type: 'string' }, python: { type: 'string' },
  reference: { type: 'string' }, browsers: { type: 'string', default: 'chromium,firefox' } } });
if (!values.pkg || !values.python || !values.reference) throw new Error('--pkg, --python and --reference are required.');
const engines = values.browsers.split(',');
if (!engines.length || engines.some((name) => !['chromium', 'firefox'].includes(name))) throw new Error('Unsupported browser selection.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
async function until(check, label) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await bounded(Promise.resolve().then(check), label, 22_000)) return;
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
const sockets = new Map();
let records = [];
let nextConnection = 0;
let relayFailure;
let holdPeer = true;
let holdBrowser = true;
const isBrowser = (id) => id === 'smirk-bsx-regtest';
function matches(event, filter) {
  return (!filter.kinds || filter.kinds.includes(event.kind))
    && (!filter['#t'] || event.tags.some((tag) => tag[0] === 't' && filter['#t'].includes(tag[1])))
    && (!filter.since || event.created_at >= filter.since)
    && (!filter.until || event.created_at <= filter.until);
}
function deliver(record, target, corrupt = false) {
  const recipients = [];
  for (const [socket, subscription] of sockets) {
    if (!subscription || socket.readyState !== WebSocket.OPEN || isBrowser(subscription.id) !== (target === 'browser')) continue;
    if (!subscription.filters.some((filter) => matches(record.event, filter))) continue;
    const event = corrupt ? { ...record.event, sig: (record.event.sig[0] === '0' ? '1' : '0') + record.event.sig.slice(1) } : record.event;
    socket.send(JSON.stringify(['EVENT', subscription.id, event]));
    recipients.push(socket);
  }
  return recipients;
}
async function deliverToPeer(record, corrupt = false) {
  const recipients = deliver(record, 'peer', corrupt);
  assert.ok(recipients.length > 0, 'Upstream peer subscription is missing.');
  // websocket-client runs on_message synchronously before reading the next ping.
  // Its frame counter increments earlier and cannot establish verification completion.
  await Promise.all(recipients.map(async (socket) => {
    const marker = Buffer.from(randomUUID());
    let listener;
    const pong = new Promise((resolve) => {
      listener = (bytes) => { if (bytes.equals(marker)) resolve(); };
      socket.on('pong', listener); socket.ping(marker);
    });
    try { await bounded(pong, 'upstream receive completion', 5_000); }
    finally { socket.off('pong', listener); }
  }));
}
relay.on('connection', (socket) => {
  const connection = ++nextConnection;
  if (sockets.size >= 4) { socket.close(); return; }
  sockets.set(socket, null);
  socket.on('error', () => { relayFailure = new Error('Loopback relay socket failed.'); });
  socket.on('close', () => sockets.delete(socket));
  socket.on('message', (bytes) => {
    try {
      const raw = bytes.toString(); const frame = JSON.parse(raw);
      if (frame[0] === 'REQ') {
        assert.equal(typeof frame[1], 'string');
        const subscription = { id: frame[1], filters: frame.slice(2) };
        assert.ok(subscription.filters.some((filter) => filter.kinds?.includes(4859) && filter['#t']?.includes('bsx')));
        sockets.set(socket, subscription);
        const target = isBrowser(subscription.id) ? 'browser' : 'peer';
        if (!(target === 'browser' ? holdBrowser : holdPeer))
          for (const record of new Map(records.map((record) => [record.event.id, record])).values()) deliver(record, target);
        socket.send(JSON.stringify(['EOSE', subscription.id]));
      } else if (frame[0] === 'EVENT') {
        assert.ok(records.length < 128, 'Loopback publication bound exceeded.');
        const subscription = sockets.get(socket);
        assert.ok(subscription, 'Publication requires a subscription.');
        const record = { event: frame[1], raw, connection, fromBrowser: isBrowser(subscription.id) };
        records.push(record);
        socket.send(JSON.stringify(['OK', record.event.id, true, '']));
        if (!holdPeer) deliver(record, 'peer');
        if (!holdBrowser) deliver(record, 'browser');
      }
    } catch { relayFailure = new Error('Loopback relay protocol assertion failed.'); socket.close(); }
  });
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const origin = 'http://127.0.0.1:' + server.address().port;
const relayUrl = 'ws://127.0.0.1:' + server.address().port;
try {
  for (const name of engines) for (const role of ['request', 'ack']) {
    records = []; relayFailure = undefined; holdPeer = true; holdBrowser = true;
    const profile = await mkdtemp(join(tmpdir(), 'smirk-basicswap-live-'));
    const peer = liveTransportPeer(root, values.python, values.reference, relayUrl);
    const password = randomUUID(); const discovery = secp256k1.utils.randomPrivateKey();
    const now = Math.floor(Date.now() / 1000);
    let context;
    async function peerStatus() {
      if (relayFailure) throw relayFailure;
      return peer.request({ operation: 'status' });
    }
    async function browser(create, at) {
      context = await { chromium, firefox }[name].launchPersistentContext(profile, { headless: true, timeout: 30_000 });
      // Constrain fixture HTTP requests, including worker WASM loading.
      await context.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const page = await context.newPage(); await page.goto(origin);
      await bounded(page.evaluate(async ({ password, create, at, url }) => {
        // The upstream peer stamps messages with real time. Startup and work can
        // exceed the synthetic five-second retry offset before the ACK exists.
        runtimeFixture.realTime(at); await runtimeFixture.wallet(password, create, url);
      }, { password, create, at, url: relayUrl }), 'live worker startup');
      return page;
    }
    try {
      await until(async () => (await peerStatus()).receiving > 0, 'upstream relay subscription');
      let page = await browser(true, now);
      if (role === 'request') {
        await peer.request({ operation: 'offer', recipient: bytesToHex(secp256k1.getPublicKey(discovery, true)) });
        await until(() => records.some((entry) => !entry.fromBrowser), 'upstream offer publication');
        const offer = records.find((entry) => !entry.fromBrowser).event;
        const request = await bounded(page.evaluate(({ event, discovery }) => runtimeFixture.prepare(event, discovery),
          { event: offer, discovery: Array.from(discovery) }), 'live request preparation');
        discovery.fill(0);
        await page.evaluate(() => runtimeFixture.start());
        await until(() => records.some((entry) => entry.event.id === request.id), 'browser request publication');
        const first = records.find((entry) => entry.event.id === request.id);
        const before = await peerStatus();
        assert.equal(before.requests, 0); assert.deepEqual(before.routes, []);
        // Same id, invalid signature first: the upstream socket path must reject it.
        await deliverToPeer(first, true);
        await until(async () => (await peerStatus()).frames > before.frames, 'upstream corrupt-frame observation');
        const corrupt = await peerStatus();
        assert.equal(corrupt.received, before.received); assert.deepEqual(corrupt.routes, []);
        // Reproduce slow startup/work deterministically: the real upstream ACK
        // must be newer than the old fixed recovery clock, even on fast hosts.
        await until(() => Math.floor(Date.now() / 1000) > now + 5, 'upstream time beyond fixed recovery offset');
        await deliverToPeer(first);
        await until(async () => (await peerStatus()).requests > 0, 'upstream request handler');
        await until(() => records.filter((entry) => !entry.fromBrowser).length >= 2, 'upstream ACK publication');
        const upstream = await peerStatus();
        assert.ok(upstream.routes.some((route) => route.active)); assert.equal(upstream.refused, 0);
        assert.ok(records.some((entry) => !entry.fromBrowser && entry.event.id !== offer.id
          && entry.event.created_at > now + 5), 'upstream ACK must exceed the old fixed recovery clock');
        await until(async () => (await page.evaluate(() => runtimeFixture.sessions())).some((entry) => entry.eventId === request.id && entry.relayAccepted), 'browser relay receipt');
        assert.ok((await page.evaluate(() => runtimeFixture.sessions())).every((entry) => entry.peerKey === null));
        await bounded(context.close(), 'browser restart shutdown', 10_000); page = await browser(false, now + 5);
        await page.evaluate(() => runtimeFixture.start());
        await until(() => records.some((entry) => entry.event.id === request.id && entry.connection !== first.connection), 'recovered request retry on a new socket');
        assert.ok(records.filter((entry) => entry.event.id === request.id).every((entry) => entry.raw === first.raw));
        holdBrowser = false;
        for (const record of records.filter((entry) => !entry.fromBrowser)) deliver(record, 'browser');
        await until(async () => (await page.evaluate(() => runtimeFixture.sessions())).some((entry) => entry.eventId === request.id && entry.peerKey !== null), 'upstream ACK authentication after restart');
        const status = (await page.evaluate(() => runtimeFixture.sessions())).find((entry) => entry.eventId === request.id);
        assert.equal(status.peerKey, upstream.routes[0].localKey);
        console.log(name + ': upstream socket rejects corrupt request; route handler ACK authenticates after exact-byte browser recovery');
      } else {
        await peer.request({ operation: 'request', recipient: await page.evaluate(() => runtimeFixture.publicKey()) });
        await until(() => records.some((entry) => !entry.fromBrowser), 'upstream request publication');
        const initial = await peerStatus();
        assert.ok(initial.routes.some((route) => !route.active)); assert.equal(initial.dispatched, 0);
        const incoming = records.find((entry) => !entry.fromBrowser).event;
        const ack = await bounded(page.evaluate((event) => runtimeFixture.prepare(event), incoming), 'live ACK preparation');
        await page.evaluate(() => runtimeFixture.start());
        await until(() => records.some((entry) => entry.event.id === ack.id), 'browser ACK publication');
        const response = records.find((entry) => entry.event.id === ack.id);
        await deliverToPeer(response);
        await until(async () => (await peerStatus()).acks > 0, 'upstream ACK handler');
        const active = await peerStatus();
        assert.ok(active.routes.some((route) => route.active && route.remoteKey === response.event.pubkey));
        assert.ok(active.dispatched > 0); assert.equal(active.refused, 0);
        const received = active.received;
        await deliverToPeer(response);
        await until(async () => (await peerStatus()).frames > active.frames, 'duplicate frame observation');
        const duplicate = await peerStatus();
        assert.equal(duplicate.received, received); assert.equal(duplicate.dispatched, active.dispatched);
        console.log(name + ': browser ACK activates the upstream pending route; duplicate socket delivery does not redispatch');
      }
      if (relayFailure) throw relayFailure;
      await page.evaluate(() => runtimeFixture.lock());
    } finally {
      discovery.fill(0);
      // Run independent cleanup even when a process or browser refuses to close.
      const shutdown = await Promise.allSettled([
        peer.close(), bounded(context?.close(), 'browser shutdown', 10_000),
      ]);
      for (const socket of sockets.keys()) socket.terminate();
      try { await bounded(rm(profile, { recursive: true, force: true }), 'profile removal', 5_000); }
      finally {
        const failures = shutdown.filter((result) => result.status === 'rejected');
        if (failures.length) throw new AggregateError(failures.map((result) => result.reason), 'Live transport cleanup failed.');
      }
    }
  }
} finally {
  for (const socket of sockets.keys()) socket.terminate();
  server.closeAllConnections();
  const shutdown = await Promise.allSettled([
    bounded(new Promise((resolve) => relay.close(resolve)), 'relay shutdown', 5_000),
    bounded(new Promise((resolve) => server.close(resolve)), 'HTTP shutdown', 5_000),
  ]);
  const failure = shutdown.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
}
