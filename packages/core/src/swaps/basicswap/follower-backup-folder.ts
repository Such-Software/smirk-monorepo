// A folder grant belongs to one in-memory swap owner. File selection stays in this module.
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from './settlement-backup-format';

export interface FollowerBackupFolder { readonly type: 'follower-backup-folder' }
const directories = new WeakMap<FollowerBackupFolder, FileSystemDirectoryHandle>();
type PickerWindow = Window & { showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle> };

export function supportsFollowerBackupFolder(): boolean {
  return typeof window !== 'undefined' && window.location?.protocol === 'chrome-extension:'
    && typeof (window as PickerWindow).showDirectoryPicker === 'function';
}

export async function chooseFollowerBackupFolder(): Promise<FollowerBackupFolder> {
  if (!supportsFollowerBackupFolder() || navigator.userActivation?.isActive !== true) throw Error('Choose a recovery folder from the swap window.');
  const directory = await (window as PickerWindow).showDirectoryPicker!({ mode: 'readwrite' });
  const grant = Object.freeze({ type: 'follower-backup-folder' as const });
  directories.set(grant, directory);
  return grant;
}

export async function writeFollowerBackupFolder(folder: FollowerBackupFolder, archive: Uint8Array, signal: AbortSignal): Promise<Uint8Array> {
  const directory = directories.get(folder);
  if (!directory || !archive.length || archive.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) throw Error('Recovery folder or archive is unavailable.');
  signal.throwIfAborted();
  const stamp = new Date().toISOString().replaceAll(':', '-');
  const name = `smirk-swap-${stamp}-${crypto.randomUUID()}.smkr`;
  // Always create a new generation. Refuse an existing name even on an improbable UUID collision.
  try {
    await directory.getFileHandle(name);
    throw Error('Recovery file already exists.');
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'NotFoundError') throw error;
  }
  signal.throwIfAborted();
  const handle = await directory.getFileHandle(name, { create: true });
  signal.throwIfAborted();
  const stream = await handle.createWritable();
  try {
    signal.throwIfAborted();
    await stream.write(new Blob([archive.slice().buffer]));
    signal.throwIfAborted();
    await stream.close();
  } catch (error) {
    await stream.abort().catch(() => {});
    throw error;
  }
  signal.throwIfAborted();
  const file = await handle.getFile();
  if (file.size !== archive.length) throw Error('Recovery file size changed.');
  const readback = new Uint8Array(await file.arrayBuffer());
  try {
    signal.throwIfAborted();
    if (readback.length !== archive.length || !readback.every((byte, index) => byte === archive[index])) throw Error('Recovery file contents changed.');
    return readback;
  } catch (error) { readback.fill(0); throw error; }
}
