// Run after building the workspace packages and candidate wallet WASM.
// Pass --before-headers to drop the socket before Chromium receives a reply.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
const root = process.env.SMIRK_CHECKPOINT_SOURCE ?? fileURLToPath(new URL('../../../', import.meta.url));
const dir = await mkdtemp(join(await realpath(tmpdir()),'smirk-synthetic-wow-checkpoint-'));
const dropBeforeHeaders = process.argv.includes('--before-headers');
const require=createRequire(join(root,'package.json'));
const {build}=require('esbuild');
const {chromium}=require('playwright');
const entry = fileURLToPath(new URL('../fixtures/wow-signed-checkpoint.ts', import.meta.url));
const wallet=await readFile(join(root,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm'));
const aliases=Object.fromEntries(['native-first-leader-platform','native-ordinary-leader-platform','ready-backup-file-platform']
  .map(name=>['@smirk/internal/'+name,join(root,'packages/extension/src/popup',name==='ready-backup-file-platform'?'native-ready-backup-file-platform.ts':name+'.ts')]));
const bundle=(await build({stdin:{contents:await readFile(entry,'utf8'),loader:'ts',resolveDir:join(root,'packages/e2e/fixtures')},bundle:true,write:false,platform:'browser',
  format:'esm',alias:aliases,external:['@smirk/internal/protocol-owner-wasm']})).outputFiles[0].text;
const stats = {};
let fixtures, tab, observed, wire;

const response=(res,json)=>{res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(json));};
const server=createServer(async(req,res)=>{
  if(req.url==='/entry.js'){res.setHeader('Content-Type','text/javascript');return res.end(bundle);}
  if(req.url==='/wallet.wasm'){res.setHeader('Content-Type','application/wasm');return res.end(wallet);}
  if(req.method==='POST'){
    let body='';for await(const chunk of req)body+=chunk;
    const json=JSON.parse(body);
    if(req.url==='/fixtures'){fixtures=json;return response(res,{});}
    const asset=json.asset??json.coin??(req.url?.includes('wow')?'wow':'xmr');
    const state=stats[asset]??={source:0,decoys:0,posts:0};
    if(req.url.endsWith('/unspent_outs')){state.source++;return response(res,{...fixtures.source[asset],per_byte_fee:1});}
    if(req.url.endsWith('/random_outs')){const outputs=fixtures.decoys[state.decoys++%3];return response(res,{outputs,amount_outs:[{outputs}]});}
    if(req.url.endsWith('/submit_tx')){
      assert.match(json.tx_hex,/^[a-f0-9]{1000,}$/);
      state.posts++;
      if (wire !== undefined) assert.ok(json.tx_hex === wire, 'The transport repeated a different transaction.');
      wire = json.tx_hex;
      observed = await tab.evaluate(w => window.probe.inspect(w), wire);
      if (dropBeforeHeaders) return res.destroy();
      res.writeHead(200, {'Content-Type':'application/json', 'Content-Length':128});
      res.write('{'); setTimeout(() => res.destroy(),20); return;
    }
    res.statusCode=404;return response(res,{error:'Unserved fixture path'});
  }
  res.setHeader('Content-Type','text/html');
  res.end(`<script>
    const listeners = new Set();
    const area = {
      async get(keys) {
        const names = typeof keys === 'string' ? [keys] : keys ?? Object.keys(localStorage);
        return Object.fromEntries(names.flatMap(name => {
          const saved = localStorage.getItem(name);
          return saved === null ? [] : [[name, JSON.parse(saved)]];
        }));
      },
      async set(items) {
        const changes = {};
        for(const [key,value] of Object.entries(items)) {
          changes[key]={newValue:value};
          localStorage.setItem(key,JSON.stringify(value));
        }
        for(const listener of listeners) listener(changes,'local');
      },
      async remove(keys) { for(const key of typeof keys==='string'?[keys]:keys) localStorage.removeItem(key); },
    };
    window.chrome = {storage:{local:area,session:area,onChanged:{addListener(fn){listeners.add(fn)},removeListener(fn){listeners.delete(fn)}}}};
  </script><script type="module" src="/entry.js"></script>`);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url='http://127.0.0.1:'+server.address().port;
let context;
try {
 context=await chromium.launchPersistentContext(dir,{headless:true,args:['--disable-background-networking','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=127.0.0.1']});
 const password = randomBytes(24).toString('hex');
 tab=await context.newPage();
 await tab.goto(url); await tab.waitForFunction(()=>!!window.probe);
 await tab.evaluate(password=>window.probe.prepare(password),password);
 await tab.evaluate(()=>{window.pending=window.probe.send('wow');});
 const dialog=tab.getByRole('dialog'); await dialog.waitFor();
 await tab.keyboard.press('Tab'); await tab.keyboard.press('Enter');
 const result = await tab.evaluate(()=>window.pending);
 assert.deepEqual(observed,{phase:'Signed',wireMatches:true,attempts:['intent']});
 assert.equal(result.ok,false);
 assert.equal(result.submissionUnknown,true);
 assert.equal(await tab.evaluate(()=>window.probe.submitFetches()),1);
 const received = stats.wow.posts;
 if (dropBeforeHeaders) assert.ok(received >= 1);
 else assert.equal(received,1);
 const after = await tab.evaluate(w=>window.probe.inspect(w),wire);
 assert.deepEqual(after,{phase:'Signed',wireMatches:true,attempts:['unknown']});
 await context.close();
 context=await chromium.launchPersistentContext(dir,{headless:true,args:['--disable-background-networking','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=127.0.0.1']});
 tab=await context.newPage();
 await tab.goto(url); await tab.waitForFunction(()=>!!window.probe);
 const recovered = await tab.evaluate(([w,p])=>window.probe.inspect(w,p),[wire,password]);
 assert.deepEqual(recovered,after);
 assert.equal(stats.wow.posts,received);
 assert.equal(await tab.evaluate(()=>window.probe.submitFetches()),0);
 console.log(JSON.stringify({ok:true,dropBeforeHeaders,submitFetches:1,loopbackRequests:received,
   exactSignedWireBeforeReply:true,retainedUnknownAfterRestart:true,restartFetches:0}));
}finally{
 await context?.close();
 server.closeAllConnections();server.close();
 await rm(dir,{recursive:true,force:true});
}
