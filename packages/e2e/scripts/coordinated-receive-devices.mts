import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import {
  createKeystore, deriveAddresses, deriveAllKeys, deriveBip84ReceiveXpub, generateMnemonicPhrase,
  utxoAddressAt, wowSubaddress, xmrSubaddress,
} from '@smirk/core';
import { assertPrivateCapture, failureSite } from '../capture-policy.mjs';

// Build the unpacked extension with VITE_SMIRK_BACKEND_URL=http://127.0.0.1:19742/api/v1.
// Run with node --import tsx packages/e2e/scripts/coordinated-receive-devices.mts.
assertPrivateCapture();
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
const ext = fileURLToPath(new URL('../../extension/dist', import.meta.url));
const assets = ['btc','ltc','xmr','wow'] as const;
type Asset = typeof assets[number];
const btcLtc = (asset: Asset): asset is 'btc' | 'ltc' => asset === 'btc' || asset === 'ltc';
const phrase = generateMnemonicPhrase();
const password = randomUUID()+randomUUID();
const key = await createKeystore(phrase, password);
const keys = deriveAllKeys(phrase, '', 3);
const primary = deriveAddresses(keys);
const address = (asset: Asset, index: number) => {
 if (index === 0) return primary[asset];
 if (btcLtc(asset)) return utxoAddressAt(asset, keys[asset].accountXpub!, 0, index);
 const derive = asset === 'xmr' ? xmrSubaddress : wowSubaddress;
 return derive(keys[asset].publicSpendKey, keys[asset].privateViewKey, 0, index);
};
const allocations = new Map<Asset, Map<string, { index: number; floor: number }>>(assets.map(asset=>[asset,new Map()]));
const postIds = new Map<Asset, string[]>(assets.map(asset=>[asset,[]]));
const used = new Map<string, number>();
const usedHigh = new Map<Asset, number>();
let allocatorScope = randomUUID();
let loseNextBtc = false, refuseNextBtc = false, fixtureFault = false;
const requests = new Map<string,number>();
const http = createServer(async (req,res) => {
 const path = new URL(req.url!,'http://127.0.0.1').pathname;
 const old = path.startsWith('/old/');
 const route = path.replace(/^(\/old)?\/api\/v1/,'');
 requests.set(route,(requests.get(route)??0)+1);
 const chunks = [];
 for await (const chunk of req) chunks.push(chunk);
 const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
 const asset = body.asset as Asset;
 const send = (value: unknown, status=200) => {
  res.writeHead(status, {'Content-Type':'application/json','Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'});
  res.end(JSON.stringify(value));
 };
 try {
  const receive = Object.fromEntries(assets.map(asset=>[asset,{
    ...(btcLtc(asset)?{activity_multi:true,max_addresses:32}:{version:1,max_minor:199}),
    ...(old?{}:{allocation_version:1,allocation_scope:allocatorScope,allocation_max_index:btcLtc(asset)?999:199}),
  }]));
  if (route==='/capabilities') return send({
    contract_version:2,instance_name:old?'Legacy fixture':'Coordinated fixture',
    chains:{...Object.fromEntries(assets.map(asset=>[asset,{enabled:true,network:'mainnet'}])),grin:{enabled:false,network:null}},
    features:{prices:true},restore:{policy:'existing-only',max_depth_days:null},receive,
  });
  if (route==='/auth/check-restore') return send({ exists:true, keys_valid:true, user_id:'fixture-wallet', xmr_start_height:1, wow_start_height:1 });
  if (route==='/auth/extension') return send({ access_token:randomUUID(),refresh_token:randomUUID(), expires_in:3600,user:{id:'fixture-wallet'},is_new:false });
  if (route==='/auth/me') return send({ id:'fixture-wallet',username:'fixture' });
  if (route==='/prices') return send({ prices:{BTC:100000,LTC:100,XMR:100,WOW:10} });
  if (route==='/wallet/receive/allocate') {
    assert.equal(old,false);
    assert.equal(typeof req.headers.authorization,'string');
    assert.ok(assets.includes(asset));
    assert.equal(body.address,primary[asset]);
    if (btcLtc(asset)) {
      assert.equal(body.receive_xpub,deriveBip84ReceiveXpub(keys[asset].accountXpub!));
      assert.ok(!Object.hasOwn(body,'account_xpub'));
    }
    else assert.equal(typeof body.view_key,'string');
    assert.ok(Number.isSafeInteger(body.local_floor) && body.local_floor>=0);
    assert.equal(body.allocation_scope,allocatorScope);
    assert.match(body.request_id,/^[0-9a-f-]{36}$/);
    postIds.get(asset)!.push(body.request_id);
    const ledger=allocations.get(asset)!;
    const max=btcLtc(asset)?999:199;
    let reservation=ledger.get(body.request_id);
    if (reservation) assert.equal(reservation.floor,body.local_floor);
    else {
      const high=usedHigh.get(asset)??-1;
      const candidate=Math.max(high,body.local_floor,...[...ledger.values()].map(value=>value.index))+1;
      if (asset==='btc'&&refuseNextBtc || candidate>(btcLtc(asset)?Math.min(max,high+20):max)){
        refuseNextBtc=false;
        return send({error:'Exhausted',code:'RECEIVE_RANGE_EXHAUSTED'},409);
      }
      reservation={index:candidate,floor:body.local_floor};
      ledger.set(body.request_id,reservation);
    }
    if (asset==='btc'&&loseNextBtc) { loseNextBtc=false; return send({error:'The allocator reply was lost'},504); }
    return send({asset,version:2,index:reservation.index,max_index:max,allocation_scope:allocatorScope});
  }
  if (route==='/wallet/utxo/activity_multi'){
    const addresses = body.addresses as string[];
    assert.ok(addresses.length<=32);
    return send({asset,addresses:addresses.map(address=>({address,used:used.has(address),confirmed:used.get(address)??0,unconfirmed:0}))});
  }
  if (route==='/wallet/utxo/balance_multi'||route==='/wallet/utxo/balance') {
    const addrs = (body.addresses??[body.address]) as string[];
    const sum=addrs.reduce((acc,address)=>acc+(used.get(address)??0),0);
    return send({asset,address:body.address,confirmed:sum,unconfirmed:0,total:sum});
  }
  if (route.includes('/wallet/lws/') && route.endsWith('/balance')) return send({
    start_height:1,scanned_height:103,scanned_block_height:103,blockchain_height:103,
    total_received:'0',total_sent:'0',locked_funds:'0',spent_outputs:[],
  });
  if (route.includes('register')) return send({success:true,status:'success'});
  return send({error:'Unavailable in local fixture'},404);
 } catch {
  fixtureFault=true;
  return send({error:'Invalid fixture request'},500);
 }
});
await new Promise<void>((resolve,reject)=>http.listen(19742,'127.0.0.1',resolve).once('error',reject));
const roots: string[]=[];
type Device = { context: BrowserContext; page: Page; profile: string };
const live: Device[]=[];
async function launch(profile?: string, recover = false): Promise<Device> {
 const fresh = profile === undefined;
 if (fresh) { profile=await mkdtemp(join(tmpdir(),'smirk-coordinated-fixture-')); roots.push(profile); }
 const context=await chromium.launchPersistentContext(profile!, {
   channel:'chromium',headless:true,args:['--disable-extensions-except='+ext,'--load-extension='+ext,
    '--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
 });
 const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker',{timeout:15000});
 if (fresh && !recover) await worker.evaluate(key=>chrome.storage.local.set({smirk_keystore_v1:key}),key);
 const page=context.pages()[0]??await context.newPage();
 await page.goto(new URL('/popup.html',worker.url()).href);
 const dev={context,page,profile:profile!};
 live.push(dev);
 if (recover) {
  await page.getByTestId('onboarding-import-btn').click({ timeout: 15000 });
  await page.getByTestId('onboarding-import-warning-continue').click();
  for (const [i, word] of phrase.split(' ').entries()) await page.getByTestId('onboarding-import-word-' + i).fill(word);
  await page.getByTestId('onboarding-import-continue').click();
  for (const asset of ['xmr','wow']) await page.getByTestId('restore-mode-' + asset).selectOption('resume');
  await page.getByTestId('import-restore-continue').click();
  await page.getByTestId('onboarding-password-input').fill(password);
  await page.getByTestId('onboarding-password-confirm-input').fill(password);
  await page.getByTestId('onboarding-set-password-submit').click();
  await page.getByTestId('onboarding-setup-finish-btn').click({ timeout: 5000 }).catch(() => undefined);
 } else {
  const unlock=page.getByTestId('lockscreen-unlock-btn');
  await expect(unlock).toBeVisible({timeout:15000});
  await page.getByRole('textbox',{name:'Password'}).fill(password);
  await unlock.click();
 }
 await home(dev);
 return dev;
}
async function home({page}: Device) {
 await page.getByRole('tab',{name:/Home/}).click({timeout:15000});
 await expect(page.getByTestId('home-action-receive')).toBeVisible({timeout:15000});
}
async function receive(dev:Device,asset:Asset) {
 await home(dev);
 const {page}=dev;
 await page.getByTestId('home-action-receive').click();
 await page.getByTestId('receive-asset-'+asset).click();
 const display=page.getByTestId('receive-address');
 await expect(display).toBeVisible({timeout:15000});
 return display;
}
const issue=({page}:Device)=>page.getByTestId('receive-new-address-btn');
try {
 let [left,right]=await Promise.all([launch(),launch()]);
 for(const asset of assets){
   const [a,b]=await Promise.all([receive(left,asset),receive(right,asset)]);
   await expect(a).toHaveText(address(asset,0)); await expect(b).toHaveText(address(asset,0));
   assert.equal(allocations.get(asset)!.size,0);
   await Promise.all([issue(left).click(),issue(right).click()]);
   await expect.poll(()=>allocations.get(asset)!.size).toBe(2);
   await expect(a).not.toHaveText(address(asset,0));
   await expect(b).not.toHaveText(address(asset,0));
   const issued=new Set([await a.innerText(),await b.innerText()]);
   assert.deepEqual(issued,new Set([address(asset,1),address(asset,2)]));
   console.log(asset.toUpperCase(),'two clean profiles issued different never-funded addresses');
 }
 const prior=await (await receive(left,'btc')).innerText();
 loseNextBtc=true;
 await issue(left).click();
 await expect(left.page.getByTestId('receive-new-address-error')).toContainText(/not confirmed/);
 await expect(left.page.getByTestId('receive-address')).toHaveText(prior);
 const retryId=postIds.get('btc')!.at(-1);
 const profile=left.profile;
 await left.context.close();
 left=await launch(profile);
 await receive(left,'btc');
 const originalScope=allocatorScope;
 allocatorScope=randomUUID();
 await issue(left).click();
 await expect(left.page.getByTestId('receive-new-address-error')).toContainText(/another allocator/);
 assert.equal(allocations.get('btc')!.size,3);
 allocatorScope=originalScope;
 await issue(left).click();
 await expect(left.page.getByTestId('receive-address')).toHaveText(address('btc',3));
 assert.equal(postIds.get('btc')!.at(-1),retryId);
 assert.equal(allocations.get('btc')!.size,3);
 console.log('BTC lost committed reply replayed with the same request ID after browser restart');
 refuseNextBtc=true;
 await issue(left).click();
 await expect(left.page.getByTestId('receive-new-address-error')).toContainText(/restore range/);
 await expect(left.page.getByTestId('receive-address')).toHaveText(address('btc',3));
 console.log('BTC gap refusal kept the current address and created no new reservation');
 for(const asset of ['btc','ltc'] as const){
   used.set(address(asset,19),0);
   used.set(address(asset,39),12345);
   usedHigh.set(asset,39);
 }
 const restored=await launch(undefined, true);
 for(const asset of ['btc','ltc'] as const){
   await home(restored);
   await expect(restored.page.getByTestId('asset-row-' + asset + '-balance')).toHaveText(asset === 'btc' ? '0.00012345' : '0.0001');
   await receive(restored,asset);
   await issue(restored).click();
   await expect(restored.page.getByTestId('receive-address')).toHaveText(address(asset,40));
   console.log(asset.toUpperCase(),'clean profile discovered funded leaf 39 beyond a spent leaf and safely issued leaf 40');
 }
 for(const asset of ['xmr','wow'] as const) {
   const before=allocations.get(asset)!.size;
   await receive(restored,asset);
   await issue(restored).click();
   await expect(restored.page.getByTestId('receive-address')).toHaveText(address(asset,before+1));
   assert.equal(allocations.get(asset)!.size,before+1);
   console.log(asset.toUpperCase(),'seed restore resumed the scanner and issued the next unused subaddress');
 }
 const priorDisplayed=new Map<Asset,string>();
 for(const asset of assets) priorDisplayed.set(asset,await(await receive(right,asset)).innerText());
 await right.page.getByTestId('nav-tab-settings').click();
 await right.page.getByTestId('settings-backend-nav').click();
 await right.page.getByTestId('backend-url-input').fill('http://127.0.0.1:19742/old/api/v1');
 await right.page.getByTestId('backend-connect-btn').click();
 await right.page.getByTestId('backend-use-btn').click();
 for(const asset of assets){
   await expect(await receive(right,asset)).toHaveText(priorDisplayed.get(asset)!);
   await expect(issue(right)).toHaveCount(0);
   await expect(right.page.getByTestId('receive-allocator-notice')).toContainText(/coordinates/);
 }
 assert.equal(fixtureFault,false);
 console.log('All four assets retained the current address and disabled issuance on a backend without the allocator');
} catch(e) {
 console.log('fixture route counts:', [...requests.entries()].map(([name,count])=>name+'='+count).join(' '),'fixture request valid:',!fixtureFault);
 console.error('Coordinated receive qualification failed:', e instanceof Error ? e.name : 'unknown', failureSite(e) ?? 'unknown location');
 process.exitCode = 1;
} finally {
 for(const {context} of live) await context.close().catch(()=>{});
 await new Promise<void>(resolve=>http.close(()=>resolve()));
 for(const profile of roots) await rm(profile,{recursive:true,force:true});
}
