#!/usr/bin/env python3
"""Disposable public databases and inert transports; no owner state is read."""
import copy
import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.dont_write_bytecode=True
SOURCE=Path(__file__).resolve().parents[1]/'observe-basicswap-quiet-inventory.py'
REFERENCE=None
if '--reference' in sys.argv:
    n=sys.argv.index('--reference')
    if n+1==len(sys.argv):raise SystemExit('explicit pinned reference required')
    REFERENCE=Path(sys.argv[n+1]).resolve();del sys.argv[n:n+2]

def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);obj=importlib.util.module_from_spec(spec);spec.loader.exec_module(obj);return obj

q=load('quiet_inventory',SOURCE)
history=q.source(SOURCE.with_name('verify-basicswap-case-history.py'),q.HISTORY_SHA,'quiet_test_actual_history')
f=load('quiet_event_fixtures',SOURCE.parent/'tests/test_basicswap_offer_inventory.py')
CANARY='PRIVATE_QUIET_INVENTORY_CANARY'

class QuietTests(unittest.TestCase):
    def setUp(self):
        self.fx=f.OfferEventTests('test_project_actual_current_offer_and_pending_ids_only');self.fx.setUp()
        self.addCleanup(self.fx.doCleanups)
        self.home,self.now=self.fx.home,self.fx.now
        old=self.fx.b
        rows={peer:self.fx.fx.rows(peer) for peer in q.PEERS}
        self.b=SimpleNamespace(archive=old.archive,original=old.original,review=old.review,
            current_peers=old.review['peers'],rows=rows,stock_directory=old.stock_directory,
            refs={'completed':self.fx.fx.refs,'retired_unbid':{'public':'retained'},'epoch':{'public':'verified'}},
            profile=copy.deepcopy(old.profile),retirement={'successor':{'case_id':'c'*64}})
        self.b.profile['mandate'].update(ltc_atoms=101000,lock_secs=7680)
        self.b.profile['walletFingerprint']='a'*64
        self.b.successor=copy.deepcopy(self.fx.fx.successor)
        self.b.profile['exposure']={'ltc':'200000','wow':'200000000000'}
        self.b.original['case']['peer_messaging_address']=self.b.profile['admission']['local_messaging_address']
        self.b.original['case']['local_messaging_address']=self.b.profile['mandate']['peer_messaging_address']
        self.b.successor['profile']=self.fx.write(self.home/'quiet-enrolled-profile.json',self.b.profile)
        self.b.successor['enrollment_intent']=self.fx.write(self.home/'quiet-enrollment-intent.json',
            {'caseId':self.b.successor['case_id'],'reviewId':self.b.successor['review_id'],
             'profileSha256':self.b.successor['profile']['sha256'],'admittedAt':self.now+2})
        mandate=self.b.profile['mandate']
        self.proposal={'case_id':f.f.CASE,'native_peer':'peer-a','side':'Maker','direction':'LtcForWow',
            'ltc_atoms':101000,'wow_atoms':mandate['wow_atoms'],'fee_allowances':{'ltc':5000,'wow':10000000000},
            'exposure':{'ltc':200000,'wow':200000000000},'selected_fee_rates':mandate['selected_fee_rates'],
            'fee_rate_limits':{'ltc':mandate['max_ltc_fee_rate'],'wow':mandate['max_wow_fee_rate']},
            'backend_base_url':mandate['backend_base_url'],'wallet_fingerprint':self.b.profile['walletFingerprint'],
            'local_messaging_address':self.b.profile['admission']['local_messaging_address'],
            'peer_messaging_address':mandate['peer_messaging_address'],'offer_ttl_secs':mandate['offer_ttl_secs'],'lock_secs':7680}
        self.review={'schema':1,'operation':'observe_quiet_history_inventory','self_sha256':q.sha(SOURCE.read_bytes()),
            'history':self.b.refs,'proposal':self.proposal,'reviewed_at':self.now-1,'valid_until':self.now+3600,
            'identities':self.fx.review['identities'],'policy':self.fx.review['policy'],
            'operator':dict.fromkeys(('exclusive_maintenance','no_native_authoring','known_inventory_scope_only'),True),
            'campaign_snapshot':self.fx.review['campaign_snapshot']}
        self.context=self.fx.context|{'baseline':self.b,'case':{'case_id':f.f.CASE,'ltc_atoms':'101000','wow_atoms':str(mandate['wow_atoms'])},'review':self.review}
        def check(ctx,peer,value):
            # Invoke the actual pinned accumulated-history predicate. The
            # fixture builds only its public DTO, never closure or process state.
            actual=history.Context(ctx.archive,ctx.original,ctx.review,ctx.current_peers,ctx.current_peers,
                {p:ctx.current_peers[p]['profile_node'] for p in q.PEERS},{},ctx.rows,ctx.stock_directory,ctx.refs,
                ctx.retirement,{},None)
            return history.check_quiet_rows(actual,peer,value)
        self.h=SimpleNamespace(Refusal=history.Refusal,public_cause=history.public_cause,load_quiet_history=lambda refs,home:self.b,
            check_quiet_rows=check,support=f.f.h.support,require_quiet_authors=lambda ctx:None)
        self.enterContext(patch.object(q,'h',self.h));self.enterContext(patch.object(q,'history',return_value=self.h))
        self.ref=self.fx.write(self.home/'quiet-review.json',self.review)

    def connection(self,peer='peer-a',actual=False):return self.fx.connection(peer,actual)

    def checked(self,review=None,baseline=None):
        with patch.object(q,'require_unenrolled'),patch.object(q.i,'read_ref',side_effect=lambda ref:self.context['plan']),patch.object(q.i,'campaign_projection',return_value=self.context['campaign']):
            return q.validate(review or self.review,self.home,self.now,baseline=baseline or self.b)

    def test_proposal_is_exact_and_has_no_native_authority(self):
        self.checked()
        for change in (lambda r:r['proposal'].update(ltc_atoms=100000),lambda r:r['proposal'].update(review_id='f'*64),
                       lambda r:r['operator'].update(no_native_authoring=False),
                       lambda r:r['history'].update(epoch=None),
                       lambda r:r['proposal'].update(case_id='c'*64),
                       lambda r:r['proposal']['selected_fee_rates'].update(ltc=1000000),
                       lambda r:r['proposal']['fee_allowances'].update(ltc=200000)):
            bad=copy.deepcopy(self.review);change(bad)
            with self.assertRaises(q.m.Refusal):self.checked(bad)

    def test_public_projection_preserves_history_pending_ids_and_private_denial(self):
        for peer in q.PEERS:
            c=self.connection(peer)
            try:
                out=q.project_database(c,self.context,self.review,peer,self.now)
                self.assertEqual(out['pending'],[('a'*64,0)])
                self.assertNotIn(f.CANARY,repr(out))
                with self.assertRaises(sqlite3.DatabaseError):c.execute('SELECT private_secret FROM wallet_addresses')
                with self.assertRaises(sqlite3.DatabaseError):c.execute('DELETE FROM offers')
            finally:c.close()

    def test_additional_or_changed_history_refuses(self):
        for query,args in [('UPDATE bids SET state=5',()),('UPDATE offers SET offer_id=? WHERE offer_id=?',('f'*56,f.f.OFFER)),('INSERT INTO actions DEFAULT VALUES',())]:
            c=self.connection();c.execute(query,args)
            try:
                with self.assertRaises(Exception):q.project_database(c,self.context,self.review,'peer-a',self.now)
            finally:c.close()

    def summary(self,peer):
        rows=self.b.rows[peer]
        return {'network':'mainnet',**dict.fromkeys(q.i.QUIET,0),'num_sent_offers':len(rows['sentoffers']),
            'num_sent_bids':sum(r['was_sent']==1 for r in rows['bids']),'num_recv_bids':sum(r['was_received']==1 for r in rows['bids'])}

    def test_summary_includes_all_history_but_no_active_work(self):
        for peer in q.PEERS:
            value=self.summary(peer);q.summary(value,self.context,peer)
            for key in (*q.i.QUIET,'num_sent_offers'):
                with self.assertRaises(q.m.Refusal):q.summary(value|{key:value[key]+1},self.context,peer)

    def collect(self,fail=False):
        snapshots={}
        for peer in q.PEERS:
            c=self.connection(peer);snapshots[peer]=q.project_database(c,self.context,self.review,peer,self.now);c.close()
        slot=q.Slot(self.home,self.proposal['case_id'],self.ref['sha256']);self.addCleanup(slot.close)
        calls=[]
        def request(peer,path):
            calls.append((peer,path))
            if path=='/json':return self.summary(peer)
            self.assertTrue((slot.path/(peer+'.intent.json')).exists())
            if fail:raise TimeoutError(CANARY)
            return {'main_address':self.fx.mains[peer],'deposit_address':self.fx.deposits[peer],
                'balance':'0.9955228','unconfirmed':'0','expected_seed':True,'locked':False,'connection_type':'rpc',
                'wallet_blocks':500,'blocks':500,'known_block_count':500}
        class Client:
            def __init__(self,*args):pass
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def request(self,*args):raise AssertionError('network not permitted')
        def run():
            with patch.object(q.i,'ltc_projection',return_value={'known_locally_unreserved_confirmed_atoms':None,'financial_authority':False,'complete_wallet_inventory':False}):
                return q.collect(self.context,self.review,{p:SimpleNamespace(check=lambda:None) for p in q.PEERS},
                    {p:lambda path,peer=p:request(peer,path) for p in q.PEERS},slot,SimpleNamespace(),lambda:None,
                    lambda context,review,peer,budget:snapshots[peer],Client)
        return run,slot,calls

    def real_transport_collection(self, bad_id=False):
        snapshots={}
        for peer in q.PEERS:
            c=self.connection(peer);snapshots[peer]=q.project_database(c,self.context,self.review,peer,self.now);c.close()
        slot=q.Slot(self.home,self.proposal['case_id'],self.ref['sha256']);self.addCleanup(slot.close)
        streams,calls=[],[]
        certificate=b'public-inert-transport-certificate'
        self.context['plan']['electrum'].update(host='test.invalid',port=50002,certificate_sha256=q.sha(certificate))
        header={'height':110,'hex':'00'*80}
        class Stream:
            def __init__(self):self.incoming=bytearray();self.outgoing=bytearray();self.methods=[];self.closed=False
            def send(self,data):
                self.outgoing.extend(data)
                while b'\n' in self.outgoing:
                    line,_,tail=self.outgoing.partition(b'\n');self.outgoing=bytearray(tail);request=json.loads(line)
                    method=request['method'];self.methods.append(method)
                    result=header if method=='blockchain.headers.subscribe' else {'confirmed':0,'unconfirmed':0} if method=='blockchain.scripthash.get_balance' else []
                    notice={'jsonrpc':'2.0','method':'blockchain.headers.subscribe','params':[header]}
                    response={'jsonrpc':'2.0','id':request['id']+(1 if bad_id else 0),'result':result}
                    self.incoming.extend(q.canonical(notice)+b'\n'+q.canonical(response)+b'\n')
                return len(data)
            def recv(self,n):data=bytes(self.incoming[:n]);del self.incoming[:n];return data
            def settimeout(self,_):pass
            def getpeercert(self,binary_form):return certificate
            def close(self):self.closed=True
        def connect(*args,**kwargs):
            stream=Stream();streams.append(stream);return stream
        def request(peer,path):
            calls.append((peer,path))
            if path=='/json':return self.summary(peer)
            self.assertTrue((slot.path/(peer+'.intent.json')).exists())
            return {'main_address':self.fx.mains[peer],'deposit_address':self.fx.deposits[peer],
                'balance':'0.9955228','unconfirmed':'0','expected_seed':True,'locked':False,'connection_type':'rpc',
                'wallet_blocks':500,'blocks':500,'known_block_count':500}
        def run():
            tls=SimpleNamespace(wrap_socket=lambda stream,server_hostname:stream)
            with patch.object(q.electrum.socket,'create_connection',side_effect=connect),patch.object(q.electrum.ssl,'create_default_context',return_value=tls):
                return q.collect(self.context,self.review,{p:SimpleNamespace(check=lambda:None) for p in q.PEERS},
                    {p:lambda path,peer=p:request(peer,path) for p in q.PEERS},slot,q.i.Budget(),lambda:None,
                    lambda context,review,peer,budget:snapshots[peer])
        return run,slot,calls,streams

    def test_real_default_transport_demultiplexes_before_maintenance(self):
        run,slot,calls,streams=self.real_transport_collection();result=run()
        self.assertTrue((slot.path/'completion.json').exists())
        self.assertEqual([peer for peer,path in calls if path=='/json/wallets/WOW'],list(q.PEERS))
        self.assertTrue(all(stream.closed and 'blockchain.scripthash.get_balance' in stream.methods for stream in streams))
        self.assertEqual({(row['peer'],row['asset']) for row in result['observations']},{(p,a) for p in q.PEERS for a in q.ASSETS})
        self.assertFalse(result['financial_authority'])

    def test_real_default_transport_failure_keeps_premaintenance_intent(self):
        run,slot,calls,streams=self.real_transport_collection(bad_id=True)
        with self.assertRaises(q.electrum.Refusal) as caught:run()
        self.assertNotEqual(q.public_cause(caught.exception),'offer_inventory_guard_refused')
        self.assertEqual({p.name for p in slot.path.iterdir()},{'intent.json'})
        self.assertFalse(any(path=='/json/wallets/WOW' for _,path in calls))
        self.assertTrue(all(stream.closed for stream in streams))
        with self.assertRaises(q.m.Refusal):run()

    def test_once_slot_and_actual_null_native_ids(self):
        run,slot,calls=self.collect();result=run()
        self.assertFalse(result['financial_authority']);self.assertFalse(result['successor_authorized'])
        for row in result['observations']:
            self.assertTrue(all(row[k] is None for k in ('review_id','offer_id','bid_id')))
            if row['asset']=='LTC':self.assertIsNone(row['known_locally_unreserved_confirmed_atoms']);self.assertEqual(row['pending_transactions'],[{'txid':'a'*64,'confirmed_at':0}])
        self.assertEqual([p for p,path in calls if path=='/json/wallets/WOW'],list(q.PEERS))
        with self.assertRaises(q.m.Refusal):q.Slot(self.home,self.proposal['case_id'],self.ref['sha256']).unused()
        self.assertNotEqual(slot.path,q.event_path(self.home,self.proposal['case_id'],'f'*64))

    def test_uncertain_maintenance_retains_intents_without_completion(self):
        run,slot,_=self.collect(fail=True)
        with self.assertRaises(TimeoutError):run()
        self.assertTrue((slot.path/'intent.json').exists());self.assertTrue((slot.path/'peer-a.intent.json').exists())
        self.assertFalse((slot.path/'completion.json').exists())

    def test_binding_compares_all_proposed_financial_and_identity_fields(self):
        take={'successor':self.b.successor,'budget':{'ltc_fee_reserve_atoms':'5000','wow_fee_reserve_atoms':'10000000000'}}
        q.bind_proposal(self.proposal,take,self.b)
        for key in self.proposal:
            bad=copy.deepcopy(self.proposal)
            value=bad[key]
            if type(value) is int:bad[key]=value+1
            elif type(value) is str:bad[key]=value+'x'
            else:bad[key]=dict(value);bad[key][next(iter(value))]+=1
            with self.assertRaises(q.m.Refusal):q.bind_proposal(bad,take,self.b)

    def test_historical_completion_does_not_need_absent_native_author_again(self):
        run,slot,_=self.collect();run()
        refs={'source':{'path':str(SOURCE),'sha256':q.sha(SOURCE.read_bytes())},'review':self.ref,
            'intent':self.fx.fx.ref(slot.path/'intent.json'),'completion':self.fx.fx.ref(slot.path/'completion.json')}
        take={'history':self.review['history'],'completed':self.review['history']['completed'],
            'successor':self.b.successor,'budget':{'ltc_fee_reserve_atoms':'5000','wow_fee_reserve_atoms':'10000000000'}}
        with patch.object(q,'validate',return_value=self.context),patch.object(self.h,'require_quiet_authors',side_effect=AssertionError('retained read cannot require no current author')):
            output=q.retained(refs,take,self.b,self.home,self.now+4000)
            self.assertTrue(all(output[3][key] is None for key in ('review_id','offer_id','bid_id')))
            changed=copy.deepcopy(take);changed['history']['epoch']={'public':'different epoch'}
            with self.assertRaises(q.m.Refusal):q.retained(refs,changed,self.b,self.home,self.now+4000)
            changed=copy.deepcopy(take);changed['budget']['ltc_fee_reserve_atoms']='5001'
            with self.assertRaises(q.m.Refusal):q.retained(refs,changed,self.b,self.home,self.now+4000)
            result=json.loads((slot.path/'completion.json').read_bytes());result['affordability_verified']=True
            refs['completion']=self.fx.write(slot.path/'completion.json',result)
            with self.assertRaises(q.m.Refusal):q.retained(refs,take,self.b,self.home,self.now+4000)

    def test_consumer_compares_current_epoch_and_proposal_then_original_times(self):
        run,slot,_=self.collect();result=run()
        for row in result['observations']:
            if row['asset']=='LTC':
                amount='109838' if row['peer']=='peer-a' else '89750'
                row.update(source_kind='derived_public_sql_and_pinned_electrum',
                    deposit={'source_kind':'derived_wallet_address_external_index_zero','coin_type':3,
                    'derivation_index':0,'is_internal':False,'address_sha256':self.context['peers'][row['peer']]['ltc_address_sha256']},
                    confirmed_atoms=amount,unconfirmed_delta_atoms='0',locally_reserved_atoms='0',unresolved_local_reservation_count=0,
                    pending_local_transaction_count=0,known_locally_unreserved_confirmed_atoms=amount,utxos=[],pending_transactions=[])
        refs={'source':{'path':str(SOURCE),'sha256':q.sha(SOURCE.read_bytes())},'review':self.ref,
              'intent':self.fx.fx.ref(slot.path/'intent.json'),'completion':self.fx.write(slot.path/'completion.json',result),'max_age_seconds':600}
        take={'history':self.review['history'],'completed':self.review['history']['completed'],'inventory':refs,
              'successor':self.b.successor,'budget':{'ltc_fee_reserve_atoms':'5000','wow_fee_reserve_atoms':'10000000000'}}
        t=f.tf.t
        with patch.object(t,'QUIET_SHA',q.sha(SOURCE.read_bytes())),patch.object(t,'quiet_module',return_value=q),patch.object(q,'validate',return_value=self.context):
            admitted=t.inventory_check(take,self.b,self.home,now=self.now+3)
            self.assertEqual(admitted['observed_totals']['ltc'],199588);self.assertFalse(admitted['financial_authority'])
            with self.assertRaises(t.Refusal):t.inventory_check(take,self.b,self.home,now=time.time()+601)
            # The immutable historical process view must not substitute for the
            # separately reviewed new epoch's public profile identity.
            current=copy.deepcopy(self.b.current_peers);current['peer-a']['profile_node']={'device':'1','inode':'2'}
            with patch.object(self.b,'current_peers',current),self.assertRaises(t.Refusal):t.inventory_check(take,self.b,self.home,now=self.now+3)
            changed=copy.deepcopy(take);changed['budget']['wow_fee_reserve_atoms']='10000000001'
            with self.assertRaises(t.Refusal):t.inventory_check(changed,self.b,self.home,now=self.now+3)

    def test_consumer_epoch_is_explicit_and_old_event_cannot_substitute(self):
        t=f.tf.t;review,_=f.tf.fixture();review['history']=self.review['history']
        review['completed']=self.review['history']['completed']
        with patch.object(t,'QUIET_SHA',q.sha(SOURCE.read_bytes())):
            for digest in (t.INVENTORY_SHA,t.EVENT_SHA):
                review['inventory']['source']={'path':'/public/old','sha256':digest}
                with self.assertRaises(t.Refusal):t.validate(review)
            review['inventory']['source']={'path':str(SOURCE),'sha256':t.QUIET_SHA}
            t.validate(review)
            del review['history']
            with self.assertRaises(t.Refusal):t.validate(review)

    def test_taker_readiness_uses_new_epoch_without_rewriting_historical_peers(self):
        t=f.tf.t;review,base=f.tf.fixture();old=copy.deepcopy(base.review['peers'])
        base.current_peers=copy.deepcopy(old)
        for peer in q.PEERS:
            base.current_peers[peer]['engine']['pid']+=100
            base.current_peers[peer]['supervisor']['pid']+=100
        owners={p:SimpleNamespace(**base.current_peers[p],check=lambda:None) for p in q.PEERS}
        counts={'num_sent_offers':3,'num_sent_bids':1,'num_recv_bids':1}
        projected={'enabled':True,'active':True,'key_pending_restart':False,'restart_required':False,
                   'relays_receiving':1,'relays':[{'connected':True,'receiving':True}]}
        called=[]
        h=SimpleNamespace(snapshot=lambda _,p:called.append(p) or {},check_delta=lambda *args:{'historical_counts':counts.copy()})
        def request(peer,method,path):
            if path=='/json':return dict(counts,network='mainnet',num_sent_offers=counts['num_sent_offers']+int(peer=='peer-a'),
                num_network_offers=1,num_sent_active_offers=int(peer=='peer-a'),num_swapping=0,num_watched_outputs=0,
                num_sent_active_bids=0,num_recv_active_bids=0,num_available_bids=0)
            if path=='/json/updatestatus':return {'current_version':'0.19.0'}
            if path=='/json/networks':return [{'type':'nostr'}]
            raise AssertionError('wallet endpoint forbidden')
        requests={p:lambda method,path,peer=p:request(peer,method,path) for p in q.PEERS}
        invoke=lambda:t.readiness(review,base,h,owners,requests,SimpleNamespace(project_networks=lambda *args:projected),
                                  {'relays':[]},'new_offer_only',review['context'])
        invoke();self.assertEqual(called,list(q.PEERS));self.assertEqual(base.review['peers'],old)
        owners['peer-a'].engine=old['peer-a']['engine'];called.clear()
        with self.assertRaises(t.Refusal):invoke()
        self.assertEqual(called,[])

    def test_existing_native_root_denies_producer_before_slot_or_runtime(self):
        self.assertTrue(q.r.root_path(self.home).exists())
        with patch.object(q,'history',side_effect=AssertionError('cheap guard first')),self.assertRaises(q.m.Refusal):
            q.validate(self.review,self.home,self.now)
        with patch.object(q.sys,'platform','darwin'),patch.object(q.resource,'getrlimit',return_value=(0,0)), \
             patch.object(q.i,'prepare_runtime') as runtime,patch.object(q,'Slot') as slot,self.assertRaises(q.m.Refusal):
            q.observe(self.review,self.context,self.ref['sha256'],self.home)
        runtime.assert_not_called();slot.assert_not_called()
        q.r.root_path(self.home).rename(self.home/'retained-native-fixture')
        q.require_unenrolled(self.home)

    def test_new_native_root_during_guard_denies_before_collection(self):
        active=q.r.root_path(self.home);active.rename(self.home/'retained-native-fixture')
        def owner():
            if not active.exists():active.mkdir(mode=0o700)
        with patch.object(q.sys,'platform','darwin'),patch.object(q.resource,'getrlimit',return_value=(0,0)), \
             patch.object(q,'validate',return_value=self.context), \
             patch.object(q.i,'prepare_runtime',return_value=({p:SimpleNamespace(check=owner) for p in q.PEERS},{})), \
             patch.object(q,'collect') as collect,self.assertRaises(q.m.Refusal):
            q.observe(self.review,self.context,self.ref['sha256'],self.home)
        collect.assert_not_called()
        self.assertFalse(q.event_path(self.home,self.proposal['case_id'],self.ref['sha256']).exists())

    def test_retained_validation_allows_distinct_active_root(self):
        self.assertTrue(q.r.root_path(self.home).exists())
        with patch.object(q,'require_unenrolled',side_effect=AssertionError('historical read must remain possible')), \
             patch.object(q.i,'read_ref',return_value=self.context['plan']), \
             patch.object(q.i,'campaign_projection',return_value=self.context['campaign']):
            q.validate(self.review,self.home,self.now,fresh=False,baseline=self.b)

    def test_completion_after_enrollment_or_unknown_timestamp_refuses(self):
        run,slot,_=self.collect();result=run()
        refs={'source':{'path':str(SOURCE),'sha256':q.sha(SOURCE.read_bytes())},'review':self.ref,
            'intent':self.fx.fx.ref(slot.path/'intent.json'),'completion':self.fx.fx.ref(slot.path/'completion.json')}
        take={'history':self.review['history'],'completed':self.review['history']['completed'],
            'successor':self.b.successor,'budget':{'ltc_fee_reserve_atoms':'5000','wow_fee_reserve_atoms':'10000000000'}}
        with patch.object(q,'validate',return_value=self.context):
            q.retained(refs,take,self.b,self.home,self.now+10)
            for stamp in ('2999-01-01T00:00:00+00:00',None):
                changed=copy.deepcopy(result);changed['completed_at']=stamp
                refs['completion']=self.fx.write(slot.path/'completion.json',changed)
                with self.assertRaises(q.m.Refusal):q.retained(refs,take,self.b,self.home,self.now+10)
            changed=copy.deepcopy(result);changed['completed_at']=self.review['reviewed_at']
            refs['completion']=self.fx.write(slot.path/'completion.json',changed)
            with self.assertRaises(q.m.Refusal):q.retained(refs,take,self.b,self.home,self.now+10)

    def test_default_check_no_runtime_and_cli_canary_redaction(self):
        with patch.object(q,'validate',return_value=self.context),patch.object(q,'observe') as observe,patch.object(q,'snapshot') as sql:
            out=q.run(['--review',self.ref['path']]);self.assertFalse(out['database_read']);self.assertFalse(out['network_requested'])
        observe.assert_not_called();sql.assert_not_called()
        result=subprocess.run([sys.executable,str(SOURCE),'--unknown-'+CANARY],capture_output=True,text=True)
        self.assertNotEqual(result.returncode,0);self.assertNotIn(CANARY,result.stdout+result.stderr)

    def test_owner_change_after_slow_validation_prevents_collection(self):
        checks=[0]
        def validate(*args,**kwargs):checks[0]+=1;return self.context
        def owner():q.need(checks[0]<2,'synthetic_owner_changed')
        with patch.object(q.sys,'platform','darwin'),patch.object(q.resource,'getrlimit',return_value=(0,0)),             patch.object(q,'require_unenrolled'),patch.object(q,'validate',side_effect=validate),patch.object(q.i,'prepare_runtime',return_value=({p:SimpleNamespace(check=owner) for p in q.PEERS},{})),             patch.object(q,'collect') as collect:
            with self.assertRaises(q.m.Refusal):q.observe(self.review,self.context,self.ref['sha256'],self.home)
        collect.assert_not_called()

if REFERENCE is not None:
    for args,expected in ((['rev-parse','HEAD'],q.m.PIN),(['status','--porcelain'],'')):
        if subprocess.check_output(['git','-C',str(REFERENCE),*args],stderr=subprocess.DEVNULL,timeout=5).decode().strip()!=expected:raise SystemExit('clean pinned reference required')
    for name,digest in {'basicswap/db.py':'fba72f320f7670f8dfe35a64e490352198576dd6d1c860c0090236d5f2d80fa0','basicswap/db_wallet.py':'ec7eb5480cf6ab9b4df4b197542791218f0b2891ccc00c2ba11e65096b24d967'}.items():
        if q.sha((REFERENCE/name).read_bytes())!=digest:raise SystemExit('pinned schema source required')
    sys.path.insert(0,str(REFERENCE));from basicswap.db import create_db_
    f.create_db_=create_db_
    class ActualReferenceTests(QuietTests):
        def connection(self,peer='peer-a',actual=False):return self.fx.connection(peer,True)
        def test_private_actual_columns_still_denied(self):
            c=self.connection()
            try:
                q.project_database(c,self.context,self.review,'peer-a',self.now)
                with self.assertRaises(sqlite3.DatabaseError):c.execute('SELECT pubkey FROM wallet_addresses')
            finally:c.close()

if __name__=='__main__':unittest.main()
