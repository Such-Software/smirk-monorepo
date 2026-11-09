"""Inert streams exercise actual framing, notifications, bounds and refusal."""
import hashlib
import importlib.util
import sys
from pathlib import Path
import unittest
from unittest.mock import patch

P=Path(__file__).resolve().parents[1]/'lib/basicswap-electrum-inventory.py'
s=importlib.util.spec_from_file_location('bounded_electrum_test',P)
e=importlib.util.module_from_spec(s);s.loader.exec_module(e)
CANARY='PRIVATE_ELECTRUM_ERROR_CANARY'
HEADER={'height':100,'hex':'01'*80}
NOTICE={'jsonrpc':'2.0','method':'blockchain.headers.subscribe','params':[HEADER]}


def wire(*values):return b''.join(e.canonical(v)+b'\n' for v in values)


class Budget:
    def __init__(self):self.calls=0;self.bytes=0;self.active=True;self.maximum=8*1024*1024
    def check(self):
        if not self.active:raise TimeoutError('synthetic_deadline')
        return 1
    def call(self):self.check();self.calls+=1
    def add(self,data):
        self.check();self.bytes+=len(data)
        if self.bytes>self.maximum:raise ValueError('synthetic_byte_bound')


class Stream:
    def __init__(self,data=b'',fragment=4096):self.data=bytearray(data);self.fragment=fragment;self.sent=bytearray();self.closed=False;self.reads=0
    def send(self,data):self.sent.extend(data);return len(data)
    def recv(self,size):
        self.reads+=1;n=min(size,self.fragment,len(self.data));data=bytes(self.data[:n]);del self.data[:n];return data
    def settimeout(self,_):pass
    def close(self):self.closed=True
    def getpeercert(self,binary_form):return b'public-test-certificate'


class TransportTests(unittest.TestCase):
    def client(self,data,fragment=4096,guard=lambda:None):
        budget=Budget();client=e.Electrum({'host':'test.invalid','port':50002,'certificate_sha256':hashlib.sha256(b'public-test-certificate').hexdigest()},budget,guard)
        client.stream=Stream(data,fragment);return client,budget

    def test_notification_before_response_in_same_read_and_fragmented(self):
        for fragment in (1,4096):
            with self.subTest(fragment=fragment):
                client,budget=self.client(wire(NOTICE,{'jsonrpc':'2.0','id':1,'result':HEADER}),fragment)
                self.assertEqual(client.request('blockchain.headers.subscribe',[]),HEADER)
                self.assertEqual(client.notifications,1);self.assertEqual(budget.calls,1)
                self.assertEqual(client.stream.sent.count(b'\n'),1)

    def test_buffered_notice_before_later_exact_response(self):
        data=wire({'id':1,'result':HEADER},NOTICE,{'id':2,'result':{'confirmed':7,'unconfirmed':0}})
        client,budget=self.client(data)
        client.request('blockchain.headers.subscribe',[])
        self.assertEqual(client.request('blockchain.scripthash.get_balance',['a'*64]),{'confirmed':7,'unconfirmed':0})
        self.assertEqual(budget.calls,2);self.assertEqual(client.stream.sent.count(b'\n'),2)

    def test_subscription_does_not_accept_arbitrary_notifications(self):
        variants=[dict(NOTICE,method='server.peers.subscribe'),dict(NOTICE,params=[]),
            dict(NOTICE,params=[dict(HEADER,height=True)]),dict(NOTICE,params=[dict(HEADER,hex='ff')]),
            dict(NOTICE,params=[dict(HEADER,extra=CANARY)]),dict(NOTICE,error={'code':1}),
            {k:v for k,v in NOTICE.items() if k!='jsonrpc'},dict(NOTICE,id=None)]
        for value in variants:
            with self.subTest(value=value):
                client,_=self.client(wire(value,{'id':1,'result':HEADER}))
                with self.assertRaises(e.Refusal) as caught:client.request('blockchain.headers.subscribe',[])
                self.assertNotIn(CANARY,e.public_cause(caught.exception));self.assertEqual(client.stream.sent.count(b'\n'),1)

    def test_notice_without_prior_subscription_refuses(self):
        client,_=self.client(wire(NOTICE,{'id':1,'result':[]}))
        with self.assertRaises(e.Refusal):client.request('blockchain.scripthash.listunspent',['a'*64])

    def test_wrong_or_string_or_boolean_id_is_not_skipped(self):
        for identifier in (2,'1',True,None):
            with self.subTest(identifier=identifier):
                client,_=self.client(wire({'id':identifier,'result':HEADER},{'id':1,'result':HEADER}))
                with self.assertRaises(e.Refusal):client.request('blockchain.headers.subscribe',[])
                self.assertEqual(client.stream.sent.count(b'\n'),1)

    def test_server_error_retains_only_numeric_code_without_retry(self):
        client,_=self.client(wire(NOTICE,{'jsonrpc':'2.0','id':1,'error':{'code':-32601,'message':CANARY,'data':CANARY}}, {'id':1,'result':HEADER}))
        with self.assertRaises(e.Refusal) as caught:client.request('blockchain.headers.subscribe',[])
        cause=e.public_cause(caught.exception)
        self.assertIn('-32601',cause);self.assertNotIn(CANARY,cause);self.assertEqual(client.stream.sent.count(b'\n'),1)

    def test_malformed_error_code_never_echoes_server_text(self):
        for code in (CANARY,True,2**31,None):
            client,_=self.client(wire({'id':1,'error':{'code':code,'message':CANARY}}))
            with self.assertRaises(e.Refusal) as caught:client.request('blockchain.headers.subscribe',[])
            self.assertNotIn(CANARY,e.public_cause(caught.exception))

    def test_json_malformed_duplicate_nonfinite_and_scalar_refuse(self):
        for raw in (b'{bad}\n',b'{"id":1,"id":1,"result":1}\n',b'{"id":1,"result":NaN}\n',b'[]\n'):
            client,_=self.client(raw)
            with self.assertRaises(e.Refusal):client.request('blockchain.headers.subscribe',[])

    def test_notification_count_is_connection_cumulative(self):
        client,_=self.client(wire(*([NOTICE]*e.MAX_NOTIFICATIONS),{'id':1,'result':HEADER},NOTICE,{'id':2,'result':[]}))
        client.request('blockchain.headers.subscribe',[])
        with self.assertRaises(e.Refusal):client.request('blockchain.scripthash.listunspent',['a'*64])
        self.assertEqual(client.stream.sent.count(b'\n'),2)

    def test_notification_byte_bound_counts_wire_whitespace(self):
        padded=b' '*e.MAX_NOTIFICATION_BYTES+e.canonical(NOTICE)+b'\n'
        client,_=self.client(padded+wire({'id':1,'result':HEADER}))
        with self.assertRaises(e.Refusal):client.request('blockchain.headers.subscribe',[])
        self.assertEqual(client.stream.sent.count(b'\n'),1)

    def test_no_response_after_notices_is_unknown_not_success(self):
        client,_=self.client(wire(NOTICE))
        with self.assertRaises(e.Refusal):client.request('blockchain.headers.subscribe',[])

    def test_aggregate_byte_deadline_and_owner_changes_stop_buffered_reads(self):
        client,budget=self.client(wire(NOTICE,{'id':1,'result':HEADER}));budget.maximum=5
        with self.assertRaises(ValueError):client.request('blockchain.headers.subscribe',[])
        for failure in ('deadline','owner'):
            client,budget=self.client(wire(NOTICE,{'id':1,'result':HEADER}))
            original=client._notification
            def notice(value,size):
                original(value,size)
                if failure=='deadline':budget.active=False
                else:client.guard=lambda:(_ for _ in ()).throw(PermissionError('synthetic_owner_changed'))
            client._notification=notice
            with self.assertRaises((TimeoutError,PermissionError)):client.request('blockchain.headers.subscribe',[])
            self.assertEqual(client.stream.sent.count(b'\n'),1)

    def test_line_bound_and_disabled_write_methods_refuse(self):
        client,_=self.client(b'x'*(e.MAX_LINE+1))
        with self.assertRaises(e.Refusal):client.request('blockchain.headers.subscribe',[])
        for method,params in [('blockchain.transaction.broadcast',['a'*64]),('blockchain.transaction.get',['a'*64,True]),('blockchain.headers.subscribe',[1])]:
            client,budget=self.client(b'')
            with self.assertRaises(e.Refusal):client.request(method,params)
            self.assertEqual(budget.calls,0);self.assertEqual(client.stream.sent,b'')

    def test_same_public_notification_stream_reproduces_legacy_refusal(self):
        helper_name = 'smirk_historical_stock_fixture'
        if helper_name not in sys.modules:
            helper_spec = importlib.util.spec_from_file_location(helper_name, Path(__file__).with_name('historical_stock_fixture.py'))
            helper = importlib.util.module_from_spec(helper_spec)
            sys.modules[helper_name] = helper
            helper_spec.loader.exec_module(helper)
        path = sys.modules[helper_name].historical_source('observe-basicswap-wallet-inventory.py')
        spec=importlib.util.spec_from_file_location('frozen_inventory_transport_test',path)
        old=importlib.util.module_from_spec(spec);spec.loader.exec_module(old)
        data=wire(NOTICE,{'id':1,'result':HEADER})
        legacy=old.Electrum({},Budget(),lambda:None);legacy.stream=Stream(data)
        with self.assertRaises(old.Refusal):legacy.request('blockchain.headers.subscribe',[])
        current,_=self.client(data)
        self.assertEqual(current.request('blockchain.headers.subscribe',[]),HEADER)
        self.assertEqual(legacy.stream.sent,current.stream.sent)

    def test_partial_writes_preserve_one_wire_request_and_recheck_owner(self):
        for revoke in (False,True):
            client,budget=self.client(wire({'id':1,'result':HEADER}));state={'active':True}
            def guard():
                if not state['active']:raise PermissionError('synthetic_owner_changed')
            def send(data):
                n=min(7,len(data));client.stream.sent.extend(data[:n])
                if revoke:state['active']=False
                return n
            client.guard=guard;client.stream.send=send
            if revoke:
                with self.assertRaises(PermissionError):client.request('blockchain.headers.subscribe',[])
                self.assertEqual(bytes(client.stream.sent),b'{"id":1')
            else:
                self.assertEqual(client.request('blockchain.headers.subscribe',[]),HEADER)
                self.assertEqual(client.stream.sent.count(b'\n'),1)
            self.assertEqual(budget.calls,1)

    def test_tls_pin_and_owner_checks_before_rpc(self):
        raw=Stream();tls=Stream();budget=Budget();guard=[]
        client=e.Electrum({'host':'test.invalid','port':50002,'certificate_sha256':'0'*64},budget,lambda:guard.append('checked'))
        context=type('TLS',(),{'wrap_socket':lambda _,sock,server_hostname:tls})()
        with patch.object(e.socket,'create_connection',return_value=raw),patch.object(e.ssl,'create_default_context',return_value=context):
            with self.assertRaises(e.Refusal):client.__enter__()
        self.assertTrue(tls.closed);self.assertEqual(tls.sent,b'');self.assertTrue(guard)


if __name__=='__main__':unittest.main()
