/** Opt-in local reminders over public native snapshots. No wallet, transport or signing owner. */
import {nativeSwapDeadlineObservation,swapReminderState,changedSwapAnchor,type NativeSwapDeadlineObservation,type SwapReminderState,type SwapReminderClock} from '@smirk/core';
const KEY='native.swap.public-reminders.v1',ALARM='native-swap-public-reminders';
const MAX_RECORDS=8,MAX_DURATION_MS=24*60*60*1000;
const states=new Set<SwapReminderState>(['fresh','stale','unknown','suspended','offline','reorg','expired','clock-changed','notifications-unavailable']);
type Reconciliation='none'|'restart'|'reorg'|'clock'|'delivery';
interface Reminder {schema:1;reconciliation:Reconciliation;session32:string;observation:NativeSwapDeadlineObservation;enabledAt:number;until:number;state:SwapReminderState;notified:SwapReminderState|null}
export interface SwapReminderPlatform {
 read():Promise<unknown>;write(rows:readonly Reminder[]):Promise<void>;arm():Promise<void>;disarm():Promise<void>;
 isArmed():Promise<boolean>;permission():Promise<boolean>;notify(session32:string,state:SwapReminderState):Promise<void>;
 clock():SwapReminderClock;offline():boolean;
}
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)&&/[1-9a-f]/.test(v);
function record(v:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!v||typeof v!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(v)))throw Error('Reminder record is invalid.');
 const props=Object.getOwnPropertyDescriptors(v);
 if(Reflect.ownKeys(props).length!==keys.length||keys.some(k=>!props[k]||!('value'in props[k]!)))throw Error('Reminder fields are invalid.');
 return v as Record<string,unknown>;
}
function decode(input:unknown):Reminder[]{
 if(input===undefined)return [];
 if(!Array.isArray(input)||input.length>MAX_RECORDS||Object.keys(input).length!==input.length)throw Error('Reminder inventory is invalid.');
 const seen=new Set<string>();return input.map(raw=>{
  const v=record(raw,['schema','session32','observation','enabledAt','until','state','notified','reconciliation']),observation=nativeSwapDeadlineObservation(v.observation);
  if(!['none','restart','reorg','clock','delivery'].includes(String(v.reconciliation))||v.schema!==1||!hash(v.session32)||seen.has(v.session32)||!observation||!Number.isSafeInteger(v.enabledAt)||Number(v.enabledAt)<0||!Number.isSafeInteger(v.until)||Number(v.until)-Number(v.enabledAt)!==MAX_DURATION_MS
   ||!states.has(v.state as SwapReminderState)||v.notified!==null&&!states.has(v.notified as SwapReminderState))throw Error('Reminder binding is invalid.');
  seen.add(v.session32);return {schema:1,reconciliation:v.reconciliation as Reconciliation,session32:v.session32,observation,enabledAt:Number(v.enabledAt),until:Number(v.until),state:v.state as SwapReminderState,notified:v.notified as SwapReminderState|null};
 });
}
export class SwapReminderOwner {
 #queue:Promise<unknown>=Promise.resolve();#clock:SwapReminderClock|undefined;
 constructor(private readonly platform:SwapReminderPlatform){}
 #run<T>(work:()=>Promise<T>):Promise<T>{const result=this.#queue.then(work);this.#queue=result.catch(()=>{});return result;}
 set(session32:unknown,input:unknown):Promise<Reminder>{return this.#run(async()=>{
  if(!hash(session32))throw Error('Reminder session is invalid.');const observation=nativeSwapDeadlineObservation(input);
  if(!observation)throw Error('A verified timing snapshot is required.');
  const clock=this.platform.clock();if(!Number.isSafeInteger(clock.wall)||clock.wall<0||clock.wall>Number.MAX_SAFE_INTEGER-MAX_DURATION_MS)throw Error('Reminder clock is invalid.');
  if(!await this.platform.permission())throw Error('Notifications are unavailable.');
  // A new explicit opt-in can retire expired reminder-only rows; protocol records are separate.
  const rows=decode(await this.platform.read()).filter(row=>row.session32===session32||row.until>clock.wall),previous=rows.find(r=>r.session32===session32);
  if(!previous&&rows.length>=MAX_RECORDS)throw Error('Reminder capacity is full.');
  const until=clock.wall+MAX_DURATION_MS;
  const state=swapReminderState(observation,clock,{until,...(previous?{reorg:changedSwapAnchor(previous.observation,observation)}:{})});
  const next:Reminder={schema:1,reconciliation:state==='reorg'?'reorg':state==='clock-changed'?'clock':'none',session32,observation,enabledAt:clock.wall,until,state,notified:null};
  const result=[...rows.filter(r=>r.session32!==session32),next];await this.platform.write(result);
  try{await this.platform.arm();}catch{
   next.state='notifications-unavailable';next.reconciliation='delivery';await this.platform.write(result);throw Error('Reminder scheduling failed.');
  }
  this.#clock=clock;return next;
 });}
 stop(session32:unknown):Promise<void>{return this.#run(async()=>{
  if(!hash(session32))throw Error('Reminder session is invalid.');const rows=decode(await this.platform.read()).filter(r=>r.session32!==session32);
  await this.platform.write(rows);if(!rows.length)await this.platform.disarm();
 });}
 get(session32:unknown):Promise<Readonly<{state:SwapReminderState;until:number}>|null>{return this.#run(async()=>{
  if(!hash(session32))throw Error('Reminder session is invalid.');const rows=decode(await this.platform.read()),row=rows.find(r=>r.session32===session32);
  if(!row)return null;
  const state=swapReminderState(row.observation,this.platform.clock(),{until:row.until,...(this.#clock?{previous:this.#clock}:{}),
   offline:this.platform.offline(),suspended:row.reconciliation==='restart',reorg:row.reconciliation==='reorg',clockChanged:row.reconciliation==='clock',notifications:await this.platform.permission()&&row.reconciliation!=='delivery'&&(row.reconciliation!=='none'||await this.platform.isArmed())});
  if(state!==row.state){row.state=state;if(state==='clock-changed')row.reconciliation='clock';if(state==='notifications-unavailable')row.reconciliation='delivery';await this.platform.write(rows);}
  return {state,until:row.until};
 });}
 poll(restarted=false):Promise<void>{return this.#run(async()=>{
  const rows=decode(await this.platform.read());if(!rows.length){await this.platform.disarm();return;}
  const clock=this.platform.clock(),permission=await this.platform.permission();
  for(const row of rows){
   if(restarted&&row.reconciliation==='none')row.reconciliation='restart';
   const state=swapReminderState(row.observation,clock,{until:row.until,...(this.#clock?{previous:this.#clock}:{}),offline:this.platform.offline(),
    suspended:row.reconciliation==='restart',reorg:row.reconciliation==='reorg',clockChanged:row.reconciliation==='clock',notifications:permission&&row.reconciliation!=='delivery'});
   row.state=state;if(state==='clock-changed')row.reconciliation='clock';if(state==='notifications-unavailable')row.reconciliation='delivery';
   // These notices ask for a fresh manual check. They never claim maturity or completion.
   if(state!=='fresh'&&state!==row.notified&&permission){
    try{await this.platform.notify(row.session32,state);row.notified=state;}
    catch{row.state='notifications-unavailable';row.reconciliation='delivery';}
   }
  }
  await this.platform.write(rows);this.#clock=clock;
  if(rows.some(r=>r.reconciliation==='none'&&!['expired','notifications-unavailable'].includes(r.state)))await this.platform.arm();else await this.platform.disarm();
 });}
}
/** Only the wallet document can opt in, inspect or stop. Content-script senders cannot. */
export function trustedSwapReminderSender(sender:chrome.runtime.MessageSender,walletUrl:string):boolean {
 try{if(!sender.url)return false;const actual=new URL(sender.url),expected=new URL(walletUrl);
  actual.search='';actual.hash='';return actual.href===expected.href;}catch{return false;}
}
/** Check existing permission only. Firefox omits notifications.getPermissionLevel. */
export async function reminderNotificationPermission():Promise<boolean> {
 try {
  const notifications=chrome.notifications;
  if(typeof notifications?.create!=='function')return false;
  return await new Promise<boolean>(resolve=>{
   const checked=(granted:boolean)=>resolve(!chrome.runtime.lastError&&granted===true);
   if(typeof notifications.getPermissionLevel==='function'){
    notifications.getPermissionLevel(level=>checked(level==='granted'));
   }else if(typeof chrome.permissions?.contains==='function'){
    chrome.permissions.contains({permissions:['notifications']},checked);
   }else resolve(false);
  });
 }catch{return false;}
}
export function installSwapReminders():void {
 if(!chrome.alarms||!chrome.notifications||!chrome.storage?.local)return;
 const permission=reminderNotificationPermission;
 const owner=new SwapReminderOwner({
  async read(){const found=await chrome.storage.local.get(KEY);return Object.hasOwn(found,KEY)?found[KEY]:undefined;},
  async write(rows){await chrome.storage.local.set({[KEY]:rows});},
  async arm(){await chrome.alarms.create(ALARM,{periodInMinutes:1});},async disarm(){await chrome.alarms.clear(ALARM);},async isArmed(){return Boolean(await chrome.alarms.get(ALARM));},permission,
  async notify(session32,state){await chrome.notifications.create(`swap-reminder-${session32}`,{type:'basic',iconUrl:'icons/icon-128.png',
   title:'Review your saved swap',message:state==='expired'?'Your local recovery reminders expired. Open the wallet and check the current chain state.':'Your saved swap needs a fresh chain check. Open the wallet to review its recovery timing.'});},
  clock:()=>({wall:Date.now(),monotonic:performance.now()}),offline:()=>typeof navigator!=='undefined'&&navigator.onLine===false,
 });
 chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name===ALARM)void owner.poll().catch(()=>{});});
 chrome.runtime.onMessage.addListener((message:unknown,sender,respond)=>{
  if(!message||typeof message!=='object'||!('type'in message)||typeof message.type!=='string'||!['SWAP_REMINDER_SET','SWAP_REMINDER_GET','SWAP_REMINDER_STOP'].includes(message.type))return false;
  if(!trustedSwapReminderSender(sender,chrome.runtime.getURL('popup.html'))){respond({ok:false,cause:'wallet_document_required'});return false;}
  void Promise.resolve().then(async()=>{
   const v=record(message,message.type==='SWAP_REMINDER_SET'?['type','session32','observation']:['type','session32']);
   if(v.type==='SWAP_REMINDER_SET')return owner.set(v.session32,v.observation);
   if(v.type==='SWAP_REMINDER_GET')return owner.get(v.session32);await owner.stop(v.session32);return null;
  }).then(value=>respond({ok:true,value}),error=>{
   const known=new Set(['Reminder record is invalid.','Reminder fields are invalid.','Reminder inventory is invalid.','Reminder binding is invalid.','Reminder session is invalid.','A verified timing snapshot is required.','Reminder clock is invalid.','Notifications are unavailable.','Reminder capacity is full.','Reminder scheduling failed.']);
   respond({ok:false,cause:error instanceof Error&&known.has(error.message)?error.message:'Reminder storage or browser operation failed; its status is unknown.'});
  });return true;
 });
 // MV3 creates a new worker for normal alarm delivery. Only an actual
 // browser restart requires explicit reconciliation of an old snapshot.
 chrome.runtime.onStartup.addListener(()=>{void owner.poll(true).catch(()=>{});});
}
