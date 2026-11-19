"""Finite public evidence tests, without a wallet, credentials or stock process."""
import importlib.util
from pathlib import Path
import sqlite3
import tempfile
import unittest

PATH = Path(__file__).resolve().parents[1] / 'lib/basicswap_stock_reference.py'
spec = importlib.util.spec_from_file_location('stock_reference_test', PATH)
r = importlib.util.module_from_spec(spec)
exec(compile(PATH.read_bytes(), str(PATH), 'exec'), r.__dict__)


def fixture(home):
    row = r.reference()
    process = {'pid': 123, 'ppid': 122, 'uid': 501, 'ruid': 501, 'started_seconds': 100,
               'started_micros': 1, 'executable': '/owned/python', 'executable_sha256': '1' * 64}
    review = {'schema': 5, 'sources': {'stock_plan_sha256': '2' * 64,
              'helper_sha256': row['configuration']['helperSha256'], 'observer_sha256': '3' * 64},
              'case': {'case_id': '4' * 64, 'source_commit': row['sourceCommit'], 'protocol': 8,
                       'peer': 'peer-a', 'engine_pid': 123, 'valid_until': 200},
              'referenceEvidence': {'path': str(r.evidence_path('4' * 64, home)), 'sha256': '5' * 64}}
    evidence = {'schema': 1, 'kind': 'stock-reference-observation', 'case32': '4' * 64, 'referenceId': r.REFERENCE_ID,
                'contractSha256': r.CONTRACT_SHA256, 'stockPlanSha256': '2' * 64,
                'helperSha256': row['configuration']['helperSha256'], 'observerSha256': '3' * 64,
                'sourceCommit': row['sourceCommit'], 'version': '0.19.2', 'protocol': 8, 'peer': 'peer-a',
                'profileNode': {'device': '1', 'inode': str(2**63 + 1)},
                'configurationReceiptSha256': '6' * 64, 'configurationState': 'prepared_unfunded_only',
                'configHashes': {name: '7' * 64 for name in row['configuration']['boundFiles']},
                'database': {'version': 42, 'dataVersion': 11}, 'engine': process,
                'supervisor': dict(process, pid=122, ppid=121), 'observedAt': 100, 'validUntil': 200,
                'financialAuthority': False}
    return review, evidence


class ReferenceEvidenceTest(unittest.TestCase):
    def test_modern_tuple_and_u64_profile_identity_are_explicit(self):
        review, evidence = fixture('/owned/home')
        self.assertEqual(r.validate_projection(evidence, review, now=150, home='/owned/home'), evidence)
        self.assertGreater(int(evidence['profileNode']['inode']), 2**53)

    def test_detached_supervisor_keeps_exact_engine_parent_link(self):
        review, evidence = fixture('/owned/home')
        evidence['supervisor']['ppid'] = 1
        self.assertEqual(r.validate_projection(evidence, review, now=150, home='/owned/home'), evidence)
        for role, field, value in [('supervisor', 'pid', 1), ('engine', 'pid', 1),
                                   ('supervisor', 'ppid', 0), ('supervisor', 'ppid', True),
                                   ('supervisor', 'ppid', 2**31), ('engine', 'ppid', 1)]:
            review, invalid = fixture('/owned/home')
            invalid['supervisor']['ppid'] = 1
            invalid[role][field] = value
            with self.subTest(role=role, field=field, value=value), self.assertRaises(r.Refusal):
                r.validate_projection(invalid, review, now=150, home='/owned/home')

    def test_legacy_source_peer_protocol_schema_cannot_acquire_modern_authority(self):
        for field, value in [('sourceCommit', '277b46b0278f1cc76199f7e847988647a1b36e38'),
                             ('peer', 'peer-b'), ('protocol', 7), ('version', '0.19.0'),
                             ('configurationState', 'unknown'), ('financialAuthority', True)]:
            review, evidence = fixture('/owned/home'); evidence[field] = value
            with self.subTest(field=field), self.assertRaises(r.Refusal):
                r.validate_projection(evidence, review, now=150, home='/owned/home')
        review, evidence = fixture('/owned/home'); review['schema'] = 4
        with self.assertRaises(r.Refusal): r.validate_projection(evidence, review, now=150, home='/owned/home')

    def test_retained_plan_process_config_and_database_are_bound(self):
        mutations = [lambda e: e.update(case32='9'*64), lambda e: e.update(stockPlanSha256='8'*64),
                     lambda e: e.update(helperSha256='8'*64),
                     lambda e: e.update(observerSha256='8'*64),
                     lambda e: e['engine'].update(pid=321),
                     lambda e: e['engine'].update(ppid=321),
                     lambda e: e['configHashes'].pop('electrum_cert_pins.json'),
                     lambda e: e['database'].update(version=40, dataVersion=10),
                     lambda e: e['profileNode'].update(inode=2**63),
                     lambda e: e.update(observedAt=151), lambda e: e.update(validUntil=149)]
        for mutate in mutations:
            review, evidence = fixture('/owned/home'); mutate(evidence)
            with self.subTest(mutation=mutate), self.assertRaises(r.Refusal):
                r.validate_projection(evidence, review, now=150, home='/owned/home')

    def test_retained_observation_preserves_original_lifetime_without_readmission(self):
        review, evidence = fixture('/owned/home')
        self.assertEqual(r.validate_projection(evidence, review, now=300, home='/owned/home', retained=True), evidence)
        with self.assertRaises(r.Refusal): r.validate_projection(evidence, review, now=200, home='/owned/home')
        evidence['observedAt'] = evidence['validUntil']
        with self.assertRaises(r.Refusal): r.validate_projection(evidence, review, now=300, home='/owned/home', retained=True)

    def test_exact_private_evidence_bytes_are_required(self):
        with tempfile.TemporaryDirectory() as home:
            home = str(Path(home).resolve()); review, evidence = fixture(home); path = Path(review['referenceEvidence']['path'])
            path.parent.mkdir(parents=True, mode=0o700)
            raw = r.canonical(evidence); path.write_bytes(raw); path.chmod(0o600)
            review['referenceEvidence']['sha256'] = r.hashlib.sha256(raw).hexdigest()
            self.assertEqual(r.read_evidence(review, now=150, home=home), evidence)
            path.write_bytes(raw+b' ')
            with self.assertRaises(r.Refusal): r.read_evidence(review, now=150, home=home)

    def test_real_sqlite_schema_reader_accepts_only_42_11_and_binds_descriptors(self):
        for version, data_version, accepted in [(42, 11, True), (40, 10, False), (43, 11, False)]:
            with self.subTest(version=version), tempfile.TemporaryDirectory() as directory:
                profile = Path(directory).resolve(); path = profile/'db.sqlite'
                con = sqlite3.connect(path)
                con.execute('CREATE TABLE kv_int(key TEXT, value INTEGER)')
                con.executemany('INSERT INTO kv_int VALUES (?, ?)', [('db_version', version), ('db_data_version', data_version)])
                con.commit(); con.close(); path.chmod(0o600)
                calls = []
                if accepted:
                    self.assertEqual(r.database_versions(profile, lambda: calls.append(True)), {'version': 42, 'dataVersion': 11})
                    self.assertTrue(calls)
                else:
                    with self.assertRaises(r.Refusal): r.database_versions(profile, lambda: calls.append(True))

    def test_sqlite_symlink_and_extra_open_descriptor_refuse(self):
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory).resolve(); path = profile/'db.sqlite'
            con = sqlite3.connect(path); con.execute('CREATE TABLE kv_int(key TEXT,value INTEGER)')
            con.executemany('INSERT INTO kv_int VALUES (?,?)', [('db_version',42),('db_data_version',11)])
            con.commit(); con.close(); path.chmod(0o600)
            with path.open('rb'):
                with self.assertRaises(r.Refusal): r.database_versions(profile, lambda: None)
            target = profile/'other'; path.rename(target); path.symlink_to(target)
            with self.assertRaises(r.Refusal): r.database_versions(profile, lambda: None)


class NativePairAssociationTest(unittest.TestCase):
    def test_original_facts_bind_actual_two_pair_terms_before_accept(self):
        from unittest.mock import patch
        import copy
        for pair, directions, coins in [('ltc-wow',('LtcForWow','WowForLtc'),('3','9')),('btc-xmr',('BtcForXmr','XmrForBtc'),('2','6'))]:
            for reverse in (False,True):
                case={'direction':directions[int(reverse)],'stock_side':'Maker','ltc_atoms':'100000','wow_atoms':'1000000000',
                      'peer_messaging_address':r.discovery_address()}
                if pair=='btc-xmr':case['pairId']=pair
                review={'case':case,'action':{'offer_id':'1'*56,'bid_id':'2'*56}}
                facts={'schema':1,'kind':'native-ordinary-stock-case','role':'reverse-requester-leader' if reverse else 'forward-requester-follower',
                       'direction':case['direction'],'offer':{'offerId28':'1'*56,'proposal':{'protocol_version':'8','coin_from':coins[int(reverse)],'coin_to':coins[int(not reverse)]}},
                       'phase':'awaiting-accept','submittedBid':{'id28':'2'*56,'eventId32':'3'*64,'frameDigest32':'4'*64},'acceptedBid':None,
                       'economicAmounts':{'ltcAtoms':'100000','wowAtoms':'1000000000'},'walletFingerprint':'5'*64,'backendIdentity32':'6'*64,
                       'relayUrls':[],'source':{},'clientSourceCommit40':'7'*40,'financialAuthority':False,'stockReceiptVerified':False}
                ref={'path':'/public/facts','sha256':'8'*64}
                def check(value):
                    with patch.object(r,'checked_bytes',return_value=r.canonical(value)), patch.object(r,'discovery_address',return_value=case['peer_messaging_address']):
                        return r.native_case_association(review,ref)
                self.assertEqual(check(facts)['direction'],case['direction'])
                for field,value in [('coin_from','9' if pair=='btc-xmr' else '6'),('coin_to','2' if pair=='ltc-wow' else '3')]:
                    bad=copy.deepcopy(facts);bad['offer']['proposal'][field]=value
                    with self.assertRaises(r.Refusal):check(bad)
                bad=copy.deepcopy(facts);bad['direction']=directions[int(not reverse)]
                with self.assertRaises(r.Refusal):check(bad)


if __name__ == '__main__':
    unittest.main()
