import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h, options, render } from 'preact';
import { InMemoryStorage, RouteController, SessionStateStore } from '@smirk/core';
import { StateProvider } from '../../../state/hooks';
import { AppShell } from '../AppShell';
import { byTestId, click, installMiniDom, miniDocument, MiniElement, type MiniNode } from '../../__tests__/mini-dom';

const effects = options as { requestAnimationFrame?: ((fn: () => void) => void) | undefined };
const globals = globalThis as any;
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r)); };
let root: MiniElement;
let restore: () => void;
let previousObserver: unknown;
let previousRaf: typeof effects.requestAnimationFrame;
let measure: (width: number) => void;

beforeEach(() => {
  restore = installMiniDom();
  previousObserver = globals.ResizeObserver;
  globals.ResizeObserver = class {
    constructor(fn: (entries: { contentRect: { width: number } }[]) => void) {
      measure = (width) => fn([{ contentRect: { width } }]);
    }
    observe() {} disconnect() {}
  };
  previousRaf = effects.requestAnimationFrame;
  effects.requestAnimationFrame = (fn) => { setImmediate(fn); };
  root = miniDocument.createElement('div');
});
afterEach(async () => {
  render(null, root as unknown as Element);
  await settle();
  effects.requestAnimationFrame = previousRaf;
  if (previousObserver === undefined) delete globals.ResizeObserver;
  else globals.ResizeObserver = previousObserver;
  restore();
});

function named(root: MiniNode, label: string): MiniElement {
  if (root instanceof MiniElement && root.getAttribute('aria-label') === label) return root;
  for (const child of root.childNodes) {
    try { return named(child, label); } catch { /* Continue through siblings. */ }
  }
  throw new Error(`Missing control: ${label}`);
}

async function mount(layout: 'auto' | 'popup' | 'wide' = 'auto', busy = false) {
  const calls: string[] = [];
  const store = new SessionStateStore(new InMemoryStorage());
  render(h(StateProvider, { store, router: new RouteController(store),
    children: h(AppShell, {
      layout,
      routes: { home: h('p', null, 'Wallet') },
      brand: { label: 'Smirk Wallet', iconUrl: 'public-logo.svg' },
      identityControl: h('button', { 'aria-label': 'Active identity', onClick: () => calls.push('identity') }, 'Account'),
      headerActions: h('button', { 'aria-label': 'Refresh balances', disabled: busy, onClick: () => calls.push('refresh') }, '↻'),
      onLock: () => calls.push('lock'),
      onPopOut: () => calls.push('popout'),
      onOpenInTab: () => calls.push('tab'),
    }),
  }), root as unknown as Element);
  await settle();
  return calls;
}

test('sidebar keeps account selection and icon actions in one named control group', async () => {
  const calls = await mount('wide');
  const sidebar = byTestId(root, 'app-shell-sidebar')!;
  const controls = named(sidebar, 'Wallet controls');
  const actions = named(controls, 'Wallet actions');
  assert.equal(named(controls, 'Active identity').parentNode?.parentNode, controls);
  for (const label of ['Refresh balances', 'Open in a browser tab', 'Lock wallet']) {
    assert.equal(named(actions, label).parentNode, actions);
    click(named(actions, label));
  }
  click(named(controls, 'Active identity'));
  assert.deepEqual(calls, ['refresh', 'tab', 'lock', 'identity']);
  assert.equal(actions.style.flexWrap, 'nowrap');
  assert.throws(() => named(sidebar, 'Open in its own window'));
});

test('measured resize preserves controls and switches between sidebar and popup', async () => {
  await mount();
  for (const [width, expected] of [[1024, 'wide'], [380, 'popup'], [768, 'wide']] as const) {
    measure(width);
    await settle();
    assert.equal(byTestId(root, 'app-shell-root')?.getAttribute('data-layout'), expected);
    assert.ok(named(root, 'Active identity'));
    assert.ok(named(root, 'Refresh balances'));
    assert.ok(named(root, 'Lock wallet'));
    assert.equal(Boolean(byTestId(root, 'app-shell-sidebar')), expected === 'wide');
  }
});

test('popup keeps account and window actions together and preserves direct click callbacks', async () => {
  const calls = await mount('popup');
  const controls = byTestId(root, 'app-shell-header-actions')!;
  assert.ok(named(controls, 'Active identity'));
  for (const [label, call] of [['Open in a browser tab', 'tab'], ['Open in its own window', 'popout'], ['Lock wallet', 'lock']]) {
    click(named(controls, label!));
    assert.equal(calls.at(-1), call);
  }
  assert.equal(byTestId(root, 'app-shell-sidebar'), null);
});

test('refresh remains disabled while busy without blocking account selection or lock', async () => {
  const calls = await mount('wide', true);
  assert.equal(click(named(root, 'Refresh balances')), false);
  click(named(root, 'Active identity'));
  click(named(root, 'Lock wallet'));
  assert.deepEqual(calls, ['identity', 'lock']);
});

test('a shell without account actions does not show an empty control panel', async () => {
  const store = new SessionStateStore(new InMemoryStorage());
  render(h(StateProvider, { store, router: new RouteController(store),
    children: h(AppShell, { layout: 'wide', routes: {} }),
  }), root as unknown as Element);
  await settle();
  assert.ok(byTestId(root, 'app-shell-sidebar'));
  assert.equal(byTestId(root, 'app-shell-account-controls'), null);
});

test('desktop-only Connections opens from the sidebar without adding a popup tab', async () => {
  const store = new SessionStateStore(new InMemoryStorage());
  const router = new RouteController(store);
  const shell = (layout: 'wide' | 'popup', desktop: boolean) => h(StateProvider, { store, router,
    children: h(AppShell, { layout, routes: {
      home: h('p', null, 'Wallet'),
      settings: h('p', { 'data-testid': 'general-settings' }, 'Settings'),
      ...(desktop ? { connections: h('p', { 'data-testid': 'connection-content' }, 'Tor') } : {}),
    } }),
  });
  render(shell('wide', false), root as unknown as Element);
  await settle();
  assert.equal(byTestId(root, 'nav-tab-connections'), null);

  render(shell('wide', true), root as unknown as Element);
  await settle();
  const connectionTab = byTestId(root, 'nav-tab-connections')!;
  assert.ok(connectionTab);
  click(connectionTab);
  await settle();
  assert.equal((await router.get()).current, 'connections');
  assert.ok(byTestId(root, 'connection-content'));
  assert.equal(connectionTab.getAttribute('aria-selected'), 'true');

  render(shell('popup', true), root as unknown as Element);
  await settle();
  assert.equal(byTestId(root, 'nav-tab-connections'), null);
  assert.ok(byTestId(root, 'connection-content'));

  render(shell('popup', false), root as unknown as Element);
  await settle();
  assert.equal(byTestId(root, 'nav-tab-connections'), null);
  assert.ok(byTestId(root, 'general-settings'));
});
