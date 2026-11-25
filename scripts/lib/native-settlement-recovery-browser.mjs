/** Internal recovery-operator lifecycle only. No archive, wallet or financial authority. */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, readdir, readFile, realpath, mkdir, open } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve, join, isAbsolute, dirname, sep } from 'node:path';
import { createRequire } from 'node:module';
import { ownedChromiumEndpoint, createOwnedGroupObserver, chromiumCleanupCause, sameOwnedChromiumProfile } from '../../packages/e2e/scripts/basicswap-native-maker-session.mjs';

export const NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_PATH = 'recovery-identity.js';
export const NATIVE_SETTLEMENT_RECOVERY_PAGE_PATH = 'recovery.html';
export const NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_SOURCE = "chrome.runtime.onInstalled.addListener(() => {});\nchrome.runtime.onStartup.addListener(() => {});\n";
const freeze = value => { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };
export const NATIVE_SETTLEMENT_RECOVERY_MANIFEST = freeze({
  manifest_version: 3, name: 'Smirk isolated settlement recovery', version: '0.3.2', permissions: ['storage'],
  background: { service_worker: NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_PATH, type: 'module' },
  content_security_policy: { extension_pages: "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; connect-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'" },
});
const coldApi='https://api.smirk.cash/api/v1';
const coldVerificationUrls=Object.freeze([coldApi+'/auth/nostr',coldApi+'/wallet/utxo/ltc_evidence']);
export const NATIVE_CREATED_COLD_VERIFICATION_MANIFEST=freeze({
  ...NATIVE_SETTLEMENT_RECOVERY_MANIFEST,name:'Smirk isolated Alice restore verification',
  host_permissions:['https://api.smirk.cash/*'],
  content_security_policy:{extension_pages:NATIVE_SETTLEMENT_RECOVERY_MANIFEST.content_security_policy.extension_pages
    .replace("connect-src 'self';","connect-src 'self' "+coldVerificationUrls.join(' ')+";")},
});
const hash = value => createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const owners = new WeakMap();
const PHASE_MS = 120_000, START_MS = 10_000, COMMAND_MS = 3_000, RETIRE_MS = 15_000;
const refusalRecords = new WeakMap();
class RecoveryBrowserRefusal extends Error {
  constructor(stage, causes = [], firstCause) {
    super(`Native settlement recovery browser refused: ${stage}.`); this.name = 'RecoveryBrowserRefusal';
    this.stage = stage; this.causes = freeze(causes);
    const primary = refusalRecords.get(firstCause);
    refusalRecords.set(this, { projection: Object.freeze({ stage: primary?.projection.stage ?? stage, wrapperStage: stage }), causes: this.causes });
  }
}
/** Diagnostic observation only. It never reads caller properties or grants any authority. */
export function nativeSettlementRecoveryBrowserRefusal(error) {
  return refusalRecords.get(error)?.projection;
}
const failure = (stage, errors = []) => new RecoveryBrowserRefusal(stage, errors.flatMap(error => {
  const original = refusalRecords.get(error);
  return original ? [{ ...chromiumCleanupCause(stage, error), refusalStage: original.projection.stage }, ...original.causes]
    : [chromiumCleanupCause(stage, error)];
}), errors[0]);
function dataOptions(value) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw failure('options');
  const fields = Object.getOwnPropertyDescriptors(value), names = ['caseDirectory', 'extensionDirectory', 'artifactDigest32'];
  if (Reflect.ownKeys(value).length !== names.length || names.some(key => !fields[key] || !('value' in fields[key]))) throw failure('options');
  const caseDirectory = fields.caseDirectory.value, extensionDirectory = fields.extensionDirectory.value, artifactDigest32 = fields.artifactDigest32.value;
  for (const path of [caseDirectory, extensionDirectory]) if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || path.length > 4096 || path.includes('\0')) throw failure('path');
  if (typeof artifactDigest32 !== 'string' || !/^[0-9a-f]{64}$/.test(artifactDigest32)) throw failure('artifact-digest');
  return { caseDirectory, extensionDirectory, artifactDigest32 };
}
const identity = info => ({ directory: info.isDirectory(), symbolicLink: info.isSymbolicLink(), device: info.dev.toString(), inode: info.ino.toString(), birthNs: info.birthtimeNs.toString() });
async function directory(path, privateMode = false) {
  if (await realpath(path) !== path) throw failure('directory-canonical');
  let current = path;
  for (;;) { const info = await lstat(current); if (!info.isDirectory() || info.isSymbolicLink()) throw failure('directory-shape'); const parent = dirname(current); if (parent === current) break; current = parent; }
  const info = await lstat(path, { bigint: true });
  if (typeof process.getuid !== 'function' || info.uid !== BigInt(process.getuid()) || (Number(info.mode) & 0o022) !== 0
    || privateMode && (Number(info.mode) & 0o777) !== 0o700) throw failure('directory-owner');
  return identity(info);
}
async function boundedArtifactFile(path, initial) {
  let handle, value, primary;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.dev !== initial.dev || before.ino !== initial.ino || before.size !== initial.size) throw failure('artifact-changed');
    const bytes = Buffer.alloc(Number(before.size) + 1); let used = 0;
    while (used < bytes.length) { const next = await handle.read(bytes, used, bytes.length - used, used); if (!next.bytesRead) break; used += next.bytesRead; }
    const after = await handle.stat({ bigint: true }), named = await lstat(path, { bigint: true });
    if (BigInt(used) !== before.size || after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size
      || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs || named.isSymbolicLink() || named.dev !== before.dev || named.ino !== before.ino) throw failure('artifact-changed');
    value = bytes.subarray(0, used);
  } catch (error) { primary = error; }
  try { await handle?.close(); } catch (error) { throw failure('artifact-file-retirement', primary ? [primary, error] : [error]); }
  if (primary) throw primary;
  return value;
}
async function extensionInventory(path,manifestExpected=NATIVE_SETTLEMENT_RECOVERY_MANIFEST,
    identityWorker=NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_PATH) {
  const root = await directory(path), files = [], retained = new Map(); let total = 0, nodes = 0;
  async function walk(base, relative = '') {
    const before = await lstat(base, { bigint: true });
    const entries = (await readdir(base, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    if (relative && !entries.length) throw failure('artifact-empty-directory');
    for (const entry of entries) {
      if (++nodes > 4096 || entry.name.includes('\\')) throw failure('artifact-bounds');
      const name = relative ? relative + '/' + entry.name : entry.name, file = join(base, entry.name), info = await lstat(file, { bigint: true });
      if (info.isSymbolicLink() || info.uid !== BigInt(process.getuid()) || (Number(info.mode) & 0o022)) throw failure('artifact-owner');
      if (info.isDirectory()) await walk(file, name);
      else {
        if (!info.isFile() || info.nlink !== 1n || info.size > 32n * 1024n * 1024n || total + Number(info.size) > 128 * 1024 * 1024) throw failure('artifact-bounds');
        const bytes = await boundedArtifactFile(file, info);
        total += bytes.length; files.push({ path: name, bytes: bytes.length, sha256: hash(bytes) });
        if (['manifest.json', identityWorker].includes(name)) retained.set(name, bytes);
      }
    }
    const after = await lstat(base, { bigint: true });
    if (after.isSymbolicLink() || after.dev !== before.dev || after.ino !== before.ino || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) throw failure('artifact-changed');
  }
  await walk(path); files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const manifestBytes = retained.get('manifest.json');
  if (!manifestBytes || manifestBytes.length > 64 * 1024) throw failure('artifact-manifest');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (canonical(manifest) !== canonical(manifestExpected)
    || retained.get(identityWorker)?.toString('utf8') !== NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_SOURCE
    || !files.some(file => file.path === NATIVE_SETTLEMENT_RECOVERY_PAGE_PATH)) throw failure('artifact-manifest');
  return { root, files, digest32: hash(JSON.stringify({ schema: 1, files })) };
}
async function portFile(profile) {
  let handle, value, primary, failed = false;
  try {
    handle = await open(join(profile, 'DevToolsActivePort'), constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size < 3n || before.size > 256n) throw failure('endpoint-file');
    const buffer = Buffer.alloc(257); const read = await handle.read(buffer, 0, buffer.length, 0), after = await handle.stat({ bigint: true });
    if (read.bytesRead !== Number(before.size) || after.dev !== before.dev || after.ino !== before.ino || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) throw failure('endpoint-file');
    value = { text: buffer.subarray(0, read.bytesRead).toString('utf8'), stamp: [before.dev, before.ino, before.mtimeNs, before.ctimeNs].map(String).join(':') };
  } catch (error) { if (error?.code === 'ENOENT') value = null; else { primary = error; failed = true; } }
  try { await handle?.close(); } catch (error) { throw failure('endpoint-file-retirement', failed ? [primary, error] : [error]); }
  if (failed) throw primary;
  return value;
}
function chromiumArguments(profile, extension) {
  return ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-extensions-with-background-pages', '--disable-component-update', '--disable-sync',
    '--password-store=basic', '--use-mock-keychain', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
    `--user-data-dir=${profile}`, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--no-startup-window'];
}
function withPrivateSpawn(work) {
  const previous = process.umask(0o077);
  try { return work(); } finally { process.umask(previous); }
}

const system = {
  buildRoot: () => join(homedir(), 'Build'), directory, inventory: extensionInventory, portFile,
  createProfile: path => mkdir(path, { mode: 0o700 }),
  async profileAbsent(path) { try { await lstat(path); } catch (error) { if (error?.code === 'ENOENT') return; throw error; } throw failure('profile-exists'); },
  async tool() {
    const require = createRequire(new URL('../../package.json', import.meta.url));
    const chromium = require('playwright').chromium, executable = await realpath(chromium.executablePath());
    if (!executable.includes(`${sep}chromium-`) || /headless.shell/i.test(executable)) throw failure('chromium-tool');
    const bytes = await readFile(executable); return { chromium, executable, digest32: hash(bytes) };
  },
  toolDigest: async executable => hash(await readFile(executable)),
  spawn: (executable, args) => withPrivateSpawn(() => spawn(executable, args, { stdio: ['ignore', 'ignore', 'ignore'], detached: true,
    env: { HOME: homedir(), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' } })),
  observeInterrupt(handler) {
    const entries = [['SIGINT', () => handler('SIGINT')], ['SIGTERM', () => handler('SIGTERM')]], attached = [];
    try { for (const [name, listener] of entries) { process.on(name, listener); attached.push([name, listener]); } }
    catch (error) { const errors = [error]; for (const [name, listener] of attached) try { process.removeListener(name, listener); } catch (cleanup) { errors.push(cleanup); } throw failure('interrupt-setup', errors); }
    return () => { const errors = []; for (const [name, listener] of attached.splice(0)) try { process.removeListener(name, listener); } catch (error) { errors.push(error); } if (errors.length) throw failure('interrupt-detach', errors); };
  },
  exitStatus: signal => { process.exitCode = signal === 'SIGINT' ? 130 : 143; },
  reportInterrupt: error => { const cause = chromiumCleanupCause('interrupted-retirement', error); process.stderr.write(JSON.stringify({ schema: 1, kind: 'recovery-browser-interrupted', cause }) + '\n'); },
  groupPresent(pid) { try { process.kill(-pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } },
  signalGroup(pid, signal) { process.kill(-pid, signal); },
  now: () => performance.now(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
};
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function tracked(phase, work) {
  const promise = Promise.resolve().then(work); phase.pending.add(promise); void promise.then(() => phase.pending.delete(promise), () => phase.pending.delete(promise)); return promise;
}
async function bounded(phase, promise, ms, stage) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(failure(stage)), ms); }), phase.canceled.promise.then(() => { throw phase.violationCause ?? failure('closed'); })]); }
  finally { clearTimeout(timer); }
}
function current(state, phase) { if (state.closed || state.failed || phase.controller.signal.aborted) throw phase.violationCause ?? failure('closed'); }
async function verifyPins(state) {
  const parent = await state.ops.directory(state.caseDirectory, true), profile = await state.ops.directory(state.profile, true), extension = await state.ops.inventory(state.extensionDirectory,state.manifest);
  if (!sameOwnedChromiumProfile(state.caseIdentity, parent) || !sameOwnedChromiumProfile(state.profileIdentity, profile) || !sameOwnedChromiumProfile(state.extensionIdentity, extension.root)
    || extension.digest32 !== state.artifactDigest32 || await state.ops.toolDigest(state.tool.executable) !== state.tool.digest32) throw failure('identity-changed');
}
function releaseInterrupts(state) {
  if (state.ownedPhases.size || !state.detachInterrupt) return;
  const detach = state.detachInterrupt; state.detachInterrupt = undefined;
  try { detach(); } catch (error) { state.retirementFailures.push(error); state.failed = true; }
}
function naturalProcessTerminal(phase) {
  if (!phase.child || !phase.directTerminal || phase.exitCode !== 0 || phase.exitSignal !== null
    || phase.attemptedSignals.length) return false;
  const observed = phase.group?.observe();
  return Boolean(observed?.known && !observed.present);
}
function naturalBrowserTerminal(phase) { return naturalProcessTerminal(phase) && phase.browser?.isConnected() === false; }
function closeOwnedPage(phase) {
  if (!phase.page) return undefined;
  if (phase.pageClosing) return phase.pageClosing;
  const page = phase.page;
  phase.pageClosing = tracked(phase, async () => {
    if (!page.isClosed()) await page.close({ runBeforeUnload: false });
    if (!page.isClosed()) throw failure('owned-page-not-terminal');
    phase.pageTerminal = true;
  });
  void phase.pageClosing.catch(error => { if (!phase.cleanupErrors.includes(error)) phase.cleanupErrors.push(error); });
  return phase.pageClosing;
}
function pageClass(value, phase) {
  if (typeof value !== 'string') return 'unavailable';
  if (value === 'about:blank') return 'aboutblank';
  if (phase.pageUrl && value === phase.pageUrl) return 'currentRecovery';
  if (phase.origin && value === `${phase.origin}/${NATIVE_SETTLEMENT_RECOVERY_PAGE_PATH}?phase=import`) return 'priorImport';
  if (value === 'chrome://newtab/' || value === 'chrome://new-tab-page/') return 'chromeNewTab';
  return 'other';
}
function pageDiagnostic(phase, target) {
  if (phase.pageDiagnostic) return;
  let value; try { value = target.url(); } catch { /* Only the unavailable classification crosses the boundary. */ }
  phase.pageDiagnostic = { phase: phase.name, progressStage: phase.progressStage, pageClass: pageClass(value, phase) };
}
function settlePhase(state, phase) {
  if (phase.closing) return phase.closing;
  const done = deferred(); phase.closing = done.promise;
  phase.cleanupErrors = []; phase.cleanupAttempts = [];
  const observers = phase.pageObservers; phase.pageObservers = undefined;
  if (observers) for (const [target, event, listener] of observers) {
    try { target.off(event, listener); }
    catch (error) { phase.cleanupErrors.push(error); phase.cleanupAttempts.push({ stage: 'page-observer-retirement', ok: false, cause: chromiumCleanupCause('page-observer-retirement', error) }); }
  }
  try { phase.controller.abort(); } catch (error) { phase.cleanupErrors.push(error); }
  phase.canceled.resolve();
  const publish = result => {
    if (phase.outcome) return;
    phase.outcome = result;
    if (result.unknown || result.errors.length || !result.terminal || !result.retained) {
      state.failed = true; state.retirementFailures.push(failure('retirement', result.errors));
    }
    done.resolve(result);
  };
  const timer = setTimeout(() => publish({ attempts: structuredClone(phase.cleanupAttempts), errors: [...phase.cleanupErrors, failure('retirement-timeout')],
    terminal: false, retained: false, unknown: true, pendingTasks: phase.pending.size }), RETIRE_MS);
  phase.actualRetirement = (async () => {
    const attempts = phase.cleanupAttempts, errors = phase.cleanupErrors;
    const attempt = async (stage, work) => { try { const result = await work();
        if (stage === 'cdp-close' && phase.closeRaceObservation) attempts.push({ ...phase.closeRaceObservation, ok: false, terminalObserved: true });
        else if (stage === 'cdp-close' && phase.cdpSkipped) attempts.push({ stage: 'cdp-close-already-natural-terminal', ok: true });
        else attempts.push({ stage, ok: true }); return result; }
      catch (error) { if (!errors.includes(error)) errors.push(error); attempts.push({ stage, ok: false, cause: chromiumCleanupCause(stage, error) }); return undefined; } };
    await phase.setup.promise;
    const command = (work, stage) => bounded({ ...phase, canceled: { promise: new Promise(() => {}) } }, work, COMMAND_MS, stage);
    if (phase.connecting) await attempt('cdp-acquisition', () => command(phase.connecting, 'cdp-acquisition-timeout'));
    if (phase.pageAcquisition) await attempt('owned-page-close', () => command(
      phase.pageAcquisition.then(() => closeOwnedPage(phase)), 'owned-page-close-timeout'));
    if (phase.browser) await attempt('cdp-close', async () => {
      let alreadyTerminal = false;
      try { alreadyTerminal = naturalBrowserTerminal(phase); }
      catch (error) { errors.push(error); attempts.push({ stage: 'natural-terminal-observation', ok: false, cause: chromiumCleanupCause('natural-terminal-observation', error) }); }
      if (alreadyTerminal) { phase.cdpSkipped = true; return; }
      await command(tracked(phase, async () => {
        try { const session = await phase.browser.newBrowserCDPSession(); await session.send('Browser.close'); }
        catch (error) {
          let terminal = false;
          try { terminal = naturalBrowserTerminal(phase); }
          catch (observation) { throw failure('cdp-close-observation', [error, observation]); }
          if (!terminal) throw error;
          phase.closeRaceObservation = { stage: 'close-rpc-after-natural-terminal', cause: chromiumCleanupCause('cdp-close', error) };
        }
      }), 'cdp-close');
    });
    await attempt('natural-exit', async () => {
      if (!phase.child) return;
      const end = state.ops.now() + 2000;
      for (;;) {
        const now = state.ops.now(); if (now >= end) throw failure('natural-exit-timeout');
        if (naturalProcessTerminal(phase)) { phase.naturalExit = true; return; }
        await state.ops.sleep(Math.min(25, end - now));
      }
    });
    await attempt('owned-process', async () => {
      if (!phase.child) return;
      for (const signal of ['SIGTERM', 'SIGKILL']) {
        const observed = phase.group.observe(); if (observed.known && !observed.present && phase.directTerminal) break;
        if (observed.maySignal) { phase.attemptedSignals.push(signal); try { state.ops.signalGroup(phase.child.pid, signal); } catch (error) { if (error?.code === 'ESRCH') phase.group.markAbsent(); else throw error; } }
        const end = state.ops.now() + 2000;
        while (state.ops.now() < end) { const next = phase.group.observe(); if (!next.known || !next.present && phase.directTerminal) break; await state.ops.sleep(25); }
      }
    });
    if (phase.connecting) await Promise.allSettled([phase.connecting]);
    if (phase.browser) await attempt('disconnect', () => tracked(phase, () => phase.browser.close()));
    while (phase.pending.size) await Promise.allSettled([...phase.pending]);
    const process = await attempt('process-observation', () => phase.group ? phase.group.observe() : { known: true, present: false });
    const profile = await attempt('retained-profile', () => state.ops.directory(state.profile, true));
    const terminal = Boolean(process?.known && !process.present && (!phase.child || phase.directTerminal) && (!phase.browser || !phase.browser.isConnected()));
    return { attempts: structuredClone(attempts), errors: [...errors], terminal, retained: sameOwnedChromiumProfile(state.profileIdentity, profile), process, unknown: false, pendingTasks: 0 };
  })().catch(error => ({ attempts: [...structuredClone(phase.cleanupAttempts), { stage: 'cleanup', ok: false, cause: chromiumCleanupCause('cleanup', error) }], errors: [...phase.cleanupErrors, error], terminal: false, retained: false, unknown: true, pendingTasks: phase.pending.size }))
    .then(result => {
      phase.actualOutcome = result;
      if (result.terminal) state.ownedPhases.delete(phase);
      if (!phase.outcome) { clearTimeout(timer); publish(result); }
      if (state.closed || state.failed || state.next === 2) releaseInterrupts(state);
      return result;
    });
  return phase.closing;
}
function admittedAsset(state, phase, url, navigation) {
  if (typeof url !== 'string' || url.includes('%') || url.includes('\\')) return false;
  try {
    const parsed = new URL(url), relative = parsed.pathname.slice(1);
    if (!relative || relative.split('/').some(part => !part || part === '.' || part === '..') || !state.assetPaths.has(relative)
      || parsed.protocol !== 'chrome-extension:' || parsed.port || parsed.hash || parsed.username || parsed.password) return false;
    if (!phase.origin) return !navigation && relative === NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_PATH
      && /^chrome-extension:\/\/[a-p]{32}\/recovery-identity\.js$/.test(url);
    if (parsed.hostname !== state.extensionId) return false;
    return navigation ? url === phase.pageUrl : !parsed.search && url === `${phase.origin}/${relative}`;
  } catch { return false; }
}
function allowColdEvidence(state,phase,request) {
  if(state.manifest!==NATIVE_CREATED_COLD_VERIFICATION_MANIFEST||phase.name!=='verify'||!phase.coldReadsOpen||
    phase.closing||state.failed||state.closed||phase.violation||phase.controller.signal.aborted||!phase.page||
    phase.page.url()!==phase.pageUrl||request.url()!==coldVerificationUrls[phase.coldRequests]||
    request.method()!=='POST'||request.resourceType()!=='fetch'||request.isNavigationRequest()||request.redirectedFrom())return false;
  try{if(request.frame()!==phase.page.mainFrame())return false;}catch{return false;}
  phase.coldRequests++;return true;
}
async function preparePage(state, phase) {
  const context = phase.browser.contexts(); if (context.length !== 1) throw failure('context');
  const owned = context[0]; phase.context = owned; owned.setDefaultTimeout(START_MS); phase.progressStage = 'application-denial';
  const initial = owned.pages(); if (initial.length) { pageDiagnostic(phase, initial[0]); throw failure('initial-pages'); }
  await tracked(phase, () => owned.route('**/*', route => {
    const request = route.request();
    if (admittedAsset(state, phase, request.url(), request.isNavigationRequest())) return route.continue();
    if(allowColdEvidence(state,phase,request))return route.continue();
    phase.denied++; return route.abort();
  })); current(state, phase);
  await tracked(phase, () => owned.routeWebSocket('**/*', route => { phase.denied++; route.close(); })); current(state, phase);
  const afterRoutes = owned.pages(); if (afterRoutes.length) { pageDiagnostic(phase, afterRoutes[0]); throw failure('initial-pages'); }
  phase.progressStage = 'owned-page';
  phase.pageAcquisition = tracked(phase, async () => {
    const page = await owned.newPage(); phase.page = page;
    if (phase.closing) void closeOwnedPage(phase); return page;
  });
  const page = await phase.pageAcquisition; current(state, phase);
  const pages = owned.pages();
  if (pages.length !== 1 || pages[0] !== page || page.url() !== 'about:blank') {
    pageDiagnostic(phase, pages.find(value => value !== page) ?? page); throw failure('initial-pages');
  }
  const active = () => state.active === phase && !phase.closing;
  const violate = stage => {
    if (!active()) return;
    phase.violation = true; phase.violationCause ??= failure(stage);
    state.failed = true; void settlePhase(state, phase);
  };
  const addedPage = other => {
    if (!active() || other === page) return;
    pageDiagnostic(phase, other); void tracked(phase, () => other.close()).catch(() => {}); violate('unexpected-page');
  };
  const navigated = frame => {
    if (!active()) return;
    if (frame !== page.mainFrame()) { pageDiagnostic(phase, frame); violate('unexpected-subframe'); }
    else { let url; try { url = frame.url(); } catch { /* Refuse without retaining a raw getter failure. */ }
      if (!['about:blank', phase.pageUrl].includes(url)) { pageDiagnostic(phase, frame); violate('unexpected-main-navigation'); } }
  };
  phase.pageObservers = [[owned, 'page', addedPage], [page, 'framenavigated', navigated]];
  owned.on('page', addedPage); page.on('framenavigated', navigated);
  phase.progressStage = 'identity';
  const workers = owned.serviceWorkers();
  const worker = workers[0] ?? await tracked(phase, () => owned.waitForEvent('serviceworker', { timeout: START_MS })); current(state, phase);
  if (workers.length > 1) throw failure('identity-worker');
  const match = /^chrome-extension:\/\/([a-p]{32})\/recovery-identity\.js$/.exec(worker.url()); if (!match) throw failure('identity-worker');
  const observed = await tracked(phase, () => worker.evaluate(() => ({ id: chrome.runtime.id, manifest: chrome.runtime.getManifest() }))); current(state, phase);
  if (observed.id !== match[1] || canonical(observed.manifest) !== canonical(state.manifest)
    || state.extensionId && state.extensionId !== observed.id) throw failure('extension-identity');
  state.extensionId = observed.id; phase.origin = `chrome-extension://${observed.id}`;
  phase.pageUrl = `${phase.origin}/${NATIVE_SETTLEMENT_RECOVERY_PAGE_PATH}?phase=${phase.name}`;
  phase.progressStage = 'recovery-navigation';
  await tracked(phase, () => page.goto(phase.pageUrl)); current(state, phase);
  if (page.url() !== phase.pageUrl || phase.violation) throw failure('navigation');
  phase.progressStage = 'foreground';
  await tracked(phase, () => page.bringToFront()); current(state, phase);
  await tracked(phase, async () => {
    let ready;
    try {
      ready = await page.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus(), undefined, { timeout: START_MS });
      current(state, phase);
    } finally {
      if (ready) try { await ready.dispose(); }
      catch (error) { if (phase.closing) phase.cleanupErrors.push(error); throw error; }
    }
  }); current(state, phase);
  const finalPages = owned.pages();
  if (finalPages.length !== 1 || finalPages[0] !== page || page.url() !== phase.pageUrl || phase.violation) throw failure('navigation');
  return page;
}
async function runPhase(state, name, work, observeTerminal) {
  if (state.closed || state.failed) throw failure('phase');
  if (state.active || name !== (state.next === 0 ? 'import' : state.next === 1 ? 'verify' : '')
    || typeof work !== 'function' || typeof observeTerminal !== 'function') {
    state.failed = true;
    if (state.active) void settlePhase(state, state.active);
    throw failure('phase');
  }
  state.next++; const phase = { name, setup: deferred(), canceled: deferred(), controller: new AbortController(), pending: new Set(), denied: 0, coldRequests:0,coldReadsOpen:false,
    directTerminal: false, exitCode: null, exitSignal: 'unavailable', attemptedSignals: [], naturalExit: false, progressStage: 'starting', browser: undefined, child: undefined, connecting: undefined, closing: undefined, violation: false, pageUrl: undefined };
  state.active = phase; state.ownedPhases.add(phase); let primary, primaryCaught = false, workCompleted = false;
  try {
    await verifyPins(state); current(state, phase);
    const stale = await state.ops.portFile(state.profile); current(state, phase);
    try {
      phase.child = state.ops.spawn(state.tool.executable, chromiumArguments(state.profile, state.extensionDirectory));
      phase.child.once('error', error => { phase.launchError = error; }); phase.child.once('close', (code, signal) => { phase.directTerminal = true;
        phase.exitCode = Number.isInteger(code) && code >= 0 && code <= 255 ? code : null;
        phase.exitSignal = signal === null ? null : ['SIGTERM', 'SIGKILL', 'SIGINT'].includes(signal) ? signal : 'unavailable'; });
      phase.group = createOwnedGroupObserver(() => phase.child?.pid ? state.ops.groupPresent(phase.child.pid) : false);
    } finally { phase.setup.resolve(); }
    const end = state.ops.now() + START_MS; let endpoint;
    while (state.ops.now() < end) {
      current(state, phase); if (phase.launchError) throw phase.launchError; if (phase.directTerminal) throw failure('early-process-terminal');
      const port = await state.ops.portFile(state.profile); current(state, phase);
      if (port && (!stale || port.stamp !== stale.stamp && port.text !== stale.text)) { endpoint = ownedChromiumEndpoint(port.text); break; }
      await state.ops.sleep(25);
    }
    if (!endpoint) throw failure('endpoint-timeout');
    phase.connecting = tracked(phase, () => state.tool.chromium.connectOverCDP(endpoint, { noDefaults: true, timeout: START_MS })).then(browser => { phase.browser = browser; return browser; });
    await bounded(phase, phase.connecting, START_MS, 'connect-timeout'); current(state, phase);
    const page = await bounded(phase, preparePage(state, phase), START_MS, 'page-timeout'); current(state, phase);
    phase.progressStage = 'work';
    phase.coldReadsOpen = state.manifest === NATIVE_CREATED_COLD_VERIFICATION_MANIFEST && name === 'verify';
    await bounded(phase, tracked(phase, () => work(Object.freeze({ page }))), PHASE_MS, 'work-timeout'); current(state, phase);
    phase.coldReadsOpen = false;
    if (phase.violation) throw failure('navigation');
    if (state.manifest===NATIVE_CREATED_COLD_VERIFICATION_MANIFEST&&phase.coldRequests!==(name==='verify'?2:0))throw failure('cold-network-observation');
    if (phase.denied) throw failure('application-traffic');
    await verifyPins(state); current(state, phase); workCompleted = true; phase.progressStage = 'work-complete';
  } catch (error) { primary = error; primaryCaught = true; state.failed = true; }
  finally { phase.coldReadsOpen = false; phase.setup.resolve(); }
  const retired = await settlePhase(state, phase);
  if (!retired.unknown) try { await verifyPins(state); } catch (error) { if (!primaryCaught) { primary = error; primaryCaught = true; } state.failed = true; }
  if (!retired.terminal || !retired.retained || retired.errors.length || primaryCaught || !workCompleted) state.failed = true;
  if ((state.failed || state.next === 2) && !state.ownedPhases.size) releaseInterrupts(state);
  const receipt = freeze({ schema: 1, phase: name, workCompleted, retirementUnknown: retired.unknown, pendingTasks: retired.pendingTasks, profile: { ...state.profileIdentity, retained: retired.retained },
    pageDiagnostic: phase.pageDiagnostic ?? null, closeRaceObservation: phase.closeRaceObservation ?? null,
    ownedPageTerminal: phase.pageAcquisition ? phase.pageTerminal === true : null, naturalExit: phase.naturalExit, attemptedSignals: [...phase.attemptedSignals],
    artifactDigest32: state.artifactDigest32, browserExecutableDigest32: state.tool.digest32, extensionId: state.extensionId ?? null, deniedApplicationRequests: phase.denied,
    process: { group: phase.child?.pid ?? null, exitCode: phase.exitCode, exitSignal: phase.exitSignal, directChildTerminal: !phase.child || phase.directTerminal, groupAbsent: Boolean(retired.process?.known && !retired.process.present),
      cdpDisconnected: !phase.browser || !phase.browser.isConnected() }, attempts: structuredClone(retired.attempts), profileDeleted: false,
    ok: !state.failed, causes: [...(primaryCaught ? [chromiumCleanupCause('phase', primary)] : []), ...retired.errors.map(error => chromiumCleanupCause('retirement', error)), ...state.retirementFailures.map(error => chromiumCleanupCause('owner-retirement', error))] });
  try { await observeTerminal(receipt); } catch (error) { state.failed = true; if (!primaryCaught) { primary = error; primaryCaught = true; } }
  state.active = undefined;
  if (state.failed) throw failure('phase-retired', primaryCaught ? [primary, ...retired.errors] : retired.errors);
  return receipt;
}
async function createWithSystem(options, ops,manifest=NATIVE_SETTLEMENT_RECOVERY_MANIFEST,approvedToolDigest) {
  const fields = dataOptions(options), build = resolve(ops.buildRoot());
  if (!fields.caseDirectory.startsWith(build + sep) || fields.caseDirectory === fields.extensionDirectory
    || fields.caseDirectory.startsWith(fields.extensionDirectory + sep)) throw failure('case-path');
  const profile = join(fields.caseDirectory, 'recovery-profile');
  if (fields.extensionDirectory === profile || fields.extensionDirectory.startsWith(profile + sep)) throw failure('profile-path');
  const caseIdentity = await ops.directory(fields.caseDirectory, true); await ops.profileAbsent(profile);
  const extension = await ops.inventory(fields.extensionDirectory,manifest);
  if (extension.digest32 !== fields.artifactDigest32) throw failure('artifact-digest');
  const admittedTool=approvedToolDigest===undefined?null:await ops.tool();
  if(admittedTool&&admittedTool.digest32!==approvedToolDigest)throw failure('chromium-digest');
  await ops.createProfile(profile);
  const profileIdentity = await ops.directory(profile, true), tool = admittedTool??await ops.tool();
  const state = { ...fields, ops, manifest,caseIdentity, extensionIdentity: extension.root, profileIdentity, profile, tool, next: 0, active: undefined, closed: false, failed: false, closing: undefined, extensionId: undefined, assetPaths: new Set(extension.files.map(file => file.path)), ownedPhases: new Set(), retirementFailures: [], detachInterrupt: undefined };
  const owner = Object.freeze({
    runPhase(name, work, observeTerminal) { const original = owners.get(this); if (!original) return Promise.reject(failure('owner')); return runPhase(original, name, work, observeTerminal); },
    close() {
      const original = owners.get(this); if (!original) return Promise.reject(failure('owner'));
      if (original.closing) return original.closing;
      const done = deferred(); original.closing = done.promise; original.closed = true;
      void Promise.all([...original.ownedPhases].map(phase => settlePhase(original, phase))).then(() => {
        releaseInterrupts(original);
        if (original.retirementFailures.length || original.ownedPhases.size) throw failure('retirement', original.retirementFailures);
      }).then(done.resolve, error => { original.failed = true; done.reject(error); });
      return original.closing;
    },
  });
  owners.set(owner, state);
  const onInterrupt = signal => {
    state.failed = true;
    const closing = owner.close();
    try { state.ops.exitStatus(signal); } catch (error) { state.retirementFailures.push(error); }
    void closing.catch(error => { try { state.ops.reportInterrupt(error); } catch { /* Exit status and private failure stay latched. */ } });
  };
  try {
    const detach = ops.observeInterrupt(onInterrupt);
    if (state.closed) { try { detach(); } catch (error) { state.retirementFailures.push(error); } }
    else state.detachInterrupt = detach;
  } catch (error) {
    state.failed = true;
    try { await owner.close(); } catch (cleanup) { throw failure('interrupt-setup', [error, cleanup]); }
    throw failure('interrupt-setup', [error]);
  }
  return owner;
}
/** Internal trusted operator callbacks only. Never expose this module through wallet/UI bridges. */
export function createNativeSettlementRecoverySupervisor(options) {return platformOwner(options,NATIVE_SETTLEMENT_RECOVERY_MANIFEST);}
export async function checkC8DiagnosticPackage(directory,digest32) {
  const {C8_READY_MANIFEST,C8_READY_WORKER}=await import('../../packages/e2e/scripts/native-c8-ready-diagnostic.mjs');
  const inventory=await extensionInventory(directory,C8_READY_MANIFEST,C8_READY_WORKER);
  if(inventory.digest32!==digest32)throw failure('artifact-digest');
  const pages=inventory.files.filter(file=>file.path.endsWith('.html'));
  if(pages.length!==1||pages[0].path!==NATIVE_SETTLEMENT_RECOVERY_PAGE_PATH)throw failure('artifact-manifest');
}
export async function checkCreatedColdRecoveryPackage(directory,digest32,chromiumDigest32) {
  const inventory=await extensionInventory(directory,NATIVE_CREATED_COLD_VERIFICATION_MANIFEST);
  if(inventory.digest32!==digest32)throw failure('artifact-digest');
  if((await system.tool()).digest32!==chromiumDigest32)throw failure('chromium-digest');
}
export function createCreatedColdRecoverySupervisor(options,approvedToolDigest) {
  if(typeof approvedToolDigest!=='string'||!/^[a-f0-9]{64}$/.test(approvedToolDigest))throw failure('chromium-digest');
  return platformOwner(options,NATIVE_CREATED_COLD_VERIFICATION_MANIFEST,approvedToolDigest);
}
async function platformOwner(options,manifest,approvedToolDigest) {
  if (!['darwin', 'linux'].includes(process.platform) || typeof process.getuid !== 'function' || process.getuid() === 0) throw failure('platform');
  for (const name of ['NODE_OPTIONS', 'DEBUG', 'PWDEBUG', 'PLAYWRIGHT_BROWSERS_PATH', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH', 'CHROME_PATH', 'CHROMIUM_PATH']) if (process.env[name]) throw failure('environment');
  try { return await createWithSystem(options, system,manifest,approvedToolDigest); }
  catch (error) { if (refusalRecords.has(error)) throw error; throw failure('create', [error]); }
}
