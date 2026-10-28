import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { localSwapHarnessBuildOptions } from './harness-build';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

test('actual local swap harness bundles the compiled Core with native admission closed', async () => {
  const result = await build(localSwapHarnessBuildOptions(root));
  const inputs = Object.keys(result.metafile!.inputs).map(path => resolve(root, path));
  for (const path of ['packages/core/dist/swaps/basicswap/protocol-bridge-host.js',
    'packages/desktop/src/local-swaps.ts', 'packages/ui/src/components/SwapTab.tsx',
    'packages/extension/src/popup/native-swap-product-loader.ts']) assert.ok(inputs.includes(resolve(root, path)));
  assert.ok(inputs.some(path => path.endsWith(':native-product-disabled')));
  assert.ok(!inputs.some(path => /[/\\]packages[/\\]core[/\\]src[/\\]/.test(path)));
  assert.ok(Object.values(result.metafile!.outputs).every(output =>
    output.imports.every(entry => !entry.path.startsWith('@smirk/internal/'))));
});
