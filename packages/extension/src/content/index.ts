/**
 * Content-script bridge. Runs in the content-script isolated world
 * (shares the page's DOM but not its JS globals). Three jobs:
 *
 *   1. Publish the page API using Firefox's object sharing API or
 *      Chromium's packaged page script, subject to the injection policy.
 *   2. Route page requests to the wallet's existing approval handler.
 *   3. Return each result to its caller.
 *
 * **MV3 quirk: the SW can be evicted between request and response.**
 * chrome.runtime.sendMessage already handles re-spawning the SW per
 * call, so we don't need to keep a long-lived port open. Each
 * request is a fresh round-trip.
 *
 * **Cross-platform reuse note.** On Capacitor / Tauri there's no
 * content-script equivalent: the in-app browser → main-app message
 * channel goes through the platform's own bridge (Capacitor.WebView,
 * __TAURI__.event). This file is extension-only; the analogous
 * mobile/desktop bridges live in their respective platform packages.
 */

import {
  PROTOCOL_VERSION,
  PAYMENT_STATUS_UNKNOWN,
  type SmirkPageTransport,
  type SmirkWireRequest,
  type SmirkWireResponse,
} from '@such-software/smirk-dapp-api';
import { installFirefoxProvider } from './firefox-provider';
import { isInjectDisabled } from '../background/dapp/inject-policy';

// At document_start Chromium may not have a head yet. Firefox does not
// use a script element because its resource URL includes a stable UUID.
function injectChromiumPageScript() {
  try {
    const url = chrome.runtime.getURL('inject.js');
    const script = document.createElement('script');
    script.src = url;
    script.async = false;
    // Remove the tag after load so it doesn't pollute the page's
    // <head>. The script's side-effect (window.smirk assignment) has
    // already happened by then.
    script.onload = () => script.remove();
    (document.head || document.documentElement).appendChild(script);
  } catch (e) {
    console.warn('[smirk-content] failed to inject page script', e);
  }
}

// Match the Chromium page adapter's timeout. A lost reply after payment
// approval is ambiguous and must never be presented as a safe retry.
const firefoxTransport: SmirkPageTransport = request => new Promise(resolve => {
  const fail = (code: 'INTERNAL' | 'TIMEOUT') => resolve({
    type: 'SMIRK_RESPONSE', v: PROTOCOL_VERSION, id: request.id,
    error: { code, message: request.method === 'requestPayment'
      ? PAYMENT_STATUS_UNKNOWN : code === 'TIMEOUT' ? 'Smirk request timed out' : 'Wallet unavailable' },
  });
  const timer = setTimeout(() => fail('TIMEOUT'), 5 * 60 * 1000);
  try {
    chrome.runtime.sendMessage(request, response => {
      clearTimeout(timer);
      if (chrome.runtime.lastError || !response) fail('INTERNAL');
      else resolve(response);
    });
  } catch {
    clearTimeout(timer);
    fail('INTERNAL');
  }
});

void (async () => {
  if (await isInjectDisabled()) {
    // User has globally disabled web-API injection. Do nothing,
    // not even register the message listener. We want zero
    // observable footprint on the page in this mode.
    return;
  }
  // Only inspect the scheme in the isolated world. Never hand Firefox's
  // per-install URL to the DOM, even if its object-sharing APIs fail.
  if (chrome.runtime.getURL('').startsWith('moz-extension:')) {
    try {
      installFirefoxProvider(firefoxTransport);
    } catch {
      console.warn('[smirk-content] Firefox provider unavailable');
    }
  } else {
    injectChromiumPageScript();
  }
  installMessageRelay();
})();

// --- Step 2 + 3: relay messages between page and service worker ---

function installMessageRelay(): void {

  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== window) return;
    const data = ev.data as Partial<SmirkWireRequest> | null;
    if (
      !data ||
      data.type !== 'SMIRK_REQUEST' ||
      typeof data.id !== 'number' ||
      data.v !== PROTOCOL_VERSION
    ) {
      return;
    }
    // Forward to the service worker. The SW handler will respond with
    // a SmirkWireResponse envelope (or throw, which we surface as an
    // INTERNAL error envelope so the page-side promise can reject).
    chrome.runtime.sendMessage(data, (resp: SmirkWireResponse | undefined) => {
      const lastError = chrome.runtime.lastError;
      if (lastError || !resp) {
        // Translate chrome.runtime errors into a wire-shaped error so
        // the page-side transport can resolve and the page can branch
        // on the error code like any other failure.
        const errResp: SmirkWireResponse = {
          type: 'SMIRK_RESPONSE',
          v: PROTOCOL_VERSION,
          id: data.id as number,
          error: {
            code: 'INTERNAL',
            message: data.method === 'requestPayment' ? PAYMENT_STATUS_UNKNOWN : 'no response from service worker',
          },
        };
        // Restrict to the page's own origin (P0 audit fix). Any
        // cross-origin iframe listening for `SMIRK_RESPONSE` would
        // otherwise see pubkeys + signatures intended for the
        // host page. See companion comment in inject/index.ts.
        window.postMessage(errResp, window.location.origin);
        return;
      }
      window.postMessage(resp, window.location.origin);
    });
  });
}
