import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import ts from 'typescript';
import {ordinarySessionProfile} from './ordinary-forward-session-profile.mjs';
import {ORDINARY_CURRENT_SESSION_PROFILE} from './ordinary-current-session-profile.mjs';
import {transportArguments,verifyCurrentQualificationRelocation,verifyHistoricalQualificationRelocation} from './ordinary-forward-artifact-transport.mjs';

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
 for(const [profile,original] of [[ordinarySessionProfile(),'7d18'],[ORDINARY_CURRENT_SESSION_PROFILE,'b609']]){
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
