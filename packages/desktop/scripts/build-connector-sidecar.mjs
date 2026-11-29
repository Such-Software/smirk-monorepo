import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('../', import.meta.url));
const crate = resolve(here, '../../crates/smirk-connector');
const target = process.argv[2] || execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: ([\w.-]+)$/m)?.[1];
if (!target || !/^[a-zA-Z0-9_]+(?:-[a-zA-Z0-9_]+)+$/.test(target)) throw Error('Expected a Rust target triple');
const cache = resolve(process.env.SMIRK_CONNECTOR_TARGET_DIR || process.env.CARGO_TARGET_DIR || join(crate, 'target'));
const output = join(here, 'src-tauri/binaries');
mkdirSync(output, { recursive: true });
function build(triple) {
  const suffix = triple.includes('-windows-') ? '.exe' : '';
  const args = ['rustc', '--locked', '--release', '--manifest-path', join(crate, 'Cargo.toml'),
    '--target-dir', cache, '--target', triple, '--bin', 'smirk-connector'];
  // linuxdeploy sets this runpath on AppDir executables. Link it into the
  // original ELF so the Debian and AppImage packages retain identical bytes.
  if (triple === 'x86_64-unknown-linux-gnu') {
    args.push('--', '-C', 'link-arg=-Wl,-rpath,$ORIGIN/../lib');
  }
  execFileSync('cargo', args, { stdio: 'inherit' });
  const sidecar = join(output, 'smirk-connector-' + triple + suffix);
  copyFileSync(join(cache, triple, 'release', 'smirk-connector' + suffix), sidecar);
  return sidecar;
}
if (target === 'universal-apple-darwin') {
  const arm = build('aarch64-apple-darwin');
  const intel = build('x86_64-apple-darwin');
  const sidecar = join(output, 'smirk-connector-' + target);
  execFileSync('lipo', ['-create', arm, intel, '-output', sidecar], { stdio: 'inherit' });
  const slices = execFileSync('lipo', ['-archs', sidecar], {encoding:'utf8'}).trim().split(/\s+/).sort();
  if (slices.join(' ') !== 'arm64 x86_64') throw Error('The packaged connector needs both macOS architectures');
} else {
  build(target);
}
