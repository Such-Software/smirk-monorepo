#!/usr/bin/env python3
"""Retire one reviewed, unstarted native case without altering stock or custody.

The default check reads public evidence only. Execute has a single mutation:
retain an external intent, then rename the entire native root without replacing
anything. There is no authoring, Keychain, budget-release, deletion or rollback
API. Fresh enrollment is a separate reviewed operation. Filesystem fences and
process observations require cooperative same-owner launch quiescence; they do
not prevent arbitrary same-owner replacement, rollback or concurrent launch.
"""
import argparse
import copy
import ctypes
from datetime import datetime
import errno
import fcntl
import hashlib
import importlib.util
import math
import os
from pathlib import Path
import pwd
import plistlib
import resource
import sqlite3
import stat
import sys
import time
from urllib.parse import quote

sys.dont_write_bytecode = True
MAKER_PATH = Path(__file__).resolve().with_name('control-basicswap-stock-maker.py')
MAKER_SHA = '1e4d3a133421ed110377804dfeb7a8816d7e7dfdfb271055c9e26252c6b6735d'
OBSERVER_SHA = 'cdb1ad6e241fbeaeb42f6eb04821e9cb4c843d32d84dad31977f011e4a7061c0'
LIFECYCLE_SHA = '04af22fc9803840711cf3703d8853f104a9de36e7a4daf9433214eabe6c9bf5a'
MODERN_OBSERVER_SHA = '61dbb3fad4e5647072b93b91623066f2a50ca4fa0cc79aa96f29d1db3771437d'
LEGACY_PUBLIC_MAKER_SHA = '2adfa1c8d550d8e6b4e7ac5caca5b9a645e3895e15ba83df67e19b7f45eea8ae'
PRIOR_PUBLIC_MAKER_SHA = '74764e1e60224e825990c9458562bc40123ffd34e378583b5bae13e4eb911c63'
PREVIOUS_PUBLIC_MAKER_SHA = '15dae2a7f010c463a035e21b2a9e5a980936a117838829eee09fe6ae58d09768'
PUBLIC_MAKER_SHA = '992a9ae3898fea9fe2c30ac4a0e982272743b2b073273880e13f1ba565fdee7a'
RETAINED_PUBLIC_MAKER_SHA = '6f18d7baf88d61fc5c1bd5cc24e7c713abbfd25235db656076daea84aa1f610f'
_source = MAKER_PATH.read_bytes()
if hashlib.sha256(_source).hexdigest() not in (MAKER_SHA, PUBLIC_MAKER_SHA):
    raise SystemExit('reviewed maker support source changed')
_spec = importlib.util.spec_from_file_location('retirement_maker_support', MAKER_PATH)
m = importlib.util.module_from_spec(_spec)
exec(compile(_source, str(MAKER_PATH), 'exec'), m.__dict__)
Refusal, need, sha, canonical = m.Refusal, m.need, m.sha, m.canonical
APP_ID = 'cash.smirk.wallet.swap-qualification'
PRODUCTION_APP_ID = 'cash.smirk.wallet'
PRODUCTION_BUNDLE = Path('/Applications/Smirk Wallet.app')
PROCESS_FIELDS = ('pid', 'ppid', 'uid', 'ruid', 'started_seconds', 'started_micros', 'executable', 'executable_sha256')
NATIVE_FILES = ('active-case.json', 'enrollment-intent.json', 'enrollment-receipt.json', 'enrollment.lock')
SUMMARY_FIELDS = ('num_swapping', 'num_network_offers', 'num_sent_offers', 'num_sent_active_offers', 'num_recv_bids', 'num_sent_bids', 'num_sent_active_bids', 'num_recv_active_bids', 'num_available_bids', 'num_watched_outputs')
GET_PATHS = ('/json', '/json/updatestatus', '/json/wallets/LTC', '/json/wallets/WOW')


def digest(value):
    need(isinstance(value, str) and m.HEX.fullmatch(value), 'public_sha256_required')
    return value


def node(info):
    return {'device': str(info.st_dev), 'inode': str(info.st_ino)}


def validate_node(value):
    m.exact(value, ('device', 'inode'))
    need(all(isinstance(v, str) and v.isascii() and v.isdecimal() and str(int(v)) == v and len(v) <= 24 for v in value.values()), 'canonical_node_identity_required')


def directory(path, expected=None, private=True):
    m.no_links(path)
    info = path.lstat()
    need(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o022 and (not private or stat.S_IMODE(info.st_mode) == 0o700), 'private_directory_required')
    need(expected is None or node(info) == expected, 'reviewed_directory_identity_changed')
    return info


def names(path, maximum=8):
    found = set()
    with os.scandir(path) as entries:
        for entry in entries:
            need(len(found) < maximum, 'directory_inventory_bound_exceeded')
            found.add(entry.name)
    return found


def reference(value):
    m.exact(value, ('path', 'sha256'))
    m.absolute(value['path'])
    digest(value['sha256'])


def referenced(value, private=True, maximum=m.LIMIT):
    raw = m.read_bytes(m.absolute(value['path']), private=private, maximum=maximum)
    need(sha(raw) == value['sha256'], 'reviewed_evidence_changed')
    return raw


def process(value):
    m.exact(value, PROCESS_FIELDS)
    for key in ('pid', 'ppid'):
        m.integer(value[key], 2 if key == 'pid' else 1, 2**31 - 1)
    for key in ('uid', 'ruid', 'started_seconds', 'started_micros'):
        m.integer(value[key], 0, 999999 if key == 'started_micros' else 2**63 - 1)
    need(value['uid'] == value['ruid'] == os.getuid(), 'reviewed_process_owner_required')
    m.absolute(value['executable'])
    digest(value['executable_sha256'])


def validate(review, now=None, fresh=True):
    need(sha(_source) == MAKER_SHA, 'historical_retirement_requires_original_source')
    now = int(time.time()) if now is None else now
    m.exact(review, ('schema', 'self_sha256', 'valid_until', 'original', 'native', 'peers', 'evidence', 'operator'))
    need(type(review['schema']) is int and review['schema'] in (1, 2), 'unsupported_retirement_review')
    digest(review['self_sha256'])
    m.integer(review['valid_until'], 1, 2**53 - 1)
    if fresh:
        m.integer(review['valid_until'], now + 1, now + 86400)
    original = review['original']
    m.exact(original, ('review', 'maker_source', 'binding_sha256', 'intent_sha256', 'lease_sha256', 'directory_node', 'refusal') if review['schema'] == 1 else ('review', 'maker_source', 'binding_sha256', 'intent_sha256', 'receipt_sha256', 'directory_node', 'prebid_refusal', 'offer', 'peer_offer_views'))
    for key in ('review', 'maker_source') + (('refusal',) if review['schema'] == 1 else ('prebid_refusal',)):
        reference(original[key])
    for key in ('binding_sha256', 'intent_sha256', 'lease_sha256' if review['schema'] == 1 else 'receipt_sha256'):
        digest(original[key])
    validate_node(original['directory_node'])
    if review['schema'] == 2:
        m.exact(original['offer'], ('offer_id', 'created_at', 'expire_at'))
        need(isinstance(original['offer']['offer_id'], str) and m.ID.fullmatch(original['offer']['offer_id']), 'acknowledged_offer_id_required')
        m.integer(original['offer']['created_at'], 1, 2**53 - 1)
        m.integer(original['offer']['expire_at'], original['offer']['created_at'] + 1, 2**53 - 1)
        m.exact(original['peer_offer_views'], ('peer-a', 'peer-b'))
        for view in original['peer_offer_views'].values():
            m.exact(view, ('created_at', 'expire_at', 'amount_negotiable'))
            m.integer(view['created_at'], 1, 2**53 - 1)
            m.integer(view['expire_at'], view['created_at'] + 1, 2**53 - 1)
            m.integer(view['amount_negotiable'], 0, 1)
        a_view, b_view = original['peer_offer_views']['peer-a'], original['peer_offer_views']['peer-b']
        need(all(a_view[key] == original['offer'][key] for key in ('created_at', 'expire_at')), 'received_offer_anchor_changed')
        need(abs(a_view['created_at'] - b_view['created_at']) <= 600, 'retained_offer_clock_skew_exceeded')
    native = review['native']
    m.exact(native, ('root_node', 'files', 'exposure', 'author_executables', 'production_app_exclusion') + (('opaque_journal',) if review['schema'] == 2 else ()))
    if review['schema'] == 2:
        m.exact(native['opaque_journal'], ('directory_node', 'files'))
        validate_node(native['opaque_journal']['directory_node'])
        m.exact(native['opaque_journal']['files'], ('checkpoint', 'lock'))
        for value in native['opaque_journal']['files'].values():
            digest(value)
    validate_node(native['root_node'])
    m.exact(native['files'], NATIVE_FILES)
    for value in native['files'].values():
        digest(value)
    m.exact(native['exposure'], ('ltc', 'wow'))
    for value in native['exposure'].values():
        m.amount(value)
    need(isinstance(native['author_executables'], list) and 1 <= len(native['author_executables']) <= 4, 'reviewed_native_executables_required')
    for value in native['author_executables']:
        reference(value)
    need(len({v['path'] for v in native['author_executables']}) == len(native['author_executables']), 'duplicate_native_executable')
    exclusion = native['production_app_exclusion']
    if exclusion is not None:
        m.exact(exclusion, ('executable', 'info_plist', 'evidence', 'applications_node'))
        validate_node(exclusion['applications_node'])
        for key in ('executable', 'info_plist', 'evidence'):
            reference(exclusion[key])
        need(exclusion['executable']['path'] == str(PRODUCTION_BUNDLE / 'Contents/MacOS/smirk-desktop') and exclusion['info_plist']['path'] == str(PRODUCTION_BUNDLE / 'Contents/Info.plist'), 'fixed_production_application_required')
        need(all(author['path'] != exclusion['executable']['path'] and author['sha256'] != exclusion['executable']['sha256'] for author in native['author_executables']), 'production_exclusion_overlaps_author')
    m.exact(review['peers'], ('peer-a', 'peer-b'))
    for peer in review['peers'].values():
        m.exact(peer, ('engine', 'supervisor', 'profile_node', 'ltc_address_sha256', 'wow_address_sha256', 'ltc_atoms', 'wow_atoms', 'identity_inventory_sha256'))
        process(peer['engine'])
        process(peer['supervisor'])
        need(peer['engine']['ppid'] == peer['supervisor']['pid'], 'reviewed_supervision_required')
        validate_node(peer['profile_node'])
        for key in ('ltc_address_sha256', 'wow_address_sha256', 'identity_inventory_sha256'):
            digest(peer[key])
        for key in ('ltc_atoms', 'wow_atoms'):
            need(peer[key] == '0' or isinstance(peer[key], str) and m.amount(peer[key]) > 0, 'canonical_wallet_balance_required')
    a, b = review['peers']['peer-a'], review['peers']['peer-b']
    need(a['engine']['pid'] != b['engine']['pid'], 'distinct_peer_processes_required')
    need(a['ltc_atoms'] == b['wow_atoms'] == '0' and a['wow_atoms'] == native['exposure']['wow'] and b['ltc_atoms'] == native['exposure']['ltc'], 'original_dedicated_capital_changed')
    m.exact(review['evidence'], ('funding', 'budget'))
    for value in review['evidence'].values():
        reference(value)
    m.exact(review['operator'], ('native_launches_stopped', 'exclusive_control'))
    need(all(value is True for value in review['operator'].values()), 'explicit_cooperative_quiescence_required')
    return review


def historical_review(value, home):
    """Validate historical terms without extending their command authority."""
    need(isinstance(value, dict) and isinstance(value.get('case'), dict), 'original_review_unknown')
    expiry = m.integer(value['case'].get('valid_until'), 2, 2**53 - 1)
    normalized = copy.deepcopy(value)
    if type(value.get('schema')) is int and value['schema'] == 1:
        need(not any(k in value['case'] for k in ('ltc_fee_rate', 'wow_fee_rate')), 'legacy_review_fields_unknown')
        normalized['schema'] = 2
        for coin in ('ltc', 'wow'):
            normalized['case'][coin + '_fee_rate'] = value['case'].get('max_' + coin + '_fee_rate')
    m.validate(normalized, now=expiry - 1, home=home)
    need(normalized['action'] == {'operation': 'publish'}, 'original_publication_required')
    return normalized


def load_original(review, home):
    raw = referenced(review['original']['review'])
    original = m.decode(raw)
    need(canonical(original) == raw, 'canonical_original_review_required')
    return original, historical_review(original, home)


def predecessor_check(review, home, now):
    ref = review['original']
    original, normalized = load_original(review, home)
    sources, case = normalized['sources'], normalized['case']
    need(sha(referenced(ref['maker_source'], private=False)) == sources['self_sha256'], 'original_source_binding_changed')
    need(sources['observer_sha256'] == OBSERVER_SHA and sources['helper_sha256'] == LIFECYCLE_SHA, 'fixed_readonly_dependencies_required')
    for prefix in ('observer', 'helper', 'stock_plan'):
        referenced({'path': sources[prefix + '_path'], 'sha256': sources[prefix + '_sha256']}, private=prefix == 'stock_plan')
    path = Path(case['directory'])
    directory(path, ref['directory_node'])
    tail = 'author.lease' if review['schema'] == 1 else 'publish.receipt.json'
    need(names(path) == {'binding.json', 'publish.intent.json', tail}, 'original_publication_state_changed')
    records = {}
    for key, name in (('binding_sha256', 'binding.json'), ('intent_sha256', 'publish.intent.json'), ('lease_sha256' if review['schema'] == 1 else 'receipt_sha256', tail)):
        raw = m.read_bytes(path / name, private=True)
        need(sha(raw) == ref[key], 'original_publication_record_changed')
        records[name] = m.decode(raw)
    binding = {'schema': 1, 'case_sha256': sha(canonical({'case': original['case'], 'sources': original['sources']}))}
    need(type(records['binding.json'].get('schema')) is int and records['binding.json'] == binding, 'original_publication_binding_changed')
    intent = records['publish.intent.json']
    m.exact(intent, ('schema', 'case_sha256', 'operation', 'path', 'body', 'body_sha256', 'review_sha256', 'state'))
    need(isinstance(intent['body'], dict), 'original_publication_body_unknown')
    ttl = m.integer(intent['body'].get('valid_for_seconds'), 600, case['offer_ttl_secs'])
    body = m.offer_body(case, case['valid_until'] - ttl)
    need(type(intent['schema']) is int and intent == binding | {'operation': 'publish', 'path': '/json/offers/new', 'body': body, 'body_sha256': sha(canonical(body)), 'review_sha256': ref['review']['sha256'], 'state': 'submission_may_occur'}, 'original_publication_intent_changed')
    if review['schema'] == 2:
        offer = ref['offer']
        need(records['publish.receipt.json'] == binding | {'operation': 'publish', 'offer_id': offer['offer_id'], 'state': 'unverified_stock_acknowledgement'}, 'acknowledged_publication_changed')
        views = ref['peer_offer_views']
        need(all(view['expire_at'] == view['created_at'] + ttl and view['created_at'] < case['valid_until'] for view in views.values()), 'acknowledged_offer_expiry_changed')
        failure = m.decode(referenced(ref['prebid_refusal']))
        m.exact(failure, ('schema', 'case_id', 'review_id', 'offer_id', 'operator_pid', 'before_command_intent_reviewed', 'evidence'))
        need(type(failure['schema']) is int and failure['schema'] == 1 and failure['case_id'] == case['case_id'] and failure['review_id'] == case['review_id'] and failure['offer_id'] == offer['offer_id'] and failure['before_command_intent_reviewed'] is True, 'reviewed_prebid_refusal_required')
        prior_pid = m.integer(failure['operator_pid'], 2, 2**31 - 1)
        m.exact(failure['evidence'], ('operator_source', 'engine_source', 'wire_source', 'launch_intent', 'exit', 'stdout', 'stderr'))
        for value in failure['evidence'].values():
            reference(value)
            referenced(value, private=False)
        # This is a separately reviewed execution-order claim. Ciphertext size
        # or contents never authenticate an empty command history.
        earliest = max(view['expire_at'] for view in views.values()) + 601
        need(now >= earliest, 'acknowledged_offer_expiry_margin_not_elapsed')
    else:
        lease = records['author.lease']
        m.exact(lease, ('pid',))
        m.integer(lease['pid'], 2, 2**31 - 1)
        refusal = m.decode(referenced(ref['refusal']))
        m.exact(refusal, ('schema', 'at', 'automatic_retry', 'exit_code', 'result', 'review_sha256'))
        m.exact(refusal['result'], ('cause', 'ok', 'settlement_verified'))
        need(type(refusal['schema']) is int and refusal['schema'] == 1 and refusal['automatic_retry'] is False and type(refusal['exit_code']) is int and refusal['exit_code'] != 0 and refusal['result']['ok'] is False and refusal['result']['settlement_verified'] is False and refusal['review_sha256'] == ref['review']['sha256'], 'original_failed_publication_required')
        need(isinstance(refusal['result']['cause'], str) and 1 <= len(refusal['result']['cause']) <= 256, 'original_public_refusal_required')
        try:
            when = datetime.fromisoformat(refusal['at'])
            need(when.tzinfo is not None and when.utcoffset().total_seconds() == 0, 'utc_completion_required')
            completed = when.timestamp()
        except (TypeError, ValueError, OverflowError):
            raise Refusal('public_completion_invalid') from None
        need(math.isfinite(completed) and 0 < completed <= now and completed < case['valid_until'], 'original_completion_outside_admission')
        earliest = math.floor(completed + case['offer_ttl_secs'] + 600) + 1
        need(now >= earliest, 'original_offer_expiry_margin_not_elapsed')
        prior_pid = lease['pid']
    b = review['peers']['peer-b']
    need(b['engine']['pid'] == case['engine_pid'] and all(b[coin + '_address_sha256'] == case[coin + '_address_sha256'] for coin in ('ltc', 'wow')), 'original_stock_scope_changed')
    need(int(b['ltc_atoms']) >= int(case['ltc_atoms']) + int(case['ltc_fee_reserve_atoms']) and int(review['peers']['peer-a']['wow_atoms']) > int(case['wow_atoms']), 'original_giving_reserve_unavailable')
    return normalized, prior_pid, earliest


def root_path(home):
    return home / 'Library/Application Support' / APP_ID / 'local-swap-engine'


def slots(home, case):
    root = root_path(home)
    suffix = case['case_id'] + '-' + case['review_id']
    return root, root.parent / ('unstarted-retirement-' + suffix), root.parent / ('local-swap-engine.retired-' + suffix)


def array_digest(value):
    need(isinstance(value, list) and len(value) == 32 and all(type(v) is int and 0 <= v <= 255 for v in value), 'native_public_digest_invalid')
    return bytes(value).hex()


def native_check(review, case, path):
    directory(path, review['native']['root_node'])
    journal_name = 'case-' + case['case_id']
    need(names(path) == set(NATIVE_FILES) | ({journal_name} if review['schema'] == 2 else set()), 'native_command_or_unknown_state_present')
    raw, snapshot = {}, {}
    for name in NATIVE_FILES:
        raw[name] = m.read_bytes(path / name, private=True)
        need(sha(raw[name]) == review['native']['files'][name], 'native_enrollment_file_changed')
        snapshot[name] = node((path / name).lstat()) | {'sha256': sha(raw[name])}
    if review['schema'] == 2:
        journal = path / journal_name
        expected = review['native']['opaque_journal']
        directory(journal, expected['directory_node'])
        need(names(journal) == {'checkpoint', 'lock'}, 'opaque_journal_inventory_changed')
        snapshot[journal_name] = expected['directory_node']
        for name in ('checkpoint', 'lock'):
            data = m.read_bytes(journal / name, private=True, maximum=16 * 1024 * 1024)
            need(sha(data) == expected['files'][name], 'opaque_journal_bytes_changed')
            snapshot[journal_name + '/' + name] = node((journal / name).lstat()) | {'sha256': sha(data)}
        directory(journal, expected['directory_node'])
    need(raw['enrollment.lock'] == b'', 'native_enrollment_lock_changed')
    profile = m.decode(raw['active-case.json'])
    need(type(profile.get('schema')) is int and profile['schema'] == 1 and profile.get('applicationIdentifier') == APP_ID, 'native_qualification_profile_required')
    mandate, admission = profile['mandate'], profile['admission']
    need(profile['reviewId'] == case['review_id'] == array_digest(admission['evidence_digest']) and array_digest(mandate['case_id']) == case['case_id'] == array_digest(admission['case_id']), 'native_case_review_changed')
    need(mandate['direction'] == 'LtcForWow' and mandate['side'] == 'Taker' and admission['network'] == 'mainnet' and admission['source_commit'] == m.PIN and admission['version'] == '0.19.0' and type(admission['protocol_version']) is int and admission['protocol_version'] == 7, 'native_counterpart_scope_changed')
    need(admission['dedicated_wallets'] is True and admission['exclusive_case'] is True, 'native_custody_scope_changed')
    for key in ('ltc_atoms', 'wow_atoms', 'offer_ttl_secs', 'lock_secs', 'max_ltc_fee_rate', 'max_wow_fee_rate'):
        need(type(mandate[key]) is int and mandate[key] == int(case[key]), 'native_mandate_terms_changed')
    need(type(mandate['valid_until']) is int and type(admission['valid_until']) is int and min(mandate['valid_until'], admission['valid_until']) == case['valid_until'], 'original_financial_expiry_changed')
    need(mandate['peer_messaging_address'] == case['local_messaging_address'] and admission['local_messaging_address'] == case['peer_messaging_address'], 'native_peer_identity_changed')
    need(profile['exposure'] == review['native']['exposure'], 'native_exposure_changed')
    expected = review['peers']['peer-a']['engine']
    wanted = {'pid': expected['pid'], 'uid': expected['uid'], 'startedSeconds': expected['started_seconds'], 'startedMicros': expected['started_micros'], 'executable': expected['executable'], 'executableSha256': expected['executable_sha256']}
    need(profile['process'] == wanted, 'native_process_lifetime_changed')
    intent = m.decode(raw['enrollment-intent.json'])
    m.exact(intent, ('schema', 'caseId', 'reviewId', 'account', 'profileSha256', 'profileBytes', 'admittedAt'))
    need(type(intent['schema']) is int and intent['schema'] == 1 and intent['caseId'] == case['case_id'] and intent['reviewId'] == case['review_id'] and intent['account'] == case['case_id'] + '/' + case['review_id'] and intent['profileSha256'] == sha(raw['active-case.json']) and isinstance(intent['profileBytes'], str) and intent['profileBytes'].encode() == raw['active-case.json'], 'native_enrollment_intent_changed')
    m.integer(intent['admittedAt'], 1, case['valid_until'] - 1)
    receipt = m.decode(raw['enrollment-receipt.json'])
    need(type(receipt.get('schema')) is int and receipt == {'schema': 1, 'status': 'enrolled-not-financially-qualified', 'intentSha256': sha(raw['enrollment-intent.json']), 'caseId': case['case_id'], 'reviewId': case['review_id']}, 'native_enrollment_receipt_changed')
    directory(path, review['native']['root_node'])
    return snapshot, profile


def stable_metadata(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid,
            info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def installation_boundary(info, expected):
    validate_node(expected)
    need(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and info.st_gid == 80
         and stat.S_IMODE(info.st_mode) == 0o775 and node(info) == expected,
         'reviewed_applications_boundary_changed')


def production_artifact(ref, applications_node):
    """Read only the fixed production binary/plist through retained directory FDs.

    /Applications is the sole exception to the shared no-writable-ancestor
    rule: the reviewed root:admin 0775 installation boundary. Every child and
    leaf remains strict; no file is changed and no other reader inherits this.
    """
    reference(ref)
    path = Path(ref['path'])
    executable = PRODUCTION_BUNDLE / 'Contents/MacOS/smirk-desktop'
    plist = PRODUCTION_BUNDLE / 'Contents/Info.plist'
    need(path in (executable, plist), 'fixed_production_artifact_required')
    maximum = 256 * 1024 * 1024 if path == executable else m.LIMIT
    boundary = PRODUCTION_BUNDLE.parent
    m.no_links(boundary.parent)
    before = boundary.lstat()
    installation_boundary(before, applications_node)
    fds, chain = [], []
    try:
        fd = os.open(boundary, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        fds.append(fd)
        need(stable_metadata(os.fstat(fd)) == stable_metadata(before), 'production_boundary_changed_during_open')
        chain.append((boundary, fd, before))
        parts = path.relative_to(boundary).parts
        current = boundary
        for part in parts[:-1]:
            current = current / part
            entry = os.stat(part, dir_fd=fd, follow_symlinks=False)
            need(stat.S_ISDIR(entry.st_mode) and entry.st_uid in (0, os.getuid())
                 and not entry.st_mode & 0o022, 'unsafe_production_child_directory')
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            fds.append(child)
            need(stable_metadata(os.fstat(child)) == stable_metadata(entry), 'production_directory_changed_during_open')
            chain.append((current, child, entry))
            fd = child
        leaf = os.stat(parts[-1], dir_fd=fd, follow_symlinks=False)
        need(stat.S_ISREG(leaf.st_mode) and leaf.st_uid in (0, os.getuid())
             and not leaf.st_mode & 0o022 and leaf.st_nlink == 1
             and 0 <= leaf.st_size <= maximum, 'unsafe_production_artifact')
        leaf_fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        fds.append(leaf_fd)
        need(stable_metadata(os.fstat(leaf_fd)) == stable_metadata(leaf), 'production_artifact_changed_during_open')
        data = bytearray()
        while len(data) <= maximum:
            chunk = os.read(leaf_fd, min(65536, maximum + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
        need(len(data) == leaf.st_size and len(data) <= maximum
             and stable_metadata(os.fstat(leaf_fd)) == stable_metadata(leaf)
             and stable_metadata(os.stat(parts[-1], dir_fd=fd, follow_symlinks=False)) == stable_metadata(leaf),
             'production_artifact_changed_during_read')
        for entry_path, entry_fd, entry in reversed(chain):
            need(stable_metadata(os.fstat(entry_fd)) == stable_metadata(entry)
                 and stable_metadata(entry_path.lstat()) == stable_metadata(entry),
                 'production_directory_changed_during_read')
        installation_boundary(boundary.lstat(), applications_node)
        m.no_links(boundary.parent)
        need(sha(data) == ref['sha256'], 'production_artifact_hash_changed')
        return bytes(data)
    finally:
        for fd in reversed(fds):
            os.close(fd)


def production_exclusion(review):
    """Bind an independently reviewed v0.3.1 artifact/source observation.

    A plist, filename or caller boolean alone is insufficient. The public
    admission receipt binds the release provenance and reviewed source report;
    it is not an independently reproduced build or a generic ignore rule.
    """
    exclusion = review['native']['production_app_exclusion']
    if exclusion is None:
        return None
    need(all(author['path'] != exclusion['executable']['path'] and author['sha256'] != exclusion['executable']['sha256'] for author in review['native']['author_executables']), 'production_exclusion_overlaps_author')
    need(exclusion['executable']['path'] == str(PRODUCTION_BUNDLE / 'Contents/MacOS/smirk-desktop') and exclusion['info_plist']['path'] == str(PRODUCTION_BUNDLE / 'Contents/Info.plist'), 'fixed_production_application_required')
    production_artifact(exclusion['executable'], exclusion['applications_node'])
    raw_plist = production_artifact(exclusion['info_plist'], exclusion['applications_node'])
    try:
        plist = plistlib.loads(raw_plist)
    except (ValueError, TypeError, plistlib.InvalidFileException):
        raise Refusal('production_plist_invalid') from None
    need(isinstance(plist, dict) and plist.get('CFBundleIdentifier') == PRODUCTION_APP_ID != APP_ID and plist.get('CFBundleExecutable') == 'smirk-desktop' and plist.get('CFBundleShortVersionString') == plist.get('CFBundleVersion') == '0.3.1', 'production_application_identity_changed')
    evidence = m.decode(referenced(exclusion['evidence']))
    m.exact(evidence, ('schema', 'application_identifier', 'source_commit', 'executable_sha256', 'info_plist_sha256', 'qualification_authoring_absent', 'build_provenance', 'source_review'))
    need(type(evidence['schema']) is int and evidence['schema'] == 1 and evidence['application_identifier'] == PRODUCTION_APP_ID and evidence['qualification_authoring_absent'] is True and isinstance(evidence['source_commit'], str) and m.re.fullmatch(r'[0-9a-f]{40}', evidence['source_commit']), 'reviewed_production_source_required')
    need(evidence['executable_sha256'] == exclusion['executable']['sha256'] and evidence['info_plist_sha256'] == exclusion['info_plist']['sha256'], 'production_evidence_artifact_mismatch')
    for key in ('build_provenance', 'source_review'):
        reference(evidence[key])
    provenance = m.decode(referenced(evidence['build_provenance'], private=False))
    observed = m.decode(referenced(evidence['source_review']))
    need(isinstance(provenance, dict) and provenance.get('schema') == 'smirk-release-artifacts-v2' and provenance.get('version') == '0.3.1' and provenance.get('platform') == 'macos' and provenance.get('source_commit') == evidence['source_commit'], 'production_release_provenance_mismatch')
    need(isinstance(observed, dict) and type(observed.get('schema')) is int and observed['schema'] == 1 and observed.get('source_commit') == evidence['source_commit'] and observed.get('source_tree') == provenance.get('source_tree') and isinstance(observed.get('source_tree'), str) and m.re.fullmatch(r'[0-9a-f]{40}', observed['source_tree']) and observed.get('application_identifier') == PRODUCTION_APP_ID and observed.get('version') == '0.3.1', 'production_source_observation_mismatch')
    need(observed.get('executable') == exclusion['executable'] and observed.get('info_plist') == exclusion['info_plist'] and observed.get('release_provenance') == evidence['build_provenance'] and observed.get('archive_member') == 'Smirk Wallet.app/Contents/MacOS/smirk-desktop' and observed.get('archive_member_sha256') == evidence['executable_sha256'], 'production_archive_member_binding_mismatch')
    reference(observed.get('archive'))
    artifacts = provenance.get('artifacts')
    need(isinstance(artifacts, list) and len(artifacts) <= 16 and sum(isinstance(v, dict) and v.get('name') == 'Smirk Wallet.app.tar.gz' and v.get('sha256') == observed['archive']['sha256'] for v in artifacts) == 1, 'production_archive_provenance_mismatch')
    inventory = observed.get('source_directory_inventory')
    need(inventory == ['packages/desktop/src-tauri/src/browser_plugin.rs', 'packages/desktop/src-tauri/src/main.rs'], 'reviewed_production_native_inventory_changed')
    files = observed.get('source_files')
    m.exact(files, ('packages/desktop/src-tauri/Cargo.toml', 'packages/desktop/src-tauri/src/browser_plugin.rs', 'packages/desktop/src-tauri/src/main.rs', 'packages/desktop/src-tauri/tauri.conf.json'))
    for ref in files.values():
        reference(ref)
        referenced(ref, private=False)
    # The independent source review, not this field inventory, establishes the
    # absence of qualification authors. Recheck every binding at each census.
    return exclusion['executable']['path']


def check_evidence(review, home, now, archived=False):
    need(sha(m.read_bytes(Path(__file__))) == review['self_sha256'], 'retirement_source_changed')
    for ref in review['evidence'].values():
        referenced(ref)
    production_exclusion(review)
    for ref in review['native']['author_executables']:
        referenced(ref, private=False, maximum=256 * 1024 * 1024)
    original, prior_pid, earliest = predecessor_check(review, home, now)
    root, slot, archive = slots(home, original['case'])
    directory(root.parent, private=False)
    if archived:
        need(not os.path.lexists(root), 'native_root_reappeared')
    snapshot, profile = native_check(review, original['case'], archive if archived else root)
    return original, prior_pid, earliest, snapshot, profile


def require_writer_absent(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return
    except OSError as error:
        raise Refusal('prior_writer_liveness_' + errno.errorcode.get(error.errno, 'UNKNOWN').lower()) from None
    raise Refusal('prior_writer_pid_live_or_reused')


def native_process_paths():
    """Kernel executable paths only, no argv, environments or process signals."""
    need(sys.platform == 'darwin', 'macos_native_author_census_required')
    lib = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    lib.proc_listpids.argtypes = (ctypes.c_uint, ctypes.c_uint, ctypes.c_void_p, ctypes.c_int)
    lib.proc_listpids.restype = ctypes.c_int
    lib.proc_pidpath.argtypes = (ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32)
    lib.proc_pidpath.restype = ctypes.c_int
    capacity = 8192
    pids = (ctypes.c_int * capacity)()
    count = lib.proc_listpids(4, os.getuid(), pids, ctypes.sizeof(pids))
    need(0 < count < ctypes.sizeof(pids) and count % ctypes.sizeof(ctypes.c_int) == 0, 'native_process_census_unknown')
    paths = []
    for pid in pids[:count // ctypes.sizeof(ctypes.c_int)]:
        if pid <= 0:
            continue
        buffer = ctypes.create_string_buffer(4096)
        ctypes.set_errno(0)
        length = lib.proc_pidpath(pid, buffer, len(buffer))
        if length <= 0:
            need(ctypes.get_errno() == errno.ESRCH, 'native_process_path_unknown')
            continue
        need(length < len(buffer), 'native_process_path_truncated')
        paths.append(os.fsdecode(buffer.value))
    return paths


def require_native_absent(review, paths=None):
    paths = native_process_paths() if paths is None else paths
    exact_paths = {v['path'] for v in review['native']['author_executables']}
    excluded = production_exclusion(review)
    need(not any(path in exact_paths or Path(path).name in ('smirk-desktop', 'smirk-local-swap-enroll') and path != excluded for path in paths), 'native_author_running')


def database_snapshot(path, expected_node, retained=None, peer_name=None, current=None):
    """Read all historical row counts, never only active or paginated API rows."""
    directory(path, expected_node)
    db = path / 'db.sqlite'
    m.no_links(db)
    before = db.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and stat.S_IMODE(before.st_mode) == 0o600 and before.st_nlink == 1 and before.st_size <= 512 * 1024 * 1024, 'private_stock_database_required')
    need(not os.path.lexists(Path(str(db) + '-journal')), 'live_rollback_journal_requires_reconciliation')
    if os.path.lexists(Path(str(db) + '-wal')):
        need(os.path.lexists(Path(str(db) + '-shm')), 'existing_wal_shared_memory_required')
    for suffix in ('-wal', '-shm'):
        sidecar = Path(str(db) + suffix)
        if os.path.lexists(sidecar):
            m.no_links(sidecar)
            info = sidecar.lstat()
            need(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1 and info.st_size <= 512*1024*1024, 'unsafe_database_sidecar')
    end = time.monotonic() + 2
    connection = sqlite3.connect('file:' + quote(str(db), safe='/') + '?mode=ro', uri=True, timeout=.2)
    try:
        connection.execute('PRAGMA query_only=ON')
        connection.set_progress_handler(lambda: int(time.monotonic() > end), 1000)
        connection.execute('BEGIN')
        versions = connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
        need(dict(versions) == {'db_version': 40, 'db_data_version': 10} and len(versions) == 2, 'pinned_database_versions_required')
        counts = {table: connection.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] for table in ('offers', 'bids', 'actions')}
        need(all(type(counts[table]) is int and counts[table] == (1 if current is not None and table == 'bids' else 0) for table in ('bids', 'actions')), 'full_stock_history_not_empty')
        if retained is None:
            need(counts['offers'] == 0, 'full_stock_history_not_empty')
        else:
            need(counts['offers'] == (2 if current is not None else 1), 'exact_retained_offer_history_required')
            check_retained_database(connection, retained, peer_name, current)
        rows = connection.execute('SELECT addr,pubkey,use_type,active_ind FROM smsgaddresses ORDER BY addr LIMIT 17').fetchall()
        need(len(rows) <= 16, 'messaging_inventory_bound_exceeded')
        inventory = [dict(zip(('addr', 'pubkey', 'use_type', 'active_ind'), row)) for row in rows]
        need(node(db.lstat()) == node(before), 'stock_database_replaced')
        directory(path, expected_node)
        return inventory
    except sqlite3.Error as error:
        code = getattr(error, 'sqlite_errorcode', None)
        raise Refusal('sqlite_' + str(code) if type(code) is int else 'sqlite_snapshot_unavailable') from None
    finally:
        connection.close()


def check_retained_database(connection, retained, peer_name, current=None):
    """Exact public offer fields only; no transaction, key or payload reads."""
    case, offer, views = retained['case'], retained['offer'], retained['peer_offer_views']
    need(peer_name in ('peer-a', 'peer-b') and int(time.time()) > max(view['expire_at'] for view in views.values()) + 600, 'retained_offer_not_expired')
    view = views[peer_name]
    for table in ('transactions', 'prefunded_transactions'):
        need(connection.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] == 0, 'retained_offer_funding_or_swap_history_present')
    if current is None:
        need(connection.execute('SELECT COUNT(*) FROM xmr_swaps').fetchone()[0] == 0, 'retained_offer_funding_or_swap_history_present')
    else:
        need(peer_name == 'peer-b' and current['offer_id'] != offer['offer_id'], 'distinct_current_offer_required')
        need(connection.execute('SELECT bid_id,offer_id FROM bids LIMIT 2').fetchall() == [(bytes.fromhex(current['bid_id']), bytes.fromhex(current['offer_id']))], 'current_bid_history_changed')
        need(connection.execute('SELECT bid_id FROM xmr_swaps LIMIT 2').fetchall() == [(bytes.fromhex(current['bid_id']),)], 'current_swap_history_changed')
    fields = ('offer_id', 'active_ind', 'protocol_version', 'coin_from', 'coin_to', 'amount_from', 'amount_to', 'min_bid_amount', 'time_valid', 'lock_type', 'lock_value', 'swap_type', 'addr_from', 'addr_to', 'created_at', 'expire_at', 'amount_negotiable', 'rate_negotiable', 'was_sent', 'bid_reversed', 'auto_accept_type', 'message_nets')
    rows = connection.execute('SELECT ' + ','.join(fields) + ' FROM offers WHERE offer_id=? LIMIT 2', (bytes.fromhex(offer['offer_id']),)).fetchall()
    need(len(rows) == 1, 'exact_retained_offer_history_required')
    expected = (bytes.fromhex(offer['offer_id']), 1, 7, 3, 9, int(case['ltc_atoms']), int(case['wow_atoms']), int(case['ltc_atoms']), view['expire_at'] - view['created_at'], 2, case['lock_secs'], 5, case['local_messaging_address'], case['peer_messaging_address'], view['created_at'], view['expire_at'], view['amount_negotiable'], 0, int(peer_name == 'peer-b'), 0, 0 if peer_name == 'peer-b' else None, 'nostr')
    need(tuple(rows[0]) == expected, 'retained_offer_terms_or_identity_changed')
    seq = ((case['lock_secs'] + 511) // 512) | (1 << 22)
    xmr = connection.execute('SELECT offer_id,a_fee_rate,b_fee_rate,lock_time_1,lock_time_2 FROM xmr_offers WHERE offer_id=? LIMIT 2', (expected[0],)).fetchall()
    need(len(xmr) == 1 and xmr[0][0] == expected[0] and xmr[0][1] == int(case['ltc_fee_rate']) and type(xmr[0][2]) is int and 0 < xmr[0][2] <= int(case['max_wow_fee_rate']) and xmr[0][3:] == (seq, seq), 'retained_offer_fee_or_lock_changed')
    wanted_ids = {expected[0]} | ({bytes.fromhex(current['offer_id'])} if current else set())
    need({row[0] for row in connection.execute('SELECT offer_id FROM offers LIMIT 3')} == wanted_ids and connection.execute('SELECT COUNT(*) FROM xmr_offers').fetchone()[0] == len(wanted_ids), 'retained_offer_inventory_changed')
    sent = connection.execute('SELECT offer_id FROM sentoffers LIMIT 3').fetchall()
    need(len(sent) == (len(wanted_ids) if peer_name == 'peer-b' else 0) and {row[0] for row in sent} == (wanted_ids if peer_name == 'peer-b' else set()), 'retained_sent_offer_inventory_changed')


def identities(rows, peer, local, remote):
    need(len(rows) == 3 and sha(canonical(rows)) == peer['identity_inventory_sha256'], 'reviewed_messaging_inventory_changed')
    need(all(type(row.get('use_type')) is int and type(row.get('active_ind')) is int and row['active_ind'] == 1 for row in rows) and {row['use_type'] for row in rows} == {1, 3, 4}, 'exclusive_active_messaging_roles_required')
    for row in rows:
        need(isinstance(row.get('addr'), str) and m.re.fullmatch(r'[A-Za-z0-9]{26,128}', row['addr']), 'public_messaging_address_unknown')
        key = row.get('pubkey')
        need(row['use_type'] == 1 and key is None or isinstance(key, str) and m.re.fullmatch(r'0[23][0-9a-f]{64}', key), 'public_messaging_key_unknown')
    need(any(row['addr'] == local and row['use_type'] == 3 for row in rows) and any(row['addr'] == remote and row['use_type'] == 4 for row in rows), 'dedicated_peer_messaging_roles_changed')
    return {row['addr']: row['pubkey'] for row in rows}


def read_only_request(request):
    def get(method, path, body=None):
        need(method == 'GET' and path in GET_PATHS and body is None, 'retirement_get_only')
        return request(method, path)
    return get


class PublicGuard:
    """Maker transport needs check(), not a command journal or write permit."""
    def __init__(self, check):
        self.check = check


def prepare_peers(review, original, check):
    owners, requests, refusal_types = {}, {}, []
    for name in ('peer-a', 'peer-b'):
        read_scope = copy.deepcopy(original)
        read_scope['sources']['self_sha256'] = MAKER_SHA
        read_scope['case'].update(peer=name, engine_pid=review['peers'][name]['engine']['pid'], valid_until=review['valid_until'])
        # This expiry bounds GET transport only. This object is never passed to
        # maker validation, Journal, ready(), or execute_action().
        try:
            owner, request, _, _ = m.prepare_runtime(read_scope, PublicGuard(check))
        finally:
            # Each pinned import creates new class objects. Preserve causes from
            # both peers, including a partially constructed second peer.
            refusal_types.extend(m.REVIEWED_REFUSAL_TYPES)
            m.REVIEWED_REFUSAL_TYPES = tuple(dict.fromkeys(refusal_types))
        owners[name], requests[name] = owner, read_only_request(request)
    return owners, requests


def reconcile(review, original, owners, requests):
    sources, case = original['sources'], original['case']
    plan = m.decode(referenced({'path': sources['stock_plan_path'], 'sha256': sources['stock_plan_sha256']}))
    public_keys = []
    for name in ('peer-a', 'peer-b'):
        peer, owner, request = review['peers'][name], owners[name], requests[name]
        owner.check()
        need(owner.engine == peer['engine'] and owner.supervisor == peer['supervisor'], 'reviewed_peer_lifetime_changed')
        need(Path(owner.profile) == Path(plan['directory']) / name, 'reviewed_peer_profile_changed')
        summary = request('GET', '/json')
        need(isinstance(summary, dict) and summary.get('network') == 'mainnet', 'stock_network_unknown')
        need(all(type(summary.get(key)) is int and summary[key] == (1 if review['schema'] == 2 and name == 'peer-b' and key == 'num_sent_offers' else 0) for key in SUMMARY_FIELDS), 'stock_summary_not_empty')
        version = request('GET', '/json/updatestatus')
        need(isinstance(version, dict) and version.get('current_version') == '0.19.0', 'stock_version_unknown')
        for coin, places in (('ltc', 8), ('wow', 11)):
            wallet = request('GET', '/json/wallets/' + coin.upper())
            need(isinstance(wallet, dict) and wallet.get('expected_seed') is True and wallet.get('locked') is False and isinstance(wallet.get('deposit_address'), str), 'dedicated_wallet_unknown')
            need(sha(wallet['deposit_address'].encode()) == peer[coin + '_address_sha256'], 'dedicated_wallet_address_changed')
            blocks = m.integer(wallet.get('blocks'), 1, 2**63 - 1)
            if coin == 'ltc':
                need(wallet.get('connection_type') == 'electrum', 'reviewed_electrum_connection_required')
            else:
                need(m.integer(wallet.get('wallet_blocks'), 1, 2**63 - 1) >= blocks, 'wow_wallet_scan_unknown')
            need(m.atoms(wallet.get('unconfirmed'), places) == 0 and m.atoms(wallet.get('balance'), places) == int(peer[coin + '_atoms']), 'reviewed_capital_changed_or_unconfirmed')
        rows = database_snapshot(Path(plan['directory']) / name, peer['profile_node'], {'case': case, 'offer': review['original']['offer'], 'peer_offer_views': review['original']['peer_offer_views']} if review['schema'] == 2 else None, name)
        local, remote = case['local_messaging_address'], case['peer_messaging_address']
        if name == 'peer-a':
            local, remote = remote, local
        public_keys.append(identities(rows, peer, local, remote))
        owner.check()
    need(public_keys[0] == public_keys[1], 'counterpart_public_keys_differ')


def rename_exclusive(parent_fd, source, destination):
    """One kernel no-replacement rename, including an already empty archive."""
    lib = ctypes.CDLL(None, use_errno=True)
    if sys.platform == 'darwin':
        function = lib.renameatx_np
        flag = 4  # SDK RENAME_EXCL
    elif sys.platform.startswith('linux'):
        function = getattr(lib, 'renameat2', None)
        need(function is not None, 'exclusive_rename_unavailable')
        flag = 1  # RENAME_NOREPLACE; portable synthetic tests only.
    else:
        raise Refusal('exclusive_rename_unavailable')
    function.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    function.restype = ctypes.c_int
    if function(parent_fd, os.fsencode(source), parent_fd, os.fsencode(destination), flag) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


class Retirement:
    """Retained intent is never removed, retried, or used as authoring authority."""
    def __init__(self, review, original, review_sha256, home):
        self.review, self.original = review, original
        self.review_sha256 = review_sha256
        self.root, self.slot, self.archive = slots(home, original['case'])
        self.parent_fd = self.lock_fd = self.slot_fd = self.journal_lock_fd = None
        self.parent_node = node(directory(self.root.parent, private=False))
        try:
            self.parent_fd = os.open(self.root.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            self.check_parent()
            need(not os.path.lexists(self.slot) and not os.path.lexists(self.archive), 'retirement_already_started')
            self.snapshot, _ = native_check(review, original['case'], self.root)
            self.lock_fd = os.open(self.root / 'enrollment.lock', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            need(node(os.fstat(self.lock_fd)) == {k: self.snapshot['enrollment.lock'][k] for k in ('device', 'inode')}, 'enrollment_lock_replaced')
            try:
                fcntl.flock(self.lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Refusal('native_enrollment_in_progress') from None
            if review['schema'] == 2:
                name = 'case-' + original['case']['case_id'] + '/lock'
                self.journal_lock_fd = os.open(self.root / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                need(node(os.fstat(self.journal_lock_fd)) == {k: self.snapshot[name][k] for k in ('device', 'inode')}, 'opaque_journal_lock_replaced')
                try:
                    fcntl.flock(self.journal_lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    raise Refusal('native_journal_in_use') from None
            self.check_before()
        except BaseException:
            self.close()
            raise

    def check_parent(self):
        directory(self.root.parent, self.parent_node, private=False)
        need(node(os.fstat(self.parent_fd)) == self.parent_node, 'retirement_parent_replaced')

    def check_before(self):
        self.check_parent()
        need(not os.path.lexists(self.archive), 'retirement_archive_already_exists')
        snapshot, _ = native_check(self.review, self.original['case'], self.root)
        need(snapshot == self.snapshot, 'native_files_replaced')

    def write(self, name, value):
        self.check_parent()
        directory(self.slot, node(os.fstat(self.slot_fd)))
        data = canonical(value)
        need(len(data) <= m.LIMIT, 'retirement_record_bound_exceeded')
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.slot_fd)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.fsync(self.slot_fd)

    def begin(self):
        self.check_before()
        os.mkdir(self.slot.name, 0o700, dir_fd=self.parent_fd)
        os.fsync(self.parent_fd)
        directory(self.slot)
        self.slot_fd = os.open(self.slot.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=self.parent_fd)
        self.intent = {'schema': 1, 'review_sha256': self.review_sha256, 'case_id': self.original['case']['case_id'], 'review_id': self.original['case']['review_id'], 'root_node': self.review['native']['root_node'], 'files': self.snapshot, 'archive': self.archive.name, 'state': 'rename_may_occur'}
        self.write('intent.json', self.intent)

    def move(self):
        self.check_before()
        need(self.slot_fd is not None and m.decode(m.read_bytes(self.slot / 'intent.json', private=True)) == self.intent, 'retirement_intent_changed')
        rename_exclusive(self.parent_fd, self.root.name, self.archive.name)
        os.fsync(self.parent_fd)
        self.check_after()

    def finish(self):
        self.check_after()
        self.write('completion.json', {'schema': 1, 'intent_sha256': sha(canonical(self.intent)), 'state': 'native_root_retired_no_new_authority'})

    def check_after(self):
        self.check_parent()
        need(not os.path.lexists(self.root), 'native_root_reappeared')
        snapshot, _ = native_check(self.review, self.original['case'], self.archive)
        need(snapshot == self.snapshot, 'archived_native_files_changed')

    def close(self):
        for attribute in ('slot_fd', 'journal_lock_fd', 'lock_fd', 'parent_fd'):
            fd = getattr(self, attribute)
            if fd is not None:
                os.close(fd)
                setattr(self, attribute, None)


def recognize(review, review_sha256, home, now):
    need(sha(_source) == MAKER_SHA, 'historical_retirement_requires_original_source')
    """Read-only recognition of an exact move, including a lost completion fsync."""
    original, _, _, snapshot, _ = check_evidence(review, home, now, archived=True)
    root, slot, archive = slots(home, original['case'])
    directory(slot)
    need(names(slot) in ({'intent.json'}, {'intent.json', 'completion.json'}), 'retirement_records_unknown')
    intent = m.decode(m.read_bytes(slot / 'intent.json', private=True))
    expected = {'schema': 1, 'review_sha256': review_sha256, 'case_id': original['case']['case_id'], 'review_id': original['case']['review_id'], 'root_node': review['native']['root_node'], 'files': snapshot, 'archive': archive.name, 'state': 'rename_may_occur'}
    need(intent == expected, 'retirement_intent_binding_changed')
    completed = os.path.lexists(slot / 'completion.json')
    if completed:
        need(m.decode(m.read_bytes(slot / 'completion.json', private=True)) == {'schema': 1, 'intent_sha256': sha(canonical(intent)), 'state': 'native_root_retired_no_new_authority'}, 'retirement_completion_changed')
    need(not os.path.lexists(root), 'native_root_reappeared')
    return {'ok': True, 'mode': 'recognize', 'retired': True, 'completion_recorded': completed, 'recovery_only': True, 'financial_authority': False, 'durable_state_changed': False}


def retained_offer_baseline(refs, case, home, now):
    need(sha(_source) == MAKER_SHA, 'historical_retirement_requires_original_source')
    """Admit one archived uncertain case as history, never as new authority.

    A new root may exist. The old archive, exact intent and completion must all
    remain intact; no recognition or mutation of the current root occurs.
    """
    m.exact(refs, ('source', 'review', 'intent', 'completion'))
    for ref in refs.values():
        reference(ref)
    need(refs['source']['path'] == str(Path(__file__).resolve()) and sha(referenced(refs['source'], private=False)) == sha(m.read_bytes(Path(__file__))), 'retained_retirement_source_changed')
    raw = referenced(refs['review'])
    review = validate(m.decode(raw), now=now, fresh=False)
    need(canonical(review) == raw and review['schema'] == 2 and review['self_sha256'] == refs['source']['sha256'], 'completed_prebid_retirement_required')
    original, _, _ = predecessor_check(review, home, now)
    old = original['case']
    need(case['case_id'] != old['case_id'] and case['review_id'] != old['review_id'], 'fresh_case_identity_required')
    for key in ('source_commit', 'peer', 'engine_pid', 'local_messaging_address', 'peer_messaging_address', 'ltc_atoms', 'wow_atoms', 'ltc_fee_reserve_atoms', 'max_ltc_fee_rate', 'max_wow_fee_rate', 'ltc_fee_rate', 'wow_fee_rate', 'offer_ttl_secs', 'lock_secs', 'ltc_address_sha256', 'wow_address_sha256'):
        need(case[key] == old[key], 'retained_offer_successor_scope_changed')
    _, slot, archive = slots(home, old)
    snapshot, _ = native_check(review, old, archive)
    need(refs['intent']['path'] == str(slot / 'intent.json') and refs['completion']['path'] == str(slot / 'completion.json') and names(slot) == {'intent.json', 'completion.json'}, 'completed_retirement_paths_required')
    intent = m.decode(referenced(refs['intent']))
    need(intent == {'schema': 1, 'review_sha256': refs['review']['sha256'], 'case_id': old['case_id'], 'review_id': old['review_id'], 'root_node': review['native']['root_node'], 'files': snapshot, 'archive': archive.name, 'state': 'rename_may_occur'}, 'retained_retirement_intent_changed')
    need(m.decode(referenced(refs['completion'])) == {'schema': 1, 'intent_sha256': refs['intent']['sha256'], 'state': 'native_root_retired_no_new_authority'}, 'retained_retirement_completion_changed')
    return review, {'case': old, 'offer': review['original']['offer'], 'peer_offer_views': review['original']['peer_offer_views']}


def require_operational_platform():
    need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'macos_with_disabled_core_dumps_required')


def execute(review, review_sha256, home):
    need(sha(_source) == MAKER_SHA, 'historical_retirement_requires_original_source')
    require_operational_platform()
    original, prior_pid, _, _, profile = check_evidence(review, home, int(time.time()))
    require_writer_absent(prior_pid)
    require_native_absent(review)
    retirement = Retirement(review, original, review_sha256, home)
    deadline = m.Deadline(review['valid_until'])
    try:
        def public_check():
            deadline.check()
            check_evidence(review, home, int(time.time()))
            retirement.check_before()
            deadline.check()
        owners, requests = prepare_peers(review, original, public_check)
        need(profile['admission']['endpoint'] == '127.0.0.1:' + str(owners['peer-a'].port), 'native_endpoint_binding_changed')
        reconcile(review, original, owners, requests)
        require_writer_absent(prior_pid)
        require_native_absent(review)
        public_check()
        retirement.begin()
        # Fresh reads after intent durability narrow the cooperative launch and
        # peer-work race; no lock is claimed over the unmodified stock engine.
        reconcile(review, original, owners, requests)
        require_writer_absent(prior_pid)
        require_native_absent(review)
        public_check()
        retirement.move()
        require_native_absent(review)
        retirement.check_after()
        retirement.finish()
        return {'ok': True, 'mode': 'execute', 'retired': True, 'financial_authority': False, 'stock_changed': False, 'keychain_changed': False, 'reservations_released': False}
    finally:
        retirement.close()


def run(argv=None):
    need(sha(_source) == MAKER_SHA, 'historical_retirement_requires_original_source')
    class Parser(argparse.ArgumentParser):
        def error(self, message):
            raise Refusal('invalid_public_arguments')
    parser = Parser(description=__doc__)
    parser.add_argument('--review', required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--execute', action='store_true')
    mode.add_argument('--recognize', action='store_true')
    parser.add_argument('--expect-review')
    args = parser.parse_args(argv)
    raw = m.read_bytes(m.absolute(args.review), private=True)
    review = validate(m.decode(raw), fresh=not args.recognize)
    need(canonical(review) == raw, 'canonical_review_required')
    if args.execute or args.recognize:
        need(args.expect_review == sha(raw), 'exact_retirement_review_required')
    else:
        need(args.expect_review is None, 'check_does_not_consume_execute_admission')
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    if args.recognize:
        return recognize(review, sha(raw), home, int(time.time()))
    original, _, _, _, _ = check_evidence(review, home, int(time.time()))
    _, slot, archive = slots(home, original['case'])
    need(not os.path.lexists(slot) and not os.path.lexists(archive), 'retirement_already_started')
    if args.execute:
        return execute(review, sha(raw), home)
    return {'ok': True, 'mode': 'check', 'private_auth_read': False, 'http_requested': False, 'durable_state_changed': False, 'runtime_facts_checked': False, 'financial_authority': False}



# Ordinary schema-4 custody is a separate source path. These functions are called
# only by the fixed owned child; public JSON never authenticates a runtime owner.
PUBLIC_JOURNAL_FILES = ('binding.json', 'publish.intent.json', 'publish.receipt.json', 'runtime-owner.json')


def _public_support():
    need(sha(_source) == PUBLIC_MAKER_SHA, 'ordinary_retirement_support_required')


def _owned_groups(supervisor):
    """Inspect only the selected supervisor's children, never argv or environments."""
    need(sys.platform == 'darwin', 'macos_owned_group_observation_required')
    lib = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    fn = lib.proc_listchildpids
    fn.argtypes = (ctypes.c_int, ctypes.c_void_p, ctypes.c_int)
    fn.restype = ctypes.c_int
    values = (ctypes.c_int * 9)()
    size = fn(supervisor, values, ctypes.sizeof(values))
    # libproc returns a PID count here, unlike proc_listpids' byte count.
    need(0 < size < len(values), 'owned_children_observation_unknown')
    pids = sorted(values[:size])
    # The exact lifecycle source creates engine, wallet RPC and inhibitor groups.
    need(len(pids) == 3 and len(set(pids)) == 3 and all(pid > 1 and os.getpgid(pid) == pid for pid in pids), 'owned_supervisor_groups_unknown')
    return pids


def public_runtime_owner(owner, review, plan):
    _public_support()
    owner.check()
    case = review['case']
    modern=review['schema']==5
    helper_sha=m.modern_reference().reference()['configuration']['helperSha256'] if modern else LIFECYCLE_SHA
    need(review['sources']['helper_sha256'] == helper_sha and review['sources']['observer_sha256'] == (MODERN_OBSERVER_SHA if modern else OBSERVER_SHA), 'fixed_owned_lifecycle_required')
    need(review['schema'] in (4,5) and case['engine_pid'] == owner.engine['pid'], 'ordinary_runtime_case_changed')
    process(owner.engine); process(owner.supervisor)
    need(owner.engine['ppid'] == owner.supervisor['pid'], 'ordinary_runtime_supervision_changed')
    profile = Path(plan['directory']) / case['peer']
    need(Path(owner.profile) == profile, 'ordinary_runtime_profile_changed')
    info = directory(profile)
    groups = _owned_groups(owner.supervisor['pid'])
    need(owner.engine['pid'] in groups, 'ordinary_engine_group_missing')
    result = {'schema': 1, 'kind': 'ordinary-stock-runtime-owner', 'case_id': case['case_id'],
              'case_sha256': m.case_binding(review),
              'engine': copy.deepcopy(owner.engine), 'supervisor': copy.deepcopy(owner.supervisor), 'groups': groups,
              'profile_node': node(info), 'stock_plan_sha256': review['sources']['stock_plan_sha256']}
    owner.check()
    need(owner.engine == result['engine'] and owner.supervisor == result['supervisor'] and _owned_groups(owner.supervisor['pid']) == groups and node(directory(profile)) == result['profile_node'], 'ordinary_runtime_changed_during_capture')
    return result


# Source preparation only. A future reviewed owner must implement its exact
# admission and call this from the genuine retained ConnectedOwner lifetime.
STOCK_WOW_WALLET_IDENTITY_ADMISSION = None
MODERN_STOCK_WOW_WALLET_IDENTITY_ADMISSION = None

def _require_stock_wallet_identity_admission(review,plan):
    modern=review['schema']==5
    selected=MODERN_STOCK_WOW_WALLET_IDENTITY_ADMISSION if modern else STOCK_WOW_WALLET_IDENTITY_ADMISSION
    if selected is None:raise Refusal('stock_wallet_identity_source_closed')
    need(type(selected)is dict and set(selected)=={'schema','kind','stockPlanSha256','walletImageSha256','peer'} and type(selected['schema'])is int and selected['schema']==1 and selected['kind']=='ordinary-stock-wallet-process-v1' and selected['peer']==('peer-a' if modern else 'peer-b'), 'stock_wallet_identity_selection_unknown')
    for key in ('stockPlanSha256','walletImageSha256'):
        need(type(selected[key])is str and m.HEX.fullmatch(selected[key]) and selected[key]!='0'*64, 'stock_wallet_identity_selection_unknown')
    need(review['case']['peer']==selected['peer'] and review['sources']['stock_plan_sha256']==selected['stockPlanSha256'] and plan['executables']['wow_wallet_rpc']['sha256']==selected['walletImageSha256'], 'stock_wallet_identity_selection_changed')

def public_current_wallet_identity(owner,review,plan):
    """Derive the unique Wownero child from the existing fixed supervisor scope.

    This is only a process metadata projection; it is not an accepted wallet
    socket, view-key permission, stock-case proof or spending authority.
    """
    _require_stock_wallet_identity_admission(review,plan)
    import subprocess
    runtime=public_runtime_owner(owner,review,plan);expected=plan['executables']['wow_wallet_rpc']
    m.exact(expected,('path','sha256'));image=m.absolute(expected['path']);digest(expected['sha256']);need(image.resolve(strict=True)==image,'stock_wallet_image_path_changed')
    def observe():
        owner.check();matches=[]
        for pid in runtime['groups']:
            if pid==runtime['engine']['pid']:continue
            try:
                result=subprocess.run([owner.metadata,str(pid)],env={'PATH':'/usr/bin:/bin'},stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=2)
            except subprocess.TimeoutExpired:raise Refusal('stock_wallet_process_metadata_timeout') from None
            except OSError:raise Refusal('stock_wallet_process_metadata_unknown') from None
            need(result.returncode==0 and len(result.stdout)<=8192,'stock_wallet_process_metadata_unknown')
            value=m.decode(result.stdout);m.exact(value,('pid','uid','ruid','ppid','started_seconds','started_micros','executable'))
            need(value['pid']==pid and value['ppid']==runtime['supervisor']['pid'] and value['uid']==value['ruid']==os.getuid(),'stock_wallet_process_scope_changed')
            for key in ('started_seconds','started_micros'):m.integer(value[key],1 if key=='started_seconds' else 0,999999 if key=='started_micros' else 2**63-1)
            candidate=m.absolute(value['executable'])
            if candidate==image:
                info=candidate.lstat()
                need(stat.S_ISREG(info.st_mode) and info.st_uid in (0,os.getuid()) and not info.st_mode & 0o022 and info.st_nlink==1,'stock_wallet_image_unsafe')
                raw=m.read_bytes(candidate,private=False,maximum=128*1024*1024)
                need(sha(raw)==expected['sha256'],'stock_wallet_image_changed');matches.append(value|{'executable_sha256':sha(raw)})
        need(len(matches)==1,'stock_wallet_unique_owned_process_required');process(matches[0]);owner.check();return matches[0]
    before=observe();after=observe();need(before==after and public_runtime_owner(owner,review,plan)==runtime,'stock_wallet_process_lifetime_changed')
    return {'schema':1,'kind':'ordinary-stock-wallet-process-observation','case_id':review['case']['case_id'],
            'profile_node':runtime['profile_node'],'engine':runtime['engine'],'supervisor':runtime['supervisor'],'wallet':before,
            'stock_plan_sha256':runtime['stock_plan_sha256'],'acceptedSocketVerified':False,'viewKeyBorrowed':False,'financialAuthority':False}


def _group_absent(pgid):
    m.integer(pgid, 2, 2**31 - 1)
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return
    except OSError:
        raise Refusal('old_owned_group_retirement_unknown') from None
    raise Refusal('old_owned_group_still_present')


def public_unsigned_inputs(refs, current, home):
    """Read exact historical publication bytes without extending their admission."""
    _public_support()
    need(current['case'].get('pairId', 'ltc-wow') == 'ltc-wow', 'ordinary_retirement_pair_unqualified')
    need(isinstance(refs, list) and 1 <= len(refs) <= 8, 'bounded_unsigned_cases_required')
    result = []
    for ref in refs:
        m.exact(ref, ('controller', 'envelope', 'journal_node', 'files') + (('reference_observation',) if current['schema']==5 else ()))
        for key in ('controller', 'envelope'): reference(ref[key])
        validate_node(ref['journal_node']); m.exact(ref['files'], PUBLIC_JOURNAL_FILES + (('publish.custody.json',) if 'publish.custody.json' in ref['files'] else ()))
        original_raw = referenced(ref['controller']); original = m.decode(original_raw)
        need(canonical(original) == original_raw and original.get('schema') == current['schema'] and original['schema'] in (4,5), 'canonical_original_public_case_required')
        case = original['case']
        need(case.get('pairId', 'ltc-wow') == 'ltc-wow', 'ordinary_retirement_pair_unqualified')
        if original['schema']==5:
            reference(ref['reference_observation'])
            need(ref['reference_observation']==original['referenceEvidence'], 'unsigned_original_observation_changed')
        m.validate_public_case(original, 'Maker', home=home, retained=True) if original['schema']==5 else m.validate_public_case(original, 'Maker', now=case['valid_until'] - 1, home=home)
        need(original['action'] == {'operation': 'publish'} and original['sources']['self_sha256'] in ((PUBLIC_MAKER_SHA,RETAINED_PUBLIC_MAKER_SHA,PREVIOUS_PUBLIC_MAKER_SHA,PRIOR_PUBLIC_MAKER_SHA) if original['schema']==5 else (PUBLIC_MAKER_SHA,RETAINED_PUBLIC_MAKER_SHA,PREVIOUS_PUBLIC_MAKER_SHA,PRIOR_PUBLIC_MAKER_SHA,LEGACY_PUBLIC_MAKER_SHA)), 'only_unaccepted_publication_reconciles')
        need(case['case_id'] != current['case']['case_id'], 'distinct_successor_case_required')
        need(all(case[key] == current['case'][key] for key in ('peer', 'ltc_address_sha256', 'wow_address_sha256')), 'retained_wallet_identity_changed')
        need(all(original['sources'][key] == current['sources'][key] for key in ('observer_path', 'observer_sha256', 'helper_path', 'helper_sha256', 'stock_plan_path', 'stock_plan_sha256')), 'retained_runtime_sources_changed')
        envelope_raw = referenced(ref['envelope']); envelope = m.decode(envelope_raw)
        m.exact(envelope, ('schema','kind','controller','nativeFacts','valid_until') + (('retired',) if 'retired' in envelope else ()))
        need(canonical(envelope) == envelope_raw and envelope.get('schema') == 3 and envelope.get('kind') == 'ordinary-stock-operation' and envelope.get('controller') == ref['controller'] and envelope.get('nativeFacts') is None and envelope.get('valid_until') == case['valid_until'], 'original_parent_envelope_changed')
        journal = Path(case['directory']); directory(journal, ref['journal_node'])
        # No author lease, accepted/take attempt or unknown file can be cleared.
        allowed = set(PUBLIC_JOURNAL_FILES) | {'publish.custody.json'}
        found = names(journal)
        need(found == set(ref['files']) and set(PUBLIC_JOURNAL_FILES) <= found <= allowed, 'unsigned_journal_has_unresolved_work')
        records = {}
        for name in ref['files']:
            raw = referenced({'path': str(journal / name), 'sha256': ref['files'][name]})
            records[name] = m.decode(raw)
            need(canonical(records[name]) == raw, 'noncanonical_retained_public_record')
        binding = {'schema': 1, 'case_sha256': m.case_binding(original)}
        need(records['binding.json'] == binding, 'unsigned_case_binding_changed')
        intent, receipt = records['publish.intent.json'], records['publish.receipt.json']
        m.exact(intent, ('schema', 'case_sha256', 'operation', 'path', 'body', 'body_sha256', 'review_sha256', 'state'))
        ttl = m.integer(intent.get('body', {}).get('valid_for_seconds'), 600, case['offer_ttl_secs'])
        body = m.offer_body(case, case['valid_until'] - ttl)
        need(intent == binding | {'operation': 'publish', 'path': '/json/offers/new', 'body': body, 'body_sha256': sha(canonical(body)), 'review_sha256': ref['envelope']['sha256'], 'state': 'submission_may_occur'}, 'unsigned_publication_intent_changed')
        m.exact(receipt, ('schema', 'case_sha256', 'operation', 'offer_id', 'state'))
        need(isinstance(receipt['offer_id'], str) and m.ID.fullmatch(receipt['offer_id']) and receipt == binding | {'operation': 'publish', 'offer_id': receipt['offer_id'], 'state': 'unverified_stock_acknowledgement'}, 'unsigned_publication_acknowledgement_required')
        runtime = records['runtime-owner.json']
        m.exact(runtime, ('schema', 'kind', 'case_id', 'case_sha256', 'engine', 'supervisor', 'groups', 'profile_node', 'stock_plan_sha256'))
        need(runtime['schema'] == 1 and runtime['kind'] == 'ordinary-stock-runtime-owner' and runtime['case_id'] == case['case_id'] and runtime['case_sha256'] == binding['case_sha256'] and runtime['stock_plan_sha256'] == original['sources']['stock_plan_sha256'], 'retained_runtime_binding_changed')
        process(runtime['engine']); process(runtime['supervisor']); validate_node(runtime['profile_node'])
        need(runtime['engine']['pid'] == case['engine_pid'] and runtime['engine']['ppid'] == runtime['supervisor']['pid'], 'retained_runtime_parent_changed')
        groups = runtime['groups']
        need(isinstance(groups, list) and len(groups) == 3 and len(set(groups)) == 3 and runtime['engine']['pid'] in groups, 'retained_runtime_groups_unknown')
        require_writer_absent(runtime['supervisor']['pid']); require_writer_absent(runtime['engine']['pid'])
        for group in groups: _group_absent(group)
        result.append({'case': case, 'offer_id': receipt['offer_id'], 'ttl': ttl, 'runtime': runtime})
    need(len({row['case']['case_id'] for row in result}) == len(result) and len({row['offer_id'] for row in result}) == len(result), 'duplicate_unsigned_case')
    return result


def public_unsigned_database(profile, retained, current, owner, current_bid=None):
    """Bounded query-only public rows from the actual current owned profile."""
    _public_support(); owner.check()
    profile_info = directory(profile)
    need(all(row['runtime']['profile_node'] == node(profile_info) for row in retained), 'retained_stock_profile_changed')
    db = profile / 'db.sqlite'; m.no_links(db); before = db.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and stat.S_IMODE(before.st_mode) == 0o600 and before.st_nlink == 1 and before.st_size <= 512 * 1024 * 1024, 'private_stock_database_required')
    need(not os.path.lexists(Path(str(db) + '-journal')), 'rollback_journal_requires_reconciliation')
    need(not os.path.lexists(Path(str(db)+'-wal')) or os.path.lexists(Path(str(db)+'-shm')), 'existing_wal_shared_memory_required')
    for suffix in ('-wal', '-shm'):
        file = Path(str(db) + suffix)
        if os.path.lexists(file):
            m.no_links(file); info = file.lstat()
            need(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1 and info.st_size <= 512*1024*1024, 'unsafe_database_sidecar')
    end = time.monotonic() + 2
    connection = sqlite3.connect('file:' + quote(str(db), safe='/') + '?mode=ro', uri=True, timeout=.2)
    try:
        connection.execute('PRAGMA query_only=ON'); connection.set_progress_handler(lambda: int(time.monotonic() > end), 1000); connection.execute('BEGIN')
        versions = connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
        need(len(versions) == 2 and dict(versions) == ({'db_version':42,'db_data_version':11} if current['schema']==5 else {'db_version':40,'db_data_version':10}), 'pinned_database_versions_required')
        for table in ('actions', 'transactions', 'prefunded_transactions', 'wallet_locked_utxos', 'wallet_pending_txs', 'automationlinks'):
            need(connection.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] == 0, 'unresolved_stock_funding_or_action_history')
        offer_ids = {bytes.fromhex(row['offer_id']) for row in retained}
        action = current['action']; current_offer = bytes.fromhex(action['offer_id']) if 'offer_id' in action else None
        if current_offer: need(current_offer not in offer_ids, 'distinct_current_offer_required'); offer_ids.add(current_offer)
        need(connection.execute('SELECT COUNT(*) FROM offers').fetchone()[0] == len(offer_ids) and {row[0] for row in connection.execute('SELECT offer_id FROM offers LIMIT 10')} == offer_ids, 'complete_offer_inventory_changed')
        needed_bid = action.get('bid_id') if action['operation'] == 'accept' else current_bid
        bids = connection.execute('SELECT bid_id,offer_id FROM bids LIMIT 2').fetchall()
        need(bids == ([] if needed_bid is None else [(bytes.fromhex(needed_bid), current_offer)]), 'unresolved_bid_history')
        swaps = connection.execute('SELECT bid_id FROM xmr_swaps LIMIT 2').fetchall()
        need(swaps == [] or needed_bid is not None and swaps == [(bytes.fromhex(needed_bid),)], 'unresolved_swap_history')
        now = int(time.time()); fields = ('coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type','addr_from','addr_to','created_at','expire_at','was_sent','bid_reversed','auto_accept_type','message_nets','amount_negotiable','rate_negotiable')
        for row in retained:
            case = row['case']; source,target,source_id,target_id,_,_,_,_,reverse = m.public_mapping(case)
            found = connection.execute('SELECT '+','.join(fields)+' FROM offers WHERE offer_id=?', (bytes.fromhex(row['offer_id']),)).fetchall()
            need(len(found) == 1, 'retained_offer_missing'); item = dict(zip(fields, found[0]))
            created = m.integer(item['created_at'], 1, case['valid_until'] - 1); expiry = m.integer(item['expire_at'], created + 600, 2**53 - 1)
            need(expiry == created + row['ttl'] and now > expiry + 600, 'retained_offer_not_expired')
            need(owner.engine['started_seconds'] > expiry + 600 and owner.supervisor['started_seconds'] > expiry + 600, 'successor_started_before_old_offer_expired')
            expected = (source_id,target_id,int(case[source+'_atoms']),int(case[target+'_atoms']),int(case[source+'_atoms']),row['ttl'],2,case['lock_secs'],5,case['local_messaging_address'],m.offer_destination(case),created,expiry,1,int(reverse),0,'nostr',0,0)
            need(found[0] == expected, 'retained_offer_terms_changed')
            if current['schema']==5:
                need(connection.execute('SELECT protocol_version FROM offers WHERE offer_id=?',(bytes.fromhex(row['offer_id']),)).fetchall()==[(8,)], 'modern_retained_offer_protocol_changed')
            seq=((case['lock_secs']+511)//512)|(1<<22)
            rates=connection.execute('SELECT a_fee_rate,b_fee_rate,lock_time_1,lock_time_2 FROM xmr_offers WHERE offer_id=?',(bytes.fromhex(row['offer_id']),)).fetchall()
            need(rates == [(int(case[source+'_fee_rate']),int(case[target+'_fee_rate']),seq,seq)], 'retained_offer_chain_fees_changed')
        need(connection.execute('SELECT COUNT(*) FROM xmr_offers').fetchone()[0] == len(offer_ids) and {row[0] for row in connection.execute('SELECT offer_id FROM xmr_offers LIMIT 10')} == offer_ids, 'complete_adaptor_offer_inventory_changed')
        sent={bytes.fromhex(row['offer_id']) for row in retained}
        if current_offer and current['case']['stock_side']=='Maker':sent.add(current_offer)
        actual=connection.execute('SELECT offer_id FROM sentoffers LIMIT 10').fetchall()
        need(len(actual)==len(sent) and {row[0] for row in actual}==sent, 'complete_sent_offer_inventory_changed')
        need(node(db.lstat()) == node(before) and node(directory(profile)) == node(profile_info), 'stock_database_replaced')
        owner.check()
        return {'retired_case_ids': sorted(row['case']['case_id'] for row in retained), 'retired_offer_ids': sorted(row['offer_id'] for row in retained)}
    except sqlite3.Error:
        raise Refusal('unsigned_stock_snapshot_unavailable') from None
    finally:
        connection.close()

if __name__ == '__main__':
    try:
        print(canonical(run()).decode())
    except BaseException as error:
        print(canonical({'ok': False, 'cause': m.cause(error), 'automatic_retry': False, 'financial_authority': False}).decode())
        raise SystemExit(1) from None
