import { listThemes } from '../../ui/src/themes/registry';
import { expectNoHorizontalOverflow, expectControlReachable, expectReadable, captureLayoutSurface, bundledThemeFonts, expectBundledFontsReady } from './theme-layout-assertions';
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '../test-results/wallet-gate-harness');
const pageFile = join(out, 'index.html');
const desktopPage = join(out, 'desktop.html');
/** Registered by the onboarding suite already selected by CI. */
export function registerWalletGateCases(){
 test.describe('wallet gate layout',()=>{
  test.beforeAll(async () => {
    mkdirSync(out, { recursive: true });
    await build({ entryPoints: [join(here, 'wallet-gate-harness.tsx')], bundle: true,
      format: 'iife', platform: 'browser', jsx: 'automatic', jsxImportSource: 'preact',
      outfile: join(out, 'harness.js'), logLevel: 'silent', plugins:[bundledThemeFonts()] });
    writeFileSync(join(out, 'popup.css'), readFileSync(join(here, '../../extension/src/popup/styles.css')));
    writeFileSync(pageFile, '<!doctype html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="popup.css"></head><body><div id="root"></div><script src="harness.js"></script></body></html>');

    const desktopShell = readFileSync(join(here, '../../desktop/index.html'), 'utf8');
    writeFileSync(desktopPage, desktopShell.replace(
      '<script type="module" src="/src/main.ts"></script>', '<script src="harness.js"></script>',
    ));
  });

  test('macOS shell centers its own onboarding and keeps swap recovery off the import form', async ({ page }) => {
    await page.setViewportSize({ width: 1018, height: 723 });
    await page.goto(pathToFileURL(desktopPage).href);
    const gate = page.getByTestId('wallet-gate');
    const column = gate.locator('main > div');
    await expect(column).toBeVisible();
    const bounds = (await column.boundingBox())!;
    expect(Math.abs(bounds.x + bounds.width / 2 - 509)).toBeLessThan(2);
    expect(Math.abs(bounds.y + bounds.height / 2 - 361.5)).toBeLessThan(2);
    await page.getByTestId('onboarding-import-btn').click();
    await expect(page.getByRole('heading', { name: 'Before you import' })).toBeVisible();
    await expect(page.getByText('Swap recovery', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('onboarding-import-warning-continue')).toBeInViewport();
  });

  for (const theme of listThemes().map(theme => theme.id)) {
    for (const width of [380, 1018, 1600]) {
      for (const locked of [false, true]) test(`${theme}: ${locked ? 'unlock' : 'welcome'} centered at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 380 ? 600 : 800 });
        const requests: string[] = [];
        await page.route(/^https?:/, async route => { requests.push(route.request().url()); await route.abort(); });
        await page.goto(pathToFileURL(pageFile).href + `?theme=${theme}${locked ? '&locked' : ''}${width === 380 ? '&popup' : ''}`);
        await expectBundledFontsReady(page);
        const action = page.getByTestId(locked ? 'lockscreen-password-input' : 'onboarding-create-btn');
        await expect(action).toBeInViewport();
        const box = (await action.boundingBox())!;
        expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThan(2);
        if (locked) expect(box.width).toBeGreaterThan(250);
        expect(box.width).toBeLessThanOrEqual(560);
        const link = page.getByRole('link', { name: 'Open a swap recovery file' });
        await expect(link).toBeHidden();
        await page.getByText('Swap recovery', { exact: true }).click();
        await expect(link).toBeVisible();
        const footer = (await link.boundingBox())!;
        expect(footer.y).toBeGreaterThan(box.y + box.height);
        await expectNoHorizontalOverflow(page);
        await expectControlReachable(action);
        await expectReadable(action);
        await expectReadable(link);
        await captureLayoutSurface(page, `${theme}-${width}-${locked?'unlock':'welcome'}`);
        expect(requests).toEqual([]);
      });
    }
  }
 });
}
