import type { SessionStateStore } from '@smirk/core';
import { TROCADOR_WIZARD_ID, retainedSwapStep, type SwapInFlight, type SwapSummary } from '@smirk/ui';
import { mapBackendStatus, SWAP_TRACKED_AT } from './swap-status';

/** Reopen status only. Review the latest local record inside the atomic store update. */
export async function resumeTrocadorOrder(
  store: SessionStateStore,
  summary: SwapSummary,
  scope: string,
  backend: string,
  assertCurrent: () => void,
) {
  assertCurrent();
  await store.update((state) => {
    assertCurrent();
    const prior = state.wizards[TROCADOR_WIZARD_ID];
    const previous = prior?.fields ?? {};
    const retained = (previous.retainedViews ?? []) as Record<string, unknown>[];
    const all = [...retained, ...(previous.inFlight ? [previous] : [])];
    const selected = all.find((view) => {
      const order = view.inFlight as SwapInFlight | undefined;
      return !!order && order.id === summary.id && order.ownerScope === scope;
    });
    const { retainedViews: _old, ...fields } = selected ?? {};
    const order: SwapInFlight = {
      ownerScope: scope,
      id: summary.id,
      fromAsset: summary.fromAsset,
      toAsset: summary.toAsset,
      fromAmountAtomic: summary.fromAmountAtomic,
      toAmountEstimateAtomic: summary.toAmountEstimateAtomic,
      depositAddress: summary.depositAddress,
      state: mapBackendStatus(summary.status),
    };
    state.wizards[TROCADOR_WIZARD_ID] = {
      startedAt: Math.max(Date.now(), (prior?.startedAt ?? 0) + 1),
      step: 0,
      fields: {
        ...(selected ? fields : { inFlight: order, [SWAP_TRACKED_AT]: backend }),
        step: retainedSwapStep(fields.step, fields.inFlight as SwapInFlight | undefined),
        viewDismissed: false,
        retainedViews: all
          .filter((view) => view !== selected)
          .map(({ retainedViews: _nested, ...view }) => view),
      },
    };
  });
}
