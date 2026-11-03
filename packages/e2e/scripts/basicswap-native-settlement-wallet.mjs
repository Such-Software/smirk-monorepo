import { nativeWalletBundle } from './basicswap-browser-builders.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, join, isAbsolute } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
const canonicalRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
export const CASES = Object.freeze(['ready-only','funding-unknown','complete-sweep','watch-missing-ltc','watch-false-wow','watch-ltc-404','late-funding-headers','late-funding-body','late-acquisition','late-wrapper-expiry','stale-preflight-funding']);
export function admit(args, env=process.env) {
  if(args.length!==8||args[0]!=='--pkg'||args[2]!=='--wallet-pkg'||args[4]!=='--out'||args[6]!=='--browser'||!['chromium','firefox'].includes(args[7]))throw Error('Exact package, wallet package, new output directory and browser required');
  for(const value of [args[1],args[3],args[5]])if(typeof value!=='string'||value.includes('\0')||value.length>4096||!isAbsolute(value)||resolve(value)!==value)throw Error('Normalized absolute paths required');
  if(args[1]===args[3]||[args[1],args[3]].includes(args[5]))throw Error('Separate artifact and output paths required');
  for(const name of ['PWDEBUG','DEBUG','NODE_OPTIONS','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH'])if(env[name])throw Error('Execution override refused');
  return Object.freeze({pkg:args[1],walletPkg:args[3],out:args[5],browser:args[7]});
}
export function admitExports(names) {
  const present=new Set(names);
  for(const name of ['platformownedjournal_prepareFundedLeader','platformleadersettlement_open','platformleadersettlement_fixtureWowEvidence','platformleadersettlement_fixtureLtcEvidence','platformleadersettlement_previewExactFundingRetry','owned_leader_funded_peer_claim'])if(!present.has(name))throw Error('Closed funded fixture exports absent');
  for(const name of present)if(/spend_?key|secret_?share|recovery_?pair|raw_?share|private_?key/i.test(name))throw Error('Secret export refused');
}
/** Resolve only the settlement fixture's reviewed owner bindings before the closed fallback. */
export function nativeSettlementPrivateBindings(root) {
 return {name:'native-settlement-private-bindings',setup(builder){
  builder.onResolve({filter:/^@smirk\/internal\/protocol-bridge-host$/},()=>({path:join(root,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts')}));
  builder.onResolve({filter:/^@smirk\/internal\/protocol-owner$/},()=>({path:join(root,'packages/extension/src/popup/protocol-owner.tsx')}));
 }};
}
export function allowedRequest(value, origin) {
  try {const base=new URL(origin),url=new URL(value);return base.protocol==='http:'&&['127.0.0.1','[::1]'].includes(base.hostname)&&!base.username&&!base.password&&!base.search&&!base.hash&&
    url.origin===base.origin&&!url.username&&!url.password&&!url.search&&!url.hash&&['/','/fixture.js','/swap_core_bg.wasm','/smirk_wasm_bg.wasm','/fixture/control','/fixture/stats','/fixture/events','/fixture/last-ltc',
    '/api/v1/capabilities','/api/v1/wallet/utxo/utxos','/api/v1/wallet/utxo/balance','/api/v1/wallet/utxo/fee','/api/v1/wallet/utxo/ltc_evidence','/api/v1/wallet/utxo/broadcast',
    '/api/v1/wallet/lws/wow_watch','/api/v1/wallet/lws/wow_evidence','/api/v1/wallet/lws/random_outs','/api/v1/wallet/lws/submit_tx'].includes(url.pathname);
  }catch{return false;}
}
export async function main(args=process.argv.slice(2),env=process.env) {
const options=admit(args,env),root=canonicalRoot,q=options.out,pkg=options.pkg,walletPkg=options.walletPkg;
// The caller must provide a new leaf. No existing path is overwritten or removed.
await mkdir(q,{mode:0o700});
const writeReport=(path,bytes)=>writeFile(path,bytes,{flag:'wx',mode:0o600});
const require=createRequire(root+'/package.json');const {chromium,firefox}=require('@playwright/test'),{WebSocketServer}=require('ws'),{Transaction}=require('@scure/btc-signer');
const common=await import(pathToFileURL(root+'/packages/e2e/scripts/basicswap-protocol-owner.mjs'));
const {withProfile,bounded}=await import(pathToFileURL(root+'/packages/e2e/scripts/basicswap-protocol-storage.mjs'));
const hash=v=>createHash('sha256').update(v).digest('hex');
const admitted=await common.artifacts(pkg,walletPkg);
const exports=WebAssembly.Module.exports(await WebAssembly.compile(admitted.wasm)).map(v=>v.name);
admitExports(exports);
const ledger=join(root,'packages/core/src/payments/utxo-spend-ledger.ts');const ledgerSource=await readFile(ledger,'utf8');const activation=common.activateLedgerFixture(ledgerSource,ledger);
const driver=join(root,'packages/e2e/fixtures/native-settlement-wallet.ts');
const built=await nativeWalletBundle(root,{absWorkingDir:root,stdin:{contents:`import{run,reopen,currentPhase}from${JSON.stringify(driver)};const normalize=${common.boundedOwnerRefusal.toString()};let failure;const perform=async work=>{const start=performance.now();try{return await work();}catch(error){failure=normalize(error,performance.now()-start);if(error instanceof Error&&/^(msg4_not_submitted|msg5_not_submitted|msg4_physical_relay_missing|msg5_physical_relay_missing|refund_unknown_missing|refund_retry_not_submitted|cold_case_changed|unknown_exact_wire_missing|funding_post_duplicated|unknown_funding_acknowledged|control_missing|password_control_missing)$/.test(error.message))failure.cause=error.message;throw new Error('Closed settlement fixture refusal');}};globalThis.settlementFixture={run:input=>perform(()=>run(input)),reopen:input=>perform(()=>reopen(input)),phase:currentPhase,failure:()=>failure};`,loader:'ts',resolveDir:root},bundle:true,write:false,format:'esm',platform:'browser',metafile:true,
 jsx:'automatic',jsxImportSource:'preact',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"test"'},
 alias:{'@smirk/core/internal/wallet-authority':join(root,'packages/core/src/internal/wallet-authority.ts'),'@smirk/core':join(root,'packages/core/src/index.ts'),'@smirk/wasm':join(root,'packages/wasm/src/index.ts'),'@smirk/assets':join(root,'packages/assets/src/index.ts'),
 '@smirk/internal/protocol-bridge-host':join(root,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts'),'@smirk/internal/protocol-owner':join(root,'packages/extension/src/popup/protocol-owner.tsx')},
 plugins:[nativeSettlementPrivateBindings(root),{name:'exact-fundless-artifacts',setup(builder){
  builder.onLoad({filter:/utxo-spend-ledger\.ts$/},args=>{assert.equal(resolve(args.path),ledger);return{contents:activation.source,loader:'ts'};});
  builder.onResolve({filter:/^@smirk\/internal\/protocol-owner-wasm$/},()=>({path:'owner',namespace:'admitted'}));
  builder.onResolve({filter:/smirk_wasm\.js$/},args=>{assert.equal(resolve(args.importer),join(root,'packages/wasm/src/index.ts'));return{path:'wallet',namespace:'admitted'};});
  builder.onLoad({filter:/^(owner|wallet)$/,namespace:'admitted'},args=>({contents:args.path==='owner'?admitted.js:admitted.walletJs,loader:'js',resolveDir:args.path==='owner'?pkg:walletPkg}));
 }}]});
const source=[];for(const name of Object.keys(built.metafile.inputs)){if(name.startsWith('admitted:')||name.startsWith('<'))continue;const path=resolve(root,name);if(path.startsWith(root+'/packages/'))source.push({path,sha256:hash(await readFile(path))});}
for(const name of ['packages/e2e/fixtures/native-settlement-wallet.ts','packages/extension/src/popup/protocol-owner.tsx','packages/extension/src/popup/utxo-session-signing.ts',
 'packages/core/src/swaps/basicswap/protocol-bridge-host.ts','packages/core/src/swaps/basicswap/settlement-runtime.ts','packages/core/src/swaps/basicswap/settlement-store.ts','packages/core/src/swaps/basicswap/settlement-transport.ts',
 'packages/core/src/keystore.ts','packages/core/src/payments/utxo-spend-ledger.ts','packages/core/src/api/client.ts','packages/core/src/chain/registry.ts','packages/wasm/src/index.ts'])if(!source.some(row=>row.path===join(root,name)))throw Error('Actual source closure is incomplete');
await writeReport(q+'/inputs.json',JSON.stringify({artifacts:admitted.manifest,source,bundleSha256:hash(built.outputFiles[0].contents),activation:activation.provenance},null,2)+'\n');
await writeReport(q+'/bundle.js',built.outputFiles[0].contents);
let state;const reset=()=>{state={fundingUnknown:false,refundUnknown:false,fundingPosts:0,refundPosts:0,watchPosts:0,wowPosts:0,capabilitiesReads:0,ltcReads:0,relayConnections:0,events:[],headers:new Map(),wireDigests:[],fundingWire:undefined,ltc:undefined};};reset();
const send=(res,status,value)=>{const bytes=typeof value==='string'?value:JSON.stringify(value);res.writeHead(status,{'Content-Type':typeof value==='string'?'text/plain':'application/json','Cache-Control':'no-store'});res.end(bytes);};
const server=createServer(async(req,res)=>{try{
 const path=req.url;
 if(req.method==='GET'&&path==='/'){res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':`default-src 'none';script-src 'self' 'wasm-unsafe-eval';style-src 'unsafe-inline';connect-src 'self' ws://127.0.0.1:${server.address().port}`});res.end('<script type="module" src="/fixture.js"></script>');return;}
 if(req.method==='GET'&&path==='/fixture.js'){res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'});res.end(built.outputFiles[0].contents);return;}
 if(req.method==='GET'&&['/swap_core_bg.wasm','/smirk_wasm_bg.wasm'].includes(path)){res.writeHead(200,{'Content-Type':'application/wasm','Cache-Control':'no-store'});res.end(path.startsWith('/swap_')?admitted.wasm:admitted.walletWasm);return;}
 if(req.method==='GET'&&path==='/api/v1/capabilities'){state.capabilitiesReads++;const features={native_ltc_evidence:true,native_wow_evidence:true};if(state.capabilityMode==='watch-missing-ltc')delete features.native_ltc_evidence;if(state.capabilityMode==='watch-false-wow')features.native_wow_evidence=false;send(res,200,{features});return;}
 if(req.method==='GET'&&path==='/fixture/last-ltc'){send(res,200,{wire:state.lastLtc});return;}
 if(req.method==='GET'&&path==='/fixture/events'){send(res,200,state.events);return;}
 if(req.method==='GET'&&path==='/fixture/stats'){send(res,200,{fundingPosts:state.fundingPosts,refundPosts:state.refundPosts,watchPosts:state.watchPosts,capabilitiesReads:state.capabilitiesReads,ltcReads:state.ltcReads,relayConnections:state.relayConnections,eventsCount:state.events.length,wireDigests:state.wireDigests});return;}
 if(req.method!=='POST'){send(res,404,{});return;}
 const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>8*1024*1024){req.destroy();return;}chunks.push(chunk);}const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 if(path==='/fixture/control'){for(const key of Object.keys(body))if(!['fundingUnknown','refundUnknown','ltc','capabilityMode','ltcUnavailable','wow','wowUnknown'].includes(key))throw Error('Unknown fixture control');Object.assign(state,body);if(body.ltc){const source=body.ltc;const put=(height,hex)=>{assert.match(height,/^(0|[1-9][0-9]*)$/);assert.match(hex,/^[0-9a-f]{160}$/);state.headers.set(height,hex);};for(const row of source.tip.headers)put(row.height,row.hex);if(source.prior_anchor)put(source.prior_anchor.height,source.prior_anchor.hex);for(const role of ['lock','refund','claim'])if(source[role]?.inclusion){put(source[role].inclusion.height,source[role].inclusion.header);for(const row of source[role].birth_previous_headers)put(row.height,row.hex);}}send(res,200,{ok:true});return;}
 if(path==='/api/v1/wallet/utxo/utxos'){assert.equal(body.asset,'ltc');send(res,200,{asset:'ltc',address:body.address,utxos:[{txid:hash('synthetic-selected-funding-input'),vout:300,value:200000,height:1}]});return;}
 if(path==='/api/v1/wallet/utxo/balance'){send(res,200,{asset:'ltc',address:body.address,confirmed:200000,unconfirmed:0});return;}
 if(path==='/api/v1/wallet/utxo/fee'){send(res,200,{asset:'ltc',sat_per_vb:1});return;}
 if(path==='/api/v1/wallet/lws/wow_watch'){
  state.watchPosts++;assert.equal(typeof body.joint_view_key,'string');assert.match(body.joint_view_key,/^[0-9a-f]{64}$/);
  send(res,200,{preparation_digest:body.preparation_digest,address:body.address,restore_origin:body.restore_origin,start_height:body.restore_origin,scanned_height:body.restore_origin+1,tip_height:body.restore_origin+2,tip_hash:hash('synthetic-watch-tip')});return;
 }
 if(path==='/api/v1/wallet/utxo/ltc_evidence'){state.ltcReads++;if(state.ltcUnavailable){send(res,404,{error:'Synthetic unavailable LTC source'});return;}if(!state.ltc){send(res,503,{error:'Synthetic selected source not installed'});return;}const selected=structuredClone(state.ltc);if(body.prior_tip_height!==undefined){const hex=state.headers.get(body.prior_tip_height);if(!hex){send(res,503,{error:'Synthetic retained header unavailable'});return;}const digest=createHash('sha256').update(createHash('sha256').update(Buffer.from(hex,'hex')).digest()).digest().reverse().toString('hex');assert.equal(digest,body.prior_tip_hash);selected.prior_anchor={height:body.prior_tip_height,hash:digest,hex};}else selected.prior_anchor=null;send(res,200,selected);return;}
 if(path==='/api/v1/wallet/lws/wow_evidence'){if(!state.wow||body.transaction!==state.wow.transaction){send(res,503,{error:'Synthetic WOW source unavailable'});return;}if(body.prior_tip_height!==undefined&&!state.wow.blocks.some(b=>b.height===body.prior_tip_height)){send(res,503,{error:'Synthetic prior anchor unavailable'});return;}if(body.ring_indices?.length)assert.deepEqual(body.ring_indices,state.wow.ring.map(r=>r.global_index));send(res,200,state.wow);return;}
 if(path==='/api/v1/wallet/lws/random_outs'){assert.equal(body.asset,'wow');assert.equal(body.count,21);assert.deepEqual(body.amounts,['0']);assert.ok(state.wow?.ring?.length===22);const outputs=state.wow.ring.filter(r=>r.transaction!==state.wow.transaction).map(r=>({global_index:r.global_index,public_key:r.key,rct:r.commitment}));assert.equal(outputs.length,21);send(res,200,{asset:'wow',amount_outs:[{amount:'0',outputs}]});return;}
 if(path==='/api/v1/wallet/lws/submit_tx'){assert.equal(body.asset,'wow');assert.match(body.tx_hex,/^[0-9a-f]+$/);state.wowPosts++;state.wireDigests.push(hash(Buffer.from(body.tx_hex,'hex')));send(res,state.wowUnknown?503:200,state.wowUnknown?{error:'Synthetic ambiguous WOW submission'}:{ok:true});return;}
 if(path==='/api/v1/wallet/utxo/broadcast'){
  assert.equal(body.asset,'ltc');assert.match(body.tx_hex,/^[0-9a-f]+$/);assert.ok(body.tx_hex.length<=200000);
  state.lastLtc=body.tx_hex;const txid=Transaction.fromRaw(Buffer.from(body.tx_hex,'hex')).id;state.wireDigests.push(hash(Buffer.from(body.tx_hex,'hex')));
  if(!state.fundingWire||state.fundingWire===body.tx_hex){state.fundingWire=body.tx_hex;state.fundingPosts++;send(res,state.fundingUnknown?503:200,state.fundingUnknown?{error:'Synthetic ambiguous funding'}:{txid});}
  else{state.refundPosts++;send(res,state.refundUnknown?503:200,state.refundUnknown?{error:'Synthetic ambiguous refund'}:{txid});}return;
 }
 send(res,404,{error:'Unadmitted fixture route'});
 }catch{send(res,400,{error:'Closed fixture request refused'});}});
const ws=new WebSocketServer({server,path:'/relay',maxPayload:72*1024+256});
ws.on('connection',socket=>{state.relayConnections++;socket.on('message',data=>{try{const frame=JSON.parse(data.toString());if(frame[0]!=='EVENT'||frame[1]?.kind!==4859||!frame[1]?.tags?.some(t=>t[0]==='t'&&t[1]==='bsx')){socket.close();return;}const wire=data.toString();assert.ok(wire.startsWith('[\"EVENT\",')&&wire.endsWith(']'));state.events.push(wire.slice(9,-1));socket.send(JSON.stringify(['OK',frame[1].id,true,'']));}catch{socket.close();}});});
await bounded(new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)),'loopback listen');const origin=`http://127.0.0.1:${server.address().port}`,relay=`ws://127.0.0.1:${server.address().port}/relay`;
const results=[];
try{
 for(const mode of CASES){
  reset();let password=randomBytes(32).toString('hex'),activePage,closedResult;let blocked=0;const started=performance.now();
  try{
   const result=await withProfile(options.browser==='chromium'?chromium:firefox,async(context,restart)=>{
    let pageError='none';try{
    const pageAt=async ctx=>{if(typeof ctx.routeWebSocket!=='function')throw Error('WebSocket interception unavailable');await ctx.routeWebSocket('**/*',route=>{if(route.url()===relay){route.connectToServer();return;}blocked++;route.close();});await ctx.route('**/*',route=>{if(allowedRequest(route.request().url(),origin))return route.continue();blocked++;return route.abort();});const page=await ctx.newPage();activePage=page;page.on('pageerror',error=>{const m=error.message;pageError=/before initialization/.test(m)?'module_initialization_cycle':/chrome/.test(m)?'chrome_unavailable':/undefined|Cannot read properties/.test(m)?'undefined_member':/export/.test(m)?'module_export':error.name==='TypeError'?'TypeError':error.name==='ReferenceError'?'ReferenceError':'script_error';});await page.goto(origin);await page.bringToFront();await page.waitForFunction(()=>!!globalThis.settlementFixture);return page;};
    let page=await pageAt(context);const browser=await page.evaluate(()=>navigator.userAgent);
    const expected=await bounded(page.evaluate(input=>settlementFixture.run(input),{password,mode,relay}),'genuine funded create',180000);
    assert.equal(expected.schema,1);assert.match(expected.id,/^[0-9a-f]{64}$/);assert.equal(expected.mode,mode);
    let reopened=[];if(!mode.startsWith('watch-')&&mode!=='late-acquisition'&&mode!=='late-wrapper-expiry'){page=await pageAt(await restart());reopened=await bounded(page.evaluate(input=>settlementFixture.reopen(input),{password,expected,relay}),'genuine cold settlement reopen',90000);}
    assert.equal(blocked,0);return{ok:true,mode,platform:process.platform,engine:'headless ephemeral '+options.browser,node:process.version,browser,actualWalletKeystore:true,actualChromeLocalStorage:true,actualIndexedDB:true,actualNativeReadyCapsule:true,actualRootController:true,loopbackOnly:true,blocked,properties:[...expected.properties,...reopened],fundingPosts:state.fundingPosts,refundPosts:state.refundPosts,wowPosts:state.wowPosts,elapsedMonotonicMs:Math.floor(performance.now()-started)};
    }catch{let phase='before_fixture',failure;try{const value=await bounded(activePage.evaluate(()=>({phase:globalThis.settlementFixture?.phase()??'before_fixture',failure:globalThis.settlementFixture?.failure()})),'closed phase',1000);phase=value.phase;failure=value.failure;}catch{}return {ok:false,mode,phase,pageError,failure,blocked,fundingPosts:state.fundingPosts,refundPosts:state.refundPosts,watchPosts:state.watchPosts,relayConnections:state.relayConnections,eventsCount:state.events.length,elapsedMonotonicMs:Math.floor(performance.now()-started)};}
   });closedResult=result;results.push(result);await writeReport(q+'/'+mode+'.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));if(!result.ok){await writeReport(q+'/closed-failure.json',JSON.stringify(result,null,2)+'\n');throw Error('closed browser refusal');}
  }catch{let phase='unknown';try{phase=await bounded(activePage.evaluate(()=>settlementFixture.phase()),'closed failure phase',1000);}catch{}const result=closedResult??{ok:false,mode,phase:typeof phase==='string'&&phase.length<=64?phase:'unknown',blocked,elapsedMonotonicMs:Math.floor(performance.now()-started)};if(!closedResult){results.push(result);await writeReport(q+'/'+mode+'.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));}throw Error('Genuine browser qualification refused');}
  finally{password='';}
 }
 for(const row of source)assert.equal(hash(await readFile(row.path)),row.sha256,'Source changed during qualification');assert.deepEqual((await common.artifacts(pkg,walletPkg)).manifest,admitted.manifest);
 await writeReport(q+'/results.json',JSON.stringify({ok:true,sourceBeforeAfterMatch:true,results,limits:['Fundless synthetic selected-node chain sources only','Headless source fixture only; packaged/signed/mainnet outcomes are not qualified','No activation or publication']},null,2)+'\n');
}finally{for(const client of ws.clients)client.terminate();await bounded(new Promise(resolve=>ws.close(resolve)),'relay cleanup',5000);server.closeAllConnections();await bounded(new Promise(resolve=>server.close(resolve)),'HTTP cleanup',5000);}

}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
