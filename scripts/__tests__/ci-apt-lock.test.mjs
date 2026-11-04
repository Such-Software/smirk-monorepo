import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const helper = resolve('scripts/ci/with-apt-lock.sh');
const discovered = spawnSync('/bin/sh', ['-c', 'command -v flock'], { encoding: 'utf8' });
const flock = discovered.status === 0 ? discovered.stdout.trim() : '/opt/homebrew/bin/flock';
assert.ok(existsSync(flock), 'These guards require the actual flock tool.');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'smirk-apt-lock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = join(root, 'cache');
  // XDG_CACHE_HOME is the intended cache selector; the real HOME is untouched.
  const env = { ...process.env, XDG_CACHE_HOME: cache, PATH: `${dirname(flock)}:${process.env.PATH}` };
  return { root, cache, env };
}

async function waitForFile(path) {
  const end = performance.now() + 3000;
  while (!existsSync(path)) {
    assert.ok(performance.now() < end, 'The inert transaction did not reach its expected phase.');
    await delay(10);
  }
}

function start(args, env) {
  const child = spawn('/bin/bash', [helper, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', data => { stdout += data; });
  child.stderr.on('data', data => { stderr += data; });
  return new Promise((resolveResult, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolveResult({ code, signal, stdout, stderr }));
  });
}

test('concurrent whole update/install transactions stay serialized across the intermediate wait', { timeout: 10000 }, async t => {
  const { root, cache, env } = fixture(t);
  const standIn = join(root, 'transaction.cjs');
  const trace = join(root, 'trace');
  const ready = join(root, 'ready');
  const release = join(root, 'release');
  writeFileSync(standIn, `
    const fs = require('node:fs');
    const [name, trace, ready, release] = process.argv.slice(2);
    (async () => {
      fs.appendFileSync(trace, name + ':update\\n');
      if (name === 'first') {
        fs.writeFileSync(ready, 'ready');
        const end = Date.now() + 3000;
        while (!fs.existsSync(release)) {
          if (Date.now() >= end) throw new Error('inert_transaction_release_timeout');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      }
      fs.appendFileSync(trace, name + ':install\\n');
    })().catch(error => { console.error(error.message); process.exitCode = 1; });
  `);
  const first = start([process.execPath, standIn, 'first', trace, ready, release], env);
  const children = [first];
  try {
    await waitForFile(ready);
    // An independent real flock probe must see the transaction's lock while its
    // update has finished and install is deliberately still waiting.
    const probe = spawnSync(flock, ['-n', join(cache, 'smirk-ci', 'apt.lock'), '/bin/true'], { env, encoding: 'utf8', timeout: 1000 });
    assert.equal(probe.status, 1, probe.stderr);
    const second = start([process.execPath, standIn, 'second', trace, ready, release], env);
    children.push(second);
    await delay(50);
    assert.deepEqual(readFileSync(trace, 'utf8').trim().split('\n'), ['first:update']);
    writeFileSync(release, 'release');
    for (const result of await Promise.all(children)) {
      assert.equal(result.code, 0, result.stderr);
      assert.equal(result.signal, null);
    }
    assert.deepEqual(readFileSync(trace, 'utf8').trim().split('\n'), ['first:update', 'first:install', 'second:update', 'second:install']);
  } finally {
    writeFileSync(release, 'release');
    await Promise.all(children);
  }
});

test('the trusted command receives exact argument boundaries', t => {
  const { env } = fixture(t);
  const args = ['one value', '$HOME', '; exit 99', '--literal'];
  const result = spawnSync('/bin/bash', [helper, process.execPath, '-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...args], { env, encoding: 'utf8', timeout: 3000 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), args);
});

test('child exit status and original refusal are propagated', t => {
  const { env } = fixture(t);
  const result = spawnSync('/bin/bash', [helper, '/bin/bash', '-c', 'echo inert_package_failure >&2; exit 37'], { env, encoding: 'utf8', timeout: 3000 });
  assert.equal(result.status, 37);
  assert.equal(result.stderr.trim(), 'inert_package_failure');
});

test('missing command refuses before creating the cache', t => {
  const { env, cache } = fixture(t);
  for (const args of [[], ['smirk-no-such-package-transaction-command']]) {
    const result = spawnSync('/bin/bash', [helper, ...args], { env, encoding: 'utf8', timeout: 1000 });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.trim());
    assert.equal(existsSync(cache), false);
  }
});

test('missing flock refuses before creating the cache or running the child', t => {
  const { root, env, cache } = fixture(t);
  const emptyPath = join(root, 'empty-bin'); mkdirSync(emptyPath);
  const result = spawnSync('/bin/bash', [helper, '/bin/bash', '-c', 'echo child_ran'], { env: { ...env, PATH: emptyPath }, encoding: 'utf8', timeout: 1000 });
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.trim());
  assert.equal(result.stdout, '');
  assert.equal(existsSync(cache), false);
});
