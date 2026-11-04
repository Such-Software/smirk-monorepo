import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { postprocessNoModules } from '../../crates/smirk-wasm/postprocess.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const section = (id, bytes) => [id, bytes.length, ...bytes];
function moduleBytes(marker = 1, trap = false) {
  const name = [...Buffer.from('__wbindgen_start')];
  return new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [1, 0x60, 0, 0]), ...section(3, [1, 0]), ...section(7, [1, name.length, ...name, 0, 0]),
    ...section(10, [1, trap ? 3 : 2, 0, ...(trap ? [0] : []), 0x0b]), ...section(0, [1, 120, marker])]);
}
/** Only the pinned generated grammar is modeled; modules are tiny public no-key programs. */
function glueSource() {
  return `let wasm_bindgen = (function(exports) {
    let wasmModule, wasmInstance, wasm;
    function __wbg_finalize_init(instance, module) {
        wasmInstance = instance;
        wasm = instance.exports;
        wasmModule = module;
        wasm.__wbindgen_start();
        return wasm;
    }
    function initSync(input) {
        if (wasm !== undefined) return wasm;
        let module = input && input.module !== undefined ? input.module : input;
        if (!(module instanceof WebAssembly.Module)) module = new WebAssembly.Module(module);
        return __wbg_finalize_init(new WebAssembly.Instance(module, {}), module);
    }
    async function __wbg_init(input) {
        if (wasm !== undefined) return wasm;
        let value = input && input.module_or_path !== undefined ? input.module_or_path : input;
        if (value === undefined) value = new Uint8Array(${JSON.stringify([...moduleBytes(9)])});
        value = await value;
        if (typeof value === 'string' || value instanceof URL) value = await fetch(value);
        if (value instanceof Response) value = await value.arrayBuffer();
        const loaded = await WebAssembly.instantiate(value, {});
        const instance = loaded instanceof WebAssembly.Instance ? loaded : loaded.instance;
        const module = value instanceof WebAssembly.Module ? value : loaded.module;
        return __wbg_finalize_init(instance, module);
    }
    return Object.assign(__wbg_init, { initSync }, exports);
})({ __proto__: null });\n`;
}
async function fixture({ observer = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'smirk-wallet-provenance-unit-'));
  try {
    const wrapper = await readFile(join(root, 'packages/wasm/src/index.ts'), 'utf8');
    const raw = observer ? postprocessNoModules(glueSource()) : glueSource() + '\nexport { wasm_bindgen };\n';
    const result = await build({ stdin: { contents: wrapper + '\nexport { wasm_bindgen as __raw };\n',
      sourcefile: join(root, 'packages/wasm/src/index.ts'), resolveDir: join(root, 'packages/wasm/src'), loader: 'ts' },
      bundle: true, format: 'esm', platform: 'node', target: 'node22', write: false,
      plugins: [{ name: 'synthetic-no-key-glue', setup(builder) {
        builder.onResolve({ filter: /smirk_wasm\.js$/ }, () => ({ path: 'synthetic', namespace: 'unit-glue' }));
        builder.onLoad({ filter: /.*/, namespace: 'unit-glue' }, () => ({ contents: raw, loader: 'js' }));
      } }] });
    const file = join(directory, 'fixture.mjs'); await writeFile(file, result.outputFiles[0].contents, { flag: 'wx', mode: 0o600 });
    const api = await import(pathToFileURL(file).href);
    return { api, close: () => rm(directory, { recursive: true }) };
  } catch (error) { await rm(directory, { recursive: true }); throw error; }
}

test('source-owned observer is readonly, complete/idempotent and refuses changed or partial grammar', async () => {
  const source = glueSource(), transformed = postprocessNoModules(source);
  assert.equal(postprocessNoModules(transformed), transformed);
  for (const altered of [source.replace('let wasmModule, wasmInstance, wasm;', 'let changed;'),
    source + '\n    let wasmModule, wasmInstance, wasm;\n', transformed.replace('writable: false', 'writable: true'),
    transformed.replace('        __smirk_wasm_init_ready = true;\n', '')]) assert.throws(() => postprocessNoModules(altered));
  const f = await fixture();
  try {
    const descriptor = Object.getOwnPropertyDescriptor(f.api.__raw, '__smirkReadInitializedModule');
    assert.equal(descriptor.writable, false); assert.equal(descriptor.configurable, false);
    const observation = descriptor.value(); assert.ok(Object.isFrozen(observation));
    for (const forbidden of ['instance', 'exports', 'memory']) assert.equal(Object.hasOwn(observation, forbidden), false);
    assert.throws(() => Object.defineProperty(f.api.__raw, '__smirkReadInitializedModule', { value: () => ({}) }));
  } finally { await f.close(); }
});

test('tracked initialization hashes its owned exact subview and ignores joined later bytes', async () => {
  const f = await fixture(), a = moduleBytes(1), b = moduleBytes(2);
  try {
    const backing = new Uint8Array(a.length + 12); backing.set(a, 5); const view = backing.subarray(5, 5 + a.length);
    const first = f.api.initializeWithArtifactDigest(view), joined = f.api.initializeWithArtifactDigest(b);
    assert.equal(first, joined); backing.fill(0); await first;
    const report = f.api.walletWasmArtifactDigest();
    assert.equal(report.state, 'ready'); assert.equal(report.digest32, hash(a)); assert.equal(report.byteLength, a.length); assert.ok(Object.isFrozen(report));
    await f.api.initializeWithArtifactDigest(b); assert.deepEqual(f.api.walletWasmArtifactDigest(), report);
    assert.throws(() => f.api.walletWasmArtifactDigest(hash(b)));
  } finally { await f.close(); }
});

test('legacy or direct preinitialization never adopts later identical bytes', async () => {
  for (const direct of [false, true]) {
    const f = await fixture(), bytes = moduleBytes(3);
    try {
      if (direct) f.api.__raw.initSync({ module: bytes }); else await f.api.initialize(bytes);
      await f.api.initializeWithArtifactDigest(bytes);
      const report = f.api.walletWasmArtifactDigest(); assert.equal(report.state, 'unknown'); assert.equal(report.cause, 'untracked-initialization');
      assert.equal(Object.hasOwn(report, 'digest32'), false);
    } finally { await f.close(); }
  }
});

test('concurrent legacy ownership stays untracked and optional legacy calls remain usable', async () => {
  const f = await fixture(), a = moduleBytes(4), b = moduleBytes(5);
  try {
    const first = f.api.initialize(a), joined = f.api.initializeWithArtifactDigest(b); assert.equal(first, joined); await first;
    assert.equal(f.api.walletWasmArtifactDigest().state, 'unknown'); await f.api.initialize();
  } finally { await f.close(); }
});

test('raw concurrency invalidates a completed receipt, including same-module ABA generation', async () => {
  const f = await fixture(), lateB = deferred(), lateA = deferred(), bytes = moduleBytes(6);
  let rawB, rawA;
  try {
    rawB = f.api.__raw({ module_or_path: lateB.promise }); rawA = f.api.__raw({ module_or_path: lateA.promise });
    await f.api.initializeWithArtifactDigest(bytes);
    const original = f.api.__raw.__smirkReadInitializedModule(); assert.equal(f.api.walletWasmArtifactDigest().state, 'ready');
    lateB.resolve(moduleBytes(7)); await rawB; assert.equal(f.api.walletWasmArtifactDigest().cause, 'module-changed');
    lateA.resolve(original.module); await rawA;
    const current = f.api.__raw.__smirkReadInitializedModule(); assert.equal(current.module, original.module); assert.ok(current.generation > original.generation);
    assert.equal(f.api.walletWasmArtifactDigest().cause, 'module-changed');
    // This deliberately unsupported raw race created competing tiny instances, not wallet instances.
  } finally { lateB.resolve(moduleBytes(7)); lateA.resolve(moduleBytes(6)); await Promise.allSettled([rawB, rawA].filter(Boolean)); await f.close(); }
});

test('a raw winner before tracked admission never credits the tracked caller bytes', async () => {
  const f = await fixture(), gate = deferred(), a = moduleBytes(8), b = moduleBytes(9);
  try {
    const raw = f.api.__raw({ module_or_path: gate.promise }); gate.resolve(a); await raw;
    await f.api.initializeWithArtifactDigest(b); const report = f.api.walletWasmArtifactDigest();
    assert.equal(report.state, 'unknown'); assert.equal(Object.hasOwn(report, 'digest32'), false);
  } finally { await f.close(); }
});

test('a raw initializer winning during tracked work cannot credit privately compiled but ignored bytes', async () => {
  const f = await fixture(), a = moduleBytes(13), b = moduleBytes(14);
  try {
    const pending = f.api.initializeWithArtifactDigest(a);
    f.api.__raw.initSync({ module: b });
    await pending;
    const report = f.api.walletWasmArtifactDigest(); assert.equal(report.state, 'unknown'); assert.equal(Object.hasOwn(report, 'digest32'), false);
  } finally { await f.close(); }
});

test('start failure after module assignment and missing observer cannot produce a digest', async () => {
  const f = await fixture(), old = await fixture({ observer: false });
  try {
    await assert.rejects(f.api.initializeWithArtifactDigest(moduleBytes(10, true)));
    const actual = f.api.__raw.__smirkReadInitializedModule(); assert.ok(actual.module instanceof WebAssembly.Module);
    assert.ok(actual.generation > 0n); assert.equal(actual.ready, false); assert.equal(f.api.walletWasmArtifactDigest().state, 'unknown');
    await old.api.initializeWithArtifactDigest(moduleBytes(11)); assert.equal(old.api.walletWasmArtifactDigest().cause, 'observer-unavailable');
  } finally { await f.close(); await old.close(); }
});

test('getter performs no compile, instantiate, fetch or initialization, and bounded failure permits legacy retry', async () => {
  const f = await fixture(), original = { compile: WebAssembly.compile, instantiate: WebAssembly.instantiate, fetch: globalThis.fetch };
  let forbidden = false;
  try {
    await assert.rejects(f.api.initializeWithArtifactDigest(new Uint8Array(8)));
    await assert.rejects(f.api.initializeWithArtifactDigest(new Uint8Array(f.api.MAX_WALLET_WASM_ARTIFACT_BYTES + 1)));
    await f.api.initializeWithArtifactDigest(moduleBytes(12));
    for (const name of ['compile', 'instantiate']) WebAssembly[name] = () => { forbidden = true; throw new Error('readonly violation'); };
    globalThis.fetch = () => { forbidden = true; throw new Error('readonly violation'); };
    assert.equal(f.api.walletWasmArtifactDigest().state, 'ready'); assert.equal(f.api.walletWasmArtifactDigest().state, 'ready'); assert.equal(forbidden, false);
  } finally { Object.assign(WebAssembly, { compile: original.compile, instantiate: original.instantiate }); globalThis.fetch = original.fetch; await f.close(); }
});


test('readonly initializer join returns the original owner flight and completed legacy stays untracked', async () => {
  for (const observer of [false, true]) {
    const f = await fixture({ observer }), gate = deferred();
    try {
      assert.equal(f.api.joinExistingWalletWasmInitialization(), undefined);
      assert.throws(() => f.api.joinExistingWalletWasmInitialization(moduleBytes(20)));
      const first = f.api.initialize(gate.promise); assert.equal(f.api.joinExistingWalletWasmInitialization(), first);
      gate.resolve(moduleBytes(20)); await first;
      const before = f.api.walletWasmArtifactDigest(); assert.equal(before.state, 'unknown');
      await f.api.joinExistingWalletWasmInitialization(); assert.deepEqual(f.api.walletWasmArtifactDigest(), before);
      assert.equal(before.cause, observer ? 'untracked-initialization' : 'observer-unavailable');
    } finally { gate.resolve(moduleBytes(20)); await f.close(); }
  }
});

test('failed existing flight is the same rejection, and an unsuccessful module is never ready', async () => {
  const f = await fixture(); let reject; const pending = new Promise((_resolve, no) => { reject = no; });
  const cause = new Error('Synthetic initialization refusal');
  try {
    const first = f.api.initialize(pending); assert.equal(f.api.joinExistingWalletWasmInitialization(), first);
    const outcome = assert.rejects(first, error => error === cause); reject(cause); await outcome;
    assert.equal(f.api.joinExistingWalletWasmInitialization(), undefined);
    await assert.rejects(f.api.initializeWithArtifactDigest(moduleBytes(21, true)));
    assert.equal(f.api.joinExistingWalletWasmInitialization(), undefined);
  } finally { reject(cause); await f.close(); }
});

test('validated raw readiness can be reused readonly without initializing or upgrading provenance', async () => {
  const f = await fixture(), cold = await fixture({ observer: false });
  const original = { compile: WebAssembly.compile, instantiate: WebAssembly.instantiate, fetch: globalThis.fetch };
  try {
    f.api.__raw.initSync({ module: moduleBytes(22) }); cold.api.__raw.initSync({ module: moduleBytes(23) });
    const before = f.api.walletWasmArtifactDigest();
    for (const name of ['compile', 'instantiate']) WebAssembly[name] = () => { throw new Error('Readonly join produced a module'); };
    globalThis.fetch = () => { throw new Error('Readonly join fetched an asset'); };
    await f.api.joinExistingWalletWasmInitialization();
    assert.deepEqual(f.api.walletWasmArtifactDigest(), before); assert.equal(before.cause, 'untracked-initialization');
    assert.equal(cold.api.joinExistingWalletWasmInitialization(), undefined);
  } finally { Object.assign(WebAssembly, { compile: original.compile, instantiate: original.instantiate }); globalThis.fetch = original.fetch; await f.close(); await cold.close(); }
});
