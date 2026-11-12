import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash,randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { assessExistingFundingInputs,assessmentCanonical,boundedFundingAssessmentRequest,AssessmentRefusal } from '../lib/controlled-funding-assessment';
import { createInputAssessmentGuard } from '../lib/controlled-funding-network';
import { readFundingMnemonicFrame,withFundingMnemonicFrame,readonlyFundingAssessmentAdmission,validateAssessmentReview,fundingOwnerFailureCause } from '../controlled-browser-stock-funding-owner.mjs';
const hash=(value: unknown)=>createHash('sha256').update(assessmentCanonical(value)).digest('hex');
function model(options: {immature?:boolean;mixedLtc?:boolean;emptyLtc?:boolean;emptyWow?:boolean;tipChanged?:boolean;failAuth?:boolean;invalidKeys?:boolean;unlockedUnknown?:boolean;duplicate?:boolean}={}){
 const fingerprint='1'.repeat(64),privateView=randomBytes(32).toString('hex'),privateSpend=randomBytes(32).toString('hex'),publicKeys=[{asset:'btc',public_key:'2'.repeat(66)}];let erased=false,heights=0;
 const material={fingerprint,publicKeys,ltcAddress:'PublicLtcSource',wowAddress:'PublicWowSource',publicNostr:'3'.repeat(64),viewKey:privateView,spendKey:privateSpend,loginHeader:()=> 'Nostr synthetic-private-header',erase(){erased=true;}};
 const output={tx_hash:'4'.repeat(64),index:0,global_index:17,amount:'1000000',height:1,tx_pub_key:'5'.repeat(64),public_key:'c'.repeat(64),timestamp:'',rct:'d'.repeat(64),subaddr_index:{major:0,minor:1},spend_key_images:[] as string[]};
 const ltcRows=options.emptyLtc?[]:[{txid:'6'.repeat(64),vout:0,value:1000000,height:options.immature?199:1},...(options.mixedLtc?[{txid:'7'.repeat(64),vout:1,value:100000,height:199},{txid:'8'.repeat(64),vout:2,value:100000,height:0}]:[])];
 const calls:string[]=[];
 const request=async(route:string,body?:any,authorization?:string)=>{calls.push(route);switch(route){
  case '/auth/check-restore':return {exists:!options.failAuth,keys_valid:!options.invalidKeys,wow_start_height:1};
  case '/auth/nostr':return {is_new:false,user:{id:'public-user',nostr_pubkey:material.publicNostr},access_token:'synthetic-private-session'};
  case '/wallet/heights':assert.equal(authorization,'Bearer synthetic-private-session');return {ltc:200,wow:options.tipChanged&&heights++?201:200};
  case '/wallet/utxo/balance':return {asset:'ltc',address:material.ltcAddress,confirmed:ltcRows.filter(row=>row.height>0).reduce((sum,row)=>sum+row.value,0)};
  case '/wallet/utxo/utxos':return {asset:'ltc',address:material.ltcAddress,utxos:options.duplicate?[...ltcRows,...ltcRows]:ltcRows};
  case '/wallet/lws/balance':assert.equal(body.view_key,privateView);return {asset:'wow',total_received:'1000000',locked_balance:'0',pending_balance:'0',start_height:1,scanned_height:199,blockchain_height:199,spent_outputs:[]};
  case '/wallet/lws/unspent_outs':return {asset:'wow',outputs:options.emptyWow?[]:[output],per_byte_fee:1,fee_mask:1,fork_version:16};
  case '/wallet/lws/history':return {asset:'wow',scanned_height:199,blockchain_height:199,transactions:[{hash:output.tx_hash,height:1,timestamp:'',total_received:'1000000',total_sent:'0',mempool:false,...(options.unlockedUnknown?{}:{unlock_time:0}),payment_id:null,spent_outputs:[],subaddr_index:{major:0,minor:1}}]};
  default:throw Error('Unexpected readonly endpoint');
 }};
 const scope={walletFingerprint:fingerprint,publicKeysSha256:hash(publicKeys),reviewSha256:'7'.repeat(64),sourceSha256:'8'.repeat(64),backendReceiptSha256:'9'.repeat(64),targets:{ltc:'1000',wow:'1000'}};
 return{scope,material,calls,privateView,privateSpend,erased:()=>erased,ltcRows,output,effects:{request,derive:()=>material,keyImage:()=> 'a'.repeat(64),assertCurrent(){}}};
}
test('readonly effects produce a public assessment consumed by the existing exact-input guard',async()=>{
 const f=model(),result=await assessExistingFundingInputs('inert fictional derivation input',f.scope,f.effects);
 assert.equal(result.fundingAuthority,false);assert.equal(result.walletFingerprint,f.scope.walletFingerprint);assert.equal(f.erased(),true);assert.equal(f.material.viewKey,'');assert.equal(f.material.spendKey,'');
 const serialized=assessmentCanonical(result);for(const value of[f.privateView,f.privateSpend,'synthetic-private-session','synthetic-private-header'])assert.ok(!serialized.includes(value));
 const guard=createInputAssessmentGuard(result,{policy:{walletFingerprint:f.scope.walletFingerprint,operations:[{asset:'ltc',sourceAddress:'PublicLtcSource',amountAtomic:'1000'},{asset:'wow',sourceAddress:'PublicWowSource',amountAtomic:'1000'}]},reviewedAt:Date.now(),validUntil:Date.now()+60000,backendAdmission:{receiptSha256:f.scope.backendReceiptSha256}});
 assert.deepEqual(guard.filter('/wallet/utxo/utxos',{asset:'ltc',address:'PublicLtcSource',utxos:f.ltcRows}),{asset:'ltc',address:'PublicLtcSource',utxos:f.ltcRows});
 assert.deepEqual(guard.filter('/wallet/lws/unspent_outs',{asset:'wow',outputs:[f.output],per_byte_fee:1,fee_mask:1,fork_version:16}).outputs,[f.output]);
 assert.ok(f.calls.every(path=>!/(register|restore-scan|random_outs|submit|broadcast)/.test(path)));assert.ok(f.calls.includes('/auth/nostr'));
});
test('unknown wallet auth, unlock metadata, duplicate inputs or changing tips refuse and drop material',async()=>{
 for(const options of[{failAuth:true},{invalidKeys:true},{unlockedUnknown:true},{duplicate:true},{tipChanged:true}]){const f=model(options);await assert.rejects(assessExistingFundingInputs('inert fictional input',f.scope,f.effects));assert.equal(f.erased(),true);assert.equal(f.material.viewKey,'');assert.equal(f.material.spendKey,'');}
 const f=model();await assert.rejects(assessExistingFundingInputs('inert fictional input',{...f.scope,walletFingerprint:'b'.repeat(64)},f.effects),error=>error instanceof AssessmentRefusal&&error.code==='assessment_original_wallet_binding');assert.equal(f.calls.length,0);assert.equal(f.erased(),true);
});
test('unknown public-key digest is explicit and only authenticated keys become later review facts',async()=>{
 const f=model(),result=await assessExistingFundingInputs('inert fictional input',{...f.scope,publicKeysSha256:null},f.effects);assert.equal(result.authenticatedPublicKeysSha256,hash(f.material.publicKeys));assert.equal(result.derivationVersion,3);assert.equal(result.financialAuthority,false);
 const wrong=model();await assert.rejects(assessExistingFundingInputs('inert fictional input',{...wrong.scope,publicKeysSha256:'b'.repeat(64)},wrong.effects),error=>error instanceof AssessmentRefusal&&error.code==='assessment_original_wallet_binding');assert.equal(wrong.calls.length,0);assert.equal(wrong.erased(),true);
 const invalid=model({invalidKeys:true});await assert.rejects(assessExistingFundingInputs('inert fictional input',{...invalid.scope,publicKeysSha256:null},invalid.effects));assert.ok(!invalid.calls.includes('/auth/nostr'));assert.equal(invalid.erased(),true);
});
test('the real bounded request wrapper refuses economic and registration paths before fetch',async()=>{
 let calls=0;const transport=boundedFundingAssessmentRequest(async()=>{calls++;throw Error('must remain uncalled');},performance.now()+10000,new AbortController().signal);
 await assert.rejects(transport('/wallet/heights'));
 for(const route of['/wallet/lws/submit_tx','/wallet/utxo/broadcast','/wallet/lws/register','/wallet/lws/random_outs'])await assert.rejects(transport(route as any,{}));assert.equal(calls,0);
});
test('private mnemonic framing is one bounded EOF-terminated frame with cancellation cleanup',async()=>{
 const stream=new PassThrough(),controller=new AbortController(),payload=randomBytes(32),header=Buffer.alloc(4);header.writeUInt32BE(payload.length);const before=Buffer.from(payload),task=readFundingMnemonicFrame(stream,controller.signal);stream.end(Buffer.concat([header,payload]));const frame=await task;assert.deepEqual(frame,before);frame.fill(0);payload.fill(0);before.fill(0);
 for(const bytes of[Buffer.alloc(3),Buffer.from([255,255,255,255]),Buffer.concat([header,Buffer.alloc(33)])]){const source=new PassThrough(),next=readFundingMnemonicFrame(source,new AbortController().signal);source.end(bytes);await assert.rejects(next);}
 const pending=new PassThrough(),cancel=new AbortController(),wait=readFundingMnemonicFrame(pending,cancel.signal);cancel.abort();await assert.rejects(wait);assert.equal(pending.destroyed,true);
});
test('a different public review cannot borrow a modeled or actual assessment selection',()=>{
 const now=Date.now(),review={schema:1,kind:'controlled-stock-funding-readonly-assessment-review',purpose:'mac-alice-funding-readonly-assessment',wallet:'alice',fundingAuthority:false,reviewedAt:now,validUntil:now+60000,maxRunMs:60000,codeSha256:'1'.repeat(64),walletFingerprint:'2'.repeat(64),publicKeysSha256:'3'.repeat(64),backendReceiptSha256:'4'.repeat(64),targets:{ltc:'1000',wow:'1000'},out:process.env.HOME+'/Build/public-assessment',walletDirectory:'/public/wallet',backendReceiptPath:'/public/backend.json',runtime:{schema:1}};
 const selection=Object.freeze({schema:1,reviewSha256:'5'.repeat(64),codeSha256:review.codeSha256,activationEvidenceSha256:'6'.repeat(64)});
 assert.equal(validateAssessmentReview(review,'5'.repeat(64),selection),review);assert.throws(()=>validateAssessmentReview({...review,unreviewedField:true},'5'.repeat(64),selection));assert.throws(()=>validateAssessmentReview(review,'7'.repeat(64),selection));assert.throws(()=>validateAssessmentReview({...review,validUntil:now-1},'5'.repeat(64),selection));
 if(readonlyFundingAssessmentAdmission!==null){assert.equal(Object.isFrozen(readonlyFundingAssessmentAdmission),true);assert.throws(()=>validateAssessmentReview(review,'5'.repeat(64),readonlyFundingAssessmentAdmission));}
});

test('two owned processes join one opaque private frame and native key-image assessment without disclosure',async t=>{
 const {spawn}=await import('node:child_process'),{mkdtemp,writeFile,rm,realpath}=await import('node:fs/promises'),{join}=await import('node:path'),{tmpdir}=await import('node:os');
 const {generateMnemonicPhrase}=await import('../../packages/core/src/hd'),{deriveMaterial}=await import('../observe-demo-balances');
 const wallet=process.env.SMIRK_FUNDING_SYNTHETIC_WALLET;
 if(!wallet){t.skip('Exact admitted native wallet path is required for this separate synthetic integration proof.');return;}
 const root=await realpath(await mkdtemp(join(tmpdir(),'funding-two-process-')));t.after(()=>rm(root,{recursive:true,force:true}));
 let mnemonic=generateMnemonicPhrase();const material=deriveMaterial(mnemonic),privateView=material.viewKey,privateSpend=material.spendKey;
 const scope={walletFingerprint:material.fingerprint,publicKeysSha256:hash(material.publicKeys),publicNostr:material.publicNostr,reviewSha256:'7'.repeat(64),sourceSha256:'8'.repeat(64),backendReceiptSha256:'9'.repeat(64),targets:{ltc:'1000',wow:'1000'}};material.erase();material.viewKey='';material.spendKey='';
 const scopePath=join(root,'public-scope.json');await writeFile(scopePath,JSON.stringify(scope),{mode:0o600});
 const entry=new URL('./fixtures/controlled-funding-assessment-child.mjs',import.meta.url).pathname;
 const child=spawn(process.execPath,[entry,scopePath,wallet],{detached:true,stdio:['pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin'}});
 let stdout='',stderr='',sent=false,overflow=false;const timeout=setTimeout(()=>{try{process.kill(-child.pid!,'SIGKILL');}catch{}},15000);
 child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.length>2*1024*1024){overflow=true;child.stdout.destroy();}if(!sent&&stdout.includes('\n')){const ready=JSON.parse(stdout.slice(0,stdout.indexOf('\n')));assert.equal(ready.purpose,'mac-alice-funding-readonly-assessment');const bytes=Buffer.from(mnemonic),frame=Buffer.alloc(4+bytes.length);frame.writeUInt32BE(bytes.length);bytes.copy(frame,4);bytes.fill(0);sent=true;child.stdin.end(frame,()=>frame.fill(0));}});child.stderr.on('data',chunk=>{stderr+=chunk;if(stderr.length>4096){overflow=true;child.stderr.destroy();}});
 const status=await new Promise<{code:number|null;signal:NodeJS.Signals|null}>((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});clearTimeout(timeout);
 assert.equal(status.code,0);assert.equal(status.signal,null);assert.equal(overflow,false);assert.equal(sent,true);assert.ok(!stdout.includes(mnemonic)&&!stderr.includes(mnemonic)&&!stdout.includes(privateView)&&!stdout.includes(privateSpend));mnemonic='';
 const result=JSON.parse(stdout.trim().split('\n').at(-1)!);assert.equal(result.ok,true);assert.equal(result.nativeKeyImage,true);assert.equal(result.financialAuthority,false);assert.equal(result.liveBackend,false);assert.equal(result.assessment.walletFingerprint,scope.walletFingerprint);assert.equal(stderr,'');
 let groupAbsent=false;try{process.kill(-child.pid!,0);}catch(error){groupAbsent=(error as NodeJS.ErrnoException).code==='ESRCH';}assert.equal(groupAbsent,true);
});


test('private malformed UTF-8 never reaches effects and known preflight causes stay value-free',async()=>{
 const stream=new PassThrough(),frame=Buffer.from([0,0,0,1,255]);let called=false;const result=withFundingMnemonicFrame(stream,new AbortController().signal,async()=>{called=true;});stream.end(frame);await assert.rejects(result,error=>error.message==='assessment_private_utf8_invalid');assert.equal(called,false);
 assert.equal(fundingOwnerFailureCause(Object.assign(Error('payload text withheld'),{code:'ENOENT'})),'assessment_cause_enoent');assert.equal(fundingOwnerFailureCause(Error('funding_runtime_shadow_modules')),'assessment_funding_runtime_shadow_modules');assert.equal(fundingOwnerFailureCause(new SyntaxError('untrusted payload')),'assessment_public_json_invalid');
});

test('actual missing or unselected assessment review cannot request private-frame readiness',async()=>{
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util'),entry=new URL('../controlled-browser-stock-funding-owner.mjs',import.meta.url).pathname;
 let failure:any;try{await promisify(execFile)('/bin/sh',['-c','ulimit -c 0\nexec "$@"','assessment-test',process.execPath,entry,'--assess','--review','/nonexistent-public-review','--expect-review','a'.repeat(64)],{timeout:3000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin'}});}catch(error){failure=error;}
 assert.ok(failure);assert.equal(failure.code,1);assert.equal(failure.stdout,'');const result=JSON.parse(failure.stderr);assert.equal(result.fundingAuthority,false);
 assert.equal(result.cause,process.platform!=='darwin'?'assessment_local_mac_outside_vault':readonlyFundingAssessmentAdmission===null?'assessment_source_closed':'assessment_cause_enoent');
});

function scopeFor(f:ReturnType<typeof model>,assets:('ltc'|'wow')[]=['ltc','wow']){return{policy:{walletFingerprint:f.scope.walletFingerprint,operations:assets.map(asset=>({asset,sourceAddress:asset==='ltc'?f.material.ltcAddress:f.material.wowAddress,amountAtomic:'1000'}))},reviewedAt:Date.now(),validUntil:Date.now()+60000,backendAdmission:{receiptSha256:f.scope.backendReceiptSha256}};}
test('readonly facts retain immature/unconfirmed LTC rows but never promote them into candidates',async()=>{
 const f=model({mixedLtc:true}),report=await assessExistingFundingInputs('inert fictional input',f.scope,f.effects);assert.equal(report.ltc.candidateInputs.length,1);assert.deepEqual(report.ltc.observedInventory.map(row=>row.reason),['conservative-depth-101','below-conservative-depth-101','unconfirmed']);assert.ok(report.ltc.observedInventory.every(row=>row.coinbaseClassification==='unknown'));
 const guard=createInputAssessmentGuard(report,scopeFor(f));assert.deepEqual(guard.filter('/wallet/utxo/utxos',{asset:'ltc',address:f.material.ltcAddress,utxos:f.ltcRows}).utxos,[f.ltcRows[0]]);
 for(const rows of[f.ltcRows.slice(0,2),[...f.ltcRows,{...f.ltcRows[2],vout:5}],f.ltcRows.map((row,index)=>index===2?{...row,value:row.value+1}:row),[...f.ltcRows,f.ltcRows[0]]])assert.throws(()=>guard.filter('/wallet/utxo/utxos',{asset:'ltc',address:f.material.ltcAddress,utxos:rows}));
 for(const patch of[{candidacy:'candidate'},{reason:'conservative-depth-101'},{height:1,confirmations:200},{observedInputSha256:'f'.repeat(64)}]){const bad=structuredClone(report);Object.assign(bad.ltc.observedInventory[2],patch);if(patch.observedInputSha256){const changed=createInputAssessmentGuard(bad,scopeFor(f));assert.throws(()=>changed.filter('/wallet/utxo/utxos',{asset:'ltc',address:f.material.ltcAddress,utxos:f.ltcRows}));}else assert.throws(()=>createInputAssessmentGuard(bad,scopeFor(f)));}
});
test('readonly observations do not require both assets to be fundable but selected financial assets do',async()=>{
 for(const options of[{immature:true},{emptyLtc:true},{emptyWow:true}]){const f=model(options),report=await assessExistingFundingInputs('inert fictional input',f.scope,f.effects);assert.equal(report.financialAuthority,false);assert.equal(f.erased(),true);if(options.emptyWow)assert.throws(()=>createInputAssessmentGuard(report,scopeFor(f,['wow'])));else{assert.equal(report.ltc.candidateInputs.length,0);assert.throws(()=>createInputAssessmentGuard(report,scopeFor(f,['ltc'])));createInputAssessmentGuard(report,scopeFor(f,['wow']));}}
 const f=model(),report=await assessExistingFundingInputs('inert fictional input',f.scope,f.effects);const policy=scopeFor(f,['ltc']);policy.policy.operations[0].amountAtomic='1000001';report.ltc.planning.targetAtomic='1000001';assert.throws(()=>createInputAssessmentGuard(report,policy));
});

test('unadvertised LTC spent/coinbase fields remain unknown instead of becoming eligibility',async()=>{
 for(const extra of[{spent:true},{coinbase:false},{unexpected:'metadata'}]){const f=model();Object.assign(f.ltcRows[0],extra);await assert.rejects(assessExistingFundingInputs('inert fictional input',f.scope,f.effects),error=>error instanceof AssessmentRefusal&&error.code==='assessment_ltc_row_fields_unknown');assert.equal(f.erased(),true);}
 const f=model({mixedLtc:true}),report=await assessExistingFundingInputs('inert fictional input',f.scope,f.effects),guard=createInputAssessmentGuard(report,scopeFor(f));assert.throws(()=>guard.filter('/wallet/utxo/utxos',{asset:'ltc',address:f.material.ltcAddress,utxos:f.ltcRows.map(row=>({...row,spent:false}))}));
});

/** Exact selected-backend DTO projections; all values and keys here are fictional. */
function mutateReply(f:ReturnType<typeof model>,route:string,change:(value:any)=>void){
 const original=f.effects.request;f.effects.request=async(path:string,body?:any,authorization?:string)=>{const value=await original(path,body,authorization);if(path===route)change(value);return value;};
}
test('WOW count and LWS tip IDs agree, while unknown assets, lag and missing scan metadata refuse',async()=>{
 const good=model(),report=await assessExistingFundingInputs('inert fictional input',good.scope,good.effects);
 assert.equal(report.wow.blockchainHeight,200);assert.equal(report.wow.sourceTrust,'selected-backend-reported');assert.equal(report.wow.upstreamCompletenessVerified,false);assert.equal(report.wow.chainworkVerified,false);assert.equal(report.wow.feeParameters.forkVersionSource,'selected-backend-reported');
 const cases:[string,(v:any)=>void,string][]=[
  ['/wallet/lws/balance',v=>{v.asset='xmr';},'assessment_wow_balance_asset'],
  ['/wallet/lws/unspent_outs',v=>{delete v.asset;},'assessment_wow_unspent_asset'],
  ['/wallet/lws/history',v=>{v.asset='xmr';},'assessment_wow_history_asset'],
  ['/wallet/lws/balance',v=>{v.blockchain_height=200;},'assessment_wow_history_tip'],
  ['/wallet/lws/balance',v=>{v.blockchain_height=198;},'assessment_wow_balance_tip'],
  ['/wallet/lws/balance',v=>{delete v.blockchain_height;},'assessment_wow_balance_tip'],
  ['/wallet/lws/balance',v=>{v.blockchain_height=Number.MAX_SAFE_INTEGER;},'assessment_wow_balance_tip'],
  ['/wallet/lws/history',v=>{v.blockchain_height=198;},'assessment_wow_history_tip'],
  ['/wallet/lws/history',v=>{delete v.blockchain_height;},'assessment_wow_history_tip'],
  ['/wallet/lws/history',v=>{v.scanned_height=198;},'assessment_wow_history_scan'],
  ['/wallet/lws/history',v=>{delete v.scanned_height;},'assessment_wow_history_scan'],
 ];
 for(const [route,change,cause]of cases){const f=model();mutateReply(f,route,change);await assert.rejects(assessExistingFundingInputs('inert fictional input',f.scope,f.effects),error=>error instanceof AssessmentRefusal&&error.code===cause);assert.equal(f.erased(),true);assert.equal(f.material.viewKey,'');assert.equal(f.material.spendKey,'');}
 const zero=model();mutateReply(zero,'/wallet/heights',v=>{v.wow=1;});await assert.rejects(assessExistingFundingInputs('inert fictional input',zero.scope,zero.effects),error=>error instanceof AssessmentRefusal&&error.code==='assessment_wow_tip_unavailable');assert.equal(zero.erased(),true);
 const moved=model({tipChanged:true});await assert.rejects(assessExistingFundingInputs('inert fictional input',moved.scope,moved.effects),error=>error instanceof AssessmentRefusal&&error.code==='assessment_wow_balance_tip');assert.equal(moved.erased(),true);
});
test('WOW output maturity, explicit block unlock, matching history and fee metadata stay bounded',async()=>{
 const ready=model();ready.output.height=196;mutateReply(ready,'/wallet/lws/history',v=>{v.transactions[0].height=196;v.transactions[0].unlock_time=200;});const report=await assessExistingFundingInputs('inert fictional input',ready.scope,ready.effects);assert.equal(report.wow.candidateInputs[0].height,196);assert.equal(report.wow.candidateInputs[0].unlockTime,200);
 for(const change of [
  (f:ReturnType<typeof model>)=>{f.output.height=197;mutateReply(f,'/wallet/lws/history',v=>{v.transactions[0].height=197;});},
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/history',v=>{v.transactions[0].unlock_time=201;}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/history',v=>{v.transactions[0].unlock_time=500000000;}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/history',v=>{delete v.transactions[0].unlock_time;}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/history',v=>{delete v.transactions[0].mempool;}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/history',v=>{v.transactions[0].height=2;}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/history',v=>{v.transactions=[];}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/history',v=>{v.transactions.push({...v.transactions[0]});}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/history',v=>{v.transactions[0].mempool=true;}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/unspent_outs',v=>{delete v.outputs[0].subaddr_index;}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/unspent_outs',v=>{v.outputs[0].amount=1;}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/unspent_outs',v=>{v.per_byte_fee=0;}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/unspent_outs',v=>{delete v.fee_mask;}),
  (f:ReturnType<typeof model>)=>mutateReply(f,'/wallet/lws/unspent_outs',v=>{delete v.fork_version;}),
 ]){const f=model();change(f);await assert.rejects(assessExistingFundingInputs('inert fictional input',f.scope,f.effects));assert.equal(f.erased(),true);}
 const huge=model();huge.output.height=Number.MAX_SAFE_INTEGER-3;mutateReply(huge,'/wallet/heights',v=>{v.wow=Number.MAX_SAFE_INTEGER;});mutateReply(huge,'/wallet/lws/balance',v=>{v.blockchain_height=Number.MAX_SAFE_INTEGER-1;v.scanned_height=v.blockchain_height;});mutateReply(huge,'/wallet/lws/history',v=>{v.blockchain_height=Number.MAX_SAFE_INTEGER-1;v.scanned_height=v.blockchain_height;v.transactions[0].height=huge.output.height;});await assert.rejects(assessExistingFundingInputs('inert fictional input',huge.scope,huge.effects),error=>error instanceof AssessmentRefusal&&error.code==='assessment_wow_maturity_unknown');
 const reported=model();mutateReply(reported,'/wallet/lws/unspent_outs',v=>{v.fork_version=0;});const zero=await assessExistingFundingInputs('inert fictional input',reported.scope,reported.effects);assert.equal(zero.wow.feeParameters.forkVersion,0);assert.equal(zero.wow.feeParameters.forkVersionSource,'selected-backend-reported');
});
test('WOW candidate key image must be reconciled against both backend spent projections',async()=>{
 const f=model();f.output.spend_key_images.push('a'.repeat(64));mutateReply(f,'/wallet/lws/balance',v=>{v.spent_outputs=[{key_image:'a'.repeat(64),tx_pub_key:'5'.repeat(64),out_index:0,subaddr_index:{major:0,minor:1},amount:'1000000'}];});
 const report=await assessExistingFundingInputs('inert fictional input',f.scope,f.effects);assert.equal(report.wow.candidateInputs.length,0);assert.equal(report.wow.observedInventory[0].candidacy,'computed-spent');
 const unknown=model();mutateReply(unknown,'/wallet/lws/balance',v=>{delete v.spent_outputs;});await assert.rejects(assessExistingFundingInputs('inert fictional input',unknown.scope,unknown.effects),error=>error instanceof AssessmentRefusal&&error.code==='assessment_wow_spent_or_coverage_unknown');assert.equal(unknown.erased(),true);
 const duplicate=model();mutateReply(duplicate,'/wallet/lws/balance',v=>{const spent={key_image:'a'.repeat(64),tx_pub_key:'5'.repeat(64),out_index:0,subaddr_index:{major:0,minor:1},amount:'1'};v.spent_outputs=[spent,{...spent}];});await assert.rejects(assessExistingFundingInputs('inert fictional input',duplicate.scope,duplicate.effects));
 const subaddress=model();subaddress.output.subaddr_index.minor=2;subaddress.output.spend_key_images.push('a'.repeat(64));subaddress.effects.keyImage=(_v:string,_s:string,_t:string,_i:number,major:number,minor:number)=>major===0&&minor===1?'a'.repeat(64):'b'.repeat(64);mutateReply(subaddress,'/wallet/lws/balance',v=>{v.spent_outputs=[{key_image:'a'.repeat(64),tx_pub_key:'5'.repeat(64),out_index:0,subaddr_index:{major:0,minor:1},amount:'1000000'}];});await assert.rejects(assessExistingFundingInputs('inert fictional input',subaddress.scope,subaddress.effects));
});

/** Model only public height observations; the credential remains inside the existing effect. */
function movingSnapshot(sequence:{ltc:number;wow:number}[],lwsTips:number[]){
 const f=model(),original=f.effects.request;let heightReads=0,pass=0;
 f.effects.request=async(route:string,body?:any,auth?:string)=>{const result=await original(route,body,auth);
  if(route==='/wallet/heights'){const next=sequence[heightReads++];assert(next,'unexpected height read');if(heightReads===1||heightReads===3)pass=(heightReads-1)/2;return {...result,...next};}
  if(route==='/wallet/lws/balance'||route==='/wallet/lws/history'){result.blockchain_height=lwsTips[pass];result.scanned_height=lwsTips[pass];}
  return result;};return{...f,heightReads:()=>heightReads};
}
test('one authenticated readonly resnapshot follows proved monotonic advancement at final or ahead-LWS reads',async()=>{
 for(const tips of [[199,200],[200,200]]){
  const f=movingSnapshot([{ltc:200,wow:200},{ltc:200,wow:201},{ltc:200,wow:201},{ltc:200,wow:201}],tips);
  const report=await assessExistingFundingInputs('inert fictional input',f.scope,f.effects);
  assert.equal(report.wow.blockchainHeight,201);assert.equal(report.financialAuthority,false);assert.equal(f.heightReads(),4);
  assert.equal(f.calls.filter(x=>x==='/auth/check-restore').length,1);assert.equal(f.calls.filter(x=>x==='/auth/nostr').length,1);assert.equal(f.calls.length,16);assert.equal(f.erased(),true);
 }
});
test('readonly snapshot refuses persistent movement, rollback and static unproved ahead-LWS height',async()=>{
 const scenarios:[{ltc:number;wow:number}[],number[],string][]=[
  [[{ltc:200,wow:200},{ltc:200,wow:201},{ltc:200,wow:201},{ltc:200,wow:202}],[199,200],'assessment_chain_tip_unstable'],
  [[{ltc:200,wow:200},{ltc:199,wow:201}],[199],'assessment_chain_tip_rollback'],
  [[{ltc:200,wow:200},{ltc:201,wow:201},{ltc:200,wow:201}],[199,200],'assessment_chain_tip_rollback'],
  [[{ltc:200,wow:200},{ltc:201,wow:201},{ltc:201,wow:200}],[199,200],'assessment_chain_tip_rollback'],
  [[{ltc:200,wow:200},{ltc:200,wow:200}],[200],'assessment_wow_balance_tip'],
 ];
 for(const [sequence,tips,cause]of scenarios){const f=movingSnapshot(sequence,tips);await assert.rejects(assessExistingFundingInputs('inert fictional input',f.scope,f.effects),error=>error instanceof AssessmentRefusal&&error.code===cause);assert.ok(f.calls.length<=16);assert.equal(f.calls.filter(x=>x==='/auth/nostr').length,1);assert.equal(f.erased(),true);}
 const malformed=movingSnapshot([{ltc:200,wow:200}],[200]);mutateReply(malformed,'/wallet/lws/unspent_outs',v=>{v.fee_mask=0;});await assert.rejects(assessExistingFundingInputs('inert fictional input',malformed.scope,malformed.effects));assert.equal(malformed.heightReads(),1);assert.equal(malformed.calls.filter(x=>x==='/auth/nostr').length,1);
});
test('no readonly report escapes before the stable final height read',async()=>{
 const f=model(),original=f.effects.request;let count=0,release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 f.effects.request=async(route:string,body?:any,auth?:string)=>{if(route==='/wallet/heights'&&++count===2)await held;return original(route,body,auth);};
 let settled=false;const pending=assessExistingFundingInputs('inert fictional input',f.scope,f.effects).then(value=>{settled=true;return value;});await new Promise(resolve=>setTimeout(resolve,0));assert.equal(settled,false);release();assert.equal((await pending).financialAuthority,false);assert.equal(f.erased(),true);
});
test('readonly request transport enforces twenty actual-fetch and original deadline bounds',async()=>{
 let calls=0;const fetcher=async(url:any)=>{calls++;const response=new Response('{}',{status:200});Object.defineProperty(response,'url',{value:url});return response;};
 const transport=boundedFundingAssessmentRequest(fetcher as typeof fetch,performance.now()+10000,new AbortController().signal);
 for(let i=0;i<20;i++)await transport('/wallet/heights',undefined,'Bearer fictional');await assert.rejects(transport('/wallet/heights',undefined,'Bearer fictional'),error=>error instanceof AssessmentRefusal&&error.code==='assessment_request_deadline_or_bound');assert.equal(calls,20);
 const expired=boundedFundingAssessmentRequest(fetcher as typeof fetch,performance.now()-1,new AbortController().signal);await assert.rejects(expired('/wallet/heights',undefined,'Bearer fictional'));assert.equal(calls,20);
});

function retryTransport(statuses:number[],options:{emptyBody?:boolean;emptyErrorBody?:boolean;body?:string;foreign?:boolean;redirected?:boolean;cancelStalls?:boolean;requirePriorCancel?:boolean;deadlineMs?:number}={}){
 const state={calls:0,canceled:0,methods:[] as string[]},controller=new AbortController();
 const fetcher=async(url:any,init:any)=>{if(options.requirePriorCancel)assert.equal(state.canceled,state.calls);state.calls++;state.methods.push(init.method);const status=statuses[Math.min(state.calls-1,statuses.length-1)]!;
  const body=new ReadableStream<Uint8Array>({start(stream){stream.enqueue(new TextEncoder().encode(options.body??'{}'));stream.close();},cancel(){state.canceled++;if(options.cancelStalls)return new Promise<void>(()=>{});}});
  const response=new Response(options.emptyBody||(options.emptyErrorBody&&status===503)?null:body,{status});Object.defineProperty(response,'url',{value:options.foreign?'https://other.invalid/':url});Object.defineProperty(response,'redirected',{value:options.redirected??false});return response;};
 return{state,controller,request:boundedFundingAssessmentRequest(fetcher as typeof fetch,performance.now()+(options.deadlineMs??5000),controller.signal)};
}
const fictionalWowBody={asset:'wow',address:'fictional-public-address',view_key:'fictional-private-value'};
test('WOW unspent retries only HTTP503 and cancels each discarded body before success',async()=>{
 const f=retryTransport([503,503,200],{requirePriorCancel:true});assert.deepEqual(await f.request('/wallet/lws/unspent_outs',fictionalWowBody,'Bearer fictional'),{});
 assert.equal(f.state.calls,3);assert.equal(f.state.canceled,2);assert.deepEqual(f.state.methods,['POST','POST','POST']);
});
test('WOW unspent exhaustion and non503 failures retain a fixed route-specific cause',async()=>{
 for(const [statuses,calls,code] of [[[503],3,'assessment_wow_unspent_http_503'],[[500],1,'assessment_wow_unspent_http_500']] as const){
  const f=retryTransport([...statuses]);await assert.rejects(f.request('/wallet/lws/unspent_outs',fictionalWowBody,'Bearer fictional'),error=>error instanceof AssessmentRefusal&&error.code===code);assert.equal(f.state.calls,calls);assert.equal(f.state.canceled,calls);
 }
});
test('auth, other reads, malformed success and foreign responses never acquire retry authority',async()=>{
 for(const route of ['/auth/nostr','/wallet/lws/history','/wallet/heights'] as const){const f=retryTransport([503]);await assert.rejects(f.request(route,route==='/wallet/lws/history'?fictionalWowBody:undefined,route==='/auth/nostr'?'Nostr fictional':'Bearer fictional'));assert.equal(f.state.calls,1);}
 for(const options of [{body:'not JSON'}, {foreign:true}, {redirected:true}]){const f=retryTransport([options.body?200:503],options);await assert.rejects(f.request('/wallet/lws/unspent_outs',fictionalWowBody,'Bearer fictional'));assert.equal(f.state.calls,1);}
 const financial=retryTransport([200]);await assert.rejects(financial.request('/wallet/lws/submit_tx' as any,fictionalWowBody,'Bearer fictional'));assert.equal(financial.state.calls,0);
});
test('unspent backoff and body cancellation remain bounded by abort and the original deadline',async()=>{
 const aborted=retryTransport([503]);const pending=aborted.request('/wallet/lws/unspent_outs',fictionalWowBody,'Bearer fictional');setTimeout(()=>aborted.controller.abort(),30);await assert.rejects(pending);assert.equal(aborted.state.calls,1);
 for(const cancelStalls of [false,true]){const f=retryTransport([503],{deadlineMs:40,cancelStalls});await assert.rejects(f.request('/wallet/lws/unspent_outs',fictionalWowBody,'Bearer fictional'));assert.equal(f.state.calls,1);}
 const before=retryTransport([503]);before.controller.abort();await assert.rejects(before.request('/wallet/lws/unspent_outs',fictionalWowBody,'Bearer fictional'));assert.equal(before.state.calls,0);
});
test('retry attempts consume the shared actual-fetch budget',async()=>{
 // The same bounded owner has room for two failed attempts, not a fresh three-call budget.
 const state={calls:0},controller=new AbortController();const fetcher=async(url:any)=>{state.calls++;const response=new Response('{}',{status:state.calls<=18?200:503});Object.defineProperty(response,'url',{value:url});return response;};
 const request=boundedFundingAssessmentRequest(fetcher as typeof fetch,performance.now()+5000,controller.signal);for(let i=0;i<18;i++)await request('/wallet/heights',undefined,'Bearer fictional');
 await assert.rejects(request('/wallet/lws/unspent_outs',fictionalWowBody,'Bearer fictional'),error=>error instanceof AssessmentRefusal&&error.code==='assessment_request_deadline_or_bound');assert.equal(state.calls,20);
});

test('empty verified unspent 503 retries while empty success and foreign errors refuse',async()=>{
 const recovered=retryTransport([503,200],{emptyErrorBody:true});assert.deepEqual(await recovered.request('/wallet/lws/unspent_outs',fictionalWowBody,'Bearer fictional'),{});assert.equal(recovered.state.calls,2);assert.equal(recovered.state.canceled,0);
 for(const options of [{emptyBody:true},{emptyErrorBody:true,foreign:true},{emptyErrorBody:true,redirected:true}]){const f=retryTransport([options.emptyBody?200:503],options);await assert.rejects(f.request('/wallet/lws/unspent_outs',fictionalWowBody,'Bearer fictional'));assert.equal(f.state.calls,1);}
});
test('legacy reads preserve shared fetch-budget refusal through the existing request owner',async()=>{
 const f=retryTransport([200]);for(let i=0;i<20;i++)await f.request('/wallet/heights',undefined,'Bearer fictional');
 await assert.rejects(f.request('/wallet/utxo/balance',{asset:'ltc',address:'fictional-public-address'},'Bearer fictional'),error=>error instanceof AssessmentRefusal&&error.code==='assessment_request_deadline_or_bound');assert.equal(f.state.calls,20);
});
