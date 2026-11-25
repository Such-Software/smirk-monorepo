import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile, writeFile, mkdtemp, realpath, mkdir, symlink, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
const sourceUrl = new URL('../lib/native-settlement-recovery-browser.mjs', import.meta.url);
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const turn = () => new Promise(resolve => setImmediate(resolve));
async function until(check) { for (let n = 0; n < 100 && !check(); n++) await turn(); assert.ok(check()); }
async function privateSource() {
  const directory = await mkdtemp(join(tmpdir(), 'smirk-recovery-browser-source-unit-'));
  const helper = new URL('../../packages/e2e/scripts/basicswap-native-maker-session.mjs', sourceUrl);
  const source = (await readFile(sourceUrl, 'utf8')).replace("'../../packages/e2e/scripts/basicswap-native-maker-session.mjs'", JSON.stringify(helper.href));
  const path = join(directory, 'source.mjs');
  await writeFile(path, source + '\nexport { createWithSystem as __create, extensionInventory as __inventory, chromiumArguments as __arguments, withPrivateSpawn as __umaskSpawn, failure as __failure, pageClass as __pageClass, naturalProcessTerminal as __naturalProcessTerminal };\n', { flag: 'wx', mode: 0o600 });
  try { return { api: await import(pathToFileURL(path).href), close: () => rm(directory, { recursive: true }) }; }
  catch (error) { await rm(directory, { recursive: true }); throw error; }
}
function model(api) {
  const base = '/owned/Build', caseDirectory = base + '/case', extensionDirectory = base + '/extension', profile = caseDirectory + '/recovery-profile';
  const id = inode => ({ directory: true, symbolicLink: false, device: '1', inode: String(inode), birthNs: '10' });
  const state = { created: false, interrupt: null, detachedInterrupts: 0, exitStatuses: [], interruptReports: [], inventoryCalls: 0, toolCalls: 0, spawns: [], signals: [], receipts: [], denied: [], clock: 0, alive: false,
    port: null, pid: 1000, extensionId: 'a'.repeat(32), profileIdentity: id(3), extensionIdentity: id(2), digest: '1'.repeat(64),
    workers: 1, toolDigest: '2'.repeat(64), connectGate: null, disconnectGate: null, stalePort: false, cdpThrows: false, holdChildTerminal: false, reappear: false, probeCalls: 0 };
  const browser = () => {
    const page = new EventEmitter(); let url = 'about:blank', pageClosed = false, connected = true; const frame = { url: () => url };
    page.url = () => url; page.mainFrame = () => frame;
    page.goto = async value => { assert.ok(state.http && state.ws, 'application denial must precede navigation'); url = value; page.emit('framenavigated', frame); };
    page.bringToFront = async () => {
      assert.match(url, /recovery\.html\?phase=(import|verify)$/); state.activationEntered = true;
      if (state.activationGate) await state.activationGate.promise;
      if (state.activationReject) throw Error('PRIVATE_CANARY activation');
      state.activated = true;
    };
    page.waitForFunction = async (predicate, argument, options) => {
      assert.equal(state.activated, true); assert.equal(argument, undefined); assert.equal(options.timeout, 10_000);
      const evaluate = (visibility, focus) => runInNewContext(`(${predicate.toString()})()`, { document: { visibilityState: visibility, hasFocus: () => focus } });
      assert.equal(evaluate('hidden', true), false); assert.equal(evaluate('visible', false), false); assert.equal(evaluate('visible', true), true);
      state.readinessEntered = true; if (state.readinessGate) await state.readinessGate.promise;
      if (state.readinessReject) throw Error('PRIVATE_CANARY readiness');
      return { dispose: async () => { state.disposeEntered = true; state.disposed = (state.disposed ?? 0) + 1; state.onDispose?.();
        if (state.disposeGate) await state.disposeGate.promise;
        if (state.disposeReject) throw Error('PRIVATE_CANARY handle disposal');
      } };
    };
    page.isClosed = () => pageClosed;
    page.close = async options => {
      assert.deepEqual(options, { runBeforeUnload: false }); state.pageCloseCalls = (state.pageCloseCalls ?? 0) + 1;
      state.retirementOrder ??= []; state.retirementOrder.push('owned-page-close');
      state.observersAtPageClose = [state.context.listenerCount('page'), page.listenerCount('framenavigated')];
      state.pageCloseEntered = true; if (state.pageCloseGate) await state.pageCloseGate.promise;
      if (state.pageCloseReject) throw Error('PRIVATE_CANARY owned page close');
      pageClosed = true; state.pages = state.pages.filter(value => value !== page); state.onOwnedPageClosed?.();
    };
    const context = new EventEmitter(); context.setDefaultTimeout = () => {};
    state.pages = (state.initialUrls ?? []).map(value => ({ url: () => value, close: async () => { state.restoredPageCloseCalls = (state.restoredPageCloseCalls ?? 0) + 1; } }));
    state.startupSteps = [];
    context.route = async (_all, handler) => { state.http = handler; state.startupSteps.push('http'); state.onHttpRoute?.(); };
    context.routeWebSocket = async (_all, handler) => { state.ws = handler; state.startupSteps.push('ws'); state.onWsRoute?.(); };
    context.newPage = async () => {
      assert.ok(state.http && state.ws, 'both application denial routes must precede owned page creation');
      state.newPageCalls = (state.newPageCalls ?? 0) + 1; state.startupSteps.push('new-page');
      if (state.newPageGate) await state.newPageGate.promise;
      state.pages.push(page); state.onNewPage?.(); return page;
    };
    context.pages = () => [...state.pages]; context.serviceWorkers = () => Array.from({ length: state.workers }, (_item, index) => ({
      url: () => index ? `chrome-extension://${'p'.repeat(32)}/thunk.js` : `chrome-extension://${state.extensionId}/recovery-identity.js`,
      evaluate: async () => ({ id: state.extensionId, manifest: state.manifest ?? api.NATIVE_SETTLEMENT_RECOVERY_MANIFEST }) }));
    state.finishNatural = (code = 0, signal = null) => { state.alive = false; if (!state.holdChildTerminal) state.child.emit('close', code, signal); connected = false; };
    const value = { contexts: () => [context], isConnected: () => connected,
      newBrowserCDPSession: async () => ({ send: async command => {
        assert.equal(command, 'Browser.close'); state.retirementOrder ??= []; state.retirementOrder.push('browser-close');
        state.cdpCalls = (state.cdpCalls ?? 0) + 1;
        if (state.cdpRaceNatural) { state.finishNatural(); throw state.cdpCause ?? Error('PRIVATE_CANARY terminal race'); }
        if (state.cdpThrows) throw state.cdpCause ?? Error('PRIVATE_CANARY cdp');
        state.cdpAcknowledged = true; if (!state.cdpNoExit) state.finishNatural();
      } }),
      close: async () => { state.disconnectEntered = true; if (state.disconnectGate) await state.disconnectGate.promise; connected = false; },
    };
    state.page = page; state.context = context; state.browser = value; return value;
  };
  const ops = {
    buildRoot: () => base,
    directory: async path => path === caseDirectory ? id(1) : path === profile ? state.profileIdentity : state.extensionIdentity,
    inventory: async () => { state.inventoryCalls++; return { root: state.extensionIdentity, digest32: state.digest, files: ['manifest.json', 'recovery-identity.js', 'recovery.html', 'recovery.js'].map(path => ({ path, bytes: 1, sha256: '3'.repeat(64) })) }; },
    profileAbsent: async () => { if (state.created) throw Object.assign(Error('Already exists'), { code: 'EEXIST' }); },
    createProfile: async path => { assert.equal(path, profile); assert.equal(state.created, false); state.created = true; },
    tool: async () => { state.toolCalls++; return { executable: '/bundled/chromium-1/chrome', digest32: '2'.repeat(64), chromium: {
      connectOverCDP: async endpoint => { assert.match(endpoint, /^ws:\/\/127\.0\.0\.1:/); state.connectEntered = true;
        if (state.connectGate) await state.connectGate.promise; return browser(); },
    } }; },
    toolDigest: async () => state.toolDigest,
    spawn: (executable, args) => {
      assert.equal(executable, '/bundled/chromium-1/chrome'); state.spawns.push(args); state.alive = true; state.probeCalls = 0;
      const child = new EventEmitter(); child.pid = ++state.pid; state.child = child;
      if (!state.stalePort) state.port = { text: `${40000 + state.pid}\n/devtools/browser/aa-${state.pid}\n`, stamp: String(state.pid) };
      state.onSpawn?.(); return child;
    },
    portFile: async () => state.port,
    groupPresent: () => { if (state.reappear && !state.alive && ++state.probeCalls > 1) return true; return state.alive; },
    signalGroup: (pid, signal) => { assert.equal(pid, state.child.pid); state.signals.push(signal); if (state.ignoreTerm && signal === 'SIGTERM') return; state.alive = false; if (!state.holdChildTerminal) state.child.emit('close', null, signal); },
    observeInterrupt: handler => { state.interrupt = handler; return () => { state.interrupt = null; state.detachedInterrupts++; }; },
    exitStatus: signal => { state.exitStatuses.push(signal === 'SIGINT' ? 130 : 143); }, reportInterrupt: error => { state.interruptReports.push(error.stage); },
    now: () => state.clock, sleep: async ms => { state.clock += ms; state.onSleep?.(state.clock); },
  };
  return { state, ops, options: { caseDirectory, extensionDirectory, artifactDigest32: state.digest }, observe: async receipt => { state.receipts.push(receipt); } };
}
const safeRefusal = error => { assert.ok(error instanceof Error); assert.ok(!error.message.includes('PRIVATE_CANARY')); return true; };

test('fixed ownership runs import then verify only after exact retained profile and terminal retirement', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    const owner = await f.api.__create(m.options, m.ops);
    const first = await owner.runPhase('import', async ({ page }) => { assert.match(page.url(), /recovery\.html\?phase=import$/); return 'PRIVATE_CANARY ignored return'; }, m.observe);
    assert.equal(first.ok, true); assert.equal(first.profile.retained, true); assert.equal(first.profileDeleted, false);
    const second = await owner.runPhase('verify', async ({ page }) => { assert.match(page.url(), /phase=verify$/); }, m.observe);
    assert.equal(second.ok, true); assert.equal(second.extensionId, first.extensionId); assert.deepEqual(second.profile, first.profile);
    assert.equal(m.state.created, true); assert.equal(m.state.spawns.length, 2);
    assert.ok(m.state.receipts.every(r => r.process.directChildTerminal && r.process.groupAbsent && r.process.cdpDisconnected));
    assert.ok(!JSON.stringify(m.state.receipts).includes('PRIVATE_CANARY'));
    for (const args of m.state.spawns) { assert.ok(args.includes('--headless=new')); assert.ok(!args.some(arg => /no-sandbox|disable-extensions$|headless-shell/.test(arg)));
      assert.ok(args.includes('--remote-debugging-port=0')); assert.ok(args.includes('--load-extension=' + m.options.extensionDirectory)); }
    await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal); await owner.close();
  } finally { await f.close(); }
});

test('existing profile refuses before artifact work, and unexpected options cannot supply process or frame authority', async () => {
  const f = await privateSource();
  try {
    const m = model(f.api); m.state.created = true; await assert.rejects(f.api.__create(m.options, m.ops));
    assert.equal(m.state.inventoryCalls, 0); assert.equal(m.state.toolCalls, 0); assert.equal(m.state.spawns.length, 0);
    for (const key of ['profile', 'executable', 'args', 'endpoint', 'frame', 'password', 'archive']) {
      const other = model(f.api); await assert.rejects(f.api.__create({ ...other.options, [key]: 'PRIVATE_CANARY' }, other.ops), safeRefusal); assert.equal(other.state.spawns.length, 0);
    }
  } finally { await f.close(); }
});

test('second phase cannot race held CDP disconnect and a failed first phase never launches again', async () => {
  const f = await privateSource(), m = model(f.api), gate = deferred();
  try {
    m.state.disconnectGate = gate; const owner = await f.api.__create(m.options, m.ops);
    const pending = assert.rejects(owner.runPhase('import', async () => {}, m.observe), safeRefusal); await until(() => Boolean(m.state.browser) && !m.state.alive);
    await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal); assert.equal(m.state.spawns.length, 1);
    gate.resolve(); await pending; m.state.disconnectGate = null;
    m.state.profileIdentity = { ...m.state.profileIdentity, inode: '99' };
    await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal); assert.equal(m.state.spawns.length, 1);
    await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
  } finally { gate.resolve(); await f.close(); }
});

test('late CDP acquisition remains owned during close and copied owners cannot call methods', async () => {
  const f = await privateSource(), m = model(f.api), gate = deferred();
  try {
    m.state.connectGate = gate; const owner = await f.api.__create(m.options, m.ops); let worked = false;
    const run = assert.rejects(owner.runPhase('import', async () => { worked = true; }, m.observe), safeRefusal);
    await until(() => m.state.connectEntered); let done = false; const closing = owner.close(); assert.equal(owner.close(), closing);
    const observed = closing.then(() => { done = true; }); await turn(); assert.equal(done, false);
    gate.resolve(); await observed; await run; assert.equal(worked, false); assert.equal(m.state.browser.isConnected(), false);
    await assert.rejects(({ ...owner }).close(), safeRefusal); await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
  } finally { gate.resolve(); await f.close(); }
});

test('stale port, changed extension identity and reappeared group remain refused without healing', async () => {
  const f = await privateSource();
  try {
    for (const mode of ['port', 'extension', 'group', 'profile']) {
      const m = model(f.api), owner = await f.api.__create(m.options, m.ops);
      await owner.runPhase('import', async () => {}, m.observe);
      if (mode === 'port') m.state.stalePort = true;
      if (mode === 'extension') m.state.extensionId = 'b'.repeat(32);
      if (mode === 'group') m.state.reappear = true;
      if (mode === 'profile') m.state.profileIdentity = { ...m.state.profileIdentity, birthNs: '999' };
      await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
      assert.equal(m.state.created, true); assert.ok(m.state.receipts.every(r => r.profileDeleted === false));
      if (mode === 'group') assert.equal(m.state.signals.length, 0);
    }
  } finally { await f.close(); }
});

test('application HTTP and WebSocket denial precede page work and prohibit successful continuation', async () => {
  const f = await privateSource();
  try {
    for (const mode of ['http', 'ws']) {
      const m = model(f.api), owner = await f.api.__create(m.options, m.ops); let denied = false;
      await assert.rejects(owner.runPhase('import', async () => {
        if (mode === 'http') await m.state.http({ request: () => ({ url: () => 'https://foreign.invalid/', isNavigationRequest: () => false }), abort: async () => { denied = true; }, continue: () => { throw Error('Unexpected allowance'); } });
        else m.state.ws({ close: () => { denied = true; } });
      }, m.observe), safeRefusal);
      assert.equal(denied, true); assert.equal(m.state.receipts[0].deniedApplicationRequests, 1); assert.equal(m.state.receipts[0].ok, false);
      await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
    }
  } finally { await f.close(); }
});

test('work and terminal observer failures retain profile and safe bounded causes', async () => {
  const f = await privateSource();
  try {
    for (const where of ['work', 'observer', 'cdp']) {
      const m = model(f.api), owner = await f.api.__create(m.options, m.ops);
      if (where === 'cdp') m.state.cdpThrows = true;
      await assert.rejects(owner.runPhase('import', async () => { if (where === 'work') throw Error('PRIVATE_CANARY work'); },
        async receipt => { await m.observe(receipt); if (where === 'observer') throw Error('PRIVATE_CANARY observer'); }), safeRefusal);
      assert.equal(m.state.created, true); assert.equal(m.state.receipts[0].profileDeleted, false); assert.ok(!JSON.stringify(m.state.receipts).includes('PRIVATE_CANARY'));
      await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
    }
  } finally { await f.close(); }
});

test('actual inventory convention covers every regular artifact and refuses symlinks and hardlinks', async () => {
  const f = await privateSource(), directory = await realpath(await mkdtemp(join(tmpdir(), 'smirk-recovery-artifact-unit-')));
  try {
    await writeFile(join(directory, 'manifest.json'), JSON.stringify(f.api.NATIVE_SETTLEMENT_RECOVERY_MANIFEST));
    await writeFile(join(directory, 'recovery-identity.js'), f.api.NATIVE_SETTLEMENT_RECOVERY_IDENTITY_WORKER_SOURCE);
    await writeFile(join(directory, 'recovery.html'), '<!doctype html><script src="recovery.js"></script>');
    await writeFile(join(directory, 'recovery.js'), 'void 0;');
    const first = await f.api.__inventory(directory), expected = createHash('sha256').update(JSON.stringify({ schema: 1, files: first.files })).digest('hex');
    assert.equal(first.digest32, expected); assert.deepEqual(first.files.map(r => r.path), first.files.map(r => r.path).sort());
    await writeFile(join(directory, 'extra.js'), 'void 1;'); const extra = await f.api.__inventory(directory); assert.notEqual(extra.digest32, first.digest32); assert.ok(extra.files.some(r => r.path === 'extra.js'));
    await mkdir(join(directory, 'empty')); await assert.rejects(f.api.__inventory(directory), safeRefusal); await rm(join(directory, 'empty'), { recursive: true });
    await symlink(join(directory, 'recovery.js'), join(directory, 'linked.js')); await assert.rejects(f.api.__inventory(directory), safeRefusal); await rm(join(directory, 'linked.js'));
    await link(join(directory, 'recovery.js'), join(directory, 'hard.js')); await assert.rejects(f.api.__inventory(directory), safeRefusal);
  } finally { await rm(directory, { recursive: true }); await f.close(); }
});


test('out-of-order phase is permanently consumed without launching or resetting a profile', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    const owner = await f.api.__create(m.options, m.ops);
    await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
    await assert.rejects(owner.runPhase('import', async () => {}, m.observe), safeRefusal);
    assert.equal(m.state.spawns.length, 0); assert.equal(m.state.created, true); await owner.close();
  } finally { await f.close(); }
});

test('close reentry during synchronous spawn still owns its late child and never reaches page work', async () => {
  const f = await privateSource(), m = model(f.api); let closing;
  try {
    const owner = await f.api.__create(m.options, m.ops); m.state.onSpawn = () => { closing = owner.close(); };
    await assert.rejects(owner.runPhase('import', async () => { throw Error('Unexpected page work'); }, m.observe), safeRefusal);
    await assert.rejects(closing, safeRefusal); assert.equal(m.state.spawns.length, 1); assert.equal(m.state.alive, false);
    assert.deepEqual(m.state.receipts[0].attemptedSignals, ['SIGTERM']); assert.equal(m.state.receipts[0].naturalExit, false);
    assert.ok(m.state.receipts[0].process.directChildTerminal); assert.ok(m.state.receipts[0].profile.retained);
  } finally { await f.close(); }
});


test('held source work is owned before invocation and close waits for its actual terminal', async () => {
  const f = await privateSource(), m = model(f.api), gate = deferred(); let entered = false;
  try {
    const owner = await f.api.__create(m.options, m.ops);
    const run = assert.rejects(owner.runPhase('import', async () => { entered = true; await gate.promise; }, m.observe), safeRefusal);
    await until(() => entered); let closed = false; const closing = owner.close(); const terminal = closing.then(() => { closed = true; });
    await turn(); assert.equal(closed, false); assert.equal(m.state.alive, false); assert.ok(m.state.interrupt);
    gate.resolve(); await terminal; await run; assert.equal(closed, true); assert.equal(m.state.interrupt, null);
  } finally { gate.resolve(); await f.close(); }
});

test('never-settling acquisition, disconnect, page close or work has bounded unknown retirement and no later close success', async context => {
  for (const where of ['connect', 'disconnect', 'page-close', 'work']) {
    const f = await privateSource(), m = model(f.api), gate = deferred(); let entered = false;
    context.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      if (where === 'connect') m.state.connectGate = gate;
      if (where === 'disconnect') m.state.disconnectGate = gate;
      if (where === 'page-close') m.state.pageCloseGate = gate;
      const owner = await f.api.__create(m.options, m.ops);
      const run = assert.rejects(owner.runPhase('import', async () => { entered = true; if (where === 'work') await gate.promise; }, m.observe), safeRefusal);
      await until(() => where === 'connect' ? m.state.connectEntered : where === 'disconnect' ? m.state.disconnectEntered : entered);
      let closing;
      if (where !== 'disconnect') { closing = assert.rejects(owner.close(), safeRefusal); await turn(); }
      context.mock.timers.tick(15_001); await turn(); await run; if (closing) await closing;
      assert.equal(m.state.receipts[0].retirementUnknown, true); assert.equal(m.state.receipts[0].ok, false); assert.ok(m.state.interrupt);
      await assert.rejects(owner.close(), safeRefusal); await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
      const spawns = m.state.spawns.length; gate.resolve(); await until(() => m.state.detachedInterrupts === 1);
      assert.equal(m.state.receipts[0].retirementUnknown, true); assert.equal(m.state.spawns.length, spawns);
      await assert.rejects(owner.close(), safeRefusal);
    } finally { gate.resolve(); context.mock.timers.reset(); await f.close(); }
  }
});

test('interrupt ownership is installed before launch and stays until held work and process retirement', async () => {
  const f = await privateSource();
  try {
    for (const signal of ['SIGINT', 'SIGTERM']) {
      const m = model(f.api), gate = deferred(); const owner = await f.api.__create(m.options, m.ops); assert.ok(m.state.interrupt);
      let entered = false; const run = assert.rejects(owner.runPhase('import', async () => { entered = true; await gate.promise; }, m.observe), safeRefusal);
      await until(() => entered); m.state.interrupt(signal); await turn();
      assert.deepEqual(m.state.exitStatuses, [signal === 'SIGINT' ? 130 : 143]); assert.ok(m.state.interrupt);
      gate.resolve(); await run; await until(() => m.state.detachedInterrupts === 1); assert.equal(m.state.alive, false);
      await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
    }
  } finally { await f.close(); }
});

test('only exact captured packaged assets are allowed, with no encoded or normalized alternatives', async () => {
  const f = await privateSource();
  try {
    for (const path of ['unknown.js', '%72ecovery.js', 'x/../recovery.js', 'recovery.js?extra=1', 'recovery.js#fragment']) {
      const m = model(f.api), owner = await f.api.__create(m.options, m.ops); let valid = false, denied = false;
      await assert.rejects(owner.runPhase('import', async () => {
        const origin = `chrome-extension://${m.state.extensionId}/`;
        await m.state.http({ request: () => ({ url: () => origin + 'recovery.js', isNavigationRequest: () => false }), continue: async () => { valid = true; }, abort: () => { throw Error('Valid captured asset denied'); } });
        await m.state.http({ request: () => ({ url: () => origin + path, isNavigationRequest: () => false }), abort: async () => { denied = true; }, continue: () => { throw Error('Unexpected asset allowed'); } });
      }, m.observe), safeRefusal);
      assert.equal(valid, true); assert.equal(denied, true);
    }
  } finally { await f.close(); }
});

test('private spawn umask is synchronous and restored even when spawn throws', async () => {
  const f = await privateSource(), previous = process.umask();
  try {
    const result = f.api.__umaskSpawn(() => { assert.equal(process.umask(), 0o077); return 7; }); assert.equal(result, 7); assert.equal(process.umask(), previous);
    const cause = Error('Synthetic spawn refusal'); assert.throws(() => f.api.__umaskSpawn(() => { assert.equal(process.umask(), 0o077); throw cause; }), error => error === cause);
    assert.equal(process.umask(), previous);
  } finally { process.umask(previous); await f.close(); }
});


test('interrupt after work completion cannot publish success while final disconnect is held', async () => {
  const f = await privateSource(), m = model(f.api), gate = deferred();
  try {
    m.state.disconnectGate = gate; const owner = await f.api.__create(m.options, m.ops);
    const run = assert.rejects(owner.runPhase('import', async () => {}, m.observe), safeRefusal);
    await until(() => m.state.disconnectEntered); assert.ok(m.state.interrupt); m.state.interrupt('SIGTERM');
    await turn(); assert.ok(m.state.interrupt); assert.deepEqual(m.state.exitStatuses, [143]);
    gate.resolve(); await run; assert.equal(m.state.receipts[0].workCompleted, true); assert.equal(m.state.receipts[0].ok, false);
    assert.equal(m.state.detachedInterrupts, 1); await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
  } finally { gate.resolve(); await f.close(); }
});

test('diagnostic refusal projection requires private identity and never reads or trusts mutable properties', async () => {
  const f = await privateSource(), m = model(f.api); let getterCalls = 0;
  try {
    const owner = await f.api.__create(m.options, m.ops); let genuine;
    try { await owner.runPhase('verify', async () => {}, m.observe); } catch (error) { genuine = error; }
    const projection = f.api.nativeSettlementRecoveryBrowserRefusal(genuine); assert.equal(projection.stage, 'phase'); assert.ok(Object.isFrozen(projection));
    Object.defineProperty(genuine, 'stage', { configurable: true, get() { getterCalls++; throw Error('PRIVATE_CANARY stage'); } });
    assert.equal(f.api.nativeSettlementRecoveryBrowserRefusal(genuine), projection);
    const fake = { name: 'RecoveryBrowserRefusal', stage: 'PRIVATE_CANARY' };
    const hostile = new Proxy({}, { get() { getterCalls++; throw Error('PRIVATE_CANARY'); }, getPrototypeOf() { getterCalls++; throw Error('PRIVATE_CANARY'); } });
    for (const value of [fake, hostile, undefined, null, 1, 'PRIVATE_CANARY', Object.create(Object.getPrototypeOf(genuine))])
      assert.equal(f.api.nativeSettlementRecoveryBrowserRefusal(value), undefined);
    assert.equal(getterCalls, 0); await owner.close();
  } finally { await f.close(); }
});


test('component-extension suppression is fixed while two service workers still refuse before entry', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    m.state.workers = 2; const owner = await f.api.__create(m.options, m.ops); let entered = false, caught;
    try { await owner.runPhase('import', async () => { entered = true; }, m.observe); } catch (error) { caught = error; }
    assert.ok(caught); assert.equal(entered, false); assert.equal(m.state.page.url(), 'about:blank');
    const projection = f.api.nativeSettlementRecoveryBrowserRefusal(caught);
    assert.equal(projection.stage, 'identity-worker'); assert.equal(projection.wrapperStage, 'phase-retired');
    const args = m.state.spawns[0]; assert.ok(args.includes('--disable-component-extensions-with-background-pages'));
    assert.ok(args.includes('--headless=new')); assert.ok(!args.some(arg => /no-sandbox|disable-extensions$|headless-shell/.test(arg)));
    await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
  } finally { await f.close(); }
});

test('terminal executable digest is the captured immutable value and changed bytes refuse the next launch', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    const owner = await f.api.__create(m.options, m.ops);
    const receipt = await owner.runPhase('import', async () => {}, m.observe);
    assert.equal(receipt.browserExecutableDigest32, '2'.repeat(64));
    assert.throws(() => { receipt.browserExecutableDigest32 = '4'.repeat(64); });
    m.state.toolDigest = '4'.repeat(64); let caught;
    try { await owner.runPhase('verify', async () => {}, m.observe); } catch (error) { caught = error; }
    assert.equal(f.api.nativeSettlementRecoveryBrowserRefusal(caught).stage, 'identity-changed');
    assert.equal(m.state.spawns.length, 1); assert.equal(m.state.receipts[1].browserExecutableDigest32, receipt.browserExecutableDigest32);
    assert.equal(m.state.receipts[1].ok, false);
  } finally { await f.close(); }
});

test('diagnostic primary stage descends only through the exact first private refusal', async () => {
  const f = await privateSource();
  try {
    const first = f.api.__failure('identity-worker');
    Object.defineProperty(first, 'stage', { get() { throw Error('PRIVATE_CANARY stage getter'); } }); first.name = 'PRIVATE_CANARY name';
    const middle = f.api.__failure('middle', [first]), outer = f.api.__failure('outer', [middle]);
    assert.deepEqual(f.api.nativeSettlementRecoveryBrowserRefusal(outer), { stage: 'identity-worker', wrapperStage: 'outer' });
    for (const unknown of [Error('PRIVATE_CANARY primary'), undefined, 0, { name: 'RecoveryBrowserRefusal', stage: 'forged' }, Object.create(Object.getPrototypeOf(first))]) {
      const refused = f.api.__failure('outer', [unknown, first]);
      assert.deepEqual(f.api.nativeSettlementRecoveryBrowserRefusal(refused), { stage: 'outer', wrapperStage: 'outer' });
    }
    assert.equal(f.api.nativeSettlementRecoveryBrowserRefusal({ stage: 'identity-worker', wrapperStage: 'outer' }), undefined);
  } finally { await f.close(); }
});

test('an undefined caught primary cannot be replaced by a later branded cleanup refusal', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    const owner = await f.api.__create(m.options, m.ops); m.state.cdpThrows = true; m.state.cdpCause = f.api.__failure('identity-worker');
    let caught; try { await owner.runPhase('import', async () => { throw undefined; }, m.observe); } catch (error) { caught = error; }
    assert.deepEqual(f.api.nativeSettlementRecoveryBrowserRefusal(caught), { stage: 'phase-retired', wrapperStage: 'phase-retired' });
    assert.equal(m.state.receipts[0].ok, false);
  } finally { await f.close(); }
});


test('trusted work follows actual activation, visible focus readiness and handle disposal', async () => {
  const f = await privateSource(), m = model(f.api), activation = deferred(), readiness = deferred(), disposal = deferred(); let work = false;
  try {
    m.state.activationGate = activation; m.state.readinessGate = readiness; m.state.disposeGate = disposal;
    const owner = await f.api.__create(m.options, m.ops);
    const run = owner.runPhase('import', async () => { work = true; assert.equal(m.state.disposed, 1); }, m.observe);
    await until(() => m.state.activationEntered); assert.equal(m.state.readinessEntered, undefined); assert.equal(work, false);
    activation.resolve(); await until(() => m.state.readinessEntered); assert.equal(work, false);
    readiness.resolve(); await until(() => m.state.disposeEntered); assert.equal(work, false);
    disposal.resolve(); assert.equal((await run).ok, true); assert.equal(work, true); await owner.close();
  } finally { activation.resolve(); readiness.resolve(); disposal.resolve(); await f.close(); }
});

test('rejected activation, readiness or handle disposal refuses before trusted work', async () => {
  const f = await privateSource();
  try {
    for (const where of ['activationReject', 'readinessReject', 'disposeReject']) {
      const m = model(f.api); m.state[where] = true; let work = false;
      const owner = await f.api.__create(m.options, m.ops);
      await assert.rejects(owner.runPhase('import', async () => { work = true; }, m.observe), safeRefusal);
      assert.equal(work, false); assert.equal(m.state.receipts[0].ok, false); assert.equal(m.state.alive, false);
      assert.equal(m.state.disposed ?? 0, where === 'disposeReject' ? 1 : 0);
      await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal); await owner.close();
    }
  } finally { await f.close(); }
});

test('close joins held activation and never proceeds to readiness or trusted work', async () => {
  const f = await privateSource(), m = model(f.api), gate = deferred(); let work = false;
  try {
    m.state.activationGate = gate; const owner = await f.api.__create(m.options, m.ops);
    const run = assert.rejects(owner.runPhase('import', async () => { work = true; }, m.observe), safeRefusal);
    await until(() => m.state.activationEntered); let closed = false; const closing = owner.close().then(() => { closed = true; });
    await turn(); assert.equal(closed, false); assert.equal(work, false); assert.ok(m.state.interrupt);
    gate.resolve(); await closing; await run;
    assert.equal(m.state.readinessEntered, undefined); assert.equal(work, false); assert.equal(m.state.interrupt, null);
  } finally { gate.resolve(); await f.close(); }
});

test('late readiness handle is disposed before close resolves and its disposal failure is retained', async () => {
  const f = await privateSource();
  try {
    for (const reject of [false, true]) {
      const m = model(f.api), readiness = deferred(), disposal = deferred(); let work = false;
      m.state.readinessGate = readiness; m.state.disposeGate = disposal; m.state.disposeReject = reject;
      const owner = await f.api.__create(m.options, m.ops);
      const run = assert.rejects(owner.runPhase('import', async () => { work = true; }, m.observe), safeRefusal);
      await until(() => m.state.readinessEntered); let closed = false;
      const rawClosing = owner.close();
      const closing = reject ? assert.rejects(rawClosing, safeRefusal).then(() => { closed = true; }) : rawClosing.then(() => { closed = true; });
      await turn(); assert.equal(closed, false); readiness.resolve(); await until(() => m.state.disposeEntered);
      assert.equal(closed, false); assert.equal(m.state.disposed, 1); assert.ok(m.state.interrupt);
      disposal.resolve(); await closing; await run;
      assert.equal(m.state.disposed, 1); assert.equal(work, false); assert.equal(m.state.receipts[0].ok, false);
      assert.equal(m.state.receipts[0].pendingTasks, 0); assert.equal(m.state.interrupt, null);
      if (reject) await assert.rejects(owner.close(), safeRefusal);
    }
  } finally { await f.close(); }
});


test('controlled startup has no positional URL and creates one page only after both denial routes', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    const owner = await f.api.__create(m.options, m.ops);
    const receipt = await owner.runPhase('import', async ({ page }) => {
      assert.equal(m.state.newPageCalls, 1); assert.deepEqual(m.state.startupSteps, ['http', 'ws', 'new-page']);
      assert.deepEqual(m.state.pages, [page]);
    }, m.observe);
    assert.equal(receipt.ok, true);
    const args = m.state.spawns[0]; assert.ok(args.includes('--no-startup-window'));
    assert.ok(args.every(arg => arg.startsWith('--'))); assert.ok(args.includes('--headless=new'));
    assert.ok(!args.some(arg => /no-sandbox|disable-extensions$/.test(arg))); await owner.close();
  } finally { await f.close(); }
});

test('any initial page refuses without creating or closing a tab to force admission', async () => {
  const f = await privateSource();
  try {
    for (const initialUrls of [['about:blank'], ['https://example.invalid/'], ['about:blank', 'about:blank']]) {
      const m = model(f.api); m.state.initialUrls = initialUrls; let entered = false;
      const owner = await f.api.__create(m.options, m.ops);
      await assert.rejects(owner.runPhase('import', async () => { entered = true; }, m.observe), safeRefusal);
      assert.equal(entered, false); assert.equal(m.state.newPageCalls ?? 0, 0); assert.equal(m.state.pageCloseCalls ?? 0, 0);
      assert.equal(m.state.receipts[0].ok, false); assert.equal(m.state.receipts[0].profile.retained, true);
      await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal); await owner.close();
    }
  } finally { await f.close(); }
});

test('a page appearing during denial setup or a nonsole acquired page refuses before entry', async () => {
  const f = await privateSource();
  try {
    for (const where of ['during-routes', 'extra-created', 'foreign-return', 'before-entry']) {
      const m = model(f.api); let entered = false; const extra = { url: () => 'about:blank' };
      if (where === 'during-routes') m.state.onWsRoute = () => { m.state.pages.push(extra); };
      if (where === 'extra-created') m.state.onNewPage = () => { m.state.pages.push(extra); };
      if (where === 'foreign-return') m.state.onNewPage = () => { m.state.pages = [extra]; };
      if (where === 'before-entry') m.state.onDispose = () => { m.state.pages.push(extra); };
      const owner = await f.api.__create(m.options, m.ops);
      await assert.rejects(owner.runPhase('import', async () => { entered = true; }, m.observe), safeRefusal);
      assert.equal(entered, false); assert.equal(m.state.newPageCalls ?? 0, where === 'during-routes' ? 0 : 1);
      assert.equal(m.state.pageCloseCalls ?? 0, where === 'during-routes' ? 0 : 1); assert.equal(m.state.restoredPageCloseCalls ?? 0, 0); assert.equal(m.state.receipts[0].ok, false); await owner.close();
    }
  } finally { await f.close(); }
});


test('late owned page creation remains joined through close without entering recovery', async () => {
  const f = await privateSource(), m = model(f.api), gate = deferred(); let entered = false;
  try {
    m.state.newPageGate = gate; const owner = await f.api.__create(m.options, m.ops);
    const run = assert.rejects(owner.runPhase('import', async () => { entered = true; }, m.observe), safeRefusal);
    await until(() => m.state.newPageCalls === 1); let closed = false; const closing = owner.close().then(() => { closed = true; });
    await turn(); assert.equal(closed, false); assert.ok(m.state.interrupt); assert.equal(entered, false);
    gate.resolve(); await closing; await run;
    assert.equal(m.state.page.url(), 'about:blank'); assert.equal(m.state.activationEntered, undefined);
    assert.equal(m.state.pageCloseCalls, 1); assert.equal(m.state.receipts[0].ownedPageTerminal, true);
    assert.equal(m.state.receipts[0].pendingTasks, 0); assert.equal(m.state.receipts[0].ok, false); assert.equal(m.state.interrupt, null);
  } finally { gate.resolve(); await f.close(); }
});


test('active page and frame violations retain their first private source cause through retirement', async () => {
  const f = await privateSource();
  try {
    const modes = ['unexpected-page', 'unexpected-subframe', 'unexpected-main-navigation'];
    for (const mode of modes) {
      const m = model(f.api), owner = await f.api.__create(m.options, m.ops); let unexpectedCloses = 0;
      await assert.rejects(owner.runPhase('import', async ({ page }) => {
        const context = m.state.context;
        if (mode === modes[0]) context.emit('page', { close: async () => { unexpectedCloses++; } });
        else if (mode === modes[1]) page.emit('framenavigated', { url: () => 'PRIVATE_CANARY unrelated frame' });
        else { const frame = page.mainFrame(); frame.url = () => 'PRIVATE_CANARY unrelated navigation'; page.emit('framenavigated', frame); }
        context.emit('page', { close: async () => { unexpectedCloses += 100; } });
      }, m.observe), error => {
        safeRefusal(error); assert.equal(f.api.nativeSettlementRecoveryBrowserRefusal(error)?.stage, mode); return true;
      });
      assert.equal(unexpectedCloses, mode === modes[0] ? 1 : 0);
      assert.equal(m.state.receipts[0].ok, false); assert.equal(m.state.receipts[0].workCompleted, false);
      assert.equal(m.state.receipts[0].process.groupAbsent, true);
      assert.ok(!JSON.stringify(m.state.receipts).includes('PRIVATE_CANARY'));
      await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
      await owner.close();
    }
  } finally { await f.close(); }
});

test('retired phase callbacks remain inert during cleanup and a later active phase', async () => {
  const f = await privateSource(), m = model(f.api); let old, lateCloses = 0;
  try {
    const owner = await f.api.__create(m.options, m.ops);
    const late = () => {
      old.added({ close: async () => { lateCloses++; } });
      old.navigated({ url: () => 'PRIVATE_CANARY stale frame' });
    };
    await owner.runPhase('import', async ({ page }) => {
      old = { page, context: m.state.context, added: m.state.context.listeners('page')[0], navigated: page.listeners('framenavigated')[0] };
      const off = m.state.context.off.bind(m.state.context);
      m.state.context.off = (name, listener) => { late(); return off(name, listener); };
    }, m.observe);
    assert.equal(old.context.listenerCount('page'), 0); assert.equal(old.page.listenerCount('framenavigated'), 0);
    late();
    await owner.runPhase('verify', async () => { late(); }, m.observe);
    assert.equal(lateCloses, 0); assert.ok(m.state.receipts.every(row => row.ok));
    await owner.close();
  } finally { await f.close(); }
});

test('active second-phase violations remain enforced after first-phase listener retirement', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    const owner = await f.api.__create(m.options, m.ops);
    await owner.runPhase('import', async () => {}, m.observe);
    await assert.rejects(owner.runPhase('verify', async ({ page }) => {
      page.emit('framenavigated', { url: () => 'PRIVATE_CANARY active second-phase frame' });
    }, m.observe), error => {
      safeRefusal(error); assert.equal(f.api.nativeSettlementRecoveryBrowserRefusal(error)?.stage, 'unexpected-subframe'); return true;
    });
    assert.equal(m.state.receipts[0].ok, true); assert.equal(m.state.receipts[1].ok, false);
    assert.ok(m.state.receipts.every(row => row.process.groupAbsent && row.process.cdpDisconnected));
    await owner.close();
  } finally { await f.close(); }
});

test('both listener detach attempts occur and a detach error remains a retirement failure', async () => {
  const f = await privateSource(), m = model(f.api); let otherDetached = false, lateCloses = 0, captured;
  try {
    const owner = await f.api.__create(m.options, m.ops);
    await assert.rejects(owner.runPhase('import', async ({ page }) => {
      captured = m.state.context.listeners('page')[0];
      m.state.context.off = () => { captured({ close: async () => { lateCloses++; } }); throw Error('PRIVATE_CANARY detach'); };
      const off = page.off.bind(page);
      page.off = (name, listener) => { otherDetached = true; return off(name, listener); };
    }, m.observe), safeRefusal);
    captured({ close: async () => { lateCloses++; } });
    assert.equal(lateCloses, 0); assert.equal(otherDetached, true);
    const receipt = m.state.receipts[0];
    assert.equal(receipt.ok, false); assert.equal(receipt.process.groupAbsent, true);
    assert.ok(receipt.attempts.some(row => row.stage === 'page-observer-retirement' && !row.ok));
    assert.ok(!JSON.stringify(receipt).includes('PRIVATE_CANARY'));
    await assert.rejects(owner.close(), safeRefusal);
  } finally { await f.close(); }
});


test('exact owned page closes after observer retirement and before browser request, with natural grace before signals', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    m.state.cdpNoExit = true; m.state.onSleep = now => { if (m.state.cdpAcknowledged && now >= 250 && m.state.alive) m.state.finishNatural(); };
    const owner = await f.api.__create(m.options, m.ops);
    const receipt = await owner.runPhase('import', async () => {}, m.observe);
    assert.deepEqual(m.state.observersAtPageClose, [0, 0]); assert.deepEqual(m.state.retirementOrder, ['owned-page-close', 'browser-close']);
    assert.equal(m.state.pageCloseCalls, 1); assert.equal(receipt.ownedPageTerminal, true); assert.equal(receipt.naturalExit, true);
    assert.equal(receipt.process.exitCode, 0); assert.equal(receipt.process.exitSignal, null);
    assert.deepEqual(receipt.attemptedSignals, []); assert.deepEqual(m.state.signals, []); assert.ok(m.state.clock >= 250 && m.state.clock < 2000);
    assert.equal(receipt.ok, true); await owner.close();
  } finally { await f.close(); }
});

test('acknowledged browser close without natural exit waits grace then forces cleanup and refuses verify', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    m.state.cdpNoExit = true; const signal = m.ops.signalGroup; let firstSignalAt;
    m.ops.signalGroup = (pid, name) => { firstSignalAt ??= m.state.clock; signal(pid, name); };
    const owner = await f.api.__create(m.options, m.ops);
    await assert.rejects(owner.runPhase('import', async () => {}, m.observe), safeRefusal);
    const receipt = m.state.receipts[0]; assert.ok(firstSignalAt >= 2000); assert.equal(receipt.workCompleted, true);
    assert.equal(receipt.naturalExit, false); assert.equal(receipt.ok, false); assert.equal(receipt.profile.retained, true);
    assert.deepEqual(receipt.attemptedSignals, ['SIGTERM']); assert.equal(receipt.process.exitSignal, 'SIGTERM');
    assert.equal(receipt.process.directChildTerminal, true); assert.equal(receipt.process.groupAbsent, true);
    assert.ok(receipt.attempts.some(row => row.stage === 'natural-exit' && !row.ok));
    await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal); await assert.rejects(owner.close(), safeRefusal);
  } finally { await f.close(); }
});

test('already natural terminal skips RPC, while an immediate close race records a non-success observation', async () => {
  const f = await privateSource();
  try {
    for (const mode of ['before-rpc', 'rpc-race']) {
      const m = model(f.api);
      if (mode === 'before-rpc') m.state.onOwnedPageClosed = () => m.state.finishNatural(); else m.state.cdpRaceNatural = true;
      const owner = await f.api.__create(m.options, m.ops), receipt = await owner.runPhase('import', async () => {}, m.observe);
      assert.equal(receipt.ok, true); assert.equal(receipt.naturalExit, true); assert.deepEqual(receipt.attemptedSignals, []);
      if (mode === 'before-rpc') assert.equal(m.state.cdpCalls ?? 0, 0);
      else {
        assert.equal(receipt.closeRaceObservation.stage, 'close-rpc-after-natural-terminal');
        assert.ok(receipt.attempts.some(row => row.stage === 'close-rpc-after-natural-terminal' && !row.ok && row.terminalObserved));
        assert.ok(!receipt.attempts.some(row => row.stage === 'cdp-close' && row.ok));
      }
      assert.ok(!JSON.stringify(receipt).includes('PRIVATE_CANARY')); await owner.close();
    }
  } finally { await f.close(); }
});

test('a real RPC refusal is not erased by later natural exit or abnormal child close', async () => {
  const f = await privateSource();
  try {
    for (const mode of ['later-exit', 'nonzero-exit', 'signal-exit']) {
      const m = model(f.api);
      if (mode === 'later-exit') { m.state.cdpThrows = true; m.state.onSleep = () => { if (m.state.alive) m.state.finishNatural(); }; }
      else { m.state.cdpNoExit = true; m.state.onSleep = () => { if (m.state.alive) m.state.finishNatural(mode === 'nonzero-exit' ? 1 : null, mode === 'signal-exit' ? 'SIGTERM' : null); }; }
      const owner = await f.api.__create(m.options, m.ops);
      await assert.rejects(owner.runPhase('import', async () => {}, m.observe), safeRefusal);
      const receipt = m.state.receipts[0]; assert.equal(receipt.ok, false); assert.equal(receipt.closeRaceObservation, null);
      assert.ok(receipt.attempts.some(row => row.stage === (mode === 'later-exit' ? 'cdp-close' : 'natural-exit') && !row.ok));
      await assert.rejects(owner.close(), safeRefusal);
    }
  } finally { await f.close(); }
});

test('held or rejected exact page close stays owned and all other retirement still runs', async () => {
  const f = await privateSource();
  try {
    for (const reject of [false, true]) {
      const m = model(f.api), gate = deferred(); m.state.pageCloseGate = gate; m.state.pageCloseReject = reject;
      const owner = await f.api.__create(m.options, m.ops); let settled = false;
      const raw = owner.runPhase('import', async () => {}, m.observe);
      const run = (reject ? assert.rejects(raw, safeRefusal) : raw).then(() => { settled = true; });
      await until(() => m.state.pageCloseEntered); assert.equal(settled, false); assert.equal(m.state.cdpCalls ?? 0, 0);
      gate.resolve(); await run; assert.equal(m.state.pageCloseCalls, 1); assert.equal(m.state.cdpCalls, 1);
      assert.equal(m.state.receipts[0].process.groupAbsent, true);
      if (reject) await assert.rejects(owner.close(), safeRefusal); else await owner.close();
    }
  } finally { await f.close(); }
});

test('fixed unexpected-page classification reports no raw URL or URL digest and never admits a page', async () => {
  const f = await privateSource();
  try {
    const origin = `chrome-extension://${'a'.repeat(32)}`;
    const current = origin + '/recovery.html?phase=verify', prior = origin + '/recovery.html?phase=import';
    for (const [url, label] of [['about:blank', 'aboutblank'], [current, 'currentRecovery'], [prior, 'priorImport'], ['chrome://newtab/', 'chromeNewTab'], ['chrome://new-tab-page/', 'chromeNewTab'], ['PRIVATE_CANARY foreign URL', 'other'], [undefined, 'unavailable']]) {
      const m = model(f.api), owner = await f.api.__create(m.options, m.ops);
      await owner.runPhase('import', async () => {}, m.observe);
      let closes = 0;
      await assert.rejects(owner.runPhase('verify', async () => {
        m.state.context.emit('page', { url: () => { if (url === undefined) throw Error('PRIVATE_CANARY getter'); return url; }, close: async () => { closes++; } });
      }, m.observe), error => { safeRefusal(error); assert.equal(f.api.nativeSettlementRecoveryBrowserRefusal(error).stage, 'unexpected-page'); return true; });
      const receipt = m.state.receipts[1]; assert.deepEqual(receipt.pageDiagnostic, { phase: 'verify', progressStage: 'work', pageClass: label });
      assert.equal(closes, 1); assert.equal(receipt.ok, false); assert.ok(!JSON.stringify(receipt).includes('PRIVATE_CANARY'));
      if (typeof url === 'string') assert.ok(!JSON.stringify(receipt).includes(createHash('sha256').update(url).digest('hex')));
      assert.deepEqual(Object.keys(receipt.pageDiagnostic).sort(), ['pageClass', 'phase', 'progressStage'].sort()); await owner.close();
    }
  } finally { await f.close(); }
});


test('TERM and KILL fallback remain attempted after grace and cannot qualify nominal work', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    m.state.cdpNoExit = true; m.state.ignoreTerm = true; const owner = await f.api.__create(m.options, m.ops);
    await assert.rejects(owner.runPhase('import', async () => {}, m.observe), safeRefusal);
    const receipt = m.state.receipts[0]; assert.deepEqual(receipt.attemptedSignals, ['SIGTERM', 'SIGKILL']);
    assert.equal(receipt.process.exitSignal, 'SIGKILL'); assert.equal(receipt.process.groupAbsent, true);
    assert.equal(receipt.profile.retained, true); assert.equal(receipt.naturalExit, false); assert.equal(receipt.ok, false);
    assert.ok(m.state.clock >= 4000 && m.state.clock < 15000); await assert.rejects(owner.close(), safeRefusal);
  } finally { await f.close(); }
});


test('terminal observation faults cannot skip browser close or replace its first caught RPC refusal', async () => {
  const f = await privateSource();
  try {
    for (const mode of ['before-rpc', 'during-rpc-refusal']) {
      const m = model(f.api), probe = m.ops.groupPresent; let threw = false;
      const first = f.api.__failure('identity-worker');
      if (mode === 'during-rpc-refusal') { m.state.cdpRaceNatural = true; m.state.cdpCause = first; }
      m.ops.groupPresent = pid => {
        if (!threw && (mode === 'before-rpc' && m.state.pageCloseEntered || mode === 'during-rpc-refusal' && m.state.cdpCalls)) {
          threw = true; throw Error('PRIVATE_CANARY group observation');
        }
        return probe(pid);
      };
      const owner = await f.api.__create(m.options, m.ops);
      await assert.rejects(owner.runPhase('import', async () => {}, m.observe), error => {
        safeRefusal(error);
        if (mode === 'during-rpc-refusal') assert.equal(f.api.nativeSettlementRecoveryBrowserRefusal(error).stage, 'identity-worker');
        return true;
      });
      const receipt = m.state.receipts[0]; assert.equal(threw, true); assert.equal(m.state.cdpCalls, 1);
      assert.equal(receipt.ok, false); assert.equal(receipt.closeRaceObservation, null); assert.equal(receipt.profile.retained, true);
      assert.ok(!JSON.stringify(receipt).includes('PRIVATE_CANARY')); await assert.rejects(owner.close(), safeRefusal);
    }
  } finally { await f.close(); }
});


test('natural terminal eligibility never probes an unreaped or unsuccessfully closed child', async () => {
  const f = await privateSource();
  try {
    let probes = 0;
    const original = {child: {}, directTerminal: true, exitCode: 0, exitSignal: null, attemptedSignals: [],
      group: {observe() { probes++; throw Object.assign(Error('PRIVATE_CANARY premature observation'), {code: 'EPERM'}); }}};
    for (const changed of [{child: undefined}, {directTerminal: false}, {exitCode: null}, {exitCode: 1}, {exitSignal: 'SIGTERM'}, {attemptedSignals: ['SIGTERM']}]) {
      assert.equal(f.api.__naturalProcessTerminal({...original, ...changed}), false);
    }
    assert.equal(probes, 0);
    assert.throws(() => f.api.__naturalProcessTerminal(original), error => error.code === 'EPERM');
    assert.equal(probes, 1);
    for (const observed of [{known: false, present: false}, {known: true, present: true}, {known: true, present: false}]) {
      assert.equal(f.api.__naturalProcessTerminal({...original, group: {observe: () => observed}}), observed.known && !observed.present);
    }
  } finally { await f.close(); }
});

test('independent actual child close precedes group observation during natural grace', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    const probe = m.ops.groupPresent; let closed = false, probes = 0;
    m.state.cdpNoExit = true;
    m.ops.groupPresent = pid => {
      probes++;
      if (!closed) throw Object.assign(Error('PRIVATE_CANARY unreaped child'), {code: 'EPERM'});
      return probe(pid);
    };
    m.state.onSleep = now => { if (now >= 250 && !closed) m.state.finishNatural(); };
    const owner = await f.api.__create(m.options, m.ops);
    const receipt = await owner.runPhase('import', async () => {
      m.state.child.once('close', () => { closed = true; });
    }, m.observe);
    assert.equal(closed, true); assert.ok(probes > 0); assert.ok(m.state.clock >= 250 && m.state.clock < 2000);
    assert.equal(receipt.ok, true); assert.equal(receipt.naturalExit, true);
    assert.equal(receipt.process.directChildTerminal, true); assert.equal(receipt.process.groupAbsent, true);
    assert.deepEqual(m.state.signals, []); await owner.close();
  } finally { await f.close(); }
});

test('EPERM after actual child close remains unknown despite later absent observations', async () => {
  const f = await privateSource(), m = model(f.api);
  try {
    const probe = m.ops.groupPresent; let closed = false, refused = false;
    m.ops.groupPresent = pid => {
      assert.equal(closed, true);
      if (!refused) { refused = true; throw Object.assign(Error('PRIVATE_CANARY post-close permission'), {code: 'EPERM'}); }
      return probe(pid);
    };
    const owner = await f.api.__create(m.options, m.ops);
    await assert.rejects(owner.runPhase('import', async () => {
      m.state.child.once('close', () => { closed = true; });
    }, m.observe), safeRefusal);
    assert.equal(refused, true); const receipt = m.state.receipts[0];
    assert.equal(receipt.process.directChildTerminal, true); assert.equal(receipt.process.groupAbsent, false);
    assert.equal(receipt.ok, false); assert.equal(receipt.profile.retained, true);
    assert.ok(receipt.attempts.some(row => row.cause?.code === 'EPERM')); assert.deepEqual(m.state.signals, []);
    await assert.rejects(owner.runPhase('verify', async () => {}, m.observe), safeRefusal);
    await assert.rejects(owner.close(), safeRefusal);
  } finally { await f.close(); }
});

test('only the dedicated cold verifier can issue one existing-account login then one Litecoin evidence request',async()=>{
  const f=await privateSource();
  try{
    for(const mode of ['allowed','duplicate','reversed','off-origin','redirect','wrong-frame','method','during-import','offline']){
      const m=model(f.api),manifest=mode==='offline'?f.api.NATIVE_SETTLEMENT_RECOVERY_MANIFEST:f.api.NATIVE_CREATED_COLD_VERIFICATION_MANIFEST;
      m.state.manifest=manifest;
      const owner=await f.api.__create(m.options,m.ops,manifest);
      const send=(page,path,invalid)=>{
        let allowed=false;
        const request={url:()=>path,method:()=>invalid==='method'?'GET':'POST',resourceType:()=>'fetch',frame:()=>invalid==='wrong-frame'?{}:page.mainFrame(),
          isNavigationRequest:()=>false,redirectedFrom:()=>invalid==='redirect'?{}:null};
        m.state.http({request:()=>request,continue(){allowed=true;},abort(){}});
        return allowed;
      };
      const login='https://api.smirk.cash/api/v1/auth/nostr',ltc='https://api.smirk.cash/api/v1/wallet/utxo/ltc_evidence';
      if(mode==='during-import'){
        await assert.rejects(owner.runPhase('import',async({page})=>assert.equal(send(page,login),false),m.observe));
      }else{
        await owner.runPhase('import',async()=>{},m.observe);
        const work=owner.runPhase('verify',async({page})=>{
          if(mode==='allowed'||mode==='duplicate'){
            assert(send(page,login));assert(send(page,ltc));if(mode==='duplicate')assert(!send(page,ltc));return;
          }
          assert(!send(page,mode==='reversed'?ltc:mode==='off-origin'?login.replace('api.smirk.cash','example.invalid'):login,mode));
        },m.observe);
        if(mode==='allowed')assert((await work).ok);else await assert.rejects(work);
      }
      await owner.close();
    }
  }finally{await f.close();}
});
