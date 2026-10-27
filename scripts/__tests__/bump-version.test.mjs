import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const shipped = [
  'package.json', 'packages/assets/package.json', 'packages/core/package.json',
  'packages/desktop/package.json', 'packages/extension/package.json',
  'packages/swap/package.json', 'packages/ui/package.json', 'packages/wasm/package.json',
  'packages/extension/manifest.json', 'packages/extension/manifest.firefox.json',
  'packages/desktop/src-tauri/tauri.conf.json',
];

test('one release version reaches desktop bundles and both browser manifests', t => {
  const directory = mkdtempSync(join(tmpdir(), 'smirk-version-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'scripts'));
  copyFileSync(join(root, 'scripts/bump-version.mjs'), join(directory, 'scripts/bump-version.mjs'));
  for (const path of shipped) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify({ version: '0.3.1', retained: path }));
  }
  const run = (...args) => spawnSync(process.execPath, [join(directory, 'scripts/bump-version.mjs'), ...args], { encoding: 'utf8' });
  const before = run('0.3.2', '--check');
  assert.notEqual(before.status, 0, 'check accepted a stale release');
  const bumped = run('0.3.2');
  assert.equal(bumped.status, 0, bumped.stderr);
  for (const path of shipped) {
    const value = JSON.parse(readFileSync(join(directory, path), 'utf8'));
    assert.equal(value.version, '0.3.2', `release version remained stale: ${path}`);
    assert.equal(value.retained, path);
  }
  const checked = run('0.3.2', '--check');
  assert.equal(checked.status, 0, checked.stderr);
});
