/** Fixed, fundless product/fixture builds. Admission is emitted only after actual closed-export checks. */
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { lstatSync, realpathSync, readFileSync, existsSync, openSync, readSync, fstatSync, closeSync, constants, type BigIntStats } from 'node:fs';
import { mkdir, writeFile, readdir, rename } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { constants as osConstants } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nativeCompileInputs, readNativeProductAdmission } from '../native-swap-product-plugin';
import { assertNativeProductExports, nativeProductExportRefusalCause, FOLLOWER_PRODUCT_SELECTOR, FOLLOWER_RECOVERY_PRODUCT_SELECTOR, REVERSE_PRODUCT_SELECTOR } from '../src/popup/native-swap-product-policy';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUST = '1.97.1', BINDINGS = '0.2.121';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const nativeBuildCauses = new WeakMap<object, string>();
export class NativeProductBuildRefusal extends Error {
  constructor(cause: string) { super(cause); nativeBuildCauses.set(this, cause); }
}
function requireThat(value: unknown, cause: string): asserts value { if (!value) throw new NativeProductBuildRefusal(cause); }
export interface NativeProductBuildOptions {
  readonly out: string; readonly cargo: string; readonly bindgen: string; readonly target: string; readonly prior: string; readonly profile: 'leader'|'maker-taker-f1'|'follower-recovery'|'reverse-settlement';
}
const flags = ['--out', '--cargo', '--wasm-bindgen', '--target-dir', '--prior-product'] as const;
export function parseNativeProductBuildArguments(args: readonly string[]): NativeProductBuildOptions {
  const options = new Map<string, string>();
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at], value = args[at + 1];
    requireThat(flag && (flag==='--profile'||flags.some(name => name === flag)) && !options.has(flag) && value && !value.startsWith('--'), 'Unknown, repeated or incomplete native product build option.');
    if(flag==='--profile')requireThat(value==='leader'||value==='maker-taker-f1'||value==='follower-recovery'||value==='reverse-settlement','Native product profile is not admitted.');
    else requireThat(isAbsolute(value) && resolve(value) === value, 'Native product build paths must be absolute and canonical.');
    options.set(flag, value);
  }
  requireThat(flags.every(flag => options.has(flag)), 'All native product build options are required before any build.');
  return Object.freeze({ out: options.get('--out')!, cargo: options.get('--cargo')!, bindgen: options.get('--wasm-bindgen')!,
    target: options.get('--target-dir')!, prior: options.get('--prior-product')!, profile:(options.get('--profile')??'leader') as 'leader'|'maker-taker-f1'|'follower-recovery'|'reverse-settlement' });
}
function safeAncestors(path: string): void {
  for (let part = path; ; part = dirname(part)) {
    const info = lstatSync(part);
    requireThat(!info.isSymbolicLink() && [0, process.getuid?.()].includes(info.uid)
      && (!(info.mode & 0o022) || ['/tmp', '/private/tmp'].includes(part) && info.uid === 0 && (info.mode & 0o1000)), 'Native product build path is unsafe.');
    if (dirname(part) === part) break;
  }
}
export function assertNewNativeProductOutput(path: string): void {
  requireThat(isAbsolute(path) && resolve(path) === path, 'Native product output requires an absolute canonical path.');
  requireThat(!existsSync(path), 'Native product output already exists; a new directory is required.');
  // A dangling symlink also occupies the output, although existsSync reports false.
  try { lstatSync(path); throw new NativeProductBuildRefusal('Native product output already exists; a new directory is required.'); }
  catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
  safeAncestors(dirname(path)); requireThat(lstatSync(dirname(path)).isDirectory(), 'Native product output parent is not a directory.');
}
function read(path: string, maximum: number, singleLink = true): Buffer {
  safeAncestors(path); const before = lstatSync(path);
  requireThat(before.isFile() && (!singleLink || before.nlink === 1) && before.size > 0 && before.size <= maximum, 'Native product build input is absent, linked or exceeds its bound.');
  const bytes = readFileSync(path), after = lstatSync(path);
  requireThat(bytes.length === before.size && before.dev === after.dev && before.ino === after.ino
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'Native product build input changed while reading.');
  return bytes;
}
const cargoOutputFailures = new WeakMap<object, Readonly<{ primaryCaught: boolean; primary: unknown; closeCaught: boolean; close: unknown }>>();
function cargoReadRefusal(cause: string): never { throw new NativeProductBuildRefusal(cause); }
function cargoFailureCause(error: unknown): string | undefined {
  if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return undefined;
  const known = nativeBuildCauses.get(error);
  if (known !== undefined) return known;
  // Inspect only an own data descriptor after closing the FD; never evaluate error getters.
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, 'code');
    const code: unknown = descriptor && 'value' in descriptor ? descriptor.value : undefined;
    if (typeof code === 'string' && Object.hasOwn(osConstants.errno, code)) return 'Filesystem error ' + code + '.';
  } catch { /* Unknown failures retain their private original value. */ }
  return undefined;
}
function sameCargoFile(a: BigIntStats, b: BigIntStats): boolean {
  return (['dev', 'ino', 'size', 'mode', 'uid', 'nlink', 'mtimeNs', 'ctimeNs'] as const).every(key => a[key] === b[key]);
}
/** Only the fixed fresh Cargo output permits hardlinks. The returned bytes own no Cargo aliases. */
export function readNativeCargoOutput(target: string, name: 'swap_core' | 'smirk_wasm' = 'swap_core'): Buffer {
  let fd: number | undefined, bytes: Buffer | undefined;
  let primaryCaught = false, primary: unknown, closeCaught = false, close: unknown;
  try {
    if (!isAbsolute(target) || resolve(target) !== target) cargoReadRefusal('Cargo output target is not canonical.');
    safeAncestors(target);
    if (!lstatSync(target).isDirectory()) cargoReadRefusal('Cargo output target is not a directory.');
    if (name !== 'swap_core' && name !== 'smirk_wasm') cargoReadRefusal('Cargo output name is not admitted.');
    const path = join(target, 'wasm32-unknown-unknown/release', name + '.wasm');
    safeAncestors(path);
    const before = lstatSync(path, { bigint: true });
    if (!before.isFile() || before.uid !== BigInt(process.getuid!()) || (before.mode & 0o022n)
      || before.nlink < 1n || before.size <= 0n || before.size > 16n * 1024n * 1024n)
      cargoReadRefusal('Cargo output is not an owned safe bounded regular file.');
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!sameCargoFile(before, fstatSync(fd, { bigint: true }))) cargoReadRefusal('Cargo output changed before reading.');
    bytes = Buffer.alloc(Number(before.size));
    let at = 0;
    while (at < bytes.length) {
      const count = readSync(fd, bytes, at, bytes.length - at, at);
      if (!count) cargoReadRefusal('Cargo output ended before its recorded size.');
      at += count;
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, at) !== 0) cargoReadRefusal('Cargo output exceeds its recorded size.');
    if (!sameCargoFile(before, fstatSync(fd, { bigint: true })) || !sameCargoFile(before, lstatSync(path, { bigint: true })))
      cargoReadRefusal('Cargo output changed while reading.');
  } catch (error) { primaryCaught = true; primary = error; }
  // Retire the actual FD even when the caught value cannot safely be inspected.
  if (fd !== undefined) try { closeSync(fd); } catch (error) { closeCaught = true; close = error; }
  if (primaryCaught || closeCaught) {
    bytes?.fill(0);
    const error = new NativeProductBuildRefusal((primaryCaught ? cargoFailureCause(primary) ?? 'Cargo output read failed with an unknown cause.' : 'Cargo output read completed.')
      + (closeCaught ? ' Cargo output descriptor close failed: ' + (cargoFailureCause(close) ?? 'unknown cause.') : ''));
    cargoOutputFailures.set(error, Object.freeze({ primaryCaught, primary, closeCaught, close }));
    throw error;
  }
  return bytes!;
}
function capture() { return nativeCompileInputs(ROOT).map(path => ({ path, sha256: digest(read(resolve(ROOT, path), 16 * 1024 * 1024)) })); }
function tool(path: string) {
  requireThat(isAbsolute(path) && resolve(path) === path, 'Build tool path must be absolute and canonical.');
  const resolved = realpathSync(path); safeAncestors(resolved); const info = lstatSync(resolved);
  requireThat(info.isFile() && Boolean(info.mode & 0o111), 'Build tool is not executable.');
  // System compiler dispatchers may have multiple hardlinks; their bytes are pinned before and after.
  return { path, resolved, sha256: digest(read(resolved, 256 * 1024 * 1024, false)) };
}
/** Refuse effective Cargo override files without opening potentially credential-bearing content. */
export function assertNoEffectiveCargoConfiguration(root: string, cargoHome: string): readonly string[] {
  requireThat([root, cargoHome].every(path => isAbsolute(path) && resolve(path) === path), 'Cargo configuration roots must be absolute and canonical.');
  const checked = new Set<string>([join(cargoHome, 'config'), join(cargoHome, 'config.toml')]);
  for (let part = root; ; part = dirname(part)) {
    checked.add(join(part, '.cargo/config')); checked.add(join(part, '.cargo/config.toml'));
    if (dirname(part) === part) break;
  }
  for (const path of checked) {
    try { lstatSync(path); throw new NativeProductBuildRefusal('Effective Cargo configuration override is not admitted: ' + path); }
    catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
  }
  return Object.freeze([...checked].sort());
}
export function nativeProductRemapFlags(root: string, cargoHome: string, rustupHome: string): string[] {
  for (const path of [root, cargoHome, rustupHome]) requireThat(isAbsolute(path) && resolve(path) === path && !/[\x00-\x1f\x7f]/.test(path), 'Native remap roots must be canonical paths.');
  return [`--remap-path-prefix=${root}=/smirk`, `--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${rustupHome}=/rustup`];
}
function fixedEnvironment(target: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C', LC_ALL: 'C',
    CARGO_TARGET_DIR: target, CARGO_NET_OFFLINE: 'true', CARGO_TERM_COLOR: 'never', RUSTUP_AUTO_INSTALL: '0' };
  for (const name of ['CARGO_HOME', 'RUSTUP_HOME', 'TMPDIR']) if (process.env[name]) env[name] = process.env[name];
  return env;
}
function commandPath(name: string, env: NodeJS.ProcessEnv): string {
  requireThat(/^[A-Za-z0-9_./+-]+$/.test(name), 'Build compiler names cannot contain flags or shell expressions.');
  return isAbsolute(name) ? name : execFileSync('which', [name], { env, timeout: 5000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();
}
interface Step { name: string; argv: readonly string[]; exitCode: number; elapsedMs: number; log: { path: string; sha256: string; bytes: number } }
function staticCause(error: unknown): string {
  const policy = nativeProductExportRefusalCause(error);
  if (policy !== undefined) return policy;
  if (error instanceof NativeProductBuildRefusal) return error.message;
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') return error.code;
  return error instanceof WebAssembly.CompileError ? 'WebAssembly validation failed.' : 'Native product build input or execution failed.';
}
async function execute(out: string, name: string, executable: string, args: readonly string[], env: NodeJS.ProcessEnv, timeout: number): Promise<{ step: Step; stdout: Buffer }> {
  const started = performance.now(), chunks: Buffer[] = [], stdout: Buffer[] = []; let bytes = 0, refusal: string | undefined;
  const child = spawn(executable, [...args], { cwd: ROOT, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const stop = () => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (staticCause(error) !== 'ESRCH') refusal ??= staticCause(error); } } };
  const append = (data: Buffer, output: boolean) => {
    bytes += data.length;
    if (bytes > 16 * 1024 * 1024) { refusal = 'Build subprocess output exceeds its bound.'; stop(); return; }
    chunks.push(data); if (output) stdout.push(data);
  };
  child.stdout.on('data', data => append(data, true)); child.stderr.on('data', data => append(data, false));
  child.on('error', error => { refusal = staticCause(error); });
  const timer = setTimeout(() => { refusal = 'Build subprocess exceeded its deadline.'; stop(); }, timeout);
  let status: number;
  try { status = await new Promise<number>(yes => child.once('close', code => yes(code ?? -1))); }
  finally { clearTimeout(timer); }
  const log = Buffer.concat(chunks), path = join(out, name + '.log');
  await writeFile(path, log, { flag: 'wx', mode: 0o600 });
  requireThat(!refusal && status === 0, refusal ?? `Build ${name} exited with status ${status}.`);
  return { step: { name, argv: [executable, ...args], exitCode: status, elapsedMs: Math.floor(performance.now() - started),
    log: { path, sha256: digest(log), bytes: log.length } }, stdout: Buffer.concat(stdout) };
}
export async function buildNativeSwapProduct(options: NativeProductBuildOptions): Promise<void> {
  requireThat(options.profile==='leader'||options.profile==='maker-taker-f1'||options.profile==='follower-recovery'||options.profile==='reverse-settlement','Native product profile is not admitted.');
  const reverse=options.profile==='reverse-settlement',recovery=options.profile==='follower-recovery'||reverse,follower=options.profile!=='leader';
  const productSelector=reverse?REVERSE_PRODUCT_SELECTOR:recovery?FOLLOWER_RECOVERY_PRODUCT_SELECTOR:follower?FOLLOWER_PRODUCT_SELECTOR:'browser-funded-leader';
  const fixtureSelector=reverse?'browser-funded-leader-fixtures,browser-owned-follower-fixtures,browser-owned-follower-recovery,browser-owned-reverse':recovery?'browser-funded-leader-fixtures,browser-owned-follower-fixtures,browser-owned-follower-recovery':follower?'browser-funded-leader-fixtures,browser-owned-follower-fixtures':'browser-funded-leader-fixtures';
  const productFlag=reverse?'--reverse-product':recovery?'--recovery-product':follower?'--f1-product':'--product',fixtureFlag=reverse?'--reverse-fixture':recovery?'--recovery-fixture':follower?'--f1-fixture':'--fixture';

  requireThat(['darwin', 'linux'].includes(process.platform), 'Native product producer supports reviewed Darwin and Linux build hosts only.');
  for (const name of ['RUSTFLAGS', 'CARGO_ENCODED_RUSTFLAGS', 'RUSTC_WRAPPER', 'RUSTC_WORKSPACE_WRAPPER']) requireThat(!process.env[name], 'Native compiler overrides are not admitted.');
  assertNewNativeProductOutput(options.out); safeAncestors(options.target);
  requireThat(lstatSync(options.target).isDirectory(), 'Explicit Cargo target directory is unavailable.');
  read(options.prior, 16 * 1024 * 1024);
  const env = fixedEnvironment(options.target);
  requireThat(env.HOME && isAbsolute(env.HOME) && resolve(env.HOME) === env.HOME, 'A canonical existing home is required for fixed toolchain selection.');
  safeAncestors(env.HOME); requireThat(lstatSync(env.HOME).isDirectory(), 'Fixed toolchain home is not a directory.');
  const cargoHome = env.CARGO_HOME ?? join(env.HOME, '.cargo');
  const rustupHome = env.RUSTUP_HOME ?? join(env.HOME, '.rustup');
  const remapFlags = nativeProductRemapFlags(ROOT, cargoHome, rustupHome);
  env.CARGO_ENCODED_RUSTFLAGS = remapFlags.join('\x1f');
  const checkedConfigs = assertNoEffectiveCargoConfiguration(ROOT, cargoHome);
  const cargoDispatcher = tool(options.cargo), rustup = tool(commandPath('rustup', env)), bindgen = tool(options.bindgen);
  requireThat(process.env.CC_wasm32_unknown_unknown && process.env.AR_wasm32_unknown_unknown, 'Explicit WASM C compiler and LLVM archiver are required.');
  const cc = tool(commandPath(process.env.CC_wasm32_unknown_unknown, env)), ar = tool(commandPath(process.env.AR_wasm32_unknown_unknown, env));
  env.CC_wasm32_unknown_unknown = cc.path; env.AR_wasm32_unknown_unknown = ar.path;
  // No ambient credential, wrapper, compiler, target or feature overrides are inherited.
  await mkdir(options.out, { mode: 0o700 });
  const steps: Step[] = [];
  const run = async (name: string, executable: string, args: readonly string[], timeout = 600000) => {
    const result = await execute(options.out, name, executable, args, env, timeout); steps.push(result.step); return result.stdout;
  };
  const selectedCargo = (await run('selected-cargo', rustup.path, ['which', '--toolchain', RUST, 'cargo'], 15000)).toString('utf8').trim();
  const selectedRustc = (await run('selected-rustc', rustup.path, ['which', '--toolchain', RUST, 'rustc'], 15000)).toString('utf8').trim();
  const cargo = tool(selectedCargo), rustc = tool(selectedRustc);
  requireThat(cargo.resolved !== rustup.resolved && rustc.resolved !== rustup.resolved,
    'Selected Cargo/compiler must be actual toolchain executables, not dispatchers.');
  env.RUSTC = rustc.resolved;
  const versions = {
    cargoDispatcher: (await run('cargo-dispatcher-version', cargoDispatcher.path, ['+' + RUST, '--version', '--verbose'], 15000)).toString('utf8'),
    rustup: (await run('rustup-version', rustup.path, ['--version'], 15000)).toString('utf8'),
    cargo: (await run('cargo-version', cargo.resolved, ['--version', '--verbose'], 15000)).toString('utf8'),
    rustc: (await run('rustc-version', rustc.resolved, ['--version', '--verbose'], 15000)).toString('utf8'),
    bindings: (await run('bindings-version', bindgen.path, ['--version'], 15000)).toString('utf8'),
    cc: (await run('cc-version', cc.path, ['--version'], 15000)).toString('utf8'),
    ar: (await run('ar-version', ar.path, ['--version'], 15000)).toString('utf8'),
  };
  requireThat(/^cargo 1\.97\.1\b/.test(versions.cargo) && /^rustc 1\.97\.1\b/.test(versions.rustc)
    && /^cargo 1\.97\.1\b/.test(versions.cargoDispatcher) && versions.bindings.trim() === 'wasm-bindgen ' + BINDINGS,
    'Build tool versions differ from the reviewed Rust/bindings pair.');
  const gitEnv = { PATH: env.PATH, GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, env: gitEnv, timeout: 10000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = git('rev-parse', 'HEAD').toString('utf8').trim(); requireThat(/^[0-9a-f]{40}$/.test(commit), 'Native source commit is unavailable.');
  const checkoutState = () => ({ status: git('status', '--porcelain', '--untracked-files=all').toString('utf8'),
    indexClean: git('ls-files', '-v', '-z').toString('utf8').split('\0').filter(Boolean).every(row => row.startsWith('H ')) });
  const checkoutBefore = checkoutState();
  const before = capture(), sourcePath = join(options.out, 'source-before.json');
  const nativeGitState = () => {
    const names = before.map(row => row.path);
    const tracked = new Set(git('ls-files', '-z', '--', ...names).toString('utf8').split('\0').filter(Boolean));
    return { modifiedPaths: git('diff', '--no-ext-diff', '--name-only', '-z', 'HEAD', '--', ...names).toString('utf8').split('\0').filter(Boolean).sort(),
      untrackedPaths: names.filter(name => !tracked.has(name)).sort() };
  };
  const gitState = nativeGitState();
  await writeFile(sourcePath, JSON.stringify(before, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const artifacts: { mode: string; files: { path: string; sha256: string; bytes: number }[] }[] = [];
  const tools = [cargoDispatcher, rustup, cargo, rustc, bindgen, cc, ar], producerSources = ['packages/extension/scripts/build-native-swap-product.ts',
    'packages/extension/native-swap-product-plugin.ts', 'packages/extension/src/popup/native-swap-product-policy.ts', 'scripts/basicswap-funded-leader-wasm.mjs', 'crates/smirk-wasm/postprocess.mjs'];
  const producerBefore = producerSources.map(path => ({ path, sha256: digest(read(resolve(ROOT, path), 1024 * 1024)) }));
  await run('prior-export-guard', process.execPath, ['scripts/basicswap-funded-leader-wasm.mjs', '--prior-product', options.prior], 30000);
  for (const [mode, feature] of [['product', productSelector], ['fixture', fixtureSelector]] as const) {
    console.log(JSON.stringify({ phase: 'build', mode, feature, financialActivation: false }));
    await run(mode + '-build', cargo.resolved, ['build', '--release', '--locked', '--offline', '-p', 'swap-core', '--no-default-features', '--features', feature, '--target', 'wasm32-unknown-unknown']);
    const raw = join(options.out, mode + '.raw.wasm');
    await writeFile(raw, readNativeCargoOutput(options.target), { flag: 'wx', mode: 0o600 });
    const directory = join(options.out, mode);
    await run(mode + '-bindings', bindgen.path, ['--target', 'web', '--out-name', 'swap_core', '--out-dir', directory, raw], 60000);
    const names = await readdir(directory), expected = ['swap_core.js', 'swap_core_bg.wasm', 'swap_core.d.ts', 'swap_core_bg.wasm.d.ts'];
    requireThat(names.every(name => expected.includes(name)) && expected.every(name => names.includes(name)), 'Generated bindings contain unexpected or missing files.');
    artifacts.push({ mode, files: expected.map(name => { const path = join(directory, name), bytes = read(path, name.endsWith('.wasm') ? 16 * 1024 * 1024 : 512 * 1024); return { path, sha256: digest(bytes), bytes: bytes.length }; }) });
    if (mode === 'product') assertNativeProductExports(WebAssembly.Module.exports(new WebAssembly.Module(new Uint8Array(read(join(directory, 'swap_core_bg.wasm'), 16 * 1024 * 1024)).buffer)),productSelector);
    if (mode === 'product') await run('product-export-guard', process.execPath, ['scripts/basicswap-funded-leader-wasm.mjs', '--prior-product', options.prior,
      productFlag, join(directory, 'swap_core_bg.wasm')], 30000);
  }
  // Build the release wallet from this same clean source, toolchain and remap policy.
  await run('wallet-build', cargo.resolved, ['build', '--release', '--locked', '--offline', '-p', 'smirk-wasm', '--features', 'wallet-wow-spend-preparation', '--target', 'wasm32-unknown-unknown']);
  const walletRaw = join(options.out, 'wallet.raw.wasm');
  await writeFile(walletRaw, readNativeCargoOutput(options.target, 'smirk_wasm'), { flag: 'wx', mode: 0o600 });
  const walletDirectory = join(options.out, 'wallet');
  await run('wallet-bindings', bindgen.path, ['--target', 'no-modules', '--out-name', 'smirk_wasm', '--out-dir', walletDirectory, walletRaw], 60000);
  const walletNames = ['smirk_wasm.js', 'smirk_wasm_bg.wasm', 'smirk_wasm.d.ts', 'smirk_wasm_bg.wasm.d.ts'];
  const walletEntries = await readdir(walletDirectory);
  requireThat(walletEntries.length === walletNames.length && walletNames.every(name => walletEntries.includes(name)), 'Generated wallet bindings contain unexpected or missing files.');
  const postprocess = await import('../../../crates/smirk-wasm/postprocess.mjs');
  const walletJs = join(walletDirectory, 'smirk_wasm.js');
  const transformed = Buffer.from(postprocess.postprocessNoModules(read(walletJs, 4 * 1024 * 1024).toString('utf8')));
  await writeFile(walletJs, transformed);
  const walletModule = new WebAssembly.Module(new Uint8Array(read(join(walletDirectory, 'smirk_wasm_bg.wasm'), 16 * 1024 * 1024)).buffer);
  const walletExports = WebAssembly.Module.exports(walletModule);
  for (const asset of ['wow', 'xmr']) for (const name of [`prepare_wallet_${asset}_spend`, `validate_wallet_${asset}_spend_preparation`, `sign_wallet_${asset}_spend_exact`, `validate_wallet_${asset}_spend_signed`])
    requireThat(walletExports.some(row => row.kind === 'function' && row.name === name), 'Qualified wallet privacy export missing.');
  artifacts.push({ mode: 'wallet', files: walletNames.map(name => { const path = join(walletDirectory, name), bytes = read(path, name.endsWith('.wasm') ? 16 * 1024 * 1024 : 4 * 1024 * 1024); return { path, sha256: digest(bytes), bytes: bytes.length }; }) });
  const exportReceipt = join(options.out, 'export-closure.json');
  await run('fixture-export-guard', process.execPath, ['scripts/basicswap-funded-leader-wasm.mjs', '--prior-product', options.prior,
    productFlag, join(options.out, 'product/swap_core_bg.wasm'), fixtureFlag, join(options.out, 'fixture/swap_core_bg.wasm'), '--output', exportReceipt], 30000);
  requireThat(JSON.stringify(assertNoEffectiveCargoConfiguration(ROOT, cargoHome)) === JSON.stringify(checkedConfigs), 'Effective Cargo configuration changed during build.');
  const after = capture(); requireThat(JSON.stringify(before) === JSON.stringify(after), 'Native compile input membership or content changed during build.');
  requireThat(JSON.stringify(checkoutState()) === JSON.stringify(checkoutBefore), 'Checkout state changed during build.');
  requireThat(git('rev-parse', 'HEAD').toString('utf8').trim() === commit && JSON.stringify(nativeGitState()) === JSON.stringify(gitState), 'Native source Git identity changed during build.');
  requireThat(producerBefore.every(row => digest(read(resolve(ROOT, row.path), 1024 * 1024)) === row.sha256), 'Build producer or export policy changed during build.');
  requireThat(tools.every(row => tool(row.path).sha256 === row.sha256 && tool(row.path).resolved === row.resolved), 'Build tool changed during execution.');
  await writeFile(join(options.out, 'source-after.json'), JSON.stringify(after, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const qualification = join(options.out, 'build-qualification.json');
  await writeFile(qualification, JSON.stringify({ schema: 1, status: 'passed-build-and-export-closure', sourceCommit: commit, sourceCommitMeaning: 'Git HEAD; exact compiled bytes are the complete source manifest, including declared local changes', nativeGitState: gitState,
    nativeInputsMatchGitCommit: gitState.modifiedPaths.length === 0 && gitState.untrackedPaths.length === 0, sourceFiles: before.length,
    sourceBeforeAfterIdentical: true, releaseSourceClean: !checkoutBefore.status.trim() && checkoutBefore.indexClean, producerSources: producerBefore, selectors: [productSelector,fixtureSelector],
    rust: RUST, bindingsVersion: BINDINGS, walletFeature: 'wallet-wow-spend-preparation', tools, versions, remapFlags, effectiveCargoConfigPolicy: 'all ancestor and CARGO_HOME override files refused without content reads',
    checkedCargoConfigs: checkedConfigs, actualCargo: cargo.resolved, actualRustc: env.RUSTC, steps, artifacts, exportReceipt: { path: exportReceipt, sha256: digest(read(exportReceipt, 128 * 1024)) },
    incrementalCargoCacheReusePermitted: true, loaderOrWalletExecution: false, hermeticBuildClaim: false, financialActivation: false }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const product = artifacts.find(row => row.mode === 'product')!;
  const file = (name: string) => product.files.find(row => row.path.endsWith('/' + name))!;
  const admission = { schema: 1, selector: productSelector, bindingsVersion: BINDINGS, buildSourceCommit: commit,
    directory: join(options.out, 'product'), moduleSha256: file('swap_core.js').sha256, wasmSha256: file('swap_core_bg.wasm').sha256,
    sourceManifest: { path: sourcePath, sha256: digest(read(sourcePath, 256 * 1024)) }, qualification: { path: qualification, sha256: digest(read(qualification, 256 * 1024)) } };
  const raw = JSON.stringify(admission, null, 2) + '\n', admissionPath = join(options.out, 'admission.json'), sha = digest(Buffer.from(raw));
  const pending = join(options.out, '.admission.pending.json');
  await writeFile(pending, raw, { flag: 'wx', mode: 0o600 });
  readNativeProductAdmission(pending, sha).check();
  await rename(pending, admissionPath);
  await writeFile(join(options.out, 'admission.sha256'), sha + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ status: 'passed-build-and-export-closure', admission: admissionPath, admissionSha256: sha,
    fixture: join(options.out, 'fixture'), financialActivation: false }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await buildNativeSwapProduct(parseNativeProductBuildArguments(process.argv.slice(2))); }
  catch (error) { console.error('Native product build refused: ' + staticCause(error)); process.exitCode = error instanceof NativeProductBuildRefusal ? 2 : 1; }
}
