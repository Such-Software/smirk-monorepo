/** Owned synthetic identities only. This does not qualify Apple trust or company signing. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,realpathSync,writeFileSync,readFileSync,copyFileSync,chmodSync,openSync,closeSync,existsSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const mac=process.platform==='darwin';
function fixture(t){
 const parent=realpathSync(mkdtempSync(join(tmpdir(),'smirk-keychain-native-'))),work=mkdtempSync(join(parent,'smirk-macos-sign.')),keychain=join(work,'signing.keychain-db');
 const password=randomBytes(32).toString('hex'),identity='PUBLIC_DUMMY_CODE_SIGNING';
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

test('native helper imports and signs through the fixed adapter without changing user keychains',{skip:!mac},t=>{
 const f=fixture(t);assert.equal(f.invoke().status,0,'Synthetic native import failed');assert.equal(f.search(),f.before);
 const fingerprint=f.run('/usr/bin/openssl',['x509','-in',join(f.work,'identity.crt'),'-sha1','-fingerprint','-noout']).stdout.split('=').at(-1).replaceAll(':','').trim();assert.match(fingerprint,/^[0-9A-F]{40}$/);
 const binary=join(f.work,'owned-binary');copyFileSync('/usr/bin/true',binary);chmodSync(binary,0o700);
 const signed=f.run('/bin/bash',[join(root,'scripts/ci/codesign-with-private-keychain.sh'),'--force','--sign',fingerprint,'--timestamp=none',binary]);assert.equal(signed.status,0,'Owned synthetic signing failed');
 assert.equal(f.run('/usr/bin/codesign',['--verify','--strict',binary]).status,0,'Owned synthetic signature rejected');
 assert.notEqual(f.run('/bin/bash',[join(root,'scripts/ci/codesign-with-private-keychain.sh'),'--keychain','/unadmitted',binary]).status,0,'Caller keychain override was admitted');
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
