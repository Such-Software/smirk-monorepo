/** Dedicated two-leg operator lane. No default transport, CLI, retry or automatic second leg. */
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { utxoAddressAt } from '@smirk/core';
import { assertPrivateCapture } from '../capture-policy.mjs';
import { fromAtomic } from '../fixtures/live-send';
import { check } from '../single-leg/terms';
import { api, digest, wallet, withFreshSession, type Hooks, type Session } from './payment-browser';
import { campaignTerms, approvedFee, chooseInput, inventory, terms, type Asset, type Leg, type Output, type Review } from './payment-terms';

export type Mode='check'|'fund'|'check-back'|'back'|'verify';
function privateRead(path:string){
  const stat=lstatSync(path);
  check(stat.isFile()&&stat.uid===process.getuid?.()&&!(stat.mode&0o077),'Private receipt required');
  return JSON.parse(readFileSync(path,'utf8'));
}
function record(path:string,data:object){
  const fd=openSync(path,'wx',0o600);
  try{writeFileSync(fd,JSON.stringify(data));fsyncSync(fd);}finally{closeSync(fd);}
}
export function authorize(mode:Mode,asset:Asset,hooks:Hooks,env:NodeJS.ProcessEnv) {
  check(['check','fund','check-back','back','verify'].includes(mode)&&typeof hooks.read==='function','Choose a supported stage and provide QA reads');
  const pay=mode==='fund'||mode==='back';
  if(pay){
    check(env.E2E_LIVE==='1'&&env.E2E_LIVE_MONEY==='1'&&
      env.E2E_FRESH_PAYMENT===asset+'-'+mode+'-'+terms[asset][mode]&&typeof hooks.relay==='function'&&
      hooks.relay!==hooks.read,'Missing single-leg authorization');
  }else check(!hooks.relay&&!env.E2E_FRESH_PAYMENT&&(!env.E2E_LIVE_MONEY||env.E2E_LIVE_MONEY==='0'),'Read-only stage requires relay off');
  return pay;
}

async function enter(session:Session,asset:Asset){
  const {page}=session;
  const refresh=page.getByRole('button',{name:'Refresh balances',exact:true});
  await refresh.click({timeout:90000});
  await page.waitForFunction(()=>document.querySelector('[data-testid=balance-freshness-cue]')?.getAttribute('data-freshness')==='fresh'
    && !document.querySelector('button[aria-label="Refresh balances"]:disabled'),undefined,{timeout:90000});
  check(await page.getByTestId('wallet-review').count()===0,'Review pending activity');
  await page.getByTestId('asset-row-'+asset).click();
  const amount=page.getByTestId('asset-detail-balance');
  await amount.waitFor();
  check(!/last known|unavailable|unknown|scanning/i.test(await amount.locator('..').innerText()),'Balance unavailable');
  session.stable();
}

async function review(session:Session,asset:Asset,leg:Leg,target:string,xpub:string,prior:number,expected?:Output) {
  const {page}=session;
  const id=(name:string)=>page.getByTestId(name);
  await page.getByRole('button',{name:/^↗\s*Send$/}).click();
  check(await id('send-address-input').inputValue()==='','Nonempty draft');
  await id('send-address-input').fill(target);
  await id('send-address-continue').click();
  check(await id('send-amount-input').inputValue()==='','Nonempty amount');
  await id('send-amount-input').fill(fromAtomic(asset,BigInt(terms[asset][leg])));
  await id('send-fee-tier-normal').click({timeout:60000});
  await id('send-compose-continue').click({timeout:90000});
  await page.getByText(target,{exact:true}).first().waitFor();
  session.outputs.clear();
  await id('send-review-submit').click();
  const dialog=id('action-dialog'),password=id('operation-password');
  await dialog.or(password).first().waitFor({timeout:90000});
  if(await password.isVisible()){
    check(await page.locator('form[role=dialog] p').first().textContent()==='Send '+asset.toUpperCase()+' to '+target,
      'Unexpected password purpose');
    await password.fill(session.password);
    await id('operation-password-confirm').click();
    await password.waitFor({state:'detached'});
  }
  await dialog.waitFor({timeout:90000});
  check(await dialog.locator('#action-dialog-title').textContent()==='Review payment fee'&&
    await id('action-dialog-continue').textContent()==='Send payment','Unexpected confirmation');
  const message=await dialog.locator('#action-dialog-message').textContent();
  check(message,'Missing final approval');
  const fee=approvedFee(asset,leg,target,message);
  const scan=inventory(asset,xpub,session.activity);
  check([...scan.owned].every(addr=>session.outputs.has(addr)),'Missing output batch');
  const input=chooseInput(asset,leg,fee,scan,[...session.outputs.values()].flat(),prior,expected);
  session.stable();
  const plan:Review={asset,leg,target,owner:input.address,input,change:scan.change,fee};
  return {plan,message,balance:scan.balance};
}

export async function runFreshPayment(mode:Mode,hooks:Hooks){
  let stage='configuration';
  const say=(s:string)=>{stage=s;};
  try{
    assertPrivateCapture();
    const env=process.env,asset=env.E2E_FRESH_COIN;
    check(asset==='btc'||asset==='ltc','Choose BTC or LTC');
    const pay=authorize(mode,asset,hooks,env);
    check(!env.FOOTAGE&&!env.NODE_DEBUG&&!env.PLAYWRIGHT_DEBUG&&!env.SSLKEYLOGFILE&&!env.E2E_FRESH_ISSUE&&
      (!env.BACKEND_URL||env.BACKEND_URL===api)&&env.E2E_FRESH_WALLET===terms[asset].recipient,'Private test context required');
    const dir=env.E2E_LIVE_RUN_DIR,file=env.E2E_LIVE_WALLET_FILE,scope=env.E2E_FRESH_SCOPE;
    const sha=env.E2E_LIVE_EXTENSION_SHA256,zip=env.E2E_LIVE_EXTENSION_ZIP;
    check(dir&&file&&scope&&sha&&zip,'Missing private inputs');
    const stat=lstatSync(dir);
    check(stat.isDirectory()&&stat.uid===process.getuid?.()&&!(stat.mode&0o077),'Private campaign required');
    const config=campaignTerms(asset,privateRead(join(dir,'baseline-'+asset+'.json')));
    const bytes=readFileSync(zip);
    check(digest(bytes)===sha,'Stock ZIP digest mismatch');
    const alice=wallet(file,'alice',asset),other=wallet(file,config.recipient,asset);
    const base=join(dir,'fresh-'+other.role+'-'+asset);
    const saved=privateRead(base+'.issued'),index=saved.index;
    check(Number.isSafeInteger(index)&&index>0&&index<1000&&alice.identity.fingerprint!==other.identity.fingerprint,
      'Wrong test identities or grant');
    const target=utxoAddressAt(asset,other.xpub,0,index),primary=alice.addresses[asset];
    check(saved.tag===digest(JSON.stringify([scope,asset,other.addresses[asset],index,target]))&&
      primary===utxoAddressAt(asset,alice.xpub,0,0)&&target!==primary,'Wrong private grant');
    const tag=(...items:unknown[])=>digest(JSON.stringify([api,sha,scope,saved.tag,asset,primary,config,...items]));
    const run=(actor:typeof alice,fn:(s:Session)=>Promise<void>,allow=false)=>withFreshSession({
      coin:asset,actor,bytes,file,dir,scope,hooks:allow?hooks:{read:hooks.read},say
    },fn);
    const leg:Leg=mode==='check'||mode==='fund'?'fund':'back';
    const path=base+'.'+leg;
    const verify=mode==='verify';
    check(verify||(!existsSync(path+'.attempt')&&!existsSync(path+'.accepted')),'Attempt already recorded');
    const knownReceipt=async(session:Session,address:string,which:Leg)=>{
      const receipt=privateRead(base+'.'+which+'.accepted');
      const utxos=await session.single(address);
      const matches=utxos.filter(u=>u.value===config[which]&&u.vout===0&&Number.isSafeInteger(u.height)&&
        /^[a-f0-9]{64}$/.test(u.txid)&&tag(which,u.txid,u.vout,u.value,address,receipt.fee)===receipt.proof);
      const point=matches[0];
      say('confirmed outpoint verification');
      check(matches.length===1&&point,'Absent or mismatched receipt');
      say('waiting for chain confirmation');
      check(point.height>0,'Still pending');
      say('matching confirmed activity row');
      await session.page.locator('[data-npub="'+point.txid+'"][aria-label="Copy transaction ID"]').first().waitFor({timeout:90000});
      check(session.history.get(address)?.has(point.txid),'Missing confirmed activity at recipient');
      return point;
    };
    if(verify){
      await run(alice,async s=>{
        await enter(s,asset);
        say('confirmed return on Alice Activity');
        await knownReceipt(s,primary,'back');
      });
      await run(other,async s=>{
        await enter(s,asset);
        say('confirmed input consumption and change');
        const scan=inventory(asset,other.xpub,s.activity),receipt=privateRead(path+'.accepted');
        check((await s.single(target)).length===0&&Number.isSafeInteger(receipt.fee)&&
          scan.balance===config.prior+config.fund-config.back-receipt.fee,'Unexpected recipient balance');
      });
      return;
    }
    if(leg==='fund'){
      await run(other,async s=>{
        await enter(s,asset);
        say('clean recipient activity and fresh leaf');
        const scan=inventory(asset,other.xpub,s.activity);
        check(scan.balance===config.prior&&scan.owned.has(target)&&s.activity.get(target)?.used===false&&
          (await s.single(target)).length===0,'Fresh leaf is absent or already used');
      });
    }
    const sender=leg==='fund'?alice:other,destination=leg==='fund'?target:primary;
    await run(sender,async s=>{
      await enter(s,asset);
      say('confirmed funding outpoint after clean restore');
      const funded=leg==='back'?await knownReceipt(s,target,'fund'):undefined;
      say('stock send and exact fee review');
      const {plan,message,balance}=await review(s,asset,leg,destination,sender.xpub,config.prior,funded);
      const approval=tag(leg,plan.input,plan.target,plan.change,plan.fee,balance);
      const reviewed=path+'.review';
      if(!pay){
        if(existsSync(reviewed))check(privateRead(reviewed).approval===approval,'Prior review changed');
        else record(reviewed,{approval});
        return;
      }
      say('independent review binding');
      check(privateRead(reviewed).approval===approval&&
        await s.page.locator('#action-dialog-message').textContent()===message,'Different payment plan');
      s.stable();
      say('irreversible payment attempt, reconcile before any further action');
      record(path+'.attempt',{approval});
      s.arm(plan);
      await s.page.getByTestId('action-dialog-continue').click();
      const done=s.page.getByTestId('send-done-txid');
      await done.waitFor({timeout:120000});
      const receipt=s.receipt();
      check(receipt&&(await done.textContent())?.trim()===receipt.txid,'Unverified UI result');
      s.stable();
      record(path+'.accepted',{fee:plan.fee,proof:tag(leg,receipt.txid,receipt.vout,receipt.value,receipt.address,plan.fee)});
    },pay);
  }catch{throw Error('Fresh payment stopped during '+stage+'. Reconcile any attempted leg before continuing.');}
}
