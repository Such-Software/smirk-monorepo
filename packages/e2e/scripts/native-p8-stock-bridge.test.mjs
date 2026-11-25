/** Fundless public-pipe regression. No real stock process, wallet or filesystem. */
import assert from 'node:assert/strict';
import {Duplex,PassThrough} from 'node:stream';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {join} from 'node:path';
import {canonicalBytes,exact,need,P8Refusal,privateP8StockFailure,MINIMUM_LTC_CASE} from './native-p8-live-policy.mjs';
import {privateP8PublicChannel} from './native-p8-public-channel.mjs';
import {servePrivateP8Stock} from './native-p8-stock-bridge.mjs';

for(const loss of ['input','output'])test('Stock pre-accept closes once when the '+loss+' pipe disappears', {timeout:1000}, async()=>{
 const input=new PassThrough(),output=new PassThrough(),replies=[];
 output.on('data',raw=>replies.push(JSON.parse(raw)));
 const review={pairId:'btc-xmr',case32:'a'.repeat(64)},facts={synthetic:true};
 const serve=runInNewContext('('+servePrivateP8Stock.toString()+')',{MINIMUM_LTC_CASE,
  Buffer,join,canonicalBytes,exact,need,homedir:()=>'/synthetic',
  validateActualAliceStockFacts(value){assert.equal(value.synthetic,true);},
  materializePrivateP8StockData(){return {reviewPath:'/synthetic/review',reviewSha256:'a'.repeat(64)};}
 });
 const accepting=Promise.withResolvers(),pending=Promise.withResolvers();
 let closes=0,accepts=0;
 const child={
  accept(value){assert.equal(value.synthetic,true);accepts++;accepting.resolve();return pending.promise;},
  close(){assert.equal(++closes,1);pending.reject(Error('synthetic stock child retired'));}
 };
 const active=serve(input,output,review,()=>child);
 active.catch(()=>{});
 input.write(canonicalBytes({schema:1,sequence:1,method:'accept',pairId:review.pairId,case32:review.case32,facts}));
 await accepting.promise;
 assert.equal(closes,0);
 (loss==='input'?input:output).destroy();
 await assert.rejects(active,/p8-stock-owner-unknown/);
 assert.equal(closes,1);
 assert.equal(accepts,1);
 assert.deepEqual(replies,[]);
 input.destroy();output.destroy();
});


test('Owned stock guard reaches the requester as a finite typed refusal',async()=>{
 const input=new PassThrough(),output=new PassThrough();
 const client=new Duplex({read(){},write(chunk,_,done){input.write(chunk,done);}});
 output.on('data',raw=>client.push(raw));
 const review={pairId:'ltc-wow',case32:'a'.repeat(64)};
 output.write(canonicalBytes({schema:1,phase:'ready',...review}));
 const api=privateP8PublicChannel(client,review);
 const cause='private_p8_history_current_bid', publicCause=privateP8StockFailure(cause);
 const serve=runInNewContext('('+servePrivateP8Stock.toString()+')',{MINIMUM_LTC_CASE,
  Buffer,join,canonicalBytes,exact,need,P8Refusal,homedir:()=>'/synthetic',
  validateActualAliceStockFacts(){},materializePrivateP8StockData(){return {reviewPath:'/synthetic/review',reviewSha256:'a'.repeat(64)};},
  ownedStockFailure:error=>privateP8StockFailure(error===ownedError?cause:null),
 });
 const ownedError=Error('arbitrary private diagnostic contents');
 let closes=0;
 const operator=serve(input,output,review,()=>({accept(){throw ownedError;},close(){closes++;}}));
 await Promise.all([assert.rejects(operator,e=>e instanceof P8Refusal&&e.message===publicCause),
   assert.rejects(api.accept({}),e=>e instanceof P8Refusal&&e.message===publicCause)]);
 assert.equal(closes,1);
 api.dispose();input.destroy();output.destroy();
});

test('Unknown stock strings stay private on both ends',async()=>{
 const arbitrary='p8-stock-unknown-secret-looking-value';
 assert.equal(privateP8StockFailure(arbitrary),'p8-stock-owner-unknown');
 const client=new Duplex({read(){},write(_chunk,_,done){done();}});
 const review={pairId:'ltc-wow',case32:'a'.repeat(64)};
 const api=privateP8PublicChannel(client,review);
 client.push(canonicalBytes({schema:1,phase:'ready',...review}));
 const rejection=assert.rejects(api.accept({}),e=>e.message==='p8-public-owner-refused');
 client.push(canonicalBytes({schema:1,sequence:1,ok:false,cause:arbitrary}));
 await rejection;
 api.dispose();
});

test('a refused exact minimum bid reaches no stock owner or signer',async()=>{
 const input=new PassThrough(),output=new PassThrough(),review={pairId:'ltc-wow',case32:MINIMUM_LTC_CASE,controllerSourceCommit40:'a'.repeat(40)};
 let proposals=0,owners=0;
 const serve=runInNewContext('('+servePrivateP8Stock.toString()+')',{MINIMUM_LTC_CASE,Buffer,join,canonicalBytes,exact,need,P8Refusal,homedir:()=>'/synthetic',
  validateActualAliceStockFacts(){},materializePrivateP8StockData(){return {reviewPath:'/synthetic/actual',reviewSha256:'b'.repeat(64)};},
  waitMinimumBidApproval:async(digest,commit)=>{assert.equal(digest,'b'.repeat(64));assert.equal(commit,review.controllerSourceCommit40);proposals++;throw new P8Refusal('p8-bid-approval-absent');},
 });
 const observed=serve(input,output,review,()=>{owners++;throw Error('unexpected owner');});
 input.write(canonicalBytes({schema:1,sequence:1,method:'accept',case32:review.case32,pairId:review.pairId,facts:{}}));
 const result=await observed;assert.equal(result.refusedBeforeOwner,'p8-stock-bid-review-evidence-refused');assert.equal(proposals,1);assert.equal(owners,0);input.destroy();output.destroy();
});
