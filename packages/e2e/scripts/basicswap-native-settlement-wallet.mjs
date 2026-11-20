import {assertSyntheticLiteralInitializer} from './synthetic-literal-data.mjs';
import {closedForwardReverseModule} from './basicswap-owned-peer-worker.mjs';
import {projectOrdinaryLeaderInitializers} from './basicswap-ordinary-leader-projection.mjs';
import { nativeWalletBundle } from './basicswap-browser-builders.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir, chmod, lstat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, join, dirname, isAbsolute } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
const canonicalRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
export const CASES = Object.freeze(['ready-only','funding-unknown','complete-sweep','watch-missing-ltc','watch-false-wow','watch-ltc-404','late-funding-headers','late-funding-body','late-acquisition','late-wrapper-expiry','stale-preflight-funding']);
/** Restrict this fundless fixture only; ordinary application admissions remain unchanged. */
export function projectSettlementClosedLeader(source,path){
 const ts=createRequire(import.meta.url)('typescript'),tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),names=['reviewedOrdinaryLeaderAdmission','reviewedHistoricalLeaderSupport'],found=new Map();
 const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&names.includes(node.name.text)){assert.ok(!found.has(node.name.text),'Duplicate ordinary leader admission');found.set(node.name.text,node.initializer);}ts.forEachChild(node,visit);};visit(tree);
 for(const name of names){const value=found.get(name);assert.ok(value&&(value.kind===ts.SyntaxKind.NullKeyword||ts.isObjectLiteralExpression(value)),'Ordinary leader admission must be literal data');}
 return projectOrdinaryLeaderInitializers(source,path,{reviewedOrdinaryLeaderAdmission:null,reviewedHistoricalLeaderSupport:null});
}

/** Restrict only the synthetic LTC installer to its branded one-use path. */
export function projectSettlementClosedLtcInstallation(source,path){
 const ts=createRequire(import.meta.url)('typescript'),tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),found=[];
 const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='LTC_SPEND_LEDGER_INSTALLATION_ENABLED')found.push(node.initializer);ts.forEachChild(node,visit);};visit(tree);
 assert.equal(found.length,1,'One LTC installer selector is required');assertSyntheticLiteralInitializer(ts,tree,found[0]);
 const start=found[0].getStart(tree),end=found[0].end,projected=source.slice(0,start)+'false'+source.slice(end),hash=value=>createHash('sha256').update(value).digest('hex');
 return {source:projected,originalSha256:hash(source),projectedSha256:hash(projected)};
}
const qualificationServers=new WeakSet();
/** The OS allocates the port while the actual loopback listener retains it. */
export async function listenSettlementLoopback(server){
 assert.equal(server.listening,false);
 await new Promise((resolve,reject)=>{const failed=error=>{server.off('listening',listening);reject(error);};const listening=()=>{server.off('error',failed);resolve();};server.once('error',failed);server.once('listening',listening);server.listen(0,'127.0.0.1');});
 qualificationServers.add(server);return settlementQualificationOrigin(server);
}
export function settlementQualificationOrigin(server){
 assert.ok(qualificationServers.has(server)&&server.listening);const address=server.address();assert.equal(address?.address,'127.0.0.1');assert.ok(Number.isInteger(address.port)&&address.port>0&&address.port<=65535);return 'http://127.0.0.1:'+address.port;
}
export function boundedFundedPreparationDiagnostic(value){
 return ['unknown','clock-read','wall-value','wall-rollback','monotonic-value','monotonic-rollback','owner-monotonic-expired','owner-wall-expired','wallet-expired','stage-wall-expired','stage-monotonic-expired','stage-timer-fired','owner-timer-fired','wallet-signal','controller-aborted','wallet-generation','wallet-identity','wallet-check','backend','foreground'].includes(value)?value:'unknown';
}
export function publicSettlementTiming(text){
 if(typeof text!=='string'||!text.startsWith('smirk-settlement-timing:')||text.length>256)return;
 try{const value=JSON.parse(text.slice('smirk-settlement-timing:'.length));if(!value||Object.keys(value).sort().join(',')!=='edge,monotonicMs,operation'||!['artifact-initialization','synthetic-wallet-create','wallet-session-signing','native-ready-protocol','wallet-password-verify','native-connect','native-bid','native-public-inspection','native-leader-prepare','native-leader-materialize','native-ready-prepare','settlement-store-enroll','native-capsule-prepare'].includes(value.operation)||!['begin','end'].includes(value.edge)||!Number.isSafeInteger(value.monotonicMs)||value.monotonicMs<0)return;
 return {operation:value.operation,edge:value.edge,monotonicMs:value.monotonicMs};}catch{return;}
}
export function remainingCaseTime(deadline,now=performance.now()){const remaining=deadline-now;if(!Number.isFinite(remaining)||remaining<=0)throw Error('Settlement case deadline exceeded');return remaining;}
/**
 * How long the harness observes one case. This bounds observation only; product, wire and funding
 * deadlines are unchanged. stale-preflight-funding sleeps 31 seconds by design, and on a contended
 * shared runner (run 19270) that case needed about 184 seconds, overrunning the former 180-second
 * window. 300 seconds leaves margin while a genuine hang still reports within five minutes.
 */
export const SETTLEMENT_CASE_OBSERVATION_MS=300000;
const settlementCaseTimeouts=new WeakMap();
/** Observe one original absolute case deadline. Expiry does not retire browser work. */
export async function settlementCaseDeadline(work,deadline){
 const remaining=remainingCaseTime(deadline);let timer;
 try{return await Promise.race([work,new Promise((_,reject)=>{
  timer=setTimeout(()=>{const error=Error('Settlement case observation deadline exceeded.');
   settlementCaseTimeouts.set(error,Object.freeze({kind:'settlement-case-deadline',remainingMs:remaining,workRetired:false}));reject(error);},remaining);
 })]);}finally{clearTimeout(timer);}
}
export function settlementFailureProjection(error,ownerProjection){return settlementCaseTimeouts.get(error)??ownerProjection(error);}
export function admit(args, env=process.env) {
  const diagnosticReadyOnly=args.length===13&&args[12]==='--diagnostic-ready-only';
  if(diagnosticReadyOnly)args=args.slice(0,12);
  if(args.length!==12||args[8]!=='--admission'||args[10]!=='--expect-admission'||!/^[0-9a-f]{64}$/.test(args[11])||args[0]!=='--pkg'||args[2]!=='--wallet-pkg'||args[4]!=='--out'||args[6]!=='--browser'||!['chromium','firefox'].includes(args[7]))throw Error('Exact package, wallet package, new output directory and browser required');
  for(const value of [args[1],args[3],args[5],args[9]])if(typeof value!=='string'||value.includes('\0')||value.length>4096||!isAbsolute(value)||resolve(value)!==value)throw Error('Normalized absolute paths required');
  if(args[1]===args[3]||[args[1],args[3]].includes(args[5]))throw Error('Separate artifact and output paths required');
  for(const name of ['PWDEBUG','DEBUG','NODE_OPTIONS','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH'])if(env[name])throw Error('Execution override refused');
  return Object.freeze({pkg:args[1],walletPkg:args[3],out:args[5],browser:args[7],admission:args[9],admissionSha:args[11],...(diagnosticReadyOnly?{diagnosticReadyOnly:true}:{})});
}
/** Replace only this named default-closed qualification initializer in the disposable bundle. */
const historicalQualificationBindings=new WeakMap();
export function activateSettlementQualification(source,configuration,server,historicalToken){
 assert.equal(configuration.purpose,'synthetic-native-settlement-wallet');assert.equal(configuration.origin,settlementQualificationOrigin(server));assert.equal(configuration.schema,1);
 const baseKeys=['schema','purpose','origin','clientSourceCommit40','nativeSourceDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'];
 if(Object.hasOwn(configuration,'nativeBuildSourceCommit40')){baseKeys.push('nativeBuildSourceCommit40');assert.match(configuration.nativeBuildSourceCommit40,/^[0-9a-f]{40}$/);}
 assert.deepEqual(Object.keys(configuration).sort(),baseKeys.sort());
 assert.match(configuration.clientSourceCommit40,/^[0-9a-f]{40}$/);for(const key of ['nativeSourceDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'])assert.match(configuration[key],/^[0-9a-f]{64}$/);
 let selected=configuration;
 if(historicalToken!==undefined){
  const binding=historicalQualificationBindings.get(historicalToken);assert.ok(binding&&binding.server===server&&binding.configuration===configuration,'Historical qualification token is not owned');
  historicalQualificationBindings.delete(historicalToken);
  assert.match(configuration.nativeBuildSourceCommit40,/^[0-9a-f]{40}$/);
  for(const key of ['id','session32','graphDigest32'])assert.match(binding.original[key],/^[0-9a-f]{64}$/);
  selected={...configuration,historicalId32:binding.original.id,historicalSession32:binding.original.session32,historicalGraphDigest32:binding.original.graphDigest32};
 }
 const require=createRequire(import.meta.url),ts=require('typescript'),tree=ts.createSourceFile('qualification.ts',source,ts.ScriptTarget.Latest,true),nodes=[];
 const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='nativeLeaderFundingQualification')nodes.push(node.initializer);ts.forEachChild(node,visit)};visit(tree);assert.equal(nodes.length,1);const node=nodes[0];assert.equal(node.kind,ts.SyntaxKind.NullKeyword);
 const start=node.getStart(tree),end=node.end,replacement='Object.freeze('+JSON.stringify(selected)+')',projected=source.slice(0,start)+replacement+source.slice(end),hash=value=>createHash('sha256').update(value).digest('hex');
 return {source:projected,provenance:{syntheticOnly:true,sourceSha256:hash(source),projectedSha256:hash(projected),configuration:selected,initializer:{start,end}}};
}
/** Real browser download and exact saved-file reopen; no plaintext or injected readback. */
async function settlementSavedFileInteraction(page,context,directory,progress,deadline,origin){
 const note=phase=>progress(phase);assert.equal(page.context(),context);assert.equal(page.url(),origin+'/');
 // Preparation and the file waiter share the same original case deadline.
 note('await-save');await page.getByTestId('settlement-file-save').waitFor({timeout:remainingCaseTime(deadline)});
 const downloaded=page.waitForEvent('download');await page.getByTestId('settlement-file-save').click();const download=await downloaded;
 assert.equal(download.page(),page);assert.equal(await download.failure(),null);const file=join(directory,'recovery.smkr');await writeFile(file,Buffer.alloc(0),{flag:'wx',mode:0o600});await download.saveAs(file);
 const saved=await lstat(file);assert.ok(saved.isFile()&&!saved.isSymbolicLink()&&saved.nlink===1);await chmod(file,0o600);
 const bytes=await readFile(file);assert.ok(bytes.length>0&&bytes.length<=32*1024*1024);const digest=createHash('sha256').update(bytes).digest('hex');bytes.fill(0);
 note('await-chooser');const chosen=page.waitForEvent('filechooser');await page.getByTestId('settlement-file-reopen').click();const chooser=await chosen;assert.equal(chooser.page(),page);assert.equal(chooser.isMultiple(),false);
 note('set-file');await chooser.setFiles(file);note('await-verify');await page.getByTestId('settlement-file-verify').waitFor();await page.bringToFront();await page.getByTestId('settlement-file-verify').click();
 const info=await lstat(file);assert.ok(info.isFile()&&!info.isSymbolicLink()&&info.nlink===1);assert.equal(info.dev,saved.dev);assert.equal(info.ino,saved.ino);assert.equal(info.mode&0o777,0o600);const reopened=await readFile(file);assert.equal(createHash('sha256').update(reopened).digest('hex'),digest);reopened.fill(0);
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
  builder.onResolve({filter:/^@smirk\/internal\/protocol-reverse-owner$/},()=>({path:'closed-reverse-owner',namespace:'settlement-private-bindings'}));
  builder.onLoad({filter:/^closed-reverse-owner$/,namespace:'settlement-private-bindings'},()=>({contents:closedForwardReverseModule(),loader:'js'}));
 }};
}
export function allowedRequest(value, origin) {
  try {const base=new URL(origin),url=new URL(value);return base.protocol==='http:'&&['127.0.0.1','[::1]'].includes(base.hostname)&&!base.username&&!base.password&&!base.search&&!base.hash&&
    url.origin===base.origin&&!url.username&&!url.password&&!url.search&&!url.hash&&['/','/fixture.js','/swap_core_bg.wasm','/smirk_wasm_bg.wasm','/fixture/control','/fixture/stats','/fixture/events','/fixture/last-ltc','/fixture/last-wow',
    '/api/v1/capabilities','/api/v1/wallet/utxo/utxos','/api/v1/wallet/utxo/balance','/api/v1/wallet/utxo/fee','/api/v1/wallet/utxo/ltc_evidence','/api/v1/wallet/utxo/broadcast',
    '/api/v1/wallet/lws/wow_watch','/api/v1/wallet/lws/wow_evidence','/api/v1/wallet/lws/random_outs','/api/v1/wallet/lws/submit_tx'].includes(url.pathname);
  }catch{return false;}
}
export async function main(args=process.argv.slice(2),env=process.env) {
const options=admit(args,env),root=canonicalRoot,q=options.out,pkg=options.pkg,walletPkg=options.walletPkg;
// The caller must provide a new leaf. No existing path is overwritten or removed.
await mkdir(q,{mode:0o700});
const writeReport=(path,bytes)=>writeFile(path,bytes,{flag:'wx',mode:0o600});
const {withProfile,bounded}=await import(pathToFileURL(root+'/packages/e2e/scripts/basicswap-protocol-storage.mjs'));
const server=createServer(),origin=await listenSettlementLoopback(server),relay=origin.replace('http:','ws:')+'/relay';
try{
const require=createRequire(root+'/package.json');const {chromium,firefox}=require('@playwright/test'),{WebSocketServer}=require('ws'),{Transaction}=require('@scure/btc-signer');
const common=await import(pathToFileURL(root+'/packages/e2e/scripts/basicswap-protocol-owner.mjs'));
const hash=v=>createHash('sha256').update(v).digest('hex');
const admitted=await common.artifacts(pkg,walletPkg);
const {tsImport}=require('tsx/esm/api');const {readNativeProductAdmission}=await tsImport(pathToFileURL(join(root,'packages/extension/native-swap-product-plugin.ts')).href,import.meta.url);
const native=readNativeProductAdmission(options.admission,options.admissionSha);
const qualification=JSON.parse(await readFile(JSON.parse(await readFile(options.admission,'utf8')).qualification.path,'utf8'));
const fixtureRow=qualification.artifacts?.find(row=>row.mode==='fixture');
for(const [name,bytes]of [['swap_core.js',admitted.js],['swap_core_bg.wasm',admitted.wasm]])assert.ok(fixtureRow?.files?.some(row=>row.path===join(pkg,name)&&row.sha256===hash(bytes)&&row.bytes===bytes.length),'Fixture must belong to admitted native build');
const clientSourceCommit40=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',timeout:5000}).trim();assert.match(clientSourceCommit40,/^[0-9a-f]{40}$/);
const configuration={schema:1,purpose:'synthetic-native-settlement-wallet',origin,clientSourceCommit40,nativeBuildSourceCommit40:native.metadata.buildSourceCommit,nativeSourceDigest32:native.metadata.sourceManifestSha256,productWasmDigest32:native.metadata.wasmSha256,productGlueDigest32:native.metadata.moduleSha256,walletWasmDigest32:hash(admitted.walletWasm)};
const qualificationPath=join(root,'packages/core/src/internal/native-leader-funding-qualification.ts'),qualificationSource=await readFile(qualificationPath,'utf8');
const activation=activateSettlementQualification(qualificationSource,configuration,server);
const exports=WebAssembly.Module.exports(await WebAssembly.compile(admitted.wasm)).map(v=>v.name);
admitExports(exports);

const driver=join(root,'packages/e2e/fixtures/native-settlement-wallet.ts');
let fixtureProjection,ltcProjection;
const buildFixture=async activation=>{
fixtureProjection=undefined;ltcProjection=undefined;
const candidate=await nativeWalletBundle(root,{absWorkingDir:root,stdin:{contents:`import{run,reopen,verifySubmittedContinuation,currentPhase,currentFundedPreparationDiagnostic}from${JSON.stringify(driver)};const normalize=${common.boundedOwnerRefusal.toString()},stageDiagnostic=${boundedFundedPreparationDiagnostic.toString()};let failure;const perform=async work=>{const start=performance.now();try{return await work();}catch(error){failure=normalize(error,performance.now()-start);failure.fundedPreparation=stageDiagnostic(currentFundedPreparationDiagnostic(error));if(error instanceof Error&&/^(msg4_not_submitted|msg5_not_submitted|msg4_physical_relay_missing|msg5_physical_relay_missing|refund_unknown_missing|refund_retry_not_submitted|cold_case_changed|unknown_exact_wire_missing|funding_post_duplicated|unknown_funding_acknowledged|control_missing|password_control_missing|cold_funded_[a-z_]+)$/.test(error.message))failure.cause=error.message;throw new Error('Closed settlement fixture refusal');}};globalThis.settlementFixture={run:input=>perform(()=>run(input)),reopen:input=>perform(()=>reopen(input)),verifySubmittedContinuation:input=>perform(()=>verifySubmittedContinuation(input)),phase:currentPhase,failure:()=>failure};`,loader:'ts',resolveDir:root},bundle:true,write:false,format:'esm',platform:'browser',metafile:true,
 jsx:'automatic',jsxImportSource:'preact',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"test"','import.meta.__SMIRK_FIRST_NATIVE_LEADER_CLIENT_SOURCE_COMMIT40__':JSON.stringify(clientSourceCommit40),'import.meta.__SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__':JSON.stringify({surface:'browser',sourceCommit40:native.metadata.buildSourceCommit,nativeInputsDigest32:native.metadata.sourceManifestSha256,productWasmDigest32:native.metadata.wasmSha256,productGlueDigest32:native.metadata.moduleSha256})},
 alias:{'@smirk/core/internal/wallet-authority':join(root,'packages/core/src/internal/wallet-authority.ts'),'@smirk/core':join(root,'packages/core/src/index.ts'),'@smirk/wasm':join(root,'packages/wasm/src/index.ts'),'@smirk/assets':join(root,'packages/assets/src/index.ts'),
 '@smirk/internal/protocol-bridge-host':join(root,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts'),'@smirk/internal/protocol-owner':join(root,'packages/extension/src/popup/protocol-owner.tsx')},
 plugins:[nativeSettlementPrivateBindings(root),{name:'exact-fundless-artifacts',setup(builder){
  builder.onResolve({filter:/core\/dist\/.+\.js$/},args=>{const path=resolve(dirname(args.importer),args.path);assert.ok(path.startsWith(join(root,'packages/core/dist/')));return {path:path.replace('/core/dist/','/core/src/').replace(/\.js$/,'.ts')};});
  builder.onLoad({filter:/core\/src\/internal\/native-ordinary-leader-admission\.ts$/},async args=>{assert.equal(args.path,join(root,'packages/core/src/internal/native-ordinary-leader-admission.ts'));assert.equal(fixtureProjection,undefined);const source=await readFile(args.path,'utf8');fixtureProjection=projectSettlementClosedLeader(source,args.path);return {contents:fixtureProjection.source,loader:'ts',resolveDir:dirname(args.path)};});
  builder.onLoad({filter:/core\/src\/payments\/utxo-spend-ledger\.ts$/},async args=>{assert.equal(args.path,join(root,'packages/core/src/payments/utxo-spend-ledger.ts'));assert.equal(ltcProjection,undefined);const source=await readFile(args.path,'utf8');ltcProjection=projectSettlementClosedLtcInstallation(source,args.path);return {contents:ltcProjection.source,loader:'ts',resolveDir:dirname(args.path)};});
  builder.onLoad({filter:/native-leader-funding-qualification\.ts$/},args=>{assert.equal(args.path,qualificationPath);return {contents:activation.source,loader:'ts'};});
  builder.onResolve({filter:/^@smirk\/internal\/native-swap-product-config$/},()=>({path:'configuration',namespace:'admitted'}));
  builder.onLoad({filter:/^configuration$/,namespace:'admitted'},()=>({contents:'export const configuration=Object.freeze('+JSON.stringify({enabled:true,clientSourceCommit40,metadata:native.metadata,wasmUrl:'/swap_core_bg.wasm'})+');',loader:'js'}));
  builder.onResolve({filter:/^@smirk\/internal\/protocol-owner-wasm$/},()=>({path:'owner',namespace:'admitted'}));
  builder.onResolve({filter:/smirk_wasm\.js$/},args=>{assert.equal(resolve(args.importer),join(root,'packages/wasm/src/index.ts'));return{path:'wallet',namespace:'admitted'};});
  builder.onLoad({filter:/^(owner|wallet)$/,namespace:'admitted'},args=>({contents:args.path==='owner'?admitted.js:admitted.walletJs,loader:'js',resolveDir:args.path==='owner'?pkg:walletPkg}));
 }}]});
assert.ok(fixtureProjection&&ltcProjection,'Synthetic fixture projections missing');
assert.ok(!Object.keys(candidate.metafile.inputs).some(path=>path.includes('/core/dist/')),'Duplicate Core cohort refused');
return candidate;
};
const originalBuilt=await buildFixture(activation);let built=originalBuilt;
const source=[];for(const name of Object.keys(built.metafile.inputs)){if(name.startsWith('admitted:')||name.startsWith('<'))continue;const path=resolve(root,name);if(path.startsWith(root+'/packages/'))source.push({path,sha256:hash(await readFile(path))});}
for(const name of ['basicswap-native-settlement-wallet.mjs','basicswap-protocol-owner.mjs','basicswap-runner-diagnostics.mjs','basicswap-owned-peer-worker.mjs','basicswap-continuation-peer-worker.mjs','basicswap-ordinary-leader-projection.mjs','synthetic-literal-data.mjs']){const path=join(root,'packages/e2e/scripts',name);source.push({path,sha256:hash(await readFile(path))});}
for(const name of ['packages/e2e/fixtures/native-settlement-wallet.ts','packages/extension/src/popup/protocol-owner.tsx','packages/extension/src/popup/utxo-session-signing.ts',
 'packages/core/src/swaps/basicswap/protocol-bridge-host.ts','packages/core/src/swaps/basicswap/settlement-runtime.ts','packages/core/src/swaps/basicswap/settlement-store.ts','packages/core/src/swaps/basicswap/settlement-transport.ts',
 'packages/core/src/keystore.ts','packages/core/src/payments/utxo-spend-ledger.ts','packages/core/src/api/client.ts','packages/core/src/chain/registry.ts','packages/wasm/src/index.ts'])if(!source.some(row=>row.path===join(root,name)))throw Error('Actual source closure is incomplete');
await writeReport(q+'/inputs.json',JSON.stringify({artifacts:admitted.manifest,source,bundleSha256:hash(built.outputFiles[0].contents),activation:activation.provenance,fixtureProjections:[{names:['reviewedOrdinaryLeaderAdmission','reviewedHistoricalLeaderSupport'],value:null,originalSha256:fixtureProjection.originalSha256,projectedSha256:fixtureProjection.projectedSha256},{names:['LTC_SPEND_LEDGER_INSTALLATION_ENABLED'],value:false,originalSha256:ltcProjection.originalSha256,projectedSha256:ltcProjection.projectedSha256}]},null,2)+'\n');
await writeReport(q+'/bundle.js',built.outputFiles[0].contents);
let state;const reset=()=>{state={fundingUnknown:false,refundUnknown:false,fundingPosts:0,refundPosts:0,watchPosts:0,wowPosts:0,wowReads:0,ringReads:0,capabilitiesReads:0,ltcReads:0,relayConnections:0,events:[],headers:new Map(),wireDigests:[],fundingWire:undefined,ltc:undefined};};reset();
const send=(res,status,value)=>{const bytes=typeof value==='string'?value:JSON.stringify(value);res.writeHead(status,{'Content-Type':typeof value==='string'?'text/plain':'application/json','Cache-Control':'no-store'});res.end(bytes);};
server.on('request',async(req,res)=>{try{
 const path=req.url;
 if(req.method==='GET'&&path==='/'){res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':`default-src 'none';script-src 'self' 'wasm-unsafe-eval';style-src 'unsafe-inline';connect-src 'self' ws://127.0.0.1:${server.address().port}`});res.end('<script type="module" src="/fixture.js"></script>');return;}
 if(req.method==='GET'&&path==='/fixture.js'){res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'});res.end(built.outputFiles[0].contents);return;}
 if(req.method==='GET'&&['/swap_core_bg.wasm','/smirk_wasm_bg.wasm'].includes(path)){res.writeHead(200,{'Content-Type':'application/wasm','Cache-Control':'no-store'});res.end(path.startsWith('/swap_')?admitted.wasm:admitted.walletWasm);return;}
 if(req.method==='GET'&&path==='/api/v1/capabilities'){state.capabilitiesReads++;const features={native_ltc_evidence:true,native_wow_evidence:true};if(state.capabilityMode==='watch-missing-ltc')delete features.native_ltc_evidence;if(state.capabilityMode==='watch-false-wow')features.native_wow_evidence=false;send(res,200,{features});return;}
 if(req.method==='GET'&&path==='/fixture/last-wow'){send(res,200,{wire:state.lastWow});return;}
 if(req.method==='GET'&&path==='/fixture/last-ltc'){send(res,200,{wire:state.lastLtc});return;}
 if(req.method==='GET'&&path==='/fixture/events'){send(res,200,state.events);return;}
 if(req.method==='GET'&&path==='/fixture/stats'){send(res,200,{fundingPosts:state.fundingPosts,refundPosts:state.refundPosts,wowPosts:state.wowPosts,wowReads:state.wowReads,ringReads:state.ringReads,watchPosts:state.watchPosts,capabilitiesReads:state.capabilitiesReads,ltcReads:state.ltcReads,relayConnections:state.relayConnections,eventsCount:state.events.length,wireDigests:state.wireDigests});return;}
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
 if(path==='/api/v1/wallet/lws/wow_evidence'){state.wowReads++;if(!state.wow||body.transaction!==state.wow.transaction){send(res,503,{error:'Synthetic WOW source unavailable'});return;}if(body.prior_tip_height!==undefined&&!state.wow.blocks.some(b=>b.height===body.prior_tip_height)){send(res,503,{error:'Synthetic prior anchor unavailable'});return;}if(body.ring_indices?.length)assert.deepEqual(body.ring_indices,state.wow.ring.map(r=>r.global_index));send(res,200,state.wow);return;}
 if(path==='/api/v1/wallet/lws/random_outs'){state.ringReads++;assert.equal(body.asset,'wow');assert.equal(body.count,21);assert.deepEqual(body.amounts,['0']);assert.ok(state.wow?.ring?.length===22);const outputs=state.wow.ring.filter(r=>r.transaction!==state.wow.transaction).map(r=>({global_index:r.global_index,public_key:r.key,rct:r.commitment}));assert.equal(outputs.length,21);send(res,200,{asset:'wow',amount_outs:[{amount:'0',outputs}]});return;}
 if(path==='/api/v1/wallet/lws/submit_tx'){assert.equal(body.asset,'wow');assert.match(body.tx_hex,/^[0-9a-f]+$/);state.lastWow=body.tx_hex;state.wowPosts++;state.wireDigests.push(hash(Buffer.from(body.tx_hex,'hex')));send(res,state.wowUnknown?503:200,state.wowUnknown?{error:'Synthetic ambiguous WOW submission'}:{ok:true});return;}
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
assert.equal(settlementQualificationOrigin(server),origin);
const results=[];
try{
 for(const mode of options.diagnosticReadyOnly?['ready-only']:CASES){
  built=originalBuilt;reset();let password=randomBytes(32).toString('hex'),activePage,closedResult,lastPublicTiming;let blocked=0;const started=performance.now();
  try{
   const peer=await common.createPublicPeer(admitted,true);
   const result=await common.withPublicPeerFinalization(peer,()=>withProfile(options.browser==='chromium'?chromium:firefox,async(context,restart)=>{
    let pageError='none',filePhase='not-started';try{
    const pageAt=async ctx=>{if(typeof ctx.routeWebSocket!=='function')throw Error('WebSocket interception unavailable');await ctx.routeWebSocket('**/*',route=>{if(route.url()===relay){route.connectToServer();return;}blocked++;route.close();});await ctx.route('**/*',route=>{if(allowedRequest(route.request().url(),origin))return route.continue();blocked++;return route.abort();});const page=await ctx.newPage();activePage=page;page.on('pageerror',error=>{const m=error.message;pageError=/before initialization/.test(m)?'module_initialization_cycle':/chrome/.test(m)?'chrome_unavailable':/undefined|Cannot read properties/.test(m)?'undefined_member':/export/.test(m)?'module_export':error.name==='TypeError'?'TypeError':error.name==='ReferenceError'?'ReferenceError':'script_error';});await page.goto(origin);await page.bringToFront();await page.waitForFunction(()=>!!globalThis.settlementFixture);return page;};
    let page=await pageAt(context);const tracker=await common.installOwnerPhaseSink(page,options.browser,()=>{});await common.installContinuationPeer(page,origin,tracker,peer,options.browser);const browser=await page.evaluate(()=>navigator.userAgent);
    page.on('console',message=>{const timing=publicSettlementTiming(message.text());if(timing){lastPublicTiming=Object.freeze({...timing});console.log(JSON.stringify({diagnostic:'settlement-phase',mode,...timing}));}});
    const deadline=performance.now()+SETTLEMENT_CASE_OBSERVATION_MS,running=page.evaluate(input=>settlementFixture.run(input),{password,mode,relay});void running.catch(()=>{});
    let expected;if(['ready-only','watch-missing-ltc','watch-false-wow','watch-ltc-404','late-acquisition','late-wrapper-expiry'].includes(mode))expected=await settlementCaseDeadline(running,deadline);
    else{const files=join(q,mode+'-saved-file');await mkdir(files,{mode:0o700});expected=await settlementCaseDeadline(Promise.all([running,settlementSavedFileInteraction(page,context,files,value=>{filePhase=value;},deadline,origin)]).then(([value])=>value),deadline);}
    assert.equal(expected.schema,1);assert.match(expected.id,/^[0-9a-f]{64}$/);assert.equal(expected.mode,mode);
    let reopened=[];if(!mode.startsWith('watch-')&&mode!=='late-acquisition'&&mode!=='late-wrapper-expiry'){
     assert.equal(expected.mode,mode);for(const key of ['id','session32','graphDigest32'])assert.match(expected[key],/^[0-9a-f]{64}$/);
     const token=Object.freeze({});historicalQualificationBindings.set(token,Object.freeze({server,configuration,original:Object.freeze({id:expected.id,session32:expected.session32,graphDigest32:expected.graphDigest32})}));
     const coldActivation=activateSettlementQualification(qualificationSource,configuration,server,token);
     native.check();assert.deepEqual((await common.artifacts(pkg,walletPkg)).manifest,admitted.manifest);
     built=await buildFixture(coldActivation);
     const originalInputs=new Map(Object.keys(originalBuilt.metafile.inputs).filter(name=>!name.startsWith('admitted:')&&!name.startsWith('<')).map(name=>resolve(root,name)).filter(path=>path.startsWith(root+'/packages/')).map(path=>[path,source.find(row=>row.path===path)?.sha256]));
     const coldInputs=Object.keys(built.metafile.inputs).filter(name=>!name.startsWith('admitted:')&&!name.startsWith('<')).map(name=>resolve(root,name)).filter(path=>path.startsWith(root+'/packages/')).sort();
     assert.deepEqual(coldInputs,[...originalInputs.keys()].sort(),'Cold source closure changed');
     const coldSource=[];for(const row of source){const sha256=hash(await readFile(row.path));assert.equal(sha256,row.sha256,'Cold source input changed');coldSource.push({path:row.path,sha256});}
     for(const path of coldInputs)assert.equal(hash(await readFile(path)),originalInputs.get(path),'Cold bundle input changed');
     await writeReport(q+'/'+mode+'-historical-bundle.json',JSON.stringify({activation:coldActivation.provenance,bundleSha256:hash(built.outputFiles[0].contents),source:coldSource,scope:'Exact original case only; synthetic HTTP custody, never persistent extension or initial funding.'},null,2)+'\n');
     page=await pageAt(await restart());reopened=await bounded(page.evaluate(input=>settlementFixture.reopen(input),{password,expected,relay}),'genuine cold settlement reopen',90000);}
    if(mode==='complete-sweep'){page=await pageAt(await restart());reopened.push(...await bounded(page.evaluate(input=>settlementFixture.verifySubmittedContinuation(input),{password,expected,relay}),'genuine submitted historical recipient observation',90000));}
    assert.equal(blocked,0);return{ok:true,mode,platform:process.platform,engine:'headless ephemeral '+options.browser,node:process.version,browser,actualWalletKeystore:true,actualChromeLocalStorage:true,actualIndexedDB:true,actualNativeReadyCapsule:true,actualRootController:true,loopbackOnly:true,blocked,properties:[...expected.properties,...reopened],fundingPosts:state.fundingPosts,refundPosts:state.refundPosts,wowPosts:state.wowPosts,elapsedMonotonicMs:Math.floor(performance.now()-started)};
    }catch(error){const ownerFailure=settlementFailureProjection(error,common.ownerFailureProjection);let phase='before_fixture',failure;try{const value=await bounded(activePage.evaluate(()=>({phase:globalThis.settlementFixture?.phase()??'before_fixture',failure:globalThis.settlementFixture?.failure()})),'closed phase',1000);phase=value.phase;failure=value.failure;}catch{}return {ok:false,mode,phase,pageError,filePhase,failure,ownerFailure,lastPublicTiming:lastPublicTiming??null,blocked,fundingPosts:state.fundingPosts,refundPosts:state.refundPosts,watchPosts:state.watchPosts,relayConnections:state.relayConnections,eventsCount:state.events.length,elapsedMonotonicMs:Math.floor(performance.now()-started)};}
   }),async()=>{assert.deepEqual((await common.artifacts(pkg,walletPkg)).manifest,admitted.manifest);assert.equal(hash(await readFile(join(root,'packages/e2e/scripts/basicswap-continuation-peer-worker.mjs'))),peer.metadata().workerSourceDigest32);});
   result.publicPeer=peer.metadata();closedResult=result;results.push(result);await writeReport(q+'/'+mode+'.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));if(!result.ok){await writeReport(q+'/closed-failure.json',JSON.stringify(result,null,2)+'\n');throw Error('closed browser refusal');}
  }catch(error){const ownerFailure=settlementFailureProjection(error,common.ownerFailureProjection);let phase='unknown';try{phase=await bounded(activePage.evaluate(()=>settlementFixture.phase()),'closed failure phase',1000);}catch{}const result=closedResult??{ok:false,mode,phase:typeof phase==='string'&&phase.length<=64?phase:'unknown',ownerFailure,lastPublicTiming:lastPublicTiming??null,blocked,elapsedMonotonicMs:Math.floor(performance.now()-started)};if(!closedResult){results.push(result);await writeReport(q+'/'+mode+'.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));}throw Error('Genuine browser qualification refused');}
  finally{password='';}
 }
 native.check();
 for(const row of source)assert.equal(hash(await readFile(row.path)),row.sha256,'Source changed during qualification');assert.deepEqual((await common.artifacts(pkg,walletPkg)).manifest,admitted.manifest);
 await writeReport(q+'/results.json',JSON.stringify({ok:true,...(options.diagnosticReadyOnly?{diagnosticOnly:true,fullSuiteQualified:false}:{}),sourceBeforeAfterMatch:true,results,limits:['Fundless synthetic selected-node chain sources only','Synthetic counterparty runs in an owned Node worker; browser follower performance is not qualified','Headless source fixture only; packaged/signed/mainnet outcomes are not qualified','No activation or publication']},null,2)+'\n');
}finally{for(const client of ws.clients)client.terminate();await bounded(new Promise(resolve=>ws.close(resolve)),'relay cleanup',5000);}
}finally{server.closeAllConnections();await bounded(new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())),'HTTP cleanup',5000);}

}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
