#!/usr/bin/env python3
"""One reviewed replacement stock offer after an expired uncertain publication.

Check is offline and never opens custody or a command journal. Execution reuses
stock maker transport and one-shot commands. The predecessor is read-only;
its deterministic replacement slot freezes on any uncertain submission too.
Public evidence is reviewed operator input, not new funding authority. Local
same-owner rollback and a concurrent independently launched author are outside
this filesystem fence. Runtime watchers not exposed by stock are not attested.
"""
import argparse
import copy
from datetime import datetime, timezone
import errno
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import pwd
import resource
import sqlite3
import stat
import sys
import time
from urllib.parse import quote

MAKER_PATH = Path(__file__).resolve().with_name('control-basicswap-stock-maker.py')
MAKER_SHA = '1e4d3a133421ed110377804dfeb7a8816d7e7dfdfb271055c9e26252c6b6735d'
sys.dont_write_bytecode = True
_source = MAKER_PATH.read_bytes()
if hashlib.sha256(_source).hexdigest() != MAKER_SHA:
    raise SystemExit('reviewed maker support source changed')
_spec = importlib.util.spec_from_file_location('replacement_maker_support', MAKER_PATH)
m = importlib.util.module_from_spec(_spec)
exec(compile(_source, str(MAKER_PATH), 'exec'), m.__dict__)
Refusal, need, sha, canonical = m.Refusal, m.need, m.sha, m.canonical
APP_ID = 'cash.smirk.wallet.swap-qualification'
PROCESS_FIELDS = ('pid', 'ppid', 'uid', 'ruid', 'started_seconds', 'started_micros', 'executable', 'executable_sha256')
SUMMARY = ('num_swapping', 'num_network_offers', 'num_sent_offers', 'num_sent_active_offers', 'num_recv_bids', 'num_sent_bids', 'num_sent_active_bids', 'num_recv_active_bids', 'num_available_bids', 'num_watched_outputs')


def digest(value):
    need(isinstance(value, str) and m.HEX.fullmatch(value), 'public_sha256_required')
    return value


def node_value(value):
    m.exact(value, ('device', 'inode'))
    need(all(isinstance(v, str) and v.isdecimal() and str(int(v)) == v for v in value.values()), 'canonical_node_identity_required')
    return int(value['device']), int(value['inode'])


def directory(path, expected=None):
    m.no_links(path)
    info = path.lstat()
    need(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700, 'private_directory_required')
    if expected is not None:
        need((info.st_dev, info.st_ino) == node_value(expected), 'reviewed_directory_identity_changed')


def reference(value):
    m.exact(value, ('path', 'sha256'))
    m.absolute(value['path'])
    digest(value['sha256'])


def referenced(value, private=True):
    raw = m.read_bytes(m.absolute(value['path']), private=private)
    need(sha(raw) == value['sha256'], 'reviewed_public_evidence_changed')
    return raw


def process(value):
    m.exact(value, PROCESS_FIELDS)
    for name in ('pid', 'ppid'):
        m.integer(value[name], 2, 2**31 - 1)
    for name in ('uid', 'ruid', 'started_seconds', 'started_micros'):
        m.integer(value[name], 0, 999999 if name == 'started_micros' else 2**63 - 1)
    need(value['uid'] == value['ruid'] == os.getuid(), 'reviewed_process_owner_required')
    m.absolute(value['executable'])
    digest(value['executable_sha256'])


def old_review(value, now, home):
    """Schema1 historical selection was its ceiling, never a new default."""
    original = copy.deepcopy(value)
    if value.get('schema') == 1:
        need(not any(n in value.get('case', {}) for n in ('ltc_fee_rate', 'wow_fee_rate')), 'legacy_review_fields_unknown')
        original['schema'] = 2
        for coin in ('ltc', 'wow'):
            original['case'][coin + '_fee_rate'] = original['case']['max_' + coin + '_fee_rate']
    m.validate(original, now=min(now, original['case']['valid_until'] - 1), home=home)
    need(original['action'] == {'operation': 'publish'}, 'predecessor_publication_required')
    return original


def validate(review, now=None, home=None):
    now = int(time.time()) if now is None else now
    home = Path(pwd.getpwuid(os.getuid()).pw_dir) if home is None else Path(home)
    m.exact(review, ('schema', 'self_sha256', 'maker', 'predecessor', 'native', 'peers', 'evidence'))
    need(type(review['schema']) is int and review['schema'] == 1, 'unsupported_replacement_review')
    digest(review['self_sha256'])
    m.validate(review['maker'], now=now, home=home)
    need(review['maker']['sources']['self_sha256'] == MAKER_SHA, 'fixed_maker_support_required')
    predecessor = review['predecessor']
    m.exact(predecessor, ('review', 'maker_source', 'binding_sha256', 'intent_sha256', 'lease_sha256', 'directory_node', 'refusal'))
    for name in ('review', 'maker_source', 'refusal'):
        reference(predecessor[name])
    for name in ('binding_sha256', 'intent_sha256', 'lease_sha256'):
        digest(predecessor[name])
    node_value(predecessor['directory_node'])
    m.exact(review['native'], ('profile_sha256', 'root_node', 'exposure'))
    digest(review['native']['profile_sha256'])
    node_value(review['native']['root_node'])
    m.exact(review['native']['exposure'], ('ltc', 'wow'))
    for value in review['native']['exposure'].values():
        m.amount(value)
    m.exact(review['peers'], ('peer-a', 'peer-b'))
    for peer in review['peers'].values():
        m.exact(peer, ('engine', 'supervisor', 'profile_node', 'ltc_address_sha256', 'wow_address_sha256', 'ltc_atoms', 'wow_atoms', 'identity_inventory_sha256'))
        process(peer['engine'])
        process(peer['supervisor'])
        need(peer['engine']['ppid'] == peer['supervisor']['pid'], 'reviewed_supervision_required')
        node_value(peer['profile_node'])
        for name in ('ltc_address_sha256', 'wow_address_sha256', 'identity_inventory_sha256'):
            digest(peer[name])
        for coin in ('ltc', 'wow'):
            value = peer[coin + '_atoms']
            need(value == '0' or isinstance(value, str) and m.amount(value) > 0, 'canonical_wallet_balance_required')
    case = review['maker']['case']
    need(review['peers']['peer-b']['engine']['pid'] == case['engine_pid'] and all(review['peers']['peer-b'][coin + '_address_sha256'] == case[coin + '_address_sha256'] for coin in ('ltc', 'wow')), 'original_stock_process_or_wallet_changed')
    a, b = review['peers']['peer-a'], review['peers']['peer-b']
    exposure = review['native']['exposure']
    need(a['ltc_atoms'] == b['wow_atoms'] == '0' and a['wow_atoms'] == exposure['wow'] and b['ltc_atoms'] == exposure['ltc'], 'original_dedicated_capital_changed')
    need(int(b['ltc_atoms']) >= int(case['ltc_atoms']) + int(case['ltc_fee_reserve_atoms']) and int(a['wow_atoms']) > int(case['wow_atoms']), 'original_giving_reserve_unavailable')
    need(review['peers']['peer-a']['engine']['pid'] != review['peers']['peer-b']['engine']['pid'], 'distinct_peer_processes_required')
    m.exact(review['evidence'], ('funding', 'budget'))
    for value in review['evidence'].values():
        reference(value)
    return review


def native_root(home):
    return home / 'Library/Application Support' / APP_ID / 'local-swap-engine'


def array_digest(value):
    need(isinstance(value, list) and len(value) == 32 and all(type(v) is int and 0 <= v <= 255 for v in value), 'native_public_digest_invalid')
    return bytes(value).hex()


def native_check(review, home, publishing):
    root = native_root(home)
    directory(root, review['native']['root_node'])
    raw = m.read_bytes(root / 'active-case.json', private=True)
    need(sha(raw) == review['native']['profile_sha256'], 'native_profile_changed')
    profile = m.decode(raw)
    need(profile.get('schema') == 1 and profile.get('applicationIdentifier') == APP_ID, 'native_qualification_profile_required')
    case = review['maker']['case']
    mandate, admission = profile['mandate'], profile['admission']
    need(profile['reviewId'] == case['review_id'] and array_digest(mandate['case_id']) == case['case_id'] == array_digest(admission['case_id']) and array_digest(admission['evidence_digest']) == case['review_id'], 'native_case_review_changed')
    need(mandate['direction'] == 'LtcForWow' and mandate['side'] == 'Taker' and admission['network'] == 'mainnet' and admission['source_commit'] == m.PIN and admission['version'] == '0.19.0', 'native_counterpart_role_changed')
    for name in ('ltc_atoms', 'wow_atoms', 'offer_ttl_secs', 'lock_secs', 'max_ltc_fee_rate', 'max_wow_fee_rate'):
        need(type(mandate[name]) is int and mandate[name] == int(case[name]), 'native_mandate_terms_changed')
    need(type(mandate['valid_until']) is int and type(admission['valid_until']) is int and case['valid_until'] == min(mandate['valid_until'], admission['valid_until']), 'original_command_expiry_changed')
    need(mandate['peer_messaging_address'] == case['local_messaging_address'] and admission['local_messaging_address'] == case['peer_messaging_address'], 'native_peer_identity_changed')
    need(profile['exposure'] == review['native']['exposure'], 'native_exposure_changed')
    need(int(profile['exposure']['wow']) >= int(case['wow_atoms']), 'native_giving_exposure_insufficient')
    expected = review['peers']['peer-a']['engine']
    wanted = {'pid': expected['pid'], 'uid': expected['uid'], 'startedSeconds': expected['started_seconds'], 'startedMicros': expected['started_micros'], 'executable': expected['executable'], 'executableSha256': expected['executable_sha256']}
    need(profile['process'] == wanted, 'native_process_lifetime_changed')
    path = root / ('case-' + case['case_id'])
    if publishing:
        need(not os.path.lexists(path), 'native_command_journal_already_exists')
    else:
        directory(path)
    return profile


def predecessor_check(review, home, now):
    predecessor = review['predecessor']
    raw = referenced(predecessor['review'])
    original = m.decode(raw)
    need(raw == canonical(original), 'canonical_predecessor_review_required')
    historical = old_review(original, now, home)
    need(sha(referenced(predecessor['maker_source'], private=False)) == original['sources']['self_sha256'], 'original_maker_source_changed')
    new = review['maker']
    need(all(new['sources'][key] == value for key, value in original['sources'].items() if key != 'self_sha256'), 'predecessor_dependencies_changed')
    need({k: v for k, v in new['case'].items() if k not in ('ltc_fee_rate', 'wow_fee_rate')} == {k: v for k, v in historical['case'].items() if k not in ('ltc_fee_rate', 'wow_fee_rate')}, 'original_case_terms_changed')
    case = original['case']
    path = m.absolute(case['directory'])
    directory(path, predecessor['directory_node'])
    need(set(os.listdir(path)) == {'binding.json', 'publish.intent.json', 'author.lease'}, 'predecessor_records_require_reconciliation')
    records = {}
    for name, field in (('binding.json', 'binding_sha256'), ('publish.intent.json', 'intent_sha256'), ('author.lease', 'lease_sha256')):
        data = m.read_bytes(path / name, private=True)
        need(sha(data) == predecessor[field], 'predecessor_record_changed')
        records[name] = m.decode(data)
    binding = {'schema': 1, 'case_sha256': sha(canonical({'case': case, 'sources': original['sources']}))}
    need(records['binding.json'] == binding, 'predecessor_binding_invalid')
    intent = records['publish.intent.json']
    m.exact(intent, ('schema', 'case_sha256', 'operation', 'path', 'body', 'body_sha256', 'review_sha256', 'state'))
    body = intent['body']
    need(isinstance(body, dict), 'predecessor_body_unknown')
    ttl = m.integer(body.get('valid_for_seconds'), 600, case['offer_ttl_secs'])
    expected = m.offer_body(historical['case'], case['valid_until'] - ttl)
    need(intent == binding | {'operation': 'publish', 'path': '/json/offers/new', 'body': expected, 'body_sha256': sha(canonical(expected)), 'review_sha256': sha(raw), 'state': 'submission_may_occur'}, 'predecessor_intent_invalid')
    lease = records['author.lease']
    m.exact(lease, ('pid',))
    m.integer(lease['pid'], 2, 2**31 - 1)
    refusal = m.decode(referenced(predecessor['refusal']))
    m.exact(refusal, ('schema', 'at', 'automatic_retry', 'exit_code', 'result', 'review_sha256'))
    m.exact(refusal['result'], ('cause', 'ok', 'settlement_verified'))
    need(type(refusal['schema']) is int and refusal['schema'] == 1 and refusal['automatic_retry'] is False and type(refusal['exit_code']) is int and refusal['exit_code'] != 0 and refusal['result']['ok'] is False and refusal['result']['settlement_verified'] is False and refusal['review_sha256'] == sha(raw), 'failed_publication_result_required')
    need(isinstance(refusal['result']['cause'], str) and 1 <= len(refusal['result']['cause']) <= 256, 'retained_public_refusal_required')
    try:
        completed = datetime.fromisoformat(refusal['at'])
        need(completed.tzinfo is not None and completed.utcoffset().total_seconds() == 0, 'utc_completion_required')
        timestamp = completed.timestamp()
    except (ValueError, TypeError, OverflowError):
        raise Refusal('public_completion_invalid') from None
    need(math.isfinite(timestamp) and 0 < timestamp <= now and timestamp < case['valid_until'], 'completion_outside_original_admission')
    earliest = math.floor(timestamp + case['offer_ttl_secs'] + 600) + 1
    need(now >= earliest, 'predecessor_offer_expiry_margin_not_elapsed')
    return lease['pid'], earliest


def check_evidence(review, home, now):
    need(sha(m.read_bytes(Path(__file__))) == review['self_sha256'], 'replacement_source_changed')
    m.check_sources(review['maker'])
    for value in review['evidence'].values():
        referenced(value)
    result = predecessor_check(review, home, now)
    native_check(review, home, review['maker']['action']['operation'] == 'publish')
    return result


def require_writer_absent(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return
    except OSError as error:
        raise Refusal('prior_writer_liveness_' + errno.errorcode.get(error.errno, 'UNKNOWN').lower()) from None
    raise Refusal('prior_writer_pid_live_or_reused')


def database_snapshot(path, expected_node, offer_id=None, bid_id=None, sent=False):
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
            need(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1, 'unsafe_database_sidecar')
    end = time.monotonic() + 2
    connection = sqlite3.connect('file:' + quote(str(db), safe='/') + '?mode=ro', uri=True, timeout=.2)
    try:
        connection.execute('PRAGMA query_only=ON')
        connection.set_progress_handler(lambda: int(time.monotonic() > end), 1000)
        connection.execute('BEGIN')
        versions = connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
        need(dict(versions) == {'db_version': 40, 'db_data_version': 10} and len(versions) == 2, 'pinned_database_versions_required')
        counts = {name: connection.execute(sql).fetchone()[0] for name, sql in (
            ('offers', 'SELECT COUNT(*) FROM offers'), ('bids', 'SELECT COUNT(*) FROM bids'), ('active_actions', 'SELECT COUNT(*) FROM actions WHERE active_ind=1'))}
        need(counts['active_actions'] == 0, 'pending_stock_actions_present')
        if offer_id is None:
            need(counts['offers'] == counts['bids'] == 0, 'historical_offer_or_bid_present')
        else:
            need(counts['offers'] == counts['bids'] == 1, 'foreign_or_missing_replacement_history')
            offers = connection.execute('SELECT offer_id,was_sent FROM offers LIMIT 2').fetchall()
            bids = connection.execute('SELECT bid_id,offer_id,was_sent,was_received,in_progress,state FROM bids LIMIT 2').fetchall()
            need(offers == [(bytes.fromhex(offer_id), int(sent))] and len(bids) == 1, 'replacement_database_offer_or_bid_changed')
            bid, offer, was_sent, was_received, progress, state = bids[0]
            # Pinned Bid constructors omit only the inactive role/progress fields.
            # NULL means false here, never for the required active role or state.
            active, inactive = (was_received, was_sent) if sent else (was_sent, was_received)
            need(bid == bytes.fromhex(bid_id) and offer == bytes.fromhex(offer_id) and type(active) is int and active == 1 and inactive in (None, 0) and progress in (None, 0) and type(state) is int and state == (3 if sent else 1), 'replacement_database_ids_or_roles_changed')
        rows = connection.execute('SELECT addr,pubkey,use_type,active_ind FROM smsgaddresses ORDER BY addr LIMIT 17').fetchall()
        need(len(rows) <= 16, 'messaging_inventory_bound_exceeded')
        inventory = [dict(zip(('addr', 'pubkey', 'use_type', 'active_ind'), row)) for row in rows]
        after = db.lstat()
        need((before.st_dev, before.st_ino) == (after.st_dev, after.st_ino), 'stock_database_replaced')
        directory(path, expected_node)
        return counts, inventory
    except sqlite3.Error as error:
        code = getattr(error, 'sqlite_errorcode', None)
        raise Refusal('sqlite_' + str(code) if type(code) is int else 'sqlite_snapshot_unavailable') from None
    finally:
        connection.close()


def check_identities(rows, peer, case):
    need(len(rows) == 3 and sha(canonical(rows)) == peer['identity_inventory_sha256'], 'reviewed_messaging_inventory_changed')
    local, remote = case['local_messaging_address'], case['peer_messaging_address']
    need(all(type(row.get('use_type')) is int and type(row.get('active_ind')) is int and row['active_ind'] == 1 for row in rows) and {row['use_type'] for row in rows} == {1, 3, 4}, 'exclusive_active_messaging_roles_required')
    for row in rows:
        key = row.get('pubkey')
        need(row['use_type'] == 1 and key is None or isinstance(key, str) and m.re.fullmatch(r'0[23][0-9a-f]{64}', key), 'public_messaging_key_unknown')
    need(any(row['addr'] == local and row['use_type'] == 3 for row in rows) and any(row['addr'] == remote and row['use_type'] == 4 for row in rows), 'dedicated_peer_messaging_roles_changed')
    return {row['addr']: row['pubkey'] for row in rows}


def replacement_review(review):
    derived = copy.deepcopy(review['maker'])
    derived['case']['directory'] += '-replacement'
    return derived


def reconcile(review, owners, requests, plan, observer):
    action, case = review['maker']['action'], review['maker']['case']
    publishing = action['operation'] == 'publish'
    identities = []
    for name in ('peer-a', 'peer-b'):
        peer, request = review['peers'][name], requests[name]
        owners[name].check()
        need(owners[name].engine == peer['engine'] and owners[name].supervisor == peer['supervisor'], 'reviewed_peer_lifetime_changed')
        local_case = copy.deepcopy(case)
        if name == 'peer-a':
            local_case['local_messaging_address'], local_case['peer_messaging_address'] = case['peer_messaging_address'], case['local_messaging_address']
        for coin in ('ltc', 'wow'):
            local_case[coin + '_address_sha256'] = peer[coin + '_address_sha256']
        summary = request('GET', '/json')
        need(isinstance(summary, dict), 'peer_summary_unknown')
        expected = {field: 0 for field in SUMMARY}
        if not publishing:
            expected.update(num_network_offers=1)
            if name == 'peer-b':
                expected.update(num_sent_offers=1, num_sent_active_offers=1, num_recv_bids=1, num_recv_active_bids=1, num_available_bids=1)
            else:
                expected.update(num_sent_bids=1, num_sent_active_bids=1)
        need(all(type(summary.get(k)) is int and summary[k] == v for k, v in expected.items()), 'peer_activity_requires_reconciliation')
        if name == 'peer-b':
            m.check_readiness(local_case, 'publish' if publishing else 'accept', request, observer.project_networks, plan['relays'])
        else:
            need(request('GET', '/json/updatestatus').get('current_version') == '0.19.0', 'stock_version_unknown')
            networks = request('GET', '/json/networks')
            projected = observer.project_networks(networks, plan['relays'])
            need(projected['enabled'] and projected['active'] and not projected['key_pending_restart'] and not projected['restart_required'] and projected['relays_receiving'] > 0 and all(r['connected'] and r['receiving'] for r in projected['relays']), 'isolated_nostr_readiness_unknown')
            need(all(n.get('type') == 'nostr' or n.get('enabled') is False for n in networks), 'other_message_network_enabled')
        need(summary.get('network') == 'mainnet', 'stock_network_unknown')
        for coin, places in (('ltc', 8), ('wow', 11)):
            wallet = request('GET', '/json/wallets/' + coin.upper())
            need(wallet.get('expected_seed') is True and wallet.get('locked') is False and isinstance(wallet.get('deposit_address'), str), 'dedicated_wallet_unknown')
            need(sha(wallet['deposit_address'].encode()) == peer[coin + '_address_sha256'], 'dedicated_wallet_address_changed')
            blocks = m.integer(wallet.get('blocks'), 1, 2**63 - 1)
            if coin == 'ltc':
                need(wallet.get('connection_type') == 'electrum' and m.atoms(wallet.get('unconfirmed'), 8) == 0, 'reviewed_confirmed_electrum_wallet_required')
            else:
                need(m.integer(wallet.get('wallet_blocks'), 1, 2**63 - 1) >= blocks, 'wow_wallet_sync_unknown')
            need(m.atoms(wallet.get('balance'), places) == int(peer[coin + '_atoms']), 'reviewed_dedicated_balance_changed')
        if name == 'peer-a':
            need(int(peer['wow_atoms']) >= int(case['wow_atoms']), 'native_giving_balance_insufficient')
        _, rows = database_snapshot(Path(plan['directory']) / name, peer['profile_node'], None if publishing else action['offer_id'], None if publishing else action['bid_id'], name == 'peer-b')
        identities.append(check_identities(rows, peer, local_case))
    need(identities[0] == identities[1], 'counterpart_public_keys_differ')


def replacement_journal(derived, publishing):
    if not publishing:
        return m.Journal(derived)
    path = Path(derived['case']['directory'])
    m.no_links(path.parent)
    parent = path.parent.stat()
    need(parent.st_uid == os.getuid() and not parent.st_mode & 0o022, 'private_case_parent_required')
    try:
        path.mkdir(mode=0o700)  # Atomic one-time claim, no exists/check race.
    except FileExistsError:
        raise Refusal('replacement_slot_already_exists') from None
    parent_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(parent_fd)
    finally:
        os.close(parent_fd)
    directory(path)
    created = path.stat()
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        record = os.open('binding.json', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
        binding = {'schema': 1, 'case_sha256': sha(canonical({'case': derived['case'], 'sources': derived['sources']}))}
        with os.fdopen(record, 'wb') as stream:
            stream.write(canonical(binding))
            stream.flush()
            os.fsync(stream.fileno())
        os.fsync(fd)
    finally:
        os.close(fd)
    journal = m.Journal(derived)
    if journal.identity != (created.st_dev, created.st_ino):
        journal.uncertain = True
        journal.close()
        raise Refusal('replacement_directory_changed')
    return journal


def execute(review, review_sha256, home):
    need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'macos_with_disabled_core_dumps_required')
    prior_pid, _ = check_evidence(review, home, int(time.time()))
    require_writer_absent(prior_pid)
    derived = replacement_review(review)
    publishing = derived['action']['operation'] == 'publish'
    journal = replacement_journal(derived, publishing)
    try:
        owner_b, request_b, _, deadline = m.prepare_runtime(derived, journal)
        refusal_types_b = m.REVIEWED_REFUSAL_TYPES
        original_check = deadline.check
        def checked():
            now = original_check()
            check_evidence(review, home, now)
            require_writer_absent(prior_pid)
            return now
        deadline.check = checked
        sources = derived['sources']
        helper = m.load_module('replacement_stock_lifecycle', sources['helper_path'])
        observer = m.load_module('replacement_stock_observer', sources['observer_path'])
        m.REVIEWED_REFUSAL_TYPES = refusal_types_b + (helper.Refusal, observer.Refusal)
        auxiliary_refusal_types = m.REVIEWED_REFUSAL_TYPES
        plan = m.decode(m.read_bytes(Path(sources['stock_plan_path']), private=True))
        owner_a = observer.ConnectedOwner(helper, plan, 'peer-a', review['peers']['peer-a']['engine']['pid'])
        owners = {'peer-a': owner_a, 'peer-b': owner_b}
        need(all(owner.engine == review['peers'][name]['engine'] and owner.supervisor == review['peers'][name]['supervisor'] for name, owner in owners.items()), 'reviewed_peer_lifetime_changed')
        # Reuse the maker credential callback and accepted-owner HTTP sequence for
        # peer A through its own scoped runtime; never export the header.
        peer_a_review = copy.deepcopy(derived)
        peer_a_review['case'].update(peer='peer-a', engine_pid=owner_a.engine['pid'])
        owner_a, request_a, _, deadline_a = m.prepare_runtime(peer_a_review, journal)
        m.REVIEWED_REFUSAL_TYPES = auxiliary_refusal_types + m.REVIEWED_REFUSAL_TYPES
        original_a_check = deadline_a.check
        def checked_a():
            original_a_check()
            return checked()
        deadline_a.check = checked_a
        owners['peer-a'] = owner_a
        profile = native_check(review, home, publishing)
        need(profile['admission']['endpoint'] == '127.0.0.1:' + str(owner_a.port), 'native_listener_binding_changed')
        requests = {'peer-a': request_a, 'peer-b': request_b}
        def ready(_):
            checked()
            reconcile(review, owners, requests, plan, observer)
        result = m.execute_action(derived, review_sha256, journal, request_b, ready, deadline)
        return {'ok': True, 'stock_acknowledgement_only': True, 'predecessor_preserved': True, 'case_id': derived['case']['case_id'], **result}
    finally:
        journal.close()


def run(argv=None):
    class Parser(argparse.ArgumentParser):
        def error(self, _):
            raise Refusal('invalid_public_arguments')
    parser = Parser(description=__doc__)
    parser.add_argument('--review', required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--execute', action='store_true')
    parser.add_argument('--expect-review')
    args = parser.parse_args(argv)
    raw = m.read_bytes(m.absolute(args.review), private=True)
    review = validate(m.decode(raw))
    need(raw == canonical(review), 'canonical_replacement_review_required')
    if args.execute:
        need(args.expect_review == sha(raw), 'exact_replacement_review_required')
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    _, earliest = check_evidence(review, home, int(time.time()))
    if not args.execute:
        return {'ok': True, 'mode': 'check', 'review_sha256': sha(raw), 'earliest_replacement_at': earliest, 'http_requested': False, 'private_auth_read': False, 'durable_state_changed': False, 'financial_authority': False}
    return execute(review, sha(raw), home)


if __name__ == '__main__':
    try:
        print(json.dumps(run(), sort_keys=True))
    except BaseException as error:
        if isinstance(error, SystemExit):
            raise
        print(json.dumps({'ok': False, 'cause': m.cause(error), 'settlement_verified': False}))
        raise SystemExit(1)
