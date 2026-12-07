import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, type ApiResponse, type WalletApiStyle, type BoundedReadOptions } from '../client';
import { createWalletLwsMethods } from '../wallet-lws';

function fixture(style: WalletApiStyle, response: ApiResponse<unknown>) {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const client = {
    getWalletApiStyle: () => style,
    async request(path: string, init: { method: string; body: string }) {
      calls.push({ path, method: init.method, body: JSON.parse(init.body) });
      return response;
    },
  } as unknown as ApiClient;
  return { methods: createWalletLwsMethods(client), calls };
}

for (const asset of ['xmr', 'wow'] as const) {
  test(`${asset} namespaced submission normalizes the backend acknowledgement`, async () => {
    const { methods, calls } = fixture('namespaced', { data: { ok: true }, status: 200 });
    const result = await methods.submitLwsTx(asset, 'deadbeef');
    assert.equal(result.error, undefined);
    assert.equal(result.data?.success, true);
    assert.equal(result.data?.status, 'OK');
    assert.equal(result.status, 200);
    assert.deepEqual(calls, [{ path: '/wallet/lws/submit_tx', method: 'POST', body: { asset, tx_hex: 'deadbeef' } }]);
  });
}

test('namespaced submission requires an explicit positive acknowledgement', async () => {
  for (const data of [undefined, null, {}, { ok: false }, { ok: 'true' }, { success: true }, { status: 'OK' }]) {
    const { methods, calls } = fixture('namespaced', { data, status: 200 });
    const result = await methods.submitLwsTx('wow', 'deadbeef');
    assert.ok(result.error);
    assert.equal(result.data, undefined);
    assert.equal(result.status, 200);
    assert.equal(calls.length, 1, 'a missing acknowledgement never triggers another submission');
  }
});

test('backend rejection preserves error metadata and never becomes success', async () => {
  const response = { error: 'Node unavailable', status: 503, code: 'UPSTREAM_UNAVAILABLE', data: { ok: true } };
  const { methods, calls } = fixture('namespaced', response);
  const result = await methods.submitLwsTx('wow', 'deadbeef');
  assert.equal(result.error, response.error);
  assert.equal(result.status, response.status);
  assert.equal(result.code, response.code);
  assert.equal(result.data, undefined);
  assert.equal(calls.length, 1);
});

test('legacy submission retains its response and route', async () => {
  const response = { data: { success: true, status: 'OK' }, status: 200 };
  const { methods, calls } = fixture('flat', response);
  assert.deepEqual(await methods.submitLwsTx('xmr', 'deadbeef'), response);
  assert.deepEqual(calls, [{ path: '/wallet/lws/submit', method: 'POST', body: { asset: 'xmr', tx_hex: 'deadbeef' } }]);
});


test('bounded LWS methods preserve caller limits and exact hooks without the legacy decoy timeout', async () => {
  for (const style of ['flat', 'namespaced'] as const) {
    const calls: Array<{ path: string; options: Record<string, unknown> }> = [];
    const read: BoundedReadOptions = {
      signal: new AbortController().signal, timeoutMs: 750, maxResponseBytes: 4096,
      assertCurrent: () => {}, trackTerminal: () => {},
    };
    const client = {
      getWalletApiStyle: () => style,
      async request(path: string, options: Record<string, unknown>) {
        calls.push({ path, options });
        return { data: { ok: true, amount_outs: [{ amount: '0', outputs: [] }] }, status: 200 };
      },
    } as unknown as ApiClient;
    const methods = createWalletLwsMethods(client);
    await methods.getUnspentOuts('wow', 'synthetic-address', 'synthetic-view', read);
    await methods.getRandomOuts('wow', 21, read);
    await methods.submitLwsTx('wow', 'deadbeef', read);
    for (const { options } of calls) {
      assert.equal(options.boundedRead, read);
      assert.equal(options.redirect, 'error');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.timeoutMs, undefined, 'the captured finite deadline must control decoy I/O');
    }
    assert.equal(calls.length, 3, 'each invocation performs one request only');
    assert.deepEqual(JSON.parse(calls[2]!.options.body as string), { asset: 'wow', tx_hex: 'deadbeef' });
  }
});

test('legacy LWS reads retain old options when bounded I/O is absent', async () => {
  const calls: Array<Record<string, unknown>> = [];
  const client = {
    getWalletApiStyle: () => 'namespaced',
    async request(_path: string, options: Record<string, unknown>) {
      calls.push(options);
      return { data: { amount_outs: [] }, status: 200 };
    },
  } as unknown as ApiClient;
  const methods = createWalletLwsMethods(client);
  await methods.getUnspentOuts('wow', 'synthetic-address', 'synthetic-view');
  await methods.getRandomOuts('wow', 21);
  assert.equal(calls[0]!.boundedRead, undefined);
  assert.equal(calls[0]!.redirect, undefined);
  assert.equal(calls[1]!.timeoutMs, 90_000);
  assert.equal(calls[1]!.boundedRead, undefined);
});

test('bounded LWS submission owns actual late-body cancellation and sends only once', async () => {
  const previous = globalThis.fetch;
  let release!: () => void;
  const canceled = new Promise<void>(resolve => { release = resolve; });
  let terminal!: Promise<void>, retired = false, posts = 0;
  globalThis.fetch = async (_url, options) => {
    posts++;
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.cache, 'no-store');
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{')); },
      cancel() { return canceled; },
    }));
  };
  try {
    const client = new ApiClient('https://public-fixture.invalid');
    client.setWalletApiStyle('namespaced');
    const result = await createWalletLwsMethods(client).submitLwsTx('wow', 'deadbeef', {
      signal: new AbortController().signal, timeoutMs: 15, maxResponseBytes: 4096,
      trackTerminal(value) { terminal = value; void value.then(() => { retired = true; }); },
    });
    assert.equal(result.code, 'BOUNDED_TIMEOUT');
    assert.equal(result.data, undefined);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(retired, false, 'outward timeout cannot retire a live body cancellation');
    release(); await terminal;
    assert.equal(retired, true);
    assert.equal(posts, 1);
  } finally { release(); globalThis.fetch = previous; }
});

test('bounded LWS submission refuses a real HTTP redirect before another destination receives wire', async () => {
  const { createServer } = await import('node:http');
  let originalPosts = 0, redirectedPosts = 0, terminal!: Promise<void>;
  let targetUrl = '';
  const target = createServer((_request, response) => {
    redirectedPosts++; response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"ok":true}');
  });
  const source = createServer((_request, response) => {
    originalPosts++; response.writeHead(307, { location: targetUrl }); response.end();
  });
  const listen = (server: ReturnType<typeof createServer>) => new Promise<void>((resolve, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
  });
  const close = (server: ReturnType<typeof createServer>) => new Promise<void>(resolve => {
    server.close(() => resolve()); server.closeAllConnections();
  });
  try {
    await listen(target); const address = target.address(); assert.ok(address && typeof address === 'object');
    targetUrl = `http://127.0.0.1:${address.port}/redirected`;
    await listen(source); const origin = source.address(); assert.ok(origin && typeof origin === 'object');
    const client = new ApiClient(`http://127.0.0.1:${origin.port}`); client.setWalletApiStyle('namespaced');
    const result = await createWalletLwsMethods(client).submitLwsTx('wow', 'deadbeef', {
      signal: new AbortController().signal, timeoutMs: 1000, maxResponseBytes: 4096,
      trackTerminal(value) { terminal = value; },
    });
    await terminal;
    assert.ok(result.error); assert.equal(result.data, undefined);
    assert.equal(originalPosts, 1); assert.equal(redirectedPosts, 0);
  } finally { await Promise.all([close(source), close(target)]); }
});

test('namespaced decoy reads refuse malformed groups for both coins', async () => {
  for (const asset of ['wow', 'xmr'] as const) {
    for (const data of [{}, { amount_outs: [null] }, { amount_outs: [{ outputs: {} }] }]) {
      const { methods, calls } = fixture('namespaced', { data, status: 200 });
      const result = await methods.getRandomOuts(asset, asset === 'xmr' ? 15 : 21);
      assert.equal(result.code, 'LWS_INVALID_RANDOM_OUTS');
      assert.equal(result.data, undefined);
      assert.equal(calls.length, 1);
    }
  }
});
