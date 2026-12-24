import {test} from 'node:test';
import assert from 'node:assert/strict';
import {api, allowedStage, draftAddress, ready, reviewFacts, tipRelay} from './guards.js';

const url = api+'/wallet/lws/submit_tx';
for (const [coin,address,amount,amountUnits,fee,net,gross,max,confirmations] of [
  ['wow','W'+'1'.repeat(96),'0.1',10_000_000_000,'0.01','0.09','0.11',1_000_000_000n,4],
  ['xmr','4'+'1'.repeat(94),'0.001',1_000_000_000,'0.0001','0.0009','0.0011',100_000_000n,10],
] as const) {
  const ticker = coin.toUpperCase();
  const tip = {id:'one',coin,address};

  test(coin+' draft binds exact coin, amount, scanner and unaddressed link',()=>{
    const draft={is_public:true,asset:coin,amount:amountUnits,tip_address:address,encrypted_key:'mock',
      tip_view_key:'a'.repeat(64),claim_key_hash:'b'.repeat(64)};
    assert.equal(draftAddress(coin,draft),address);
    for(const bad of [{asset:'ltc'},{amount:amountUnits+1},{tip_address:''},{tip_view_key:null},
        {is_public:false},{platform:'smirk'},{username:'bob'},{funding_txid:'old'},{claim_key_hash:undefined}])
      assert.throws(()=>draftAddress(coin,{...draft,...bad}));
  });
  test(coin+' exact reviews approve funding plus fee and sweep less fee, reject all altered fields',()=>{
    for(const sweep of [false,true]){
      const send=sweep?net:amount, debit=sweep?amount:gross;
      const review='Send '+send+' '+ticker+' to '+address+'\nMaximum network fee: '+fee+' '+ticker+'\nTotal debit: '+debit+' '+ticker;
      assert.deepEqual(reviewFacts(coin,address,review,sweep),{amount:BigInt(amountUnits)-(sweep?max:0n),maximum:max});
      for(const wrong of [review+'!',review.replace(fee,fee+'1'),review.replace(fee,'0'),review.replace(send,send+'1'),
        review.replace(address,address.slice(0,-1)+'2'),review.replace('Total debit: ','Total debit: 1'),review.replace(ticker,'BTC')])
        assert.throws(()=>reviewFacts(coin,address,wrong,sweep));
      assert.throws(()=>reviewFacts(coin,address,review,!sweep));
    }
  });
  test(coin+' tips require matching funded tip, backend admission and full depth',()=>{
    const body={id:tip.id,asset:coin,is_public:true,amount:amountUnits,tip_address:address,
      confirmations_required:confirmations,funding_confirmations:confirmations,status:'pending',is_claimable:true};
    assert.equal(ready(tip,body,false),true);
    assert.equal(ready(tip,{...body,is_claimable:false},false),false);
    assert.equal(ready(tip,{...body,funding_confirmations:confirmations-1},false),false);
    assert.equal(ready(tip,{...body,status:'pending_confirmation'},false),false);
    assert.equal(ready(tip,{...body,status:'claiming'},true),false);
    assert.equal(ready(tip,{...body,status:'claimed'},true),true);
    for(const bad of [{amount:0},{confirmations_required:0},{tip_address:null},{status:'claimed'},{id:'other'},
        {funding_confirmations:null},{status:'claiming'},{status:'canceled'}])
      assert.throws(()=>ready(tip,{...body,...bad},false));
  });
  test(coin+' submissions are one-shot per wallet, only in order and after consent',()=>{
    for(const resume of [false,true]){
      const gate=tipRelay(coin);
      gate.verify(0);
      assert.throws(()=>gate.arm('carol'));
      if(!resume){
        gate.arm('alice');
        assert.equal(gate.accept('alice','POST',url,coin),true);
        gate.verify(1);
        assert.throws(()=>gate.arm('alice'));
      }
      gate.arm('carol',resume);
      assert.equal(gate.accept('carol','POST',url,coin),true);
      gate.verify(2);
      assert.throws(()=>gate.arm('carol',resume));
      assert.equal(gate.accept('carol','POST',url,coin),false);
      assert.throws(()=>gate.verify(2));
    }
    for(const [role,method,target,asset] of [['bob','POST',url,coin],['alice','POST',url,'btc'],
        ['alice','POST',url+'?',coin],['alice','GET',url,coin]] as const){
      const gate=tipRelay(coin);
      gate.arm('alice');
      assert.equal(gate.accept(role,method,target,asset),false);
      assert.equal(gate.accept('alice','POST',url,coin),false);
    }
    assert.equal(tipRelay(coin).accept('alice','POST',url,coin),false);
  });
}

test('recovery requires a separate interrupted run, never a claim or a replacement funding',()=>{
  const saved=new Set<string>();
  const can=(mode:string)=>allowedStage(mode,name=>saved.has(name));
  assert.equal(can('fund-interrupt'),true);
  for(const file of ['tip-create.intent','tip-draft.json','tip-funding.intent','tip-funded.json']){
    saved.add(file);
    assert.equal(can('fund-interrupt'),false);
    assert.equal(can('resume-reclaim'),false);
  }
  assert.equal(can('resume-claim'),true);
  saved.add('tip-interrupted.json');
  assert.equal(can('resume-reclaim'),true);
  for(const mode of ['fund-interrupt','fund-claim','resume-claim','preflight','other'])assert.equal(can(mode),false);
  for(const file of ['tip-claim.intent','tip-reclaim.intent','tip-sweep.intent','tip-cancel.intent','tip-recovered.json']){
    saved.add(file);
    assert.equal(can('resume-reclaim'),false);
    saved.delete(file);
  }
});
