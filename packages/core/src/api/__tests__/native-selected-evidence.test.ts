import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiClient,type ApiResponse,type BoundedReadOptions} from '../client';
import {createWalletLwsMethods} from '../wallet-lws';
const h='11'.repeat(32);
class Source extends ApiClient {
 paths:string[]=[];reply:unknown;
 constructor(){super('https://source.invalid');this.setWalletApiStyle('namespaced');}
 override async request<T>(path:string):Promise<ApiResponse<T>>{this.paths.push(path);return {data:this.reply as T};}
}
const read:BoundedReadOptions={signal:new AbortController().signal,timeoutMs:100,maxResponseBytes:8*1024*1024,assertCurrent(){},trackTerminal(){}};
test('selected privacy evidence binds fixed route, explicit response asset and ring size before transport',async()=>{
 const client=new Source(),methods=createWalletLwsMethods(client);
 const body={schema_version:1,transaction:h,transaction_blob:'00',inclusion_height:1,output_indices:[0],tip_height:2,tip_hash:h,blocks:[],outputs:[],ring:[]};
 client.reply={...body,asset:'xmr'};
 assert.ok((await methods.getPrivacyEvidence('xmr',{transaction:h,ring_indices:Array.from({length:16},(_,i)=>i)},read)).data);
 assert.deepEqual(client.paths,['/wallet/lws/xmr_evidence']);
 assert.ok((await methods.getPrivacyEvidence('xmr',{transaction:h,ring_indices:Array.from({length:22},(_,i)=>i)},read)).error);assert.equal(client.paths.length,1);
 client.reply=body;assert.ok((await methods.getPrivacyEvidence('xmr',{transaction:h},read)).error);
 const legacy=methods.getWowEvidence;assert.ok((await legacy({transaction:h},read)).data);assert.equal(client.paths.at(-1),'/wallet/lws/wow_evidence');
 client.reply={...body,asset:'xmr'};assert.ok((await legacy({transaction:h},read)).error);
});
test('selected joint watch refuses unlabeled or cross-asset acknowledgement and preserves WOW alias',async()=>{
 const client=new Source(),methods=createWalletLwsMethods(client),request={preparation_digest:h,address:'A'.repeat(95),joint_view_key:h,restore_origin:1};
 const ack={preparation_digest:h,address:request.address,restore_origin:1,start_height:1,scanned_height:1,tip_height:2,tip_hash:h};
 client.reply={...ack,asset:'xmr'};assert.ok((await methods.registerPrivacySwapWatch('xmr',request,read)).data);assert.equal(client.paths.at(-1),'/wallet/lws/xmr_watch');
 client.reply=ack;assert.ok((await methods.registerPrivacySwapWatch('xmr',request,read)).error);
 const legacy=methods.registerWowSwapWatch;assert.ok((await legacy(request,read)).data);assert.equal(client.paths.at(-1),'/wallet/lws/wow_watch');
 const before=client.paths.length;assert.ok((await methods.registerPrivacySwapWatch('btc' as never,request,read)).error);assert.equal(client.paths.length,before);
});
