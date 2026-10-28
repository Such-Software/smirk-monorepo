import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveTransportPeer } from './basicswap-live-peer.mjs';
import { createFixtureClock } from '../fixtures/basicswap-clock.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

test('fixed first-native hints use exact public IDs and independent chain observations', () => {
  const result = spawnSync('python3', [join(root, 'packages/e2e/fixtures/basicswap-first-native-candidates.test.py')], {
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('public LTC reconciliation runs portable decoder and proof regressions without live inputs', () => {
  const result = spawnSync('python3', [join(root, 'packages/e2e/fixtures/basicswap-ltc-reconciliation.test.py')], {
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('public WOW reconciliation runs pure recipient and accounting regressions without live inputs', () => {
  const result = spawnSync('python3', [join(root, 'packages/e2e/fixtures/basicswap-wow-reconciliation.test.py')], {
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('public settlement snapshot observer runs synthetic SQL regressions without peer data', () => {
  const result = spawnSync('python3', [join(root, 'packages/e2e/fixtures/basicswap-settlement-transactions.test.py')], {
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
});

test('transport shutdown wakes blocked and late socket readers while refusing live owners', () => {
  const result = spawnSync('python3', [join(root, 'crates/swap-core/tests/test_live_transport_shutdown.py')], {
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8', timeout: 5_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
});

async function failingPeer(stderr, { stdout = '', code = 1 } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'smirk-live-peer-error-'));
  const path = join(directory, 'crates/swap-core/tests');
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'live_transport_peer.py'),
    `import sys\nsys.stderr.write(${JSON.stringify(stderr)})\nsys.stderr.flush()\nsys.stdout.write(${JSON.stringify(stdout)})\nsys.stdout.flush()\nsys.stdin.read()\nsys.exit(${code})\n`);
  const peer = liveTransportPeer(directory, 'python3', '/unused-reference', 'ws://127.0.0.1:1');
  try { await peer.close(); return undefined; }
  catch (error) { return error.message; }
  finally { await rm(directory, { recursive: true, force: true }); }
}

test('nonzero peer shutdown reports only allowlisted class, code and errno', async () => {
  const message = await failingPeer('private dependency diagnostic must stay hidden\n'
    + JSON.stringify({ fixture_error: 'TransportShutdownError', code: 'transport_socket_shutdown_failed', errno: 5,
      detail: 'private detail must stay hidden' }) + '\n');
  assert.match(message, /status 1/);
  assert.match(message, /TransportShutdownError/);
  assert.match(message, /transport_socket_shutdown_failed/);
  assert.match(message, /errno=5/);
  assert.doesNotMatch(message, /private/);
});

test('malformed, oversized and unknown peer diagnostics never become public errors', async () => {
  for (const text of ['private raw error\n', JSON.stringify({ fixture_error: 'private', code: 'private' }) + '\n',
    'private'.repeat(400) + '\n']) {
    const message = await failingPeer(text);
    assert.match(message, /status 1/);
    assert.doesNotMatch(message, /private/);
  }
});

test('known built-in exception classes are reported without arbitrary diagnostic values', async () => {
  for (const fixture_error of ['JSONDecodeError', 'TypeError', 'KeyError', 'AttributeError', 'TimeoutError']) {
    const message = await failingPeer(JSON.stringify({ fixture_error, code: 'fixture_exception', errno: 9007199254740991,
      detail: 'private detail' }) + '\n');
    assert.ok(message.includes(fixture_error));
    assert.doesNotMatch(message, /errno=|private/);
  }
  const message = await failingPeer(JSON.stringify({ fixture_error: 'TransportShutdownError', code: 'transport_stop_failed',
    cause_class: 'TypeError', detail: 'private detail' }) + '\n');
  assert.match(message, /cause=TypeError/);
  assert.doesNotMatch(message, /private/);
});

test('a clean zero exit succeeds but cannot erase a caught protocol failure', async () => {
  assert.equal(await failingPeer('', { code: 0 }), undefined);
  const message = await failingPeer('', { stdout: 'private unsolicited response\n', code: 0 });
  assert.match(message, /Unsolicited/);
  assert.doesNotMatch(message, /private/);
  const diagnostic = await failingPeer(JSON.stringify({ fixture_error: 'RuntimeError', code: 'fixture_exception' }) + '\n',
    { code: 0 });
  assert.match(diagnostic, /RuntimeError/);
});


test('live upstream ACK time survives slow preparation and browser recovery', () => {
  let wallMilliseconds = 1_000_000;
  const clock = createFixtureClock(1000, () => wallMilliseconds);
  clock.set(1000);
  wallMilliseconds += 21_000; // Wallet startup and request work exceed the retry offset.
  const ackSent = Math.floor(wallMilliseconds / 1000);
  clock.set(1005);
  assert.ok(ackSent > clock.now(), 'a fixed five-second recovery clock leaves the real ACK in the future');
  clock.followWallClock(1005);
  assert.ok(clock.now() >= ackSent, 'live recovery must observe the upstream ACK timestamp');
  wallMilliseconds += 2000;
  const observed = clock.now();
  wallMilliseconds -= 10_000;
  assert.equal(clock.now(), observed, 'wall-clock rollback cannot regress the fixture clock');
  clock.followWallClock(observed + 5);
  assert.ok(clock.now() >= observed + 5, 'recovery retains the retry lower bound');
  clock.set(1800);
  wallMilliseconds += 60_000;
  assert.equal(clock.now(), 1800, 'synthetic reference fixtures retain their explicit fixed time');
});
