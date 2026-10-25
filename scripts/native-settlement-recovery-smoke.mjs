/** Two-process storage smoke only. No archive, password, wallet or settlement commands. */
import { createHash } from 'node:crypto';
import { constants as osConstants } from 'node:os';
import { lstatSync, realpathSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createNativeSettlementRecoverySupervisor, nativeSettlementRecoveryBrowserRefusal } from './lib/native-settlement-recovery-browser.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const admitted = new WeakSet(), guardCauses = new WeakMap();
const ERRNOS = new Set(Object.keys(osConstants.errno));
class SmokeRefusal extends Error {
  constructor(cause, details) { super('Recovery storage smoke refused: ' + cause + '.'); this.name = 'SmokeRefusal'; guardCauses.set(this, Object.freeze({ cause, ...(details ? { details } : {}) })); }
}
const need = (value, cause) => { if (!value) throw new SmokeRefusal(cause); };
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
function closed(value, names, cause) {
  need(value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)), cause);
  const fields = Object.getOwnPropertyDescriptors(value);
  need(Reflect.ownKeys(value).length === names.length && names.every(key => fields[key] && 'value' in fields[key]), cause);
  return Object.fromEntries(names.map(key => [key, fields[key].value]));
}
function path(value) { return typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && isAbsolute(value) && resolve(value) === value && dirname(value) !== value; }
function exists(value) { try { lstatSync(value); return true; } catch (error) { if (error?.code === 'ENOENT') return false; throw error; } }
function privateDirectory(value) {
  const info = lstatSync(value);
  need(info.isDirectory() && !info.isSymbolicLink() && realpathSync(value) === value
    && info.uid === process.getuid?.() && (info.mode & 0o7777) === 0o700, 'private canonical directory required');
}
function readBuild(file, digest) {
  const before = lstatSync(file);
  need(realpathSync(file) === file && before.isFile() && !before.isSymbolicLink() && before.nlink === 1
    && before.size > 0 && before.size <= 2 * 1024 * 1024, 'bounded build metadata required');
  const bytes = readFileSync(file), after = lstatSync(file);
  need(bytes.length === before.size && before.dev === after.dev && before.ino === after.ino
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs && hash(bytes) === digest, 'build metadata changed');
  let data; try { data = JSON.parse(bytes.toString('utf8')); } catch { throw new SmokeRefusal('build metadata JSON invalid'); }
  const value = closed(data, ['schema', 'kind', 'sourceCommit', 'extensionDirectory', 'artifactDigest32', 'files',
    'nativeAdmission', 'product', 'wallet', 'tools', 'inputs', 'scope'], 'build metadata fields differ');
  need(value.schema === 1 && value.kind === 'native-settlement-recovery-smoke-build'
    && typeof value.sourceCommit === 'string' && /^[0-9a-f]{40}$/.test(value.sourceCommit)
    && value.extensionDirectory === join(dirname(file), 'extension') && hex(value.artifactDigest32), 'build identity differs');
  const wallet = closed(value.wallet, ['javascriptDigest32', 'wasmDigest32'], 'wallet artifact fields differ');
  need(hex(wallet.javascriptDigest32) && hex(wallet.wasmDigest32) && hex(value.product?.wasmSha256), 'artifact digests unavailable');
  return Object.freeze({ sourceCommit: value.sourceCommit, extensionDirectory: value.extensionDirectory,
    artifactDigest32: value.artifactDigest32, productWasmDigest32: value.product.wasmSha256, walletWasmDigest32: wallet.wasmDigest32 });
}
export function admitNativeRecoverySmoke(args, env = process.env) {
  const flags = ['--build', '--build-sha256', '--case-directory', '--out'];
  need(Array.isArray(args) && args.length === 8 && flags.every((flag, i) => args[i * 2] === flag), 'exact four smoke options required');
  const value = { build: args[1], buildSha256: args[3], caseDirectory: args[5], out: args[7] };
  need(hex(value.buildSha256) && [value.build, value.caseDirectory, value.out].every(path), 'canonical build, digest and paths required');
  need(!Object.entries(env).some(([name, value]) => value && (name.startsWith('VITE_')
    || ['NODE_OPTIONS', 'DEBUG', 'PWDEBUG', 'PLAYWRIGHT_BROWSERS_PATH', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH', 'CHROME_PATH', 'CHROMIUM_PATH'].includes(name))), 'execution override present');
  need(!exists(value.out), 'output already exists'); privateDirectory(value.caseDirectory);
  need(dirname(value.out) === value.caseDirectory && readdirSync(value.caseDirectory).length === 0, 'new empty case directory required');
  const build = readBuild(value.build, value.buildSha256);
  need(value.caseDirectory !== build.extensionDirectory && !value.caseDirectory.startsWith(build.extensionDirectory + '/')
    && !build.extensionDirectory.startsWith(value.caseDirectory + '/'), 'case and artifacts overlap');
  const result = Object.freeze({ ...value, artifact: build }); admitted.add(result); return result;
}
export function assertNativeRecoverySmokeResult(input, phase, expected) {
  need(['import', 'verify'].includes(phase), 'unknown phase');
  const checks = phase === 'import'
    ? ['initialApplicationStorageEmpty', 'localRoundTrip', 'sessionRoundTrip', 'idbTerminalRoundTrip', 'webLockExclusion']
    : ['localCanaryPersisted', 'idbCanaryPersisted', 'sessionAreaEmpty', 'webLockAvailable'];
  const value = closed(input, ['schema', 'kind', 'phase', 'state', 'extensionIdDigest32', 'productWasmDigest32', 'walletWasmDigest32', ...checks], 'smoke result fields differ');
  need(value.schema === 1 && value.kind === 'native-settlement-recovery-storage-smoke' && value.phase === phase && value.state === 'complete'
    && checks.every(key => value[key] === true), 'smoke observation missing');
  for (const key of ['extensionIdDigest32', 'productWasmDigest32', 'walletWasmDigest32'])
    need(hex(expected?.[key]) && hex(value[key]) && value[key] === expected[key], 'smoke artifact or origin differs');
  return Object.freeze(value);
}
export function nativeRecoverySmokeFailure(error) {
  try {
    const own = guardCauses.get(error); if (own) return Object.freeze({ kind: 'source-guard', cause: own.cause, ...(own.details ? { details: own.details } : {}) });
    const supervisor = nativeSettlementRecoveryBrowserRefusal(error);
    if (supervisor) return Object.freeze({ kind: 'browser-supervisor', cause: supervisor.stage });
    const field = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code') : undefined;
    const code = field && 'value' in field ? field.value : undefined;
    return Object.freeze({ kind: 'unknown', cause: typeof code === 'string' && ERRNOS.has(code) ? code : 'diagnostic payload withheld' });
  } catch { return Object.freeze({ kind: 'unknown', cause: 'diagnostic payload withheld' }); }
}
/** A missing receipt never replaces the already observed primary or cleanup causes. */
function finishNativeRecoverySmokeReport(out, report, primary, retirementFailures) {
  let reportWriteFailure;
  try { writeFileSync(out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) { reportWriteFailure = nativeRecoverySmokeFailure(error); }
  if (primary || retirementFailures.length || reportWriteFailure) {
    const first = primary ? nativeRecoverySmokeFailure(primary) : null;
    const details = Object.freeze({ primary: first, retirementFailures: Object.freeze([...retirementFailures]),
      reportWriteFailure: reportWriteFailure ?? null });
    throw new SmokeRefusal(first ? first.cause : retirementFailures.length ? 'browser retirement failed' : 'report write failed', details);
  }
}
export async function runNativeRecoverySmoke(options) {
  need(admitted.has(options), 'original smoke admission required'); admitted.delete(options);
  need(!exists(options.out), 'output already exists'); privateDirectory(options.caseDirectory);
  const before = readBuild(options.build, options.buildSha256);
  need(JSON.stringify(before) === JSON.stringify(options.artifact), 'build identity changed');
  let owner, primary; const results = [], terminals = [], retirementFailures = [];
  // The supervisor owns SIGINT/SIGTERM through actual browser retirement.
  try {
    owner = await createNativeSettlementRecoverySupervisor({ caseDirectory: options.caseDirectory,
      extensionDirectory: before.extensionDirectory, artifactDigest32: before.artifactDigest32 });
    for (const phase of ['import', 'verify']) {
      let observed;
      const terminal = await owner.runPhase(phase, async ({ page }) => {
        observed = await page.evaluate(async () => {
          const fixed = await import(chrome.runtime.getURL('recovery.js'));
          return fixed.runNativeSettlementRecoverySmoke();
        });
      }, receipt => { terminals.push(receipt); });
      need(typeof terminal.extensionId === 'string' && /^[a-p]{32}$/.test(terminal.extensionId), 'observed extension identity missing');
      results.push(assertNativeRecoverySmokeResult(observed, phase, { productWasmDigest32: before.productWasmDigest32,
        walletWasmDigest32: before.walletWasmDigest32, extensionIdDigest32: hash(terminal.extensionId) }));
    }
    need(JSON.stringify(readBuild(options.build, options.buildSha256)) === JSON.stringify(before), 'build metadata changed after phases');
  } catch (error) { primary = error; }
  finally {
    try { await owner?.close(); } catch (error) { retirementFailures.push(nativeRecoverySmokeFailure(error)); }
  }
  const report = { schema: 1, kind: 'native-settlement-recovery-storage-smoke-run', status: primary || retirementFailures.length ? 'failed' : 'passed',
    buildSha256: options.buildSha256, sourceCommit: before.sourceCommit, artifactDigest32: before.artifactDigest32,
    results, terminals, cause: primary ? nativeRecoverySmokeFailure(primary) : null, retirementFailures,
    scope: 'Privileged extension storage and process restart only; no archive, wallet or funded settlement.' };
  finishNativeRecoverySmokeReport(options.out, report, primary, retirementFailures);
  return Object.freeze({ status: 'passed', phases: results.map(row => row.phase), artifactDigest32: before.artifactDigest32 });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await runNativeRecoverySmoke(admitNativeRecoverySmoke(process.argv.slice(2))); }
  catch (error) { const cause = nativeRecoverySmokeFailure(error); process.stderr.write('Recovery storage smoke refused: ' + JSON.stringify(cause) + '.\n'); if (!process.exitCode) process.exitCode = 1; }
}
