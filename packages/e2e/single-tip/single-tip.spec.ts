/** No footage, link logging, clipboard, recipient messaging, duplicate taps or automatic retries. */
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspectPrivacyOrdinaryConflictWire } from '../../core/src/payments/wow-ordinary-conflict.js';
import { deriveAllKeys } from '../../core/src/hd.js';
import { wowAddress, xmrAddress } from '../../core/src/address.js';
import { test, expect, readWalletPhrase, type LiveWallet, type LiveLane } from '../fixtures/B-send-receive-history-wallets.js';
import { goHome, readCoinHeader, openDetail, closeDetail } from '../fixtures/B-send-receive-history-flows.js';
import { BROADCAST_PATH, fromAtomic, toAtomic } from '../fixtures/live-send.js';
import type {Request} from '@playwright/test';
import { cancelViaAlice, retainedDraft } from './cancel-draft.js';
import { forward, fromPopup } from './network.js';
import { api, draftAddress, hash, ready, refusalCategory, requireFact, reviewFacts, tipRelay, tips, uuid, type Coin, type Tip } from './guards.js';

type Funded = Tip & {zip:string; sender:string; receiver:string; txid:string; before:string; maximum:string};
const minutes = 60_000;
function record(lane:LiveLane, name:string, facts:object) {
  writeFileSync(join(lane.runDir,name),JSON.stringify(facts)+'\n',{flag:'wx',mode:0o600,flush:true});
}
function address(w:LiveWallet,coin:Coin) {
  const words = readWalletPhrase(process.env.E2E_LIVE_WALLET_FILE!, 'SMOKE_' + w.name.toUpperCase() + '_MNEMONIC');
  try {
    const keys = deriveAllKeys(words.join(' '),'',3);
    try {
      return (coin === 'wow' ? wowAddress : xmrAddress)(keys[coin].publicSpendKey,keys[coin].publicViewKey);
    } finally {
      for (const group of Object.values(keys)) for (const value of Object.values(group))
        if (value instanceof Uint8Array) value.fill(0);
    }
  } finally { words.fill(''); }
}
async function verifyWallet(w:LiveWallet,coin:Coin) {
  const primary = address(w,coin);
  await goHome(w);
  await w.page.getByTestId('home-action-receive').click();
  await w.page.getByTestId('receive-asset-'+coin).click();
  await w.page.getByTestId('receive-copy-btn').waitFor();
  requireFact(await w.page.getByTestId('receive-address').textContent() === primary,'Unexpected wallet or nonprimary address');
  return primary;
}

async function balance(w:LiveWallet,coin:Coin,initial:boolean,recovering=false) {
  const {page}=w;
  await page.bringToFront();
  await goHome(w);
  const refresh=page.getByRole('button',{name:'Refresh balances',exact:true});
  await refresh.click({timeout:90_000});
  await expect(refresh).toBeEnabled({timeout:90_000});
  await expect(page.getByTestId('balance-freshness-cue')).toHaveAttribute('data-freshness','fresh',{timeout:90_000});
  if(initial) {
    const review=page.getByTestId('wallet-review');
    if(recovering && await review.count()===1){
      // Reopening the funded sender after confirmation surfaces this tip
      // on Home. Any other activity still blocks recovery.
      requireFact(w.name==='alice' && coin==='xmr' &&
        await review.locator(':scope > *').count()===2 &&
        await review.locator(':scope > summary').count()===1 &&
        await review.locator(':scope > button[aria-label="1 public tip ready to share"]').count()===1 &&
        await review.locator('button').count()===1,'Review other activity before recovery');
    }else requireFact(await review.count()===0,'Review prior activity before tipping');
  }
  await page.getByTestId('asset-row-'+coin).click();
  const amount = page.getByTestId('asset-detail-balance');
  await amount.waitFor();
  requireFact(!/last known|unknown|unavailable|scanning/i.test(await amount.locator('..').innerText()),'Balance unavailable');
  const b=await readCoinHeader(w,coin);
  if(initial) requireFact(!b.pending && !b.locked,'Wait for a settled starting balance');
  return b;
}

async function waitState(tip:Tip, claimed:boolean) {
  const until=Date.now()+180*minutes;
  while(Date.now()<until) {
    const res=await fetch(api+'/tips/social/'+tip.id+'/public',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30_000)});
    requireFact(res.ok,'Cannot verify public state; preserve the original run');
    if(ready(tip,await res.json(),claimed)) return;
    await new Promise(resolve=>setTimeout(resolve,30_000));
  }
  throw Error('Tip still pending. Preserve the original profiles.');
}

async function feeReview(w:LiveWallet,coin:Coin,recipient:string,sweep:boolean) {
  const {page}=w;
  let decoys='';
  const failed=(req:Request)=>{
    if(req.url()===api+'/wallet/lws/random_outs') decoys=req.failure()?.errorText==='net::ERR_ABORTED' ?
      'decoy-request-aborted' : 'decoy-request-failed';
  };
  page.on('requestfailed',failed);
  try {
    return await checkReview(w,coin,recipient,sweep);
  } catch(error) {
    const panel=await page.getByTestId('tip-payment-review').isVisible().catch(()=>false);
    const message=await page.getByTestId(sweep?'paste-tip-error':'tip-error').textContent({timeout:500}).catch(()=>null);
    const category=decoys || (panel ? 'payment-review' : message ? refusalCategory(message) :
      error instanceof Error && error.name==='TimeoutError' ? 'review-timeout' : 'review-mismatch');
    w.log((sweep?'Claim':'Funding')+' stopped before fee approval ('+category+')');
    throw Error('Tip fee review stopped ('+category+')');
  } finally {page.off('requestfailed',failed);}
}

async function checkReview(w:LiveWallet,coin:Coin,recipient:string,sweep:boolean,reclaim=false) {
  const {page}=w;
  const modal=page.getByTestId('action-dialog'), password=page.getByTestId('operation-password');
  const refusal=page.getByTestId(sweep?'paste-tip-error':'tip-error').or(page.getByTestId('tip-payment-review'));
  await modal.or(password).or(refusal).first().waitFor({timeout:3*minutes});
  requireFact(!await refusal.isVisible(),'Payment refused before fee approval');
  if(await password.isVisible()){
    const description=await page.locator('form[role=dialog] p').first().textContent();
    requireFact(description === (reclaim ? 'Recover this tip into your wallet' : sweep ? 'Claim this tip into your wallet' : 'Send '+coin.toUpperCase()+' to '+recipient),
      'Unexpected password prompt');
    requireFact(await w.answerPasswordPrompt(),'Password prompt disappeared');
  }
  await modal.or(refusal).first().waitFor({timeout:3*minutes});
  requireFact(!await refusal.first().isVisible(),'Payment refused before fee approval');
  await expect(modal.locator('#action-dialog-title')).toHaveText('Review payment fee');
  const proceed=modal.getByTestId('action-dialog-continue');
  await expect(proceed).toHaveText('Send payment');
  const message=await modal.locator('#action-dialog-message').textContent();
  requireFact(message,'Missing payment review');
  const facts=reviewFacts(coin,recipient,message,sweep);
  return {...facts,async confirm(){
    requireFact(await modal.locator('#action-dialog-message').textContent()===message,'Review changed before consent');
    await proceed.click();
  }};
}

async function reconcile(w:LiveWallet,tip:Tip,txid:string,before:bigint,maximum:bigint,incoming=w.name==='carol') {
  const {coin}=tip, {quantum,amount,confirmations}=tips[coin];
  const gross=toAtomic(coin,amount);
  const until=Date.now()+180*minutes;
  while(Date.now()<until) {
    const b=await balance(w,coin,false);
    if(!b.pending && !b.locked) {
      const row=w.page.locator('[data-npub="'+txid+'"][aria-label="Copy transaction ID"]').first();
      if(await row.waitFor({timeout:15_000}).then(()=>true,()=>false)) {
        const detail=await openDetail(w,{txid});
        requireFact(detail,'History row unavailable');
        const f=detail.fields;
        await closeDetail(w);
        requireFact(f['Transaction ID']===txid && f.Direction===(incoming?'Received':'Sent'),'Transaction mismatch');
        const depth=Number(/^(\d+) confirmations? \(block #[1-9]\d*\)$/.exec(f.Status??'')?.[1]??0);
        if(depth>=confirmations){
          const units=(field:string) => {
            const text=f[field], value=text?.split(' ')[0];
            requireFact(value && text===value+' '+coin.toUpperCase(),'Missing transaction amount or fee');
            return toAtomic(coin,value);
          };
          const shown=units('Amount');
          const fee=incoming?gross-shown:units('Network fee');
          requireFact(fee>0n && fee<=maximum,'Actual cost exceeds confirmed maximum');
          const delta=incoming?gross-fee:gross+fee;
          requireFact(incoming || (f['Sent to']===tip.address && (shown===gross || shown===delta)),'Unexpected funding debit');
          const observed=incoming?b.confirmed-before:before-b.confirmed;
          if(observed===delta/quantum*quantum || observed===(delta+quantum-1n)/quantum*quantum) return fee;
        }
      }
    }
    await new Promise(resolve=>setTimeout(resolve,30_000));
  }
  throw Error('Balance or confirmation is unresolved. Preserve the original receipt.');
}

async function create(live:LiveLane,coin:Coin,sender:string,receiver:string,gate:ReturnType<typeof tipRelay>) {
  const alice=live.wallets.alice, {page}=alice;
  const before=await balance(alice,coin,true);
  const settings=tips[coin];
  requireFact(before.confirmed>=toAtomic(coin,settings.amount)+toAtomic(coin,settings.cap),'Insufficient confirmed balance');
  await goHome(alice);
  await page.getByTestId('home-action-tip').click();
  await page.getByTestId('tip-asset-dropdown').click();
  await page.getByTestId('tip-asset-option-'+coin).click();
  await expect(page.getByTestId('tip-asset-dropdown')).toContainText(coin.toUpperCase());
  await expect(page.getByTestId('tip-recipient-input')).toHaveValue('');
  await expect(page.getByTestId('tip-amount-input')).toHaveValue('');
  await page.getByTestId('tip-amount-input').fill(settings.amount);
  const submit=page.getByTestId('tip-submit-btn');
  await expect(submit).toHaveText('Create tip link');
  await expect(submit).toBeEnabled();
  if(process.env.E2E_TIP_MODE==='preflight'){
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    gate.verify(0);
    live.progress('Tip preflight passed. No draft created or fee requested.');
    return;
  }
  requireFact(live.moneyAllowed().ok && (process.env.E2E_TIP_MODE==='fund-claim'||process.env.E2E_TIP_MODE==='fund-interrupt'),'No funding permission');
  const zip=process.env.E2E_LIVE_EXTENSION_SHA256!;
  record(live,'tip-create.intent',{coin,amount:settings.amount,zip});
  let address='';
  await alice.context.route(api+'/tips/social', async route=>{
    const req=route.request();
    if(req.method()==='OPTIONS') return route.fallback();
    try {
      requireFact(!address && req.method()==='POST' && fromPopup(req,page),'Unexpected tip request');
      address=draftAddress(coin,req.postDataJSON());
      requireFact(address!==sender && address!==receiver,'Unexpected tip address');
    } catch { return route.abort('blockedbyclient'); }
    return forward(route);
  });
  const registration=page.waitForResponse(r=>r.url()===api+'/wallet/lws/register' && r.request().method()==='POST' &&
    !!address && r.request().postDataJSON()?.address===address && r.request().postDataJSON()?.asset===coin,
    {timeout:2*minutes}).catch(()=>null);
  const draft=page.waitForResponse(r=>r.url()===api+'/tips/social' && r.request().method()==='POST',{timeout:2*minutes}).catch(()=>null);
  await submit.click();
  const response=await draft;
  requireFact(response && response.ok() && address,'Draft registration failed');
  const {tip_id:id,status}=await response.json();
  requireFact(typeof id==='string' && uuid.test(id) && status==='draft','Invalid tip draft');
  record(live,'tip-draft.json',{id,address,coin});
  const ack=await registration;
  requireFact(ack?.ok() && (await ack.json()).ok===true,'The tip scanner did not confirm registration');
  const approval=await feeReview(alice,coin,address,false);
  live.progress('Scanner registration confirmed. Maximum funding fee '+fromAtomic(coin,approval.maximum)+' '+coin);
  await alice.context.route(api+'/tips/social/'+id+'/attach-funding',async route=>{
    const req=route.request();
    if(req.method()==='OPTIONS') return route.fallback();
    if(req.method()!=='POST' || !fromPopup(req,page)) return route.abort('blockedbyclient');
    return forward(route);
  });
  const attached=page.waitForResponse(r=>r.url()===api+'/tips/social/'+id+'/attach-funding' && r.request().method()==='POST' && r.ok(),
    {timeout:5*minutes}).catch(()=>null);
  record(live,'tip-funding.intent',{id,coin,maximum:String(approval.maximum)});
  gate.arm('alice');
  await approval.confirm();
  await page.getByTestId('tip-success-heading').waitFor({timeout:5*minutes});
  const attachment=await attached;
  requireFact(attachment && (await attachment.json()).tip_id===id,'Funding attachment unconfirmed');
  const txid=attachment.request().postDataJSON()?.funding_txid;
  requireFact(typeof txid==='string' && hash.test(txid),'Missing funding transaction');
  gate.verify(1);
  const funded:Funded={id,address,coin,txid,zip,sender:alice.profileId,receiver:live.wallets.carol.profileId,
    before:String(before.confirmed),maximum:String(approval.maximum)};
  record(live,'tip-funded.json',funded);
  live.progress('One tip funded. Waiting for the backend confirmation gate.');
  await page.getByTestId('tip-success-done-btn').click();
  return funded;
}

async function claim(live:LiveLane,tip:Funded,receiver:string,gate:ReturnType<typeof tipRelay>,resume:boolean){
  const {coin,id}=tip;
  const alice=live.wallets.alice, carol=live.wallets.carol;
  await waitState(tip,false);
  const before=await balance(carol,coin,true);
  await goHome(alice);
  await alice.page.getByTestId('nav-tab-settings').click();
  await alice.page.getByTestId('settings-sent-tips-nav').click();
  const card=alice.page.getByTestId('sent-tip-card-'+id);
  await card.getByTestId('sent-tip-toggle').click({timeout:2*minutes});
  const copy=card.getByTestId('sent-tip-copy-link-btn');
  await copy.waitFor({timeout:2*minutes});
  const {page}=carol;
  await goHome(carol);
  await page.getByTestId('nav-tab-inbox').click();
  await page.getByTestId('inbox-tips-btn').click();
  await page.getByTestId('inbox-paste-tip-link-btn').click();
  // The complete link is bearer authority. No screenshots, clipboard or
  // recorder. The destination receives it only inside its isolated extension.
  await carol.footage.secret('Private link claim',async()=>{
    const link=(await copy.locator('..').locator('div').last().textContent())?.trim();
    requireFact(link && link.startsWith('https://smirk.cash/tip/'+id+'#') && /^#[a-zA-Z0-9_-]{43}$/.test(link.slice(link.indexOf('#'))),
      'No valid link for this exact tip');
    await page.getByTestId('paste-tip-input').fill(link);
  });
  await waitState(tip,false);
  let claimed=false;
  for(const action of ['claim','confirm-sweep']) {
    await carol.context.route(api+'/tips/social/'+id+'/'+action,async route=>{
      const req=route.request();
      if(req.method()==='OPTIONS') return route.fallback();
      if(req.method()!=='POST' || !fromPopup(req,page) || (action==='claim' && claimed))
        return route.abort('blockedbyclient');
      if(action==='claim') claimed=true;
      return forward(route);
    });
  }
  record(live,'tip-claim.intent',{id,coin});
  const claimResponse=page.waitForResponse(r=>r.request().method()==='POST' && r.url()===api+'/tips/social/'+id+'/claim',
    {timeout:3*minutes}).catch(()=>null);
  await page.getByTestId('paste-tip-claim-btn').click();
  const approval=await feeReview(carol,coin,receiver,true);
  const lock=await claimResponse;
  requireFact(lock && lock.ok(),'Claim not admitted');
  const proof=await lock.json();
  requireFact(proof.success===true && proof.tip_address===tip.address && !proof.reported_sweep_txid,'Claim identity or prior sweep uncertain');
  live.progress('Claim admitted. Maximum sweep fee '+fromAtomic(coin,approval.maximum)+' '+coin);
  const reported=page.waitForResponse(r=>r.request().method()==='POST' && r.url()===api+'/tips/social/'+id+'/confirm-sweep' && r.ok(),
    {timeout:5*minutes}).catch(()=>null);
  record(live,'tip-sweep.intent',{id,coin,maximum:String(approval.maximum)});
  gate.arm('carol',resume);
  await approval.confirm();
  await page.getByTestId('paste-tip-success').waitFor({timeout:5*minutes});
  const report=await reported;
  requireFact(report,'Missing sweep report');
  const {sweep_txid:txid,key_images:images}=report.request().postDataJSON();
  requireFact(typeof txid==='string' && hash.test(txid) && txid!==tip.txid &&
    Array.isArray(images) && images.length>0 &&
    images.every(row=>hash.test(row.output_key) && hash.test(row.key_image) && /^[0-9a-f]{128}$/.test(row.proof)),'Invalid sweep proof');
  const response=await report.json();
  requireFact(!response.sweep_txid || response.sweep_txid===txid,'Conflicting sweep report');
  gate.verify(2);
  record(live,'tip-reported.json',{id,coin,txid});
  live.progress('One sweep reported with key image proof. Reconciling both wallets.');
  await page.getByTestId('paste-tip-done-btn').click();
  await waitState(tip,true);
  const debitFee=await reconcile(alice,tip,tip.txid,BigInt(tip.before),BigInt(tip.maximum));
  const cost=await reconcile(carol,tip,txid,before.confirmed,approval.maximum);
  gate.verify(2);
  record(live,'tip-reconciled.json',{id,coin,fundingFee:String(debitFee),sweepCost:String(cost)});
  live.progress('Claimed and reconciled '+coin+' funding fee '+fromAtomic(coin,debitFee)+' sweep cost '+fromAtomic(coin,cost));
}

// Recover exactly one funded link after a real browser teardown. Alice is
// both sender and recipient. Only a mined return can finish this exercise.
async function reclaim(live:LiveLane,tip:Funded,sender:string,gate:ReturnType<typeof tipRelay>){
  const alice=live.wallets.alice, page=alice.page, coin=tip.coin;
  const interrupted=JSON.parse(readFileSync(join(live.runDir,'tip-interrupted.json'),'utf8'));
  requireFact(coin==='xmr' && interrupted.id===tip.id && interrupted.txid===tip.txid &&
    interrupted.sender===tip.sender && interrupted.zip===tip.zip,'Different interrupted run');
  await waitState(tip,false);
  const cost=await reconcile(alice,tip,tip.txid,BigInt(tip.before),BigInt(tip.maximum));
  const before=await balance(alice,coin,true,true);
  await goHome(alice);
  await page.getByTestId('nav-tab-settings').click();
  await page.getByTestId('settings-sent-tips-nav').click();
  const card=page.getByTestId('sent-tip-card-'+tip.id);
  const toggle=card.getByTestId('sent-tip-toggle');
  await expect(toggle).toContainText('0.001 XMR');
  await toggle.click();
  const recover=card.getByTestId('sent-tip-clawback-btn');
  await expect(recover).toBeEnabled();
  const endpoint=api+'/tips/social/'+tip.id+'/clawback';
  let once=false,approved=false;
  await alice.context.route(endpoint,async route=>{
    const req=route.request();
    if(req.method()==='OPTIONS')return route.fallback();
    if(!approved || once || req.method()!=='POST' || req.postData() || !fromPopup(req,page))
      return route.abort('blockedbyclient');
    once=true;
    return forward(route);
  });
  await waitState(tip,false);
  await recover.click();
  const review=await checkReview(alice,coin,sender,true,true);
  const mark=page.waitForResponse(r=>r.url()===endpoint&&r.request().method()==='POST',
    {timeout:5*minutes}).catch(()=>null);
  const broadcast=page.waitForResponse(r=>r.url()===api+'/wallet/lws/submit_tx'&&r.request().method()==='POST',
    {timeout:5*minutes}).catch(()=>null);
  record(live,'tip-reclaim.intent',{id:tip.id,coin,maximum:String(review.maximum),before:String(before.confirmed)});
  gate.arm('alice');
  approved=true;
  await review.confirm();
  const result=await broadcast;
  requireFact(result && result.ok()&&(await result.json()).ok===true,'Uncertain recovery submission');
  const body=result.request().postDataJSON();
  requireFact(body.asset===coin && typeof body.tx_hex==='string','Missing recovery wire');
  const txid=inspectPrivacyOrdinaryConflictWire(coin,body.tx_hex).transaction32;
  requireFact(hash.test(txid)&&txid!==tip.txid,'Invalid recovery transaction');
  record(live,'tip-recovered.json',{id:tip.id,coin,txid});
  const ack=await mark;
  requireFact(once&&ack?.ok()&&(await ack.json()).success===true,'Recovery status uncertain');
  gate.verify(1);
  const state=await fetch(api+'/tips/social/'+tip.id+'/public',{redirect:'error',cache:'no-store'});
  const data=await state.json();
  requireFact(state.ok&&data.id===tip.id&&data.asset===coin&&data.tip_address===tip.address&&
    data.status==='clawed_back'&&data.is_claimable===false,'Unexpected recovery status');
  live.progress('Recovery reported. Waiting for the exact return in Alice Activity.');
  const fee=await reconcile(alice,tip,txid,before.confirmed,review.maximum,true);
  gate.verify(1);
  record(live,'tip-reclaim-reconciled.json',{id:tip.id,coin,fundingFee:String(cost),sweepCost:String(fee)});
  live.progress('Reopened and reconciled the funded XMR recovery.');
}

test('one private tip with verified funding and claim or recovery',async({live})=>{
  test.setTimeout(12*60*minutes);
  const coin=process.env.E2E_TIP_ASSET, mode=process.env.E2E_TIP_MODE;
  requireFact((coin==='wow'||coin==='xmr') && /^\d+\.\d+\.\d+$/.test(live.extensionVersion) &&
    (mode==='preflight'||mode==='cancel-draft' ? !live.moneyAllowed().ok : (mode==='fund-claim'||mode==='resume-claim'||mode==='fund-interrupt'||mode==='resume-reclaim') && live.moneyAllowed().ok),
    'A verified candidate and explicit payment mode are required');
  const caps=await fetch(api+'/capabilities',{redirect:'error',signal:AbortSignal.timeout(20_000)});
  const body=await caps.json();
  requireFact(caps.ok && body.features?.tips===true && body.chains?.[coin]?.enabled===true,'Tip chain not available');
  if(mode==='cancel-draft'){
    const original=()=>retainedDraft(live.runDir,coin,process.env.E2E_LIVE_EXTENSION_SHA256!);
    const tip=original();
    const alice=live.wallets.alice;
    const idle=()=>requireFact(Object.values(live.wallets).every(w=>w.broadcasts.currentMode==='block' &&
      w.broadcasts.count()===0),'Unexpected activity during draft cancellation');
    idle();
    await alice.page.bringToFront();
    await verifyWallet(alice,coin);
    await goHome(alice);
    await cancelViaAlice(alice.page,tip,()=>{
      idle();
      const current=original();
      requireFact(current.id===tip.id && current.address===tip.address,'Retained draft changed');
      record(live,'tip-cancel.intent',{coin,id:tip.id});
    });
    idle();
    record(live,'tip-cancelled.json',{coin,id:tip.id});
    live.progress('Original unfunded draft canceled. Recovery backup retained. No broadcasts.');
    return;
  }
  const gate=tipRelay(coin);
  for(const wallet of Object.values(live.wallets)){
    requireFact(wallet.broadcasts.count()===0,'Unexpected activity on startup');
    await wallet.context.route(BROADCAST_PATH,async route=>{
      const req=route.request();
      if(req.method()==='OPTIONS') return route.fallback();
      let asset:unknown;
      try {asset=req.postDataJSON()?.asset;}catch{/* block unreadable submissions */}
      if(!fromPopup(req,wallet.page) || !gate.accept(wallet.name,req.method(),req.url(),asset))
        return route.abort('blockedbyclient');
      return forward(route);
    });
    if((mode!=='fund-claim' && mode!=='fund-interrupt') || wallet.name!=='alice')
      await wallet.context.route(api+'/tips/social',route=>route.abort('blockedbyclient'));
  }
  const {alice,carol}=live.wallets;
  const sender=await verifyWallet(alice,coin), receiver=await verifyWallet(carol,coin);
  requireFact(sender!==receiver,'Expected distinct wallets');
  const resume=mode==='resume-claim'||mode==='resume-reclaim';
  if(!resume) await balance(carol,coin,true);
  const tip:Funded|undefined=resume ? JSON.parse(readFileSync(join(live.runDir,'tip-funded.json'),'utf8')) :
    await create(live,coin,sender,receiver,gate);
  if(!tip) {requireFact(mode==='preflight','Missing tip funding evidence');return;}
  requireFact(tip.coin===coin && tip.zip===process.env.E2E_LIVE_EXTENSION_SHA256 && tip.sender===alice.profileId &&
    tip.receiver===carol.profileId && uuid.test(tip.id) && hash.test(tip.txid) &&
    BigInt(tip.maximum)>0n && BigInt(tip.maximum)<=toAtomic(coin,tips[coin].cap),'Mismatched funded receipt');
  if(mode==='fund-interrupt'){
    gate.verify(1);
    record(live,'tip-interrupted.json',{id:tip.id,txid:tip.txid,sender:tip.sender,zip:tip.zip});
    live.progress('One funded tip saved. Closing all profiles before recovery.');
    return;
  }
  if(mode==='resume-reclaim')return reclaim(live,tip,sender,gate);
  await claim(live,tip,receiver,gate,resume);
});
