import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir, lstat, mkdtemp, rm, realpath, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { resolve, join, isAbsolute, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { cleanupDataProperty, chromiumCleanupCause } from './basicswap-runner-diagnostics.mjs';
import {assertFirefoxFocusPlatform,prepareFirefoxNativeFocus} from './basicswap-native-firefox-focus.mjs';
export { chromiumCleanupCause } from './basicswap-runner-diagnostics.mjs';
const canonicalRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
import {validateExports} from '../../../scripts/basicswap-funded-leader-wasm.mjs';
// Chromium's default Playwright focus emulation suppresses real DOM blur. This
// runner alone attaches to its own empty browser with the public noDefaults API.
// Isolation/resource switches match the reviewed installed Chromium defaults;
// only the owned profile and loopback CDP port replace the default debug pipe.
const focusChromiumArguments = Object.freeze([
  "--disable-field-trial-config",
  "--disable-background-networking",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-back-forward-cache",
  "--disable-breakpad",
  "--disable-client-side-phishing-detection",
  "--disable-component-extensions-with-background-pages",
  "--disable-component-update",
  "--no-default-browser-check",
  "--disable-default-apps",
  "--disable-dev-shm-usage",
  "--disable-edgeupdater",
  "--disable-extensions",
  "--disable-features=AvoidUnnecessaryBeforeUnloadCheckSync,BoundaryEventDispatchTracksNodeRemoval,DestroyProfileOnBrowserClose,DialMediaRouteProvider,GlobalMediaControls,HttpsUpgrades,LensOverlay,MediaRouter,PaintHolding,ThirdPartyStoragePartitioning,Translate,AutoDeElevate,RenderDocument,OptimizationHints,msForceBrowserSignIn,msEdgeUpdateLaunchServicesPreferredVersion",
  "--enable-features=CDPScreenshotNewSurface",
  "--allow-pre-commit-input",
  "--disable-hang-monitor",
  "--disable-ipc-flooding-protection",
  "--disable-popup-blocking",
  "--disable-prompt-on-repost",
  "--disable-renderer-backgrounding",
  "--force-color-profile=srgb",
  "--metrics-recording-only",
  "--no-first-run",
  "--password-store=basic",
  "--use-mock-keychain",
  "--no-service-autorun",
  "--export-tagged-pdf",
  "--disable-search-engine-choice-screen",
  "--unsafely-disable-devtools-self-xss-warnings",
  "--edge-skip-compat-layer-relaunch",
  "--disable-infobars",
  "--disable-search-engine-choice-screen",
  "--disable-sync",
  "--enable-unsafe-swiftshader",
  "--headless",
  "--hide-scrollbars",
  "--mute-audio",
  "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
  "--no-sandbox"
]);
export function chromiumFocusArguments(profile) {
 if(typeof profile!=='string'||!isAbsolute(profile)||resolve(profile)!==profile||!profile.startsWith(join(tmpdir(),'smirk-maker-focus-'))||profile.includes('\0'))throw Error('Owned temporary Chromium profile required');
 return [...focusChromiumArguments,`--user-data-dir=${profile}`,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','about:blank'];
}
export function ownedChromiumEndpoint(bytes) {
 if(typeof bytes!=='string'||bytes.length>256)throw Error('Owned Chromium endpoint is malformed');
 const match=/^([1-9][0-9]{0,4})\n(\/devtools\/browser\/[a-f0-9-]{1,64})\n?$/.exec(bytes);
 if(!match||Number(match[1])>65535)throw Error('Owned Chromium endpoint is malformed');
 return `ws://127.0.0.1:${match[1]}${match[2]}`;
}
const delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
const deadline=async(work,milliseconds,label)=>{
 let timer;try{return await Promise.race([Promise.resolve().then(work),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label)),milliseconds);})]);}
 finally{clearTimeout(timer);}
};
export function createOwnedGroupObserver(probe) {
 let absenceSeen = false, reappeared = false, uncertain = false;
 return {
  markAbsent() { absenceSeen = true; },
  markUnknown() { uncertain = true; },
  observe() {
   let present;
   try { present = probe(); if (typeof present !== 'boolean') throw Error('Owned process group observation unavailable'); }
   catch (error) { uncertain = true; throw error; }
   if (!present) absenceSeen = true; else if (absenceSeen) reappeared = true;
   return { present, absenceSeen, reappeared, known: !uncertain && !reappeared, maySignal: present && !absenceSeen && !uncertain && !reappeared };
  },
 };
}
export function sameOwnedChromiumProfile(left, right) {
 const valid = value => value && value.directory === true && value.symbolicLink === false
  && typeof value.device === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(value.device)
  && typeof value.inode === 'string' && /^[1-9][0-9]{0,39}$/.test(value.inode)
  && typeof value.birthNs === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(value.birthNs);
 return Boolean(valid(left) && valid(right) && left.device === right.device && left.inode === right.inode && left.birthNs === right.birthNs);
}
export async function retireChromiumResources(steps, profileIdentity, profile = '') {
 const attempts = [], errors = [];
 const attempt = async (stage, work) => {
  try { const value = await work(); attempts.push({ stage, ok: true }); return value; }
  catch (error) { errors.push(error); attempts.push({ stage, ok: false, cause: chromiumCleanupCause(stage, error, profile) }); return null; }
 };
 await attempt('cdp-close', steps.closeCdp);
 const ownedProcess = await attempt('owned-process', steps.stopOwnedProcess);
 const connection = await attempt('disconnect', steps.disconnect);
 const finalProcess = connection?.processAfterDisconnect ? { ...ownedProcess, ...connection.processAfterDisconnect, notes: [...(ownedProcess?.notes ?? []), ...(connection.processAfterDisconnect.notes ?? [])] } : ownedProcess;
 const terminal = Boolean(finalProcess?.groupAbsent && finalProcess?.directChildTerminal && connection?.disconnected);
 const ownedProfile = await attempt('owned-profile', () => steps.retireProfile(terminal));
 const failed = !terminal || ownedProfile?.state !== 'absent';
 return { receipt: { schema: 1, profileIdentity, process: finalProcess, connection, profile: ownedProfile, attempts, cleanupFailed: failed }, errors: failed ? errors : [] };
}
function chromiumCleanupSummary(receipt) {
 const causes = [...(receipt.attempts ?? []).map(row => row.cause), ...(receipt.process?.notes ?? []), receipt.connection?.cause, receipt.profile?.removalCause, receipt.profile?.observationCause].filter(Boolean);
 const detail = causes.map(cause => cause.stage + ':' + (cause.code ?? cause.detail ?? 'unknown-' + cause.causeDigest)).slice(0, 8).join(', ');
 return 'Owned Chromium cleanup failed: profile=' + (receipt.profile?.state ?? 'unknown') + '; group=' + (receipt.process?.groupAbsent ? 'absent' : 'unproved') + '; child=' + (receipt.process?.directChildTerminal ? 'terminal' : 'unproved') + (detail ? '; ' + detail : '');
}
export async function settleOwnedChromium(work, cleanup, observe) {
 let result, primary, primaryFailed = false;
 try { result = await work(); } catch (error) { primary = error; primaryFailed = true; }
 let settled;
 try { settled = await cleanup(); if (!settled?.receipt || typeof settled.receipt.cleanupFailed !== 'boolean' || !Array.isArray(settled.errors)) throw Error('Owned Chromium cleanup result unavailable'); }
 catch (error) { settled = { receipt: { schema: 1, cleanupFailed: true, attempts: [{ stage: 'cleanup', ok: false, cause: chromiumCleanupCause('cleanup', error) }] }, errors: [error] }; }
 settled.receipt.primaryWorkFailed = primaryFailed; let cleanupFailed = settled.receipt.cleanupFailed;
 const freeze = value => { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };
 try { if (observe) await observe(freeze(structuredClone(settled.receipt))); }
 catch (error) {
  cleanupFailed = true; settled.receipt.cleanupFailed = true; settled.errors.push(error);
  const cause = chromiumCleanupCause('terminal-receipt', error);
  (settled.receipt.attempts ??= []).push({ stage: 'terminal-receipt', ok: false, cause });
  if (primaryFailed) process.stderr.write('Owned Chromium terminal receipt refused: ' + (cause.code ?? cause.detail ?? 'unclassified cause ' + cause.causeDigest) + '\n');
 }
 if (cleanupFailed) process.stderr.write(chromiumCleanupSummary(settled.receipt) + '\n');
 if (primaryFailed) throw primary;
 if (cleanupFailed) throw Error(chromiumCleanupSummary(settled.receipt));
 return result;
}
const readySavedFileCases = new WeakMap();
const readySavedFileSignalOwners = new WeakMap();
function forgetReadySavedFileSignal(saved) {
 if(saved.finished&&(!saved.callback||saved.callback.terminal)&&!saved.retirements.size)readySavedFileSignalOwners.delete(saved.controller.signal);
}
/** Fixed saved-file runner only. Signal identity binds an actual submitted retirement, never authority. */
export function trackReadyBackupSavedFileRetirement(signal, terminal) {
 const saved=signal&&typeof signal==='object'?readySavedFileSignalOwners.get(signal):undefined;
 if(!saved||!(terminal instanceof Promise))throw Error('Original saved-file retirement owner required');
 saved.retirements.add(terminal);void terminal.then(()=>{saved.retirements.delete(terminal);forgetReadySavedFileSignal(saved);},error=>{saved.retirements.delete(terminal);saved.retirementFailures.push(error);forgetReadySavedFileSignal(saved);});
 return terminal;
}
const retainedReadySavedFileWork = new Set();
/** Retain submitted Node work independently of a deadline race and process retirement. */
function ownReadySavedFileWork(work) {
 let yes,no;const task=new Promise((resolve,reject)=>{yes=resolve;no=reject;});
 const owner={task,terminal:false};retainedReadySavedFileWork.add(owner);
 const settled=()=>{owner.terminal=true;retainedReadySavedFileWork.delete(owner);};void task.then(settled,settled);
 try{Promise.resolve(work()).then(yes,no);}catch(error){no(error);}return owner;
}
const READY_SAVED_FILE_OUTER_MS = 480000;
/** Saved-file context only. The public context API owns the driver's root download events. */
function createReadySavedFileContext(browser) {
 let context, closing, closeWork, acquired = false, readyEnded = false, closed = false, closeFailed = false;
 const close = () => closeWork ??= Promise.resolve().then(() => context.close()).then(() => {closed=true;},error=>{closeFailed=true;throw error;});
 const acquisition=Promise.resolve().then(()=>browser.newContext({acceptDownloads:true,serviceWorkers:'block'})).then(value=>{
  acquired=true;context=value;if(closing)void close().catch(()=>{});return value;
 },error=>{acquired=true;throw error;});
 const ready=acquisition.then(value=>{if(closing)throw Error('Owned saved-file context closed during acquisition');return value;});
 void ready.then(()=>{readyEnded=true;},()=>{readyEnded=true;});
 return Object.freeze({ready,
  close(){
   if(closing)return closing;
   let yes,no;closing=new Promise((resolve,reject)=>{yes=resolve;no=reject;});
   void(async()=>{try{await acquisition;}catch{/* Original setup refusal remains primary. */}if(context)await close();})().then(yes,no);return closing;
  },
  retired:()=>acquired&&readyEnded&&(!context||closed)&&!closeFailed,
 });
}
/** Disable DOM focus emulation only on an actual owned saved-file page, after its initialization. */
export function prepareReadyBackupSavedFilePage(page, signal) {
 const saved=signal&&typeof signal==='object'?readySavedFileSignalOwners.get(signal):undefined;
 if(!saved)throw Error('Original saved-file page owner required');
 const check=()=>{
  if(saved.finished||saved.expired||saved.controller.signal.aborted||!saved.context||page.context()!==saved.context||!saved.context.pages().includes(page))throw Error('Owned saved-file page unavailable');
 };
 // Publish ownership before invoking any public CDP acquisition, including synchronous reentry.
 let joined,retirementFailed;
 const retirement=new Promise((resolve,reject)=>{joined=resolve;retirementFailed=reject;});
 trackReadyBackupSavedFileRetirement(signal,retirement);
 const task=Promise.resolve().then(async()=>{
  let session,primary,caught=false,cleanup,cleanupCaught=false;
  try{check();session=await saved.context.newCDPSession(page);check();await session.send('Emulation.setFocusEmulationEnabled',{enabled:false});check();}
  catch(error){caught=true;primary=error;}
  try{await session?.detach();}catch(error){cleanupCaught=true;cleanup=error;}
  if(cleanupCaught)retirementFailed(cleanup);else joined();
  if(caught)throw primary;if(cleanupCaught)throw cleanup;
 });
 void task.catch(()=>{});return task;
}
/** Saved-file fixture only. It creates one private artifact leaf, never selects an existing browser. */
export async function withReadyBackupSavedFileFocus(chromium, caseDirectory, work, observeTerminal) {
 if (typeof caseDirectory !== 'string' || !isAbsolute(caseDirectory) || resolve(caseDirectory) !== caseDirectory || caseDirectory.includes('\0')) throw Error('Owned saved-file case directory required');
 const before = await lstat(caseDirectory, {bigint:true});
 if (!before.isDirectory() || before.isSymbolicLink() || before.uid !== BigInt(process.getuid()) || (before.mode & 0o7777n) !== 0o700n || await realpath(caseDirectory) !== caseDirectory) throw Error('Private saved-file case directory required');
 const directory = join(caseDirectory, 'browser-downloads'); await mkdir(directory, {mode:0o700});
 const initial = await lstat(directory, {bigint:true});
 if (!initial.isDirectory() || initial.isSymbolicLink() || (initial.mode & 0o7777n) !== 0o700n || initial.uid !== before.uid || await realpath(directory) !== directory) throw Error('Owned saved-file artifact directory required');
 const token = Object.freeze({}), saved = {directory, started:performance.now(), expired:false, controller:new AbortController(), retirements:new Set(), retirementFailures:[], finished:false}; readySavedFileCases.set(token, saved);readySavedFileSignalOwners.set(saved.controller.signal,saved);
 const check = async () => {
  for (const [path, original] of [[caseDirectory,before],[directory,initial]]) {
   const current = await lstat(path, {bigint:true});
   if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== original.dev || current.ino !== original.ino || current.birthtimeNs !== original.birthtimeNs
    || current.uid !== original.uid || (current.mode & 0o7777n) !== 0o700n || await realpath(path) !== path) throw Error('Owned saved-file directory identity changed');
  }
 };
 try { const result = await withChromiumNativeFocus(chromium, async context => { await check(); const result = await work(context, directory, saved.controller.signal); await check(); return result; }, observeTerminal, token); await check(); return result; }
 finally { saved.finished=true;readySavedFileCases.delete(token);forgetReadySavedFileSignal(saved); }
}
export async function withChromiumNativeFocus(chromium, work, observeTerminal, savedFileToken) {
 const savedFile = savedFileToken === undefined ? undefined : readySavedFileCases.get(savedFileToken);
 if (savedFileToken !== undefined && !savedFile) throw Error('Original saved-file owner required');
 if (!['darwin', 'linux'].includes(process.platform)) throw Error('Owned Chromium process-group cleanup requires Darwin or Linux');
 const profile = await mkdtemp(join(tmpdir(), 'smirk-maker-focus-'));
 const identity = stat => ({ directory: stat.isDirectory(), symbolicLink: stat.isSymbolicLink(), device: stat.dev.toString(), inode: stat.ino.toString(), birthNs: stat.birthtimeNs.toString() });
 let original = null, identityError;
 try { original = identity(await lstat(profile, { bigint: true })); if (!sameOwnedChromiumProfile(original, original)) throw Error('Owned Chromium profile identity unavailable'); } catch (error) { identityError = error; }
 const profileIdentity = { pathHash: createHash('sha256').update(profile).digest('hex'), ...(original ?? {}), captureCause: identityError ? chromiumCleanupCause('profile-identity', identityError) : null };
 let child, browser, savedContextOwner, savedFileWork, launchError, childClosed = false, cleanupPromise, childClose = Promise.resolve();
 const groupAlive = () => {
  if (!child?.pid) return false;
  try { process.kill(-child.pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; }
 };
 const ownedGroup = createOwnedGroupObserver(groupAlive);
 const directTerminal = () => !child || childClosed;
 const drain = () => cleanupPromise ??= retireChromiumResources({
  closeCdp: async () => {
   if (!savedFile) { if (browser) await deadline(async () => { const session = await browser.newBrowserCDPSession(); await session.send('Browser.close'); }, 3000, 'Owned Chromium CDP close timed out'); return; }
   const errors = [];
   // Retire the owned context first; always attempt Browser.close even if its close refuses.
   if (savedContextOwner) try { await deadline(() => savedContextOwner.close(), 1000, 'Owned saved-file context retirement timed out'); } catch (error) { errors.push(error); }
   if (browser) try { await deadline(async () => { const session = await browser.newBrowserCDPSession(); await session.send('Browser.close'); }, 3000, 'Owned Chromium CDP close timed out'); } catch (error) { errors.push(error); }
   if (errors.length) throw new AggregateError(errors, 'Owned saved-file CDP retirement refused');
  },
  stopOwnedProcess: async () => {
   // CDP shutdown can precede the actual close/reap event. Do not probe that window.
   if (!directTerminal()) {
    let timer;
    try { await Promise.race([childClose, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]); }
    finally { clearTimeout(timer); }
   }
   const notes = [];
   const observe = () => {
    try { return ownedGroup.observe(); }
    catch (error) { notes.push(chromiumCleanupCause('group-observe', error)); return { present: true, known: false, maySignal: false }; }
   };
   for (const signal of ['SIGTERM', 'SIGKILL']) {
    let state = observe(); if (!state.known || !state.present && directTerminal()) break;
    if (state.maySignal) {
     try { process.kill(-child.pid, signal); }
     catch (error) {
      if (cleanupDataProperty(error, 'code').value === 'ESRCH') ownedGroup.markAbsent();
      else { ownedGroup.markUnknown(); notes.push(chromiumCleanupCause('group-' + signal, error)); }
     }
    }
    const until = performance.now() + 2000;
    while (performance.now() < until) {
     state = observe(); if (!state.known || !state.present && directTerminal()) break;
     await delay(25);
    }
   }
   const state = observe();
   return { group: child?.pid ?? null, groupAbsent: state.known && !state.present, groupIdentity: !child?.pid ? 'not-started' : state.reappeared ? 'reappeared-unproved' : state.known ? 'owned' : 'unknown', directChildTerminal: Boolean(directTerminal()), notes };
  },
  disconnect: async () => {
   let cause = null;
   if (browser) {
    try { await deadline(() => browser.close(), 1000, 'Owned Chromium disconnect timed out'); }
    catch (error) { cause = chromiumCleanupCause('disconnect', error, profile); }
   }
   let finalGroup = { known: false }, observationCause = null;
   try { finalGroup = ownedGroup.observe(); } catch (error) { observationCause = chromiumCleanupCause('final-group-observe', error); }
   return { disconnected: !browser || !browser.isConnected(), cause, processAfterDisconnect: { group: child?.pid ?? null, groupAbsent: finalGroup.known && !finalGroup.present, groupIdentity: !child?.pid ? 'not-started' : finalGroup.reappeared ? 'reappeared-unproved' : finalGroup.known ? 'owned' : 'unknown', directChildTerminal: Boolean(directTerminal()), notes: observationCause ? [observationCause] : [] } };
  },
  retireProfile: async terminal => {
   if (savedFile && savedContextOwner && !savedContextOwner.retired()) terminal = false;
   if(savedFileWork){
    try{await deadline(async()=>{
      await savedFileWork.task.then(()=>undefined,()=>undefined);
      while(savedFile.retirements.size)await Promise.allSettled([...savedFile.retirements]);
    },5000,'Owned saved-file callback retirement timed out');}catch{terminal=false;}
   }
   if(savedFileWork&&(!savedFileWork.terminal||savedFile.retirements.size||savedFile.retirementFailures.length))terminal=false;
   if(savedFile&&!terminal)return {state:'saved-file-terminal-unknown',checkedAtMs:Date.now(),removalAttempted:false};
   let current;
   try { current = identity(await lstat(profile, { bigint: true })); }
   catch (error) { if (error.code === 'ENOENT') return { state: 'absent', checkedAtMs: Date.now(), removalAttempted: false }; throw error; }
   if (!original) return { state: 'identity-unknown', checkedAtMs: Date.now(), removalAttempted: false };
   if (!sameOwnedChromiumProfile(original, current)) return { state: 'identity-changed', checkedAtMs: Date.now(), removalAttempted: false };
   if (!terminal) return { state: 'retained-nonterminal', checkedAtMs: Date.now(), removalAttempted: false };
   let removalCause = null;
   try { await rm(profile, { recursive: true, force: true, maxRetries: 2 }); }
   catch (error) { removalCause = chromiumCleanupCause('profile-remove', error, profile); }
   try {
    const after = identity(await lstat(profile, { bigint: true }));
    return { state: sameOwnedChromiumProfile(original, after) ? 'retained' : 'recreated', checkedAtMs: Date.now(), removalAttempted: true, removalCause };
   } catch (error) {
    if (error.code === 'ENOENT') return { state: 'absent', checkedAtMs: Date.now(), removalAttempted: true, removalCause };
    return { state: 'unknown', checkedAtMs: Date.now(), removalAttempted: true, removalCause, observationCause: chromiumCleanupCause('profile-observe', error, profile) };
   }
  },
 }, profileIdentity, profile);
 const interrupt = signal => { if (savedFile) {savedFile.expired = true;savedFile.controller.abort();} process.exitCode = signal === 'SIGINT' ? 130 : 143; void drain().catch(error => { const cause = chromiumCleanupCause('interrupted-cleanup', error, profile); process.stderr.write('Owned Chromium cleanup refused: ' + (cause.code ?? cause.detail ?? 'unclassified cause ' + cause.causeDigest) + '\n'); }); };
 const onInterrupt = () => interrupt('SIGINT'), onTerminate = () => interrupt('SIGTERM');
 process.on('SIGINT', onInterrupt); process.on('SIGTERM', onTerminate);
 try {
  return await settleOwnedChromium(async () => {
   if (identityError) throw identityError;
   const executable = chromium.executablePath(); if (!isAbsolute(executable)) throw Error('Installed Chromium executable unavailable');
   child = spawn(executable, chromiumFocusArguments(profile), { stdio: ['ignore', 'ignore', 'ignore'], detached: true });
   child.once('error', error => { launchError = error; });
   childClose = new Promise(resolve => { child.once('close', () => { childClosed = true; resolve(); }); });
   let endpoint; const until = performance.now() + 10000;
   while (performance.now() < until) {
    if (launchError) throw new Error('Owned Chromium launch failed', { cause: launchError });
    if (child.exitCode !== null || child.signalCode !== null) throw Error('Owned Chromium exited before CDP admission');
    try { endpoint = ownedChromiumEndpoint(await readFile(join(profile, 'DevToolsActivePort'), 'utf8')); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await delay(25);
   }
   if (!endpoint) throw Error('Owned Chromium CDP endpoint did not become ready');
   browser = await chromium.connectOverCDP(endpoint, savedFile ? { noDefaults: true, timeout: 10000, artifactsDir: savedFile.directory, isLocal: true } : { noDefaults: true, timeout: 10000 });
   const contexts = browser.contexts(); if (contexts.length !== 1) throw Error('Owned Chromium default context unavailable');
   let context=contexts[0];
   if(savedFile){
    if(context.serviceWorkers().length||context.pages().some(page=>page.url()!=='about:blank'))throw Error('Initial saved-file context is not inert');
    await context.route('**/*',route=>route.abort());
    await context.routeWebSocket(()=>true,route=>route.close());
    savedContextOwner=createReadySavedFileContext(browser);context=await deadline(()=>savedContextOwner.ready,10000,'Owned saved-file context timed out');savedFile.context=context;
   }
   context.setDefaultTimeout(30000);
   if (context.serviceWorkers().length) throw Error('New owned Chromium unexpectedly has service workers');
   if (!savedFile) return work(context);
   const remaining = READY_SAVED_FILE_OUTER_MS - (performance.now() - savedFile.started);
   if (savedFile.expired || remaining <= 0) throw Error('Owned saved-file supervisor deadline expired');
   savedFileWork=ownReadySavedFileWork(()=>work(context));savedFile.callback=savedFileWork;
   void savedFileWork.task.then(()=>forgetReadySavedFileSignal(savedFile),()=>forgetReadySavedFileSignal(savedFile));
   try{const result = await deadline(() => savedFileWork.task, remaining, 'Owned saved-file supervisor deadline expired');
    if (savedFile.expired) throw Error('Owned saved-file supervisor interrupted');return result;
   }catch(error){savedFile.expired=true;savedFile.controller.abort();throw error;}
  }, drain, observeTerminal);
 } finally { process.removeListener('SIGINT', onInterrupt); process.removeListener('SIGTERM', onTerminate); }
}

export function admit(args, env=process.env) {
  if(args.length!==10||args[0]!=='--pkg'||args[2]!=='--peer-pkg'||args[4]!=='--wallet-pkg'||args[6]!=='--out'||args[8]!=='--browser'||!['chromium','firefox'].includes(args[9]))throw Error('Exact product, peer, wallet, new output and supported browser required');
  const paths=[args[1],args[3],args[5],args[7]];
  for(const value of paths)if(typeof value!=='string'||value.includes('\0')||value.length>4096||!isAbsolute(value)||resolve(value)!==value||dirname(value)===value)throw Error('Normalized absolute paths required');
  for(let i=0;i<paths.length;i++)for(let j=i+1;j<paths.length;j++)if(paths[i]===paths[j]||paths[i].startsWith(paths[j]+'/')||paths[j].startsWith(paths[i]+'/'))throw Error('Separate nonoverlapping artifact and output directories required');
  for(const name of ['PWDEBUG','DEBUG','NODE_OPTIONS','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH'])if(env[name])throw Error('Execution override refused');
  return Object.freeze({pkg:args[1],peerPkg:args[3],walletPkg:args[5],out:args[7],browser:args[9]});
}
export function admitExports(product,peer) {
  for(const names of [product,peer])if(!Array.isArray(names)||names.some(name=>typeof name!=='string'||/spend_?key|secret_?share|recovery_?pair|raw_?share|private_?key/i.test(name)))throw Error('Secret or malformed artifact export refused');
  validateExports('product',product);validateExports('fixture',peer);
}
export function allowedRequest(value, origin) {
  try {const base=new URL(origin),url=new URL(value);return base.protocol==='http:'&&['127.0.0.1','[::1]'].includes(base.hostname)&&!base.username&&!base.password&&!base.search&&!base.hash&&
    url.origin===base.origin&&!url.username&&!url.password&&!url.search&&!url.hash&&['/','/fixture.js','/swap_core_bg.wasm','/counterparty_core_bg.wasm','/smirk_wasm_bg.wasm','/fixture/control','/fixture/stats','/fixture/events','/fixture/last-ltc','/fixture/foreground-away','/fixture/foreground-back','/fixture/focus-target','/fixture/incoming','/fixture/inventory','/fixture/await-listener','/fixture/pause-close','/fixture/release-close',
    '/api/v1/capabilities','/api/v1/wallet/heights','/api/v1/wallet/lws/unspent_outs','/api/v1/wallet/utxo/utxos','/api/v1/wallet/utxo/balance','/api/v1/wallet/utxo/fee','/api/v1/wallet/utxo/ltc_evidence','/api/v1/wallet/utxo/broadcast',
    '/api/v1/wallet/lws/wow_watch','/api/v1/wallet/lws/wow_evidence','/api/v1/wallet/lws/random_outs','/api/v1/wallet/lws/submit_tx'].includes(url.pathname);
  }catch{return false;}
}
/** BiDi exposes the already admitted WebSocket's HTTP handshake to HTTP routing. */
export async function allowedMakerRelayHandshake(request,origin){
 if(!allowedRequest(origin+'/',origin)||request.url()!==origin+'/relay'||request.method()!=='GET')return false;
 const headers=await request.allHeaders();
 return headers.origin===origin&&headers['sec-fetch-mode']==='websocket'&&headers['sec-fetch-site']==='same-origin'
  &&headers['sec-websocket-version']==='13'&&/^[A-Za-z0-9+/]{22}==$/.test(headers['sec-websocket-key']??'');
}
/** Resolve the fixture's existing private bindings before the closed fallback. */
export function nativeMakerPrivateBindings(root) {
return {name:'native-maker-private-bindings',setup(builder){
 builder.onResolve({filter:/core\/dist\/.+\.js$/},args=>{const path=resolve(dirname(args.importer),args.path);assert.ok(path.startsWith(join(root,'packages/core/dist/')));return {path:path.replace('/core/dist/','/core/src/').replace(/\.js$/,'.ts')};});
 builder.onResolve({filter:/^@smirk\/internal\/protocol-bridge-host$/},()=>({path:join(root,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts')}));
 builder.onResolve({filter:/^@smirk\/internal\/protocol-owner$/},()=>({path:join(root,'packages/extension/src/popup/protocol-owner.tsx')}));
}};
}
/** Preserve only the coordinator's closed diagnostic fields, never payloads. */
export function makerCoordinatorDiagnostic(value) {
 const own=(object,key)=>{try{return object&&typeof object==='object'?Object.getOwnPropertyDescriptor(object,key)?.value:undefined;}catch{return undefined;}};
 const detail=own(value,'detail'),sourceCause=own(detail,'sourceCause'),storageKind=own(detail,'storageKind');
 const causes=new Set(['arguments','wallet','backend','clock','foreground','canceled','password','entropy','capability','artifact','storage','peer','busy','owner','closed','phase','candidate','bounds','operation']);
 const kinds=new Set(['Refused','Conflict','LeaseLost','ConfirmedNotWritten','OutcomeUnknown']);
 return {sourceCause:causes.has(sourceCause)?sourceCause:null,storageKind:kinds.has(storageKind)?storageKind:null};
}
/** Bounded bytes from one unchanged evidence inode, including an exact EOF check. */
export async function readMakerEvidence(path,maximum){
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{
  const before=await file.stat({bigint:true});assert.ok(before.isFile()&&before.nlink===1n&&before.size>0n&&before.size<=BigInt(maximum));
  const bytes=Buffer.alloc(Number(before.size));let at=0;while(at<bytes.length){const {bytesRead}=await file.read(bytes,at,bytes.length-at,at);assert.ok(bytesRead>0);at+=bytesRead;}
  assert.equal((await file.read(Buffer.alloc(1),0,1,at)).bytesRead,0);
  const after=await file.stat({bigint:true}),named=await lstat(path,{bigint:true});for(const key of ['dev','ino','size','mtimeNs','ctimeNs'])assert.ok(before[key]===after[key]&&after[key]===named[key]);assert.ok(!named.isSymbolicLink());return bytes;
 }finally{await file.close();}
}
export async function verifyMakerCompletion(source,readArtifacts,admitted,hash,checkNativeAdmission){
 for(const row of source)assert.equal(hash(await readFile(row.path)),row.sha256,'Source changed during qualification');
 assert.deepEqual((await readArtifacts()).manifest,admitted.manifest);checkNativeAdmission();
}
const makerQualificationServers=new WeakSet();
export async function listenMakerQualification(server){
 assert.equal(server.listening,false);await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});makerQualificationServers.add(server);return makerQualificationOrigin(server);
}
export function makerQualificationOrigin(server){
 assert.ok(makerQualificationServers.has(server)&&server.listening);const address=server.address();assert.equal(address.address,'127.0.0.1');assert.ok(Number.isInteger(address.port)&&address.port>0&&address.port<=65535);return 'http://127.0.0.1:'+address.port;
}
export function activateMakerIoQualification(source,configuration,server){
 assert.equal(configuration.schema,1);assert.equal(configuration.purpose,'synthetic-native-maker-io');assert.equal(configuration.origin,makerQualificationOrigin(server));
 assert.deepEqual(Object.keys(configuration).sort(),['schema','purpose','origin','clientSourceCommit40','nativeSourceDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'].sort());
 assert.match(configuration.clientSourceCommit40,/^[0-9a-f]{40}$/);for(const key of ['nativeSourceDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'])assert.match(configuration[key],/^[0-9a-f]{64}$/);
 const ts=createRequire(import.meta.url)('typescript'),tree=ts.createSourceFile('qualification.ts',source,ts.ScriptTarget.Latest,true),nodes=[];
 const visit=node=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='nativeLeaderFundingQualification')nodes.push(node.initializer);ts.forEachChild(node,visit);};visit(tree);assert.equal(nodes.length,1);const node=nodes[0];assert.equal(node.kind,ts.SyntaxKind.NullKeyword);
 const start=node.getStart(tree),end=node.end,projected=source.slice(0,start)+'Object.freeze('+JSON.stringify(configuration)+')'+source.slice(end),hash=value=>createHash('sha256').update(value).digest('hex');
 return {source:projected,provenance:{purpose:configuration.purpose,syntheticOnly:true,financialAuthority:false,sourceSha256:hash(source),projectedSha256:hash(projected),configuration,initializer:{start,end}}};
}
/** Maker I/O uses synthetic wallet creation, independently of ordinary WOW enrollment. */
export async function makerWowFixturePolicy(root){
 const {projectLegacyOwnerPolicy}=await import('./legacy-owner-fixture-policy.mjs');
 const policies=new Map(),provenance=[];
 for(const path of ['packages/core/src/payments/wow-spend-ledger-policy.ts','packages/core/src/payments/wow-spend-ledger.ts']){
  const file=join(root,path),projected=projectLegacyOwnerPolicy(await readFile(file,'utf8'),path);policies.set(file,projected.source);provenance.push(projected.provenance);
 }
 return {provenance,plugin:{name:'maker-wow-fixture-policy',setup(builder){builder.onLoad({filter:/wow-spend-ledger(?:-policy)?\.ts$/},args=>{assert.ok(policies.has(args.path),'Unexpected maker WOW policy path');return{contents:policies.get(args.path),loader:'ts'};});}}};
}
/** Read-only preparation for reviewed source/bundle equivalence, no service or browser startup. */
export async function prepareFixture(options,server) {
const {nativeWalletBundle}=await import('./basicswap-browser-builders.mjs');
const root=canonicalRoot,pkg=options.pkg,walletPkg=options.walletPkg;
const require=createRequire(root+'/package.json');const {chromium,firefox}=require('@playwright/test'),{WebSocketServer}=require('ws'),{Transaction}=require('@scure/btc-signer');
const common=await import(pathToFileURL(root+'/packages/e2e/scripts/basicswap-protocol-owner.mjs'));
const {withProfile,bounded}=await import(pathToFileURL(root+'/packages/e2e/scripts/basicswap-protocol-storage.mjs'));
const hash=v=>createHash('sha256').update(v).digest('hex');
const counterpartPkg=options.peerPkg;
async function readArtifacts(){
 const counterpart=await common.artifacts(counterpartPkg,walletPkg);const directory=await lstat(pkg);assert.ok(directory.isDirectory()&&!directory.isSymbolicLink());
 const bytes=async(path,maximum)=>{const info=await lstat(path);assert.ok(info.isFile()&&!info.isSymbolicLink()&&info.size>8&&info.size<=maximum);const value=await readFile(path);assert.equal(value.length,info.size);return value;};
 const js=await bytes(join(pkg,'swap_core.js'),4*1024*1024),wasm=await bytes(join(pkg,'swap_core_bg.wasm'),16*1024*1024);
 const entry=value=>({sha256:hash(value),bytes:value.length});
 return{...counterpart,js,wasm,counterpartyJs:counterpart.js,counterpartyWasm:counterpart.wasm,manifest:{javascript:entry(js),wasm:entry(wasm),walletJavascript:entry(counterpart.walletJs),walletWasm:entry(counterpart.walletWasm),counterparty:counterpart.manifest}};
}
const admitted=await readArtifacts();
const {tsImport}=require('tsx/esm/api'),{readNativeProductAdmission}=await tsImport(pathToFileURL(join(root,'packages/extension/native-swap-product-plugin.ts')).href,import.meta.url);
const admissionPath=join(dirname(pkg),'admission.json'),admissionBytes=await readMakerEvidence(admissionPath,128*1024),native=readNativeProductAdmission(admissionPath,hash(admissionBytes));
assert.equal(native.metadata.selector,'browser-funded-leader');assert.equal(native.metadata.moduleSha256,hash(admitted.js));assert.equal(native.metadata.wasmSha256,hash(admitted.wasm));
const qualificationBytes=await readMakerEvidence(JSON.parse(admissionBytes).qualification.path,256*1024);assert.equal(hash(qualificationBytes),native.metadata.qualificationSha256,'Qualification evidence changed during admission');native.check();
const qualification=JSON.parse(qualificationBytes),fixtureRow=qualification.artifacts.find(row=>row.mode==='fixture');
for(const [name,bytes]of [['swap_core.js',admitted.counterpartyJs],['swap_core_bg.wasm',admitted.counterpartyWasm]])assert.ok(fixtureRow?.files?.some(row=>row.path===join(counterpartPkg,name)&&row.sha256===hash(bytes)&&row.bytes===bytes.length),'Peer must belong to the same admitted maker product');
const qualificationPath=join(root,'packages/core/src/internal/native-leader-funding-qualification.ts'),qualificationSource=await readFile(qualificationPath,'utf8');
const clientSourceCommit40=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',timeout:5000}).trim();
const ioQualification=server?activateMakerIoQualification(qualificationSource,{schema:1,purpose:'synthetic-native-maker-io',origin:makerQualificationOrigin(server),clientSourceCommit40,nativeSourceDigest32:native.metadata.sourceManifestSha256,productWasmDigest32:native.metadata.wasmSha256,productGlueDigest32:native.metadata.moduleSha256,walletWasmDigest32:hash(admitted.walletWasm)},server):undefined;
admitExports(WebAssembly.Module.exports(await WebAssembly.compile(admitted.wasm)).map(value=>value.name),
 WebAssembly.Module.exports(await WebAssembly.compile(admitted.counterpartyWasm)).map(value=>value.name));
const ledger=join(root,'packages/core/src/payments/utxo-spend-ledger.ts');const ledgerSource=await readFile(ledger,'utf8');const activation=common.activateLedgerFixture(ledgerSource,ledger);
const wowPolicy=await makerWowFixturePolicy(root);
const driver=join(root,'packages/e2e/fixtures/native-maker-session.ts');
const built=await nativeWalletBundle(root,{absWorkingDir:root,stdin:{contents:`import{run,currentPhase}from${JSON.stringify(driver)};const normalize=${common.boundedOwnerRefusal.toString()};const coordinatorDiagnostic=${makerCoordinatorDiagnostic.toString()};let failure;const perform=async work=>{const start=performance.now();try{return await work();}catch(error){failure={...normalize(error,performance.now()-start),coordinator:coordinatorDiagnostic(error)};if(error instanceof Error&&new Set(["offer_clock_boundary_missing", "fixture_password", "fixture_route_refused", "control_missing", "password_control_missing", "fixture_event_shape", "fixture_event_bound", "wallet_artifact", "ledger_open", "ledger_read", "ledger_reservation_missing", "offer_not_published", "offer_retry_changed", "connect_not_authenticated", "ack_not_published", "bid_not_collected", "accept_batch_missing", "accept_batch_not_submitted", "msg3_not_authenticated", "native_settlement_missing", "retained_catalog_missing", "retained_store_missing", "backend_aba_revived", "physical_close_not_joined", "native_not_freed_after_terminal", "wallet_funding_signature", "unexpected_funding", "public_factory_not_closed", "fixture_wallet_missing", "factory_terms_missing", "factory_password_missing", "factory_cancel_not_settled", "factory_cancel_exposed_actor", "factory_cancel_prompt_retained", "foreground_wallet_replaced", "foreground_original_actor_replaced", "foreground_password_missing", "foreground_dom_blur_missing", "foreground_pause_missing", "foreground_password_not_canceled", "foreground_canceled_publication_sent", "foreground_focus_not_restored", "foreground_focus_resumed_automatically", "foreground_focus_started_io", "foreground_offer_identity_changed", "foreground_resume_sent_without_approval", "foreground_cached_retry_changed", "foreground_selected_listener_missing", "foreground_resume_before_terminal", "foreground_browser_close_missing"]).has(error.message))failure.cause=error.message;throw new Error('Closed settlement fixture refusal');}};globalThis.makerSessionFixture={run:input=>perform(()=>run(input)),phase:currentPhase,failure:()=>failure};`,loader:'ts',resolveDir:root},bundle:true,write:false,format:'esm',platform:'browser',metafile:true,
 jsx:'automatic',jsxImportSource:'preact',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"test"'},
 alias:{'@smirk/core/internal/wallet-authority':join(root,'packages/core/src/internal/wallet-authority.ts'),'@smirk/core':join(root,'packages/core/src/index.ts'),'@smirk/wasm':join(root,'packages/wasm/src/index.ts'),'@smirk/assets':join(root,'packages/assets/src/index.ts'),
 '@smirk/internal/protocol-bridge-host':join(root,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts'),'@smirk/internal/protocol-owner':join(root,'packages/extension/src/popup/protocol-owner.tsx')},
 plugins:[nativeMakerPrivateBindings(root),wowPolicy.plugin,{name:'exact-fundless-artifacts',setup(builder){
  builder.onLoad({filter:/native-leader-funding-qualification\.ts$/},args=>{assert.equal(args.path,qualificationPath);return {contents:ioQualification?.source??qualificationSource,loader:'ts'};});
  builder.onLoad({filter:/utxo-spend-ledger\.ts$/},args=>{assert.equal(resolve(args.path),ledger);return{contents:activation.source,loader:'ts'};});
  builder.onResolve({filter:/^@smirk\/internal\/protocol-owner-wasm$/},()=>({path:'owner',namespace:'admitted'}));
  builder.onResolve({filter:/^@smirk\/internal\/protocol-owner-counterparty$/},()=>({path:'counterparty',namespace:'admitted'}));
  builder.onResolve({filter:/^@smirk\/internal\/protocol-owner-counterparty-next$/},()=>({path:'counterparty-next',namespace:'admitted'}));
  builder.onResolve({filter:/smirk_wasm\.js$/},args=>{assert.equal(resolve(args.importer),join(root,'packages/wasm/src/index.ts'));return{path:'wallet',namespace:'admitted'};});
  builder.onLoad({filter:/^(owner|counterparty|counterparty-next|wallet)$/,namespace:'admitted'},args=>({contents:args.path==='owner'?admitted.js:args.path.startsWith('counterparty')?admitted.counterpartyJs:admitted.walletJs,loader:'js',resolveDir:args.path==='owner'?pkg:args.path.startsWith('counterparty')?counterpartPkg:walletPkg}));
 }}]});
assert.ok(!Object.keys(built.metafile.inputs).some(path=>path.includes('/core/dist/')),'Duplicate Core cohort refused');
const source=[];for(const name of Object.keys(built.metafile.inputs)){if(name.startsWith('admitted:')||name.startsWith('<'))continue;const path=resolve(root,name);if(path.startsWith(root+'/packages/'))source.push({path,sha256:hash(await readFile(path))});}
for(const name of ['packages/e2e/fixtures/native-maker-session.ts','packages/extension/src/popup/protocol-owner.tsx','packages/extension/src/popup/utxo-session-signing.ts',
 'packages/core/src/swaps/basicswap/protocol-bridge-host.ts','packages/core/src/swaps/basicswap/settlement-runtime.ts','packages/core/src/swaps/basicswap/settlement-store.ts','packages/core/src/swaps/basicswap/settlement-transport.ts',
 'packages/core/src/keystore.ts','packages/core/src/payments/utxo-spend-ledger.ts','packages/core/src/api/client.ts','packages/core/src/chain/registry.ts','packages/wasm/src/index.ts'])if(!source.some(row=>row.path===join(root,name)))throw Error('Actual source closure is incomplete');
return {admitted,built,source,activation,wowPolicy,ioQualification,nativeAdmission:native.metadata,checkNativeAdmission:native.check,readArtifacts,withProfile,bounded,chromium,firefox,WebSocketServer,Transaction,hash};
}
export async function main(args=process.argv.slice(2),env=process.env) {
const options=admit(args,env),q=options.out;
if(options.browser==='firefox')assertFirefoxFocusPlatform();
// Refuse existing output before loading build/browser dependencies. Never remove caller paths.
await mkdir(q,{mode:0o700});
const writeReport=(path,bytes)=>writeFile(path,bytes,{flag:'wx',mode:0o600});
let {admitted,built,source,activation,wowPolicy,ioQualification,nativeAdmission,checkNativeAdmission,readArtifacts,withProfile,bounded,chromium,firefox,WebSocketServer,Transaction,hash}=await prepareFixture(options);
const focusedFirefox=options.browser==='firefox'?await prepareFirefoxNativeFocus(firefox,q):undefined;
const common=await import('./basicswap-protocol-owner.mjs');
const peerArtifacts={...admitted,js:admitted.counterpartyJs,wasm:admitted.counterpartyWasm,manifest:admitted.manifest.counterparty};
let publicPeers=[];
const subscriptions=new Map();let paused=[],foregroundPage;
let state;const reset=()=>{state={fundingUnknown:false,refundUnknown:false,fundingPosts:0,refundPosts:0,watchPosts:0,wowPosts:0,capabilitiesReads:0,ltcReads:0,relayConnections:0,events:[],headers:new Map(),wireDigests:[],fundingWire:undefined,ltc:undefined};};reset();
const send=(res,status,value)=>{const bytes=typeof value==='string'?value:JSON.stringify(value);res.writeHead(status,{'Content-Type':typeof value==='string'?'text/plain':'application/json','Cache-Control':'no-store'});res.end(bytes);};
const server=createServer(async(req,res)=>{try{
 const path=req.url;
 if(req.method==='GET'&&path==='/'){res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':`default-src 'none';worker-src 'none';script-src 'self' 'wasm-unsafe-eval';style-src 'unsafe-inline';connect-src 'self' ws://127.0.0.1:${server.address().port}`});res.end('<script type="module" src="/fixture.js"></script>');return;}
 if(req.method==='GET'&&path==='/fixture/focus-target'){res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':"default-src 'none'"});res.end('<title>Focus test control</title><p>Temporary focus target</p>');return;}
 if(req.method==='GET'&&path==='/fixture/foreground-away'){foregroundPage??=await activePage.context().newPage();await foregroundPage.goto(origin+'/fixture/focus-target');await foregroundPage.bringToFront();send(res,200,{ok:true});return;}
 if(req.method==='GET'&&path==='/fixture/foreground-back'){await activePage.bringToFront();send(res,200,{ok:true});return;}
 if(req.method==='GET'&&path==='/fixture.js'){res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'});res.end(built.outputFiles[0].contents);return;}
 if(req.method==='GET'&&['/swap_core_bg.wasm','/counterparty_core_bg.wasm','/smirk_wasm_bg.wasm'].includes(path)){res.writeHead(200,{'Content-Type':'application/wasm','Cache-Control':'no-store'});res.end(path.startsWith('/swap_')?admitted.wasm:path.startsWith('/counterparty_')?admitted.counterpartyWasm:admitted.walletWasm);return;}
 if(req.method==='GET'&&path==='/api/v1/capabilities'){state.capabilitiesReads++;const features={native_ltc_evidence:true,native_wow_evidence:true};if(state.capabilityMode==='watch-missing-ltc')delete features.native_ltc_evidence;if(state.capabilityMode==='watch-false-wow')features.native_wow_evidence=false;send(res,200,{features});return;}
 if(req.method==='GET'&&path==='/api/v1/wallet/heights'){send(res,200,{btc:null,ltc:106,xmr:null,wow:51,grin:null});return;}
 if(req.method==='GET'&&path==='/fixture/last-ltc'){send(res,200,{wire:state.lastLtc});return;}
 if(req.method==='GET'&&path==='/fixture/events'){send(res,200,state.events);return;}
 if(req.method==='GET'&&path==='/fixture/stats'){send(res,200,{fundingPosts:state.fundingPosts,refundPosts:state.refundPosts,watchPosts:state.watchPosts,capabilitiesReads:state.capabilitiesReads,ltcReads:state.ltcReads,relayConnections:state.relayConnections,eventsCount:state.events.length,wireDigests:state.wireDigests});return;}
 if(req.method==='GET'&&path==='/fixture/await-listener'){const deadline=performance.now()+3000;while(![...subscriptions.values()].some(value=>value.size)){if(performance.now()>deadline){send(res,503,{error:'Listener unavailable'});return;}await new Promise(resolve=>setTimeout(resolve,5));}send(res,200,{ok:true});return;}
 if(req.method==='GET'&&path==='/fixture/pause-close'){paused=[...subscriptions.keys()].filter(socket=>socket.readyState===1);assert.ok(paused.length>0);for(const socket of paused)socket._socket.pause();send(res,200,{ok:true});return;}
 if(req.method==='GET'&&path==='/fixture/release-close'){for(const socket of paused)socket._socket.resume();paused=[];send(res,200,{ok:true});return;}
 if(req.method!=='POST'){send(res,404,{});return;}
 const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>8*1024*1024){req.destroy();return;}chunks.push(chunk);}const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 if(path==='/fixture/inventory'){assert.ok(body.trade===0||body.trade===1);state.inventoryTrade=body.trade;send(res,200,{ok:true});return;}
 if(path==='/fixture/incoming'){assert.ok(Array.isArray(body.events)&&body.events.length>0&&body.events.length<=8);for(const wire of body.events){assert.equal(typeof wire,'string');assert.ok(Buffer.byteLength(wire)<=72*1024);const event=JSON.parse(wire);assert.equal(event.kind,4859);for(const[socket,requests]of subscriptions)for(const[id,filter]of requests){if(socket.readyState===1&&event.created_at>=filter.since)socket.send(JSON.stringify(['EVENT',id,event]));}}send(res,200,{ok:true});return;}
 if(path==='/fixture/control'){for(const key of Object.keys(body))if(!['fundingUnknown','refundUnknown','ltc','capabilityMode','ltcUnavailable','wow','wowUnknown'].includes(key))throw Error('Unknown fixture control');Object.assign(state,body);if(body.ltc){const source=body.ltc;const put=(height,hex)=>{assert.match(height,/^(0|[1-9][0-9]*)$/);assert.match(hex,/^[0-9a-f]{160}$/);state.headers.set(height,hex);};for(const row of source.tip.headers)put(row.height,row.hex);if(source.prior_anchor)put(source.prior_anchor.height,source.prior_anchor.hex);for(const role of ['lock','refund','claim'])if(source[role]?.inclusion){put(source[role].inclusion.height,source[role].inclusion.header);for(const row of source[role].birth_previous_headers)put(row.height,row.hex);}}send(res,200,{ok:true});return;}
 if(path==='/api/v1/wallet/utxo/utxos'){assert.equal(body.asset,'ltc');send(res,200,{asset:'ltc',address:body.address,utxos:Array.from({length:(state.inventoryTrade??0)+1},(_,index)=>({txid:hash('synthetic-selected-maker-input-'+index),vout:300,value:200000,height:1}))});return;}
 if(path==='/api/v1/wallet/utxo/balance'){send(res,200,{asset:'ltc',address:body.address,confirmed:200000*((state.inventoryTrade??0)+1),unconfirmed:0});return;}
 if(path==='/api/v1/wallet/utxo/fee'){send(res,200,{asset:'ltc',sat_per_vb:1});return;}
 if(path==='/api/v1/wallet/lws/unspent_outs'){assert.equal(body.asset,'wow');assert.equal(typeof body.address,'string');assert.match(body.view_key,/^[0-9a-f]{64}$/);send(res,200,{outputs:[],per_byte_fee:1,fee_mask:1});return;}
 if(path==='/api/v1/wallet/lws/wow_watch'){
  state.watchPosts++;assert.equal(typeof body.joint_view_key,'string');assert.match(body.joint_view_key,/^[0-9a-f]{64}$/);
  send(res,200,{preparation_digest:body.preparation_digest,address:body.address,restore_origin:body.restore_origin,start_height:body.restore_origin,scanned_height:body.restore_origin+1,tip_height:body.restore_origin+2,tip_hash:hash('synthetic-watch-tip')});return;
 }
 if(path==='/api/v1/wallet/utxo/ltc_evidence'){
  state.ltcReads++;assert.match(body.lock_txid,/^[0-9a-f]{64}$/);assert.match(body.refund_txid,/^[0-9a-f]{64}$/);assert.match(body.claim_txid,/^[0-9a-f]{64}$/);
  for(const key of ['lock_script_pubkey','refund_script_pubkey'])assert.ok(typeof body[key]==='string'&&/^(?:[0-9a-f]{2}){1,256}$/.test(body[key]));
  // Inert honest-node policy: actual headers are parsed and MTP is recomputed
  // by product native code; null transactions remain unknown, never absent.
  const headers=[];let previous=Buffer.alloc(32);for(let height=0;height<=105;height++){
   const bytes=Buffer.alloc(80);bytes.writeInt32LE(1,0);previous.copy(bytes,4);bytes.writeUInt32LE(10000+height*150,68);bytes.writeUInt32LE(0x1e0ffff0,72);
   previous=createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest();headers.push({height:String(height),hex:bytes.toString('hex'),hash:Buffer.from(previous).reverse().toString('hex')});
  }
  let prior=null;if(body.prior_tip_height!==undefined){assert.match(body.prior_tip_height,/^(0|[1-9][0-9]*)$/);const row=headers[Number(body.prior_tip_height)];assert.ok(row);assert.equal(row.hash,body.prior_tip_hash);prior={height:row.height,hash:row.hash,hex:row.hex};}
  const tip=headers[105];send(res,200,{schema_version:1,source_id:hash('synthetic-selected-Fulcrum-source'),tip:{height:'105',hash:tip.hash,headers:headers.slice(95).map(({height,hex})=>({height,hex}))},prior_anchor:prior,lock:null,refund:null,claim:null,unspent:{lock:{script_pubkey:body.lock_script_pubkey,rows:[]},refund:{script_pubkey:body.refund_script_pubkey,rows:[]}}});return;
 }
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
ws.on('connection',socket=>{state.relayConnections++;subscriptions.set(socket,new Map());socket.on('close',()=>subscriptions.delete(socket));socket.on('message',data=>{try{
 const frame=JSON.parse(data.toString());
 if(frame[0]==='REQ'){assert.equal(frame.length,3);assert.equal(typeof frame[1],'string');assert.deepEqual(frame[2].kinds,[4859]);assert.deepEqual(frame[2]['#t'],['bsx']);assert.ok(Number.isSafeInteger(frame[2].since)&&frame[2].since>=0);subscriptions.get(socket).set(frame[1],frame[2]);socket.send(JSON.stringify(['EOSE',frame[1]]));return;}
 if(frame[0]==='CLOSE'){subscriptions.get(socket)?.delete(frame[1]);return;}
 assert.equal(frame[0],'EVENT');assert.equal(frame[1]?.kind,4859);assert.ok(frame[1]?.tags?.some(tag=>tag[0]==='t'&&tag[1]==='bsx'));
 const wire=data.toString();assert.ok(wire.startsWith('["EVENT",')&&wire.endsWith(']'));state.events.push(wire.slice(9,-1));socket.send(JSON.stringify(['OK',frame[1].id,true,'']));
 }catch{socket.close();}});});
const origin=await bounded(listenMakerQualification(server),'loopback listen'),relay=origin.replace('http:','ws:')+'/relay';
let password=randomBytes(32).toString('hex'),activePage,blocked=0;const started=performance.now();
try{
 // Bind the named synthetic initializer only after the actual loopback listener owns its port.
 const final=await prepareFixture(options,server);assert.deepEqual(final.admitted.manifest,admitted.manifest);({built,source,wowPolicy,ioQualification,nativeAdmission,checkNativeAdmission}=final);checkNativeAdmission();
 await writeReport(q+'/inputs.json',JSON.stringify({artifacts:admitted.manifest,nativeAdmission,source,bundleSha256:hash(built.outputFiles[0].contents),activation:activation.provenance,wowPolicy:wowPolicy.provenance,ioQualification:ioQualification.provenance},null,2)+'\n');
 await writeReport(q+'/bundle.js',built.outputFiles[0].contents);
 const profileRunner=options.browser==='chromium'?work=>withChromiumNativeFocus(chromium,work,receipt=>writeReport(q+'/browser-terminal.json',JSON.stringify(receipt,null,2)+'\n')):work=>withProfile(focusedFirefox,work);
 const result=await profileRunner(async(context)=>{
  const peers=[];let pageError='none';try{
   peers.push(await common.createPublicPeer(peerArtifacts,true));peers.push(await common.createPublicPeer(peerArtifacts,true));
   if(typeof context.routeWebSocket!=='function')throw Error('WebSocket interception unavailable');
   await context.routeWebSocket(url=>url.href!==relay,route=>{blocked++;route.close();});
   await context.route('**/*',async route=>{const request=route.request();if(allowedRequest(request.url(),origin)||options.browser==='firefox'&&await allowedMakerRelayHandshake(request,origin))return route.continue();blocked++;return route.abort();});
   const page=await context.newPage();activePage=page;page.on('pageerror',error=>{pageError=error.name==='TypeError'?'TypeError':error.name==='ReferenceError'?'ReferenceError':'script_error';});
   const tracker=await common.installOwnerPhaseSink(page,options.browser,()=>{});
   await common.installContinuationPeer(page,origin,tracker,peers[0],options.browser);
   await common.installContinuationPeer(page,origin,tracker,peers[1],options.browser,true);
   await page.goto(origin);await page.bringToFront();await page.waitForFunction(()=>!!globalThis.makerSessionFixture);
   const browser=await page.evaluate(()=>navigator.userAgent);
   const expected=await bounded(page.evaluate(input=>makerSessionFixture.run(input),{password,relay}),'genuine original Session maker',240000);
   assert.equal(expected.schema,1);assert.deepEqual(expected.platformStorage,{local:'indexeddb-backed-e2e-adapter',session:'memory',privilegedChromeStorage:false});assert.equal(expected.walletSigns,0);assert.ok(expected.passwordApprovals>0);assert.equal(blocked,0);
   return{ok:true,mode:'genuine-maker-session',platform:process.platform,node:process.version,browser,engine:'headless ephemeral '+options.browser,chromiumFocusMode:options.browser==='chromium'?'owned-loopback-cdp-noDefaults':'not-applicable',actualWalletKeystore:true,actualChromeLocalStorageWrapper:true,platformStorage:expected.platformStorage,actualIndexedDB:true,actualNativeOwner:true,shippingProductActor:true,separateSyntheticCounterparty:true,actualSessionFactory:true,publicFactoryClosed:true,syntheticMakerIoConstructor:true,ordinaryFundingQualified:false,loopbackOnly:true,blocked,properties:expected.properties,passwordApprovals:expected.passwordApprovals,nativeLifecycle:expected.nativeLifecycle,walletSigns:expected.walletSigns,fundingPosts:state.fundingPosts,refundPosts:state.refundPosts,relayConnections:state.relayConnections,eventsCount:state.events.length,elapsedMonotonicMs:Math.floor(performance.now()-started)};
  }catch{let phase='before_fixture',failure;try{const value=await bounded(activePage.evaluate(()=>({phase:globalThis.makerSessionFixture?.phase()??'before_fixture',failure:globalThis.makerSessionFixture?.failure()})),'closed phase',1000);phase=value.phase;failure=value.failure;}catch{}return{ok:false,mode:'genuine-maker-session',phase,pageError,failure,blocked,fundingPosts:state.fundingPosts,refundPosts:state.refundPosts,watchPosts:state.watchPosts,relayConnections:state.relayConnections,eventsCount:state.events.length,elapsedMonotonicMs:Math.floor(performance.now()-started)};}
  finally{const outcomes=await Promise.allSettled(peers.map(peer=>peer.close()));publicPeers=peers.map(peer=>peer.metadata());const failed=outcomes.filter(row=>row.status==='rejected');if(failed.length)throw new AggregateError(failed.map(row=>row.reason),'Public counterparty retirement refused');}
 });
 result.publicPeers=publicPeers;result.firefoxFocusMode=options.browser==='firefox'?'pinned-official-public-bidi':'not-applicable';
 await writeReport(q+'/case.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
 if(!result.ok)throw Error('Genuine original Session maker qualification refused');
 await verifyMakerCompletion(source,readArtifacts,admitted,hash,checkNativeAdmission);
 await writeReport(q+'/results.json',JSON.stringify({ok:true,sourceBeforeAfterMatch:true,results:[result],limits:['Public factory closure and explicit synthetic maker-I/O constructor are separate checks; no ordinary source admission','Fundless synthetic peer and selected-node source only','Synthetic counterparty CONNECT, BID and MSG3 run in separate Node workers; no Firefox follower performance claim','One focused original Session maker/foreground flow, not canonical11','Foreground covers actual DOM blur and cancellation, not an elapsed30second publication grant-timeout claim','Headless source fixture; no packaged/signed/mainnet/release/video qualification','No privileged Chrome storage service qualification; local Chrome API is an IDB-backed E2E adapter and session storage is RAM','No runtime activation']},null,2)+'\n');
}finally{password='';for(const socket of paused)socket._socket.resume();for(const client of ws.clients)client.terminate();await bounded(new Promise(resolve=>ws.close(resolve)),'relay cleanup',5000);server.closeAllConnections();await bounded(new Promise(resolve=>server.close(resolve)),'HTTP cleanup',5000);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
