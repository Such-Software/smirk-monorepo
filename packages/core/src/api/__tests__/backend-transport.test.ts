/**
 * Linking design W4: a route below `fetch`. The client keeps building the
 * canonical URL and its headers; a transport only decides how the bytes
 * travel (Tor, an onion, a LAN pin). The platform `fetch` must never be
 * used while a transport is installed: a silent clearnet request is the
 * failure this guards against.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient } from '../client';
import { connectBackend } from '../backend-config';

const realFetch = globalThis.fetch;
let platformCalls = 0;

beforeEach(() => {
  platformCalls = 0;
  globalThis.fetch = (async () => {
    platformCalls += 1;
    throw new Error('the platform fetch must not be used here');
  }) as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const CANONICAL = 'https://api.example.org/api/v1';

test('an installed transport carries every request, with the canonical URL', async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  const client = new ApiClient(CANONICAL);
  client.setTransport(async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ ok: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  assert.equal(client.hasTransport(), true);
  const result = await (client as unknown as { request<T>(e: string, o?: RequestInit): Promise<{ data?: T }> })
    .request<{ ok: number }>('/capabilities', { headers: { Authorization: 'Nostr signed-for-canonical' } });
  assert.deepEqual(result.data, { ok: 1 });
  assert.equal(seen.length, 1);
  // The URL is the canonical one; the signed header passes through untouched.
  assert.equal(seen[0].url, `${CANONICAL}/capabilities`);
  assert.equal((seen[0].init.headers as Record<string, string>).Authorization, 'Nostr signed-for-canonical');
  assert.equal(platformCalls, 0, 'nothing went around the transport');
});

test('a failing transport fails the request instead of falling back', async () => {
  const client = new ApiClient(CANONICAL);
  client.setTransport(async () => {
    throw new Error('tor-off');
  });
  const result = await (client as unknown as { request(e: string): Promise<{ error?: string }> }).request('/capabilities');
  assert.ok(result.error, 'the failure is reported');
  assert.equal(platformCalls, 0, 'no clearnet fallback');
});

test('removing the transport returns to the platform fetch', async () => {
  const client = new ApiClient(CANONICAL);
  client.setTransport(async () => new Response('{}', { status: 200 }));
  client.setTransport(null);
  assert.equal(client.hasTransport(), false);
  await (client as unknown as { request(e: string): Promise<unknown> }).request('/capabilities');
  assert.ok(platformCalls >= 1);
});

test('the backend probe travels the chosen route', async () => {
  const seen: string[] = [];
  const result = await connectBackend('https://api.example.org', async (url) => {
    seen.push(url);
    return new Response(JSON.stringify({ contract_version: 3 }), { status: 200 });
  });
  assert.equal(result.ok, true);
  assert.deepEqual(seen, ['https://api.example.org/api/v1/capabilities']);
  assert.equal(platformCalls, 0);
});
