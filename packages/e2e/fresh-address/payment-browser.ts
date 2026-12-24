import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer } from 'node:https';
import { isDeepStrictEqual } from 'node:util';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import {
  capHasLegacyMergeV2, deriveLegacyBtcLtcKey, mnemonicToSeed, buildKeysList, computeSeedFingerprint, deriveAddresses, deriveAllKeys, isValidMnemonic,
  type BackendCapabilities,
} from '@smirk/core';

import { readWalletPhrase } from '../fixtures/B-send-receive-history-wallets';
import { fillImportPages } from '../fixtures/import-restore.mjs';
import { LoginGate, known, challenge, nostr, btc } from './login';
import { requireAllocator } from './replay';

export const api = 'https://127.0.0.1:19837/api/v1';
// Offscreen documents also make requests. A Playwright page route alone
// cannot see all of them. Own the actual URL compiled into the QA client.
const upstream = 'http://127.0.0.1:19838/api/v1';
const postReads = new Set(['/wallet/utxo/fee','/wallet/utxo/activity_multi','/wallet/utxo/balance_multi','/wallet/utxo/utxos_multi',
  '/wallet/utxo/balance','/wallet/utxo/utxos','/wallet/utxo/history_multi','/wallet/utxo/history',
  '/wallet/lws/balance','/wallet/lws/history','/wallet/lws/unspent_outs','/wallet/lws/receive_admission',
  '/wallet/receive/current','/wallet/restore/plan','/auth/check-restore']);
const getReads = new Set(['/auth/me','/wallet/heights','/capabilities','/prices','/wallet/restore/limits']);
export const digest = (bytes: Buffer|string) => createHash('sha256').update(bytes).digest('hex');
import { check as need } from '../single-leg/terms';
import { verifiedReply, proveWire, type Review, type Output, type Activity, type Asset } from './payment-terms';

export type Hook=(url:string,init:RequestInit)=>Promise<Response>;
export type Hooks={read:Hook; relay?:Hook};
export type Session={
  page:Page; password:string;
  activity:Map<string,Activity>;
  history:Map<string,Set<string>>;
  outputs:Map<string,Output[]>;
  stable:()=>void;
  single:(address:string)=>Promise<Output[]>;
  arm:(r:Review)=>void;
  receipt:()=>ReturnType<typeof proveWire>|undefined;
};
type Role='alice'|'bob'|'carol';
export function wallet(file:string,role:Role,asset:Asset){
  const words=readWalletPhrase(file,'SMOKE_'+role.toUpperCase()+'_MNEMONIC');
  try {
    need(isValidMnemonic(words.join(' ')),'Invalid test profile');
    const keys=deriveAllKeys(words.join(' '),'',3);
    const xpub=keys[asset].accountXpub;
    need(typeof xpub==='string'&&xpub.startsWith('xpub'),'Missing public account');
    const seed=mnemonicToSeed(words.join(' '));
    try {
      const old=deriveLegacyBtcLtcKey(seed,0);
      try {
        return {role,xpub,addresses:deriveAddresses(keys),identity:{fingerprint:computeSeedFingerprint(words.join(' ')),
          keys:buildKeysList({keys}).map(k=>({asset:k.asset,public_key:k.publicKey}))},
          pub:Buffer.from(keys.nostr.publicKey).toString('hex'),legacy:Buffer.from(old.publicKey).toString('hex')};
      }finally{old.privateKey.fill(0);}
    }finally{
      seed.fill(0);
      for(const group of Object.values(keys))for(const value of Object.values(group))if(value instanceof Uint8Array)value.fill(0);
    }
  }finally{words.fill('');}
}

// One ephemeral localhost leaf per invocation. No trust-store changes,
// TLS bypass for other keys, private key files, or public DNS overrides.
function loopbackProxy() {
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const key=Buffer.from(privateKey.export({type:'pkcs8',format:'pem'}));
  try {
    const cert=spawnSync('openssl',['req','-config','/dev/null','-x509','-new','-key','/dev/stdin',
      '-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1'],
      {input:key,timeout:10000,env:{PATH:process.env.PATH}});
    need(cert.status===0,'Unable to create ephemeral localhost certificate');
    const pin=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('base64');
    return {proxy:createServer({key,cert:cert.stdout}),pin};
  } finally { key.fill(0); }
}

export async function withFreshSession(options:{
  coin:Asset; actor:ReturnType<typeof wallet>; dir:string; file:string; scope:string;
  bytes:Buffer; hooks:Hooks; say:(stage:string)=>void;
}, use:(session:Session)=>Promise<void>){
  const {coin,actor,dir,file,scope,bytes,hooks,say}=options;
  const env=process.env, identity=actor.identity;
  const read=async(path:string,body?:unknown,authorization?:string)=>{
    const response=await hooks.read(upstream+path,{method:body?'POST':'GET',redirect:'error',
      headers:{'content-type':'application/json',...(authorization?{authorization}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    need(response.ok,'Host read failed');
    return response.json();
  };
  const verifyCaps=(caps:BackendCapabilities)=>{
    need(caps.canonical_api_url===api&&caps.features?.nostr_native_auth!==true,'Private BTC-auth QA only');
    requireAllocator(caps,coin,scope);
  };
  say('private server and existing account');
  const capabilities=await read('/capabilities') as BackendCapabilities;
  verifyCaps(capabilities);
  need(known(await read('/auth/check-restore',identity)),'Missing account');
  const gate=new LoginGate(api,false,identity,actor.pub,capHasLegacyMergeV2(capabilities)?actor.legacy:undefined);
  const activity=new Map<string,Activity>(), outputs=new Map<string,Output[]>(), history=new Map<string,Set<string>>();
  let review:Review|undefined, submitted=false,denied=false,authorization='';
  let accepted:ReturnType<typeof proveWire>|undefined;
  const stable=()=>need(gate.authenticated&&!denied&&authorization,'Unverified payment session');
  const single=async(address:string)=>{
    stable();
    const data=await read('/wallet/utxo/utxos_multi',{asset:coin,addresses:[address]},authorization);
    need(data.asset===coin&&Array.isArray(data.utxos)&&data.utxos.every((o:Output)=>o.address===address),'Missing output evidence');
    return data.utxos as Output[];
  };
  let context:BrowserContext|undefined;
  let words:string[]=[];
  const {proxy,pin}=loopbackProxy();
  const tmp=mkdtempSync(join(resolve(dir),'fresh-profile-'));
  let browserOrigin='';
  try{
    say('unpack stock extension');
    const bundle=join(tmp,'qa.zip'),ext=join(tmp,'extension');
    writeFileSync(bundle,bytes,{flag:'wx',mode:0o600});
    need(spawnSync('unzip',['-q',bundle,'-d',ext],{stdio:'ignore'}).status===0 &&
      existsSync(join(ext,'manifest.json'))&&existsSync(join(ext,'popup.html')),'Missing packaged extension');
    const wordsName='SMOKE_'+actor.role.toUpperCase()+'_MNEMONIC';
    words=readWalletPhrase(file,wordsName);
    need(computeSeedFingerprint(words.join(' '))===identity.fingerprint,'Test account changed');
    proxy.on('request',async(req,res)=>{
      const reject=()=>{res.writeHead(403);res.end();};
      try{
        if(!browserOrigin||req.headers.host!==new URL(api).host||
           (req.headers.origin && req.headers.origin!==browserOrigin)||
           !req.url?.startsWith('/api/v1/'))return reject();
        const url=new URL(req.url,api);
        const path=url.pathname.slice('/api/v1'.length);
        if(url.origin!==new URL(api).origin||!url.pathname.startsWith('/api/v1/'))return reject();
        const payment=path==='/wallet/utxo/broadcast';
        if(!payment&&/broadcast|submit|sign|publish|send_tx|relay_tx/i.test(path))denied=true;
        if(denied)return reject();
        const chunks:Buffer[]=[];
        let size=0;
        for await(const chunk of req){
          size+=chunk.length;
          need(size<=256*1024,'Oversized input');
          chunks.push(chunk);
        }
        const raw=Buffer.concat(chunks).toString();
        const body=req.method==='POST'?JSON.parse(raw):{};
        const login=path===btc||path===nostr;
        if((login||path===challenge)&&url.search)return reject();

        let verified:ReturnType<typeof proveWire>|undefined;
        if(payment){
          stable();
          need(review&&hooks.relay&&!submitted&&req.method==='POST'&&!url.search&&
            req.headers.authorization===authorization,'No payment consent');
          submitted=true;
          const expected=review;
          review=undefined;
          verified=proveWire(expected,body);
          const rows=await single(expected.input.address);
          need(rows.filter(u=>isDeepStrictEqual(u,expected.input)).length===1,'Input changed before broadcast');
          verifyCaps(await read('/capabilities') as BackendCapabilities);
          stable();
        }else if(req.method==='POST'){
          if(path==='/auth/check-restore')need(isDeepStrictEqual(body,identity),'Identity mismatch');
          else if(login)await gate.begin(path,body,()=>read('/auth/check-restore',identity));
          else if(path==='/wallet/lws/register'){
            if(!gate.authenticated||body.restore_mode!=='resume'||(body.asset!=='xmr'&&body.asset!=='wow')||
              actor.addresses[body.asset as 'xmr'|'wow']!==body.address)return reject();
          }else if(!postReads.has(path))return reject();
        }else if(req.method!=='GET'||!getReads.has(path))return reject();
        const execute=payment?hooks.relay!:hooks.read;
        const result=await execute(upstream+path+url.search,{
          redirect:'error',method:req.method,signal:AbortSignal.timeout(45000),
          headers:{'content-type':'application/json',...(req.headers.authorization?{authorization:req.headers.authorization}:{})},
          ...(req.method==='POST'?{body:payment?JSON.stringify(body):raw}:{}),
        });
        const data=await result.json();
        if(path==='/auth/check-restore')gate.restored(result.ok?data:null);
        else if(login){
          gate.finish(path,result.status,data);
          need(typeof data.access_token==='string'&&data.access_token,'Missing authentication');
          authorization='Bearer '+data.access_token;
        }else if(path==='/capabilities')verifyCaps(data);
        else if(payment){
          need(verified&&verifiedReply(coin,verified.txid,result.status,data),'Uncertain submission');
          accepted=verified;
        }else if(body.asset===coin&&path.startsWith('/wallet/utxo/')&&path.endsWith('_multi')){
          need(result.ok&&data.asset===coin&&Array.isArray(body.addresses),'Incomplete chain evidence');
          if(path==='/wallet/utxo/activity_multi'){
            need(data.addresses.length===body.addresses.length,'Missing activity rows');
            for(const addr of body.addresses){
              const rows=data.addresses.filter((r:Activity)=>r.address===addr);
              need(rows.length===1,'Ambiguous wallet activity');
              activity.set(addr,rows[0]);
            }
          }else if(path==='/wallet/utxo/utxos_multi'){
            need(data.utxos.every((o:Output)=>body.addresses.includes(o.address)),'Foreign output');
            for(const addr of body.addresses)outputs.set(addr,data.utxos.filter((o:Output)=>o.address===addr));
          }else if(path==='/wallet/utxo/history_multi'){
            for(const addr of body.addresses)history.set(addr,new Set(data.transactions.filter(
              (t:any)=>t.address===addr&&Number.isSafeInteger(t.height)&&t.height>0).map((t:any)=>t.txid)));
          }
        }
        res.writeHead(result.status,{'Content-Type':'application/json','Access-Control-Allow-Origin':browserOrigin});
        res.end(JSON.stringify(data));
      }catch{denied=true;reject();}
    });
    await new Promise<void>((accept,reject)=>proxy.once('error',reject).listen(19837,'127.0.0.1',accept));
    context=await chromium.launchPersistentContext(join(tmp,'profile'),{
      headless:true,channel:'chromium',args:['--disable-extensions-except='+ext,'--load-extension='+ext,
        '--ignore-certificate-errors-spki-list='+pin,'--no-proxy-server',
        '--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
      env:Object.fromEntries(['PATH','HOME','TMPDIR','LANG'].map(name=>[name,env[name]??''])),
    });
    await context.route('**/*',route=>{
      const url=route.request().url();
      return url.startsWith(api+'/')||url.startsWith('chrome-extension://')?route.continue():route.abort();
    });
    const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker',{timeout:15000});
    browserOrigin='chrome-extension://'+new URL(worker.url()).host;
    const page=context.pages()[0]??await context.newPage();
    page.setDefaultTimeout(30000);
    const el=(id:string)=>page.getByTestId(id);
    say('loopback server selection');
    await page.goto(new URL('/popup.html',worker.url()).href);
    const server=el('onboarding-selected-server');
    await server.waitFor();
    if(!(await server.innerText()).includes(api)){
      await server.click();
      await el('onboarding-choose-backend').click();
      await el('backend-url-input').fill(api);
      await el('backend-connect-btn').click();
      await el('backend-use-btn').click();
    }
    await page.waitForFunction(expected=>document.querySelector('[data-testid=onboarding-selected-server]')?.textContent?.includes(expected),api);
    say('private stock restore');
    await el('onboarding-import-btn').click();
    await el('onboarding-import-warning-continue').click();
    await fillImportPages(page,words.length,i=>el('onboarding-import-word-'+i).fill(words[i]!));
    words.fill('');
    await el('onboarding-import-continue').click();
    await el('import-restore-step').waitFor();
    for(const asset of ['xmr','wow','grin'] as const){
      const modeSelect=el('restore-mode-'+asset);
      if(capabilities.chains[asset]?.enabled)await modeSelect.waitFor();
      // Grin is outside this qualification. Never launch its scanner or
      // relay, and never choose a new scan height on a disposable profile.
      if(await modeSelect.count())await modeSelect.selectOption(asset==='grin'?'skip':'resume');
    }
    await el('import-restore-continue').click();
    say('existing account authentication');
    const password=randomUUID()+randomUUID();
    await el('onboarding-password-input').fill(password);
    await el('onboarding-password-confirm-input').fill(password);
    await el('onboarding-set-password-submit').click();
    await el('onboarding-setup-finish-btn').or(el('home-action-receive')).first().waitFor({timeout:90000});
    if(await el('onboarding-setup-finish-btn').isVisible())await el('onboarding-setup-finish-btn').click();
    await el('home-action-receive').waitFor();
    stable();
    await use({page,password,activity,outputs,history,stable,single,
      arm(r){stable();need(!submitted&&!review&&hooks.relay&&r.asset===coin,'Attempt already armed');review=r;},
      receipt:()=>accepted});
    stable();
  }finally{
    words.fill('');
    try{await context?.close();}finally{
      proxy.close();
      proxy.closeAllConnections();
      rmSync(tmp,{recursive:true,force:true});}
  }
}
