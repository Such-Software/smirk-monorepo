import assert from 'node:assert/strict';import test from 'node:test';
import {createWalletHandler} from '../wallet-handler';

test('a document-canceled permission read is never disclosed',async()=>{
 let read=0,commit=0;const dispatch=createWalletHandler({provider:{} as never,permissions:{get:async()=>{read++;return null;},set:async()=>{},remove:async()=>{},list:async()=>[]},approval:async()=>({approved:false}),commitEffect:async()=>{commit++;throw Error('document canceled');}});
 const previous=console.error;console.error=()=>{};try{const response=await dispatch({type:'SMIRK_REQUEST',v:1,id:7,method:'isConnected',params:{}} as never,{origin:'https://example.test'});assert.equal(read,1);assert.equal(commit,1);assert.ok('error' in response);assert.equal('result' in response,false);}finally{console.error=previous;}
});
