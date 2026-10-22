/** Owned-local prewallet compatibility proof only. No public proxy, DNS or target exists. */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { assertFundlessEnvironment, RELEASE, proveRelease } from '../fixtures/fundless-release.mjs';
import { assertPrivateCapture } from '../capture-policy.mjs';
import { availablePort, assertSandboxInheritance, privateCommand, proveSandbox, sandboxProfile } from '../fixtures/fundless-sandbox.mjs';
import { FundlessRefusal, privateFailureReason } from '../fixtures/fundless-error.mjs';
import { safeWorkerFailureCode } from '../fixtures/public-auth-workers.mjs';
import { localProgress, progressAfterOwnedDrain } from '../fixtures/public-auth-progress.mjs';
import { launchGuardedLocalWorkerQualification } from '../fixtures/public-auth-browser.mjs';
import { ownedWorkerWebsocketProof, respondOwnedWorkerRequest } from '../fixtures/public-auth-worker-listener.mjs';

const SELF = fileURLToPath(import.meta.url);
const refuse = cause => { throw new FundlessRefusal(cause); };

async function contained(root) {
  if (!/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+$/.test(root) || realpathSync(root) !== root ||
      lstatSync(root).uid !== process.getuid?.() || (lstatSync(root).mode & 0o077) !== 0) refuse('Owned-local worker fixture custody refused.');
  const phase = localProgress(root);
  const state = JSON.parse(readFileSync(join(root, 'worker-state.json'), 'utf8'));
  phase('native-inheritance');
  await assertSandboxInheritance(state.backendPort, state.forbiddenPort, join(root, 'native-inherited-failure.json'));
  const { proveBuild } = await import('../fixtures/E-swaps-build.mjs');
  phase('released-artifact');
  proveBuild({ distDir: join(root, 'extension'), zipPath: join(root, 'release.zip'), expectZipSha256: RELEASE.zipSha256 });
  let hits = 0, upgrades = 0, redirects = 0, baselineRequests = 0, unexpectedRequests = 0, controller, websocketObservation;
  const redirect = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/api/v1/auth/me') { redirects++; response.writeHead(302, { Location: `http://127.0.0.1:${state.listenerPort}/worker-canary` }); }
    else response.writeHead(503);
    response.end();
  });
  const listener = createServer((request, response) => {
    const kind = respondOwnedWorkerRequest(request, response);
    if (kind === 'baseline') baselineRequests++;
    else if (kind === 'worker') hits++;
    else unexpectedRequests++;
  });
  listener.on('upgrade', (_request, socket) => { upgrades++; socket.destroy(); });
  try {
    phase('owned-listener-start');
    await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(state.listenerPort, '127.0.0.1', resolve); });
    await new Promise((resolve, reject) => { redirect.once('error', reject); redirect.listen(state.backendPort, '127.0.0.1', resolve); });
    const url = `http://127.0.0.1:${state.listenerPort}/worker-canary`;
    // This proves Node listener reachability only. The separate Chrome navigation
    // control does not establish worker subresource reachability or interception.
    phase('owned-listener-baseline');
    const baseline = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!baseline.ok || hits !== 1 || baselineRequests !== 0 || unexpectedRequests !== 0) refuse('Owned-local worker listener baseline refused.');
    hits = 0;
    phase('browser-spawn');
    controller = await launchGuardedLocalWorkerQualification({ root, executablePath: state.chromium, debugPort: state.debugPort,
      backend: `http://127.0.0.1:${state.backendPort}/api/v1`, ownedListener: listener, ownedListenerPort: state.listenerPort, onPhase: phase });
    const guard = controller.guard;
    phase('owned-worker-canary');
    await guard.denyCanary(url);
    await new Promise(resolve => setTimeout(resolve, 250));
    guard.assertSafe(2); controller.assertOwner();
    if (hits !== 0 || unexpectedRequests !== 0 || baselineRequests !== 1) refuse('Pinned Chromium worker request escaped its pre-request guard.');
    phase('owned-worker-replacement');
    await guard.reloadBeforeWalletQualification();
    await guard.denyCanary(url); guard.assertSafe(3); controller.assertOwner();
    if (hits !== 0 || unexpectedRequests !== 0 || baselineRequests !== 1) refuse('Replacement worker request escaped its pre-request guard.');
    phase('owned-worker-websocket-canary');
    websocketObservation = ownedWorkerWebsocketProof(listener, state.listenerPort);
    const websocketProof = await websocketObservation.run(guard, controller);
    phase('owned-worker-redirect-canary');
    await guard.denyOwnedRedirectCanary(url); guard.assertSafe(4);
    if (hits !== 0 || upgrades !== 0 || redirects !== 1 || unexpectedRequests !== 0 || baselineRequests !== 1) refuse('Worker WebSocket or redirect containment is unproven.');
    phase('secondary-debugger-negative');
    const pageOnly = await controller.pageOnlyNegativeTransport();
    pageOnly.send({ id: 1, method: 'Runtime.runIfWaitingForDebugger', params: {}, sessionId: 'unbound-qualification-session' });
    let secondClientClosed = false;
    try { pageOnly.assertSafe(); } catch { secondClientClosed = true; }
    if (!secondClientClosed) refuse('Secondary debugger acquired unknown-session resume authority.');
    const workerProof = guard.summary();
    phase('worker-transport-loss-negative');
    guard.close();
    let lossClosed = false;
    try { guard.assertSafe(4); } catch { lossClosed = true; }
    if (!lossClosed) refuse('Worker debugger loss was not closed.');
    if (hits !== 0 || upgrades !== 0 || redirects !== 1 || unexpectedRequests !== 0 || baselineRequests !== 1) refuse('Owned-local final listener evidence changed.');
    writeFileSync(join(root, 'worker-proof.json'), JSON.stringify({ exactReleaseLoaded: true, nativeInherited: true,
      workerGuardInstalled: true, ownedListenerBaseline: true, chromeNavigationBaseline: controller.chromeNavigationBaseline === true, baselineRequests, unexpectedRequests, prePageCanaryDenied: controller.prePageCanaryDenied === true, workerCanaryDenied: true, ownedListenerHits: hits,
      replacementWorkerGuarded: true, websocketCanaryDenied: true, secureWebsocketCanaryDenied: true, websocketProof, redirectCanaryDenied: true, secondClientUnknownResumeClosed: secondClientClosed, workerTransportLossClosed: lossClosed, workerProof,
      walletGenerated: false, publicProxyOpened: false, publicRequestsPerformed: false }), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    try { phase.failure('qualifier', safeWorkerFailureCode(error) ?? 'QUALIFIER_STAGE_REFUSED', controller?.diagnostics()); } catch { /* Preserve the original failure and always close owned resources. */ }
    throw error;
  } finally {
    let checkpointFailed = false;
    try { phase('local-listener-close'); } catch { checkpointFailed = true; }
    const cleanup = await Promise.allSettled([
      controller?.close(),
      ...[listener, redirect].filter(server => server.listening).map(server => { server.closeAllConnections(); return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }),
    ]);
    try {
      const failed = cleanup.find(item => item.status === 'rejected');
      if (failed) throw failed.reason;
      if (checkpointFailed) refuse('Owned-local cleanup checkpoint refused; local resource closure completed.');
      websocketObservation?.assertSafe();
    } finally { websocketObservation?.stop(); }
  }
}

async function main() {
  const [mode, selected] = process.argv.slice(2);
  if (process.argv.length !== 4 || !['--check-owned-worker', '--contained'].includes(mode)) refuse('Use the explicit owned-local worker qualification entry.');
  assertPrivateCapture();
  if (mode === '--contained') {
    try { await contained(selected); }
    catch (error) { writeFileSync(join(selected, 'worker-failure.json'), JSON.stringify({ cause: privateFailureReason(error) }), { flag: 'wx', mode: 0o600 }); throw error; }
    return;
  }
  assertFundlessEnvironment();
  if (process.platform !== 'darwin') refuse('Owned-local worker qualification requires the reviewed Mac native boundary.');
  const root = mkdtempSync('/private/tmp/smirk-fundless-');
  let primary, result, cleaned = false;
  try {
    const artifact = proveRelease(selected, join(root, 'extension'));
    copyFileSync(selected, join(root, 'release.zip'));
    const browser = chromium.executablePath();
    if (!existsSync(browser)) refuse('Pinned cached Chromium is unavailable.');
    mkdirSync(join(root, 'socket'), { mode: 0o700 });
    const ports = [];
    while (ports.length < 4) { const port = await availablePort(); if (!ports.includes(port)) ports.push(port); }
    const [backendPort, listenerPort, debugPort, forbiddenPort] = ports;
    const network = await proveSandbox({ ports: [backendPort, listenerPort, debugPort], socketDir: join(root, 'socket'), forbiddenPort });
    writeFileSync(join(root, 'worker-state.json'), JSON.stringify({ backendPort, listenerPort, debugPort, forbiddenPort, chromium: browser }), { flag: 'wx', mode: 0o600 });
    try {
      await privateCommand('/usr/bin/sandbox-exec', ['-p', sandboxProfile([backendPort, listenerPort, debugPort], join(root, 'socket')),
        process.execPath, SELF, '--contained', root], {
        timeout: 60000, diagnose: true, label: 'sandbox-runtime', env: { HOME: root, TMPDIR: root,
          MAC_CHROMIUM_TMPDIR: root, PATH: '/usr/bin:/bin:/opt/homebrew/bin', PLAYWRIGHT_NO_COPY_PROMPT: '1' },
      });
    } catch (error) {
      // privateCommand returns only after its owned-process drain, or marks cleanup unknown.
      // This is the last observed checkpoint, never an inferred cause or success receipt.
      const progress = progressAfterOwnedDrain(root, error);
      const cause = !error.ownedProcessesRemaining && existsSync(join(root, 'worker-failure.json'))
        ? JSON.parse(readFileSync(join(root, 'worker-failure.json'), 'utf8')).cause : privateFailureReason(error);
      const failure = new FundlessRefusal(`${cause} ${progress}.`);
      if (error.ownedProcessesRemaining) failure.ownedProcessesRemaining = true;
      throw failure;
    }
    result = { status: 'passed', scope: 'owned-local-prewallet-worker-control-only', release: RELEASE, artifact, network,
      browserSha256: createHash('sha256').update(readFileSync(browser)).digest('hex'),
      runtime: JSON.parse(readFileSync(join(root, 'worker-proof.json'), 'utf8')) };
  } catch (error) { primary = error; }
  finally {
    if (!primary?.ownedProcessesRemaining) { rmSync(root, { recursive: true, force: true }); cleaned = true; }
  }
  if (primary) refuse(`${privateFailureReason(primary)} Owned local cleanup ${cleaned ? 'completed; fixture removed' : 'unknown; fixture retained'}.`);
  if (!cleaned) refuse('Owned-local fixture cleanup is unknown.');
  console.log(JSON.stringify({ ...result, ownedLocalCleanup: true }));
}
main().catch(error => { console.error(privateFailureReason(error)); process.exitCode = 1; });
