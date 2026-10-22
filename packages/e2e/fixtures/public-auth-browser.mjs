/** Newly owned browser only. The sole guard exists before the released extension is loaded. */
import { createConnection } from 'node:net';
import { Server } from 'node:http';
import { existsSync, mkdirSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { connectOwnedDebugger, spawnOwnedDebugger } from './public-auth-cdp.mjs';
import { guardPublicWorkers, safeWorkerFailureCode } from './public-auth-workers.mjs';
import { FundlessRefusal } from './fundless-error.mjs';
import { localEndpoint } from './fundless-release.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const refusal = () => new FundlessRefusal('Owned public-auth browser startup or cleanup refused; private details withheld.');
async function listenerAbsent(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
    socket.once('connect', () => { socket.destroy(); resolve(false); });
    socket.once('error', error => resolve(error.code === 'ECONNREFUSED'));
  });
}

/** No extension directory reaches Chromium startup. The paused guard owns the sole load. */
export function publicBrowserArguments({ profile, debugPort, proxy }) {
  if (!/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+\/profile$/.test(profile) ||
      !Number.isInteger(debugPort) || debugPort < 1024 || debugPort > 65535) throw refusal();
  if (proxy !== undefined) localEndpoint(proxy, '');
  const httpProxy = proxy ?? 'direct://';
  const proxyMap = `http=${httpProxy};https=${httpProxy};socks=socks5://127.0.0.1:9`;
  return [
    '--headless=new', '--no-sandbox', '--no-first-run', '--use-mock-keychain', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-extensions-with-background-pages', '--disable-component-update', '--disable-sync', '--disable-breakpad', '--disable-crash-reporter', '--disable-logging', '--disable-quic',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`, '--enable-unsafe-extension-debugging',
    `--proxy-server=${proxyMap}`, '--proxy-bypass-list=<-loopback>', 'about:blank',
  ];
}

/** Graceful close is bounded; guard and owned-child cleanup always run. */
export async function closeOwnedPublicBrowserResources({ browser, guard, pageTransport, child, debugPort, onPhase = () => {} }) {
  let closeFailure, cleanupUnknown, timer, expired = false;
  const note = phase => { try { onPhase(phase); } catch { closeFailure ??= 'checkpoint-write-refused'; } };
  try {
    if (browser) {
      note('browser-close');
      try {
        await Promise.race([Promise.resolve().then(() => browser.close()), new Promise((_, reject) => {
          timer = setTimeout(() => { expired = true; reject(refusal()); }, 3000);
        })]);
      } catch { closeFailure ??= expired ? 'browser-close-timeout' : 'browser-close-rejected'; }
      finally { clearTimeout(timer); }
    }
  } finally {
    note('guard-close');
    try { guard?.close(); } catch { closeFailure ??= 'guard-close-refused'; }
    try { pageTransport?.close(); } catch { closeFailure ??= 'page-close-refused'; }
    note('child-cleanup');
    try {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        for (let wait = 0; wait < 50 && child.exitCode === null && child.signalCode === null; wait++) await pause(50);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        for (let wait = 0; wait < 50 && child.exitCode === null && child.signalCode === null; wait++) await pause(50);
      }
      if (child.pid && child.exitCode === null && child.signalCode === null) cleanupUnknown = 'owned-child-still-running';
    } catch { cleanupUnknown = 'owned-child-termination-refused'; }
    note('debugger-listener-close-proof');
    if (!await listenerAbsent(debugPort)) cleanupUnknown ??= 'debugger-listener-closure-unproven';
  }
  const recordCleanup = status => {
    try { onPhase.cleanup?.(status); } catch { closeFailure ??= 'checkpoint-write-refused'; }
    if (cleanupUnknown || closeFailure) try { onPhase.failure?.('cleanup', 'LOCAL_CLEANUP_REFUSED'); } catch { /* Retain actual cleanup ownership regardless of diagnostics. */ }
  };
  if (cleanupUnknown) { recordCleanup('browser-owned-processes-unknown'); const error = new FundlessRefusal(`Owned public-auth cleanup refused: ${cleanupUnknown}; fixture custody retained.`); error.ownedProcessesRemaining = true; throw error; }
  if (closeFailure) { recordCleanup('browser-close-failed-processes-stopped'); throw new FundlessRefusal(`Owned public-auth resource close refused: ${closeFailure}; owned process cleanup completed.`); }
  recordCleanup('browser-resources-closed');
  if (closeFailure) throw new FundlessRefusal('Owned public-auth diagnostic cleanup record refused; owned process cleanup completed.');
}

function assertLocalControl(control) {
  if (!control) return;
  const unexpectedCauses = { HTTP: 'unexpected-http-request', UPGRADE: 'unexpected-upgrade', CONNECT: 'unexpected-connect' };
  const unexpectedCause = Object.hasOwn(unexpectedCauses, control.firstUnexpectedKind) ? unexpectedCauses[control.firstUnexpectedKind] : 'unexpected-kind-unknown';
  const cause = control.baseline > 1 ? 'extra-baseline-request' : control.unexpected ? unexpectedCause :
    control.hits ? 'worker-canary-reached-listener' : control.failed ? 'request-custody-revoked' : control.baseline !== 1 ? 'baseline-absent' : undefined;
  if (cause) throw new FundlessRefusal(`Owned-local Chrome navigation refused: ${cause}; private details withheld.`);
}

const launchKeys = ['root', 'executablePath', 'debugPort', 'backend', 'proxy', 'onPhase'];
export function launchGuardedPublicRelease(options) {
  if (!options || Object.keys(options).some(key => !launchKeys.includes(key))) throw refusal();
  return launchGuardedRelease(options);
}

/** Fixed owned-local control only. No callback or arbitrary canary URL is accepted. */
export async function launchGuardedLocalWorkerQualification(options) {
  if (!options || Object.keys(options).some(key => ![...launchKeys, 'ownedListener', 'ownedListenerPort'].includes(key))) throw refusal();
  const { ownedListener, ownedListenerPort, ...launch } = options;
  if (launch.proxy !== undefined || !(ownedListener instanceof Server) || !ownedListener.listening ||
      !Number.isInteger(ownedListenerPort) || ownedListenerPort < 1024 || ownedListenerPort > 65535) throw refusal();
  const address = ownedListener.address();
  if (!address || typeof address !== 'object' || address.address !== '127.0.0.1' || address.port !== ownedListenerPort) throw refusal();
  const control = { url: `http://127.0.0.1:${ownedListenerPort}/worker-canary`,
    baselineUrl: `http://127.0.0.1:${ownedListenerPort}/worker-page-baseline`, baseline: 0, unexpected: 0, hits: 0, firstUnexpectedKind: 'NONE' };
  const revoke = () => {
    // Private, sticky revocation only. No request field or transport error is emitted.
    const first = !control.failed; control.failed = true;
    try { if (first) control.abort?.(); } catch { /* Counter state still refuses at every admission. */ }
  };
  const count = request => {
    if (request.method === 'GET' && request.url === '/worker-page-baseline') control.baseline = Math.min(999, control.baseline + 1);
    else if (request.method === 'GET' && request.url === '/worker-canary') control.hits = Math.min(999, control.hits + 1);
    else {
      if (control.firstUnexpectedKind === 'NONE') control.firstUnexpectedKind = 'HTTP';
      control.unexpected = Math.min(999, control.unexpected + 1);
    }
    if (control.baseline > 1 || control.unexpected || control.hits) revoke();
  };
  // Upgrade and CONNECT bypass HTTP's request event and can never prove the baseline.
  const unexpectedTransport = kind => (_request, socket) => {
    if (control.firstUnexpectedKind === 'NONE') control.firstUnexpectedKind = kind;
    control.unexpected = Math.min(999, control.unexpected + 1); revoke();
    try { socket.destroy(); } catch { /* Refusal remains latched; owned closure still runs. */ }
  };
  const unexpectedUpgrade = unexpectedTransport('UPGRADE'), unexpectedConnect = unexpectedTransport('CONNECT');
  const stopObservation = () => {
    ownedListener.removeListener('request', count);
    ownedListener.removeListener('upgrade', unexpectedUpgrade);
    ownedListener.removeListener('connect', unexpectedConnect);
  };
  ownedListener.on('request', count);
  ownedListener.on('upgrade', unexpectedUpgrade);
  ownedListener.on('connect', unexpectedConnect);
  try {
    const controller = await launchGuardedRelease(launch, control);
    return { ...controller, close: async () => {
      try {
        // Cleanup failure/unknown wins. A successful drain still cannot erase a
        // forbidden event observed during the asynchronous close interval.
        const result = await controller.close();
        assertLocalControl(control);
        return result;
      }
      finally { stopObservation(); }
    } };
  } catch (error) { stopObservation(); throw error; }
}

async function launchGuardedRelease({ root, executablePath, debugPort, backend, proxy, onPhase = () => {} }, localControl) {
  const profile = join(root, 'profile');
  if (!/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+$/.test(root) || realpathSync(root) !== root ||
      lstatSync(root).uid !== process.getuid?.() || (lstatSync(root).mode & 0o077) || existsSync(profile) ||
      !Number.isInteger(debugPort) || debugPort < 1024 || debugPort > 65535) throw refusal();
  localEndpoint(backend, '/api/v1'); if (proxy) localEndpoint(proxy, '');
  mkdirSync(profile, { mode: 0o700 });
  onPhase('browser-spawn');
  const args = publicBrowserArguments({ profile, debugPort, proxy });
  if (localControl) {
    if (args.at(-1) !== 'about:blank') throw refusal();
    // Only this private local branch changes the final startup page, never a switch.
    args[args.length - 1] = localControl.baselineUrl;
  }
  const { child, ownership } = spawnOwnedDebugger({ executablePath, profile, port: debugPort,
    args,
    env: { HOME: root, TMPDIR: root, MAC_CHROMIUM_TMPDIR: root, PATH: '/usr/bin:/bin:/opt/homebrew/bin', LANG: 'C', LC_ALL: 'C' } });
  let spawnFailed = false, spawnCode, browser, debuggerControl, guard, pageTransport, startupCause, closing;
  child.once('error', error => { spawnFailed = true; spawnCode = ['ENOENT', 'EACCES', 'EAGAIN'].includes(error.code) ? error.code : 'unclassified'; });
  const close = () => closing ??= closeOwnedPublicBrowserResources({ browser, guard: guard ?? debuggerControl?.guard, pageTransport, child, debugPort, onPhase });
  try {
    onPhase('debugger-admission');
    for (let wait = 0; wait < 100; wait++) {
      if (spawnFailed) throw new FundlessRefusal(`Owned browser process could not start (${spawnCode}); output withheld.`);
      if (child.exitCode !== null || child.signalCode !== null) throw new FundlessRefusal('Owned browser process exited before debugger admission; output withheld.');
      try { debuggerControl = await connectOwnedDebugger({ profile, ownership, port: debugPort }); break; }
      catch (error) { startupCause = error instanceof FundlessRefusal ? error : refusal(); await pause(50); }
    }
    if (!debuggerControl) throw startupCause ?? refusal();
    if (localControl) {
      localControl.abort = () => debuggerControl.guard.close();
      if (localControl.failed) localControl.abort();
      onPhase('owned-chrome-navigation-baseline');
      const deadline = performance.now() + 2000;
      while (!localControl.baseline && !localControl.failed && performance.now() < deadline) await pause(20);
      if (performance.now() >= deadline) throw new FundlessRefusal('Owned-local Chrome navigation baseline timed out; request receipt absent.');
      assertLocalControl(localControl); debuggerControl.assertOwner();
      onPhase.milestone?.('chromeNavigationBaselineReturned');
    }
    onPhase('worker-guard-start');
    guard = await guardPublicWorkers(debuggerControl.guard, backend, join(root, 'extension'), onPhase);
    onPhase('worker-ready');
    await guard.ready();
    onPhase.milestone?.('workerReadyReturned');
    onPhase('worker-scalar-before-page');
    await guard.scalarExecution();
    onPhase.milestone?.('scalarBeforePageReturned');
    if (localControl) {
      onPhase('owned-worker-canary-before-page');
      await guard.denyCanary(localControl.url);
      assertLocalControl(localControl);
      onPhase.milestone?.('prePageCanaryReturned');
    }
    // Playwright gets only filtered page/iframe authority. It cannot resume startup or restarted workers.
    onPhase('page-transport-admission');
    pageTransport = await debuggerControl.pageTransport();
    onPhase('page-connect');
    browser = await chromium.connectOverCDP(pageTransport, { noDefaults: true, timeout: 15000 });
    onPhase.milestone?.('pageConnectReturned');
    onPhase('worker-scalar-after-page');
    await guard.scalarExecution();
    onPhase.milestone?.('scalarAfterPageReturned');
    onPhase('page-context-admission');
    const context = browser.contexts()[0];
    if (!context) throw refusal();
    assertLocalControl(localControl);
    return { context, guard, close, ...(localControl ? { prePageCanaryDenied: true, chromeNavigationBaseline: true } : {}),
      diagnostics: () => ({ cdp: debuggerControl.guard.diagnostics(), page: pageTransport.diagnostics(), worker: guard.diagnostics() }),
      assertOwner() { assertLocalControl(localControl); debuggerControl.assertOwner(); debuggerControl.guard.assertSafe(); pageTransport.assertSafe(); },
      pageOnlyNegativeTransport: () => debuggerControl.pageTransport(),
    };
  } catch (error) {
    try { onPhase.failure?.('browser', safeWorkerFailureCode(error) ?? 'BROWSER_STARTUP_REFUSED', { cdp: debuggerControl?.guard.diagnostics(), page: pageTransport?.diagnostics(), worker: guard?.diagnostics() }); } catch { /* Diagnostic failure never skips owned cleanup. */ }
    try { await close(); } catch (cleanup) { throw cleanup; }
    if (error instanceof FundlessRefusal) throw error;
    throw refusal();
  }
}
