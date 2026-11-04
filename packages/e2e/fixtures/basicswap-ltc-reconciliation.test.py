"""Fundless pure tests; no upstream checkout, wallet, database or network."""
import hashlib
import importlib.util
import json
from pathlib import Path
import socket
import unittest
from unittest.mock import patch
P=Path(__file__).with_name('basicswap-ltc-reconciliation-v2.py')
spec=importlib.util.spec_from_file_location('reconcile',P)
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
CANARY=b'PRIVATE_NEVER_RETAIN_THIS_PAYLOAD'
DEST=b'\x11'*20
def raw_tx(inputs, outputs, witness=False, script=CANARY):
    vin = m.compact(len(inputs)) + b''.join((bytes.fromhex(tx)[::-1] + n.to_bytes(4, 'little') + m.compact(len(script)) + script + b'\xff' * 4 for tx, n in inputs))
    vout = m.compact(len(outputs)) + b''.join((value.to_bytes(8, 'little') + m.compact(len(s)) + s for value, s in outputs))
    version = 2 .to_bytes(4, 'little')
    lock = b'\x00' * 4
    stripped = version + vin + vout + lock
    raw = version + (b'\x00\x01' if witness else b'') + vin + vout + (b''.join((b'\x01' + m.compact(len(CANARY)) + CANARY for _ in inputs)) if witness else b'') + lock
    return (raw.hex(), m.dh(stripped)[::-1].hex())

def fixtures():
    prev_raw, prev_id = raw_tx([('33' * 32, 0)], [(200000, b'Q')])
    lock_raw, lock_id = raw_tx([(prev_id, 0)], [(110000, b'\x00 ' + b'D' * 32), (89500, b'Q')], True)
    redeem_raw, redeem_id = raw_tx([(lock_id, 0)], [(109700, b'\x00\x14' + DEST)], True)
    return [(prev_raw, prev_id), (lock_raw, lock_id), (redeem_raw, redeem_id)]

class ParserTests(unittest.TestCase):

    def test_legacy_and_witness_txids_and_weight(self):
        for witness in (False, True):
            raw, identifier = raw_tx([('33' * 32, 1)], [(1000, b'Q')], witness)
            tx = m.decode_ltc(raw, identifier)
            self.assertEqual(tx['inputs'], [('33' * 32, 1)])
            self.assertEqual(tx['outputs'], [(1000, b'Q')])
            self.assertLessEqual(tx['vsize'], len(bytes.fromhex(raw)))
            if witness:
                self.assertLess(tx['vsize'], len(bytes.fromhex(raw)))

    def test_wrong_hash_rejected(self):
        raw, _ = fixtures()[1]
        with self.assertRaises(m.Refusal):
            m.decode_ltc(raw, 'ff' * 32)

    def test_truncation_and_trailing_payload_rejected(self):
        raw, identifier = fixtures()[1]
        for value in (raw[:-2], raw + '00', raw[:10]):
            with self.subTest(value=len(value)), self.assertRaises(m.Refusal):
                m.decode_ltc(value, identifier)

    def test_bounds_and_unsupported_flags_before_allocation(self):
        raw, identifier = fixtures()[1]
        values = [raw[:10] + '02' + raw[12:], '02000000ff' + 'ff' * 8, '02000000fd0100' + raw[10:], '03' + raw[2:], '00' * (m.MAX_RAW + 1)]
        for value in values:
            with self.subTest(value=value[:20]), self.assertRaises(m.Refusal):
                m.decode_ltc(value, identifier)

    def test_duplicate_inputs_and_excess_money_rejected(self):
        for inputs, outputs in [([('33' * 32, 0)] * 2, [(1, b'Q')]), ([('33' * 32, 0)], [(m.MONEY + 1, b'Q')])]:
            raw, identifier = raw_tx(inputs, outputs)
            with self.assertRaises(m.Refusal):
                m.decode_ltc(raw, identifier)

class ProjectionTests(unittest.TestCase):

    def setUp(self):
        self.tx = [m.decode_ltc(*x) for x in fixtures()]
        self.prev = {x['txid']: x for x in self.tx}

    def test_funding_fee_and_trade_amount(self):
        v = m.project_ltc(7, self.tx[1], self.prev, DEST, trade_amount_atoms=110000)
        self.assertEqual(v['fee_atoms'], '500')
        self.assertEqual(v['trade_amount_output_indexes'], [0])
        self.assertFalse(v['contract_script_verified'])

    def test_redeem_destination_and_exact_lock_link(self):
        v = m.project_ltc(8, self.tx[2], self.prev, DEST, trade_amount_atoms=110000, lock_outpoint=(self.tx[1]['txid'], 0))
        self.assertEqual(v['destination_received_atoms'], '109700')
        self.assertEqual(v['fee_atoms'], '300')
        self.assertTrue(v['spends_bound_lock_outpoint'])
        self.assertTrue(v['redemption_matches_intended_destination'])
        self.assertFalse(v['settlement_verified'])

    def test_wrong_destination_or_lock_is_visible_not_success(self):
        v = m.project_ltc(8, self.tx[2], self.prev, b'"' * 20, trade_amount_atoms=110000, lock_outpoint=('55' * 32, 0))
        self.assertFalse(v['redemption_matches_intended_destination'])
        self.assertFalse(v['spends_bound_lock_outpoint'])
        self.assertEqual(v['destination_received_atoms'], '0')

    def test_missing_previous_fee_is_unknown_not_zero(self):
        v = m.project_ltc(8, self.tx[2], {}, DEST, trade_amount_atoms=110000)
        self.assertIsNone(v['fee_atoms'])
        self.assertIsNone(v['fee_rate_atoms_per_kb_ceiling'])
        self.assertEqual(v['fee_status'], 'unknown_missing_previous_transaction')

    def test_negative_fee_and_bad_prevout_refuse(self):
        for amount, index in [(200001, 0), (1, 2)]:
            raw, identifier = raw_tx([(self.tx[0]['txid'], index)], [(amount, b'Q')])
            tx = m.decode_ltc(raw, identifier)
            with self.assertRaises(m.Refusal):
                m.project_ltc(7, tx, self.prev, DEST, trade_amount_atoms=110000)

    def test_output_never_contains_raw_scripts_or_witness_canary(self):
        output = json.dumps(m.project_ltc(8, self.tx[2], self.prev, DEST, trade_amount_atoms=110000))
        self.assertNotIn(CANARY.decode(), output)
        self.assertNotIn(CANARY.hex(), output)
        self.assertNotIn(fixtures()[2][0], output)
        self.assertNotIn(DEST.hex(), output)

    def test_merkle_valid_shape_pow_and_anchor_limits(self):
        identifier = '44' * 32
        header = b'\x00' * 36 + bytes.fromhex(identifier)[::-1] + b'\x00' * 4 + 504365055 .to_bytes(4, 'little') + b'\x00' * 4
        proof = {'block_height': 10, 'merkle': [], 'pos': 0}
        with patch.object(m.hashlib, 'scrypt', return_value=b'\x00' * 32) as pow_call:
            v = m.merkle_inclusion(identifier, proof, header.hex(), 10, 12)
        self.assertEqual(v['confirmations_from_reviewed_server_tip'], 3)
        self.assertFalse(v['chainwork_verified'])
        self.assertFalse(v['canonical_chain_independently_verified'])
        self.assertEqual(pow_call.call_args.kwargs['n'], 1024)

    def test_merkle_wrong_position_root_height_or_pow_refuses(self):
        identifier = '44' * 32
        header = b'\x00' * 36 + bytes.fromhex(identifier)[::-1] + b'\x00' * 4 + 504365055 .to_bytes(4, 'little') + b'\x00' * 4
        for proof in [{'block_height': 11, 'merkle': [], 'pos': 0}, {'block_height': 10, 'merkle': [], 'pos': 1}, {'block_height': 10, 'merkle': ['55' * 32], 'pos': 0}]:
            with self.assertRaises(m.Refusal):
                m.merkle_inclusion(identifier, proof, header.hex(), 10, 12)
        with patch.object(m.hashlib, 'scrypt', return_value=b'\xff' * 32), self.assertRaises(m.Refusal):
            m.merkle_inclusion(identifier, {'block_height': 10, 'merkle': [], 'pos': 0}, header.hex(), 10, 12)

    def test_invalid_pow_target_refuses_before_hashing(self):
        identifier = '44' * 32
        for bits in (512753663, 521142271, 503316480):
            header = b'\x00' * 36 + bytes.fromhex(identifier)[::-1] + b'\x00' * 4 + bits.to_bytes(4, 'little') + b'\x00' * 4
            with patch.object(m.hashlib, 'scrypt', side_effect=AssertionError('must guard first')), self.assertRaises(m.Refusal):
                m.merkle_inclusion(identifier, {'block_height': 10, 'merkle': [], 'pos': 0}, header.hex(), 10, 12)

class PublicVectorTests(unittest.TestCase):
    # Public pinned BasicSwap tests/basicswap/test_electrum.py block #29255.
    HEADER = bytes.fromhex('01000000f615f7ce3b4fc6b8f61e8f89aedb1d0852507650533a9e3b10b9bbcc30639f279fcaa86746e1ef52d3edb3c4ad8259920d509bd073605c9bf1d59983752a6b06b817bb4ea78e011d012d59d4')

    def test_synthetic_vector_txids_are_fixed_independent_expectations(self):
        # Independently cross-checked by pinned CTransaction in reference lane.
        expected = [
            '6a05583a894f8704813e911afeccc0238e662296b148f9ce5d3b2222d9e46a87',
            '251a39fcf3bf573c685b67ae75d47a4754d5376f5d97b0c9d38404bfc0579d51',
            '52eff3a4466cb51fe0c55f8e1f02a006a88b376f9eda35dfcf2958b5196f4917',
        ]
        for (raw, _), identifier in zip(fixtures(), expected):
            self.assertEqual(m.decode_ltc(raw, identifier)['txid'], identifier)

    def test_invalid_lock_context_and_json_do_not_leak_payload(self):
        txs=[m.decode_ltc(*x) for x in fixtures()]
        for point in ('raw text', ('bad hash', 0), ('11'*32, -1), ('11'*32, True)):
            with self.assertRaises(m.Refusal):m.project_ltc(8,txs[2],{},DEST,trade_amount_atoms=1,lock_outpoint=point)
        for raw in (CANARY, '{"private":"'+CANARY.decode(), 'x'*(m.MAX_RAW*2+1)):
            with self.assertRaises(m.Refusal) as caught:m.decode_json(raw)
            self.assertNotIn(CANARY.decode(),str(caught.exception))

    def test_actual_scrypt_positive_and_tampered_negative(self):
        result=m.verify_header_pow(self.HEADER)
        self.assertEqual(result['pow'],'litecoin_scrypt')
        self.assertFalse(result['chainwork_verified'])
        damaged=bytearray(self.HEADER);damaged[36]^=0xff
        with self.assertRaises(m.Refusal):m.verify_header_pow(bytes(damaged))

    def test_public_projection_accepts_different_reviewed_economics(self):
        txs=[m.decode_ltc(*x) for x in fixtures()]
        previous={t['txid']:t for t in txs}
        result=m.project_ltc(7,txs[1],previous,DEST,trade_amount_atoms=89500)
        self.assertEqual(result['trade_amount_output_indexes'],[1])
        for amount in (0,-1,True,m.MONEY+1):
            with self.assertRaises(m.Refusal):m.project_ltc(7,txs[1],previous,DEST,trade_amount_atoms=amount)

    def test_json_duplicate_and_nonfinite_refused(self):
        for value in ('{"id":1,"id":2}','{"value":NaN}'):
            with self.assertRaises(m.Refusal):m.decode_json(value)

class MerklePaddingTests(unittest.TestCase):
    @staticmethod
    def tree(width, position):
        leaves = [hashlib.sha256(i.to_bytes(4, 'big')).digest() for i in range(width)]
        target = leaves[position][::-1].hex()
        branch, duplicated, level, index = [], [], 0, position
        while len(leaves) > 1:
            if len(leaves) % 2:
                if index == len(leaves) - 1:
                    duplicated.append(level)
                leaves.append(leaves[-1])
            branch.append(leaves[index ^ 1][::-1].hex())
            leaves = [m.dh(leaves[i] + leaves[i + 1]) for i in range(0, len(leaves), 2)]
            index //= 2
            level += 1
        header = b'\x00' * 36 + leaves[0] + b'\x00' * 4 + (504365055).to_bytes(4, 'little') + b'\x00' * 4
        return target, {'block_height': 10, 'merkle': branch, 'pos': position}, header, duplicated

    def test_canonical_odd_width_padding_at_every_tree_level(self):
        for width in (1, 2, 3, 5, 6, 7, 9, 13, 17, 33):
            for position in range(width):
                with self.subTest(width=width, position=position):
                    identifier, proof, header, padding = self.tree(width, position)
                    with patch.object(m, 'verify_header_pow', return_value={}):
                        result = m.merkle_inclusion(identifier, proof, header.hex(), 10, 12)
                    self.assertEqual(result['duplicated_right_levels'], padding)
                    self.assertFalse(result['merkle_tree_shape_independently_verified'])
                    self.assertFalse(result['canonical_chain_independently_verified'])

    def test_equal_left_sibling_is_not_odd_width_padding(self):
        identifier = '44' * 32
        root = m.dh(bytes.fromhex(identifier)[::-1] * 2)
        header = b'\x00' * 36 + root + b'\x00' * 4 + (504365055).to_bytes(4, 'little') + b'\x00' * 4
        proof = {'block_height': 10, 'merkle': [identifier], 'pos': 1}
        with patch.object(m, 'verify_header_pow', side_effect=AssertionError('must refuse before PoW')):
            with self.assertRaises(m.Refusal):
                m.merkle_inclusion(identifier, proof, header.hex(), 10, 12)

    def test_padding_does_not_bypass_root_or_pow_checks(self):
        identifier, proof, header, _ = self.tree(3, 2)
        damaged = bytearray(header)
        damaged[36] ^= 1
        with patch.object(m, 'verify_header_pow', side_effect=AssertionError('must refuse before PoW')):
            with self.assertRaises(m.Refusal):
                m.merkle_inclusion(identifier, proof, damaged.hex(), 10, 12)
        with patch.object(m, 'verify_header_pow', side_effect=m.Refusal('ltc_header_pow_invalid')) as check:
            with self.assertRaises(m.Refusal):
                m.merkle_inclusion(identifier, proof, header.hex(), 10, 12)
            check.assert_called_once_with(header)

    def test_branch_does_not_claim_to_distinguish_padding_from_duplicate_pair(self):
        identifier, proof, header, _ = self.tree(3, 2)
        # Lists [A,B,C] and [A,B,C,C] share this root. Inclusion alone proves
        # neither transaction count nor full-block mutation validity.
        with patch.object(m, 'verify_header_pow', return_value={}):
            result = m.merkle_inclusion(identifier, proof, header.hex(), 10, 12)
        self.assertFalse(result['merkle_tree_shape_independently_verified'])
        self.assertEqual(result['duplicated_right_levels'], [0])

class ReferenceAdmissionTests(unittest.TestCase):
    def setUp(self):
        spec=importlib.util.spec_from_file_location('reference_admission', P.with_name('basicswap-ltc-reconciliation-reference.py'))
        self.ref=importlib.util.module_from_spec(spec);spec.loader.exec_module(self.ref)

    def test_wrong_commit_dirty_tree_or_hash_refuses_before_import(self):
        for responses in ([b'wrong',b''],[self.ref.REFERENCE.encode(),b'changed']):
            with patch.object(self.ref.sys,'version_info',(3,12,0)),patch.object(self.ref.subprocess,'check_output',side_effect=responses),self.assertRaises(self.ref.ReferenceRefusal):
                self.ref.verify_reference(Path('/synthetic'))
        with patch.object(self.ref.sys,'version_info',(3,12,0)),patch.object(self.ref.subprocess,'check_output',side_effect=[self.ref.REFERENCE.encode(),b'']),patch.object(Path,'read_bytes',return_value=b'changed'),self.assertRaises(self.ref.ReferenceRefusal):
            self.ref.verify_reference(Path('/synthetic'))

    def test_missing_reference_is_a_hard_failure(self):
        with patch.object(self.ref.sys,'version_info',(3,12,0)),patch.object(self.ref.subprocess,'check_output',side_effect=FileNotFoundError),self.assertRaises(FileNotFoundError):
            self.ref.verify_reference(Path('/synthetic'))

if __name__=='__main__':
    with patch.object(socket,'create_connection',side_effect=AssertionError('network forbidden')):
        unittest.main()
