/** Genuine two-wallet reverse Session/UI through a signed, fundless loopback relay. */
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {admitReverse,allowedReverseRequest,prepareOrdinaryReverseSession} from './basicswap-native-reverse-wallet.mjs';
import {createOrdinaryReverseSessionDriver} from './ordinary-reverse-session-driver.mjs';
import {bounded,withProfile} from './basicswap-protocol-storage.mjs';
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url))),require=createRequire(import.meta.url);
const hash=value=>createHash('sha256').update(value).digest('hex');
export function allowedOrdinaryReverseRequest(value,origin,method='GET'){
 if(allowedReverseRequest(value,origin))return true;
 try{const u=new URL(value),base=new URL(origin);return base.protocol==='http:'&&base.hostname==='127.0.0.1'&&base.origin===origin&&u.origin===origin&&!u.username&&!u.password&&!u.search&&!u.hash&&(u.pathname==='/api/v1/wallet/lws/wow_watch'||method==='POST'&&u.pathname==='/api/v1/wallet/utxo/ltc_evidence');}catch{return false;}
}
export function isEconomicPost(method,path){return method==='POST'&&['/api/v1/wallet/utxo/broadcast','/api/v1/wallet/lws/submit_tx'].includes(path);}
/** Report only fixed route categories, never URLs, paths, query strings or payloads. */
export function blockedOrdinaryReverseCategory(value,method,origin){try{const u=new URL(value),base=new URL(origin);if(u.protocol==='blob:'&&u.origin===base.origin)return 'same-origin-blob';if(u.origin!==base.origin)return 'external';if(method==='POST'&&!u.search&&!u.hash){const categories={'/api/v1/wallet/utxo/ltc_evidence':'ltc-evidence','/api/v1/wallet/lws/wow_evidence':'wow-evidence','/api/v1/wallet/lws/random_outs':'wow-random-outs','/api/v1/wallet/utxo/history':'utxo-history'};if(Object.hasOwn(categories,u.pathname))return categories[u.pathname];}return method==='GET'?'same-origin-get':method==='POST'?'same-origin-post':'same-origin-other';}catch{return 'invalid';}}
/** Synthetic, linked headers and unknown transactions only. This is not a chain or absence proof. */
export function syntheticUnknownLtcEvidence(request){
 assert.ok(request&&typeof request==='object'&&!Array.isArray(request));const keys=['lock_txid','lock_script_pubkey','refund_txid','refund_script_pubkey','claim_txid'],prior=Object.hasOwn(request,'prior_tip_height')||Object.hasOwn(request,'prior_tip_hash');if(prior)keys.push('prior_tip_height','prior_tip_hash');assert.deepEqual(Object.keys(request).sort(),keys.sort());
 for(const key of ['lock_txid','refund_txid','claim_txid'])assert.match(request[key],/^(?!0{64}$)[0-9a-f]{64}$/);assert.equal(new Set([request.lock_txid,request.refund_txid,request.claim_txid]).size,3);
 for(const key of ['lock_script_pubkey','refund_script_pubkey'])assert.match(request[key],/^0020[0-9a-f]{64}$/);assert.notEqual(request.lock_script_pubkey,request.refund_script_pubkey);
 const headers=[];let previous=Buffer.alloc(32);for(let height=95;height<=105;height++){const raw=Buffer.alloc(80);raw.writeInt32LE(1,0);previous.copy(raw,4);createHash('sha256').update('synthetic-reverse-header-'+height).digest().copy(raw,36);raw.writeUInt32LE(1700000000+(height-95)*150,68);raw.writeUInt32LE(0x1d00ffff,72);previous=createHash('sha256').update(createHash('sha256').update(raw).digest()).digest();headers.push({height:String(height),hex:raw.toString('hex')});}
 const tipHash=Buffer.from(previous).reverse().toString('hex');let priorAnchor=null;if(prior){assert.equal(request.prior_tip_height,'105');assert.equal(request.prior_tip_hash,tipHash);priorAnchor={height:'105',hash:tipHash,hex:headers.at(-1).hex};}
 return {schema_version:1,source_id:hash('synthetic-reverse-ltc-source'),tip:{height:'105',hash:tipHash,headers},prior_anchor:priorAnchor,lock:null,refund:null,claim:null,unspent:{lock:{script_pubkey:request.lock_script_pubkey,rows:[]},refund:{script_pubkey:request.refund_script_pubkey,rows:[]}}};
}
/** The same bounded signed-event relay semantics used by the forward UI fixture. */
export function installOrdinaryReverseRelay(server,events){
 const {WebSocketServer}=require('ws'),{verifyEvent}=require('nostr-tools'),ws=new WebSocketServer({server,path:'/relay',maxPayload:74*1024}),subscriptions=new WeakMap();
 const matches=(event,filter)=>event.kind===4859&&event.tags.some(tag=>tag[0]==='t'&&tag[1]==='bsx')&&event.created_at>=(filter.since??0)&&(!filter.authors||filter.authors.includes(event.pubkey));
 ws.on('connection',socket=>{const selected=new Map();subscriptions.set(socket,selected);socket.on('message',bytes=>{try{const frame=JSON.parse(bytes.toString());
  if(frame[0]==='REQ'){assert.equal(frame.length,3);assert.ok(typeof frame[1]==='string'&&frame[1].length<=128&&selected.size<4);const filter=frame[2];assert.ok(Object.keys(filter).every(key=>['kinds','#t','since','limit','authors'].includes(key)));assert.deepEqual(filter.kinds,[4859]);assert.deepEqual(filter['#t'],['bsx']);assert.ok(Number.isSafeInteger(filter.since)&&filter.since>=0&&filter.limit===32);if(filter.authors)assert.ok(Array.isArray(filter.authors)&&filter.authors.length===1&&/^[0-9a-f]{64}$/.test(filter.authors[0]));selected.set(frame[1],filter);for(const text of events.slice(-32)){const event=JSON.parse(text);if(matches(event,filter))socket.send(JSON.stringify(['EVENT',frame[1],event]));}socket.send(JSON.stringify(['EOSE',frame[1]]));return;}
  if(frame[0]==='CLOSE'){assert.equal(frame.length,2);selected.delete(frame[1]);return;}
  assert.equal(frame[0],'EVENT');assert.equal(frame[1].kind,4859);assert.ok(events.length<32);assert.ok(verifyEvent(frame[1]));events.push(JSON.stringify(frame[1]));socket.send(JSON.stringify(['OK',frame[1].id,true,'']));for(const client of ws.clients)for(const[id,filter]of subscriptions.get(client)??[])if(matches(frame[1],filter))client.send(JSON.stringify(['EVENT',id,frame[1]]));
 }catch{socket.close();}});});return ws;
}
function sandboxFacts(){const value={};for(const[label,key]of [['Layer 1 Sandbox','namespace'],['Seccomp-BPF sandbox','seccomp']]){const rows=Array.from(document.querySelectorAll('tr')).filter(row=>row.cells[0]?.textContent?.trim().toLowerCase()===label.toLowerCase());value[key]=rows.length===1&&(key==='namespace'?rows[0].cells[1]?.textContent?.trim()==='Namespace':rows[0].cells[1]?.textContent?.trim().toLowerCase()==='yes');}return value;}
/** Report the source projections actually used by the selected fundless workload. */
export function ordinarySessionInstrumentation(forwardMaker){
 assert.equal(typeof forwardMaker,'boolean');return Object.freeze({productInstrumentation:forwardMaker,nativeProductInstrumentation:false,shippingActivation:false,
  forwardMakerAdditionalProjections:Object.freeze(forwardMaker?['ordinary leader policy rows','ordinary leader fixed-loopback origin','Core leader fixed-loopback origin']:[])});
}
/** This switch selects a fixed fundless UI workload, never an admission or source override. */
export function admitOrdinarySessionUi(args,env=process.env){
 const forwardMaker=args[0]==='--forward-maker-ui',options=admitReverse(forwardMaker?args.slice(1):args,env);
 return Object.freeze({forwardMaker,options});
}
export async function main(args=process.argv.slice(2),env=process.env){
 const {forwardMaker,options}=admitOrdinarySessionUi(args,env);assert.equal(execFileSync('git',['status','--porcelain','--untracked-files=normal'],{cwd:ROOT,encoding:'utf8'}).trim(),'','Actual execution requires frozen source');assert.equal(process.platform,'linux','Admitted namespace sandbox required');
 const {chromium}=require('@playwright/test'),executable=chromium.executablePath();
 assert.ok(executable.endsWith('/chromium-1228/chrome-linux64/chrome'));assert.equal(hash(await readFile(executable)),'2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801');
 await mkdir(options.out,{mode:0o700});const report=(name,value)=>writeFile(join(options.out,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
 let prepared,driver,stage='prepare',primaryStage=null,failure=null,financialPosts=0,watchPosts=0,ltcReads=0,apiRequests=0,blocked=0,httpFailed=false,interrupted=false,cleanupFailures=0;const blockedCategories={};
 const jobs=new Set(),contexts=new Set(),launches=new Set(),events=[];
 const send=(response,status,value)=>{response.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});response.end(JSON.stringify(value));};
 async function serve(request,response){try{
  const path=request.url;if(typeof path==='string'&&path.startsWith('/api/v1/'))apiRequests++;if(request.method==='GET'&&['/maker/','/requester/'].includes(path)){response.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':`default-src 'none';script-src 'self' 'wasm-unsafe-eval';style-src 'unsafe-inline';connect-src 'self' ws://127.0.0.1:${server.address().port}`});response.end('<script type="module" src="/fixture.js"></script>');return;}
  if(request.method==='GET'&&path==='/fixture.js'){response.writeHead(200,{'Content-Type':'text/javascript'});response.end(prepared.bundle);return;}
  if(request.method==='GET'&&['/native-product.wasm','/smirk_wasm_bg.wasm'].includes(path)){response.writeHead(200,{'Content-Type':'application/wasm'});response.end(path==='/native-product.wasm'?prepared.native.wasm:prepared.art.walletWasm);return;}
  if(request.method==='GET'&&path==='/api/v1/capabilities')return send(response,200,{features:{native_ltc_evidence:true,native_wow_evidence:true}});
  if(request.method==='GET'&&path==='/api/v1/wallet/heights')return send(response,200,{btc:106,ltc:106,xmr:101,wow:101,grin:106});
  assert.equal(request.method,'POST');if(isEconomicPost(request.method,path)){financialPosts++;return send(response,403,{error:'Economic dispatch is outside this qualification'});}
  let size=0;const chunks=[];for await(const chunk of request){size+=chunk.length;assert.ok(size<=1024*1024);chunks.push(chunk);}const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(path==='/api/v1/wallet/utxo/utxos'){assert.equal(body.asset,'ltc');return send(response,200,{asset:'ltc',address:body.address,utxos:[{txid:hash('synthetic-reverse-selected-input'),vout:300,value:200000,height:1}]});}
  if(path==='/api/v1/wallet/utxo/balance')return send(response,200,{asset:'ltc',address:body.address,confirmed:200000,unconfirmed:0});
  if(path==='/api/v1/wallet/utxo/fee')return send(response,200,{asset:'ltc',sat_per_vb:1});
  if(path==='/api/v1/wallet/utxo/ltc_evidence'){ltcReads++;return send(response,200,syntheticUnknownLtcEvidence(body));}
  if(path==='/api/v1/wallet/lws/unspent_outs'){assert.equal(body.asset,'wow');return send(response,200,{outputs:[],per_byte_fee:1,fee_mask:1});}
  if(path==='/api/v1/wallet/lws/wow_watch'){watchPosts++;assert.match(body.joint_view_key,/^[0-9a-f]{64}$/);return send(response,200,{preparation_digest:body.preparation_digest,address:body.address,restore_origin:body.restore_origin,start_height:body.restore_origin,scanned_height:body.restore_origin+1,tip_height:body.restore_origin+2,tip_hash:hash('synthetic-watch-tip')});}
  httpFailed=true;return send(response,404,{error:'Route outside qualification'});
 }catch{httpFailed=true;if(!response.headersSent)send(response,400,{error:'Bounded fixture request refused'});else response.destroy();}}
 const server=createServer((request,response)=>{const job=serve(request,response);jobs.add(job);void job.then(()=>jobs.delete(job),()=>{jobs.delete(job);httpFailed=true;});});
 const ws=installOrdinaryReverseRelay(server,events);
 await bounded(new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes); }),'fixed loopback listen');const origin=`http://127.0.0.1:${server.address().port}`,relay=origin.replace('http:','ws:')+'/relay';
 const engine={async launchPersistentContext(profile,settings){if(interrupted)throw Error('Interrupted');const job=chromium.launchPersistentContext(profile,{...settings,executablePath:executable,chromiumSandbox:true,acceptDownloads:true,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});launches.add(job);try{const context=await job;contexts.add(context);const original=context.close.bind(context);let close;context.close=()=>close??=(async()=>{await original();contexts.delete(context)})();if(interrupted){await context.close();throw Error('Interrupted');}return context;}finally{launches.delete(job);}}};
 const interrupt=()=>{interrupted=true;for(const context of contexts)void context.close().catch(()=>{});};process.on('SIGINT',interrupt);process.on('SIGTERM',interrupt);
 const open=async(context,role)=>{await context.routeWebSocket('**/*',route=>{if(route.url()===relay)return route.connectToServer();blocked++;blockedCategories.websocket=(blockedCategories.websocket??0)+1;route.close();});await context.route('**/*',route=>{const request=route.request();if(allowedOrdinaryReverseRequest(request.url(),origin,request.method()))return route.continue();blocked++;const category=blockedOrdinaryReverseCategory(request.url(),request.method(),origin);blockedCategories[category]=(blockedCategories[category]??0)+1;return route.abort();});const page=await context.newPage();await page.goto('chrome://sandbox');const facts=await page.evaluate(sandboxFacts);assert.equal(facts.namespace,true);assert.equal(facts.seccomp,true);await page.goto(origin+'/'+role+'/');await page.waitForFunction(()=>!!globalThis.reverseFixture);return page;};
 const raw=async(page,name,...args)=>{assert.ok(['initializeRole','ledgerFacts','closeRole'].includes(name));return bounded(page.evaluate(({name,args})=>globalThis.reverseFixture.perform(name,args),{name,args}),'fixed fixture operation',300000);};
 const action=async(page,name,...args)=>{stage=name;console.log(JSON.stringify({schema:1,state:'ordinary-reverse-checkpoint',phase:name}));await page.bringToFront();try{return await bounded(driver[name](page,...args),'fixed public UI stage',360000);}catch(error){if(primaryStage===null){primaryStage=driver.checkpoint();let ui=null,fixture=null;try{ui=await bounded(driver.failure(page,error),'fixed Session failure observation',2000);}catch{}try{const value=await bounded(page.evaluate(()=>globalThis.reverseFixture.failure()),'fixed fixture failure observation',2000);const phase=value&&Object.getOwnPropertyDescriptor(value,'phase')?.value,cause=value&&Object.getOwnPropertyDescriptor(value,'cause')?.value;fixture={phase:['uninitialized','initializing','ready','cold-ready','closing','closed'].includes(phase)?phase:'unknown',cause:prepared.failureVocabulary.includes(cause)?cause:'unknown'};}catch{}failure={ui,fixture};}throw error;}};
 let result,primary=false;
 try{
  prepared=await prepareOrdinaryReverseSession(options,origin,forwardMaker);driver=createOrdinaryReverseSessionDriver({raw,relay,association:prepared.profile});await report('source-artifacts.json',{schema:1,clientSourceCommit40:prepared.client,nativeSourceCommit40:prepared.native.metadata.buildSourceCommit,fixtureReviewSha256:prepared.fixtureReviewSha256,forwardMakerPolicyReviewSha256:prepared.forwardMakerPolicyReviewSha256,closure:prepared.closure,projections:prepared.projections,...ordinarySessionInstrumentation(forwardMaker),financialAuthority:false});
  result=forwardMaker?await withProfile(engine,async context=>{
   const maker=await open(context,'maker'),password=randomBytes(32).toString('hex'),epoch=Math.floor(Date.now()/1000);let needsClose=false;
   try{needsClose=true;await action(maker,'initialize','forward-maker',password,epoch);await action(maker,'forwardMakerOffer');
    const count=events.length,apiBefore=apiRequests,value=await action(maker,'forwardMakerStockFacts');
    assert.equal(events.length,count,'Read-only maker facts published a frame');assert.equal(apiRequests,apiBefore,'Read-only maker facts made a backend request');
    assert.ok(events.some(text=>JSON.parse(text).id===value.offer.eventId32),'Native offer was not observed by the signed relay');
    await action(maker,'close');needsClose=false;assert.equal(financialPosts,0);assert.equal(blocked,0);assert.equal(httpFailed,false);
    return {actualMakerSession:true,renderedShowCopy:true,ordinaryStockFactsValidated:true,signedRelayOfferObserved:true,financialPosts:0,limitations:['Test-owned route callback wiring is not the complete shipping popup.','Stock profile and controller are synthetic; the actual parent validator is exercised without a BasicSwap process or stock acknowledgement.','No packaged application or live settlement is qualified.']};
   }catch(error){primaryStage??=stage;throw error;}finally{if(needsClose)try{await raw(maker,'closeRole');}catch{cleanupFailures++;}}
  }):await withProfile(engine,async makerContext=>withProfile(engine,async(requesterContext,restart)=>{
   const maker=await open(makerContext,'maker');let requester=await open(requesterContext,'requester');const makerPassword=randomBytes(32).toString('hex'),requesterPassword=randomBytes(32).toString('hex'),epoch=Math.floor(Date.now()/1000);let makerNeedsClose=false,requesterNeedsClose=false;
   try{
    makerNeedsClose=true;await action(maker,'initialize','maker',makerPassword,epoch);requesterNeedsClose=true;await action(requester,'initialize','requester',requesterPassword,epoch);
    await action(maker,'makerOffer');let count=events.length,apiBefore=apiRequests;const makerCase=await action(maker,'stockFacts','reverse-maker-follower');
    assert.equal(events.length,count,'Read-only maker facts published a frame');assert.equal(apiRequests,apiBefore,'Read-only maker facts made a backend request');assert.ok(events.some(text=>JSON.parse(text).id===makerCase.offer.eventId32),'Native offer was not observed by the signed relay');
    await action(requester,'requesterConnect');await action(maker,'makerAck');await action(requester,'requesterIntent');count=events.length;apiBefore=apiRequests;
    const requesterCase=await action(requester,'stockFacts','reverse-requester-leader');assert.equal(events.length,count,'Read-only requester facts published a frame');assert.equal(apiRequests,apiBefore,'Read-only requester facts made a backend request');
    assert.ok(requesterCase.offer.eventId32===makerCase.offer.eventId32&&requesterCase.offer.offerId28===makerCase.offer.offerId28,'Both Sessions did not retain the same native offer');
    assert.ok(events.some(text=>JSON.parse(text).id===requesterCase.submittedBid.eventId32),'Native reverse intent was not observed by the signed relay');
    await action(maker,'makerHandoff');await action(requester,'requesterHandoff');await action(maker,'makerRecoveryReply');await action(requester,'requesterRecovery');await action(requester,'requesterFile');
    const makerFacts=await action(maker,'facts'),before=await action(requester,'facts');stage='initial-ledger-and-watch';assert.equal(makerFacts.unsignedLtcReservations,0);assert.equal(before.unsignedLtcReservations,1);assert.equal(watchPosts,1);assert.ok(ltcReads>0,'Synthetic LTC preflight was not read');
    await action(maker,'close');makerNeedsClose=false;await action(requester,'close');requesterNeedsClose=false;requester=await open(await restart(),'requester');requesterNeedsClose=true;await action(requester,'initialize','requester',requesterPassword,epoch,true);
    await action(requester,'coldRecovery');const after=await action(requester,'facts');stage='cold-ledger-binding';assert.deepEqual(after,before,'Cold recovery changed authenticated ledgers');await action(requester,'close');requesterNeedsClose=false;
    assert.equal(financialPosts,0);assert.equal(blocked,0);assert.equal(httpFailed,false);return {bothRealSessions:true,roleCorrectPanels:true,actualNativeHandoffs:true,ordinaryStockFactsValidated:true,unsignedLtcReservation:true,v5RecoveryPrepared:true,encryptedFileVerified:true,coldSavedRouteOpened:true,ledgerCiphertextUnchanged:true,financialPosts:0,watchPosts};
   }catch(error){primaryStage??=stage;throw error;}finally{const retirements=[];if(makerNeedsClose)retirements.push(raw(maker,'closeRole'));if(requesterNeedsClose)retirements.push(raw(requester,'closeRole'));for(const row of await Promise.allSettled(retirements))if(row.status==='rejected')cleanupFailures++;}
  }));
 }catch{primary=true;}finally{
  interrupted=true;for(const launch of launches)try{await bounded(launch,'launch retirement',35000);}catch{cleanupFailures++;}
  for(const context of [...contexts])try{await bounded(context.close(),'context retirement',10000);}catch{cleanupFailures++;}
  for(const socket of ws.clients)socket.terminate();try{await bounded(new Promise((yes,no)=>ws.close(error=>error?no(error):yes())),'relay retirement',5000);}catch{cleanupFailures++;}
  server.closeAllConnections();try{await bounded(new Promise((yes,no)=>server.close(error=>error?no(error):yes())),'server retirement',5000);await bounded(Promise.allSettled([...jobs]),'request retirement',5000);}catch{cleanupFailures++;}
  process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);
 }
 await report('result.json',{schema:1,mode:forwardMaker?'forward-maker-ui':'reverse-ui',ok:!primary&&!cleanupFailures,stage:primaryStage??stage,failure,result,financialPosts,watchPosts,ltcReads,blocked,blockedCategories,httpFailed,cleanupFailures,browserContextsRetired:contexts.size===0&&launches.size===0,...ordinarySessionInstrumentation(forwardMaker),sourceProjectionNames:prepared?.projections.map(row=>row.name)??[],syntheticInputs:true,settlementQualified:false,productionActivated:false});
 if(primary||cleanupFailures)throw Error('Ordinary Session qualification refused');return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().then(()=>console.log(JSON.stringify({schema:1,state:'complete',financialAuthority:false})),()=>{console.error(JSON.stringify({schema:1,state:'refused',cause:'ordinary-reverse-qualification',financialAuthority:false}));process.exitCode=1;});
