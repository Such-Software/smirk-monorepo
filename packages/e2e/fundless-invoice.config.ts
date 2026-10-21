import { defineConfig } from '@playwright/test';
import base from './fundless-release.config.js';

// Separate admission: the auth spec and its zero-financial assertions stay unchanged.
export default defineConfig(base, {
  testMatch: 'invoice-denial.spec.ts', timeout: 240_000, globalTimeout: 300_000,
});
