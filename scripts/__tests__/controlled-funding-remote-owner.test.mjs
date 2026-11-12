import assert from 'node:assert/strict';
import test from 'node:test';
import {PassThrough} from 'node:stream';
import {readRemoteFundingPassword,remoteFundingReplies,validateRemoteFundingReview,remoteFundingAdmission,requireRemoteBrowserAction,remoteFundingFailureCause} from '../controlled-browser-stock-funding-remote-owner.mjs';
const digest='b'.repeat(64),profile={directory:true,symbolicLink:false,device:'1',inode:'2',birthNs:'3'},now=Date.now();
const review={schema:1,kind:'controlled-stock-funding-remote-review',purpose:'original-alice-browser-stock-funding',reviewedAt:now-1,validUntil:now+60000,maxRunMs:1000,out:'/home/jw/Build/run/browser',codeSha256:digest,runtime:{schema:1},chromiumSha256:digest,profileIdentity:profile,originalArtifactSha256:digest,addonDirectory:'/home/jw/Build/addon',addonManifestSha256:digest,publicReviewPath:'/home/jw/Build/run/public-review.json',publicReviewSha256:digest,inputAssessmentPath:'/home/jw/Build/assessment.json',inputAssessmentSha256:digest};
const frame=text=>{const value=Buffer.from(text),out=Buffer.alloc(value.length+4);out.writeUInt32BE(value.length);value.copy(out,4);return out;};
test('remote source admission is immutable and callers cannot select a different review',()=>{
 assert.equal(validateRemoteFundingReview(review,digest,null,now),review);
 if(remoteFundingAdmission!==null){
  assert.ok(Object.isFrozen(remoteFundingAdmission));const rows=Array.isArray(remoteFundingAdmission)?remoteFundingAdmission:[remoteFundingAdmission];
  assert.ok(rows.length>0);for(const row of rows){assert.ok(Object.isFrozen(row));const matching={...review,codeSha256:row.codeSha256};assert.equal(validateRemoteFundingReview(matching,row.remoteReviewSha256,remoteFundingAdmission,now),matching);}
  const selectedIds=new Set(rows.map(row=>row.remoteReviewSha256));let n=0,unknown;do{unknown=(++n).toString(16).padStart(64,'0');}while(selectedIds.has(unknown));
  assert.throws(()=>validateRemoteFundingReview(review,unknown,remoteFundingAdmission,now));
 }
 const selected=Object.freeze({schema:1,remoteReviewSha256:digest,codeSha256:digest,activationEvidenceSha256:'c'.repeat(64)});assert.equal(validateRemoteFundingReview(review,digest,selected,now),review);
 assert.throws(()=>validateRemoteFundingReview(review,'d'.repeat(64),selected,now));assert.throws(()=>validateRemoteFundingReview({...review,validUntil:now-1},digest,selected,now));
});
test('one exact local frame preserves UTF-8 password only after EOF and zeroes received buffers',async()=>{
 const stream=new PassThrough(),control=new AbortController(),input=frame('fictional-only-π'),result=readRemoteFundingPassword(stream,control.signal,1000);let completed=false;void result.then(()=>{completed=true;});
 stream.write(input);await new Promise(resolve=>setImmediate(resolve));assert.equal(completed,false);stream.end();assert.equal(await result,'fictional-only-π');assert.ok(input.every(value=>value===0));
});
test('malformed, extra, aborted and incomplete private frames never deliver',async()=>{
 for(const mode of['short','extra','declared','abort']){const stream=new PassThrough(),control=new AbortController(),result=readRemoteFundingPassword(stream,control.signal,1000);if(mode==='abort')control.abort();else{const raw=mode==='short'?Buffer.alloc(3):mode==='extra'?Buffer.concat([frame('fictional'),Buffer.from([1])]):Buffer.from([0,0,8,0]);stream.end(raw);}await assert.rejects(result);}
});
test('public sink permits one serial request and returns only its matching reply',async()=>{
 const stream=new PassThrough(),control=new AbortController(),sent=[],owner=remoteFundingReplies(stream,async value=>{sent.push(value);},control,1024),result=owner.request('canonical-public-request');await new Promise(resolve=>setImmediate(resolve));assert.equal(sent[0].id,1);await assert.rejects(owner.request('second-call'));
 stream.write(JSON.stringify({schema:1,kind:'funding-bridge-reply',id:1,reply:{ok:true,value:{durable:true}}})+'\n');assert.deepEqual(await result,{ok:true,value:{durable:true}});assert.equal(control.signal.aborted,false);owner.dispose();
});
test('unexpected reply IDs and EOF revoke pending public work',async()=>{
 for(const mode of['wrong','EOF']){const stream=new PassThrough(),control=new AbortController(),owner=remoteFundingReplies(stream,async()=>{},control,1024),result=owner.request('request');if(mode==='EOF')stream.end();else stream.write(JSON.stringify({schema:1,kind:'funding-bridge-reply',id:2,reply:{ok:true}})+'\n');await assert.rejects(result);assert.equal(control.signal.aborted,true);owner.dispose();}
});

test('safe browser causes and a primary refusal survive cleanup failure without payload text',()=>{requireRemoteBrowserAction({ok:true,cause:'none'});let primary;try{requireRemoteBrowserAction({ok:false,cause:'browser_funding_wow_ledger_ledger_header'});}catch(error){primary=error;}assert.equal(primary.message,'browser_funding_wow_ledger_ledger_header');assert.equal(remoteFundingFailureCause(new AggregateError([primary,Error('withheld private transport payload')],'remote_funding_wallet_cleanup_unknown',{cause:primary})),primary.message);assert.throws(()=>requireRemoteBrowserAction({ok:false,cause:'raw provider body'}));});

test('preparation confirms only the selected WOW enrollment dialog and joins its outcome',async()=>{
 const {awaitControlledFundingPreparation}=await import('../controlled-browser-stock-funding-remote-owner.mjs');
 let finish,filled=false,clicked=false;const preparation=new Promise(resolve=>{finish=resolve;});
 const page={getByTestId(id){return {count:async()=>id==='operation-password'?1:0,fill:async value=>{assert.equal(value,'fictional');filled=true;},click:async()=>{clicked=true;finish({ok:true,cause:'none'});}};},
  getByRole(role){if(role==='alert')return{count:async()=>0};return{count:async()=>1,getByText:()=>({count:async()=>1})};}};
 const result=await awaitControlledFundingPreparation(page,preparation,()=>{},true,'fictional',performance.now()+1000,async()=>{});
 assert.deepEqual(result,{result:{ok:true,cause:'none'},confirmationSupplied:true});assert.ok(filled&&clicked);
 await assert.rejects(awaitControlledFundingPreparation(page,new Promise(()=>{}),()=>{},false,'fictional',performance.now()+1000),/unexpected_enrollment_prompt/);
 await assert.rejects(awaitControlledFundingPreparation({...page,getByRole:()=>({count:async()=>0,getByText:()=>({count:async()=>0})})},new Promise(()=>{}),()=>{},true,'fictional',performance.now()+1000,async()=>{}),/enrollment_prompt_unknown/);
 await assert.rejects(awaitControlledFundingPreparation({...page,getByTestId:()=>({count:async()=>0})},new Promise(()=>{}),()=>{},true,'fictional',performance.now()-1),/prepare_deadline/);
});
test('a second enrollment confirmation refuses and cannot issue a second password',async()=>{
 const {awaitControlledFundingPreparation}=await import('../controlled-browser-stock-funding-remote-owner.mjs');let observations=0,confirmations=0;
 const page={getByTestId(id){return {count:async()=>id==='operation-password'?(++observations===2?0:1):0,fill:async()=>{},click:async()=>{confirmations++;}};},getByRole(role){return role==='alert'?{count:async()=>0}:{count:async()=>1,getByText:()=>({count:async()=>1})};}};
 await assert.rejects(awaitControlledFundingPreparation(page,new Promise(()=>{}),()=>{},true,'fictional',performance.now()+1000,async()=>{}),/repeated_enrollment_prompt/);assert.equal(confirmations,1);
});
test('a password fill that crosses the deadline never confirms enrollment',async()=>{
 const {awaitControlledFundingPreparation}=await import('../controlled-browser-stock-funding-remote-owner.mjs');let clicked=false;
 const page={getByTestId(id){return {count:async()=>id==='operation-password'?1:0,fill:async()=>{await new Promise(resolve=>setTimeout(resolve,30));},click:async()=>{clicked=true;}};},getByRole(role){return role==='alert'?{count:async()=>0}:{count:async()=>1,getByText:()=>({count:async()=>1})};}};
 await assert.rejects(awaitControlledFundingPreparation(page,new Promise(()=>{}),()=>{},true,'fictional',performance.now()+10,async()=>{}),/prepare_deadline/);assert.equal(clicked,false);
});
test('remote validation cannot replace closed or finite source-owned admission',async t=>{
 const {mkdtemp,mkdir,copyFile,symlink,writeFile,rm,realpath}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path'),{fileURLToPath,pathToFileURL}=await import('node:url');
 const root=await realpath(await mkdtemp(join(tmpdir(),'remote-selection-test-')));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'scripts/lib'),{recursive:true});
 await copyFile(fileURLToPath(new URL('../controlled-browser-stock-funding-remote-owner.mjs',import.meta.url)),join(root,'scripts/controlled-browser-stock-funding-remote-owner.mjs'));
 await symlink(fileURLToPath(new URL('../../packages',import.meta.url)),join(root,'packages'));
 const selected='d'.repeat(64),unknown='e'.repeat(64),row=`Object.freeze({schema:1,remoteReviewSha256:"${selected}",codeSha256:"${digest}",activationEvidenceSha256:"${digest}"})`;
 for(const [suffix,initializer] of [['closed','null'],['finite',`Object.freeze([${row}])`]]){
  const dir=join(root,suffix);await mkdir(join(dir,'scripts/lib'),{recursive:true});await copyFile(join(root,'scripts/controlled-browser-stock-funding-remote-owner.mjs'),join(dir,'scripts/controlled-browser-stock-funding-remote-owner.mjs'));await symlink(join(root,'packages'),join(dir,'packages'));
  for(const name of ['controlled-funding-public-producer.mjs','controlled-funding-public-producer-selection.mjs'])
   await copyFile(fileURLToPath(new URL('../lib/'+name,import.meta.url)),join(dir,'scripts/lib',name));
  await writeFile(join(dir,'scripts/lib/controlled-funding-remote-selection.mjs'),'export const remoteFundingAdmission='+initializer+';\n');
  const owner=await import(pathToFileURL(join(dir,'scripts/controlled-browser-stock-funding-remote-owner.mjs')).href),original=owner.remoteFundingAdmission;
  assert.equal(owner.validateRemoteFundingReview(review,digest,null,now),review);
  if(original===null)assert.equal(suffix,'closed');else{assert.ok(Object.isFrozen(original));assert.equal(owner.validateRemoteFundingReview(review,selected,original,now),review);assert.throws(()=>owner.validateRemoteFundingReview(review,unknown,original,now));}
  assert.equal(owner.remoteFundingAdmission,original);
 }
});
