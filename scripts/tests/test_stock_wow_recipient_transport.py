"""Synthetic accepted-socket tests only. No live wallet or credential access."""
import http.client
import importlib.util
import json
from pathlib import Path
import time
from types import SimpleNamespace
from unittest.mock import patch
import unittest

source = Path(__file__).resolve().parents[1] / 'inspect-basicswap-stock-wow-recipient.py'
spec = importlib.util.spec_from_file_location('stock_recipient', source)
module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
p = module.fixed_inspector()

class SelectedFixture(unittest.TestCase):
    def setUp(self):
        import resource
        resource.setrlimit(resource.RLIMIT_CORE,(0,resource.getrlimit(resource.RLIMIT_CORE)[1]))
        self.selection=patch.object(module,'require_credit_admission',return_value=None);self.selection.start();self.addCleanup(self.selection.stop)

class TransportTests(SelectedFixture):
    def fixture(self, refuse=False, change=False):
        events=[]
        address={'address':'synthetic-primary','addresses':[{'address_index':0,'address':'synthetic-primary'}, {'address_index':1,'address':'synthetic-deposit'}]}
        stock={'main_address_sha256':p.sha(b'synthetic-primary'),'deposit_address_sha256':p.sha(b'synthetic-deposit')}
        class Guarded(http.client.HTTPConnection):
            def connect(self):
                events.append('connect')
                if refuse: raise p.Refusal('wallet_accepted_owner_unconfirmed')
                self.connected_socket=object();self.sock=self.connected_socket;events.append('accepted')
            def check(self):p.need(self.sock is self.connected_socket and self.sock is not None,'wallet_connection_changed')
            def close(self):self.sock=None;events.append('close')
        class Transport:
            def __init__(self,connection):self.connection=connection
        class Rpc:
            def __init__(self,url,transport):self.transport=transport
            def request_id(self):return 1
            def json_request(self,body,**kwargs):
                self.transport.connection.check();self.transport.connection.requests+=1;events.append(body['method'])
                if body['method']=='query_key':result={'key':bytes(range(32)).hex()}
                elif change and events.count('get_address')==2:result={'address':'different','addresses':[]}
                else:result=address
                return json.dumps({'jsonrpc':'2.0','id':1,'result':result})
        def credential(accepted):
            accepted();events.append('credential');return object(),object()
        old=SimpleNamespace(GuardedConnection=Guarded,FixedTransport=Transport,BoundedResponse=http.client.HTTPResponse,rpc_result=lambda raw,request_id:raw['result'])
        return module.ReceiptWalletRpc(p,old,SimpleNamespace(port=38798),credential,Rpc,p.Budget(time.time()+60),lambda:None),stock,events

    def test_exact_primary_view_sequence_and_connection_precedes_each_borrow(self):
        rpc,stock,events=self.fixture();key=rpc.borrow_primary(stock)
        try:
            self.assertEqual(len(key),32);self.assertEqual([x for x in events if x in ('get_address','query_key')],['get_address','query_key','get_address'])
            for i,value in enumerate(events):
                if value=='credential':self.assertEqual(events[i-1],'accepted')
            self.assertEqual(events[-1],'close');self.assertEqual(rpc.primary_address,'synthetic-primary')
        finally:key[:]=b'\0'*len(key)

    def test_wrong_method_parameter_or_unowned_socket_refuse_before_auth(self):
        for method,params in [('query_key',{'key_type':'spend_key'}),('query_key',{'key_type':'view_key'}),('get_address',{'account_index':1}),('refresh',{})]:
            rpc,_,events=self.fixture()
            with self.assertRaises(p.Refusal):rpc._call(method,params)
            self.assertEqual(events,[])
        rpc,stock,events=self.fixture(refuse=True)
        with self.assertRaises(p.Refusal):rpc.borrow_primary(stock)
        self.assertNotIn('credential',events);self.assertNotIn('query_key',events)

    def test_primary_change_or_owner_loss_cannot_return_key(self):
        rpc,stock,events=self.fixture(change=True);retained=[]
        class ObservedBuffer(bytearray):
            @classmethod
            def fromhex(cls,value):
                result=cls(super().fromhex(value));retained.append(result);return result
        with patch.object(module,'bytearray',ObservedBuffer,create=True):
            with self.assertRaises(p.Refusal):rpc.borrow_primary(stock)
        self.assertEqual(len(retained),1);self.assertTrue(all(value==0 for value in retained[0]));self.assertIsNone(rpc.primary_address)
        self.assertEqual(events[-1],'close');self.assertEqual(events.count('query_key'),1)
        rpc,stock,events=self.fixture();stock['main_address_sha256']='0'*64
        with self.assertRaises(p.Refusal):rpc.borrow_primary(stock)
        self.assertNotIn('query_key',events)

    def test_untrusted_errors_do_not_escape_the_wallet_boundary(self):
        rpc,stock,_=self.fixture()
        def unknown(_):raise RuntimeError('PRIVATE_SENTINEL')
        rpc.credential=unknown
        with self.assertRaises(p.Refusal) as result:rpc.borrow_primary(stock)
        self.assertNotIn('PRIVATE_SENTINEL',str(result.exception))

class ClosedTests(unittest.TestCase):
    def test_source_is_closed_before_wallet_or_daemon_access(self):
        self.assertIsNone(module.STOCK_WOW_CREDIT_ADMISSION)
        rpc=module.ReceiptWalletRpc(p,None,None,None,None,None,None)
        with self.assertRaisesRegex(ValueError,'stock_credit_source_closed'):module.observe_owned_stock_credit(None,None,None)
        with self.assertRaisesRegex(p.Refusal,'stock_credit_source_closed'):rpc.borrow_primary({})
        with self.assertRaisesRegex(p.Refusal,'stock_credit_source_closed'):rpc._call('get_address',{'account_index':0})
        daemon=module.ReceiptDaemonRpc(p,None,None,None,None)
        with self.assertRaisesRegex(p.Refusal,'stock_credit_source_closed'):daemon.collect('1'*64)
        with self.assertRaisesRegex(p.Refusal,'stock_credit_source_closed'):daemon._request('/get_info',{})
        with self.assertRaisesRegex(ValueError,'stock_credit_source_closed'):module.read_case_graph(None,'','','','','','',lambda:None,'synthetic-primary')
        key=bytearray(range(32))
        with self.assertRaisesRegex(ValueError,'stock_credit_source_closed'):
            module.run_fixed_credit_worker(None,'',None,'',None,b'{}',key,time.monotonic()+5,lambda:None)
        self.assertTrue(all(value==0 for value in key))
        with patch.object(module,'STOCK_WOW_CREDIT_ADMISSION',object()):
            with self.assertRaisesRegex(p.Refusal,'stock_credit_selection_unknown'):rpc.borrow_primary({})
            with self.assertRaisesRegex(p.Refusal,'stock_credit_selection_unknown'):daemon.collect('1'*64)

class GraphTests(SelectedFixture):
    def test_modern_read_only_graph_requires_42_11_and_protocol_8(self):
        import sqlite3
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            db=Path(directory).resolve()/'modern.db';con=sqlite3.connect(db);db.chmod(0o600)
            con.executescript("CREATE TABLE kv_int(key TEXT,value INTEGER); INSERT INTO kv_int VALUES ('db_version',42),('db_data_version',11);")
            con.executescript('CREATE TABLE offers(offer_id BLOB,protocol_version INTEGER,coin_from INTEGER,coin_to INTEGER,amount_from INTEGER,amount_to INTEGER,bid_reversed INTEGER); CREATE TABLE bids(bid_id BLOB,offer_id BLOB,amount INTEGER,amount_to INTEGER,was_sent INTEGER,was_received INTEGER); CREATE TABLE xmr_swaps(bid_id BLOB,b_lock_tx_id BLOB,dest_bl TEXT); CREATE TABLE transactions(bid_id BLOB,tx_type INTEGER,txid BLOB,spend_txid BLOB);')
            bid,offer,lock,sweep=(bytes.fromhex(x*n) for x,n in [('1',56),('2',56),('3',64),('4',64)])
            con.execute('INSERT INTO offers VALUES (?,?,?,?,?,?,?)',(offer,8,3,9,100,1000,0));con.execute('INSERT INTO bids VALUES (?,?,?,?,?,?)',(bid,offer,100,1000,0,1));con.execute('INSERT INTO xmr_swaps VALUES (?,?,?)',(bid,lock,None));con.execute('INSERT INTO transactions VALUES (?,?,?,?)',(bid,12,lock,sweep));con.commit();con.close()
            read=lambda modern:module.read_case_graph(db,bid.hex(),offer.hex(),lock.hex(),sweep.hex(),'100','1000',lambda:None,'synthetic-primary',modern=modern)
            before=db.read_bytes();self.assertEqual(read(True)['lock']['spend_txid'],sweep.hex());self.assertEqual(db.read_bytes(),before)
            with self.assertRaises(ValueError):read(False)
            con=sqlite3.connect(db);con.execute('UPDATE offers SET protocol_version=7');con.commit();con.close()
            with self.assertRaises(ValueError):read(True)
            con=sqlite3.connect(db);con.execute('UPDATE offers SET protocol_version=8');con.execute("UPDATE kv_int SET value=40 WHERE key='db_version'");con.commit();con.close()
            with self.assertRaises(ValueError):read(True)

    def test_read_only_exact_case_graph_and_foreign_deltas(self):
        import sqlite3
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            db=Path(directory).resolve()/'public.db';con=sqlite3.connect(db);db.chmod(0o600)
            con.executescript("CREATE TABLE kv_int(key TEXT,value INTEGER); INSERT INTO kv_int VALUES ('db_version',40),('db_data_version',10);")
            con.executescript('CREATE TABLE offers(offer_id BLOB,protocol_version INTEGER,coin_from INTEGER,coin_to INTEGER,amount_from INTEGER,amount_to INTEGER,bid_reversed INTEGER); CREATE TABLE bids(bid_id BLOB,offer_id BLOB,amount INTEGER,amount_to INTEGER,was_sent INTEGER,was_received INTEGER); CREATE TABLE xmr_swaps(bid_id BLOB,b_lock_tx_id BLOB,dest_bl TEXT); CREATE TABLE transactions(bid_id BLOB,tx_type INTEGER,txid BLOB,spend_txid BLOB);')
            bid,offer,lock,sweep=(bytes.fromhex(x*n) for x,n in [('1',56),('2',56),('3',64),('4',64)])
            con.execute('INSERT INTO offers VALUES (?,?,?,?,?,?,?)',(offer,7,3,9,100,1000,0));con.execute('INSERT INTO bids VALUES (?,?,?,?,?,?)',(bid,offer,100,1000,0,1));con.execute('INSERT INTO xmr_swaps VALUES (?,?,?)',(bid,lock,None));con.execute('INSERT INTO transactions VALUES (?,?,?,?)',(bid,12,lock,sweep));con.commit();con.close()
            calls=[];read=lambda:module.read_case_graph(db,bid.hex(),offer.hex(),lock.hex(),sweep.hex(),'100','1000',lambda:calls.append('guard'),'synthetic-primary')
            before=db.read_bytes();result=read();self.assertEqual(result['lock']['spend_txid'],sweep.hex());self.assertGreaterEqual(len(calls),2);self.assertEqual(db.read_bytes(),before)
            observed=module.read_case_graph(db,bid.hex(),offer.hex(),lock.hex(),None,'100','1000',lambda:None,'synthetic-primary')
            self.assertEqual(observed['lock']['spend_txid'],sweep.hex())
            with self.assertRaises(ValueError):module.read_case_graph(db,bid.hex(),offer.hex(),lock.hex(),'5'*64,'100','1000',lambda:None,'synthetic-primary')
            for destination in ('synthetic-primary','',None):
                con=sqlite3.connect(db);con.execute('UPDATE xmr_swaps SET dest_bl=?',(destination,));con.commit();con.close();read()
            con=sqlite3.connect(db);con.execute('UPDATE xmr_swaps SET dest_bl=?',('other-primary',));con.commit();con.close()
            with self.assertRaises(ValueError):read()
            con=sqlite3.connect(db);con.execute('UPDATE xmr_swaps SET dest_bl=NULL');con.commit();con.close()
            for query,values in [('UPDATE bids SET amount=?',(101,)),('UPDATE bids SET was_received=?',(0,)),('UPDATE offers SET coin_from=?',(9,)),('UPDATE transactions SET spend_txid=?',(bytes(32),))]:
                con=sqlite3.connect(db);con.execute(query,values);con.commit();con.close()
                with self.assertRaises(ValueError):read()
                con=sqlite3.connect(db)
                if 'amount=' in query:con.execute('UPDATE bids SET amount=100')
                elif 'was_received=' in query:con.execute('UPDATE bids SET was_received=1')
                elif 'coin_from=' in query:con.execute('UPDATE offers SET coin_from=3')
                else:con.execute('UPDATE transactions SET spend_txid=?',(sweep,))
                con.commit();con.close()

class GraphOpenedObjectTests(SelectedFixture):
    def test_live_wal_and_replaced_database_objects(self):
        import os
        import shutil
        import sqlite3
        import subprocess
        import sys
        import tempfile
        writer_code = """import os,sqlite3,sys
os.umask(0o077)
c=sqlite3.connect(sys.argv[1]);c.execute('PRAGMA journal_mode=WAL')
c.executescript("CREATE TABLE kv_int(key TEXT,value INTEGER); INSERT INTO kv_int VALUES ('db_version',40),('db_data_version',10); CREATE TABLE offers(offer_id BLOB,protocol_version INTEGER,coin_from INTEGER,coin_to INTEGER,amount_from INTEGER,amount_to INTEGER,bid_reversed INTEGER); CREATE TABLE bids(bid_id BLOB,offer_id BLOB,amount INTEGER,amount_to INTEGER,was_sent INTEGER,was_received INTEGER); CREATE TABLE xmr_swaps(bid_id BLOB,b_lock_tx_id BLOB,dest_bl TEXT); CREATE TABLE transactions(bid_id BLOB,tx_type INTEGER,txid BLOB,spend_txid BLOB);")
bid,offer,lock,sweep=(bytes.fromhex(x*n) for x,n in [('1',56),('2',56),('3',64),('4',64)])
c.execute('INSERT INTO offers VALUES (?,?,?,?,?,?,?)',(offer,7,3,9,100,1000,0));c.execute('INSERT INTO bids VALUES (?,?,?,?,?,?)',(bid,offer,100,1000,0,1));c.execute('INSERT INTO xmr_swaps VALUES (?,?,?)',(bid,lock,None));c.execute('INSERT INTO transactions VALUES (?,?,?,?)',(bid,12,lock,sweep));c.commit();print('ready',flush=True);sys.stdin.read();c.close()
"""
        with tempfile.TemporaryDirectory() as directory:
            db=Path(directory).resolve()/'case.db'
            writer=subprocess.Popen([sys.executable,'-I','-B','-c',writer_code,str(db)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
            try:
                self.assertEqual(writer.stdout.readline().strip(),'ready')
                read=lambda:module.read_case_graph(db,'1'*56,'2'*56,'3'*64,'4'*64,'100','1000',lambda:None,'synthetic-primary')
                wal=Path(str(db)+'-wal');wal_before=wal.read_bytes()
                self.assertEqual(read()['lock']['spend_txid'],'4'*64)
                self.assertEqual(wal.read_bytes(),wal_before)
                original_connect=sqlite3.connect
                leaked=[]
                def leaking_connect(*args,**kwargs):
                    connection=original_connect(*args,**kwargs)
                    class Wrapped:
                        def __getattr__(self,name):return getattr(connection,name)
                        def close(self):
                            wanted=db.stat()
                            for fd,identity in module._descriptor_snapshot().items():
                                if identity==(wanted.st_dev,wanted.st_ino):
                                    leaked.append(os.dup(fd));break
                            connection.close()
                    return Wrapped()
                try:
                    with patch.object(sqlite3,'connect',side_effect=leaking_connect):
                        with self.assertRaises(ValueError):read()
                    self.assertTrue(leaked)
                finally:
                    for fd in leaked:os.close(fd)
                for suffix in ('','-wal','-shm'):
                    target=Path(str(db)+suffix);saved=Path(str(target)+'.saved');fake=Path(str(target)+'.fake')
                    shutil.copyfile(target,fake);fake.chmod(0o600)
                    def swapped_connect(*args,**kwargs):
                        target.rename(saved);fake.rename(target)
                        try:
                            connection=original_connect(*args,**kwargs)
                            if suffix=='':
                                target.unlink();saved.rename(target)
                                return connection
                            class Wrapped:
                                def __getattr__(self,name):return getattr(connection,name)
                                def execute(self,sql,*params):
                                    try:return connection.execute(sql,*params)
                                    finally:
                                        if sql.startswith('SELECT key,value') and saved.exists():
                                            target.unlink();saved.rename(target)
                            return Wrapped()
                        except BaseException:
                            if saved.exists():
                                target.unlink(missing_ok=True);saved.rename(target)
                            raise
                    try:
                        with patch.object(sqlite3,'connect',side_effect=swapped_connect):
                            with self.assertRaises((ValueError,sqlite3.Error)):read()
                    finally:
                        if saved.exists():target.unlink(missing_ok=True);saved.rename(target)
                        fake.unlink(missing_ok=True)
            finally:
                writer.stdin.close();writer.wait(timeout=5);writer.stdout.close()

class CheckedSourceTests(unittest.TestCase):
    def test_bounded_source_refuses_growth_truncation_expiry_and_oversize(self):
        import hashlib
        import os
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory).resolve()/'source';original=b'a'*(1048576+32)
            digest=hashlib.sha256(original).hexdigest()
            path.write_bytes(original)
            identity,raw=module._checked_source(path,digest,len(original),time.monotonic()+5,True)
            self.assertEqual(raw,original);self.assertEqual(identity[1],path.stat().st_ino)
            with self.assertRaises(ValueError):module._checked_source(path,digest,len(original)-1,time.monotonic()+5)
            with self.assertRaises(ValueError):module._checked_source(path,digest,len(original),time.monotonic()-1)
            for mutation in ('grow','truncate'):
                path.write_bytes(original);real_read=os.read;changed=[]
                def read(fd,size):
                    result=real_read(fd,size)
                    if not changed:
                        changed.append(True)
                        if mutation=='grow':
                            with path.open('ab') as stream:stream.write(b'x')
                        else:
                            with path.open('r+b') as stream:stream.truncate(1)
                    return result
                with patch.object(module.os,'read',side_effect=read):
                    with self.assertRaises(ValueError):module._checked_source(path,digest,len(original),time.monotonic()+5)
                self.assertTrue(changed)

class WorkerTests(SelectedFixture):
    def setUp(self):
        super().setUp()
        import subprocess,tempfile
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        root=Path(__file__).resolve().parents[2];self.worker=Path(self.temp.name).resolve()/'worker.mjs'
        subprocess.run([str(root/'node_modules/.bin/esbuild'),str(root/'packages/e2e/fixtures/stock-wow-credit-worker.ts'),'--bundle','--platform=node','--format=esm','--target=node22','--outfile='+str(self.worker)],cwd=root,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)

    def test_unknown_worker_result_and_guard_failure_clear_private_buffer(self):
        import hashlib
        import shutil
        import resource
        resource.setrlimit(resource.RLIMIT_CORE,(0,resource.getrlimit(resource.RLIMIT_CORE)[1]))
        root=Path(__file__).resolve().parents[2];node=Path(shutil.which('node')).resolve();worker=self.worker
        digest=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
        key=bytearray(range(32))
        with self.assertRaises(ValueError):
            module.run_fixed_credit_worker(node,digest(node),worker,digest(worker),root,b'{}',key,time.monotonic()+5,lambda:None)
        self.assertTrue(all(value==0 for value in key))
        key=bytearray(range(32))
        def refused():raise ValueError('fixed_guard_refusal')
        with self.assertRaises(ValueError):
            module.run_fixed_credit_worker(node,digest(node),worker,digest(worker),root,b'{}',key,time.monotonic()+5,refused)
        self.assertTrue(all(value==0 for value in key))

    def test_replaced_bundle_executes_only_checked_bytes_and_refuses_readback(self):
        import hashlib
        import shutil
        import resource
        resource.setrlimit(resource.RLIMIT_CORE,(0,resource.getrlimit(resource.RLIMIT_CORE)[1]))
        root=Path(__file__).resolve().parents[2];node=Path(shutil.which('node')).resolve();digest=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
        original=Path(self.temp.name)/'original';replacement=Path(self.temp.name)/'replacement'
        def script(marker):return ('import {readFileSync,writeFileSync} from "node:fs";readFileSync(0);writeFileSync('+json.dumps(str(marker))+',"done");process.stdout.write(JSON.stringify({ok:true,receipt:{}}));').encode()
        self.worker.write_bytes(script(original));expected=digest(self.worker);old=module._checked_bundle
        def replace_after_check(*args):
            result=old(*args);self.worker.write_bytes(script(replacement));return result
        key=bytearray(range(32))
        with patch.object(module,'_checked_bundle',side_effect=replace_after_check):
            with self.assertRaises(ValueError):
                module.run_fixed_credit_worker(node,digest(node),self.worker,expected,root,b'{}',key,time.monotonic()+5,lambda:None)
        self.assertTrue(original.exists());self.assertFalse(replacement.exists());self.assertTrue(all(value==0 for value in key))

    def test_lost_owner_retires_spawned_worker_and_clears_buffer(self):
        import hashlib
        import shutil
        import resource
        import subprocess
        import os
        resource.setrlimit(resource.RLIMIT_CORE,(0,resource.getrlimit(resource.RLIMIT_CORE)[1]))
        root=Path(__file__).resolve().parents[2];node=Path(shutil.which('node')).resolve();worker=self.worker;digest=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
        key=bytearray(range(32));children=[];calls=[];original=subprocess.Popen
        def spawn(*args,**kwargs):
            child=original(*args,**kwargs);children.append(child);self.assertEqual(os.getpgid(child.pid),os.getpgrp());return child
        def guard():
            calls.append(1)
            if len(calls)>1:raise ValueError('owner_lost')
        with patch.object(subprocess,'Popen',side_effect=spawn):
            with self.assertRaises(ValueError):
                module.run_fixed_credit_worker(node,digest(node),worker,digest(worker),root,b'{}',key,time.monotonic()+5,guard)
        self.assertEqual(len(children),1);self.assertIsNotNone(children[0].poll());self.assertTrue(all(value==0 for value in key))

class DaemonTests(SelectedFixture):
    def fixture(self):
        tx='1'*64;tip='2'*64;calls=[]
        info={'status':'OK','nettype':'mainnet','untrusted':False,'height':110,'top_block_hash':tip}
        class Fixed(module.ReceiptDaemonRpc):
            def _request(self,path,body):
                calls.append((path,body))
                if path=='/get_info':return dict(info)
                if path=='/get_transactions':return {'status':'OK','txs':[{'tx_hash':tx,'in_pool':False,'block_height':100,'as_hex':'0102','output_indices':[1,2]}]}
                height=body['params']['height'];return {'result':{'status':'OK','block_header':{'height':height,'hash':tip if height==109 else '3'*64},'blob':'0102'}}
        old=SimpleNamespace(rpc_result=lambda result,identity:result['result']);client=Fixed(p,old,{'host':'127.0.0.1','port':1234},p.Budget(time.time()+60),lambda:None)
        return client,tx,tip,calls,info
    def test_fixed_transaction_and_block_sequence(self):
        client,tx,tip,calls,_=self.fixture();result=client.collect(tx)
        self.assertEqual([v[0] for v in calls],['/get_info','/get_transactions','/json_rpc','/json_rpc','/get_info'])
        self.assertEqual(calls[1][1],{'txs_hashes':[tx],'decode_as_json':False,'prune':False});self.assertEqual(result['evidence']['transaction'],tx);self.assertEqual(result['evidence']['tip_hash'],tip);self.assertEqual(result['evidence']['blocks'][0]['height'],100);self.assertEqual(result['daemonBefore'],result['daemonAfter'])
    def test_actual_fixed_http_body_uses_only_selected_daemon_routes(self):
        tx='1'*64;tip='2'*64;calls=[]
        class Connection:
            def __init__(self,host,port,timeout):self.host=host;self.port=port;self.sock=None;self.path=None;self.body=None
            def connect(self):self.sock=object()
            def request(self,method,path,body,headers):
                calls.append((self.host,self.port,method,path,json.loads(body)));self.path=path;self.body=json.loads(body)
            def getresponse(self):
                if self.path=='/get_info':value={'status':'OK','nettype':'mainnet','untrusted':False,'height':110,'top_block_hash':tip}
                elif self.path=='/get_transactions':value={'status':'OK','txs':[{'tx_hash':tx,'in_pool':False,'block_height':100,'as_hex':'0102','output_indices':[1,2]}]}
                else:
                    height=self.body['params']['height'];value={'result':{'status':'OK','block_header':{'height':height,'hash':tip if height==109 else '3'*64},'blob':'0102'}}
                return SimpleNamespace(status=200,read=lambda:json.dumps(value).encode())
            def close(self):self.sock=None
        old=SimpleNamespace(BoundedResponse=http.client.HTTPResponse,rpc_result=lambda value,identity:value['result']);budget=p.Budget(time.time()+60)
        client=module.ReceiptDaemonRpc(p,old,{'host':'127.0.0.1','port':1234},budget,lambda:None)
        with patch.object(module.http.client,'HTTPConnection',Connection):result=client.collect(tx)
        self.assertEqual([row[3] for row in calls],['/get_info','/get_transactions','/json_rpc','/json_rpc','/get_info'])
        self.assertTrue(all(row[:3]==('127.0.0.1',1234,'POST') for row in calls));self.assertEqual(budget.requests,5);self.assertEqual(result['evidence']['transaction'],tx)

    def test_unknown_or_changed_tip_and_invalid_transaction_refuse(self):
        client,tx,_,calls,info=self.fixture();info['untrusted']=True
        with self.assertRaises(p.Refusal):client.collect(tx)
        self.assertEqual(len(calls),1)
        client,_,_,calls,_=self.fixture()
        with self.assertRaises(p.Refusal):client.collect('x'*64)
        self.assertEqual(calls,[])
        client,tx,_,calls,info=self.fixture();original=client._request
        def change(path,body):
            if path=='/get_info' and len(calls)==4:info['top_block_hash']='4'*64
            return original(path,body)
        client._request=change
        with self.assertRaises(p.Refusal):client.collect(tx)

if __name__=='__main__':unittest.main()
