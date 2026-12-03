const HOST = 'cash.smirk.wallet_status';
/** The packaged host registers the Chrome Web Store release. */
export function supportsDesktopStatus(platform: string, extensionId: string, userAgent: string): boolean {
  return /^(Mac|Win|Linux)/.test(platform)
    && /\bChrome\//.test(userAgent)
    && !/Android|Mobile|\b(?:Edg|OPR|Vivaldi|SamsungBrowser)\//.test(userAgent)
    && extensionId === 'mbohhckapcchfmanheggbkekofhajnci';
}

const REQUEST_TIMEOUT_MS = 5000;

export type DesktopStatusResult = 'available' | 'unavailable' | 'reopen' | 'denied' | 'host-unavailable' | 'invalid' | 'timeout';

function replyStatus(raw: unknown): DesktopStatusResult {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 2) return 'invalid';
  const reply = raw as Record<string, unknown>;
  return reply.version === 1 && (reply.desktop === 'available' || reply.desktop === 'unavailable')
    ? reply.desktop : 'invalid';
}

/** Called only from the user's click. A reply grants no signing or payment authority. */
export async function probeDesktopStatus(signal: AbortSignal): Promise<DesktopStatusResult> {
  return nativeRead(signal, 'status', replyStatus, REQUEST_TIMEOUT_MS);
}

export type ChainRead = { chains: string[] } | Exclude<DesktopStatusResult, 'available'>;

export function probeDesktopChains(signal: AbortSignal): Promise<ChainRead> {
  return nativeRead<ChainRead>(signal, 'readBackendChainsTor', raw => {
    if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 2) return 'invalid';
    const reply = raw as Record<string, unknown>;
    if (reply.version !== 1) return 'invalid';
    if (reply.enabledChains === null) return 'unavailable';
    const mask = reply.enabledChains;
    if (typeof mask !== 'number' || !Number.isInteger(mask) || mask < 0 || mask > 31) return 'invalid';
    return { chains: ['BTC', 'LTC', 'XMR', 'WOW', 'GRIN'].filter((_, i) => mask & (1 << i)) };
  }, 8000);
}

async function nativeRead<T>(signal: AbortSignal, action: string, parse: (raw: unknown) => T, timeout: number):
  Promise<T | 'reopen' | 'denied' | 'host-unavailable' | 'timeout'> {
  signal.throwIfAborted();
  try {
    if (!await chrome.permissions.request({ permissions: ['nativeMessaging'] })) return 'denied';
  } catch { return 'denied'; }
  signal.throwIfAborted();
  // Chromium may expose newly granted native APIs only on the next page load.
  if (typeof chrome.runtime.connectNative !== 'function') return 'reopen';
  let port: chrome.runtime.Port;
  try { port = chrome.runtime.connectNative(HOST); }
  catch { return 'host-unavailable'; }
  return new Promise<T | 'reopen' | 'denied' | 'host-unavailable' | 'timeout'>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
      port.disconnect();
    };
    const abort = () => { finish(); reject(signal.reason); };
    const onMessage = (value: unknown) => { finish(); resolve(parse(value)); };
    const onDisconnect = () => {
      // Chrome sets lastError during disconnect. Keep native/browser diagnostics out of the UI.
      void chrome.runtime.lastError;
      finish();
      resolve('host-unavailable');
    };
    const timer = setTimeout(() => { finish(); resolve('timeout'); }, timeout);
    signal.addEventListener('abort', abort, { once: true });
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    try { port.postMessage({ version: 1, action }); }
    catch { onDisconnect(); }
  });
}
