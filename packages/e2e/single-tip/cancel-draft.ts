import {lstatSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import type {Page} from '@playwright/test';
import {LANE} from '../fixtures/B-send-receive-history-dirs.js';
import {looksLikeReceiveAddress,toAtomic} from '../fixtures/live-send.js';
import {api,hash,requireFact,tips,uuid,type Coin,type Tip} from './guards.js';
import {forward,fromPopup} from './network.js';

function privateEntry(path:string,dir=false) {
  const st=lstatSync(path);
  requireFact(st.uid===process.getuid?.() && !(st.mode&0o077) &&
    (dir ? st.isDirectory() : st.isFile() && st.nlink===1 && st.size>0 && st.size<4096),
    'Missing or unsafe retained tip evidence');
}
export function retainedDraft(dir:string,coin:Coin,zip:string):Tip {
  privateEntry(dir,true);
  const expected=['tip-create.intent','tip-draft.json'];
  const found=readdirSync(dir).filter(name=>name.startsWith('tip-')).sort();
  requireFact(found.join('|')===expected.join('|'),'Expected one draft with no funding or later intent');
  const profiles=join(dir,LANE,'profiles');
  privateEntry(join(dir,LANE),true);
  privateEntry(profiles,true);
  for(const name of ['alice','bob','carol']){
    privateEntry(join(profiles,name),true);
    privateEntry(join(profiles,name+'.json'));
  }
  const load=(name:string)=>{
    const path=join(dir,name);
    privateEntry(path);
    try {return JSON.parse(readFileSync(path,'utf8'));}
    catch {throw Error('Retained draft metadata unreadable');}
  };
  const intent=load('tip-create.intent'), draft=load('tip-draft.json');
  requireFact(intent && Object.keys(intent).sort().join(',')==='amount,coin,zip' &&
    intent.coin===coin && intent.amount===tips[coin].amount && hash.test(zip) && intent.zip===zip &&
    draft && Object.keys(draft).sort().join(',')==='address,coin,id' && draft.coin===coin &&
    typeof draft.id==='string' && uuid.test(draft.id) && typeof draft.address==='string' &&
    looksLikeReceiveAddress(coin,draft.address),'Draft metadata does not match the original run');
  return {coin,id:draft.id,address:draft.address};
}

type State='draft'|'cancelled';
export function verifyUnfunded(tip:Tip,status:State,body:Record<string,unknown>,sent=false) {
  requireFact(body?.id===tip.id && body.status===status && body.is_public===true && body.asset===tip.coin &&
    body.amount===Number(toAtomic(tip.coin,tips[tip.coin].amount)) && body.is_claimable===false &&
    body.funding_confirmations===0 && body.confirmations_required===tips[tip.coin].confirmations &&
    body.funding_txid==null && body.sweep_txid==null && body.claimed_at==null && body.clawed_back_at==null &&
    (sent ? body.recipient_platform==null && body.recipient_username==null : body.tip_address===tip.address),
    'Cannot verify the exact unfunded link draft');
}

async function verifyPublic(tip:Tip,status:State) {
  const res=await fetch(api+'/tips/social/'+tip.id+'/public',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30_000)});
  requireFact(res.ok,'Public tip state unavailable');
  verifyUnfunded(tip,status,await res.json());
}

// Inspect only the exact backup in the extension. Never return its encrypted
// contents, fragment, address or any wallet data to the runner.
async function verifyBackup(page:Page,tip:Tip) {
  const ok=await page.evaluate(async ({id,coin,address,amount})=>{
    const key='smirk:tip-key-backup:'+id;
    const local=(globalThis as any).chrome.storage.local;
    const row=(await local.get(key))[key];
    return !!row && row.tipId===id && row.asset===coin && row.tipAddress===address &&
      row.amount===amount && row.isPublic===true && !('fundingTxid' in row) && !('fundingBackendUrl' in row) &&
      !!row.keyCiphertextHex && !!row.urlFragmentCiphertextHex;
  },{...tip,amount:Number(toAtomic(tip.coin,tips[tip.coin].amount))});
  requireFact(ok===true,'Missing local backup or signed funding candidate present');
}

export async function cancelViaAlice(page:Page,tip:Tip,beforeClick:()=>void,io={check:verifyPublic,submit:forward}) {
  const root=api+'/tips/social/',cancel=root+tip.id+'/cancel';
  await io.check(tip,'draft');
  await verifyBackup(page,tip);
  await page.getByTestId('nav-tab-settings').click();
  const sent=page.waitForResponse(r=>r.url()===root+'sent' && r.request().method()==='GET',{timeout:60_000}).catch(()=>null);
  await page.getByTestId('settings-sent-tips-nav').click();
  const response=await sent;
  requireFact(response && response.ok(),'No authenticated Sent Tips readback');
  const rows=(await response.json()).tips;
  requireFact(Array.isArray(rows),'Missing Sent Tips list');
  const matches=rows.filter(row=>row.id===tip.id);
  requireFact(matches.length===1,'Alice does not own this exact draft');
  verifyUnfunded(tip,'draft',matches[0],true);
  const card=page.getByTestId('sent-tip-card-'+tip.id);
  const badge=card.getByTestId('sent-tip-status-badge');
  await card.getByText('Draft',{exact:true}).waitFor({timeout:30_000});
  const toggle=card.getByTestId('sent-tip-toggle');
  requireFact((await toggle.textContent())?.includes(tips[tip.coin].amount+' '+tip.coin.toUpperCase()+' → link'),
    'Unexpected draft row');
  await toggle.click();
  const button=card.getByTestId('sent-tip-discard-btn');
  await button.filter({hasText:/^Cancel draft to open recovery$/}).waitFor({timeout:30_000});
  requireFact(await badge.textContent()==='Draft' && !await card.getByTestId('sent-tip-clawback-btn').count(),
    'Draft changed or already funded');
  await io.check(tip,'draft');
  await verifyBackup(page,tip);
  let used=false;
  await page.context().route(cancel,async route=>{
    const req=route.request();
    if(req.method()==='OPTIONS') return route.fallback();
    if(used || req.method()!=='POST' || req.url()!==cancel || req.postData() || !fromPopup(req,page))
      return route.abort('blockedbyclient');
    used=true;
    return io.submit(route);
  });
  beforeClick();
  const receipt=page.waitForResponse(r=>r.url()===cancel && r.request().method()==='POST',{timeout:60_000}).catch(()=>null);
  await button.click({timeout:15_000});
  const result=await receipt;
  requireFact(used && result && result.status()===200 && (await result.json()).ok===true,'Cancellation unconfirmed. Do not retry.');
  await card.getByText('Canceled · Recovery available',{exact:true}).waitFor({timeout:60_000});
  await io.check(tip,'cancelled');
  await verifyBackup(page,tip);
}
