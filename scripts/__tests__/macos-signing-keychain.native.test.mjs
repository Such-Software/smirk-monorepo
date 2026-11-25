/** Owned synthetic identities only. This does not qualify Apple trust or company signing. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID,X509Certificate} from 'node:crypto';
import {mkdtempSync,realpathSync,writeFileSync,readFileSync,chmodSync,openSync,closeSync,lstatSync,existsSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const mac=process.platform==='darwin';
const SYNTHETIC_SIGNER='PUBLIC_DUMMY_CODE_SIGNING';
const AD_HOC_ID='smirk-owned-synthetic-diagnostic';

function signingFailure(result) {
 if(result.error?.code==='ETIMEDOUT')return 'command-timeout';
 if(result.error)return 'command-start-failed';
 if(result.signal)return 'command-signaled';
 // Match only known Security errors. Never echo diagnostics, file paths, or identity data.
 const diagnostic=result.stderr??'';
 if(/\bCSSMERR_TP_NOT_TRUSTED\b/.test(diagnostic))return 'certificate-not-trusted';
 if(/\berrSecItemNotFound\b|(?:^|[^\w-])-25300(?!\d)|\bno identity found\b/i.test(diagnostic))return 'signing-item-not-found';
 if(/\berrSecInteractionNotAllowed\b|(?:^|[^\w-])-25308(?!\d)/.test(diagnostic))return 'interaction-not-allowed';
 if(/\berrSecInternalComponent\b/.test(diagnostic))return 'security-internal-component';
 return 'command-failed';
}

function requireSigningSuccess(result,stage) {
 if(result.status!==0)assert.fail(`Owned synthetic ${stage} failed (${signingFailure(result)})`);
}

// This is narrower than the redacted diagnostics classifier. Require the actual
// tool's complete trust-refusal output for the fixed synthetic signer and file.
function explicitSyntheticTrustRefusal(result,binary) {
 if(result.status!==1||result.signal||result.error||result.stdout!==''||typeof result.stderr!=='string'||result.stderr.length>4096)return false;
 const lines=result.stderr.split('\n');
 if(lines.pop()!=='')return false;
 if(lines[0]===`${binary}: replacing existing signature`)lines.shift();
 const message=`Warning: unable to build chain to self-signed root for signer "${SYNTHETIC_SIGNER}"`;
 const error=lines.at(-1);
 return (lines.length===1&&error===`${binary}: CSSMERR_TP_NOT_TRUSTED`)
  || (lines.length===2&&lines[0]===message&&[`${binary}: CSSMERR_TP_NOT_TRUSTED`,`${binary}: errSecInternalComponent`].includes(error));
}

// The original macOS 15 runner recorded this error in unified logging even
// when codesign did not report the trust result on stderr.
function currentSyntheticTrustEvents(output,pid,startedAt,endedAt) {
 if(typeof output!=='string')return 'schema-refused';
 if(Buffer.byteLength(output)>65536)return 'output-bound';
 let rows;
 try{rows=JSON.parse(output)}catch{return 'schema-refused'}
 if(!Array.isArray(rows)||rows.length>128)return 'schema-refused';
 let matched=false;
 for(const row of rows){
  if(!row||typeof row!=='object'||Array.isArray(row)||typeof row.timestamp!=='string')return 'schema-refused';
  const timestamp=Date.parse(row.timestamp);
  if(!Number.isFinite(timestamp))return 'schema-refused';
  if(timestamp<startedAt||timestamp>endedAt)continue;
  if(row.processImagePath!=='/usr/bin/codesign'||typeof row.eventMessage!=='string')return 'schema-refused';
  if(!Number.isSafeInteger(row.processID)||row.processID<=1)return 'schema-refused';
  if(Object.hasOwn(row,'processIdentifier')&&row.processIdentifier!==row.processID)return 'schema-refused';
  if(row.processID===pid&&/\bCSSMERR_TP_NOT_TRUSTED\b/.test(row.eventMessage))matched=true;
 }
 return matched?'matched':'no-match';
}

function syntheticStderrShape(result,binary) {
 const internal=`${binary}: errSecInternalComponent\n`, replacement=`${binary}: replacing existing signature\n`;
 if(typeof result.stderr!=='string')return 'unavailable';
 if(result.stderr==='')return 'empty';
 if(result.stderr===internal)return 'internal-component';
 if(result.stderr===replacement+internal)return 'replacement-and-internal';
 if(result.stderr===replacement)return 'replacement-only';
 return 'unclassified';
}

function observeSyntheticTrustLog(result,binary,startedAt,endedAt,readLog) {
 if(result.status!==1||result.error||result.signal||result.stdout!==''||!Number.isSafeInteger(result.pid)||result.pid<=1
  ||!Number.isSafeInteger(startedAt)||!Number.isSafeInteger(endedAt)||endedAt<startedAt||endedAt-startedAt>30000)return 'ineligible-exit';
 if(!['empty','internal-component','replacement-and-internal'].includes(syntheticStderrShape(result,binary)))return 'ineligible-stderr';
 const log=readLog(result.pid);
 if(log.error?.code==='ETIMEDOUT')return 'timeout';
 if(log.error?.code==='ENOBUFS')return 'output-bound';
 if(log.status!==0||log.error||log.signal)return 'reader-unavailable';
 return currentSyntheticTrustEvents(log.stdout,result.pid,startedAt,endedAt);
}

async function pollSyntheticTrustLog(result,binary,startedAt,endedAt,readLog,wait=delay) {
 const first=observeSyntheticTrustLog(result,binary,startedAt,endedAt,readLog);
 if(first!=='no-match')return [first];
 // A complete first read can precede delivery of the event. The retry still
 // requires the same child PID, original invocation window and failure shape.
 await wait(1500);
 return [first,observeSyntheticTrustLog(result,binary,startedAt,endedAt,readLog)];
}

function syntheticSignObservation(result,binary,startedAt,endedAt,logStates) {
 const status=Number.isInteger(result.status)&&result.status>=0&&result.status<=255?result.status:null;
 const pid=Number.isSafeInteger(result.pid)&&result.pid>1?result.pid:null;
 const stdout=typeof result.stdout!=='string'?'unavailable':result.stdout===''?'empty':'present';
 return JSON.stringify({status,pid,startedAt,endedAt,stdout,stderr:syntheticStderrShape(result,binary),logStates});
}

function assertOwnedTarget(binary,before,contents){
 const current=lstatSync(binary);
 assert.ok(realpathSync(binary)===binary&&current.isFile()&&current.uid===process.getuid()&&current.nlink===1
  &&(current.mode&0o022)===0&&current.dev===before.dev&&current.ino===before.ino&&readFileSync(binary).equals(contents),
  'Trust refusal did not leave the exact compiled owned target');
}

function proveAdHocSignature(runAdapter,run,binary){
 requireSigningSuccess(runAdapter(['--force','--sign','-','--timestamp=none','--identifier',AD_HOC_ID,binary]),'ad-hoc codesign');
 requireSigningSuccess(run('/usr/bin/codesign',['--verify','--strict',binary]),'ad-hoc verification');
 const display=run('/usr/bin/codesign',['--display','--verbose=4',binary]);
 requireSigningSuccess(display,'ad-hoc signature inspection');
 const details=display.stderr.split('\n');
 assert.ok(details.includes('Signature=adhoc')&&details.includes(`Identifier=${AD_HOC_ID}`)
  &&!details.some(line=>line.startsWith('Authority=')),'The target lacks the explicitly produced ad-hoc signature');
}

test('only exact explicit synthetic signer trust refusals admit the ad-hoc proof',()=>{
 const binary='/private/fixture/owned-binary', warning=`Warning: unable to build chain to self-signed root for signer "${SYNTHETIC_SIGNER}"`;
 const request=(stderr,other={})=>({status:1,stdout:'',stderr,...other});
 const internal=`${binary}: errSecInternalComponent`, explicit=`${binary}: CSSMERR_TP_NOT_TRUSTED`;
 for(const stderr of [`${explicit}\n`,`${warning}\n${internal}\n`,`${binary}: replacing existing signature\n${warning}\n${explicit}\n`]){
  assert.ok(explicitSyntheticTrustRefusal(request(stderr),binary));
 }
 for(const stderr of [`${internal}\n`,`${warning}\n`,`${warning}\n${internal}`,`${warning}\n${internal}\n\n`,
  `${warning}\n${binary}: errSecInteractionNotAllowed\n`,`${warning}\n${binary}: -25300\n`,
  `${warning}\n${internal}\n${binary}: permission denied\n`,`${explicit}\n${explicit}\n`,
  `${warning.replace(SYNTHETIC_SIGNER,'FOREIGN')}\n${internal}\n`,`${warning}\n${internal.replace(binary,binary+'-changed')}\n`,
  `unclassified CSSMERR_TP_NOT_TRUSTED\n`])assert.equal(explicitSyntheticTrustRefusal(request(stderr),binary),false);
 for(const other of [{status:0},{status:2},{stdout:'foreign output'},{error:{code:'ETIMEDOUT'}},{signal:'SIGTERM'}]){
  assert.equal(explicitSyntheticTrustRefusal(request(`${explicit}\n`,other),binary),false);
 }
});

test('a native trust event can qualify only the exact synthetic codesign process and invocation',()=>{
 const binary='/private/fixture/owned-binary',pid=2352,startedAt=Date.parse('2026-11-24T14:42:46.475Z'),endedAt=startedAt+50;
 const result={status:1,pid,stdout:'',stderr:''};
 const event={timestamp:'2026-11-24 14:42:46.500000+0000',processImagePath:'/usr/bin/codesign',
  processID:pid,eventMessage:'CSSMERR_TP_NOT_TRUSTED'};
 const check=(signed=result,rows=[event],log={})=>observeSyntheticTrustLog(signed,binary,startedAt,endedAt,
  ()=>({status:0,stdout:JSON.stringify(rows),...log}))==='matched';
 assert.equal(check(),true);
 assert.equal(check({...result,stderr:`${binary}: errSecInternalComponent\n`}),true);
 for(const stderr of ['unknown error','errSecInteractionNotAllowed','no identity found','-25300',
  `${binary}: errSecInternalComponent\n${binary}: permission denied\n`]){
  assert.equal(check({...result,stderr}),false);
 }
 for(const change of [{processID:pid+1},{processID:String(pid)},{processIdentifier:pid+1},
  {timestamp:'2026-11-24 14:41:46.500000+0000'},{timestamp:'2026-11-24 14:42:46.550000+0000'},
  {eventMessage:'CSSMERR_TP_NOT_TRUSTED_OTHER'},{processImagePath:'/usr/bin/security'}]){
  assert.equal(check(result,[{...event,...change}]),false);
 }
 for(const rows of [[],null,[event,null],Array(129).fill(event)])assert.equal(check(result,rows),false);
 for(const log of [{status:1},{signal:'SIGTERM'},{error:{code:'ETIMEDOUT'}},{stdout:'invalid'},{stdout:' '.repeat(65_537)}]){
  assert.equal(check(result,[event],log),false);
 }
 for(const change of [{status:0},{status:2},{stdout:'foreign'},{error:{code:'ENOENT'}},{signal:'SIGKILL'},{pid:1}]){
  assert.equal(observeSyntheticTrustLog({...result,...change},binary,startedAt,endedAt,()=>assert.fail('Unqualified failure read the log')),'ineligible-exit');
 }
});

test('the delayed trust read keeps its original invocation and reports only typed evidence',async()=>{
 const binary='/private/fixture/owned-binary',pid=2352,startedAt=Date.parse('2026-11-24T14:42:46.475Z'),endedAt=startedAt+50;
 const signed={status:1,pid,stdout:'',stderr:''};
 const event={timestamp:'2026-11-24 14:42:46.500000+0000',processImagePath:'/usr/bin/codesign',processID:pid,
  eventMessage:'CSSMERR_TP_NOT_TRUSTED'};
 for(const [row,expected] of [[event,'matched'],[{...event,processID:pid+1},'no-match'],
  [{...event,timestamp:'2026-11-24 14:42:46.550000+0000'},'no-match']]){
  const rows=['[]',JSON.stringify([row])], waits=[], selected=[];
  const result=await pollSyntheticTrustLog(signed,binary,startedAt,endedAt,
   child=>{selected.push(child);return {status:0,stdout:rows.shift()};},ms=>{waits.push(ms);return Promise.resolve();});
  assert.deepEqual(result,['no-match',expected]);
  assert.deepEqual(selected,[pid,pid]);
  assert.ok(waits.length===1&&waits[0]>0&&waits[0]<=2000);
 }
 assert.deepEqual(await pollSyntheticTrustLog({...signed,stderr:`${binary}: replacing existing signature\n`},
  binary,startedAt,endedAt,()=>assert.fail('Unqualified stderr read the log'),()=>assert.fail('Unqualified stderr waited')),
 ['ineligible-stderr']);
 assert.deepEqual(await pollSyntheticTrustLog(signed,binary,startedAt,endedAt,
  ()=>({status:0,stdout:'invalid'}),()=>assert.fail('Invalid data was retried')),['schema-refused']);
 const privateCanary='FUNDLESS_PRIVATE_CHECK';
 const row=JSON.parse(syntheticSignObservation({...signed,stdout:privateCanary,stderr:privateCanary},
  binary,startedAt,endedAt,['ineligible-exit']));
 assert.deepEqual(row,{status:1,pid,startedAt,endedAt,stdout:'present',stderr:'unclassified',logStates:['ineligible-exit']});
});

test('synthetic signing diagnostics emit only fixed cause labels',()=>{
 for(const [stderr,cause] of [
  ['warning: CSSMERR_TP_NOT_TRUSTED; errSecInternalComponent','certificate-not-trusted'],
  ['security result -25300','signing-item-not-found'],
  ['errSecInteractionNotAllowed','interaction-not-allowed'],
  ['errSecInternalComponent','security-internal-component'],
  ['unrecognized failure -253000','command-failed'],
 ])assert.equal(signingFailure({status:1,stderr:'/tmp/private-fixture PUBLIC_SYNTHETIC_CANARY '+stderr}),cause);
 assert.equal(signingFailure({status:null,error:{code:'ETIMEDOUT'}}),'command-timeout');
 assert.equal(signingFailure({status:null,error:{code:'ENOENT'}}),'command-start-failed');
 assert.equal(signingFailure({status:null,signal:'SIGTERM'}),'command-signaled');
});
function fixture(t){
 const parent=realpathSync(mkdtempSync(join(tmpdir(),'smirk-keychain-native-'))),work=mkdtempSync(join(parent,'smirk-macos-sign.')),keychain=join(work,'signing.keychain-db');
 const password=randomBytes(32).toString('hex'),identity=SYNTHETIC_SIGNER;
 const env={...process.env,OWNED_TEST_P12_PASSWORD:password,APPLE_CERTIFICATE_PASSWORD:password,APPLE_SIGNING_IDENTITY:identity,RUNNER_TEMP:parent,SMIRK_MACOS_SIGNING_KEYCHAIN:keychain};
 const run=(program,args,options={})=>{assert.ok(args.every(value=>!value.includes(password)),'Synthetic credential reached process arguments');return spawnSync(program,args,{env,encoding:'utf8',timeout:30000,...options})};
 const search=()=>{const result=run('/usr/bin/security',['list-keychains','-d','user']);assert.equal(result.status,0,'User keychain search list is unavailable');return result.stdout;};
 const before=search();
 t.after(()=>{
  if(existsSync(keychain)){const cleanup=run('/usr/bin/security',['delete-keychain',keychain]);assert.equal(cleanup.status,0,'Owned keychain cleanup failed');}
  assert.equal(search(),before,'User keychain search list changed');rmSync(parent,{recursive:true,force:true});
 });
 const compiled=run('/usr/bin/xcrun',['clang','-fobjc-arc','-Wall','-Wextra','-Werror','-Wno-deprecated-declarations','-framework','Foundation','-framework','Security',join(root,'scripts/ci/macos-signing-keychain.m'),'-o',join(work,'helper')]);assert.equal(compiled.status,0,'Native helper compilation failed');
 writeFileSync(join(work,'certificate.cnf'),'[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=PUBLIC_DUMMY_CODE_SIGNING\n[ext]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=codeSigning\n',{mode:0o600});
 const generated=run('/usr/bin/openssl',['req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-sha256','-config',join(work,'certificate.cnf'),'-keyout',join(work,'identity.key'),'-out',join(work,'identity.crt')]);assert.equal(generated.status,0,'Synthetic identity generation failed');chmodSync(join(work,'identity.key'),0o600);
 const packaged=run('/usr/bin/openssl',['pkcs12','-export','-inkey',join(work,'identity.key'),'-in',join(work,'identity.crt'),'-out',join(work,'identity.p12'),'-keypbe','PBE-SHA1-3DES','-certpbe','PBE-SHA1-3DES','-macalg','sha1','-passout','env:OWNED_TEST_P12_PASSWORD']);assert.equal(packaged.status,0,'Synthetic PKCS12 generation failed');chmodSync(join(work,'identity.p12'),0o600);
 const invoke=(path=join(work,'identity.p12'),changes={})=>{const fd=openSync(path,'r');try{const value=run(join(work,'helper'),[keychain],{env:{...env,...changes},stdio:[fd,'pipe','pipe']});assert.ok(!value.stdout.includes(password)&&!value.stderr.includes(password),'Synthetic credential reached helper output');return value;}finally{closeSync(fd)}};
 return {work,keychain,env,run,invoke,before,search,password};
}

test('native helper imports and signs through the fixed adapter without changing user keychains',{skip:!mac},async t=>{
 const f=fixture(t);assert.equal(f.invoke().status,0,'Synthetic native import failed');assert.equal(f.search(),f.before);
 const certificate=new X509Certificate(readFileSync(join(f.work,'identity.crt')));
 assert.ok(certificate.subject===`CN=${SYNTHETIC_SIGNER}`&&certificate.issuer===certificate.subject&&certificate.verify(certificate.publicKey),
  'Synthetic certificate subject, issuer or self-signature differs');
 const fingerprint=certificate.fingerprint.replaceAll(':','');
 assert.ok(/^[0-9A-F]{40}$/.test(fingerprint),'Synthetic certificate fingerprint differs');
 const proveKeychainScope=()=>{
  const imported=f.run('/usr/bin/security',['find-certificate','-a','-p',f.keychain]);
  assert.ok(imported.status===0&&imported.stdout.trim()===certificate.toString().trim(),'Private keychain certificate inventory differs');
  assert.equal(f.search(),f.before);
 };
 proveKeychainScope();
 const binary=join(f.work,'owned-binary');
 // Build a user-owned Mach-O with no platform signature or inherited binary metadata.
 const built=f.run('/usr/bin/xcrun',['clang','-x','c','-','-o',binary],{input:'int main(void) { return 0; }\n'});
 assert.equal(built.status,0,'Owned synthetic Mach-O compilation failed');
 const compiled=lstatSync(binary),contents=readFileSync(binary);
 assertOwnedTarget(binary,compiled,contents);
 const runAdapter=args=>f.run('/bin/bash',[join(root,'scripts/ci/codesign-with-private-keychain.sh'),...args]);
 const startedAt=Date.now();
 const signed=runAdapter(['--force','--sign',fingerprint,'--timestamp=none',binary]);
 const endedAt=Date.now();
 const readTrustLog=pid=>f.run('/usr/bin/log',['show','--style','json','--last','1m','--info','--debug','--predicate',
  `processIdentifier == ${pid} AND processImagePath == "/usr/bin/codesign" AND eventMessage CONTAINS "CSSMERR_TP_NOT_TRUSTED"`],
  {timeout:8000,maxBuffer:65536,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
 const exactStderr=explicitSyntheticTrustRefusal(signed,binary);
 const trustLogStates=signed.status===0||exactStderr?[]:await pollSyntheticTrustLog(signed,binary,startedAt,endedAt,readTrustLog);
 if(exactStderr||trustLogStates.at(-1)==='matched'){
  assertOwnedTarget(binary,compiled,contents);
  proveKeychainScope();
  proveAdHocSignature(runAdapter,f.run,binary);
  t.diagnostic('Generated self-signed identity was explicitly untrusted; the owned target passed strict ad-hoc verification.');
 }else{
  if(signed.status!==0)t.diagnostic('Synthetic signing evidence '+syntheticSignObservation(signed,binary,startedAt,endedAt,trustLogStates));
  requireSigningSuccess(signed,'codesign');
  requireSigningSuccess(f.run('/usr/bin/codesign',['--verify','--strict',binary]),'verification');
 }
 proveKeychainScope();
 assert.notEqual(runAdapter(['--keychain','/unadmitted',binary]).status,0,'Caller keychain override was admitted');
});
for(const kind of ['wrong-password','wrong-identity','readable-input'])test('native helper refuses '+kind+' and deletes its owned keychain',{skip:!mac},t=>{
 const f=fixture(t);if(kind==='readable-input')chmodSync(join(f.work,'identity.p12'),0o644);
 const result=f.invoke(undefined,kind==='wrong-password'?{APPLE_CERTIFICATE_PASSWORD:randomBytes(32).toString('hex')}:kind==='wrong-identity'?{APPLE_SIGNING_IDENTITY:'PUBLIC_DUMMY_OTHER'}:{});
 assert.notEqual(result.status,0);assert.equal(existsSync(f.keychain),false,'Refused identity left a keychain');assert.equal(f.search(),f.before);
});
test('native helper refuses a linked destination before creating a keychain',{skip:!mac},t=>{
 const f=fixture(t);const target=join(f.work,'public-existing');writeFileSync(target,'PUBLIC_DUMMY',{mode:0o600});symlinkSync(target,f.keychain);
 assert.notEqual(f.invoke().status,0);assert.equal(readFileSync(target,'utf8'),'PUBLIC_DUMMY');rmSync(f.keychain);
});


test('notarytool stores synthetic credentials offline through hidden prompts in only the owned keychain',{skip:!mac},t=>{
 const f=fixture(t);assert.equal(f.invoke().status,0);const p8=join(f.work,'notary.p8');
 const generated=f.run('/usr/bin/openssl',['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-out',p8]);assert.equal(generated.status,0);chmodSync(p8,0o600);
 const keyId=randomBytes(5).toString('hex').toUpperCase(),issuer=randomUUID();
 const args=['-I','-B',join(root,'scripts/ci/macos-notary-profile.py'),f.keychain];assert.ok(args.every(value=>!value.includes(keyId)&&!value.includes(issuer)));
 const result=f.run('/usr/bin/python3',args,{env:{...f.env,APPLE_API_KEY_PATH:p8,APPLE_API_KEY:keyId,APPLE_API_ISSUER:issuer}});
 assert.equal(result.status,0,'Synthetic offline profile enrollment failed');assert.equal(result.stdout,'');assert.equal(result.stderr,'');assert.equal(f.search(),f.before);
 const foreign=f.run('/usr/bin/python3',['-I','-B',join(root,'scripts/ci/macos-notary-profile.py'),join(f.work,'unadmitted.keychain-db')],{env:{...f.env,APPLE_API_KEY_PATH:p8,APPLE_API_KEY:keyId,APPLE_API_ISSUER:issuer}});assert.notEqual(foreign.status,0);assert.ok(!foreign.stderr.includes(keyId)&&!foreign.stderr.includes(issuer));
});
