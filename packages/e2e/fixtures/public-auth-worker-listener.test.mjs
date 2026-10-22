/** Exercise the actual owned-local response producer without listeners or a browser. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { inflateSync } from 'node:zlib';
import { ownedWorkerWebsocketProof, respondOwnedWorkerRequest } from './public-auth-worker-listener.mjs';

function response(method, url, extra = {}) {
  const result = { status: 200, headers: {}, body: '' };
  const sink = {
    writeHead(status, headers = {}) {
      result.status = status;
      result.headers = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    },
    end(body = '') { result.body = body; },
  };
  result.kind = respondOwnedWorkerRequest({ method, url, ...extra }, sink);
  return result;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

test('fixed baseline commits inert noncached HTML with only a valid embedded favicon', () => {
  const actual = response('GET', '/worker-page-baseline', { body: 'untrusted-body-sentinel', headers: { host: 'untrusted-host-sentinel' } });
  assert.equal(actual.kind, 'baseline');
  assert.equal(actual.status, 200);
  assert.equal(actual.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(actual.headers['cache-control'], 'no-store');
  const directives = new Map(actual.headers['content-security-policy'].split(';').map(value => {
    const [name, ...sources] = value.trim().split(/\s+/); return [name, sources];
  }));
  for (const name of ['default-src', 'base-uri', 'form-action']) assert.deepEqual(directives.get(name), ["'none'"]);
  assert.deepEqual(directives.get('img-src'), ['data:']);
  assert.ok(Buffer.byteLength(actual.body) < 1024);
  assert.match(actual.body, /^<!doctype html>/i);
  assert.doesNotMatch(actual.body, /untrusted-|<\s*(?:script|style|iframe|frame|object|embed|form|base)\b|\bon\w+\s*=|\bhttp-equiv\s*=/i);
  const tags = [...actual.body.matchAll(/<\s*([a-z][a-z0-9-]*)\b([^>]*)>/gi)];
  for (const [, name] of tags) assert.ok(['html', 'head', 'meta', 'link', 'title', 'body'].includes(name));
  const resources = [...actual.body.matchAll(/\b(?:href|src|srcset|action|style)\s*=\s*"([^"]*)"/gi)];
  assert.equal(resources.length, 1);
  assert.match(actual.body, /<link\s+rel="icon"\s+type="image\/png"\s+href="data:image\/png;base64,[A-Za-z0-9+/=]+">/);
  const icon = Buffer.from(resources[0][1].slice('data:image/png;base64,'.length), 'base64');
  assert.deepEqual(icon.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const chunks = new Map();
  let offset = 8;
  while (offset < icon.length) {
    const length = icon.readUInt32BE(offset), kind = icon.subarray(offset + 4, offset + 8);
    const data = icon.subarray(offset + 8, offset + 8 + length);
    assert.equal(crc32(icon.subarray(offset + 4, offset + 8 + length)), icon.readUInt32BE(offset + 8 + length));
    chunks.set(kind.toString('ascii'), data); offset += length + 12;
  }
  assert.equal(offset, icon.length);
  assert.equal(chunks.get('IHDR').readUInt32BE(0), 1);
  assert.equal(chunks.get('IHDR').readUInt32BE(4), 1);
  assert.deepEqual(inflateSync(chunks.get('IDAT')), Buffer.alloc(5));
  assert.ok(chunks.has('IEND'));
  assert.deepEqual(response('GET', '/worker-page-baseline'), actual);
});

test('only exact ordinary GET routes produce baseline or worker evidence', () => {
  const worker = response('GET', '/worker-canary');
  assert.equal(worker.kind, 'worker'); assert.equal(worker.body, 'owned');
  for (const [method, url] of [
    ['HEAD', '/worker-page-baseline'], ['POST', '/worker-page-baseline'], ['get', '/worker-page-baseline'],
    ['CONNECT', '/worker-page-baseline'], ['GET', '/worker-page-baseline?query=1'],
    ['GET', '/worker-page-baseline/'], ['GET', '/%77orker-page-baseline'],
    ['GET', '/favicon.ico'], ['GET', '/worker-canary?query=1'], ['POST', '/worker-canary'],
    ['GET', 'http://127.0.0.1/worker-page-baseline'],
  ]) {
    const actual = response(method, url);
    assert.equal(actual.kind, 'unexpected'); assert.equal(actual.status, 503);
    assert.equal(actual.body, ''); assert.deepEqual(actual.headers, {});
  }
});


function websocketFixture(emitDuringProbe) {
  const listener = createServer();
  // This inert fixture emits counter events without sockets, so omit Node's HTTP parser.
  listener.removeAllListeners('connection');
  Object.defineProperty(listener, 'listening', { value: true });
  listener.address = () => ({ address: '127.0.0.1', port: 18082 });
  // Legitimate navigation activity happened before the WS proof window.
  listener.emit('connection', {}); listener.emit('request', {}, {});
  const observation = ownedWorkerWebsocketProof(listener, 18082), calls = [];
  const guard = {
    async denyWebsocketCanary(url) { calls.push(url); emitDuringProbe?.(url, listener); return true; },
    assertSafe(count) { assert.equal(count, 3); },
  };
  const controller = { assertOwner() {} };
  return { listener, observation, calls, guard, controller };
}

test('both fixed WS probes need zero TCP and protocol events independently and through final cleanup', async () => {
  const fixture = websocketFixture();
  try {
    const proof = await fixture.observation.run(fixture.guard, fixture.controller);
    assert.deepEqual(fixture.calls, ['ws://127.0.0.1:18082/worker-canary', 'wss://127.0.0.1:18082/worker-canary']);
    for (const scheme of ['ws', 'wss']) {
      assert.deepEqual(proof[scheme], { tcpConnections: 0, httpRequests: 0, upgrades: 0, connects: 0 });
    }
    fixture.observation.assertSafe();
    await assert.rejects(fixture.observation.run(fixture.guard, fixture.controller));
    const hidden = new Proxy({}, { get() { throw new Error('socket-metadata-sentinel'); } });
    fixture.listener.emit('connection', hidden);
    assert.throws(() => fixture.observation.assertSafe(), error => !error.message.includes('sentinel'));
  } finally { fixture.observation.stop(); }
  for (const event of ['connection', 'request', 'upgrade', 'connect']) assert.equal(fixture.listener.listenerCount(event), 0);
  assert.throws(() => fixture.observation.assertSafe());
});

test('a WS or WSS JavaScript rejection cannot pass after any listener TCP or protocol event', async () => {
  for (const scheme of ['ws', 'wss']) {
    for (const event of ['connection', 'request', 'upgrade', 'connect']) {
      const fixture = websocketFixture((url, listener) => {
        if (url.startsWith(scheme + ':')) {
          const hidden = new Proxy({}, { get() { throw new Error('private-listener-metadata-sentinel'); } });
          listener.emit(event, hidden, hidden);
        }
      });
      try {
        await assert.rejects(fixture.observation.run(fixture.guard, fixture.controller), error => !error.message.includes('sentinel'));
        assert.throws(() => fixture.observation.assertSafe());
        if (scheme === 'ws') assert.equal(fixture.calls.some(url => url.startsWith('wss:')), false);
      } finally { fixture.observation.stop(); }
      for (const name of ['connection', 'request', 'upgrade', 'connect']) assert.equal(fixture.listener.listenerCount(name), 0);
    }
  }
});

test('late protocol events stay closed and proof setup cannot select foreign listeners or privileged ports', async () => {
  for (const event of ['request', 'upgrade', 'connect']) {
    const fixture = websocketFixture();
    try {
      await fixture.observation.run(fixture.guard, fixture.controller);
      fixture.listener.emit(event, {}, {});
      assert.throws(() => fixture.observation.assertSafe());
    } finally { fixture.observation.stop(); }
  }
  const listener = createServer();
  listener.removeAllListeners('connection');
  assert.throws(() => ownedWorkerWebsocketProof(listener, 18082));
  Object.defineProperty(listener, 'listening', { value: true });
  listener.address = () => ({ address: '127.0.0.1', port: 18082 });
  for (const port of [9, 18083, 65536]) assert.throws(() => ownedWorkerWebsocketProof(listener, port));
  listener.address = () => ({ address: '0.0.0.0', port: 18082 });
  assert.throws(() => ownedWorkerWebsocketProof(listener, 18082));
  assert.throws(() => ownedWorkerWebsocketProof({}, 18082));
  for (const event of ['connection', 'request', 'upgrade', 'connect']) assert.equal(listener.listenerCount(event), 0);
});
