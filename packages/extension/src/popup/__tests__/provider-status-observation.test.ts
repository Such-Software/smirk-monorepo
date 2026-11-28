import test from 'node:test';
import assert from 'node:assert/strict';
import { TrocadorSwap, type SwapStatus } from '@smirk/swap';
import { readProviderStatus } from '../provider-status-observation';

test('provider polls share in-flight and recent outcomes only for the same wallet, route and trade', async t => {
  const timers: Array<() => void> = [];
  const makeView = () => ({ closed: false, setTimeout: (fn: () => void) => timers.push(fn) });
  const first = makeView(), second = makeView();
  const globals = globalThis as unknown as Record<string, unknown>;
  const restore = ['chrome', 'window'].map(key => [key, Object.getOwnPropertyDescriptor(globals, key)] as const);
  t.after(() => { for (const [key, descriptor] of restore) {
    if (descriptor) Object.defineProperty(globals, key, descriptor); else delete globals[key];
  } });
  Object.defineProperty(globals, 'chrome', { configurable: true, value: { extension: { getViews: () => [first, second] } } });
  Object.defineProperty(globals, 'window', { configurable: true, writable: true, value: first });

  for (const provider of ['thorchain', 'trocador'] as const) {
    const scope = { wallet: 'wallet-one', backend: 'backend-one', apiStyle: 'flat', provider, order: 'order-one', source: 'tx-or-tracking-source' };
    const pending: SwapStatus = { state: 'pending', reason: 'in_progress' };
    let calls = 0, finish!: (result: SwapStatus) => void;
    const read = async () => { calls++; return new Promise<SwapStatus>(resolve => { finish = resolve; }); };
    globals.window = first;
    const a = readProviderStatus(scope, read);
    globals.window = second;
    const b = readProviderStatus(scope, read);
    await Promise.resolve();
    assert.equal(calls, 1);
    finish(pending);
    assert.deepEqual(await Promise.all([a, b]), [pending, pending]);
    const immediate = async (): Promise<SwapStatus> => { calls++; return pending; };
    assert.equal(await readProviderStatus(scope, immediate), pending);
    assert.equal(calls, 1);
    for (const key of ['wallet', 'backend', 'apiStyle', 'order', 'source'] as const) {
      const before = calls;
      await readProviderStatus({ ...scope, [key]: 'different' }, immediate);
      assert.equal(calls, before + 1, `separate ${key}`);
    }
    timers.splice(0).forEach(f => f());
    const before = calls;
    await assert.rejects(readProviderStatus(scope, async () => { throw Error('provider unavailable'); }));
    assert.equal(await readProviderStatus(scope, immediate), pending);
    assert.equal(calls, before + 1, 'a refused read can be retried');
    timers.splice(0).forEach(f => f());
  }
  const scope = { wallet: 'w', backend: 'b', apiStyle: 'flat', provider: 'trocador' as const, order: 'x', source: null };
  let deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  let attempts = 0;
  const provider = new TrocadorSwap({ apiKey: 'fixture', fetch: async () => {
    return ++attempts === 1 ? new Promise<Response>(() => {}) : Response.json([{ trade_id: 'x', status: 'waiting' }]);
  } });
  globals.window = first;
  const stalled = readProviderStatus(scope, () => provider.status('x'));
  globals.window = second;
  const shared = readProviderStatus(scope, () => provider.status('x'));
  await new Promise(resolve => setImmediate(resolve));
  deadline.abort(new DOMException('Status timeout', 'TimeoutError'));
  await Promise.all([stalled, shared].map(result => assert.rejects(result, { name: 'TimeoutError' })));
  deadline = new AbortController();
  assert.deepEqual(await readProviderStatus(scope, () => provider.status('x')), { state: 'pending', reason: 'awaiting_deposit' });
  assert.equal(attempts, 2, 'both views observed one timeout and the next read succeeded');

});
