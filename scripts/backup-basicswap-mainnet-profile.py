#!/usr/bin/env python3
"""Default-check, reviewed same-directory content backup/restore only.

No wallet, seed, Keychain, initializer, service or funding API. A raw 32-byte key
is borrowed from an inherited FIFO only after explicit source/plan review.

The canonical owner-private plan binds mainnet, an explicit admission class,
original profile device/inode, helper/provider source, backup identity,
wallet fingerprint/label, fresh public salt, recovery path and size limits. The
admission is an operator review assertion tied to public receipts, not independent
chain proof. Schema1 remains never-funded only. Schema2 requires the reviewed
accumulated quiet history, both peers stopped and no native author. Before key
borrow and under the profile lease it verifies exact public database rows.
Default check reads only retained public metadata and node identities.

XChaCha20-Poly1305 authenticates the complete versioned header/context as AAD.
Canonical private tar/manifest bytes remain in bounded RAM and are authenticated
before restore takes the stock supervisor lease. Fixed null-log links are recorded,
never archived through their targets. No plaintext archive is written to disk.
Restore is a controlled same-directory test: current bytes must still match the
backup, original root inode is retained, and original children move to private
quarantine before reconstruction. Cold/disk-loss restore remains unqualified.

Every uncertain admitted operation retains its lease/intent. There is no takeover,
automatic rollback, initializer replay or receipt rebinding. A trusted same-owner
host and quiescent processes are required; this does not fence hostile owners,
whole-profile clones or rollback. Python/library RAM erasure is not guaranteed.
"""
import argparse
import ast
import contextlib
import hashlib
import io
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import resource
import select
import signal
import stat
import sys
import tarfile
import time

PIN = '277b46b0278f1cc76199f7e847988647a1b36e38'
DOMAIN = 'smirk/stock-profile-backup/v1'
MAGIC = b'SMIRK-STOCK-BACKUP\x01'
LOG_LINKS = {'basicswap.log', 'particl/core_stdout.log'}
MANIFEST = 'manifest.json'
MAX_MANIFEST = 2 * 1024 * 1024
LEASE = 'supervisor.lease'
MAX_ENTRIES = 4096
MAX_FILE = 64 * 1024 * 1024
MAX_TOTAL = 256 * 1024 * 1024
HEX = re.compile(r'[0-9a-f]{64}\Z')
ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,95}\Z')
# Funded recovery requires this separately reviewed accumulated-history source.
HISTORY_SHA = '0caaac0c8661d2d25cd4a91a0fb4a5e18da4f868b26a9bbd23a0c4414259a5f0'
INVENTORY_SHA = '76aba3141b3fdbb902b121c8b990b8e95ef32bb7c2f3310e91a7ba1af9f84f81'
FUNDED_CLASS = 'funded-quiescent-same-directory-content-only'

class Refusal(Exception): pass

def need(value, cause):
    if not value: raise Refusal(cause)
def digest(data): return hashlib.sha256(data).hexdigest()
def encoded(value): return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()
def unique(pairs):
    value = {}
    for key, item in pairs:
        need(key not in value, 'duplicate_json_field'); value[key] = item
    return value
def decoded(data): return json.loads(data, object_pairs_hook=unique)
def exact(value, names): need(type(value) is dict and set(value) == set(names), 'unexpected_record_fields')
def natural(value, maximum, positive=False):
    need(type(value) is int and (1 if positive else 0) <= value <= maximum, 'integer_out_of_bounds'); return value

def canonical(path):
    need(path.is_absolute() and str(path) == os.path.abspath(path), 'canonical_absolute_path_required')
    for parent in [*reversed(path.parents), path]:
        if not os.path.lexists(parent): continue
        info = parent.lstat()
        need(not stat.S_ISLNK(info.st_mode) and info.st_uid in (0, os.getuid()), 'unsafe_path_ancestor')
        need(not info.st_mode & 0o022 or info.st_uid == 0 and info.st_mode & stat.S_ISVTX, 'writable_path_ancestor')
    return path

def node(path, directory=False):
    value = path.lstat()
    need(value.st_uid == os.getuid() and stat.S_IMODE(value.st_mode) == (0o700 if directory else 0o600), 'unsafe_private_owner_or_mode')
    need(stat.S_ISDIR(value.st_mode) if directory else stat.S_ISREG(value.st_mode) and value.st_nlink == 1, 'unsafe_private_node')
    return value

def read_file(path, maximum):
    before = node(path); need(before.st_size <= maximum, 'private_file_too_large')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        opened = os.fstat(stream.fileno()); need((before.st_dev, before.st_ino) == (opened.st_dev, opened.st_ino), 'file_identity_changed')
        data = stream.read(maximum + 1); after = os.fstat(stream.fileno())
    need(len(data) == before.st_size and len(data) <= maximum and (before.st_size, before.st_mtime_ns, before.st_ctime_ns) == (after.st_size, after.st_mtime_ns, after.st_ctime_ns), 'private_file_changed')
    return data

def syncdir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try: os.fsync(fd)
    finally: os.close(fd)

def write_file(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as stream: stream.write(data); stream.flush(); os.fsync(stream.fileno())
    syncdir(path.parent)

def appdata(): return Path(pwd.getpwuid(os.getuid()).pw_dir) / 'Library' / 'Application Support'
def root_id(info): return {'device': str(info.st_dev), 'inode': str(info.st_ino)}

def validate_context(value):
    exact(value, ['domain', 'network', 'backup_id', 'review_sha256', 'source_commit', 'helper_sha256', 'provider_sha256', 'provider_path', 'salt', 'wallet_label', 'wallet_fingerprint', 'profile', 'profile_node', 'recovery_directory', 'admission_sha256', 'limits'])
    need(value['domain'] == DOMAIN and value['network'] == 'mainnet' and value['source_commit'] == PIN, 'reviewed_scope_required')
    need(type(value['backup_id']) is str and ID.fullmatch(value['backup_id']), 'invalid_backup_identity')
    for key in ['review_sha256', 'helper_sha256', 'provider_sha256', 'salt', 'wallet_fingerprint', 'admission_sha256']:
        need(type(value[key]) is str and HEX.fullmatch(value[key]), 'invalid_scope_digest')
    need(value['salt'] != '0' * 64 and value['wallet_label'] in ('alice', 'bob', 'carol'), 'explicit_private_recovery_scope_required')
    exact(value['profile_node'], ['device', 'inode'])
    for item in value['profile_node'].values(): need(type(item) is str and re.fullmatch(r'0|[1-9][0-9]{0,19}', item), 'invalid_profile_identity')
    exact(value['limits'], ['entries', 'file_bytes', 'total_bytes'])
    natural(value['limits']['entries'], MAX_ENTRIES, True); natural(value['limits']['file_bytes'], MAX_FILE, True); natural(value['limits']['total_bytes'], MAX_TOTAL, True)
    need(value['limits']['file_bytes'] <= value['limits']['total_bytes'], 'invalid_archive_limits')
    for key in ('profile', 'recovery_directory', 'provider_path'): need(type(value[key]) is str and len(value[key].encode()) <= 2048, 'path_too_large')
    return value

def stopped(admission):
    for pid in admission['stopped_pids']:
        try: os.kill(pid, 0)
        except ProcessLookupError: pass
        else: raise Refusal('admitted_process_still_present')
    for pgid in admission['stopped_pgids']:
        try: os.killpg(pgid, 0)
        except ProcessLookupError: pass
        else: raise Refusal('admitted_process_group_still_present')

def zero_admission(admission, profile, info):
    exact(admission, ['schema', 'network', 'profile', 'profile_node', 'reviewed_never_funded', 'wallets', 'activity', 'stopped_pids', 'stopped_pgids', 'source_receipts', 'observed_at'])
    need(type(admission['schema']) is int and admission['schema'] == 1 and admission['network'] == 'mainnet' and admission['profile'] == str(profile) and admission['profile_node'] == root_id(info) and admission['reviewed_never_funded'] is True, 'zero_funded_review_scope_required')
    exact(admission['wallets'], ['LTC', 'WOW'])
    for wallet in admission['wallets'].values():
        exact(wallet, ['balance', 'unconfirmed', 'expected_seed']); need(wallet['expected_seed'] is True and wallet == {'balance': '0', 'unconfirmed': '0', 'expected_seed': True}, 'known_zero_wallets_required')
    exact(admission['activity'], ['swapping', 'sent_offers', 'sent_bids'])
    need(all(type(v) is int and v == 0 for v in admission['activity'].values()), 'never_started_case_required')

def dependency_bytes(path, expected):
    canonical(path)
    before = path.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and not before.st_mode & 0o022
         and before.st_nlink == 1 and before.st_size <= 65536, 'reviewed_backup_dependency_required')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        opened = os.fstat(stream.fileno()); raw = stream.read(65537); after = os.fstat(stream.fileno())
    identity = lambda n: (n.st_dev, n.st_ino, n.st_size, n.st_mtime_ns, n.st_ctime_ns)
    need(identity(before) == identity(opened) == identity(after) == identity(path.lstat())
         and len(raw) == before.st_size and digest(raw) == expected, 'backup_dependency_changed')
    return raw


def public_dependency(path, expected, name):
    raw = dependency_bytes(path, expected)
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(name, path))
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module


def history_call(h, function, *args):
    try:
        return function(*args)
    except Exception as error:
        raise Refusal(h.public_cause(error)) from None


def funded_admission(admission, profile, info):
    exact(admission, ['schema', 'network', 'profile', 'profile_node', 'peer', 'recovery_class',
                      'history', 'source_sha256', 'stopped_pids', 'stopped_pgids', 'observed_at', 'operator'])
    need(admission['schema'] == 2 and admission['network'] == 'mainnet'
         and admission['profile'] == str(profile) and admission['profile_node'] == root_id(info)
         and admission['peer'] == profile.name and admission['peer'] in ('peer-a', 'peer-b')
         and admission['recovery_class'] == FUNDED_CLASS, 'funded_quiescent_scope_required')
    need(admission['source_sha256'] == digest(Path(__file__).read_bytes()), 'funded_backup_source_changed')
    exact(admission['operator'], ['exclusive_profiles', 'no_native_authoring', 'same_directory_test_only'])
    need(all(value is True for value in admission['operator'].values()), 'explicit_funded_recovery_review_required')
    exact(admission['history'], ['source', 'refs'])
    source = admission['history']['source']; exact(source, ['path', 'sha256'])
    expected = Path(__file__).resolve().with_name('verify-basicswap-case-history.py')
    need(source == {'path': str(expected), 'sha256': HISTORY_SHA} and HISTORY_SHA != '0' * 64,
         'qualified_quiet_history_source_required')
    h = public_dependency(expected, HISTORY_SHA, 'backup_quiet_history')
    ctx = history_call(h, h.load_quiet_history, admission['history']['refs'], Path(pwd.getpwuid(os.getuid()).pw_dir))
    need(ctx.stock_directory / admission['peer'] == profile
         and ctx.current_peers[admission['peer']]['profile_node'] == admission['profile_node'],
         'funded_backup_profile_scope_changed')
    required = {value[role]['pid'] for value in ctx.current_peers.values() for role in ('engine', 'supervisor')}
    need(type(admission['stopped_pids']) is list and required <= set(admission['stopped_pids']),
         'both_original_peer_owners_must_be_stopped')
    return h, ctx


def stopped_profile_leases(context, profile, own_lease):
    """Normal stock restart exclusion, not a hostile-owner process fence."""
    identity = lambda value: (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_ctime_ns)
    for peer in ('peer-a', 'peer-b'):
        directory = context.stock_directory / peer
        need(root_id(node(directory, True)) == context.current_peers[peer]['profile_node'], 'funded_backup_profile_scope_changed')
        path = directory / LEASE
        if directory == profile and own_lease is not None:
            current = node(path)
            need(identity(current) == identity(own_lease) and read_file(path, 32) == str(os.getpid()).encode(),
                 'funded_backup_owned_lease_changed')
            need(identity(node(path)) == identity(own_lease), 'funded_backup_owned_lease_changed')
        else:
            need(not os.path.lexists(path), 'funded_backup_peer_lease_present')


def stopped_history(admission, profile, own_lease=None):
    """Public SQL only, after absence checks and before any backup key borrow.

    The historical validator owns the exact accumulated rows. This operation
    never changes history, starts a process, opens a wallet or reads key columns.
    """
    stopped(admission)
    if admission['schema'] == 1:
        return
    h, ctx = funded_admission(admission, profile, node(profile, True))
    stopped_profile_leases(ctx, profile, own_lease)
    path = Path(__file__).resolve().with_name('observe-basicswap-wallet-inventory.py')
    i = public_dependency(path, INVENTORY_SHA, 'backup_public_sql_support')
    # Root and author census comes from the reviewed history/retirement context,
    # not an assertion that an expired command can safely be repeated.
    history_call(h, h.require_quiet_authors, ctx)
    try:
        with i.Budget() as budget:
            for peer in ('peer-a', 'peer-b'):
                with i.readonly_database(ctx.stock_directory / peer, ctx.current_peers[peer]['profile_node'], budget) as connection:
                    rows = history_call(h, h.support, ctx.archive, ctx.archive.public_rows, connection)
                    history_call(h, h.check_quiet_rows, ctx, peer, rows)
    except i.Refusal as error:
        code = str(error)
        paths = ((path, INVENTORY_SHA), (i.RETIRE_PATH, i.RETIRE_SHA), (i.r.MAKER_PATH, i.r.MAKER_SHA))
        codes = {value.value for source, expected in paths for value in ast.walk(ast.parse(dependency_bytes(source, expected)))
                 if isinstance(value, ast.Constant) and type(value.value) is str
                 and re.fullmatch(r'[a-z][a-z0-9_]{1,127}', value.value)}
        need(code in codes or re.fullmatch(r'sqlite_[0-9]{1,6}', code), 'backup_public_history_refused')
        raise Refusal(code) from None

    stopped_profile_leases(ctx, profile, own_lease)
    stopped(admission)


def preflight(plan_path, source_check=True):
    plan_bytes = read_file(canonical(plan_path), 65536); plan = decoded(plan_bytes)
    need(encoded(plan) == plan_bytes, 'canonical_plan_required')
    exact(plan, ['schema', 'context', 'admission_path', 'custody_file'])
    need(type(plan['custody_file']) is str and len(plan['custody_file'].encode()) <= 2048 and Path(plan['custody_file']).is_absolute(), 'explicit_custody_path_required')
    need(type(plan['schema']) is int and plan['schema'] == 1, 'unsupported_plan_schema'); context = validate_context(plan['context'])
    if source_check:
        need(context['helper_sha256'] == digest(Path(__file__).read_bytes()), 'helper_source_changed')
        provider = canonical(Path(context['provider_path'])); expected = Path(__file__).resolve().with_name('derive-basicswap-backup-key.ts')
        need(provider == expected and provider.is_file() and provider.stat().st_uid == os.getuid() and not provider.stat().st_mode & 0o022 and provider.stat().st_nlink == 1 and digest(provider.read_bytes()) == context['provider_sha256'], 'provider_source_changed')
    profile, recovery = canonical(Path(context['profile'])), canonical(Path(context['recovery_directory']))
    base = appdata()
    need(profile.name in ('peer-a', 'peer-b') and profile.parent.parent == base and profile.parent.name.startswith('Smirk-stock-mainnet-'), 'dedicated_profile_appdata_required')
    node(profile.parent, True); info = node(profile, True); need(root_id(info) == context['profile_node'], 'original_profile_inode_required')
    need(recovery.parent == base and recovery.name.startswith('Smirk-stock-mainnet-recovery-') and recovery != profile.parent, 'dedicated_recovery_appdata_required')
    need(not os.path.lexists(profile / LEASE), 'existing_profile_lease_refused')
    admission_bytes = read_file(canonical(Path(plan['admission_path'])), 65536)
    need(digest(admission_bytes) == context['admission_sha256'], 'admission_receipt_changed'); admission = decoded(admission_bytes)
    need(type(admission.get('schema')) is int, 'unsupported_admission_schema')
    if admission['schema'] == 1:
        zero_admission(admission, profile, info)
    else:
        funded_admission(admission, profile, info)
    for key in ('stopped_pids', 'stopped_pgids'):
        need(type(admission[key]) is list and 1 <= len(admission[key]) <= 32 and len(set(admission[key])) == len(admission[key]), 'bounded_stopped_owner_inventory_required')
        for pid in admission[key]: natural(pid, 2**31 - 1, True); need(pid > 1, 'invalid_stopped_owner')
    if admission['schema'] == 1:
        need(type(admission['source_receipts']) is list and 1 <= len(admission['source_receipts']) <= 32 and all(type(v) is str and HEX.fullmatch(v) for v in admission['source_receipts']), 'reviewed_public_evidence_required')
    natural(admission['observed_at'], 2**53 - 1, True); need(0 <= time.time() - admission['observed_at'] <= 86400, 'fresh_backup_admission_required')
    stopped(admission)
    return plan, digest(plan_bytes), digest(encoded(context)), profile, recovery, admission

@contextlib.contextmanager
def lease(profile):
    path = profile / LEASE; write_file(path, str(os.getpid()).encode()); original = node(path)
    try:
        yield original
    except BaseException:
        # Retain stock helper's own refusal surface after every uncertain effect.
        raise
    else:
        current = node(path); need((current.st_dev, current.st_ino) == (original.st_dev, original.st_ino), 'operation_lease_changed')
        path.unlink(); syncdir(profile)

def relative(name):
    need(type(name) is str and 0 < len(name.encode()) <= 2048 and not name.startswith('/') and '\\' not in name and '\x00' not in name and all(v not in ('', '.', '..') for v in name.split('/')), 'unsafe_archive_path')
    need(name != LEASE, 'lease_is_not_archive_content'); return name

def collect(profile, limits, own_lease):
    entries, contents = [], {}; total = 0
    def walk(directory, prefix=''):
        before = node(directory, True)
        for item in sorted(os.scandir(directory), key=lambda item: item.name):
            name = relative(prefix + item.name) if prefix or item.name != LEASE else LEASE
            if name == LEASE:
                info = node(Path(item.path)); need((info.st_dev, info.st_ino) == (own_lease.st_dev, own_lease.st_ino), 'foreign_operation_lease'); continue
            need(len(entries) < limits['entries'], 'archive_entry_limit')
            path = Path(item.path); info = path.lstat(); need(info.st_uid == os.getuid() and info.st_gid == os.getgid(), 'archive_owner_mismatch')
            record = {'path': name, 'uid': info.st_uid, 'gid': info.st_gid, 'mode': stat.S_IMODE(info.st_mode), 'type': '', 'size': 0, 'sha256': None}
            if stat.S_ISDIR(info.st_mode):
                node(path, True); record['type'] = 'directory'; entries.append(record); walk(path, name + '/')
            elif stat.S_ISREG(info.st_mode):
                data = read_file(path, limits['file_bytes']); total_add(len(data)); record.update(type='file', size=len(data), sha256=digest(data)); entries.append(record); contents[name] = data
            else:
                need(stat.S_ISLNK(info.st_mode) and info.st_nlink == 1 and name in LOG_LINKS and os.readlink(path) == '/dev/null', 'unexpected_archive_node')
                null = Path('/dev/null').stat(); target = path.stat(); need(stat.S_ISCHR(null.st_mode) and null.st_uid == 0 and (target.st_dev, target.st_ino, target.st_rdev) == (null.st_dev, null.st_ino, null.st_rdev), 'log_sink_target_changed')
                record.update(type='null_log', mode=0o777); entries.append(record)
        after = node(directory, True); need((before.st_dev, before.st_ino, before.st_mtime_ns, before.st_ctime_ns) == (after.st_dev, after.st_ino, after.st_mtime_ns, after.st_ctime_ns), 'profile_directory_changed')
    def total_add(amount):
        nonlocal total
        total += amount; need(total <= limits['total_bytes'], 'archive_total_limit')
    walk(profile)
    return {'schema': 1, 'entries': sorted(entries, key=lambda v: v['path'])}, contents

def payload(manifest, contents):
    need(len(encoded(manifest)) <= MAX_MANIFEST, 'private_manifest_too_large')
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode='w', format=tarfile.PAX_FORMAT) as archive:
        for name, data in [(MANIFEST, encoded(manifest)), *[(f'data/{name}', contents[name]) for name in sorted(contents)]]:
            info = tarfile.TarInfo(name); info.size = len(data); info.mode = 0o600; info.uid = info.gid = info.mtime = 0; archive.addfile(info, io.BytesIO(data))
    return stream.getvalue()

def payload_limit(limits): return limits['total_bytes'] + limits['entries'] * 4096 + 4 * 1024 * 1024

def unpack(data, limits):
    need(len(data) <= payload_limit(limits), 'decrypted_archive_too_large'); members = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:') as archive:
        for member in archive:
            need(len(members) <= limits['entries'] and member.isfile() and member.name not in members, 'unexpected_archive_member')
            maximum = MAX_MANIFEST if member.name == MANIFEST else limits['file_bytes']
            need(0 <= member.size <= maximum, 'archive_member_too_large'); content = archive.extractfile(member).read(maximum + 1); need(len(content) == member.size, 'archive_member_truncated'); members[member.name] = content
    need(MANIFEST in members, 'private_manifest_missing'); manifest = decoded(members.pop(MANIFEST)); exact(manifest, ['schema', 'entries'])
    need(type(manifest['schema']) is int and manifest['schema'] == 1 and type(manifest['entries']) is list and len(manifest['entries']) <= limits['entries'], 'invalid_private_manifest')
    need([v.get('path') for v in manifest['entries'] if type(v) is dict] == sorted(v.get('path', '') for v in manifest['entries'] if type(v) is dict), 'manifest_order_required')
    seen, contents, total = set(), {}, 0
    for record in manifest['entries']:
        exact(record, ['path', 'uid', 'gid', 'mode', 'type', 'size', 'sha256']); name = relative(record['path']); need(name not in seen, 'duplicate_archive_path'); seen.add(name)
        need(type(record['uid']) is int and type(record['gid']) is int and type(record['mode']) is int and type(record['size']) is int and record['uid'] == os.getuid() and record['gid'] == os.getgid(), 'archive_restore_owner_mismatch')
        if record['type'] == 'file':
            need(record['mode'] == 0o600 and type(record['size']) is int and 0 <= record['size'] <= limits['file_bytes'], 'invalid_file_manifest')
            content = members.pop('data/' + name, None); need(content is not None and len(content) == record['size'] and digest(content) == record['sha256'], 'private_manifest_bytes_mismatch'); contents[name] = content; total += len(content)
        else: need(record['size'] == 0 and record['sha256'] is None and ((record['type'] == 'directory' and record['mode'] == 0o700) or (record['type'] == 'null_log' and record['mode'] == 0o777 and name in LOG_LINKS)), 'invalid_node_manifest')
        need(total <= limits['total_bytes'], 'archive_total_limit')
    need(not members, 'unmanifested_archive_content')
    for record in manifest['entries']:
        parent = str(Path(record['path']).parent)
        if parent != '.': need(any(v['path'] == parent and v['type'] == 'directory' for v in manifest['entries']), 'archive_parent_missing')
    need(payload(manifest, contents) == data, 'noncanonical_archive_encoding')
    return manifest, contents

def cipher_module():
    import importlib.metadata
    need(importlib.metadata.version('pycryptodome') == '3.23.0', 'pinned_pycryptodome_required')
    from Crypto.Cipher import ChaCha20_Poly1305
    return ChaCha20_Poly1305

def seal(data, key, context):
    import secrets
    nonce = secrets.token_bytes(24)
    header = {'schema': 1, 'algorithm': 'XChaCha20-Poly1305', 'context': context, 'nonce': nonce.hex(), 'payload_bytes': len(data)}
    raw = encoded(header); aad = MAGIC + len(raw).to_bytes(4, 'big') + raw
    cipher = cipher_module().new(key=key, nonce=nonce); cipher.update(aad); ciphertext, tag = cipher.encrypt_and_digest(data)
    return aad + ciphertext + tag

def unseal(data, key, context):
    need(data.startswith(MAGIC) and len(data) >= len(MAGIC) + 4 + 16, 'invalid_envelope')
    start = len(MAGIC) + 4; length = int.from_bytes(data[len(MAGIC):start], 'big'); need(1 <= length <= 16384 and start + length + 16 <= len(data), 'invalid_envelope_header_length')
    raw = data[start:start + length]; header = decoded(raw); exact(header, ['schema', 'algorithm', 'context', 'nonce', 'payload_bytes'])
    need(encoded(header) == raw and type(header['schema']) is int and header['schema'] == 1 and header['algorithm'] == 'XChaCha20-Poly1305' and header['context'] == context, 'envelope_scope_mismatch')
    need(type(header['nonce']) is str and re.fullmatch('[0-9a-f]{48}', header['nonce']), 'invalid_envelope_nonce')
    natural(header['payload_bytes'], payload_limit(context['limits'])); need(len(data) == start + length + header['payload_bytes'] + 16, 'envelope_length_mismatch')
    cipher = cipher_module().new(key=key, nonce=bytes.fromhex(header['nonce'])); cipher.update(data[:start + length])
    try: return cipher.decrypt_and_verify(data[start + length:-16], data[-16:])
    except ValueError: raise Refusal('archive_authentication_failed') from None

def borrow_key(fd):
    need(type(fd) is int and fd >= 3 and stat.S_ISFIFO(os.fstat(fd).st_mode), 'inherited_key_pipe_required')
    key = bytearray(); deadline = time.monotonic() + 5
    try:
        while len(key) <= 32:
            remaining = deadline - time.monotonic(); need(remaining > 0 and select.select([fd], [], [], remaining)[0], 'key_pipe_deadline')
            chunk = os.read(fd, 33 - len(key))
            if not chunk: break
            key.extend(chunk)
        need(len(key) == 32, 'exact_key_length_required'); return key
    except BaseException:
        key[:] = bytes(len(key)); raise
    finally: os.close(fd)

def backup(plan, plan_hash, scope, profile, recovery, admission, key):
    need(root_id(node(profile, True)) == plan['context']['profile_node'], 'original_profile_inode_required')
    need(not os.path.lexists(recovery), 'recovery_directory_exists'); recovery.mkdir(mode=0o700); syncdir(recovery.parent)
    write_file(recovery / 'backup-intent.json', encoded({'scope_sha256': scope, 'plan_sha256': plan_hash, 'state': 'backup_may_start'}))
    with lease(profile) as owned:
        stopped_history(admission, profile, owned); need(root_id(node(profile, True)) == plan['context']['profile_node'], 'original_profile_inode_required')
        manifest, files = collect(profile, plan['context']['limits'], owned)
        need(root_id(node(profile, True)) == plan['context']['profile_node'], 'original_profile_inode_required')
        sealed = seal(payload(manifest, files), key, plan['context']); write_file(recovery / 'profile.xchacha', sealed)
        need(root_id(node(profile, True)) == plan['context']['profile_node'], 'original_profile_inode_required')
        receipt = {'schema': 1, 'scope_sha256': scope, 'plan_sha256': plan_hash, 'archive_sha256': digest(sealed), 'manifest_sha256': digest(encoded(manifest)), 'profile_node': plan['context']['profile_node'], 'state': 'encrypted_data_complete'}
        if admission['schema'] == 2:
            receipt.update(schema=2, recovery_class=FUNDED_CLASS, admission_sha256=plan['context']['admission_sha256'], completed_at=int(time.time()))
        write_file(recovery / 'backup-receipt.json', encoded(receipt))
    return {'ok': True, 'action': 'backup', 'archive_sha256': digest(sealed), 'manifest_sha256': digest(encoded(manifest)), 'financial_authority': False, 'recovery_class': FUNDED_CLASS if admission['schema'] == 2 else 'same-directory-content-only'}

def restore(plan, plan_hash, scope, profile, recovery, admission, key):
    node(recovery, True); need(not os.path.lexists(recovery / 'restore-intent.json'), 'restore_intent_exists_reconcile')
    receipt_bytes = read_file(recovery / 'backup-receipt.json', 65536); receipt = decoded(receipt_bytes)
    fields = ['schema', 'scope_sha256', 'plan_sha256', 'archive_sha256', 'manifest_sha256', 'profile_node', 'state']
    if admission['schema'] == 2:
        fields += ['recovery_class', 'admission_sha256', 'completed_at']
        need(receipt.get('recovery_class') == FUNDED_CLASS and receipt.get('admission_sha256') == plan['context']['admission_sha256'], 'funded_backup_admission_changed')
        natural(receipt.get('completed_at'), int(time.time()), True)
        need(receipt['completed_at'] >= admission['observed_at'], 'backup_predates_funded_admission')
    exact(receipt, fields)
    need(type(receipt['schema']) is int and receipt['schema'] == admission['schema'] and receipt['scope_sha256'] == scope and receipt['plan_sha256'] == plan_hash and receipt['profile_node'] == plan['context']['profile_node'] and receipt['state'] == 'encrypted_data_complete', 'backup_receipt_scope_mismatch')
    sealed = read_file(recovery / 'profile.xchacha', payload_limit(plan['context']['limits']) + 16448)
    need(digest(sealed) == receipt['archive_sha256'], 'encrypted_archive_changed')
    # Authentication and canonical archive validation precede any profile effect.
    manifest, files = unpack(unseal(sealed, key, plan['context']), plan['context']['limits'])
    need(digest(encoded(manifest)) == receipt['manifest_sha256'], 'backup_manifest_receipt_mismatch')
    with lease(profile) as owned:
        stopped_history(admission, profile, owned)
        need(root_id(node(profile, True)) == plan['context']['profile_node'], 'original_profile_inode_required')
        current, _ = collect(profile, plan['context']['limits'], owned); need(current == manifest, 'original_contents_changed_refuse_test')
        write_file(recovery / 'restore-intent.json', encoded({'scope_sha256': scope, 'state': 'quarantine_or_restore_may_start'}))
        quarantine = recovery / 'quarantine'; quarantine.mkdir(mode=0o700); syncdir(recovery)
        for child in sorted(profile.iterdir()):
            if child.name != LEASE: os.rename(child, quarantine / child.name); syncdir(profile); syncdir(quarantine)
        for record in sorted(manifest['entries'], key=lambda v: (v['path'].count('/'), v['path'])):
            target = profile / record['path']; node(target.parent, True)
            if record['type'] == 'directory': target.mkdir(mode=0o700); syncdir(target.parent)
            elif record['type'] == 'file': write_file(target, files[record['path']])
            else: target.symlink_to('/dev/null'); syncdir(target.parent)
        need(root_id(node(profile, True)) == plan['context']['profile_node'], 'original_profile_inode_lost')
        after, _ = collect(profile, plan['context']['limits'], owned); need(after == manifest, 'restored_manifest_mismatch')
        restored = {'schema': 1, 'scope_sha256': scope, 'manifest_sha256': digest(encoded(manifest)), 'profile_node': plan['context']['profile_node'], 'state': 'same_directory_content_verified', 'cold_restore_qualified': False}
        if admission['schema'] == 2:
            verified_at = int(time.time())
            need(verified_at >= receipt['completed_at'], 'recovery_verification_clock_reversed')
            restored.update(schema=2, recovery_class=FUNDED_CLASS, admission_sha256=plan['context']['admission_sha256'],
                            backup_receipt_sha256=digest(receipt_bytes), archive_sha256=receipt['archive_sha256'], verified_at=verified_at)
        write_file(recovery / 'restore-receipt.json', encoded(restored))
    return {'ok': True, 'action': 'restore', 'manifest_sha256': digest(encoded(manifest)), 'financial_authority': False, 'recovery_class': FUNDED_CLASS if admission['schema'] == 2 else 'same-directory-content-only', 'quarantine_retained_stopped': True, 'cold_restore_qualified': False}

def main():
    class Parser(argparse.ArgumentParser):
        def error(self, message): raise Refusal('invalid_public_arguments')
    parser = Parser(description=__doc__); parser.add_argument('--plan', required=True); parser.add_argument('--action', choices=['check', 'backup', 'restore'], default='check'); parser.add_argument('--expect-plan'); parser.add_argument('--expect-source'); parser.add_argument('--key-fd', type=int)
    args = parser.parse_args(); plan, plan_hash, scope, profile, recovery, admission = preflight(Path(args.plan))
    if args.action == 'check': return {'ok': True, 'action': 'check', 'profile_content_read': False, 'key_read': False, 'financial_authority': False, 'scope_sha256': scope}
    need(sys.platform == 'darwin', 'macos_operational_scope_only'); need(args.expect_plan == plan_hash and args.expect_source == digest(Path(__file__).read_bytes()), 'exact_source_and_plan_review_required')
    stopped_history(admission, profile)
    cipher_module(); resource.setrlimit(resource.RLIMIT_CORE, (0, 0)); os.umask(0o077)
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    key = borrow_key(args.key_fd)
    try: return (backup if args.action == 'backup' else restore)(plan, plan_hash, scope, profile, recovery, admission, key)
    finally: key[:] = bytes(len(key))

if __name__ == '__main__':
    try: result = main()
    except BaseException as error:
        if isinstance(error, SystemExit): raise
        causes = {2: 'required_path_missing', 13: 'private_path_access_denied', 17: 'owned_path_exists_reconcile', 5: 'storage_io_error', 28: 'storage_full', 1: 'process_or_storage_permission_unknown'}
        print(json.dumps({'ok': False, 'cause': str(error) if isinstance(error, Refusal) else causes.get(getattr(error, 'errno', None), 'backup_operation_unknown_state_preserved'), 'financial_authority': False})); raise SystemExit(1)
    print(json.dumps(result, sort_keys=True))
