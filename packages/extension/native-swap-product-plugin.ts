import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { assertNativeProductExports, FOLLOWER_PRODUCT_SELECTOR, type NativeProductMetadata } from './src/popup/native-swap-product-policy';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CONFIG = '\0smirk-native-swap-config', PRODUCT = '\0smirk-native-swap-product';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const hex = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
function need(v: unknown, cause: string): asserts v { if (!v) throw new Error(cause); }
function exact(v: unknown, keys: readonly string[]): asserts v is Record<string, unknown> {
  need(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(key => keys.includes(key))
    && keys.every(key => Object.hasOwn(v, key)), 'Native product admission has an invalid schema.');
}
function read(path: string, max: number): Buffer {
  need(isAbsolute(path) && resolve(path) === path, 'Native product input requires an absolute canonical path.');
  for (let part = path; ; part = dirname(part)) {
    const info = lstatSync(part);
    need(!info.isSymbolicLink() && [0, process.getuid?.()].includes(info.uid)
      && (!(info.mode & 0o022) || ['/private/tmp', '/tmp'].includes(part) && info.uid === 0 && (info.mode & 0o1000)),
    'Native product input path is unsafe.');
    if (dirname(part) === part) break;
  }
  const before = lstatSync(path);
  need(before.isFile() && before.nlink === 1 && before.size <= max, 'Native product input exceeds its bound.');
  const bytes = readFileSync(path), after = lstatSync(path);
  need(bytes.length === before.size && before.ino === after.ino && before.dev === after.dev
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'Native product input changed while reading.');
  return bytes;
}
function referenced(v: unknown, maximum: number): { path: string; sha256: string; bytes: Buffer } {
  exact(v, ['path', 'sha256']); need(typeof v.path === 'string' && hex(v.sha256), 'Native product reference is invalid.');
  const bytes = read(v.path, maximum); need(digest(bytes) === v.sha256, 'Native product reference digest differs.');
  return { path: v.path, sha256: v.sha256, bytes };
}
function parse(bytes: Buffer): unknown {
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Native product metadata JSON decoding failed.'); }
}
const verificationTrees = ['crates/swap-core/verification', 'crates/swap-core/vendor/basicswap-secp256k1',
  'crates/secp256k1zkp/wasm-sysroot'] as const;
const verificationPath = (path: string) => verificationTrees.some(tree => path.startsWith(tree + '/'));
/** Includes untracked and ignored local headers, never just the Git filename view. */
export function nativeVerificationInputs(root: string): readonly string[] {
  const files: string[] = []; let nodes = 0;
  const visit = (name: string) => {
    need(++nodes <= 2048, 'Native verification source tree exceeds its bound.');
    const info = lstatSync(resolve(root, name));
    need(!info.isSymbolicLink(), 'Native verification input symlink is refused.');
    if (info.isDirectory()) for (const child of readdirSync(resolve(root, name)).sort()) visit(name + '/' + child);
    else { need(info.isFile(), 'Native verification input is not a regular file.'); files.push(name); }
  };
  for (const tree of verificationTrees) visit(tree);
  return files.sort();
}
/** Fixed compile-input trees only. This check grants no runtime or wallet authority. */
export function assertNativeVerificationInputs(root: string, pins: ReadonlyMap<string, string>): void {
  const files = nativeVerificationInputs(root), declared = [...pins.keys()].filter(verificationPath).sort();
  need(JSON.stringify(files) === JSON.stringify(declared), 'Native verification input inventory differs from admission.');
  for (const file of files) need(digest(read(resolve(root, file), 16 * 1024 * 1024)) === pins.get(file),
    'Native verification source or guard digest differs from admission.');
}
/** One compile-input inventory for admission readers and the fixed artifact producer. */
export function nativeCompileInputs(root: string): readonly string[] {
  const rust = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'crates'],
    { cwd: root, timeout: 5000, maxBuffer: 1024 * 1024, env: { PATH: process.env.PATH, GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').split('\0')
    .filter(path => path.endsWith('.rs') || path.endsWith('/Cargo.toml') || path.endsWith('/Cargo.lock'));
  const files = [...new Set([...rust, 'Cargo.toml', 'Cargo.lock', ...nativeVerificationInputs(root)])].sort();
  need(files.length > 0 && files.length <= 1024, 'Native product source inventory exceeds its bound.');
  for (const name of files) {
    const info = lstatSync(resolve(root, name));
    need(info.isFile() && !info.isSymbolicLink(), 'Native product compile input is not a regular file.');
  }
  return Object.freeze(files);
}

interface Admission {
  metadata: NativeProductMetadata; module: Buffer; wasm: Buffer;
  check(): void;
}
/** Explicit hash-bound build evidence only; it is never a wallet or spending grant. */
export function readNativeProductAdmission(path: string, expected: string): Admission {
  need(hex(expected), 'Native product admission SHA-256 is required.');
  const admissionBytes = read(path, 128 * 1024);
  need(digest(admissionBytes) === expected, 'Native product admission digest differs.');
  const value: unknown = parse(admissionBytes);
  exact(value, ['schema', 'selector', 'bindingsVersion', 'buildSourceCommit', 'directory', 'moduleSha256', 'wasmSha256', 'sourceManifest', 'qualification']);
  need(value.schema === 1 && (value.selector === 'browser-funded-leader' || value.selector === FOLLOWER_PRODUCT_SELECTOR) && value.bindingsVersion === '0.2.121'
    && typeof value.buildSourceCommit === 'string' && /^[0-9a-f]{40}$/.test(value.buildSourceCommit)
    && typeof value.directory === 'string' && hex(value.moduleSha256) && hex(value.wasmSha256), 'Native product selector or build identity differs.');
  const source = referenced(value.sourceManifest, 256 * 1024), qualification = referenced(value.qualification, 256 * 1024);
  const files: unknown = parse(source.bytes);
  need(Array.isArray(files) && files.length > 0 && files.length <= 1024, 'Native product source inventory is unavailable.');
  const pins = new Map<string, string>();
  for (const item of files) {
    exact(item, ['path', 'sha256']);
    need(typeof item.path === 'string' && !isAbsolute(item.path) && !item.path.split('/').some(v => v === '..' || v === '')
      && hex(item.sha256) && !pins.has(item.path), 'Native product source inventory is malformed.');
    pins.set(item.path, item.sha256);
  }
  const inventoryNow = () => nativeCompileInputs(ROOT);
  const inventory = inventoryNow();
  const modulePath = join(value.directory, 'swap_core.js'), wasmPath = join(value.directory, 'swap_core_bg.wasm');
  const module = read(modulePath, 512 * 1024), wasm = read(wasmPath, 16 * 1024 * 1024);
  need(digest(module) === value.moduleSha256 && digest(wasm) === value.wasmSha256, 'Native product artifact digest differs.');
  let compiled: WebAssembly.Module;
  try { compiled = new WebAssembly.Module(new Uint8Array(wasm).buffer); } catch { throw new Error('Native product WASM validation failed.'); }
  assertNativeProductExports(WebAssembly.Module.exports(compiled),value.selector);
  const check = () => {
    assertNativeVerificationInputs(ROOT, pins);
    need(JSON.stringify(inventoryNow()) === JSON.stringify(inventory), 'Native product source inventory changed during build.');
    need(digest(read(path, 128 * 1024)) === expected && digest(read(source.path, 256 * 1024)) === source.sha256
      && digest(read(qualification.path, 256 * 1024)) === qualification.sha256, 'Native product evidence changed during build.');
    for (const name of inventory) need(pins.has(name) && digest(read(resolve(ROOT, name), 16 * 1024 * 1024)) === pins.get(name), 'Native product compiled source or lock differs.');
    need(digest(read(modulePath, 512 * 1024)) === value.moduleSha256 && digest(read(wasmPath, 16 * 1024 * 1024)) === value.wasmSha256,
      'Native product artifact changed during build.');
  };
  check();
  return { module, wasm, check, metadata: Object.freeze({ schema: 1, selector: value.selector, bindingsVersion: value.bindingsVersion,
    buildSourceCommit: value.buildSourceCommit, admissionSha256: expected, sourceManifestSha256: source.sha256,
    qualificationSha256: qualification.sha256, moduleSha256: value.moduleSha256, wasmSha256: value.wasmSha256, wasmBytes: wasm.length }) };
}

/** Shared desktop/extension boundary. Absence of explicit evidence emits no product. */
export function nativeSwapProductPlugin(): Plugin {
  const admissionPath = process.env.SMIRK_NATIVE_SWAP_ADMISSION;
  const admissionSha = process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  let admitted: Admission | undefined, wasmAsset: string | undefined;
  let command = '';
  return {
    name: 'native-swap-product',
    configResolved(config) { command = config.command; },
    buildStart() {
      need(Boolean(admissionPath) === Boolean(admissionSha), 'Native product admission requires both its path and expected digest.');
      if (!admissionPath) return;
      need(command === 'build', 'Native product admission supports explicit builds only.');
      admitted = readNativeProductAdmission(admissionPath, admissionSha!);
      wasmAsset = this.emitFile({ type: 'asset', fileName: 'native-swap/swap_core_bg.wasm', source: admitted.wasm });
      this.emitFile({ type: 'chunk', id: PRODUCT, fileName: 'native-swap/swap_core.js' });
    },
    async resolveId(id, importer) {
      // App aliases run first; custom source-owned builders default to the fixed browser leaf.
      if (id === '@smirk/internal/ready-backup-file-platform') return resolve(ROOT, 'packages/extension/src/popup/native-ready-backup-file-platform.ts');
      if (id === '@smirk/internal/protocol-owner-wasm') return resolve(ROOT, 'packages/extension/src/popup/native-swap-product-loader.ts');
      if (id === '@smirk/internal/ready-backup-continuity-qualification') return '\0ready-backup-continuity-qualification';
      if (id.startsWith('@smirk/internal/ready-backup-continuity-qualification/')) throw new Error('Unsupported continuity qualification module.');
      if (id === '@smirk/internal/native-swap-product-config') return CONFIG;
      if (id === PRODUCT || id === CONFIG) return id;
      if (importer !== PRODUCT) return null;
      if (id === '@smirk/internal/protocol-owner') return resolve(ROOT, 'packages/extension/src/popup/protocol-owner.tsx');
      if (id === '@smirk/internal/protocol-bridge-host') {
        const core = await this.resolve('@smirk/core', resolve(ROOT, 'packages/extension/src/popup/protocol-owner.tsx'), { skipSelf: true });
        const expected = resolve(ROOT, 'packages/core/dist/index.js');
        need(core && realpathSync(core.id) === realpathSync(expected), 'Native product requires the current compiled core authority.');
        return resolve(dirname(expected), 'swaps/basicswap/protocol-bridge-host.js');
      }
      throw new Error('Native product bindings contain an unadmitted import.');
    },
    load(id) {
      if (id === '\0ready-backup-continuity-qualification') return 'export const configuration=Object.freeze({enabled:false});';
      if (id === PRODUCT) {
        need(admitted, 'Native product was not admitted.');
        return { code: admitted.module.toString('utf8'), map: null };
      }
      if (id === CONFIG) return admitted
        ? `export const configuration=Object.freeze({enabled:true,metadata:Object.freeze(${JSON.stringify(admitted.metadata)}),wasmUrl:import.meta.ROLLUP_FILE_URL_${wasmAsset}});export const loadProduct=()=>import(${JSON.stringify(PRODUCT)});`
        : 'export const configuration=Object.freeze({enabled:false});export const loadProduct=()=>Promise.reject(new Error("Native swap product is disabled in this build."));';
      return null;
    },
    generateBundle: { order: 'post', handler(_options, bundle) {
      if (!admitted) return;
      admitted.check();
      const output = bundle['native-swap/swap_core.js'];
      need(output?.type === 'chunk', 'Native product bundled module is missing.');
      this.emitFile({ type: 'asset', fileName: 'native-swap/provenance.json', source: JSON.stringify({ ...admitted.metadata,
        bundledModuleSha256: digest(Buffer.from(output.code)), bundledModuleBytes: Buffer.byteLength(output.code),
        bundledJavaScript: Object.values(bundle).filter(value => value.type === 'chunk').map(value => ({fileName:value.fileName,sha256:digest(Buffer.from(value.code))})).sort((a,b)=>a.fileName.localeCompare(b.fileName)), financialActivation: false }, null, 2) + '\n' });
    } },
  };
}
