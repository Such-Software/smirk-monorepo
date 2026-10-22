import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { availablePort, privateCommand, sandboxProfile } from './fundless-sandbox.mjs';
import { mkdirSync } from 'node:fs';
import fs from 'node:fs';
import { localProgress, progressAfterOwnedDrain, readLocalProgress } from './public-auth-progress.mjs';

test('timeout checkpoint projection contains only admitted phases and bounded sequence', { skip: process.platform !== 'darwin' }, () => {
  const root = mkdtempSync('/private/tmp/smirk-fundless-');
  try {
    const progress = localProgress(root);
    progress('worker-ready');
    assert.ok(readLocalProgress(root).includes('worker-ready'));
    const secret = 'private-phase-canary';
    assert.throws(() => progress(secret));
    writeFileSync(join(root, 'worker-progress.json'), JSON.stringify({ schema: 'owned-local-worker-progress-v1', phase: secret, sequence: 1 }), { mode: 0o600 });
    assert.equal(readLocalProgress(root).includes(secret), false);
    assert.equal(readLocalProgress(root), 'lastObservedPhase=unknown');
    writeFileSync(join(root, 'worker-progress.json'), JSON.stringify({ schema: 'owned-local-worker-progress-v1', phase: 'worker-ready', sequence: 513, extra: secret }));
    assert.equal(readLocalProgress(root), 'lastObservedPhase=unknown');
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('owned subprocess timeout retains a finite checkpoint after verified child cleanup', { skip: process.platform !== 'darwin' }, async () => {
  const root = mkdtempSync('/private/tmp/smirk-fundless-');
  mkdirSync(join(root, 'socket'), { mode: 0o700 });
  let cleanupKnown = true;
  try {
    const port = await availablePort();
    await assert.rejects(privateCommand('/usr/bin/sandbox-exec', ['-p', sandboxProfile([port], join(root, 'socket')),
      process.execPath, '--input-type=module', '-e', "const {localProgress}=await import(process.env.PROGRESS_MODULE);localProgress(process.env.FIXTURE_ROOT)('worker-ready');setInterval(()=>{},1000);"],
      { timeout: 1000, env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin:/opt/homebrew/bin',
        PROGRESS_MODULE: new URL('./public-auth-progress.mjs', import.meta.url).href, FIXTURE_ROOT: root } }),
      error => { cleanupKnown = !error.ownedProcessesRemaining; return cleanupKnown && error.message.includes('timed out'); });
    assert.equal(readLocalProgress(root).includes('lastObservedPhase=worker-ready'), true);
  } finally { if (cleanupKnown) rmSync(root, { recursive: true, force: true }); }
});


test('unknown owned drain performs no checkpoint filesystem inspection', t => {
  let reads = 0;
  t.mock.method(fs, 'lstatSync', () => { reads++; throw new Error('synthetic-private-checkpoint-unavailable'); });
  const root = '/private/tmp/smirk-fundless-unknown';
  assert.equal(progressAfterOwnedDrain(root, { ownedProcessesRemaining: true }), 'lastObservedPhase=unknown');
  assert.equal(reads, 0);
  // Positive control proves that a drained path actually reaches the same reader.
  assert.equal(progressAfterOwnedDrain(root, {}), 'lastObservedPhase=unknown');
  assert.ok(reads > 0);
});


test('first caught failure context survives cleanup and projects only fixed codes and capped counters', { skip: process.platform !== 'darwin' }, () => {
  const root = mkdtempSync('/private/tmp/smirk-fundless-');
  try {
    const progress = localProgress(root), privateCanary = 'private-protocol-payload-canary';
    progress('page-connect'); progress.milestone('workerReadyReturned'); progress.milestone('prePageCanaryReturned'); progress.milestone('chromeNavigationBaselineReturned');
    progress.failure('browser', 'BROWSER_STARTUP_REFUSED', {
      cdp: { firstCode: 'CDP_RESPONSE_BINDING', sent: 10000, received: 2, events: 3, raw: privateCanary },
      page: { firstCode: 'PAGE_COMMAND_POLICY', sent: 5, events: 6, browserCloseForwarded: false, url: privateCanary },
      worker: { canaryPaused: 1, canaryDenyDispatched: 1, canaryDenyAcked: 0, fetchStartObserved: true, selectedResumeAckReturned: true, currentBindingKnown: true, raw: privateCanary,
        fetch: { fetchAvailable: true, timeoutAvailable: true, signalBuilt: true, fetchCallReturned: true, fetchRejected: true,
          rejectionName: 'TypeError', networkRequestObserved: true, networkLoadingFailed: true, networkCanceled: false,
          networkBlockedReason: 'inspector', networkCorsReason: privateCanary, errorText: privateCanary, failedParameter: privateCanary } },
    });
    progress('guard-close'); progress.cleanup('browser-resources-closed');
    progress.failure('cleanup', 'LOCAL_CLEANUP_REFUSED');
    const receipt = readLocalProgress(root);
    assert.equal(receipt.includes('firstFailurePhase=page-connect'), true);
    assert.equal(receipt.includes('firstFailureCode=BROWSER_STARTUP_REFUSED'), true);
    assert.equal(receipt.includes('LOCAL_CLEANUP_REFUSED'), false);
    assert.equal(receipt.includes(privateCanary), false);
    assert.equal(receipt.includes('cdpSent=999'), true);
    assert.equal(receipt.includes('canaryDenyAcked=0'), true);
    assert.equal(receipt.includes('fetchStartObserved=true'), true);
    assert.equal(receipt.includes('fetchCallReturned=true'), true);
    assert.equal(receipt.includes('networkRequestObserved=true'), true);
    assert.equal(receipt.includes('rejectionName=TypeError'), true);
    assert.equal(receipt.includes('networkCorsReason=OTHER'), true);
    assert.equal(receipt.includes('workerReadyReturned=true'), true);
    assert.equal(receipt.includes('prePageCanaryReturned=true'), true);
    assert.equal(receipt.includes('chromeNavigationBaselineReturned=true'), true);
    assert.equal(receipt.includes('pageConnectReturned=false'), true);
    assert.equal(receipt.includes('cleanupStatus=browser-resources-closed'), true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
