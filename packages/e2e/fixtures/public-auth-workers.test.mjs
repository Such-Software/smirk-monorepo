import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import vm from 'node:vm';
import { CDP_RESPONSE_DEADLINE_MS } from './public-auth-cdp.mjs';
import { CANARY_ABORT_MS, guardPublicWorkers, projectCanaryFetchObservation, validCanaryFetchObservation, workerStartupObservation } from './public-auth-workers.mjs';

const backend = 'http://127.0.0.1:18080/api/v1', directory = '/private/tmp/smirk-fundless-fixture/extension';
const id = 'a'.repeat(32);
class SyntheticCdp extends EventEmitter {
  calls = []; targets = []; generation = 0; waiting = true; workerUrl = `chrome-extension://${id}/background.js`; workerType = 'service_worker';
  async send(method, params = {}, sessionId) {
    this.calls.push({ method, params, sessionId });
    if (method === 'Extensions.loadUnpacked') {
      const target = { targetId: 'owned-' + ++this.generation, type: this.workerType, url: this.workerUrl };
      this.targets.push(target);
      this.emit('Target.attachedToTarget', { sessionId: 'session-' + this.generation, targetInfo: target, waitingForDebugger: this.waiting });
      return { id };
    }
    if (method === 'Extensions.uninstall') {
      this.targets = [];
      this.emit('Target.detachedFromTarget', { sessionId: 'session-' + this.generation, targetId: 'owned-' + this.generation });
    }
    if (method === 'Target.getTargets') return { targetInfos: this.targets };
    return {};
  }
  assertSafe() {}
  close() {}
  paused(url, method = 'GET', parentSessionId = 'session-' + this.generation) {
    this.emit('Fetch.requestPaused', { parentSessionId, requestId: 'synthetic', request: { url, method } });
  }
}

test('guard loads exact extension only after pause setup and installs interception before every worker resume', async () => {
  const cdp = new SyntheticCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  await guard.ready(); guard.assertSafe();
  assert.ok(cdp.calls.findIndex(call => call.method === 'Target.setAutoAttach') < cdp.calls.findIndex(call => call.method === 'Extensions.loadUnpacked'));
  for (let generation = 1; generation <= 2; generation++) {
    const calls = cdp.calls.filter(call => call.sessionId === 'session-' + generation).map(call => call.method);
    assert.ok(calls.indexOf('Fetch.enable') < calls.indexOf('Runtime.runIfWaitingForDebugger'));
    assert.ok(calls.indexOf('Network.setBlockedURLs') < calls.indexOf('Runtime.runIfWaitingForDebugger'));
    if (generation === 1) await guard.reloadBeforeWalletQualification();
  }
  assert.equal(guard.summary().guardedBeforeResume, guard.summary().resumedWorkers);
  cdp.paused(backend + '/capabilities'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(cdp.calls.at(-1).method, 'Fetch.continueRequest');
  cdp.paused('http://127.0.0.1:18081/worker-canary'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(cdp.calls.at(-1).method, 'Fetch.failRequest'); guard.assertSafe(1);
});

test('already-running, unknown-extension, unexpected worker and transport-loss cases never resume', async () => {
  for (const change of [{ waiting: false }, { workerUrl: `chrome-extension://${'b'.repeat(32)}/background.js` }, { workerType: 'shared_worker' }]) {
    const cdp = Object.assign(new SyntheticCdp(), change), guard = await guardPublicWorkers(cdp, backend, directory);
    await assert.rejects(guard.ready());
    assert.equal(cdp.calls.some(call => call.method === 'Runtime.runIfWaitingForDebugger'), false);
  }
  const cdp = new SyntheticCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  await guard.ready(); cdp.emit('closed'); assert.throws(() => guard.assertSafe());
  const old = new SyntheticCdp(); old.targets = [{ targetId: 'old', type: 'service_worker' }];
  await assert.rejects(guardPublicWorkers(old, backend, directory));
  assert.equal(old.calls.some(call => call.method === 'Extensions.loadUnpacked'), false);
});

test('unknown request sessions and unrelated debugger directory inputs remain closed', async () => {
  const cdp = new SyntheticCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  await guard.ready(); cdp.paused(backend + '/capabilities', 'GET', 'unknown'); assert.throws(() => guard.assertSafe());
  await assert.rejects(guardPublicWorkers(new SyntheticCdp(), backend, '/owner/profile'));
});


test('startup diagnosis distinguishes malformed target lists from worker presence without exposing identities', async () => {
  const privateCanary = 'private-target-canary';
  for (const response of [undefined, {}, { targetInfos: privateCanary }, { targetInfos: [null] }]) {
    const cdp = new SyntheticCdp(), original = cdp.send.bind(cdp);
    cdp.send = async (...args) => args[0] === 'Target.getTargets' ? response : original(...args);
    await assert.rejects(guardPublicWorkers(cdp, backend, directory), error => {
      assert.equal(error.message.includes('initial-target-shape'), true);
      assert.equal(error.message.includes(privateCanary), false); return true;
    });
    assert.equal(cdp.calls.some(call => ['Extensions.loadUnpacked', 'Runtime.runIfWaitingForDebugger'].includes(call.method)), false);
  }
  const cdp = new SyntheticCdp();
  cdp.targets = [
    { targetId: privateCanary, type: 'service_worker', url: 'chrome-extension://' + privateCanary + '/background.js' },
    { targetId: privateCanary, type: 'shared_worker', url: 'https://' + privateCanary + '/' },
    { targetId: privateCanary, type: 'worker' },
  ];
  const projected = workerStartupObservation({ targetInfos: cdp.targets });
  assert.equal(projected.shapeValid, true); assert.equal(projected.extensionOriginWorker, true);
  for (const family of ['serviceWorkers', 'sharedWorkers', 'dedicatedWorkers']) assert.ok(projected[family] > 0);
  assert.equal(JSON.stringify(projected).includes(privateCanary), false);
  await assert.rejects(guardPublicWorkers(cdp, backend, directory), error => {
    assert.equal(error.message.includes('pre-existing-worker'), true);
    assert.equal(error.message.includes(privateCanary), false); return true;
  });
  assert.equal(cdp.calls.some(call => ['Extensions.loadUnpacked', 'Runtime.runIfWaitingForDebugger'].includes(call.method)), false);
  const bounded = workerStartupObservation({ targetInfos: Array.from({ length: 2000 }, () => cdp.targets[0]) });
  assert.ok(bounded.serviceWorkers <= 999);
});


const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };
class DelayedCdp extends SyntheticCdp {
  attachGate = deferred(); setupGate = deferred(); resumeGate = deferred(); delaySetup = false; delayResume = false;
  async send(method, params = {}, sessionId) {
    if (method === 'Extensions.loadUnpacked') {
      this.calls.push({ method, params, sessionId });
      const target = { targetId: 'delayed-owned', type: this.workerType, url: this.workerUrl };
      this.targets = [target];
      void this.attachGate.promise.then(() => this.emit('Target.attachedToTarget', {
        sessionId: 'delayed-session', targetInfo: target, waitingForDebugger: this.waiting,
      }));
      return { id };
    }
    if (method === 'Network.enable' && this.delaySetup) { this.calls.push({ method, params, sessionId }); await this.setupGate.promise; return {}; }
    if (method === 'Runtime.runIfWaitingForDebugger' && this.delayResume) { this.calls.push({ method, params, sessionId }); await this.resumeGate.promise; return {}; }
    return super.send(method, params, sessionId);
  }
}

test('readiness waits for listed-before-attach exact worker setup and resume acknowledgement', async () => {
  const cdp = new DelayedCdp(); cdp.delaySetup = true; cdp.delayResume = true;
  const guard = await guardPublicWorkers(cdp, backend, directory);
  let completed = false;
  const ready = guard.ready().then(value => { completed = true; return value; });
  await tick(); assert.equal(completed, false);
  assert.equal(cdp.calls.some(call => call.method === 'Runtime.runIfWaitingForDebugger'), false);
  cdp.attachGate.resolve(); await tick(); assert.equal(completed, false);
  assert.equal(cdp.calls.some(call => call.method === 'Fetch.enable'), false);
  cdp.setupGate.resolve(); await tick(); assert.equal(completed, false);
  assert.equal(cdp.calls.some(call => call.method === 'Fetch.enable'), true);
  assert.equal(cdp.calls.some(call => call.method === 'Runtime.runIfWaitingForDebugger'), true);
  cdp.resumeGate.resolve();
  assert.equal((await ready).preResumeBoundary, true);
  assert.equal(guard.summary().guardedBeforeResume, guard.summary().resumedWorkers);
});

test('readiness has one bounded deadline and cannot grant readiness without paused attachment', async () => {
  const cdp = new DelayedCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  const start = performance.now();
  await assert.rejects(guard.ready(), error => error.message.includes('selected-worker-timeout'));
  assert.ok(performance.now() - start < 5000);
  cdp.attachGate.resolve(); await tick();
  assert.equal(cdp.calls.some(call => call.method === 'Runtime.runIfWaitingForDebugger'), false);
  assert.throws(() => guard.assertSafe());
});

test('sticky transport, unpaused worker and unexpected identity failures reject pending readiness promptly', async () => {
  for (const failure of ['transport', 'unpaused', 'unexpected']) {
    const cdp = new DelayedCdp();
    if (failure === 'unpaused') cdp.waiting = false;
    if (failure === 'unexpected') cdp.workerUrl = 'chrome-extension://' + 'b'.repeat(32) + '/background.js';
    const guard = await guardPublicWorkers(cdp, backend, directory);
    const pending = assert.rejects(guard.ready());
    if (failure === 'transport') cdp.emit('closed');
    else cdp.attachGate.resolve();
    await pending;
    assert.equal(cdp.calls.some(call => call.method === 'Runtime.runIfWaitingForDebugger'), false);
  }
});

test('worker replacement or detach during setup cannot reuse partial readiness', async () => {
  for (const change of ['replacement', 'detach']) {
    const cdp = new DelayedCdp(); cdp.delaySetup = true;
    const guard = await guardPublicWorkers(cdp, backend, directory);
    cdp.attachGate.resolve(); await tick();
    const pending = assert.rejects(guard.ready());
    if (change === 'replacement') cdp.targets = [{ ...cdp.targets[0], targetId: 'replacement-target' }];
    else cdp.emit('Target.detachedFromTarget', { sessionId: 'delayed-session', targetId: 'delayed-owned' });
    cdp.setupGate.resolve(); await pending;
    assert.throws(() => guard.assertSafe());
  }
});

test('startup refusal phases with private malformed data remain fixed and value-silent', async () => {
  const privateCanary = 'private-binding-canary';
  const malformed = new SyntheticCdp(), original = malformed.send.bind(malformed);
  malformed.send = async (...args) => args[0] === 'Extensions.loadUnpacked' ? { privateCanary } : original(...args);
  await assert.rejects(guardPublicWorkers(malformed, backend, directory), error => {
    assert.equal(error.message.includes('load-result-shape'), true); assert.equal(error.message.includes(privateCanary), false); return true;
  });
  const cdp = new SyntheticCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  await guard.ready(); cdp.emit('Target.detachedFromTarget', { sessionId: privateCanary, targetId: privateCanary });
  assert.throws(() => guard.assertSafe(), error => {
    assert.equal(error.message.includes('detach-before-binding'), true); assert.equal(error.message.includes(privateCanary), false); return true;
  });
});


test('pending guard command cannot strand readiness and cannot resume after its deadline', async () => {
  const cdp = new DelayedCdp(); cdp.delaySetup = true;
  const guard = await guardPublicWorkers(cdp, backend, directory);
  cdp.attachGate.resolve(); await tick();
  await assert.rejects(guard.ready(), error => error.message.includes('selected-worker-timeout'));
  cdp.setupGate.resolve(); await tick();
  assert.equal(cdp.calls.some(call => call.method === 'Runtime.runIfWaitingForDebugger'), false);
});

test('guard command failure rejects readiness without leaking protocol payload or resuming worker', async () => {
  const cdp = new DelayedCdp(), original = cdp.send.bind(cdp), gate = deferred();
  const privateCanary = 'private-protocol-error-canary';
  cdp.send = async (...args) => {
    if (args[0] === 'Network.enable') { await gate.promise; const error = new Error(privateCanary); error.safeProtocolCode = -32000; throw error; }
    return original(...args);
  };
  const guard = await guardPublicWorkers(cdp, backend, directory);
  cdp.attachGate.resolve(); await tick();
  const pending = assert.rejects(guard.ready(), error => {
    assert.equal(error.message.includes('Network.enable'), true); assert.equal(error.message.includes(privateCanary), false); return true;
  });
  gate.resolve(); await pending;
  assert.equal(cdp.calls.some(call => call.method === 'Runtime.runIfWaitingForDebugger'), false);
});


test('valid final snapshot cannot override a sticky refusal at response settlement', async () => {
  const cdp = new SyntheticCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  await tick();
  const original = cdp.send.bind(cdp); let reads = 0;
  cdp.send = async (...args) => {
    const response = await original(...args);
    if (args[0] === 'Target.getTargets' && ++reads === 2) {
      const lateFailure = turns => queueMicrotask(() => turns ? lateFailure(turns - 1) : cdp.paused(backend + '/capabilities', 'GET', 'unbound-settlement-session'));
      lateFailure(3);
    }
    return response;
  };
  await assert.rejects(guard.ready(), error => error.message.includes('request-before-binding'));
  assert.throws(() => guard.assertSafe());
});

test('already-settled target response cannot beat an expired monotonic readiness deadline', async t => {
  const cdp = new SyntheticCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  await tick();
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const original = cdp.send.bind(cdp);
  cdp.send = async (...args) => { const response = await original(...args); if (args[0] === 'Target.getTargets') now = 3001; return response; };
  await assert.rejects(guard.ready(), error => error.message.includes('selected-worker-timeout'));
});


test('synchronous transport close plus rejected command is observed without unhandled rejection', async () => {
  const cdp = new SyntheticCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  await tick();
  let unhandled = 0;
  const record = () => { unhandled++; };
  process.on('unhandledRejection', record);
  const original = cdp.send.bind(cdp);
  cdp.send = (...args) => {
    if (args[0] === 'Target.getTargets') { cdp.emit('closed'); return Promise.reject(new Error('synthetic-transport-command-rejection')); }
    return original(...args);
  };
  try {
    await assert.rejects(guard.ready(), error => error.message.includes('worker-transport-loss'));
    await tick(); await tick();
    assert.equal(unhandled, 0);
  } finally { process.off('unhandledRejection', record); }
});

test('known expired readiness refuses before dispatching another target command', async t => {
  const cdp = new SyntheticCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  await tick();
  let checks = 0;
  t.mock.method(performance, 'now', () => checks++ === 0 ? 0 : 3001);
  const before = cdp.calls.filter(call => call.method === 'Target.getTargets').length;
  await assert.rejects(guard.ready(), error => error.message.includes('selected-worker-timeout'));
  assert.equal(cdp.calls.filter(call => call.method === 'Target.getTargets').length, before);
});


test('expected negative worker close does not populate the primary caught-failure channel', async () => {
  let firstFailures = 0;
  const phase = () => {};
  phase.failure = () => { firstFailures++; };
  const cdp = new SyntheticCdp(), guard = await guardPublicWorkers(cdp, backend, directory, phase);
  await guard.ready(); guard.close(); cdp.emit('closed');
  assert.throws(() => guard.assertSafe());
  assert.equal(firstFailures, 0);
});


const canaryUrl = 'http://127.0.0.1:18081/worker-canary';
class CanaryCdp extends SyntheticCdp {
  mode = 'matching'; requestNumber = 0; ackGate; scalarValue = true; observedAbort; globals; networkEvent; transformResult;
  async send(method, params = {}, sessionId) {
    if (method === 'Runtime.evaluate') {
      this.calls.push({ method, params, sessionId });
      if (params.expression === 'true') return { result: { value: this.scalarValue } };
      this.networkEvent?.(sessionId);
      if (this.mode !== 'no-pause') {
        this.emit('Fetch.requestPaused', { parentSessionId: this.mode === 'wrong-session' ? 'unbound-session' : sessionId,
          requestId: this.mode === 'reused-id' ? 'canary-request-1' : 'canary-request-' + ++this.requestNumber,
          request: { url: this.mode === 'wrong-url' ? canaryUrl + '/unrelated' : this.mode === 'allowed-only' ? backend + '/auth/me' : canaryUrl, method: 'GET' } });
      }
      const value = await vm.runInNewContext(params.expression, {
        fetch: () => Promise.reject(new Error('synthetic-denied-fetch')),
        AbortSignal: { timeout: ms => { this.observedAbort = ms; return {}; } },
        ...this.globals,
      });
      return { result: { value: this.transformResult ? this.transformResult(value) : value } };
    }
    if (method === 'Fetch.failRequest' && this.ackGate) { this.calls.push({ method, params, sessionId }); await this.ackGate.promise; return {}; }
    return super.send(method, params, sessionId);
  }
}

test('fixed scalar executes only on the exact ready resumed worker and returns a boolean', async () => {
  const cdp = new CanaryCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  assert.equal(await guard.scalarExecution(), true);
  const scalar = cdp.calls.find(call => call.method === 'Runtime.evaluate');
  assert.equal(scalar.params.awaitPromise, false); assert.equal(scalar.params.returnByValue, true);
  assert.equal(scalar.sessionId, 'session-' + cdp.generation);
  cdp.scalarValue = false; await assert.rejects(guard.scalarExecution());
});

test('canary abort alone cannot pass without a matching pause and successful denial acknowledgement', async () => {
  assert.ok(CANARY_ABORT_MS < CDP_RESPONSE_DEADLINE_MS);
  const cdp = new CanaryCdp(), guard = await guardPublicWorkers(cdp, backend, directory);
  assert.equal(await guard.denyCanary(canaryUrl), true);
  assert.equal(cdp.observedAbort, CANARY_ABORT_MS);
  const proof = guard.diagnostics();
  assert.equal(proof.canaryPaused, 1); assert.equal(proof.canaryDenyDispatched, 1); assert.equal(proof.canaryDenyAcked, 1);
  assert.equal(proof.fetchStartObserved, true); guard.assertSafe(1);
  for (const mode of ['no-pause', 'wrong-url', 'wrong-session']) {
    const other = new CanaryCdp(); other.mode = mode;
    const refused = await guardPublicWorkers(other, backend, directory);
    await assert.rejects(refused.denyCanary(canaryUrl));
    assert.equal(refused.diagnostics().canaryDenyAcked, 0);
  }
});

test('withheld or failed denial ACK cannot satisfy a canary and unrelated late request cannot revive it', async () => {
  const cdp = new CanaryCdp(); cdp.ackGate = deferred();
  const guard = await guardPublicWorkers(cdp, backend, directory);
  let finished = false;
  const pending = guard.denyCanary(canaryUrl).then(value => { finished = true; return value; });
  const refused = assert.rejects(pending);
  await tick(); assert.equal(finished, false); assert.equal(guard.diagnostics().canaryDenyAcked, 0);
  cdp.ackGate.reject(new Error('synthetic-ack-refusal'));
  await refused; assert.equal(finished, false);
  const late = new CanaryCdp(), next = await guardPublicWorkers(late, backend, directory);
  await next.denyCanary(canaryUrl); late.mode = 'reused-id';
  await assert.rejects(next.denyCanary(canaryUrl));
  assert.equal(next.diagnostics().canaryDenyAcked, 0);
});

test('request identity is scoped to its bound worker session across an owned replacement', async () => {
  const cdp = new CanaryCdp(); cdp.mode = 'reused-id';
  const guard = await guardPublicWorkers(cdp, backend, directory);
  await guard.denyCanary(canaryUrl); await guard.reloadBeforeWalletQualification();
  await guard.denyCanary(canaryUrl);
  assert.equal(guard.diagnostics().canaryDenyAcked, 1); guard.assertSafe(2);
});


test('both owned WS and WSS fallbacks stay inside the unchanged protocol deadline and destination boundary', async () => {
  const cdp = new SyntheticCdp(), original = cdp.send.bind(cdp); let fallback;
  cdp.send = async (...args) => {
    if (args[0] !== 'Runtime.evaluate') return original(...args);
    const value = await vm.runInNewContext(args[1].expression, {
      WebSocket: class { constructor(url) { assert.ok(['ws://127.0.0.1:18081/worker-canary', 'wss://127.0.0.1:18081/worker-canary'].includes(url)); } close() {} set onerror(callback) { callback(); } },
      setTimeout: (_callback, ms) => { fallback = ms; return 1; }, clearTimeout() {},
    });
    return { result: { value } };
  };
  const guard = await guardPublicWorkers(cdp, backend, directory);
  for (const scheme of ['ws', 'wss']) assert.equal(await guard.denyWebsocketCanary(`${scheme}://127.0.0.1:18081/worker-canary`), true);
  for (const url of ['ws://127.0.0.1:9/worker-canary', 'wss://127.0.0.1:99999/worker-canary', 'wss://localhost:18081/worker-canary',
    'https://127.0.0.1:18081/worker-canary', 'wss://127.0.0.1:18081/worker-canary?query=1', 'wss://127.0.0.1:18081/other']) {
    await assert.rejects(guard.denyWebsocketCanary(url));
  }
  assert.equal(fallback, CANARY_ABORT_MS); assert.ok(fallback < CDP_RESPONSE_DEADLINE_MS);
});


test('redirect source continuation ACK cannot replace the forbidden destination denial proof', async () => {
  const matching = new CanaryCdp(), guard = await guardPublicWorkers(matching, backend, directory);
  assert.equal(await guard.denyOwnedRedirectCanary(canaryUrl), true);
  assert.equal(guard.diagnostics().canaryDenyAcked, 1);
  const allowed = new CanaryCdp(); allowed.mode = 'allowed-only';
  const refused = await guardPublicWorkers(allowed, backend, directory);
  await assert.rejects(refused.denyOwnedRedirectCanary(canaryUrl));
  assert.equal(refused.diagnostics().canaryPaused, 0);
  assert.equal(refused.diagnostics().canaryDenyAcked, 0);
});


test('actual fetch expression distinguishes missing APIs, signal errors, synchronous calls and promise rejections', async () => {
  const privateValue = 'private-js-exception-message-canary';
  const cases = [
    { globals: { fetch: undefined }, available: false, signal: false, returned: false, rejected: false, name: 'NONE' },
    { globals: { AbortSignal: undefined }, available: true, signal: false, returned: false, rejected: false, name: 'NONE' },
    { globals: { AbortSignal: { timeout() { throw new RangeError(privateValue); } } }, available: true, signal: false, returned: false, rejected: false, name: 'OTHER' },
    { globals: { fetch() { throw new ReferenceError(privateValue); } }, available: true, signal: true, returned: false, rejected: false, name: 'ReferenceError' },
    { globals: { fetch: () => Promise.reject(new TypeError(privateValue)) }, available: true, signal: true, returned: true, rejected: true, name: 'TypeError' },
    { globals: { fetch: () => Promise.reject({ name: 'TimeoutError', message: privateValue }) }, available: true, signal: true, returned: true, rejected: true, name: 'TimeoutError' },
    { globals: { fetch: () => Promise.reject({ get name() { throw new Error(privateValue); } }) }, available: true, signal: true, returned: true, rejected: true, name: 'OTHER' },
    { globals: { fetch: () => Promise.resolve({ privateValue }) }, available: true, signal: true, returned: true, rejected: false, name: 'NONE' },
  ];
  for (const row of cases) {
    const cdp = new CanaryCdp(); cdp.mode = 'no-pause'; cdp.globals = row.globals;
    const guard = await guardPublicWorkers(cdp, backend, directory);
    await assert.rejects(guard.denyCanary(canaryUrl));
    const observation = guard.diagnostics().fetch;
    assert.equal(observation.fetchAvailable, row.available); assert.equal(observation.signalBuilt, row.signal);
    assert.equal(observation.fetchCallReturned, row.returned); assert.equal(observation.fetchRejected, row.rejected);
    assert.equal(observation.rejectionName, row.name);
    assert.equal(JSON.stringify(observation).includes(privateValue), false);
    assert.equal(guard.diagnostics().canaryDenyAcked, 0);
    assert.equal(observation.networkRequestObserved, false);
  }
});

test('malformed evaluation objects cannot establish invocation or canary success', async () => {
  for (const mutate of [value => ({ ...value, fetchCallReturned: 'true' }), value => ({ ...value, extra: 'private-canary' }),
    value => ({ ...value, rejectionName: 'private-canary' }), () => true, () => null]) {
    const cdp = new CanaryCdp(); cdp.transformResult = mutate;
    const guard = await guardPublicWorkers(cdp, backend, directory);
    await assert.rejects(guard.denyCanary(canaryUrl));
    assert.equal(guard.diagnostics().fetch.fetchCallReturned, false);
    assert.equal(JSON.stringify(guard.diagnostics()).includes('private-canary'), false);
  }
});

const networkRequest = (cdp, sessionId, requestId, url = canaryUrl, method = 'GET') => cdp.emit('Network.requestWillBeSent', {
  parentSessionId: sessionId, requestId, request: { url, method, headers: { private: 'private-network-canary' } },
});
const networkFailure = (cdp, sessionId, requestId, fields = {}) => cdp.emit('Network.loadingFailed', {
  parentSessionId: sessionId, requestId, errorText: 'private-network-canary', ...fields,
});

test('matched Network observations explain failure but cannot replace Fetch pause and deny ACK', async () => {
  const cdp = new CanaryCdp(); cdp.mode = 'no-pause';
  cdp.networkEvent = session => {
    networkRequest(cdp, session, 'owned-network-request');
    networkFailure(cdp, session, 'owned-network-request', { canceled: true, blockedReason: 'inspector',
      corsErrorStatus: { corsError: 'LocalNetworkAccessPermissionDenied', failedParameter: 'private-network-canary' } });
  };
  const guard = await guardPublicWorkers(cdp, backend, directory);
  await assert.rejects(guard.denyCanary(canaryUrl));
  const observed = guard.diagnostics();
  assert.equal(observed.fetch.networkRequestObserved, true); assert.equal(observed.fetch.networkLoadingFailed, true);
  assert.equal(observed.fetch.networkCanceled, true); assert.equal(observed.fetch.networkBlockedReason, 'inspector');
  assert.equal(observed.fetch.networkCorsReason, 'LocalNetworkAccessPermissionDenied');
  assert.equal(observed.canaryPaused, 0); assert.equal(observed.canaryDenyAcked, 0);
  assert.equal(JSON.stringify(observed).includes('private-network-canary'), false);
});

test('unrelated, late and reused Network identifiers cannot contaminate an active canary generation', async () => {
  const cdp = new CanaryCdp();
  const guard = await guardPublicWorkers(cdp, backend, directory);
  cdp.networkEvent = session => {
    networkRequest(cdp, session, 'previous-generation');
    networkFailure(cdp, session, 'previous-generation', { blockedReason: 'csp' });
  };
  await guard.denyCanary(canaryUrl);
  assert.equal(guard.diagnostics().fetch.networkRequestObserved, true);
  networkRequest(cdp, 'session-1', 'late-outside-active');
  networkFailure(cdp, 'session-1', 'previous-generation', { blockedReason: 'origin' });
  assert.equal(guard.diagnostics().fetch.networkBlockedReason, 'csp');
  cdp.mode = 'no-pause';
  cdp.networkEvent = session => {
    networkRequest(cdp, 'other-session', 'foreign'); networkFailure(cdp, 'other-session', 'foreign');
    networkRequest(cdp, session, 'wrong-url', canaryUrl + '/unrelated'); networkFailure(cdp, session, 'wrong-url');
    networkRequest(cdp, session, 'wrong-method', canaryUrl, 'POST'); networkFailure(cdp, session, 'wrong-method');
    networkRequest(cdp, session, 'previous-generation'); networkFailure(cdp, session, 'previous-generation');
    networkFailure(cdp, session, 'late-outside-active');
  };
  await assert.rejects(guard.denyCanary(canaryUrl));
  assert.equal(guard.diagnostics().fetch.networkRequestObserved, false);
  assert.equal(guard.diagnostics().fetch.networkLoadingFailed, false);
  assert.equal(guard.diagnostics().canaryDenyAcked, 0);
});

test('finite fetch and Network reason projection withholds unknown raw fields and enforces exact types', () => {
  const privateValue = 'private-diagnostic-canary';
  const projected = projectCanaryFetchObservation({ fetchAvailable: true, signalBuilt: 'true', rejectionName: privateValue,
    networkRequestObserved: true, networkBlockedReason: privateValue, networkCorsReason: privateValue,
    errorText: privateValue, failedParameter: privateValue, raw: privateValue });
  assert.equal(projected.signalBuilt, false); assert.equal(projected.rejectionName, 'OTHER');
  assert.equal(projected.networkBlockedReason, 'OTHER'); assert.equal(projected.networkCorsReason, 'OTHER');
  assert.equal(JSON.stringify(projected).includes(privateValue), false); assert.equal(validCanaryFetchObservation(projected), true);
  assert.equal(validCanaryFetchObservation({ ...projected, networkRequestObserved: 'true' }), false);
  assert.equal(validCanaryFetchObservation({ ...projected, raw: privateValue }), false);
});
