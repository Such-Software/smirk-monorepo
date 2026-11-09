/** Fixed synthetic original-maker backup producer. Never persists an archive or credential. */
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { constants } from 'node:os';
import { constants as fsConstants } from 'node:fs';
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir, lstat, realpath, open } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { admitCoreIdentity } from './basicswap-native-swap-app.mjs';
import { withChromiumNativeFocus, withReadyBackupSavedFileFocus, trackReadyBackupSavedFileRetirement, prepareReadyBackupSavedFilePage } from './basicswap-native-maker-session.mjs';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from '../../core/dist/swaps/basicswap/settlement-backup-format.js';
import { FIRST_ENTRY_FILE_SOURCE, projectFirstEntryFileFlow } from './basicswap-first-entry-file-projection.mjs';
import { projectOrdinaryLeaderInitializers, ordinaryLeaderFixtureSelection, projectLegacyReadyMakerEntrance, assertReadyBackupCombinedProduct } from './basicswap-ordinary-leader-projection.mjs';
import { WOW_INSTALL_POLICY_COMPILED, projectSyntheticWowProducer, projectSyntheticWowInstallation } from './synthetic-wow-installation.mjs';
import { validateExports, FundedGuardRefusal } from '../../../scripts/basicswap-funded-leader-wasm.mjs';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const admitted = new WeakSet(), preparations = new WeakSet(), preparationOptions = new WeakMap();
const savedFileFailureProjections = new WeakMap();
function savedFileFailure(primaryCaught, primary, cleanup, message) {
  const failure=new AggregateError([...(primaryCaught?[primary]:[]),...cleanup],message);
  savedFileFailureProjections.set(failure,Object.freeze({projection:Object.freeze({...cause(primaryCaught?primary:cleanup[0])}),cleanupFailed:cleanup.length>0}));return failure;
}
export const READY_BACKUP_RUN_SCOPE = Object.freeze({archiveAuthenticationClaim:false, description:'Attempt to authenticate a synthetic original-product prefunding archive in browser RAM. Authentication is credited only by the separately validated result. No privileged Chrome storage, archive transfer/file, R0/R1a restore, funding, mainnet or release claim.'});
const stages = new Set(['not-started', 'admission', 'preparation', 'launch', 'wallet', 'factory', 'offer', 'ack', 'ack-answer', 'ack-publish', 'ack-listener', 'peer-bid', 'bid-delivery', 'bid-wait', 'bid-verify', 'leader', 'accept', 'ready', 'settlement', 'watch', 'export', 'export-request', 'export-returned', 'archive-open', 'archive-association', 'archive-source', 'archive-final', 'archive-handoff', 'saved-file-prepare', 'saved-file-save-ready', 'saved-file-save', 'saved-file-reopen-ready', 'saved-file-reopen', 'saved-file-resume-ready', 'saved-file-resume', 'saved-file-final', 'saved-file-continuity', 'signed-intent', 'restart-unlock', 'restart-open', 'restart-readback', 'restart-retry', 'restart-final', 'complete']);
const backupRefusalLabels = ["address_book", "association", "authentication", "bounds", "capacity", "capture", "catalog_association", "catalog_index", "changed_between_passes", "ciphertext", "digest", "effects", "encoding", "encrypted_keystore", "envelope", "header", "integer", "key_order", "keystore_missing", "keystore_presence", "keystore_undefined", "latch", "ledger", "metadata", "released_child", "retirement", "schema", "settlement_association", "settlement_index", "source", "u64", "wallet_changed", "wallet_identity"];
const backupRefusalCauses = new Set(backupRefusalLabels.map(label => 'backup-record:'+label));
const fixtureGuardLabels = ["accept-count", "archive-association", "archive-bounds", "archive-source", "bid-missing", "closed-input", "confirmation-action-mismatch", "confirmation-bypassed", "confirmation-missing", "connect-missing", "event-bound", "financial-effect", "fixed-loopback-input", "fixture-route-refused", "metadata-changed", "msg3-missing", "not-prefunding", "one-attempt-only", "password-action-mismatch", "password-bypassed", "password-missing", "password-not-ready", "password-not-terminal", "peer-unavailable", "product-unadmitted", "relay-not-acknowledged", "reservation-not-unsigned", "summary-missing", "synthetic-timing-clock", "synthetic-timing-expiry", "unexpected-confirmation", "wallet-changed", "wallet-headroom", "wallet-untracked", "handoff-unavailable", "saved-file-control", "saved-file-phase", "saved-file-trust", "saved-file-blur", "saved-file-verification", "saved-file-funding-refusal", "saved-file-continuity-refusal", "saved-file-owner-retired", "saved-file-reservation", "signed-intent", "signed-intent-readback", "signed-intent-source", "signed-intent-retry"];
const fixtureGuardCauses = new Set(fixtureGuardLabels.map(label => 'fixture-guard:'+label));
const errno = new Set(Object.keys(constants.errno));
class Refusal extends Error { constructor(cause) { super('Ready backup producer refused: ' + cause + '.'); this.cause = cause; } }
const LEADER_POSTSIGN_ORIGIN='http://127.0.0.1:39571';
const persistentLeaderProfiles=new WeakMap(),persistentLeaderSignals=new WeakMap(),activeLeaderPreparations=new WeakMap();
const need = (value, cause) => { if (!value) throw new Refusal(cause); };
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const absolute = value => typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && isAbsolute(value) && resolve(value) === value && dirname(value) !== value;
export function admitReadyBackup(args, env = process.env) {
  const flags = ['--admission', '--admission-sha', '--peer-pkg', '--wallet-pkg', '--out', '--browser'];
  need(Array.isArray(args) && (args.length === 12 || args.length === 13 && ['--saved-file','--saved-file-continuity','--signed-intent','--saved-file-first-entry','--ordinary-leader'].includes(args[12])) && flags.every((flag, index) => args[index * 2] === flag), 'exact-options');
  const value = { admission: args[1], admissionSha: args[3], peerPkg: args[5], walletPkg: args[7], out: args[9], browser: args[11] };
  need(hex(value.admissionSha) && value.browser === 'chromium' && [value.admission, value.peerPkg, value.walletPkg, value.out].every(absolute), 'paths-digest-browser');
  for (const [name, value] of Object.entries(env)) if (value && (name.startsWith('VITE_') || ['NODE_OPTIONS', 'DEBUG', 'PWDEBUG', 'PLAYWRIGHT_BROWSERS_PATH', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH', 'CHROME_PATH', 'CHROMIUM_PATH', 'SMIRK_NATIVE_SWAP_ADMISSION', 'SMIRK_NATIVE_SWAP_ADMISSION_SHA256'].includes(name))) throw new Refusal('execution-override');
  const dirs = [value.peerPkg, value.walletPkg, value.out];
  need(dirs.every((a, i) => dirs.every((b, j) => i === j || a !== b && !a.startsWith(b + '/') && !b.startsWith(a + '/'))) && !value.admission.startsWith(value.out + '/'), 'overlapping-paths');
  if (args.length === 13) value.savedFile = true;
  if (args[12] === '--saved-file-continuity') value.continuity = true;
  if (args[12] === '--saved-file-first-entry') value.firstEntryFile = true;
  if (args[12] === '--signed-intent'||args[12] === '--ordinary-leader') value.signedIntent = true;
  if(args[12]==='--ordinary-leader')value.ordinaryLeader=true;
  const result = Object.freeze(value); admitted.add(result); return result;
}
export function admitReadyBackupRealms(modules, root = ROOT) {
  const auxiliary = admitCoreIdentity(modules, root);
  const wrappers = [...modules].filter(id => /\/packages\/wasm\/(src|dist)\//.test(id));
  need(wrappers.includes(join(root, 'packages/wasm/dist/index.js')) && wrappers.every(id => id.startsWith(join(root, 'packages/wasm/dist') + '/')), 'one-own-wrapper');
  need(modules.has(join(root, 'packages/extension/src/popup/protocol-owner.tsx')) && modules.has(join(root, 'packages/extension/src/popup/wasm-init.ts')), 'actual-owner-and-tracked-init');
  return auxiliary;
}
function closed(input, keys) {
  need(input && typeof input === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(input)), 'result-object');
  const fields = Object.getOwnPropertyDescriptors(input); need(Reflect.ownKeys(input).length === keys.length && keys.every(key => fields[key] && 'value' in fields[key]), 'result-fields');
  return Object.fromEntries(keys.map(key => [key, fields[key].value]));
}
export function validateReadyBackupDiagnostic(input) {
  const detail = closed(input, ['phase', 'cause', 'causeDigest32']);
  need(stages.has(detail.phase), 'diagnostic-phase');
  need(new Set(['arguments', 'backend', 'wallet', 'clock', 'foreground', 'capability', 'password', 'canceled', 'busy', 'storage', 'retirement', 'artifact', 'height', 'fee', 'origin', 'deadline', 'destination', 'none', 'unknown-refusal', 'native-peer-refused']).has(detail.cause) || fixtureGuardCauses.has(detail.cause) || backupRefusalCauses.has(detail.cause), 'diagnostic-cause');
  need(detail.cause === 'native-peer-refused' ? hex(detail.causeDigest32) : detail.causeDigest32 === null, 'diagnostic-digest');
  return Object.freeze(detail);
}
export function validateReadyBackupSummary(input, expected) {
  const value = closed(input, ['schema', 'kind', 'state', 'archiveDigest32', 'archiveBytes', 'metadataDigest32', 'descriptorDigest32', 'productWasmDigest32', 'walletWasmDigest32',
    'originalProduct', 'firstWatchAcknowledged', 'archiveAuthenticated', 'unsignedReservation', 'observedWalletFundingSigns', 'forbiddenFinancialRequests', 'privilegedChromeStorage']);
  need(value.schema === 1 && value.kind === 'synthetic-ready-backup' && value.state === 'authenticated-prefunding-export' && Number.isSafeInteger(value.archiveBytes) && value.archiveBytes > 0 && value.archiveBytes <= MAX_NATIVE_SETTLEMENT_BACKUP_BYTES, 'result-state');
  for (const key of ['archiveDigest32', 'metadataDigest32', 'descriptorDigest32', 'productWasmDigest32', 'walletWasmDigest32']) need(hex(value[key]), 'result-digest');
  for (const key of ['originalProduct', 'firstWatchAcknowledged', 'archiveAuthenticated', 'unsignedReservation']) need(value[key] === true, 'result-observation');
  need(value.observedWalletFundingSigns === 0 && value.forbiddenFinancialRequests === 0 && value.privilegedChromeStorage === false
    && value.productWasmDigest32 === expected.productWasmDigest32 && value.walletWasmDigest32 === expected.walletWasmDigest32, 'result-authority-or-artifact');
  return Object.freeze(value);
}
export function validateReadyBackupSavedFileSummary(input, expected) {
  const value = closed(input, ['schema','kind','state','platform','metadataDigest32','descriptorDigest32','productWasmDigest32','walletWasmDigest32',
    'originalProduct','originalHandle','firstWatchAcknowledged','fileFlowVerified','unsignedReservation','trustedBlurObserved','pendingFileObserved','sameMakerResumed',
    'canonicalFundingRefused','observedWalletFundingSigns','forbiddenFinancialRequests','privilegedChromeStorage']);
  need(value.schema === 1 && value.kind === 'synthetic-ready-backup-saved-file' && value.state === 'authenticated-prefunding-saved-file' && value.platform === 'browser', 'saved-file-result-state');
  for (const field of ['metadataDigest32','descriptorDigest32','productWasmDigest32','walletWasmDigest32']) need(hex(value[field]), 'saved-file-result-digest');
  for (const field of ['originalProduct','originalHandle','firstWatchAcknowledged','fileFlowVerified','unsignedReservation','trustedBlurObserved','pendingFileObserved','sameMakerResumed','canonicalFundingRefused']) need(value[field] === true, 'saved-file-result-observation');
  need(value.observedWalletFundingSigns === 0 && value.forbiddenFinancialRequests === 0 && value.privilegedChromeStorage === false
    && value.productWasmDigest32 === expected.productWasmDigest32 && value.walletWasmDigest32 === expected.walletWasmDigest32, 'saved-file-result-authority-or-artifact');
  return Object.freeze(value);
}
export function validateReadyBackupContinuitySummary(input,expected){
  const added=['continuityValidated','bindingConsumed','releaseGranted','releaseStage','ownerRetired','postCheckUnsignedReservation'];
  const value=closed(input,['schema','kind','state','platform','metadataDigest32','descriptorDigest32','productWasmDigest32','walletWasmDigest32',
    'originalProduct','originalHandle','firstWatchAcknowledged','fileFlowVerified','unsignedReservation','trustedBlurObserved','pendingFileObserved','sameMakerResumed','canonicalFundingRefused','observedWalletFundingSigns','forbiddenFinancialRequests','privilegedChromeStorage',...added]);
  need(value.kind==='synthetic-ready-backup-fundless-continuity'&&value.state==='validated-final-release-refusal'&&value.releaseStage==='release-table'&&value.releaseGranted===false,'continuity-result-state');
  for(const key of ['continuityValidated','bindingConsumed','ownerRetired','postCheckUnsignedReservation'])need(value[key]===true,'continuity-result-observation');
  const base={...value,kind:'synthetic-ready-backup-saved-file',state:'authenticated-prefunding-saved-file'};for(const key of added)delete base[key];validateReadyBackupSavedFileSummary(base,expected);return Object.freeze(value);
}
function validateLeaderPostsignSummary(input,expected){
 const value=closed(input,['schema','kind','state','caseId','session32','graphDigest32','capsuleDigest32','operation32','txid32','wireDigest32','descriptorDigest32','productWasmDigest32','walletWasmDigest32','signedOnce','intentReadbackBeforePost','fileFlowVerified','trustedBlurObserved','sameMakerResumed','trace','privilegedChromeStorage']);
 need(value.schema===1&&value.kind==='synthetic-native-leader-postsign'&&value.state==='retained-unknown-intent','signed-intent-result');
 for(const key of ['caseId','session32','graphDigest32','capsuleDigest32','operation32','txid32','wireDigest32','descriptorDigest32','productWasmDigest32','walletWasmDigest32'])need(hex(value[key]),'signed-intent-result');
 for(const key of ['signedOnce','intentReadbackBeforePost','fileFlowVerified','trustedBlurObserved','sameMakerResumed','privilegedChromeStorage'])need(value[key]===true,'signed-intent-result');
 need(value.productWasmDigest32===expected.productWasmDigest32&&value.walletWasmDigest32===expected.walletWasmDigest32&&Array.isArray(value.trace)&&value.trace.join(',')==='signer-entered,intent-readback,post-entered,outcome-readback','signed-intent-result');return Object.freeze(value);
}
function validateLeaderRetrySummary(input,first){
 const value=closed(input,['schema','kind','txid32','wireDigest32','noSigning','historicalFundingRefused','privilegedChromeStorage']);
 need(value.schema===1&&value.kind==='synthetic-native-leader-exact-retry'&&value.txid32===first.txid32&&value.wireDigest32===first.wireDigest32&&value.noSigning===true&&value.historicalFundingRefused===true&&value.privilegedChromeStorage===true,'signed-intent-retry-result');return Object.freeze(value);
}
/** copyFile may choose a different mode. Normalize only the checked owned destination fd. */
async function normalizeReadySavedFile(path) {
  const before=await lstat(path,{bigint:true});
  const valid=row=>row.isFile()&&!row.isSymbolicLink()&&row.nlink===1n&&row.uid===BigInt(process.getuid())&&row.size>0n&&row.size<=BigInt(MAX_NATIVE_SETTLEMENT_BACKUP_BYTES);
  need(valid(before),'saved-file-bounds');let file,caught=false,primary;const cleanup=[];
  try {
    file=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);const actual=await file.stat({bigint:true});
    const identity=(left,right)=>['dev','ino','birthtimeNs','size','mtimeNs'].every(key=>left[key]===right[key]);
    need(valid(actual)&&identity(before,actual)&&actual.ctimeNs===before.ctimeNs,'saved-file-identity');
    await file.chmod(0o600);
    const normalized=await file.stat({bigint:true}), current=await lstat(path,{bigint:true});
    need(valid(normalized)&&valid(current)&&identity(actual,normalized)&&identity(normalized,current)
      &&normalized.ctimeNs===current.ctimeNs&&(normalized.mode&0o7777n)===0o600n&&(current.mode&0o7777n)===0o600n,'saved-file-mode');
  }catch(error){caught=true;primary=error;}
  try{await file?.close();}catch(error){cleanup.push(error);}
  if(caught||cleanup.length)throw savedFileFailure(caught,primary,cleanup,'Saved ciphertext mode normalization refused.');
}
/** Hash only the fresh case-owned regular ciphertext file. No file bytes escape this owner. */
async function inspectReadySavedFile(path) {
  const initial = await lstat(path, {bigint:true});
  const valid = row => row.isFile() && !row.isSymbolicLink() && row.nlink === 1n && row.uid === BigInt(process.getuid())
    && (row.mode & 0o7777n) === 0o600n && row.size > 0n && row.size <= BigInt(MAX_NATIVE_SETTLEMENT_BACKUP_BYTES);
  need(valid(initial), 'saved-file-bounds');
  let file, bytes, caught = false, primary, result; const errors = [];
  try {
    file = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const actual = await file.stat({bigint:true}); need(valid(actual) && actual.dev === initial.dev && actual.ino === initial.ino && actual.birthtimeNs === initial.birthtimeNs, 'saved-file-identity');
    bytes = Buffer.alloc(Number(actual.size)); let offset = 0;
    while (offset < bytes.length) { const row = await file.read(bytes, offset, bytes.length - offset, offset); need(row.bytesRead > 0, 'saved-file-short-read'); offset += row.bytesRead; }
    const extra = Buffer.alloc(1); try { need((await file.read(extra, 0, 1, offset)).bytesRead === 0, 'saved-file-grew'); } finally { extra.fill(0); }
    for (const current of [await file.stat({bigint:true}), await lstat(path, {bigint:true})]) need(valid(current)
      && ['dev','ino','birthtimeNs','mtimeNs','ctimeNs','size'].every(key => current[key] === actual[key]), 'saved-file-changed');
    result = Object.freeze({bytes:bytes.length,digest32:hash(bytes),pathDigest32:hash(path)});
  } catch (error) { caught = true; primary = error; }
  try { bytes?.fill(0); } catch (error) { errors.push(error); }
  try { await file?.close(); } catch (error) { errors.push(error); }
  if (caught || errors.length) throw savedFileFailure(caught,primary,errors,'Saved ciphertext observation refused.');
  return result;
}
/** Fixed trusted page interaction. Resources are registered before any click. */
function createReadySavedFileInteraction(page, context, origin, directory, ownerSignal,expectedPageUrl=origin+'/',originalMode=false) {
  let auxiliaryAcquiring=false,auxiliaryClaimed;const auxiliaryRetirements=new WeakMap();
  const controller = new AbortController(), tasks = new Set(), cleanup = [], waiters = new Set();
  let waitPhase='not-waiting', waitStatus=null;
  const observeWait = async () => {
    waitStatus=null;let timer;
    try {
      const job=own(()=>page.evaluate(()=>{
        const state=document.querySelector('[data-testid="ready-backup-file-state"]');
        const raw=state?.getAttribute('data-phase');
        const phase=['unavailable','not-prepared','ready-to-save','needs-reopen','pending-verification','verifying','verified','failed','closed'].includes(raw)?raw:'unknown';
        const resume=document.querySelector('[data-testid="ready-backup-file-resume"]');
        return {phase,pending:state?.getAttribute('data-pending')==='true',blur:state?.getAttribute('data-blur')==='true',
          suspended:state?.getAttribute('data-suspended')==='true',resumeVisible:!!resume&&resume.getClientRects().length>0&&getComputedStyle(resume).visibility!=='hidden'};
      }));
      const sampled=await Promise.race([job,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),100);})]);
      if(sampled)waitStatus=Object.freeze(sampled);
    } catch {} finally {clearTimeout(timer);}
  };
  let closed = false, failed = false, finished = false, runFailed = false, ownerCanceled = false, action = 'waiting', first, auxiliary, chooserHandle, download, downloadCount = 0, chooserCount = 0, result, running, closing;
  const own = work => { const task = Promise.resolve().then(work); tasks.add(task); void task.then(() => tasks.delete(task), error => {tasks.delete(task);if(error!==null&&(typeof error==='object'||typeof error==='function')&&savedFileFailureProjections.get(error)?.cleanupFailed)cleanup.push(error);}); return task; };
  const retire = async work => {try{return await own(work);}catch(error){cleanup.push(error);throw error;}};
  const retireAuxiliary=value=>{if(!value)return;const prior=auxiliaryRetirements.get(value);if(prior)return prior;let yes,no;const terminal=new Promise((resolve,reject)=>{yes=resolve;no=reject;});auxiliaryRetirements.set(value,terminal);void retire(()=>value.close()).then(yes,no);return terminal;};
  const fail = error => { if (!failed) { failed = true; first = error; } controller.abort(); };
  const check = () => { if (failed) throw first; need(!closed && !controller.signal.aborted && page.context() === context && page.mainFrame().url() === expectedPageUrl && page.url() === expectedPageUrl, 'saved-file-page-owner'); };
  const ownerAbort=()=>{if(!failed){ownerCanceled=true;fail(new Refusal('saved-file-owner-revoked'));}};
  if(ownerSignal){need(ownerSignal instanceof AbortSignal,'saved-file-owner-signal');ownerSignal.addEventListener('abort',ownerAbort,{once:true});if(ownerSignal.aborted)ownerAbort();}
  const stopWaiters = () => { for (const stop of [...waiters]) try{stop();}catch(error){cleanup.push(error);} };
  controller.signal.addEventListener('abort', stopWaiters, {once:true});
  const event = name => {
    let yes, no, used = false;
    const promise = new Promise((resolve,reject) => {yes=resolve;no=reject;});
    const listener = value => { try { check(); need(!used, 'saved-file-duplicate-event'); used = true; yes(value); } catch(error) {fail(error);no(error);} };
    const stop = () => { page.off(name,listener); waiters.delete(stop); no(failed ? first : new Refusal('saved-file-canceled')); };
    page.on(name,listener); waiters.add(stop); void promise.catch(() => {}); return promise;
  };
  const poll = async (predicate, milliseconds = 20000, timeoutCause='saved-file-control-deadline') => {
    const end = performance.now() + milliseconds;
    for (;;) { check(); if (await own(predicate)) { check(); return; } need(performance.now() < end, timeoutCause);
      await new Promise((resolve,reject) => { const abort = () => { clearTimeout(timer); controller.signal.removeEventListener('abort',abort); reject(failed ? first : new Refusal('saved-file-canceled')); };
        const timer = setTimeout(() => {controller.signal.removeEventListener('abort',abort);resolve();},25);controller.signal.addEventListener('abort',abort,{once:true});if(controller.signal.aborted)abort(); });
    }
  };
  const click = async name => { await poll(() => page.getByTestId('ready-backup-file-'+name).isVisible(), name === 'save' ? 420000 : 20000); check(); action=name; await own(() => page.getByTestId('ready-backup-file-'+name).click({timeout:10000}));check(); };
  const eventFailure=error=>{if(finished||ownerCanceled)cleanup.push(error);fail(error);};
  const guardDownload = value => { downloadCount++; if (downloadCount !== 1 || action !== 'save' || value.page() !== page) eventFailure(new Refusal('saved-file-download-owner')); };
  const guardChooser = value => { chooserCount++; if (chooserCount !== 1 || action !== 'reopen' || value.page() !== page) eventFailure(new Refusal('saved-file-chooser-owner')); };
  page.on('download',guardDownload); page.on('filechooser',guardChooser);
  return Object.freeze({
    run() {
      if (running) throw new Refusal('saved-file-once');
      running = (async () => {
        const started=performance.now();let savedAt,downloadedAt,reopenedAt;
        const downloaded = event('download'); await click('save');savedAt=performance.now(); download = await downloaded; check();
        need(download.page() === page && await own(() => download.failure()) === null, 'saved-file-download'); check();
        const path = join(directory,'saved-recovery.smkr');
        // This reserves a path; saveAs is not assumed to preserve its inode.
        const reserved = await own(() => open(path,'wx',0o600)); await retire(() => reserved.close()); check();
        await own(() => download.saveAs(path));check();await own(()=>normalizeReadySavedFile(path)); check(); result = await own(() => inspectReadySavedFile(path));downloadedAt=performance.now();check();
        const chosen = event('filechooser'); await click('reopen'); const chooser = await chosen;check();
        need(chooser.page() === page && !chooser.isMultiple(), 'saved-file-chooser'); chooserHandle = chooser.element();
        need(await own(() => chooserHandle.evaluate(input => input instanceof HTMLInputElement && input.isConnected && input.type === 'file' && !input.multiple && input.files?.length === 0)), 'saved-file-input');check();
        auxiliary = await own(async () => {auxiliaryAcquiring=true;try{const acquired=await context.newPage();if(closed){await retireAuxiliary(acquired);throw new Refusal('saved-file-late-page');}if(auxiliaryClaimed&&auxiliaryClaimed!==acquired){await retireAuxiliary(acquired);throw new Refusal('saved-file-auxiliary-owner');}return acquired;}finally{auxiliaryAcquiring=false;} });check();need(auxiliary !== page && auxiliary.url() === 'about:blank' && context.pages().every(item => item === page || item === auxiliary), 'saved-file-auxiliary');
        await own(() => originalMode?prepareFirstLeaderSavedFilePage(auxiliary,context,ownerSignal):prepareReadyQualificationPage(auxiliary,ownerSignal));check();await own(() => auxiliary.bringToFront());
        waitPhase='waiting-trusted-blur';
        await poll(async () => { const matched=(await page.getByTestId('ready-backup-file-state').getAttribute('data-pending')) === 'true'
          && (await page.getByTestId('ready-backup-file-state').getAttribute('data-blur')) === 'true';await observeWait();return matched; },20000,'saved-file-blur-deadline');
        check(); await own(() => chooser.setFiles(path,{timeout:10000}));check();
        waitPhase='waiting-resume';
        await poll(async()=>{const matched=await page.getByTestId('ready-backup-file-resume').isVisible();await observeWait();return matched;},20000,'saved-file-resume-deadline');
        waitPhase='resume-visible';
        const retiredInput=chooserHandle;chooserHandle=undefined;await retire(() => retiredInput.dispose());
        const retiredAuxiliary=auxiliary;auxiliary=undefined;auxiliaryClaimed=undefined;await retireAuxiliary(retiredAuxiliary);check();await own(() => page.bringToFront());
        reopenedAt=performance.now();await click('resume');check();const after=await own(() => inspectReadySavedFile(path));need(JSON.stringify(after) === JSON.stringify(result),'saved-file-changed-after-verification');return Object.freeze({file:result,timingsMs:Object.freeze({waitingForSave:savedAt-started,download:downloadedAt-savedAt,reopenAndBlur:reopenedAt-downloadedAt,resumeDispatch:performance.now()-reopenedAt})});
      })();
      void running.then(()=>{finished=true;},error=>{runFailed=true;fail(error);}); return running;
    },
    claimAuxiliaryPage(value) {if(!originalMode||closed||!auxiliaryAcquiring||auxiliaryClaimed||value===page)return false;need(value.context()===context&&value.url()==='about:blank','saved-file-auxiliary-owner');auxiliaryClaimed=value;return true;},
    diagnostic() { return Object.freeze({phase:waitPhase,status:waitStatus}); },
    close() {
      if (closing) return closing;
      let yes,no;closing=new Promise((resolve,reject)=>{yes=resolve;no=reject;});closed=true;controller.abort();
      void (async()=>{
        for (const work of [()=>page.off('download',guardDownload),()=>page.off('filechooser',guardChooser),()=>controller.signal.removeEventListener('abort',stopWaiters),()=>ownerSignal?.removeEventListener('abort',ownerAbort),
          ()=>{const actual=chooserHandle;chooserHandle=undefined;return actual?.dispose();},()=>{const actual=auxiliary;auxiliary=undefined;if(auxiliaryClaimed===actual)auxiliaryClaimed=undefined;return retireAuxiliary(actual);},()=>{const actual=auxiliaryClaimed;auxiliaryClaimed=undefined;return retireAuxiliary(actual);},()=>!finished?download?.cancel():undefined])try{await own(work);}catch(error){cleanup.push(error);}
        if(running)await running.catch(()=>{});
        while(tasks.size)await Promise.allSettled([...tasks]);
        // The caller already owns run failure. A joined canceled operation is not a cleanup failure.
        if(cleanup.length)throw savedFileFailure(false,undefined,cleanup,'Saved-file interaction retirement refused.');
        if(failed&&!runFailed&&!ownerCanceled)throw savedFileFailure(true,first,[],'Saved-file interaction refused after completion.');
      })().then(yes,no);return closing;
    },
  });
}

/** Fixed same-host real-case file mechanics only. This creates no wallet or action authority. */
export function createFirstLeaderSavedFileInteraction(page,context,origin,directory,ownerSignal,expectedPageUrl){
  need(/^chrome-extension:\/\/[a-p]{32}$/.test(origin)&&ownerSignal instanceof AbortSignal&&expectedPageUrl===origin+'/popup.html'&&page.context()===context&&page.url()===expectedPageUrl,'saved-file-page-owner');
  return createReadySavedFileInteraction(page,context,origin,directory,ownerSignal,expectedPageUrl,true);
}
/** Disable DOM focus emulation after actual page initialization; real trusted blur remains required. */
export async function prepareFirstLeaderSavedFilePage(page,context,signal){
  need(page.context()===context&&!signal.aborted,'saved-file-page-owner');let session,caught=false,primary;const cleanup=[];
  try{session=await context.newCDPSession(page);need(!signal.aborted&&page.context()===context,'saved-file-owner-revoked');await session.send('Emulation.setFocusEmulationEnabled',{enabled:false});need(!signal.aborted,'saved-file-owner-revoked');}
  catch(error){caught=true;primary=error;}
  try{await session?.detach();}catch(error){cleanup.push(error);}
  if(caught||cleanup.length)throw savedFileFailure(caught,primary,cleanup,'Original maker focus preparation refused.');
}

function ownedLeaderDeadline(promise,milliseconds,cause){let timer;return Promise.race([promise,new Promise((_,no)=>{timer=setTimeout(()=>no(new Refusal(cause)),milliseconds);})]).finally(()=>clearTimeout(timer));}
function trackReadyQualificationRetirement(signal,terminal){
 const owner=persistentLeaderSignals.get(signal);if(!owner)return trackReadyBackupSavedFileRetirement(signal,terminal);
 owner.jobs.add(terminal);void terminal.then(()=>owner.jobs.delete(terminal),error=>{owner.jobs.delete(terminal);owner.cleanup.push(error);});
}
function prepareReadyQualificationPage(page,signal){
 const owner=persistentLeaderSignals.get(signal);if(!owner)return prepareReadyBackupSavedFilePage(page,signal);
 need(page.context()===owner.context&&!owner.closed&&!signal.aborted,'persistent-page-owner');
 let yes,no;const terminal=new Promise((resolve,reject)=>{yes=resolve;no=reject;});trackReadyQualificationRetirement(signal,terminal);
 const task=Promise.resolve().then(async()=>{let session,caught=false,primary,cleanupCaught=false,cleanup;
  try{session=await owner.context.newCDPSession(page);need(!owner.closed&&!signal.aborted,'persistent-page-canceled');await session.send('Emulation.setFocusEmulationEnabled',{enabled:false});need(!owner.closed&&!signal.aborted,'persistent-page-canceled');}catch(error){caught=true;primary=error;}
  try{await session?.detach();}catch(error){cleanupCaught=true;cleanup=error;}
  if(cleanupCaught)no(cleanup);else yes();if(caught)throw primary;if(cleanupCaught)throw cleanup;
 });void task.catch(()=>{});return task;
}
async function withPersistentLeaderPhase(chromium,options,prepared,phase,work,observe){
 need(prepared&&activeLeaderPreparations.get(options)===prepared&&options.signedIntent,'persistent-purpose');
 let profile=persistentLeaderProfiles.get(options);
 if(!profile){need(phase==='original','persistent-order');const directory=join(options.out,'profile');await mkdir(directory,{mode:0o700});await mkdir(join(options.out,'browser-downloads'),{mode:0o700});const stat=await lstat(directory,{bigint:true});
  profile={directory,device:stat.dev,inode:stat.ino,birth:stat.birthtimeNs,uid:stat.uid,phase:'new',extensionId:undefined};persistentLeaderProfiles.set(options,profile);}
 need(profile.phase===(phase==='original'?'new':'original-closed'),'persistent-order');profile.phase='active';
 // Leave an observation window after original retirement; external process proof remains mandatory.
 if(phase==='retry')await new Promise(resolve=>setTimeout(resolve,250));
 const stat=await lstat(profile.directory,{bigint:true});need(stat.isDirectory()&&!stat.isSymbolicLink()&&stat.dev===profile.device&&stat.ino===profile.inode&&stat.birthtimeNs===profile.birth&&stat.uid===profile.uid&&stat.uid===BigInt(process.getuid())&&(stat.mode&0o7777n)===0o700n&&await realpath(profile.directory)===profile.directory,'persistent-profile-identity');
 const controller=new AbortController(),owner={controller,context:undefined,closed:false,jobs:new Set(),cleanup:[],entry:undefined};persistentLeaderSignals.set(controller.signal,owner);
 let caught=false,primary,result,context,workTask;const extension=join(options.out,'extension');
 const acquisition=Promise.resolve().then(()=>chromium.launchPersistentContext(profile.directory,{executablePath:chromium.executablePath(),headless:true,acceptDownloads:true,downloadsPath:join(options.out,'browser-downloads'),ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension],handleSIGINT:false,handleSIGTERM:false,handleSIGHUP:false,timeout:10000})).then(async acquired=>{owner.context=acquired;if(owner.closed){try{await acquired.close();}catch(error){owner.cleanup.push(error);}throw new Refusal('persistent-late-context');}return acquired;});void acquisition.catch(()=>{});
 try{context=await ownedLeaderDeadline(acquisition,10000,'persistent-start-deadline');const workers=context.serviceWorkers();const worker=workers[0]??await context.waitForEvent('serviceworker',{timeout:10000});
  const match=/^chrome-extension:\/\/([a-p]{32})\/recovery-identity\.js$/.exec(worker.url());need(match&&context.serviceWorkers().every(value=>value.url()===worker.url()),'persistent-extension-identity');if(profile.extensionId)need(profile.extensionId===match[1],'persistent-extension-changed');profile.extensionId=match[1];owner.entry=readyBackupLeaderEntry(match[1],phase,!!options.ordinaryLeader);
  for(const page of context.pages()){need(page.url()==='about:blank'||page.url()===owner.entry||phase==='retry'&&page.url()===readyBackupLeaderEntry(match[1],'original',!!options.ordinaryLeader),'persistent-initial-page');await ownedLeaderDeadline(page.close(),5000,'persistent-initial-page-close');}
  workTask=Promise.resolve().then(()=>work(context,join(options.out,'browser-downloads'),controller.signal));void workTask.catch(()=>{});result=await ownedLeaderDeadline(workTask,420000,'owned-deadline');
 }catch(error){caught=true;primary=error;}
 owner.closed=true;try{controller.abort();}catch(error){owner.cleanup.push(error);}
 for(const retire of [()=>ownedLeaderDeadline(Promise.resolve(context?.close()),15000,'persistent-close-deadline'),()=>ownedLeaderDeadline(acquisition.then(()=>undefined,()=>undefined),15000,'persistent-acquisition-retirement'),()=>ownedLeaderDeadline(Promise.resolve(workTask).then(()=>undefined,()=>undefined),15000,'persistent-work-retirement'),async()=>{while(owner.jobs.size)await ownedLeaderDeadline(Promise.allSettled([...owner.jobs]),15000,'persistent-job-retirement');}])try{await retire();}catch(error){owner.cleanup.push(error);}
 persistentLeaderSignals.delete(controller.signal);
 let identityUnchanged=false;try{const after=await lstat(profile.directory,{bigint:true});identityUnchanged=after.isDirectory()&&!after.isSymbolicLink()&&after.dev===profile.device&&after.ino===profile.inode&&after.birthtimeNs===profile.birth&&after.uid===profile.uid&&(after.mode&0o7777n)===0o700n&&await realpath(profile.directory)===profile.directory;}catch(error){owner.cleanup.push(error);}
 if(!identityUnchanged)owner.cleanup.push(new Refusal('persistent-profile-changed'));profile.phase=caught||owner.cleanup.length?'unknown':phase+'-closed';
 const receipt=Object.freeze({schema:1,kind:'persistent-leader-public-retirement',phase,contextJoined:!!context&&owner.cleanup.length===0,profile:Object.freeze({state:'retained',identityUnchanged}),cleanupFailed:owner.cleanup.length!==0||!identityUnchanged,physicalProcessProof:'external-supervisor-required'});
 try{await observe?.(receipt);}catch(error){owner.cleanup.push(error);}
 if(caught||owner.cleanup.length)throw owner.cleanup.length?savedFileFailure(caught,primary,owner.cleanup,'Persistent leader phase or retirement refused.'):primary;
 return result;
}
function recoveryExpected(input, origin, prepared) {
  const value = closed(input, ['caseId','descriptorDigest32','source','metadataDigest32','backendUrl','apiStyle']);
  for (const field of ['caseId','descriptorDigest32','metadataDigest32']) need(hex(value[field]), 'handoff-digest');
  const source = closed(value.source, ['sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId']);
  const product = prepared.native.metadata;
  need(source.sourceCommit40 === product.buildSourceCommit && source.nativeInputsDigest32 === product.sourceManifestSha256
    && source.productWasmDigest32 === product.wasmSha256 && source.productGlueDigest32 === product.moduleSha256
    && source.walletWasmDigest32 === hash(prepared.walletWasm) && source.algorithmId === prepared.recoveryAlgorithm, 'handoff-source');
  need(value.backendUrl === origin + '/api/v1' && value.apiStyle === 'namespaced', 'handoff-backend');
  return Object.freeze({ ...value, source: Object.freeze(source) });
}
/** Private one-use RAM transfer, not an archive getter or restore grant. */
function createReadyBackupHandoff(page, context, origin, prepared) {
  let open = true, attempted = false, failed = false, archive, expected, archiveDigest32;
  const wipe = () => { archive?.fill(0); archive = undefined; expected = undefined; archiveDigest32 = undefined; };
  const owner = Object.freeze({
    async install() {
      await page.exposeBinding('__smirkReadyBackupRecovery', async (source, payload) => {
        let serialized, primaryCaught = false, primary; const cleanup = [];
        try {
          need(open && !attempted && !failed && source.page === page && source.context === context && source.frame === page.mainFrame()
            && page.context() === context && page.url() === origin + '/' && source.frame.url() === origin + '/', 'handoff-owner');
          attempted = true;
          const value = closed(payload, ['archive','archiveDigest32','expected']), incoming = value.archive;
          need(Array.isArray(incoming) && incoming.length > 0 && incoming.length <= MAX_NATIVE_SETTLEMENT_BACKUP_BYTES, 'handoff-bounds');
          serialized = incoming;
          need(Reflect.ownKeys(serialized).length === serialized.length + 1, 'handoff-array');
          need(hex(value.archiveDigest32), 'handoff-digest');
          expected = recoveryExpected(value.expected, origin, prepared);
          archive = Buffer.alloc(serialized.length);
          for (let index = 0; index < serialized.length; index++) {
            const field = Object.getOwnPropertyDescriptor(serialized, String(index));
            need(field && 'value' in field && Number.isInteger(field.value) && field.value >= 0 && field.value <= 255, 'handoff-array');
            archive[index] = field.value;
          }
          need(hash(archive) === value.archiveDigest32, 'handoff-digest'); archiveDigest32 = value.archiveDigest32;
        } catch (error) { primaryCaught = true; primary = error; }
        try { if (Array.isArray(serialized)) for (let index = 0; index < serialized.length; index++) {
          const field = Object.getOwnPropertyDescriptor(serialized, String(index)); if (field && 'value' in field && field.writable) serialized[index] = 0;
        } } catch (error) { cleanup.push(error); }
        if (primaryCaught || cleanup.length) {
          failed = true; open = false; wipe();
          throw new AggregateError([...(primaryCaught ? [primary] : []), ...cleanup], 'Ready handoff refused.');
        }
        return Object.freeze({ schema: 1, received: true });
      });
    },
    retireSource() { open = false; },
    async consume(summary, passwordBytes, work) {
      need(!failed && attempted && archive && expected && archiveDigest32 && !open, 'handoff-unavailable');
      const bytes = archive; archive = undefined;
      try {
        need(summary.archiveDigest32 === archiveDigest32 && summary.archiveBytes === bytes.length
          && summary.descriptorDigest32 === expected.descriptorDigest32 && summary.metadataDigest32 === expected.metadataDigest32
          && summary.productWasmDigest32 === expected.source.productWasmDigest32 && summary.walletWasmDigest32 === expected.source.walletWasmDigest32, 'handoff-summary');
        await work({ archive: bytes, archiveDigest32, expected, passwordBytes });
      } finally { bytes.fill(0); wipe(); }
    },
    close() { open = false; wipe(); },
  });
  return owner;
}
const routes = new Map([['/', 'GET'], ['/fixture/events', 'GET'], ['/fixture/listener', 'GET'], ['/fixture/stats', 'GET'], ['/fixture/incoming', 'POST'],
  ['/api/v1/capabilities', 'GET'], ['/api/v1/wallet/heights', 'GET'], ['/api/v1/wallet/utxo/utxos', 'POST'], ['/api/v1/wallet/utxo/balance', 'POST'], ['/api/v1/wallet/utxo/fee', 'POST'],
  ['/api/v1/wallet/lws/unspent_outs', 'POST'], ['/api/v1/wallet/lws/wow_watch', 'POST'], ['/api/v1/wallet/utxo/ltc_evidence', 'POST']]);
export function readyBackupLeaderEntry(extensionId,phase,ordinary){
  need(/^[a-p]{32}$/.test(extensionId)&&['original','retry'].includes(phase),'persistent-extension-identity');
  return 'chrome-extension://'+extensionId+'/'+(ordinary&&phase==='retry'?'cold/':'')+'leader-qualification.html';
}
export function allowedReadyBackupExtensionRequest(value,entry,files,method){
  try{const request=new URL(value),owner=new URL(entry);return method==='GET'&&request.protocol==='chrome-extension:'&&owner.protocol===request.protocol
    &&/^[a-p]{32}$/.test(owner.hostname)&&!owner.port&&!owner.username&&!owner.password&&request.host===owner.host&&!request.username&&!request.password&&!request.search&&!request.hash
    &&files.has(request.pathname);}catch{return false;}
}
/** Fixed negative labels only, never retain URLs, queries, headers or bodies. */
export function readyBackupDeniedRequestKind(value,origin){
  try{const url=new URL(value),base=new URL(origin);
    if(url.origin===base.origin&&url.pathname.startsWith('/unselected/'))return 'revoked-test-backend';
    if(url.protocol==='chrome-extension:')return 'unlisted-extension-resource';
    if(url.origin===base.origin&&url.pathname==='/favicon.ico')return 'favicon';
    return url.origin===base.origin?'unlisted-loopback-route':'foreign-origin';
  }catch{return 'malformed-url';}
}
export function allowedReadyBackupRequest(value, origin, files = new Set(), method = 'GET') {
  try { const base = new URL(origin), url = new URL(value); return base.protocol === 'http:' && base.hostname === '127.0.0.1' && !base.username && !base.password && url.origin === base.origin
    && !url.username && !url.password && !url.search && !url.hash && (routes.get(url.pathname) === method || method === 'GET' && files.has(url.pathname)); } catch { return false; }
}
export async function retireReadyBackupResources(closers) {
  const results = await Promise.allSettled(closers.map(close => Promise.resolve().then(close)));
  const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
  if (failures.length) throw new AggregateError(failures, 'Ready backup retirement refused.');
}
/** Context routes are installed before creating the sole owned page. */
export async function withReadyBackupPage(context, installRoutes, work) {
  await installRoutes(context);
  const page = await context.newPage();
  // The outer focus helper owns bounded physical page/context retirement.
  return work(page);
}
export function isReadyBackupEvent(event) {
  return event?.kind === 4859 && Array.isArray(event.tags) && event.tags.some(tag => Array.isArray(tag) && tag[0] === 't' && tag[1] === 'bsx');
}
const finalDiagnostics = new WeakMap();
/** Only this finalizer can bind a safe diagnostic to its aggregate. */
export function readyBackupFailureDiagnostic(error) {
  return error && typeof error === 'object' && finalDiagnostics.has(error)
    ? finalDiagnostics.get(error) : Object.freeze([{ stage: 'primary', ...cause(error) }]);
}
/** Preserve every caught value while separately retaining closed CLI diagnostics. */
export async function finalizeReadyBackupReport(report, failures, write) {
  let writeCaught = false, writeFailure;
  try { await write(report); } catch (error) { writeCaught = true; writeFailure = error; }
  const all = [...failures, ...(writeCaught ? [{ stage: 'report-write', error: writeFailure }] : [])];
  if (all.length) {
    const failure = new AggregateError(all.map(row => row.error), 'Ready backup work, retirement or report failed.');
    finalDiagnostics.set(failure, Object.freeze(all.map(row => Object.freeze({
      stage: ['primary', 'retirement', 'report-write'].includes(row.stage) ? row.stage : 'primary', ...cause(row.error),
    }))));
    throw failure;
  }
  return report;
}
export function syntheticLtcPreflight(body) {
  need(body && ['lock_txid', 'refund_txid', 'claim_txid'].every(key => hex(body[key])) && ['lock_script_pubkey', 'refund_script_pubkey'].every(key => typeof body[key] === 'string' && /^(?:[0-9a-f]{2}){1,256}$/.test(body[key])), 'ltc-query');
  need(Object.keys(body).every(key => ['lock_txid', 'refund_txid', 'claim_txid', 'lock_script_pubkey', 'refund_script_pubkey', 'prior_tip_height', 'prior_tip_hash'].includes(key)), 'ltc-query-fields');
  const headers = []; let previous = Buffer.alloc(32);
  for (let height = 0; height <= 105; height++) { const raw = Buffer.alloc(80); raw.writeInt32LE(1, 0); previous.copy(raw, 4); raw.writeUInt32LE(10_000 + height * 150, 68); raw.writeUInt32LE(0x1e0ffff0, 72);
    previous = createHash('sha256').update(createHash('sha256').update(raw).digest()).digest(); headers.push({ height: String(height), hex: raw.toString('hex'), hash: Buffer.from(previous).reverse().toString('hex') }); }
  let prior = null;
  if (body.prior_tip_height !== undefined || body.prior_tip_hash !== undefined) { need(typeof body.prior_tip_height === 'string' && /^(0|[1-9][0-9]{0,2})$/.test(body.prior_tip_height), 'ltc-prior'); const row = headers[Number(body.prior_tip_height)]; need(row && row.hash === body.prior_tip_hash, 'ltc-prior'); prior = row; }
  const tip = headers.at(-1); return { schema_version: 1, source_id: hash('synthetic-selected-source-only'), tip: { height: tip.height, hash: tip.hash, headers: headers.slice(-11).map(({ height, hex }) => ({ height, hex })) },
    prior_anchor: prior, lock: null, refund: null, claim: null, unspent: { lock: { script_pubkey: body.lock_script_pubkey, rows: [] }, refund: { script_pubkey: body.refund_script_pubkey, rows: [] } } };
}
async function boundedFile(path, maximum) {
  const before = await lstat(path); need(await realpath(path) === path && before.isFile() && !before.isSymbolicLink() && before.nlink === 1 && before.size > 0 && before.size <= maximum, 'bounded-input');
  const bytes = await readFile(path), after = await lstat(path); need(bytes.length === before.size && before.dev === after.dev && before.ino === after.ino && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'input-changed'); return bytes;
}
/** Public artifacts only. This function does not launch a browser or create an archive. */
export async function prepareReadyBackup(options) {
  need(admitted.has(options), 'original-options'); admitted.delete(options);
  try { await lstat(options.out); throw Object.assign(new Refusal('existing-output'), { code: 'EEXIST' }); }
  catch (error) { if (error?.code !== 'ENOENT') throw error; }
  const parent = await lstat(dirname(options.out));
  need(parent.isDirectory() && !parent.isSymbolicLink() && await realpath(dirname(options.out)) === dirname(options.out)
    && parent.uid === process.getuid?.() && (parent.mode & 0o7777) === 0o700, 'private-canonical-output-parent');
  await mkdir(options.out, { mode: 0o700 }); // Create-only, after cheap ownership/path refusal.
  const require = createRequire(import.meta.url), { tsImport } = require('tsx/esm/api'), { build } = require('vite');
  const { nativeSwapProductPlugin, readNativeProductAdmission, nativeCompileInputs } = await tsImport(pathToFileURL(join(ROOT, 'packages/extension/native-swap-product-plugin.ts')).href, import.meta.url);
  const { NATIVE_SETTLEMENT_BACKUP_ALGORITHM: recoveryAlgorithm } = await tsImport(pathToFileURL(join(ROOT, 'packages/core/dist/swaps/basicswap/settlement-backup.js')).href, import.meta.url);
  const common = await import('./basicswap-protocol-owner.mjs');
  const native = readNativeProductAdmission(options.admission, options.admissionSha);
  const peerMode=assertReadyBackupCombinedProduct(native.metadata.selector);
  for (const directory of [options.peerPkg, options.walletPkg]) need(await realpath(directory) === directory && (await lstat(directory)).isDirectory() && !(await lstat(directory)).isSymbolicLink(), 'artifact-directory');
  const peerJs = await boundedFile(join(options.peerPkg, 'swap_core.js'), 512 * 1024), peerWasm = await boundedFile(join(options.peerPkg, 'swap_core_bg.wasm'), 16 * 1024 * 1024);
  validateExports(peerMode, WebAssembly.Module.exports(new WebAssembly.Module(peerWasm)).map(row => row.name));
  const admission = JSON.parse(await boundedFile(options.admission, 128 * 1024)), qualificationBytes = await boundedFile(admission.qualification.path, 256 * 1024); need(hash(qualificationBytes) === admission.qualification.sha256, 'peer-qualification');
  const qualification = JSON.parse(qualificationBytes); const peerRow = qualification.artifacts?.find(row => row.mode === 'fixture');
  need(peerRow && [ ['swap_core.js', peerJs], ['swap_core_bg.wasm', peerWasm] ].every(([name, bytes]) => peerRow.files?.some(file => file.path === join(options.peerPkg, name) && file.sha256 === hash(bytes) && file.bytes === bytes.length)), 'peer-role-pins');
  const walletJs = await boundedFile(join(options.walletPkg, 'smirk_wasm.js'), 4 * 1024 * 1024), walletWasm = await boundedFile(join(options.walletPkg, 'smirk_wasm_bg.wasm'), 16 * 1024 * 1024);
  const ledger = join(ROOT, 'packages/core/dist/payments/utxo-spend-ledger.js'), originalLedger = await readFile(ledger, 'utf8'), activation = options.signedIntent?null:common.activateLedgerFixture(originalLedger, ledger);
  const clientSourceCommit40=execFileSync('git',['-C',ROOT,'rev-parse','HEAD'],{encoding:'utf8',timeout:5000,maxBuffer:128}).trim();need(/^[0-9a-f]{40}$/.test(clientSourceCommit40),'client-source-head');
  let entryProjection;const retainedEntry=options.firstEntryFile?['native-first-leader.ts','native-first-leader-waiting.ts'].map(name=>execFileSync('git',['-C',ROOT,'show',FIRST_ENTRY_FILE_SOURCE+':packages/e2e/fixtures/'+name],{encoding:'utf8',timeout:5000,maxBuffer:256*1024})):null;
  const consumed = new Map(), envDir = join(options.out, 'empty-environment'); await mkdir(envDir, { mode: 0o700 }); let transformed = 0;
  const previous = ['SMIRK_NATIVE_SWAP_ADMISSION', 'SMIRK_NATIVE_SWAP_ADMISSION_SHA256'].map(key => [key, process.env[key]]);
  process.env.SMIRK_NATIVE_SWAP_ADMISSION = options.admission; process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256 = options.admissionSha;
  let output=[];const ordinaryProjections=[];let legacyMakerProjection;
  const ordinaryPolicy=options.ordinaryLeader?ordinaryLeaderFixtureSelection(native.metadata,hash(walletWasm),join(options.out,'extension'),recoveryAlgorithm):null;
  try {
    for(const cold of options.ordinaryLeader?[false,true]:[false]){
    const result = await build({ configFile: false, root: ROOT, base:cold?'/cold/':'/', envDir, publicDir: false, logLevel: 'silent', plugins: [nativeSwapProductPlugin(), {
      name: 'fixed-ready-backup-test-inputs', enforce: 'pre',
      resolveId(id, importer) {
        if (id.endsWith('smirk_wasm.js') && importer && resolve(importer) === join(ROOT, 'packages/wasm/dist/index.js')) return '\0ready-backup-wallet';
        if(options.signedIntent&&!options.ordinaryLeader&&id.endsWith('native-leader-funding-qualification')&&importer&&importer.startsWith(join(ROOT,'packages/core/dist')+'/'))return '\0leader-postsign-qualification';
        if(options.signedIntent&&!options.ordinaryLeader&&id.endsWith('native-leader-funding-qualification.js')&&importer&&importer.startsWith(ROOT+'/packages/'))return '\0leader-postsign-qualification';
        if (id === '@smirk/internal/ready-backup-continuity-qualification' && options.continuity) return '\0ready-backup-continuity-test';
        if (id === '@smirk/internal/ready-backup-peer') return '\0ready-backup-peer';
        if (importer === '\0ready-backup-peer') { if (id === '@smirk/internal/protocol-owner') return join(ROOT, 'packages/extension/src/popup/protocol-owner.tsx');
          if (id === '@smirk/internal/protocol-bridge-host') return join(ROOT, 'packages/core/dist/swaps/basicswap/protocol-bridge-host.js'); throw new Refusal('peer-binding-import'); } return null;
      },
      async load(id) {
        if(id==='\0leader-postsign-qualification'){const path=join(ROOT,'packages/core/dist/internal/native-leader-funding-qualification.js');const source=await readFile(path,'utf8');consumed.set(path,hash(source));const marker='export const nativeLeaderFundingQualification = null;';need(source.split(marker).length===2,'qualification-module-shape');return source.replace(marker,'export const nativeLeaderFundingQualification = Object.freeze('+JSON.stringify({schema:1,purpose:'synthetic-native-leader-postsign',origin:LEADER_POSTSIGN_ORIGIN,clientSourceCommit40,nativeSourceDigest32:native.metadata.sourceManifestSha256,productWasmDigest32:native.metadata.wasmSha256,productGlueDigest32:native.metadata.moduleSha256,walletWasmDigest32:hash(walletWasm)})+');');}
        if(id==='\0ready-backup-continuity-test'){native.check();return 'export const configuration=Object.freeze('+JSON.stringify({enabled:true,purpose:'synthetic-ready-saved-file-continuity',product:native.metadata,walletJavaScriptDigest32:hash(walletJs),walletWasmDigest32:hash(walletWasm)})+');';}
        return id === '\0ready-backup-wallet' ? walletJs.toString('utf8') : id === '\0ready-backup-peer' ? peerJs.toString('utf8') : null;
      },
      async transform(source, id) {
        if (id.startsWith(ROOT + '/packages/') && !id.includes('?')) { const bytes = await readFile(id); need(bytes.toString('utf8') === source, 'consumed-source-changed'); consumed.set(id, hash(bytes)); }
        if(options.ordinaryLeader){
          let values;
          if(id===join(ROOT,'packages/core/dist/internal/native-ordinary-leader-admission.js'))values={reviewedOrdinaryLeaderAdmission:cold?null:ordinaryPolicy.initial,reviewedHistoricalLeaderSupport:ordinaryPolicy.historical};
          if(id===ledger)values={LTC_SPEND_LEDGER_INSTALLATION_ENABLED:true};
          if(id===join(ROOT,'packages/core/dist/payments/wow-spend-ledger.js')){const projected=projectSyntheticWowProducer(source,'packages/core/dist/payments/wow-spend-ledger.js');ordinaryProjections.push({path:id,cold,originalSha256:projected.provenance.sourceSha256,projectedSha256:projected.provenance.projectedSha256});return {code:projected.source,map:null};}
          if(id===join(ROOT,WOW_INSTALL_POLICY_COMPILED)){const projected=projectSyntheticWowInstallation(source,WOW_INSTALL_POLICY_COMPILED);ordinaryProjections.push({path:id,cold,originalSha256:projected.provenance.sourceSha256,projectedSha256:projected.provenance.projectedSha256});return {code:projected.source,map:null};}
          if(values){const projected=projectOrdinaryLeaderInitializers(source,id,values);ordinaryProjections.push({path:id,cold,originalSha256:projected.originalSha256,projectedSha256:projected.projectedSha256});return {code:projected.source,map:null};}
        }
        if(!options.signedIntent&&id===join(ROOT,'packages/extension/src/popup/protocol-owner.tsx')){
          const projected=projectLegacyReadyMakerEntrance(source,id);legacyMakerProjection={originalSha256:projected.originalSha256,projectedSha256:projected.projectedSha256,scope:projected.scope};return {code:projected.source,map:null};
        }
        if(retainedEntry&&id===join(ROOT,'packages/e2e/fixtures/native-ready-backup.ts')){const projected=projectFirstEntryFileFlow(source,...retainedEntry);entryProjection=projected.metadata;return {code:projected.source,map:null};}
        if (id === ledger&&!options.signedIntent) { need(source === originalLedger && transformed++ === 0, 'single-overlay'); return { code: activation.source, map: null }; } return null;
      },
      buildStart() { this.emitFile({ type: 'asset', fileName: 'wasm/smirk_wasm_bg.wasm', source: walletWasm }); this.emitFile({ type: 'asset', fileName: 'peer/swap_core_bg.wasm', source: peerWasm }); },
    }], resolve: { alias: { '@smirk/ui': join(ROOT, 'packages/ui/src/index.ts') } }, esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
      build: { outDir: join(options.out, cold?'cold-bundle':'bundle'), emptyOutDir: false, minify: false, sourcemap: false, rollupOptions: { input: join(ROOT, 'packages/e2e/fixtures/native-ready-backup.ts'), preserveEntrySignatures: 'strict', output: { entryFileNames: 'backup-fixture.js' } } } });
    need(!Array.isArray(result) && 'output' in result, 'fixed-build-output'); output.push(...result.output.map(row=>({...row,fileName:(cold?'cold/':'')+row.fileName})));
    }
  } finally { for (const [key, value] of previous) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  need(transformed === (options.signedIntent?0:1), 'single-overlay');
  if(options.ordinaryLeader)for(const cold of [false,true])for(const path of [WOW_INSTALL_POLICY_COMPILED,'packages/core/dist/payments/wow-spend-ledger.js'])need(ordinaryProjections.filter(row=>row.path===join(ROOT,path)&&row.cold===cold).length===1,'wow-policy-projection');
  const modules = new Set(output.filter(row => row.type === 'chunk').flatMap(row => Object.keys(row.modules))); const realm = admitReadyBackupRealms(modules);
  const source = []; for (const [path, sha256] of [...consumed].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) { need(hash(await readFile(path)) === sha256, 'source-changed-after-build'); source.push({ path, sha256 }); }
  const nativeInputs = []; for (const path of nativeCompileInputs(ROOT)) nativeInputs.push({ path, sha256: hash(await readFile(join(ROOT, path))) });
  const files = new Map(output.map(row => ['/' + row.fileName, row.type === 'chunk' ? Buffer.from(row.code) : Buffer.from(row.source)])); native.check();
  if(options.signedIntent){
    const manifest={manifest_version:3,name:'Smirk synthetic leader qualification',version:'0.3.2',permissions:['storage'],host_permissions:['http://127.0.0.1/*'],background:{service_worker:'recovery-identity.js',type:'module'},content_security_policy:{extension_pages:"script-src 'self' 'wasm-unsafe-eval';object-src 'none';connect-src 'self' "+LEADER_POSTSIGN_ORIGIN+' '+LEADER_POSTSIGN_ORIGIN.replace('http:','ws:')+";base-uri 'none';form-action 'none'"}};
    files.set('/manifest.json',Buffer.from(JSON.stringify(manifest)));files.set('/recovery-identity.js',Buffer.from('chrome.runtime.onInstalled.addListener(()=>{});chrome.runtime.onStartup.addListener(()=>{});'));files.set('/leader-qualification.html',Buffer.from('<!doctype html><script type="module" src="backup-fixture.js"></script>'));if(options.ordinaryLeader)files.set('/cold/leader-qualification.html',Buffer.from('<!doctype html><script type="module" src="backup-fixture.js"></script>'));
    await mkdir(join(options.out,'extension'),{mode:0o700});for(const[path,bytes]of files){const dest=join(options.out,'extension',path.slice(1));await mkdir(dirname(dest),{recursive:true,mode:0o700});await writeFile(dest,bytes,{flag:'wx',mode:0o600});}
  }
  const value = Object.freeze({ files, native, peerJs, peerWasm, walletJs, walletWasm, source, nativeInputs, recoveryAlgorithm,
    metadata: { schema: 1, ...(legacyMakerProjection?{legacyMakerProjection}:{}), ...(options.ordinaryLeader?{ordinaryProjections,qualification:'projected ordinary leader, not shipping activation'}:{}), ...(entryProjection?{entryProjection}:{}), source, nativeInputs, product: native.metadata, peer: { moduleSha256: hash(peerJs), wasmSha256: hash(peerWasm) },
      wallet: { javascriptDigest32: hash(walletJs), wasmDigest32: hash(walletWasm) }, overlay: options.signedIntent?null:{ originalSha256: hash(originalLedger), transformedSha256: hash(activation.source), sites: 1 }, realm,
      files: [...files].map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: hash(bytes) })), scope: options.signedIntent?'Synthetic original leader signed-intent qualification only; actual MV3 Chrome local storage and retained profile. Physical process proof is external, no financial release.':'Synthetic crypto/export test only; IDB-backed E2E local adapter, no privileged Chrome storage, restore or funding qualification.' } });
  preparations.add(value); preparationOptions.set(value,options); await writeFile(join(options.out, 'preparation.json'), JSON.stringify(value.metadata, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); return value;
}
const exportGuardCauses=new Map([
  ['Unknown artifact mode','artifact-mode'],['WASM export metadata is malformed','export-metadata'],
  ['Funded API differs from the selected boundary','funded-exports'],['Fixture API differs from the selected boundary','fixture-exports'],
  ['Follower API differs from the selected boundary','follower-exports'],['Recovery API differs from the selected boundary','recovery-exports'],
  ['Artifact exposes an unadmitted funded entry','unadmitted-funded-export'],['Product exposes a legacy fixture constructor','product-fixture-export'],
]);
function cause(error) {
  try { const projection=error&&typeof error==='object'?savedFileFailureProjections.get(error):undefined;if(projection)return projection.projection; if (error instanceof Refusal) return { kind: 'source-guard', cause: error.cause }; if(error instanceof FundedGuardRefusal){const value=Object.getOwnPropertyDescriptor(error,'message')?.value;return {kind:'native-export-guard',cause:exportGuardCauses.get(value)??'export-guard-unknown'};} const code = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
    return { kind: 'unknown', cause: typeof code === 'string' && errno.has(code) ? code : 'underlying-payload-withheld' }; } catch { return { kind: 'unknown', cause: 'unreadable-diagnostic' }; }
}
async function runPrepared(options, prepared, recovery) {
  need(preparations.has(prepared)&&preparationOptions.get(prepared)===options, 'original-preparation'); preparations.delete(prepared);preparationOptions.delete(prepared);if(options.signedIntent)activeLeaderPreparations.set(options,prepared);
  const require = createRequire(import.meta.url), { chromium } = require('@playwright/test'), { WebSocketServer } = require('ws');
  const events = [], subscriptions = new Map(), sockets = new Set(), evaluations = new Set(), requests = new Set(); let serverClosing = false; let financial = 0, sourceRefusals = 0, primaryCaught = false, cleanupCaught = false, primary, cleanup, result, savedFileReceipt, savedFileDiagnostic, browserReceipt, lastPhase = 'launch', fixtureCause = 'none', fixtureCauseDigest32 = null;
  const sourceFailures = []; const recordSourceFailure = error => { sourceRefusals++; if (sourceFailures.length < 32) sourceFailures.push(cause(error)); };
  const privatePassword=options.signedIntent?randomBytes(32):undefined;let fundingWire,postsignRetry;
  const state = { watchPosts: 0, heightsReads: 0, feeReads: 0, ltcReads: 0, fundingPosts:0 }; const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const handle = async (req, res) => {
    try {
      const path = req.url;
      if ((path==='/api/v1/wallet/utxo/broadcast'&&!options.signedIntent)||path==='/api/v1/wallet/lws/submit_tx') { financial++; send(res, 403, { error: 'Financial route disabled' }); return; }
      if (req.method === 'GET' && path === '/') { res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': `default-src 'none';worker-src 'none';script-src 'self' 'wasm-unsafe-eval';style-src 'unsafe-inline';connect-src 'self' ws://127.0.0.1:${server.address().port};object-src 'none';base-uri 'none';form-action 'none'` }); res.end('<script type="module" src="/backup-fixture.js"></script>'); return; }
      if (req.method === 'GET' && prepared.files.has(path)) { res.writeHead(200, { 'Content-Type': path.endsWith('.wasm') ? 'application/wasm' : path.endsWith('.js') ? 'text/javascript' : 'application/json', 'Cache-Control': 'no-store' }); res.end(prepared.files.get(path)); return; }
      if (req.method === 'GET' && path === '/api/v1/capabilities') { send(res, 200, { features: { native_ltc_evidence: true, native_wow_evidence: true } }); return; }
      if (req.method === 'GET' && path === '/api/v1/wallet/heights') { state.heightsReads++; send(res, 200, { btc: null, ltc: 106, xmr: null, wow: 51, grin: null }); return; }
      if (req.method === 'GET' && path === '/fixture/events') { send(res, 200, events); return; }
      if (req.method === 'GET' && path === '/fixture/stats') { send(res, 200, { ...state, forbiddenFinancialRequests: financial }); return; }
      if (req.method === 'GET' && path === '/fixture/listener') { const end = performance.now() + 3000; while (![...subscriptions.values()].some(rows => rows.size)) { need(!serverClosing && performance.now() < end, 'listener-deadline'); await new Promise(resolve => setTimeout(resolve, 5)); } send(res, 200, { ok: true }); return; }
      need(req.method === 'POST', 'fixed-source-route'); const chunks = []; let bytes = 0;
      for await (const chunk of req) { bytes += chunk.length; need(bytes <= 1024 * 1024, 'source-body-bound'); chunks.push(chunk); }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(options.signedIntent&&path==='/api/v1/wallet/utxo/broadcast'){need(body.asset==='ltc'&&typeof body.tx_hex==='string'&&/^[0-9a-f]+$/.test(body.tx_hex)&&body.tx_hex.length<=65536&&state.fundingPosts<2,'signed-intent-post');const{Transaction}=await import('@scure/btc-signer');const tx=Transaction.fromRaw(Buffer.from(body.tx_hex,'hex'));need(!fundingWire||fundingWire===body.tx_hex,'signed-intent-wire');fundingWire=body.tx_hex;state.fundingPosts++;send(res,state.fundingPosts===1?503:200,state.fundingPosts===1?{error:'Synthetic funding outcome unknown'}:{txid:tx.id});return;}
      if (path === '/fixture/incoming') { need(Array.isArray(body.events) && body.events.length > 0 && body.events.length <= 5, 'incoming-bound'); for (const wire of body.events) { need(typeof wire === 'string' && Buffer.byteLength(wire) <= 72 * 1024, 'incoming-bound'); const event = JSON.parse(wire); need(isReadyBackupEvent(event), 'incoming-event'); for (const [socket, filters] of subscriptions) for (const [id, filter] of filters) if (event.created_at >= filter.since && socket.readyState === 1) socket.send(JSON.stringify(['EVENT', id, event])); } send(res, 200, { ok: true }); return; }
      if (path === '/api/v1/wallet/utxo/utxos') { need(body.asset === 'ltc' && typeof body.address === 'string', 'utxo-query'); send(res, 200, { asset: 'ltc', address: body.address, utxos: [{ txid: hash('synthetic-selected-input'), vout: 300, value: 200000, height: 1 }] }); return; }
      if (path === '/api/v1/wallet/utxo/balance') { send(res, 200, { asset: 'ltc', address: body.address, confirmed: 200000, unconfirmed: 0 }); return; }
      if (path === '/api/v1/wallet/utxo/fee') { send(res, 200, { asset: 'ltc', sat_per_vb: 1 }); return; }
      if (path === '/api/v1/wallet/lws/unspent_outs') { state.feeReads++; need(body.asset === 'wow' && typeof body.address === 'string' && /^[0-9a-f]{64}$/.test(body.view_key), 'fee-query'); send(res, 200, { outputs: [], per_byte_fee: 1, fee_mask: 1 }); return; }
      if (path === '/api/v1/wallet/lws/wow_watch') { state.watchPosts++; need(hex(body.preparation_digest) && typeof body.address === 'string' && /^[0-9a-f]{64}$/.test(body.joint_view_key) && body.restore_origin === 50, 'watch-query'); send(res, 200, { preparation_digest: body.preparation_digest, address: body.address, restore_origin: body.restore_origin, start_height: 50, scanned_height: 51, tip_height: 52, tip_hash: hash('synthetic-watch-tip') }); return; }
      if (path === '/api/v1/wallet/utxo/ltc_evidence') { state.ltcReads++; send(res, 200, syntheticLtcPreflight(body)); return; }
      throw new Refusal('fixed-source-route');
    } catch (error) { recordSourceFailure(error); if (!res.headersSent) send(res, 400, { error: 'Fixed synthetic source refused' }); else res.destroy(); }
  };
  const server = createServer((req, res) => {
    const task = Promise.resolve().then(() => handle(req, res)); requests.add(task);
    void task.then(() => requests.delete(task), error => { requests.delete(task); recordSourceFailure(error); res.destroy(); });
  });
  const ws = new WebSocketServer({ server, path: '/relay', maxPayload: 72 * 1024 });
  ws.on('connection', socket => { sockets.add(socket); subscriptions.set(socket, new Map()); socket.on('error', () => {}); socket.on('close', () => { sockets.delete(socket); subscriptions.delete(socket); }); socket.on('message', bytes => {
    try { const data = JSON.parse(bytes.toString('utf8')); need(Array.isArray(data), 'relay-frame');
      if (data[0] === 'EVENT') { const event = data[1]; need(events.length < 7 && isReadyBackupEvent(event), 'relay-event'); events.push(JSON.stringify(event)); socket.send(JSON.stringify(['OK', event.id, true, 'accepted'])); }
      else if (data[0] === 'REQ') { need(typeof data[1] === 'string' && Number.isSafeInteger(data[2]?.since), 'relay-filter'); subscriptions.get(socket).set(data[1], data[2]); socket.send(JSON.stringify(['EOSE', data[1]])); }
      else if (data[0] === 'CLOSE') subscriptions.get(socket).delete(data[1]); else throw new Refusal('relay-frame');
    } catch (error) { recordSourceFailure(error); socket.close(1008, 'Fixed relay refusal'); }
  }); });
  const deadline = (work, milliseconds) => { let timer; return Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Refusal('owned-deadline')), milliseconds); })]).finally(() => clearTimeout(timer)); };
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(options.signedIntent?Number(new URL(LEADER_POSTSIGN_ORIGIN).port):0, '127.0.0.1', resolve); }); const origin = 'http://127.0.0.1:' + server.address().port;
    let denied = 0;
    const focus = options.signedIntent?(browser,work,observe)=>withPersistentLeaderPhase(browser,options,prepared,'original',work,observe):options.savedFile ? (browser,work,observe) => withReadyBackupSavedFileFocus(browser,options.out,work,observe) : withChromiumNativeFocus;
    await focus(chromium, (context,_artifacts,ownerSignal) => withReadyBackupPage(context, async context => {
      await context.route('**/*', route => { const req = route.request(); if ((options.signedIntent&&allowedReadyBackupExtensionRequest(req.url(),persistentLeaderSignals.get(ownerSignal).entry,prepared.files,req.method()))||allowedReadyBackupRequest(req.url(), origin, new Set(prepared.files.keys()), req.method())||(options.signedIntent&&req.method()==='POST'&&req.url()===origin+'/api/v1/wallet/utxo/broadcast')) return route.continue(); denied++; return route.abort(); });
      const selectedRelay = origin.replace('http:', 'ws:') + '/relay';
      await context.routeWebSocket(url => url.href !== selectedRelay, route => { denied++; route.close(); });
    }, async page => {
      if (recovery) { recovery.handoff = createReadyBackupHandoff(page, context, origin, prepared); await recovery.handoff.install(); }
      await page.goto(options.signedIntent?persistentLeaderSignals.get(ownerSignal).entry:origin); if(options.savedFile)await prepareReadyQualificationPage(page,ownerSignal); await page.bringToFront(); const passwordBytes = privatePassword??recovery?.passwordBytes ?? randomBytes(32); let password = passwordBytes.toString('hex'); if (!recovery&&!options.signedIntent) passwordBytes.fill(0);
      let interaction, interactionTask, evaluationCaught=false, evaluationPrimary;const caseStarted=performance.now();
      try {
        if(options.savedFile){interaction=createReadySavedFileInteraction(page,context,origin,options.out,ownerSignal,options.signedIntent?page.url():origin+'/');interactionTask=interaction.run();void interactionTask.catch(()=>{});}
        const evaluation = page.evaluate(async input => { const fixture = await import('/backup-fixture.js'); return input.ordinaryLeader?fixture.runOrdinaryLeaderQualification(input.value):input.signedIntent?fixture.runNativeLeaderPostsignQualification(input.value):input.continuity ? fixture.runReadyBackupSavedFileContinuity(input.value) : input.savedFile ? fixture.runReadyBackupSavedFile(input.value) : input.recovery ? fixture.runReadyBackupRecovery(input.value) : fixture.runReadyBackup(input.value); }, { ordinaryLeader:!!options.ordinaryLeader,signedIntent:!!options.signedIntent,recovery: !!recovery, savedFile:!!options.savedFile,continuity:!!options.continuity, value: { password, relay: origin.replace('http:', 'ws:') + '/relay', backend: origin + '/api/v1' } });
        evaluations.add(evaluation); void evaluation.then(() => evaluations.delete(evaluation), () => evaluations.delete(evaluation));
        const raw = options.savedFile ? (await deadline(Promise.all([evaluation,interactionTask]),420000))[0] : await deadline(evaluation, 120000);
        if(options.savedFile)savedFileReceipt=Object.freeze({...await interactionTask,caseElapsedMs:performance.now()-caseStarted});
        result = (options.signedIntent?validateLeaderPostsignSummary:options.continuity ? validateReadyBackupContinuitySummary : options.savedFile ? validateReadyBackupSavedFileSummary : validateReadyBackupSummary)(raw, { productWasmDigest32: prepared.native.metadata.wasmSha256, walletWasmDigest32: hash(prepared.walletWasm) }); lastPhase = 'complete'; }
      catch (error) {
        evaluationCaught=true;evaluationPrimary=error;
        try { const diagnostic = page.evaluate(async () => (await import('/backup-fixture.js')).diagnostic());
          evaluations.add(diagnostic); void diagnostic.then(() => evaluations.delete(diagnostic), () => evaluations.delete(diagnostic));
          const detail = validateReadyBackupDiagnostic(await deadline(diagnostic, 1000));
          lastPhase = detail.phase; fixtureCause = detail.cause; fixtureCauseDigest32 = detail.causeDigest32; } catch {}
        throw error;
      }
      finally { password = ''; if(interaction){savedFileDiagnostic=interaction.diagnostic();try{const terminal=interaction.close();trackReadyQualificationRetirement(ownerSignal,terminal);await deadline(terminal,5000);}catch(error){throw savedFileFailure(evaluationCaught,evaluationPrimary,[error],'Saved-file case or retirement refused.');}} }
      need(denied === 0 && financial === 0 && sourceRefusals === 0 && state.watchPosts === (options.continuity||options.signedIntent?2:1) && state.heightsReads >= 2 && state.feeReads === 1 && state.ltcReads >= 1 && events.length === 7, 'actual-source-observations');
    }), receipt => { browserReceipt = receipt; });
    if(options.signedIntent){
      postsignRetry=await withPersistentLeaderPhase(chromium,options,prepared,'retry',async(context,_directory,signal)=>{
        let denied=0;const deniedKinds=new Set();await context.route('**/*',route=>{const url=route.request().url();if(allowedReadyBackupExtensionRequest(url,persistentLeaderSignals.get(signal).entry,prepared.files,route.request().method())||allowedReadyBackupRequest(url,origin,new Set(prepared.files.keys()),route.request().method())||(url===origin+'/api/v1/wallet/utxo/broadcast'&&route.request().method()==='POST'))return route.continue();denied++;deniedKinds.add(readyBackupDeniedRequestKind(url,origin));return route.abort();});
        await context.routeWebSocket(url=>url.href!==origin.replace('http:','ws:')+'/relay',route=>{denied++;route.close();});const page=await context.newPage();await page.goto(persistentLeaderSignals.get(signal).entry);await prepareReadyQualificationPage(page,signal);await page.bringToFront();
        const evaluation=page.evaluate(async input=>{const fixture=await import(input.ordinary?'/cold/backup-fixture.js':'/backup-fixture.js');const value={password:input.password,expected:input.expected};return input.ordinary?fixture.retryOrdinaryLeaderQualification(value):fixture.retryNativeLeaderPostsignQualification(value);},{ordinary:!!options.ordinaryLeader,password:privatePassword.toString('hex'),expected:result});evaluations.add(evaluation);void evaluation.then(()=>evaluations.delete(evaluation),()=>evaluations.delete(evaluation));let raw;try{raw=await deadline(evaluation,420000);}catch(error){
          try{const observed=page.evaluate(async ordinary=>(await import(ordinary?'/cold/backup-fixture.js':'/backup-fixture.js')).diagnostic(),!!options.ordinaryLeader);evaluations.add(observed);void observed.then(()=>evaluations.delete(observed),()=>evaluations.delete(observed));const detail=validateReadyBackupDiagnostic(await deadline(observed,1000));lastPhase=detail.phase;fixtureCause=detail.cause;fixtureCauseDigest32=detail.causeDigest32;}catch{}throw error;
        }need(denied===0,'signed-intent-network-'+[...deniedKinds].sort().join('-'));return validateLeaderRetrySummary(raw,result);
      },receipt=>{browserReceipt=receipt;});need(state.fundingPosts===2,'signed-intent-post-count');
    }
    if(options.savedFile)need(JSON.stringify(await inspectReadySavedFile(join(options.out,'saved-recovery.smkr')))===JSON.stringify(savedFileReceipt?.file),'saved-file-changed-after-cleanup');
    prepared.native.check(); for (const row of prepared.source) need(hash(await readFile(row.path)) === row.sha256, 'source-changed-during-run');
  } catch (error) { primaryCaught = true; primary = error; }
  finally {
    privatePassword?.fill(0);fundingWire=undefined;activeLeaderPreparations.delete(options);
    recovery?.handoff?.retireSource();
    try { await retireReadyBackupResources([async () => { for (const socket of sockets) socket.terminate(); await deadline(new Promise((resolve, reject) => ws.close(error => error ? reject(error) : resolve())), 5000); },
      async () => { serverClosing = true; const stopped = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await retireReadyBackupResources([() => { server.closeAllConnections(); }, () => deadline(stopped, 5000), () => deadline(Promise.allSettled([...requests]), 5000)]); },
      async () => { await deadline(Promise.allSettled([...evaluations]), 5000); }]); } catch (error) { cleanupCaught = true; cleanup = error; }
  }
  if (!primaryCaught && !result) { primaryCaught = true; primary = new Refusal('validated-result-missing'); }
  const report = { schema: 1, ...(options.ordinaryLeader?{ordinaryLeaderQualification:{sourceProjected:true,initialAdmissionDisabledAtColdOpen:true,shippingActivation:false}}:{}), kind: options.signedIntent?'synthetic-native-leader-postsign-run':options.continuity ? 'synthetic-ready-backup-fundless-continuity-run' : options.savedFile ? 'synthetic-ready-backup-saved-file-run' : 'synthetic-ready-backup-run', ...(options.savedFile?{savedFile:savedFileReceipt??null,savedFileDiagnostic:savedFileDiagnostic??null}:{}), ...(options.signedIntent?{exactRetry:postsignRetry??null,persistentProfilePhysicalProof:'external-supervisor-required'}:{}),status: primaryCaught || cleanupCaught ? 'failed' : 'passed', result: result ?? null, phase: lastPhase, fixtureCause, fixtureCauseDigest32, cause: primaryCaught ? cause(primary) : null,
    retirementFailure: cleanupCaught ? cause(cleanup) : null, browserReceipt: browserReceipt ?? null, sourceObservations: { ...state, forbiddenFinancialRequests: financial, sourceRefusals, sourceFailures, sourceFailuresOverflow: sourceRefusals > sourceFailures.length, publishedFrames: events.length, requestJobsTerminal: requests.size === 0, browserEvaluationsTerminal: evaluations.size === 0 },
    scope: options.signedIntent?{description:'Synthetic original-product MV3 saved file, Source8 signed intent and same-profile exact retry only. Actual physical process proof requires the external supervisor. No real funds, C1/follower/whole-profile-loss or release qualification.'}:options.continuity ? {archiveAuthenticationClaim:false,description:'Actual saved-file continuity through final Core release refusal only. No signer, broadcast, funding or release admission.'} : options.savedFile ? {archiveAuthenticationClaim:false,description:'Attempt genuine original-host saved ciphertext download, trusted pathname reopen and fresh file authentication. No power-loss durability, packaged extension, Desktop picker, cold restart, funding or release claim.'} : recovery ? { ...READY_BACKUP_RUN_SCOPE, description: 'Synthetic authenticated export and fixed private RAM handoff only; target recovery and original-host funding completion remain separate.' } : READY_BACKUP_RUN_SCOPE };
  return finalizeReadyBackupReport(report, [...(primaryCaught ? [{ stage: 'primary', error: primary }] : []), ...(cleanupCaught ? [{ stage: 'retirement', error: cleanup }] : [])],
    value => writeFile(join(options.out, 'result.json'), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }));
}
/** Only the fixed source-owned orchestrator consumes this synthetic in-process payload. */
export async function withReadyBackupRecovery(args, consume, env = process.env) {
  need(typeof consume === 'function', 'fixed-recovery-consumer');
  const options = admitReadyBackup(args, env); need(!options.savedFile,'saved-file-not-ram-recovery');
  const prepared = await prepareReadyBackup(options);
  const recovery = { passwordBytes: randomBytes(32), handoff: undefined };
  const check = async () => {
    prepared.native.check();
    for (const row of prepared.source) need(hash(await readFile(row.path)) === row.sha256, 'source-changed-after-cleanup');
    for (const [path, bytes] of [[join(options.peerPkg, 'swap_core.js'), prepared.peerJs], [join(options.peerPkg, 'swap_core_bg.wasm'), prepared.peerWasm],
      [join(options.walletPkg, 'smirk_wasm.js'), prepared.walletJs], [join(options.walletPkg, 'smirk_wasm_bg.wasm'), prepared.walletWasm]])
      need(hash(await boundedFile(path, bytes.length)) === hash(bytes), 'artifact-changed-after-cleanup');
  };
  const producerArtifacts = Object.freeze({ product: prepared.native.metadata,
    wallet: Object.freeze({ javascriptDigest32: hash(prepared.walletJs), wasmDigest32: hash(prepared.walletWasm) }) });
  return completeReadyBackupRecovery(recovery, () => runPrepared(options, prepared, recovery), check,
    payload => consume({ ...payload, producerArtifacts }));
}
async function completeReadyBackupRecovery(recovery, producer, check, consume) {
  let primaryCaught = false, primary, report;
  try {
    report = await producer(); await check();
    need(report.status === 'passed' && report.result && recovery.handoff, 'producer-not-complete');
    await recovery.handoff.consume(report.result, recovery.passwordBytes, consume); await check();
  } catch (error) { primaryCaught = true; primary = error; }
  const retired = await Promise.allSettled([Promise.resolve().then(() => recovery.handoff?.close()), Promise.resolve().then(() => recovery.passwordBytes.fill(0))]);
  const failures = retired.filter(row => row.status === 'rejected').map(row => row.reason);
  if (primaryCaught || failures.length) {
    const error = new AggregateError([...(primaryCaught ? [primary] : []), ...failures], 'Ready recovery composition refused.');
    finalDiagnostics.set(error, Object.freeze([...(primaryCaught ? [{ stage: 'primary', ...cause(primary) }] : []), ...failures.map(value => ({ stage: 'retirement', ...cause(value) }))]));
    throw error;
  }
  return report;
}
export async function main(args = process.argv.slice(2), env = process.env) { const options = admitReadyBackup(args, env); const prepared = await prepareReadyBackup(options); return runPrepared(options, prepared); }
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main(); process.stdout.write('Synthetic prefunding backup producer passed.\n'); }
  catch (error) { const safe = readyBackupFailureDiagnostic(error); process.stderr.write('Ready backup producer refused: ' + JSON.stringify(safe) + '.\n'); process.exitCode = 1; }
}
