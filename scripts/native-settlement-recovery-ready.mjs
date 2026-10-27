/** Fixed synthetic Ready export to two-process privileged recovery. Private RAM only. */
import { readRecoveryNativeProduct } from './lib/native-recovery-product.mjs';
import { createHash } from 'node:crypto';
import { constants as osConstants, homedir } from 'node:os';
import { lstat, realpath, readFile, open, mkdir, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { withReadyBackupRecovery, admitReadyBackup, readyBackupFailureDiagnostic } from '../packages/e2e/scripts/basicswap-native-ready-backup.mjs';
import { createRequire } from 'node:module';
import { createNativeSettlementRecoverySupervisor, nativeSettlementRecoveryBrowserRefusal } from './lib/native-settlement-recovery-browser.mjs';
const SOURCE_ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const coreRuntimeUrl = new URL('../packages/core/dist/swaps/basicswap/settlement-runtime.js', import.meta.url).href;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const admissions = new WeakSet(), failures = new WeakMap(), errno = new Set(Object.keys(osConstants.errno));
class RecoveryRefusal extends Error { constructor(cause, errors = [], diagnostic) { super('Ready archive recovery refused.'); failures.set(this, { cause, errors, diagnostic }); } }
const need = (value, cause) => { if (!value) throw new RecoveryRefusal(cause); };
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const absolute = value => typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && isAbsolute(value) && resolve(value) === value && dirname(value) !== value;
function closed(value, keys) {
  need(value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)), 'closed-object');
  const fields = Object.getOwnPropertyDescriptors(value);
  need(Reflect.ownKeys(fields).length === keys.length && keys.every(key => fields[key] && 'value' in fields[key]), 'closed-fields');
  return Object.fromEntries(keys.map(key => [key, fields[key].value]));
}
async function readPinnedBytes(path, digest, maximum, aggregate) {
  need(absolute(path) && await realpath(path) === path, 'metadata-file');
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  let caught = false, primary, bytes; const cleanup = [];
  try {
    const before = await handle.stat();
    need(before.isFile() && before.nlink === 1 && before.size > 0 && before.size <= maximum, 'metadata-file');
    if (aggregate) { aggregate.bytes += before.size; need(aggregate.bytes <= 512 * 1024 * 1024, 'metadata-file'); }
    bytes = await handle.readFile(); const after = await handle.stat(), current = await lstat(path);
    need(bytes.length === before.size && ['dev','ino','size','mtimeMs','ctimeMs'].every(key => before[key] === after[key] && before[key] === current[key])
      && hash(bytes) === digest, 'metadata-changed');
  } catch (error) { caught = true; primary = error; }
  try { await handle.close(); } catch (error) { cleanup.push(error); }
  if (caught || cleanup.length) throw new RecoveryRefusal('metadata-read', [...(caught ? [primary] : []), ...cleanup]);
  return bytes;
}
async function readMetadata(path, digest, maximum = 2 * 1024 * 1024) {
  const bytes = await readPinnedBytes(path, digest, maximum);
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new RecoveryRefusal('metadata-json'); }
}
async function recoveryToolPaths() {
  const require = createRequire(import.meta.url);
  return [await realpath(process.execPath), await realpath(require.resolve('vite')),
    await realpath(require.resolve('vite/package.json')), await realpath(require.resolve('tsx/esm/api'))];
}
/** Only the fixed reviewed build manifest may name current source/tool bytes. */
async function checkRecoveryBuildInputs(value) {
  try {
    need(Array.isArray(value.inputs) && value.inputs.length > 0 && value.inputs.length <= 1024
      && Reflect.ownKeys(value.inputs).length === value.inputs.length + 1
      && Array.isArray(value.tools) && value.tools.length > 0 && value.tools.length <= 16
      && Reflect.ownKeys(value.tools).length === value.tools.length + 1, 'recovery-input-differs');
    const seen = new Set(), inputs = [], tools = [];
    for (const raw of value.inputs) {
      const row = closed(raw, ['path','sha256']);
      const relative = typeof row.path === 'string' && row.path.startsWith(SOURCE_ROOT + '/') ? row.path.slice(SOURCE_ROOT.length + 1) : '';
      need(absolute(row.path) && hex(row.sha256) && !seen.has(row.path)
        && !relative.split('/').some(part => !part || part.startsWith('.'))
        && (['Cargo.toml','Cargo.lock'].includes(relative) || relative.startsWith('crates/') || relative.startsWith('packages/')
          || relative === 'scripts/lib/native-settlement-recovery-browser.mjs'), 'recovery-input-differs');
      seen.add(row.path); inputs.push(row);
    }
    const allowedTools = new Set(await recoveryToolPaths());
    for (const raw of value.tools) {
      const row = closed(raw, ['path','bytes','sha256']);
      need(absolute(row.path) && hex(row.sha256) && Number.isSafeInteger(row.bytes) && row.bytes > 0 && row.bytes <= 256 * 1024 * 1024
        && allowedTools.delete(row.path), 'recovery-input-differs'); tools.push(row);
    }
    need(allowedTools.size === 0, 'recovery-input-differs'); const aggregate = { bytes: 0 };
    for (const row of inputs) await readPinnedBytes(row.path, row.sha256, 16 * 1024 * 1024, aggregate);
    for (const row of tools) need((await readPinnedBytes(row.path, row.sha256, 256 * 1024 * 1024, aggregate)).length === row.bytes, 'recovery-input-differs');
  } catch (error) { throw new RecoveryRefusal('recovery-input-differs', [error], Object.freeze({ kind: 'source-guard', cause: 'recovery-input-differs' })); }
}

async function readRecoveryBuild(options) {
  const value = closed(await readMetadata(options.recoveryBuild, options.recoveryBuildSha), ['schema','kind','purpose','sourceCommit','extensionDirectory',
    'artifactDigest32','files','nativeAdmission','product','wallet','tools','inputs','scope']);
  need(value.schema === 1 && value.kind === 'native-settlement-ready-archive-build' && value.purpose === 'ready-archive'
    && /^[0-9a-f]{40}$/.test(value.sourceCommit) && value.extensionDirectory === join(dirname(options.recoveryBuild), 'extension') && hex(value.artifactDigest32), 'ready-build-only');
  await checkRecoveryBuildInputs(value);
  const native = closed(value.nativeAdmission, ['path','sha256']);
  need(native.path === options.admission && native.sha256 === options.admissionSha, 'same-native-admission');
  const wallet = closed(value.wallet, ['javascriptDigest32','wasmDigest32']);
  need(hex(wallet.javascriptDigest32) && hex(wallet.wasmDigest32), 'wallet-artifact-digests');
  const product = closed(value.product, ['schema','selector','bindingsVersion','buildSourceCommit','admissionSha256','sourceManifestSha256','qualificationSha256','moduleSha256','wasmSha256','wasmBytes']);
  const admitted = await readRecoveryNativeProduct(options.admission, options.admissionSha);
  need(Object.keys(admitted.metadata).every(key => admitted.metadata[key] === product[key]), 'same-product-artifact');
  need(product.schema === 1 && product.bindingsVersion === '0.2.121'
    && product.admissionSha256 === options.admissionSha && /^[0-9a-f]{40}$/.test(product.buildSourceCommit)
    && ['sourceManifestSha256','qualificationSha256','moduleSha256','wasmSha256'].every(key => hex(product[key]))
    && Number.isSafeInteger(product.wasmBytes) && product.wasmBytes > 0 && product.wasmBytes <= 16 * 1024 * 1024, 'same-product-artifact');
  return Object.freeze({ sourceCommit: value.sourceCommit, extensionDirectory: value.extensionDirectory,
    artifactDigest32: value.artifactDigest32, product: Object.freeze(product), wallet: Object.freeze(wallet),
    productWasmDigest32: product.wasmSha256, walletWasmDigest32: wallet.wasmDigest32 });
}
export function admitNativeReadyRecovery(args, env = process.env) {
  const flags = ['--admission','--admission-sha','--peer-pkg','--wallet-pkg','--recovery-build','--recovery-build-sha','--case-directory'];
  need(Array.isArray(args) && args.length === flags.length * 2 && flags.every((flag, i) => args[i * 2] === flag), 'fixed-artifact-options');
  const value = { admission: args[1], admissionSha: args[3], peerPkg: args[5], walletPkg: args[7], recoveryBuild: args[9], recoveryBuildSha: args[11], caseDirectory: args[13] };
  need(hex(value.admissionSha) && hex(value.recoveryBuildSha)
    && [value.admission,value.peerPkg,value.walletPkg,value.recoveryBuild,value.caseDirectory].every(absolute), 'fixed-artifact-paths');
  need(value.caseDirectory.startsWith(join(homedir(), 'Build') + '/'), 'private-build-case');
  const artifacts = [value.admission,value.peerPkg,value.walletPkg,value.recoveryBuild];
  need(artifacts.every(path => path !== value.caseDirectory && !path.startsWith(value.caseDirectory + '/') && !value.caseDirectory.startsWith(path + '/')), 'case-artifact-overlap');
  admitReadyBackup(producerArguments(value), env); // Existing fixed environment and artifact-role refusal.
  const result = Object.freeze(value); admissions.add(result); return result;
}
function producerArguments(value) { return ['--admission',value.admission,'--admission-sha',value.admissionSha,'--peer-pkg',value.peerPkg,'--wallet-pkg',value.walletPkg,'--out',join(value.caseDirectory,'producer'),'--browser','chromium']; }
export function nativeReadyRecoveryFailure(error) {
  try {
    const own = failures.get(error);
    if (own) {
      if (own.diagnostic) return own.diagnostic;
      const first = own.errors.length ? nativeReadyRecoveryFailure(own.errors[0]) : undefined;
      return Object.freeze({ kind: first?.kind ?? 'source-guard', cause: first?.cause ?? own.cause, wrapperCause: own.cause });
    }
    const supervisor = nativeSettlementRecoveryBrowserRefusal(error); if (supervisor) return Object.freeze({ kind: 'browser-supervisor', cause: supervisor.stage });
    const code = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code') : undefined;
    if (code && 'value' in code && errno.has(code.value)) return Object.freeze({ kind: 'input', cause: code.value });
    const producer = readyBackupFailureDiagnostic(error)[0];
    if (producer && producer.kind === 'source-guard') return Object.freeze({ kind: 'producer', cause: producer.cause });
    return Object.freeze({ kind: 'unknown', cause: 'diagnostic-payload-withheld' });
  } catch { return Object.freeze({ kind: 'unknown', cause: 'diagnostic-payload-withheld' }); }
}
// Validate the fixed diagnostic transport independently of page-provided object identity.
const entryStages = new Set(['input', 'environment', 'platform', 'target-inventory', 'wallet-initialize', 'product-initialize', 'artifact-association', 'backend-context', 'saved-backend', 'header-stage', 'unlock-admission', 'unlock', 'prepare-restore', 'import', 'import-result', 'import-backend', 'capture-restart', 'verify', 'verify-result', 'cleanup-abort', 'cleanup-restart', 'cleanup-target', 'cleanup-wallet', 'cleanup-pending', 'cleanup-bytes', 'cleanup-observers', 'final-exposure', 'result', 'entry-evaluation']);
const entryGuardCauses = new Set(['schema', 'expected', 'expected-source', 'expected-backend', 'one-attempt', 'input', 'revoked', 'origin', 'platform', 'archive-digest', 'locks-occupied', 'session-occupied', 'target-occupied', 'target-not-cold', 'wallet-artifact', 'artifact', 'artifact-association', 'route-changed', 'artifact-changed', 'saved-backend', 'import-result', 'import-backend', 'verify-result', 'result-missing']);
const entryCoreCauses = new Set(['address_book', 'association', 'authentication', 'bounds', 'capacity', 'capture', 'catalog_association', 'catalog_index', 'changed_between_passes', 'ciphertext', 'digest', 'effects', 'encoding', 'encrypted_keystore', 'envelope', 'header', 'integer', 'key_order', 'keystore_missing', 'keystore_presence', 'keystore_undefined', 'latch', 'ledger', 'metadata', 'released_child', 'restart_admission', 'restart_archive_digest', 'restart_authentication_unknown', 'restart_backend', 'restart_backend_changed', 'restart_backend_missing', 'restart_capture_identity', 'restart_catalog_identity', 'restart_child_identity', 'restart_closed', 'restart_completion', 'restart_database_inventory', 'restart_expected_case', 'restart_header', 'restart_inventory_unsupported', 'restart_lease_identity', 'restart_local_schema', 'restart_locks', 'restart_marker', 'restart_marker_missing', 'restart_not_completed', 'restart_observer', 'restart_presence', 'restart_profile_busy', 'restart_reference', 'restart_revoked', 'restart_settlement_identity', 'restart_storage_identity', 'restart_verification_repeated', 'restart_wallet_identity', 'restore_archive_digest', 'restore_backend_occupied', 'restore_backend_readback', 'restore_capture_identity', 'restore_catalog_identity', 'restore_child_identity', 'restore_component_not_written', 'restore_database_unknown_or_occupied', 'restore_expected_case', 'restore_expected_digest', 'restore_expected_schema', 'restore_exposure_revoked', 'restore_header_readback', 'restore_imported_reference', 'restore_incomplete', 'restore_inventory_unsupported', 'restore_keystore_occupied', 'restore_marker_readback', 'restore_observer', 'restore_origin_storage_unknown_or_occupied', 'restore_preparation_unknown', 'restore_prepare_repeated', 'restore_profile_busy', 'restore_reference', 'restore_registration_refused', 'restore_repeated_component', 'restore_result_unknown', 'restore_settlement_identity', 'restore_stage_admission', 'restore_storage_identity', 'restore_target_cold', 'restore_target_identity', 'restore_target_revoked', 'restore_target_wallet', 'restore_unlock_admission', 'restore_unlock_transition', 'restore_wallet_changed', 'restore_wallet_identity', 'retirement', 'schema', 'settlement_association', 'settlement_index', 'source', 'u64', 'wallet_changed', 'wallet_identity']);
function recoveryEntryDiagnostic(input) {
  const value = closed(input, ['schema','kind','phase','stage','causeKind','cause']);
  need(value.schema === 1 && value.kind === 'native-settlement-recovery-entry-refusal'
    && ['import','verify','unavailable'].includes(value.phase) && entryStages.has(value.stage)
    && (value.phase === 'unavailable' ? ['input','environment','entry-evaluation'].includes(value.stage)
      : !['input','entry-evaluation'].includes(value.stage)
        && (value.phase === 'import' ? !['saved-backend','capture-restart','verify','verify-result'].includes(value.stage)
          : !['header-stage','prepare-restore','import','import-result','import-backend'].includes(value.stage)))
    && (value.causeKind === 'unknown' && value.cause === 'diagnostic-payload-withheld'
      || value.causeKind === 'entry-guard' && entryGuardCauses.has(value.cause)
      || value.causeKind === 'core-backup' && entryCoreCauses.has(value.cause)), 'entry-diagnostic');
  return Object.freeze(value);
}
function recoveryEntryResult(input) {
  const fields = input && typeof input === 'object' ? Object.getOwnPropertyDescriptors(input) : {};
  if (!fields.kind || !('value' in fields.kind) || fields.kind.value !== 'native-settlement-recovery-entry-refused') return input;
  const value = closed(input, ['schema','kind','diagnostic']);
  need(value.schema === 1, 'entry-diagnostic');
  throw new RecoveryRefusal('entry-refused', [], recoveryEntryDiagnostic(value.diagnostic));
}
async function validateRecoveryResult(input, phase, payload) {
  const base = ['schema','kind','phase','state','caseId','archiveDigest32','metadataDigest32','resourcesRetired'];
  const extra = phase === 'import' ? ['backendIdentity32'] : ['initialFundingBindingRefused','fundingWindowRefused'];
  const value = closed(input, [...base,...extra]);
  need(value.schema === 1 && value.kind === 'native-settlement-ready-archive-recovery' && value.phase === phase
    && value.state === (phase === 'import' ? 'imported-awaiting-historical-verification' : 'historical-readonly-verified')
    && value.caseId === payload.expected.caseId && value.archiveDigest32 === payload.archiveDigest32
    && value.metadataDigest32 === payload.expected.metadataDigest32 && value.resourcesRetired === true, 'recovery-observation');
  if (phase === 'import') {
    const { tsImport } = createRequire(import.meta.url)('tsx/esm/api');
    const { settlementBackendIdentity } = await tsImport(coreRuntimeUrl, import.meta.url);
    need(value.backendIdentity32 === settlementBackendIdentity(payload.expected.backendUrl, payload.expected.apiStyle), 'recovery-backend');
  }
  else need(value.initialFundingBindingRefused === true && value.fundingWindowRefused === true, 'specific-funding-refusals');
  return Object.freeze(value);
}
async function runRecoveryPhases(owner, payload, artifact, results, terminals, observeFailure) {
  for (const phase of ['import','verify']) {
    let observed;
    const terminal = await owner.runPhase(phase, async ({ page }) => {
      const serialized = Array.from(payload.archive); let password = payload.passwordBytes.toString('hex');
      const input = { archive: serialized, archiveDigest32: payload.archiveDigest32, expected: payload.expected, password };
      try {
        try {
          observed = await validateRecoveryResult(recoveryEntryResult(await page.evaluate(async input => {
            const archive = Uint8Array.from(input.archive); let entry;
            try {
              entry = await import(chrome.runtime.getURL('recovery.js'));
              return await entry.runNativeSettlementRecovery({ archive, archiveDigest32: input.archiveDigest32, expected: input.expected, password: input.password });
            } catch (error) {
              const diagnostic = (typeof entry?.nativeSettlementRecoveryFailure === 'function' ? entry.nativeSettlementRecoveryFailure(error) : undefined) ?? Object.freeze({schema:1,
                kind:'native-settlement-recovery-entry-refusal',phase:'unavailable',stage:'entry-evaluation',causeKind:'unknown',cause:'diagnostic-payload-withheld'});
              return {schema:1,kind:'native-settlement-recovery-entry-refused',diagnostic};
            } finally { archive.fill(0); input.archive.fill(0); input.password = ''; }
          }, input)), phase, payload);
        } finally { serialized.fill(0); input.password = ''; password = ''; }
      } catch (error) { observeFailure?.(error); throw error; }
    }, receipt => { terminals.push(receipt); });
    need(terminal?.ok === true && terminal.workCompleted === true && terminal.retirementUnknown === false && terminal.pendingTasks === 0
      && terminal.profile?.retained === true && terminal.ownedPageTerminal === true && terminal.process?.directChildTerminal === true
      && terminal.process.groupAbsent === true && terminal.process.cdpDisconnected === true && terminal.artifactDigest32 === artifact.artifactDigest32, 'actual-phase-terminal');
    need(observed, 'recovery-result-missing'); results.push(observed);
  }
}
function assertProducerArtifactJoin(payload, artifact) {
  need(payload.producerArtifacts && Object.keys(artifact.product).every(key => payload.producerArtifacts.product[key] === artifact.product[key])
    && payload.producerArtifacts.wallet.javascriptDigest32 === artifact.wallet.javascriptDigest32
    && payload.producerArtifacts.wallet.wasmDigest32 === artifact.wallet.wasmDigest32
    && payload.expected.source.productWasmDigest32 === artifact.productWasmDigest32
    && payload.expected.source.walletWasmDigest32 === artifact.walletWasmDigest32, 'producer-recovery-artifact');
}
/** Retain only the first already-safe consumer diagnostic, never its private payload. */
function observeReadyRecoveryConsumer(work) {
  let caught = false, diagnostic;
  const capture = error => { if (!caught) { caught = true; diagnostic = nativeReadyRecoveryFailure(error); } };
  return Object.freeze({
    capture,
    async run(payload) {
      try { await work(payload); }
      catch (error) { capture(error); throw error; }
    },
    failure() { return diagnostic; },
  });
}
async function withRecoveryOwner(state, work) {
  let caught = false, primary; const cleanup = [];
  try { await work(); } catch (error) { caught = true; primary = error; }
  try { await state.owner?.close(); } catch (error) { cleanup.push(error); }
  if (caught || cleanup.length) throw new RecoveryRefusal('target-recovery-failed', [...(caught ? [primary] : []), ...cleanup]);
}
export async function runNativeReadyRecovery(options) {
  need(admissions.has(options), 'original-admission'); admissions.delete(options);
  const parent = await lstat(dirname(options.caseDirectory));
  need(parent.isDirectory() && !parent.isSymbolicLink() && await realpath(dirname(options.caseDirectory)) === dirname(options.caseDirectory)
    && parent.uid === process.getuid?.() && (parent.mode & 0o7777) === 0o700, 'private-case-parent');
  try { await lstat(options.caseDirectory); throw new RecoveryRefusal('case-already-exists'); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  const artifact = await readRecoveryBuild(options);
  need(!artifact.extensionDirectory.startsWith(options.caseDirectory + '/') && !options.caseDirectory.startsWith(artifact.extensionDirectory + '/'), 'case-artifact-overlap');
  await mkdir(options.caseDirectory, { mode: 0o700 });
  const state = { owner: undefined }; let producer, primaryCaught = false, primary; const results = [], terminals = [], retirement = [];
  const consumer = observeReadyRecoveryConsumer(async payload => {
      assertProducerArtifactJoin(payload, artifact);
      await withRecoveryOwner(state, async () => {
        const target = join(options.caseDirectory, 'target'); await mkdir(target, { mode: 0o700 });
        state.owner = await createNativeSettlementRecoverySupervisor({ caseDirectory: target, extensionDirectory: artifact.extensionDirectory, artifactDigest32: artifact.artifactDigest32 });
        await runRecoveryPhases(state.owner, payload, artifact, results, terminals, consumer.capture);
        need(JSON.stringify(await readRecoveryBuild(options)) === JSON.stringify(artifact), 'build-changed-after-recovery');
      });
  });
  try { producer = await withReadyBackupRecovery(producerArguments(options), consumer.run);
  } catch (error) { primaryCaught = true; primary = error; }
  finally { try { await state.owner?.close(); } catch (error) { retirement.push(error); } }
  const report = { schema: 1, kind: 'synthetic-ready-archive-privileged-recovery', status: primaryCaught || retirement.length ? 'failed' : 'passed',
    producer: producer ?? null, results, terminals, artifactDigest32: artifact.artifactDigest32, recoveryBuildSha256: options.recoveryBuildSha,
    primaryCaught, primary: primaryCaught ? consumer.failure() ?? nativeReadyRecoveryFailure(primary) : null, retirement: retirement.map(nativeReadyRecoveryFailure),
    scope: 'Synthetic RAM transfer and privileged cold recovery only. No original-host completion/funding capability, mainnet, released wallet or financial activation.' };
  let writeCaught = false, writeFailure;
  try { await writeFile(join(options.caseDirectory,'result.json'), JSON.stringify(report,null,2)+'\n', {flag:'wx',mode:0o600}); }
  catch (error) { writeCaught = true; writeFailure = error; }
  if (primaryCaught || retirement.length || writeCaught) throw new RecoveryRefusal('pipeline-failed', [...(primaryCaught ? [primary] : []),...retirement,...(writeCaught ? [writeFailure] : [])], primaryCaught ? consumer.failure() : undefined);
  return Object.freeze({ status: 'passed', artifactDigest32: artifact.artifactDigest32, caseId: results[1].caseId, archiveDigest32: results[1].archiveDigest32,
    initialFundingBindingRefused: true, fundingWindowRefused: true, resourcesRetired: true });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await runNativeReadyRecovery(admitNativeReadyRecovery(process.argv.slice(2))); }
  catch (error) { process.stderr.write('Ready archive recovery refused: '+JSON.stringify(nativeReadyRecoveryFailure(error))+'.\n'); if (!process.exitCode) process.exitCode=1; }
}
