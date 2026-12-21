import { test,expect,liveRefusal } from '../../fixtures/E-swaps-live.js';
import { BACKEND_URL } from '../../fixtures/extension.js';
import { readBalance, readOwnAddress, reviewValue, fromAtomic, depositAmount, swapStatus, tabRoot } from '../../fixtures/E-swaps-ui.js';
import { thorObservedTx } from '../../fixtures/E-swaps-providers.js';
import { checkQuote, readFee, deposit, maxFee, primary, secondary, verifyNetwork, requireFact } from '../../fixtures/thor-self-check.mjs';
import { existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

// Opt-in, single test. Default mode stops at Review. Never clear or replay a send.
if (process.env.E2E_LANE==='live' && process.env.THOR_SELF_MODE) {
 test('Alice BTC to own LTC through THORChain with affiliate verification',async({lane})=>{
  const mode=process.env.THOR_SELF_MODE;
  const fund=mode==='one-send';
  const id=process.env.THOR_SELF_APPROVAL??'';
  requireFact((fund||mode==='review') && /^[a-z0-9-]{8,64}$/.test(id),'Unknown mode or missing operation identity');
  requireFact(!liveRefusal(lane.gates,fund,lane.build) && lane.build.zip && lane.gates.prodWrites &&
    /^[a-f0-9]{64}$/.test(process.env.E2E_EXPECT_ZIP_SHA256??'') && lane.candidates.join(',')==='alice' &&
    BACKEND_URL==='https://api.smirk.cash/api/v1','Require the pinned production package and only Alice');
  const key='thorchain:btc-ltc';
  const dir=join(homedir(),'Build','smirk-e2e','thor-self',id);
  mkdirSync(dir,{recursive:true,mode:0o700});
  const marker=join(dir,'send.started');
  const once=(path:string,value:string)=>writeFileSync(path,value,{flag:'wx',mode:0o600,flush:true});
  const ok=(label:string)=>lane.evidence.note('self swap',label,true);
  requireFact(!lane.ledger.refusal(key) && !existsSync(marker),'Prior send requires reconciliation');
  const caps=await (await fetch(BACKEND_URL+'/capabilities',{redirect:'error'})).json();
  const thor=caps.swaps?.thorchain;
  requireFact(thor?.enabled && thor.affiliate?.name==='suchsoftware' && thor.affiliate.bps===25,'Unexpected affiliate policy');
  ok('verified backend');
  const w=await lane.wallet('alice');
  ok('wallet ready');
  const el=(id:string)=>w.page.getByTestId(id);
  const tap=async(id:string)=>{
    await w.footage.tap(id.replaceAll('-',' '),el(id));
    if(!w.footage.enabled)await w.page.waitForTimeout(900);
  };
  const before=await readBalance(w,'btc');
  requireFact(before.confirmed>=deposit+maxFee && !before.pending && !before.locked,'Insufficient available balance or other transfer');
  const ltc=await readBalance(w,'ltc');
  requireFact(!ltc.pending && !ltc.locked,'Pending LTC activity');
  const own=await readOwnAddress(w,'ltc');
  requireFact(/^ltc1[a-z0-9]{39,60}$/.test(own),'No native Litecoin receive address');
  ok('self address and confirmed balances');
  const amount=fromAtomic(deposit,'btc');
  await tap('nav-tab-swap');
  await tap('swap-provider-thorchain');
  await expect(el('swap-wizard-step')).toHaveText('1/4');
  await tap('swap-pair-from-BTC');
  await tap('swap-pair-to-LTC');
  await w.footage.fill('Bitcoin deposit amount',el('swap-pair-amount'),amount);
  await w.page.waitForTimeout(2200);
  const quote=async(id:string,address?:string)=>{
    const [r]=await Promise.all([w.context.waitForEvent('response',{predicate:r=>r.url().startsWith(primary+'quote/swap?')&&r.request().method()==='GET',timeout:90000}),tap(id)]);
    requireFact(r.ok(),'Quote unavailable');
    const q=await r.json();
    checkQuote(r.url(),q,address);
    ok(address?'binding quote':'preview quote');
    return {url:r.url(),q};
  };
  await quote('swap-pair-get-quote');
  await expect(el('swap-quote-notices')).toContainText('Smirk fee 0.25%');
  await w.footage.result('Quote with Smirk affiliate fee');
  await tap('swap-quote-use-my-to-address');
  await expect(el('swap-quote-to-address')).toHaveValue(own);
  const {q,url}=await quote('swap-quote-confirm',own);
  await expect(el('swap-wizard-step')).toHaveText('3/4');
  await expect(el('swap-deposit-memo-warning')).toBeVisible();
  requireFact(await depositAmount(w,'btc')===deposit,'Deposit amount changed');
  ok('both quotes and memo');
  await tap('swap-deposit-open-send');
  await expect(el('send-amount-input')).toHaveValue(amount);
  await tap('send-compose-continue');
  await expect(el('send-review-submit')).toBeEnabled({timeout:120000});
  const verify=async()=>{
    const [a,b]=await Promise.all([primary,secondary].map(base=>verifyNetwork(base,q)));
    requireFact(Math.abs(a.height-b.height)<=5 && a.credit===b.credit && /^\d+$/.test(a.credit),'Provider disagreement');
    checkQuote(url,q,own);
    return a.credit;
  };
  await verify();
  requireFact((await reviewValue(w.page,'Asset'))?.includes('(BTC)') &&
    await reviewValue(w.page,'Amount')===amount && await reviewValue(w.page,'To')===q.inbound_address,'Review changed');
  ok('two sources, vault, price and review');
  if(!fund)return;
  requireFact(lane.gates.footage==='guarded','Require private guarded recording');
  await w.footage.result('Review matches the verified quote');
  checkQuote(url,q,own);
  once(marker,lane.runId);
  lane.ledger.begin(key,{wallet:w.name,runId:lane.runId});
  // No retry loop. A refusal after this point leaves both guards in place.
  await tap('send-review-submit');
  await w.untilShownAnsweringPassword(el('action-dialog'),180000);
  await expect(el('action-dialog-continue')).toHaveText('Send payment');
  const message=w.page.locator('#action-dialog-message');
  const fee=readFee(await message.textContent(),q.inbound_address);
  await w.footage.result('Review exact fee and total debit');
  const credit=await verify();
  requireFact(readFee(await message.textContent(),q.inbound_address)===fee,'Fee changed');
  once(join(dir,'before.json'),JSON.stringify({credit,fee:String(fee),deposit:String(deposit),output:q.expected_amount_out}));
  await w.footage.tap('Approve exact fee and send',el('action-dialog-continue'),{beforeClick:()=>checkQuote(url,q,own)});
  await w.untilShownAnsweringPassword(el('send-done-txid'),240000);
  const txid=(await el('send-done-txid').textContent())?.trim();
  if(!txid || !/^[a-f0-9]{64}$/i.test(txid))throw new Error('Transaction identity unknown');
  once(join(dir,'inbound'),txid);
  lane.ledger.broadcast(key,txid);
  ok('broadcast');
  await w.footage.tap('stay on the send result',w.page.getByRole('button',{name:'Stay on this screen',exact:true}),{beforeAutoClose:true});
  await w.footage.result('Bitcoin deposit broadcast');
  await tap('send-done-close');
  await w.footage.settled('Waiting for vault observation');
  await expect.poll(async()=>await thorObservedTx(txid).catch(()=>null),{timeout:3*3600000,intervals:[15000,30000]})
    .toEqual({chain:'BTC',toAddress:q.inbound_address,memo:q.memo});
  ok('vault observed exact memo');
  const resume=async()=>{
    if(await el('lockscreen-password-input').isVisible())await w.reopen();
    if(!await el('swap-status-state').isVisible())await tabRoot(w,'swap');
  };
  await expect.poll(async()=>{
    await resume();
    const status=await swapStatus(w);
    requireFact(status.kind!=='failed' && status.kind!=='refunded','Swap was not completed');
    return status.kind;
  },{timeout:2*3600000,intervals:[30000]}).toBe('completed');
  await w.footage.result('THORChain completed the swap');
  await expect.poll(async()=>{
    if(await el('lockscreen-password-input').isVisible())await w.reopen();
    return (await readBalance(w,'ltc')).total-ltc.total;
  },{timeout:45*60000,intervals:[60000]}).toBeGreaterThanOrEqual(BigInt(q.expected_amount_out)*97n/100n);
  ok('wallet received Litecoin');
  lane.ledger.finish(key);
 });
}
