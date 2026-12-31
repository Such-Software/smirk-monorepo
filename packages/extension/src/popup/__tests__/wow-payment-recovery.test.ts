import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function fixture(asset:'wow'|'xmr'='wow'){
 const text=await readFile(new URL('../wow-payment-recovery.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('recovery.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const declarations=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&['readWowRecovery','actOnWowRecovery','releaseUnsignedTo'].includes(node.name?.text??'')
  ||ts.isVariableStatement(node)&&node.getText(tree).includes('UNSIGNED_PHASES'));
 const code=ts.transpileModule(declarations.map(node=>node.getText(tree).replace(/^export /,'')).join('\n')+'\nreturn {readWowRecovery,actOnWowRecovery,releaseUnsignedTo}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 let closeHook=()=>{};const wallet={},controller=new AbortController(),signal=controller.signal,events:string[]=[],reference={},admission={asset,mode:'ledger',async close(){events.push('close');closeHook();}};
 let current=true,row:any={operation32:'1'.repeat(64),planDigest32:'2'.repeat(64),kind:asset==='wow'?'OrdinaryWow':'OrdinaryXmr',phase:'Reserved',recipient:'WW',amountAtomic:'42',maxFeeAtomic:'10',feeAtomic:null,transaction32:null,attempt:'none'};
 let rows:any[]|null=null;
 const gate={async enter(value:unknown){assert.equal(value,wallet);events.push('enter');return admission;},listOrdinaryRecovery(_admission:unknown,page=0,id?:string){assert.ok(Number.isSafeInteger(page)&&page>=0);if(id!==undefined)assert.equal(id,row.operation32);events.push('read');return rows?rows.map(value=>Object.freeze({...value})):[Object.freeze({...row})];},
  async resumeOrdinary(_admission:unknown,id:string){assert.equal(id,row.operation32);events.push('resume');return reference;},
  async releaseUnsignedOrdinary(owner:unknown,expected:any){assert.equal(owner,admission);if(rows){assert.ok(rows.some(value=>value.operation32===expected.operation32));rows=rows.filter(value=>value.operation32!==expected.operation32);}else assert.deepEqual(expected,row);events.push('release');},async prepareAndSignExact(){events.push('sign');},
  async broadcastSignedOnce(){events.push('broadcast');return {state:'submitted'};},async retryOrdinarySigned(){events.push('retry');return {state:'unknown'};},async observeOrdinarySigned(){events.push('check');return {state:'confirmed'};}};
 const api=new Function('WalletKeystore','assertOperationSession','ensureWasmInit','authorizeOperation','assertPrivacySpendAdmission',code)(
  {privacySpendGateFor:(value:unknown,selected:string)=>{assert.equal(value,wallet);assert.equal(selected,asset);return gate;}},(value:unknown)=>{if(!current||value!==wallet)throw Error('wallet changed');},
  async()=>{events.push('wasm');},async()=>{events.push('authorize');},(value:unknown,received:unknown,selected:string)=>{assert.equal(value,admission);assert.equal(received,wallet);assert.equal(selected,asset);assert.equal(admission.asset,asset);});
 return {api,wallet,signal,controller,admission,events,get row(){return {...row};},setRow(value:any){row=value;},setRows(value:any[]){rows=value;},setMode(value:string){admission.mode=value;},revoke(){current=false;},onClose(fn:()=>void){closeHook=fn;}};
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
 for(const [phase,attempt,action,event] of [['PreparingStarted','none','release','release'],['Signed','none','broadcast','broadcast'],['Signed','unknown','check','check'],['Signed','submitted','check','check'],['Signed','unknown','retry','retry'],['Signed','intent','retry','retry']] as const){
  const f=await fixture();f.setRow({...f.row,phase,attempt});await f.api.actOnWowRecovery(f.wallet,f.row,action,f.signal);
  assert.ok(f.events.includes(event));assert.ok(!f.events.includes('sign'));if(action!=='broadcast')assert.ok(!f.events.includes('broadcast'));if(action!=='retry')assert.ok(!f.events.includes('retry'));
 }
 const f=await fixture();f.setRow({...f.row,kind:'ControlledWow'});await assert.rejects(f.api.actOnWowRecovery(f.wallet,f.row,'release',f.signal));assert.deepEqual(f.events,[]);
});

test('a prepared payment that was never signed can be released; a signed one cannot',async()=>{
 for(const phase of ['Reserved','PreparingStarted','Prepared','SigningStarted'] as const){
  const f=await fixture();f.setRow({...f.row,phase});await f.api.actOnWowRecovery(f.wallet,f.row,'release',f.signal);
  assert.deepEqual(f.events,['authorize','wasm','enter','read','release','close']);
 }
 const signed=await fixture();signed.setRow({...signed.row,phase:'Signed',transaction32:'3'.repeat(64)});
 await assert.rejects(signed.api.actOnWowRecovery(signed.wallet,signed.row,'release',signed.signal));assert.deepEqual(signed.events,[]);
 const inconsistent=await fixture();inconsistent.setRow({...inconsistent.row,phase:'Prepared',transaction32:'3'.repeat(64)});
 await assert.rejects(inconsistent.api.actOnWowRecovery(inconsistent.wallet,inconsistent.row,'release',inconsistent.signal));assert.deepEqual(inconsistent.events,[]);
});
test('a failed tip releases only unsigned holds for its own address',async()=>{
 const base=(await fixture()).row,tip='WWtip',other={...base,operation32:'4'.repeat(64),recipient:'WWother',phase:'Prepared'};
 for(const phase of ['Reserved','PreparingStarted','Prepared','SigningStarted'] as const){
  const f=await fixture();f.setRows([{...base,recipient:tip,phase},other]);
  assert.equal(await f.api.releaseUnsignedTo(f.wallet,'wow',tip,f.signal),true);
  assert.deepEqual(f.events.filter(event=>event==='release'),['release']);assert.ok(!f.events.includes('authorize'));
  assert.equal(f.events.filter(event=>event==='enter').length,f.events.filter(event=>event==='close').length);
 }
 const none=await fixture();none.setRows([other]);assert.equal(await none.api.releaseUnsignedTo(none.wallet,'wow',tip,none.signal),true);assert.ok(!none.events.includes('release'));
 // A signed payment to the tip address means funds may move: keep everything.
 const signed=await fixture();signed.setRows([{...base,recipient:tip,phase:'Signed',transaction32:'3'.repeat(64)},{...base,operation32:'5'.repeat(64),recipient:tip,phase:'Prepared'}]);
 assert.equal(await signed.api.releaseUnsignedTo(signed.wallet,'wow',tip,signed.signal),false);assert.ok(!signed.events.includes('release'));
 const controlled=await fixture();controlled.setRows([{...base,recipient:tip,kind:'ControlledWow',phase:'Prepared'}]);
 assert.equal(await controlled.api.releaseUnsignedTo(controlled.wallet,'wow',tip,controlled.signal),false);assert.ok(!controlled.events.includes('release'));
 const legacy=await fixture();legacy.setMode('legacy');assert.equal(await legacy.api.releaseUnsignedTo(legacy.wallet,'wow',tip,legacy.signal),false);
 const canceled=await fixture();canceled.controller.abort();assert.equal(await canceled.api.releaseUnsignedTo(canceled.wallet,'wow',tip,canceled.signal),false);assert.deepEqual(canceled.events,[]);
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

for(const asset of ['wow','xmr'] as const)test(`${asset} recovery binds admission, saved row and cancellation before effects`,async()=>{
 const f=await fixture(asset);await f.api.readWowRecovery(f.wallet,f.signal,0,asset);
 await f.api.actOnWowRecovery(f.wallet,f.row,'prepare-sign',f.signal,asset);assert.ok(f.events.includes('sign'));
 const wrong=await fixture(asset);wrong.admission.asset=asset==='wow'?'xmr':'wow';
 await assert.rejects(wrong.api.readWowRecovery(wrong.wallet,wrong.signal,0,asset));assert.ok(!wrong.events.includes('read'));assert.equal(wrong.events.at(-1),'close');
 const cross=await fixture(asset);cross.setRow({...cross.row,kind:asset==='wow'?'OrdinaryXmr':'OrdinaryWow'});
 await assert.rejects(cross.api.actOnWowRecovery(cross.wallet,cross.row,'prepare-sign',cross.signal,asset));assert.deepEqual(cross.events,[]);
 const canceled=await fixture(asset);canceled.controller.abort();
 await assert.rejects(canceled.api.readWowRecovery(canceled.wallet,canceled.signal,0,asset));
 await assert.rejects(canceled.api.actOnWowRecovery(canceled.wallet,canceled.row,'prepare-sign',canceled.signal,asset));assert.deepEqual(canceled.events,[]);
});

for (const asset of ['xmr', 'wow'] as const) {
  test(asset + ' release checks the exact authorized reservation without resuming spend authority', async () => {
    for (const phase of ['Reserved', 'PreparingStarted', 'Prepared', 'SigningStarted']) {
      const f = await fixture(asset);
      f.setRow({...f.row,phase});
      await f.api.actOnWowRecovery(f.wallet,f.row,'release',f.signal,asset);
      assert.deepEqual(f.events,['authorize','wasm','enter','read','release','close']);
    }
    for (const phase of ['Signed']) {
      const f = await fixture(asset);
      f.setRow({...f.row,phase});
      await assert.rejects(f.api.actOnWowRecovery(f.wallet,f.row,'release',f.signal,asset));
      assert.deepEqual(f.events,[]);
    }
    const f = await fixture(asset);
    const stale = f.row;
    f.setRow({...stale,phase:'SigningStarted'});
    await assert.rejects(f.api.actOnWowRecovery(f.wallet,stale,'release',f.signal,asset));
    assert.deepEqual(f.events,['authorize','wasm','enter','read','close']);
  });
}
