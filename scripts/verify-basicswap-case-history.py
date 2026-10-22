#!/usr/bin/env python3
"""Immutable completed and expired-unbid history, with an additive peer epoch.

This module reads public evidence and retained opaque bytes. It grants no wallet,
trade, replay, reservation-release or process-stop authority. Old reviews are
never rewritten to describe new process lifetimes.
"""
import argparse
import copy
from datetime import datetime
import importlib.util
import os
from pathlib import Path
import pwd
import sys
import time
from collections import namedtuple

sys.dont_write_bytecode = True
HISTORY_SHA = 'c2d310239e3b14da305269b3ff385bc44528731645b48370b5fbaed530210d04'
METADATA_SHA = '91e197699aa7e08cf9732fdff020d60e8977711810c7f8e693893d30a46d0611'
INVENTORY_SHA = '76aba3141b3fdbb902b121c8b990b8e95ef32bb7c2f3310e91a7ba1af9f84f81'
SOURCE = Path(__file__).resolve()

def imported(path, digest, name):
    import hashlib
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise RuntimeError('quiet_history_support_changed')
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module

h = imported(SOURCE.with_name('verify-basicswap-completed-history.py'), HISTORY_SHA, 'quiet_completed_support')
Refusal, need, exact, sha, canonical = h.Refusal, h.need, h.exact, h.sha, h.canonical
PEERS = ('peer-a', 'peer-b')
Context = namedtuple('Context', 'archive original review historical_peers current_peers profile_nodes identities rows stock_directory refs retirement author_review epoch')


def utc_timestamp(value):
    need(type(value) is str and len(value) <= 40, 'quiet_utc_time_required')
    try:
        parsed = datetime.fromisoformat(value)
        need(parsed.tzinfo is not None and parsed.utcoffset().total_seconds() == 0, 'quiet_utc_time_required')
        result = parsed.timestamp()
    except (ValueError, OverflowError):
        need(False, 'quiet_utc_time_invalid')
    need(0 < result < 2**53, 'quiet_utc_time_invalid')
    return result


def value(ref):
    raw = h.referenced(ref)
    result = h.decode(raw)
    need(canonical(result) == raw, 'quiet_canonical_evidence_required')
    return result


def check_source(ref, name):
    need(Path(ref.get('path', '')).name == name, 'quiet_named_source_required')
    h.referenced(ref)


def completed(refs, home, now):
    """Validate the original completion without requiring a current enrollment."""
    exact(refs, ('source', 'review', 'intent', 'completion'))
    a = h.load_archive(refs['source'])
    def checked():
        review = value(refs['review'])
        need(review.get('self_sha256') == h.ARCHIVE_SHA, 'quiet_original_source_changed')
        original, _ = a.validate(review, home, now, fresh=False)
        _, slot, archived = a.paths(home, original['case'])
        a.r.directory(slot)
        need(a.r.names(slot) == {'intent.json', 'completion.json'}, 'quiet_original_completion_required')
        need(refs['intent']['path'] == str(slot / 'intent.json') and refs['completion']['path'] == str(slot / 'completion.json'), 'quiet_original_fixed_paths_required')
        files = a.native_snapshot(review, original, archived)
        need(canonical(value(refs['intent'])) == canonical({'schema': 1, 'operation': 'archive_completed_wow_ltc_success', 'review_sha256': refs['review']['sha256'], 'case_id': original['case']['case_id'], 'review_id': original['case']['review_id'], 'root_node': review['native']['root_node'], 'files': files, 'archive': archived.name, 'state': 'rename_may_occur_no_new_authority'}), 'quiet_original_intent_changed')
        need(canonical(value(refs['completion'])) == canonical({'schema': 1, 'intent_sha256': refs['intent']['sha256'], 'state': 'completed_native_root_archived_no_new_authority'}), 'quiet_original_completion_changed')
        plan = a.read_ref({'path': original['sources']['stock_plan_path'], 'sha256': original['sources']['stock_plan_sha256']})
        return a, review, original, Path(plan['directory'])
    return h.support(a, checked)


def expired_rows(a, old, profile, original, context, peer, rows, now):
    """Exact expired offer delta; no historical substitute clock is used."""
    need(peer in PEERS, 'quiet_exact_peer_required')
    exact(context, ('case_id', 'review_id', 'offer_id', 'bid_id', 'peer_offer_views', 'fee_rates'))
    mandate = profile['mandate']
    need(context['case_id'] == a.r.array_digest(mandate['case_id']) and context['review_id'] == profile['reviewId'] and context['bid_id'] is None, 'quiet_current_case_changed')
    offer = context['offer_id']
    need(isinstance(offer, str) and a.m.ID.fullmatch(offer) and offer != '0' * 56 and all(row['offer_id'] != offer for row in old['offers']), 'quiet_distinct_offer_required')
    exact(context['peer_offer_views'], PEERS)
    for view in context['peer_offer_views'].values():
        exact(view, ('created_at', 'expire_at', 'amount_negotiable'))
        a.m.integer(view['created_at'], 1, 2**53 - 1)
        a.m.integer(view['expire_at'], view['created_at'] + 600, view['created_at'] + mandate['offer_ttl_secs'])
        a.m.integer(view['amount_negotiable'], 0, 1)
        need(view['created_at'] < min(mandate['valid_until'], profile['admission']['valid_until']), 'quiet_original_offer_outside_authority')
    left, right = [context['peer_offer_views'][p] for p in PEERS]
    need(abs(left['created_at'] - right['created_at']) <= 600 and left['expire_at'] - left['created_at'] == right['expire_at'] - right['created_at'], 'quiet_peer_offer_views_conflict')
    need(now >= max(view['expire_at'] for view in context['peer_offer_views'].values()) + 601, 'quiet_expiry_margin_not_elapsed')
    exact(context['fee_rates'], ('ltc', 'wow'))
    fees = context['fee_rates']
    need(type(fees['ltc']) is int and fees['ltc'] == mandate['selected_fee_rates']['ltc'], 'quiet_selected_ltc_rate_changed')
    a.m.integer(fees['wow'], 1, mandate['max_wow_fee_rate'])
    exact(rows, a.COLUMNS)
    delta = {}
    for table, columns in a.COLUMNS.items():
        current = rows[table]
        need(type(current) is list and len(current) <= 64, 'quiet_bounded_rows_required')
        for row in current:
            exact(row, columns)
        need(len({canonical(row) for row in current}) == len(current), 'quiet_duplicate_row')
        remaining = copy.deepcopy(current)
        for row in old[table]:
            matches = [index for index, other in enumerate(remaining) if canonical(other) == canonical(row)]
            need(len(matches) == 1, 'quiet_old_row_changed_or_missing')
            remaining.pop(matches[0])
        delta[table] = remaining
    v = context['peer_offer_views'][peer]
    expected = dict(zip(a.COLUMNS['offers'], (offer, 1, 7, 3, 9, mandate['ltc_atoms'], mandate['wow_atoms'], mandate['ltc_atoms'], v['expire_at'] - v['created_at'], 2, mandate['lock_secs'], 5, original['case']['peer_messaging_address'], original['case']['local_messaging_address'], v['created_at'], v['expire_at'], v['amount_negotiable'], 0, int(peer == 'peer-a'), 0, 0 if peer == 'peer-a' else None, 'nostr')))
    seq = ((mandate['lock_secs'] + 511) // 512) | (1 << 22)
    expected_fee = {'offer_id': offer, 'a_fee_rate': fees['ltc'], 'b_fee_rate': fees['wow'], 'lock_time_1': seq, 'lock_time_2': seq}
    need(canonical(delta['offers']) == canonical([expected]) and canonical(delta['xmr_offers']) == canonical([expected_fee]), 'quiet_expired_offer_changed')
    need(canonical(delta['sentoffers']) == canonical([{'offer_id': offer}] if peer == 'peer-a' else []), 'quiet_sent_offer_changed')
    need(not any(delta[t] for t in ('bids', 'xmr_swaps', 'transactions', 'smsgaddresses')), 'quiet_new_bid_transaction_or_identity')
    need(all(type(row['state']) is int and row['state'] == 8 and type(row['in_progress']) is int and row['in_progress'] == 0 for row in rows['bids']), 'quiet_old_bid_not_terminal')
    return copy.deepcopy(rows)


def paths(home, successor):
    # No caller-supplied native root is accepted.
    root = home / 'Library/Application Support/cash.smirk.wallet.swap-qualification/local-swap-engine'
    suffix = successor['case_id'] + '-' + successor['review_id']
    return root, root.parent / ('expired-unbid-retirement-' + suffix), root.parent / ('local-swap-engine.expired-unbid-' + suffix)


def enrollment(a, old_review, original, successor, native, path):
    """Read the same enrolled bytes at their fixed live or retired location."""
    exact(successor, ('case_id', 'review_id', 'native_peer', 'root_node', 'profile', 'enrollment_intent', 'enrollment_receipt'))
    need(successor['native_peer'] == 'peer-a', 'quiet_fixed_maker_peer_required')
    for key in ('case_id', 'review_id'):
        a.r.digest(successor[key])
        need(successor[key] != '0' * 64 and successor[key] != original['case'][key], 'quiet_distinct_case_required')
    a.r.directory(path, successor['root_node'])
    journal = 'case-' + successor['case_id']
    need(a.r.names(path) == set(a.r.NATIVE_FILES) | {journal}, 'quiet_native_inventory_changed')
    exact(native, ('files', 'opaque_journal', 'author_executables', 'production_app_exclusion'))
    exact(native['files'], a.r.NATIVE_FILES)
    need(type(native['author_executables']) is list and 1 <= len(native['author_executables']) <= 4 and len({ref['path'] for ref in native['author_executables']}) == len(native['author_executables']), 'quiet_bounded_author_inventory_required')
    for ref in native['author_executables']:
        a.r.reference(ref)
        a.r.referenced(ref, private=False, maximum=256 * 1024 * 1024)
    h.support(a, a.r.production_exclusion, {'native': native})
    exact(native['opaque_journal'], ('directory_node', 'files'))
    exact(native['opaque_journal']['files'], ('checkpoint', 'lock'))
    snapshot, raw = {}, {}
    for name in a.r.NATIVE_FILES:
        raw[name] = a.m.read_bytes(path / name, private=True)
        need(sha(raw[name]) == native['files'][name], 'quiet_native_bytes_changed')
        snapshot[name] = a.r.node((path / name).lstat()) | {'sha256': sha(raw[name])}
    expected_paths = {'profile': 'active-case.json', 'enrollment_intent': 'enrollment-intent.json', 'enrollment_receipt': 'enrollment-receipt.json'}
    for key, name in expected_paths.items():
        need(Path(successor[key]['path']).name == name and successor[key]['sha256'] == sha(raw[name]), 'quiet_enrollment_reference_changed')
        need(Path(successor[key]['path']).parent == a.r.root_path(path.parents[3]), 'quiet_fixed_enrollment_reference_required')
    need(raw['enrollment.lock'] == b'', 'quiet_enrollment_lock_changed')
    profile, intent, receipt = [h.decode(raw[name]) for name in ('active-case.json', 'enrollment-intent.json', 'enrollment-receipt.json')]
    exact(profile, ('schema', 'applicationIdentifier', 'reviewId', 'walletFingerprint', 'mandate', 'admission', 'exposure', 'process', 'reviewed'))
    need(type(profile['schema']) is int and profile['schema'] == 1 and profile['applicationIdentifier'] == a.r.APP_ID, 'quiet_native_domain_changed')
    mandate, admission = profile['mandate'], profile['admission']
    need(profile['reviewId'] == successor['review_id'] == a.r.array_digest(admission.get('evidence_digest')) and a.r.array_digest(mandate.get('case_id')) == a.r.array_digest(admission.get('case_id')) == successor['case_id'], 'quiet_native_case_changed')
    need(mandate.get('side') == 'Maker' and mandate.get('direction') == 'LtcForWow' and admission.get('network') == 'mainnet' and admission.get('source_commit') == a.m.PIN and admission.get('version') == '0.19.0' and type(admission.get('protocol_version')) is int and admission['protocol_version'] == 7, 'quiet_native_scope_changed')
    need(admission.get('dedicated_wallets') is True and admission.get('exclusive_case') is True, 'quiet_native_scope_not_exclusive')
    need(mandate.get('peer_messaging_address') == original['case']['local_messaging_address'] and admission.get('local_messaging_address') == original['case']['peer_messaging_address'], 'quiet_native_identity_changed')
    engine = old_review['peers']['peer-a']['engine']
    need(profile['process'] == {'pid': engine['pid'], 'uid': engine['uid'], 'startedSeconds': engine['started_seconds'], 'startedMicros': engine['started_micros'], 'executable': engine['executable'], 'executableSha256': engine['executable_sha256']}, 'quiet_historical_native_engine_changed')
    exact(intent, ('schema', 'caseId', 'reviewId', 'account', 'profileSha256', 'profileBytes', 'admittedAt'))
    need(type(intent['schema']) is int and intent['schema'] == 1 and intent['caseId'] == successor['case_id'] and intent['reviewId'] == successor['review_id'] and intent['account'] == successor['case_id'] + '/' + successor['review_id'] and intent['profileSha256'] == sha(raw['active-case.json']) and isinstance(intent['profileBytes'], str) and intent['profileBytes'].encode() == raw['active-case.json'], 'quiet_enrollment_intent_changed')
    a.m.integer(intent['admittedAt'], 1, min(mandate['valid_until'], admission['valid_until']) - 1)
    need(canonical(receipt) == canonical({'schema': 1, 'status': 'enrolled-not-financially-qualified', 'intentSha256': sha(raw['enrollment-intent.json']), 'caseId': successor['case_id'], 'reviewId': successor['review_id']}), 'quiet_enrollment_receipt_changed')
    directory = path / journal
    a.r.directory(directory, native['opaque_journal']['directory_node'])
    need(a.r.names(directory) == {'checkpoint', 'lock'}, 'quiet_opaque_inventory_changed')
    snapshot[journal] = a.r.node(directory.lstat())
    for name in ('checkpoint', 'lock'):
        data = a.m.read_bytes(directory / name, private=True, maximum=16 * 1024 * 1024)
        need(sha(data) == native['opaque_journal']['files'][name], 'quiet_opaque_bytes_changed')
        snapshot[journal + '/' + name] = a.r.node((directory / name).lstat()) | {'sha256': sha(data)}
    a.r.directory(path, successor['root_node'])
    return snapshot, profile


def metadata_reference(ref):
    exact(ref, ('path', 'sha256'))
    need(type(ref['path']) is str and Path(ref['path']).name == 'process-public' and ref['sha256'] == METADATA_SHA, 'quiet_fixed_process_metadata_required')


def retirement_inputs(review, home, now, fresh=True, archived=False):
    exact(review, ('schema', 'operation', 'self_sha256', 'reviewed_at', 'valid_until', 'completed', 'successor', 'context', 'publication', 'observation', 'native', 'writer', 'operator'))
    need(type(review['schema']) is int and review['schema'] == 1 and review['operation'] == 'retire_expired_unbid_maker', 'quiet_retirement_schema_required')
    exact(review['writer'], ('identity', 'metadata', 'exit'))
    metadata_reference(review['writer']['metadata'])
    start = review['reviewed_at']
    h.exact(review['completed'], ('source', 'review', 'intent', 'completion'))
    a0 = h.load_archive(review['completed']['source'])
    a0.m.integer(start, 1, 2**53 - 1)
    a0.m.integer(review['valid_until'], start + 1, start + 86400)
    if fresh:
        need(start <= now < review['valid_until'], 'quiet_retirement_review_not_current')
    exact(review['operator'], ('native_launches_stopped', 'exclusive_control'))
    need(all(v is True for v in review['operator'].values()), 'quiet_cooperative_control_required')
    a, old_review, original, stock = completed(review['completed'], home, now)
    def checked():
        root, _, archive = paths(home, review['successor'])
        snapshot, profile = enrollment(a, old_review, original, review['successor'], review['native'], archive if archived else root)
        need(now >= max(profile['mandate']['valid_until'], profile['admission']['valid_until']), 'quiet_native_admission_not_expired')
        plan = a.read_ref({'path': original['sources']['stock_plan_path'], 'sha256': original['sources']['stock_plan_sha256']})
        need(profile['admission']['endpoint'] == '127.0.0.1:' + str(12700 + plan['peers']['peer-a']), 'quiet_historical_endpoint_changed')
        pub = value(review['publication'])
        need(pub.get('caseId') == review['successor']['case_id'] and pub.get('reviewId') == review['successor']['review_id'] and pub.get('offerId') == review['context']['offer_id'] and pub.get('side') == 'maker' and pub.get('control') == 'authoring' and pub.get('give') == {'assetId': 'ltc', 'atoms': str(profile['mandate']['ltc_atoms'])} and pub.get('receive') == {'assetId': 'wow', 'atoms': str(profile['mandate']['wow_atoms'])}, 'quiet_publication_ack_changed')
        exact(review['observation'], ('source', 'review', 'result'))
        for ref in review['observation'].values():
            h.referenced(ref)
        observed = value(review['observation']['result'])
        need(observed.get('schema') == 1 and type(observed['schema']) is int and observed.get('ok') is True and observed.get('stage') == 'expired_unbid' and observed.get('source_sha256') == review['observation']['source']['sha256'] and observed.get('review_sha256') == review['observation']['review']['sha256'] and observed.get('completed_archive') == review['completed'], 'quiet_expired_observation_changed')
        need(all(observed.get(key) == review['context'][key] for key in ('case_id', 'review_id', 'offer_id', 'bid_id')), 'quiet_observed_case_changed')
        need(observed.get('processes', {}).get('native') == {k: v for k, v in review['writer']['identity'].items() if k != 'executable_sha256'}, 'quiet_observed_writer_changed')
        observed_start = utc_timestamp(observed.get('started_at'))
        observed_end = utc_timestamp(observed.get('completed_at'))
        need(0 < observed_start <= observed_end <= start <= now, 'quiet_observation_time_changed')
        rows = {}
        for peer in PEERS:
            evidence = observed['peers'][peer]
            rows[peer] = expired_rows(a, old_review['history'][peer], profile, original, review['context'], peer, evidence['rows'], now)
            need(evidence.get('history_sha256') == evidence.get('before_history_sha256') == sha(canonical(rows[peer])) and evidence.get('history_stable_during_observation') is True and evidence.get('actions_all_times') == 0 and type(evidence['actions_all_times']) is int and evidence.get('prefunded_transactions') == 0 and type(evidence['prefunded_transactions']) is int, 'quiet_observation_not_stable')
            need(evidence['profile_node'] == old_review['peers'][peer]['profile_node'], 'quiet_stock_profile_changed')
            need(observed['processes'][peer] == {kind: {k: v for k, v in old_review['peers'][peer][kind].items() if k != 'executable_sha256'} for kind in ('engine', 'supervisor')}, 'quiet_observed_peer_changed')
        exact(review['writer'], ('identity', 'metadata', 'exit'))
        a.r.reference(review['writer']['metadata'])
        a.r.referenced(review['writer']['metadata'], private=False, maximum=256 * 1024 * 1024)
        need(any(ref == {'path': review['writer']['identity']['executable'], 'sha256': review['writer']['identity']['executable_sha256']} for ref in review['native']['author_executables']), 'quiet_writer_image_not_in_census')
        a.r.process(review['writer']['identity'])
        exit_record = value(review['writer']['exit'])
        exact(exit_record, ('schema', 'case_id', 'review_id', 'pid', 'binary_sha256', 'exit_code', 'cause', 'automatic_retry', 'settlement_verified'))
        need(type(exit_record['schema']) is int and exit_record['schema'] == 1 and exit_record['case_id'] == review['successor']['case_id'] and exit_record['review_id'] == review['successor']['review_id'] and exit_record['pid'] == review['writer']['identity']['pid'] and type(exit_record['pid']) is int and exit_record['binary_sha256'] == review['writer']['identity']['executable_sha256'] and type(exit_record['exit_code']) is int and exit_record['exit_code'] == 1 and exit_record['cause'] == 'maker_acceptance_input_closed_no_bid_accepted' and exit_record['automatic_retry'] is False and exit_record['settlement_verified'] is False, 'quiet_exact_no_accept_writer_exit_required')
        return a, old_review, original, stock, rows, snapshot, profile
    return h.support(a, checked)


def retirement_intent(review, review_sha, snapshot, archive):
    return {'schema': 1, 'operation': 'retire_expired_unbid_maker', 'review_sha256': review_sha, 'case_id': review['successor']['case_id'], 'review_id': review['successor']['review_id'], 'root_node': review['successor']['root_node'], 'files': snapshot, 'archive': archive.name, 'state': 'rename_may_occur_no_new_authority'}


def load_quiet_history(refs, home, now=None):
    """Validate durable closure; current-root presence is not an authoring grant."""
    exact(refs, ('completed', 'retired_unbid', 'epoch'))
    now = int(time.time()) if now is None else now
    retired = refs['retired_unbid']
    exact(retired, ('source', 'review', 'intent', 'completion'))
    check_source(retired['source'], 'retire-basicswap-expired-unbid-case.py')
    review = value(retired['review'])
    need(review.get('self_sha256') == retired['source']['sha256'] and review.get('completed') == refs['completed'], 'quiet_retirement_reference_changed')
    a, historical, original, stock, rows, snapshot, _ = retirement_inputs(review, home, now, fresh=False, archived=True)
    _, slot, archive = paths(home, review['successor'])
    a.r.directory(slot)
    need(a.r.names(slot) == {'intent.json', 'completion.json'} and retired['intent']['path'] == str(slot / 'intent.json') and retired['completion']['path'] == str(slot / 'completion.json'), 'quiet_fixed_retirement_records_required')
    need(canonical(value(retired['intent'])) == canonical(retirement_intent(review, retired['review']['sha256'], snapshot, archive)), 'quiet_retirement_intent_changed')
    need(canonical(value(retired['completion'])) == canonical({'schema': 1, 'intent_sha256': retired['intent']['sha256'], 'state': 'expired_unbid_native_root_archived_no_new_authority'}), 'quiet_retirement_completion_changed')
    peers = copy.deepcopy(historical['peers'])
    identities = {p: copy.deepcopy(rows[p]['smsgaddresses']) for p in PEERS}
    context = Context(a, original, historical, copy.deepcopy(peers), peers, {p: peers[p]['profile_node'] for p in PEERS}, identities, rows, stock, copy.deepcopy(refs), review, {'native': review['native']}, None)
    if refs['epoch'] is not None:
        context = apply_epoch(context, refs['epoch'], now)
    return context


def check_quiet_rows(context, peer, rows):
    need(type(context) is Context and peer in PEERS, 'quiet_validated_context_required')
    # Validate the public shape as well as the full multiset. Reordering is not
    # a history change; duplicate, missing, additional or altered rows refuse.
    exact(rows, context.archive.COLUMNS)
    for table, columns in context.archive.COLUMNS.items():
        need(type(rows[table]) is list and len(rows[table]) <= 64, 'quiet_bounded_rows_required')
        for row in rows[table]:
            exact(row, columns)
        need(sorted(map(canonical, rows[table])) == sorted(map(canonical, context.rows[peer][table])), 'quiet_accumulated_history_changed')
    return {'peer': peer, 'baseline_preserved': True, 'financial_authority': False}


def require_quiet_authors(context):
    """Explicit runtime census only; a stock backup lease is not an author."""
    need(type(context) is Context, 'quiet_validated_context_required')
    r = context.archive.r
    return h.support(context.archive, r.require_native_absent, context.author_review)


def apply_epoch(context, refs, now=None):
    """A separately reviewed cold-recovery continuity proof, never a rebind."""
    now = int(time.time()) if now is None else now
    exact(refs, ('source', 'review', 'completion'))
    check_source(refs['source'], SOURCE.name)
    need(refs['source']['sha256'] == sha(h.read(str(SOURCE))), 'quiet_epoch_source_changed')
    review = value(refs['review'])
    exact(review, ('schema', 'operation', 'history', 'before_peers', 'after_peers', 'recovery', 'observation', 'independent_review'))
    need(type(review['schema']) is int and review['schema'] == 1 and review['operation'] == 'verify_quiet_peer_epoch', 'quiet_epoch_schema_required')
    need(review['history'] == {'completed': context.refs['completed'], 'retired_unbid': context.refs['retired_unbid'], 'epoch': None} and review['before_peers'] == context.current_peers, 'quiet_epoch_predecessor_changed')
    exact(review['recovery'], PEERS)
    exact(review['observation'], ('source', 'review', 'result'))
    for ref in review['observation'].values():
        h.referenced(ref)
    observation = value(review['observation']['result'])
    exact(observation, ('schema', 'source_sha256', 'review_sha256', 'started_at', 'completed_at', 'peers', 'rows', 'runtime_watchers', 'financial_authority'))
    need(observation['source_sha256'] == review['observation']['source']['sha256'] and observation['review_sha256'] == review['observation']['review']['sha256'], 'quiet_epoch_observer_source_changed')
    observation_start, observation_end = utc_timestamp(observation['started_at']), utc_timestamp(observation['completed_at'])
    need(observation_start <= observation_end <= now, 'quiet_epoch_observation_order_changed')
    need(type(observation['schema']) is int and observation['schema'] == 1 and observation['financial_authority'] is False, 'quiet_epoch_observation_required')
    admitted = value(review['independent_review'])
    need(admitted.get('verdict') == 'admit_same_directory_quiet_peer_epoch' and admitted.get('history') == review['history'] and admitted.get('after_peers_sha256') == sha(canonical(review['after_peers'])) and admitted.get('recovery_sha256') == sha(canonical(review['recovery'])) and admitted.get('observation') == review['observation'], 'quiet_independent_epoch_review_required')
    exact(review['after_peers'], PEERS)
    need(len({review['after_peers'][p][kind]['pid'] for p in PEERS for kind in ('engine', 'supervisor')}) == 4, 'quiet_epoch_distinct_processes_required')
    for peer in PEERS:
        before, after = review['before_peers'][peer], review['after_peers'][peer]
        exact(after, before)
        need({k: v for k, v in after.items() if k not in ('engine', 'supervisor')} == {k: v for k, v in before.items() if k not in ('engine', 'supervisor')}, 'quiet_epoch_profile_or_identity_changed')
        for kind in ('engine', 'supervisor'):
            context.archive.r.process(after[kind])
            need(after[kind]['started_seconds'] <= observation_start, 'quiet_epoch_process_after_observation')
            need(after[kind] != before[kind] and all(after[kind][k] == before[kind][k] for k in ('uid', 'ruid', 'executable', 'executable_sha256')) and (after[kind]['started_seconds'], after[kind]['started_micros']) > (before[kind]['started_seconds'], before[kind]['started_micros']), 'quiet_epoch_process_not_new_or_source_changed')
        need(after['engine']['ppid'] == after['supervisor']['pid'] and observation['peers'][peer] == after, 'quiet_epoch_supervision_changed')
        check_quiet_rows(context, peer, observation['rows'][peer])
        rec = review['recovery'][peer]
        exact(rec, ('source', 'qualification', 'plan', 'admission', 'backup', 'restore'))
        check_source(rec['source'], 'backup-basicswap-mainnet-profile.py')
        qualification, plan, admission, backup, restore = [value(rec[key]) for key in ('qualification', 'plan', 'admission', 'backup', 'restore')]
        need(admission.get('history') == {'source': refs['source'], 'refs': review['history']} and admission.get('peer') == peer, 'quiet_epoch_recovery_history_changed')
        need(backup.get('schema') == restore.get('schema') == 2 and type(backup['schema']) is int and type(restore['schema']) is int and backup.get('recovery_class') == restore.get('recovery_class') == 'funded-quiescent-same-directory-content-only', 'quiet_epoch_funded_recovery_required')
        need(backup.get('state') == 'encrypted_data_complete' and restore.get('state') == 'same_directory_content_verified' and restore.get('cold_restore_qualified') is False, 'quiet_epoch_content_verification_required')
        need(backup.get('profile_node') == restore.get('profile_node') == before['profile_node'] and backup.get('scope_sha256') == restore.get('scope_sha256') == sha(canonical(plan.get('context'))) and backup.get('manifest_sha256') == restore.get('manifest_sha256') and backup.get('archive_sha256') == restore.get('archive_sha256') and backup.get('plan_sha256') == rec['plan']['sha256'] and backup.get('admission_sha256') == restore.get('admission_sha256') == rec['admission']['sha256'] and restore.get('backup_receipt_sha256') == rec['backup']['sha256'], 'quiet_epoch_recovery_receipt_changed')
        need(type(backup.get('completed_at')) is int and type(restore.get('verified_at')) is int and 0 < backup['completed_at'] <= restore['verified_at'] <= after['engine']['started_seconds'], 'quiet_epoch_recovery_order_changed')
        need(qualification.get('source_sha256') == rec['source']['sha256'], 'quiet_epoch_backup_qualification_changed')
        need(plan.get('context', {}).get('profile_node') == before['profile_node'] and admission.get('source_sha256') == rec['source']['sha256'], 'quiet_epoch_backup_scope_changed')
    need(canonical(value(refs['completion'])) == canonical({'schema': 1, 'review_sha256': refs['review']['sha256'], 'state': 'quiet_peer_epoch_verified_no_new_authority'}), 'quiet_epoch_completion_changed')
    return context._replace(current_peers=copy.deepcopy(review['after_peers']), epoch=copy.deepcopy(refs))


SuccessorHistory = namedtuple('SuccessorHistory', 'quiet archive original review current_peers rows stock_directory refs successor profile projection')


def load_successor_history(refs, successor, home, now=None):
    """Admit a distinct enrolled Maker against an explicit current epoch."""
    context = load_quiet_history(refs, home, now)
    need(refs['epoch'] is not None, 'quiet_successor_current_epoch_required')
    need(successor.get('case_id') != context.retirement['successor']['case_id'] and successor.get('review_id') != context.retirement['successor']['review_id'] and successor.get('root_node') != context.retirement['successor']['root_node'], 'quiet_distinct_successor_required')
    # This unpersisted validation view is intentionally separate from .review.
    # The old review bytes and historical peers never adopt the new lifetime.
    binding_view = copy.deepcopy(context.review)
    binding_view['peers'] = copy.deepcopy(context.current_peers)
    profile = h.support(context.archive, h.bind_successor, context.archive, successor, binding_view, context.original, home)
    plan = context.archive.read_ref({'path': context.original['sources']['stock_plan_path'], 'sha256': context.original['sources']['stock_plan_sha256']})
    need(profile['admission']['endpoint'] == '127.0.0.1:' + str(12700 + plan['peers']['peer-a']), 'quiet_successor_endpoint_changed')
    projection = h.Baseline(context.archive, refs['completed'], {'history': copy.deepcopy(context.rows), 'peers': copy.deepcopy(context.current_peers)}, context.original, None, copy.deepcopy(successor), profile, context.stock_directory)
    return SuccessorHistory(context, context.archive, context.original, context.review, context.current_peers, context.rows, context.stock_directory, copy.deepcopy(refs), copy.deepcopy(successor), profile, projection)


def check_delta(baseline, peer, stage, rows, context, now=None):
    need(type(baseline) is SuccessorHistory, 'quiet_validated_successor_required')
    return h.check_delta(baseline.projection, peer, stage, rows, context, now)


def snapshot(baseline, peer):
    need(type(baseline) is SuccessorHistory and peer in PEERS, 'quiet_validated_successor_required')
    # Existing public SQL implementation; ownership guards remain caller-owned.
    return h.snapshot(baseline.projection, peer)


support, public_cause = h.support, h.public_cause


def run(argv=None):
    class Parser(argparse.ArgumentParser):
        def error(self, _):
            need(False, 'quiet_invalid_public_arguments')
    parser = Parser(description=__doc__)
    parser.add_argument('--refs', required=True)
    args = parser.parse_args(argv)
    load_quiet_history(value({'path': args.refs, 'sha256': sha(h.read(args.refs))}), Path(pwd.getpwuid(os.getuid()).pw_dir))
    return {'ok': True, 'mode': 'check', 'runtime_checked': False, 'writes': False, 'financial_authority': False}


if __name__ == '__main__':
    try:
        print(canonical(run()).decode())
    except Exception as error:
        print(canonical({'ok': False, 'cause': h.public_cause(error), 'financial_authority': False}).decode())
        sys.exit(1)
