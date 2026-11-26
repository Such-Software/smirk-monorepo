// Usage: node shoot.mjs <outDir>. Bundles the gallery and screenshots each stage at popup and desktop size, light and dark.
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeSwapLayoutCss } from '../src/popup/native-swap-layout.ts';
const out = process.argv[2]; mkdirSync(out, { recursive: true });
const here = dirname(fileURLToPath(import.meta.url));
await build({ entryPoints: [join(here, 'swap-gallery.tsx')], bundle: true, outfile: join(out, 'gallery.js'), format: 'iife', jsx: 'automatic', jsxImportSource: 'preact', logLevel: 'error', loader: { '.wasm': 'empty' }, plugins: [{ name: 'stub-internal', setup(b) { b.onResolve({ filter: /^@smirk\/internal\// }, a => ({ path: a.path, namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default {}; export const __stub = true;', loader: 'js' })); } }] });
writeFileSync(join(out, 'gallery.html'), `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><style>${nativeSwapLayoutCss}</style><div id=root></div><script src=gallery.js></script>`);
const frames = ['01-browse-offers','02-quote','03-ready-to-start','04-waiting-for-peer','05-waiting-for-their-lock','06-fund-confirm','07-locked-recovery-armed','08-claim-confirmations','09-done','10-error-before-funding','11-error-after-funding'];
const browser = await chromium.launch();
for (const [label, size] of [['popup', { width: 360, height: 600 }], ['desktop', { width: 900, height: 700 }]]) for (const theme of ['light', 'dark']) {
  const page = await browser.newPage({ viewport: size });
  for (const f of frames) {
    await page.goto(`file://${join(out, 'gallery.html')}?frame=${f}&theme=${theme}`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    await page.screenshot({ path: join(out, `${f}-${label}-${theme}.png`), fullPage: true });
    if (overflow) console.log('HORIZONTAL OVERFLOW', f, label, theme);
  }
  await page.close();
}
await browser.close();
