import { atViewport } from './at-viewport';
import { listThemes } from '../../ui/src/themes/registry';
import { expectNoHorizontalOverflow, expectControlReachable, expectReadable, captureLayoutSurface, bundledThemeFonts, expectBundledFontsReady } from './theme-layout-assertions';
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'test-results', 'import-restore-harness');
const pageFile = join(outDir, 'index.html');

test.beforeAll(async () => {
  mkdirSync(outDir, { recursive: true });
  await build({ entryPoints: [join(here, 'import-restore-harness.tsx')], bundle: true,
    format: 'iife', platform: 'browser', target: 'es2020', jsx: 'automatic', jsxImportSource: 'preact',
    outfile: join(outDir, 'harness.js'), logLevel: 'silent', plugins:[bundledThemeFonts()] });
  writeFileSync(join(outDir, 'popup.css'), readFileSync(join(here, '../../extension/src/popup/styles.css')));
  writeFileSync(pageFile, '<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="popup.css"></head><body><div id="root" style="height:100%;overflow:auto"></div><script src="harness.js"></script></body></html>');
});

test.beforeEach(async ({ page }) => {
  await page.route(/^https?:/, route => { throw new Error(`Restore UI attempted unsolicited ${route.request().method()} contact`); });
});

for (const width of [380, 1018]) atViewport({ width, height: width === 380 ? 600 : 723 }, `per-asset policy controls stay local at ${width}px`, async ({ page }) => {
  await page.goto(pathToFileURL(pageFile).href + (width === 380 ? '?popup' : ''));
  await expect(page.getByTestId('restore-mode-xmr')).toHaveValue('resume');
  await expect(page.getByTestId('restore-mode-xmr').locator('option[value="height"]')).toBeDisabled();
  await page.getByText('About scan history', { exact: true }).click();
  await expect(page.getByTestId('import-policy-wow')).toContainText('365');
  await page.getByTestId('restore-mode-wow').selectOption('height');
  await page.getByTestId('restore-height-wow').fill('800000');
  await page.getByTestId('restore-mode-grin').selectOption('height');
  await page.getByTestId('restore-genesis-grin').click();
  await expect(page.getByTestId('restore-height-grin')).toHaveValue('0');
  await page.getByTestId('import-restore-continue').click();
  expect(await page.evaluate(() => window.__restoreIntents)).toEqual([
    { kind: 'import', assets: { xmr: { kind: 'resume' }, wow: { kind: 'height', startHeight: 800000 }, grin: { kind: 'height', startHeight: 0 } } },
  ]);
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
});

test('unresolved policy blocks continuation without selecting an origin', async ({ page }) => {
  await page.goto(pathToFileURL(pageFile).href + '?unresolved');
  await expect(page.getByTestId('import-restore-continue')).toBeDisabled();
  expect(await page.evaluate(() => window.__restoreIntents)).toEqual([]);
});

test('legacy server offers retained history only, with an explicit custom-height warning', async ({ page }) => {
  await page.goto(pathToFileURL(pageFile).href + '?legacy');
  await expect(page.getByTestId('import-restore-legacy-warning')).toBeVisible();
  await page.getByText('About scan history', { exact: true }).click();
  await expect(page.getByTestId('import-restore-policy-summary')).toBeVisible();
  await expect(page.getByTestId('import-restore-policy-summary')).not.toContainText('365');
  await expect(page.getByTestId('restore-date-unavailable')).toHaveCount(0);
  await page.getByText('About scan history', { exact: true }).click();
  for (const asset of ['xmr', 'wow', 'grin']) {
    await expect(page.getByTestId(`restore-mode-${asset}`).locator('option[value="height"]')).toBeDisabled();
  }
  await expect(page.getByTestId('restore-mode-grin').locator('option[value="resume"]')).toBeDisabled();
  const warning = page.getByTestId('restore-resume-unavailable-grin');
  await expect(warning).toBeVisible();
  await expect(warning).toHaveAttribute('role', 'alert');
  await expect(warning.locator('strong')).toContainText('Grin');
  expect(await warning.evaluate(el => getComputedStyle(el).borderTopStyle)).toBe('solid');
  await page.getByTestId('import-restore-continue').click();
  await expect(page.getByTestId('import-restore-error')).toBeVisible();
  expect(await page.evaluate(() => window.__restoreIntents)).toEqual([]);
  await page.getByTestId('restore-mode-grin').selectOption('skip');
  await expect(page.getByTestId('restore-resume-unavailable-grin')).toHaveCount(0);
  await page.getByTestId('import-restore-continue').click();
  expect(await page.evaluate(() => window.__restoreIntents)).toEqual([
    { kind: 'import', assets: { xmr: { kind: 'resume' }, wow: { kind: 'resume' }, grin: { kind: 'skip' } } },
  ]);
});

test('invalid heights cannot produce an import intent', async ({ page }) => {
  await page.goto(pathToFileURL(pageFile).href);
  await page.getByTestId('restore-mode-wow').selectOption('height');
  for (const invalid of ['', '-1', '1.5', '1e5', '9007199254740992']) {
    await page.getByTestId('restore-height-wow').fill(invalid);
    await page.getByTestId('import-restore-continue').click();
    await expect(page.getByTestId('import-restore-error')).toBeVisible();
    expect(await page.evaluate(() => window.__restoreIntents)).toEqual([]);
  }
});

test('saved histories remain the default and no date estimate is substituted', async ({ page }) => {
  await page.goto(pathToFileURL(pageFile).href);
  for (const asset of ['xmr', 'wow', 'grin']) await expect(page.getByTestId(`restore-mode-${asset}`)).toHaveValue('resume');
  await page.getByText('About scan history', { exact: true }).click();
  await expect(page.getByTestId('restore-date-unavailable')).toBeVisible();
  await page.getByTestId('import-restore-continue').click();
  expect((await page.evaluate(() => window.__restoreIntents))[0]).toEqual({ kind: 'import', assets: { xmr: { kind: 'resume' }, wow: { kind: 'resume' }, grin: { kind: 'resume' } } });
});


test('skipping assets is explicit and retained without substituting a height', async ({ page }) => {
  await page.goto(pathToFileURL(pageFile).href);
  for (const asset of ['xmr', 'wow', 'grin']) await page.getByTestId(`restore-mode-${asset}`).selectOption('skip');
  await page.getByTestId('import-restore-continue').click();
  expect((await page.evaluate(() => window.__restoreIntents))[0]).toEqual({ kind: 'import', assets: { xmr: { kind: 'skip' }, wow: { kind: 'skip' }, grin: { kind: 'skip' } } });
});

test('pending wallet setup keeps choices locked for retry', async ({ page }) => {
  await page.goto(pathToFileURL(pageFile).href + '?locked');
  await expect(page.getByTestId('import-restore-locked')).toBeVisible();
  for (const asset of ['xmr', 'wow', 'grin']) await expect(page.getByTestId(`restore-mode-${asset}`)).toBeDisabled();
  await page.getByTestId('import-restore-continue').click();
  expect((await page.evaluate(() => window.__restoreIntents))[0]).toEqual({ kind: 'import', assets: { xmr: { kind: 'resume' }, wow: { kind: 'resume' }, grin: { kind: 'resume' } } });
});

// Theme coverage uses the shipped registry, so adding a theme cannot silently
// omit the restore warnings or the locked pending form from the matrix.
for (const theme of listThemes()) for (const width of [380, 1018, 1600]) {
  atViewport({width,height:width===380?600:800}, `registered theme ${theme.id}: restore warnings and pending form at ${width}px`, async ({page}) => {
    for (const state of ['legacy','locked']) {
      await page.goto(pathToFileURL(pageFile).href+`?theme=${theme.id}&${state}${width === 380 ? '&popup' : ''}`);
      await expectBundledFontsReady(page);
      // Native select corners belong to browser/OS appearance. Check the usable control.
      for (const asset of ['xmr','wow','grin']) await expectControlReachable(page.getByTestId(`restore-mode-${asset}`));
      await expect(page.locator('html')).toHaveClass(new RegExp(`smirk-theme-${theme.id}(?:\\s|$)`));
      if(state==='legacy') {
        const warning=page.getByTestId('restore-resume-unavailable-grin');
        await expect(warning).toBeVisible();
        await expectReadable(warning);
        await page.getByTestId('import-restore-continue').click();
        await expectReadable(page.getByTestId('import-restore-error'));
        expect(await page.evaluate(()=>window.__restoreIntents)).toEqual([]);
      } else {
        await expectReadable(page.getByTestId('import-restore-locked'));
        for (const asset of ['xmr','wow','grin']) await expect(page.getByTestId(`restore-mode-${asset}`)).toBeDisabled();
      }
      await expectControlReachable(page.getByTestId('import-restore-continue'));
      await expectNoHorizontalOverflow(page);
      await captureLayoutSurface(page, `${theme.id}-${width}-restore-${state}`);
    }
  });
}
