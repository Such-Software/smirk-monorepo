/**
 * Firefox exposes page-callable functions through cloneInto, including on
 * Firefox 115 where MAIN-world content scripts are unavailable. Keep the
 * transport in the isolated world and never publish an extension URL.
 * https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Sharing_objects_with_page_scripts
 */
import {
  createNip07Provider,
  createSmirkPageApi,
  SmirkRpcError,
  type SmirkPageTransport,
} from '@such-software/smirk-dapp-api';

declare function cloneInto<T>(value: T, target: Window, options?: { cloneFunctions: boolean }): T;

// All public provider methods are asynchronous. Clone inputs before handing
// them to the shared API so it never operates on page-owned objects. Firefox
// keeps its default cross-origin argument checks on exported functions.
function pageMethods(api: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(api).map(([name, value]) => {
    if (typeof value === 'object' && value !== null) return [name, pageMethods(value)];
    if (typeof value !== 'function') return [name, value];
    return [name, (...args: unknown[]) => new window.Promise((resolve, reject) => {
      void (async () => {
        try {
          const result = await value(...structuredClone(args));
          resolve(cloneInto(result, window));
        } catch (error) {
          // A content-script Error carries a moz-extension URL in its stack.
          const rpc = error instanceof SmirkRpcError ? error : null;
          reject(cloneInto({
            name: 'SmirkRpcError',
            code: rpc?.code ?? 'INTERNAL',
            message: rpc && !/moz-extension:/i.test(rpc.message) ? rpc.message : 'Wallet request failed',
          }, window));
        }
      })();
    })];
  }));
}

function freezeProvider(value: Record<string, unknown>): void {
  for (const nested of Object.values(value)) {
    if (nested && typeof nested === 'object') freezeProvider(nested as Record<string, unknown>);
  }
  Object.freeze(value);
}

function expose(page: Window, name: 'smirk' | 'nostr', api: object): void {
  const provider = cloneInto(pageMethods(api), window, { cloneFunctions: true });
  // Only unwrap our own new clone before publication. The page never gets
  // a reference to an extension-scoped object, error or Promise.
  freezeProvider(provider.wrappedJSObject as Record<string, unknown>);
  Object.defineProperty(page, name, {
    value: provider, enumerable: true, writable: false, configurable: name === 'nostr',
  });
}

export function installFirefoxProvider(transport: SmirkPageTransport): void {
  const page = (window as Window & { wrappedJSObject?: Window }).wrappedJSObject;
  if (!page || typeof cloneInto !== 'function') {
    throw new Error('Firefox page bridge unavailable');
  }
  if ('smirk' in page) return;
  expose(page, 'smirk', createSmirkPageApi(transport));
  if (!('nostr' in page)) expose(page, 'nostr', createNip07Provider(transport));
  window.dispatchEvent(new CustomEvent('smirk-ready'));
}
