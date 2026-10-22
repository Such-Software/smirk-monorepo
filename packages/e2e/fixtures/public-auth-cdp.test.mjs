import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { build } from 'esbuild';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { sandboxProfile } from './fundless-sandbox.mjs';
import { localEndpoint } from './fundless-release.mjs';
import { publicBrowserArguments } from './public-auth-browser.mjs';
import { flatCdp, pageOnlyTransport, debuggerUrlAllowed, ownedListenerRecord } from './public-auth-cdp.mjs';

class Wire {
  sent = []; handlers = new Map(); closed = false;
  addEventListener(name, callback) { const callbacks = this.handlers.get(name) ?? []; callbacks.push(callback); this.handlers.set(name, callbacks); }
  send(value) { this.sent.push(JSON.parse(value)); }
  close() { if (this.closed) return; this.closed = true; this.emit('close', {}); }
  emit(name, event) { for (const callback of this.handlers.get(name) ?? []) callback(event); }
  message(value) { this.emit('message', { data: JSON.stringify(value) }); }
}
const attach = (wire, sessionId = 'page-session', type = 'page', targetId = 'page-target') => wire.message({ method: 'Target.attachedToTarget', params: { sessionId, targetInfo: { type, targetId } } });

test('flat debugger binds every response to its exact worker session and rejects transport loss', async () => {
  const wire = new Wire(), client = flatCdp(wire);
  const request = client.send('Fetch.enable', {}, 'owned-worker');
  assert.equal(wire.sent[0].sessionId, 'owned-worker');
  wire.message({ id: wire.sent[0].id, sessionId: 'owned-worker', result: {} }); await request;
  const pending = client.send('Runtime.evaluate', {}, 'owned-worker');
  wire.close(); await assert.rejects(pending); assert.throws(() => client.assertSafe());
  const wrong = new Wire(), other = flatCdp(wrong);
  const bound = other.send('Fetch.enable', {}, 'owned-worker');
  wrong.message({ id: wrong.sent[0].id, sessionId: 'unowned-worker', result: {} }); await assert.rejects(bound);
  const detached = new Wire(), third = flatCdp(detached);
  const lost = third.send('Fetch.enable', {}, 'owned-worker');
  detached.message({ method: 'Target.detachedFromTarget', params: { sessionId: 'owned-worker' } }); await assert.rejects(lost); third.close();
});

test('second client can resume only a positively bound current page, including after restart', () => {
  const wire = new Wire(), transport = pageOnlyTransport(wire);
  attach(wire);
  transport.send({ id: 1, method: 'Runtime.runIfWaitingForDebugger', params: {}, sessionId: 'page-session' });
  assert.equal(wire.sent.at(-1).sessionId, 'page-session');
  wire.message({ id: 1, sessionId: 'page-session', result: {} });
  wire.message({ method: 'Target.detachedFromTarget', params: { sessionId: 'page-session', targetId: 'page-target' } });
  attach(wire, 'replacement-page-session', 'page', 'replacement-page');
  transport.send({ id: 2, method: 'Runtime.runIfWaitingForDebugger', params: {}, sessionId: 'page-session' });
  assert.equal(wire.sent.some(message => message.id === 2), false); assert.throws(() => transport.assertSafe());
});

test('second client cannot attach/resume workers, unknown sessions or nested transport, even if targeted directly', () => {
  for (const unsafe of [
    { method: 'Runtime.runIfWaitingForDebugger', params: {} },
    { method: 'Runtime.runIfWaitingForDebugger', sessionId: 'unbound', params: {} },
    { method: 'Target.attachToTarget', params: { targetId: 'worker-target', flatten: true } },
    { method: 'Target.exposeDevToolsProtocol', params: { targetId: 'page-target' } },
    { method: 'Target.attachToBrowserTarget', params: {} },
    { method: 'Target.setRemoteLocations', params: { locations: [{ host: '127.0.0.1', port: 18080 }] } },
    { method: 'Target.createTarget', params: { url: 'http://127.0.0.1:18080/' } },
    { method: 'Browser.getBrowserCommandLine', params: {} },
    { method: 'Unreviewed.futureBrowserCommand', params: {} },
    { method: 'Target.autoAttachRelated', params: { targetId: 'worker-target', waitForDebuggerOnStart: false } },
    { method: 'Target.sendMessageToTarget', params: { sessionId: 'worker', message: '{"method":"Runtime.runIfWaitingForDebugger"}' } },
    { method: 'ServiceWorker.startWorker', params: { scopeURL: 'chrome-extension://synthetic/' } },
    { method: 'Extensions.loadUnpacked', params: { path: '/synthetic' } },
  ]) {
    const wire = new Wire(), transport = pageOnlyTransport(wire);
    transport.send({ id: 10, ...unsafe });
    assert.equal(wire.sent.some(message => message.id === 10), false); assert.throws(() => transport.assertSafe());
  }
  const wire = new Wire(), transport = pageOnlyTransport(wire);
  attach(wire, 'unexpected-worker', 'service_worker', 'worker-target');
  transport.send({ id: 11, method: 'Runtime.runIfWaitingForDebugger', params: {}, sessionId: 'unexpected-worker' });
  assert.equal(wire.sent.some(message => message.id === 11), false);
});

test('all second-client autoattach filters remain page-only; type drift closes rather than broadens authority', () => {
  const wire = new Wire(), transport = pageOnlyTransport(wire);
  transport.send({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true, flatten: true, filter: [{ type: 'service_worker' }] } });
  const filter = wire.sent[0].params.filter;
  assert.ok(filter.some(entry => entry.type === 'page'));
  assert.equal(filter.some(entry => ['service_worker', 'worker', 'shared_worker'].includes(entry.type)), false);
  attach(wire);
  wire.message({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'page-target', type: 'worker' } } });
  assert.throws(() => transport.assertSafe());
});

test('debugger endpoint and parser refuse remote/alias/oversized metadata without echoing values', () => {
  assert.equal(debuggerUrlAllowed('ws://127.0.0.1:18080/devtools/browser/12345678-1234-1234-1234-123456789abc', 18080), true);
  for (const value of ['ws://localhost:18080/devtools/browser/12345678-1234-1234-1234-123456789abc', 'wss://127.0.0.1:18080/', 'ws://127.0.0.1:18081/']) assert.equal(debuggerUrlAllowed(value, 18080), false);
  const wire = new Wire(), transport = pageOnlyTransport(wire);
  const sentinel = randomBytes(32).toString('hex');
  wire.emit('message', { data: sentinel });
  assert.throws(() => transport.assertSafe(), error => !String(error).includes(sentinel));
});

test('destroy-before-detach notification remains idempotent without restoring stale resume authority', () => {
  const wire = new Wire(), transport = pageOnlyTransport(wire);
  attach(wire);
  wire.message({ method: 'Target.targetDestroyed', params: { targetId: 'page-target' } });
  wire.message({ method: 'Target.detachedFromTarget', params: { sessionId: 'page-session', targetId: 'page-target' } });
  transport.assertSafe();
  transport.send({ id: 20, method: 'Runtime.runIfWaitingForDebugger', params: {}, sessionId: 'page-session' });
  assert.equal(wire.sent.some(message => message.id === 20), false); assert.throws(() => transport.assertSafe());
  const second = new Wire(), again = pageOnlyTransport(second);
  attach(second);
  second.message({ method: 'Target.targetDestroyed', params: { targetId: 'page-target' } });
  second.message({ method: 'Target.detachedFromTarget', params: { sessionId: 'page-session', targetId: 'page-target' } });
  attach(second, 'page-session', 'page', 'new-target'); assert.throws(() => again.assertSafe());
});

test('page session cannot delegate an alternate browser debugger channel', () => {
  for (const method of ['Target.exposeDevToolsProtocol', 'Target.attachToBrowserTarget', 'Target.setRemoteLocations', 'Browser.grantPermissions']) {
    const wire = new Wire(), transport = pageOnlyTransport(wire); attach(wire);
    transport.send({ id: 30, method, params: { targetId: 'page-target' }, sessionId: 'page-session' });
    assert.equal(wire.sent.some(message => message.id === 30), false); assert.throws(() => transport.assertSafe());
  }
});

test('Mac listener protocol requires owned PID, numeric FD, exact loopback port and no extra records', () => {
  assert.equal(ownedListenerRecord('p12345\nf20\nn127.0.0.1:18080', 12345, 18080), true);
  for (const value of ['p12346\nf20\nn127.0.0.1:18080', 'p12345\nftext\nn127.0.0.1:18080',
    'p12345\nf20\nn0.0.0.0:18080', 'p12345\nf20\nn127.0.0.1:18081',
    'p12345\nf20\nn127.0.0.1:18080\nn127.0.0.1:18080', 'p12345\nn127.0.0.1:18080',
    'p12345\nf20\nn127.0.0.1:18080\nf21']) assert.equal(ownedListenerRecord(value, 12345, 18080), false);
});


test('revoked spawn authority closes both transports before any subsequent command or safe claim', async () => {
  let live = true;
  const authority = () => { if (!live) throw new Error('synthetic-revoked-authority'); };
  const workerWire = new Wire(), worker = flatCdp(workerWire, authority);
  const pageWire = new Wire(), pages = pageOnlyTransport(pageWire, authority);
  attach(pageWire);
  live = false;
  await assert.rejects(worker.send('Runtime.evaluate', {}, 'owned-worker'));
  pages.send({ id: 1, method: 'Runtime.runIfWaitingForDebugger', params: {}, sessionId: 'page-session' });
  assert.equal(workerWire.sent.length, 0); assert.equal(pageWire.sent.length, 0);
  assert.equal(workerWire.closed, true); assert.equal(pageWire.closed, true);
  // Even a later caller-side liveness claim cannot restore a transport closed on revocation.
  live = true;
  assert.throws(() => worker.assertSafe()); assert.throws(() => pages.assertSafe());
});


test('launch recipe cannot load an extension before the paused guard and disables component backgrounds', () => {
  for (const proxy of [undefined, 'http://127.0.0.1:18080']) {
    const profile = '/private/tmp/smirk-fundless-fixture/profile';
    const args = publicBrowserArguments({ profile, debugPort: 18081, proxy });
    const switches = new Set(args.filter(arg => arg.startsWith('--')).map(arg => arg.slice(2).split('=')[0]));
    for (const automaticLoader of ['load-extension', 'disable-extensions-except']) assert.equal(switches.has(automaticLoader), false);
    assert.equal(switches.has('disable-component-extensions-with-background-pages'), true);
    assert.equal(switches.has('disable-extensions'), false);
    assert.equal(args.some(arg => arg.includes('/extension')), false);
    assert.equal(args.includes('--user-data-dir=' + profile), true);
    assert.equal(args.filter(arg => arg === '--use-mock-keychain').length, 1);
  }
});


test('page transport terminal notification settles normal close once across event orderings', async () => {
  for (const kind of ['normal', 'remote', 'error', 'late-callback']) {
    const wire = new Wire(), transport = pageOnlyTransport(wire);
    let closes = 0;
    const closed = new Promise(resolve => {
      const callback = () => { closes++; resolve(); };
      if (kind !== 'late-callback') transport.onclose = callback;
      if (kind === 'normal' || kind === 'late-callback') transport.close();
      else if (kind === 'remote') wire.close();
      else wire.emit('error', {});
      if (kind === 'late-callback') transport.onclose = callback;
    });
    await closed;
    transport.close(); wire.emit('close', {}); wire.emit('error', {});
    assert.equal(closes, 1); assert.throws(() => transport.assertSafe());
    const before = wire.sent.length;
    let lateMessages = 0; transport.onmessage = () => { lateMessages++; };
    wire.message({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'late-page', type: 'page' } } });
    assert.equal(lateMessages, 0);
    transport.send({ id: 1, method: 'Browser.getVersion' });
    assert.equal(wire.sent.length, before); assert.equal(closes, 1);
  }
});


test('transport diagnostics latch finite causes and never retain raw protocol names or data', async () => {
  const secret = 'private-cdp-payload-canary';
  const wire = new Wire(), client = flatCdp(wire);
  const pending = client.send('Runtime.evaluate', {}, 'owned-worker');
  wire.message({ id: wire.sent[0].id, sessionId: secret, result: { secret } });
  await assert.rejects(pending); client.close();
  assert.equal(client.diagnostics().firstCode, 'CDP_RESPONSE_BINDING');
  assert.equal(JSON.stringify(client.diagnostics()).includes(secret), false);
  const pageWire = new Wire(), pages = pageOnlyTransport(pageWire);
  pages.send({ id: 1, method: secret, params: { secret } });
  assert.equal(pages.diagnostics().firstCode, 'PAGE_COMMAND_POLICY');
  assert.equal(JSON.stringify(pages.diagnostics()).includes(secret), false);
  assert.equal(pages.diagnostics().browserCloseForwarded, false);
  const closeWire = new Wire(), closed = pageOnlyTransport(closeWire);
  closed.send({ id: 1, method: 'Browser.close' });
  assert.equal(closed.diagnostics().browserCloseForwarded, true);
});


// Bundle the actual launch control flow in memory with inert process/CDP dependencies.
// No browser, process or network listener is created by these scheduling properties.
let launchBundle;
async function syntheticLaunch(fixture) {
  launchBundle ??= build({ entryPoints: [fileURLToPath(new URL('./public-auth-browser.mjs', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', plugins: [{ name: 'owned-launch-fixture', setup(plugin) {
      const sources = {
        './public-auth-cdp.mjs': 'export const spawnOwnedDebugger=(...args)=>globalThis.fixture.spawn(...args);export const connectOwnedDebugger=(...args)=>globalThis.fixture.connect(...args);',
        './public-auth-workers.mjs': 'export const guardPublicWorkers=(...args)=>globalThis.fixture.guard(...args);export const safeWorkerFailureCode=()=>undefined;',
        './fundless-release.mjs': 'export const localEndpoint=url=>new URL(url);',
        './fundless-error.mjs': 'export const FundlessRefusal=globalThis.fixture.Refusal;',
        '@playwright/test': 'export const chromium={connectOverCDP:(...args)=>globalThis.fixture.pageConnect(...args)};',
        'node:fs': 'export const existsSync=()=>false;export const mkdirSync=()=>{};export const lstatSync=()=>({uid:process.getuid?.(),mode:448});export const realpathSync=value=>value;',
        'node:net': 'export const createConnection=()=>globalThis.fixture.socket();',
      };
      plugin.onResolve({ filter: /./ }, args => Object.hasOwn(sources, args.path) ? { path: args.path, namespace: 'owned-launch-fixture' } : undefined);
      plugin.onLoad({ filter: /./, namespace: 'owned-launch-fixture' }, args => ({ contents: sources[args.path], loader: 'js' }));
    } }] });
  const result = await launchBundle, module = { exports: {} };
  vm.runInNewContext(result.outputFiles[0].text, { module, exports: module.exports, require: createRequire(import.meta.url),
    fixture, process, performance, setTimeout, clearTimeout, URL });
  return module.exports;
}
function launchFixture({ denied = true, listenerHit = false, baseline = 'once', lateTraffic, closeTraffic, closeUnknown = false, closeError = false } = {}) {
  const order = [], phases = [], milestones = [], listener = createServer();
  Object.defineProperty(listener, 'listening', { value: true }); listener.address = () => ({ address: '127.0.0.1', port: 18082 });
  const child = new EventEmitter(); child.exitCode = null; child.signalCode = null;
  const worker = { ready: async () => { order.push('ready'); }, scalarExecution: async () => { order.push('scalar'); },
    denyCanary: async url => { order.push('canary'); assert.equal(url, 'http://127.0.0.1:18082/worker-canary');
      if (listenerHit) listener.emit('request', { method: 'GET', url: '/worker-canary' }, {}); if (!denied) throw new Error('synthetic-unproven-canary'); return true; },
    diagnostics: () => ({}), close: () => { order.push('worker-close'); } };
  const phase = value => phases.push(value); phase.milestone = value => milestones.push(value);
  const fixture = { order, phases, milestones, listener, phase, revoked: false,
    spawn: options => {
      order.push('spawn'); fixture.spawnArguments = options.args;
      if (options.args.at(-1) !== 'about:blank') {
        if (!['missing', 'upgrade-only', 'connect-only'].includes(baseline)) listener.emit('request', { method: 'GET', url: '/worker-page-baseline' }, {});
        if (baseline === 'extra') listener.emit('request', { method: 'GET', url: '/worker-page-baseline' }, {});
        if (baseline === 'unexpected') listener.emit('request', { method: 'GET', url: '/favicon.ico' }, {});
        if (baseline === 'upgrade-only' || baseline === 'connect-only') listener.emit(baseline.split('-')[0],
          { method: 'GET', url: '/worker-page-baseline' }, { destroy() { fixture.socketDestroyed = true; } });
      }
      return { child, ownership: Object.freeze({}) };
    },
    connect: async () => ({ guard: { close() { fixture.revoked = true; order.push('raw-close'); }, assertSafe() {}, diagnostics: () => ({}) },
      assertOwner() {}, pageTransport: async () => { order.push('page-transport'); return { close() {}, assertSafe() {} }; } }),
    guard: async () => {
      order.push('guard');
      if (['upgrade', 'connect'].includes(lateTraffic)) listener.emit(lateTraffic,
        { method: 'GET', url: '/worker-page-baseline' }, { destroy() { fixture.socketDestroyed = true; } });
      else if (lateTraffic) listener.emit('request', { method: 'GET', url: lateTraffic }, {});
      if (fixture.revoked) throw new Error('synthetic-closed-guard');
      return worker;
    },
    pageConnect: async () => { order.push('page-connect'); return { contexts: () => [{}], close: async () => {
      await Promise.resolve();
      if (['upgrade', 'connect'].includes(closeTraffic)) listener.emit(closeTraffic,
        { method: 'GET', url: '/worker-page-baseline' }, { destroy() { fixture.socketDestroyed = true; } });
      else if (closeTraffic) listener.emit('request', { method: 'GET', url: closeTraffic }, {});
      if (closeError) throw new Error('synthetic-owned-browser-close-refusal');
    } }; },
    socket: () => { const socket = new EventEmitter(); socket.setTimeout = () => {}; socket.destroy = () => {};
      queueMicrotask(() => closeUnknown ? socket.emit('connect') : socket.emit('error', { code: 'ECONNREFUSED' })); return socket; },
  };
  fixture.refusals = []; fixture.Refusal = class extends Error { constructor(...args) { super(...args); fixture.refusals.push(this); } };
  fixture.options = { root: '/private/tmp/smirk-fundless-fixture', executablePath: '/synthetic-no-browser',
    debugPort: 18081, backend: 'http://127.0.0.1:18080/api/v1', onPhase: phase };
  return fixture;
}

test('owned local startup proves strict canary and zero hits before creating any page controller', async () => {
  const fixture = launchFixture(), launch = await syntheticLaunch(fixture);
  const controller = await launch.launchGuardedLocalWorkerQualification({ ...fixture.options, ownedListener: fixture.listener, ownedListenerPort: 18082 });
  assert.ok(fixture.order.indexOf('canary') < fixture.order.indexOf('page-transport'));
  assert.ok(fixture.order.indexOf('canary') < fixture.order.indexOf('page-connect'));
  assert.equal(controller.prePageCanaryDenied, true);
  assert.equal(fixture.milestones.includes('prePageCanaryReturned'), true);
  assert.equal(fixture.milestones.includes('chromeNavigationBaselineReturned'), true);
  assert.ok(fixture.phases.indexOf('owned-chrome-navigation-baseline') < fixture.phases.indexOf('worker-guard-start'));
  const ordinary = launch.publicBrowserArguments({ profile: fixture.options.root + '/profile', debugPort: fixture.options.debugPort });
  assert.deepEqual(Array.from(fixture.spawnArguments.slice(0, -1)), Array.from(ordinary.slice(0, -1)));
  assert.equal(ordinary.at(-1), 'about:blank');
  assert.equal(fixture.spawnArguments.at(-1), 'http://127.0.0.1:18082/worker-page-baseline');
  assert.equal(fixture.spawnArguments.filter(arg => arg === '--use-mock-keychain').length, 1);
  assert.equal(fixture.listener.listenerCount('request'), 1);
  await controller.close(); assert.equal(fixture.listener.listenerCount('request'), 0);
  for (const options of [{ denied: false }, { listenerHit: true }]) {
    const refused = launchFixture(options), entry = await syntheticLaunch(refused);
    await assert.rejects(entry.launchGuardedLocalWorkerQualification({ ...refused.options, ownedListener: refused.listener, ownedListenerPort: 18082 }));
    assert.equal(refused.order.includes('page-transport'), false); assert.equal(refused.order.includes('page-connect'), false);
    assert.equal(refused.milestones.includes('prePageCanaryReturned'), false);
    assert.equal(refused.order.includes('worker-close'), true); assert.equal(refused.listener.listenerCount('request'), 0);
  }
});

test('public launch cannot acquire local canary controls or arbitrary hooks and local control refuses mismatched listeners or proxy', async () => {
  const publicFixture = launchFixture(), entry = await syntheticLaunch(publicFixture);
  for (const extra of [{ ownedListenerPort: 18082 }, { ownedCanaryUrl: 'http://127.0.0.1:18082/worker-canary' },
    { beforePage() {} }, { qualification: true }, { args: [] }, { flags: ['--use-real-keychain'] },
    { useMockKeychain: false }, { proxyMap: 'direct://' }, { proxyBypass: '*' }, { ownedListener: publicFixture.listener }]) {
    assert.throws(() => entry.launchGuardedPublicRelease({ ...publicFixture.options, ...extra }));
  }
  assert.equal(publicFixture.order.includes('spawn'), false);
  const publicController = await entry.launchGuardedPublicRelease(publicFixture.options);
  assert.equal(publicFixture.order.includes('canary'), false);
  assert.equal(publicFixture.spawnArguments.filter(arg => arg === '--use-mock-keychain').length, 1);
  assert.equal(publicController.prePageCanaryDenied, undefined); await publicController.close();
  for (const extra of [{ ownedListenerPort: 18083 }, { ownedListener: {} }, { proxy: 'http://127.0.0.1:18084' },
    { ownedCanaryUrl: 'http://127.0.0.1:18082/worker-canary' }, { beforePage() {} }]) {
    const fixture = launchFixture(), local = await syntheticLaunch(fixture);
    await assert.rejects(local.launchGuardedLocalWorkerQualification({ ...fixture.options, ownedListener: fixture.listener, ownedListenerPort: 18082, ...extra }));
    assert.equal(fixture.order.includes('spawn'), false);
  }
});


test('missing, extra or unexpected Chrome baseline refuses before guard construction and leaves no page controller', async () => {
  for (const baseline of ['missing', 'extra', 'unexpected', 'upgrade-only', 'connect-only']) {
    const fixture = launchFixture({ baseline }), entry = await syntheticLaunch(fixture);
    await assert.rejects(entry.launchGuardedLocalWorkerQualification({ ...fixture.options, ownedListener: fixture.listener, ownedListenerPort: 18082 }));
    assert.equal(fixture.order.includes('guard'), false); assert.equal(fixture.order.includes('page-transport'), false);
    assert.equal(fixture.milestones.includes('chromeNavigationBaselineReturned'), false);
    assert.equal(fixture.listener.listenerCount('request'), 0);
  }
});

test('extra baseline and unexpected requests during guard setup revoke authority before any page client', async () => {
  for (const lateTraffic of ['/worker-page-baseline', '/favicon.ico', '/worker-canary', 'upgrade', 'connect']) {
    const fixture = launchFixture({ lateTraffic }), entry = await syntheticLaunch(fixture);
    await assert.rejects(entry.launchGuardedLocalWorkerQualification({ ...fixture.options, ownedListener: fixture.listener, ownedListenerPort: 18082 }));
    assert.equal(fixture.milestones.includes('chromeNavigationBaselineReturned'), true);
    assert.equal(fixture.revoked, true); assert.equal(fixture.order.includes('raw-close'), true);
    assert.equal(fixture.order.includes('page-transport'), false); assert.equal(fixture.order.includes('page-connect'), false);
    assert.equal(fixture.listener.listenerCount('request'), 0);
    assert.equal(fixture.listener.listenerCount('upgrade'), 0); assert.equal(fixture.listener.listenerCount('connect'), 0);
    if (['upgrade', 'connect'].includes(lateTraffic)) assert.equal(fixture.socketDestroyed, true);
  }
  // The counter remains active after launch returns, until owned closure.
  const fixture = launchFixture(), entry = await syntheticLaunch(fixture);
  const controller = await entry.launchGuardedLocalWorkerQualification({ ...fixture.options, ownedListener: fixture.listener, ownedListenerPort: 18082 });
  fixture.listener.emit('request', { method: 'GET', url: '/worker-page-baseline' }, {});
  assert.equal(fixture.revoked, true); assert.throws(() => controller.assertOwner());
  await assert.rejects(controller.close()); assert.equal(fixture.listener.listenerCount('request'), 0);
});


test('owned Upgrade and CONNECT after startup remain unexpected and destroy only their event socket', async () => {
  for (const event of ['upgrade', 'connect']) {
    const fixture = launchFixture(), entry = await syntheticLaunch(fixture);
    const controller = await entry.launchGuardedLocalWorkerQualification({ ...fixture.options, ownedListener: fixture.listener, ownedListenerPort: 18082 });
    let destroyed = 0;
    fixture.listener.emit(event, { method: 'GET', url: '/worker-page-baseline', headers: { private: 'private-upgrade-canary' } }, { destroy() { destroyed++; } });
    assert.equal(destroyed, 1); assert.equal(fixture.revoked, true); assert.throws(() => controller.assertOwner());
    await assert.rejects(controller.close());
    for (const name of ['request', 'upgrade', 'connect']) assert.equal(fixture.listener.listenerCount(name), 0);
  }
});


test('forbidden request, Upgrade or CONNECT during awaited cleanup cannot become a successful close', async () => {
  for (const closeTraffic of ['/worker-page-baseline', '/favicon.ico', '/worker-canary', 'upgrade', 'connect']) {
    const fixture = launchFixture({ closeTraffic }), entry = await syntheticLaunch(fixture);
    const controller = await entry.launchGuardedLocalWorkerQualification({ ...fixture.options, ownedListener: fixture.listener, ownedListenerPort: 18082 });
    await assert.rejects(controller.close());
    assert.equal(fixture.revoked, true);
    for (const name of ['request', 'upgrade', 'connect']) assert.equal(fixture.listener.listenerCount(name), 0);
  }
  const clean = launchFixture(), entry = await syntheticLaunch(clean);
  const controller = await entry.launchGuardedLocalWorkerQualification({ ...clean.options, ownedListener: clean.listener, ownedListenerPort: 18082 });
  await controller.close();
  for (const name of ['request', 'upgrade', 'connect']) assert.equal(clean.listener.listenerCount(name), 0);
});

test('unknown owned cleanup retains its precedence over a forbidden event during close', async () => {
  const fixture = launchFixture({ closeTraffic: 'connect', closeUnknown: true }), entry = await syntheticLaunch(fixture);
  const controller = await entry.launchGuardedLocalWorkerQualification({ ...fixture.options, ownedListener: fixture.listener, ownedListenerPort: 18082 });
  await assert.rejects(controller.close(), error => error.ownedProcessesRemaining === true);
  for (const name of ['request', 'upgrade', 'connect']) assert.equal(fixture.listener.listenerCount(name), 0);
});


test('the original cleanup rejection wins over a simultaneous sticky local-control failure', async () => {
  const fixture = launchFixture({ closeTraffic: 'connect', closeError: true }), entry = await syntheticLaunch(fixture);
  const controller = await entry.launchGuardedLocalWorkerQualification({ ...fixture.options, ownedListener: fixture.listener, ownedListenerPort: 18082 });
  await assert.rejects(controller.close(), error => {
    assert.ok(fixture.refusals[0]); assert.equal(error, fixture.refusals[0]);
    assert.equal(!!error.ownedProcessesRemaining, false); return true;
  });
  for (const name of ['request', 'upgrade', 'connect']) assert.equal(fixture.listener.listenerCount(name), 0);
});

test('first unexpected transport kind is fixed, private and stable through later events and cleanup', async () => {
  const cases = [
    { event: 'request', initial: 'unexpected', traffic: '/favicon.ico' },
    { event: 'upgrade', initial: 'upgrade-only', traffic: 'upgrade' },
    { event: 'connect', initial: 'connect-only', traffic: 'connect' },
  ];
  const causes = [];
  for (const selected of cases) {
    const before = launchFixture({ baseline: selected.initial }), beforeEntry = await syntheticLaunch(before);
    let expected;
    await assert.rejects(beforeEntry.launchGuardedLocalWorkerQualification({ ...before.options, ownedListener: before.listener, ownedListenerPort: 18082 }), error => {
      expected = error.message; return true;
    });
    causes.push(expected);
    assert.equal(before.order.includes('guard'), false); assert.equal(before.order.includes('page-connect'), false);
    for (const name of ['request', 'upgrade', 'connect']) assert.equal(before.listener.listenerCount(name), 0);

    const fixture = launchFixture(), entry = await syntheticLaunch(fixture);
    const controller = await entry.launchGuardedLocalWorkerQualification({ ...fixture.options, ownedListener: fixture.listener, ownedListenerPort: 18082 });
    let getterReads = 0, destroyed = 0;
    const emit = kind => {
      const request = {};
      for (const field of ['headers', 'body', 'requestId', ...(kind === 'request' ? [] : ['method', 'url'])]) {
        Object.defineProperty(request, field, { get() { getterReads++; throw new Error('untrusted-event-getter-sentinel'); } });
      }
      if (kind === 'request') Object.assign(request, { method: 'GET', url: '/untrusted-event-url-sentinel' });
      fixture.listener.emit(kind, request, { destroy() { destroyed++; } });
    };
    emit(selected.event);
    assert.throws(() => controller.assertOwner(), error => error.message === expected);
    for (const later of cases.filter(item => item !== selected)) emit(later.event);
    assert.throws(() => controller.assertOwner(), error => error.message === expected);
    await assert.rejects(controller.close(), error => error.message === expected);
    assert.equal(getterReads, 0); assert.equal(destroyed, 2);
    assert.equal(fixture.order.filter(value => value === 'raw-close').length, 1);
    assert.equal(JSON.stringify(fixture.refusals.map(error => error.message)).includes('sentinel'), false);
    for (const name of ['request', 'upgrade', 'connect']) assert.equal(fixture.listener.listenerCount(name), 0);

    const during = launchFixture({ lateTraffic: selected.traffic }), duringEntry = await syntheticLaunch(during);
    await assert.rejects(duringEntry.launchGuardedLocalWorkerQualification({ ...during.options, ownedListener: during.listener, ownedListenerPort: 18082 }));
    assert.equal(during.revoked, true); assert.equal(during.order.includes('page-connect'), false);
    for (const name of ['request', 'upgrade', 'connect']) assert.equal(during.listener.listenerCount(name), 0);

    const closing = launchFixture({ closeTraffic: selected.traffic }), closingEntry = await syntheticLaunch(closing);
    const closingController = await closingEntry.launchGuardedLocalWorkerQualification({ ...closing.options, ownedListener: closing.listener, ownedListenerPort: 18082 });
    await assert.rejects(closingController.close(), error => error.message === expected);
    for (const name of ['request', 'upgrade', 'connect']) assert.equal(closing.listener.listenerCount(name), 0);
  }
  // The three source-owned event families remain distinguishable without exposing event fields.
  assert.notEqual(causes[0], causes[1]); assert.notEqual(causes[0], causes[2]); assert.notEqual(causes[1], causes[2]);
});


test('owned launch uses a fixed manual WebSocket-denial bucket without bypass or DIRECT fallback', () => {
  for (const proxy of [undefined, 'http://127.0.0.1:18080']) {
    const args = publicBrowserArguments({ profile: '/private/tmp/smirk-fundless-fixture/profile', debugPort: 18081, proxy });
    const maps = args.filter(arg => arg.startsWith('--proxy-server='));
    assert.equal(maps.length, 1);
    const entries = maps[0].slice('--proxy-server='.length).split(';').map(value => value.split('='));
    assert.deepEqual(entries.map(([key]) => key).sort(), ['http', 'https', 'socks']);
    const map = Object.fromEntries(entries);
    assert.equal(map.http, proxy ?? 'direct://'); assert.equal(map.https, proxy ?? 'direct://');
    assert.equal(map.socks, 'socks5://127.0.0.1:9');
    assert.equal(map.socks.includes('direct'), false); assert.equal(map.socks.includes(','), false);
    assert.deepEqual(args.filter(arg => arg.startsWith('--proxy-bypass-list=')), ['--proxy-bypass-list=<-loopback>']);
    for (const option of ['--proxy-pac-url', '--proxy-auto-detect', '--no-proxy-server']) assert.equal(args.some(arg => arg === option || arg.startsWith(option + '=')), false);
    assert.equal(args.at(-1), 'about:blank');
  }
  for (const proxy of ['', 'direct://', 'http://localhost:18080', 'http://127.0.0.1:9',
    'http://127.0.0.1:18080;direct://', 'http://127.0.0.1:18080/path']) {
    assert.throws(() => publicBrowserArguments({ profile: '/private/tmp/smirk-fundless-fixture/profile', debugPort: 18081, proxy }));
  }
  assert.throws(() => publicBrowserArguments({ profile: '/private/tmp/smirk-fundless-fixture/profile', debugPort: 9 }));
  assert.throws(() => sandboxProfile([9], '/private/tmp/smirk-fundless-fixture/socket'));
  assert.throws(() => localEndpoint('http://127.0.0.1:9/api/v1', '/api/v1'));
});
