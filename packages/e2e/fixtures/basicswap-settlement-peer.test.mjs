import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { BasicSwapPeerEvidenceError, projectBasicSwapBidEvidence, readBasicSwapBidEvidence } from './basicswap-settlement-peer.mjs';

// Deliberately public fixture markers, not wallet material or enrolled credentials.
const CANARY = 'PUBLIC_PRIVATE_FIELD_CANARY_DO_NOT_REFLECT';
const expected = Object.freeze({ bidId: 'ab'.repeat(28), offerId: 'cd'.repeat(28),
  coinFrom: 'LTC', coinTo: 'WOW', network: 'mainnet', role: 'leader' });
const authorization = async () => 'Basic PUBLICFIXTUREONLY';
const bid = (patch = {}) => ({ coin_from: 'Litecoin', coin_to: 'Wownero',
  ticker_from: 'LTC', ticker_to: 'WOW', amt_from: '0.10000001', amt_to: '25.00000000001',
  offer_id: expected.offerId, was_sent: false, was_received: true, reverse_bid: false,
  created_at_timestamp: 100, state_time_timestamp: 150, expired_at: 700,
  bid_state_ind: 9, bid_state: 'Script coin locked',
  initiate_tx: 'None', initiate_conf: 'None', participate_tx: 'None', participate_conf: 'None',
  ...patch });
const refuses = async (operation, code) => assert.rejects(operation, (error) => {
  assert.ok(error instanceof BasicSwapPeerEvidenceError);
  assert.equal(error.code, code);
  assert.ok(!String(error).includes(CANARY));
  assert.equal(error.cause, undefined);
  return true;
});
async function server(t, handler) {
  const service = http.createServer(handler);
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { service.closeAllConnections(); service.close(resolve); }));
  return `http://127.0.0.1:${service.address().port}`;
}
const json = (response, body) => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };

test('public projection keeps exact native units and marks identity, network and settlement limits', () => {
  const out = projectBasicSwapBidEvidence(bid(), expected);
  assert.equal(out.amountFromNative, '10000001');
  assert.equal(out.amountToNative, '2500000000001');
  assert.equal(out.requestedBidId, expected.bidId);
  assert.equal(out.bidIdentityEvidence, 'request_path_only');
  assert.equal(out.networkEvidence, 'peer_ticker_assertion');
  assert.equal(out.verifiedChainNetwork, 'unknown');
  assert.equal(out.peerRole, 'leader');
  assert.equal(out.commercialRole, 'offerer');
  assert.equal(out.settlementConfirmation, 'unknown');
  assert.equal(out.transactionGraphEvidence, 'unavailable_in_default_bid_response');
});

test('expected IDs must be canonical strings, never coercible objects', () => {
  for (const key of ['bidId', 'offerId']) {
    let coerced = false;
    const disguised = { privateMarker: CANARY, toString() { coerced = true; return expected[key]; } };
    assert.throws(() => projectBasicSwapBidEvidence(bid(), { ...expected, [key]: disguised }), (error) => {
      assert.ok(error instanceof BasicSwapPeerEvidenceError);
      assert.equal(error.code, 'invalid_expected_context');
      assert.ok(!String(error).includes(CANARY)); return true;
    });
    assert.equal(coerced, false);
  }
});

test('every direction and commercial role derives the expected protocol role', () => {
  for (const reverse of [false, true]) for (const sent of [false, true]) {
    const role = sent === reverse ? 'leader' : 'follower';
    const context = { ...expected, coinFrom: reverse ? 'WOW' : 'LTC', coinTo: reverse ? 'LTC' : 'WOW', role };
    const raw = bid({ coin_from: reverse ? 'Wownero' : 'Litecoin', coin_to: reverse ? 'Litecoin' : 'Wownero',
      ticker_from: context.coinFrom, ticker_to: context.coinTo,
      amt_from: reverse ? '25.00000000001' : '0.10000001', amt_to: reverse ? '0.10000001' : '25.00000000001',
      reverse_bid: reverse, was_sent: sent, was_received: !sent });
    assert.equal(projectBasicSwapBidEvidence(raw, context).peerRole, role);
    assert.deepEqual(projectBasicSwapBidEvidence({ ...raw, [sent ? 'was_received' : 'was_sent']: null }, context),
      projectBasicSwapBidEvidence(raw, context));
    assert.throws(() => projectBasicSwapBidEvidence(raw, { ...context, role: role === 'leader' ? 'follower' : 'leader' }), BasicSwapPeerEvidenceError);
  }
});

test('peer terminal labels and unknown or contradictory state never confirm settlement', () => {
  for (const [index, label, claim] of [[8, 'Completed', 'completed'], [17, 'Failed, refunded', 'refunded'],
    [18, 'Failed, swiped', 'swiped'], [999, CANARY, null], [8, CANARY, null], [26, 'Unknown bid state', null]]) {
    const out = projectBasicSwapBidEvidence(bid({ bid_state_ind: index, bid_state: label }), expected);
    assert.equal(out.peerTerminalClaim, claim);
    assert.equal(out.settlementConfirmation, 'unknown');
    assert.ok(!JSON.stringify(out).includes(CANARY));
    if (!claim) assert.equal(out.peerState, 'unknown');
  }
});

test('private and untrusted extra fields never escape, including transaction and session canaries', () => {
  const raw = bid({ xmr_b_shared_viewkey: CANARY, xmr_b_half_privatekey: CANARY,
    xmr_b_half_privatekey_remote: CANARY, state_description: CANARY, events: [CANARY],
    message_nets: CANARY, addr_from: CANARY, txns: [{ txid: CANARY }], session: CANARY });
  const out = projectBasicSwapBidEvidence(raw, expected);
  assert.ok(!JSON.stringify(out).includes(CANARY));
  assert.deepEqual(out, projectBasicSwapBidEvidence(bid(), expected));
});

test('known public transaction fields remain peer observations only', () => {
  const out = projectBasicSwapBidEvidence(bid({ initiate_tx: `${'ef'.repeat(32)} LTC`, initiate_conf: 20 }), expected);
  assert.equal(out.initiateTransaction.txid, 'ef'.repeat(32));
  assert.equal(out.initiateTransaction.peerConfirmations, 20);
  assert.equal(out.initiateTransaction.chainVerified, false);
  assert.equal(out.settlementConfirmation, 'unknown');
});

test('pair, network, offer, ambiguous roles and malformed exact amounts refuse', () => {
  for (const patch of [{ offer_id: 'ee'.repeat(28) }, { coin_to: 'Monero' }, { ticker_from: 'rtLTC' },
    { ticker_to: 'tWOW' }, { reverse_bid: true }, { was_sent: true }, { was_received: 1 },
    { amt_from: 0.1 }, { amt_from: '1e-8' }, { amt_to: '1.000000000001' },
    { amt_from: '184467440738.00000000' }, { amt_from: '0.00000000' },
    { created_at_timestamp: NaN }, { initiate_tx: CANARY }, { error: CANARY }]) {
    assert.throws(() => projectBasicSwapBidEvidence(bid(patch), expected), (error) => {
      assert.ok(error instanceof BasicSwapPeerEvidenceError);
      assert.ok(!String(error).includes(CANARY)); return true;
    });
  }
});

test('literal local URL and auth admission precede any request', async () => {
  for (const endpoint of [undefined, 'https://example.com:443', 'http://localhost:1234',
    'http://user:password@127.0.0.1:1234', 'http://127.0.0.1:1234/?secret=public',
    'http://127.0.0.1:1234/other', 'http://127.0.0.1:1234/#fragment', 'http://2130706433:1234',
    'http://127.0.0.1:99999']) {
    await refuses(() => readBasicSwapBidEvidence({ endpoint, expected, authorization }), 'unsafe_endpoint');
  }
  await refuses(() => readBasicSwapBidEvidence({ endpoint: 'http://127.0.0.1:1234', expected }), 'authorization_unavailable');
  await refuses(() => readBasicSwapBidEvidence({ endpoint: 'http://127.0.0.1:1234', expected, authorization, maxBodyBytes: 65537 }), 'invalid_request_bounds');
});

test('real loopback GET uses exact path, auth and no private expansion', async (t) => {
  let requested = false;
  const endpoint = await server(t, (request, response) => {
    requested = true;
    assert.equal(request.method, 'GET');
    assert.equal(request.url, `/json/bids/${expected.bidId}`);
    assert.equal(request.headers.authorization, 'Basic PUBLICFIXTUREONLY');
    json(response, bid({ xmr_b_shared_viewkey: CANARY }));
  });
  const out = await readBasicSwapBidEvidence({ endpoint, expected, authorization });
  assert.ok(requested);
  assert.ok(!JSON.stringify(out).includes(CANARY));
  assert.equal(out.settlementConfirmation, 'unknown');
});

test('redirects are refused without forwarding auth or contacting the target', async (t) => {
  let contacted = false;
  const target = await server(t, (_, response) => { contacted = true; json(response, bid()); });
  const endpoint = await server(t, (_, response) => { response.writeHead(302, { Location: target }); response.end(CANARY); });
  await refuses(() => readBasicSwapBidEvidence({ endpoint, expected, authorization }), 'peer_redirect_refused');
  assert.equal(contacted, false);
});

test('real loopback refuses auth errors, HTTP errors, invalid bodies and wrong content types', async (t) => {
  for (const [status, contentType, body, code] of [[401, 'application/json', CANARY, 'peer_authentication_refused'],
    [503, 'text/plain', CANARY, 'peer_http_error'], [200, 'text/html', CANARY, 'peer_response_type'],
    [200, 'application/json', `{"${CANARY}":`, 'peer_response_invalid'],
    [200, 'application/json', JSON.stringify({ error: CANARY }), 'peer_refusal']]) {
    const endpoint = await server(t, (_, response) => { response.writeHead(status, { 'Content-Type': contentType }); response.end(body); });
    await refuses(() => readBasicSwapBidEvidence({ endpoint, expected, authorization }), code);
  }
});

test('declared and streamed body caps refuse before a status can indicate completion', async (t) => {
  for (const declared of [false, true]) {
    const endpoint = await server(t, (_, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json', ...(declared ? { 'Content-Length': '100000' } : {}) });
      response.write(CANARY.repeat(20)); response.end();
    });
    await refuses(() => readBasicSwapBidEvidence({ endpoint, expected, authorization, maxBodyBytes: 32 }), 'peer_response_too_large');
  }
});

test('time bound covers authorization and streaming body, and external abort is sanitized', async (t) => {
  const endpoint = await server(t, (_, response) => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.write('{'); });
  await refuses(() => readBasicSwapBidEvidence({ endpoint, expected, authorization, timeoutMs: 30 }), 'request_timed_out');
  await refuses(() => readBasicSwapBidEvidence({ endpoint, expected, authorization: () => new Promise(() => {}), timeoutMs: 20 }), 'request_timed_out');
  await refuses(() => readBasicSwapBidEvidence({ endpoint, expected, authorization: () => { throw new Error(CANARY); } }), 'authorization_unavailable');
  const controller = new AbortController(); controller.abort(new Error(CANARY));
  await refuses(() => readBasicSwapBidEvidence({ endpoint, expected, authorization, signal: controller.signal }), 'request_aborted');
});

test('unavailable peer remains a sanitized failure', async () => {
  const service = http.createServer();
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${service.address().port}`;
  await new Promise((resolve) => service.close(resolve));
  await refuses(() => readBasicSwapBidEvidence({ endpoint, expected, authorization }), 'peer_unavailable');
});

test('actual pinned SQLite and stock serializer preserve inactive null roles in public observations', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../../crates/basicswap-desktop-engine/tests/fixtures/stock-bid-roles.json', import.meta.url), 'utf8'));
  assert.equal(fixture.reference_commit, '277b46b0278f1cc76199f7e847988647a1b36e38');
  const generator = readFileSync(new URL('../../../scripts/generate-basicswap-bid-role-fixtures.py', import.meta.url));
  assert.equal(createHash('sha256').update(generator).digest('hex'), fixture.generator_sha256);
  for (const [name, role] of [['Maker', 'leader'], ['Taker', 'follower']]) {
    const stock = fixture.roles[name];
    const raw = stock.observer_wire;
    const active = name === 'Maker' ? 'was_received' : 'was_sent';
    const inactive = name === 'Maker' ? 'was_sent' : 'was_received';
    assert.equal(stock.db_roundtrip[inactive], null);
    assert.equal(raw[inactive], null);
    assert.equal(raw[active], true);
    const context = { ...expected, bidId: stock.bid_id, offerId: raw.offer_id, role };
    const observed = projectBasicSwapBidEvidence(raw, context);
    assert.equal(observed.peerRole, role);
    assert.equal(observed.commercialRole, name === 'Maker' ? 'offerer' : 'bidder');
    assert.equal(observed.amountFromNative, '10000000');
    assert.equal(observed.amountToNative, '200000000000');
    assert.equal(observed.settlementConfirmation, 'unknown');
    const wrongRole = role === 'leader' ? 'follower' : 'leader';
    assert.throws(() => projectBasicSwapBidEvidence(raw, { ...context, role: wrongRole }), BasicSwapPeerEvidenceError);
    for (const key of [active, inactive]) {
      const missing = { ...raw }; delete missing[key];
      assert.throws(() => projectBasicSwapBidEvidence(missing, context), BasicSwapPeerEvidenceError);
      for (const invalid of [undefined, 0, 1, 'false', 'true', {}]) {
        assert.throws(() => projectBasicSwapBidEvidence({ ...raw, [key]: invalid }, context), BasicSwapPeerEvidenceError);
      }
    }
    assert.throws(() => projectBasicSwapBidEvidence({ ...raw, [active]: null }, context), BasicSwapPeerEvidenceError);
    assert.throws(() => projectBasicSwapBidEvidence({ ...raw, [active]: false }, context), BasicSwapPeerEvidenceError);
    assert.throws(() => projectBasicSwapBidEvidence({ ...raw, [inactive]: true }, context), BasicSwapPeerEvidenceError);
    assert.deepEqual(projectBasicSwapBidEvidence({ ...raw, [inactive]: false }, context), observed);
  }
});
