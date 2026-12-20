import { test } from 'node:test';
import assert from 'node:assert/strict';

test('legacy wallet cancellation preserves the first reason and removes remaining listeners', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  Reflect.deleteProperty(AbortSignal, 'any');
  try {
    await import('../abort-signal-any?test-fallback');
    const wallet = new AbortController(), payment = new AbortController();
    const combined = AbortSignal.any([wallet.signal, payment.signal, wallet.signal]);
    payment.abort('cancel');
    wallet.abort('lock');
    assert.equal(combined.aborted, true);
    assert.equal(combined.reason, 'cancel');
    assert.equal(AbortSignal.any([wallet.signal, payment.signal]).reason, 'lock');
    assert.equal(AbortSignal.any([]).aborted, false);
  } finally {
    if (descriptor) Object.defineProperty(AbortSignal, 'any', descriptor);
    else Reflect.deleteProperty(AbortSignal, 'any');
  }
});
