/**
 * Blur and visibility policy for live swap sessions.
 * 'suspend' (default): blur pauses the session. 'persist': the persistent swap window and desktop keep it running across blur.
 * Lock, idle auto-lock and close still end the session either way.
 */
let policy: 'suspend' | 'persist' = 'suspend';
export function setSwapFocusPolicy(next: 'suspend' | 'persist'): void { policy = next; }
export function swapSuspendsOnBlur(): boolean { return policy === 'suspend'; }
