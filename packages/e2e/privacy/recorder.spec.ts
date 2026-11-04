import { test } from '../fixtures/private-test';
import { expect } from '@playwright/test';
import { qualifyStartupPrivacyRecorder, createStartupCanaryExtension } from '../fixtures/startup-privacy-canary';
import { launchStartupPrivacyBrowser } from '../fixtures/startup-privacy';

for (const mode of ['process-start', 'after-listeners'] as const) {
  test(`the recorder witnesses worker and install-tab HTTP and WebSocket attempts, ${mode}`, async () => {
    const attempts = await qualifyStartupPrivacyRecorder(mode);
    for (const surface of ['worker', 'install']) {
      expect(attempts.some(row => row.transport === 'http' && row.origin === `http://${surface}.startup-canary.invalid`)).toBe(true);
      expect(attempts.some(row => (row.transport === 'websocket' && row.origin === `ws://${surface}.startup-canary.invalid`) || (row.transport === 'connect' && row.origin === `https://${surface}.startup-canary.invalid:80`))).toBe(true);
    }
  });
}

test('the actual privacy fixture refuses real worker and install-tab beacons', async () => {
  const canary = createStartupCanaryExtension();
  let browser: Awaited<ReturnType<typeof launchStartupPrivacyBrowser>> | undefined;
  try {
    browser = await launchStartupPrivacyBrowser(canary.path);
    const active = browser;
    await expect.poll(() => {
      const evidence = active.recording();
      const origins = [...evidence.appWindowProxy, ...evidence.contextRequests].map(row => row.origin);
      return ['http://worker.startup-canary.invalid', 'http://install.startup-canary.invalid'].every(origin => origins.includes(origin));
    }).toBe(true);
    for (const origin of ['https://accounts.google.com', 'https://www.google.com']) {
      await expect.poll(() => active.requests().some(row => row.origin === origin && !row.sensitive && !row.body)).toBe(true);
    }
    expect(() => active.assertNetwork()).toThrow();
  } finally {
    try { if (browser) await browser.close(); } finally { canary.close(); }
  }
});
