import { DESKTOP_LINK_KEY } from './desktop-link-state';
import { readLinkedNetworkBlock } from './linked-egress';

let syncThisContext: (() => Promise<boolean>) | undefined;
let isWorker = false;
export function installLinkedSocketWorker() { isWorker = true; }
export function syncLinkedSockets() { return syncThisContext?.(); }

const linkedCsp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; form-action 'none'; object-src 'none'";

function install() {
  const Native = globalThis.WebSocket;
  const directFetch = globalThis.fetch.bind(globalThis);
  let blocked = true;
  let revision = 0;
  let privateDocument = false;
  const sockets = new Set<WebSocket>();
  let directSession = new AbortController();
  let startup: Promise<unknown> | undefined;
  const readMode = async () => chrome.storage?.local
    ? readLinkedNetworkBlock()
    : (await chrome.runtime.sendMessage({type:'READ_LINKED_NETWORK_MODE'}))?.blocked !== false;
  const setBlocked = (next: boolean, known: boolean) => {
    blocked = next;
    if (next) {
      for (const socket of sockets) socket.close(1000, 'Wallet network mode changed');
      directSession.abort();
      if (known && !privateDocument && typeof document !== 'undefined' && document.head) {
        const policy = document.createElement('meta');
        policy.httpEquiv = 'Content-Security-Policy';
        policy.content = linkedCsp;
        document.head.prepend(policy);
        privateDocument = true;
      }
    } else if (privateDocument) {
      // A CSP cannot be removed from a live document. Reopen this page after
      // the owner removes the link to restore the ordinary wallet.
      location.reload();
    } else if (directSession.signal.aborted) {
      directSession = new AbortController();
    }
  };
  const sync = async () => {
    const at = ++revision;
    let block = true;
    try { block = await readMode(); }
    finally { if (at === revision) setBlocked(block, true); }
    return blocked;
  };

  // Chrome versions differ in their initiator for extension-origin traffic.
  // DNR remains active before JS runs. Bind script-initiated requests here too.
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return directFetch(input, init);
    await startup;
    if (await readMode() || blocked) throw new TypeError('This wallet uses the Desktop connection.');
    const request = new Request(input, init);
    const signal = AbortSignal.any([request.signal, directSession.signal]);
    return directFetch(request, {signal});
  };

  globalThis.WebSocket = class WalletWebSocket extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      if (blocked || !chrome.storage?.local) throw new DOMException('Wallet relay connections are unavailable in this browser mode.', 'NetworkError');
      super(url, protocols);
      sockets.add(this);
      this.addEventListener('close', () => sockets.delete(this), {once:true});
    }
  };
  // Offscreen jobs can ask the worker for permission to fetch. None of them
  // use relay sockets, and Chrome excludes storage and DNR from this context.
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || !(DESKTOP_LINK_KEY in changes)) return;
    ++revision;
    setBlocked(true, !!changes[DESKTOP_LINK_KEY]?.newValue);
    void sync().catch(() => {});
  });
  syncThisContext = sync;
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !sender.url || new URL(sender.url).origin !== location.origin) return false;
    if (isWorker && message?.type === 'READ_LINKED_NETWORK_MODE') {
      void readLinkedNetworkBlock().then(value => reply({ blocked:value }), () => reply({ blocked:true }));
      return true;
    }
    if (message?.type !== 'SYNC_LINKED_SOCKETS') return false;
    const pending = sync();
    if (!isWorker) { void pending.catch(() => {}); return false; }
    void pending.then(value => reply({ blocked:value }), () => reply({ error:'Network mode unavailable.' }));
    return true;
  });
  startup = sync().catch(() => {});
}
if (typeof location !== 'undefined' && /^(chrome|moz)-extension:$/.test(location.protocol) && globalThis.WebSocket) install();
