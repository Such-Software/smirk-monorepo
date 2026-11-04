/** Fixed build-selected ciphertext adapter, never an application capability. */
declare module '@smirk/internal/ready-backup-file-platform' {
  export const READY_BACKUP_FILE_PLATFORM: 'browser' | 'desktop';
  export function beginReadyBackupPlatformFile(archive: Uint8Array, signal: AbortSignal): object;
  export function saveReadyBackupPlatformFile(handle: object): Uint8Array | undefined | Promise<Uint8Array | undefined>;
  export function reopenReadyBackupPlatformFile(handle: object): Promise<Uint8Array>;
  export function closeReadyBackupPlatformFile(handle: object): Promise<void>;
}
