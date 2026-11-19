"""Real private temporary journals and SQLite; no operational source or network."""
import copy
import hashlib
import importlib.util
import os
from pathlib import Path
import sqlite3
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value
f=load('unsigned_public_case_fixture',Path(__file__).with_name('test_basicswap_stock_public_case.py'))
r=load('ordinary_unsigned_retirement',ROOT/'scripts/retire-basicswap-unstarted-case.py')
m=r.m

def write(path,value):
    raw=value if isinstance(value,bytes) else m.canonical(value);path.write_bytes(raw);path.chmod(0o600)
    return {'path':str(path),'sha256':m.sha(raw)}
def node(path):return r.node(path.stat())

class Fixture:
    def __init__(self,home,reverse=True,maker_sha=None):
        self.home=home;self.now=int(time.time());(home/'Library/Application Support').mkdir(parents=True)
        self.old=f.review(home,'Maker',reverse);self.old['sources'].update(self_sha256=maker_sha or r.PUBLIC_MAKER_SHA,helper_sha256=r.LIFECYCLE_SHA,observer_sha256=r.OBSERVER_SHA)
        plan=write(home/'stock-plan.json',{'directory':str(home),'peers':{'peer-b':1}});self.old['sources']['stock_plan_path']=plan['path'];self.old['sources']['stock_plan_sha256']=plan['sha256']
        c=self.old['case'];c.update(valid_until=self.now-9000,engine_pid=111,offer_ttl_secs=600)
        c['case_id']='1'*64;c['directory']=str(home/'Library/Application Support'/('Smirk-stock-maker-'+c['case_id']))
        self.current=copy.deepcopy(self.old);n=self.current['case'];n.update(case_id='2'*64,engine_pid=222,valid_until=self.now+1800,directory=str(home/'Library/Application Support'/('Smirk-stock-maker-'+'2'*64)))
        self.profile=home/'peer-b';self.profile.mkdir(mode=0o700)
        self.original=write(home/'original.json',self.old)
        envelope={'schema':3,'kind':'ordinary-stock-operation','controller':self.original,'nativeFacts':None,'valid_until':c['valid_until']}
        self.envelope=write(home/'envelope.json',envelope)
        journal=Path(c['directory']);journal.mkdir(mode=0o700)
        binding={'schema':1,'case_sha256':m.sha(m.canonical({'case':c,'sources':self.old['sources']}))}
        body=m.offer_body(c,c['valid_until']-600)
        self.offer='05'*28
        proc=lambda pid,ppid,start:{'pid':pid,'ppid':ppid,'uid':os.getuid(),'ruid':os.getuid(),'started_seconds':start,'started_micros':1,'executable':'/public/python','executable_sha256':'a'*64}
        self.runtime={'schema':1,'kind':'ordinary-stock-runtime-owner','case_id':c['case_id'],'case_sha256':binding['case_sha256'],'engine':proc(111,110,self.now-20000),'supervisor':proc(110,2,self.now-20001),'groups':[111,112,113],'profile_node':node(self.profile),'stock_plan_sha256':self.old['sources']['stock_plan_sha256']}
        records={'binding.json':binding,'publish.intent.json':binding|{'operation':'publish','path':'/json/offers/new','body':body,'body_sha256':m.sha(m.canonical(body)),'review_sha256':self.envelope['sha256'],'state':'submission_may_occur'},'publish.receipt.json':binding|{'operation':'publish','offer_id':self.offer,'state':'unverified_stock_acknowledgement'},'runtime-owner.json':self.runtime}
        self.refs={'controller':self.original,'envelope':self.envelope,'journal_node':node(journal),'files':{name:write(journal/name,value)['sha256'] for name,value in records.items()}}
        self.owner=SimpleNamespace(engine=proc(222,220,self.now-100),supervisor=proc(220,2,self.now-101),profile=str(self.profile),check=lambda:None)
        db=self.profile/'db.sqlite';con=sqlite3.connect(db)
        con.executescript('CREATE TABLE kv_int(key TEXT,value INTEGER);CREATE TABLE offers(offer_id BLOB,coin_from INTEGER,coin_to INTEGER,amount_from INTEGER,amount_to INTEGER,min_bid_amount INTEGER,time_valid INTEGER,lock_type INTEGER,lock_value INTEGER,swap_type INTEGER,addr_from TEXT,addr_to TEXT,created_at INTEGER,expire_at INTEGER,was_sent INTEGER,bid_reversed INTEGER,auto_accept_type INTEGER,message_nets TEXT,amount_negotiable INTEGER,rate_negotiable INTEGER);CREATE TABLE xmr_offers(offer_id BLOB,a_fee_rate INTEGER,b_fee_rate INTEGER,lock_time_1 INTEGER,lock_time_2 INTEGER);CREATE TABLE bids(bid_id BLOB,offer_id BLOB);CREATE TABLE xmr_swaps(bid_id BLOB);CREATE TABLE sentoffers(offer_id BLOB);')
        for table in ('actions','transactions','prefunded_transactions','wallet_locked_utxos','wallet_pending_txs','automationlinks'):con.execute('CREATE TABLE '+table+'(id INTEGER)')
        con.executemany('INSERT INTO kv_int VALUES (?,?)',[('db_version',40),('db_data_version',10)])
        source,target,source_id,target_id,_,_,_,_,rev=m.public_mapping(c)
        row=(bytes.fromhex(self.offer),source_id,target_id,int(c[source+'_atoms']),int(c[target+'_atoms']),int(c[source+'_atoms']),600,2,c['lock_secs'],5,c['local_messaging_address'],c['peer_messaging_address'],self.now-10000,self.now-9400,1,int(rev),0,'nostr',0,0)
        con.execute('INSERT INTO offers VALUES ('+','.join('?' for _ in row)+')',row)
        seq=((c['lock_secs']+511)//512)|(1<<22)
        con.execute('INSERT INTO xmr_offers VALUES (?,?,?,?,?)',(bytes.fromhex(self.offer),int(c[source+'_fee_rate']),int(c[target+'_fee_rate']),seq,seq));con.execute('INSERT INTO sentoffers VALUES (?)',(bytes.fromhex(self.offer),));con.commit();con.close();db.chmod(0o600)
    def inputs(self):
        with patch.object(r,'require_writer_absent'),patch.object(r,'_group_absent'):
            return r.public_unsigned_inputs([self.refs],self.current,self.home)
    def check(self):return r.public_unsigned_database(self.profile,self.inputs(),self.current,self.owner)
    def sql(self,sql,args=()):
        con=sqlite3.connect(self.profile/'db.sqlite');con.execute(sql,args);con.commit();con.close()

class UnsignedTests(unittest.TestCase):
    def setUp(self):self.temp=tempfile.TemporaryDirectory(prefix='stock-unsigned-');self.home=Path(self.temp.name).resolve();self.f=Fixture(self.home)
    def tearDown(self):self.temp.cleanup()
    def test_prior_public_maker_retained_schema4_remains_readable(self):
        with tempfile.TemporaryDirectory() as directory:
            sample=Fixture(Path(directory).resolve(),maker_sha=r.PRIOR_PUBLIC_MAKER_SHA)
            original=Path(sample.original['path']).read_bytes()
            self.assertEqual(sample.inputs()[0]['offer_id'],sample.offer)
            self.assertEqual(Path(sample.original['path']).read_bytes(),original)
    def test_previous_public_generation_remains_readonly_not_executable_support(self):
        with tempfile.TemporaryDirectory() as directory:
            sample=Fixture(Path(directory).resolve(),maker_sha=r.PREVIOUS_PUBLIC_MAKER_SHA)
            original=Path(sample.original['path']).read_bytes()
            self.assertEqual(sample.inputs()[0]['offer_id'],sample.offer)
            self.assertEqual(Path(sample.original['path']).read_bytes(),original)
        with patch.object(r,'sha',return_value=r.PREVIOUS_PUBLIC_MAKER_SHA):
            with self.assertRaisesRegex(r.Refusal,'ordinary_retirement_support_required'):
                r._public_support()
    def test_pair_expansion_remains_closed_before_retained_files_or_database(self):
        self.f.current['case']['pairId']='btc-xmr'
        with patch.object(r,'referenced',side_effect=AssertionError('retained files opened')):
            with self.assertRaises(r.Refusal):self.f.inputs()
    def test_prior_public_maker_never_becomes_current_executable_support(self):
        with patch.object(r,'sha',return_value=r.PRIOR_PUBLIC_MAKER_SHA):
            with self.assertRaisesRegex(r.Refusal,'ordinary_retirement_support_required'):
                r._public_support()
    def test_expired_unaccepted_publication_has_exact_history_in_both_directions(self):
        before={p.name:p.read_bytes() for p in Path(self.f.old['case']['directory']).iterdir()};db=(self.f.profile/'db.sqlite').read_bytes()
        facts=self.f.check();self.assertEqual(facts['retired_case_ids'],[self.f.old['case']['case_id']]);self.assertEqual(facts['retired_offer_ids'],[self.f.offer]);self.assertEqual((self.f.profile/'db.sqlite').read_bytes(),db);self.assertEqual({p.name:p.read_bytes() for p in Path(self.f.old['case']['directory']).iterdir()},before)
        with tempfile.TemporaryDirectory() as other:
            self.assertEqual(len(Fixture(Path(other).resolve(),False).check()['retired_case_ids']),1)
    def test_old_engine_supervisor_and_every_owned_group_must_be_gone(self):
        for failing in ('require_writer_absent','_group_absent'):
            with patch.object(r,'require_writer_absent'),patch.object(r,'_group_absent'),patch.object(r,failing,side_effect=r.Refusal('retirement_unknown')):
                with self.assertRaises(r.Refusal):r.public_unsigned_inputs([self.f.refs],self.f.current,self.home)
    def test_successor_that_overlapped_expiry_cannot_clear_inflight_work(self):
        for key in ('engine','supervisor'):
            saved=self.f.owner.__dict__[key]['started_seconds'];self.f.owner.__dict__[key]['started_seconds']=self.f.now-9000
            with self.assertRaises(r.Refusal):self.f.check()
            self.f.owner.__dict__[key]['started_seconds']=saved
    def test_any_bid_action_signed_pending_or_transaction_history_refuses(self):
        for table in ('actions','transactions','prefunded_transactions','wallet_locked_utxos','wallet_pending_txs','automationlinks'):
            self.f.sql('INSERT INTO '+table+' VALUES (1)')
            with self.assertRaises(r.Refusal):self.f.check()
            self.f.sql('DELETE FROM '+table)
        self.f.sql('INSERT INTO bids VALUES (?,?)',(bytes.fromhex('06'*28),bytes.fromhex(self.f.offer)))
        with self.assertRaises(r.Refusal):self.f.check()
    def test_accept_take_unknown_intent_or_live_author_lease_never_clear(self):
        for name in ('accept.intent.json','take.intent.json','author.lease'):
            path=Path(self.f.old['case']['directory'])/name;write(path,{'public':True})
            with self.assertRaises(r.Refusal):self.f.inputs()
            path.unlink()
    def test_changed_wallet_profile_bytes_unknown_row_or_automation_refuses(self):
        original=self.f.current['case']['ltc_address_sha256'];self.f.current['case']['ltc_address_sha256']='f'*64
        with self.assertRaises(r.Refusal):self.f.inputs()
        self.f.current['case']['ltc_address_sha256']=original
        self.f.sql('UPDATE offers SET auto_accept_type=1')
        with self.assertRaises(r.Refusal):self.f.check()
        self.f.sql('UPDATE offers SET auto_accept_type=0');self.f.sql('INSERT INTO sentoffers VALUES (?)',(bytes.fromhex('07'*28),))
        with self.assertRaises(r.Refusal):self.f.check()
    def test_current_exact_offer_bid_does_not_authorize_any_old_bid(self):
        current=bytes.fromhex('07'*28);old=bytes.fromhex(self.f.offer);bid=bytes.fromhex('08'*28)
        self.f.current['action']={'operation':'accept','offer_id':current.hex(),'bid_id':bid.hex()}
        self.f.sql('INSERT INTO offers SELECT ?,coin_from,coin_to,amount_from,amount_to,min_bid_amount,time_valid,lock_type,lock_value,swap_type,addr_from,addr_to,created_at,expire_at,was_sent,bid_reversed,auto_accept_type,message_nets,amount_negotiable,rate_negotiable FROM offers',(current,))
        self.f.sql('INSERT INTO xmr_offers SELECT ?,a_fee_rate,b_fee_rate,lock_time_1,lock_time_2 FROM xmr_offers',(current,));self.f.sql('INSERT INTO sentoffers VALUES (?)',(current,));self.f.sql('INSERT INTO bids VALUES (?,?)',(bid,current))
        self.f.check();self.f.sql('UPDATE bids SET offer_id=?',(old,))
        with self.assertRaises(r.Refusal):self.f.check()

    def test_actual_public_take_journal_reopens_only_parent_admitted_unsigned_state(self):
        t=f.t;review=copy.deepcopy(self.f.current);review['case']['stock_side']='Taker'
        target=self.home/'Library/Application Support'/('Smirk-stock-taker-'+review['case']['case_id'])
        channel=SimpleNamespace(check=lambda:None,pre_intent_resume=None)
        journal=t.PublicTakeJournal(review,'a'*64,self.home,channel,[]);journal.close()
        before=(target/'binding.json').read_bytes()
        with self.assertRaises(t.Refusal):t.PublicTakeJournal(review,'a'*64,self.home,channel,[])
        channel.pre_intent_resume='b'*64
        journal=t.PublicTakeJournal(review,'a'*64,self.home,channel,[]);journal.close()
        self.assertEqual((target/'binding.json').read_bytes(),before)
        write(target/'take.intent.json',{'state':'submission_may_occur'})
        with self.assertRaises(t.Refusal):t.PublicTakeJournal(review,'a'*64,self.home,channel,[])
        self.assertFalse((target/'author.lease').exists())

    def test_actual_child_creates_one_checked_proof_before_go_and_refuses_unresolved_history(self):
        t=f.t;maker=t.m
        for bad in (False,True):
            with tempfile.TemporaryDirectory(prefix='unsigned-child-') as temp:
                x=Fixture(Path(temp).resolve());home=x.home;current=x.current;case=current['case'];posts=[];frames=[]
                review_ref=write(home/'current.json',current)
                source=ROOT/'scripts/retire-basicswap-unstarted-case.py'
                plan={'schema':3,'kind':'ordinary-stock-operation','controller':review_ref,'nativeFacts':None,'valid_until':case['valid_until'],'retired':{'source':{'path':str(source),'sha256':hashlib.sha256(source.read_bytes()).hexdigest()},'prior':[x.refs]}}
                plan_ref=write(home/'operation.json',plan)
                if bad:x.sql('INSERT INTO actions VALUES (1)')
                class Channel(t.OwnedStockChannel):
                    def __init__(self,path,digest,case_id,operation=None):self.phase='ready';self.review_digest=digest;self.case32=case_id;self.operation=operation;self.observe_bid=False
                    def check(self):maker.need(self.phase!='closed','fixed_parent_revoked')
                    def send(self,frame):frames.append(frame)
                    def receive(self,phase,digest):
                        assert phase=='go' and len(frames)==1 and frames[0].get('custodyDigest32')
                    def close(self):self.phase='closed'
                def request(method,path,body=None):
                    if path=='/json':return {'network':'mainnet','num_swapping':0,'num_sent_bids':0,'num_sent_active_bids':0,'num_watched_outputs':0,'num_sent_offers':1,'num_sent_active_offers':0,'num_recv_bids':0,'num_recv_active_bids':0,'num_available_bids':0}
                    if path=='/json/updatestatus':return {'current_version':'0.19.0'}
                    if method=='POST':posts.append(body);return {'offer_id':'07'*28}
                    row=f.offer(case,True);row[0].update(offer_id='07'*28,created_at=int(time.time()),expire_at=int(time.time())+600);return row
                before={p.name:p.read_bytes() for p in Path(x.old['case']['directory']).iterdir()}
                with patch.object(t,'public_owned_context',return_value=current),patch.object(t,'public_custody_support',return_value=r),patch.object(t,'OwnedStockChannel',Channel),patch.object(t.pwd,'getpwuid',return_value=SimpleNamespace(pw_dir=str(home))),patch.object(maker,'_prepare_runtime',return_value=(x.owner,request,None,maker.Deadline(case['valid_until']),None,None,[])),patch.object(maker,'check_network_wallets'),patch.object(r,'_owned_groups',return_value=[222,223,224]),patch.object(r,'require_writer_absent'),patch.object(r,'_group_absent'):
                    if bad:
                        with self.assertRaises(t.OwnedStockRetirement):t.run_owned_public_child(Path(plan_ref['path']),plan_ref['sha256'],plan)
                        self.assertEqual(posts,[]);self.assertFalse(any(row['phase']=='pre-post' for row in frames))
                    else:
                        with patch.object(maker,'_prepare_runtime',side_effect=maker.Refusal('public_runtime_temporarily_unavailable')):
                            with self.assertRaises(t.OwnedStockRetirement) as stopped:t.run_owned_public_child(Path(plan_ref['path']),plan_ref['sha256'],plan)
                            self.assertFalse(stopped.exception.cleanup)
                        self.assertEqual(posts,[]);self.assertFalse((Path(case['directory'])/'author.lease').exists());self.assertFalse((Path(case['directory'])/'publish.intent.json').exists())
                        frames.clear()
                        # The actual parent lifecycle test separately proves the durable
                        # joined-child admission required before this second invocation.
                        try:t.run_owned_public_child(Path(plan_ref['path']),plan_ref['sha256'],plan)
                        except t.OwnedStockRetirement as error:raise error.primary
                        proof=Path(case['directory'])/'publish.custody.json';self.assertEqual(len(posts),1);self.assertEqual(maker.sha(proof.read_bytes()),frames[0]['custodyDigest32']);self.assertFalse(maker.decode(proof.read_bytes())['reservations_released'])
                        with self.assertRaises(t.OwnedStockRetirement):t.run_owned_public_child(Path(plan_ref['path']),plan_ref['sha256'],plan)
                        self.assertEqual(len(posts),1)
                self.assertEqual({p.name:p.read_bytes() for p in Path(x.old['case']['directory']).iterdir()},before)

    @unittest.skipUnless(__import__('sys').platform=='darwin','Owning libproc ABI is macOS-only')
    def test_actual_three_disposable_child_groups_use_libproc_count(self):
        import subprocess,signal
        children=[]
        try:
            for _ in range(3):children.append(subprocess.Popen(['/bin/sleep','20'],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True))
            self.assertEqual(r._owned_groups(os.getpid()),sorted(child.pid for child in children))
        finally:
            for child in children:
                try:os.killpg(child.pid,signal.SIGKILL)
                except ProcessLookupError:pass
            for child in children:child.wait(timeout=2)

    def test_retirement_module_executes_exact_hash_checked_bytes_not_reopened_path(self):
        t=f.t;source=b"class Refusal(Exception): pass\nMARKER='reviewed'\ndef _public_support(): return None\n"
        path=ROOT/'scripts/retire-basicswap-unstarted-case.py';plan={'retired':{'source':{'path':str(path),'sha256':hashlib.sha256(source).hexdigest()},'prior':[]}}
        with patch.object(t.m,'read_bytes',side_effect=[source,b"raise RuntimeError('replaced')"]) as reads,patch.object(t.m,'load_module',side_effect=AssertionError('Path reopened')):
            module=t.public_custody_support(plan)
            self.assertEqual(module.MARKER,'reviewed');self.assertEqual(reads.call_count,1)

if __name__=='__main__':unittest.main()
