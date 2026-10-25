import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { admitNativeRecoverySmoke, assertNativeRecoverySmokeResult, runNativeRecoverySmoke, nativeRecoverySmokeFailure } from '../native-settlement-recovery-smoke.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');
const expected = Object.freeze({ extensionIdDigest32: hash('public-extension-id'), productWasmDigest32: hash('public-product'), walletWasmDigest32: hash('public-wallet') });
function result(phase) {
  return { schema: 1, kind: 'native-settlement-recovery-storage-smoke', phase, state: 'complete', ...expected,
    ...(phase === 'import' ? { initialApplicationStorageEmpty: true, localRoundTrip: true, sessionRoundTrip: true,
      idbTerminalRoundTrip: true, webLockExclusion: true }
      : { localCanaryPersisted: true, idbCanaryPersisted: true, sessionAreaEmpty: true, webLockAvailable: true }) };
}
function fixture(t) {
  const root = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'smirk-recovery-smoke-'));
  fs.chmodSync(root, 0o700); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const artifact = join(root, 'artifact'), caseDirectory = join(root, 'case'); fs.mkdirSync(artifact, { mode: 0o700 }); fs.mkdirSync(caseDirectory, { mode: 0o700 });
  const metadata = { schema: 1, kind: 'native-settlement-recovery-smoke-build', sourceCommit: 'a'.repeat(40), extensionDirectory: join(artifact, 'extension'),
    artifactDigest32: hash('public-artifact'), files: [], nativeAdmission: {}, product: { wasmSha256: expected.productWasmDigest32 },
    wallet: { javascriptDigest32: hash('public-js'), wasmDigest32: expected.walletWasmDigest32 }, tools: [], inputs: [], scope: 'inert unit fixture' };
  const bytes = JSON.stringify(metadata), build = join(artifact, 'build.json'); fs.writeFileSync(build, bytes);
  const out = join(caseDirectory, 'smoke.json'), args = ['--build', build, '--build-sha256', hash(bytes), '--case-directory', caseDirectory, '--out', out];
  return { root, caseDirectory, build, out, args };
}
test('both closed phase observations require their actual bound origin and artifact hashes', () => {
  for (const phase of ['import', 'verify']) {
    const checked = assertNativeRecoverySmokeResult(result(phase), phase, expected);
    assert.ok(Object.isFrozen(checked)); assert.equal(checked.phase, phase);
  }
});
test('unknown, partial, cross-phase and authority-bearing results refuse', () => {
  for (const phase of ['import', 'verify']) {
    const good = result(phase), firstCheck = phase === 'import' ? 'initialApplicationStorageEmpty' : 'localCanaryPersisted';
    const missing = { ...good }; delete missing[firstCheck];
    for (const bad of [null, [], missing, { ...good, [firstCheck]: false }, { ...good, financialAuthority: true },
      { ...good, phase: phase === 'import' ? 'verify' : 'import' }, { ...good, productWasmDigest32: hash('changed') },
      { ...good, walletWasmDigest32: 'bad' }, { ...good, extensionIdDigest32: hash('foreign-origin') }])
      assert.throws(() => assertNativeRecoverySmokeResult(bad, phase, expected));
  }
  assert.throws(() => assertNativeRecoverySmokeResult(result('import'), 'resume', expected));
});
test('accessor-bearing result is refused before executing its getter', () => {
  const value = result('import'); let invoked = false;
  Object.defineProperty(value, 'state', { get() { invoked = true; return 'complete'; } });
  assert.throws(() => assertNativeRecoverySmokeResult(value, 'import', expected)); assert.equal(invoked, false);
});
test('public smoke admission consumes no archive, wallet, browser or profile state', t => {
  const f = fixture(t), options = admitNativeRecoverySmoke(f.args, {});
  assert.ok(Object.isFrozen(options)); assert.equal(fs.existsSync(f.out), false);
  assert.deepEqual(fs.readdirSync(f.caseDirectory), []);
});
test('unknown or authority-bearing smoke CLI options refuse before filesystem access', () => {
  for (const args of [[], ['--archive', '/not-read'], ['--password', 'public-inert-canary'], ['--url', 'https://not-contacted.invalid']])
    assert.throws(() => admitNativeRecoverySmoke(args, {}));
});
test('occupied case, existing report, changed metadata and runtime overrides refuse', t => {
  const f = fixture(t);
  assert.throws(() => admitNativeRecoverySmoke(f.args, { PWDEBUG: '1' }));
  fs.writeFileSync(join(f.caseDirectory, 'occupied'), 'public');
  assert.throws(() => admitNativeRecoverySmoke(f.args, {})); fs.unlinkSync(join(f.caseDirectory, 'occupied'));
  fs.writeFileSync(f.out, 'retained'); assert.throws(() => admitNativeRecoverySmoke(f.args, {}));
  assert.equal(fs.readFileSync(f.out, 'utf8'), 'retained'); fs.unlinkSync(f.out);
  fs.appendFileSync(f.build, ' '); assert.throws(() => admitNativeRecoverySmoke(f.args, {}));
});
test('forged runner options cannot launch a browser or create a report', async t => {
  const f = fixture(t);
  await assert.rejects(runNativeRecoverySmoke({ build: f.build, caseDirectory: f.caseDirectory, out: f.out }), error => nativeRecoverySmokeFailure(error).kind === 'source-guard');
  assert.equal(fs.existsSync(f.out), false); assert.deepEqual(fs.readdirSync(f.caseDirectory), []);
});

test('smoke diagnostics reject spoofed stages, private codes and throwing error objects', () => {
  for (const error of [Object.assign(new Error('PRIVATE_CANARY'), { code: 'PRIVATE_CANARY' }),
    { name: 'RecoveryBrowserRefusal', stage: 'private-canary' },
    Object.create(null, { name: { get() { throw new Error('PRIVATE_CANARY'); } } }),
    new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('PRIVATE_CANARY'); } })]) {
    const failure = nativeRecoverySmokeFailure(error); assert.equal(failure.kind, 'unknown');
    assert.ok(!JSON.stringify(failure).includes('CANARY')); assert.ok(!JSON.stringify(failure).includes('canary'));
  }
  assert.equal(nativeRecoverySmokeFailure(Object.assign(new Error('PRIVATE_CANARY'), { code: 'EIO' })).cause, 'EIO');
});

test('an actual supervisor refusal retains its primary cause when the final receipt write fails', async t => {
  const f = fixture(t), options = admitNativeRecoverySmoke(f.args, {});
  // The inert fixture has no extension directory and cannot reach Chromium launch.
  t.mock.method(fs, 'writeFileSync', () => { throw Object.assign(new Error('PRIVATE_CANARY'), { code: 'EIO' }); });
  syncBuiltinESMExports(); t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await assert.rejects(runNativeRecoverySmoke(options), error => {
    const failure = nativeRecoverySmokeFailure(error);
    assert.equal(failure.details.primary.kind, 'browser-supervisor');
    assert.equal(failure.cause, failure.details.primary.cause);
    assert.equal(failure.details.reportWriteFailure.cause, 'EIO');
    assert.ok(Object.isFrozen(failure.details.retirementFailures));
    assert.ok(!JSON.stringify(failure).includes('PRIVATE_CANARY'));
    return true;
  });
  assert.equal(fs.existsSync(f.out), false); assert.deepEqual(fs.readdirSync(f.caseDirectory), []);
});
test('successful work cannot become a passed run when its actual private finalizer cannot write the receipt', async t => {
  const f = fixture(t), sourcePath = resolve('scripts/native-settlement-recovery-smoke.mjs');
  const source = fs.readFileSync(sourcePath, 'utf8');
  // Compile the actual private source helper; no body copy or product export is introduced.
  const compiled = await build({ stdin: { contents: source + '\nexport { finishNativeRecoverySmokeReport as privateFinish };\n',
    sourcefile: sourcePath, resolveDir: resolve('scripts'), loader: 'js' }, bundle: true, write: false, format: 'esm', platform: 'node',
    packages: 'external', plugins: [{ name: 'fixed-actual-supervisor', setup(plugin) {
      plugin.onResolve({ filter: /^\.\/lib\/native-settlement-recovery-browser\.mjs$/ }, () => ({
        path: pathToFileURL(resolve('scripts/lib/native-settlement-recovery-browser.mjs')).href, external: true }));
    } }] });
  const actual = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
  t.mock.method(fs, 'writeFileSync', () => { throw Object.assign(new Error('PRIVATE_CANARY'), { code: 'EIO' }); });
  syncBuiltinESMExports(); t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.throws(() => actual.privateFinish(f.out, { status: 'passed', scope: 'inert source helper test' }, undefined, []), error => {
    const failure = actual.nativeRecoverySmokeFailure(error);
    assert.equal(failure.details.primary, null);
    assert.equal(failure.details.reportWriteFailure.cause, 'EIO');
    assert.ok(!JSON.stringify(failure).includes('PRIVATE_CANARY')); return true;
  });
  assert.equal(fs.existsSync(f.out), false);
});
