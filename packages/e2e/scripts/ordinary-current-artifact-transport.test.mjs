import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import ts from 'typescript';
import {ordinarySessionProfile} from './ordinary-forward-session-profile.mjs';
import {ORDINARY_CURRENT_SESSION_PROFILE,ORDINARY_RUNNER_SESSION_PROFILE} from './ordinary-current-session-profile.mjs';
import {transportArguments,verifyCurrentQualificationRelocation,verifyHistoricalQualificationRelocation,verifyRunnerQualificationRelocation} from './ordinary-forward-artifact-transport.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const encode=value=>Buffer.from(JSON.stringify(value,null,2)+'\n');
/** Run the real verifier body with a modeled retained bundle and deterministic owner helpers. */
async function modeledVerifier(profile,originalDigest){
 const source=await readFile(new URL('./ordinary-forward-artifact-transport.mjs',import.meta.url),'utf8');
 const tree=ts.createSourceFile('transport.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const nodes=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='verifyFixedRelocation');
 assert.equal(nodes.length,1);
 const original={marker:'retained',originalDigest};let local=encode({root:'/fixed/native',original});let receipt={originalAdmissionSha256:originalDigest};let calls=0;
 const inspect=async (_bundle,selected,requireReceipt,localAdmission)=>{
   assert.equal(selected,profile);assert.equal(requireReceipt,true);assert.equal(localAdmission,true);calls++;
   assert.equal(receipt.originalAdmissionSha256,originalDigest);return {original,receipt};
 };
 const need=(condition,cause)=>assert.ok(condition,cause);
 const fn=Function('fixedOriginal','need','isAbsolute','join','dirname','inspect','encoded','localNativeProductEnvelope','read','digest',`return (${nodes[0].getText(tree)});`)(
   selected=>assert.equal(selected,profile),need,path=>path.startsWith('/'),(...parts)=>parts.join('/').replaceAll('//','/'),path=>path.slice(0,path.lastIndexOf('/')),
   inspect,encode,(value,root)=>({root,original:value}),async()=>local,hash);
 return {run:(digest=hash(local),selected=profile)=>fn('/fixed/local-admission.json',digest,selected),setLocal:value=>{local=value},setReceipt:value=>{receipt=value},calls:()=>calls};
}
test('fixed relocation binds the exact original receipt and deterministic local bytes',async()=>{
 for(const [profile,original] of [[ordinarySessionProfile(),'7d18'],[ORDINARY_CURRENT_SESSION_PROFILE,'b609'],[ORDINARY_RUNNER_SESSION_PROFILE,'76d4']]){
  const v=await modeledVerifier(profile,original);await v.run();assert.equal(v.calls(),2);
  await assert.rejects(v.run('a'.repeat(64)));
  v.setReceipt({originalAdmissionSha256:original==='7d18'?'b609':'7d18'});await assert.rejects(v.run());
  v.setReceipt({originalAdmissionSha256:original});v.setLocal(encode({root:'/fixed/native',original:{marker:'forged',originalDigest:original}}));await assert.rejects(v.run());
  await assert.rejects(v.run(undefined,profile===ordinarySessionProfile()?ORDINARY_CURRENT_SESSION_PROFILE:ordinarySessionProfile()));
 }
});
test('fixed relocation entries refuse unproven arbitrary paths and fixed argument additions',async()=>{
 await assert.rejects(verifyCurrentQualificationRelocation('/nonexistent/local-admission.json','a'.repeat(64)));
 await assert.rejects(verifyHistoricalQualificationRelocation('/nonexistent/local-admission.json','a'.repeat(64)));
 await assert.rejects(verifyRunnerQualificationRelocation('/nonexistent/local-admission.json','a'.repeat(64)));
 assert.equal(transportArguments(['import-runner','--collection','/tmp/public','--out','/tmp/new']).mode,'import-runner');
 assert.throws(()=>transportArguments(['import','--bundle','/tmp/a','--out','/tmp/b','--profile','current']));
});

test('actual portable bundle validator refuses a forged original field even when receipt rows are recomputed',async()=>{
 const {validatePortableNativeBundle}=await import('../../../scripts/native-release-product.mjs');
 const source=await readFile(new URL('./ordinary-forward-artifact-transport.mjs',import.meta.url),'utf8');
 const tree=ts.createSourceFile('transport.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const functions=['nativeManifest','assertNative'].map(name=>{const found=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert.equal(found.length,1);return found[0].getText(tree)});
 const commit='a'.repeat(40),selector='browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse';
 const product=['swap_core.js','swap_core_bg.wasm','swap_core.d.ts','swap_core_bg.wasm.d.ts'];
 const bytes=new Map(product.map(name=>['product/'+name,Buffer.from('fictional '+name)]));
 const sourceBytes=encode({schema:1}),qualificationBytes=encode({schema:1,status:'passed-build-and-export-closure',sourceCommit:commit,nativeInputsMatchGitCommit:true,sourceBeforeAfterIdentical:true,financialActivation:false,artifacts:[{mode:'product',files:product.map(name=>({path:'/producer/'+name,bytes:bytes.get('product/'+name).length,sha256:hash(bytes.get('product/'+name))}))}]});
 const original={schema:1,selector,bindingsVersion:'0.2.121',buildSourceCommit:commit,directory:'/producer',moduleSha256:hash(bytes.get('product/swap_core.js')),wasmSha256:hash(bytes.get('product/swap_core_bg.wasm')),sourceManifest:{path:'/producer/source',sha256:hash(sourceBytes)},qualification:{path:'/producer/qualification',sha256:hash(qualificationBytes)}};
 bytes.set('original/admission.json',encode(original));bytes.set('original/source-manifest.json',sourceBytes);bytes.set('original/qualification.json',qualificationBytes);
 const inventory=()=>({bytes,rows:[...bytes].map(([path,value])=>({path,bytes:value.length,sha256:hash(value)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)});
 const profile={source:commit,selector,inputs:hash(sourceBytes),qualification:hash(qualificationBytes),pins:{productJavaScript:original.moduleSha256,productWasm:original.wasmSha256}};
 const originalDigest=hash(bytes.get('original/admission.json'));
 const assertNative=Function('fixedOriginal','validatePortableNativeBundle','need',`${functions.join('\n')}\nreturn assertNative;`)(()=>originalDigest,validatePortableNativeBundle,(ok,cause)=>assert.ok(ok,cause));
 assertNative(inventory(),profile);
 bytes.set('original/admission.json',encode({...original,directory:'/forged'}));
 assert.throws(()=>assertNative(inventory(),profile));
});

test('runner import refuses changed receipt, membership, bytes and archive before creating an envelope',async()=>{
 const source=await readFile(new URL('./ordinary-forward-artifact-transport.mjs',import.meta.url),'utf8');
 const tree=ts.createSourceFile('transport.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const node=tree.statements.find(item=>ts.isFunctionDeclaration(item)&&item.name?.text==='importRunnerQualification');assert.ok(node);
 const body=node.getText(tree).replace(/^export\s+/,'');
 const profile=ORDINARY_RUNNER_SESSION_PROFILE,root='/fixed/collection',out='/fixed/output';
 const receipts=['admission.json','admission.sha256','source-before.json','source-after.json','build-qualification.json','export-closure.json'];
 const product=['swap_core.js','swap_core_bg.wasm','swap_core.d.ts','swap_core_bg.wasm.d.ts'],wallet=['smirk_wasm.js','smirk_wasm_bg.wasm','smirk_wasm.d.ts','smirk_wasm_bg.wasm.d.ts'];
 const paths=[...receipts,...['product','fixture'].flatMap(dir=>product.map(name=>dir+'/'+name)),...wallet.map(name=>'wallet/'+name)];
 function fixture(){const data=new Map(paths.map(path=>[path,Buffer.from('synthetic '+path)])),archive=Buffer.from('synthetic archive');const rows=paths.map(path=>({path,bytes:data.get(path).length,sha256:hash(data.get(path))}));
  const value={schema:1,kind:'native-pair-public-collection',repositoryId:299,runId:17418,jobId:24111,head:profile.source,attempt:1,financialAuthority:false,releaseAuthority:false,files:rows,archiveBytes:archive.length,archiveSha256:hash(archive)};
  let raw=Buffer.from(JSON.stringify(value)),created=0,local;const knownRaw=raw;
  const top=[...receipts,'product','fixture','wallet','artifact.zip','collection.json'];let extra=false;
  const bindings={ORDINARY_RUNNER_SESSION_PROFILE:profile,isAbsolute:path=>path.startsWith('/'),resolve:path=>path,safe:async()=>{},join:(...parts)=>parts.join('/').replaceAll('//','/'),read:async path=>{const rel=path.slice(root.length+1);if(path===out+'/local-admission.json')return local;if(rel==='collection.json')return raw;if(rel==='artifact.zip')return archive;if(!data.has(rel))throw Error('missing');return data.get(rel)},digest:bytes=>bytes===knownRaw?'da1270557fffda6f0467b1439ac66c042d464128fa1575ec986b8523763e4310':hash(bytes),need:(ok,cause)=>assert.ok(ok,cause),readdir:async path=>path===root?[...top,...(extra?['extra']:[])]:path.endsWith('/wallet')?wallet:product,productNames:product,extraNames:{'fixture/swap_core.js':'a','fixture/swap_core_bg.wasm':'b','wallet/smirk_wasm.js':'c','wallet/smirk_wasm_bg.wasm':'d'},createQualificationFiles:async()=>{created++},inspect:async()=>({original:{marker:'original'},receipt:{marker:'verified'}}),localNativeProductEnvelope:()=>({marker:'local'}),encoded:value=>Buffer.from(JSON.stringify(value)),write:async(path,bytes)=>{if(path.endsWith('/local-admission.json'))local=bytes},readNativeProductAdmission:()=>({check(){}}),verifyFixedRelocation:async()=>{},fixedOriginal:()=> 'original'};
  const run=Function(...Object.keys(bindings),`return (${body});`)(...Object.values(bindings));
  return{run:(target=out)=>run({collection:root,out:target}),created:()=>created,changeReceipt(){raw=Buffer.from('changed')},changeMember(){data.set('wallet/smirk_wasm.js',Buffer.from('changed'))},changeArchive(){archive[0]^=1},extra(){extra=true}};
 }
 const overlap=fixture();await assert.rejects(overlap.run(root+'/nested'));assert.equal(overlap.created(),0);
 const ok=fixture();assert.equal((await ok.run()).financialActivation,false);assert.equal(ok.created(),1);
 for(const change of ['changeReceipt','changeMember','changeArchive','extra']){const value=fixture();value[change]();await assert.rejects(value.run());assert.equal(value.created(),0);}
});
