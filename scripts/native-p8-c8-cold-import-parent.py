"""Existing Alice machine custody for one separate offline c8 quarantine."""
import argparse
import hashlib
import importlib.util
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
ROOT=Path(__file__).resolve().parents[1]
BASE=Path('/home/jw/Build/smirk-p8-deb-20261121/lw-c8cfb9a6')
STAGE=BASE/'i2'
REVIEW=STAGE/'review.json'
SELECTOR='packages/e2e/scripts/native-p8-c8-cold-import-selection.json'
ENTRY=ROOT/'packages/e2e/scripts/native-p8-c8-cold-import.mjs'
READY_STAGE=BASE/'ready-read'
READY_SELECTOR='packages/e2e/scripts/native-p8-c8-ready-read-selection.json'
READY_ENTRY=ROOT/'packages/e2e/scripts/native-p8-c8-ready-read.mjs'
READY_PURPOSE='private-alice-c8-ready-observation'
COLD_PURPOSE='c8-cold-saved-case-verification'
CASE='c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b'
ENVELOPE='6fc30dae046767f3d1acd561e5bf2eb4ef374a3167b0f2455a2c42c1f347f335'
OWNER=Path('/home/jw/Build/smirk-ltc-funded-recovery-20261104/recovery-owner.lock')
PAIR='ltc-wow'
REMOTE=b'ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git'
FD_EXEC='''import os,sys
r=int(sys.argv[1]); os.dup2(r,3,inheritable=True)
if r!=3: os.close(r)
os.execvpe(sys.argv[2],sys.argv[2:],os.environ)
'''

def digest(raw):
    return hashlib.sha256(raw).hexdigest()

def load_controller():
    path=ROOT/'scripts/native-p8-alice-controller.py'
    raw=path.read_bytes()
    if path.resolve(strict=True)!=path or digest(raw)!='002b3d1569bf9e41092d31acdae74693c7dc6759862bf020160b3a1b098f444b':
        raise ValueError('cold-import-custody-parent-source')
    spec=importlib.util.spec_from_file_location('p8_existing_alice_parent',path)
    controller=importlib.util.module_from_spec(spec)
    exec(compile(raw,str(path),'exec'),vars(controller))
    return controller

def absent(path):
    return not os.path.lexists(path)

def role_for(review):
    if review == READY_STAGE/'review.json':
        return READY_STAGE, READY_SELECTOR, READY_ENTRY, READY_PURPOSE
    if review != REVIEW:
        raise ValueError('cold-import-review-path')
    return STAGE, SELECTOR, ENTRY, COLD_PURPOSE

def check_ready_result(result, code):
    if (not isinstance(result, dict) or type(result.get('schema')) is not int or result['schema'] != 1
        or result.get('financialAuthority') is not False):
        return False
    if code == 1:
        return (set(result)=={'schema','kind','cause','financialAuthority'}
                and result['kind']=='private-c8-ready-owner-refused'
                and isinstance(result['cause'],str) and re.fullmatch('[a-z][a-z0-9-]{1,80}',result['cause']) is not None)
    return (code==0 and set(result)=={'schema','kind','caseId','descriptorDigest32','metadataDigest32','identitySha256',
            'reservedUnsigned','inputMatched','noFundingIntent','resourcesRetired','observedAt','financialAuthority'}
            and result['kind']=='private-c8-native-ready-unfunded'
            and all(result[field] is True for field in ('reservedUnsigned','inputMatched','noFundingIntent','resourcesRetired'))
            and all(isinstance(result[field],str) and re.fullmatch('[a-f0-9]{64}',result[field])
                    for field in ('caseId','descriptorDigest32','metadataDigest32','identitySha256'))
            and type(result['observedAt']) is int and result['observedAt']>0)

def ready_delivery_receipt(path, review_sha, node_identity, writer, reader, need, current, proc=Path('/proc')):
    """Verify our exact child is waiting at the page with both its lock and fd3 held."""
    pid=node_identity['pid']
    raw=reader.read_owned(path,4096,private=True)
    ready=reader.decode(raw)
    need(type(ready) is dict and set(ready)=={'schema','kind','case32','reviewSha256','marker','financialAuthority'}
         and type(ready['schema']) is int and ready['schema']==1 and ready['kind']=='c8-ready-fd3'
         and ready['case32']==CASE and ready['reviewSha256']==review_sha and ready['financialAuthority'] is False
         and reader.canonical(ready)+b'\n'==raw,'c8-ready-fd3-receipt')
    marker=ready['marker']
    need(type(marker) is dict and set(marker)=={'device','inode','uid','mode','nlink','bytes','rawSha256','pid','startedAt'}
         and type(marker['pid']) is int and marker['pid']==pid
         and type(marker['startedAt']) is int and marker['startedAt']>0,'c8-ready-fd3-owner')
    before=OWNER.lstat()
    contents=reader.read_owned(OWNER,4096,private=True)
    expected={'schema':1,'kind':'locked-stock-funding-inspection-owner','pid':pid,
              'startedAt':marker['startedAt'],'unknownRetirementRequiresReview':True}
    need(contents==reader.canonical(expected)+b'\n' and marker=={
         'device':str(before.st_dev),'inode':str(before.st_ino),'uid':os.getuid(),'mode':stat.S_IFREG|0o600,
         'nlink':'1','bytes':before.st_size,'rawSha256':digest(contents),'pid':pid,'startedAt':marker['startedAt']}
         and (before.st_uid,before.st_mode,before.st_nlink)==(os.getuid(),stat.S_IFREG|0o600,1),
         'c8-ready-fd3-owner-changed')
    current()
    def identity(info):
        return info.st_dev,info.st_ino,info.st_mode
    pipes=proc/str(pid)/'fd'
    pipe=os.fstat(writer)
    need(stat.S_ISFIFO(pipe.st_mode) and identity((pipes/'3').stat())==identity(pipe),'c8-ready-fd3-pipe-changed')
    held=False
    with os.scandir(pipes) as descriptors:
        for index,descriptor in enumerate(descriptors):
            need(index<1024,'c8-ready-fd3-descriptor-bound')
            try: candidate=descriptor.stat()
            except FileNotFoundError: continue
            if identity(candidate)==identity(before):
                held=True
                break
    def version(info):
        return (*identity(info),info.st_uid,info.st_nlink,info.st_size,info.st_mtime_ns,info.st_ctime_ns)
    need(held and version(before)==version(OWNER.lstat()),
         'c8-ready-fd3-lock-not-held')
    current()
    return digest(raw)

def main(args,c,reader,h):
    need=c.need
    stage,selector,entry,purpose=role_for(args.review)
    parent=stage/'parent'
    review=stage/'review.json'
    ready=purpose==READY_PURPOSE
    def bound(*, delivering_ready=False):
        need(os.getuid()==os.geteuid()==1000 and socket.gethostname().split('.')[0]=='deb'
             and resource.getrlimit(resource.RLIMIT_CORE)[0]==0 and not sys.stdin.isatty(),'cold-import-host')
        need(args.review==review and re.fullmatch('[a-f0-9]{64}',args.expect_review),'cold-import-review-path')
        selected_raw=reader.read_owned(ROOT/selector,4096)
        selected=reader.decode(selected_raw)
        need(selected is not None,'cold-import-selection-closed')
        need(set(selected)=={'schema','kind','case32','runnerSha256','financialAuthority','envelopeSha256'}
             and selected['schema']==1 and selected['kind']==purpose and selected['case32']==CASE
             and selected['financialAuthority'] is False and selected['envelopeSha256']==ENVELOPE
             and re.fullmatch('[a-f0-9]{64}',selected['runnerSha256'])
             and selected_raw==reader.canonical(selected)+b'\n','cold-import-selection')
        raw=reader.read_owned(review,4096,private=True)
        row=reader.decode(raw)
        need(digest(raw)==args.expect_review and raw==reader.canonical(row)+b'\n'
             and set(row)==({'schema','kind','case32','expiresAt','controllerSourceCommit40','financialAuthority'}
                            | ({'launchReviewSha256'} if ready else set()))
             and (not ready or isinstance(row['launchReviewSha256'],str) and re.fullmatch('[a-f0-9]{64}',row['launchReviewSha256']))
             and row['schema']==1 and row['kind']==selected['kind'] and row['case32']==CASE
             and row['financialAuthority'] is False and type(row['expiresAt']) is int
             and 0<row['expiresAt']-int(time.time()*1000)<=1800000
             and re.fullmatch('[a-f0-9]{40}',row['controllerSourceCommit40']),'cold-import-review')
        pin=row['controllerSourceCommit40']
        need(reader.git(ROOT,'rev-parse','HEAD').strip()==pin.encode()
             and reader.git(ROOT,'remote','get-url','such-gitea').strip()==REMOTE
             and pin.encode() in reader.git(ROOT,'rev-list','--first-parent','refs/remotes/such-gitea/main').splitlines()
             and not reader.git(ROOT,'status','--porcelain','--untracked-files=all')
             and reader.git(ROOT,'show',pin+':'+selector)==selected_raw,'cold-import-protected-source')
        for path,ref in [(Path(__file__).resolve(),'scripts/native-p8-c8-cold-import-parent.py'),
                         (entry,str(entry.relative_to(ROOT)))]:
            need(reader.git(ROOT,'show',pin+':'+ref)==reader.read_owned(path,65536),'cold-import-operational-bytes')
        if not (ready and delivering_ready):
            need(absent(OWNER),'cold-import-cooperative-owner-busy')
        return row, selected

    row,selected=bound()
    need(absent(parent) and absent(stage/('out' if ready else 'quarantine')),'cold-import-attempt-already-present')
    precheck=[str(h.NODE),str(entry),'--check',str(review),args.expect_review]
    h.preflight(precheck,h.clean_environment(),120)
    record={'selection':{'pairId':PAIR,'case32':CASE},'pins':{'sourceCommit40':row['controllerSourceCommit40']},
            'reviewPath':str(review),'reviewSha256':args.expect_review,'runnerSha256':selected['runnerSha256']}
    if args.mode=='--check':
        h.public_write(sys.stdout.fileno(),{'schema':1,'kind':('c8-ready-read-parent-checked' if ready else 'c8-cold-import-parent-checked'),
            'case32':CASE,'reviewSha256':args.expect_review,'controllerSourceCommit40':row['controllerSourceCommit40'],
            'envelopeSha256':ENVELOPE,'financialAuthority':False},time.monotonic()+5)
        return
    c.phase_a(reader,record)
    need(bound()==(row,selected),'cold-import-admission-changed')
    runner=c.MACHINE_RUNNERS[PAIR]
    need(digest(reader.read_owned(runner,65536,private=True))==selected['runnerSha256'],'cold-import-reviewed-runner')
    parent.mkdir(mode=0o700)
    node=terminal=listener=None
    r=w=None
    frame=bytearray()
    try:
        r,w=os.pipe()
        os.fchmod(r,0o600); os.fchmod(w,0o600)
        node_argv=[str(h.NODE),str(entry),'--verify-owned',str(review),args.expect_review]
        node=h.Child(['/usr/bin/python3','-I','-B','-c',FD_EXEC,str(r),*node_argv],h.clean_environment(),pass_fds=(r,))
        os.close(r); r=None
        end=min(time.monotonic()+120,time.monotonic()+(row['expiresAt']-int(time.time()*1000))/1000)
        def waiting():
            h.check_canceled(); node.poll()
            need(time.monotonic()<end and node.process.poll() is None and not node.buffers['out']
                 and not node.buffers['err'],'cold-import-reader-not-waiting')
        while True:
            waiting()
            try:
                node_identity=h.process_identity(node.process.pid,node_argv,h.NODE)
                break
            except h.Refusal:
                time.sleep(.01)
        parent_argv=['/usr/bin/python3','-I','-B',str(Path(__file__).resolve()),'--run','--review',
                     str(review),'--expect-review',args.expect_review]
        parent_identity=h.process_identity(os.getpid(),parent_argv,Path('/usr/bin/python3'))
        listener=c.listen_for_machine(parent)
        h.write_record(parent/'parent-launch.json',{'schema':1,'purpose':purpose,'parent':parent_identity,
            'node':node_identity,'phaseAComplete':True,'case32':CASE,'pairId':PAIR,'reviewPath':str(review),'reviewSha256':args.expect_review})
        def ready_current():
            waiting()
            need(h.process_identity(node.process.pid,node_argv,h.NODE)==node_identity,'c8-ready-fd3-child-changed')
        def read_ready_delivery():
            return ready_delivery_receipt(stage/'out/fd3-ready.json',args.expect_review,node_identity,w,reader,need,ready_current)
        readiness=None
        if ready:
            while absent(stage/'out/fd3-ready.json'):
                ready_current()
                time.sleep(.01)
            readiness=read_ready_delivery()
        h.public_write(sys.stdout.fileno(),{'schema':1,'phase':'ready','pairId':PAIR,'case32':CASE},end)
        def readable(stream):
            while True:
                waiting()
                if select.select([stream],[],[],.05)[0]: return
        readable(listener)
        connection,_=listener.accept()
        with connection:
            pid,uid,_=struct.unpack('3i',connection.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
            peer_argv=[str(h.NODE),str(runner),'--run']
            need(uid==os.getuid() and pid>1,'cold-import-runner-owner')
            identity=h.process_identity(pid,peer_argv,h.NODE)
            need(digest(reader.read_owned(runner,65536,private=True))==selected['runnerSha256'],'cold-import-runner-changed')
            h.public_write(connection.fileno(),{'schema':1,'phase':'machine-ready','pairId':PAIR,'case32':CASE,
                'reviewSha256':args.expect_review},end)
            while True:
                readable(connection)
                part=connection.recv(69-len(frame))
                if not part: break
                frame.extend(part)
                need(len(frame)<=68,'cold-import-frame-bound')
            need(len(frame)==68 and all(b in b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_' for b in frame[4:]),
                 'cold-import-frame-shape')
            h.password_frame(frame)
        listener.close();listener=None
        while not h.gone(pid):
            waiting()
            try: current=h.process_identity(pid,peer_argv,h.NODE)
            except h.Refusal: time.sleep(.01)
            else:
                need(current==identity,'cold-import-runner-changed')
                time.sleep(.01)
        response=h.Lines(sys.stdin.fileno())
        need(response.read(end,waiting,4096)=={'schema':1,'phase':'machine-broker-retired','case32':CASE,
             'reviewSha256':args.expect_review} and not response.buffer,'cold-import-broker-retirement')
        need(bound(delivering_ready=ready)==(row,selected) and digest(reader.read_owned(runner,65536,private=True))==selected['runnerSha256'],
             'cold-import-delivery-binding')
        def delivery_current():
            if ready:
                need(read_ready_delivery()==readiness,'c8-ready-fd3-receipt-changed')
            else:
                waiting()
        c.deliver_frame(frame,w,delivery_current if ready else waiting)
        os.close(w);w=None
        code=node.wait(330)
        result=h.decode(bytes(node.buffers['out']))
        if ready:
            need(not node.buffers['err'] and check_ready_result(result,code),'c8-ready-terminal')
        else:
            need(not node.buffers['err'] and set(result)=={'schema','kind','verified','ok','cause','financialAuthority'}
             and type(result['schema']) is int and result['schema']==1 and result['kind']=='created-cold-saved-case-verification'
             and result['financialAuthority'] is False and type(result['ok']) is bool and result['verified'] is result['ok']
             and re.fullmatch('[a-z][a-z0-9-]{1,80}',result['cause']) and (result['cause']=='none') is result['ok']
             and code==(0 if result['ok'] else 1),'cold-import-terminal')
        terminal=node.retire();node=None
        need(terminal=={'exit':code,'groupKnown':True,'groupRetired':True,'forced':False},'cold-import-terminal-retirement')
        h.write_record(parent/'parent-result.json',{'schema':1,'result':result,'retirement':terminal,'financialAuthority':False})
        h.public_write(sys.stdout.fileno(),result,time.monotonic()+5)
        return code
    finally:
        frame[:]=b'\0'*len(frame)
        if listener is not None: listener.close()
        for fd in (r,w):
            if fd is not None: os.close(fd)
        if node is not None: terminal=node.retire()
        if terminal is not None: h.write_record(parent/'node-retirement.json',terminal)

if __name__=='__main__':
    try:
        parser=argparse.ArgumentParser(description=__doc__)
        mode=parser.add_mutually_exclusive_group(required=True)
        mode.add_argument('--check',dest='mode',action='store_const',const='--check')
        mode.add_argument('--run',dest='mode',action='store_const',const='--run')
        parser.add_argument('--review',type=Path,required=True)
        parser.add_argument('--expect-review',required=True)
        args=parser.parse_args()
        _,selector,_,purpose=role_for(args.review)
        if (ROOT/selector).read_bytes()==b'null\n':
            raise ValueError('c8-ready-selection-closed' if purpose==READY_PURPOSE else 'cold-import-selection-closed')
        c=load_controller();reader=c.load_reader(PAIR);h=c.load_support()
        with h.cancellation(): code=main(args,c,reader,h)
    except BaseException as error:
        cause=getattr(error,'cause',str(error) if type(error) is ValueError else 'cold-import-parent-refused')
        print(cause if isinstance(cause,str) and re.fullmatch('[a-z][a-z0-9_-]{1,99}',cause) else 'cold-import-parent-refused',file=sys.stderr)
        raise SystemExit(1) from None
    raise SystemExit(code)
