#!/usr/bin/env python3
"""One reviewed LTC-for-WOW stock taker, default offline check.

No service, wallet maintenance, native custody, retry or generic RPC interface.
The original maker/archive source stays pinned. Acknowledgement is not receipt
by the maker, acceptance, chain confirmation or reconciled settlement.
"""
import argparse
import ast
import base64
import copy
from datetime import datetime
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import pwd
import resource
import signal
import stat
import sys
import time

sys.dont_write_bytecode = True
MAKER_PATH = Path(__file__).resolve().with_name('control-basicswap-stock-maker.py')
MAKER_SHA = '1e4d3a133421ed110377804dfeb7a8816d7e7dfdfb271055c9e26252c6b6735d'
HISTORY_PATH = Path(__file__).resolve().with_name('verify-basicswap-completed-history.py')
HISTORY_SHA = 'c2d310239e3b14da305269b3ff385bc44528731645b48370b5fbaed530210d04'
PENDING_OBSERVER_SHA = '9738a795a97ad6339e33b2d369c32f8f8e76f6114e7f1d2f1e161d8bc183ddfe'
EVENT_PATH = Path(__file__).resolve().with_name('observe-basicswap-offer-inventory.py')
EVENT_SHA = '06b6cd345d73f11fa9b128dc508db2b95c1b11d102fe00f8fe9b7a9683e69ccd'
QUIET_HISTORY_PATH = Path(__file__).resolve().with_name('verify-basicswap-case-history.py')
QUIET_HISTORY_SHA = '0caaac0c8661d2d25cd4a91a0fb4a5e18da4f868b26a9bbd23a0c4414259a5f0'
QUIET_PATH = Path(__file__).resolve().with_name('observe-basicswap-quiet-inventory.py')
QUIET_SHA = '963d151795a3fc5b03261443a569906bcaae268335be002f53e4e155472f4e95'
INVENTORY_SHA = '76aba3141b3fdbb902b121c8b990b8e95ef32bb7c2f3310e91a7ba1af9f84f81'
_source = MAKER_PATH.read_bytes()
if hashlib.sha256(_source).hexdigest() != MAKER_SHA:
    raise SystemExit('reviewed maker support source changed')
_spec = importlib.util.spec_from_file_location('stock_taker_maker_support', MAKER_PATH)
m = importlib.util.module_from_spec(_spec)
exec(compile(_source, str(MAKER_PATH), 'exec'), m.__dict__)
Refusal = m.Refusal
PEERS = ('peer-a', 'peer-b')
PUBLIC_CAUSES = {'stock_taker_slot_already_exists', 'stock_post_deadline', 'invalid_public_arguments'}
_HISTORY = None
# Only literal public guard codes from the exact pinned source may cross the
# adapter boundary. Arbitrary upstream exception text is never reflected.
MAKER_CAUSES = {node.value for node in ast.walk(ast.parse(_source))
                if isinstance(node, ast.Constant) and isinstance(node.value, str)
                and m.re.fullmatch(r'[a-z][a-z0-9_]{1,127}', node.value)}


def need(value, code):
    PUBLIC_CAUSES.add(code)
    m.need(value, code)


def public_cause(error, history=None):
    history = history if history is not None else _HISTORY
    if type(error) is Refusal:
        code = error.args[0] if len(error.args) == 1 else None
        if isinstance(code, str) and (code in PUBLIC_CAUSES or code in MAKER_CAUSES
                                     or m.re.fullmatch(r'stock_http_status_[1-5][0-9]{2}', code)):
            return code
        return 'stock_taker_guard_refused'
    if history is not None and type(error) is history.Refusal:
        return history.public_cause(error)
    return m.cause(error)


def reference(value):
    m.exact(value, ('path', 'sha256'))
    m.absolute(value['path'])
    need(isinstance(value['sha256'], str) and m.HEX.fullmatch(value['sha256']), 'public_reference_digest_required')


def referenced(value, private=True):
    reference(value)
    raw = m.read_bytes(Path(value['path']), private=private)
    need(m.sha(raw) == value['sha256'], 'reviewed_public_reference_changed')
    return raw


def validate(review, now=None):
    now = int(time.time()) if now is None else now
    m.exact(review, ('schema', 'operation', 'self_sha256', 'history_sha256', 'reviewed_at', 'valid_until',
                     'completed', 'successor', 'context', 'publication', 'budget', 'inventory')
             + (('history',) if 'history' in review else ()))
    need(type(review['schema']) is int and review['schema'] == 1
         and review['operation'] == 'take_ltc_for_wow_once', 'fixed_stock_taker_review_required')
    for key in ('self_sha256', 'history_sha256'):
        need(isinstance(review[key], str) and m.HEX.fullmatch(review[key]), 'source_digest_required')
    m.integer(review['reviewed_at'], 1, now)
    m.integer(review['valid_until'], now + 1, review['reviewed_at'] + 86400)
    m.exact(review['successor'], ('case_id', 'review_id', 'native_peer', 'root_node', 'profile', 'enrollment_intent', 'enrollment_receipt'))
    m.exact(review['completed'], ('source', 'review', 'intent', 'completion'))
    for ref in review['completed'].values():
        reference(ref)
    for key in ('case_id', 'review_id'):
        value = review['successor'].get(key)
        need(isinstance(value, str) and m.HEX.fullmatch(value) and value != '0' * 64, 'exact_successor_case_required')
    context = review['context']
    m.exact(context, ('case_id', 'review_id', 'offer_id', 'bid_id', 'peer_offer_views', 'fee_rates'))
    need(all(context[key] == review['successor'][key] for key in ('case_id', 'review_id'))
         and isinstance(context['offer_id'], str) and m.ID.fullmatch(context['offer_id'])
         and context['offer_id'] != '0' * 56 and context['bid_id'] is None, 'exact_unbid_offer_required')
    m.exact(context['peer_offer_views'], PEERS)
    for view in context['peer_offer_views'].values():
        m.exact(view, ('created_at', 'expire_at', 'amount_negotiable'))
        m.integer(view['created_at'], 1, now + 600)
        m.integer(view['expire_at'], now + 1, 2**53 - 1)
        m.integer(view['amount_negotiable'], 0, 1)
    m.exact(context['fee_rates'], ('ltc', 'wow'))
    for value in context['fee_rates'].values():
        m.integer(value, 1, 2**63 - 1)
    reference(review['publication'])
    inventory_keys = ('source', 'review', 'intent', 'completion', 'max_age_seconds')
    m.exact(review['inventory'], inventory_keys + (('pending_reconciliation',) if 'pending_reconciliation' in review['inventory'] else ()))
    if 'history' in review:
        need(QUIET_SHA != '0' * 64 and review['inventory']['source'].get('sha256') == QUIET_SHA
             and review['history'].get('completed') == review['completed'], 'quiet_history_inventory_scope_required')
    if review['inventory']['source'].get('sha256') == QUIET_SHA:
        need('history' in review, 'explicit_quiet_history_required')
    if review['inventory']['source'].get('sha256') in (EVENT_SHA, QUIET_SHA):
        need('pending_reconciliation' not in review['inventory'], 'event_owns_pending_projection')
    if 'pending_reconciliation' in review['inventory']:
        m.exact(review['inventory']['pending_reconciliation'], ('source', 'observation'))
        for ref in review['inventory']['pending_reconciliation'].values():
            reference(ref)
    for key in ('source', 'review', 'intent', 'completion'):
        reference(review['inventory'][key])
    m.integer(review['inventory']['max_age_seconds'], 1, 3600)
    m.exact(review['budget'], ('allocation', 'ltc_fee_reserve_atoms', 'wow_fee_reserve_atoms'))
    reference(review['budget']['allocation'])
    for coin in ('ltc', 'wow'):
        m.amount(review['budget'][coin + '_fee_reserve_atoms'])
    return review


def check_sources(review):
    need(m.sha(m.read_bytes(Path(__file__))) == review['self_sha256'], 'stock_taker_source_changed')
    need(m.sha(m.read_bytes(MAKER_PATH)) == MAKER_SHA, 'fixed_maker_support_changed')
    path, digest = (QUIET_HISTORY_PATH, QUIET_HISTORY_SHA) if 'history' in review else (HISTORY_PATH, HISTORY_SHA)
    need(digest != '0' * 64 and review['history_sha256'] == digest, 'qualified_history_source_required')
    need(m.sha(m.read_bytes(path)) == digest, 'completed_history_source_changed')
    qualified_inventory_source(review['inventory']['source'])


def load_inputs(review, home):
    check_sources(review)
    global _HISTORY
    h = m.load_module('stock_taker_completed_history', str(QUIET_HISTORY_PATH if 'history' in review else HISTORY_PATH))
    _HISTORY = h
    baseline = (h.load_successor_history(review['history'], review['successor'], home) if 'history' in review
                else h.load_completed(review['completed'], review['successor'], home))
    p = baseline.profile
    mandate, admission = p['mandate'], p['admission']
    need(mandate['side'] == 'Maker' and mandate['direction'] == 'LtcForWow', 'native_maker_role_required')
    need(review['valid_until'] <= min(mandate['valid_until'], admission['valid_until']), 'stock_taker_expiry_exceeds_native_admission')
    for coin in ('ltc', 'wow'):
        m.integer(mandate[coin + '_atoms'], 1, 2**63 - 1)
        m.amount(p['exposure'][coin])
        need(mandate[coin + '_atoms'] + int(review['budget'][coin + '_fee_reserve_atoms']) <= int(p['exposure'][coin]), 'principal_and_fee_reserve_exceed_case_exposure')
    expected_flags = ('fundedReadinessReviewed', 'boundedDedicatedWalletFunding', 'recoveryBackupsVerified',
                      'continuousEngineSupervision', 'exactProcessSourceAndListener', 'peerNetworkAndProtocol')
    m.exact(p['reviewed'], expected_flags)
    need(all(value is True for value in p['reviewed'].values()), 'native_review_assertions_required')
    publication = m.decode(referenced(review['publication']))
    need(isinstance(publication, dict)
         and publication.get('caseId') == review['successor']['case_id']
         and publication.get('reviewId') == review['successor']['review_id']
         and publication.get('offerId') == review['context']['offer_id']
         and 'bidId' not in publication and publication.get('side') == 'maker'
         and publication.get('control') == 'authoring' and publication.get('network') == 'mainnet'
         and publication.get('backend') == mandate['backend_base_url']
         and publication.get('walletFingerprint') == p['walletFingerprint']
         and publication.get('peerAddress') == mandate['peer_messaging_address']
         and publication.get('give') == {'assetId': 'ltc', 'atoms': str(mandate['ltc_atoms'])}
         and publication.get('receive') == {'assetId': 'wow', 'atoms': str(mandate['wow_atoms'])}
         and publication.get('exposure') == p['exposure']
         and publication.get('feeRateLimits') == {coin: str(mandate['max_' + coin + '_fee_rate']) for coin in ('ltc', 'wow')}
         and publication.get('selectedFeeRates') == {coin: str(mandate['selected_fee_rates'][coin]) for coin in ('ltc', 'wow')}
         and type(publication.get('validUntil')) is int and publication['validUntil'] == mandate['valid_until']
         and type(publication.get('admissionValidUntil')) is int and publication['admissionValidUntil'] == admission['valid_until'], 'native_publication_acknowledgement_changed')
    # An opaque reviewed allocation reference is not an independent ledger proof.
    referenced(review['budget']['allocation'])
    inventory_check(review, baseline, home)
    return h, baseline


def nonnegative_atoms(value):
    need(isinstance(value, str) and m.re.fullmatch(r'0|[1-9][0-9]{0,19}', value) is not None, 'inventory_atomic_amount_required')
    return m.integer(int(value), 0, 2**64 - 1)


def inventory_time(value):
    need(isinstance(value, str) and len(value) <= 40, 'inventory_utc_timestamp_required')
    try:
        stamp = datetime.fromisoformat(value)
        need(stamp.tzinfo is not None and stamp.utcoffset().total_seconds() == 0, 'inventory_utc_timestamp_required')
        return stamp.timestamp()
    except (ValueError, TypeError, OverflowError):
        need(False, 'inventory_utc_timestamp_invalid')


def current_peers(baseline):
    return baseline.current_peers if hasattr(baseline, 'current_peers') else baseline.review['peers']


def qualified_inventory_source(ref):
    if ref['sha256'] == QUIET_SHA and QUIET_SHA != '0' * 64:
        need(Path(ref['path']) == QUIET_PATH, 'fixed_quiet_inventory_source_required')
        referenced(ref, private=False)
        return
    event = ref['sha256'] == EVENT_SHA
    need(Path(ref['path']).name == ('observe-basicswap-offer-inventory.py' if event else 'observe-basicswap-wallet-inventory.py')
         and ref['sha256'] in (INVENTORY_SHA, EVENT_SHA), 'qualified_inventory_source_required')
    referenced(ref, private=False)
    if event:
        need(Path(ref['path']) == EVENT_PATH, 'fixed_event_source_required')


def quiet_module(ref):
    qualified_inventory_source(ref)
    need(ref['sha256'] == QUIET_SHA and QUIET_SHA != '0' * 64, 'qualified_quiet_inventory_required')
    return m.load_module('stock_taker_quiet_inventory', str(QUIET_PATH))


def event_module(ref):
    qualified_inventory_source(ref)
    need(ref['sha256'] == EVENT_SHA, 'qualified_offer_event_required')
    return m.load_module('stock_taker_offer_inventory', str(EVENT_PATH))


def event_support(module, function, *args, **kwargs):
    try:
        return function(*args, **kwargs)
    except Exception as error:
        code = module.public_cause(error)
        need(isinstance(code, str) and m.re.fullmatch(r'[a-z][a-z0-9_]{1,127}', code), 'event_safe_cause_required')
        need(False, code)


def reconciled_pending_available(refs, baseline, row, now):
    """Reconcile one historical confirmed tx, never rewrite inventory or DB state.

    This exception is limited to the completed A redemption / B lock. Fresh
    derived-wallet UTXOs must still contain exactly that confirmed transaction.
    It preserves the producer's cache, server and in-memory reservation limits.
    """
    evidence = refs.get('pending_reconciliation')
    need(isinstance(evidence, dict), 'explicit_pending_reconciliation_required')
    m.exact(evidence, ('source', 'observation'))
    need(evidence['source'].get('sha256') == PENDING_OBSERVER_SHA, 'qualified_pending_observer_required')
    referenced(evidence['source'], private=False)
    observation = m.decode(referenced(evidence['observation']))
    m.exact(observation, ('schema', 'ok', 'at', 'mode', 'source_sha256', 'inventory_completion',
                          'observations', 'financial_authority', 'availability_reconciled',
                          'pending_marked_confirmed', 'automatic_retry'))
    need(type(observation['schema']) is int and observation['schema'] == 1
         and observation['ok'] is True and observation['mode'] == 'observe'
         and observation['source_sha256'] == PENDING_OBSERVER_SHA
         and observation['inventory_completion'] == refs['completion'], 'pending_observation_inventory_changed')
    need(all(observation[key] is False for key in ('financial_authority', 'availability_reconciled',
         'pending_marked_confirmed', 'automatic_retry')), 'pending_observation_authority_claim')
    need(inventory_time(row['observed_at']) <= inventory_time(observation['at']) <= now,
         'pending_observation_time_changed')
    peers = observation['observations']
    need(isinstance(peers, list) and len(peers) == 2 and all(isinstance(p, dict) for p in peers)
         and {p.get('peer') for p in peers} == set(PEERS), 'pending_observation_pairs_required')
    pending = next(p for p in peers if p['peer'] == row['peer'])
    m.exact(pending, ('peer', 'pending', 'database_snapshot_sha256'))
    need(pending['database_snapshot_sha256'] == row['database_snapshot_sha256'], 'pending_inventory_snapshot_changed')
    return completed_pending_available(pending['pending'], baseline, row)


def completed_pending_available(entries, baseline, row):
    need(type(row.get('pending_local_transaction_count')) is int and row['pending_local_transaction_count'] == 1
         and row.get('known_locally_unreserved_confirmed_atoms') is None
         and isinstance(entries, list) and len(entries) == 1, 'sole_unknown_pending_transaction_required')
    m.exact(entries[0], ('txid', 'confirmed_at'))
    need(entries[0]['confirmed_at'] is None or type(entries[0]['confirmed_at']) is int
         and entries[0]['confirmed_at'] == 0, 'pending_cache_state_changed')
    # load_completed already verifies this original source/receipt and settlement.
    proof_ref = baseline.review['evidence']['ltc']['receipt']
    proof = m.decode(referenced(proof_ref))
    old = baseline.original['case']
    need(proof.get('case_id') == old['case_id'] and proof.get('review_id') == old['review_id']
         and proof.get('offer_id') == baseline.review['offer_id'] and proof.get('bid_id') == baseline.review['bid_id']
         and proof.get('source_sha256') == baseline.review['evidence']['ltc']['source']['sha256']
         and proof.get('accepted_owner_checked') is True and proof.get('financial_authority') is False
         and inventory_time(proof.get('observed_at')) <= inventory_time(row['started_at']), 'archived_pending_proof_scope_changed')
    kind, key = ('XMR_SWAP_A_LOCK_SPEND', 'a_lock_spend_tx_id') if row['peer'] == 'peer-a' else ('XMR_SWAP_A_LOCK', 'a_lock_tx_id')
    swaps = baseline.review['history'][row['peer']]['xmr_swaps']
    need(len(swaps) == 1 and swaps[0]['bid_id'] == baseline.review['bid_id'], 'completed_pending_swap_required')
    txs = [tx for tx in proof.get('ltc', []) if tx.get('type') == kind]
    need(len(txs) == 1 and entries[0]['txid'] == swaps[0][key] == txs[0].get('txid'), 'pending_transaction_not_completed_role')
    tx, inc = txs[0], txs[0].get('inclusion', {})
    need(inc.get('status') == 'merkle_and_scrypt_pow_verified', 'pending_confirmed_inclusion_required')
    height = m.integer(inc.get('height'), 1, 2**53 - 1)
    m.integer(inc.get('confirmations_from_reviewed_server_tip'), baseline.review['policy']['ltc_confirmations'], 2**53 - 1)
    utxos = row.get('utxos')
    need(isinstance(utxos, list) and 0 < len(utxos) <= 64, 'pending_fresh_unspent_outputs_required')
    seen, amount = set(), 0
    for output in utxos:
        need(isinstance(output, dict) and output.get('txid') == tx['txid']
             and type(output.get('height')) is int and output['height'] == height,
             'pending_fresh_output_inclusion_changed')
        index = m.integer(output.get('vout'), 0, 2**32 - 1)
        need(index not in seen, 'pending_duplicate_unspent_output')
        seen.add(index)
        amount += nonnegative_atoms(output.get('value_atoms'))
        indexes = tx.get('destination_match_output_indexes') if row['peer'] == 'peer-a' else tx.get('trade_amount_output_indexes')
        need(isinstance(indexes, list) and (index in indexes if row['peer'] == 'peer-a' else index not in indexes), 'pending_output_role_changed')
    total = nonnegative_atoms(row.get('confirmed_atoms'))
    expected = nonnegative_atoms(tx.get('destination_received_atoms')) if row['peer'] == 'peer-a' else nonnegative_atoms(tx.get('output_total_atoms')) - nonnegative_atoms(tx.get('bound_lock_output_atoms'))
    need(amount == total == expected, 'pending_confirmed_output_sum_changed')
    reserved = nonnegative_atoms(row.get('locally_reserved_atoms'))
    need(reserved <= total, 'pending_reservations_exceed_confirmed')
    return total - reserved


def legacy_inventory_records(review, baseline, home, now):
    """Retained scoped observations only, no wallet GET or new collection."""
    refs = review['inventory']
    m.integer(refs['max_age_seconds'], 1, 3600)
    qualified_inventory_source(refs['source'])
    values = {}
    for key in ('review', 'intent', 'completion'):
        raw = referenced(refs[key])
        values[key] = m.decode(raw)
        need(m.canonical(values[key]) == raw, 'canonical_inventory_record_required')
    iv, intent, result = [values[key] for key in ('review', 'intent', 'completion')]
    m.exact(iv, ('schema', 'operation', 'self_sha256', 'reviewed_at', 'valid_until', 'original_publication', 'native', 'campaign_snapshot', 'offer_id', 'bid_id', 'identities', 'policy', 'operator'))
    need(type(iv['schema']) is int and iv['schema'] == 1 and iv['operation'] == 'observe_known_wallet_inventory'
         and iv['self_sha256'] == INVENTORY_SHA and iv['original_publication'] == baseline.review['original']['publication_review'], 'inventory_original_source_or_case_changed')
    m.integer(iv['reviewed_at'], 1, int(now))
    m.integer(iv['valid_until'], iv['reviewed_at'] + 1, iv['reviewed_at'] + 86400)
    m.exact(iv['policy'], ('max_wow_scan_lag', 'max_observation_span_seconds'))
    m.integer(iv['policy']['max_wow_scan_lag'], 0, 2)
    span = m.integer(iv['policy']['max_observation_span_seconds'], 1, 90)
    old = baseline.original['case']
    need(iv['offer_id'] == baseline.review['offer_id'] and iv['bid_id'] == baseline.review['bid_id'], 'inventory_completed_identifiers_changed')
    reference(iv['campaign_snapshot'])
    referenced(iv['campaign_snapshot'])
    slot = home / 'Library/Application Support' / ('Smirk-stock-wallet-inventory-' + old['case_id'])
    baseline.archive.r.directory(slot)
    names = {'intent.json', 'peer-a.intent.json', 'peer-b.intent.json', 'peer-a.receipt.json', 'peer-b.receipt.json', 'completion.json'}
    need(set(os.listdir(slot)) == names and refs['intent']['path'] == str(slot / 'intent.json')
         and refs['completion']['path'] == str(slot / 'completion.json'), 'fixed_completed_inventory_slot_required')
    need(intent == {'schema': 1, 'case_id': old['case_id'], 'review_sha256': refs['review']['sha256'],
         'operation': 'observe_known_wallet_inventory', 'maintenance': {peer: 'one_GET_json_wallets_WOW' for peer in PEERS},
         'campaign_snapshot': iv['campaign_snapshot'], 'state': 'maintenance_may_occur_no_retry', 'financial_authority': False}
         and type(intent['schema']) is int and intent['financial_authority'] is False, 'inventory_intent_review_link_changed')
    m.exact(result, ('schema', 'case_id', 'review_id', 'offer_id', 'bid_id', 'source_sha256', 'observations', 'campaign_snapshot', 'campaign_snapshot_sha256', 'stock_wow_maintenance_requested', 'financial_authority', 'settlement_verified', 'affordability_verified', 'successor_authorized', 'return_authorized', 'complete_wallet_inventory'))
    need(type(result['schema']) is int and result['schema'] == 1 and result['case_id'] == old['case_id']
         and result['review_id'] == old['review_id'] and result['offer_id'] == iv['offer_id'] and result['bid_id'] == iv['bid_id']
         and result['source_sha256'] == INVENTORY_SHA and result['campaign_snapshot_sha256'] == iv['campaign_snapshot']['sha256']
         and result['stock_wow_maintenance_requested'] is True, 'inventory_completion_binding_changed')
    for flag in ('financial_authority', 'settlement_verified', 'affordability_verified', 'successor_authorized', 'return_authorized', 'complete_wallet_inventory'):
        need(result[flag] is False, 'inventory_authority_claim_refused')
    m.exact(iv['operator'], ('native_launches_stopped', 'exclusive_maintenance', 'known_inventory_scope_only'))
    need(all(value is True for value in iv['operator'].values()), 'inventory_operator_scope_changed')
    m.exact(iv['identities'], PEERS)
    scope = {'case_id': old['case_id'], 'review_id': old['review_id'], 'offer_id': iv['offer_id'], 'bid_id': iv['bid_id']}
    return iv, result, slot, scope


def inventory_check(review, baseline, home, now=None):
    """Retained observations only. New events never adopt old completion data."""
    fixed_time = now is not None
    now = time.time() if now is None else now
    refs = review['inventory']
    m.integer(refs['max_age_seconds'], 1, 3600)
    quiet = refs['source']['sha256'] == QUIET_SHA and QUIET_SHA != '0' * 64
    event = quiet or refs['source']['sha256'] == EVENT_SHA
    if event:
        need('pending_reconciliation' not in refs, 'event_owns_pending_projection')
        ev = quiet_module(refs['source']) if quiet else event_module(refs['source'])
        iv, result, slot, scope = event_support(ev, ev.retained, refs, review, baseline, home, now)
    else:
        iv, result, slot, scope = legacy_inventory_records(review, baseline, home, now)
    span = m.integer(iv['policy']['max_observation_span_seconds'], 1, 90)
    observations = result['observations']
    need(isinstance(observations, list) and len(observations) == 4, 'four_fresh_inventory_pairs_required')
    seen, times, totals, giving = set(), [], {'ltc': 0, 'wow': 0}, {}
    reconciled = {}
    for row in observations:
        need(isinstance(row, dict), 'inventory_row_required')
        peer, asset = row.get('peer'), row.get('asset')
        pair = peer, asset
        need(peer in PEERS and asset in ('LTC', 'WOW') and pair not in seen, 'unique_inventory_pairs_required')
        seen.add(pair)
        need(all(row.get(key) == scope[key] for key in scope)
             and row.get('profile_node') == current_peers(baseline)[peer]['profile_node']
             and row.get('financial_authority') is False and row.get('complete_wallet_inventory') is False, 'inventory_row_scope_changed')
        need(isinstance(row.get('database_snapshot_sha256'), str) and m.HEX.fullmatch(row['database_snapshot_sha256']), 'inventory_database_projection_required')
        start, end = inventory_time(row.get('started_at')), inventory_time(row.get('observed_at'))
        need(iv['reviewed_at'] <= start <= end <= min(now, iv['valid_until']) and now - start <= refs['max_age_seconds'], 'inventory_observation_not_fresh')
        times.extend((start, end))
        identity = iv['identities'][peer]
        m.exact(identity, ('wow_main_address_sha256', 'ltc_required_address_sha256s'))
        if asset == 'LTC':
            d = row.get('deposit')
            need(isinstance(d, dict) and d.get('source_kind') == 'derived_wallet_address_external_index_zero'
                 and type(d.get('coin_type')) is int and d['coin_type'] == 3 and type(d.get('derivation_index')) is int
                 and d['derivation_index'] == 0 and d.get('is_internal') is False
                 and d.get('address_sha256') == current_peers(baseline)[peer]['ltc_address_sha256']
                 and isinstance(identity['ltc_required_address_sha256s'], list)
                 and d['address_sha256'] in identity['ltc_required_address_sha256s'], 'inventory_ltc_deposit_changed')
            need(row.get('source_kind') == 'derived_public_sql_and_pinned_electrum' and row.get('unconfirmed_delta_atoms') == '0'
                 and type(row.get('unresolved_local_reservation_count')) is int and row['unresolved_local_reservation_count'] == 0, 'inventory_ltc_pending_or_unresolved')
            total = nonnegative_atoms(row.get('confirmed_atoms'))
            count = row.get('pending_local_transaction_count')
            need(type(count) is int and count >= 0, 'inventory_pending_count_required')
            if count:
                available = completed_pending_available(row.get('pending_transactions'), baseline, row) if event else reconciled_pending_available(refs, baseline, row, now)
                reconciled[peer] = str(available)
            else:
                if event:
                    need(row.get('pending_transactions') == [], 'event_pending_projection_changed')
                available = nonnegative_atoms(row.get('known_locally_unreserved_confirmed_atoms'))
            need(available + nonnegative_atoms(row.get('locally_reserved_atoms')) == total, 'inventory_ltc_reservation_sum_changed')
            utxos = row.get('utxos')
            need(isinstance(utxos, list) and len(utxos) <= 64 and all(isinstance(u, dict) and type(u.get('height')) is int and u['height'] > 0 for u in utxos), 'inventory_ltc_unconfirmed_outpoint')
        else:
            need(row.get('source_kind') == 'stock_owned_main_wallet_update_assertion'
                 and row.get('main_address_sha256') == identity['wow_main_address_sha256']
                 and isinstance(identity['wow_main_address_sha256'], str) and m.HEX.fullmatch(identity['wow_main_address_sha256'])
                 and row.get('deposit_address_sha256') == current_peers(baseline)[peer]['wow_address_sha256']
                 and type(row.get('account_index')) is int and row['account_index'] == 0, 'inventory_wow_identity_changed')
            need(row.get('daemon_bootstrap_reported') is False and row.get('expected_seed_reported') is True
                 and row.get('wallet_update_requested') is True and row.get('current_primary_independently_checked') is False, 'inventory_wow_assertions_changed')
            available = nonnegative_atoms(row.get('unlocked_atoms'))
            total = nonnegative_atoms(row.get('reported_total_atoms'))
            need(available + nonnegative_atoms(row.get('locked_or_unavailable_atoms')) == total, 'inventory_wow_gross_sum_changed')
            for leaf, expected in ((peer + '.intent.json', {'schema': 1, 'review_sha256': refs['review']['sha256'], 'peer': peer, 'path': '/json/wallets/WOW', 'state': 'maintenance_may_occur_no_retry'}), (peer + '.receipt.json', row)):
                need(m.read_bytes(slot / leaf, private=True) == m.canonical(expected), 'inventory_peer_receipt_link_changed')
        totals[asset.lower()] += total
        giving[pair] = available
    need(max(times) - min(times) <= span, 'inventory_observation_span_changed')
    mandate = baseline.profile['mandate']
    need(all(totals[coin] <= int(baseline.profile['exposure'][coin]) for coin in totals), 'observed_capital_exceeds_case_exposure')
    need(giving[('peer-a', 'LTC')] >= mandate['ltc_atoms'] + int(review['budget']['ltc_fee_reserve_atoms'])
         and giving[('peer-b', 'WOW')] >= mandate['wow_atoms'] + int(review['budget']['wow_fee_reserve_atoms']), 'giving_inventory_principal_and_fee_unavailable')
    expires = min(times) + refs['max_age_seconds']
    checked_now = now if fixed_time else time.time()
    need(checked_now >= now, 'inventory_wall_clock_rollback')
    need(checked_now <= expires, 'inventory_expired_during_check')
    return {'observed_totals': totals, 'reconciled_pending_available_atoms': reconciled, 'expires_at': expires, 'complete_wallet_inventory': False, 'financial_authority': False}


def bound_inventory_deadline(deadline, expires):
    # This limits command execution, never the remote bid TTL or mandate.
    anchor = time.monotonic()
    deadline.end = min(deadline.end, anchor + expires - time.time())
    deadline.check()


class TakeJournal(m.Journal):
    """One new fixed slot, never a maker publication slot or authoring resume."""
    def __init__(self, case_id, review_digest, home):
        need(isinstance(case_id, str) and m.HEX.fullmatch(case_id) and case_id != '0' * 64
             and isinstance(review_digest, str) and m.HEX.fullmatch(review_digest), 'stock_taker_case_required')
        self.path = home / 'Library' / 'Application Support' / ('Smirk-stock-taker-' + case_id)
        self.fd, self.leased, self.uncertain = None, False, False
        m.no_links(self.path.parent)
        parent = self.path.parent.stat()
        need(stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.getuid() and not parent.st_mode & 0o022, 'private_stock_taker_parent_required')
        try:
            self.path.mkdir(mode=0o700)
        except FileExistsError:
            raise Refusal('stock_taker_slot_already_exists') from None
        parent_fd = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(parent_fd)
        finally:
            os.close(parent_fd)
        info = self.path.lstat()
        self.identity = (info.st_dev, info.st_ino)
        self.fd = os.open(self.path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            self.binding = {'schema': 1, 'case_id': case_id, 'review_sha256': review_digest}
            self.write('binding.json', self.binding)
            self.lease_identity = self.write('author.lease', {'pid': os.getpid()})
            self.leased = True
            self.check()
        except BaseException:
            os.close(self.fd)
            self.fd = None
            raise

    def begin_take(self, body):
        self.uncertain = True
        self.write('take.intent.json', self.binding | {'operation': 'take', 'path': '/json/bids/new',
                   'body': body, 'body_sha256': m.sha(m.canonical(body)), 'state': 'submission_may_occur'})

    def finish_take(self, offer_id, bid_id):
        self.write('take.receipt.json', self.binding | {'operation': 'take', 'offer_id': offer_id,
                   'bid_id': bid_id, 'state': 'unverified_stock_acknowledgement'})
        self.uncertain = False


def post_bid(owner, authorization, deadline, body, current):
    """Fixed new-bid POST only. Frozen maker transport continues owning GETs."""
    m.exact(body, ('offer_id', 'addr_from', 'amount_from', 'amount_to', 'valid_for_seconds'))
    need(isinstance(body['offer_id'], str) and m.ID.fullmatch(body['offer_id']) and body['offer_id'] != '0' * 56, 'canonical_offer_id_required')
    need(isinstance(body['addr_from'], str) and m.re.fullmatch(r'[A-Za-z0-9]{26,128}', body['addr_from']), 'fixed_local_messaging_address_required')
    m.integer(m.atoms(body['amount_from'], 8), 1, 2**63 - 1)
    m.integer(m.atoms(body['amount_to'], 11), 1, 2**63 - 1)
    m.integer(body['valid_for_seconds'], 600, 86400)
    deadline.check()
    current()
    need(signal.getitimer(signal.ITIMER_REAL) == (0.0, 0.0), 'stock_post_nested_timer_refused')
    class OnePostConnection(http.client.HTTPConnection):
        def send(self, data):
            deadline.check()
            current()
            owner.check()
            deadline.check()
            need(self.sock is not None, 'connected_stock_socket_required')
            return super().send(data)
    connection = OnePostConnection('127.0.0.1', owner.port, timeout=10)
    connection.auto_open = 0
    prior = signal.signal(signal.SIGALRM, lambda *_: (_ for _ in ()).throw(Refusal('stock_post_deadline')))
    signal.setitimer(signal.ITIMER_REAL, min(10, max(.001, deadline.end - time.monotonic())))
    try:
        connection.connect()
        # No authorization file is opened before this exact accepted-FD proof.
        owner.connected(connection.sock)
        deadline.check()
        current()
        header = authorization()
        owner.check()
        deadline.check()
        current()
        connection.request('POST', '/json/bids/new', body=m.canonical(body), headers={
            'Authorization': header, 'Accept': 'application/json', 'Content-Type': 'application/json', 'Connection': 'close'})
        response = connection.getresponse()
        m.integer(response.status, 100, 599)
        need(response.status == 200, 'stock_post_http_status_' + str(response.status))
        need(response.getheader('Content-Type', '').split(';')[0].strip() == 'application/json', 'stock_post_response_type_refused')
        raw = response.read(m.LIMIT + 1)
        need(len(raw) <= m.LIMIT, 'stock_post_response_too_large')
        value = m.decode(raw)
        if isinstance(value, dict) and any(key in value for key in ('error', 'Error')):
            code = m.stock_refusal(value)
            PUBLIC_CAUSES.add(code)
            raise Refusal(code)
        return value
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, prior)
        connection.close()


def offer_check(raw, peer, baseline, context, now):
    need(isinstance(raw, list) and len(raw) == 1 and isinstance(raw[0], dict), 'exact_directed_offer_required')
    o, p = raw[0], baseline.profile
    mandate, admission = p['mandate'], p['admission']
    view = context['peer_offer_views'][peer]
    own = peer == 'peer-a'
    need(o.get('offer_id') == context['offer_id'] and o.get('coin_from') == 'Litecoin'
         and o.get('coin_to') == 'Wownero' and o.get('swap_type') == 5
         and o.get('addr_from') == admission['local_messaging_address']
         and o.get('addr_to') == mandate['peer_messaging_address'] and o.get('message_nets') == 'nostr', 'offer_peer_pair_or_network_changed')
    for key in ('amount_from', 'min_bid_amount'):
        need(m.atoms(o.get(key), 8) == mandate['ltc_atoms'], 'offer_full_amount_changed')
    need(m.atoms(o.get('amount_to'), 11) == mandate['wow_atoms'], 'offer_full_amount_changed')
    need(m.flag(o.get('is_own_offer')) == own and not m.flag(o.get('is_expired'))
         and not m.flag(o.get('is_revoked')) and not m.flag(o.get('rate_negotiable'))
         and not m.flag(o.get('is_public')) and m.flag(o.get('amount_negotiable')) == bool(view['amount_negotiable']), 'offer_role_or_policy_changed')
    need('auto_accept_type' in o and (o['auto_accept_type'] is None and not own
         or type(o['auto_accept_type']) is int and o['auto_accept_type'] == 0), 'offer_automation_changed')
    sequence = ((mandate['lock_secs'] + 511) // 512) | (1 << 22)
    for field in ('lock_time_1', 'lock_time_2'):
        m.integer(o.get(field), sequence, sequence)
    for coin, field in (('ltc', 'feerate_from'), ('wow', 'feerate_to')):
        m.integer(o.get(field), 1, mandate['max_' + coin + '_fee_rate'])
        need(o[field] == context['fee_rates'][coin], 'reviewed_advertised_fee_rate_changed')
    need(o['feerate_from'] == mandate['selected_fee_rates']['ltc'], 'selected_ltc_fee_rate_changed')
    for field in ('created_at', 'expire_at'):
        need(type(o.get(field)) is int and o[field] == view[field], 'reviewed_peer_offer_time_changed')
    need(o['expire_at'] > now and 600 <= o['expire_at'] - o['created_at'] <= mandate['offer_ttl_secs'], 'offer_expired_or_ttl_changed')
    if own:
        for field, value in (('local_automation_strat_id', 0), ('tracking_mode', 1), ('tracking_max_fills', 1)):
            m.integer(o.get(field), value, value)
        need(m.atoms(o.get('tracking_total_budget'), 8) == mandate['ltc_atoms'], 'maker_full_inventory_policy_changed')
    return o['expire_at']


def bid_check(raw, bid_id, baseline, context, body, now):
    mandate = baseline.profile['mandate']
    need(isinstance(bid_id, str) and m.ID.fullmatch(bid_id) and bid_id != '0' * 56
         and isinstance(raw, dict), 'exact_acknowledged_bid_required')
    need(raw.get('offer_id') == context['offer_id'] and raw.get('coin_from') == 'Litecoin'
         and raw.get('coin_to') == 'Wownero' and raw.get('addr_from') == mandate['peer_messaging_address']
         and raw.get('message_nets') == 'nostr', 'bid_peer_pair_or_offer_changed')
    need(m.atoms(raw.get('amt_from'), 8) == mandate['ltc_atoms'] and m.atoms(raw.get('amt_to'), 11) == mandate['wow_atoms'], 'bid_amount_changed')
    need('was_sent' in raw and 'was_received' in raw and m.flag(raw['was_sent'])
         and (raw['was_received'] is None or not m.flag(raw['was_received'])) and not m.flag(raw.get('reverse_bid')), 'bid_sent_role_changed')
    m.integer(raw.get('bid_state_ind'), 1, 1)
    created = m.integer(raw.get('created_at'), 1, now + 600)
    expires = m.integer(raw.get('expired_at'), now + 1, 2**53 - 1)
    need(expires - created == body['valid_for_seconds'], 'bid_requested_ttl_changed')


def execute_action(review, baseline, journal, request, post, ready, deadline):
    need(not journal.exists('take.intent.json') and not journal.exists('take.receipt.json'), 'stock_taker_operation_already_attempted')
    ready('new_offer_only', review['context'])
    now = deadline.check()
    mandate = baseline.profile['mandate']
    for peer in PEERS:
        deadline.narrow(offer_check(request[peer]('GET', '/json/offers/' + review['context']['offer_id'] + '?with_extra_info=true'), peer, baseline, review['context'], now))
    ttl = min(mandate['offer_ttl_secs'], deadline.valid_until - deadline.check())
    need(ttl >= 600, 'insufficient_bid_admission_remaining')
    body = {'offer_id': review['context']['offer_id'], 'addr_from': mandate['peer_messaging_address'],
            'amount_from': m.decimal(str(mandate['ltc_atoms']), 8), 'amount_to': m.decimal(str(mandate['wow_atoms']), 11), 'valid_for_seconds': ttl}
    journal.begin_take(body)
    deadline.check()
    result = post(body)
    need(isinstance(result, dict) and set(result) == {'bid_id'} and isinstance(result['bid_id'], str)
         and m.ID.fullmatch(result['bid_id']) and result['bid_id'] != '0' * 56, 'bid_acknowledgement_unknown')
    bid_id = result['bid_id']
    raw = request['peer-b']('GET', '/json/bids/' + bid_id)
    bid_check(raw, bid_id, baseline, review['context'], body, deadline.check())
    acknowledged = copy.deepcopy(review['context'])
    acknowledged['bid_id'] = bid_id
    ready('new_sent_bid', acknowledged)
    journal.finish_take(body['offer_id'], bid_id)
    return {'operation': 'take', 'offer_id': body['offer_id'], 'bid_id': bid_id,
            'stock_acknowledgement_only': True, 'maker_receipt_verified': False, 'settlement_verified': False}


def readiness(review, baseline, h, owners, requests, observer, plan, stage, context):
    peers = PEERS if stage == 'new_offer_only' else ('peer-b',)
    for peer in peers:
        owner = owners[peer]
        expected = current_peers(baseline)[peer]
        owner.check()
        need(owner.engine == expected['engine'] and owner.supervisor == expected['supervisor'], 'reviewed_stock_lifetime_changed')
        rows = h.snapshot(baseline, peer)
        proof = h.check_delta(baseline, peer, stage, rows, context)
        summary = requests[peer]('GET', '/json')
        need(isinstance(summary, dict) and summary.get('network') == 'mainnet', 'stock_network_unknown')
        wanted = proof['historical_counts'] | {'num_network_offers': 1, 'num_sent_active_offers': int(peer == 'peer-a'),
            'num_swapping': 0, 'num_watched_outputs': 0, 'num_sent_active_bids': int(stage == 'new_sent_bid'),
            'num_recv_active_bids': 0, 'num_available_bids': 0}
        wanted['num_sent_offers'] += int(peer == 'peer-a')
        wanted['num_sent_bids'] += int(stage == 'new_sent_bid')
        need(all(type(summary.get(key)) is int and summary[key] == value for key, value in wanted.items()), 'stock_summary_or_current_work_changed')
        version = requests[peer]('GET', '/json/updatestatus')
        need(isinstance(version, dict) and version.get('current_version') == '0.19.0', 'stock_version_unknown')
        networks = requests[peer]('GET', '/json/networks')
        need(isinstance(networks, list), 'stock_network_shape_unknown')
        net = observer.project_networks(networks, plan['relays'])
        need(net['enabled'] and net['active'] and not net['key_pending_restart'] and not net['restart_required']
             and net['relays_receiving'] > 0 and all(row['connected'] and row['receiving'] for row in net['relays'])
             and all(row.get('type') == 'nostr' or row.get('enabled') is False for row in networks), 'isolated_nostr_readiness_unknown')


def prepare_runtime(review, baseline, h, journal):
    sources = baseline.original['sources']
    for key in ('helper', 'observer', 'stock_plan'):
        need(m.sha(m.read_bytes(Path(sources[key + '_path']), private=key == 'stock_plan')) == sources[key + '_sha256'], 'retained_stock_support_changed')
    helper = m.load_module('stock_taker_lifecycle', sources['helper_path'])
    observer = m.load_module('stock_taker_owner_observer', sources['observer_path'])
    m.REVIEWED_REFUSAL_TYPES = (helper.Refusal, observer.Refusal)
    need(observer.HELPER_SHA == sources['helper_sha256'] and observer.PLAN_SHA == sources['stock_plan_sha256'], 'observer_support_binding_changed')
    plan = m.decode(m.read_bytes(Path(sources['stock_plan_path']), private=True))
    helper.check(plan)
    owners = {peer: observer.ConnectedOwner(helper, plan, peer, current_peers(baseline)[peer]['engine']['pid']) for peer in PEERS}
    deadline = m.Deadline(review['valid_until'])
    for view in review['context']['peer_offer_views'].values():
        deadline.narrow(view['expire_at'])
    def current():
        journal.check()
        need(journal.read('binding.json') == journal.binding, 'stock_taker_binding_changed')
        deadline.check()
        check_sources(review)
        for key in ('helper', 'observer', 'stock_plan'):
            need(m.sha(m.read_bytes(Path(sources[key + '_path']), private=key == 'stock_plan')) == sources[key + '_sha256'], 'retained_stock_support_changed')
        home = Path(pwd.getpwuid(os.getuid()).pw_dir)
        a = baseline.archive
        h.support(a, a.r.directory, a.r.root_path(home), review['successor']['root_node'])
        archived = a.paths(home, baseline.original['case'])[2]
        snapshot = h.support(a, a.native_snapshot, baseline.review, baseline.original, archived)
        need(snapshot == m.decode(referenced(review['completed']['intent']))['files'], 'completed_archive_bytes_changed')
        for key, ref in review['completed'].items():
            referenced(ref, private=key != 'source')
        if 'history' in review:
            current = h.load_successor_history(review['history'], review['successor'], home)
            need(current.current_peers == baseline.current_peers and current.profile == baseline.profile, 'quiet_current_binding_changed')
        referenced(review['publication'])
        referenced(review['budget']['allocation'])
        inventory = inventory_check(review, baseline, home)
        bound_inventory_deadline(deadline, inventory['expires_at'])
        if review['inventory']['source']['sha256'] == EVENT_SHA:
            ev = event_module(review['inventory']['source'])
            event_support(ev, ev.native_guard, m.decode(referenced(review['inventory']['review'])), owners['peer-a'].metadata)
            deadline.check()
        for key in ('profile', 'enrollment_intent', 'enrollment_receipt'):
            referenced(review['successor'][key])
    def authorization(peer):
        current()
        profile = baseline.stock_directory / peer
        helper.validate_retained_config(profile, sources['stock_plan_sha256'])
        auth = helper.read_private(profile / 'local-controller-auth.json')
        password = auth.get('http_password')
        need(isinstance(password, str) and 20 <= len(password) <= 128 and password.isascii(), 'generated_controller_auth_invalid')
        return 'Basic ' + base64.b64encode((':' + password).encode()).decode()
    requests = {}
    for peer in PEERS:
        def request(method, path, body=None, peer=peer):
            need(method == 'GET' and body is None and (path in ('/json', '/json/updatestatus', '/json/networks')
                 or path == '/json/offers/' + review['context']['offer_id'] + '?with_extra_info=true'
                 or m.re.fullmatch(r'/json/bids/[0-9a-f]{56}', path)), 'stock_taker_get_only')
            current()
            return m.exchange(owners[peer], lambda: authorization(peer), deadline, method, path)
        requests[peer] = request
    post = lambda body: post_bid(owners['peer-b'], lambda: authorization('peer-b'), deadline, body, current)
    def ready(stage, context):
        current()
        return readiness(review, baseline, h, owners, requests, observer, plan, stage, context)
    return requests, post, ready, deadline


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
    need(m.canonical(review) == raw, 'canonical_review_required')
    if args.execute:
        need(args.expect_review == m.sha(raw), 'exact_stock_taker_review_required')
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    h, baseline = load_inputs(review, home)
    if not args.execute:
        return {'ok': True, 'mode': 'check', 'review_sha256': m.sha(raw), 'private_auth_read': False,
                'http_requested': False, 'database_read': False, 'durable_state_changed': False, 'financial_authority': False}
    need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'macos_with_disabled_core_dumps_required')
    journal = TakeJournal(review['successor']['case_id'], m.sha(raw), home)
    try:
        requests, post, ready, deadline = prepare_runtime(review, baseline, h, journal)
        return {'ok': True, 'mode': 'execute', 'case_id': review['successor']['case_id'],
                'review_id': review['successor']['review_id'], **execute_action(review, baseline, journal, requests, post, ready, deadline)}
    finally:
        journal.close()


if __name__ == '__main__':
    try:
        print(json.dumps(run(), sort_keys=True))
    except BaseException as error:
        if isinstance(error, SystemExit):
            raise
        print(json.dumps({'ok': False, 'cause': public_cause(error), 'settlement_verified': False}))
        raise SystemExit(1)
