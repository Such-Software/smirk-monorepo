#!/usr/bin/env python3
"""Read-only completed history constraints for one separately enrolled case.

No archive mutation, current journal access, authentication, transport, wallet
maintenance or financial command. The old archive source pair stays immutable.
"""
import argparse
import copy
import errno
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pwd
import stat
import sys
import time
from collections import namedtuple

sys.dont_write_bytecode = True
ARCHIVE_SHA = 'b9036d03e2454d7f26f16ac2d240c8c17643afbf4b54e53d8d1144cb91a5e1c5'
RETIRE_SHA = '333c5c6d4323557b79ac04a0a383fc74b62a68fa913f7c13363e42a7c7a939f2'
MAKER_SHA = '1e4d3a133421ed110377804dfeb7a8816d7e7dfdfb271055c9e26252c6b6735d'
LIMIT = 65536
PUBLIC_CAUSES = set()
Baseline = namedtuple('Baseline', 'archive refs review original txs successor profile stock_directory')


class Refusal(Exception):
    pass


def need(value, cause):
    PUBLIC_CAUSES.add(cause)
    if not value:
        raise Refusal(cause)


def public_cause(error):
    if isinstance(error, Refusal) and str(error) in PUBLIC_CAUSES:
        return str(error)
    if isinstance(error, OSError):
        return 'history_os_' + errno.errorcode.get(error.errno, 'UNKNOWN').lower()
    return 'history_unknown_exception'


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def decode(raw):
    def pairs(values):
        result = {}
        for key, value in values:
            need(key not in result, 'history_duplicate_json_field')
            result[key] = value
        return result
    def constant(_):
        need(False, 'history_nonfinite_json_refused')
    try:
        return json.loads(raw, object_pairs_hook=pairs, parse_constant=constant)
    except (ValueError, UnicodeError):
        need(False, 'history_invalid_json')


def exact(value, fields):
    need(isinstance(value, dict) and set(value) == set(fields), 'history_exact_fields_required')


def read(path):
    need(isinstance(path, str) and len(path) <= 2048 and os.path.isabs(path) and os.path.normpath(path) == path and not any(ord(v) < 32 or ord(v) == 127 for v in path), 'history_absolute_path_required')
    path = Path(path)
    for entry in (path, *path.parents):
        info = entry.lstat()
        need(not stat.S_ISLNK(info.st_mode) and info.st_uid in (0, os.getuid()) and (not info.st_mode & 0o022 or info.st_uid == 0 and info.st_mode & stat.S_ISVTX), 'history_unsafe_path')
    before = path.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_size <= LIMIT, 'history_bounded_regular_file_required')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        opened = os.fstat(fd)
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            data = stream.read(LIMIT + 1)
        after = os.fstat(fd)
        need((before.st_dev, before.st_ino) == (opened.st_dev, opened.st_ino) and (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns) == (after.st_size, after.st_mtime_ns, after.st_ctime_ns) and len(data) == after.st_size <= LIMIT, 'history_file_changed')
        return data
    finally:
        os.close(fd)


def referenced(ref):
    exact(ref, ('path', 'sha256'))
    raw = read(ref['path'])
    need(isinstance(ref['sha256'], str) and sha(raw) == ref['sha256'], 'history_reference_changed')
    return raw


def compile_module(path, raw):
    spec = importlib.util.spec_from_file_location('retained_completed_archive', path)
    module = importlib.util.module_from_spec(spec)
    exec(compile(raw, path, 'exec'), module.__dict__)
    return module


def load_archive(ref):
    need(isinstance(ref, dict) and ref.get('sha256') == ARCHIVE_SHA, 'history_qualified_archive_required')
    raw = referenced(ref)
    path = Path(ref['path'])
    need(path.name == 'archive-basicswap-completed-case.py', 'history_archive_source_name')
    for name, digest in (('retire-basicswap-unstarted-case.py', RETIRE_SHA), ('control-basicswap-stock-maker.py', MAKER_SHA)):
        need(sha(read(str(path.with_name(name)))) == digest, 'history_archive_dependency_changed')
    return compile_module(str(path), raw)


def support(a, function, *args, **kwargs):
    try:
        return function(*args, **kwargs)
    except Refusal:
        raise
    except Exception as error:
        cause = a.m.cause(error)
        # The exact source mapper registers only its fixed guard/errno causes.
        PUBLIC_CAUSES.add(cause)
        raise Refusal(cause) from None


def bind_successor(a, successor, old_review, old, home):
    exact(successor, ('case_id', 'review_id', 'native_peer', 'root_node', 'profile', 'enrollment_intent', 'enrollment_receipt'))
    for key in ('case_id', 'review_id'):
        a.r.digest(successor[key])
        need(successor[key] != '0' * 64 and successor[key] != old['case'][key], 'history_distinct_successor_required')
    need(successor['native_peer'] == 'peer-a', 'history_fixed_native_maker_peer_required')
    root = a.r.root_path(home)
    a.r.validate_node(successor['root_node'])
    need(successor['root_node'] != old_review['native']['root_node'], 'history_old_root_inode_reused')
    a.r.directory(root, successor['root_node'])
    raw = {}
    for key, leaf in (('profile', 'active-case.json'), ('enrollment_intent', 'enrollment-intent.json'), ('enrollment_receipt', 'enrollment-receipt.json')):
        need(successor[key].get('path') == str(root / leaf), 'history_fixed_successor_path_required')
        raw[key] = a.r.referenced(successor[key])
    profile, intent, receipt = [a.m.decode(raw[key]) for key in ('profile', 'enrollment_intent', 'enrollment_receipt')]
    exact(profile, ('schema', 'applicationIdentifier', 'reviewId', 'walletFingerprint', 'mandate', 'admission', 'exposure', 'process', 'reviewed'))
    need(type(profile['schema']) is int and profile['schema'] == 1 and profile['applicationIdentifier'] == a.r.APP_ID, 'history_successor_profile_domain_changed')
    mandate, admission = profile['mandate'], profile['admission']
    need(profile['reviewId'] == successor['review_id'] == a.r.array_digest(admission.get('evidence_digest')) and a.r.array_digest(mandate.get('case_id')) == a.r.array_digest(admission.get('case_id')) == successor['case_id'], 'history_successor_case_binding_changed')
    need(mandate.get('side') == 'Maker' and mandate.get('direction') == 'LtcForWow', 'history_fixed_successor_role_required')
    need(admission.get('network') == 'mainnet' and admission.get('source_commit') == a.m.PIN and admission.get('version') == '0.19.0' and type(admission.get('protocol_version')) is int and admission['protocol_version'] == 7, 'history_successor_source_changed')
    need(admission.get('dedicated_wallets') is True and admission.get('exclusive_case') is True, 'history_successor_scope_changed')
    need(mandate.get('peer_messaging_address') == old['case']['local_messaging_address'] and admission.get('local_messaging_address') == old['case']['peer_messaging_address'], 'history_successor_peer_changed')
    engine = old_review['peers']['peer-a']['engine']
    wanted = {'pid': engine['pid'], 'uid': engine['uid'], 'startedSeconds': engine['started_seconds'], 'startedMicros': engine['started_micros'], 'executable': engine['executable'], 'executableSha256': engine['executable_sha256']}
    need(profile['process'] == wanted, 'history_successor_engine_changed')
    for key in ('ltc_atoms', 'wow_atoms', 'max_ltc_fee_rate', 'max_wow_fee_rate'):
        a.m.integer(mandate.get(key), 1, 2**64 - 1)
    a.m.integer(mandate.get('offer_ttl_secs'), 600, 86400)
    a.m.integer(mandate.get('lock_secs'), 7200, 345600)
    exact(mandate.get('selected_fee_rates'), ('ltc', 'wow'))
    for coin in ('ltc', 'wow'):
        a.m.integer(mandate['selected_fee_rates'][coin], 1, mandate['max_' + coin + '_fee_rate'])
    exact(intent, ('schema', 'caseId', 'reviewId', 'account', 'profileSha256', 'profileBytes', 'admittedAt'))
    need(type(intent['schema']) is int and intent['schema'] == 1 and intent['caseId'] == successor['case_id'] and intent['reviewId'] == successor['review_id'] and intent['account'] == successor['case_id'] + '/' + successor['review_id'] and intent['profileSha256'] == sha(raw['profile']) and isinstance(intent['profileBytes'], str) and intent['profileBytes'].encode() == raw['profile'], 'history_successor_enrollment_intent_changed')
    a.m.integer(mandate.get('valid_until'), 2, 2**53 - 1)
    a.m.integer(admission.get('valid_until'), 2, 2**53 - 1)
    a.m.integer(intent['admittedAt'], 1, min(mandate['valid_until'], admission['valid_until']) - 1)
    need(canonical(receipt) == canonical({'schema': 1, 'status': 'enrolled-not-financially-qualified', 'intentSha256': sha(raw['enrollment_intent']), 'caseId': successor['case_id'], 'reviewId': successor['review_id']}), 'history_successor_enrollment_receipt_changed')
    a.r.directory(root, successor['root_node'])
    return profile


def load_completed(refs, successor, home, now=None):
    """Old durable completion plus distinct fresh enrollment, no root reset."""
    exact(refs, ('source', 'review', 'intent', 'completion'))
    a = load_archive(refs['source'])
    now = int(time.time()) if now is None else now
    def checked():
        raw = a.r.referenced(refs['review'])
        review = a.m.decode(raw)
        need(canonical(review) == raw and review.get('self_sha256') == ARCHIVE_SHA, 'history_original_canonical_review_required')
        original, txs = a.validate(review, home, now, fresh=False)
        _, slot, archived = a.paths(home, original['case'])
        a.r.directory(slot)
        need(a.r.names(slot) == {'intent.json', 'completion.json'}, 'history_durable_completion_required')
        need(refs['intent']['path'] == str(slot / 'intent.json') and refs['completion']['path'] == str(slot / 'completion.json'), 'history_fixed_completion_paths_required')
        snapshot = a.native_snapshot(review, original, archived)
        intent_raw = a.r.referenced(refs['intent'])
        intent = a.m.decode(intent_raw)
        need(canonical(intent) == intent_raw, 'history_canonical_intent_required')
        need(canonical(intent) == canonical({'schema': 1, 'operation': 'archive_completed_wow_ltc_success', 'review_sha256': refs['review']['sha256'], 'case_id': original['case']['case_id'], 'review_id': original['case']['review_id'], 'root_node': review['native']['root_node'], 'files': snapshot, 'archive': archived.name, 'state': 'rename_may_occur_no_new_authority'}), 'history_completed_intent_changed')
        completion_raw = a.r.referenced(refs['completion'])
        completion = a.m.decode(completion_raw)
        need(canonical(completion) == completion_raw and canonical(completion) == canonical({'schema': 1, 'intent_sha256': refs['intent']['sha256'], 'state': 'completed_native_root_archived_no_new_authority'}), 'history_completed_receipt_changed')
        profile = bind_successor(a, successor, review, original, home)
        sources = original['sources']
        plan = a.read_ref({'path': sources['stock_plan_path'], 'sha256': sources['stock_plan_sha256']})
        need(profile['admission']['endpoint'] == '127.0.0.1:' + str(12700 + plan['peers']['peer-a']), 'history_successor_endpoint_changed')
        return Baseline(a, copy.deepcopy(refs), review, original, txs, copy.deepcopy(successor), profile, Path(plan['directory']))
    return support(a, checked)


def snapshot(baseline, peer):
    """Caller supplies fresh process/accepted-owner guards; this reads SQL only."""
    need(type(baseline) is Baseline and peer in ('peer-a', 'peer-b'), 'history_validated_baseline_required')
    a = baseline.archive
    need(sha(referenced(baseline.refs['source'])) == ARCHIVE_SHA, 'history_archive_source_changed')
    return support(a, a.database_snapshot, baseline.stock_directory / peer, baseline.review['peers'][peer]['profile_node'])


def check_delta(baseline, peer, stage, observed_rows, directed_context, now=None):
    """Preserve every old row; admit only the exact named new-case stage."""
    need(type(baseline) is Baseline and peer in ('peer-a', 'peer-b'), 'history_validated_baseline_required')
    a = baseline.archive
    def checked():
        exact(observed_rows, a.COLUMNS)
        for table, columns in a.COLUMNS.items():
            rows = observed_rows[table]
            need(isinstance(rows, list) and len(rows) <= 64, 'history_bounded_rows_required')
            for row in rows:
                exact(row, columns)
            need(len({canonical(row) for row in rows}) == len(rows), 'history_duplicate_rows')
        old = baseline.review['history'][peer]
        delta = {}
        for table in a.COLUMNS:
            remaining = copy.deepcopy(observed_rows[table])
            for row in old[table]:
                matches = [index for index, value in enumerate(remaining) if canonical(value) == canonical(row)]
                need(len(matches) == 1, 'history_old_row_changed_or_missing')
                remaining.pop(matches[0])
            delta[table] = remaining
        counts = {'num_sent_offers': len(old['sentoffers']), 'num_sent_bids': sum(row['was_sent'] == 1 for row in old['bids']), 'num_recv_bids': sum(row['was_received'] == 1 for row in old['bids'])}
        need(stage in ('baseline_only', 'new_offer_only', 'new_sent_bid', 'new_received_bid'), 'history_unknown_stage')
        if stage == 'baseline_only':
            need(directed_context is None and not any(delta.values()), 'history_unreviewed_current_rows')
            return {'baseline_preserved': True, 'historical_counts': counts, 'stage': stage, 'peer': peer, 'financial_authority': False}
        context = directed_context
        exact(context, ('case_id', 'review_id', 'offer_id', 'bid_id', 'peer_offer_views', 'fee_rates'))
        need(context['case_id'] == baseline.successor['case_id'] and context['review_id'] == baseline.successor['review_id'], 'history_current_case_changed')
        offer_id, bid_id = context['offer_id'], context['bid_id']
        need(isinstance(offer_id, str) and a.m.ID.fullmatch(offer_id) and offer_id != '0' * 56 and all(row['offer_id'] != offer_id for row in old['offers']), 'history_distinct_current_offer_required')
        mandate = baseline.profile['mandate']
        exact(context['peer_offer_views'], ('peer-a', 'peer-b'))
        current_time = int(time.time()) if now is None else now
        for view in context['peer_offer_views'].values():
            exact(view, ('created_at', 'expire_at', 'amount_negotiable'))
            a.m.integer(view['created_at'], 1, current_time + 600)
            a.m.integer(view['expire_at'], current_time + 1, 2**53 - 1)
            need(600 <= view['expire_at'] - view['created_at'] <= mandate['offer_ttl_secs'] and type(view['amount_negotiable']) is int and view['amount_negotiable'] in (0, 1), 'history_current_offer_time_or_negotiability_changed')
        left, right = context['peer_offer_views'].values()
        need(abs(left['created_at'] - right['created_at']) <= 600 and left['expire_at'] - left['created_at'] == right['expire_at'] - right['created_at'], 'history_current_peer_views_conflict')
        exact(context['fee_rates'], ('ltc', 'wow'))
        fees = context['fee_rates']
        need(type(fees['ltc']) is int and fees['ltc'] == mandate['selected_fee_rates']['ltc'], 'history_current_selected_ltc_rate_changed')
        a.m.integer(fees['wow'], 1, mandate['max_wow_fee_rate'])
        view = context['peer_offer_views'][peer]
        expected_offer = dict(zip(a.COLUMNS['offers'], (offer_id, 1, 7, 3, 9, mandate['ltc_atoms'], mandate['wow_atoms'], mandate['ltc_atoms'], view['expire_at'] - view['created_at'], 2, mandate['lock_secs'], 5, baseline.original['case']['peer_messaging_address'], baseline.original['case']['local_messaging_address'], view['created_at'], view['expire_at'], view['amount_negotiable'], 0, int(peer == 'peer-a'), 0, 0 if peer == 'peer-a' else None, 'nostr')))
        sequence = ((mandate['lock_secs'] + 511) // 512) | (1 << 22)
        expected_fee = {'offer_id': offer_id, 'a_fee_rate': fees['ltc'], 'b_fee_rate': fees['wow'], 'lock_time_1': sequence, 'lock_time_2': sequence}
        need(canonical(delta['offers']) == canonical([expected_offer]) and canonical(delta['xmr_offers']) == canonical([expected_fee]), 'history_current_offer_terms_changed')
        need(delta['sentoffers'] == ([{'offer_id': offer_id}] if peer == 'peer-a' else []), 'history_current_sent_offer_changed')
        need(not delta['smsgaddresses'] and not delta['transactions'], 'history_unreviewed_identity_or_transaction')
        if stage == 'new_offer_only':
            need(bid_id is None and not delta['bids'] and not delta['xmr_swaps'], 'history_pretake_bid_or_swap_present')
        else:
            need((stage, peer) in (('new_sent_bid', 'peer-b'), ('new_received_bid', 'peer-a')), 'history_bid_stage_peer_changed')
            need(isinstance(bid_id, str) and a.m.ID.fullmatch(bid_id) and bid_id != '0' * 56 and all(row['bid_id'] != bid_id for row in old['bids']), 'history_distinct_current_bid_required')
            need(len(delta['bids']) == 1 and len(delta['xmr_swaps']) == 1, 'history_exact_current_bid_and_swap_required')
            bid = delta['bids'][0]
            sent = stage == 'new_sent_bid'
            active, inactive = ('was_sent', 'was_received') if sent else ('was_received', 'was_sent')
            need(bid['bid_id'] == bid_id and bid['offer_id'] == offer_id and type(bid['state']) is int and bid['state'] == (1 if sent else 3), 'history_current_bid_state_or_binding_changed')
            need(type(bid[active]) is int and bid[active] == 1 and (bid[inactive] is None or type(bid[inactive]) is int and bid[inactive] == 0) and (bid['in_progress'] is None or type(bid['in_progress']) is int and bid['in_progress'] == 0), 'history_current_bid_inactive_role_changed')
            need(type(bid['amount']) is int and bid['amount'] == mandate['ltc_atoms'] and type(bid['amount_to']) is int and bid['amount_to'] == mandate['wow_atoms'], 'history_current_bid_amount_changed')
            swap = delta['xmr_swaps'][0]
            need(swap['bid_id'] == bid_id and all(value is None for key, value in swap.items() if key != 'bid_id'), 'history_current_swap_transactions_present')
        return {'baseline_preserved': True, 'historical_counts': counts, 'stage': stage, 'peer': peer, 'current_offer_id': offer_id, 'current_bid_id': bid_id, 'financial_authority': False}
    return support(a, checked)


def run(argv=None):
    class Parser(argparse.ArgumentParser):
        def error(self, _):
            need(False, 'history_invalid_public_arguments')
    parser = Parser(description=__doc__)
    parser.add_argument('--refs', required=True)
    parser.add_argument('--successor', required=True)
    args = parser.parse_args(argv)
    refs, successor = decode(read(args.refs)), decode(read(args.successor))
    load_completed(refs, successor, Path(pwd.getpwuid(os.getuid()).pw_dir))
    return {'ok': True, 'mode': 'check', 'database': False, 'network': False, 'writes': False, 'financial_authority': False}


if __name__ == '__main__':
    try:
        print(json.dumps(run(), sort_keys=True))
    except Exception as error:
        print(json.dumps({'ok': False, 'cause': public_cause(error), 'financial_authority': False}), file=sys.stderr)
        sys.exit(1)
