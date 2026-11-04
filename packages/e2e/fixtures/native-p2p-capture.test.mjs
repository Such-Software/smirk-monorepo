import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectNativeP2PFrame, nativeP2PCaptureRestriction } from './native-p2p-capture.mjs';

const case32 = 'ab'.repeat(32), origin = 'chrome-extension://' + 'a'.repeat(32);
function host(t, change = {}) {
  const attributes = { 'data-native-swap-case': case32, 'data-native-swap-revision': '4', 'data-native-swap-busy': 'false' };
  const route = { getAttribute: key => attributes[key] ?? null, getBoundingClientRect: () => ({width:800,height:600,left:0,right:800,top:0,bottom:600}), style: {} };
  const privateElements = [], routes = [route], window = {innerWidth:800,innerHeight:600}; window.top = window;
  const document = {visibilityState:'visible',querySelectorAll: selector => selector.includes('native-swap-route') ? routes : privateElements};
  const values = {window, document, location:{protocol:'chrome-extension:',host:'a'.repeat(32)}, performance:{timeOrigin:1234}, getComputedStyle: node => ({display:'block',visibility:'visible',opacity:'1',...node.style})};
  const saved = new Map();
  for (const [key,value] of Object.entries(values)) {
    saved.set(key,Object.getOwnPropertyDescriptor(globalThis,key));
    Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});
  }
  t.after(() => { for (const [key,value] of saved) { if (value) Object.defineProperty(globalThis,key,value); else delete globalThis[key]; } });
  const state = { attributes,route,routes,privateElements,...values }; Object.assign(state,change); return state;
}

test('only the reviewed native case and origin can produce a public frame epoch', t => {
  host(t);
  assert.deepEqual(inspectNativeP2PFrame({case32,origin}),{eligible:true,epoch:case32+':4:1234'});
  assert.deepEqual(inspectNativeP2PFrame({case32:'cd'.repeat(32),origin}),{eligible:false,epoch:null});
  assert.deepEqual(inspectNativeP2PFrame({case32,origin:'tauri://localhost'}),{eligible:false,epoch:null});
});
for (const [name, mutate] of [
  ['no admitted owner', s => delete s.attributes['data-native-swap-case']],
  ['pending operation', s => {s.attributes['data-native-swap-busy']='true';}],
  ['unknown busy state', s => delete s.attributes['data-native-swap-busy']],
  ['invalid revision', s => {s.attributes['data-native-swap-revision']='-1';}],
  ['ambiguous route', s => s.routes.push(s.route)],
  ['hidden route', s => {s.route.style.display='none';}],
  ['suspended document', s => {s.document.visibilityState='hidden';}],
  ['embedded document', s => {s.window.top={};}],
  ['private dialog or credential input', s => s.privateElements.push(s.route)],
]) test(name+' suppresses frames', t => {
  const state=host(t);mutate(state);
  assert.deepEqual(inspectNativeP2PFrame({case32,origin}),{eligible:false,epoch:null});
});

for (const [name, bounds] of [
  ['above', {top:-700,bottom:-100}],
  ['below', {top:700,bottom:1300}],
  ['left', {left:-900,right:-100}],
  ['right', {left:900,right:1700}],
  ['touching the top edge', {top:-600,bottom:0}],
  ['touching the bottom edge', {top:600,bottom:1200}],
  ['touching the left edge', {left:-800,right:0}],
  ['touching the right edge', {left:800,right:1600}],
  ['non-finite', {top:NaN}],
  ['unbounded', {right:Infinity}],
  ['missing geometry', {left:undefined}],
  ['inverted geometry', {left:800,right:0}],
]) test(name+' route geometry suppresses frames', t => {
  const state=host(t), original=state.route.getBoundingClientRect();
  state.route.getBoundingClientRect=()=>({...original,...bounds});
  assert.deepEqual(inspectNativeP2PFrame({case32,origin}),{eligible:false,epoch:null});
});

test('a partially intersecting route remains eligible', t => {
  const state=host(t);
  state.route.getBoundingClientRect=()=>({width:800,height:600,left:-400,right:400,top:-300,bottom:300});
  assert.equal(inspectNativeP2PFrame({case32,origin}).eligible,true);
});

test('unknown or empty viewport geometry suppresses frames', t => {
  const state=host(t);
  for (const [width,height] of [[undefined,600],[800,NaN],[Infinity,600],[0,600],[800,-1]]) {
    state.window.innerWidth=width;state.window.innerHeight=height;
    assert.deepEqual(inspectNativeP2PFrame({case32,origin}),{eligible:false,epoch:null});
  }
});

test('offscreen private surfaces still suppress frames conservatively', t => {
  const state=host(t);
  state.privateElements.push({...state.route,getBoundingClientRect:()=>({width:100,height:100,left:0,right:100,top:1200,bottom:1300})});
  assert.deepEqual(inspectNativeP2PFrame({case32,origin}),{eligible:false,epoch:null});
});

test('invalid public capture bindings refuse before any page inspection', () => {
  for (const binding of [['',origin],[case32,'https://example.invalid'],[case32,origin+'/'],[case32,'tauri://localhost:80']]) {
    assert.throws(() => nativeP2PCaptureRestriction(...binding), /binding refused/);
  }
});
test('navigation errors and malformed page projections do not become eligible', async () => {
  const restriction=nativeP2PCaptureRestriction(case32,origin);
  await assert.rejects(restriction.inspect({evaluate:async()=>{throw Error('synthetic navigation');}}));
  for (const value of [null,{eligible:true,epoch:null},{eligible:false,epoch:'unexpected'},{eligible:true,epoch:'not a public epoch'}]) {
    await assert.rejects(restriction.inspect({evaluate:async()=>value}), /surface unavailable/);
  }
});
