import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(fileURLToPath(new URL('../../../../..', import.meta.url)));
const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; };
const refused = (error: unknown) => { assert.ok(error instanceof Error); assert.ok(!error.message.includes('PRIVATE_CANARY')); return true; };

/** Fixed asset-reader model only. The initializer is structural and never loads wallet code. */
async function fixture(fetcher: typeof fetch, existing?: () => Promise<void> | undefined) {
  const directory = await mkdtemp(join(tmpdir(), 'smirk-wallet-asset-unit-'));
  const previous = { fetch: globalThis.fetch, chrome: Object.getOwnPropertyDescriptor(globalThis, 'chrome'),
    state: Object.getOwnPropertyDescriptor(globalThis, '__smirkWalletAssetUnit') };
  const state = { paths: [] as string[], fetched: [] as { url: unknown; options: RequestInit | undefined }[], initialized: [] as Uint8Array[], maximum: 0, joinExisting: existing };
  try {
    Object.defineProperty(globalThis, '__smirkWalletAssetUnit', { configurable: true, value: state });
    Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: { getURL(path: string) {
      state.paths.push(path); return 'https://wallet-assets.example.invalid/' + path;
    } } } });
    globalThis.fetch = ((url: unknown, options?: RequestInit) => { state.fetched.push({ url, options }); return fetcher(url as RequestInfo, options); }) as typeof fetch;
    const source = await readFile(join(root, 'packages/extension/src/popup/wasm-init.ts'), 'utf8');
    const packageFile = join(root, 'packages/wasm/src/index.ts');
    const adapter = `import { MAX_WALLET_WASM_ARTIFACT_BYTES } from ${JSON.stringify(packageFile)};
      export { MAX_WALLET_WASM_ARTIFACT_BYTES };
      export function joinExistingWalletWasmInitialization() { return globalThis.__smirkWalletAssetUnit.joinExisting?.(); }
      globalThis.__smirkWalletAssetUnit.maximum = MAX_WALLET_WASM_ARTIFACT_BYTES;
      export async function initializeWithArtifactDigest(bytes) { globalThis.__smirkWalletAssetUnit.initialized.push(new Uint8Array(bytes)); }`;
    const result = await build({ stdin: { contents: source, loader: 'ts', resolveDir: join(root, 'packages/extension/src/popup'), sourcefile: 'wasm-init.ts' },
      bundle: true, format: 'esm', platform: 'node', target: 'node22', write: false,
      plugins: [{ name: 'structural-asset-only', setup(builder) {
        builder.onResolve({ filter: /^@smirk\/wasm$/ }, () => ({ path: 'adapter', namespace: 'asset-unit' }));
        builder.onLoad({ filter: /.*/, namespace: 'asset-unit' }, () => ({ contents: adapter, loader: 'js', resolveDir: root }));
        builder.onResolve({ filter: /smirk_wasm\.js$/ }, () => ({ path: 'forbidden', namespace: 'no-wallet-runtime' }));
        builder.onLoad({ filter: /.*/, namespace: 'no-wallet-runtime' }, () => ({ contents: 'export async function wasm_bindgen() { throw new Error("wallet runtime forbidden in asset unit"); }', loader: 'js' }));
      } }] });
    const file = join(directory, 'fixture.mjs'); await writeFile(file, result.outputFiles[0]!.contents, { flag: 'wx', mode: 0o600 });
    const api = await import(pathToFileURL(file).href) as { ensureWasmInit(): Promise<void> };
    return { api, state, async close() {
      globalThis.fetch = previous.fetch;
      if (previous.chrome) Object.defineProperty(globalThis, 'chrome', previous.chrome); else Reflect.deleteProperty(globalThis, 'chrome');
      if (previous.state) Object.defineProperty(globalThis, '__smirkWalletAssetUnit', previous.state); else Reflect.deleteProperty(globalThis, '__smirkWalletAssetUnit');
      await rm(directory, { recursive: true });
    } };
  } catch (error) {
    globalThis.fetch = previous.fetch;
    if (previous.chrome) Object.defineProperty(globalThis, 'chrome', previous.chrome); else Reflect.deleteProperty(globalThis, 'chrome');
    if (previous.state) Object.defineProperty(globalThis, '__smirkWalletAssetUnit', previous.state); else Reflect.deleteProperty(globalThis, '__smirkWalletAssetUnit');
    await rm(directory, { recursive: true }); throw error;
  }
}

test('wallet asset initialization stays lazy, fixed-route and single-flight even under fetch reentry', async () => {
  let f!: Awaited<ReturnType<typeof fixture>>, reentry: Promise<void> | undefined;
  f = await fixture((async () => { reentry = f.api.ensureWasmInit(); return new Response(bytes, { headers: { 'content-length': String(bytes.length) } }); }) as typeof fetch);
  try {
    assert.equal(f.state.fetched.length, 0); assert.equal(f.state.initialized.length, 0);
    const first = f.api.ensureWasmInit(), second = f.api.ensureWasmInit(); assert.equal(first, second); await first; assert.equal(reentry, first);
    assert.deepEqual(f.state.paths, ['wasm/smirk_wasm_bg.wasm']);
    assert.equal(f.state.fetched[0]!.url, 'https://wallet-assets.example.invalid/wasm/smirk_wasm_bg.wasm');
    assert.equal(f.state.fetched[0]!.options!.redirect, 'error'); assert.equal(f.state.fetched[0]!.options!.cache, 'no-store');
    assert.equal(f.state.fetched[0]!.options!.credentials, 'omit'); assert.ok(f.state.fetched[0]!.options!.signal instanceof AbortSignal);
    assert.deepEqual(f.state.initialized, [bytes]); assert.equal(f.api.ensureWasmInit(), first);
  } finally { await f.close(); }
});

test('failed asset response waits for its actual body cancel before rejecting and remains cached', async () => {
  const gate = deferred(); let cancelCalled = false;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); }, cancel() { cancelCalled = true; return gate.promise; } });
  const f = await fixture((async () => new Response(stream, { status: 404 })) as typeof fetch);
  try {
    let settled = false; const first = f.api.ensureWasmInit(); const outcome = assert.rejects(first, refused).then(() => { settled = true; });
    while (!cancelCalled) await turn(); assert.equal(settled, false); assert.equal(f.state.initialized.length, 0);
    gate.resolve(); await outcome; assert.equal(f.api.ensureWasmInit(), first); assert.equal(f.state.fetched.length, 1);
  } finally { gate.resolve(); await f.close(); }
});

test('redirect, size, empty/nonprogress and truncated bodies never reach the initializer', async () => {
  for (const mode of ['redirect', 'declared', 'body', 'empty', 'truncated', 'chunks']) {
    let f!: Awaited<ReturnType<typeof fixture>>, pulled = 0;
    f = await fixture((async () => {
      if (mode === 'redirect') { const response = new Response(bytes); Object.defineProperty(response, 'redirected', { value: true }); return response; }
      if (mode === 'declared') return new Response(bytes, { headers: { 'content-length': String(f.state.maximum + 1) } });
      if (mode === 'body') return new Response(new Uint8Array(f.state.maximum + 1));
      if (mode === 'empty') return new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(0)); } }));
      if (mode === 'chunks') return new Response(new ReadableStream({ pull(controller) { pulled++; controller.enqueue(new Uint8Array([1])); } }));
      return new Response(bytes, { headers: { 'content-length': String(bytes.length + 1) } });
    }) as typeof fetch);
    try { await assert.rejects(f.api.ensureWasmInit(), refused); assert.equal(f.state.initialized.length, 0); assert.ok(pulled < 10000); }
    finally { await f.close(); }
  }
});

test('body cancellation failure is retirement, without leaking the caught source message', async () => {
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); }, cancel() { throw new Error('PRIVATE_CANARY'); } });
  const f = await fixture((async () => new Response(stream, { status: 404 })) as typeof fetch);
  try { await assert.rejects(f.api.ensureWasmInit(), error => { assert.ok(refused(error)); assert.match((error as Error).message, /retirement/); return true; }); assert.equal(f.state.initialized.length, 0); }
  finally { await f.close(); }
});

test('asset deadline abort owns the fetch until its actual rejection', async context => {
  let abortSeen = false;
  const f = await fixture(((_url: RequestInfo | URL, options?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    options!.signal!.addEventListener('abort', () => { abortSeen = true; reject(new DOMException('PRIVATE_CANARY', 'AbortError')); }, { once: true });
  })) as typeof fetch);
  try {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = f.api.ensureWasmInit(); await turn(); context.mock.timers.tick(10001);
    await assert.rejects(pending, error => { assert.ok(refused(error)); assert.match((error as Error).message, /timeout/); return true; });
    assert.equal(abortSeen, true); assert.equal(f.state.initialized.length, 0);
  } finally { context.mock.timers.reset(); await f.close(); }
});


test('existing initializer is joined before any asset URL or fetch and its failure has no fallback', async () => {
  for (const rejected of [false, true]) {
    const gate = deferred(); const cause = new Error('Synthetic existing initializer failure');
    const joined = gate.promise.then(() => { if (rejected) throw cause; }); let observations = 0;
    const f = await fixture((async () => { throw new Error('Unexpected asset fetch'); }) as typeof fetch,
      () => { observations++; return joined; });
    try {
      let settled = false; const first = f.api.ensureWasmInit(); assert.equal(f.api.ensureWasmInit(), first);
      const outcome = first.then(() => { settled = true; }, error => { settled = true; assert.equal(error, cause); assert.equal(rejected, true); });
      await turn(); assert.equal(settled, false); assert.equal(observations, 1);
      assert.equal(f.state.paths.length, 0); assert.equal(f.state.fetched.length, 0); assert.equal(f.state.initialized.length, 0);
      gate.resolve(); await outcome; assert.equal(settled, true); assert.equal(f.api.ensureWasmInit(), first);
      assert.equal(f.state.paths.length, 0); assert.equal(f.state.fetched.length, 0); assert.equal(f.state.initialized.length, 0);
    } finally { gate.resolve(); await f.close(); }
  }
});

test('already completed initialization reuses existing custody without local-asset I/O', async () => {
  const f = await fixture((async () => { throw new Error('Unexpected asset fetch'); }) as typeof fetch, () => Promise.resolve());
  try {
    await f.api.ensureWasmInit();
    assert.equal(f.state.paths.length, 0); assert.equal(f.state.fetched.length, 0); assert.equal(f.state.initialized.length, 0);
  } finally { await f.close(); }
});
