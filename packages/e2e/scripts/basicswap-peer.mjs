import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export async function bounded(operation, label, timeout = 90_000) {
  let timer;
  try { return await Promise.race([operation, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out.`)), timeout); })]); }
  finally { clearTimeout(timer); }
}
export function referencePeer(root, python, reference) {
  const child = spawn(python, [join(root, 'crates/swap-core/tests/browser_peer.py'), '--reference', reference],
    { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  const lines = createInterface({ input: child.stdout });
  let pending;
  let failure;
  child.stderr.on('data', () => {}); // Do not forward arbitrary dependency diagnostics.
  child.once('error', () => { failure = new Error('Reference peer could not start.'); pending?.reject(failure); });
  child.once('exit', (code) => { failure = new Error(`Reference peer exited with status ${code}.`); pending?.reject(failure); });
  lines.on('line', (line) => {
    if (!pending) return;
    try { pending.resolve(JSON.parse(line)); } catch { pending.reject(new Error('Reference peer returned invalid JSON.')); }
    pending = undefined;
  });
  return {
    async request(input) {
      if (failure) throw failure;
      if (pending) throw new Error('Reference request already pending.');
      const response = new Promise((resolve, reject) => { pending = { resolve, reject }; });
      child.stdin.write(JSON.stringify(input) + '\n');
      return bounded(response, 'reference response');
    },
    close() { child.stdin.end(); child.kill(); lines.close(); },
  };
}
