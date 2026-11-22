#!/usr/bin/env python3
"""Fixed Alice password read. No enrollment, wallet, signing, or financial authority."""
from __future__ import annotations
import argparse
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

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[3]
FLEET = Path('/home/jw/src/such-fleet.worktrees/smirk-funded-recovery-20261104')
FLEET_COMMIT = 'c80fb0cc94432dd91a592c7ea769e45cae40dbb7'
OWNER = FLEET / 'scripts/enroll-smirk-test-wallet-custody.py'
OWNER_SHA256 = 'f45735bccdccc247def78a157b80ae27c38751c41f11681d6898b2758e02d899'
ENROLLMENT = Path('/home/jw/Build/smirk-custody-enrollment-preparation-20261026/enrollment-result-r1.json')
ENROLLMENT_SHA256 = 'ecc13f67837541e0d2b5c02d2500b428d06429d874dd3bce9969c802c54e3463'
POLICY = ROOT / 'scripts/lib/native-cancellation-recovery-policy.mjs'
CORE = ROOT / 'packages/core/src/swaps/basicswap/cancellation-bridge.ts'
HEX32 = re.compile(r'[0-9a-f]{64}')
GUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
TITLE = 'prod/apps/smirk/test-wallet-alice'
COLLECTION = 'prod/apps/smirk/test-wallet-custody'
_OWNER_FOR_DIAGNOSTICS = None
BUDGET = Path(__file__).resolve().with_name('native-ltc-recovery-budget.json')
_READER_PHASE = 'not-started'
CLI_PHASES = {('--version',): 'version', ('status',): 'status', ('sync',): 'sync',
              ('list', 'organizations'): 'organizations', ('list', 'org-collections'): 'collections',
              ('list', 'org-members'): 'members', ('get', 'org-collection'): 'collection',
              ('list', 'items'): 'item-search', ('get', 'item'): 'item-read'}

class Refusal(Exception):
    def __init__(self, cause):
        super().__init__('Fixed recovery password read refused.')
        self.cause = cause

def need(condition, cause):
    if not condition:
        raise Refusal(cause)

def digest(value):
    return hashlib.sha256(value).hexdigest()

def pairs(rows):
    out = {}
    for key, value in rows:
        need(key not in out and key != '__proto__', 'json_fields')
        out[key] = value
    return out

def decode(raw):
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=lambda _: (_ for _ in ()).throw(Refusal('json_number')))

def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()

def identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)

def read_owned(path, limit=65536, private=False):
    need(path.is_absolute() and path.resolve(strict=True) == path, 'file_path')
    before = path.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and before.st_nlink == 1
         and not before.st_mode & (0o077 if private else 0o022) and 0 < before.st_size <= limit, 'file_custody')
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

def source_selection():
    """The generated null closes before host, CLI, admission, or custody reads."""
    raw = read_owned(POLICY)
    match = re.fullmatch(r'// Projection of scripts/project-cancellation-recovery-network\.mjs\. Do not edit\.\n'
                         r'export const nativeCancellationRecoveryNetwork = (null|Object\.freeze\((\{[\s\S]*\})\));\n', raw.decode())
    need(match is not None, 'network_projection')
    need(match[1] != 'null', 'admission_closed')
    network = decode(match[2])
    need(type(network) is dict and set(network) == {'schema', 'admissionSha256', 'reviewSha256', 'backendUrl', 'walletFingerprint', 'clientSource40'}
         and network['schema'] == 1 and all(type(network[k]) is str and HEX32.fullmatch(network[k])
         for k in ('admissionSha256', 'reviewSha256', 'walletFingerprint')), 'network_projection')
    core = read_owned(CORE, 512 * 1024)
    declarations = list(re.finditer(r'export const nativeLtcCancellationAdmission\s*:\s*NativeLtcCancellationAdmission\s*\|\s*null\s*=\s*', core.decode()))
    need(len(declarations) == 1, 'core_selection')
    text = core.decode()[declarations[0].end():]
    # The activation projector must emit JSON literals, never executable source.
    admission, end = json.JSONDecoder(object_pairs_hook=pairs, parse_constant=lambda _: (_ for _ in ()).throw(Refusal('json_number'))).raw_decode(text)
    need(text[end:].startswith(';') and type(admission) is dict, 'core_selection')
    need(digest(canonical(admission)) == network['admissionSha256'] and admission.get('reviewSha256') == network['reviewSha256']
         and admission.get('backendUrl') == network['backendUrl'] and type(admission.get('subject')) is dict
         and admission['subject'].get('walletFingerprint') == network['walletFingerprint']
         and admission['subject'].get('clientSource40') == network['clientSource40'], 'core_projection_changed')
    return network, {'policySha256': digest(raw), 'coreSha256': digest(core)}

def git(root, *args):
    env = {'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin', 'LANG': 'C', 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_OPTIONAL_LOCKS': '0'}
    result = subprocess.run(['/usr/bin/git', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.hooksPath=/dev/null', '-C', str(root), *args],
                            env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10)
    need(result.returncode == 0 and len(result.stdout) <= 1024 * 1024, 'source_git')
    return result.stdout

def source_pins(network_pins):
    need(sys.platform.startswith('linux') and Path.home() == Path('/home/jw'), 'linux_owner_required')
    head = git(ROOT, 'rev-parse', 'HEAD').decode().strip()
    need(re.fullmatch(r'[0-9a-f]{40}', head) and not git(ROOT, 'status', '--porcelain', '--untracked-files=all'), 'source_clean')
    need(git(FLEET, 'rev-parse', 'HEAD').decode().strip() == FLEET_COMMIT and not git(FLEET, 'status', '--porcelain', '--untracked-files=all'), 'fleet_source')
    need(git(FLEET, 'remote', 'get-url', 'such-gitea').decode().strip() == 'ssh://such-git@git.such.software:2222/such-gitea/such-fleet.git', 'fleet_remote')
    owner = read_owned(OWNER, 256 * 1024)
    need(digest(owner) == OWNER_SHA256 and git(FLEET, 'show', FLEET_COMMIT + ':scripts/enroll-smirk-test-wallet-custody.py') == owner, 'fleet_owner')
    reader = read_owned(Path(__file__).resolve(), 128 * 1024)
    need(git(ROOT, 'show', head + ':packages/e2e/scripts/native-ltc-recovery-password.py') == reader, 'reader_source')
    return {'sourceRoot': str(ROOT), 'sourceCommit40': head, 'readerSha256': digest(reader), 'fleetRoot': str(FLEET), 'fleetCommit40': FLEET_COMMIT,
            'ownerSha256': OWNER_SHA256, **network_pins}

def load_owner():
    global _OWNER_FOR_DIAGNOSTICS
    raw = read_owned(OWNER, 256 * 1024)
    need(digest(raw) == OWNER_SHA256, 'fleet_owner')
    owner = types.ModuleType('fixed_recovery_custody_owner')
    owner.__file__ = str(OWNER)
    exec(compile(raw, str(OWNER), 'exec'), vars(owner))
    module = sys.modules.get('lib.vaultwarden_operator_profile')
    need(module is not None and Path(module.__file__).resolve() == FLEET / 'scripts/lib/vaultwarden_operator_profile.py', 'fleet_profile_module')
    _OWNER_FOR_DIAGNOSTICS = owner
    return owner

def enrollment_binding(role='alice'):
    need(role in ('alice', 'bob'), 'enrollment_role')
    raw = read_owned(ENROLLMENT, private=True)
    need(digest(raw) == ENROLLMENT_SHA256, 'enrollment_changed')
    value = decode(raw)
    need(type(value) is dict and value.get('schema') == 1 and value.get('kind') == 'smirk-wallet-custody-result'
         and value.get('state') == 'custody-verified' and value.get('sourcePreserved') is True
         and all(value.get(k) is False for k in ('secretValuesIncluded', 'credentialDigestsIncluded', 'liveIdsIncluded')), 'enrollment_binding')
    selected = [v for v in value.get('wallets', []) if type(v) is dict and v.get('role') == role]
    need(len(selected) == 1 and selected[0].get('state') in ('custody-persisted', 'existing-verified'), 'enrollment_role_missing')

def local_binding(network, network_pins):
    pins = source_pins(network_pins)
    owner = load_owner()
    owner.require_no_core_dumps()
    enrollment_binding()
    row = owner.admission()  # Metadata only, including source-file identity. Never read_seed.
    need(row['publicFingerprints']['alice'] == network['walletFingerprint'], 'alice_fingerprint')
    cli = owner.cli_snapshot()
    need(cli['sha256'] == row['cliSha256'], 'cli_admission')
    record = {'schema': 1, 'kind': 'native-ltc-recovery-password-preflight', 'selection': network, 'pins': pins,
              'enrollmentSha256': ENROLLMENT_SHA256, 'cli': cli, 'cliVersion': row['cliVersion'], 'role': 'alice', 'credentialValuesIncluded': False}
    return owner, row, record

def public_metadata(fingerprint, role='alice'):
    need(role in ('alice', 'bob'), 'password_role')
    return {'app_id': 'smirk', 'purpose': 'dedicated_e2e_wallet_custody', 'network': 'mainnet', 'owner': 'jw acting for Such Software', 'role': role,
            'public_wallet_fingerprint': fingerprint, 'source_host': 'jw-laptop', 'source_preserved': True,
            'password_purpose': 'new_native_profile_and_archive', 'password_version': 1, 'existing_profile_password_match': 'not_claimed', 'recovery_status': 'unproven'}

def allowed_cli(args, organization, role='alice'):
    if role not in ('alice', 'bob'): return False
    title = 'prod/apps/smirk/test-wallet-' + role
    if args in (['--version'], ['status'], ['sync']):
        return True
    if args == ['list', 'organizations']:
        return True
    if args in (['list', 'org-collections', '--organizationid', organization], ['list', 'org-members', '--organizationid', organization],
                ['list', 'items', '--search', title, '--organizationid', organization]):
        return True
    if len(args) == 5 and args[:2] == ['get', 'org-collection'] and args[3:] == ['--organizationid', organization]:
        return type(args[2]) is str and bool(GUID.fullmatch(args[2]))
    return len(args) == 3 and args[:2] == ['get', 'item'] and type(args[2]) is str and bool(GUID.fullmatch(args[2]))

def stable_item(item):
    need(type(item) is dict and type(item.get('id')) is str and GUID.fullmatch(item['id'])
         and type(item.get('revisionDate')) is str and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z', item['revisionDate']), 'item_identity')
    need(item.get('deletedDate') is None and item.get('archivedDate') is None and item.get('isDeleted', False) is False
         and item.get('isArchived', False) is False and item.get('active', True) is True, 'item_inactive')
    return item['id'], item['revisionDate']

def read_wallet(owner, call, row, fingerprint, role):
    need(role in ('alice', 'bob'), 'password_role')
    """Fresh fixed title and scope, then independent stable-ID readback. No historical ID is invented."""
    call(['sync'])
    first = owner.observe_scope(call, row['reviewedAdminIds'])
    need(first['organizationId'] == row['organizationId'] and first['aclQualified'] is True and type(first['collection']) is dict
         and first['collection']['name'] == COLLECTION and first['collection']['organizationId'] == row['organizationId'], 'wallet_scope')
    collection = first['collection']['id']
    need(type(collection) is str and GUID.fullmatch(collection) and (row['collectionId'] is None or row['collectionId'] == collection), 'collection_binding')
    owner.guarded_scope(call, row, collection)
    scope = {'organizationId': row['organizationId'], 'collectionIds': [collection], 'folderId': None}
    fixed = owner.PURPOSES[role]
    need(fixed == {'title': 'prod/apps/smirk/test-wallet-' + role, 'collection': COLLECTION, 'fields': ('mnemonic', 'native_profile_password_v1')}, 'wallet_spec')
    spec = dict(fixed, metadata=public_metadata(fingerprint, role))
    item = owner.target_item(call, spec, scope)
    identity_before = stable_item(item)
    values = owner.exact_item(item, spec, scope)
    try:
        need(hmac.compare_digest(owner.public_fingerprint(values['mnemonic']), fingerprint), 'wallet_credential')
        second = owner.decode(call(['get', 'item', identity_before[0]]))
        try:
            need(stable_item(second) == identity_before, 'item_changed')
            owner.exact_item(second, spec, scope, values)
            owner.guarded_scope(call, row, collection)
            password = bytearray(values['native_profile_password_v1'].encode('utf-8'))
            try:
                need(0 < len(password) <= 1024 and not any(v in password for v in (0, 10, 13)), 'password_shape')
                return password
            except BaseException:
                password[:] = b'\0' * len(password)
                raise
        finally:
            if isinstance(second, dict):
                second.clear()
    finally:
        item.clear()
        values.clear()

def read_alice(owner, call, row, fingerprint):
    return read_wallet(owner, call, row, fingerprint, 'alice')

def session_budget():
    value = decode(read_owned(BUDGET))
    keys = {'schema', 'fleetCommit40', 'wrapperSha256', 'unlockSeconds', 'operationSeconds', 'wrapperOverheadSeconds', 'retirementSeconds', 'deliverySeconds', 'handoffSeconds'}
    need(type(value) is dict and set(value) == keys and type(value['schema']) is int and value['schema'] == 1 and value['fleetCommit40'] == FLEET_COMMIT
         and type(value['wrapperSha256']) is str and HEX32.fullmatch(value['wrapperSha256']), 'session_budget')
    for key in keys - {'schema', 'fleetCommit40', 'wrapperSha256'}:
        need(type(value[key]) is int and 0 < value[key] <= 1800, 'session_budget')
    need(value['operationSeconds'] == 300 and value['wrapperOverheadSeconds'] <= 120
         and value['retirementSeconds'] <= 40 and value['deliverySeconds'] <= 5 and value['handoffSeconds'] <= 30, 'session_budget')
    # The ordinary pinned wrapper does not individually bound status/sync/lock.
    # This aggregate allowance stays finite; exceeding it is uncertainty, never proven lock.
    wrapper = value['unlockSeconds'] + value['operationSeconds'] + value['wrapperOverheadSeconds']
    return dict(value, wrapperSeconds=wrapper, browserSeconds=wrapper + value['retirementSeconds'] + value['deliverySeconds'] + value['handoffSeconds'])


def validate_session_budget():
    value = session_budget()
    wrapper = read_owned(FLEET / 'scripts/vaultwarden-ops-session.sh', 256 * 1024)
    need(digest(wrapper) == value['wrapperSha256'], 'session_wrapper_source')
    assignments = re.findall(rb'^unlock_window_seconds=([0-9]+)$', wrapper, re.MULTILINE)
    need(len(assignments) == 1 and int(assignments[0]) == value['unlockSeconds'], 'session_unlock_budget')
    return value


def progress_phase_valid(phase):
    allowed = {'reader-start', 'reader-preflight', 'protected-profile', 'cli-identity', 'session-validation', 'source-revalidation', 'password-frame-written'}
    allowed.update('cli-' + name + '-' + stage for name in CLI_PHASES.values() for stage in ('start', 'complete'))
    return type(phase) is str and phase in allowed


def progress(phase):
    global _READER_PHASE
    need(progress_phase_valid(phase), 'reader_progress')
    _READER_PHASE = phase
    print(json.dumps({'schema': 1, 'state': 'reader-progress', 'phase': phase}, separators=(',', ':')), flush=True)


def fifo_identity(fd):
    need(type(fd) is int and fd > 2, 'password_channel')
    info = os.fstat(fd)
    need(stat.S_ISFIFO(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077
         and fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE == os.O_WRONLY, 'password_channel')
    return info.st_dev, info.st_ino, info.st_uid, info.st_mode

def deliver(fd, password, owner):
    channel = fifo_identity(fd)
    frame = bytearray(struct.pack('>I', len(password))) + password
    flags = fcntl.fcntl(fd, fcntl.F_GETFL)
    try:
        need(len(frame) <= os.fpathconf(fd, 'PC_PIPE_BUF'), 'password_channel_bound')
        fcntl.fcntl(fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)
        end = time.monotonic() + 30
        while True:
            owner.check_canceled()
            need(time.monotonic() < end and fifo_identity(fd) == channel, 'password_channel_changed')
            if not select.select([], [fd], [], 0.1)[1]:
                continue
            try:
                need(os.write(fd, frame) == len(frame), 'password_channel_short')
                return
            except BlockingIOError:
                continue
    finally:
        frame[:] = b'\0' * len(frame)
        fcntl.fcntl(fd, fcntl.F_SETFL, flags)

def read_in_session(owner, row, record, fd, *, stock=False, private_p8=False):
    need(not (stock and private_p8), 'password_purpose_conflict')
    role = record['selection']['walletRole'] if private_p8 else 'alice'
    need(role in ('alice', 'bob'), 'password_role')
    if private_p8:
        current_owner, current_row, current_record = p8_local_binding(Path(record['reviewPath']), record['reviewSha256'])
        need(owner is current_owner and row == current_row and record == current_record, 'p8_read_binding')
    if stock:
        current_owner, current_row, current_record = stock_local_binding(record['selection']['remoteReviewSha256'])
        need(owner is current_owner and row == current_row and record == current_record, 'stock_read_binding')
    fifo_identity(fd)  # Refuse stdout, files, and foreign pipes before touching the CLI profile.
    os.set_inheritable(fd, False)  # Only this reader may write the channel, never a CLI exec.
    progress('protected-profile')
    profile = owner.require_protected_profile()
    cli = record['cli']
    progress('cli-identity')
    executable = owner.require_same_cli(cli)
    need(os.environ.get('APP_TENANT_BW') == cli['selection'], 'session_cli')
    session = os.environ.get('BW_SESSION', '')
    need(20 <= len(session) <= 65536 and not any(v in session for v in ('\r', '\n', '\0')), 'bounded_session_required')
    env = {key: os.environ[key] for key in ('HOME', 'PATH', 'LANG', 'LC_ALL', 'SSL_CERT_FILE') if key in os.environ}
    env.update(BITWARDENCLI_APPDATA_DIR=str(profile), BW_SESSION=session)
    buffers, password = [], bytearray()
    def call(args, payload=None):
        need(payload is None and type(args) is list and allowed_cli(args, row['organizationId'], role), 'cli_readonly')
        owner.check_canceled()
        category = CLI_PHASES.get(tuple(args), CLI_PHASES.get(tuple(args[:2])))
        need(category is not None, 'cli_readonly')
        progress('cli-identity')
        owner.require_same_cli(cli)
        progress('cli-' + category + '-start')
        raw = bytearray(owner.bounded_cli(executable, args, env))
        buffers.append(raw)
        progress('cli-' + category + '-complete')
        return raw
    try:
        with owner.cancellation_owner():
            progress('session-validation')
            need(call(['--version']).decode('ascii').strip() == row['cliVersion'], 'cli_version')
            need(owner.decode(call(['status'])).get('status') == 'unlocked', 'session_locked')
            password = read_wallet(owner, call, row, record['selection']['walletFingerprint'], role)
            progress('source-revalidation')
            owner.require_same_cli(cli)
            if private_p8:
                current_owner, current_row, current_record = p8_local_binding(Path(record['reviewPath']), record['reviewSha256'])
                need(owner is current_owner and row == current_row and record == current_record, 'p8_read_binding')
            elif stock:
                current_owner, current_row, current_record = stock_local_binding(record['selection']['remoteReviewSha256'])
                need(owner is current_owner and row == current_row and record == current_record, 'stock_read_binding')
            else:
                current_network, current_pins = source_selection()
                need(current_network == record['selection'] and source_pins(current_pins) == record['pins'], 'source_changed')
            enrollment_binding(role)
            need(owner.admission() == row, 'custody_admission_changed')
            owner.check_canceled()
            deliver(fd, password, owner)
            progress('password-frame-written')
    finally:
        password[:] = b'\0' * len(password)
        for raw in buffers:
            raw[:] = b'\0' * len(raw)
        env.clear()
        session = ''
        os.environ.pop('BW_SESSION', None)


# Separate original-browser password purpose. Legacy cancellation selection is unchanged.
STOCK_PURPOSE = 'original-alice-browser-stock-funding'
STOCK_SELECTION = ROOT / 'scripts/controlled-browser-stock-funding-password-selection.json'
STOCK_FLEET = Path('/home/jw/src/such-fleet-controlled-browser-funding-20261109')
STOCK_FLEET_COMMIT = '8f7e42b1ab411548635a3b3c2fb35235a828f40a'
STOCK_PROFILE = Path('/home/jw/Build/smirk-first-native-r6-case-20261027/alice-profile-r1')
STOCK_NODE = Path('/usr/bin/node')
STOCK_PYTHON = Path('/home/jw/src/such-fleet/.venv/bin/python')
STOCK_CONSUMER = ROOT / 'scripts/controlled-browser-stock-funding-remote-owner.mjs'
STOCK_CONTROLLER = ROOT / 'scripts/controlled-browser-stock-funding-remote-controller.py'
STOCK_FILES = {
    'scripts/enroll-smirk-test-wallet-custody.py': OWNER_SHA256,
    'scripts/lib/vaultwarden_operator_profile.py': '5119c822f702842bd45c096fed6df142e214649b11e5cc7b15c896e37e4a9f79',
    'scripts/vaultwarden-ops-session.sh': '1589a0b2aca921261a2cbb5fbdb71b6a74d4e4ac820e7ed67c8777212c246c2c',
    'scripts/lib/vaultwarden-session.sh': '765c37d635693bfdfcd5e0d136ae5444bda00c4557bbadf97d84cef3f78f3a95',
}
_STOCK_OWNER = None


def stock_selections():
    value = decode(read_owned(STOCK_SELECTION, 16384))
    rows = value if type(value) is list else [value]
    need(0 < len(rows) <= 4, 'stock_source_closed')
    keys = {'schema', 'purpose', 'remoteReviewSha256', 'walletFingerprint', 'nodeSha256',
            'pythonSha256', 'readerSha256', 'consumerSha256', 'extensionId', 'profileIdentitySha256'}
    seen = set()
    for row in rows:
        need(type(row) is dict and set(row) == keys and type(row['schema']) is int
             and row['schema'] == 1 and row['purpose'] == STOCK_PURPOSE, 'stock_source_closed')
        need(type(row['extensionId']) is str and re.fullmatch('[a-p]{32}', row['extensionId'])
             and all(type(row[k]) is str and HEX32.fullmatch(row[k]) and row[k] != '0' * 64
                     for k in keys - {'schema', 'purpose', 'extensionId'}), 'stock_source_selection')
        need(row['remoteReviewSha256'] not in seen, 'stock_source_duplicate_review')
        seen.add(row['remoteReviewSha256'])
    return rows


def stock_selection(expected=None):
    rows = stock_selections()
    if expected is None:
        need(len(rows) == 1, 'stock_explicit_review_required')
        return rows[0]
    need(type(expected) is str and HEX32.fullmatch(expected), 'stock_review_reference')
    matches = [row for row in rows if row['remoteReviewSha256'] == expected]
    need(len(matches) == 1, 'stock_review_not_selected')
    return matches[0]


def stock_image(path, limit):
    # System-owned interpreters are admitted by exact bytes, never a caller's PATH.
    need(path.is_absolute() and path.resolve(strict=True) == path, 'stock_image_path')
    before = path.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_uid in (0, os.getuid())
         and not before.st_mode & 0o022 and 0 < before.st_size <= limit, 'stock_image_custody')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        need(identity(os.fstat(fd)) == identity(before), 'stock_image_changed')
        value = hashlib.sha256(); total = 0
        while total <= before.st_size:
            chunk = os.read(fd, min(65536, before.st_size + 1 - total))
            if not chunk: break
            total += len(chunk); value.update(chunk)
        need(total == before.st_size and identity(os.fstat(fd)) == identity(before)
             and identity(path.lstat()) == identity(before), 'stock_image_changed')
        return value.hexdigest()
    finally:
        os.close(fd)


def stock_source_pins(selection):
    return _password_source_pins(selection, STOCK_CONSUMER, STOCK_CONTROLLER, STOCK_SELECTION)


def _require_stock_fleet_source():
    need(STOCK_FLEET.joinpath('.git').is_dir() and not STOCK_FLEET.joinpath('.git').is_symlink()
         and git(STOCK_FLEET, 'rev-parse', 'HEAD').decode().strip() == STOCK_FLEET_COMMIT
         and not git(STOCK_FLEET, 'status', '--porcelain', '--untracked-files=all')
         and git(STOCK_FLEET, 'remote', 'get-url', 'such-gitea').decode().strip()
         == 'ssh://such-git@git.such.software:2222/such-gitea/such-fleet.git', 'stock_fleet_source')
    for relative, expected in STOCK_FILES.items():
        raw = read_owned(STOCK_FLEET / relative, 512 * 1024)
        need(digest(raw) == expected and git(STOCK_FLEET, 'show', STOCK_FLEET_COMMIT + ':' + relative) == raw, 'stock_fleet_bytes')


def linux_password_source_pins(selection, consumer, controller, selected_source, python=STOCK_PYTHON):
    need(sys.platform.startswith('linux') and Path.home() == Path('/home/jw'), 'linux_owner_required')
    head = git(ROOT, 'rev-parse', 'HEAD').decode().strip()
    need(re.fullmatch('[0-9a-f]{40}', head) and not git(ROOT, 'status', '--porcelain', '--untracked-files=all'), 'source_clean')
    need(git(ROOT, 'remote', 'get-url', 'such-gitea').decode().strip()
         == 'ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git', 'stock_source_remote')
    pins = {}
    for path, expected, limit in ((Path(__file__).resolve(), selection['readerSha256'], 128 * 1024),
            (consumer, selection['consumerSha256'], 512 * 1024)):
        raw = read_owned(path, limit)
        need(digest(raw) == expected, 'stock_source_image')
        pins[str(path)] = expected
        need(git(ROOT, 'show', head + ':' + str(path.relative_to(ROOT))) == raw, 'stock_tracked_source')
    for path, expected in ((STOCK_NODE.resolve(strict=True), selection['nodeSha256']),
                           (python.resolve(strict=True), selection['pythonSha256'])):
        need(stock_image(path, 128 * 1024 * 1024) == expected, 'stock_runtime_image')
        pins[str(path)] = expected
    for path in (selected_source, controller):
        raw = read_owned(path, 512 * 1024)
        need(git(ROOT, 'show', head + ':' + str(path.relative_to(ROOT))) == raw, 'stock_tracked_source')
        pins[str(path)] = digest(raw)
    return {'sourceRoot': str(ROOT), 'sourceCommit40': head, 'files': pins}


def _password_source_pins(selection, consumer, controller, selected_source):
    pins = linux_password_source_pins(selection, consumer, controller, selected_source)
    _require_stock_fleet_source()
    return {**pins, 'fleetRoot': str(STOCK_FLEET), 'fleetCommit40': STOCK_FLEET_COMMIT}


def stock_owner():
    global _STOCK_OWNER, _OWNER_FOR_DIAGNOSTICS
    path = STOCK_FLEET / 'scripts/enroll-smirk-test-wallet-custody.py'
    raw = read_owned(path, 256 * 1024)
    need(digest(raw) == OWNER_SHA256, 'stock_custody_source')
    existing = sys.modules.get('lib.vaultwarden_operator_profile')
    need(existing is None or Path(existing.__file__).resolve()
         == STOCK_FLEET / 'scripts/lib/vaultwarden_operator_profile.py', 'stock_profile_module')
    if _STOCK_OWNER is None:
        owner = types.ModuleType('fixed_stock_password_custody_owner')
        owner.__file__ = str(path)
        exec(compile(raw, str(path), 'exec'), vars(owner))
        module = sys.modules.get('lib.vaultwarden_operator_profile')
        need(module is not None and Path(module.__file__).resolve()
             == STOCK_FLEET / 'scripts/lib/vaultwarden_operator_profile.py', 'stock_profile_module')
        _STOCK_OWNER = owner
    _OWNER_FOR_DIAGNOSTICS = _STOCK_OWNER
    return _STOCK_OWNER


def stock_local_binding(expected=None):
    selection = stock_selection(expected)  # NULL refuses before platform, profile or CLI access.
    pins = stock_source_pins(selection)
    owner = stock_owner()
    owner.require_no_core_dumps()
    enrollment_binding()
    row = owner.admission()  # Existing Linux source identity and public admission, never read_seed.
    need(row['publicFingerprints']['alice'] == selection['walletFingerprint'], 'stock_alice_fingerprint')
    cli = owner.cli_snapshot()
    need(cli['sha256'] == row['cliSha256'], 'stock_cli_admission')
    return owner, row, {'schema': 1, 'kind': 'stock-browser-password-preflight',
        'purpose': STOCK_PURPOSE, 'selection': selection, 'pins': pins, 'cli': cli,
        'cliVersion': row['cliVersion'], 'enrollmentSha256': ENROLLMENT_SHA256,
        'originalProfile': str(STOCK_PROFILE), 'credentialValuesIncluded': False}


def stock_channel(preflight_path, channel_path, record):
    # The wrapper may use portable-timeout, which deliberately closes inherited FDs.
    # Reopen only the fixed FIFO after authenticating this live owned invocation.
    source = read_owned(STOCK_CONTROLLER, 128 * 1024)
    need(digest(source) == record['pins']['files'][str(STOCK_CONTROLLER)], 'stock_parent_source')
    controller = types.ModuleType('fixed_stock_password_parent')
    controller.__file__ = str(STOCK_CONTROLLER)
    exec(compile(source, str(STOCK_CONTROLLER), 'exec'), vars(controller))
    return _stock_bound_fifo(controller, preflight_path, channel_path, record)


def _stock_bound_fifo(controller, preflight_path, channel_path, record):
    run = preflight_path.parent
    need(preflight_path.name == 'password-preflight.json' and run.name == 'password-parent'
         and run.resolve(strict=True) == run and run.stat().st_uid == os.getuid()
         and stat.S_IMODE(run.stat().st_mode) == 0o700
         and channel_path == run / 'password.fifo', 'stock_channel_path')
    launch = decode(read_owned(run / 'parent-launch.json', private=True))
    binding = decode(read_owned(run / 'local-owner-binding.json', private=True))
    expected = record['selection']['remoteReviewSha256']
    need(type(launch) is dict and set(launch) == {'schema','purpose','reviewSha256','sourceCommit',
         'reviewPath','parent','node','phaseAComplete'} and type(launch['schema']) is int
         and launch['schema'] == 1 and launch['purpose'] == STOCK_PURPOSE
         and launch['reviewSha256'] == expected and launch['sourceCommit'] == record['pins']['sourceCommit40']
         and launch['phaseAComplete'] is True, 'stock_parent_launch')
    review_path = Path(launch['reviewPath'])
    need(review_path.is_absolute() and Path('/home/jw/Build') in review_path.parents
         and review_path.parent / 'password-parent' == run
         and digest(read_owned(review_path, 128 * 1024, private=True)) == expected, 'stock_review_changed')
    need(type(binding) is dict and set(binding) == {'schema','phase','reviewSha256','operator','wrapper'}
         and type(binding['schema']) is int and binding['schema'] == 1
         and binding['phase'] == 'operator-ready' and binding['reviewSha256'] == expected, 'stock_local_binding')
    operator, wrapper = binding['operator'], binding['wrapper']
    need(controller.process_identity(launch['parent']['pid'], controller.command('--run', review_path, expected)) == launch['parent']
         and controller.process_identity(launch['node']['pid'], controller.node_command(review_path, expected), STOCK_NODE) == launch['node']
         and controller.process_identity(operator['pid'], controller.command('--unlock-local', review_path, expected)) == operator
         and operator['pid'] == operator['group'] == operator['session']
         and wrapper['ppid'] == operator['pid'] and wrapper['pid'] == wrapper['group'] == wrapper['session']
         and os.getpgrp() == wrapper['group'], 'stock_live_owners')
    actual = controller.process_identity(wrapper['pid'], expected_image=False)
    need({k:v for k,v in actual.items() if k != 'image'}
         == {k:v for k,v in wrapper.items() if k != 'image'}, 'stock_wrapper_changed')
    return controller.fifo(channel_path, os.O_WRONLY)


def stock_main(argv):
    stock_selections()
    parser = argparse.ArgumentParser(description='Fixed original Alice browser password read.')
    parser.add_argument('--stock-read', action='store_true', required=True)
    parser.add_argument('--preflight-file', type=Path, required=True)
    parser.add_argument('--preflight-sha256', required=True)
    parser.add_argument('--password-fifo', type=Path, required=True)
    args = parser.parse_args(argv)
    need(type(args.preflight_sha256) is str and HEX32.fullmatch(args.preflight_sha256), 'stock_preflight_reference')
    raw = read_owned(args.preflight_file, private=True)
    need(digest(raw) == args.preflight_sha256, 'stock_preflight_changed')
    retained = decode(raw)
    need(type(retained) is dict and type(retained.get('selection')) is dict, 'stock_preflight_changed')
    expected = retained['selection'].get('remoteReviewSha256')
    need(type(expected) is str and HEX32.fullmatch(expected), 'stock_preflight_review')
    owner, row, record = stock_local_binding(expected)
    need(retained == record, 'stock_preflight_changed')
    fd = stock_channel(args.preflight_file, args.password_fifo, record)
    try: read_in_session(owner, row, record, fd, stock=True)
    finally: os.close(fd)

# A distinct, closed custody purpose. This does not select the stock-funding reader.
P8_PURPOSE = 'private-chrome-p8-two-pair-reverse-requester'
P8_ROLES = {'ltc-wow': 'alice', 'btc-xmr': 'bob'}
P8_SELECTION = ROOT / 'scripts/native-p8-alice-password-selection.json'
P8_CONSUMER = ROOT / 'packages/e2e/scripts/native-p8-live.mjs'
P8_CONTROLLER = ROOT / 'scripts/native-p8-alice-controller.py'


def p8_selections():
    value = decode(read_owned(P8_SELECTION, 16384))
    need(type(value)is dict and set(value)=={'schema','purpose','pairs'} and type(value['schema'])is int
         and value['schema']==2 and value['purpose']==P8_PURPOSE and type(value['pairs'])is dict
         and set(value['pairs'])=={'ltc-wow','btc-xmr'}, 'p8_password_source_closed')
    keys = {'schema','purpose','pairId','walletRole','profile','ownerDirectory','case32','walletFingerprint','extensionId','nodeSha256',
            'pythonSha256','readerSha256','consumerSha256','controllerSha256','profileIdentitySha256'}
    for pair,row in value['pairs'].items():
        if row is None:continue
        need(type(row)is dict and set(row)==keys and type(row['schema'])is int and row['schema']==1
             and row['purpose']==P8_PURPOSE and row['pairId']==pair and row['walletRole']==P8_ROLES[pair],'p8_password_selection')
        for key in ('profile','ownerDirectory'):
            need(type(row[key])is str and row[key].startswith('/home/jw/Build/') and len(row[key])<=4096 and Path(row[key]).as_posix()==row[key] and '..' not in Path(row[key]).parts and not any(ord(c)<32 or ord(c)==127 for c in row[key]),'p8_profile_path')
        need(row['profile']!=row['ownerDirectory'] and not row['profile'].startswith(row['ownerDirectory']+'/') and not row['ownerDirectory'].startswith(row['profile']+'/'),'p8_profile_overlap')
        need(type(row['extensionId'])is str and re.fullmatch('[a-p]{32}',row['extensionId'])
             and all(type(row[key])is str and HEX32.fullmatch(row[key]) and row[key]!='0'*64
                     for key in keys-{'schema','purpose','pairId','walletRole','profile','ownerDirectory','extensionId'}),'p8_password_selection')
    active = [row for row in value['pairs'].values() if row is not None]
    if len(active) == 2:
        a,b=active
        for key in ('case32','walletFingerprint','profileIdentitySha256'):
            need(a[key]!=b[key],'p8_wallet_or_case_reused')
        for left in (a['profile'],a['ownerDirectory']):
            for right in (b['profile'],b['ownerDirectory']):
                need(left!=right and not left.startswith(right+'/') and not right.startswith(left+'/'),'p8_profile_overlap')
    return value['pairs']


def p8_selection(pair):
    rows=p8_selections();need(type(pair)is str and pair in rows and rows[pair]is not None,'p8_password_source_closed')
    return rows[pair]


def p8_consumer_binding(review_path, expected, pair=None, *, machine=False):
    rows=p8_selections()  # Closed before CLI, platform or profile access.
    need(any(row is not None for row in rows.values()), 'p8_password_source_closed')
    need(type(expected) is str and HEX32.fullmatch(expected), 'p8_review_digest')
    raw = read_owned(review_path, 262144, private=True)
    need(digest(raw) == expected, 'p8_review_changed')
    review=decode(raw);actual_pair=review.get('pairId') if type(review)is dict else None
    need(pair is None or pair==actual_pair,'p8_review_pair');pair=actual_pair;selection=p8_selection(pair)
    need(review.get('case32')==selection['case32'],'p8_review_case')
    if machine:
        pins = linux_password_source_pins(selection, P8_CONSUMER, P8_CONTROLLER, P8_SELECTION, Path('/usr/bin/python3'))
    else:
        pins = _password_source_pins(selection, P8_CONSUMER, P8_CONTROLLER, P8_SELECTION)
    need(pins['files'][str(P8_CONTROLLER)] == selection['controllerSha256'], 'p8_controller_source')
    # The fixed consumer validates fresh public runtime data against its protected
    # static selection. It cannot open a browser or receive a password in this mode.
    check = subprocess.run([str(STOCK_NODE), str(P8_CONSUMER), '--custody-binding',
                            '--review', str(review_path), '--expect-review', expected, '--pair', pair],
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL, timeout=20,
                           env={'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin'},
                           check=False)
    need(check.returncode == 0 and 0 < len(check.stdout) <= 4096, 'p8_consumer_preflight')
    public = decode(check.stdout)
    need(type(public) is dict and set(public) == {'schema', 'purpose', 'pairId', 'case32', 'sourceCommit40',
         'reviewSha256', 'walletFingerprint', 'extensionId', 'walletRole', 'profile', 'ownerDirectory', 'credentialValuesIncluded'}
         and public['schema'] == 1 and public['purpose'] == P8_PURPOSE and public['pairId']==pair
         and public['case32'] == selection['case32'] and public['sourceCommit40'] == pins['sourceCommit40']
         and public['reviewSha256'] == expected and public['walletFingerprint'] == selection['walletFingerprint']
         and public['extensionId'] == selection['extensionId'] and public['walletRole']==selection['walletRole']
         and public['profile']==selection['profile'] and public['ownerDirectory']==selection['ownerDirectory'] and public['credentialValuesIncluded'] is False,
         'p8_consumer_scope')
    return selection, pins, review


def p8_local_binding(review_path, expected, pair=None):
    selection, pins, _review = p8_consumer_binding(review_path, expected, pair)
    owner = stock_owner(); owner.require_no_core_dumps(); enrollment_binding(selection['walletRole'])
    row = owner.admission()
    need(row['publicFingerprints'][selection['walletRole']] == selection['walletFingerprint'], 'p8_wallet_fingerprint')
    cli = owner.cli_snapshot(); need(cli['sha256'] == row['cliSha256'], 'p8_cli_admission')
    return owner, row, {'schema': 1, 'kind': 'private-p8-password-preflight', 'purpose': P8_PURPOSE,
        'selection': selection, 'pins': pins, 'cli': cli, 'cliVersion': row['cliVersion'],
        'enrollmentSha256': ENROLLMENT_SHA256, 'originalProfile': selection['profile'], 'ownerDirectory':selection['ownerDirectory'], 'walletRole':selection['walletRole'],
        'reviewPath': str(review_path), 'reviewSha256': expected, 'credentialValuesIncluded': False}


def p8_channel(preflight_path, channel_path, record):
    run = preflight_path.parent
    need(run.name == 'password-parent-'+record['selection']['pairId'] and preflight_path.name == 'password-preflight.json'
         and channel_path == run / 'password.fifo' and run.resolve(strict=True) == run
         and run.stat().st_uid == os.getuid() and stat.S_IMODE(run.stat().st_mode) == 0o700,
         'p8_password_channel')
    source = read_owned(P8_CONTROLLER, 128*1024)
    need(digest(source) == record['selection']['controllerSha256'], 'p8_parent_source')
    controller = types.ModuleType('fixed_private_p8_parent');controller.__file__ = str(P8_CONTROLLER)
    exec(compile(source, str(P8_CONTROLLER), 'exec'), vars(controller))
    return controller.password_channel(preflight_path, channel_path, record)


def p8_main(argv):
    p8_selections()
    parser = argparse.ArgumentParser(description='Fixed two-pair P8 password read.')
    parser.add_argument('--private-p8-read', action='store_true', required=True)
    parser.add_argument('--preflight-file', type=Path, required=True)
    parser.add_argument('--preflight-sha256', required=True)
    parser.add_argument('--password-fifo', type=Path, required=True)
    args = parser.parse_args(argv)
    need(type(args.preflight_sha256) is str and HEX32.fullmatch(args.preflight_sha256), 'p8_preflight_digest')
    raw = read_owned(args.preflight_file, private=True)
    need(digest(raw) == args.preflight_sha256, 'p8_preflight_changed')
    retained = decode(raw)
    need(type(retained) is dict and retained.get('purpose') == P8_PURPOSE, 'p8_preflight_purpose')
    owner, row, record = p8_local_binding(Path(retained['reviewPath']), retained['reviewSha256'])
    need(retained == record, 'p8_preflight_changed')
    fd = p8_channel(args.preflight_file, args.password_fifo, record)
    try: read_in_session(owner, row, record, fd, private_p8=True)
    finally: os.close(fd)


def main(argv=None):
    values = list(sys.argv[1:] if argv is None else argv)
    if '--private-p8-read' in values:
        return p8_main(values)
    values = sys.argv[1:] if argv is None else argv
    if '--stock-read' in values:
        return stock_main(values)
    network, pins = source_selection()
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--preflight', action='store_true')
    group.add_argument('--read', action='store_true')
    parser.add_argument('--preflight-file', type=Path)
    parser.add_argument('--preflight-sha256')
    parser.add_argument('--password-fd', type=int)
    args = parser.parse_args(argv)
    need(args.read or not any(v is not None for v in (args.preflight_file, args.preflight_sha256, args.password_fd)), 'arguments')
    if args.preflight:
        need(not os.environ.get('BW_SESSION'), 'preflight_outside_session')
        _owner, _row, record = local_binding(network, pins)
        print(json.dumps(record, sort_keys=True, separators=(',', ':')))
        return
    need(args.preflight_file is not None and type(args.preflight_sha256) is str and HEX32.fullmatch(args.preflight_sha256), 'preflight_record')
    fifo_identity(args.password_fd)
    os.set_inheritable(args.password_fd, False)
    progress('reader-start')
    raw = read_owned(args.preflight_file, private=True)
    need(digest(raw) == args.preflight_sha256, 'preflight_changed')
    saved = decode(raw)
    progress('reader-preflight')
    owner, row, current = local_binding(network, pins)
    need(saved == current, 'preflight_changed')
    read_in_session(owner, row, current, args.password_fd)

if __name__ == '__main__':
    try:
        main()
    except BaseException as error:
        cause = error.cause if type(error) is Refusal else 'custody_or_io_refused'
        projected = None
        if _OWNER_FOR_DIAGNOSTICS is not None and type(error) is _OWNER_FOR_DIAGNOSTICS.Refusal:
            projected = _OWNER_FOR_DIAGNOSTICS.project(error)
            cause = 'protected_custody_refused'
        native_errno = error.errno if isinstance(error, OSError) and type(error.errno) is int else None
        if native_errno is not None:
            cause = 'native_io_refused'
        elif type(error) is subprocess.TimeoutExpired:
            cause = 'source_check_timeout'
        print(json.dumps({'schema': 1, 'state': 'refused', 'cause': cause, 'nativeErrno': native_errno, 'custody': projected, 'readerPhase': _READER_PHASE, 'credentialValuesIncluded': False, 'financialOperation': False}), file=sys.stderr)
        raise SystemExit(1) from None
