import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import { PAYMENT_STATUS_UNKNOWN } from '@such-software/smirk-dapp-api';

const bundle = buildSync({
  entryPoints: [fileURLToPath(new URL('../index.ts', import.meta.url))],
  write: false, bundle: true, format: 'iife', platform: 'browser', target: 'chrome100',
}).outputFiles[0]!.text;

async function fixture(options: { chrome?: boolean; disabled?: boolean; missing?: boolean; existing?: boolean } = {}) {
  const urls: string[] = [], events: string[] = [], requests: string[] = [], listeners: string[] = [];
  const page: Record<string, any> = options.existing ? { nostr: { existing: true } } : {};
  class PagePromise<T> extends Promise<T> {}
  const window = {
    wrappedJSObject: page, Promise: PagePromise,
    dispatchEvent: (event: Event) => events.push(event.type),
    addEventListener: (type: string) => listeners.push(type),
  };
  const context = {
    window, setTimeout, clearTimeout, CustomEvent, structuredClone, btoa, atob,
    console: { warn() {} },
    document: { createElement: () => ({}), head: { appendChild: (script: HTMLScriptElement) => urls.push(script.src) } },
    chrome: {
      storage: { local: { get: async (key: string) => ({ [key]: !!options.disabled }) } },
      runtime: {
        getURL: (path: string) => (options.chrome ? 'chrome-extension://public/' : 'moz-extension://private/') + path,
        sendMessage(request: any, callback: (value: unknown) => void) {
          requests.push(request.method);
          if (request.method === 'requestPayment') throw new Error('moz-extension://private/');
          const { v, id, params } = request;
          if (request.method === 'signMessage') {
            callback({ type: 'SMIRK_RESPONSE', v, id, error: { code: 'INTERNAL', message: 'moz-extension://private/' } });
            return;
          }
          const result = request.method === 'appSealOpen' ? { plaintext: params.sealed } : params;
          callback({ type: 'SMIRK_RESPONSE', v, id, result });
        },
      },
    },
    cloneInto: options.missing ? undefined : (value: unknown, target: unknown, opts?: object) => {
      assert.equal(target, window);
      if (!opts) return structuredClone(value);
      assert.deepEqual(Object.keys(opts), ['cloneFunctions']);
      assert.equal(Reflect.get(opts, 'cloneFunctions'), true);
      // Simulate the Firefox Xray wrapper around the newly cloned provider.
      return new Proxy(value as object, { get: (obj, name) => name === 'wrappedJSObject' ? obj : Reflect.get(obj, name) });
    },
  };
  runInNewContext(bundle, context);
  await new Promise(resolve => setImmediate(resolve));
  return { page, requests, events, listeners, urls, PagePromise };
}

test('Firefox keeps the install URL private and retains the two page APIs', async () => {
  const { page, events, requests, urls, PagePromise } = await fixture();
  assert.deepEqual(urls, []);
  assert.deepEqual(events, ['smirk-ready']);
  assert.equal(page.smirk.isSmirk, true);
  assert(Object.isFrozen(page.smirk) && Object.isFrozen(page.nostr.nip44));
  const assets = ['ltc'];
  const connected = page.smirk.connect(assets);
  assert(connected instanceof PagePromise);
  assets.push('btc');
  assert.deepEqual(await connected, { assets: ['ltc'] });
  assert.equal((await page.nostr.nip44.encrypt('peer', 'demo')).scheme, 'nip44');
  assert.deepEqual(await page.smirk.appSealOpen(new Uint8Array([1, 7])), new Uint8Array([1, 7]));
  await assert.rejects(page.smirk.requestPayment({}), (error: any) =>
    error.message === PAYMENT_STATUS_UNKNOWN && error.stack === undefined && error.code === 'INTERNAL');
  await assert.rejects(page.smirk.signMessage('demo'), (error: any) =>
    error.message === 'Wallet request failed' && error.code === 'INTERNAL');
  assert.deepEqual(requests, ['connect', 'nostrEncrypt', 'appSealOpen', 'requestPayment', 'signMessage']);
  const existing = await fixture({ existing: true });
  assert.equal(existing.page.nostr.existing, true);
  assert.equal(existing.page.smirk.isSmirk, true);
});

test('Firefox never falls back to a script URL when the API is unavailable or disabled', async () => {
  for (const options of [{ disabled: true }, { missing: true }]) {
    const { page, events, listeners, urls } = await fixture(options);
    assert.deepEqual(page, {});
    assert.deepEqual(events, []);
    assert.deepEqual(urls, []);
    if (options.disabled) assert.deepEqual(listeners, []);
  }
  const manifest = JSON.parse(readFileSync(new URL('../../../manifest.firefox.json', import.meta.url), 'utf8'));
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, '115.0');
  assert.equal(manifest.web_accessible_resources, undefined);
  assert(!manifest.permissions.includes('scripting'));
});

test('Chromium keeps its packaged script and honors the same opt-out', async () => {
  assert.deepEqual((await fixture({ chrome: true })).urls, ['chrome-extension://public/inject.js']);
  assert.deepEqual((await fixture({ chrome: true, disabled: true })).urls, []);
});
