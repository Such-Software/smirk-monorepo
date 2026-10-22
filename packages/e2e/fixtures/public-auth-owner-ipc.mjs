/** Opaque owned-child IPC for one fixed public-auth fixture. No file grants authority. */
import { createHash } from 'node:crypto';
import { ChildProcess } from 'node:child_process';
import { PUBLIC_AUTH, publicIpv4 } from './public-auth-policy.mjs';
import { RELEASE } from './fundless-release.mjs';
import { publicAuthFixtureIdentity } from './public-auth-admission.mjs';
import { FundlessRefusal } from './fundless-error.mjs';

const refusal = () => new FundlessRefusal('Owned public auth process channel refused; private details withheld.');
const exact = (value, names) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...names].sort().join(',');
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const absolute = value => typeof value === 'string' && value.startsWith('/') && !value.includes('\0');
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
export function publicAuthBinding(context) {
  if (!exact(context, ['schema', 'root', 'rootIdentity', 'sourceSha256', 'deployment', 'gameSource', 'assetsManifestSha256', 'backend', 'toolchain', 'ports', 'addresses', 'releaseZipSha256', 'candidateArtifactSha256']) ||
      context.schema !== 'smirk-public-auth-live-binding-v1' || context.releaseZipSha256 !== RELEASE.zipSha256 || context.candidateArtifactSha256 !== PUBLIC_AUTH.artifactSha256 || context.rootIdentity !== publicAuthFixtureIdentity(context.root) ||
      !sha(context.sourceSha256) || !sha(context.assetsManifestSha256) || !absolute(context.gameSource) ||
      !exact(context.deployment, ['fleetCommit', 'planSha256', 'completionSha256']) || !/^[0-9a-f]{40}$/.test(context.deployment.fleetCommit) ||
      !sha(context.deployment.planSha256) || !sha(context.deployment.completionSha256) ||
      !exact(context.backend, ['source', 'binary', 'sha256']) || !absolute(context.backend.source) || !absolute(context.backend.binary) || !sha(context.backend.sha256) ||
      !exact(context.toolchain, ['pgBin', 'postgresSha256', 'chromium', 'chromiumSha256', 'nodeSha256']) || !absolute(context.toolchain.pgBin) || !absolute(context.toolchain.chromium) ||
      !sha(context.toolchain.postgresSha256) || !sha(context.toolchain.chromiumSha256) || !sha(context.toolchain.nodeSha256) ||
      !exact(context.ports, ['backend', 'proxy', 'debug', 'denied']) || Object.values(context.ports).some(port => !Number.isInteger(port) || port < 1024 || port > 65535) ||
      new Set(Object.values(context.ports)).size !== Object.values(context.ports).length ||
      !Array.isArray(context.addresses) || !context.addresses.length || context.addresses.length > 16 || context.addresses.some(address => !publicIpv4(address))) throw refusal();
  return createHash('sha256').update(JSON.stringify(sorted(context))).digest('hex');
}

const permitted = {
  runtime: { parent: ['START', 'CLOSE'], child: ['PG_CREATED', 'CLI_CREATED', 'PROVE_WORKER', 'ARM', 'REVOKE', 'RUNTIME_RESULT'] },
  proxy: { parent: ['READY', 'ARM', 'REVOKE', 'CLOSE'], child: [] },
};

function peer(channel, role, side, context, handlers, onLoss, initiallyReady) {
  const bindingHash = publicAuthBinding(context), pending = new Map();
  let active = initiallyReady, terminal = false, sequence = 0, receivedSequence = 0;
  const opposite = side === 'parent' ? 'child' : 'parent';
  const lose = () => {
    if (terminal) return; terminal = true;
    for (const item of pending.values()) item.reject(refusal()); pending.clear();
    try { if (channel.connected) channel.disconnect(); } catch {}
    try { Promise.resolve(onLoss()).catch(() => {}); } catch {}
  };
  const valid = () => {
    try { if (!active || terminal || !channel.connected || publicAuthBinding(context) !== bindingHash) throw refusal(); }
    catch { lose(); throw refusal(); }
  };
  const transmit = value => {
    if (terminal || !channel.connected || JSON.stringify(value).length > 8192) throw refusal();
    channel.send(value, error => { if (error) lose(); });
  };
  const receive = async message => {
    valid();
    if (!message || JSON.stringify(message).length > 8192 || message.bindingHash !== bindingHash) throw refusal();
    if (message.type === 'reply') {
      if (!exact(message, ['type', 'bindingHash', 'sequence', 'ok', 'value']) || typeof message.ok !== 'boolean') throw refusal();
      const item = pending.get(message.sequence); if (!item) throw refusal();
      pending.delete(message.sequence);
      if (!message.ok || performance.now() >= item.until) { item.reject(refusal()); lose(); return; }
      item.resolve(message.value); return;
    }
    if (!exact(message, ['type', 'bindingHash', 'sequence', 'command', 'value']) || message.type !== 'request' ||
        !Number.isInteger(message.sequence) || message.sequence !== receivedSequence + 1 || message.sequence > 64 ||
        !permitted[role][opposite].includes(message.command) || typeof handlers[message.command] !== 'function') throw refusal();
    receivedSequence = message.sequence;
    let value;
    try { value = await handlers[message.command](message.value); }
    catch { transmit({ type: 'reply', bindingHash, sequence: message.sequence, ok: false, value: null }); throw refusal(); }
    valid();
    transmit({ type: 'reply', bindingHash, sequence: message.sequence, ok: true, value: value ?? null });
  };
  const listener = message => { Promise.resolve().then(() => receive(message)).catch(lose); };
  channel.on('message', listener); channel.on('error', lose); channel.once('disconnect', lose); channel.once('exit', lose);
  return {
    assertLive: valid,
    request(command, value = {}, timeout = 2000) {
      try { valid(); } catch { return Promise.reject(refusal()); }
      if (!permitted[role][side].includes(command) || !Number.isInteger(timeout) || timeout < 1 || timeout > 3000 || pending.size >= 8 || sequence >= 64) { lose(); return Promise.reject(refusal()); }
      const id = ++sequence, until = performance.now() + timeout;
      let timer;
      return new Promise((resolve, reject) => {
        pending.set(id, { until, resolve, reject });
        timer = setTimeout(() => { pending.delete(id); reject(refusal()); lose(); }, timeout);
        try {
          if (performance.now() >= until) throw refusal();
          transmit({ type: 'request', bindingHash, sequence: id, command, value });
        } catch { pending.delete(id); reject(refusal()); lose(); }
      }).then(result => {
        valid();
        if (performance.now() >= until) { lose(); throw refusal(); }
        return result;
      }).finally(() => clearTimeout(timer));
    },
    revoke: lose,
    bindingHash,
  };
}

export async function bindPublicAuthChild(child, role, context, handlers = {}, onLoss = () => {}) {
  if (!(child instanceof ChildProcess) || !child.connected || !Object.hasOwn(permitted, role)) throw refusal();
  const bindingHash = publicAuthBinding(context);
  let connection, bootstrapFailed = false;
  const until = performance.now() + 2000;
  await new Promise((resolve, reject) => {
    const refused = () => {
      if (bootstrapFailed) return; bootstrapFailed = true; cleanup();
      if (connection) connection.revoke();
      else {
        try { if (child.connected) child.disconnect(); } catch {}
        try { Promise.resolve(onLoss()).catch(() => {}); } catch {}
      }
      reject(refusal());
    };
    const receive = message => {
      try {
        if (!exact(message, ['type', 'bindingHash']) || message.type !== 'bootstrap-ready' || message.bindingHash !== bindingHash || performance.now() >= until) throw refusal();
        cleanup(); connection = peer(child, role, 'parent', context, handlers, onLoss, true); resolve();
      } catch { refused(); }
    };
    const timer = setTimeout(refused, 2000);
    const cleanup = () => { clearTimeout(timer); child.removeListener('message', receive); child.removeListener('disconnect', refused); child.removeListener('exit', refused); child.removeListener('error', refused); };
    child.on('message', receive); child.once('disconnect', refused); child.once('exit', refused); child.once('error', refused);
    try { child.send({ type: 'bootstrap', role, context, bindingHash }, error => { if (error) refused(); }); } catch { refused(); }
  });
  if (performance.now() >= until) { connection.revoke(); throw refusal(); }
  connection.assertLive();
  return connection;
}

export async function acceptPublicAuthBootstrap(role, handlers = {}, onLoss = () => {}) {
  if (!process.connected || typeof process.send !== 'function' || !Object.hasOwn(permitted, role)) throw refusal();
  let connection, context, failed = false;
  const until = performance.now() + 2000;
  await new Promise((resolve, reject) => {
    const refused = () => {
      if (failed) return; failed = true; cleanup();
      if (connection) connection.revoke();
      else {
        try { if (process.connected) process.disconnect(); } catch {}
        try { Promise.resolve(onLoss()).catch(() => {}); } catch {}
      }
      reject(refusal());
    };
    const receive = message => {
      try {
        if (!exact(message, ['type', 'role', 'context', 'bindingHash']) || message.type !== 'bootstrap' || message.role !== role ||
            publicAuthBinding(message.context) !== message.bindingHash || performance.now() >= until) throw refusal();
        cleanup(); context = message.context;
        connection = peer(process, role, 'child', context, handlers, onLoss, true);
        process.send({ type: 'bootstrap-ready', bindingHash: message.bindingHash }, error => { if (error) refused(); });
        resolve();
      } catch { refused(); }
    };
    const timer = setTimeout(refused, 2000);
    const cleanup = () => { clearTimeout(timer); process.removeListener('message', receive); process.removeListener('disconnect', refused); process.removeListener('error', refused); };
    process.on('message', receive); process.once('disconnect', refused); process.once('error', refused);
  });
  if (performance.now() >= until) { connection.revoke(); throw refusal(); }
  connection.assertLive();
  return { context, peer: connection };
}
