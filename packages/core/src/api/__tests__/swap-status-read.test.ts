import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient } from '../client';
import { createSwapMethods } from '../swap';

test('a stalled backend swap body reaches the mirror deadline and cancels the read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let cancelled = false;
  const client = new ApiClient('https://wallet.invalid');
  client.setTransport(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{')); },
    cancel() { cancelled = true; },
  })));
  const read = createSwapMethods(client).getSwap('test');
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(10_000);
  assert.equal((await read).code, 'BOUNDED_TIMEOUT');
  assert.equal(cancelled, true);
});
