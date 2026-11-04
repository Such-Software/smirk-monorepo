/** Real UI and desktop bridge; the only native seam is inert, public test IPC. */
import { render } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { InMemoryStorage, RouteController, SessionStateStore } from '@smirk/core';
import { StateProvider } from '../../ui/src/state/hooks';
import { SwapTab } from '../../ui/src/components/SwapTab';
import type { LocalSwapHandlers, LocalSwapView } from '../../ui/src/components/LocalSwapControl';
import { installDesktopLocalSwaps, type LocalSwapInvoke } from '../../desktop/src/local-swaps';

const offerId = '56'.repeat(28);
const bidId = '78'.repeat(28);
const params = new URLSearchParams(location.search);
const maker = params.get('side') !== 'taker';
const backend = 'https://local-swap-fixture.invalid/api/v1';
const available = !params.has('unavailable');
const calls: { command: string; args?: Record<string, unknown> }[] = [];
let current: LocalSwapView = {
  caseId: '12'.repeat(32), reviewId: '34'.repeat(32), walletFingerprint: 'public-fixture-wallet',
  peerAddress: 'public-fixture-peer', network: 'mainnet', backend, side: maker ? 'maker' : 'taker',
  give: { assetId: maker ? 'ltc' : 'wow', atoms: maker ? '12000' : '300000000000' },
  receive: { assetId: maker ? 'wow' : 'ltc', atoms: maker ? '300000000000' : '12000' },
  exposure: { ltc: '50000', wow: '500000000000' }, feeRateLimits: { ltc: '1000', wow: '1000000' },
  selectedFeeRates: { ltc: '500', wow: '500000' },
  validUntil: Math.floor(Date.now() / 1000) + 3600, admissionValidUntil: Math.floor(Date.now() / 1000) + 3600,
  control: 'authoring', peerReport: 'unknown',
};
let behavior: 'normal' | 'refuse' | 'hold' = 'normal';
let release: (() => void) | undefined;
let setLocked: (value: boolean) => void;
let changeScope: (scope: 'wallet' | 'backend' | 'same') => void;
let renewHandlers: () => void;
const copy = () => structuredClone(current);
async function openingReply() {
  const selected = behavior; behavior = 'normal';
  const value = copy();
  if (selected === 'hold') await new Promise<void>(resolve => { release = resolve; });
  if (selected === 'refuse') throw new Error('fixture outcome unknown');
  return value;
}

const call: LocalSwapInvoke = async (command, args) => {
  calls.push({ command, ...(args ? { args: structuredClone(args) } : {}) });
  if (command === 'smirk_local_swap_available') return available;
  if (command === 'smirk_local_swap_open') {
    const selection = args?.selection as { backend?: string; walletFingerprint?: string } | undefined;
    if (selection?.backend !== current.backend || selection.walletFingerprint !== current.walletFingerprint) throw new Error('fixture scope refused');
    return openingReply();
  }
  const binding = args?.binding as { caseId?: string; reviewId?: string } | undefined;
  if (binding?.caseId !== current.caseId || binding.reviewId !== current.reviewId) throw new Error('fixture binding refused');
  if (command !== 'smirk_local_swap_command' && command !== 'smirk_local_swap_refresh') throw new Error('fixture command refused');
  if (command === 'smirk_local_swap_command') {
    if (current.control !== 'authoring' || current.bidId) throw new Error('fixture authoring closed');
    if (args?.operation === 'publish' && maker && !current.offerId) current.offerId = offerId;
    else if (args?.operation === 'accept' && maker && current.offerId === offerId && args.id === bidId) current.bidId = bidId;
    else if (args?.operation === 'take' && !maker && args.id === offerId) { current.offerId = offerId; current.bidId = bidId; }
    else throw new Error('fixture exact operation refused');
    current.peerReport = 'pending';
    delete current.peerObservation;
  } else if (args?.bidId !== current.bidId) throw new Error('fixture acknowledged bid required');
  const selected = behavior;
  behavior = 'normal';
  if (selected === 'refuse') {
    if (command === 'smirk_local_swap_command') {
      // Simulate an unresolved native command, not a durable-journal implementation.
      current.control = 'quarantined';
      if (args?.operation === 'take') { delete current.offerId; delete current.bidId; }
    }
    throw new Error('fixture outcome unknown');
  }
  if (command === 'smirk_local_swap_refresh') {
    const state = { pending: 5, settled: 8, refunded: 17, compensated: 18, unknown: 26 }[current.peerReport];
    // A past check time makes an accidental failure-time restamp observable.
    current.peerObservation = { state, observedAt: Math.floor(Date.now() / 1000) - 120 };
  }
  const reply = copy();
  if (selected === 'hold') await new Promise<void>(resolve => { release = resolve; });
  return reply;
};

export interface LocalSwapHarness {
  calls(): typeof calls;
  next(value: 'normal' | 'refuse' | 'hold'): void;
  release(): void;
  pendingReply(): boolean;
  scope(value: 'wallet' | 'backend' | 'same'): void;
  lock(value: boolean): void;
  report(value: LocalSwapView['peerReport']): void;
  restart(): void;
}
declare global { interface Window { __localSwapHarness: LocalSwapHarness; __localSwapMounted: boolean } }
window.__localSwapHarness = {
  calls: () => structuredClone(calls), next: value => { behavior = value; }, pendingReply: () => release !== undefined,
  release: () => { if (!release) throw new Error('fixture has no pending reply'); release(); release = undefined; },
  scope: value => changeScope(value), lock: value => setLocked(value), report: value => { current.peerReport = value; },
  restart: () => { current.control = 'recovery_only'; delete current.peerObservation; renewHandlers(); },
};
const storage = new InMemoryStorage();
const store = new SessionStateStore(storage);
const router = new RouteController(store);
const unavailableProvider = async (): Promise<never> => { throw new Error('unrelated provider is not part of this lane'); };
function Harness() {
  const [locked, lock] = useState(false);
  const [generation, advance] = useState(0);
  setLocked = lock;
  renewHandlers = () => advance(value => value + 1);
  changeScope = kind => {
    if (kind === 'wallet') current.walletFingerprint = 'public-fixture-other-wallet';
    if (kind === 'backend') current.backend = 'https://other-local-swap-fixture.invalid/api/v1';
    current.caseId = 'ab'.repeat(32); current.reviewId = 'cd'.repeat(32); delete current.peerObservation;
    advance(value => value + 1);
  };
  const handlers = useMemo(() => {
    const factory = (globalThis as typeof globalThis & { __smirk_local_swaps__?: (selection: { backend: string; walletFingerprint: string }) => LocalSwapHandlers }).__smirk_local_swaps__;
    return factory?.({ backend: current.backend, walletFingerprint: current.walletFingerprint });
  }, [generation]);
  return <StateProvider store={store} router={router}>
    {locked ? <p data-testid="fixture-locked">Synthetic wallet locked</p> : <SwapTab
      {...(handlers ? { localSwaps: handlers } : {})}
      fromAssets={['ltc', 'wow']} toAssets={['ltc', 'wow']} resolveBalance={() => 0n}
      parseAmount={() => null} onTrocadorQuote={unavailableProvider} onTrocadorConfirm={unavailableProvider}
      onOpenSend={() => false} loadTradePrices={async () => []} />}
  </StateProvider>;
}
void (async () => {
  await installDesktopLocalSwaps(call);
  render(<Harness />, document.getElementById('root')!);
  window.__localSwapMounted = true;
})();
