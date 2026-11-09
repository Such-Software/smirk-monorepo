#!/usr/bin/env python3
"""Closed Linux original-browser parent. Public SSH carries no custody values."""
from __future__ import annotations
import argparse
import contextlib
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import resource
import select
import selectors
import signal
import stat
import struct
import subprocess
import sys
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
READER = ROOT / 'packages/e2e/scripts/native-ltc-recovery-password.py'
CONSUMER = ROOT / 'scripts/controlled-browser-stock-funding-remote-owner.mjs'
SELECTION_PATH = ROOT / 'scripts/controlled-browser-stock-funding-password-selection.json'
NODE = Path('/usr/bin/node')
PYTHON = Path('/home/jw/src/such-fleet/.venv/bin/python')
GO = Path('/usr/local/go/bin/go')
PURPOSE = 'original-alice-browser-stock-funding'
BRIDGE_LIMIT = 4 * 1024 * 1024 + 128 * 1024
LINE_LIMIT = BRIDGE_LIMIT + 4096
TOTAL_LIMIT = 20 * LINE_LIMIT
PUBLIC_READY_WAIT_SECONDS = 80 * 60
PHASE_A_AGENT_SOCKET = Path('/run/user/1000/gcr/ssh')
CANCELED = False
PHASE_A = '''set -euo pipefail
set +x
source "$1/scripts/lib/reviewed-production-preflight.sh"
such_fleet_run_reviewed_smirk_test_wallet_custody_phase_a "$1" such-gitea master "$1/scripts/enroll-smirk-test-wallet-custody.py" "$2"
'''
GATE = '''import os,sys
fd=int(sys.argv[1]);value=os.read(fd,2);os.close(fd)
if value != b'1': raise SystemExit(125)
os.execvpe(sys.argv[2],sys.argv[2:],os.environ)
'''

class Refusal(Exception):
    def __init__(self, cause):
        super().__init__('Original browser coordination refused.')
        self.cause = cause

def need(value, cause):
    if not value: raise Refusal(cause)

def check_canceled():
    need(not CANCELED, 'operator_canceled')

@contextlib.contextmanager
def cancellation():
    global CANCELED
    CANCELED = False
    old = {}
    def stop(_number, _frame):
        global CANCELED
        CANCELED = True
    try:
        for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            old[number] = signal.signal(number, stop)
        yield
    finally:
        for number, handler in old.items(): signal.signal(number, handler)

def phase_a_agent_socket():
    # This is the existing Linux user's local agent, never a forwarded or caller-selected socket.
    need(sys.platform.startswith('linux') and os.getuid() == 1000, 'phase_a_agent_platform')
    try:
        for path in (Path('/'), Path('/run'), Path('/run/user'), Path('/run/user/1000'), PHASE_A_AGENT_SOCKET.parent):
            row = path.lstat()
            need(stat.S_ISDIR(row.st_mode) and row.st_uid in (0, 1000)
                 and not row.st_mode & 0o022, 'phase_a_agent_parent_custody')
            if path in (Path('/run/user/1000'), PHASE_A_AGENT_SOCKET.parent):
                need(row.st_uid == 1000 and stat.S_IMODE(row.st_mode) == 0o700, 'phase_a_agent_private_parent')
        row = PHASE_A_AGENT_SOCKET.lstat()
        need(stat.S_ISSOCK(row.st_mode) and row.st_uid == 1000 and row.st_nlink == 1
             and PHASE_A_AGENT_SOCKET.resolve(strict=True) == PHASE_A_AGENT_SOCKET, 'phase_a_agent_socket_custody')
    except FileNotFoundError as error:
        raise Refusal('phase_a_agent_socket_absent') from error
    except PermissionError as error:
        raise Refusal('phase_a_agent_socket_unreadable') from error
    except OSError as error:
        raise Refusal('phase_a_agent_socket_metadata_unknown') from error
    return str(PHASE_A_AGENT_SOCKET)


def clean_environment(*, ssh=False, cli=None):
    value = {k:os.environ[k] for k in ('HOME','LANG','LC_ALL','TERM','USER','LOGNAME','SSL_CERT_FILE') if k in os.environ}
    value.update(PATH=str(GO.parent)+':'+str(PYTHON.parent)+':/usr/bin:/bin',PYTHONDONTWRITEBYTECODE='1',PYTHONNOUSERSITE='1')
    if ssh: value['SSH_AUTH_SOCK'] = phase_a_agent_socket()
    if cli is not None: value['APP_TENANT_BW']=cli
    return value

def read_source(path, limit):
    need(path.is_absolute() and path.resolve(strict=True) == path, 'source_path')
    before = path.lstat()
    def identity(v):
        return (v.st_dev, v.st_ino, v.st_mode, v.st_uid, v.st_nlink,
                v.st_size, v.st_mtime_ns, v.st_ctime_ns)
    need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid()
         and before.st_nlink == 1 and not before.st_mode & 0o022
         and 0 < before.st_size <= limit, 'source_file')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        need(identity(os.fstat(fd)) == identity(before), 'source_changed')
        raw = bytearray()
        while len(raw) <= before.st_size:
            part = os.read(fd, min(65536, before.st_size + 1 - len(raw)))
            if not part: break
            raw.extend(part)
        need(len(raw) == before.st_size and identity(os.fstat(fd)) == identity(before)
             and identity(path.lstat()) == identity(before), 'source_changed')
        return bytes(raw)
    finally:
        os.close(fd)


def selected_choices():
    # NULL and malformed sets refuse before importing any owner or inspecting a profile.
    value=decode(read_source(SELECTION_PATH,16384))
    rows=value if type(value)is list else [value]
    need(0<len(rows)<=4,'source_closed')
    seen=set()
    for choice in rows:
        need(type(choice)is dict and choice.get('purpose')==PURPOSE
             and all(type(choice.get(key))is str and re.fullmatch('[0-9a-f]{64}',choice[key])
                     and choice[key]!='0'*64 for key in ('readerSha256','remoteReviewSha256')),'source_closed')
        need(choice['remoteReviewSha256']not in seen,'source_duplicate_review')
        seen.add(choice['remoteReviewSha256'])
    return rows


def selected_reader(expected=None):
    rows=selected_choices()
    if expected is None:
        need(len(rows)==1,'explicit_review_required');choice=rows[0]
    else:
        matches=[row for row in rows if row['remoteReviewSha256']==expected]
        need(len(matches)==1,'review_not_selected');choice=matches[0]
    source=read_source(READER,128*1024);need(hashlib.sha256(source).hexdigest()==choice['readerSha256'],'reader_source')
    spec=importlib.util.spec_from_file_location('fixed_remote_password_reader',READER)
    reader=importlib.util.module_from_spec(spec);sys.modules[spec.name]=reader
    exec(compile(source,str(READER),'exec'),reader.__dict__)
    need(reader.stock_selection(expected)==choice,'reader_selection')
    return reader,choice

def decode(raw):
    def pairs(rows):
        value={}
        for k,v in rows:
            need(k not in value and k!='__proto__','json_fields');value[k]=v
        return value
    try:return json.loads(raw,object_pairs_hook=pairs,parse_constant=lambda _:(_ for _ in()).throw(Refusal('json_number')))
    except (ValueError,UnicodeError,RecursionError):raise Refusal('json_invalid') from None

def canonical(v):return json.dumps(v,sort_keys=True,ensure_ascii=False,allow_nan=False,separators=(',',':')).encode()
def digest(raw):return hashlib.sha256(raw).hexdigest()

def write_record(path,value):
    raw=canonical(value);fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:need(os.write(fd,raw)==len(raw),'record_write');os.fsync(fd)
    finally:os.close(fd)
    fd=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)

class GroupObservation:
    """A vanished or uncertain group never regains signal authority."""
    def __init__(self, probe):
        self.probe, self.absent, self.uncertain, self.reappeared = probe, False, False, False
    def observe(self):
        try:
            present = self.probe()
            if type(present) is not bool:
                raise ValueError()
        except BaseException:
            self.uncertain = True
            return {'known': False, 'present': True, 'maySignal': False}
        if not present:
            self.absent = True
        elif self.absent:
            self.reappeared = True
        known = not self.uncertain and not self.reappeared
        return {'known': known, 'present': present,
                'maySignal': present and known and not self.absent}


class Child:
    """Reuse the recovery owner's bounded direct process-group lifecycle."""
    def __init__(self, argv, env, *, terminal=False, input_pipe=False, gated=False, pass_fds=(), output_limit=65536):
        self.output_limit = output_limit
        gate_read = gate_write = None
        try:
            if gated:
                gate_read, gate_write = os.pipe()
                argv = [str(PYTHON), '-I', '-B', '-c', GATE, str(gate_read), *argv]
            self.process = subprocess.Popen(argv, env=env, stdin=subprocess.PIPE if input_pipe
                else (None if terminal else subprocess.DEVNULL), stdout=subprocess.PIPE,
                stderr=None if terminal else subprocess.PIPE, start_new_session=True,
                pass_fds=tuple(pass_fds) + (() if gate_read is None else (gate_read,)))
        except BaseException:
            if gate_write is not None: os.close(gate_write)
            raise
        finally:
            if gate_read is not None: os.close(gate_read)
        self.gate_write = gate_write
        def probe():
            try: os.killpg(self.process.pid, 0)
            except ProcessLookupError: return False
            return True
        self.group = GroupObservation(probe)
        self.group.observe()
        self.selector = None
        self.buffers = {'out': bytearray(), 'err': bytearray()}
        self.total = 0
        try:
            self.selector = selectors.DefaultSelector()
            for stream, label in ((self.process.stdout, 'out'), (self.process.stderr, 'err')):
                if stream:
                    os.set_blocking(stream.fileno(), False)
                    self.selector.register(stream, selectors.EVENT_READ, label)
        except BaseException:
            terminal = self.retire()
            raise Refusal('child_setup_refused' if terminal['groupRetired']
                          else 'child_setup_retirement_unknown') from None
    def release(self):
        need(self.gate_write is not None, 'child_gate')
        try: need(os.write(self.gate_write, b'1') == 1, 'child_gate')
        finally:
            os.close(self.gate_write)
            self.gate_write = None
    def poll(self, wait=0.05):
        if self.selector is None:
            time.sleep(min(wait, 0.05))
            return
        for key, _ in self.selector.select(wait):
            raw = os.read(key.fd, 8192)
            if not raw:
                self.selector.unregister(key.fileobj)
                continue
            self.total += len(raw)
            need(self.total <= self.output_limit, 'child_output_bound')
            self.buffers[key.data].extend(raw)
    def drained(self):
        return self.process.poll() is not None and (self.selector is None or not self.selector.get_map())
    def group_gone(self):
        self.process.poll()
        row = self.group.observe()
        return row['known'] and not row['present']
    def signal_owned(self, number):
        self.process.poll()
        row = self.group.observe()
        if not row['maySignal']: return False
        try: os.killpg(self.process.pid, number)
        except ProcessLookupError: self.group.absent = True
        except OSError:
            self.group.uncertain = True
            return False
        return True
    def wait(self, seconds):
        end = time.monotonic() + seconds
        while not self.drained():
            check_canceled()
            need(time.monotonic() < end, 'child_deadline')
            self.poll()
        need(self.group_gone(), 'child_group_retained')
        return self.process.returncode
    def retire(self):
        if self.gate_write is not None:
            os.close(self.gate_write)
            self.gate_write = None
        forced = self.process.poll() is None or not self.group_gone()
        if forced: self.signal_owned(signal.SIGTERM)
        end = time.monotonic() + 40
        while (self.process.poll() is None or not self.group_gone()) and time.monotonic() < end:
            if self.group.uncertain or self.group.reappeared: break
            try: self.poll()
            except BaseException: break
        if self.process.poll() is None or not self.group_gone():
            self.signal_owned(signal.SIGKILL)
            try: self.process.wait(timeout=5)
            except subprocess.TimeoutExpired: pass
        gone = self.process.poll() is not None and self.group_gone()
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            if stream:
                try: stream.close()
                except OSError: gone = False
        if self.selector is not None: self.selector.close()
        for raw in self.buffers.values(): raw[:] = b'\0' * len(raw)
        return {'exit': self.process.returncode, 'groupKnown': not self.group.uncertain
                and not self.group.reappeared, 'groupRetired': gone, 'forced': forced}


def process_identity(pid, expected_argv=None, expected_image=None):
    try: return _process_identity(pid, expected_argv, expected_image)
    except (OSError, ValueError): raise Refusal('process_retired_or_changed') from None


def _process_identity(pid, expected_argv=None, expected_image=None):
    need(type(pid)is int and pid>1,'process_identity')
    root=Path('/proc')/str(pid)
    def read(name,maximum):
        with open(root/name,'rb',buffering=0)as f:raw=f.read(maximum+1)
        need(len(raw)<=maximum,'process_metadata_bound');return raw
    before=read('stat',8192);parts=before[before.rfind(b')')+2:].split()
    need(len(parts)>19 and int(before.split(b' ',1)[0])==pid,'process_metadata')
    info=(root/'stat').stat();need(info.st_uid==os.getuid(),'process_owner')
    image=os.readlink(root/'exe');need(expected_image is False or image==str((expected_image or PYTHON).resolve(strict=True)),'process_image')
    if expected_argv is not None:
        need(read('cmdline',16384)==b'\0'.join(str(x).encode()for x in expected_argv)+b'\0','process_arguments')
    after=read('stat',8192);later=after[after.rfind(b')')+2:].split()
    need(len(later)>19 and [parts[i] for i in (1,2,3,19)]==[later[i] for i in (1,2,3,19)]
         and later[0] not in (b'Z',b'X') and os.readlink(root/'exe')==image,'process_changed')
    return {'pid':pid,'ppid':int(parts[1]),'group':int(parts[2]),'session':int(parts[3]),'startTicks':int(parts[19]),'image':image}


def gone(pid):
    try:os.kill(pid,0)
    except ProcessLookupError:return True
    return False


def group_absent(pgid):
    try:os.killpg(pgid,0)
    except ProcessLookupError:return True
    return False


def node_command(path, expected):
    return [str(NODE),str(CONSUMER),'--fund','--review',str(path),'--expect-review',expected,'--password-fd','3']


def command(mode,review,review_sha):
    return [str(PYTHON),'-I','-B',str(Path(__file__).resolve()),mode,'--review',str(review),'--expect-review',review_sha]


def public_operations(reader, review):
    path = Path(review['publicReviewPath'])
    need(path.is_absolute() and Path('/home/jw/Build') in path.parents, 'public_review_path')
    raw = reader.read_owned(path, 65536, private=True)
    need(digest(raw) == review['publicReviewSha256'], 'public_review_changed')
    value = decode(raw)
    need(canonical(value) == raw and type(value) is dict and type(value.get('policy')) is dict,
         'public_review_shape')
    rows = value['policy'].get('operations')
    need(type(rows) is list and 0 < len(rows) <= 2, 'public_operation_scope')
    ids = []
    for row in rows:
        need(type(row) is dict and type(row.get('review')) is dict, 'public_operation_scope')
        identity = row['review'].get('operationId')
        need(type(identity) is str and re.fullmatch('[A-Za-z0-9._:-]{1,128}', identity), 'public_operation_identity')
        ids.append(identity)
    need(len(set(ids)) == len(ids), 'public_operation_duplicate')
    return ids


def review_binding(reader,choice,path,expected):
    need(path.is_absolute() and Path('/home/jw/Build') in path.parents,'review_path')
    raw=reader.read_owned(path,128*1024,private=True)
    need(digest(raw)==expected==choice['remoteReviewSha256'],'review_changed')
    review=decode(raw)
    fields={'schema','kind','purpose','reviewedAt','validUntil','maxRunMs','out','codeSha256','runtime','chromiumSha256','profileIdentity','originalArtifactSha256','addonDirectory','addonManifestSha256','publicReviewPath','publicReviewSha256','inputAssessmentPath','inputAssessmentSha256'}
    need(type(review)is dict and set(review)==fields and type(review['schema'])is int and review['schema']==1
         and review['kind']=='controlled-stock-funding-remote-review' and review['purpose']==PURPOSE,'review_scope')
    need(type(review['reviewedAt'])is int and type(review['validUntil'])is int
         and 0<review['reviewedAt']<review['validUntil']<=review['reviewedAt']+86400000,'review_window')
    need(type(review['maxRunMs'])is int and 1000<=review['maxRunMs']<=300000,'review_work_bound')
    need(Path(review['out'])==path.parent/'browser','review_output_scope')
    need(digest(canonical(review['profileIdentity']))==choice['profileIdentitySha256'],'review_profile_binding')
    public_operations(reader,review)
    return review


def bind(reader,choice,path,expected):
    need(not os.environ.get('BW_SESSION') and not os.environ.get('NODE_OPTIONS') and not os.environ.get('NODE_PATH'),'outside_session_required')
    need(sys.platform.startswith('linux') and Path.home()==Path('/home/jw'),'linux_owner_required')
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    owner,row,record=reader.stock_local_binding(expected)
    need(record['selection']==choice and record['purpose']==PURPOSE,'reader_purpose')
    review=review_binding(reader,choice,path,expected)
    need(review['reviewedAt']<=int(time.time()*1000)<review['validUntil'],'review_expired')
    return owner,row,record,review


def preflight(argv,env,seconds):
    child=None;caught=None
    try:
        child=Child(argv,env);need(child.wait(seconds)==0,'preflight_exit')
    except BaseException as error:caught=error
    finally:
        terminal=child.retire()if child else None
    if caught is not None: raise caught
    need(terminal and terminal['groupRetired'] and not terminal['forced'],'preflight_retirement')


def phase_a_command(reader):
    return ['/bin/bash','-c',PHASE_A,'stock-password-phase-a',str(reader.STOCK_FLEET),reader.STOCK_FLEET_COMMIT]


def phase_a(reader,record,path,expected):
    env=clean_environment(ssh=True,cli=record['cli']['selection'])
    preflight([str(reader.STOCK_FLEET/'scripts/vaultwarden-ops-session.sh'),'--check-available','--existing-account-only'],env,30)
    preflight([str(reader.STOCK_FLEET/'scripts/verify-protected-green-ssh.sh'),'--target','such-gitea/smirk-monorepo','--commit',record['pins']['sourceCommit40'],'--source-repo',str(ROOT)],env,120)
    preflight(phase_a_command(reader),env,600)
    preflight([str(NODE),str(CONSUMER),'--check','--review',str(path),'--expect-review',expected,'--password-fd','3'],clean_environment(),120)


def ready_matches(v,choice,record,review_sha):
    need(v=={'schema':1,'kind':'controlled-stock-funding-remote-ready','mode':'funding','purpose':PURPOSE,
        'sourceCommit':record['pins']['sourceCommit40'],'reviewSha256':review_sha,'extensionId':choice['extensionId'],
        'profileIdentitySha256':choice['profileIdentitySha256'],'passwordFrame':'be32-utf8-password-v1','financialAuthority':False}
        and type(v.get('schema'))is int,'node_ready_binding')


def request_matches(v,sequence):
    need(type(v)is dict and set(v)=={'schema','kind','id','request'} and type(v['schema'])is int and v['schema']==1
         and v['kind']=='funding-bridge-request' and type(v['id'])is int and v['id']==sequence and 1<=sequence<=16,'bridge_request_envelope')
    raw=v['request'];need(type(raw)is str and 0<len(raw.encode())<=BRIDGE_LIMIT,'bridge_request_bound')
    body=decode(raw);need(type(body)is dict and type(body.get('schema'))is int and body['schema']==1
        and body.get('operation')in ('admit','prepare','outcome') and type(body.get('payload'))is dict,'bridge_request_scope')
    need(set(body)==({'schema','operation','payload','outcome'}if body['operation']=='outcome'else{'schema','operation','payload'})
        and (body['operation']!='outcome'or body['outcome']in ('submitted','unknown')),'bridge_request_scope')
    need(canonical(body).decode()==raw,'bridge_request_canonical')


def reply_matches(v,sequence):
    need(type(v)is dict and set(v)=={'schema','kind','id','reply'} and type(v['schema'])is int and v['schema']==1
        and v['kind']=='funding-bridge-reply' and type(v['id'])is int and v['id']==sequence,'bridge_reply_envelope')
    row=v['reply'];need(type(row)is dict and type(row.get('ok'))is bool,'bridge_reply_scope')
    need(set(row)==({'ok','value'}if row['ok']else{'ok','cause'}),'bridge_reply_scope')
    if not row['ok']:need(type(row['cause'])is str and re.fullmatch('[a-z0-9_]{1,100}',row['cause']),'bridge_reply_cause')


def result_matches(v,choice,record,review_sha,chromium_sha,operation_ids):
    fields={'schema','kind','mode','purpose','sourceCommit','reviewSha256','ok','cause','reports','retirement','settlementVerified','financialAuthority'}
    need(type(v)is dict and set(v)==fields and type(v['schema'])is int and v['schema']==1 and v['kind']=='controlled-stock-funding-remote-result'
        and v['mode']=='funding' and v['purpose']==PURPOSE and v['sourceCommit']==record['pins']['sourceCommit40']
        and v['reviewSha256']==review_sha and type(v['ok'])is bool and v['settlementVerified']is False and v['financialAuthority']is False
        and type(v['cause'])is str and re.fullmatch('[a-z0-9_]{1,100}',v['cause']),'node_result_binding')
    need(type(v['reports'])is list and len(v['reports'])<=2,'node_reports_bound')
    for row in v['reports']:
        need(type(row)is dict and set(row)=={'operationId','status','txid'} and type(row['operationId'])is str
             and re.fullmatch('[A-Za-z0-9._:-]{1,128}',row['operationId']) and row['status']in ('submitted_unconfirmed','refused_or_unknown')
             and (row['txid']is None or type(row['txid'])is str and re.fullmatch('[0-9a-f]{64}',row['txid'])),'node_report_scope')
    need([row['operationId'] for row in v['reports']]==operation_ids[:len(v['reports'])],'node_report_order')
    if v['ok']:
        need(v['cause']=='none' and len(v['reports'])==len(operation_ids)>0
             and all(row['status']=='submitted_unconfirmed' and row['txid'] is not None for row in v['reports']),'node_success_reports')
    else:need(v['cause']!='none','node_failure_cause')
    t=v['retirement']
    if t is None:
        need(not v['ok'],'browser_retirement_unknown');return
    if t=={'schema':1,'kind':'retained-funding-browser-not-started','browserAttempted':False,'terminal':True}:
        need(not v['ok'] and not v['reports'] and type(t['schema'])is int,'browser_not_started_scope');return
    fields={'schema','kind','directChildTerminal','groupAbsent','cdpDisconnected','callbackTerminal','originalProfileRetained','normalExit','signals','executableSha256','retirementErrors','terminal','processGroup'}
    need(type(t)is dict and set(t)==fields and type(t['schema'])is int and t['schema']==1 and t['kind']=='retained-funding-browser-retirement'
         and (t['processGroup'] is None or type(t['processGroup'])is int and 1<t['processGroup']<=2147483647)
         and t['executableSha256']==chromium_sha and type(t['retirementErrors'])is int and t['retirementErrors']>=0,'browser_retirement_shape')
    for key in ('directChildTerminal','groupAbsent','cdpDisconnected','callbackTerminal','originalProfileRetained','normalExit','terminal'):need(type(t[key])is bool,'browser_retirement_shape')
    need(type(t['signals'])is list and len(t['signals'])<=3 and all(x in ('SIGINT','SIGTERM','SIGKILL')for x in t['signals']),'browser_retirement_shape')
    if v['ok']:need(all(t[k] for k in ('directChildTerminal','groupAbsent','cdpDisconnected','callbackTerminal','originalProfileRetained','normalExit','terminal'))
         and t['processGroup'] is not None and not t['retirementErrors'] and not t['signals'],'browser_retirement_unknown')


def public_write(fd,value,deadline):
    raw=canonical(value)+b'\n';need(len(raw)<=LINE_LIMIT,'public_frame_bound');offset=0
    os.set_blocking(fd,False)
    while offset<len(raw):
        check_canceled();need(time.monotonic()<deadline,'public_write_deadline')
        if not select.select([], [fd], [], .05)[1]:continue
        try:offset+=os.write(fd,memoryview(raw)[offset:])
        except BlockingIOError:continue


class Lines:
    def __init__(self,fd):self.fd=fd;self.buffer=bytearray();self.total=0
    def read(self,deadline,tick=lambda:None,maximum=LINE_LIMIT):
        while b'\n'not in self.buffer:
            check_canceled();need(time.monotonic()<deadline,'public_read_deadline');tick()
            if not select.select([self.fd],[],[],.05)[0]:continue
            chunk=os.read(self.fd,min(65536,maximum+1-len(self.buffer)));need(bool(chunk),'public_eof')
            self.total+=len(chunk);self.buffer.extend(chunk);need(len(self.buffer)<=maximum and self.total<=TOTAL_LIMIT,'public_frame_bound')
        line,_,rest=self.buffer.partition(b'\n');self.buffer[:]=rest;need(0<len(line)<maximum,'public_frame_bound');return decode(line)


def child_line(child,deadline,maximum=LINE_LIMIT):
    while b'\n'not in child.buffers['out']:
        check_canceled();need(time.monotonic()<deadline,'node_frame_deadline');child.poll()
        need(not child.buffers['err'] and len(child.buffers['out'])<=maximum,'node_output_scope')
        need(not child.drained()or b'\n'in child.buffers['out'],'node_eof')
    line,_,rest=child.buffers['out'].partition(b'\n');child.buffers['out'][:]=rest;need(0<len(line)<maximum,'node_frame_bound');return decode(line)


def fifo(path,flags):
    need(path.resolve(strict=True)==path,'private_fifo_path')
    before=path.lstat();need(stat.S_ISFIFO(before.st_mode) and before.st_uid==os.getuid() and stat.S_IMODE(before.st_mode)==0o600,'private_fifo')
    fd=os.open(path,flags|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        after=os.fstat(fd)
        need((before.st_dev,before.st_ino,before.st_mode,before.st_uid)==(after.st_dev,after.st_ino,after.st_mode,after.st_uid),'private_fifo_changed')
        return fd
    except BaseException:
        os.close(fd);raise


def password_frame(frame):
    need(4<=len(frame)<=1028,'password_frame_bound');size=struct.unpack('>I',frame[:4])[0]
    need(0<size<=1024 and len(frame)==size+4 and not any(v in frame[4:]for v in (0,10,13)),'password_frame_shape')
    try:frame[4:].decode('utf-8')
    except UnicodeError:raise Refusal('password_frame_encoding') from None


def ack(fd,value,deadline):
    need(value in (b'1',b'0'),'private_ack')
    while True:
        check_canceled();need(time.monotonic()<deadline,'private_ack_deadline')
        try:need(os.write(fd,value)==1,'private_ack');return
        except BlockingIOError:time.sleep(.05)


def await_ack(fd,deadline,check):
    while True:
        check_canceled();check();need(time.monotonic()<deadline,'private_ack_deadline')
        if select.select([fd],[],[],.05)[0]:
            value=os.read(fd,2);need(value==b'1','private_ack_refused');return


def read_progress(reader,child):
    while b'\n'in child.buffers['out']:
        line,_,rest=child.buffers['out'].partition(b'\n');child.buffers['out'][:]=rest;need(len(line)<=1024,'reader_progress_bound');v=decode(line)
        need(type(v)is dict and set(v)=={'schema','state','phase'} and type(v['schema'])is int and v['schema']==1
             and v['state']=='reader-progress' and reader.progress_phase_valid(v['phase']),'reader_progress_scope')
    need(len(child.buffers['out'])<=1024,'reader_progress_bound')


def run_directory(path):return path.parent/'password-parent'


def local_session(callback):
    need(sys.stdin.isatty() and sys.stderr.isatty(), 'local_operator_terminal_required')
    pid = os.fork()
    if pid == 0:
        try:
            os.setsid()
            callback()
        except BaseException as error:
            cause=error.cause if type(error)is Refusal else 'local_operator_unknown'
            print(json.dumps({'schema':1,'kind':'local-password-owner-refused','cause':cause,'financialAuthority':False}),file=sys.stderr,flush=True)
            os._exit(1)
        os._exit(0)
    # No secret or reader descriptor exists in this terminal launcher.
    status = None
    try:
        while status is None:
            found, value = os.waitpid(pid, os.WNOHANG)
            if found: status = value; break
            check_canceled();time.sleep(.05)
    except BaseException:
        # The actor owns the wrapper and handles cancellation before retiring.
        try: os.kill(pid, signal.SIGTERM)
        except ProcessLookupError: pass
        end = time.monotonic() + 50
        while time.monotonic() < end:
            found, value = os.waitpid(pid, os.WNOHANG)
            if found: status=value;break
            time.sleep(.05)
        raise
    need(os.waitstatus_to_exitcode(status) == 0 and group_absent(pid), 'local_operator_retirement_unknown')


def unlock_local(reader,choice,path,expected):
    need(sys.stdin.isatty() and sys.stderr.isatty(),'local_operator_terminal_required')
    owner,row,record,review=bind(reader,choice,path,expected);run=run_directory(path)
    launch=decode(reader.read_owned(run/'parent-launch.json',private=True))
    need(type(launch)is dict and set(launch)=={'schema','purpose','reviewSha256','sourceCommit','parent','node','reviewPath','phaseAComplete'}
         and type(launch['schema'])is int and launch['schema']==1 and launch['purpose']==PURPOSE and launch['reviewSha256']==expected
         and launch['reviewPath']==str(path) and launch['sourceCommit']==record['pins']['sourceCommit40'] and launch['phaseAComplete']is True,'local_launch_binding')
    parent_pid=launch['parent']['pid']
    def check():
        need(process_identity(parent_pid,command('--run',path,expected))==launch['parent'] and process_identity(launch['node']['pid'],node_command(path,expected),NODE)==launch['node'],'local_parent_changed')
    def revalidate():
        check()
        need(reader.stock_local_binding(expected)[2]==record and review_binding(reader,choice,path,expected)==review,'local_source_changed')
    revalidate();control=approval=None;wrapper=None;terminal=None
    try:
        control=fifo(run/'operator-control.fifo',os.O_RDWR);approval=fifo(run/'operator-ack.fifo',os.O_RDWR)
        preflight_path=run/'password-preflight.json';saved=reader.read_owned(preflight_path,private=True);need(decode(saved)==record,'local_preflight_changed')
        argv=[str(reader.STOCK_FLEET/'scripts/vaultwarden-ops-session.sh'),'--existing-account-only','--minutes','5','--',str(PYTHON),'-I','-B',str(READER),'--stock-read','--preflight-file',str(preflight_path),'--preflight-sha256',digest(saved),'--password-fifo',str(run/'password.fifo')]
        wrapper=Child(argv,clean_environment(cli=record['cli']['selection']),terminal=True,gated=True)
        own=process_identity(os.getpid(),command('--unlock-local',path,expected));wrapped=process_identity(wrapper.process.pid)
        need(own['group']==own['pid']==own['session'] and wrapped['ppid']==os.getpid() and wrapped['group']==wrapped['pid'],'wrapper_ownership')
        public_write(control,{'schema':1,'phase':'operator-ready','reviewSha256':expected,'operator':own,'wrapper':wrapped},time.monotonic()+5)
        await_ack(approval,time.monotonic()+60,check);revalidate();wrapper.release()
        deadline=time.monotonic()+1800+300+120
        while not wrapper.drained():
            check_canceled();need(time.monotonic()<deadline,'wrapper_deadline');check()
            if select.select([approval],[],[],0)[0]:need(os.read(approval,2)==b'1','local_parent_canceled');raise Refusal('unexpected_private_ack')
            wrapper.poll();read_progress(reader,wrapper)
        read_progress(reader,wrapper);need(not wrapper.buffers['out'],'reader_output_scope')
        terminal=wrapper.retire();wrapper=None
        need(terminal['exit']==0 and terminal['groupKnown'] and terminal['groupRetired'] and not terminal['forced'],'wrapper_retirement_unknown')
        revalidate();public_write(control,{'schema':1,'phase':'reader-retired','reviewSha256':expected,'operator':own,'wrapper':wrapped,'terminal':terminal},time.monotonic()+5)
        await_ack(approval,time.monotonic()+60,check)
    finally:
        if wrapper is not None:terminal=wrapper.retire()
        for fd in (control,approval):
            if fd is not None:
                try:os.close(fd)
                except OSError:pass
        if terminal is not None:write_record(run/'local-reader-retirement.json',{'schema':1,'purpose':PURPOSE,'reviewSha256':expected,'terminal':terminal,'financialAuthority':False})


def quiet_public_bridge(fd):
    # No reply exists before the private handoff. EOF or an early byte cancels it.
    if select.select([fd], [], [], 0)[0]:
        value = os.read(fd, 1)
        raise Refusal('public_bridge_closed_before_handoff' if not value else 'public_bridge_early_input')


def receive_local(reader,choice,record,review,path,expected,node,private_fd,run,public_fd):
    control=approval=password=keep=None
    frame=bytearray();operator=None;wrapped=None
    def current():
        quiet_public_bridge(public_fd)
        node.poll();need(node.process.poll()is None and not node.buffers['out'] and not node.buffers['err'],'node_not_waiting')
        if operator is not None:need(process_identity(operator['pid'],command('--unlock-local',path,expected))==operator,'operator_changed')
        while True:
            try:raw=os.read(password,1029)
            except BlockingIOError:break
            if not raw:break
            frame.extend(raw);need(len(frame)<=1028,'password_frame_bound')
    def revalidate():
        current()
        need(reader.stock_local_binding(expected)[2]==record and review_binding(reader,choice,path,expected)==review,'delivery_source_changed')
    try:
        control=fifo(run/'operator-control.fifo',os.O_RDWR);approval=fifo(run/'operator-ack.fifo',os.O_RDWR)
        password=fifo(run/'password.fifo',os.O_RDONLY);keep=fifo(run/'password.fifo',os.O_WRONLY)
        channel=Lines(control)
        revalidate();end=time.monotonic()+PUBLIC_READY_WAIT_SECONDS
        hello=channel.read(end,current,4096)
        need(type(hello)is dict and set(hello)=={'schema','phase','reviewSha256','operator','wrapper'} and type(hello['schema'])is int and hello['schema']==1 and hello['phase']=='operator-ready' and hello['reviewSha256']==expected,'operator_ready')
        operator=hello['operator'];wrapped=hello['wrapper'];revalidate()
        need(operator['group']==operator['pid']==operator['session'],'operator_group')
        need(process_identity(wrapped['pid'])==wrapped and wrapped['ppid']==operator['pid'] and wrapped['group']==wrapped['pid']==wrapped['session'],'wrapper_ownership')
        write_record(run/'local-owner-binding.json',hello);ack(approval,b'1',time.monotonic()+5)
        retired=channel.read(end,current,4096)
        need(type(retired)is dict and set(retired)=={'schema','phase','reviewSha256','operator','wrapper','terminal'} and type(retired['schema'])is int and retired['schema']==1 and retired['phase']=='reader-retired' and retired['reviewSha256']==expected
             and retired['operator']==operator and retired['wrapper']==wrapped,'reader_retirement_binding')
        terminal=retired['terminal'];need(type(terminal)is dict and type(terminal.get('exit'))is int and terminal=={'exit':0,'groupKnown':True,'groupRetired':True,'forced':False} and gone(wrapped['pid']) and group_absent(wrapped['group']),'reader_retirement_unknown')
        os.close(keep);keep=None;current()
        try:need(os.read(password,1)==b'','private_writer_retained')
        except BlockingIOError:raise Refusal('private_writer_retained') from None
        password_frame(frame);revalidate();need(gone(wrapped['pid']) and group_absent(wrapped['group']),'reader_retirement_changed')
        os.set_blocking(private_fd,False);offset=0;end_delivery=time.monotonic()+5
        while offset<len(frame):
            current();need(time.monotonic()<end_delivery,'password_delivery_deadline')
            try:offset+=os.write(private_fd,memoryview(frame)[offset:])
            except BlockingIOError:time.sleep(.01)
        os.close(private_fd);private_fd=None;frame[:]=b'\0'*len(frame)
        # The exact local owner stays live through private delivery and its final acknowledgement.
        need(process_identity(operator['pid'],command('--unlock-local',path,expected))==operator,'operator_changed')
        ack(approval,b'1',time.monotonic()+5)
        end=time.monotonic()+45
        while not gone(operator['pid']) or not group_absent(operator['group']):
            need(time.monotonic()<end,'local_owner_retirement_unknown');time.sleep(.05)
        need(reader.stock_local_binding(expected)[2]==record and review_binding(reader,choice,path,expected)==review,'post_delivery_source_changed')
        write_record(run/'password-handoff.json',{'schema':1,'reviewSha256':expected,'wrapperRetirement':terminal,'operatorRetired':True,'oneFrameDelivered':True,'passwordIncluded':False})
    except BaseException:
        try:
            if approval is not None: ack(approval,b'0',time.monotonic()+1)
        except BaseException:pass
        # No password delivery qualifies on cancellation. Keep all records on unknown retirement.
        end=time.monotonic()+50
        while operator is not None and (not gone(operator['pid']) or not group_absent(operator['group'])) and time.monotonic()<end:
            time.sleep(.05)
        write_record(run/'private-handoff-refused.json',{'schema':1,'reviewSha256':expected,
            'operatorRetired':operator is not None and gone(operator['pid']) and group_absent(operator['group']),
            'wrapperRetired':wrapped is not None and gone(wrapped['pid']) and group_absent(wrapped['group']),
            'passwordIncluded':False,'financialAuthority':False})
        raise
    finally:
        frame[:]=b'\0'*len(frame)
        for fd in (control,approval,password,keep,private_fd):
            if fd is not None:
                try:os.close(fd)
                except OSError:pass


def execute(reader,choice,path,expected):
    owner,row,record,review=bind(reader,choice,path,expected)
    operation_ids=public_operations(reader,review)
    need(not sys.stdin.isatty(),'public_bridge_requires_pipe')
    phase_a(reader,record,path,expected)
    need(bind(reader,choice,path,expected)[2:]==(record,review),'source_changed_after_gate')
    run=run_directory(path);run.mkdir(mode=0o700)
    write_record(run/'password-preflight.json',record)
    for name in ('operator-control.fifo','operator-ack.fifo','password.fifo'):os.mkfifo(run/name,0o600)
    node=None;terminal=None;private_read=private_write=None;result=None;caught=None
    try:
        # Reserve only the fixed child's fd3; no secret is placed on public stdin.
        private_read,private_write=os.pipe();need(private_read==3,'private_fd3_unavailable')
        os.fchmod(private_read,0o600);os.fchmod(private_write,0o600)
        node=Child(node_command(path,expected),clean_environment(),input_pipe=True,pass_fds=(3,),output_limit=TOTAL_LIMIT);os.close(private_read);private_read=None
        ready=child_line(node,time.monotonic()+60,4096);ready_matches(ready,choice,record,expected)
        launch={'schema':1,'purpose':PURPOSE,'reviewSha256':expected,'sourceCommit':record['pins']['sourceCommit40'],
                'reviewPath':str(path),'parent':process_identity(os.getpid(),command('--run',path,expected)),'node':process_identity(node.process.pid,node_command(path,expected),NODE),'phaseAComplete':True}
        write_record(run/'parent-launch.json',launch);public_write(sys.stdout.fileno(),ready,time.monotonic()+5)
        transfer_fd=private_write;private_write=None
        receive_local(reader,choice,record,review,path,expected,node,transfer_fd,run,sys.stdin.fileno())
        incoming=Lines(sys.stdin.fileno());sequence=1;deadline=time.monotonic()+review['maxRunMs']/1000+120
        while True:
            value=child_line(node,deadline)
            if value.get('kind')=='controlled-stock-funding-remote-result':result_matches(value,choice,record,expected,review['chromiumSha256'],operation_ids);result=value;break
            request_matches(value,sequence)
            need(not incoming.buffer and not select.select([sys.stdin.fileno()],[],[],0)[0],'bridge_unsolicited_reply')
            public_write(sys.stdout.fileno(),value,deadline)
            def no_extra():
                node.poll();need(not node.buffers['out'] and not node.buffers['err'] and node.process.poll()is None,'bridge_parallel_request')
            reply=incoming.read(deadline,no_extra);reply_matches(reply,sequence)
            need(not incoming.buffer,'bridge_parallel_reply');no_extra();public_write(node.process.stdin.fileno(),reply,deadline);sequence+=1
        code=node.wait(30);need(not node.buffers['out'] and not node.buffers['err'],'node_terminal_output');terminal=node.retire();node=None
        need(terminal['groupKnown'] and terminal['groupRetired'] and not terminal['forced'] and code==(0 if result['ok']else 1),'node_retirement_unknown')
        need(reader.stock_local_binding(expected)[2]==record and review_binding(reader,choice,path,expected)==review,'final_source_changed')
        write_record(run/'remote-parent-result.json',{'schema':1,'reviewSha256':expected,'result':result,'nodeRetirement':terminal,'financialAuthority':False})
        public_write(sys.stdout.fileno(),result,time.monotonic()+5)
    except BaseException as error:caught=error
    finally:
        if node is not None:terminal=node.retire()
        for fd in (private_read,private_write):
            if fd is not None:
                try:os.close(fd)
                except OSError:pass
        if terminal is not None:write_record(run/'node-retirement.json',terminal)
    if caught:raise caught
    need(result is not None and result['ok'],'remote_result_refused')


def main(argv=None):
    selected_choices()  # NULL before arguments, platform, runtime, profile, gate or directory access.
    need(sys.argv[0]==str(Path(__file__).resolve()),'fixed_controller_path_required')
    parser=argparse.ArgumentParser(description=__doc__);mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--run',action='store_true');mode.add_argument('--unlock-local',action='store_true')
    parser.add_argument('--review',type=Path,required=True);parser.add_argument('--expect-review',required=True);args=parser.parse_args(argv)
    need(re.fullmatch('[0-9a-f]{64}',args.expect_review),'review_digest')
    reader,choice=selected_reader(args.expect_review)
    with cancellation():
        if args.unlock_local:return local_session(lambda: unlock_local(reader,choice,args.review,args.expect_review))
        return execute(reader,choice,args.review,args.expect_review)

if __name__=='__main__':
    try:main()
    except BaseException as error:
        cause=error.cause if type(error)is Refusal else 'remote_coordination_unknown'
        print(json.dumps({'schema':1,'kind':'controlled-stock-funding-parent-refused','cause':cause,'financialAuthority':False}),file=sys.stderr)
        raise SystemExit(1) from None
