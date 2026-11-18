import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { build } from 'esbuild';
import { protocolStorageBundles, runtimeBundles, protocolVaultBuildOptions, nativeWalletBundle, wasmCodecBundle } from './basicswap-browser-builders.mjs';
import { nativeSettlementPrivateBindings } from './basicswap-native-settlement-wallet.mjs';
import { nativeMakerPrivateBindings } from './basicswap-native-maker-session.mjs';
import { admit, allowedRequest, bounded, withProfile } from './basicswap-protocol-storage.mjs';

test('runner requires both engines and refuses headed, partial and debug overrides', () => {
  for (const engine of ['chromium', 'firefox']) assert.ok(admit([], {}).includes(engine));
  for (const args of [['--headed'], ['--browsers', 'chromium'], ['PRIVATE_CANARY']]) assert.throws(() => admit(args, {}));
  for (const key of ['PWDEBUG', 'DEBUG', 'NODE_OPTIONS', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH']) {
    assert.throws(() => admit([], { [key]: 'PRIVATE_CANARY' }), (error) => !error.message.includes('PRIVATE_CANARY'));
  }
});

test('fixture request policy denies other origins, query credentials and unlisted paths', () => {
  const origin = 'http://127.0.0.1:12345';
  for (const path of ['/', '/fixture.js', '/worker.js']) assert.equal(allowedRequest(origin + path, origin), true);
  for (const url of ['https://example.test/', origin + '/unlisted', origin + '/?token=PRIVATE_CANARY',
    'http://user:PRIVATE_CANARY@127.0.0.1:12345/', 'file:///tmp/a', 'http://127.0.0.1:54321/']) {
    assert.equal(allowedRequest(url, origin), false);
  }
});

test('deadline and rejection cannot produce a successful fixture result', async () => {
  await assert.rejects(bounded(new Promise(() => {}), 'fixture', 10), /deadline/);
  await assert.rejects(bounded(Promise.reject(new Error('refused')), 'fixture'), /refused/);
  assert.equal(await bounded(Promise.resolve(1), 'fixture'), 1);
});

test('owned disposable profile and contexts are closed on restart and failure', async () => {
  let path; const contexts = [];
  const engine = { async launchPersistentContext(profile, options) {
    path = profile; assert.equal(options.headless, true); assert.equal(options.serviceWorkers, 'block');
    const context = { closed: false, setDefaultTimeout() {}, async close() { this.closed = true; } };
    contexts.push(context); return context;
  } };
  await assert.rejects(withProfile(engine, async (_context, restart) => { await restart(); throw new Error('fixture refusal'); }));
  assert.ok(contexts.every((c) => c.closed)); await assert.rejects(access(path));
});

test('a hanging close has a finite refusal and preserves its uncertain profile', async () => {
  let path;
  const engine = { async launchPersistentContext(profile) {
    path = profile; return { setDefaultTimeout() {}, close() { return new Promise(() => {}); } };
  } };
  try {
    await assert.rejects(withProfile(engine, async () => {}, 10), /cleanup unknown.*deadline/);
    await access(path);
  } finally { if (path) await rm(path, { recursive: true, force: true }); }
});

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
for (const [cohort, files] of [
  ['storage', ['basicswap-protocol-storage.ts', 'basicswap-protocol-storage-worker.ts']],
  ['credit', ['native-stock-wow-credit.test.ts', 'stock-wow-credit-worker.ts']],
]) test(`actual ${cohort} fixtures carry the keystore private platform type boundary`, () => {
  const options = { noEmit: true, strict: true, skipLibCheck: true, noUncheckedIndexedAccess: cohort === 'credit', target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const host = ts.createCompilerHost(options); host.getCurrentDirectory = () => root;
  const program = ts.createProgram(files
    .map(file => resolve(root, 'packages/e2e/fixtures', file)), options, host);
  const errors = ts.getPreEmitDiagnostics(program).filter(value => value.category === ts.DiagnosticCategory.Error)
    .map(value => `${value.code}: ${ts.flattenDiagnosticMessageText(value.messageText, '\n')}`);
  assert.deepEqual(errors, []);
});

test('Core bridge resolves native declarations when compiled as an isolated root', () => {
  const options = { noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const bridge = resolve(root, 'packages/core/src/swaps/basicswap/protocol-bridge-host.ts');
  const declaration = resolve(root, 'packages/core/src/swaps/basicswap/protocol-owner-wasm.d.ts');
  const program = ts.createProgram([bridge], options);
  assert.ok(program.getSourceFile(declaration), 'the bridge must load its own native declaration');
  const errors = ts.getPreEmitDiagnostics(program).filter(value => value.category === ts.DiagnosticCategory.Error)
    .map(value => `${value.code}: ${ts.flattenDiagnosticMessageText(value.messageText, '\n')}`);
  assert.deepEqual(errors, []);
});

function assertClosedNativeBinding(result) {
  const inputs = Object.keys(result.metafile.inputs);
  assert.ok(inputs.some(path => path.endsWith('/native-swap-product-loader.ts')));
  assert.ok(inputs.some(path => path.endsWith(':native-product-disabled')));
  assert.ok(inputs.some(path => path.endsWith('/native-ordinary-leader-platform.ts')), 'fixed browser platform leaf must be resolved');
  assert.ok(Object.values(result.metafile.outputs).every(output =>
    output.imports.every(entry => !entry.path.startsWith('@smirk/internal/'))));
}

test('actual protocol storage bundles retain the closed app loader and worker', async () => {
  const bundles = await protocolStorageBundles(root);
  assertClosedNativeBinding(bundles.get('/fixture.js'));
  assert.ok(bundles.get('/worker.js').outputFiles[0].contents.byteLength > 0);
});

test('actual WASM codec fixture bundles Core with closed app bindings and no external private imports', async () => {
  const result = await wasmCodecBundle(root);
  assertClosedNativeBinding(result);
  const inputs = Object.keys(result.metafile.inputs);
  for (const file of ['basicswap-wasm.ts', 'swaps/basicswap/session.ts', 'swaps/basicswap/protocol-bridge-host.ts'])
    assert.ok(inputs.some(path => path.endsWith('/' + file)), file);
  assert.ok(result.outputFiles[0].contents.byteLength > 0);
});

test('actual runtime bundles retain the closed app loader and worker', async () => {
  const result = await runtimeBundles(root);
  assertClosedNativeBinding(result.fixture);
  assert.ok(result.worker.outputFiles[0].contents.byteLength > 0);
});

test('actual vault builder keeps the explicit fixture Rust binding on the same host', async () => {
  const js = `export {createProtocolBridgeHost as fixtureHost} from '@smirk/internal/protocol-bridge-host';
    export default async function initialize() {}`;
  const options = await protocolVaultBuildOptions(root, root, { js });
  const result = await build(options);
  assertClosedNativeBinding(result);
  const fixture = result.metafile.inputs['admitted:bindings'];
  assert.ok(fixture.imports.some(entry => entry.path.endsWith('packages/core/src/swaps/basicswap/protocol-bridge-host.ts')));
});

test('actual vault builder rejects an unadmitted private owner import', async () => {
  const js = `export * from '@smirk/internal/protocol-owner'; export default async function initialize() {}`;
  const options = await protocolVaultBuildOptions(root, root, { js });
  await assert.rejects(build({ ...options, logLevel: 'silent' }));
});

for (const driver of ['native-settlement-wallet.ts', 'native-maker-session.ts', 'native-follower-wallet.ts', 'ordinary-forward-session.tsx', 'native-reverse-wallet.ts']) {
  test(`actual ${driver} bundle preserves explicit artifacts and closes app admission`, async () => {
    const result = await nativeWalletBundle(root, {
      entryPoints: [resolve(root, 'packages/e2e/fixtures', driver)],
      bundle: true, write: false, format: 'esm', platform: 'browser', metafile: true,
      jsx: 'automatic', jsxImportSource: 'preact',
      define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"test"' },
      alias: {
        '@smirk/core/internal/wallet-authority': resolve(root, 'packages/core/src/internal/wallet-authority.ts'),
        '@smirk/core': resolve(root, 'packages/core/src/index.ts'),
        '@smirk/wasm': resolve(root, 'packages/wasm/src/index.ts'),
        '@smirk/assets': resolve(root, 'packages/assets/src/index.ts'),
        '@smirk/ui': resolve(root, 'packages/ui/src/index.ts'),
        '@smirk/internal/protocol-bridge-host': resolve(root, 'packages/core/src/swaps/basicswap/protocol-bridge-host.ts'),
        '@smirk/internal/protocol-owner': resolve(root, 'packages/extension/src/popup/protocol-owner.tsx'),
      },
      plugins: [...(driver === 'native-settlement-wallet.ts' ? [nativeSettlementPrivateBindings(root)] : []),
        nativeMakerPrivateBindings(root), { name: 'compile-only-artifact-boundary', setup(builder) {
        builder.onResolve({ filter: /^@smirk\/internal\/protocol-owner-(wasm|counterparty|counterparty-next)$/ }, args =>
          ({ path: args.path, namespace: 'compile-only-artifact' }));
        builder.onResolve({ filter: /smirk_wasm\.js$/ }, args => {
          assert.equal(args.importer, resolve(root, 'packages/wasm/src/index.ts'));
          return { path: 'wallet', namespace: 'compile-only-artifact' };
        });
        builder.onLoad({ filter: /.*/, namespace: 'compile-only-artifact' }, args => ({
          contents: args.path === 'wallet' ? 'export const wasm_bindgen = () => {};' : 'export default async function initialize() {}',
          loader: 'js',
        }));
      } }],
    });
    const inputs = Object.keys(result.metafile.inputs);
    assert.ok(inputs.some(path => path.endsWith('/payments/send-broadcast-checkpoint.ts')));
    assert.ok(!inputs.some(path => path.endsWith('/payments/send-broadcast-checkpoint.js')));
    assert.ok(inputs.some(path => path.endsWith('/popup/protocol-owner.tsx')));
    assert.ok(inputs.some(path => path.endsWith(':native-product-disabled')));
    assert.ok(inputs.includes('compile-only-artifact:@smirk/internal/protocol-owner-wasm'));
    assert.ok(Object.values(result.metafile.outputs).every(output =>
      output.imports.every(entry => !entry.path.startsWith('@smirk/internal/'))));
  });
}

test('source wallet fixtures refuse a checkpoint from another Core authority', async () => {
  await assert.rejects(nativeWalletBundle(root, {
    stdin: { contents: 'export const publicFixture = true;', resolveDir: root },
    bundle: true, write: false,
    alias: { '@smirk/core': resolve(root, 'packages/core/src/index.ts'),
      '@smirk/core/internal/send-broadcast-checkpoint': resolve(root, 'packages/core/dist/payments/send-broadcast-checkpoint.js') },
  }), /checkpoint.*Core authority/);
});
