import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { PRIVATE_USE, assertPrivateCapture } from './capture-policy.mjs';

assertPrivateCapture();
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
process.env.E2E_MIN_EXECUTED = 'selected';
/** Actual shared UI and desktop TS bridge, inert IPC only; no native settlement claim. */
export default defineConfig({
  testDir: fileURLToPath(new URL('./local-swaps', import.meta.url)), testMatch: 'lifecycle.spec.ts',
  timeout: 30_000, workers: 1, fullyParallel: false, retries: 0,
  reporter: [[fileURLToPath(new URL('./private-reporter.ts', import.meta.url))],
    [fileURLToPath(new URL('./skip-guard-reporter.ts', import.meta.url))]],
  quiet: true, preserveOutput: 'never', use: { ...PRIVATE_USE, browserName: 'chromium', headless: true },
});
