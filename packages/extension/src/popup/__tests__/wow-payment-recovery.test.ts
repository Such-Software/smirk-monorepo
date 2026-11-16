import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function fixture(){
 const text=await readFile(new URL('../wow-payment-recovery.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('recovery.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const declarations=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&['readWowRecovery','actOnWowRecovery'].includes(node.name?.text??''));
 const code=ts.transpileModule(declarations.map(node=>node.getText(tree).replace(/^export /,'')).join('\n')+'\nreturn {readWowRecovery,actOnWowRecovery}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 let closeHook=()=>{};const wallet={},signal=new AbortController().signal,events:string[]=[],reference={},admission={mode:'ledger',async close(){events.push('close');closeHook();}};
 let current=true,row:any={operation32:'1'.repeat(64),planDigest32:'2'.repeat(64),kind:'OrdinaryWow',phase:'Reserved',recipient:'WW',amountAtomic:'42',maxFeeAtomic:'10',feeAtomic:null,transaction32:null,attempt:'none'};
 const gate={async enter(value:unknown){assert.equal(value,wallet);events.push('enter');return admission;},listOrdinaryRecovery(_admission:unknown,page=0,id?:string){assert.ok(Number.isSafeInteger(page)&&page>=0);if(id!==undefined)assert.equal(id,row.operation32);events.push('read');return [Object.freeze({...row})];},
  async resumeOrdinary(_admission:unknown,id:string){assert.equal(id,row.operation32);events.push('resume');return reference;},
  async releaseBeforePreparation(){events.push('release');},async releaseInterruptedPreparation(){events.push('release-interrupted');},async prepareAndSignExact(){events.push('sign');},
  async broadcastSignedOnce(){events.push('broadcast');return {state:'submitted'};},async retryOrdinarySigned(){events.push('retry');return {state:'unknown'};},async observeOrdinarySigned(){events.push('check');return {state:'confirmed'};}};
 const api=new Function('WalletKeystore','assertOperationSession','ensureWasmInit','authorizeOperation',code)(
  {wowSpendGateFor:(value:unknown)=>{assert.equal(value,wallet);return gate;}},(value:unknown)=>{if(!current||value!==wallet)throw Error('wallet changed');},
  async()=>{events.push('wasm');},async()=>{events.push('authorize');});
 return {api,wallet,signal,events,get row(){return {...row};},setRow(value:any){row=value;},revoke(){current=false;},onClose(fn:()=>void){closeHook=fn;}};
}
test('reading saved rows has no signing or network action and retires admission',async()=>{
 const f=await fixture();assert.equal((await f.api.readWowRecovery(f.wallet,f.signal))[0].operation32,f.row.operation32);
 assert.deepEqual(f.events,['wasm','enter','read','close']);
});
test('each recovery gesture authorizes and re-reads the same exact current wallet row',async()=>{
 const f=await fixture();await f.api.actOnWowRecovery(f.wallet,f.row,'prepare-sign',f.signal);
 assert.deepEqual(f.events,['authorize','wasm','enter','read','resume','sign','close']);
 const stale=await fixture(),expected=stale.row;stale.setRow({...stale.row,amountAtomic:'43'});
 await assert.rejects(stale.api.actOnWowRecovery(stale.wallet,expected,'prepare-sign',stale.signal));assert.ok(!stale.events.includes('resume'));assert.equal(stale.events.at(-1),'close');
 const foreign=await fixture();await assert.rejects(foreign.api.actOnWowRecovery({},foreign.row,'prepare-sign',foreign.signal));assert.deepEqual(foreign.events,[]);
});
test('release, broadcast and selected-server check are separate and reject unsuitable rows',async()=>{
 for(const [phase,attempt,action,event] of [['PreparingStarted','none','release','release-interrupted'],['Signed','none','broadcast','broadcast'],['Signed','unknown','check','check'],['Signed','submitted','check','check'],['Signed','unknown','retry','retry'],['Signed','intent','retry','retry']] as const){
  const f=await fixture();f.setRow({...f.row,phase,attempt});await f.api.actOnWowRecovery(f.wallet,f.row,action,f.signal);
  assert.ok(f.events.includes(event));assert.ok(!f.events.includes('sign'));if(action!=='broadcast')assert.ok(!f.events.includes('broadcast'));if(action!=='retry')assert.ok(!f.events.includes('retry'));
 }
 const f=await fixture();f.setRow({...f.row,kind:'ControlledWow'});await assert.rejects(f.api.actOnWowRecovery(f.wallet,f.row,'release',f.signal));assert.deepEqual(f.events,[]);
});

test('wallet revocation during lock retirement withholds both read and action results',async()=>{
 for(const action of ['read','sign'] as const){const f=await fixture();f.onClose(()=>f.revoke());
  await assert.rejects(action==='read'?f.api.readWowRecovery(f.wallet,f.signal):f.api.actOnWowRecovery(f.wallet,f.row,'prepare-sign',f.signal),/wallet changed/);
 }
});

test('historical payment pages are explicit reads and submitted rows allow only rechecking',async()=>{
 const f=await fixture();await f.api.readWowRecovery(f.wallet,f.signal,2);assert.deepEqual(f.events,['wasm','enter','read','close']);
 f.setRow({...f.row,phase:'Signed',attempt:'submitted'});
 for(const action of ['retry','broadcast','prepare-sign','release'])await assert.rejects(f.api.actOnWowRecovery(f.wallet,f.row,action,f.signal));
 assert.ok(!f.events.includes('authorize'));
 assert.equal(await f.api.actOnWowRecovery(f.wallet,f.row,'check',f.signal),'confirmed');
 assert.ok(!f.events.includes('broadcast'));assert.ok(!f.events.includes('sign'));
});
