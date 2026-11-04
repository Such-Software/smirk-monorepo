import { invoke } from '@tauri-apps/api/core';
import { localSwapPeerObservation } from '@smirk/ui/local-swap-observation';
import type { LocalSwapBinding, LocalSwapHandlers, LocalSwapView } from '@smirk/ui';

type Selection = { backend: string; walletFingerprint: string };
export type LocalSwapInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
type LocalSwapHost = typeof globalThis & { __smirk_local_swaps__?: (selection: Selection) => LocalSwapHandlers };
const unavailable = () => new Error('The enrolled local swap case is unavailable or differs from this wallet.');

/** The native host owns custody and durable admission; the webview passes public scope only. */
export function createLocalSwapHandlers(call: LocalSwapInvoke, selection: Selection): LocalSwapHandlers {
  const scope = { ...selection };
  let current: LocalSwapView | null = null;
  let generation = 0;
  const checked = (value: unknown, request: number): LocalSwapView => {
    const view = value as LocalSwapView | null;
    if (!view || typeof view !== 'object' || view.backend !== scope.backend
        || view.walletFingerprint !== scope.walletFingerprint || view.network !== 'mainnet'
        || !/^[0-9a-f]{64}$/.test(view.caseId) || !/^[0-9a-f]{64}$/.test(view.reviewId)) throw unavailable();
    const checkedView = { ...view };
    delete checkedView.peerObservation;
    const observation = localSwapPeerObservation(view.peerObservation);
    if (observation) checkedView.peerObservation = observation;
    if (request === generation) current = checkedView;
    return checkedView;
  };
  const bound = (binding: LocalSwapBinding) => {
    if (!current || binding.caseId !== current.caseId || binding.reviewId !== current.reviewId) throw unavailable();
    return { caseId: binding.caseId, reviewId: binding.reviewId };
  };
  return {
    open: async () => {
      const request = ++generation;
      current = null;
      return checked(await call('smirk_local_swap_open', { selection: scope }), request);
    },
    command: async (binding, operation, id) => {
      const args = { binding: bound(binding), operation, ...(id === undefined ? {} : { id }) };
      const request = ++generation;
      return checked(await call('smirk_local_swap_command', args), request);
    },
    refresh: async (binding, bidId) => {
      const args = { binding: bound(binding), bidId };
      const request = ++generation;
      return checked(await call('smirk_local_swap_refresh', args), request);
    },
  };
}

/** Availability probes compile/platform support only, without opening a peer or credential store. */
export async function installDesktopLocalSwaps(call: LocalSwapInvoke = invoke): Promise<void> {
  const host = globalThis as LocalSwapHost;
  delete host.__smirk_local_swaps__;
  try {
    if (await call('smirk_local_swap_available') === true) {
      host.__smirk_local_swaps__ = (selection) => createLocalSwapHandlers(call, selection);
    }
  } catch {
    // A normal build has no authoring capability. Existing providers remain available.
  }
}
