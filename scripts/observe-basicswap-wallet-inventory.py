#!/usr/bin/env python3
"""Bounded known-wallet inventory, default offline check and no financial API.

Explicit observation requests one stock WOW main-wallet update per peer. That
route opens and refreshes the wallet under stock's mutex; error and address
repair paths can store, close, reopen, or change caches. It is maintenance, not
a passive wallet read. LTC observations cover only retained derived addresses.
Neither observation proves complete custody, canonical chain, or affordability.
Stock maintenance can continue after a client timeout; uncertain calls freeze.
"""
import argparse
import ast
import base64
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import resource
import signal
import socket
import sqlite3
import ssl
import stat
import sys
import time
from urllib.parse import quote

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
RETIRE_PATH = ROOT / 'scripts/retire-basicswap-unstarted-case.py'
RETIRE_SHA = '333c5c6d4323557b79ac04a0a383fc74b62a68fa913f7c13363e42a7c7a939f2'
LTC_PATH = ROOT / 'packages/e2e/fixtures/basicswap-ltc-reconciliation.py'
LTC_SHA = '3d03b4f35c6cd7e2a1555792d9c0b8e0b31e1f8911ff447f28d62fdb5132bdc2'


def load_source(path, digest, name):
    data = path.read_bytes()
    if len(data) > 65536 or hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit('reviewed inventory support source changed')
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    exec(compile(data, str(path), 'exec'), module.__dict__)
    return module


r = load_source(RETIRE_PATH, RETIRE_SHA, 'inventory_retirement_support')
m = r.m
ltc = load_source(LTC_PATH, LTC_SHA, 'inventory_ltc_public_decoder')
Refusal, need, canonical, sha = m.Refusal, m.need, m.canonical, m.sha
MV3_INSPECTOR_SHA = '6ab4e941dccc20f0b4a8bdc63ad771d3c3e4f3a677f8ecc779e8f5acbad27c7d'
PEERS = ('peer-a', 'peer-b')
ASSETS = ('LTC', 'WOW')
MAX_ADDRESSES, MAX_OUTPOINTS = 128, 64
MAX_SECONDS, MAX_CALLS, MAX_BYTES = 90, 650, 8 * 1024 * 1024
HTTP_HEADERS, HTTP_BODY, ELECTRUM_LINE = 8192, 65536, 600000
CAPS = {'LTC': '10000000', 'WOW': '100000000000000'}
QUIET = ('num_swapping', 'num_network_offers', 'num_sent_active_offers', 'num_sent_active_bids', 'num_recv_active_bids', 'num_available_bids', 'num_watched_outputs')
DERIVED = ('record_id', 'coin_type', 'derivation_index', 'is_internal', 'address', 'scripthash')
PUBLIC_COLUMNS = {
    'kv_int': {'key', 'value'}, 'kv_string': {'key', 'value'},
    'offers': {'offer_id', 'expire_at'},
    'bids': {'bid_id', 'offer_id', 'state', 'in_progress', 'amount', 'amount_to', 'was_sent', 'was_received'},
    'actions': set(), 'prefunded_transactions': set(),
    'smsgaddresses': {'addr', 'pubkey', 'use_type', 'active_ind'},
    'wallet_addresses': set(DERIVED),
    'wallet_locked_utxos': {'coin_type', 'txid', 'vout'},
    'wallet_pending_txs': {'coin_type', 'txid', 'confirmed_at'},
}


def uint(value, maximum=2**64 - 1):
    return m.integer(value, 0, maximum)


def atomic(value):
    need(isinstance(value, str) and re.fullmatch(r'0|[1-9][0-9]{0,19}', value), 'canonical_atomic_string_required')
    return uint(int(value))


def decimal_atoms(value, places=11):
    need(isinstance(value, str) and len(value) <= 32 and re.fullmatch(r'(0|[1-9][0-9]*)(\.[0-9]+)?', value), 'wallet_decimal_string_required')
    whole, _, fraction = value.partition('.')
    need(len(fraction) <= places, 'wallet_decimal_precision_invalid')
    return uint(int(whole) * 10**places + int(fraction.ljust(places, '0') or '0'))


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def timestamp(value):
    try:
        need(isinstance(value, str) and len(value) <= 40, 'utc_timestamp_required')
        dt = datetime.fromisoformat(value)
        need(dt.tzinfo is not None and dt.utcoffset().total_seconds() == 0, 'utc_timestamp_required')
        return dt.timestamp()
    except (ValueError, TypeError, OverflowError):
        raise Refusal('utc_timestamp_invalid') from None


def read_ref(ref, private=True):
    return m.decode(r.referenced(ref, private=private))


def historical_original(ref, home):
    raw = r.referenced(ref)
    original = m.decode(raw)
    need(canonical(original) == raw and original.get('schema') == 3, 'canonical_historical_publication_required')
    source = original.get('case', {}).get('retired_offer', {}).get('source')
    r.reference(source)
    path = m.absolute(source['path'])
    need(path.name == RETIRE_PATH.name and source['sha256'] == RETIRE_SHA, 'historical_retirement_source_required')
    captured = r.referenced(source, private=False)
    r.referenced({'path': str(path.with_name(r.MAKER_PATH.name)), 'sha256': r.MAKER_SHA}, private=False)
    spec = importlib.util.spec_from_file_location('inventory_original_retirement', path)
    historical = importlib.util.module_from_spec(spec)
    exec(compile(captured, str(path), 'exec'), historical.__dict__)
    try:
        historical.historical_review(original, home)
        historical.m.check_sources(original)
    except historical.Refusal as error:
        raise Refusal(str(error)) from None
    need(original['sources']['self_sha256'] == r.MAKER_SHA and original['sources']['observer_sha256'] == r.OBSERVER_SHA and original['sources']['helper_sha256'] == r.LIFECYCLE_SHA, 'pinned_stock_runtime_sources_required')
    return original


def campaign_projection(snapshot, case):
    # The reviewed campaign exporter wraps the ledger's public snapshot. The
    # wrapper remains hash-bound; this helper never opens the live ledger.
    need(isinstance(snapshot, dict) and isinstance(snapshot.get('snapshot'), dict), 'public_campaign_projection_required')
    snapshot = snapshot['snapshot']
    need(isinstance(snapshot, dict) and isinstance(snapshot.get('campaign'), dict), 'campaign_snapshot_required')
    campaign = snapshot['campaign']
    need(campaign.get('network') == 'mainnet' and campaign.get('caps') == CAPS, 'original_campaign_caps_required')
    rows = snapshot.get('reservations')
    need(isinstance(rows, list) and 2 <= len(rows) <= 64, 'bounded_campaign_reservations_required')
    totals, seen, own = dict.fromkeys(ASSETS, 0), set(), set()
    for row in rows:
        need(isinstance(row, dict) and isinstance(row.get('intent'), dict), 'campaign_intent_required')
        value = row['intent']
        identity, asset = value.get('intentId'), value.get('asset')
        need(isinstance(identity, str) and re.fullmatch(r'[A-Za-z0-9_.:-]{1,128}', identity) and identity not in seen and asset in ASSETS, 'campaign_intent_invalid')
        seen.add(identity)
        totals[asset] += atomic(value.get('amount')) + atomic(value.get('maxSourceFee'))
        if value.get('caseId') == case['case_id']:
            need(asset not in own and atomic(value['amount']) == int(case[asset.lower() + '_atoms']), 'case_reservation_changed')
            own.add(asset)
    need(own == set(ASSETS) and snapshot.get('cumulativeReserved') == {key: str(value) for key, value in totals.items()}, 'campaign_reservations_incomplete')
    need(all(totals[key] <= int(CAPS[key]) for key in ASSETS), 'campaign_caps_exceeded')
    return {'caps': CAPS, 'cumulative_reserved': {key: str(value) for key, value in totals.items()}, 'live_ledger_checked': False, 'reservation_release': False}


def validate(review, home, now, fresh=True):
    """Only public sources and retained evidence; no live state or credentials."""
    m.exact(review, ('schema', 'operation', 'self_sha256', 'reviewed_at', 'valid_until', 'original_publication', 'native', 'campaign_snapshot', 'offer_id', 'bid_id', 'identities', 'policy', 'operator'))
    need(type(review['schema']) is int and review['schema'] == 1 and review['operation'] == 'observe_known_wallet_inventory', 'inventory_review_schema_required')
    need(sha(m.read_bytes(Path(__file__))) == review['self_sha256'], 'inventory_source_changed')
    m.integer(review['reviewed_at'], 1, 2**53 - 1)
    m.integer(review['valid_until'], review['reviewed_at'] + 1, review['reviewed_at'] + 86400)
    if fresh:
        need(review['reviewed_at'] <= now < review['valid_until'], 'inventory_review_not_current')
    for ref, expected in ((RETIRE_PATH, RETIRE_SHA), (r.MAKER_PATH, r.MAKER_SHA), (LTC_PATH, LTC_SHA)):
        need(sha(m.read_bytes(ref)) == expected, 'inventory_support_changed')
    original = historical_original(review['original_publication'], home)
    case = original['case']
    predecessor = read_ref(case['retired_offer']['review'])
    r.validate(predecessor, fresh=False)
    need(predecessor['schema'] == 2 and predecessor['self_sha256'] == RETIRE_SHA, 'prebid_peer_scope_required')
    need(all(isinstance(review[key], str) and m.ID.fullmatch(review[key]) for key in ('bid_id', 'offer_id')), 'exact_completed_identifiers_required')
    need(review['offer_id'] != predecessor['original']['offer']['offer_id'], 'distinct_completed_offer_required')
    peers = predecessor['peers']
    need(case['engine_pid'] == peers['peer-b']['engine']['pid'] and case['ltc_address_sha256'] == peers['peer-b']['ltc_address_sha256'] and case['wow_address_sha256'] == peers['peer-b']['wow_address_sha256'], 'original_counterpart_scope_changed')
    m.exact(review['identities'], PEERS)
    for name in PEERS:
        identity = review['identities'][name]
        m.exact(identity, ('wow_main_address_sha256', 'ltc_required_address_sha256s'))
        r.digest(identity['wow_main_address_sha256'])
        addresses = identity['ltc_required_address_sha256s']
        need(isinstance(addresses, list) and 1 <= len(addresses) <= 4, 'bounded_known_ltc_addresses_required')
        for address in addresses:
            r.digest(address)
        need(len(set(addresses)) == len(addresses), 'duplicate_known_ltc_address')
        need(peers[name]['ltc_address_sha256'] in addresses, 'original_ltc_deposit_binding_required')
    native = review['native']
    m.exact(native, ('process', 'exit', 'author_executables', 'production_app_exclusion'))
    launched, exited = read_ref(native['process']), read_ref(native['exit'])
    need(launched.get('case_id') == case['case_id'] and launched.get('review_id') == case['review_id'] and launched.get('offer_id') == review['offer_id'], 'native_launch_scope_changed')
    m.integer(launched.get('pid'), 2, 2**31 - 1)
    need(launched['pid'] == exited.get('pid') and type(exited.get('exit_code')) is int and exited['exit_code'] == 0 and exited.get('engine_stopped') is False and exited.get('automatic_retry') is False and exited.get('settlement_verified') is False, 'natural_native_exit_required')
    need(launched.get('engine_stopped') is False and launched.get('automatic_retry') is False and timestamp(launched.get('at')) <= timestamp(exited.get('at')) <= review['reviewed_at'], 'native_exit_time_or_scope_invalid')
    authors = native['author_executables']
    need(isinstance(authors, list) and 1 <= len(authors) <= 4, 'native_author_inventory_required')
    for ref in authors:
        r.referenced(ref, private=False, maximum=256 * 1024 * 1024)
    need(launched.get('binary_sha256') in {ref['sha256'] for ref in authors} and len({ref['path'] for ref in authors}) == len(authors), 'native_author_image_changed')
    exclusion = native['production_app_exclusion']
    if exclusion is not None:
        m.exact(exclusion, ('executable', 'info_plist', 'evidence', 'applications_node'))
        r.validate_node(exclusion['applications_node'])
        for key in ('executable', 'info_plist', 'evidence'):
            r.reference(exclusion[key])
        need(exclusion['executable']['path'] == str(r.PRODUCTION_BUNDLE / 'Contents/MacOS/smirk-desktop') and exclusion['info_plist']['path'] == str(r.PRODUCTION_BUNDLE / 'Contents/Info.plist'), 'fixed_production_exclusion_required')
        need(all(ref['path'] != exclusion['executable']['path'] and ref['sha256'] != exclusion['executable']['sha256'] for ref in authors), 'production_exclusion_overlaps_author')
    campaign = campaign_projection(read_ref(review['campaign_snapshot']), case)
    m.exact(review['policy'], ('max_wow_scan_lag', 'max_observation_span_seconds'))
    uint(review['policy']['max_wow_scan_lag'], 2)
    m.integer(review['policy']['max_observation_span_seconds'], 1, MAX_SECONDS)
    m.exact(review['operator'], ('native_launches_stopped', 'exclusive_maintenance', 'known_inventory_scope_only'))
    need(all(value is True for value in review['operator'].values()), 'explicit_cooperative_maintenance_scope_required')
    plan = read_ref({'path': original['sources']['stock_plan_path'], 'sha256': original['sources']['stock_plan_sha256']})
    endpoint = plan.get('electrum')
    m.exact(endpoint, ('host', 'port', 'certificate_sha256'))
    need(isinstance(endpoint['host'], str) and re.fullmatch(r'[a-zA-Z0-9.-]{1,253}', endpoint['host']), 'reviewed_electrum_host_required')
    m.integer(endpoint['port'], 1, 65535)
    r.digest(endpoint['certificate_sha256'])
    return {'original': original, 'case': case, 'peers': peers, 'predecessor': predecessor, 'plan': plan, 'native_pid': exited['pid'], 'campaign': campaign}


class Budget:
    """One deadline and aggregate application requests/bytes, excluding TLS."""
    def __init__(self):
        self.end = time.monotonic() + MAX_SECONDS
        self.last_wall = time.time()
        self.calls, self.bytes = 0, 0

    def check(self):
        now = time.time()
        need(now >= self.last_wall, 'wall_clock_rollback_refused')
        self.last_wall = now
        need(time.monotonic() < self.end, 'inventory_total_deadline')
        return min(10, max(.001, self.end - time.monotonic()))

    def call(self):
        self.check()
        need(self.calls < MAX_CALLS, 'inventory_call_bound_exceeded')
        self.calls += 1

    def add(self, data):
        self.check()
        self.bytes += len(data)
        need(self.bytes <= MAX_BYTES, 'inventory_byte_bound_exceeded')

    def __enter__(self):
        need(signal.getitimer(signal.ITIMER_REAL) == (0.0, 0.0), 'existing_timer_refused')
        self.prior = signal.signal(signal.SIGALRM, lambda *_: (_ for _ in ()).throw(Refusal('inventory_total_deadline')))
        signal.setitimer(signal.ITIMER_REAL, max(.001, self.end - time.monotonic()))
        return self

    def __exit__(self, *_):
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, self.prior)


def send_all(stream, data, budget, guard):
    offset = 0
    while offset < len(data):
        guard()
        stream.settimeout(budget.check())
        count = stream.send(data[offset:])
        need(type(count) is int and count > 0, 'socket_write_incomplete')
        budget.add(data[offset:offset + count])
        offset += count


def read_stock_response(stream, budget):
    """Pinned stock closes HTTP responses; no interim/chunked/retry protocol."""
    raw = bytearray()
    while True:
        stream.settimeout(budget.check())
        data = stream.recv(4096)
        if not data:
            break
        budget.add(data)
        raw.extend(data)
        split = raw.find(b'\r\n\r\n')
        need((split >= 0 or len(raw) <= HTTP_HEADERS) and (split < 0 or split + 4 <= HTTP_HEADERS), 'stock_http_header_bound_exceeded')
        need(len(raw) <= HTTP_HEADERS + HTTP_BODY, 'stock_http_response_bound_exceeded')
    header, marker, body = bytes(raw).partition(b'\r\n\r\n')
    need(marker and len(body) <= HTTP_BODY, 'stock_http_body_invalid')
    lines = header.split(b'\r\n')
    need(re.fullmatch(rb'HTTP/1\.[01] [0-9]{3} [\x20-\x7e]*', lines[0]), 'stock_http_status_invalid')
    status = int(lines[0][9:12])
    need(status == 200, 'stock_http_status_' + str(status))
    fields = {}
    for line in lines[1:]:
        key, colon, value = line.partition(b':')
        need(colon and re.fullmatch(rb'[A-Za-z0-9-]+', key) and all(32 <= byte <= 126 or byte == 9 for byte in value), 'stock_http_header_invalid')
        key, value = key.lower(), value.strip()
        need(key not in fields, 'duplicate_stock_http_header')
        fields[key] = value
    need(b'transfer-encoding' not in fields and fields.get(b'content-type', b'').split(b';')[0].strip() == b'application/json', 'stock_http_encoding_refused')
    if b'content-length' in fields:
        value = fields[b'content-length']
        need(re.fullmatch(rb'0|[1-9][0-9]{0,5}', value) and int(value) == len(body), 'stock_http_length_mismatch')
    value = m.decode(body)
    need(isinstance(value, dict) and not any(key in value for key in ('error', 'Error', 'no_data')), 'stock_response_unavailable')
    return value


def controller_get(owner, authorization, path, budget, guard):
    need(path in ('/json', '/json/wallets/WOW'), 'fixed_inventory_endpoint_required')
    guard()
    budget.call()
    stream = socket.create_connection(('127.0.0.1', owner.port), timeout=budget.check())
    try:
        owner.connected(stream)
        guard()
        header = authorization()  # First credential read follows accepted-FD proof.
        need(isinstance(header, str) and re.fullmatch(r'Basic [A-Za-z0-9+/=]{1,256}', header), 'controller_authorization_shape_invalid')
        owner.connected(stream)
        guard()
        request = ('GET ' + path + ' HTTP/1.0\r\nHost: 127.0.0.1\r\nAuthorization: ' + header + '\r\nAccept: application/json\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n').encode('ascii')
        send_all(stream, request, budget, guard)
        result = read_stock_response(stream, budget)
        owner.check()
        guard()
        return result
    finally:
        stream.close()


def prepare_runtime(context, review, budget, guard):
    sources = context['original']['sources']
    helper = m.load_module('inventory_reviewed_lifecycle', sources['helper_path'])
    observer = m.load_module('inventory_reviewed_observer', sources['observer_path'])
    m.REVIEWED_REFUSAL_TYPES = tuple(dict.fromkeys((*m.REVIEWED_REFUSAL_TYPES, helper.Refusal, observer.Refusal)))
    need(observer.HELPER_SHA == r.LIFECYCLE_SHA and observer.PLAN_SHA == sources['stock_plan_sha256'], 'observer_dependencies_changed')
    helper.check(context['plan'])
    owners, requests = {}, {}
    for name in PEERS:
        owner = observer.ConnectedOwner(helper, context['plan'], name, context['peers'][name]['engine']['pid'])
        peer = context['peers'][name]
        need(owner.engine == peer['engine'] and owner.supervisor == peer['supervisor'], 'original_peer_lifetime_changed')
        profile = Path(context['plan']['directory']) / name
        need(Path(owner.profile) == profile, 'original_peer_profile_changed')
        r.directory(profile, peer['profile_node'])

        def authorization(profile=profile):
            guard()
            helper.validate_retained_config(profile, sources['stock_plan_sha256'])
            auth = helper.read_private(profile / 'local-controller-auth.json')
            password = auth.get('http_password')
            need(isinstance(password, str) and 20 <= len(password) <= 128 and password.isascii(), 'controller_credential_shape_invalid')
            return 'Basic ' + base64.b64encode((':' + password).encode()).decode()

        owners[name] = owner
        requests[name] = lambda path, owner=owner, auth=authorization: controller_get(owner, auth, path, budget, guard)
    return owners, requests


def summary(value, name):
    need(isinstance(value, dict) and value.get('network') == 'mainnet', 'stock_mainnet_summary_required')
    expected = {key: 0 for key in QUIET}
    expected.update(num_sent_offers=2 if name == 'peer-b' else 0, num_recv_bids=1 if name == 'peer-b' else 0, num_sent_bids=1 if name == 'peer-a' else 0)
    need(all(type(value.get(key)) is int and value[key] == count for key, count in expected.items()), 'stock_history_or_work_not_quiet')


def p2wpkh_script(address):
    """Only canonical mainnet Litecoin witness-v0 key-hash addresses."""
    alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
    need(isinstance(address, str) and len(address) == 43 and address.startswith('ltc1') and all(c in alphabet for c in address[4:]), 'native_ltc_address_required')
    values = [alphabet.index(c) for c in address[4:]]
    expanded = [ord(c) >> 5 for c in 'ltc'] + [0] + [ord(c) & 31 for c in 'ltc']
    check = 1
    for value in expanded + values:
        top = check >> 25
        check = ((check & 0x1ffffff) << 5) ^ value
        for index, generator in enumerate((0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3)):
            if (top >> index) & 1:
                check ^= generator
    need(check == 1 and values[0] == 0, 'ltc_address_checksum_or_version_invalid')
    accumulator, bits, payload = 0, 0, bytearray()
    for value in values[1:-6]:
        accumulator = ((accumulator << 5) | value) & 4095
        bits += 5
        if bits >= 8:
            bits -= 8
            payload.append((accumulator >> bits) & 255)
    need(bits < 5 and ((accumulator << (8 - bits)) & 255) == 0 and len(payload) == 20, 'ltc_witness_program_invalid')
    return b'\x00\x14' + bytes(payload)


def derived_rows(rows, required):
    need(isinstance(rows, list) and 1 <= len(rows) <= MAX_ADDRESSES, 'bounded_derived_addresses_required')
    seen_ids, slots, addresses, scripts, output = set(), set(), set(), set(), []
    for row in rows:
        need(len(row) == len(DERIVED), 'derived_row_shape_invalid')
        record, coin, index, internal, address, scripthash = row
        m.integer(record, 1, 2**53 - 1)
        uint(index, 2**31 - 1)
        need(type(coin) is int and coin == 3 and type(internal) is int and internal in (0, 1), 'derived_address_scope_invalid')
        script = p2wpkh_script(address)
        need(scripthash == hashlib.sha256(script).digest()[::-1].hex(), 'derived_script_hash_mismatch')
        need(record not in seen_ids and (index, internal) not in slots and address not in addresses and scripthash not in scripts, 'duplicate_derived_address')
        seen_ids.add(record); slots.add((index, internal)); addresses.add(address); scripts.add(scripthash)
        output.append({'record_id': record, 'index': index, 'internal': bool(internal), 'address_sha256': sha(address.encode()), 'scripthash': scripthash, 'script': script})
    need(set(required) <= {row['address_sha256'] for row in output}, 'reviewed_known_ltc_address_missing')
    return output


def sql_authorizer(action, table, column, database, source):
    if action == sqlite3.SQLITE_READ:
        return sqlite3.SQLITE_OK if table in PUBLIC_COLUMNS and (column == '' or column in PUBLIC_COLUMNS[table]) else sqlite3.SQLITE_DENY
    if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_TRANSACTION):
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_FUNCTION and column == 'count':
        return sqlite3.SQLITE_OK
    return sqlite3.SQLITE_DENY


def project_database(connection, context, review, name, now):
    connection.set_authorizer(sql_authorizer)
    versions = connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
    need(len(versions) == 2 and dict(versions) == {'db_version': 40, 'db_data_version': 10}, 'pinned_database_versions_required')
    for table in ('actions', 'prefunded_transactions'):
        need(connection.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] == 0, 'stock_pending_work_present')
    offers = connection.execute('SELECT offer_id,expire_at FROM offers ORDER BY offer_id LIMIT 3').fetchall()
    wanted = {review['offer_id'], context['predecessor']['original']['offer']['offer_id']}
    need(len(offers) == 2 and all(isinstance(row[0], bytes) and row[0].hex() in wanted and type(row[1]) is int and 0 < row[1] < now for row in offers) and {row[0].hex() for row in offers} == wanted, 'exact_expired_offer_history_required')
    bids = connection.execute('SELECT bid_id,offer_id,state,in_progress,amount,amount_to,was_sent,was_received FROM bids LIMIT 2').fetchall()
    case = context['case']
    need(len(bids) == 1, 'single_completed_bid_required')
    bid = bids[0]
    need(isinstance(bid[0], bytes) and bid[0].hex() == review['bid_id'] and isinstance(bid[1], bytes) and bid[1].hex() == review['offer_id'], 'completed_bid_binding_changed')
    need(all(type(value) is int for value in bid[2:6]) and bid[2:6] == (8, 0, int(case['ltc_atoms']), int(case['wow_atoms'])), 'completed_quiet_bid_required')
    active, inactive = (bid[6], bid[7]) if name == 'peer-a' else (bid[7], bid[6])
    need(type(active) is int and active == 1 and (inactive is None or type(inactive) is int and inactive == 0), 'completed_bid_role_changed')
    identity = [dict(zip(('addr', 'pubkey', 'use_type', 'active_ind'), row)) for row in connection.execute('SELECT addr,pubkey,use_type,active_ind FROM smsgaddresses ORDER BY addr LIMIT 4')]
    local, remote = (case['peer_messaging_address'], case['local_messaging_address']) if name == 'peer-a' else (case['local_messaging_address'], case['peer_messaging_address'])
    r.identities(identity, context['peers'][name], local, remote)
    kv = connection.execute("SELECT key,value FROM kv_string WHERE key IN ('main_wallet_addr_wownero','receive_addr_wownero') LIMIT 3").fetchall()
    need(len(kv) == 2 and len(dict(kv)) == 2, 'cached_wallet_identities_required')
    cache = dict(kv)
    need(all(isinstance(value, str) and 20 <= len(value) <= 128 and value.isascii() and value.isalnum() for value in cache.values()), 'cached_public_address_invalid')
    hashes = {key: sha(value.encode()) for key, value in cache.items()}
    peer, expected = context['peers'][name], review['identities'][name]
    need(hashes['receive_addr_wownero'] == peer['wow_address_sha256'] and hashes['main_wallet_addr_wownero'] == expected['wow_main_address_sha256'], 'cached_wallet_identity_changed')
    rows = connection.execute('SELECT ' + ','.join(DERIVED) + ' FROM wallet_addresses WHERE coin_type=3 ORDER BY record_id LIMIT 129').fetchall()
    derived = derived_rows(rows, expected['ltc_required_address_sha256s'])
    # Stock's backend deposit path returns external index zero before its KV
    # fallback. That unused cache may be absent or stale for Electrum wallets.
    deposits = [row for row in derived if row['index'] == 0 and not row['internal']]
    need(len(deposits) == 1 and deposits[0]['address_sha256'] == peer['ltc_address_sha256'], 'derived_ltc_deposit_identity_changed')
    ltc_deposit = {'source_kind': 'derived_wallet_address_external_index_zero', 'coin_type': 3, 'derivation_index': 0, 'is_internal': False, 'record_id': deposits[0]['record_id'], 'address_sha256': deposits[0]['address_sha256'], 'scripthash': deposits[0]['scripthash']}
    reserved = connection.execute('SELECT txid,vout FROM wallet_locked_utxos WHERE coin_type=3 ORDER BY txid,vout LIMIT 65').fetchall()
    pending = connection.execute('SELECT txid,confirmed_at FROM wallet_pending_txs WHERE coin_type=3 AND (confirmed_at IS NULL OR confirmed_at=0) ORDER BY txid LIMIT 65').fetchall()
    need(len(reserved) <= MAX_OUTPOINTS and len(pending) <= MAX_OUTPOINTS, 'local_reservation_bound_exceeded')
    for txid, vout in reserved:
        r.digest(txid); uint(vout, 2**32 - 1)
    need(len(set(reserved)) == len(reserved), 'duplicate_local_reservation')
    for txid, at in pending:
        r.digest(txid)
        need(at is None or type(at) is int and at == 0, 'local_pending_state_unknown')
    need(len({txid for txid, _ in pending}) == len(pending), 'duplicate_pending_transaction')
    public = {'derived': [{key: value for key, value in row.items() if key != 'script'} for row in derived], 'ltc_deposit': ltc_deposit, 'reserved': reserved, 'pending': pending, 'address_hashes': hashes, 'offer_ids': sorted(wanted), 'bid_id': review['bid_id'], 'identity_sha256': sha(canonical(identity))}
    return {'derived': derived, 'ltc_deposit': ltc_deposit, 'reserved': reserved, 'pending': pending, 'hashes': hashes, 'snapshot_sha256': sha(canonical(public)), 'address_inventory_sha256': sha(canonical(public['derived']))}


@contextmanager
def readonly_database(profile, expected, budget):
    r.directory(profile, expected)
    db = profile / 'db.sqlite'
    def safe_node(path):
        m.no_links(path)
        info = path.lstat()
        need(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1 and info.st_size <= 512 * 1024 * 1024, 'private_stock_database_required')
        return r.node(info)
    before = safe_node(db)
    need(not os.path.lexists(Path(str(db) + '-journal')), 'rollback_journal_refused')
    sidecars = {}
    if os.path.lexists(Path(str(db) + '-wal')):
        need(os.path.lexists(Path(str(db) + '-shm')), 'existing_wal_shared_memory_required')
    for suffix in ('-wal', '-shm'):
        path = Path(str(db) + suffix)
        if os.path.lexists(path):
            sidecars[path] = safe_node(path)
    connection = sqlite3.connect('file:' + quote(str(db), safe='/') + '?mode=ro', uri=True, timeout=.2)
    try:
        connection.execute('PRAGMA query_only=ON')
        end = min(budget.end, time.monotonic() + 2)
        connection.set_progress_handler(lambda: int(time.monotonic() >= end), 1000)
        connection.execute('BEGIN')
        yield connection
        budget.check()
        need(safe_node(db) == before and all(safe_node(path) == node for path, node in sidecars.items()), 'stock_database_replaced')
        need(not os.path.lexists(Path(str(db) + '-journal')) and {Path(str(db) + suffix) for suffix in ('-wal', '-shm') if os.path.lexists(Path(str(db) + suffix))} == set(sidecars), 'stock_database_sidecar_set_changed')
        r.directory(profile, expected)
    except sqlite3.Error as error:
        code = getattr(error, 'sqlite_errorcode', None)
        raise Refusal('sqlite_' + str(code) if type(code) is int else 'sqlite_snapshot_unavailable') from None
    finally:
        connection.close()


def database_snapshot(context, review, name, budget):
    profile = Path(context['plan']['directory']) / name
    with readonly_database(profile, context['peers'][name]['profile_node'], budget) as connection:
        return project_database(connection, context, review, name, int(time.time()))


def wow_projection(value, snapshot, max_lag):
    need(isinstance(value, dict) and not any(key in value for key in ('error', 'Error', 'no_data')), 'wow_wallet_response_unknown')
    need(value.get('expected_seed') is True and value.get('locked') is False and value.get('connection_type') == 'rpc', 'wow_wallet_custody_assertion_unknown')
    for key, cached in (('main_address', 'main_wallet_addr_wownero'), ('deposit_address', 'receive_addr_wownero')):
        address = value.get(key)
        need(isinstance(address, str) and 20 <= len(address) <= 128 and address.isascii() and address.isalnum() and sha(address.encode()) == snapshot['hashes'][cached], 'wow_returned_identity_changed')
    need('bootstrapping' not in value or value['bootstrapping'] is False, 'wow_bootstrap_response_refused')
    wallet, daemon, known = [m.integer(value.get(key), 1, 2**53 - 1) for key in ('wallet_blocks', 'blocks', 'known_block_count')]
    need(daemon <= known <= daemon + max_lag and daemon - max_lag <= wallet <= known + max_lag, 'wow_scan_height_not_current')
    unlocked, locked = decimal_atoms(value.get('balance')), decimal_atoms(value.get('unconfirmed'))
    total = uint(unlocked + locked)
    return {'source_kind': 'stock_owned_main_wallet_update_assertion', 'main_address_sha256': snapshot['hashes']['main_wallet_addr_wownero'], 'deposit_address_sha256': snapshot['hashes']['receive_addr_wownero'], 'account_index': 0, 'unlocked_atoms': str(unlocked), 'locked_or_unavailable_atoms': str(locked), 'reported_total_atoms': str(total), 'wallet_height_count': wallet, 'daemon_height_count': daemon, 'daemon_known_height_count': known, 'daemon_bootstrap_reported': False, 'expected_seed_reported': True, 'wallet_update_requested': True, 'current_primary_independently_checked': False, 'complete_wallet_inventory': False, 'financial_authority': False}


class Electrum:
    def __init__(self, endpoint, budget, guard):
        self.endpoint, self.budget, self.guard = endpoint, budget, guard
        self.stream, self.sequence, self.buffer = None, 0, bytearray()

    def __enter__(self):
        self.guard()
        self.budget.check()
        raw = socket.create_connection((self.endpoint['host'], self.endpoint['port']), timeout=self.budget.check())
        try:
            context = ssl.create_default_context()
            self.stream = context.wrap_socket(raw, server_hostname=self.endpoint['host'])
            need(sha(self.stream.getpeercert(binary_form=True)) == self.endpoint['certificate_sha256'], 'electrum_certificate_pin_mismatch')
            self.guard()
            return self
        except BaseException:
            (self.stream or raw).close()
            raise

    def request(self, method, params):
        need(method in ('blockchain.headers.subscribe', 'blockchain.scripthash.get_balance', 'blockchain.scripthash.listunspent', 'blockchain.transaction.get'), 'fixed_electrum_read_required')
        need(isinstance(params, list), 'fixed_electrum_parameters_required')
        if method == 'blockchain.headers.subscribe':
            need(params == [], 'fixed_electrum_parameters_required')
        else:
            need(len(params) == (2 if method == 'blockchain.transaction.get' else 1), 'fixed_electrum_parameters_required')
            r.digest(params[0])
            if method == 'blockchain.transaction.get':
                need(params[1] is False, 'raw_public_transaction_only')
        self.guard(); self.budget.call()
        self.sequence += 1
        send_all(self.stream, canonical({'jsonrpc': '2.0', 'id': self.sequence, 'method': method, 'params': params}) + b'\n', self.budget, self.guard)
        while b'\n' not in self.buffer:
            self.stream.settimeout(self.budget.check())
            data = self.stream.recv(4096)
            need(data, 'electrum_response_incomplete')
            self.budget.add(data); self.buffer.extend(data)
            need(len(self.buffer) <= ELECTRUM_LINE, 'electrum_response_bound_exceeded')
        line, _, tail = self.buffer.partition(b'\n')
        self.buffer = bytearray(tail)
        value = m.decode(line)
        need(isinstance(value, dict) and type(value.get('id')) is int and value['id'] == self.sequence and value.get('error') is None and 'result' in value, 'electrum_response_binding_invalid')
        self.guard()
        return value['result']

    def __exit__(self, *_):
        if self.stream is not None:
            self.stream.close()


def tip(value):
    need(isinstance(value, dict) and type(value.get('height')) is int and 0 < value['height'] < 2**53 and isinstance(value.get('hex'), str) and re.fullmatch(r'[0-9a-fA-F]{160}', value['hex']), 'electrum_tip_unknown')
    return {'height': value['height'], 'header_sha256': sha(bytes.fromhex(value['hex']))}


def ltc_projection(request, snapshot):
    initial = tip(request('blockchain.headers.subscribe', []))
    outputs, seen, parents, confirmed, unconfirmed = [], set(), {}, 0, 0
    for row in snapshot['derived']:
        script = row['scripthash']
        balance = request('blockchain.scripthash.get_balance', [script])
        need(isinstance(balance, dict), 'electrum_balance_unknown')
        amount = uint(balance.get('confirmed'), ltc.MONEY)
        delta = m.integer(balance.get('unconfirmed'), -ltc.MONEY, ltc.MONEY)
        items = request('blockchain.scripthash.listunspent', [script])
        need(isinstance(items, list) and len(outputs) + len(items) <= MAX_OUTPOINTS, 'bounded_electrum_utxos_required')
        script_confirmed = 0
        for item in items:
            need(isinstance(item, dict), 'electrum_outpoint_unknown')
            identifier = r.digest(item.get('tx_hash'))
            position = uint(item.get('tx_pos'), 2**32 - 1)
            value = m.integer(item.get('value'), 1, ltc.MONEY)
            height = uint(item.get('height'), initial['height'])
            point = (identifier, position)
            need(point not in seen, 'duplicate_electrum_outpoint')
            seen.add(point)
            if identifier not in parents:
                try:
                    parents[identifier] = ltc.decode_ltc(request('blockchain.transaction.get', [identifier, False]), identifier)
                except ltc.Refusal as error:
                    raise Refusal(str(error)) from None
            tx = parents[identifier]
            need(position < len(tx['outputs']) and tx['outputs'][position] == (value, row['script']), 'ltc_parent_value_or_script_mismatch')
            if height > 0:
                script_confirmed += value
            outputs.append({'txid': identifier, 'vout': position, 'value_atoms': str(value), 'height': height, 'scripthash': script})
        need(script_confirmed == amount, 'ltc_confirmed_balance_sum_mismatch')
        confirmed += amount; unconfirmed += delta
    uint(confirmed, ltc.MONEY)
    m.integer(unconfirmed, -ltc.MONEY, ltc.MONEY)
    final = tip(request('blockchain.headers.subscribe', []))
    need(final['height'] >= initial['height'] and (final['height'] != initial['height'] or final['header_sha256'] == initial['header_sha256']), 'electrum_tip_regressed_or_changed')
    reservations = set(snapshot['reserved'])
    unresolved = reservations - seen
    reserved = sum(int(row['value_atoms']) for row in outputs if (row['txid'], row['vout']) in reservations and row['height'] > 0)
    pending = bool(snapshot['pending']) or unconfirmed != 0 or any(row['height'] == 0 for row in outputs)
    known = None if unresolved or pending else str(confirmed - reserved)
    return {'source_kind': 'derived_public_sql_and_pinned_electrum', 'deposit': snapshot['ltc_deposit'], 'address_inventory_sha256': snapshot['address_inventory_sha256'], 'derived_address_count': len(snapshot['derived']), 'confirmed_atoms': str(confirmed), 'unconfirmed_delta_atoms': str(unconfirmed), 'locally_reserved_atoms': None if unresolved else str(reserved), 'unresolved_local_reservation_count': len(unresolved), 'pending_local_transaction_count': len(snapshot['pending']), 'known_locally_unreserved_confirmed_atoms': known, 'utxos': outputs, 'initial_electrum_tip': initial, 'final_electrum_tip': final, 'unspentness_evidence': 'reviewed_tls_electrum_assertion', 'watch_only_coverage': 'excluded', 'in_memory_reservations_checked': False, 'complete_wallet_inventory': False, 'canonical_chain_independently_verified': False, 'private_key_control_verified': False, 'affordability_verified': False, 'financial_authority': False}


class Slot:
    """One case slot, including after unknown. No cleanup, retry or takeover."""
    def __init__(self, home, case_id, digest):
        self.parent = home / 'Library/Application Support'
        self.path = self.parent / ('Smirk-stock-wallet-inventory-' + case_id)
        self.case_id, self.digest = case_id, digest
        self.parent_fd, self.fd, self.records = None, None, {}

    def unused(self):
        r.directory(self.parent, private=False)
        need(not os.path.lexists(self.path), 'inventory_already_started_no_replay')

    def check(self):
        if self.fd is None:
            self.unused()
            return
        r.directory(self.parent, r.node(os.fstat(self.parent_fd)), private=False)
        r.directory(self.path, r.node(os.fstat(self.fd)))
        need(r.names(self.path, 8) == set(self.records), 'inventory_slot_surface_changed')
        for name, digest in self.records.items():
            need(sha(m.read_bytes(self.path / name, private=True)) == digest, 'inventory_record_changed')

    def write(self, name, value):
        self.check()
        need(name in ('intent.json', 'peer-a.intent.json', 'peer-b.intent.json', 'peer-a.receipt.json', 'peer-b.receipt.json', 'completion.json'), 'fixed_inventory_record_required')
        data = canonical(value)
        need(len(data) <= m.LIMIT, 'inventory_record_bound_exceeded')
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.fd)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data); stream.flush(); os.fsync(stream.fileno())
        os.fsync(self.fd)
        self.records[name] = sha(data)

    def begin(self, context):
        self.unused()
        self.parent_fd = os.open(self.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        os.mkdir(self.path.name, 0o700, dir_fd=self.parent_fd)
        os.fsync(self.parent_fd)
        self.fd = os.open(self.path.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=self.parent_fd)
        self.write('intent.json', {'schema': 1, 'case_id': self.case_id, 'review_sha256': self.digest, 'operation': 'observe_known_wallet_inventory', 'maintenance': {name: 'one_GET_json_wallets_WOW' for name in PEERS}, 'campaign_snapshot': context['campaign_ref'], 'state': 'maintenance_may_occur_no_retry', 'financial_authority': False})

    def begin_mv3(self,context):
        self.unused();self.parent_fd=os.open(self.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        os.mkdir(self.path.name,0o700,dir_fd=self.parent_fd);os.fsync(self.parent_fd);self.fd=os.open(self.path.name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=self.parent_fd)
        self.write('intent.json',{'schema':2,'case32':self.case_id,'review_sha256':self.digest,'operation':'observe_mv3_stock_inventory',
                   'case_export_sha256':context['review']['case_export']['sha256'],'state':'readonly_observation_in_progress','financial_authority':False})

    def arm(self, name):
        need(name in PEERS, 'fixed_inventory_peer_required')
        self.write(name + '.intent.json', {'schema': 1, 'review_sha256': self.digest, 'peer': name, 'path': '/json/wallets/WOW', 'state': 'maintenance_may_occur_no_retry'})

    def close(self):
        for fd in (self.fd, self.parent_fd):
            if fd is not None:
                os.close(fd)
        self.fd = self.parent_fd = None


def bind_projection(value, context, review, name, asset, snapshot, started, at):
    return value | {'peer': name, 'asset': asset, 'case_id': context['case']['case_id'], 'review_id': context['case']['review_id'], 'bid_id': review['bid_id'], 'offer_id': review['offer_id'], 'profile_node': context['peers'][name]['profile_node'], 'database_snapshot_sha256': snapshot['snapshot_sha256'], 'started_at': started, 'observed_at': at}


def assemble(receipts, context, review):
    need(isinstance(receipts, list) and len(receipts) == 4, 'four_inventory_pairs_required')
    seen, times = set(), []
    for row in receipts:
        pair = row.get('peer'), row.get('asset')
        need(pair in {(name, asset) for name in PEERS for asset in ASSETS} and pair not in seen, 'unique_inventory_pairs_required')
        seen.add(pair)
        need(row.get('case_id') == context['case']['case_id'] and row.get('review_id') == context['case']['review_id'] and row.get('bid_id') == review['bid_id'] and row.get('offer_id') == review['offer_id'] and row.get('profile_node') == context['peers'][pair[0]]['profile_node'], 'inventory_pair_scope_changed')
        need(row.get('financial_authority') is False and row.get('complete_wallet_inventory') is False, 'inventory_authority_forbidden')
        start, end = timestamp(row.get('started_at')), timestamp(row.get('observed_at'))
        need(start <= end, 'inventory_observation_time_reversed')
        times.extend((start, end))
    need(min(times) >= review['reviewed_at'] and max(times) - min(times) <= review['policy']['max_observation_span_seconds'] and max(times) <= time.time(), 'inventory_observation_times_incompatible')
    return {'schema': 1, 'case_id': context['case']['case_id'], 'review_id': context['case']['review_id'], 'offer_id': review['offer_id'], 'bid_id': review['bid_id'], 'source_sha256': review['self_sha256'], 'observations': sorted(receipts, key=lambda row: (row['peer'], row['asset'])), 'campaign_snapshot': context['campaign'], 'campaign_snapshot_sha256': review['campaign_snapshot']['sha256'], 'stock_wow_maintenance_requested': True, 'financial_authority': False, 'settlement_verified': False, 'affordability_verified': False, 'successor_authorized': False, 'return_authorized': False, 'complete_wallet_inventory': False}


def collect(context, review, owners, requests, slot, budget, guard, snapshot=database_snapshot, electrum_factory=Electrum, final_guard=None):
    before, receipts = {}, []
    for name in PEERS:
        owners[name].check(); guard()
        summary(requests[name]('/json'), name)
        before[name] = snapshot(context, review, name, budget)
    for name in PEERS:
        started = utc_now()
        with electrum_factory(context['plan']['electrum'], budget, guard) as client:
            value = ltc_projection(client.request, before[name])
        receipts.append(bind_projection(value, context, review, name, 'LTC', before[name], started, utc_now()))
    guard(); slot.begin(context)
    for name in PEERS:
        guard(); owners[name].check()
        slot.arm(name)
        guard()  # Slow fsync cannot consume the total deadline unnoticed.
        started = utc_now()
        value = wow_projection(requests[name]('/json/wallets/WOW'), before[name], review['policy']['max_wow_scan_lag'])
        after = snapshot(context, review, name, budget)
        need(after['snapshot_sha256'] == before[name]['snapshot_sha256'], 'wallet_inventory_or_identity_changed')
        projected = bind_projection(value, context, review, name, 'WOW', after, started, utc_now())
        slot.write(name + '.receipt.json', projected)
        receipts.append(projected)
    for name in PEERS:
        summary(requests[name]('/json'), name)
        need(snapshot(context, review, name, budget)['snapshot_sha256'] == before[name]['snapshot_sha256'], 'wallet_inventory_changed_during_observation')
        owners[name].check()
    (final_guard or guard)()
    result = assemble(receipts, context, review)
    slot.write('completion.json', result)
    return result


def observe(review, context, digest, home):
    need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'macos_with_disabled_core_dumps_required')
    slot = Slot(home, context['case']['case_id'], digest)
    slot.unused()  # Duplicates refuse before process/auth/network work.
    context['campaign_ref'] = review['campaign_snapshot']
    sources = context['original']['sources']
    checked = [(ref, True) for ref in (review['original_publication'], review['campaign_snapshot'], review['native']['process'], review['native']['exit'], context['case']['retired_offer']['review'])]
    checked.append((context['case']['retired_offer']['source'], False))
    checked += [({'path': sources[key + '_path'], 'sha256': sources[key + '_sha256']}, key == 'stock_plan') for key in ('helper', 'observer', 'stock_plan')]
    source_refs = [{'path': str(path), 'sha256': digest} for path, digest in ((Path(__file__), review['self_sha256']), (RETIRE_PATH, RETIRE_SHA), (r.MAKER_PATH, r.MAKER_SHA), (LTC_PATH, LTC_SHA))]
    source_refs.append({'path': str(Path(context['case']['retired_offer']['source']['path']).with_name(r.MAKER_PATH.name)), 'sha256': r.MAKER_SHA})
    try:
        with Budget() as budget:
            def guard():
                budget.check()
                for ref, private in checked:
                    r.referenced(ref, private=private)
                for ref in source_refs:
                    r.referenced(ref, private=False)
                slot.check()
                budget.check()
            def author_guard():
                guard()
                r.require_writer_absent(context['native_pid'])
                r.require_native_absent(review)
                budget.check()
            author_guard()
            owners, requests = prepare_runtime(context, review, budget, author_guard)
            collect(context, review, owners, requests, slot, budget, guard, final_guard=author_guard)
            return {'ok': True, 'mode': 'observe', 'case_id': context['case']['case_id'], 'review_sha256': digest, 'receipt_path': str(slot.path / 'completion.json'), 'receipt_sha256': slot.records['completion.json'], 'stock_wow_maintenance_requested': True, 'financial_authority': False, 'settlement_verified': False, 'affordability_verified': False}
    finally:
        slot.close()


_MV3_PUBLIC_OWNER=None
_MV3_CURRENT_DIAGNOSTIC=False


def mv3_stock_module():
    global _MV3_PUBLIC_OWNER
    _MV3_PUBLIC_OWNER=load_source(ROOT/'scripts/inspect-basicswap-stock-follower.py', MV3_INSPECTOR_SHA, 'mv3_stock_public_owner');return _MV3_PUBLIC_OWNER


def mv3_history(context):
    p=context['module'];refs=context['review']['stock_history'];old=p.decode(p.reference(refs['review']));intent=p.decode(p.reference(refs['intent']));done=p.decode(p.reference(refs['completion']))
    need(old.get('schema')==1 and old.get('operation')=='observe_known_wallet_inventory' and old.get('self_sha256')==p.LEGACY_INVENTORY_SHA, 'original_stock_inventory_review_required')
    need(intent.get('review_sha256')==refs['review']['sha256'] and done.get('source_sha256')==p.LEGACY_INVENTORY_SHA
         and intent.get('case_id')==done.get('case_id') and done.get('offer_id')==old.get('offer_id') and done.get('bid_id')==old.get('bid_id'), 'original_inventory_readbacks_changed')
    original=p.decode(p.reference(old['original_publication']));case=original['case'];peer=original['peers']['peer-b'];prior=p.decode(p.reference(case['retired_offer']['review']))
    need(all(type(v)is str and re.fullmatch('[0-9a-f]{56}',v)for v in (old.get('offer_id'),old.get('bid_id'),prior['original']['offer']['offer_id']))
         and len({old['offer_id'],prior['original']['offer']['offer_id'],context['case']['offer']['offerId28']})==3, 'distinct_known_historical_offer_ids_required')
    atomic(case['ltc_atoms']);atomic(case['wow_atoms'])
    need(original.get('schema')==3 and case['case_id']==done['case_id'] and done['case_id']!=context['case']['case32']
         and peer['profile_node']==context['review']['stock']['profile_node'], 'original_peer_b_history_scope_changed')
    need(original['sources']['self_sha256']==r.MAKER_SHA and original['sources']['helper_sha256']==r.LIFECYCLE_SHA
         and original['sources']['stock_plan_sha256']==context['review']['stock']['plan']['sha256'], 'original_stock_history_source_changed')
    return {'offers':{old['offer_id'],prior['original']['offer']['offer_id']},'bid':old['bid_id'],'case':case,'peer':peer,
            'refs':[old['original_publication'],case['retired_offer']['review']]}


def mv3_database_projection(connection,context,now,bid_id=None):
    """The one known stock peer, exact retained quiet history plus this public offer."""
    connection.set_authorizer(sql_authorizer);p=context['module'];public=context['case'];history=context['history'];stock=context['review']['stock']
    versions=connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
    need(len(versions)==2 and dict(versions)=={'db_version':40,'db_data_version':10}, 'pinned_database_versions_required')
    for table in ('actions','prefunded_transactions'):
        need(connection.execute('SELECT COUNT(*) FROM '+table).fetchone()[0]==0, 'stock_pending_work_present')
    offers=connection.execute('SELECT offer_id,expire_at FROM offers ORDER BY offer_id LIMIT 4').fetchall();wanted=history['offers']|{public['offer']['offerId28']}
    need(len(offers)==len(wanted) and {v[0].hex() for v in offers if isinstance(v[0],bytes)}==wanted, 'current_stock_offer_inventory_changed')
    need(all(type(expire)is int and (expire>now if identity.hex()==public['offer']['offerId28'] else 0<expire<now) for identity,expire in offers), 'current_or_historical_offer_expiry_changed')
    bids=connection.execute('SELECT bid_id,offer_id,state,in_progress,amount,amount_to,was_sent,was_received FROM bids ORDER BY bid_id LIMIT 3').fetchall()
    need(len(bids)==(2 if bid_id else 1), 'known_stock_bid_inventory_changed')
    old=[v for v in bids if isinstance(v[0],bytes) and v[0].hex()==history['bid']]
    need(len(old)==1 and isinstance(old[0][1],bytes) and old[0][1].hex() in history['offers'] and old[0][2:6]==(8,0,int(history['case']['ltc_atoms']),int(history['case']['wow_atoms']))
         and old[0][7]==1 and old[0][6] in (None,0), 'retained_stock_bid_history_changed')
    if bid_id:
        fresh=[v for v in bids if isinstance(v[0],bytes) and v[0].hex()==bid_id]
        need(len(fresh)==1 and isinstance(fresh[0][1],bytes) and fresh[0][1].hex()==public['offer']['offerId28'] and fresh[0][2:6]==(1,0,int(public['proposal']['amount_from']),int(public['proposal']['amount_to']))
             and fresh[0][6]==1 and fresh[0][7] in (None,0), 'single_actual_sent_bid_required')
    for table in ('wallet_locked_utxos','wallet_pending_txs'):
        clause='coin_type=9'+(' AND (confirmed_at IS NULL OR confirmed_at=0)' if table=='wallet_pending_txs' else '')
        need(connection.execute('SELECT COUNT(*) FROM '+table+' WHERE '+clause).fetchone()[0]==0, 'wow_pending_or_reserved_state_unknown')
    identities=[dict(zip(('addr','pubkey','use_type','active_ind'),v)) for v in connection.execute('SELECT addr,pubkey,use_type,active_ind FROM smsgaddresses ORDER BY addr LIMIT 5')]
    sender=p.stock_smsg_address(public['offer']['sender33']);base=[];extra=0
    for row in identities:
        if row['addr']==sender:
            need(row['pubkey']==public['offer']['sender33'] and row['use_type']==4 and row['active_ind']==1, 'current_received_sender_identity_changed');extra+=1
        else:base.append(row)
    need(extra<=1 and sha(canonical(base))==history['peer']['identity_inventory_sha256'], 'original_messaging_inventory_changed')
    locals=[v for v in base if v['use_type']==3 and v['active_ind']==1];network=[v for v in base if v['use_type']==1 and v['active_ind']==1]
    need(len(locals)==1 and len(network)==1 and network[0]['addr']==p.stock_smsg_address(public['discoveryRecipient33']), 'original_stock_discovery_or_local_identity_changed')
    cache=connection.execute("SELECT key,value FROM kv_string WHERE key IN ('main_wallet_addr_wownero','receive_addr_wownero') LIMIT 3").fetchall()
    need(len(cache)==2 and len(dict(cache))==2, 'cached_wallet_identities_required');cache=dict(cache)
    need(all(type(v)is str and v.isascii() and 20<=len(v)<=128 for v in cache.values()) and sha(cache['main_wallet_addr_wownero'].encode())==stock['main_address_sha256']
         and sha(cache['receive_addr_wownero'].encode())==stock['deposit_address_sha256'], 'original_cached_wow_identity_changed')
    summary={'offers':sorted(wanted),'bids':[[v.hex() if isinstance(v,bytes) else v for v in row]for row in bids],
             'identities':identities,'wallet_address_sha256s':{k:sha(v.encode())for k,v in cache.items()}}
    return {'sha256':sha(canonical(summary)),'local_smsg_address':locals[0]['addr'],'known_offer_count':len(offers),'known_bid_count':len(bids),
            'in_memory_reservations_checked':False,'complete_wallet_inventory':False,'financial_authority':False}


def mv3_snapshot(context,budget,bid_id=None):
    stock=context['review']['stock']
    with readonly_database(Path(stock['profile']),stock['profile_node'],budget)as connection:
        return mv3_database_projection(connection,context,int(time.time()),bid_id)


def mv3_context(review,own_sha,now):
    p=mv3_stock_module();context=p.mv3_inputs(review,own_sha,now,'observe_mv3_stock_inventory');context['module']=p;context['history']=mv3_history(context)
    context['inputs']['additional_refs']+=context['history']['refs'];return context


class Mv3InventoryRetirement(Refusal):
    def __init__(self,caught,primary,cleanup):
        super().__init__('current_inventory_retirement_failed');self.primary_caught=caught;self.primary=primary;self.cleanup=tuple(cleanup)


def mv3_failure_cause(error):
    if _MV3_PUBLIC_OWNER is not None and (type(error)is _MV3_PUBLIC_OWNER.Refusal or any(type(error)is kind for kind,_ in _MV3_PUBLIC_OWNER.SUPPORT_CAUSES)):return _MV3_PUBLIC_OWNER.mv3_error_cause(error)
    if type(error)is Refusal:
        code=error.args[0]if len(error.args)==1 else None
        guards={n.value for n in ast.walk(ast.parse(Path(__file__).read_text()))if isinstance(n,ast.Constant)and type(n.value)is str and re.fullmatch('[a-z][a-z0-9_]{1,127}',n.value)}
        if type(code)is str and (code in guards or re.fullmatch(r'sqlite_[0-9]{1,10}',code) and int(code[7:])<=2**31-1):return code
        return 'current_inventory_guard_refused'
    return m.cause(error)


def finish_mv3_slot(slot,caught,primary):
    cleanup=[]
    for name in ('fd','parent_fd'):
        descriptor=getattr(slot,name);setattr(slot,name,None)
        if descriptor is not None:
            try:os.close(descriptor)
            except BaseException as error:cleanup.append(error)
    if cleanup:raise Mv3InventoryRetirement(caught,primary,cleanup)
    if caught:raise primary


def observe_mv3(review,context,digest,home):
    need(sys.platform=='darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0]==0, 'macos_with_disabled_core_dumps_required')
    p=context['module'];slot=Slot(home,context['case']['case32'],digest);caught=False;primary=None;summary=None
    try:
        with Budget()as budget:
            slot.begin_mv3(context);before=mv3_snapshot(context,budget)
            passive=p.observe_inner(context['inspection'],{**context['inputs'],'review_sha256':digest},p.Budget(review['valid_until']))
            after=mv3_snapshot(context,budget);need(before==after, 'stock_inventory_changed_during_passive_observation')
            need(passive['accepted_socket_before_auth']is True and passive['wallet']['cached_unlocked_covers_requested_atoms']is True, 'cached_principal_and_fee_coverage_unknown')
            result={'schema':2,'operation':'observe_mv3_stock_inventory','case32':context['case']['case32'],'case_export_sha256':review['case_export']['sha256'],
                    'source_sha256':review['source_sha256'],'review_sha256':digest,'observed_at':utc_now(),'stock_profile_node':review['stock']['profile_node'],
                    'database':after,'wallet':passive['wallet'],'accepted_socket_before_auth':True,'wallet_maintenance_requested':False,
                    'live_campaign_lease_verified':False,'financial_authority':False,'complete_wallet_inventory':False}
            slot.write('peer-b.receipt.json',result);slot.write('completion.json',result)
            summary={'ok':True,'mode':'observe','case32':result['case32'],'receipt_path':str(slot.path/'completion.json'),'receipt_sha256':slot.records['completion.json'],
                    'live_campaign_lease_verified':False,'financial_authority':False,'complete_wallet_inventory':False}
    except BaseException as error:caught=True;primary=error
    finish_mv3_slot(slot,caught,primary);return summary


def run(argv=None):
    global _MV3_CURRENT_DIAGNOSTIC
    class Parser(argparse.ArgumentParser):
        def error(self, _):
            raise Refusal('invalid_public_arguments')
    parser = Parser(description=__doc__)
    parser.add_argument('--review', required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--observe', action='store_true')
    parser.add_argument('--expect-review')
    args = parser.parse_args(argv)
    data = m.read_bytes(m.absolute(args.review), private=True)
    review = m.decode(data)
    need(canonical(review) == data, 'canonical_inventory_review_required')
    if args.observe:
        need(args.expect_review == sha(data), 'exact_inventory_review_required')
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    current=type(review)is dict and review.get('schema')==2;_MV3_CURRENT_DIAGNOSTIC=current
    context = mv3_context(review,sha(m.read_bytes(Path(__file__))),int(time.time())) if current else validate(review, home, int(time.time()))
    if not args.observe:
        return {'ok': True, 'mode': 'check', 'review_sha256': sha(data), 'auth_read': False, 'http_requested': False, 'live_sql_read': False, 'durable_state_changed': False, 'wallet_maintenance_requested': False, 'financial_authority': False}
    return observe_mv3(review,context,sha(data),home) if current else observe(review, context, sha(data), home)


if __name__ == '__main__':
    try:
        print(json.dumps(run(), sort_keys=True))
    except BaseException as error:
        if isinstance(error, SystemExit):
            raise
        detail={'primary':mv3_failure_cause(error.primary) if error.primary_caught else None,'retirement':[mv3_failure_cause(v)for v in error.cleanup]}if type(error)is Mv3InventoryRetirement else None
        print(json.dumps({'ok': False, 'cause': detail['primary']if detail and error.primary_caught else detail['retirement'][0]if detail else mv3_failure_cause(error)if _MV3_CURRENT_DIAGNOSTIC else m.cause(error), 'retirement':detail, 'uncertain_maintenance_must_not_be_retried': True, 'financial_authority': False, 'settlement_verified': False}, sort_keys=True))
        raise SystemExit(1)
