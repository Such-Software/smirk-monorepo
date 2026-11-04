/** Fixed original-maker entry. Build metadata and public export never grant funding. */
import { readRecoveryNativeProduct } from '../../../scripts/lib/native-recovery-product.mjs';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, readFile, readdir, mkdir, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createFirstLeaderSavedFileInteraction, prepareFirstLeaderSavedFilePage, readyBackupFailureDiagnostic } from './basicswap-native-ready-backup.mjs';
import { createNativeSettlementRecoverySupervisor } from '../../../scripts/lib/native-settlement-recovery-browser.mjs';
import { ownedChromiumEndpoint, createOwnedGroupObserver, sameOwnedChromiumProfile } from './basicswap-native-maker-session.mjs';
const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url))), EXT = join(ROOT, 'packages/extension');
const FIXTURE = join(ROOT, 'packages/e2e/fixtures/native-first-leader.ts');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const readyOptions=new WeakSet();
const require = createRequire(import.meta.url), options = new WeakSet(), preparations = new WeakMap(), cases = new WeakMap(), failures = new WeakMap();
const causes = new Set(['arguments','override','policy-closed','policy-unavailable','source','profile','occupied','input','inventory','graph','build','artifact','browser','identity','page','route','password-input','prompt','entry','deadline','canceled','retirement']);
class Refusal extends Error { constructor(cause, primaryCaught = false, primary, cleanup = []) { super('First maker case refused.'); failures.set(this,{cause,primaryCaught,primary,cleanup}); } }
const need = (value, cause) => { if (!value) throw new Refusal(cause); };
export function nativeFirstLeaderFailure(error) { const saved = error && typeof error === 'object' ? failures.get(error) : undefined; return Object.freeze({cause:saved && causes.has(saved.cause) ? saved.cause : 'unknown',entryCause:saved?.entryCause??null,...(saved?.recoveryDiagnostic?{recoveryDiagnostic:saved.recoveryDiagnostic}:{}),...(saved?.fileDiagnostic?{fileDiagnostic:saved.fileDiagnostic}:{})}); }
function closed(value, names, cause = 'input') {
 need(value && typeof value === 'object' && [Object.prototype,null].includes(Object.getPrototypeOf(value)),cause);
 const fields = Object.getOwnPropertyDescriptors(value); need(Reflect.ownKeys(fields).length === names.length && names.every(name => fields[name] && 'value' in fields[name]),cause);
 return Object.fromEntries(names.map(name => [name,fields[name].value]));
}
const hex = (value, size = 64) => typeof value === 'string' && new RegExp('^[0-9a-f]{'+size+'}$').test(value) && /[1-9a-f]/.test(value);
const absolute = value => typeof value === 'string' && isAbsolute(value) && resolve(value) === value && !value.includes('\0');
export function admitFirstNativeLeader(args, env = process.env) {
 const flags = ['--admission','--admission-sha256','--profile','--out'];
 need(Array.isArray(args) && args.length === 8 && flags.every((value,index) => args[index*2] === value),'arguments');
 for (const [name,value] of Object.entries(env)) if (value && (name.startsWith('VITE_') || ['NODE_OPTIONS','DEBUG','PWDEBUG','PLAYWRIGHT_BROWSERS_PATH','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','CHROME_PATH','CHROMIUM_PATH','SMIRK_NATIVE_SWAP_ADMISSION','SMIRK_NATIVE_SWAP_ADMISSION_SHA256'].includes(name))) throw new Refusal('override');
 const value = Object.freeze({admission:args[1],admissionSha256:args[3],profile:args[5],out:args[7]});
 need([value.admission,value.profile,value.out].every(absolute) && hex(value.admissionSha256),'arguments');
 need(value.profile !== value.out && !value.profile.startsWith(value.out+'/') && !value.out.startsWith(value.profile+'/') && !value.admission.startsWith(value.out+'/'),'arguments');
 options.add(value); return value;
}
/** Separate fixed continuation preparation. No runtime or financial selector. */
export function admitFirstNativeLeaderReady(args,env=process.env){
 need(Array.isArray(args)&&args.length===12&&args[8]==='--recovery-build'&&args[10]==='--recovery-build-sha256','arguments');
 const base=admitFirstNativeLeader(args.slice(0,8),env);need(absolute(args[9])&&hex(args[11]),'arguments');
 const value=Object.freeze({...base,recoveryBuild:args[9],recoveryBuildSha256:args[11]});options.add(value);readyOptions.add(value);return value;
}
async function safeAncestors(path) {
 for (let at = path;;at=dirname(at)) {
  const info = await lstat(at); need(!info.isSymbolicLink() && [0,process.getuid()].includes(info.uid) && (!(info.mode&0o022) || ['/tmp','/private/tmp'].includes(at) && info.uid===0 && info.mode&0o1000),'input');
  if (dirname(at) === at) break;
 }
}
async function absent(path) { try { await lstat(path); } catch(error) { if (error?.code === 'ENOENT') return; throw error; } throw new Refusal('occupied'); }
async function readBounded(path, maximum) {
 await safeAncestors(path); let handle, failed=false, primary, result;
 try {
  handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);const before=await handle.stat({bigint:true});
  need(before.isFile() && before.nlink===1n && before.size<=BigInt(maximum),'input');
  const buffer=Buffer.alloc(Number(before.size)+1);const read=await handle.read(buffer,0,buffer.length,0),after=await handle.stat({bigint:true});
  need(read.bytesRead===Number(before.size) && before.dev===after.dev && before.ino===after.ino && before.mtimeNs===after.mtimeNs && before.ctimeNs===after.ctimeNs,'input');result=buffer.subarray(0,read.bytesRead);
 } catch(error) { failed=true;primary=error; }
 try { await handle?.close(); } catch(error) { throw new Refusal('retirement',failed,primary,[error]); }
 if(failed)throw primary;return result;
}
async function profileIdentity(path) {
 await safeAncestors(path);const info=await lstat(path,{bigint:true});
 need(info.isDirectory() && !info.isSymbolicLink() && info.uid===BigInt(process.getuid()) && !(info.mode&0o077n),'profile');
 return Object.freeze({directory:true,symbolicLink:false,device:String(info.dev),inode:String(info.ino),birthNs:String(info.birthtimeNs)});
}
async function inventory(directory) {
 const files=[],bytes=new Map();let nodes=0,total=0;
 async function visit(path) {
  need(++nodes<=4096,'inventory');const info=await lstat(path);
  need(!info.isSymbolicLink(),'inventory');
  if(info.isDirectory()) { for(const name of (await readdir(path)).sort())await visit(join(path,name));return; }
  need(info.isFile()&&info.nlink===1&&info.size<=32*1024*1024,'inventory');const value=await readBounded(path,32*1024*1024);total+=value.length;need(total<=96*1024*1024,'inventory');
  const name=relative(directory,path).split('\\').join('/');files.push({path:name,bytes:value.length,sha256:digest(value)});bytes.set(name,value);
 }
 await safeAncestors(directory);await visit(directory);files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 return {files,bytes,digest32:digest(JSON.stringify({schema:1,files}))};
}
function sourceHead() {
 const env={PATH:process.env.PATH,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0'};
 const git=args=>execFileSync('/usr/bin/git',['-C',ROOT,...args],{env,encoding:'utf8',timeout:5000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']}).trim();
 need(git(['status','--porcelain=v1','--untracked-files=no'])==='','source');const head=git(['rev-parse','HEAD']);need(hex(head,40),'source');return head;
}
async function inputPins() {
 const env={PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'};
 const names=execFileSync('/usr/bin/git',['-C',ROOT,'ls-files','-z','--','packages','scripts','package.json','package-lock.json','tsconfig.base.json'],{env,timeout:5000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']}).toString('utf8').split('\0').filter(Boolean);
 const files=new Set(names.map(name=>join(ROOT,name)));
 async function compiled(path) {let entries;try{entries=await readdir(path,{withFileTypes:true});}catch(error){if(error?.code==='ENOENT')return;throw error;}for(const item of entries){const name=join(path,item.name);need(!item.isSymbolicLink(),'input');if(item.isDirectory())await compiled(name);else if(item.isFile())files.add(name);else throw new Refusal('input');}}
 for(const name of await readdir(join(ROOT,'packages')))await compiled(join(ROOT,'packages',name,'dist'));
 const toolNames=['vite/package.json','rollup/package.json','esbuild/package.json','typescript/package.json'];
 files.add(await realpath(process.execPath));files.add('/usr/bin/git');for(const name of toolNames)files.add(await realpath(require.resolve(name)));
 need(files.size<=12000,'input');const rows=[];
 for(const path of [...files].sort()){const bytes=await readBounded(path,512*1024*1024);rows.push({path,bytes:bytes.length,sha256:digest(bytes)});}return rows;
}
async function checkPins(rows) {for(const row of rows){const bytes=await readBounded(row.path,512*1024*1024);need(bytes.length===row.bytes&&digest(bytes)===row.sha256,'input');}}
async function writeNew(path,bytes) {
 const file=await open(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);let caught=false,primary;
 try{await file.writeFile(bytes);await file.sync();}catch(error){caught=true;primary=error;}
 try{await file.close();}catch(error){throw new Refusal('retirement',caught,primary,[error]);}if(caught)throw primary;
}
async function selectedCase() {
 // Refuse the shipping null before imports, output creation, password reads or child creation.
 const ts=require('typescript'),source=await readBounded(join(ROOT,'packages/core/src/internal/native-first-leader-admission.ts'),128*1024);
 const tree=ts.createSourceFile('native-first-leader-admission.ts',source.toString('utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 let declaration;
 for(const statement of tree.statements)if(ts.isVariableStatement(statement))for(const item of statement.declarationList.declarations)if(ts.isIdentifier(item.name)&&item.name.text==='firstNativeLeaderAdmission') {need(!declaration,'policy-unavailable');declaration=item;}
 need(declaration?.initializer,'policy-unavailable');need(declaration.initializer.kind!==ts.SyntaxKind.NullKeyword,'policy-closed');
 const module=await import(pathToFileURL(join(ROOT,'packages/core/dist/internal/native-first-leader-admission.js')).href);
 need(module.firstNativeLeaderAdmission!==null,'policy-closed');need(!Object.hasOwn(module.firstNativeLeaderAdmission,'clientSourceCommit40'),'policy-unavailable');
 const {captureNativeClientSource}=await import('../../extension/native-swap-product-plugin.ts');const clientSource=captureNativeClientSource(ROOT);
 return {policy:module.validateFirstNativeLeaderAdmission({...module.firstNativeLeaderAdmission,clientSourceCommit40:clientSource.sourceCommit40}),clientSource};
}
/** Fixed same-graph augmentation only. Existing normal production inputs and asset hooks stay owned by their config. */
function fixtureGraphPlugin(observe) {
 return {name:'fixed-first-native-leader-entry',config(config) {
  need(config.build?.rollupOptions?.input && !Array.isArray(config.build.rollupOptions.input),'graph');
  return {build:{emptyOutDir:false,rollupOptions:{input:{'native-first-leader':FIXTURE}}}};
 },generateBundle: {order:'post',handler(_output,bundle) {
  const chunks=Object.values(bundle).filter(value=>value.type==='chunk');const popup=chunks.find(value=>value.facadeModuleId?.endsWith('/popup.html'));
  const fixture=chunks.find(value=>value.facadeModuleId===FIXTURE);need(popup&&fixture&&fixture.fileName==='native-first-leader.js','graph');
  const modules=new Set(chunks.flatMap(value=>Object.keys(value.modules)));
  const singletons=[...modules].filter(id=>/\/popup\/singletons\.(tsx?|js)$/.test(id));
  const owners=[...modules].filter(id=>/\/popup\/protocol-owner\.(tsx?|js)$/.test(id));
  const cores=[...modules].filter(id=>/\/packages\/core\/(src|dist)\/keystore\.(ts|js)$/.test(id));
  need(singletons.length===1&&singletons[0]===join(ROOT,'packages/extension/src/popup/singletons.ts')&&owners.length===1&&cores.length===1&&cores[0]===join(ROOT,'packages/core/dist/keystore.js'),'graph');
  const reachable=(entry)=>{const found=new Set(),visit=name=>{if(found.has(name))return;found.add(name);const chunk=bundle[name];if(chunk?.type==='chunk')for(const next of [...chunk.imports,...chunk.dynamicImports])visit(next);};visit(entry.fileName);return found;};
  const a=reachable(popup),b=reachable(fixture);const shared=chunks.filter(value=>a.has(value.fileName)&&b.has(value.fileName));
  need(shared.some(value=>Object.hasOwn(value.modules,singletons[0]))&&shared.some(value=>Object.hasOwn(value.modules,cores[0])),'graph');
  observe(Object.freeze({fixture:fixture.fileName,popup:popup.fileName,modules:Object.freeze([...modules].sort()),onePopupSingleton:true,oneCoreKeystore:true}));
 }}};
}
async function copyInventory(from,to,expected) {
 await absent(to);await mkdir(to,{mode:0o700});
 for(const row of expected.files) {
  const path=join(to,row.path);await mkdir(dirname(path),{recursive:true,mode:0o700});const value=await readBounded(join(from,row.path),32*1024*1024);need(digest(value)===row.sha256,'inventory');
  const file=await open(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);let failed=false,primary;
  try {await file.writeFile(value);await file.sync();}catch(error){failed=true;primary=error;}
  try{await file.close();}catch(error){throw new Refusal('retirement',failed,primary,[error]);}if(failed)throw primary;
 }
 const actual=await inventory(to);need(actual.digest32===expected.digest32,'inventory');return actual;
}
export async function prepareFirstNativeLeader(value) {
 need(options.has(value),'arguments');const selection=await selectedCase(),{policy,clientSource}=selection;const head=sourceHead();clientSource.check();
 need(policy.clientSourceCommit40===head,'source');await absent(join(EXT,'dist'));await absent(value.out);await safeAncestors(dirname(value.out));
 const recovery=readyOptions.has(value)?await readyRecoveryBuild(value,policy,head):undefined;
 const profile=await profileIdentity(value.profile),inputs=await inputPins();const {readNativeProductAdmission}=await import('../../extension/native-swap-product-plugin.ts');
 const native=readNativeProductAdmission(value.admission,value.admissionSha256);need(native.metadata.buildSourceCommit===policy.source.sourceCommit40&&native.metadata.sourceManifestSha256===policy.source.nativeInputsDigest32&&native.metadata.moduleSha256===policy.source.productGlueDigest32&&native.metadata.wasmSha256===policy.source.productWasmDigest32,'artifact');
 const previous=process.cwd(),envNames=['SMIRK_NATIVE_SWAP_ADMISSION','SMIRK_NATIVE_SWAP_ADMISSION_SHA256'];const before=envNames.map(name=>process.env[name]);let graph;
 try {
  process.chdir(EXT);process.env.SMIRK_NATIVE_SWAP_ADMISSION=value.admission;process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256=value.admissionSha256;
  const {build}=await import('vite');await build({root:EXT,configFile:join(EXT,'vite.config.ts'),logLevel:'silent',plugins:[fixtureGraphPlugin(value=>{need(!graph,'graph');graph=value;})]});
 } catch(error) {throw new Refusal('build',true,error);}
 finally {process.chdir(previous);envNames.forEach((name,index)=>{if(before[index]===undefined)delete process.env[name];else process.env[name]=before[index];});}
 need(graph&&sourceHead()===head,'source');clientSource.check();native.check();await checkPins(inputs);const emitted=await inventory(join(EXT,'dist'));await mkdir(value.out,{mode:0o700});const extensionDirectory=join(value.out,'extension');const copied=await copyInventory(join(EXT,'dist'),extensionDirectory,emitted);
 need(copied.bytes.has('popup.html')&&copied.bytes.has(graph.fixture)&&copied.bytes.has('background.js')&&copied.bytes.has('wasm/smirk_wasm_bg.wasm'),'inventory');
 need(digest(copied.bytes.get('wasm/smirk_wasm_bg.wasm'))===policy.source.walletWasmDigest32&&(!recovery||digest(copied.bytes.get('wasm/smirk_wasm.js'))===recovery.wallet.javascriptDigest32),'artifact');
 const manifest=JSON.parse(copied.bytes.get('manifest.json').toString('utf8'));need(manifest.manifest_version===3&&manifest.background?.service_worker==='background.js'&&manifest.action?.default_popup==='popup.html','inventory');
 const metadata={schema:1,kind:'first-native-leader-preparation',sourceCommit40:head,extensionDirectory,artifactDigest32:copied.digest32,files:copied.files,inputs,native:native.metadata,wallet:{javascriptDigest32:digest(copied.bytes.get('wasm/smirk_wasm.js')),wasmDigest32:digest(copied.bytes.get('wasm/smirk_wasm_bg.wasm'))},...(recovery?{readyRecovery:{metadataPath:value.recoveryBuild,metadataSha256:value.recoveryBuildSha256,sourceCommit40:recovery.sourceCommit,artifactDigest32:recovery.artifactDigest32,product:recovery.product,wallet:recovery.wallet}}:{}),graph,profileIdentity:profile,expectedExtensionId:policy.extensionId,normalWorkerQualified:false,runtime:false};await writeNew(join(value.out,'preparation.json'),Buffer.from(JSON.stringify(metadata,null,2)+'\n'));
 const ref=Object.freeze({kind:'prepared-first-native-leader'});preparations.set(ref,{value,policy,clientSource,head,recovery,profile,native,graph,inputs,extensionDirectory,inventory:copied,manifest});return ref;
}
function bounded(task,milliseconds,cause) {let timer;return Promise.race([task,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Refusal(cause)),milliseconds);})]).finally(()=>clearTimeout(timer));}
const delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
function own(state,work) {
 let yes,no;const terminal=new Promise((resolve,reject)=>{yes=resolve;no=reject;});state.pending.add(terminal);void terminal.then(()=>state.pending.delete(terminal),()=>state.pending.delete(terminal));
 try{Promise.resolve(work()).then(yes,no);}catch(error){no(error);}void terminal.catch(()=>{});return terminal;
}
function active(state,work) { need(!state.closed&&!state.failed,'canceled'); return own(state,work).then(value=>{need(!state.closed&&!state.failed,'canceled');return value;}); }
function readyAcquire(state,work,retain,retire){
 need(!state.closed&&!state.failed,'canceled');
 return own(state,async()=>{const value=await work();retain(value);if(state.closed||state.failed){await retire(value);throw new Refusal('canceled');}return value;});
}
function firstFailure(state,error) {state.password='';if(!state.caught){state.caught=true;state.primary=error;state.cause=nativeFirstLeaderFailure(error);}state.failed=true;}
function caseFailure(state,fallback,cleanup=[]) {
 const projection=state.caught?state.cause:{cause:fallback,entryCause:null};
 const error=new Refusal(projection.cause,state.caught,state.primary,cleanup);
 failures.get(error).entryCause=projection.entryCause??(['case-retirement','ready-complete'].includes(state.stage)||/^economic-(?:fund|retry-funding|publish-msg4|retry-msg4|observe-wow|release-msg5|retry-msg5|prepare-wow-sweep|wow-sweep|retry-wow-sweep|refund|retry-refund|refund-spend|retry-refund-spend)$/.test(state.stage??'')?state.stage:null);if(projection.recoveryDiagnostic)failures.get(error).recoveryDiagnostic=projection.recoveryDiagnostic;if(projection.fileDiagnostic)failures.get(error).fileDiagnostic=projection.fileDiagnostic;return error;
}
function unexpectedTerminal(state) { if(!state.closed)firstFailure(state,new Refusal('browser')); }
async function verifyPrepared(saved) {
 if(saved.recovery)await readyRecoveryBuild(saved.value,saved.policy,saved.head);
 need(sourceHead()===saved.head,'source');saved.clientSource.check();saved.native.check();await checkPins(saved.inputs);need((await inventory(saved.extensionDirectory)).digest32===saved.inventory.digest32,'inventory');need(sameOwnedChromiumProfile(saved.profile,await profileIdentity(saved.value.profile)),'profile');
}
function browserArguments(profile,extension) {
 return ['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-extensions-with-background-pages','--disable-component-update','--disable-sync','--password-store=basic','--use-mock-keychain',`--disable-extensions-except=${extension}`,`--load-extension=${extension}`,`--user-data-dir=${profile}`,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--no-startup-window'];
}
function pageRouteAllowed(url,method,saved,origin) {
 try {
  const value=new URL(url);if(value.username||value.password||value.hash||value.href!==url)return false;
  if(value.protocol==='chrome-extension:'&&'chrome-extension://'+value.host===origin)return !value.search&&value.pathname==='/' + decodeURIComponent(value.pathname.slice(1))&&saved.inventory.bytes.has(value.pathname.slice(1));
  const base=new URL(saved.policy.backend.url);if(value.origin!==base.origin||!value.pathname.startsWith(base.pathname+'/'))return false;
  if(method==='GET')return true;
  if(saved.fundedSelected&&saved.recovery&&method==='POST'&&!value.search){
   const route=value.pathname.slice(base.pathname.length),namespaced=saved.policy.backend.dialect==='namespaced';
   if([namespaced?'/wallet/utxo/broadcast':'/wallet/broadcast',namespaced?'/wallet/lws/random_outs':'/wallet/lws/decoys',namespaced?'/wallet/lws/submit_tx':'/wallet/lws/submit'].includes(route))return true;
   if(namespaced&&route==='/wallet/lws/wow_evidence')return true;
  }
  if(saved.recovery&&method==='POST'&&['/wallet/lws/wow_watch','/wallet/utxo/ltc_evidence'].includes(value.pathname.slice(base.pathname.length)))return true;
  return method==='POST'&&['/auth/check-restore','/auth/nostr','/auth/refresh','/wallet/utxo/balance','/wallet/utxo/balance_multi','/wallet/utxo/utxos','/wallet/utxo/utxos_multi','/wallet/utxo/history','/wallet/utxo/history_multi','/wallet/utxo/fee','/wallet/balance','/wallet/utxos','/wallet/history','/wallet/fees','/wallet/heights','/wallet/lws/unspent_outs','/wallet/lws/unspent','/wallet/lws/balance','/wallet/lws/history'].includes(value.pathname.slice(base.pathname.length));
 }catch{return false;}
}
async function endpoint(profile) {
 const path=join(profile,'DevToolsActivePort');try{return {bytes:await readBounded(path,256),stamp:(await lstat(path,{bigint:true})).mtimeNs};}catch(error){if(error?.code==='ENOENT')return null;throw error;}
}
async function privatePassword(state) {
 need(!state.closed&&!state.failed,'canceled');need(!process.stdin.isTTY,'password-input');const input=process.stdin,chunks=[];let count=0,terminal=false,timer;
 return new Promise((resolve,reject)=>{
  const finish=(caught,primary,value)=>{
   if(terminal)return;terminal=true;const cleanup=[];
   for(const work of [()=>clearTimeout(timer),()=>input.off('data',data),()=>input.off('end',end),()=>input.off('error',error),()=>state.controller.signal.removeEventListener('abort',abort),()=>input.pause(),()=>{for(const bytes of chunks)bytes.fill(0);chunks.length=0;}])try{work();}catch(error){cleanup.push(error);}
   if(cleanup.length)reject(new Refusal('retirement',caught,primary,cleanup));else if(caught)reject(primary);else resolve(value);
  };
  const data=chunk=>{if(terminal)return;const bytes=Buffer.from(chunk);chunks.push(bytes);count+=bytes.length;if(count>1024)finish(true,new Refusal('password-input'));};
  const error=()=>finish(true,new Refusal('password-input'));
  const abort=()=>finish(true,new Refusal('canceled'));
  const end=()=>{let joined;try{joined=Buffer.concat(chunks);need(joined.length>0&&!joined.includes(0)&&!joined.includes(10),'password-input');finish(false,undefined,joined.toString('utf8'));}catch(error){finish(true,error);}finally{joined?.fill(0);}};
  timer=setTimeout(()=>finish(true,new Refusal('password-input')),5000);
  try{state.controller.signal.addEventListener('abort',abort,{once:true});if(state.controller.signal.aborted||state.closed||state.failed){abort();return;}input.on('data',data);input.once('end',end);input.once('error',error);input.resume();}catch(error){finish(true,error);}
 });
}
async function fixture(page,name) {
 const result=await page.evaluate(async action=>{
  const module=await import(chrome.runtime.getURL('native-first-leader.js'));
  try {
   if(action==='prepare'){module.prepareNativeFirstLeaderEntry();return {ok:true,value:module.nativeFirstLeaderView()};}
   if(action==='view')return {ok:true,value:module.nativeFirstLeaderView()};
   if(action==='economic-view')return {ok:true,value:module.firstNativeLeaderEconomicView()};
   if(action==='ready-view')return {ok:true,value:module.firstNativeLeaderReadyView()};
   if(action==='export')return {ok:true,value:await module.exportNativeFirstLeaderCase()};
   if(action==='close'){await module.closeNativeFirstLeaderEntry();return {ok:true,value:null};}
   return {ok:false,view:module.nativeFirstLeaderView()};
  }catch{return {ok:false,view:module.nativeFirstLeaderView()};}
 },name);
 need(result&&typeof result==='object','entry');
 if(Object.getOwnPropertyDescriptor(result,'ok')?.value===false){const rejected=closed(result,['ok','view'],'entry');throw entryRefusal(entryView(rejected.view));}
 const accepted=closed(result,['ok','value'],'entry');need(accepted.ok===true,'entry');return accepted.value;
}
function entryView(input) {
 const v=closed(input,['schema','phase','busy','cause'],'entry');need(v.schema===1&&['not-started','ready-to-create','creating','ready-to-prepare','preparing','ready-to-publish','publishing','published','failed','closed',...READY_PHASES,'economic-ready','economic-action-ready','economic-running'].includes(v.phase)&&typeof v.busy==='boolean'&&typeof v.cause==='string'&&/^[a-z][a-z_-]{0,63}$/.test(v.cause),'entry');return v;
}
function entryRefusal(view) {
 const error=new Refusal('entry');const saved=failures.get(error);saved.entryCause=view.cause;return error;
}
function casePassword(state){need(!state.closed&&!state.failed&&typeof state.password==='string'&&state.password.length>0,'canceled');return state.password;}
const prompts=Object.freeze({create:{control:'protocol-owner-confirm',heading:'Approve offer terms',password:'Initialize the confirmed first maker case.'},prepare:{control:'protocol-messaging-confirm',heading:'Prepare offer messages',password:'Prepare one local offer and one matching reply. No messages will be sent.'},publish:{control:'protocol-stage-confirm',heading:'Publish the cached offer messages',password:'Publish the approved cached offer messages to the selected relays.'}});
async function trustedAction(state,action) {
 const expected=prompts[action];need(expected,'prompt');await active(state,()=>state.page.getByTestId('first-native-leader-'+action).click());const end=performance.now()+30000;let approved=false,authenticated=false;
 for(;;){
  need(!state.closed&&!state.failed,'canceled');const view=entryView(await active(state,()=>fixture(state.page,'view')));if(view.phase==='failed'||view.phase==='closed')throw entryRefusal(view);
  if(view.phase===({create:'ready-to-prepare',prepare:'ready-to-publish',publish:'published'})[action]){need(approved&&authenticated&&!view.busy,'prompt');return;}
  need(performance.now()<end,'deadline');const confirm=state.page.getByTestId(expected.control),passwordInput=state.page.getByTestId('operation-password');
  if(!approved&&await active(state,()=>confirm.isVisible())){
   const heading=await active(state,()=>confirm.evaluate(node=>node.closest('[role="dialog"]')?.querySelector('h2')?.textContent));need(heading===expected.heading,'prompt');need(!state.closed&&!state.failed,'canceled');await active(state,()=>confirm.click());approved=true;
  }
  if(!authenticated&&await active(state,()=>passwordInput.isVisible())){
   need(approved&&await active(state,()=>passwordInput.isEditable()),'prompt');const description=await active(state,()=>passwordInput.evaluate(node=>node.closest('form')?.querySelector('p')?.textContent));need(description===expected.password,'prompt');
   need(!state.closed&&!state.failed,'canceled');await active(state,()=>passwordInput.fill(casePassword(state)));need(!state.closed&&!state.failed,'canceled');await active(state,()=>state.page.getByTestId('operation-password-confirm').click());authenticated=true;
  }
  await delay(10);
 }
}
function closeCase(state) {
 if(state.closing)return state.closing;
 if(!state.caught)state.stage='case-retirement';
 let yes,no;state.closing=new Promise((resolve,reject)=>{yes=resolve;no=reject;});state.closed=true;state.password='';state.archive?.fill(0);state.archive=undefined;
 clearTimeout(state.expiry);const cleanup=[];try{state.controller?.abort();}catch(error){cleanup.push(error);}const attempt=async work=>{try{return await work();}catch(error){cleanup.push(error);return undefined;}};
 state.actualRetirement=(async()=>{
  const retirements=[];const start=work=>{const terminal=own(state,work);retirements.push(terminal);};
  if(state.fileInteraction)start(()=>state.fileInteraction.close());
  if(state.recoveryOwner)start(()=>state.recoveryOwner.close());
  // Retire page-owned wallet work before destroying its execution context.
  // A stalled page still yields to bounded browser and process retirement.
  if(state.page&&state.fixtureLoaded)await attempt(()=>bounded(own(state,()=>fixture(state.page,'close')),5000,'retirement'));
  if(!state.browser&&state.page)start(()=>state.page.close());
  // The browser owns its pages and shutdown CDP session. Close through that owner once.
  if(state.browser?.isConnected())await attempt(()=>bounded(own(state,async()=>{const session=await state.browser.newBrowserCDPSession();await session.send('Browser.close');const until=performance.now()+2000;while(state.browser.isConnected()&&performance.now()<until)await delay(20);need(!state.browser.isConnected(),'retirement');}),2500,'retirement'));
  if(state.child){
   await Promise.race([state.childClosed,delay(2000)]);
   for(const signal of ['SIGTERM','SIGKILL']){
    let observed;try{observed=state.group.observe();}catch(error){cleanup.push(error);break;}if(observed.known&&!observed.present&&state.directTerminal)break;
    if(observed.maySignal){state.signals.push(signal);await attempt(()=>{process.kill(-state.child.pid,signal);});}await Promise.race([state.childClosed,delay(2000)]);
   }
  }
  if(state.connecting)await attempt(()=>state.connecting.then(browser=>browser.isConnected()?browser.close():undefined));
  while(state.pending.size)await Promise.allSettled([...state.pending]);
  for(const settled of await Promise.allSettled(retirements))if(settled.status==='rejected')cleanup.push(settled.reason);
  const observed=state.group?await attempt(()=>state.group.observe()):{known:true,present:false};
  const retained=await attempt(()=>profileIdentity(state.saved.value.profile));
  await attempt(()=>verifyPrepared(state.saved));
  const terminal=Boolean((!state.child||state.directTerminal)&&observed?.known&&!observed.present&&(!state.browser||!state.browser.isConnected()));
  const normalExit=Boolean(!state.child||state.directTerminal&&state.exitCode===0&&state.exitSignal===null&&!state.signals.length);
  state.receipt=Object.freeze({schema:1,normalExit,exitCode:state.exitCode??null,exitSignal:state.exitSignal??null,browserExecutableDigest32:state.executableDigest32??null,directChildTerminal:!state.child||state.directTerminal,groupAbsent:Boolean(observed?.known&&!observed.present),cdpDisconnected:!state.browser||!state.browser.isConnected(),profileRetained:sameOwnedChromiumProfile(state.saved.profile,retained),pendingTasks:state.pending.size,signals:Object.freeze([...state.signals]),workerTraffic:'normal-production-unqualified',terminal});
  if(terminal)await attempt(()=>state.detachInterrupts?.());
  if(state.caught||!terminal||!normalExit||!state.receipt.profileRetained||cleanup.length)throw caseFailure(state,'retirement',cleanup);
  return state.receipt;
 })();
 bounded(state.actualRetirement,15000,'retirement').then(yes,error=>{firstFailure(state,error);no(caseFailure(state,'retirement',[error]));});void state.closing.catch(()=>{});return state.closing;
}
export async function startFirstNativeLeaderCase(ref) {
 const saved=preparations.get(ref);need(saved&&!saved.claimed,'arguments');saved.claimed=true;await verifyPrepared(saved);
 const state={saved,controller:new AbortController(),pending:new Set(),closed:false,failed:false,caught:false,signals:[],directTerminal:false,fixtureLoaded:false};const caseRef=Object.freeze({kind:'first-native-leader-case'});cases.set(caseRef,state);let password='';
 const interrupted=signal=>{firstFailure(state,new Refusal('canceled'));process.exitCode=signal==='SIGINT'?130:143;void closeCase(state).catch(()=>{});};
 const onInt=()=>interrupted('SIGINT'),onTerm=()=>interrupted('SIGTERM');state.detachInterrupts=()=>{const failures=[];for(const [signal,handler]of [['SIGINT',onInt],['SIGTERM',onTerm]])try{process.off(signal,handler);}catch(error){failures.push(error);}if(failures.length)throw new AggregateError(failures,'First maker interrupt retirement refused.');};
 try{
  process.on('SIGINT',onInt);process.on('SIGTERM',onTerm);
  const remaining=Number(saved.policy.proposal.deadline)*1000-Date.now();need(Number.isSafeInteger(remaining)&&remaining>0,'deadline');state.expiry=setTimeout(()=>{firstFailure(state,new Refusal('deadline'));void closeCase(state).catch(()=>{});},remaining);
  const {chromium}=await active(state,()=>import('playwright'));const executable=await active(state,()=>realpath(chromium.executablePath()));need(executable.includes('/chromium-')&&!/headless.shell/i.test(executable),'browser');state.executableDigest32=digest(await active(state,()=>readBounded(executable,512*1024*1024)));
  const previous=await active(state,()=>endpoint(saved.value.profile));need(!state.closed&&!state.failed,'canceled');const umask=process.umask(0o077);
  try{need(!state.closed&&!state.failed,'canceled');state.child=spawn(executable,browserArguments(saved.value.profile,saved.extensionDirectory),{detached:true,stdio:['ignore','ignore','ignore'],env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,LANG:'C',LC_ALL:'C'}});}finally{process.umask(umask);}
  state.childClosed=new Promise(resolve=>{state.child.once('close',(code,signal)=>{state.directTerminal=true;state.exitCode=code;state.exitSignal=signal;unexpectedTerminal(state);resolve();});state.child.once('error',error=>{firstFailure(state,error);});});
  state.group=createOwnedGroupObserver(()=>{try{process.kill(-state.child.pid,0);return true;}catch(error){if(error?.code==='ESRCH')return false;throw error;}});
  const until=performance.now()+20000;let found;
  while(!found){need(!state.closed&&!state.failed&&!state.directTerminal&&performance.now()<until,'browser');const next=await active(state,()=>endpoint(saved.value.profile));if(next&&(!previous||next.stamp!==previous.stamp))found=next;else await delay(20);}
  state.connecting=own(state,()=>chromium.connectOverCDP(ownedChromiumEndpoint(found.bytes.toString('utf8')),{timeout:10000,isLocal:true}));state.browser=await state.connecting;state.browser.on('disconnected',()=>unexpectedTerminal(state));need(!state.closed&&!state.failed,'canceled');
  const contexts=state.browser.contexts();need(contexts.length===1,'page');state.context=contexts[0];need(state.context.pages().length===0,'page');
  let worker=state.context.serviceWorkers()[0];if(!worker)worker=await active(state,()=>state.context.waitForEvent('serviceworker',{timeout:10000}));
  const identity=await active(state,()=>worker.evaluate(()=>({id:chrome.runtime.id,manifest:chrome.runtime.getManifest()})));
  need(state.context.serviceWorkers().length===1&&worker.url()==='chrome-extension://'+saved.policy.extensionId+'/background.js'&&identity.id===saved.policy.extensionId&&JSON.stringify(identity.manifest)===JSON.stringify(saved.manifest),'identity');state.origin='chrome-extension://'+identity.id;
  await active(state,()=>state.context.route('**/*',route=>pageRouteAllowed(route.request().url(),route.request().method(),saved,state.origin)?route.continue():(firstFailure(state,new Refusal('route')),route.abort())));
  await active(state,()=>state.context.routeWebSocket(url=>!saved.policy.relayUrls.includes(url.href),route=>{firstFailure(state,new Refusal('route'));route.close();}));
  state.page=await active(state,()=>state.context.newPage());need(state.context.pages().length===1&&state.context.pages()[0]===state.page,'page');
  state.context.on('page',page=>{if(page!==state.page){try{if(!state.fileInteraction?.claimAuxiliaryPage(page))firstFailure(state,new Refusal('page'));}catch(error){firstFailure(state,error);}}});state.page.on('framenavigated',frame=>{if(frame===state.page.mainFrame()&&!['about:blank',state.origin+'/popup.html'].includes(frame.url()))firstFailure(state,new Refusal('page'));});
  await active(state,()=>state.page.goto(state.origin+'/popup.html'));if(saved.recovery)await active(state,()=>prepareFirstLeaderSavedFilePage(state.page,state.context,state.controller.signal));await active(state,()=>state.page.bringToFront());const focus=await own(state,()=>state.page.waitForFunction(()=>document.visibilityState==='visible'&&document.hasFocus(),{},{timeout:10000}));try{need(!state.closed&&!state.failed,'canceled');}finally{await own(state,()=>focus.dispose());}
  password=await active(state,()=>privatePassword(state));state.password=password;password='';await active(state,()=>state.page.getByTestId('lockscreen-password-input').fill(casePassword(state)));await active(state,()=>state.page.getByTestId('lockscreen-unlock-btn').click());await active(state,()=>state.page.getByTestId('lockscreen-root').waitFor({state:'hidden',timeout:30000}));
  need(!state.closed&&!state.failed,'canceled');state.fixtureLoaded=true;const view=entryView(await active(state,()=>fixture(state.page,'prepare')));need(view.phase==='ready-to-create','entry');
  for(const action of ['create','prepare','publish'])await trustedAction(state,action);
  if(saved.recovery)await trustedReadyAction(state,'listen');
  await exportFirstNativeLeaderCase(caseRef);return caseRef;
 }catch(error){const prior=state.caught;firstFailure(state,error);const cleanup=prior?[error]:[];try{await closeCase(state);}catch(error){cleanup.push(error);}throw caseFailure(state,'entry',cleanup);}
 finally{password='';if(!saved.recovery||state.closed||state.failed)state.password='';}
}
function publicCase(input,saved) {
 const v=closed(input,['schema','kind','network','direction','case32','campaign32','allocationDigest32','clientSourceCommit40','source','descriptor','offer','proposal','discoveryRecipient33','relayUrls','publication','financialAuthority','stockReceiptVerified'],'entry');
 need(v.schema===1&&v.kind==='native-first-leader-public-case'&&v.network==='mainnet'&&v.direction==='LtcForWow'&&v.financialAuthority===false&&v.stockReceiptVerified===false&&v.clientSourceCommit40===saved.head,'entry');
 for(const key of ['case32','campaign32','allocationDigest32','discoveryRecipient33'])need(v[key]===saved.policy[key],'entry');
 const source=closed(v.source,['sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId'],'entry');
 need(Object.keys(source).every(key=>source[key]===saved.policy.source[key]),'entry');
 const descriptor=closed(v.descriptor,['schema','kdfVersion','codec','network','role','direction','walletScope32','approvalID32','approvalCommitment32','backendIdentity32','storeNamespace32'],'entry');
 need(descriptor.schema===1&&descriptor.kdfVersion===1&&descriptor.codec==='owned-offer-v2'&&descriptor.network==='mainnet'&&descriptor.role==='leader'&&descriptor.direction==='ltc-for-wow'&&descriptor.backendIdentity32===saved.policy.backend.identity32,'entry');
 for(const key of ['walletScope32','approvalID32','approvalCommitment32','backendIdentity32','storeNamespace32'])need(hex(descriptor[key]),'entry');
 const proposal=closed(v.proposal,Object.keys(saved.policy.proposal),'entry');need(Object.keys(proposal).every(key=>proposal[key]===saved.policy.proposal[key]),'entry');
 const offer=closed(v.offer,['schema','kind','digest32','eventId32','offerId28','sender33','route32','validUntil','proposal'],'entry');
 need(offer.schema===1&&offer.kind==='offer'&&hex(offer.digest32)&&hex(offer.eventId32)&&hex(offer.offerId28,56)&&/^(02|03)[0-9a-f]{64}$/.test(offer.sender33)&&hex(offer.route32)&&typeof offer.validUntil==='string'&&/^[1-9][0-9]{0,15}$/.test(offer.validUntil)&&Number(offer.validUntil)>Math.floor(Date.now()/1000),'entry');
 const terms=closed(offer.proposal,Object.keys(proposal).filter(key=>key!=='deadline'),'entry');need(Object.keys(terms).every(key=>terms[key]===proposal[key]),'entry');
 need(Array.isArray(v.relayUrls)&&v.relayUrls.length===saved.policy.relayUrls.length&&v.relayUrls.every((value,index)=>value===saved.policy.relayUrls[index]),'entry');
 const publication=closed(v.publication,['eventId32','outcome','relayAcknowledgements'],'entry');need(publication.eventId32===offer.eventId32&&['submitted','unknown'].includes(publication.outcome)&&Number.isSafeInteger(publication.relayAcknowledgements)&&publication.relayAcknowledgements>=0&&publication.relayAcknowledgements<=v.relayUrls.length,'entry');
 return Object.freeze({...v,source:Object.freeze(source),descriptor:Object.freeze(descriptor),proposal:Object.freeze(proposal),offer:Object.freeze({...offer,proposal:Object.freeze(terms)}),relayUrls:Object.freeze([...v.relayUrls]),publication:Object.freeze(publication)});
}
/** Rechecks the actual retained maker each time; returns only the closed controller public DTO. */
export async function exportFirstNativeLeaderCase(ref) {
 const state=cases.get(ref);need(state&&!state.closed&&!state.failed,'arguments');await verifyPrepared(state.saved);
 const value=await active(state,()=>fixture(state.page,'export'));return publicCase(value,state.saved);
}
const READY_PHASES=Object.freeze(['listening-connect','ack-prepared','awaiting-bid','bid-verified','leader-prepared','catalog-ready','accept-prepared','awaiting-msg3','recovery-prepared','store-ready','settlement-ready','watch-ready','file-save-ready','file-saving','file-reopen-ready','file-reopening','file-resume-ready','file-verifying','file-verified']);
async function readyRecoveryBuild(value,policy,head){
 const raw=await readBounded(value.recoveryBuild,4*1024*1024);need(digest(raw)===value.recoveryBuildSha256,'artifact');
 const v=closed(JSON.parse(raw),['schema','kind','purpose','sourceCommit','extensionDirectory','artifactDigest32','files','nativeAdmission','product','wallet','tools','inputs','scope'],'artifact');
 need(v.schema===1&&v.kind==='native-settlement-ready-archive-build'&&v.purpose==='ready-archive'&&v.sourceCommit===head&&v.extensionDirectory===join(dirname(value.recoveryBuild),'extension')&&hex(v.artifactDigest32),'artifact');
 const native=closed(v.nativeAdmission,['path','sha256'],'artifact');need(native.path===value.admission&&native.sha256===value.admissionSha256,'artifact');
 closed(v.product,['schema','selector','bindingsVersion','buildSourceCommit','admissionSha256','sourceManifestSha256','qualificationSha256','moduleSha256','wasmSha256','wasmBytes'],'artifact');closed(v.wallet,['javascriptDigest32','wasmDigest32'],'artifact');
 const admitted=await readRecoveryNativeProduct(value.admission,value.admissionSha256);
 need(Object.keys(admitted.metadata).every(key=>admitted.metadata[key]===v.product[key]),'artifact');
 need(v.product.schema===1&&v.product.bindingsVersion==='0.2.121'&&v.product.admissionSha256===value.admissionSha256&&hex(v.product.qualificationSha256)&&Number.isSafeInteger(v.product.wasmBytes)&&v.product.wasmBytes>0&&v.product.wasmBytes<=16*1024*1024&&hex(v.wallet.javascriptDigest32),'artifact');
 need(v.product.moduleSha256===policy.source.productGlueDigest32&&v.product.wasmSha256===policy.source.productWasmDigest32&&v.product.buildSourceCommit===policy.source.sourceCommit40&&v.product.sourceManifestSha256===policy.source.nativeInputsDigest32&&v.wallet.wasmDigest32===policy.source.walletWasmDigest32,'artifact');
 need(Array.isArray(v.inputs)&&v.inputs.length>0&&v.inputs.length<=1024&&Array.isArray(v.tools)&&v.tools.length>0&&v.tools.length<=16,'artifact');
 for(const row of v.inputs){closed(row,['path','sha256'],'artifact');need(absolute(row.path)&&row.path.startsWith(ROOT+'/')&&!relative(ROOT,row.path).split('/').some(part=>!part||part.startsWith('.'))&&(['Cargo.toml','Cargo.lock','scripts/lib/native-settlement-recovery-browser.mjs'].includes(relative(ROOT,row.path))||relative(ROOT,row.path).startsWith('packages/')||relative(ROOT,row.path).startsWith('crates/'))&&hex(row.sha256),'artifact');need(digest(await readBounded(row.path,32*1024*1024))===row.sha256,'artifact');}
 const toolPaths=new Set(await Promise.all([realpath(process.execPath),...['vite','vite/package.json','tsx/esm/api'].map(name=>realpath(require.resolve(name)))]));
 for(const row of v.tools){closed(row,['path','bytes','sha256'],'artifact');need(absolute(row.path)&&toolPaths.delete(row.path)&&hex(row.sha256)&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=512*1024*1024,'artifact');const bytes=await readBounded(row.path,512*1024*1024);need(bytes.length===row.bytes&&digest(bytes)===row.sha256,'artifact');}
 need(toolPaths.size===0,'artifact');const actual=await inventory(v.extensionDirectory);need(actual.digest32===v.artifactDigest32&&JSON.stringify(actual.files)===JSON.stringify(v.files),'artifact');return Object.freeze(v);
}
const readyPrompts=Object.freeze({
 answer:[['protocol-stage-confirm','Prepare the matching ACK','Prepare one matching local ACK.']],
 ack:[['protocol-stage-confirm','Publish the cached ack messages','Publish the approved cached ack messages to the selected relays.']],
 leader:[['protocol-leader-confirm','Prepare local swap graph','Prepare the approved local swap graph. No transaction will be signed or sent.']],
 catalog:[['protocol-stage-confirm','Enroll local swap recovery storage','Create the local encrypted recovery catalog. This does not enable funding.']],
 accept:[['protocol-stage-confirm','Prepare the matching Accept and proof messages','Prepare the original swap messages. No relay will be contacted.']],
 'publish-accept':[['protocol-stage-confirm','Publish the cached accept messages','Publish the approved cached accept messages to the selected relays.']],
 recovery:[['protocol-stage-confirm','Prepare the retained recovery checkpoint','Prepare only the original swap recovery checkpoint. Funding remains disabled.']],
 store:[['protocol-stage-confirm','Create encrypted swap settlement storage','Create the encrypted settlement store. No funds will move.']],
 settlement:[['protocol-stage-confirm','Read the WOW sweep fee quote','Read the selected WOW fee quote for this exact maker swap.'],['settlement-approve','Prepare P2P swap','Prepare this swap and its recovery data. Funding requires a separate approval.']],
 watch:[['settlement-approve','Register swap monitoring','Register swap monitoring']],
 'file-prepare':[['settlement-approve','Save swap recovery backup','Create the encrypted recovery backup for this swap.']],
 'file-resume':[[null,null,'Verify the saved recovery file for this swap.']],
});
const readyEnds=Object.freeze({listen:'listening-connect',answer:'ack-prepared',ack:'awaiting-bid',verify:'bid-verified',leader:'leader-prepared',catalog:'catalog-ready',accept:'accept-prepared','publish-accept':'awaiting-msg3',recovery:'recovery-prepared',store:'store-ready',settlement:'settlement-ready',watch:'watch-ready','file-prepare':'file-save-ready','file-resume':'file-verified','resume-original':'file-verified'});
async function trustedReadyAction(state,action){
 need(Object.hasOwn(readyEnds,action),'entry');const expected=readyPrompts[action]??[];
 const clicked=action==='file-resume'?'ready-backup-file-resume':'first-native-leader-'+action;
 await active(state,()=>state.page.getByTestId(clicked).click());let at=0,approved=false,lastPasswordDescription;
 const end=Number(state.saved.policy.proposal.deadline)*1000;
 for(;;){
  need(!state.closed&&!state.failed&&Date.now()<end,'deadline');const view=entryView(await active(state,()=>fixture(state.page,'view')));
  if(view.phase==='failed'||view.phase==='closed')throw entryRefusal(view);
  if(view.phase===readyEnds[action]&&!view.busy){need(at===expected.length,'prompt');return;}
  const next=expected[at],input=state.page.getByTestId('operation-password');
  if(next){
   if(next[0]&&!approved){const confirm=state.page.getByTestId(next[0]);if(await active(state,()=>confirm.isVisible())){need(await active(state,()=>confirm.evaluate(node=>node.closest('[role="dialog"]')?.querySelector('h2')?.textContent))===next[1],'prompt');await active(state,()=>confirm.click());approved=true;}}
   if(await active(state,()=>input.isVisible())){need((approved||next[0]===null)&&await active(state,()=>input.isEditable()),'prompt');const description=await active(state,()=>input.evaluate(node=>node.closest('form')?.querySelector('p')?.textContent));if(description===lastPasswordDescription){await delay(10);continue;}need(description===next[2],'prompt');await active(state,()=>input.fill(casePassword(state)));await active(state,()=>state.page.getByTestId('operation-password-confirm').click());lastPasswordDescription=next[2];at++;approved=false;}
  }else if(await active(state,()=>input.isVisible()))need(await active(state,()=>input.evaluate(node=>node.closest('form')?.querySelector('p')?.textContent))===lastPasswordDescription,'prompt');
  await delay(10);
 }
}
async function waitReadyControl(state,name){
 for(;;){need(!state.closed&&!state.failed&&Date.now()<Number(state.saved.policy.proposal.deadline)*1000,'deadline');const view=entryView(await active(state,()=>fixture(state.page,'view')));if(view.phase==='failed'||view.phase==='closed')throw entryRefusal(view);if(await active(state,()=>state.page.getByTestId('first-native-leader-'+name).isVisible()))return;await delay(25);}
}
async function readFirstLeaderSavedCiphertext(state,file){
 const path=join(state.readyDirectory,'saved-recovery.smkr');let handle,bytes,caught=false,primary;const cleanup=[];
 try{
  const before=await lstat(path,{bigint:true});const valid=v=>v.isFile()&&v.nlink===1n&&v.uid===BigInt(process.getuid())&&(v.mode&0o7777n)===0o600n&&v.size>0n&&v.size<=32n*1024n*1024n;
  need(valid(before)&&digest(path)===file.pathDigest32,'artifact');handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);const actual=await handle.stat({bigint:true});need(valid(actual)&&actual.dev===before.dev&&actual.ino===before.ino,'artifact');
  bytes=Buffer.alloc(Number(actual.size));let offset=0;while(offset<bytes.length){const result=await handle.read(bytes,offset,bytes.length-offset,offset);need(result.bytesRead>0,'artifact');offset+=result.bytesRead;}
  const extra=Buffer.alloc(1);try{need((await handle.read(extra,0,1,offset)).bytesRead===0,'artifact');}finally{extra.fill(0);}
  for(const current of [await handle.stat({bigint:true}),await lstat(path,{bigint:true})])need(valid(current)&&['dev','ino','size','mtimeNs','ctimeNs'].every(key=>current[key]===actual[key]),'artifact');
  need(bytes.length===file.bytes&&digest(bytes)===file.digest32,'artifact');
 }catch(error){caught=true;primary=error;}try{await handle?.close();}catch(error){cleanup.push(error);}
 if(caught||cleanup.length){bytes?.fill(0);throw new Refusal('artifact',caught,primary,cleanup);}return bytes;
}
async function originalArchiveContext(state,archive,file){
 const serialized=Array.from(archive);
 try{const result=await active(state,()=>state.page.evaluate(async input=>{const bytes=Uint8Array.from(input);try{const entry=await import(chrome.runtime.getURL('native-first-leader.js'));try{return {ok:true,value:await entry.authenticateFirstLeaderSavedArchive(bytes)};}catch{return {ok:false,view:entry.nativeFirstLeaderView()};}}finally{bytes.fill(0);input.fill(0);}},serialized));
  if(Object.getOwnPropertyDescriptor(result,'ok')?.value===false)throw entryRefusal(entryView(closed(result,['ok','view'],'entry').view));const response=closed(result,['ok','value'],'entry');need(response.ok===true,'entry');
  const v=closed(response.value,['schema','kind','archiveDigest32','metadataDigest32','expected'],'entry');need(v.schema===1&&v.kind==='first-native-leader-saved-archive'&&v.archiveDigest32===file.digest32&&hex(v.metadataDigest32),'entry');
  const expected=closed(v.expected,['caseId','descriptorDigest32','source','metadataDigest32','backendUrl','apiStyle'],'entry');need(hex(expected.caseId)&&hex(expected.descriptorDigest32)&&expected.metadataDigest32===v.metadataDigest32&&expected.backendUrl===state.saved.policy.backend.url&&expected.apiStyle===state.saved.policy.backend.dialect&&Object.keys(state.saved.policy.source).every(key=>expected.source[key]===state.saved.policy.source[key]),'entry');return Object.freeze({...v,expected:Object.freeze(expected)});
 }finally{serialized.fill(0);}
}
function coldEntryResult(state,input){
 const marker=input&&typeof input==='object'?Object.getOwnPropertyDescriptor(input,'kind'):undefined;if(!marker||!('value'in marker)||marker.value!=='native-settlement-recovery-entry-refused')return input;
 const v=closed(input,['schema','kind','diagnostic'],'entry'),d=closed(v.diagnostic,['schema','kind','phase','stage','causeKind','cause'],'entry');
 need(v.schema===1&&d.schema===1&&d.kind==='native-settlement-recovery-entry-refusal'&&['import','verify','unavailable'].includes(d.phase)&&['entry-guard','core-backup','unknown'].includes(d.causeKind)&&typeof d.stage==='string'&&/^[a-z][a-z-]{0,63}$/.test(d.stage)&&typeof d.cause==='string'&&/^[a-z][a-z0-9_-]{0,95}$/.test(d.cause),'entry');
 const error=new Refusal('entry');failures.get(error).recoveryDiagnostic=Object.freeze(d);firstFailure(state,error);throw error;
}
async function verifyFirstLeaderColdArchive(state,archive,context){
 const build=await active(state,()=>readyRecoveryBuild(state.saved.value,state.saved.policy,state.saved.head)),directory=join(state.saved.value.out,'cold-recovery');await active(state,()=>absent(directory));await active(state,()=>mkdir(directory,{mode:0o700}));
 const acquired=await readyAcquire(state,()=>createNativeSettlementRecoverySupervisor({caseDirectory:directory,extensionDirectory:build.extensionDirectory,artifactDigest32:build.artifactDigest32}),value=>{state.recoveryOwner=value;},value=>value.close());
 const observations=[],terminals=[];
 for(const phase of ['import','verify']){
  let result;const terminal=await active(state,()=>acquired.runPhase(phase,async({page})=>{
   const serialized=Array.from(archive),input={archive:serialized,archiveDigest32:context.archiveDigest32,expected:context.expected,password:casePassword(state)};
   try{result=await own(state,()=>page.evaluate(async input=>{const bytes=Uint8Array.from(input.archive);let entry;try{entry=await import(chrome.runtime.getURL('recovery.js'));return await entry.runNativeSettlementRecovery({archive:bytes,archiveDigest32:input.archiveDigest32,expected:input.expected,password:input.password});}catch(error){return {schema:1,kind:'native-settlement-recovery-entry-refused',diagnostic:(typeof entry?.nativeSettlementRecoveryFailure==='function'?entry.nativeSettlementRecoveryFailure(error):undefined)??{schema:1,kind:'native-settlement-recovery-entry-refusal',phase:'unavailable',stage:'entry-evaluation',causeKind:'unknown',cause:'diagnostic-payload-withheld'}};}finally{bytes.fill(0);input.archive.fill(0);input.password='';}},input));result=coldEntryResult(state,result);}
   finally{serialized.fill(0);input.password='';}
  },receipt=>{terminals.push(receipt);}));
  need(terminal.ok===true&&terminal.workCompleted===true&&terminal.retirementUnknown===false&&terminal.pendingTasks===0&&terminal.profile?.retained===true&&terminal.process?.directChildTerminal===true&&terminal.process.groupAbsent===true&&terminal.process.cdpDisconnected===true,'retirement');
  result=closed(result,['schema','kind','phase','state','caseId','archiveDigest32','metadataDigest32','resourcesRetired',...(phase==='import'?['backendIdentity32']:['initialFundingBindingRefused','fundingWindowRefused'])],'entry');
  need(result.schema===1&&result.kind==='native-settlement-ready-archive-recovery'&&result.phase===phase&&result.state===(phase==='import'?'imported-awaiting-historical-verification':'historical-readonly-verified')&&result.caseId===context.expected.caseId&&result.archiveDigest32===context.archiveDigest32&&result.metadataDigest32===context.metadataDigest32&&result.resourcesRetired===true,'entry');
  if(phase==='import'){const {settlementBackendIdentity}=await require('tsx/esm/api').tsImport(pathToFileURL(join(ROOT,'packages/core/dist/swaps/basicswap/settlement-runtime.js')).href,pathToFileURL(join(ROOT,'packages/e2e/scripts/basicswap-native-first-leader.mjs')).href);need(result.backendIdentity32===settlementBackendIdentity(context.expected.backendUrl,context.expected.apiStyle),'entry');}
  else need(result.initialFundingBindingRefused===true&&result.fundingWindowRefused===true,'entry');observations.push(Object.freeze(result));
 }
 await acquired.close();return Object.freeze({observations:Object.freeze(observations),terminals:Object.freeze(terminals)});
}
function fileInteractionFailure(state,error){
 const first=!state.caught;firstFailure(state,error);
 if(first){let diagnostic;try{diagnostic=readyBackupFailureDiagnostic(error);}catch{diagnostic=Object.freeze([{stage:'primary',kind:'unknown',cause:'unreadable-diagnostic'}]);}state.cause=Object.freeze({...state.cause,fileDiagnostic:diagnostic});}
 // This parent is not registered in state.pending, so retirement cannot self-join.
 void closeCase(state).catch(()=>{});
}
/** One continuation of the actual case object. No supplied maker, wire, wallet or approval data. */
export async function continueFirstNativeLeaderReady(ref){
 const state=cases.get(ref);need(state&&!state.closed&&!state.failed&&state.saved.recovery&&!state.readyClaimed,'arguments');state.readyClaimed=true;
 let archive,result,closing;const cleanup=[];
 try{
  await active(state,()=>verifyPrepared(state.saved));state.readyDirectory=join(state.saved.value.out,'ready');await active(state,()=>absent(state.readyDirectory));await active(state,()=>mkdir(state.readyDirectory,{mode:0o700}));
  const initial=entryView(await active(state,()=>fixture(state.page,'view')));if(initial.phase==='published')await trustedReadyAction(state,'listen');else need(initial.phase==='listening-connect','entry');await waitReadyControl(state,'answer');await trustedReadyAction(state,'answer');await trustedReadyAction(state,'ack');await waitReadyControl(state,'verify');
  for(const action of ['verify','leader','catalog','accept','publish-accept'])await trustedReadyAction(state,action);
  await waitReadyControl(state,'recovery');for(const action of ['recovery','store','settlement','watch'])await trustedReadyAction(state,action);
  state.fileInteraction=createFirstLeaderSavedFileInteraction(state.page,state.context,state.origin,state.readyDirectory,state.controller.signal,state.origin+'/popup.html');
  const interaction=own(state,()=>state.fileInteraction.run());void interaction.catch(error=>fileInteractionFailure(state,error));
  await trustedReadyAction(state,'file-prepare');
  // File interaction owns Save/Reopen/Resume clicks. The runner owns only the fresh verification password dialog.
  const verifyPrompt=readyPrompts['file-resume'][0];let verified=false,verificationPasswordSubmitted=false;
  while(!verified){need(!state.closed&&!state.failed,'canceled');const view=entryView(await active(state,()=>fixture(state.page,'view')));if(view.phase==='failed'||view.phase==='closed')throw entryRefusal(view);
   if(view.phase==='file-verified'&&!view.busy){need(verificationPasswordSubmitted,'prompt');verified=true;break;}
   const input=state.page.getByTestId('operation-password');if(!verificationPasswordSubmitted&&await active(state,()=>input.isVisible())){need(await active(state,()=>input.evaluate(node=>node.closest('form')?.querySelector('p')?.textContent))===verifyPrompt[2],'prompt');await active(state,()=>input.fill(casePassword(state)));await active(state,()=>state.page.getByTestId('operation-password-confirm').click());verificationPasswordSubmitted=true;}
   await delay(10);
  }
  const saved=await active(state,()=>interaction);await state.fileInteraction.close();archive=await readyAcquire(state,()=>readFirstLeaderSavedCiphertext(state,saved.file),value=>{state.archive=value;},value=>{value.fill(0);if(state.archive===value)state.archive=undefined;});
  const context=await originalArchiveContext(state,archive,saved.file),cold=await verifyFirstLeaderColdArchive(state,archive,context);
  await active(state,()=>state.page.bringToFront());const ready=await active(state,()=>fixture(state.page,'ready-view'));
  if(ready.originalForegroundSuspended)await trustedReadyAction(state,'resume-original');
  const final=await active(state,()=>fixture(state.page,'ready-view'));need(final.fileVerified===true&&final.watchAcknowledged===true&&final.originalForegroundSuspended===false&&final.initialFundingAttempted===false&&final.financialAuthority===false,'entry');
  await active(state,()=>verifyPrepared(state.saved));
  result=Object.freeze({schema:1,kind:'first-native-leader-prefunding-ready',archiveDigest32:context.archiveDigest32,metadataDigest32:context.metadataDigest32,savedFileVerified:true,watchAcknowledged:true,sameOriginalMaker:true,coldHistoricalVerified:true,externalProcessBoundaryQualified:false,initialFundingAttempted:false,financialAuthority:false,cold});
 }catch(error){firstFailure(state,error);closing=closeCase(state);void closing.catch(()=>{});}
 if(!state.fundedClaimed||state.closed||state.failed)state.password='';archive?.fill(0);state.archive=undefined;
 for(const owner of [state.fileInteraction,state.recoveryOwner])if(owner)try{await owner.close();}catch(error){cleanup.push(error);firstFailure(state,error);closing??=closeCase(state);void closing.catch(()=>{});}
 if(!state.closed&&!state.failed&&!cleanup.length)try{
  await active(state,()=>verifyPrepared(state.saved));const final=await active(state,()=>fixture(state.page,'ready-view'));
  need(cases.get(ref)===state&&!state.closed&&!state.failed&&!state.controller.signal.aborted&&final.fileVerified===true&&final.watchAcknowledged===true&&final.originalForegroundSuspended===false&&final.initialFundingAttempted===false&&final.financialAuthority===false,'entry');
 }catch(error){firstFailure(state,error);closing=closeCase(state);void closing.catch(()=>{});}
 if(state.closed||state.failed||state.caught||cleanup.length){
  closing??=closeCase(state);try{await closing;}catch(error){cleanup.push(error);}throw caseFailure(state,'entry',cleanup);
 }
 need(cases.get(ref)===state&&!state.closed&&!state.failed&&!state.controller.signal.aborted&&result,'canceled');state.readyCompleted=true;state.stage='ready-complete';return result;

}


const economicPrompts=Object.freeze({
 fund:['Fund P2P swap','Fund the approved LTC/WOW swap.'],
 'retry-funding':['Retry saved funding transaction','Retry only the saved funding transaction.'],
 'publish-msg4':['Send swap funding proof','Send swap funding proof'],'retry-msg4':['Send swap funding proof','Send swap funding proof'],
 'observe-wow':['Check the WOW deposit','Check the WOW deposit'],
 'release-msg5':['Authorize the swap claim','Authorize the swap claim'],'retry-msg5':['Authorize the swap claim','Authorize the swap claim'],
 'prepare-wow-sweep':['Prepare the WOW claim','Prepare the WOW claim'],
 'wow-sweep':['Send the WOW claim','Send the WOW claim'],'retry-wow-sweep':['Send the WOW claim','Send the WOW claim'],
 refund:['Send the LTC refund','Send the LTC refund'],'retry-refund':['Send the LTC refund','Send the LTC refund'],
 'refund-spend':['Complete the LTC refund','Complete the LTC refund'],'retry-refund-spend':['Complete the LTC refund','Complete the LTC refund'],
});
function economicView(input){
 const v=closed(input,['schema','kind','session32','lockTransaction32','fundingAttempted','funding','nativeFundingObserved','effects'],'entry');
 need(v.schema===1&&v.kind==='first-native-leader-economic'&&hex(v.session32)&&hex(v.lockTransaction32)&&v.fundingAttempted===true&&typeof v.nativeFundingObserved==='boolean'&&Array.isArray(v.effects)&&v.effects.length<=5,'entry');
 let funding=null;if(v.funding!==null){funding=closed(v.funding,['state','transaction32'],'entry');need(['submitted','unknown'].includes(funding.state)&&funding.transaction32===v.lockTransaction32,'entry');funding=Object.freeze(funding);}
 const kinds=new Set();const effects=v.effects.map(input=>{const row=closed(input,['kind','state','attempts'],'entry');need(['msg4','msg5','refund','refund-spend','wow-sweep'].includes(row.kind)&&!kinds.has(row.kind)&&['prepared','intent','submitted','unknown','confirmed'].includes(row.state)&&Number.isSafeInteger(row.attempts)&&row.attempts>=0,'entry');kinds.add(row.kind);return Object.freeze(row);});
 return Object.freeze({...v,funding,effects:Object.freeze(effects)});
}
async function economicReceipt(state,action){
 const view=economicView(await active(state,()=>fixture(state.page,'economic-view')));
 if(state.economicIdentity)need(view.session32===state.economicIdentity.session32&&view.lockTransaction32===state.economicIdentity.lockTransaction32,'entry');
 else state.economicIdentity=Object.freeze({session32:view.session32,lockTransaction32:view.lockTransaction32});
 const receipt=Object.freeze({schema:1,action,observedAt:Date.now(),case32:state.saved.policy.case32,
  sourceCommit40:state.saved.head,artifactDigest32:state.saved.inventory.digest32,...view,kind:'first-native-leader-economic-observation',confirmation:'not-inferred',settlementQualified:false});
 const sequence=(state.economicReceiptSequence??0)+1;state.economicReceiptSequence=sequence;
 await active(state,()=>writeNew(join(state.readyDirectory,'economic-'+String(sequence).padStart(4,'0')+'.json'),Buffer.from(JSON.stringify(receipt)+'\n')));return receipt;
}
async function trustedEconomicAction(state,action,transaction){
 need(Object.hasOwn(economicPrompts,action)&&!state.economicBusy,'arguments');state.economicBusy=true;state.stage='economic-'+action;
 try{
  await active(state,()=>verifyPrepared(state.saved));
  const selected={action,...(transaction===undefined?{}:{transaction})};
  const result=await active(state,()=>state.page.evaluate(async input=>{const module=await import(chrome.runtime.getURL('native-first-leader.js'));try{module.prepareFirstLeaderEconomicAction(input.action,input.transaction);return {ok:true,value:module.nativeFirstLeaderView()};}catch{return {ok:false,view:module.nativeFirstLeaderView()};}},selected));
  if(result?.ok!==true)throw entryRefusal(entryView(result.view));need(entryView(result.value).phase==='economic-action-ready','entry');
  await active(state,()=>state.page.getByTestId('first-native-leader-economic').click());const [heading,password]=economicPrompts[action];let approved=false,authenticated=false;
  const end=Math.min(Number(state.saved.policy.proposal.deadline)*1000,Date.now()+120000);
  for(;;){
   need(!state.closed&&!state.failed&&Date.now()<end,'deadline');const view=entryView(await active(state,()=>fixture(state.page,'view')));
   if(view.phase==='failed'||view.phase==='closed')throw entryRefusal(view);
   if(view.phase==='economic-ready'&&!view.busy){need(approved&&authenticated,'prompt');return await economicReceipt(state,action);}
   const confirm=state.page.getByTestId('settlement-approve'),input=state.page.getByTestId('operation-password');
   if(!approved&&await active(state,()=>confirm.isVisible())){need(await active(state,()=>confirm.evaluate(node=>node.closest('[role="dialog"]')?.querySelector('h2')?.textContent))===heading,'prompt');await active(state,()=>confirm.click());approved=true;}
   if(!authenticated&&await active(state,()=>input.isVisible())){need(approved&&await active(state,()=>input.isEditable()),'prompt');need(await active(state,()=>input.evaluate(node=>node.closest('form')?.querySelector('p')?.textContent))===password,'prompt');await active(state,()=>input.fill(casePassword(state)));await active(state,()=>state.page.getByTestId('operation-password-confirm').click());authenticated=true;}
   await delay(20);
  }
 }catch(error){firstFailure(state,error);const cleanup=[];try{await closeCase(state);}catch(error){cleanup.push(error);}throw caseFailure(state,'entry',cleanup);}
 finally{state.economicBusy=false;}
}
/** Exact original case only. Every effect still requires its native grant and trusted wallet approval. */
export async function continueFirstNativeLeaderFunded(ref){
 const state=cases.get(ref);need(state&&!state.closed&&!state.failed&&state.saved.recovery&&!state.readyClaimed&&!state.fundedClaimed,'arguments');
 need(state.saved.policy.backend.dialect==='namespaced','policy-unavailable');
 state.fundedClaimed=true;
 try{
  const ready=await continueFirstNativeLeaderReady(ref);need(state.readyCompleted&&!state.closed&&!state.failed&&cases.get(ref)===state,'canceled');
  // Routing is opened only for this claimed exact case after the original encrypted file is verified.
  state.saved.fundedSelected=true;
  let monitor;
  return Object.freeze({
   readyEvidence:()=>{need(!state.closed&&!state.failed&&cases.get(ref)===state,'canceled');return ready;},
   fundLock:()=>trustedEconomicAction(state,'fund'),retryFundingIntent:()=>trustedEconomicAction(state,'retry-funding'),
   publishMsg4:(retry=false)=>trustedEconomicAction(state,retry?'retry-msg4':'publish-msg4'),
   observeWowDeposit:transaction=>{need(hex(transaction),'arguments');return trustedEconomicAction(state,'observe-wow',transaction);},
   releaseMsg5:(retry=false)=>trustedEconomicAction(state,retry?'retry-msg5':'release-msg5'),
   prepareWowSweep:()=>trustedEconomicAction(state,'prepare-wow-sweep'),
   publishRecovery:(kind,retry=false)=>{need(['wow-sweep','refund','refund-spend'].includes(kind),'arguments');return trustedEconomicAction(state,(retry?'retry-':'')+kind);},
   observe:()=>{need(!state.economicBusy,'arguments');return active(state,()=>economicReceipt(state,'observe')).catch(async error=>{if(!state.closed){firstFailure(state,error);const cleanup=[];try{await closeCase(state);}catch(error){cleanup.push(error);}throw caseFailure(state,'entry',cleanup);}throw error;});},
   // Monitoring records local native state; chain reads and effects remain explicit actions.
   monitor:()=>{need(!monitor,'arguments');monitor=active(state,async()=>{let observations=0;while(!state.closed&&!state.failed&&observations<3600){if(state.economicIdentity&&!state.economicBusy){await economicReceipt(state,'monitor');observations++;}await delay(1000);}}).catch(async error=>{if(!state.closed){firstFailure(state,error);const cleanup=[];try{await closeCase(state);}catch(error){cleanup.push(error);}throw caseFailure(state,'entry',cleanup);}throw error;});void monitor.catch(()=>{});return monitor;},
   close:()=>closeCase(state),
  });
 }catch(error){firstFailure(state,error);try{await closeCase(state);}catch{}throw caseFailure(state,'entry');}
}

export function closeFirstNativeLeaderCase(ref) {const state=cases.get(ref);need(state,'arguments');return closeCase(state);}
export async function main(args=process.argv.slice(2),env=process.env) {const ref=await prepareFirstNativeLeader(admitFirstNativeLeader(args,env));const saved=preparations.get(ref);return Object.freeze({schema:1,state:'prepared-not-executed',sourceCommit40:saved.head,artifactDigest32:saved.inventory.digest32});}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().then(value=>process.stdout.write(JSON.stringify(value)+'\n'),error=>{process.stderr.write(JSON.stringify(nativeFirstLeaderFailure(error))+'\n');process.exitCode=1;});
