/** Fixed selected-relay transport under one captured wallet and backend. */
import { api } from '@smirk/core';
import { readSettlementLtcEvidence } from '../../../core/dist/swaps/basicswap/settlement-transport.js';
import { probePrivacyEvidence, type ProbeOutcome } from './native-evidence-probe';
import type { NativeChainPair } from '@smirk/core';
import { NATIVE_PEER_LISTEN_SECONDS, NativeMakerRelay, nativeMakerRelaySelection } from './native-maker-relay';
import { NativeSwapForeground } from './native-swap-foreground';
import type { NativeFollowerIo } from './native-follower-coordinator';
export interface NativeFollowerTransportScope {
  readonly signal:AbortSignal; readonly historyStart:number; readonly author32:string|null; readonly offerEventId:string;
  /** The selected pair, for the UTXO lock evidence read and the privacy-coin evidence probe. */
  readonly pair?:Readonly<NativeChainPair>;
  assertCurrent():void;
  trackTerminal(terminal:Promise<void>):void;
}
/** Construction does not read storage, open sockets, initialize WASM or request evidence. */
export function nativeFollowerTransport(scope:NativeFollowerTransportScope,urls:readonly string[]):NativeFollowerIo {
  const relays=nativeMakerRelaySelection(urls),active=new Set<NativeMakerRelay>(),terminals=new Set<Promise<void>>();
  const validPeer=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)&&/[1-9a-f]/.test(value);
  if(scope.author32!==null&&!validPeer(scope.author32))throw Error('Native taker peer identity is invalid.');
  let peer=scope.author32;
  let closing:Promise<void>|undefined,suspending:Promise<void>|undefined,retired=false;
  const foreground=new NativeSwapForeground(()=>{if(closing||scope.signal.aborted)throw Error('Native taker transport closed.');scope.assertCurrent();},()=>{
    if(typeof document==='undefined'||document.visibilityState!=='visible'||!document.hasFocus())throw Error('Native taker transport requires the foreground wallet.');
  });
  const track=(terminal:Promise<void>)=>{terminals.add(terminal);scope.trackTerminal(terminal);void terminal.then(()=>terminals.delete(terminal),()=>{});};
  const check=()=>{foreground.assertCurrent();scope.assertCurrent();if(closing||scope.signal.aborted)throw Error('Native taker transport closed.');return Math.floor(Date.now()/1000);};
  const capture=()=>{check();const epoch=foreground.capture();return {signal:epoch.signal,historyStart:scope.historyStart,assertCurrent(){epoch.assertCurrent();check();},trackTerminal:track};};
  const release=async(relay:NativeMakerRelay)=>{try{await relay.close();}finally{active.delete(relay);}};
  const retire=async()=>{const result=await Promise.allSettled([...active].map(release));const ends=await Promise.allSettled([...terminals]);if([...result,...ends].some(row=>row.status==='rejected'))throw Error('Native taker transport retirement unknown.');};
  const io:NativeFollowerIo={signal:scope.signal,relays,offerEventId:scope.offerEventId,assertCurrent:check,
    peerAuthor(){check();return peer;},pinPeer(author){check();if(peer!==null||!validPeer(author))throw Error('Native taker peer identity cannot be repinned.');peer=author;},
    subscribeForegroundSuspension:listener=>foreground.subscribeSuspension(listener),
    async publish(frames){check();if(suspending)throw Error('Native taker transport suspended.');
      return Object.freeze(await Promise.all(frames.map(async frame=>{const relay=new NativeMakerRelay(capture(),relays);active.add(relay);try{return await relay.publish(frame.wire);}finally{await release(relay);}})));
    },
    listen(receive){check();if(suspending)throw Error('Native taker transport suspended.');const relay=new NativeMakerRelay(capture(),relays);active.add(relay);
      let listener;try{listener=relay.listen(message=>{check();const selected=peer;if(selected!==null){const event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(message.wire));if(event.pubkey!==selected)return;}receive(message.wire);},NATIVE_PEER_LISTEN_SECONDS,peer??undefined);}catch(error){void release(relay).catch(()=>{});throw error;}
      const owned=listener;let retirement:Promise<void>|undefined;const close=()=>retirement??=(async()=>{await owned.close();await release(relay);})();
      void owned.done.then(close,close).catch(()=>{});return Object.freeze({done:owned.done,close});
    },
    async readLtc(request){const captured=capture(),owned=new Set<Promise<void>>();let result,primary:unknown,failed=false;
      try{result=await readSettlementLtcEvidence({client:api,...(scope.pair?{pair:scope.pair}:{}),signal:captured.signal,assertCurrent:captured.assertCurrent,trackTerminal(terminal){owned.add(terminal);track(terminal);}},request);captured.assertCurrent();}
      catch(error){failed=true;primary=error;}
      const end=await Promise.allSettled([...owned]);if(!owned.size||end.some(row=>row.status==='rejected'))throw Error('Native taker evidence terminal is unknown.');
      if(failed)throw primary;captured.assertCurrent();if(!result?.data||result.error)throw Error('Native taker evidence is unavailable.');return JSON.stringify(result.data);
    },
    async probePrivacyEvidence(transaction32:string):Promise<ProbeOutcome>{
      const captured=capture(),owned=new Set<Promise<void>>();
      const result=await probePrivacyEvidence({client:api,...(scope.pair?{pair:scope.pair}:{}),signal:captured.signal,assertCurrent:captured.assertCurrent,trackTerminal(terminal){owned.add(terminal);track(terminal);}},transaction32);
      await Promise.allSettled([...owned]);captured.assertCurrent();return result;
    },
    suspendForeground(){if(closing)return closing;if(suspending)return suspending;let resolve!:()=>void,reject!:(error:unknown)=>void;
      suspending=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});foreground.suspend();void retire().then(()=>{retired=true;resolve();},reject);return suspending;},
    resumeForeground(){if(closing||suspending&&!retired||active.size||terminals.size)throw Error('Native taker transport retirement pending.');foreground.resume();suspending=undefined;retired=false;check();},
    close(){if(closing)return closing;let resolve!:()=>void,reject!:(error:unknown)=>void;closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});foreground.close();scope.signal.removeEventListener('abort',abort);void retire().then(resolve,reject);return closing;},
  };
  const abort=()=>{void io.close().catch(()=>{});};scope.signal.addEventListener('abort',abort,{once:true});if(scope.signal.aborted)abort();
  return Object.freeze(io);
}
