import type { LocalSwapHandlers } from '@smirk/ui';

type Selection = { backend: string; walletFingerprint: string };
type LocalSwapHost = typeof globalThis & { __smirk_local_swaps__?: (selection: Selection) => LocalSwapHandlers };

/** Desktop installs this factory only after native compile/platform admission. */
export function desktopLocalSwapHandlers(selection: Selection): LocalSwapHandlers | undefined {
  return (globalThis as LocalSwapHost).__smirk_local_swaps__?.(selection);
}
