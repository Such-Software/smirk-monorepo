import { defineConfig } from '@playwright/test';
import { PRIVATE_USE, assertPrivateCapture } from './capture-policy.mjs';

assertPrivateCapture();
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
process.env.E2E_MIN_EXECUTED ??= 'selected';

/** Real Grin slatepack screens over a persisted store on a loopback page; no prod, no backend. */
export default defineConfig({
  testDir: './tests',
  testMatch: 'grin-draft-fixture.spec.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['./private-reporter.ts'], ['./skip-guard-reporter.ts']],
  quiet: true,
  preserveOutput: 'never',
  use: { ...PRIVATE_USE, headless: true },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
