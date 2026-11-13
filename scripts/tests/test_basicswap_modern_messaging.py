"""Real temporary import intents with fictional public Session and stock replies."""
import copy
import importlib.util
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('modern_messaging',ROOT/'scripts/prepare-basicswap-messaging.py')
s=importlib.util.module_from_spec(spec);spec.loader.exec_module(s)
r=s.m.modern_reference()
GENERATOR='0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
OTHER='03'+GENERATOR[2:]

class NativeImportTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.home=Path(self.tmp.name).resolve();(self.home/'Library/Application Support').mkdir(parents=True,mode=0o700)
        now=int(time.time());self.now=now
        sources={k:'1'*64 for k in ('self_sha256','observer_sha256','helper_sha256','stock_plan_sha256')}
        sources.update({k:'/public/'+k for k in ('observer_path','helper_path','stock_plan_path')})
        self.review={'schema':2,'sources':sources,'setup':{'setup_id':'2'*64,'review_id':'3'*64,'source_commit':r.reference()['sourceCommit'],'peer':'peer-a','engine_pid':424242,'valid_until':now+1800,'expected_network_address':r.discovery_address(),'ltc_address_sha256':s.sha(b'FictionalLtc'),'wow_address_sha256':s.sha(b'FictionalWow')},'action':{'operation':'new'}}
        self.inventory=[{'addr':r.discovery_address(),'type':1,'active_ind':1,'pubkey':None,'note':'shared'}]
        self.posts=[];self.mode='new'
        j=s.MessagingJournal(self.review,self.home)
        try:s.create_identity(self.review,'4'*64,j,self.request,s.m.Deadline(now+1800))
        finally:j.close()
        self.own=s.decode(s.read_bytes(s.directory_for(self.review,self.home)/'new.receipt.json',private=True))
        proposal={'protocol_version':'8','coin_from':'3','coin_to':'9','amount_from':'110000','amount_to':'11000000000','min_bid_amount':'110000','time_valid':'3600','lock_type':'2','lock_value':'7200','swap_type':'5','fee_from':'1000','fee_to':'100000','message_nets':'nostr'}
        self.facts={'schema':1,'kind':'native-ordinary-stock-case','role':'forward-maker-leader','direction':'LtcForWow','offer':{'schema':1,'kind':'offer','digest32':'5'*64,'eventId32':'6'*64,'offerId28':'7'*56,'sender33':OTHER,'route32':'8'*64,'validUntil':str(now+3600),'proposal':proposal},'phase':'awaiting-connect','submittedBid':None,'acceptedBid':None,'economicAmounts':{'ltcAtoms':'110000','wowAtoms':'11000000000'},'walletFingerprint':'9'*64,'backendIdentity32':'a'*64,'relayUrls':['wss://fictional.invalid/'],'source':{k:'b'*64 for k in ('nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32')},'clientSourceCommit40':'c'*40,'financialAuthority':False,'stockReceiptVerified':False}
        self.path=self.home/'native-facts.json'
        self.review['action']={'operation':'add-native-peer','own_receipt_sha256':s.sha(s.read_bytes(s.directory_for(self.review,self.home)/'new.receipt.json',private=True)),'peer_receipt_sha256':'d'*64,'native_facts_path':str(self.path),'peer_address':r.smsg_address(OTHER),'peer_pubkey':OTHER,'max_ltc_balance_atoms':'1000000','max_wow_balance_atoms':'100000000000'}
        self.persist();self.mode='native';self.summary={k:0 for k in ('num_swapping','num_network_offers','num_sent_offers','num_sent_active_offers','num_recv_bids','num_sent_bids','num_sent_active_bids','num_recv_active_bids','num_available_bids','num_watched_outputs')};self.summary.update(network='mainnet',num_network_offers=1)
        self.offer={'offer_id':'7'*56,'addr_from':r.smsg_address(OTHER),'addr_to':r.discovery_address(),'message_nets':'nostr','is_public':True,'is_own_offer':False,'is_expired':False,'is_revoked':False,'swap_type':5,'coin_from':'Litecoin','coin_to':'Wownero','amount_from':'0.0011','amount_to':'0.11','min_bid_amount':'0.0011','lock_time_1':((7200+511)//512)|(1<<22),'lock_time_2':((7200+511)//512)|(1<<22),'feerate_from':1000,'feerate_to':100000,'expire_at':now+3600,'created_at':now}
        self.balances={'LTC':'0.01','WOW':'1'}
        self.unconfirmed={'LTC':'0','WOW':'0'}
    def persist(self):
        raw=s.canonical(self.facts);self.path.write_bytes(raw);self.path.chmod(0o600);self.review['action']['peer_receipt_sha256']=s.sha(raw)
    def request(self,method,path,body=None):
        if method=='POST':
            self.posts.append((path,body))
            key=GENERATOR if path.endswith('/new') else OTHER;address=r.smsg_address(key)
            self.inventory.append({'addr':address,'type':3 if path.endswith('/new') else 4,'active_ind':1,'pubkey':key,'note':body['addressnote']})
            return {('new_address' if path.endswith('/new') else 'added_address'):address,'pubkey':key}
        if path=='/json/smsgaddresses':return copy.deepcopy(self.inventory)
        if path=='/json':return copy.deepcopy(self.summary)
        if path=='/json/updatestatus':return {'current_version':'0.19.2'}
        if path=='/json/networks':return [{'type':'nostr','enabled':True}]
        if path.startswith('/json/offers/'):return [copy.deepcopy(self.offer)]
        if path.startswith('/json/wallets/'):
            coin=path.rsplit('/',1)[1]
            return {'expected_seed':True,'locked':False,'deposit_address':'FictionalLtc' if coin=='LTC' else 'FictionalWow','blocks':100,'wallet_blocks':100,'balance':self.balances[coin],'unconfirmed':self.unconfirmed[coin],'connection_type':'electrum'}
        raise AssertionError('Unexpected fixture request')
    def ready(self):
        projection=lambda *_:{'enabled':True,'active':True,'key_pending_restart':False,'restart_required':False,'relays_receiving':1,'relays':[{'connected':True,'receiving':True}]}
        s.check_readiness(self.review,self.request,projection,[],s.identity_receipts(self.review,self.home))
    def test_exact_native_maker_import_needs_no_second_stock_profile(self):
        s.validate(self.review);identities=s.identity_receipts(self.review,self.home);self.ready()
        self.assertEqual(identities[1]['pubkey'],OTHER)
        self.assertFalse(any('peer-b' in str(p) for p in self.home.rglob('*')))
        journal=s.MessagingJournal(self.review,self.home)
        try:s.add_peer(self.review,'e'*64,journal,self.request,s.m.Deadline(self.now+1800),identities)
        finally:journal.close()
        self.assertEqual(sum(path.endswith('/add') for path,_ in self.posts),1)
        with self.assertRaises(s.Refusal):s.MessagingJournal(self.review,self.home)
    def test_requester_offer_sender_or_changed_facts_cannot_be_imported(self):
        self.facts['role']='forward-requester-follower';self.persist()
        with self.assertRaises(s.Refusal):s.identity_receipts(self.review,self.home)
        self.facts['role']='forward-maker-leader';self.persist();self.path.write_bytes(s.canonical(self.facts)+b' ')
        with self.assertRaises(s.Refusal):s.identity_receipts(self.review,self.home)
        legacy=copy.deepcopy(self.review);legacy['schema']=1
        with self.assertRaises(s.Refusal):s.validate(legacy)
    def test_funded_import_is_bounded_and_unrelated_history_refuses(self):
        self.ready();self.balances['WOW']='1.00000000001'
        with self.assertRaises(s.Refusal):self.ready()
        self.balances['WOW']='1';self.summary['num_network_offers']=2
        with self.assertRaises(s.Refusal):self.ready()
        self.summary['num_network_offers']=1;self.summary['num_recv_bids']=1
        with self.assertRaises(s.Refusal):self.ready()
        self.summary['num_recv_bids']=0;self.offer['is_public']=False
        with self.assertRaises(s.Refusal):self.ready()
    def test_source_admission_remains_closed_without_private_runtime(self):
        with self.assertRaises(s.Refusal):s.runtime(self.review)

    def test_local_identity_only_selector_cannot_grant_native_import(self):
        review=copy.deepcopy(self.review);review['action']={'operation':'new'}
        selected={'schema':1,'kind':'modern-stock-local-identity-v1','stockPlanSha256':review['sources']['stock_plan_sha256'],'peer':'peer-a','operations':['new']}
        self.assertIs(s.validate_modern_messaging_selection(review,selected),selected)
        for changes in ({'peer':'peer-b'},{'stockPlanSha256':'e'*64},{'operations':['new','add-native-peer']},{'schema':True},{'nativeSource':{}},{'kind':'modern-stock-messaging-v1'}):
            with self.subTest(changes=changes),self.assertRaises(s.Refusal):
                s.validate_modern_messaging_selection(review,{**selected,**changes})
        with self.assertRaises(s.Refusal):s.validate_modern_messaging_selection(self.review,selected)
        with self.assertRaises(s.Refusal):s.validate_modern_messaging_selection(review,None)

    def test_actual_selected_local_identity_is_new_only(self):
        review=copy.deepcopy(self.review);review['action']={'operation':'new'}
        if s.MODERN_MESSAGING_ADMISSION is None:
            with self.assertRaises(s.Refusal):s.validate_modern_messaging_selection(review,None)
            return
        review['sources']['stock_plan_sha256']=s.MODERN_MESSAGING_ADMISSION['stockPlanSha256']
        self.assertIs(s.validate_modern_messaging_selection(review,s.MODERN_MESSAGING_ADMISSION),s.MODERN_MESSAGING_ADMISSION)
        review['action']={'operation':'add-native-peer'}
        with self.assertRaises(s.Refusal):s.validate_modern_messaging_selection(review,s.MODERN_MESSAGING_ADMISSION)

    def test_public_check_runs_the_same_local_selection_guard(self):
        review=copy.deepcopy(self.review);review['action']={'operation':'new'}
        selected={'schema':1,'kind':'modern-stock-local-identity-v1','stockPlanSha256':review['sources']['stock_plan_sha256'],'peer':'peer-a','operations':['new']}
        raw=s.canonical(review)
        with patch.object(s,'read_bytes',return_value=raw),patch.object(s,'check_sources'),patch.object(s,'MODERN_MESSAGING_ADMISSION',selected):
            result=s.run(['--review','/public/review.json','--check'])
            self.assertTrue(result['ok']);self.assertFalse(result['http_requested'])
        with patch.object(s,'read_bytes',return_value=raw),patch.object(s,'check_sources'),patch.object(s,'MODERN_MESSAGING_ADMISSION',None):
            with self.assertRaises(s.Refusal):s.run(['--review','/public/review.json','--check'])

    def test_existing_full_messaging_selection_remains_finite(self):
        selected={'schema':1,'kind':'modern-stock-messaging-v1','stockPlanSha256':self.review['sources']['stock_plan_sha256'],'peer':'peer-a','operations':['new','add-native-peer'],
                  'nativeSource':self.facts['source'],'clientSourceCommit40':self.facts['clientSourceCommit40'],'maxBalances':{'LTC':'1000000','WOW':'100000000000'}}
        self.assertIs(s.validate_modern_messaging_selection(self.review,selected),selected)
        for changes in ({'peer':'peer-b'},{'operations':['add-native-peer']},{'clientSourceCommit40':'0'*40},{'maxBalances':{'LTC':'1','WOW':'1'}}):
            with self.subTest(changes=changes),self.assertRaises(s.Refusal):
                s.validate_modern_messaging_selection(self.review,{**selected,**changes})

    def test_local_new_readiness_refuses_funded_wallet_and_existing_work(self):
        self.review['action']={'operation':'new'};self.inventory=self.inventory[:1]
        self.summary['num_network_offers']=0;self.balances={'LTC':'0','WOW':'0'}
        projection=lambda *_:{'enabled':True,'active':True,'key_pending_restart':False,'restart_required':False,'relays_receiving':1,'relays':[{'connected':True,'receiving':True}]}
        s.check_readiness(self.review,self.request,projection,[],None)
        self.balances['WOW']='0.00000000001'
        with self.assertRaises(s.Refusal):s.check_readiness(self.review,self.request,projection,[],None)
        self.balances['WOW']='0';self.unconfirmed['LTC']='0.00000001'
        with self.assertRaises(s.Refusal):s.check_readiness(self.review,self.request,projection,[],None)
        self.unconfirmed['LTC']='0';self.summary['num_sent_offers']=1
        with self.assertRaises(s.Refusal):s.check_readiness(self.review,self.request,projection,[],None)
        self.summary['num_sent_offers']=0;self.inventory.append({'addr':'fictional-existing-identity','type':3,'active_ind':1})
        with self.assertRaises(s.Refusal):s.check_readiness(self.review,self.request,projection,[],None)

if __name__=='__main__':unittest.main()
