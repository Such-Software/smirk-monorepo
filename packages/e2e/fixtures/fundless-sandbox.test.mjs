import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { privateCommand, sandboxProfile } from './fundless-sandbox.mjs';

test('native profile inputs cannot widen the network boundary through port or path injection', () => {
  for (const ports of [[80], [65536], ['18080'], [18080, '18081) (allow network*)']]) {
    assert.throws(() => sandboxProfile(ports, '/private/tmp/smirk-fundless-test/socket'));
  }
  for (const path of ['/tmp/socket', '/private/tmp/smirk-fundless-test/../socket', '/private/tmp/smirk-fundless-test/socket") (allow network*)']) {
    assert.throws(() => sandboxProfile([18080], path));
  }
});

test('failed child stdout and stderr remain silent while its exit code is reported', async () => {
  const sentinel = randomBytes(32).toString('hex');
  await assert.rejects(privateCommand(process.execPath, ['-e',
    'console.log(process.env.FUNDLESS_SENTINEL); console.error(process.env.FUNDLESS_SENTINEL); process.exit(17)',
  ], { env: { FUNDLESS_SENTINEL: sentinel } }), error => {
    assert.equal(String(error).includes(sentinel), false);
    assert.match(error.message, /exited 17/);
    return true;
  });
});

test('diagnostic classification retains a fixed code and discards the original stderr value', async () => {
  const sentinel = randomBytes(32).toString('hex');
  await assert.rejects(privateCommand(process.execPath, ['-e',
    'console.error("ReferenceError " + process.env.FUNDLESS_SENTINEL); process.exit(19)',
  ], { diagnose: true, env: { FUNDLESS_SENTINEL: sentinel } }), error => {
    assert.equal(String(error).includes(sentinel), false);
    assert.match(error.message, /JS_REFERENCE_ERROR/);
    return true;
  });
});

test('a child that exits cleanly after timeout cannot turn the timeout into a pass', async () => {
  await assert.rejects(privateCommand(process.execPath, ['-e',
    'process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 1000)',
  ], { timeout: 100 }), /timed out/);
});

test('timeout retains a detached grandchild group after the leader exits zero on TERM', async () => {
  const root = mkdtempSync('/private/tmp/smirk-fundless-');
  const ready = join(root, 'ready.json');
  const grandchild = `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.env.FUNDLESS_READY, JSON.stringify({ pid: process.pid })); setInterval(() => {}, 1000);`;
  const leader = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { detached: true, env: process.env, stdio: 'ignore' }); process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000);`;
  let pid;
  try {
    await assert.rejects(privateCommand(process.execPath, ['-e', leader], {
      env: { FUNDLESS_READY: ready }, timeout: 500, terminateGraceMs: 100,
    }), /timed out/);
    pid = JSON.parse(readFileSync(ready, 'utf8')).pid;
    assert.throws(() => process.kill(-pid, 0), error => error.code === 'ESRCH');
    assert.throws(() => process.kill(pid, 0), error => error.code === 'ESRCH');
  } finally {
    try { pid ??= JSON.parse(readFileSync(ready, 'utf8')).pid; process.kill(-pid, 'SIGKILL'); } catch { /* Own test group may already be reaped. */ }
    rmSync(root, { recursive: true, force: true });
  }
});
