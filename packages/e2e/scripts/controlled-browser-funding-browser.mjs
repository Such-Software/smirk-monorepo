/** Retained-profile browser lifetime. No profile creation, password, keys or budget. */
import { spawn,execFile,spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createOwnedGroupObserver, ownedChromiumEndpoint, sameOwnedChromiumProfile } from './basicswap-native-maker-session.mjs';
import { isBoundRuntimeReview, PRIVATE_P8_READINESS_MS } from './native-p8-live-policy.mjs';
const need = (value, cause) => { if (!value) throw Error(cause); };
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
const bound = async (work,ms,cause) => { let timer; try { return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(cause)),ms);})]); } finally { clearTimeout(timer); } };
/** WHATWG URL.origin is "null" for extension URLs in Node. Bind the actual scheme and host. */
export function fundingExtensionRequestAllowed(raw,extensionId){
 if(typeof raw!=='string'||typeof extensionId!=='string'||!(/^[a-p]{32}$/).test(extensionId))return false;
 try{const url=new URL(raw);return url.protocol==='chrome-extension:'&&url.hostname===extensionId&&!url.username&&!url.password&&!url.port;}catch{return false;}
}
export async function retainedFundingProfileIdentity(path) {
 need(typeof path === 'string' && isAbsolute(path) && resolve(path) === path && !/[\x00-\x1f\x7f]/.test(path),'funding_profile_path');
 for(let parent=path;;parent=dirname(parent)){const row=await lstat(parent);need(row.isDirectory()&&!row.isSymbolicLink()&&[0,process.getuid()].includes(row.uid)&&(!(row.mode&0o022)||['/tmp','/private/tmp'].includes(parent)&&row.uid===0&&(row.mode&0o1000)),'funding_profile_ancestor_custody');if(dirname(parent)===parent)break;}
 const info = await lstat(path,{bigint:true});
 need(info.isDirectory() && !info.isSymbolicLink() && info.uid === BigInt(process.getuid()) && (info.mode & 0o7777n) === 0o700n
  && await realpath(path) === path,'funding_profile_custody');
 return Object.freeze({directory:true,symbolicLink:false,device:String(info.dev),inode:String(info.ino),birthNs:String(info.birthtimeNs)});
}
async function endpoint(profile) {
 const path = join(profile,'DevToolsActivePort'); let info;
 try { info = await lstat(path,{bigint:true}); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
 need(info.isFile() && !info.isSymbolicLink() && info.uid === BigInt(process.getuid()) && info.nlink === 1n && !(info.mode & 0o077n) && info.size > 0n && info.size <= 256n,'funding_browser_endpoint_custody');
 const file = await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try {
  const bytes = Buffer.alloc(257); let count=0;
  while(count<bytes.length) { const row=await file.read(bytes,count,bytes.length-count,null);if(!row.bytesRead)break;count+=row.bytesRead; }
  const after=await file.stat({bigint:true});
  need(count===Number(info.size) && ['dev','ino','uid','mode','nlink','size','mtimeNs','ctimeNs'].every(key=>info[key]===after[key]),'funding_browser_endpoint_changed');
  return {url:ownedChromiumEndpoint(bytes.subarray(0,count).toString('utf8')),stamp:String(info.mtimeNs)+':'+String(info.ctimeNs)};
 } finally { await file.close(); }
}
async function executableDigest(path) {
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try {
  const before=await file.stat({bigint:true});need(before.isFile() && before.size>0n && before.size<=512n*1024n*1024n && [0n,BigInt(process.getuid())].includes(before.uid) && !(before.mode&0o022n),'funding_browser_executable_custody');
  const hash=createHash('sha256'),bytes=Buffer.alloc(1024*1024);let remaining=Number(before.size);
  while(remaining){const row=await file.read(bytes,0,Math.min(bytes.length,remaining),null);need(row.bytesRead>0,'funding_browser_executable_short_read');hash.update(bytes.subarray(0,row.bytesRead));remaining-=row.bytesRead;}
  const extra=await file.read(bytes,0,1,null),after=await file.stat({bigint:true});need(extra.bytesRead===0 && ['dev','ino','uid','mode','nlink','size','mtimeNs','ctimeNs'].every(key=>before[key]===after[key]),'funding_browser_executable_changed');
  return hash.digest('hex');
 } finally {await file.close();}
}
/** Public local image observation for a separately reviewed locked-preflight plan. */
export async function observedFundingBrowserExecutable(chromium) {
 const path=await realpath(chromium.executablePath());return Object.freeze({path,sha256:await executableDigest(path)});
}
/** Read only public process metadata of the browser this owner just spawned. */
export async function fundingBrowserProcessIdentity(pid) {
 need(Number.isSafeInteger(pid)&&pid>1,'funding_browser_process_identity');
 if(process.platform==='linux'){
  const file=await open('/proc/'+pid+'/stat',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const info=await file.stat(),bytes=Buffer.alloc(8193),row=await file.read(bytes,0,bytes.length,0);
   need(info.uid===process.getuid()&&row.bytesRead>0&&row.bytesRead<bytes.length,'funding_browser_process_metadata');
   const raw=bytes.subarray(0,row.bytesRead).toString('utf8'),end=raw.lastIndexOf(')'),parts=raw.slice(end+2).trim().split(/\s+/);
   need(raw.startsWith(String(pid)+' (')&&end>0&&parts.length>19&&!['Z','X'].includes(parts[0])
    &&Number(parts[1])===process.pid&&Number(parts[2])===pid&&Number(parts[3])===pid&&/^[1-9][0-9]*$/.test(parts[19]),'funding_browser_process_metadata');
   return Object.freeze({uid:info.uid,startKind:'linux-proc-start-ticks',start:parts[19]});
  }finally{await file.close();}
 }
 need(process.platform==='darwin','funding_browser_platform');
 const {stdout}=await promisify(execFile)('/bin/ps',['-p',String(pid),'-o','uid=,ppid=,pgid=,lstart='],{encoding:'utf8',timeout:1000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
 const match=/^\s*(\d+)\s+(\d+)\s+(\d+)\s+([A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d\d:\d\d:\d\d \d{4})\s*$/.exec(stdout);
 need(match&&Number(match[1])===process.getuid()&&Number(match[2])===process.pid&&Number(match[3])===pid,'funding_browser_process_metadata');
 return Object.freeze({uid:Number(match[1]),startKind:'darwin-ps-lstart',start:match[4]});
}
/** Darwin can return EPERM for a group containing only unreaped zombies.
 * Positive metadata means PRESENT, never absent. Only signal-0 ESRCH proves absence.
 * ps -g selects process-group leaders in the explicit non-legacy command mode.
 */
export function ownedZombieFundingGroup(raw,processGroup,uid) {
 need(Number.isSafeInteger(processGroup)&&processGroup>1&&Number.isSafeInteger(uid)&&uid>=0,'funding_browser_group_metadata_binding');
 need(typeof raw==='string'&&Buffer.byteLength(raw)>0&&Buffer.byteLength(raw)<=8192&&raw.endsWith('\n'),'funding_browser_group_metadata');
 const rows=raw.trim().split('\n'),seen=new Set();
 need(rows.length>0&&rows.length<=128,'funding_browser_group_metadata');
 for(const row of rows){
  const match=/^[ \t]*(0|[1-9][0-9]*)[ \t]+([1-9][0-9]*)[ \t]+([1-9][0-9]*)[ \t]+(Z[+<>AELNSsVWX]*)[ \t]*$/.exec(row);
  need(match&&Number.isSafeInteger(Number(match[2]))&&Number(match[2])>1&&Number(match[1])===uid&&Number(match[3])===processGroup&&!seen.has(match[2]),'funding_browser_group_not_proven_owned_zombies');
  seen.add(match[2]);
 }
 return true;
}
export function probeFundingBrowserGroup(processGroup,{platform=process.platform,uid=process.getuid(),kill=process.kill,readMetadata=spawnSync}={}) {
 need(Number.isSafeInteger(processGroup)&&processGroup>1,'funding_browser_process_identity');
 try{kill(-processGroup,0);return true;}catch(error){
  if(error.code==='ESRCH')return false;
  if(platform!=='darwin'||error.code!=='EPERM')throw error;
  const result=readMetadata('/bin/ps',['-g',String(processGroup),'-o','uid=,pid=,pgid=,stat='],
   {encoding:'utf8',timeout:1000,maxBuffer:8192,stdio:['ignore','pipe','pipe'],env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C',COMMAND_MODE:'unix2003'}});
  // The last zombie can be reaped between EPERM and ps. Empty ps output is
  // not absence: require a fresh signal-0 result on the same owned group.
  if(result&&!result.error&&result.status===1&&result.signal===null&&result.stdout===''&&result.stderr===''){
   try{kill(-processGroup,0);return true;}catch(current){if(current.code==='ESRCH')return false;throw error;}
  }
  need(result&&!result.error&&result.status===0&&result.signal===null&&result.stderr==='', 'funding_browser_group_metadata_unavailable');
  return ownedZombieFundingGroup(result.stdout,processGroup,uid);
 }
}
/** Wait only for the already owned group; unknown or reappeared observations remain refusals. */
export async function waitForFundingBrowserGroupAbsence(group,timeoutMs) {
 const end=performance.now()+timeoutMs;
 for(;;){const observed=group.observe();if(!observed.known||!observed.present||performance.now()>=end)return observed;await delay(Math.min(25,Math.max(1,end-performance.now())));}
}
export function withRetainedFundingBrowser(options,work,observeRetirement){
 return retainedBrowser(options,work,observeRetirement,300000);
}
/** The separately admitted Alice case needs a bounded full product session.
 * Retirement and retained-profile custody are identical to the original owner. */
export function withPrivateAliceP8Browser(review,options,work,observeRetirement){
 need(isBoundRuntimeReview(review),'p8_browser_review_not_admitted');
 need(options.profile===review.profile&&options.extension===review.artifactDirectory&&options.expectedExtensionId===review.extensionId,'p8_browser_review_binding');
 need(Number.isSafeInteger(options.workTimeoutMs)&&options.workTimeoutMs<=14400000&&Date.now()+options.workTimeoutMs<=review.validUntil,'p8_browser_session_bound');
 return retainedBrowser(options,work,observeRetirement,14400000,review.validUntil);
}
async function retainedBrowser({chromium,profile,extension,expectedProfile,expectedExtensionId,expectedExecutableSha256,observeProcess,signal,workTimeoutMs=30000},work,observeRetirement,maximumMs,expiresAt=null) {
 const startupMs=expiresAt===null?10000:PRIVATE_P8_READINESS_MS;
 const remaining=maximum=>expiresAt===null?maximum:Math.min(maximum,Math.max(1,expiresAt-Date.now()));
 const startup=async (operation,cause)=>{
  try{return await operation();}
  catch(error){if(expiresAt!==null&&error?.name==='TimeoutError')throw Error(cause);throw error;}
 };
 need(['linux','darwin'].includes(process.platform),'funding_browser_platform');
 need(typeof expectedExtensionId==='string'&&/^[a-p]{32}$/.test(expectedExtensionId),'funding_original_extension_id_required');
 need(typeof observeRetirement==='function','funding_browser_retirement_observer_required');
 need(typeof observeProcess==='function','funding_browser_process_observer_required');
 need(typeof expectedExecutableSha256==='string'&&/^[0-9a-f]{64}$/.test(expectedExecutableSha256)&&/[1-9a-f]/.test(expectedExecutableSha256),'funding_browser_reviewed_executable_required');
 need(Number.isSafeInteger(workTimeoutMs)&&workTimeoutMs>=1000&&workTimeoutMs<=maximumMs,'funding_browser_work_bound');
 for(const [key,value]of Object.entries(process.env))if(value && (key.startsWith('VITE_')||['NODE_OPTIONS','DEBUG','PWDEBUG','PLAYWRIGHT_BROWSERS_PATH','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','CHROME_PATH','CHROMIUM_PATH','BW_SESSION','SUCH_FLEET_OPERATOR_CONTEXT'].includes(key)))throw Error('funding_browser_environment_override');
 const original=await retainedFundingProfileIdentity(profile);need(sameOwnedChromiumProfile(original,expectedProfile),'funding_original_profile_required');
 const extensionInfo=await lstat(extension);need(await realpath(extension)===extension&&extensionInfo.isDirectory()&&!extensionInfo.isSymbolicLink()&&[0,process.getuid()].includes(extensionInfo.uid)&&!(extensionInfo.mode&0o022),'funding_original_extension_required');
 try{await lstat(join(profile,'SingletonLock'));throw Error('funding_original_profile_busy');}catch(error){if(error.code!=='ENOENT')throw error;}
 const executable=await realpath(chromium.executablePath()),sha256=await executableDigest(executable);
 need(sha256===expectedExecutableSha256,'funding_browser_executable_changed');
 const previous=await endpoint(profile);let child,browser,group,processGroup=null,directTerminal=false,exitCode,exitSignal,closed,connect,workTask,workTerminal=false,processTask,processTerminal=false;
 let interrupted=false,primary,caught=false,value,retiring=false,stopReject;const signals=[];
 const stopped=new Promise((_,reject)=>{stopReject=reject;});void stopped.catch(()=>{});
 const cancel=(cause='funding_browser_owner_revoked')=>{interrupted=true;stopReject(Error(cause));};const onInt=()=>cancel(),onTerm=()=>cancel(),onAbort=()=>cancel();
 const assertCurrent=()=>{
  need(expiresAt===null||Date.now()<expiresAt,'funding_browser_work_deadline');
  need(!interrupted&&!signal?.aborted&&!directTerminal,'funding_browser_owner_revoked');
 };
 signal?.addEventListener('abort',onAbort,{once:true});process.on('SIGINT',onInt);process.on('SIGTERM',onTerm);
 const env={PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C',LC_ALL:'C',...(process.env.TMPDIR?{TMPDIR:process.env.TMPDIR}:{})};
 try {
  assertCurrent();
  const mask=process.umask(0o077);
  try {child=spawn(executable,['--headless=new','--disable-frame-rate-limit','--disable-breakpad','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-extensions-with-background-pages','--disable-component-update','--disable-sync','--password-store=basic','--use-mock-keychain',
   '--disable-extensions-except='+extension,'--load-extension='+extension,'--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--no-startup-window'],{detached:true,stdio:['ignore','ignore','ignore'],env});}finally{process.umask(mask);}
  closed=new Promise(resolve=>{child.once('close',(code,signal)=>{directTerminal=true;exitCode=code;exitSignal=signal;if(!retiring)cancel('funding_browser_child_lost');resolve();});child.once('error',()=>cancel('funding_browser_child_error')); });
  need(Number.isSafeInteger(child.pid)&&child.pid>1,'funding_browser_process_identity');processGroup=child.pid;
  group=createOwnedGroupObserver(()=>probeFundingBrowserGroup(processGroup));
  const owned=group.observe();need(owned.known&&owned.present,'funding_browser_process_group_unknown');
  const identity=await fundingBrowserProcessIdentity(processGroup);assertCurrent();
  const processReceipt=Object.freeze({schema:1,kind:'retained-funding-browser-process',pid:child.pid,processGroup,...identity,reviewedExecutableSha256:sha256,financialAuthority:false});
  processTask=Promise.resolve().then(()=>observeProcess(processReceipt));void processTask.then(()=>{processTerminal=true;},()=>{processTerminal=true;});
  await bound(Promise.race([processTask,stopped]),3000,'funding_browser_process_observer_timeout');assertCurrent();
  const current=await fundingBrowserProcessIdentity(processGroup);assertCurrent();need(current.uid===identity.uid&&current.startKind===identity.startKind&&current.start===identity.start,'funding_browser_process_changed');
  let found;const end=performance.now()+remaining(expiresAt===null?20000:startupMs);
  while(!found){assertCurrent();need(performance.now()<end,'funding_browser_start_timeout');const next=await endpoint(profile);if(next&&next.stamp!==previous?.stamp)found=next;else await delay(25);}
  connect=startup(()=>chromium.connectOverCDP(found.url,{timeout:remaining(startupMs),isLocal:true}),'funding_browser_cdp_timeout');
  browser=await connect;assertCurrent();
  const contexts=browser.contexts();need(contexts.length===1&&contexts[0].pages().length===0,'funding_browser_unexpected_pages');const context=contexts[0];
  let worker=context.serviceWorkers()[0];
  if(!worker)worker=await startup(()=>context.waitForEvent('serviceworker',{timeout:remaining(startupMs)}),'funding_browser_service_worker_timeout');
  assertCurrent();
  const identityRead=worker.evaluate(()=>chrome.runtime.id);
  const id=await (expiresAt===null?identityRead:bound(Promise.race([identityRead,stopped]),remaining(startupMs),'funding_browser_extension_identity_timeout'));
  need(/^[a-p]{32}$/.test(id)&&id===expectedExtensionId&&context.serviceWorkers().length===1&&worker.url()==='chrome-extension://'+id+'/background.js','funding_original_extension_identity');
  if(expiresAt!==null)assertCurrent();
  // Work is published before its callback, and retirement keeps its terminal promise.
  workTask=Promise.resolve().then(()=>work({context,browser,origin:'chrome-extension://'+id,extensionId:id,assertCurrent}));
  void workTask.then(()=>{workTerminal=true;},()=>{workTerminal=true;});
  const workTimer=setTimeout(()=>cancel('funding_browser_work_deadline'),remaining(workTimeoutMs));
  try{value=await Promise.race([workTask,stopped]);assertCurrent();}finally{clearTimeout(workTimer);}
 }catch(error){caught=true;primary=error;}
 retiring=true;
 const failures=[];const attempt=async task=>{try{return await task();}catch{failures.push('funding_browser_retirement_step_unknown');return undefined;}};
 // Browser.close retires its sessions. Detaching afterward can stay pending after the process exits.
 if(browser?.isConnected())await attempt(()=>bound((async()=>{const session=await browser.newBrowserCDPSession();try{await session.send('Browser.close');}catch{/* Browser close may retire the CDP session before acknowledgement. */}})(),3000,'funding_browser_close_timeout'));
 if(child&&!directTerminal)await attempt(()=>bound(closed,3000,'funding_browser_child_close_timeout'));
 if(child&&group){
  let observed=await attempt(()=>waitForFundingBrowserGroupAbsence(group,3000));
  for(const name of ['SIGTERM','SIGKILL']){
   if(observed?.known&&!observed.present&&directTerminal)break;
   if(observed?.maySignal){signals.push(name);await attempt(async()=>{process.kill(-processGroup,name);});}
   if(!directTerminal)await attempt(()=>bound(closed,2000,'funding_browser_child_close_timeout'));
   observed=await attempt(()=>waitForFundingBrowserGroupAbsence(group,2000));
  }
 }
 if(connect&&!browser)await attempt(()=>bound(connect.then(value=>value.close()),3000,'funding_browser_connect_retirement_unknown'));
 if(workTask&&!workTerminal)await attempt(()=>bound(workTask.then(()=>{},()=>{}),5000,'funding_browser_callback_retirement_unknown'));
 if(processTask&&!processTerminal)await attempt(()=>bound(processTask.then(()=>{},()=>{}),5000,'funding_browser_process_observer_retirement_unknown'));
 const observed=group?await attempt(()=>group.observe()):!child?{known:true,present:false}:undefined;
 const after=await attempt(()=>retainedFundingProfileIdentity(profile));
 const receipt=Object.freeze({schema:1,kind:'retained-funding-browser-retirement',processGroup,directChildTerminal:!child||directTerminal,
  groupAbsent:!!observed?.known&&!observed.present,cdpDisconnected:!browser||!browser.isConnected(),callbackTerminal:(!workTask||workTerminal)&&(!processTask||processTerminal),
  originalProfileRetained:sameOwnedChromiumProfile(original,after),normalExit:!child||directTerminal&&exitCode===0&&exitSignal===null&&!signals.length,
  signals:Object.freeze([...signals]),executableSha256:sha256,retirementErrors:failures.length,
  terminal:(!child||directTerminal)&&!!observed?.known&&!observed.present&&(!browser||!browser.isConnected())&&(!workTask||workTerminal)&&(!processTask||processTerminal)&&sameOwnedChromiumProfile(original,after)});
 signal?.removeEventListener('abort',onAbort);process.off('SIGINT',onInt);process.off('SIGTERM',onTerm);
 if(observeRetirement)await attempt(()=>observeRetirement(receipt));
 if(caught)throw primary;
 need(receipt.terminal&&receipt.normalExit&&!failures.length,'funding_browser_retirement_unqualified');
 return {value,retirement:receipt};
}
