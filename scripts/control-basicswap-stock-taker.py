#!/usr/bin/env python3
"""One reviewed stock taker with explicit schema-4 direction, default offline check.

No service control, address generation, native custody, retry or generic RPC interface.
Stock wallet GETs can perform their ordinary internal cache maintenance.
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
import select
import shlex
import sqlite3
import subprocess
import stat
import sys
import time
from urllib.parse import quote, urlsplit

sys.dont_write_bytecode = True
MAKER_PATH = Path(__file__).resolve().with_name('control-basicswap-stock-maker.py')
MAKER_SHA = '992a9ae3898fea9fe2c30ac4a0e982272743b2b073273880e13f1ba565fdee7a'
HISTORY_PATH = Path(__file__).resolve().with_name('verify-basicswap-completed-history.py')
HISTORY_SHA = 'c2d310239e3b14da305269b3ff385bc44528731645b48370b5fbaed530210d04'
PENDING_OBSERVER_SHA = '9738a795a97ad6339e33b2d369c32f8f8e76f6114e7f1d2f1e161d8bc183ddfe'
EVENT_PATH = Path(__file__).resolve().with_name('observe-basicswap-offer-inventory.py')
EVENT_SHA = '06b6cd345d73f11fa9b128dc508db2b95c1b11d102fe00f8fe9b7a9683e69ccd'
QUIET_HISTORY_PATH = Path(__file__).resolve().with_name('verify-basicswap-case-history.py')
QUIET_HISTORY_SHA = '0caaac0c8661d2d25cd4a91a0fb4a5e18da4f868b26a9bbd23a0c4414259a5f0'
QUIET_PATH = Path(__file__).resolve().with_name('observe-basicswap-quiet-inventory.py')
QUIET_SHA = '8affa4790ab2db1bbadac95f8508ad3b7d7fe7ac003f2e73625196c60eb96399'
LEGACY_INVENTORY_SHA = '76aba3141b3fdbb902b121c8b990b8e95ef32bb7c2f3310e91a7ba1af9f84f81'
INVENTORY_SHA = 'e675b359480544ecf2cf163b36fb6b7c427c7e83db7e1a984fcf8cc20cdd258d'
_source = MAKER_PATH.read_bytes()
if hashlib.sha256(_source).hexdigest() != MAKER_SHA:
    raise SystemExit('reviewed maker support source changed')
_spec = importlib.util.spec_from_file_location('stock_taker_maker_support', MAKER_PATH)
m = importlib.util.module_from_spec(_spec)
exec(compile(_source, str(MAKER_PATH), 'exec'), m.__dict__)
Refusal = m.Refusal
PEERS = ('peer-a', 'peer-b')
PUBLIC_CAUSES = {'stock_taker_slot_already_exists', 'stock_post_deadline', 'invalid_public_arguments','mv3_fixed_budget_operator_required'}
_HISTORY = None
_MV3_MODULE = None
_PUBLIC_RETIREMENT = None
_PUBLIC_HISTORY = None
PUBLIC_HISTORY_SHA = 'bf01a65aee2ef2044faf556cfa75f5a023eb3c090e50d4c3ffd14ddeb9c196b1'
_PUBLIC_RETIREMENT_CAUSES = set()
# Only literal public guard codes from the exact pinned source may cross the
# adapter boundary. Arbitrary upstream exception text is never reflected.
MAKER_CAUSES = {node.value for node in ast.walk(ast.parse(_source))
                if isinstance(node, ast.Constant) and isinstance(node.value, str)
                and m.re.fullmatch(r'[a-z][a-z0-9_]{1,127}', node.value)}
# Exact chain-named source guards, never an arbitrary upstream prefix.
MAKER_CAUSES.update(prefix + coin for prefix in ('public_case_exposure_exceeded_', 'public_wallet_exposure_exceeded_', 'requested_fee_rate_exceeds_reviewed_ceiling_') for coin in ('ltc', 'wow'))
MAKER_CAUSES.update('reviewed_dependency_changed_' + name for name in ('observer', 'helper', 'stock_plan'))


def need(value, code):
    PUBLIC_CAUSES.add(code)
    m.need(value, code)


def public_cause(error, history=None):
    if m._MODERN_REFERENCE is not None and type(error)is m._MODERN_REFERENCE.Refusal:
        return m.cause(error)
    if _PUBLIC_HISTORY is not None and type(error) is _PUBLIC_HISTORY.Refusal:
        return _PUBLIC_HISTORY.public_cause(error)
    if _PUBLIC_RETIREMENT is not None and type(error) is _PUBLIC_RETIREMENT.Refusal:
        code=error.args[0] if len(error.args)==1 else None
        return code if type(code) is str and code in _PUBLIC_RETIREMENT_CAUSES else "unsigned_retirement_guard_refused"
    if _MV3_MODULE is not None:
        public_owner=_MV3_MODULE._MV3_PUBLIC_OWNER
        if type(error)is _MV3_MODULE.Refusal or public_owner is not None and (type(error)is public_owner.Refusal or any(type(error)is kind for kind,_ in public_owner.SUPPORT_CAUSES)):
            return _MV3_MODULE.mv3_failure_cause(error)
    history = history if history is not None else _HISTORY
    if _MV3_MODULE is not None and type(error)is Refusal:
        code=error.args[0]if len(error.args)==1 else None
        guards={n.value for n in ast.walk(ast.parse(Path(__file__).read_text()))if isinstance(n,ast.Constant)and type(n.value)is str and m.re.fullmatch('[a-z][a-z0-9_]{1,127}',n.value)}
        if type(code)is str and code in guards:return code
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
    need(m.sha(m.read_bytes(Path(__file__),maximum=128*1024)) == review['self_sha256'], 'stock_taker_source_changed')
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
         and ref['sha256'] in (INVENTORY_SHA, LEGACY_INVENTORY_SHA, EVENT_SHA), 'qualified_inventory_source_required')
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
         and iv['self_sha256'] == refs['source']['sha256'] and iv['original_publication'] == baseline.review['original']['publication_review'], 'inventory_original_source_or_case_changed')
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
        value=self.binding | {'operation':'take','path':'/json/bids/new','body':body,'body_sha256':m.sha(m.canonical(body)),'state':'submission_may_occur'}
        self.write('take.intent.json',value);self.take_intent_digest=m.sha(m.canonical(value))

    def finish_take(self, offer_id, bid_id):
        self.write('take.receipt.json', self.binding | {'operation': 'take', 'offer_id': offer_id,
                   'bid_id': bid_id, 'state': 'unverified_stock_acknowledgement'})
        self.uncertain = False


def post_bid(owner, authorization, deadline, body, current, direction='LtcForWow'):
    """Fixed new-bid POST only. Frozen maker transport continues owning GETs."""
    m.exact(body, ('offer_id', 'addr_from', 'amount_from', 'amount_to', 'valid_for_seconds'))
    need(isinstance(body['offer_id'], str) and m.ID.fullmatch(body['offer_id']) and body['offer_id'] != '0' * 56, 'canonical_offer_id_required')
    need(isinstance(body['addr_from'], str) and m.re.fullmatch(r'[A-Za-z0-9]{26,128}', body['addr_from']), 'fixed_local_messaging_address_required')
    precision={'LtcForWow':(8,11),'WowForLtc':(11,8),'BtcForXmr':(8,12),'XmrForBtc':(12,8)}
    need(direction in precision, 'fixed_post_direction_required')
    m.integer(m.atoms(body['amount_from'],precision[direction][0]),1,2**63-1)
    m.integer(m.atoms(body['amount_to'],precision[direction][1]),1,2**63-1)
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


_MV3_PARENT_CHANNEL = None
_OWNED_PARENT_SOURCE_LIMIT = 128 * 1024


class OwnedStockRetirement(Exception):
    def __init__(self,caught,primary,cleanup):
        self.primary_caught,self.primary,self.cleanup=caught,primary,tuple(cleanup)
        super().__init__('owned_stock_retirement')


class OwnedStockChannel:
    """One fixed source-owned child channel, not an independently transferable permit."""
    def __init__(self, review_path, review_digest, case32, operation=None):
        need(operation in (None,'publish','accept','take','inspect'), 'fixed_owned_operation_required')
        self.observe_bid=False;self.quiet_history=None;self.operation=operation;self.pre_intent_resume=None;self.stock_plan_sha256=None;self.receive_targets=False;self.wow_primary_target=False;self.credit_node_sha256=None;self.credit_selection_sha256=None
        self.review_path,self.review_digest,self.case32=review_path,review_digest,case32
        self.parent=os.getppid();self.phase='binding';self.bytes=0;self.buffer=b''
        need(sys.platform=='darwin' and self.parent>1 and os.getsid(0)==os.getpid(), 'fixed_owned_child_session_required')
        self.parent_source=Path(__file__).resolve().parents[1]/'packages/e2e/scripts/basicswap-native-mainnet-leader.mjs'
        m.no_links(self.parent_source);self.parent_source_digest=m.sha(m.read_bytes(self.parent_source, private=False, maximum=_OWNED_PARENT_SOURCE_LIMIT))
        self.parent_identity=self.observe_parent()
        self.nodes={fd:os.fstat(fd)for fd in (3,4)}
        need(all(stat.S_ISSOCK(node.st_mode)and node.st_uid==os.getuid()for node in self.nodes.values()), 'owned_private_socketpair_required')
        self.check();self.send({'schema':1,'phase':'bound','case32':case32,'reviewSha256':review_digest})
        self.receive('bound-go');self.phase='ready'

    def observe_parent(self):
        need(os.getppid()==self.parent, 'fixed_parent_changed')
        result=subprocess.run(['/bin/ps','-p',str(self.parent),'-o','uid=,lstart=,command='],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=2,check=False)
        need(result.returncode==0 and 0<len(result.stdout)<=4096, 'fixed_parent_observation_unknown')
        raw=result.stdout.decode('ascii').strip().split(None,6)
        need(len(raw)==7 and raw[0]==str(os.getuid()), 'fixed_parent_identity_changed')
        args=shlex.split(raw[6]);expected=str(self.parent_source)
        tail=args[2:]
        private_operation={'--private-p8-publish':'publish','--private-p8-session':'accept'}.get(tail[0]) if tail else None
        if private_operation:
            need(private_operation==self.operation, 'fixed_parent_operation_required')
            need(tail[1:2]==['--pair'] and tail[2:3] in (['ltc-wow'],['btc-xmr']), 'fixed_parent_pair_required')
            tail=tail[3:]
        need(len(args)>=2 and Path(args[0]).name=='node' and args[1]==expected and tail == ['--review',str(self.review_path),'--expect-review',self.review_digest], 'fixed_parent_entry_required')
        return tuple(raw[:6])+(tuple(args),)

    def check(self):
        need(self.phase!='closed' and self.observe_parent()==self.parent_identity, 'fixed_parent_revoked')
        need(m.sha(m.read_bytes(self.parent_source, private=False, maximum=_OWNED_PARENT_SOURCE_LIMIT))==self.parent_source_digest, 'fixed_parent_source_changed')
        for fd,prior in self.nodes.items():
            node=os.fstat(fd);need((node.st_dev,node.st_ino,node.st_mode,node.st_uid)==(prior.st_dev,prior.st_ino,prior.st_mode,prior.st_uid), 'owned_channel_replaced')
        ready,_,_=select.select([4],[],[],0)
        if ready:
            raw=os.read(4,4097);need(raw, 'owned_parent_eof');raise Refusal('unexpected_parent_data')

    def send(self,value):
        raw=m.canonical(value)+b'\n'
        modern_inventory=self.operation=='inspect' and self.phase=='ready' and value.get('schema')==2 and value.get('phase')=='inventory'
        need(len(raw)<=(8192 if modern_inventory else 4096), 'owned_frame_bound')
        offset=0
        while offset<len(raw):
            _,w,_=select.select([],[3],[],2);need(w, 'owned_channel_write_deadline')
            n=os.write(3,raw[offset:]);need(n>0, 'owned_channel_write_failed');offset+=n

    def receive(self,phase,intent_digest=None):
        # The parent must join the native reader and restore its terminal before
        # acknowledging authentication. Other protocol responses remain at 2s.
        end=time.monotonic()+(8 if phase=='auth-ready' else 2)
        while b'\n'not in self.buffer:
            remaining=end-time.monotonic();need(remaining>0, 'owned_parent_response_deadline')
            ready,_,_=select.select([4],[],[],remaining);need(ready, 'owned_parent_response_deadline')
            raw=os.read(4,4097);need(raw, 'owned_parent_eof');self.bytes+=len(raw);need(self.bytes<=8192, 'owned_parent_bytes_bound');self.buffer+=raw
            need(len(self.buffer)<=4096, 'owned_parent_frame_bound')
        raw,self.buffer=self.buffer.split(b'\n',1);need(not self.buffer, 'owned_parent_overlap')
        value=m.decode(raw);keys=('schema','phase','case32','reviewSha256')+(('intentDigest32',)if intent_digest is not None else ())
        if phase=='bound-go' and self.operation is not None and 'preIntentResume' in value:
            keys+=('preIntentResume',)
            resume=value['preIntentResume'];need(resume is None or isinstance(resume,str) and m.HEX.fullmatch(resume), 'owned_pre_intent_resume_shape')
            self.pre_intent_resume=resume
        if phase=='bound-go' and self.operation is not None:
            keys+=('stockPlanSha256',)
            digest=value.get('stockPlanSha256');need(isinstance(digest,str) and m.HEX.fullmatch(digest) and digest!='0'*64, 'owned_parent_plan_required')
            self.stock_plan_sha256=digest
        if phase=='bound-go' and 'quietHistory' in value:
            keys+=('quietHistory',)
            history=value['quietHistory']
            retired_fields = tuple(key for key in ('expiredBidSha256', 'abandonedBidSha256') if key in history)
            snapshot = history.get('terminalSnapshot')
            m.exact(history,('case32','device','inode','terminalSnapshot') if snapshot is not None
                    else ('case32','device','inode','rowsSha256') + retired_fields)
            if snapshot is not None:
                validate_private_p8_terminal_snapshot(snapshot)
            need(self.operation in ('publish','accept') and history['case32']==self.case32
                 and (not retired_fields or self.operation=='accept')
                 and ('abandonedBidSha256' not in history or 'expiredBidSha256' in history)
                 and all(isinstance(history[key],str) and m.HEX.fullmatch(history[key]) for key in retired_fields)
                 and all(type(history[key]) is int and 0<history[key]<2**53 for key in ('device','inode'))
                 and (snapshot is not None or isinstance(history['rowsSha256'],str) and m.HEX.fullmatch(history['rowsSha256'])),
                 'owned_quiet_history_scope')
            self.quiet_history=history
        if phase=='bound-go' and 'observeBid' in value:
            keys+=('observeBid',);need(self.operation=='accept' and value['observeBid'] is True,'owned_status_accept_required');self.observe_bid=True
        if phase=='bound-go' and 'receiveTargets' in value:
            keys+=('receiveTargets',);need(self.operation=='inspect' and value['receiveTargets']=='existing-ltc-wow-mainnet', 'owned_receive_target_disclosure_required');self.receive_targets=True
        if phase=='bound-go' and 'wowPrimaryTarget' in value:
            keys+=('wowPrimaryTarget',);need(self.operation=='inspect' and value['wowPrimaryTarget']=='existing-wow-mainnet-primary-v1', 'owned_wow_primary_disclosure_required');self.wow_primary_target=True
        if phase=='bound-go' and 'creditNodeSha256' in value:
            keys+=('creditNodeSha256',);digest=value['creditNodeSha256']
            need(self.operation=='inspect' and isinstance(digest,str) and m.HEX.fullmatch(digest) and digest!='0'*64, 'owned_credit_node_required');self.credit_node_sha256=digest
        if phase=='bound-go' and 'creditSelectionSha256' in value:
            keys+=('creditSelectionSha256',);digest=value['creditSelectionSha256']
            need(self.operation=='inspect' and isinstance(digest,str) and m.HEX.fullmatch(digest) and digest!='0'*64, 'owned_credit_selection_required');self.credit_selection_sha256=digest
        m.exact(value,keys);need(type(value['schema'])is int and value['schema']==1 and value['phase']==phase and value['case32']==self.case32 and value['reviewSha256']==self.review_digest, 'owned_parent_binding_changed')
        if intent_digest is not None:need(value['intentDigest32']==intent_digest, 'owned_parent_intent_changed')

    def before_post(self,journal,custody_digest=None):
        need(self.operation!='inspect', 'inventory_cannot_dispatch');need(self.phase=='ready', 'owned_dispatch_already_spent');self.check();self.phase='spent'
        raw=m.read_bytes(journal.path/((self.operation or 'take')+'.intent.json'),private=True);digest=m.sha(raw)
        if self.operation is None or self.operation=='take':need(journal.take_intent_digest==digest, 'owned_durable_intent_changed')
        self.send({'schema':1,'phase':'pre-post','case32':self.case32,'reviewSha256':self.review_digest,'intentDigest32':digest} | ({'custodyDigest32':custody_digest} if custody_digest is not None else {}))
        self.receive('go',digest);self.check()

    def complete(self,result):
        need(self.phase=='spent', 'owned_dispatch_not_started');self.check();self.phase='completed'
        frame={'schema':1,'phase':'result','offerId28':result['offer_id'],'bidId28':result.get('bid_id')}
        if self.operation is not None:frame['operation']=self.operation
        if 'accept_readback_sha256' in result:frame['readbackDigest32']=result['accept_readback_sha256']
        self.send(frame)

    def close(self):
        self.phase='closed';failures=[]
        for fd in (3,4):
            try:os.close(fd)
            except BaseException as error:failures.append(error)
        if failures:raise failures[0]


def owned_child_failure_frame(caught,primary,cleanup):
    selected=primary if caught else cleanup[0]
    code=public_cause(selected)
    if type(selected)is Refusal and len(selected.args)==1 and type(selected.args[0])is str:
        source=ast.parse(Path(__file__).read_text());owned=[n for n in source.body if isinstance(n,(ast.ClassDef,ast.FunctionDef))and n.name in ('OwnedStockChannel','run_owned_mv3_child','run_owned_public_child','run_owned_public_inventory','run_owned_public_credit','public_receive_decoders','public_receive_targets','public_wow_primary_target','public_owned_context','public_bid_status','public_wallet_projection','private_p8_quiet_history','PublicOwnedJournal','PublicInventoryScope','private_p8_terminal_snapshot','validate_private_p8_terminal_snapshot')]
        allowed={n.value for node in owned for n in ast.walk(node)if isinstance(n,ast.Constant)and type(n.value)is str and m.re.fullmatch('[a-z][a-z0-9_]{1,127}',n.value)}
        if selected.args[0]in allowed:code=selected.args[0]
    return {'schema':1,'phase':'failure','cause':code,'cleanupFailed':bool(cleanup) or bool(vars(selected).get('stock_tty_cleanup_unknown'))}


def run_owned_mv3_child(argv):
    global _MV3_PARENT_CHANNEL
    need(len(argv)==4 and argv[0]=='--owned-mv3-child' and argv[2]=='--expect-review', 'fixed_owned_child_arguments')
    need(_MV3_PARENT_CHANNEL is None and sys.platform=='darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0]==0, 'fixed_owned_child_only')
    path=m.absolute(argv[1]);raw=m.read_bytes(path);need(m.sha(raw)==argv[3], 'fixed_owned_review_changed')
    review=m.decode(raw);need(m.canonical(review)==raw, 'canonical_review_required')
    if review.get('schema') in (3,4) and review.get('kind')=='ordinary-stock-credit':return run_owned_public_credit(path,argv[3],review)
    if review.get('schema') in (3,4) and review.get('kind')=='ordinary-stock-inventory':return run_owned_public_inventory(path,argv[3],review)
    if review.get('schema')==3 and review.get('kind')=='ordinary-stock-operation':return run_owned_public_child(path,argv[3],review)
    context=mv3_take_context(review,m.sha(m.read_bytes(Path(__file__),maximum=128*1024)),int(time.time()))
    channel=OwnedStockChannel(path,argv[3],context['case']['case32']);_MV3_PARENT_CHANNEL=channel
    journal=None;caught=False;primary=None;cleanup=[];result=None
    try:
        home=Path(pwd.getpwuid(os.getuid()).pw_dir);journal=TakeJournal(context['case']['case32'],argv[3],home)
        request,post,ready,deadline=prepare_mv3_runtime(context,journal)
        result=execute_mv3_once(context,journal,request,post,ready,deadline);channel.complete(result)
    except BaseException as error:caught=True;primary=error
    if journal is not None:
        try:journal.close()
        except BaseException as error:cleanup.append(error)
    # Publish the first bounded cause while fd3 is still owned. Last-channel close
    # faults remain separate and use the fixed cleanup exit status at the parent.
    if caught or cleanup:
        try:channel.send(owned_child_failure_frame(caught,primary,cleanup))
        except BaseException as error:cleanup.append(error)
    try:channel.close()
    except BaseException as error:cleanup.append(error)
    if caught or cleanup:raise OwnedStockRetirement(caught,primary,cleanup)
    return result


# Exact pure public-address codecs from the already reviewed BasicSwap PIN.
# No module imports wallet interfaces, configuration, RPC clients or credential code.
PUBLIC_RECEIVE_CODECS = (
    ('wowparams','basicswap/interface/wow/chainparams.py','bb443361e15d249d8a691d1f8512ae1f6e691bb00bd191f79db4461791b2a63c'),
    ('segwit','basicswap/contrib/segwit_addr.py','3caeb313dcf911c9cacf275b7d68f0ffe6b798453415ded8e61b1b1e13161b5b'),
    ('base58','basicswap/contrib/MoneroPy/base58.py','9357a3c048efb74e604f47d68ab1411d1b16cf83d7b648d77c1bb18e3cdc18b7'),
    ('keccak','basicswap/contrib/Keccak.py','bfe9ab7e36ab3bfc4d3e5753c16db6db620865387bedcaedf8a9563b54ef773d'),
)

def public_receive_decoders(plan, *, modern=False):
    need(plan['network']=='mainnet', 'receive_target_mainnet_required')
    root=m.absolute(plan['reference']);result={}
    codecs = PUBLIC_RECEIVE_CODECS
    if modern:
        codecs = tuple((name, 'basicswap/contrib/test_framework/segwit_addr.py', 'fbeb2a01fdae651877262c4902d237dd28d56f0e35b0fc137d3dd97854b18b08') if name == 'segwit' else (name, relative, digest) for name, relative, digest in codecs)
    for name,relative,digest in codecs:
        path=root/relative;raw=m.read_bytes(path,maximum=65536)
        need(m.sha(raw)==digest, 'receive_target_codec_source_changed')
        spec=importlib.util.spec_from_file_location('reviewed_receive_'+name,path)
        module=importlib.util.module_from_spec(spec);exec(compile(raw,str(path),'exec'),module.__dict__);result[name]=module
    result['modern'] = modern
    return result


def public_receive_targets(wallets,expected,codecs):
    """Existing public receive addresses only, never creation or spending authority."""
    m.exact(expected,('LTC','WOW'));result={}
    for coin in ('LTC','WOW'):
        raw=wallets[coin];address=raw.get('deposit_address')
        need(raw.get('expected_seed') is True and type(address)is str and address.isascii()
             and len(address)==(43 if coin=='LTC' else 97), 'receive_target_address_shape')
        digest=m.sha(address.encode('ascii'))
        need(type(expected[coin])is str and m.HEX.fullmatch(expected[coin]) and expected[coin]!='0'*64 and digest==expected[coin], 'receive_target_observed_hash_changed')
        try:
            if coin=='LTC':
                decode = codecs['segwit'].decode_segwit_address if codecs.get('modern') else codecs['segwit'].decode
                encode = codecs['segwit'].encode_segwit_address if codecs.get('modern') else codecs['segwit'].encode
                version,payload=decode('ltc',address)
                need(version==0 and payload is not None and len(payload)==20
                     and encode('ltc',version,payload)==address, 'receive_target_ltc_checksum_or_network')
            else:
                decoded=bytes.fromhex(codecs['base58'].decode(address))
                # Exact pinned stock mainnet standard and subaddress prefixes.
                # Test networks share these values; the owner/plan and mainnet
                # summary establish chain scope, not the prefix alone.
                params=codecs['wowparams'].params['mainnet']
                prefixes=tuple(bytes(((params[key]&0x7f)|0x80,params[key]>>7))
                               for key in ('address_prefix','subaddress_prefix'))
                need(len(decoded)==70, 'receive_target_wow_decoded_length')
                need(decoded[:2] in prefixes, 'receive_target_wow_prefix')
                need(codecs['base58'].encode(decoded.hex())==address, 'receive_target_wow_roundtrip')
                body=decoded[:-4];checksum=bytes.fromhex(codecs['keccak'].Keccak().Keccak((len(body)*8,body.hex()),1088,512,256,False))[:4]
                need(decoded[-4:]==checksum, 'receive_target_wow_checksum')
        except Refusal:raise
        except BaseException:raise Refusal('receive_target_checksum_or_encoding_invalid') from None
        result[coin]={'coin':coin,'network':'mainnet','address':address,'addressSha256':digest}
    return result


def public_wow_primary_target(wallet,codecs):
    """Existing public primary only, with exact standard mainnet encoding."""
    address=wallet.get('main_address') if type(wallet)is dict else None
    need(type(wallet)is dict and wallet.get('expected_seed') is True and type(address)is str and address.isascii() and len(address)==97, 'wow_primary_address_unknown')
    try:
        decoded=bytes.fromhex(codecs['base58'].decode(address));params=codecs['wowparams'].params['mainnet'];prefix=params['address_prefix']
        need(len(decoded)==70 and decoded[:2]==bytes(((prefix&0x7f)|0x80,prefix>>7)), 'wow_primary_standard_address_required')
        need(codecs['base58'].encode(decoded.hex())==address, 'wow_primary_address_encoding_unknown')
        body=decoded[:-4];checksum=bytes.fromhex(codecs['keccak'].Keccak().Keccak((len(body)*8,body.hex()),1088,512,256,False))[:4]
        need(decoded[-4:]==checksum, 'wow_primary_address_checksum_unknown')
    except Refusal:raise
    except BaseException:raise Refusal('wow_primary_address_encoding_unknown') from None
    return {'coin':'WOW','network':'mainnet','address':address,'addressSha256':m.sha(address.encode('ascii'))}


class PublicInventoryScope:
    """Read-only currentness. No journal, reservation or signing method."""
    def __init__(self,channel,refs,deadline):self.channel,self.refs,self.deadline=channel,refs,deadline
    def check(self):
        self.channel.check();self.deadline.check()
        for ref in self.refs:
            need(m.sha(m.read_bytes(m.absolute(ref['path']),private=True))==ref['sha256'], 'owned_inventory_input_changed')


# A separate reviewed source selection is required before a read-only credit
# child can load its private-view verifier. This cannot enable financial actions.
STOCK_CREDIT_OWNER_SOURCE_SHA = None
MODERN_STOCK_CREDIT_OWNER_SOURCE_SHA = None

def run_owned_public_credit(path,digest,plan):
    global _MV3_PARENT_CHANNEL
    modern=type(plan)is dict and plan.get('schema')==4
    selected=MODERN_STOCK_CREDIT_OWNER_SOURCE_SHA if modern else STOCK_CREDIT_OWNER_SOURCE_SHA
    need(selected is not None, 'stock_credit_owner_source_closed')
    need(type(selected)is str and m.HEX.fullmatch(selected) and selected!='0'*64, 'stock_credit_owner_source_unknown')
    m.exact(plan,('schema','kind','sources','peer','engine_pid','valid_until','candidate','evidence'))
    need(type(plan['schema'])is int and plan['schema'] in (3,4) and plan['kind']=='ordinary-stock-credit' and plan['peer']==('peer-a' if modern else 'peer-b'), 'owned_credit_plan_required')
    m.integer(plan['engine_pid'],2,2**31-1);m.integer(plan['valid_until'],int(time.time())+1,int(time.time())+86400)
    m.exact(plan['sources'],('self_sha256','observer_path','observer_sha256','helper_path','helper_sha256','stock_plan_path','stock_plan_sha256'))
    review={'schema':4,'sources':plan['sources'],'case':{'case_id':digest,'peer':plan['peer'],'engine_pid':plan['engine_pid'],'valid_until':plan['valid_until']},'action':{'operation':'inspect'}}
    if modern:
        row=m.modern_reference().reference();review['schema']=5
        review['case'].update(source_commit=row['sourceCommit'],protocol=row['protocol'])
    m.check_sources(review,Path(__file__))
    source=Path(__file__).resolve().with_name('inspect-basicswap-stock-wow-recipient.py')
    raw=m.read_bytes(source,private=False,maximum=256*1024);need(m.sha(raw)==selected, 'stock_credit_owner_source_changed')
    spec=importlib.util.spec_from_file_location('owned_stock_credit',source);credit=importlib.util.module_from_spec(spec)
    exec(compile(raw,str(source),'exec'),credit.__dict__)
    channel=OwnedStockChannel(path,digest,digest,'inspect');_MV3_PARENT_CHANNEL=channel
    caught=False;primary=None;cleanup=[];result=None
    try:
        need(not channel.receive_targets and not channel.wow_primary_target and channel.credit_node_sha256 is not None and channel.credit_selection_sha256 is not None,'stock_credit_owned_parent_required')
        scope=PublicInventoryScope(channel,[{'path':str(path),'sha256':digest}],m.Deadline(plan['valid_until']))
        result=credit.observe_owned_stock_credit(review,scope,plan['candidate'])
        need(channel.phase=='ready','stock_credit_channel_changed');scope.check()
        channel.send({'schema':1,'phase':'credit','case32':digest,'reviewSha256':digest,'receipt':result});channel.phase='completed'
    except BaseException as error:caught=True;primary=error
    if caught:
        try:
            frame=owned_child_failure_frame(True,primary,[])
            known={n.value for n in ast.walk(ast.parse(raw)) if isinstance(n,ast.Constant) and type(n.value)is str and m.re.fullmatch('[a-z][a-z0-9_]{1,127}',n.value)} | credit.SAFE_WALLET_CAUSES
            code=primary.args[0] if len(primary.args)==1 else None
            if (type(primary) is ValueError or type(primary) is credit._CREDIT_REFUSAL) and type(code)is str and code in known:frame['cause']=code
            channel.send(frame)
        except BaseException as error:cleanup.append(error)
    try:channel.close()
    except BaseException as error:cleanup.append(error)
    if caught or cleanup:raise OwnedStockRetirement(caught,primary,cleanup)
    return result


def public_wallet_projection(raw, coin, places):
    """Normal wallet GET data only. No private keys or manufactured scan height."""
    need(type(raw)is dict and type(raw.get('expected_seed'))is bool,'public_wallet_seed_unknown')
    blocks=m.integer(raw.get('blocks'),0,2**53-1);height=raw.get('wallet_blocks')
    need(height is None or type(height)is int and 0<=height<=2**53-1,'public_wallet_height_unknown')
    if coin in ('WOW','XMR'):need(type(height)is int,'public_wallet_scan_unknown')
    address=raw.get('deposit_address')
    need(address is None or type(address)is str and 1<=len(address)<=256 and address.isascii(),'public_wallet_address_unknown')
    def signed_atoms(value):
        need(type(value)is str,'public_wallet_amount_unknown')
        negative=value.startswith('-');n=m.atoms(value[1:] if negative else value,places)
        return str(-n if negative else n)
    return {'coin':coin,'balance_native':signed_atoms(raw.get('balance')),'unconfirmed_native':signed_atoms(raw.get('unconfirmed')),
            'expected_seed':raw['expected_seed'],'blocks':blocks,'wallet_blocks':height,
            'deposit_address_sha256':m.sha(address.encode()) if address else None,
            'evidence':'Peer assertions only; not custody, inclusion, independent chain confirmation or spend authority.'}


def public_bid_status(raw, review, bid_id, now, accepted_sender=None):
    """Bound normal authenticated GET projection; never a chain proof."""
    case=review['case'];action=review['action']
    need(type(accepted_sender)is str and accepted_sender,'public_status_authenticated_sender_required')
    source,target,_,_,source_name,target_name,sp,tp,reverse=m.public_mapping(case)
    need(type(raw)is dict and action['operation']=='accept' and action['bid_id']==bid_id,'public_status_accept_required')
    need(raw.get('offer_id')==action['offer_id'] and raw.get('coin_from')==source_name and raw.get('coin_to')==target_name
         and raw.get('addr_from')==accepted_sender and raw.get('message_nets')=='nostr','public_status_identity_changed')
    need(m.atoms(raw.get('amt_from'),sp)==int(case[source+'_atoms']) and m.atoms(raw.get('amt_to'),tp)==int(case[target+'_atoms']), 'public_status_amount_changed')
    need('was_received' in raw and m.flag(raw['was_received']) and 'was_sent' in raw and (raw['was_sent'] is None or not m.flag(raw['was_sent']))
         and m.flag(raw.get('reverse_bid'))==reverse,'public_status_role_changed')
    state=m.integer(raw.get('bid_state_ind'),1,41)
    need(state not in (14,16,17,18,19,21,22,23,24,25,26,31,33,35,36,37,38,39,40,41),'public_status_terminal_failure')
    stamp=raw.get('state_time_timestamp')
    need(stamp is None or type(stamp)is int and 0<stamp<=now,'public_status_timestamp_unknown')
    return {'schema':1,'phase':'bid-status','case32':case['case_id'],'sourceCommit':case['source_commit'],
            'protocol':case['protocol'],'pairId':case.get('pairId','ltc-wow'),'direction':case['direction'],
            'offerId28':action['offer_id'],'bidId28':bid_id,'observedAt':now,'stateUpdatedAt':stamp,'bidState':state,
            'privacyLockObserved':state in (8,11,12,13,15),'completed':state==8,'confirmationDepth':None,
            'stockAssertionOnly':True,'financialAuthority':False,'settlementVerified':False}


def run_owned_public_inventory(path,digest,plan):
    global _MV3_PARENT_CHANNEL
    modern = plan.get('schema') == 4
    assets,_,_,precision,_=m.public_pair(plan)
    need(plan.get('pairId','ltc-wow')=='ltc-wow' or modern and 'expectedReceiveAddressSha256' not in plan and 'includeWowPrimary' not in plan,'owned_inventory_pair_disclosure_closed')
    targets='expectedReceiveAddressSha256' in plan;primary_requested='includeWowPrimary' in plan
    m.exact(plan,('schema','kind','sources','peer','engine_pid','valid_until')+(('pairId',) if 'pairId' in plan else ())+(('expectedReceiveAddressSha256',) if targets else ())+(('includeWowPrimary',) if primary_requested else ()))
    if primary_requested:need(plan['includeWowPrimary'] is True,'owned_wow_primary_disclosure_required')
    if targets:
        m.exact(plan['expectedReceiveAddressSha256'],('LTC','WOW'))
        need(all(type(v)is str and m.HEX.fullmatch(v) and v!='0'*64 for v in plan['expectedReceiveAddressSha256'].values()), 'owned_receive_target_hashes_required')
    need(type(plan['schema']) is int and plan['schema'] in (3,4) and plan['kind']=='ordinary-stock-inventory' and (plan['peer']=='peer-a' if modern else plan['peer'] in ('peer-a','peer-b')), 'owned_inventory_plan_required')
    m.integer(plan['engine_pid'],2,2**31-1);m.integer(plan['valid_until'],int(time.time())+1,int(time.time())+86400)
    m.exact(plan['sources'],('self_sha256','observer_path','observer_sha256','helper_path','helper_sha256','stock_plan_path','stock_plan_sha256'))
    review={'schema':4,'sources':plan['sources'],'case':{'case_id':digest,'peer':plan['peer'],'engine_pid':plan['engine_pid'],'valid_until':plan['valid_until']},'action':{'operation':'inspect'}}
    if modern:
        row = m.modern_reference().reference()
        review['schema'] = 5
        review['case'].update(source_commit=row['sourceCommit'], protocol=row['protocol'])
        if 'pairId' in plan:review['case']['pairId']=plan['pairId']
    m.check_sources(review,Path(__file__))
    channel=OwnedStockChannel(path,digest,digest,'inspect');_MV3_PARENT_CHANNEL=channel
    caught=False;primary=None;cleanup=[];result=None
    try:
        need(channel.receive_targets==targets and channel.wow_primary_target==primary_requested, 'owned_receive_target_source_binding')
        scope=PublicInventoryScope(channel,[{'path':str(path),'sha256':digest}],m.Deadline(plan['valid_until']))
        owner,request,observer=m._prepare_runtime(review,scope,Path(__file__),inventory=True)
        scope.check();before=(copy.deepcopy(owner.engine),copy.deepcopy(owner.supervisor))
        stock_plan=m.decode(m.read_bytes(m.absolute(plan['sources']['stock_plan_path']),private=True))
        decoders=public_receive_decoders(stock_plan,modern=modern) if targets or primary_requested else None
        summary=observer.project_summary(request('GET','/json'))
        networks=observer.project_networks(request('GET','/json/networks'),stock_plan['relays'])
        raw_wallets={coin:request('GET','/json/wallets/'+coin) for coin in assets}
        wallets={coin:public_wallet_projection(raw_wallets[coin],coin,places) for coin,places in zip(assets,precision)}
        receive_targets=public_receive_targets(raw_wallets,plan['expectedReceiveAddressSha256'],decoders) if targets else None
        wow_primary=public_wow_primary_target(raw_wallets['WOW'],decoders) if primary_requested else None
        owner.check();scope.check();need((owner.engine,owner.supervisor)==before, 'owned_inventory_lifetime_changed')
        result={'schema':1,'phase':'inventory','case32':digest,'reviewSha256':digest,'peer':plan['peer'],'enginePid':owner.engine['pid'],
                'observedAt':int(time.time()),'summary':summary,'networks':networks,'wallets':wallets,
                'financialAuthority':False,'settlementConfirmation':'unknown','custodyVerified':False}
        if modern:
            # These facts were captured by the exact actual owner before reads.
            # Reopen them once more after the ordinary wallet observations.
            helper=owner.helper
            result['schema']=2
            result['referenceObservation']=m.modern_reference().actual_projection(review,owner,helper,stock_plan,request)
            result['observedAt']=result['referenceObservation']['observedAt']
        if targets:result['receiveTargets']=receive_targets
        if primary_requested:result['wowPrimary']=wow_primary
        need(channel.phase=='ready', 'inventory_phase_changed');channel.send(result);channel.phase='completed'
    except BaseException as error:caught=True;primary=error
    if caught:
        try:channel.send(owned_child_failure_frame(True,primary,[]))
        except BaseException as error:cleanup.append(error)
    try:channel.close()
    except BaseException as error:cleanup.append(error)
    if caught or cleanup:raise OwnedStockRetirement(caught,primary,cleanup)
    return result


def public_completed_support(plan, review):
    """Exact source-selected completed baseline, never a caller counter allowance."""
    global _PUBLIC_HISTORY
    if 'completed' not in plan:return None
    value=plan['completed']
    need('retired' not in plan, 'mixed_stock_history_requires_separate_review')
    m.exact(value,('source','baseline','independentReview'))
    for ref in value.values():m.exact(ref,('path','sha256'))
    path=Path(__file__).resolve().with_name('verify-basicswap-public-case-history.py')
    raw=m.read_bytes(path,maximum=128*1024)
    need(value['source']=={'path':str(path),'sha256':PUBLIC_HISTORY_SHA}
         and m.sha(raw)==PUBLIC_HISTORY_SHA, 'fixed_public_completed_history_source_required')
    spec=importlib.util.spec_from_file_location('owned_public_completed_history',path)
    module=importlib.util.module_from_spec(spec);exec(compile(raw,str(path),'exec'),module.__dict__)
    _PUBLIC_HISTORY=module
    candidate,refs=module.selected_references(review['case']['case_id'])
    need(value['baseline']==refs['baseline'] and value['independentReview']==refs['independentReview'],
         'source_selected_completed_history_required')
    module.bind_case(candidate,review)
    return module


def public_custody_support(plan):
    global _PUBLIC_RETIREMENT, _PUBLIC_RETIREMENT_CAUSES
    value = plan.get('retired')
    if value is None:
        return None
    m.exact(value, ('source', 'prior'))
    m.exact(value['source'], ('path', 'sha256'))
    path = Path(__file__).resolve().with_name('retire-basicswap-unstarted-case.py')
    source=m.read_bytes(path,maximum=128*1024)
    need(value['source']['path'] == str(path) and m.sha(source) == value['source']['sha256'], 'fixed_unsigned_retirement_source_required')
    need(isinstance(value['prior'], list) and len(value['prior']) <= 8, 'bounded_unsigned_prior_cases_required')
    spec=importlib.util.spec_from_file_location('ordinary_owned_unsigned_retirement',path)
    module=importlib.util.module_from_spec(spec)
    exec(compile(source,str(path),'exec'),module.__dict__)
    module._public_support()
    _PUBLIC_RETIREMENT=module
    _PUBLIC_RETIREMENT_CAUSES={n.value for n in ast.walk(ast.parse(source)) if isinstance(n,ast.Constant) and type(n.value)is str and m.re.fullmatch('[a-z][a-z0-9_]{1,127}',n.value)}
    return module


DEBIAN_STOCK_MODULES = {
    'lib/debian_stock_budget.py': '7ed31f2c1cc035f3f031f8c2c47695a86a207ddb8f8109cfaf5ada30aa9c8c31',
    'lib/basicswap_debian_stock_owner.py': 'a16574de66e9284ee6d0fc9879c77e45f822689d21db313e2498dd3b41eaddc1',
    'lib/basicswap_stock_reference.py': 'd984678fa7065e83d3cd1a8bd9e4ddc4e627837ee4d26cf696d4ceae5b286c82',
    'check-btc-xmr-stock-parent.py': '71b982aaa6044fe271d62ef69847b7e0bea6aefca265d209a615a284066ea7ae',
}


def private_stock_module(name):
    # This child is already hash-bound by the owning budget. Read and compile
    # the exact additional support it admits before opening any signing agent.
    paths = {name: '23f1dc246c64a36d167560d411897d960dc753de7e1d62710d9558178cf2a368'} if name == 'lib/basicswap_ltc_accept_readback.py' else DEBIAN_STOCK_MODULES
    checked = {}
    for module_path, expected in paths.items():
        path = MAKER_PATH.parent / module_path
        raw = m.read_bytes(path, maximum=128 * 1024)
        need(m.sha(raw) == expected, 'debian_stock_support_changed')
        checked[module_path] = raw
    path = MAKER_PATH.parent / name
    spec = importlib.util.spec_from_file_location('reviewed_' + path.stem, path)
    module = importlib.util.module_from_spec(spec)
    exec(compile(checked[name], str(path), 'exec'), module.__dict__)
    return module


debian_stock_module=private_stock_module

def public_owned_context(plan):
    m.exact(plan,('schema','kind','controller','nativeFacts','valid_until') + (('retired',) if 'retired' in plan else ()) + (('completed',) if 'completed' in plan else ()))
    need(plan['schema']==3 and plan['kind']=='ordinary-stock-operation', 'owned_public_plan_required')
    ref=plan['controller'];m.exact(ref,('path','sha256'));raw=m.read_bytes(m.absolute(ref['path']),private=True)
    need(m.sha(raw)==ref['sha256'], 'owned_public_review_changed');review=m.decode(raw)
    need(m.canonical(review)==raw, 'canonical_review_required')
    side=review.get('case',{}).get('stock_side')
    budget = private_stock_module('lib/debian_stock_budget.py') if review.get('schema') == 5 and review.get('case', {}).get('pairId') == 'btc-xmr' else None
    if budget is not None and budget.uses_debian_reference(review,m):
        budget.validate_controller(review,m)
    else:
        m.validate_public_case(review,side)
    need(review['case']['valid_until']==plan['valid_until'], 'owned_public_deadline_changed')
    need(side=='Maker' or m.public_mapping(review['case'])[-1] or review['schema']==5, 'owned_public_cell_required')
    operation=review['action']['operation']
    if operation=='publish':need(plan['nativeFacts'] is None, 'publication_precedes_native_case')
    else:
        facts=plan['nativeFacts'];m.exact(facts,('path','sha256'))
        need(m.sha(m.read_bytes(m.absolute(facts['path']),private=True))==facts['sha256'], 'owned_native_facts_changed')
        if review['schema']==5:m.modern_reference().native_case_association(review,facts)
    public_completed_support(plan,review)
    m.check_sources(review,Path(__file__) if side=='Taker' else None)
    need(m.sha(m.read_bytes(MAKER_PATH))==MAKER_SHA, 'fixed_maker_support_changed')
    public_custody_support(plan)
    return review


class PublicOwnedJournal:
    """Parent liveness and exact public inputs rechecked by the existing journal's writes and auth."""
    def check(self):
        self.channel.check()
        for ref in self.public_refs:
            need(m.sha(m.read_bytes(m.absolute(ref['path']),private=True))==ref['sha256'], 'owned_public_input_changed')
        return super().check()


class PublicMakerJournal(PublicOwnedJournal,m.Journal):
    def __init__(self,review,channel,refs):
        self.channel,self.public_refs=channel,refs
        super().__init__(review)


class PublicTakeJournal(PublicOwnedJournal,TakeJournal):
    def __init__(self,review,digest,home,channel,refs):
        self.channel,self.public_refs=channel,refs
        target=home/'Library'/'Application Support'/('Smirk-stock-taker-'+review['case']['case_id'])
        if getattr(channel,'pre_intent_resume',None) is None or not target.exists():
            super().__init__(review['case']['case_id'],digest,home)
            return
        # Only the authenticated parent channel can select this exact pre-intent reopen.
        channel.check();m.no_links(target);info=target.lstat()
        need(stat.S_ISDIR(info.st_mode) and info.st_uid==os.getuid() and stat.S_IMODE(info.st_mode)==0o700, 'private_stock_taker_parent_required')
        self.path=target;self.identity=(info.st_dev,info.st_ino);self.leased=False;self.uncertain=False
        self.fd=os.open(target,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            self.binding={'schema':1,'case_id':review['case']['case_id'],'review_sha256':digest}
            need(set(os.listdir(self.fd)) <= {'binding.json','runtime-owner.json'} and self.read('binding.json')==self.binding, 'public_take_pre_intent_resume_required')
            self.lease_identity=self.write('author.lease',{'pid':os.getpid()});self.leased=True;self.check()
        except BaseException:
            os.close(self.fd);self.fd=None;raise


def validate_private_p8_terminal_snapshot(snapshot):
    refund_keys = ('refundedOfferId28', 'refundedBidId28')
    has_refund = any(key in snapshot for key in refund_keys)
    m.exact(snapshot, ('offerCount', 'bidCount', 'transactionCount', 'sha256')
            + (refund_keys if has_refund else ()))
    need(not has_refund or all(isinstance(snapshot[key], str) and m.ID.fullmatch(snapshot[key])
                               for key in refund_keys), 'private_p8_terminal_refund_identity')
    need(all(type(snapshot[key]) is int and 0 <= snapshot[key] <= 16
             for key in ('offerCount', 'bidCount', 'transactionCount'))
         and snapshot['offerCount'] > 0 and snapshot['bidCount'] > 0
         and isinstance(snapshot['sha256'], str) and m.HEX.fullmatch(snapshot['sha256']),
         'private_p8_terminal_snapshot_schema')


def private_p8_terminal_snapshot(connection, offers, bids, now, snapshot):
    validate_private_p8_terminal_snapshot(snapshot)
    offer_ids = {row[0] for row in offers}
    need(len(offers) == len(offer_ids) == snapshot['offerCount']
         and all(row[1:5] == (4, 1, 1, 8) and row[6] <= now for row in offers),
         'private_p8_history_not_terminal')
    timed_out = set()
    bid_ids = set()
    for row in bids:
        bid_id, offer_id, state, active, sent, received, in_progress, protocol, _, expires = row
        need(offer_id in offer_ids and (active, sent, received, protocol) == (1, 0, 1, 8)
             and state in (21, 22, 31) and in_progress in (0, None)
             and expires <= now, 'private_p8_history_not_terminal')
        bid_ids.add(bid_id)
        if state == 21:
            timed_out.add(bid_id)
    need(len(bids) == len(bid_ids) == snapshot['bidCount'], 'private_p8_history_inventory')
    if 'refundedBidId28' in snapshot:
        refund_bid = bytes.fromhex(snapshot['refundedBidId28'])
        refund_offer = bytes.fromhex(snapshot['refundedOfferId28'])
        need(refund_bid in timed_out and any(row[:2] == (refund_bid, refund_offer) for row in bids),
             'private_p8_terminal_refund_identity')

    transactions = connection.execute(
        'SELECT bid_id, tx_type, state, txid, vout, script, tx_data, chain_height, conf, '
        'spend_txid, spend_n, block_hash, block_height, block_time, state_time, states, tx_fee '
        'FROM transactions ORDER BY bid_id, tx_type LIMIT 17'
    ).fetchall()
    # A timed-out 0.19.2 reverse bid can retain the unsigned lock record.
    # Only TX_NONE (1) of XMR_SWAP_A_LOCK (7) on that exact bid is admissible.
    need(len(transactions) == snapshot['transactionCount']
         and len({row[0] for row in transactions}) == len(transactions)
         and all(row[0] in timed_out and row[1:3] == (7, 1)
                 and all(row[index] is None for index in (7, 8, 9, 10, 11, 12, 13))
                 for row in transactions), 'private_p8_history_pending_work')
    normalized = lambda rows: [[value.hex() if isinstance(value, bytes) else value
                               for value in row] for row in rows]
    digest = m.sha(m.canonical([normalized(rows) for rows in (offers, bids, transactions)]))
    need(digest == snapshot['sha256'], 'private_p8_history_rows_changed')
    return offer_ids, bid_ids


def private_p8_quiet_history(channel, owner, action, now, history):
    """Verify the reviewed terminal peer history without writing to stock."""
    owner.check()
    profile = Path(owner.profile)
    db = profile / 'db.sqlite'
    m.no_links(db)

    def identity(path):
        node = path.lstat()
        need(stat.S_ISREG(node.st_mode) and node.st_uid == os.getuid()
             and stat.S_IMODE(node.st_mode) == 0o600 and node.st_nlink == 1
             and 0 < node.st_size <= 512 * 1024 * 1024, 'private_p8_history_database')
        return node.st_dev, node.st_ino

    expected = (history['device'], history['inode'])
    need(identity(db) == expected, 'private_p8_history_database_changed')
    journal, wal, shm = [Path(str(db) + suffix) for suffix in ('-journal', '-wal', '-shm')]
    need(not os.path.lexists(journal) and (not os.path.lexists(wal) or os.path.lexists(shm)),
         'private_p8_history_database_journal')
    for sidecar in (wal, shm):
        if os.path.lexists(sidecar):
            identity(sidecar)

    through = time.monotonic() + 2
    db_uri = 'file:' + quote(str(db), safe='/') + '?mode=ro'
    try:
        connection = sqlite3.connect(db_uri, uri=True, timeout=.2)
        try:
            connection.execute('PRAGMA query_only=ON')
            connection.set_progress_handler(lambda: int(time.monotonic() > through), 1000)
            connection.execute('BEGIN')
            versions = connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
            need(len(versions) == 2 and dict(versions) == {'db_version': 42, 'db_data_version': 11},
                 'private_p8_history_database_versions')
            snapshot = history.get('terminalSnapshot')
            pending_tables = ('actions', 'prefunded_transactions', 'wallet_locked_utxos',
                              'wallet_pending_txs', 'automationlinks')
            if snapshot is None:
                pending_tables += ('transactions',)
            for table in pending_tables:
                need(connection.execute('SELECT COUNT(*) FROM ' + table).fetchone() == (0,),
                     'private_p8_history_pending_work')
            offers = connection.execute(
                'SELECT offer_id,state,active_ind,was_sent,protocol_version,created_at,expire_at,coin_from,coin_to,bid_reversed FROM offers ORDER BY offer_id LIMIT 18'
            ).fetchall()
            bids = connection.execute(
                'SELECT bid_id,offer_id,state,active_ind,was_sent,was_received,in_progress,protocol_version,created_at,expire_at FROM bids ORDER BY bid_id LIMIT 18'
            ).fetchall()

            def normalized(row):
                return [value.hex() if isinstance(value, bytes) else value for value in row]

            accepting = action['operation'] == 'accept'
            retired_bid_ids = set()
            live_ids = None
            if accepting:
                offer_id, bid_id = (bytes.fromhex(action[key]) for key in ('offer_id', 'bid_id'))
                live = [row for row in offers if row[0] == offer_id]
                incoming = [row for row in bids if row[0] == bid_id and row[1] == offer_id]
                need(len(live) == len(incoming) == 1 and live[0][2:5] == (1, 1, 8) and live[0][6] > now
                     and incoming[0][2:6] == (3, 1, 0, 1) and incoming[0][6] in (0, None)
                     and incoming[0][7] == 8 and incoming[0][9] > now, 'private_p8_history_current_bid')
                offers.remove(live[0])
                bids.remove(incoming[0])
                live_ids = (offer_id, bid_id)
            if snapshot is not None:
                offer_ids, bid_ids = private_p8_terminal_snapshot(connection, offers, bids, now, snapshot)
            else:
                retired_states = [(key, state) for key, state in
                                  (('expiredBidSha256', 31), ('abandonedBidSha256', 22)) if key in history]
                need(not retired_states or accepting, 'private_p8_history_continuation_requires_accept')
                need(len(offers) == 1 and len(bids) == 1 + len(retired_states), 'private_p8_history_inventory')
                for key, state in retired_states:
                    retired = [row for row in bids if row[1] == offer_id
                               and m.sha(m.canonical(normalized(row))) == history[key]]
                    need(len(retired) == 1 and retired[0][2:6] == (state, 1, 0, 1)
                         and retired[0][7] == 8, 'private_p8_history_previous_bid_not_terminal')
                    prior = retired[0]
                    if state == 31:
                        need(prior[6] in (0, None) and prior[9] <= now,
                             'private_p8_history_previous_bid_not_expired')
                    else:
                        need(prior[6] == 0, 'private_p8_history_abandoned_bid_in_progress')
                    retired_bid_ids.add(prior[0])
                    bids.remove(prior)
                old_offer, old_bid = offers[0], bids[0]
                need(old_bid[1] == old_offer[0] and old_offer[1:5] == (4, 1, 1, 8)
                     and old_bid[2:8] == (21, 1, 0, 1, 0, 8)
                     and old_offer[6] < now and old_bid[9] < now, 'private_p8_history_not_terminal')
                need(m.sha(m.canonical([normalized(old_offer), normalized(old_bid)])) == history['rowsSha256'],
                     'private_p8_history_rows_changed')
                offer_ids, bid_ids = {old_offer[0]}, {old_bid[0], *retired_bid_ids}
            historical_counts = {'num_sent_offers': len(offer_ids), 'num_recv_bids': len(bid_ids)}
            if live_ids is not None:
                offer_ids.add(live_ids[0])
                bid_ids.add(live_ids[1])
            for table, key, expected_ids in (('sentoffers', 'offer_id', offer_ids),
                    ('xmr_offers', 'offer_id', offer_ids), ('xmr_swaps', 'bid_id', bid_ids)):
                actual = connection.execute('SELECT ' + key + ' FROM ' + table + ' LIMIT 18').fetchall()
                need(len(actual) == len(expected_ids) and {row[0] for row in actual} == expected_ids,
                     'private_p8_history_related_rows_changed')
        finally:
            connection.close()
    except sqlite3.Error:
        raise Refusal('private_p8_history_snapshot_unavailable') from None
    need(identity(db) == expected, 'private_p8_history_database_changed')
    owner.check()
    # Budget and authenticated POST guards stay with the original private channel.
    channel.check()
    return historical_counts


def stock_bid_observation_deadline(valid_until):
    # A completed acceptance can need several blocks before its terminal state.
    # This deadline is used only for authenticated GETs after the accept result.
    deadline = m.Deadline(valid_until)
    deadline.end = time.monotonic() + min(4 * 60 * 60, valid_until - time.time())
    deadline.check()
    return deadline


def run_owned_public_child(path,digest,plan):
    global _MV3_PARENT_CHANNEL
    review=public_owned_context(plan);case=review['case'];operation=review['action']['operation']
    channel=OwnedStockChannel(path,digest,case['case_id'],operation);_MV3_PARENT_CHANNEL=channel
    if case.get('pairId') == 'btc-xmr' and review['schema'] == 5:
        budget = private_stock_module('lib/debian_stock_budget.py')
        if budget.uses_debian_reference(review,m):
            return budget.run_owned_child(sys.modules[__name__], path, digest, plan, review, channel)
    journal=None;caught=False;primary=None;cleanup=[];result=None
    try:
        custody=public_custody_support(plan)
        completed=public_completed_support(plan,review)
        refs=[{'path':str(path),'sha256':digest},plan['controller']]+([] if plan['nativeFacts'] is None else [plan['nativeFacts']])
        if review['schema']==5:refs.append(review['referenceEvidence'])
        if completed is not None:refs += [plan['completed']['baseline'],plan['completed']['independentReview']]
        if case['stock_side']=='Maker':journal=PublicMakerJournal(review,channel,refs)
        else:journal=PublicTakeJournal(review,digest,Path(pwd.getpwuid(os.getuid()).pw_dir),channel,refs)
        owner,request,ready,deadline,authorization,project,relays=m._prepare_runtime(review,journal,Path(__file__) if case['stock_side']=='Taker' else None)
        retained=[];current_bid=None;original_request=request;runtime=None
        if custody is not None or completed is not None:
            stock_plan=m.decode(m.read_bytes(m.absolute(review['sources']['stock_plan_path']),private=True))
            runtime=custody.public_runtime_owner(owner,review,stock_plan) if custody is not None else completed.runtime_owner(owner,review,stock_plan,m)
            if journal.exists('runtime-owner.json'):
                need(journal.read('runtime-owner.json')==runtime, 'retained_runtime_owner_changed')
            else:journal.write('runtime-owner.json',runtime)
            journal.public_refs.append({'path':str(journal.path/'runtime-owner.json'),'sha256':m.sha(m.canonical(runtime))})
        def unsigned_check():
            if custody is None or not plan['retired']['prior']:return None
            need(custody.public_runtime_owner(owner,review,stock_plan)==runtime, 'current_runtime_owner_changed')
            retained=custody.public_unsigned_inputs(plan['retired']['prior'],review,Path(pwd.getpwuid(os.getuid()).pw_dir))
            facts=custody.public_unsigned_database(Path(owner.profile),retained,review,owner,current_bid)
            return facts
        def checked_request(method,endpoint,body=None):
            value=original_request(method,endpoint) if body is None else original_request(method,endpoint,body)
            if method=='GET' and endpoint=='/json' and custody is not None and plan['retired']['prior']:
                unsigned_check()
                need(isinstance(value,dict) and type(value.get('num_sent_offers')) is int and value['num_sent_offers']>=len(plan['retired']['prior']), 'retained_offer_summary_unknown')
                value=dict(value);value['num_sent_offers']-=len(plan['retired']['prior'])
            return value
        quiet_history = getattr(channel, 'quiet_history', None)
        if quiet_history:
            need(review['schema'] == 5 and case['case_id'] == quiet_history['case32']
                 and case['peer'] == 'peer-a' and case.get('pairId', 'ltc-wow') == 'ltc-wow'
                 and case['stock_side'] == 'Maker' and case['direction'] == 'WowForLtc'
                 and custody is None and completed is None, 'private_p8_history_scope')

        def history_snapshot():
            return private_p8_quiet_history(channel, owner, review['action'], deadline.check(), quiet_history)

        def quiet_summary(method, endpoint, body=None):
            value = checked_request(method, endpoint, body)
            if method == 'GET' and endpoint == '/json':
                historical_counts = history_snapshot()
                need(isinstance(value, dict) and all(type(value.get(key)) is int and value[key] >= count
                     for key, count in historical_counts.items()), 'private_p8_history_summary_changed')
                value = dict(value)
                for key, count in historical_counts.items():
                    value[key] -= count
            return value

        request=quiet_summary if quiet_history else checked_request
        def completed_ready(stage):
            module=public_completed_support(plan,review)
            candidate,_=module.load_for_successor(case['case_id'])
            journal.check();owner.check()
            need(module.runtime_owner(owner,review,stock_plan,m)==runtime, 'current_completed_runtime_changed')
            summary=request('GET','/json');version=request('GET','/json/updatestatus')
            need(isinstance(version,dict) and version.get('current_version')==('0.19.2' if review['schema']==5 else '0.19.0'), 'stock_version_unknown')
            rows=module.snapshot_public_rows(candidate,owner,review,stock_plan,m)
            proof=module.assert_stage(candidate,rows,summary,case,stage,review['action'].get('offer_id'),
                review['action'].get('bid_id') if operation=='accept' else current_bid)
            m.check_network_wallets(case,request,project,relays)
            journal.check();owner.check()
            need(module.runtime_owner(owner,review,stock_plan,m)==runtime, 'current_completed_runtime_changed')
            # Reread exact selected evidence after network work and before reporting its proof.
            module.selected_references(case['case_id'])
            return {'schema':1,'kind':'ordinary-stock-completed-history-custody','case_id':case['case_id'],
                'operation':operation,'baseline_sha256':plan['completed']['baseline']['sha256'],
                'independent_review_sha256':plan['completed']['independentReview']['sha256'],
                'runtime_sha256':m.sha(m.canonical(runtime)),'snapshot_sha256':m.sha(m.canonical(rows)),
                'prior_case_ids':sorted(old['case_id'] for old in candidate['prior']),
                'prior_offer_ids':sorted(old['offer_id'] for old in candidate['prior']),
                'stage':stage,'expected_summary':proof['expected_summary'],
                'financial_authority':False,'reservations_released':False}
        def before_post():
            if quiet_history:history_snapshot()
            facts=unsigned_check();proof_digest=None
            if completed is not None:
                proof=completed_ready(operation if case['stock_side']=='Maker' else 'new_offer')
                journal.write(operation+'.custody.json',proof)
                proof_digest=m.sha(m.read_bytes(journal.path/(operation+'.custody.json'),private=True))
                journal.public_refs.append({'path':str(journal.path/(operation+'.custody.json')),'sha256':proof_digest})
            if facts is not None:
                proof={'schema':1,'kind':'ordinary-stock-unsigned-custody','case_id':case['case_id'],'operation':operation,
                       'retained_sha256':m.sha(m.canonical(plan['retired'])),'runtime_sha256':m.sha(m.canonical(runtime)),
                       **facts,'financial_authority':False,'reservations_released':False}
                journal.write(operation+'.custody.json',proof)
                proof_digest=m.sha(m.read_bytes(journal.path/(operation+'.custody.json'),private=True))
                journal.public_refs.append({'path':str(journal.path/(operation+'.custody.json')),'sha256':proof_digest})
            channel.before_post(journal,proof_digest) if proof_digest is not None else channel.before_post(journal)
        # Exact network selection is public plan evidence, independently rechecked by the parent.
        if plan['nativeFacts'] is not None:
            facts=m.decode(m.read_bytes(m.absolute(plan['nativeFacts']['path']),private=True))
            need(mv3_relay_urls_match(relays,facts['relayUrls']), 'owned_public_relays_changed')
        if case['stock_side']=='Maker':
            if completed is not None:ready=completed_ready
            elif custody is not None or quiet_history is not None:ready=lambda operation:m.check_readiness(case,operation,request,project,relays)
            def guarded_request(method,endpoint,body=None):
                if method=='POST':before_post()
                return request(method,endpoint,body)
            readback = {}
            if channel.observe_bid and quiet_history and review['schema'] == 5 and case.get('pairId', 'ltc-wow') == 'ltc-wow':
                def observe(sender):
                    return private_stock_module('lib/basicswap_ltc_accept_readback.py').observe(m,channel,owner,journal,review,deadline,request,sender,quiet_history)
                readback['readback_acceptance'] = observe
            result=m.execute_action(review,digest,journal,guarded_request,ready,deadline,**readback)
        else:
            def post(body):
                nonlocal current_bid
                before_post()
                value=post_bid(owner,authorization,deadline,body,journal.check,case['direction'])
                if isinstance(value,dict) and isinstance(value.get('bid_id'),str) and m.ID.fullmatch(value['bid_id']):current_bid=value['bid_id']
                return value
            ready=completed_ready if completed is not None else lambda stage:public_taker_readiness(case,stage,request,project,relays)
            result=execute_public_take(review,journal,request,post,ready,deadline)
        channel.complete(result)
        if channel.observe_bid:
            need(review['schema']==5 and operation=='accept','owned_status_modern_accept_required')
            # Offer/bid TTL bounded POST admission, not subsequent read-only observation.
            # The original reviewed case deadline still bounds this entire session.
            observation_deadline=stock_bid_observation_deadline(case['valid_until'])
            for observation in range(5760):
                journal.check();m.check_sources(review,Path(__file__) if case['stock_side']=='Taker' else None);observation_deadline.check()
                raw_status=m.exchange(owner,authorization,observation_deadline,'GET','/json/bids/'+review['action']['bid_id'])
                value=public_bid_status(raw_status,review,review['action']['bid_id'],int(time.time()),result['bid_sender_address'])
                channel.send(value)
                if value['completed']:break
                time.sleep(15)
            else:raise Refusal('public_status_observation_bound')
    except BaseException as error:caught=True;primary=error
    if journal is not None:
        try:journal.close()
        except BaseException as error:cleanup.append(error)
    if caught or cleanup:
        try:channel.send(owned_child_failure_frame(caught,primary,cleanup))
        except BaseException as error:cleanup.append(error)
    try:channel.close()
    except BaseException as error:cleanup.append(error)
    if caught or cleanup:raise OwnedStockRetirement(caught,primary,cleanup)
    return result


def mv3_inventory_module():
    global _MV3_MODULE
    path=Path(__file__).resolve().with_name('observe-basicswap-wallet-inventory.py')
    need(m.sha(m.read_bytes(path))==INVENTORY_SHA, 'current_stock_inventory_source_changed')
    _MV3_MODULE=m.load_module('mv3_stock_known_inventory',str(path));return _MV3_MODULE


def mv3_take_context(review,own_sha,now):
    need(type(review)is dict and 'inventory' in review, 'current_inventory_reference_required')
    base={k:v for k,v in review.items()if k!='inventory'};inventory=mv3_inventory_module();p=inventory.mv3_stock_module()
    context=p.mv3_inputs(base,own_sha,now,'take_mv3_stock_once');context['review']=review;context['module']=p;context['inventory_module']=inventory;context['history']=inventory.mv3_history(context)
    context['inputs']['additional_refs']+=context['history']['refs']
    refs=review['inventory'];m.exact(refs,('source','review','intent','completion','max_age_seconds'));m.integer(refs['max_age_seconds'],1,300)
    need(refs['source']['sha256']==INVENTORY_SHA, 'current_mv3_inventory_source_required');qualified_inventory_source(refs['source'])
    iv=m.decode(referenced(refs['review']));intent=m.decode(referenced(refs['intent']));done=m.decode(referenced(refs['completion']))
    need(iv.get('schema')==2 and iv.get('operation')=='observe_mv3_stock_inventory' and iv.get('source_sha256')==INVENTORY_SHA
         and all(iv.get(k)==base.get(k)for k in base if k not in ('operation','source_sha256','reviewed_at','valid_until')), 'inventory_case_budget_or_original_peer_changed')
    need(intent.get('schema')==2 and intent.get('operation')=='observe_mv3_stock_inventory' and intent.get('case32')==context['case']['case32']
         and intent.get('review_sha256')==refs['review']['sha256'] and done.get('review_sha256')==refs['review']['sha256']
         and done.get('case_export_sha256')==base['case_export']['sha256'] and done.get('source_sha256')==INVENTORY_SHA
         and done.get('stock_profile_node')==base['stock']['profile_node'] and done.get('accepted_socket_before_auth')is True
         and done.get('financial_authority')is False and done.get('live_campaign_lease_verified')is False, 'source_inventory_readbacks_changed')
    at=inventory_time(done.get('observed_at'));need(iv['reviewed_at']<=at<=now and now-at<=refs['max_age_seconds'] and now<iv['valid_until'] and review['valid_until']<=iv['valid_until'], 'current_inventory_expired')
    wallet=done['wallet'];wanted=int(context['case']['proposal']['amount_to'])+int(context['budget']['own']['WOW']['intent']['maxSourceFee'])
    need(nonnegative_atoms(wallet.get('unlocked_atoms'))>=wanted and wallet.get('cached_unlocked_covers_requested_atoms')is True, 'stock_wow_principal_and_fee_unavailable')
    context['inventory']=done;context['inventory_expires_at']=at+refs['max_age_seconds'];context['inputs']['additional_refs']+=list(refs[k]for k in ('source','review','intent','completion'));return context


def mv3_offer_check(raw,context,now):
    need(type(raw)is list and len(raw)==1 and type(raw[0])is dict, 'one_current_received_offer_required')
    o=raw[0];case=context['case'];p=case['proposal'];helper=context['module']
    need(o.get('offer_id')==case['offer']['offerId28'] and o.get('coin_from')=='Litecoin' and o.get('coin_to')=='Wownero'
         and type(o.get('swap_type'))is int and o['swap_type']==5 and o.get('message_nets')=='nostr'
         and o.get('addr_from')==helper.stock_smsg_address(case['offer']['sender33'])
         and o.get('addr_to')==helper.stock_smsg_address(case['discoveryRecipient33']), 'public_discovery_offer_identity_changed')
    need(all(k in o for k in ('is_public','is_own_offer','is_expired','is_revoked','rate_negotiable','amount_negotiable'))
         and m.flag(o.get('is_public')) and not m.flag(o.get('is_own_offer')) and not m.flag(o.get('is_expired'))
         and not m.flag(o.get('is_revoked')) and not m.flag(o.get('rate_negotiable')) and not m.flag(o.get('amount_negotiable'))
         and 'auto_accept_type'in o and (o['auto_accept_type']is None or type(o['auto_accept_type'])is int and o['auto_accept_type']==0), 'current_received_offer_policy_changed')
    need(m.atoms(o.get('amount_from'),8)==int(p['amount_from']) and m.atoms(o.get('min_bid_amount'),8)==int(p['amount_from'])
         and m.atoms(o.get('amount_to'),11)==int(p['amount_to']), 'current_received_offer_amount_changed')
    sequence=((int(p['lock_value'])+511)//512)|(1<<22)
    need(all(type(o.get(k))is int and o[k]==sequence for k in ('lock_time_1','lock_time_2'))
         and type(o.get('feerate_from'))is int and type(o.get('feerate_to'))is int and o['feerate_from']==int(p['fee_from']) and o['feerate_to']==int(p['fee_to']), 'current_received_offer_lock_or_fee_changed')
    need(type(o.get('created_at'))is int and type(o.get('expire_at'))is int and o['created_at']<=now<o['expire_at']
         and o['expire_at']==int(case['offer']['validUntil']) and o['expire_at']-o['created_at']==int(p['time_valid']), 'current_offer_time_changed')
    return o['expire_at']


def mv3_relay_urls_match(original, actual):
    """Only the empty WebSocket root path and '/' are equivalent."""
    def identity(raw):
        if (type(raw)is not str or not raw or len(raw)>2048 or any(ord(c)<=32 or ord(c)==127 for c in raw)
                or any(c in raw for c in ('?', '#', '\\'))):return None
        try:
            parsed=urlsplit(raw)
            if (parsed.scheme not in ('ws','wss') or not raw.startswith(parsed.scheme+'://') or not parsed.netloc
                    or not parsed.hostname or parsed.username is not None or parsed.password is not None):return None
            parsed.port
        except ValueError:return None
        return raw+'/' if parsed.path=='' else raw
    if type(original)not in(list,tuple) or type(actual)is not list:return False
    left=[identity(value)for value in original];right=[identity(value)for value in actual]
    return None not in left and None not in right and left==right


def prepare_mv3_runtime(context,journal):
    """Original Mac owner and fixed transports, no permission inferred from public references."""
    need(sys.platform=='darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0]==0, 'macos_with_disabled_core_dumps_required')
    review=context['review'];p=context['module'];inputs=context['inputs'];stock=review['stock'];plan=inputs['plan'];modules=p.support_modules(inputs)
    helper,observer=modules['lifecycle'],modules['observer'];helper.check(plan)
    need(observer.HELPER_SHA==p.SUPPORT['lifecycle'] and observer.PLAN_SHA==stock['plan']['sha256'] and mv3_relay_urls_match(plan['relays'],context['case']['relayUrls']), 'original_stock_owner_or_relays_changed')
    owner=observer.ConnectedOwner(helper,plan,'peer-b',stock['engine']['pid'])
    need(owner.engine==stock['engine'] and owner.supervisor==stock['supervisor'], 'original_controller_lifetime_changed')
    deadline=m.Deadline(review['valid_until']);bound_inventory_deadline(deadline,context['inventory_expires_at'])
    initial_database=context['inventory']['database'];inv=context['inventory_module']
    refs=list(review['sources'].values())+[stock['plan'],stock['configuration_complete'],review['history']['e655_completion'],review['campaign_snapshot']]+inputs['additional_refs']
    nodes={Path(ref['path']):p.identity(Path(ref['path']).lstat())for ref in refs}
    def current():
        need(m.sha(m.read_bytes(Path(__file__),maximum=128*1024))==review['source_sha256'], 'fixed_owned_child_source_changed')
        if _MV3_PARENT_CHANNEL is not None:
            need(type(_MV3_PARENT_CHANNEL)is OwnedStockChannel, 'fixed_owned_channel_required');_MV3_PARENT_CHANNEL.check()
        deadline.check();journal.check();owner.check()
        for ref in refs:p.reference(ref)
        need(all(p.identity(path.lstat())==node for path,node in nodes.items()), 'current_stock_inputs_changed')
        m.no_links(Path(stock['profile']));node=Path(stock['profile']).lstat()
        need(stat.S_ISDIR(node.st_mode) and node.st_uid==os.getuid() and stat.S_IMODE(node.st_mode)==0o700
             and stock['profile_node']=={'device':str(node.st_dev),'inode':str(node.st_ino)}, 'original_stock_profile_changed')
        p.mv3_budget(review,context['case']);deadline.check()
    def authorization():
        current();helper.validate_retained_config(Path(stock['profile']),stock['plan']['sha256'])
        auth=helper.read_private(Path(stock['profile'])/'local-controller-auth.json');password=auth.get('http_password')
        need(type(password)is str and password.isascii() and 20<=len(password)<=128, 'generated_controller_auth_invalid')
        return 'Basic '+base64.b64encode((':'+password).encode()).decode()
    def request(method,path):
        need(method=='GET' and(path in('/json','/json/updatestatus','/json/networks')or path=='/json/offers/'+context['case']['offer']['offerId28']+'?with_extra_info=true'
             or m.re.fullmatch('/json/bids/[0-9a-f]{56}',path)), 'fixed_mv3_stock_get_required')
        current();return m.exchange(owner,authorization,deadline,method,path)
    def ready(bid_id):
        current();snapshot=inv.mv3_snapshot(context,inv.Budget(),bid_id);deadline.check()
        need(snapshot['local_smsg_address']==initial_database['local_smsg_address'], 'original_stock_local_sender_changed')
        if bid_id is None:need(snapshot==initial_database, 'stock_inventory_changed_before_bid')
        summary=request('GET','/json');wanted={'num_network_offers':1,'num_sent_active_offers':0,'num_swapping':0,'num_watched_outputs':0,
          'num_sent_active_bids':int(bid_id is not None),'num_recv_active_bids':0,'num_available_bids':0,'num_sent_offers':2,'num_recv_bids':1,'num_sent_bids':int(bid_id is not None)}
        need(type(summary)is dict and summary.get('network')=='mainnet' and all(type(summary.get(k))is int and summary[k]==v for k,v in wanted.items()), 'current_stock_readiness_changed')
        version=request('GET','/json/updatestatus');need(type(version)is dict and version.get('current_version')=='0.19.0', 'stock_version_unknown')
        networks=request('GET','/json/networks');need(type(networks)is list, 'stock_network_shape_unknown');net=observer.project_networks(networks,plan['relays'])
        need(net['enabled']and net['active']and not net['key_pending_restart']and not net['restart_required']and net['relays_receiving']>0
             and all(v['connected']and v['receiving']for v in net['relays'])and all(v.get('type')=='nostr'or v.get('enabled')is False for v in networks), 'isolated_nostr_readiness_unknown')
        current()
    post=lambda body:post_bid(owner,authorization,deadline,body,current)
    return request,post,ready,deadline


def execute_mv3_once(context,journal,request,post,ready,deadline):
    """Fixed one-POST body, reachable from a future genuine budget-owning operator only."""
    need(not journal.exists('take.intent.json') and not journal.exists('take.receipt.json'), 'stock_taker_operation_already_attempted')
    ready(None);now=deadline.check();case=context['case'];expires=mv3_offer_check(request('GET','/json/offers/'+case['offer']['offerId28']+'?with_extra_info=true'),context,now)
    deadline.narrow(expires);ttl=min(int(case['proposal']['time_valid']),deadline.valid_until-deadline.check());need(ttl>=600, 'insufficient_bid_admission_remaining')
    body={'offer_id':case['offer']['offerId28'],'addr_from':context['inventory']['database']['local_smsg_address'],
          'amount_from':m.decimal(case['proposal']['amount_from'],8),'amount_to':m.decimal(case['proposal']['amount_to'],11),'valid_for_seconds':ttl}
    journal.begin_take(body);deadline.check();ready(None)
    if _MV3_PARENT_CHANNEL is not None:
        need(type(_MV3_PARENT_CHANNEL)is OwnedStockChannel, 'fixed_owned_channel_required');_MV3_PARENT_CHANNEL.before_post(journal)
    ack=post(body)
    need(type(ack)is dict and set(ack)=={'bid_id'} and type(ack['bid_id'])is str and m.ID.fullmatch(ack['bid_id']) and ack['bid_id']!='0'*56, 'bid_acknowledgement_unknown')
    bid_id=ack['bid_id'];bid=request('GET','/json/bids/'+bid_id)
    need(type(bid)is dict and bid.get('offer_id')==body['offer_id'] and bid.get('coin_from')=='Litecoin' and bid.get('coin_to')=='Wownero'
         and bid.get('addr_from')==body['addr_from'] and bid.get('message_nets')=='nostr' and all(k in bid for k in ('was_sent','was_received','reverse_bid','bid_state_ind')) and m.flag(bid.get('was_sent'))
         and (bid['was_received']is None or bid['was_received']is False or type(bid['was_received'])is int and bid['was_received']==0) and not m.flag(bid.get('reverse_bid')) and type(bid['bid_state_ind'])is int and bid['bid_state_ind']==1
         and m.atoms(bid.get('amt_from'),8)==int(case['proposal']['amount_from']) and m.atoms(bid.get('amt_to'),11)==int(case['proposal']['amount_to']), 'actual_sent_bid_readback_changed')
    created=m.integer(bid.get('created_at'),1,deadline.check()+600);need(type(bid.get('expired_at'))is int and bid['expired_at']-created==ttl and bid['expired_at']>deadline.check(), 'actual_bid_expiry_changed')
    ready(bid_id);journal.finish_take(body['offer_id'],bid_id)
    return {'operation':'take','offer_id':body['offer_id'],'bid_id':bid_id,'stock_acknowledgement_only':True,'maker_receipt_verified':False,'settlement_verified':False,'financial_authority':False}


def public_taker_readiness(case, stage, request, project_networks, relays, retained_checked=False):
    need(not retained_checked and stage in ('new_offer', 'new_sent_bid'), 'fresh_public_taker_case_required')
    summary = request('GET', '/json')
    need(isinstance(summary, dict) and summary.get('network') == 'mainnet', 'stock_network_unknown')
    version = request('GET', '/json/updatestatus')
    need(isinstance(version, dict) and version.get('current_version') == ('0.19.2' if case.get('protocol')==8 and case.get('source_commit')==m.modern_reference().reference()['sourceCommit'] else '0.19.0'), 'stock_version_unknown')
    sent = int(stage == 'new_sent_bid')
    expected = {'num_network_offers': 1, 'num_sent_offers': 0, 'num_sent_active_offers': 0,
                'num_sent_bids': sent, 'num_sent_active_bids': sent, 'num_recv_bids': 0,
                'num_recv_active_bids': 0, 'num_available_bids': 0, 'num_swapping': 0, 'num_watched_outputs': 0}
    need(all(type(summary.get(key)) is int and summary[key] == count for key, count in expected.items()), 'fresh_public_taker_history_or_work_changed')
    m.check_network_wallets(case, request, project_networks, relays)


def public_bid_body(case, offer_id, ttl):
    source, target, _, _, _, _, source_places, target_places, _ = m.public_mapping(case)
    return {'offer_id': offer_id, 'addr_from': case['local_messaging_address'],
            'amount_from': m.decimal(case[source + '_atoms'], source_places),
            'amount_to': m.decimal(case[target + '_atoms'], target_places), 'valid_for_seconds': ttl}


def public_bid_check(raw, bid_id, case, offer_id, ttl, now):
    source, target, _, _, source_name, target_name, source_places, target_places, reverse = m.public_mapping(case)
    need(isinstance(bid_id, str) and m.ID.fullmatch(bid_id) and bid_id != '0' * 56 and isinstance(raw, dict), 'exact_public_bid_required')
    need(raw.get('offer_id') == offer_id and raw.get('coin_from') == source_name and raw.get('coin_to') == target_name
         and raw.get('addr_from') == case['local_messaging_address'] and raw.get('message_nets') == 'nostr', 'public_bid_peer_or_pair_changed')
    need(m.atoms(raw.get('amt_from'), source_places) == int(case[source + '_atoms'])
         and m.atoms(raw.get('amt_to'), target_places) == int(case[target + '_atoms']), 'public_bid_amount_order_changed')
    need('was_sent' in raw and 'was_received' in raw and m.flag(raw['was_sent'])
         and (raw['was_received'] is None or not m.flag(raw['was_received']))
         and m.flag(raw.get('reverse_bid')) == reverse, 'public_bid_role_changed')
    # The selected stock source may first retain CONNECT_REQ_SENT before it
    # sends its exact bid. Neither state is a settlement or funding receipt.
    state = m.integer(raw.get('bid_state_ind'), 1, 39)
    need(state in ((29, 34) if reverse else (1, 34)), 'public_bid_initial_state_changed')
    created = m.integer(raw.get('created_at'), 1, now + 600)
    expires = m.integer(raw.get('expired_at'), now + 1, 2**53 - 1)
    need(expires - created == ttl, 'public_bid_ttl_changed')


def execute_public_take(review, journal, request, post, ready, deadline):
    case, offer_id = review['case'], review['action']['offer_id']
    need(not journal.exists('take.intent.json') and not journal.exists('take.receipt.json'), 'stock_taker_operation_already_attempted')
    ready('new_offer')
    expires = m.offer_check(request('GET', '/json/offers/' + offer_id + '?with_extra_info=true'), offer_id, case, deadline.check(), own=False)
    deadline.narrow(expires)
    ttl = min(case['offer_ttl_secs'], deadline.valid_until - deadline.check())
    need(ttl >= 600, 'insufficient_bid_admission_remaining')
    body = public_bid_body(case, offer_id, ttl)
    journal.begin_take(body)
    deadline.check()
    result = post(body)
    need(isinstance(result, dict) and set(result) == {'bid_id'}, 'public_bid_acknowledgement_unknown')
    bid_id = result['bid_id']
    need(isinstance(bid_id, str) and m.ID.fullmatch(bid_id) and bid_id != '0' * 56, 'public_bid_acknowledgement_unknown')
    public_bid_check(request('GET', '/json/bids/' + bid_id), bid_id, case, offer_id, ttl, deadline.check())
    ready('new_sent_bid')
    journal.finish_take(offer_id, bid_id)
    return {'operation': 'take', 'offer_id': offer_id, 'bid_id': bid_id,
            'stock_acknowledgement_only': True, 'maker_receipt_verified': False, 'settlement_verified': False}


def run_public_case(raw, decoded, execute):
    review = m.validate_public_case(decoded, 'Taker')
    need(m.canonical(review) == raw, 'canonical_review_required')
    # A matching caller-supplied digest is not an independently admitted budget owner.
    if execute:
        raise Refusal('public_stock_case_requires_reviewed_budget_owner')
    m.check_sources(review, Path(__file__))
    need(m.sha(m.read_bytes(MAKER_PATH)) == MAKER_SHA, 'fixed_maker_support_changed')
    return {'ok': True, 'mode': 'check', 'review_sha256': m.sha(raw), 'private_auth_read': False,
            'http_requested': False, 'database_read': False, 'durable_state_changed': False,
            'financial_authority': False, 'execution': 'closed-until-reviewed-budget-owner'}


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
    decoded=m.decode(raw)
    if type(decoded) is dict and decoded.get('schema') in (4,5):
        return run_public_case(raw, decoded, args.execute)
    current=type(decoded)is dict and decoded.get('schema')==2
    if current:
        need(m.canonical(decoded)==raw, 'canonical_review_required');context=mv3_take_context(decoded,m.sha(m.read_bytes(Path(__file__),maximum=128*1024)),int(time.time()))
        if args.execute:
            need(args.expect_review==m.sha(raw), 'exact_stock_taker_review_required')
            raise Refusal('mv3_fixed_budget_operator_required')
        return {'ok':True,'mode':'check','review_sha256':m.sha(raw),'auth_read':False,'http_requested':False,'durable_state_changed':False,'financial_authority':False,'execution':'closed-until-genuine-budget-owner-entry'}
    review = validate(decoded)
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
    if sys.argv[1:2]==['--owned-mv3-child']:
        try:run_owned_mv3_child(sys.argv[1:])
        except BaseException as error:
            retired=type(error)is OwnedStockRetirement
            # The owned finalizer already attempted publication before fd3 close.
            # Only pre-acquisition failures still have the inherited channel here.
            if not retired:
                try:os.write(3,m.canonical(owned_child_failure_frame(True,error,[]))+b'\n')
                except BaseException:raise SystemExit(2)
            raise SystemExit(2 if retired and error.cleanup else 1)
        finally:
            m.clear_hidden_auth()
        raise SystemExit(0)
    try:
        print(json.dumps(run(), sort_keys=True))
    except BaseException as error:
        if isinstance(error, SystemExit):
            raise
        print(json.dumps({'ok': False, 'cause': public_cause(error), 'settlement_verified': False}))
        raise SystemExit(1)
    finally:
        m.clear_hidden_auth()
