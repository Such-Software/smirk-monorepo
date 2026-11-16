import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

test('actual opaque frame isolates a same-origin page and has no wallet transport', async () => {
  const root = fileURLToPath(new URL('../../../../../..', import.meta.url));
  const bundle = await build({
    stdin: { contents: `
      import { h, render } from 'preact';
      import { IframeBrowserController } from './packages/dapp-browser/src/iframe-controller';
      import { IframeBrowserContent } from './packages/ui/src/components/browser/IframeBrowserContent';
      const controller = new IframeBrowserController({ browsingOnly:true, homeUrl:'https://wallet-fixture.invalid/page' });
      window.syntheticCalls = 0;
      controller.setPageRequestHandler(async () => { window.syntheticCalls++; return 'not released'; });
      controller.open().then(() => render(h(IframeBrowserContent, {controller}), document.body));
    `, resolveDir: root, loader: 'tsx' },
    bundle:true, write:false, format:'iife', platform:'browser', jsx:'automatic', jsxImportSource:'preact', logLevel:'silent',
  });
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({contentType:'text/html', body:'<!doctype html><html><body>Public synthetic page</body></html>'}));
    await page.goto('https://wallet-fixture.invalid/');
    await page.addScriptTag({content:bundle.outputFiles[0]!.text});
    const element = page.locator('iframe');
    await element.waitFor();
    assert.equal(await element.getAttribute('sandbox'), 'allow-scripts allow-forms');
    assert.equal(await element.getAttribute('allow'), '');
    assert.equal(await element.getAttribute('referrerpolicy'), 'no-referrer');
    assert.match(await page.getByRole('status').innerText(), /Wallet connections and signing are unavailable/);
    const frame = await (await element.elementHandle())!.contentFrame();
    assert(frame);
    const isolation = await frame.evaluate(() => {
      let parentReadable = false, storageReadable = false;
      try { void parent.document.body; parentReadable = true; } catch {}
      try { void localStorage.length; storageReadable = true; } catch {}
      parent.postMessage({channel:'smirk:dapp', payload:{method:'getPublicKey'}}, '*');
      const popup = window.open('https://wallet-fixture.invalid/popup');
      return {parentReadable, storageReadable, popupOpened:popup !== null};
    });
    assert.deepEqual(isolation, {parentReadable:false, storageReadable:false, popupOpened:false});
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 20)));
    assert.equal(await page.evaluate(() => (window as any).syntheticCalls), 0);
    assert.equal(page.url(), 'https://wallet-fixture.invalid/');
    const clipboard = await frame.evaluate(() => {
      const policy = (document as any).featurePolicy;
      return {read:policy.allowsFeature('clipboard-read'), write:policy.allowsFeature('clipboard-write')};
    });
    assert.deepEqual(clipboard, {read:false, write:false});
    let downloads = 0;
    page.on('download', () => { downloads++; });
    await frame.evaluate(() => {
      document.body.innerHTML = '<a id="escape" target="_top" href="https://wallet-fixture.invalid/escape">Escape</a>'
        + '<a id="download" href="data:text/plain,synthetic" download="synthetic.txt">Download</a>'
        + '<form action="https://wallet-fixture.invalid/form"><input name="public" value="synthetic"><button>Submit</button></form>';
    });
    await frame.locator('#escape').click();
    await frame.locator('#download').click();
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 20)));
    assert.equal(page.url(), 'https://wallet-fixture.invalid/');
    assert.equal(downloads,0);
    await frame.getByRole('button', {name:'Submit'}).click();
    await frame.waitForURL('https://wallet-fixture.invalid/form?public=synthetic');
    assert.equal(await frame.evaluate(() => { try { void parent.document; return true; } catch { return false; } }),false);
    assert.equal(await page.evaluate(() => (window as any).syntheticCalls),0);
  } finally { await browser.close(); }
});
