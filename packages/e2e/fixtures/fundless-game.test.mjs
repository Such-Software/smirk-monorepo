import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { assertGameHealth } from './fundless-game.mjs';

test('real health admission refuses unknown, funded, wallet-connected and oversized responses', async () => {
  const good = { ready: true, checks: { database: 'up', wallet: 'not_required' }, walletHealthy: false,
    money: { paymentsEnabled: false, payoutsEnabled: false }, chain: { source: 'simulated', network: 'mainnet' }, financialEvents: { enabled: false } };
  let body = JSON.stringify(good), status = 200;
  const server = createServer((_request, response) => { response.writeHead(status); response.end(body); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await assertGameHealth(origin);
    for (const change of [{ ready: false }, { money: { paymentsEnabled: true, payoutsEnabled: false } },
      { walletHealthy: true }, { checks: { database: 'down', wallet: 'not_required' } }, { chain: { source: 'rpc' } },
      { financialEvents: { enabled: true } }]) {
      body = JSON.stringify({ ...good, ...change }); await assert.rejects(assertGameHealth(origin));
    }
    for (body of ['{}', 'not JSON', 'x'.repeat(16385)]) await assert.rejects(assertGameHealth(origin));
    status = 503; body = JSON.stringify(good); await assert.rejects(assertGameHealth(origin));
  } finally { await new Promise(resolve => server.close(resolve)); }
});
