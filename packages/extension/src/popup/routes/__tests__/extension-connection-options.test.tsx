import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { render as html } from 'preact-render-to-string';
import { installMiniDom, miniDocument, click, buttonsByText } from '../../../../../ui/src/components/__tests__/mini-dom';
import { OnboardingWizard } from '@smirk/ui';
import { ExtensionConnectionOptions } from '../desktop-status-settings';

const storeId = 'mbohhckapcchfmanheggbkekofhajnci';
const chromium = 'Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36';

function setup(t: TestContext, id = storeId, userAgent = chromium) {
  const chromePrev = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  const navigatorPrev = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const calls: unknown[] = [];
  let reply: ((value: unknown) => void) | undefined;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'Linux x86_64', userAgent } });
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    permissions: { async request(value: unknown) { calls.push(value); return true; } },
    runtime: { id, connectNative(host: string) {
      calls.push(host);
      return {
        onMessage: { addListener: (fn: typeof reply) => { reply = fn; }, removeListener: () => { reply = undefined; } },
        onDisconnect: { addListener() {}, removeListener() {} },
        postMessage: (message: unknown) => calls.push(message),
        disconnect: () => calls.push('closed'),
      };
    } },
  } });
  t.after(() => {
    if (chromePrev) Object.defineProperty(globalThis, 'chrome', chromePrev);
    else Reflect.deleteProperty(globalThis, 'chrome');
    if (navigatorPrev) Object.defineProperty(globalThis, 'navigator', navigatorPrev);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });
  return { calls, receive: (value: unknown) => reply?.(value) };
}

test('extension connection options are collapsed and each probe needs its own click', async t => {
  const restore = installMiniDom();
  t.after(restore);
  const { calls, receive } = setup(t);
  const disclosure = html(h(ExtensionConnectionOptions, {}));
  assert.match(disclosure, /<details data-testid="extension-connection-options"><summary/);
  assert.match(disclosure, /connects directly/);
  assert.match(disclosure, /wallet connections over Tor, use Smirk Desktop/);
  const host = miniDocument.createElement('div');
  const root = host as unknown as Element;
  await act(async () => render(h(ExtensionConnectionOptions, {}), root));
  assert.deepEqual(calls, []);

  await act(async () => click(buttonsByText(host, /^Check Smirk Desktop$/)[0]));
  assert.deepEqual(calls, [
    { permissions: ['nativeMessaging'] }, 'cash.smirk.wallet_status', { version: 1, action: 'status' },
  ]);
  await act(async () => receive({ version: 1, desktop: 'available' }));
  await act(async () => {});

  assert.match(host.textContent, /Smirk Desktop is running/);
  assert.equal(calls.at(-1), 'closed');

  await act(async () => click(buttonsByText(host, /^Check chains via Desktop Tor$/)[0]));
  assert.deepEqual(calls.slice(4), [
    { permissions: ['nativeMessaging'] }, 'cash.smirk.wallet_status', { version: 1, action: 'readBackendChainsTor' },
  ]);
  await act(async () => receive({ version: 1, enabledChains: 10 }));
  await act(async () => {});

  assert.match(host.textContent, /Enabled chains: LTC, WOW/);
  render(null, root);
});

test('welcome offers local wallet choices and keeps server selection in a closed disclosure', t => {
  const { calls } = setup(t);
  const view = html(h(OnboardingWizard, {
    extensionWelcome: true,
    desktopLinkAction: h('button', {}, 'Link to Smirk Desktop'),
    generateMnemonic: () => '',
    isValidMnemonic: () => false,
    async onComplete() {},
    backendPicker: {
      defaultUrl: 'https://wallet.example/api/v1',
      async probe() { return { ok: false }; },
      async onUse() {},
    },
  }));
  assert.match(view, /Create separate wallet/);
  assert.match(view, /Link to Smirk Desktop/);
  assert.match(view, /Import recovery phrase/);
  assert.match(view, /Importing gives this browser keys to the same wallet/);
  assert.match(view, /<details><summary[^>]*>.*Wallet server.*https:\/\/wallet\.example\/api\/v1.*<\/summary>.*Choose server.*<\/details>/);
  assert.doesNotMatch(view, /check-desktop-status|check-desktop-chains|Reload extension page/);
  assert.deepEqual(calls, []);
});

test('Desktop diagnostics remain accessible in Settings before native permission is granted', t => {
  const { calls } = setup(t);
  Reflect.deleteProperty(chrome.runtime, 'connectNative');
  const view = html(h(ExtensionConnectionOptions, {}));
  assert.match(view, /Check Smirk Desktop/);
  assert.match(view, /Check chains via Desktop Tor/);
  assert.deepEqual(calls, []);
});

test('unsupported browser keeps the Direct explanation without native permission controls', t => {
  setup(t, storeId, chromium + ' Edg/140.0');
  const disclosure = html(h(ExtensionConnectionOptions, {}));
  assert.match(disclosure, /connects directly/);
  assert.doesNotMatch(disclosure, /desktop-status-settings/);
});

test('mobile browsers and desktop shell do not render the extension disclosure', async t => {
  await t.test('desktop shell', child => {
    setup(child, 'smirk-desktop');
    assert.equal(html(h(ExtensionConnectionOptions, {})), '');
  });
  await t.test('mobile', child => {
    setup(child, storeId, chromium + ' Android Mobile');
    assert.equal(html(h(ExtensionConnectionOptions, {})), '');
  });
});
