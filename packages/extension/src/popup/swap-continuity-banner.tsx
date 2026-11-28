/** Brings a running swap forward, or offers to resume an unfinished one. Presentation only. */
import { Button } from '@smirk/ui';
export interface SwapContinuityBannerProps {
  /** A live swap runs in another tab or window. */
  readonly onViewActive?: (() => void) | undefined;
  /** An unfinished swap of this wallet, after a lock or a browser restart. */
  readonly resume?: Readonly<{ fundsMayHaveLeft: boolean; onResume: () => void }> | null | undefined;
}
export function SwapContinuityBanner(props: SwapContinuityBannerProps) {
  if (props.onViewActive) return <div data-testid="swap-continuity" data-state="active" role="status" class="native-swap-card" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
    <p style={{ margin: 0 }}>A swap is running in its own window.</p>
    <Button testid="native-view-active-swap" onClick={props.onViewActive}>View active swap</Button>
  </div>;
  if (props.resume) return <div data-testid="swap-continuity" data-state="resume" role="status" class="native-swap-card" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
    <p style={{ margin: 0 }}>{props.resume.fundsMayHaveLeft
      ? 'You have an unfinished swap. Your coin may be locked in it. Resume it with your recovery file; the wallet checks the chain again before offering any payment.'
      : 'You have an unfinished swap. Resume it with your recovery file; the wallet checks the chain again before offering any payment.'}</p>
    <Button testid="native-resume-swap" onClick={props.resume.onResume}>Resume swap</Button>
  </div>;
  return null;
}
