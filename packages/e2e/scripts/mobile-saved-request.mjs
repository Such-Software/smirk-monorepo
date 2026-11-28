// Exercise two independent views of the local mobile inbox using its bundled assets.
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../mobile/', import.meta.url));
const server = await preview({ root, configFile: false, preview: { host: '127.0.0.1', port: 0 } });
let browser;
try {
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: {width:390, height:844} });
  await context.route('**/*', route => new URL(route.request().url()).origin === new URL(origin).origin
    ? route.continue() : route.abort());
  const first = await context.newPage();
  await first.goto(origin);
  await first.getByTestId('review-request').click();
  await expect(first).toHaveURL(/#request=basicswap-sample-1$/);
  const original = first.url();
  const second = await context.newPage();
  await second.goto(original);
  await second.getByTestId('decline-request').click();
  await expect(first.getByTestId('request-status')).toHaveText('Sample request declined');
  await second.getByTestId('new-sample').click();
  await expect(second.getByTestId('review-request')).toBeVisible();
  await first.reload();
  await expect(first.getByTestId('request-status')).toHaveText('Sample request declined');
  await expect(first.getByTestId('accept-request')).toHaveCount(0);
  await expect(first.getByTestId('new-sample')).toHaveCount(0);
  await first.goto(origin+'#request=sample-11111111-1111-4111-8111-111111111111');
  await expect(first.getByRole('alert')).toContainText('unavailable');
  await expect(first.getByTestId('request-status')).toHaveCount(0);
  await first.getByRole('link', {name:'Return to current sample'}).click();
  await expect(first.getByTestId('review-request')).toBeVisible();
  console.log('Standalone mobile retained the original decision across two views, replacement and reload.');
} finally {
  await browser?.close();
  server.httpServer.closeAllConnections();
  await new Promise(resolve => server.httpServer.close(resolve));
}
