import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { writeNativeSettlementBackupFile, NativeBackupFileRefusal, MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from '../lib/native-settlement-backup-file';

function fixture(t: TestContext) {
  const directory = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'smirk-backup-file-'));
  fs.chmodSync(directory, 0o700);
  const path = join(directory, 'case.smirk-swap-backup');
  // Inert public bytes, not a wallet archive or credential.
  const bytes = Uint8Array.from({ length: 257 }, (_, i) => i % 251);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, path, bytes };
}
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function refused(work: () => unknown, cause: string, cleanupFailed?: boolean, errno?: string) {
  assert.throws(work, error => error instanceof NativeBackupFileRefusal && error.cause === cause
    && !error.message.includes('PRIVATE_CANARY') && (cleanupFailed === undefined || error.cleanupFailed === cleanupFailed)
    && (errno === undefined || error.errno === errno));
}
function trackedOpens(t: TestContext) {
  const descriptors: number[] = [];
  const original = fs.openSync;
  t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    const fd = original(...args); descriptors.push(fd); return fd;
  });
  return () => { for (const fd of descriptors) assert.throws(() => fs.fstatSync(fd), { code: 'EBADF' }); };
}

test('new private file is flushed and independently read back without recovery authority', t => {
  const f = fixture(t), closed = trackedOpens(t);
  const result = writeNativeSettlementBackupFile(f.path, f.bytes);
  assert.equal(result.sha256, hash(f.bytes));
  assert.equal(result.bytes, f.bytes.length);
  assert.equal(result.fileReadbackConfirmed, true);
  assert.equal(result.restored, false);
  assert.equal(result.financialAuthority, false);
  assert.deepEqual(fs.readFileSync(f.path), Buffer.from(f.bytes));
  assert.equal(fs.statSync(f.path).mode & 0o777, 0o600);
  assert.equal(String(fs.statSync(f.path, { bigint: true }).ino), result.file.inode);
  closed();
  refused(() => writeNativeSettlementBackupFile(f.path, new Uint8Array([9])), 'destination_exists');
  assert.deepEqual(fs.readFileSync(f.path), Buffer.from(f.bytes));
});

test('archive bounds, shared backing memory and invalid destinations refuse before file creation', t => {
  const f = fixture(t);
  for (const bytes of [new Uint8Array(), new Uint8Array(MAX_NATIVE_SETTLEMENT_BACKUP_BYTES + 1),
    new Uint8Array(new SharedArrayBuffer(16))]) refused(() => writeNativeSettlementBackupFile(f.path, bytes), 'invalid_archive');
  for (const path of ['relative.smirk-swap-backup', join(f.directory, 'wrong.bin'),
    f.directory + '/child/../case.smirk-swap-backup']) refused(() => writeNativeSettlementBackupFile(path, f.bytes), 'invalid_destination');
  assert.equal(fs.existsSync(f.path), false);
});

test('a caller buffer mutation after admission cannot change the file snapshot', t => {
  const f = fixture(t), expected = f.bytes.slice(), original = fs.openSync;
  t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    f.bytes.fill(99); return original(...args);
  });
  const result = writeNativeSettlementBackupFile(f.path, f.bytes);
  assert.equal(result.sha256, hash(expected));
  assert.deepEqual(fs.readFileSync(f.path), Buffer.from(expected));
  assert.notDeepEqual(f.bytes, expected);
});

test('symlinked parent and existing leaf refuse without changing their targets', t => {
  const f = fixture(t), alias = f.directory + '-alias';
  fs.symlinkSync(f.directory, alias, 'dir');
  t.after(() => fs.unlinkSync(alias));
  refused(() => writeNativeSettlementBackupFile(join(alias, 'case.smirk-swap-backup'), f.bytes), 'invalid_destination');
  const target = join(f.directory, 'retained.bin');
  fs.writeFileSync(target, f.bytes, { mode: 0o600 });
  fs.symlinkSync(target, f.path);
  refused(() => writeNativeSettlementBackupFile(f.path, new Uint8Array([9])), 'destination_exists');
  assert.equal(fs.lstatSync(f.path).isSymbolicLink(), true);
  assert.deepEqual(fs.readFileSync(target), Buffer.from(f.bytes));
});

test('a nonprivate parent refuses before opening a destination', t => {
  const f = fixture(t);
  fs.chmodSync(f.directory, 0o755);
  refused(() => writeNativeSettlementBackupFile(f.path, f.bytes), 'parent_not_private');
  assert.equal(fs.existsSync(f.path), false);
});

test('short writes and reads complete the exact archive', t => {
  const f = fixture(t), write = fs.writeSync, read = fs.readSync;
  t.mock.method(fs, 'writeSync', (fd: number, bytes: Uint8Array, offset: number, length: number, position: number) =>
    write(fd, bytes, offset, Math.min(length, 7), position));
  t.mock.method(fs, 'readSync', (fd: number, bytes: Uint8Array, offset: number, length: number, position: number) =>
    read(fd, bytes, offset, Math.min(length, 3), position));
  assert.equal(writeNativeSettlementBackupFile(f.path, f.bytes).sha256, hash(f.bytes));
});

test('zero write progress retains its new uncertain file and closes all descriptors', t => {
  const f = fixture(t), closed = trackedOpens(t);
  t.mock.method(fs, 'writeSync', () => 0);
  refused(() => writeNativeSettlementBackupFile(f.path, f.bytes), 'write_progress');
  assert.equal(fs.existsSync(f.path), true);
  assert.equal(fs.statSync(f.path).size, 0);
  closed();
});

for (const kind of ['file', 'directory'] as const) {
  test(kind + ' fsync failure preserves its actual cause, closes descriptors and retains the file', t => {
    const f = fixture(t), closed = trackedOpens(t), sync = fs.fsyncSync;
    t.mock.method(fs, 'fsyncSync', (fd: number) => {
      if (fs.fstatSync(fd).isDirectory() === (kind === 'directory')) throw Object.assign(new Error('PRIVATE_CANARY'), { code: 'EIO' });
      return sync(fd);
    });
    refused(() => writeNativeSettlementBackupFile(f.path, f.bytes), kind === 'file' ? 'file_sync' : 'directory_sync', false, 'EIO');
    assert.equal(fs.existsSync(f.path), true);
    closed();
  });
}

test('close failure cannot return success and remaining descriptors still close', t => {
  const f = fixture(t), closed = trackedOpens(t), close = fs.closeSync;
  let injected = false;
  t.mock.method(fs, 'closeSync', (fd: number) => {
    close(fd);
    if (!injected) { injected = true; throw Object.assign(new Error('PRIVATE_CANARY'), { code: 'EIO' }); }
  });
  refused(() => writeNativeSettlementBackupFile(f.path, f.bytes), 'descriptor_close', true, 'EIO');
  assert.equal(fs.existsSync(f.path), true);
  closed();
});

test('same-inode readback mutation refuses instead of repairing the retained file', t => {
  const f = fixture(t), open = fs.openSync;
  let changed = false;
  t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    if (!changed && args[0] === f.path && args[1] === (fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)) {
      changed = true;
      fs.writeFileSync(f.path, new Uint8Array(f.bytes.length).fill(9), { flag: 'r+' });
    }
    return open(...args);
  });
  refused(() => writeNativeSettlementBackupFile(f.path, f.bytes), 'readback_mismatch');
  assert.deepEqual(fs.readFileSync(f.path), Buffer.alloc(f.bytes.length, 9));
});

test('replacement inode on fresh readback refuses and preserves both files', t => {
  const f = fixture(t), open = fs.openSync;
  let changed = false;
  t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    if (!changed && args[0] === f.path && args[1] === (fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)) {
      changed = true;
      fs.renameSync(f.path, f.path + '.original');
      fs.writeFileSync(f.path, f.bytes, { mode: 0o600 });
    }
    return open(...args);
  });
  refused(() => writeNativeSettlementBackupFile(f.path, f.bytes), 'file_identity');
  assert.equal(fs.existsSync(f.path + '.original'), true);
  assert.equal(fs.existsSync(f.path), true);
});

test('premature read EOF retains the file and cannot produce a readback receipt', t => {
  const f = fixture(t), closed = trackedOpens(t);
  t.mock.method(fs, 'readSync', () => 0);
  refused(() => writeNativeSettlementBackupFile(f.path, f.bytes), 'read_progress');
  assert.equal(fs.existsSync(f.path), true);
  closed();
});

for (const code of ['EMFILE', 'PRIVATE_CANARY']) {
  test('OS errno diagnostics preserve known names and withhold arbitrary payloads: ' + (code === 'EMFILE' ? 'known' : 'unknown'), t => {
    const f = fixture(t), closed = trackedOpens(t), open = fs.openSync;
    t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
      if (args[0] === f.path) throw Object.assign(new Error('PRIVATE_CANARY'), { code });
      return open(...args);
    });
    assert.throws(() => writeNativeSettlementBackupFile(f.path, f.bytes), error =>
      error instanceof NativeBackupFileRefusal && error.cause === 'file_create'
      && error.errno === (code === 'EMFILE' ? 'EMFILE' : undefined) && !error.message.includes('PRIVATE_CANARY'));
    assert.equal(fs.existsSync(f.path), false);
    closed();
  });
}
