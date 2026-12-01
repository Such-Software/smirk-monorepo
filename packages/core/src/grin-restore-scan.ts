/**
 * The one priced Grin scan. Every `POST /wallet/grin/scan` the wallet sends goes
 * through {@link pricedGrinScan}, the balance read and every spend-side caller
 * alike, so the two cannot drift apart again.
 *
 * They did drift once. The balance read learned to pay the restore
 * proof-of-work on 2026-08-24, while the spend resolver kept sending a bare
 * `grin.scan({ rewindHash })`. With no `start_height` the backend assumes its
 * deepest permitted scan, which production prices at 9 bits, so every Grin
 * send, tip and tip claim was refused with "this restore depth requires a 9-bit
 * proof-of-work nonce; upgrade to a newer Smirk client" while the balance above
 * the button read fine. That shipped in v0.3.0 and was caught by the v0.3.1
 * live run (rc-11599).
 */

import type { ApiResponse, BoundedReadOptions } from './api/client';
import type { BackendCapabilities } from './api';
import type { GrinScanResult } from './chain/types';
import { loadCapabilities, type CapabilitiesApi } from './api/capabilities-cache';
import type { GrinChainProvider } from './chain/provider';
import { requiredRestorePowBits, solveRestorePow, type RestorePowPolicy } from './pow';

/** Grin targets 60s blocks; mirrors the backend's `blocks_per_day`. */
const GRIN_BLOCKS_PER_DAY = 1440;

/** What a priced scan sends: the wire params of `POST /wallet/grin/scan`. */
export interface GrinScanParams {
  rewindHash: string;
  startHeight?: number | undefined;
  restorePowNonce?: number | undefined;
  restoreMode?: 'resume' | 'height' | undefined;
}

export type GrinScanSelection = { startHeight: number; restoreMode?: 'resume' | 'height'; assertCurrent?: () => void }
  | { startHeight?: never; restoreMode: 'resume'; assertCurrent?: () => void };
export interface GrinCreatedOrigin { readonly startHeight: number; assertCurrent(): void }

/** A verified Create origin is used only on the backend it came from. Servers
 * with retained-origin support choose their own saved coverage, which another
 * device may have expanded; old servers get the original height-only wire. */
export function createdGrinScanSelection(origin: GrinCreatedOrigin, caps: BackendCapabilities | null): GrinScanSelection {
  origin.assertCurrent();
  if (!caps) throw new Error('Could not verify the Grin scan policy. Retry the balance check.');
  if (caps.features?.grin_retained_origin_v2 === true ||
      (caps.restore?.planning?.version === 1 && caps.restore.planning.deferred_import === true)) {
    return { restoreMode: 'resume', assertCurrent: origin.assertCurrent };
  }
  return { startHeight: origin.startHeight, assertCurrent: origin.assertCurrent };
}

/**
 * Scan params for this wallet at this tip under this restore policy.
 *
 * On an operator that prices restores (`pow_days_per_bit > 0`) we ask for the
 * deepest scan it allows and pay the advertised price. Asking for a shallower
 * window instead would silently drop older outputs and report a confidently
 * wrong balance, or hide spendable inputs. Nine bits is roughly 512 hashes,
 * about 8ms, run as awaited `crypto.subtle` digests like every other restore
 * proof-of-work in the wallet.
 *
 * An unpriced or absent policy leaves the depth to the backend, which is free.
 * Returns `null` when the policy prices restores but the tip is unknown: the
 * price is a function of depth, and an unpriced scan would only be refused.
 */
export async function grinScanParams(
  rewindHash: string,
  tip: number,
  restorePolicy: RestorePowPolicy | null | undefined,
  selection?: GrinScanSelection | undefined,
): Promise<GrinScanParams | null> {
  if (selection) {
    if (selection.startHeight === undefined) {
      selection.assertCurrent?.();
      return { rewindHash, restoreMode: selection.restoreMode };
    }
    if (!Number.isSafeInteger(selection.startHeight) || selection.startHeight < 0) return null;
    if ((!selection.restoreMode || restorePolicy?.pow_days_per_bit) && !(Number.isSafeInteger(tip) && tip >= selection.startHeight)) return null;
    const bits = restorePolicy ? requiredRestorePowBits('grin', selection.startHeight, tip, restorePolicy) : 0;
    const nonce = await solveRestorePow('grin', rewindHash, selection.startHeight, bits);
    selection.assertCurrent?.();
    return { rewindHash, startHeight: selection.startHeight, ...(selection.restoreMode ? { restoreMode: selection.restoreMode } : {}), ...(nonce !== undefined ? { restorePowNonce: nonce } : {}) };
  }
  // Ordinary v1 scans require a retained origin. Only explicit Create completion
  // invokes the separate birthdated near-tip creation path.
  if (restorePolicy?.planning?.version === 1 && restorePolicy.planning.deferred_import === true) return { rewindHash, restoreMode: 'resume' };
  if (restorePolicy?.policy === 'existing-only' || restorePolicy?.policy === 'create-only') return null;
  if (!restorePolicy?.pow_days_per_bit) return { rewindHash };
  if (!(tip > 0)) return null;
  // Unlimited means block zero. A missing bound is unknown, never a one-year scan.
  const maxDepthDays = restorePolicy.max_depth_days;
  if (restorePolicy.policy !== 'unlimited' && maxDepthDays == null) return null;
  const startHeight = restorePolicy.policy === 'unlimited' ? 0 : Math.max(0, tip - maxDepthDays! * GRIN_BLOCKS_PER_DAY);
  const bits = requiredRestorePowBits('grin', startHeight, tip, restorePolicy);
  const restorePowNonce = await solveRestorePow('grin', rewindHash, startHeight, bits);
  return { rewindHash, startHeight, ...(restorePowNonce !== undefined ? { restorePowNonce } : {}) };
}

/** A priced scan's result together with the tip that priced it. */
export interface PricedGrinScan {
  scan: ApiResponse<GrinScanResult>;
  height: Awaited<ReturnType<GrinChainProvider['getHeight']>>;
}

/**
 * Read the tip, price the scan against it, then scan.
 *
 * Tip first, because the restore price is a function of depth. The same tip is
 * handed back so maturity is judged against the height the scan was priced at.
 * A priced policy with no readable tip yields a scan error without sending the
 * scan, never a bare request the backend would refuse with a misleading
 * "upgrade to a newer Smirk client".
 */
export async function pricedGrinScan(
  grin: Pick<GrinChainProvider, 'scan' | 'getHeight'>,
  rewindHash: string,
  restorePolicy: RestorePowPolicy | null | undefined,
  selection?: GrinScanSelection | undefined,
  readOptions?: BoundedReadOptions,
): Promise<PricedGrinScan> {
  selection?.assertCurrent?.();
  readOptions?.assertCurrent?.();
  const height = await grin.getHeight(readOptions);
  readOptions?.assertCurrent?.();
  selection?.assertCurrent?.();
  const tip = height.data?.height ?? 0;
  const params = await grinScanParams(rewindHash, tip, restorePolicy, selection);
  readOptions?.assertCurrent?.();
  if (!params) {
    return {
      height,
      scan: {
        error: `could not read the Grin tip height to price the restore scan (${height.error ?? 'no height'})`,
        ...(height.status !== undefined ? { status: height.status } : {}),
      },
    };
  }
  selection?.assertCurrent?.();
  const scan = await grin.scan(params, readOptions);
  readOptions?.assertCurrent?.();
  selection?.assertCurrent?.();
  return { height, scan };
}

/**
 * The backend capabilities that define the supported Grin scan wire and price,
 * or `null` when they cannot be known.
 *
 * Awaits the cached `/capabilities` load rather than peeking: the popup loads
 * capabilities asynchronously, and a synchronous peek that saw `null` is what
 * once skipped the proof-of-work on the balance read. A cached `null` (a failed
 * or not yet answered fetch) gets one forced refetch before we give up, since a
 * transient failure is otherwise cached for the whole session.
 *
 */
export async function loadGrinScanCapabilities(api: CapabilitiesApi, readOptions?: BoundedReadOptions): Promise<BackendCapabilities | null> {
  if (readOptions !== undefined) {
    readOptions.assertCurrent?.();
    const response = await (api as CapabilitiesApi & { getCapabilities(read?: BoundedReadOptions): ReturnType<CapabilitiesApi['getCapabilities']> }).getCapabilities(readOptions);
    readOptions.assertCurrent?.();
    return response.data ?? null;
  }
  return (await loadCapabilities(api)) ?? (await loadCapabilities(api, { force: true }));
}

export async function loadGrinRestorePolicy(api: CapabilitiesApi, readOptions?: BoundedReadOptions): Promise<RestorePowPolicy | null> {
  const caps = await loadGrinScanCapabilities(api, readOptions);
  return caps ? caps.restore ?? {} : null;
}
