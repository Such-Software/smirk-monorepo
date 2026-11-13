"""Closed source and real disposable process/FIFO checks. No operational custody."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import pty
import signal
import struct
import subprocess
import sys
import stat
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    value=importlib.util.module_from_spec(spec);sys.modules[name]=value;spec.loader.exec_module(value);return value
m=module('remote_parent_test',ROOT/'scripts/controlled-browser-stock-funding-remote-controller.py')
r=module('remote_reader_test',ROOT/'packages/e2e/scripts/native-ltc-recovery-password.py')
SOURCE='a'*40; REVIEW='b'*64
CHOICE={'extensionId':'a'*32,'profileIdentitySha256':'c'*64}
RECORD={'pins':{'sourceCommit40':SOURCE},'cli':{'selection':'fixed-synthetic-cli'}}
FRAME=struct.pack('>I',25)+b'synthetic-public-password'

def ready():
    return {'schema':1,'kind':'controlled-stock-funding-remote-ready','mode':'funding','purpose':m.PURPOSE,
        'sourceCommit':SOURCE,'reviewSha256':REVIEW,'extensionId':CHOICE['extensionId'],
        'profileIdentitySha256':CHOICE['profileIdentitySha256'],'passwordFrame':'be32-utf8-password-v1','financialAuthority':False}

def result():
    return {'schema':1,'kind':'controlled-stock-funding-remote-result','mode':'funding','purpose':m.PURPOSE,
        'sourceCommit':SOURCE,'reviewSha256':REVIEW,'ok':True,'cause':'none','reports':[{'operationId':'operation-1','status':'submitted_unconfirmed','txid':'e'*64}],
        'settlementVerified':False,'financialAuthority':False,'retirement':{'schema':1,
        'kind':'retained-funding-browser-retirement','directChildTerminal':True,'groupAbsent':True,
        'cdpDisconnected':True,'callbackTerminal':True,'originalProfileRetained':True,'normalExit':True,
        'signals':[],'executableSha256':'d'*64,'retirementErrors':0,'terminal':True,'processGroup':4321}}

class Guards(unittest.TestCase):
    def setUp(self):m.CANCELED=False
    def test_source_null_precedes_owner_platform_arguments_and_private_input(self):
        with patch.object(m.importlib.util,'spec_from_file_location',side_effect=AssertionError('owner import')):
            for args in ([],['--run'],['--unlock-local']):
                with self.assertRaises(m.Refusal):m.main(args)
        with patch.object(r,'read_owned',return_value=b'null'),patch.object(r,'stock_source_pins',side_effect=AssertionError('runtime')):
            with self.assertRaises(r.Refusal):r.stock_local_binding()
    def test_selection_rejects_other_purpose_and_partial_or_caller_grants(self):
        for value in (None,{}, {'purpose':'native-ltc-cancellation'}, {'schema':1,'purpose':r.STOCK_PURPOSE}):
            with patch.object(r,'read_owned',return_value=json.dumps(value).encode()):
                with self.assertRaises(r.Refusal):r.stock_selection()
    def selection_row(self, review=REVIEW):
        return {'schema':1,'purpose':r.STOCK_PURPOSE,'remoteReviewSha256':review,
                'walletFingerprint':'1'*64,'nodeSha256':'2'*64,'pythonSha256':'3'*64,
                'readerSha256':m.digest(r.Path(r.__file__).read_bytes()),'consumerSha256':'5'*64,
                'extensionId':'a'*32,'profileIdentitySha256':'6'*64}
    def test_finite_selection_requires_exact_unique_review_and_validates_every_entry(self):
        rows=[self.selection_row(digit*64) for digit in ('a','b','c','d')]
        with patch.object(r,'read_owned',return_value=json.dumps(rows).encode()):
            for row in rows:self.assertEqual(r.stock_selection(row['remoteReviewSha256']),row)
            for missing in (None,'f'*64,'bad'):
                with self.assertRaises(r.Refusal):r.stock_selection(missing)
        with patch.object(r,'read_owned',return_value=json.dumps(rows[0]).encode()):
            self.assertEqual(r.stock_selection(),rows[0])
            self.assertEqual(r.stock_selection(rows[0]['remoteReviewSha256']),rows[0])
            with self.assertRaises(r.Refusal):r.stock_selection(rows[1]['remoteReviewSha256'])
        bads=[[],rows+[self.selection_row('e'*64)],[rows[0],rows[0]],
              [rows[0],dict(rows[1],purpose='native-ltc-cancellation')],
              [rows[0],dict(rows[1],walletFingerprint='bad')],
              [rows[0],dict(rows[1],extra='grant')], [rows[0],None]]
        for bad in bads:
            with self.subTest(value=bad),patch.object(r,'read_owned',return_value=json.dumps(bad).encode()), \
                    patch.object(r,'stock_source_pins',side_effect=AssertionError('source acquired')):
                with self.assertRaises(r.Refusal):r.stock_local_binding(rows[0]['remoteReviewSha256'])
    def test_actual_reader_loader_selects_review_without_owner_or_profile_access(self):
        with tempfile.TemporaryDirectory()as directory:
            root=Path(directory).resolve();reader=root/'packages/e2e/scripts/native-ltc-recovery-password.py'
            reader.parent.mkdir(parents=True);reader.write_bytes(Path(r.__file__).read_bytes())
            selection=root/'scripts/controlled-browser-stock-funding-password-selection.json'
            selection.parent.mkdir();rows=[self.selection_row(digit*64)for digit in ('a','b','c')]
            selection.write_text(json.dumps(rows))
            with patch.object(m,'SELECTION_PATH',selection),patch.object(m,'READER',reader):
                for row in rows:
                    loaded,chosen=m.selected_reader(row['remoteReviewSha256'])
                    self.assertEqual(chosen,row)
                    self.assertIsNone(loaded._STOCK_OWNER)
                    self.assertEqual(loaded.stock_selection(row['remoteReviewSha256']),row)
                with patch.object(m.importlib.util,'spec_from_file_location',side_effect=AssertionError('reader loaded')):
                    for missing in (None,'f'*64):
                        with self.assertRaises(m.Refusal):m.selected_reader(missing)
                    selection.write_text(json.dumps([rows[0],rows[0]]))
                    with self.assertRaises(m.Refusal):m.selected_reader(rows[0]['remoteReviewSha256'])
    def test_private_getter_rebinds_the_exact_retained_review_not_first_row(self):
        rows=[self.selection_row('a'*64),self.selection_row('b'*64)]
        retained={'selection':rows[1]};raw=json.dumps(retained).encode()
        def read(path,*_args,**_kwargs):return json.dumps(rows).encode() if path==r.STOCK_SELECTION else raw
        with patch.object(r,'read_owned',side_effect=read), \
                patch.object(r,'stock_local_binding',return_value=(object(),{},retained))as binding, \
                patch.object(r,'stock_channel',side_effect=r.Refusal('synthetic_channel_closed')):
            with self.assertRaises(r.Refusal):r.stock_main(['--stock-read','--preflight-file','/tmp/public.json',
                '--preflight-sha256',m.digest(raw),'--password-fifo','/tmp/public.fifo'])
            binding.assert_called_once_with(rows[1]['remoteReviewSha256'])
        with patch.object(r,'stock_local_binding',side_effect=r.Refusal('synthetic_currentness'))as binding:
            with self.assertRaises(r.Refusal):r.read_in_session(object(),{},retained,1,stock=True)
            binding.assert_called_once_with(rows[1]['remoteReviewSha256'])

    def test_stock_platform_refuses_before_source_and_profile(self):
        with patch.object(r.sys,'platform','darwin'),patch.object(r,'git',side_effect=AssertionError('source')):
            with self.assertRaises(r.Refusal):r.stock_source_pins({})
    def test_stock_wrong_channel_precedes_profile_and_cli(self):
        owner=types.SimpleNamespace(require_protected_profile=lambda:self.fail('profile'))
        record={'selection':{'remoteReviewSha256':REVIEW}};row={}
        with patch.object(r,'stock_local_binding',return_value=(owner,row,record)):
            with self.assertRaises(r.Refusal):r.read_in_session(owner,row,record,1,stock=True)
    def test_named_gate_actual_argument_is_fixed_commit_not_python(self):
        with tempfile.TemporaryDirectory()as d:
            root=Path(d);(root/'scripts/lib').mkdir(parents=True)
            (root/'scripts/lib/reviewed-production-preflight.sh').write_text('such_fleet_run_reviewed_smirk_test_wallet_custody_phase_a() { printf \'%s\\n\' "$@"; }\n')
            reader=types.SimpleNamespace(STOCK_FLEET=root,STOCK_FLEET_COMMIT='8f7e42b1ab411548635a3b3c2fb35235a828f40a')
            value=subprocess.check_output(m.phase_a_command(reader),env=m.clean_environment(),text=True).splitlines()
            self.assertEqual(value[-1],reader.STOCK_FLEET_COMMIT)
            self.assertNotIn(str(m.PYTHON),value)
    def test_environment_never_inherits_vault_or_interpreter_preloads(self):
        with patch.dict(os.environ,{'BW_SESSION':'synthetic','NODE_OPTIONS':'synthetic','PYTHONPATH':'synthetic','SSH_AUTH_SOCK':'synthetic'},clear=True):
            self.assertFalse(set(m.clean_environment())&{'BW_SESSION','NODE_OPTIONS','PYTHONPATH','SSH_AUTH_SOCK'})
            with patch.object(m,'phase_a_agent_socket',return_value='/run/user/1000/gcr/ssh'):
                self.assertEqual(m.clean_environment(ssh=True)['SSH_AUTH_SOCK'],'/run/user/1000/gcr/ssh')
    def test_public_phase_a_has_no_private_descriptor_arguments(self):
        calls=[]
        reader=types.SimpleNamespace(STOCK_FLEET=Path('/tmp/fixed-public-fleet'),STOCK_FLEET_COMMIT=SOURCE)
        with patch.object(m,'clean_environment',return_value={}),patch.object(m,'preflight',side_effect=lambda argv,*rest:calls.append(argv)):
            m.phase_a(reader,RECORD,Path('/tmp/public-review.json'),REVIEW)
        self.assertEqual(calls[-1],[str(m.NODE),str(m.CONSUMER),'--check','--review','/tmp/public-review.json','--expect-review',REVIEW])
        self.assertIn('--password-fd',m.node_command(Path('/tmp/public-review.json'),REVIEW))

    def test_phase_a_agent_requires_exact_physical_local_socket_and_private_parents(self):
        from types import SimpleNamespace
        def metadata(path):
            private = str(path) in ('/run/user/1000','/run/user/1000/gcr')
            return SimpleNamespace(st_mode=(stat.S_IFSOCK | 0o666) if path == m.PHASE_A_AGENT_SOCKET else stat.S_IFDIR | (0o700 if private else 0o755),
                                   st_uid=1000 if private or path == m.PHASE_A_AGENT_SOCKET else 0, st_nlink=1)
        with patch.object(m.sys,'platform','linux'),patch.object(m.os,'getuid',return_value=1000),patch.object(Path,'resolve',return_value=m.PHASE_A_AGENT_SOCKET):
            with patch.object(Path,'lstat',autospec=True,side_effect=metadata),patch.dict(os.environ,{'SSH_AUTH_SOCK':'caller-selected-forwarded-socket'}):
                self.assertEqual(m.phase_a_agent_socket(),'/run/user/1000/gcr/ssh')
                self.assertEqual(m.clean_environment(ssh=True)['SSH_AUTH_SOCK'],'/run/user/1000/gcr/ssh')
                self.assertNotIn('SSH_AUTH_SOCK',m.clean_environment())
                self.assertNotIn('SSH_AUTH_SOCK',m.clean_environment(cli='fixed-public-selection'))
            for fault in ('missing','file','symlink','owner','links','parent_writable','parent_symlink','parent_owner'):
                def broken(path):
                    row=metadata(path)
                    if path == m.PHASE_A_AGENT_SOCKET:
                        if fault=='missing':raise FileNotFoundError()
                        if fault=='file':row.st_mode=stat.S_IFREG|0o600
                        if fault=='symlink':row.st_mode=stat.S_IFLNK|0o777
                        if fault=='owner':row.st_uid=123
                        if fault=='links':row.st_nlink=2
                    if path == m.PHASE_A_AGENT_SOCKET.parent:
                        if fault=='parent_writable':row.st_mode=stat.S_IFDIR|0o777
                        if fault=='parent_symlink':row.st_mode=stat.S_IFLNK|0o777
                        if fault=='parent_owner':row.st_uid=0
                    return row
                with self.subTest(fault=fault),patch.object(Path,'lstat',autospec=True,side_effect=broken):
                    with self.assertRaises(m.Refusal):m.clean_environment(ssh=True)
            with patch.object(m.os,'getuid',return_value=0):
                with self.assertRaises(m.Refusal):m.phase_a_agent_socket()
            with patch.object(m.sys,'platform','darwin'):
                with self.assertRaises(m.Refusal):m.phase_a_agent_socket()

    @unittest.skipUnless(sys.platform.startswith('linux'),'fixed local agent metadata is Linux-only')
    def test_actual_linux_phase_a_agent_socket_metadata_without_agent_request(self):
        with patch.dict(os.environ,{'SSH_AUTH_SOCK':'ignored-forwarded-socket'}):
            selected=m.phase_a_agent_socket()
            self.assertEqual(selected,str(m.PHASE_A_AGENT_SOCKET))
            self.assertEqual(m.clean_environment(ssh=True)['SSH_AUTH_SOCK'],selected)
            self.assertNotIn('SSH_AUTH_SOCK',m.clean_environment())

    def test_ready_requires_exact_source_review_profile_purpose(self):
        m.ready_matches(ready(),CHOICE,RECORD,REVIEW)
        for key,value in [('schema',True),('purpose','other'),('profileIdentitySha256','e'*64),('reviewSha256','f'*64),('sourceCommit','e'*40),('financialAuthority',True),('extra',None)]:
            with self.subTest(key=key),self.assertRaises(m.Refusal):m.ready_matches(dict(ready(),**{key:value}),CHOICE,RECORD,REVIEW)
    def test_public_bridge_only_known_canonical_actions_and_one_sequence(self):
        for operation in ('admit','prepare','outcome'):
            body={'schema':1,'operation':operation,'payload':{}}
            if operation=='outcome':body['outcome']='unknown'
            req={'schema':1,'kind':'funding-bridge-request','id':1,'request':m.canonical(body).decode()}
            m.request_matches(req,1)
            for wrong in (0,2,17,True):
                with self.assertRaises(m.Refusal):m.request_matches(dict(req,id=wrong),1)
        for body in ({'schema':1,'operation':'rpc','payload':{}},{'schema':1,'operation':'admit','payload':{},'password':'synthetic'}):
            with self.assertRaises(m.Refusal):m.request_matches({'schema':1,'kind':'funding-bridge-request','id':1,'request':m.canonical(body).decode()},1)
        with self.assertRaises(m.Refusal):m.decode(b'{"id":1,"id":2}')
    def test_reply_and_result_cannot_claim_authority_or_unknown_retirement_success(self):
        m.reply_matches({'schema':1,'kind':'funding-bridge-reply','id':1,'reply':{'ok':False,'cause':'refused'}},1)
        with self.assertRaises(m.Refusal):m.reply_matches({'schema':1,'kind':'funding-bridge-reply','id':2,'reply':{'ok':True,'value':{}}},1)
        m.result_matches(result(),CHOICE,RECORD,REVIEW,'d'*64,['operation-1'])
        for change in ({'financialAuthority':True},{'retirement':None},{'reports':[{'operationId':'one','status':'confirmed','txid':None}]}):
            with self.assertRaises(m.Refusal):m.result_matches(dict(result(),**change),CHOICE,RECORD,REVIEW,'d'*64,['operation-1'])
        failed=dict(result(),ok=False,cause='frame_refused',retirement=None)
        m.result_matches(failed,CHOICE,RECORD,REVIEW,'d'*64,['operation-1'])
        failed['reports']=[]
        failed['retirement']={'schema':1,'kind':'retained-funding-browser-not-started','browserAttempted':False,'terminal':True}
        m.result_matches(failed,CHOICE,RECORD,REVIEW,'d'*64,['operation-1'])
    def test_success_rejects_each_inconsistent_browser_retirement_constituent(self):
        for key in ('directChildTerminal','groupAbsent','cdpDisconnected','callbackTerminal','originalProfileRetained','normalExit'):
            value=result();value['retirement'][key]=False
            with self.subTest(key=key),self.assertRaises(m.Refusal):m.result_matches(value,CHOICE,RECORD,REVIEW,'d'*64,['operation-1'])

    def test_browser_process_group_is_typed_and_success_requires_owned_group(self):
        for group in (None,True,False,0,1,-2,2.5,'4321',2147483648):
            value=result();value['retirement']['processGroup']=group
            with self.subTest(group=group),self.assertRaises(m.Refusal):
                m.result_matches(value,CHOICE,RECORD,REVIEW,'d'*64,['operation-1'])
        value=result();del value['retirement']['processGroup']
        with self.assertRaises(m.Refusal):m.result_matches(value,CHOICE,RECORD,REVIEW,'d'*64,['operation-1'])
        value=result();value.update(ok=False,cause='launch_refused',reports=[])
        value['retirement'].update(processGroup=None,normalExit=False,terminal=False)
        m.result_matches(value,CHOICE,RECORD,REVIEW,'d'*64,['operation-1'])

    def test_result_success_and_failure_are_bound_to_original_operation_order(self):
        for change in ({'cause':'some_failure'},{'reports':[]},
                {'reports':[{'operationId':'foreign','status':'submitted_unconfirmed','txid':'e'*64}]},
                {'reports':[{'operationId':'operation-1','status':'refused_or_unknown','txid':None}]}):
            with self.assertRaises(m.Refusal):m.result_matches(dict(result(),**change),CHOICE,RECORD,REVIEW,'d'*64,['operation-1'])
        failed=dict(result(),ok=False,cause='partial_unknown')
        m.result_matches(failed,CHOICE,RECORD,REVIEW,'d'*64,['operation-1','operation-2'])
        failed['reports']*=2
        with self.assertRaises(m.Refusal):m.result_matches(failed,CHOICE,RECORD,REVIEW,'d'*64,['operation-1','operation-2'])

    def test_actual_public_pipe_eof_and_early_byte_revoke_wait(self):
        for data in (b'',b'x'):
            rd,wr=os.pipe()
            try:
                m.quiet_public_bridge(rd)
                if data:os.write(wr,data)
                os.close(wr);wr=None
                with self.assertRaises(m.Refusal)as caught:m.quiet_public_bridge(rd)
                self.assertEqual(caught.exception.cause,'public_bridge_early_input'if data else'public_bridge_closed_before_handoff')
            finally:
                os.close(rd)
                if wr is not None:os.close(wr)

    @unittest.skipUnless(sys.platform.startswith('linux'), 'Actual Linux anonymous-pipe fd3 owner path')
    def test_actual_parent_eof_or_early_byte_retires_owned_node_group(self):
        for public_input in (b'',b'x'):
            with tempfile.TemporaryDirectory()as d:
                root=Path(d).resolve();driver=root/'driver.py'
                node_code='import sys,time;print('+repr(json.dumps(ready()))+',flush=True);time.sleep(60)'
                code="""import importlib.util,json,sys
from pathlib import Path
spec=importlib.util.spec_from_file_location('actual_parent',PARENT)
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
record=RECORD_VALUE;choice=CHOICE_VALUE;review={'maxRunMs':1000,'chromiumSha256':'d'*64}
class Reader:
 def stock_local_binding(self,expected=None):return None,None,record
reader=Reader();path=Path(RUN_ROOT)/'review.json'
m.bind=lambda *a:(None,None,record,review)
m.phase_a=lambda *a:None
m.public_operations=lambda *a:['operation-1']
m.review_binding=lambda *a:review
m.process_identity=lambda pid,*a,**k:{'pid':pid}
m.node_command=lambda *a:[sys.executable,'-I','-B','-c',NODE_CODE]
try:m.execute(reader,choice,path,REVIEW_VALUE)
except m.Refusal as error:
 print(error.cause,file=sys.stderr);raise SystemExit(1)
raise SystemExit(9)
"""
                prefix='PARENT='+repr(str(m.__file__))+'\nRECORD_VALUE='+repr(RECORD)+'\nCHOICE_VALUE='+repr(CHOICE)+'\nRUN_ROOT='+repr(str(root))+'\nNODE_CODE='+repr(node_code)+'\nREVIEW_VALUE='+repr(REVIEW)+'\n'
                driver.write_text(prefix+code)
                completed=subprocess.run([sys.executable,'-I','-B',str(driver)],input=public_input,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=m.clean_environment(),timeout=15)
                self.assertEqual(completed.returncode,1,completed.stderr.decode())
                self.assertTrue(completed.stdout,completed.stderr.decode())
                self.assertEqual(json.loads(completed.stdout),ready())
                self.assertIn(b'public_bridge_',completed.stderr)
                run=root/'password-parent';launch=json.loads((run/'parent-launch.json').read_text())
                terminal=json.loads((run/'node-retirement.json').read_text())
                self.assertTrue(terminal['groupKnown']);self.assertTrue(terminal['groupRetired']);self.assertTrue(terminal['forced'])
                self.assertTrue(m.group_absent(launch['node']['pid']))
                self.assertTrue((run/'private-handoff-refused.json').exists())
                self.assertFalse((run/'password-handoff.json').exists())

    def test_public_wait_covers_both_admitted_windows_without_changing_private_work(self):
        # Mac private-frame maximum40 minutes, then Linux unlock30/read5/cleanup2.
        self.assertGreaterEqual(m.PUBLIC_READY_WAIT_SECONDS,40*60+1800+300+120)
        self.assertLessEqual(m.PUBLIC_READY_WAIT_SECONDS,80*60)

    def test_frame_has_exact_bound_and_no_second_value(self):
        m.password_frame(bytearray(FRAME))
        for value in (FRAME+b'x',FRAME+FRAME,struct.pack('>I',0),struct.pack('>I',1)+b'\xff',struct.pack('>I',1)+b'\n'):
            with self.assertRaises(m.Refusal):m.password_frame(bytearray(value))
    def test_actual_fifo_mode_and_regular_file_refusal(self):
        with tempfile.TemporaryDirectory()as d:
            path=Path(d).resolve()/'channel';path.write_text('public')
            with self.assertRaises(m.Refusal):m.fifo(path,os.O_RDONLY)
            path.unlink();os.mkfifo(path,0o600);fd=m.fifo(path,os.O_RDWR);os.close(fd)
            os.chmod(path,0o644)
            with self.assertRaises(m.Refusal):m.fifo(path,os.O_RDONLY)
    def test_read_source_refuses_links_growth_and_unsafe_mode(self):
        with tempfile.TemporaryDirectory()as d:
            path=Path(d).resolve()/'source';path.write_bytes(b'public');path.chmod(0o600)
            self.assertEqual(m.read_source(path,6),b'public')
            with self.assertRaises(m.Refusal):m.read_source(path,5)
            link=path.with_name('link');link.symlink_to(path)
            with self.assertRaises(m.Refusal):m.read_source(link,10)
            path.chmod(0o666)
            with self.assertRaises(m.Refusal):m.read_source(path,10)
    def test_real_system_image_hash_streamed_and_changed_source_refuses(self):
        path=Path(sys.executable).resolve()
        self.assertEqual(r.stock_image(path,128*1024*1024),m.digest(path.read_bytes()))
        with self.assertRaises(r.Refusal):r.stock_image(path,1)
    def test_child_failure_has_owned_group_retirement(self):
        child=m.Child([sys.executable,'-I','-B','-c','import time;time.sleep(60)'],m.clean_environment())
        terminal=child.retire()
        self.assertTrue(terminal['forced']);self.assertTrue(terminal['groupKnown']);self.assertTrue(terminal['groupRetired'])
        self.assertTrue(m.group_absent(child.process.pid))
    def test_group_uncertainty_or_reappearance_never_reauthorizes_signals(self):
        for values in ([True,False,True],[True,None,True]):
            sequence=iter(values);probe=m.GroupObservation(lambda:next(sequence))
            rows=[probe.observe() for _ in values]
            self.assertFalse(rows[-1]['known']);self.assertFalse(rows[-1]['maySignal'])
    @unittest.skipUnless(sys.platform.startswith('linux'), 'Linux /proc identity, other guards and PTY run on both platforms')
    def test_linux_actual_own_pid_identity_and_wrong_argv_image(self):
        with patch.object(m,'PYTHON',Path(sys.executable)):
            first=m.process_identity(os.getpid())
            sum(i*i for i in range(100000))
            self.assertEqual(m.process_identity(os.getpid()),first)
            with self.assertRaises(m.Refusal):m.process_identity(os.getpid(),['not-this-command'])
            with self.assertRaises(m.Refusal):m.process_identity(os.getpid(),expected_image=Path('/bin/sh'))

    def test_reopened_channel_requires_the_exact_live_parent_node_and_wrapper_group(self):
        with tempfile.TemporaryDirectory()as d:
            root=Path(d).resolve();run=root/'password-parent';run.mkdir(mode=0o700)
            path=root/'review.json';path.write_bytes(b'{}');path.chmod(0o600);expected=m.digest(b'{}')
            preflight=run/'password-preflight.json';channel=run/'password.fifo';os.mkfifo(channel,0o600)
            keep=os.open(channel,os.O_RDONLY|os.O_NONBLOCK)
            parent={'pid':10001};node={'pid':10002};operator={'pid':10003,'group':10003,'session':10003}
            wrapper={'pid':10004,'ppid':10003,'group':10004,'session':10004,'image':'gate-python'}
            launch={'schema':1,'purpose':r.STOCK_PURPOSE,'reviewSha256':expected,'sourceCommit':SOURCE,
                'reviewPath':str(path),'parent':parent,'node':node,'phaseAComplete':True}
            binding={'schema':1,'phase':'operator-ready','reviewSha256':expected,'operator':operator,'wrapper':wrapper}
            m.write_record(run/'parent-launch.json',launch);m.write_record(run/'local-owner-binding.json',binding)
            record={'selection':{'remoteReviewSha256':expected},'pins':{'sourceCommit40':SOURCE}}
            identities={10001:parent,10002:node,10003:operator,10004:dict(wrapper,image='wrapper-shell')}
            ctl=types.SimpleNamespace(command=lambda *a:[],node_command=lambda *a:[],fifo=m.fifo,
                process_identity=lambda pid,*a,**k:identities[pid])
            def paths(value):return root if value=='/home/jw/Build' else Path(value)
            try:
                with patch.object(r,'Path',side_effect=paths),patch.object(r.os,'getpgrp',return_value=10004):
                    fd=r._stock_bound_fifo(ctl,preflight,channel,record);os.close(fd)
                    for pid in (10001,10002,10003,10004):
                        old=identities[pid];identities[pid]=dict(old,startTicks='changed')
                        with self.subTest(pid=pid),self.assertRaises(r.Refusal):r._stock_bound_fifo(ctl,preflight,channel,record)
                        identities[pid]=old
                    with self.assertRaises(r.Refusal):r._stock_bound_fifo(ctl,preflight,root/'other.fifo',record)
                    with self.assertRaises(r.Refusal):r._stock_bound_fifo(ctl,preflight,channel,dict(record,selection={'remoteReviewSha256':'0'*64}))
                with patch.object(r,'Path',side_effect=paths),patch.object(r.os,'getpgrp',return_value=999):
                    with self.assertRaises(r.Refusal):r._stock_bound_fifo(ctl,preflight,channel,record)
            finally:os.close(keep)

    def test_legacy_cancellation_still_owns_its_selection_and_fixed_custody(self):
        with patch.object(r,'source_selection',side_effect=r.Refusal('legacy_closed'))as legacy, \
                patch.object(r,'stock_local_binding',side_effect=AssertionError('stock acquired')):
            with self.assertRaises(r.Refusal):r.main(['--read'])
            legacy.assert_called_once()
        self.assertNotEqual(r.FLEET_COMMIT,r.STOCK_FLEET_COMMIT)
        self.assertEqual(r.ENROLLMENT_SHA256,'ecc13f67837541e0d2b5c02d2500b428d06429d874dd3bce9969c802c54e3463')

    def test_existing_alice_getter_checks_scope_fields_revision_and_fingerprint(self):
        guid='00000000-0000-0000-0000-000000000001'
        row={'reviewedAdminIds':[guid],'organizationId':guid,'collectionId':guid}
        class Owner:
            PURPOSES={'alice':{'title':r.TITLE,'collection':r.COLLECTION,'fields':('mnemonic','native_profile_password_v1')}}
            def __init__(self):
                self.changed=False;self.fingerprint='1'*64;self.extra=False;self.scope=True
                self.item={'id':guid,'revisionDate':'2026-11-09T00:00:00Z','fields':{'mnemonic':'public synthetic mnemonic placeholder','native_profile_password_v1':'synthetic-public-password'}}
            def observe_scope(self,call,admins):
                return {'organizationId':guid,'aclQualified':self.scope,'collection':{'name':r.COLLECTION,'organizationId':guid,'id':guid}}
            def guarded_scope(self,call,row,collection):r.need(self.scope,'test_scope')
            def target_item(self,call,spec,scope):return copy.deepcopy(self.item)
            def exact_item(self,item,spec,scope,values=None):
                r.need(set(item['fields'])==set(spec['fields']) and not self.extra,'test_fields')
                r.need(values is None or item['fields']==values,'test_values')
                return dict(item['fields'])
            def public_fingerprint(self,value):return self.fingerprint
            def decode(self,raw):return json.loads(raw)
            def call(self,args):
                if args==['sync']:return b''
                r.need(args==['get','item',guid],'test_command')
                value=copy.deepcopy(self.item)
                if self.changed:value['revisionDate']='2026-11-09T00:00:01Z'
                return json.dumps(value).encode()
        owner=Owner();value=r.read_alice(owner,owner.call,row,'1'*64)
        try:self.assertEqual(value,b'synthetic-public-password')
        finally:value[:]=b'\0'*len(value)
        for key,value in [('changed',True),('fingerprint','2'*64),('extra',True),('scope',False)]:
            owner=Owner();setattr(owner,key,value)
            with self.subTest(key=key),self.assertRaises(r.Refusal):r.read_alice(owner,owner.call,row,'1'*64)

    def test_failed_or_unknown_wrapper_receipt_withholds_actual_private_pipe(self):
        for terminal in ({'exit':1,'groupKnown':True,'groupRetired':True,'forced':False},
                         {'exit':0,'groupKnown':True,'groupRetired':True,'forced':True},
                         {'exit':0,'groupKnown':False,'groupRetired':False,'forced':False}):
            with tempfile.TemporaryDirectory()as d:
                root=Path(d);run=root/'password-parent';run.mkdir()
                for name in ('operator-control.fifo','operator-ack.fifo','password.fifo'):os.mkfifo(run/name,0o600)
                actor={'pid':10001,'group':10001,'session':10001};wrapper={'pid':10002,'group':10002,'session':10002,'ppid':10001}
                messages=iter([{'schema':1,'phase':'operator-ready','reviewSha256':REVIEW,'operator':actor,'wrapper':wrapper},
                    {'schema':1,'phase':'reader-retired','reviewSha256':REVIEW,'operator':actor,'wrapper':wrapper,'terminal':terminal}])
                node=types.SimpleNamespace(poll=lambda:None,process=types.SimpleNamespace(poll=lambda:None),buffers={'out':b'','err':b''})
                reader=types.SimpleNamespace(stock_local_binding=lambda expected=None:(None,None,RECORD))
                rd,wr=os.pipe();public_rd,public_wr=os.pipe()
                try:
                    with patch.object(m.Lines,'read',side_effect=lambda *a,**k:next(messages)), \
                            patch.object(m,'process_identity',side_effect=lambda pid,*a,**k:actor if pid==10001 else wrapper), \
                            patch.object(m,'review_binding',return_value={}),patch.object(m,'gone',return_value=True), \
                            patch.object(m,'group_absent',return_value=True):
                        with self.assertRaises(m.Refusal):m.receive_local(reader,CHOICE,RECORD,{},root/'review',REVIEW,node,wr,run,public_rd)
                    wr=None;self.assertEqual(os.read(rd,1028),b'')
                    self.assertFalse((run/'password-handoff.json').exists())
                finally:
                    os.close(rd);os.close(public_rd);os.close(public_wr)
                    if wr is not None:
                        try:os.close(wr)
                        except OSError:pass

    def test_terminal_is_required_before_local_fork(self):
        with patch.object(m.os,'fork',side_effect=AssertionError('fork')):
            with self.assertRaises(m.Refusal):m.local_session(lambda:None)

class RealPrivateHandoff(unittest.TestCase):
    def test_real_two_window_pty_fifo_and_wrapper_retirement_before_delivery(self):
        self.handoff(False)
    def test_frame_written_before_failed_wrapper_is_never_delivered(self):
        self.handoff(True)
    def test_pinned_portable_timeout_fifo_reopen_preserves_real_handoff(self):
        portable=Path('/Users/jw/src/such-fleet-macos-owned-build-execution-20261109/scripts/lib/portable-timeout.py') if sys.platform=='darwin' else Path('/home/jw/src/such-fleet-controlled-browser-funding-20261109/scripts/lib/portable-timeout.py')
        if not portable.is_file():self.skipTest('Exact separately owned Fleet timeout fixture is not installed')
        self.assertEqual(m.digest(portable.read_bytes()),'ad76798c71a6cfe30bfec789f1d4a62796defe0a39c5ae7c9a87bc2af4cd1630')
        self.handoff(False,portable)
    def handoff(self, fail_wrapper, portable=None):
        # Product admission is modeled; actual local launcher, owned actor, gated wrapper,
        # PTY, three FIFOs and private consumer pipe execute the production lifecycle.
        with tempfile.TemporaryDirectory()as d:
            root=Path(d).resolve();run=root/'password-parent';run.mkdir(mode=0o700)
            path=root/'review.json';path.write_text('{}');path.chmod(0o600)
            for name in ('operator-control.fifo','operator-ack.fifo','password.fifo'):os.mkfifo(run/name,0o600)
            review={'maxRunMs':1000};m.write_record(run/'password-preflight.json',RECORD)
            # The test-only platform projection reads only PIDs created by this test.
            def identity(pid,expected_argv=None,expected_image=None):
                value=subprocess.check_output(['/bin/ps','-p',str(pid),'-o','ppid=,pgid=,lstart='],text=True).strip().split()
                m.need(len(value)>=7,'synthetic_process_absent')
                return {'pid':pid,'ppid':int(value[0]),'group':int(value[1]),'session':os.getsid(pid),
                        'startTicks':' '.join(value[2:]),'image':str(Path(sys.executable).resolve())}
            reader=types.SimpleNamespace(read_owned=lambda p,*a,**k:p.read_bytes(),stock_local_binding=lambda expected=None:(None,None,RECORD),
                STOCK_FLEET=root,progress_phase_valid=lambda p:p=='password-frame-written')
            original_child=m.Child
            wrapper_code="import os,struct,sys; assert sys.stdin.isatty(); assert sys.stdin.buffer.readline()==b'public-pty-input\\n'; v=b'synthetic-public-password';fd=os.open(sys.argv[1],os.O_WRONLY|os.O_NOFOLLOW);os.write(fd,struct.pack('>I',len(v))+v);os.close(fd);print('{\"schema\":1,\"state\":\"reader-progress\",\"phase\":\"password-frame-written\"}',flush=True)"
            if fail_wrapper: wrapper_code+=';raise SystemExit(7)'
            class TestChild(original_child):
                def __init__(self,argv,env,**kwargs):
                    if str(argv[0]).endswith('vaultwarden-ops-session.sh'):
                        argv=[sys.executable,'-I','-B','-c',wrapper_code,str(run/'password.fifo')]
                        if portable is not None:argv=[sys.executable,'-I','-B',str(portable),'10s',*argv]
                    super().__init__(argv,env,**kwargs)
            node=original_child([sys.executable,'-I','-B','-c','import time;time.sleep(60)'],m.clean_environment())
            master,slave=pty.openpty();launcher=None;received=bytearray();readfd,writefd=os.pipe();public_rd,public_wr=os.pipe()
            def consume():
                while True:
                    data=os.read(readfd,2048)
                    if not data:break
                    received.extend(data)
                os.close(readfd)
            sink=threading.Thread(target=consume)
            try:
                with patch.object(m,'PYTHON',Path(sys.executable)),patch.object(m,'process_identity',side_effect=identity),\
                        patch.object(m,'bind',return_value=(None,None,RECORD,review)),patch.object(m,'review_binding',return_value=review),\
                        patch.object(m,'Child',TestChild):
                    launch={'schema':1,'purpose':m.PURPOSE,'reviewSha256':REVIEW,'sourceCommit':SOURCE,
                        'reviewPath':str(path),'parent':identity(os.getpid()),'node':identity(node.process.pid),'phaseAComplete':True}
                    m.write_record(run/'parent-launch.json',launch)
                    launcher=os.fork()
                    if launcher==0:
                        os.close(master);os.close(readfd);os.close(writefd)
                        os.dup2(slave,0);os.dup2(slave,2);os.close(slave)
                        # Don't leave parent-owned consumer streams inherited in the local terminal.
                        for stream in (node.process.stdout,node.process.stderr):stream.close()
                        node.selector.close()
                        try:
                            with m.cancellation():m.local_session(lambda:m.unlock_local(reader,CHOICE,path,REVIEW))
                        except BaseException:os._exit(1)
                        os._exit(0)
                    os.close(slave);slave=None;sink.start();os.write(master,b'public-pty-input\n')
                    transfer=writefd;writefd=None
                    if fail_wrapper:
                        with self.assertRaises((m.Refusal,subprocess.CalledProcessError,OSError)):
                            m.receive_local(reader,CHOICE,RECORD,review,path,REVIEW,node,transfer,run,public_rd)
                    else:m.receive_local(reader,CHOICE,RECORD,review,path,REVIEW,node,transfer,run,public_rd)
                    _,status=os.waitpid(launcher,0);launcher=None
                    self.assertEqual(os.waitstatus_to_exitcode(status),1 if fail_wrapper else 0)
                    sink.join(3);self.assertFalse(sink.is_alive());self.assertEqual(received,b'' if fail_wrapper else FRAME)
                    if fail_wrapper:
                        self.assertFalse((run/'password-handoff.json').exists())
                        receipt=json.loads((run/'private-handoff-refused.json').read_text())
                        self.assertTrue(receipt['operatorRetired']);self.assertTrue(receipt['wrapperRetired'])
                    else:
                        receipt=json.loads((run/'password-handoff.json').read_text())
                        self.assertTrue(receipt['operatorRetired']);self.assertFalse(receipt['wrapperRetirement']['forced'])
                        self.assertTrue(receipt['wrapperRetirement']['groupRetired'])
                    self.assertFalse(receipt['passwordIncluded'])
                    for f in run.glob('*.json'):self.assertNotIn(b'synthetic-public-password',f.read_bytes())
            finally:
                node.retire()
                if launcher is not None:
                    try:os.kill(launcher,signal.SIGTERM)
                    except ProcessLookupError:pass
                    os.waitpid(launcher,0)
                for fd in (master,slave,writefd,public_rd,public_wr):
                    if fd is not None:
                        try:os.close(fd)
                        except OSError:pass
                if sink.is_alive():sink.join(3)

if __name__=='__main__':unittest.main()
