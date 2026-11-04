import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { assertPrivateCapture } from '../capture-policy.mjs';

const scripts = dirname(fileURLToPath(import.meta.url));
const root = resolve(scripts, '../../..');
const scenarios = Object.freeze([
  ['storage', 'basicswap-storage.mjs'],
  ['wasm', 'basicswap-wasm.mjs'],
  ['runtime', 'basicswap-runtime.mjs'],
  ['live-transport', 'basicswap-live-transport.mjs'],
]);

export function suiteOptions(args) {
  const { values } = parseArgs({ args, options: {
    pkg: { type: 'string' }, python: { type: 'string' }, reference: { type: 'string' },
    list: { type: 'boolean', default: false },
  } });
  if (values.list) return values;
  for (const name of ['pkg', 'python', 'reference']) {
    if (!values[name] || !isAbsolute(values[name])) throw new Error(`--${name} requires an absolute path.`);
  }
  return values;
}

export function suitePlan(options) {
  return scenarios.map(([id, file]) => ({
    id, command: process.execPath,
    args: [join(scripts, file), ...(id === 'storage' ? [] : [
      '--pkg', options.pkg, '--python', options.python, '--reference', options.reference,
      '--browsers', 'chromium,firefox',
    ])],
  }));
}

/** Allow Playwright cleanup, then terminate remaining members of the owned group. */
export function runCheck(check, { timeoutMs = 300_000, cleanupGraceMs = 5_000, signal, output = 'inherit' } = {}) {
  if (process.platform === 'win32') return Promise.reject(new Error('BasicSwap suite requires a POSIX host for process-group cleanup.'));
  if (signal?.aborted) return Promise.reject(new Error('BasicSwap suite was interrupted.'));
  return new Promise((resolve, reject) => {
    const child = spawn(check.command, check.args, {
      cwd: root, detached: true, shell: false, stdio: ['ignore', output, output],
    });
    let refusal;
    let escalation;
    function signalGroup(name) {
      if (!child.pid) return;
      try { process.kill(-child.pid, name); }
      catch (error) {
        if (error.code !== 'ESRCH') refusal = new Error(`${check.id}: process-group cleanup failed (${error.code}).`);
      }
    }
    function terminate(reason) {
      if (refusal) return;
      refusal = reason;
      signalGroup('SIGTERM');
      escalation = setTimeout(() => signalGroup('SIGKILL'), cleanupGraceMs);
    }
    const interrupted = () => terminate(new Error(`${check.id}: interrupted.`));
    signal?.addEventListener('abort', interrupted, { once: true });
    const timer = setTimeout(() => terminate(new Error(`${check.id}: exceeded its execution deadline.`)), timeoutMs);
    child.once('error', (error) => { refusal = new Error(`${check.id}: process could not start (${error.code}).`); });
    child.once('close', (code, exitSignal) => {
      clearTimeout(timer); clearTimeout(escalation); signal?.removeEventListener('abort', interrupted);
      if (!refusal && code !== 0) refusal = new Error(`${check.id}: exited ${exitSignal ? `on ${exitSignal}` : `with status ${code}`}.`);
      if (refusal) { signalGroup('SIGKILL'); reject(refusal); }
      else resolve();
    });
  });
}

export async function executeSuite(plan, run = runCheck, report = console.log) {
  for (const check of plan) {
    report(`basicswap-suite: ${check.id} starting`);
    await run(check);
    report(`basicswap-suite: ${check.id} passed`);
  }
  report('basicswap-suite: fundless browser integration passed; release qualification remains separate');
}

async function preflight(options, run) {
  for (const [path, mode, label] of [
    [join(options.pkg, 'swap_core.js'), constants.R_OK, 'WASM JavaScript artifact'],
    [join(options.pkg, 'swap_core_bg.wasm'), constants.R_OK, 'WASM binary artifact'],
    [options.python, constants.X_OK, 'Python executable'],
    [join(options.reference, 'basicswap/network/nostr/client.py'), constants.R_OK, 'BasicSwap reference source'],
  ]) {
    try { await access(path, mode); }
    catch (error) { throw new Error(`${label} is unavailable (${error.code}).`); }
  }
  // EOF exercises pin, clean-checkout and dependency admission before browsers start.
  await run({ id: 'reference-admission', command: options.python,
    args: [join(root, 'crates/swap-core/tests/browser_peer.py'), '--reference', options.reference] });
}

export async function main(args) {
  const options = suiteOptions(args);
  if (options.list) {
    for (const [id] of scenarios) console.log(`basicswap-suite: ${id} (Chromium and Firefox; fundless)`);
    console.log('basicswap-suite: list only; no checks executed');
    return;
  }
  assertPrivateCapture();
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  const run = (check) => runCheck(check, { signal: controller.signal });
  try { await preflight(options, run); await executeSuite(suitePlan(options), run); }
  finally { process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => { console.error(`basicswap-suite: ${error.message}`); process.exitCode = 1; });
}
