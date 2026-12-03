import assert from 'node:assert/strict';
import test from 'node:test';
import { probeDesktopChains, probeDesktopStatus, supportsDesktopStatus } from '../desktop-status';

function browser(grant = true) {
  const calls: unknown[] = [];
  const receive = new Set<(message: unknown) => void>();
  const disconnect = new Set<() => void>();
  const port = {
    onMessage: { addListener: (fn: (message: unknown) => void) => receive.add(fn), removeListener: (fn: (message: unknown) => void) => receive.delete(fn) },
    onDisconnect: { addListener: (fn: () => void) => disconnect.add(fn), removeListener: (fn: () => void) => disconnect.delete(fn) },
    postMessage: (message: unknown) => calls.push(message),
    disconnect: () => calls.push('closed'),
  };
  return { calls, receive, disconnect, api: {
    permissions: { request: async (permission: unknown) => { calls.push(permission); return grant; } },
    runtime: { connectNative: (host: string) => { calls.push(host); return port; } },
  } };
}
test('desktop status requests only the one permitted operation and verifies the whole reply', async t => {
  const g = globalThis as unknown as Record<string, unknown>;
  const previous = Object.getOwnPropertyDescriptor(g, 'chrome');
  t.after(() => { if (previous) Object.defineProperty(g, 'chrome', previous); else delete g.chrome; });
  for (const [reply, expected] of [
    [{ version: 1, desktop: 'available' }, 'available'],
    [{ version: 1, desktop: 'unavailable' }, 'unavailable'],
    [{ version: 1, desktop: 'available', signing: true }, 'invalid'],
    [{ version: 2, desktop: 'available' }, 'invalid'],
    [null, 'invalid'],
  ] as const) {
    const b = browser();
    Object.defineProperty(g, 'chrome', { configurable: true, value: b.api });
    const result = probeDesktopStatus(new AbortController().signal);
    await Promise.resolve();
    assert.deepEqual(b.calls, [{ permissions: ['nativeMessaging'] }, 'cash.smirk.wallet_status', { version: 1, action: 'status' }]);
    b.receive.forEach(fn => fn(reply));
    assert.equal(await result, expected);
    assert.equal(b.receive.size + b.disconnect.size, 0);
    assert.equal(b.calls.at(-1), 'closed');
  }
  const denied = browser(false);
  Object.defineProperty(g, 'chrome', { configurable: true, value: denied.api });
  assert.equal(await probeDesktopStatus(new AbortController().signal), 'denied');
  assert.equal(denied.calls.length, 1);
  await assert.rejects(probeDesktopStatus(AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(denied.calls.length, 1, 'a closed screen must never request browser permission');
  const missing = browser();
  Object.defineProperty(g, 'chrome', { configurable: true, value: missing.api });
  const result = probeDesktopStatus(new AbortController().signal);
  await Promise.resolve();
  missing.disconnect.forEach(fn => fn());
  assert.equal(await result, 'host-unavailable');
  const abort = new AbortController();
  const dropped = probeDesktopStatus(abort.signal);
  await Promise.resolve();
  abort.abort();
  await assert.rejects(dropped, { name: 'AbortError' });
  assert.equal(missing.receive.size + missing.disconnect.size, 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hung = probeDesktopStatus(new AbortController().signal);
  await Promise.resolve();
  t.mock.timers.tick(5000);
  assert.equal(await hung, 'timeout');
  assert.equal(missing.receive.size + missing.disconnect.size, 0);
});

test('only the store release on supported desktop platforms offers the desktop status check', () => {
  const store = 'mbohhckapcchfmanheggbkekofhajnci';
  const chromium = 'Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36';
  assert.equal(supportsDesktopStatus('MacIntel', store, chromium), true);
  assert.equal(supportsDesktopStatus('Win32', store, chromium), true);
  assert.equal(supportsDesktopStatus('Linux x86_64', store, chromium), true);
  assert.equal(supportsDesktopStatus('iPhone', store, chromium), false);
  assert.equal(supportsDesktopStatus('Linux armv8l', store, chromium + ' Android Mobile'), false);
  assert.equal(supportsDesktopStatus('Win32', store, chromium + ' Edg/140.0'), false);
  assert.equal(supportsDesktopStatus('MacIntel', store, 'Mozilla/5.0 Firefox/140.0'), false);
  assert.equal(supportsDesktopStatus('MacIntel', 'wallet@smirk.cash', chromium), false);
  assert.equal(supportsDesktopStatus('MacIntel', 'smirk-desktop', chromium), false);
});

test('linked chain reads use a fixed request and accept only the five public chain flags', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'chrome', previous); else Reflect.deleteProperty(globalThis, 'chrome'); });
  for (const [reply, expected] of [
    [{ version: 1, enabledChains: 10 }, { chains: ['LTC', 'WOW'] }],
    [{ version: 1, enabledChains: null }, 'unavailable'],
    [{ version: 1, enabledChains: 32 }, 'invalid'],
    [{ version: 1, enabledChains: 1, backend: 'unexpected' }, 'invalid'],
  ] as const) {
    const b = browser();
    Object.defineProperty(globalThis, 'chrome', { configurable: true, value: b.api });
    const result = probeDesktopChains(new AbortController().signal);
    await Promise.resolve();
    assert.deepEqual(b.calls, [{ permissions: ['nativeMessaging'] }, 'cash.smirk.wallet_status', { version: 1, action: 'readBackendChainsTor' }]);
    b.receive.forEach(fn => fn(reply));
    assert.deepEqual(await result, expected);
  }
});
