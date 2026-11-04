/**
 * Read-only public projection of pinned BasicSwap v0.19.0 /json/bids/<id>.
 * Source: basicswap/js_server.py:958-1041 and ui/util.py:353-402 at 277b46b.
 * No show_extra: that response includes a private shared view key. The default
 * response has no bid ID or explicit chain network and no adaptor graph txns.
 * A peer label, including Completed, never establishes settlement confirmation.
 */
const HEX_ID = /^[0-9a-f]{56}$/;
const HEX_TX = /^[0-9a-f]{64}$/;
const COINS = Object.freeze({ LTC: { name: 'Litecoin', decimals: 8 }, WOW: { name: 'Wownero', decimals: 11 } });
const PREFIX = Object.freeze({ mainnet: '', testnet: 't', regtest: 'rt' });
// Canonical labels from basicswap_util.strBidState, never reflected peer text.
const STATES = new Map([
  [1, 'Sent'], [2, 'Receiving'], [3, 'Received'], [4, 'Receiving accept'], [5, 'Accepted'],
  [6, 'Initiated'], [7, 'Participating'], [8, 'Completed'], [9, 'Script coin locked'],
  [10, 'Script coin spend tx valid'], [11, 'Scriptless coin locked'], [12, 'Script coin lock released'],
  [13, 'Script tx redeemed'], [14, 'Script pre-refund tx in chain'], [15, 'Scriptless tx redeemed'],
  [16, 'Scriptless tx recovered'], [17, 'Failed, refunded'], [18, 'Failed, swiped'], [19, 'Failed'],
  [20, 'Delaying'], [21, 'Timed-out'], [22, 'Abandoned'], [23, 'Error'], [24, 'Stalled (debug)'],
  [25, 'Rejected'], [26, 'Unknown bid state'], [27, 'Exchanged script lock tx sigs msg'],
  [28, 'Exchanged script lock spend tx msg'], [29, 'Request sent'], [30, 'Request accepted'],
  [31, 'Expired'], [32, 'Auto accept delay'], [33, 'Auto accept failed'], [34, 'Connect request sent'],
  [36, 'Failed, swiped, recovered'], [37, 'Failed, swiped, recovering'],
  [38, 'Failed, swiped, mercy unused'], [39, 'Failed, swiped, sending mercy'],
]);
const TERMINAL = new Map([[8, 'completed'], [17, 'refunded'], [18, 'swiped'], [19, 'failed'],
  [21, 'timed_out'], [22, 'abandoned'], [23, 'error'], [25, 'rejected'], [31, 'expired'],
  [36, 'swiped_recovered'], [38, 'swiped_mercy_unused']]);
const CODES = new Set(['invalid_expected_context', 'unsafe_endpoint', 'invalid_request_bounds',
  'authorization_unavailable', 'peer_unavailable', 'request_timed_out', 'request_aborted',
  'peer_redirect_refused', 'peer_authentication_refused', 'peer_http_error', 'peer_response_type',
  'peer_response_too_large', 'peer_response_invalid', 'peer_refusal', 'peer_offer_mismatch',
  'peer_pair_mismatch', 'peer_network_mismatch', 'peer_role_mismatch']);

export class BasicSwapPeerEvidenceError extends Error {
  constructor(code) {
    const safe = CODES.has(code) ? code : 'peer_response_invalid';
    super(`BasicSwap public evidence refused: ${safe}`);
    this.name = 'BasicSwapPeerEvidenceError';
    this.code = safe;
  }
}
const refuse = (code) => { throw new BasicSwapPeerEvidenceError(code); };
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const integer = (v) => Number.isSafeInteger(v) && v >= 0;

function context(value) {
  if (!object(value) || typeof value.bidId !== 'string' || typeof value.offerId !== 'string'
      || !HEX_ID.test(value.bidId) || !HEX_ID.test(value.offerId)
      || !Object.hasOwn(COINS, value.coinFrom) || !Object.hasOwn(COINS, value.coinTo)
      || value.coinFrom === value.coinTo || !Object.hasOwn(PREFIX, value.network)
      || !['leader', 'follower'].includes(value.role)) refuse('invalid_expected_context');
  // Copy known primitive values before any asynchronous request.
  return Object.freeze({ bidId: value.bidId, offerId: value.offerId, coinFrom: value.coinFrom,
    coinTo: value.coinTo, network: value.network, role: value.role });
}
function amount(value, coin) {
  const decimals = COINS[coin].decimals;
  // Upstream format_amount emits fixed precision decimal text, never a float.
  if (typeof value !== 'string' || !new RegExp(`^(0|[1-9][0-9]{0,19})\\.[0-9]{${decimals}}$`).test(value)) refuse('peer_response_invalid');
  const native = BigInt(value.replace('.', ''));
  if (native === 0n || native > 0xffff_ffff_ffff_ffffn) refuse('peer_response_invalid');
  return native.toString();
}
function transaction(value, confirms, ticker) {
  if (value === 'None' || value === undefined) {
    if (confirms !== 'None' && confirms !== undefined) refuse('peer_response_invalid');
    return null;
  }
  if (typeof value !== 'string' || !value.endsWith(` ${ticker}`)) refuse('peer_response_invalid');
  const txid = value.slice(0, -(ticker.length + 1));
  if (!HEX_TX.test(txid) || (confirms !== 'None' && !integer(confirms))) refuse('peer_response_invalid');
  return Object.freeze({ txid, peerConfirmations: confirms === 'None' ? null : confirms,
    chainVerified: false });
}
function project(raw, expected) {
  if (!object(raw)) refuse('peer_response_invalid');
  if (Object.hasOwn(raw, 'error') || raw.locked === true) refuse('peer_refusal');
  if (raw.offer_id !== expected.offerId) refuse('peer_offer_mismatch');
  if (raw.coin_from !== COINS[expected.coinFrom].name || raw.coin_to !== COINS[expected.coinTo].name) refuse('peer_pair_mismatch');
  const fromTicker = PREFIX[expected.network] + expected.coinFrom;
  const toTicker = PREFIX[expected.network] + expected.coinTo;
  if (raw.ticker_from !== fromTicker || raw.ticker_to !== toTicker) refuse('peer_network_mismatch');
  const reverse = expected.coinFrom === 'WOW';
  // Stock constructors persist explicit NULL for the inactive normal role.
  // Missing flags and a null active role still refuse: exactly one must be true.
  const sent = raw.was_sent === null ? false : raw.was_sent;
  const received = raw.was_received === null ? false : raw.was_received;
  if (typeof sent !== 'boolean' || typeof received !== 'boolean'
      || sent === received || raw.reverse_bid !== reverse) refuse('peer_role_mismatch');
  const role = sent === reverse ? 'leader' : 'follower';
  if (role !== expected.role) refuse('peer_role_mismatch');
  for (const key of ['created_at_timestamp', 'state_time_timestamp', 'expired_at']) {
    if (!integer(raw[key])) refuse('peer_response_invalid');
  }
  const state = STATES.get(raw.bid_state_ind);
  const known = state !== undefined && state === raw.bid_state && raw.bid_state_ind !== 26;
  const leaderTicker = reverse ? toTicker : fromTicker;
  const followerTicker = reverse ? fromTicker : toTicker;
  return Object.freeze({
    source: 'basicswap-json-bid-v0.19.0', requestedBidId: expected.bidId,
    bidIdentityEvidence: 'request_path_only', offerId: expected.offerId,
    coinFrom: expected.coinFrom, coinTo: expected.coinTo,
    amountFromNative: amount(raw.amt_from, expected.coinFrom),
    amountToNative: amount(raw.amt_to, expected.coinTo),
    reportedNetwork: expected.network, networkEvidence: 'peer_ticker_assertion',
    verifiedChainNetwork: 'unknown', peerRole: role,
    commercialRole: sent ? 'bidder' : 'offerer',
    createdAt: raw.created_at_timestamp, stateAt: raw.state_time_timestamp, expiresAt: raw.expired_at,
    peerState: known ? state : 'unknown',
    peerTerminalClaim: known ? (TERMINAL.get(raw.bid_state_ind) ?? null) : null,
    // These generic ITX/PTX fields are not the complete adaptor transaction graph.
    initiateTransaction: transaction(raw.initiate_tx, raw.initiate_conf, leaderTicker),
    participateTransaction: transaction(raw.participate_tx, raw.participate_conf, followerTicker),
    transactionGraphEvidence: 'unavailable_in_default_bid_response',
    settlementConfirmation: 'unknown',
  });
}

/** Pure projection, suitable only for public/synthetic fixture inputs. */
export function projectBasicSwapBidEvidence(raw, expected) {
  try { return project(raw, context(expected)); }
  catch (error) {
    if (error instanceof BasicSwapPeerEvidenceError) throw error;
    refuse('peer_response_invalid');
  }
}

/**
 * One authenticated GET to a literal operator-local endpoint. No retries,
 * polling, redirects, show_extra, funding, authorization decisions or logging.
 * authorization() supplies an existing enrolled Basic header in memory only.
 */
export async function readBasicSwapBidEvidence({ endpoint, expected, authorization,
  timeoutMs = 5_000, maxBodyBytes = 32_768, signal } = {}) {
  const admitted = context(expected);
  if (typeof endpoint !== 'string' || !/^https?:\/\/(127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}\/?$/.test(endpoint)) refuse('unsafe_endpoint');
  let base;
  try { base = new URL(endpoint); } catch { refuse('unsafe_endpoint'); }
  if (!base.port || Number(base.port) > 65535) refuse('unsafe_endpoint');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000
      || !Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > 65_536
      || (signal !== undefined && !(signal instanceof AbortSignal))) refuse('invalid_request_bounds');
  if (typeof authorization !== 'function') refuse('authorization_unavailable');
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  if (signal?.aborted) refuse('request_aborted');
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const abortPromise = new Promise((_, reject) => controller.signal.addEventListener('abort',
    () => reject(new BasicSwapPeerEvidenceError(timedOut ? 'request_timed_out' : 'request_aborted')), { once: true }));
  let response;
  try {
    let header;
    try { header = await Promise.race([Promise.resolve().then(authorization), abortPromise]); }
    catch (error) { if (controller.signal.aborted) throw error; refuse('authorization_unavailable'); }
    if (typeof header !== 'string' || header.length > 8192 || !/^Basic [A-Za-z0-9+/]+={0,2}$/.test(header)) refuse('authorization_unavailable');
    response = await Promise.race([fetch(new URL(`/json/bids/${admitted.bidId}`, base), {
      method: 'GET', redirect: 'manual', signal: controller.signal,
      headers: { Accept: 'application/json', Authorization: header },
    }), abortPromise]);
    if (response.status >= 300 && response.status < 400) refuse('peer_redirect_refused');
    if (response.status === 401 || response.status === 403) refuse('peer_authentication_refused');
    if (!response.ok) refuse('peer_http_error');
    if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) refuse('peer_response_type');
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^[0-9]+$/.test(declared) || BigInt(declared) > BigInt(maxBodyBytes))) refuse('peer_response_too_large');
    if (!response.body) refuse('peer_response_invalid');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), abortPromise]);
        if (done) break;
        size += value.byteLength;
        if (size > maxBodyBytes) refuse('peer_response_too_large');
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    let raw;
    try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { refuse('peer_response_invalid'); }
    return projectBasicSwapBidEvidence(raw, admitted);
  } catch (error) {
    if (controller.signal.aborted) refuse(timedOut ? 'request_timed_out' : 'request_aborted');
    if (error instanceof BasicSwapPeerEvidenceError) throw error;
    refuse('peer_unavailable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.abort();
    // Do not await cancellation from an unavailable endpoint past the deadline.
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
  }
}
