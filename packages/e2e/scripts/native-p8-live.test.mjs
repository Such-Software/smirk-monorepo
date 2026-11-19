import test from 'node:test';
import assert from 'node:assert/strict';
import {Duplex} from 'node:stream';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parsePrivateP8Args,admitPrivateP8Request,privateP8FailureCause,assertPrivateP8Custody} from './native-p8-live.mjs';
import {privateP8PublicChannel} from './native-p8-public-channel.mjs';
import {P8Refusal} from './native-p8-live-policy.mjs';
import {privateAliceBalanceProjection,assessPrivateAliceUi} from './native-p8-assess.mjs';
import {privateP8RemoteCommand} from './native-p8-owner.mjs';
const h=n=>String(n).repeat(64),review={pairId:'btc-xmr',case32:h(1)};
test('entry has finite commands and closed source refuses before runtime, browser or custody reads',()=>{
 const args=['--run','--review','/synthetic/no-file','--expect-review',h(2),'--pair','btc-xmr'];assert.equal(parsePrivateP8Args(args).pairId,'btc-xmr');assert.throws(()=>admitPrivateP8Request(parsePrivateP8Args(args),null,'a'.repeat(40)));
 for(const bad of [[...args,'--password','forbidden'],args.map(v=>v==='btc-xmr'?'other':v),args.map(v=>v==='--run'?'--fixture':v)])assert.throws(()=>parsePrivateP8Args(bad));
 const child=spawnSync(process.execPath,[fileURLToPath(new URL('./native-p8-live.mjs',import.meta.url)),...args],{encoding:'utf8',timeout:3000,env:{PATH:'/usr/bin:/bin'}});assert.equal(child.status,1);const value=JSON.parse(child.stdout);assert.equal(value.ok,false);assert.equal(value.financialAuthority,false);assert.equal(child.stderr,'');
});
test('public owner channel binds serial replies and refuses an unknown or foreign response',async()=>{
 class Wire extends Duplex{constructor(){super();this.frames=[];}_read(){}_write(raw,encoding,done){this.frames.push(JSON.parse(raw));done();}}
 const wire=new Wire(),channel=privateP8PublicChannel(wire,review);wire.push(Buffer.from(JSON.stringify({schema:1,phase:'ready',...review})+'\n'));
 const pending=channel.accept({public:true});await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(wire.frames[0],{schema:1,sequence:1,method:'accept',...review,facts:{public:true}});wire.push(Buffer.from(JSON.stringify({schema:1,sequence:1,ok:true,value:{stockAcknowledgementOnly:true}})+'\n'));assert.equal((await pending).stockAcknowledgementOnly,true);
 const waiting=channel.waitPrivacyLock();wire.push(Buffer.from(JSON.stringify({schema:1,sequence:9,ok:true,value:{completed:true}})+'\n'));await assert.rejects(waiting);channel.dispose();
});
test('remote command fixes reviewed logical host path semantics and quotes every data argument',()=>{
 const input={sha256:h(2)},selected={...review,remoteSourceDirectory:'/home/jw/src/smirk-private-p8-two-pair-20261118',remoteReviewPath:'/home/jw/Build/owner-public/runtime.json'};const command=privateP8RemoteCommand(selected,input);assert.ok(command.includes("'--pair' 'btc-xmr'"));assert.ok(command.includes("'/home/jw/Build/owner-public/runtime.json'"));assert.ok(!command.includes('password'));for(const root of ['/tmp/source','/home/jw/src/x/../y','/home/jw/src/x;touch_bad'])assert.throws(()=>privateP8RemoteCommand({...selected,remoteSourceDirectory:root},input));
});

test('only branded own static cause is public, external errors remain unknown',()=>{assert.equal(privateP8FailureCause(new P8Refusal('p8-source-closed')),'p8-source-closed');for(const error of [new Error('p8-source-closed'),new P8Refusal('private value with spaces'),new P8Refusal('p8-'+ 'x'.repeat(101))])assert.equal(privateP8FailureCause(error),'p8-unknown');});
test('four finite balance projections never convert loading or unavailable data into zero or input readiness',()=>{assert.equal(privateAliceBalanceProjection('btc','observed','100000').balanceAtoms,'100000');for(const asset of ['btc','ltc','wow','xmr']){for(const state of ['loading','unknown','hidden','absent']){const row=privateAliceBalanceProjection(asset,state,'999');assert.equal(row.balanceAtoms,null);assert.equal(row.inputReadiness,'unknown');assert.equal(row.chainConfirmation,'unknown');}}for(const amount of ['-1','1.1','01','18446744073709551616'])assert.throws(()=>privateAliceBalanceProjection('xmr','observed',amount));assert.throws(()=>privateAliceBalanceProjection('other','observed','1'));});

test('Bob assessment reports the source-selected Bob identity without touching a profile',async()=>{
 const page={getByTestId:id=>id==='native-swap-route'?{count:async()=>1,getAttribute:async()=>'true'}:id==='nav-tab-home'?{click:async()=>{}}:{count:async()=>0}};
 const value=await assessPrivateAliceUi(page,()=>{},'bob');assert.equal(value.wallet,'bob');assert.equal(value.financialAuthority,false);assert.ok(value.assets.every(asset=>asset.balanceAtoms===null&&asset.inputReadiness==='unknown'));
 await assert.rejects(assessPrivateAliceUi({getByTestId:()=>assert.fail('unsupported wallet touched UI')},()=>{},'carol'));
});

test('BTC cannot touch historical Alice custody even when the LTC source entry is closed',()=>{
 const original={profile:'/home/jw/Build/original/alice-profile',ownerDirectory:'/home/jw/Build/old-alice-owner',walletFingerprint:h(1),extensionId:'a'.repeat(32)};
 const policy={custody:{walletRole:'bob',profile:'/home/jw/Build/independent-bob/profile',ownerDirectory:'/home/jw/Build/independent-bob/owner'}},review={pairId:'btc-xmr',walletFingerprint:h(2)};
 assertPrivateP8Custody(policy,review,original);
 for(const [key,value]of [['profile',original.profile],['ownerDirectory',original.ownerDirectory],['profile',original.ownerDirectory+'/nested']])assert.throws(()=>assertPrivateP8Custody({...policy,custody:{...policy.custody,[key]:value}},review,original));
 assert.throws(()=>assertPrivateP8Custody(policy,{...review,walletFingerprint:original.walletFingerprint},original));
 const legacy={custody:{walletRole:'alice',profile:original.profile,ownerDirectory:original.ownerDirectory}};assertPrivateP8Custody(legacy,{pairId:'ltc-wow',walletFingerprint:original.walletFingerprint,extensionId:original.extensionId},original);
 assert.throws(()=>assertPrivateP8Custody({...legacy,custody:{...legacy.custody,profile:policy.custody.profile}},{pairId:'ltc-wow',walletFingerprint:original.walletFingerprint,extensionId:original.extensionId},original));
});
