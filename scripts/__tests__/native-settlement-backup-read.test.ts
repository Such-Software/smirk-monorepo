import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { writeNativeSettlementBackupFile, MAX_NATIVE_SETTLEMENT_BACKUP_BYTES, type NativeBackupFileReadback } from '../lib/native-settlement-backup-file';
import { readNativeSettlementBackupFile, NativeBackupReadRefusal } from '../lib/native-settlement-backup-read';

function fixture(t: TestContext) {
  const directory = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'smirk-backup-read-'));
  fs.chmodSync(directory, 0o700);
  const path = join(directory, 'case.smirk-swap-backup');
  // Inert public bytes, never an actual wallet archive.
  const bytes = Uint8Array.from({ length: 257 }, (_, i) => i % 251);
  const receipt = writeNativeSettlementBackupFile(path, bytes);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, path, bytes, receipt };
}
function refused(work: () => unknown, cause: string, cleanupFailed?: boolean, errno?: string) {
  assert.throws(work, error => error instanceof NativeBackupReadRefusal && error.cause === cause
    && !error.message.includes('PRIVATE_CANARY') && (cleanupFailed === undefined || error.cleanupFailed === cleanupFailed)
    && (errno === undefined || error.errno === errno));
}
function trackedOpens(t: TestContext) {
  const descriptors: number[] = [], original = fs.openSync;
  t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    const flags = args[1] as number;
    assert.equal(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC), 0);
    const fd = original(...args); descriptors.push(fd); return fd;
  });
  return () => { for (const fd of descriptors) assert.throws(() => fs.fstatSync(fd), { code: 'EBADF' }); };
}

test('fresh readonly reads independently compare retained identity and return owned ciphertext', t => {
  const f = fixture(t), closed = trackedOpens(t);
  const first = readNativeSettlementBackupFile(f.receipt);
  assert.deepEqual(first.archive, f.bytes);
  assert.deepEqual(first.readback, f.receipt);
  assert.equal(first.readback.restored, false);
  assert.equal(first.readback.financialAuthority, false);
  first.archive.fill(9);
  const next = readNativeSettlementBackupFile(f.receipt);
  assert.deepEqual(next.archive, f.bytes);
  assert.notEqual(first.archive.buffer, next.archive.buffer);
  assert.deepEqual(fs.readFileSync(f.path), Buffer.from(f.bytes));
  closed();
});

test('malformed, accessor, oversized and authority-bearing receipts refuse before filesystem access', t => {
  const f = fixture(t);
  t.mock.method(fs, 'openSync', () => { assert.fail('Malformed input accessed the filesystem.'); });
  let getterCalled = false;
  const accessor = { ...f.receipt };
  Object.defineProperty(accessor, 'sha256', { get() { getterCalled = true; return f.receipt.sha256; } });
  for (const value of [null, [], accessor, { ...f.receipt, bytes: 0 }, { ...f.receipt, bytes: MAX_NATIVE_SETTLEMENT_BACKUP_BYTES + 1 },
    { ...f.receipt, sha256: 'bad' }, { ...f.receipt, restored: true }, { ...f.receipt, financialAuthority: true },
    { ...f.receipt, extra: true }, { ...f.receipt, parent: { ...f.receipt.parent, inode: '01' } },
    { ...f.receipt, path: f.directory + '/child/../case.smirk-swap-backup' }])
    refused(() => readNativeSettlementBackupFile(value as NativeBackupFileReadback), 'invalid_receipt');
  assert.equal(getterCalled, false);
});

test('receipt mutation after admission cannot replace the copied comparison', t => {
  const f = fixture(t), input = structuredClone(f.receipt), open = fs.openSync;
  t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    Object.assign(input, { sha256: '0'.repeat(64), path: '/PRIVATE_CANARY.smirk-swap-backup' });
    Object.assign(input.file, { inode: '0' });
    return open(...args);
  });
  assert.deepEqual(readNativeSettlementBackupFile(input).archive, f.bytes);
});

test('short reads complete the exact retained ciphertext', t => {
  const f = fixture(t), read = fs.readSync;
  t.mock.method(fs, 'readSync', (fd: number, bytes: Uint8Array, offset: number, length: number, position: number) =>
    read(fd, bytes, offset, Math.min(length, 3), position));
  assert.deepEqual(readNativeSettlementBackupFile(f.receipt).archive, f.bytes);
});

test('symlinked parent and leaf are retained and refused', t => {
  const f = fixture(t), alias = f.directory + '-alias';
  fs.symlinkSync(f.directory, alias, 'dir'); t.after(() => fs.unlinkSync(alias));
  refused(() => readNativeSettlementBackupFile({ ...f.receipt, path: join(alias, 'case.smirk-swap-backup') }), 'parent_changed');
  fs.renameSync(f.path, f.path + '.original'); fs.symlinkSync(f.path + '.original', f.path);
  refused(() => readNativeSettlementBackupFile(f.receipt), 'file_open');
  assert.equal(fs.lstatSync(f.path).isSymbolicLink(), true);
  assert.deepEqual(fs.readFileSync(f.path + '.original'), Buffer.from(f.bytes));
});

test('parent permissions and unexpected hard links refuse without repair', t => {
  const f = fixture(t);
  fs.chmodSync(f.directory, 0o750);
  refused(() => readNativeSettlementBackupFile(f.receipt), 'parent_not_private');
  assert.equal(fs.statSync(f.directory).mode & 0o777, 0o750);
  fs.chmodSync(f.directory, 0o700); fs.linkSync(f.path, f.path + '.link');
  refused(() => readNativeSettlementBackupFile(f.receipt), 'file_identity');
  assert.equal(fs.statSync(f.path).nlink, 2);
});

for (const kind of ['permissions', 'size', 'inode'] as const) {
  test('retained leaf ' + kind + ' mismatch refuses and closes descriptors', t => {
    const f = fixture(t);
    if (kind === 'permissions') fs.chmodSync(f.path, 0o640);
    else if (kind === 'size') fs.appendFileSync(f.path, new Uint8Array([1]));
    else { fs.renameSync(f.path, f.path + '.original'); fs.writeFileSync(f.path, f.bytes, { mode: 0o600 }); }
    const closed = trackedOpens(t);
    refused(() => readNativeSettlementBackupFile(f.receipt), 'file_identity');
    assert.equal(fs.existsSync(f.path), true); closed();
  });
}

test('foreign file ownership refuses before ciphertext allocation', t => {
  const f = fixture(t), stat = fs.fstatSync;
  t.mock.method(fs, 'fstatSync', (...args: Parameters<typeof fs.fstatSync>) => {
    const result = stat(...args);
    return result.isFile() ? Object.assign(Object.create(result), { uid: BigInt(process.getuid!() + 1) }) : result;
  });
  refused(() => readNativeSettlementBackupFile(f.receipt), 'file_identity');
});

test('same-inode ciphertext mismatch wipes its owned read buffer and retains the changed file', t => {
  const f = fixture(t), read = fs.readSync; let captured: Uint8Array | undefined;
  fs.writeFileSync(f.path, new Uint8Array(f.bytes.length).fill(9), { flag: 'r+' });
  t.mock.method(fs, 'readSync', (fd: number, bytes: Uint8Array, offset: number, length: number, position: number) => {
    if (bytes.length > 1) captured = bytes;
    return read(fd, bytes, offset, length, position);
  });
  refused(() => readNativeSettlementBackupFile(f.receipt), 'readback_mismatch');
  assert.ok(captured); assert.ok(captured.every(value => value === 0));
  assert.deepEqual(fs.readFileSync(f.path), Buffer.alloc(f.bytes.length, 9));
});

test('EOF and invalid read progress cannot produce a successful read', t => {
  const f = fixture(t), read = fs.readSync;
  for (const count of [0, -1, Number.NaN, f.bytes.length + 1]) {
    t.mock.method(fs, 'readSync', () => count);
    refused(() => readNativeSettlementBackupFile(f.receipt), 'read_progress');
    t.mock.restoreAll();
  }
  t.mock.method(fs, 'readSync', (fd: number, bytes: Uint8Array, offset: number, length: number, position: number) =>
    position === f.bytes.length ? 1 : read(fd, bytes, offset, length, position));
  refused(() => readNativeSettlementBackupFile(f.receipt), 'readback_mismatch');
});

test('replacement during read refuses after the held descriptor finishes and preserves both files', t => {
  const f = fixture(t), read = fs.readSync; let replaced = false;
  t.mock.method(fs, 'readSync', (fd: number, bytes: Uint8Array, offset: number, length: number, position: number) => {
    const count = read(fd, bytes, offset, length, position);
    if (!replaced) { replaced = true; fs.renameSync(f.path, f.path + '.original'); fs.writeFileSync(f.path, f.bytes, { mode: 0o600 }); }
    return count;
  });
  refused(() => readNativeSettlementBackupFile(f.receipt), 'file_identity');
  assert.equal(fs.existsSync(f.path + '.original'), true);
  assert.equal(fs.existsSync(f.path), true);
});

test('a late parent permission change refuses and leaves the retained directory unchanged', t => {
  const f = fixture(t), read = fs.readSync;
  t.mock.method(fs, 'readSync', (fd: number, bytes: Uint8Array, offset: number, length: number, position: number) => {
    const count = read(fd, bytes, offset, length, position); fs.chmodSync(f.directory, 0o750); return count;
  });
  refused(() => readNativeSettlementBackupFile(f.receipt), 'parent_not_private');
  assert.equal(fs.statSync(f.directory).mode & 0o777, 0o750);
});

test('close failure wipes an otherwise valid archive and attempts every remaining descriptor', t => {
  const f = fixture(t), close = fs.closeSync, read = fs.readSync, closed = trackedOpens(t);
  let captured: Uint8Array | undefined, injected = false;
  t.mock.method(fs, 'readSync', (fd: number, bytes: Uint8Array, offset: number, length: number, position: number) => {
    if (bytes.length > 1) captured = bytes;
    return read(fd, bytes, offset, length, position);
  });
  t.mock.method(fs, 'closeSync', (fd: number) => {
    close(fd); if (!injected) { injected = true; throw Object.assign(new Error('PRIVATE_CANARY'), { code: 'EIO' }); }
  });
  refused(() => readNativeSettlementBackupFile(f.receipt), 'descriptor_close', true, 'EIO');
  assert.ok(captured); assert.ok(captured.every(value => value === 0)); closed();
});

test('an earlier mismatch retains its cause even when descriptor cleanup also fails', t => {
  const f = fixture(t), close = fs.closeSync;
  fs.writeFileSync(f.path, new Uint8Array(f.bytes.length).fill(9), { flag: 'r+' });
  t.mock.method(fs, 'closeSync', (fd: number) => { close(fd); throw Object.assign(new Error('PRIVATE_CANARY'), { code: 'EIO' }); });
  refused(() => readNativeSettlementBackupFile(f.receipt), 'readback_mismatch', true);
});

for (const code of ['EMFILE', 'PRIVATE_CANARY']) {
  test('OS read failures retain only bounded errno diagnostics: ' + (code === 'EMFILE' ? 'known' : 'unknown'), t => {
    const f = fixture(t), closed = trackedOpens(t);
    t.mock.method(fs, 'readSync', () => { throw Object.assign(new Error('PRIVATE_CANARY'), { code }); });
    refused(() => readNativeSettlementBackupFile(f.receipt), 'file_read', false, code === 'EMFILE' ? code : undefined);
    closed();
  });
}
