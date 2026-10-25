/** Negative build admission and shared inventory properties; no simulated successful build. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, existsSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseNativeProductBuildArguments, assertNewNativeProductOutput, assertNoEffectiveCargoConfiguration, buildNativeSwapProduct, NativeProductBuildRefusal } from '../../../scripts/build-native-swap-product';
import { nativeCompileInputs } from '../../../native-swap-product-plugin';

const root = resolve(fileURLToPath(new URL('../../../../../', import.meta.url)));
const refusal = (error: unknown) => error instanceof NativeProductBuildRefusal;
function temporary() { return realpathSync(mkdtempSync(join(tmpdir(), 'smirk-product-build-guard-'))); }
const args = (out: string) => ['--out', out, '--cargo', '/unavailable/cargo', '--wasm-bindgen', '/unavailable/wasm-bindgen', '--target-dir', '/unavailable/target', '--prior-product', '/unavailable/prior.wasm'];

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
