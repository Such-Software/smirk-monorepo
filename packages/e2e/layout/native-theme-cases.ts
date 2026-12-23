import { atViewport } from './at-viewport';
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import ts from 'typescript';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registry } from '../../assets/src/index';
import { ICON_BY_KEY } from '../../extension/src/popup/icons';
import { listThemes } from '../../ui/src/themes/registry';
import { closedPrivateNativeModule } from '../fixtures/closed-private-native-module';
import { expectControlReachable, expectNoHorizontalOverflow, expectReadable, captureLayoutSurface, bundledThemeFonts, expectBundledFontsReady, expectThemeRadius, expectThemeForeground } from './theme-layout-assertions';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
let out = '';
let pageFile = '';
const viewports = [{width:380,height:600}, {width:1018,height:723}, {width:1600,height:900}];

// Extract the real native consent function, retaining its actual JSX and local
// lifetime handling. The only owner is inert and cannot sign or reach services.
function consentFixture(): string {
  const path = join(root, 'packages/extension/src/popup/protocol-owner.tsx');
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const node = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === 'settlementConfirmation');
  if (!node) throw Error('Real settlement confirmation source is missing');
  return `import {render} from 'preact';
    import {Button} from ${JSON.stringify(join(root, 'packages/ui/src/components/Button'))};
    let promptOpen=false;const foreground=()=>{};
    const fail=(cause)=>{throw Error(cause)};class ProtocolOwnerRefusal extends Error{}
    ${node.getText(source)}
    export async function openLayoutConsent(){
      const controller=new AbortController();
      const session={foregroundEpoch:{capture:()=>({assertCurrent(){},signal:controller.signal})},checkOwner(){}};
      return settlementConfirmation(session,'Review synthetic swap details','Display fixture only. No financial action is available.',
        Array.from({length:12},(_,i)=>['Synthetic public detail '+i,'abcdef0123456789'.repeat(8)]));
    }`;
}

/** Registered exactly once by the existing CI-selected onboarding suite. */
export function registerNativeThemeCases() {
 test.describe('native registered theme layout', () => {
 test.beforeAll(async () => {
  out=mkdtempSync(join(tmpdir(),'smirk-native-theme-layout-'));
  pageFile=join(out,'index.html');
  await build({entryPoints:[join(here,'native-theme-harness.tsx')],bundle:true,format:'iife',platform:'browser',
    target:'es2020',jsx:'automatic',jsxImportSource:'preact',outfile:join(out,'harness.js'),logLevel:'silent',
    plugins:[bundledThemeFonts(),closedPrivateNativeModule(root),{name:'actual-native-consent-layout',setup(builder){
      builder.onResolve({filter:/^@smirk\/ui$/},()=>({path:join(root,'packages/ui/src/index.ts')}));
      builder.onResolve({filter:/^layout-local-coin-icons$/},()=>({path:'local-coins',namespace:'layout-icons'}));
      builder.onLoad({filter:/.*/,namespace:'layout-icons'},()=>({contents:'export const layoutCoinIcons='+JSON.stringify(Object.fromEntries(Object.entries(ICON_BY_KEY).map(([key,path])=>[key,'data:image/svg+xml;base64,'+readFileSync(join(root,'packages/extension',path)).toString('base64')]))),loader:'js'}));
      builder.onResolve({filter:/^native-settlement-confirmation-fixture$/},()=>({path:'actual-consent',namespace:'layout-consent'}));
      builder.onLoad({filter:/.*/,namespace:'layout-consent'},()=>({contents:consentFixture(),loader:'tsx',resolveDir:root}));
    }}]});
  writeFileSync(join(out,'popup.css'),readFileSync(join(root,'packages/extension/src/popup/styles.css')));
  writeFileSync(pageFile,'<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="popup.css"></head><body><div id="root"></div><script src="harness.js"></script></body></html>');
});

test.afterAll(() => {
  if(out) {
    rmSync(out,{recursive:true});
    expect(existsSync(out),'the exact owned layout harness directory is retired').toBe(false);
    out='';pageFile='';
  }
});

atViewport({width:380,height:600}, 'mounted theme switching updates the actual draft card without replacing it', async ({page}) => {
  const contacts:string[]=[];
  await page.route(/^https?:/,async route=>{contacts.push(route.request().method());await route.abort();});
  await page.goto(pathToFileURL(pageFile).href+'?theme=grin&view=draft&pair=btc-xmr&popup=1');
  await expectBundledFontsReady(page);
  const card=page.locator('.native-swap-card').first(),original=await card.elementHandle();
  expect(original).not.toBeNull();
  for(const theme of listThemes()) {
    await page.evaluate(id=>window.__layoutApplyTheme(id),theme.id);
    await expectBundledFontsReady(page);
    expect(await original!.evaluate(element=>element===document.querySelector('.native-swap-card')), 'theme changes preserve the mounted card').toBe(true);
    await expectThemeRadius(card,theme.tokens.radiusLg);
    await expectThemeForeground(card,theme.tokens.fg);
    await expectNoHorizontalOverflow(page);
  }
  expect(contacts).toEqual([]);
});

atViewport({width:380,height:600}, 'six assets fit the popup without scrolling', async ({page}) => {
  await page.goto(pathToFileURL(pageFile).href+'?view=six&popup=1');
  const rows = page.locator('.smirk-balance-card, .smirk-eth-row');
  await expect(rows).toHaveCount(6);
  for (const theme of listThemes()) {
    await page.evaluate(id => window.__layoutApplyTheme(id), theme.id);
    await expectBundledFontsReady(page);
    const overflow = await page.locator('main').evaluate(el => [
      el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth,
    ]);
    expect.soft(overflow, theme.id).toEqual([0, 0]);
  }
});

for (const viewport of viewports) {
  atViewport(viewport, `send progress remains visible at ${viewport.width}px`, async ({page}) => {
    await page.goto(pathToFileURL(pageFile).href + '?view=send-progress' + (viewport.width === 380 ? '&popup=1' : ''));
    const rings = page.locator('.smirk-send-ring');
    await expect(rings).toHaveCount(2);
    await expect(page.getByTestId('send-review-submit')).toBeDisabled();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const theme of listThemes()) {
      await page.evaluate(id => window.__layoutApplyTheme(id), theme.id);
      await expectBundledFontsReady(page);
      await expectNoHorizontalOverflow(page);
      const visible = await rings.evaluateAll(nodes => nodes.every(node => {
        const box = node.getBoundingClientRect();
        const status = node.closest('.smirk-send-status')!;
        const label = node.nextElementSibling!;
        const motion = matchMedia('(prefers-reduced-motion: no-preference)').matches;
        return box.width >= 18 && box.height >= 18 && box.bottom <= innerHeight
          && label.scrollWidth <= label.clientWidth + 1 && status.scrollHeight <= status.clientHeight + 1
          && (!motion || getComputedStyle(node).animationName === 'smirk-spin');
      }));
      expect.soft(visible, theme.id).toBe(true);
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // Firefox RFP can mask the OS preference. Test what the page actually sees.
    const reduced = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (test.info().project.name !== 'firefox-rfp') expect(reduced).toBe(true);
    await expect(rings.first()).toHaveCSS('animation-name', reduced ? 'none' : 'smirk-spin');
    await expect(page.getByText('Preparing 0.4 XMR…')).toBeVisible();
  });
}

for (const theme of listThemes()) for (const viewport of viewports) {
  atViewport(viewport, `registered theme ${theme.id}: native forms, consent and saved recovery at ${viewport.width}px`, async ({page}) => {
    const contacts: string[] = [];
    await page.route(/^https?:/, async route => { contacts.push(route.request().method()); await route.abort(); });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    for (const view of ['home','draft','settlement','saved','receipt','maker','consent']) {
      const url = new URL(pathToFileURL(pageFile).href);
      url.searchParams.set('theme',theme.id);url.searchParams.set('view',view);
      url.searchParams.set('pair','btc-xmr');
      if(viewport.width===380)url.searchParams.set('popup','1');
      await page.goto(url.href);
      await expectBundledFontsReady(page);
      await expect(page.getByTestId('app-shell-root')).toHaveAttribute('data-layout',viewport.width===380?'popup':'wide');
      await expect(page.locator('html')).toHaveClass(new RegExp(`smirk-theme-${theme.id}(?:\\s|$)`));
      await expect(page.locator('html')).toHaveCSS('--smirk-radius-lg',theme.tokens.radiusLg);
      if (view === 'home') {
        await expect(page.getByText('Sample balances',{exact:true})).toBeVisible();
        for (const action of ['tip','send','receive','swap']) {
          const button=page.getByTestId(`home-action-${action}`);
          await expectControlReachable(button);
          await expectReadable(button.locator('span').last());
        }
        for (const asset of registry.list()) {
          const row=page.getByTestId(`asset-row-${asset.id}`);
          await expectControlReachable(row);
          await expect(row.locator('img')).toBeVisible();
        }
      }
      if (view === 'draft') {
        for (const choice of await page.getByRole('navigation',{name:'Peer-to-peer views'}).getByRole('button').all()) {
          await expectControlReachable(choice);
          await expectThemeRadius(choice,theme.tokens.radius);
          await expectReadable(choice);
        }
        for (const id of ['native-pair-utxo','native-pair-privacy']) {
          await expectControlReachable(page.getByTestId(id));
          // Native selects retain browser/OS appearance; require legibility and geometry.
          await expectReadable(page.getByTestId(id));
        }
        const give = page.getByTestId('native-draft-sendLtc');
        await expect(give).toBeVisible();
        await expectControlReachable(give);
        await give.fill('0.001');
        const advanced = page.getByText('Fees, relays and offer duration',{exact:true});
        await advanced.click();
        await expectControlReachable(page.getByTestId('native-draft-relays'));
        await expectThemeRadius(page.locator('.native-swap-card').first(),theme.tokens.radiusLg);
      }
      if (view === 'settlement') {
        await page.locator('summary').filter({ hasText: /^Recovery$/ }).click();
        const candidate = page.getByTestId('native-settlement-wow-transaction');
        await expectControlReachable(candidate);
        await candidate.fill('a'.repeat(64));
        await expect(candidate).toHaveValue('a'.repeat(64));
        await expectReadable(candidate);
        await expect(page.getByTestId('native-settlement-fund')).toBeDisabled();
        await expectThemeRadius(page.getByTestId('native-settlement-refresh'),theme.tokens.radius);
        await expectControlReachable(page.getByTestId('native-settlement-backup-reopen'));
      }
      if (view === 'saved') {
        await page.getByText('Record details',{exact:true}).click();
        await expectControlReachable(page.getByTestId('native-recovery-refresh'));
        await expectReadable(page.getByRole('heading',{name:'Saved swaps on this device'}));
      }
      if (view === 'receipt') {
        await page.getByText('Verified public payment receipt',{exact:true}).click();
        const receipt = page.getByTestId('native-received-wow-public-json');
        await expect(receipt).toHaveAttribute('readonly','');
        await expectControlReachable(receipt);
        await expectControlReachable(page.getByTestId('native-received-wow-check'));
        await expectReadable(page.getByTestId('native-received-wow-check'));
      }
      if (view === 'maker') {
        await expect(page.getByText('Choose a bid',{exact:true})).toBeVisible();
        await expectReadable(page.getByRole('heading',{name:'Choose a bid'}));
      }
      if (view === 'consent') {
        await expect(page.getByRole('dialog')).toBeVisible();
        const details = page.getByTestId('settlement-details');
        expect(await details.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
        for (const id of ['settlement-cancel','settlement-approve']) {
          await expectControlReachable(page.getByTestId(id));
          await expectReadable(page.getByTestId(id));
        }
      }
      if (view !== 'consent') {
        const panel=page.locator('main > .native-swap-page, main > .native-swap-card');
        if (await panel.count()) {
          const box=(await panel.first().boundingBox())!, main=(await page.locator('main').boundingBox())!;
          expect(box.width, 'swap presentation is bounded on desktop').toBeLessThanOrEqual(960);
          expect(box.x, 'panel stays inside shell content').toBeGreaterThanOrEqual(main.x);
          expect(box.x+box.width, 'panel ends inside shell content').toBeLessThanOrEqual(main.x+main.width);
          if(viewport.width>380)expect(Math.abs(box.x+box.width/2-main.x-main.width/2), 'desktop panel is centered').toBeLessThanOrEqual(1);
        }
      }
      await expectNoHorizontalOverflow(page);
      expect(await page.locator('main').evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${view} fits the shell content width`).toBe(true);
      await captureLayoutSurface(page, `${theme.id}-${viewport.width}-${view}`);
      if (view === 'consent') {
        await page.getByTestId('settlement-cancel').click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
    }
    expect(errors,'real rendered components did not crash').toEqual([]);
    expect(contacts,'display-only native surfaces made no HTTP requests').toEqual([]);
  });
}

 });
}
