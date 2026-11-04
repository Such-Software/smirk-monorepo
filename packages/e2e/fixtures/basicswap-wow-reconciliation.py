"""Pure bounded WOW recipient and daemon assertions for settlement E2E.

Callers bind the authenticated sources, exact bid transaction IDs, independently
reviewed primary wallet identity, and observation freshness. A deposit subaddress
must not stand in for that primary identity. Raw responses stay in memory; only
explicit public projections leave these functions. No transport or wallet method
is provided here.

Daemon inclusion and decoded fees remain assertions. These functions do not
verify WOW chainwork, transaction hashes, private lock amounts, key-image linkage,
wallet custody or complete swap settlement, and confer no financial authority.
"""
import hashlib
import json
import re

HEX = re.compile(r'[0-9a-f]{64}\Z')
BASE58 = re.compile(r'[1-9A-HJ-NP-Za-km-z]+\Z')
U64 = (1 << 64) - 1
MAX_JSON = 512 * 1024
MAX_DECODED_TX = 256 * 1024
MAX_INCOMING = 128
MAX_JSON_DEPTH = 64
LOCK = 'XMR_SWAP_B_LOCK'
SWEEP = 'XMR_SWAP_B_LOCK_SPEND'


class Refusal(Exception):
    """Static cause only; never include response text in an error."""


def need(condition, code):
    if not condition:
        raise Refusal(code)


def integer(value, low=0, high=U64):
    need(type(value) is int and low <= value <= high, 'invalid_public_integer')
    return value


def digest(value):
    need(isinstance(value, str) and HEX.fullmatch(value), 'invalid_public_digest')
    return value


def decode_json(raw, maximum=MAX_JSON):
    """Reject duplicate fields, nonfinite values and oversized UTF-8 inputs."""
    integer(maximum, 1, MAX_JSON)
    need(isinstance(raw, (str, bytes)) and len(raw) <= maximum, 'bounded_json_required')

    def pairs(items):
        result = {}
        for key, value in items:
            need(key not in result, 'duplicate_json_field')
            result[key] = value
        return result

    try:
        need(not isinstance(raw, str) or len(raw.encode('utf-8')) <= maximum,
             'bounded_json_required')
        value = json.loads(raw, object_pairs_hook=pairs,
                           parse_constant=lambda _: (_ for _ in ()).throw(Refusal('nonfinite_json')))
        pending = [(value, 0)]
        while pending:
            item, depth = pending.pop()
            need(depth <= MAX_JSON_DEPTH, 'json_nesting_bound')
            if isinstance(item, dict):
                pending.extend((child, depth + 1) for child in item.values())
            elif isinstance(item, list):
                pending.extend((child, depth + 1) for child in item)
        return value
    except (ValueError, UnicodeError, RecursionError):
        raise Refusal('invalid_json') from None


def address_hash(value):
    need(isinstance(value, str) and value.isascii() and 90 <= len(value) <= 110
         and BASE58.fullmatch(value), 'public_wow_address_shape_unknown')
    return hashlib.sha256(value.encode()).hexdigest()


def check_primary_address(raw, main_address_sha256):
    """Check both primary fields against the separately bound main identity."""
    digest(main_address_sha256)
    need(isinstance(raw, dict) and address_hash(raw.get('address')) == main_address_sha256,
         'expected_main_identity_mismatch')
    rows = raw.get('addresses')
    need(isinstance(rows, list) and len(rows) == 1 and isinstance(rows[0], dict)
         and type(rows[0].get('address_index')) is int and rows[0]['address_index'] == 0
         and address_hash(rows[0].get('address')) == main_address_sha256,
         'exact_primary_address_required')


def project_wow_daemon(raw, *, lock_txid, sweep_txid=None):
    """Project only the exact requested lock and optional sweep transaction."""
    ids = {LOCK: digest(lock_txid)}
    if sweep_txid is not None:
        ids[SWEEP] = digest(sweep_txid)
        need(lock_txid != sweep_txid, 'distinct_lock_and_sweep_required')
    need(isinstance(raw, dict) and raw.get('status') == 'OK'
         and type(raw.get('untrusted')) is bool, 'daemon_response_unavailable')
    # Pinned epee omits empty vectors. Null is malformed, and complete requested
    # ID coverage below prevents omission from becoming a false empty success.
    rows, missing = raw.get('txs', []), raw.get('missed_tx', [])
    need(isinstance(rows, list) and len(rows) <= 2 and isinstance(missing, list)
         and len(missing) <= 2, 'bounded_daemon_inventory_required')
    expected = set(ids.values())
    missed = [digest(item) for item in missing]
    need(len(set(missed)) == len(missed) and set(missed) <= expected,
         'daemon_missing_ids_mismatch')
    indexed = {}
    for row in rows:
        need(isinstance(row, dict), 'invalid_daemon_transaction')
        identifier = digest(row.get('tx_hash'))
        need(identifier in expected and identifier not in indexed and identifier not in missed,
             'daemon_transaction_ids_mismatch')
        need(type(row.get('in_pool')) is bool and type(row.get('double_spend_seen')) is bool,
             'daemon_inclusion_flags_unknown')
        encoded = row.get('as_json')
        need(isinstance(encoded, str), 'decoded_transaction_required')
        tx = decode_json(encoded, MAX_DECODED_TX)
        need(isinstance(tx, dict) and type(tx.get('version')) is int and tx['version'] == 2
             and isinstance(tx.get('rct_signatures'), dict), 'wow_transaction_fee_unknown')
        integer(tx.get('unlock_time'))
        integer(tx['rct_signatures'].get('type'), 1, 255)
        fee = integer(tx['rct_signatures'].get('txnFee'))
        projection = {'type': next(kind for kind, value in ids.items() if value == identifier),
                      'txid': identifier, 'fee_atoms': str(fee),
                      'fee_evidence': 'reviewed_daemon_decoded_transaction_assertion',
                      'status': 'pool_only' if row['in_pool'] else 'daemon_reports_block_inclusion',
                      'double_spend_seen': row['double_spend_seen'],
                      'block_height': None, 'confirmations': None,
                      'transaction_hash_independently_verified': False,
                      'canonical_chain_independently_verified': False}
        if not row['in_pool']:
            projection['block_height'] = integer(row.get('block_height'), 1)
            projection['confirmations'] = integer(row.get('confirmations'), 1)
        indexed[identifier] = projection
    need(set(indexed) | set(missed) == expected, 'daemon_transaction_coverage_unknown')
    return {'untrusted': raw['untrusted'], 'transactions': [
        indexed[identifier] if identifier in indexed else
        {'type': kind, 'txid': identifier, 'status': 'unknown_not_found', 'fee_atoms': None,
         'block_height': None, 'confirmations': None}
        for kind, identifier in ids.items()]}


def project_wow_incoming(raw, *, sweep_txid, main_address_sha256, trade_amount_atoms):
    """Select one cached confirmed incoming row; absent receipt stays unknown."""
    digest(sweep_txid)
    digest(main_address_sha256)
    integer(trade_amount_atoms, 1)
    need(isinstance(raw, dict), 'cached_wallet_transfers_unknown')
    for key in ('out', 'pending', 'failed', 'pool'):
        need(raw.get(key, []) == [], 'unexpected_transfer_category')
    rows = raw.get('in', [])
    need(isinstance(rows, list) and len(rows) <= MAX_INCOMING, 'bounded_incoming_inventory_required')
    matches = []
    for row in rows:
        need(isinstance(row, dict), 'invalid_incoming_transfer')
        if digest(row.get('txid')) == sweep_txid:
            matches.append(row)
    need(len(matches) <= 1, 'ambiguous_recipient_transfer')
    if not matches:
        return {'status': 'unknown_no_cached_confirmed_recipient_entry', 'txid': sweep_txid,
                'recipient_address_sha256': main_address_sha256, 'received_atoms': None}
    row = matches[0]
    need(row.get('type') == 'in' and address_hash(row.get('address')) == main_address_sha256,
         'exact_incoming_recipient_required')
    index = row.get('subaddr_index')
    need(isinstance(index, dict) and set(index) == {'major', 'minor'}
         and type(index['major']) is int and index['major'] == 0
         and type(index['minor']) is int and index['minor'] == 0,
         'exact_primary_incoming_index_required')
    need(type(row.get('locked')) is bool, 'wallet_lock_state_unknown')
    return {'status': 'cached_confirmed_recipient_entry', 'txid': sweep_txid,
            'recipient_address_sha256': main_address_sha256,
            'received_atoms': str(integer(row.get('amount'), 1, trade_amount_atoms)),
            'wallet_reported_fee_atoms': str(integer(row.get('fee'))),
            'block_height': integer(row.get('height'), 1),
            'wallet_confirmations': integer(row.get('confirmations'), 1),
            'locked': row['locked'], 'unlock_time': integer(row.get('unlock_time')),
            'spendability_verified': False}


def assert_wow_receipt(daemon_response, primary_before, incoming_response, primary_after, *,
                       lock_txid, sweep_txid, main_address_sha256, trade_amount_atoms,
                       required_confirmations, max_lock_fee_atoms, max_sweep_fee_atoms):
    """Assert reported inclusion, unlocked receipt and bounded fee accounting.

    Caller-supplied response order does not prove RPC order or exclusivity. The
    caller must bracket its cached transfer read, keep pool=false, bind owner and
    transport, and never substitute a sender's outgoing address for the recipient.
    """
    integer(trade_amount_atoms, 1)
    integer(required_confirmations, 1, 1000)
    integer(max_lock_fee_atoms)
    integer(max_sweep_fee_atoms)
    digest(sweep_txid)
    check_primary_address(primary_before, main_address_sha256)
    chain = project_wow_daemon(daemon_response, lock_txid=lock_txid, sweep_txid=sweep_txid)
    need(chain['untrusted'] is False, 'daemon_reported_untrusted_response')
    recipient = project_wow_incoming(incoming_response, sweep_txid=sweep_txid,
                                     main_address_sha256=main_address_sha256,
                                     trade_amount_atoms=trade_amount_atoms)
    check_primary_address(primary_after, main_address_sha256)
    for row in chain['transactions']:
        need(row['status'] == 'daemon_reports_block_inclusion', 'included_lock_and_sweep_required')
        need(row['double_spend_seen'] is False, 'daemon_reported_double_spend')
        need(row['confirmations'] >= required_confirmations, 'daemon_confirmation_floor_not_met')
    lock, sweep = chain['transactions']
    need(int(lock['fee_atoms']) <= max_lock_fee_atoms
         and int(sweep['fee_atoms']) <= max_sweep_fee_atoms, 'reviewed_fee_limit_exceeded')
    need(recipient['status'] == 'cached_confirmed_recipient_entry', 'cached_recipient_required')
    need(recipient['locked'] is False, 'recipient_still_locked')
    need(recipient['wallet_confirmations'] >= required_confirmations,
         'recipient_confirmation_floor_not_met')
    need(recipient['block_height'] == sweep['block_height'], 'recipient_inclusion_height_mismatch')
    need(recipient['wallet_reported_fee_atoms'] == sweep['fee_atoms'], 'reported_sweep_fee_mismatch')
    need(int(recipient['received_atoms']) + int(sweep['fee_atoms']) == trade_amount_atoms,
         'net_recipient_and_fee_mismatch')
    fees = integer(int(lock['fee_atoms']) + int(sweep['fee_atoms']))
    return {'daemon': chain, 'recipient': recipient,
            'trade_amount_atoms': str(trade_amount_atoms), 'total_observed_fee_atoms': str(fees),
            'required_confirmations': required_confirmations,
            'provided_primary_identities_match': True,
            'recipient_and_daemon_height_agree': True,
            'net_recipient_plus_sweep_fee_matches_trade': True,
            'private_lock_amount_verified': False, 'key_image_spend_linkage_verified': False,
            'financial_authority': False, 'settlement_verified': False}
