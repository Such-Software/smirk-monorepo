/** Byte-binding utility only. These inert public wrappers are not signed protocol events. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {NativeMakerIssuedFrames,NativeMakerFrameRefusal} from '../native-maker-issued-frames';
import type {NativeMakerCachedFrame} from '../native-maker-coordinator';
const frame=(id:number):NativeMakerCachedFrame=>({wire:new TextEncoder().encode(JSON.stringify({id:id.toString(16).padStart(64,'0'),created_at:1000})),
 eventId:id.toString(16).padStart(64,'0'),expires:2000,semanticDeadline:1800});
const copy=(f:NativeMakerCachedFrame)=>({...f,wire:new Uint8Array(f.wire)});
const refused=(cause:string)=>(error:unknown)=>error instanceof NativeMakerFrameRefusal&&error.cause===cause;
test('issued-byte copies survive caller mutation and cannot be retargeted, reordered or relabeled',()=>{
 const cache=new NativeMakerIssuedFrames(),original=frame(1),saved=copy(original);cache.remember('offer',[original]);
 assert.equal(cache.historyStart,400);original.wire.fill(0);
 const first=cache.take('offer',[saved],1200);assert.deepEqual(first[0]!.wire,saved.wire);first[0]!.wire.fill(0);
 assert.deepEqual(cache.take('offer',[saved],1201)[0]!.wire,saved.wire);
 for(const changed of [{...saved,eventId:frame(2).eventId},{...saved,expires:2001},{...saved,semanticDeadline:1799},{...saved,wire:frame(2).wire}])
   assert.throws(()=>cache.take('offer',[changed],1200),refused('capability'));
 assert.throws(()=>cache.take('ack',[saved],1200),refused('capability'));
 const accept=[1,2,3,4,5].map(frame);cache.remember('accept',accept);
 assert.throws(()=>cache.take('accept',[accept[1]!,accept[0]!,...accept.slice(2)],1200),refused('capability'));
 assert.equal(cache.take('accept',accept,1200).length,accept.length);
});
test('semantic and transport cutoffs independently refuse and clear cannot reopen publication',()=>{
 for(const value of [{...frame(1),semanticDeadline:1300},{...frame(1),expires:1300}]){
   const cache=new NativeMakerIssuedFrames();cache.remember('offer',[value]);cache.take('offer',[value],1299);
   assert.throws(()=>cache.take('offer',[value],1300),refused('clock'));cache.clear();
   assert.throws(()=>cache.take('offer',[value],1200),refused('capability'));
 }
});
test('malformed native projection cannot replace a previously retained frame',()=>{
 const cache=new NativeMakerIssuedFrames(),saved=frame(1);cache.remember('offer',[saved]);
 for(const value of [{...frame(2),eventId:frame(1).eventId},{...frame(2),wire:new TextEncoder().encode('null')},{...frame(2),expires:NaN}])
   assert.throws(()=>cache.remember('ack',[value]),refused('artifact'));
 assert.deepEqual(cache.take('offer',[saved],1200)[0]!.wire,saved.wire);
});
