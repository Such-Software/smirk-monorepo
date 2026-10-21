import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertFundlessEnvironment, backendBuildTarget, localEndpoint, proveRelease } from './fundless-release.mjs';
import { privateFailureReason } from './fundless-error.mjs';

test('runtime selection accepts only canonical literal loopback endpoints', () => {
  assert.equal(localEndpoint('http://127.0.0.1:18080/api/v1', '/api/v1').port, 18080);
  for (const value of [
    'https://api.smirk.cash/api/v1', 'http://localhost:18080/api/v1',
    'http://127.1:18080/api/v1', 'http://2130706433:18080/api/v1',
    'http://user@127.0.0.1:18080/api/v1', 'http://127.0.0.1:18080/api/v1?key=x',
    'http://127.0.0.1:18080/api/v1#x', 'http://127.0.0.1:80/api/v1',
    'http://127.0.0.1:18080/api/v1/', 'http://127.0.0.1:18080/../api/v1',
  ]) assert.throws(() => localEndpoint(value, '/api/v1'));
});

test('custody, funded and capture inputs refuse without reflecting their values', () => {
  for (const name of ['SMOKE_ALICE_MNEMONIC', 'E2E_WALLET_FILE', 'E2E_LIVE', 'E2E_LIVE_MONEY', 'ALLOW_PROD_WRITES', 'EXTENSION_DIST', 'DEBUG', 'NODE_OPTIONS']) {
    const sentinel = randomBytes(24).toString('hex');
    assert.throws(() => assertFundlessEnvironment({ [name]: sentinel }), error => !String(error).includes(sentinel));
  }
  assert.doesNotThrow(() => assertFundlessEnvironment({}));
});

test('a supplied zip cannot opt out of exact release binding or reflect file contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'smirk-fundless-guard-'));
  const sentinel = randomBytes(32).toString('hex');
  try {
    const zip = join(root, 'other.zip');
    writeFileSync(zip, sentinel);
    assert.throws(() => proveRelease(zip, join(root, 'dist')), error => !String(error).includes(sentinel));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unexpected subprocess errors cannot become safe merely by their prefix', () => {
  const sentinel = randomBytes(32).toString('hex');
  for (const prefix of ['The ', 'Private ', 'Fundless ']) {
    assert.equal(privateFailureReason(new Error(prefix + sentinel)).includes(sentinel), false);
  }
});

test('public compiler cache refuses shared permissions and symlink destinations', () => {
  const home = mkdtempSync(join(tmpdir(), 'smirk-build-input-'));
  try {
    const target = backendBuildTarget(home);
    assert.equal(lstatSync(target).mode & 0o077, 0);
    chmodSync(target, 0o755);
    assert.throws(() => backendBuildTarget(home));
    chmodSync(target, 0o700);
    rmSync(target, { recursive: true });
    const other = join(home, 'other'); mkdirSync(other);
    symlinkSync(other, target);
    assert.throws(() => backendBuildTarget(home));
  } finally { rmSync(home, { recursive: true, force: true }); }
});
