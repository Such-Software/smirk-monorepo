import assert from 'node:assert/strict';
import test from 'node:test';
import {createSocialMethods} from '../social';
import type {ApiClient} from '../client';

test('usernames are scalar or absent across server versions, never stringified objects',async()=>{
  for(const [data,expected] of [[{username:'alice_1'},'alice_1'],['alice_1','alice_1'],[{username:null},null],
    [null,null],[{username:5},undefined],[{},undefined],['[object Object]',undefined]] as const){
    const client={retryableRequest:async()=>({data,status:200})} as unknown as ApiClient;
    const result=await createSocialMethods(client).getMySmirkUsername();
    assert.equal(result.data,expected);
    assert.equal(!!result.error,expected===undefined);
  }
});
