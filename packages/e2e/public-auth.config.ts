import { defineConfig } from '@playwright/test';
import { join } from 'node:path';
import { PRIVATE_USE, assertPrivateCapture } from './capture-policy.mjs';
assertPrivateCapture();
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
process.env.E2E_MIN_EXECUTED = 'selected';
export default defineConfig({
  testDir: './public-auth', testMatch: 'auth.spec.ts', globalSetup: './public-auth/setup.ts',
  outputDir: join(process.env.PUBLIC_AUTH_ROOT ?? '/private/tmp/smirk-public-auth-refused', 'test-results'),
  timeout: 240_000, globalTimeout: 300_000, expect: { timeout: 20_000 },
  fullyParallel: false, workers: 1, retries: 0,
  reporter: [['./private-reporter.ts'], ['./skip-guard-reporter.ts']],
  quiet: true, preserveOutput: 'never', use: PRIVATE_USE,
});
