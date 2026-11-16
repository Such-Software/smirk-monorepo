import {useEffect,useRef,useState} from 'preact/hooks';
import {Button,type NativeSwapSettlementMetadata} from '@smirk/ui';
import {nativeSwapDeadlineObservation,type SwapReminderState} from '@smirk/core';
const explanations:Record<SwapReminderState,string>={fresh:'The saved observation is recent. This does not prove the chain is unchanged.',stale:'The observation is stale. Open recovery and check current chain evidence.',unknown:'Chain timing is unknown.',suspended:'The reminder worker restarted. Check current chain evidence and enable reminders again.',offline:'The browser reports it is offline. Chain state is unknown.',reorg:'The selected source or chain anchor changed. Review fresh native evidence.',expired:'The 24-hour reminder period ended.', 'clock-changed':'The local clock changed. Review fresh chain evidence.', 'notifications-unavailable':'Notifications are unavailable. No reminder delivery is guaranteed.'};
export function NativeSwapReminderPanel({metadata,busy=false}:{readonly metadata:Pick<NativeSwapSettlementMetadata,'session32'|'deadlines'>;readonly busy?:boolean}){
 const [state,setState]=useState<SwapReminderState|'off'|'unavailable'>('off'),[pending,setPending]=useState(false),alive=useRef(true),generation=useRef(0);
 const session=metadata.session32,available=Boolean(globalThis.chrome?.alarms&&globalThis.chrome?.notifications&&globalThis.chrome?.runtime?.sendMessage);
 useEffect(()=>{alive.current=true;const token=++generation.current;setState(available?'off':'unavailable');setPending(false);
  const update=()=>{if(!available)return;void chrome.runtime.sendMessage({type:'SWAP_REMINDER_GET',session32:session}).then(reply=>{
   if(alive.current&&generation.current===token)setState(reply?.ok&&reply.value&&typeof reply.value.state==='string'&&Object.hasOwn(explanations,reply.value.state)?reply.value.state:reply?.ok&&!reply.value?'off':'unavailable');
  }).catch(()=>{if(alive.current&&generation.current===token)setState('unavailable');});};
  update();const timer=available?setInterval(update,60_000):undefined;
  return()=>{alive.current=false;generation.current++;if(timer!==undefined)clearInterval(timer);};
 },[session,available]);
 const run=async(stop:boolean)=>{if(pending||busy||!available)return;const token=generation.current;setPending(true);
  try{const observation=nativeSwapDeadlineObservation(metadata.deadlines);if(!stop&&!observation)throw Error('Unknown timing');
   const reply=await chrome.runtime.sendMessage(stop?{type:'SWAP_REMINDER_STOP',session32:session}:{type:'SWAP_REMINDER_SET',session32:session,observation});
   if(alive.current&&generation.current===token)setState(reply?.ok?(stop?'off':typeof reply.value?.state==='string'&&Object.hasOwn(explanations,reply.value.state)?reply.value.state:'unavailable'):'unavailable');
  }catch{if(alive.current&&generation.current===token)setState('unavailable');}
  finally{if(alive.current&&generation.current===token)setPending(false);}
 };
 return <section data-testid="native-swap-reminders" style={{display:'flex',flexDirection:'column',gap:8,minWidth:0}}>
  <h3>Private recovery reminders</h3>
  <p>Opt in for 24 hours of local reminders using this public timing snapshot. No keys are retained, no transaction is sent, and no background chain watch is provided. Reminders continue while this browser is open, including while the wallet is locked. Browser exit, sleep or notification settings can delay delivery.</p>
  <p role="status">{state==='off'?'Reminders are off.':state==='unavailable'?'Recovery reminders are unavailable on this surface. Keep an independent monitoring arrangement.':explanations[state]}</p>
  <Button variant="secondary" disabled={!available||busy||pending||!metadata.deadlines} onClick={()=>void run(false)}>Enable or refresh 24-hour reminders</Button>
  {state!=='off'&&state!=='unavailable'&&<Button variant="secondary" disabled={busy||pending} onClick={()=>void run(true)}>Stop reminders</Button>}
  <p>These reminders do not satisfy the monitoring requirement for funding a new swap.</p>
 </section>;
}
