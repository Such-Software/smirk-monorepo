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

test('already aborted calls perform no fetch and success clears its timeout', async () => {
  let calls = 0; let transportSignal: AbortSignal | undefined;
  const caller = new AbortController(); caller.abort();
  await fakeFetch(async () => {
    const client = new ApiClient('https://public-test.invalid');
    assert.equal((await client.request('/read', { boundedRead: options(caller) })).code, 'BOUNDED_ABORTED');
    assert.equal(calls, 0);
    assert.equal((await client.request('/read', { boundedRead: options(new AbortController(), { timeoutMs: 10 }) })).status, 200);
    await new Promise((done) => setTimeout(done, 20));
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
