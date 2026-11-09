import assert from 'node:assert/strict';
import test from 'node:test';
import {PassThrough} from 'node:stream';
import {readRemoteFundingPassword,remoteFundingReplies,validateRemoteFundingReview,remoteFundingAdmission,requireRemoteBrowserAction,remoteFundingFailureCause} from '../controlled-browser-stock-funding-remote-owner.mjs';
const digest='b'.repeat(64),profile={directory:true,symbolicLink:false,device:'1',inode:'2',birthNs:'3'},now=Date.now();
const review={schema:1,kind:'controlled-stock-funding-remote-review',purpose:'original-alice-browser-stock-funding',reviewedAt:now-1,validUntil:now+60000,maxRunMs:1000,out:'/home/jw/Build/run/browser',codeSha256:digest,runtime:{schema:1},chromiumSha256:digest,profileIdentity:profile,originalArtifactSha256:digest,addonDirectory:'/home/jw/Build/addon',addonManifestSha256:digest,publicReviewPath:'/home/jw/Build/run/public-review.json',publicReviewSha256:digest,inputAssessmentPath:'/home/jw/Build/assessment.json',inputAssessmentSha256:digest};
const frame=text=>{const value=Buffer.from(text),out=Buffer.alloc(value.length+4);out.writeUInt32BE(value.length);value.copy(out,4);return out;};
test('remote financial owner defaults closed and a caller review cannot select it',()=>{
 assert.equal(remoteFundingAdmission,null);assert.equal(validateRemoteFundingReview(review,digest,null,now),review);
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
