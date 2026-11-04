#!/usr/bin/env python3
"""Public transaction IDs from an operator-supplied immutable BasicSwap snapshot.

Pinned source/schema profile only, not peer provenance or chain confirmation.
Never opens a live peer DB, creates/copies a snapshot, or selects secret/raw-tx
columns. The operator must provide a quiesced, standalone owner-only snapshot.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import time

REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'
SOURCE_HASHES = {
    'db.py': 'fba72f320f7670f8dfe35a64e490352198576dd6d1c860c0090236d5f2d80fa0',
    'basicswap_util.py': '2b00f0a331cc734ddd4c5ca36fe48341bda9639403d845de09a94fc2b4adf60e',
    'basicswap.py': '9e3f1c04900ff7c98afdc92eac0e319fa531ce78e5956e0ad1033c7e8d5c502d',
}
# Required public-column profile, from db.py at the pinned commit. Additional
# upstream columns may contain secrets and are never selected. PRAGMA reads
# schema metadata only. Primary-key order must match the actual source tables.
PROFILE = {
    'kv_int': {'key': ('TEXT', 1), 'value': ('INTEGER', 0)},
    'bids': {'bid_id': ('BLOB', 1), 'offer_id': ('BLOB', 0), 'protocol_version': ('INTEGER', 0)},
    'offers': {'offer_id': ('BLOB', 1), 'coin_from': ('INTEGER', 0), 'coin_to': ('INTEGER', 0),
               'swap_type': ('INTEGER', 0), 'protocol_version': ('INTEGER', 0)},
    'xmr_swaps': {'swap_id': ('INTEGER', 1), 'bid_id': ('BLOB', 0), 'a_lock_tx_id': ('BLOB', 0),
                  'a_lock_tx_vout': ('INTEGER', 0), 'a_lock_spend_tx_id': ('BLOB', 0),
                  'a_lock_refund_tx_id': ('BLOB', 0), 'a_lock_refund_spend_tx_id': ('BLOB', 0),
                  'b_lock_tx_id': ('BLOB', 0)},
    'transactions': {'bid_id': ('BLOB', 1), 'tx_type': ('INTEGER', 2), 'txid': ('BLOB', 0),
                     'vout': ('INTEGER', 0), 'chain_height': ('INTEGER', 0), 'state': ('INTEGER', 0),
                     'spend_txid': ('BLOB', 0), 'spend_n': ('INTEGER', 0)},
}
TYPES = {7: 'ltc_lock', 8: 'ltc_claim', 9: 'ltc_refund', 10: 'ltc_refund_spend',
         11: 'ltc_refund_swipe', 12: 'wow_lock', 13: 'wow_redeem', 14: 'wow_recover',
         16: 'ltc_mercy', 18: 'ltc_swipe_sweep'}
XMR_IDS = {'a_lock_tx_id': 'ltc_lock', 'a_lock_spend_tx_id': 'ltc_claim',
           'a_lock_refund_tx_id': 'ltc_refund', 'a_lock_refund_spend_tx_id': 'ltc_refund_spend',
           'b_lock_tx_id': 'wow_lock'}
ALLOWED_READS = {name: set(columns) for name, columns in PROFILE.items()}
CODES = {'source_unavailable', 'source_not_pinned', 'invalid_expected_context', 'unsafe_snapshot',
         'snapshot_sidecars_present', 'snapshot_changed', 'schema_mismatch', 'schema_version_mismatch',
         'snapshot_unavailable', 'snapshot_read_failed', 'snapshot_deadline', 'bid_missing',
         'bid_link_mismatch', 'pair_mismatch', 'protocol_mismatch', 'conflicting_rows',
         'malformed_public_row', 'conflicting_transaction_ids'}


class ObservationRefusal(Exception):
    def __init__(self, code):
        self.code = code if code in CODES else 'snapshot_read_failed'
        super().__init__(self.code)


def require(condition, code):
    if not condition:
        raise ObservationRefusal(code)


def verify_reference(reference):
    try:
        head = subprocess.check_output(['git', '-C', str(reference), 'rev-parse', 'HEAD'], stderr=subprocess.DEVNULL, timeout=5).decode().strip()
        dirty = subprocess.check_output(['git', '-C', str(reference), 'status', '--porcelain'], stderr=subprocess.DEVNULL, timeout=5)
        require(head == REFERENCE and not dirty, 'source_not_pinned')
        for name, expected in SOURCE_HASHES.items():
            require(hashlib.sha256((Path(reference) / 'basicswap' / name).read_bytes()).hexdigest() == expected, 'source_not_pinned')
    except (OSError, subprocess.SubprocessError, UnicodeError):
        raise ObservationRefusal('source_unavailable') from None


def _blob(value, size, optional=False):
    if value is None and optional:
        return None
    require(type(value) is bytes and len(value) == size, 'malformed_public_row')
    return value.hex()


def _number(value, maximum, optional=False):
    if value is None and optional:
        return None
    require(type(value) is int and 0 <= value <= maximum, 'malformed_public_row')
    return value


def _identity(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _safe_file(path):
    require(path.is_absolute(), 'unsafe_snapshot')
    # Literal paths only; no symlink in the snapshot path or its ancestors.
    for component in (path, *path.parents):
        require(not stat.S_ISLNK(component.lstat().st_mode), 'unsafe_snapshot')
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
            and stat.S_IMODE(info.st_mode) in (0o400, 0o600) and info.st_nlink == 1
            and 0 < info.st_size <= 1024 * 1024 * 1024, 'unsafe_snapshot')
    for suffix in ('-wal', '-shm', '-journal'):
        require(not os.path.lexists(str(path) + suffix), 'snapshot_sidecars_present')
    return info


def _schema(connection):
    rows = connection.execute("SELECT name, type FROM sqlite_schema WHERE name IN ('kv_int','bids','offers','xmr_swaps','transactions') LIMIT 6").fetchall()
    require(dict(rows) == {name: 'table' for name in PROFILE}, 'schema_mismatch')
    for table, columns in PROFILE.items():
        metadata = connection.execute(f'PRAGMA table_info({table})').fetchall()
        actual = {row[1]: (row[2].upper(), row[5]) for row in metadata}
        require(all(actual.get(name) == shape for name, shape in columns.items()), 'schema_mismatch')
        expected_pk = sorted((position, name) for name, (_, position) in columns.items() if position)
        require(sorted((row[5], row[1]) for row in metadata if row[5]) == expected_pk, 'schema_mismatch')


def _authorizer(action, table, column, _database, _trigger):
    if action == sqlite3.SQLITE_SELECT:
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_READ and column in ALLOWED_READS.get(table, set()):
        return sqlite3.SQLITE_OK
    return sqlite3.SQLITE_DENY


def observe_transactions(snapshot, *, reference, bid_id, offer_id, coin_from, coin_to, timeout_ms=500):
    """Select public IDs only; caller must independently authenticate the snapshot producer."""
    require(type(bid_id) is str and re.fullmatch('[0-9a-f]{56}', bid_id) is not None
            and type(offer_id) is str and re.fullmatch('[0-9a-f]{56}', offer_id) is not None
            and (coin_from, coin_to) in (('LTC', 'WOW'), ('WOW', 'LTC'))
            and type(timeout_ms) is int and 1 <= timeout_ms <= 2000, 'invalid_expected_context')
    verify_reference(reference)
    deadline = time.monotonic() + timeout_ms / 1000
    connection = None
    fd = None
    try:
        path = Path(snapshot)
        before = _safe_file(path)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        require(_identity(os.fstat(fd)) == _identity(before), 'snapshot_changed')
        # immutable=1 is valid ONLY for this standalone, externally quiesced
        # snapshot. It is not appropriate for a running peer's WAL database.
        connection = sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True,
                                     timeout=timeout_ms / 1000, isolation_level=None)
        require(_identity(path.lstat()) == _identity(before), 'snapshot_changed')
        connection.execute('PRAGMA query_only=ON')
        connection.execute('PRAGMA trusted_schema=OFF')
        connection.execute(f'PRAGMA busy_timeout={timeout_ms}')
        connection.set_progress_handler(lambda: int(time.monotonic() >= deadline), 100)
        connection.execute('BEGIN')
        _schema(connection)
        connection.set_authorizer(_authorizer)
        versions = connection.execute("SELECT key, value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
        require(dict(versions) == {'db_version': 40, 'db_data_version': 10}, 'schema_version_mismatch')
        bids = connection.execute('SELECT bid_id, offer_id, protocol_version FROM bids WHERE bid_id=? LIMIT 2', (bytes.fromhex(bid_id),)).fetchall()
        require(bids, 'bid_missing')
        require(len(bids) == 1, 'conflicting_rows')
        row = bids[0]
        require(_blob(row[0], 28) == bid_id and _blob(row[1], 28) == offer_id, 'bid_link_mismatch')
        require(row[2] == 7 and type(row[2]) is int, 'protocol_mismatch')
        offers = connection.execute('SELECT offer_id, coin_from, coin_to, swap_type, protocol_version FROM offers WHERE offer_id=? LIMIT 2', (bytes.fromhex(offer_id),)).fetchall()
        require(len(offers) == 1, 'bid_link_mismatch')
        offer = offers[0]
        require(_blob(offer[0], 28) == offer_id, 'bid_link_mismatch')
        require((offer[1], offer[2]) == ((3, 9) if coin_from == 'LTC' else (9, 3)), 'pair_mismatch')
        require(offer[3:] == (5, 7), 'protocol_mismatch')
        names = list(XMR_IDS)
        swaps = connection.execute('SELECT bid_id, a_lock_tx_id, a_lock_spend_tx_id, a_lock_refund_tx_id, a_lock_refund_spend_tx_id, b_lock_tx_id, a_lock_tx_vout FROM xmr_swaps WHERE bid_id=? LIMIT 2', (bytes.fromhex(bid_id),)).fetchall()
        require(len(swaps) <= 1, 'conflicting_rows')
        output = {kind: {'txid': None, 'evidence': 'missing'} for kind in TYPES.values()}
        def merge(kind, txid, origin):
            if txid is None:
                return
            prior = output[kind]['txid']
            require(prior is None or prior == txid, 'conflicting_transaction_ids')
            output[kind]['txid'] = txid
            output[kind]['evidence'] = 'recorded_only'
            output[kind].setdefault('publicSources', []).append(origin)
        if swaps:
            swap = swaps[0]
            require(_blob(swap[0], 28) == bid_id, 'bid_link_mismatch')
            for name, value in zip(names, swap[1:6]):
                merge(XMR_IDS[name], _blob(value, 32, True), 'xmr_swaps.' + name)
            output['ltc_lock']['preparedVout'] = _number(swap[6], 0xffffffff, True)
        rows = connection.execute('SELECT bid_id, tx_type, txid, vout, chain_height, state, spend_txid, spend_n FROM transactions WHERE bid_id=? LIMIT 33', (bytes.fromhex(bid_id),)).fetchall()
        require(len(rows) <= 32, 'conflicting_rows')
        seen = set()
        for row in rows:
            require(_blob(row[0], 28) == bid_id, 'bid_link_mismatch')
            tx_type = row[1]
            require(type(tx_type) is int and tx_type in TYPES, 'malformed_public_row')
            require(tx_type not in seen, 'conflicting_rows')
            seen.add(tx_type)
            kind = TYPES[tx_type]
            merge(kind, _blob(row[2], 32, True), 'transactions.txid')
            output[kind].update(recordedVout=_number(row[3], 0xffffffff, True),
                                recordedChainHeight=_number(row[4], 0x7fffffff, True),
                                recordedState=_number(row[5], 7, True),
                                recordedSpenderTxid=_blob(row[6], 32, True),
                                recordedSpendInput=_number(row[7], 0xffffffff, True))
            require(output[kind]['recordedState'] != 0, 'malformed_public_row')
        prepared_vout = output['ltc_lock'].get('preparedVout')
        recorded_vout = output['ltc_lock'].get('recordedVout')
        require(prepared_vout is None or recorded_vout is None or prepared_vout == recorded_vout, 'conflicting_rows')
        require(time.monotonic() < deadline, 'snapshot_deadline')
        require(_identity(_safe_file(path)) == _identity(before) and _identity(os.fstat(fd)) == _identity(before), 'snapshot_changed')
        return {'source': 'basicswap-v0.19.0-schema40-public-projection', 'referenceCommit': REFERENCE,
                'bidId': bid_id, 'offerId': offer_id, 'coinFrom': coin_from, 'coinTo': coin_to,
                'snapshotProducerEvidence': 'unverified', 'networkEvidence': 'unknown',
                'transactions': output, 'settlementConfirmation': 'unknown',
                'limits': 'Prepared IDs may precede broadcast. Recorded heights/states are not chain proof. WOW lock spender purpose stays unknown unless independently established; distinct typed records, including mercy/swipe-sweep IDs, are only peer records. No mercy key share or recovery proof is exposed.'}
    except ObservationRefusal:
        raise
    except sqlite3.Error:
        raise ObservationRefusal('snapshot_deadline' if time.monotonic() >= deadline else 'snapshot_read_failed') from None
    except (OSError, TypeError, ValueError):
        raise ObservationRefusal('snapshot_unavailable') from None
    finally:
        if connection is not None:
            connection.close()
        if fd is not None:
            os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--snapshot', required=True, type=Path)
    parser.add_argument('--reference', required=True, type=Path)
    parser.add_argument('--bid-id', required=True)
    parser.add_argument('--offer-id', required=True)
    parser.add_argument('--coin-from', required=True)
    parser.add_argument('--coin-to', required=True)
    args = parser.parse_args()
    try:
        result = observe_transactions(args.snapshot, reference=args.reference, bid_id=args.bid_id,
                                      offer_id=args.offer_id, coin_from=args.coin_from, coin_to=args.coin_to)
        print(json.dumps({'ok': True, 'observation': result}, sort_keys=True))
    except ObservationRefusal as error:
        print(json.dumps({'ok': False, 'reason': error.code}))
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
