/** Sole owned-loopback debugger transport. Session IDs and payloads remain memory-only. */
import { EventEmitter } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { get } from 'node:http';
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { FundlessRefusal } from './fundless-error.mjs';

export const CDP_RESPONSE_DEADLINE_MS = 5000;
const transportCodes = new Set(['DEBUGGER_METADATA_STATUS', 'DEBUGGER_METADATA_SIZE', 'DEBUGGER_METADATA_JSON',
  'DEBUGGER_METADATA_STREAM', 'DEBUGGER_METADATA_TIMEOUT', 'DEBUGGER_METADATA_CONNECT', 'DEBUGGER_WEBSOCKET_ENDPOINT',
  'DEBUGGER_WEBSOCKET_CONNECT', 'DEBUGGER_WEBSOCKET_TIMEOUT', 'DEBUGGER_PROTOCOL_BOUNDARY']);
const diagnosticCodes = new Set(['CDP_WIRE_CLOSE', 'CDP_WIRE_ERROR', 'CDP_MESSAGE_SHAPE', 'CDP_RESPONSE_BINDING',
  'CDP_RESPONSE_TIMEOUT', 'CDP_SEND_REFUSED', 'CDP_OWNERSHIP_REVOKED', 'CDP_CLIENT_CLOSE', 'CDP_REQUEST_POLICY',
  'PAGE_WIRE_CLOSE', 'PAGE_WIRE_ERROR', 'PAGE_MESSAGE_SHAPE', 'PAGE_RESPONSE_BINDING', 'PAGE_COMMAND_POLICY',
  'PAGE_EVENT_POLICY', 'PAGE_SEND_REFUSED', 'PAGE_OWNERSHIP_REVOKED', 'PAGE_TERMINAL']);
export const isTransportDiagnosticCode = code => diagnosticCodes.has(code);
const refused = code => {
  const safe = transportCodes.has(code) || diagnosticCodes.has(code) ? code : 'DEBUGGER_PROTOCOL_BOUNDARY';
  const error = new FundlessRefusal(`Owned public-auth debugger transport refused: ${safe}; private details withheld.`);
  error.safeTransportCode = safe;
  return error;
};

const pageType = type => type === 'page' || type === 'iframe';
// Actual browser-level authority required by the pinned Playwright default context/page lifecycle.
const pageControllerRootCommands = new Set(['Browser.getVersion', 'Browser.close', 'Target.getTargetInfo', 'Target.getTargets',
  'Target.setDiscoverTargets', 'Target.setAutoAttach', 'Target.attachToTarget', 'Target.detachFromTarget', 'Target.closeTarget', 'Target.createTarget']);
const pageBrowserCommands = new Set(['Browser.getWindowForTarget', 'Browser.setWindowBounds']);

const custodyCodes = new Set(['DEBUGGER_INPUT_SHAPE', 'DEBUGGER_PROFILE_CUSTODY', 'DEBUGGER_PROFILE_UNAVAILABLE',
  'DEBUGGER_LOCK_UNAVAILABLE', 'DEBUGGER_LOCK_BINDING', 'DEBUGGER_OWNERSHIP_UNKNOWN', 'DEBUGGER_OWNERSHIP_BINDING',
  'DEBUGGER_OWNERSHIP_REVOKED', 'DEBUGGER_LISTENER_LOOKUP', 'DEBUGGER_LISTENER_BINDING', 'DEBUGGER_PROCESS_EXITED']);
const ownershipRecords = new WeakMap();
function custodyRefusal(code) {
  const reason = custodyCodes.has(code) ? code : 'DEBUGGER_PROFILE_UNAVAILABLE';
  return new FundlessRefusal(`Owned public-auth debugger custody refused: ${reason}; values withheld.`);
}

function profileIdentity(profile, port) {
  if (typeof profile !== 'string' || !/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+\/profile$/.test(profile) ||
      !Number.isInteger(port) || port < 1024 || port > 65535) throw custodyRefusal('DEBUGGER_INPUT_SHAPE');
  return [profile.slice(0, -'/profile'.length), profile].map(path => {
    let info;
    try { info = lstatSync(path); } catch { throw custodyRefusal('DEBUGGER_PROFILE_UNAVAILABLE'); }
    if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(path) !== path || info.uid !== process.getuid?.() || (info.mode & 0o077)) throw custodyRefusal('DEBUGGER_PROFILE_CUSTODY');
    return [info.dev, info.ino, info.uid, info.gid, info.mode].join(':');
  }).join('/');
}

/** No registration API: only this direct spawn can mint a capability for its actual child. */
export function spawnOwnedDebugger({ executablePath, args, env, profile, port }) {
  const identity = profileIdentity(profile, port);
  const child = spawn(executablePath, args, { stdio: 'ignore', env });
  const ownership = Object.freeze(Object.create(null));
  const record = { child, pid: child.pid, profile, port, identity, revoked: false };
  const revoke = () => { record.revoked = true; };
  child.once('error', revoke); child.once('exit', revoke); child.once('close', revoke);
  ownershipRecords.set(ownership, record);
  return Object.freeze({ child, ownership });
}

function ownedSpawn(binding) {
  if (!binding || Object.keys(binding).some(key => !['ownership', 'profile', 'port'].includes(key))) throw custodyRefusal('DEBUGGER_INPUT_SHAPE');
  const record = ownershipRecords.get(binding.ownership);
  if (!record) throw custodyRefusal('DEBUGGER_OWNERSHIP_UNKNOWN');
  if (record.revoked || !Number.isInteger(record.pid) || record.pid <= 1 || record.child.exitCode !== null ||
      record.child.signalCode !== null || record.child.killed || record.child.pid !== record.pid) {
    record.revoked = true;
    throw custodyRefusal('DEBUGGER_OWNERSHIP_REVOKED');
  }
  if (binding.profile !== record.profile || binding.port !== record.port) throw custodyRefusal('DEBUGGER_OWNERSHIP_BINDING');
  if (profileIdentity(record.profile, record.port) !== record.identity) throw custodyRefusal('DEBUGGER_PROFILE_CUSTODY');
  return record;
}

export function debuggerOwner(binding) {
  const record = ownedSpawn(binding);
  const { profile, pid, port } = record;
  let info, lockTarget;
  try { const lock = `${profile}/SingletonLock`; info = lstatSync(lock); lockTarget = readlinkSync(lock); }
  catch { throw custodyRefusal('DEBUGGER_LOCK_UNAVAILABLE'); }
  if (!info.isSymbolicLink() || info.uid !== process.getuid?.() || !lockTarget.endsWith(`-${pid}`)) throw custodyRefusal('DEBUGGER_LOCK_BINDING');
  let listener;
  try { listener = execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP:' + port, '-sTCP:LISTEN', '-Fpn'],
    { env: { PATH: '/usr/bin:/bin:/usr/sbin' }, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { throw custodyRefusal('DEBUGGER_LISTENER_LOOKUP'); }
  if (!ownedListenerRecord(listener, pid, port)) throw custodyRefusal('DEBUGGER_LISTENER_BINDING');
  // This is liveness only. Direct-spawn provenance comes from the private capability.
  try { process.kill(pid, 0); } catch { throw custodyRefusal('DEBUGGER_PROCESS_EXITED'); }
  ownedSpawn(binding);
}

export function ownedListenerRecord(raw, pid, port) {
  if (!Number.isInteger(pid) || pid <= 1 || !Number.isInteger(port) || port < 1024 || port > 65535 || typeof raw !== 'string') return false;
  // Mac lsof -Fpn includes its numeric descriptor field between the process and name.
  return new RegExp(`^p${pid}\\nf[0-9]+\\nn127\\.0\\.0\\.1:${port}$`).test(raw);
}

export function debuggerUrlAllowed(value, port) {
  return typeof value === 'string' && new RegExp(`^ws://127\\.0\\.0\\.1:${port}/devtools/browser/[0-9a-f-]{36}$`).test(value);
}

export async function connectOwnedDebugger(owner) {
  debuggerOwner(owner);
  const endpoint = await new Promise((resolve, reject) => {
    const req = get({ host: '127.0.0.1', port: owner.port, path: '/json/version', timeout: 2000, agent: false }, response => {
      if (response.statusCode !== 200) { response.resume(); reject(refused('DEBUGGER_METADATA_STATUS')); return; }
      let raw = '';
      response.on('data', chunk => { raw += chunk.toString('utf8'); if (Buffer.byteLength(raw) > 8192) { req.destroy(); reject(refused('DEBUGGER_METADATA_SIZE')); } });
      response.on('end', () => { try { resolve(JSON.parse(raw).webSocketDebuggerUrl); } catch { reject(refused('DEBUGGER_METADATA_JSON')); } });
      response.on('error', () => reject(refused('DEBUGGER_METADATA_STREAM'))); response.on('aborted', () => reject(refused('DEBUGGER_METADATA_STREAM')));
    });
    req.on('error', () => reject(refused('DEBUGGER_METADATA_CONNECT'))); req.on('timeout', () => { req.destroy(); reject(refused('DEBUGGER_METADATA_TIMEOUT')); });
  });
  if (!debuggerUrlAllowed(endpoint, owner.port)) throw refused('DEBUGGER_WEBSOCKET_ENDPOINT');
  debuggerOwner(owner);
  const open = async () => {
    debuggerOwner(owner);
    const wire = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { wire.close(); reject(refused('DEBUGGER_WEBSOCKET_TIMEOUT')); }, 3000);
      wire.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      wire.addEventListener('error', () => { clearTimeout(timer); reject(refused('DEBUGGER_WEBSOCKET_CONNECT')); }, { once: true });
    });
    debuggerOwner(owner);
    return wire;
  };
  return { guard: flatCdp(await open(), () => { ownedSpawn(owner); }), pageTransport: async () => pageOnlyTransport(await open(), () => { ownedSpawn(owner); }), assertOwner: () => debuggerOwner(owner) };
}

/** Publicly supported flattened CDP envelopes, with no private Playwright internals. */
export function flatCdp(wire, assertAuthority = () => {}) {
  const events = new EventEmitter(), pending = new Map();
  let next = 0, failed = false, firstCode = null, sent = 0, received = 0, eventsReceived = 0;
  const fail = code => {
    if (failed) return; failed = true; firstCode = diagnosticCodes.has(code) ? code : 'CDP_MESSAGE_SHAPE';
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(refused(firstCode)); }
    pending.clear(); events.emit('closed'); wire.close();
  };
  wire.addEventListener('close', () => fail('CDP_WIRE_CLOSE')); wire.addEventListener('error', () => fail('CDP_WIRE_ERROR'));
  wire.addEventListener('message', event => {
    let value;
    try {
      if (typeof event.data !== 'string' || Buffer.byteLength(event.data) > 2000000) throw refused();
      value = JSON.parse(event.data);
    } catch { fail('CDP_MESSAGE_SHAPE'); return; }
    if (Number.isInteger(value.id)) {
      const item = pending.get(value.id);
      if (!item || item.sessionId !== value.sessionId) { fail('CDP_RESPONSE_BINDING'); return; }
      received = Math.min(999, received + 1);
      clearTimeout(item.timer); pending.delete(value.id);
      if (value.error) {
        const error = refused();
        error.safeProtocolCode = [-32601, -32602, -32000].includes(value.error.code) ? value.error.code : undefined;
        item.reject(error);
      } else item.resolve(value.result);
      return;
    }
    if (typeof value.method !== 'string') { fail('CDP_MESSAGE_SHAPE'); return; }
    eventsReceived = Math.min(999, eventsReceived + 1);
    if (value.method === 'Target.detachedFromTarget') {
      for (const [id, item] of pending) if (item.sessionId === value.params?.sessionId) {
        clearTimeout(item.timer); item.reject(refused(firstCode)); pending.delete(id);
      }
    }
    events.emit(value.method, { ...value.params, parentSessionId: value.sessionId });
  });
  return {
    on: (name, callback) => { events.on(name, callback); },
    send(method, params = {}, sessionId) {
      try { assertAuthority(); } catch (error) { fail('CDP_OWNERSHIP_REVOKED'); return Promise.reject(error); }
      if (failed || pending.size >= 256 || next >= 1000000 || typeof method !== 'string' ||
          (sessionId !== undefined && (typeof sessionId !== 'string' || !sessionId))) return Promise.reject(refused());
      const id = ++next;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => fail('CDP_RESPONSE_TIMEOUT'), CDP_RESPONSE_DEADLINE_MS);
        pending.set(id, { sessionId, resolve, reject, timer });
        try { wire.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); sent = Math.min(999, sent + 1); } catch { fail('CDP_SEND_REFUSED'); }
      });
    },
    assertSafe() { try { assertAuthority(); } catch (error) { fail('CDP_OWNERSHIP_REVOKED'); throw error; } if (failed) throw refused(firstCode); },
    diagnostics: () => ({ firstCode, sent, received, events: eventsReceived, pending: Math.min(999, pending.size) }),
    close: () => { fail('CDP_CLIENT_CLOSE'); },
  };
}

/** Playwright's supported custom transport receives page authority only, including on restarts. */
export function pageOnlyTransport(wire, assertAuthority = () => {}) {
  const targets = new Map(), sessions = new Map(), requests = new Map(), stale = new Set();
  let failed = false, closed = false, notified = false, onclose, firstCode = null, sent = 0, eventsReceived = 0, browserCloseForwarded = false;
  const notifyClosed = () => {
    if (!closed || notified || typeof onclose !== 'function') return;
    notified = true; onclose(failed ? 'Owned public-auth page transport refused.' : undefined);
  };
  const transport = {
    onmessage: undefined,
    get onclose() { return onclose; },
    set onclose(callback) { onclose = callback; notifyClosed(); },
    send(message) {
      try { assertAuthority(); } catch { fail('PAGE_OWNERSHIP_REVOKED'); return; }
      if (closed || failed || !message || !Number.isInteger(message.id) || typeof message.method !== 'string') { fail('PAGE_COMMAND_POLICY'); return; }
      const { method, sessionId, params = {} } = message;
      if ((!sessionId && !pageControllerRootCommands.has(method)) ||
          (sessionId && !pageType(sessions.get(sessionId)?.type)) ||
          (method.startsWith('Target.') && !pageControllerRootCommands.has(method)) ||
          (sessionId && method.startsWith('Browser.') && !pageBrowserCommands.has(method)) ||
          (method === 'Target.createTarget' && (params.url !== 'about:blank' || params.browserContextId !== undefined ||
            Object.keys(params).some(key => !['url', 'browserContextId'].includes(key)))) ||
          method === 'Target.sendMessageToTarget' || method === 'Target.autoAttachRelated' ||
          /^(Extensions|ServiceWorker)\./.test(method) ||
          (method === 'Runtime.runIfWaitingForDebugger' && !pageType(sessions.get(sessionId)?.type)) ||
          (['Target.attachToTarget', 'Target.closeTarget'].includes(method) && !pageType(targets.get(params.targetId))) ||
          (method === 'Target.detachFromTarget' && !pageType(sessions.get(params.sessionId)?.type))) { fail('PAGE_COMMAND_POLICY'); return; }
      const outgoing = method === 'Target.attachToTarget' ? { ...message, params: { ...params, flatten: true } } : method === 'Target.setAutoAttach' ? { ...message, params: { ...params, autoAttach: true,
        waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }, { type: 'iframe' }] } } : message;
      requests.set(message.id, { method, sessionId });
      if (requests.size > 2048) { fail('PAGE_COMMAND_POLICY'); return; }
      try { wire.send(JSON.stringify(outgoing)); sent = Math.min(999, sent + 1); if (method === 'Browser.close') browserCloseForwarded = true; } catch { fail('PAGE_SEND_REFUSED'); }
    },
    diagnostics: () => ({ firstCode, sent, events: eventsReceived, pending: Math.min(999, requests.size), browserCloseForwarded }),
    close() { if (!closed) { closed = true; try { wire.close(); } finally { notifyClosed(); } } else notifyClosed(); },
    assertSafe() { try { assertAuthority(); } catch (error) { fail('PAGE_OWNERSHIP_REVOKED'); throw error; } if (closed || failed) throw refused(firstCode ?? 'PAGE_TERMINAL'); },
  };
  function fail(code) {
    if (failed) return; failed = true; closed = true; firstCode = diagnosticCodes.has(code) ? code : 'PAGE_EVENT_POLICY';
    try { wire.close(); } finally { notifyClosed(); }
  }
  wire.addEventListener('error', () => fail('PAGE_WIRE_ERROR'));
  wire.addEventListener('close', () => { if (!closed) fail('PAGE_WIRE_CLOSE'); else notifyClosed(); });
  wire.addEventListener('message', event => {
    if (closed) return;
    let message;
    try {
      if (typeof event.data !== 'string' || Buffer.byteLength(event.data) > 2000000) throw refused();
      message = JSON.parse(event.data);
    } catch { fail('PAGE_MESSAGE_SHAPE'); return; }
    const { method, params = {} } = message;
    if (method) eventsReceived = Math.min(999, eventsReceived + 1);
    if ((message.sessionId && !pageType(sessions.get(message.sessionId)?.type)) || method === 'Target.receivedMessageFromTarget') { fail('PAGE_EVENT_POLICY'); return; }
    if (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged') {
      const info = params.targetInfo;
      if (!info || !pageType(info.type)) {
        if (info?.targetId && pageType(targets.get(info.targetId))) { fail('PAGE_EVENT_POLICY'); return; }
        return;
      }
      targets.set(info.targetId, info.type);
    }
    if (method === 'Target.attachedToTarget') {
      const info = params.targetInfo;
      if (!info || !pageType(info.type) || !params.sessionId || stale.has(params.sessionId)) { fail('PAGE_EVENT_POLICY'); return; }
      targets.set(info.targetId, info.type); sessions.set(params.sessionId, { type: info.type, targetId: info.targetId });
    }
    if (method === 'Target.detachedFromTarget') {
      if (!sessions.has(params.sessionId) && !stale.has(params.sessionId)) { fail('PAGE_EVENT_POLICY'); return; }
      sessions.delete(params.sessionId); stale.add(params.sessionId);
      if (params.targetId) targets.delete(params.targetId);
    }
    if (method === 'Target.targetDestroyed') {
      targets.delete(params.targetId);
      for (const [id, binding] of sessions) if (binding.targetId === params.targetId) { sessions.delete(id); stale.add(id); }
    }
    if (Number.isInteger(message.id)) {
      const requested = requests.get(message.id);
      if (!requested || requested.sessionId !== message.sessionId) { fail('PAGE_RESPONSE_BINDING'); return; }
      requests.delete(message.id);
      if (requested.method === 'Target.getTargets' && Array.isArray(message.result?.targetInfos)) {
        message.result.targetInfos = message.result.targetInfos.filter(info => pageType(info.type));
        for (const info of message.result.targetInfos) targets.set(info.targetId, info.type);
      }
    }
    if (!failed) transport.onmessage?.(message);
  });
  return transport;
}
