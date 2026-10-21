/** Real Wowngeon source and readiness admission, with no financial capability. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FundlessRefusal } from './fundless-error.mjs';

// Independent account entry source reviewed before this lane admits a wallet.
export const GAME_SOURCE = '6fca51695b941f3ef495912cc77b73790b490888';
// Independent invoice child only. Original free/auth admission remains fixed above.
export const INVOICE_GAME_SOURCE = '65a5f962ebf36c58698d631ab1a8e2465a8d8920';

export function assertGameSource(source) {
  return assertPinnedGameSource(source, GAME_SOURCE);
}

export function assertInvoiceGameSource(source) {
  return assertPinnedGameSource(source, INVOICE_GAME_SOURCE);
}

// Expected identity is supplied only by the two source-owned wrappers, never operator input.
function assertPinnedGameSource(source, expectedSource) {
  try {
    const git = args => execFileSync('/usr/bin/git', ['-C', source, ...args], {
      env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (git(['rev-parse', 'HEAD']) !== expectedSource || git(['status', '--porcelain', '--untracked-files=all'])) throw new Error();
    for (let at = source; ; at = dirname(at)) {
      if (existsSync(join(at, '.env')) || existsSync(join(at, 'src', '.env'))) throw new Error();
      if (dirname(at) === at) break;
    }
    if ([join(source, '.npmrc'), join(source, 'src', '.npmrc')].some(existsSync)) throw new Error();
    return { source: expectedSource, lockSha256: createHash('sha256').update(readFileSync(join(source, 'src', 'package-lock.json'))).digest('hex') };
  } catch { throw new FundlessRefusal('Wowngeon requires clean pinned isolated source, a readable lockfile, and no project npm configuration or dotenv input.'); }
}

export function gameEnvironment(env, { socketDir, port, origin }) {
  return {
    ...env, NODE_ENV: 'debug', DOTENV_CONFIG_PATH: '/dev/null', HOST: '127.0.0.1', PORT: String(port),
    DB_HOST: socketDir, DB_PORT: '5432', DB_NAME: 'wowngeon', DB_USER: 'fixture', DB_PASSWORD: '',
    PAYMENTS_ENABLED: 'false', PAYOUTS_ENABLED: 'false', DIRECT_PAYMENT_ENABLED: 'false', CREDITS_ENABLED: 'false',
    DIRECT_PAYOUTS_ENABLED: 'false', CREDITS_PAYOUTS_ENABLED: 'false', MATCH_PAYOUTS_ENABLED: 'false',
    FREE_PLAY_ENABLED: 'true', GAME_MODE: 'free', SMIRK_ENABLED: 'true', MONERO_NETWORK: 'mainnet', CRYPTO_TYPE: 'WOW',
    TAVERN_ENABLED: 'true', MATCH_ENABLED: 'true', MATCH_CRYPTO_RACE_ENABLED: 'false',
    SIMULATED_BLOCKS: 'true', BLOCK_SOURCE: 'simulated', DEBUG_HOTKEYS: 'false',
    HOSTED_BY: origin, NOSTR_CHAT_ENABLED: 'false', FINANCIAL_EVENT_SINK_URL: '', FINANCIAL_EVENT_SINK_TOKEN: '',
    PRIMARY_WALLET_ENDPOINT: 'http://127.0.0.1:9', RPC_ENDPOINTS: 'http://127.0.0.1:9',
    PRIMARY_RPC_ENDPOINT: 'http://127.0.0.1:9', FALLBACK_RPC_ENDPOINT: 'http://127.0.0.1:9',
  };
}

export async function assertGameHealth(origin) {
  const refusal = cause => new FundlessRefusal(`Wowngeon readiness refused: ${cause}.`);
  let response;
  try { response = await fetch(`${origin}/health/ready`, { signal: AbortSignal.timeout(1000), redirect: 'error' }); }
  catch { throw refusal('local endpoint unavailable within its deadline'); }
  if (response.status !== 200 || !response.body) throw refusal(`HTTP ${response.status} or missing response body`);
  const reader = response.body.getReader();
  let bytes = 0, body = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > 16384) throw refusal('response exceeds its byte bound');
      body += Buffer.from(next.value).toString('utf8');
    }
    let health;
    try { health = JSON.parse(body); } catch { throw refusal('response is not valid JSON'); }
    for (const [ok, cause] of [
      [health?.ready === true, 'ready state is false or unknown'],
      [health?.checks?.database === 'up', 'migrated database is unavailable or unknown'],
      [health?.checks?.wallet === 'not_required' && health?.walletHealthy === false, 'wallet RPC is active, required or unknown'],
      [health?.money?.paymentsEnabled === false && health?.money?.payoutsEnabled === false, 'money paths are enabled or unknown'],
      [health?.chain?.source === 'simulated' && health?.chain?.network === 'mainnet', 'simulated mainnet-labelled block fixture is unconfirmed'],
      [health?.financialEvents?.enabled === false, 'financial event exporter is enabled or unknown'],
    ]) if (!ok) throw refusal(cause);
  } catch (error) {
    if (error instanceof FundlessRefusal) throw error;
    throw refusal('response stream exceeded its deadline or failed');
  }
  finally { try { await reader.cancel(); } catch { /* Preserve the fixed stream failure above. */ } }
}

// Only this boolean crosses the DB boundary. No account, bearer, key or nonce is returned.
export const gameDatabaseAssertion = login => `SELECT
  (SELECT count(*) FROM users WHERE smirk_public_key IS NOT NULL) = ${login ? 1 : 0}
  AND (SELECT count(*) FROM smirk_challenges WHERE used) ${login ? '>= 2' : '= 0'}
  AND NOT EXISTS (SELECT 1 FROM users WHERE credits IS DISTINCT FROM 0 OR total_credits_purchased IS DISTINCT FROM 0 OR total_payouts_received IS DISTINCT FROM 0 OR payout_address IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM payments)
  AND NOT EXISTS (SELECT 1 FROM payouts)
  AND NOT EXISTS (SELECT 1 FROM credit_transactions)
  AND NOT EXISTS (SELECT 1 FROM race_entry_transactions)
  AND NOT EXISTS (SELECT 1 FROM financial_event_outbox)`;
