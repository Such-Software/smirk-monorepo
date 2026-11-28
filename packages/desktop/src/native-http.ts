import { fetch } from '@tauri-apps/plugin-http';
import { open } from '@tauri-apps/plugin-shell';
import { installNativeFetch } from '../../extension/src/popup/native-fetch';
import { installExternalOpener } from '../../extension/src/popup/open-external';

// Providers retain their fetch function across settings changes.
let privateRoute: typeof fetch | null = null;
export function setPrivateHttpRoute(route: typeof fetch | null): void {
  privateRoute = route;
}

/** Bundle the native transport and install it before the first swap quote.
 *  Also route external links (block explorers) to the system browser: the
 *  webview drops a plain `window.open`, which left Activity rows inert. */
export function installDesktopHttp(): void {
  installNativeFetch((input, init) => (privateRoute ?? fetch)(input, init));
  installExternalOpener((url) => open(url));
}
