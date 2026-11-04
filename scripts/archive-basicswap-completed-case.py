#!/usr/bin/env python3
"""Archive one independently reviewed completed WOW/LTC case, default closed.

No Keychain, wallet maintenance, financial command, ledger write or new case.
Public settlement projections retain their source trust limits. Checkpoint bytes
are preserved opaquely, never decrypted or promoted into a fresh author session.
"""
import argparse
import copy
from datetime import datetime
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pwd
import resource
import sqlite3
import stat
import sys
import time
from urllib.parse import quote

sys.dont_write_bytecode = True
RETIRE_SHA = '333c5c6d4323557b79ac04a0a383fc74b62a68fa913f7c13363e42a7c7a939f2'
RETIRE_PATH = Path(__file__).resolve().with_name('retire-basicswap-unstarted-case.py')
raw_support = RETIRE_PATH.read_bytes()
if hashlib.sha256(raw_support).hexdigest() != RETIRE_SHA:
    raise SystemExit('reviewed retirement support source changed')
spec = importlib.util.spec_from_file_location('completed_archive_retirement', RETIRE_PATH)
r = importlib.util.module_from_spec(spec)
exec(compile(raw_support, str(RETIRE_PATH), 'exec'), r.__dict__)
m = r.m
Refusal, need, canonical, sha = r.Refusal, r.need, r.canonical, r.sha
PEERS = ('peer-a', 'peer-b')
EXECUTABLE_LIMIT = 256 * 1024 * 1024
LTC_SOURCE_SHA = '54cdee4c2e8b13655f740286478116a78d78bb185610c8d96ee691d33766b33f'
WOW_SOURCE_SHA = '6002fc4949ad405569bc65a001edcd1aa3c7aa537e784873abe1f0a9921f2d8e'
ADDRESS_SOURCE_SHA = 'b9fc3d9ea74c76cb553a749699d05852cf83e2178214c50c7cdb0833a89edbac'
QUIET = ('num_swapping', 'num_network_offers', 'num_sent_active_offers', 'num_sent_active_bids', 'num_recv_active_bids', 'num_available_bids', 'num_watched_outputs')
# These columns deliberately omit transaction bytes, signatures and key material.
COLUMNS = {
    'offers': ('offer_id', 'active_ind', 'protocol_version', 'coin_from', 'coin_to', 'amount_from', 'amount_to', 'min_bid_amount', 'time_valid', 'lock_type', 'lock_value', 'swap_type', 'addr_from', 'addr_to', 'created_at', 'expire_at', 'amount_negotiable', 'rate_negotiable', 'was_sent', 'bid_reversed', 'auto_accept_type', 'message_nets'),
    'xmr_offers': ('offer_id', 'a_fee_rate', 'b_fee_rate', 'lock_time_1', 'lock_time_2'),
    'sentoffers': ('offer_id',),
    'bids': ('bid_id', 'offer_id', 'state', 'in_progress', 'amount', 'amount_to', 'was_sent', 'was_received'),
    'transactions': ('bid_id', 'tx_type', 'txid', 'vout', 'spend_txid'),
    'xmr_swaps': ('bid_id', 'a_lock_tx_id', 'a_lock_tx_vout', 'a_lock_refund_tx_id', 'a_lock_refund_spend_tx_id', 'a_lock_spend_tx_id', 'b_lock_tx_id'),
    'smsgaddresses': ('addr', 'pubkey', 'use_type', 'active_ind'),
}


def atoms(value):
    need(isinstance(value, str) and m.re.fullmatch(r'0|[1-9][0-9]{0,19}', value), 'canonical_atoms_required')
    result = int(value)
    need(result <= 2**64 - 1, 'atoms_overflow')
    return result


def timestamp(value):
    try:
        parsed = datetime.fromisoformat(value)
        need(parsed.tzinfo is not None and parsed.utcoffset().total_seconds() == 0, 'utc_observation_required')
        return parsed.timestamp()
    except (ValueError, TypeError, OverflowError):
        raise Refusal('invalid_public_timestamp') from None


def read_ref(value):
    r.reference(value)
    return m.decode(r.referenced(value))


def bound(value, case, bid_id, offer_id):
    need(isinstance(value, dict) and type(value.get('schema')) is int and value['schema'] == 1, 'public_evidence_schema_required')
    need(value.get('case_id') == case['case_id'] and value.get('review_id') == case['review_id'] and value.get('bid_id') == bid_id and value.get('offer_id') == offer_id, 'completed_case_evidence_mismatch')


def index_rows(rows, field, allowed):
    need(isinstance(rows, list) and 1 <= len(rows) <= len(allowed), 'bounded_transaction_inventory_required')
    out = {}
    for row in rows:
        need(isinstance(row, dict) and row.get(field) in allowed and row[field] not in out, 'unknown_or_duplicate_transaction_role')
        r.digest(row.get('txid'))
        out[row[field]] = row
    return out


def settlement(ltc, wow, address, case, bid_id, offer_id, policy):
    """Consume the qualified source projections, never a settlement boolean."""
    for value in (ltc, wow, address):
        bound(value, case, bid_id, offer_id)
        need(value.get('financial_authority') is False and value.get('settlement_verified') is False, 'projection_authority_changed')
    need(ltc.get('source_sha256') == LTC_SOURCE_SHA and ltc.get('accepted_owner_checked') is True, 'qualified_ltc_projection_required')
    need(wow.get('source_sha256') == WOW_SOURCE_SHA and address.get('source_sha256') == ADDRESS_SOURCE_SHA, 'qualified_wow_projection_required')
    need(wow.get('address_scope_receipt_sha256') == policy['address_receipt_sha256'], 'address_scope_receipt_changed')
    m.exact(policy, ('ltc_confirmations', 'wow_confirmations', 'address_receipt_sha256'))
    for name in ('ltc_confirmations', 'wow_confirmations'):
        m.integer(policy[name], 1, 1000)
    a = index_rows(ltc.get('ltc'), 'type', ('XMR_SWAP_A_LOCK', 'XMR_SWAP_A_LOCK_SPEND', 'XMR_SWAP_A_LOCK_REFUND', 'XMR_SWAP_A_LOCK_REFUND_SPEND'))
    need({'XMR_SWAP_A_LOCK', 'XMR_SWAP_A_LOCK_SPEND'} <= a.keys(), 'ltc_lock_and_redemption_required')
    lock, redeem = a['XMR_SWAP_A_LOCK'], a['XMR_SWAP_A_LOCK_SPEND']
    for tx in (lock, redeem):
        inc = tx.get('inclusion', {})
        need(inc.get('status') == 'merkle_and_scrypt_pow_verified' and inc.get('canonical_chain_independently_verified') is False and inc.get('chainwork_verified') is False, 'ltc_bounded_inclusion_required')
        m.integer(inc.get('height'), 1, 2**53 - 1)
        m.integer(inc.get('confirmations_from_reviewed_server_tip'), policy['ltc_confirmations'], 2**53 - 1)
        need(tx.get('fee_status') == 'decoded_input_minus_output', 'decoded_ltc_fee_required')
        atoms(tx.get('fee_atoms'))
        m.integer(tx.get('fee_rate_atoms_per_kb_ceiling'), 1, int(case['max_ltc_fee_rate']))
    need(lock.get('bound_lock_output_matches_trade_amount') is True and atoms(lock.get('bound_lock_output_atoms')) == int(case['ltc_atoms']), 'ltc_contract_output_mismatch')
    need(redeem.get('spends_bound_lock_outpoint') is True and redeem.get('redemption_matches_intended_destination') is True, 'ltc_redemption_relation_required')
    r.digest(redeem.get('destination_sha256'))
    need(lock.get('destination_sha256') == redeem['destination_sha256'], 'ltc_destination_binding_changed')
    need(atoms(redeem.get('destination_received_atoms')) > 0 and atoms(redeem['destination_received_atoms']) + atoms(redeem['fee_atoms']) == int(case['ltc_atoms']), 'ltc_recipient_fee_equation_failed')
    # Presigned refund IDs alone are not broadcasts. A conflicting included path
    # is outside this ordinary-success lane, even if the recipient also exists.
    for kind, tx in a.items():
        if kind not in ('XMR_SWAP_A_LOCK', 'XMR_SWAP_A_LOCK_SPEND'):
            need(tx.get('availability') == 'unknown_not_retrievable' and tx.get('broadcast_verified') is False, 'refund_path_requires_separate_review')
    scope = address.get('address_scope', {})
    need(address.get('accepted_owner_checked') is True and address.get('database_mode') == 'ro_query_only' and address.get('peer') == 'peer-b', 'accepted_address_owner_required')
    need(scope.get('dest_bl') == 'default_cached_main' and scope.get('destination_override_present') is False, 'default_main_destination_required')
    for key in ('main_address_sha256', 'deposit_address_sha256'):
        r.digest(scope.get(key))
        need(wow.get(key) == scope[key], 'wow_recipient_identity_changed')
    need(scope.get('main_source') == 'main_wallet_addr_wownero' and scope.get('deposit_source') == 'receive_addr_wownero' and scope.get('main_equals_deposit') is False and scope['main_address_sha256'] != scope['deposit_address_sha256'], 'distinct_default_main_scope_required')
    need(scope['deposit_address_sha256'] == case['wow_address_sha256'], 'historical_deposit_changed')
    need(wow.get('wallet_accepted_owner_checked') is True and wow.get('main_wallet_identity_before_and_after_checked') is True, 'current_main_identity_bracket_required')
    daemon = wow.get('daemon', {})
    need(daemon.get('untrusted') is False, 'trusted_reviewed_daemon_assertion_required')
    b = index_rows(daemon.get('transactions'), 'type', ('XMR_SWAP_B_LOCK', 'XMR_SWAP_B_LOCK_SPEND'))
    need(set(b) == {'XMR_SWAP_B_LOCK', 'XMR_SWAP_B_LOCK_SPEND'}, 'wow_lock_and_sweep_required')
    for tx in b.values():
        need(tx.get('status') == 'daemon_reports_block_inclusion' and tx.get('double_spend_seen') is False and tx.get('transaction_hash_independently_verified') is False and tx.get('canonical_chain_independently_verified') is False, 'wow_inclusion_assertion_required')
        m.integer(tx.get('confirmations'), policy['wow_confirmations'], 2**53 - 1)
        m.integer(tx.get('block_height'), 1, 2**53 - 1)
        atoms(tx.get('fee_atoms'))
    recipient, sweep = wow.get('recipient', {}), b['XMR_SWAP_B_LOCK_SPEND']
    need(recipient.get('status') == 'cached_confirmed_recipient_entry' and recipient.get('locked') is False and recipient.get('txid') == sweep['txid'] and recipient.get('recipient_address_sha256') == scope['main_address_sha256'], 'unlocked_intended_wow_recipient_required')
    need(recipient.get('block_height') == sweep['block_height'] and wow.get('recipient_and_daemon_height_agree') is True, 'wow_height_agreement_required')
    m.integer(recipient.get('wallet_confirmations'), policy['wow_confirmations'], 2**53 - 1)
    need(atoms(recipient.get('received_atoms')) > 0 and atoms(recipient['received_atoms']) + atoms(sweep['fee_atoms']) == int(case['wow_atoms']) and wow.get('net_recipient_plus_sweep_fee_matches_trade') is True, 'wow_recipient_fee_equation_failed')
    need(len({tx['txid'] for tx in list(a.values()) + list(b.values())}) == len(a) + len(b), 'transaction_roles_must_be_distinct')
    return {'ltc_lock': lock['txid'], 'ltc_redeem': redeem['txid'], 'wow_lock': b['XMR_SWAP_B_LOCK']['txid'], 'wow_sweep': sweep['txid'], 'all_txids': sorted({tx['txid'] for tx in list(a.values()) + list(b.values())}), 'roles': {str({'XMR_SWAP_A_LOCK': 7, 'XMR_SWAP_A_LOCK_SPEND': 8, 'XMR_SWAP_A_LOCK_REFUND': 9, 'XMR_SWAP_A_LOCK_REFUND_SPEND': 10, 'XMR_SWAP_B_LOCK': 12, 'XMR_SWAP_B_LOCK_SPEND': 13}[kind]): tx['txid'] for kind, tx in (a | b).items()}}


def campaign(allocation, current, case, exposure):
    old = allocation.get('snapshot', {})
    new = current.get('snapshot', {})
    need(allocation.get('ok') is True and type(old.get('version')) is int and type(new.get('version')) is int and old['version'] == new['version'] == 1, 'campaign_snapshots_required')
    receipts = allocation.get('reservations')
    need(isinstance(receipts, list) and len(receipts) == 2, 'both_case_allocation_receipts_required')
    own_receipts = {}
    for receipt in receipts:
        need(receipt.get('status') == 'reserved' and receipt.get('reservationPersisted') is True and receipt.get('sendPermission') is False and receipt.get('budgetEvidenceOnly') is True, 'conservative_reserved_allocation_required')
        intent = receipt.get('reservation', {}).get('intent', {})
        need(intent.get('caseId') == case['case_id'] and intent.get('asset') in ('LTC', 'WOW') and intent['asset'] not in own_receipts, 'case_allocation_intent_changed')
        own_receipts[intent['asset']] = intent
    need(old.get('campaign') == new.get('campaign') and new.get('campaign', {}).get('network') == 'mainnet', 'original_campaign_changed')
    caps = new['campaign'].get('caps')
    need(caps == {'LTC': '10000000', 'WOW': '100000000000000'}, 'original_campaign_caps_required')
    need(new.get('reservations') == old.get('reservations'), 'archive_must_preserve_all_reservations')
    rows = new.get('reservations')
    need(isinstance(rows, list) and 2 <= len(rows) <= 64, 'bounded_campaign_reservations_required')
    totals, seen, own = {'LTC': 0, 'WOW': 0}, set(), {}
    for row in rows:
        intent = row.get('intent', {})
        identity, asset = intent.get('intentId'), intent.get('asset')
        need(isinstance(identity, str) and identity not in seen and asset in totals, 'campaign_intent_invalid')
        seen.add(identity)
        reserved = atoms(intent.get('amount')) + atoms(intent.get('maxSourceFee'))
        totals[asset] += reserved
        if intent.get('caseId') == case['case_id']:
            need(asset not in own and atoms(intent['amount']) == int(case[asset.lower() + '_atoms']), 'case_reservation_changed')
            need(intent == own_receipts.get(asset), 'allocation_ledger_intent_mismatch')
            own[asset] = reserved
    need(own == {coin.upper(): atoms(exposure[coin]) for coin in ('ltc', 'wow')}, 'dedicated_exposure_reservation_required')
    need(new.get('cumulativeReserved') == old.get('cumulativeReserved') == {k: str(v) for k, v in totals.items()} and all(totals[k] <= atoms(caps[k]) for k in totals), 'campaign_total_mismatch')
    return totals


def public_rows(connection):
    """Fixed public projection only, including terminal history, never payloads."""
    versions = connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
    need(len(versions) == 2 and dict(versions) == {'db_version': 40, 'db_data_version': 10}, 'pinned_database_versions_required')
    for table in ('actions', 'prefunded_transactions'):
        need(connection.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] == 0, 'pending_or_unreviewed_stock_work_present')
    result = {}
    for table, cols in COLUMNS.items():
        rows = connection.execute('SELECT ' + ','.join(cols) + ' FROM ' + table + ' LIMIT 65').fetchall()
        need(len(rows) <= 64, 'public_history_bound_exceeded')
        projected = [{key: value.hex() if isinstance(value, bytes) else value for key, value in zip(cols, row)} for row in rows]
        result[table] = sorted(projected, key=lambda row: canonical(row))
    return result


def history_shape(rows, peer, case, bid_id, offer_id, prior_id, txs, now):
    m.exact(rows, COLUMNS)
    for table, cols in COLUMNS.items():
        need(isinstance(rows[table], list) and len(rows[table]) <= 64, 'bounded_public_history_required')
        for row in rows[table]:
            m.exact(row, cols)
    ids = {prior_id, offer_id}
    need(prior_id != offer_id and len(rows['offers']) == 2 and {v['offer_id'] for v in rows['offers']} == ids, 'exact_two_offer_history_required')
    need(len(rows['xmr_offers']) == 2 and {v['offer_id'] for v in rows['xmr_offers']} == ids, 'exact_two_xmr_offers_required')
    need(rows['sentoffers'] == ([{'offer_id': i} for i in sorted(ids)] if peer == 'peer-b' else []), 'sent_offer_history_changed')
    for row in rows['offers']:
        m.integer(row['created_at'], 1, 2**53 - 1)
        m.integer(row['expire_at'], row['created_at'] + 1, 2**53 - 1)
        need(now > row['expire_at'] + 600, 'historical_offer_expiry_margin_required')
    need(len(rows['bids']) == 1, 'exact_completed_bid_required')
    bid = rows['bids'][0]
    need(bid['bid_id'] == bid_id and bid['offer_id'] == offer_id and type(bid['state']) is int and bid['state'] == 8 and type(bid['in_progress']) is int and bid['in_progress'] == 0, 'completed_quiet_bid_required')
    need(type(bid['amount']) is int and bid['amount'] == int(case['ltc_atoms']) and type(bid['amount_to']) is int and bid['amount_to'] == int(case['wow_atoms']), 'completed_bid_amount_changed')
    active, inactive = ('was_sent', 'was_received') if peer == 'peer-a' else ('was_received', 'was_sent')
    need(type(bid[active]) is int and bid[active] == 1 and (bid[inactive] is None or type(bid[inactive]) is int and bid[inactive] == 0), 'completed_bid_role_changed')
    need(len(rows['xmr_swaps']) == 1 and rows['xmr_swaps'][0]['bid_id'] == bid_id, 'exact_completed_swap_required')
    for table in ('transactions', 'xmr_swaps'):
        for row in rows[table]:
            need(row['bid_id'] == bid_id, 'foreign_transaction_history')
            for key, value in row.items():
                if key in ('txid', 'spend_txid') or key.endswith('_tx_id'):
                    need(value is None or value in txs['all_txids'], 'unreviewed_transaction_id')
    roles = set()
    for row in rows['transactions']:
        kind = row['tx_type']
        need(type(kind) is int and str(kind) in txs['roles'] and kind not in roles, 'transaction_type_unknown_or_duplicate')
        roles.add(kind)
        need(row['txid'] == txs['roles'][str(kind)], 'transaction_role_binding_changed')
        if row['spend_txid'] is not None:
            expected_spend = {7: txs['ltc_redeem'], 12: txs['wow_sweep']}.get(kind)
            need(expected_spend is not None and row['spend_txid'] == expected_spend, 'transaction_spend_binding_changed')
    swap = rows['xmr_swaps'][0]
    for field, kind in (('a_lock_tx_id', 7), ('a_lock_refund_tx_id', 9), ('a_lock_refund_spend_tx_id', 10), ('a_lock_spend_tx_id', 8), ('b_lock_tx_id', 12)):
        need(swap[field] is None or swap[field] == txs['roles'].get(str(kind)), 'swap_transaction_role_binding_changed')
    need(len(rows['transactions']) >= 1, 'transaction_history_missing')
    # Stable history is compared exactly at execute. Growing chain heights and
    # confirmations are intentionally absent from this archival identity map.
    return rows


def offer_terms(rows, peer, case, offer_id):
    row = next(v for v in rows['offers'] if v['offer_id'] == offer_id)
    expected = dict(zip(COLUMNS['offers'], (offer_id, 1, 7, 3, 9, int(case['ltc_atoms']), int(case['wow_atoms']), int(case['ltc_atoms']), row['expire_at'] - row['created_at'], 2, case['lock_secs'], 5, case['local_messaging_address'], case['peer_messaging_address'], row['created_at'], row['expire_at'], 1, 0, int(peer == 'peer-b'), 0, 0 if peer == 'peer-b' else None, 'nostr')))
    need(canonical(row) == canonical(expected) and 600 <= row['time_valid'] <= case['offer_ttl_secs'], 'historical_offer_terms_changed')
    fee = next(v for v in rows['xmr_offers'] if v['offer_id'] == offer_id)
    seq = ((case['lock_secs'] + 511) // 512) | (1 << 22)
    need(fee['a_fee_rate'] == int(case['ltc_fee_rate']) and type(fee['a_fee_rate']) is int and type(fee['b_fee_rate']) is int and 0 < fee['b_fee_rate'] <= int(case['max_wow_fee_rate']) and fee['lock_time_1'] == fee['lock_time_2'] == seq, 'historical_offer_fee_or_lock_changed')


def residual_unknown(value):
    """Archival preserves custody and carries no residual-value authority."""
    expected = {'status': 'unknown', 'credits_or_releases': False,
                'affordability_verified': False, 'funding_authorized': False,
                'return_authorized': False, 'successor_authorized': False,
                'reuse_authorized': False}
    need(canonical(value) == canonical(expected), 'archive_residual_authority_forbidden')



def historical_support(original):
    """Keep historical publication validation at its immutable source location.

    Both exact sources pass the bounded nofollow reader before compilation.
    The pinned retirement module checks its sibling again when loading it. No
    historical reference or generic maker path guard is rewritten.
    """
    need(isinstance(original, dict) and original.get('schema') == 3 and isinstance(original.get('case'), dict), 'single_prebid_predecessor_required')
    refs = original['case'].get('retired_offer')
    need(isinstance(refs, dict) and 'source' in refs, 'single_prebid_predecessor_required')
    ref = refs['source']
    r.reference(ref)
    path = m.absolute(ref['path'])
    need(path.name == RETIRE_PATH.name and ref['sha256'] == RETIRE_SHA, 'pinned_historical_retirement_required')
    raw = r.referenced(ref, private=False)
    maker_path = path.with_name('control-basicswap-stock-maker.py')
    r.referenced({'path': str(maker_path), 'sha256': r.MAKER_SHA}, private=False)
    if path == RETIRE_PATH:
        return r
    spec = importlib.util.spec_from_file_location('completed_archive_historical_retirement', path)
    module = importlib.util.module_from_spec(spec)
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module


def validate(review, home, now, fresh=True):
    m.exact(review, ('schema', 'operation', 'self_sha256', 'reviewed_at', 'valid_until', 'original', 'native', 'peers', 'evidence', 'policy', 'history', 'offer_id', 'bid_id', 'operator', 'residual_inventory'))
    need(type(review['schema']) is int and review['schema'] == 1 and review['operation'] == 'archive_completed_wow_ltc_success', 'completed_archive_schema_required')
    r.digest(review['self_sha256'])
    m.integer(review['reviewed_at'], 1, 2**53 - 1)
    m.integer(review['valid_until'], review['reviewed_at'] + 1, review['reviewed_at'] + 86400)
    if fresh:
        need(review['reviewed_at'] <= now < review['valid_until'], 'archive_review_expired_or_future')
    m.exact(review['operator'], ('native_launches_stopped', 'exclusive_control'))
    need(all(v is True for v in review['operator'].values()), 'explicit_cooperative_quiescence_required')
    residual_unknown(review['residual_inventory'])
    for key in ('offer_id', 'bid_id'):
        need(isinstance(review[key], str) and m.ID.fullmatch(review[key]), 'public_message_id_required')
    m.exact(review['original'], ('publication_review', 'publication', 'acceptance', 'enrollment', 'native_process', 'native_exit'))
    original = read_ref(review['original']['publication_review'])
    need(canonical(original) == r.referenced(review['original']['publication_review']), 'canonical_publication_review_required')
    historical = historical_support(original)
    try:
        original = historical.historical_review(original, home)
        case = original['case']
        # The original exact pair owns prebid recognition, including its fixed
        # source-location guard. Current r still owns all archive primitives.
        support, previous_review, previous = historical.m.retained_offer_support(case)
    except historical.Refusal as error:
        raise Refusal(str(error)) from None
    need(support is not None and previous['offer']['offer_id'] != review['offer_id'], 'distinct_retained_prebid_offer_required')
    for key, operation in (('publication', 'publish'), ('acceptance', 'accept')):
        value = read_ref(review['original'][key])
        need(value.get('ok') is True and value.get('operation') == operation and value.get('case_id') == case['case_id'] and value.get('review_id') == case['review_id'] and value.get('offer_id') == review['offer_id'], 'completed_stock_acknowledgement_changed')
        if key == 'acceptance':
            need(value.get('bid_id') == review['bid_id'], 'accepted_bid_changed')
    native = review['native']
    m.exact(native, ('root_node', 'files', 'exposure', 'opaque_journal', 'author_executables', 'production_app_exclusion'))
    r.validate_node(native['root_node'])
    m.exact(native['files'], r.NATIVE_FILES)
    for digest in native['files'].values():
        r.digest(digest)
    m.exact(native['opaque_journal'], ('directory_node', 'files'))
    r.validate_node(native['opaque_journal']['directory_node'])
    m.exact(native['opaque_journal']['files'], ('checkpoint', 'lock'))
    for digest in native['opaque_journal']['files'].values():
        r.digest(digest)
    m.exact(native['exposure'], ('ltc', 'wow'))
    need(all(atoms(native['exposure'][coin]) >= int(case[coin + '_atoms']) for coin in ('ltc', 'wow')), 'dedicated_exposure_required')
    need(isinstance(native['author_executables'], list) and 1 <= len(native['author_executables']) <= 4, 'native_author_inventory_required')
    for ref in native['author_executables']:
        r.reference(ref)
        r.referenced(ref, private=False, maximum=EXECUTABLE_LIMIT)
    # The existing exclusion verifier performs its full fixed-path/source check
    # only in the explicit census. Validate all references cheaply here.
    exclusion = native['production_app_exclusion']
    if exclusion is not None:
        m.exact(exclusion, ('executable', 'info_plist', 'evidence', 'applications_node'))
        r.validate_node(exclusion['applications_node'])
        for key in ('executable', 'info_plist', 'evidence'):
            r.reference(exclusion[key])
        need(exclusion['executable']['path'] == str(r.PRODUCTION_BUNDLE / 'Contents/MacOS/smirk-desktop') and exclusion['info_plist']['path'] == str(r.PRODUCTION_BUNDLE / 'Contents/Info.plist'), 'fixed_production_application_required')
        need(all(ref['path'] != exclusion['executable']['path'] and ref['sha256'] != exclusion['executable']['sha256'] for ref in native['author_executables']), 'production_exclusion_overlaps_author')
    enrolled = read_ref(review['original']['enrollment'])
    need(enrolled.get('ok') is True and enrolled.get('case_id') == case['case_id'] and enrolled.get('review_id') == case['review_id'] and enrolled.get('profile_sha256') == native['files']['active-case.json'] and enrolled.get('native_binary_sha256') in {v['sha256'] for v in native['author_executables']}, 'native_enrollment_binding_changed')
    launched = read_ref(review['original']['native_process'])
    need(launched.get('case_id') == case['case_id'] and launched.get('review_id') == case['review_id'] and launched.get('offer_id') == review['offer_id'] and launched.get('binary_sha256') == enrolled.get('native_binary_sha256') and launched.get('engine_stopped') is False and launched.get('automatic_retry') is False, 'native_author_launch_scope_changed')
    exited = read_ref(review['original']['native_exit'])
    need(type(launched.get('pid')) is int and launched['pid'] == exited.get('pid') and timestamp(launched.get('at')) <= timestamp(exited.get('at')), 'native_author_exit_scope_changed')
    need(type(exited.get('exit_code')) is int and exited['exit_code'] == 0 and exited.get('engine_stopped') is False and exited.get('automatic_retry') is False and exited.get('settlement_verified') is False, 'natural_nonfinancial_native_exit_required')
    m.integer(exited.get('pid'), 2, 2**31 - 1)
    need(timestamp(exited.get('at')) <= review['reviewed_at'], 'native_exit_after_review')
    m.exact(review['peers'], PEERS)
    for name in PEERS:
        # Process/identity binding comes from the completed case's independently
        # admitted predecessor, not caller-supplied replacement process records.
        need(review['peers'][name] == previous_review['peers'][name], 'original_peer_process_or_identity_changed')
    ev = review['evidence']
    m.exact(ev, ('ltc', 'wow', 'address', 'allocation', 'campaign'))
    values = {}
    for key in ('ltc', 'wow', 'address'):
        m.exact(ev[key], ('source', 'receipt'))
        wanted = {'ltc': LTC_SOURCE_SHA, 'wow': WOW_SOURCE_SHA, 'address': ADDRESS_SOURCE_SHA}[key]
        need(ev[key]['source'].get('sha256') == wanted, 'qualified_projection_source_required')
        r.referenced(ev[key]['source'], private=False)
        values[key] = read_ref(ev[key]['receipt'])
    m.exact(review['policy'], ('ltc_confirmations', 'wow_confirmations', 'address_receipt_sha256'))
    need(review['policy']['address_receipt_sha256'] == ev['address']['receipt']['sha256'], 'address_receipt_hash_mismatch')
    txs = settlement(values['ltc'], values['wow'], values['address'], case, review['bid_id'], review['offer_id'], review['policy'])
    ltc_lock = next(v for v in values['ltc']['ltc'] if v['type'] == 'XMR_SWAP_A_LOCK')
    wow_lock = next(v for v in values['wow']['daemon']['transactions'] if v['type'] == 'XMR_SWAP_B_LOCK')
    need(int(case['ltc_atoms']) + atoms(ltc_lock['fee_atoms']) <= atoms(native['exposure']['ltc']) and int(case['wow_atoms']) + atoms(wow_lock['fee_atoms']) <= atoms(native['exposure']['wow']), 'settlement_exceeds_dedicated_exposure')
    for value in values.values():
        need(timestamp(value.get('observed_at')) <= review['reviewed_at'], 'future_settlement_observation')
    need(all(values['address'].get(key) == review['peers']['peer-b'][key] for key in ('engine', 'supervisor', 'profile_node')), 'address_scope_peer_changed')
    campaign(read_ref(ev['allocation']), read_ref(ev['campaign']), case, native['exposure'])
    m.exact(review['history'], PEERS)
    for name in PEERS:
        rows = history_shape(review['history'][name], name, case, review['bid_id'], review['offer_id'], previous['offer']['offer_id'], txs, now)
        offer_terms(rows, name, case, review['offer_id'])
        offer_terms(rows, name, previous['case'], previous['offer']['offer_id'])
        prev = next(v for v in rows['offers'] if v['offer_id'] == previous['offer']['offer_id'])
        need(all(prev[key] == previous['peer_offer_views'][name][key] for key in ('created_at', 'expire_at', 'amount_negotiable')), 'prebid_peer_view_changed')
        identity = rows['smsgaddresses']
        r.identities(identity, review['peers'][name], case['local_messaging_address'] if name == 'peer-b' else case['peer_messaging_address'], case['peer_messaging_address'] if name == 'peer-b' else case['local_messaging_address'])
    for identity in (previous['offer']['offer_id'], review['offer_id']):
        a, b = [next(v for v in review['history'][p]['offers'] if v['offer_id'] == identity) for p in PEERS]
        need(abs(a['created_at'] - b['created_at']) <= 600 and a['time_valid'] == b['time_valid'], 'peer_offer_time_views_changed')
    return original, txs


def database_snapshot(path, expected_node):
    r.directory(path, expected_node)
    db = path / 'db.sqlite'
    m.no_links(db)
    before = db.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and stat.S_IMODE(before.st_mode) == 0o600 and before.st_nlink == 1 and before.st_size <= 512 * 1024 * 1024, 'unsafe_stock_database')
    need(not os.path.lexists(Path(str(db) + '-journal')), 'live_rollback_journal_requires_reconciliation')
    if os.path.lexists(Path(str(db) + '-wal')):
        need(os.path.lexists(Path(str(db) + '-shm')), 'existing_wal_shared_memory_required')
    for suffix in ('-wal', '-shm'):
        side = Path(str(db) + suffix)
        if os.path.lexists(side):
            m.no_links(side)
            info = side.lstat()
            need(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1 and info.st_size <= 512 * 1024 * 1024, 'unsafe_database_sidecar')
    connection = sqlite3.connect('file:' + quote(str(db), safe='/') + '?mode=ro', uri=True, timeout=.2)
    until = time.monotonic() + 2
    try:
        connection.execute('PRAGMA query_only=ON')
        connection.set_progress_handler(lambda: int(time.monotonic() > until), 1000)
        connection.execute('BEGIN')
        rows = public_rows(connection)
        need(r.node(db.lstat()) == r.node(before), 'stock_database_replaced')
        r.directory(path, expected_node)
        return rows
    except sqlite3.Error as error:
        code = getattr(error, 'sqlite_errorcode', None)
        raise Refusal('sqlite_' + str(code) if type(code) is int else 'sqlite_snapshot_unavailable') from None
    finally:
        connection.close()


def quiet_summary(summary, rows):
    need(isinstance(summary, dict) and summary.get('network') == 'mainnet', 'stock_network_unknown')
    need(all(type(summary.get(key)) is int and summary[key] == 0 for key in QUIET), 'stock_work_present_or_unknown')
    expected = {'num_sent_offers': len(rows['sentoffers']), 'num_sent_bids': sum(v['was_sent'] == 1 for v in rows['bids']), 'num_recv_bids': sum(v['was_received'] == 1 for v in rows['bids'])}
    need(all(type(summary.get(key)) is int and summary[key] == value for key, value in expected.items()), 'stock_history_summary_changed')


def reconcile(review, original, owners, requests):
    plan = read_ref({'path': original['sources']['stock_plan_path'], 'sha256': original['sources']['stock_plan_sha256']})
    for name in PEERS:
        owner, peer = owners[name], review['peers'][name]
        owner.check()
        need(owner.engine == peer['engine'] and owner.supervisor == peer['supervisor'] and Path(owner.profile) == Path(plan['directory']) / name, 'reviewed_peer_lifetime_changed')
        # The bounded GET establishes accepted socket ownership before SQL.
        summary = requests[name]('GET', '/json')
        quiet_summary(summary, review['history'][name])
        owner.check()
        rows = database_snapshot(owner.profile, peer['profile_node'])
        need(canonical(rows) == canonical(review['history'][name]), 'completed_stock_history_changed')
        quiet_summary(summary, rows)
        owner.check()


def paths(home, case):
    root = r.root_path(home)
    suffix = case['case_id'] + '-' + case['review_id']
    return root, root.parent / ('completed-success-archive-' + suffix), root.parent / ('local-swap-engine.completed-success-' + suffix)


def native_snapshot(review, original, path):
    # Reuse unchanged native profile, process and ciphertext binding semantics.
    adapted = {'schema': 2, 'native': review['native'], 'peers': review['peers']}
    return r.native_check(adapted, original['case'], path)[0]


class Archive:
    def __init__(self, review, original, digest, home):
        self.review, self.original, self.digest = review, original, digest
        self.root, self.slot, self.archive = paths(home, original['case'])
        self.fds = []
        self.slot_fd = None
        try:
            self.parent_node = r.node(r.directory(self.root.parent, private=False))
            self.parent_fd = os.open(self.root.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            self.fds.append(self.parent_fd)
            need(not os.path.lexists(self.slot) and not os.path.lexists(self.archive), 'completed_archive_already_started')
            self.snapshot = native_snapshot(review, original, self.root)
            for name in ('enrollment.lock', 'case-' + original['case']['case_id'] + '/lock'):
                fd = os.open(self.root / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                self.fds.append(fd)
                need(r.node(os.fstat(fd)) == {k: self.snapshot[name][k] for k in ('device', 'inode')}, 'native_lock_replaced')
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    raise Refusal('native_state_in_use') from None
            self.check(False)
        except BaseException:
            self.close()
            raise

    def check(self, moved):
        r.directory(self.root.parent, self.parent_node, private=False)
        need(r.node(os.fstat(self.parent_fd)) == self.parent_node, 'archive_parent_replaced')
        need(not os.path.lexists(self.root if moved else self.archive), 'unexpected_native_root_or_archive')
        need(native_snapshot(self.review, self.original, self.archive if moved else self.root) == self.snapshot, 'native_archive_bytes_changed')

    def write(self, name, value):
        r.directory(self.slot, r.node(os.fstat(self.slot_fd)))
        raw = canonical(value)
        need(len(raw) <= m.LIMIT, 'archive_record_bound_exceeded')
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.slot_fd)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        os.fsync(self.slot_fd)

    def begin(self):
        self.check(False)
        os.mkdir(self.slot.name, 0o700, dir_fd=self.parent_fd)
        os.fsync(self.parent_fd)
        self.slot_fd = os.open(self.slot.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=self.parent_fd)
        self.fds.append(self.slot_fd)
        r.directory(self.slot, r.node(os.fstat(self.slot_fd)))
        self.intent = {'schema': 1, 'operation': 'archive_completed_wow_ltc_success', 'review_sha256': self.digest, 'case_id': self.original['case']['case_id'], 'review_id': self.original['case']['review_id'], 'root_node': self.review['native']['root_node'], 'files': self.snapshot, 'archive': self.archive.name, 'state': 'rename_may_occur_no_new_authority'}
        self.write('intent.json', self.intent)

    def move(self):
        self.check(False)
        need(read_ref({'path': str(self.slot / 'intent.json'), 'sha256': sha(canonical(self.intent))}) == self.intent, 'archive_intent_changed')
        r.rename_exclusive(self.parent_fd, self.root.name, self.archive.name)
        os.fsync(self.parent_fd)
        self.check(True)

    def finish(self):
        self.check(True)
        self.write('completion.json', {'schema': 1, 'intent_sha256': sha(canonical(self.intent)), 'state': 'completed_native_root_archived_no_new_authority'})

    def close(self):
        for fd in reversed(self.fds):
            os.close(fd)
        self.fds = []


def recognize(review, original, digest, home):
    root, slot, archive = paths(home, original['case'])
    need(not os.path.lexists(root), 'native_root_reappeared')
    r.directory(slot)
    need(r.names(slot) in ({'intent.json'}, {'intent.json', 'completion.json'}), 'archive_records_unknown')
    snap = native_snapshot(review, original, archive)
    intent = m.decode(m.read_bytes(slot / 'intent.json', private=True))
    expected = {'schema': 1, 'operation': 'archive_completed_wow_ltc_success', 'review_sha256': digest, 'case_id': original['case']['case_id'], 'review_id': original['case']['review_id'], 'root_node': review['native']['root_node'], 'files': snap, 'archive': archive.name, 'state': 'rename_may_occur_no_new_authority'}
    need(intent == expected, 'completed_archive_intent_changed')
    completed = os.path.lexists(slot / 'completion.json')
    if completed:
        need(m.decode(m.read_bytes(slot / 'completion.json', private=True)) == {'schema': 1, 'intent_sha256': sha(canonical(intent)), 'state': 'completed_native_root_archived_no_new_authority'}, 'completed_archive_receipt_changed')
    return {'ok': True, 'mode': 'recognize', 'archived': True, 'completion_recorded': completed, 'financial_authority': False, 'durable_state_changed': False}


def execute(review, original, digest, home):
    r.require_operational_platform()
    exited = read_ref(review['original']['native_exit'])
    r.require_writer_absent(exited['pid'])
    r.require_native_absent(review)
    archive = Archive(review, original, digest, home)
    # Admission freshness is checked once. This is a bounded nonfinancial
    # transition; no old financial expiry is extended, even during transport.
    deadline = time.monotonic() + 90
    try:
        def guard():
            need(time.monotonic() < deadline, 'archive_execution_deadline')
            need(sha(m.read_bytes(Path(__file__))) == review['self_sha256'], 'archive_source_changed')
            need(sha(m.read_bytes(RETIRE_PATH)) == RETIRE_SHA and sha(m.read_bytes(r.MAKER_PATH)) == r.MAKER_SHA, 'archive_support_source_changed')
            validate(review, home, int(time.time()), fresh=False)
            archive.check(False)
        transport_scope = copy.deepcopy(review)
        transport_scope['valid_until'] = int(time.time()) + 90
        owners, raw_requests = r.prepare_peers(transport_scope, original, guard)
        profile = r.native_check({'schema': 2, 'native': review['native'], 'peers': review['peers']}, original['case'], archive.root)[1]
        need(profile['admission']['endpoint'] == '127.0.0.1:' + str(owners['peer-a'].port), 'native_endpoint_binding_changed')
        def only_summary(request):
            def get(method, path, body=None):
                need(method == 'GET' and path == '/json' and body is None, 'archive_summary_get_only')
                return request(method, path)
            return get
        requests = {k: only_summary(v) for k, v in raw_requests.items()}
        for phase in ('before_intent', 'before_rename'):
            reconcile(review, original, owners, requests)
            r.require_writer_absent(exited['pid'])
            r.require_native_absent(review)
            guard()
            if phase == 'before_intent':
                archive.begin()
        archive.move()
        r.require_native_absent(review)
        archive.finish()
        return {'ok': True, 'mode': 'execute', 'archived': True, 'financial_authority': False, 'stock_changed': False, 'keychain_changed': False, 'reservations_released': False}
    finally:
        archive.close()


def run(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--review', required=True)
    parser.add_argument('--expect-review')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--execute', action='store_true')
    mode.add_argument('--recognize', action='store_true')
    args = parser.parse_args(argv)
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    raw = m.read_bytes(m.absolute(args.review), private=True)
    review = m.decode(raw)
    need(canonical(review) == raw, 'canonical_completed_review_required')
    digest = sha(raw)
    need(review.get('self_sha256') == sha(m.read_bytes(Path(__file__))), 'reviewed_archive_source_changed')
    original, _ = validate(review, home, int(time.time()), fresh=not args.recognize)
    if not args.execute and not args.recognize:
        return {'ok': True, 'mode': 'check', 'network': False, 'credentials': False, 'database': False, 'process_probe': False, 'writes': False, 'financial_authority': False}
    need(args.expect_review == digest, 'exact_reviewed_archive_required')
    if args.recognize:
        return recognize(review, original, digest, home)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    return execute(review, original, digest, home)


def failure(error):
    # The pinned mapper preserves reviewed public transport guards and errno;
    # unregistered exceptions cannot echo filenames, response bodies or secrets.
    return {'ok': False, 'cause': m.cause(error), 'financial_authority': False}


if __name__ == '__main__':
    try:
        print(json.dumps(run(), sort_keys=True))
    except Exception as error:
        print(json.dumps(failure(error)), file=sys.stderr)
        sys.exit(1)
