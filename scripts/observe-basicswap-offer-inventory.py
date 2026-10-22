#!/usr/bin/env python3
"""One independently reviewed inventory event for an unbid native Maker offer.

Default check reads retained public evidence only. Explicit observe requests one
stock WOW maintenance GET per peer, with irreversible event intents and no retry.
The running Maker must remain cooperative and withhold acceptance throughout.
No global process lock, complete custody, affordability or funding is claimed.
"""
import argparse
import ast
import importlib.util
import json
import os
from pathlib import Path
import pwd
import resource
import sqlite3
import subprocess
import sys
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent
INVENTORY_SHA = '76aba3141b3fdbb902b121c8b990b8e95ef32bb7c2f3310e91a7ba1af9f84f81'
HISTORY_SHA = 'c2d310239e3b14da305269b3ff385bc44528731645b48370b5fbaed530210d04'


def load(path, digest, name):
    import hashlib
    raw = path.read_bytes()
    if len(raw) > 65536 or hashlib.sha256(raw).hexdigest() != digest:
        raise SystemExit('reviewed offer inventory support changed')
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module


i = load(ROOT / 'observe-basicswap-wallet-inventory.py', INVENTORY_SHA, 'offer_inventory_support')
h = load(ROOT / 'verify-basicswap-completed-history.py', HISTORY_SHA, 'offer_inventory_history')
m, r = i.m, i.r
canonical, sha = i.canonical, i.sha
PUBLIC_CAUSES = set()
SUPPORT_CAUSES = {node.value for path in (ROOT / 'observe-basicswap-wallet-inventory.py', i.RETIRE_PATH, r.MAKER_PATH, i.LTC_PATH)
                  for node in ast.walk(ast.parse(path.read_bytes()))
                  if isinstance(node, ast.Constant) and isinstance(node.value, str)
                  and m.re.fullmatch(r'[a-z][a-z0-9_]{1,127}', node.value)}


def need(value, cause):
    PUBLIC_CAUSES.add(cause)
    m.need(value, cause)


def public_cause(error):
    if type(error) is m.Refusal:
        code = error.args[0] if len(error.args) == 1 else None
        return code if isinstance(code, str) and (code in PUBLIC_CAUSES or code in SUPPORT_CAUSES
            or m.re.fullmatch(r'sqlite_[0-9]{1,6}', code)) else 'offer_inventory_guard_refused'
    return h.public_cause(error) if type(error) is h.Refusal else m.cause(error)
PEERS, ASSETS = i.PEERS, i.ASSETS
uint, derived_rows, MAX_OUTPOINTS = i.uint, i.derived_rows, i.MAX_OUTPOINTS
DERIVED = i.DERIVED
READ_COLUMNS = {table: set(columns) for table, columns in i.PUBLIC_COLUMNS.items()}


def validate(review, home, now, fresh=True, baseline=None):
    m.exact(review, ('schema', 'operation', 'self_sha256', 'reviewed_at', 'valid_until', 'completed',
                     'successor', 'context', 'publication', 'native', 'identities', 'policy', 'operator', 'campaign_snapshot'))
    need(type(review['schema']) is int and review['schema'] == 1 and review['operation'] == 'observe_unbid_offer_inventory', 'offer_inventory_schema_required')
    need(sha(m.read_bytes(Path(__file__))) == review['self_sha256'], 'offer_inventory_source_changed')
    m.integer(review['reviewed_at'], 1, 2**53 - 1)
    m.integer(review['valid_until'], review['reviewed_at'] + 1, review['reviewed_at'] + 86400)
    if fresh:
        need(review['reviewed_at'] <= now < review['valid_until'], 'offer_inventory_review_expired')
    baseline = h.load_completed(review['completed'], review['successor'], home) if baseline is None else baseline
    need(baseline.refs == review['completed'] and baseline.successor == review['successor'], 'offer_inventory_baseline_changed')
    context, p = review['context'], baseline.profile
    m.exact(context, ('case_id', 'review_id', 'offer_id', 'bid_id', 'peer_offer_views', 'fee_rates'))
    need(all(context[key] == review['successor'][key] for key in ('case_id', 'review_id')) and context['bid_id'] is None
         and isinstance(context['offer_id'], str) and m.ID.fullmatch(context['offer_id']), 'unbid_current_offer_required')
    m.exact(context['peer_offer_views'], PEERS)
    for view in context['peer_offer_views'].values():
        m.exact(view, ('created_at', 'expire_at', 'amount_negotiable'))
        m.integer(view['created_at'], 1, 2**53 - 1)
        m.integer(view['expire_at'], view['created_at'] + 600, view['created_at'] + p['mandate']['offer_ttl_secs'])
        m.integer(view['amount_negotiable'], 0, 1)
        if fresh:
            need(now < view['expire_at'], 'offer_inventory_offer_expired')
    m.exact(context['fee_rates'], ('ltc', 'wow'))
    for coin in ('ltc', 'wow'):
        m.integer(context['fee_rates'][coin], 1, p['mandate']['max_' + coin + '_fee_rate'])
    need(context['fee_rates']['ltc'] == p['mandate']['selected_fee_rates']['ltc'], 'offer_inventory_ltc_rate_changed')
    publication = i.read_ref(review['publication'])
    need(publication.get('caseId') == context['case_id'] and publication.get('reviewId') == context['review_id']
         and publication.get('offerId') == context['offer_id'] and 'bidId' not in publication
         and publication.get('side') == 'maker' and publication.get('control') == 'authoring'
         and publication.get('give') == {'assetId': 'ltc', 'atoms': str(p['mandate']['ltc_atoms'])}
         and publication.get('receive') == {'assetId': 'wow', 'atoms': str(p['mandate']['wow_atoms'])}
         and publication.get('backend') == p['mandate']['backend_base_url']
         and publication.get('walletFingerprint') == p['walletFingerprint'], 'offer_inventory_publication_changed')
    m.exact(review['native'], ('process', 'identity', 'binary', 'metadata', 'author_executables', 'production_app_exclusion'))
    native = review['native']
    r.process(native['identity'])
    r.referenced(native['metadata'], private=False, maximum=256 * 1024 * 1024)
    launched = i.read_ref(native['process'])
    need(launched.get('pid') == native['identity']['pid'] and launched.get('case_id') == context['case_id']
         and launched.get('review_id') == context['review_id'] and launched.get('binary_sha256') == native['binary']['sha256']
         and launched.get('automatic_retry') is False and launched.get('engine_stopped') is False
         and i.timestamp(launched.get('at')) <= review['reviewed_at'], 'offer_inventory_native_launch_changed')
    need(native['binary'] == {'path': native['identity']['executable'], 'sha256': native['identity']['executable_sha256']}, 'offer_inventory_native_image_changed')
    r.referenced(native['binary'], private=False, maximum=256 * 1024 * 1024)
    need(isinstance(native['author_executables'], list) and 1 <= len(native['author_executables']) <= 4
         and native['binary'] in native['author_executables'], 'offer_inventory_authors_required')
    for ref in native['author_executables']:
        r.referenced(ref, private=False, maximum=256 * 1024 * 1024)
    r.production_exclusion(review)
    m.exact(review['identities'], PEERS)
    for peer, identity in review['identities'].items():
        m.exact(identity, ('wow_main_address_sha256', 'ltc_required_address_sha256s'))
        r.digest(identity['wow_main_address_sha256'])
        addresses = identity['ltc_required_address_sha256s']
        need(isinstance(addresses, list) and 1 <= len(addresses) <= 4 and len(set(addresses)) == len(addresses)
             and baseline.review['peers'][peer]['ltc_address_sha256'] in addresses, 'offer_inventory_deposit_scope_required')
        for address in addresses:
            r.digest(address)
    m.exact(review['operator'], ('exclusive_maintenance', 'native_acceptance_withheld', 'no_other_case_authoring', 'known_inventory_scope_only'))
    need(all(value is True for value in review['operator'].values()), 'offer_inventory_cooperative_exclusion_required')
    m.exact(review['policy'], ('max_wow_scan_lag', 'max_observation_span_seconds'))
    uint(review['policy']['max_wow_scan_lag'], 2)
    m.integer(review['policy']['max_observation_span_seconds'], 1, 90)
    case = {'case_id': context['case_id'], 'review_id': context['review_id'],
            **{coin + '_atoms': str(p['mandate'][coin + '_atoms']) for coin in ('ltc', 'wow')}}
    campaign = i.campaign_projection(i.read_ref(review['campaign_snapshot']), case)
    sources = baseline.original['sources']
    plan = i.read_ref({'path': sources['stock_plan_path'], 'sha256': sources['stock_plan_sha256']})
    return {'baseline': baseline, 'original': baseline.original, 'case': case, 'peers': baseline.review['peers'],
            'plan': plan, 'campaign': campaign, 'campaign_ref': review['campaign_snapshot']}


def native_guard(review, metadata, paths=None):
    expected = review['native']['identity']
    need(metadata == review['native']['metadata']['path'], 'qualified_native_metadata_path_required')
    r.referenced(review['native']['metadata'], private=False, maximum=256 * 1024 * 1024)
    raw = subprocess.run([metadata, str(expected['pid'])], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, env={'PATH': '/usr/bin:/bin'}, timeout=2)
    need(raw.returncode == 0 and len(raw.stdout) <= 8192, 'offer_native_metadata_unknown')
    actual = m.decode(raw.stdout)
    need(canonical(actual) == canonical({key: value for key, value in expected.items() if key != 'executable_sha256'}), 'offer_native_lifetime_changed')
    r.referenced(review['native']['binary'], private=False, maximum=256 * 1024 * 1024)
    paths = r.native_process_paths() if paths is None else paths
    excluded = r.production_exclusion(review)
    authors = {ref['path'] for ref in review['native']['author_executables']}
    seen = [path for path in paths if path in authors or Path(path).name in ('smirk-desktop', 'smirk-local-swap-enroll') and path != excluded]
    need(seen == [expected['executable']], 'only_reviewed_native_maker_may_run')


def project_database(connection, context, review, name, now):
    baseline = context['baseline']
    allowed = {table: set(columns) for table, columns in READ_COLUMNS.items()}
    for table, columns in baseline.archive.COLUMNS.items():
        allowed.setdefault(table, set()).update(columns)
    def authorizer(action, table, column, database, source):
        if action == sqlite3.SQLITE_READ:
            return sqlite3.SQLITE_OK if table in allowed and (column == '' or column in allowed[table]) else sqlite3.SQLITE_DENY
        if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_TRANSACTION): return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_FUNCTION and column == 'count': return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY
    connection.set_authorizer(authorizer)
    rows = h.support(baseline.archive, baseline.archive.public_rows, connection)
    proof = h.check_delta(baseline, name, 'new_offer_only', rows, review['context'], now=now)
    history_digest = sha(canonical(rows))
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
    public = {'derived': [{key: value for key, value in row.items() if key != 'script'} for row in derived], 'ltc_deposit': ltc_deposit, 'reserved': reserved, 'pending': pending, 'address_hashes': hashes, 'offer_ids': [review['context']['offer_id']], 'bid_id': None, 'identity_sha256': history_digest}
    return {'derived': derived, 'ltc_deposit': ltc_deposit, 'reserved': reserved, 'pending': pending, 'hashes': hashes, 'snapshot_sha256': sha(canonical(public)), 'history': proof, 'address_inventory_sha256': sha(canonical(public['derived']))}



def snapshot(context, review, name, budget):
    profile = Path(context['plan']['directory']) / name
    with i.readonly_database(profile, context['peers'][name]['profile_node'], budget) as connection:
        return project_database(connection, context, review, name, int(time.time()))


def summary(value, name, proof):
    need(isinstance(value, dict) and value.get('network') == 'mainnet', 'offer_inventory_mainnet_required')
    wanted = proof['historical_counts'] | {key: 0 for key in i.QUIET}
    wanted['num_network_offers'] = 1
    wanted['num_sent_active_offers'] = int(name == 'peer-a')
    wanted['num_sent_offers'] += int(name == 'peer-a')
    need(all(type(value.get(key)) is int and value[key] == count for key, count in wanted.items()), 'offer_inventory_current_work_changed')


def event_path(home, case_id, digest):
    r.digest(case_id); r.digest(digest)
    return home / 'Library/Application Support' / ('Smirk-stock-offer-inventory-' + case_id + '-' + digest)


class Slot(i.Slot):
    def __init__(self, home, case_id, digest):
        super().__init__(home, case_id, digest)
        self.path = event_path(home, case_id, digest)

    def begin(self, context):
        self.unused()
        self.parent_fd = os.open(self.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        os.mkdir(self.path.name, 0o700, dir_fd=self.parent_fd)
        os.fsync(self.parent_fd)
        self.fd = os.open(self.path.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=self.parent_fd)
        self.write('intent.json', event_intent(context['review'], self.digest))


def event_intent(review, digest):
    return {'schema': 1, 'case_id': review['context']['case_id'], 'review_id': review['context']['review_id'],
            'offer_id': review['context']['offer_id'], 'review_sha256': digest, 'operation': 'observe_unbid_offer_inventory',
            'maintenance': {peer: 'one_GET_json_wallets_WOW' for peer in PEERS},
            'campaign_snapshot': review['campaign_snapshot'], 'state': 'maintenance_may_occur_no_retry', 'financial_authority': False}


def bind_projection(value, context, review, name, asset, snap, start):
    row = value | {'peer': name, 'asset': asset, 'case_id': review['context']['case_id'],
        'review_id': review['context']['review_id'], 'offer_id': review['context']['offer_id'], 'bid_id': None,
        'profile_node': context['peers'][name]['profile_node'], 'database_snapshot_sha256': snap['snapshot_sha256'],
        'started_at': start, 'observed_at': i.utc_now()}
    if asset == 'LTC':
        row['pending_transactions'] = [{'txid': txid, 'confirmed_at': at} for txid, at in snap['pending']]
    return row


def collect(context, review, owners, requests, slot, budget, guard, take_snapshot=snapshot, electrum_factory=i.Electrum):
    before, receipts = {}, []
    for peer in PEERS:
        guard(); owners[peer].check()
        before[peer] = take_snapshot(context, review, peer, budget)
        summary(requests[peer]('/json'), peer, before[peer]['history'])
    # The event is consumed before any network balance query. Unknown freezes it.
    guard(); slot.begin(context)
    for peer in PEERS:
        start = i.utc_now()
        with electrum_factory(context['plan']['electrum'], budget, guard) as client:
            value = i.ltc_projection(client.request, before[peer])
        receipts.append(bind_projection(value, context, review, peer, 'LTC', before[peer], start))
    for peer in PEERS:
        guard(); owners[peer].check(); slot.arm(peer); guard()
        start = i.utc_now()
        value = i.wow_projection(requests[peer]('/json/wallets/WOW'), before[peer], review['policy']['max_wow_scan_lag'])
        after = take_snapshot(context, review, peer, budget)
        need(after['snapshot_sha256'] == before[peer]['snapshot_sha256'], 'offer_inventory_snapshot_changed')
        row = bind_projection(value, context, review, peer, 'WOW', after, start)
        slot.write(peer + '.receipt.json', row); receipts.append(row)
    for peer in PEERS:
        guard(); owners[peer].check()
        after = take_snapshot(context, review, peer, budget)
        need(after['snapshot_sha256'] == before[peer]['snapshot_sha256'], 'offer_inventory_snapshot_changed')
        summary(requests[peer]('/json'), peer, after['history'])
    guard()
    result = {'schema': 1, 'operation': 'observe_unbid_offer_inventory', 'source_sha256': review['self_sha256'],
              'event_review_sha256': slot.digest, 'context': review['context'], 'completed': review['completed'],
              'successor': review['successor'], 'observations': sorted(receipts, key=lambda row: (row['peer'], row['asset'])),
              'campaign_snapshot': context['campaign'], 'campaign_snapshot_sha256': review['campaign_snapshot']['sha256'],
              'stock_wow_maintenance_requested': True,
              **{key: False for key in ('financial_authority', 'settlement_verified', 'affordability_verified',
                 'successor_authorized', 'return_authorized', 'complete_wallet_inventory')}}
    need(all(i.timestamp(row['started_at']) <= i.timestamp(row['observed_at']) for row in receipts), 'offer_inventory_clock_reversed')
    times = [i.timestamp(row[key]) for row in receipts for key in ('started_at', 'observed_at')]
    need(review['reviewed_at'] <= min(times) <= max(times) <= min(time.time(), review['valid_until'])
         and max(times) - min(times) <= review['policy']['max_observation_span_seconds'], 'offer_inventory_time_bound')
    slot.write('completion.json', result)
    return result


def observe(review, context, digest, home):
    need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'macos_with_disabled_core_dumps_required')
    slot = Slot(home, review['context']['case_id'], digest)
    slot.unused()
    context['review'] = review
    try:
        with i.Budget() as budget:
            owners = {}
            def guard():
                budget.check(); slot.check()
                need(review['reviewed_at'] <= time.time() < review['valid_until'], 'offer_inventory_review_expired')
                for view in review['context']['peer_offer_views'].values():
                    need(time.time() < view['expire_at'], 'offer_inventory_offer_expired')
                # Recheck immutable archive, active public enrollment and exact sources.
                validate(review, home, int(time.time()))
                for path, digest in ((ROOT / 'observe-basicswap-wallet-inventory.py', INVENTORY_SHA),
                                     (ROOT / 'verify-basicswap-completed-history.py', HISTORY_SHA)):
                    need(sha(m.read_bytes(path)) == digest, 'offer_inventory_support_changed')
                if owners:
                    native_guard(review, owners['peer-a'].metadata)
                    for owner in owners.values():
                        owner.check()
                budget.check()
            def contact_guard():
                guard()
                # Check current work before credential borrow and every stock
                # request write. This remains cooperative, not an atomic lock.
                for peer in PEERS:
                    snapshot(context, review, peer, budget)
                for owner in owners.values():
                    owner.check()
                budget.check()
            guard()
            owners, requests = i.prepare_runtime(context, review, budget, contact_guard)
            guard()
            result = collect(context, review, owners, requests, slot, budget, guard)
            return {'ok': True, 'mode': 'observe', 'case_id': review['context']['case_id'], 'review_sha256': digest,
                    'receipt_path': str(slot.path / 'completion.json'), 'receipt_sha256': slot.records['completion.json'],
                    'financial_authority': False, 'stock_wow_maintenance_requested': True}
    finally:
        slot.close()


def retained(refs, taker_review, baseline, home, now):
    """Validate an event receipt without probes, replay or maintenance."""
    values = {}
    for key in ('review', 'intent', 'completion'):
        raw = r.referenced(refs[key]); values[key] = m.decode(raw)
        need(canonical(values[key]) == raw, 'canonical_event_record_required')
    review, intent, result = [values[key] for key in ('review', 'intent', 'completion')]
    need(review['self_sha256'] == refs['source']['sha256'], 'event_producer_source_changed')
    checked = validate(review, home, now, fresh=False, baseline=baseline)
    need(all(review[key] == taker_review[key] for key in ('completed', 'successor', 'context', 'publication')),
         'event_consumer_current_scope_changed')
    slot = event_path(home, review['context']['case_id'], refs['review']['sha256'])
    r.directory(slot)
    need(r.names(slot, 8) == {'intent.json', 'peer-a.intent.json', 'peer-b.intent.json',
                            'peer-a.receipt.json', 'peer-b.receipt.json', 'completion.json'}
         and refs['intent']['path'] == str(slot / 'intent.json')
         and refs['completion']['path'] == str(slot / 'completion.json'), 'fixed_offer_inventory_slot_required')
    need(canonical(intent) == canonical(event_intent(review, refs['review']['sha256'])), 'event_intent_changed')
    m.exact(result, ('schema', 'operation', 'source_sha256', 'event_review_sha256', 'context', 'completed', 'successor',
                    'observations', 'campaign_snapshot', 'campaign_snapshot_sha256', 'stock_wow_maintenance_requested',
                    'financial_authority', 'settlement_verified', 'affordability_verified', 'successor_authorized',
                    'return_authorized', 'complete_wallet_inventory'))
    need(type(result['schema']) is int and result['schema'] == 1
         and result['operation'] == 'observe_unbid_offer_inventory'
         and result['source_sha256'] == refs['source']['sha256']
         and result['event_review_sha256'] == refs['review']['sha256']
         and all(canonical(result[key]) == canonical(review[key]) for key in ('context', 'completed', 'successor'))
         and result['campaign_snapshot_sha256'] == review['campaign_snapshot']['sha256']
         and canonical(result['campaign_snapshot']) == canonical(checked['campaign'])
         and result['stock_wow_maintenance_requested'] is True, 'event_completion_changed')
    for key in ('financial_authority', 'settlement_verified', 'affordability_verified', 'successor_authorized',
                'return_authorized', 'complete_wallet_inventory'):
        need(result[key] is False, 'event_authority_claim_refused')
    return review, result, slot, {key: review['context'][key] for key in ('case_id', 'review_id', 'offer_id', 'bid_id')}


def run(argv=None):
    class Parser(argparse.ArgumentParser):
        def error(self, _):
            need(False, 'invalid_public_arguments')
    parser = Parser(description=__doc__)
    parser.add_argument('--review', required=True)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--check', action='store_true'); modes.add_argument('--observe', action='store_true')
    parser.add_argument('--expect-review')
    args = parser.parse_args(argv)
    raw = m.read_bytes(m.absolute(args.review), private=True)
    review = m.decode(raw)
    need(canonical(review) == raw, 'canonical_offer_inventory_review_required')
    if args.observe:
        need(args.expect_review == sha(raw), 'exact_offer_inventory_review_required')
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    context = validate(review, home, int(time.time()))
    if not args.observe:
        return {'ok': True, 'mode': 'check', 'review_sha256': sha(raw), 'auth_read': False,
                'network_requested': False, 'database_read': False, 'durable_state_changed': False}
    return observe(review, context, sha(raw), home)


if __name__ == '__main__':
    try:
        print(json.dumps(run(), sort_keys=True))
    except BaseException as error:
        if isinstance(error, SystemExit): raise
        print(json.dumps({'ok': False, 'cause': public_cause(error)}))
        raise SystemExit(1)
