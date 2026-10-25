/** Fixed browser bridge to the sole compiled Core file owner. No wallet/readiness state. */
import { beginBrowserReadyBackupFile, downloadBrowserReadyBackupFile, reopenBrowserReadyBackupFile,
  consumeBrowserReadyBackupReadback, closeBrowserReadyBackupFile, type BrowserReadyBackupFile } from '../../../core/dist/swaps/basicswap/settlement-backup-file.js';
export const READY_BACKUP_FILE_PLATFORM = 'browser' as const;
const handles = new WeakMap<object, BrowserReadyBackupFile>();
function file(handle: object): BrowserReadyBackupFile {
  const value = handles.get(handle); if (!value) throw new Error('Browser backup platform reference refused.'); return value;
}
export function beginReadyBackupPlatformFile(archive: Uint8Array, signal: AbortSignal): object {
  const handle = Object.freeze({}); handles.set(handle, beginBrowserReadyBackupFile(archive, signal)); return handle;
}
export function saveReadyBackupPlatformFile(handle: object): undefined { downloadBrowserReadyBackupFile(file(handle)); return undefined; }
export async function reopenReadyBackupPlatformFile(handle: object): Promise<Uint8Array> {
  const ref = file(handle), proof = await reopenBrowserReadyBackupFile(ref); return consumeBrowserReadyBackupReadback(ref, proof);
}
export function closeReadyBackupPlatformFile(handle: object): Promise<void> { return closeBrowserReadyBackupFile(file(handle)); }
