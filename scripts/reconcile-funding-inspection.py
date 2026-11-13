#!/usr/bin/env python3
"""Closed local-only reconciliation of one retained public funding inspection.

This is a present-time cooperative quiescence check, not proof that the old
browser retired normally. It never reads wallet records, keys or ledger data.
"""
import ctypes
import datetime
import hashlib
import json
import os
from pathlib import Path
import stat
import struct
import subprocess
import sys
import time
import re
import select

# Only a separately reviewed exact case can activate this owner.
RECONCILIATION_ADMISSION = {'case_sha256': '9c6075a557e89aacccc8ab2a897a6dfaf577782d0efe3aef9038b4ca85982097',
                            'review_sha256': '0bb3b0e68788030a1adb7c361aa765a8af44de99e2e0e6e83adf15a08288bddf'}
UID = 1000
PROFILE = Path('/home/jw/Build/smirk-first-native-r6-case-20261027/alice-profile-r1')
EXTENSION = Path('/home/jw/Build/smirk-first-native-r6-case-20261027/prepared/extension')
PREIMAGE = Path('/home/jw/Build/smirk-controlled-browser-funding-locked-20261109/inspection-r2/retained-extension')
OWNER = Path('/home/jw/Build/smirk-ltc-funded-recovery-20261104/recovery-owner.lock')
ARCHIVE = Path('/home/jw/Build/smirk-funding-inspection-reconciliation-20261112')
CHECK_DIR = Path('/home/jw/Build/smirk-financial-prep-r3-20261112/reconciliation-checks')
PROFILE_NODE = (64513, 130810512)
PROFILE_BIRTH_NS = 1793369899787524439
OWNER_NODE = (64513, 149829466)
OWNER_PID = 3020702
OWNER_SHA = 'a1fcf4860e51fd5150918951d3ca5c3f3fc965ae5a53c5ebc91cb3298e652aa6'
BASELINE_SHA = 'bc30c720ba5cfc2dc02d176f156a0a9d03156bc2eac5f3fcd8ff2cb8bdcf4da6'
CHROME_IMAGES = frozenset({'2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801'})
FILES = {
    'controlled-stock-funding.html': (323, '5c9e12931e0df2a9df4281cc468937ee1b6837c863f574878d9b6e7935a4dfba'),
    'controlled-stock-funding.js': (322182, '9630cf9b236ab41b362c3315ba40ab5a6dbfa759ff2447506ac8aeb8ca528f5f'),
}
OBSERVER_SHA = 'd2cf5d572225f14c756c22f47a50a00e29dbd33076c59ec352c8ae943b559aed'
MAX_IMAGE = 512 * 1024 * 1024
MAX_TOTAL_IMAGE = 2 * 1024 * 1024 * 1024
MAX_PROC = 65536
GIT_ENV = {'PATH': '/usr/bin:/bin', 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
           'GIT_OPTIONAL_LOCKS': '0', 'GIT_TERMINAL_PROMPT': '0', 'GIT_NO_REPLACE_OBJECTS': '1',
           'GIT_GRAFT_FILE': '/dev/null'}
PROGRESS = {'phase': 'admission', 'mutation_state': 'none', 'observer_retirement': 'not_started'}


class Refusal(Exception):
    def __init__(self, cause, native_errno=None):
        super().__init__(cause)
        self.native_errno = native_errno if type(native_errno) is int and 0 < native_errno < 4096 else None


def need(condition, cause):
    if not condition:
        raise Refusal(cause)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def fixed_case_sha256():
    return sha(canonical({'schema': 1, 'uid': UID, 'browser_images': sorted(CHROME_IMAGES),
                          'profile': str(PROFILE), 'profile_node': PROFILE_NODE,
                          'profile_birth_ns': PROFILE_BIRTH_NS, 'extension': str(EXTENSION),
                          'preimage': str(PREIMAGE), 'owner': str(OWNER), 'owner_node': OWNER_NODE,
                          'owner_pid': OWNER_PID, 'owner_sha256': OWNER_SHA, 'baseline_sha256': BASELINE_SHA,
                          'files': FILES, 'observer_sha256': OBSERVER_SHA, 'archive': str(ARCHIVE),
                          'check_directory': str(CHECK_DIR), 'operation': 'two-addons-then-owner-last'}))


def identity(s):
    return (s.st_dev, s.st_ino, s.st_uid, s.st_mode, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def checked_file(path, maximum, expected=None, node=None):
    s = os.lstat(path)
    need(stat.S_ISREG(s.st_mode) and s.st_uid == UID and s.st_nlink == 1
         and not (s.st_mode & 0o022) and 0 <= s.st_size <= maximum, 'file_custody')
    if node is not None:
        need((s.st_dev, s.st_ino) == node and stat.S_IMODE(s.st_mode) == 0o600, 'owner_identity_changed')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        need(identity(os.fstat(fd)) == identity(s), 'file_changed')
        chunks, remaining = [], s.st_size
        while remaining:
            part = os.read(fd, min(1048576, remaining))
            need(bool(part), 'file_short_read')
            chunks.append(part); remaining -= len(part)
        need(not os.read(fd, 1) and identity(os.fstat(fd)) == identity(s)
             and identity(os.lstat(path)) == identity(s), 'file_changed')
        raw = b''.join(chunks)
    finally:
        os.close(fd)
    if expected is not None:
        need(sha(raw) == expected, 'file_digest_changed')
    return s, raw


def physical_parents(path):
    for parent in (path, *path.parents):
        s = os.lstat(parent)
        need(stat.S_ISDIR(s.st_mode) and not stat.S_ISLNK(s.st_mode)
             and s.st_uid in (0, UID) and not s.st_mode & 0o022, 'parent_custody')


def profile_and_singletons():
    physical_parents(PROFILE)
    s = os.lstat(PROFILE)
    need((s.st_dev, s.st_ino) == PROFILE_NODE and s.st_uid == UID
         and stat.S_IMODE(s.st_mode) == 0o700, 'profile_identity_changed')
    libc = ctypes.CDLL(None, use_errno=True)
    try: call = libc.statx
    except AttributeError: raise Refusal('profile_birth_identity_unavailable') from None
    call.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_uint, ctypes.c_void_p]
    data = ctypes.create_string_buffer(256)
    need(call(-100, os.fsencode(PROFILE), 0x100 | 0x800, 0x800, data) == 0, 'profile_birth_identity_unavailable')
    mask = struct.unpack_from('=I', data.raw, 0)[0]
    seconds, nanos = struct.unpack_from('=qI', data.raw, 80)
    need(mask & 0x800 and 0 <= nanos < 1000000000 and seconds * 1000000000 + nanos == PROFILE_BIRTH_NS
         and identity(os.lstat(PROFILE)) == identity(s), 'profile_birth_identity_changed')
    for name in ('SingletonLock', 'SingletonSocket', 'SingletonCookie'):
        try:
            os.lstat(PROFILE / name)
        except FileNotFoundError:
            continue
        raise Refusal('profile_singleton_present')


def marker_owner_absent():
    try:
        os.kill(OWNER_PID, 0)
    except ProcessLookupError:
        return
    except OSError as exc:
        raise Refusal('marker_owner_presence_unknown', exc.errno) from None
    raise Refusal('marker_owner_live_or_reused')


def known_chromium_preflight():
    """Cheap positive-name refusal; zero matches does not prove quiescence."""
    deadline = time.monotonic() + 10
    entries = [name for name in os.listdir('/proc') if name.isdecimal()]
    need(len(entries) <= MAX_PROC, 'process_count_bound')
    for name in entries:
        need(time.monotonic() < deadline, 'process_observation_timeout')
        try:
            path = Path('/proc') / name
            if os.stat(path).st_uid != UID:
                continue
            fd = os.open(path / 'comm', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                comm = os.read(fd, 257)
            finally:
                os.close(fd)
            need(len(comm) <= 256, 'process_metadata_bound')
            need(comm.strip().lower() not in (b'chrome', b'chromium'), 'known_chromium_process_present')
        except OSError as exc:
            if exc.errno in (2, 3):
                try: os.kill(int(name), 0)
                except ProcessLookupError: continue
                except OSError as presence: raise Refusal('process_metadata_unknown', presence.errno) from None
            raise Refusal('process_metadata_unknown', exc.errno) from None


class PrivilegedObservation:
    """One fixed native sudo child, bounded to four public observations."""
    def __init__(self, root):
        need(sys.platform == 'linux' and os.getuid() == UID, 'linux_user_required')
        need(sys.stdin.isatty() and sys.stdout.isatty(), 'native_terminal_required')
        known_chromium_preflight()
        _, raw = checked_file(root / 'scripts/funding-inspection-privileged-observation.py', 32768, OBSERVER_SHA)
        program = ("import hashlib;raw=" + repr(raw) + ";assert hashlib.sha256(raw).hexdigest()==" +
                   repr(sha(raw)) + ";exec(compile(raw,'<fixed-public-observer>','exec'))")
        self.child = subprocess.Popen(['/usr/bin/sudo', '/usr/bin/python3', '-I', '-B', '-c', program, '--channel'],
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=None, bufsize=0)
        PROGRESS['observer_retirement'] = 'unknown'
        self.deadline = time.monotonic() + 1800  # Includes the native authentication interval.
        self.requests = 0

    def read(self):
        need(self.requests < 4, 'process_observation_count_bound')
        self.requests += 1
        self.child.stdin.write(b'READ\n')
        raw = bytearray()
        while len(raw) <= 8192 and not raw.endswith(b'\n'):
            remaining = self.deadline - time.monotonic()
            need(remaining > 0, 'process_observation_timeout')
            ready, _, _ = select.select([self.child.stdout], [], [], remaining)
            need(bool(ready), 'process_observation_timeout')
            part = os.read(self.child.stdout.fileno(), 1)
            need(bool(part), 'process_observation_channel_closed')
            raw.extend(part)
        need(len(raw) <= 8192 and raw.endswith(b'\n'), 'process_observation_response_bound')
        value = json.loads(raw)
        need(type(value) is dict and value.get('schema') == 1 and value.get('financial_authority') is False
             and value.get('mutation_performed') is False, 'process_observation_response_invalid')
        if value.get('complete') is not True:
            causes = {'fixed_privileged_context_required', 'process_count_bound', 'process_observation_timeout',
                      'channel_deadline_expired', 'channel_request_invalid', 'fixed_channel_required',
                      'process_uid_unknown', 'process_stat_unknown', 'process_metadata_bound', 'process_image_unknown',
                      'process_image_total_bound', 'process_image_changed', 'process_identity_changed',
                      'declared_chromium_process_present', 'unreviewed_chromium_image_present', 'process_metadata_unknown'}
            cause = value.get('cause')
            need(type(cause) is str and cause in causes, 'process_observation_response_invalid')
            raise Refusal(cause, value.get('native_errno'))
        need(set(value) == {'schema', 'kind', 'complete', 'declared_chromium_absent', 'samples',
                            'checked_at_ms', 'financial_authority', 'mutation_performed', 'historical_retirement_proven'}
             and value['kind'] == 'funding-inspection-privileged-observation'
             and value['declared_chromium_absent'] is True and value['samples'] == 2
             and value['historical_retirement_proven'] is False and type(value['checked_at_ms']) is int,
             'process_observation_response_invalid')
        self.deadline = min(self.deadline, time.monotonic() + 120)

    def close(self, allow_failed=False):
        failure = None
        try:
            self.child.stdin.close()
        except OSError as exc:
            failure = Refusal('process_observer_pipe_close_unknown', exc.errno)
        try:
            # A request may still be finishing when the owner encounters an
            # error. The privileged child owns a 120-second absolute deadline;
            # join it before reporting rather than abandoning it on a short wait.
            code = self.child.wait(timeout=125)
        except subprocess.TimeoutExpired:
            failure = failure or Refusal('process_observer_retirement_unknown')
            code = None
        except OSError as exc:
            failure = failure or Refusal('process_observer_retirement_unknown', exc.errno)
            code = None
        finally:
            try:
                self.child.stdout.close()
            except OSError as exc:
                failure = failure or Refusal('process_observer_pipe_close_unknown', exc.errno)
        if code is not None:
            PROGRESS['observer_retirement'] = 'joined'
        if failure:
            raise failure
        need(code == 0 or allow_failed, 'process_observer_retirement_failed')


OBSERVATION = None


def retire_observation(primary_active):
    global OBSERVATION
    try:
        OBSERVATION.close(allow_failed=primary_active)
    except Refusal:
        PROGRESS['observer_cleanup'] = 'unknown'
        if not primary_active:
            raise
    finally:
        OBSERVATION = None


def current_chromium_quiescence():
    need(OBSERVATION is not None, 'privileged_process_observation_required')
    OBSERVATION.read()


def retain_check(result):
    physical_parents(CHECK_DIR.parent)
    parentfd = os.open(CHECK_DIR.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            os.mkdir(CHECK_DIR.name, 0o700, dir_fd=parentfd)
            os.fsync(parentfd)
        except FileExistsError:
            pass
        directory = os.open(CHECK_DIR.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parentfd)
        try:
            info = os.fstat(directory)
            need(info.st_uid == UID and stat.S_IMODE(info.st_mode) == 0o700
                 and (info.st_dev, info.st_ino) == (os.lstat(CHECK_DIR).st_dev, os.lstat(CHECK_DIR).st_ino),
                 'check_directory_custody')
            raw = canonical(result) + b'\n'
            digest = sha(raw)
            fd = os.open(digest + '.json', os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=directory)
            try:
                with os.fdopen(fd, 'wb', closefd=False) as stream:
                    stream.write(raw); stream.flush(); os.fsync(stream.fileno())
            finally:
                os.close(fd)
            os.fsync(directory)
            return digest
        finally:
            os.close(directory)
    finally:
        os.close(parentfd)


def inventory(root=EXTENSION):
    physical_parents(root)
    rows, directories, nodes, total = [], [], 0, 0
    def walk(path, prefix='', depth=0):
        nonlocal nodes, total
        nodes += 1
        need(nodes <= 4096 and depth <= 32, 'inventory_bound')
        s = os.lstat(path)
        need(not stat.S_ISLNK(s.st_mode) and s.st_uid in (0, UID) and not s.st_mode & 0o022, 'inventory_custody')
        if stat.S_ISDIR(s.st_mode):
            directories.append(prefix)
            for name in sorted(os.listdir(path)):
                need(len(name) <= 255 and not any(ord(c) < 32 or ord(c) == 127 or c == '\\' for c in name), 'inventory_name')
                walk(path / name, prefix + '/' + name if prefix else name, depth + 1)
            return
        need(stat.S_ISREG(s.st_mode) and s.st_nlink == 1, 'inventory_type')
        _, raw = checked_file(path, 32 * 1024 * 1024)
        total += len(raw); need(total <= 128 * 1024 * 1024, 'inventory_byte_bound')
        rows.append({'path': prefix, 'bytes': len(raw), 'sha256': sha(raw)})
    walk(root)
    rows.sort(key=lambda row: row['path'])
    return rows, sorted(directories)


def validate_state(remaining=None):
    if remaining is None:
        remaining = set(FILES)
    profile_and_singletons(); marker_owner_absent(); physical_parents(OWNER.parent)
    owner, _ = checked_file(OWNER, 4096, OWNER_SHA, OWNER_NODE)
    rows, directories = inventory(); by_name = {r['path']: r for r in rows}
    placement_nodes = {}
    for name, (size, digest) in FILES.items():
        if name in remaining:
            need(by_name.get(name) == {'path': name, 'bytes': size, 'sha256': digest}, 'placement_changed')
            s, _ = checked_file(EXTENSION / name, size, digest)
            placement_nodes[name] = list(map(str, identity(s)))
        else:
            need(name not in by_name, 'placement_still_present')
    other = [r for r in rows if r['path'] not in FILES]
    need(sha(canonical({'schema': 1, 'files': other})) == BASELINE_SHA, 'original_inventory_changed')
    preimage, preimage_directories = inventory(PREIMAGE)
    need(sha(canonical({'schema': 1, 'files': preimage})) == BASELINE_SHA
         and directories == preimage_directories, 'original_preimage_changed')
    current_chromium_quiescence()
    profile_and_singletons(); marker_owner_absent()
    need(identity(os.lstat(OWNER)) == identity(owner), 'owner_changed_during_observation')
    return {'profile_node': list(map(str, PROFILE_NODE)), 'owner_node': list(map(str, OWNER_NODE)),
            'owner_identity': list(map(str, identity(owner))), 'placement_identity': placement_nodes,
            'owner_sha256': OWNER_SHA, 'original_inventory_sha256': BASELINE_SHA,
            'placement_sha256': {name: row[1] for name, row in FILES.items()},
            'scope': 'two complete current-UID snapshots under the retained cooperative owner marker; not historical retirement'}


def rename_noreplace(srcfd, src, dstfd, dst):
    libc = ctypes.CDLL(None, use_errno=True)
    try:
        fn = libc.renameat2
    except AttributeError:
        raise Refusal('rename_noreplace_unavailable') from None
    fn.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    if fn(srcfd, os.fsencode(src), dstfd, os.fsencode(dst), 1) != 0:
        raise OSError(ctypes.get_errno(), 'renameat2 no-replace refused')


def apply_moves(ops):
    """Fixed mutation order; a partial failure remains retained and cannot replay."""
    PROGRESS.update(phase='archive_intent', mutation_state='possible_or_partial')
    ops.intent()
    remaining = set(FILES)
    for index, name in enumerate(FILES):
        PROGRESS['phase'] = 'pre_move_recheck'
        ops.recheck(remaining)
        PROGRESS['phase'] = 'first_addon_move' if index == 0 else 'second_addon_move'
        ops.move_addon(name)
        remaining.remove(name)
    PROGRESS['phase'] = 'original_inventory_check'
    ops.verify_original()
    PROGRESS['phase'] = 'final_recheck'
    ops.recheck(set())
    PROGRESS['phase'] = 'owner_move_last'
    ops.move_owner_last()
    PROGRESS['phase'] = 'result_write'
    ops.finish()
    PROGRESS.update(phase='complete', mutation_state='completed')


class LocalMoves:
    def __init__(self, check, source_root, source_head):
        self.check = check
        self.source_root = source_root
        self.source_head = source_head
        self.archivefd = None
        self.extensionfd = None
        self.ownerfd = None

    def intent(self):
        physical_parents(ARCHIVE.parent)
        parent = os.lstat(ARCHIVE.parent)
        parentfd = os.open(ARCHIVE.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            need((os.fstat(parentfd).st_dev, os.fstat(parentfd).st_ino) == (parent.st_dev, parent.st_ino), 'archive_parent_changed')
            os.mkdir(ARCHIVE.name, 0o700, dir_fd=parentfd)
            self.archivefd = os.open(ARCHIVE.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parentfd)
            os.fsync(parentfd)
        finally: os.close(parentfd)
        created = os.fstat(self.archivefd)
        need(created.st_uid == UID and stat.S_IMODE(created.st_mode) == 0o700
             and (created.st_dev, created.st_ino) == (os.lstat(ARCHIVE).st_dev, os.lstat(ARCHIVE).st_ino), 'archive_directory_changed')
        self.extensionfd = os.open(EXTENSION, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        self.ownerfd = os.open(OWNER.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        need(os.fstat(self.archivefd).st_dev == os.fstat(self.extensionfd).st_dev
             == os.fstat(self.ownerfd).st_dev, 'archive_cross_device')
        raw = canonical({'schema': 1, 'kind': 'funding-inspection-reconciliation-intent',
                         'check_sha256': self.check['check_sha256'],
                         'state': 'moves_may_occur_no_automatic_retry', 'financial_authority': False}) + b'\n'
        fd = os.open('intent.json', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.archivefd)
        try:
            with os.fdopen(fd, 'wb', closefd=False) as stream:
                stream.write(raw); stream.flush(); os.fsync(stream.fileno())
        finally:
            os.close(fd)
        os.fsync(self.archivefd)

    def recheck(self, remaining):
        root, head = source_identity()
        need(root == self.source_root and head == self.source_head
             and sha(Path(__file__).read_bytes()) == self.check['source_code_sha256'],
             'source_changed_since_admission')
        need((os.fstat(self.archivefd).st_dev, os.fstat(self.archivefd).st_ino)
             == (os.lstat(ARCHIVE).st_dev, os.lstat(ARCHIVE).st_ino), 'archive_directory_changed')
        current = validate_state(remaining)
        need(current['owner_identity'] == self.check['observed']['owner_identity'], 'owner_changed_since_check')
        for name in remaining:
            need(current['placement_identity'][name] == self.check['observed']['placement_identity'][name], 'placement_changed_since_check')

    def move_addon(self, name):
        size, digest = FILES[name]
        before, _ = checked_file(EXTENSION / name, size, digest)
        need(list(map(str, identity(before))) == self.check['observed']['placement_identity'][name], 'placement_changed_since_check')
        need((os.fstat(self.extensionfd).st_dev, os.fstat(self.extensionfd).st_ino)
             == (os.lstat(EXTENSION).st_dev, os.lstat(EXTENSION).st_ino), 'extension_directory_changed')
        rename_noreplace(self.extensionfd, name, self.archivefd, name)
        os.fsync(self.extensionfd); os.fsync(self.archivefd)
        after, _ = checked_file(ARCHIVE / name, size, digest)
        need((before.st_dev, before.st_ino) == (after.st_dev, after.st_ino), 'archived_placement_changed')

    def verify_original(self):
        rows, directories = inventory()
        preimage, preimage_directories = inventory(PREIMAGE)
        need(not any(row['path'] in FILES for row in rows)
             and sha(canonical({'schema': 1, 'files': rows})) == BASELINE_SHA
             and sha(canonical({'schema': 1, 'files': preimage})) == BASELINE_SHA
             and directories == preimage_directories, 'original_inventory_changed')

    def move_owner_last(self):
        before, _ = checked_file(OWNER, 4096, OWNER_SHA, OWNER_NODE)
        need(list(map(str, identity(before))) == self.check['observed']['owner_identity'], 'owner_changed_since_check')
        need((os.fstat(self.ownerfd).st_dev, os.fstat(self.ownerfd).st_ino)
             == (os.lstat(OWNER.parent).st_dev, os.lstat(OWNER.parent).st_ino), 'owner_directory_changed')
        rename_noreplace(self.ownerfd, OWNER.name, self.archivefd, OWNER.name)
        os.fsync(self.ownerfd); os.fsync(self.archivefd)
        after, _ = checked_file(ARCHIVE / OWNER.name, 4096, OWNER_SHA, OWNER_NODE)
        need((before.st_dev, before.st_ino) == (after.st_dev, after.st_ino), 'archived_owner_changed')

    def finish(self):
        raw = canonical({'schema': 1, 'kind': 'funding-inspection-reconciliation-result',
                         'old_retirement_proven': False, 'original_inventory_sha256': BASELINE_SHA,
                         'financial_authority': False, 'automatic_retry': False}) + b'\n'
        fd = os.open('result.json', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.archivefd)
        try:
            with os.fdopen(fd, 'wb', closefd=False) as stream:
                stream.write(raw); stream.flush(); os.fsync(stream.fileno())
        finally: os.close(fd)
        os.fsync(self.archivefd)

    def close(self):
        for fd in (self.archivefd, self.extensionfd, self.ownerfd):
            if fd is not None: os.close(fd)


def validate_check(raw, head, case_sha256, source_sha256, now):
    check = json.loads(raw)
    need(type(check) is dict and canonical(check) + b'\n' == raw and check.get('schema') == 1
         and check.get('kind') == 'funding-inspection-quiescence-check'
         and check.get('source_commit') == head and check.get('case_sha256') == case_sha256
         and check.get('source_code_sha256') == source_sha256
         and check.get('financial_authority') is False and check.get('mutation_performed') is False
         and type(check.get('checked_at_ms')) is int and type(check.get('valid_until_ms')) is int
         and check['checked_at_ms'] <= now < check['valid_until_ms']
         and check['valid_until_ms'] <= check['checked_at_ms'] + 86400000, 'check_invalid_or_expired')
    return check


def main():
    global OBSERVATION
    need(len(sys.argv) >= 2 and sys.argv[1] in ('--check', '--apply'), 'arguments')
    if sys.argv[1] == '--apply':
        # Deliberately closed until exact source and plan receive separate review.
        need(RECONCILIATION_ADMISSION is not None, 'source_selection_closed')
        need(sys.flags.isolated and sys.dont_write_bytecode
             and not os.environ.get('BW_SESSION') and not os.environ.get('SUCH_FLEET_OPERATOR_CONTEXT'), 'isolated_outside_vault_required')
        need(len(sys.argv) == 4 and sys.argv[2] == '--expect-check', 'arguments')
        selected = RECONCILIATION_ADMISSION
        need(type(selected) is dict and set(selected) == {'case_sha256', 'review_sha256'}
             and all(type(selected[k]) is str and re.fullmatch('[0-9a-f]{64}', selected[k])
                     and selected[k] != '0' * 64 for k in selected)
             and selected['case_sha256'] == fixed_case_sha256(), 'source_selection_invalid')
        check_sha256 = sys.argv[3]
        need(re.fullmatch('[0-9a-f]{64}', check_sha256) and check_sha256 != '0' * 64, 'check_not_selected')
        root, head = source_identity()
        subprocess.run(['/usr/bin/git', '-C', str(root), 'merge-base', '--is-ancestor', head, 'refs/remotes/such-gitea/main'],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10, env=GIT_ENV)
        # Tracking-ref ancestry is a local guard only; the operator must separately
        # establish the actual protected, green source before any apply.
        current = Path(__file__).read_bytes()
        physical_parents(CHECK_DIR)
        _, raw = checked_file(CHECK_DIR / (check_sha256 + '.json'), 65536, check_sha256)
        check = validate_check(raw, head, selected['case_sha256'], sha(current), int(time.time() * 1000))
        check['check_sha256'] = check_sha256
        OBSERVATION = PrivilegedObservation(root)
        try:
            need(validate_state() == check['observed'], 'check_state_changed')
            ops = LocalMoves(check, root, head)
            try: apply_moves(ops)
            finally: ops.close()
        finally:
            retire_observation(sys.exc_info()[0] is not None)
        print(json.dumps({'ok': True, 'financial_authority': False, 'old_retirement_proven': False}))
        return
    need(len(sys.argv) == 2, 'arguments')
    need(sys.flags.isolated and sys.dont_write_bytecode
         and not os.environ.get('BW_SESSION') and not os.environ.get('SUCH_FLEET_OPERATOR_CONTEXT'), 'isolated_outside_vault_required')
    root, head = source_identity()
    OBSERVATION = PrivilegedObservation(root)
    try:
        observed = validate_state()
    finally:
        retire_observation(sys.exc_info()[0] is not None)
    need(source_identity() == (root, head), 'source_changed_during_observation')
    now = int(time.time() * 1000)
    result = {'schema': 1, 'kind': 'funding-inspection-quiescence-check', 'observed': observed,
              'source_commit': head, 'case_sha256': fixed_case_sha256(), 'source_code_sha256': sha(Path(__file__).read_bytes()),
              'checked_at_ms': now, 'valid_until_ms': now + 86400000,
              'checked_at_utc': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'old_retirement_proven': False, 'financial_authority': False, 'mutation_performed': False}
    digest = retain_check(result)
    print(json.dumps({'ok': True, 'check_sha256': digest, 'check_path': str(CHECK_DIR / (digest + '.json')),
                      'financial_authority': False, 'mutation_performed': False}))


def source_identity():
    root = Path(__file__).resolve().parent.parent
    def git(*args):
        return subprocess.check_output(['/usr/bin/git', '-C', str(root), *args], env=GIT_ENV, timeout=10).decode().strip()
    need(not git('status', '--porcelain', '--untracked-files=all')
         and git('remote', 'get-url', 'such-gitea') == 'ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git', 'source_not_clean_canonical')
    head = git('rev-parse', 'HEAD')
    need(re.fullmatch('[0-9a-f]{40}', head) is not None, 'source_identity_unknown')
    return root, head


def run_cli():
    try:
        main()
        return 0
    except (Refusal, OSError, ValueError, subprocess.SubprocessError) as exc:
        cause = exc.args[0] if isinstance(exc, Refusal) else 'filesystem_or_process_unknown'
        number = (exc.native_errno if isinstance(exc, Refusal) else
                  exc.errno if isinstance(exc, OSError) and type(exc.errno) is int and 0 < exc.errno < 4096 else None)
        state = PROGRESS['mutation_state']
        print(json.dumps({'ok': False, 'cause': cause, 'phase': PROGRESS['phase'], 'native_errno': number,
                          'financial_authority': False, 'mutation_performed': False if state == 'none' else None,
                          'mutation_state': state, 'manual_reconciliation_required': state != 'none',
                          'observer_retirement': PROGRESS['observer_retirement'],
                          'observer_cleanup': PROGRESS.get('observer_cleanup', 'known')}))
        return 1


if __name__ == '__main__':
    sys.exit(run_cli())
