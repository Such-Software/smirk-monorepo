/** The mounted Desktop wallet owns navigation, including any funded swap window. */
export type LinkedSwapDestination = 'all' | 'peer';
type OpenSwaps = (destination: LinkedSwapDestination, assertCurrent: () => void) => Promise<boolean>;
let openSwaps: OpenSwaps | undefined;

export function registerLinkedSwapNavigation(open: OpenSwaps): () => void {
  openSwaps = open;
  return () => { if (openSwaps === open) openSwaps = undefined; };
}

export async function openLinkedSwaps(destination: LinkedSwapDestination, assertCurrent: () => void): Promise<boolean> {
  return openSwaps ? openSwaps(destination, assertCurrent) : false;
}
