import test from 'node:test';
import assert from 'node:assert/strict';
import { TrocadorSwap } from '../trocador';
import { ThorchainSwap } from '../thorchain';

const order = 'ab'.repeat(32);

for (const provider of ['trocador', 'thorchain'] as const) {
  test(`${provider} bounds a status read even when the transport stalls after headers`, async t => {
    let deadline = new AbortController();
    t.mock.method(AbortSignal, 'timeout', (ms: number) => {
      assert.equal(ms, 30_000);
      return deadline.signal;
    });
    let calls = 0;
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      assert.equal(init?.signal, deadline.signal);
      if (++calls === 1) return new Response(new ReadableStream());
      return Response.json(provider === 'trocador' ? [{ trade_id: order, status: 'waiting' }] : {});
    };
    const swap = provider === 'trocador' ? new TrocadorSwap({ apiKey: 'fixture', fetch }) : new ThorchainSwap({ fetch, sleep: async () => {} });
    const first = swap.status(order);
    await new Promise(resolve => setImmediate(resolve));
    deadline.abort(new DOMException('Status timeout', 'TimeoutError'));
    await assert.rejects(first, { name: 'TimeoutError' });
    deadline = new AbortController();
    assert.deepEqual(await swap.status(order), { state: 'pending', reason: 'awaiting_deposit' });
    assert.equal(calls, 2);
  });
}

test('Trocador selects the matching trade and refuses a missing or ambiguous identity', async () => {
  const other = { trade_id: 'other', status: 'finished' }, wanted = { trade_id: order, status: 'waiting' };
  let rows = [other, wanted];
  const swap = new TrocadorSwap({ apiKey: 'fixture', fetch: async () => Response.json(rows) });
  assert.deepEqual(await swap.status(order), { state: 'pending', reason: 'awaiting_deposit' });
  for (const bad of [[other], [wanted, wanted], [{ status: 'finished' }]]) {
    rows = bad as typeof rows;
    await assert.rejects(swap.status(order), { code: 'network_error' });
  }
});

test('a THORChain status timeout while queued never sends a late request', async t => {
  const deadlines: AbortController[] = [];
  t.mock.method(AbortSignal, 'timeout', () => {
    const controller = new AbortController();
    deadlines.push(controller);
    return controller.signal;
  });
  let calls = 0;
  const swap = new ThorchainSwap({ fetch: async () => {
    calls++;
    return new Promise<Response>(() => {});
  } });
  const first = swap.status(order);
  const queued = swap.status('cd'.repeat(32));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  deadlines[1]!.abort();
  await assert.rejects(queued, { name: 'AbortError' });
  deadlines[0]!.abort();
  await assert.rejects(first, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
});
