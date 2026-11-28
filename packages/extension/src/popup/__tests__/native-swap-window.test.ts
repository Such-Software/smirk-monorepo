import test from 'node:test';
import assert from 'node:assert/strict';
import { activeSwapRoute, focusSwapOwner, findActiveSwapWindow, registerActiveSwapWindow } from '../native-swap-window';

test('open the role surface that actually renders the active swap', () => {
  const view = { closed: false, settlement: { state: 'idle' } };
  const route = (patch: object) => activeSwapRoute({ ...view, ...patch } as Parameters<typeof activeSwapRoute>[0]);
  assert.equal(route({}), null);
  assert.equal(route({ taker: {} }), 'swap/native/browse');
  assert.equal(route({ maker: {} }), 'swap/native/my-offers');
  assert.equal(route({ reverseMaker: {}, taker: {} }), 'swap/native/my-offers');
  assert.equal(route({ reverseRequester: {}, reverseLeader: {} }), 'swap/native/browse');
  assert.equal(route({ fundedRecovery: {} }), 'swap/native/saved');
  assert.equal(route({ settlement: { state: 'ready' } }), 'swap/native/saved');
  assert.equal(route({ closed: true, taker: {} }), null);
});

test('focus an existing matching tab and window and recheck the owner before navigating', async t => {
  const host = new EventTarget();
  const popup = new EventTarget();
  const calls: unknown[] = [];
  let route: string | null = 'swap/native/browse';
  const open = () => focusSwapOwner(() => route, false, async path => { calls.push(path); });
  const scope = 'wallet A at backend A';
  const globals = globalThis as unknown as Record<string, unknown>;
  const restoreChrome = Object.getOwnPropertyDescriptor(globals, 'chrome');
  const restoreWindow = Object.getOwnPropertyDescriptor(globals, 'window');
  t.after(() => {
    if (restoreChrome) Object.defineProperty(globals, 'chrome', restoreChrome); else delete globals.chrome;
    if (restoreWindow) Object.defineProperty(globals, 'window', restoreWindow); else delete globals.window;
  });
  Object.defineProperty(globals, 'window', { configurable: true, writable: true, value: host });
  Object.defineProperty(globals, 'chrome', { configurable: true, value: {
    extension: { getViews: () => [popup, host] },
    tabs: {
      getCurrent: async () => ({ id: 42, windowId: 7 }),
      update: async (id: number, options: unknown) => { calls.push([id, options]); },
    },
    windows: { update: async (id: number, options: unknown) => { calls.push([id, options]); } },
  } });
  const unregister = registerActiveSwapWindow({ scope, open });
  globals.window = popup;
  assert.equal(findActiveSwapWindow('wallet B at backend A'), undefined);
  assert.equal(findActiveSwapWindow('wallet A at backend B'), undefined);
  const owner = findActiveSwapWindow(scope);
  assert.ok(owner);
  await owner.open();
  assert.deepEqual(calls, [[42, { active: true }], [7, { focused: true }], route]);
  route = null;
  await assert.rejects(owner.open(), /no longer active/);
  assert.equal(calls.length, 3);
  host.dispatchEvent(new Event('pagehide'));
  assert.equal(findActiveSwapWindow(scope), undefined);
  unregister();
});
