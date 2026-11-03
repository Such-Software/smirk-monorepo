import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { PUBLIC_PEER_LIMITS as ORIGINAL_LIMITS } from './basicswap-owned-peer-worker.mjs';
import { CONTINUATION_BID_DIAGNOSTIC, validateContinuationPolicy, continuationJobMs, validateContinuationElapsed, createContinuationSequence, validateContinuationJob, validateContinuationResult, PUBLIC_PEER_LIMITS as LIMITS, publicPeerCause } from './basicswap-continuation-peer-worker.mjs';
const wire = () => new Uint8Array([1]);
const jobs = () => [
  {schema:1,id:1,kind:'connect',offer:wire(),now:'100'},
  {schema:1,id:2,kind:'bid',ack:wire(),now:'100'},
  {schema:1,id:3,kind:'msg3',frames:Array.from({length:5},wire),graphDigest32:'1'.repeat(64),destination20:'2'.repeat(40),now:'100'},
  {schema:1,id:4,kind:'public'},
];
function nativeFixture(){
 const calls=[];let consumed=false;
 const native={
  owned_leader_continuation_connect(...args){assert.equal(this,native);calls.push(['connect',args]);return wire();},
  owned_leader_continuation_bid(...args){assert.equal(this,native);calls.push(['bid',args]);return Array.from({length:5},wire);},
  owned_leader_continuation_msg3(...args){assert.equal(this,native);calls.push(['msg3',args]);return wire();},
  owned_leader_continuation_public(){assert.equal(this,native);calls.push(['public']);if(consumed)throw undefined;consumed=true;return '{"public":true}';},
 };return {native,calls};
}
test('one stateful native instance receives exact four jobs and proves native one-use before public exposure',()=>{
 const {native,calls}=nativeFixture(),dispatch=createContinuationSequence(native),requests=jobs();
 const outputs=requests.map(dispatch);assert.equal(outputs[1].length,5);assert.deepEqual(outputs[3],{packet:'{"public":true}',secondUseRefused:true});
 assert.deepEqual(calls.map(row=>row[0]),['connect','bid','msg3','public','public']);
 assert.equal(calls[0][1][1],100n);assert.equal(calls[2][1][0].length,5);assert.equal(calls[2][1][1].byteLength,32);assert.equal(calls[2][1][2].byteLength,20);
 assert.throws(()=>dispatch(requests[3]));assert.equal(calls.length,5);
});
test('wrong order, duplicate and native falsy failure permanently poison sequence without retry',()=>{
 for(const prefix of [[],[0]]){
  const {native,calls}=nativeFixture(),dispatch=createContinuationSequence(native),requests=jobs();prefix.forEach(i=>dispatch(requests[i]));
  assert.throws(()=>dispatch(requests[prefix.length?0:1]));const before=calls.length;assert.throws(()=>dispatch(requests[prefix.length]));assert.equal(calls.length,before);
 }
 for(const primary of [undefined,false,0,null]){
  const {native}=nativeFixture();native.owned_leader_continuation_connect=()=>{throw primary;};const dispatch=createContinuationSequence(native);let caught=false;
  try{dispatch(jobs()[0]);}catch(error){caught=true;assert.equal(error,primary);}assert.equal(caught,true);assert.throws(()=>dispatch(jobs()[0]));
 }
});
test('own-data validation rejects getters, unknown fields and bounded public shapes before native work',()=>{
 const request=jobs()[0],copy=validateContinuationJob(request);request.offer[0]=9;assert.equal(copy.offer[0],1);
 let reads=0;const getter={...request};Object.defineProperty(getter,'offer',{get(){reads++;throw Error('PRIVATE_CANARY');}});assert.throws(()=>validateContinuationJob(getter));assert.equal(reads,0);
 for(const change of [{now:'00'},{now:'18446744073709551616'},{offer:new Uint8Array(LIMITS.frameBytes+1)},{command:'anything'},{id:2}])assert.throws(()=>validateContinuationJob({...request,...change}));
 const message=jobs()[2];for(const change of [{frames:[]},{destination20:'f'.repeat(42)},{graphDigest32:'g'.repeat(64)}])assert.throws(()=>validateContinuationJob({...message,...change}));
 for(const value of [{packet:'x',secondUseRefused:false},{packet:'x'.repeat(128*1024+1),secondUseRefused:true},{packet:'x',secondUseRefused:true,checkpoint:{}}])assert.throws(()=>validateContinuationResult('public',value));
 const {native}=nativeFixture();native.owned_leader_continuation_public=()=> 'public';const dispatch=createContinuationSequence(native);jobs().slice(0,3).forEach(dispatch);assert.throws(()=>dispatch(jobs()[3]));
});
const digest=value=>createHash('sha256').update(value).digest('hex');
async function child(source,work,extra={}){
 const wasm=new Uint8Array([0,97,115,109,1,0,0,0]);
 const worker=new Worker(new URL('./basicswap-continuation-peer-worker.mjs',import.meta.url),{workerData:{schema:1,moduleSource:source,moduleDigest32:digest(source),wasm,wasmDigest32:digest(wasm),...extra},env:{},execArgv:[],stdout:true,stderr:true});
 let terminal=false;const exit=new Promise((resolve,reject)=>{worker.once('exit',code=>{terminal=true;resolve(code);});worker.once('error',reject);});
 const queue=[],waiters=[];worker.on('message',value=>{const next=waiters.shift();if(next)next(value);else queue.push(value);});
 const next=()=>queue.length?Promise.resolve(queue.shift()):new Promise(resolve=>waiters.push(resolve));
 const timer=setTimeout(()=>{void worker.terminate();},5000);
 try{await work(worker,next);}finally{clearTimeout(timer);await Promise.all([worker.terminate(),exit]);assert.equal(terminal,true);}
}
const inertModule=`export default async()=>{};
 export const owned_leader_continuation_connect=()=>new Uint8Array([1]);
 export const owned_leader_continuation_bid=()=>Array.from({length:5},()=>new Uint8Array([2]));
 export const owned_leader_continuation_msg3=()=>new Uint8Array([3]);
 let used=false;export const owned_leader_continuation_public=()=>{if(used)throw undefined;used=true;return '{"public":true}';};`;
test('actual disposable worker keeps one module across jobs and bounded copied public output',async()=>{
 await child(inertModule,async(worker,next)=>{assert.equal((await next()).type,'ready');for(const job of jobs()){worker.postMessage(job);const result=await next();assert.equal(result.type,'continuation');assert.equal(result.kind,job.kind);assert.equal(result.id,job.id);assert.ok(result.elapsedMs<LIMITS.jobMs);if(job.kind==='public')assert.equal(result.result.secondUseRefused,true);}
 worker.postMessage(jobs()[0]);assert.equal((await next()).type,'failure');});
});
test('funded public claim is an exclusive terminal fourth job with copied bounded signed public inputs',()=>{
 const {native,calls}=nativeFixture();native.owned_leader_funded_peer_claim=(msg4,msg5,now)=>{assert.equal(now,100n);assert.deepEqual([...msg4],[4]);assert.deepEqual([...msg5],[5]);calls.push(['claim']);return new Uint8Array([6]);};
 const dispatch=createContinuationSequence(native);jobs().slice(0,3).forEach(dispatch);
 const request={schema:1,id:4,kind:'claim',msg4:new Uint8Array([4]),msg5:new Uint8Array([5]),now:'100'},copied=validateContinuationJob(request);request.msg4.fill(9);
 assert.deepEqual([...dispatch(copied)],[6]);assert.throws(()=>dispatch(copied));assert.throws(()=>dispatch(jobs()[3]));assert.equal(calls.filter(row=>row[0]==='claim').length,1);
 for(const update of [{id:5},{password:'PRIVATE_CANARY'},{msg4:new Uint8Array()},{msg5:new Uint8Array(LIMITS.frameBytes+1)}])assert.throws(()=>validateContinuationJob({...copied,...update}));
});
test('actual disposable worker derives only a public claim after the retained same-peer sequence',async()=>{
 const source=inertModule+'\nexport const owned_leader_funded_peer_claim=(msg4,msg5,now)=>{if(now!==100n||msg4[0]!==4||msg5[0]!==5)throw Error("refused");return new Uint8Array([6]);};';
 await child(source,async(worker,next)=>{assert.equal((await next()).type,'ready');for(const request of jobs().slice(0,3)){worker.postMessage(request);assert.equal((await next()).type,'continuation');}
 worker.postMessage({schema:1,id:4,kind:'claim',msg4:new Uint8Array([4]),msg5:new Uint8Array([5]),now:'100'});const result=await next();assert.equal(result.kind,'claim');assert.deepEqual([...result.result],[6]);worker.postMessage(jobs()[3]);assert.equal((await next()).type,'failure');});
});
test('actual worker refuses host/network use without leaking thrown values',async()=>{
 for(const expression of ['globalThis.__smirkPublicPeerForbiddenImport()','fetch("https://example.invalid")','new WebSocket("wss://example.invalid")']){
  const source=inertModule.replace('export default async()=>{}',`export default async()=>{${expression}}`);
  await child(source,async(_worker,next)=>{const value=await next();assert.equal(value.type,'failure');assert.ok(['host-import','network'].includes(value.stage));assert.ok(!JSON.stringify(value).includes('example.invalid'));});
 }
 assert.equal(publicPeerCause(Error('PRIVATE_CANARY')),undefined);
});

test('stateful peer retains original fixed initialization, job, transport and retirement bounds',()=>{
 for(const key of ['frameBytes','frames','requests','initializeMs','jobMs','closeMs','moduleBytes','wasmBytes'])assert.equal(LIMITS[key],ORIGINAL_LIMITS[key]);
});

test('only continuation BID has the proof-production bound in ordinary and diagnostic modes',()=>{
 for(const kind of ['connect','bid','msg3','public','claim']){
  const bound=kind==='bid'?120000:20000;
  for(const selector of [undefined,CONTINUATION_BID_DIAGNOSTIC]){
   assert.equal(continuationJobMs(kind,selector),bound);
   assert.equal(validateContinuationElapsed(kind,bound-1,selector),bound-1);
   assert.throws(()=>validateContinuationElapsed(kind,bound,selector));
  }
 }
 for(const selector of [null,true,120000,'firefox',{},'chromium-continuation-bid-extra'])assert.throws(()=>validateContinuationPolicy(selector));
 assert.throws(()=>continuationJobMs('anything',CONTINUATION_BID_DIAGNOSTIC));
 for(const elapsed of [-1,NaN,Infinity,1.5,'1'])assert.throws(()=>validateContinuationElapsed('bid',elapsed,CONTINUATION_BID_DIAGNOSTIC));
});
test('actual inert worker admits only exact diagnostic initialization, never caller duration or job policy',async()=>{
 await child(inertModule,async(worker,next)=>{
  assert.equal((await next()).type,'ready');
  for(const job of jobs()){worker.postMessage(job);assert.equal((await next()).type,'continuation');}
 },{diagnosticSelector:CONTINUATION_BID_DIAGNOSTIC});
 for(const extra of [{diagnosticSelector:null},{diagnosticSelector:undefined},{diagnosticSelector:'anything'},{jobMs:120000},{diagnosticSelector:CONTINUATION_BID_DIAGNOSTIC,jobMs:120000}])
  await child(inertModule,async(_worker,next)=>{const value=await next();assert.equal(value.type,'failure');assert.ok(['encoding','arguments'].includes(value.stage));},extra);
 await child(inertModule,async(worker,next)=>{assert.equal((await next()).type,'ready');worker.postMessage({...jobs()[0],diagnosticSelector:CONTINUATION_BID_DIAGNOSTIC});assert.equal((await next()).type,'failure');},{diagnosticSelector:CONTINUATION_BID_DIAGNOSTIC});
});
