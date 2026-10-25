import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';
const { admitNativeRecoveryBuild, admitNativeRecoveryCoreIdentity, nativeRecoveryInventoryDigest, buildNativeSettlementRecovery, nativeRecoveryBuildFailure, nativeRecoveryBuildPurpose }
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

test('ready archive is the sole additive literal purpose while smoke stays default', t => {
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
