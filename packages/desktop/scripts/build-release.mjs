import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const buildFlags = [];
const separator = args.indexOf('--');
const options = separator < 0 ? args : args.slice(0, separator);
const targetIndex = options.findIndex((arg) => arg === '--target' || arg === '-t');
const target = targetIndex < 0
  ? options.find((arg) => arg.startsWith('--target='))?.slice('--target='.length)
  : options[targetIndex + 1];
if (targetIndex >= 0 && !target) throw Error('Expected an explicit Rust target');
const windows = target ? target.includes('-windows-') : process.platform === 'win32';
execFileSync(process.execPath, ['scripts/build-connector-sidecar.mjs', ...(target ? [target] : [])], { stdio: 'inherit' });
buildFlags.push('--features', 'native-ready-backup-file,private-transport');
if (!windows) buildFlags.push('--config', 'src-tauri/tauri.private-transport.conf.json');

const require = createRequire(import.meta.url);
execFileSync(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), 'build', ...buildFlags, ...args], { stdio: 'inherit' });
