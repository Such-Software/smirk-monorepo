import { defineConfig } from '@playwright/test';
import { join } from 'node:path';
import { PRIVATE_USE, assertPrivateCapture } from './capture-policy.mjs';

assertPrivateCapture();
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
process.env.E2E_MIN_EXECUTED = 'selected';
export default defineConfig({
  testDir: './fundless', testMatch: 'permissions.spec.ts',
  outputDir: join(process.env.FUNDLESS_ROOT ?? '/private/tmp/smirk-fundless-refused', 'test-results'),
  globalSetup: './fundless-setup.ts',
  timeout: 180_000, globalTimeout: 240_000, expect: { timeout: 20_000 },
  fullyParallel: false, workers: 1, retries: 0,
  reporter: [['./private-reporter.ts'], ['./skip-guard-reporter.ts']],
  quiet: true, preserveOutput: 'never', use: PRIVATE_USE,
});
