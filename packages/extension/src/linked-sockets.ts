import { DESKTOP_LINK_KEY } from './desktop-link-state';
import { readLinkedNetworkBlock } from './linked-egress';

let syncThisContext: (() => Promise<boolean>) | undefined;
let isWorker = false;
export function installLinkedSocketWorker() { isWorker = true; }
export function syncLinkedSockets() { return syncThisContext?.(); }

function install() {
  const Native = globalThis.WebSocket;
  let blocked = true;
  let revision = 0;
  const sockets = new Set<WebSocket>();
  const setBlocked = (next: boolean) => {
    blocked = next;
    if (next) for (const socket of sockets) socket.close(1000, 'Wallet network mode changed');
  };
  const sync = async () => {
    const at = ++revision;
    let block = true;
    try { block = await readLinkedNetworkBlock(); }
    finally { if (at === revision) setBlocked(block); }
    return blocked;
  };
  globalThis.WebSocket = class WalletWebSocket extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      if (blocked) throw new DOMException('Wallet relay connections are unavailable in this browser mode.', 'NetworkError');
      super(url, protocols);
      sockets.add(this);
      this.addEventListener('close', () => sockets.delete(this), { once: true });
    }
  };
  // Offscreen documents have no storage or DNR API. Their only job is HTTP
  // registration plus proof of work; they never need a relay socket.
  if (!chrome.storage?.local) return;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(DESKTOP_LINK_KEY in changes)) return;
    ++revision;
    setBlocked(true);
    void sync().catch(() => {});
  });
  syncThisContext = sync;
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type !== 'SYNC_LINKED_SOCKETS' || sender.id !== chrome.runtime.id ||
      !sender.url || new URL(sender.url).origin !== location.origin) return false;
    const pending = sync();
    if (!isWorker) { void pending.catch(() => {}); return false; }
    void pending.then(value => reply({ blocked: value }), () => reply({ error: 'Network mode unavailable.' }));
    return true;
  });
  void sync().catch(() => {});
}
if (typeof location !== 'undefined' && /^(chrome|moz)-extension:$/.test(location.protocol) && globalThis.WebSocket) install();
