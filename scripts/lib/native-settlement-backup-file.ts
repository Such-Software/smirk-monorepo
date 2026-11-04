/** Private file persistence only. A readback receipt grants no recovery or funding authority. */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { constants as osConstants } from 'node:os';
import { basename, dirname, isAbsolute, normalize } from 'node:path';

import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from '../../packages/core/src/swaps/basicswap/settlement-backup-format';
export { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from '../../packages/core/src/swaps/basicswap/settlement-backup-format';
const CHUNK_BYTES = 1024 * 1024;
const MAX_IO_CALLS = 65536;
type Cause = 'unsupported_platform' | 'invalid_archive' | 'invalid_destination'
  | 'parent_open' | 'parent_not_private' | 'parent_changed' | 'destination_exists'
  | 'file_create' | 'file_identity' | 'file_write' | 'write_progress'
  | 'file_sync' | 'directory_sync' | 'file_read' | 'read_progress'
  | 'readback_mismatch' | 'descriptor_close';
const ERRNOS = new Set(Object.keys(osConstants.errno));

export class NativeBackupFileRefusal extends Error {
  constructor(readonly cause: Cause, readonly errno?: string, readonly cleanupFailed = false) {
    super('Native backup file refused: ' + cause + (errno ? ' (' + errno + ')' : '') +
      (cleanupFailed ? '; descriptor cleanup failed.' : '.'));
  }
}
function refusal(error: unknown, cause: Cause): NativeBackupFileRefusal {
  if (error instanceof NativeBackupFileRefusal) return error;
  let errno: string | undefined;
  try {
    const value = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
    if (typeof value === 'string' && ERRNOS.has(value)) errno = value;
  } catch { /* Arbitrary error payloads do not become diagnostics. */ }
  return new NativeBackupFileRefusal(cause === 'file_create' && errno === 'EEXIST' ? 'destination_exists' : cause, errno);
}
function perform<T>(cause: Cause, operation: () => T): T {
  try { return operation(); } catch (error) { throw refusal(error, cause); }
}
const fail = (cause: Cause): never => { throw new NativeBackupFileRefusal(cause); };
type Identity = Readonly<{ device: string; inode: string }>;
const identity = (value: fs.BigIntStats): Identity => Object.freeze({ device: value.dev.toString(), inode: value.ino.toString() });
const same = (a: fs.BigIntStats, b: fs.BigIntStats): boolean => a.dev === b.dev && a.ino === b.ino;
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export interface NativeBackupFileReadback {
  readonly schema: 1;
  readonly kind: 'native-settlement-backup-file-readback';
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly parent: Identity;
  readonly file: Identity;
  readonly fileReadbackConfirmed: true;
  readonly restored: false;
  readonly financialAuthority: false;
}

/** Existing private parent, new file only. Failures retain the destination for reconciliation.
 * This synchronous primitive proves the cooperative filesystem sequence, not physical-media
 * survival, hostile same-UID exclusion, snapshot freshness or an isolated recovery result.
 * Byte and call limits do not bound elapsed I/O; the operator must supervise this process.
 */
export function writeNativeSettlementBackupFile(destination: string, archive: Uint8Array): NativeBackupFileReadback {
  const currentUid = process.getuid;
  if (!['linux', 'darwin'].includes(process.platform) || typeof currentUid !== 'function'
    || !Number.isInteger(fs.constants.O_NOFOLLOW) || fs.constants.O_NOFOLLOW <= 0
    || !Number.isInteger(fs.constants.O_DIRECTORY) || fs.constants.O_DIRECTORY <= 0
    || !Number.isInteger(fs.constants.O_NONBLOCK) || fs.constants.O_NONBLOCK <= 0) fail('unsupported_platform');

  if (typeof destination !== 'string' || destination.length > 4096 || destination.includes('\0')
      || !isAbsolute(destination) || normalize(destination) !== destination
      || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.smirk-swap-backup$/.test(basename(destination))) fail('invalid_destination');

  let owned: Buffer;
  try {
    const typed = Object.getPrototypeOf(Uint8Array.prototype);
    const length = Object.getOwnPropertyDescriptor(typed, 'byteLength')!.get!.call(archive) as number;
    const backing = Object.getOwnPropertyDescriptor(typed, 'buffer')!.get!.call(archive) as ArrayBufferLike;
    if (!(archive instanceof Uint8Array) || !(backing instanceof ArrayBuffer)
      || length < 1 || length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) fail('invalid_archive');
    owned = Buffer.alloc(length);
    Uint8Array.prototype.set.call(owned, archive);
  } catch (error) { throw refusal(error, 'invalid_archive'); }
  let chunk: Buffer | undefined;
  const descriptors = new Set<number>();
  let failure: NativeBackupFileRefusal | undefined;
  let receipt: NativeBackupFileReadback | undefined;
  const close = (fd: number) => {
    // A failed close has uncertain descriptor state. Never retry a reused number.
    descriptors.delete(fd);
    try { fs.closeSync(fd); }
    catch (error) { const stopped = refusal(error, 'descriptor_close'); throw new NativeBackupFileRefusal(stopped.cause, stopped.errno, true); }
  };
  try {
    const parentPath = dirname(destination), uid = BigInt(currentUid!());
    if (perform('parent_open', () => fs.realpathSync(parentPath)) !== parentPath) fail('invalid_destination');
    const parentFd = perform('parent_open', () => fs.openSync(parentPath,
      fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK));
    descriptors.add(parentFd);
    const parent = perform('parent_open', () => fs.fstatSync(parentFd, { bigint: true }));
    if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o7777n) !== 0o700n) fail('parent_not_private');
    const checkParent = () => {
      const current = perform('parent_changed', () => fs.lstatSync(parentPath, { bigint: true }));
      const held = perform('parent_changed', () => fs.fstatSync(parentFd, { bigint: true }));
      if (!current.isDirectory() || !same(current, parent) || !same(held, parent)
        || current.uid !== uid || (current.mode & 0o7777n) !== 0o700n
        || perform('parent_changed', () => fs.realpathSync(parentPath)) !== parentPath) fail('parent_changed');
    };
    checkParent();
    const writer = perform('file_create', () => fs.openSync(destination,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600));
    descriptors.add(writer);
    const file = perform('file_identity', () => fs.fstatSync(writer, { bigint: true }));
    const checkFile = (value: fs.BigIntStats, size: number) => {
      if (!value.isFile() || !same(value, file) || value.uid !== uid || value.nlink !== 1n
        || (value.mode & 0o7777n) !== 0o600n || value.size !== BigInt(size)) fail('file_identity');
    };
    checkFile(file, 0);
    const digest = sha256(owned);
    let position = 0, calls = 0;
    while (position < owned.length) {
      if (++calls > MAX_IO_CALLS) fail('write_progress');
      const requested = Math.min(CHUNK_BYTES, owned.length - position);
      const written = perform('file_write', () => fs.writeSync(writer, owned, position, requested, position));
      if (!Number.isSafeInteger(written) || written <= 0 || written > requested) fail('write_progress');
      position += written;
    }
    perform('file_sync', () => fs.fsyncSync(writer));
    checkFile(perform('file_identity', () => fs.fstatSync(writer, { bigint: true })), owned.length);
    close(writer);
    perform('directory_sync', () => fs.fsyncSync(parentFd));
    checkParent();
    const reader = perform('file_read', () => fs.openSync(destination,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK));
    descriptors.add(reader);
    checkFile(perform('file_identity', () => fs.fstatSync(reader, { bigint: true })), owned.length);
    chunk = Buffer.alloc(Math.min(CHUNK_BYTES, owned.length));
    const observed = createHash('sha256');
    position = 0; calls = 0;
    while (position < owned.length) {
      if (++calls > MAX_IO_CALLS) fail('read_progress');
      const requested = Math.min(chunk.length, owned.length - position);
      const count = perform('file_read', () => fs.readSync(reader, chunk!, 0, requested, position));
      if (!Number.isSafeInteger(count) || count <= 0 || count > requested) fail('read_progress');
      observed.update(chunk.subarray(0, count)); position += count;
    }
    const eof = perform('file_read', () => fs.readSync(reader, chunk!, 0, 1, position));
    if (eof !== 0 || observed.digest('hex') !== digest) fail('readback_mismatch');
    checkFile(perform('file_identity', () => fs.fstatSync(reader, { bigint: true })), owned.length);
    checkFile(perform('file_identity', () => fs.lstatSync(destination, { bigint: true })), owned.length);
    checkParent();
    close(reader);
    receipt = Object.freeze({ schema: 1, kind: 'native-settlement-backup-file-readback', path: destination,
      bytes: owned.length, sha256: digest, parent: identity(parent), file: identity(file),
      fileReadbackConfirmed: true, restored: false, financialAuthority: false });
  } catch (error) { failure = refusal(error, 'file_write'); }
  finally {
    let cleanupFailed = false;
    for (const fd of descriptors) {
      try { close(fd); } catch (error) { cleanupFailed = true; failure ??= refusal(error, 'descriptor_close'); }
    }
    if (cleanupFailed && failure) failure = new NativeBackupFileRefusal(failure.cause, failure.errno, true);
    chunk?.fill(0); owned.fill(0);
  }
  if (failure) throw failure;
  return receipt ?? fail('file_write');
}
