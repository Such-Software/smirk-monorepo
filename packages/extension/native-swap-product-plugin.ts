import {nativeHistoricalTupleMatches} from '../core/src/internal/native-historical-product';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { assertNativeProductExports, FOLLOWER_PRODUCT_SELECTOR, FOLLOWER_RECOVERY_PRODUCT_SELECTOR, REVERSE_PRODUCT_SELECTOR, type NativeProductMetadata } from './src/popup/native-swap-product-policy';
import { currentPrivateDesktopCandidatePin, type PrivateDesktopCandidatePin } from '../core/src/internal/native-private-desktop-candidate';
import { currentPrivateBrowserCandidatePin, type PrivateBrowserCandidatePin } from '../core/src/internal/native-private-browser-candidate';
import { reviewedPrivateC8ReadyHistory } from '../core/src/internal/native-private-c8-history';
import { reviewedOrdinaryLeaderAdmission, reviewedOrdinaryDesktopLeaderAdmission, reviewedHistoricalLeaderSupport, reviewedHistoricalDesktopLeaderSupport } from '../core/src/internal/native-ordinary-leader-admission';
import { reviewedOrdinaryBrowserFollowerAdmission, reviewedOrdinaryDesktopFollowerAdmission, reviewedHistoricalBrowserFollowerSupport, reviewedHistoricalDesktopFollowerSupport } from '../core/src/internal/native-ordinary-follower-admission';
import { reviewedOrdinaryBrowserReverseMakerAdmission, reviewedOrdinaryDesktopReverseMakerAdmission, reviewedOrdinaryBrowserReverseRequesterAdmission, reviewedOrdinaryDesktopReverseRequesterAdmission, reviewedHistoricalBrowserReverseMakerSupport, reviewedHistoricalDesktopReverseMakerSupport, reviewedHistoricalBrowserReverseRequesterSupport, reviewedHistoricalDesktopReverseRequesterSupport, parseOrdinaryReverseSupport } from '../core/src/internal/native-ordinary-reverse-admission';
import { DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE, DISABLED_READY_BACKUP_CONTINUITY_MODULE } from './native-swap-product-disabled-config';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CONFIG = '\0smirk-native-swap-config', PRODUCT = '\0smirk-native-swap-product';
const PRIVATE_DESKTOP_DEFINE = 'import.meta.__SMIRK_PRIVATE_DESKTOP_REVERSE_REQUESTER__';
const PRIVATE_CHROME_DEFINE = 'import.meta.__SMIRK_PRIVATE_CHROME_REVERSE_REQUESTER__';
export const PRIVATE_ALICE_CREATED_ARCHIVE_MODE='private-alice-created-archive';
export const PRIVATE_ALICE_CREATED_COLD_VERIFICATION_MODE='private-alice-created-cold-verification';
export function isPrivateAliceCreatedRecoveryMode(mode:string):mode is typeof PRIVATE_ALICE_CREATED_ARCHIVE_MODE|typeof PRIVATE_ALICE_CREATED_COLD_VERIFICATION_MODE {
  return mode===PRIVATE_ALICE_CREATED_ARCHIVE_MODE||mode===PRIVATE_ALICE_CREATED_COLD_VERIFICATION_MODE;
}
const ALICE_CREATED_EVIDENCE_SHA256='0c38cf95cf000d97d3ab4c25e119c74b01e5399a94d816fc465cf7d61c7680f0';
const PRIVATE_LTC_HISTORY_DEFINE = 'import.meta.__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__';
const ORDINARY_PRODUCT_DEFINE = 'import.meta.__SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__';
/** Admission rows derived from the product this build actually compiled; see core native-build-admission. */
const FUNDED_RECOVERY_QA_DEFINE = 'import.meta.__SMIRK_QUALIFY_V032_FUNDED_FOLLOWER__';
const BUILD_ADMISSION_DEFINE = 'import.meta.__SMIRK_NATIVE_BUILD_ADMISSION__';
const CHROME_EXTENSION_ID = 'gcloijobmhcjmacnogighdjaphmimhbl';
function buildAdmissionDefine(metadata:NativeProductMetadata,walletWasmSha256:string,surface:'browser'|'desktop'):string {
  const source={nativeInputsDigest32:metadata.sourceManifestSha256,productWasmDigest32:metadata.wasmSha256,productGlueDigest32:metadata.moduleSha256,walletWasmDigest32:walletWasmSha256};
  const reviewSha256=createHash('sha256').update(JSON.stringify({surface,source})).digest('hex');
  const platform=surface==='browser'?{surface,extensionId:CHROME_EXTENSION_ID}
    :{surface,appVersion:(JSON.parse(readFileSync(resolve(ROOT,'packages/desktop/package.json'),'utf8')) as {version:string}).version,bundleTypes:['app','appimage','deb','rpm','msi','nsis']};
  return JSON.stringify(JSON.stringify({...platform,reviewSha256,source}));
}
/** Freeze the generated origin entry before the evaluated product module can escape. */
export function freezeFollowerOriginModule(source:string,selector:string):string {
  const base=source+`

;{
  const methods=["refundHistoryRequest","observeRefundHistory"].map(name=>Object.getOwnPropertyDescriptor(PlatformLeaderSettlement.prototype,name));
  if(methods.some(Boolean)&&methods.some(method=>typeof method?.value!=="function"))throw new Error("Native refund history ABI refused.");
}
;for(const [cls,required] of [
  [PlatformLeaderSettlement,["metadata","ltcEvidenceRequest","sweepInclusionRequest","observeSettledSources","originalChildIdentity","free","__destroy_into_raw"]],
  [PlatformSettledSources,["inspect","free","__destroy_into_raw"]]
]){for(const name of required)if(typeof Object.getOwnPropertyDescriptor(cls.prototype,name)?.value!=="function")throw new Error("Native settlement class ABI refused.");Object.freeze(cls.prototype);Object.freeze(cls);}
`;
  if(selector!==FOLLOWER_RECOVERY_PRODUCT_SELECTOR&&selector!==REVERSE_PRODUCT_SELECTOR)return base;
  const reverse=selector===REVERSE_PRODUCT_SELECTOR;
  return base+`
;for(const [cls,required] of [
  [PlatformFollowerFundingOrigin,["consumeWithActor","free","__destroy_into_raw"]],
  [PlatformOwnedFollower,["recoveryPreparation","recoveryLtcRequest","recoveryWatchRequest","issueRecovery"]],
  [PlatformFollowerRecoveryIssued,["locator","create","free","__destroy_into_raw"]],
  [PlatformFollowerRecovery,["metadata","archive","authenticateArchive","fundingCurrent","fundingMetadata","reserveOnce","signedDepositOnce","close","free","__destroy_into_raw"]],
  ${reverse?'[PlatformReverseMaker,["observe", "transportBinding", "prepareOfferOnce", "inspectConnect", "answerConnectOnce", "inspectIntent", "acceptIntentOnce", "close", "free", "__destroy_into_raw"]],\n  [PlatformReverseRequester,["observe", "transportBinding", "prepareConnectOnce", "inspectAck", "acceptAckOnce", "prepareIntentOnce", "inspectReverseAcceptFrame", "acceptReverseOnce", "close", "free", "__destroy_into_raw"]],\n  [PlatformReverseLeader,["preview", "completeInitialLeader", "materializeLeader", "inspectLeaderRecovery", "prepareLeaderRecovery", "previewFundedLeader", "prepareFundedLeader", "recoveryCatalogSupported", "close", "free", "__destroy_into_raw"]],\n  [PlatformReverseFollowerFundingOrigin,["consumeWithActor", "free", "__destroy_into_raw"]],\n  [PlatformReverseLeaderFundingOrigin,["consumeWithActor", "free", "__destroy_into_raw"]]':''}
]){for(const name of required)if(typeof Object.getOwnPropertyDescriptor(cls.prototype,name)?.value!=="function")throw new Error("Native follower class ABI refused.");Object.freeze(cls.prototype);Object.freeze(cls);}
`;
}

const ordinaryProductIdentity=(metadata:NativeProductMetadata,surface:'browser'|'desktop')=>JSON.stringify({surface,sourceCommit40:metadata.buildSourceCommit,nativeInputsDigest32:metadata.sourceManifestSha256,productWasmDigest32:metadata.wasmSha256,productGlueDigest32:metadata.moduleSha256});
const CLIENT_SOURCE_DEFINE = 'import.meta.__SMIRK_FIRST_NATIVE_LEADER_CLIENT_SOURCE_COMMIT40__';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const hex = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const admissionCauses=new WeakMap<object,string>();
export function nativeProductAdmissionRefusalCause(error:unknown):string|undefined{return error&&typeof error==='object'?admissionCauses.get(error):undefined;}
function need(v: unknown, cause: string): asserts v { if (!v){const error=new Error(cause);admissionCauses.set(error,cause);throw error;} }
function exact(v: unknown, keys: readonly string[]): asserts v is Record<string, unknown> {
  need(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(key => keys.includes(key))
    && keys.every(key => Object.hasOwn(v, key)), 'Native product admission has an invalid schema.');
}
/** Windows reports projected POSIX bits, not ACLs. Public artifact hashes remain mandatory. A group-writable ancestor owned by root or this user is accepted (an external build volume root is usually 0775); world-writable ancestors and symlinks are refused. */
export function nativeProductPathStatAllowed(info: {isSymbolicLink():boolean;uid:number;mode:number}, platform:NodeJS.Platform, temporaryRoot=false):boolean {
  if(info.isSymbolicLink())return false;
  if(platform==='win32')return true;
  return [0,process.getuid?.()].includes(info.uid)&&(!(info.mode&0o002)||temporaryRoot&&info.uid===0&&Boolean(info.mode&0o1000));
}
export function nativeProductCanonicalPath(path:string,platform:NodeJS.Platform):boolean {
  const paths=platform==='win32'?win32:{isAbsolute,resolve};
  return !/[\0\r\n]/.test(path)&&paths.isAbsolute(path)&&paths.resolve(path)===path&&(platform!=='win32'||/^[A-Za-z]:[\\/]/.test(path));
}
function read(path: string, max: number): Buffer {
  need(nativeProductCanonicalPath(path,process.platform), 'Native product input requires an absolute canonical path.');
  for (let part = path; ; part = dirname(part)) {
    const info = lstatSync(part);
    need(nativeProductPathStatAllowed(info,process.platform,['/private/tmp','/tmp'].includes(part)),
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
  need(value.schema === 1 && (value.selector === 'browser-funded-leader' || value.selector === FOLLOWER_PRODUCT_SELECTOR || value.selector === FOLLOWER_RECOVERY_PRODUCT_SELECTOR || value.selector === REVERSE_PRODUCT_SELECTOR) && value.bindingsVersion === '0.2.121'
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

/** Full client source identity is distinct from the admitted native artifact build source. */
export function captureNativeClientSource(root: string): Readonly<{ sourceCommit40: string; check(): void }> {
  need(isAbsolute(root) && resolve(root) === root && realpathSync(root) === root, 'Client source root must be canonical.');
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
  const git = (operation: 'repository-root' | 'commit' | 'tracked-status', args: readonly string[]): string => {
    try { return execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8', timeout: 5000,
      maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
    catch (error) {
      // Read only own subprocess metadata, never stderr, message, stack or accessors.
      const own = (key: string): unknown => {
        try { if (error !== null && typeof error === 'object') return Object.getOwnPropertyDescriptor(error, key)?.value; }
        catch { /* An unreadable diagnostic remains unknown. */ }
        return undefined;
      };
      const code = own('code'), status = own('status'), signal = own('signal');
      const signals = ['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGHUP', 'SIGQUIT', 'SIGPIPE', 'SIGILL', 'SIGTRAP', 'SIGFPE', 'SIGXCPU', 'SIGXFSZ'];
      const outcome = Object.freeze(code === 'ENOENT' ? { kind: 'missing-executable' as const }
        : code === 'ETIMEDOUT' ? { kind: 'timeout' as const }
        : code === 'ENOBUFS' || code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? { kind: 'output-bound' as const }
        : code === 'EACCES' || code === 'EPERM' ? { kind: 'permission' as const, code }
        : typeof status === 'number' && Number.isSafeInteger(status) && status >= 0 && status <= 255 ? { kind: 'exit' as const, status }
        : typeof signal === 'string' && signals.includes(signal) ? { kind: 'signal' as const, signal }
        : { kind: 'unknown' as const });
      const label = outcome.kind === 'exit' ? `exit ${outcome.status}` : outcome.kind === 'signal' ? outcome.signal : outcome.kind;
      throw new Error(`Client source Git ${operation} refused: ${label}.`, { cause: Object.freeze({ operation, outcome }) });
    }
  };
  const read = (): string => {
    need(realpathSync(git('repository-root', ['rev-parse', '--show-toplevel'])) === root, 'Client source requires its actual repository root.');
    const head = git('commit', ['rev-parse', '--verify', 'HEAD']);
    need(/^[0-9a-f]{40}$/.test(head), 'Client source requires a full Git commit.');
    need(git('tracked-status', ['status', '--porcelain=v1', '--untracked-files=no', '--ignore-submodules=none']) === '',
      'Client source tracked files must be clean.');
    return head;
  };
  const sourceCommit40 = read();
  return Object.freeze({ sourceCommit40, check() {
    need(read() === sourceCommit40, 'Client source commit changed during build.');
  } });
}

/** Fixed, independently reviewed rows only; no caller chooses a digest or role. */
export function validatePrivateDesktopCandidate(pin:Readonly<PrivateDesktopCandidatePin>|null,bytes:Uint8Array,metadata:NativeProductMetadata,walletSha256:string):string {
  need(pin,'Private desktop candidate source selection is closed.');
  need(metadata.selector===REVERSE_PRODUCT_SELECTOR&&hex(pin.evidenceSha256),'Private desktop candidate product is not admitted.');
  need(digest(bytes)===pin.evidenceSha256,'Private desktop candidate evidence digest differs.');
  const evidence=parse(Buffer.from(bytes));exact(evidence,['schema','kind','initial','historical']);
  need(evidence.schema===1&&evidence.kind==='private-desktop-reverse-requester-candidate'&&JSON.stringify(evidence.initial)===JSON.stringify(pin.initial)&&JSON.stringify(evidence.historical)===JSON.stringify(pin.historical),'Private desktop candidate evidence differs from source.');
  const initial=parseOrdinaryReverseSupport(pin.initial,'ordinary-reverse-requester'),historical=parseOrdinaryReverseSupport(pin.historical,'historical-reverse-requester');
  need(initial.surface==='desktop'&&historical.surface==='desktop'&&initial.appIdentifier==='cash.smirk.wallet'&&historical.appIdentifier===initial.appIdentifier&&initial.appVersion==='0.3.2'&&historical.appVersion===initial.appVersion&&initial.windowLabel==='main'&&historical.windowLabel===initial.windowLabel&&JSON.stringify(initial.bundleTypes)==='[\"app\"]'&&JSON.stringify(historical.bundleTypes)===JSON.stringify(initial.bundleTypes)&&initial.reviewSha256===historical.reviewSha256&&JSON.stringify(initial.source)===JSON.stringify(historical.source)&&JSON.stringify(initial.source)===JSON.stringify({nativeInputsDigest32:metadata.sourceManifestSha256,productWasmDigest32:metadata.wasmSha256,productGlueDigest32:metadata.moduleSha256,walletWasmDigest32:initial.source.walletWasmDigest32,algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'}),'Private desktop candidate source differs from product.');
  need(walletSha256===initial.source.walletWasmDigest32,'Private desktop wallet artifact differs.');
  return JSON.stringify({evidenceSha256:pin.evidenceSha256,initial:pin.initial,historical:pin.historical});
}

/** Source-selected authoring and historical support are separate release facts. */
export function validatePrivateBrowserCandidate(pin:Readonly<PrivateBrowserCandidatePin>|null,bytes:Uint8Array,metadata:NativeProductMetadata,walletSha256:string):string {
  return privateBrowserDefines(pin,bytes,metadata,walletSha256).candidate;
}
function privateBrowserDefines(pin:Readonly<PrivateBrowserCandidatePin>|null,bytes:Uint8Array,metadata:NativeProductMetadata,walletSha256:string) {
  need(pin&&hex(pin.evidenceSha256)&&hex(pin.walletFingerprint),'Private Chrome source selection is closed.');
  need(metadata.selector===REVERSE_PRODUCT_SELECTOR&&digest(bytes)===pin.evidenceSha256,'Private Chrome product or evidence differs.');
  const evidence=parse(Buffer.from(bytes));exact(evidence,['schema','kind','wallet','walletFingerprint','initial','historical',
    ...(Object.hasOwn(evidence,'retainedLtcHistory')?['retainedLtcHistory']:[])]);
  need(evidence.schema===1&&evidence.kind==='private-chrome-p8-reverse-requester'
    &&evidence.walletFingerprint===pin.walletFingerprint&&JSON.stringify(evidence.initial)===JSON.stringify(pin.initial)
    &&JSON.stringify(evidence.historical)===JSON.stringify(pin.historical),'Private Chrome evidence differs from source.');
  const initial=parseOrdinaryReverseSupport(pin.initial,'ordinary-reverse-requester'),historical=parseOrdinaryReverseSupport(pin.historical,'historical-reverse-requester');
  need(initial.surface==='browser'&&historical.surface==='browser'&&initial.extensionId===historical.extensionId
    &&initial.reviewSha256===historical.reviewSha256&&JSON.stringify(initial.source)===JSON.stringify(historical.source)
    &&JSON.stringify(initial.source)===JSON.stringify({nativeInputsDigest32:metadata.sourceManifestSha256,productWasmDigest32:metadata.wasmSha256,
      productGlueDigest32:metadata.moduleSha256,walletWasmDigest32:walletSha256,algorithmId:initial.source.algorithmId}),'Private Chrome source tuple differs.');
  const limits=(initial as import('../core/src/internal/native-ordinary-reverse-admission').OrdinaryReverseAdmission).limits;
  const approved:Readonly<Record<string,typeof limits>>={
    'BasicSwap/LTC-WOW/reverse-settlement/v1':{ltcPrincipalAtoms:'110000',wowPrincipalAtoms:'11000000000',ltcFundingFeeAtoms:'10000',wowDepositFeeAtoms:'2000000000',wowSweepFeeAtoms:'2000000000'},
    'BasicSwap/BTC-XMR/reverse-settlement/v1':{ltcPrincipalAtoms:'100001',wowPrincipalAtoms:'1000000001',ltcFundingFeeAtoms:'10000',wowDepositFeeAtoms:'100000000',wowSweepFeeAtoms:'100000000'},
  };
  const wallet=initial.source.algorithmId==='BasicSwap/LTC-WOW/reverse-settlement/v1'?'alice':initial.source.algorithmId==='BasicSwap/BTC-XMR/reverse-settlement/v1'?'bob':null;
  need(wallet!==null&&evidence.wallet===wallet,'Private Chrome pair wallet differs.');
  const minimum=wallet==='alice'&&reviewedPrivateC8ReadyHistory?.evidenceSha256===pin.evidenceSha256
    &&typeof reviewedPrivateC8ReadyHistory.fundingOfferWireDigest32==='string'
    &&/^(?!0{64}$)[0-9a-f]{64}$/.test(reviewedPrivateC8ReadyHistory.fundingOfferWireDigest32)
    &&reviewedPrivateC8ReadyHistory.fundingOfferWireDigest32!=="216563a36fbc471fd3318427e2c1c667a58e4db59d8311db4c9a86c5612962c8";
  const expected=minimum?{ltcPrincipalAtoms:'100001',wowPrincipalAtoms:'10000100000',ltcFundingFeeAtoms:'2500',
    wowDepositFeeAtoms:'2000000000',wowSweepFeeAtoms:'2000000000'}:approved[initial.source.algorithmId];
  need(expected&&Object.entries(expected).every(([key,value])=>limits[key as keyof typeof limits]===value),'Private Chrome pair limits differ.');
  return {candidate:JSON.stringify(pin),history:privateLtcHistoryDefine(evidence,pin)};
}

function privateLtcHistoryDefine(evidence:Record<string,unknown>,pin:Readonly<PrivateBrowserCandidatePin>):string {
  if(!Object.hasOwn(evidence,'retainedLtcHistory'))return 'null';
  const history=evidence.retainedLtcHistory;
  exact(history,['schema','refundCaseId','unsignedCaseId','historyIdsReceiptSha256','externalHistoryReceiptSha256','originalInputReceipt',
    ...(history&&typeof history==='object'&&Object.hasOwn(history,'createdPacket')?['createdPacket']:[]),
    ...(history&&typeof history==='object'&&Object.hasOwn(history,'createdArchivePacketSha256')?['createdArchivePacketSha256']:[]),
    ...(history&&typeof history==='object'&&Object.hasOwn(history,'c8InputReceipt')?['c8InputReceipt']:[])]);
  need(evidence.wallet==='alice'&&pin.initial.source.algorithmId==='BasicSwap/LTC-WOW/reverse-settlement/v1'&&history.schema===1
    &&hex(history.refundCaseId)&&hex(history.unsignedCaseId)&&history.refundCaseId!==history.unsignedCaseId
    &&history.historyIdsReceiptSha256==='d2f87024b3a6d33a04cb7f4288bc513573c76dd4adeef21932e6e94da46c5b32'
    &&history.externalHistoryReceiptSha256==='aa87daf9cb347c9e7af163df403f0c210bc85c3b8fbbbd4ea02edfec953e0840'
    &&typeof history.originalInputReceipt==='string'&&history.originalInputReceipt.length<=4096
    &&digest(Buffer.from(history.originalInputReceipt))==='94a3737bf991b511d70b8e8d9ce3b92535ec99b22b24a26cc04b24d5ac0a6e5c',
    'Private LTC history lacks exact Alice and observation evidence.');
  if(Object.hasOwn(history,'createdPacket'))need(typeof history.createdPacket==='string'&&history.createdPacket.length<=4096
    &&digest(Buffer.from(history.createdPacket))==='b83e6e17011458a493172b6c7abf79822e013984b185f1e72f17cd30b4e8ce81',
    'Private LTC pre-Ready archival packet differs.');
  if(Object.hasOwn(history,'createdArchivePacketSha256'))need(typeof history.createdPacket==='string'
    &&history.createdArchivePacketSha256===digest(Buffer.from(history.createdPacket)),
    'Private archive copy lacks matching source-bound archival evidence.');
  const c8 = reviewedPrivateC8ReadyHistory?.evidenceSha256===pin.evidenceSha256 ? reviewedPrivateC8ReadyHistory : null;
  const c8Receipt = history.c8InputReceipt;
  if (c8 || Object.hasOwn(history,'c8InputReceipt')) {
    need(c8!==null && c8.c8CaseId!==history.refundCaseId && c8.c8CaseId!==history.unsignedCaseId
      && c8.refundCaseId===history.refundCaseId && c8.unsignedCaseId===history.unsignedCaseId
      && typeof c8Receipt==='string' && c8Receipt.length<=4096 && digest(Buffer.from(c8Receipt))===c8.inputReceiptSha256
      && Object.hasOwn(history,'createdArchivePacketSha256'),'Private C8 Ready history evidence differs.');
  }
  return JSON.stringify({evidenceSha256:pin.evidenceSha256,refundCaseId:history.refundCaseId,
    unsignedCaseId:history.unsignedCaseId,originalInputReceipt:history.originalInputReceipt,
    ...(c8?{c8InputReceipt:c8Receipt,c8InputReceiptSha256:c8.inputReceiptSha256}:{}),
    ...(typeof history.createdPacket==='string'?{createdPacket:history.createdPacket}:{}),
    ...(typeof history.createdArchivePacketSha256==='string'?{createdArchivePacketSha256:history.createdArchivePacketSha256}:{})});
}

export function publicNativeReleaseRoles(tuple?:unknown,surface:'browser'|'desktop'='browser') {
  const initial = {reviewedOrdinaryLeaderAdmission, reviewedOrdinaryDesktopLeaderAdmission,
    reviewedOrdinaryBrowserFollowerAdmission, reviewedOrdinaryDesktopFollowerAdmission,
    reviewedOrdinaryBrowserReverseMakerAdmission, reviewedOrdinaryDesktopReverseMakerAdmission,
    reviewedOrdinaryBrowserReverseRequesterAdmission, reviewedOrdinaryDesktopReverseRequesterAdmission};
  const historical = {reviewedHistoricalLeaderSupport, reviewedHistoricalDesktopLeaderSupport,
    reviewedHistoricalBrowserFollowerSupport, reviewedHistoricalDesktopFollowerSupport,
    reviewedHistoricalBrowserReverseMakerSupport, reviewedHistoricalDesktopReverseMakerSupport,
    reviewedHistoricalBrowserReverseRequesterSupport, reviewedHistoricalDesktopReverseRequesterSupport};
  void initial;
  // Initial authoring is open: every role admits the exact product this build compiled (see buildAdmissionDefine).
  // The per-surface names below are the hand-pinned rows, which remain only as a fallback for builds without a product.
  const open=Object.keys(initial).filter(name=>surface==='browser'?!/Desktop/.test(name):/Desktop/.test(name)).sort();
  return Object.freeze({initial: Object.freeze(tuple===undefined?[] as string[]:open), historical: Object.freeze(Object.entries(historical)
    .filter(([, row]) => nativeHistoricalTupleMatches(row,tuple,surface)).map(([name]) => name).sort())});
}

/** Shared desktop/extension boundary. Absence of explicit evidence emits no product. */
export function readPrivateAliceColdEvidence(path:string):Buffer {
  const bytes=read(path,128*1024);
  const sha=digest(bytes);
  need(sha===ALICE_CREATED_EVIDENCE_SHA256||sha===reviewedPrivateC8ReadyHistory?.evidenceSha256,
    'Private Alice cold archive evidence digest differs.');
  return bytes;
}
type PrivateAliceColdInput=Readonly<{evidencePath:string;walletWasmPath:string;
  mode:typeof PRIVATE_ALICE_CREATED_ARCHIVE_MODE|typeof PRIVATE_ALICE_CREATED_COLD_VERIFICATION_MODE}>;
export function nativeSwapProductPlugin(surface:'browser'|'desktop'='browser',privateAliceCold?:PrivateAliceColdInput): Plugin {
  const privateAliceArchivePath=privateAliceCold?.evidencePath;
  const publicRelease = process.env.SMIRK_PUBLIC_RELEASE;
  need(publicRelease === undefined || publicRelease === '1', 'Public release mode is invalid.');
  need(!publicRelease || !process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE, 'Public release refuses a private desktop selector.');
  need(!publicRelease || !process.env.SMIRK_PRIVATE_CHROME_CANDIDATE, 'Public release refuses a private Chrome selector.');
  let fundedRecoveryQA = false;
  let publicRoles = publicRelease ? publicNativeReleaseRoles(undefined,surface) : undefined;
  let runtimeWalletSha256:string|undefined;
  const releaseTuple=()=>admitted&&runtimeWalletSha256?{nativeInputsDigest32:admitted.metadata.sourceManifestSha256,productWasmDigest32:admitted.metadata.wasmSha256,productGlueDigest32:admitted.metadata.moduleSha256,walletWasmDigest32:runtimeWalletSha256}:undefined;
  const admissionPath = process.env.SMIRK_NATIVE_SWAP_ADMISSION;
  const admissionSha = process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  const candidatePath = process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE;
  const chromePath=process.env.SMIRK_PRIVATE_CHROME_CANDIDATE;
  need(!chromePath||!candidatePath,'Private Chrome and desktop selectors cannot be combined.');
  need(privateAliceArchivePath===undefined||(!chromePath&&!candidatePath&&!publicRelease),
    'Private Alice cold recovery cannot be combined with a product release or another candidate.');
  let chromeDefine='null',privateHistoryDefine='null',chromeEvidenceSha256:string|undefined;
  let candidateDefine:string='null', candidateEvidenceSha256:string|undefined, candidateWalletSha256:string|undefined, publicWalletSha256:string|undefined, publicWalletJavascriptSha256:string|undefined;
  const checkCandidate=()=>{
    need(resolvedConfiguration?.define?.[FUNDED_RECOVERY_QA_DEFINE] === (fundedRecoveryQA ? 'true' : undefined), 'Funded recovery QA selector changed.');
    if(publicWalletSha256)need(digest(read(resolve(ROOT,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm'),32*1024*1024))===publicWalletSha256,'Public wallet input changed.');
    if(publicWalletJavascriptSha256)need(digest(read(resolve(ROOT,'crates/smirk-wasm/pkg/smirk_wasm.js'),4*1024*1024))===publicWalletJavascriptSha256,'Public wallet JavaScript input changed.');
    const selected=resolvedConfiguration?.define?.[PRIVATE_DESKTOP_DEFINE];
    need(selected===candidateDefine, 'Private desktop candidate define changed.');
    need(resolvedConfiguration?.define?.[PRIVATE_CHROME_DEFINE]===chromeDefine,'Private Chrome candidate define changed.');
    need(resolvedConfiguration?.define?.[PRIVATE_LTC_HISTORY_DEFINE]===privateHistoryDefine,'Private LTC history define changed.');
    if(chromeEvidenceSha256!==undefined){need(surface==='browser'&&resolvedConfiguration?.root===resolve(ROOT,'packages/extension')
      &&resolvedConfiguration.configFile===resolve(ROOT,'packages/extension/vite.config.ts')&&chromePath
      &&digest(read(chromePath,128*1024))===chromeEvidenceSha256,'Private Chrome build or evidence changed.');
      need(runtimeWalletSha256&&digest(read(resolve(ROOT,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm'),32*1024*1024))===runtimeWalletSha256,'Private Chrome wallet changed.');}
    if(privateAliceArchivePath!==undefined){
      need(surface==='browser'&&resolvedConfiguration?.root===ROOT&&!resolvedConfiguration.configFile
        &&readPrivateAliceColdEvidence(privateAliceArchivePath).length>0,
        'Private Alice cold recovery configuration or evidence changed.');
      need(runtimeWalletSha256&&digest(read(privateAliceCold!.walletWasmPath,32*1024*1024))===runtimeWalletSha256,
        'Private Alice cold recovery wallet artifact changed.');
    }
    if(candidateEvidenceSha256!==undefined){need(surface==='desktop'&&resolvedConfiguration?.root===resolve(ROOT,'packages/desktop')&&resolvedConfiguration.configFile===resolve(ROOT,'packages/desktop/vite.config.ts'),'Private desktop candidate build surface changed.');need(candidatePath&&candidateEvidenceSha256&&digest(read(candidatePath,128*1024))===candidateEvidenceSha256,'Private desktop candidate evidence changed.');need(candidateWalletSha256&&digest(read(resolve(ROOT,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm'),32*1024*1024))===candidateWalletSha256,'Private desktop wallet artifact changed.');}
  };
  let admitted: Admission | undefined, wasmAsset: string | undefined;
  let clientSource: ReturnType<typeof captureNativeClientSource> | undefined;
  let resolvedConfiguration: { readonly define?: Record<string, unknown> | undefined;readonly root?:string;readonly configFile?:string|false|undefined } | undefined;
  let command = '';
  return {
    name: 'native-swap-product',
    config(config, environment) {
      need(![FUNDED_RECOVERY_QA_DEFINE,CLIENT_SOURCE_DEFINE,ORDINARY_PRODUCT_DEFINE,PRIVATE_DESKTOP_DEFINE,PRIVATE_CHROME_DEFINE,PRIVATE_LTC_HISTORY_DEFINE]
        .some(key=>Object.hasOwn(config.define??{},key)), 'Client source define is owned by the fixed producer.');
      fundedRecoveryQA = environment.mode === 'v032-funded-follower-qa';
      if (fundedRecoveryQA) {
        need(surface === 'browser' && environment.command === 'build' && admissionPath && !publicRelease &&
          !privateAliceCold && !candidatePath && !chromePath, 'Funded recovery QA requires an isolated Chromium build with a native product.');
      }
      need(!chromePath||(surface==='browser'&&environment.mode==='private-chrome-p8'&&environment.command==='build'&&admissionPath),'Private Chrome requires its fixed normal Chrome build.');
      need(isPrivateAliceCreatedRecoveryMode(environment.mode)===(privateAliceCold!==undefined)
        &&(privateAliceCold===undefined||privateAliceCold.mode===environment.mode
          &&surface==='browser'&&environment.command==='build'&&admissionPath),
        'Private Alice cold recovery requires the dedicated recovery build and bound evidence.');
      need(Boolean(admissionPath) === Boolean(admissionSha), 'Native product admission requires both its path and expected digest.');
      need(!candidatePath || surface==='desktop', 'Private candidate is restricted to the desktop build.');
      need(!candidatePath || admissionPath, 'Private desktop candidate requires the native product.');
      if(candidatePath)need(currentPrivateDesktopCandidatePin(),'Private desktop candidate source selection is closed.');
      if (!admissionPath) return {define:{[PRIVATE_DESKTOP_DEFINE]:candidateDefine,[PRIVATE_CHROME_DEFINE]:chromeDefine,[PRIVATE_LTC_HISTORY_DEFINE]:privateHistoryDefine}};
      need(environment.command === 'build', 'Native product admission supports explicit builds only.');
      admitted = readNativeProductAdmission(admissionPath, admissionSha!);
      try{runtimeWalletSha256=digest(read(privateAliceCold?.walletWasmPath??resolve(ROOT,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm'),32*1024*1024));}catch(error){if(publicRelease||candidatePath||chromePath||privateAliceCold)throw error;}
      if(privateAliceArchivePath!==undefined){
        const bytes=readPrivateAliceColdEvidence(privateAliceArchivePath);
        const value=privateBrowserDefines(currentPrivateBrowserCandidatePin(digest(bytes)),
          bytes,admitted.metadata,runtimeWalletSha256!);
        const selected=parse(Buffer.from(value.history));
        need(selected&&typeof selected==='object'&&Object.hasOwn(selected,'createdArchivePacketSha256'),
          'Private Alice cold recovery archival packet is absent.');
        privateHistoryDefine=JSON.stringify({...selected,createdRecoveryOnly:true,
          ...(privateAliceCold?.mode===PRIVATE_ALICE_CREATED_COLD_VERIFICATION_MODE?{createdColdNetwork:true}:{})});
      }
      if(chromePath){const bytes=read(chromePath,128*1024),pin=currentPrivateBrowserCandidatePin(digest(bytes));need(pin,'Private Chrome source selection is closed.');
        const defines=privateBrowserDefines(pin,bytes,admitted.metadata,runtimeWalletSha256!);
        chromeDefine=defines.candidate;privateHistoryDefine=defines.history;chromeEvidenceSha256=pin.evidenceSha256;}
      if(publicRelease){publicWalletSha256=digest(read(resolve(ROOT,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm'),32*1024*1024));publicWalletJavascriptSha256=digest(read(resolve(ROOT,'crates/smirk-wasm/pkg/smirk_wasm.js'),4*1024*1024));}
      if(candidatePath){
        const pin=currentPrivateDesktopCandidatePin();need(pin,'Private desktop candidate source selection is closed.');
        const bytes=read(candidatePath,128*1024);candidateWalletSha256=digest(read(resolve(ROOT,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm'),32*1024*1024));
        candidateDefine=validatePrivateDesktopCandidate(pin,bytes,admitted.metadata,candidateWalletSha256);candidateEvidenceSha256=pin.evidenceSha256;
      }
      if(publicRelease)publicRoles=publicNativeReleaseRoles(releaseTuple(),surface);
      clientSource = captureNativeClientSource(ROOT);
      return { define: { ...(fundedRecoveryQA ? { [FUNDED_RECOVERY_QA_DEFINE]: 'true' } : {}), [CLIENT_SOURCE_DEFINE]: JSON.stringify(clientSource.sourceCommit40),[ORDINARY_PRODUCT_DEFINE]:ordinaryProductIdentity(admitted.metadata,surface),
        [PRIVATE_DESKTOP_DEFINE]:candidateDefine,[PRIVATE_CHROME_DEFINE]:chromeDefine,[PRIVATE_LTC_HISTORY_DEFINE]:privateHistoryDefine } };
    },
    configResolved(config) {
      resolvedConfiguration = config;
      command = config.command;
      checkCandidate();
      if (admitted) {
        need(clientSource && config.define?.[CLIENT_SOURCE_DEFINE] === JSON.stringify(clientSource.sourceCommit40)&&config.define?.[ORDINARY_PRODUCT_DEFINE]===ordinaryProductIdentity(admitted.metadata,surface),
          'Client source define changed after fixed producer selection.');
        clientSource.check();
      } else need(!Object.hasOwn(config.define ?? {}, CLIENT_SOURCE_DEFINE)&&!Object.hasOwn(config.define??{},ORDINARY_PRODUCT_DEFINE), 'Disabled product has no client source define.');
    },
    buildStart() {
      checkCandidate();
      need(Boolean(admissionPath) === Boolean(admissionSha), 'Native product admission requires both its path and expected digest.');
      if (!admissionPath) return;
      need(command === 'build', 'Native product admission supports explicit builds only.');
      need(admitted && clientSource, 'Native product source was not captured by the fixed producer.');
      need(resolvedConfiguration?.define?.[CLIENT_SOURCE_DEFINE] === JSON.stringify(clientSource.sourceCommit40)&&resolvedConfiguration.define?.[ORDINARY_PRODUCT_DEFINE]===ordinaryProductIdentity(admitted.metadata,surface), 'Client source define changed during build.');
      clientSource.check(); admitted.check();
      wasmAsset = this.emitFile({ type: 'asset', fileName: 'native-swap/swap_core_bg.wasm', source: admitted.wasm });
      this.emitFile({ type: 'chunk', id: PRODUCT, fileName: 'native-swap/swap_core.js' });
    },
    async resolveId(id, importer) {
      // App aliases run first; custom source-owned builders default to the fixed browser leaf.
      if (id === '@smirk/internal/native-first-leader-platform') return resolve(ROOT, 'packages/extension/src/popup/native-first-leader-platform.ts');
      if (id === '@smirk/internal/native-ordinary-leader-platform') return resolve(ROOT, 'packages/extension/src/popup/native-ordinary-leader-platform.ts');
      if (id === '@smirk/internal/ready-backup-file-platform') return resolve(ROOT, 'packages/extension/src/popup/native-ready-backup-file-platform.ts');
      if (id === '@smirk/internal/protocol-owner-wasm') return resolve(ROOT, 'packages/extension/src/popup/native-swap-product-loader.ts');
      if (id === '@smirk/internal/ready-backup-continuity-qualification') return '\0ready-backup-continuity-qualification';
      if (id.startsWith('@smirk/internal/ready-backup-continuity-qualification/')) throw new Error('Unsupported continuity qualification module.');
      if (id === '@smirk/internal/native-swap-product-config') return CONFIG;
      if (id === PRODUCT || id === CONFIG) return id;
      if (importer !== PRODUCT) return null;
      if (id === '@smirk/internal/protocol-owner') return resolve(ROOT, 'packages/extension/src/popup/protocol-owner.tsx');
      if (id === '@smirk/internal/protocol-bridge-host' || id === '@smirk/internal/protocol-reverse-owner') {
        const core = await this.resolve('@smirk/core', resolve(ROOT, 'packages/extension/src/popup/protocol-owner.tsx'), { skipSelf: true });
        const expected = resolve(ROOT, 'packages/core/dist/index.js');
        need(core && realpathSync(core.id) === realpathSync(expected), 'Native product requires the current compiled core authority.');
        return resolve(dirname(expected), id==='@smirk/internal/protocol-reverse-owner'?'swaps/basicswap/protocol-reverse-owner.js':'swaps/basicswap/protocol-bridge-host.js');
      }
      throw new Error('Native product bindings contain an unadmitted import.');
    },
    load(id) {
      if (id === '\0ready-backup-continuity-qualification') return DISABLED_READY_BACKUP_CONTINUITY_MODULE;
      if (id === PRODUCT) {
        need(admitted, 'Native product was not admitted.');
        return { code: freezeFollowerOriginModule(admitted.module.toString('utf8'),admitted.metadata.selector), map: null };
      }
      if (id === CONFIG) {
        checkCandidate();
        if (admitted) { need(clientSource, 'Client source identity is missing.');
          need(resolvedConfiguration?.define?.[CLIENT_SOURCE_DEFINE] === JSON.stringify(clientSource.sourceCommit40)&&resolvedConfiguration.define?.[ORDINARY_PRODUCT_DEFINE]===ordinaryProductIdentity(admitted.metadata,surface), 'Client source define changed during build.');
          clientSource.check(); }
        return admitted
        ? `export const configuration=Object.freeze({enabled:true,clientSourceCommit40:${JSON.stringify(clientSource!.sourceCommit40)},metadata:Object.freeze(${JSON.stringify(admitted.metadata)}),walletWasmSha256:${JSON.stringify(runtimeWalletSha256)},wasmUrl:import.meta.ROLLUP_FILE_URL_${wasmAsset}});export const loadProduct=()=>import(${JSON.stringify(PRODUCT)});`
        : DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE;
      }
      return null;
    },
    generateBundle: { order: 'post', handler(_options, bundle) {
      checkCandidate();
      const chromePin=chromeEvidenceSha256===undefined?null:currentPrivateBrowserCandidatePin(chromeEvidenceSha256);
      need(chromeEvidenceSha256===undefined||chromePin&&JSON.stringify(chromePin)===chromeDefine,'Private Chrome selected source changed.');
      if (publicRelease) { need(candidateDefine === 'null' && candidateEvidenceSha256 === undefined&&chromeDefine==='null'&&chromeEvidenceSha256===undefined&&privateHistoryDefine==='null', 'Public release contains private authority.'); need(JSON.stringify(publicRoles)===JSON.stringify(publicNativeReleaseRoles(releaseTuple(),surface)), 'Public support projection changed.'); }
      if (!admitted) return;
      need(clientSource, 'Client source identity is missing.');
      need(resolvedConfiguration?.define?.[CLIENT_SOURCE_DEFINE] === JSON.stringify(clientSource.sourceCommit40)&&resolvedConfiguration.define?.[ORDINARY_PRODUCT_DEFINE]===ordinaryProductIdentity(admitted.metadata,surface), 'Client source define changed during build.');
      clientSource.check();
      admitted.check();
      const output = bundle['native-swap/swap_core.js'];
      need(output?.type === 'chunk', 'Native product bundled module is missing.');
      this.emitFile({ type: 'asset', fileName: 'native-swap/provenance.json', source: JSON.stringify({ ...admitted.metadata, clientSourceCommit40: clientSource.sourceCommit40,
        ...(publicRelease ? {publicRelease:true, publicRoles,walletWasmSha256:publicWalletSha256,walletJavascriptSha256:publicWalletJavascriptSha256} : {}),
        bundledModuleSha256: digest(Buffer.from(output.code)), bundledModuleBytes: Buffer.byteLength(output.code),
        bundledJavaScript: Object.values(bundle).filter(value => value.type === 'chunk').map(value => ({fileName:value.fileName,sha256:digest(Buffer.from(value.code))})).sort((a,b)=>a.fileName.localeCompare(b.fileName)), ...(candidateEvidenceSha256===undefined?{}:{candidateEnabled:true,selectedRoles:['ordinary-reverse-requester','historical-reverse-requester'],candidateEvidenceSha256}),
        ...(chromeEvidenceSha256===undefined?{}:{candidateEnabled:true,selectedRoles:['ordinary-reverse-requester','historical-reverse-requester'],candidateEvidenceSha256:chromeEvidenceSha256,privateChrome:true,privateWalletFingerprint:chromePin!.walletFingerprint,privateExtensionId:chromePin!.initial.extensionId,walletWasmSha256:runtimeWalletSha256,releaseQualified:false}), ...(fundedRecoveryQA ? { fundedFollowerRecoveryQA:true, releaseQualified:false } : {}), financialActivation: false }, null, 2) + '\n' });
    } },
  };
}

/**
 * Opens every native swap role for the product this build compiled. Rows are derived from the sealed product and
 * wallet digests, so nothing has to be re-pinned per build. Private cohort builds keep their own selectors.
 */
export function nativeBuildAdmissionPlugin(surface:'browser'|'desktop'='browser'): Plugin {
  const path=process.env.SMIRK_NATIVE_SWAP_ADMISSION,sha=process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256;
  const privateSelector=Boolean(process.env.SMIRK_PRIVATE_CHROME_CANDIDATE||process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE);
  return {
    name: 'native-build-admission',
    config(config, environment) {
      need(!Object.hasOwn(config.define??{},BUILD_ADMISSION_DEFINE), 'Build admission define is owned by the fixed producer.');
      if(!path||!sha||privateSelector||environment.command!=='build'||isPrivateAliceCreatedRecoveryMode(environment.mode))return {define:{[BUILD_ADMISSION_DEFINE]:'undefined'}};
      const admitted=readNativeProductAdmission(path,sha);
      const wallet=digest(read(resolve(ROOT,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm'),32*1024*1024));
      return {define:{[BUILD_ADMISSION_DEFINE]:buildAdmissionDefine(admitted.metadata,wallet,surface)}};
    },
  };
}
