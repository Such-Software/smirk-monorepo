import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EventEmitter} from 'node:events';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,chmodSync,symlinkSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {recordOptions,buildPath,separateRecordingRoots,stagedRecordingProof,boundedTimeline,awaitPublicCase,startPublicRecorder,publicRecordingControl,retirePublicRecording,encodePublicObservation,NativeRecordRefusal} from './native-p2p-public-record.mjs';
const options=()=>recordOptions(['--activate','native-p2p-public-v1','--staged','/public/staged','--run','42','--source','a'.repeat(40),'--dist','/public/dist','--profile','/public/profile','--out','/public/out','--case','b'.repeat(64),'--role','ordinary-follower','--seconds','30','--wait-seconds','30']);
const refuses=action=>assert.throws(action,NativeRecordRefusal);

test('only the explicit recording capability and bounded public selection are accepted',()=>{
 assert.equal(options()['--role'],'ordinary-follower');
 for(const [key,value]of [['--activate','live'],['--role','fixture'],['--role','ordinary-maker'],['--role','reverse-maker'],['--source','0'.repeat(40)],['--case','0'.repeat(64)],['--seconds','1801'],['--wait-seconds','901'],['--dist','relative']]){
  const args=Object.entries(options()).flat();args[args.indexOf(key)+1]=value;refuses(()=>recordOptions(args));
 }
 refuses(()=>recordOptions(Object.entries(options()).flat().concat('--case','c'.repeat(64))));
 refuses(()=>recordOptions(Object.entries(options()).flat().concat('--token','public dummy')));
});
test('profile and output writes cannot overlap the public artifact or each other',()=>{
 separateRecordingRoots(options());
 for(const [key,value]of [['--profile','/public/dist'],['--out','/public/staged/video'],['--profile','/public'],['--out','/public/profile/video']])refuses(()=>separateRecordingRoots({...options(),[key]:value}));
});
test('the actual artifact graph and clean selected source are required before launch',()=>{
 const o=options(),seen=[];
 const deps={git:args=>args[0]==='rev-parse'?o['--source']:'',candidate:arg=>{seen.push(arg);return {version:'0.3.2',run:'42',sourceCommit:o['--source'],buildsWrapper:'c'.repeat(40),chromeZip:{file:'chrome.zip',sha256:'d'.repeat(64)}};},prove:arg=>{seen.push(arg);return {manifestVersion:'0.3.2',zip:{matchesDist:true,sha256:'d'.repeat(64)}};}};
 assert.equal(stagedRecordingProof(o,deps).candidate.run,'42');assert.equal(seen[0].source,o['--source']);assert.equal(seen[1].distDir,o['--dist']);assert.equal(seen[1].expectZipSha256,'d'.repeat(64));
 refuses(()=>stagedRecordingProof(o,{...deps,git:()=>''}));
 refuses(()=>stagedRecordingProof(o,{...deps,git:args=>args[0]==='rev-parse'?o['--source']:' M source'}));
 refuses(()=>stagedRecordingProof(o,{...deps,prove:()=>({manifestVersion:'0.3.2',zip:{matchesDist:false}})}));
});
test('private profile and create-only output custody refuse links and writable directories',()=>{
 const build=join(homedir(),'Build');mkdirSync(build,{recursive:true,mode:0o700});const root=mkdtempSync(join(build,'native-public-record-test-'));try{
  const profile=join(root,'profile');mkdirSync(profile,{mode:0o700});assert.equal(buildPath(profile,{privateLeaf:true,build:root}),profile);
  const out=join(root,'out');assert.equal(buildPath(out,{absent:true,build:root}),out);mkdirSync(out);refuses(()=>buildPath(out,{absent:true,build:root}));
  chmodSync(profile,0o755);refuses(()=>buildPath(profile,{privateLeaf:true,build:root}));chmodSync(profile,0o700);
  const link=join(root,'link');symlinkSync(profile,link);refuses(()=>buildPath(link,{privateLeaf:true,build:root}));
  const broken=join(root,'broken');symlinkSync(join(root,'absent'),broken);refuses(()=>buildPath(broken,{absent:true,build:root}));
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('retained frame accounting stops before the frame or byte cap is exceeded',()=>{
 const kept=[],timeline={frame(...args){kept.push(args);}},bound=boundedTimeline(timeline,{frames:2,bytes:5});
 timeline.frame('role',Buffer.alloc(3));timeline.frame('role',Buffer.alloc(3));timeline.frame('role',Buffer.alloc(1));
 assert.equal(kept.length,1);assert.deepEqual(bound.status(),{frames:1,bytes:3,exhausted:true});
});
test('case admission waits through unknown and changed epochs and refuses on interruption',async()=>{
 let clock=0,calls=0;const page={},context={pages:()=>[page]},states=[{eligible:false,epoch:null},{eligible:true,epoch:'a'},{eligible:true,epoch:'b'},{eligible:true,epoch:'c'},{eligible:true,epoch:'c'}];
 assert.equal(await awaitPublicCase(context,{inspect:async()=>states[calls++]??states.at(-1)},{deadline:5000,now:()=>clock,pause:async ms=>{clock+=ms;}}),page);
 await assert.rejects(()=>awaitPublicCase(context,{inspect:async()=>({eligible:false,epoch:null})},{deadline:1,now:()=>0,stopped:()=>true}),NativeRecordRefusal);
});
test('the production constructor wires the fixed case restriction into the screenshot recorder',async()=>{
 const o=options(),origin='chrome-extension://'+'a'.repeat(32),bindings=[],page={evaluate:async(fn,binding)=>{bindings.push(binding);return {eligible:true,epoch:o['--case']+':1:1000'};}};let started=false,constructed;
 class Timeline{frame(){} }
 class Recorder{constructor(...args){constructed=args;}start(){started=true;}}
 const result=await startPublicRecorder({pages:()=>[page]},o,origin,{PageRecorder:Recorder,WalletTimeline:Timeline,Canary:class{},admission:{pause:async()=>{}}});
 assert.equal(result.selected,page);assert.ok(started);assert.equal(constructed[0],page);assert.equal(constructed[1],o['--role']);
 assert.ok((await constructed[4].inspect(page)).eligible);assert.ok(bindings.every(value=>value.case32===o['--case']&&value.origin===origin));
});
test('retirement pauses capture and closes only the owned context, retaining unknown outcomes',async()=>{
 const calls=[],recorder={pause(){calls.push('pause');},async stop(){calls.push('stop');}},context={async close(){calls.push('close');}};
 assert.deepEqual(await retirePublicRecording(recorder,context),{browserRetired:true,recorderRetired:true});assert.equal(calls[0],'pause');assert.ok(calls.includes('close'));
 assert.deepEqual(await retirePublicRecording(recorder,context,{bound:async()=>false}),{browserRetired:false,recorderRetired:false});
 assert.deepEqual(await retirePublicRecording(undefined,undefined,{launchStarted:true}),{browserRetired:false,recorderRetired:true});
 assert.deepEqual(await retirePublicRecording(undefined,undefined),{browserRetired:true,recorderRetired:true});
});
test('public finish ends a bounded clip while cancellation remains incomplete',async()=>{
 const emitter=new EventEmitter(),control=publicRecordingControl(emitter);
 assert.equal(control.stopped(),false);emitter.emit('SIGUSR1');assert.equal(control.stopped(),true);
 assert.equal(control.lifecycle({exhausted:false,pageClosed:false}),'operator-finished');
 assert.equal(control.lifecycle({exhausted:true,pageClosed:false}),'capacity-exhausted');
 let inspected=false;await assert.rejects(()=>awaitPublicCase({pages:()=>[{}]},{inspect:async()=>{inspected=true;}},{deadline:Date.now()+1000,stopped:control.stopped}),NativeRecordRefusal);assert.equal(inspected,false);
 emitter.emit('SIGINT');assert.equal(control.lifecycle({exhausted:false,pageClosed:false}),'interrupted');
 control.dispose();assert.equal(emitter.eventNames().length,0);
 const fresh=new EventEmitter(),canceled=publicRecordingControl(fresh);fresh.emit('SIGTERM');assert.equal(canceled.lifecycle({exhausted:false,pageClosed:false}),'interrupted');canceled.dispose();
});
const encoderAvailable=spawnSync('ffmpeg',['-version'],{stdio:'ignore'}).status===0&&spawnSync('ffprobe',['-version'],{stdio:'ignore'}).status===0;
test('actual synthetic encoding preserves the public interval and withholds the private interval',{skip:!encoderAvailable},()=>{
 const out=mkdtempSync(join(tmpdir(),'native-public-encoder-'));try{
  mkdirSync(join(out,'frames'));const frame='000000-aaaaaaaaaaaa.jpg';
  assert.equal(spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s=760x1200','-frames:v','1',join(out,'frames',frame)],{stdio:'ignore'}).status,0);
  const timeline={frames:[{file:frame,from:1000,until:3000,verdict:'clean'}],segments:[{kind:'card',label:'restricted view',from:1500,until:2500}],stoppedAt:3000};
  const result=encodePublicObservation(out,timeline);assert.equal(result.durationMs,2000);assert.equal(result.speed,1);assert.ok(result.sha256.length>0);
  const concat=readFileSync(join(out,'frames.concat'),'utf8');assert.ok(concat.includes('withheld.jpg'));assert.ok(concat.includes(frame));
 }finally{rmSync(out,{recursive:true,force:true});}
});

test('explicit recorder version binds staged provenance and the unpacked manifest',()=>{
 const original=options();assert.equal(original['--version'],'0.3.2');
 const args=Object.entries(original).flat();args[args.indexOf('--version')+1]='0.3.3';
 const o=recordOptions(args),hash='d'.repeat(64);
 const candidate=({expectedVersion})=>{assert.equal(expectedVersion,'0.3.3');return {version:expectedVersion,sourceCommit:o['--source'],run:o['--run'],chromeZip:{file:'chrome.zip',sha256:hash}};};
 const prove=()=>({manifestVersion:'0.3.3',zip:{matchesDist:true,sha256:hash}});
 const git=([op])=>op==='rev-parse'?o['--source']:'';
 assert.equal(stagedRecordingProof(o,{candidate,prove,git}).candidate.version,'0.3.3');
 refuses(()=>stagedRecordingProof(o,{candidate:arg=>({...candidate(arg),version:'0.3.2'}),prove,git}));
 refuses(()=>stagedRecordingProof(o,{candidate,prove:()=>({...prove(),manifestVersion:'0.3.2'}),git}));
 for(const version of ['0.3.4','0.3.3-beta','latest']){args[args.indexOf('--version')+1]=version;refuses(()=>recordOptions(args));}
});
