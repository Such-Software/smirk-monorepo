/** Disposable public peer framing only. This module has no wallet or host authority. */
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createHash } from 'node:crypto';

export const PUBLIC_PEER_LIMITS = Object.freeze({ frameBytes: 72 * 1024, frames: 5, requests: 4,
  initializeMs: 10_000, jobMs: 20_000, closeMs: 5_000, moduleBytes: 4 * 1024 * 1024, wasmBytes: 16 * 1024 * 1024 });
export const PUBLIC_PEER_HOST_IMPORTS = Object.freeze({
  '@smirk/internal/protocol-reverse-owner': Object.freeze(['claimReverseMakerOwner','claimReverseStage','observeReverseStage','claimReverseFollowerSibling',
    'claimReverseRequesterOwner','claimReverseTradeStage','claimReverseLeaderPreparation','claimReverseLeaderSibling']),
  '@smirk/internal/protocol-bridge-host': Object.freeze(['claimHistoricalCreated','acquireSuccessor','beginSuccessor','claimFollowerRecoveryAction','claimOriginalFollowerRecoveryHost','claimRestoredFollowerRecovery',
    'dispatchFollowerRecoveryEffect','observeFollowerEconomicLtc','observeFollowerRecoveryAction','readFollowerRecoveryWowEvidence','registerFollowerRecoveryWatch','acquireCreate','checkLive','claimHost','compareReplace','completeLeaderCreated','completeLeaderInitialAdmission',
    'registerLeaderRecovery','completeLeaderRecovery','leaderSnapshot','liveSnapshot','loadUnderGrant','openObservation','quiesceAndRelease','readbackUnderGrant','revoke',
    'discoverSettlementWowDeposits','closeLeaderSettlement','compareReplaceLeaderSettlement','completeLeaderSettlement','dispatchSettlementEffect','loadLeaderSettlement','observeLeaderSettlement','observeSettlementLtc','openLeaderSettlement','readSettlementWowEvidence','readbackLeaderSettlement','registerSettlementWowWatch','revokeLeaderSettlement']),
  '@smirk/internal/protocol-owner': Object.freeze(['claimHistoricalPrepared','claimLeaderPreparation','claimLeaderSibling','claimMessagingPreparation','claimOwner','claimTradeStage',
    'claimHistoricalSettlement','claimLeaderSettlementPreparation','claimSettlementAction','observeSettlementAction','claimFollowerOwner','claimFollowerSibling','claimFollowerStage','claimInitialActiveFollowerOwner','observeFollowerStage']),
});
const records = new WeakMap();
function fail(stage) { const error = new Error('Public peer worker refused: ' + stage + '.'); records.set(error, stage); throw error; }
/** Reverse methods are linked only as denials in this forward-only qualification. */
export function closedForwardReverseModule(){return PUBLIC_PEER_HOST_IMPORTS['@smirk/internal/protocol-reverse-owner'].map(name=>`export function ${name}(){throw new Error("Reverse actions are outside the forward UI qualification");}`).join('\n');}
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
export function validatePublicPeerJob(value) {
  data(value, ['schema','id','offer','ack','now']);
  if (value.schema !== 1 || !Number.isSafeInteger(value.id) || value.id < 1 || value.id > PUBLIC_PEER_LIMITS.requests
    || typeof value.now !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value.now) || BigInt(value.now) > (1n << 64n) - 1n) fail('arguments');
  return { schema: 1, id: value.id, offer: wire(value.offer), ack: wire(value.ack), now: value.now };
}
export function validatePublicPeerFrames(value) {
  if (!Array.isArray(value) || value.length !== PUBLIC_PEER_LIMITS.frames) fail('output');
  return Array.from(value, wire);
}
function initialization(value) {
  data(value, ['schema','moduleSource','moduleDigest32','wasm','wasmDigest32']);
  if (value.schema !== 1 || typeof value.moduleSource !== 'string' || !value.moduleSource.length
    || Buffer.byteLength(value.moduleSource) > PUBLIC_PEER_LIMITS.moduleBytes || !(value.wasm instanceof Uint8Array)
    || !value.wasm.byteLength || value.wasm.byteLength > PUBLIC_PEER_LIMITS.wasmBytes) fail('bounds');
  const moduleSource = value.moduleSource, wasm = new Uint8Array(value.wasm);
  if (digest(moduleSource) !== hash(value.moduleDigest32) || digest(wasm) !== hash(value.wasmDigest32)) fail('identity');
  return { moduleSource, wasm, moduleDigest32: value.moduleDigest32, wasmDigest32: value.wasmDigest32 };
}
async function run(port, input) {
  let failed = false, hostCalls = 0, networkCalls = 0, requests = 0;
  const refuse = error => {
    if (failed) return; failed = true;
    const known = publicPeerCause(error), message = typeof error === 'string' ? error : undefined;
    port.postMessage({ schema: 1, type: 'failure', stage: known ?? (message === 'fixed peer Bid refused' || message === 'fixed peer bounds' ? 'peer' : 'unexpected') });
  };
  try {
    const captured = initialization(input);
    Object.defineProperty(globalThis, '__smirkPublicPeerForbiddenImport', { value: () => { hostCalls++; fail('host-import'); } });
    const network = () => { networkCalls++; fail('network'); };
    Object.defineProperty(globalThis, 'fetch', { value: network, configurable: false, writable: false });
    Object.defineProperty(globalThis, 'WebSocket', { value: network, configurable: false, writable: false });
    const native = await import('data:text/javascript;base64,' + Buffer.from(captured.moduleSource).toString('base64'));
    if (typeof native.default !== 'function' || typeof native.owned_leader_peer_bid !== 'function') fail('exports');
    await native.default({ module_or_path: captured.wasm });
    if (hostCalls || networkCalls) fail('forbidden-import');
    port.on('message', value => {
      if (failed) return;
      try {
        const request = validatePublicPeerJob(value);
        if (request.id !== requests + 1) fail('sequence'); requests++;
        const started = performance.now();
        const frames = validatePublicPeerFrames(native.owned_leader_peer_bid(request.offer, request.ack, BigInt(request.now)));
        if (hostCalls || networkCalls) fail('forbidden-import');
        const elapsedMs = Math.floor(performance.now() - started);
        if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0 || elapsedMs >= PUBLIC_PEER_LIMITS.jobMs) fail('deadline');
        port.postMessage({ schema: 1, type: 'frames', id: request.id, frames, elapsedMs });
      } catch (error) { refuse(error); }
    });
    port.postMessage({ schema: 1, type: 'ready', moduleDigest32: captured.moduleDigest32, wasmDigest32: captured.wasmDigest32 });
  } catch (error) { refuse(error); }
}
if (!isMainThread) void run(parentPort, workerData);
