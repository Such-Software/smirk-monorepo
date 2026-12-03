import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';
import { installPrivateTransport, linkedTorRead } from '../private-transport';

test('paired prices and signed relay notes use the native Tor route and refuse on outage', async () => {
  const base = 'https://wallet.example/api/v1', relay = 'wss://relay.example/';
  const signal = new AbortController().signal;
  const requests: string[] = [];
  const sockets: string[] = [];
  const note = finalizeEvent({kind:1, content:'Verified note', tags:[], created_at:100},generateSecretKey());
  type Frame = {type:'open'} | {type:'text';data:string};
  let channel: {onmessage: (value:Frame)=>void} | undefined;
  let state = 'ready';
  async function invoke<T>(command:string, args?:Record<string, unknown>):Promise<T> {
    const cmd = command.split('|').at(-1);
    switch (cmd) {
      case 'status': case 'adopt': return {state} as T;
      case 'set_routes': return [] as T;
      case 'fetch': {
        const {url,headers,method} = args!.request as {url:string;headers:unknown[];method:string};
        assert.equal(method,'GET');
        assert.deepEqual(headers,[]);
        requests.push(url);
        const value = url.endsWith('/prices') ? {currency:'usd',prices:{BTC:1000.42}} : {messaging:{relay_url:relay},features:{nostr_relay:true}};
        return {status:200,headers:[],body:btoa(JSON.stringify(value))} as T;
      }
      case 'ws_open':
        sockets.push(args!.url as string);
        setTimeout(()=>channel!.onmessage({type:'open'}),1);
        return 7 as T;
      case 'ws_send': {
        const [,id] = JSON.parse((args!.message as {text:string}).text);
        queueMicrotask(() => {
          channel!.onmessage({type:'text',data:JSON.stringify(['EVENT',id,{...note,content:'forged note'}])});
          channel!.onmessage({type:'text',data:JSON.stringify(['EVENT',id,note])});
          channel!.onmessage({type:'text',data:JSON.stringify(['EOSE',id])});
        });
        return undefined as T;
      }
      case 'ws_close': case 'disable': return undefined as T;
      default: throw Error('Unexpected native command ' + cmd);
    }
  }
  await installPrivateTransport({getBaseUrl:()=>base,setTransport(){},subscribeBackendChanges:()=>()=>{}},
    {get:async()=>({mode:'adopt',port:9050}),set:async()=>{}},invoke,
    {channel:()=>{const eventChannel={onmessage: (_event:Frame)=>{}};channel=eventChannel;return eventChannel;}});
  assert.match(await linkedTorRead('readTorMarket',signal), /BTC \$1,000.42/);
  const feed = await linkedTorRead('readTorFeed',signal);
  assert.match(feed,/Verified note/);
  assert.doesNotMatch(feed,/forged note/);
  assert.deepEqual(requests,[base+'/prices',base+'/capabilities']);
  assert.deepEqual(sockets,[relay]);
  state='failed';
  await assert.rejects(linkedTorRead('readTorFeed',signal),/Tor is unavailable/);
  assert.equal(requests.length,2);
  assert.equal(sockets.length,1);
});
