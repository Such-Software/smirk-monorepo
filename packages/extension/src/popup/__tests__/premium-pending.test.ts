import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPendingPremium, savePendingPremium, clearPendingPremium } from '../premium-pending';

test('checkout requires durable readback and only the reviewed invoice can be removed', async () => {
  const invoice = { invoiceId:'a', planId:'plan', rail:null, payTo:'https://example.test', apiBase:'https://api.test', createdAt:1 };
  const storage: Record<string, unknown> = {};
  let ignore = true;
  const local = {
    async get() { return storage; },
    async set(values: Record<string, unknown>) { if (!ignore) Object.assign(storage, values); },
    async remove(key: string) { if (!ignore) delete storage[key]; },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { storage: { local } } });
  try {
    await assert.rejects(savePendingPremium('wallet', invoice));
    ignore = false;
    await savePendingPremium('wallet', invoice);
    const other = { ...invoice, invoiceId:'b' };
    await assert.rejects(savePendingPremium('wallet', other));
    await assert.rejects(clearPendingPremium('wallet', other));
    assert.deepEqual(await loadPendingPremium('wallet'), invoice);
    ignore = true;
    await assert.rejects(clearPendingPremium('wallet', invoice));
    ignore = false;
    await clearPendingPremium('wallet', invoice);
    assert.equal(await loadPendingPremium('wallet'), null);
    local.get = async () => { throw new Error('unavailable'); };
    await assert.rejects(loadPendingPremium('wallet'));
  } finally {
    if (previous) Object.defineProperty(globalThis, 'chrome', previous);
    else Reflect.deleteProperty(globalThis, 'chrome');
  }
});
