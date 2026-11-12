"""Model the closed owner join without accessing a real wallet or daemon."""
import hashlib
import importlib.util
import json
import os
import signal
import resource
from pathlib import Path
import sys
import time
from types import SimpleNamespace
import unittest
from unittest import TestCase
from unittest.mock import patch

source=Path(__file__).resolve().parents[1]/'inspect-basicswap-stock-wow-recipient.py'
spec=importlib.util.spec_from_file_location('owned_credit_test',source)
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
p=module.fixed_inspector()

class OwnerJoinTests(TestCase):
    def test_owned_join_and_currentness_refusals(self):
        for failure in (None,'seed','graph','tip','wallet','selection'):
            with self.subTest(failure=failure):self.run_fixture(failure)

    def test_join_with_real_stock_shaped_verifier(self):
        self.run_fixture(None,real_worker=True)

    def test_isolated_owner_boundary_refuses_before_model_runtime_or_candidate(self):
        class UnreachedChild:
            @property
            def __file__(self):
                raise AssertionError('fixed child access preceded isolation refusal')
        for platform, core_limit, group in (('linux', 0, os.getpid()), ('darwin', 1, os.getpid()), ('darwin', 0, os.getpid() + 1)):
            with self.subTest(platform=platform, core_limit=core_limit, group=group), \
                 patch.object(module, 'require_credit_admission'), \
                 patch.object(module, 'fixed_inspector', return_value=p), \
                 patch.dict(sys.modules, {'__main__': UnreachedChild()}), \
                 patch.object(sys, 'platform', platform), \
                 patch.object(resource, 'getrlimit', return_value=(core_limit, core_limit)), \
                 patch.object(module.os, 'getpgrp', return_value=group):
                with self.assertRaises(p.Refusal):
                    module.observe_owned_stock_credit(None, None, None)

    def run_fixture(self,failure,real_worker=False):
        import shutil,subprocess,tempfile
        resource.setrlimit(resource.RLIMIT_CORE,(0,resource.getrlimit(resource.RLIMIT_CORE)[1]))
        case='a'*64;offer='1'*56;bid='2'*56;lock='3'*64;sweep='4'*64;primary='synthetic-primary';vector=None
        if real_worker:
            root=source.parents[1];node=Path(shutil.which('node')).resolve()
            code="import{firstNativeCreditFixture}from './packages/e2e/fixtures/native-first-leader-credit-fixture.ts';const f=firstNativeCreditFixture({stockDummy:true});const x={identity:f.identity,evidence:f.evidence,publicViewKey:Buffer.from(f.keys.publicViewKey).toString('hex'),publicSpendKey:Buffer.from(f.keys.publicSpendKey).toString('hex')};const b=Buffer.from(JSON.stringify(x)),h=Buffer.alloc(4);h.writeUInt32BE(b.length);process.stdout.write(Buffer.concat([h,b,Buffer.from(f.keys.privateViewKey)]));"
            result=subprocess.run([str(node),'--import','tsx','--input-type=module','-e',code],cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10,check=True)
            size=int.from_bytes(result.stdout[:4],'big');vector=json.loads(result.stdout[4:4+size]);key_bytes=bytearray(result.stdout[4+size:]);self.assertEqual(len(key_bytes),32)
            self.addCleanup(lambda:key_bytes.__setitem__(slice(None),bytes(len(key_bytes))))
            primary=vector['identity']['destination'];sweep=vector['identity']['transaction32']
            temporary=tempfile.TemporaryDirectory();self.addCleanup(temporary.cleanup);bundle=Path(temporary.name).resolve()/'worker.mjs'
            subprocess.run([str(root/'node_modules/.bin/esbuild'),str(root/'packages/e2e/fixtures/stock-wow-credit-worker.ts'),'--bundle','--platform=node','--format=esm','--target=node22','--outfile='+str(bundle)],cwd=root,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
        primary_hash=p.sha(primary.encode());deposit_hash=p.sha(b'synthetic-deposit')
        identity={'profile_node':{'device':'1','inode':'2'},'engine':{'pid':3},'supervisor':{'pid':4},'wallet':{'pid':5}}
        class Channel:operation='inspect';phase='ready';credit_node_sha256='8'*64;credit_selection_sha256=None
        class Scope:
            def __init__(self):self.channel=channel
            def check(self):events.append('scope')
        channel=Channel();scope=Scope();events=[];keys=[];calls={'graph':0,'status':0}
        plan={'network':'mainnet','directory':'/synthetic','peers':{'peer-b':8000},'wow_daemon':{'host':'127.0.0.1','port':1}}
        helper_ref={'path':'/synthetic/lifecycle','sha256':p.SUPPORT['lifecycle']}
        observer_ref={'path':'/synthetic/observer','sha256':p.SUPPORT['observer']}
        support={name:{'path':'/synthetic/'+name,'sha256':digest} for name,digest in p.SUPPORT.items()}
        support['lifecycle']=helper_ref;support['observer']=observer_ref
        review={'sources':{'helper_path':helper_ref['path'],'helper_sha256':helper_ref['sha256'],'observer_path':observer_ref['path'],'observer_sha256':observer_ref['sha256'],'stock_plan_path':'/synthetic/plan','stock_plan_sha256':'5'*64},'case':{'peer':'peer-b','valid_until':int(time.time())+600}}
        expected={'main_address_sha256':primary_hash,'deposit_address_sha256':deposit_hash}
        guard_raw=b'{}';config=json.dumps({'plan_sha256':'5'*64,'source':p.PIN,'profile_node':[1,2],'config_sha256':{'wownero/wownero-wallet-rpc.conf':'6'*64}}).encode()
        class Owner:
            profile='/synthetic/peer-b';port=12345
            def check(self):events.append('owner')
            def connected(self,sock):events.append('accepted')
        owner=Owner()
        maker_spec=importlib.util.spec_from_file_location('synthetic_actual_stock_exchange',source.with_name('control-basicswap-stock-maker.py'))
        maker=importlib.util.module_from_spec(maker_spec);maker_spec.loader.exec_module(maker)
        class Connection:
            def __init__(self,host,port,timeout):self.sock=None
            def connect(self):self.sock=object()
            def request(self,method,path,body,headers):
                self_case.assertEqual((method,path),('GET','/json/wallets/WOW'));calls['status']+=1
            def getresponse(self):
                body=json.dumps({'expected_seed':failure!='seed','deposit_address_sha256':deposit_hash}).encode()
                return SimpleNamespace(status=200,getheader=lambda name,default=None:'application/json',read=lambda bound:body)
            def close(self):self.sock=None
        self_case=self;deadline=maker.Deadline(int(time.time())+600)
        def request(method,path):
            def authorization():
                self.assertEqual(events[-1],'accepted');events.append('authorization');return 'synthetic-authorization'
            with patch.object(maker.http.client,'HTTPConnection',Connection):
                return maker.exchange(owner,authorization,deadline,method,path)
        observer=SimpleNamespace(__file__='/synthetic/observer',GUARD_RECEIPT_SHA=p.sha(guard_raw),project_wallet=lambda row,coin:row)
        m=SimpleNamespace(require_ordinary_plan_owner=lambda r,s:events.append('channel'),_prepare_runtime=lambda *a,**k:(owner,request,observer),absolute=Path,read_bytes=lambda *a,**k:json.dumps(plan).encode(),decode=lambda raw:json.loads(raw))
        child=SimpleNamespace(__file__=str(source.with_name('control-basicswap-stock-taker.py')),m=m,_MV3_PARENT_CHANNEL=channel,PublicInventoryScope=Scope,OwnedStockChannel=Channel)
        prefix=bytes((0x80,1));body=prefix+(bytes.fromhex(vector['publicSpendKey']+vector['publicViewKey']) if vector else bytes(range(64)));decoded=body+b'ABCD'
        class Base58:
            def decode(self,address):self_address(address);return decoded.hex()
            def encode(self,value):return primary
        def self_address(address):self.assertEqual(address,primary)
        class Keccak:
            def Keccak(self,*args):return b'ABCD'.hex()
        child.public_receive_decoders=lambda _,**kw: {'base58':Base58(),'wowparams':SimpleNamespace(params={'mainnet':{'address_prefix':128}}),'keccak':SimpleNamespace(Keccak=Keccak)}
        stock_selection={'support':support,'retirement':{'path':str(source.with_name('retire-basicswap-unstarted-case.py')),'sha256':'7'*64},'node':'/synthetic/node','nodeSha256':'8'*64,'worker':'/synthetic/worker','workerSha256':'9'*64,'cwd':'/synthetic','mainAddressSha256':primary_hash,'depositAddressSha256':deposit_hash,'daemon':plan['wow_daemon']}
        if real_worker:
            digest=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
            stock_selection.update(node=str(node),nodeSha256=digest(node),worker=str(bundle),workerSha256=digest(bundle),cwd=str(root))
            channel.credit_node_sha256=stock_selection['nodeSha256']
        channel.credit_selection_sha256=hashlib.sha256(json.dumps(stock_selection,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
        retirement=('def _public_support(): pass\ndef public_current_wallet_identity(*args): return '+repr(identity)+'\n').encode()
        cached=SimpleNamespace(WalletOwner=lambda *a:SimpleNamespace(check=lambda:events.append('wallet-owner')),credential_loader=lambda *a:object(),load_rpc_class=lambda *a:object())
        old=SimpleNamespace()
        def reference(ref):return retirement if ref is stock_selection['retirement'] else b'synthetic'
        def read_bytes(path,**kwargs):return config if str(path).endswith('configuration-complete.json') else guard_raw
        budgets=[]
        class Rpc:
            def __init__(self,*args,**kwargs):self.primary_address=None;self.budget=args[5];budgets.append(self.budget)
            def _call(self,*args):
                self.assert_timer();self.budget.requests+=2;self.budget.check();return {'address':primary,'addresses':[{'address_index':0,'address':primary},{'address_index':1,'address':'synthetic-deposit'}]}
            def borrow_primary(self,stock):
                self.assert_timer();self.budget.requests+=6;self.budget.check();self.assert_stock(stock);self.primary_address='changed' if failure=='wallet' else primary
                value=bytearray(key_bytes if real_worker else range(32));keys.append(value);return value
            def assert_timer(self):
                if signal.getitimer(signal.ITIMER_REAL)[0]<=0:raise AssertionError('outer deadline was not restored')
            def assert_stock(self,stock):
                if stock!=expected:raise AssertionError('stock baseline changed')
        graph={'bid':{'bid_id':bid,'offer_id':offer},'swap':{'bid_id':bid,'b_lock_tx_id':lock},'lock':{'bid_id':bid,'tx_type':12,'txid':lock,'spend_txid':sweep}}
        def graph_read(*args,**kwargs):
            calls['graph']+=1;result=json.loads(json.dumps(graph))
            if failure=='graph' and calls['graph']>1:result['lock']['spend_txid']='9'*64
            return result
        tip={'status':'OK','nettype':'mainnet','untrusted':False,'height':vector['evidence']['tip_height']+1 if vector else 110,'top_block_hash':vector['evidence']['tip_hash'] if vector else 'b'*64}
        class Daemon:
            def __init__(self,*args,**kwargs):self.budget=args[3]
            def collect(self,tx):
                self.budget.requests+=5;self.budget.check();return {'wireDigest32':vector['identity']['wireDigest32'] if vector else 'c'*64,'daemonBefore':tip,'daemonAfter':tip,'evidence':vector['evidence'] if vector else {}}
            def _request(self,*args):
                self.budget.requests+=1;self.budget.check();return tip|({'top_block_hash':'d'*64} if failure=='tip' else {})
        def worker(node,nsha,path,wsha,cwd,raw,key,deadline,boundary,**kwargs):
            body=json.loads(raw);self.assertEqual(body['stock']['graph'],graph);self.assertEqual(body['native']['depositTransaction32'],lock)
            key[:]=bytes(len(key));events.append('worker')
            if failure=='selection':stock_selection['mainAddressSha256']='f'*64
            return {'stockOwnerVerified':False,'nativeCausalityVerified':False,'stockCustodyVerified':False,'settlementVerified':False}
        candidate={'case32':case,'offerId28':offer,'bidId28':bid,'native':{'role':'forward-requester-follower','direction':'LtcForWow','offerId28':offer,'bidId28':bid,'session32':'d'*64,'depositTransaction32':lock,'depositWireDigest32':'e'*64},'ltcAtoms':'100','wowAtoms':vector['identity']['principalAtoms'] if vector else '1000','maxSweepFeeAtoms':vector['identity']['maxFeeAtoms'] if vector else '1'}
        # Darwin is a modeled owner boundary; the verifier child below runs on the actual host.
        with patch.object(sys,'platform','darwin'),patch.object(module,'STOCK_WOW_CREDIT_ADMISSION',stock_selection),patch.object(module,'fixed_inspector',return_value=p),patch.object(module.os,'getpgrp',return_value=os.getpid()),patch.dict(sys.modules,{'__main__':child}),patch.object(p,'reference',side_effect=reference),patch.object(p,'read_bytes',side_effect=read_bytes),patch.object(p,'support_modules',return_value={'cached_reader':cached,'http_reader':old}),patch.object(module,'ReceiptWalletRpc',Rpc),patch.object(module,'read_case_graph',side_effect=graph_read),patch.object(module,'ReceiptDaemonRpc',Daemon),patch.object(module,'run_fixed_credit_worker',wraps=module.run_fixed_credit_worker if real_worker else None,side_effect=None if real_worker else worker):
            if failure is None:
                result=module.observe_owned_stock_credit(review,scope,candidate)
                self.assertFalse(result['stockOwnerVerified']);self.assertGreaterEqual(calls['graph'],3);self.assertEqual(budgets[0].requests,16);self.assertEqual(calls['status'],3);self.assertEqual(events.count('authorization'),3)
                if real_worker:self.assertTrue(result['recipientOwnershipVerified']);self.assertEqual(result['unownedOutputCount'],1)
                else:self.assertIn('worker',events)
            else:
                with self.assertRaises((ValueError,p.Refusal)):module.observe_owned_stock_credit(review,scope,candidate)
            self.assertTrue(all(not any(key) for key in keys))

class CreditSelectionTests(TestCase):
    def test_exact_source_selected_shape_without_io(self):
        ref=lambda name:{'path':'/synthetic/'+name,'sha256':'1'*64}
        selected={'support':{name:ref(name) for name in ('lifecycle','observer','cached_reader','http_reader')},'retirement':ref('retirement'),'node':'/synthetic/node','nodeSha256':'2'*64,'worker':'/synthetic/worker','workerSha256':'3'*64,'cwd':'/synthetic','mainAddressSha256':'4'*64,'depositAddressSha256':'5'*64,'daemon':{'host':'127.0.0.1','port':1}}
        with patch.object(module,'STOCK_WOW_CREDIT_ADMISSION',selected),patch.object(module.os,'open',side_effect=AssertionError('selection performed I/O')):module.require_credit_admission()
        for changed in ({**selected,'nodeSha256':'0'*64},{**selected,'node':'relative'},{**selected,'extra':True},{**selected,'daemon':{'host':'named.example','port':1}},{**selected,'daemon':{'host':'127.0.0.1','port':True}},{**selected,'support':{}}):
            with patch.object(module,'STOCK_WOW_CREDIT_ADMISSION',changed),patch.object(module.os,'open',side_effect=AssertionError('selection performed I/O')):
                with self.assertRaises(ValueError):module.require_credit_admission()

class FixedChildClosureTests(TestCase):
    def test_credit_child_refuses_before_source_or_channel_access(self):
        child_path=source.with_name('control-basicswap-stock-taker.py')
        spec=importlib.util.spec_from_file_location('owned_credit_child_fixture',child_path)
        child=importlib.util.module_from_spec(spec);spec.loader.exec_module(child)
        with patch.object(child.m,'check_sources',side_effect=AssertionError('source reached')),patch.object(child,'OwnedStockChannel',side_effect=AssertionError('channel reached')):
            with self.assertRaises(child.Refusal):child.run_owned_public_credit(None,None,None)
            with patch.object(child,'STOCK_CREDIT_OWNER_SOURCE_SHA',object()):
                with self.assertRaises(child.Refusal):child.run_owned_public_credit(None,None,None)

if __name__=="__main__":unittest.main()
