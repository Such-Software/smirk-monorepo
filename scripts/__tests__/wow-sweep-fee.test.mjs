/** Modeled failure boundaries of the actual private helper; native/UI positive proof is separate. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import ts from 'typescript';
const source=readFileSync(new URL('../../packages/core/src/payments/wow-spend-ledger.ts',import.meta.url),'utf8');
const tree=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true);
const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='exactOrdinarySweepPlan');assert.ok(node);
const body=ts.transpileModule(node.getText(tree)+'\nreturn exactOrdinarySweepPlan;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({fees=[4n,4n],validationError=false,drift=false,malformed=false,oversized=false}={}){
 const recipes=[],keys=[],seen=[];let calls=0,prepared=false;
 const original={namespace:'namespace',genesis:'genesis',revision:1,fence:'fence',operations:[]};
 // Fictional secret-shaped buffers are generated only in RAM and erased by retire().
 const view=randomBytes(32),spend=randomBytes(32),viewBefore=new Uint8Array(view),spendBefore=new Uint8Array(spend);
 const session={snapshot:original,current(){if(drift&&prepared)throw Error('revoked');},authority:r=>({reservationRevision:r}),wallet:{keys:{wow:{privateViewKey:view,privateSpendKey:spend}}}};
 const plan={inputs:[{amount:'100'}],recipient:{address:'destination',amount:'90'},maxFee:'10'};
 const api={prepare(context,view,spend){calls++;prepared=true;keys.push(view,spend);const recipe=randomBytes(oversized?1025:64);recipes.push(recipe);seen.push(context.plan.recipient.amount);if(malformed){recipe.fill(0);return {prepared:'not-a-buffer'};}return {prepared:recipe,summary:{fee:String(fees[Math.min(calls-1,fees.length-1)])}};},validatePreparation(_context,recipe){assert.ok(recipe.some(x=>x!==0));if(validationError)throw Error('invalid');return {fee:String(fees[Math.min(calls-1,fees.length-1)])};}};
 const bindings={exactOrdinarySweepPlans:new WeakSet(),WOW_LEDGER_MAX_PREPARATION:1024,assertNoUnresolvedOrdinary(){},assertLocalOrdinaryOwnership(){},randomId:()=> 'fresh-candidate',wowSpendPlanDigest:()=> 'digest',validateWowLedgerSnapshot:s=>s,wowSpendContext:(snapshot,row)=>{assert.ok(snapshot.operations.includes(row));return row;},walletWowSpend:api,validateWowNativeSummary:v=>v,canonicalJson:JSON.stringify,validateWowSpendPlan:p=>p,fail:reason=>{throw Error(reason);}};
 const run=Function(...Object.keys(bindings),body)(...Object.values(bindings));
 return {run:()=>run(session,plan),seen,calls:()=>calls,retire(){try{assert.ok(recipes.every(r=>r.every(x=>x===0)));assert.ok(keys.every(r=>r.every(x=>x===0)));assert.equal(session.snapshot,original);assert.deepEqual(original.operations,[]);assert.ok(view.every((x,i)=>x===viewBefore[i])&&spend.every((x,i)=>x===spendBefore[i]));}finally{for(const bytes of [view,spend,viewBefore,spendBefore,...recipes,...keys])bytes.fill(0);}}};
}
test('actual helper converges before any persistent row and erases all provisional material',()=>{const f=fixture();try{const p=f.run();assert.equal(p.recipient.amount,'96');assert.equal(p.maxFee,'4');assert.deepEqual(f.seen,['90','96']);}finally{f.retire();}});
test('actual helper refuses a nonconvergent quote within its finite bound',()=>{const f=fixture({fees:[4n,5n,4n]});try{assert.throws(f.run,/ordinary_fee_unavailable/);assert.equal(f.calls(),3);}finally{f.retire();}});
test('actual helper refuses fees outside the original ceiling and erases bytes',()=>{for(const fee of [0n,11n,101n]){const f=fixture({fees:[fee]});try{assert.throws(f.run,/ordinary_fee_unavailable/);}finally{f.retire();}}});
test('actual helper erases bytes on native validation error and owner revocation',()=>{for(const options of [{validationError:true},{drift:true}]){const f=fixture(options);try{assert.throws(f.run);}finally{f.retire();}}});

test('actual helper refuses malformed or oversized native recipes and still erases private copies',()=>{for(const options of [{malformed:true},{oversized:true}]){const f=fixture(options);try{assert.throws(f.run,/native_preparation_result/);}finally{f.retire();}}});
