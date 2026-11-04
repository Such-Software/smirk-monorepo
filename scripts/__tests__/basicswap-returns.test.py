#!/usr/bin/env python3
"""Fundless return policy, persistence and lifecycle tests. No real stock process."""
import contextlib
import copy
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import stat
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch, Mock
sys.dont_write_bytecode=True
SOURCE=Path(__file__).resolve().parents[1]/'return-basicswap-mainnet-funds.py'
spec=importlib.util.spec_from_file_location('returns',SOURCE);r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
H='11'*32
A='PublicFixtureAddress11111111111111111'
B='PublicFixtureAddress22222222222222222'
BID='22'*28
OUT='33'*32+':0'

def plan():
    now=int(time.time()*1000)
    return {'schema':1,'network':'mainnet','caseId':'case-fixture','operationId':'return-ltc','peer':'peer-a','peerPlan':{'path':'/public/plan','sha256':H},'peerHelper':{'path':'/public/helper','sha256':r.PEER_HELPER},'profileNode':{'device':'1','inode':'2'},'asset':'LTC','recipient':B,'expectedSourceAddress':A,'maxPrincipalAtomic':'100','maxSourceFeeAtomic':'10','feeRateAtomicPerKb':'1','campaignDirectory':'/public/campaign','campaign':{'campaignId':'fixture','reviewDigest':H,'network':'mainnet','caps':{'LTC':'1000','WOW':'1000'}},'sourceWalletScope':H,'backendSha256':H,'bridge':{'path':'/public/bridge','sha256':r.BRIDGE,'budgetSourceSha256':H},'node':{'path':'/public/node','sha256':H},'reviewedAt':now-1000,'validUntil':now+60000,'caseBidIds':[BID],'terminalEvidenceSha256':[H],'secondaryReturn':None,'ltcPrevouts':{OUT:'100'},'ltcPrevoutEvidenceSha256':H}
def wow_plan():
    p=plan();p.update(asset='WOW',operationId='return-wow',feeRateAtomicPerKb='0',ltcPrevouts={},ltcPrevoutEvidenceSha256=None);return p

def grant(p):
    req=r.budget_request(p,H)
    return {'ok':True,'planSha256':H,'status':'reserved','intentSha256':r.sha(r.enc(req['intent'])),'campaignSha256':r.sha(r.enc(req['campaign']))}

def wow():
    return {'tx_hash_list':['44'*32],'tx_key_list':[],'amount_list':[95],'amounts_by_dest_list':[{'amounts':[95]}],'fee_list':[5],'weight_list':[100],'tx_blob_list':['01234567'],'tx_metadata_list':[],'multisig_txset':'','unsigned_txset':'','spent_key_images_list':[{'key_images':['55'*32]}]}

def db(profile):
    p=profile/'db.sqlite';c=sqlite3.connect(p)
    c.executescript('CREATE TABLE kv_int(key TEXT,value INTEGER);INSERT INTO kv_int VALUES("db_version",40),("db_data_version",10);CREATE TABLE actions(active_ind INTEGER,trigger_at INTEGER,action_data TEXT);CREATE TABLE offers(active_ind INTEGER,state INTEGER,expire_at INTEGER,private_canary TEXT);CREATE TABLE bids(bid_id BLOB,in_progress INTEGER,state INTEGER,private_canary TEXT);')
    c.execute('INSERT INTO bids VALUES(?,?,?,?)',(bytes.fromhex(BID),0,8,'PRIVATE_CANARY_NOT_FOR_OUTPUT'));c.commit();c.close();p.chmod(0o600)

class Policy(unittest.TestCase):
    def test_plan_exact_units_batch_and_scope(self):
        p=plan();self.assertIs(r.validate_plan(p),p)
        other=wow_plan();p['secondaryReturn']={k:other[k] for k in ['operationId','asset','recipient','expectedSourceAddress','maxPrincipalAtomic','maxSourceFeeAtomic','feeRateAtomicPerKb','sourceWalletScope','backendSha256','ltcPrevouts','ltcPrevoutEvidenceSha256']}
        self.assertEqual({x['asset'] for x in r.operation_plans(r.validate_plan(p))},{'LTC','WOW'})
        p['secondaryReturn']['asset']='LTC'
        with self.assertRaises(r.Refusal):r.validate_plan(p)
    def test_reject_amount_coercions_overflow_and_foreign_scope(self):
        for key,value in [('maxPrincipalAtomic',1),('maxPrincipalAtomic','01'),('maxPrincipalAtomic',str(r.U64)),('network','regtest'),('asset','BTC'),('recipient',A),('validUntil',0),('ltcPrevouts',{OUT:'101'})]:
            p=plan();p[key]=value
            with self.subTest(key=key,value=str(value)[:25]),self.assertRaises(r.Refusal):r.validate_plan(p)
        p=wow_plan();p['ltcPrevouts']={OUT:'1'};p['ltcPrevoutEvidenceSha256']=H
        with self.assertRaises(r.Refusal):r.validate_plan(p)
    def test_default_check_has_no_child_or_wallet_operation(self):
        p=plan();checked=(p,H,Mock(),{},Path('/public/profile'))
        with patch.object(sys,'argv',['helper','--plan','/public/plan']),patch.object(r,'inspect',return_value=checked),patch.object(r.subprocess,'Popen') as spawn,patch.object(r,'check_wow_daemon') as daemon_probe:
            result=r.main()
        self.assertTrue(result['ok']);self.assertFalse(result['walletOperation']);self.assertFalse(result['settlementVerified']);spawn.assert_not_called();daemon_probe.assert_not_called()
    def test_metadata_check_reads_no_credential_file_bytes(self):
        with tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()) as directory:
            profile=Path(directory);profile.chmod(0o700);info=profile.stat()
            names=('basicswap.json','local-controller-auth.json','wownero-wallet-rpc.conf')
            for name in names:
                file=profile/name;file.write_bytes(b'PRIVATE_CANARY_MUST_NOT_BE_READ');file.chmod(0o600)
            receipt={'source':r.PIN,'plan_sha256':H,'profile_node':[info.st_dev,info.st_ino],'config_sha256':{name:H for name in names}}
            r.write(profile/'configuration-complete.json',r.enc(receipt))
            helper=types.SimpleNamespace(BOUND_CONFIG_FILES=names,node=lambda file,*_:file.lstat())
            original=r.read;reads=[]
            def guarded(file,*args,**kwargs):
                reads.append(file.name)
                self.assertNotIn(file.name,names)
                return original(file,*args,**kwargs)
            with patch.object(r,'read',side_effect=guarded):r.configuration_metadata(profile,H,helper)
            self.assertIn('configuration-complete.json',reads)

    def test_deadline_no_wall_readmission(self):
        p=plan();p['validUntil']=p['reviewedAt']+1
        with self.assertRaises(r.Refusal):r.validate_plan(p)
        r.validate_plan(p,fresh=False)
        with self.assertRaises(r.Refusal):r.deadline_check(time.monotonic()-1.)
        with self.assertRaises(r.Refusal):r.deadline_check(float('nan'))
    def test_projection_disables_explicit_networks_without_mutating_source(self):
        source={'networks':[{'type':'nostr','enabled':True}],'htmlhost':'127.0.0.1','wshost':'127.0.0.1','p2p_host':'127.0.0.1','amm_autostart':True}
        projected=r.projection(source)
        self.assertTrue(source['networks'][0]['enabled']);self.assertFalse(projected['networks'][0]['enabled'])
        self.assertNotIn('htmlhost',projected);self.assertNotIn('wshost',projected);self.assertNotIn('p2p_host',projected)
        self.assertFalse(projected['amm_autostart']);self.assertFalse(projected['fetchpricesthread'])
        with self.assertRaises(r.Refusal):r.projection({'networks':[]})
    def test_missing_lease_does_not_reopen_a_retained_return_intent(self):
        with tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()) as directory:
            profile=Path(directory);profile.chmod(0o700);journal=profile/'return-old';journal.mkdir(mode=0o700)
            r.write(journal/'operation-intent.json',r.enc({'public':'retained-uncertainty'}))
            self.assertFalse((profile/'supervisor.lease').exists())
            with self.assertRaises(r.Refusal):r.return_journal_admission(profile,set())
            r.return_journal_admission(profile,{'return-old'})
            (profile/'return-foreign').mkdir(mode=0o700)
            with self.assertRaises(r.Refusal):r.return_journal_admission(profile,{'return-old'})

    def test_grant_must_match_actual_operation_and_conservative_maximum(self):
        p=plan();receipt=grant(p);r.validate_grant(receipt,p,H)
        for mutation in [{'ok':False},{'status':'check_only'},{'intentSha256':'00'*32},{'campaignSha256':'00'*32},{'planSha256':'00'*32}]:
            with self.assertRaises(r.Refusal):r.validate_grant({**receipt,**mutation},p,H)
        p['maxSourceFeeAtomic']='9'
        with self.assertRaises(r.Refusal):r.validate_grant(receipt,p,H)
    def test_static_failure_does_not_include_rpc_body(self):
        cause=r.failure_cause(RuntimeError('PRIVATE_CANARY_RAW_RPC_BODY'))
        self.assertNotIn('CANARY',cause)

class Diagnostics(unittest.TestCase):
    def test_only_bounded_fixed_phases_and_one_result_are_admitted(self):
        seen=[];status=r.ChildStatus(seen.append)
        status.feed(r.enc({'kind':'phase','stage':'stock_start'})+b'\n')
        status.feed(r.enc({'kind':'result','value':{'ok':True}})+b'\n')
        self.assertEqual(seen,['stock_start']);self.assertTrue(status.finish()['ok'])
        with self.assertRaises(r.Refusal):status.feed(r.enc({'kind':'phase','stage':'stock_ready'})+b'\n')
    def test_unknown_raw_body_repeated_or_unbounded_status_refuses(self):
        for record in [{'kind':'phase','stage':'PRIVATE_CANARY_RPC_BODY'},{'kind':'phase','stage':'stock_start','body':'PRIVATE_CANARY'},{'kind':'unknown','value':{}}]:
            with self.assertRaises(r.Refusal):r.ChildStatus(lambda _:None).feed(r.enc(record)+b'\n')
        status=r.ChildStatus(lambda _:None);line=r.enc({'kind':'phase','stage':'stock_start'})+b'\n';status.feed(line)
        with self.assertRaises(r.Refusal):status.feed(line)
        with self.assertRaises(r.Refusal):r.ChildStatus(lambda _:None).feed(b'x'*4097)
        with self.assertRaises(r.Refusal):r.ChildStatus(lambda _:None).finish()


class PublicDatabase(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve());self.profile=Path(self.temp.name);self.profile.chmod(0o700);db(self.profile)
    def tearDown(self):self.temp.cleanup()
    def change(self,sql,args=()):
        with contextlib.closing(sqlite3.connect(self.profile/'db.sqlite')) as c:c.execute(sql,args);c.commit()
    def test_public_only_queries_and_expired_active_offer(self):
        self.change('INSERT INTO offers VALUES(1,4,?,?)',(int(time.time())-10,'PRIVATE_CANARY'))
        with contextlib.closing(sqlite3.connect(self.profile/'db.sqlite')) as c:
            queries=[];c.set_authorizer(lambda action,a,b,*rest: (queries.append((a,b)) or sqlite3.SQLITE_OK))
            r.check_work_rows(c,[BID])
        self.assertFalse(any(column in ('action_data','private_canary') for _,column in queries))
        self.assertIsNone(r.no_pending_work(self.profile,[BID]))
    def test_future_actions_live_offers_unknown_states_or_wrong_bids_refuse(self):
        for sql,args in [('INSERT INTO actions VALUES(1,?,?)',(int(time.time())+86400,'PRIVATE_CANARY')),('INSERT INTO offers VALUES(1,1,?,?)',(int(time.time())+86400,'PRIVATE_CANARY')),('UPDATE bids SET state=23',()),('UPDATE bids SET in_progress=1',()),('UPDATE bids SET bid_id=?',(bytes.fromhex('66'*28),))]:
            with self.subTest(sql=sql):
                self.change(sql,args)
                with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,[BID])
                self.change('DELETE FROM actions');self.change('DELETE FROM offers');self.change('UPDATE bids SET state=8,in_progress=0,bid_id=?',(bytes.fromhex(BID),))
    def test_unused_funds_need_reviewed_abort_and_exactly_empty_bid_history(self):
        p=plan();p['caseBidIds']=[];p['terminalEvidenceSha256']=[]
        with self.assertRaises(r.Refusal):r.financial_return_admission(p)
        p['terminalEvidenceSha256']=['invalid']
        with self.assertRaises(r.Refusal):r.financial_return_admission(p)
        p['terminalEvidenceSha256']=[H]
        self.assertTrue(r.financial_return_admission(p))
        # Even an existing terminal historical bid refuses a no-bid abort.
        with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,[],unused_funds=True)
        self.change('DELETE FROM bids')
        r.no_pending_work(self.profile,[],unused_funds=True)
        for state in (1,8,17,23):
            self.change('INSERT INTO bids VALUES(?,?,?,?)',(bytes.fromhex(BID),0,state,'PRIVATE_CANARY'))
            with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,[],unused_funds=True)
            self.change('DELETE FROM bids')

    def test_unused_funds_refuse_active_expired_offers_and_pending_future_actions(self):
        self.change('DELETE FROM bids')
        self.change('INSERT INTO offers VALUES(1,4,?,?)',(int(time.time())-10,'PRIVATE_CANARY'))
        # Ordinary terminal-return policy tolerates this expired row; UNUSED
        # funding must remain stricter because no trade was admitted.
        r.no_pending_work(self.profile,[])
        with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,[],unused_funds=True)
        self.change('DELETE FROM offers')
        self.change('INSERT INTO actions VALUES(1,?,?)',(int(time.time())+86400,'PRIVATE_CANARY'))
        with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,[],unused_funds=True)

    def test_terminal_case_still_requires_exact_reviewed_ids_and_terminal_states(self):
        self.assertFalse(r.financial_return_admission(plan()))
        r.no_pending_work(self.profile,[BID])
        with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,['77'*28])
        self.change('UPDATE bids SET state=3')
        with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,[BID])

    def test_pending_migration_is_refused_without_upgrading(self):
        self.change('UPDATE kv_int SET value=39 WHERE key="db_version"')
        with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,[BID])
        with contextlib.closing(sqlite3.connect(self.profile/'db.sqlite')) as connection:
            self.assertEqual(connection.execute('SELECT value FROM kv_int WHERE key="db_version"').fetchone()[0],39)

    def test_wal_symlink_hardlink_and_missing_schema_refuse(self):
        wal=self.profile/'db.sqlite-wal';wal.write_bytes(b'public');wal.chmod(0o600)
        with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,[BID])
        wal.unlink();original=self.profile/'db.sqlite';alias=self.profile/'alias';original.rename(alias);original.symlink_to(alias)
        with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,[BID])
        original.unlink();os.link(alias,original)
        with self.assertRaises(r.Refusal):r.no_pending_work(self.profile,[BID])
        original.unlink();alias.rename(original);self.change('DROP TABLE actions')
        with self.assertRaises(sqlite3.Error):r.no_pending_work(self.profile,[BID])

class Results(unittest.TestCase):
    def test_wow_complete_native_integer_and_public_wire_projection(self):
        p=wow_plan();result=r.validate_wow(wow(),p,100)
        self.assertEqual(result['feeAtomic'],'5');self.assertEqual(result['grossAtomic'],'100');self.assertEqual(result['wireSha256'],r.sha(bytes.fromhex('01234567')))
        self.assertNotIn('tx_key_list',result);self.assertNotIn('tx_metadata_list',result)
    def test_wow_subaddress_membership_not_primary_base_equality(self):
        addresses=r.wow_address_inventory({'address':B,'addresses':[{'address':B,'address_index':0,'label':'PRIVATE_CANARY'},{'address':A,'address_index':1,'label':'PRIVATE_CANARY'}]})
        self.assertIn(A,addresses);self.assertNotIn('PRIVATE_CANARY',r.enc(sorted(addresses)).decode())
        for entries in [[{'address':A,'address_index':1},{'address':A,'address_index':2}],[{'address':A,'address_index':1},{'address':B,'address_index':1}],[]]:
            with self.assertRaises(r.Refusal):r.wow_address_inventory({'addresses':entries})

    def test_wow_rejects_split_secret_incomplete_and_wrong_fee(self):
        changes=[('tx_key_list',['PUBLIC_INVALID_MARKER']),('tx_metadata_list',['PUBLIC_INVALID_MARKER']),('multisig_txset','PUBLIC_INVALID_MARKER'),('unsigned_txset','PUBLIC_INVALID_MARKER'),('tx_hash_list',['44'*32,'66'*32]),('fee_list',[11]),('amount_list',[94]),('weight_list',[True]),('tx_blob_list',['xyz']),('spent_key_images_list',[{'key_images':['55'*32,'55'*32]}])]
        for key,value in changes:
            response=wow();response[key]=value
            with self.subTest(key=key),self.assertRaises(r.Refusal):r.validate_wow(response,wow_plan(),100)
        response=wow();response.pop('fee_list')
        with self.assertRaises(r.Refusal):r.validate_wow(response,wow_plan(),100)
    def ltc(self):
        before=types.SimpleNamespace(serialize=lambda:b'unsigned',serialize_without_witness=lambda:b'template')
        after=types.SimpleNamespace(serialize=lambda:b'signed',serialize_without_witness=lambda:b'template',vin=[types.SimpleNamespace(prevout=types.SimpleNamespace(hash=int('33'*32,16),n=0))],vout=[types.SimpleNamespace(nValue=95,scriptPubKey=b'destination')],wit=types.SimpleNamespace(vtxinwit=[types.SimpleNamespace(scriptWitness=types.SimpleNamespace(stack=[b'public_signature_placeholder',b'public_key_placeholder']))]))
        ci=types.SimpleNamespace(loadTx=lambda raw:before if raw==b'unsigned' else after,getDestForAddress=lambda address:b'destination',getTxid=lambda tx:bytes.fromhex('44'*32))
        return ci,before,after
    def test_ltc_checks_reviewed_values_complete_inputs_output_template_and_fee(self):
        ci,before,after=self.ltc();p=plan();result=r.validate_ltc(ci,b'unsigned',b'signed',{OUT:100},p);self.assertEqual(result['feeAtomic'],'5')
        for mutate in [lambda:setattr(after.vout[0],'nValue',80),lambda:setattr(after.vout[0],'scriptPubKey',b'foreign'),lambda:setattr(after,'vin',after.vin*2),lambda:setattr(after,'serialize_without_witness',lambda:b'changed'),lambda:setattr(after.wit,'vtxinwit',[])]:
            ci,before,after=self.ltc();mutate()
            with self.assertRaises(r.Refusal):r.validate_ltc(ci,b'unsigned',b'signed',{OUT:100},p)
        ci,_,_=self.ltc()
        with self.assertRaises(r.Refusal):r.validate_ltc(ci,b'unsigned',b'signed',{OUT:99},p)
        with self.assertRaises(r.Refusal):r.validate_ltc(ci,b'unsigned',b'signed',{OUT:True},p)

class Journal(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve());self.directory=Path(self.temp.name);self.directory.chmod(0o700);self.p=wow_plan();self.prepared=r.validate_wow(wow(),self.p,100);self.record=r.journal_prepare(self.directory,self.prepared,H,grant(self.p))
    def tearDown(self):self.temp.cleanup()
    def relay(self,publisher):return r.relay_once(self.directory,self.record,self.prepared,publisher,lambda value:value=='public_accepted',time.monotonic()+10.,lambda:None)
    def test_wire_and_intent_are_durable_before_one_invocation(self):
        calls=[]
        def publish(wire):
            self.assertEqual(wire,bytes.fromhex(self.prepared['wire']));self.assertTrue((self.directory/'relay-intent.json').is_file());self.assertEqual(stat.S_IMODE((self.directory/'signed-transaction.hex').stat().st_mode),0o600);calls.append(wire);return 'public_accepted'
        result=self.relay(publish)
        self.assertTrue(result['profileFrozen']);self.assertFalse(result['settlementVerified']);self.assertEqual(calls,[bytes.fromhex(self.prepared['wire'])])
        with self.assertRaises(FileExistsError):self.relay(publish)
        self.assertEqual(len(calls),1)
    def test_unknown_not_rebuilt_or_reported_settled_and_raw_error_suppressed(self):
        result=self.relay(Mock(side_effect=RuntimeError('PRIVATE_CANARY_RPC')))
        self.assertEqual(result['reportedOutcome'],'unknown');self.assertFalse(result['settlementVerified']);self.assertNotIn('CANARY',r.enc(result).decode())
        self.assertNotIn('CANARY',(self.directory/'outcome.json').read_text())
    def test_storage_failure_or_changed_wire_prevents_submission(self):
        publisher=Mock()
        with patch.object(r.os,'fsync',side_effect=OSError(5,'PUBLIC_FIXTURE_FAILURE')):
            with self.assertRaises(OSError):self.relay(publisher)
        publisher.assert_not_called()
    def test_symlink_journal_parent_never_receives_wire(self):
        real=self.directory/'actual';real.mkdir(mode=0o700);alias=self.directory/'alias';alias.symlink_to(real,target_is_directory=True)
        with self.assertRaises(r.Refusal):r.write(alias/'signed-transaction.hex',b'public-wire')
        self.assertFalse((real/'signed-transaction.hex').exists())

    def test_replaced_lease_never_admits_a_relay_or_deletes_replacement(self):
        p=plan();info=self.directory.stat();p['profileNode']={'device':str(info.st_dev),'inode':str(info.st_ino)}
        fd,_=r.acquire_lease(self.directory)
        try:
            r.lease_guard(self.directory,p,os.getpid(),fd)
            lease=self.directory/'supervisor.lease';lease.unlink();r.write(lease,str(os.getpid()).encode());replacement=lease.stat()
            publisher=Mock()
            with self.assertRaises(r.Refusal):r.relay_once(self.directory,self.record,self.prepared,publisher,lambda _:True,time.monotonic()+10.,lambda:r.lease_guard(self.directory,p,os.getpid(),fd))
            publisher.assert_not_called();self.assertEqual(lease.stat().st_ino,replacement.st_ino)
            self.assertFalse((self.directory/'relay-intent.json').exists())
        finally:os.close(fd)

    def test_storage_latency_cannot_extend_relay_authority(self):
        publisher=Mock()
        with patch.object(r.time,'monotonic',side_effect=[0.,20.]):
            with self.assertRaises(r.Refusal):r.relay_once(self.directory,self.record,self.prepared,publisher,lambda _:True,10.,lambda:None)
        publisher.assert_not_called();self.assertTrue((self.directory/'relay-intent.json').is_file())

    def test_changed_wire_and_expired_deadline_prevent_submission(self):
        publisher=Mock();(self.directory/'signed-transaction.hex').write_bytes(b'bad')
        with self.assertRaises(r.Refusal):self.relay(publisher)
        with self.assertRaises(r.Refusal):r.relay_once(self.directory,self.record,self.prepared,publisher,lambda _:True,time.monotonic()-1.,lambda:None)
        publisher.assert_not_called()

class Lifecycle(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve());self.profile=Path(self.temp.name);self.profile.chmod(0o700);db(self.profile)
        self.p=plan();self.config={'networks':[{'type':'nostr','enabled':True}],'chainclients':{'particl':{'manage_daemon':True,'bindir':'/public','datadir':'/public/particl'},'litecoin':{'connection_type':'electrum','manage_daemon':False},'wownero':{'manage_daemon':False,'manage_wallet_daemon':False}}}
    def tearDown(self):self.temp.cleanup()
    def execute(self,action='probe',unknown=False,batch=False,start_failure=False,inbox_count=0,db_methods=None,unused_funds=False,watched_output=False):
        events=[];self.events=events;connection=sqlite3.connect(self.profile/'db.sqlite');self.addCleanup(connection.close)
        wow_balance=100 if action=='return' else 0
        cw=types.SimpleNamespace(_mx_wallet=threading.Lock(),_wallet_filename='fixture',_fee_priority=0,knownWalletSeed=lambda:True,openWallet=lambda _:events.append('open'))
        def rpc(method,params=None):
            events.append(method)
            if method=='get_balance':return {'balance':wow_balance,'unlocked_balance':wow_balance}
            if method=='get_address':return {'address':B,'addresses':[{'address':B,'address_index':0},{'address':A,'address_index':1}]}
            if method=='sweep_all':
                self.assertTrue(params['do_not_relay']);self.assertFalse(params['get_tx_keys']);self.assertFalse(params['get_tx_metadata']);return wow()
        cw.rpc_wallet=rpc
        def raw_relay(*args):
            events.append('raw_wow_relay');return {'status':'FAILED'} if unknown else {'status':'OK','not_relayed':False}
        cw.rpc2=raw_relay
        wm=types.SimpleNamespace(getSignableAddresses=lambda _: {A:'public_scripthash'})
        cl=types.SimpleNamespace(knownWalletSeed=lambda:True,getWalletManager=lambda:wm,useBackend=lambda:True,coin_type=lambda:2,getBackend=lambda:types.SimpleNamespace(_server=types.SimpleNamespace(call=lambda *_:[])))
        if batch:
            parser,_,_=Results().ltc()
            cl.getBackend=lambda:types.SimpleNamespace(_server=types.SimpleNamespace(call=lambda *_:[{'tx_hash':'33'*32,'tx_pos':0,'value':100,'height':1}]))
            wm.isUTXOLocked=lambda *_:False
            cl._utxo_reserve_lock=threading.RLock()
            cl.loadTx=parser.loadTx;cl.getDestForAddress=parser.getDestForAddress;cl.getTxid=parser.getTxid
            def fund(*args,**kwargs):events.append('fund_ltc');return b'unsigned'.hex()
            def sign(*args):events.append('sign_ltc');return b'signed'
            def publish(*args):events.append('publish_ltc');return '44'*32
            cl.createRawFundedTransaction=fund;cl.signTxWithWallet=sign;cl.publishTx=publish
        sc=types.SimpleNamespace(log=Mock(),delay_event=threading.Event(),fail_code=0,active_networks=[],_network=None,threads=[],ws_server=None,mxDB=threading.RLock(),swaps_in_progress={},_pending_sweeps={},_electrum_spend_check_futures={},coin_clients={2:{'watched_outputs':[],'watched_scripts':[],'watched_transactions':[]}},openDB=lambda:connection,closeDB=lambda *a,**k:None,setDaemonPID=lambda *a:None,checkSystemStatus=lambda:events.append('system'),checkCoinsReady=lambda *a:events.append('coins'),ci=lambda coin:cl if coin==2 else cw,stopRunning=lambda:events.append('stop'),finalise=lambda:events.append('finalise'))
        def start():
            events.append('start_return')
            if start_failure:raise r.Refusal('fixture_start_refused')
        if db_methods is not None:
            actual=db_methods()
            for key,value in vars(sc).items():
                if key not in ('openDB','closeDB'):setattr(actual,key,value)
            actual.sqlite_file=str(self.profile/'db.sqlite');cursor=actual.openDB();actual.closeDB(cursor,commit=False);sc=actual
        if watched_output:sc.coin_clients[2]['watched_outputs'].append('PUBLIC_WATCHED_OUTPUT')
        sc.start=start;sc.setCoinRunParams=lambda _:None
        def inbox(method,params,**kwargs):
            self.assertEqual(method,'smsginbox');self.assertEqual(params,['count','',{'unread_only':True,'updatestatus':False,'encoding':'none'}]);events.append('inbox_count');return {'result':'Counted unread messages','num_messages':inbox_count}
        sc.callrpc=inbox
        daemon=types.SimpleNamespace(handle=types.SimpleNamespace(pid=42,poll=lambda:None,stdin=None,stdout=None,stderr=None,send_signal=lambda _:events.append('signal_particl'),wait=lambda **_:events.append('wait_particl')),files=[])
        run=types.SimpleNamespace(getCoreBinName=lambda *_:'particld',getCoreBinArgs=lambda *_:[],startDaemon=lambda *a,**k:daemon)
        h=types.SimpleNamespace(stock_imports=lambda _:(None,run,None),read_private=lambda _:self.config)
        chain=types.ModuleType('basicswap.chainparams');chain.Coins=types.SimpleNamespace(PART=1,LTC=2,WOW=3)
        stock=types.ModuleType('basicswap.basicswap');stock.BasicSwap=lambda *args:sc
        package=types.ModuleType('basicswap');package.__path__=[]
        p=wow_plan() if action=='return' else self.p
        if unused_funds:
            p['caseBidIds']=[];connection.execute('DELETE FROM bids');connection.commit()
        if batch:
            other=plan();p['secondaryReturn']={key:other[key] for key in ['operationId','asset','recipient','expectedSourceAddress','maxPrincipalAtomic','maxSourceFeeAtomic','feeRateAtomicPerKb','sourceWalletScope','backendSha256','ltcPrevouts','ltcPrevoutEvidenceSha256']}
        grants={item['operationId']:grant(item) for item in r.operation_plans(p)} if action=='return' else {}
        if action=='return':
            for item in r.operation_plans(p):(self.profile/('return-'+item['operationId'])).mkdir(mode=0o700)
        with patch.dict(sys.modules,{'basicswap':package,'basicswap.chainparams':chain,'basicswap.basicswap':stock}):
            result=r.stock_operation(p,H,h,{'executables':{'particld':{'path':'/public/particld'}}},self.profile,grants,action,time.monotonic()+10.,lambda:None,lambda stage:events.append('phase_'+stage))
        return result
    def test_start_return_precedes_readiness_and_probe_never_signs_or_submits(self):
        result=self.execute();self.assertTrue(result['noSubmission']);self.assertFalse(result['settlementVerified']);self.assertLess(self.events.index('start_return'),self.events.index('open'));self.assertNotIn('sweep_all',self.events);self.assertIn('wait_particl',self.events)
    def test_wallet_subphases_distinguish_mutex_open_refresh_balance_addresses(self):
        self.execute()
        phases=['phase_wow_refresh','phase_wow_mutex_acquired','phase_wow_open','phase_wow_refresh_rpc','phase_wow_balance','phase_wow_addresses']
        positions=[self.events.index(value) for value in phases];self.assertEqual(positions,sorted(positions))

    def test_unread_inbox_refuses_before_start_or_signer_access(self):
        with self.assertRaises(r.Refusal):self.execute(inbox_count=1)
        self.assertNotIn('start_return',self.events);self.assertNotIn('open',self.events);self.assertIn('wait_particl',self.events)

    def test_start_failure_cleans_daemon_without_wallet_operation(self):
        with self.assertRaises(r.Refusal):self.execute(start_failure=True)
        self.assertNotIn('open',self.events);self.assertIn('wait_particl',self.events)
    def test_unused_funded_pool_uses_same_reviewed_return_and_freezes_after_report(self):
        result=self.execute(action='return',unused_funds=True)
        self.assertTrue(result['profileFrozen']);self.assertFalse(result['settlementVerified'])
        self.assertIn('sweep_all',self.events);self.assertIn('raw_wow_relay',self.events)
        self.assertTrue((self.profile/'return-return-wow'/'relay-intent.json').is_file())

    def test_unused_funded_pool_refuses_watched_work_before_wallet_prepare(self):
        with self.assertRaises(r.Refusal):self.execute(action='return',unused_funds=True,watched_output=True)
        self.assertNotIn('sweep_all',self.events);self.assertNotIn('raw_wow_relay',self.events)

    def test_complete_wow_preparation_and_unknown_freeze(self):
        result=self.execute(action='return',unknown=True)
        self.assertTrue(result['profileFrozen']);self.assertEqual(result['returns'][0]['reportedOutcome'],'unknown');self.assertFalse(result['settlementVerified'])
        self.assertTrue((self.profile/'return-return-wow'/'relay-intent.json').is_file())
    def test_batch_returns_both_assets_without_releasing_or_rebinding_lease(self):
        result=self.execute(action='return',batch=True)
        self.assertEqual([item['asset'] for item in result['returns']],['WOW','LTC'])
        self.assertTrue(result['profileFrozen']);self.assertLess(self.events.index('raw_wow_relay'),self.events.index('fund_ltc'))
        self.assertEqual(self.events.count('sign_ltc'),1);self.assertEqual(self.events.count('publish_ltc'),1)
    def test_unknown_first_batch_result_never_prepares_second_asset(self):
        result=self.execute(action='return',unknown=True,batch=True)
        self.assertEqual([item['asset'] for item in result['returns']],['WOW'])
        self.assertNotIn('fund_ltc',self.events);self.assertNotIn('sign_ltc',self.events)


class DaemonReadiness(unittest.TestCase):
    endpoint={'host':'192.0.2.1','port':1234}
    def response(self,body=None,status=200,headers=None):
        body=r.enc({'status':'OK','height':42,'hash':H,'untrusted':False}) if body is None else body
        values={'Content-Length':str(len(body))} if headers is None else headers
        return types.SimpleNamespace(status=status,getheaders=lambda:list(values.items()),getheader=lambda key,default=None:values.get(key,default),read=lambda size:body[:size])
    def check(self,response=None,error=None):
        connection=Mock();connection.getresponse.return_value=response or self.response()
        if error is not None:connection.request.side_effect=error
        factory=Mock(return_value=connection);self.connection=connection;self.factory=factory
        return r.check_wow_daemon(self.endpoint,time.monotonic()+10.,factory)
    def test_direct_one_shot_public_endpoint_answer_without_auth_or_proxy(self):
        result=self.check();self.assertTrue(result['endpointAnswered']);self.assertEqual(result['height'],42)
        self.factory.assert_called_once();self.connection.request.assert_called_once();self.connection.close.assert_called_once()
        args,kwargs=self.connection.request.call_args;self.assertEqual(args,('POST','/get_height'));self.assertEqual(kwargs['body'],b'{}');self.assertNotIn('Authorization',kwargs['headers']);self.assertNotIn('Proxy-Authorization',kwargs['headers'])
        self.assertFalse(any(key in result for key in ('mainnet','synchronized','settlementVerified')))
    def test_transport_causes_are_concrete_and_sanitized(self):
        causes=[]
        for error in [TimeoutError('PRIVATE_CANARY'),ConnectionRefusedError('PRIVATE_CANARY'),OSError(r.errno.ENETUNREACH,'PRIVATE_CANARY'),OSError(r.errno.EHOSTUNREACH,'PRIVATE_CANARY'),OSError(r.errno.ECONNRESET,'PRIVATE_CANARY'),OSError(r.errno.ECONNABORTED,'PRIVATE_CANARY')]:
            with self.subTest(error=type(error).__name__),self.assertRaises(r.Refusal) as caught:self.check(error=error)
            causes.append(str(caught.exception));self.assertNotIn('CANARY',str(caught.exception));self.connection.request.assert_called_once();self.connection.close.assert_called_once()
        self.assertEqual(len(set(causes)),len(causes))
    def test_redirect_status_and_unbounded_or_malformed_body_refuse(self):
        responses=[self.response(status=302,headers={'Location':'http://public.invalid/'}),self.response(status=503),self.response(status=True),self.response(body=b'x'*5000),self.response(body=b'PRIVATE_CANARY'),self.response(body=b'[]'),self.response(headers={'Content-Encoding':'gzip'})]
        for response in responses:
            with self.subTest(status=response.status),self.assertRaises(r.Refusal) as caught:self.check(response)
            self.assertNotIn('CANARY',str(caught.exception));self.factory.assert_called_once();self.connection.request.assert_called_once()
    def test_numeric_http_status_survives_without_body_or_url(self):
        causes=[]
        for code in (403,503):
            with self.assertRaises(r.Refusal) as caught:self.check(self.response(status=code,body=b'PRIVATE_CANARY'))
            causes.append(str(caught.exception));self.assertIn(str(code),str(caught.exception));self.assertNotIn('CANARY',str(caught.exception));self.assertNotIn('192.',str(caught.exception))
        self.assertNotEqual(*causes)

    def test_literal_native_height_hash_status_and_trust_flag_required(self):
        for mutation in [{'height':True},{'height':0},{'height':'42'},{'height':r.U64+1},{'hash':'bad'},{'untrusted':0},{'status':'BUSY'}]:
            value={'status':'OK','height':42,'hash':H,'untrusted':False,**mutation}
            with self.subTest(fields=list(mutation)),self.assertRaises(r.Refusal):self.check(self.response(body=r.enc(value)))
    def test_total_timer_interrupts_slow_drip_headers_and_body(self):
        prior_handler=r.signal.getsignal(r.signal.SIGALRM);prior_timer=r.signal.getitimer(r.signal.ITIMER_REAL)
        self.assertEqual(prior_timer,(0.,0.))
        for stage in ('headers','body'):
            connection=Mock();response=self.response();connection.getresponse.return_value=response
            def drip(*_):
                for _ in range(100):time.sleep(.01)
                return response
            if stage=='headers':connection.getresponse.side_effect=drip
            else:response.read=drip
            begin=time.monotonic()
            with patch.object(r,'WOW_DAEMON_TIMEOUT',.05),self.assertRaises(r.Refusal) as caught:r.check_wow_daemon(self.endpoint,time.monotonic()+10.,lambda *a,**k:connection)
            self.assertLess(time.monotonic()-begin,.5);self.assertIn('timeout',str(caught.exception));connection.close.assert_called_once()
            self.assertEqual(r.signal.getsignal(r.signal.SIGALRM),prior_handler);self.assertEqual(r.signal.getitimer(r.signal.ITIMER_REAL),(0.,0.))
    def test_timer_arm_failure_and_instant_expiry_restore_handler(self):
        prior=r.signal.getsignal(r.signal.SIGALRM)
        for error in (OSError(22,'PRIVATE_CANARY'),r.Refusal('wow_daemon_readiness_timeout')):
            factory=Mock()
            with patch.object(r.signal,'setitimer',side_effect=[error,None]),self.assertRaises(r.Refusal):r.check_wow_daemon(self.endpoint,time.monotonic()+10.,factory)
            self.assertEqual(r.signal.getsignal(r.signal.SIGALRM),prior);self.assertEqual(r.signal.getitimer(r.signal.ITIMER_REAL),(0.,0.));factory.assert_not_called()

    def test_dns_and_existing_timer_refuse_before_transport(self):
        factory=Mock()
        with self.assertRaises(r.Refusal):r.check_wow_daemon({'host':'public.invalid','port':1234},time.monotonic()+10.,factory)
        factory.assert_not_called()
        r.signal.setitimer(r.signal.ITIMER_REAL,60)
        try:
            with self.assertRaises(r.Refusal):r.check_wow_daemon(self.endpoint,time.monotonic()+10.,factory)
            self.assertGreater(r.signal.getitimer(r.signal.ITIMER_REAL)[0],50);factory.assert_not_called()
        finally:r.signal.setitimer(r.signal.ITIMER_REAL,0)


class Supervisor(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve());self.profile=Path(self.temp.name);self.profile.chmod(0o700);db(self.profile)
    def tearDown(self):self.temp.cleanup()
    def run_owned(self,action='probe',cleanup_failure=False,child_failure=False,budget_failure=False,daemon_failure=False,unused_funds=False,abort_evidence=True):
        p=plan();info=self.profile.stat();p['profileNode']={'device':str(info.st_dev),'inode':str(info.st_ino)};h=types.SimpleNamespace(clean_env=lambda:{},assert_inhibitor=lambda _:None,stop=Mock(),validate_retained_config=lambda *_:None,read_private=lambda _:{'chainclients':{'wownero':{'walletrpcport':1,'walletrpcuser':'PUBLIC_INVALID_MARKER','walletrpcpassword':'PUBLIC_INVALID_MARKER'}}})
        if unused_funds:
            p['caseBidIds']=[]
            with contextlib.closing(sqlite3.connect(self.profile/'db.sqlite')) as connection:connection.execute('DELETE FROM bids');connection.commit()
        if not abort_evidence:p['terminalEvidenceSha256']=[]
        self.h=h
        reply={'ok':True,'phase':'unfunded_lifecycle_ready','mainnet':True,'walletsZero':True,'noSubmission':True,'settlementVerified':False}
        if action=='return':
            prepared=r.validate_wow(wow(),wow_plan(),100)
            observed={'operationId':p['operationId'],'asset':'LTC','ok':True,'phase':'awaiting_reconciliation','reportedOutcome':'submitted_reported','txid':prepared['txid'],'wireSha256':prepared['wireSha256'],'profileFrozen':True,'settlementVerified':False}
            reply={'ok':True,'phase':'awaiting_reconciliation','returns':[observed],'profileFrozen':True,'settlementVerified':False}
        if child_failure:reply={'ok':False,'cause':'expected_wallet_seeds_required','settlementVerified':False}
        if cleanup_failure:h.stop.side_effect=[OSError(5,'public_failure'),None,None]
        def spawn(command,**kw):
            obj=types.SimpleNamespace(pid=100,returncode=None,poll=lambda:None)
            if '--child-status-fd' in command:
                if action=='return':r.write(self.profile/('return-'+p['operationId'])/'outcome.json',r.enc({'txid':observed['txid'],'wireSha256':observed['wireSha256'],'reportedOutcome':observed['reportedOutcome']}))
                os.write(kw['pass_fds'][0],r.enc({'kind':'result','value':reply})+b'\n');obj.returncode=1 if child_failure else 0;obj.poll=lambda:obj.returncode
            return obj
        mod=types.ModuleType('basicswap.rpc_xmr');mod.make_xmr_rpc_func=lambda *a,**k:lambda *_:[]
        package=types.ModuleType('basicswap');package.__path__=[]
        op={'reference':'/public/reference','wow_daemon':{'host':'192.0.2.1','port':1234},'executables':{'wow_wallet_rpc':{'path':'/public/wallet-rpc'},'python':{'path':'/public/python'}}}
        args=types.SimpleNamespace(action=action,plan='/public/plan',expect_source=H,operation_deadline=time.monotonic()+10.)
        self.spawn=Mock(side_effect=spawn)
        with patch.object(r,'check_wow_daemon',side_effect=r.Refusal('wow_daemon_unreachable') if daemon_failure else None,return_value={'endpointAnswered':True}),patch.object(r.subprocess,'Popen',side_effect=self.spawn),patch.dict(sys.modules,{'basicswap':package,'basicswap.rpc_xmr':mod}),patch.object(r,'reserve_budget',side_effect=r.Refusal('return_budget_intent_requires_reconciliation') if budget_failure else None,return_value=grant(p)):
            return r.owned_run((p,H,h,op,self.profile),args)
    def test_unavailable_daemon_refuses_before_lease_budget_or_any_process(self):
        for action in ('probe','return'):
            with self.subTest(action=action),self.assertRaises(r.Refusal):self.run_owned(action=action,daemon_failure=True)
            self.spawn.assert_not_called();self.h.stop.assert_not_called();self.assertFalse((self.profile/'supervisor.lease').exists());self.assertFalse((self.profile/'return-return-ltc').exists())

    def test_unused_no_bid_without_abort_evidence_has_no_lease_budget_or_process(self):
        with self.assertRaises(r.Refusal):self.run_owned(action='return',unused_funds=True,abort_evidence=False)
        self.spawn.assert_not_called();self.h.stop.assert_not_called()
        self.assertFalse((self.profile/'supervisor.lease').exists());self.assertFalse((self.profile/'return-return-ltc').exists())

    def test_reviewed_unused_funds_use_existing_budget_and_uncertainty_freeze(self):
        result=self.run_owned(action='return',unused_funds=True)
        self.assertTrue(result['profileFrozen']);self.assertFalse(result['settlementVerified'])
        self.assertTrue((self.profile/'supervisor.lease').is_file());self.assertTrue((self.profile/'return-return-ltc'/'budget-receipt.json').is_file())

    def test_only_successful_zero_probe_releases_own_lease(self):
        result=self.run_owned();self.assertTrue(result['walletsZero']);self.assertFalse((self.profile/'supervisor.lease').exists());self.assertTrue(self.h.stop.called)
    def test_duplicate_or_missing_budget_grant_starts_no_wallet_or_engine(self):
        with self.assertRaises(r.Refusal):self.run_owned(action='return',budget_failure=True)
        self.assertTrue((self.profile/'supervisor.lease').is_file());self.h.stop.assert_not_called()
        self.assertFalse((self.profile/'return-return-ltc'/'budget-receipt.json').exists())

    def test_reported_submission_keeps_profile_lease_and_reservation_receipt(self):
        result=self.run_owned(action='return')
        self.assertTrue(result['profileFrozen']);self.assertFalse(result['settlementVerified'])
        self.assertTrue((self.profile/'supervisor.lease').is_file());self.assertTrue((self.profile/'return-return-ltc'/'budget-receipt.json').is_file())

    def test_cleanup_attempts_every_owner_and_retains_uncertain_lease(self):
        with self.assertRaises(r.Refusal):self.run_owned(cleanup_failure=True)
        self.assertTrue((self.profile/'supervisor.lease').is_file());self.assertGreater(self.h.stop.call_count,1)
    def test_child_refusal_retains_lease_and_preserves_safe_cause(self):
        with self.assertRaises(r.Refusal) as raised:self.run_owned(child_failure=True)
        self.assertIn('seed',str(raised.exception));self.assertTrue((self.profile/'supervisor.lease').is_file())

if __name__=='__main__':
    if '--reference' in sys.argv:
        index=sys.argv.index('--reference');reference=Path(sys.argv[index+1]).resolve();del sys.argv[index:index+2]
        import subprocess
        result=subprocess.run(['git','-C',str(reference),'rev-parse','HEAD'],capture_output=True,text=True,check=True)
        r.need(result.stdout.strip()==r.PIN,'wrong_public_reference_pin')
        result=subprocess.run(['git','-C',str(reference),'status','--porcelain'],capture_output=True,text=True,check=True)
        r.need(not result.stdout,'dirty_public_reference')
        sys.path.insert(0,str(reference))
        from basicswap.db import DBMethods
        from basicswap.interface.ltc.ltc import LTCInterface
        from basicswap.contrib.test_framework.messages import CTransaction,COutPoint,CTxIn,CTxOut,CTxInWitness
        class ReferenceParser(unittest.TestCase):
            def test_actual_dbmethods_nested_lifecycle_owner(self):
                fixture=Lifecycle();fixture.setUp()
                try:
                    result=fixture.execute(db_methods=DBMethods)
                    self.assertTrue(result['noSubmission']);self.assertIn('phase_runtime_gate',fixture.events)
                finally:fixture.doCleanups();fixture.tearDown()
            def test_actual_stock_parser_preserves_unsigned_template_and_local_txid(self):
                # Public structural placeholders only, no signing or consensus claim.
                context=types.SimpleNamespace(log=None,settings={},getChainClientSettings=lambda _: {},getBaseAltruistic=lambda:False)
                ci=LTCInterface({'rpcport':1,'rpcauth':'PUBLIC_INVALID_MARKER','blocks_confirmed':1,'conf_target':2,'use_segwit':True,'connection_type':'electrum'},'mainnet',swap_client=context)
                destination=ci.encodeSegwitAddress(bytes.fromhex('66'*20))
                unsigned=CTransaction();unsigned.nVersion=2;unsigned.vin=[CTxIn(COutPoint(int('33'*32,16),0),nSequence=0xfffffffd)];unsigned.vout=[CTxOut(95000,ci.getDestForAddress(destination))]
                raw_unsigned=unsigned.serialize();signed=CTransaction(unsigned);witness=CTxInWitness();witness.scriptWitness.stack=[b'public_invalid_signature_marker',bytes.fromhex('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798')];signed.wit.vtxinwit=[witness]
                raw_signed=signed.serialize();p=plan();p.update(recipient=destination,maxPrincipalAtomic='100000',maxSourceFeeAtomic='5000',ltcPrevouts={OUT:'100000'})
                prepared=r.validate_ltc(ci,raw_unsigned,raw_signed,{OUT:100000},p)
                expected=r.hashlib.sha256(r.hashlib.sha256(signed.serialize_without_witness()).digest()).digest()[::-1].hex()
                self.assertEqual(prepared['txid'],expected);self.assertEqual(prepared['feeAtomic'],'5000')
                with self.assertRaises(r.Refusal):r.validate_ltc(ci,raw_unsigned,raw_signed+b'\x00',{OUT:100000},p)
                with self.assertRaises(r.Refusal):r.validate_ltc(ci,raw_unsigned,raw_signed,{OUT:99999},p)
    unittest.main()
