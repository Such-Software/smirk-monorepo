/** Dedicated synthetic nonchain ledger persistence. Password and restart association remain in RAM. */
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createNativeSettlementRecoverySupervisor, nativeSettlementRecoveryBrowserRefusal } from '../../../scripts/lib/native-settlement-recovery-browser.mjs';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const hash = value => createHash('sha256').update(value).digest('hex');
const admitted = new WeakSet(), failures = new WeakMap();
class QualificationRefusal extends Error {
  constructor(cause, errors = [], report) { super('WOW ledger qualification refused.'); failures.set(this, Object.freeze({ cause, errors, report })); }
}
const need = (value, cause) => { if (!value) throw new QualificationRefusal(cause); };
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
function closed(value, names) {
  need(value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)), 'closed-data');
  const fields = Object.getOwnPropertyDescriptors(value);
  need(Reflect.ownKeys(fields).length === names.length && names.every(name => fields[name] && 'value' in fields[name]), 'closed-data');
  return Object.fromEntries(names.map(name => [name, fields[name].value]));
}
function canonicalPath(value) {
  return typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && isAbsolute(value) && resolve(value) === value && dirname(value) !== value;
}
function privateDirectory(value) {
  const s = lstatSync(value);
  need(realpathSync(value) === value && s.isDirectory() && !s.isSymbolicLink() && s.uid === process.getuid?.() && (s.mode & 0o7777) === 0o700, 'private-directory');
}
function read(path, digest, maximum) {
  need(canonicalPath(path), 'input-path');
  const before = lstatSync(path);
  need(realpathSync(path) === path && before.isFile() && !before.isSymbolicLink() && before.nlink === 1 && before.size > 0 && before.size <= maximum, 'input-file');
  const bytes = readFileSync(path), after = lstatSync(path);
  need(bytes.length === before.size && ['dev','ino','size','mtimeMs','ctimeMs'].every(key => before[key] === after[key])
    && (!digest || hash(bytes) === digest), 'input-differs'); return bytes;
}
function readBuild(path, digest, purpose = 'wow-ordinary-ledger') {
  const bytes = read(path, digest, 2 * 1024 * 1024); let json;
  try { json = JSON.parse(bytes.toString('utf8')); } catch { throw new QualificationRefusal('build-json'); }
  const build = closed(json, ['schema','kind','purpose','qualification','sourceCommit','extensionDirectory','artifactDigest32','files','nativeAdmission','product','wallet','tools','inputs','scope']);
  const kind = purpose === 'wow-ordinary-send' ? 'wow-ordinary-send-qualification-build' : 'wow-ordinary-ledger-qualification-build';
  need(build.schema === 1 && build.kind === kind && build.purpose === purpose
    && /^[0-9a-f]{40}$/.test(build.sourceCommit) && hex(build.artifactDigest32)
    && build.extensionDirectory === join(dirname(path), 'extension'), 'build-identity');
  const q = closed(build.qualification, ['schema','sourceCommit','walletJavascript32','walletWasm32','nativeAdmission32']);
  const wallet = closed(build.wallet, ['javascriptDigest32','wasmDigest32']), native = closed(build.nativeAdmission, ['path','sha256']);
  need(q.schema === 1 && q.sourceCommit === build.sourceCommit && hex(q.walletJavascript32) && hex(q.walletWasm32) && hex(q.nativeAdmission32)
    && q.walletJavascript32 === wallet.javascriptDigest32 && q.walletWasm32 === wallet.wasmDigest32 && q.nativeAdmission32 === native.sha256, 'build-association');
  return build;
}
async function checkBuild(build) {
  need(Array.isArray(build.inputs) && build.inputs.length > 0 && build.inputs.length <= 1024 && Array.isArray(build.tools) && build.tools.length === 4, 'build-inputs');
  let total = 0; const seen = new Set();
  for (const raw of build.inputs) {
    const row = closed(raw, ['path','sha256']), relative = typeof row.path === 'string' && row.path.startsWith(ROOT + '/') ? row.path.slice(ROOT.length + 1) : '';
    need(relative && !relative.split('/').some(part => !part || part.startsWith('.')) && hex(row.sha256) && !seen.has(row.path)
      && (['Cargo.toml','Cargo.lock'].includes(relative) || relative.startsWith('crates/') || relative.startsWith('packages/')
        || relative === 'scripts/lib/native-settlement-recovery-browser.mjs'), 'build-inputs');
    seen.add(row.path); total += read(row.path, row.sha256, 16 * 1024 * 1024).length;
    need(total <= 512 * 1024 * 1024, 'build-inputs');
  }
  const require = createRequire(import.meta.url), tools = new Set([realpathSync(process.execPath), require.resolve('vite'), require.resolve('vite/package.json'), require.resolve('tsx/esm/api')]);
  for (const raw of build.tools) {
    const row = closed(raw, ['path','bytes','sha256']);
    need(tools.delete(row.path) && hex(row.sha256) && Number.isSafeInteger(row.bytes)
      && read(row.path, row.sha256, 256 * 1024 * 1024).length === row.bytes, 'build-tools');
  }
  need(tools.size === 0, 'build-tools');
  const { tsImport } = require('tsx/esm/api');
  const { readNativeProductAdmission } = await tsImport(pathToFileURL(join(ROOT, 'packages/extension/native-swap-product-plugin.ts')).href, import.meta.url);
  const native = readNativeProductAdmission(build.nativeAdmission.path, build.nativeAdmission.sha256); native.check();
  need(JSON.stringify(native.metadata) === JSON.stringify(build.product), 'native-association');
}
function admitQualification(args, env, purpose) {
  const flags = ['--build','--build-sha256','--case-directory','--out'];
  need(Array.isArray(args) && args.length === 8 && flags.every((flag, i) => args[i * 2] === flag), 'fixed-options');
  const value = { build: args[1], buildSha256: args[3], caseDirectory: args[5], out: args[7] };
  need(hex(value.buildSha256) && [value.build,value.caseDirectory,value.out].every(canonicalPath), 'fixed-options');
  need(!Object.entries(env).some(([key,value]) => value && (key.startsWith('VITE_') || ['NODE_OPTIONS','DEBUG','PWDEBUG','PLAYWRIGHT_BROWSERS_PATH','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','CHROME_PATH','CHROMIUM_PATH'].includes(key))), 'execution-override');
  privateDirectory(value.caseDirectory); need(dirname(value.out) === value.caseDirectory && readdirSync(value.caseDirectory).length === 0, 'new-case');
  const build = readBuild(value.build, value.buildSha256, purpose);
  need(!value.caseDirectory.startsWith(build.extensionDirectory + '/') && !build.extensionDirectory.startsWith(value.caseDirectory + '/')
    && value.caseDirectory !== build.extensionDirectory, 'case-overlap');
  const result = Object.freeze({ ...value, artifact: build }); admitted.add(result); return result;
}
export function admitWowOrdinaryLedger(args, env = process.env) { return admitQualification(args, env, 'wow-ordinary-ledger'); }
export function admitWowOrdinarySend(args, env = process.env) { return admitQualification(args, env, 'wow-ordinary-send'); }
const BOUNDARIES = new Set(['write','readback','prepare','validate-preparation','sign','validate-signed','returned-prepare','returned-validate-preparation','returned-sign','returned-validate-signed']);
const CASES = new Set(['conflict','released','reserved','preparing','prepare-returned','prepared','sign-returned','signed-readback','primary','subaddress']);
const PHASES = new Set(['Reserved','ReleasedBeforePreparation','ReleasedBeforeSigning','PreparingStarted','Prepared','SigningStarted','Signed']);
export function assertWowOrdinaryLedgerResult(input, phase) {
  if (input && typeof input === 'object' && Object.getOwnPropertyDescriptor(input, 'ok')?.value === false) {
    const denied = closed(input, ['ok','refusal']), refusal = closed(denied.refusal, ['cause']);
    const causes = new Set(['qualification_closed','qualification_module','qualification_revoked','qualification_observation_bound',
      'qualification_original_inventory','qualification_original_association','qualification_exact_retry','qualification_input_ownership',
      'qualification_platform','qualification_origin','qualification_inventory','qualification_attempt','qualification_backend',
      'qualification_conflict_not_refused','qualification_hold_missing','qualification_release_readback','qualification_fault_not_reached',
      'qualification_retirement','qualification_result','qualification_failed','qualification_durable_order']);
    const ledgerCauses = new Set([
  'address', 'admission_required', 'admission_revoked', 'attempt_binding',
  'authority_history', 'backend_selection_required', 'canonical_u64', 'change_ownership',
  'conflicting_holds', 'current_wallet_requires_wow_spend_gate', 'custodian_admission_required', 'database_blocked',
  'database_closed', 'database_missing', 'database_open', 'database_open_revoked',
  'database_open_timeout', 'database_presence_inconsistent', 'database_read', 'database_retirement_failed',
  'database_schema', 'database_write_unknown', 'duplicate_attempt', 'duplicate_input',
  'duplicate_operation', 'enrollment_already_required', 'enrollment_missing', 'enrollment_password_unlock_required',
  'enrollment_readback', 'enrollment_schema', 'enrollment_unknown', 'envelope',
  'exact_readback_required', 'fixed_wallet_producer_unavailable', 'hash', 'indexeddb_required',
  'input_ownership_or_conflict', 'installation_closed', 'installation_incomplete', 'integer',
  'ledger_enrollment_required', 'ledger_genesis_missing', 'ledger_header', 'lock_unavailable',
  'namespace', 'native_preparation_bounds', 'native_preparation_changed', 'native_preparation_result',
  'native_signed_changed', 'native_signed_result', 'native_summary_binding', 'native_summary_bounds',
  'native_summary_schema', 'native_wire_binding', 'native_wire_bounds', 'observation_binding',
  'observer_retirement_failed', 'operation_binding', 'operation_capacity', 'operation_identity',
  'operation_lifetime_or_module_changed', 'operation_missing', 'operation_phase', 'operation_queue_unavailable',
  'operation_reference_required', 'operation_scope', 'operation_transition', 'ordinary_operation_source_closed',
  'original_operation_route', 'orphan_ledger', 'persistent_storage_required', 'phase',
  'plan_balance', 'plan_digest', 'plan_scope', 'preparation_binding',
  'preparation_missing', 'preparation_not_replayable', 'preparation_transition', 'profile_lock_retirement_failed',
  'record_bounds', 'record_schema', 'release_after_preparation', 'revision_conflict',
  'ring_order', 'ring_real', 'routing_changed', 'signed_binding',
  'signed_cache_binding', 'signed_missing', 'signed_transition', 'snapshot_bounds',
  'source', 'storage_authority_required', 'strict_durability_required', 'sweep_source_key',
  'unexpected_ledger', 'wallet_changed', 'wallet_identity', 'wallet_lock_retirement_failed',
  'wallet_module_unqualified', 'web_locks_required', 'wire_bounds',
    ]);
    const databaseCauses = new Set(['database_open','database_read','database_write_unknown','strict_durability_required']);
    const databaseErrors = new Set(['AbortError','ConstraintError','DataError','InvalidStateError','NotFoundError','QuotaExceededError','ReadOnlyError','SecurityError','TransactionInactiveError','UnknownError','VersionError','TimeoutError']);
    const parts = typeof refusal.cause === 'string' ? refusal.cause.split(':') : [];
    need(causes.has(refusal.cause) || ledgerCauses.has(refusal.cause) || parts.length === 2 && databaseCauses.has(parts[0]) && databaseErrors.has(parts[1]), 'entry-refused'); throw new QualificationRefusal(refusal.cause);
  }
  const envelope = closed(input, ['ok','result']); need(envelope.ok === true, 'entry-refused');
  const result = closed(envelope.result, ['schema','kind','phase','association','events','cachedSigned32','financialActivation','resourcesRetired']);
  need(result.schema === 1 && result.kind === 'wow-ordinary-ledger-qualification' && result.phase === phase && ['create','resume'].includes(phase)
    && result.financialActivation === false && result.resourcesRetired === true && hex(result.cachedSigned32), 'entry-result');
  const association = closed(result.association, ['schema','build32','wallet32','namespace32','genesis32','fixture32','rows32','interruptedWire32']);
  need(association.schema === 1 && Object.entries(association).every(([key,value]) => key === 'schema' || hex(value)), 'entry-association');
  need(Array.isArray(result.events) && result.events.length > 0 && result.events.length <= 512
    && Reflect.ownKeys(result.events).length === result.events.length + 1
    && Array.from({ length: result.events.length }, (_, i) => Object.hasOwn(Object.getOwnPropertyDescriptor(result.events, String(i)) ?? {}, 'value')).every(Boolean), 'entry-events');
  let last = 0;
  const events = result.events.map(raw => {
    const event = closed(raw, ['case','boundary','phase','elapsedMs']);
    need(CASES.has(event.case) && BOUNDARIES.has(event.boundary) && PHASES.has(event.phase) && Number.isFinite(event.elapsedMs) && event.elapsedMs >= last && event.elapsedMs < 120000, 'entry-events');
    last = event.elapsedMs; return Object.freeze(event);
  });
  return Object.freeze({ association: Object.freeze(association), events: Object.freeze(events), cachedSigned32: result.cachedSigned32 });
}
export function wowOrdinaryLedgerFailure(error) {
  try {
    const own = failures.get(error); if (own) return Object.freeze({ kind: 'source-guard', cause: own.cause });
    const supervisor = nativeSettlementRecoveryBrowserRefusal(error); if (supervisor) return Object.freeze({ kind: 'browser-supervisor', cause: supervisor.stage });
  } catch { /* Unknown values disclose no properties. */ }
  return Object.freeze({ kind: 'unknown', cause: 'diagnostic withheld' });
}
async function runWithSupervisor(options, build, createSupervisor, recheck) {
  let owner, association, originalSigned32, caught = false, primary, entryFailure = null;
  const terminals = [], observations = [], cleanup = [], passwordBytes = randomBytes(32);
  let password = passwordBytes.toString('hex'); passwordBytes.fill(0);
  try {
    await recheck();
    owner = await createSupervisor({ caseDirectory: options.caseDirectory, extensionDirectory: build.extensionDirectory, artifactDigest32: build.artifactDigest32 });
    for (const phase of ['import','verify']) {
      await recheck();
      let observed;
      await owner.runPhase(phase, async ({ page }) => {
        const frame = page.mainFrame(), url = page.url();
        need(frame === page.mainFrame() && /^chrome-extension:\/\/[a-p]{32}\/recovery\.html\?phase=(import|verify)$/.test(url)
          && url.endsWith('?phase=' + phase), 'owned-frame');
        // Only these two fixed entry functions receive the private RAM transfer.
        const value = phase === 'import' ? await page.evaluate(async secret => {
          const entry = await import(chrome.runtime.getURL('recovery.js')); return entry.createWowOrdinaryLedger(secret);
        }, password) : await page.evaluate(async input => {
          const entry = await import(chrome.runtime.getURL('recovery.js')); return entry.resumeWowOrdinaryLedger(input.password, input.association);
        }, { password, association });
        need(frame === page.mainFrame() && page.url() === url, 'owned-frame');
        try { observed = assertWowOrdinaryLedgerResult(value, phase === 'import' ? 'create' : 'resume'); }
        catch(error) { entryFailure = wowOrdinaryLedgerFailure(error); throw error; }
        if (phase === 'import') { association = observed.association; originalSigned32 = observed.cachedSigned32; }
        else need(JSON.stringify(observed.association) === JSON.stringify(association) && observed.cachedSigned32 === originalSigned32, 'restart-association');
      }, receipt => { terminals.push(receipt); });
      need(observed && terminals.at(-1)?.ok === true && terminals.at(-1)?.pendingTasks === 0
        && terminals.at(-1)?.profile?.retained === true && terminals.at(-1)?.profileDeleted === false, 'phase-terminal');
      observations.push({ phase, cachedSigned32: observed.cachedSigned32, events: observed.events, associationDigest32: hash(JSON.stringify(observed.association)) });
    }
    await recheck();
  } catch (error) { caught = true; primary = error; }
  try { await owner?.close(); } catch (error) { cleanup.push(error); }
  password = ''; association = undefined;
  const report = Object.freeze({ schema: 1, kind: 'wow-ordinary-ledger-qualification-run', status: caught || cleanup.length ? 'failed' : 'passed', observations, terminals,
    cause: caught ? wowOrdinaryLedgerFailure(primary) : null, entryFailure, retirementFailures: cleanup.map(wowOrdinaryLedgerFailure),
    scope: 'Synthetic nonchain persisted wallet ledger only. No ordinary send, submission, chain inventory, funding or release activation.', financialActivation: false });
  if (caught || cleanup.length) throw new QualificationRefusal(caught ? wowOrdinaryLedgerFailure(primary).cause : 'retirement', [...(caught ? [primary] : []), ...cleanup], report);
  return report;
}
export async function runWowOrdinaryLedger(options) {
  need(admitted.has(options), 'original-admission'); admitted.delete(options);
  const build = readBuild(options.build, options.buildSha256);
  need(JSON.stringify(build) === JSON.stringify(options.artifact), 'build-differs');
  let result;
  try { result = await runWithSupervisor(options, build, createNativeSettlementRecoverySupervisor, async () => {
    need(JSON.stringify(readBuild(options.build, options.buildSha256)) === JSON.stringify(build), 'build-differs'); await checkBuild(build);
  }); } catch (error) {
    const report = failures.get(error)?.report;
    if (report) try { writeFileSync(options.out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
    catch (cleanup) { throw new QualificationRefusal(wowOrdinaryLedgerFailure(error).cause, [error, cleanup]); }
    throw error;
  }
  writeFileSync(options.out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); return result;
}
const SEND_FAILURE_CAUSES = new Set(['qualification_closed','qualification_module','qualification_revoked','qualification_platform','qualification_origin',
  'qualification_inventory','qualification_attempt','qualification_input_ownership','qualification_result','qualification_send_refused',
  'ordinary_query_unavailable','ordinary_inputs_unavailable','follower_decoy_capacity','follower_decoy_conflict',
  'operation_lifetime_or_module_changed','native_preparation_result','native_signed_result','wallet_module_unqualified']);
const SEND_OWNER_STAGES = new Set(['admission','qualification-module','platform','bridge-load','bridge-owner','empty-inventory','create-wallet',
  'created-inventory','wallet-codec','backend','synthetic-outputs','rendered-send','ledger-reopen','ledger-readback']);
const SEND_BRIDGE_STAGES = new Set(['not-started','admission','journal','dom','transport','render','gesture','send','journal-readback']);
const SEND_DIAGNOSTIC_CLASSES = new Set(['AggregateError','ReferenceError','TypeError','SyntaxError','Error','unknown']);
function safeSyntheticCause(cause) {
  if (typeof cause !== 'string') return false;
  if (SEND_FAILURE_CAUSES.has(cause)) return true;
  try { assertWowOrdinaryLedgerResult({ ok:false, refusal:{cause} }, 'create'); }
  catch (error) { return wowOrdinaryLedgerFailure(error).cause === cause && cause !== 'entry-refused'; }
  return false;
}
export function wowOrdinarySendEntryFailure(value) {
  try {
    const envelope = closed(value, ['ok','refusal','diagnostic']), refusal = closed(envelope.refusal, ['cause']);
    const detail = closed(envelope.diagnostic, ['step','ownerStage','bridgeStage','errorClass','wasmCause','nestedCauses']);
    need(envelope.ok === false && safeSyntheticCause(refusal.cause)
      && ['wasm-init','owner'].includes(detail.step) && (detail.ownerStage === null || SEND_OWNER_STAGES.has(detail.ownerStage))
      && SEND_BRIDGE_STAGES.has(detail.bridgeStage) && SEND_DIAGNOSTIC_CLASSES.has(detail.errorClass)
      && (detail.wasmCause === null || ['timeout','response','bounds','body','length','transport','retirement'].includes(detail.wasmCause))
      && Array.isArray(detail.nestedCauses), 'entry-diagnostic');
    const fields = Object.getOwnPropertyDescriptors(detail.nestedCauses), length = fields.length?.value;
    need(Number.isSafeInteger(length) && length >= 0 && length <= 4 && Reflect.ownKeys(fields).length === length + 1, 'entry-diagnostic');
    const nested = Array.from({length}, (_, index) => { const field = fields[String(index)]; need(field && 'value' in field && safeSyntheticCause(field.value), 'entry-diagnostic'); return field.value; });
    return Object.freeze({ cause: refusal.cause, diagnostic: Object.freeze({ step: detail.step, ownerStage: detail.ownerStage,
      bridgeStage: detail.bridgeStage, errorClass: detail.errorClass, wasmCause: detail.wasmCause, nestedCauses: Object.freeze(nested) }) });
  } catch { /* Unknown values disclose no properties. */ }
  return Object.freeze({ cause: 'qualification_failed' });
}

export function assertWowOrdinarySendResult(envelope) {
  const value = closed(envelope, ['ok','result']);
  need(value.ok === true, 'entry-refused');
  const result = closed(value.result, ['schema','kind','inputCount','randomRequests','submissionCount','nativeParsed','amountAtomic','feeAtomic','txid32','journalReadback','ledgerReadback','resourcesRetired','financialActivation']);
  need(Array.isArray(result.randomRequests), 'entry-result');
  const fields = Object.getOwnPropertyDescriptors(result.randomRequests), length = fields.length?.value;
  need(Number.isSafeInteger(length) && length >= 2 && length <= 3 && Reflect.ownKeys(fields).length === length + 1, 'entry-result');
  const requests = Array.from({ length }, (_, index) => { const field = fields[String(index)]; need(field && 'value' in field, 'entry-result'); return field.value; });
  need(result.schema === 1 && result.kind === 'wow-ordinary-send-qualification' && result.inputCount === 30
    && requests.every(count => count === 651) && result.submissionCount === 1 && result.nativeParsed === true
    && typeof result.amountAtomic === 'string' && typeof result.feeAtomic === 'string'
    && /^(0|[1-9][0-9]*)$/.test(result.amountAtomic) && /^(0|[1-9][0-9]*)$/.test(result.feeAtomic)
    && BigInt(result.amountAtomic) > 0n && BigInt(result.feeAtomic) > 0n
    && BigInt(result.amountAtomic) + BigInt(result.feeAtomic) <= 30000000000000n && hex(result.txid32)
    && result.journalReadback === true && result.ledgerReadback === true && result.resourcesRetired === true && result.financialActivation === false, 'entry-result');
  return Object.freeze({ inputCount: result.inputCount, randomRequests: Object.freeze(requests),
    submissionCount: result.submissionCount, nativeParsed: true, journalReadback: true, ledgerReadback: true, amountAndFeeWithinInputs: true });
}

const SEND_ERROR_NAMES = new Set(['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'AbortError', 'TimeoutError', 'InvalidStateError', 'SecurityError']);
/** Fixed error class only; never reads getters, messages, stacks or causes. */
export function wowOrdinarySendErrorClass(value) {
  try {
    if (!value || typeof value !== 'object') return 'unknown';
    let cursor = value;
    for (let index = 0; cursor && index < 5; index++, cursor = Object.getPrototypeOf(cursor)) {
      const field = Object.getOwnPropertyDescriptor(cursor, 'name');
      if (field) return 'value' in field && typeof field.value === 'string' && SEND_ERROR_NAMES.has(field.value) ? field.value : 'unknown';
    }
  } catch { /* Uninspectable values stay withheld. */ }
  return 'unknown';
}
/** Uses the existing browser supervisor; every chain response is fixture-local. */
export async function runWowOrdinarySend(options) {
  need(admitted.has(options), 'original-admission'); admitted.delete(options);
  const build = readBuild(options.build, options.buildSha256, 'wow-ordinary-send');
  need(JSON.stringify(build) === JSON.stringify(options.artifact), 'build-differs');
  let owner, caught = false, primary, observed, terminal, entryFailure = null, diagnostic = null, browserDiagnostic = null; const cleanup = [], secretBytes = randomBytes(32);
  let password = secretBytes.toString('hex'); secretBytes.fill(0);
  const recheck = async () => {
    need(JSON.stringify(readBuild(options.build, options.buildSha256, 'wow-ordinary-send')) === JSON.stringify(build), 'build-differs');
    await checkBuild(build);
  };
  try {
    await recheck();
    owner = await createNativeSettlementRecoverySupervisor({ caseDirectory: options.caseDirectory, extensionDirectory: build.extensionDirectory, artifactDigest32: build.artifactDigest32 });
    await owner.runPhase('import', async ({ page }) => {
      let step = 'frame';
      try {
      const frame = page.mainFrame(), url = page.url();
      need(frame === page.mainFrame() && /^chrome-extension:\/\/[a-p]{32}\/recovery\.html\?phase=import$/.test(url), 'owned-frame');
      step = 'start';
      await page.evaluate(async secret => {
        let substep = 'load-entry';
        try { const entry = await import(chrome.runtime.getURL('recovery.js')); substep = 'start-entry'; entry.startSyntheticWowSend(secret); }
        catch (error) {
          const errorClass = error instanceof ReferenceError ? 'ReferenceError' : error instanceof TypeError ? 'TypeError'
            : error instanceof SyntaxError ? 'SyntaxError' : error instanceof Error ? 'Error' : 'unknown';
          globalThis.__syntheticWowDiagnostic = { substep, errorClass }; throw error;
        }
      }, password);
      const completion = page.evaluate(async () => { const entry = await import(chrome.runtime.getURL('recovery.js')); return entry.syntheticWowSendResult(); });
      const waitGesture = async operation => {
        const outcome = await Promise.race([operation.then(() => null), completion.then(value => ({ value }))]);
        if (outcome) { entryFailure = wowOrdinarySendEntryFailure(outcome.value); throw new QualificationRefusal('entry-refused'); }
      };
      const address = page.locator('[data-testid="send-address-input"]');
      step = 'address-ready'; await waitGesture(address.waitFor({ state: 'visible', timeout: 90000 }));
      step = 'destination'; const destination = await page.evaluate(async () => { const entry = await import(chrome.runtime.getURL('recovery.js')); return entry.syntheticWowSendDestination(); });
      need(typeof destination === 'string' && destination.length > 0 && destination.length <= 256, 'fixture-destination');
      step = 'address-entry'; await waitGesture(address.fill(destination)); await waitGesture(page.locator('[data-testid="send-address-continue"]').click());
      step = 'max'; await waitGesture(page.locator('[data-testid="send-max-button"]').click()); await waitGesture(page.locator('[data-testid="send-compose-continue"]').click());
      step = 'review-submit'; await waitGesture(page.locator('[data-testid="send-review-submit"]').click());
      step = 'password'; const passwordInput = page.locator('[data-testid="operation-password"]');
      await waitGesture(passwordInput.waitFor({ state: 'visible', timeout: 90000 }));
      await waitGesture(passwordInput.fill(password)); await waitGesture(page.locator('[data-testid="operation-password-confirm"]').click());
      step = 'send-completion'; await waitGesture(page.locator('[data-testid="send-done-txid"]').waitFor({ state: 'visible', timeout: 90000 }));
      step = 'readback'; await page.evaluate(async () => { const entry = await import(chrome.runtime.getURL('recovery.js')); entry.completeSyntheticWowSend(); });
      observed = assertWowOrdinarySendResult(await completion);
      need(frame === page.mainFrame() && page.url() === url, 'owned-frame');
      } catch (error) {
        diagnostic = Object.freeze({ step, errorClass: wowOrdinarySendErrorClass(error) });
        if (step === 'start') try {
          const raw = await page.evaluate(() => globalThis.__syntheticWowDiagnostic ?? null);
          const value = closed(raw, ['substep','errorClass']);
          if (['load-entry','start-entry'].includes(value.substep) && SEND_ERROR_NAMES.has(value.errorClass)) browserDiagnostic = Object.freeze(value);
        } catch { /* Unavailable browser diagnostics remain withheld. */ }
        throw error;
      }
    }, receipt => { terminal = receipt; });
    need(observed && terminal?.ok === true && terminal.pendingTasks === 0 && terminal.profile?.retained === true
      && terminal.profileDeleted === false && terminal.deniedApplicationRequests === 0, 'phase-terminal');
    await recheck();
  } catch (error) { caught = true; primary = error; }
  try { await owner?.close(); } catch (error) { cleanup.push(error); }
  password = '';
  const report = Object.freeze({ schema: 1, kind: 'wow-ordinary-send-qualification-run', status: caught || cleanup.length ? 'failed' : 'passed',
    observation: observed ?? null, terminal: terminal ?? null, cause: caught ? wowOrdinaryLedgerFailure(primary) : null, entryFailure, diagnostic, browserDiagnostic,
    retirementFailures: cleanup.map(wowOrdinaryLedgerFailure), financialActivation: false,
    scope: 'Fictional nonchain wallet, local response and submission only; no live chain or release activation.' });
  try { writeFileSync(options.out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) { throw new QualificationRefusal('result-write', [error]); }
  if (caught || cleanup.length) throw new QualificationRefusal(caught ? wowOrdinaryLedgerFailure(primary).cause : 'retirement', [primary, ...cleanup], report);
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === '--synthetic-send') await runWowOrdinarySend(admitWowOrdinarySend(args.slice(1)));
    else await runWowOrdinaryLedger(admitWowOrdinaryLedger(args));
  }
  catch (error) { process.stderr.write('WOW ledger qualification refused: ' + JSON.stringify(wowOrdinaryLedgerFailure(error)) + '.\n'); process.exitCode = 1; }
}
