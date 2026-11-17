import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeUrl, torTransport, torCommands } from '../private-transport';

const ONION = 'http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion/api/v1';

test('the route changes the origin only; path and query stay canonical', () => {
  const routes = { canonical: 'https://api.example.org/api/v1', onion: ONION };
  assert.equal(
    routeUrl('https://api.example.org/api/v1/wallet/balance?x=1', routes),
    'http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion/api/v1/wallet/balance?x=1',
  );
  // Without an onion the request goes to the canonical URL, through an exit.
  assert.equal(
    routeUrl('https://api.example.org/api/v1/prices', { canonical: routes.canonical }),
    'https://api.example.org/api/v1/prices',
  );
  // This transport carries one backend; anything else is refused.
  assert.throws(() => routeUrl('https://elsewhere.example/api/v1/prices', routes));
});

test('a request goes to the plugin with the signed headers and an isolation group', async () => {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const invoke = async <T,>(command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    return {
      status: 200,
      headers: [['content-type', 'application/json']],
      body: btoa('{"ok":true}'),
    } as T;
  };
  const transport = torTransport({ canonical: 'https://api.example.org/api/v1', onion: ONION }, 'backend', invoke);
  const response = await transport('https://api.example.org/api/v1/auth/nostr', {
    method: 'POST',
    headers: { Authorization: 'Nostr token-for-canonical', 'Content-Type': 'application/json' },
    body: '{"a":1}',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'plugin:private-transport|fetch');
  const request = (calls[0].args as { request: Record<string, unknown> }).request;
  assert.match(String(request.url), /\.onion\/api\/v1\/auth\/nostr$/);
  assert.equal(request.isolation, 'backend');
  assert.deepEqual(request.headers, [
    ['Authorization', 'Nostr token-for-canonical'],
    ['Content-Type', 'application/json'],
  ]);
  assert.equal(atob(String(request.body)), '{"a":1}');
});

test('a plugin failure is the request failure, never a fallback', async () => {
  const transport = torTransport({ canonical: 'https://api.example.org/api/v1' }, 'backend', async () => {
    throw new Error('tor-off');
  });
  await assert.rejects(transport('https://api.example.org/api/v1/prices', {}), /tor-off/);
});

test('an aborted request ends at once', async () => {
  const transport = torTransport({ canonical: 'https://api.example.org/api/v1' }, 'backend', () => new Promise(() => {}));
  const controller = new AbortController();
  const pending = transport('https://api.example.org/api/v1/prices', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error: Error) => error.name === 'AbortError');
});

test('commands name the plugin and pass their arguments', async () => {
  const calls: string[] = [];
  const commands = torCommands(async <T,>(command: string, args?: Record<string, unknown>) => {
    calls.push(`${command} ${JSON.stringify(args ?? {})}`);
    return undefined as T;
  });
  await commands.adopt(9150);
  await commands.setRoutes(['https://api.example.org']);
  assert.deepEqual(calls, [
    'plugin:private-transport|adopt {"port":9150}',
    'plugin:private-transport|set_routes {"origins":["https://api.example.org"]}',
  ]);
});
