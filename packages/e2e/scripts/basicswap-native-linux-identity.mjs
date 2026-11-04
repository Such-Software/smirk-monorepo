/** Fixed empty-profile identity probe. No wallet enrollment or transaction operations. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdir,lstat,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
const require=createRequire(import.meta.url),{chromium}=require('@playwright/test');
const root=resolve(new URL('../../../',import.meta.url).pathname);
const base='/home/jw/Build/smirk-first-native-r6-case-20261027',extension=join(base,'prepared/extension'),profile=join(base,'identity-profile-r3'),output=join(base,'identity-probe-r3.json');
const hash=value=>createHash('sha256').update(value).digest('hex');
const pause=()=>new Promise(yes=>setTimeout(yes,20));
async function absent(path){try{await lstat(path);throw Error('Identity probe output is occupied');}catch(error){if(error.code!=='ENOENT')throw error;}}
async function bounded(work,label,ms=15000){let timer;try{return await Promise.race([work,new Promise((_,no)=>{timer=setTimeout(()=>no(Error(label)),ms)})]);}finally{clearTimeout(timer);}}
function destinationClass(method,target){
 try{const url=new URL(method==='CONNECT'?'http://'+target:target);if(url.username||url.password)return 'invalid';const host=url.hostname;
  if(host==='api.smirk.cash')return 'smirk-api';if(host==='relay.smirk.cash')return 'smirk-relay';
  if(['google.com','googleapis.com','gstatic.com','gvt1.com'].some(domain=>host===domain||host.endsWith('.'+domain)))return 'google-services';return 'other';
 }catch{return 'invalid';}
}
function gone(pid){try{process.kill(pid,0);return false;}catch(error){if(error.code==='ESRCH')return true;throw error;}}
assert.equal(process.platform,'linux');assert.equal(process.argv.length,2);
assert.equal(execFileSync('git',['status','--porcelain','--untracked-files=normal'],{cwd:root,encoding:'utf8'}).trim(),'');
const toolSource=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
await absent(profile);await absent(output);const artifact=await lstat(extension);assert(artifact.isDirectory()&&!artifact.isSymbolicLink());
const manifestBytes=await readFile(join(extension,'manifest.json')),manifest=JSON.parse(manifestBytes);
assert.equal(manifest.manifest_version,3);assert.equal(manifest.background.service_worker,'background.js');assert.equal(manifest.key,undefined);
const executable=chromium.executablePath();assert(executable.endsWith('/chromium-1228/chrome-linux64/chrome'));
assert.equal(hash(await readFile(executable)),'2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801');
let proxyRequests=0,blockedRequests=0,context,browserPid,identity,sandbox,primary,cleanup=[],stage='launch',failure=null;
const proxyClasses=Object.fromEntries(['smirk-api','smirk-relay','google-services','other','invalid'].map(name=>[name,0]));
const observeProxy=req=>{proxyRequests++;proxyClasses[destinationClass(req.method,req.url)]++;};
const proxy=createServer((req,res)=>{observeProxy(req);res.writeHead(502);res.end();});proxy.on('connect',(req,socket)=>{observeProxy(req);socket.destroy();});
await new Promise((yes,no)=>{proxy.once('error',no);proxy.listen(0,'127.0.0.1',yes);});await mkdir(profile,{mode:0o700});
try{
 context=await chromium.launchPersistentContext(profile,{executablePath:executable,timeout:15000,headless:true,chromiumSandbox:true,ignoreDefaultArgs:['--disable-extensions'],args:[
  '--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--proxy-server=http://127.0.0.1:'+proxy.address().port,'--proxy-bypass-list=<-loopback>',
  '--disable-extensions-except='+extension,'--load-extension='+extension
 ]});
 await context.route('**/*',route=>{const protocol=new URL(route.request().url()).protocol;if(['chrome-extension:','chrome:','about:','data:'].includes(protocol))return route.continue();blockedRequests++;return route.abort();});
 await context.routeWebSocket('**/*',route=>{blockedRequests++;route.close();});
 stage='browser-process';const session=await context.browser().newBrowserCDPSession();try{const processes=await session.send('SystemInfo.getProcessInfo'),rows=processes.processInfo.filter(row=>row.type==='browser');assert.equal(rows.length,1);browserPid=rows[0].id;assert(Number.isSafeInteger(browserPid)&&browserPid>0);}finally{await session.detach();}
 stage='extension-worker';const workers=context.serviceWorkers(),worker=workers[0]??await context.waitForEvent('serviceworker',{timeout:15000});
 stage='runtime-identity';identity=await worker.evaluate(()=>({id:chrome.runtime.id,manifest:chrome.runtime.getManifest()}));assert.equal(identity.id,'bleihakflfjkkellikdlfjkgbcbmcmil');assert.equal(worker.url(),'chrome-extension://'+identity.id+'/background.js');assert.deepEqual(identity.manifest,manifest);
 stage='sandbox';const page=await context.newPage();await page.goto('chrome://sandbox');sandbox=await page.evaluate(()=>{const value=label=>{const rows=Array.from(document.querySelectorAll('tr')).filter(row=>row.cells[0]?.textContent?.trim().toLowerCase()===label.toLowerCase());return rows.length===1?rows[0].cells[1]?.textContent?.trim():null;};return {namespace:value('Layer 1 Sandbox')==='Namespace',seccomp:value('Seccomp-BPF sandbox')?.toLowerCase()==='yes'};});assert.deepEqual(sandbox,{namespace:true,seccomp:true});
}catch(error){primary=error;const descriptor=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'message'):undefined;const message=descriptor&&'value'in descriptor?descriptor.value:undefined;failure={stage,name:['Error','TypeError','TimeoutError','AssertionError'].includes(error?.name)?error.name:'unknown',cause:typeof message==='string'&&message.startsWith('browserContext.browser:')?'browser-handle':typeof message==='string'&&message.includes('SystemInfo.getProcessInfo')?'browser-process-info':typeof message==='string'&&message.includes('Cannot read properties of null')?'browser-handle-null':typeof message==='string'&&message.includes('Target page, context or browser has been closed')?'browser-closed':typeof message==='string'&&message.includes('newBrowserCDPSession')?'browser-session':'unknown'};}
finally{
 if(context)try{await bounded(context.close(),'Identity browser retirement did not finish');}catch(error){cleanup.push(error);}
 if(browserPid)try{const until=performance.now()+5000;while(!gone(browserPid)&&performance.now()<until)await pause();assert(gone(browserPid),'Owned identity browser process remains');}catch(error){cleanup.push(error);}
 try{proxy.closeAllConnections();await bounded(new Promise(yes=>proxy.close(yes)),'Identity proxy retirement did not finish');}catch(error){cleanup.push(error);}
}
const receipt={schema:1,kind:'fixed-linux-extension-identity',ok:!primary&&!cleanup.length,failure,toolSourceCommit40:toolSource,extensionDirectory:extension,manifestSha256:hash(manifestBytes),extensionId:identity?.id??null,sandbox:sandbox??null,emptyProfile:true,walletEnrolled:false,externalRequestsDelivered:0,proxyRequests,proxyRequestsByHostClass:proxyClasses,blockedRequests,browserProcessRetired:!!browserPid&&gone(browserPid),cleanupFailures:cleanup.length};
await writeFile(output,JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify(receipt));if(primary||cleanup.length)process.exitCode=1;
