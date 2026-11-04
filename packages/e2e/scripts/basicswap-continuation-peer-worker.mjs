/** Disposable one-case continuation peer only. This module has no wallet or host authority. */
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createHash } from 'node:crypto';

export const PUBLIC_PEER_LIMITS = Object.freeze({ frameBytes: 72 * 1024, frames: 5, requests: 4,
  initializeMs: 10_000, jobMs: 20_000, closeMs: 5_000, moduleBytes: 4 * 1024 * 1024, wasmBytes: 16 * 1024 * 1024 });
const records = new WeakMap();
function fail(stage) { const error = new Error('Public peer worker refused: ' + stage + '.'); records.set(error, stage); throw error; }
export function publicPeerCause(error) { return records.get(error); }
function data(value, keys) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) fail('encoding');
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).length !== keys.length || keys.some(key => !Object.hasOwn(fields, key) || !Object.hasOwn(fields[key], 'value'))) fail('encoding');
  return value;
}
function digest(value) { return createHash('sha256').update(value).digest('hex'); }
function hash(value) { if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) fail('identity'); return value; }
function wire(value) {
  if (!(value instanceof Uint8Array) || !value.byteLength || value.byteLength > PUBLIC_PEER_LIMITS.frameBytes) fail('bounds');
  return new Uint8Array(value);
}
const kinds = Object.freeze(['connect','bid','msg3','public','claim']);
export const CONTINUATION_BID_DIAGNOSTIC = 'chromium-continuation-bid';
export function validateContinuationPolicy(value) {
  if (value !== undefined && value !== CONTINUATION_BID_DIAGNOSTIC) fail('arguments');
  return value;
}
export function continuationJobMs(kind, selector) {
  validateContinuationPolicy(selector);
  if (!kinds.includes(kind)) fail('sequence');
  return kind === 'bid' ? 120_000 : PUBLIC_PEER_LIMITS.jobMs;
}
export function validateContinuationElapsed(kind, elapsedMs, selector) {
  if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0 || elapsedMs >= continuationJobMs(kind, selector)) fail('deadline');
  return elapsedMs;
}
export function validateContinuationJob(value) {
  // Own data fields only, before any value reads or native work.
  const fields = Object.getOwnPropertyDescriptors(value ?? {}), kind = fields.kind?.value;
  const keys = kind === 'connect' ? ['schema','id','kind','offer','now'] : kind === 'bid' ? ['schema','id','kind','ack','now']
    : kind === 'msg3' ? ['schema','id','kind','frames','graphDigest32','destination20','now'] : kind==='claim'?['schema','id','kind','msg4','msg5','now']:['schema','id','kind'];
  data(value, keys);
  if (value.schema !== 1 || !kinds.includes(kind) || value.id !== (kind==='claim'?4:kinds.indexOf(kind) + 1)) fail('sequence');
  if (kind === 'public') return { schema: 1, id: 4, kind };
  if (typeof value.now !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value.now) || BigInt(value.now) > (1n << 64n) - 1n) fail('arguments');
  const common = { schema: 1, id: value.id, kind, now: value.now };
  if (kind === 'connect') return { ...common, offer: wire(value.offer) };
  if (kind === 'bid') return { ...common, ack: wire(value.ack) };
  if (kind === 'claim') return {...common,msg4:wire(value.msg4),msg5:wire(value.msg5)};
  if (typeof value.destination20 !== 'string' || !/^[0-9a-f]{40}$/.test(value.destination20)) fail('identity');
  return { ...common, frames: validatePublicPeerFrames(value.frames), graphDigest32: hash(value.graphDigest32), destination20: value.destination20 };
}
export function validatePublicPeerFrames(value) {
  if (!Array.isArray(value) || value.length !== PUBLIC_PEER_LIMITS.frames) fail('output');
  return Array.from(value, wire);
}
export function validateContinuationResult(kind, value) {
  if (kind === 'connect' || kind === 'msg3' || kind==='claim') return wire(value);
  if (kind === 'bid') return validatePublicPeerFrames(value);
  if (kind !== 'public') fail('sequence');
  data(value, ['packet','secondUseRefused']);
  if (typeof value.packet !== 'string' || !value.packet.length || Buffer.byteLength(value.packet) > 128 * 1024 || value.secondUseRefused !== true) fail('output');
  return { packet: value.packet, secondUseRefused: true };
}
/** Fixed linear native sequence. No reset, callback or module selector. */
export function createContinuationSequence(native) {
  let next = 1, failed = false;
  return value => {
    if (failed) fail('closed');
    try {
      const request = validateContinuationJob(value);
      if (request.id !== next) fail('sequence');
      next++; // Claim before native entry, including a synchronous refusal.
      let result;
      if (request.kind === 'connect') result = native.owned_leader_continuation_connect(request.offer, BigInt(request.now));
      else if (request.kind === 'bid') result = native.owned_leader_continuation_bid(request.ack, BigInt(request.now));
      else if (request.kind === 'msg3') result = native.owned_leader_continuation_msg3(request.frames, Uint8Array.from(Buffer.from(request.graphDigest32, 'hex')), Uint8Array.from(Buffer.from(request.destination20, 'hex')), BigInt(request.now));
      else if(request.kind==='claim'){
        if(typeof native.owned_leader_funded_peer_claim!=='function')fail('exports');
        result=native.owned_leader_funded_peer_claim(request.msg4,request.msg5,BigInt(request.now));
      }
      else {
        const packet = native.owned_leader_continuation_public();
        let secondUseRefused = false;
        try { native.owned_leader_continuation_public(); } catch { secondUseRefused = true; }
        result = { packet, secondUseRefused };
      }
      return validateContinuationResult(request.kind, result);
    } catch (error) { failed = true; throw error; }
  };
}
function initialization(value) {
  const fields = Object.getOwnPropertyDescriptors(value ?? {}), diagnostic = Object.hasOwn(fields, 'diagnosticSelector');
  data(value, ['schema','moduleSource','moduleDigest32','wasm','wasmDigest32', ...(diagnostic ? ['diagnosticSelector'] : [])]);
  const diagnosticSelector = validateContinuationPolicy(diagnostic ? value.diagnosticSelector : undefined);
  if (diagnostic && diagnosticSelector === undefined) fail('arguments');
  if (value.schema !== 1 || typeof value.moduleSource !== 'string' || !value.moduleSource.length
    || Buffer.byteLength(value.moduleSource) > PUBLIC_PEER_LIMITS.moduleBytes || !(value.wasm instanceof Uint8Array)
    || !value.wasm.byteLength || value.wasm.byteLength > PUBLIC_PEER_LIMITS.wasmBytes) fail('bounds');
  const moduleSource = value.moduleSource, wasm = new Uint8Array(value.wasm);
  if (digest(moduleSource) !== hash(value.moduleDigest32) || digest(wasm) !== hash(value.wasmDigest32)) fail('identity');
  return { moduleSource, wasm, moduleDigest32: value.moduleDigest32, wasmDigest32: value.wasmDigest32, diagnosticSelector };
}
async function run(port, input) {
  let failed = false, hostCalls = 0, networkCalls = 0;
  const refuse = error => {
    if (failed) return; failed = true;
    const known = publicPeerCause(error), message = typeof error === 'string' ? error : undefined;
    port.postMessage({ schema: 1, type: 'failure', stage: known ?? (message === 'fixed peer Bid refused' || message === 'fixed peer bounds' ? 'peer' : 'unexpected') });
  };
  try {
    const captured = initialization(input);
    Object.defineProperty(globalThis, '__smirkPublicPeerForbiddenImport', { value: () => { hostCalls++; fail('host-import'); } });
    function network() { networkCalls++; fail('network'); }
    Object.defineProperty(globalThis, 'fetch', { value: network, configurable: false, writable: false });
    Object.defineProperty(globalThis, 'WebSocket', { value: network, configurable: false, writable: false });
    const native = await import('data:text/javascript;base64,' + Buffer.from(captured.moduleSource).toString('base64'));
    if (typeof native.default !== 'function' || ['connect','bid','msg3','public'].some(kind => typeof native['owned_leader_continuation_' + kind] !== 'function')) fail('exports');
    await native.default({ module_or_path: captured.wasm });
    if (hostCalls || networkCalls) fail('forbidden-import');
    const dispatch = createContinuationSequence(native);
    port.on('message', value => {
      if (failed) return;
      try {
        const request = validateContinuationJob(value);
        const started = performance.now();
        const result = dispatch(request);
        if (hostCalls || networkCalls) fail('forbidden-import');
        const elapsedMs = Math.floor(performance.now() - started);
        validateContinuationElapsed(request.kind, elapsedMs, captured.diagnosticSelector);
        port.postMessage({ schema: 1, type: 'continuation', id: request.id, kind: request.kind, result, elapsedMs });
      } catch (error) { refuse(error); }
    });
    port.postMessage({ schema: 1, type: 'ready', moduleDigest32: captured.moduleDigest32, wasmDigest32: captured.wasmDigest32 });
  } catch (error) { refuse(error); }
}
if (!isMainThread) void run(parentPort, workerData);
