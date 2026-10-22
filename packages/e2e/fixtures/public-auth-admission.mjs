/** Live setup-to-worker authority. Capability values stay in memory and child environments. */
import { ChildProcess } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, createConnection } from 'node:net';
import { chmodSync, existsSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { FundlessRefusal } from './fundless-error.mjs';

const fail = () => { throw new FundlessRefusal('Live public auth admission refused; private details withheld.'); };
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const same = (a, b) => hex(a) && hex(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const keys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...names].sort().join(',');
const token = () => randomBytes(32).toString('hex');
const publicRoot = root => {
  if (!/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+$/.test(root) || realpathSync(root) !== root) fail();
  const value = lstatSync(root);
  if (!value.isDirectory() || value.uid !== process.getuid?.() || (value.mode & 0o7777) !== 0o700) fail();
  return `${value.dev}:${value.ino}:${value.uid}:${value.gid}:${value.mode}`;
};

function socketDirectory(root) {
  const path = join(root, 'socket'), value = lstatSync(path);
  if (realpathSync(path) !== path || !value.isDirectory() || value.uid !== process.getuid?.() || (value.mode & 0o7777) !== 0o700) fail();
  return `${value.dev}:${value.ino}:${value.uid}:${value.gid}:${value.mode}`;
}
function socketIdentity(path) {
  const value = lstatSync(path);
  if (!value.isSocket() || value.uid !== process.getuid?.() || value.nlink !== 1 || (value.mode & 0o7777) !== 0o600) fail();
  return `${value.dev}:${value.ino}:${value.uid}:${value.gid}:${value.mode}:${value.nlink}`;
}

function lines(socket, receive, refused) {
  let buffer = Buffer.alloc(0), stopped = false;
  socket.on('data', bytes => {
    if (stopped) return;
    if (buffer.length + bytes.length > 4096) { stopped = true; refused(); return; }
    buffer = Buffer.concat([buffer, bytes]);
    for (;;) {
      const at = buffer.indexOf(10); if (at < 0) break;
      const raw = buffer.subarray(0, at); buffer = buffer.subarray(at + 1);
      let value;
      try { value = JSON.parse(raw.toString('utf8')); } catch { stopped = true; refused(); return; }
      Promise.resolve().then(() => receive(value)).catch(() => { stopped = true; refused(); });
    }
  });
  socket.on('end', () => { if (buffer.length) refused(); });
}
const send = (socket, value) => { if (socket.destroyed) fail(); socket.write(JSON.stringify(value) + '\n'); };

export async function createPublicAuthAdmission({ root, bindingHash, proveWorker, arm, revoke }) {
  const identity = publicRoot(root);
  if (!hex(bindingHash) || ![proveWorker, arm, revoke].every(value => typeof value === 'function')) fail();
  const directory = join(root, 'socket'), path = join(directory, 'public-auth-admission.sock');
  const directoryIdentity = socketDirectory(root);
  if (existsSync(path)) fail();
  let listenerIdentity;
  let child, setupCap = token(), workerCap, envIssued = false, setupClaimed = false, claimBurned = false;
  let claimed = false, armed = false, stopped = false, done = false, failed = false, peer, closing;
  const alive = () => child instanceof ChildProcess && child.pid > 1 && child.connected && child.exitCode === null && child.signalCode === null;
  const valid = () => { if (failed || !alive() || publicRoot(root) !== identity || socketDirectory(root) !== directoryIdentity || socketIdentity(path) !== listenerIdentity) fail(); };
  const ownerCall = async (action, timeout, allowFailed = false) => {
    let timer;
    const until = performance.now() + timeout;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => { if (performance.now() >= until) fail(); if (!allowFailed) valid(); return action(); }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new FundlessRefusal('Public admission owner deadline refused.')), timeout); }),
      ]);
      if (performance.now() >= until) fail();
      if (!allowFailed) valid();
      return result;
    } finally { clearTimeout(timer); }
  };
  const lose = () => {
    if (failed) return; failed = true;
    try { peer?.destroy(); } catch {}
    ownerCall(revoke, 300, true).catch(() => {});
  };
  const server = createServer(socket => {
    if (peer || failed || !alive()) { socket.destroy(); lose(); return; }
    peer = socket;
    let phase = 'claim';
    socket.setTimeout(5000, () => { if (phase === 'claim' || phase === 'checking') lose(); });
    socket.on('error', lose);
    socket.on('close', () => { if (!done) lose(); });
    lines(socket, async message => {
      valid();
      if (phase === 'claim') {
        if (claimBurned || !setupClaimed || !keys(message, ['type', 'cap', 'bindingHash', 'pid']) || message.type !== 'CLAIM' ||
            !same(message.cap, workerCap) || message.bindingHash !== bindingHash || !Number.isInteger(message.pid) || message.pid <= 1) fail();
        claimBurned = true; workerCap = undefined; phase = 'checking';
        if (!await ownerCall(() => proveWorker(message.pid, child.pid), 2000)) fail();
        valid(); if (socket.destroyed) fail();
        claimed = true; phase = 'active'; socket.setTimeout(0);
        send(socket, { type: 'CLAIMED', bindingHash }); return;
      }
      if (phase !== 'active' || !keys(message, ['type'])) fail();
      if (message.type === 'ARM') {
        if (armed || stopped || done) fail();
        phase = 'arming';
        await ownerCall(() => {
          // Dispatch only inside the owner's checked deadline. The proxy also
          // permanently rejects ARM after revocation, including late commands.
          const pendingArm = Promise.resolve(arm());
          pendingArm.then(() => { if (failed) ownerCall(revoke, 300, true).catch(() => {}); }, () => {});
          return pendingArm;
        }, 2000); valid();
        armed = true; phase = 'active'; send(socket, { type: 'ARMED' }); return;
      }
      if (message.type === 'STOP') {
        if (!armed || stopped || done) fail();
        stopped = true; phase = 'stopping'; await ownerCall(revoke, 300); valid();
        phase = 'active'; send(socket, { type: 'STOPPED' }); return;
      }
      if (message.type === 'DONE') {
        if (!armed || !stopped || done) fail();
        done = true; phase = 'done'; send(socket, { type: 'DONE' }); socket.end(); return;
      }
      fail();
    }, lose);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
  try {
    chmodSync(path, 0o600);
    listenerIdentity = socketIdentity(path);
    if (failed || publicRoot(root) !== identity || socketDirectory(root) !== directoryIdentity) fail();
    server.on('error', lose);
  } catch {
    peer?.destroy();
    await new Promise(resolve => server.close(resolve));
    fail();
  }
  return {
    environment() {
      if (envIssued || child || failed) fail(); envIssued = true;
      return { PUBLIC_AUTH_SETUP_CAP: setupCap, PUBLIC_AUTH_BINDING_SHA256: bindingHash, PUBLIC_AUTH_ADMISSION_SOCKET: path };
    },
    attachCLI(value) {
      if (child || !envIssued || !(value instanceof ChildProcess) || !value.connected) fail(); child = value;
      child.on('message', message => {
        try {
          valid();
          if (setupClaimed || !keys(message, ['type', 'cap', 'bindingHash']) || message.type !== 'SETUP' ||
              !same(message.cap, setupCap) || message.bindingHash !== bindingHash) fail();
          setupClaimed = true; setupCap = undefined; workerCap = token();
          child.send({ type: 'SETUP_ADMITTED', bindingHash, workerCap }, error => { if (error) lose(); });
        } catch { lose(); }
      });
      child.on('error', lose);
      child.once('disconnect', () => { if (!done) lose(); });
      child.once('exit', () => { if (!done) lose(); });
    },
    assertComplete() {
      if (failed || !setupClaimed || !claimed || !armed || !stopped || !done || publicRoot(root) !== identity) fail();
      return { liveSetupClaimed: true, soleWorkerClaimed: true, publicArmedOnce: true, publicRevokedBeforeCleanup: true, workerCompleted: true };
    },
    revoke: lose,
    close() {
      if (closing) return closing;
      if (!done) lose();
      peer?.destroy();
      closing = new Promise((resolve, reject) => server.close(error => error ? reject(new FundlessRefusal('Owned public admission listener cleanup refused.')) : resolve()));
      return closing;
    },
  };
}

export function assertPublicAuthSetupChannel(env = process.env) {
  if (!process.connected || typeof process.send !== 'function' || !hex(env.PUBLIC_AUTH_SETUP_CAP) || !hex(env.PUBLIC_AUTH_BINDING_SHA256) ||
      !/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+\/socket\/public-auth-admission.sock$/.test(env.PUBLIC_AUTH_ADMISSION_SOCKET ?? '')) fail();
}

export async function claimPublicAuthSetup() {
  assertPublicAuthSetupChannel();
  const cap = process.env.PUBLIC_AUTH_SETUP_CAP, bindingHash = process.env.PUBLIC_AUTH_BINDING_SHA256;
  delete process.env.PUBLIC_AUTH_SETUP_CAP;
  const until = performance.now() + 2000;
  const value = await new Promise((resolve, reject) => {
    const refuse = () => { cleanup(); reject(new FundlessRefusal('Live public setup handoff refused.')); };
    const receive = message => {
      if (performance.now() >= until || !keys(message, ['type', 'bindingHash', 'workerCap']) || message.type !== 'SETUP_ADMITTED' || message.bindingHash !== bindingHash || !hex(message.workerCap)) { refuse(); return; }
      cleanup(); resolve(message.workerCap);
    };
    const timer = setTimeout(refuse, 2000);
    const cleanup = () => { clearTimeout(timer); process.removeListener('message', receive); process.removeListener('disconnect', refuse); };
    process.on('message', receive); process.once('disconnect', refuse);
    process.send({ type: 'SETUP', cap, bindingHash }, error => { if (error) refuse(); });
  });
  if (performance.now() >= until) fail();
  process.env.PUBLIC_AUTH_WORKER_CAP = value;
}

export async function claimPublicAuthWorker({ onLoss = () => {} } = {}) {
  const root = process.env.PUBLIC_AUTH_ROOT ?? '', path = process.env.PUBLIC_AUTH_ADMISSION_SOCKET ?? '';
  const identity = publicRoot(root), cap = process.env.PUBLIC_AUTH_WORKER_CAP, bindingHash = process.env.PUBLIC_AUTH_BINDING_SHA256;
  delete process.env.PUBLIC_AUTH_WORKER_CAP;
  if (!hex(cap) || !hex(bindingHash) || path !== join(root, 'socket/public-auth-admission.sock')) fail();
  const directoryIdentity = socketDirectory(root), listenerIdentity = socketIdentity(path);
  const custody = () => publicRoot(root) === identity && socketDirectory(root) === directoryIdentity && socketIdentity(path) === listenerIdentity;
  const socket = createConnection(path);
  let failed = false, claimed = false, armed = false, stopped = false, done = false, waiting;
  const lose = () => {
    if (failed || done) return; failed = true;
    waiting?.reject(new FundlessRefusal('Live public worker channel was revoked.'));
    try { Promise.resolve(onLoss()).catch(() => {}); } catch {}
    socket.destroy();
  };
  socket.on('error', lose); socket.on('close', lose);
  const valid = (active = false) => {
    try {
      if (failed || !custody() || (active && (!claimed || stopped || done))) fail();
    } catch { lose(); fail(); }
  };
  lines(socket, message => {
    if (!waiting || !keys(message, message.type === 'CLAIMED' ? ['type', 'bindingHash'] : ['type']) || message.type !== waiting.type ||
        (message.type === 'CLAIMED' && message.bindingHash !== bindingHash)) fail();
    const current = waiting; waiting = undefined;
    if (message.type === 'DONE') done = true;
    current.resolve();
  }, lose);
  const exchange = async (message, response, timeout) => {
    valid();
    if (waiting || done) { lose(); fail(); }
    let timer;
    const until = performance.now() + timeout;
    try {
      await new Promise((resolve, reject) => {
        waiting = { type: response, resolve, reject };
        timer = setTimeout(() => { lose(); reject(new FundlessRefusal('Live public worker handoff timed out.')); }, timeout);
        send(socket, message);
      });
    } catch { lose(); fail(); }
    finally { clearTimeout(timer); }
    valid();
    if (performance.now() >= until) { lose(); fail(); }
  };
  await exchange({ type: 'CLAIM', cap, bindingHash, pid: process.pid }, 'CLAIMED', 3000); claimed = true;
  return {
    assertLive() { valid(true); },
    async arm() { valid(true); if (armed || stopped) { lose(); fail(); } await exchange({ type: 'ARM' }, 'ARMED', 3000); armed = true; },
    async stop() { valid(true); if (!armed || stopped) { lose(); fail(); } await exchange({ type: 'STOP' }, 'STOPPED', 500); stopped = true; },
    fail: lose,
    async complete() { valid(); if (!armed || !stopped) { lose(); fail(); } await exchange({ type: 'DONE' }, 'DONE', 1000); done = true; socket.end(); },
  };
}

export { publicRoot as publicAuthFixtureIdentity };
