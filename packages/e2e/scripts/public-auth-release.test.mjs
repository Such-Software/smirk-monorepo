/** Actual outer entrypoint, with inert child-only dependencies and owned local processes. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENTRY = fileURLToPath(new URL('./public-auth-release.mjs', import.meta.url));
const FIXTURES = new URL('../fixtures/', import.meta.url).href;
const CANARY = 'outer inert dependency diagnostic must stay private';
const sha = character => character.repeat(64);
const preload = `
import fs from 'node:fs';
import cp from 'node:child_process';
import dns from 'node:dns/promises';
import Module, { registerHooks, syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { RELEASE } from ${JSON.stringify(new URL('../fixtures/fundless-release.mjs', import.meta.url).href)};
import { publicAuthBinding } from ${JSON.stringify(new URL('../fixtures/public-auth-owner-ipc.mjs', import.meta.url).href)};
const ROOT = process.env.OWNED_OUTER_ROOT, FIXTURE = process.env.OWNED_OUTER_FIXTURE, MODE = process.env.OWNED_OUTER_CASE;
const CANARY = ${JSON.stringify(CANARY)};
const original = { spawn: cp.spawn, execFileSync: cp.execFileSync, rm: fs.rmSync, mkdtemp: fs.mkdtempSync, load: Module._load };
const note = { rootMinted: false, rootReplaced: false, distinctRoot: false, pgReplaced: false, distinctPG: false,
  trackerCalls: 0, drainCalls: 0, cancelInjected: false, pgRegistered: false, runtimeAttested: false, proxyClosed: false, finalSourceRefused: false, psCommands: 0, phase: 0, revocations: 0, disconnected: 0, rmRoot: 0, rmReplacement: 0, pgCommands: 0, cargo: 0, sandbox: 0, lookups: 0, resolverCreated: 0, resolverConfigured: 0, resolverQueries: 0, resolverCanceled: 0, dnsBindingReached: false, dnsPinnedAgreement: false, lateReplies: 0, clockAdvanced: false, spawns: 0, childrenExited: 0 };
const children = new Map();
function checkpoint(phase) { note.phase = phase; }
const identity = path => { const value = fs.lstatSync(path); return [value.dev, value.ino, value.uid, value.gid, value.mode].join(':'); };
const failure = owned => Object.assign(new Error(CANARY), owned ? { ownedProcessesRemaining: true } : {});
function replaceRoot(keepPG = false) {
  const before = fs.lstatSync(ROOT);
  fs.renameSync(ROOT, ROOT + '-held'); fs.mkdirSync(ROOT, { mode: 0o700 }); fs.chmodSync(ROOT, 0o700);
  if (keepPG) fs.renameSync(join(ROOT + '-held', 'postgres'), join(ROOT, 'postgres'));
  const after = fs.lstatSync(ROOT);
  note.rootReplaced = true; note.distinctRoot = before.dev !== after.dev || before.ino !== after.ino;
}
fs.mkdtempSync = prefix => {
  if (prefix !== '/private/tmp/smirk-fundless-' || note.rootMinted) throw failure(false);
  note.rootMinted = true; return ROOT;
};
fs.rmSync = (path, options) => {
  if (path !== ROOT) throw failure(false);
  note.rmRoot++; if (note.rootReplaced) note.rmReplacement++;
  return original.rm(path, options);
};
cp.execFileSync = (file, args) => {
  if (file === '/usr/bin/git') {
    if (args.includes('rev-parse')) return RELEASE.backendSource + '\\n';
    if (args.includes('status')) return '';
  }
  if (file === '/bin/ps') {
    const pid = Number(args.at(-1)); if (!children.has(pid)) throw failure(false);
    note.psCommands++; return String(pid) + ' Mon Jan  1 00:00:00 2024\\n';
  }
  if (file === '/usr/bin/python3') return JSON.stringify({ deploymentVerified: true, planSha256: 'a'.repeat(64), completionSha256: 'b'.repeat(64) });
  throw failure(false);
};
cp.spawn = (file, args, options) => {
  if (file !== '/usr/bin/sandbox-exec' || !['--owned-public-auth-runtime', '--owned-public-auth-proxy'].includes(args.at(-1))) throw failure(false);
  note.spawns++;
  // Keep inert descendants inside this test's one owned process group. No real
  // native profile, browser or backend is invoked by the loader fixture.
  const child = original.spawn(process.execPath, ['-e', 'process.on("message", value => { if (value?.close === true) process.exit(0); }); process.on("disconnect", () => process.exit(0)); if (process.connected) process.send({ready:true}); else process.exit(0);'], { ...options, detached: false });
  const entry = { child, exited: false };
  entry.ready = new Promise((resolve, reject) => {
    child.once('message', value => value?.ready === true && Object.keys(value).length === 1 ? resolve() : reject(failure(false)));
    child.once('exit', () => reject(failure(false)));
  });
  entry.ready.catch(() => {});
  entry.stopped = new Promise(resolve => child.once('exit', () => { entry.exited = true; note.childrenExited++; resolve(); }));
  children.set(child.pid, entry); return child;
};
dns.lookup = async (host, options) => {
  if (host !== 'play.wowne.ro' || options?.all !== true || options?.family !== 4) throw failure(false);
  note.lookups++; return [{ address: MODE.startsWith('dns-') ? '192.168.99.27' : '1.1.1.1', family: 4 }];
};
const resolvers = [];
let clockAdvance = 0;
const realNow = performance.now.bind(performance);
performance.now = () => realNow() + clockAdvance;
dns.Resolver = class {
  constructor(options) {
    if (JSON.stringify(options) !== JSON.stringify({ timeout: 3000, tries: 1 })) throw failure(false);
    this.index = resolvers.length; this.pending = undefined; this.configured = false;
    resolvers.push(this); note.resolverCreated++;
  }
  setServers(servers) {
    if (JSON.stringify(servers) !== JSON.stringify([["1.1.1.1"], ["8.8.8.8"]][this.index])) throw failure(false);
    this.configured = true; note.resolverConfigured++;
    if (MODE === 'dns-setup-refusal' && this.index === 1) throw failure(false);
  }
  resolve4(host) {
    if (host !== 'play.wowne.ro' || resolvers.length !== 2 || !resolvers.every(value => value.configured)) throw failure(false);
    note.resolverQueries++;
    if (MODE === 'dns-peer-rejected' && this.index === 0) return Promise.reject(failure(false));
    if (MODE === 'dns-unknown' && this.index === 0) throw failure(false);
    if (MODE === 'dns-timeout-late' || MODE === 'dns-cancel-stalled' || MODE === 'dns-cancel' || (MODE === 'dns-peer-rejected' && this.index === 1)) {
      return new Promise((resolve, reject) => {
        this.pending = reject;
        if (MODE === 'dns-timeout-late') setTimeout(() => { note.lateReplies++; resolve(['1.1.1.1']); }, 3150);
        if (MODE === 'dns-cancel') {
          if (this.index === 1) setImmediate(() => { note.cancelInjected = true; process.kill(process.pid, 'SIGTERM'); });
          setTimeout(() => resolve(['1.1.1.1']), 30);
        }
      });
    }
    let answers = ['1.1.1.1'];
    if (MODE === 'dns-agreement') answers = this.index === 0 ? ['8.8.4.4', '1.1.1.1', '8.8.4.4'] : ['1.1.1.1', '8.8.4.4'];
    if (MODE === 'dns-private' && this.index === 0) answers = ['192.168.99.27'];
    if (MODE === 'dns-mixed' && this.index === 0) answers = ['1.1.1.1', '198.18.0.27'];
    if (MODE === 'dns-empty' && this.index === 0) answers = [];
    if (MODE === 'dns-malformed' && this.index === 0) answers = null;
    if (MODE === 'dns-mismatch' && this.index === 1) answers = ['8.8.4.4'];
    return Promise.resolve(answers).then(value => {
      if (MODE === 'dns-expired-answer' && this.index === 1) { clockAdvance = 4000; note.clockAdvanced = true; }
      return value;
    });
  }
  cancel() {
    note.resolverCanceled++;
    if (MODE !== 'dns-cancel-stalled') this.pending?.(Object.assign(failure(false), { code: 'ECANCELLED' })); this.pending = undefined;
  }
};
Module._load = function (name, ...args) {
  if (name === '@playwright/test') return { chromium: { executablePath: () => join(FIXTURE, 'inert-browser') } };
  return original.load.call(this, name, ...args);
};
syncBuiltinESMExports();
const bridge = globalThis.__ownedOuterFixture = {
  release: RELEASE, binding: context => {
    publicAuthBinding(context);
    if (MODE.startsWith('dns-')) {
      note.dnsBindingReached = true;
      note.dnsPinnedAgreement = JSON.stringify(context.addresses) === JSON.stringify(['1.1.1.1', '8.8.4.4']);
      throw failure(false); // Stop the inert agreement positive control before any public child.
    }
    return context;
  },
  source: () => {
    // This is inert branch coverage, not public runtime evidence. Even the
    // synthetic cleanup-positive cases must fail final admission before PASS.
    if (note.proxyClosed && !MODE.startsWith('cancel-drain-')) { note.finalSourceRefused = true; throw failure(false); }
    return { sha256: '1'.repeat(64) };
  }, postgres: () => '9'.repeat(64),
  assets: () => ({ manifestSha256: '2'.repeat(64) }),
  artifact: (_zip, destination) => { fs.mkdirSync(destination, { mode: 0o700 }); return { exactArtifactFixture: true }; },
  port: (() => { let value = 33000; return async () => ++value; })(),
  sandbox: async () => {
    note.sandbox++;
    if (MODE === 'sandbox-owned') throw failure(true);
    if (MODE === 'ordinary') throw failure(false);
    if (MODE === 'root-replaced') { replaceRoot(); throw failure(false); }
    return { ownedInertFixture: true };
  },
  command: async command => {
    if (command === 'cargo') { note.cargo++; if (MODE === 'cargo-owned') throw failure(true); return; }
    if (command === join(FIXTURE, 'pg-bin', 'pg_ctl')) { note.pgCommands++; return; }
    throw failure(false);
  },
  tracker: pid => {
    const entry = children.get(pid); if (!entry) throw failure(false); note.trackerCalls++;
    return { discover() {}, async terminate() {
      note.drainCalls++;
      if (MODE.startsWith('cancel-drain-') && note.proxyClosed && !note.cancelInjected) {
        note.cancelInjected = true;
        const signal = MODE === 'cancel-drain-sigint' ? 'SIGINT' : 'SIGTERM';
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(failure(true)), 1000);
          process.once(signal, () => { clearTimeout(timer); resolve(); });
          process.kill(process.pid, signal);
        });
        if (MODE === 'cancel-drain-unknown') throw failure(true);
      }
      if (!entry.exited) entry.child.kill('SIGTERM'); await entry.stopped;
    } };
  },
  bind: async (child, role, context, handlers = {}) => {
    publicAuthBinding(context);
    const entry = children.get(child.pid); if (!entry) throw failure(false); await entry.ready;
    const peer = { assertLive() { if (!child.connected || child.exitCode !== null || child.signalCode !== null) throw failure(false); },
      revoke() { note.revocations++; try { if (child.connected) child.send({close:true}, () => { try { if (child.connected) child.disconnect(); } catch {} }); } catch {} checkpoint(note.phase); },
      async request(command) {
        if (role === 'proxy') {
          if (command === 'READY') { checkpoint(1); return { ready: true }; }
          if (command === 'ARM') { checkpoint(2); return { armed: true }; }
          if (command === 'REVOKE') { checkpoint(3); return { revoked: true }; }
          if (command !== 'CLOSE') throw failure(false);
          if (MODE === 'pg-replaced') {
            const pg = join(ROOT, 'postgres'), before = fs.lstatSync(pg);
            fs.renameSync(pg, pg + '-held'); fs.mkdirSync(pg, { mode: 0o700 }); fs.chmodSync(pg, 0o700);
            fs.writeFileSync(join(pg, 'postmaster.pid'), 'replacement inert fixture\\n', { mode: 0o600 });
            const after = fs.lstatSync(pg); note.pgReplaced = true; note.distinctPG = before.dev !== after.dev || before.ino !== after.ino;
          }
          if (MODE === 'root-replaced-after-pg') replaceRoot(true);
          note.proxyClosed = true; checkpoint(4);
          return { closed: true, counts: { localAuthRequests: 1, publicTlsTunnels: 1, refusedRequests: 0 } };
        }
        if (role !== 'runtime') throw failure(false);
        if (command === 'CLOSE') { checkpoint(5); return { closed: true }; }
        if (command !== 'START') throw failure(false);
        const pg = join(ROOT, 'postgres'); fs.mkdirSync(pg, { mode: 0o700 }); fs.chmodSync(pg, 0o700);
        fs.writeFileSync(join(pg, 'postmaster.pid'), 'inert fixture, no daemon exists\\n', { mode: 0o600 });
        if (MODE !== 'pg-unregistered') {
          const ack = await handlers.PG_CREATED({ identity: identity(pg) });
          note.pgRegistered = ack?.registered === true;
        }
        if (MODE === 'runtime-no-attestation') throw failure(false);
        // The source's actual handlers validate this synthetic protocol. All PIDs
        // refer to our live inert Node child; ps is a PID-scoped loader double.
        checkpoint(6); await handlers.CLI_CREATED({ pid: child.pid }); checkpoint(7);
        await handlers.PROVE_WORKER({ pid: child.pid, cliPid: child.pid }); checkpoint(8);
        await handlers.ARM({}); await handlers.REVOKE({});
        const accepted = await handlers.RUNTIME_RESULT({ status: 'passed', scope: 'owned-public-auth-runtime', identities: 1,
          publicAuthPassed: true, continuityEqual: true, explicitPrompts: 7, requestGuardPassed: true,
          expectedPublicAccountRetention: true, serverErasurePerformed: false, localCleanupComplete: true });
        note.runtimeAttested = accepted?.accepted === true; checkpoint(9);
        return { started: true };
      },
    }; return peer;
  },
};
const mocks = new Map();
const base = ${JSON.stringify(FIXTURES)};
mocks.set(base + 'fundless-release.mjs', 'const f=globalThis.__ownedOuterFixture; export const RELEASE=f.release; export const assertFundlessEnvironment=()=>{}; export const backendBuildTarget=()=>'+JSON.stringify(join(FIXTURE,'build'))+'; export const backendBinaryProof=()=>({sha256:"'+'6'.repeat(64)+'"}); export const proveRelease=f.artifact;');
mocks.set(base + 'fundless-sandbox.mjs', 'const f=globalThis.__ownedOuterFixture; export const availablePort=f.port; export const privateCommand=f.command; export const proveSandbox=f.sandbox; export const sandboxProfile=()=>"inert-owned-profile";');
mocks.set(base + 'fundless-processes.mjs', 'export const ownedProcesses=globalThis.__ownedOuterFixture.tracker;');
mocks.set(base + 'public-auth-source.mjs', 'const f=globalThis.__ownedOuterFixture; export const publicAuthSourceProof=f.source; export const publicAuthPostgresProof=f.postgres;');
mocks.set(base + 'public-auth-assets.mjs', 'export const derivePublicAuthAssets=globalThis.__ownedOuterFixture.assets;');
mocks.set(base + 'public-auth-owner-ipc.mjs', 'const f=globalThis.__ownedOuterFixture; export const publicAuthBinding=f.binding; export const bindPublicAuthChild=f.bind;');
registerHooks({ resolve(specifier, context, next) {
  const resolved = new URL(specifier, context.parentURL ?? import.meta.url).href;
  if (mocks.has(resolved)) return { url: 'data:text/javascript,' + encodeURIComponent(mocks.get(resolved)), shortCircuit: true };
  return next(specifier, context);
} });
process.once('beforeExit', () => {
  const report = { ...note, rootExists: fs.existsSync(ROOT), heldRootExists: fs.existsSync(ROOT + '-held'),
    childrenReaped: [...children.values()].every(value => value.exited) };
  fs.writeSync(3, JSON.stringify(report) + '\\n');
});
`;

async function bounded(promise, ms = 5000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Owned outer fixture deadline refused.')), ms); })]); }
  finally { clearTimeout(timer); }
}

async function runOuter(t, mode) {
  const directory = mkdtempSync('/private/tmp/smirk-outer-fixture-'); chmodSync(directory, 0o700);
  const root = mkdtempSync('/private/tmp/smirk-fundless-'); chmodSync(root, 0o700);
  let child, exited;
  t.after(async () => {
    if (child) {
      if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGTERM');
      try { await bounded(exited, 1000); }
      catch { process.kill(-child.pid, 'SIGKILL'); await bounded(exited, 1000); }
      let gone = false;
      for (let attempt = 0; attempt < 50; attempt++) {
        try { process.kill(-child.pid, 0); }
        catch (error) { if (error.code === 'ESRCH') { gone = true; break; } throw error; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (!gone) throw new Error('Owned outer process-group cleanup unknown; fixtures retained.');
    }
    for (const path of [root, root + '-held', directory]) {
      if (!existsSync(path)) continue;
      const value = lstatSync(path);
      if (!value.isDirectory() || value.isSymbolicLink() || value.uid !== process.getuid()) throw new Error('Owned outer fixture custody unknown.');
      rmSync(path, { recursive: true });
    }
  });
  for (const name of ['backend', 'game', 'fleet', 'build', 'pg-bin']) mkdirSync(join(directory, name), { mode: 0o700 });
  for (const name of ['initdb', 'pg_ctl', 'createdb', 'psql', 'pg_dump']) {
    const path = join(directory, 'pg-bin', name); writeFileSync(path, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  }
  writeFileSync(join(directory, 'inert-browser'), 'inert nonexecuted browser fixture\n', { mode: 0o600 });
  writeFileSync(join(directory, 'release.zip'), 'inert artifact fixture\n', { mode: 0o600 });
  writeFileSync(join(directory, 'plan.json'), JSON.stringify({ fleet_commit: 'c'.repeat(40) }), { mode: 0o600 });
  writeFileSync(join(directory, 'completion.json'), '{}\n', { mode: 0o600 });
  writeFileSync(join(directory, 'preload.mjs'), preload, { mode: 0o600 });
  const selected = { sourceSha256: sha('1'), releaseZip: join(directory, 'release.zip'), backendSource: join(directory, 'backend'),
    pgBin: join(directory, 'pg-bin'), gameSource: join(directory, 'game'), fleetSource: join(directory, 'fleet'),
    deploymentPlan: join(directory, 'plan.json'), completion: join(directory, 'completion.json'),
    planSha256: sha('a'), completionSha256: sha('b'), fleetCommit: 'c'.repeat(40) };
  child = spawn(process.execPath, ['--import', pathToFileURL(join(directory, 'preload.mjs')).href, ENTRY, '--run-public-auth'], {
    cwd: directory, detached: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', HOME: directory, TMPDIR: directory, OWNED_OUTER_ROOT: root, OWNED_OUTER_FIXTURE: directory, OWNED_OUTER_CASE: mode },
  });
  child.on('error', () => {});
  exited = new Promise(resolve => child.once('exit', resolve));
  let stdout = '', stderr = '', report = '';
  const collect = (stream, append) => {
    let bytes = 0;
    stream.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 16384) { process.kill(-child.pid, 'SIGTERM'); return; }
      append(chunk.toString('utf8'));
    });
  };
  collect(child.stdout, value => { stdout += value; }); collect(child.stderr, value => { stderr += value; });
  collect(child.stdio[3], value => { report += value; });
  child.stdin.end(JSON.stringify(selected));
  try { await bounded(new Promise(resolve => child.once('close', resolve))); }
  catch { const lines = report.trim().split('\n'); const last = JSON.parse(lines.at(-1) || '{}'); throw new Error('Owned inert progress: ' + JSON.stringify(last)); }
  assert.equal(child.exitCode, 1, report); assert.equal(child.signalCode, null);
  assert.equal(stdout.includes('"status":"passed"'), false); assert.equal((stdout + stderr).includes(CANARY), false);
  for (const sentinel of ['192.168.99.27', '198.18.0.27']) assert.equal((stdout + stderr).includes(sentinel), false);
  assert.equal(report.length > 0 && report.length < 4096, true, 'actual main did not reach the inert fixture receipt');
  const observed = JSON.parse(report.trim().split('\n').at(-1));
  assert.equal(Object.values(observed).every(value => typeof value === 'boolean' || (Number.isInteger(value) && value >= 0 && value <= 64)), true);
  assert.equal(observed.rootMinted, true); assert.equal(observed.childrenReaped, true);
  return { observed, cleanupUnknown: stderr.includes('cleanup is unknown') };
}

for (const point of ['sandbox-owned', 'cargo-owned']) {
  test(`actual outer retains its fixture after ${point} reports unknown descendants`, { skip: process.platform !== 'darwin', timeout: 10000 }, async t => {
    const { observed: o, cleanupUnknown } = await runOuter(t, point);
    assert.equal(o.sandbox, 1); assert.equal(o.cargo, point === 'cargo-owned' ? 1 : 0);
    assert.equal(o.spawns, 0); assert.equal(o.lookups, 0); assert.equal(o.pgCommands, 0);
    assert.equal(o.rmRoot, 0); assert.equal(o.rootExists, true); assert.equal(cleanupUnknown, true);
  });
}

test('actual outer removes a known-owned fixture after an ordinary pre-runtime refusal', { skip: process.platform !== 'darwin', timeout: 10000 }, async t => {
  const { observed: o, cleanupUnknown } = await runOuter(t, 'ordinary');
  assert.equal(o.rmRoot, 1); assert.equal(o.rootExists, false); assert.equal(cleanupUnknown, false);
  assert.equal(o.spawns, 0); assert.equal(o.lookups, 0); assert.equal(o.pgCommands, 0);
});

test('actual outer never removes a replacement root after pre-runtime custody loss', { skip: process.platform !== 'darwin', timeout: 10000 }, async t => {
  const { observed: o, cleanupUnknown } = await runOuter(t, 'root-replaced');
  assert.equal(o.rootReplaced, true); assert.equal(o.distinctRoot, true); assert.equal(o.heldRootExists, true);
  assert.equal(o.rmRoot, 0); assert.equal(o.rmReplacement, 0); assert.equal(o.rootExists, true);
  assert.equal(o.pgCommands, 0); assert.equal(cleanupUnknown, true);
});

for (const point of ['pg-replaced', 'pg-unregistered', 'root-replaced-after-pg', 'pg-known', 'runtime-no-attestation']) {
  test(`actual outer checks retained PostgreSQL ownership before cleanup: ${point}`, { skip: process.platform !== 'darwin', timeout: 10000 }, async t => {
    const { observed: o, cleanupUnknown } = await runOuter(t, point);
    assert.equal(o.spawns, 2); assert.equal(o.childrenExited, 2); assert.equal(o.lookups, 0); assert.equal(o.resolverQueries, 2); assert.equal(o.resolverCanceled, 2);
    assert.equal(o.pgRegistered, point !== 'pg-unregistered');
    assert.equal(o.runtimeAttested, point !== 'runtime-no-attestation');
    assert.equal(o.finalSourceRefused, point !== 'runtime-no-attestation');
    if (point === 'pg-replaced') { assert.equal(o.pgReplaced, true); assert.equal(o.distinctPG, true); }
    if (point === 'root-replaced-after-pg') { assert.equal(o.rootReplaced, true); assert.equal(o.distinctRoot, true); }
    const known = point === 'pg-known';
    assert.equal(o.pgCommands, known ? 1 : 0); assert.equal(o.rmRoot, known ? 1 : 0);
    assert.equal(o.rmReplacement, 0); assert.equal(o.rootExists, !known); assert.equal(cleanupUnknown, !known);
  });
}


for (const mode of ['cancel-drain-sigterm', 'cancel-drain-sigint', 'cancel-drain-unknown']) {
  test(`actual outer rejects cancellation during provisional-result cleanup: ${mode}`, { skip: process.platform !== 'darwin', timeout: 10000 }, async t => {
    const { observed: o, cleanupUnknown } = await runOuter(t, mode);
    assert.equal(o.cancelInjected, true); assert.equal(o.runtimeAttested, true); assert.equal(o.proxyClosed, true);
    assert.equal(o.finalSourceRefused, false); assert.equal(o.childrenExited, 2);
    const unknown = mode === 'cancel-drain-unknown';
    assert.equal(cleanupUnknown, unknown); assert.equal(o.rmRoot, unknown ? 0 : 1);
    assert.equal(o.pgCommands, unknown ? 0 : 1); assert.equal(o.rootExists, unknown);
  });
}


test('actual outer uses only two fixed DNS peers and pins their normalized agreement before child launch', { skip: process.platform !== 'darwin', timeout: 10000 }, async t => {
  const { observed: o, cleanupUnknown } = await runOuter(t, 'dns-agreement');
  assert.equal(o.lookups, 0); assert.equal(o.resolverCreated, 2); assert.equal(o.resolverConfigured, 2);
  assert.equal(o.resolverQueries, 2); assert.equal(o.resolverCanceled, 2);
  assert.equal(o.dnsBindingReached, true); assert.equal(o.dnsPinnedAgreement, true);
  assert.equal(o.spawns, 0); assert.equal(o.pgCommands, 0);
  assert.equal(o.rmRoot, 1); assert.equal(o.rootExists, false); assert.equal(cleanupUnknown, false);
});

for (const mode of ['dns-private', 'dns-mixed', 'dns-empty', 'dns-malformed', 'dns-mismatch', 'dns-peer-rejected',
  'dns-unknown', 'dns-setup-refusal', 'dns-expired-answer', 'dns-timeout-late', 'dns-cancel-stalled', 'dns-cancel']) {
  test(`actual outer keeps DNS disagreement, failure, expiry and cancellation closed: ${mode}`, { skip: process.platform !== 'darwin', timeout: 10000 }, async t => {
    const { observed: o, cleanupUnknown } = await runOuter(t, mode);
    assert.equal(o.lookups, 0); assert.equal(o.resolverCreated, 2); assert.equal(o.resolverConfigured, 2);
    assert.equal(o.resolverQueries, mode === 'dns-setup-refusal' ? 0 : 2); assert.equal(o.resolverCanceled, 2);
    assert.equal(o.dnsBindingReached, false); assert.equal(o.spawns, 0); assert.equal(o.pgCommands, 0);
    assert.equal(o.rmRoot, 1); assert.equal(o.rootExists, false); assert.equal(cleanupUnknown, false);
    if (mode === 'dns-expired-answer') assert.equal(o.clockAdvanced, true);
    if (mode === 'dns-timeout-late') assert.equal(o.lateReplies, 2);
    if (mode === 'dns-cancel') assert.equal(o.cancelInjected, true);
  });
}
