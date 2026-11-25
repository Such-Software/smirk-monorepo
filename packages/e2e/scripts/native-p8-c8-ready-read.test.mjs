import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo=new URL('../../../',import.meta.url), parent=fileURLToPath(new URL('scripts/native-p8-c8-cold-import-parent.py',repo));
const ready='/home/jw/Build/smirk-p8-deb-20261121/lw-c8cfb9a6/ready-read/review.json';
test('closed Ready selection refuses before opening any original profile or receipt',t=>{
 const root=mkdtempSync(join(realpathSync(tmpdir()),'smirk-c8-null-selection-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const dir=join(root,'packages/e2e/scripts');
 mkdirSync(dir,{recursive:true});
 mkdirSync(join(root,'scripts'));
 const closedParent=join(root,'scripts/native-p8-c8-cold-import-parent.py');
 copyFileSync(parent,closedParent);
 for(const name of ['native-c8-ready-diagnostic.mjs','native-p8-live-policy.mjs','native-p8-c8-ready-read.mjs']){
  copyFileSync(new URL(name,import.meta.url),join(dir,name));
 }
 writeFileSync(join(dir,'native-p8-c8-ready-read-selection.json'),'null\n',{mode:0o600});
 const python=spawnSync('python3',['-I','-B',closedParent,'--check','--review',ready,'--expect-review','c'.repeat(64)],{encoding:'utf8'});
 assert.equal(python.status,1);assert.equal(python.stdout,'');assert.match(python.stderr,/c8-ready-selection-closed/);
 const node=spawnSync(process.execPath,[join(dir,'native-p8-c8-ready-read.mjs'),'--check',ready,'c'.repeat(64)],{encoding:'utf8'});
 assert.equal(node.status,1);assert.equal(node.stderr,'');
 const row=JSON.parse(node.stdout);assert.match(row.cause,/selection-closed/);assert.equal(row.financialAuthority,false);
});
test('the owning parent pins i2 and Ready scope independently and admits only value-free Ready terminal shapes',()=>{
 const testSource=`
import runpy,sys
from pathlib import Path
api=runpy.run_path(sys.argv[1])
old=api['role_for'](api['REVIEW'])
new=api['role_for'](api['READY_STAGE']/'review.json')
assert old[0].name=='i2' and old[3]==api['COLD_PURPOSE']
assert new[0].name=='ready-read' and new[3]==api['READY_PURPOSE']
assert old[1]!=new[1] and old[2]!=new[2]
try:api['role_for'](Path('/somewhere/review.json'))
except ValueError:pass
else:raise AssertionError('foreign review admitted')
check=api['check_ready_result']
result=dict(schema=1,kind='private-c8-native-ready-unfunded',caseId='a'*64,descriptorDigest32='b'*64,
    metadataDigest32='c'*64,identitySha256='d'*64,reservedUnsigned=True,inputMatched=True,noFundingIntent=True,
    resourcesRetired=True,observedAt=100,financialAuthority=False)
assert check(result,0)
for key in ('resourcesRetired','noFundingIntent','reservedUnsigned','inputMatched'):
    assert not check(dict(result,**{key:False}),0)
assert not check(dict(result,extra='foreign'),0)
assert not check(dict(result,financialAuthority=True),0)
assert not check(result,1)
assert not check(dict(result,schema=True),0)
assert check(dict(schema=1,kind='private-c8-ready-owner-refused',cause='c8-ready-test',financialAuthority=False),1)
`;
 const output=spawnSync('python3',['-I','-B','-c',testSource,parent],{encoding:'utf8'});
 assert.equal(output.status,0,output.stderr);
});

test('password delivery requires the exact child-held owner, receipt, and fd3',()=>{
 const fixture=`
import hashlib,json,os,runpy,sys,tempfile
from pathlib import Path
from types import SimpleNamespace
api=runpy.run_path(sys.argv[1]); check=api['ready_delivery_receipt']
canonical=lambda row:json.dumps(row,sort_keys=True,separators=(',',':')).encode()
reader=SimpleNamespace(canonical=canonical,decode=json.loads,read_owned=lambda path,*args,**kwargs:path.read_bytes())
h=lambda raw:hashlib.sha256(raw).hexdigest()
def need(ok,cause):
    if not ok:raise ValueError(cause)
def refusal(call):
    try:call()
    except (ValueError,OSError):pass
    else:raise AssertionError('invalid child delivery admitted')
with tempfile.TemporaryDirectory() as d:
    root=Path(d); owner=root/'lock'; ready=root/'ready'; pipe=root/'pipe'
    check.__globals__['OWNER']=owner
    pid=453; node={'pid':pid,'startTicks':17}; review='a'*64
    fdroot=root/str(pid)/'fd'; fdroot.mkdir(parents=True)
    os.mkfifo(pipe,0o600);writer=os.open(pipe,os.O_RDWR|os.O_NONBLOCK)
    (fdroot/'3').symlink_to(pipe)
    marker_raw=canonical(dict(schema=1,kind='locked-stock-funding-inspection-owner',pid=pid,
                              startedAt=123,unknownRetirementRequiresReview=True))+b'\\n'
    def record():
        st=owner.lstat()
        return dict(schema=1,kind='c8-ready-fd3',case32=api['CASE'],reviewSha256=review,financialAuthority=False,
                    marker=dict(device=str(st.st_dev),inode=str(st.st_ino),uid=st.st_uid,mode=st.st_mode,nlink=str(st.st_nlink),
                                bytes=st.st_size,rawSha256=h(marker_raw),pid=pid,startedAt=123))
    def verify(current=lambda:None):
        return check(ready,review,node,writer,reader,need,current,proc=root)
    try:
        owner.write_bytes(marker_raw);owner.chmod(0o600)
        refusal(verify)
        row=record(); ready.write_bytes(canonical(row)+b'\\n')
        refusal(verify)
        (fdroot/'12').symlink_to(owner)
        assert verify()==h(ready.read_bytes())
        refusal(lambda:verify(lambda:need(False,'child-retired')))
        ready.write_bytes(canonical(dict(row,reviewSha256='b'*64))+b'\\n')
        refusal(verify)
        ready.write_bytes(canonical(dict(row,marker=dict(row['marker'],pid=456)))+b'\\n')
        refusal(verify)
        ready.write_bytes(canonical(row)+b'\\n')
        (fdroot/'3').unlink();(fdroot/'3').symlink_to(owner)
        refusal(verify)
        (fdroot/'3').unlink();(fdroot/'3').symlink_to(pipe)
        owner.rename(root/'before');owner.write_bytes(marker_raw);owner.chmod(0o600)
        refusal(verify)
    finally:os.close(writer)
`;
 const result=spawnSync('python3',['-I','-B','-c',fixture,parent],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
