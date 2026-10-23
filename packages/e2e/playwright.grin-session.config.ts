import { defineConfig } from '@playwright/test';
import { PRIVATE_USE, assertPrivateCapture } from './capture-policy.mjs';

assertPrivateCapture();
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

/** Fundless initiator persistence checks; no backend or chain is contacted. */
export default defineConfig({
  testDir: './tests',
  testMatch: 'grin-session.spec.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['./private-reporter.ts'], ['./skip-guard-reporter.ts']],
  quiet: true,
  preserveOutput: 'never',
  use: { ...PRIVATE_USE, headless: true },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
  ],
});
