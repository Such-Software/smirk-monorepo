// Smoke-test native messaging over stdio in the packaged wallet, before GUI startup.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [binary, option] = process.argv.slice(2);
if (!binary || (option && option !== '--check-registration')) {
  throw new Error('Usage: node verify-browser-status-host.mjs <packaged wallet> [--check-registration]');
}
const executable = realpathSync(binary);
const origin = 'chrome-extension://mbohhckapcchfmanheggbkekofhajnci/';
const host = 'cash.smirk.wallet_status';
const profile = mkdtempSync(join(tmpdir(), 'smirk-host-'));
const env = {
  ...process.env,
  APPIMAGE_EXTRACT_AND_RUN: '1',
  XDG_CONFIG_HOME: profile,
  XDG_DATA_HOME: profile,
};

try {
  if (option) {
    assert.equal(process.platform, 'linux', 'Registration smoke check requires an isolated Linux config directory.');
    for (const [browser, directory] of [['chrome', 'google-chrome'], ['brave', 'BraveSoftware/Brave-Browser']]) {
      const created = run(['--register-browser-status-host', browser]);
      assert.equal(created.status, 0, created.stderr.toString());
      const manifest = JSON.parse(readFileSync(join(profile, directory, 'NativeMessagingHosts', host + '.json'), 'utf8'));
      assert.deepEqual(manifest, {
        name: host,
        description: 'Smirk Desktop availability',
        path: executable,
        type: 'stdio',
        allowed_origins: [origin],
      });
    }
  }

  checkReply('status', { version: 1, desktop: 'unavailable' });
  checkReply('readBackendChainsTor', { version: 1, enabledChains: null });
  for (const [caller, action] of [[origin, 'sign'], ['chrome-extension://example/', 'status']]) {
    const refused = message(caller, action);
    assert.equal(refused.status, 1, refused.stderr.toString());
    assert.equal(refused.stdout.length, 0, 'Rejected host request wrote a response.');
  }
  console.log('Packaged native host verified:', executable);
} finally {
  rmSync(profile, { recursive: true, force: true });
}

function run(args, input) {
  const result = spawnSync(executable, args, { env, input, windowsHide: true, timeout: 60_000 });
  if (result.error) throw result.error;
  return result;
}

function message(caller, action) {
  const body = Buffer.from(JSON.stringify({ version: 1, action }));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  const args = process.platform === 'win32' ? [caller, '--parent-window=0'] : [caller];
  return run(args, Buffer.concat([header, body]));
}

function checkReply(action, expected) {
  const result = message(origin, action);
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(result.stdout.readUInt32LE(), result.stdout.length - 4, 'Invalid native response frame.');
  assert.deepEqual(JSON.parse(result.stdout.subarray(4)), expected);
}
