#!/usr/bin/env python3
"""Closed finite same-peer completed history intake, with no trade or counter rewrite.

The existing completed-history owner supplies bounded canonical references and the
archive owner supplies its public SQL projection. Exact independent review of the
actual settlement evidence is a separate source-selected requirement. This module
does not establish chainwork, release reservations, or make a next trade eligible.
"""
from __future__ import annotations

import ast
import copy
import hashlib
import importlib.util
import json
import os
import sqlite3
import stat
import types
from urllib.parse import quote
from pathlib import Path
import re
import time

ROOT = Path(__file__).resolve().parent
HISTORY_SHA = 'c2d310239e3b14da305269b3ff385bc44528731645b48370b5fbaed530210d04'
PUBLIC_CASE_HISTORY_ADMISSIONS = None
MODERN_REFERENCE_SHA = 'c4c5cfe26bcc2e8aec15130079aa5732e8f324ccb1794681a53dc0bc7413d26a'

def modern_reference():
    path=ROOT/'lib/basicswap_stock_reference.py';raw=path.read_bytes()
    need(len(raw)<=128*1024 and hashlib.sha256(raw).hexdigest()==MODERN_REFERENCE_SHA, 'public_history_reference_source_changed')
    module=importlib.util.module_from_spec(importlib.util.spec_from_file_location('history_modern_reference',path))
    exec(compile(raw,str(path),'exec'),module.__dict__);module.reference();return module
PUBLIC_CAUSES = set()
RETIREMENT_SHA = '058715140b5b8f3758ddb030ce1659b6d24779d6fb4bb7bf8f0a3f7dc6d99a73'
# Offer direction and participant differ from script-chain payment order.
LEGACY_CELLS = frozenset((('LtcForWow', 'Maker', 'Leader', 'Follower'),
                   ('WowForLtc', 'Taker', 'Leader', 'Follower'),
                   ('WowForLtc', 'Maker', 'Follower', 'Leader')))
CELLS = LEGACY_CELLS | {('LtcForWow', 'Taker', 'Follower', 'Leader')}
HEX = re.compile('[0-9a-f]{64}')
ID = re.compile('[0-9a-f]{56}')
U64 = (1 << 64) - 1


class Refusal(Exception):
    pass


def need(value, cause):
    PUBLIC_CAUSES.add(cause)
    if not value:
        raise Refusal(cause)


def exact(value, names):
    need(type(value) is dict and set(value) == set(names), 'public_history_fields')


def digest(value):
    need(type(value) is str and HEX.fullmatch(value) and value != '0' * 64,
         'public_history_digest')
    return value


def identifier(value):
    need(type(value) is str and ID.fullmatch(value) and value != '0' * 56,
         'public_history_identifier')
    return value


def atoms(value):
    need(type(value) is str and re.fullmatch('[1-9][0-9]{0,19}', value)
         and int(value) <= U64, 'public_history_amount')
    return int(value)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()


def cell(case, *, modern=False):
    need(type(case) is dict, 'public_history_role')
    result = tuple(case.get(key) for key in ('direction', 'stock_side', 'stock_role', 'native_role'))
    need(all(type(value) is str for value in result) and result in CELLS and case.get('network') == 'mainnet'
         and type(case.get('protocol')) is int and case['protocol'] == (8 if modern else 7),
         'public_history_role')
    return result


def owner():
    """Import only the unchanged, exact public history owner, never an archive action."""
    path = ROOT / 'verify-basicswap-completed-history.py'
    raw = path.read_bytes()
    need(len(raw) <= 65536 and hashlib.sha256(raw).hexdigest() == HISTORY_SHA,
         'public_history_owner_changed')
    spec = importlib.util.spec_from_file_location('public_completed_history_support', path)
    module = importlib.util.module_from_spec(spec)
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module


def projection(history):
    """Read the existing archive owner's literal public projection without executing it."""
    path = ROOT / 'archive-basicswap-completed-case.py'
    try:
        raw = history.read(str(path))
    except history.Refusal as error:
        cause = history.public_cause(error); PUBLIC_CAUSES.add(cause)
        raise Refusal(cause) from None
    need(hashlib.sha256(raw).hexdigest() == history.ARCHIVE_SHA,
         'public_history_projection_changed')
    assignments = {}
    for statement in ast.parse(raw).body:
        if isinstance(statement, ast.Assign):
            for target in statement.targets:
                if isinstance(target, ast.Name) and target.id in ('COLUMNS', 'QUIET'):
                    assignments[target.id] = ast.literal_eval(statement.value)
    need(set(assignments) == {'COLUMNS', 'QUIET'}, 'public_history_projection_missing')
    return assignments['COLUMNS'], assignments['QUIET']


def checked_value(history, ref, *, canonical_required=False):
    exact(ref, ('path', 'sha256'))
    digest(ref['sha256'])
    try:
        raw = history.referenced(ref)
        value = history.decode(raw)
    except history.Refusal as error:
        cause = history.public_cause(error); PUBLIC_CAUSES.add(cause)
        raise Refusal(cause) from None
    need(type(value) is dict, 'public_history_public_record')
    need(not canonical_required or canonical(value) == raw, 'public_history_canonical_reference')
    return value


def validate_candidate(body, columns, now):
    """Pure evidence-shape check. The return value is never source admission."""
    exact(body, ('schema', 'kind', 'reviewed_at', 'valid_until', 'campaign_id',
                 'stock', 'prior', 'rows', 'quiet_inventory', 'successor'))
    modern = body.get('schema') == 2
    need(type(body['schema']) is int and body['schema'] in (1,2)
         and body['kind'] == 'ordinary-stock-completed-history', 'public_history_scope')
    need(type(body['reviewed_at']) is int and type(body['valid_until']) is int
         and body['reviewed_at'] <= now < body['valid_until']
         and 0 < body['valid_until'] - body['reviewed_at'] <= 86400,
         'public_history_lifetime')
    need(type(body['campaign_id']) is str
         and re.fullmatch('[A-Za-z0-9._:-]{1,128}', body['campaign_id']), 'public_history_campaign')
    stock = body['stock']
    exact(stock, ('plan_sha256', 'peer', 'profile_node', 'ltc_address_sha256',
                  'wow_address_sha256', 'initial_inventory'))
    for key in ('plan_sha256', 'ltc_address_sha256', 'wow_address_sha256'):
        digest(stock[key])
    need(stock['peer'] == ('peer-a' if modern else 'peer-b'), 'public_history_fixed_peer')
    exact(stock['profile_node'], ('device', 'inode'))
    need(all(type(v) is str and re.fullmatch('0|[1-9][0-9]{0,23}', v)
             for v in stock['profile_node'].values()) and int(stock['profile_node']['inode']) > 0,
         'public_history_profile_node')
    successor = body['successor']
    exact(successor, ('case_id', 'direction', 'stock_side', 'stock_role', 'native_role',
                      'network', 'protocol', 'ltc_atoms', 'wow_atoms', 'messaging_rows'))
    need(type(successor['messaging_rows']) is list and len(successor['messaging_rows']) <= 2, 'public_history_messaging_bound')
    for row in successor['messaging_rows']: exact(row, columns['smsgaddresses'])
    digest(successor['case_id']); selected_cell = cell(successor, modern=modern)
    atoms(successor['ltc_atoms']); atoms(successor['wow_atoms'])
    prior = body['prior']
    need(type(prior) is list and 1 <= len(prior) < len(CELLS), 'public_history_prior_bound')
    cases, offers, bids, cells, transactions = set(), set(), set(), set(), set()
    for old in prior:
        exact(old, ('case_id', 'review_id', 'offer_id', 'bid_id', 'direction', 'stock_side',
                    'stock_role', 'native_role', 'network', 'protocol', 'ltc_atoms', 'wow_atoms',
                    'transactions', 'evidence'))
        digest(old['case_id']); digest(old['review_id']); identifier(old['offer_id']); identifier(old['bid_id'])
        selected = cell(old, modern=modern)
        need(old['case_id'] != successor['case_id'] and old['case_id'] not in cases
             and old['offer_id'] not in offers and old['bid_id'] not in bids
             and selected != selected_cell and selected not in cells, 'public_history_duplicate_case')
        cases.add(old['case_id']); offers.add(old['offer_id']); bids.add(old['bid_id']); cells.add(selected)
        atoms(old['ltc_atoms']); atoms(old['wow_atoms'])
        exact(old['transactions'], ('ltc_lock', 'ltc_redeem', 'wow_lock', 'wow_claim', 'ltc_refund', 'ltc_refund_spend'))
        for key, value in old['transactions'].items():
            if key in ('ltc_refund', 'ltc_refund_spend') and value is None: continue
            digest(value); need(value not in transactions, 'public_history_duplicate_transaction'); transactions.add(value)
        exact(old['evidence'], ('case_review', 'stock_completion', 'ltc_settlement',
                               'wow_settlement', 'campaign_snapshot') + (('reference_observation',) if modern else ()))
    rows = body['rows']; exact(rows, columns)
    for table, fields in columns.items():
        need(type(rows[table]) is list and len(rows[table]) <= 64, 'public_history_row_bound')
        for row in rows[table]: exact(row, fields)
        need(len({canonical(row) for row in rows[table]}) == len(rows[table]), 'public_history_duplicate_row')
    need({row['offer_id'] for row in rows['offers']} == offers
         and len(rows['offers']) == len(offers)
         and {row['offer_id'] for row in rows['xmr_offers']} == offers
         and len(rows['xmr_offers']) == len(offers), 'public_history_offer_inventory')
    need({row['bid_id'] for row in rows['bids']} == bids and len(rows['bids']) == len(bids)
         and {row['bid_id'] for row in rows['xmr_swaps']} == bids
         and len(rows['xmr_swaps']) == len(bids), 'public_history_bid_inventory')
    sent = {old['offer_id'] for old in prior if old['stock_side'] == 'Maker'}
    need(len(rows['sentoffers']) == len(sent)
         and {row['offer_id'] for row in rows['sentoffers']} == sent, 'public_history_sent_offer_inventory')
    for old in prior:
        bid = next(row for row in rows['bids'] if row['bid_id'] == old['bid_id'])
        need(bid['offer_id'] == old['offer_id'] and type(bid['state']) is int and bid['state'] == 8
             and type(bid['in_progress']) is int and bid['in_progress'] == 0,
             'public_history_nonterminal_bid')
        active, inactive = ('was_sent', 'was_received') if old['stock_side'] == 'Taker' else ('was_received', 'was_sent')
        # Pinned BasicSwap reverses stored bid amounts for reverse offers, so A is always LTC.
        need(type(bid[active]) is int and bid[active] == 1
             and (bid[inactive] is None or type(bid[inactive]) is int and bid[inactive] == 0)
             and type(bid['amount']) is int and bid['amount'] == atoms(old['ltc_atoms'])
             and type(bid['amount_to']) is int and bid['amount_to'] == atoms(old['wow_atoms']),
             'public_history_bid_role_or_amount')
        known = old['transactions']; owned = [row for row in rows['transactions'] if row['bid_id'] == old['bid_id']]
        need(owned and all(row['txid'] in [value for value in known.values() if value is not None] and row['spend_txid'] in (None, known['ltc_redeem'], known['wow_claim']) for row in owned),
             'public_history_transaction_binding')
    need(all(row['bid_id'] in bids for row in rows['transactions']), 'public_history_foreign_transaction')
    return copy.deepcopy(body)


def assert_unchanged_quiet(candidate, observed_rows, summary, quiet_fields):
    """No normalization: every retained row and every public total must agree."""
    need(canonical(observed_rows) == canonical(candidate['rows']), 'public_history_rows_changed')
    need(type(summary) is dict and summary.get('network') == 'mainnet'
         and all(type(summary.get(key)) is int and summary[key] == 0 for key in quiet_fields),
         'public_history_work_present_or_unknown')
    rows = candidate['rows']
    expected = {'num_sent_offers': len(rows['sentoffers']),
                'num_sent_bids': sum(row['was_sent'] == 1 for row in rows['bids']),
                'num_recv_bids': sum(row['was_received'] == 1 for row in rows['bids'])}
    need(all(type(summary.get(key)) is int and summary[key] == value for key, value in expected.items()),
         'public_history_summary_changed')
    return {'baseline_preserved': True, 'next_trade_admitted': False, 'financial_authority': False}


def load_for_successor(case_id, *, now=None):
    """Default closed, before reference reads. A source-selected exact review is required."""
    selected = PUBLIC_CASE_HISTORY_ADMISSIONS
    need(type(selected) is tuple and 0 < len(selected) < len(CELLS), 'public_history_source_closed')
    seen = set()
    for entry in selected:
        exact(entry, ('case_id', 'baseline_sha256', 'independent_review_sha256'))
        digest(entry['case_id']); digest(entry['baseline_sha256']); digest(entry['independent_review_sha256'])
        need(entry['case_id'] not in seen, 'public_history_duplicate_selection'); seen.add(entry['case_id'])
    need(case_id in seen, 'public_history_successor_not_selected')
    digest(case_id)
    selected = next(row for row in selected if row['case_id'] == case_id)
    support = owner(); columns, quiet = projection(support)
    directory = Path.home() / 'Build/smirk-stock-completed-history-20261109' / case_id
    body = checked_value(support, {'path': str(directory / 'baseline.json'), 'sha256': selected['baseline_sha256']}, canonical_required=True)
    result = validate_candidate(body, columns, int(time.time()) if now is None else now)
    need(result['successor']['case_id'] == case_id, 'public_history_successor_changed')
    review = checked_value(support, {'path': str(directory / 'independent-review.json'), 'sha256': selected['independent_review_sha256']}, canonical_required=True)
    exact(review, ('schema', 'kind', 'baseline_sha256', 'decision', 'evidence_sha256', 'limitations'))
    need(type(review['schema']) is int and review['schema'] == 1
         and review['kind'] == 'independent-ordinary-stock-completed-history-review'
         and review['decision'] == 'accept-exact-baseline-for-successor'
         and review['baseline_sha256'] == selected['baseline_sha256'], 'public_history_independent_review')
    references = [result['stock']['initial_inventory'], result['quiet_inventory']]
    references += [old['evidence'][key] for old in result['prior'] for key in sorted(old['evidence'])]
    for ref in references: checked_value(support, ref)
    verify_completed_evidence(support, result)
    need(review['evidence_sha256'] == hashlib.sha256(canonical(references)).hexdigest(),
         'public_history_independent_evidence_changed')
    return result, quiet


def conservative_topology_needs(cases):
    """Initial principal and declared fee reserves, without counting future credits.

    This is a planning bound. The existing per-case wallet owner must still prove
    actual maturity, unlocked outputs, fees, source currentness and campaign budget.
    """
    need(type(cases) is list, 'public_history_topology_cells')
    selected = {cell(case) for case in cases}
    need(len(cases) == len(selected) and selected in (LEGACY_CELLS, CELLS), 'public_history_topology_cells')
    ltc, wow, ltc_inflow, wow_inflow = 0, 0, 0, 0
    for case in cases:
        amount_ltc, amount_wow = atoms(case['ltc_atoms']), atoms(case['wow_atoms'])
        ltc_fee = atoms(case['ltc_fee_reserve_atoms'])
        wow_fee = atoms(case['wow_fee_reserve_atoms'])
        ltc += ltc_fee
        if case['stock_role'] == 'Leader':
            ltc += amount_ltc
            wow_inflow += amount_wow
        else:
            wow += amount_wow + wow_fee
            ltc_inflow += amount_ltc
    need(max(ltc + ltc_inflow, wow + wow_inflow) <= U64, 'public_history_topology_amount_bound')
    return {'initial_ltc_atoms': str(ltc), 'initial_wow_atoms': str(wow),
            'potential_gross_ltc_inflow_atoms': str(ltc_inflow),
            'potential_gross_wow_inflow_atoms': str(wow_inflow),
            'future_receipts_counted': False, 'maturity_verified': False,
            'budget_verified': False, 'financial_authority': False}


def public_cause(error):
    return str(error) if type(error) is Refusal and str(error) in PUBLIC_CAUSES else 'public_history_unknown'


def selected_references(case_id):
    """The loader proves source selection before returning these fixed paths."""
    body, _ = load_for_successor(case_id)
    selected = next(row for row in PUBLIC_CASE_HISTORY_ADMISSIONS if row['case_id'] == case_id)
    directory = Path.home() / 'Build/smirk-stock-completed-history-20261109' / case_id
    return body, {'baseline': {'path': str(directory / 'baseline.json'), 'sha256': selected['baseline_sha256']},
                  'independentReview': {'path': str(directory / 'independent-review.json'), 'sha256': selected['independent_review_sha256']}}


def bind_case(candidate, review):
    case = review['case']; expected = candidate['successor']
    need(review['schema'] == (5 if candidate['schema']==2 else 4) and case['case_id'] == expected['case_id']
         and all(case[key] == value for key, value in expected.items() if key != 'messaging_rows')
         and review['sources']['stock_plan_sha256'] == candidate['stock']['plan_sha256']
         and case['peer'] == candidate['stock']['peer']
         and all(case[coin + '_address_sha256'] == candidate['stock'][coin + '_address_sha256'] for coin in ('ltc', 'wow')),
         'public_history_successor_scope_changed')


def modern_public_rows(connection, columns):
    """Exact d931 42/11 public columns, preserving the unchanged archive reader."""
    versions = connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
    need(len(versions)==2 and dict(versions)=={'db_version':42,'db_data_version':11}
         and all(type(value) is int for _, value in versions), 'public_history_modern_database_versions')
    for table in ('actions','prefunded_transactions'):
        need(connection.execute('SELECT COUNT(*) FROM '+table).fetchone()[0]==0, 'public_history_pending_stock_work')
    result={}
    for table, fields in columns.items():
        rows=connection.execute('SELECT '+','.join(fields)+' FROM '+table+' LIMIT 65').fetchall()
        need(len(rows)<=64, 'public_history_row_bound')
        result[table]=sorted([{key:value.hex() if isinstance(value,bytes) else value for key,value in zip(fields,row)} for row in rows],key=canonical)
    return result


def snapshot_public_rows(candidate, connected_owner, review, plan, maker):
    """Fixed original query-only snapshot bodies, under the existing ConnectedOwner."""
    bind_case(candidate, review)
    support = owner(); columns, _ = projection(support)
    archive = support.read(str(ROOT / 'archive-basicswap-completed-case.py'))
    retirement = maker.read_bytes(ROOT / 'retire-basicswap-unstarted-case.py', maximum=128*1024)
    need(hashlib.sha256(archive).hexdigest() == support.ARCHIVE_SHA
         and hashlib.sha256(retirement).hexdigest() == RETIREMENT_SHA, 'public_history_snapshot_source_changed')
    def functions(raw, names):
        nodes = [node for node in ast.parse(raw).body if isinstance(node, ast.FunctionDef) and node.name in names]
        need({node.name for node in nodes} == set(names), 'public_history_snapshot_function_missing')
        return compile(ast.Module(body=nodes, type_ignores=[]), 'fixed-public-history-projection', 'exec')
    retired = {'m': maker, 'os': os, 'stat': stat, 'need': need}
    exec(functions(retirement, ('node', 'validate_node', 'directory')), retired)
    namespace = {'m': maker, 'r': types.SimpleNamespace(**{name: retired[name] for name in ('node', 'validate_node', 'directory')}),
                 'need': need, 'COLUMNS': columns, 'canonical': canonical, 'sqlite3': sqlite3,
                 'os': os, 'stat': stat, 'time': time, 'Path': Path, 'quote': quote, 'Refusal': Refusal}
    exec(functions(archive, ('public_rows', 'database_snapshot')), namespace)
    original = (lambda connection: modern_public_rows(connection, columns)) if candidate['schema']==2 else namespace['public_rows']
    def complete_rows(connection):
        rows = original(connection)
        for table in ('wallet_locked_utxos', 'automationlinks'):
            need(connection.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] == 0,
                 'public_history_pending_wallet_work')
        # The pinned wallet manager retains confirmed cache entries for one day.
        # They remain untouched and confer no settlement or spending authority.
        pending = connection.execute('SELECT coin_type,txid,confirmed_at FROM wallet_pending_txs LIMIT 65').fetchall()
        need(len(pending) <= 64, 'public_history_pending_cache_bound')
        allowed = {3: set(), 9: set()}
        for old in candidate['prior']:
            allowed[3].update(old['transactions'][key] for key in ('ltc_lock', 'ltc_redeem'))
            allowed[9].update(old['transactions'][key] for key in ('wow_lock', 'wow_claim'))
        seen = set()
        for coin, transaction, confirmed in pending:
            need(type(coin) is int and coin in allowed and type(transaction) is str
                 and transaction in allowed[coin] and (coin, transaction) not in seen
                 and type(confirmed) is int and 0 < confirmed <= int(time.time()),
                 'public_history_pending_cache_unknown')
            seen.add((coin, transaction))
        return rows
    namespace['public_rows'] = complete_rows
    connected_owner.check()
    before = copy.deepcopy((connected_owner.engine, connected_owner.supervisor))
    profile = Path(plan['directory']) / candidate['stock']['peer']
    need(Path(connected_owner.profile) == profile and connected_owner.engine['pid'] == review['case']['engine_pid'],
         'public_history_connected_profile_changed')
    try:
        rows = namespace['database_snapshot'](profile, candidate['stock']['profile_node'])
    except Refusal as error:
        if re.fullmatch('sqlite_[0-9]+|sqlite_snapshot_unavailable', str(error)): PUBLIC_CAUSES.add(str(error))
        raise
    connected_owner.check()
    need((connected_owner.engine, connected_owner.supervisor) == before,
         'public_history_connected_lifetime_changed')
    return rows


def assert_stage(candidate, observed, summary, case, stage, offer_id=None, bid_id=None, *, now=None):
    """Preserve the full old inventory and admit only one exact current public delta."""
    now = int(time.time()) if now is None else now
    need(stage in ('publish', 'accept', 'new_offer', 'new_sent_bid'), 'public_history_stage')
    columns, _ = projection(owner())
    exact(observed, columns); delta = {}
    for table, fields in columns.items():
        rows = observed[table]
        need(type(rows) is list and len(rows) <= 64, 'public_history_row_bound')
        for row in rows: exact(row, fields)
        need(len({canonical(row) for row in rows}) == len(rows), 'public_history_duplicate_row')
        remaining = copy.deepcopy(rows)
        for old in candidate['rows'][table]:
            matches = [index for index, row in enumerate(remaining) if canonical(row) == canonical(old)]
            need(len(matches) == 1, 'public_history_old_row_changed_or_missing')
            remaining.pop(matches[0])
        delta[table] = remaining
    own = case['stock_side'] == 'Maker'; reverse = case['direction'] == 'WowForLtc'
    need(cell(case,modern=candidate['schema']==2) == cell(candidate['successor'],modern=candidate['schema']==2) and case['case_id'] == candidate['successor']['case_id'],
         'public_history_current_case_changed')
    has_offer, has_bid = stage != 'publish', stage in ('accept', 'new_sent_bid')
    need((own and stage in ('publish', 'accept')) or (not own and stage in ('new_offer', 'new_sent_bid')),
         'public_history_stage_role')
    if has_offer:
        identifier(offer_id)
        need(len(delta['offers']) == len(delta['xmr_offers']) == 1, 'public_history_current_offer_inventory')
        row = delta['offers'][0]; source, target = ('wow', 'ltc') if reverse else ('ltc', 'wow')
        need(row['offer_id'] == offer_id and row['protocol_version'] == (8 if candidate['schema']==2 else 7) and row['swap_type'] == 5
             and row['coin_from'] == (9 if reverse else 3) and row['coin_to'] == (3 if reverse else 9)
             and row['amount_from'] == atoms(case[source + '_atoms']) and row['amount_to'] == atoms(case[target + '_atoms'])
             and row['min_bid_amount'] == row['amount_from'] and row['was_sent'] == int(own)
             and row['bid_reversed'] == int(reverse) and row['message_nets'] == 'nostr'
             and row['addr_from'] == case['local_messaging_address' if own else 'peer_messaging_address']
             and row['addr_to'] == (modern_reference().discovery_address() if candidate['schema']==2 else case['peer_messaging_address' if own else 'local_messaging_address'])
             and type(row['created_at']) is int and type(row['expire_at']) is int
             and row['created_at'] <= now < row['expire_at']
             and 600 <= row['expire_at'] - row['created_at'] <= case['offer_ttl_secs']
             and row['rate_negotiable'] == 0 and row['amount_negotiable'] == 0,
             'public_history_current_offer_terms')
        fee = delta['xmr_offers'][0]; sequence = ((case['lock_secs'] + 511) // 512) | (1 << 22)
        need(fee == {'offer_id': offer_id, 'a_fee_rate': int(case[source + '_fee_rate']),
                     'b_fee_rate': int(case[target + '_fee_rate']), 'lock_time_1': sequence, 'lock_time_2': sequence},
             'public_history_current_offer_fees')
        need(delta['sentoffers'] == ([{'offer_id': offer_id}] if own else []), 'public_history_current_sent_offer')
    else:
        need(offer_id is None and bid_id is None and not any(delta[name] for name in ('offers', 'xmr_offers', 'sentoffers')),
             'public_history_prepublish_changed')
    if has_bid:
        identifier(bid_id); need(len(delta['bids']) == 1 and len(delta['xmr_swaps']) <= 1,
                                 'public_history_current_bid_inventory')
        row = delta['bids'][0]; active, inactive = ('was_received', 'was_sent') if own else ('was_sent', 'was_received')
        need(row['bid_id'] == bid_id and row['offer_id'] == offer_id and row[active] == 1
             and row[inactive] in (None, 0) and row['in_progress'] in (None, 0)
             and row['state'] in ((3,) if own else (29, 34) if reverse else (1, 34))
             and row['amount'] == atoms(case['ltc_atoms']) and row['amount_to'] == atoms(case['wow_atoms']),
             'public_history_current_bid_binding')
        for swap in delta['xmr_swaps']:
            need(swap['bid_id'] == bid_id and all(value is None for key, value in swap.items() if key != 'bid_id'),
                 'public_history_current_swap_funding_present')
    else:
        need(bid_id is None and not delta['bids'] and not delta['xmr_swaps'], 'public_history_pretake_bid_present')
    need(not delta['transactions'], 'public_history_new_transaction_present')
    allowed = candidate['successor']['messaging_rows']
    need(all(row in allowed and row['addr'] in (case['local_messaging_address'], case['peer_messaging_address'])
             for row in delta['smsgaddresses']), 'public_history_new_messaging_identity')
    old = candidate['rows']
    expected = {'num_sent_offers': len(old['sentoffers']) + int(own and has_offer),
                'num_sent_bids': sum(row['was_sent'] == 1 for row in old['bids']) + int(not own and has_bid),
                'num_recv_bids': sum(row['was_received'] == 1 for row in old['bids']) + int(own and has_bid),
                'num_network_offers': int(has_offer), 'num_sent_active_offers': int(own and has_offer),
                'num_sent_active_bids': int(not own and has_bid), 'num_recv_active_bids': int(own and has_bid),
                'num_available_bids': int(own and has_bid), 'num_swapping': 0, 'num_watched_outputs': 0}
    need(type(summary) is dict and summary.get('network') == 'mainnet'
         and all(type(summary.get(key)) is int and summary[key] == value for key, value in expected.items()),
         'public_history_current_summary_changed')
    return {'baseline_preserved': True, 'stage': stage, 'expected_summary': expected,
            'next_trade_admitted': False, 'financial_authority': False}


def verify_completed_evidence(support, candidate):
    """Bind actual immutable plan/journal acknowledgement, separate from settlement review."""
    for index, old in enumerate(candidate['prior']):
        refs = old['evidence']; plan = checked_value(support, refs['case_review'], canonical_required=True)
        need(plan.get('schema') == 3 and plan.get('kind') == 'ordinary-stock-operation'
             and plan.get('nativeFacts') is not None and 'retired' not in plan,
             'public_history_original_terminal_plan')
        if 'completed' in plan:
            completed = plan['completed']; exact(completed, ('source', 'baseline', 'independentReview'))
            support.referenced(completed['source'])
            predecessor = checked_value(support, completed['baseline'], canonical_required=True)
            predecessor_review = checked_value(support, completed['independentReview'], canonical_required=True)
            need(predecessor.get('successor', {}).get('case_id') == old['case_id']
                 and predecessor.get('stock') == candidate['stock']
                 and canonical(predecessor.get('prior')) == canonical(candidate['prior'][:index])
                 and predecessor_review.get('baseline_sha256') == completed['baseline']['sha256']
                 and predecessor_review.get('decision') == 'accept-exact-baseline-for-successor',
                 'public_history_prior_completed_chain_changed')
            need(all(predecessor['successor'].get(key) == old[key] for key in ('case_id', 'direction', 'stock_side', 'stock_role', 'native_role', 'network', 'protocol', 'ltc_atoms', 'wow_atoms')),
                 'public_history_prior_successor_changed')
            for table, previous_rows in predecessor.get('rows', {}).items():
                need(table in candidate['rows'] and all(sum(canonical(row) == canonical(value) for value in candidate['rows'][table]) == 1 for row in previous_rows),
                     'public_history_prior_rows_changed')
        else:
            need(index == 0, 'public_history_prior_completed_chain_missing')
        original = checked_value(support, plan['controller'], canonical_required=True); case = original.get('case', {})
        need(original.get('schema') == (5 if candidate['schema']==2 else 4) and case.get('case_id') == old['case_id']
             and case.get('review_id') == old['review_id']
             and all(case.get(key) == old[key] for key in ('direction', 'stock_side', 'stock_role', 'native_role', 'network', 'protocol', 'ltc_atoms', 'wow_atoms'))
             and case.get('peer') == candidate['stock']['peer']
             and original.get('sources', {}).get('stock_plan_sha256') == candidate['stock']['plan_sha256']
             and all(case.get(coin + '_address_sha256') == candidate['stock'][coin + '_address_sha256'] for coin in ('ltc', 'wow')),
             'public_history_original_case_changed')
        if candidate['schema']==2:
            need(refs['reference_observation']==original.get('referenceEvidence'), 'public_history_original_observation_changed')
            observation=checked_value(support,refs['reference_observation'],canonical_required=True)
            reference=modern_reference()
            reference.validate_projection(observation,original,retained=True)
            need(observation['profileNode']==candidate['stock']['profile_node'], 'public_history_original_profile_changed')
        checked_value(support, plan['nativeFacts'], canonical_required=True)
        action = original.get('action', {}); own = old['stock_side'] == 'Maker'
        operation = 'accept' if own else 'take'
        need(action.get('operation') == operation and action.get('offer_id') == old['offer_id']
             and (not own or action.get('bid_id') == old['bid_id']), 'public_history_original_action_changed')
        receipt = checked_value(support, refs['stock_completion'], canonical_required=True)
        need(refs['stock_completion']['path'] == str(Path(case['directory']) / (operation + '.receipt.json'))
             and receipt.get('schema') == 1 and receipt.get('operation') == operation
             and receipt.get('state') == 'unverified_stock_acknowledgement'
             and receipt.get('offer_id') == old['offer_id'] and receipt.get('bid_id') == old['bid_id'],
             'public_history_original_acknowledgement_changed')
        if own:
            need(receipt.get('case_sha256') == hashlib.sha256(canonical({'case': case, 'sources': original['sources']} | ({'referenceEvidence':original['referenceEvidence']} if candidate['schema']==2 else {}))).hexdigest(),
                 'public_history_original_case_digest_changed')
        else:
            need(receipt.get('case_id') == old['case_id'] and receipt.get('review_sha256') == refs['case_review']['sha256'],
                 'public_history_original_review_digest_changed')


def runtime_owner(connected_owner, review, plan, maker):
    """Use the existing public runtime owner, without invoking any retirement operation."""
    path = ROOT / 'retire-basicswap-unstarted-case.py'; raw = maker.read_bytes(path, maximum=128*1024)
    need(hashlib.sha256(raw).hexdigest() == RETIREMENT_SHA, 'public_history_runtime_source_changed')
    spec = importlib.util.spec_from_file_location('public_history_runtime', path)
    module = importlib.util.module_from_spec(spec); exec(compile(raw, str(path), 'exec'), module.__dict__)
    try:
        return module.public_runtime_owner(connected_owner, review, plan)
    except module.Refusal as error:
        cause = module.m.cause(error); PUBLIC_CAUSES.add(cause); raise Refusal(cause) from None
