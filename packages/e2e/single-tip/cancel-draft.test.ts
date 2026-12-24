import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {LANE} from '../fixtures/B-send-receive-history-dirs.js';
import {api,refusalCategory} from './guards.js';
import {cancelViaAlice,retainedDraft,verifyUnfunded} from './cancel-draft.js';
import {tipBrowserArgs} from './network.js';

const tip={coin:'wow',id:'11111111-2222-3333-4444-555555555555',address:'W'+'1'.repeat(96)} as const;
const zip='a'.repeat(64);
const body={id:tip.id,status:'draft',asset:tip.coin,amount:10_000_000_000,is_public:true,is_claimable:false,
  tip_address:tip.address,funding_confirmations:0,confirmations_required:4};
test('abort if any original profile, exact draft, authorization or no-funding evidence is missing',()=>{
  const dir=mkdtempSync(join(tmpdir(),'synthetic-tip-'));
  try{
    const put=(name:string,value:object)=>writeFileSync(join(dir,name),JSON.stringify(value),{mode:0o600});
    const read=()=>retainedDraft(dir,'wow',zip);
    put('tip-create.intent',{coin:'wow',amount:'0.1',zip});
    assert.throws(read);
    put('tip-draft.json',tip);
    assert.throws(read);
    for(const name of ['alice','bob','carol']){
      mkdirSync(join(dir,LANE,'profiles',name),{recursive:true,mode:0o700});
      put(join(LANE,'profiles',name+'.json'),{synthetic:true});
    }
    assert.deepEqual(read(),tip);
    assert.throws(()=>retainedDraft(dir,'xmr',zip));
    assert.throws(()=>retainedDraft(dir,'wow','b'.repeat(64)));
    for(const bad of [{id:'../oops'},{coin:'xmr'},{address:'wrong'},{txid:'unexpected'}]){
      put('tip-draft.json',{...tip,...bad});
      assert.throws(read);
    }
    put('tip-draft.json',tip);
    for(const name of ['tip-funding.intent','tip-funded.json','tip-claim.intent','tip-cancel.intent','tip-reconciled.json']){
      put(name,{});
      assert.throws(read);
      rmSync(join(dir,name));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('requires the same draft, amount, address, status and zero funding before and after cancellation',()=>{
  verifyUnfunded(tip,'draft',body);
  verifyUnfunded(tip,'cancelled',{...body,status:'cancelled'});
  for(const bad of [{id:'unrelated'},{asset:'xmr'},{tip_address:null},{amount:1},{is_public:false},{status:'cancelled'},
    {is_claimable:true},{funding_confirmations:1},{funding_confirmations:undefined},{funding_txid:'pending'},{sweep_txid:'sent'}])
    assert.throws(()=>verifyUnfunded(tip,'draft',{...body,...bad}));
  assert.equal(refusalCategory('random_outs private details'),'decoy-availability');
  assert.equal(refusalCategory('private details'),'unclassified');
});

test('synthetic Alice UI only cancels matching draft with unsigned local backup and preserved recovery',async()=>{
  const browser=await chromium.launch({channel:'chromium',headless:true,args:tipBrowserArgs});
  try{
    const context=await browser.newContext();
    const page=await context.newPage();
    const root=api+'/tips/social/';
    await context.route(/^https?:/,route=>route.abort());
    await context.route(root+'sent',route=>route.fulfill({json:{tips:[body]},headers:{'access-control-allow-origin':'*'}}));
    await page.setContent(`<button data-testid="nav-tab-settings">Settings</button>
      <button data-testid="settings-sent-tips-nav" onclick="fetch('${root}sent')">Sent</button>
      <div data-testid="sent-tip-card-${tip.id}">
        <button data-testid="sent-tip-toggle">0.1 WOW → link</button>
        <span id="statusText" data-testid="sent-tip-status-badge">Draft</span>
        <button data-testid="sent-tip-discard-btn" onclick="fetch('${root}${tip.id}/cancel',{method:'POST'}).then(()=>statusText.textContent='Canceled · Recovery available')">Cancel draft to open recovery</button>
      </div>`);
    const setBackup=async (signed:boolean)=>page.evaluate(({tip,signed})=>{
      (window as any).chrome.storage={local:{async get(key:string){return {[key]:{tipId:tip.id,asset:tip.coin,tipAddress:tip.address,
        amount:10_000_000_000,isPublic:true,keyCiphertextHex:'synthetic',urlFragmentCiphertextHex:'synthetic',
        ...(signed?{fundingTxid:'present'}:{})}}}}};
    },{tip,signed});
    let attempted=0;
    const received:string[]=[],seen:string[]=[];
    const run=()=>cancelViaAlice(page,tip,()=>{attempted++;},{
      check:async(_,state)=>{seen.push(state);},
      submit:async route=>{
        received.push(route.request().method()+' '+route.request().url());
        await route.fulfill({json:{ok:true},headers:{'access-control-allow-origin':'*'}});
      },
    });
    await setBackup(true);
    await assert.rejects(run,/signed funding/);
    assert.equal(attempted,0);
    await setBackup(false);
    await run();
    assert.equal(attempted,1);
    assert.deepEqual(received,['POST '+root+tip.id+'/cancel']);
    assert.deepEqual(seen,['draft','draft','draft','cancelled']);
  }finally{await browser.close();}
});
