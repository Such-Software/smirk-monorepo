/** Fixed local diagnostics only. Checkpoints and caught failures never prove completion. */
import fs, { constants, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FundlessRefusal } from './fundless-error.mjs';
import { isTransportDiagnosticCode } from './public-auth-cdp.mjs';
import { isWorkerDiagnosticCode, projectCanaryFetchObservation, validCanaryFetchObservation } from './public-auth-workers.mjs';

const phases = new Set(['native-inheritance', 'released-artifact', 'owned-listener-start', 'owned-listener-baseline',
  'browser-spawn', 'debugger-admission', 'owned-chrome-navigation-baseline', 'worker-guard-start', 'worker-initial-snapshot', 'worker-pause-install',
  'worker-load', 'worker-ready', 'worker-recursive-pause', 'worker-network-guard', 'worker-fetch-guard', 'worker-resume-ack',
  'worker-scalar-before-page', 'worker-scalar-after-page', 'owned-worker-canary-before-page', 'page-transport-admission', 'page-connect', 'page-context-admission', 'owned-worker-canary', 'owned-worker-replacement',
  'owned-worker-websocket-canary', 'owned-worker-redirect-canary', 'secondary-debugger-negative', 'worker-transport-loss-negative',
  'local-listener-close', 'browser-close', 'guard-close', 'child-cleanup', 'debugger-listener-close-proof']);
const scopes = new Set(['browser', 'qualifier', 'cleanup']);
const fallbackCodes = new Set(['BROWSER_STARTUP_REFUSED', 'QUALIFIER_STAGE_REFUSED', 'LOCAL_CLEANUP_REFUSED']);
const cleanupStates = new Set(['not-reached', 'browser-resources-closed', 'browser-close-failed-processes-stopped', 'browser-owned-processes-unknown']);
const isCode = code => fallbackCodes.has(code) || isTransportDiagnosticCode(code) || isWorkerDiagnosticCode(code);
const count = value => Number.isInteger(value) && value >= 0 ? Math.min(999, value) : 0;
const project = diagnostics => ({
  cdpCode: isTransportDiagnosticCode(diagnostics?.cdp?.firstCode) ? diagnostics.cdp.firstCode : 'NONE',
  pageCode: isTransportDiagnosticCode(diagnostics?.page?.firstCode) ? diagnostics.page.firstCode : 'NONE',
  cdpSent: count(diagnostics?.cdp?.sent), cdpReceived: count(diagnostics?.cdp?.received), cdpEvents: count(diagnostics?.cdp?.events),
  pageSent: count(diagnostics?.page?.sent), pageEvents: count(diagnostics?.page?.events),
  browserCloseForwarded: diagnostics?.page?.browserCloseForwarded === true,
  worker: { paused: count(diagnostics?.worker?.canaryPaused), denyDispatched: count(diagnostics?.worker?.canaryDenyDispatched),
    denyAcked: count(diagnostics?.worker?.canaryDenyAcked), fetchStartObserved: diagnostics?.worker?.fetchStartObserved === true,
    selectedResumeAckReturned: diagnostics?.worker?.selectedResumeAckReturned === true, currentBindingKnown: diagnostics?.worker?.currentBindingKnown === true, fetch: projectCanaryFetchObservation(diagnostics?.worker?.fetch) },
});
const refused = () => new FundlessRefusal('Owned-local diagnostic checkpoint refused; values withheld.');
const pathFor = root => {
  if (typeof root !== 'string' || !/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+$/.test(root)) throw refused();
  const info = fs.lstatSync(root);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || (info.mode & 0o077)) throw refused();
  return join(root, 'worker-progress.json');
};
export function localProgress(root) {
  const path = pathFor(root);
  const state = { schema: 'owned-local-worker-progress-v6', phase: 'native-inheritance', sequence: 0,
    firstFailure: null, workerReadyReturned: false, pageConnectReturned: false, scalarBeforePageReturned: false, scalarAfterPageReturned: false, prePageCanaryReturned: false, chromeNavigationBaselineReturned: false, cleanupStatus: 'not-reached' };
  const publish = () => {
    if (state.sequence >= 512) throw refused();
    state.sequence++;
    writeFileSync(path + '.pending', JSON.stringify(state), { flag: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode: 0o600 });
    renameSync(path + '.pending', path);
  };
  const phase = value => { if (!phases.has(value)) throw refused(); state.phase = value; publish(); };
  phase.failure = (scope, code, diagnostics) => {
    if (state.firstFailure) return;
    if (!scopes.has(scope) || !isCode(code)) throw refused();
    state.firstFailure = Object.freeze({ phase: state.phase, scope, code, ...project(diagnostics) });
    publish();
  };
  phase.milestone = name => {
    if (!['workerReadyReturned', 'pageConnectReturned', 'scalarBeforePageReturned', 'scalarAfterPageReturned', 'prePageCanaryReturned', 'chromeNavigationBaselineReturned'].includes(name)) throw refused();
    state[name] = true; publish();
  };
  phase.cleanup = status => { if (!cleanupStates.has(status)) throw refused(); state.cleanupStatus = status; publish(); };
  return phase;
}
export function readLocalProgress(root) {
  try {
    const path = pathFor(root), info = fs.lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid?.() || info.nlink !== 1 || (info.mode & 0o077) || info.size > 2048) return 'lastObservedPhase=unknown';
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (Object.keys(value).sort().join(',') !== 'chromeNavigationBaselineReturned,cleanupStatus,firstFailure,pageConnectReturned,phase,prePageCanaryReturned,scalarAfterPageReturned,scalarBeforePageReturned,schema,sequence,workerReadyReturned' ||
        value.schema !== 'owned-local-worker-progress-v6' || !phases.has(value.phase) || !Number.isInteger(value.sequence) ||
        value.sequence < 1 || value.sequence > 512 || typeof value.workerReadyReturned !== 'boolean' || typeof value.pageConnectReturned !== 'boolean' ||
        typeof value.scalarBeforePageReturned !== 'boolean' || typeof value.scalarAfterPageReturned !== 'boolean' || typeof value.prePageCanaryReturned !== 'boolean' || typeof value.chromeNavigationBaselineReturned !== 'boolean' || !cleanupStates.has(value.cleanupStatus)) return 'lastObservedPhase=unknown';
    let first = 'firstFailure=none';
    if (value.firstFailure !== null) {
      const failure = value.firstFailure;
      if (!failure || Object.keys(failure).sort().join(',') !== 'browserCloseForwarded,cdpCode,cdpEvents,cdpReceived,cdpSent,code,pageCode,pageEvents,pageSent,phase,scope,worker' ||
          !phases.has(failure.phase) || !scopes.has(failure.scope) || !isCode(failure.code) ||
          ![failure.cdpCode, failure.pageCode].every(code => code === 'NONE' || isTransportDiagnosticCode(code)) ||
          !['cdpSent', 'cdpReceived', 'cdpEvents', 'pageSent', 'pageEvents'].every(key => Number.isInteger(failure[key]) && failure[key] >= 0 && failure[key] <= 999) ||
          typeof failure.browserCloseForwarded !== 'boolean' || !failure.worker ||
          Object.keys(failure.worker).sort().join(',') !== 'currentBindingKnown,denyAcked,denyDispatched,fetch,fetchStartObserved,paused,selectedResumeAckReturned' ||
          !['paused', 'denyDispatched', 'denyAcked'].every(key => Number.isInteger(failure.worker[key]) && failure.worker[key] >= 0 && failure.worker[key] <= 999) ||
          !['fetchStartObserved', 'selectedResumeAckReturned', 'currentBindingKnown'].every(key => typeof failure.worker[key] === 'boolean') ||
          !validCanaryFetchObservation(failure.worker.fetch)) return 'lastObservedPhase=unknown';
      first = `firstFailurePhase=${failure.phase} firstFailureScope=${failure.scope} firstFailureCode=${failure.code} cdpCode=${failure.cdpCode} pageCode=${failure.pageCode} cdpSent=${failure.cdpSent} cdpReceived=${failure.cdpReceived} cdpEvents=${failure.cdpEvents} pageSent=${failure.pageSent} pageEvents=${failure.pageEvents} browserCloseForwarded=${failure.browserCloseForwarded} canaryPaused=${failure.worker.paused} canaryDenyDispatched=${failure.worker.denyDispatched} canaryDenyAcked=${failure.worker.denyAcked} fetchStartObserved=${failure.worker.fetchStartObserved} selectedResumeAckReturned=${failure.worker.selectedResumeAckReturned} currentBindingKnown=${failure.worker.currentBindingKnown} ${Object.entries(failure.worker.fetch).map(([key, value]) => `${key}=${value}`).join(' ')}`;
    }
    return `lastObservedPhase=${value.phase} phaseSequence=${value.sequence} ${first} workerReadyReturned=${value.workerReadyReturned} pageConnectReturned=${value.pageConnectReturned} scalarBeforePageReturned=${value.scalarBeforePageReturned} scalarAfterPageReturned=${value.scalarAfterPageReturned} prePageCanaryReturned=${value.prePageCanaryReturned} chromeNavigationBaselineReturned=${value.chromeNavigationBaselineReturned} cleanupStatus=${value.cleanupStatus}`;
  } catch { return 'lastObservedPhase=unknown'; }
}
export function progressAfterOwnedDrain(root, error) {
  if (error?.ownedProcessesRemaining) return 'lastObservedPhase=unknown';
  return readLocalProgress(root);
}
