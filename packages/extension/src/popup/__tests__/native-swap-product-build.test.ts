/** Negative build admission and shared inventory properties; no simulated successful build. */
import { test } from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import ts from 'typescript';
import { assertNativeProductExports, nativeProductExportRefusalCause } from '../native-swap-product-policy';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, existsSync, symlinkSync, rmSync, linkSync, lstatSync, readFileSync, chmodSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseNativeProductBuildArguments, nativeProductRemapFlags, assertNewNativeProductOutput, assertNoEffectiveCargoConfiguration, buildNativeSwapProduct, readNativeCargoOutput, NativeProductBuildRefusal } from '../../../scripts/build-native-swap-product';
import { nativeCompileInputs } from '../../../native-swap-product-plugin';

const root = resolve(fileURLToPath(new URL('../../../../../', import.meta.url)));
const refusal = (error: unknown) => error instanceof NativeProductBuildRefusal;
function temporary() { return realpathSync(mkdtempSync(join(tmpdir(), 'smirk-product-build-guard-'))); }
const args = (out: string) => ['--out', out, '--cargo', '/unavailable/cargo', '--wasm-bindgen', '/unavailable/wasm-bindgen', '--target-dir', '/unavailable/target', '--prior-product', '/unavailable/prior.wasm'];

test('native compiler remap is fixed and refuses ambiguous roots', () => {
  const flags = nativeProductRemapFlags('/public checkout/source', '/owner/cargo', '/owner/rustup');
  assert.deepEqual(flags, ['--remap-path-prefix=/public checkout/source=/smirk', '--remap-path-prefix=/owner/cargo=/cargo', '--remap-path-prefix=/owner/rustup=/rustup']);
  for (const path of ['relative', '/owner/../other', '/owner/line\nbreak']) assert.throws(() => nativeProductRemapFlags(path, '/owner/cargo', '/owner/rustup'), refusal);
});

test('missing, unknown, repeated and relative options refuse before any build', () => {
  const full = args('/unavailable/new-output');
  for (let at = 0; at < full.length; at += 2) assert.throws(() => parseNativeProductBuildArguments(full.filter((_v, index) => index !== at && index !== at + 1)), refusal);
  for (const value of [[], [...full, '--activate', 'yes'], [...full, '--out', '/another-output'], ['--out'],
    full.map((value, at) => at === 1 ? './relative' : value)]) assert.throws(() => parseNativeProductBuildArguments(value), refusal);
});

test('actual CLI missing options does not execute tools or allocate its output', () => {
  const directory = temporary();
  try {
    const tool = join(directory, 'cargo'), marker = join(directory, 'tool-executed'), output = join(directory, 'output');
    // A negative sentinel, never a fake compiler success or build qualification.
    writeFileSync(tool, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)},'unexpected');process.exit(97);\n`, { mode: 0o700 });
    const script = join(root, 'packages/extension/scripts/build-native-swap-product.ts'); assert.ok(existsSync(script));
    const result = spawnSync(process.execPath, ['--import', 'tsx', script, '--out', output, '--cargo', tool],
      { cwd: root, timeout: 15000, maxBuffer: 128 * 1024, env: { PATH: process.env.PATH, LANG: 'C', LC_ALL: 'C' } });
    assert.equal(result.error, undefined); assert.equal(result.status, 2);
    assert.equal(existsSync(marker), false); assert.equal(existsSync(output), false);
    assert.equal(result.stdout.length, 0);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('stale output and symlink paths refuse before tool lookup or version work', async () => {
  const directory = temporary();
  try {
    const existing = join(directory, 'existing'); mkdirSync(existing); const sentinel = join(existing, 'sentinel'); writeFileSync(sentinel, 'retained');
    await assert.rejects(buildNativeSwapProduct(parseNativeProductBuildArguments(args(existing))), refusal);
    assert.ok(existsSync(sentinel));
    const dangling = join(directory, 'dangling'); symlinkSync(join(directory, 'absent'), dangling);
    assert.throws(() => assertNewNativeProductOutput(dangling), refusal);
    const parent = join(directory, 'parent'); symlinkSync(existing, parent);
    assert.throws(() => assertNewNativeProductOutput(join(parent, 'new-output')), refusal);
    assert.equal(existsSync(join(existing, 'new-output')), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('shared compile inventory retains Rust membership and ignored local verifier inputs', () => {
  const directory = temporary();
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: directory, env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    const file = (name: string, text = 'public source fixture') => { const path = join(directory, name); mkdirSync(resolve(path, '..'), { recursive: true }); writeFileSync(path, text); };
    for (const name of ['Cargo.toml', 'Cargo.lock', 'crates/example/Cargo.toml', 'crates/example/src/lib.rs',
      'crates/swap-core/verification/verify.c', 'crates/swap-core/verification/guards.patch',
      'crates/swap-core/verification/guards-manifest.json', 'crates/swap-core/verification/wasm-sysroot/stdio.h',
      'crates/swap-core/vendor/basicswap-secp256k1/SOURCE_MANIFEST.json', 'crates/secp256k1zkp/wasm-sysroot/string.h']) file(name);
    file('.gitignore', '*.h\n');
    const before = nativeCompileInputs(directory);
    for (const name of ['Cargo.lock', 'crates/example/src/lib.rs', 'crates/swap-core/verification/guards.patch',
      'crates/swap-core/verification/wasm-sysroot/stdio.h', 'crates/secp256k1zkp/wasm-sysroot/string.h']) assert.ok(before.includes(name));
    file('crates/example/src/additional.rs'); assert.ok(nativeCompileInputs(directory).includes('crates/example/src/additional.rs'));
    file('crates/swap-core/verification/additional.h'); assert.ok(nativeCompileInputs(directory).includes('crates/swap-core/verification/additional.h'));
    symlinkSync(join(directory, 'Cargo.toml'), join(directory, 'crates/example/src/symlink.rs'));
    assert.throws(() => nativeCompileInputs(directory));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});


test('effective ancestor and Cargo home configs refuse without requiring readable contents', () => {
  const directory = temporary();
  try {
    const workspace = join(directory, 'workspace', 'nested'), cargoHome = join(directory, 'cargo-home');
    mkdirSync(workspace, { recursive: true }); mkdirSync(cargoHome);
    assertNoEffectiveCargoConfiguration(workspace, cargoHome);
    const homeConfig = join(cargoHome, 'config.toml'); writeFileSync(homeConfig, 'unreadable config fixture', { mode: 0 });
    assert.throws(() => assertNoEffectiveCargoConfiguration(workspace, cargoHome), refusal); rmSync(homeConfig);
    const ancestorConfig = join(directory, 'workspace', '.cargo'); mkdirSync(ancestorConfig);
    const legacy = join(ancestorConfig, 'config'); writeFileSync(legacy, 'unreadable config fixture', { mode: 0 });
    assert.throws(() => assertNoEffectiveCargoConfiguration(workspace, cargoHome), refusal); rmSync(legacy);
    symlinkSync(join(directory, 'missing-config'), legacy);
    assert.throws(() => assertNoEffectiveCargoConfiguration(workspace, cargoHome), refusal);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('maker-taker product selection is explicit and cannot enable arbitrary Cargo features',()=>{
  const full=args('/unavailable/new-output');
  assert.equal(parseNativeProductBuildArguments(full).profile,'leader');
  assert.equal(parseNativeProductBuildArguments([...full,'--profile','maker-taker-f1']).profile,'maker-taker-f1');
  for(const value of ['browser-owned-follower','maker-taker-f1,all-features','funding',''])
    assert.throws(()=>parseNativeProductBuildArguments([...full,'--profile',value]),refusal);
});

function cargoFixture(directory: string) {
  const target = join(directory, 'target'), release = join(target, 'wasm32-unknown-unknown/release');
  mkdirSync(release, { recursive: true, mode: 0o700 });
  const path = join(release, 'swap_core.wasm');
  writeFileSync(path, Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]), { mode: 0o600 });
  return { target, path, release };
}
test('fixed Cargo hardlink output becomes a private stable snapshot without changing either alias', () => {
  const directory = temporary();
  try {
    const { target, path, release } = cargoFixture(directory), alias = join(release, 'alias.wasm');
    linkSync(path, alias); const before = lstatSync(path, { bigint: true });
    const bytes = readNativeCargoOutput(target), snapshot = join(directory, 'raw.wasm');
    writeFileSync(snapshot, bytes, { flag: 'wx', mode: 0o600 });
    assert.deepEqual(readFileSync(snapshot), readFileSync(alias));
    assert.equal(lstatSync(snapshot).nlink, 1); assert.equal(lstatSync(snapshot).mode & 0o777, 0o600);
    assert.notEqual(lstatSync(snapshot).ino, Number(before.ino));
    const after = lstatSync(path, { bigint: true });
    for (const key of ['dev', 'ino', 'size', 'mode', 'uid', 'nlink', 'mtimeNs', 'ctimeNs'] as const) assert.equal(after[key], before[key]);
    assert.equal(lstatSync(alias).nlink, 2);
    bytes.fill(255); assert.notDeepEqual(bytes, readFileSync(path));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('fixed Cargo reader refuses symlinks, shared writes, empty and oversized output', () => {
  for (const kind of ['symlink', 'shared-write', 'empty', 'oversize', 'directory']) {
    const directory = temporary();
    try {
      const { target, path } = cargoFixture(directory);
      if (kind === 'symlink') { const alias = join(directory, 'real'); linkSync(path, alias); rmSync(path); symlinkSync(alias, path); }
      if (kind === 'shared-write') chmodSync(path, 0o620);
      if (kind === 'empty') truncateSync(path, 0);
      if (kind === 'oversize') truncateSync(path, 16 * 1024 * 1024 + 1);
      if (kind === 'directory') { rmSync(path); mkdirSync(path); }
      assert.throws(() => readNativeCargoOutput(target), refusal);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }
});
test('a linked prior still refuses before compiler lookup or output allocation', async () => {
  const directory = temporary();
  try {
    const { target, path } = cargoFixture(directory); linkSync(path, join(directory, 'prior-alias'));
    const out = join(directory, 'output');
    const options = parseNativeProductBuildArguments(args(out));
    await assert.rejects(buildNativeSwapProduct({ ...options, target, prior: path }), refusal);
    assert.equal(existsSync(out), false); assert.equal(lstatSync(path).nlink, 2);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('Cargo output refuses unsafe ancestors and noncanonical target selection', () => {
  const directory = temporary();
  try {
    const { target, release } = cargoFixture(directory);
    assert.throws(() => readNativeCargoOutput(target + '/..'), refusal);
    chmodSync(release, 0o720);
    assert.throws(() => readNativeCargoOutput(target), refusal);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('Cargo descriptor retirement is attempted after early EOF, growth, and read failure', () => {
  const directory = temporary(), originalRead = fs.readSync, originalClose = fs.closeSync;
  try {
    const { target } = cargoFixture(directory);
    for (const kind of ['eof', 'growth', 'read-failure']) {
      let closes = 0;
      fs.readSync = ((fd: number, buffer: Uint8Array, offset: number, length: number, position: number) => {
        if (kind === 'read-failure') throw undefined;
        if (kind === 'eof') return 0;
        if (length === 1 && position === 8) return 1;
        return originalRead(fd, buffer, offset, length, position);
      }) as typeof fs.readSync;
      fs.closeSync = fd => { closes++; return originalClose(fd); };
      syncBuiltinESMExports();
      assert.throws(() => readNativeCargoOutput(target), refusal);
      assert.equal(closes, 1);
    }
  } finally {
    fs.readSync = originalRead; fs.closeSync = originalClose; syncBuiltinESMExports();
    rmSync(directory, { recursive: true, force: true });
  }
});
test('a descriptor close failure cannot be reported as a successful snapshot', () => {
  const directory = temporary(), originalClose = fs.closeSync;
  try {
    const { target } = cargoFixture(directory); let closes = 0;
    fs.closeSync = fd => { closes++; originalClose(fd); throw undefined; }; syncBuiltinESMExports();
    assert.throws(() => readNativeCargoOutput(target), refusal); assert.equal(closes, 1);
  } finally { fs.closeSync = originalClose; syncBuiltinESMExports(); rmSync(directory, { recursive: true, force: true }); }
});

test('failed Cargo reads and descriptor retirement wipe the actual allocated buffer', () => {
  const directory = temporary(), originalRead = fs.readSync, originalClose = fs.closeSync;
  try {
    const { target } = cargoFixture(directory);
    for (const kind of ['eof', 'read', 'close']) {
      let captured: Uint8Array | undefined, closes = 0;
      fs.readSync = ((fd: number, buffer: Uint8Array, offset: number, length: number, position: number) => {
        if (position === 0) {
          captured = buffer; buffer.fill(123);
          if (kind === 'eof') return 0;
          if (kind === 'read') throw undefined;
        }
        return originalRead(fd, buffer, offset, length, position);
      }) as typeof fs.readSync;
      fs.closeSync = fd => { closes++; originalClose(fd); if (kind === 'close') throw undefined; };
      syncBuiltinESMExports();
      assert.throws(() => readNativeCargoOutput(target), refusal);
      assert.ok(captured); assert.ok(captured.every(value => value === 0)); assert.equal(closes, 1);
    }
  } finally {
    fs.readSync = originalRead; fs.closeSync = originalClose; syncBuiltinESMExports();
    rmSync(directory, { recursive: true, force: true });
  }
});
test('Cargo diagnostics retain genuine unsafe-path and actual missing-file causes', () => {
  const directory = temporary();
  try {
    const { target, release, path } = cargoFixture(directory);
    rmSync(path);
    assert.throws(() => readNativeCargoOutput(target), error => refusal(error) && /ENOENT/.test((error as Error).message));
    writeFileSync(path, Buffer.from([0, 97, 115, 109]), { mode: 0o600 });
    chmodSync(release, 0o720);
    assert.throws(() => readNativeCargoOutput(target), error => refusal(error) && /path.*unsafe/i.test((error as Error).message));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('hostile Cargo failures cannot evaluate getters, interrupt closure, or promote the close cause', () => {
  const directory = temporary(), originalRead = fs.readSync, originalClose = fs.closeSync;
  try {
    const { target } = cargoFixture(directory);
    let getters = 0;
    const getterFailure = Object.defineProperty({}, 'code', { get() { getters++; throw new Error('PRIVATE_CANARY'); } });
    for (const kind of ['getter', 'proxy']) {
      let closes = 0, reflectedAfterClose = false;
      const primary = kind === 'getter' ? getterFailure : new Proxy({}, {
        getOwnPropertyDescriptor() { reflectedAfterClose = closes === 1; throw undefined; },
        get() { getters++; throw undefined; }, getPrototypeOf() { getters++; throw undefined; },
      });
      fs.readSync = (() => { throw primary; }) as typeof fs.readSync;
      fs.closeSync = fd => { closes++; originalClose(fd); throw { code: 'EIO' }; };
      syncBuiltinESMExports();
      assert.throws(() => readNativeCargoOutput(target), error => {
        assert.ok(refusal(error)); const message = (error as Error).message;
        assert.match(message, /read.*unknown/i); assert.match(message, /close.*EIO/i);
        assert.equal(message.includes('PRIVATE_CANARY'), false); return true;
      });
      assert.equal(closes, 1); assert.equal(getters, 0);
      if (kind === 'proxy') assert.equal(reflectedAfterClose, true);
    }
  } finally {
    fs.readSync = originalRead; fs.closeSync = originalClose; syncBuiltinESMExports();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('actual producer cause formatter preserves genuine policy cause before inspecting mutable Error fields', () => {
  const source = readFileSync(join(root, 'packages/extension/scripts/build-native-swap-product.ts'), 'utf8');
  const tree = ts.createSourceFile('producer.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'staticCause');
  assert.ok(declaration);
  const compiled = ts.transpileModule(declaration.getText(tree) + '\nreturn staticCause;', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const formatter = new Function('nativeProductExportRefusalCause', 'NativeProductBuildRefusal', 'WebAssembly', compiled)(nativeProductExportRefusalCause, NativeProductBuildRefusal, WebAssembly) as (error: unknown) => string;
  let caught: unknown;
  try { assertNativeProductExports([]); } catch (error) { caught = error; }
  const expected = nativeProductExportRefusalCause(caught); assert.ok(expected);
  let reads = 0;
  for (const key of ['message', 'code']) Object.defineProperty(caught, key, { get() { reads++; throw undefined; } });
  assert.equal(formatter(caught), expected); assert.equal(reads, 0);
  assert.notEqual(formatter(new Error(expected)), expected);
});


test('reverse producer selects only its exact separately reviewed combined profile',()=>{
 const full=args('/unavailable/new-reverse-output');
 assert.equal(parseNativeProductBuildArguments([...full,'--profile','reverse-settlement']).profile,'reverse-settlement');
 assert.equal(parseNativeProductBuildArguments([...full,'--profile','follower-recovery']).profile,'follower-recovery');
 for(const profile of ['reverse','reverse-settlement,fixtures','follower-recovery,browser-owned-reverse'])assert.throws(()=>parseNativeProductBuildArguments([...full,'--profile',profile]),refusal);
});
