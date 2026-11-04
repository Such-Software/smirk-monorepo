import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h, options, render } from 'preact';
import { MockController, type BrowserFrameRect } from '@smirk/dapp-browser';
import { BrowserShell } from '../BrowserShell';
import { installMiniDom, miniDocument, MiniElement } from '../../__tests__/mini-dom';

class Frames extends MockController {
  placements: BrowserFrameRect[] = [];
  hidden = false;
  override async setFrameRect(r: BrowserFrameRect) { this.placements.push({ ...r }); this.hidden = r.width <= 0 || r.height <= 0; }
  override async hideFrame() { this.hidden = true; }
}
const effects = options as { requestAnimationFrame?: ((fn: () => void) => void) | undefined };
const globals = globalThis as any;
let restore: () => void;
let previous: Record<string, unknown>;
let raf: typeof effects.requestAnimationFrame;
let root: MiniElement;
let callbacks: (() => void)[];
let events: EventTarget;
let slot: { left: number; top: number; width: number; height: number };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r)); };

beforeEach(() => {
  restore = installMiniDom();
  previous = { window: globals.window, ResizeObserver: globals.ResizeObserver };
  events = new EventTarget(); callbacks = [];
  globals.window = events;
  globals.ResizeObserver = class {
    constructor(fn: () => void) { callbacks.push(fn); }
    observe() {} disconnect() {}
  };
  slot = { left: 12, top: 96, width: 600, height: 400 };
  Object.defineProperty(MiniElement.prototype, 'getBoundingClientRect', { configurable: true, value() { return slot; } });
  raf = effects.requestAnimationFrame;
  effects.requestAnimationFrame = (fn) => { setImmediate(fn); };
  root = miniDocument.createElement('div');
});
afterEach(async () => {
  render(null, root as unknown as Element); await settle();
  effects.requestAnimationFrame = raf;
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete globals[name]; else globals[name] = value;
  }
  delete (MiniElement.prototype as any).getBoundingClientRect;
  restore();
});
function mount(controller: Frames, frameVisible = true) {
  render(h(BrowserShell, { controller, frameVisible }), root as unknown as Element);
}
function resize() { events.dispatchEvent(new Event('resize')); callbacks.forEach((fn) => fn()); }

test('native page waits for browser chrome and receives the measured content slot', async () => {
  const c = new Frames(); mount(c); await settle();
  assert.ok(c.hidden);
  assert.ok(c.placements.every((r) => r.width === 0));
  await c.open(); await settle();
  assert.deepEqual(c.placements.at(-1), { x: 12, y: 96, width: 600, height: 400 });
  slot = { ...slot, top: 124, height: 372 }; resize(); await settle();
  assert.equal(c.placements.at(-1)?.y, 124);
  assert.equal(c.placements.at(-1)?.height, 372);
});

test('approval blocks resize and late observer placement, then restores the current measured slot', async () => {
  const c = new Frames(); await c.open(); await c.newTab('https://public.invalid/');
  mount(c); await settle();
  const staleCallbacks = [...callbacks];
  mount(c, false); await settle(); c.placements = [];
  resize(); staleCallbacks.forEach((fn) => fn());
  await c.navigate('https://another-public.invalid/');
  await c.newTab('https://third-public.invalid/');
  await settle();
  assert.equal(c.hidden, true);
  assert.ok(c.placements.every((r) => r.width === 0), 'approval must not restore a positive native slot');
  slot = { ...slot, top: 130, height: 366 };
  mount(c, true); await settle();
  assert.equal(c.hidden, false);
  assert.equal(c.placements.at(-1)?.y, 130);
});

test('lock or route unmount releases the frame and late layout cannot reopen it', async () => {
  const c = new Frames(); await c.open(); await c.newTab('https://public.invalid/');
  mount(c); await settle();
  const staleCallbacks = [...callbacks];
  render(null, root as unknown as Element); await settle();
  c.placements = []; resize(); staleCallbacks.forEach((fn) => fn()); await settle();
  assert.equal(c.hidden, true);
  assert.ok(!c.placements.some((r) => r.width > 0));
});
