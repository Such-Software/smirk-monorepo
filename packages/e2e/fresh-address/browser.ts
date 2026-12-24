/** Receive-only qualification. No payment, send wizard, signing or relay controls. */
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer } from 'node:https';
import { isDeepStrictEqual } from 'node:util';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, lstatSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium, type BrowserContext } from '@playwright/test';
import {
  capHasLegacyMergeV2, deriveLegacyBtcLtcKey, mnemonicToSeed, buildKeysList, computeSeedFingerprint, deriveAddresses, deriveAllKeys, isValidMnemonic,
  utxoAddressAt, xmrSubaddress, wowSubaddress, type BackendCapabilities,
} from '@smirk/core';
import { assertPrivateCapture } from '../capture-policy.mjs';
import { readWalletPhrase } from '../fixtures/B-send-receive-history-wallets';
import { fillImportPages } from '../fixtures/import-restore.mjs';
import { LoginGate, known, challenge, nostr, btc } from './login';
import { coins, requireAllocator } from './replay';

const api = 'https://127.0.0.1:19837/api/v1';
// Offscreen documents also make requests. A Playwright page route alone
// cannot see all of them. Own the actual URL compiled into the QA client.
const upstream = 'http://127.0.0.1:19838/api/v1';
const postReads = new Set(['/wallet/utxo/activity_multi','/wallet/utxo/balance_multi','/wallet/utxo/utxos_multi',
  '/wallet/utxo/balance','/wallet/utxo/utxos','/wallet/utxo/history_multi','/wallet/utxo/history',
  '/wallet/lws/balance','/wallet/lws/history','/wallet/lws/unspent_outs','/wallet/lws/receive_admission',
  '/wallet/receive/current','/wallet/restore/plan','/auth/check-restore']);
const getReads = new Set(['/auth/me','/wallet/heights','/capabilities','/prices','/wallet/restore/limits']);
const digest = (bytes: Buffer|string) => createHash('sha256').update(bytes).digest('hex');
class Refusal extends Error {}
function need(ok:unknown, reason:string): asserts ok { if(!ok) throw new Refusal(reason); }
function ownerFile(file:string) {
  const info=lstatSync(file);
  need(info.isFile() && info.uid===process.getuid?.() && !(info.mode & 0o077),'Private evidence file required');
  return JSON.parse(readFileSync(file,'utf8'));
}
async function read(path:string, body?:unknown) {
  const response=await fetch(upstream+path,{redirect:'error',signal:AbortSignal.timeout(15000),
    ...(body ? {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)} : {})});
  need(response.ok,'Loopback preflight read failed');
  return response.json();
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
let stage='configuration';
async function run() {
  assertPrivateCapture();
  const env=process.env;
  const mode=process.argv[2];
  need(process.argv.length===3 && (mode==='preflight'||mode==='issue'||mode==='restore'),'Choose preflight, issue or restore');
  need(!env.FOOTAGE && !env.NODE_DEBUG && !env.PLAYWRIGHT_DEBUG && !env.SSLKEYLOGFILE &&
    (!env.E2E_LIVE_MONEY||env.E2E_LIVE_MONEY==='0') &&
    (!env.BACKEND_URL||env.BACKEND_URL===api),'Refusing capture, debug, money or nonlocal settings');
  const role=env.E2E_FRESH_WALLET;
  need(role==='alice'||role==='bob'||role==='carol','Select one named test wallet');
  const scope=env.E2E_FRESH_SCOPE;
  const zip=env.E2E_LIVE_EXTENSION_ZIP, sha=env.E2E_LIVE_EXTENSION_SHA256;
  const dir=env.E2E_LIVE_RUN_DIR, file=env.E2E_LIVE_WALLET_FILE;
  need(scope&&zip&&sha&&dir&&file,'Missing QA ZIP, digest, scope, owner wallet file or run directory');
  const info=lstatSync(dir);
  need(info.isDirectory() && !(info.mode&0o077) && info.uid===process.getuid?.(),'Require a private run directory');
  const coin=coins.find(c=>c===env.E2E_FRESH_COIN);
  need(coin,'Choose exactly one supported coin');
  const marker=join(dir,'fresh-'+role+'-'+coin);
  const receipt=marker+'.issued';
  if(mode==='issue'){
    need(env.E2E_FRESH_ISSUE==='1','Reservation requires explicit issue opt-in');
    need(!existsSync(marker)&&!existsSync(receipt),'Prior issuance attempt exists. Reconcile it before continuing');
  } else need(!env.E2E_FRESH_ISSUE,'Clear reservation opt-in before read-only checks');
  const bytes=readFileSync(zip);
  need(/^[a-f0-9]{64}$/.test(sha)&&digest(bytes)===sha,'QA extension digest mismatch');
  let context:BrowserContext|undefined;
  let words:string[]=[];
  const {proxy,pin}=loopbackProxy();
  const tmp=mkdtempSync(join(resolve(dir),'fresh-profile-'));
  let browserOrigin='';
  try{
    stage='unpack verified extension';
    const bundle=join(tmp,'qa.zip'),ext=join(tmp,'extension');
    writeFileSync(bundle,bytes,{flag:'wx',mode:0o600});
    need(spawnSync('unzip',['-q',bundle,'-d',ext],{stdio:'ignore'}).status===0 &&
      existsSync(join(ext,'manifest.json'))&&existsSync(join(ext,'popup.html')),'Missing packaged extension');
    stage='allocator capability';
    const capabilities=await read('/capabilities') as BackendCapabilities;
    need(capabilities.canonical_api_url===api,'Wrong canonical QA address');
    const policy=requireAllocator(capabilities,coin,scope);
    stage='registered primary preflight';
    words=readWalletPhrase(file,'SMOKE_'+role.toUpperCase()+'_MNEMONIC');
    need(isValidMnemonic(words.join(' ')),'Wallet phrase validation failed');
    const fingerprint=computeSeedFingerprint(words.join(' '));
    const keys=deriveAllKeys(words.join(' '),'',3);
    const primary=deriveAddresses(keys)[coin];
    const identity={fingerprint,keys:buildKeysList({keys}).map(k=>({asset:k.asset,public_key:k.publicKey}))};
    const native=capabilities.features?.nostr_native_auth===true;
    let prior:string|undefined;
    if(mode!=='preflight' && capHasLegacyMergeV2(capabilities)){
      const seed=mnemonicToSeed(words.join(' '));
      try {
        const legacy=deriveLegacyBtcLtcKey(seed,0);
        try { prior=Buffer.from(legacy.publicKey).toString('hex'); }
        finally {legacy.privateKey.fill(0);}
      }finally{seed.fill(0);}
    }
    const gate=new LoginGate(api,native,identity,Buffer.from(keys.nostr.publicKey).toString('hex'),prior);
    need(known(await read('/auth/check-restore',identity)),'Primary absent or keys unmatched. No login attempted');
    if(mode==='preflight')return;
    const derive=(index:number)=>coin==='btc'||coin==='ltc'
      ? utxoAddressAt(coin,keys[coin].accountXpub!,0,index)
      : (coin==='xmr'?xmrSubaddress:wowSubaddress)(keys[coin].publicSpendKey,keys[coin].privateViewKey,0,index);
    const grantTag=(index:number)=>digest(JSON.stringify([scope,coin,primary,index,derive(index)]));
    let index=0;
    if(mode==='restore'){
      const saved=ownerFile(receipt);
      index=saved.index;
      need(Number.isSafeInteger(index)&&index>0&&index<=policy.max&&saved.tag===grantTag(index),'Unmatched private issuance receipt');
    }
    stage='isolated browser';
    let issuerArmed=false,attempts=0,denied=false;
    let fundedLeaf=false;
    const transactions=new Set<string>();
    proxy.on('request',async(req,res)=>{
      const reject=()=>{res.writeHead(403);res.end();};
      try{
        if(!browserOrigin||req.headers.host!==new URL(api).host||
           (req.headers.origin && req.headers.origin!==browserOrigin)||
           !req.url?.startsWith('/api/v1/'))return reject();
        const url=new URL(req.url,api);
        const path=url.pathname.slice('/api/v1'.length);
        if(url.origin!==new URL(api).origin||!url.pathname.startsWith('/api/v1/'))return reject();
        if(/broadcast|submit|sign|publish|send_tx|relay_tx/i.test(path))denied=true;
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
        const allocate=path==='/wallet/receive/allocate';
        if(req.method==='POST'){
          if(path==='/auth/check-restore')need(isDeepStrictEqual(body,identity),'Identity mismatch');
          else if(login){
            await gate.begin(path,body,()=>read('/auth/check-restore',identity));
          }else if(allocate){
            need(gate.authenticated&&issuerArmed&&mode==='issue'&&++attempts===1&&body.asset===coin&&body.address===primary
              &&body.allocation_scope===scope,'Unapproved reservation');
            issuerArmed=false;
            writeFileSync(marker,'reservation attempted\n',{mode:0o600,flag:'wx'});
          }else if(path==='/wallet/lws/register'){
            if(!gate.authenticated||body.restore_mode!=='resume')return reject();
          }else if(!postReads.has(path))return reject();
        }else if(req.method==='GET'&&path===challenge)gate.beginChallenge();
        else if(req.method!=='GET'||!getReads.has(path))return reject();
        const result=await fetch(upstream+path+url.search,{
          redirect:'error',method:req.method,signal:AbortSignal.timeout(45000),
          headers:{'content-type':'application/json',...(req.headers.authorization?{authorization:req.headers.authorization}:{})},
          ...(req.method==='POST'?{body:raw}:{}),
        });
        const data=await result.json();
        if(path==='/auth/check-restore'){
          gate.restored(result.ok?data:null);
        }else if(path===challenge){
          gate.acceptChallenge(result.ok?data:null);
        }else if(login){
          gate.finish(path,result.status,data);
        }else if(allocate){
          const grant=data;
          need(result.ok&&grant.version===2&&grant.allocation_scope===scope&&grant.asset===coin
            &&grant.max_index===policy.max&&Number.isSafeInteger(grant.index)&&grant.index>0&&grant.index<=policy.max,'Invalid grant');
          index=grant.index;
        }else if(path==='/capabilities'){
          need(data.canonical_api_url===api,'Canonical QA address changed');
          requireAllocator(data,coin,scope);
          need((data.features?.nostr_native_auth===true)===native,'Authentication capability changed');
        }else if(mode==='restore'&&result.ok&&body.asset===coin&&data.asset===coin){
          if(path==='/wallet/utxo/activity_multi'){
            const address=derive(index);
            if(body.addresses.includes(address)&&data.addresses?.some((r:any)=>r.address===address&&r.used===true&&Number.isSafeInteger(r.confirmed)&&r.confirmed>0))fundedLeaf=true;
          }
          if(path==='/wallet/utxo/history_multi'||path==='/wallet/lws/history'){
            const address=derive(index);
            for(const tx of data.transactions){
              const txid=tx.hash??tx.txid;
              if(typeof txid!=='string'||!/^[a-f0-9]{64}$/.test(txid)||!Number.isSafeInteger(tx.height)||tx.height<=0)continue;
              if(path==='/wallet/utxo/history_multi'){
                if(body.addresses.includes(address)&&tx.address===address)transactions.add(txid);
              }else if(body.address===primary&&tx.subaddr_index?.major===0&&tx.subaddr_index?.minor===index&&
                (tx.mempool??tx.is_pending)===false&&/^[1-9]\d*$/.test(tx.total_received)){
                transactions.add(txid);
                fundedLeaf=true;
              }
            }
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
    stage='loopback server selection';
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
    stage='existing wallet import';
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
    stage='existing account authentication and scan resume';
    const password=randomUUID()+randomUUID();
    await el('onboarding-password-input').fill(password);
    await el('onboarding-password-confirm-input').fill(password);
    await el('onboarding-set-password-submit').click();
    await el('onboarding-setup-finish-btn').or(el('home-action-receive')).first().waitFor({timeout:90000});
    if(await el('onboarding-setup-finish-btn').isVisible())await el('onboarding-setup-finish-btn').click();
    await el('home-action-receive').waitFor();
    need(gate.authenticated&&!denied,'Unverified account or blocked action');
    if(mode==='issue'){
      stage='single reservation and grant verification';
      await el('home-action-receive').click();
      await el('receive-asset-'+coin).click();
      await el('receive-new-address-btn').waitFor();
      const before=await el('receive-address').textContent();
      need(!!before,'Missing starting address');
      issuerArmed=true;
      await el('receive-new-address-btn').click();
      // The screen can briefly remount while the wallet catches up.
      // Wait for the actual allocation and the matching derived address.
      const end=Date.now()+120_000;
      while(!denied && !index && Date.now()<end) await page.waitForTimeout(250);
      need(!denied&&attempts===1&&index>0,'Missing verified allocation');
      await page.waitForFunction(expected=>document.querySelector('[data-testid=receive-address]')?.textContent===expected,derive(index));
      await el('receive-new-address-btn').waitFor();
      need(!denied&&attempts===1&&index>0&&derive(index)!==primary&&derive(index)!==before&&await el('receive-address').textContent()===derive(index),'Unexpected issued address');
      writeFileSync(receipt,JSON.stringify({index,tag:grantTag(index)}),{mode:0o600,flag:'wx'});
    }else{
      stage='clean profile funded receipt discovery';
      await el('asset-row-'+coin).click();
      const rows=page.locator('[data-npub][aria-label="Copy transaction ID"]');
      await rows.first().waitFor({timeout:90000});
      const visible=await rows.evaluateAll(items=>items.filter(el=>el.getClientRects().length).map(el=>el.getAttribute('data-npub')));
      need(!denied&&attempts===0&&fundedLeaf&&visible.some(id=>id&&transactions.has(id)),
        'No confirmed funded receipt at issued index in Activity');
    }
  }finally{
    words.fill('');
    try{await context?.close();}finally{
      proxy.close();
      proxy.closeAllConnections();
      rmSync(tmp,{recursive:true,force:true});}
  }
}
run().then(()=>console.log('Receive-only '+process.argv[2]+' passed. No payment requested.')).catch(error=>{
  console.error('Receive-only check stopped during '+stage+'. '+(error instanceof Refusal?error.message:'Verify stage before retry.'));
  process.exitCode=1;
});
