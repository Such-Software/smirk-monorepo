import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { bounded } from './basicswap-peer.mjs';

/** Separate upstream transport process; command pipes never carry private keys. */
export function liveTransportPeer(root, python, reference, relay) {
  const child = spawn(python, [join(root, 'crates/swap-core/tests/live_transport_peer.py'),
    '--reference', reference, '--relay', relay], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', NO_PROXY: '*' },
  });
  const lines = createInterface({ input: child.stdout });
  let pending;
  let failure;
  let closed = false;
  let diagnostic;
  let diagnosticBuffer = '';
  function fail(reason) { failure ??= new Error(reason); pending?.reject(failure); pending = undefined; }
  // Only our bounded structured codes may leave the process. Never forward
  // dependency stderr, which may contain peer messages or other private data.
  child.stderr.on('data', (bytes) => {
    diagnosticBuffer += bytes.toString();
    if (diagnosticBuffer.length > 2048) { diagnosticBuffer = ''; return; }
    let newline;
    while ((newline = diagnosticBuffer.indexOf('\n')) !== -1) {
      const line = diagnosticBuffer.slice(0, newline); diagnosticBuffer = diagnosticBuffer.slice(newline + 1);
      try {
        const record = JSON.parse(line);
        const classes = ['TransportShutdownError', 'RuntimeError', 'ValueError', 'OSError', 'ImportError', 'ModuleNotFoundError',
          'JSONDecodeError', 'TypeError', 'KeyError', 'AttributeError', 'TimeoutError'];
        const codes = ['transport_threads_alive', 'transport_shutdown_deadline', 'transport_socket_shutdown_failed',
          'transport_stop_failed', 'fixture_exception'];
        if (!classes.includes(record.fixture_error) || !codes.includes(record.code)) continue;
        const number = Number.isInteger(record.errno) && record.errno >= 1 && record.errno <= 4095 ? ` errno=${record.errno}` : '';
        const cause = classes.includes(record.cause_class) ? ` cause=${record.cause_class}` : '';
        diagnostic = `${record.fixture_error} code=${record.code}${number}${cause}`;
      } catch { /* Arbitrary dependency diagnostics stay private. */ }
    }
  });
  child.stdin.on('error', () => fail('Live transport command pipe failed.'));
  const exited = new Promise((resolve) => {
    child.once('error', () => { fail('Live transport process could not start.'); resolve(null); });
    child.once('close', (code, signal) => {
      const outcome = signal ? `signal ${signal}` : `status ${code}`;
      if (!closed || code !== 0 || signal) fail(`Live transport process exited with ${outcome}.`);
      resolve({ code, outcome });
    });
  });
  lines.on('line', (line) => {
    if (!pending) { fail('Unsolicited live transport response.'); return; }
    const current = pending; pending = undefined;
    try {
      if (line.length > 32 * 1024) throw new Error();
      current.resolve(JSON.parse(line));
    } catch { current.reject(new Error('Invalid live transport response.')); }
  });
  return {
    async request(input) {
      if (closed) throw new Error('Live transport process is closed.');
      if (failure) throw failure;
      if (pending) throw new Error('Live transport request already pending.');
      const response = new Promise((resolve, reject) => { pending = { resolve, reject }; });
      child.stdin.write(JSON.stringify(input) + '\n');
      try { return await bounded(response, `live transport ${input.operation}`, 20_000); }
      catch (error) { fail('Live transport request failed.'); child.kill('SIGKILL'); throw error; }
    },
    async close() {
      if (closed) return;
      closed = true;
      if (pending) fail('Live transport closed with a pending request.');
      child.stdin.end();
      try {
        const result = await bounded(exited, 'live transport shutdown', 5_000);
        if (result?.code !== 0) {
          throw new Error(`Live transport shutdown failed (${result?.outcome ?? 'start error'}${diagnostic ? `; ${diagnostic}` : ''}).`);
        }
        if (failure) throw failure;
        if (diagnostic) throw new Error(`Live transport reported ${diagnostic}.`);
      } catch (error) { child.kill('SIGKILL'); await bounded(exited, 'live transport termination', 5_000); throw error; }
      finally { lines.close(); }
    },
  };
}
