#!/usr/bin/env node
/** Default-off macOS qualification. No wallet, registration, signing or funds. */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { assertPrivatePath, BINARY_NAME, bundleDigest, captureArgs, captureFailure, captureSummary, CANARY_NAME, loopbackPacket, OBSERVER_SCOPE, packetShape, qualifyNativeEvidence, sha256, NativePrivacyError, safeNativeFailure as safeFailure, privilegedCaptureArgs } from '../fixtures/native-startup-privacy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2];
const inputs = process.argv.slice(3);
function arg(name) {
  const at = inputs.indexOf('--' + name);
  const value = at >= 0 ? inputs[at + 1] : undefined;
  if (!value || value.startsWith('--')) throw new NativePrivacyError('Missing --' + name + '.');
  return resolve(value);
}
function command(file, args, options = {}) {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 15_000, maxBuffer: 2 * 1024 * 1024, ...options });
  if (r.error || r.status !== 0) throw new NativePrivacyError('Qualification command failed: ' + file.split('/').at(-1) + ', exit ' + r.status + '.');
  return r.stdout;
}
function ax(binary, ...args) {
  const value = JSON.parse(command(binary, args.map(String)).trim());
  if (value.error) throw new NativePrivacyError('Accessibility helper refused the isolated profile.');
  return value;
}
async function until(probe, label, limit = 15_000) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    if (await probe()) return;
    await sleep(200);
  }
  throw new NativePrivacyError('No witness before deadline: ' + label + '.');
}
function privateDirectory(path) { mkdirSync(path, { recursive: true, mode: 0o700 }); chmodSync(path, 0o700); return path; }

function inspect() {
  if (platform() !== 'darwin') throw new NativePrivacyError('Native qualification requires macOS.');
  if (process.getuid() === 0) throw new NativePrivacyError('Run the qualification driver as your ordinary user. Only tcpdump may use sudo.');
  if (!['--plan','--observe-ui','--run'].includes(mode)) throw new NativePrivacyError('Choose --plan, --observe-ui or --run; no capability is enabled by default.');
  const manifestPath = arg('manifest'), axBinary = arg('ax');
  const root = dirname(manifestPath);
  assertPrivatePath(manifestPath, dirname(root));
  const manifest = JSON.parse(readFileSync(manifestPath,'utf8'));
  if (!BINARY_NAME.test(manifest.binaryName) || !CANARY_NAME.test(manifest.canaryName)
    || manifest.bundleId !== 'cash.smirk.privacy.' + manifest.binaryName.slice(5)
    || !/^[a-f0-9]{40}$/.test(manifest.sourceCommit)) throw new NativePrivacyError('Candidate identity does not match its dedicated qualification namespace.');
  const app = assertPrivatePath(manifest.app, root);
  if (bundleDigest(app) !== manifest.bundleSha256) throw new NativePrivacyError('Candidate bundle changed after its manifest was retained.');
  const info = JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',join(app,'Contents/Info.plist')]));
  if (info.CFBundleIdentifier !== manifest.bundleId || info.CFBundleExecutable !== manifest.binaryName) throw new NativePrivacyError('Built bundle identity differs from the reviewed qualification identity.');
  const binary = assertPrivatePath(join(app,'Contents/MacOS',manifest.binaryName),root);
  const canary = assertPrivatePath(manifest.canary,root);
  if(canary.split('/').at(-1)!==manifest.canaryName)throw new NativePrivacyError('Canary executable name differs from the capture filter.');
  for(const name of [manifest.binaryName,manifest.canaryName]){
    const live=spawnSync('/usr/bin/pgrep',['-x',name],{encoding:'utf8',timeout:5000});
    if(live.status===0)throw new NativePrivacyError('An earlier owned qualification process is still running: '+name+'.');
    if(live.status!==1)throw new NativePrivacyError('Could not establish that earlier qualification processes have stopped.');
  }
  if (sha256(readFileSync(canary)) !== manifest.canarySha256 || sha256(readFileSync(axBinary)) !== manifest.axSha256) throw new NativePrivacyError('Qualification helper changed after review.');
  assertPrivatePath(manifest.config,root);
  const config = JSON.parse(readFileSync(manifest.config,'utf8'));
  if (sha256(readFileSync(manifest.config)) !== manifest.configSha256 || config.identifier !== manifest.bundleId
    || config.mainBinaryName !== manifest.binaryName || config.app.windows[0].incognito === true) throw new NativePrivacyError('Dedicated WebKit or bundle configuration is missing or changed.');
  if (!ax(axBinary,'trusted').trusted) throw new NativePrivacyError('macOS Accessibility permission is unavailable for the reviewed helper.');
  return { root, manifest, binary, canary, axBinary };
}


async function canaryCommand(file,args) {
  return new Promise((resolveResult,reject) => {
    let output='',settled=false;
    const child=spawn(file,args,{stdio:['ignore','pipe','ignore']});
    const done=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolveResult(value);};
    const timer=setTimeout(()=>{child.kill('SIGTERM');done(new NativePrivacyError('Native transport canary exceeded its deadline.'));},12000);
    child.on('error',()=>done(new NativePrivacyError('Native transport canary could not start.')));
    child.stdout.on('data',data=>{output+=data.toString();if(output.length>4096){child.kill('SIGTERM');done(new NativePrivacyError('Native transport canary exceeded its output bound.'));}});
    child.on('close',code=>{if(code!==0)return done(new NativePrivacyError('Native transport canary failed, exit '+code+'.'));try{done(null,JSON.parse(output));}catch{done(new NativePrivacyError('Native transport canary returned invalid evidence.'));}});
  });
}

class Recorder {
  constructor(spec, evidence) { this.spec=spec; this.evidence=evidence; this.child=null; this.current=null; this.stderr=''; this.buffer=''; this.lines=0; this.ready=false; this.problem=null; this.closed=false; this.stopping=false; }
  async start() {
    this.child=spawn('/usr/bin/sudo',privilegedCaptureArgs(this.spec.manifest.binaryName,this.spec.manifest.canaryName),{stdio:['ignore','pipe','pipe'],env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C'}});
    this.child.once('close',()=>{this.closed=true;if(this.ready&&!this.stopping)this.problem='Packet capture terminated during the observation.';});
    this.child.on('error',()=>{this.problem='Packet recorder could not start.';});
    this.child.stderr.on('data',data=>{
      this.stderr+=data.toString();
      if(this.stderr.length>131072) {this.problem='Packet recorder stderr exceeded its bounded inventory.';this.child.kill('SIGINT');}
      if(/listening on pktap/i.test(this.stderr))this.ready=true;
    });
    this.child.stdout.on('data',data=>{
      this.buffer+=data.toString();
      if(this.buffer.length>1048576){this.problem='Packet recorder output exceeded its bounded inventory.';this.child.kill('SIGINT');this.buffer='';return;}
      let end;
      while((end=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,end);this.buffer=this.buffer.slice(end+1);this.record(line);}
    });
    await until(()=>{
      if(this.problem)throw new NativePrivacyError(this.problem);
      if(this.child.exitCode!==null)throw new NativePrivacyError(captureFailure(this.stderr));
      return this.ready;
    },'packet recorder readiness',5000);
  }
  record(line) {
    if(!line.trim())return;
    if(++this.lines>10000){this.problem='Packet recorder exceeded its bounded packet inventory.';this.child.kill('SIGINT');return;}
    if(!this.current){this.problem='Attributed traffic appeared outside an admitted observation phase.';return;}
    const packet=packetShape(line);
    this.current.packets++;
    if(!packet){this.current.unknown++;return;}
    if(this.current.allow==='silence')this.current.unexpected++;
    else if(this.current.allow==='dns') {
      if(![53,853].includes(packet.from.port)&&![53,853].includes(packet.to.port))this.current.unexpected++;
    } else if(!loopbackPacket(packet,this.current.ports))this.current.unexpected++;
  }
  async phase(name,allow,ports,work,holdMs=500) {
    if(this.problem)throw new NativePrivacyError(this.problem);
    const phase={name,packets:0,unknown:0,unexpected:0,witness:false,windowMs:holdMs};
    this.evidence.phases.push(phase);this.current={...phase,allow,ports};
    try {await work();phase.witness=true;await sleep(holdMs);} finally {
      Object.assign(phase,{packets:this.current.packets,unknown:this.current.unknown,unexpected:this.current.unexpected});
      // Keep attribution live between phases; any late packet belongs to the prior phase.
      this.current=Object.assign(phase,{allow,ports});
    }
    if(this.problem)throw new NativePrivacyError(this.problem);
    if(phase.unknown)throw new NativePrivacyError('Packet header format was not recognized in phase '+name+'.');
    if(phase.unexpected)throw new NativePrivacyError('Unexpected attributed traffic in phase '+name+'.');
  }
  async stop() {
    if(!this.child)return;
    this.stopping=true;
    if(this.child.exitCode===null&&this.child.signalCode===null)this.child.kill('SIGINT');
    await until(()=>this.closed,'packet recorder shutdown and stream completion',5000);
    if(this.buffer.trim())this.record(this.buffer);
    if(this.problem)throw new NativePrivacyError(this.problem);
    if(this.child.exitCode!==0)throw new NativePrivacyError(captureFailure(this.stderr));
    const summary=captureSummary(this.stderr);
    this.evidence.capture={...summary,complete:true,metadataFilter: captureArgs(this.spec.manifest.binaryName,this.spec.manifest.canaryName).at(-1)};
  }
}

async function sinks() {
  const hits={http:0,tcp6:0,udp4:0,udp6:0,capabilities:0,unexpected:0};
  const http=createServer((req,res)=>{
    const valid=req.method==='GET'&&!req.headers.authorization&&!req.headers.cookie&&!req.headers['x-api-key']
      &&!req.headers['transfer-encoding']&&(!req.headers['content-length']||req.headers['content-length']==='0');
    if(valid&&req.url==='/native-canary'){hits.http++;res.writeHead(204);res.end();}
    else if(valid&&req.url==='/api/v1/capabilities'){
      hits.capabilities++;res.writeHead(200,{'content-type':'application/json','access-control-allow-origin':'*','connection':'close'});
      res.end(JSON.stringify({contract_version:1,chains:{btc:{enabled:true},ltc:{enabled:true},xmr:{enabled:true},wow:{enabled:true},grin:{enabled:true}},features:{nostr_relay:false},restore:{policy:'create-only'}}));
    }else {hits.unexpected++;req.resume();res.writeHead(403);res.end();}
  });
  const tcp6=createServer((req,res)=>{if(req.method==='GET'&&req.url==='/native-canary')hits.tcp6++;else hits.unexpected++;res.writeHead(204);res.end();});
  const udp4=createSocket('udp4'),udp6=createSocket('udp6');
  for(const [server,key] of [[udp4,'udp4'],[udp6,'udp6']])server.on('message',body=>{if(body.equals(Buffer.from('smirk-public-packet-canary')))hits[key]++;else hits.unexpected++;});
  await Promise.all([new Promise((ok,bad)=>http.once('error',bad).listen(0,'127.0.0.1',ok)),new Promise((ok,bad)=>tcp6.once('error',bad).listen(0,'::1',ok)),new Promise((ok,bad)=>udp4.once('error',bad).bind(0,'127.0.0.1',ok)),new Promise((ok,bad)=>udp6.once('error',bad).bind(0,'::1',ok))]);
  return {hits,httpPort:http.address().port,tcp6Port:tcp6.address().port,udp4Port:udp4.address().port,udp6Port:udp6.address().port,
    async close(){await Promise.all([new Promise(ok=>http.close(ok)),new Promise(ok=>tcp6.close(ok)),new Promise(ok=>udp4.close(ok)),new Promise(ok=>udp6.close(ok))]);}};
}

class Desktop {
  constructor(spec,home){this.spec=spec;this.home=home;this.child=null;}
  call(...args){return ax(this.spec.axBinary,...args);}
  async launch(){
    if(this.child&&this.child.exitCode===null&&this.child.signalCode===null)throw new NativePrivacyError('An earlier owned desktop process is still running.');
    privateDirectory(join(this.home,'tmp'));
    this.child=spawn(this.spec.binary,[],{stdio:'ignore',env:{HOME:this.home,CFFIXED_USER_HOME:this.home,TMPDIR:join(this.home,'tmp'),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8'}});
    this.child.on('error',()=>{});
    await until(()=>{if(this.child.exitCode!==null)throw new NativePrivacyError('Isolated desktop exited before its window appeared.');return this.call('window',this.child.pid).found;},'isolated desktop window',30000);
  }
  shot(){const state=this.call('snapshot',this.child.pid);if(!state.window)throw new NativePrivacyError('Isolated desktop has no accessible window.');if(state.guard)throw new NativePrivacyError('Capture guard withheld UI metadata: '+state.guard+'.');return state;}
  async text(pattern){await until(()=>this.call('match',this.child.pid,pattern.source).match===true,'isolated public UI state '+pattern.source);}
  async press(pattern){await until(()=>this.call('press',this.child.pid,'AXButton',pattern).ok,'isolated public control '+pattern);}
  async edit(url){
    if(!this.call('focus',this.child.pid,'text',0).ok)throw new NativePrivacyError('Public server URL field is unavailable.');
    if(!this.call('select-public-url',this.child.pid,url).ok)throw new NativePrivacyError('Public server URL selection was refused.');
    const result=JSON.parse(command(this.spec.axBinary,['type',String(this.child.pid)],{input:url}));
    if(!result.ok)throw new NativePrivacyError('Public server URL could not be entered.');
    await until(()=>this.call('public-url-is',this.child.pid,url).match===true,'public loopback URL field before Check');
  }
  async quit(){if(!this.child)return;if(this.child.exitCode===null&&this.child.signalCode===null){this.child.kill('SIGTERM');await until(()=>this.child.exitCode!==null||this.child.signalCode!==null,'owned desktop shutdown',5000);}this.child=null;}
}

async function main(){
  const spec=inspect();
  const runtimeFiles=[fileURLToPath(import.meta.url),join(here,'../fixtures/native-startup-privacy.mjs')];
  const runtimeHashes=Object.fromEntries(runtimeFiles.map(path=>[path,sha256(readFileSync(path))]));
  const plan={runtimeHashes,sourceCommit:spec.manifest.sourceCommit,bundleSha256:spec.manifest.bundleSha256,bundleId:spec.manifest.bundleId,mode,scope:OBSERVER_SCOPE,
    captureCommand:['sudo',...privilegedCaptureArgs(spec.manifest.binaryName,spec.manifest.canaryName)],
    administrator:'Only the bounded capture watchdog and tcpdump run elevated. Maximum capture is 180 seconds plus a two-second forced-stop grace. No network settings, packet file, signing, wallet or service mutation.',
    limitations:['A failed DNS ownership witness refuses DNS qualification.','This local candidate has a dedicated bundle/executable and fresh home; WebKit filesystem isolation requires its own witness. It is not the shipped signed binary.','No privacy score or unlimited-duration claim.']};
  if(mode==='--plan'){console.log(JSON.stringify(plan,null,2));return;}
  const out=privateDirectory(join(spec.root,'observations',new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomBytes(3).toString('hex')));
  const home=privateDirectory(join(out,'home'));
  const evidence={schema:1,startedAt:new Date().toISOString(),...plan,phases:[],capture:{complete:false},isolation:{uniqueBundle:true,uniqueWebKitStore:false,freshStore:false},verdict:'unqualified'};
  const recorder=mode==='--run'?new Recorder(spec,evidence):null;
  const phase=recorder?recorder.phase.bind(recorder):async(name,_allow,_ports,work,holdMs=500)=>{const row={name,witness:false,packets:null,unknown:null,unexpected:null,windowMs:holdMs};evidence.phases.push(row);await work();row.witness=true;await sleep(holdMs);};
  let sink,desktop;
  try{
    if(recorder)await recorder.start();
    sink=await sinks();
    {
      for(const [name,kind,port,key] of [['native-http','http',sink.httpPort,'http'],['native-tcp6','tcp6',sink.tcp6Port,'tcp6'],['native-udp4','udp4',sink.udp4Port,'udp4'],['native-udp6','udp6',sink.udp6Port,'udp6']]){
        await phase(name,'loopback',[port],async()=>{const result=await canaryCommand(spec.canary,[kind,String(port)]);if(!result.completed)throw new NativePrivacyError('Native transport canary did not execute: '+kind);await until(()=>sink.hits[key]===1,'native loopback witness');});
      }
      if(recorder)await phase('resolver-dns','dns',[],async()=>{const result=await canaryCommand(spec.canary,['dns',randomBytes(12).toString('hex')+'.example.com']);if(!result.completed)throw new NativePrivacyError('Native resolver canary did not execute.');},1000);
      if(recorder)await phase('webkit-dns','dns',[],async()=>{const result=await canaryCommand(spec.canary,['webkit-dns',randomBytes(12).toString('hex')+'.example.com']);if(!result.completed)throw new NativePrivacyError('WebKit resolver canary did not execute.');},1000);
      if(recorder)for(const name of ['native-http','native-tcp6','native-udp4','native-udp6','resolver-dns','webkit-dns'])if(!evidence.phases.find(row=>row.name===name)?.packets)throw new NativePrivacyError('Packet ownership witness absent: '+name);
    }
    desktop=new Desktop(spec,home);
    await phase('cold-start','silence',[],async()=>{await desktop.launch();await desktop.text(/Wallet server/);await until(()=>desktop.shot().buttons.includes('Choose server'),'fresh onboarding controls');},15000);
    const store=join(home,'Library/Application Support',spec.manifest.bundleId,'smirk-storage.json');
    const saved=existsSync(store)?JSON.parse(readFileSync(store,'utf8')):{};
    if(saved.smirk_keystore_v1)throw new NativePrivacyError('Fresh desktop profile unexpectedly contains a wallet.');
    await phase('community-list','silence',[],async()=>{await desktop.press('^Choose server$');await desktop.press('^Show community servers$');await desktop.text(/Supported assets and restore policies vary/);},3000);
    await phase('community-prefill','silence',[],async()=>{await desktop.press('^moon.vote');},3000);
    await phase('custom-edit','silence',[],async()=>{await desktop.edit('http://127.0.0.1:'+sink.httpPort);},3000);
    await phase('webkit-check','loopback',[sink.httpPort],async()=>{await desktop.press('^Check server$');await desktop.text(/^Server capabilities$/);await until(()=>sink.hits.capabilities===1,'one public capabilities GET');},1000);
    if(sink.hits.unexpected||sink.hits.capabilities!==1)throw new NativePrivacyError('Local capabilities sink received an unauthorized request shape.');
    await phase('use-selection','silence',[],async()=>{await desktop.press('^Use this server$');await desktop.text(/Wallet server/);},5000);
    await desktop.quit();
    if(!existsSync(store))throw new NativePrivacyError('Selected-server store did not remain inside its fresh isolated home.');
    evidence.isolation.freshStore=true;
    const webkit=join(home,'Library/WebKit',spec.manifest.bundleId);
    evidence.isolation.uniqueWebKitStore=existsSync(webkit);
    evidence.isolation.webkitDirectoryObserved=existsSync(webkit);
    await phase('saved-selection-restart','silence',[],async()=>{await desktop.launch();await desktop.text(/127.0.0.1/);},10000);
    await desktop.quit();
    const state=JSON.parse(readFileSync(store,'utf8'));
    state.smirk_keystore_v1={version:1,encryptedMnemonic:'invalid-public-fixture',salt:'00'.repeat(16),iterations:600000,fingerprint:'11'.repeat(32),createdAt:1};
    state['smirk:dapp:public-cache:v1']={fingerprint:'11'.repeat(32),addresses:{},publicKeys:{},backendUrl:'http://127.0.0.1:'+sink.httpPort+'/api/v1',unlockedAt:1};
    state['dm.watch']={npubHex:'22'.repeat(32),fingerprint:'11'.repeat(32),backendUrl:'http://127.0.0.1:'+sink.httpPort+'/api/v1',relayUrl:'wss://locked.startup-canary.invalid'};
    writeFileSync(store,JSON.stringify(state),{mode:0o600});
    await phase('locked-restart','silence',[],async()=>{await desktop.launch();await until(()=>desktop.call('snapshot',desktop.child.pid).secureFields>0,'locked synthetic keystore screen');},15000);
    await desktop.quit();
    if(sink.hits.capabilities!==1||sink.hits.unexpected!==0)throw new NativePrivacyError('Unexpected backend traffic after selection or locked restart.');
    evidence.capabilities={requests:1,method:'GET',authentication:false,cookie:false,body:false,scope:'loopback synthetic server'};
    if(recorder){await recorder.stop();Object.assign(evidence,qualifyNativeEvidence(evidence));}
    else evidence.verdict='ui_witnesses_only_packet_capture_unavailable';
  }catch(error){evidence.refusal=safeFailure(error);process.exitCode=1;}
  finally{
    try{await desktop?.quit();}catch{evidence.cleanup='Owned desktop did not report a clean shutdown.';process.exitCode=1;}
    try{if(recorder&&!evidence.capture.complete)await recorder.stop();}catch(error){evidence.captureRefusal=safeFailure(error);process.exitCode=1;}
    try{await sink?.close();}catch{process.exitCode=1;}
    try {
      const stable=bundleDigest(spec.manifest.app)===spec.manifest.bundleSha256
        &&sha256(readFileSync(spec.canary))===spec.manifest.canarySha256
        &&sha256(readFileSync(spec.axBinary))===spec.manifest.axSha256
        &&sha256(readFileSync(spec.manifest.config))===spec.manifest.configSha256
        &&runtimeFiles.every(path=>sha256(readFileSync(path))===runtimeHashes[path]);
      evidence.artifactsUnchanged=stable;
      if(!stable)throw new NativePrivacyError('Qualification inputs changed during observation.');
    }catch(error){evidence.verdict='unqualified';evidence.refusal=safeFailure(error);process.exitCode=1;}
    if(sink)evidence.loopbackCounters={...sink.hits};
    evidence.finishedAt=new Date().toISOString();
    writeFileSync(join(out,'evidence.json'),JSON.stringify(evidence,null,2)+'\n',{mode:0o600});
    console.log(JSON.stringify({verdict:evidence.verdict,evidence:join(out,'evidence.json'),refusal:evidence.refusal??evidence.captureRefusal??null}));
  }
}
main().catch(error=>{console.error(safeFailure(error));process.exitCode=1;});
