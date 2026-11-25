import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const repo=new URL('../../../',import.meta.url), parent=fileURLToPath(new URL('scripts/native-p8-c8-cold-import-parent.py',repo));
const nodeEntry=fileURLToPath(new URL('./native-p8-c8-ready-read.mjs',import.meta.url));
const ready='/home/jw/Build/smirk-p8-deb-20261121/lw-c8cfb9a6/ready-read/review.json';
test('the new Ready parent and Node commands refuse before opening any original profile or receipt',()=>{
 const python=spawnSync('python3',['-I','-B',parent,'--check','--review',ready,'--expect-review','c'.repeat(64)],{encoding:'utf8'});
 assert.equal(python.status,1);assert.equal(python.stdout,'');assert.match(python.stderr,/c8-ready-selection-closed/);
 const node=spawnSync(process.execPath,[nodeEntry,'--check',ready,'c'.repeat(64)],{encoding:'utf8'});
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
