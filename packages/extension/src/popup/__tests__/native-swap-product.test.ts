/** Build-boundary properties; genuine product execution has a separate required-input command. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, readFile, rm, symlink, mkdir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build, loadConfigFromFile, type Plugin } from 'vite';
import { transform } from 'esbuild';
import ts from 'typescript';
import { isPrivateAliceCreatedRecoveryMode, nativeSwapProductPlugin, freezeFollowerOriginModule, readNativeProductAdmission, nativeVerificationInputs, assertNativeVerificationInputs, captureNativeClientSource } from '../../../native-swap-product-plugin';
import { assertNativeProductExports, nativeProductExports, nativeFollowerExports, nativeFollowerRecoveryExports, nativeReverseExports, REVERSE_PRODUCT_SELECTOR, FOLLOWER_PRODUCT_SELECTOR, FOLLOWER_RECOVERY_PRODUCT_SELECTOR, nativeProductModuleNames, nativeProductExportRefusalCause } from '../native-swap-product-policy';

const full = () => Object.entries(nativeProductExports).map(([name, kind]) => ({ name, kind }));
test('the browser may load an older product or the complete readonly refund history methods', () => {
  const refundMethods = ['refundHistoryRequest', 'observeRefundHistory'].map(name => ({
    name: `platformleadersettlement_${name}`, kind: 'function' as const,
  }));
  assert.doesNotThrow(() => assertNativeProductExports(full()));
  assert.doesNotThrow(() => assertNativeProductExports([...full(), ...refundMethods]));
  for (const method of refundMethods)
    assert.throws(() => assertNativeProductExports([...full(), method]), /cohort/);
});

test('the admitted ABI refuses fixture constructors, secret getters and missing recovery', () => {
  assertNativeProductExports(full());
  for (const name of ['platformownedjournal_inspectConnect', 'platformownedjournal_inspectFollowerCandidate',
    'platformownedjournal_inspectFollowerMessage', 'platformownedjournal_inspectLeaderRecovery']) {
    assertNativeProductExports([...full(), { name, kind: 'function' }]);
    assert.throws(() => assertNativeProductExports([...full(), { name, kind: 'memory' }]));
  }
  for (const name of ['owned_leader_funded_peer_claim', 'platformleadersettlement_fixtureWowEvidence', 'platformleadersettlement_fixtureSweepInclusion',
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


/** Extracts only the actual metadata hook, not admission, native code or runtime authority. */
async function actualProvenanceHook(): Promise<{ plugin: Plugin; checks(): number }> {
  const path = fileURLToPath(new URL('../../../native-swap-product-plugin.ts', import.meta.url));
  const source = await readFile(path, 'utf8'), tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const owner = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'nativeSwapProductPlugin');
  assert(owner && ts.isFunctionDeclaration(owner));
  const hooks: ts.ObjectLiteralElementLike[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isReturnStatement(node) && node.expression && ts.isObjectLiteralExpression(node.expression)) {
      for (const property of node.expression.properties)
        if (property.name && ts.isIdentifier(property.name) && property.name.text === 'generateBundle') hooks.push(property);
    }
    ts.forEachChild(node, visit);
  };
  visit(owner); assert.equal(hooks.length, 1, 'one source-owned provenance hook must be found');
  // The inert record labels metadata-only hashing. It supplies no native admission or qualification.
  const diagnostic = `import {createHash} from 'node:crypto';
    const ordinaryProductIdentity=metadata=>JSON.stringify(metadata);const ORDINARY_PRODUCT_DEFINE='import.meta.__SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__';const clientSource={sourceCommit40:'a'.repeat(40),check(){}};const CLIENT_SOURCE_DEFINE='import.meta.__SMIRK_FIRST_NATIVE_LEADER_CLIENT_SOURCE_COMMIT40__';const resolvedConfiguration={define:{[CLIENT_SOURCE_DEFINE]:JSON.stringify(clientSource.sourceCommit40),[ORDINARY_PRODUCT_DEFINE]:JSON.stringify({schema:1,scope:'inert-build-metadata-only'})}};
    let checked=0;const surface='browser';const fundedRecoveryQA=false,publicRelease=undefined,candidateDefine='null',candidateEvidenceSha256=undefined,chromeDefine='null',chromeEvidenceSha256=undefined;function checkCandidate(){}const admitted={metadata:{schema:1,scope:'inert-build-metadata-only'},check(){checked++;}};
    const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
    function need(value,cause){if(!value)throw new Error(cause);}
    export const plugin={name:'actual-source-provenance-hook',${hooks[0]!.getText(tree)}};
    export const checks=()=>checked;`;
  const compiled = await transform(diagnostic, { loader: 'ts', format: 'esm', target: 'es2022' });
  return import('data:text/javascript;base64,' + Buffer.from(compiled.code).toString('base64') + '#' + Math.random());
}

test('actual provenance hook hashes final Vite dynamic-preload chunks and disk bytes', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'native-product-final-provenance-')));
  const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  try {
    const input = join(directory, 'entry.js');
    await writeFile(input, "export const load = () => import('./dynamic.js');\n");
    await writeFile(join(directory, 'dynamic.js'), "import './dynamic.css'; export const publicValue = 'metadata-only';\n");
    await writeFile(join(directory, 'dynamic.css'), '.public-metadata { color: green; }\n');
    for (const control of [true, false]) {
      const diagnostic = await actualProvenanceHook(), hook = diagnostic.plugin.generateBundle;
      assert(hook);
      // Same actual handler at its former normal order is the regression control.
      if (control) diagnostic.plugin.generateBundle = typeof hook === 'function' ? hook : hook.handler;
      const outDir = join(directory, control ? 'normal-control' : 'actual');
      const generated = await build({ configFile: false, root: directory, logLevel: 'silent', plugins: [diagnostic.plugin],
        build: { outDir, emptyOutDir: true, minify: false, target: 'es2022', rollupOptions: {
          input, preserveEntrySignatures: 'strict', output: { entryFileNames: 'native-swap/swap_core.js', chunkFileNames: 'chunks/[name]-[hash].js' },
        } } });
      assert(!Array.isArray(generated) && 'output' in generated); assert(diagnostic.checks() > 0);
      const chunks = generated.output.filter(value => value.type === 'chunk');
      assert(chunks.some(value => value.dynamicImports.length > 0), 'the entry must retain an actual dynamic import');
      assert(generated.output.some(value => value.fileName.endsWith('.css')), 'the dynamic dependency must emit preloadable CSS');
      const provenance = JSON.parse(await readFile(join(outDir, 'native-swap/provenance.json'), 'utf8'));
      assert.equal(provenance.scope, 'inert-build-metadata-only'); assert.equal(provenance.financialActivation, false);
      const product = chunks.find(value => value.fileName === 'native-swap/swap_core.js'); assert(product);
      const emitted = generated.output.find(value => value.fileName === 'native-swap/provenance.json');
      assert(emitted && emitted.type === 'asset');
      assert.equal(await readFile(join(outDir, emitted.fileName), 'utf8'), Buffer.from(emitted.source).toString());
      if (control) {
        assert.notEqual(provenance.bundledModuleSha256, hash(product.code), 'normal hook must observe bytes before real Vite preload rewriting');
        continue;
      }
      assert.deepEqual(provenance.bundledJavaScript.map((row: { fileName: string }) => row.fileName).sort(), chunks.map(value => value.fileName).sort());
      for (const chunk of chunks) {
        const row = provenance.bundledJavaScript.find((value: { fileName: string }) => value.fileName === chunk.fileName);
        const disk = await readFile(join(outDir, chunk.fileName));
        assert.equal(hash(disk), hash(chunk.code)); assert.equal(row.sha256, hash(disk));
      }
      const productBytes = await readFile(join(outDir, product.fileName));
      assert.equal(provenance.bundledModuleSha256, hash(product.code));
      assert.equal(provenance.bundledModuleSha256, hash(productBytes));
      assert.equal(provenance.bundledModuleBytes, productBytes.byteLength);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

/** Bundle metadata only, not native activation or physical file evidence. */
test('custom builders resolve the fixed browser platform and actual desktop alias takes precedence', async () => {
  const root = fileURLToPath(new URL('../../../../../', import.meta.url));
  const input = fileURLToPath(new URL('../../../../core/dist/swaps/basicswap/settlement-backup-file-flow.js', import.meta.url));
  const previousPath = process.env.SMIRK_NATIVE_SWAP_ADMISSION, previousSha = process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  delete process.env.SMIRK_NATIVE_SWAP_ADMISSION; delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  try {
    for (const platform of ['custom', 'extension', 'desktop'] as const) {
      const loaded = platform === 'custom' ? undefined : await loadConfigFromFile({command: 'build', mode: 'production'}, join(root, `packages/${platform}/vite.config.ts`));
      if (platform !== 'custom') assert(loaded);
      const generated = await build({configFile: false, root, logLevel: 'silent', plugins: [nativeSwapProductPlugin()],
        resolve: loaded?.config.resolve ?? {}, build: {write: false, minify: false,
          rollupOptions: {input, preserveEntrySignatures: 'strict', output: {entryFileNames: 'entry.js'}}}});
      assert(!Array.isArray(generated) && 'output' in generated);
      const modules = generated.output.flatMap(row => row.type === 'chunk' ? Object.keys(row.modules) : []);
      const expected = platform === 'desktop' ? '/packages/desktop/src/native-ready-backup-file-platform.ts' : '/packages/extension/src/popup/native-ready-backup-file-platform.ts';
      assert(modules.some(name => name.endsWith(expected)));
      assert(!modules.some(name => name.endsWith(platform === 'desktop' ? '/packages/extension/src/popup/native-ready-backup-file-platform.ts' : '/packages/desktop/src/native-ready-backup-file-platform.ts')));
      assert(modules.some(name => name.endsWith(platform === 'desktop' ? '/packages/desktop/src/native-ready-backup-file.ts' : '/packages/core/dist/swaps/basicswap/settlement-backup-file.js')));
      if (platform !== 'desktop') assert(!modules.some(name => name.includes('@tauri-apps') || name.includes('/core/src/')));
      assert(!generated.output.some(row => row.fileName.startsWith('native-swap/')));
      // The same real resolver must not turn a subpath into another platform module.
      await assert.rejects(build({configFile: false, root, logLevel: 'silent', plugins: [nativeSwapProductPlugin(), {name: 'exact-literal-negative',
        resolveId(id) {if (id === 'negative-entry') return '\0negative-entry';},
        load(id) {if (id === '\0negative-entry') return "import '@smirk/internal/ready-backup-file-platform/unadmitted';";}}],
        resolve: loaded?.config.resolve ?? {}, build: {write: false, rollupOptions: {input: 'negative-entry'}}}));
    }
  } finally {
    if (previousPath === undefined) delete process.env.SMIRK_NATIVE_SWAP_ADMISSION; else process.env.SMIRK_NATIVE_SWAP_ADMISSION = previousPath;
    if (previousSha === undefined) delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256; else process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256 = previousSha;
  }
});

const linuxClosures = [
  "wasm_bindgen_1135eb4d3db473d4___convert__closures_____invoke___wasm_bindgen_1135eb4d3db473d4___JsValue__core_9b3796e30d99ddb7___result__Result_____wasm_bindgen_1135eb4d3db473d4___JsError___true_",
  "wasm_bindgen_1135eb4d3db473d4___convert__closures_____invoke___js_sys_a401b2b753c1b7ab___Function_fn_wasm_bindgen_1135eb4d3db473d4___JsValue_____wasm_bindgen_1135eb4d3db473d4___sys__Undefined___js_sys_a401b2b753c1b7ab___Function_fn_wasm_bindgen_1135eb4d3db473d4___JsValue_____wasm_bindgen_1135eb4d3db473d4___sys__Undefined_______true_"
];
const originalClosures = Object.keys(nativeProductExports).filter(name => name.startsWith('wasm_bindgen_'));
function cohortEntries(names: readonly string[]) {
  return [...full().filter(entry => !originalClosures.includes(entry.name)), ...names.map(name => ({ name, kind: 'function' as const }))];
}
test('both exact generated closure cohorts preserve base and follower application requirements', () => {
  for (const cohort of [originalClosures, linuxClosures]) for (const selector of ['browser-funded-leader', FOLLOWER_PRODUCT_SELECTOR] as const) {
    const follower = selector === FOLLOWER_PRODUCT_SELECTOR ? Object.entries(nativeFollowerExports).map(([name, kind]) => ({ name, kind })) : [];
    const entries = [...cohortEntries(cohort), ...follower];
    assertNativeProductExports(entries, selector);
    assert.throws(() => assertNativeProductExports(entries.filter(entry => entry.name !== 'platformleadersettlement_takeFundingBinding'), selector));
    assert.throws(() => assertNativeProductExports([...entries, { name: 'platformleadersettlement_exportKeys', kind: 'function' }], selector));
  }
});
test('closure cohorts reject partial, mixed, duplicate, wrong-kind and additional implementation variants', () => {
  for (const names of [[], originalClosures.slice(0, 1), linuxClosures.slice(0, 1),
    [originalClosures[0]!, linuxClosures[1]!], [...originalClosures, ...linuxClosures],
    [...linuxClosures, linuxClosures[0]!], [linuxClosures[0]! + '_extra', linuxClosures[1]!]])
    assert.throws(() => assertNativeProductExports(cohortEntries(names)));
  for (const cohort of [originalClosures, linuxClosures])
    assert.throws(() => assertNativeProductExports(cohortEntries(cohort).map(entry => entry.name === cohort[0] ? { ...entry, kind: 'memory' } : entry)));
});
test('policy cause projection uses private identity and never reads copied or hostile fields', () => {
  let genuine: unknown;
  try { assertNativeProductExports([]); } catch (error) { genuine = error; }
  const expected = nativeProductExportRefusalCause(genuine); assert.ok(expected);
  let reads = 0;
  for (const key of ['message', 'code', 'cause']) Object.defineProperty(genuine, key, { get() { reads++; throw undefined; } });
  assert.equal(nativeProductExportRefusalCause(genuine), expected);
  const copied = Object.create(Error.prototype);
  for (const key of ['message', 'code', 'cause']) Object.defineProperty(copied, key, { get() { reads++; throw undefined; } });
  const hostile = new Proxy({}, { get() { reads++; throw undefined; }, getPrototypeOf() { reads++; throw undefined; }, getOwnPropertyDescriptor() { reads++; throw undefined; } });
  for (const value of [undefined, false, null, copied, hostile, new Error(expected)]) assert.equal(nativeProductExportRefusalCause(value), undefined);
  assert.equal(reads, 0);
});

/** Actual private source-owned resolver/load methods; inert build metadata is not native admission. */
async function continuityBuildMethods(options:{continuity?:boolean},native:{metadata:unknown;check():void},walletJs:Uint8Array,walletWasm:Uint8Array){
 const source=await readFile(new URL('../../../../e2e/scripts/basicswap-native-ready-backup.mjs',import.meta.url),'utf8'),tree=ts.createSourceFile('ready.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let object:ts.ObjectLiteralExpression|undefined;
 function find(node:ts.Node){if(ts.isObjectLiteralExpression(node)&&node.properties.some(p=>ts.isPropertyAssignment(p)&&p.name.getText(tree)==='name'&&ts.isStringLiteral(p.initializer)&&p.initializer.text==='fixed-ready-backup-test-inputs'))object=node;ts.forEachChild(node,find);}find(tree);assert(object);
 const method=(name:string)=>{const value=object!.properties.find(p=>ts.isMethodDeclaration(p)&&p.name.getText(tree)===name);assert(value);return value.getText(tree);};
 const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');
 return new Function('options','native','walletJs','walletWasm','hash','join','ROOT','return ({'+method('resolveId')+','+method('load')+'});')(options,native,walletJs,walletWasm,hash,join,fileURLToPath(new URL('../../../../..',import.meta.url)));
}
test('actual default qualification module is disabled without a product or side effects',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'continuity-default-build-')),path=process.env.SMIRK_NATIVE_SWAP_ADMISSION,sha=process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;delete process.env.SMIRK_NATIVE_SWAP_ADMISSION;delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
 try{
  const input=join(directory,'entry.mjs');await writeFile(input,"export {configuration} from '@smirk/internal/ready-backup-continuity-qualification';");
  const generated=await build({configFile:false,root:directory,logLevel:'silent',plugins:[nativeSwapProductPlugin()],build:{outDir:join(directory,'out'),minify:false,rollupOptions:{input,preserveEntrySignatures:'strict',output:{entryFileNames:'entry.mjs'}}}});assert(!Array.isArray(generated)&&'output'in generated);
  assert(!generated.output.some(file=>file.fileName.startsWith('native-swap/')));const loaded=await import(pathToFileURL(join(directory,'out/entry.mjs')).href);assert.deepEqual(loaded.configuration,{enabled:false});assert(Object.isFrozen(loaded.configuration));
  await writeFile(input,"export {configuration} from '@smirk/internal/ready-backup-continuity-qualification/anything';");await assert.rejects(build({configFile:false,root:directory,logLevel:'silent',plugins:[nativeSwapProductPlugin()],build:{write:false,rollupOptions:{input}}}));
 }finally{if(path===undefined)delete process.env.SMIRK_NATIVE_SWAP_ADMISSION;else process.env.SMIRK_NATIVE_SWAP_ADMISSION=path;if(sha===undefined)delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;else process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256=sha;await rm(directory,{recursive:true,force:true});}
});
test('actual dedicated resolver emits only fixed purpose and checked native/wallet build identities',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'continuity-dedicated-build-')),path=process.env.SMIRK_NATIVE_SWAP_ADMISSION,sha=process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;delete process.env.SMIRK_NATIVE_SWAP_ADMISSION;delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
 const walletJs=new TextEncoder().encode('inert build-metadata wallet marker'),walletWasm=new Uint8Array([0,97,115,109,1,0,0,0]),metadata=Object.freeze({kind:'inert-build-metadata',wasmSha256:'1'.repeat(64)});let checks=0,changed=false;
 const native={metadata,check(){checks++;if(changed)throw Error('Pinned inert artifact differs');}};
 try{
  const actual=await continuityBuildMethods({continuity:true},native,walletJs,walletWasm),disabled=await continuityBuildMethods({},native,walletJs,walletWasm);const id='@smirk/internal/ready-backup-continuity-qualification';assert.equal(disabled.resolveId(id),null);
  const input=join(directory,'entry.mjs');await writeFile(input,'export {configuration} from '+JSON.stringify(id)+';');
  const generated=await build({configFile:false,root:directory,logLevel:'silent',plugins:[nativeSwapProductPlugin(),{name:'actual-private-qualification-copy',enforce:'pre',resolveId:actual.resolveId,load:actual.load}],build:{outDir:join(directory,'out'),minify:false,rollupOptions:{input,preserveEntrySignatures:'strict',output:{entryFileNames:'entry.mjs'}}}});assert(!Array.isArray(generated)&&'output'in generated);assert(checks>0);
  const loaded=await import(pathToFileURL(join(directory,'out/entry.mjs')).href);assert.deepEqual(loaded.configuration,{enabled:true,purpose:'synthetic-ready-saved-file-continuity',product:metadata,walletJavaScriptDigest32:createHash('sha256').update(walletJs).digest('hex'),walletWasmDigest32:createHash('sha256').update(walletWasm).digest('hex')});assert(Object.isFrozen(loaded.configuration));
  changed=true;await assert.rejects(()=>actual.load(actual.resolveId(id)));assert.equal(actual.resolveId(id+'/anything'),null);
 }finally{if(path===undefined)delete process.env.SMIRK_NATIVE_SWAP_ADMISSION;else process.env.SMIRK_NATIVE_SWAP_ADMISSION=path;if(sha===undefined)delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;else process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256=sha;await rm(directory,{recursive:true,force:true});}
});

test('actual client source capture binds clean full Git identity independently of native metadata', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'native-client-git-')));
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...args: string[]) => execFileSync('git', ['-C', directory, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '--quiet'); await writeFile(join(directory, 'client.ts'), 'export const value = 1;\n'); git('add', '--', 'client.ts');
    const commit = () => git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Source Test', '-c', 'user.email=source-test@example.invalid', 'commit', '--quiet', '-m', 'test: public source fixture');
    commit(); const first = captureNativeClientSource(directory), actual = git('rev-parse', 'HEAD');
    assert.equal(first.sourceCommit40, actual); assert(Object.isFrozen(first)); first.check();
    await writeFile(join(directory, 'client.ts'), 'export const value = 2;\n');
    assert.throws(() => first.check()); assert.throws(() => captureNativeClientSource(directory));
    git('add', '--', 'client.ts'); assert.throws(() => first.check()); commit();
    assert.throws(() => first.check()); const second = captureNativeClientSource(directory); second.check();
    assert.equal(second.sourceCommit40, git('rev-parse', 'HEAD')); assert.notEqual(second.sourceCommit40, first.sourceCommit40);
    git('checkout', '--quiet', '--detach', actual); assert.throws(() => second.check()); first.check();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('fixed config hook alone binds identical Core and readonly client identities and rejects overrides', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'native-client-config-')));
  const git = (...args: string[]) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '--quiet'); await writeFile(join(directory, 'client.ts'), 'export const value = 1;\n'); git('add', '--', 'client.ts');
    git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Source Test', '-c', 'user.email=source-test@example.invalid', 'commit', '--quiet', '-m', 'test: public config fixture');
    const source = await readFile(new URL('../../../native-swap-product-plugin.ts', import.meta.url), 'utf8');
    const tree = ts.createSourceFile('plugin.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const owner = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'nativeSwapProductPlugin'); assert(owner && ts.isFunctionDeclaration(owner));
    let methods: ts.ObjectLiteralElementLike[] = [];
    function visit(node: ts.Node) { if (ts.isReturnStatement(node) && node.expression && ts.isObjectLiteralExpression(node.expression) && node.expression.properties.some(p=>p.name?.getText(tree)==='config')) methods = node.expression.properties.filter(p => p.name && ['config', 'configResolved', 'load'].includes(p.name.getText(tree))); ts.forEachChild(node, visit); }
    visit(owner); assert(methods.some(p => p.name?.getText(tree) === 'config'));
    // Extract only actual configuration methods, using inert native metadata, never native admission or execution.
    // Function body transpilation retains the same source-owned methods without importing a native product.
    const body = ts.transpileModule('function fixed(){'+ 'return ({'+methods.map(p=>p.getText(tree)).join(',')+'});}', {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
    const key = 'import.meta.__SMIRK_FIRST_NATIVE_LEADER_CLIENT_SOURCE_COMMIT40__';
    const create = new Function('ROOT','captureNativeClientSource','readNativeProductAdmission','need','CLIENT_SOURCE_DEFINE','CONFIG','PRODUCT','ORDINARY_PRODUCT_DEFINE','ordinaryProductIdentity','isPrivateAliceCreatedRecoveryMode',
      'let fundedRecoveryQA=false;const FUNDED_RECOVERY_QA_DEFINE="import.meta.__SMIRK_QUALIFY_V032_FUNDED_FOLLOWER__";let runtimeWalletSha256,admitted,clientSource,command,resolvedConfiguration,candidateDefine="null",chromeDefine="null",privateHistoryDefine="null";const publicRelease=undefined,candidatePath=undefined,chromePath=undefined,privateAliceCold=undefined,privateAliceArchivePath=undefined,surface="browser",PRIVATE_DESKTOP_DEFINE="import.meta.__SMIRK_PRIVATE_DESKTOP_REVERSE_REQUESTER__",PRIVATE_CHROME_DEFINE="import.meta.__SMIRK_PRIVATE_CHROME_REVERSE_REQUESTER__",PRIVATE_LTC_HISTORY_DEFINE="import.meta.__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__";function checkCandidate(){if(resolvedConfiguration?.define?.[PRIVATE_DESKTOP_DEFINE]!==candidateDefine)throw Error("candidate override");}const admissionPath="inert-metadata-only",admissionSha="inert-metadata-only",wasmAsset="inert-only";'+body+';return fixed();');
    const actual = create(directory,captureNativeClientSource,()=>({metadata:{buildSourceCommit:'b'.repeat(40)}}),(v:unknown)=>assert(v),key,'config','product','import.meta.__SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__',JSON.stringify,isPrivateAliceCreatedRecoveryMode);
    assert.throws(()=>actual.config({define:{[key]:JSON.stringify('c'.repeat(40))}},{command:'build'}));
    const selected = actual.config({}, {command:'build'}), expected = git('rev-parse','HEAD');
    assert.equal(selected.define[key],JSON.stringify(expected));
    const artifactKey='import.meta.__SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__';assert.equal(selected.define[artifactKey],JSON.stringify({buildSourceCommit:'b'.repeat(40)}));
    assert.throws(()=>actual.config({define:{[artifactKey]:'{}'}},{command:'build'}));
    const changedArtifact={command:'build',define:{...selected.define,[artifactKey]:'{}'}};assert.throws(()=>actual.configResolved(changedArtifact));
    const resolved = {command:'build',define:{...selected.define}};actual.configResolved(resolved);
    resolved.define[key]=JSON.stringify('e'.repeat(40));assert.throws(()=>actual.load('config'));
    actual.configResolved({command:'build',define:selected.define});
    assert.throws(()=>actual.configResolved({command:'build',define:{[key]:JSON.stringify('d'.repeat(40))}}));
    actual.configResolved({command:'build',define:selected.define});
    const code = actual.load('config');
    assert.equal(JSON.parse(/clientSourceCommit40:("[0-9a-f]{40}")/.exec(code)![1]!),expected);
    assert.notEqual(expected,'b'.repeat(40));
    await writeFile(join(directory,'client.ts'),'export const value = 2;\n');
    assert.throws(()=>actual.configResolved({command:'build',define:selected.define})); assert.throws(()=>actual.load('config'));
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test('an actual empty repository retains the Git operation and bounded subprocess exit without stderr', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'native-client-empty-')));
  try {
    execFileSync('git', ['-C', directory, 'init', '--quiet'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let caught: unknown;
    try { captureNativeClientSource(directory); } catch (error) { caught = error; }
    assert(caught instanceof Error);
    const cause = Object.getOwnPropertyDescriptor(caught, 'cause')?.value;
    assert.deepEqual(Object.keys(cause).sort(), ['operation', 'outcome']); assert(Object.isFrozen(cause));
    assert.equal(cause.operation, 'commit'); assert.equal(cause.outcome.kind, 'exit');
    assert(Number.isSafeInteger(cause.outcome.status) && cause.outcome.status > 0 && cause.outcome.status <= 255);
    assert.deepEqual(Object.keys(cause.outcome).sort(), ['kind', 'status']); assert(Object.isFrozen(cause.outcome));
    for (const key of ['stderr', 'stdout', 'stack', 'message', 'command', 'arguments']) assert(!Object.hasOwn(cause, key) && !Object.hasOwn(cause.outcome, key));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

// Consumers outside Extension must receive the same handwritten optional boundary.
test('a transitive controller consumer loads the owning optional WASM declaration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-controller-types-'));
  try {
    const owner = fileURLToPath(new URL('../protocol-owner.tsx', import.meta.url));
    const declaration = fileURLToPath(new URL('../protocol-owner-wasm.d.ts', import.meta.url));
    const input = join(directory, 'consumer.ts');
    await writeFile(input, `export type Controller = typeof import(${JSON.stringify(owner)});\n`);
    const program = ts.createProgram([input], {
      noEmit: true, skipLibCheck: true, strict: true, allowImportingTsExtensions: true,
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.ReactJSX, jsxImportSource: 'preact',
    });
    assert.ok(program.getSourceFile(owner), 'The actual controller must be a transitive compiler input.');
    assert.ok(program.getSourceFile(declaration), 'The actual optional-artifact declaration must be a compiler input.');
    const missing = ts.getPreEmitDiagnostics(program).filter(value => value.code === 2307 &&
      ts.flattenDiagnosticMessageText(value.messageText, ' ').includes('@smirk/internal/protocol-owner-wasm'));
    assert.deepEqual(missing.map(value => value.code), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('active follower observation ABI admits no spending or omitted bridge operation',()=>{
 const base=full(),follower=Object.entries(nativeFollowerExports).map(([name,kind])=>({name,kind}));
 for(const operation of ['platformownedfollower_createInitialActive','platformownedfollower_retainLockSpend','platformownedfollower_ltcLockEvidenceRequest','platformownedfollower_retainLtcLockEvidenceOnce']){
  assertNativeProductExports([...base,...follower],FOLLOWER_PRODUCT_SELECTOR);
  assert.throws(()=>assertNativeProductExports([...base,...follower.filter(entry=>entry.name!==operation)],FOLLOWER_PRODUCT_SELECTOR));
 }
 for(const name of ['platformownedfollower_broadcast','platformownedfollower_prepareClaim','platformownedfollower_spend'])assert.throws(()=>assertNativeProductExports([...base,...follower,{name,kind:'function'}],FOLLOWER_PRODUCT_SELECTOR));
});


test('recovery ABI requires its separate explicit profile and complete custody lifecycle',()=>{
 const follower=Object.entries(nativeFollowerExports).map(([name,kind])=>({name,kind}));
 const recovery=Object.entries(nativeFollowerRecoveryExports).map(([name,kind])=>({name,kind}));
 const entries=[...full(),...follower,...recovery];
 assertNativeProductExports(entries,FOLLOWER_RECOVERY_PRODUCT_SELECTOR);
 const reverse=[...entries,...Object.entries(nativeReverseExports).map(([name,kind])=>({name,kind}))];
 assertNativeProductExports(reverse,REVERSE_PRODUCT_SELECTOR);
 assert.throws(()=>assertNativeProductExports(reverse.filter(row=>row.name!=='platformfollowerrecovery_prepareRefund'),REVERSE_PRODUCT_SELECTOR));
 for(const selector of ['browser-funded-leader',FOLLOWER_PRODUCT_SELECTOR] as const)assert.throws(()=>assertNativeProductExports(entries,selector));
 for(const name of ['__wbg_platformfollowerfundingorigin_free','platformfollowerfundingorigin_consumeWithActor','platformfollowerrecovery_authenticateArchive','platformfollowerrecovery_close','platformfollowerrecoveryissued_create',
   'platformfollowerrecovery_restore','platformfollowerrecovery_previewAction','platformfollowerrecovery_observeClaimCredit','platformfollowerrecovery_observeDeposit','platformfollowerrecovery_prepareClaim',
   'platformfollowerrecovery_prepareRefund','platformfollowerrecovery_prepareSwipe','platformfollowerrecovery_prepareSweep','platformfollowerrecovery_signSweep',
   'platformfollowerrecovery_dispatchPreparedRecovery','platformfollowerrecovery_ltcRequest','platformfollowerrecovery_fundingMetadata']){
   assert(recovery.some(row=>row.name===name));
   assert.throws(()=>assertNativeProductExports(entries.filter(row=>row.name!==name),FOLLOWER_RECOVERY_PRODUCT_SELECTOR));
 }
 for(const name of ['platformfollowerrecovery_exportRoot','platformfollowerrecovery_rawViewKey','platformfollowerrecovery_rearmBroadcast'])
   assert.throws(()=>assertNativeProductExports([...entries,{name,kind:'function'}],FOLLOWER_RECOVERY_PRODUCT_SELECTOR));
 assert(nativeProductModuleNames(FOLLOWER_RECOVERY_PRODUCT_SELECTOR).includes('PlatformFollowerFundingOrigin'));
 assert(!nativeProductModuleNames(FOLLOWER_PRODUCT_SELECTOR).includes('PlatformFollowerFundingOrigin'));
 assert(nativeProductModuleNames(FOLLOWER_RECOVERY_PRODUCT_SELECTOR).includes('PlatformFollowerRecovery'));
 assert(!nativeProductModuleNames(FOLLOWER_PRODUCT_SELECTOR).includes('PlatformFollowerRecovery'));
});


test('fixed product module seals the follower classes before any importer can substitute methods or wrappers',async()=>{
 const classes={PlatformLeaderSettlement:['metadata','ltcEvidenceRequest','sweepInclusionRequest','observeSettledSources','originalChildIdentity','free','__destroy_into_raw'],PlatformSettledSources:['inspect','free','__destroy_into_raw'],PlatformFollowerFundingOrigin:['consumeWithActor','free','__destroy_into_raw'],PlatformOwnedFollower:['recoveryPreparation','recoveryLtcRequest','recoveryWatchRequest','issueRecovery'],PlatformFollowerRecoveryIssued:['locator','create','free','__destroy_into_raw'],PlatformFollowerRecovery:['metadata','archive','authenticateArchive','fundingCurrent','fundingMetadata','reserveOnce','signedDepositOnce','close','free','__destroy_into_raw']};
 const original=Object.entries(classes).map(([name,methods])=>`export class ${name} { static __wrap(){} ${methods.map(method=>`${method}(){return "original"}`).join(' ')} }`).join('\n');
 const transformed=freezeFollowerOriginModule(original,FOLLOWER_RECOVERY_PRODUCT_SELECTOR);
 assert.notEqual(transformed,original);assert.notEqual(freezeFollowerOriginModule(original,FOLLOWER_PRODUCT_SELECTOR),original);
 const product=await import('data:text/javascript;base64,'+Buffer.from(transformed).toString('base64'));
 for(const [name,methods] of Object.entries(classes)){
  const cls=product[name],proto=cls.prototype;assert(Object.isFrozen(cls));assert(Object.isFrozen(proto));
  assert.equal(Reflect.set(cls,'__wrap',()=>null),false);assert.equal(Reflect.set(proto,methods[0],()=>null),false);
  assert.equal(new cls()[methods[0]](),'original');
 }
 const absent=freezeFollowerOriginModule('export const unrelated=true;',FOLLOWER_RECOVERY_PRODUCT_SELECTOR);
 await assert.rejects(import('data:text/javascript;base64,'+Buffer.from(absent).toString('base64')));
});

test('sealed native class checks refuse copied objects and method shadows without reading getters',async()=>{
 const source=await readFile(new URL('../native-swap-product-loader.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('loader.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='assertSealedInstance');assert(fn);
 const code=ts.transpileModule(fn.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const check=new Function(code+';return assertSealedInstance;')() as (value:unknown,cls:Function,methods:string[])=>void;
 class Native {method(){return true;}} Object.freeze(Native.prototype);Object.freeze(Native);
 const native=new Native();assert.doesNotThrow(()=>check(native,Native,['method']));
 assert.throws(()=>check({...native},Native,['method']));let reads=0;
 Object.defineProperty(native,'method',{configurable:true,get(){reads++;throw Error('must not run');}});
 assert.throws(()=>check(native,Native,['method']));assert.equal(reads,0);
 class Unsealed {method(){return true;}}assert.throws(()=>check(new Unsealed(),Unsealed,['method']));
});


test('reverse ABI is an exact new profile preserving forward recovery and excluding unknown authority',()=>{
 const entries=[...full(),...Object.entries({...nativeFollowerExports,...nativeFollowerRecoveryExports,...nativeReverseExports}).map(([name,kind])=>({name,kind}))];
 assertNativeProductExports(entries,REVERSE_PRODUCT_SELECTOR);
 for(const selector of ['browser-funded-leader',FOLLOWER_PRODUCT_SELECTOR,FOLLOWER_RECOVERY_PRODUCT_SELECTOR] as const)assert.throws(()=>assertNativeProductExports(entries,selector));
 for(const name of ['platformreversemaker_fromOwner','platformreverserequester_acceptReverseOnce','platformreverseleader_inspectLeaderRecovery','platformreverseleader_prepareFundedLeader',
   'platformreversefollowerfundingorigin_consumeWithActor','platformreverseleaderfundingorigin_consumeWithActor','platformfollowerfundingorigin_consumeWithActor','platformfollowerrecovery_restore']){
  assert(entries.some(entry=>entry.name===name));assert.throws(()=>assertNativeProductExports(entries.filter(entry=>entry.name!==name),REVERSE_PRODUCT_SELECTOR));
 }
 for(const name of ['platformreverseleader_exportRoot','platformreversemaker_createFromRole','platformfollowerfundingorigin_mint'])assert.throws(()=>assertNativeProductExports([...entries,{name,kind:'function'}],REVERSE_PRODUCT_SELECTOR));
 assert.throws(()=>assertNativeProductExports(entries,(REVERSE_PRODUCT_SELECTOR+',browser-funded-leader-fixtures') as typeof REVERSE_PRODUCT_SELECTOR));
});

test('pre-Ready history export is optional and limited to reverse products', () => {
  const follower = [...full(), ...Object.entries(nativeFollowerExports).map(([name, kind]) => ({ name, kind }))];
  const recovery = [...follower, ...Object.entries(nativeFollowerRecoveryExports).map(([name, kind]) => ({ name, kind }))];
  const reverse = [...recovery, ...Object.entries(nativeReverseExports).map(([name, kind]) => ({ name, kind }))];
  const observed = { name: 'platformhistoricalprepared_inspectCreated', kind: 'function' as const };
  assertNativeProductExports(reverse, REVERSE_PRODUCT_SELECTOR);
  assertNativeProductExports([...reverse, observed], REVERSE_PRODUCT_SELECTOR);
  assert.throws(() => assertNativeProductExports([...full(), observed]), /unadmitted/);
  assert.throws(() => assertNativeProductExports([...follower, observed], FOLLOWER_PRODUCT_SELECTOR), /unadmitted/);
  assert.throws(() => assertNativeProductExports([...recovery, observed], FOLLOWER_RECOVERY_PRODUCT_SELECTOR), /unadmitted/);
  assert.throws(() => assertNativeProductExports([...reverse, { ...observed, kind: 'memory' }], REVERSE_PRODUCT_SELECTOR), /unadmitted/);
  assert.throws(() => assertNativeProductExports([...reverse, observed, observed], REVERSE_PRODUCT_SELECTOR), /unadmitted/);
});

test('combined product seals distinct reverse origins and all retained follower classes before import',async()=>{
 const classes={PlatformLeaderSettlement:['metadata','ltcEvidenceRequest','sweepInclusionRequest','observeSettledSources','originalChildIdentity','free','__destroy_into_raw'],PlatformSettledSources:['inspect','free','__destroy_into_raw'],PlatformFollowerFundingOrigin:['consumeWithActor','free','__destroy_into_raw'],PlatformOwnedFollower:['recoveryPreparation','recoveryLtcRequest','recoveryWatchRequest','issueRecovery'],PlatformFollowerRecoveryIssued:['locator','create','free','__destroy_into_raw'],PlatformFollowerRecovery:['metadata','archive','authenticateArchive','fundingCurrent','fundingMetadata','reserveOnce','signedDepositOnce','close','free','__destroy_into_raw'],
 PlatformReverseMaker:['observe','transportBinding','prepareOfferOnce','inspectConnect','answerConnectOnce','inspectIntent','acceptIntentOnce','close','free','__destroy_into_raw'],
 PlatformReverseRequester:['observe','transportBinding','prepareConnectOnce','inspectAck','acceptAckOnce','prepareIntentOnce','inspectReverseAcceptFrame','acceptReverseOnce','close','free','__destroy_into_raw'],
 PlatformReverseLeader:['preview','completeInitialLeader','materializeLeader','inspectLeaderRecovery','prepareLeaderRecovery','previewFundedLeader','prepareFundedLeader','recoveryCatalogSupported','close','free','__destroy_into_raw'],
 PlatformReverseFollowerFundingOrigin:['consumeWithActor','free','__destroy_into_raw'],PlatformReverseLeaderFundingOrigin:['consumeWithActor','free','__destroy_into_raw']};
 const original=Object.entries(classes).map(([name,methods])=>`export class ${name} { static __wrap(){} ${methods.map(method=>`${method}(){return ${JSON.stringify(name)}}`).join(' ')} }`).join('\n');
 const transformed=freezeFollowerOriginModule(original,REVERSE_PRODUCT_SELECTOR),product=await import('data:text/javascript;base64,'+Buffer.from(transformed).toString('base64'));
 for(const [name,methods] of Object.entries(classes)){
  const cls=product[name];assert(Object.isFrozen(cls));assert(Object.isFrozen(cls.prototype));
  assert.equal(Reflect.set(cls,'__wrap',()=>null),false);assert.equal(Reflect.set(cls.prototype,methods[0],()=>null),false);assert.equal(new cls()[methods[0]](),name);
 }
 const oldProduct=await import('data:text/javascript;base64,'+Buffer.from(freezeFollowerOriginModule(original,FOLLOWER_RECOVERY_PRODUCT_SELECTOR)).toString('base64'));
 assert(Object.isFrozen(oldProduct.PlatformOwnedFollower));assert(!Object.isFrozen(oldProduct.PlatformReverseLeader));
 await assert.rejects(import('data:text/javascript;base64,'+Buffer.from(freezeFollowerOriginModule('export const absent=true;',REVERSE_PRODUCT_SELECTOR)).toString('base64')));
});

test('deposit discovery ABI is required by the new product and never admits an unknown constructor',()=>{
 assertNativeProductExports(full());
 assert.throws(()=>assertNativeProductExports(full().filter(value=>value.name!=='platformleadersettlement_discoverWowDeposits')));
 assert.throws(()=>assertNativeProductExports([...full(),{name:'platformleadersettlement_discoverWithKey',kind:'function'}]));
});

test('funded recovery qualification requires a separate admitted browser build', () => {
  const mode = 'v032-funded-follower-qa';
  const selector = 'import.meta.__SMIRK_QUALIFY_V032_FUNDED_FOLLOWER__';
  const previous = process.env.SMIRK_PUBLIC_RELEASE;
  try {
    for (const surface of ['browser', 'desktop'] as const) {
      const config = nativeSwapProductPlugin(surface).config as Function;
      assert.throws(() => config({}, {command:'build', mode}));
      assert.throws(() => config({define:{[selector]:'true'}}, {command:'build', mode:'production'}));
    }
    process.env.SMIRK_PUBLIC_RELEASE = '1';
    const config = nativeSwapProductPlugin().config as Function;
    assert.throws(() => config({}, {command:'build', mode}));
  } finally {
    if (previous === undefined) delete process.env.SMIRK_PUBLIC_RELEASE;
    else process.env.SMIRK_PUBLIC_RELEASE = previous;
  }
});
