import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const buildFlags = [];
if (process.platform === 'darwin') {
  // Arguments after the separator belong to Cargo.
  const separator = args.indexOf('--');
  const options = separator < 0 ? args : args.slice(0, separator);
  const targetIndex = options.findIndex((arg) => arg === '--target' || arg === '-t');
  const target = targetIndex < 0
    ? options.find((arg) => arg.startsWith('--target='))?.slice('--target='.length)
    : options[targetIndex + 1];
  if (!target || target.endsWith('-apple-darwin')) {
    execFileSync('bash', ['scripts/build-connector-sidecar.sh', ...(target ? [target] : [])], { stdio: 'inherit' });
    buildFlags.push('--config', 'src-tauri/tauri.private-transport.conf.json', '--features', 'private-transport');
  }
}

const require = createRequire(import.meta.url);
execFileSync(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), 'build', ...buildFlags, ...args], { stdio: 'inherit' });
