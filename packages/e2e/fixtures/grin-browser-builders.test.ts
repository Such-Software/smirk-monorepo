import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { closedPrivateNativeModule } from './closed-private-native-module';
import { grinCeremonyBuildOptions, grinSessionBuildOptions } from './grin-browser-builders';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

test('both actual Grin browser bundles bind the closed app loader', async () => {
  for (const [name, options] of [['session', grinSessionBuildOptions(root)], ['ceremony', grinCeremonyBuildOptions(root)]] as const) {
    const result = await build(options), inputs = Object.keys(result.metafile!.inputs).map(path => resolve(root, path));
    assert.ok(inputs.some(path => path.endsWith('/native-swap-product-loader.ts')));
    assert.ok(inputs.some(path => path.endsWith('/native-ready-backup-file-platform.ts')));
    assert.ok(inputs.some(path => path.endsWith(':native-product-disabled')));
    assert.ok(Object.values(result.metafile!.outputs).every(output =>
      output.imports.every(entry => !entry.path.startsWith('@smirk/internal/'))));
    if (name === 'ceremony') {
      assert.ok(inputs.includes(resolve(root, 'packages/core/dist/keystore.js')));
      assert.ok(inputs.includes(resolve(root, 'packages/wasm/dist/index.js')));
      assert.ok(!inputs.some(path => /[/\\]packages[/\\](core|wasm)[/\\]src[/\\]/.test(path)));
    }
  }
});

test('closed private loader refuses before artifact fetch', async () => {
  const result = await build({ absWorkingDir: root, stdin: {
    contents: `import initialize from './packages/extension/src/popup/native-swap-product-loader.ts'; globalThis.initializeNativeForTest=initialize;`,
    resolveDir: root, sourcefile: 'closed-native-probe.ts', loader: 'ts',
  }, write: false, bundle: true, format: 'iife', platform: 'browser', target: 'es2022',
  define: { 'import.meta.url': JSON.stringify('http://127.0.0.1/closed-probe.js') },
  plugins: [closedPrivateNativeModule(root)] });
  let fetches = 0;
  const browser = { fetch() { fetches++; throw Error('artifact fetch reached'); } } as { fetch: () => never; initializeNativeForTest?: () => Promise<void> };
  runInNewContext(result.outputFiles[0]!.text, browser);
  assert.ok(browser.initializeNativeForTest);
  await assert.rejects(browser.initializeNativeForTest());
  assert.equal(fetches, 0);
});
