// Actual locked Tauri packaging of inert binaries, never a wallet or app launch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const native = join(root, 'packages/desktop/src-tauri');
const cli = join(root, 'node_modules/@tauri-apps/cli/tauri.js');
// No signing variables or other operator environment is forwarded to the CLI.
const environment = Object.fromEntries(['PATH', 'HOME', 'USER', 'TMPDIR', 'SYSTEMROOT', 'RUSTUP_HOME', 'CARGO_HOME']
  .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
const env = { ...environment, CI: 'true', CARGO_NET_OFFLINE: 'true' };
function run(command, args, cwd, extra = {}) {
  const result = spawnSync(command, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });
  assert.ifError(result.error);
  return result;
}
function metadata() {
  const result = run('cargo', ['read-manifest', '--manifest-path', join(native, 'Cargo.toml')], root);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
function packageFiles(directory, format) {
  if (format === 'app') return readdirSync(join(directory, 'macos/Public Bundle Fixture.app/Contents/MacOS'));
  const file = readdirSync(join(directory, 'deb')).find(name => name.endsWith('.deb'));
  assert.ok(file, 'actual bundler must produce a Debian package');
  const result = run('dpkg-deb', ['--contents', join(directory, 'deb', file)], root);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split('\n').filter(Boolean).map(line => line.trim().split(/\s+/).at(-1));
}

test('default bundles exclude gated native tools even when stale executable output exists', () => {
  assert.ok(['linux', 'darwin'].includes(process.platform), 'bundle fixture requires Linux or macOS packaging tools');
  const declared = metadata();
  const main = declared.targets.find(target => target.kind.includes('bin') && target.name === declared.default_run);
  const tools = declared.targets.filter(target => target.kind.includes('bin') && target.name !== main?.name);
  assert.ok(main, 'Cargo default-run must select the desktop app');
  assert.ok(tools.some(target => target.name === 'smirk-local-swap-enroll'), 'explicit qualification CLI remains declared');
  const enabled = new Set(['default']);
  for (const feature of enabled) for (const next of declared.features[feature] ?? []) enabled.add(next);
  for (const tool of tools) {
    assert.ok(tool['required-features']?.length, 'non-default tools must have an explicit feature gate');
    assert.ok(tool['required-features'].some(feature => !enabled.has(feature)), 'ordinary features must not activate native tools');
    assert.ok(existsSync(tool.src_path), 'explicit CLI source must remain available');
  }
  const locked = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages['node_modules/@tauri-apps/cli'];
  assert.equal(JSON.parse(readFileSync(join(root, 'node_modules/@tauri-apps/cli/package.json'), 'utf8')).version, locked.version);
  const format = process.platform === 'darwin' ? 'app' : 'deb';
  const excludedNames = new Set(tools.flatMap(tool => [tool.name, basename(tool.src_path, '.rs')]));
  for (const stale of [false, true]) {
    const directory = mkdtempSync(join(tmpdir(), 'smirk-default-bundle-'));
    try {
      const binaries = [main, ...tools];
      const featureNames = Object.keys(declared.features);
      let manifest = `[package]\nname=${JSON.stringify(declared.name)}\nversion="0.0.0"\nedition="2021"\ndefault-run=${JSON.stringify(declared.default_run)}\n[features]\n`;
      for (const name of featureNames) manifest += `${JSON.stringify(name)}=${JSON.stringify(declared.features[name].filter(value => featureNames.includes(value)))}\n`;
      for (const target of binaries) {
        const path = relative(native, target.src_path).split('\\').join('/');
        assert.ok(!path.startsWith('../'), 'fixture source must belong to the native package');
        manifest += `[[bin]]\nname=${JSON.stringify(target.name)}\npath=${JSON.stringify(path)}\n`;
        if (target['required-features']) manifest += `required-features=${JSON.stringify(target['required-features'])}\n`;
        mkdirSync(dirname(join(directory, path)), { recursive: true });
        writeFileSync(join(directory, path), 'fn main() {}\n');
      }
      writeFileSync(join(directory, 'Cargo.toml'), manifest);
      // Public host binary is copied, never executed. No Rust/GUI build is needed.
      mkdirSync(join(directory, 'target/release'), { recursive: true });
      copyFileSync('/usr/bin/true', join(directory, 'target/release', main.name));
      if (stale) for (const name of excludedNames) copyFileSync('/usr/bin/true', join(directory, 'target/release', name));
      writeFileSync(join(directory, 'tauri.conf.json'), JSON.stringify({
        identifier: 'example.invalid.bundlefixture', productName: 'Public Bundle Fixture', version: '0.0.0',
        bundle: { active: true, targets: [format], createUpdaterArtifacts: false, icon: [] },
      }));
      const result = run(process.execPath, [cli, 'bundle', '--bundles', format, '--no-sign', '--ci'], directory,
        { CARGO_TARGET_DIR: join(directory, 'target') });
      assert.equal(result.status, 0, result.stderr);
      const files = packageFiles(join(directory, 'target/release/bundle'), format);
      assert.ok(files.some(file => file.endsWith('/' + main.name) || file === main.name));
      for (const name of excludedNames) assert.ok(!files.some(file => file.endsWith('/' + name) || file === name), 'gated native tool must never enter an ordinary bundle');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});
