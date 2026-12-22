import test from 'node:test';import assert from 'node:assert/strict';
import {reminderNotificationPermission,installSwapReminders,SwapReminderOwner,trustedSwapReminderSender,type SwapReminderPlatform} from '../swap-reminders';
const session='44'.repeat(32),observation={schema:1 as const,source32:'11'.repeat(32),anchorHeight:'100',anchorHash32:'22'.repeat(32),chainMedianTime:'100000',observedAt:'100000',refundMaturesAtMtp:'115360',releaseBeforeMtp:'111760',peerRecoveryMaturesAtMtp:null,refundSpendMaturesAtHeight:null,trust:'selected-backend-node' as const,financialAuthority:false as const};
function fixture(){let data:unknown,wall=100000000,mono=1000,allowed=true,offline=false,armed=false;const notices:string[]=[];
 const platform:SwapReminderPlatform={async read(){return data;},async write(rows){data=structuredClone(rows);},async arm(){armed=true;},async disarm(){armed=false;},async isArmed(){return armed;},async permission(){return allowed;},async notify(_id,state){notices.push(state);},clock(){return{wall,monotonic:mono};},offline(){return offline;}};
 return{platform,owner:new SwapReminderOwner(platform),notices,get data(){return data;},get armed(){return armed;},tick(ms:number){wall+=ms;mono+=ms;},rollback(){wall--;},deny(){allowed=false;},offline(){offline=true;},corrupt(){data=[{seed:'fixture'}];}};
}
test('no opt-in means no reminder; locked or closed wallet cannot be needed by the public owner',async()=>{
 const f=fixture();await f.owner.poll();assert.equal(f.armed,false);assert.deepEqual(f.notices,[]);
 await f.owner.set(session,observation);assert.equal(f.armed,true);f.tick(121000);await f.owner.poll();assert.deepEqual(f.notices,['stale']);
 await f.owner.poll();assert.deepEqual(f.notices,['stale']);assert.equal((await f.owner.get(session))?.state,'stale');
 await f.owner.stop(session);assert.equal(f.armed,false);assert.equal(await f.owner.get(session),null);
});
test('restart is reconciled as suspended and notifications are permission checked',async()=>{
 const f=fixture();await f.owner.set(session,observation);const restarted=new SwapReminderOwner(f.platform);await restarted.poll(true);
 assert.equal((await restarted.get(session))?.state,'suspended');assert.deepEqual(f.notices,['suspended']);
 f.deny();await assert.rejects(restarted.set(session,observation));await restarted.poll();assert.equal((await restarted.get(session))?.state,'notifications-unavailable');
});
test('reorg, offline, rollback, capacity and corrupt storage never become healthy',async()=>{
 const f=fixture();await f.owner.set(session,observation);await f.owner.set(session,{...observation,anchorHash32:'55'.repeat(32)});assert.equal((await f.owner.get(session))?.state,'reorg');
 f.offline();await f.owner.poll();assert.equal((await f.owner.get(session))?.state,'offline');f.rollback();await f.owner.poll();assert.equal((await f.owner.get(session))?.state,'clock-changed');
 f.corrupt();await assert.rejects(f.owner.poll());await assert.rejects(f.owner.get(session));
 const g=fixture();let admitted=0;for(let i=1;i<=100;i++){try{await g.owner.set(i.toString(16).padStart(64,'0'),observation);admitted++;}catch{break;}}assert.ok(admitted>0&&admitted<100);await assert.rejects(g.owner.set('aa'.repeat(32),observation));g.tick(24*60*60*1000);await g.owner.set('bb'.repeat(32),observation);assert.equal((g.data as unknown[]).length,1);
});
test('content scripts and lookalike documents cannot opt in through runtime messages',()=>{
 const url='chrome-extension://owner/popup.html';
 assert.equal(trustedSwapReminderSender({url:url+'?ctx=tab'},url),true);
 for(const candidate of ['https://hostile.invalid/popup.html','chrome-extension://other/popup.html',url+'.evil','chrome-extension://owner/content.js'])assert.equal(trustedSwapReminderSender({url:candidate},url),false);
});

test('expiry disarms delivery and notification failure never reports health',async()=>{
 const f=fixture();await f.owner.set(session,observation);f.tick(24*60*60*1000);await f.owner.poll();assert.equal((await f.owner.get(session))?.state,'expired');assert.equal(f.armed,false);
 const g=fixture();g.platform.notify=async()=>{throw Error('delivery refused');};await g.owner.set(session,observation);g.tick(121000);await g.owner.poll();assert.equal((await g.owner.get(session))?.state,'notifications-unavailable');
});

test('failed alarm admission cannot leave a healthy-looking reminder',async()=>{
 const f=fixture();f.platform.arm=async()=>{throw Error('alarm scheduling failure');};await assert.rejects(f.owner.set(session,observation));assert.equal((await f.owner.get(session))?.state,'notifications-unavailable');assert.equal(f.armed,false);
});

test('a normal alarm wake keeps the opt-in armed until browser startup',async t=>{
 const f=fixture();await f.owner.set(session,observation);
 let tick!:(alarm:{name:string})=>void,start!:()=>void,armed=true,writes=0;
 let data=f.data;
 const prior=Object.getOwnPropertyDescriptor(globalThis,'chrome');
 t.after(()=>{if(prior)Object.defineProperty(globalThis,'chrome',prior);else Reflect.deleteProperty(globalThis,'chrome');});
 t.mock.method(Date,'now',()=>100001000);
 Object.defineProperty(globalThis,'chrome',{configurable:true,value:{
  storage:{local:{async get(key:string){return {[key]:data};},async set(row:Record<string,unknown>){writes++;data=Object.values(row)[0];}}},
  notifications:{getPermissionLevel(done:(s:string)=>void){done('granted');},async create(){}},
  alarms:{onAlarm:{addListener(fn:typeof tick){tick=fn;}},async create(){armed=true;},async clear(){armed=false;}},
  runtime:{onStartup:{addListener(fn:typeof start){start=fn;}},onMessage:{addListener(){}}},
 }});
 installSwapReminders();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(writes,0);assert.equal(armed,true);
 tick({name:'native-swap-public-reminders'});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(writes,1);assert.equal(armed,true);
 start();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(armed,false);assert.equal((data as {state:string}[])[0]?.state,'suspended');
});

test('Firefox reminder permission uses the existing notification grant and fails closed',async t=>{
 const prior=Object.getOwnPropertyDescriptor(globalThis,'chrome');
 t.after(()=>{if(prior)Object.defineProperty(globalThis,'chrome',prior);else Reflect.deleteProperty(globalThis,'chrome');});
 const runtime:{lastError?:{message:string}}={};
 const notifications={async create(){}};
 let granted=true, calls=0;
 const permissions={contains(query:unknown,done:(value:boolean)=>void){
  assert.deepEqual(query,{permissions:['notifications']});calls++;done(granted);
 }};
 const set=(api:unknown)=>Object.defineProperty(globalThis,'chrome',{configurable:true,value:api});
 set({runtime,notifications,permissions});
 assert.equal(await reminderNotificationPermission(),true);
 granted=false;
 assert.equal(await reminderNotificationPermission(),false);
 granted=true;runtime.lastError={message:'permission read failed'};
 assert.equal(await reminderNotificationPermission(),false);
 delete runtime.lastError;
 set({runtime,notifications});
 assert.equal(await reminderNotificationPermission(),false);
 set({runtime,notifications,permissions:{contains(){throw Error('unavailable');}}});
 assert.equal(await reminderNotificationPermission(),false);
 set({runtime,notifications:{...notifications,getPermissionLevel(done:(state:string)=>void){done('denied');}},permissions});
 assert.equal(await reminderNotificationPermission(),false);
 assert.equal(calls,3);
});
