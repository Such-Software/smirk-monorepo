/**
 * Glues `chrome.runtime.onMessage` to the transport-agnostic
 * `WalletHandlerDispatch` from `@such-software/smirk-dapp-api`.
 *
 * **Why a separate file from `background/index.ts`.** The SW root
 * file is the boot script: it has to stay short, predictable, and
 * import-only-what-it-must (MV3 SW eviction means every wake-up
 * re-evaluates the file, so heavy top-level work multiplies startup
 * latency for unrelated events like alarms). The dapp dispatcher is
 * self-contained enough to live behind a single `installDappBridge()`
 * call.
 *
 * **MV3 sendResponse + async pattern.** Returning `true` from the
 * onMessage listener keeps the message channel open so we can call
 * `sendResponse` from a Promise resolution. If we forgot the `true`,
 * chrome would close the channel synchronously and the page would
 * get `chrome.runtime.lastError: "The message port closed before a
 * response was received."`, exactly the bug we've seen before on
 * cross-context messaging.
 */

import {
  createWalletHandler,
  PROTOCOL_VERSION,
  SmirkWireRequest,
  SmirkWireResponse,
  type OriginContext,
} from '@such-software/smirk-dapp-api';

import { chromePopupApprovalHandler } from './approval';
import { chromeStoragePermissionStore, grantEpoch } from './permissions';
import { chromePublicCacheProvider } from './provider';
import { linkedSiteSignIn } from './linked-sign-in';
import { readDesktopLink } from '../../desktop-link-state';
import { clearFlowGraceForTab } from '../../popup/flow-grace-scope';

/**
 * Wire the dapp-api handler into the SW's onMessage channel. Call
 * exactly once from `background/index.ts` after the SW's other
 * listeners are registered.
 *
 * The listener is a typed gatekeeper: it only handles messages with
 * our discriminator/version, ignores everything else so other SW
 * features (PING, future commands) keep working unaffected.
 */
export function installDappBridge(): void {
  const linkedApproval = chromePopupApprovalHandler(true);
  const approval = chromePopupApprovalHandler();
  const provider = chromePublicCacheProvider();

  // A closed tab ends any sign-in flow grace it held.
  chrome.tabs?.onRemoved?.addListener((tabId) => {
    void clearFlowGraceForTab(chrome.storage.session, tabId).catch(() => undefined);
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isWireRequest(message)) return; // not ours: let other listeners handle it
    const origin = deriveOrigin(sender);
    if (!origin) {
      // No verifiable origin (e.g., a popup-side message). Refuse:
      // permissions are origin-scoped and an unknown origin can't
      // satisfy any of them.
      sendResponse({
        type: 'SMIRK_RESPONSE',
        v: PROTOCOL_VERSION,
        id: message.id,
        error: {
          code: 'INTERNAL',
          message: 'Could not determine sender origin',
        },
      } satisfies SmirkWireResponse);
      return false;
    }

    // Fire-and-forget the handler call; resolve sendResponse with
    // its result. The `return true` below keeps the channel open
    // for the async response.
    void Promise.all([readDesktopLink(), grantEpoch()]).then(([link, epoch]) => {
      if (link) return linkedSiteSignIn(message, sender, linkedApproval);
      const handler = createWalletHandler({
        provider, approval, permissions: chromeStoragePermissionStore(epoch),
        async commitEffect() { if (epoch !== await grantEpoch()) throw Error('Wallet permissions changed.'); },
      });
      return handler(message, origin);
    })
      .then((resp) => sendResponse(resp))
      .catch((e) => {
        // Defense in depth: handler() always wraps internally and
        // resolves with an error envelope, but if something
        // misbehaves we don't want to leave the channel hanging.
        console.error('[smirk-dapp-bridge] unexpected handler throw:', e);
        sendResponse({
          type: 'SMIRK_RESPONSE',
          v: PROTOCOL_VERSION,
          id: message.id,
          error: {
            code: 'INTERNAL',
            message: e instanceof Error ? e.message : 'unknown error',
          },
        } satisfies SmirkWireResponse);
      });
    return true; // keep channel open for async sendResponse
  });
}

function isWireRequest(m: unknown): m is SmirkWireRequest {
  if (!m || typeof m !== 'object') return false;
  const r = m as Partial<SmirkWireRequest>;
  return (
    r.type === 'SMIRK_REQUEST' &&
    typeof r.id === 'number' &&
    typeof r.method === 'string' &&
    r.v === PROTOCOL_VERSION
  );
}

/** Require the active top-level document. Firefox omits some optional
 * sender fields. When supplied they must corroborate the document URL. */
export function deriveOrigin(sender: chrome.runtime.MessageSender): OriginContext | null {
  if (!sender.tab || sender.frameId !== 0 || !sender.url ||
      (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active')) return null;
  let origin: string;
  try {
    const url = new URL(sender.url);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    origin = url.origin;
    if (sender.origin !== undefined && sender.origin !== origin) return null;
    if (sender.tab.url !== undefined && new URL(sender.tab.url).origin !== origin) return null;
  } catch {
    return null;
  }
  const out: OriginContext = { origin };
  // The tab id scopes the sign-in flow grace to the tab that unlocked it. It
  // comes from the browser's MessageSender, never from the page.
  if (typeof sender.tab?.id === 'number' && sender.tab.id >= 0) out.tabId = sender.tab.id;
  if (sender.tab?.title) out.siteName = sender.tab.title;
  if (sender.tab?.favIconUrl) out.favicon = sender.tab.favIconUrl;
  return out;
}
