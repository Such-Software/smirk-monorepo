import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { transform } from 'esbuild';
import { assertPrivateBobBtcBuild, bindPrivateBobPopup, privateBobBtcMode, privateBobBtcPlugin } from './native-p8-bob-btc-private-plugin';
import { bobBtcReadonlySelected } from './native-p8-bob-btc-readonly';

test('private Bob compilation refuses public and watch lanes, and real selection is closed', () => {
  assert.doesNotThrow(() => assertPrivateBobBtcBuild('build', privateBobBtcMode, {}));
  for (const env of [{ SMIRK_PUBLIC_RELEASE: '1' }, { SMIRK_PRIVATE_CHROME_CANDIDATE: '' }, { SMIRK_PRIVATE_DESKTOP_CANDIDATE: 'set' }])
    assert.throws(() => assertPrivateBobBtcBuild('build', privateBobBtcMode, env));
  assert.throws(() => assertPrivateBobBtcBuild('serve', privateBobBtcMode, {}));
  assert.throws(() => assertPrivateBobBtcBuild('build', 'production', {}));
  assert.equal(bobBtcReadonlySelected(), false);
});

test('compile-only popup transform uses the exact active wallet closure and refuses source drift', async () => {
  const origin = readFileSync(new URL('../../extension/src/popup/index.tsx', import.meta.url), 'utf8');
  const source = bindPrivateBobPopup(origin, './private-frame', './private-coordinator');
  await assert.doesNotReject(transform(source, { loader: 'tsx', jsx: 'automatic', jsxImportSource: 'preact' }));
  assert.throws(() => bindPrivateBobPopup(origin + '\n', './private-frame', './private-coordinator'));
  const start = source.indexOf('bobBtcReadonlySelected()');
  const end = source.indexOf('<AppShell', start);
  const jsx = source.slice(start, end);
  assert.ok(jsx.includes('session?.bootstrap?.userId') && jsx.includes('nativeCurrentWallet()') &&
    jsx.includes('sameNativeContextOwner') && jsx.includes('assessAdmittedBobBtcPrimary(walletKeystore'));
  assert.ok(!jsx.includes('globalThis.') && !jsx.includes('window.') && !jsx.includes('postMessage'));
});

test('coordinator Core modules resolve to the exact compiled instance owned by the popup', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'smirk-bob-private-core-')));
  try {
    const plugin = privateBobBtcPlugin(root);
    const core = join(root, 'packages/core/dist/index.js');
    mkdirSync(dirname(core), { recursive: true });
    writeFileSync(core, '');
    const importer = join(root, 'packages/e2e/scripts/native-p8-bob-btc-readonly.ts');
    const resolveId = plugin.resolveId as (this: unknown, id: string, source: string) => Promise<unknown>;
    const pluginContext = { async resolve(id: string, source: string) {
      assert.equal(id, '@smirk/core');
      assert.equal(source, join(root, 'packages/extension/src/popup/index.tsx'));
      return { id: core };
    } };
    for (const [input, module] of [['api', 'api/index.js'], ['keystore', 'keystore.js'],
      ['payments/utxo-spend-ledger', 'payments/utxo-spend-ledger.js']]) {
      assert.equal(await resolveId.call(pluginContext, '../../core/src/' + input, importer), join(dirname(core), module));
    }
    assert.equal(await resolveId.call(pluginContext, '../../core/src/keystore', join(root, 'other.ts')), null);
    await assert.rejects(resolveId.call(pluginContext, '../../core/src/unreviewed', importer));
    await assert.rejects(resolveId.call({ resolve: async () => null }, '../../core/src/keystore', importer));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
