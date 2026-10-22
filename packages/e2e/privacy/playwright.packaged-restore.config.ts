import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { PRIVATE_USE, assertPrivateCapture } from '../capture-policy.mjs';

assertPrivateCapture();
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
process.env.E2E_MIN_EXECUTED = 'selected';
/** Separate opt-in lane; the ordinary seven startup cases keep their selection. */
export default defineConfig({
  testDir: fileURLToPath(new URL('.', import.meta.url)), testMatch: 'packaged-restore.restore.ts',
  timeout: 60_000, expect: { timeout: 15_000 }, workers: 1, fullyParallel: false, retries: 0,
  reporter: [[fileURLToPath(new URL('../private-reporter.ts', import.meta.url))],
    [fileURLToPath(new URL('../skip-guard-reporter.ts', import.meta.url))]],
  quiet: true, preserveOutput: 'never', use: PRIVATE_USE,
});
