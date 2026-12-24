/** Offline MV3 test. No wallet, imported profile, Smirk host or funds. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {BROADCAST_PATH,BroadcastMonitor} from '../fixtures/live-send.js';
import {api} from './guards.js';
import {existingImport,forward,fromPopup,installTipNetwork,routine,tipBrowserArgs} from './network.js';

test('ordinary API traffic excludes every broadcast, messaging and tip mutation',()=>{
  assert.equal(routine('POST',api+'/wallet/lws/register'),true);
  assert.equal(routine('GET',api+'/tips/social/sent'),true);
  assert.equal(routine('GET','https://other.invalid/api/v1/capabilities'),false);
  for(const path of ['wallet/lws/submit_tx','wallet/lws/submit','wallet/grin/broadcast',
    'wallet/eth/broadcast','wallet/utxo/broadcast','wallet/broadcast','tips/social',
    'tips/social/id/claim','wallet/grin/relay/create','wallet/lws/register/../submit'])
    assert.equal(routine('POST',api+'/'+path),false);
});

test('only the chosen popup can submit. Chromium offscreen and worker fetches cannot bypass the gate',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'tip-network-'));
  let posts=0;
  const server=createServer((req,res)=>{
    if(req.method==='POST') posts++;
    res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true}');
  });
  try{
    await new Promise<void>((resolve,reject)=>{server.on('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const addr=server.address();
    assert(addr && typeof addr!=='string');
    const url='http://127.0.0.1:'+addr.port+'/api/v1/wallet/lws/submit_tx';
    writeFileSync(join(tmp,'manifest.json'),JSON.stringify({
      name:'local-test',version:'0.0.1',manifest_version:3,host_permissions:['http://127.0.0.1/*'],
      background:{service_worker:'worker.js'},permissions:['offscreen'],
    }));
    writeFileSync(join(tmp,'worker.js'),"chrome.runtime.onMessage.addListener(msg=>{self.verdict=msg;})");
    writeFileSync(join(tmp,'page.html'),'<html><body></body></html>');
    writeFileSync(join(tmp,'off.html'),'<script src="off.js"></script>');
    writeFileSync(join(tmp,'off.js'),"fetch("+JSON.stringify(url)+",{method:'POST',body:'mock'}).then(()=>chrome.runtime.sendMessage('sent'),()=>chrome.runtime.sendMessage('denied'));");
    const context=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',
      args:['--disable-extensions-except='+tmp,'--load-extension='+tmp,...tipBrowserArgs]});
    try{
      await installTipNetwork(context);
      const blocked=await BroadcastMonitor.attach(context,'block');
      const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10_000});
      const page=await context.newPage();
      await page.goto('chrome-extension://'+new URL(worker.url()).host+'/page.html');
      const send=async (target:string)=>fetch(target,{method:'POST',body:'mock'}).then(r=>r.ok,()=>false);
      assert.equal(await page.evaluate(send,url),false);
      assert.equal(blocked.blockedCount(),1);
      await context.route(BROADCAST_PATH,async route=>{
        if(route.request().url()!==url || !fromPopup(route.request(),page)) return route.abort('blockedbyclient');
        return forward(route);
      });
      assert.equal(await page.evaluate(send,url),true);
      assert.equal(await worker.evaluate(send,url),false);
      await worker.evaluate("chrome.offscreen.createDocument({url:'off.html',reasons:['WORKERS'],justification:'local test'})");
      for(let i=0;i<100 && !await worker.evaluate('self.verdict');i++) await new Promise(r=>setTimeout(r,100));
      assert.equal(await worker.evaluate('self.verdict'),'denied');
      assert.equal(posts,1);
    }finally{await context.close();}
  }finally{
    server.close();
    rmSync(tmp,{recursive:true,force:true});
  }
});

test('native sign-in is restricted to an existing account and matching keys',async()=>{
  const body={seed_fingerprint:'fixture',keys:Array(5).fill({}),onboarding_intent:'import'};
  const ok=async()=>({exists:true,keys_valid:true});
  assert.equal(await existingImport(body,ok),true);
  assert.equal(await existingImport({...body,onboarding_intent:'create'},ok),false);
  assert.equal(await existingImport(body,async()=>({exists:false,keys_valid:true})),false);
  assert.equal(await existingImport(body,async()=>({exists:true,keys_valid:false})),false);
});
