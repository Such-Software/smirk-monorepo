"""Explicit v8 owner regressions with public source and fictional retained state."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
def load(name,path):
    module=importlib.util.module_from_spec(importlib.util.spec_from_file_location(name,path))
    exec(compile(path.read_bytes(),str(path),'exec'),module.__dict__)
    return module
f=load('modern_case_fixture',Path(__file__).with_name('test_basicswap_stock_public_case.py'))
g=load('modern_reference_fixture',Path(__file__).with_name('test_basicswap_stock_reference.py'))
h=load('modern_history_fixture',Path(__file__).with_name('test_basicswap_public_case_history.py'))
t,m,r=f.t,f.m,f.m.modern_reference()

class ModernStockTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name).resolve();(self.home/'Library/Application Support').mkdir(parents=True)

    def modern_review(self,side='Maker',reverse=False):
        value=f.review(self.home,side,reverse);value['schema']=5
        row=r.reference();case=value['case'];case.update(source_commit=row['sourceCommit'],peer='peer-a',protocol=8)
        if side=='Maker':case['peer_messaging_address']=r.discovery_address()
        _,evidence=g.fixture(self.home);now=int(time.time());evidence.update(case32=case['case_id'],observedAt=now-1,validUntil=case['valid_until'])
        value['sources'].update(helper_sha256=row['configuration']['helperSha256'],stock_plan_sha256=evidence['stockPlanSha256'],observer_sha256=evidence['observerSha256'])
        evidence['engine']['pid']=case['engine_pid']
        path=r.evidence_path(case['case_id'],self.home);path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        raw=r.canonical(evidence);path.write_bytes(raw);path.chmod(0o600)
        value['referenceEvidence']={'path':str(path),'sha256':hashlib.sha256(raw).hexdigest()}
        return value,evidence

    def test_four_modern_roles_require_exact_retained_observation(self):
        for side in ('Maker','Taker'):
            for reverse in (False,True):
                value,_=self.modern_review(side,reverse)
                self.assertIs(m.validate_public_case(value,side,home=self.home),value)
                for changed in ({'source_commit':m.PIN},{'protocol':7},{'peer':'peer-b'}):
                    bad=copy.deepcopy(value);bad['case'].update(changed)
                    with self.assertRaises((m.Refusal,r.Refusal)):m.validate_public_case(bad,side,home=self.home)
                bad=copy.deepcopy(value);bad.pop('referenceEvidence')
                with self.assertRaises(m.Refusal):m.validate_public_case(bad,side,home=self.home)
                bad=copy.deepcopy(value);bad['referenceEvidence']['sha256']='f'*64
                with self.assertRaises(r.Refusal):m.validate_public_case(bad,side,home=self.home)
                legacy=f.review(self.home,side,reverse);legacy['case'].update(source_commit=r.reference()['sourceCommit'],peer='peer-a',protocol=8)
                with self.assertRaises(m.Refusal):m.validate_public_case(legacy,side,home=self.home)

    def test_modern_binding_changes_with_observation_legacy_binding_is_unchanged(self):
        value,_=self.modern_review();original=m.case_binding(value)
        value['referenceEvidence']['sha256']='f'*64
        self.assertNotEqual(m.case_binding(value),original)
        old=f.review(self.home)
        self.assertEqual(m.case_binding(old),m.sha(m.canonical({'case':old['case'],'sources':old['sources']})))

    def test_original_modern_admission_is_retained_without_extending_freshness(self):
        value,evidence=self.modern_review();expiry=value['case']['valid_until']
        m.validate_public_case(value,'Maker',now=expiry+1000,home=self.home,retained=True)
        with self.assertRaises(m.Refusal):m.validate_public_case(value,'Maker',now=expiry+1000,home=self.home)
        path=Path(value['referenceEvidence']['path']);evidence['validUntil']=evidence['observedAt']
        raw=r.canonical(evidence);path.write_bytes(raw);value['referenceEvidence']['sha256']=hashlib.sha256(raw).hexdigest()
        with self.assertRaises(r.Refusal):m.validate_public_case(value,'Maker',now=expiry+1000,home=self.home,retained=True)

    def test_modern_discovery_is_distinct_from_the_actual_native_sender(self):
        value,_=self.modern_review('Taker');case=value['case']
        self.assertNotEqual(m.offer_destination(case,False),case['local_messaging_address'])
        self.assertEqual(m.offer_destination(case,False),r.smsg_address(r.reference()['discoveryPublicKey33']))
        old=f.review(self.home,'Taker')['case']
        self.assertEqual(m.offer_destination(old,False),old['local_messaging_address'])
        for bad in ['00'*33,'02'+'ff'*32,'02'+'0'*64]:
            with self.assertRaises(r.Refusal):r.smsg_address(bad)

    def test_modern_unsigned_database_checks_42_11_and_each_offer_protocol(self):
        u=load('modern_unsigned_fixture',Path(__file__).with_name('test_basicswap_public_unsigned_custody.py'))
        with tempfile.TemporaryDirectory() as directory:
            sample=u.Fixture(Path(directory).resolve());retained=sample.inputs()
            sample.current['schema']=5;sample.current['case']['protocol']=8
            sample.sql("UPDATE kv_int SET value=42 WHERE key='db_version'")
            sample.sql("UPDATE kv_int SET value=11 WHERE key='db_data_version'")
            sample.sql('ALTER TABLE offers ADD COLUMN protocol_version INTEGER DEFAULT 8')
            for row in retained:row['case'].update(protocol=8,source_commit=r.reference()['sourceCommit'])
            sample.sql('UPDATE offers SET addr_to=?',(r.discovery_address(),))
            result=u.r.public_unsigned_database(sample.profile,retained,sample.current,sample.owner)
            self.assertEqual(result['retired_offer_ids'],[sample.offer])
            sample.sql('UPDATE offers SET protocol_version=7')
            with self.assertRaises(u.r.Refusal):u.r.public_unsigned_database(sample.profile,retained,sample.current,sample.owner)
            sample.sql('UPDATE offers SET protocol_version=8')
            sample.sql("UPDATE kv_int SET value=40 WHERE key='db_version'")
            with self.assertRaises(u.r.Refusal):u.r.public_unsigned_database(sample.profile,retained,sample.current,sample.owner)

    def test_modern_unsigned_input_reopens_the_exact_parent_observation(self):
        u=load('modern_unsigned_input_fixture',Path(__file__).with_name('test_basicswap_public_unsigned_custody.py'))
        with tempfile.TemporaryDirectory() as directory:
            sample=u.Fixture(Path(directory).resolve(),maker_sha=u.r.PRIOR_PUBLIC_MAKER_SHA);old=sample.old;case=old['case'];old['schema']=5
            case.update(source_commit=r.reference()['sourceCommit'],protocol=8,peer='peer-a',peer_messaging_address=r.discovery_address())
            _,evidence=g.fixture(sample.home);evidence.update(case32=case['case_id'],observedAt=case['valid_until']-1800,validUntil=case['valid_until'],stockPlanSha256=old['sources']['stock_plan_sha256'])
            evidence['engine']['pid']=case['engine_pid']
            old['sources'].update(helper_sha256=evidence['helperSha256'],observer_sha256=evidence['observerSha256'])
            path=r.evidence_path(case['case_id'],sample.home);path.parent.mkdir(parents=True,mode=0o700)
            old['referenceEvidence']=u.write(path,evidence)
            sample.current.update(schema=5,sources=copy.deepcopy(old['sources']));sample.current['case'].update(peer='peer-a',protocol=8,source_commit=case['source_commit'])
            sample.original=u.write(Path(sample.original['path']),old)
            envelope={'schema':3,'kind':'ordinary-stock-operation','controller':sample.original,'nativeFacts':None,'valid_until':case['valid_until']}
            sample.envelope=u.write(Path(sample.envelope['path']),envelope)
            journal=Path(case['directory']);binding={'schema':1,'case_sha256':m.case_binding(old)};body=m.offer_body(case,case['valid_until']-600)
            for name in sample.refs['files']:
                value=m.decode((journal/name).read_bytes());value['case_sha256']=binding['case_sha256']
                if name=='publish.intent.json':value.update(body=body,body_sha256=m.sha(m.canonical(body)),review_sha256=sample.envelope['sha256'])
                sample.refs['files'][name]=u.write(journal/name,value)['sha256']
            sample.refs.update(controller=sample.original,envelope=sample.envelope,reference_observation=old['referenceEvidence'])
            original=Path(sample.original['path']).read_bytes()
            self.assertEqual(sample.inputs()[0]['offer_id'],sample.offer)
            self.assertEqual(Path(sample.original['path']).read_bytes(),original)
            sample.refs['reference_observation']=dict(old['referenceEvidence'],sha256='f'*64)
            with self.assertRaises(u.r.Refusal):sample.inputs()

            # Rebuild internally consistent synthetic journals for invalid source
            # identities so refusal cannot be attributed to a stale digest.
            sample.refs['reference_observation']=old['referenceEvidence']
            for forbidden in (u.r.LEGACY_PUBLIC_MAKER_SHA,'f'*64):
                old['sources']['self_sha256']=forbidden
                sample.current['sources']=copy.deepcopy(old['sources'])
                sample.original=u.write(Path(sample.original['path']),old)
                envelope['controller']=sample.original
                sample.envelope=u.write(Path(sample.envelope['path']),envelope)
                binding_digest=m.case_binding(old)
                for name in sample.refs['files']:
                    value=m.decode((journal/name).read_bytes());value['case_sha256']=binding_digest
                    if name=='publish.intent.json':value['review_sha256']=sample.envelope['sha256']
                    sample.refs['files'][name]=u.write(journal/name,value)['sha256']
                sample.refs.update(controller=sample.original,envelope=sample.envelope)
                with self.assertRaises(u.r.Refusal):sample.inputs()

    def test_native_submitted_bid_and_authenticated_stock_sender_are_separate(self):
        native=load('modern_native_facts_fixture',Path(__file__).with_name('test_basicswap_modern_messaging.py'))
        fixture=native.NativeImportTests();fixture.setUp();self.addCleanup(fixture.doCleanups)
        facts=copy.deepcopy(fixture.facts)
        for reverse in (False,True):
            review,_=self.modern_review('Maker',reverse);case=review['case'];review['action']={'operation':'accept','offer_id':f.OFFER,'bid_id':'2'*56}
            facts.update(role='reverse-requester-leader' if reverse else 'forward-requester-follower',direction=case['direction'],submittedBid={'id28':'2'*56,'eventId32':'3'*64,'frameDigest32':'4'*64},economicAmounts={'ltcAtoms':case['ltc_atoms'],'wowAtoms':case['wow_atoms']})
            facts['offer']['offerId28']=f.OFFER
            facts['offer']['proposal'].update(coin_from='9' if reverse else '3',coin_to='3' if reverse else '9')
            raw=r.canonical(facts);path=self.home/('native-'+str(reverse)+'.json');path.write_bytes(raw);path.chmod(0o600)
            ref={'path':str(path),'sha256':hashlib.sha256(raw).hexdigest()}
            r.native_case_association(review,ref)
            bad=copy.deepcopy(review);bad['action']['bid_id']='5'*56
            with self.assertRaises(r.Refusal):r.native_case_association(bad,ref)
            bid=f.legacy.bid(case);source,target,_,_,source_name,target_name,sp,tp,_=m.public_mapping(case)
            bid.update(offer_id=f.OFFER,addr_from=r.smsg_address(native.OTHER),coin_from=source_name,coin_to=target_name,amt_from=m.decimal(case[source+'_atoms'],sp),amt_to=m.decimal(case[target+'_atoms'],tp),reverse_bid=reverse)
            m.bid_check(bid,'2'*56,f.OFFER,case,int(time.time()),True)
            for mutation in ({'addr_from':r.discovery_address()},{'was_sent':True},{'reverse_bid':not reverse},{'offer_id':'6'*56}):
                with self.assertRaises((m.Refusal,r.Refusal)):m.bid_check(dict(bid,**mutation),'2'*56,f.OFFER,case,int(time.time()),True)

    def test_current_moved_litecoin_codec_accepts_exact_public_encoding(self):
        reference=Path('/Users/jw/src/basicswap-reference.worktrees/stock-v0192-public-prep-20261110')
        if not reference.exists():self.skipTest('Retained exact public upstream checkout is not present')
        codecs=t.public_receive_decoders({'network':'mainnet','reference':str(reference)},modern=True)
        address=codecs['segwit'].encode_segwit_address('ltc',0,list(range(20)))
        self.assertEqual(codecs['segwit'].decode_segwit_address('ltc',address),(0,list(range(20))))
        with self.assertRaises((t.Refusal,FileNotFoundError)):t.public_receive_decoders({'network':'mainnet','reference':str(reference)},modern=False)

    def test_modern_follower_claim_uses_lock_output_but_leader_needs_external_ltc(self):
        value,_=self.modern_review('Taker');case=value['case'];addresses={'LTC':'FictionalLtc','WOW':'FictionalWow'}
        for coin,address in addresses.items():case[coin.lower()+'_address_sha256']=hashlib.sha256(address.encode()).hexdigest()
        balances={'LTC':'0','WOW':m.decimal(str(int(case['wow_atoms'])+int(case['wow_fee_reserve_atoms'])),11)}
        def request(method,path):
            self.assertEqual(method,'GET')
            if path=='/json/networks':return [{'type':'nostr'}]
            coin=path.rsplit('/',1)[1]
            return {'expected_seed':True,'locked':False,'deposit_address':addresses[coin],'blocks':100,'wallet_blocks':100,'connection_type':'electrum','balance':balances[coin],'unconfirmed':'0'}
        project=lambda *_:{'enabled':True,'active':True,'key_pending_restart':False,'restart_required':False,'relays_receiving':1,'relays':[{'connected':True,'receiving':True}]}
        m.check_network_wallets(case,request,project,[])
        for changed in ({'protocol':7},{'stock_role':'Leader'}):
            with self.assertRaises(m.Refusal):m.check_network_wallets(dict(case,**changed),request,project,[])
        balances['WOW']=m.decimal(str(int(case['wow_atoms'])+int(case['wow_fee_reserve_atoms'])-1),11)
        with self.assertRaises(m.Refusal):m.check_network_wallets(case,request,project,[])
        for field in ('ltc_fee_reserve_atoms','wow_fee_reserve_atoms','ltc_fee_rate'):
            bad,_=self.modern_review('Taker');bad['case'][field]='0'
            with self.assertRaises(m.Refusal):m.validate_public_case(bad,'Taker',home=self.home)
        bad,_=self.modern_review('Taker');bad['case']['ltc_fee_rate']=str(int(bad['case']['max_ltc_fee_rate'])+1)
        with self.assertRaises(m.Refusal):m.validate_public_case(bad,'Taker',home=self.home)

    def test_actual_projection_reopens_configuration_database_and_process(self):
        profile=self.home/'peer-a';profile.mkdir(mode=0o700)
        db=profile/'db.sqlite';connection=sqlite3.connect(db)
        connection.execute('CREATE TABLE kv_int(key TEXT,value INTEGER)')
        connection.executemany('INSERT INTO kv_int VALUES (?,?)',[('db_version',42),('db_data_version',11)])
        connection.commit();connection.close();db.chmod(0o600)
        row=r.reference();review,evidence=g.fixture(self.home)
        image=Path(sys.executable).resolve();process=dict(evidence['engine'],uid=os.getuid(),ruid=os.getuid(),executable=str(image))
        supervisor=dict(process,pid=process['ppid'],ppid=121)
        config={'state':'prepared_unfunded_only','config_sha256':evidence['configHashes']}
        receipt=profile/'configuration-complete.json';receipt.write_bytes(r.canonical(config));receipt.chmod(0o600)
        calls=[];owner=SimpleNamespace(profile=profile,engine=process,supervisor=supervisor,check=lambda:calls.append('owner'))
        helper_path=ROOT/'scripts/run-basicswap-mainnet-peer.py'
        # The genuine helper source is fixed, while state and owner are fictional.
        self.assertEqual(hashlib.sha256(helper_path.read_bytes()).hexdigest(),row['configuration']['helperSha256'])
        helper=SimpleNamespace(__file__=str(helper_path),PIN=row['sourceCommit'],node=lambda path,*_:path.lstat(),validate_retained_config=lambda *_:copy.deepcopy(config))
        plan={'directory':str(self.home),'executables':{'python':{'path':str(image)}},'python_runtime_image_sha256':process['executable_sha256']}
        def request(method,path):
            self.assertEqual((method,path),('GET','/json/updatestatus'));calls.append('version');return {'current_version':'0.19.2'}
        observed=r.actual_projection(review,owner,helper,plan,request,now=100)
        self.assertEqual(observed['database'],{'version':42,'dataVersion':11});self.assertIn('version',calls)
        self.assertGreater(calls.count('owner'),1);self.assertFalse(observed['financialAuthority'])
        config['state']='unknown'
        with self.assertRaises(r.Refusal):r.actual_projection(review,owner,helper,plan,request,now=100)
        config['state']='prepared_unfunded_only';owner.engine['executable_sha256']='9'*64
        with self.assertRaises(r.Refusal):r.actual_projection(review,owner,helper,plan,request,now=100)

    def test_actual_inventory_child_emits_real_sqlite_reference_and_retires(self):
        profile=self.home/'peer-a';profile.mkdir(mode=0o700);db=profile/'db.sqlite'
        connection=sqlite3.connect(db);connection.execute('CREATE TABLE kv_int(key TEXT,value INTEGER)')
        connection.executemany('INSERT INTO kv_int VALUES (?,?)',[('db_version',42),('db_data_version',11)]);connection.commit();connection.close();db.chmod(0o600)
        row=r.reference();_,example=g.fixture(self.home);config={'state':'prepared_unfunded_only','config_sha256':example['configHashes']}
        receipt=profile/'configuration-complete.json';receipt.write_bytes(r.canonical(config));receipt.chmod(0o600)
        image=Path(sys.executable).resolve();process=dict(example['engine'],uid=os.getuid(),ruid=os.getuid(),executable=str(image));supervisor=dict(process,pid=process['ppid'],ppid=121)
        helper=SimpleNamespace(__file__=str(ROOT/'scripts/run-basicswap-mainnet-peer.py'),PIN=row['sourceCommit'],node=lambda path,*_:path.lstat(),validate_retained_config=lambda *_:copy.deepcopy(config))
        owner=SimpleNamespace(profile=profile,engine=process,supervisor=supervisor,helper=helper,check=lambda:None)
        stock={'directory':str(self.home),'executables':{'python':{'path':str(image)}},'python_runtime_image_sha256':process['executable_sha256'],'relays':['wss://public.invalid/']}
        stock_path=self.home/'stock.json';stock_path.write_bytes(r.canonical(stock));stock_path.chmod(0o600)
        sources={'self_sha256':'1'*64,'observer_path':'/public/observer','observer_sha256':'2'*64,'helper_path':helper.__file__,'helper_sha256':row['configuration']['helperSha256'],'stock_plan_path':str(stock_path),'stock_plan_sha256':hashlib.sha256(stock_path.read_bytes()).hexdigest()}
        plan={'schema':4,'kind':'ordinary-stock-inventory','sources':sources,'peer':'peer-a','engine_pid':process['pid'],'valid_until':int(time.time())+1800}
        path=self.home/'review.json';path.write_bytes(r.canonical(plan));path.chmod(0o600);digest=hashlib.sha256(path.read_bytes()).hexdigest();frames=[];closed=[];calls=[]
        class Channel:
            def __init__(self,*args):self.phase='ready';self.receive_targets=False;self.wow_primary_target=False
            def check(self):pass
            def send(self,value):frames.append(value)
            def close(self):closed.append(True);self.phase='closed'
        def request(method,endpoint):
            self.assertEqual(method,'GET');calls.append(endpoint)
            if endpoint=='/json/updatestatus':return {'current_version':'0.19.2'}
            if endpoint.startswith('/json/wallets/'):
                coin=endpoint.rsplit('/',1)[1]
                return {'expected_seed':True,'blocks':100,'wallet_blocks':100 if coin=='WOW' else None,'deposit_address':None,'balance':'0','unconfirmed':'0'}
            return {}
        counters=('num_swapping','num_network_offers','num_sent_offers','num_sent_active_offers','num_recv_bids','num_sent_bids','num_sent_active_bids','num_recv_active_bids','num_available_bids','num_watched_outputs')
        observer=SimpleNamespace(project_summary=lambda _: {'network':'mainnet','network_evidence':'engine_assertion_only',**dict.fromkeys(counters,0)},
            project_networks=lambda *_:{'enabled':True,'active':True,'key_pending_restart':False,'restart_required':False,'relays_receiving':0,'relays':[{'url':'wss://public.invalid/','connected':False,'receiving':False}]},
            project_wallet=lambda _,coin:{'coin':coin,'balance_native':'0','unconfirmed_native':'0','expected_seed':True,'blocks':100,'wallet_blocks':100 if coin=='WOW' else None,'deposit_address_sha256':None,'evidence':'Peer assertions only; not custody, inclusion, independent chain confirmation or spend authority.'})
        with patch.object(m,'check_sources'),patch.object(t,'OwnedStockChannel',Channel),patch.object(m,'_prepare_runtime',return_value=(owner,request,observer)),patch.object(t,'PublicMakerJournal',side_effect=AssertionError('journal opened')):
            result=t.run_owned_public_inventory(path,digest,plan)
        self.assertEqual(frames,[result]);self.assertTrue(closed);self.assertEqual(result['schema'],2)
        evidence=result['referenceObservation'];self.assertEqual(evidence['case32'],digest);self.assertEqual(evidence['database'],{'version':42,'dataVersion':11})
        self.assertEqual(result['observedAt'],evidence['observedAt']);self.assertFalse(result['custodyVerified']);self.assertFalse(evidence['financialAuthority'])
        self.assertLessEqual(len(r.canonical(result))+1,8192);self.assertIn('/json/updatestatus',calls)
        self.assertEqual(result['wallets']['WOW']['wallet_blocks'],100)
        for coin in ('LTC','WOW'):self.assertIn('/json/wallets/'+coin,calls)
        self.assertFalse(r.evidence_path(digest,self.home).exists())  # Only the retired parent persists it.
        selected={'schema':2,'stockPlanSha256':sources['stock_plan_sha256'],'helperSha256':sources['helper_sha256'],'observerSha256':sources['observer_sha256'],'reference':{'id':'modern-0192'}}
        payload={'result':result,'plan':plan,'digest':digest,'selected':selected,'home':str(self.home)}
        script="""import {readFileSync} from 'node:fs';import {verifyPublicStockInventoryResult} from './packages/e2e/scripts/basicswap-public-stock-budget.mjs';
const p=JSON.parse(readFileSync(0,'utf8')),at=p.result.observedAt*1000;
verifyPublicStockInventoryResult(p.result,p.plan,p.digest,['wss://public.invalid/'],at,at+100,p.selected,p.home);
p.result.referenceObservation.case32='f'.repeat(64);let refused=false;try{verifyPublicStockInventoryResult(p.result,p.plan,p.digest,['wss://public.invalid/'],at,at+100,p.selected,p.home);}catch{refused=true;}if(!refused)throw Error('Changed observation admitted');"""
        process=subprocess.run(['node','--input-type=module','-e',script],cwd=ROOT,input=r.canonical(payload),stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=15)
        self.assertEqual(process.returncode,0,process.stderr.decode());self.assertEqual(process.stdout,b'')


    def test_modern_history_keeps_old_baseline_distinct(self):
        body,_=h.fixture();body['schema']=2;body['stock']['peer']='peer-a';body['successor']['protocol']=8
        for old in body['prior']:
            old['protocol']=8;old['evidence']['reference_observation']={'path':'/owned/public','sha256':'a'*64}
        h.m.validate_candidate(body,h.COLUMNS,150)
        for path,value in [('schema',1)]:
            bad=copy.deepcopy(body);bad[path]=value
            with self.assertRaises(h.m.Refusal):h.m.validate_candidate(bad,h.COLUMNS,150)
        bad=copy.deepcopy(body);bad['prior'][0]['protocol']=7
        with self.assertRaises(h.m.Refusal):h.m.validate_candidate(bad,h.COLUMNS,150)
        connection=sqlite3.connect(':memory:')
        try:
            connection.execute('CREATE TABLE kv_int(key TEXT,value INTEGER)')
            connection.executemany('INSERT INTO kv_int VALUES (?,?)',[('db_version',42),('db_data_version',11)])
            for table in ('actions','prefunded_transactions'):connection.execute('CREATE TABLE '+table+'(id INTEGER)')
            for table,columns in h.COLUMNS.items():connection.execute('CREATE TABLE '+table+'('+','.join(columns)+')')
            self.assertEqual(h.m.modern_public_rows(connection,h.COLUMNS),{key:[] for key in h.COLUMNS})
            connection.execute("UPDATE kv_int SET value=40 WHERE key='db_version'")
            with self.assertRaises(h.m.Refusal):h.m.modern_public_rows(connection,h.COLUMNS)
        finally:connection.close()

    def test_modern_credit_and_messaging_are_closed_before_runtime(self):
        credit=load('closed_modern_credit',ROOT/'scripts/inspect-basicswap-stock-wow-recipient.py')
        with self.assertRaises(ValueError):credit.require_credit_admission(modern=True)
        with self.assertRaises(m.Refusal):t.run_owned_public_credit(None,None,{'schema':4})
        messaging=load('closed_modern_messaging',ROOT/'scripts/prepare-basicswap-messaging.py')
        review={'schema':2,'sources':{'stock_plan_sha256':'1'*64},'setup':{'setup_id':'2'*64,'review_id':'3'*64},'action':{'operation':'new'}}
        with patch.object(messaging.m,'load_module',side_effect=AssertionError('runtime reached')):
            with self.assertRaises(messaging.Refusal):messaging.runtime(review)

if __name__=='__main__':unittest.main()
