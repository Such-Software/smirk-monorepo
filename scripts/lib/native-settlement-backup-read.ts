/** Fresh ciphertext read only. File comparisons grant no recovery or funding authority. */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { constants as osConstants } from 'node:os';
import { basename, dirname, isAbsolute, normalize } from 'node:path';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES, type NativeBackupFileReadback } from './native-settlement-backup-file';

const CHUNK_BYTES = 1024 * 1024;
const MAX_IO_CALLS = 65536;
const ERRNOS = new Set(Object.keys(osConstants.errno));
type Cause = 'invalid_receipt' | 'unsupported_platform' | 'parent_open' | 'parent_not_private'
  | 'parent_changed' | 'file_open' | 'file_identity' | 'file_read' | 'read_progress'
  | 'readback_mismatch' | 'descriptor_close';
export class NativeBackupReadRefusal extends Error {
  constructor(readonly cause: Cause, readonly errno?: string, readonly cleanupFailed = false) {
    super('Native backup read refused: ' + cause + (errno ? ' (' + errno + ')' : '')
      + (cleanupFailed ? '; descriptor cleanup failed.' : '.'));
  }
}
const fail = (cause: Cause): never => { throw new NativeBackupReadRefusal(cause); };
function refusal(error: unknown, cause: Cause): NativeBackupReadRefusal {
  if (error instanceof NativeBackupReadRefusal) return error;
  let errno: string | undefined;
  try {
    const value = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
    if (typeof value === 'string' && ERRNOS.has(value)) errno = value;
  } catch { /* Arbitrary error payloads do not become diagnostics. */ }
  return new NativeBackupReadRefusal(cause, errno);
}
function perform<T>(cause: Cause, work: () => T): T {
  try { return work(); } catch (error) { throw refusal(error, cause); }
}
function fields(value: unknown, names: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return fail('invalid_receipt');
  const props = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== names.length || names.some(name => !props[name] || !('value' in props[name]!)))
    return fail('invalid_receipt');
  return Object.fromEntries(names.map(name => [name, props[name]!.value]));
}
/** Copy closed data before filesystem access. A caller-supplied receipt is never authentication. */
function admit(input: NativeBackupFileReadback): NativeBackupFileReadback {
  try {
    const value = fields(input, ['schema', 'kind', 'path', 'bytes', 'sha256', 'parent', 'file',
      'fileReadbackConfirmed', 'restored', 'financialAuthority']);
    if (value.schema !== 1 || value.kind !== 'native-settlement-backup-file-readback'
      || value.fileReadbackConfirmed !== true || value.restored !== false || value.financialAuthority !== false
      || typeof value.path !== 'string' || value.path.length > 4096 || value.path.includes('\0')
      || !isAbsolute(value.path) || normalize(value.path) !== value.path
      || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.smirk-swap-backup$/.test(basename(value.path))
      || !Number.isSafeInteger(value.bytes) || (value.bytes as number) < 1 || (value.bytes as number) > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES
      || typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.sha256)) return fail('invalid_receipt');
    const identity = (input: unknown) => {
      const row = fields(input, ['device', 'inode']);
      for (const key of ['device', 'inode']) if (typeof row[key] !== 'string' || !/^(0|[1-9][0-9]{0,39})$/.test(row[key] as string))
        return fail('invalid_receipt');
      return Object.freeze({ device: row.device as string, inode: row.inode as string });
    };
    return Object.freeze({ schema: 1, kind: 'native-settlement-backup-file-readback', path: value.path,
      bytes: value.bytes as number, sha256: value.sha256, parent: identity(value.parent), file: identity(value.file),
      fileReadbackConfirmed: true, restored: false, financialAuthority: false });
  } catch (error) { throw refusal(error, 'invalid_receipt'); }
}
export interface NativeBackupFileRead {
  /** Owned ciphertext; the caller retires this buffer after the fixed recovery operation. */
  readonly archive: Uint8Array;
  readonly readback: NativeBackupFileReadback;
}

/** Never writes, deletes or repairs the retained file. Byte/call bounds do not bound elapsed
 * filesystem I/O; the later recovery driver must supervise its own process. This does not
 * exclude a hostile same-UID writer, establish archive authenticity or prove recovery.
 */
export function readNativeSettlementBackupFile(input: NativeBackupFileReadback): NativeBackupFileRead {
  const expected = admit(input), currentUid = process.getuid;
  if (!['linux', 'darwin'].includes(process.platform) || typeof currentUid !== 'function'
    || ![fs.constants.O_NOFOLLOW, fs.constants.O_DIRECTORY, fs.constants.O_NONBLOCK]
      .every(value => Number.isInteger(value) && value > 0)) return fail('unsupported_platform');
  const descriptors = new Set<number>();
  let owned: Uint8Array | undefined, failure: NativeBackupReadRefusal | undefined;
  const close = (fd: number) => {
    descriptors.delete(fd);
    try { fs.closeSync(fd); }
    catch (error) { const stopped = refusal(error, 'descriptor_close'); throw new NativeBackupReadRefusal(stopped.cause, stopped.errno, true); }
  };
  try {
    const parentPath = dirname(expected.path), uid = BigInt(currentUid!());
    if (perform('parent_open', () => fs.realpathSync(parentPath)) !== parentPath) fail('parent_changed');
    const parentFd = perform('parent_open', () => fs.openSync(parentPath,
      fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK));
    descriptors.add(parentFd);
    const same = (value: fs.BigIntStats, id: NativeBackupFileReadback['file']) => value.dev.toString() === id.device && value.ino.toString() === id.inode;
    const checkParent = () => {
      const held = perform('parent_changed', () => fs.fstatSync(parentFd, { bigint: true }));
      const path = perform('parent_changed', () => fs.lstatSync(parentPath, { bigint: true }));
      if (!held.isDirectory() || !path.isDirectory() || !same(held, expected.parent) || !same(path, expected.parent)
        || perform('parent_changed', () => fs.realpathSync(parentPath)) !== parentPath) fail('parent_changed');
      if (held.uid !== uid || path.uid !== uid || (held.mode & 0o7777n) !== 0o700n || (path.mode & 0o7777n) !== 0o700n)
        fail('parent_not_private');
    };
    checkParent();
    const reader = perform('file_open', () => fs.openSync(expected.path,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK));
    descriptors.add(reader);
    const checkFile = (value: fs.BigIntStats) => {
      if (!value.isFile() || !same(value, expected.file) || value.uid !== uid || value.nlink !== 1n
        || (value.mode & 0o7777n) !== 0o600n || value.size !== BigInt(expected.bytes)) fail('file_identity');
    };
    checkFile(perform('file_identity', () => fs.fstatSync(reader, { bigint: true })));
    owned = new Uint8Array(expected.bytes);
    let position = 0, calls = 0;
    while (position < owned.length) {
      if (++calls > MAX_IO_CALLS) fail('read_progress');
      const requested = Math.min(CHUNK_BYTES, owned.length - position);
      const count = perform('file_read', () => fs.readSync(reader, owned!, position, requested, position));
      if (!Number.isSafeInteger(count) || count <= 0 || count > requested) fail('read_progress');
      position += count;
    }
    const eof = new Uint8Array(1);
    if (perform('file_read', () => fs.readSync(reader, eof, 0, 1, position)) !== 0
      || createHash('sha256').update(owned).digest('hex') !== expected.sha256) fail('readback_mismatch');
    checkFile(perform('file_identity', () => fs.fstatSync(reader, { bigint: true })));
    checkFile(perform('file_identity', () => fs.lstatSync(expected.path, { bigint: true })));
    checkParent();
  } catch (error) { failure = refusal(error, 'file_read'); }
  finally {
    let cleanupFailed = false;
    for (const fd of descriptors) {
      try { close(fd); } catch (error) { cleanupFailed = true; failure ??= refusal(error, 'descriptor_close'); }
    }
    if (cleanupFailed && failure) failure = new NativeBackupReadRefusal(failure.cause, failure.errno, true);
    if (failure) owned?.fill(0);
  }
  if (failure) throw failure;
  if (!owned) return fail('file_read');
  return Object.freeze({ archive: owned, readback: expected });
}
