import test from 'node:test';
import assert from 'node:assert/strict';
import { fundingTransport, FundingRefusal } from '../lib/controlled-funding-network';

const BASE = 'https://api.smirk.cash/api/v1';
const request = (signal?: AbortSignal) => ({ method: 'POST', body: '{}', signal });
const canceled = (error: unknown) => error instanceof FundingRefusal && error.code === 'request_timeout_or_cancelled';
function transport(fetcher: typeof fetch, parent = new AbortController()) {
  return fundingTransport(fetcher, [], performance.now() + 5000, parent.signal,
    { assertCurrent() {}, filter(_path, value) { return value; } });
}

test('an already canceled provider request never reaches the original fetch', async () => {
  let calls = 0;
  const owned = transport((async () => { calls++; throw Error('unreachable'); }) as typeof fetch);
  const provider = new AbortController();
  provider.abort('private cancellation detail');
  try { await assert.rejects(owned.fetch(BASE + '/auth/nostr', request(provider.signal)), canceled); }
  finally { owned.close(); }
  assert.equal(calls, 0);
});

for (const owner of ['provider', 'parent'] as const) {
  test(`${owner} cancellation aborts an in-flight original fetch without exposing its reason`, async () => {
    const provider = new AbortController(), parent = new AbortController();
    let entered!: () => void, observed: AbortSignal | null | undefined;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const owned = transport((async (_url, init) => {
      observed = init?.signal;
      entered();
      return await new Promise<Response>((_resolve, reject) => {
        observed!.addEventListener('abort', () => reject(Error('private network cancellation detail')), { once: true });
      });
    }) as typeof fetch, parent);
    const pending = owned.fetch(BASE + '/auth/nostr', request(provider.signal));
    const refused = assert.rejects(pending, canceled);
    await started;
    (owner === 'provider' ? provider : parent).abort('private cancellation detail');
    try { await refused; assert.equal(observed?.aborted, true); }
    finally { owned.close(); }
  });
}

test('provider cancellation remains effective after response headers while the body is pending', async () => {
  const provider = new AbortController();
  let reading!: () => void;
  const started = new Promise<void>(resolve => { reading = resolve; });
  const owned = transport((async (url, init) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        init!.signal!.addEventListener('abort', () => controller.error(Error('private body cancellation detail')), { once: true });
      },
      pull() { reading(); },
    });
    const response = new Response(body);
    Object.defineProperty(response, 'url', { value: url });
    return response;
  }) as typeof fetch);
  const pending = owned.fetch(BASE + '/auth/nostr', request(provider.signal));
  const refused = assert.rejects(pending, canceled);
  await started;
  provider.abort();
  try { await refused; }
  finally { owned.close(); }
});
