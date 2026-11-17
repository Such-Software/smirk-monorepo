"""Synthetic SQL tests only. Never opens a peer database or generates keys."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('observer', Path(__file__).with_name('basicswap-settlement-transactions.py'))
OBSERVER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(OBSERVER)
BID = 'ab' * 28
OFFER = 'cd' * 28
CANARY = 'PUBLIC_PRIVATE_COLUMN_CANARY'


class PublicSnapshotTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='basicswap-public-snapshot-', dir='/private/tmp' if Path('/private/tmp').exists() else None)
        self.addCleanup(self.temporary.cleanup)
        self.path = Path(self.temporary.name) / 'synthetic.sqlite'
        self.reference = Path(self.temporary.name) / 'synthetic-reference'
        self.create()

    def connect(self):
        connection = sqlite3.connect(self.path)
        self.addCleanup(connection.close)
        return connection

    def create(self):
        with self.connect() as db:
            for table, columns in OBSERVER.PROFILE.items():
                definitions = [f'{name} {shape[0]}' for name, shape in columns.items()]
                primary = [name for _, name in sorted((shape[1], name) for name, shape in columns.items() if shape[1])]
                # Canary values exist in actual data columns, not just names.
                definitions.append('private_canary BLOB')
                definitions.append(f'PRIMARY KEY ({",".join(primary)})')
                db.execute(f'CREATE TABLE {table} ({",".join(definitions)})')
            db.executemany('INSERT INTO kv_int(key,value,private_canary) VALUES(?,?,?)', [('db_version',40,CANARY),('db_data_version',10,CANARY)])
            db.execute('INSERT INTO bids(bid_id,offer_id,protocol_version,private_canary) VALUES(?,?,?,?)', (bytes.fromhex(BID),bytes.fromhex(OFFER),7,CANARY))
            db.execute('INSERT INTO offers(offer_id,coin_from,coin_to,swap_type,protocol_version,private_canary) VALUES(?,?,?,?,?,?)', (bytes.fromhex(OFFER),3,9,5,7,CANARY))
            db.execute('INSERT INTO xmr_swaps(swap_id,bid_id,a_lock_tx_id,a_lock_tx_vout,private_canary) VALUES(?,?,?,?,?)', (1,bytes.fromhex(BID),bytes([17])*32,2,CANARY))
            db.execute('INSERT INTO transactions(bid_id,tx_type,txid,vout,chain_height,state,spend_txid,spend_n,private_canary) VALUES(?,?,?,?,?,?,?,?,?)', (bytes.fromhex(BID),7,bytes([17])*32,2,100,3,None,None,CANARY))
            db.execute('INSERT INTO transactions(bid_id,tx_type,txid,spend_txid,state,private_canary) VALUES(?,?,?,?,?,?)', (bytes.fromhex(BID),12,bytes([34])*32,bytes([51])*32,4,CANARY))
        self.path.chmod(0o600)

    def observe(self, **options):
        args = dict(reference=self.reference, bid_id=BID, offer_id=OFFER, coin_from='LTC', coin_to='WOW')
        args.update(options)
        # Source authority is tested separately. Portable synthetic tests do not
        # require a developer-specific checkout or execute upstream modules.
        with patch.object(OBSERVER, 'verify_reference'):
            return OBSERVER.observe_transactions(self.path, **args)

    def refusal(self, code=None, **options):
        with self.assertRaises(OBSERVER.ObservationRefusal) as caught:
            self.observe(**options)
        self.assertNotIn(CANARY, str(caught.exception))
        if code:
            self.assertEqual(caught.exception.code, code)

    def test_only_public_columns_escape_and_file_is_unchanged(self):
        before = hashlib.sha256(self.path.read_bytes()).digest()
        result = self.observe()
        encoded = json.dumps(result)
        self.assertNotIn(CANARY, encoded)
        self.assertNotIn('private_canary', encoded)
        self.assertEqual(result['transactions']['ltc_lock']['txid'], '11'*32)
        self.assertEqual(result['transactions']['ltc_lock']['recordedChainHeight'], 100)
        self.assertEqual(result['transactions']['wow_lock']['recordedSpenderTxid'], '33'*32)
        self.assertIsNone(result['transactions']['wow_redeem']['txid'])
        self.assertIsNone(result['transactions']['wow_recover']['txid'])
        self.assertEqual(result['settlementConfirmation'], 'unknown')
        self.assertEqual(result['networkEvidence'], 'unknown')
        self.assertEqual(hashlib.sha256(self.path.read_bytes()).digest(), before)
        self.assertFalse(Path(str(self.path)+'-journal').exists())

    def test_read_authorizer_denies_private_columns_and_mutations(self):
        db = self.connect()
        self.addCleanup(db.close)
        db.set_authorizer(OBSERVER._authorizer)
        self.assertEqual(db.execute('SELECT tx_type FROM transactions WHERE bid_id=?', (bytes.fromhex(BID),)).fetchall()[0][0], 7)
        for query in ['SELECT private_canary FROM transactions', 'SELECT txid,private_canary FROM transactions',
                      'DELETE FROM transactions', 'UPDATE transactions SET state=7', 'CREATE TABLE injected(value TEXT)']:
            with self.assertRaises(sqlite3.DatabaseError):
                db.execute(query)

    def test_mercy_and_swipe_sweep_ids_exclude_private_transaction_data(self):
        with self.connect() as db:
            db.execute('ALTER TABLE transactions ADD COLUMN tx_data BLOB')
            for tx_type, marker in [(16, 68), (18, 85)]:
                db.execute('INSERT INTO transactions(bid_id,tx_type,txid,state,tx_data,private_canary) VALUES(?,?,?,?,?,?)',
                           (bytes.fromhex(BID), tx_type, bytes([marker])*32, None, CANARY, CANARY))
        result = self.observe()
        self.assertEqual(result['transactions']['ltc_mercy']['txid'], '44'*32)
        self.assertEqual(result['transactions']['ltc_swipe_sweep']['txid'], '55'*32)
        self.assertIsNone(result['transactions']['ltc_mercy']['recordedState'])
        self.assertEqual(result['settlementConfirmation'], 'unknown')
        self.assertNotIn(CANARY, json.dumps(result))
        db = self.connect()
        db.set_authorizer(OBSERVER._authorizer)
        with self.assertRaises(sqlite3.DatabaseError):
            db.execute('SELECT tx_data FROM transactions WHERE tx_type=16')

    def test_other_transaction_types_still_refuse(self):
        with self.connect() as db:
            db.execute('INSERT INTO transactions(bid_id,tx_type,txid) VALUES(?,?,?)',
                       (bytes.fromhex(BID), 15, bytes([102])*32))
        self.refusal('malformed_public_row')

    def test_wrong_or_noncanonical_bid_and_links_refuse(self):
        self.refusal('bid_missing', bid_id='ef'*28)
        for invalid in [BID.upper(), BID[:-2], '../snapshot', None]:
            self.refusal('invalid_expected_context', bid_id=invalid)
        self.refusal('bid_link_mismatch', offer_id='ee'*28)
        self.refusal('pair_mismatch', coin_from='WOW', coin_to='LTC')
        self.refusal('invalid_expected_context', coin_to='XMR')

    def test_missing_transactions_remain_unknown(self):
        with self.connect() as db:
            db.execute('DELETE FROM transactions')
            db.execute('DELETE FROM xmr_swaps')
        result = self.observe()
        self.assertTrue(all(record['txid'] is None for record in result['transactions'].values()))
        self.assertEqual(result['settlementConfirmation'], 'unknown')

    def test_conflicting_ids_and_duplicate_swap_links_refuse(self):
        with self.connect() as db:
            db.execute('UPDATE transactions SET txid=? WHERE tx_type=7', (bytes([68])*32,))
        self.refusal('conflicting_transaction_ids')
        with self.connect() as db:
            db.execute('UPDATE transactions SET txid=? WHERE tx_type=7', (bytes([17])*32,))
            db.execute('INSERT INTO xmr_swaps(swap_id,bid_id) VALUES(?,?)', (2,bytes.fromhex(BID)))
        self.refusal('conflicting_rows')

    def test_duplicate_type_table_without_upstream_primary_key_refuses(self):
        with self.connect() as db:
            db.execute('ALTER TABLE transactions RENAME TO old_transactions')
            definitions = ','.join(f'{name} {shape[0]}' for name,shape in OBSERVER.PROFILE['transactions'].items())
            db.execute(f'CREATE TABLE transactions({definitions})')
            columns = ','.join(OBSERVER.PROFILE['transactions'])
            db.execute(f'INSERT INTO transactions({columns}) SELECT {columns} FROM old_transactions')
            db.execute(f'INSERT INTO transactions({columns}) SELECT {columns} FROM old_transactions')
        self.refusal('schema_mismatch')

    def test_wrong_schema_and_version_refuse(self):
        with self.connect() as db:
            db.execute("UPDATE kv_int SET value=41 WHERE key='db_version'")
        self.refusal('schema_version_mismatch')
        with self.connect() as db:
            db.execute("UPDATE kv_int SET value=40 WHERE key='db_version'")
            db.execute('ALTER TABLE transactions RENAME COLUMN spend_txid TO private_replacement')
        self.refusal('schema_mismatch')

    def test_malformed_public_ids_types_and_state_refuse(self):
        for column, value in [('txid', b'short'), ('txid', CANARY), ('chain_height', -1),
                              ('state', 999), ('vout', 2**32), ('spend_n', -1)]:
            with self.connect() as db:
                old = db.execute(f'SELECT {column} FROM transactions WHERE tx_type=7').fetchone()[0]
                db.execute(f'UPDATE transactions SET {column}=? WHERE tx_type=7', (value,))
            self.refusal('malformed_public_row')
            with self.connect() as db:
                db.execute(f'UPDATE transactions SET {column}=? WHERE tx_type=7', (old,))

    def test_modes_symlinks_hardlinks_sidecars_and_owner_refuse(self):
        self.path.chmod(0o644);self.refusal('unsafe_snapshot');self.path.chmod(0o600)
        link = self.path.with_name('link.sqlite');link.symlink_to(self.path)
        with patch.object(OBSERVER, 'verify_reference'):
            with self.assertRaises(OBSERVER.ObservationRefusal):
                OBSERVER.observe_transactions(link, reference=self.reference,bid_id=BID,offer_id=OFFER,coin_from='LTC',coin_to='WOW')
        link.unlink();os.link(self.path,link);self.refusal('unsafe_snapshot');link.unlink()
        sidecar=Path(str(self.path)+'-wal');sidecar.write_text(CANARY);self.refusal('snapshot_sidecars_present');sidecar.unlink()
        with patch.object(OBSERVER.os,'getuid',return_value=os.getuid()+1):
            self.refusal('unsafe_snapshot')

    def test_readonly_uri_connection_and_deadline_are_enforced(self):
        connect=sqlite3.connect
        def inspect(connection_string, **options):
            self.assertTrue(connection_string.endswith('?mode=ro&immutable=1'))
            db=connect(connection_string,**options)
            with self.assertRaises(sqlite3.OperationalError):
                db.execute('CREATE TABLE forbidden(value TEXT)')
            return db
        with patch.object(OBSERVER.sqlite3,'connect',side_effect=inspect):
            self.observe()
        self.refusal('invalid_expected_context',timeout_ms=0)
        with patch.object(OBSERVER.time,'monotonic',side_effect=[0,10,10,10]):
            self.refusal('snapshot_deadline')

    def test_pinned_source_rejects_unavailable_or_changed_authority(self):
        with self.assertRaises(OBSERVER.ObservationRefusal):
            OBSERVER.verify_reference(Path(self.temporary.name)/'not-a-checkout')
        with patch.object(OBSERVER.subprocess,'check_output',side_effect=[b'not-the-pin',b'']):
            with self.assertRaises(OBSERVER.ObservationRefusal) as caught:
                OBSERVER.verify_reference(self.reference)
        self.assertEqual(caught.exception.code,'source_not_pinned')


if __name__ == '__main__':
    unittest.main()
