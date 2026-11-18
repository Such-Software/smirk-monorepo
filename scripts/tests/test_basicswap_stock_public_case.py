#!/usr/bin/env python3
"""Public schema-4 mapping, pinned serializer vectors and durable one-attempt tests."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module); return module
legacy = load('maker_public_fixture', Path(__file__).with_name('test_basicswap_stock_maker.py'))
t = load('new_stock_taker', ROOT / 'scripts/control-basicswap-stock-taker.py')
m = t.m
OFFER, BID = '05' * 28, '06' * 28
VECTOR = ROOT / 'crates/basicswap-desktop-engine/tests/fixtures/stock-reverse-bid-roles.json'


def review(home, side='Maker', reverse=True):
    value = legacy.fixture(home / 'unused'); case = value['case']; value['schema'] = 4
    role = 'Follower' if (side == 'Maker') == reverse else 'Leader'
    case.update(direction='WowForLtc' if reverse else 'LtcForWow', stock_side=side, stock_role=role,
                native_role='Leader' if role == 'Follower' else 'Follower', network='mainnet', protocol=7,
                ltc_atoms='10000000', wow_atoms='200000000000', wow_fee_reserve_atoms='1000000000',
                max_ltc_exposure_atoms='10001000', max_wow_exposure_atoms='201000000000')
    case['directory'] = str(home / 'Library/Application Support' / ('Smirk-stock-' + side.lower() + '-' + case['case_id']))
    case['local_messaging_address'] = 'PublicLocalMessagingAddressMarker1'
    case['peer_messaging_address'] = 'PublicPeerMessagingAddressMarker1'
    if side == 'Taker': value['action'] = {'operation': 'take', 'offer_id': OFFER}
    return value


def offer(case, own):
    row = legacy.offer(case)[0]
    source, target, _, _, sn, tn, sp, tp, reverse = m.public_mapping(case)
    row.update(offer_id=OFFER, coin_from=sn, coin_to=tn, amount_from=m.decimal(case[source+'_atoms'], sp),
               amount_to=m.decimal(case[target+'_atoms'], tp), min_bid_amount=m.decimal(case[source+'_atoms'], sp),
               tracking_total_budget=m.decimal(case[source+'_atoms'], sp), is_own_offer=own,
               addr_from=case['local_messaging_address' if own else 'peer_messaging_address'],
               addr_to=case['peer_messaging_address' if own else 'local_messaging_address'],
               feerate_from=int(case[source+'_fee_rate']), feerate_to=int(case[target+'_fee_rate']))
    return [row]


class PublicCaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='stock-public-case-')
        self.home = Path(self.temp.name).resolve()
        (self.home / 'Library/Application Support').mkdir(parents=True)
    def tearDown(self): self.temp.cleanup()

    def test_default_public_check_does_not_load_history_or_open_runtime(self):
        for side in ('Maker','Taker'):
            value=review(Path.home(),side);source=ROOT/('scripts/control-basicswap-stock-'+side.lower()+'.py')
            value['sources']['self_sha256']=hashlib.sha256(source.read_bytes()).hexdigest()
            for name in ('observer','helper','stock_plan'):
                path=self.home/(side+'-'+name+'.public');path.write_bytes(b'PUBLIC INERT SOURCE');path.chmod(0o600)
                value['sources'][name+'_path']=str(path);value['sources'][name+'_sha256']=hashlib.sha256(path.read_bytes()).hexdigest()
            path=self.home/(side+'-review.json');path.write_bytes(m.canonical(value));path.chmod(0o600)
            with patch.object(m,'prepare_runtime',side_effect=AssertionError('runtime opened')),patch.object(t,'load_inputs',side_effect=AssertionError('history loaded')),patch.object(m,'load_module',side_effect=AssertionError('module loaded')):
                result=(m.run if side=='Maker' else t.run)(['--review',str(path)])
            self.assertTrue(result['ok']);self.assertFalse(result['http_requested']);self.assertFalse(result['private_auth_read']);self.assertFalse(result['durable_state_changed'])

    def test_matching_review_hash_never_opens_schema4_execution(self):
        for side in ('Maker','Taker'):
            value=review(Path.home(),side);raw=m.canonical(value)
            path=self.home/(side+'-closed-review.json');path.write_bytes(raw);path.chmod(0o600)
            with patch.object(m,'check_sources',side_effect=AssertionError('source/private preparation reached')),patch.object(m,'prepare_runtime',side_effect=AssertionError('auth/runtime reached')),patch.object(m,'Journal',side_effect=AssertionError('journal opened')),patch.object(t,'TakeJournal',side_effect=AssertionError('taker journal opened')),patch.object(t.http.client,'HTTPConnection',side_effect=AssertionError('HTTP opened')):
                with self.assertRaises(m.Refusal) as caught:
                    (m.run if side=='Maker' else t.run)(['--review',str(path),'--execute','--expect-review',m.sha(raw)])
            self.assertIn('budget_owner',str(caught.exception))
            self.assertEqual(t.public_cause(caught.exception),'public_stock_case_requires_reviewed_budget_owner')

    def test_reverse_follower_wallet_requires_wow_principal_plus_fee_reserve(self):
        c=review(self.home,'Maker')['case'];addresses={'LTC':'PUBLIC LTC ADDRESS','WOW':'PUBLIC WOW ADDRESS'}
        for coin,address in addresses.items():c[coin.lower()+'_address_sha256']=hashlib.sha256(address.encode()).hexdigest()
        balances={'LTC':'0.00001000','WOW':'2.01000000000'}
        def request(method,path):
            self.assertEqual(method,'GET')
            if path=='/json/networks':return [{'type':'nostr'}]
            coin=path.rsplit('/',1)[1]
            return {'expected_seed':True,'deposit_address':addresses[coin],'blocks':100,'wallet_blocks':100,'locked':False,'balance':balances[coin],'unconfirmed':'0','connection_type':'electrum'}
        project=lambda *_:{'enabled':True,'active':True,'key_pending_restart':False,'restart_required':False,'relays_receiving':1,'relays':[{'connected':True,'receiving':True}]}
        m.check_network_wallets(c,request,project,[])
        balances['WOW']='2.00999999999'
        with self.assertRaises(m.Refusal):m.check_network_wallets(c,request,project,[])
        balances['WOW']='2.01000000001'
        with self.assertRaises(m.Refusal):m.check_network_wallets(c,request,project,[])
        balances['WOW']='2.01000000000';balances['LTC']='0.10001001'
        with self.assertRaises(m.Refusal):m.check_network_wallets(c,request,project,[])

    def test_four_role_cells_and_wrong_role_protocol_exposure_refuse(self):
        for side in ('Maker','Taker'):
            for reverse in (False,True):
                value = review(self.home, side, reverse)
                m.validate_public_case(value, side, home=self.home)
                for update in ({'stock_role':value['case']['native_role']}, {'native_role':value['case']['stock_role']},
                               {'protocol':True}, {'network':'testnet'}, {'direction':'reverse'},
                               {'max_ltc_exposure_atoms':'10000000'}, {'max_wow_exposure_atoms':'200000000000'}):
                    changed = copy.deepcopy(value); changed['case'].update(update)
                    with self.assertRaises(m.Refusal): m.validate_public_case(changed, side, home=self.home)

    def test_offer_and_bid_bodies_keep_offer_order_and_chain_named_fee_bounds(self):
        for reverse in (False, True):
            value = review(self.home, 'Maker', reverse); c = value['case']
            source,target,cf,ct,_,_,sp,tp,_ = m.public_mapping(c)
            body = m.offer_body(c, int(time.time()))
            self.assertEqual((body['coin_from'],body['coin_to']), (cf,ct))
            self.assertEqual(m.atoms(body['amt_from'],sp), int(c[source+'_atoms']))
            self.assertEqual(m.atoms(body['amt_to'],tp), int(c[target+'_atoms']))
            self.assertEqual(m.atoms(body['fee_rate_from'],sp), int(c[source+'_fee_rate']))
            self.assertEqual(m.atoms(body['fee_rate_to'],tp), int(c[target+'_fee_rate']))
            bid = t.public_bid_body(c,OFFER,900)
            self.assertEqual(bid['amount_from'],body['amt_from']);self.assertEqual(bid['amount_to'],body['amt_to'])
            m.offer_check(offer(c,True),OFFER,c,int(time.time()))
            changed=offer(c,True);changed[0]['feerate_from'],changed[0]['feerate_to']=changed[0]['feerate_to'],changed[0]['feerate_from']
            with self.assertRaises(m.Refusal):m.offer_check(changed,OFFER,c,int(time.time()))

    def test_pinned_stock_sqlite_serializer_proves_reverse_amounts_flags_and_accept_state(self):
        data=json.loads(VECTOR.read_bytes())
        self.assertEqual(data['reference_commit'],m.PIN)
        generator=ROOT/'scripts/generate-basicswap-reverse-role-fixtures.py'
        self.assertEqual(data['generator_sha256'],hashlib.sha256(generator.read_bytes()).hexdigest())
        self.assertEqual(data['helper_sha256'],hashlib.sha256((ROOT/'scripts/generate-basicswap-bid-role-fixtures.py').read_bytes()).hexdigest())
        for side in ('Maker','Taker'):
            c=review(self.home,side)['case']; entry=data['roles'][side]; row=entry['wire']
            self.assertEqual(entry['stored_ltc_atoms'],c['ltc_atoms']);self.assertEqual(entry['stored_wow_atoms'],c['wow_atoms'])
            if side=='Maker':
                m.bid_check(row,BID,OFFER,c,1001,True);m.bid_check(entry['accepted_wire'],BID,OFFER,c,1001,False)
                wrong=copy.deepcopy(entry['accepted_wire']);wrong['bid_state_ind']=5
                with self.assertRaises(m.Refusal):m.bid_check(wrong,BID,OFFER,c,1001,False)
            else:
                t.public_bid_check(row,BID,c,OFFER,3600,1001)
                self.assertEqual(entry['intent']['amount_from'],c['wow_atoms']);self.assertEqual(entry['intent']['amount_to'],c['ltc_atoms']);self.assertEqual(entry['intent']['protocol'],7)
            changed=copy.deepcopy(row);changed['amt_from'],changed['amt_to']=changed['amt_to'],changed['amt_from']
            with self.assertRaises(m.Refusal):
                if side=='Maker':m.bid_check(changed,BID,OFFER,c,1001,True)
                else:t.public_bid_check(changed,BID,c,OFFER,3600,1001)

    def test_new_taker_one_attempt_receipt_and_unknown_never_replay(self):
        for unknown in (False,True):
            with self.subTest(unknown=unknown),tempfile.TemporaryDirectory(dir=self.home) as directory:
                home=Path(directory);(home/'Library/Application Support').mkdir(parents=True)
                value=review(home,'Taker');c=value['case'];journal=t.TakeJournal(c['case_id'],'9'*64,home)
                calls=[];stages=[];sent={}
                def post(body):
                    self.assertTrue(journal.exists('take.intent.json'));calls.append(body);sent.update(body)
                    return {} if unknown else {'bid_id':BID}
                def request(method,path):
                    self.assertEqual(method,'GET')
                    if path.startswith('/json/offers/'):return offer(c,False)
                    row=copy.deepcopy(json.loads(VECTOR.read_bytes())['roles']['Taker']['wire'])
                    row['created_at']=int(time.time());row['expired_at']=row['created_at']+sent['valid_for_seconds'];return row
                try:
                    if unknown:
                        with self.assertRaises(m.Refusal):t.execute_public_take(value,journal,request,post,stages.append,m.Deadline(c['valid_until']))
                        self.assertFalse(journal.exists('take.receipt.json'));self.assertTrue(journal.uncertain)
                    else:
                        result=t.execute_public_take(value,journal,request,post,stages.append,m.Deadline(c['valid_until']))
                        self.assertFalse(result['settlement_verified']);self.assertTrue(journal.exists('take.receipt.json'))
                        self.assertEqual(stages,['new_offer','new_sent_bid'])
                    with self.assertRaises(m.Refusal):t.execute_public_take(value,journal,request,post,stages.append,m.Deadline(c['valid_until']))
                    self.assertEqual(len(calls),1)
                finally:journal.close()

    def test_owned_maker_handoff_uses_distinct_durable_publish_accept_intents(self):
        for reverse in (False,True):
            with self.subTest(reverse=reverse),tempfile.TemporaryDirectory(dir=self.home) as directory:
                home=Path(directory);(home/'Library/Application Support').mkdir(parents=True)
                value=review(home,'Maker',reverse);c=value['case'];frames=[];posts=[];instances=[]
                class Channel(t.OwnedStockChannel):
                    def __init__(self,path,digest,case32,operation):
                        self.review_path,self.review_digest,self.case32,self.operation=path,digest,case32,operation
                        self.phase='ready';self.observe_bid=False;instances.append(self)
                    def check(self):m.need(self.phase!='closed','fixed_parent_revoked')
                    def send(self,frame):frames.append(frame)
                    def receive(self,phase,digest):
                        self.check();self.asserted_digest=digest
                    def close(self):self.phase='closed'
                plan_path=home/'plan.json';facts_path=home/'facts.json';facts_path.write_bytes(m.canonical({'relayUrls':['wss://public.invalid']}));facts_path.chmod(0o600)
                controller_path=home/'controller.json'
                row=copy.deepcopy(json.loads(VECTOR.read_bytes())['roles']['Maker']['wire'])
                def request(method,path,body=None):
                    if method=='POST':
                        self.assertEqual(instances[-1].phase,'spent');self.assertTrue(hasattr(instances[-1],'asserted_digest'))
                        posts.append((path,body))
                        if path=='/json/offers/new':return {'offer_id':OFFER}
                        result=copy.deepcopy(row);result['bid_state_ind']=30 if reverse else 5;return result
                    if path.startswith('/json/offers/'):return offer(c,True)
                    return row
                for operation in ('publish','accept'):
                    value['action']={'operation':'publish'} if operation=='publish' else {'operation':'accept','offer_id':OFFER,'bid_id':BID}
                    if not reverse:
                        row.update(coin_from='Litecoin',coin_to='Wownero',amt_from=m.decimal(c['ltc_atoms'],8),amt_to=m.decimal(c['wow_atoms'],11),reverse_bid=False)
                    now=int(time.time());row.update(created_at=now,expired_at=now+600)
                    controller_path.write_bytes(m.canonical(value));controller_path.chmod(0o600)
                    plan={'schema':3,'kind':'ordinary-stock-operation','controller':{'path':str(controller_path),'sha256':m.sha(controller_path.read_bytes())},'nativeFacts':None if operation=='publish' else {'path':str(facts_path),'sha256':m.sha(facts_path.read_bytes())},'valid_until':c['valid_until']}
                    plan_path.write_bytes(m.canonical(plan));plan_path.chmod(0o600);digest=m.sha(plan_path.read_bytes())
                    with patch.object(t,'public_owned_context',return_value=value),patch.object(t,'OwnedStockChannel',Channel),patch.object(t,'_MV3_PARENT_CHANNEL',None),patch.object(m,'_prepare_runtime',return_value=(object(),request,lambda *_:None,m.Deadline(c['valid_until']),lambda: (_ for _ in ()).throw(AssertionError('auth read')),lambda *_:None,['wss://public.invalid'])):
                        result=t.run_owned_public_child(plan_path,digest,plan)
                    self.assertFalse(result['settlement_verified']);self.assertEqual(frames[-1]['operation'],operation)
                    journal_path=Path(c['directory']);intent=m.decode((journal_path/(operation+'.intent.json')).read_bytes())
                    self.assertEqual(intent['review_sha256'],digest);self.assertTrue((journal_path/(operation+'.receipt.json')).is_file())
                self.assertEqual(len(posts),2);self.assertNotEqual((journal_path/'publish.intent.json').read_bytes(),(journal_path/'accept.intent.json').read_bytes())
                journal=m.Journal(value)
                try:
                    with self.assertRaises(m.Refusal):m.execute_action(value,digest,journal,request,lambda *_:None,m.Deadline(c['valid_until']))
                finally:journal.close()
                self.assertEqual(len(posts),2)

    def test_owned_reverse_take_refusal_before_go_never_posts_and_retains_attempt(self):
        from types import SimpleNamespace
        for deny_go in (False,True):
            with self.subTest(deny_go=deny_go),tempfile.TemporaryDirectory(dir=self.home) as directory:
                home=Path(directory);(home/'Library/Application Support').mkdir(parents=True)
                value=review(home,'Taker');c=value['case'];frames=[];posts=[];sent={};instances=[];stages=[]
                class Channel(t.OwnedStockChannel):
                    def __init__(self,path,digest,case32,operation):
                        self.review_digest,self.case32,self.operation=digest,case32,operation;self.phase='ready';self.observe_bid=False;instances.append(self)
                    def check(self):m.need(self.phase!='closed','fixed_parent_revoked')
                    def send(self,frame):frames.append(frame)
                    def receive(self,phase,digest):
                        if deny_go:raise t.Refusal('fixed_parent_revoked')
                    def close(self):self.phase='closed'
                facts=home/'facts.json';facts.write_bytes(m.canonical({'relayUrls':['wss://public.invalid']}));facts.chmod(0o600)
                review_path=home/'controller.json';review_path.write_bytes(m.canonical(value));review_path.chmod(0o600)
                plan={'schema':3,'kind':'ordinary-stock-operation','controller':{'path':str(review_path),'sha256':m.sha(review_path.read_bytes())},'nativeFacts':{'path':str(facts),'sha256':m.sha(facts.read_bytes())},'valid_until':c['valid_until']}
                plan_path=home/'plan.json';plan_path.write_bytes(m.canonical(plan));plan_path.chmod(0o600);digest=m.sha(plan_path.read_bytes())
                def request(method,path):
                    self.assertEqual(method,'GET')
                    if path.startswith('/json/offers/'):return offer(c,False)
                    row=copy.deepcopy(json.loads(VECTOR.read_bytes())['roles']['Taker']['wire']);row['created_at']=int(time.time());row['expired_at']=row['created_at']+sent['valid_for_seconds'];return row
                def post(owner,authorization,deadline,body,current,direction):
                    current();self.assertEqual(direction,'WowForLtc');self.assertEqual(instances[-1].phase,'spent');posts.append(body);sent.update(body);return {'bid_id':BID}
                with patch.object(t,'public_owned_context',return_value=value),patch.object(t,'OwnedStockChannel',Channel),patch.object(t,'_MV3_PARENT_CHANNEL',None),patch.object(t.pwd,'getpwuid',return_value=SimpleNamespace(pw_dir=str(home))),patch.object(m,'_prepare_runtime',return_value=(object(),request,None,m.Deadline(c['valid_until']),lambda: (_ for _ in ()).throw(AssertionError('auth read')),None,['wss://public.invalid'])),patch.object(t,'post_bid',side_effect=post),patch.object(t,'public_taker_readiness',side_effect=lambda case,stage,*_:stages.append(stage)):
                    if deny_go:
                        with self.assertRaises(t.OwnedStockRetirement):t.run_owned_public_child(plan_path,digest,plan)
                    else:
                        result=t.run_owned_public_child(plan_path,digest,plan);self.assertFalse(result['settlement_verified'])
                journal_path=Path(c['directory']);self.assertTrue((journal_path/'take.intent.json').is_file());self.assertEqual(len(posts),0 if deny_go else 1)
                self.assertEqual((journal_path/'take.receipt.json').is_file(),not deny_go)
                with self.assertRaises(m.Refusal):t.TakeJournal(c['case_id'],digest,home)

    def test_chain_named_guard_projection_is_finite(self):
        for coin in ('ltc','wow'):
            code='public_wallet_exposure_exceeded_'+coin
            self.assertEqual(t.public_cause(m.Refusal(code)),code)
        self.assertNotEqual(t.public_cause(m.Refusal('public_wallet_exposure_exceeded_PRIVATE')), 'public_wallet_exposure_exceeded_PRIVATE')
        self.assertNotEqual(t.public_cause(RuntimeError('public_wallet_exposure_exceeded_ltc')), 'public_wallet_exposure_exceeded_ltc')

    def test_historical_source_pins_are_not_rebound_to_new_controller(self):
        history=ROOT/'scripts/verify-basicswap-completed-history.py'
        h=load('retained_history_must_refuse_new_maker',history)
        archive=ROOT/'scripts/archive-basicswap-completed-case.py'
        with self.assertRaises(h.Refusal):h.load_archive({'path':str(archive),'sha256':h.ARCHIVE_SHA})


if __name__=='__main__':unittest.main()
