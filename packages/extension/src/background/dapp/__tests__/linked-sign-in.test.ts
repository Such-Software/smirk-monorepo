import assert from 'node:assert/strict';
import test from 'node:test';
import {PROTOCOL_VERSION,type ApprovalHandler,type SmirkWireRequest} from '@such-software/smirk-dapp-api';
import {DESKTOP_LINK_KEY} from '../../../desktop-link-state';
import {linkedSiteSignIn} from '../linked-sign-in';

test('linked sign-in binds its method, BTC scope, top-level HTTPS document and response',async()=>{
  const origin='https://site.example';
  const message='Smirk Authentication Challenge\nNonce: '+'aa'.repeat(32)+'\nOrigin: '+origin+'\nTimestamp: 1790000000';
  let nextUrl=origin;
  Object.assign(globalThis,{chrome:{runtime:{id:'wallet'},tabs:{get:async()=>({url:nextUrl})},storage:{local:{get:async()=>({[DESKTOP_LINK_KEY]:{stage:'paired'}})}}}});
  const sender={id:'wallet',frameId:0,tab:{id:1,url:origin},url:origin+'/login',origin} as chrome.runtime.MessageSender;
  const req:SmirkWireRequest={type:'SMIRK_REQUEST',v:PROTOCOL_VERSION,id:1,method:'signIn',params:{message,assets:['btc']}};
  let calls=0;
  const approve:ApprovalHandler=async r=>{
    assert.equal(r.kind,'signIn');calls++;
    return {kind:'signIn',approved:true,approvedAssets:['btc'],result:{message,signatures:[{asset:'btc',publicKey:'pk',signature:'sig'}]}};
  };
  assert((await linkedSiteSignIn(req,sender,approve)).result);
  for(const changed of [{frameId:1},{url:'https://other.example'},{id:'other'},{origin:'null'}])
    assert((await linkedSiteSignIn(req,{...sender,...changed},approve)).error);
  for(const change of [{method:'signMessage' as const},{params:{message,assets:['ltc' as const]}},{params:{message:'arbitrary'}}])
    assert((await linkedSiteSignIn({...req,...change},sender,approve)).error);
  assert.equal(calls,1);
  assert((await linkedSiteSignIn(req,sender,async r=>{nextUrl='https://another.example';return approve(r);})).error);
});
