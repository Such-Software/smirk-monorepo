#!/usr/bin/env python3
"""Reviewed stock counterpart, default public check; no services or wallet keys.

Only one directed LTC-for-WOW offer and one explicitly selected received bid are
supported. Intents precede POSTs; lost/invalid responses require reconciliation,
never another attempt. Stock retains its normal swap/recovery responsibilities.
Fee fields bound advertised rates, not future total wallet fees or settlement.
"""
import argparse
import atexit
import base64
import errno
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import pwd
import resource
import signal
import select
import socket
import stat
import struct
import sys
import termios
import time

PIN = '277b46b0278f1cc76199f7e847988647a1b36e38'
HEX = re.compile(r'[0-9a-f]{64}\Z')
ID = re.compile(r'[0-9a-f]{56}\Z')
LIMIT = 65536
REVIEWED_REFUSAL_TYPES = ()


class Refusal(Exception):
    pass


class AcceptanceResponseUncertain(Refusal):
    """The single accepted-bid HTTP request may have reached stock."""


def need(value, cause):
    if not value:
        raise Refusal(cause)


def cause(error):
    if type(error)is RuntimeError and len(error.args)==1 and error.args[0] in ('modern_observer_path_changed','modern_observer_custody_changed','modern_observer_changed_during_read','modern_observer_source_changed'):
        return error.args[0]
    if _MODERN_REFERENCE is not None and type(error) is _MODERN_REFERENCE.Refusal:
        code=error.args[0] if len(error.args)==1 else None
        return code if type(code)is str and code in _MODERN_REFERENCE_CAUSES else 'modern_reference_guard_unknown'
    if isinstance(error, Refusal):
        return str(error)
    # Literal public guard codes from the exact source-pinned adapters.
    # Only their registered Refusal classes can use this diagnostic mapping.
    public_guard_causes = {
        'absolute_canonical_path_required',
        'actual_python_image_unavailable',
        'actual_python_process_image_hash_mismatch',
        'child_requires_owned_supervisor',
        'connected_engine_ownership_not_confirmed',
        'connected_engine_ownership_unknown',
        'connected_loopback_tuple_mismatch',
        'controller_authentication_refused',
        'dedicated_private_appdata_required',
        'distinct_offsets_required',
        'engine_supervisor_parent_mismatch',
        'executable_hash_mismatch',
        'executable_not_regular',
        'explicit_peer_required',
        'explicit_reviewed_engine_pid_required',
        'explicit_reviewed_relays_required',
        'fixed_read_endpoint_required',
        'foreign_path_owner',
        'generated_controller_auth_shape_invalid',
        'http_redirect_refused',
        'initialization_deadline_state_preserved',
        'initialization_interrupted_requires_reconciliation',
        'initialization_requires_reconciliation_never_replay',
        'invalid_child_action',
        'invalid_daemon_host',
        'invalid_daemon_port',
        'invalid_electrum_host',
        'invalid_electrum_port',
        'invalid_owned_process_group',
        'invalid_peer_or_offset',
        'invalid_public_arguments',
        'isolated_loopback_relay_required',
        'live_supervisor_lease_changed',
        'live_supervisor_lease_required',
        'live_supervisor_scope_changed',
        'log_parent_changed',
        'log_sink_device_changed',
        'macos_operational_helper_only',
        'mainnet_only',
        'network_status_unavailable',
        'nostr_receiving_count_conflict',
        'nostr_receiving_status_unavailable',
        'nostr_relay_scope_mismatch',
        'nostr_relay_status_conflict',
        'nostr_relay_status_scope_mismatch',
        'nostr_relay_status_shape_invalid',
        'nostr_relay_status_unavailable',
        'nostr_status_shape_invalid',
        'null_device_not_root_owned_character_device',
        'owned_config_too_large',
        'owned_idle_sleep_assertion_unconfirmed',
        'owned_process_cleanup_unknown_lease_retained',
        'owned_process_group_cleanup_unknown',
        'peer_http_deadline',
        'peer_http_status_refused',
        'peer_mainnet_assertion_required',
        'peer_response_too_large',
        'peer_response_type_refused',
        'private_file_changed',
        'private_file_too_large',
        'profile_changed',
        'profile_exists_never_reset',
        'profile_plan_mismatch',
        'reference_not_clean',
        'relay_scope_mismatch',
        'retained_generated_configuration_changed',
        'retained_log_sink_missing',
        'retained_profile_identity_changed',
        'reviewed_certificate_pin_required',
        'reviewed_helper_or_plan_changed',
        'reviewed_native_guard_binary_changed',
        'reviewed_native_guard_receipt_changed',
        'reviewed_native_guard_receipt_unsafe',
        'reviewed_native_guard_source_changed',
        'reviewed_observer_source_required',
        'reviewed_process_lifetime_changed',
        'reviewed_restore_height_required',
        'reviewed_source_and_plan_hashes_required',
        'reviewed_venv_invocation_required',
        'sleep_assertion_status_unavailable',
        'sleep_inhibitor_exited',
        'sleep_inhibitor_exited_after_readiness',
        'sleep_inhibitor_exited_before_readiness',
        'stock_child_failed_state_preserved',
        'stock_peer_failed',
        'summary_counter_unavailable',
        'supervisor_lease_changed',
        'supported_python_runtime_required',
        'symlink_ancestor_refused',
        'target_process_image_mismatch',
        'target_process_image_unsafe',
        'target_process_metadata_shape_invalid',
        'target_process_metadata_unknown',
        'target_process_owner_mismatch',
        'trusted_macos_power_tool_required',
        'two_distinct_peers_required',
        'unexpected_configured_coin',
        'unexpected_log_sink',
        'unique_nostr_status_required',
        'unsafe_actual_python_process_image',
        'unsafe_executable_owner_or_mode',
        'unsafe_owned_mode',
        'unsafe_owned_node',
        'unsafe_owned_path',
        'wallet_amount_out_of_range',
        'wallet_amount_shape_invalid',
        'wallet_chain_height_unavailable',
        'wallet_deposit_address_shape_invalid',
        'wallet_material_already_present',
        'wallet_rpc_exited_after_readiness',
        'wallet_rpc_exited_before_readiness',
        'wallet_rpc_readiness_unavailable',
        'wallet_scan_height_invalid',
        'wallet_scan_height_unavailable',
        'wallet_seed_expectation_unavailable',
        'wallet_status_unavailable',
        'writable_path_ancestor',
        'wrong_reference_pin',
    }
    if type(error) in REVIEWED_REFUSAL_TYPES:
        code = error.args[0] if len(error.args) == 1 else None
        return code if isinstance(code, str) and code in public_guard_causes else 'reviewed_guard_refused'
    if isinstance(error, OSError) and error.errno in errno.errorcode:
        return 'os_' + errno.errorcode[error.errno].lower()
    if isinstance(error, json.JSONDecodeError):
        return 'response_json_invalid'
    if isinstance(error, (TimeoutError, http.client.RemoteDisconnected)):
        return 'http_' + type(error).__name__.lower()
    return 'operation_unknown'


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()


def sha(value):
    return hashlib.sha256(value).hexdigest()


def exact(value, fields):
    need(isinstance(value, dict) and set(value) == set(fields), 'unexpected_public_fields')


def integer(value, low, high):
    need(type(value) is int and low <= value <= high, 'invalid_public_integer')
    return value


def amount(value):
    need(isinstance(value, str) and re.fullmatch(r'[1-9][0-9]{0,18}', value) is not None, 'positive_atomic_amount_required')
    return integer(int(value), 1, (1 << 63) - 1)


def decimal(value, places):
    n = amount(value)
    return str(n // 10 ** places) + '.' + str(n % 10 ** places).zfill(places)


def atoms(value, places):
    need(isinstance(value, str) and re.fullmatch(r'(0|[1-9][0-9]*)(\.[0-9]+)?', value) is not None and len(value) <= 32, 'exact_engine_amount_required')
    whole, _, fraction = value.partition('.')
    need(len(fraction) <= places, 'engine_amount_precision_mismatch')
    return int(whole) * 10 ** places + int(fraction.ljust(places, '0') or '0')


def absolute(value):
    need(isinstance(value, str) and len(value) <= 2048 and Path(value).is_absolute() and os.path.normpath(value) == value and not any(ord(c) < 32 or ord(c) == 127 for c in value), 'canonical_absolute_path_required')
    return Path(value)


def no_links(path):
    for p in (path, *path.parents):
        info = p.lstat()
        need(not stat.S_ISLNK(info.st_mode) and info.st_uid in (0, os.getuid()) and (not info.st_mode & 0o022 or info.st_uid == 0 and info.st_mode & stat.S_ISVTX), 'unsafe_path_ancestor')


def read_bytes(path, private=False, maximum=LIMIT):
    path = absolute(str(path))
    no_links(path)
    before = path.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_size <= maximum and before.st_uid in (0, os.getuid()) and (not private or before.st_uid == os.getuid() and stat.S_IMODE(before.st_mode) == 0o600), 'unsafe_reviewed_file')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        opened = os.fstat(fd)
        data = bytearray()
        while len(data) <= maximum:
            chunk = os.read(fd, min(65536, maximum + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
        after = os.fstat(fd)
        need((before.st_dev, before.st_ino) == (opened.st_dev, opened.st_ino) and (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns) == (after.st_size, after.st_mtime_ns, after.st_ctime_ns) and len(data) == after.st_size and len(data) <= maximum, 'reviewed_file_changed')
        return bytes(data)
    finally:
        os.close(fd)


def decode(data):
    def pairs(items):
        result = {}
        for key, value in items:
            need(key not in result, 'duplicate_json_field')
            result[key] = value
        return result
    return json.loads(data, object_pairs_hook=pairs, parse_constant=lambda _: (_ for _ in ()).throw(Refusal('nonfinite_json_refused')))


MODERN_REFERENCE_SHA = 'd984678fa7065e83d3cd1a8bd9e4ddc4e627837ee4d26cf696d4ceae5b286c82'
_MODERN_REFERENCE = None
_MODERN_REFERENCE_CAUSES = frozenset()

def modern_reference():
    global _MODERN_REFERENCE, _MODERN_REFERENCE_CAUSES
    path = Path(__file__).resolve().parent / 'lib/basicswap_stock_reference.py'
    raw = read_bytes(path, maximum=128*1024)
    need(sha(raw) == MODERN_REFERENCE_SHA, 'modern_reference_source_changed')
    if _MODERN_REFERENCE is None:
        spec = importlib.util.spec_from_file_location('owned_modern_stock_reference', path)
        module = importlib.util.module_from_spec(spec)
        exec(compile(raw, str(path), 'exec'), module.__dict__)
        import ast
        _MODERN_REFERENCE_CAUSES = frozenset(node.value for node in ast.walk(ast.parse(raw)) if isinstance(node,ast.Constant) and type(node.value)is str and re.fullmatch('stock_reference_[a-z_]+',node.value))
        _MODERN_REFERENCE = module
    _MODERN_REFERENCE.reference()
    return _MODERN_REFERENCE

def case_binding(review):
    value = {'case': review['case'], 'sources': review['sources']}
    if review['schema'] == 5 and review['action'] != {'operation':'inspect'}:
        value['referenceEvidence'] = review['referenceEvidence']
    return sha(canonical(value))

# Schema 4 is a new public case, never an amendment to a historical review.
PUBLIC_CASE_FIELDS = ('direction', 'stock_side', 'stock_role', 'native_role', 'network', 'protocol',
                      'wow_fee_reserve_atoms', 'max_ltc_exposure_atoms', 'max_wow_exposure_atoms')

def public_pair(case):
    pair_id = case.get('pairId', 'ltc-wow')
    pairs = {'ltc-wow': (('LTC','WOW'), (3,9), ('Litecoin','Wownero'), (8,11), ('LtcForWow','WowForLtc')),
             'btc-xmr': (('BTC','XMR'), (2,6), ('Bitcoin','Monero'), (8,12), ('BtcForXmr','XmrForBtc'))}
    need(type(pair_id) is str and pair_id in pairs, 'explicit_stock_pair_required')
    return pairs[pair_id]


def public_mapping(case):
    """Legacy scalar names are slots; pair identity controls IDs, precision and names."""
    assets, ids, names, places, directions = public_pair(case)
    direction = case.get('direction', directions[0])
    need(direction in directions, 'explicit_stock_direction_required')
    reverse = direction == directions[1]
    a, b = (1,0) if reverse else (0,1)
    slots = ('ltc','wow')
    return slots[a], slots[b], ids[a], ids[b], names[a], names[b], places[a], places[b], reverse


def validate_public_case(value, participant, now=None, home=None, *, retained=False):
    now = int(time.time()) if now is None else now
    home = Path(pwd.getpwuid(os.getuid()).pw_dir) if home is None else Path(home)
    modern = value.get('schema') == 5
    exact(value, ('schema', 'sources', 'case', 'action') + (('referenceEvidence',) if modern else ()))
    need(type(value['schema']) is int and value['schema'] in (4, 5) and participant in ('Maker', 'Taker'), 'public_stock_case_required')
    case = value['case']
    need(isinstance(case, dict) and all(key in case for key in PUBLIC_CASE_FIELDS), 'explicit_public_case_fields_required')
    reverse = public_mapping(case)[-1]
    role = 'Follower' if (participant == 'Maker') == reverse else 'Leader'
    need(case['stock_side'] == participant and case['stock_role'] == role
         and case['native_role'] == ('Leader' if role == 'Follower' else 'Follower')
         and case['network'] == 'mainnet' and type(case['protocol']) is int and case['protocol'] == (8 if modern else 7),
         'stock_case_role_direction_or_protocol_mismatch')
    # Reuse the exact public scalar/source/address validation of schema 2. This
    # projection is validation only; original schema-4 bytes own every receipt.
    need(case.get('pairId', 'ltc-wow') == 'ltc-wow' or modern, 'modern_stock_pair_required')
    base = {key: item for key, item in case.items() if key not in PUBLIC_CASE_FIELDS and key != 'pairId'}
    if participant == 'Taker':
        need(isinstance(value['action'], dict), 'named_taker_operation_required')
        need(value['action'].get('operation') == 'take', 'named_taker_operation_required')
        exact(value['action'], ('operation', 'offer_id'))
        need(isinstance(value['action']['offer_id'], str) and ID.fullmatch(value['action']['offer_id']) and value['action']['offer_id'] != '0' * 56, 'exact_unbid_offer_required')
        directory = absolute(case['directory'])
        need(directory == home / 'Library' / 'Application Support' / ('Smirk-stock-taker-' + case['case_id']), 'dedicated_taker_case_appdata_required')
        base['directory'] = str(home / 'Library' / 'Application Support' / ('Smirk-stock-maker-' + case['case_id']))
    _validate_base({'schema': 2, 'sources': value['sources'], 'case': base,
              'action': value['action'] if participant == 'Maker' else {'operation': 'publish'}}, now, home, modern=modern, retained=retained)
    if modern:
        modern_reference().read_evidence(value, now=now, home=home, retained=retained)
        need(case['local_messaging_address']!=modern_reference().discovery_address(), 'modern_local_identity_distinct_from_discovery')
        if participant=='Maker':need(case['peer_messaging_address']==modern_reference().discovery_address(), 'modern_public_discovery_required')
    for key in ('case_id', 'review_id'):
        need(case[key] != '0' * 64, 'nonzero_public_case_identity_required')
    for coin in ('ltc', 'wow'):
        principal = amount(case[coin + '_atoms'])
        reserve = amount(case[coin + '_fee_reserve_atoms'])
        need(principal + reserve <= amount(case['max_' + coin + '_exposure_atoms']), 'public_case_exposure_exceeded_' + coin)
    return value


def validate(value, now=None, home=None):
    if isinstance(value, dict) and value.get('schema') in (4, 5):
        return validate_public_case(value, 'Maker', now, home)
    return _validate_base(value, now, home)

def _validate_base(value, now=None, home=None, *, modern=False, retained=False):
    now = int(time.time()) if now is None else now
    home = Path(pwd.getpwuid(os.getuid()).pw_dir) if home is None else Path(home)
    exact(value, ('schema', 'sources', 'case', 'action'))
    need(type(value['schema']) is int and value['schema'] in (2, 3), 'unsupported_review_schema')
    sources, case, action = value['sources'], value['case'], value['action']
    exact(sources, ('self_sha256', 'observer_path', 'observer_sha256', 'helper_path', 'helper_sha256', 'stock_plan_path', 'stock_plan_sha256'))
    for name in ('self_sha256', 'observer_sha256', 'helper_sha256', 'stock_plan_sha256'):
        need(isinstance(sources[name], str) and HEX.fullmatch(sources[name]), 'source_sha256_required')
    for name in ('observer_path', 'helper_path', 'stock_plan_path'):
        absolute(sources[name])
    exact(case, ('case_id', 'review_id', 'source_commit', 'peer', 'engine_pid', 'valid_until', 'directory', 'local_messaging_address', 'peer_messaging_address', 'ltc_atoms', 'wow_atoms', 'ltc_fee_reserve_atoms', 'max_ltc_fee_rate', 'max_wow_fee_rate', 'ltc_fee_rate', 'wow_fee_rate', 'offer_ttl_secs', 'lock_secs', 'ltc_address_sha256', 'wow_address_sha256') + (('retired_offer',) if value['schema'] == 3 else ()))
    if value['schema'] == 3:
        exact(case['retired_offer'], ('source', 'review', 'intent', 'completion'))
        for ref in case['retired_offer'].values():
            exact(ref, ('path', 'sha256'))
            absolute(ref['path'])
            need(isinstance(ref['sha256'], str) and HEX.fullmatch(ref['sha256']), 'retired_offer_reference_required')
        need(case['retired_offer']['source']['path'] == str(Path(__file__).resolve().with_name('retire-basicswap-unstarted-case.py')), 'fixed_retirement_source_required')
    for name in ('case_id', 'review_id', 'ltc_address_sha256', 'wow_address_sha256'):
        need(isinstance(case[name], str) and HEX.fullmatch(case[name]), 'case_public_digest_required')
    row = modern_reference().reference() if modern else {'sourceCommit': PIN, 'peer': 'peer-b'}
    need(case['source_commit'] == row['sourceCommit'] and case['peer'] == row['peer'], 'stock_counterpart_scope_required')
    integer(case['engine_pid'], 2, (1 << 31) - 1)
    integer(case['valid_until'], 1, 2**53-1) if retained and modern else integer(case['valid_until'], now + 1, now + 86400)
    integer(case['offer_ttl_secs'], 600, 86400)
    integer(case['lock_secs'], 7200, 345600)
    for name in ('ltc_atoms', 'wow_atoms', 'ltc_fee_reserve_atoms', 'max_ltc_fee_rate', 'max_wow_fee_rate', 'ltc_fee_rate', 'wow_fee_rate'):
        amount(case[name])
    for coin in ('ltc', 'wow'):
        need(amount(case[coin + '_fee_rate']) <= amount(case['max_' + coin + '_fee_rate']), 'requested_fee_rate_exceeds_reviewed_ceiling_' + coin)
    for name in ('local_messaging_address', 'peer_messaging_address'):
        need(isinstance(case[name], str) and re.fullmatch(r'[A-Za-z0-9]{26,128}', case[name]), 'exact_messaging_address_required')
    need(case['local_messaging_address'] != case['peer_messaging_address'], 'distinct_peer_identities_required')
    directory = absolute(case['directory'])
    need(directory.parent == home / 'Library' / 'Application Support' and directory.name == 'Smirk-stock-maker-' + case['case_id'], 'dedicated_case_appdata_required')
    need(isinstance(action, dict) and action.get('operation') in ('publish', 'accept'), 'named_maker_operation_required')
    exact(action, ('operation',) if action['operation'] == 'publish' else ('operation', 'offer_id', 'bid_id'))
    if action['operation'] == 'accept':
        need(all(isinstance(action[n], str) and ID.fullmatch(action[n]) for n in ('offer_id', 'bid_id')), 'exact_offer_and_bid_required')
    return value


def check_sources(review, controller_path=None):
    sources = review['sources']
    need(sha(read_bytes(Path(__file__) if controller_path is None else controller_path, maximum=128*1024)) == sources['self_sha256'], 'reviewed_counterpart_source_changed')
    for field in ('observer', 'helper', 'stock_plan'):
        need(sha(read_bytes(Path(sources[field + '_path']), private=field == 'stock_plan')) == sources[field + '_sha256'], 'reviewed_dependency_changed_' + field)


def retained_offer_support(case):
    """Source-pinned historical proof only, before auth or journal creation."""
    refs = case.get('retired_offer')
    if refs is None:
        return None
    path = absolute(refs['source']['path'])
    raw = read_bytes(path)
    need(sha(raw) == refs['source']['sha256'], 'retirement_support_source_changed')
    module = load_module('reviewed_retired_offer_support', path)
    try:
        review, retained = module.retained_offer_baseline(refs, case, Path(pwd.getpwuid(os.getuid()).pw_dir), int(time.time()))
    except module.Refusal as error:
        raise Refusal(str(error)) from None
    return module, review, retained


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Deadline:
    def __init__(self, valid_until):
        self.last = int(time.time())
        self.end = time.monotonic() + min(90, valid_until - self.last)
        self.valid_until = valid_until

    def check(self):
        now = int(time.time())
        need(now >= self.last, 'wall_clock_rollback_refused')
        self.last = now
        need(now < self.valid_until and time.monotonic() < self.end, 'command_admission_expired')
        return now

    def narrow(self, expires):
        self.check()
        self.valid_until = min(self.valid_until, expires)
        self.end = min(self.end, time.monotonic() + expires - time.time())
        self.check()


_HIDDEN_AUTH = []


def clear_hidden_auth():
    while _HIDDEN_AUTH:
        value = _HIDDEN_AUTH.pop()
        value[:] = b'\0' * len(value)


atexit.register(clear_hidden_auth)


def prepare_operator_auth(owner, helper, profile, plan_sha256, deadline, guard, tty_fd=None, prompt_request=None, prompt_confirm=None):
    """Prove the accepted socket, then read a hidden marker and optional TTY input."""
    deadline.check(); guard(); owner.check()
    connection = socket.create_connection(('127.0.0.1', owner.port), timeout=min(10, max(.001, deadline.end-time.monotonic())))
    try:
        owner.connected(connection); owner.check(); guard(); deadline.check()
        helper.validate_retained_config(profile, plan_sha256)
        auth = helper.read_private(profile / 'local-controller-auth.json')
    finally:
        connection.close()
    if auth != {'mode':'operator-hidden-password'}:
        need(type(auth) is dict and 'mode' not in auth, 'stock_auth_marker_invalid')
        return None
    deadline.check(); guard(); owner.check()
    if tty_fd == 5:
        try:info=os.fstat(5)
        except OSError:raise Refusal('stock_private_auth_channel_required') from None
        need((stat.S_ISSOCK(info.st_mode) or stat.S_ISFIFO(info.st_mode)) and info.st_uid==os.getuid(), 'stock_private_auth_channel_required')
        need(callable(prompt_request) and callable(prompt_confirm), 'stock_private_auth_parent_required')
        raw=bytearray();value=bytearray();end=min(deadline.end,time.monotonic()+60)
        try:
            prompt_request()
            while True:
                left=end-time.monotonic();need(left>0,'stock_hidden_input_timeout')
                ready,_,_=select.select([5],[],[],left);need(bool(ready),'stock_hidden_input_timeout')
                part=os.read(5,1029-len(raw));need(len(raw)+len(part)<=1028,'stock_hidden_input_bound')
                if not part:break
                raw.extend(part)
            need(len(raw)>=5 and struct.unpack('>I',raw[:4])[0]==len(raw)-4 and len(raw)-4<=1024,'stock_private_auth_frame_invalid')
            value.extend(raw[4:])
            try:value.decode('utf-8')
            except UnicodeError:raise Refusal('stock_hidden_input_utf8') from None
            prompt_confirm();deadline.check();guard();owner.check()
            _HIDDEN_AUTH.append(value);return value
        except BaseException:
            value[:]=b'\0'*len(value);raise
        finally:
            raw[:]=b'\0'*len(raw);os.close(5)
    try:
        need(tty_fd is None, 'stock_hidden_tty_unavailable')
        fd = os.open('/dev/tty', os.O_RDWR | os.O_NOCTTY)
    except OSError:
        raise Refusal('stock_hidden_tty_unavailable') from None
    value = bytearray(); old = None; previous_term = None
    try:
        info = os.fstat(fd)
        need(stat.S_ISCHR(info.st_mode) and os.isatty(fd), 'stock_hidden_tty_unavailable')
        old = termios.tcgetattr(fd); hidden = termios.tcgetattr(fd); hidden[3] &= ~termios.ECHO
        previous_term = signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(Refusal('stock_hidden_input_canceled')))
        termios.tcsetattr(fd, termios.TCSANOW, hidden)
        os.write(fd, b'Stock UI password: ')
        end = min(deadline.end, time.monotonic()+60)
        while True:
            left = end-time.monotonic(); need(left > 0, 'stock_hidden_input_timeout')
            ready, _, _ = select.select([fd], [], [], left); need(bool(ready), 'stock_hidden_input_timeout')
            part = os.read(fd, 1); need(bool(part), 'stock_hidden_input_unavailable')
            if part in (b'\n',b'\r'): break
            value.extend(part); need(len(value) <= 1024, 'stock_hidden_input_bound')
        need(bool(value), 'stock_hidden_input_empty')
        try: value.decode('utf-8')
        except UnicodeError: raise Refusal('stock_hidden_input_utf8') from None
        deadline.check(); guard(); owner.check()
        _HIDDEN_AUTH.append(value)
        return value
    except BaseException:
        value[:] = b'\0' * len(value)
        raise
    finally:
        primary=sys.exc_info()[1]
        cleanup_failed = False
        try:
            if old is not None:
                try: termios.tcflush(fd, termios.TCIFLUSH)
                except BaseException: cleanup_failed = True
                try: termios.tcsetattr(fd, termios.TCSANOW, old)
                except BaseException: cleanup_failed = True
        finally:
            try:
                if previous_term is not None: signal.signal(signal.SIGTERM, previous_term)
            finally:
                try: os.close(fd)
                except BaseException: cleanup_failed = True
        if cleanup_failed:
            value[:] = b'\0' * len(value)
            _HIDDEN_AUTH[:] = [item for item in _HIDDEN_AUTH if item is not value]
            if primary is not None:
                primary.stock_tty_cleanup_unknown=True
            else:
                raise Refusal('stock_hidden_tty_restore_unknown')


class Journal:
    """Public operation data only, owner-private files. No replay/recovery write API.

    Same-owner removal/rollback of the entire case directory is outside this
    local filesystem fence, as with the existing controller journal.
    """
    def __init__(self, review):
        self.path = Path(review['case']['directory'])
        self.fd = None
        self.leased = False
        self.uncertain = False
        no_links(self.path.parent)
        parent = self.path.parent.stat()
        need(parent.st_uid == os.getuid() and not parent.st_mode & 0o022, 'private_case_parent_required')
        created = False
        try:
            self.path.mkdir(mode=0o700)
            created = True
            fd = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        except FileExistsError:
            pass
        no_links(self.path)
        info = self.path.lstat()
        need(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700, 'private_case_directory_required')
        self.fd = os.open(self.path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        self.identity = (info.st_dev, info.st_ino)
        try:
            self.check()
            known = {'binding.json', 'publish.intent.json', 'publish.receipt.json', 'accept.intent.json', 'accept.receipt.json', 'author.lease'}
            if review['schema'] in (4, 5):
                known |= {'runtime-owner.json', 'publish.custody.json', 'accept.custody.json'}
            need(set(os.listdir(self.fd)) <= known, 'unknown_case_files_require_reconciliation')
            self.binding = {'schema': 1, 'case_sha256': case_binding(review)}
            if created:
                self.write('binding.json', self.binding)
            else:
                need(self.read('binding.json') == self.binding, 'retained_case_binding_changed')
            # A retained intent without its acknowledged receipt freezes ALL commands.
            for operation in ('publish', 'accept'):
                if self.exists(operation + '.intent.json'):
                    need(self.exists(operation + '.receipt.json'), 'prior_submission_unknown_requires_reconciliation')
                    self.validate_records(operation, review['case'])
                else:
                    need(not self.exists(operation + '.receipt.json'), 'orphan_receipt_requires_reconciliation')
            self.lease_identity = self.write('author.lease', {'pid': os.getpid()})
            self.leased = True
            self.check()
        except BaseException:
            os.close(self.fd)
            self.fd = None
            raise

    def check(self):
        info = self.path.lstat()
        opened = os.fstat(self.fd)
        need(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700 and info.st_uid == os.getuid() and (info.st_dev, info.st_ino) == self.identity == (opened.st_dev, opened.st_ino), 'case_directory_identity_changed')
        if self.leased:
            lease = os.stat('author.lease', dir_fd=self.fd, follow_symlinks=False)
            need(stat.S_ISREG(lease.st_mode) and lease.st_uid == os.getuid() and stat.S_IMODE(lease.st_mode) == 0o600 and lease.st_nlink == 1 and (lease.st_dev, lease.st_ino) == self.lease_identity, 'author_lease_identity_changed')
            need(read_bytes(self.path / 'author.lease', private=True) == canonical({'pid': os.getpid()}), 'author_lease_content_changed')
            after = os.stat('author.lease', dir_fd=self.fd, follow_symlinks=False)
            need((after.st_dev, after.st_ino) == self.lease_identity, 'author_lease_identity_changed')

    def exists(self, name):
        self.check()
        try:
            os.stat(name, dir_fd=self.fd, follow_symlinks=False)
            return True
        except FileNotFoundError:
            return False

    def read(self, name):
        self.check()
        return decode(read_bytes(self.path / name, private=True))

    def write(self, name, value):
        self.check()
        data = canonical(value)
        need(len(data) <= LIMIT, 'case_record_bound_exceeded')
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.fd)
        try:
            with os.fdopen(fd, 'wb') as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
                created = os.fstat(stream.fileno())
                identity = (created.st_dev, created.st_ino)
            self.check()
            os.fsync(self.fd)
            return identity
        except BaseException:
            self.uncertain = True
            raise

    def validate_records(self, operation, case):
        intent, receipt = self.read(operation + '.intent.json'), self.read(operation + '.receipt.json')
        exact(intent, ('schema', 'case_sha256', 'operation', 'path', 'body', 'body_sha256', 'review_sha256', 'state'))
        exact(receipt, ('schema', 'case_sha256', 'operation', 'offer_id', 'state') if operation == 'publish' else ('schema', 'case_sha256', 'operation', 'offer_id', 'bid_id', 'state'))
        need(all(value.get('schema') == self.binding['schema'] and value.get('case_sha256') == self.binding['case_sha256'] and value.get('operation') == operation for value in (intent, receipt)), 'case_record_binding_unknown')
        need(intent['state'] == 'submission_may_occur' and receipt['state'] == 'unverified_stock_acknowledgement' and isinstance(intent['review_sha256'], str) and HEX.fullmatch(intent['review_sha256']) and intent['body_sha256'] == sha(canonical(intent['body'])), 'case_record_integrity_unknown')
        need(isinstance(receipt['offer_id'], str) and ID.fullmatch(receipt['offer_id']), 'case_receipt_offer_unknown')
        if operation == 'publish':
            body = intent['body']
            need(isinstance(body, dict), 'publication_body_unknown')
            integer(body.get('valid_for_seconds'), 600, case['offer_ttl_secs'])
            expected = offer_body(case, case['valid_until'] - case['offer_ttl_secs'])
            expected['valid_for_seconds'] = body['valid_for_seconds']
            need(intent['path'] == '/json/offers/new' and body == expected, 'publication_intent_terms_unknown')
        else:
            need(isinstance(receipt['bid_id'], str) and ID.fullmatch(receipt['bid_id']) and intent['path'] == '/json/bids/' + receipt['bid_id'] and intent['body'] == {'accept': True} and self.read('publish.receipt.json')['offer_id'] == receipt['offer_id'], 'accept_intent_binding_unknown')

    def begin(self, operation, path, body, review_sha256):
        need(not self.exists(operation + '.intent.json'), 'operation_already_attempted_never_replay')
        if operation == 'accept':
            need(self.exists('publish.receipt.json'), 'acknowledged_publication_required')
        self.uncertain = True
        self.write(operation + '.intent.json', self.binding | {'operation': operation, 'path': path, 'body': body, 'body_sha256': sha(canonical(body)), 'review_sha256': review_sha256, 'state': 'submission_may_occur'})

    def finish(self, operation, identifiers):
        self.write(operation + '.receipt.json', self.binding | identifiers | {'operation': operation, 'state': 'unverified_stock_acknowledgement'})
        self.uncertain = False

    def close(self):
        if self.fd is None:
            return
        try:
            if self.leased and not self.uncertain:
                self.check()
                os.unlink('author.lease', dir_fd=self.fd)
                os.fsync(self.fd)
        finally:
            os.close(self.fd)
            self.fd = None


def allowed(method, path):
    if method == 'GET':
        return path in ('/json', '/json/updatestatus', '/json/networks', '/json/wallets/LTC', '/json/wallets/WOW', '/json/wallets/BTC', '/json/wallets/XMR') or re.fullmatch(r'/json/offers/[0-9a-f]{56}\?with_extra_info=true', path) is not None or re.fullmatch(r'/json/bids/[0-9a-f]{56}', path) is not None
    return method == 'POST' and (path == '/json/offers/new' or re.fullmatch(r'/json/bids/[0-9a-f]{56}', path) is not None)


def exchange(owner, authorization, deadline, method, path, body=None):
    need(allowed(method, path) and ((method == 'GET') == (body is None)), 'fixed_stock_endpoint_required')
    deadline.check()
    accepting = method == 'POST' and re.fullmatch(r'/json/bids/[0-9a-f]{56}', path) is not None and body == {'accept': True}
    response_wait = 60 if accepting else 10
    awaiting_response = False

    def timeout(*_):
        if accepting and awaiting_response:
            raise AcceptanceResponseUncertain('stock_accept_response_deadline')
        raise Refusal('stock_http_deadline')

    class OneAttemptConnection(http.client.HTTPConnection):
        def send(self, data):
            deadline.check()
            need(self.sock is not None, 'connected_stock_socket_required')
            return super().send(data)
    connection = OneAttemptConnection('127.0.0.1', owner.port, timeout=response_wait)
    connection.auto_open = 0  # Never reconnect or send a second request.
    prior = signal.signal(signal.SIGALRM, timeout)
    signal.setitimer(signal.ITIMER_REAL, min(response_wait, max(.001, deadline.end - time.monotonic())))
    try:
        connection.connect()
        owner.connected(connection.sock)
        deadline.check()
        # Even opening the credential file follows accepted-FD ownership proof.
        header = authorization()
        owner.check()
        deadline.check()
        connection.request(method, path, body=None if body is None else canonical(body), headers={'Authorization': header, 'Accept': 'application/json', 'Content-Type': 'application/json', 'Connection': 'close'})
        awaiting_response = True
        response = connection.getresponse()
        need(response.status == 200, 'stock_http_status_' + str(response.status))
        need(response.getheader('Content-Type', '').split(';')[0].strip() == 'application/json', 'stock_response_type_refused')
        data = response.read(LIMIT + 1)
        need(len(data) <= LIMIT, 'stock_response_too_large')
        value = decode(data)
        if isinstance(value, dict) and any(k in value for k in ('error', 'Error')):
            raise Refusal(stock_refusal(value))
        return value
    except (OSError, http.client.HTTPException, ValueError, UnicodeError) as error:
        if accepting and awaiting_response and isinstance(error, (OSError, http.client.RemoteDisconnected, http.client.IncompleteRead, json.JSONDecodeError)):
            raise AcceptanceResponseUncertain('stock_accept_response_lost') from None
        raise Refusal(cause(error)) from None
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, prior)
        connection.close()


def stock_refusal(value):
    """Expose recognized public causes; never copy arbitrary peer error text."""
    if value.get('locked') is True:
        return 'stock_wallet_locked'
    if value.get('Error') == 'Not Initialised':
        return 'stock_not_initialized'
    if value.get('Error') == 'path unknown':
        return 'stock_endpoint_unknown'
    if set(value) == {'error'} or set(value) == {'Error'}:
        message = value.get('error', value.get('Error'))
        if isinstance(message, str):
            match = re.fullmatch(r'Fee rate too (high|low), ([0-9]{1,19}) ([<>]) ([0-9]{1,19}), ([a-z_]{1,32})', message)
            if match:
                level, actual, relation, limit, source = match.groups()
                sources = {'electrum', 'electrum_default', 'estimatesmartfee', 'set_value', 'clamped_to_set_value', 'relayfee', 'min_relay_fee', 'relayfee_rpc', 'relayfee_electrum_default', 'override_feerate', 'paytxfee'}
                if source in sources and relation == ('>' if level == 'high' else '<'):
                    return f'stock_fee_rate_too_{level}: actual={actual}, limit={limit}, source={source}'
    # A digest permits correlation without retaining credentials or peer payloads.
    return 'stock_reported_refusal_sha256_' + sha(canonical(value))


def flag(value):
    need(type(value) is bool or type(value) is int and value in (0, 1), 'unknown_engine_boolean')
    return bool(value)


def offer_destination(case, own=True):
    if case.get('protocol')==8 and case.get('source_commit')==modern_reference().reference()['sourceCommit']:
        return modern_reference().discovery_address()
    return case['peer_messaging_address' if own else 'local_messaging_address']


def offer_check(raw, offer_id, case, now, own=True):
    need(isinstance(raw, list) and len(raw) == 1 and isinstance(raw[0], dict), 'exact_own_offer_required')
    o = raw[0]
    source, target, _, _, source_name, target_name, source_places, target_places, reverse = public_mapping(case)
    sequence = ((case['lock_secs'] + 511) // 512) | (1 << 22)
    need(o.get('offer_id') == offer_id and o.get('swap_type') == 5 and o.get('coin_from') == source_name and o.get('coin_to') == target_name and o.get('addr_from') == case['local_messaging_address' if own else 'peer_messaging_address'] and o.get('addr_to') == offer_destination(case,own) and o.get('message_nets') == 'nostr', 'offer_peer_pair_or_identity_mismatch')
    for field, expected in (('amount_from', case[source + '_atoms']), ('amount_to', case[target + '_atoms']), ('min_bid_amount', case[source + '_atoms'])) + ((('tracking_total_budget', case[source + '_atoms']),) if own else ()):
        need(atoms(o.get(field), target_places if field == 'amount_to' else source_places) == int(expected), 'offer_amount_mismatch')
    need(flag(o.get('is_own_offer')) == own and not flag(o.get('is_expired')) and not flag(o.get('is_revoked')) and not flag(o.get('rate_negotiable')) and flag(o.get('is_public')) == (case.get('protocol')==8), 'offer_role_or_state_mismatch')
    if not own:
        need('auto_accept_type' in o and (o['auto_accept_type'] is None or type(o['auto_accept_type']) is int and o['auto_accept_type'] == 0), 'received_offer_automation_changed')
    fields = (('lock_time_1', sequence), ('lock_time_2', sequence))
    if own:
        fields += (('auto_accept_type', 0), ('local_automation_strat_id', 0), ('tracking_mode', 1), ('tracking_max_fills', 1))
    for field, expected in fields:
        integer(o.get(field), expected, expected)
    for field, maximum in (('feerate_from', case['max_' + source + '_fee_rate']), ('feerate_to', case['max_' + target + '_fee_rate'])):
        integer(o.get(field), 1, int(maximum))
    need(o.get('feerate_to' if reverse else 'feerate_from') == amount(case['ltc_fee_rate']), 'advertised_ltc_fee_rate_mismatch')
    if 'direction' in case:
        need(o.get('feerate_from' if reverse else 'feerate_to') == amount(case['wow_fee_rate']), 'advertised_wow_fee_rate_mismatch')
    created = integer(o.get('created_at'), 1, now + 600)
    expires = integer(o.get('expire_at'), now + 1, created + case['offer_ttl_secs'])
    need(expires > created, 'offer_expiry_unknown')
    return expires


def bid_check(bid, bid_id, offer_id, case, now, received):
    source, target, _, _, source_name, target_name, source_places, target_places, reverse = public_mapping(case)
    need(isinstance(bid, dict) and ID.fullmatch(bid_id), 'exact_bid_required')
    modern=case.get('protocol')==8
    sender=bid.get('addr_from')
    if modern:
        modern_reference().checked_smsg_address(sender)
        need(sender not in (case['local_messaging_address'],modern_reference().discovery_address()), 'modern_authenticated_bid_sender_required')
    need(bid.get('offer_id') == offer_id and bid.get('coin_from') == source_name and bid.get('coin_to') == target_name and (modern or bid.get('addr_from') == case['peer_messaging_address']) and bid.get('message_nets') == 'nostr', 'bid_peer_pair_or_offer_mismatch')
    need(atoms(bid.get('amt_from'), source_places) == int(case[source + '_atoms']) and atoms(bid.get('amt_to'), target_places) == int(case[target + '_atoms']), 'bid_amount_mismatch')
    # Stock's received-bid constructor leaves was_sent NULL. Missing fields
    # still refuse; only the documented inactive role may be explicitly null.
    need('was_sent' in bid and 'was_received' in bid, 'bid_role_fields_required')
    need((bid['was_sent'] is None or not flag(bid['was_sent'])) and flag(bid['was_received']) and flag(bid.get('reverse_bid')) == reverse, 'bid_role_mismatch')
    state = integer(bid.get('bid_state_ind'), 1, 39)
    need(state == (3 if received else 30 if reverse else 5), 'bid_not_exact_received_or_accepted_state')
    created = integer(bid.get('created_at'), 1, now + 600)
    expires = integer(bid.get('expired_at'), now + 1, (1 << 63) - 1)
    need(expires > created, 'bid_expiry_unknown')
    return expires


def offer_body(case, now):
    source, target, source_id, target_id, _, _, source_places, target_places, _ = public_mapping(case)
    ttl = min(case['offer_ttl_secs'], case['valid_until'] - now)
    need(ttl >= 600, 'insufficient_offer_admission_remaining')
    for coin in ('ltc', 'wow'):
        need(amount(case[coin + '_fee_rate']) <= amount(case['max_' + coin + '_fee_rate']), 'requested_fee_rate_exceeds_reviewed_ceiling_' + coin)
    return {'coin_from': source_id, 'coin_to': target_id, 'swap_type': 'adaptor_sig', 'amt_from': decimal(case[source + '_atoms'], source_places), 'amt_to': decimal(case[target + '_atoms'], target_places), 'amt_bid_min': decimal(case[source + '_atoms'], source_places), 'addr_from': case['local_messaging_address'], 'addr_to': offer_destination(case), 'automation_strat_id': -1, 'offer_mode': 'one_time', 'lockseconds': case['lock_secs'], 'valid_for_seconds': ttl, 'fee_rate_from': decimal(case[source + '_fee_rate'], source_places), 'fee_rate_to': decimal(case[target + '_fee_rate'], target_places)}


def execute_action(review, review_sha256, journal, request, ready, deadline, *, readback_acceptance=None):
    case, action = review['case'], review['action']
    operation = action['operation']
    need(not journal.exists(operation + '.intent.json'), 'operation_already_attempted_never_replay')
    if operation == 'accept':
        receipt = journal.read('publish.receipt.json')
        need(receipt.get('offer_id') == action['offer_id'] and receipt.get('case_sha256') == journal.binding['case_sha256'], 'exact_retained_publication_required')
    ready(operation)
    if operation == 'publish':
        path, body = '/json/offers/new', offer_body(case, deadline.check())
        journal.begin(operation, path, body, review_sha256)
        result = request('POST', path, body)
        need(isinstance(result, dict) and isinstance(result.get('offer_id'), str) and ID.fullmatch(result['offer_id']), 'publication_acknowledgement_unknown')
        offer_id = result['offer_id']
        offer_check(request('GET', '/json/offers/' + offer_id + '?with_extra_info=true'), offer_id, case, deadline.check())
        journal.finish(operation, {'offer_id': offer_id})
        return {'operation': operation, 'offer_id': offer_id, 'settlement_verified': False}
    offer_id, bid_id = action['offer_id'], action['bid_id']
    expires = offer_check(request('GET', '/json/offers/' + offer_id + '?with_extra_info=true'), offer_id, case, deadline.check())
    received_bid=request('GET','/json/bids/'+bid_id)
    bid_expires = bid_check(received_bid, bid_id, offer_id, case, deadline.check(), True)
    deadline.narrow(min(expires, bid_expires))
    path, body = '/json/bids/' + bid_id, {'accept': True}
    journal.begin(operation, path, body, review_sha256)
    if review['schema']==5:
        again=request('GET','/json/bids/'+bid_id)
        bid_check(again,bid_id,offer_id,case,deadline.check(),True)
        need(again['addr_from']==received_bid['addr_from'], 'modern_authenticated_bid_sender_changed')
    response_received = False
    try:
        result = request('POST', path, body)
        response_received = True
        if review['schema'] == 5:
            need(isinstance(result, dict) and result.get('addr_from') == received_bid['addr_from'],
                 'modern_authenticated_bid_sender_changed')
        bid_check(result, bid_id, offer_id, case, deadline.check(), False)
    except Refusal as error:
        if readback_acceptance is None or not (response_received or isinstance(error, AcceptanceResponseUncertain)):
            raise
        return readback_acceptance(received_bid['addr_from'])
    journal.finish(operation, {'offer_id': offer_id, 'bid_id': bid_id})
    return {'operation': operation, 'offer_id': offer_id, 'bid_id': bid_id, 'settlement_verified': False, **({'bid_sender_address':received_bid['addr_from']} if review['schema']==5 else {})}


def check_readiness(case, operation, request, project_networks, relays, retained_checked=False):
    summary = request('GET', '/json')
    need(isinstance(summary, dict) and summary.get('network') == 'mainnet', 'stock_network_unknown')
    version = request('GET', '/json/updatestatus')
    need(isinstance(version, dict) and version.get('current_version') == ('0.19.2' if case.get('protocol') == 8 and case.get('source_commit') == modern_reference().reference()['sourceCommit'] else '0.19.0'), 'stock_version_unknown')
    for name in ('num_swapping', 'num_sent_bids', 'num_sent_active_bids', 'num_watched_outputs'):
        need(type(summary.get(name)) is int and summary[name] == 0, 'other_stock_work_present')
    expected = 0 if operation == 'publish' else 1
    for name in ('num_sent_offers', 'num_sent_active_offers', 'num_recv_bids', 'num_recv_active_bids', 'num_available_bids'):
        need(type(summary.get(name)) is int and summary[name] == expected + (1 if retained_checked and name == 'num_sent_offers' else 0), 'exclusive_maker_case_unknown')
    check_network_wallets(case, request, project_networks, relays)


def check_network_wallets(case, request, project_networks, relays):
    networks = request('GET', '/json/networks')
    projected = project_networks(networks, relays)
    need(projected['enabled'] and projected['active'] and not projected['key_pending_restart'] and not projected['restart_required'] and projected['relays_receiving'] > 0 and all(r['connected'] and r['receiving'] for r in projected['relays']), 'isolated_nostr_readiness_unknown')
    need(all(n.get('type') == 'nostr' or n.get('enabled') is False for n in networks), 'other_message_network_enabled')
    assets, _, _, precision, _ = public_pair(case)
    for index, (coin, places) in enumerate(zip(assets, precision)):
        slot = ('ltc','wow')[index]
        raw = request('GET', '/json/wallets/' + coin)
        need(isinstance(raw, dict) and raw.get('expected_seed') is True and isinstance(raw.get('deposit_address'), str), 'dedicated_wallet_unknown')
        need(sha(raw['deposit_address'].encode()) == case[slot + '_address_sha256'], 'dedicated_wallet_address_changed')
        blocks = integer(raw.get('blocks'), 1, (1 << 63) - 1)
        need(raw.get('locked') is False, 'dedicated_wallet_locked_or_unknown')
        balance = atoms(raw.get('balance'), places)
        if 'direction' in case:
            # This bounds current isolated inventory, not future deposits or the engine's eventual fee.
            need(balance <= amount(case['max_' + slot + '_exposure_atoms']), 'public_wallet_exposure_exceeded_' + coin.lower())
        if index == 0:
            # Electrum has chain height and confirmed balance, no wallet scan
            # height. Never manufacture wallet_blocks from another field.
            need(raw.get('connection_type') in (('electrum',) if coin=='LTC' else ('electrum','rpc')), 'reviewed_utxo_connection_required')
            need(atoms(raw.get('unconfirmed'), 8) == 0, 'ltc_unconfirmed_balance_present')
            # The reviewed v8 follower spends the chain-A lock output; d931
            # deducts its claim fee from that output, without a wallet input.
            modern_follower=case.get('protocol')==8 and case.get('stock_role')=='Follower'
            minimum=0 if modern_follower else (0 if case.get('stock_role')=='Follower' else int(case['ltc_atoms']))+int(case['ltc_fee_reserve_atoms'])
            need(balance>=minimum, 'maker_balance_with_fee_reserve_unavailable')
        else:
            need(integer(raw.get('wallet_blocks'), 1, (1 << 63) - 1) >= blocks, 'wow_wallet_sync_unknown')
            if 'direction' in case:
                need(atoms(raw.get('unconfirmed'), places) == 0, 'wow_locked_balance_present')
                if case['stock_role'] == 'Follower':
                    need(balance >= int(case['wow_atoms']) + int(case['wow_fee_reserve_atoms']), 'wow_principal_and_fee_reserve_unavailable')


def prepare_runtime(review, journal):
    return _prepare_runtime(review, journal)[:4]


def require_ordinary_plan_owner(review, journal):
    """Only the executing fixed child can replace the historical plan restriction."""
    child=sys.modules.get('__main__')
    expected=Path(__file__).resolve().with_name('control-basicswap-stock-taker.py')
    need(child is not None and getattr(child,'__file__',None)==str(expected), 'ordinary_plan_requires_fixed_child')
    channel=getattr(child,'_MV3_PARENT_CHANNEL',None)
    need(channel is not None and type(channel) is getattr(child,'OwnedStockChannel',None)
         and getattr(journal,'channel',None) is channel, 'ordinary_plan_requires_genuine_channel')
    channel.check()
    need(channel.phase=='ready' and channel.case32==review['case']['case_id']
         and channel.operation==review['action']['operation']
         and channel.stock_plan_sha256==review['sources']['stock_plan_sha256'], 'ordinary_plan_parent_binding_changed')


def _prepare_runtime(review, journal, controller_path=None, *, inventory=False):
    need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'macos_with_disabled_core_dumps_required')
    sources, case = review['sources'], review['case']
    sys.dont_write_bytecode = True
    if review['schema'] in (4,5):
        # Execute precisely the retained source bytes, never reopen a checked path.
        require_ordinary_plan_owner(review,journal)
        def checked_module(name,key):
            path=Path(sources[key+'_path']);raw=read_bytes(path,maximum=128*1024)
            need(sha(raw)==sources[key+'_sha256'], 'ordinary_runtime_source_changed')
            spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec)
            exec(compile(raw,str(path),'exec'),module.__dict__);return module
        helper=checked_module('reviewed_stock_lifecycle','helper')
        observer=checked_module('reviewed_stock_public_observer','observer')
    else:
        helper = load_module('reviewed_stock_lifecycle', sources['helper_path'])
        observer = load_module('reviewed_stock_public_observer', sources['observer_path'])
    check_sources(review, controller_path)
    global REVIEWED_REFUSAL_TYPES
    REVIEWED_REFUSAL_TYPES = (helper.Refusal, observer.Refusal)
    need(observer.HELPER_SHA == sources['helper_sha256'], 'observer_dependency_binding_mismatch')
    if review['schema'] in (4,5):require_ordinary_plan_owner(review,journal)
    else:need(observer.PLAN_SHA == sources['stock_plan_sha256'], 'observer_dependency_binding_mismatch')
    need(not inventory or review['schema'] in (4,5) and review['action']=={'operation':'inspect'}, 'inventory_requires_owned_read_operation')
    plan = decode(read_bytes(Path(sources['stock_plan_path']), private=True))
    helper.check(plan)
    need(sha(read_bytes(Path(sources['helper_path']))) == sources['helper_sha256'], 'helper_changed_during_import')
    owner = observer.ConnectedOwner(helper, plan, case['peer'], case['engine_pid'])
    profile = Path(plan['directory']) / case['peer']
    deadline = Deadline(case['valid_until'])
    hidden = None
    if review['schema'] == 5:
        def admission_guard():
            journal.check(); check_sources(review, controller_path)
        channel=journal.channel
        def request_hidden():
            channel.send({'schema':1,'phase':'auth-required','case32':channel.case32,'reviewSha256':channel.review_digest})
        def confirm_hidden():channel.receive('auth-ready')
        hidden = prepare_operator_auth(owner, helper, profile, sources['stock_plan_sha256'], deadline, admission_guard, tty_fd=5,
                                       prompt_request=request_hidden,prompt_confirm=confirm_hidden)

    def authorization():
        journal.check()
        check_sources(review, controller_path)
        helper.validate_retained_config(profile, sources['stock_plan_sha256'])
        auth = helper.read_private(profile / 'local-controller-auth.json')
        if hidden is not None:
            need(auth == {'mode':'operator-hidden-password'} and any(value is hidden for value in _HIDDEN_AUTH), 'stock_auth_marker_invalid')
            return 'Basic ' + base64.b64encode(b':' + bytes(hidden)).decode()
        password = auth.get('http_password')
        need(isinstance(password, str) and 20 <= len(password) <= 128 and password.isascii(), 'generated_controller_auth_invalid')
        return 'Basic ' + base64.b64encode((':' + password).encode()).decode()

    def request(method, path, body=None):
        journal.check()
        check_sources(review, controller_path)
        return exchange(owner, authorization, deadline, method, path, body)

    if review['schema'] == 5:
        reference_owner = modern_reference()
        raw_request = request
        def verify_reference():
            if inventory:
                return reference_owner.actual_projection(review, owner, helper, plan, raw_request)
            return reference_owner.recheck(review, owner, helper, plan, raw_request)
        verify_reference()
        def request(method, path, body=None):
            # Reopen real retained inputs before every mutation. The internal
            # version GET uses the original guarded exchange, never recursion.
            if method != 'GET': verify_reference()
            return raw_request(method, path, body)
    if inventory:return owner,request,observer

    def ready(operation):
        support = retained_offer_support(case)
        if support is not None:
            module, retired_review, retained = support
            peer = retired_review['peers']['peer-b']
            need(owner.engine == peer['engine'] and owner.supervisor == peer['supervisor'], 'retained_peer_lifetime_changed')
            current = None if operation == 'publish' else {key: review['action'][key] for key in ('offer_id', 'bid_id')}
            try:
                module.database_snapshot(profile, peer['profile_node'], retained, 'peer-b', current)
            except module.Refusal as error:
                raise Refusal(str(error)) from None
            owner.check()
        check_readiness(case, operation, request, observer.project_networks, plan['relays'], support is not None)
    return owner, request, ready, deadline, authorization, observer.project_networks, plan['relays']


def run(argv=None):
    class Parser(argparse.ArgumentParser):
        def error(self, message):
            raise Refusal('invalid_public_arguments')
    parser = Parser(description=__doc__)
    parser.add_argument('--review', required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--execute', action='store_true')
    parser.add_argument('--expect-review')
    args = parser.parse_args(argv)
    data = read_bytes(absolute(args.review), private=True)
    review = validate(decode(data))
    need(canonical(review) == data, 'canonical_review_required')
    if args.execute and review['schema'] in (4,5):
        raise Refusal('public_stock_case_requires_reviewed_budget_owner')
    if args.execute:
        need(args.expect_review == sha(data), 'exact_review_required')
    check_sources(review)
    retained_offer_support(review['case'])
    if not args.execute:
        return {'ok': True, 'mode': 'check', 'review_sha256': sha(data), 'private_auth_read': False, 'http_requested': False, 'durable_state_changed': False, 'financial_authority': False}
    need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'macos_with_disabled_core_dumps_required')
    journal = Journal(review)
    try:
        owner, request, ready, deadline = prepare_runtime(review, journal)
        result = execute_action(review, sha(data), journal, request, ready, deadline)
        return {'ok': True, 'mode': 'execute', 'case_id': review['case']['case_id'], 'review_id': review['case']['review_id'], 'engine_pid': owner.engine['pid'], 'stock_acknowledgement_only': True, **result}
    finally:
        journal.close()


if __name__ == '__main__':
    try:
        print(json.dumps(run(), sort_keys=True))
    except BaseException as error:
        if isinstance(error, SystemExit):
            raise
        print(json.dumps({'ok': False, 'cause': cause(error), **({'terminal_cleanup_unknown':True} if vars(error).get('stock_tty_cleanup_unknown') else {}), 'settlement_verified': False}))
        raise SystemExit(1)
    finally:
        clear_hidden_auth()
