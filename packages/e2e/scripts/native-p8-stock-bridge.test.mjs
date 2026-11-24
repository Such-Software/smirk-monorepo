/** Fundless public-pipe regression. No real stock process, wallet or filesystem. */
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {join} from 'node:path';
import {canonicalBytes,exact,need} from './native-p8-live-policy.mjs';
import {servePrivateP8Stock} from './native-p8-stock-bridge.mjs';

for(const loss of ['input','output'])test('Stock pre-accept closes once when the '+loss+' pipe disappears', {timeout:1000}, async()=>{
 const input=new PassThrough(),output=new PassThrough(),replies=[];
 output.on('data',raw=>replies.push(JSON.parse(raw)));
 const review={pairId:'btc-xmr',case32:'a'.repeat(64)},facts={synthetic:true};
 const serve=runInNewContext('('+servePrivateP8Stock.toString()+')',{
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
