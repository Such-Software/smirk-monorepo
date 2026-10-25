/** Build-boundary properties; genuine product execution has a separate required-input command. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm, symlink, mkdir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { nativeSwapProductPlugin, readNativeProductAdmission, nativeVerificationInputs, assertNativeVerificationInputs } from '../../../native-swap-product-plugin';
import { assertNativeProductExports, nativeProductExports, nativeFollowerExports, FOLLOWER_PRODUCT_SELECTOR, nativeProductModuleNames } from '../native-swap-product-policy';

const full = () => Object.entries(nativeProductExports).map(([name, kind]) => ({ name, kind }));
test('the admitted ABI refuses fixture constructors, secret getters and missing recovery', () => {
  assertNativeProductExports(full());
  for (const name of ['platformownedjournal_inspectConnect', 'platformownedjournal_inspectFollowerCandidate',
    'platformownedjournal_inspectFollowerMessage', 'platformownedjournal_inspectLeaderRecovery']) {
    assertNativeProductExports([...full(), { name, kind: 'function' }]);
    assert.throws(() => assertNativeProductExports([...full(), { name, kind: 'memory' }]));
  }
  for (const name of ['owned_leader_funded_peer_claim', 'platformleadersettlement_fixtureWowEvidence',
    'platformleadersettlement_exportSpendKey', 'platformownedjournal_exportRoot'])
    assert.throws(() => assertNativeProductExports([...full(), { name, kind: 'function' }]));
  assert.throws(() => assertNativeProductExports(full().filter(value => value.name !== 'platformleadersettlement_previewExactFundingRetry')));
  assert.throws(() => assertNativeProductExports(full().map(value => value.name === 'memory' ? { ...value, kind: 'function' } : value)));
});
test('an admission needs an exact digest and rejects symlink substitution before artifact access', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-product-admission-'));
  try {
    const file = join(directory, 'admission.json'); await writeFile(file, '{}', { mode: 0o600 });
    const link = join(directory, 'link.json'); await symlink(file, link);
    assert.throws(() => readNativeProductAdmission(file, '0'.repeat(64)));
    assert.throws(() => readNativeProductAdmission(link, '0'.repeat(64)));
    assert.throws(() => readNativeProductAdmission(file, 'not-a-digest'));
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('normal shared plugin build has no native artifact or startup fetch and refuses initialization', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-product-disabled-'));
  const priorPath = process.env.SMIRK_NATIVE_SWAP_ADMISSION, priorSha = process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  delete process.env.SMIRK_NATIVE_SWAP_ADMISSION; delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  try {
    const input = join(directory, 'entry.ts'), output = join(directory, 'out');
    await writeFile(input, "export {default as initialize,PlatformOwnedJournal,PlatformLeaderSettlement,PlatformOwnedFollower} from '@smirk/internal/protocol-owner-wasm';\n");
    const generated = await build({ configFile: false, root: directory, logLevel: 'silent', plugins: [nativeSwapProductPlugin()],
      build: { outDir: output, emptyOutDir: true, minify: false, rollupOptions: { input, preserveEntrySignatures: 'strict', output: { entryFileNames: 'entry.mjs' } } } });
    assert(!Array.isArray(generated) && 'output' in generated);
    assert(!generated.output.some(value => value.fileName.startsWith('native-swap/')));
    const modules = generated.output.flatMap(value => value.type === 'chunk' ? Object.keys(value.modules) : []);
    assert(!modules.some(path => path.endsWith('/protocol-owner.tsx') || path.includes('/core/dist/')));
    const previous = globalThis.fetch; let fetches = 0;
    globalThis.fetch = async () => { fetches++; throw new Error('No artifact fetch admitted'); };
    try {
      const loaded = await import(pathToFileURL(join(output, 'entry.mjs')).href);
      assert.equal(fetches, 0); assert.equal(loaded.PlatformOwnedJournal, undefined); assert.equal(loaded.PlatformOwnedFollower,undefined);
      await assert.rejects(loaded.initialize()); assert.equal(fetches, 0);
      await assert.rejects(loaded.initialize('https://fixture.invalid/module')); assert.equal(fetches, 0);
    } finally { globalThis.fetch = previous; }
  } finally {
    if (priorPath === undefined) delete process.env.SMIRK_NATIVE_SWAP_ADMISSION; else process.env.SMIRK_NATIVE_SWAP_ADMISSION = priorPath;
    if (priorSha === undefined) delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256; else process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256 = priorSha;
    await rm(directory, { recursive: true, force: true });
  }
});
test('a partial explicit selector fails the build rather than silently disabling it', async () => {
  const previous = process.env.SMIRK_NATIVE_SWAP_ADMISSION, previousSha = process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  try {
    process.env.SMIRK_NATIVE_SWAP_ADMISSION = '/fixture/admission.json'; delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
    const plugin = nativeSwapProductPlugin();
    assert.throws(() => (plugin.buildStart as Function).call({}));
  } finally {
    if (previous === undefined) delete process.env.SMIRK_NATIVE_SWAP_ADMISSION; else process.env.SMIRK_NATIVE_SWAP_ADMISSION = previous;
    if (previousSha === undefined) delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256; else process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256 = previousSha;
  }
});

test('verification admission pins C, guards, vendor manifest and both actual sysroot trees', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'native-verifier-inputs-')));
  const files = ['crates/swap-core/verification/build.rs', 'crates/swap-core/verification/verify.c',
    'crates/swap-core/verification/wasm.c', 'crates/swap-core/verification/guards.patch',
    'crates/swap-core/verification/guards-manifest.json', 'crates/swap-core/verification/wasm-sysroot/string.h',
    'crates/swap-core/vendor/basicswap-secp256k1/SOURCE_MANIFEST.json',
    'crates/swap-core/vendor/basicswap-secp256k1/src/secp256k1.c',
    'crates/swap-core/vendor/basicswap-secp256k1/include/secp256k1.h', 'crates/secp256k1zkp/wasm-sysroot/stdlib.h'];
  const original = Buffer.from('public compile-input fixture\n');
  try {
    for (const file of files) { await mkdir(join(directory, file, '..'), { recursive: true }); await writeFile(join(directory, file), original); }
    const pins = new Map(files.map(file => [file, createHash('sha256').update(original).digest('hex')]));
    assertNativeVerificationInputs(directory, pins);
    const observed = nativeVerificationInputs(directory);
    for (const file of files) assert(observed.includes(file));
    for (const file of files) {
      await writeFile(join(directory, file), 'changed public fixture\n');
      assert.throws(() => assertNativeVerificationInputs(directory, pins), /digest differs/);
      await writeFile(join(directory, file), original);
    }
    const added = join(directory, 'crates/swap-core/verification/wasm-sysroot/extra.h');
    await writeFile(added, original);
    assert.throws(() => assertNativeVerificationInputs(directory, pins), /inventory differs/);
    await rm(added);
    const link = join(directory, 'crates/swap-core/verification/linked.h'); await symlink(join(directory, files[1]!), link);
    assert.throws(() => assertNativeVerificationInputs(directory, pins), /symlink/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('follower product requires an explicit fixed selector and its complete closed nonfinancial ABI',()=>{
  const follower=Object.entries(nativeFollowerExports).map(([name,kind])=>({name,kind}));
  assertNativeProductExports([...full(),...follower],FOLLOWER_PRODUCT_SELECTOR);
  assert(!nativeProductModuleNames('browser-funded-leader').includes('PlatformOwnedFollower'));
  assert(nativeProductModuleNames(FOLLOWER_PRODUCT_SELECTOR).includes('PlatformOwnedFollower'));
  assert.throws(()=>assertNativeProductExports([...full(),...follower]));
  assert.throws(()=>assertNativeProductExports(full(),FOLLOWER_PRODUCT_SELECTOR));
  for(const name of ['platformownedfollower_fund','platformownedfollower_exportKeys','owned_follower_fixture'])
    assert.throws(()=>assertNativeProductExports([...full(),...follower,{name,kind:'function'}],FOLLOWER_PRODUCT_SELECTOR));
  assert.throws(()=>assertNativeProductExports([...full(),...follower.map(entry=>entry.name==='platformownedfollower_new'?{...entry,kind:'memory' as const}:entry)],FOLLOWER_PRODUCT_SELECTOR));
});
