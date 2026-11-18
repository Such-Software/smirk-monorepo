import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets} from '@smirk/core';
import {currentNativeHistoricalProduct} from '../../../../core/src/internal/native-historical-product';
import {currentHistoricalLeaderSupport} from '../../../../core/src/internal/native-ordinary-leader-admission';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'vite';
import { REVERSE_PRODUCT_SELECTOR } from '../native-swap-product-policy';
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

test('new trade presentation is closed with only enrollment, while historical recovery remains available',async()=>{
  const ts=await import('typescript'),{readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../native-swap-policy.ts',import.meta.url),'utf8'),tree=ts.default.createSourceFile('policy.ts',source,ts.default.ScriptTarget.Latest,true);
  const declaration=tree.statements.find(node=>ts.default.isFunctionDeclaration(node)&&node.name?.text==='readNativeSwapSourcePolicy');assert(declaration);
  const code=ts.default.transpileModule(declaration.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.default.ScriptTarget.ES2022}}).outputText;
  let initial:unknown=null;const read=new Function('LEGACY_NATIVE_CHAIN_PAIR','currentNativeHistoricalProduct','nativeHistoricalProductSource','ORDINARY_LEADER_BUILD_SURFACE','REVERSE_PRODUCT_SELECTOR','configuration','LTC_SPEND_LEDGER_INSTALLATION_ENABLED','WOW_SPEND_LEDGER_INSTALLATION_ENABLED','currentOrdinaryLeaderAdmission','currentHistoricalLeaderSupport','FOLLOWER_RECOVERY_PRODUCT_SELECTOR','INITIAL_ACTIVE_FOLLOWER_ENABLED','currentOrdinaryFollowerAdmission','currentHistoricalFollowerSupport',code+';return readNativeSwapSourcePolicy;')(LEGACY_NATIVE_CHAIN_PAIR,currentNativeHistoricalProduct,()=>currentHistoricalLeaderSupport('browser')!.source,'browser',REVERSE_PRODUCT_SELECTOR,{enabled:true,metadata:{selector:'leader'}},true,true,()=>{if(initial==='invalid')throw Error('closed');return initial;},()=>({}), 'follower',false,()=>null,()=>null);
  for(const value of [null,'invalid']){initial=value;const result=read();assert.equal(result.makerAuthoring,'unavailable');assert.equal(result.settlementPreparation,'unavailable');assert.equal(result.historicalRecovery,'available');assert.equal(result.funding,'unavailable');}
  initial={};assert.equal(read().makerAuthoring,'available');assert.deepEqual(read().settlementActions,[]);
  initial=null;for(const [utxo,privacy]of [['btc','xmr'],['btc','wow'],['ltc','xmr']]as const){const result=read(nativePairFromAssets(utxo,privacy));assert.equal(result.historicalRecovery,'unavailable');assert.equal(result.followerRecovery,'unavailable');assert.equal(result.makerAuthoring,'unavailable');}
});
