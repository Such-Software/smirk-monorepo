import { atViewport } from './at-viewport';
import { test, expect, type Page, type Frame } from '@playwright/test';
import { build } from 'esbuild';
import type { ApprovalApproval } from '../../ui/src/components/ApprovalScreen';
import { createServer, type Server } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '../test-results/approval-layout-harness');
let server: Server;
let origin: string;

test.beforeAll(async () => {
  mkdirSync(out, { recursive: true });
  await build({ entryPoints: [join(here, 'approval-harness.tsx')], bundle: true, format: 'iife',
    platform: 'browser', target: 'es2020', jsx: 'automatic', jsxImportSource: 'preact',
    outfile: join(out, 'harness.js'), logLevel: 'silent' });
  writeFileSync(join(out, 'popup.css'), readFileSync(join(here, '../../extension/src/popup/styles.css')));
  const html = '<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/popup.css"></head><body><div id="root"></div><script src="/harness.js"></script></body></html>';
  server = createServer((request, response) => {
    const path = new URL(request.url!, 'http://localhost').pathname;
    const assets: Record<string, [string, () => string | Buffer]> = {
      '/viewport': ['text/html', () => '<!doctype html><body style="margin:0">'],
      '/': ['text/html', () => html],
      '/harness.js': ['text/javascript', () => readFileSync(join(out, 'harness.js'))],
      '/popup.css': ['text/css', () => readFileSync(join(out, 'popup.css'))],
      '/fonts/press-start-2p.woff2': ['font/woff2', () => readFileSync(join(here, '../../extension/assets/fonts/press-start-2p.woff2'))],
    };
    const asset = assets[path];
    if (!asset) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'Content-Type': asset[0] }); response.end(asset[1]());
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Approval harness has no local port');
  origin = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => { if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });

async function open(page: Page, font: 'bundled' | 'fallback', options = '') {
  const external: string[] = [];
  await page.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== origin) { external.push(route.request().method()); await route.abort(); }
    else await route.continue();
  });
  const broken: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname === '/broken-favicon.svg') broken.push('requested'); });
  const url = `${origin}/?font=${font}${options}`;
  const {width, height} = page.viewportSize()!;
  let surface = page.mainFrame();
  // Letterboxed Firefox imposes a 500 CSS px minimum on top-level pages.
  // Constrain the real approval document to the requested window dimensions.
  if (test.info().project.name === 'firefox-rfp') {
    await page.goto(origin + '/viewport');
    await page.evaluate(({width, height, url}) => {
      const frame = document.createElement('iframe');
      frame.width = String(width);
      frame.height = String(height);
      frame.style.cssText = 'position:fixed;inset:0;border:none';
      frame.src = url;
      document.body.replaceChildren(frame);
    }, {width, height, url});
    const child = await page.locator('iframe').elementHandle();
    surface = (await child!.contentFrame())!;
    await surface.waitForURL(url);
  } else {
    await page.goto(url);
  }
  expect(await surface.evaluate(() => innerWidth)).toBe(width);
  await expect(surface.locator('.smirk-approval-screen')).toBeVisible();
  if (font === 'bundled') {
    expect(await surface.evaluate(async () => {
      await document.fonts.load('14px "Press Start 2P"');
      await document.fonts.ready;
      return Array.from(document.fonts).some(face => face.family.replace(/['"]/g, '') === 'Press Start 2P' && face.status === 'loaded');
    }), 'the bundled pixel font actually loaded').toBe(true);
  } else {
    await surface.evaluate(() => document.fonts.ready);
    expect(await surface.locator('.smirk-approval-screen').evaluate(element => getComputedStyle(element).fontFamily)).toBe('monospace');
  }
  await expect(surface.locator('.smirk-approval-origin-placeholder svg')).toBeVisible();
  await expect(surface.locator('.smirk-approval-origin img')).toHaveCount(0);
  expect(broken, 'the real local image error triggered the fallback').toEqual(['requested']);
  expect(external, 'no site, icon or font uses an external service').toEqual([]);
  return surface;
}

async function buttonsAreReachable(surface: Frame, decision: ApprovalApproval) {
  for (const name of ['Deny', 'Approve']) {
    const button = surface.getByRole('button', { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    const viewport = surface.page().viewportSize()!;
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 0.5);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 0.5);
    const hit = await button.evaluate(element => {
      const box = element.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('button') === element;
    });
    expect(hit, `${name} is unobstructed`).toBe(true);
    await button.click();
  }
  expect(await surface.evaluate(() => window.__approvalClicks)).toEqual(['deny', 'approve']);
  expect(await surface.evaluate(() => window.__approvalDecisions)).toEqual([decision]);
}

for (const font of ['bundled', 'fallback'] as const) {
  for (const width of [380, 420]) atViewport({ width, height: 640 }, `GameBoy approval fits ${width}px with ${font} font`, async ({ page }) => {
    const surface = await open(page, font, width === 380 ? '&long' : '');
    expect(await surface.evaluate(() => document.body.getBoundingClientRect().width)).toBe(width);
    expect(await surface.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth)).toBe(true);
    if (width === 380) {
      // Only the browser-supplied origin identifies the requester.
      await expect(surface.locator('.smirk-approval-origin')).toHaveText(`https://${'untrusted-origin-'.repeat(30)}.example`);
      await expect(surface.locator('.smirk-approval-origin')).not.toContainText('SiteName');
      await expect(surface.locator('.smirk-approval-origin b')).toHaveCount(0);
    }
    await buttonsAreReachable(surface, { kind: 'connect', approvedAssets: ['wow'] });
  });
  atViewport({ width: 280, height: 427 }, `GameBoy approval modal scrolls at 150% zoom-equivalent size with ${font} font`, async ({ page }) => {
    // Browser zoom reduces CSS viewport space; use that bounded space directly.
    const surface = await open(page, font, '&modal&long&longMessage');
    expect(await surface.locator('.approval-modal-body').evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    await buttonsAreReachable(surface, { kind: 'signIn' });
  });
}
