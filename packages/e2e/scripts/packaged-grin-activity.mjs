// node --import tsx scripts/packaged-grin-activity.mjs /path/to/unpacked-chrome
// An installed release reads encrypted synthetic exchanges. No upstream network or funds.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { WalletKeystore, InMemoryStorage, generateMnemonicPhrase } from '@smirk/core';
import { grinSessionOriginalDigest, grinSessionSignedDigest, grinSessionDigest } from '../../core/dist/payments/grin-session.js';
import { assertPrivateCapture, failureSite } from '../capture-policy.mjs';
import { privacyBrowserArgs, startPrivacyProxy } from '../fixtures/startup-privacy-proxy.ts';

assertPrivateCapture();
assert.equal(process.argv.length, 3, 'Provide one unpacked Chrome package');
const extension = resolve(process.argv[2]);
const base = 'https://127.0.0.1:18443/api/v1';
const bytes = () => randomBytes(32).toString('hex');

const storage = new InMemoryStorage(), owner = new WalletKeystore(storage);
const password = bytes(), wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password });
const codec = await owner.captureGrinSessionCodec(wallet);
const [first, second, signed, unknown, historical, missing] = Array.from({ length: 6 }, () => randomUUID());
const amount = 2500000000, fee = 23000000;
function seal(id, phase) {
  const original = { slateJson: JSON.stringify({ id, sta:'S1', amt:String(amount), fee:String(fee) }),
    contextJson: JSON.stringify({ test:bytes() }), armored:'Public test slate ' + id,
    inputsJson: JSON.stringify([{ path:[0,0,1,0], amount:amount+fee, commitment_hex:'08'+bytes() }]), ownOutputJson:'null',
    counterparty:{ channel:'manual', backendUrl:base, apiStyle:'flat' } };
  const record = { schema:1, namespace:codec.namespace, slateId:id, genesis:bytes(), revision:0, role:'initiator', flow:'send',
    phase, exposed:true, original, originalDigest:grinSessionOriginalDigest(original) };
  if (phase==='signed' || phase==='submission_unknown') {
    const slateJson=JSON.stringify({id,sta:'S2'}), response={slateJson,digest:grinSessionDigest(slateJson)};
    const retained={txJson:'{"synthetic":true}',txBytesHex:'0102',responseDigest:response.digest,
      slateJson:JSON.stringify({id,sta:'S3'}),kernelExcessHex:'08'+bytes()};
    Object.assign(record,{revision:2,response,signed:{...retained,digest:grinSessionSignedDigest(retained)}});
    if (phase==='submission_unknown') Object.assign(record,{revision:3,submission:{attemptId:bytes(),backendUrl:base,apiStyle:'flat'}});
  }
  const envelope=codec.seal(record);
  return {...envelope,ciphertext:Array.from(envelope.ciphertext)};
}
const seals = [seal(first,'awaiting_response'), seal(second,'awaiting_response'), seal(signed,'signed'), seal(unknown,'submission_unknown'), seal(historical,'legacy_preserved')];
const profile = await mkdtemp(join(tmpdir(),'smirk-disposable-grin-activity-'));
const proxy=await startPrivacyProxy(); let context,stage='launch',broadcastAttempts=0;
try {
  context=await chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',ignoreDefaultArgs:['--disable-extensions'],args:privacyBrowserArgs(proxy,extension)});
  context.setDefaultTimeout(14000);
  await context.route(/^https?:/,route=>{
    const {origin,pathname}=new URL(route.request().url()); if(origin!==new URL(base).origin)return route.abort();
    if (/broadcast|\/grin\/relay\/|\/tx\/submit/.test(pathname)) {broadcastAttempts++;return route.abort();}
    const json=pathname.endsWith('/capabilities')?{contract_version:1,features:{},chains:{grin:{enabled:true,network:'mainnet'}}}
      :pathname.endsWith('/wallet/grin/scan')?{outputs:[],total_balance:0,last_pmmr_index:1,scanned_height:5000,blockchain_height:5000}
      :pathname.endsWith('/wallet/heights')?{grin:5000}:{data:[]};
    return route.fulfill({json,headers:{'access-control-allow-origin':'*'}});
  });
  await context.routeWebSocket(/.*/,socket=>socket.close());
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  stage='seed fresh encrypted synthetic profile';
  await worker.evaluate(async ({key,token,base,rows,entries})=>{
    await chrome.storage.local.set({smirk_keystore_v1:key,smirk_backend_v1:{url:base,apiStyle:'flat',chosenAt:1},
      ['grin_tx_journal_v1:'+key.fingerprint]:{entries}});
    await chrome.storage.session.set({smirk_bootstrap_cache_v1:{fingerprint:key.fingerprint,backendUrl:base,accessToken:token,
      bootstrap:{userId:'offline-test'},cachedAt:Date.now(),expiresAtMs:Date.now()+600000}});
    await new Promise((resolve,reject)=>{
      const open=indexedDB.open('smirk-grin-exchanges-v1',1);open.onupgradeneeded=()=>open.result.createObjectStore('records');
      open.onerror=()=>reject(Error('Synthetic DB unavailable'));open.onsuccess=()=>{
        const db=open.result,tx=db.transaction('records','readwrite');tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(Error('Synthetic DB write failed'));
        for(const row of rows)tx.objectStore('records').put({...row,ciphertext:new Uint8Array(row.ciphertext)},[row.namespace,row.slateId]);
      };
    });
  },{key:await storage.get('smirk_keystore_v1'),token:bytes(),base,rows:seals,entries:Object.fromEntries([first,second,signed,unknown,historical,missing].map((id,i)=>[id,
    {slateId:id,amountNanogrin:amount,fee,createdAt:Date.now()-1000*i,direction:'send',status:'pending'}]))});
  const page=await context.newPage();await page.goto('chrome-extension://'+new URL(worker.url()).host+'/popup.html?ctx=tab');
  stage='unlock';await page.getByTestId('lockscreen-password-input').fill(password);await page.getByTestId('lockscreen-unlock-btn').click();
  await page.getByTestId('asset-row-grin').click();
  async function details(id) {
    const row=page.locator('[data-npub="'+id+'"]').locator('xpath=ancestor::button[1]');
    await row.getByText(/2[.]5 GRIN/).click();
    await expect(page.getByTestId('tx-detail-sheet')).toContainText(id);
    await page.getByTestId('tx-detail-grin-send').click();
  }
  stage='second equal-amount slate';await details(second);
  await expect(page.getByTestId('grin-response')).toBeVisible();
  await expect(page.getByText('Public test slate '+second,{exact:true})).toHaveCount(1);
  await expect(page.getByText('Public test slate '+first,{exact:true})).toHaveCount(0);
  stage='cancel second only';await page.getByRole('button',{name:'Cancel send',exact:true}).click();
  await expect(page.locator('[data-npub="'+second+'"]').locator('xpath=ancestor::button[1]')).toContainText('cancelled');
  await expect(page.locator('[data-npub="'+first+'"]').locator('xpath=ancestor::button[1]')).toContainText('pending');
  if (process.env.GRIN_ACTIVITY_RECEIPT_PNG) {
    const cancelled=page.locator('[data-npub="'+second+'"]').locator('xpath=ancestor::button[1]');
    const frame=await cancelled.screenshot({animations:'disabled', mask:[cancelled.locator('[data-npub]')], maskColor:'#292929'});
    await writeFile(process.env.GRIN_ACTIVITY_RECEIPT_PNG,frame,{flag:'wx',mode:0o600});
  }
  stage='first remains resumable';await details(first);await expect(page.getByTestId('grin-response')).toBeVisible();
  await expect(page.getByText('Public test slate '+first,{exact:true})).toHaveCount(1);
  await page.getByTestId('send-wizard-header-back').click();
  stage='signed is retained';await details(signed);await expect(page.getByTestId('grin-status')).toBeVisible();
  await expect(page.getByTestId('grin-status')).toContainText('signed and ready to submit');
  await expect(page.getByTestId('grin-retry')).toHaveText('Submit signed transaction');await expect(page.getByRole('button',{name:'Cancel send',exact:true})).toHaveCount(0);
  await page.getByTestId('send-wizard-header-back').click();
  stage='uncertain prior submission';await details(unknown);await expect(page.getByTestId('grin-status')).toContainText('Submission is unknown');
  await expect(page.getByTestId('grin-retry')).toHaveText('Retry exact transaction');await expect(page.getByRole('button',{name:'Cancel send',exact:true})).toHaveCount(0);
  await page.getByTestId('send-wizard-header-back').click();
  stage='historical and unavailable';await details(historical);await expect(page.getByTestId('tx-detail-sheet')).toContainText('historical exchange');
  await page.getByTestId('tx-detail-close').click();await details(missing);await expect(page.getByTestId('tx-detail-sheet')).toContainText('could not open a saved exchange');
  assert.equal(broadcastAttempts,0);console.log('PASS installed Grin Activity: two equal amounts, exact selected slate, scoped cancellation, first resumable, signed and uncertain distinguished, historical and missing explained, zero broadcasts.');
} catch(error){throw new Error('Fundless installed Grin Activity check failed at '+stage+' ('+failureSite(error)+').');}
finally{await owner.lock();try{await context?.close();}finally{await proxy.close();await rm(profile,{recursive:true,force:true});}}
