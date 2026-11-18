/** Modeled failure boundaries of the actual private helper; native/UI positive proof is separate. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import ts from 'typescript';
import { privacySpendKind } from '../../packages/core/src/payments/wow-spend-ledger-record.ts';
const source=readFileSync(new URL('../../packages/core/src/payments/wow-spend-ledger.ts',import.meta.url),'utf8');
const tree=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true);
const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='exactOrdinarySweepPlan');assert.ok(node);
const body=ts.transpileModule(node.getText(tree)+'\nreturn exactOrdinarySweepPlan;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({asset='wow',fees=[4n,4n],validationError=false,drift=false,malformed=false,oversized=false}={}){
 const recipes=[],keys=[],seen=[];let calls=0,prepared=false;
 const original={namespace:'namespace',genesis:'genesis',revision:1,fence:'fence',operations:[]};
 // Fictional secret-shaped buffers are generated only in RAM and erased by retire().
 const view=randomBytes(32),spend=randomBytes(32),viewBefore=new Uint8Array(view),spendBefore=new Uint8Array(spend);
 const keysByAsset={[asset]:{privateViewKey:view,privateSpendKey:spend}};
 Object.defineProperty(keysByAsset,asset==='wow'?'xmr':'wow',{get(){throw Error('wrong asset key access');}});
 const session={gate:{asset},snapshot:original,current(){if(drift&&prepared)throw Error('revoked');},authority:r=>({reservationRevision:r}),wallet:{keys:keysByAsset}};
 const plan={asset,inputs:[{amount:'100'}],recipient:{address:'destination',amount:'90'},maxFee:'10'};
 const api={prepare(context,view,spend){calls++;prepared=true;keys.push(view,spend);const recipe=randomBytes(oversized?1025:64);recipes.push(recipe);seen.push(context.plan.recipient.amount);if(malformed){recipe.fill(0);return {prepared:'not-a-buffer'};}return {prepared:recipe,summary:{fee:String(fees[Math.min(calls-1,fees.length-1)])}};},validatePreparation(_context,recipe){assert.ok(recipe.some(x=>x!==0));if(validationError)throw Error('invalid');return {fee:String(fees[Math.min(calls-1,fees.length-1)])};}};
 const bindings={exactOrdinarySweepPlans:new WeakSet(),WOW_LEDGER_MAX_PREPARATION:1024,privacySpendKind,assertNoUnresolvedOrdinary(){},assertLocalOrdinaryOwnership(){},randomId:()=> 'fresh-candidate',wowSpendPlanDigest:()=> 'digest',validateWowLedgerSnapshot:s=>s,wowSpendContext:(snapshot,row)=>{assert.ok(snapshot.operations.includes(row));assert.equal(row.kind,privacySpendKind(asset,'Ordinary'));return row;},walletPrivacySpend:{forAsset(selected){assert.equal(selected,asset);return api;}},validateWowNativeSummary:v=>v,canonicalJson:JSON.stringify,validateWowSpendPlan:p=>p,fail:reason=>{throw Error(reason);}};
 const run=Function(...Object.keys(bindings),body)(...Object.values(bindings));
 return {run:()=>run(session,plan),seen,calls:()=>calls,retire(){try{assert.ok(recipes.every(r=>r.every(x=>x===0)));assert.ok(keys.every(r=>r.every(x=>x===0)));assert.equal(session.snapshot,original);assert.deepEqual(original.operations,[]);assert.ok(view.every((x,i)=>x===viewBefore[i])&&spend.every((x,i)=>x===spendBefore[i]));}finally{for(const bytes of [view,spend,viewBefore,spendBefore,...recipes,...keys])bytes.fill(0);}}};
}
for(const asset of ['wow','xmr']){
test(`${asset} helper converges before any persistent row and erases all provisional material`,()=>{const f=fixture({asset});try{const p=f.run();assert.equal(p.asset,asset);assert.equal(p.recipient.amount,'96');assert.equal(p.maxFee,'4');assert.deepEqual(f.seen,['90','96']);}finally{f.retire();}});
test(`${asset} helper refuses a nonconvergent quote within its finite bound`,()=>{const f=fixture({asset,fees:[4n,5n,4n]});try{assert.throws(f.run,/ordinary_fee_unavailable/);assert.equal(f.calls(),3);}finally{f.retire();}});
test(`${asset} helper refuses fees outside the original ceiling and erases bytes`,()=>{for(const fee of [0n,11n,101n]){const f=fixture({asset,fees:[fee]});try{assert.throws(f.run,/ordinary_fee_unavailable/);}finally{f.retire();}}});
test(`${asset} helper erases bytes on native validation error and owner revocation`,()=>{for(const options of [{validationError:true},{drift:true}]){const f=fixture({asset,...options});try{assert.throws(f.run);}finally{f.retire();}}});

test(`${asset} helper refuses malformed or oversized native recipes and still erases private copies`,()=>{for(const options of [{malformed:true},{oversized:true}]){const f=fixture({asset,...options});try{assert.throws(f.run,/native_preparation_result/);}finally{f.retire();}}});
}

test('ordinary sweep query reaches exact quoting below the rough estimate without raising its ceiling',async()=>{
 const declaration=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='queryOrdinaryPlan');assert.ok(declaration);
 const code=ts.transpileModule(declaration.getText(tree)+'\nreturn queryOrdinaryPlan;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const asset of ['wow','xmr'])for(const total of [0n,1n,1704n,3000n,4500n,6000n]){
  let quoted=false;const output={amount:String(total),public_key:'public-output',tx_pub_key:'public-tx',index:0,global_index:1,subaddr_index:{major:0,minor:0},spend_key_images:[]};
  const bindings={WOW_LEDGER_MAX_INPUTS:32,bytesToHex:()=> 'public-marker',ordinaryQuery:async()=>({outputs:[output],per_byte_fee:1,fee_mask:1}),
   followerWowSourceOutputs:v=>v.outputs,monero:{deriveOutputKeyImage:()=>JSON.stringify({success:true,data:'public-image'})},ordinaryFee:()=>4500n,
   selectFollowerWowInputs:(_source,_images,_excluded,payment)=>{assert.ok(BigInt(payment.amount)>0n);assert.ok(BigInt(payment.maxFee)<=4500n);assert.equal(BigInt(payment.amount)+BigInt(payment.maxFee),total);return {inputs:[{globalIndex:'1'}]};},
   fetchDecoyRings:async(_fetch,_inputs,ringDecoys)=>{assert.equal(ringDecoys,asset==='wow'?21:15);return {ok:true,rings:[]};},normalizeFollowerWowDecoys:v=>v.outputs,
   buildFollowerWowPlan:(_selection,_rings,wallet,payment,selected)=>{assert.equal(selected,asset);assert.equal(wallet.changeAddress,'public-address-'+asset);return {plan:payment};},exactOrdinarySweepPlan:(_session,plan)=>{quoted=true;return plan;},fail:reason=>{throw Error(reason);}};
  const query=Function(...Object.keys(bindings),code)(...Object.values(bindings));
  const session={gate:{asset},current(){},excluded:new Set(),wallet:{addresses:{[asset]:'public-address-'+asset},keys:{[asset]:{privateViewKey:new Uint8Array(32),privateSpendKey:new Uint8Array(32),publicViewKey:new Uint8Array(32),publicSpendKey:new Uint8Array(32)}}}};
  if(total<=1n){await assert.rejects(query(session,'public-recipient',0n,true,new Set()),/ordinary_inputs_unavailable/);assert.equal(quoted,false);}
  else{await query(session,'public-recipient',0n,true,new Set());assert.equal(quoted,true);}
 }
});
