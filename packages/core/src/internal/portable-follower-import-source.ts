import type { NativeFollowerBackupSource } from '../swaps/basicswap/follower-backup';
import { followerBackupFail } from '../swaps/basicswap/follower-backup';

/** A reviewed fixed-source build may replace this closed selector. */
export const portableFollowerImportSource: Readonly<NativeFollowerBackupSource> | null = null;

export function currentPortableFollowerImportSource(): Readonly<NativeFollowerBackupSource> {
  if (portableFollowerImportSource === null) return followerBackupFail('portable_source_closed');
  return portableFollowerImportSource;
}
