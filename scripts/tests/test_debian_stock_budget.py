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

    def test_retained_old_offer_adjusts_only_expired_exact_owner_history(self):
        case = 'a'*64
        now = b._OBSOLETE_EXPIRES + 5
        row = {'offer_id':b._OBSOLETE_OFFER,'is_expired':True,'is_revoked':False}
        normalized = row | {'is_expired':False}
        proof = {'kind':'exact-btc-xmr-retained-obsolete-offer','case32':b._OBSOLETE_CASE,
                 'offerId28':b._OBSOLETE_OFFER,'relayRevokeProofSha256':b._OBSOLETE_RELAY_PROOF,
                 'validUntil':b._OBSOLETE_EXPIRES,'observedAt':now,'localStockExpired':True,
                 'localStockMarkedRevoked':False,'noBidsOrChainWork':True,'financialAuthority':False,
                 'retainedInactiveOwnOfferCount':1}
        raw=b.canonical(proof)+b'\n'
        policy={'successorCase32':case,'expiryProofSha256':b.digest(raw),'btcFeeSource':'electrum'}
        maker=SimpleNamespace(read_bytes=Mock(return_value=raw),decode=json.loads)
        get=Mock(return_value=[row])
        with patch.object(b, 'RETAINED_OBSOLETE', None):
            self.assertFalse(b.retained_obsolete_offer(maker,case,get,now))
        maker.read_bytes.assert_not_called()
        get.assert_not_called()
        with patch.object(b,'RETAINED_OBSOLETE',policy), \
             patch.object(b,'_OBSOLETE_DETAIL',b.digest(b.canonical([normalized]))):
            self.assertTrue(b.retained_obsolete_offer(maker,case,get,now))
            get.assert_called_once_with('GET','/json/offers/'+b._OBSOLETE_OFFER+'?with_extra_info=true')
            with self.assertRaises(b.Refusal):
                b.retained_obsolete_offer(maker,b._OBSOLETE_CASE,get,now)
            with self.assertRaises(b.Refusal):
                b.retained_obsolete_offer(maker,case,get,now-10)
            get.return_value=[row|{'is_expired':False}]
            with self.assertRaises(b.Refusal):
                b.retained_obsolete_offer(maker,case,get,now)

    def test_terminal_received_rows_adjust_only_the_two_cumulative_counts(self):
        now = 1795591870
        case = self.case['case_id']
        old_scope = {'successorCase32':case, 'expiryProofSha256':b._F15_EXPIRY_PROOF, 'btcFeeSource':'electrum'}
        offer = {'offer_id':b._F15_OFFER, 'is_own_offer':True, 'is_expired':True, 'is_revoked':False}
        bid = {'offer_id':b._F15_OFFER, 'bid_state_ind':31}
        proposal = '88f406f26f07898774d1539c857499b98ab82114b1aec346f5cebff63eb9edc2'
        proof = {'kind':'f15-original-offer-and-retained-books', 'financialAuthority':False, 'settlementVerified':False,
                 'stock':{'protectedSource':b._F15_SOURCE, 'kind':'btc-xmr-f15-pre-go-offer-expiry-observed',
                          'case32':b._F15_CASE, 'offerId28':b._F15_OFFER, 'bidId28':b._F15_BID,
                          'financialAuthority':False, 'offerState':4, 'bidState':31, 'observedAt':now,
                          'sqlOfferCount':2, 'sqlBidCount':1, 'sqlTransactionCount':0, 'proposalSha256':proposal,
                          'offerDetailSha256':b.digest(b.canonical(offer)), 'bidDetailSha256':b.digest(b.canonical(bid))},
                 'history':{'retirementSha256':'4312bae6706f336ee588155bd203b451aca66f5740d1e7e766e6749aa736c767',
                            'checkpointSha256':'e8fc8098e413ff7788e7ebc64efe852000c9792c674165ea8ed3e543073fc38d',
                            'proposalSha256':proposal, 'priorBe7ExpirySha256':b._F15_EXPIRY_PROOF}}
        raw = b.canonical(proof) + b'\n'
        maker = SimpleNamespace(decode=json.loads, read_bytes=Mock(return_value=raw))
        summary = {'num_sent_offers':3, 'num_recv_bids':2, 'num_recv_active_bids':1, 'num_swapping':0, 'num_watched_outputs':0}
        rows = {'/json':summary, b._F15_OFFER_PATH:[offer], b._F15_BID_PATH:bid}
        def request(method, endpoint):
            self.assertEqual(method, 'GET')
            return rows[endpoint]
        with patch.object(b, 'RETAINED_F15', None):
            self.assertIs(b.f15_readiness_request(maker, case, request, lambda: now), request)
        maker.read_bytes.assert_not_called()
        with patch.object(b, 'RETAINED_F15', {'successorCase32':case, 'terminalSha256':b.digest(raw)}), \
             patch.object(b, 'RETAINED_OBSOLETE', old_scope):
            enquire = b.f15_readiness_request(maker, case, request, lambda: now)
            with self.assertRaisesRegex(b.Refusal, 'get_only'):
                enquire('POST', '/json')
            counts = enquire('GET', '/json')
            self.assertEqual(counts, summary | {'num_sent_offers':2, 'num_recv_bids':1})
            self.assertEqual(summary['num_recv_bids'], 2)
            for name in ('num_recv_active_bids', 'num_swapping', 'num_watched_outputs', 'num_sent_offers'):
                summary[name] += 1
                self.assertEqual(enquire('GET', '/json')[name], counts[name] + 1)
                summary[name] -= 1
            summary.update(network='mainnet', num_sent_active_offers=1, num_available_bids=1,
                           num_sent_bids=0, num_sent_active_bids=0)
            rows['/json/updatestatus'] = {'current_version':'0.19.2'}
            with patch.object(parent.maker, 'check_network_wallets') as wallets:
                parent.maker.check_readiness(self.case, 'accept', enquire, None, [], retained_checked=True)
                wallets.assert_called_once()
                for name in ('num_sent_offers','num_recv_bids','num_available_bids','num_sent_active_offers',
                             'num_recv_active_bids','num_swapping','num_watched_outputs'):
                    with patch.dict(summary, {name:summary[name]+1}), self.assertRaises(parent.maker.Refusal):
                        parent.maker.check_readiness(self.case, 'accept', enquire, None, [], retained_checked=True)
            for field, value in [('bid_state_ind', 3), ('offer_id', b._OBSOLETE_OFFER)]:
                with patch.dict(bid, {field:value}), self.assertRaisesRegex(b.Refusal, 'rows_changed'):
                    enquire('GET', '/json')
            with patch.dict(offer, {'is_expired':False}), self.assertRaisesRegex(b.Refusal, 'rows_changed'):
                enquire('GET', '/json')
            with self.assertRaisesRegex(b.Refusal, 'history_scope'):
                b.f15_readiness_request(maker, b._F15_CASE, request, lambda: now)
            with self.assertRaisesRegex(b.Refusal, 'terminal_proof'):
                b.f15_readiness_request(maker, case, request, lambda: now-1)('GET', '/json')
            maker.read_bytes.return_value = b.canonical(proof)
            with self.assertRaisesRegex(b.Refusal, 'terminal_changed'):
                enquire('GET', '/json')

    @patch.object(b, 'RETAINED_F15', None)
    def test_successor_readiness_uses_retained_scope_with_financial_selection_closed(self):
        case = self.case['case_id']
        now = b._OBSOLETE_EXPIRES + 5
        original = {'enginePid': 1234, 'engineStartTicks': 42, 'configSha256': b.digest(b'fixture')}
        owner = Mock(pid=1234, started=42)
        detail = {'offer_id': b._OBSOLETE_OFFER, 'is_expired': True, 'is_revoked': False}
        proof = {'kind': 'exact-btc-xmr-retained-obsolete-offer', 'case32': b._OBSOLETE_CASE,
                 'offerId28': b._OBSOLETE_OFFER, 'relayRevokeProofSha256': b._OBSOLETE_RELAY_PROOF,
                 'validUntil': b._OBSOLETE_EXPIRES, 'observedAt': now, 'localStockExpired': True,
                 'localStockMarkedRevoked': False, 'noBidsOrChainWork': True, 'financialAuthority': False,
                 'retainedInactiveOwnOfferCount': 1}
        expiry = b.canonical(proof)+b'\n'
        scope = {'successorCase32': case, 'expiryProofSha256': b.digest(expiry), 'btcFeeSource': 'electrum'}
        retained_before = b.digest(b.canonical([detail | {'is_expired': False}]))
        commit = 'c' * 40
        with patch.object(parent.sys, 'platform', 'linux'), patch.object(parent, 'source_commit', return_value=commit), \
             patch.object(parent, 'ROOT', parent.REMOTE_ROOT + commit), patch.object(parent, 'no_core_dumps'), \
             patch.object(parent, 'baseline', return_value=original), \
             patch.object(parent.debian, 'DebianStockOwner', return_value=owner), \
             patch.object(parent.debian.reference, 'checked_bytes', return_value=b'fixture'), \
             patch.object(parent, 'module', return_value=b), patch.object(parent, 'checked_credit', return_value='1'*64), \
             patch.object(parent.maker, 'Deadline', return_value=Mock(check=lambda: now)), \
             patch.object(parent.maker, 'read_bytes', return_value=expiry), \
             patch.object(parent.maker, 'exchange', return_value=[detail]) as exchange, \
             patch.object(parent, 'check_inventory', return_value={'fixture': True}) as inventory, \
             patch.object(b, 'CASE_SELECTION_SHA256', None), patch.object(b, 'read_selection') as financial, \
             patch.object(b, '_OBSOLETE_DETAIL', retained_before):
            with patch.object(b, 'RETAINED_OBSOLETE', scope):
                result = parent.remote_check(b'baseline', commit, successor=True)
            self.assertTrue(result['makerPublishReadiness'])
            self.assertFalse(result['financialAuthority'])
            self.assertIs(inventory.call_args.kwargs['retained_checked'], True)
            self.assertEqual(exchange.call_args.args[3:], ('GET', '/json/offers/'+b._OBSOLETE_OFFER+'?with_extra_info=true'))
            financial.assert_not_called()
            exchange.reset_mock()
            inventory.reset_mock()
            for invalid in ([], scope | {'successorCase32': b._OBSOLETE_CASE}, scope | {'expiryProofSha256': 'f'*64}):
                with self.subTest(invalid=invalid), patch.object(b, 'RETAINED_OBSOLETE', invalid):
                    with self.assertRaises(parent.debian.reference.Refusal):
                        parent.remote_check(b'baseline', commit, successor=True)
            financial.assert_not_called()
            exchange.assert_not_called()
            inventory.assert_not_called()

    def test_publication_fee_requires_the_exact_admitted_case_target_source_and_rate(self):
        case = self.case | {'ltc_fee_rate':'2000','max_ltc_fee_rate':'2500'}
        quote = Mock(return_value={'target':2,'source':'electrum','rateAtoms':2000})
        with self.assertRaises(b.Refusal):
            b.verify_btc_publication_fee(case,quote)
        quote.assert_not_called()
        selection = {'successorCase32':case['case_id'],'expiryProofSha256':'3'*64,'btcFeeSource':'electrum'}
        with patch.object(b,'RETAINED_OBSOLETE',selection):
            b.verify_btc_publication_fee(case,quote)
            for drift in ({'rateAtoms':2001},{'target':3},{'source':'electrum_default'},{'rateAtoms':True}):
                with self.subTest(drift=drift):
                    quote.return_value = {'target':2,'source':'electrum','rateAtoms':2000} | drift
                    with self.assertRaises(b.Refusal):
                        b.verify_btc_publication_fee(case,quote)
            with self.assertRaises(b.Refusal):
                b.verify_btc_publication_fee(case|{'max_ltc_fee_rate':'1999'},quote)

    def test_f15_accepts_only_its_two_observed_1000_satoshi_electrum_paths(self):
        case = self.case | {'case_id':b._F15_CASE,'ltc_fee_rate':'1000','max_ltc_fee_rate':'1000',
                            'wow_fee_rate':'20000000','max_wow_fee_rate':'20000000'}
        scope = {'successorCase32':b._F15_CASE,'expiryProofSha256':b._F15_EXPIRY_PROOF,'btcFeeSource':'electrum'}
        allowed = {'target':2,'source':'electrum_default','rateAtoms':1000}
        with patch.object(b,'RETAINED_OBSOLETE',scope):
            for source in ('electrum','electrum_default'):
                b.verify_btc_publication_fee(case,lambda:allowed | {'source':source})
            for drift in ({'target':3},{'source':'min_relay_fee'},{'rateAtoms':999},{'rateAtoms':1001}):
                with self.subTest(drift=drift), self.assertRaises(b.Refusal):
                    b.verify_btc_publication_fee(case,lambda:allowed | drift)
            quote = Mock(return_value=allowed)
            for drift in ({'ltc_fee_rate':'999'},{'max_ltc_fee_rate':'1001'},{'ltc_atoms':'100000'},
                          {'wow_atoms':'1000000000'},{'wow_fee_rate':'20000001'},{'max_wow_fee_rate':'20000001'}):
                with self.subTest(drift=drift), self.assertRaises(b.Refusal):
                    b.verify_btc_publication_fee(case | drift,quote)
            quote.assert_not_called()
            with self.assertRaises(b.Refusal):
                b.verify_btc_publication_fee(case | {'case_id':self.case['case_id']},quote)
        with patch.object(b,'RETAINED_OBSOLETE',scope | {'expiryProofSha256':'1'*64}), self.assertRaises(b.Refusal):
            b.verify_btc_publication_fee(case,lambda:allowed)
        with patch.object(b,'RETAINED_OBSOLETE',scope | {'successorCase32':self.case['case_id']}):
            with self.assertRaises(b.Refusal):
                b.verify_btc_publication_fee(case | {'case_id':self.case['case_id']},lambda:allowed)

    def test_publication_fee_quote_uses_accepted_socket_and_refuses_changed_runtime_target(self):
        config = b.canonical({'chainclients':{'bitcoin':{'conf_target':2}}})
        runtime = {'configSha256':b.digest(config)}
        owner, deadline = Mock(port=18830), Mock(end=time.monotonic()+15)
        calls = []
        reply = Mock(status=200)
        reply.getheader.return_value = 'application/json'
        reply.read.return_value = b.canonical({'coin_from':'BTC','fee_src':'electrum','fee_rate':'0.00002000'})
        connection = Mock()
        connection.connect.side_effect = lambda: calls.append('connect')
        owner.connected.side_effect = lambda _: calls.append('accepted')
        connection.request.side_effect = lambda *_,**__: calls.append('quote')
        connection.getresponse.return_value = reply
        with patch.object(parent.debian.reference,'checked_bytes',return_value=config), \
             patch.object(parent.http.client,'HTTPConnection',return_value=connection), \
             patch.object(parent,'authenticate',side_effect=lambda: calls.append('authenticate') or 'fixture-synthetic'):
            self.assertEqual(parent.stock_publication_fee_basis(owner,deadline,runtime),
                             {'target':2,'source':'electrum','rateAtoms':2000})
        self.assertEqual(calls,['connect','accepted','authenticate','quote'])
        args = connection.request.call_args.args
        self.assertEqual(args[:3],('POST','/json/offerfeeestimate',b.canonical({'coin_from':2,'coin_to':6})))
        other = b.canonical({'chainclients':{'bitcoin':{'conf_target':3}}})
        with patch.object(parent.debian.reference,'checked_bytes',return_value=other), \
             patch.object(parent.http.client,'HTTPConnection') as no_connection:
            with self.assertRaises(parent.debian.reference.Refusal):
                parent.stock_publication_fee_basis(owner,deadline,{'configSha256':b.digest(other)})
            no_connection.assert_not_called()
        with patch.object(parent.debian.reference,'checked_bytes',side_effect=[config,other]), \
             patch.object(parent.http.client,'HTTPConnection',return_value=connection), \
             patch.object(parent,'authenticate',return_value='fixture-synthetic'):
            with self.assertRaises(parent.debian.reference.Refusal):
                parent.stock_publication_fee_basis(owner,deadline,runtime)

    def test_exact_prejournal_publication_can_open_fresh_maker(self):
        for case32, review_sha, retirement in (b.PUBLICATION_RESUME, b.FOURTH_PUBLICATION_RESUME):
            with self.subTest(case32=case32):
                self.check_exact_prejournal_publication(case32, review_sha, retirement)

    def check_exact_prejournal_publication(self, case32, review_sha, retirement):
        with tempfile.TemporaryDirectory() as directory:
            journal = Path(directory)/'maker'
            review = self.review | {'case': self.case | {'case_id':case32, 'directory':str(journal)}}
            channel = SimpleNamespace(quiet_history=None, operation='publish', pre_intent_resume=retirement)
            b.require_owned_maker_start({}, review, review_sha, channel)
            variants = [
                ({},review,'3'*64,channel),
                ({},review,review_sha,SimpleNamespace(**(vars(channel)|{'pre_intent_resume':'4'*64}))),
                ({},review,review_sha,SimpleNamespace(**(vars(channel)|{'quiet_history':{}}))),
                ({'retired':[]},review,review_sha,channel),
                ({},review|{'action':{'operation':'accept'}},review_sha,channel),
                ({},review|{'case':review['case'] | {'case_id':'5'*64}},review_sha,channel),
            ]
            for args in variants:
                with self.subTest(args=args), self.assertRaises(b.Refusal):
                    b.require_owned_maker_start(*args)
            journal.mkdir()
            with self.assertRaises(b.Refusal):
                b.require_owned_maker_start({}, review, review_sha, channel)
            journal.rmdir()
            journal.symlink_to(journal.parent/'absent')
            with self.assertRaises(b.Refusal):
                b.require_owned_maker_start({}, review, review_sha, channel)

    def test_preaccept_observation_uses_exact_checked_transport(self):
        commit = '1'*40
        def checked_show(arguments, **_):
            selected, file = arguments[-1].split(':',1)
            self.assertEqual(selected, commit)
            self.assertEqual(arguments[-2], 'show')
            return (root/file).read_bytes()
        with patch.object(parent,'source_commit',return_value=commit), \
             patch.object(parent.subprocess,'check_output',side_effect=checked_show):
            command = parent.checked_command(commit,'inspect-accept')
            self.assertIn('jw@deb',command)
            self.assertIn('scripts/lib/debian_stock_budget.py',command[-1])
            self.assertIn('scripts/lib/debian_stock_budget_selection.json',command[-1])
            self.assertEqual(command[-1].split()[-1], 'inspect-accept')
            with self.assertRaises(parent.debian.reference.Refusal):
                parent.checked_command(commit,'publish')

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

    @patch.object(b, 'RETAINED_F15', None)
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
                                     authenticate=Mock(), project_networks=Mock(), RELAY=parent.RELAY, baseline=Mock(),
                                     stock_publication_fee_basis=Mock())
            fee = {'target':2,'source':'electrum','rateAtoms':1}
            scope = {'successorCase32':case['case_id'],'expiryProofSha256':'3'*64,'btcFeeSource':'electrum'}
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
                 patch.object(b,'RETAINED_OBSOLETE',scope), patch.object(b,'retained_obsolete_offer',return_value=True), \
                 patch.object(b,'operation_review'), patch.object(maker,'check_readiness'), patch.object(maker,'offer_check'), \
                 patch.object(maker,'exchange',side_effect=exchange):
                with patch.object(b,'check_signature',side_effect=b.Refusal('debian_stock_grant_signature_invalid')):
                    with self.assertRaisesRegex(b.Refusal,'signature_invalid'):
                        b.remote_action(remote,packet,commit,'execute')
                self.assertEqual(posts,[])
                self.assertEqual(list(root.iterdir()),[])
                with patch.object(b,'check_signature'):
                    remote.stock_publication_fee_basis.return_value = fee | {'rateAtoms':2}
                    with self.assertRaises(b.Refusal):
                        b.remote_action(remote,{k:v for k,v in packet.items() if k != 'signed'},commit,'prepare')
                    with self.assertRaises(b.Refusal):
                        b.remote_action(remote,packet,commit,'execute')
                    self.assertEqual(list(root.iterdir()),[])
                    self.assertEqual(posts,[])
                    remote.stock_publication_fee_basis.return_value = fee
                    unsigned = {k:v for k,v in packet.items() if k != 'signed'}
                    prepared = b.remote_action(remote,unsigned,commit,'prepare')
                    self.assertEqual(b.checked_prepared_action(maker,review,unsigned['reviewSha256'],prepared,self.now),
                                     ('/json/offers/new',maker.offer_body(case,self.now)))
                    self.assertEqual(list(root.iterdir()),[])
                    self.assertEqual(posts,[])
                    for changed in (prepared | {'body': prepared['body'] | {'valid_for_seconds':599}},
                                    prepared | {'body': prepared['body'] | {'fee_rate_to':'9'}}):
                        with self.assertRaises(b.Refusal):
                            b.checked_prepared_action(maker,review,unsigned['reviewSha256'],changed,self.now)
                    with self.assertRaisesRegex(b.Refusal,'ttl_would_change'):
                        b.checked_prepared_action(maker,review,unsigned['reviewSha256'],prepared,case['valid_until']-650)
                    existing = root / ('smirk-btc-stock-' + case['case_id'])
                    existing.mkdir()
                    with self.assertRaisesRegex(b.Refusal,'publication_journal_present'):
                        b.remote_action(remote,unsigned,commit,'prepare')
                    self.assertEqual(list(existing.iterdir()),[])
                    self.assertEqual(posts,[])
                    existing.rmdir()
                    result = b.remote_action(remote,packet,commit,'execute')
                    self.assertEqual(result['offerId28'],'2'*56)
                    self.assertFalse(result['settlementVerified'])
                    with self.assertRaisesRegex(maker.Refusal,'already_attempted'):
                        b.remote_action(remote,packet,commit,'execute')
                    self.assertEqual(len(posts),1)
                    maker.offer_check.assert_called_once()
                    with tempfile.TemporaryDirectory() as changed:
                        changed_root = Path(changed).resolve()
                        remote.debian.PROFILE = changed_root/'peer'
                        remote.stock_publication_fee_basis.side_effect = [fee,fee|{'rateAtoms':2}]
                        with self.assertRaises(b.Refusal):
                            b.remote_action(remote,packet,commit,'execute')
                        retained = changed_root/('smirk-btc-stock-'+case['case_id'])
                        self.assertTrue((retained/'publish.intent.json').is_file())
                        self.assertFalse((retained/'publish.receipt.json').exists())
                        self.assertEqual(len(posts),1)

    def handoff_fixture(self):
        case = self.case | {'offer_ttl_secs':600, 'lock_secs':7200, 'valid_until':self.now+1800,
                            'local_messaging_address':'SyntheticStockSenderForUnitTestsOnly',
                            'ltc_fee_rate':'1', 'wow_fee_rate':'1', 'max_ltc_fee_rate':'2', 'max_wow_fee_rate':'2'}
        template = self.review | {'case':case,'referenceEvidence':{'path':'fixture','sha256':'1'*64},
                                  'action':{'operation':'accept','offer_id':None,'bid_id':None}}
        review = template | {'action':{'operation':'accept','offer_id':'2'*56,'bid_id':'3'*56}}
        publication = template | {'action':{'operation':'publish'}}
        selection = self.selection | {'schema':2,'acceptTemplateSha256':b.digest(b.canonical(template)),
                                      'caseSha256':b.digest(b.canonical(case)), 'validUntil':case['valid_until'],
                                      'controllerSha256':b.digest(b.canonical(publication)),
                                      'allowedSignersSha256':'d'*64}
        packet = {'review':review,'reviewSha256':'5'*64,'factsSha256':'6'*64,'nativeOfferValidUntil':self.now+70,
                  'baseline':base64.b64encode(b'fixture').decode()}
        receipt = {'schema':1,'kind':'debian-stock-pre-accept-bid','commit':self.grant['sourceCommit'],
                   'case32':self.case['case_id'],'offerId28':'2'*56,'bidId28':'3'*56,
                   'controllerSha256':b.digest(b.canonical(review)),'factsSha256':packet['factsSha256'],
                   'reviewSha256':packet['reviewSha256'],'senderSha256':'7'*64,'observedAt':self.now,
                   'offerExpiresAt':self.now+90,'bidExpiresAt':self.now+60,'nativeOfferValidUntil':packet['nativeOfferValidUntil'],
                   'validUntil':self.now+60}
        return review, selection, packet, receipt

    def handoff_review(self, receipt):
        return {'schema':1, 'kind':'independent-stock-pre-accept-review', 'decision':'approved',
                'reviewSha256':b.digest(b.canonical(receipt)), 'financialAuthority':False}

    def test_f15_accept_only_binds_exact_published_offer_and_cannot_reopen_publish(self):
        review, selection, _, _ = self.handoff_fixture()
        case = review['case'] | {'case_id': b._F15_CASE}
        review = review | {'case': case}
        template = review | {'action': {'operation': 'accept', 'offer_id': None, 'bid_id': None}}
        publication = review | {'action': {'operation': 'publish'}}
        grant = selection | {'operation': 'accept', 'case32': b._F15_CASE, 'preflightSha256': 'e' * 64,
                             'caseSha256': b.digest(b.canonical(case)),
                             'controllerSha256': b.digest(b.canonical(publication)),
                             'acceptTemplateSha256': b.digest(b.canonical(template)),
                             'publishedOfferId28': review['action']['offer_id']}
        raw = b.canonical(grant)
        with patch.object(b, 'FOURTH_ACCEPT_OFFER', 'a' * 56), patch.object(b, 'CASE_SELECTION_SHA256', b.digest(raw)):
            with self.assertRaisesRegex(b.Refusal, 'financial_selection_scope'):
                b.read_selection(lambda *_a, **_kw: raw)
        with patch.object(b, 'FOURTH_ACCEPT_OFFER', None):
            with patch.object(b, 'CASE_SELECTION_SHA256', b.digest(raw)):
                self.assertEqual(b.read_selection(lambda *_a, **_kw: raw), grant)
            chosen = b.handoff_selection(review, grant)
            self.assertEqual(chosen['controllerSha256'], b.digest(b.canonical(review)))
            for changed in (publication, review | {'action': review['action'] | {'offer_id': 'a' * 56}},
                            review | {'case': case | {'case_id': 'b' * 64}}):
                with self.assertRaisesRegex(b.Refusal, 'handoff_template_changed'):
                    b.handoff_selection(changed, grant)
            changed_grant = b.canonical(grant | {'case32':'b' * 64})
            with patch.object(b, 'CASE_SELECTION_SHA256', b.digest(changed_grant)):
                with self.assertRaisesRegex(b.Refusal, 'financial_selection_scope'):
                    b.read_selection(lambda *_a, **_kw: changed_grant)

    def test_fourth_accept_requires_separate_exact_offer_and_retained_terminal(self):
        review, selection, _, _ = self.handoff_fixture()
        review = review | {'case': review['case'] | {'case_id': b._FOURTH_CASE}}
        template = review | {'action': {'operation':'accept', 'offer_id':None, 'bid_id':None}}
        offer = review['action']['offer_id']
        grant = selection | {'case32':b._FOURTH_CASE, 'caseSha256':b.digest(b.canonical(review['case'])),
                             'operation':'accept', 'publishedOfferId28':offer,
                             'acceptTemplateSha256':b.digest(b.canonical(template)), 'preflightSha256':'e'*64}
        def read(row):
            raw = b.canonical(row)
            with patch.object(b, 'CASE_SELECTION_SHA256', b.digest(raw)):
                return b.read_selection(lambda *_a, **_kw: raw)
        with self.assertRaisesRegex(b.Refusal,'financial_selection_scope'):
            read(grant)
        with patch.object(b, 'FOURTH_ACCEPT_OFFER', offer):
            self.assertEqual(read(grant), grant)
            self.assertEqual(b.handoff_selection(review,grant)['controllerSha256'], b.digest(b.canonical(review)))
            for changed in (grant | {'publishedOfferId28':b._F15_OFFER}, grant | {'case32':b._F15_CASE},
                            {k:v for k,v in (grant | {'schema':1}).items() if k not in ('publishedOfferId28','acceptTemplateSha256')}):
                with self.assertRaisesRegex(b.Refusal,'financial_selection_scope'):
                    read(changed)
            for changed in (grant | {'operation':'publish'}, grant | {'publishedOfferId28':b._F15_OFFER}):
                with self.assertRaisesRegex(b.Refusal,'handoff_template_changed'):
                    b.handoff_selection(review,changed)
            with patch.object(b, 'RETAINED_F15', None), self.assertRaisesRegex(b.Refusal,'financial_selection_scope'):
                read(grant)

    def test_owner_attestation_binds_exact_technical_review_case_and_expiry(self):
        review, source_policy, packet, receipt = self.handoff_fixture()
        self.assertEqual(source_policy['operation'],'publish')
        with self.assertRaisesRegex(b.Refusal,'template_changed'):
            b.handoff_selection(review | {'case':review['case'] | {'network':'other'}}, source_policy)
        selection = b.handoff_selection(review, source_policy)
        commit = receipt['commit']
        with tempfile.TemporaryDirectory() as folder:
            key = Path(folder)/'fixture'
            subprocess.run(['/usr/bin/ssh-keygen','-q','-t','ed25519','-N','','-f',str(key)],check=True)
            public = ' '.join(key.with_suffix('.pub').read_text().split()[:2])
            selection['allowedSignersSha256'] = b.digest((b.PRINCIPAL+' '+public+'\n').encode())
            payload = {'receipt':receipt,'independentReview':self.handoff_review(receipt)}
            def sign(namespace):
                signature = subprocess.run(['/usr/bin/ssh-keygen','-Y','sign','-f',str(key),'-n',namespace,'-'],
                                           input=b.canonical(payload),stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True)
                return base64.b64encode(signature.stdout).decode()
            approved = payload | {'signature':sign(b.HANDOFF_NAMESPACE),'publicKey':public}
            b.verify_handoff(approved,review,selection,packet,commit,self.now)
            with self.assertRaisesRegex(b.Refusal,'signature_invalid'):
                b.verify_handoff(approved | {'signature':sign(b.NAMESPACE)},review,selection,packet,commit,self.now)
            with self.assertRaisesRegex(b.Refusal,'handoff_independent_review'):
                denied = approved | {'independentReview':payload['independentReview'] | {'decision':'denied'}}
                b.verify_handoff(denied,review,selection,packet,commit,self.now)
            with self.assertRaisesRegex(b.Refusal,'signature_invalid'):
                changed = receipt | {'senderSha256':'8'*64}
                b.verify_handoff(approved | {'receipt':changed,'independentReview':self.handoff_review(changed)},
                                 review,selection,packet,commit,self.now)
            for drift in ({'factsSha256':'a'*64}, {'reviewSha256':'b'*64}, {'nativeOfferValidUntil':self.now+80}):
                with self.subTest(drift=drift), self.assertRaisesRegex(b.Refusal,'approval_binding'):
                    b.verify_handoff(approved,review,selection,packet|drift,commit,self.now)
            with self.assertRaisesRegex(b.Refusal,'handoff_expired'):
                b.verify_handoff(approved,review,selection,packet,commit,receipt['validUntil'])
            b.verify_handoff(approved,review,selection,packet,commit,receipt['validUntil'],observe=True)

    def test_mac_waits_on_same_materialized_case_before_intent(self):
        review, source_policy, packet, receipt = self.handoff_fixture()
        journal = Mock(public_refs=[])
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            proof = root/'pre-accept-review.json'
            approval = root/'pre-accept-approval.json'
            approved = {'receipt':receipt,'independentReview':self.handoff_review(receipt),
                        'signature':'synthetic','publicKey':'synthetic'}
            invoke = Mock(return_value=receipt)
            selection = b.handoff_selection(review, source_policy)
            def independent_review(_):
                self.assertEqual(proof.read_bytes(),b.canonical(receipt))
                self.assertFalse((root/'accept.intent.json').exists())
                independent = root/'pre-accept-independent-review.json'
                independent.write_bytes(b.canonical(approved['independentReview']))
                independent.chmod(0o600)
                approval.write_bytes(b.canonical(approved))
                approval.chmod(0o600)
            with patch.object(b.time,'sleep',side_effect=independent_review), patch.object(b,'check_signature') as verify:
                result = b.wait_for_handoff(parent.maker,review,journal,root/'actual-stock-review.json',
                                            selection,packet,invoke,receipt['commit'])
                self.assertEqual(result,approved)
                verify.assert_called_once()
                self.assertTrue(journal.check.called)
                self.assertIn({'path':str(root/'pre-accept-independent-review.json'),
                               'sha256':b.digest(b.canonical(approved['independentReview']))},journal.public_refs)
                journal.begin.assert_not_called()
                invoke.assert_called_once_with('inspect-accept',packet)
                with self.assertRaises(FileExistsError):
                    b.wait_for_handoff(parent.maker,review,journal,root/'actual-stock-review.json',
                                       selection,packet,invoke,receipt['commit'])
            other = root/'other'
            other.mkdir(mode=0o700)
            for name, data in {
                'pre-accept-independent-review.json': approved['independentReview'] | {'decision':'denied'},
                'pre-accept-approval.json': approved,
            }.items():
                file = other/name
                file.write_bytes(b.canonical(data))
                file.chmod(0o600)
            with patch.object(b,'check_signature'), self.assertRaisesRegex(b.Refusal,'independent_review_changed'):
                b.wait_for_handoff(parent.maker,review,journal,other/'actual-stock-review.json',
                                   selection,packet,invoke,receipt['commit'])

    @patch.object(b, 'RETAINED_F15', None)
    def test_debian_inspect_is_read_only_and_execute_needs_independent_approval(self):
        review, selection, packet, expected = self.handoff_fixture()
        maker = parent.maker
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            commit = expected['commit']
            remote = SimpleNamespace(ROOT=Path(parent.REMOTE_ROOT+commit), REMOTE_ROOT=parent.REMOTE_ROOT,
                                     source_commit=lambda:commit, maker=maker, debian=SimpleNamespace(PROFILE=root/'peer'),
                                     authenticate=Mock(), project_networks=Mock(), RELAY=parent.RELAY, baseline=Mock())
            stock_dir = root/('smirk-btc-stock-'+self.case['case_id'])
            local_review = review | {'case':review['case'] | {'directory':str(stock_dir)}}
            local_journal = maker.Journal(local_review)
            local_journal.begin('publish','/json/offers/new',maker.offer_body(local_review['case'],self.now),packet['reviewSha256'])
            local_journal.finish('publish',{'offer_id':expected['offerId28']})
            local_journal.close()
            sender = maker.modern_reference().smsg_address('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798')
            calls = []
            def exchange(_owner, _auth, _deadline, method, endpoint, body=None):
                self.assertEqual(method,'GET')
                self.assertIsNone(body)
                calls.append(endpoint)
                return {'addr_from':sender,'expired_at':expected['bidExpiresAt']}
            with patch.object(b, 'RETAINED_OBSOLETE', None), \
                 patch.object(b.sys,'platform','linux'), patch.object(b,'read_selection',return_value=selection), \
                 patch.object(b,'checked_runtime',return_value=(Mock(),Mock())), patch.object(maker,'check_readiness'), \
                 patch.object(maker,'exchange',side_effect=exchange), \
                 patch.object(maker,'offer_check',return_value=expected['offerExpiresAt']), \
                 patch.object(maker,'bid_check',return_value=expected['bidExpiresAt']):
                receipt = b.remote_action(remote,packet,commit,'inspect-accept')
                self.assertEqual(receipt['bidId28'],expected['bidId28'])
                self.assertEqual(receipt['senderSha256'],b.digest(sender.encode()))
                self.assertEqual(receipt['validUntil'],expected['bidExpiresAt'])
                self.assertEqual(calls,[f"/json/offers/{expected['offerId28']}?with_extra_info=true",f"/json/bids/{expected['bidId28']}"])
                self.assertFalse((stock_dir/'accept.intent.json').exists())
                for stage, extra in (('prepare',{}), ('execute',{'signed':{}})):
                    with self.subTest(stage=stage), self.assertRaisesRegex(b.Refusal,'worker_frame'):
                        b.remote_action(remote,packet|extra,commit,stage)
                with self.assertRaisesRegex(b.Refusal,'approval_shape'):
                    b.remote_action(remote,packet|{'signed':{},'handoff':{}},commit,'execute')
                self.assertFalse((stock_dir/'accept.intent.json').exists())
                approval = {'receipt':receipt,'independentReview':self.handoff_review(receipt),
                            'signature':'fixture-review-signature','publicKey':'fixture-review-key'}
                grant = self.grant | {'operation':'accept','controllerSha256':receipt['controllerSha256'],
                    'caseSha256':selection['caseSha256'],'endpoint':f"/json/bids/{expected['bidId28']}",
                    'bodySha256':b.digest(b.canonical({'accept':True}))}
                signed = {'grant':grant,'signature':'fixture-budget-signature','publicKey':'fixture-budget-key'}
                selected = packet | {'handoff':approval,'signed':signed}
                posts = []
                def accepted_exchange(owner,auth,deadline,method,endpoint,body=None):
                    if method == 'GET':
                        return exchange(owner,auth,deadline,method,endpoint,body)
                    self.assertEqual((method,endpoint,body),('POST',grant['endpoint'],{'accept':True}))
                    intent = maker.decode(maker.read_bytes(stock_dir/'accept.intent.json',private=True))
                    self.assertEqual(intent['review_sha256'],packet['reviewSha256'])
                    self.assertEqual(deadline.valid_until,receipt['validUntil'])
                    posts.append(body)
                    return {'addr_from':sender}
                with patch.object(b,'check_signature') as checked, patch.object(maker,'exchange',side_effect=accepted_exchange):
                    result = b.remote_action(remote,selected,commit,'execute')
                    self.assertEqual(result['bidId28'],receipt['bidId28'])
                    self.assertTrue(checked.call_args_list[0].kwargs['handoff'])
                    self.assertFalse(checked.call_args_list[1].kwargs.get('handoff',False))
                    with self.assertRaisesRegex(maker.Refusal,'already_attempted'):
                        b.remote_action(remote,selected,commit,'execute')
                self.assertEqual(posts,[{'accept':True}])

    def test_runtime_receipt_binds_both_original_wallets(self):
        original={'enginePid':1234,'assets':{'BTC':{'addressSha256':'2'*64},'XMR':{'addressSha256':'3'*64}}}
        b.operation_review(self.review,original,self.selection)
        with self.assertRaisesRegex(b.Refusal,'inventory_mismatch'):
            b.operation_review(self.review,original|{'enginePid':1235},self.selection)


if __name__=='__main__':
    unittest.main()
