import {privacySpendKind} from '../wow-spend-ledger-record';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import * as ts from 'typescript';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import type { LwsUnspent, LwsRandomOuts } from '../../chain/types';
import { selectFollowerWowInputs, buildFollowerWowPlan, followerWowSourceOutputs, normalizeFollowerWowDecoys } from '../wow-follower-plan';
import { fetchDecoyRings } from '../../decoy-ring';
import { ApiClient, type BoundedReadOptions } from '../../api/client';
import { createWalletLwsMethods } from '../../api/wallet-lws';
import { ownOrdinaryXmrDecoyRead } from '../../api/ordinary-xmr-decoy-read';
import { OrdinaryPrivacyQueryRefusal, WowLedgerRefusal, allWowLedgerRows, wowSpendPlanDigest, validateWowLedgerSnapshot, assertWowBroadcastTransition } from '../wow-spend-ledger-record';
const point=(n:number)=>bytesToHex(ed25519.ExtendedPoint.BASE.multiply(BigInt(n)).toRawBytes());
function fixture(){
 const source:LwsUnspent={per_byte_fee:10,fee_mask:100,outputs:[0,1].map(i=>({amount:'10000',public_key:point(i+1),tx_pub_key:point(i+10),index:i,global_index:i+1,height:100,rct:point(i+20),spend_key_images:[],subaddr_index:{major:0,minor:i}}))};
 const keyImages=new Map(source.outputs.map((row,i)=>[row.public_key,point(i+30)]));
 const random:LwsRandomOuts={outputs:Array.from({length:63},(_,i)=>({global_index:i+100,public_key:point(i+100),rct:point(i+200)}))};
 const identity={walletPublicSpend32:point(80),walletPublicView32:point(81),changeAddress:'WW'};
 const payment={address:'XX',amount:'15000',negotiatedRatePer1000:'10000',maxFee:'1000'};
 return {source,keyImages,random,identity,payment};
}
test('fixed selection uses canonical amount+cap, all holds and deterministic full22 rings',()=>{
 const f=fixture(),selected=selectFollowerWowInputs(f.source,f.keyImages,new Set(),f.payment);
 const a=buildFollowerWowPlan(selected,f.random,f.identity,f.payment),b=buildFollowerWowPlan(selected,{outputs:[...f.random.outputs]},f.identity,f.payment);
 assert.equal(wowSpendPlanDigest(a.plan),wowSpendPlanDigest(b.plan));assert.equal(a.queryDigest32,b.queryDigest32);
 assert.equal(a.plan.recipient.amount,'15000');assert.equal(a.plan.maxFee,'1000');assert.equal(a.plan.feeRate,'10');assert.equal(a.plan.feeMask,'100');
 const real=new Set(a.plan.inputs.map(row=>row.globalIndex)),decoys=new Set<string>();
 for(const input of a.plan.inputs){assert.equal(input.ring.length,22);assert.equal(input.ring.filter(row=>row.globalIndex===input.globalIndex).length,1);
  for(let i=1;i<input.ring.length;i++)assert.ok(BigInt(input.ring[i-1]!.globalIndex)<BigInt(input.ring[i]!.globalIndex));
  for(const member of input.ring)if(member.globalIndex!==input.globalIndex){assert.ok(!real.has(member.globalIndex));assert.ok(!decoys.has(member.globalIndex));decoys.add(member.globalIndex);}}
 assert.throws(()=>selectFollowerWowInputs(f.source,f.keyImages,new Set(f.keyImages.values()),f.payment));
 const spent=structuredClone(f.source);spent.outputs[0]!.spend_key_images=[f.keyImages.get(spent.outputs[0]!.public_key)!];assert.throws(()=>selectFollowerWowInputs(spent,f.keyImages,new Set(),f.payment));
});
test('quote units use checked decimal1000, mask is distinct, total cap is independent',()=>{
 const f=fixture();assert.throws(()=>selectFollowerWowInputs(f.source,f.keyImages,new Set(),{...f.payment,negotiatedRatePer1000:'9999'}));
 assert.throws(()=>selectFollowerWowInputs(f.source,f.keyImages,new Set(),{...f.payment,maxFee:'10001'}));
 const exact=selectFollowerWowInputs(f.source,f.keyImages,new Set(),f.payment);assert.equal(exact.feeRate,'10');assert.equal(exact.feeMask,'100');
 for(const value of [NaN,Infinity,1.5,Number.MAX_SAFE_INTEGER+1,-1,0])for(const field of ['per_byte_fee','fee_mask']as const)
  assert.throws(()=>selectFollowerWowInputs({...f.source,[field]:value},f.keyImages,new Set(),f.payment));
});
test('unsafe source precision, malformed points, duplicate ownership and subaddress fields refuse',()=>{
 const f=fixture();
 const changes=[(v:LwsUnspent)=>{v.outputs[0]!.global_index=Number.MAX_SAFE_INTEGER+1;},(v:LwsUnspent)=>{v.outputs[0]!.amount='010000';},
  (v:LwsUnspent)=>{v.outputs[0]!.public_key='00'.repeat(32);},(v:LwsUnspent)=>{v.outputs[0]!.rct='01';},
  (v:LwsUnspent)=>{v.outputs[0]!.subaddr_index={major:-1,minor:0};},(v:LwsUnspent)=>{v.outputs[1]!.global_index=v.outputs[0]!.global_index;},
  (v:LwsUnspent)=>{v.outputs[1]!.public_key=v.outputs[0]!.public_key;}];
 for(const change of changes){const source=structuredClone(f.source);change(source);assert.throws(()=>selectFollowerWowInputs(source,f.keyImages,new Set(),f.payment));}
 let touched=false;const row={...f.source.outputs[0]!};Object.defineProperty(row,'amount',{get(){touched=true;throw new Error('synthetic getter');}});
 assert.throws(()=>selectFollowerWowInputs({...f.source,outputs:[row]},f.keyImages,new Set(),f.payment));assert.equal(touched,false);
});
test('both source paths require an explicit subaddress index and accept primary', () => {
 const f=fixture();
 assert.deepEqual(followerWowSourceOutputs(f.source)[0]!.subaddr_index, {major:0,minor:0});
 assert.deepEqual(selectFollowerWowInputs(f.source,f.keyImages,new Set(),f.payment).inputs[0]!.subaddress,{major:0,minor:0});
 delete f.source.outputs[0]!.subaddr_index;
 const refusesMissing = (error: unknown) => error instanceof WowLedgerRefusal && error.cause === 'follower_source_schema';
 assert.throws(()=>followerWowSourceOutputs(f.source),refusesMissing);
 assert.throws(()=>selectFollowerWowInputs(f.source,f.keyImages,new Set(),f.payment),refusesMissing);
});
test('decoy collisions never introduce other real inputs, short or conflicting rings',()=>{
 const f=fixture(),selection=selectFollowerWowInputs(f.source,f.keyImages,new Set(),f.payment);
 const real=f.source.outputs.map(row=>({global_index:row.global_index,public_key:row.public_key,rct:row.rct}));
 const result=buildFollowerWowPlan(selection,{outputs:[...real,f.random.outputs[0]!,...f.random.outputs]},f.identity,f.payment);assert.equal(result.plan.inputs.length,2);
 assert.throws(()=>buildFollowerWowPlan(selection,{outputs:f.random.outputs.slice(0,21)},f.identity,f.payment));
 assert.throws(()=>buildFollowerWowPlan(selection,{outputs:[f.random.outputs[0]!,{...f.random.outputs[0]!,public_key:point(900)},...f.random.outputs]},f.identity,f.payment));
 const changed=buildFollowerWowPlan(selection,{outputs:[...f.random.outputs].reverse()},f.identity,f.payment);assert.notEqual(result.queryDigest32,changed.queryDigest32);
});

test('fixed ordinary wallet planner holds follower inputs and builds exact ordinary and sweep plans', async () => {
 const f=fixture(),events:string[]=[];
 const wallet={keys:{wow:{privateViewKey:new Uint8Array(32).fill(1),privateSpendKey:new Uint8Array(32).fill(2),publicSpendKey:hexToBytes(point(80)),publicViewKey:hexToBytes(point(81))}},addresses:{wow:'WW'}};
 const session={gate:{asset:'wow'},wallet,excluded:new Set<string>(),current(){events.push('current');}};
 const query=await actualLedgerFunction('queryOrdinaryPlan',{
  ordinaryQuery:async (_session:unknown,kind:string)=>{events.push(kind);return kind==='outputs'?f.source:f.random;},
  followerWowSourceOutputs: (await import('../wow-follower-plan')).followerWowSourceOutputs,
  monero:{deriveOutputKeyImage:(_view:string,_spend:string,_tx:string,index:number)=>JSON.stringify({success:true,data:point(index+30)})},
  selectFollowerWowInputs,buildFollowerWowPlan,normalizeFollowerWowDecoys,fetchDecoyRings,bytesToHex,WOW_LEDGER_MAX_INPUTS:64,
  exactOrdinarySweepPlan:(_session:unknown,plan:unknown)=>{events.push('quote');return plan;},
  ordinaryFee:(count:number)=>BigInt(count*1000),fail:(cause:string)=>{throw new WowLedgerRefusal(cause);}
 });
 const normal=await query(session,'XX',15000n,false,new Set<string>());
 assert.equal(normal.recipient.amount,'15000');assert.equal(normal.inputs.length,2);
 assert.ok(events.includes('decoys'));assert.ok(!events.includes('quote'));
 events.length=0;session.excluded.add(point(30));
 await assert.rejects(query(session,'XX',15000n,false,new Set<string>()),WowLedgerRefusal);
 assert.equal(events.includes('decoys'),false,'held follower input refuses before requesting decoys');
 session.excluded.clear();
 const sweep=await query(session,'XX',0n,true,new Set<string>());
 assert.equal(sweep.inputs.length,2);assert.equal(sweep.recipient.amount,'18000');assert.equal(events.at(-1),'quote');
});


test('actual ordinary planner replenishes duplicate-heavy samples for a 30-input Max and normal send', async () => {
 const source:LwsUnspent={per_byte_fee:10,fee_mask:100,outputs:Array.from({length:30},(_,i)=>({
  amount:'1322',public_key:point(i+1),tx_pub_key:point(i+100),index:i,global_index:1000+i,height:100,
  rct:point(i+200),spend_key_images:[],subaddr_index:{major:0,minor:0}}))};
 const decoyKey=point(900),decoyCommitment=point(901);
 const wallet={keys:{wow:{privateViewKey:new Uint8Array(32).fill(1),privateSpendKey:new Uint8Array(32).fill(2),publicSpendKey:hexToBytes(point(800)),publicViewKey:hexToBytes(point(801))}},addresses:{wow:'WW'}};
 for(const sweep of [true,false]){
  const requests:number[]=[];let revoked=false;
  const session={gate:{asset:'wow'},wallet,excluded:new Set<string>(),current(){if(revoked)throw new WowLedgerRefusal('routing_changed');}};
  const query=await actualLedgerFunction('queryOrdinaryPlan',{
   ordinaryQuery:async (_session:unknown,kind:string,_view:string,count:number)=>{
    if(kind==='outputs')return source;requests.push(count);
    return {outputs:Array.from({length:count},(_,i)=>({global_index:requests.length===1?9000+i%400:10400+i,public_key:decoyKey,rct:decoyCommitment}))};
   },followerWowSourceOutputs:(await import('../wow-follower-plan')).followerWowSourceOutputs,
   monero:{deriveOutputKeyImage:(_view:string,_spend:string,_tx:string,index:number)=>JSON.stringify({success:true,data:point(index+300)})},
   selectFollowerWowInputs,buildFollowerWowPlan,normalizeFollowerWowDecoys,fetchDecoyRings,bytesToHex,WOW_LEDGER_MAX_INPUTS:64,
   exactOrdinarySweepPlan:(_session:unknown,plan:unknown)=>plan,
   ordinaryFee:(count:number)=>BigInt(count),fail:(cause:string)=>{throw new WowLedgerRefusal(cause);}
  });
  const plan=await query(session,'XX',sweep?0n:39000n,sweep,new Set<string>());
  assert.equal(plan.inputs.length,source.outputs.length);assert.ok(requests.length>1&&requests.length<=3);
  assert.ok(requests.every(count=>count===21*(source.outputs.length+1)));
  const real=new Set(source.outputs.map(row=>String(row.global_index))),used=new Set<string>();
  for(const input of plan.inputs){assert.equal(input.ring.length,22);
   for(const row of input.ring)if(row.globalIndex!==input.globalIndex){assert.ok(!real.has(row.globalIndex));assert.ok(!used.has(row.globalIndex));used.add(row.globalIndex);}}
  revoked=true;assert.throws(()=>session.current(),(error:unknown)=>error instanceof WowLedgerRefusal&&error.cause==='routing_changed');
 }
});

test('ordinary planner never retries malformed, conflicting, unavailable or stale decoy evidence', async () => {
 const f=fixture();
 const wallet={keys:{wow:{privateViewKey:new Uint8Array(32).fill(1),privateSpendKey:new Uint8Array(32).fill(2),publicSpendKey:hexToBytes(point(80)),publicViewKey:hexToBytes(point(81))}},addresses:{wow:'WW'}};
 for(const kind of ['malformed','conflicting','conflicting_retry','unavailable','stale','stale_retry','deficient'] as const){
  let calls=0,revoked=false;const session={gate:{asset:'wow'},wallet,excluded:new Set<string>(),current(){if(revoked)throw new WowLedgerRefusal('routing_changed');}};
  const query=await actualLedgerFunction('queryOrdinaryPlan',{
   ordinaryQuery:async (_session:unknown,which:string)=>{
    if(which==='outputs')return f.source;calls++;
    if(kind==='unavailable')throw new WowLedgerRefusal('ordinary_query_unavailable');
    if(kind==='stale'||kind==='stale_retry'&&calls===2){revoked=true;return f.random;}
    if(kind==='stale_retry')return {outputs:[f.random.outputs[0]!]};
    if(kind==='conflicting_retry')return {outputs:[calls===1?f.random.outputs[0]!:{...f.random.outputs[0]!,public_key:point(900)}]};
    if(kind==='malformed')return {outputs:[{...f.random.outputs[0]!,public_key:'00'.repeat(32)}]};
    if(kind==='conflicting')return {outputs:[f.random.outputs[0]!,{...f.random.outputs[0]!,public_key:point(900)}]};
    return {outputs:[f.random.outputs[0]!]};
   },followerWowSourceOutputs:(await import('../wow-follower-plan')).followerWowSourceOutputs,
   monero:{deriveOutputKeyImage:(_view:string,_spend:string,_tx:string,index:number)=>JSON.stringify({success:true,data:point(index+30)})},
   selectFollowerWowInputs,buildFollowerWowPlan,normalizeFollowerWowDecoys,fetchDecoyRings,bytesToHex,WOW_LEDGER_MAX_INPUTS:64,
   ordinaryFee:(count:number)=>BigInt(count*1000),fail:(cause:string)=>{throw new WowLedgerRefusal(cause);}
  });
  await assert.rejects(query(session,'XX',15000n,false,new Set<string>()),WowLedgerRefusal);
  assert.equal(calls,kind==='deficient'?3:kind==='stale_retry'||kind==='conflicting_retry'?2:1);
 }
});


async function actualLedgerFunction(name:string,dependencies:Record<string,unknown>={}){
 dependencies={privacySpendKind,...dependencies};
 if(name==='queryOrdinaryPlan')dependencies.ordinaryFundingOutputs=await actualLedgerFunction('ordinaryFundingOutputs',dependencies);
 const source=await readFile(new URL('../wow-spend-ledger.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(value=>ts.isFunctionDeclaration(value)&&value.name?.text===name);
 assert.ok(node&&ts.isFunctionDeclaration(node));
 const js=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return new Function(...Object.keys(dependencies),js+';return '+name)(...Object.values(dependencies));
}
const terminalDeferred=()=>{let resolve!:()=>void,reject!:(reason:unknown)=>void;const promise=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const terminalTurn=()=>new Promise<void>(yes=>setImmediate(yes));
test('actual WOW I/O owner retains missing and rejected terminal uncertainty',async()=>{
 const own=await actualLedgerFunction('ownWowBoundedIo',{WowLedgerRefusal});
 const missing={tasks:new Set<Promise<void>>()},io=own(missing);
 const failure=await io.finish(true);assert.ok(failure.some((error:unknown)=>error instanceof WowLedgerRefusal&&error.cause==='io_terminal_unobserved'));
 let closed=false;void Promise.allSettled([...missing.tasks]).then(()=>{closed=true;});await terminalTurn();assert.equal(closed,false);
 const rejected={tasks:new Set<Promise<void>>()},bad=own(rejected);bad.trackTerminal(Promise.reject(false));
 assert.deepEqual(await bad.finish(true),[false]);assert.ok(rejected.tasks.size>0);
 const uninvoked={tasks:new Set<Promise<void>>()},safe=own(uninvoked);assert.deepEqual(await safe.finish(false),[]);assert.equal(uninvoked.tasks.size,0);
});
test('actual WOW I/O owner waits held terminal before admission retirement can be clean',async()=>{
 const own=await actualLedgerFunction('ownWowBoundedIo',{WowLedgerRefusal}),session={tasks:new Set<Promise<void>>()},io=own(session),held=terminalDeferred();
 io.trackTerminal(held.promise);let finished=false,closed=false;
 const finish=io.finish(true).then((errors:unknown[])=>{finished=true;assert.deepEqual(errors,[]);});
 const close=Promise.allSettled([...session.tasks]).then(()=>{closed=true;});
 await terminalTurn();assert.equal(finished,false);assert.equal(closed,false);
 held.resolve();await finish;await close;assert.equal(closed,true);assert.equal(session.tasks.size,0);
});
test('ordinary WOW query refuses a changed wallet or backend before using returned outputs',async()=>{
 const own=await actualLedgerFunction('ownWowBoundedIo',{WowLedgerRefusal});
 const query=await actualLedgerFunction('ordinaryQuery',{OrdinaryPrivacyQueryRefusal,ownWowBoundedIo:own,fail:(cause:string)=>{throw new WowLedgerRefusal(cause);}});
 for(const cause of ['wallet_changed','routing_changed']){
  let finish!:()=>void,changed=false,returned=false;
  const response=new Promise<{data:LwsUnspent}>(yes=>{finish=()=>yes({data:fixture().source});});
  const provider={};
  const session={gate:{asset:'wow'},tasks:new Set<Promise<void>>(),deadline:Date.now()+30000,monotonicDeadline:performance.now()+30000,signal:new AbortController().signal,
   wallet:{addresses:{wow:'WW'}},provider,current(){if(changed)throw new WowLedgerRefusal(cause);},
   listOutputs:async (_address:string,_view:string,options:{trackTerminal:(p:Promise<void>)=>void})=>{options.trackTerminal(response.then(()=>{returned=true;}));return response;},
   getRandomOutputs:async()=>{throw Error('unexpected decoy read');}};
  const pending=query(session,'outputs','view',0);
  await terminalTurn();changed=true;finish();
  await assert.rejects(pending,(error:unknown)=>error instanceof WowLedgerRefusal&&error.cause===cause);
  assert.equal(returned,true);assert.equal(session.tasks.size,0);
 }
});
test('follower XMR decoy selection reaches the backend and retires its ledger obligation in both API styles', async t => {
  const client = new ApiClient('https://backend.example.invalid/api/v1');
  const methods = createWalletLwsMethods(client);
  const signal = new AbortController().signal;
  const facts = { signal, deadline: 140_000, monotonicDeadline: 40_500 };
  const ownWowBoundedIo = await actualLedgerFunction('ownWowBoundedIo', { WowLedgerRefusal });
  const query = await actualLedgerFunction('followerQuery', {
    ownWowBoundedIo, ownOrdinaryXmrDecoyRead, api: client, followerFacts: () => facts,
    Date: { now: () => 100_000 }, performance: { now: () => 500 },
    fail: (cause: string): never => { throw new WowLedgerRefusal(cause); },
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    new Response(JSON.stringify({ amount_outs: [{ outputs: [] }], outputs: [] })));
  for (const style of ['namespaced', 'flat'] as const) {
    client.setWalletApiStyle(style);
    const session = {
      signal, gate: { asset: 'xmr' }, deadline: facts.deadline, monotonicDeadline: facts.monotonicDeadline,
      tasks: new Set(), provider: {},
      getRandomOutputs(count: number, options: BoundedReadOptions) {
        assert.equal(options.timeoutMs, style === 'namespaced' ? 30_000 : 10_000);
        return methods.getRandomOuts('xmr', count, options);
      },
    };
    const before = fetch.mock.callCount();
    await query(session, {}, 'decoys', '', 30);
    assert.equal(fetch.mock.callCount(), before + 1);
    assert.equal(session.tasks.size, 0);
  }
});
test('ordinary XMR decoy reads use the remaining owned clock budget on their real transport', async t => {
  const client = new ApiClient('https://backend.example.invalid/api/v1');
  client.setWalletApiStyle('namespaced');
  const methods = createWalletLwsMethods(client);
  const signal = new AbortController().signal;
  const requests: Array<{ path: string; body: unknown }> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    requests.push({ path: new URL(url).pathname, body: JSON.parse(String(options.body)) });
    return new Response(JSON.stringify({ amount_outs: [{ outputs: [] }], outputs: [] }));
  });
  const ownWowBoundedIo = await actualLedgerFunction('ownWowBoundedIo', { WowLedgerRefusal });
  const query = await actualLedgerFunction('ordinaryQuery', {
    OrdinaryPrivacyQueryRefusal,
    ownWowBoundedIo, ownOrdinaryXmrDecoyRead, api: client,
    Date: { now: () => 100_000 }, performance: { now: () => 500 },
    fail: (cause: string): never => { throw new WowLedgerRefusal(cause); },
  });
  for (const scenario of [
    { asset: 'xmr', kind: 'decoys', wall: 40_000, mono: 40_000, expected: 30_000 },
    { asset: 'xmr', kind: 'decoys', wall: 30_000, mono: 30_000, expected: 30_000, buckets: 65 },
    { asset: 'xmr', kind: 'decoys', wall: 30_000, mono: 30_000, expected: 30_000, buckets: 66 },
    { asset: 'xmr', kind: 'decoys', wall: 24_000, mono: 29_000, expected: 24_000 },
    { asset: 'xmr', kind: 'decoys', wall: 28_000, mono: 21_000, expected: 21_000 },
    { asset: 'xmr', kind: 'decoys', wall: 5_000, mono: 29_000, expected: 5_000 },
    { asset: 'xmr', kind: 'outputs', wall: 29_000, mono: 29_000, expected: 10_000 },
    { asset: 'wow', kind: 'decoys', wall: 29_000, mono: 29_000, expected: 10_000 },
    { asset: 'xmr', kind: 'decoys', wall: 29_000, mono: 29_000, expected: 10_000, flat: true },
    { asset: 'xmr', kind: 'decoys', wall: 0, mono: 29_000, expected: 0 },
    { asset: 'xmr', kind: 'decoys', wall: 29_000, mono: 0, expected: 0 },
  ] as const) {
    const { asset, kind, wall, mono, expected } = scenario;
    const flat = 'flat' in scenario;
    client.setWalletApiStyle(flat ? 'flat' : 'namespaced');
    const check = (options: BoundedReadOptions) => {
      assert.equal(options.timeoutMs, expected);
      assert.equal(options.maxResponseBytes, 1024 * 1024);
      assert.equal(options.signal, signal);
    };
    const session = {
      gate: { asset }, deadline: 100_000 + wall, monotonicDeadline: 500 + mono, signal,
      current() {}, tasks: new Set(), provider: {}, wallet: { addresses: { xmr: 'fixture' } },
      async getRandomOutputs(count: number, options: BoundedReadOptions) {
        check(options);
        if (expected > 10_000) {
          const copied = await methods.getRandomOuts(asset, count, { ...options });
          assert.equal(copied.code, 'BOUNDED_INVALID_OPTIONS');
        }
        return methods.getRandomOuts(asset, count, options);
      },
      listOutputs(address: string, key: string, options: BoundedReadOptions) {
        check(options);
        return methods.getUnspentOuts(asset, address, key, options);
      },
    };
    const buckets = 'buckets' in scenario ? scenario.buckets : 2;
    const count = (asset === 'xmr' ? 15 : 21) * buckets;
    const before = requests.length;
    if (!expected) {
      await assert.rejects(query(session, kind, 'view', count),
        (error: unknown) => error instanceof WowLedgerRefusal && error.cause === 'operation_lifetime_or_module_changed');
      assert.equal(requests.length, before);
      continue;
    }
    if (buckets === 66) {
      await assert.rejects(query(session, kind, 'view', count),
        (error: unknown) => error instanceof WowLedgerRefusal && error.cause === 'ordinary_query_unavailable');
      assert.equal(session.tasks.size, 0);
      assert.equal(requests.length, before);
      continue;
    }
    await query(session, kind, 'view', count);
    assert.equal(requests.length, before + 1);
    if (kind === 'decoys') {
      assert.deepEqual(requests.at(-1), flat
        ? { path: '/api/v1/wallet/lws/decoys', body: { asset, count } }
        : { path: '/api/v1/wallet/lws/random_outs', body: { asset, count: asset === 'xmr' ? 15 : 21, amounts: Array(buckets).fill('0') } });
    } else assert.equal(requests.at(-1)?.path, '/api/v1/wallet/lws/unspent_outs');
    assert.equal(session.tasks.size, 0);
  }
});

test('actual follower-query finalizer keeps falsy primary distinct from missing terminal cleanup',async()=>{
 const source=await readFile(new URL('../wow-spend-ledger.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true);
 const fn=tree.statements.find(value=>ts.isFunctionDeclaration(value)&&value.name?.text==='followerQuery');assert.ok(fn&&ts.isFunctionDeclaration(fn)&&fn.body);
 const statements=fn.body.statements;const start=statements.findIndex(value=>ts.isVariableStatement(value)&&value.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text==='cleanup'));
 assert.ok(start>=0);const tail=statements.slice(start,start+3).map(value=>value.getText(tree)).join(' ');
 const js=ts.transpileModule(tail,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const run=new (Object.getPrototypeOf(async function(){}).constructor)('io','invoked','caught','primary',js);
 const own=await actualLedgerFunction('ownWowBoundedIo',{WowLedgerRefusal});
 for(const primary of [undefined,false,new Error('synthetic first')]){
  const session={gate:{asset:'wow'},tasks:new Set<Promise<void>>()},io=own(session);
  await assert.rejects(run(io,true,true,primary),error=>{assert.ok(error instanceof AggregateError);assert.equal(error.errors[0],primary);assert.ok(error.errors.some((value:unknown)=>value instanceof WowLedgerRefusal));return true;});
  assert.ok(session.tasks.size>0);
 }
});


test('actual readonly operation query rejects copied and foreign wallet/admission/ref without exposing bytes',async()=>{
 const f=fixture(),selection=selectFollowerWowInputs(f.source,f.keyImages,new Set(),f.payment),plan=buildFollowerWowPlan(selection,f.random,f.identity,f.payment).plan;
 const wallet={fingerprint:'1'.repeat(64)},foreignWallet={fingerprint:wallet.fingerprint},gate={asset:'wow'},foreignGate={asset:'wow'},reference={type:'wow-spend-operation'},foreignReference={...reference};
 let revoked=false;const current=()=>{if(revoked)throw new WowLedgerRefusal('admission_revoked');};
 const admission={mode:'ledger',assertCurrent:current},foreignAdmission={...admission};
 const authority={session32:'2'.repeat(64),walletGeneration:1,providerGeneration:1,clientGeneration:1,backendIdentity32:'3'.repeat(64),url:'https://fixture.invalid',dialect:'namespaced',fence:'4'.repeat(64),reservationRevision:1,validUntil:'1999999999'};
 const row={id32:'5'.repeat(64),kind:'FollowerWow',purpose:{schema:1,bindingDigest32:'6'.repeat(64),targetDigest32:'7'.repeat(64),recoveryPolicyDigest32:'8'.repeat(64),baseCapsuleDigest32:'9'.repeat(64),queryDigest32:'a'.repeat(64)},phase:'Signed',plan,planDigest32:wowSpendPlanDigest(plan),signed:{wireHex:'abcd',txid:'b'.repeat(64),wireDigest32:'c'.repeat(64),attempts:[]},preparation:null};
 const session={gate:{asset:'wow'},wallet,gate,current,snapshot:{namespace:'d'.repeat(64),genesis:'e'.repeat(64),revision:1,operations:[row]},authority:()=>({...authority})};
 const admissions=new WeakMap<object,unknown>([[admission,wallet]]),sessions=new WeakMap<object,unknown>([[admission,session]]),operationRefs=new WeakMap<object,unknown>([[reference,{session,id:row.id32}]]);
 const fail=(cause:string)=>{throw new WowLedgerRefusal(cause);};
 const assertAdmission=await actualLedgerFunction('assertWowSpendAdmission',{admissions,fail});
 const operationRow=await actualLedgerFunction('operationRow',{operationRefs,allWowLedgerRows,fail}),operationSummary=await actualLedgerFunction('operationSummary');
 const WalletKeystore={privacySpendGateFor:(value:unknown,asset:unknown)=>{assert.equal(asset,'wow');return value===wallet?gate:foreignGate;}};
 const query=await actualLedgerFunction('assertOwnedOperation',{assertWowSpendAdmission:assertAdmission,sessions,WalletKeystore,operationRow,operationSummary,fail});
 const view=query(wallet,admission,reference);assert.equal(view.kind,'FollowerWow');assert.equal(view.purpose.queryDigest32,row.purpose.queryDigest32);assert.equal(view.operation32,row.id32);
 assert.equal(Object.hasOwn(view,'wireHex'),false);assert.equal(Object.hasOwn(view,'recipeHex'),false);assert.ok(!JSON.stringify(view).includes('abcd'));
 for(const args of [[foreignWallet,admission,reference],[wallet,foreignAdmission,reference],[wallet,admission,foreignReference]])assert.throws(()=>query(...args));
 session.authority=()=>{revoked=true;return {...authority};};assert.throws(()=>query(wallet,admission,reference));
});
test('actual follower ref guard refuses copied refs/bindings before the real host consumer',async()=>{
 const session={followerBindings:new Map()},binding={type:'native-follower-wow-funding'},reference={},row={id32:'1'.repeat(64),kind:'FollowerWow',plan:{asset:'wow'}};
 const sentinel=Object.freeze({source:'real-host-not-yet-integrated'});let hostReached=false;
 const guard=await actualLedgerFunction('requireFollowerReference',{fail:(cause:string)=>{throw new WowLedgerRefusal(cause);},followerRow:()=>{hostReached=true;throw sentinel;}});
 session.followerBindings.set(row.id32,{binding,reference});
 for(const args of [[session,row,{...reference},binding,'prepare'],[session,row,reference,{...binding},'sign'],[session,{...row,kind:'OrdinaryWow'},reference,binding,'broadcast']]){
  assert.throws(()=>guard(...args),error=>error instanceof WowLedgerRefusal);assert.equal(hostReached,false);
 }
 assert.throws(()=>guard(session,row,reference,binding,'prepare'),error=>error===sentinel);assert.equal(hostReached,true);
 // No positive native/Core binding is minted by this private-map guard model.
});


test('actual persistence refuses purpose downgrade or missing binding before codec or storage',async()=>{
 const f=fixture(),selection=selectFollowerWowInputs(f.source,f.keyImages,new Set(),f.payment),plan=buildFollowerWowPlan(selection,f.random,f.identity,f.payment).plan;
 const purpose={schema:1,bindingDigest32:'1'.repeat(64),targetDigest32:'2'.repeat(64),recoveryPolicyDigest32:'3'.repeat(64),baseCapsuleDigest32:'4'.repeat(64),queryDigest32:'5'.repeat(64)};
 const row={id32:'6'.repeat(64),kind:'FollowerWow',purpose,phase:'Reserved',plan,planDigest32:wowSpendPlanDigest(plan),preparation:null,signed:null,observation:null,
  authorityHistory:[{session32:'7'.repeat(64),walletGeneration:1,providerGeneration:1,clientGeneration:1,backendIdentity32:'8'.repeat(64),url:'https://fixture.invalid',dialect:'namespaced',fence:'9'.repeat(64),reservationRevision:1,validUntil:'1999999999'}]};
 const snapshot={schema:1,namespace:'a'.repeat(64),genesis:'b'.repeat(64),revision:1,fence:'9'.repeat(64),operations:[row]};
 const persist=await actualLedgerFunction('persistOperationSnapshot',{validateWowLedgerSnapshot,assertWowBroadcastTransition,allWowLedgerRows,
  canonicalJson:(value:unknown)=>JSON.stringify(value),fail:(cause:string)=>{throw new WowLedgerRefusal(cause);}});
 for(const next of [{...row,kind:'OrdinaryWow',purpose:undefined},{...row,purpose:{...purpose,targetDigest32:'c'.repeat(64)}},{...row,phase:'PreparingStarted'}]){
  const changed={...next};if(changed.kind==='OrdinaryWow')Reflect.deleteProperty(changed,'purpose');let privateWork=false;
  const session={current(){},snapshot,codec:{namespace:snapshot.namespace,seal(){privateWork=true;throw new Error('unexpected codec');}},database:{compareReplace(){privateWork=true;throw new Error('unexpected storage');}}};
  await assert.rejects(persist(session,{...snapshot,revision:2,operations:[changed]}),error=>error instanceof WowLedgerRefusal);assert.equal(privateWork,false);
 }
});
test('actual native operation refuses absent original association before any custody getter',async()=>{
 const fail=(cause:string)=>{throw new WowLedgerRefusal(cause);};
 const followerRow=await actualLedgerFunction('followerRow',{fail});
 const native=await actualLedgerFunction('nativeOperation',{followerRow});
 let privateRead=false;const session={current(){},followerBindings:new Map(),get wallet(){privateRead=true;throw new Error('unexpected custody');}};
 for(const kind of ['prepare','sign','validate-preparation','validate-signed']){
  assert.throws(()=>native(session,kind,{id32:'1'.repeat(64),kind:'FollowerWow',plan:{asset:'wow'},phase:kind==='validate-signed'?'Signed':'Reserved'}),error=>error instanceof WowLedgerRefusal);
  assert.equal(privateRead,false);
 }
});

test('ordinary query failures identify both coins and stages before signing without backend details', async () => {
  const ownWowBoundedIo = await actualLedgerFunction('ownWowBoundedIo', { WowLedgerRefusal });
  const query = await actualLedgerFunction('ordinaryQuery', {
    OrdinaryPrivacyQueryRefusal, ownWowBoundedIo, api: { getWalletApiStyle: () => 'flat' },
  });
  for (const asset of ['wow', 'xmr']) {
    for (const stage of ['outputs', 'decoys']) {
      for (const [code, status, reason] of [
        ['BOUNDED_TIMEOUT', undefined, 'timeout'], ['BOUNDED_HTTP_ERROR', 401, 'authentication'],
        ['BOUNDED_HTTP_ERROR', 429, 'rate-limited'], ['BOUNDED_HTTP_ERROR', 503, 'server'],
        ['LWS_INVALID_RANDOM_OUTS', undefined, 'invalid-response'], ['unknown', undefined, 'unavailable'],
      ] as const) {
        let calls = 0;
        function refuse(...args: unknown[]) {
          (args.at(-1) as BoundedReadOptions).trackTerminal!(Promise.resolve());
          calls++;
          return { error: 'private fixture detail', code, status };
        }
        const session = {
          gate: { asset }, current() {}, tasks: new Set(), provider: {}, wallet: { addresses: {} },
          deadline: Date.now() + 10000, monotonicDeadline: performance.now() + 10000,
          listOutputs: stage === 'outputs' ? refuse : undefined, getRandomOutputs: stage === 'decoys' ? refuse : undefined,
        };
        await assert.rejects(query(session, stage, 'fixture', 21), (error: unknown) => {
          assert.ok(error instanceof OrdinaryPrivacyQueryRefusal);
          assert.equal(error.reason, reason);
          assert.equal(error.stage, stage);
          assert.equal(error.asset, asset);
          assert.equal(error.cause, 'ordinary_query_unavailable');
          assert.ok(error.message.includes(asset.toUpperCase()));
          assert.ok(error.message.startsWith(`No ${asset.toUpperCase()} was sent. `));
          assert.ok(!error.message.includes('private fixture detail'));
          return true;
        });
        assert.equal(calls, 1);
        assert.equal(session.tasks.size, 0);
      }
    }
  }
});
