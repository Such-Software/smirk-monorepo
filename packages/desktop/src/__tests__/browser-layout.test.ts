import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createContext, runInContext } from 'node:vm';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const source = resolve(dirname(fileURLToPath(import.meta.url)), '../dapp/tauri-browser-controller.ts');
const bundle = await build({
  entryPoints: [source], bundle: true, platform: 'browser', format: 'iife',
  globalName: 'browserProbe', write: false,
  plugins: [{ name: 'inert-ipc', setup(b) {
    b.onResolve({ filter: /^@tauri-apps\/api\/(core|event)$/ }, (args) => ({ path: args.path, namespace: 'ipc' }));
    b.onLoad({ filter: /.*/, namespace: 'ipc' }, () => ({ contents: 'export const invoke=(...args)=>globalThis.invoke(...args); export const listen=async()=>()=>{};' }));
    b.onResolve({ filter: /^@smirk\/dapp-browser$/ }, () => ({ path: resolve(dirname(source), '../../../dapp-browser/src/index.ts') }));
  } }],
});

async function harness(invoke: (name: string, args?: any) => Promise<unknown>) {
  const timers = new Map<number, () => void>();
  let serial = 0;
  const context = createContext({ invoke, console, setTimeout, clearTimeout });
  context.window = { setTimeout: (fn: () => void) => { const id = ++serial; timers.set(id, fn); return id; }, clearTimeout: (id: number) => timers.delete(id) };
  runInContext(bundle.outputFiles[0]!.text, context);
  const controller = new context.browserProbe.TauriBrowserController();
  await controller.open();
  return { controller, flush: async () => { const batch = [...timers.values()]; timers.clear(); batch.forEach((fn) => fn()); for (let i = 0; i < 5; i++) await Promise.resolve(); }, pending: () => timers.size };
}
const slot = { x: 20, y: 95, width: 600, height: 400 };

test('hiding an approval or route cancels a queued positive rect', async () => {
  const calls: string[] = [];
  const h = await harness(async (name) => { calls.push(name); });
  await h.controller.setFrameRect(slot);
  await h.controller.hideFrame();
  await h.flush();
  assert.equal(h.pending(), 0);
  assert.ok(calls.includes('smirk_browser_hide_frame'));
  assert.ok(!calls.includes('smirk_browser_set_frame_rect'));
});

test('an already in-flight rect finishes before hide, then a fresh measurement can restore', async () => {
  const calls: string[] = [];
  let release!: () => void;
  let first = true;
  const h = await harness(async (name) => {
    calls.push(name);
    if (name === 'smirk_browser_set_frame_rect' && first) {
      first = false;
      await new Promise<void>((r) => { release = r; });
    }
  });
  await h.controller.setFrameRect(slot);
  await h.flush();
  const hidden = h.controller.hideFrame();
  await Promise.resolve();
  assert.ok(!calls.includes('smirk_browser_hide_frame'));
  release(); await hidden;
  await h.controller.setFrameRect({ ...slot, y: 125 });
  await h.flush();
  assert.deepEqual(calls.slice(1), ['smirk_browser_set_frame_rect', 'smirk_browser_hide_frame', 'smirk_browser_set_frame_rect']);
});

test('close cancels measurements, orders behind an in-flight placement and rejects later layout calls', async () => {
  const calls: string[] = [];
  const h = await harness(async (name) => { calls.push(name); });
  await h.controller.setFrameRect(slot);
  await h.controller.close(); await h.flush();
  assert.ok(!calls.includes('smirk_browser_set_frame_rect'));
  assert.equal(calls.at(-1), 'smirk_browser_close');
  await assert.rejects(h.controller.setFrameRect(slot));
});

test('native frame queue recovers from rejected placement and still hides', async () => {
  const calls: string[] = [];
  const h = await harness(async (name) => { calls.push(name); if (name === 'smirk_browser_set_frame_rect') throw new Error('inert refusal'); });
  await h.controller.setFrameRect(slot); await h.flush();
  await h.controller.hideFrame();
  assert.equal(calls.at(-1), 'smirk_browser_hide_frame');
});

test('native placement module executes its real physical-bounds and visibility regression tests without a GUI', async () => {
  const out = await mkdtemp(join(tmpdir(), 'smirk-browser-layout-'));
  try {
    const module = resolve(dirname(source), '../../src-tauri/src/browser_layout.rs');
    const binary = join(out, 'bounds-tests');
    execFileSync('rustc', ['--edition=2021', '--test', module, '-o', binary], { stdio: 'pipe' });
    const result = execFileSync(binary, [], { encoding: 'utf8' });
    assert.match(result, /test result: ok/);
  } finally { await rm(out, { recursive: true, force: true }); }
});

test('close and reopen wait behind an in-flight frame in native order', async () => {
  const calls: string[] = [];
  let nativeOpen = false;
  let release!: () => void;
  const h = await harness(async (name) => {
    calls.push(name);
    if (name === 'smirk_browser_open') nativeOpen = true;
    if (name === 'smirk_browser_close') nativeOpen = false;
    if (name === 'smirk_browser_set_frame_rect') await new Promise<void>((r) => { release = r; });
  });
  await h.controller.setFrameRect(slot); await h.flush();
  const closing = h.controller.close();
  const reopening = h.controller.open();
  await assert.rejects(h.controller.newTab('https://public.invalid/'));
  assert.deepEqual(calls, ['smirk_browser_open', 'smirk_browser_set_frame_rect']);
  release(); await closing; await reopening;
  assert.equal(nativeOpen, true);
  assert.deepEqual(calls, ['smirk_browser_open', 'smirk_browser_set_frame_rect', 'smirk_browser_close', 'smirk_browser_open']);
  await h.controller.newTab('https://public.invalid/');
  assert.equal(calls.at(-1), 'smirk_browser_new_tab');
});

test('a denied close blocks the queued reopen and authoring until an explicit close succeeds', async () => {
  const calls: string[] = [];
  let refuseClose = true;
  const h = await harness(async (name) => {
    calls.push(name);
    if (name === 'smirk_browser_close' && refuseClose) throw new Error('inert close refusal');
  });
  const closing = assert.rejects(h.controller.close(), /inert close refusal/);
  const reopening = assert.rejects(h.controller.open(), /close\(\) must succeed/);
  await closing; await reopening;
  await assert.rejects(h.controller.newTab());
  assert.deepEqual(calls, ['smirk_browser_open', 'smirk_browser_close']);
  refuseClose = false;
  await h.controller.close(); await h.controller.open();
  await h.controller.newTab();
  assert.equal(calls.at(-1), 'smirk_browser_new_tab');
});

test('a denied open leaves all page and layout operations closed', async () => {
  let opens = 0;
  const calls: string[] = [];
  const h = await harness(async (name) => {
    calls.push(name);
    if (name === 'smirk_browser_open' && ++opens > 1) throw new Error('inert open refusal');
  });
  await h.controller.close();
  await assert.rejects(h.controller.open(), /inert open refusal/);
  await assert.rejects(h.controller.newTab());
  await assert.rejects(h.controller.navigate('https://public.invalid/'));
  await assert.rejects(h.controller.setFrameRect(slot));
  await assert.rejects(h.controller.hideFrame());
  assert.deepEqual(calls, ['smirk_browser_open', 'smirk_browser_close', 'smirk_browser_open']);
});
