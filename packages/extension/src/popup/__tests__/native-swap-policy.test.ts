import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'vite';
import { nativeSwapProductPlugin } from '../../../native-swap-product-plugin';

test('normal source policy remains closed without startup I/O or caller activation flags', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'smirk-native-policy-'));
  const oldAdmission = process.env.SMIRK_NATIVE_SWAP_ADMISSION;
  const oldDigest = process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  delete process.env.SMIRK_NATIVE_SWAP_ADMISSION; delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  const originalFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('Unexpected policy network request.'); };
  try {
    const input = join(directory, 'entry.ts'), output = join(directory, 'out');
    const source = fileURLToPath(new URL('../native-swap-policy.ts', import.meta.url));
    await writeFile(input, `export { readNativeSwapSourcePolicy } from ${JSON.stringify(source)};\n`);
    const result = await build({ configFile: false, root: directory, logLevel: 'silent',
      plugins: [nativeSwapProductPlugin()], build: { outDir: output, emptyOutDir: true, minify: false,
        rollupOptions: { input, preserveEntrySignatures: 'strict', output: { entryFileNames: 'policy.mjs' } } } });
    assert(!Array.isArray(result) && 'output' in result);
    assert(!result.output.some(item => item.fileName.endsWith('.wasm')));
    const module = await import(pathToFileURL(join(output, 'policy.mjs')).href);
    const expected = module.readNativeSwapSourcePolicy();
    assert.equal(expected.productAvailable, false); assert.equal(expected.makerAuthoring, 'unavailable');
    assert.equal(expected.takerAuthoring, 'unavailable'); assert.equal(expected.funding, 'unavailable');
    assert.equal(expected.historicalRecovery, 'unavailable');
    assert.equal(expected.settlementPreparation,'unavailable');assert.deepEqual(expected.settlementActions,[]);assert(Object.isFrozen(expected.settlementActions));
    assert.deepEqual(module.readNativeSwapSourcePolicy({ enabled: true, approved: true, installationEnabled: true }), expected);
    assert.equal(Object.isFrozen(expected), true); assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (oldAdmission === undefined) delete process.env.SMIRK_NATIVE_SWAP_ADMISSION;
    else process.env.SMIRK_NATIVE_SWAP_ADMISSION = oldAdmission;
    if (oldDigest === undefined) delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
    else process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256 = oldDigest;
    await rm(directory, { recursive: true, force: true });
  }
});
