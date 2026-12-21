import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, type BoundedReadOptions } from '../client';

const options = (controller: AbortController, extra: Partial<BoundedReadOptions> = {}): BoundedReadOptions =>
  ({ signal: controller.signal, timeoutMs: 200, maxResponseBytes: 128, ...extra });
const bytes = (value: string) => new TextEncoder().encode(value);
function response(chunks: Uint8Array[], status = 200, headers: Record<string, string> = {}): Response {
  return new Response(new ReadableStream({ start(c) { for (const chunk of chunks) c.enqueue(chunk); c.close(); } }), { status, headers });
}
async function fakeFetch(run: () => Promise<void>, impl: typeof fetch): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try { await run(); } finally { globalThis.fetch = original; }
}

test('bounded success counts streamed bytes and leaves absent-option behavior intact', async () => {
  const client = new ApiClient('https://public-test.invalid');
  const controller = new AbortController();
  const calls: RequestInit[] = [];
  await fakeFetch(async () => {
    assert.deepEqual(await client.request('/read', { boundedRead: options(controller) }), { data: { ok: true }, status: 200 });
    assert.deepEqual(await client.request('/read'), { data: { legacy: true }, status: 200 });
  }, async (_url, init) => {
    calls.push(init!);
    return calls.length === 1 ? response([bytes('{"ok":'), bytes('true}')]) : { ok: true, status: 200, json: async () => ({ legacy: true }) } as Response;
  });
  assert.equal('boundedRead' in calls[0]!, false);
  assert.notEqual(calls[0]!.signal, controller.signal);
});

test('success and error overflows refuse before JSON parse without truncating', async () => {
  for (const status of [200, 429]) {
    let cancelled = false;
    await fakeFetch(async () => {
      const r = await new ApiClient('https://public-test.invalid').request('/read', { boundedRead: options(new AbortController(), { maxResponseBytes: 8 }) });
      assert.equal(r.code, 'BOUNDED_BODY_LIMIT'); assert.equal(r.data, undefined);
    }, async () => new Response(new ReadableStream({ start(c) { c.enqueue(bytes('not json and larger than cap')); }, cancel() { cancelled = true; } }), { status }));
    assert.equal(cancelled, true);
  }
});

test('advertised overflow and absent readable body refuse bounded reads', async () => {
  for (const reply of [response([bytes('{}')], 200, { 'content-length': '129' }), new Response(null)]) {
    await fakeFetch(async () => {
      const r = await new ApiClient('https://public-test.invalid').request('/read', { boundedRead: options(new AbortController()) });
      assert.equal(r.data, undefined);
      assert.ok(r.code === 'BOUNDED_BODY_LIMIT' || r.code === 'BOUNDED_BODY_UNAVAILABLE');
    }, async () => reply);
  }
});

test('timeout remains active after headers and cancels a hanging reader', async () => {
  let cancelled = false;
  await fakeFetch(async () => {
    const r = await new ApiClient('https://public-test.invalid').request('/read', { boundedRead: options(new AbortController(), { timeoutMs: 15 }) });
    assert.equal(r.code, 'BOUNDED_TIMEOUT');
  }, async () => new Response(new ReadableStream({ start(c) { c.enqueue(bytes('{')); }, cancel() { cancelled = true; } })));
  assert.equal(cancelled, true);
});

test('caller cancellation detaches its listener, cancels body and suppresses late fetch results', async () => {
  const caller = new AbortController();
  let added = 0; let removed = 0; let cancelled = false;
  const add = caller.signal.addEventListener.bind(caller.signal);
  const remove = caller.signal.removeEventListener.bind(caller.signal);
  caller.signal.addEventListener = ((...args: Parameters<typeof add>) => { added++; return add(...args); }) as typeof add;
  caller.signal.removeEventListener = ((...args: Parameters<typeof remove>) => { removed++; return remove(...args); }) as typeof remove;
  let resolve!: (r: Response) => void;
  await fakeFetch(async () => {
    const pending = new ApiClient('https://public-test.invalid').request('/read', { boundedRead: options(caller) });
    caller.abort();
    assert.equal((await pending).code, 'BOUNDED_ABORTED');
    resolve(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
    await new Promise<void>((done) => setImmediate(done));
  }, () => new Promise<Response>((done) => { resolve = done; }));
  assert.equal(cancelled, true); assert.equal(added, removed);
});

test('bounded HTTP errors reveal status only after counting their bodies', async () => {
  await fakeFetch(async () => {
    const r = await new ApiClient('https://public-test.invalid').request('/read', { boundedRead: options(new AbortController()) });
    assert.equal(r.status, 429); assert.equal(r.code, 'BOUNDED_HTTP_ERROR');
    assert.equal(r.error?.includes('untrusted diagnostic'), false);
  }, async () => response([bytes('untrusted diagnostic')], 429));
});

test('already aborted calls perform no fetch and success clears its timeout', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  context.mock.method(performance, 'now', () => 0);
  let calls = 0; let transportSignal: AbortSignal | undefined;
  const caller = new AbortController(); caller.abort();
  await fakeFetch(async () => {
    const client = new ApiClient('https://public-test.invalid');
    assert.equal((await client.request('/read', { boundedRead: options(caller) })).code, 'BOUNDED_ABORTED');
    assert.equal(calls, 0);
    assert.equal((await client.request('/read', { boundedRead: options(new AbortController(), { timeoutMs: 10 }) })).status, 200);
    context.mock.timers.tick(20);
    assert.equal(transportSignal?.aborted, false);
  }, async (_url, init) => { calls++; transportSignal = init!.signal!; return response([bytes('{}')]); });
});

test('empty transport chunks do not accumulate retained chunk copies', async () => {
  let emptyCopies = 0;
  const empty = new Uint8Array();
  empty.slice = () => { emptyCopies++; return new Uint8Array(); };
  const chunks = [...Array.from({ length: 8192 }, () => empty), bytes('{}')];
  await fakeFetch(async () => {
    const result = await new ApiClient('https://public-test.invalid').request('/read', {
      boundedRead: options(new AbortController(), { maxResponseBytes: 2, timeoutMs: 1000 }),
    });
    assert.deepEqual(result.data, {});
    assert.equal(emptyCopies, 0);
  }, async () => response(chunks));
});

test('Captured authority refuses before dispatch and cancels a body received after revocation', async () => {
  const client = new ApiClient('https://public-test.invalid');
  let calls = 0, cancelled = false;
  await fakeFetch(async () => {
    const before = await client.request('/bounded', { boundedRead: options(new AbortController(), {
      assertCurrent: () => { throw new Error('synthetic authority revoked'); },
    }) });
    assert.ok(before.code === 'BOUNDED_AUTHORITY_CHANGED');
    assert.ok(calls === 0);
    let checks = 0;
    const after = await client.request('/bounded', { boundedRead: options(new AbortController(), {
      assertCurrent: () => { if (++checks > 1) throw new Error('synthetic authority revoked'); },
    }) });
    assert.ok(after.code === 'BOUNDED_AUTHORITY_CHANGED');
    assert.ok(after.data === undefined);
    assert.ok(cancelled);
  }, async () => {
    calls++;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes('{"public":true}')); },
      cancel() { cancelled = true; },
    }));
  });
});

test('Bounded Grin broadcast aborts a withheld response body without retrying the POST', async () => {
  const { SmirkApi } = await import('../index');
  const { createChainProviders } = await import('../../chain/registry');
  const client = new SmirkApi('https://public-test.invalid');
  const provider = createChainProviders(client).grin();
  const controller = new AbortController();
  let entered!: () => void;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  let calls = 0, cancelled = false;
  await fakeFetch(async () => {
    const pending = provider.broadcast({ tx: { offset: 'synthetic-public-transaction' } }, options(controller));
    await reading;
    controller.abort();
    const result = await pending;
    assert.ok(result.code === 'BOUNDED_ABORTED' && result.data === undefined);
    assert.ok(calls === 1 && cancelled);
  }, async (_url, request) => {
    calls++; assert.ok(request?.method === 'POST');
    return new Response(new ReadableStream<Uint8Array>({
      pull() { entered(); return new Promise<void>(() => undefined); },
      cancel() { cancelled = true; },
    }));
  });
});

test('Scoped social lookup and funding methods are single bounded attempts and reject stale authority', async () => {
  const { SmirkApi } = await import('../index');
  const client = new SmirkApi('https://public-test.invalid');
  let calls = 0;
  const run = [
    (read: ReturnType<typeof options>) => client.lookupSmirkName('public-fixture', read),
    (read: ReturnType<typeof options>) => client.lookupSocial('fixture', 'public-fixture', read),
    (read: ReturnType<typeof options>) => client.createSocialTip({ asset: 'grin', amount: 42, is_public: true,
      encrypted_key: 'public-invalid-fixture', tip_address: 'public-invalid-commitment' } as never, read),
    (read: ReturnType<typeof options>) => client.attachSocialTipFunding('public-tip', 'public-funding', read),
  ];
  await fakeFetch(async () => {
    for (const call of run) {
      const before = calls;
      const refused = await call(options(new AbortController(), { assertCurrent: () => { throw new Error('Synthetic authority revoked'); } }));
      assert.equal(refused.code, 'BOUNDED_AUTHORITY_CHANGED');
      assert.equal(calls, before);
      const result = await call(options(new AbortController()));
      assert.equal(result.status, 503);
      assert.equal(calls, before + 1, 'one authorized attempt cannot enter the default retry path');
    }
  }, async () => { calls++; return response([bytes('{"error":"synthetic refusal"}')], 503); });
});

test('bounded selected-chain heights refuse redirects and caching while legacy GET options stay unchanged',async()=>{
  const {SmirkApi}=await import('../index');
  const client=new SmirkApi('https://public-test.invalid'),calls:RequestInit[]=[],controller=new AbortController();
  await fakeFetch(async()=>{
    const bounded=await client.getBlockchainHeights(options(controller));assert.equal(bounded.data?.wow,201);
    const legacy=await client.getBlockchainHeights();assert.equal(legacy.data?.wow,201);
  },async(url,init)=>{
    assert.equal(String(url),'https://public-test.invalid/wallet/heights');calls.push(init!);
    return response([bytes('{"btc":null,"ltc":null,"xmr":null,"wow":201,"grin":null}')]);
  });
  assert.equal(calls[0]!.method,'GET');assert.equal(calls[0]!.redirect,'error');assert.equal(calls[0]!.cache,'no-store');
  assert.notEqual(calls[0]!.signal,controller.signal);assert.equal('boundedRead' in calls[0]!,false);
  assert.equal(calls[1]!.method,'GET');assert.equal(calls[1]!.redirect,undefined);assert.equal(calls[1]!.cache,undefined);
});

test('registered settlement watch can cross a light-wallet poll and still abort on owner cancellation', async () => {
  const client = new ApiClient('https://watch-test.invalid');
  client.setWalletApiStyle('namespaced');
  const owner = new AbortController();
  const terminals: Promise<void>[] = [];
  const init = {
    method: 'POST', redirect: 'error' as const, cache: 'no-store' as const,
    body: JSON.stringify({ address: '4'.repeat(95), joint_view_key: '1'.repeat(64),
      preparation_digest: '2'.repeat(64), restore_origin: 7 }),
    boundedRead: options(owner, { timeoutMs: 20_000, maxResponseBytes: 4096,
      assertCurrent() {}, trackTerminal(t) { terminals.push(t); } }),
  };
  let dispatched = 0;
  await fakeFetch(async () => {
    const refused = await client.request('/wallet/lws/wow_evidence', init);
    assert.equal(refused.code, 'BOUNDED_INVALID_OPTIONS');
    assert.equal((await client.request('/wallet/lws/wow_watch', init)).status, 200);
    const pending = client.request('/wallet/lws/xmr_watch', init);
    owner.abort();
    assert.equal((await pending).code, 'BOUNDED_ABORTED');
    await Promise.all(terminals);
    assert.equal(dispatched, 2);
  }, async (_url, request) => {
    if (++dispatched === 1) {
      await new Promise(resolve => setTimeout(resolve, 10_100));
      return response([bytes('{}')]);
    }
    return new Promise<Response>((_resolve, reject) =>
      request!.signal!.addEventListener('abort', () => reject(new Error('cancelled')), {once:true}));
  });
});

test('Tor preflight budget applies only to guarded genesis and height reads', async () => {
  const client = new ApiClient('https://public-test.invalid');
  const controller = new AbortController();
  const read = options(controller, {timeoutMs:60_000, maxResponseBytes:16_384, assertCurrent() {}});
  const genesis = {method:'POST', body:'{"height":0}', cache:'no-store', redirect:'error'} as const;
  const heights = {method:'GET', cache:'no-store', redirect:'error'} as const;
  let calls = 0;
  await fakeFetch(async () => {
    const header = (init:RequestInit, boundedRead = read) =>
      client.request('/wallet/btc/header', {...init, boundedRead});
    assert.equal((await header(genesis)).code,'BOUNDED_INVALID_OPTIONS');
    client.setWalletApiStyle('namespaced');
    assert.equal((await header(genesis)).status,200);
    assert.equal((await client.request('/wallet/heights',{...heights,boundedRead:read})).status,200);
    const blocked = [
      header({...genesis, body:'{"height":1}'}),
      header({...genesis, redirect:'follow'}),
      header({...genesis, cache:'default'}),
      header(genesis,{...read,timeoutMs:60_001}),
      header(genesis,{...read,maxResponseBytes:16_385}),
      header(genesis,options(controller,{timeoutMs:60_000})),
      client.request('/wallet/heights',{...genesis,boundedRead:read}),
      client.request('/unrelated',{...heights,boundedRead:read}),
    ];
    for (const result of await Promise.all(blocked)) assert.equal(result.code,'BOUNDED_INVALID_OPTIONS');
    assert.equal(calls,2);
  }, async () => { calls++; return Response.json({}); });
});
