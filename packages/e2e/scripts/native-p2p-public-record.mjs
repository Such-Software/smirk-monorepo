#!/usr/bin/env node
/** Record one genuine staged extension's public native case, never a fixture. */
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {chmodSync,lstatSync,mkdirSync,readFileSync,realpathSync,statfsSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {proveBuild} from '../fixtures/E-swaps-build.mjs';
import {candidateFromStaged} from './rebind-release-candidate.mjs';
import {nativeP2PCaptureRestriction} from '../fixtures/native-p2p-capture.mjs';
import {storyboard} from './E-swaps-encode.mjs';
import {assertPrivateCapture} from '../capture-policy.mjs';

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const ROLES=new Set(['ordinary-follower','reverse-requester']);
export const RECORD_LIMITS=Object.freeze({frames:7200,bytes:512*1024*1024,seconds:1800,waitSeconds:900});
export class NativeRecordRefusal extends Error {}
const refuse=reason=>{throw new NativeRecordRefusal('Native public recording refused: '+reason+'.');};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

export function recordOptions(argv){
 const options={};
 for(let i=0;i<argv.length;i+=2){
  const key=argv[i],value=argv[i+1];
  if(!['--activate','--version','--staged','--run','--source','--dist','--profile','--out','--case','--role','--seconds','--wait-seconds'].includes(key)
    ||Object.hasOwn(options,key)||!value||value.startsWith('--'))refuse('unknown, repeated or missing argument');
  options[key]=value;
 }
 options['--version'] ??= '0.3.2';
 if(!['0.3.2','0.3.3'].includes(options['--version']))refuse('unsupported release version');
 if(options['--activate']!=='native-p2p-public-v1'||!ROLES.has(options['--role'])
   ||!/^[1-9][0-9]{0,9}$/.test(options['--run']??'')||!/^[0-9a-f]{40}$/.test(options['--source']??'')
   ||!/[1-9a-f]/.test(options['--source'])||!/^[0-9a-f]{64}$/.test(options['--case']??'')||!/[1-9a-f]/.test(options['--case']))refuse('activation or exact public case/source/role identity');
 for(const key of ['--staged','--dist','--profile','--out'])if(!isAbsolute(options[key]??'')||/[\x00-\x1f\x7f]/.test(options[key]))refuse('absolute public artifact/profile/output path required');
 for(const [key,max]of [['--seconds',RECORD_LIMITS.seconds],['--wait-seconds',RECORD_LIMITS.waitSeconds]])
  if(!/^[1-9][0-9]{0,3}$/.test(options[key]??'')||Number(options[key])>max)refuse('recording or admission wait exceeds its fixed bound');
 if(options['--profile']===options['--out'])refuse('profile and output overlap');
 return Object.freeze(options);
}

/** No profile contents are inspected, copied, removed or logged. */
export function buildPath(path,{privateLeaf=false,absent=false,build=join(homedir(),'Build'),uid=process.getuid()}={}){
 if(!isAbsolute(path)||resolve(path)!==path||path===build||!path.startsWith(build+'/')||/[\x00-\x1f\x7f]/.test(path))refuse('path must be physical and below Build');
 let current=path;
 while(true){
  let stat;try{stat=lstatSync(current);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(stat){
   if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(current)!==current||![0,uid].includes(stat.uid)||(stat.mode&0o022))refuse('directory custody is redirected or writable by another principal');
   if(current===path&&(absent||privateLeaf&&(stat.uid!==uid||(stat.mode&0o777)!==0o700)))refuse('output exists or private profile mode/owner differs');
  }else if(current!==path||!absent)refuse('required directory is absent');
  if(current==='/')break;current=dirname(current);
 }
 return path;
}

export function separateRecordingRoots(options){
 for(const writable of ['--out','--profile'])for(const other of ['--out','--profile','--staged','--dist']){
  if(writable===other)continue;const left=options[writable],right=options[other];
  if(left===right||left.startsWith(right+'/')||right.startsWith(left+'/'))refuse('recording/profile writes overlap each other or the staged artifact');
 }
}

export function stagedRecordingProof(options,{candidate=candidateFromStaged,prove=proveBuild,git=(args)=>execFileSync('/usr/bin/git',args,{cwd:ROOT,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()}={}){
 if(git(['rev-parse','HEAD'])!==options['--source']||git(['status','--porcelain','--untracked-files=normal'])!=='')refuse('recording source must be clean at the selected candidate source');
 const version=options['--version']??'0.3.2';
 if(!['0.3.2','0.3.3'].includes(version))refuse('unsupported release version');
 const selected=candidate({expectedVersion:version,staged:options['--staged'],run:options['--run'],source:options['--source']});
 if(selected.version!==version||selected.sourceCommit!==options['--source']||selected.run!==options['--run'])refuse('staged release candidate identity differs');
 const proof=prove({distDir:options['--dist'],zipPath:join(options['--staged'],selected.chromeZip.file),expectZipSha256:selected.chromeZip.sha256});
 if(proof.manifestVersion!==selected.version||proof.zip?.matchesDist!==true||proof.zip.sha256!==selected.chromeZip.sha256)refuse('extension ZIP and unpacked tree differ');
 return Object.freeze({candidate:selected,build:proof});
}

export function boundedTimeline(timeline,limits=RECORD_LIMITS){
 let frames=0,bytes=0,exhausted=false;
 const frame=timeline.frame.bind(timeline);
 timeline.frame=(...args)=>{
  if(exhausted)return;
  if(frames>=limits.frames||bytes+args[1].length>limits.bytes){exhausted=true;return;}
  frames++;bytes+=args[1].length;frame(...args);
 };
 return Object.freeze({status:()=>Object.freeze({frames,bytes,exhausted})});
}

/** Two admitted observations are required before starting the screenshot loop. */
export async function awaitPublicCase(context,restriction,{deadline,now=Date.now,pause=sleep,stopped=()=>false}={}){
 while(now()<deadline&&!stopped()){
  for(const page of context.pages()){
   try{
    const first=await restriction.inspect(page);if(!first.eligible)continue;
    await pause(250);const second=await restriction.inspect(page);
    if(!stopped()&&second.eligible&&first.epoch===second.epoch)return page;
   }catch{/* A page transition grants no recording admission. */}
  }
  await pause(250);
 }
 refuse('public case did not become stable before admission stopped or timed out');
}

/** The only screenshot constructor receives the fixed native restriction. */
export async function startPublicRecorder(context,options,origin,{PageRecorder,WalletTimeline,Canary,stopped=()=>false,admission={}}){
 const restriction=nativeP2PCaptureRestriction(options['--case'],origin);
 const selected=await awaitPublicCase(context,restriction,{deadline:Date.now()+Number(options['--wait-seconds'])*1000,stopped,...admission});
 const timeline=new WalletTimeline(options['--out'],options['--role'],options['--run'],true),bound=boundedTimeline(timeline);
 const recorder=new PageRecorder(selected,options['--role'],timeline,new Canary(),restriction);recorder.start();
 return {selected,timeline,bound,recorder};
}

function cleanEnvironment(){
 const env={};for(const key of ['HOME','PATH','LANG','DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','XDG_RUNTIME_DIR'])if(process.env[key])env[key]=process.env[key];
 return env;
}
function ffmpeg(args){
 const child=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-nostdin',...args],{env:cleanEnvironment(),encoding:'utf8',timeout:300000,maxBuffer:1024*1024});
 if(child.status!==0)refuse('owned video encoder failed or timed out');
}
/** Preserve actual elapsed time and withheld intervals, with no trim or speed-up. */
export function encodePublicObservation(out,timeline,{run=ffmpeg,verify=verifyObservationVideo}={}){
 if(!timeline.frames.length)refuse('no guarded public frames');
 const card=join(out,'withheld.jpg');
 run(['-f','lavfi','-i','color=c=0x202024:s=760x1200','-frames:v','1',card]);chmodSync(card,0o600);
 const board=storyboard(timeline,()=>card),start=board[0]?.at,end=timeline.stoppedAt;
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)refuse('invalid observed timeline interval');
 const image=item=>item.image.frame?'frames/'+item.image.frame:'withheld.jpg';
 const lines=[];
 for(let i=0;i<board.length;i++){
  const name=image(board[i]);if(!/^(withheld\.jpg|frames\/[0-9]+-[0-9a-f]{12}\.jpg)$/.test(name))refuse('unexpected guarded frame filename');
  const duration=((board[i+1]?.at??end)-board[i].at)/1000;
  if(duration<0)refuse('timeline moved backward');lines.push(`file '${name}'`,`duration ${Math.max(0.001,duration).toFixed(3)}`);
 }
 lines.push(`file '${image(board.at(-1))}'`);writeFileSync(join(out,'frames.concat'),lines.join('\n')+'\n',{mode:0o600,flag:'wx'});
 const video=join(out,'public-observation.mp4');
 run(['-f','concat','-safe','1','-reinit_filter','0','-i',join(out,'frames.concat'),'-vf','scale=760:1200:force_original_aspect_ratio=decrease,pad=760:1200:(ow-iw)/2:(oh-ih)/2:color=0x202024,fps=30,format=yuv420p','-t',((end-start)/1000).toFixed(3),'-c:v','libx264','-crf','20','-preset','veryfast','-movflags','+faststart','-fs',String(RECORD_LIMITS.bytes),video]);chmodSync(video,0o600);
 verify(video,end-start);
 return {file:'public-observation.mp4',sha256:digest(readFileSync(video)),durationMs:end-start,speed:1};
}

export function verifyObservationVideo(file,durationMs){
 const stat=lstatSync(file);if(!stat.isFile()||stat.size<1||stat.size>RECORD_LIMITS.bytes)refuse('encoded video is absent or exceeds its bound');
 const child=spawnSync('ffprobe',['-v','error','-show_entries','format=duration','-of','json',file],{env:cleanEnvironment(),encoding:'utf8',timeout:10000,maxBuffer:65536});
 let duration;try{duration=Number(JSON.parse(child.stdout).format.duration)*1000;}catch{refuse('encoded duration is unavailable');}
 if(child.status!==0||!Number.isFinite(duration)||Math.abs(duration-durationMs)>250)refuse('encoded duration differs from the observed interval');
}

/** Retire only the context this invocation owns; retain all wallet/profile data. */
export async function retirePublicRecording(recorder,context,{launchStarted=false,bound=async promise=>Promise.race([promise,sleep(15000,undefined,{ref:false}).then(()=>false)])}={}){
 recorder?.pause();
 const stopped=recorder?Promise.resolve(recorder.stop()).then(()=>true,()=>false):Promise.resolve(true);
 let browserRetired=!context&&!launchStarted;
 if(context){try{browserRetired=await bound(Promise.resolve(context.close()).then(()=>true,()=>false))===true;}catch{browserRetired=false;}}
 const recorderRetired=await bound(stopped)===true;
 return {browserRetired,recorderRetired};
}

/** Finish footage explicitly, without declaring a protocol or chain result. */
export function publicRecordingControl(target=process){
 let canceled=false,finished=false;
 const cancel=()=>{canceled=true;},finish=()=>{finished=true;};
 target.on('SIGINT',cancel);target.on('SIGTERM',cancel);target.on('SIGUSR1',finish);
 return Object.freeze({
  stopped:()=>canceled||finished,
  lifecycle:({exhausted,pageClosed})=>canceled?'interrupted':exhausted?'capacity-exhausted':pageClosed?'page-closed':finished?'operator-finished':'observation-completed',
  dispose(){target.removeListener('SIGINT',cancel);target.removeListener('SIGTERM',cancel);target.removeListener('SIGUSR1',finish);},
 });
}

export async function recordNativePublic(options){
 if(!['darwin','linux'].includes(process.platform))refuse('this owned profile lane requires macOS or Linux');
 assertPrivateCapture();if(process.env.FOOTAGE!=='guarded')refuse('FOOTAGE=guarded is required');
 separateRecordingRoots(options);const out=buildPath(options['--out'],{absent:true});
 buildPath(options['--staged']);buildPath(options['--dist']);buildPath(options['--profile'],{privateLeaf:true});
 const disk=statfsSync(dirname(out));if(Number(disk.bavail)*Number(disk.bsize)<2*1024*1024*1024)refuse('less than two GiB of recording headroom');
 const proof=stagedRecordingProof(options);
 mkdirSync(out,{mode:0o700});
 const receipt={schema:1,kind:'native-p2p-public-observation',version:proof.candidate.version,source:options['--source'],run:options['--run'],wrapper:proof.candidate.buildsWrapper,role:options['--role'],case32:options['--case'],build:proof.build,
  operatorDriven:true,fixtureProjection:false,syntheticChain:false,liveChainVerified:false,protocolResultVerified:false,platformSignaturesVerified:false,releaseQualified:false,published:false,automaticHoldPolicyVerified:false,buildRevalidated:false,visualRedaction:'solid-dark-card',
  lifecycle:'incomplete',browserRetired:false,video:null};
 let context,recorder,timeline,bound,launchStarted=false;const control=publicRecordingControl();
 try{
  const {chromium}=await import('@playwright/test');
  const {PageRecorder,WalletTimeline,Canary}=await import('../fixtures/E-swaps-footage.ts');
  launchStarted=true;context=await chromium.launchPersistentContext(options['--profile'],{headless:false,channel:'chromium',viewport:{width:760,height:1200},env:cleanEnvironment(),args:[`--disable-extensions-except=${options['--dist']}`,`--load-extension=${options['--dist']}`]});
  let worker=context.serviceWorkers()[0];if(!worker)worker=await context.waitForEvent('serviceworker',{timeout:30000});
  const workerURL=new URL(worker.url()),origin=workerURL.protocol+'//'+workerURL.host;
  if(!/^chrome-extension:\/\/[a-p]{32}$/.test(origin))refuse('loaded extension origin unavailable');
  const page=await context.newPage();await page.goto(origin+'/popup.html');
  const started=await startPublicRecorder(context,options,origin,{PageRecorder,WalletTimeline,Canary,stopped:control.stopped});
  const {selected}=started;({timeline,bound,recorder}=started);
  const deadline=Date.now()+Number(options['--seconds'])*1000;
  while(Date.now()<deadline&&!control.stopped()&&!selected.isClosed()&&!bound.status().exhausted)await sleep(100);
  receipt.lifecycle=control.lifecycle({exhausted:bound.status().exhausted,pageClosed:selected.isClosed()});
 }finally{
  const retirement=await retirePublicRecording(recorder,context,{launchStarted});Object.assign(receipt,retirement);timeline?.close();
  control.dispose();
  receipt.capture=bound?.status()??{frames:0,bytes:0,exhausted:false};
  writeFileSync(join(out,'observation.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600,flag:'wx'});
 }
 if(!receipt.browserRetired||!receipt.recorderRetired)refuse('owned browser or recorder retirement is unknown; retain its profile');
 if(!['observation-completed','operator-finished'].includes(receipt.lifecycle)||!receipt.capture.frames)refuse('observation interrupted, exhausted or has no public frames');
 const finalProof=stagedRecordingProof(options);
 if(JSON.stringify(finalProof)!==JSON.stringify(proof))refuse('staged artifact changed during observation');
 receipt.buildRevalidated=true;receipt.video=encodePublicObservation(out,timeline.data);
 writeFileSync(join(out,'video-receipt.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600,flag:'wx'});
 return receipt;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const options=recordOptions(process.argv.slice(2));console.log('Native public recorder PID '+process.pid+'; SIGUSR1 finishes footage, SIGINT cancels.');await recordNativePublic(options);console.log('Native public observation retained; protocol and live-chain qualification are separate.');}
 catch(error){console.error(error instanceof NativeRecordRefusal?error.message:'Native public recording failed during owned preparation/capture; private diagnostics are withheld. Retain the profile and evidence.');process.exitCode=1;}
}
