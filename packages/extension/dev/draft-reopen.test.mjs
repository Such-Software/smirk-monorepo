// node --import tsx dev/draft-reopen.test.mjs : fills a form, closes the page (as a destroyed popup), reopens, checks state survived.
import { build } from 'esbuild';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url)), out = mkdtempSync(join(tmpdir(), 'draft-reopen-'));
await build({ entryPoints: [join(here, 'draft-harness.tsx')], bundle: true, outfile: join(out, 'h.js'), format: 'iife', jsx: 'automatic', jsxImportSource: 'preact', logLevel: 'error' });
writeFileSync(join(out, 'h.html'), '<!doctype html><div id=root></div><script src=h.js></script>');
const url = 'file://' + join(out, 'h.html');
const dir = mkdtempSync(join(tmpdir(), 'draft-profile-'));
const ctx = await chromium.launchPersistentContext(dir, { headless: true });
let page = await ctx.newPage(); await page.goto(url);
await page.fill('[data-testid=amount]', '1.25'); await page.fill('[data-testid=to]', 'ltc1qexampleaddress'); await page.fill('[data-testid=memo]', 'lunch');
await page.evaluate(() => window.dispatchEvent(new Event('blur'))); // focus loss flushes immediately
await page.close(); // the popup is destroyed
page = await ctx.newPage(); await page.goto(url);
await page.waitForSelector('[data-testid=restored]:has-text("restored")');
assert.equal(await page.inputValue('[data-testid=amount]'), '1.25');
assert.equal(await page.inputValue('[data-testid=to]'), 'ltc1qexampleaddress');
assert.equal(await page.inputValue('[data-testid=memo]'), 'lunch');
await page.evaluate(() => window.__lock()); await page.close(); // lock clears drafts
page = await ctx.newPage(); await page.goto(url);
await page.waitForTimeout(300);
assert.equal(await page.inputValue('[data-testid=amount]'), '');
await ctx.close(); console.log('draft reopen: ok');
