import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { publicNetworkAttempt, startPrivacyProxy, createCapabilitiesPermit } from './startup-privacy-proxy';

test('retained destination omits user information, path and query; malformed destinations remain visible', () => {
  const canary = 'private-canary-value';
  const publicValue = publicNetworkAttempt('http', 'GET', `http://user:${canary}@example.invalid/path/${canary}?token=${canary}`);
  assert.deepEqual(publicValue, { transport: 'http', method: 'GET', origin: 'http://example.invalid' });
  assert(!JSON.stringify(publicValue).includes(canary));
  assert.equal(publicNetworkAttempt('http', 'GET', 'not a URL').origin, 'unparseable-destination');
});

test('deny proxy records HTTP, CONNECT and WebSocket upgrades without forwarding', async () => {
  const proxy = await startPrivacyProxy();
  try {
    for (const [method, target, websocket] of [
      ['GET', 'http://canary.invalid/private?withheld=1', false],
      ['CONNECT', 'secure-canary.invalid:443', false],
      ['GET', 'ws://socket-canary.invalid/private', true],
    ] as const) {
      await new Promise<void>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: proxy.port, method, path: target,
          ...(websocket ? { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'public-fixture', 'sec-websocket-version': '13' } } : {}),
        });
        req.setTimeout(2000, () => req.destroy(new Error('Local recorder check timed out.')));
        req.on('error', reject);
        req.on('response', response => { assert.equal(response.statusCode, 502); response.resume(); response.on('end', resolve); });
        req.on('connect', (response, socket) => { assert.equal(response.statusCode, 502); socket.destroy(); resolve(); });
        req.end();
      });
    }
    const records = proxy.snapshot();
    assert(records.some(row => row.transport === 'http' && row.origin === 'http://canary.invalid'));
    assert(records.some(row => row.transport === 'connect' && row.origin === 'https://secure-canary.invalid'));
    assert(records.some(row => row.transport === 'websocket' && row.origin === 'ws://socket-canary.invalid'));
    assert(!JSON.stringify(records).includes('private?'));
    proxy.assertBounded();
  } finally { await proxy.close(); }
});

test('capabilities permit requires an explicit candidate and refuses credentials, payloads, other routes and replay', () => {
  const url = 'https://candidate.invalid/api/v1/capabilities';
  const permit = createCapabilitiesPermit();
  assert(!permit.consume(url, 'GET', {}, false));
  permit.arm(url);
  for (const bad of [
    [url, 'POST', {}, false], [url, 'GET', { authorization: 'public-canary' }, false],
    [url, 'GET', { Cookie: 'public-canary' }, false], [url, 'GET', {}, true],
    [url + '?query=1', 'GET', {}, false], ['https://other.invalid/api/v1/capabilities', 'GET', {}, false],
    ['https://candidate.invalid/api/v1/auth/nostr', 'GET', {}, false],
  ] as const) { const [target, method, headers, body] = bad; assert(!permit.consume(target, method, headers, body)); }
  assert(permit.consume(url, 'GET', {}, false));
  assert(!permit.consume(url, 'GET', {}, false));
  assert.throws(() => permit.arm(url));
  for (const bad of ['http://candidate.invalid/api/v1/capabilities', 'https://user:public@candidate.invalid/api/v1/capabilities', url + '?x=1', url + '#x']) {
    assert.throws(() => createCapabilitiesPermit().arm(bad));
  }
});


test('selected onboarding grants four offline requests and never rearms or consumes invalid requests', () => {
  const url = 'https://selected.invalid/api/v1/capabilities';
  const permit = createCapabilitiesPermit();
  assert.equal(permit.budget(), 0);
  assert.throws(() => permit.arm(url, 'unconsented' as 'check'));
  assert.equal(permit.budget(), 0);
  assert(!permit.armed());
  permit.arm(url, 'selected-backend-onboarding');
  assert.equal(permit.budget(), 4);
  const invalid = [
    [url, 'POST', {}, false], [url, 'GET', { authorization: 'public-canary' }, false],
    [url, 'GET', { Cookie: 'public-canary' }, false], [url, 'GET', { 'X-API-Key': 'public-canary' }, false],
    [url, 'GET', {}, true], [url + '?extra=1', 'GET', {}, false],
    ['https://other.invalid/api/v1/capabilities', 'GET', {}, false],
    ['https://selected.invalid/api/v1/auth/nostr', 'GET', {}, false],
  ] as const;
  for (let remaining = 4; remaining > 0; remaining--) {
    for (const [target, method, headers, body] of invalid) assert(!permit.consume(target, method, headers, body));
    assert(permit.consume(url, 'GET', {}, false), 'invalid requests must not consume an authorized response');
    assert.throws(() => permit.arm(url, 'selected-backend-onboarding'));
    assert.throws(() => permit.arm(url));
  }
  assert(!permit.consume(url, 'GET', {}, false), 'the fifth attempt is refused');
  assert.equal(permit.budget(), 4);
});

test('onboarding scope keeps the same exact HTTPS capabilities route restrictions', () => {
  for (const url of [
    'http://selected.invalid/api/v1/capabilities', 'https://user:public@selected.invalid/api/v1/capabilities',
    'https://selected.invalid/api/v1/capabilities?extra=1', 'https://selected.invalid/api/v1/capabilities#extra',
    'https://selected.invalid/api/v1/auth/nostr', 'https://selected.invalid/other/capabilities',
  ]) {
    const permit = createCapabilitiesPermit();
    assert.throws(() => permit.arm(url, 'selected-backend-onboarding'));
    assert.equal(permit.budget(), 0);
    assert(!permit.consume(url, 'GET', {}, false));
    permit.arm('https://selected.invalid/api/v1/capabilities');
    assert.equal(permit.budget(), 1, 'a failed onboarding admission must not widen the later default');
    assert(permit.consume('https://selected.invalid/api/v1/capabilities', 'GET', {}, false));
    assert(!permit.consume('https://selected.invalid/api/v1/capabilities', 'GET', {}, false));
  }
});
