#!/usr/bin/env python3
"""Fixed two-pair P8 password/FIFO parent and public stock bridge. Closed in source."""
from __future__ import annotations
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import resource
import select
import socket
import stat
import struct
import sys
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
READER = ROOT / 'packages/e2e/scripts/native-ltc-recovery-password.py'
CONSUMER = ROOT / 'packages/e2e/scripts/native-p8-live.mjs'
SUPPORT = ROOT / 'scripts/controlled-browser-stock-funding-remote-controller.py'
SUPPORT_SHA = 'b0186692283dd6f7de15df0c222aa83c2e3c2cec034b6086b8c838f822d8c777'
MACHINE_SELECTION = 'packages/e2e/scripts/native-p8-machine-selection.json'
MACHINE_PHASE_A = 'packages/e2e/scripts/native-p8-machine-phase-a.py'
MACHINE_RUNNERS = {
    'ltc-wow': Path('/home/jw/Build/smirk-p8-deb-20261121/alice-machine-runner.mjs'),
    'btc-xmr': Path('/home/jw/Build/smirk-p8-deb-20261121/bob-machine-runner.mjs'),
}
MACHINE_PYTHON = Path('/usr/bin/python3')
MACHINE_GATE_VENV = Path('/home/jw/Build/such-fleet/smirk-p8-local-tooling/venv')
QUALIFICATION_FLEET = Path('/home/jw/src/such-fleet-smirk-p8-verifier-20261120')
QUALIFICATION_FLEET_COMMIT = '85b1819e7f7dd2f9230fc880347cd67ba1243721'
QUALIFICATION_TMP = Path('/home/jw/Build/such-fleet/phase-a-tmp')
PURPOSE = 'private-chrome-p8-two-pair-reverse-requester'
PAIRS = ('ltc-wow', 'btc-xmr')
FRAME_LIMIT = 65536
TOTAL_LIMIT = 8 * 1024 * 1024
METHODS = ('accept', 'waitPrivacyLock', 'waitCompleted', 'close')
CAUSES = ('none', 'p8-refused', 'p8-unknown', 'p8-retirement-unknown')
_SUPPORT = None
FD_EXEC = '''import os,sys
p,b=int(sys.argv[1]),int(sys.argv[2]);a,c=os.dup(p),os.dup(b)
os.dup2(a,3,inheritable=True);os.dup2(c,4,inheritable=True)
for fd in set((p,b,a,c))-{3,4}:os.close(fd)
os.execvpe(sys.argv[3],sys.argv[3:],os.environ)
'''

class Refusal(Exception):
    def __init__(self, cause):
        super().__init__('Fixed two-pair P8 coordination refused.')
        self.cause = cause

def need(ok, cause):
    if not ok: raise Refusal(cause)

def digest(raw): return hashlib.sha256(raw).hexdigest()

def load_support():
    global _SUPPORT
    if _SUPPORT is None:
        before = SUPPORT.lstat();raw = SUPPORT.read_bytes()
        need(SUPPORT.resolve(strict=True)==SUPPORT and before.st_uid==os.getuid()
             and not before.st_mode & 0o022 and digest(raw)==SUPPORT_SHA,'p8_lifecycle_source')
        spec=importlib.util.spec_from_file_location('p8_owned_fifo_primitives',SUPPORT)
        module=importlib.util.module_from_spec(spec);exec(compile(raw,str(SUPPORT),'exec'),vars(module));_SUPPORT=module
    return _SUPPORT

def load_reader(pair):
    # The null source file refuses before importing lifecycle, host, profile or CLI owners.
    raw=(ROOT/'scripts/native-p8-alice-password-selection.json').read_bytes()
    need(raw.strip()!=b'null','p8_password_source_closed')
    spec=importlib.util.spec_from_file_location('p8_fixed_password_reader',READER)
    reader=importlib.util.module_from_spec(spec);exec(compile(READER.read_bytes(),str(READER),'exec'),vars(reader))
    reader.p8_selection(pair)
    return reader

def command(mode,path,expected,pair):
    python=MACHINE_PYTHON if mode=='--run-machine' else load_support().PYTHON
    return [str(python),'-I','-B',str(Path(__file__).resolve()),mode,'--review',str(path),'--expect-review',expected,'--pair',pair]

def node_command(path,expected,pair):
    return [str(load_support().NODE),str(CONSUMER),'--run','--review',str(path),'--expect-review',expected,'--pair',pair]

def run_directory(path,pair): return path.parent/('password-parent-'+pair)

def bind(reader,path,expected,pair,machine=False):
    need(pair in PAIRS and re.fullmatch('[0-9a-f]{64}',expected),'p8_fixed_case')
    raw = reader.read_owned(ROOT / MACHINE_SELECTION, 4096)
    selected = reader.decode(raw)
    need(raw == reader.canonical(selected)+b'\n', 'p8_machine_selector_noncanonical')
    if selected is not None:
        need(type(selected) is dict and set(selected) == {'case32','pairId','runnerSha256'}
             and type(selected['pairId']) is str and selected['pairId'] in MACHINE_RUNNERS
             and all(type(selected[k]) is str and re.fullmatch('[0-9a-f]{64}',selected[k])
                     for k in ('case32','runnerSha256')), 'p8_machine_selector_invalid')
    machine_selected = selected is not None and selected['pairId'] == pair
    need(machine == machine_selected, 'p8_machine_source_closed' if machine else 'p8_machine_route_required')
    if machine:
        custody,pins,review = reader.p8_consumer_binding(path,expected,pair,machine=True)
        need(custody['case32'] == selected['case32'] == review['case32']
             and reader.git(ROOT, 'show', pins['sourceCommit40']+':'+MACHINE_SELECTION) == raw
             and socket.gethostname().split('.')[0] == 'deb'
             and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'p8_machine_binding')
        record = {'purpose':PURPOSE,'selection':custody,'pins':pins,'reviewPath':str(path),'reviewSha256':expected,
                  'runnerSha256':selected['runnerSha256'],'credentialValuesIncluded':False}
        return None,None,record,review
    owner,row,record=reader.p8_local_binding(path,expected,pair)
    review=reader.decode(reader.read_owned(path,262144,private=True))
    need(review['pairId']==pair and review['case32']==record['selection']['case32'] and review.get('mode') in ('assess','run'),'p8_runtime_case')
    return owner,row,record,review

def current_binding(reader,path,expected,pair,record):
    need(bind(reader,path,expected,pair,'runnerSha256' in record)[2]==record,'p8_binding_changed')

def bridge_request(value,sequence,pair,case):
    fields={'schema','sequence','method','pairId','case32'}
    need(type(value)is dict and value.get('method') in METHODS,'p8_bridge_method')
    if value['method']=='accept':fields.add('facts')
    need(set(value)==fields and type(value['schema'])is int and value['schema']==1
         and type(value['sequence'])is int and value['sequence']==sequence and 1<=sequence<=4
         and value['method']==METHODS[sequence-1] and value['pairId']==pair and value['case32']==case,'p8_bridge_binding')
    raw=load_support().canonical(value);need(len(raw)<=FRAME_LIMIT and raw.isascii(),'p8_bridge_ascii_bound')
    if sequence==1:
        raw=load_support().canonical(value['facts'])
        need(type(value['facts'])is dict and len(raw)<=32768,'p8_bridge_facts_bound')
    return value

def bridge_response(value,sequence):
    need(type(value)is dict and type(value.get('ok'))is bool,'p8_bridge_reply')
    fields={'schema','sequence','ok','value' if value['ok'] else 'cause'}
    need(set(value)==fields and type(value['schema'])is int and value['schema']==1
         and type(value['sequence'])is int and value['sequence']==sequence,'p8_bridge_reply')
    raw=load_support().canonical(value);need(len(raw)<=FRAME_LIMIT and raw.isascii(),'p8_bridge_ascii_bound')
    if not value['ok']:need(type(value['cause'])is str and re.fullmatch('p8-[a-z0-9-]{1,100}',value['cause']),'p8_bridge_reply_cause')
    return value

def terminal_result(value,pair,case,mode='run'):
    need(mode in ('assess','run'),'p8_result_mode')
    need(type(value)is dict and set(value)=={'schema','kind','pairId','case32','ok','cause','financialAuthority'}
         and type(value['schema'])is int and value['schema']==1 and value['kind']==('private-p8-readonly-assessment-result' if mode=='assess' else 'private-p8-live-result')
         and value['pairId']==pair and value['case32']==case and type(value['ok'])is bool
         and type(value['cause'])is str and (value['cause']=='none' or re.fullmatch('p8-[a-z0-9-]{1,100}',value['cause'])) and value['ok']==(value['cause']=='none') and value['financialAuthority'] is False,'p8_result')
    return value

def clean_terminal(value):
    return type(value)is dict and value=={'exit':0,'groupKnown':True,'groupRetired':True,'forced':False} and type(value['exit'])is int and all(type(value[key])is bool for key in ('groupKnown','groupRetired','forced'))

def qualification_fleet(reader):
    fleet = QUALIFICATION_FLEET
    def git(*args):
        return reader.git(fleet, '--no-replace-objects', *args)
    need(fleet.is_dir() and fleet.resolve(strict=True) == fleet
         and git('rev-parse', 'HEAD').decode().strip() == QUALIFICATION_FLEET_COMMIT
         and not git('status', '--porcelain=v1', '--untracked-files=all')
         and git('remote', 'get-url', 'such-gitea').decode().strip()
         == 'ssh://such-git@git.such.software:2222/such-gitea/such-fleet.git'
         and all(line.startswith(b'H ') for line in git('ls-files', '-v').splitlines()),
         'p8_qualification_fleet_source')
    return fleet

def qualification_tmp():
    path = QUALIFICATION_TMP
    need(path.is_dir() and path.resolve(strict=True) == path, 'p8_qualification_tmp')
    metadata = path.stat()
    need(metadata.st_uid == os.getuid() and (metadata.st_mode & 0o7777) == 0o700,
         'p8_qualification_tmp')
    return path

def phase_a(reader,record):
    h=load_support();need(not os.environ.get('BW_SESSION'),'p8_gate_outside_session')
    if 'runnerSha256' in record:
        fleet = qualification_fleet(reader)
        scratch = qualification_tmp()
        source = ROOT / MACHINE_PHASE_A
        raw = reader.read_owned(source, 32768)
        need(reader.git(ROOT, 'show', record['pins']['sourceCommit40']+':'+MACHINE_PHASE_A) == raw,
             'p8_machine_phase_a_source')
        spec = importlib.util.spec_from_file_location('p8_machine_phase_a', source)
        verifier = importlib.util.module_from_spec(spec)
        exec(compile(raw, str(source), 'exec'), vars(verifier))
        verifier.verify_receipt(reader, record, QUALIFICATION_FLEET_COMMIT, scratch)
        python = MACHINE_GATE_VENV / 'bin/python'
        need(MACHINE_GATE_VENV.resolve(strict=True) == MACHINE_GATE_VENV
             and python.resolve(strict=True) == MACHINE_PYTHON.resolve(strict=True), 'p8_machine_gate_runtime')
        env = {**h.clean_environment(), 'TMPDIR':str(scratch)}
        h.preflight(['/usr/bin/make','-C',str(fleet),'smirk-test-wallet-custody-tools',
                     'VENV='+str(MACHINE_GATE_VENV)],env,600)
        qualification_fleet(reader)
        return
    cli=record.get('cli')
    env=h.clean_environment(ssh=True,cli=cli['selection'] if cli else None)
    if cli:
        h.preflight([str(reader.STOCK_FLEET/'scripts/vaultwarden-ops-session.sh'),'--check-available','--existing-account-only'],env,30)
    fleet=qualification_fleet(reader)
    h.preflight([str(fleet/'scripts/verify-protected-green-ssh.sh'),'--target','such-gitea/smirk-monorepo',
                 '--commit',record['pins']['sourceCommit40'],'--source-repo',str(ROOT),
                 '--campaign-release-adapter','smirk_private_p8_qualification'],env,120)
    custody_env = {**env, 'TMPDIR': str(qualification_tmp())}
    h.preflight(['/bin/bash','-c',h.PHASE_A,'stock-password-phase-a',str(fleet),QUALIFICATION_FLEET_COMMIT],custody_env,600)


def node_check(path,expected,pair,case,mode):
    h=load_support();child=None
    try:
        child=h.Child([str(h.NODE),str(CONSUMER),'--check','--review',str(path),'--expect-review',expected,'--pair',pair],h.clean_environment())
        code=child.wait(120);need(not child.buffers['err'],'p8_node_check_output')
        result=terminal_result(h.decode(bytes(child.buffers['out'])),pair,case,mode)
        terminal=child.retire();child=None;need(terminal=={'exit':code,'groupKnown':True,'groupRetired':True,'forced':False} and type(code)is int and code==(0 if result['ok'] else 1),'p8_check_retirement_unknown')
        if not result['ok']:raise Refusal(result['cause'])
    finally:
        if child is not None:child.retire()

def unlock_local(reader,path,expected,pair):
    h=load_support();need(sys.stdin.isatty() and sys.stderr.isatty(),'p8_operator_terminal')
    _owner,_row,record,_review=bind(reader,path,expected,pair);run=run_directory(path,pair)
    launch=reader.decode(reader.read_owned(run/'parent-launch.json',private=True))
    need(launch.get('purpose')==PURPOSE and launch.get('pairId')==pair and launch.get('reviewSha256')==expected
         and launch.get('sourceCommit')==record['pins']['sourceCommit40'] and launch.get('phaseAComplete')is True,'p8_parent_launch')
    def check():
        need(h.process_identity(launch['parent']['pid'],command('--run',path,expected,pair))==launch['parent']
             and h.process_identity(launch['node']['pid'],node_command(path,expected,pair),h.NODE)==launch['node'],'p8_live_parent')
    control=approval=None;wrapper=None;terminal=None
    try:
        check();current_binding(reader,path,expected,pair,record)
        control=h.fifo(run/'operator-control.fifo',os.O_RDWR);approval=h.fifo(run/'operator-ack.fifo',os.O_RDWR)
        saved=reader.read_owned(run/'password-preflight.json',private=True);need(reader.decode(saved)==record,'p8_preflight_changed')
        argv=[str(reader.STOCK_FLEET/'scripts/vaultwarden-ops-session.sh'),'--existing-account-only','--minutes','5','--',str(h.PYTHON),'-I','-B',str(READER),'--private-p8-read','--preflight-file',str(run/'password-preflight.json'),'--preflight-sha256',digest(saved),'--password-fifo',str(run/'password.fifo')]
        wrapper=h.Child(argv,h.clean_environment(cli=record['cli']['selection']),terminal=True,gated=True)
        own=h.process_identity(os.getpid(),command('--unlock-local',path,expected,pair));wrapped=h.process_identity(wrapper.process.pid)
        need(own['group']==own['pid']==own['session'] and wrapped['ppid']==own['pid'] and wrapped['group']==wrapped['pid'],'p8_wrapper_owner')
        h.public_write(control,{'schema':1,'phase':'operator-ready','reviewSha256':expected,'operator':own,'wrapper':wrapped},time.monotonic()+5)
        h.await_ack(approval,time.monotonic()+60,check);check();current_binding(reader,path,expected,pair,record);wrapper.release()
        end=time.monotonic()+1800+420
        while not wrapper.drained():
            h.check_canceled();need(time.monotonic()<end,'p8_wrapper_deadline');check();wrapper.poll();h.read_progress(reader,wrapper)
        h.read_progress(reader,wrapper);need(not wrapper.buffers['out'],'p8_reader_output')
        terminal=wrapper.retire();wrapper=None;need(clean_terminal(terminal),'p8_wrapper_retirement_unknown')
        check();current_binding(reader,path,expected,pair,record)
        h.public_write(control,{'schema':1,'phase':'reader-retired','reviewSha256':expected,'operator':own,'wrapper':wrapped,'terminal':terminal},time.monotonic()+5)
        h.await_ack(approval,time.monotonic()+60,check)
    finally:
        if wrapper is not None:terminal=wrapper.retire()
        for fd in (control,approval):
            if fd is not None:os.close(fd)
        if terminal is not None:h.write_record(run/'local-reader-retirement.json',{'schema':1,'purpose':PURPOSE,'terminal':terminal,'credentialValuesIncluded':False})

def password_channel(preflight_path,channel_path,record):
    h=load_support();reader=load_reader(record['selection']['pairId']);pair=record['selection']['pairId'];run=preflight_path.parent
    need(preflight_path.name=='password-preflight.json' and run==run_directory(Path(record['reviewPath']),pair)
         and channel_path==run/'password.fifo' and run.resolve(strict=True)==run and run.stat().st_uid==os.getuid()
         and run.stat().st_mode & 0o777==0o700,'p8_password_channel')
    launch=reader.decode(reader.read_owned(run/'parent-launch.json',private=True));binding=reader.decode(reader.read_owned(run/'local-owner-binding.json',private=True))
    need(launch.get('purpose')==PURPOSE and launch.get('pairId')==pair and launch.get('reviewSha256')==record['reviewSha256']
         and launch.get('sourceCommit')==record['pins']['sourceCommit40'] and launch.get('phaseAComplete')is True
         and binding.get('phase')=='operator-ready' and binding.get('reviewSha256')==record['reviewSha256'],'p8_channel_binding')
    path=Path(record['reviewPath']);expected=record['reviewSha256'];operator,wrapper=binding['operator'],binding['wrapper']
    need(h.process_identity(launch['parent']['pid'],command('--run',path,expected,pair))==launch['parent']
         and h.process_identity(launch['node']['pid'],node_command(path,expected,pair),h.NODE)==launch['node']
         and h.process_identity(operator['pid'],command('--unlock-local',path,expected,pair))==operator
         and operator['pid']==operator['group']==operator['session'] and wrapper['ppid']==operator['pid']
         and wrapper['pid']==wrapper['group']==wrapper['session'] and os.getpgrp()==wrapper['group'],'p8_live_owners')
    actual=h.process_identity(wrapper['pid'],expected_image=False)
    need({k:v for k,v in actual.items()if k!='image'}=={k:v for k,v in wrapper.items()if k!='image'},'p8_wrapper_changed')
    return h.fifo(channel_path,os.O_WRONLY)

def deliver_after_retirement(frame,fd,terminal,operator_retired,wrapper_retired,check):
    need(clean_terminal(terminal) and operator_retired and wrapper_retired,'p8_retirement_unknown')
    deliver_frame(frame,fd,check)


def deliver_frame(frame,fd,check):
    h=load_support()
    h.password_frame(frame);os.set_blocking(fd,False);offset=0;end=time.monotonic()+5
    try:
        while offset<len(frame):
            check();need(time.monotonic()<end,'p8_delivery_deadline')
            try:offset+=os.write(fd,memoryview(frame)[offset:])
            except BlockingIOError:time.sleep(.01)
    finally:frame[:]=b'\0'*len(frame)

def receive_password(reader,path,expected,pair,record,node,private_fd,run):
    h=load_support();control=approval=password=keep=None;frame=bytearray();operator=wrapped=None
    def current():
        h.check_canceled();node.poll();need(node.process.poll()is None and not node.buffers['out'] and not node.buffers['err'],'p8_node_not_waiting')
        while password is not None:
            try:raw=os.read(password,1029)
            except BlockingIOError:break
            if not raw:break
            frame.extend(raw);need(len(frame)<=1028,'p8_password_bound')
    try:
        control=h.fifo(run/'operator-control.fifo',os.O_RDWR);approval=h.fifo(run/'operator-ack.fifo',os.O_RDWR)
        password=h.fifo(run/'password.fifo',os.O_RDONLY);keep=h.fifo(run/'password.fifo',os.O_WRONLY);incoming=h.Lines(control)
        end=time.monotonic()+80*60;hello=incoming.read(end,current,4096)
        need(type(hello)is dict and set(hello)=={'schema','phase','reviewSha256','operator','wrapper'} and hello['schema']==1 and hello['phase']=='operator-ready' and hello['reviewSha256']==expected,'p8_operator_ready')
        operator,wrapped=hello['operator'],hello['wrapper'];need(h.process_identity(operator['pid'],command('--unlock-local',path,expected,pair))==operator
         and operator['pid']==operator['group']==operator['session'] and h.process_identity(wrapped['pid'])==wrapped
         and wrapped['ppid']==operator['pid'] and wrapped['pid']==wrapped['group']==wrapped['session'],'p8_operator_binding')
        h.write_record(run/'local-owner-binding.json',hello);h.ack(approval,b'1',time.monotonic()+5)
        retired=incoming.read(end,current,4096);need(type(retired)is dict and set(retired)==set(hello)|{'terminal'}
         and retired['phase']=='reader-retired' and all(retired[k]==hello[k]for k in hello if k!='phase') and clean_terminal(retired['terminal'])
         and h.gone(wrapped['pid']) and h.group_absent(wrapped['group']),'p8_reader_retirement_unknown')
        os.close(keep);keep=None;current()
        try:need(os.read(password,1)==b'','p8_password_writer_retained')
        except BlockingIOError:raise Refusal('p8_password_writer_retained') from None
        # Release the operator, then prove its group absent before any private bytes or EOF reach Node.
        h.ack(approval,b'1',time.monotonic()+5);end=time.monotonic()+45
        while not h.gone(operator['pid']) or not h.group_absent(operator['group']):
            current();need(time.monotonic()<end,'p8_operator_retirement_unknown');time.sleep(.05)
        current_binding(reader,path,expected,pair,record)
        deliver_after_retirement(frame,private_fd,retired['terminal'],True,h.gone(wrapped['pid'])and h.group_absent(wrapped['group']),current)
        os.close(private_fd);private_fd=None
        h.write_record(run/'password-handoff.json',{'schema':1,'purpose':PURPOSE,'pairId':pair,'reviewSha256':expected,'operatorRetired':True,'wrapperRetired':True,'oneFrameDelivered':True,'credentialValuesIncluded':False})
    finally:
        frame[:]=b'\0'*len(frame)
        if approval is not None:
            try:h.ack(approval,b'0',time.monotonic()+1)
            except BaseException:pass
        for fd in (control,approval,password,keep):
            if fd is not None:
                try:os.close(fd)
                except OSError:pass

def listen_for_machine(run):
    address = run / 'machine.sock'
    info=run.lstat()
    need(run.resolve(strict=True)==run and info.st_uid==os.getuid()
         and stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode)==0o700,
         'p8_machine_socket_parent')
    need(len(os.fsencode(address)) < 108, 'p8_machine_socket_path')
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        listener.bind(str(address))
        os.chmod(address,0o600)
        listener.listen(1)
        return listener
    except BaseException:
        listener.close()
        raise


def receive_machine_password(listener,reader,path,expected,pair,record,node,fd,mac,deadline):
    h=load_support()
    runner=MACHINE_RUNNERS[pair]
    end=min(deadline,time.monotonic()+120)
    frame=bytearray()
    peer_pid=None

    def waiting():
        h.check_canceled()
        node.poll()
        need(node.process.poll() is None and not node.buffers['out'] and not node.buffers['err'],
             'p8_node_not_waiting')
        need(time.monotonic()<end,'p8_machine_delivery_deadline')

    def readable(stream):
        while True:
            waiting()
            if select.select([stream],[],[],.05)[0]:
                return

    try:
        readable(listener)
        connection,_=listener.accept()
        with connection:
            peer_pid,peer_uid,_=struct.unpack('3i',connection.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
            need(peer_uid==os.getuid() and peer_pid>1,'p8_machine_runner_owner')
            argv=[str(h.NODE),str(runner),'--run']
            identity=h.process_identity(peer_pid,argv,h.NODE)
            need(digest(reader.read_owned(runner,65536,private=True))==record['runnerSha256'],
                 'p8_machine_runner_source')
            h.public_write(connection.fileno(),{'schema':1,'phase':'machine-ready','pairId':pair,
                           'case32':record['selection']['case32'],'reviewSha256':expected},end)
            while True:
                readable(connection)
                part=connection.recv(69-len(frame))
                if not part:
                    break
                frame.extend(part)
                need(len(frame)<=68,'p8_machine_frame_bound')
            need(len(frame)==68 and all(b in b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_' for b in frame[4:]),
                 'p8_machine_frame_shape')
            h.password_frame(frame)
        while not h.gone(peer_pid):
            waiting()
            try:
                current=h.process_identity(peer_pid,argv,h.NODE)
            except h.Refusal:
                time.sleep(.01)
            else:
                need(current==identity,'p8_machine_runner_changed')
                time.sleep(.01)
        acknowledgment=mac.read(end,waiting,4096)
        need(type(acknowledgment) is dict and type(acknowledgment.get('schema')) is int
             and acknowledgment=={'schema':1,'phase':'machine-broker-retired','case32':record['selection']['case32'],
             'reviewSha256':expected} and not mac.buffer,'p8_machine_broker_retirement')
        current_binding(reader,path,expected,pair,record)
        need(digest(reader.read_owned(runner,65536,private=True))==record['runnerSha256'],
             'p8_machine_runner_source_changed')
        need(h.gone(peer_pid),'p8_machine_runner_not_retired')
        deliver_frame(frame,fd,waiting)
        h.write_record(run_directory(path,pair)/'machine-handoff.json',
                       {'schema':1,'purpose':PURPOSE,'case32':record['selection']['case32'],
                        'reviewSha256':expected,'brokerRetired':True,'runnerRetired':True,
                        'oneFrameDelivered':True,'credentialValuesIncluded':False})
    finally:
        frame[:]=b'\0'*len(frame)


def execute(reader,path,expected,pair,machine=False):
    h=load_support();_owner,_row,record,review=bind(reader,path,expected,pair,machine)
    need(not sys.stdin.isatty(),'p8_public_bridge_pipe');phase_a(reader,record)
    node_check(path,expected,pair,review['case32'],review['mode'])
    current_binding(reader,path,expected,pair,record)
    run=run_directory(path,pair);run.mkdir(mode=0o700);h.write_record(run/'password-preflight.json',record)
    if not machine:
        for name in ('operator-control.fifo','operator-ack.fifo','password.fifo'):os.mkfifo(run/name,0o600)
    node=terminal=None;pr=pw=None;public=child_socket=listener=None
    try:
        pr,pw=os.pipe();public,child_socket=socket.socketpair();os.fchmod(pr,0o600);os.fchmod(pw,0o600)
        python=MACHINE_PYTHON if machine else h.PYTHON
        argv=[str(python),'-I','-B','-c',FD_EXEC,str(pr),str(child_socket.fileno()),*node_command(path,expected,pair)]
        node=h.Child(argv,h.clean_environment(),pass_fds=(pr,child_socket.fileno()),output_limit=65536);os.close(pr);pr=None;child_socket.close();child_socket=None
        end=time.monotonic()+20
        while True:
            try:node_identity=h.process_identity(node.process.pid,node_command(path,expected,pair),h.NODE);break
            except h.Refusal:node.poll();need(node.process.poll()is None and time.monotonic()<end,'p8_node_start');time.sleep(.01)
        mode='--run-machine' if machine else '--run'
        launch={'schema':1,'purpose':PURPOSE,'pairId':pair,'reviewSha256':expected,'sourceCommit':record['pins']['sourceCommit40'],'reviewPath':str(path),'parent':h.process_identity(os.getpid(),command(mode,path,expected,pair),python),'node':node_identity,'phaseAComplete':True}
        if machine:
            launch['case32']=review['case32']
            listener=listen_for_machine(run)
        h.write_record(run/'parent-launch.json',launch)
        ready={'schema':1,'phase':'ready','pairId':pair,'case32':review['case32']};h.public_write(sys.stdout.fileno(),ready,time.monotonic()+5)
        mac=h.Lines(sys.stdin.fileno())
        if machine:
            deadline=time.monotonic()+(review['validUntil']-int(time.time()*1000))/1000
            receive_machine_password(listener,reader,path,expected,pair,record,node,pw,mac,deadline)
            listener.close();listener=None
            os.close(pw)
        else:
            receive_password(reader,path,expected,pair,record,node,pw,run)
        pw=None
        h.public_write(public.fileno(),ready,time.monotonic()+5)
        stock=h.Lines(public.fileno());expected_sequence=1 if review['mode']=='assess' else 5;deadline=time.monotonic()+min((review['validUntil']-int(time.time()*1000))/1000,4*3600);sequence=1;total=0
        public_eof=False
        while not node.drained():
            h.check_canceled();need(time.monotonic()<deadline,'p8_runtime_deadline');node.poll(.01)
            if not public_eof and select.select([public],[],[],.05)[0]:
                if public.recv(1,socket.MSG_PEEK)==b'':
                    # A failed run can close its public socket before releasing the profile owner.
                    # Still require a bounded terminal result and the owned process's retirement.
                    public_eof=True
                    continue
                need(review['mode']=='run','p8_assessment_stock_forbidden')
                request=stock.read(deadline,maximum=FRAME_LIMIT);bridge_request(request,sequence,pair,review['case32']);total+=len(h.canonical(request));need(total<=TOTAL_LIMIT,'p8_bridge_total')
                need(not stock.buffer and not mac.buffer and not select.select([sys.stdin.fileno()],[],[],0)[0],'p8_bridge_unsolicited')
                h.public_write(sys.stdout.fileno(),request,deadline)
                def no_parallel():
                    h.check_canceled();node.poll(.01);need(not node.buffers['out'] and not node.buffers['err'] and not stock.buffer and not select.select([public],[],[],0)[0],'p8_bridge_parallel')
                reply=mac.read(deadline,no_parallel,FRAME_LIMIT);bridge_response(reply,sequence);need(not mac.buffer,'p8_bridge_extra_reply');total+=len(h.canonical(reply));need(total<=TOTAL_LIMIT,'p8_bridge_total');h.public_write(public.fileno(),reply,deadline);sequence+=1
        need(not stock.buffer and not mac.buffer and not node.buffers['err'],'p8_bridge_terminal_output')
        result=terminal_result(h.decode(bytes(node.buffers['out'])),pair,review['case32'],review['mode']);need(not result['ok'] or sequence==expected_sequence,'p8_bridge_incomplete');node.buffers['out'].clear();code=node.process.returncode;terminal=node.retire();node=None
        need(terminal['groupKnown'] and terminal['groupRetired'] and not terminal['forced'] and code==(0 if result['ok']else 1),'p8_node_retirement_unknown')
        current_binding(reader,path,expected,pair,record);h.write_record(run/'parent-result.json',{'schema':1,'purpose':PURPOSE,'result':result,'retirement':terminal,'credentialValuesIncluded':False});h.public_write(sys.stdout.fileno(),result,time.monotonic()+5)
    finally:
        if node is not None:terminal=node.retire()
        if terminal is not None:h.write_record(run/'node-retirement.json',terminal)
        for fd in (pr,pw):
            if fd is not None:os.close(fd)
        for stream in (public,child_socket,listener):
            if stream is not None:stream.close()

def main(argv=None):
    # Parse only finite public routing before the source-selected CLOSED check.
    parser=argparse.ArgumentParser(description=__doc__);mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--run',action='store_true');mode.add_argument('--run-machine',action='store_true');mode.add_argument('--unlock-local',action='store_true')
    parser.add_argument('--review',type=Path,required=True);parser.add_argument('--expect-review',required=True);parser.add_argument('--pair',choices=PAIRS,required=True);args=parser.parse_args(argv)
    reader=load_reader(args.pair);h=load_support()
    with h.cancellation():
        if args.unlock_local:return h.local_session(lambda:unlock_local(reader,args.review,args.expect_review,args.pair))
        return execute(reader,args.review,args.expect_review,args.pair,args.run_machine)

if __name__=='__main__':
    try:main()
    except BaseException as error:
        cause=getattr(error,'cause','p8_coordination_unknown');cause=cause if type(cause)is str and re.fullmatch('[a-z][a-z0-9_-]{1,127}',cause)else'p8_coordination_unknown'
        print(json.dumps({'schema':1,'kind':'private-p8-parent-refused','cause':cause,'credentialValuesIncluded':False,'financialAuthority':False}),file=sys.stderr)
        raise SystemExit(1) from None
