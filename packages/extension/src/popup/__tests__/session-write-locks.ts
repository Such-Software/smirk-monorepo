/** Scoped Web Locks host for session writers, wallet creation and legacy sweeps. */
import { installFixtureWebLocks } from './web-locks';

export function installSessionWriteLocks(): () => Promise<void> {
  return installFixtureWebLocks().restore;
}
