import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tsImport } from 'tsx/esm/api';
const { admitNativeRecoveryBuild, admitNativeRecoveryCoreIdentity, nativeRecoveryInventoryDigest, buildNativeSettlementRecovery, nativeRecoveryBuildFailure, nativeRecoveryBuildPurpose, nativeRecoveryJsxOptions, admitWowLedgerFeatureArtifact }
  = await tsImport(pathToFileURL(resolve('packages/extension/scripts/build-native-settlement-recovery.ts')).href, import.meta.url);
const hash = value => createHash('sha256').update(value).digest('hex');
function fixture(t) {
  const root = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'smirk-recovery-build-'));
  fs.chmodSync(root, 0o700); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const wallet = join(root, 'wallet'); fs.mkdirSync(wallet, { mode: 0o700 });
  // Public inert build inputs. The actual builder is not invoked by these tests.
  fs.writeFileSync(join(wallet, 'smirk_wasm.js'), 'export {};');
  fs.writeFileSync(join(wallet, 'smirk_wasm_bg.wasm'), new Uint8Array([0,97,115,109,1,0,0,0]));
  const admission = join(root, 'admission.json'); fs.writeFileSync(admission, '{}');
  const out = join(root, 'out'), args = ['--admission', admission, '--admission-sha256', hash('{}'), '--wallet-pkg', wallet, '--out', out];
  return { root, wallet, admission, out, args };
}
test('exact public build options produce a frozen one-use build admission without output', t => {
  const f = fixture(t), value = admitNativeRecoveryBuild(f.args, {});
  assert.equal(value.out, f.out); assert.ok(Object.isFrozen(value)); assert.equal(fs.existsSync(f.out), false);
});
test('unknown, repeated, missing or noncanonical options refuse before any tool loads', t => {
  const f = fixture(t);
  for (const args of [[], [...f.args, '--force'], f.args.slice(0, 6), ['--out', ...f.args.slice(1)],
    f.args.map((v, i) => i === 3 ? 'bad' : v), f.args.map((v, i) => i === 7 ? 'relative' : v)])
    assert.throws(() => admitNativeRecoveryBuild(args, {}));
  assert.equal(fs.existsSync(f.out), false);
});
test('existing output refuses before unavailable expensive inputs', t => {
  const f = fixture(t); fs.mkdirSync(f.out); fs.unlinkSync(f.admission);
  assert.throws(() => admitNativeRecoveryBuild(f.args, {}), error => nativeRecoveryBuildFailure(error).kind === 'source-guard');
});
test('environment selectors cannot inject a second build or runtime', t => {
  const f = fixture(t);
  for (const name of ['VITE_NATIVE_SWAP', 'NODE_OPTIONS', 'DEBUG', 'PWDEBUG', 'SMIRK_NATIVE_SWAP_ADMISSION'])
    assert.throws(() => admitNativeRecoveryBuild(f.args, { [name]: 'public-test-override' }));
  assert.equal(fs.existsSync(f.out), false);
});
test('symlinked input directories and nonprivate output parents refuse', t => {
  const f = fixture(t), alias = join(f.root, 'alias'); fs.symlinkSync(f.wallet, alias, 'dir');
  assert.throws(() => admitNativeRecoveryBuild(f.args.map((v, i) => i === 5 ? alias : v), {}));
  fs.chmodSync(f.root, 0o750); assert.throws(() => admitNativeRecoveryBuild(f.args, {}));
});
test('forged build options cannot invoke the fixed builder', async t => {
  const f = fixture(t);
  await assert.rejects(buildNativeSettlementRecovery({ admission: f.admission, admissionSha256: hash('{}'), walletPkg: f.wallet, out: f.out }), error => nativeRecoveryBuildFailure(error).kind === 'source-guard');
  assert.equal(fs.existsSync(f.out), false);
});
test('Core closure admits only its own consumed compiled modules and wallet wrapper', () => {
  const root = '/own/worktree';
  const own = new Set([root + '/packages/core/dist/state/platform.js', root + '/packages/wasm/dist/index.js']);
  assert.equal(admitNativeRecoveryCoreIdentity(own, root), undefined);
  for (const bad of [new Set(), new Set([...own, root + '/packages/core/src/keystore.ts']),
    new Set([...own, '/foreign/worktree/packages/core/dist/keystore.js']),
    new Set([...own, root + '/packages/wasm/src/index.ts']),
    new Set([...own, '/foreign/worktree/packages/wasm/dist/index.js']),
    new Set([root + '/packages/core/dist/state/platform.js'])]) assert.throws(() => admitNativeRecoveryCoreIdentity(bad, root));
});
test('inventory uses deterministic code-unit path order and exact encoding', () => {
  const upper = { path: 'Z.js', bytes: 3, sha256: hash('abc') }, lower = { path: 'a.js', bytes: 4, sha256: hash('abcd') };
  const expected = hash(JSON.stringify({ schema: 1, files: [upper, lower] }));
  assert.equal(nativeRecoveryInventoryDigest([lower, upper]), expected);
  assert.equal(nativeRecoveryInventoryDigest([upper, lower]), expected);
  assert.notEqual(nativeRecoveryInventoryDigest([upper, { ...lower, sha256: hash('abce') }]), expected);
  assert.notEqual(nativeRecoveryInventoryDigest([upper]), expected);
});
test('malformed, duplicate, unsafe, accessor and extra inventory data refuse without getter invocation', () => {
  const row = { path: 'a.js', bytes: 3, sha256: hash('abc') }; let invoked = false;
  const accessor = { ...row }; Object.defineProperty(accessor, 'sha256', { get() { invoked = true; return row.sha256; } });
  for (const rows of [[], [row, row], [accessor], [{ ...row, extra: true }], [{ ...row, bytes: 0 }],
    [{ ...row, bytes: 16 * 1024 * 1024 + 1 }], [{ ...row, path: '../a.js' }], [{ ...row, path: '/a.js' }],
    [{ ...row, path: 'a/./b.js' }], [{ ...row, path: 'a\\b.js' }], [{ ...row, path: 'a\nb.js' }]])
    assert.throws(() => nativeRecoveryInventoryDigest(rows));
  assert.equal(invoked, false);
});

test('build diagnostics are nonthrowing and retain only public owned causes or errno', () => {
  const unknown = [Object.assign(new Error('PRIVATE_CANARY'), { code: 'PRIVATE_CANARY' }),
    Object.create(null, { message: { get() { throw new Error('PRIVATE_CANARY'); } } }),
    new Proxy({}, { ownKeys() { throw new Error('PRIVATE_CANARY'); } })];
  for (const value of unknown) {
    const cause = nativeRecoveryBuildFailure(value); assert.equal(cause.kind, 'unknown');
    assert.ok(!JSON.stringify(cause).includes('PRIVATE_CANARY'));
  }
  assert.equal(nativeRecoveryBuildFailure(Object.assign(new Error('PRIVATE_CANARY'), { code: 'ENOENT' })).errno, 'ENOENT');
});

test('ready archive keeps its literal purpose while smoke stays default', t => {
  const f=fixture(t),normal=admitNativeRecoveryBuild(f.args,{}),ready=admitNativeRecoveryBuild([...f.args,'--purpose','ready-archive'],{});
  assert.equal(normal.purpose,'storage-smoke');assert.equal(ready.purpose,'ready-archive');
  const smoke=nativeRecoveryBuildPurpose(normal.purpose),archive=nativeRecoveryBuildPurpose(ready.purpose);
  assert.notEqual(smoke.entry,archive.entry);assert.notEqual(smoke.kind,archive.kind);
  for(const value of ['arbitrary','storage-smoke','../entry.ts'])assert.throws(()=>admitNativeRecoveryBuild([...f.args,'--purpose',value],{}));
  assert.throws(()=>admitNativeRecoveryBuild([...f.args,'--purpose','ready-archive','--purpose','ready-archive'],{}));
  assert.throws(()=>nativeRecoveryBuildPurpose('arbitrary'));assert.equal(fs.existsSync(f.out),false);
});
test('ready archive requires the actual singleton and complete owning compiled authority',()=>{
  const root='/owned/recovery',names=['packages/core/dist/state/platform.js','packages/core/dist/keystore.js','packages/core/dist/api/client.js','packages/core/dist/chain/registry.js',
    'packages/core/dist/swaps/basicswap/protocol-bridge-host.js','packages/core/dist/swaps/basicswap/settlement-restore.js','packages/wasm/dist/index.js',
    'packages/extension/src/popup/singletons.ts','packages/extension/src/popup/protocol-owner.tsx','packages/extension/src/recovery/native-settlement-restore.ts'];
  const modules=new Set(names.map(name=>join(root,name)));admitNativeRecoveryCoreIdentity(modules,root,'ready-archive');
  for(const name of names){const missing=new Set(modules);missing.delete(join(root,name));assert.throws(()=>admitNativeRecoveryCoreIdentity(missing,root,'ready-archive'));}
  assert.throws(()=>admitNativeRecoveryCoreIdentity(new Set([...modules,'/foreign/packages/core/dist/keystore.js']),root,'ready-archive'));
});


test('ordinary WOW purpose is literal and requires its own complete compiled owner', t => {
  const f = fixture(t), selected = admitNativeRecoveryBuild([...f.args,'--purpose','wow-ordinary-ledger'], {});
  assert.equal(selected.purpose, 'wow-ordinary-ledger');
  assert.equal(nativeRecoveryBuildPurpose(selected.purpose).entry, 'packages/e2e/fixtures/wow-ordinary-ledger.ts');
  assert.throws(() => admitNativeRecoveryBuild([...f.args,'--purpose','wow'], {}));
  const root = '/owned/c1', names = ['packages/core/dist/state/platform.js','packages/wasm/dist/index.js',
    'packages/core/dist/payments/wow-spend-ledger.js','packages/core/dist/payments/wow-spend-ledger-qualification.js',
    'packages/core/dist/keystore.js','packages/core/dist/api/client.js','packages/core/dist/chain/registry.js'];
  const modules = new Set(names.map(path => join(root,path))); admitNativeRecoveryCoreIdentity(modules, root, selected.purpose);
  for (const path of names) { const changed = new Set(modules); changed.delete(join(root,path)); assert.throws(() => admitNativeRecoveryCoreIdentity(changed, root, selected.purpose)); }
});
test('synthetic ordinary Send purpose requires its fixed bridge and real popup owners', t => {
  const f = fixture(t), selected = admitNativeRecoveryBuild([...f.args,'--purpose','wow-ordinary-send'], {});
  assert.equal(nativeRecoveryBuildPurpose(selected.purpose).entry, 'packages/e2e/fixtures/wow-ordinary-send.ts');
  const root = '/owned/send', names = ['packages/core/dist/state/platform.js','packages/wasm/dist/index.js',
    'packages/core/dist/payments/wow-spend-ledger.js','packages/core/dist/payments/wow-spend-ledger-qualification.js',
    'packages/core/dist/keystore.js','packages/core/dist/api/client.js','packages/core/dist/chain/registry.js',
    'packages/e2e/fixtures/wow-ordinary-send-bridge.tsx',
    'packages/extension/src/popup/send-handler.ts','packages/extension/src/popup/ordinary-wow-enrollment.ts',
    'packages/extension/src/popup/operation-auth.ts','packages/extension/src/popup/singletons.ts'];
  const modules = new Set(names.map(path => join(root,path))); admitNativeRecoveryCoreIdentity(modules, root, selected.purpose);
  for (const path of names) { const changed = new Set(modules); changed.delete(join(root,path)); assert.throws(() => admitNativeRecoveryCoreIdentity(changed, root, selected.purpose)); }
});
test('ordinary WOW feature preflight refuses default and malformed WASM without initialization', () => {
  assert.throws(() => admitWowLedgerFeatureArtifact(new Uint8Array([0,97,115,109,1,0,0,0])));
  assert.throws(() => admitWowLedgerFeatureArtifact(new Uint8Array([1,2,3])));
  // Inert four-function module validates only the build ABI guard, never native behavior.
  const names = ['prepare_wallet_wow_spend','validate_wallet_wow_spend_preparation','sign_wallet_wow_spend_exact','validate_wallet_wow_spend_signed'];
  const encoded = names.flatMap(name => [name.length,...Buffer.from(name),0,0]);
  const length = n => { const out=[]; do { let byte=n&127;n>>>=7;if(n)byte|=128;out.push(byte); } while(n);return out; };
  const bytes = new Uint8Array([0,97,115,109,1,0,0,0,1,4,1,0x60,0,0,3,2,1,0,7,...length(1+encoded.length),4,...encoded,10,4,1,2,0,0x0b]);
  assert.equal(admitWowLedgerFeatureArtifact(bytes), undefined);
});


test('actual dedicated loader binds only its own compiled qualification module in a real source-only Vite closure', async t => {
  const ts = (await import('typescript')).default, { build } = await import('vite');
  const root = resolve('.'), source = fs.readFileSync(join(root,'packages/extension/scripts/build-native-settlement-recovery.ts'),'utf8');
  const ast = ts.createSourceFile('builder.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  let object;
  const walk = node => {
    if (ts.isObjectLiteralExpression(node) && node.properties.some(p=>ts.isPropertyAssignment(p)&&p.name.getText(ast)==='name'&&ts.isStringLiteral(p.initializer)&&p.initializer.text==='native-recovery-fixed-wallet')) {
      assert.equal(object,undefined,'diagnostic extraction must select one actual source-owned loader');object=node;
    }
    ts.forEachChild(node,walk);
  };walk(ast);assert.ok(object);
  const methods=object.properties.filter(p=>ts.isMethodDeclaration(p)&&['resolveId','load'].includes(p.name.getText(ast)));
  assert.ok(methods.some(p=>p.name.getText(ast)==='load')&&methods.some(p=>p.name.getText(ast)==='resolveId'));
  const body=ts.transpileModule('const hook = {'+methods.map(p=>p.getText(ast)).join(',')+'};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
  const qualificationPath=join(root,'packages/core/dist/payments/wow-spend-ledger-qualification.js');
  const walletJs=Buffer.from('export const wasm_bindgen = () => { throw new Error("Inert metadata-only glue"); };');
  const metadata={schema:1,sourceCommit:'1'.repeat(40),walletJavascript32:hash('inert glue'),walletWasm32:hash('inert module'),nativeAdmission32:hash('inert admission')};
  const { nativeSwapProductPlugin }=await tsImport(pathToFileURL(join(root,'packages/extension/native-swap-product-plugin.ts')).href,import.meta.url);
  for(const qualification of [null,metadata]){
    const inputs=new Map(),observed=new Map();
    // Only the actual two methods are extracted. The supplied metadata carries no native admission.
    const hook=new Function('qualification','qualificationPath','bridgePath','wowInstallPath','options','ROOT','walletJs','inputs','hash','read','resolve','dirname','join',body+';return hook;')(
      qualification,qualificationPath,join(root,'packages/core/dist/payments/wow-ordinary-send-qualification-bridge.js'),join(root,'packages/core/dist/payments/wow-spend-ledger-policy.js'),{purpose:'wow-ordinary-ledger'},root,walletJs,inputs,hash,path=>fs.readFileSync(path),resolve,(await import('node:path')).dirname,join);
    const result=await build({configFile:false,root,publicDir:false,envDir:fixture(t).root,logLevel:'silent',
      plugins:[nativeSwapProductPlugin(),{name:'c1-actual-loader-diagnostic',enforce:'pre',...hook,moduleParsed(info){observed.set(info.id,info.code);}}],
      build:{write:false,minify:false,rollupOptions:{input:join(root,'packages/e2e/fixtures/wow-ordinary-ledger.ts'),preserveEntrySignatures:'strict'}}});
    const outputs=Array.isArray(result)?result.flatMap(v=>v.output):result.output;
    assert.ok(outputs.some(row=>row.type==='chunk'&&row.isEntry&&row.exports.includes('createWowOrdinaryLedger')&&row.exports.includes('resumeWowOrdinaryLedger')));
    const selected=observed.get(qualificationPath);assert.equal(typeof selected,'string');
    const module=await import('data:text/javascript;base64,'+Buffer.from(selected).toString('base64'));
    assert.deepEqual(module.WOW_LEDGER_QUALIFICATION_BUILD,qualification);
    if(qualification){assert.equal(inputs.get(qualificationPath),hash(fs.readFileSync(qualificationPath)));assert.ok(Object.isFrozen(module.WOW_LEDGER_QUALIFICATION_BUILD));}
  }
});

test('the Send qualification loader binds the fixed bridge only in its dedicated source closure', async t => {
  const ts = (await import('typescript')).default, { build } = await import('vite');
  const root = resolve('.'), source = fs.readFileSync(join(root,'packages/extension/scripts/build-native-settlement-recovery.ts'),'utf8');
  const ast = ts.createSourceFile('builder.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  let object;
  const walk = node => {
    if (ts.isObjectLiteralExpression(node) && node.properties.some(p=>ts.isPropertyAssignment(p)&&p.name.getText(ast)==='name'&&ts.isStringLiteral(p.initializer)&&p.initializer.text==='native-recovery-fixed-wallet')) object=node;
    ts.forEachChild(node,walk);
  }; walk(ast); assert.ok(object);
  const methods=object.properties.filter(p=>ts.isMethodDeclaration(p)&&['resolveId','load'].includes(p.name.getText(ast)));
  const body=ts.transpileModule('const hook = {'+methods.map(p=>p.getText(ast)).join(',')+'};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
  const qualificationPath=join(root,'packages/core/dist/payments/wow-spend-ledger-qualification.js');
  const policyPath=join(root,'packages/core/dist/payments/wow-spend-ledger-policy.js');
  const originalPolicy=fs.readFileSync(policyPath,'utf8');
  const policyTree=ts.createSourceFile('policy.js',originalPolicy,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const policyDeclaration=policyTree.statements.flatMap(statement=>ts.isVariableStatement(statement)
    ? [...statement.declarationList.declarations].filter(declaration=>ts.isIdentifier(declaration.name)
      && declaration.name.text==='WOW_SPEND_LEDGER_INSTALLATION_ENABLED') : []);
  assert.equal(policyDeclaration.length,1,'The dedicated fixture selects the fixed installation constant');
  const initializer=policyDeclaration[0].initializer;
  assert.ok(initializer&&[ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword].includes(initializer.kind));
  const closedPolicy=Buffer.from(originalPolicy.slice(0,initializer.getStart(policyTree))+'false'+originalPolicy.slice(initializer.end));

  const bridgePath=join(root,'packages/core/dist/payments/wow-ordinary-send-qualification-bridge.js');
  const walletJs=Buffer.from('export const wasm_bindgen = () => { throw new Error("Inert metadata-only glue"); };');
  const metadata={schema:1,sourceCommit:'1'.repeat(40),walletJavascript32:hash('glue'),walletWasm32:hash('module'),nativeAdmission32:hash('admission')};
  const { nativeSwapProductPlugin }=await tsImport(pathToFileURL(join(root,'packages/extension/native-swap-product-plugin.ts')).href,import.meta.url);
  const inputs=new Map(), observed=new Map();
  const hook=new Function('qualification','qualificationPath','bridgePath','wowInstallPath','options','ROOT','walletJs','inputs','hash','read','resolve','dirname','join',body+';return hook;')(
    metadata,qualificationPath,bridgePath,join(root,'packages/core/dist/payments/wow-spend-ledger-policy.js'),{purpose:'wow-ordinary-send'},root,walletJs,inputs,hash,path=>path===policyPath?closedPolicy:fs.readFileSync(path),resolve,(await import('node:path')).dirname,join);
  const result=await build({configFile:false,root,publicDir:false,envDir:fixture(t).root,logLevel:'silent',esbuild:nativeRecoveryJsxOptions(),
    plugins:[nativeSwapProductPlugin(),{name:'send-actual-loader-diagnostic',enforce:'pre',...hook,moduleParsed(info){observed.set(info.id,info.code);}}],
    build:{write:false,minify:false,rollupOptions:{input:join(root,'packages/e2e/fixtures/wow-ordinary-send.ts'),preserveEntrySignatures:'strict'}}});
  const outputs=Array.isArray(result)?result.flatMap(v=>v.output):result.output;
  const modules=new Set(outputs.filter(v=>v.type==='chunk').flatMap(v=>Object.keys(v.modules)));
  admitNativeRecoveryCoreIdentity(modules,root,'wow-ordinary-send');
  assert.ok(observed.get(bridgePath)?.includes('wow-ordinary-send-bridge.tsx'));
  const fixturePath = join(root, 'packages/e2e/fixtures/wow-ordinary-send-bridge.tsx');
  const dialogPath = join(root, 'packages/extension/src/popup/operation-password-dialog.tsx');
  for (const path of [fixturePath, dialogPath]) assert.match(observed.get(path) ?? '', /preact\/jsx-runtime/, 'consumed TSX must use the Preact JSX runtime');
  for (const [path, code] of observed) if (path.startsWith(root + '/') && path.endsWith('.tsx'))
    assert.doesNotMatch(code, /\bReact\.createElement\s*\(/, 'the dedicated build must not depend on an unbound React global');
  assert.equal(inputs.get(bridgePath),hash(fs.readFileSync(bridgePath)));
  assert.equal(inputs.get(policyPath),hash(closedPolicy));
  assert.match(observed.get(policyPath) ?? '', /WOW_SPEND_LEDGER_INSTALLATION_ENABLED\s*=\s*true/);
  assert.match(closedPolicy.toString('utf8'), /WOW_SPEND_LEDGER_INSTALLATION_ENABLED\s*=\s*false/);
  assert.equal(fs.readFileSync(policyPath,'utf8'),originalPolicy,'The dedicated fixture preserves the actual source policy bytes');
  assert.ok(outputs.some(row=>row.type==='chunk'&&row.isEntry&&row.exports.includes('startSyntheticWowSend')));
  // Import the generated singleton chunk and its actual relative dependency graph.
  // A valid Rollup chunk split must not change this initialization property.
  const owner = outputs.find(row => row.type === 'chunk'
    && Object.keys(row.modules).includes(join(root, 'packages/extension/src/popup/singletons.ts')));
  assert.ok(owner, 'the popup singleton must appear in the generated graph');
  const graphDir = join(fixture(t).root, 'graph'); fs.mkdirSync(graphDir);
  fs.writeFileSync(join(graphDir, 'package.json'), '{"type":"module"}');
  for (const chunk of outputs.filter(row => row.type === 'chunk')) {
    const target = resolve(graphDir, chunk.fileName);
    assert.ok(target.startsWith(graphDir + sep));
    fs.mkdirSync(dirname(target), { recursive: true }); fs.writeFileSync(target, chunk.code);
  }
  const probe = `
    globalThis.chrome={storage:{local:{get(){},set(){},remove(){}},session:{get(){},set(){},remove(){}},onChanged:{addListener(){},removeListener(){}}},runtime:{id:'fictional'}};
    try { await import(process.argv[1]); process.stdout.write('initialized'); }
    catch(error) { const message=typeof error?.message==='string'?error.message:'';
      process.stdout.write(JSON.stringify({name:error instanceof ReferenceError?'ReferenceError':error instanceof TypeError?'TypeError':'other',
        beforeInitialization:message.includes('before initialization')})); process.exitCode=1; }
  `;
  const ownerUrl = pathToFileURL(resolve(graphDir, owner.fileName)).href;
  const initialized = spawnSync(process.execPath, ['--input-type=module','-e',probe,ownerUrl], { encoding:'utf8', timeout:15000, maxBuffer:4096 });
  assert.equal(initialized.status, 0, `modeled owner initialization refused: ${initialized.stdout}`);
  assert.equal(initialized.stdout, 'initialized');
});

test('private Created archive build has a distinct purpose and rejects unbound evidence before output',t=>{
  const f=fixture(t),wrong=join(f.root,'wrong.json');
  fs.writeFileSync(wrong,JSON.stringify({wallet:'bob',retainedLtcHistory:{}}));
  const modes=['private-alice-created-archive','private-alice-created-cold-verification'];
  const archive=nativeRecoveryBuildPurpose('ready-archive');
  for(const mode of modes){
    assert.equal(nativeRecoveryBuildPurpose(mode).entry,archive.entry);
    assert.notEqual(nativeRecoveryBuildPurpose(mode).kind,archive.kind);
    assert.throws(()=>admitNativeRecoveryBuild([...f.args,'--purpose',mode],{}));
    assert.throws(()=>admitNativeRecoveryBuild([...f.args,'--purpose',mode,'--alice-evidence',wrong],{}));
  }
  assert.notEqual(nativeRecoveryBuildPurpose(modes[0]).kind,nativeRecoveryBuildPurpose(modes[1]).kind);
  assert.throws(()=>admitNativeRecoveryBuild([...f.args,'--purpose','ready-archive','--alice-evidence',wrong],{}));
  assert.equal(admitNativeRecoveryBuild(f.args,{}).privateAliceEvidence,undefined);
  assert.equal(fs.existsSync(f.out),false);
});
