import { FundlessRefusal, privateFailureReason } from './fundless-error.mjs';
import { ownedProcesses } from './fundless-processes.mjs';
/** macOS-only prelaunch network boundary and non-wallet socket sentinels. */
import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SELF = fileURLToPath(import.meta.url);
const portIsValid = port => Number.isInteger(port) && port >= 1024 && port <= 65535;

export function sandboxProfile(ports, socketDir) {
  if (!ports.length || ports.some(port => !portIsValid(port))) throw new FundlessRefusal('Sandbox ports must be explicit unprivileged integers.');
  if (!/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+\/socket$/.test(socketDir)) throw new FundlessRefusal('Sandbox socket directory must belong to the new private fixture.');
  return [
    '(version 1)', '(allow default)', '(deny network*)',
    // Block the system resolver socket as well as direct IP/UDP traffic.
    '(deny network-outbound (literal "/private/var/run/mDNSResponder"))',
    ...[...new Set(ports)].flatMap(port => [
      `(allow network-bind (local tcp "localhost:${port}"))`,
      `(allow network-inbound (local tcp "localhost:${port}"))`,
      `(allow network-outbound (remote tcp "localhost:${port}"))`,
    ]),
    // Chromium's private Singleton/IPC sockets share the new fixture root.
    `(allow network* (subpath "${socketDir.slice(0, -'/socket'.length)}"))`,
  ].join('\n');
}

function connection(options, denied = false) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(options);
    const finish = (ok, cause) => { socket.destroy(); ok ? resolve() : reject(new FundlessRefusal(`Native TCP/resolver containment sentinel failed: ${cause}.`)); };
    socket.setTimeout(2000, () => finish(false, 'timeout'));
    socket.on('connect', () => finish(!denied, 'connection permitted'));
    socket.on('error', error => finish(denied && error.code === 'EPERM', ['EPERM', 'ECONNREFUSED', 'EACCES', 'ENETUNREACH', 'ENOENT'].includes(error.code) ? error.code : 'unclassified socket error'));
  });
}

function deniedUdp() {
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    const timer = setTimeout(() => finish(false), 2000);
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true; clearTimeout(timer);
      try { socket.close(); } catch { /* An implicit bind can be refused before startup. */ }
      ok ? resolve() : reject(new FundlessRefusal('Native UDP containment sentinel failed.'));
    };
    socket.on('error', error => finish(error.code === 'EPERM'));
    socket.send(Buffer.from('fixture'), 9, '192.0.2.1', error => finish(error?.code === 'EPERM'));
  });
}

export async function assertNativeDenials(forbiddenPort) {
  if (!portIsValid(forbiddenPort)) throw new FundlessRefusal('The denial sentinel requires an explicit unprivileged port.');
  await connection({ host: '192.0.2.1', port: 9 }, true);
  await connection({ host: '2001:db8::1', port: 9 }, true);
  await connection({ host: '127.0.0.1', port: forbiddenPort }, true);
  await connection({ path: '/private/var/run/mDNSResponder' }, true);
  await deniedUdp();
}

/** No inherited shell environment or raw subprocess output enters a report. */
export function privateCommand(command, args, { env = {}, cwd, timeout = 30000, processGroup = true, managedDaemon = false, terminateGraceMs = 1000, diagnose = false, label = 'fixture' } = {}) {
  if (!['fixture', 'native-prelaunch', 'native-descendant', 'sandbox-runtime'].includes(label)) throw new FundlessRefusal('Private subprocess label is not reviewed.');
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, stdio: ['ignore', 'ignore', diagnose ? 'pipe' : 'ignore'], detached: processGroup });
    const diagnoses = new Set();
    // Inspect chunks transiently for fixed public classes. No raw buffer or line
    // is retained, written, attached, or forwarded to any output.
    child.stderr?.on('data', bytes => {
      const text = bytes.toString('utf8');
      for (const [pattern, code] of [
        [/ReferenceError/, 'JS_REFERENCE_ERROR'], [/SyntaxError/, 'JS_SYNTAX_ERROR'], [/TypeError/, 'JS_TYPE_ERROR'],
        [/ERR_MODULE_NOT_FOUND|Cannot find module/, 'NODE_MODULE_MISSING'],
        [/no matching package named|attempting to make an HTTP request.*offline|failed to download/, 'CARGO_OFFLINE_CACHE_MISSING'],
        [/ENOTCACHED|cache mode is 'only-if-cached'/, 'NPM_OFFLINE_CACHE_MISSING'],
        [/double-loading config/i, 'NPM_CONFIG_PATH_COLLISION'],
        [/no default toolchain|rustup could not choose|toolchain.*not installed/, 'RUST_TOOLCHAIN_MISSING'],
        [/Operation not permitted|Permission denied/, 'OS_PERMISSION_REFUSED'], [/EADDRINUSE/, 'LOCAL_PORT_BUSY'],
        [/EAGAIN|Resource temporarily unavailable/, 'OS_PROCESS_LIMIT'],
      ]) if (pattern.test(text)) diagnoses.add(code);
    });
    let tracker, trackingError, termination, expired = false, settled = false;
    try { if (child.pid) tracker = ownedProcesses(child.pid); } catch (error) { trackingError = error; }
    const monitor = setInterval(() => { try { tracker?.discover(); } catch (error) { trackingError = error; } }, 100);
    const terminate = () => termination ??= (async () => {
      if (tracker) await tracker.terminate(terminateGraceMs);
      else if (child.pid && child.exitCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Preserve unknown descendant cleanup below. */ }
      }
      if (trackingError) throw trackingError;
    })();
    const timer = setTimeout(() => { expired = true; void terminate().catch(error => { trackingError = error; }); }, timeout);
    const finish = async (code, signal, spawnError) => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearInterval(monitor);
      try {
        if (expired || code !== 0 || signal || !managedDaemon) await terminate();
        if (trackingError) throw trackingError;
      } catch (error) {
        error.ownedProcessesRemaining = true;
        reject(error); return;
      }
      if (spawnError) reject(new FundlessRefusal(`Private ${label} subprocess could not start; output was withheld.`));
      else if (code === 0 && !signal && !expired) resolve();
      else reject(new FundlessRefusal(`Private ${label} subprocess ${expired ? 'timed out' : `exited ${Number.isInteger(code) ? code : 'by signal'}`}${diagnoses.size ? ` (${[...diagnoses].join(', ')})` : ''}; output was withheld.`));
    };
    child.on('error', () => { void finish(null, null, true); });
    // close follows exit after Node has reaped its direct child.
    child.on('close', (code, signal) => { void finish(code, signal, false); });
  });
}

export async function availablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

/** Run before wallet creation, inside the inherited native boundary. */
export async function assertSandboxInheritance(allowedPort, forbiddenPort, receipt) {
  await assertNativeDenials(forbiddenPort);
  const server = createServer(socket => socket.end());
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(allowedPort, '127.0.0.1', resolve); });
  try {
    await privateCommand(process.execPath, [SELF, '--grandchild', String(allowedPort), String(forbiddenPort), ...(receipt ? [receipt] : [])], { env: {}, diagnose: true, label: 'native-descendant' });
  } catch (error) {
    if (error.ownedProcessesRemaining) throw error;
    if (receipt && existsSync(receipt)) {
      const failure = JSON.parse(readFileSync(receipt, 'utf8'));
      if (typeof failure.reason === 'string') throw new FundlessRefusal(`Native inherited probe refused: ${failure.reason}`);
    }
    throw new FundlessRefusal(`Native inherited subprocess refused: ${privateFailureReason(error)}`);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

export async function proveSandbox({ ports, socketDir, forbiddenPort }) {
  if (process.platform !== 'darwin') throw new FundlessRefusal('The fundless release lane requires the reviewed macOS native sandbox.');
  const receipt = join(dirname(socketDir), 'native-failure.json');
  try {
    await privateCommand('/usr/bin/sandbox-exec', [
      '-p', sandboxProfile(ports, socketDir), process.execPath, SELF,
      '--probe', String(ports[0]), String(forbiddenPort), receipt,
    ], { env: {}, diagnose: true, label: 'native-prelaunch' });
  } catch (error) {
    if (error.ownedProcessesRemaining) throw error;
    if (existsSync(receipt)) {
      const failure = JSON.parse(readFileSync(receipt, 'utf8'));
      if (typeof failure.reason === 'string') {
        const refusal = new FundlessRefusal(`Native prelaunch probe refused: ${failure.reason}`);
        refusal.ownedProcessesRemaining = error.ownedProcessesRemaining;
        throw refusal;
      }
    }
    throw new FundlessRefusal(`Native prelaunch subprocess refused: ${privateFailureReason(error)}`);
  }
  return { loopback: true, directTcpDenied: true, directUdpDenied: true, resolverSocketDenied: true, descendantInherited: true };
}

if (process.argv[1] === SELF && ['--probe', '--grandchild'].includes(process.argv[2])) {
  const receipt = process.argv[5];
  try {
    const [allowedPort, forbiddenPort] = process.argv.slice(3).map(Number);
    if (receipt && !/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+\/native-(?:inherited-)?failure.json$/.test(receipt)) throw new FundlessRefusal('Native failure receipt must belong to the new private fixture.');
    if (process.argv[2] === '--probe') await assertSandboxInheritance(allowedPort, forbiddenPort, receipt);
    else { await assertNativeDenials(forbiddenPort); await connection({ host: '127.0.0.1', port: allowedPort }); }
  } catch (error) {
    if (receipt && /^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+\/native-(?:inherited-)?failure.json$/.test(receipt) && !existsSync(receipt)) {
      writeFileSync(receipt, JSON.stringify({ reason: privateFailureReason(error) }), { mode: 0o600, flag: 'wx' });
    }
    process.exitCode = 1;
  }
}
