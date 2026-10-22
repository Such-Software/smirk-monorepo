/** Sole worker controller: bind the released extension, guard paused code, then resume. */
import { backendRequestAllowed, PUBLIC_AUTH } from './public-auth-policy.mjs';
import { localEndpoint } from './fundless-release.mjs';
import { CDP_RESPONSE_DEADLINE_MS } from './public-auth-cdp.mjs';
import { FundlessRefusal } from './fundless-error.mjs';

const workerTypes = ['service_worker', 'shared_worker', 'worker'];
const workerFilter = workerTypes.map(type => ({ type }));
const readinessTimeoutMs = 3000;
export const CANARY_ABORT_MS = 2000;
if (CANARY_ABORT_MS >= CDP_RESPONSE_DEADLINE_MS) throw new FundlessRefusal('Worker canary deadline composition refused.');

// Reviewed subsets of pinned Chromium149 Network.pdl. Other values stay OTHER.
const rejectionNames = new Set(['NONE', 'TypeError', 'ReferenceError', 'AbortError', 'TimeoutError', 'SecurityError', 'NotAllowedError', 'OTHER']);
const blockedReasons = new Set(['NONE', 'other', 'csp', 'mixed-content', 'origin', 'inspector', 'OTHER']);
const corsReasons = new Set(['NONE', 'DisallowedByMode', 'MissingAllowOriginHeader', 'PreflightInvalidStatus',
  'InsecureLocalNetwork', 'InvalidLocalNetworkAccess', 'LocalNetworkAccessPermissionDenied', 'OTHER']);
const fetchBooleans = ['fetchAvailable', 'timeoutAvailable', 'signalBuilt', 'fetchCallReturned', 'fetchRejected'];
const networkBooleans = ['networkRequestObserved', 'networkLoadingFailed', 'networkCanceled'];
const enumValue = (value, allowed) => value === undefined ? 'NONE' : allowed.has(value) ? value : 'OTHER';
export function projectCanaryFetchObservation(value) {
  return { ...Object.fromEntries([...fetchBooleans, ...networkBooleans].map(key => [key, value?.[key] === true])),
    rejectionName: enumValue(value?.rejectionName, rejectionNames), networkBlockedReason: enumValue(value?.networkBlockedReason, blockedReasons),
    networkCorsReason: enumValue(value?.networkCorsReason, corsReasons) };
}
export function validCanaryFetchObservation(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === [...fetchBooleans, ...networkBooleans, 'rejectionName', 'networkBlockedReason', 'networkCorsReason'].sort().join(',') &&
    [...fetchBooleans, ...networkBooleans].every(key => typeof value[key] === 'boolean') &&
    rejectionNames.has(value.rejectionName) && blockedReasons.has(value.networkBlockedReason) && corsReasons.has(value.networkCorsReason);
}
const fetchExpression = url => `(async()=>{
  const report={fetchAvailable:false,timeoutAvailable:false,signalBuilt:false,fetchCallReturned:false,fetchRejected:false,rejectionName:'NONE'};
  const nameOf=error=>{try{const name=error?.name;return ['TypeError','ReferenceError','AbortError','TimeoutError','SecurityError','NotAllowedError'].includes(name)?name:'OTHER';}catch{return 'OTHER';}};
  try{
    report.fetchAvailable=typeof fetch==='function';
    report.timeoutAvailable=typeof AbortSignal!=='undefined'&&typeof AbortSignal.timeout==='function';
    if(!report.fetchAvailable||!report.timeoutAvailable)return report;
    const signal=AbortSignal.timeout(${CANARY_ABORT_MS});report.signalBuilt=true;
    const pending=fetch(${JSON.stringify(url)},{signal});report.fetchCallReturned=true;
    try{await pending;}catch(error){report.fetchRejected=true;report.rejectionName=nameOf(error);}
  }catch(error){report.rejectionName=nameOf(error);}
  return report;
})()`;

/** Project only bounded public family counts, never target URLs or debugger identities. */
export function workerStartupObservation(value) {
  const targetInfosPresent = !!value && typeof value === 'object' && Object.hasOwn(value, 'targetInfos');
  const targetInfosArray = targetInfosPresent && Array.isArray(value.targetInfos);
  const observation = { targetInfosPresent, targetInfosArray, shapeValid: targetInfosArray,
    serviceWorkers: 0, sharedWorkers: 0, dedicatedWorkers: 0, extensionOriginWorker: false };
  if (!targetInfosArray) return observation;
  const fields = { service_worker: 'serviceWorkers', shared_worker: 'sharedWorkers', worker: 'dedicatedWorkers' };
  for (const info of value.targetInfos) {
    if (!info || typeof info !== 'object' || typeof info.type !== 'string') { observation.shapeValid = false; continue; }
    if (!workerTypes.includes(info.type)) continue;
    const key = fields[info.type]; observation[key] = Math.min(999, observation[key] + 1);
    if (typeof info.url === 'string' && info.url.startsWith('chrome-extension://')) observation.extensionOriginWorker = true;
  }
  return observation;
}
const workerFailureCodes = new Set(['Target.setDiscoverTargets', 'Target.getTargets', 'Target.setAutoAttach', 'Network.enable', 'Network.setBlockedURLs',
    'Fetch.enable', 'Fetch.continueRequest', 'Fetch.failRequest', 'Runtime.runIfWaitingForDebugger', 'Runtime.evaluate',
    'Extensions.loadUnpacked', 'Extensions.uninstall', 'worker-not-paused', 'unexpected-worker', 'extension-identity',
    'initial-target-shape', 'pre-existing-worker', 'worker-transport-loss', 'request-before-binding', 'request-dispatch-failure',
    'worker-attach-failure', 'detach-before-binding', 'selected-worker-detached', 'load-result-shape', 'load-identity-mismatch',
    'selected-target-shape', 'selected-worker-family', 'selected-worker-identity', 'selected-worker-count', 'selected-worker-replaced',
    'selected-worker-not-ready', 'selected-worker-timeout', 'extension-identity-unavailable', 'denial-count-mismatch',
    'canary-destination', 'canary-worker-unavailable', 'canary-result', 'replacement-worker-not-ready',
    'worker-scalar-result', 'canary-overlap', 'canary-denial-unproven', 'canary-request-duplicate']);
export const isWorkerDiagnosticCode = code => workerFailureCodes.has(code);
export const safeWorkerFailureCode = error => error instanceof FundlessRefusal && workerFailureCodes.has(error.safeWorkerCode) ? error.safeWorkerCode : undefined;

export async function guardPublicWorkers(session, backend, extensionDirectory, onPhase = () => {}) {
  localEndpoint(backend, '/api/v1');
  if (!/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+\/extension$/.test(extensionDirectory ?? '')) throw new FundlessRefusal('Public-auth worker guard requires the exact new private extraction.');
  let failed = false, expectedId, denied = 0, preResume = 0, resumed = 0, lastReadyTarget, activeCanary, lastCanary;
  const resumeAcks = new Set(), canaryRequestIds = new Set(), networkRequestOwners = new Map();
  const bindings = new Map(), guarded = new Set(), attaching = new Map(), expectedDetaches = new Set();
  const failureWaiters = new Set();
  let identityReady;
  const identity = new Promise(resolve => { identityReady = resolve; });
  let firstFailure;
  const refuse = (cause, error, observation) => {
    failed = true;
    const label = workerFailureCodes.has(cause) ? cause : 'worker-attach-failure';
    const code = [-32601, -32602, -32000].includes(error?.safeProtocolCode) ? ` code ${error.safeProtocolCode}` : '';
    const detail = observation ? ` targetInfosPresent=${observation.targetInfosPresent} targetInfosArray=${observation.targetInfosArray} shapeValid=${observation.shapeValid} serviceWorkers=${observation.serviceWorkers} sharedWorkers=${observation.sharedWorkers} dedicatedWorkers=${observation.dedicatedWorkers} extensionOriginWorker=${observation.extensionOriginWorker}` : '';
    const state = ` bindings=${Math.min(999, bindings.size)} guarded=${Math.min(999, guarded.size)} attaching=${Math.min(999, attaching.size)} identityKnown=${!!expectedId}`;
    firstFailure ??= new FundlessRefusal(`Public-auth paused worker guard refused during ${label}${code}${detail}${state}; private details withheld.`);
    firstFailure.safeWorkerCode ??= label;
    identityReady();
    for (const reject of failureWaiters) reject(firstFailure);
    return firstFailure;
  };
  const bounded = async (start, deadline) => {
    if (failed) throw firstFailure;
    if (performance.now() >= deadline) throw refuse('selected-worker-timeout');
    let timer, rejectFailure;
    // Defer work until both prechecks and rejection observers are installed.
    const promise = Promise.resolve().then(() => {
      if (failed) throw firstFailure;
      if (performance.now() >= deadline) throw refuse('selected-worker-timeout');
      return start();
    });
    try {
      const result = await Promise.race([promise, new Promise((_, reject) => {
        rejectFailure = reject; failureWaiters.add(reject);
        timer = setTimeout(() => reject(refuse('selected-worker-timeout')), Math.max(0, deadline - performance.now()));
        if (failed) reject(firstFailure);
      })]);
      if (failed) throw firstFailure;
      if (performance.now() >= deadline) throw refuse('selected-worker-timeout');
      return result;
    } finally { clearTimeout(timer); failureWaiters.delete(rejectFailure); }
  };
  const send = async (method, params = {}, sessionId) => {
    if (failed) throw firstFailure;
    const phase = { 'Extensions.loadUnpacked': 'worker-load', 'Network.enable': 'worker-network-guard',
      'Fetch.enable': 'worker-fetch-guard', 'Runtime.runIfWaitingForDebugger': 'worker-resume-ack' }[method];
    if (phase) onPhase(phase);
    try { return await session.send(method, params, sessionId); }
    catch (error) { throw refuse(method, error); }
  };
  session.on('closed', () => { refuse('worker-transport-loss'); });
  session.on('Network.requestWillBeSent', ({ parentSessionId, requestId, request }) => {
    const proof = activeCanary;
    if (failed || !proof || parentSessionId !== proof.sessionId || !bindings.has(parentSessionId) ||
        typeof requestId !== 'string' || !requestId || request?.url !== proof.url || request?.method !== 'GET') return;
    const key = JSON.stringify([parentSessionId, requestId]);
    // Generation ownership prevents old or reused identifiers contaminating a later canary.
    if (networkRequestOwners.has(key) || networkRequestOwners.size >= 128) return;
    networkRequestOwners.set(key, proof); proof.networkRequestObserved = true;
  });
  session.on('Network.loadingFailed', ({ parentSessionId, requestId, canceled, blockedReason, corsErrorStatus }) => {
    const proof = activeCanary;
    if (failed || !proof || parentSessionId !== proof.sessionId || typeof requestId !== 'string' ||
        networkRequestOwners.get(JSON.stringify([parentSessionId, requestId])) !== proof || proof.networkLoadingFailed) return;
    proof.networkLoadingFailed = true; proof.networkCanceled = canceled === true;
    proof.networkBlockedReason = enumValue(blockedReason, blockedReasons);
    proof.networkCorsReason = enumValue(corsErrorStatus?.corsError, corsReasons);
  });
  session.on('Fetch.requestPaused', ({ parentSessionId, requestId, request }) => {
    if (failed) return;
    if (!bindings.has(parentSessionId) || typeof requestId !== 'string') { refuse('request-before-binding'); return; }
    const allowed = backendRequestAllowed(request?.url, request?.method, backend) ||
      (typeof request?.url === 'string' && expectedId && request.url.startsWith(`chrome-extension://${expectedId}/`) && request.method === 'GET');
    if (!allowed) denied = Math.min(999, denied + 1);
    const matched = activeCanary && parentSessionId === activeCanary.sessionId && request?.url === activeCanary.url && request?.method === 'GET' && !allowed ? activeCanary : undefined;
    if (matched) {
      const requestKey = JSON.stringify([parentSessionId, requestId]);
      if (canaryRequestIds.has(requestKey) || canaryRequestIds.size >= 128) { refuse('canary-request-duplicate'); return; }
      canaryRequestIds.add(requestKey); matched.requestIds.add(requestId);
      matched.paused = Math.min(999, matched.paused + 1);
      matched.dispatched = Math.min(999, matched.dispatched + 1);
    }
    const acknowledgement = send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', {
      requestId, ...(!allowed ? { errorReason: 'BlockedByClient' } : {}),
    }, parentSessionId).then(() => {
      if (matched && activeCanary === matched && matched.requestIds.has(requestId)) matched.acked = Math.min(999, matched.acked + 1);
    }).catch(error => { throw refuse('request-dispatch-failure', error); });
    if (matched) matched.pending.push(acknowledgement);
    void acknowledgement.catch(() => {});
  });
  session.on('Target.attachedToTarget', ({ sessionId, targetInfo, waitingForDebugger }) => {
    const promise = (async () => {
      // Already-running workers are not a startup containment proof. Never resume one.
      if (waitingForDebugger !== true) throw refuse('worker-not-paused');
      if (typeof sessionId !== 'string' || !sessionId || bindings.has(sessionId) || targetInfo?.type !== 'service_worker' ||
          typeof targetInfo.targetId !== 'string' || !targetInfo.targetId || attaching.has(targetInfo.targetId)) throw refuse('unexpected-worker');
      await identity;
      if (failed) throw firstFailure;
      if (targetInfo.url !== `chrome-extension://${expectedId}/background.js`) throw refuse('extension-identity');
      bindings.set(sessionId, { targetId: targetInfo.targetId, url: targetInfo.url });
      // Related workers are also held; this lane refuses any unexpected worker family.
      onPhase('worker-recursive-pause');
      await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: workerFilter }, sessionId);
      await send('Network.enable', {}, sessionId);
      await send('Network.setBlockedURLs', { urls: ['ws://*', 'wss://*'] }, sessionId);
      await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, sessionId);
      if (failed) throw firstFailure;
      guarded.add(targetInfo.targetId); preResume++;
      await send('Runtime.runIfWaitingForDebugger', {}, sessionId); resumed++; resumeAcks.add(targetInfo.targetId);
    })();
    attaching.set(targetInfo?.targetId, promise);
    void promise.catch(() => { refuse('worker-attach-failure'); });
  });
  session.on('Target.detachedFromTarget', ({ sessionId, targetId }) => {
    const binding = bindings.get(sessionId);
    if (!binding) { refuse('detach-before-binding'); return; }
    if (!expectedDetaches.delete(binding.targetId)) { refuse('selected-worker-detached'); return; }
    resumeAcks.delete(binding.targetId);
    guarded.delete(binding.targetId); bindings.delete(sessionId); attaching.delete(targetId ?? binding.targetId);
  });
  await send('Target.setDiscoverTargets', { discover: true });
  // The caller starts with no extension loaded. A pre-existing worker cannot be adopted.
  onPhase('worker-initial-snapshot');
  const initial = await send('Target.getTargets');
  const startup = workerStartupObservation(initial);
  if (!startup.shapeValid) throw refuse('initial-target-shape', undefined, startup);
  if (startup.serviceWorkers || startup.sharedWorkers || startup.dedicatedWorkers) throw refuse('pre-existing-worker', undefined, startup);
  onPhase('worker-pause-install');
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: workerFilter });
  const load = async () => {
    const loaded = await send('Extensions.loadUnpacked', { path: extensionDirectory });
    if (!/^[a-p]{32}$/.test(loaded?.id ?? '')) throw refuse('load-result-shape');
    if (expectedId && expectedId !== loaded.id) throw refuse('load-identity-mismatch');
    expectedId = loaded.id; identityReady();
  };
  await load();
  const ready = async () => {
    // One monotonic deadline covers target arrival, paused attachment, every setup
    // command and resume acknowledgement. A listed target is never itself authority.
    const deadline = performance.now() + readinessTimeoutMs;
    let selectedTarget;
    while (true) {
      if (failed) throw firstFailure;
      const snapshot = await bounded(() => send('Target.getTargets'), deadline);
      const observation = workerStartupObservation(snapshot);
      if (!observation.shapeValid) throw refuse('selected-target-shape', undefined, observation);
      const workers = snapshot.targetInfos.filter(target => workerTypes.includes(target.type));
      if (workers.some(target => target.type !== 'service_worker')) throw refuse('selected-worker-family');
      if (workers.some(target => !expectedId || target.url !== `chrome-extension://${expectedId}/background.js`)) throw refuse('selected-worker-identity');
      if (workers.length > 1) throw refuse('selected-worker-count');
      const target = workers[0];
      if (selectedTarget && target?.targetId !== selectedTarget) throw refuse('selected-worker-replaced');
      if (target) {
        selectedTarget = target.targetId;
        if ([...attaching.keys()].some(targetId => targetId !== selectedTarget && !expectedDetaches.has(targetId))) throw refuse('selected-worker-replaced');
        const installation = attaching.get(selectedTarget);
        if (installation) {
          await bounded(() => installation, deadline);
          if (failed) throw firstFailure;
          // Re-read after the exact paused-attach promise and resume ack. If the
          // target changed while commands were pending, no prior proof is reused.
          const final = await bounded(() => send('Target.getTargets'), deadline);
          if (failed) throw firstFailure;
          const finalObservation = workerStartupObservation(final);
          if (!finalObservation.shapeValid) throw refuse('selected-target-shape', undefined, finalObservation);
          const current = final.targetInfos.filter(info => workerTypes.includes(info.type));
          if (current.length !== 1 || current[0].targetId !== selectedTarget || current[0].type !== 'service_worker' ||
              current[0].url !== `chrome-extension://${expectedId}/background.js`) throw refuse('selected-worker-replaced');
          if (!guarded.has(selectedTarget) || ![...bindings.values()].some(binding => binding.targetId === selectedTarget) ||
              preResume === 0 || preResume !== resumed) throw refuse('selected-worker-not-ready');
          try { session.assertSafe(); } catch { throw refuse('worker-transport-loss'); }
          if (failed) throw firstFailure;
          if (performance.now() >= deadline) throw refuse('selected-worker-timeout');
          lastReadyTarget = selectedTarget;
          return { workersGuarded: true, preResumeBoundary: true };
        }
      }
      // The target may be listed before the paused-attach event is delivered. Wait
      // boundedly for that exact identity; never attach or resume it from this loop.
      await bounded(() => new Promise(resolve => setTimeout(resolve, 20)), deadline);
    }
  };
  const currentWorker = () => [...bindings.entries()].find(([, binding]) => binding.targetId === lastReadyTarget && guarded.has(binding.targetId) && resumeAcks.has(binding.targetId));
  const blockedFetchCanary = async (url, expression) => {
    await ready();
    const current = currentWorker();
    if (!current) throw refuse('canary-worker-unavailable');
    if (activeCanary) throw refuse('canary-overlap');
    const proof = { sessionId: current[0], url, paused: 0, dispatched: 0, acked: 0, pending: [], requestIds: new Set() };
    activeCanary = proof;
    try {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, current[0]);
      const value = result?.result?.value;
      if (result?.exceptionDetails || !value || Array.isArray(value) ||
          Object.keys(value).sort().join(',') !== [...fetchBooleans, 'rejectionName'].sort().join(',') ||
          !fetchBooleans.every(key => typeof value[key] === 'boolean') || !rejectionNames.has(value.rejectionName)) throw refuse('canary-result');
      proof.evaluation = value;
      if (!fetchBooleans.every(key => value[key]) || value.rejectionName === 'NONE') throw refuse('canary-result');
      await Promise.all(proof.pending);
      if (failed) throw firstFailure;
      if (proof.paused !== 1 || proof.dispatched !== 1 || proof.acked !== 1 || !currentWorker() || currentWorker()[0] !== proof.sessionId) throw refuse('canary-denial-unproven');
      return true;
    } finally { lastCanary = proof; activeCanary = undefined; }
  };
  return {
    ready,
    async scalarExecution() {
      await ready();
      const current = currentWorker();
      if (!current) throw refuse('canary-worker-unavailable');
      const result = await send('Runtime.evaluate', { expression: 'true', awaitPromise: false, returnByValue: true }, current[0]);
      if (result?.exceptionDetails || result?.result?.value !== true) throw refuse('worker-scalar-result');
      if (failed) throw firstFailure;
      return true;
    },
    diagnostics() {
      const proof = activeCanary ?? lastCanary;
      return { canaryPaused: proof?.paused ?? 0, canaryDenyDispatched: proof?.dispatched ?? 0, canaryDenyAcked: proof?.acked ?? 0,
        fetchStartObserved: (proof?.paused ?? 0) > 0, fetch: projectCanaryFetchObservation({ ...proof?.evaluation,
          networkRequestObserved: proof?.networkRequestObserved, networkLoadingFailed: proof?.networkLoadingFailed, networkCanceled: proof?.networkCanceled,
          networkBlockedReason: proof?.networkBlockedReason, networkCorsReason: proof?.networkCorsReason }), selectedResumeAckReturned: resumeAcks.has(lastReadyTarget), currentBindingKnown: !!currentWorker() };
    },
    extensionId() { if (failed || !expectedId) throw refuse('extension-identity-unavailable'); return expectedId; },
    assertSafe(expectedDenials = 0) { try { session.assertSafe(); } catch { throw refuse('worker-transport-loss'); } if (failed) throw firstFailure; if (denied !== expectedDenials) throw refuse('denial-count-mismatch'); },
    summary() { return { workersGuarded: !failed && guarded.size > 0, deniedRequests: denied, guardedBeforeResume: preResume, resumedWorkers: resumed }; },
    async denyCanary(url) {
      if (url !== PUBLIC_AUTH.origin + '/health/ready' && !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}\/worker-canary$/.test(url)) throw refuse('canary-destination');
      const expression = fetchExpression(url);
      return blockedFetchCanary(url, expression);
    },
    async denyWebsocketCanary(url) {
      const destination = /^wss?:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/worker-canary$/.exec(url);
      if (!destination || Number(destination[1]) < 1024 || Number(destination[1]) > 65535) throw refuse('canary-destination');
      await ready();
      const current = currentWorker();
      if (!current) throw refuse('canary-worker-unavailable');
      const expression = `new Promise(resolve=>{let done=false;const socket=new WebSocket(${JSON.stringify(url)});const end=value=>{if(done)return;done=true;clearTimeout(timer);socket.close();resolve(value);};const timer=setTimeout(()=>end(false),${CANARY_ABORT_MS});socket.onopen=()=>end(false);socket.onerror=()=>end(true);})`;
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, current[0]);
      if (result?.result?.value !== true) throw refuse('canary-result');
      return true;
    },
    async denyOwnedRedirectCanary(url) {
      if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}\/worker-canary$/.test(url)) throw refuse('canary-destination');
      const expression = fetchExpression(backend + '/auth/me');
      return blockedFetchCanary(url, expression);
    },
    // Used only by the source-owned local prewallet qualification, never by public auth.
    async reloadBeforeWalletQualification() {
      await ready();
      const previous = new Set(guarded);
      for (const targetId of previous) expectedDetaches.add(targetId);
      await send('Extensions.uninstall', { id: expectedId });
      await load(); await ready();
      if ([...guarded].some(target => previous.has(target)) || preResume < 2) throw refuse('replacement-worker-not-ready');
      return { replacementWorkerGuarded: true };
    },
    close: () => { session.close(); },
  };
}
