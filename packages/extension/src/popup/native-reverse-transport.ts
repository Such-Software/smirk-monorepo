/** Relay transport for reverse negotiation before the peer author is authenticated. */
import {NATIVE_PEER_LISTEN_SECONDS,NATIVE_PEER_LISTEN_MAX_SECONDS,NativeMakerRelay,nativeMakerRelaySelection} from './native-maker-relay';
import {NativeSwapForeground} from './native-swap-foreground';
import type {ReverseRelayIo} from './native-reverse-coordinator-base';
import type {NativeMakerCachedFrame} from './native-maker-coordinator';
import type {ReversePublicationLease} from './native-reverse-coordinators';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';

export interface NativeReverseTransportScope {
 readonly signal:AbortSignal;readonly historyStart:number;
 assertCurrent():void;trackTerminal(terminal:Promise<void>):void;
 /** Returns only the native-authenticated peer, or null before authentication. */
 peerAuthor():string|null;
}
/** Requester connect and intent use the existing explicit follower-send contract. */
export function nativeReverseRequesterTransport(scope:NativeReverseTransportScope,urls:readonly string[]):ReverseRelayIo{return reverseTransport(scope,urls);}
/** Maker and leader response publication additionally require their genuine owner approval. */
export function nativeReverseOwnerTransport(scope:NativeReverseTransportScope,urls:readonly string[],authorize:(frames:readonly NativeMakerCachedFrame[])=>Promise<Readonly<ReversePublicationLease>>):ReverseRelayIo{
 if(typeof authorize!=='function')throw Error('Reverse publication owner is unavailable.');return reverseTransport(scope,urls,authorize);
}
function reverseTransport(scope:NativeReverseTransportScope,urls:readonly string[],authorize?: (frames:readonly NativeMakerCachedFrame[])=>Promise<Readonly<ReversePublicationLease>>):ReverseRelayIo{
 const relays=nativeMakerRelaySelection(urls),active=new Set<NativeMakerRelay>(),terminals=new Set<Promise<void>>();
 let closing:Promise<void>|undefined,suspending:Promise<void>|undefined,retired=false;
 const foreground=new NativeSwapForeground(()=>{if(closing||scope.signal.aborted)throw Error('Reverse transport closed.');scope.assertCurrent();},()=>{
  if(typeof document==='undefined'||document.visibilityState!=='visible'||!document.hasFocus())throw Error('Reverse transport requires the foreground wallet.');
 });
 const track=(terminal:Promise<void>)=>{terminals.add(terminal);scope.trackTerminal(terminal);void terminal.then(()=>terminals.delete(terminal),()=>{});};
 const check=()=>{foreground.assertCurrent();scope.assertCurrent();if(closing||scope.signal.aborted)throw Error('Reverse transport closed.');return Math.floor(Date.now()/1000);};
 const capture=(lease?:Readonly<ReversePublicationLease>)=>{check();const epoch=foreground.capture();return{signal:epoch.signal,historyStart:scope.historyStart,assertCurrent(){epoch.assertCurrent();lease?.assertCurrent();check();lease?.assertCurrent();},trackTerminal:track};};
 const release=async(relay:NativeMakerRelay)=>{try{await relay.close();}finally{active.delete(relay);}};
 const retire=async()=>{const results=await Promise.allSettled([...active].map(release));const ends=await Promise.allSettled([...terminals]);if([...results,...ends].some(row=>row.status==='rejected'))throw Error('Reverse relay retirement unknown.');};
 const io:ReverseRelayIo={signal:scope.signal,assertCurrent:check,subscribeForegroundSuspension:listener=>foreground.subscribeSuspension(listener),
  async publish(frames){const before=check();if(suspending)throw Error('Reverse transport suspended.');
   if(!Array.isArray(frames)||frames.length<1||frames.length>5||frames.some(frame=>!frame||!(frame.wire instanceof Uint8Array)||!frame.wire.length||frame.wire.length>72*1024
    ||!/^[0-9a-f]{64}$/.test(frame.eventId)||!Number.isSafeInteger(frame.expires)||!Number.isSafeInteger(frame.semanticDeadline)||before>=Math.min(frame.expires,frame.semanticDeadline)))throw Error('Reverse publication frame is invalid or expired.');
   const epoch=foreground.capture();
   const snapshots=frames.map(frame=>({eventId:frame.eventId,expires:frame.expires,semanticDeadline:frame.semanticDeadline,digest:bytesToHex(sha256(frame.wire))}));
   let lease:Readonly<ReversePublicationLease>|undefined,leaseClose:(()=>void)|undefined,primary:unknown,failed=false,result:Awaited<ReturnType<ReverseRelayIo['publish']>>|undefined;
   try{if(authorize){lease=await authorize(frames);const close=lease&&Object.getOwnPropertyDescriptor(lease,'close');
     if(close&&Object.hasOwn(close,'value')&&typeof close.value==='function')leaseClose=()=>Reflect.apply(close.value,lease,[]);
     if(!lease||!Object.isFrozen(lease)||['assertCurrent','close'].some(name=>{
       const field=Object.getOwnPropertyDescriptor(lease,name);return !field||!Object.hasOwn(field,'value')||typeof field.value!=='function';}))throw Error('Reverse publication lease is invalid.');}
    epoch.assertCurrent();lease?.assertCurrent();const now=check();
    if(frames.length!==snapshots.length||frames.some((frame,index)=>{const saved=snapshots[index];return !saved||frame.eventId!==saved.eventId||frame.expires!==saved.expires||frame.semanticDeadline!==saved.semanticDeadline
     ||now>=Math.min(saved.expires,saved.semanticDeadline)||bytesToHex(sha256(frame.wire))!==saved.digest;}))throw Error('Reverse publication changed during approval.');
    const rows=await Promise.allSettled(frames.map(async frame=>{lease?.assertCurrent();const relay=new NativeMakerRelay(capture(lease),relays);active.add(relay);try{return await relay.publish(frame.wire);}finally{await release(relay);}}));
    const failures=rows.filter((row):row is PromiseRejectedResult=>row.status==='rejected');if(failures.length)throw new AggregateError(failures.map(row=>row.reason),'Reverse publication did not complete.');
    epoch.assertCurrent();lease?.assertCurrent();result=Object.freeze(rows.map(row=>(row as PromiseFulfilledResult<Awaited<ReturnType<NativeMakerRelay['publish']>>>).value));
   }catch(error){failed=true;primary=error;}
   try{leaseClose?.();}catch(cleanup){if(failed)throw new AggregateError([primary,cleanup],'Reverse publication and lease retirement failed.');throw cleanup;}
   if(failed)throw primary;if(!result)throw Error('Reverse publication outcome is unavailable.');return result;},
  listen(receive,onSubscriptions,until){check();if(suspending)throw Error('Reverse transport suspended.');const author=scope.peerAuthor();if(author!==null&&(!/^[0-9a-f]{64}$/.test(author)||!/[1-9a-f]/.test(author)))throw Error('Reverse peer identity is unavailable.');
   const relay=new NativeMakerRelay(capture(),relays);active.add(relay);let listener;
   try{listener=relay.listen(message=>{check();receive(message.wire);},until===undefined?NATIVE_PEER_LISTEN_SECONDS:NATIVE_PEER_LISTEN_MAX_SECONDS,author??undefined,onSubscriptions,until);}catch(error){void release(relay).catch(()=>{});throw error;}
   const owned=listener;let ending:Promise<void>|undefined;const close=()=>ending??=(async()=>{await owned.close();await release(relay);})();
   void owned.done.then(close,close).catch(()=>{});return Object.freeze({done:owned.done,close});},
  suspendForeground(){if(closing)return closing;if(suspending)return suspending;let yes!:()=>void,no!:(error:unknown)=>void;
   suspending=new Promise<void>((resolve,reject)=>{yes=resolve;no=reject;});try{foreground.suspend();void retire().then(()=>{retired=true;yes();},no);}catch(error){no(error);}return suspending;},
  resumeForeground(){if(closing||suspending&&!retired||active.size||terminals.size)throw Error('Reverse transport retirement pending.');foreground.resume();suspending=undefined;retired=false;check();},
  close(){if(closing)return closing;let yes!:()=>void,no!:(error:unknown)=>void;closing=new Promise<void>((resolve,reject)=>{yes=resolve;no=reject;});
   try{foreground.close();scope.signal.removeEventListener('abort',abort);void retire().then(yes,no);}catch(error){no(error);}return closing;},
 };
 const abort=()=>{void io.close().catch(()=>{});};scope.signal.addEventListener('abort',abort,{once:true});if(scope.signal.aborted)abort();return Object.freeze(io);
}
