import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PageRecorder } from './E-swaps-footage.ts';
import { nativeP2PCaptureRestriction, inspectNativeP2PFrame } from './native-p2p-capture.mjs';
import { Canary } from './E-swaps-guard.mjs';

const case32='ab'.repeat(32), origin='chrome-extension://'+'a'.repeat(32);
async function oneFrame({epochs=['1','1'],secret=false,lateSecret=false,restriction=true,maskChanges=false,inspectionFails=false,paused=false}={}) {
  const output={frames:0,cards:0,dropped:0,screenshots:0,inspections:0};let closed=false,recorder;
  let finish;const terminal=new Promise(resolve=>{finish=resolve;});
  const done=()=>{closed=true;finish();};
  const timeline={enabled:true,frame(){output.frames++;done();},card(){output.cards++;done();},dropped(){output.dropped++;done();}};
  const canary=new Canary();canary.addLiteral('public synthetic canary');
  let generic=0;
  const page={
    locator(){return {};},isClosed(){return closed;},
    async evaluate(fn){
      if(fn===inspectNativeP2PFrame){
        const index=output.inspections++;
        if(inspectionFails){done();throw Error('synthetic navigation');}
        const epoch=epochs[Math.min(index,epochs.length-1)];
        return {eligible:epoch!==null,epoch:epoch===null?null:case32+':'+epoch+':1234'};
      }
      const phase=generic++;
      return {card:null,masked:maskChanges&&phase>0?['password']:[],text:secret||lateSecret&&phase>0?'public synthetic canary':'Public trade review',values:[]};
    },
    async screenshot(){output.screenshots++;if(paused)recorder.pause();return Buffer.from('synthetic public frame');},
  };
  recorder=new PageRecorder(page,'test',timeline,canary,restriction?nativeP2PCaptureRestriction(case32,origin):undefined);
  recorder.start();
  try {await terminal;} finally {await recorder.stop();}
  return output;
}

test('a stable admitted epoch stores a guarded public frame',async()=>{
  const row=await oneFrame();assert.equal(row.frames,1);assert.equal(row.screenshots,1);
});
test('an absent or unknown native owner stores only a redaction card',async()=>{
  const row=await oneFrame({epochs:[null]});assert.equal(row.frames,0);assert.equal(row.screenshots,0);assert.equal(row.cards,1);
});
for(const [name,options] of [
  ['case view changes during screenshot',{epochs:['1','2']}],
  ['native state becomes unknown during screenshot',{epochs:['1',null]}],
  ['secret scope pauses an in-flight screenshot',{paused:true}],
  ['mask inventory changes during screenshot',{maskChanges:true}],
]) test(name+' discards the frame',async()=>{
  const row=await oneFrame(options);assert.equal(row.frames,0);assert.equal(row.dropped,1);
});
test('known secrets remain blocked under the additional native restriction',async()=>{
  const row=await oneFrame({secret:true});assert.equal(row.frames,0);assert.equal(row.screenshots,0);assert.equal(row.cards,1);
});
test('unavailable native inspection stores no frame',async()=>{
  const row=await oneFrame({inspectionFails:true});assert.equal(row.frames,0);assert.equal(row.screenshots,0);
});
test('the existing recorder retains its secret guard without a native restriction',async()=>{
  const row=await oneFrame({restriction:false,secret:true});assert.equal(row.frames,0);assert.equal(row.screenshots,0);assert.equal(row.cards,1);
});

test('a known secret appearing during the screenshot discards the frame',async()=>{
  const row=await oneFrame({lateSecret:true});assert.equal(row.frames,0);assert.equal(row.dropped,1);
});
test('the original public recorder path still captures without the optional restriction',async()=>{
  const row=await oneFrame({restriction:false});assert.equal(row.frames,1);assert.equal(row.inspections,0);
});
