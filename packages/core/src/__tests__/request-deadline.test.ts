import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient } from '../api/client';
import { fetchPrices } from '../wallet-flow';

for (const phase of ['headers', 'json', 'text']) {
  test('deadline covers stalled ' + phase + ' without replaying a POST', async () => {
    const api = new ApiClient('https://unused.invalid');
    let calls = 0;
    const stalled = new Promise<never>(() => {});
    api.setTransport(async () => {
      calls++;
      return phase === 'headers' ? stalled : {
        ok: phase === 'json', status: phase === 'json' ? 200 : 503,
        json: () => stalled, text: () => stalled,
      } as unknown as Response;
    });
    const result = await api.request('/test', { timeoutMs: 10, method: 'POST' });
    assert.equal(result.error, 'Request timed out');
    assert.equal(calls, 1);
  });
}
test('cancel interrupts an uncooperative transport', async () => {
  const controller = new AbortController();
  const api = new ApiClient();
  api.setTransport(() => new Promise<never>(() => {}));
  const result = api.request('/test', { signal: controller.signal });
  controller.abort();
  assert.equal((await result).error, 'Request cancelled');
});

test('quotes require a fresh USD base and positive rates', async () => {
  const quotes = (currency: string | undefined, updated_at: string | null) => fetchPrices({
    getBaseUrl: () => 'mock',
    getCapabilities: async () => ({}),
    getPrices: async () => ({ data: { currency, updated_at, prices: { btc: 50000, wow: -1 } } }),
  } as unknown as Parameters<typeof fetchPrices>[0]);
  const now = new Date().toISOString();
  assert.equal((await quotes(undefined, now)).btc, null);
  assert.equal((await quotes('eur', now)).btc, null);
  assert.equal((await quotes('usd', null)).btc, null);
  assert.equal((await quotes('usd', new Date(0).toISOString())).btc, null);
  assert.equal((await quotes('usd', now)).wow, null);
  assert.equal((await quotes('usd', now)).btc, 50000);
});
