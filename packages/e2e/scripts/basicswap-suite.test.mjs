import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { executeSuite, main, runCheck, suiteOptions, suitePlan } from './basicswap-suite.mjs';

const options = { pkg: '/fixture/pkg with spaces', python: '/fixture/python', reference: '/fixture/reference' };

test('suite requires explicit artifacts and refuses a partial browser selection', () => {
  assert.throws(() => suiteOptions([]));
  assert.throws(() => suiteOptions(['--pkg', 'relative', '--python', options.python, '--reference', options.reference]));
  assert.throws(() => suiteOptions(['--browsers', 'chromium']));
  assert.ok(suiteOptions(['--list']).list);
  const parsed = suiteOptions(['--pkg', options.pkg, '--python', options.python, '--reference', options.reference]);
  for (const [key, value] of Object.entries(options)) assert.equal(parsed[key], value);
  assert.equal(parsed.list, false);
});

test('suite includes every implemented browser layer with explicit reference inputs', async () => {
  const plan = suitePlan(options);
  for (const id of ['storage', 'wasm', 'runtime', 'live-transport']) {
    const check = plan.find((item) => item.id === id);
    assert.ok(check, `Missing ${id} coverage.`);
    await access(check.args[0]);
    assert.equal(check.command, process.execPath);
    if (id !== 'storage') {
      for (const name of ['pkg', 'python', 'reference']) assert.equal(check.args[check.args.indexOf(`--${name}`) + 1], options[name]);
      assert.equal(check.args[check.args.indexOf('--browsers') + 1], 'chromium,firefox');
    }
  }
});

test('failure stops the suite and cannot produce aggregate success', async () => {
  const events = []; const reports = [];
  await assert.rejects(executeSuite([{ id: 'ok' }, { id: 'broken' }, { id: 'unreached' }], async ({ id }) => {
    events.push(id); if (id === 'broken') throw new Error('controlled refusal');
  }, (line) => reports.push(line)));
  assert.deepEqual(events, ['ok', 'broken']);
  assert.ok(reports.some((line) => line.includes('ok passed')));
  assert.ok(!reports.some((line) => line.includes('broken passed') || line.includes('integration passed')));
});

test('the suite runs one check at a time and reports success only after completion', async () => {
  let active = false; let complete = false; const reports = [];
  await executeSuite([{ id: 'one' }, { id: 'two' }], async () => {
    assert.ok(!active); active = true;
    await new Promise((resolve) => setTimeout(resolve, 5));
    active = false; complete = true;
  }, (line) => { if (line.includes('passed')) assert.ok(complete && !active); reports.push(line); });
  assert.ok(reports.at(-1).includes('fundless browser integration passed'));
});

test('process result, not emitted text, determines success', async () => {
  await runCheck({ id: 'success', command: process.execPath, args: ['-e', 'process.exit(0)'] }, { output: 'ignore' });
  await assert.rejects(runCheck({ id: 'failure', command: process.execPath,
    args: ['-e', 'console.log("passed");process.exit(7)'] }, { output: 'ignore' }), /status 7/);
});

test('an absent executable and prior cancellation refuse', async () => {
  await assert.rejects(runCheck({ id: 'missing', command: '/nonexistent/smirk-fixture', args: [] }, { output: 'ignore' }), /ENOENT/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runCheck({ id: 'cancelled', command: process.execPath, args: ['-e', 'process.exit(0)'] },
    { output: 'ignore', signal: controller.signal }), /interrupted/);
});

test('capture admission refuses debug logging before artifacts or peers are opened', async () => {
  const previous = process.env.PWDEBUG;
  process.env.PWDEBUG = '1';
  try {
    await assert.rejects(main(['--pkg', options.pkg, '--python', options.python, '--reference', options.reference]), /refuses debug logging/);
  } finally {
    if (previous === undefined) delete process.env.PWDEBUG;
    else process.env.PWDEBUG = previous;
  }
});

async function waitForFile(path, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { return await readFile(path, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Process fixture did not reach its expected state.');
}

test('cancellation permits cleanup of an independently detached browser process', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smirk-suite-process-'));
  const ready = join(dir, 'ready'); const stopped = join(dir, 'stopped');
  const childCode = `const fs=require('node:fs');process.on('SIGTERM',()=>{fs.writeFileSync(process.argv[2],'stopped');process.exit(0)});fs.writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)`;
  const parentCode = `const child=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(childCode)},...process.argv.slice(1)],{detached:true,stdio:'ignore'});process.on('SIGTERM',()=>{child.once('close',()=>process.exit(0));child.kill('SIGTERM')});setInterval(()=>{},1000)`;
  const controller = new AbortController(); let pid;
  const result = assert.rejects(runCheck({ id: 'cancelled', command: process.execPath, args: ['-e', parentCode, ready, stopped] },
    { output: 'ignore', timeoutMs: 15_000, signal: controller.signal }), /interrupted/);
  try {
    pid = Number(await waitForFile(ready)); assert.ok(pid > 0);
    controller.abort(); await result;
    assert.equal(await waitForFile(stopped, 1_000), 'stopped');
  } finally {
    controller.abort(); await result;
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    await rm(dir, { recursive: true, force: true });
  }
});

test('deadline refuses a process that never completes', async () => {
  await assert.rejects(runCheck({ id: 'deadline', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] },
    { output: 'ignore', timeoutMs: 100 }), /deadline/);
});

test('cancellation escalates when the check ignores graceful termination', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smirk-suite-stubborn-'));
  const marker = join(dir, 'ready');
  const code = `process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(process.argv[1],'ready');setInterval(()=>{},1000)`;
  const controller = new AbortController();
  const result = assert.rejects(runCheck({ id: 'stubborn', command: process.execPath, args: ['-e', code, marker] },
    { output: 'ignore', timeoutMs: 15_000, cleanupGraceMs: 100, signal: controller.signal }), /interrupted/);
  try { await waitForFile(marker); controller.abort(); await result; }
  finally { controller.abort(); await result; await rm(dir, { recursive: true, force: true }); }
});
