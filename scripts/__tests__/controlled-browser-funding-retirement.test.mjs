import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp,mkdir,realpath,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnedGroupObserver } from '../../packages/e2e/scripts/basicswap-native-maker-session.mjs';
import { fundingBrowserProcessIdentity,retainedFundingProfileIdentity,waitForFundingBrowserGroupAbsence,withRetainedFundingBrowser } from '../../packages/e2e/scripts/controlled-browser-funding-browser.mjs';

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
 assert.ok(child.pid>1);const group=createOwnedGroupObserver(()=>{try{process.kill(-child.pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}});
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

test('actual owner waits for a descendant after normal direct-child exit without forcing the group',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'funding-browser-owner-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const profile=join(root,'profile'),extension=join(root,'extension'),executable=join(root,'browser');
 await mkdir(profile,{mode:0o700});await mkdir(extension,{mode:0o700});
 const script="const fs=require('node:fs');const cp=require('node:child_process');const dir=process.argv.find(x=>x.startsWith('--user-data-dir=')).split('=').slice(1).join('=');cp.spawn(process.execPath,['-e','setTimeout(()=>{},700)'],{stdio:'ignore'}).unref();process.on('SIGUSR1',()=>process.exit(0));fs.writeFileSync(dir+'/DevToolsActivePort','9222\\n/devtools/browser/abc\\n',{mode:0o600});setInterval(()=>{},1000);";
 const shellQuote=value=>"'"+value.replace(/'/g,"'\\''")+"'";
 const program=Buffer.from('#!/bin/sh\nexec '+shellQuote(process.execPath)+' -e '+shellQuote(script)+' -- "$@"\n');await writeFile(executable,program,{mode:0o700});
 const digest=createHash('sha256').update(program).digest('hex'),id='a'.repeat(32);let owned,retirement,connected=true,work=false;
 const worker={evaluate:async()=>id,url:()=>`chrome-extension://${id}/background.js`};
 const context={pages:()=>[],serviceWorkers:()=>[worker]};
 const browser={isConnected:()=>connected,contexts:()=>[context],newBrowserCDPSession:async()=>({send:async()=>{process.kill(owned.pid,'SIGUSR1');connected=false;},detach:async()=>{}})};
 const chromium={executablePath:()=>executable,connectOverCDP:async()=>{assert.ok(owned);return browser;}};
 const result=await withRetainedFundingBrowser({chromium,profile,extension,expectedProfile:await retainedFundingProfileIdentity(profile),expectedExtensionId:id,expectedExecutableSha256:digest,observeProcess:async value=>{owned=value;}},async()=>{assert.ok(owned);work=true;return 'done';},async value=>{retirement=value;});
 assert.equal(work,true);assert.equal(result.value,'done');assert.equal(retirement.processGroup,owned.processGroup);assert.equal(retirement.groupAbsent,true);assert.equal(retirement.normalExit,true);assert.deepEqual(retirement.signals,[]);
});
