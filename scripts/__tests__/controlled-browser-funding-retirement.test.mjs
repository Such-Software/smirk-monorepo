import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp,mkdir,realpath,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnedGroupObserver } from '../../packages/e2e/scripts/basicswap-native-maker-session.mjs';
import { fundingBrowserProcessIdentity,ownedZombieFundingGroup,probeFundingBrowserGroup,retainedFundingProfileIdentity,waitForFundingBrowserGroupAbsence,withRetainedFundingBrowser } from '../../packages/e2e/scripts/controlled-browser-funding-browser.mjs';

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('group wait observes delayed absence without treating the direct child exit as group retirement',async()=>{
 let present=true;const group=createOwnedGroupObserver(()=>present);
 setTimeout(()=>{present=false;},80);
 const state=await waitForFundingBrowserGroupAbsence(group,1000);
 assert.equal(state.known,true);assert.equal(state.present,false);assert.equal(state.maySignal,false);
});

test('group wait refuses uncertainty and reappearance and respects its bound',async()=>{
 let present=true;const group=createOwnedGroupObserver(()=>present);
 const still=await waitForFundingBrowserGroupAbsence(group,40);assert.equal(still.present,true);assert.equal(still.maySignal,true);
 present=false;assert.equal((await waitForFundingBrowserGroupAbsence(group,40)).known,true);
 present=true;const reappeared=await waitForFundingBrowserGroupAbsence(group,40);assert.equal(reappeared.known,false);assert.equal(reappeared.maySignal,false);
 const unknown=createOwnedGroupObserver(()=>{throw Error('probe unavailable');});await assert.rejects(waitForFundingBrowserGroupAbsence(unknown,40));
});

test('real owned group settles after its direct child has exited',async t=>{
 const child=spawn(process.execPath,['-e',"require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},300)'],{stdio:'ignore'}).unref()"],{detached:true,stdio:'ignore'});
 assert.ok(child.pid>1);const group=createOwnedGroupObserver(()=>probeFundingBrowserGroup(child.pid));
 t.after(()=>{try{if(group.observe().maySignal)process.kill(-child.pid,'SIGKILL');}catch{}});
 await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
 assert.equal(group.observe().present,true);
 const state=await waitForFundingBrowserGroupAbsence(group,3000);assert.equal(state.known,true);assert.equal(state.present,false);
});

test('process metadata is published before work and observer failure retires its owned group',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'funding-browser-owner-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const profile=join(root,'profile'),extension=join(root,'extension'),executable=join(root,'browser');
 await mkdir(profile,{mode:0o700});await mkdir(extension,{mode:0o700});
 const program=Buffer.from('#!/bin/sh\nexec /bin/sleep 30\n');await writeFile(executable,program,{mode:0o700});
 const digest=createHash('sha256').update(program).digest('hex');let processReceipt,retirement,work=false;
 await assert.rejects(withRetainedFundingBrowser({chromium:{executablePath:()=>executable},profile,extension,expectedProfile:await retainedFundingProfileIdentity(profile),expectedExtensionId:'a'.repeat(32),expectedExecutableSha256:digest,
  observeProcess:async value=>{processReceipt=value;throw Error('observer refused');}},()=>{work=true;},async value=>{retirement=value;}),/observer refused/);
 assert.equal(work,false);assert.equal(processReceipt.financialAuthority,false);assert.ok(processReceipt.pid>1);assert.equal(processReceipt.processGroup,processReceipt.pid);
 assert.equal(processReceipt.uid,process.getuid());assert.ok(processReceipt.start);assert.ok(['linux-proc-start-ticks','darwin-ps-lstart'].includes(processReceipt.startKind));assert.equal(processReceipt.reviewedExecutableSha256,digest);assert.equal('executableSha256' in processReceipt,false);
 assert.equal(retirement.processGroup,processReceipt.processGroup);assert.equal(retirement.groupAbsent,true);assert.equal(retirement.directChildTerminal,true);assert.equal(retirement.normalExit,false);assert.ok(retirement.signals.length>0);
});

test('actual process identity is rechecked after the observer and before work',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'funding-browser-owner-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const profile=join(root,'profile'),extension=join(root,'extension'),executable=join(root,'browser');await mkdir(profile,{mode:0o700});await mkdir(extension,{mode:0o700});
 const program=Buffer.from('#!/bin/sh\nexec /bin/sleep 30\n');await writeFile(executable,program,{mode:0o700});const digest=createHash('sha256').update(program).digest('hex');let work=false,retirement;
 await assert.rejects(withRetainedFundingBrowser({chromium:{executablePath:()=>executable},profile,extension,expectedProfile:await retainedFundingProfileIdentity(profile),expectedExtensionId:'a'.repeat(32),expectedExecutableSha256:digest,observeProcess:async value=>{assert.equal((await fundingBrowserProcessIdentity(value.pid)).start,value.start);process.kill(value.pid,'SIGTERM');await sleep(100);}},()=>{work=true;},async value=>{retirement=value;}));
 assert.equal(work,false);assert.ok(retirement);assert.equal(retirement.directChildTerminal,true);assert.equal(retirement.groupAbsent,true);
});

test('an unfinished process metadata observer keeps retirement unqualified',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'funding-browser-owner-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const profile=join(root,'profile'),extension=join(root,'extension'),executable=join(root,'browser');await mkdir(profile,{mode:0o700});await mkdir(extension,{mode:0o700});
 const program=Buffer.from('#!/bin/sh\nexec /bin/sleep 0.2\n');await writeFile(executable,program,{mode:0o700});const digest=createHash('sha256').update(program).digest('hex');let retirement,work=false;
 await assert.rejects(withRetainedFundingBrowser({chromium:{executablePath:()=>executable},profile,extension,expectedProfile:await retainedFundingProfileIdentity(profile),expectedExtensionId:'a'.repeat(32),expectedExecutableSha256:digest,observeProcess:()=>new Promise(()=>{})},()=>{work=true;},async value=>{retirement=value;}));
 assert.equal(work,false);assert.equal(retirement.callbackTerminal,false);assert.equal(retirement.terminal,false);assert.ok(retirement.retirementErrors>0);
});

test('terminal browser close does not detach its closed session and still waits for descendants',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'funding-browser-owner-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const profile=join(root,'profile'),extension=join(root,'extension'),executable=join(root,'browser');
 await mkdir(profile,{mode:0o700});await mkdir(extension,{mode:0o700});
 const script="const fs=require('node:fs');const cp=require('node:child_process');const dir=process.argv.find(x=>x.startsWith('--user-data-dir=')).split('=').slice(1).join('=');cp.spawn(process.execPath,['-e','setTimeout(()=>{},700)'],{stdio:'ignore'}).unref();process.on('SIGUSR1',()=>process.exit(0));fs.writeFileSync(dir+'/DevToolsActivePort.pending','9222\\n/devtools/browser/abc\\n',{mode:0o600});fs.renameSync(dir+'/DevToolsActivePort.pending',dir+'/DevToolsActivePort');setInterval(()=>{},1000);";
 const shellQuote=value=>"'"+value.replace(/'/g,"'\\''")+"'";
 const program=Buffer.from('#!/bin/sh\nexec '+shellQuote(process.execPath)+' -e '+shellQuote(script)+' -- "$@"\n');await writeFile(executable,program,{mode:0o700});
 const digest=createHash('sha256').update(program).digest('hex'),id='a'.repeat(32);let owned,retirement,connected=true,work=false,detachCalled=false;
 const worker={evaluate:async()=>id,url:()=>`chrome-extension://${id}/background.js`};
 const context={pages:()=>[],serviceWorkers:()=>[worker]};
 const browser={isConnected:()=>connected,contexts:()=>[context],newBrowserCDPSession:async()=>({send:async()=>{process.kill(owned.pid,'SIGUSR1');connected=false;},detach:()=>{detachCalled=true;return new Promise(()=>{});}})};
 const chromium={executablePath:()=>executable,connectOverCDP:async()=>{assert.ok(owned);return browser;}};
 const result=await withRetainedFundingBrowser({chromium,profile,extension,expectedProfile:await retainedFundingProfileIdentity(profile),expectedExtensionId:id,expectedExecutableSha256:digest,observeProcess:async value=>{owned=value;}},async()=>{assert.ok(owned);work=true;return 'done';},async value=>{retirement=value;});
 assert.equal(work,true);assert.equal(result.value,'done');assert.equal(detachCalled,false);assert.equal(retirement.retirementErrors,0);assert.equal(retirement.processGroup,owned.processGroup);assert.equal(retirement.groupAbsent,true);assert.equal(retirement.normalExit,true);assert.deepEqual(retirement.signals,[]);
});

test('a close acknowledgement cannot qualify a browser process that remains alive',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'funding-browser-owner-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const profile=join(root,'profile'),extension=join(root,'extension'),executable=join(root,'browser');
 await mkdir(profile,{mode:0o700});await mkdir(extension,{mode:0o700});
 const script="const fs=require('node:fs');const cp=require('node:child_process');const dir=process.argv.find(x=>x.startsWith('--user-data-dir=')).split('=').slice(1).join('=');cp.spawn(process.execPath,['-e','setTimeout(()=>{},700)'],{stdio:'ignore'}).unref();process.on('SIGUSR1',()=>process.exit(0));fs.writeFileSync(dir+'/DevToolsActivePort.pending','9222\\n/devtools/browser/abc\\n',{mode:0o600});fs.renameSync(dir+'/DevToolsActivePort.pending',dir+'/DevToolsActivePort');setInterval(()=>{},1000);";
 const shellQuote=value=>"'"+value.replace(/'/g,"'\\''")+"'";
 const program=Buffer.from('#!/bin/sh\nexec '+shellQuote(process.execPath)+' -e '+shellQuote(script)+' -- "$@"\n');await writeFile(executable,program,{mode:0o700});
 const digest=createHash('sha256').update(program).digest('hex'),id='a'.repeat(32);let owned,retirement,connected=true,work=false,detachCalled=false;
 const worker={evaluate:async()=>id,url:()=>`chrome-extension://${id}/background.js`};
 const context={pages:()=>[],serviceWorkers:()=>[worker]};
 const browser={isConnected:()=>connected,contexts:()=>[context],newBrowserCDPSession:async()=>({send:async()=>{connected=false;},detach:()=>{detachCalled=true;return new Promise(()=>{});}})};
 const chromium={executablePath:()=>executable,connectOverCDP:async()=>{assert.ok(owned);return browser;}};
 await assert.rejects(withRetainedFundingBrowser({chromium,profile,extension,expectedProfile:await retainedFundingProfileIdentity(profile),expectedExtensionId:id,expectedExecutableSha256:digest,observeProcess:async value=>{owned=value;}},async()=>{assert.ok(owned);work=true;return 'done';},async value=>{retirement=value;}));
 assert.equal(work,true);assert.equal(retirement.processGroup,owned.processGroup);assert.equal(retirement.directChildTerminal,true);assert.equal(retirement.groupAbsent,true);assert.equal(retirement.normalExit,false);assert.ok(retirement.signals.length>0);assert.ok(retirement.retirementErrors>0);
});

test('Darwin owned zombie metadata is present until a later signal probe proves ESRCH',async()=>{
 const pgid=43210,uid=501;let exited=false,metadataReads=0;
 const group=createOwnedGroupObserver(()=>probeFundingBrowserGroup(pgid,{platform:'darwin',uid,
  kill:(pid,signal)=>{assert.equal(pid,-pgid);assert.equal(signal,0);throw Object.assign(Error('synthetic probe'),{code:exited?'ESRCH':'EPERM'});},
  readMetadata:(path,args,options)=>{metadataReads++;assert.equal(path,'/bin/ps');assert.deepEqual(args,['-g',String(pgid),'-o','uid=,pid=,pgid=,stat=']);assert.equal(options.env.COMMAND_MODE,'unix2003');assert.equal(options.maxBuffer,8192);assert.equal(options.timeout,1000);assert.deepEqual(Object.keys(options.env).sort(),['COMMAND_MODE','LANG','LC_ALL','PATH']);return {status:0,signal:null,stderr:'',stdout:`${uid} 43211 ${pgid} Z\n${uid} 43212 ${pgid} Zs+\n`};}}));
 const held=await waitForFundingBrowserGroupAbsence(group,30);assert.equal(held.present,true);assert.equal(held.known,true);assert.equal(held.absenceSeen,false);assert.ok(metadataReads>0);
 const before=metadataReads;exited=true;
 const absent=await waitForFundingBrowserGroupAbsence(group,30);assert.equal(absent.present,false);assert.equal(absent.known,true);assert.equal(absent.maySignal,false);assert.equal(metadataReads,before);
});

test('Darwin group metadata refuses live, foreign, empty, malformed and oversized observations',()=>{
 const pgid=43210,uid=501,valid=`${uid} 43211 ${pgid} Z\n`;
 assert.equal(ownedZombieFundingGroup(valid,pgid,uid),true);
 for(const raw of ['', '\n',valid.replace(' Z',' S'),valid.replace('501','502'),valid.replace('43210','43209'),valid+valid,valid.trimEnd(),valid+'garbage\n',valid.replace(' Z',' Z?'),valid.repeat(129),' '.repeat(8193)+'\n']){
  assert.throws(()=>ownedZombieFundingGroup(raw,pgid,uid));
  const group=createOwnedGroupObserver(()=>probeFundingBrowserGroup(pgid,{platform:'darwin',uid,kill:()=>{throw Object.assign(Error('synthetic probe'),{code:'EPERM'});},readMetadata:()=>({status:0,signal:null,stderr:'',stdout:raw})}));
  assert.throws(()=>group.observe());
 }
});

test('unsupported probes and metadata failures stay unknown even after later absence',()=>{
 const pgid=43210,uid=501;
 for(const options of [{platform:'linux',code:'EPERM'},{platform:'darwin',code:'EACCES'},{platform:'darwin',code:'EPERM',metadataError:true}]){
  let absent=false,reads=0;
  const group=createOwnedGroupObserver(()=>probeFundingBrowserGroup(pgid,{platform:options.platform,uid,
   kill:()=>{throw Object.assign(Error('synthetic probe'),{code:absent?'ESRCH':options.code});},
   readMetadata:()=>{reads++;throw Error('synthetic metadata failure');}}));
  assert.throws(()=>group.observe());assert.equal(reads,options.metadataError?1:0);
  absent=true;const state=group.observe();assert.equal(state.known,false);assert.equal(state.maySignal,false);
 }
});


test('metadata status, stderr, signal and execution errors never qualify a zombie group',()=>{
 const valid={status:0,signal:null,stderr:'',stdout:'501 43211 43210 Z\n'};
 for(const changed of [{status:1},{signal:'SIGTERM'},{stderr:'synthetic warning'},{error:Error('synthetic timeout')},{stdout:null}]){
  assert.throws(()=>probeFundingBrowserGroup(43210,{platform:'darwin',uid:501,kill:()=>{throw Object.assign(Error('synthetic probe'),{code:'EPERM'});},readMetadata:()=>({...valid,...changed})}));
 }
});


test('empty status-one metadata requires a fresh exact-group signal result',()=>{
 const pgid=43210,uid=501;
 for(const after of ['ESRCH','present','EPERM','EACCES']){
  let probes=0;const original=Object.assign(Error('synthetic original unknown'),{code:'EPERM'});
  const group=createOwnedGroupObserver(()=>probeFundingBrowserGroup(pgid,{platform:'darwin',uid,
   kill:(pid,signal)=>{assert.equal(pid,-pgid);assert.equal(signal,0);probes++;if(probes===1)throw original;if(after==='present')return true;throw Object.assign(Error('synthetic recheck'),{code:after});},
   readMetadata:()=>({status:1,signal:null,error:undefined,stdout:'',stderr:''})}));
  if(after==='ESRCH'||after==='present'){
   const state=group.observe();assert.equal(state.known,true);assert.equal(state.present,after==='present');assert.equal(state.absenceSeen,after==='ESRCH');
  }else{assert.throws(()=>group.observe(),error=>error===original);}
  assert.equal(probes,2);
 }
});

test('unavailable or untrusted metadata never takes the empty-selection recheck',()=>{
 const empty={status:1,signal:null,stdout:'',stderr:''};
 for(const result of [{...empty,status:0},{...empty,status:2},{...empty,stdout:'\n'},{...empty,stderr:'synthetic warning'},{...empty,error:Error('synthetic timeout')},{...empty,signal:'SIGTERM'},{...empty,stdout:'502 43211 43210 Z\n'},{...empty,status:0,stdout:'501 43211 43210 S\n'}]){
  let probes=0;
  assert.throws(()=>probeFundingBrowserGroup(43210,{platform:'darwin',uid:501,kill:()=>{probes++;throw Object.assign(Error('synthetic probe'),{code:'EPERM'});},readMetadata:()=>result}));
  assert.equal(probes,1);
 }
});

test('a later empty-selection ESRCH cannot clear an already escaped unknown',()=>{
 let calls=0;
 const group=createOwnedGroupObserver(()=>probeFundingBrowserGroup(43210,{platform:'darwin',uid:501,kill:()=>{calls++;throw Object.assign(Error('synthetic probe'),{code:calls===3?'ESRCH':'EPERM'});},readMetadata:()=>calls===1?({status:0,signal:null,stdout:'501 43211 43210 S\n',stderr:''}):({status:1,signal:null,stdout:'',stderr:''})}));
 assert.throws(()=>group.observe());const state=group.observe();assert.equal(state.present,false);assert.equal(state.known,false);assert.equal(state.maySignal,false);
});
