/** Internal byte admission only. This module cannot create wallet or publication authority. */
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import type {NativeMakerCachedFrame,NativeMakerPublication} from './native-maker-coordinator';
export class NativeMakerFrameRefusal extends Error {
  constructor(readonly cause:'artifact'|'capability'|'clock'){super(`Native maker frame refused: ${cause}.`);}
}
const refuse=(cause:NativeMakerFrameRefusal['cause']):never=>{throw new NativeMakerFrameRefusal(cause);};
/** Native-issued encrypted frames only. This cache is never returned to callers. */
export class NativeMakerIssuedFrames {
  #stage:NativeMakerPublication|undefined;
  #frames:readonly NativeMakerCachedFrame[]=[];
  #historyStart:number|undefined;
  remember(stage:NativeMakerPublication,frames:readonly NativeMakerCachedFrame[]):void{
    if(frames.length!==(stage==='accept'?5:1))return refuse('artifact');
    const copied=frames.map(frame=>{
      if(!(frame.wire instanceof Uint8Array)||!frame.wire.length||frame.wire.length>72*1024)return refuse('artifact');
      const wire=new Uint8Array(frame.wire);
      let event:unknown;try{event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(wire));}catch{return refuse('artifact');}
      if(!event||typeof event!=='object'||Array.isArray(event))return refuse('artifact');
      if(!Number.isSafeInteger(frame.expires)||!Number.isSafeInteger(frame.semanticDeadline)||frame.expires<=0||frame.semanticDeadline<=0)return refuse('artifact');
      const value=event as {id?:unknown;created_at?:unknown};
      if(value.id!==frame.eventId||typeof value.created_at!=='number'||!Number.isSafeInteger(value.created_at)||value.created_at<0)return refuse('artifact');
      if(stage==='offer')this.#historyStart=Math.max(0,value.created_at-600);
      return Object.freeze({...frame,wire});
    });
    this.clearFrames();this.#stage=stage;this.#frames=Object.freeze(copied);
  }
  get historyStart():number{return this.#historyStart??refuse('capability');}
  take(stage:NativeMakerPublication,frames:readonly NativeMakerCachedFrame[],now:number):readonly NativeMakerCachedFrame[]{
    if(stage!==this.#stage||frames.length!==this.#frames.length)return refuse('capability');
    return this.#frames.map((saved,index)=>{
      const frame=frames[index]!;
      if(frame.eventId!==saved.eventId||frame.expires!==saved.expires||frame.semanticDeadline!==saved.semanticDeadline
        ||!(frame.wire instanceof Uint8Array)||bytesToHex(sha256(frame.wire))!==bytesToHex(sha256(saved.wire)))return refuse('capability');
      if(now>=saved.expires||now>=saved.semanticDeadline)return refuse('clock');
      return Object.freeze({...saved,wire:new Uint8Array(saved.wire)});
    });
  }
  clearFrames():void{for(const frame of this.#frames)frame.wire.fill(0);this.#frames=[];}
  clear():void{this.clearFrames();this.#stage=undefined;}
}
