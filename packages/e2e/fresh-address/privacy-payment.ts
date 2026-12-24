/** Dedicated two-leg operator lane. No default transport, CLI, retry or automatic second leg. */
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { assertPrivateCapture } from '../capture-policy.mjs';
import { toAtomic } from '../fixtures/live-send';
import { check } from '../single-leg/terms';
import type { Hooks } from './payment-browser';
import { api, wallet, withPrivacySession, type Session } from './privacy-browser';
import { digest, terms, select, verifyCredit, proposedLargest, exactMessage, type CoinOutput, type Asset, type Leg } from './privacy-proof';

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
export function authorizePrivacy(mode:Mode,asset:Asset,hooks:Hooks,env:NodeJS.ProcessEnv) {
  check(['check','fund','check-back','back','verify'].includes(mode)&&typeof hooks.read==='function','Choose a supported stage and provide QA reads');
  const pay=mode==='fund'||mode==='back';
  if(pay){
    check(env.E2E_LIVE==='1'&&env.E2E_LIVE_MONEY==='1'&&
      env.E2E_PRIVACY_PAYMENT===asset+'-'+mode+'-'+terms[asset][mode]&&typeof hooks.relay==='function'&&
      hooks.relay!==hooks.read,'Missing single-leg authorization');
  }else check(!hooks.relay&&!env.E2E_PRIVACY_PAYMENT&&(!env.E2E_LIVE_MONEY||env.E2E_LIVE_MONEY==='0'),'Read-only stage requires relay off');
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

async function review(session:Session,asset:Asset,leg:Leg,target:string,expected?:CoinOutput) {
  const {page}=session;
  const id=(name:string)=>page.getByTestId(name);
  await page.getByRole('button',{name:/^↗\s*Send$/}).click();
  check(await id('send-address-input').inputValue()==='','Nonempty draft');
  await id('send-address-input').fill(target);
  await id('send-address-continue').click();
  check(await id('send-amount-input').inputValue()==='','Nonempty amount');
  await id('send-amount-input').fill(terms[asset][leg]);
  await id('send-compose-continue').click({timeout:90000});
  await page.getByText(target,{exact:true}).first().waitFor();
  session.beginReview();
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
  const plan=select(asset,leg,target,await session.exactScan(),expected);
  check(message===exactMessage(plan),'Wrong fee approval');
  session.stable();
  return {plan,message};
}

export async function runPrivacyPayment(mode:Mode,hooks:Hooks){
  let stage='configuration';
  const say=(s:string)=>{stage=s;};
  try{
    assertPrivateCapture();
    const env=process.env,asset=env.E2E_FRESH_COIN;
    check(asset==='wow'||asset==='xmr','Choose WOW or XMR');
    const config=terms[asset],pay=authorizePrivacy(mode,asset,hooks,env);
    check(!env.FOOTAGE&&!env.NODE_DEBUG&&!env.PLAYWRIGHT_DEBUG&&!env.SSLKEYLOGFILE&&!env.E2E_FRESH_ISSUE&&!env.E2E_FRESH_PAYMENT&&
      (!env.BACKEND_URL||env.BACKEND_URL===api)&&env.E2E_FRESH_WALLET===config.recipient,'Private test context required');
    const dir=env.E2E_LIVE_RUN_DIR,file=env.E2E_LIVE_WALLET_FILE,scope=env.E2E_FRESH_SCOPE;
    const sha=env.E2E_LIVE_EXTENSION_SHA256,zip=env.E2E_LIVE_EXTENSION_ZIP;
    check(dir&&file&&scope&&sha&&zip,'Missing private inputs');
    const stat=lstatSync(dir);
    check(stat.isDirectory()&&stat.uid===process.getuid?.()&&!(stat.mode&0o077),'Private campaign required');
    const bytes=readFileSync(zip);
    check(digest(bytes)===sha,'Stock ZIP digest mismatch');
    const prefix=join(dir,'fresh-'+config.recipient+'-'+asset);
    const saved=privateRead(prefix+'.issued'),index=saved.index;
    check(Number.isSafeInteger(index)&&index>0&&index<200,'Unrecognized issued index');
    const alice=wallet(file,'alice',asset,index),other=wallet(file,config.recipient,asset,index);
    const base=prefix+'.privacy';
    const target=other.target,primary=alice.addresses[asset];
    check(saved.tag===digest(JSON.stringify([scope,asset,other.addresses[asset],index,target]))&&
      alice.identity.fingerprint!==other.identity.fingerprint&&primary!==target&&target!==other.addresses[asset],
      'Wrong private grant');
    const tag=(...items:unknown[])=>digest(JSON.stringify([api,sha,scope,saved.tag,asset,primary,config,...items]));
    const run=(actor:typeof alice,fn:(s:Session)=>Promise<void>,allow=false)=>withPrivacySession({
      coin:asset,actor,bytes,file,dir,scope,hooks:allow?hooks:{read:hooks.read},say
    },fn);
    const leg:Leg=mode==='check'||mode==='fund'?'fund':'back';
    const path=base+'.'+leg;
    const verify=mode==='verify';
    check(verify||(!existsSync(path+'.attempt')&&!existsSync(path+'.accepted')),'Attempt already recorded');
    const knownReceipt=async(s:Session,which:Leg,minor:number)=>{
      const saved=privateRead(base+'.'+which+'.accepted');
      const scan=await s.scan(),history=await s.history(verify?scan:undefined);
      const rows=scan.eligible.filter(o=>o.tx_hash&&o.subaddr_index?.major===0&&o.subaddr_index.minor===minor&&
        o.amount===String(toAtomic(asset,config[which]))&&tag(which,o.tx_hash,saved.fee,saved.wire,saved.spent)===saved.proof);
      const point=rows[0];
      check(rows.length===1&&point?.tx_hash&&/^[a-f0-9]{64}$/.test(point.tx_hash),'Missing confirmed issued output');
      check(history.some((t:any)=>t.hash===point.tx_hash&&t.height===point.height&&t.total_received===point.amount&&
        t.subaddr_index?.major===0&&t.subaddr_index?.minor===minor),'No matching confirmed history');
      await s.page.locator('[data-npub="'+point.tx_hash+'"][aria-label="Copy transaction ID"]').first().waitFor({timeout:90000});
      say('signed-wire inclusion and ten confirmations');
      verifyCredit(asset,point,saved.wire,await s.evidence(point.tx_hash));
      return point;
    };
    if(verify){
      let txid:string|undefined;
      await run(alice,async s=>{
        await enter(s,asset);
        say('confirmed return on Alice primary');
        txid=(await knownReceipt(s,'back',0)).tx_hash;
      });
      await run(other,async s=>{
        await enter(s,asset);
        say('confirmed exact input consumption');
        const scan=await s.scan(),history=await s.history(scan),receipt=privateRead(path+'.accepted');
        const spent=history.filter((t:any)=>t.hash===txid&&t.mempool===false&&t.height>0).flatMap((t:any)=>t.spent_outputs);
        check(spent.filter((o:any)=>o.subaddr_index?.major===0&&o.subaddr_index?.minor===index&&
          tag('spent',o.key_image,o.tx_pub_key,o.out_index)===receipt.spent).length===1&&
          !scan.eligible.some(o=>o.subaddr_index?.major===0&&o.subaddr_index.minor===index),'Missing exact sender debit');
      });
      return;
    }
    if(leg==='fund'){
      await run(other,async s=>{
        await enter(s,asset);
        say('recipient coverage, lock state and history');
        const scan=await s.scan(),history=await s.history();
        check(!history.some((t:any)=>t.subaddr_index?.major===0&&t.subaddr_index.minor===index)&&
          !scan.source.outputs.some(o=>o.subaddr_index?.major===0&&o.subaddr_index.minor===index),'Issued address already used');
        say('recipient already has an equal or larger eligible output');
        check(proposedLargest(asset,scan.eligible),'Unique largest input required');
      });
    }
    const sender=leg==='fund'?alice:other,destination=leg==='fund'?target:primary;
    await run(sender,async s=>{
      await enter(s,asset);
      say('confirmed funding outpoint after clean restore');
      const funded=leg==='back'?await knownReceipt(s,'fund',index):undefined;
      say('stock send and exact fee review');
      const {plan,message}=await review(s,asset,leg,destination,funded);
      const approval=tag(leg,plan.input,plan.address,plan.fee,plan.amount);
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
      const spent=tag('spent',plan.input.image,plan.input.tx_pub_key,plan.input.index);
      record(path+'.accepted',{fee:receipt.fee,wire:receipt.wireDigest,spent,
        proof:tag(leg,receipt.txid,receipt.fee,receipt.wireDigest,spent)});
    },pay);
  }catch{throw Error('Private payment stopped during '+stage+'. Reconcile any attempted leg before continuing.');}
}
