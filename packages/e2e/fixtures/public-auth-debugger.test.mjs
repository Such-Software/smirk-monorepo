/** Opaque direct-spawn custody with owned non-browser children, including native containment. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { closeOwnedPublicBrowserResources } from './public-auth-browser.mjs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectOwnedDebugger, debuggerOwner, spawnOwnedDebugger } from './public-auth-cdp.mjs';
import { availablePort, privateCommand, sandboxProfile } from './fundless-sandbox.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const SELF = fileURLToPath(import.meta.url);
const childProgram = "const fs=require('node:fs');if(process.env.FIXTURE_LISTEN==='1'){require('node:net').createServer(c=>c.end()).listen(Number(process.env.FIXTURE_PORT),'127.0.0.1',()=>fs.writeFileSync(process.env.FIXTURE_READY,'ready',{mode:384}));}else{fs.writeFileSync(process.env.FIXTURE_READY,'ready',{mode:384});setInterval(()=>{},1000);}";

async function stop(child) {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  for (let attempt = 0; attempt < 100 && child.exitCode === null && child.signalCode === null; attempt++) await pause(20);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  for (let attempt = 0; attempt < 100 && child.exitCode === null && child.signalCode === null; attempt++) await pause(20);
  if (child.exitCode === null && child.signalCode === null) {
    const error = new Error('Owned non-browser custody cleanup unknown; fixture retained.');
    error.ownedProcessesRemaining = true; throw error;
  }
}

async function exerciseOwnedChildren(root, port) {
  const profile = join(root, 'profile'), children = [];
  mkdirSync(profile, { mode: 0o700 });
  async function start(listen = true, foreign = false) {
    const ready = join(root, 'owned-ready-' + children.length);
    const env = { FIXTURE_LISTEN: listen ? '1' : '0', FIXTURE_PORT: String(port), FIXTURE_READY: ready };
    const spawned = foreign ? { child: spawn(process.execPath, ['-e', childProgram], { stdio: 'ignore', env }) } :
      spawnOwnedDebugger({ executablePath: process.execPath, args: ['-e', childProgram], env, profile, port });
    const { child } = spawned;
    children.push(child);
    for (let attempt = 0; attempt < 100 && !existsSync(ready); attempt++) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('Owned non-browser custody child exited.');
      await pause(20);
    }
    assert.equal(existsSync(ready), true);
    return { child, binding: { profile, port, ownership: spawned.ownership } };
  }
  function lock(child) {
    const path = join(profile, 'SingletonLock');
    if (existsSync(path)) unlinkSync(path);
    // Broken symlinks do not satisfy existsSync.
    try { unlinkSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    symlinkSync('owned-fixture-' + child.pid, path);
  }
  try {
    const owned = await start(); lock(owned.child);
    assert.doesNotThrow(() => debuggerOwner(owned.binding));
    for (const forged of [{}, Object.freeze(Object.create(null)), { pid: owned.child.pid }, owned.child,
      Object.create(owned.binding.ownership)]) {
      assert.throws(() => debuggerOwner({ ...owned.binding, ownership: forged }));
    }
    assert.throws(() => debuggerOwner({ profile, port, pid: owned.child.pid }));
    assert.throws(() => debuggerOwner({ ...owned.binding, port: port === 65535 ? port - 1 : port + 1 }));
    assert.throws(() => debuggerOwner({ ...owned.binding, profile: root + '/other-profile' }));
    const foreign = await start(false, true);
    assert.throws(() => debuggerOwner({ ...owned.binding, ownership: foreign.child }));
    assert.throws(() => debuggerOwner({ ...owned.binding, ownership: { child: foreign.child, pid: foreign.child.pid } }));
    await stop(foreign.child);
    lock({ pid: owned.child.pid + 1 });
    assert.throws(() => debuggerOwner(owned.binding)); lock(owned.child);
    assert.doesNotThrow(() => debuggerOwner(owned.binding));
    await stop(owned.child);
    assert.throws(() => debuggerOwner(owned.binding));
    await assert.rejects(connectOwnedDebugger(owned.binding));
    // A new same-profile/port listener cannot revive the old capability, even if public
    // ChildProcess fields are made to resemble that newly live process.
    const next = await start(); lock(next.child);
    const originalPid = owned.child.pid, originalExit = owned.child.exitCode, originalSignal = owned.child.signalCode;
    owned.child.pid = next.child.pid; owned.child.exitCode = null; owned.child.signalCode = null;
    try { assert.throws(() => debuggerOwner(owned.binding)); }
    finally { owned.child.pid = originalPid; owned.child.exitCode = originalExit; owned.child.signalCode = originalSignal; }
    assert.doesNotThrow(() => debuggerOwner(next.binding));
    next.child.emit('close', 0, null);
    assert.throws(() => debuggerOwner(next.binding)); await stop(next.child);
    const errored = await start(); lock(errored.child);
    errored.child.emit('error', new Error('synthetic-owned-child-error'));
    assert.throws(() => debuggerOwner(errored.binding)); await stop(errored.child);
    const silent = await start(false); lock(silent.child);
    assert.throws(() => debuggerOwner(silent.binding)); await stop(silent.child);
    const failed = spawnOwnedDebugger({ executablePath: join(root, 'nonexistent-program'), args: [], env: {}, profile, port });
    await new Promise(resolve => failed.child.once('error', resolve));
    assert.throws(() => debuggerOwner({ profile, port, ownership: failed.ownership }));
    return { directSpawnCustodyVerified: true, forgedTokensRefused: true, foreignChildRefused: true,
      bindingMismatchRefused: true, lockMismatchRefused: true, staleOrLookalikePidRefused: true,
      errorExitCloseRevoked: true, missingListenerRefused: true };
  } finally {
    const results = await Promise.allSettled(children.map(stop));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

if (process.argv[2] === '--contained-custody') {
  const root = process.argv[3], port = Number(process.argv[4]);
  sandboxProfile([port], join(root, 'socket'));
  try {
    const result = await exerciseOwnedChildren(root, port);
    writeFileSync(join(root, 'custody-result.json'), JSON.stringify({ ...result, childCleanupCompleted: true }), { flag: 'wx', mode: 0o600 });
  } catch { console.error('Owned non-browser contained custody check refused; details withheld.'); process.exitCode = 1; }
} else {
  test('opaque direct-spawn custody refuses forged, foreign, mismatched, dead and stale ownership', { skip: process.platform !== 'darwin' }, async () => {
    const root = mkdtempSync('/private/tmp/smirk-fundless-');
    let cleanupKnown = true;
    try { assert.equal((await exerciseOwnedChildren(root, await availablePort())).directSpawnCustodyVerified, true); }
    catch (error) { cleanupKnown = !error.ownedProcessesRemaining; throw error; }
    finally { if (cleanupKnown) rmSync(root, { recursive: true, force: true }); }
  });

  test('actual owned-child capability and exact listener custody work inside unchanged native profile', { skip: process.platform !== 'darwin' }, async () => {
    const root = mkdtempSync('/private/tmp/smirk-fundless-');
    mkdirSync(join(root, 'socket'), { mode: 0o700 });
    let cleanupKnown = true;
    try {
      const port = await availablePort();
      await privateCommand('/usr/bin/sandbox-exec', ['-p', sandboxProfile([port], join(root, 'socket')),
        process.execPath, SELF, '--contained-custody', root, String(port)], {
        timeout: 20000, env: { HOME: root, TMPDIR: root, MAC_CHROMIUM_TMPDIR: root,
          PATH: '/usr/bin:/bin:/opt/homebrew/bin', PLAYWRIGHT_NO_COPY_PROMPT: '1' },
      });
      const result = JSON.parse(readFileSync(join(root, 'custody-result.json'), 'utf8'));
      for (const value of Object.values(result)) assert.equal(value, true);
      console.log(JSON.stringify({ scope: 'owned-native-profile-non-browser-capability', ...result }));
    } catch (error) { cleanupKnown = !error.ownedProcessesRemaining; throw error; }
    finally { if (cleanupKnown) rmSync(root, { recursive: true, force: true }); }
  });

  test('hung graceful close still terminates its owned non-browser child and closes both controls', { skip: process.platform !== 'darwin' }, async () => {
    const root = mkdtempSync('/private/tmp/smirk-fundless-'), profile = join(root, 'profile');
    mkdirSync(profile, { mode: 0o700 });
    const port = await availablePort(), ready = join(root, 'close-ready');
    const { child } = spawnOwnedDebugger({ executablePath: process.execPath, args: ['-e', childProgram],
      env: { FIXTURE_LISTEN: '1', FIXTURE_PORT: String(port), FIXTURE_READY: ready }, profile, port });
    let guardClosed = false, pageClosed = false, cleanupKnown = false;
    try {
      for (let attempt = 0; attempt < 100 && !existsSync(ready); attempt++) await pause(20);
      assert.equal(existsSync(ready), true);
      await assert.rejects(closeOwnedPublicBrowserResources({ browser: { close: () => new Promise(() => {}) },
        guard: { close: () => { guardClosed = true; } }, pageTransport: { close: () => { pageClosed = true; } }, child, debugPort: port }),
        error => { assert.equal(!!error.ownedProcessesRemaining, false); return error.message.includes('owned process cleanup completed'); });
      assert.equal(guardClosed, true); assert.equal(pageClosed, true);
      assert.ok(child.exitCode !== null || child.signalCode !== null);
      cleanupKnown = true;
    } finally {
      await stop(child); cleanupKnown = true;
      if (cleanupKnown) rmSync(root, { recursive: true, force: true });
    }
  });


  test('remaining owned listener keeps cleanup unknown rather than producing a pass', { skip: process.platform !== 'darwin' }, async () => {
    const root = mkdtempSync('/private/tmp/smirk-fundless-'), profile = join(root, 'profile');
    mkdirSync(profile, { mode: 0o700 });
    const port = await availablePort(), ready = join(root, 'unknown-close-ready');
    const listener = createServer(socket => socket.destroy());
    const { child } = spawnOwnedDebugger({ executablePath: process.execPath, args: ['-e', childProgram],
      env: { FIXTURE_LISTEN: '0', FIXTURE_PORT: String(port), FIXTURE_READY: ready }, profile, port });
    try {
      await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(port, '127.0.0.1', resolve); });
      for (let attempt = 0; attempt < 100 && !existsSync(ready); attempt++) await pause(20);
      assert.equal(existsSync(ready), true);
      await assert.rejects(closeOwnedPublicBrowserResources({ child, debugPort: port }), error => error.ownedProcessesRemaining === true);
    } finally {
      await stop(child);
      if (listener.listening) await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  });

}
