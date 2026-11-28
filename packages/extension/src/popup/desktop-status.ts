const HOST = 'cash.smirk.wallet_status';
/** The packaged host currently registers the Chrome Web Store release on macOS. */
export function supportsDesktopStatus(platform: string, extensionId: string): boolean {
  return platform.startsWith('Mac') && extensionId === 'mbohhckapcchfmanheggbkekofhajnci';
}

const REQUEST_TIMEOUT_MS = 5000;

export type DesktopStatusResult = 'available' | 'unavailable' | 'denied' | 'host-unavailable' | 'invalid' | 'timeout';

function replyStatus(raw: unknown): DesktopStatusResult {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 2) return 'invalid';
  const reply = raw as Record<string, unknown>;
  return reply.version === 1 && (reply.desktop === 'available' || reply.desktop === 'unavailable')
    ? reply.desktop : 'invalid';
}

/** Called only from the user's click. A reply grants no signing or payment authority. */
export async function probeDesktopStatus(signal: AbortSignal): Promise<DesktopStatusResult> {
  try {
    if (!await chrome.permissions.request({ permissions: ['nativeMessaging'] })) return 'denied';
  } catch { return 'denied'; }
  signal.throwIfAborted();
  let port: chrome.runtime.Port;
  try { port = chrome.runtime.connectNative(HOST); }
  catch { return 'host-unavailable'; }
  return new Promise<DesktopStatusResult>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
      port.disconnect();
    };
    const abort = () => { finish(); reject(signal.reason); };
    const onMessage = (value: unknown) => { finish(); resolve(replyStatus(value)); };
    const onDisconnect = () => {
      // Chrome sets lastError during disconnect. Keep native/browser diagnostics out of the UI.
      void chrome.runtime.lastError;
      finish();
      resolve('host-unavailable');
    };
    const timer = setTimeout(() => { finish(); resolve('timeout'); }, REQUEST_TIMEOUT_MS);
    signal.addEventListener('abort', abort, { once: true });
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    try { port.postMessage({ version: 1, action: 'status' }); }
    catch { onDisconnect(); }
  });
}
