/**
 * One private Alice to Carol public-link tip. Explicit opt-in only. Never
 * provide a claim link or a phrase on the command line. Keep the original run
 * directory and release ZIP for proof, recovery and any claim-only continuation.
 */
import { defineConfig } from '@playwright/test';
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { retainedDraft } from './single-tip/cancel-draft.js';
import { api, requireFact } from './single-tip/guards.js';
const e = process.env;
const dir = e.E2E_LIVE_RUN_DIR, mode = e.E2E_TIP_MODE;
const pay = mode === 'fund-claim' || mode === 'resume-claim';
requireFact((e.E2E_TIP_ASSET === 'wow' || e.E2E_TIP_ASSET === 'xmr') &&
  (mode === 'preflight' || mode === 'cancel-draft' || pay) && dir && isAbsolute(dir) &&
  e.E2E_LIVE === '1' && e.FOOTAGE === 'off' && !e.HEADED && !e.PWDEBUG && !e.DEBUG &&
  e.E2E_LIVE_KEEP_PROFILES === '1' && e.BACKEND_URL === api && e.E2E_LIVE_WALLET_FILE &&
  (!e.EXTENSION_DIST || (e.TEST_WORKER_INDEX !== undefined &&
    e.EXTENSION_DIST === join(homedir(),'Build','smirk-e2e','.scratch','B-extension-'+e.E2E_LIVE_EXTENSION_SHA256?.slice(0,16)))) &&
  e.E2E_LIVE_EXTENSION_ZIP && /^[0-9a-f]{64}$/.test(e.E2E_LIVE_EXTENSION_SHA256 ?? '') &&
  (pay ? e.E2E_LIVE_MONEY === '1' && e.ALLOW_PROD_WRITES === '1' :
         e.E2E_LIVE_MONEY === '0' && e.ALLOW_PROD_WRITES === '0'),
  'Choose a single private tip mode and asset with matching B wallet, ZIP, directory and money gates');
if (mode === 'cancel-draft') retainedDraft(dir,e.E2E_TIP_ASSET,e.E2E_LIVE_EXTENSION_SHA256!);
else if (!existsSync(dir)) mkdirSync(dir,{mode:0o700,recursive:true});
const stat = lstatSync(dir);
requireFact(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077),
  'The tip run directory must be private and owned by this operator');
if (mode !== 'cancel-draft') requireFact(!existsSync(join(dir,'tip-cancel.intent')) &&
  !existsSync(join(dir,'tip-claim.intent')) && !existsSync(join(dir,'tip-sweep.intent')) &&
  (mode === 'resume-claim' ? ['tip-create.intent','tip-draft.json','tip-funded.json'].every(f=>existsSync(join(dir,f))) :
    !existsSync(join(dir,'tip-create.intent'))),
  'A tip is unresolved or this claim has no funded receipt. Inspect the original records.');
// The normal B lane replaces a profile that fails to reopen. A funded tip
// requires preserving the original profiles even on an unlock failure.
const {default: base} = await import('./B-send-receive-history.live.config.js');
export default defineConfig({
  ...base,
  testDir:'./single-tip',
  projects:[{name:'single-tip',testMatch:/single-tip\.spec\.ts$/}],
  retries:0, repeatEach:1, workers:1,
});
