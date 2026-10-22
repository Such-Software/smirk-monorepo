import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,chmodSync,realpathSync,rmSync,symlinkSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {canonical,digest,derive,validateContext,DOMAIN,run} from '../derive-basicswap-backup-key';
import {computeSeedFingerprint} from '../../packages/core/src/hd';
// Published BIP39 vector, never owner custody or usable recovery material.
const PUBLIC_MNEMONIC='abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const provider=resolve('scripts/derive-basicswap-backup-key.ts');
const context=()=>({domain:DOMAIN,network:'mainnet',backup_id:'public-test',review_sha256:'a'.repeat(64),source_commit:'277b46b0278f1cc76199f7e847988647a1b36e38',helper_sha256:digest(readFileSync(resolve('scripts/backup-basicswap-mainnet-profile.py'))),provider_sha256:digest(readFileSync(provider)),provider_path:provider,salt:'b'.repeat(64),wallet_label:'alice',wallet_fingerprint:computeSeedFingerprint(PUBLIC_MNEMONIC),profile:'/PUBLIC/peer-a',profile_node:{device:'1',inode:'2'},recovery_directory:'/PUBLIC/recovery',admission_sha256:'c'.repeat(64),limits:{entries:100,file_bytes:4096,total_bytes:16384}});
test('backup HKDF has an exact distinct scope and normalized BIP39 input',()=>{
 const c=context(),key=derive(PUBLIC_MNEMONIC,c);
 assert.equal(key.length,32);assert.deepEqual(key,derive(PUBLIC_MNEMONIC.normalize('NFKD'),c));
 for(const changed of [{review_sha256:'d'.repeat(64)},{salt:'e'.repeat(64)},{profile:'/PUBLIC/peer-b'},{backup_id:'different'}]) assert.notDeepEqual(key,derive(PUBLIC_MNEMONIC,{...c,...changed}));
 assert.throws(()=>derive(PUBLIC_MNEMONIC,{...c,wallet_fingerprint:'f'.repeat(64)}));
 assert.throws(()=>derive('PUBLIC_INVALID_MNEMONIC',c));key.fill(0);
});
test('context refuses unknown domains, schema ambiguity and bounds',()=>{
 for(const change of [{domain:'other'},{network:'regtest'},{salt:'0'.repeat(64)},{profile:'relative'},{wallet_label:'other'},{limits:{entries:1,file_bytes:10,total_bytes:1}},{profile_node:{device:1,inode:'2'}}]) assert.throws(()=>validateContext({...context(),...change}));
 assert.throws(()=>validateContext({...context(),unknown:true}));
 assert.equal(canonical({b:2,a:{y:true,x:'é'}}),'{"a":{"x":"é","y":true},"b":2}');
});
test('default check reads metadata without parsing invalid synthetic custody',async()=>{
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'smirk-backup-public-'));chmodSync(dir,0o700);
 try{
  const custody=join(dir,'custody'),planfile=join(dir,'plan');
  writeFileSync(custody,'PUBLIC_CANARY_NOT_VALID_CUSTODY',{mode:0o600});
  const plan={schema:1,context:context(),admission_path:join(dir,'public-admission'),custody_file:custody};
  writeFileSync(planfile,canonical(plan),{mode:0o600});
  const status=await run(['--plan',planfile]);assert.equal(status.custody_read,false);assert.equal(status.key_written,false);assert.ok(!JSON.stringify(status).includes('CANARY'));
  await assert.rejects(run(['--plan',planfile,'--execute']));
  await assert.rejects(run(['--plan',planfile,'--execute','--expect-plan',digest(canonical(plan)),'--expect-source',plan.context.provider_sha256,'--wallet','alice','--custody-file',custody,'--key-fd','1']));
  chmodSync(custody,0o644);await assert.rejects(run(['--plan',planfile]));chmodSync(custody,0o600);
  const link=join(dir,'link');symlinkSync(custody,link);writeFileSync(planfile,canonical({...plan,custody_file:link}));await assert.rejects(run(['--plan',planfile]));
  writeFileSync(planfile,canonical({...plan,context:{...plan.context,provider_sha256:'0'.repeat(64)}}));await assert.rejects(run(['--plan',planfile]));
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('actual provider writes only a scoped 32-byte inherited pipe, independently matching HKDF',async()=>{
 const {spawnSync}=await import('node:child_process');
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'smirk-backup-pipe-public-'));chmodSync(dir,0o700);
 try{
  const custody=join(dir,'custody'),planfile=join(dir,'plan');
  writeFileSync(custody,`SMOKE_ALICE_MNEMONIC='${PUBLIC_MNEMONIC}'\n`,{mode:0o600});
  const plan={schema:1,context:context(),admission_path:join(dir,'public-admission'),custody_file:custody};
  writeFileSync(planfile,canonical(plan),{mode:0o600});
  const program=String.raw`
import hashlib,hmac,json,os,resource,subprocess,sys
p=json.load(sys.stdin);resource.setrlimit(resource.RLIMIT_CORE,(0,0))
raw=json.dumps(p['plan'],sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
read,write=os.pipe()
cmd=[p['node'],'--import','tsx',p['source'],'--execute','--plan',p['path'],'--expect-plan',hashlib.sha256(raw).hexdigest(),'--expect-source',p['plan']['context']['provider_sha256'],'--wallet','alice','--custody-file',p['plan']['custody_file'],'--key-fd',str(write)]
child=subprocess.Popen(cmd,pass_fds=(write,),stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env={k:v for k,v in os.environ.items() if k!='NODE_TEST_CONTEXT'})
os.close(write)
try:
 stdout,stderr=child.communicate(timeout=15);key=os.read(read,33)
finally:os.close(read)
seed=hashlib.pbkdf2_hmac('sha512',p['mnemonic'].encode(),b'mnemonic',2048)
c=p['plan']['context'];scope=json.dumps(c,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
prk=hmac.new(bytes.fromhex(c['salt']),seed,hashlib.sha256).digest()
info=c['domain'].encode()+b'\x00'+hashlib.sha256(scope).digest()
expected=hmac.new(prk,info+b'\x01',hashlib.sha256).digest()
try:receipt=json.loads(stdout)
except Exception:receipt={}
print(json.dumps({'child_ok':child.returncode==0,'exact_pipe':len(key)==32 and hmac.compare_digest(key,expected),'safe_status':receipt.get('ok') is True and receipt.get('key_written') is True,'no_plaintext_output':p['mnemonic'].encode() not in stdout+stderr and key.hex().encode() not in stdout+stderr,'stderr_empty':not stderr}))
`;
  const child=spawnSync('python3',['-c',program],{input:JSON.stringify({node:process.execPath,source:provider,path:planfile,plan,mnemonic:PUBLIC_MNEMONIC}),encoding:'utf8',timeout:20000,maxBuffer:8192});
  assert.equal(child.error,undefined);assert.equal(child.status,0,'public provider fixture failed');
  const receipt=JSON.parse(child.stdout);assert.ok(receipt.child_ok);assert.ok(receipt.exact_pipe);assert.ok(receipt.safe_status);assert.ok(receipt.no_plaintext_output);assert.ok(receipt.stderr_empty);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
