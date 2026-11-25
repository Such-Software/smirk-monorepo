/** Fixed no-custody extension build. Generated metadata is not recovery or funding authority. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants as osConstants } from 'node:os';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nativeSwapProductPlugin, readNativeProductAdmission, nativeCompileInputs, PRIVATE_ALICE_CREATED_ARCHIVE_MODE, PRIVATE_ALICE_CREATED_COLD_VERIFICATION_MODE,
  isPrivateAliceCreatedRecoveryMode, readPrivateAliceColdEvidence } from '../native-swap-product-plugin';
import { NATIVE_SETTLEMENT_RECOVERY_MANIFEST, NATIVE_CREATED_COLD_VERIFICATION_MANIFEST, NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_SOURCE,
  NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_PATH, NATIVE_SETTLEMENT_RECOVERY_PAGE_PATH } from '../../../scripts/lib/native-settlement-recovery-browser.mjs';

import {C8_READY_PURPOSE,C8_READY_MANIFEST,C8_READY_WORKER} from '../../e2e/scripts/native-c8-ready-diagnostic.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const hash = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const need = (value: unknown, cause: string): void => { if (!value) throw new BuildRefusal(cause); };
const admitted = new WeakSet<object>(), guardCauses = new WeakMap<object, string>();
const ERRNOS = new Set(Object.keys(osConstants.errno));
class BuildRefusal extends Error {
  constructor(cause: string) { super('Recovery build refused: ' + cause + '.'); guardCauses.set(this, cause); }
}
const PUBLIC_NATIVE_CAUSES = new Set([
  'Native product admission SHA-256 is required.', 'Native product admission digest differs.',
  'Native product selector or build identity differs.', 'Native product artifact digest differs.',
  'Native product input path is unsafe.', 'Native product input exceeds its bound.',
  'Native product compile input is not a regular file.', 'Native product compiled source or lock differs.',
  'Native product evidence changed during build.', 'Native product source inventory changed during build.',
  'Native product verification source or guard digest differs from admission.',
  'Private Alice cold archive evidence digest differs.',
]);
export function nativeRecoveryBuildFailure(error: unknown): Readonly<{ kind: string; cause: string; errno?: string }> {
  try {
    const own = error && typeof error === 'object' ? guardCauses.get(error) : undefined;
    if (own) return Object.freeze({ kind: 'source-guard', cause: own });
    const fields = error && typeof error === 'object' ? Object.getOwnPropertyDescriptors(error) : {};
    const message = fields.message && 'value' in fields.message ? fields.message.value as unknown : undefined;
    const code = fields.code && 'value' in fields.code ? fields.code.value as unknown : undefined;
    const errno = typeof code === 'string' && ERRNOS.has(code) ? code : undefined;
    return Object.freeze({ kind: typeof message === 'string' && PUBLIC_NATIVE_CAUSES.has(message) ? 'native-admission' : errno ? 'input' : 'unknown',
      cause: typeof message === 'string' && PUBLIC_NATIVE_CAUSES.has(message) ? message : errno ?? 'diagnostic payload withheld', ...(errno ? { errno } : {}) });
  } catch { return Object.freeze({ kind: 'unknown', cause: 'diagnostic payload withheld' }); }
}
interface Options { readonly admission: string; readonly admissionSha256: string; readonly walletPkg: string; readonly out: string; readonly purpose: 'storage-smoke' | 'ready-archive' | 'wow-ordinary-ledger' | 'wow-ordinary-send' | typeof PRIVATE_ALICE_CREATED_ARCHIVE_MODE | typeof PRIVATE_ALICE_CREATED_COLD_VERIFICATION_MODE | typeof C8_READY_PURPOSE;
  readonly privateAliceEvidence?: string }
function canonicalPath(path: string): boolean {
  return typeof path === 'string' && isAbsolute(path) && resolve(path) === path && dirname(path) !== path
    && path.length <= 4096 && !path.includes('\0');
}
function existing(path: string): boolean {
  try { lstatSync(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
function privateDirectory(path: string): void {
  const info = lstatSync(path);
  need(realpathSync(path) === path && info.isDirectory() && !info.isSymbolicLink()
    && info.uid === process.getuid?.() && (info.mode & 0o7777) === 0o700, 'private canonical directory required');
}
function read(path: string, maximum: number): Buffer {
  const before = lstatSync(path);
  need(realpathSync(path) === path && before.isFile() && !before.isSymbolicLink() && before.nlink === 1
    && before.size > 0 && before.size <= maximum, 'bounded regular input required');
  const bytes = readFileSync(path), after = lstatSync(path);
  need(bytes.length === before.size && before.dev === after.dev && before.ino === after.ino
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'input changed while reading');
  return bytes;
}
export function admitNativeRecoveryBuild(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Options {
  const flags = ['--admission', '--admission-sha256', '--wallet-pkg', '--out'];
  const privateAlice=Array.isArray(args)&&args.length===12&&args[8]==='--purpose'
    &&(isPrivateAliceCreatedRecoveryMode(args[9]!)||args[9]===C8_READY_PURPOSE)&&args[10]==='--alice-evidence';
  const ordinaryPurpose=Array.isArray(args)&&args.length===10&&args[8]==='--purpose'
    &&['ready-archive','wow-ordinary-ledger','wow-ordinary-send',C8_READY_PURPOSE].includes(args[9]!);
  need(Array.isArray(args)&&(args.length===8||ordinaryPurpose||privateAlice)
    &&flags.every((flag,index)=>args[index*2]===flag),'exact build options required');
  const value:Options={admission:args[1]!,admissionSha256:args[3]!,walletPkg:args[5]!,out:args[7]!,
    purpose:privateAlice||ordinaryPurpose?args[9] as Options['purpose']:'storage-smoke',
    ...(privateAlice?{privateAliceEvidence:args[11]!}:{})};
  need(/^[0-9a-f]{64}$/.test(value.admissionSha256), 'admission digest required');
  for (const path of [value.admission,value.walletPkg,value.out,...(privateAlice?[value.privateAliceEvidence!]:[])]) need(canonicalPath(path), 'canonical absolute paths required');
  need(!Object.entries(env).some(([name, value]) => value && (name.startsWith('VITE_')
    || ['NODE_OPTIONS', 'DEBUG', 'PWDEBUG', 'SMIRK_NATIVE_SWAP_ADMISSION', 'SMIRK_NATIVE_SWAP_ADMISSION_SHA256'].includes(name))),
  'build environment override present');
  need(!existing(value.out), 'output already exists'); privateDirectory(dirname(value.out));
  need(value.out !== value.walletPkg && !value.out.startsWith(value.walletPkg + '/')
    && !value.walletPkg.startsWith(value.out + '/') && !value.admission.startsWith(value.out + '/'), 'output overlaps input');
  if(value.privateAliceEvidence!==undefined){
    need(!value.privateAliceEvidence.startsWith(value.out+'/'),'output overlaps Alice evidence');
    readPrivateAliceColdEvidence(value.privateAliceEvidence);
  }
  const wallet = lstatSync(value.walletPkg);
  need(wallet.isDirectory() && !wallet.isSymbolicLink() && realpathSync(value.walletPkg) === value.walletPkg, 'wallet package directory differs');
  read(value.admission, 128 * 1024);
  read(join(value.walletPkg, 'smirk_wasm.js'), 4 * 1024 * 1024);
  read(join(value.walletPkg, 'smirk_wasm_bg.wasm'), 16 * 1024 * 1024);
  const result = Object.freeze(value); admitted.add(result); return result;
}
/** Match the ordinary extension's Preact transform for every consumed TSX module. */
export function nativeRecoveryJsxOptions(): Readonly<{ jsx: 'automatic'; jsxImportSource: 'preact' }> {
  return Object.freeze({ jsx: 'automatic', jsxImportSource: 'preact' });
}
export function nativeRecoveryBuildPurpose(purpose: string): Readonly<{entry:string;kind:string;scope:string}> {
  need(purpose === 'storage-smoke' || purpose === 'ready-archive' || purpose === 'wow-ordinary-ledger' || purpose === 'wow-ordinary-send' || purpose===C8_READY_PURPOSE || isPrivateAliceCreatedRecoveryMode(purpose), 'fixed build purpose required');
  return Object.freeze(purpose === C8_READY_PURPOSE
    ? { entry:'packages/extension/src/recovery/native-c8-ready-observation.ts',kind:'native-settlement-private-alice-c8-ready-observation-build',
      scope:'Dedicated original-profile C8 Ready observation. Local authenticated reads only.' }
    : purpose === 'wow-ordinary-send'
    ? { entry:'packages/e2e/fixtures/wow-ordinary-send.ts',kind:'wow-ordinary-send-qualification-build',
      scope:'Dedicated synthetic nonchain first-send enrollment, gesture and signer. This build alone projects WOW installation on; production remains closed. No live wallet, live submission, funding or release activation.' }
    : purpose === 'wow-ordinary-ledger'
    ? { entry:'packages/e2e/fixtures/wow-ordinary-ledger.ts',kind:'wow-ordinary-ledger-qualification-build',
      scope:'Dedicated synthetic nonchain wallet ledger persistence only. No shipping activation, chain inventory, network submission or funding.' }
    : purpose===PRIVATE_ALICE_CREATED_COLD_VERIFICATION_MODE
    ? {entry:'packages/extension/src/recovery/native-settlement-restore.ts',kind:'native-settlement-private-alice-created-cold-verification-build',
      scope:'Dedicated Alice Created archive import and authenticated verify. Only the fixed cold authentication and exact LTC history observation are available.'}
    : purpose===PRIVATE_ALICE_CREATED_ARCHIVE_MODE
    ? {entry:'packages/extension/src/recovery/native-settlement-restore.ts',kind:'native-settlement-private-alice-created-archive-build',
      scope:'Dedicated Alice Created archive quarantine import and cold verification. No wallet action, funding or release authority.'}
    : purpose === 'ready-archive'
    ? { entry:'packages/extension/src/recovery/native-settlement-restore.ts',kind:'native-settlement-ready-archive-build',
      scope:'Dedicated quarantine import and cold readonly historical verification entry. No runtime, completed recovery, funding or release claim.' }
    : { entry:'packages/extension/src/recovery/native-settlement-recovery.ts',kind:'native-settlement-recovery-smoke-build',
      scope:'Code initialization and inert storage smoke only; no archive, wallet or native actor.' });
}
/** Every consumed Core module must resolve to this worktree's compiled authority. */
export function admitNativeRecoveryCoreIdentity(modules: ReadonlySet<string>, root = ROOT, purpose = 'storage-smoke'): void {
  const prefix = join(root, 'packages/core/dist') + '/';
  const core = [...modules].filter(id => /\/packages\/core\/(src|dist)\//.test(id));
  need(core.includes(join(prefix, 'state/platform.js')) && core.every(id => id.startsWith(prefix)), 'one own compiled Core required');
  const wrapperPrefix = join(root, 'packages/wasm/dist') + '/';
  const wrappers = [...modules].filter(id => /\/packages\/wasm\/(src|dist)\//.test(id));
  need(wrappers.includes(join(wrapperPrefix, 'index.js')) && wrappers.every(id => id.startsWith(wrapperPrefix)),
    'one own compiled wallet wrapper required');
  nativeRecoveryBuildPurpose(purpose);
  if (purpose === 'wow-ordinary-ledger' || purpose === 'wow-ordinary-send') {
    for (const path of ['payments/wow-spend-ledger.js', 'payments/wow-spend-ledger-qualification.js', 'keystore.js', 'api/client.js', 'chain/registry.js'])
      need(modules.has(join(prefix, path)), 'ordinary ledger owning module missing');
  }
  if (purpose === 'wow-ordinary-send') {
    for (const path of ['packages/e2e/fixtures/wow-ordinary-send-bridge.tsx', 'packages/extension/src/popup/send-handler.ts',
      'packages/extension/src/popup/ordinary-wow-enrollment.ts', 'packages/extension/src/popup/operation-auth.ts',
      'packages/extension/src/popup/singletons.ts']) need(modules.has(join(root,path)), 'ordinary send owning module missing');
  }
  if (purpose===C8_READY_PURPOSE) {
    for (const path of ['keystore.js','swaps/basicswap/native-c8-ready-observation.js','swaps/basicswap/settlement-store.js'])
      need(modules.has(join(prefix,path)), 'C8 Ready owning module missing');
    // The immutable native glue can import the shared owner. No other browser entry is admitted.
    for (const path of ['packages/extension/src/popup/index.tsx','packages/extension/src/recovery/native-settlement-restore.ts'])
      need(!modules.has(join(root,path)), 'C8 Ready graph contains additional entry authority');
  }
  if (purpose==='ready-archive'||isPrivateAliceCreatedRecoveryMode(purpose)) {
    for (const path of ['packages/core/dist/keystore.js','packages/core/dist/api/client.js','packages/core/dist/chain/registry.js',
      'packages/core/dist/swaps/basicswap/protocol-bridge-host.js','packages/core/dist/swaps/basicswap/settlement-restore.js',
      'packages/extension/src/popup/singletons.ts','packages/extension/src/popup/protocol-owner.tsx',
      'packages/extension/src/recovery/native-settlement-restore.ts']) need(modules.has(join(root,path)), 'ready archive owning module missing');
  }

}
export interface RecoveryInventoryFile { readonly path: string; readonly bytes: number; readonly sha256: string }
export function nativeRecoveryInventoryDigest(files: readonly RecoveryInventoryFile[]): string {
  need(Array.isArray(files) && files.length > 0 && files.length <= 4096, 'bounded inventory rows required');
  const names = new Set<string>();
  const rows = files.map(row => {
    need(row && Object.getPrototypeOf(row) === Object.prototype, 'inventory file differs');
    const descriptors = Object.getOwnPropertyDescriptors(row), fields = ['path', 'bytes', 'sha256'];
    need(Reflect.ownKeys(row).length === fields.length && fields.every(key => descriptors[key] && 'value' in descriptors[key]!),
      'inventory data fields required');
    const path = descriptors.path!.value as unknown, bytes = descriptors.bytes!.value as unknown, sha256 = descriptors.sha256!.value as unknown;
    need(typeof path === 'string' && path.length <= 512 && !path.includes('\\') && !path.includes('\0')
      && !isAbsolute(path) && path.split('/').every(part => /^[A-Za-z0-9._-]+$/.test(part) && part !== '.' && part !== '..')
      && Number.isSafeInteger(bytes) && (bytes as number) > 0 && (bytes as number) <= 16 * 1024 * 1024
      && typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256) && !names.has(path as string), 'inventory file differs');
    names.add(path as string); return { path: path as string, bytes: bytes as number, sha256: sha256 as string };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  need(rows.length > 0 && rows.length <= 4096 && rows.reduce((total, row) => total + row.bytes, 0) <= 128 * 1024 * 1024,
    'inventory bound exceeded');
  return hash(JSON.stringify({ schema: 1, files: rows }));
}
/** Compilation only, before output or wallet custody. The default-purpose ABI is unchanged. */
export function admitWowLedgerFeatureArtifact(bytes: Uint8Array): void {
  let exports: WebAssembly.ModuleExportDescriptor[];
  try { exports = WebAssembly.Module.exports(new WebAssembly.Module(bytes as BufferSource)); }
  catch { throw new BuildRefusal('ordinary ledger feature artifact invalid'); }
  for (const name of ['prepare_wallet_wow_spend', 'validate_wallet_wow_spend_preparation', 'sign_wallet_wow_spend_exact', 'validate_wallet_wow_spend_signed'])
    need(exports.some(row => row.name === name && row.kind === 'function'), 'ordinary ledger feature artifact missing');
}
export async function buildNativeSettlementRecovery(options: Options): Promise<void> {
  need(admitted.has(options), 'original build admission required'); admitted.delete(options);
  need(!existing(options.out), 'output already exists'); privateDirectory(dirname(options.out));
  const selection = nativeRecoveryBuildPurpose(options.purpose);
  const c8=options.purpose===C8_READY_PURPOSE;
  const privateColdMode=isPrivateAliceCreatedRecoveryMode(options.purpose)?options.purpose:
    c8&&options.privateAliceEvidence!==undefined?PRIVATE_ALICE_CREATED_ARCHIVE_MODE:undefined;
  const authenticatedCold=privateColdMode===PRIVATE_ALICE_CREATED_COLD_VERIFICATION_MODE;
  need((privateColdMode!==undefined)===(options.privateAliceEvidence!==undefined),'private Alice recovery evidence required');
  const native = readNativeProductAdmission(options.admission, options.admissionSha256);
  const walletJs = read(join(options.walletPkg, 'smirk_wasm.js'), 4 * 1024 * 1024);
  const walletWasm = read(join(options.walletPkg, 'smirk_wasm_bg.wasm'), 16 * 1024 * 1024);
  const qualificationPath = join(ROOT, 'packages/core/dist/payments/wow-spend-ledger-qualification.js');
  const bridgePath = join(ROOT, 'packages/core/dist/payments/wow-ordinary-send-qualification-bridge.js');
  const wowInstallPath = join(ROOT, 'packages/core/dist/payments/wow-spend-ledger-policy.js');
  const qualification = options.purpose === 'wow-ordinary-ledger' || options.purpose === 'wow-ordinary-send' ? Object.freeze({ schema: 1,
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
    walletJavascript32: hash(walletJs), walletWasm32: hash(walletWasm), nativeAdmission32: options.admissionSha256 }) : null;
  if (qualification) admitWowLedgerFeatureArtifact(walletWasm);
  const require = createRequire(import.meta.url);
  const tools = [realpathSync(process.execPath), require.resolve('vite'), require.resolve('vite/package.json'), require.resolve('tsx/esm/api')]
    .map(path => { const bytes = read(path, 256 * 1024 * 1024); return { path, bytes: bytes.length, sha256: hash(bytes) }; });
  const inputs = new Map<string, string>(), expectedFiles = new Set<string>();
  const privateAliceEvidenceSha256=options.privateAliceEvidence===undefined?undefined:hash(readPrivateAliceColdEvidence(options.privateAliceEvidence));
  if(options.privateAliceEvidence!==undefined)inputs.set(options.privateAliceEvidence,privateAliceEvidenceSha256!);
  for (const path of nativeCompileInputs(ROOT)) inputs.set(join(ROOT, path), hash(read(join(ROOT, path), 16 * 1024 * 1024)));
  for (const path of ['packages/extension/src/recovery/native-settlement-recovery.html',
    'packages/extension/scripts/build-native-settlement-recovery.ts', selection.entry, 'scripts/lib/native-settlement-recovery-browser.mjs',
    ...(c8?['packages/e2e/scripts/native-c8-ready-diagnostic.mjs']:[])]) {
    const full = join(ROOT, path); inputs.set(full, hash(read(full, 4 * 1024 * 1024)));
  }
  mkdirSync(options.out, { mode: 0o700 });
  const extension = join(options.out, 'extension'), envDir = join(options.out, 'empty-environment');
  mkdirSync(extension, { mode: 0o700 }); mkdirSync(envDir, { mode: 0o700 });
  const { build } = await import('vite');
  const previousPath = process.env.SMIRK_NATIVE_SWAP_ADMISSION, previousDigest = process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  process.env.SMIRK_NATIVE_SWAP_ADMISSION = options.admission; process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256 = options.admissionSha256;
  try {
    const result = await build({ configFile: false, root: ROOT, envDir, publicDir: false, logLevel: 'silent', esbuild: nativeRecoveryJsxOptions(),
      ...(privateColdMode===undefined?{}:{mode:privateColdMode}),
      plugins: [nativeSwapProductPlugin('browser',privateColdMode===undefined?undefined:{
        mode:privateColdMode,evidencePath:options.privateAliceEvidence!,walletWasmPath:join(options.walletPkg,'smirk_wasm_bg.wasm'),
      }), {
        name: 'native-recovery-fixed-wallet', enforce: 'pre',
        resolveId(id, importer) {
          if (qualification && importer && id.startsWith('.') && resolve(dirname(importer), id) === qualificationPath) return qualificationPath;
          if (options.purpose === 'wow-ordinary-send' && importer && id.startsWith('.') && resolve(dirname(importer), id) === bridgePath) return bridgePath;
          return id.endsWith('smirk_wasm.js') && importer && resolve(importer) === join(ROOT, 'packages/wasm/dist/index.js')
          ? '\0native-recovery-wallet' : null; },
        load(id) {
          if (options.purpose === 'wow-ordinary-send' && id === wowInstallPath) {
            inputs.set(id, hash(read(id, 16384)));
            return 'export const WOW_SPEND_LEDGER_INSTALLATION_ENABLED = true;';
          }
          if (options.purpose === 'wow-ordinary-send' && id === bridgePath) {
            inputs.set(id, hash(read(id, 16384)));
            return 'export const WOW_ORDINARY_SEND_QUALIFICATION_BRIDGE = () => import(' + JSON.stringify(join(ROOT, 'packages/e2e/fixtures/wow-ordinary-send-bridge.tsx')) + ').then(module => module.WOW_ORDINARY_SEND_QUALIFICATION_BRIDGE);';
          }
          if (qualification && id === qualificationPath) {
            inputs.set(id, hash(read(id, 16384)));
            return 'export const WOW_LEDGER_QUALIFICATION_BUILD = Object.freeze(' + JSON.stringify(qualification) + ');';
          }
          return id === '\0native-recovery-wallet' ? walletJs.toString('utf8') : null;
        },
        transform(source, id) {
          if (id.startsWith(ROOT + '/packages/') && !id.includes('?') && !(qualification && id === qualificationPath) && !(options.purpose === 'wow-ordinary-send' && (id === bridgePath || id === wowInstallPath))) {
            const bytes = read(id, 16 * 1024 * 1024); need(bytes.toString('utf8') === source, 'consumed source changed'); inputs.set(id, hash(bytes));
          } return null;
        },
        buildStart() { this.emitFile({ type: 'asset', fileName: 'wasm/smirk_wasm_bg.wasm', source: walletWasm }); },
      }],
      build: { outDir: extension, emptyOutDir: false, minify: false, sourcemap: false,
        rollupOptions: { input: join(ROOT, selection.entry),
          preserveEntrySignatures: 'strict', output: { entryFileNames: 'recovery.js' } } } });
    if (!Array.isArray(result) && !('output' in result)) throw new BuildRefusal('unexpected watched build');
    const output = Array.isArray(result) ? result.flatMap(item => item.output) : result.output;
    for (const file of output) expectedFiles.add(file.fileName);
    const modules = new Set(output.filter(value => value.type === 'chunk').flatMap(value => Object.keys(value.modules)));
    admitNativeRecoveryCoreIdentity(modules, ROOT, options.purpose);
    if (options.purpose === 'wow-ordinary-send') need(inputs.has(bridgePath) && inputs.has(wowInstallPath), 'ordinary send qualification selection missing');
  } finally {
    for (const [name, value] of [['SMIRK_NATIVE_SWAP_ADMISSION', previousPath], ['SMIRK_NATIVE_SWAP_ADMISSION_SHA256', previousDigest]]) {
      if (value === undefined) delete process.env[name!]; else process.env[name!] = value;
    }
  }
  const write = (name: string, bytes: Uint8Array | string) => writeFileSync(join(extension, name), bytes, { flag: 'wx', mode: 0o600 });
  write(NATIVE_SETTLEMENT_RECOVERY_PAGE_PATH, read(join(ROOT, 'packages/extension/src/recovery/native-settlement-recovery.html'), 16 * 1024));
  write('manifest.json', JSON.stringify(c8?C8_READY_MANIFEST:
    authenticatedCold?NATIVE_CREATED_COLD_VERIFICATION_MANIFEST:NATIVE_SETTLEMENT_RECOVERY_MANIFEST, null, 2) + '\n');
  const identityWorker=c8?C8_READY_WORKER:NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_PATH;
  write(identityWorker, NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_SOURCE);
  native.check();
  need(hash(read(join(options.walletPkg, 'smirk_wasm.js'), 4 * 1024 * 1024)) === hash(walletJs)
    && hash(read(join(options.walletPkg, 'smirk_wasm_bg.wasm'), 16 * 1024 * 1024)) === hash(walletWasm), 'wallet artifacts changed');
  for (const [path, digest] of inputs) need(hash(read(path, 16 * 1024 * 1024)) === digest, 'source changed during build');
  for (const path of [NATIVE_SETTLEMENT_RECOVERY_PAGE_PATH, 'manifest.json', identityWorker]) expectedFiles.add(path);
  for (const tool of tools) need(hash(read(tool.path, 256 * 1024 * 1024)) === tool.sha256, 'build tool changed');
  const files: RecoveryInventoryFile[] = []; let nodes = 0;
  const walk = (relative: string) => {
    for (const name of readdirSync(join(extension, relative)).sort()) {
      need(++nodes <= 4096, 'generated inventory exceeded');
      const child = relative ? relative + '/' + name : name, path = join(extension, child), info = lstatSync(path);
      need(!info.isSymbolicLink(), 'generated symlink refused');
      if (info.isDirectory()) { need([...expectedFiles].some(path => path.startsWith(child + '/')), 'unexpected generated directory'); walk(child); }
      else { need(expectedFiles.has(child), 'unexpected generated file'); const bytes = read(path, 16 * 1024 * 1024); files.push({ path: child, bytes: bytes.length, sha256: hash(bytes) }); }
      need(files.length <= 4096, 'generated inventory exceeded');
    }
  }; walk('');
  need(files.length === expectedFiles.size && files.every(row => expectedFiles.has(row.path)), 'generated output missing');
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const metadata = { schema: 1, kind: selection.kind, ...(options.purpose !== 'storage-smoke' ? {purpose: options.purpose} : {}), ...(qualification ? { qualification } : {}),
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
    extensionDirectory: extension, artifactDigest32: nativeRecoveryInventoryDigest(files), files,
    nativeAdmission: { path: options.admission, sha256: options.admissionSha256 }, product: native.metadata,
    wallet: { javascriptDigest32: hash(walletJs), wasmDigest32: hash(walletWasm) }, tools,
    inputs: [...inputs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, sha256]) => ({ path, sha256 })),
    ...(privateAliceEvidenceSha256===undefined?{}:{privateAliceEvidenceSha256,financialAuthority:false}),
    scope: selection.scope };
  writeFileSync(join(options.out, 'build.json'), JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await buildNativeSettlementRecovery(admitNativeRecoveryBuild(process.argv.slice(2))); }
  catch (error) {
    const failure = nativeRecoveryBuildFailure(error);
    process.stderr.write('Recovery extension build refused: ' + failure.kind + ': ' + failure.cause
      + '. Retain any output for inspection.\n'); process.exitCode = 1;
  }
}
