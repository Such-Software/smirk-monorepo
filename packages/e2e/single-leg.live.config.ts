/**
 * One reviewed production payment. KEEP_PROFILES protects the local evidence.
 * Use E2E_SINGLE_LEG=ltc|wow|xmr E2E_SINGLE_MODE=dry|send with the B lane vars.
 * One unique absolute E2E_LIVE_RUN_DIR per candidate. Keep it for reconciliation.
 * Do not start a new run to retry an uncertain result.
 */
import { defineConfig } from '@playwright/test';
import { isAbsolute, join } from 'node:path';
import { existsSync } from 'node:fs';
import { LANE } from './fixtures/B-send-receive-history-dirs.js';

const env = process.env;
const mode = env.E2E_SINGLE_MODE, asset = env.E2E_SINGLE_LEG;
if ((asset !== 'ltc' && asset !== 'wow' && asset !== 'xmr') || (mode !== 'dry' && mode !== 'send') ||
    env.E2E_LIVE !== '1' || env.FOOTAGE !== 'off' || env.E2E_LIVE_KEEP_PROFILES !== '1' ||
    !env.E2E_LIVE_RUN_DIR || !isAbsolute(env.E2E_LIVE_RUN_DIR) ||
    !env.E2E_LIVE_WALLET_FILE || env.BACKEND_URL !== 'https://api.smirk.cash/api/v1' ||
    !(env.EXTENSION_DIST || env.E2E_LIVE_EXTENSION_ZIP) ||
    (mode === 'send' ? env.E2E_LIVE_MONEY !== '1' || env.ALLOW_PROD_WRITES !== '1'
                     : env.E2E_LIVE_MONEY === '1' || env.ALLOW_PROD_WRITES === '1'))
  throw Error('Single leg requires an explicit asset, mode, private B run directory, retained profiles, candidate, production URL, footage off and matching money gates.');
for (const previous of ['ltc', 'wow', 'xmr']) {
  const base = join(env.E2E_LIVE_RUN_DIR, LANE, previous);
  if (existsSync(base + '.attempt') && (asset === previous || !existsSync(base + '.reconciled')))
    throw Error('Prior attempt or unsettled transfer. Preserve the profiles and inspect the original payment.');
}
// B verifies and unpacks the staged zip, enforces private reporting and checks
// that this exact extension targets the configured server.
const { default: base } = await import('./B-send-receive-history.live.config.js');
export default defineConfig({
  ...base,
  testDir: './single-leg',
  projects: [{name: 'single-leg', testMatch: /single-leg\.spec\.ts$/}],
  retries: 0,
  repeatEach: 1,
  workers: 1,
});
