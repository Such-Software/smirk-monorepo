import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { availablePort } from './fundless-sandbox.mjs';
import { startInvoiceRpc, invoiceEnvironment, assertInvoiceHealth, INVOICE } from './fundless-invoice.mjs';

const call = async (url, method, params = {}, options = {}) => fetch(`${url}/json_rpc`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: '0', method, params }), ...options,
});

test('invoice RPC permits one allocation and empty receipt reads; send and unknown methods are refused and counted', async () => {
  const rpc = await startInvoiceRpc(await availablePort());
  try {
    assert.equal((await (await call(rpc.url, 'get_balance')).json()).result.balance, 0);
    assert.deepEqual((await (await call(rpc.url, 'get_transfers')).json()).result, { in: [], pending: [], pool: [] });
    assert.deepEqual((await (await call(rpc.url, 'incoming_transfers')).json()).result, { transfers: [] });
    assert.equal((await (await call(rpc.url, 'create_address', { account_index: 0 })).json()).result.address, INVOICE.address);
    assert.equal((await call(rpc.url, 'create_address')).status, 403);
    for (const method of ['transfer', 'transfer_split', 'relay_tx', 'send_raw_transaction', 'store', 'unknown']) {
      assert.equal((await call(rpc.url, method)).status, 403);
    }
    assert.equal(rpc.counts.addresses, 1);
    assert.equal(rpc.counts.refused, 7);
    assert.equal(rpc.counts.sendOrRelay, 4);
  } finally { await rpc.close(); }
});

test('RPC refuses alternate paths, oversized bodies and malformed requests without reflecting input', async () => {
  const rpc = await startInvoiceRpc(await availablePort());
  const marker = 'private-request-sentinel';
  try {
    for (const response of [
      await fetch(`${rpc.url}/other`, { method: 'POST', body: marker }),
      await call(rpc.url, 'get_balance', {}, { body: marker }),
      await call(rpc.url, 'get_balance', {}, { body: marker.repeat(1024) }),
      await call(rpc.url, 'get_balance', {}, { body: JSON.stringify([{ method: 'get_balance' }]) }),
    ]) {
      assert.ok(response.status >= 400);
      assert.equal((await response.text()).includes(marker), false);
    }
    assert.ok(rpc.counts.refused > 0);
  } finally { await rpc.close(); }
});

test('invoice environment is local and explicitly independent, with only credits intake and no settlement/export', () => {
  const options = { socketDir: '/private/tmp/smirk-fundless-fixture/socket', port: 18081, origin: 'http://127.0.0.1:18081' };
  const env = invoiceEnvironment({}, { ...options, rpcUrl: 'http://127.0.0.1:18083' });
  assert.equal(env.OPERATED_PRODUCT_PROFILE, '');
  assert.equal(env.PAYMENTS_ENABLED, 'true');
  assert.equal(env.CREDITS_ENABLED, 'true');
  assert.equal(env.DIRECT_PAYMENT_ENABLED, 'false');
  for (const key of ['PAYOUTS_ENABLED', 'DIRECT_PAYOUTS_ENABLED', 'CREDITS_PAYOUTS_ENABLED', 'MATCH_PAYOUTS_ENABLED']) assert.equal(env[key], 'false');
  assert.equal(env.FINANCIAL_EVENT_SINK_URL, '');
  assert.equal(JSON.parse(env.CREDITS_PACKAGES)[0].price, INVOICE.atomic);
  for (const rpcUrl of ['http://localhost:18083', 'https://api.smirk.cash', options.origin]) assert.throws(() => invoiceEnvironment({}, { ...options, rpcUrl }));
});

test('the real provider handler presents exact WOW contract and denial ends before any send or permission touch', async () => {
  const { createWalletHandler } = await import('../../dapp-api/src/wallet-handler.ts');
  const origin = { origin: 'http://127.0.0.1:18081' };
  let providerCalls = 0, grantWrites = 0, approvals = 0;
  const provider = new Proxy({}, { get: () => async () => { providerCalls++; throw new Error('No wallet operation is available.'); } });
  const handler = createWalletHandler({
    provider,
    permissions: { get: async () => ({ origin: origin.origin, assets: ['wow'] }), set: async () => { grantWrites++; } },
    approval: async request => {
      approvals++;
      assert.equal(request.kind, 'requestPayment');
      assert.equal(request.origin.origin, origin.origin);
      assert.equal(request.asset, 'wow');
      assert.equal(request.amount, INVOICE.human);
      assert.equal(request.address, INVOICE.address);
      assert.equal(request.memo, INVOICE.memo);
      return { approved: false };
    },
  });
  const reply = await handler({ type: 'SMIRK_REQUEST', v: 1, id: 1, method: 'requestPayment',
    params: { asset: 'wow', amount: INVOICE.human, address: INVOICE.address, memo: INVOICE.memo } }, origin);
  assert.equal(reply.error?.code, 'USER_REJECTED');
  assert.equal(approvals, 1);
  assert.equal(providerCalls, 0);
  assert.equal(grantWrites, 0);
});


test('invoice health refuses fallback-free, payout, exporter and unknown wallet states', async () => {
  const good = { ready: true, checks: { database: 'up', wallet: 'up' }, walletHealthy: true,
    money: { paymentsEnabled: true, payoutsEnabled: false }, chain: { source: 'simulated', network: 'mainnet' }, financialEvents: { enabled: false } };
  let body = JSON.stringify(good);
  const server = createServer((_request, response) => response.end(body));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await assertInvoiceHealth(origin);
    for (const change of [{ money: { paymentsEnabled: false, payoutsEnabled: false } },
      { money: { paymentsEnabled: true, payoutsEnabled: true } }, { financialEvents: { enabled: true } },
      { checks: { database: 'up', wallet: 'not_required' } }, { chain: { source: 'daemon', network: 'mainnet' } }]) {
      body = JSON.stringify({ ...good, ...change }); await assert.rejects(assertInvoiceHealth(origin));
    }
    for (body of ['{}', 'invalid', 'x'.repeat(16385)]) await assert.rejects(assertInvoiceHealth(origin));
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
