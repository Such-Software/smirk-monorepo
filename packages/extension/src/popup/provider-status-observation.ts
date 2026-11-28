import type { SwapStatus } from '@smirk/swap';

/** Only a provider's status is shared. Wallets keep their own accepted terms and journal. */
interface StatusRead {
  readonly key: string;
  readonly result: Promise<SwapStatus>;
  validUntil: number;
}
type WalletView = Window & { smirkProviderStatusRead?: StatusRead };

export function readProviderStatus(
  scope: { wallet: string; backend: string; apiStyle: string; provider: 'trocador' | 'thorchain'; order: string; source: string | null },
  fetchStatus: () => Promise<SwapStatus>,
): Promise<SwapStatus> {
  const self = window as WalletView;
  const key = JSON.stringify([chrome.extension?.inIncognitoContext === true, scope.wallet, scope.backend, scope.apiStyle,
    scope.provider, scope.order, scope.source]);
  const views: WalletView[] = [self, ...(chrome.extension?.getViews?.() ?? [])];
  for (const view of views) {
    const read = view.smirkProviderStatusRead;
    if (!view.closed && read?.key === key && read.validUntil > Date.now()) return read.result;
  }

  // Publish before starting I/O so a second wallet view can join the same read.
  const startedAt = Date.now();
  const result = Promise.resolve().then(fetchStatus);
  // A suspended owner may stop advancing its own timeout. Give another view a
  // turn beyond the ten-second mirror and thirty-second provider deadlines.
  const read: StatusRead = { key, result, validUntil: startedAt + 45_000 };
  self.smirkProviderStatusRead = read;
  const remove = () => {
    if (self.smirkProviderStatusRead === read) delete self.smirkProviderStatusRead;
  };
  void result.then(() => {
    // Coalesce staggered polls from the same ten-second UI refresh period.
    // Keep the bound relative to the start of the read so slow responses
    // do not unnecessarily delay a new observation.
    read.validUntil = startedAt + 10_000;
    self.setTimeout(remove, Math.max(0, read.validUntil - Date.now()));
  }, remove);
  return result;
}
