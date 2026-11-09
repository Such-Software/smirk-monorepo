import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
const root = fileURLToPath(new URL('../../', import.meta.url));
const script = resolve(root, 'scripts/make-updater-manifest.sh');
function fixture(t, windows = true) {
  const path = mkdtempSync(join(tmpdir(), 'smirk-first-party-manifest-'));
  t.after(() => rmSync(path, {recursive:true, force:true}));
  const artifacts = [['macos', 'Smirk Wallet.app.tar.gz'], ['linux', 'Smirk Wallet_0.3.2_amd64.AppImage'],
    ...(windows ? [['windows', 'Smirk Wallet_0.3.2_x64-setup.exe']] : [])];
  const originals = new Map();
  for (const [platform, name] of artifacts) {
    const directory = join(path, platform); mkdirSync(directory);
    for (const suffix of ['', '.sig']) {
      const file = join(directory, name + suffix), bytes = Buffer.from('public fictional fixture ' + platform + suffix);
      writeFileSync(file, bytes); originals.set(file, bytes);
    }
  }
  return {path, originals, artifacts};
}
test('complete local manifest uses the owned channel and preserves every signed artifact name and byte', t => {
  const f = fixture(t), config = JSON.parse(readFileSync(resolve(root, 'packages/desktop/src-tauri/tauri.conf.json')));
  execFileSync('/bin/bash', [script, '0.3.2', '--bundle-dir', f.path], {cwd:root, stdio:'pipe'});
  const manifest = JSON.parse(readFileSync(join(f.path, 'latest.json')));
  const channel = new URL(config.plugins.updater.endpoints[0]);
  assert.equal(channel.origin, 'https://api.smirk.cash');
  for (const [target, platform] of [['darwin-aarch64','macos'], ['darwin-x86_64','macos'], ['linux-x86_64','linux'], ['windows-x86_64','windows']]) {
    const selected = manifest.platforms[target], url = new URL(selected.url);
    const artifact = f.artifacts.find(row => row[0] === platform)[1];
    assert.equal(url.origin, channel.origin);
    assert.equal(decodeURIComponent(url.pathname), '/releases/v0.3.2/' + artifact);
    assert.equal(selected.signature, readFileSync(join(f.path, platform, artifact+'.sig'), 'utf8'));
  }
  for (const [file, bytes] of f.originals) assert.deepEqual(readFileSync(file), bytes);
  for (const [platform, name] of f.artifacts) assert.deepEqual(readdirSync(join(f.path, platform)).sort(), [name, name+'.sig'].sort());
});
test('missing platform refuses the default complete manifest without renaming or modifying inputs', t => {
  const f = fixture(t, false);
  assert.throws(() => execFileSync('/bin/bash', [script, '0.3.2', '--bundle-dir', f.path], {cwd:root, stdio:'pipe'}));
  assert.equal(existsSync(join(f.path, 'latest.json')), false);
  for (const [file, bytes] of f.originals) assert.deepEqual(readFileSync(file), bytes);
});
