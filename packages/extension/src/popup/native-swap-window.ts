import type { NativeActivity } from './native-swap-activity';
import type { NativeSwapSessionView } from './native-swap-session';

type TradeView = Pick<NativeSwapSessionView, 'closed' | 'maker' | 'taker' | 'reverseMaker' | 'reverseRequester' | 'reverseLeader' | 'followerRecovery' | 'fundedRecovery' | 'settlement'>;

export function activeSwapRoute(view: TradeView): string | null {
  if (view.closed) return null;
  if (view.reverseMaker || view.maker) return 'swap/native/my-offers';
  if (view.reverseRequester || view.reverseLeader || view.taker) return 'swap/native/browse';
  if (view.followerRecovery || view.fundedRecovery || view.settlement.state === 'ready') return 'swap/native/saved';
  return null;
}

// Only wallet documents register a navigation callback. Closing the document
// drops the callback together with its owner, so no stale tab ID is persisted.
export interface ActiveSwapWindow {
  scope: string;
  open: () => Promise<void>;
  summary?: () => NativeActivity | null;
}
type WalletWindow = Window & { smirkActiveSwapWindow?: ActiveSwapWindow };
const changed = 'smirk-active-swap-window-changed';

function walletWindows(): WalletWindow[] {
  return [window, ...(chrome.extension?.getViews?.() ?? []).filter(view => view !== window)];
}

export function findActiveSwapWindow(scope: string | null): ActiveSwapWindow | undefined {
  if (!scope) return;
  for (const view of walletWindows()) {
    const owner = view.smirkActiveSwapWindow;
    if (owner?.scope === scope && !view.closed) return owner;
  }
}

export function notifyActiveSwapWindows(): void {
  for (const view of walletWindows()) view.dispatchEvent(new Event(changed));
}

export function registerActiveSwapWindow(owner: ActiveSwapWindow): () => void {
  const self = window as WalletWindow;
  const notify = notifyActiveSwapWindows;
  self.smirkActiveSwapWindow = owner;
  const remove = () => {
    if (self.smirkActiveSwapWindow !== owner) return;
    delete self.smirkActiveSwapWindow;
    self.removeEventListener('pagehide', remove);
    notify();
  };
  window.addEventListener('pagehide', remove);
  notify();
  return remove;
}

export function watchActiveSwapWindow(refresh: () => void): () => void {
  window.addEventListener(changed, refresh);
  window.addEventListener('focus', refresh);
  refresh();
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener('focus', refresh);
  };
}

/** Runs in the owner document. A focus change may destroy the calling toolbar popup. */
export async function focusSwapOwner(
  currentRoute: () => string | null, desktop: boolean, navigate: (route: string) => Promise<unknown>,
): Promise<void> {
  if (!currentRoute()) throw Error('This swap window is no longer active.');
  if (!desktop) {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id === undefined || !currentRoute()) throw Error('The swap tab is no longer available.');
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }
  const route = currentRoute();
  if (!route) throw Error('This swap window is no longer active.');
  await navigate(route);
}
