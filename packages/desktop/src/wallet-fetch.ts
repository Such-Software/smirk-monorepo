// Install before libraries capture window.fetch. Tauri IPC and packaged assets
// stay inside the webview. All external fetches use the active wallet route.
let route: typeof fetch | null = null;

export function setWalletFetchRoute(next: typeof fetch | null): void {
  route = next;
}

export function routedWalletFetch(direct: typeof fetch, walletUrl: string): typeof fetch {
  const wallet = new URL(walletUrl);
  return (input, init) => {
    if (!route) return direct(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input), wallet);
    const local = (url.protocol === wallet.protocol && url.host === wallet.host)
      || url.protocol === 'ipc:' && url.hostname === 'localhost'
      || ['https:', 'http:'].includes(url.protocol) && url.host === 'ipc.localhost';
    if (local) return direct(input, { ...init, redirect: 'error' });
    return route(input instanceof Request ? input : url, init);
  };
}
