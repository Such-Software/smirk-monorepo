import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = resolve(dirname(fileURLToPath(import.meta.url)), '../verify-macos-release.sh');

function check(t, failure = '', managed = false) {
  const directory = mkdtempSync(join(tmpdir(), 'smirk-macos-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const app = join(directory, 'Test.app');
  mkdirSync(join(app, 'Contents/MacOS'), { recursive:true });
  if (managed) for (const name of ['smirk-desktop','smirk-connector']) {
    if (name === 'smirk-connector' && failure === 'missing-connector') continue;
    const executable = name === 'smirk-connector'
      ? '#!/bin/sh\necho "usage: smirk-connector tor --state DIR --cache DIR" >&2\n[ "$FAIL_STEP" = connector-startup ] && exit 1\nexit 2\n'
      : 'fixture';
    writeFileSync(join(app,'Contents/MacOS',name), executable, { mode:0o755 });
  }
  for (const tool of ['codesign', 'xcrun', 'spctl', 'lipo', 'otool']) {
    writeFileSync(join(directory, tool), `#!/usr/bin/env bash
set -eu
if [ '${tool}' = otool ]; then
  echo 'smirk-connector:'
  echo '  /usr/lib/libSystem.B.dylib (compatibility version 1.0.0)'
  if [ "$FAIL_STEP" = connector-dependency ]; then echo '  /usr/local/lib/extra.dylib'; fi
fi
if [ '${tool}' = lipo ] && [ "$FAIL_STEP" != lipo ]; then echo "x86_64 arm64"; fi
if [ "$FAIL_STEP" = '${tool}' ]; then echo 'fixture verification failure' >&2; exit 1; fi
if [ '${tool}' = codesign ] && [ "$1" = --display ]; then
  if [[ "$FAIL_STEP" == connector-team && "\${!#}" == */smirk-connector ]]; then echo TeamIdentifier=OTHERTEAM; else echo "TeamIdentifier=$TEST_TEAM"; fi
  echo 'Authority=Developer ID Application: Test fixture'
  echo 'CodeDirectory v=20500 flags=0x10000(runtime)'
fi
`, { mode: 0o755 });
  }
  return spawnSync('bash', [script, app, ...(managed ? ['--managed-tor'] : [])], {
    encoding: 'utf8', env: {
      ...process.env, PATH: `${directory}:${process.env.PATH}`,
      APPLE_TEAM_ID: 'TESTTEAM', TEST_TEAM: failure === 'wrong-team' ? 'OTHERTEAM' : 'TESTTEAM',
      FAIL_STEP: failure,
    },
  });
}

test('macOS release requires all signing, staple, and Gatekeeper checks', (t) => {
  const result = check(t);
  assert.equal(result.status, 0, result.stderr);
});

for (const failure of ['codesign', 'xcrun', 'spctl', 'wrong-team']) {
  test(`macOS release refuses ${failure} verification failure`, (t) => {
    const result = check(t, failure);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /verify-macos-release:/);
  });
}

test('managed Tor verifies the wallet and nested connector on both architectures', (t) => {
  const result = check(t,'',true);
  assert.equal(result.status, 0, result.stderr);
  for (const failure of ['missing-connector','connector-team','lipo','otool','connector-dependency','connector-startup']) {
    assert.notEqual(check(t,failure,true).status, 0, failure);
  }
});
