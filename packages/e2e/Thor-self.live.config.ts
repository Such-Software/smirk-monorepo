import {defineConfig} from '@playwright/test';
import {PRIVATE_USE,assertPrivateCapture} from './capture-policy.mjs';
assertPrivateCapture();
if (process.env.E_SWAPS_CLEAR_INFLIGHT || process.env.E_SWAPS_LEDGER || process.env.E2E_THORNODE_URL)
  throw new Error('Self-swap requires the default ledger and gateway, without clearance');
process.env.E2E_LANE='live';
process.env.E2E_MIN_EXECUTED='1';
process.env.E_SWAPS_RUN_ID??=String(Date.now());
export default defineConfig({
  testDir:'./tests/live',testMatch:/thor-self\.live\.spec\.ts$/,workers:1,retries:0,
  globalSetup:'./global-setup.ts',timeout:6*3600_000,expect:{timeout:60000},
  reporter:[['./private-reporter.ts'],['./skip-guard-reporter.ts']],quiet:true,preserveOutput:'never',use:PRIVATE_USE,
});
