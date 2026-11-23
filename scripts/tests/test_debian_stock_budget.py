"""Offline grant, scope, expiry, native signature, and no-replay checks."""
import base64
import importlib.util
import json
import subprocess
import tempfile
from pathlib import Path
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

root = Path(__file__).resolve().parents[2]
def load(name, path):
    spec = importlib.util.spec_from_file_location(name,root/path)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value

b = load('debian_stock_budget_test_module', 'scripts/lib/debian_stock_budget.py')
parent = load('debian_stock_parent_test_module', 'scripts/check-btc-xmr-stock-parent.py')


class BudgetTest(unittest.TestCase):
    def setUp(self):
        self.now = int(time.time())
        self.case = {'case_id':'a'*64, 'pairId':'btc-xmr','direction':'XmrForBtc','network':'mainnet',
                     'stock_side':'Maker','stock_role':'Follower','native_role':'Leader','protocol':8,'source_commit':b.SOURCE,
                     'ltc_atoms':'100001','wow_atoms':'1000000001','valid_until':self.now+600,
                     'engine_pid':1234,'ltc_address_sha256':'2'*64,'wow_address_sha256':'3'*64}
        self.review = {'schema':5,'case':self.case,'action':{'operation':'publish'},'sources':{'stock_plan_sha256':'e'*64}}
        self.selection={'operation':'publish','controllerSha256':b.digest(b.canonical(self.review)),
                        'case32':self.case['case_id'],'caseSha256':b.digest(b.canonical(self.case)),
                        'stockPlanSha256':'e'*64,'originalInventorySha256':b.ORIGINAL_INVENTORY,'validUntil':self.now+900}
        self.grant={'schema':1,'kind':'mac-stock-before-post','sourceCommit':'c'*40,'case32':self.case['case_id'],
               'caseSha256':self.selection['caseSha256'],'stockPlanSha256':'e'*64,'originalInventorySha256':b.ORIGINAL_INVENTORY,
               'controllerSha256':b.digest(b.canonical(self.review)),'reviewSha256':'5'*64,
               'intentSha256':'6'*64,'endpoint':'/json/offers/new','bodySha256':'7'*64,'operation':'publish',
               'createdAt':self.now,'validUntil':self.now+30}

    def test_default_stays_closed_before_private_reads(self):
        reader=Mock()
        with patch.object(b,'CASE_SELECTION_SHA256',None), self.assertRaisesRegex(b.Refusal,'selection_closed'):
            b.read_selection(reader)
        reader.assert_not_called()

    def test_scope_expiry_and_endpoint(self):
        b.verify_grant(self.grant,self.review,self.selection,self.now)
        for field, value in [('validUntil',self.now),('case32','b'*64),('endpoint','/json/withdraw'),
                             ('controllerSha256','b'*64),('originalInventorySha256','a'*64)]:
            with self.subTest(field=field),self.assertRaises(b.Refusal):
                b.verify_grant(self.grant | {field:value},self.review,self.selection,self.now)
        with self.assertRaises(b.Refusal):
            b.verify_grant(self.grant,self.review,self.selection,self.now,observe=True)

    def test_accept_binds_offer_bid_body_and_maturity(self):
        action={'operation':'accept','offer_id':'1'*56,'bid_id':'2'*56}
        review=self.review|{'action':action}
        grant=self.grant|{'operation':'accept','endpoint':'/json/bids/'+action['bid_id'],
                    'controllerSha256':b.digest(b.canonical(review)),'bodySha256':b.digest(b.canonical({'accept':True}))}
        self.selection['controllerSha256']=grant['controllerSha256']
        with self.assertRaisesRegex(b.Refusal,'grant_action'):
            b.verify_grant(grant,review,self.selection,self.now)
        self.selection['operation']='accept'
        b.verify_grant(grant,review,self.selection,self.now)
        with self.assertRaises(b.Refusal):
            b.verify_grant(grant,review,self.selection,self.now+40)
        b.verify_grant(grant,review,self.selection,self.now+40,observe=True)
        with self.assertRaises(b.Refusal):
            b.verify_grant(grant|{'bodySha256':'c'*64},review,self.selection,self.now)
        with self.assertRaises(b.Refusal):
            b.verify_grant(grant,review,self.selection,self.now+1000,observe=True)

    def test_real_openssh_signature_cannot_be_used_with_modified_grant(self):
        with tempfile.TemporaryDirectory() as directory:
            key=Path(directory)/'fixture'
            subprocess.run(['/usr/bin/ssh-keygen','-q','-t','ed25519','-N','','-f',str(key)],check=True)
            pub=' '.join(key.with_suffix('.pub').read_text().split()[:2])
            selection=self.selection|{'allowedSignersSha256':b.digest((b.PRINCIPAL+' '+pub+'\n').encode())}
            signature=subprocess.run(['/usr/bin/ssh-keygen','-Y','sign','-f',str(key),'-n',b.NAMESPACE,'-'],
                                     input=b.canonical(self.grant),capture_output=True,check=True).stdout
            encoded=base64.b64encode(signature).decode()
            b.check_signature(self.grant,encoded,selection,pub)
            with self.assertRaisesRegex(b.Refusal,'signature_invalid'):
                b.check_signature(self.grant|{'operation':'accept'},encoded,selection,pub)
            with self.assertRaisesRegex(b.Refusal,'signer_changed'):
                b.check_signature(self.grant,encoded,selection,pub+' comment')

    def test_gate_rejects_direct_caller_and_preserves_existing_uncertain_attempt(self):
        maker=parent.maker; journal=Mock()
        with patch.object(b,'read_selection',return_value=self.selection),patch.object(b.sys,'platform','darwin'):
            with self.assertRaisesRegex(b.Refusal,'budget_go_required'):
                b.sign_after_budget(maker,self.review,self.grant['reviewSha256'],journal,'/json/offers/new',{},'a'*40)
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp).resolve()/'original'
            testreview=self.review|{'case': self.case|{'directory':str(path)},'referenceEvidence':{'path':'fixture','sha256':'a'*64}}
            j=maker.Journal(testreview)
            try:
                j.begin('publish','/json/offers/new',{},self.grant['reviewSha256'])
            finally:
                j.close()
            with self.assertRaises(maker.Refusal):
                maker.Journal(testreview)

    def test_original_mac_prepost_precedes_signed_send_and_ambiguous_send_cannot_replay(self):
        maker = parent.maker
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp).resolve()
            for outcome in ('acknowledged','readback','mismatched','lost'):
                case = self.case | {'directory':str(folder / outcome),
                                    'offer_ttl_secs':600, 'lock_secs':7200, 'valid_until':self.now+1800,
                                    'local_messaging_address':'SyntheticStockSenderForUnitTestsOnly',
                                    'ltc_fee_rate':'1', 'wow_fee_rate':'1', 'max_ltc_fee_rate':'2', 'max_wow_fee_rate':'2'}
                review = self.review | {'case': case, 'referenceEvidence': {'path': 'fixture', 'sha256': '1'*64},
                                        'action': {'operation':'accept', 'offer_id': '2'*56, 'bid_id': '3'*56}}
                journal = maker.Journal(review)
                channel = Mock(observe_bid=True,phase='spent')
                journal.channel = channel
                review_sha = self.grant['reviewSha256']
                # The real maker journal requires an original acknowledged publication.
                journal.begin('publish', '/json/offers/new', maker.offer_body(case, self.now), review_sha)
                journal.finish('publish', {'offer_id':review['action']['offer_id']})
                trace = []
                def before_post(current):
                    self.assertTrue(current.exists('accept.intent.json'))
                    trace.append('go')
                channel.before_post.side_effect = before_post
                def sign(*args):
                    self.assertEqual(trace, ['prepare','go'])
                    trace.append('sign')
                    return {'grant':{'intentSha256':b.digest(b.canonical(journal.read('accept.intent.json')))}}
                def invoke(stage, packet):
                    trace.append(stage)
                    if stage == 'prepare':
                        return {'phase':'prepared', 'case32':case['case_id'],
                                'endpoint':'/json/bids/' + review['action']['bid_id'], 'body':{'accept':True},
                                'reviewSha256':review_sha, 'financialAuthority':False}
                    self.assertTrue(journal.exists('accept.intent.json'))
                    self.assertFalse(journal.exists('accept.receipt.json'))
                    if outcome == 'lost':
                        raise b.Refusal('debian_stock_worker_outcome_unknown')
                    intent = journal.read('accept.intent.json')
                    result = {'phase':'result', 'case32':case['case_id'], 'intentSha256':b.digest(b.canonical(intent)),
                              'operation':'accept', 'offerId28':'2'*56, 'bidId28':'3'*56,
                              'stockAcknowledgementOnly':outcome=='acknowledged', 'settlementVerified':False}
                    if outcome in ('readback','mismatched'):
                        remote = review | {'case':case | {'directory':str(parent.debian.PROFILE.parent / ('smirk-btc-stock-' + case['case_id']))}}
                        remote_intent = intent | {'case_sha256':maker.case_binding(remote)}
                        proof = {'schema':1,'kind':'owned-stock-accept-readback','case32':case['case_id'],
                                 'reviewSha256':review_sha,'intentSha256':b.digest(b.canonical(remote_intent)),
                                 'offerId28':'2'*56,'bidId28':'3'*56,'bidState':30,'observedAt':self.now,
                                 'wireIdsSha256':'c'*64,'acknowledgementRetained':False,'settlementVerified':False}
                        if outcome=='mismatched':
                            proof['intentSha256']=result['intentSha256']
                        result['readback']=proof
                    return result
                with patch.object(parent,'baseline'), patch.object(b,'read_selection',return_value=self.selection), \
                     patch.object(b,'operation_review'), patch.object(maker,'require_ordinary_plan_owner'), \
                     patch.object(b,'sign_after_budget',side_effect=sign):
                    failed = outcome in ('lost','mismatched')
                    if failed:
                        with self.assertRaisesRegex(b.Refusal,'outcome_unknown|readback_binding'):
                            b.mac_action(parent,review,review_sha,journal,channel,b'fixture',invoke)
                    else:
                        result, _ = b.mac_action(parent,review,review_sha,journal,channel,b'fixture',invoke)
                        self.assertFalse(result['settlement_verified'])
                    self.assertEqual(trace, ['prepare','go','sign','execute'])
                    self.assertEqual(journal.exists('accept.receipt.json'),outcome=='acknowledged')
                    self.assertEqual(journal.exists('accept.readback.json'),outcome=='readback')
                    if outcome=='readback':
                        record=journal.read('accept.readback.json')
                        self.assertEqual(record['intentSha256'],b.digest(b.canonical(journal.read('accept.intent.json'))))
                        self.assertEqual(result['accept_readback_sha256'],b.digest(b.canonical(record)))
                    with self.assertRaisesRegex(b.Refusal,'already_attempted'):
                        b.mac_action(parent,review,review_sha,journal,channel,b'fixture',invoke)
                journal.close()
                if failed:
                    with self.assertRaisesRegex(maker.Refusal,'prior_submission_unknown'):
                        maker.Journal(review)

    def test_worker_checks_signature_and_remote_durable_intent_before_single_post(self):
        maker = parent.maker
        commit = self.grant['sourceCommit']
        case = self.case | {'offer_ttl_secs':600, 'lock_secs':7200, 'valid_until':self.now+1800,
                            'local_messaging_address':'SyntheticStockSenderForUnitTestsOnly',
                            'ltc_fee_rate':'1', 'wow_fee_rate':'1', 'max_ltc_fee_rate':'2', 'max_wow_fee_rate':'2'}
        review = self.review | {'case':case,'referenceEvidence':{'path':'fixture','sha256':'1'*64}}
        selection = self.selection | {'caseSha256':b.digest(b.canonical(case)), 'validUntil':self.now+2000,
                                      'controllerSha256':b.digest(b.canonical(review))}
        grant = self.grant | {'controllerSha256':b.digest(b.canonical(review)), 'caseSha256':selection['caseSha256'],
                              'bodySha256':b.digest(b.canonical(maker.offer_body(case,self.now)))}
        packet = {'review':review,'baseline':base64.b64encode(b'synthetic').decode(),'reviewSha256':grant['reviewSha256'],
                  'signed':{'grant':grant,'signature':'synthetic','publicKey':'synthetic'}}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            remote = SimpleNamespace(ROOT=Path(parent.REMOTE_ROOT+commit), REMOTE_ROOT=parent.REMOTE_ROOT,
                                     source_commit=lambda:commit, maker=maker, debian=SimpleNamespace(PROFILE=root/'peer'),
                                     authenticate=Mock(), project_networks=Mock(), RELAY=parent.RELAY, baseline=Mock())
            posts = []
            def exchange(owner, auth, deadline, method, endpoint, body=None):
                if method == 'GET':
                    return []
                self.assertEqual((method,endpoint),('POST','/json/offers/new'))
                intent_path = root / ('smirk-btc-stock-' + case['case_id']) / 'publish.intent.json'
                retained = maker.decode(maker.read_bytes(intent_path,private=True))
                self.assertEqual(retained['body_sha256'],grant['bodySha256'])
                posts.append(body)
                return {'offer_id':'2'*56}
            with patch.object(b.sys,'platform','linux'), patch.object(b,'read_selection',return_value=selection), \
                 patch.object(b,'checked_runtime',return_value=(Mock(),Mock())), \
                 patch.object(maker,'check_readiness'), patch.object(maker,'offer_check'), \
                 patch.object(maker,'exchange',side_effect=exchange):
                with patch.object(b,'check_signature',side_effect=b.Refusal('debian_stock_grant_signature_invalid')):
                    with self.assertRaisesRegex(b.Refusal,'signature_invalid'):
                        b.remote_action(remote,packet,commit,'execute')
                self.assertEqual(posts,[])
                self.assertEqual(list(root.iterdir()),[])
                with patch.object(b,'check_signature'):
                    result = b.remote_action(remote,packet,commit,'execute')
                    self.assertEqual(result['offerId28'],'2'*56)
                    self.assertFalse(result['settlementVerified'])
                    with self.assertRaisesRegex(maker.Refusal,'already_attempted'):
                        b.remote_action(remote,packet,commit,'execute')
                    self.assertEqual(len(posts),1)

    def test_runtime_receipt_binds_both_original_wallets(self):
        original={'enginePid':1234,'assets':{'BTC':{'addressSha256':'2'*64},'XMR':{'addressSha256':'3'*64}}}
        b.operation_review(self.review,original,self.selection)
        with self.assertRaisesRegex(b.Refusal,'inventory_mismatch'):
            b.operation_review(self.review,original|{'enginePid':1235},self.selection)


if __name__=='__main__':
    unittest.main()
