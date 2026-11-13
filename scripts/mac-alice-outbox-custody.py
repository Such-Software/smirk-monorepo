#!/usr/bin/env python3
"""Fixed Mac Alice RAM reader. No wallet import, signing, or financial admission."""
from __future__ import annotations

import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import select
import stat
import struct
import subprocess
import sys
import time
import types
import weakref

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
FLEET = Path('/Users/jw/src/such-fleet-macos-owned-build-execution-20261109')
FLEET_COMMIT = '8f7e42b1ab411548635a3b3c2fb35235a828f40a'
FLEET_FILES = {
    'scripts/enroll-smirk-test-wallet-custody.py': 'f45735bccdccc247def78a157b80ae27c38751c41f11681d6898b2758e02d899',
    'scripts/lib/vaultwarden_operator_profile.py': '5119c822f702842bd45c096fed6df142e214649b11e5cc7b15c896e37e4a9f79',
    'scripts/vaultwarden-ops-session.sh': '1589a0b2aca921261a2cbb5fbdb71b6a74d4e4ac820e7ed67c8777212c246c2c',
    'scripts/lib/vaultwarden-session.sh': '765c37d635693bfdfcd5e0d136ae5444bda00c4557bbadf97d84cef3f78f3a95',
}
PURPOSE = 'mac-alice-funding-outbox-key'
ASSESSMENT_PURPOSE = 'mac-alice-funding-readonly-assessment'
PURPOSES = frozenset((PURPOSE, ASSESSMENT_PURPOSE))
TITLE = 'prod/apps/smirk/test-wallet-alice'
COLLECTION = 'prod/apps/smirk/test-wallet-custody'
BASE = Path('/Users/jw/Build/smirk-mac-alice-outbox-custody-20261109')
REVIEW_PATH = BASE / 'review.json'  # Retained legacy review path, never a new run destination.
RUN_ID = re.compile('[0-9a-f]{32}')
# Reviewed source selection only. Neither argv nor environment can enable it.
MAC_ALICE_OUTBOX_SELECTION = {'operations': [{'schema': 1, 'purpose': 'mac-alice-funding-readonly-assessment', 'reviewId': '83fb91070a5c2feb11ec7b10a4ea4c49', 'reviewSha256': 'd4213b9fca15208682e6637ea728a9f2d5617577ccfdd6c5f0b7d974d7378dd2'}, {'schema': 1, 'purpose': 'mac-alice-funding-outbox-key', 'reviewId': '3aff53333825c3753c3541afb9421ec0', 'reviewSha256': '07ae996fd478c10f0367f0376a6d7388f5fa2606d8602c87a17580a1fce1e6d1'}, {'schema': 1, 'purpose': 'mac-alice-funding-readonly-assessment', 'reviewId': 'bedef59c45256c52a839f99ec57432bd', 'reviewSha256': '1c1b4ce2b4a7c00c4c58545ed1aec542e63c972864461ad0d90df6d9716915bf'}], 'schema': 1}
HEX = re.compile(r'[0-9a-f]{64}')
GUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
_PREPARED = weakref.WeakKeyDictionary()


class Refusal(Exception):
    def __init__(self, cause):
        super().__init__('Fixed Mac Alice custody refused.')
        self.cause = cause


def need(value, cause):
    if not value:
        raise Refusal(cause)


# Only these fixed source-owned Fleet failures may cross the public parent boundary.
FLEET_PUBLIC_FAILURES = {
    'tool': frozenset(('foreign-cli-selection', 'cli-unavailable', 'unsafe-cli-alias',
        'unsafe-cli-target', 'cli-open-drift', 'cli-short-read', 'cli-read-drift', 'cli-record',
        'cli-changed', 'unqualified-cli-version', 'session-cli-selection-changed')),
    'seed-source': frozenset(('unsafe-ancestor', 'untrusted-group-write')),
    'process': frozenset(('core-limit-unproven', 'core-limit-refused')),
    'vault-child': frozenset(('input-bound', 'output-bound', 'timeout', 'signal', 'nonzero-exit',
        'interrupted', 'child-io', 'retirement')),
    'cancellation': frozenset(('owner-canceled',)),
}
PUBLIC_NATIVE_ERRNOS = frozenset((1, 2, 3, 13, 20, 32, 40))


def public_owner_failure(owner, error):
    refusal = getattr(owner, 'Refusal', None)
    if (isinstance(refusal, type) and type(error) is refusal and type(error.phase) is str
            and type(error.cause) is str and error.cause in FLEET_PUBLIC_FAILURES.get(error.phase, ())
            and type(error.cleanup_failed) is bool):
        value = 'fleet_' + error.phase.replace('-', '_') + '_' + error.cause.replace('-', '_')
        if error.cleanup_failed:
            value += '_cleanup_failed'
        if type(error.native_errno) is int and error.native_errno in PUBLIC_NATIVE_ERRNOS:
            value += '_errno_' + str(error.native_errno)
        return value
    if type(error) in (OSError, FileNotFoundError, PermissionError, NotADirectoryError):
        number = OSError.errno.__get__(error)
        if type(number) is int and number in PUBLIC_NATIVE_ERRNOS:
            return 'native_errno_' + str(number)
    return None


def wipe(value):
    value[:] = b'\0' * len(value)


def identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_nlink,
            info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def no_extended_acl(path):
    """Read macOS ACL metadata; POSIX mode alone cannot prove private custody."""
    need(sys.platform == 'darwin', 'private_acl_platform')
    observed = subprocess.run(['/bin/ls', '-lde', str(path)], stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5,
        env={'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'})
    need(observed.returncode == 0 and not observed.stderr and 0 < len(observed.stdout) <= 32768,
         'private_acl_unknown')
    lines = observed.stdout.splitlines()
    mode = lines[0].split(None, 1)[0] if lines else b''
    need(len(lines) == 1 and re.fullmatch(rb'[bcdlps-][rwxStTs-]{9}[@]?', mode),
         'private_acl_present_or_unknown')


def private_path(path):
    need(path.is_absolute() and path.resolve(strict=True) == path, 'private_path')
    paths = [path]
    if path == BASE or BASE in path.parents:
        paths += [parent for parent in path.parents if parent == BASE or BASE in parent.parents]
    for current in paths:
        before = current.lstat()
        need(before.st_uid == os.getuid() and not stat.S_ISLNK(before.st_mode)
             and before.st_mode & 0o077 == 0, 'private_path_permissions')
        no_extended_acl(current)
        need(identity(before) == identity(current.lstat()), 'private_path_changed')


def read_owned(path, maximum=65536, private=False):
    need(path.is_absolute() and path.resolve(strict=True) == path, 'file_path')
    if private: private_path(path)
    before = path.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid()
         and before.st_nlink == 1 and not before.st_mode & (0o077 if private else 0o022)
         and 0 < before.st_size <= maximum, 'file_custody')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        need(identity(os.fstat(fd)) == identity(before), 'file_changed')
        raw = bytearray()
        while len(raw) <= before.st_size:
            chunk = os.read(fd, min(65536, before.st_size + 1 - len(raw)))
            if not chunk:
                break
            raw.extend(chunk)
        need(len(raw) == before.st_size and identity(os.fstat(fd)) == identity(before)
             and identity(path.lstat()) == identity(before), 'file_changed')
        return bytes(raw)
    finally:
        os.close(fd)


def pairs(rows):
    result = {}
    for key, value in rows:
        need(key not in result and key != '__proto__', 'json_fields')
        result[key] = value
    return result


def decode(raw):
    return json.loads(raw, object_pairs_hook=pairs,
                      parse_constant=lambda _: (_ for _ in ()).throw(Refusal('json_number')))


def selection(run_id=None):
    value = MAC_ALICE_OUTBOX_SELECTION
    need(type(value) is dict and set(value) == {'schema', 'operations'}
         and type(value['schema']) is int and value['schema'] == 1
         and type(value['operations']) is list and 0 < len(value['operations']) <= 4, 'source_closed')
    ids = set()
    for row in value['operations']:
        need(type(row) is dict and set(row) == {'schema', 'purpose', 'reviewSha256', 'reviewId'}
             and type(row['schema']) is int and row['schema'] == 1
             and row['purpose'] in PURPOSES and type(row['reviewSha256']) is str
             and HEX.fullmatch(row['reviewSha256']) and type(row['reviewId']) is str
             and RUN_ID.fullmatch(row['reviewId']) and row['reviewId'] not in ids, 'source_closed')
        ids.add(row['reviewId'])
    need(type(run_id) is str and run_id in ids, 'source_operation_not_selected')
    return dict(next(row for row in value['operations'] if row['reviewId'] == run_id))


def review_path(run_id):
    need(type(run_id) is str and RUN_ID.fullmatch(run_id), 'review_id')
    return BASE / 'reviews' / (run_id + '.json')


def validate_review(value, *, platform, home, now):
    need(platform == 'darwin' and home == Path('/Users/jw'), 'mac_owner_required')
    fields = {'schema', 'purpose', 'createdAt', 'expiresAt', 'organizationId', 'collectionId',
              'reviewedAdminIds', 'walletFingerprint', 'cliSha256', 'cliVersion',
              'enrollmentPath', 'enrollmentSha256', 'consumerPath', 'consumerSha256',
              'controllerPath', 'controllerSha256', 'runDirectory', 'reviewId'}
    need(type(value) is dict and set(value) == fields and type(value['schema']) is int
         and value['schema'] == 1 and value['purpose'] in PURPOSES, 'review_shape')
    need(type(value['createdAt']) is int and type(value['expiresAt']) is int
         and 0 < value['expiresAt'] - value['createdAt'] <= 86400
         and value['createdAt'] <= now < value['expiresAt'], 'review_expired')
    need(all(type(value[k]) is str and GUID.fullmatch(value[k]) for k in ('organizationId', 'collectionId'))
         and type(value['reviewedAdminIds']) is list and 0 < len(value['reviewedAdminIds']) <= 32
         and all(type(v) is str and GUID.fullmatch(v) for v in value['reviewedAdminIds'])
         and len(set(value['reviewedAdminIds'])) == len(value['reviewedAdminIds']), 'review_scope')
    need(all(type(value[k]) is str and HEX.fullmatch(value[k]) for k in
             ('walletFingerprint', 'cliSha256', 'enrollmentSha256', 'consumerSha256', 'controllerSha256')),
         'review_digest')
    need(type(value['cliVersion']) is str and re.fullmatch(r'[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,3}', value['cliVersion']), 'review_cli')
    need(value['consumerPath'] == str(ROOT / 'scripts/controlled-browser-stock-funding-owner.mjs')
         and value['controllerPath'] == str(ROOT / 'scripts/controlled-browser-stock-funding-controller.py'),
         'review_consumer')
    need(type(value['enrollmentPath']) is str and Path(value['enrollmentPath']).is_absolute()
         and Path(value['enrollmentPath']).parent == BASE
         and Path(value['enrollmentPath']).name == 'original-enrollment.json'
         and type(value['reviewId']) is str and RUN_ID.fullmatch(value['reviewId'])
         and value['runDirectory'] == str(BASE / 'runs' / value['reviewId']), 'review_paths')
    return value


def git(root, *arguments):
    env = {'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin', 'LANG': 'C',
           'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_OPTIONAL_LOCKS': '0',
           'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_GRAFT_FILE': '/dev/null', 'GIT_TERMINAL_PROMPT': '0'}
    result = subprocess.run(['/usr/bin/git', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
                             '-c', 'core.hooksPath=/dev/null', '-C', str(root), *arguments],
                            env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=10)
    need(result.returncode == 0 and len(result.stdout) <= 1024 * 1024, 'source_git')
    return result.stdout


def load_owner():
    need(git(FLEET, 'rev-parse', 'HEAD').decode().strip() == FLEET_COMMIT
         and not git(FLEET, 'status', '--porcelain', '--untracked-files=all'), 'fleet_source')
    need(git(FLEET, 'remote', 'get-url', 'such-gitea').decode().strip()
         == 'ssh://such-git@git.such.software:2222/such-gitea/such-fleet.git', 'fleet_remote')
    sources = {}
    for relative, digest in FLEET_FILES.items():
        raw = read_owned(FLEET / relative, 256 * 1024)
        need(hashlib.sha256(raw).hexdigest() == digest
             and git(FLEET, 'show', FLEET_COMMIT + ':' + relative) == raw, 'fleet_owner')
        sources[relative] = raw
    profile_name = 'lib.vaultwarden_operator_profile'
    existing = sys.modules.get(profile_name)
    need(existing is None, 'profile_module_already_loaded')
    profile = types.ModuleType(profile_name)
    profile.__file__ = str(FLEET / 'scripts/lib/vaultwarden_operator_profile.py')
    exec(compile(sources['scripts/lib/vaultwarden_operator_profile.py'], profile.__file__, 'exec'), vars(profile))
    sys.modules[profile_name] = profile
    owner = types.ModuleType('fixed_mac_alice_custody_owner')
    owner.__file__ = str(FLEET / 'scripts/enroll-smirk-test-wallet-custody.py')
    exec(compile(sources['scripts/enroll-smirk-test-wallet-custody.py'], owner.__file__, 'exec'), vars(owner))
    need(owner.require_protected_profile is profile.require_protected_profile, 'profile_module_changed')
    return owner


def public_metadata(fingerprint):
    # This describes the original enrollment, not a new Mac wallet or recovery root.
    return {'app_id': 'smirk', 'purpose': 'dedicated_e2e_wallet_custody', 'network': 'mainnet',
            'owner': 'jw acting for Such Software', 'role': 'alice', 'public_wallet_fingerprint': fingerprint,
            'source_host': 'jw-laptop', 'source_preserved': True,
            'password_purpose': 'new_native_profile_and_archive', 'password_version': 1,
            'existing_profile_password_match': 'not_claimed', 'recovery_status': 'unproven'}


def stable_item(item):
    need(type(item) is dict and type(item.get('id')) is str and GUID.fullmatch(item['id'])
         and type(item.get('revisionDate')) is str
         and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z', item['revisionDate'])
         and item.get('deletedDate') is None and item.get('archivedDate') is None
         and item.get('isDeleted', False) is False and item.get('isArchived', False) is False
         and item.get('active', True) is True, 'item_identity')
    return item['id'], item['revisionDate']


def read_alice_mnemonic(owner, call, row):
    """Fixed reviewed getter composition. No field, wallet, item, or role selector."""
    fingerprint = row['walletFingerprint']
    first = owner.guarded_scope(call, row, row['collectionId'])
    need(first['aclQualified'] is True and first['collection']['name'] == COLLECTION, 'alice_scope')
    scope = {'organizationId': row['organizationId'], 'collectionIds': [row['collectionId']], 'folderId': None}
    fixed = owner.PURPOSES['alice']
    need(fixed == {'title': TITLE, 'collection': COLLECTION,
                   'fields': ('mnemonic', 'native_profile_password_v1')}, 'alice_spec')
    spec = dict(fixed, metadata=public_metadata(fingerprint))
    item, second, values = None, None, {}
    try:
        item = owner.target_item(call, spec, scope)
        before = stable_item(item)
        values = owner.exact_item(item, spec, scope)
        need(hmac.compare_digest(owner.public_fingerprint(values['mnemonic']), fingerprint), 'alice_fingerprint')
        second = owner.decode(call(['get', 'item', before[0]]))
        need(stable_item(second) == before, 'item_changed')
        owner.exact_item(second, spec, scope, values)
        owner.guarded_scope(call, row, row['collectionId'])
        phrase = values['mnemonic']
        need(type(phrase) is str and phrase.isascii() and phrase == ' '.join(phrase.split(' '))
             and len(phrase.split(' ')) in (12, 15, 18, 21, 24)
             and all(re.fullmatch('[a-z]+', word) for word in phrase.split(' ')), 'mnemonic_shape')
        result = bytearray(phrase.encode('ascii'))
        need(0 < len(result) <= 1024, 'mnemonic_bound')
        return result
    finally:
        values.clear()
        if isinstance(item, dict): item.clear()
        if isinstance(second, dict): second.clear()


def allowed_cli(args, organization):
    if args in (['--version'], ['status'], ['sync'], ['list', 'organizations']): return True
    if args in (['list', 'org-collections', '--organizationid', organization],
                ['list', 'org-members', '--organizationid', organization],
                ['list', 'items', '--search', TITLE, '--organizationid', organization]): return True
    if len(args) == 5 and args[:2] == ['get', 'org-collection'] and args[3:] == ['--organizationid', organization]:
        return type(args[2]) is str and bool(GUID.fullmatch(args[2]))
    return len(args) == 3 and args[:2] == ['get', 'item'] and type(args[2]) is str and bool(GUID.fullmatch(args[2]))


def frame_identity(fd, path):
    need(type(fd) is int and fd > 2, 'private_channel')
    need(path.resolve(strict=True) == path and path.parent.resolve(strict=True) == path.parent, 'private_channel')
    parent, entry, actual = path.parent.stat(), path.lstat(), os.fstat(fd)
    need(stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.getuid() and stat.S_IMODE(parent.st_mode) == 0o700
         and stat.S_ISFIFO(entry.st_mode) and identity(entry) == identity(actual)
         and actual.st_uid == os.getuid() and actual.st_nlink == 1 and stat.S_IMODE(actual.st_mode) == 0o600
         and fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE == os.O_WRONLY, 'private_channel')
    return actual.st_dev, actual.st_ino, actual.st_uid, actual.st_mode


def deliver(fd, path, phrase, owner):
    channel = frame_identity(fd, path)
    frame = bytearray(struct.pack('>I', len(phrase))) + phrase
    flags = fcntl.fcntl(fd, fcntl.F_GETFL)
    try:
        need(4 < len(frame) <= 1028 and len(frame) <= os.fpathconf(fd, 'PC_PIPE_BUF'), 'frame_bound')
        fcntl.fcntl(fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)
        deadline = time.monotonic() + 5
        while True:
            owner.check_canceled()
            need(time.monotonic() < deadline and frame_identity(fd, path) == channel, 'channel_changed')
            if not select.select([], [fd], [], 0.1)[1]: continue
            try:
                need(os.write(fd, frame) == len(frame), 'frame_short')
                return
            except BlockingIOError: continue
    finally:
        wipe(frame)
        fcntl.fcntl(fd, fcntl.F_SETFL, flags)


def validate_enrollment(raw, expected_sha):
    need(hashlib.sha256(raw).hexdigest() == expected_sha, 'enrollment_changed')
    value = decode(raw)
    need(type(value) is dict and value.get('schema') == 1
         and value.get('kind') == 'smirk-wallet-custody-result'
         and value.get('state') == 'custody-verified' and value.get('sourcePreserved') is True
         and all(value.get(k) is False for k in
                 ('secretValuesIncluded', 'credentialDigestsIncluded', 'liveIdsIncluded')), 'enrollment_binding')
    alice = [v for v in value.get('wallets', []) if type(v) is dict and v.get('role') == 'alice']
    need(len(alice) == 1 and alice[0].get('state') in ('custody-persisted', 'existing-verified'), 'enrollment_alice')


def prepare(run_id=None):
    """Metadata and source only. This does not acquire the CLI profile or values."""
    selected = selection(run_id)
    need(sys.platform == 'darwin' and Path.home() == Path('/Users/jw'), 'mac_owner_required')
    raw = read_owned(review_path(selected['reviewId']), private=True)
    need(hashlib.sha256(raw).hexdigest() == selected['reviewSha256'], 'review_changed')
    row = validate_review(decode(raw), platform=sys.platform, home=Path.home(), now=int(time.time()))
    need(row['purpose'] == selected['purpose'] and row['reviewId'] == selected['reviewId'], 'review_purpose_binding')
    head = git(ROOT, 'rev-parse', 'HEAD').decode().strip()
    need(re.fullmatch('[0-9a-f]{40}', head) and not git(ROOT, 'status', '--porcelain', '--untracked-files=all'), 'source_clean')
    for field in ('consumer', 'controller'):
        path = Path(row[field + 'Path'])
        source = read_owned(path, 512 * 1024)
        need(hashlib.sha256(source).hexdigest() == row[field + 'Sha256']
             and git(ROOT, 'show', head + ':' + str(path.relative_to(ROOT))) == source, 'consumer_source')
    source = read_owned(Path(__file__).resolve(), 128 * 1024)
    need(git(ROOT, 'show', head + ':scripts/mac-alice-outbox-custody.py') == source, 'reader_source')
    owner = load_owner()
    try:
        owner.require_no_core_dumps()
        validate_enrollment(read_owned(Path(row['enrollmentPath']), private=True), row['enrollmentSha256'])
        cli = owner.cli_snapshot()
    except BaseException as error:
        cause = public_owner_failure(owner, error)
        if cause is not None:
            raise Refusal(cause) from None
        raise
    need(cli['sha256'] == row['cliSha256'], 'cli_binding')
    record = {'schema': 1, 'purpose': row['purpose'], 'sourceCommit40': head,
              'readerSha256': hashlib.sha256(source).hexdigest(),
              'reviewSha256': selected['reviewSha256'], 'cli': cli,
              'financialAuthority': False, 'credentialValuesIncluded': False}
    _PREPARED[owner] = (row, record, json.dumps([row, record], sort_keys=True, separators=(',', ':')))
    return owner, row, record


def read_in_session(owner, row, record, fd):
    """Private reader half only. Parent must hold the frame until actual Vault retirement."""
    selected = selection(row.get('reviewId'))
    saved = _PREPARED.pop(owner, None)
    need(saved is not None and saved[0] is row and saved[1] is record
         and saved[2] == json.dumps([row, record], sort_keys=True, separators=(',', ':'))
         and selected['reviewSha256'] == record['reviewSha256']
         and selected['purpose'] == row['purpose'] == record['purpose'], 'prepared_owner_required')
    path = Path(row['runDirectory']) / 'alice-mnemonic.fifo'
    private_path(path.parent)
    private_path(path)
    frame_identity(fd, path)  # Files, stdout and foreign channels fail before profile access.
    os.set_inheritable(fd, False)
    profile = owner.require_protected_profile()
    executable = owner.require_same_cli(record['cli'])
    need(os.environ.get('APP_TENANT_BW') == record['cli']['selection'], 'session_cli')
    session = os.environ.get('BW_SESSION', '')
    need(20 <= len(session) <= 65536 and not any(c in session for c in ('\r', '\n', '\0')), 'bounded_session_required')
    env = {k: os.environ[k] for k in ('HOME', 'PATH', 'LANG', 'LC_ALL', 'SSL_CERT_FILE') if k in os.environ}
    env.update(BITWARDENCLI_APPDATA_DIR=str(profile), BW_SESSION=session)
    buffers, phrase = [], bytearray()
    deadline = time.monotonic() + 300
    def call(args, payload=None):
        need(payload is None and type(args) is list and allowed_cli(args, row['organizationId']), 'cli_readonly')
        need(time.monotonic() < deadline, 'reader_deadline')
        owner.check_canceled()
        owner.require_same_cli(record['cli'])
        raw = bytearray(owner.bounded_cli(executable, args, env))
        buffers.append(raw)
        return raw
    try:
        with owner.cancellation_owner():
            need(call(['--version']).decode('ascii').strip() == row['cliVersion'], 'cli_version')
            need(owner.decode(call(['status'])).get('status') == 'unlocked', 'session_locked')
            phrase = read_alice_mnemonic(owner, call, row)
            # Reread admitted public bytes, never adopt a successor mid-read.
            need(selection(row['reviewId'])['reviewSha256'] == record['reviewSha256']
                 and hashlib.sha256(read_owned(review_path(row['reviewId']), private=True)).hexdigest() == record['reviewSha256']
                 and git(ROOT, 'rev-parse', 'HEAD').decode().strip() == record['sourceCommit40']
                 and not git(ROOT, 'status', '--porcelain', '--untracked-files=all'), 'source_changed')
            owner.require_same_cli(record['cli'])
            owner.check_canceled()
            need(time.monotonic() < deadline, 'reader_deadline')
            deliver(fd, path, phrase, owner)
    finally:
        wipe(phrase)
        for raw in buffers: wipe(raw)
        env.clear()
        session = ''
        os.environ.pop('BW_SESSION', None)


def require_retired_delivery(frame, *, wrapper_exit, group_known, group_present, forced, canceled):
    """Pure prerequisite for the existing controller, not a retirement observation or grant."""
    need(type(frame) is bytearray and 4 < len(frame) <= 1028, 'frame_bound')
    count = struct.unpack('>I', frame[:4])[0]
    need(count == len(frame) - 4 and 0 < count <= 1024
         and not any(c in frame[4:] for c in (0, 10, 13)), 'frame_shape')
    need(type(wrapper_exit) is int and wrapper_exit == 0 and group_known is True
         and group_present is False and forced is False and canceled is False, 'retirement_unproven')
    # The exact pinned wrapper makes failed relock nonzero. The actual controller must
    # obtain all these facts from its owned child, and recheck the fixed Node before I/O.
    return None


def main(argv=None):
    # The actual local parent and its final private-frame delivery are not yet qualified.
    # Do not promote a source-selected reader into a standalone mnemonic getter.
    raise Refusal('local_parent_not_qualified')


if __name__ == '__main__':
    try:
        main()
    except BaseException as error:
        cause = error.cause if type(error) is Refusal else 'custody_or_io_refused'
        print(json.dumps({'schema': 1, 'state': 'refused', 'cause': cause,
                          'credentialValuesIncluded': False, 'financialAuthority': False}), file=sys.stderr)
        raise SystemExit(1) from None
