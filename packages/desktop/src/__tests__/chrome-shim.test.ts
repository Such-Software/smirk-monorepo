/**
 * Tripwire for the unshimmed-host-API class of bug.
 *
 * Desktop imports the *entire* extension popup tree but polyfills only a
 * narrow slice of `chrome.*`. When popup code starts calling a member the
 * shim does not provide, nothing fails at build time: `chrome.runtime`
 * exists, so `chrome.runtime.whatever(...)` type-checks and only blows up at
 * runtime, on desktop only, as a synchronous TypeError that aborts its whole
 * caller before any `.catch()` can attach. That is how Lock and
 * Forget-wallet silently stopped working on desktop.
 *
 * So instead of testing behaviour, this test reads the popup sources, pulls
 * out every `chrome.<a>.<b>` it calls, and asserts the shim answers each one.
 * A new unshimmed call fails here rather than on a user's machine.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installChromeShim, readChromeStoreValues } from '../chrome-shim';
import { ChromeLocalStorage } from '../../../core/src/state/platform';

const here = dirname(fileURLToPath(import.meta.url));
// Every directory the desktop bundle actually reaches, not just the two most
// obvious ones. The popup imports the dapp-popup signers, the dapp approval
// background code and core, and those were unscanned: an unshimmed chrome.*
// call in any of them is a runtime TypeError that only fires when a user opens
// the screen that uses it, which is the failure this tripwire exists to catch.
const popupRoot = join(here, '../../../extension/src/popup');
const uiRoot = join(here, '../../../ui/src');
const dappPopupRoot = join(here, '../../../extension/src/dapp-popup');
// Only the two background/dapp modules the popup actually imports. approval.ts
// and dispatch.ts are service-worker entry points: the desktop bundle never
// loads them, and their chrome.windows.remove / onRemoved / runtime.onMessage
// calls are unreachable here. Scanning the whole directory reports those as
// gaps, and a tripwire that fires on code the product cannot run teaches people
// to ignore it, which costs more than the check is worth.
const dappBgFiles = [
  join(here, '../../../extension/src/background/dapp/provider.ts'),
  join(here, '../../../extension/src/background/dapp/inject-policy.ts'),
];
const coreRoot = join(here, '../../../core/src');

function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) {
        walk(p);
      } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
        out.push(p);
      }
    }
  };
  walk(root);
  return out;
}

/**
 * Collect `chrome.a.b` where it is *called*: `chrome.runtime.sendMessage(`
 * or `chrome.runtime\n  .sendMessage(`. Bare property reads (`chrome.runtime.id`)
 * and mentions inside comments are handled by the caller filter below.
 */
function calledChromeMembers(files: string[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  // `[\s\S]*?` spans the line breaks that prettier inserts mid-chain.
  const re = /\bchrome\s*\.\s*([A-Za-z]+)\s*\.\s*([A-Za-z]+)\s*(?:\(|\.\s*addListener)/g;
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    // Strip comments so documentation of a limitation is not read as a call.
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    let m: RegExpExecArray | null;
    while ((m = re.exec(code)) !== null) {
      const key = `${m[1]}.${m[2]}`;
      const list = found.get(key) ?? [];
      if (!list.includes(file)) list.push(file);
      found.set(key, list);
    }
  }
  return found;
}

test('the desktop shim answers every chrome.* member the shared UI calls', () => {
  installChromeShim();
  const shim = (globalThis as { chrome?: Record<string, unknown> }).chrome;
  assert.ok(shim, 'shim did not install');

  const used = calledChromeMembers([...sourceFiles(popupRoot),
    ...sourceFiles(uiRoot),
    ...sourceFiles(dappPopupRoot),
    ...dappBgFiles,
    ...sourceFiles(coreRoot),
  ]);
  assert.ok(used.size > 0, 'regex found no chrome.* calls at all; it has rotted');

  const missing: string[] = [];
  for (const [member, files] of used) {
    const [ns = '', fn = ''] = member.split('.');
    const nsObj = shim[ns] as Record<string, unknown> | undefined;
    const target = nsObj?.[fn];
    // `storage.onChanged` is an object with addListener, not a function.
    const answered = typeof target === 'function' || typeof target === 'object';
    if (!answered) {
      const first = files[0] ?? '<unknown>';
      missing.push(
        `chrome.${member} is called in ${files.length} file(s), e.g. ` +
          `${first.slice(first.indexOf('packages/'))}, but the shim does not provide it`,
      );
    }
  }

  assert.deepEqual(
    missing,
    [],
    `Unshimmed chrome.* members reachable on desktop:\n  ${missing.join('\n  ')}\n\n` +
      'Add them to packages/desktop/src/chrome-shim.ts (a no-op or a loud throw, ' +
      'whichever is honest for that API) rather than deleting this assertion.',
  );
});

test('runtime.sendMessage is a function that resolves rather than throwing', async () => {
  installChromeShim();
  const chromeGlobal = (globalThis as { chrome?: Record<string, unknown> }).chrome!;
  const runtime = chromeGlobal['runtime'] as { sendMessage: (m: unknown) => Promise<unknown> };

  // The regression this guards: `.catch()` must be reachable. If sendMessage
  // is undefined the call throws *before* the catch attaches, and the caller
  // (lockHandler, onForgetComplete, onBackendSwitched) dies with it.
  assert.equal(typeof runtime.sendMessage, 'function');
  await assert.doesNotReject(async () => {
    await runtime.sendMessage({ type: 'DM_WATCH_CLEAR' }).catch(() => undefined);
  });
});

test('runtime.connect throws loudly instead of returning a port that never answers', () => {
  installChromeShim();
  const chromeGlobal = (globalThis as { chrome?: Record<string, unknown> }).chrome!;
  const runtime = chromeGlobal['runtime'] as { connect: (i: unknown) => unknown };
  // A stub port would hang every jobs request forever; failing fast is the
  // lesser evil until the coordinator has a desktop-side implementation.
  assert.throws(() => runtime.connect({ name: 'jobs' }), /unavailable on desktop/);
});

test('runtime.getManifest reports its desktop boundary without inventing MV3 identity', () => {
  installChromeShim();
  const chromeGlobal = (globalThis as { chrome?: Record<string, unknown> }).chrome!;
  const runtime = chromeGlobal['runtime'] as { id: string; getManifest: () => unknown };
  assert.doesNotMatch(runtime.id, /^[a-p]{32}$/);
  assert.throws(() => runtime.getManifest(), /unavailable on desktop/);
});

test('desktop cannot verify the originating browser tab for a linked login', async () => {
  installChromeShim();
  const chromeGlobal = (globalThis as { chrome?: Record<string, unknown> }).chrome!;
  const tabs = chromeGlobal['tabs'] as { get: (id: number) => Promise<unknown> };
  await assert.rejects(tabs.get(42), /browser tab lookup is unavailable on desktop/i);
});

test('opening an extension wallet tab rejects with a desktop-specific cause', async () => {
  installChromeShim();
  const chromeGlobal = (globalThis as { chrome?: Record<string, unknown> }).chrome!;
  const tabs = chromeGlobal['tabs'] as { create: (options: unknown) => Promise<unknown> };
  await assert.rejects(
    tabs.create({ url: '/popup.html' }),
    /browser tab.+unavailable on desktop/i,
  );
});

test('installing over a host-provided chrome global keeps the host keys', () => {
  // WebView2 (Windows) defines `chrome.webview` for its own IPC. Clobbering it
  // takes Tauri's channel with it; merging is what keeps Windows booting.
  delete (globalThis as { chrome?: unknown }).chrome;
  const hostBridge = { postMessage() {} };
  (globalThis as { chrome?: unknown }).chrome = { webview: hostBridge };

  installChromeShim();

  const chromeGlobal = (globalThis as { chrome?: Record<string, unknown> }).chrome!;
  assert.equal(chromeGlobal['webview'], hostBridge, 'host bridge was clobbered');
  assert.ok(
    (chromeGlobal['storage'] as { local?: unknown })?.local,
    'shim did not install over a host-provided chrome global',
  );
});


function presenceStore() {
  const values = new Map<string, unknown>([['null', null], ['undefined', undefined], ['value', false], ['corrupt', { malformed: true }], ['__proto__', { stored: true }]]);
  return {
    async has(key: string) { return values.has(key); },
    async get<T>(key: string): Promise<T | undefined> { return values.get(key) as T | undefined; },
    async entries<T>(): Promise<Array<[string, T]>> { return [...values.entries()] as Array<[string, T]>; },
  };
}

test('native keyed Chrome reads preserve null, undefined and malformed present values', async () => {
  const store = presenceStore();
  assert.deepEqual(await readChromeStoreValues(store, 'missing'), {});
  for (const key of ['null', 'undefined', 'value', 'corrupt', '__proto__']) {
    const result = await readChromeStoreValues(store, key);
    assert.equal(Object.prototype.hasOwnProperty.call(result, key), true);
    assert.deepEqual(result[key], await store.get(key));
    assert.equal(Object.getPrototypeOf(result), Object.prototype);
  }
  const many = await readChromeStoreValues(store, ['missing', 'null', 'undefined']);
  assert.equal(Object.prototype.hasOwnProperty.call(many, 'missing'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(many, 'null'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(many, 'undefined'), true);
});

test('native Chrome object defaults apply only to absent keys', async () => {
  const store = presenceStore();
  const defaults = Object.fromEntries(['missing', 'null', 'undefined', 'value', 'corrupt', '__proto__'].map(key => [key, 'fallback']));
  const result = await readChromeStoreValues(store, defaults);
  assert.equal(result['missing'], 'fallback');
  for (const key of ['null', 'undefined', 'value', 'corrupt', '__proto__']) {
    assert.equal(Object.prototype.hasOwnProperty.call(result, key), true);
    assert.deepEqual(result[key], await store.get(key));
  }
  assert.equal(Object.getPrototypeOf(result), Object.prototype);
  for (const keys of [null, undefined]) {
    const all = await readChromeStoreValues(store, keys);
    assert.equal(Object.prototype.hasOwnProperty.call(all, '__proto__'), true);
    assert.equal(Object.prototype.hasOwnProperty.call(all, 'undefined'), true);
    assert.equal(all['null'], null);
  }
});

test('native Chrome presence and value read errors remain failures', async () => {
  const failure = new Error('Synthetic native store failure');
  const store = presenceStore();
  await assert.rejects(readChromeStoreValues({ ...store, has: async () => { throw failure; } }, 'null'), error => error === failure);
  await assert.rejects(readChromeStoreValues({ ...store, get: async () => { throw failure; } }, 'null'), error => error === failure);
  await assert.rejects(readChromeStoreValues({ ...store, entries: async () => { throw failure; } }), error => error === failure);
  for (const invalid of [undefined, null, 0, 'false']) {
    await assert.rejects(readChromeStoreValues({ ...store, has: async () => invalid as unknown as boolean }, 'missing'));
  }
});


test('desktop keyed reads preserve presence through the shared Chrome adapter', async () => {
  const store = presenceStore();
  const local = {
    get: (keys: string | string[]) => readChromeStoreValues(store, keys),
    async set() {},
    async remove() {},
  };
  const storage = new ChromeLocalStorage({ storage: { local, onChanged: { addListener() {}, removeListener() {} } } });
  assert.deepEqual(await storage.readPresence('missing'), { present: false });
  for (const key of ['null', 'undefined', 'value', 'corrupt', '__proto__']) {
    assert.deepEqual(await storage.readPresence(key), { present: true, value: await store.get(key) });
  }
  assert.equal(await storage.get('null'), null);
  assert.equal(await storage.get('undefined'), null);
});

import { ChromeLocalStorage as CapturedLocalStorage } from '@smirk/core/internal/captured-storage';
import { assertNativeFirstLeaderStorage } from '../chrome-shim';
test('desktop enrollment admits only the actual captured shim area and stable event bus',()=>{
  installChromeShim();
  const host=(globalThis as {chrome?:unknown}).chrome as ConstructorParameters<typeof CapturedLocalStorage>[0];
  const storage=new CapturedLocalStorage(host);
  assert.doesNotThrow(()=>assertNativeFirstLeaderStorage(storage));
  installChromeShim();assert.doesNotThrow(()=>assertNativeFirstLeaderStorage(storage));
  assert.throws(()=>assertNativeFirstLeaderStorage(Object.assign(Object.create(CapturedLocalStorage.prototype),storage)));
  assert.throws(()=>assertNativeFirstLeaderStorage(new CapturedLocalStorage({storage:{...host!.storage,local:{...host!.storage!.local!}}})));
  assert.throws(()=>assertNativeFirstLeaderStorage(new CapturedLocalStorage({storage:{...host!.storage,onChanged:{...host!.storage!.onChanged!}}})));
});
