/** Independent local invoice mechanics only. This is not an operated-product profile or wallet RPC. */
import { createServer } from 'node:http';
import { FundlessRefusal } from './fundless-error.mjs';
import { localEndpoint } from './fundless-release.mjs';
import { gameEnvironment } from './fundless-game.mjs';

// Reviewed public recipient fixture, not an owner wallet: declared release source
// eac706b9ff2f4fbdaefe8ba9274f859e8c3ba571, packages/e2e/tests/dapp-payment.spec.ts.
// The RPC double does not establish checksum validity or actual wallet ownership.
export const INVOICE = Object.freeze({
  address: 'WW454V3kHSKTQtxBpR12MLK8XTd2wHFxkeeW7X5XdnaFZvvmPNVTk357SL8rpfm5Wj1htTn9PVb48csdzpK8mf5233oDBszub',
  atomic: '12345678901', human: '0.12345678901', packageId: 'local_denial_only',
  memo: 'Wownerogue 10 credits package (WOW)', name: 'Local invoice-denial fixture, not an official service',
});

export function invoiceEnvironment(env, options) {
  const rpc = localEndpoint(options.rpcUrl, '');
  const origin = localEndpoint(options.origin, '');
  if (rpc.port === origin.port || options.port !== origin.port) throw new FundlessRefusal('The invoice RPC requires its own literal-loopback port.');
  return { ...gameEnvironment(env, options),
    OPERATED_PRODUCT_PROFILE: '', HOSTED_BY_NAME: INVOICE.name, OPERATOR_NAME: INVOICE.name,
    GAME_MODE: 'PAID_CREDITS', PAYMENTS_ENABLED: 'true', PAYMENT_MODES: 'credits', CREDITS_ENABLED: 'true',
    CREDITS_REQUIRES_ADDRESS: 'false', DIRECT_REQUIRES_ADDRESS: 'false',
    CREDITS_PACKAGES: JSON.stringify([{ id: INVOICE.packageId, credits: 10, bonus: 0, price: INVOICE.atomic }]),
    PRIMARY_WALLET_ENDPOINT: options.rpcUrl,
  };
}

/** Only this listener can allocate the fixed recipient. It cannot accept funds or send transactions. */
export async function startInvoiceRpc(port) {
  localEndpoint(`http://127.0.0.1:${port}`, '');
  const counts = { requests: 0, addresses: 0, refused: 0, sendOrRelay: 0 };
  const increment = name => { counts[name] = Math.min(999999, counts[name] + 1); };
  const server = createServer((request, response) => {
    increment('requests');
    const refuse = () => { increment('refused'); response.writeHead(403, { Connection: 'close' }); response.end('Refused by local invoice fixture.'); };
    request.setTimeout(3000, () => request.destroy());
    if (request.method !== 'POST' || request.url !== '/json_rpc' || request.headers.authorization ||
        !/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) { refuse(); request.resume(); return; }
    let body = '', bytes = 0, oversized = false;
    request.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 8192) { oversized = true; body = ''; }
      else if (!oversized) body += chunk.toString('utf8');
    });
    request.on('end', () => {
      let message;
      try { if (!oversized) message = JSON.parse(body); } catch { /* No input is returned or logged. */ }
      if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || message.id !== '0' ||
          typeof message.method !== 'string' || !message.params || Array.isArray(message.params) || typeof message.params !== 'object') return refuse();
      const method = message.method;
      let result;
      switch (method) {
        case 'get_version': result = { version: 1 }; break;
        case 'get_height': result = { height: 1 }; break;
        case 'get_address': result = { address: INVOICE.address }; break;
        case 'validate_address':
          if (message.params.address !== INVOICE.address) return refuse();
          result = { valid: true, nettype: 'mainnet' }; break;
        case 'create_address':
          if (counts.addresses !== 0 || message.params.account_index !== 0) return refuse();
          increment('addresses'); result = { address: INVOICE.address, address_index: 1 }; break;
        case 'get_balance': result = { balance: 0, unlocked_balance: 0 }; break;
        case 'get_transfers': result = { in: [], pending: [], pool: [] }; break;
        case 'incoming_transfers': result = { transfers: [] }; break;
        default:
          if (/transfer|relay|broadcast|send/i.test(method)) increment('sendOrRelay');
          return refuse();
      }
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ jsonrpc: '2.0', id: '0', result }));
    });
    request.on('error', () => response.destroy());
  });
  server.on('clientError', (_error, socket) => { increment('refused'); socket.destroy(); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${port}`, counts,
    close: () => new Promise((resolve, reject) => { server.closeAllConnections(); server.close(error => error ? reject(error) : resolve()); }),
  };
}

export async function assertInvoiceHealth(origin) {
  localEndpoint(origin, '');
  let body;
  try {
    const response = await fetch(`${origin}/health/ready`, { signal: AbortSignal.timeout(1000), redirect: 'error' });
    if (response.status !== 200 || !response.body) throw new Error();
    const reader = response.body.getReader(); let bytes = 0, text = '';
    try {
      for (;;) {
        const next = await reader.read(); if (next.done) break;
        bytes += next.value.length; if (bytes > 16384) throw new Error();
        text += Buffer.from(next.value).toString('utf8');
      }
      body = JSON.parse(text);
    } finally { await reader.cancel(); }
  } catch { throw new FundlessRefusal('Local invoice readiness is unavailable, malformed, oversized or outside its deadline.'); }
  if (body.ready !== true || body.checks?.database !== 'up' || body.checks?.wallet !== 'up' || body.walletHealthy !== true ||
      body.money?.paymentsEnabled !== true || body.money?.payoutsEnabled !== false ||
      body.chain?.source !== 'simulated' || body.chain?.network !== 'mainnet' || body.financialEvents?.enabled !== false) {
    throw new FundlessRefusal('Local invoice readiness differs from the explicit credits-intake, refusing-RPC and no-settlement fixture.');
  }
}

// One app-created pending invoice is the sole exception to this child's zero-financial assertions.
export const invoiceDatabaseAssertion = linked => `SELECT
  (SELECT count(*) FROM users WHERE smirk_public_key IS NOT NULL) = ${linked ? 1 : 0}
  AND (SELECT count(*) FROM smirk_challenges WHERE used) ${linked ? '>= 2' : '= 0'}
  AND (SELECT count(*) FROM payments) = 1
  AND (SELECT count(*) FROM payments p JOIN users u ON u.id=p.user_id
    WHERE p.status='pending' AND p.payment_type='credits_package' AND p.product_id='${INVOICE.packageId}'
      AND p.expected_amount=${INVOICE.atomic} AND p.subaddress='${INVOICE.address}'
      AND COALESCE(p.received_amount,0)=0 AND COALESCE(p.confirmations,0)=0
      AND p.tx_hash IS NULL AND p.block_height IS NULL AND p.confirmed_at IS NULL
      AND p.confirmation_evidence_at IS NULL
      AND p.description='${INVOICE.memo}' AND p.expires_at > now()
      AND ${linked ? 'u.smirk_public_key IS NOT NULL' : 'u.smirk_public_key IS NULL'}) = 1
  AND NOT EXISTS (SELECT 1 FROM users WHERE credits IS DISTINCT FROM 0 OR total_credits_purchased IS DISTINCT FROM 0 OR total_payouts_received IS DISTINCT FROM 0 OR payout_address IS NOT NULL OR race_entries IS DISTINCT FROM 0 OR premium_level IS DISTINCT FROM 'free')
  AND NOT EXISTS (SELECT 1 FROM payment_receipts)
  AND NOT EXISTS (SELECT 1 FROM payment_late_reviews)
  AND NOT EXISTS (SELECT 1 FROM payouts)
  AND NOT EXISTS (SELECT 1 FROM credit_transactions)
  AND NOT EXISTS (SELECT 1 FROM race_entry_transactions)
  AND NOT EXISTS (SELECT 1 FROM race_entry_lots)
  AND NOT EXISTS (SELECT 1 FROM payment_entitlement_grants)
  AND NOT EXISTS (SELECT 1 FROM user_pack_entitlements)
  AND NOT EXISTS (SELECT 1 FROM games)
  AND NOT EXISTS (SELECT 1 FROM matches)
  AND NOT EXISTS (SELECT 1 FROM match_queue_entries)
  AND NOT EXISTS (SELECT 1 FROM financial_event_outbox)`;
