import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { BASICSWAP_DEFAULT_RELAYS } from '../relay-presets';
import { nativePairFromAssets } from '../chain-pair';
import { SmirkApi } from '../../../api/index';
import type { ApiResponse, BoundedReadOptions } from '../../../api/client';
import { broadcastSettlementLtc, broadcastSettlementWow, dispatchSettlementWire, readSettlementLtcEvidence,
  discoverSettlementWowDeposits, readSettlementWowEvidence, readSettlementWowSweepEvidence, registerSettlementWowWatch, sampleSettlementWowRingIndices, settlementWowEvidenceFailure,
  type SettlementTransportScope, type LtcEvidenceRequest } from '../settlement-transport';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() { let resolve!: () => void; return { promise: new Promise<void>(r => { resolve = r; }), resolve: () => resolve() }; }
class Client extends SmirkApi {
  calls: Array<{ path: string; body: Record<string, unknown>; read: BoundedReadOptions }> = [];
  reply: unknown; error: string | undefined; terminal = deferred(); track = true;
  afterRequest = () => {};
  allowLwsApiCacheDefault = false;
  constructor() { super('https://selected.invalid/api/v1'); this.setWalletApiStyle('namespaced'); }
  override async request<T>(path: string, options: RequestInit & { boundedRead?: BoundedReadOptions } = {}): Promise<ApiResponse<T>> {
    const read = options.boundedRead!;
    read.assertCurrent?.(); assert.equal(options.method, 'POST'); assert.equal(options.redirect, 'error');
    assert.equal(read.timeoutMs, ['/wallet/lws/wow_watch', '/wallet/lws/xmr_watch'].includes(path) ? 20_000 : 10_000); assert.ok(read.maxResponseBytes <= 8 * 1024 * 1024);
    this.calls.push({ path, body: JSON.parse(String(options.body)), read });
    if (this.track) (read as BoundedReadOptions & { trackTerminal(terminal: Promise<void>): void }).trackTerminal(this.terminal.promise);
    this.afterRequest();
    return this.error ? { error: this.error } : { data: this.reply as T };
  }
  async registerWowSwapWatch(request: Record<string, unknown>, read: BoundedReadOptions) {
    return this.request<Record<string, unknown>>('/wallet/lws/wow_watch', { method: 'POST', redirect: 'error', body: JSON.stringify(request), boundedRead: read });
  }
  async getWowEvidence(request: Record<string, unknown>, read: BoundedReadOptions) {
    return this.request<Record<string, unknown>>('/wallet/lws/wow_evidence', { method: 'POST', redirect: 'error', body: JSON.stringify(request), boundedRead: read });
  }
}
function fixture() {
  const client = new Client(), abort = new AbortController(), terminals: Promise<void>[] = []; let current = true;
  const scope: SettlementTransportScope = { client, signal: abort.signal,
    assertCurrent() { if (!current) throw new Error('fixture authority lost'); }, trackTerminal(value) { terminals.push(value); } };
  return { client, scope, abort, terminals, revoke: () => { current = false; } };
}
function ltcRequest(): LtcEvidenceRequest { return { lock_txid: hash('lock'), refund_txid: hash('refund'), claim_txid: hash('claim'),
  lock_script_pubkey: '0020' + hash('lock-script'), refund_script_pubkey: '0020' + hash('refund-script') }; }
function source(r: LtcEvidenceRequest) { return { schema_version: 1, source_id: hash('selected-source'),
  tip: { height: '30', hash: hash('tip'), headers: Array.from({ length: 11 }, (_, i) => ({ height: String(20 + i), hex: '00'.repeat(80) })) },
  prior_anchor: null, lock: null, refund: null, claim: null,
  unspent: { lock: { script_pubkey: r.lock_script_pubkey, rows: [{ transaction: r.lock_txid, index: '0', height: '20', value: '18446744073709551615' }] },
    refund: { script_pubkey: r.refund_script_pubkey, rows: [] } } }; }

test('fixed LTC source preserves decimal precision and refuses unknown schema or rounded rows', async () => {
  const f = fixture(), r = ltcRequest(); f.client.reply = source(r);
  const good = await readSettlementLtcEvidence(f.scope, r);
  assert.equal(good.data?.unspent.lock.rows[0]?.value, '18446744073709551615');
  assert.equal(f.client.calls[0]?.path, '/wallet/utxo/ltc_evidence');
  for (const value of [Number.MAX_SAFE_INTEGER + 1, '01', '-1', '18446744073709551616']) {
    const invalid = source(r); (invalid.unspent.lock.rows[0] as unknown as Record<string, unknown>).value = value;
    f.client.reply = invalid; assert.ok((await readSettlementLtcEvidence(f.scope, r)).error);
  }
  f.client.reply = { ...source(r), ready: true }; assert.ok((await readSettlementLtcEvidence(f.scope, r)).error);
  f.client.terminal.resolve();
});

test('fixed recovery evidence requires the exact pair and rejects legacy or aliased responses', async () => {
  const f=fixture(), legacy=ltcRequest(), r={...legacy,refund_spend_txid:hash('refund-spend'),swipe_txid:hash('swipe')};
  f.client.reply=source(legacy);
  assert.ok((await readSettlementLtcEvidence(f.scope,r)).error);
  const recovery={...source(r),refund_spend:null,swipe:null};
  f.client.reply=recovery;
  assert.ok((await readSettlementLtcEvidence(f.scope,r)).data);
  assert.deepEqual(f.client.calls.at(-1)?.body,r);
  // Legacy requests retain their exact body and reject unsolicited new roles.
  assert.ok((await readSettlementLtcEvidence(f.scope,legacy)).error);
  f.client.reply=source(legacy);
  assert.ok((await readSettlementLtcEvidence(f.scope,legacy)).data);
  assert.deepEqual(f.client.calls.at(-1)?.body,legacy);
  const transaction=(id:string)=>({transaction:id,raw:'00',inclusion:null,birth_previous_headers:[]});
  f.client.reply={...recovery,refund_spend:transaction(r.refund_spend_txid),swipe:transaction(r.swipe_txid)};
  assert.equal((await readSettlementLtcEvidence(f.scope,r)).data?.refund_spend?.transaction,r.refund_spend_txid);
  for(const changed of [
    {...recovery,refund_spend:transaction(r.claim_txid)},
    {...recovery,swipe:transaction(r.refund_spend_txid)},
    {...recovery,refund_spend:undefined},
    {...recovery,swipe:undefined},
    {...recovery,refund_spend:{...transaction(r.refund_spend_txid),birth_previous_headers:[{height:'1',hex:'00'.repeat(80)}]}},
  ]) {
    f.client.reply=changed;assert.ok((await readSettlementLtcEvidence(f.scope,r)).error);
  }
  const before=f.client.calls.length;
  for(const changed of [
    {...legacy,refund_spend_txid:r.refund_spend_txid},
    {...legacy,swipe_txid:r.swipe_txid},
    ...[r.lock_txid,r.refund_txid,r.claim_txid,r.refund_spend_txid].map(swipe_txid=>({...r,swipe_txid})),
    {...r,refund_spend_txid:'malformed'},
  ]) assert.ok((await readSettlementLtcEvidence(f.scope,changed)).error);
  assert.equal(f.client.calls.length,before);
  f.client.terminal.resolve();
});

test('recovery evidence preserves prior anchor and refuses authority loss before result exposure', async () => {
  const f=fixture(),r={...ltcRequest(),refund_spend_txid:hash('refund-spend'),swipe_txid:hash('swipe'),
    prior_tip_height:'20',prior_tip_hash:hash('prior-tip')};
  const reply={...source(r),prior_anchor:{height:r.prior_tip_height,hash:r.prior_tip_hash,hex:'00'.repeat(80)},
    refund_spend:null,swipe:null};
  f.client.reply=reply;
  assert.ok((await readSettlementLtcEvidence(f.scope,r)).data);
  f.client.reply={...reply,prior_anchor:{...reply.prior_anchor,hash:hash('reorg')}};
  assert.ok((await readSettlementLtcEvidence(f.scope,r)).error);
  f.client.reply=reply;f.client.afterRequest=f.revoke;
  assert.ok((await readSettlementLtcEvidence(f.scope,r)).error);
  let retired=false;void Promise.all(f.terminals).then(()=>{retired=true;});await turn();assert.equal(retired,false);
  f.client.terminal.resolve();await turn();assert.equal(retired,true);
});

test('exact broadcast POST has no automatic retry, no extra private fields and exact local txid', async () => {
  const f = fixture(), wire = randomBytes(64), id = hash('transaction'); f.client.reply = { txid: id };
  assert.ok((await broadcastSettlementLtc(f.scope, wire, id)).data);
  assert.deepEqual(f.client.calls[0]?.body, { asset: 'ltc', tx_hex: wire.toString('hex') });
  f.client.reply = { txid: hash('other-transaction') }; assert.ok((await broadcastSettlementLtc(f.scope, wire, id)).error);
  f.client.error = 'untrusted secret-shaped error body'; const before = f.client.calls.length;
  const result = await broadcastSettlementWow(f.scope, wire); assert.ok(result.error);
  assert.ok(!result.error.includes('secret-shaped')); assert.equal(f.client.calls.length, before + 1);
  f.client.terminal.resolve();
});

test('outward acknowledgement or unknown does not mark pending HTTP cleanup terminal', async () => {
  const f = fixture(); f.client.reply = { ok: true };
  assert.ok((await broadcastSettlementWow(f.scope, randomBytes(32))).data);
  let terminal = false; void Promise.all(f.terminals).then(() => { terminal = true; }); await turn(); assert.equal(terminal, false);
  f.client.terminal.resolve(); await turn(); assert.equal(terminal, true);
  const stale = fixture(); stale.client.track = false; stale.client.reply = { ok: true };
  assert.ok((await broadcastSettlementWow(stale.scope, randomBytes(32))).error);
  await assert.rejects(Promise.all(stale.terminals),/Settlement I\/O retirement unavailable/);
});

test('authority revocation after response refuses acknowledgement and watch always wipes its view buffer', async () => {
  const f = fixture(), view = randomBytes(32);
  f.client.reply = { preparation_digest: hash('preparation'), address: 'W'.repeat(97), restore_origin: 10,
    start_height: 10, scanned_height: 20, tip_height: 20, tip_hash: hash('tip') };
  f.client.afterRequest = f.revoke;
  const result = await registerSettlementWowWatch(f.scope, { preparation_digest: hash('preparation'), address: 'W'.repeat(97), joint_view_key: view, restore_origin: 10 });
  assert.ok(result.error); assert.ok(view.every(byte => byte === 0));
  const before = f.client.calls.length; assert.ok((await readSettlementWowEvidence(f.scope, { transaction: hash('tx') })).error);
  assert.equal(f.client.calls.length, before); f.client.terminal.resolve();
});

test('weighted sampler uses the fixed existing source and rejects partial duplicate real or unsafe indices', async () => {
  const f = fixture(); const good = Array.from({ length: 21 }, (_, i) => ({ global_index: 100 + i }));
  const reply = (outputs: unknown[]) => ({ asset: 'wow', amount_outs: [{ amount: '0', outputs }] });
  f.client.reply = reply(good); const result = await sampleSettlementWowRingIndices(f.scope, 7);
  assert.deepEqual(result.data?.ring_indices, [7, ...good.map(v => v.global_index)]);
  assert.deepEqual(f.client.calls[0]?.body, { asset: 'wow', count: 21, amounts: ['0'] });
  for (const outputs of [good.slice(1), [...good.slice(1), good[1]], [...good.slice(1), { global_index: 7 }],
    [...good.slice(1), { global_index: Number.MAX_SAFE_INTEGER + 1 }]]) {
    f.client.reply = reply(outputs); assert.ok((await sampleSettlementWowRingIndices(f.scope, 7)).error);
  }
  f.client.terminal.resolve();
});

class Socket extends EventTarget {
  static instances: Socket[] = []; sent: string[] = []; closeCalled = false;
  constructor(readonly url: string) { super(); Socket.instances.push(this); }
  send(value: string) { this.sent.push(value); }
  close() { this.closeCalled = true; }
  open() { this.dispatchEvent(new Event('open')); }
  receive(value: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
  closed() { this.dispatchEvent(new Event('close')); }
}
function eventWire(expiration=String(Math.floor(Date.now()/1000)+600)) {
  const id = hash('synthetic-event');
  const text = '{ "id":"' + id + '", "pubkey":"' + hash('synthetic-public-key') + '", "sig":"' + 'a'.repeat(128) +
    '", "kind":4859, "created_at":100, "tags":[["t","bsx"],["expiration","' + expiration + '"]], "content":"fixed encrypted frame" }';
  return { id, text, wire: new TextEncoder().encode(text) };
}
test('relay framing preserves the exact signed JSON bytes and waits for actual close separately', async () => {
  const saved = globalThis.WebSocket; globalThis.WebSocket = Socket as unknown as typeof WebSocket; Socket.instances = [];
  try {
    const f = fixture(), event = eventWire();
    const pending = dispatchSettlementWire(f.scope, 'msg5', event.wire, event.id, ['wss://selected.invalid']);
    const socket = Socket.instances[0]!; socket.open(); await turn();assert.equal(socket.sent[0], '["EVENT",' + event.text + ']');
    socket.receive(['OK', hash('other-id'), true]);
    socket.receive(['OK', event.id, true]);
    assert.equal((await pending).outcome, 'submitted'); assert.ok(socket.closeCalled);
    let terminal = false; void Promise.all(f.terminals).then(() => { terminal = true; }); await turn(); assert.equal(terminal, false);
    socket.closed(); await turn(); assert.equal(terminal, true);
  } finally { globalThis.WebSocket = saved; }
});
test('settlement dispatch accepts all five stock relays and rejects a sixth before opening sockets', async () => {
  const saved = globalThis.WebSocket;
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  Socket.instances = [];
  try {
    const f = fixture(), event = eventWire();
    const overLimit = [...BASICSWAP_DEFAULT_RELAYS, 'wss://overflow.invalid/'];
    assert.equal((await dispatchSettlementWire(f.scope, 'msg5', event.wire, event.id, overLimit)).outcome, 'unknown');
    assert.equal(Socket.instances.length, 0);
    const pending = dispatchSettlementWire(f.scope, 'msg5', event.wire, event.id, BASICSWAP_DEFAULT_RELAYS);
    assert.deepEqual(Socket.instances.map(socket => socket.url), BASICSWAP_DEFAULT_RELAYS);
    for (const socket of Socket.instances) {
      socket.open();
      socket.receive(['OK', event.id, true]);
      socket.closed();
    }
    assert.equal((await pending).outcome, 'submitted');
    await Promise.all(f.terminals);
  } finally { globalThis.WebSocket = saved; }
});

test('relay scope loss and invalid route selection never trigger resign fallback or untracked reopen', async () => {
  const saved = globalThis.WebSocket; globalThis.WebSocket = Socket as unknown as typeof WebSocket; Socket.instances = [];
  try {
    const f = fixture(), event = eventWire();
    for (const urls of [[], ['ws://remote.invalid'], ['ws://localhost:1234'], ['wss://user:password@selected.invalid'], ['wss://selected.invalid', 'wss://selected.invalid/']]) {
      assert.equal((await dispatchSettlementWire(f.scope, 'msg4', event.wire, event.id, urls)).outcome, 'unknown');
    }
    assert.equal(Socket.instances.length, 0);
    const pending = dispatchSettlementWire(f.scope, 'msg4', event.wire, event.id, ['ws://127.0.0.1:1234']);
    const socket = Socket.instances[0]!; f.revoke(); socket.open(); assert.equal((await pending).outcome, 'unknown');
    assert.equal(socket.sent.length, 0); assert.ok(socket.closeCalled); socket.closed();
    assert.equal(Socket.instances.length, 1);
  } finally { globalThis.WebSocket = saved; }
});

test('socket-open delay crossing the retained signed expiration refuses physical send', async () => {
  const saved=globalThis.WebSocket;globalThis.WebSocket=Socket as unknown as typeof WebSocket;Socket.instances=[];
  try {
    const f=fixture(),expiration=Math.floor(Date.now()/1000)+2,event=eventWire(String(expiration));
    const pending=dispatchSettlementWire(f.scope,'msg5',event.wire,event.id,['wss://selected.invalid']);
    const socket=Socket.instances[0]!;assert.ok(socket);
    await new Promise(resolve=>setTimeout(resolve,Math.max(1,expiration*1000-Date.now()+20)));
    socket.open();assert.equal((await pending).outcome,'unknown');assert.equal(socket.sent.length,0);assert.ok(socket.closeCalled);socket.closed();
  }finally{globalThis.WebSocket=saved;}
});

function sampledSweep(drawIndices:(indices:number[])=>number[]=indices=>indices){
 const f=fixture(),transaction=hash('actual-deposit'),indices=[7,...Array.from({length:21},(_,i)=>100+i)];let reads=0;
 const evidence=()=>{
  const ring=indices.map((global_index,i)=>({global_index,key:hash('key'+i),commitment:hash('mask'+i),transaction:i===0?transaction:hash('tx'+i),height:i===0?50:97,unlocked_report:true}));
  return{schema_version:1 as const,transaction,transaction_blob:'00',inclusion_height:50,output_indices:[7],tip_height:100,tip_hash:hash('tip'),blocks:[],outputs:[{...ring[0]!}],ring};
 };
 let change=(value:ReturnType<typeof evidence>,_read:number)=>value;
 f.client.afterRequest=()=>{const path=f.client.calls.at(-1)!.path;f.client.reply=path==='/wallet/lws/random_outs'?{asset:'wow',amount_outs:[{amount:'0',outputs:drawIndices(indices.slice(1)).map(global_index=>({global_index}))}]}:change(evidence(),++reads);};
 return{...f,transaction,evidence,setChange(fn:typeof change){change=fn;},read:()=>readSettlementWowSweepEvidence(f.scope,{transaction},7)};
}
test('sweep screening accepts Wownero four-block decoys and keeps the complete weighted draw',async()=>{
 const f=sampledSweep();const r=await f.read();assert.ok(r.data);assert.equal(r.data.ring[1]?.height,97);
 assert.ok(f.client.calls.every(c=>['/wallet/lws/random_outs','/wallet/lws/wow_evidence'].includes(c.path)));
 assert.deepEqual(f.client.calls[0]?.body,{asset:'wow',count:21,amounts:['0']});f.client.terminal.resolve();
});
test('a complete weighted draw containing the real index is discarded whole within the three-draw budget',async()=>{
 let draws=0;
 const f=sampledSweep(indices=>++draws===1?[7,...indices.slice(1)]:indices);
 const result=await f.read();
 assert.ok(result.data);
 assert.equal(draws,2);
 assert.deepEqual(f.client.calls.map(row=>row.path),['/wallet/lws/random_outs','/wallet/lws/random_outs','/wallet/lws/wow_evidence']);
 f.client.terminal.resolve();

 const repeated=sampledSweep(indices=>[7,...indices.slice(1)]);
 assert.equal(settlementWowEvidenceFailure(await repeated.read()),'wow-evidence-ring-real-index');
 assert.equal(repeated.client.calls.length,3);
 assert.ok(repeated.client.calls.every(row=>row.path==='/wallet/lws/random_outs'));
 repeated.client.terminal.resolve();

 for(const malformed of [(indices:number[])=>[7,7,...indices.slice(2)],(indices:number[])=>[7,NaN,...indices.slice(2)],(indices:number[])=>[7,...indices.slice(2)]]){
  const bad=sampledSweep(malformed);
  assert.equal(settlementWowEvidenceFailure(await bad.read()),'wow-evidence-schema');
  assert.equal(bad.client.calls.length,1);
  bad.client.terminal.resolve();
 }
});
test('XMR redraws its exact 15-member sample and stops immediately if the original scope ends',async()=>{
 for(const revoke of [false,true]){
  const f=fixture(),scope={...f.scope,pair:nativePairFromAssets('btc','xmr')};
  f.client.afterRequest=()=>{
   const call=f.client.calls.at(-1)!;
   assert.equal(call.path,'/wallet/lws/random_outs');
   assert.deepEqual(call.body,{asset:'xmr',count:15,amounts:['0']});
   f.client.reply={asset:'xmr',amount_outs:[{amount:'0',outputs:Array.from({length:15},(_,global_index)=>({global_index}))}]};
   if(revoke)f.revoke();
  };
  const result=await readSettlementWowSweepEvidence(scope,{transaction:hash('xmr-funded-output')},7);
  assert.equal(settlementWowEvidenceFailure(result),revoke?'wow-evidence-scope-or-transport':'wow-evidence-ring-real-index');
  assert.equal(f.client.calls.length,revoke?1:3);
  f.client.terminal.resolve();
 }
});
test('ineligible decoy draws are replaced whole before preparation, and exhaustion remains explicit',async()=>{
 for(const modify of [(v:ReturnType<ReturnType<typeof sampledSweep>['evidence']>)=>{v.ring[1]!.height=98;},
  (v:ReturnType<ReturnType<typeof sampledSweep>['evidence']>)=>{v.ring[1]!.unlocked_report=false;},
  (v:ReturnType<ReturnType<typeof sampledSweep>['evidence']>)=>{v.ring[1]!.key=v.ring[2]!.key;}]){
  const f=sampledSweep();f.setChange((v,n)=>{if(n===1)modify(v);return v;});const r=await f.read();assert.ok(r.data);
  assert.ok(f.client.calls.filter(c=>c.path==='/wallet/lws/random_outs').length>1);f.client.terminal.resolve();
 }
 const f=sampledSweep();f.setChange(v=>{v.ring[1]!.unlocked_report=false;return v;});const r=await f.read();
 assert.equal(settlementWowEvidenceFailure(r),'wow-evidence-proof-ring-locked');
 assert.ok(f.client.calls.length<=6);assert.ok(!f.client.calls.some(c=>/submit|broadcast/.test(c.path)));f.client.terminal.resolve();
});
test('unknown source and real-input disagreement stop without fishing for another ring',async()=>{
 for(const modify of [(v:ReturnType<ReturnType<typeof sampledSweep>['evidence']>)=>{v.ring[0]!.key=hash('changed-real');},
  (v:ReturnType<ReturnType<typeof sampledSweep>['evidence']>)=>{v.ring[1]!.height=101;},
  (v:ReturnType<ReturnType<typeof sampledSweep>['evidence']>)=>{v.ring[1]!.commitment='missing';},
  (v:ReturnType<ReturnType<typeof sampledSweep>['evidence']>)=>{v.ring[0]!.unlocked_report=false;v.outputs[0]!.unlocked_report=false;}]){
  const f=sampledSweep();f.setChange(v=>{modify(v);return v;});assert.ok((await f.read()).error);
  assert.equal(f.client.calls.filter(c=>c.path==='/wallet/lws/random_outs').length,1);f.client.terminal.resolve();
 }
 const f=sampledSweep();f.setChange(v=>{f.revoke();return v;});assert.ok((await f.read()).error);assert.ok(f.client.calls.length<=2);f.client.terminal.resolve();
});


test('BTC native evidence validates its asset and preserves the exact strict DTO without the envelope marker', async () => {
  const f = fixture(), r = ltcRequest(), body = source(r);
  const scope = {...f.scope, pair: nativePairFromAssets('btc', 'xmr')};
  try {
    const envelope = {...body, asset: 'btc'}; f.client.reply = envelope;
    const result = await readSettlementLtcEvidence(scope, r);
    assert.deepEqual(result.data, body);
    assert.equal(Object.hasOwn(result.data!, 'asset'), false);
    assert.equal(envelope.asset, 'btc');
    assert.equal(f.client.calls.at(-1)?.path, '/wallet/utxo/btc_evidence');
    for (const asset of [undefined, 'ltc', 'xmr']) {
      f.client.reply = {...body, ...(asset === undefined ? {} : {asset})};
      assert.ok((await readSettlementLtcEvidence(scope, r)).error);
    }
    f.client.reply = {...body, asset: 'btc', unexpected: true};
    assert.ok((await readSettlementLtcEvidence(scope, r)).error);
    f.client.reply = envelope;
    assert.ok((await readSettlementLtcEvidence(f.scope, r)).error);
    f.client.reply = body;
    assert.equal((await readSettlementLtcEvidence(f.scope, r)).data, body);
  } finally { f.client.terminal.resolve(); }
});

function privacySource(transaction: string) {
  return {schema_version: 1, transaction, transaction_blob: '00', inclusion_height: 10,
    output_indices: [1], tip_height: 20, tip_hash: hash('privacy-tip'),
    blocks: [{height: 10, hash: hash('privacy-block'), blob: '00'}],
    outputs: [{global_index: 1, key: hash('public-key'), commitment: hash('commitment'),
      transaction, height: 10, unlocked_report: true}], ring: []};
}
test('XMR native evidence projects only the validated asset marker while raw API evidence retains it', async () => {
  const f = fixture(), request = {transaction: hash('privacy-tx')}, body = privacySource(request.transaction);
  const scope = {...f.scope, pair: nativePairFromAssets('btc', 'xmr')};
  f.client.allowLwsApiCacheDefault = true;
  try {
    const envelope = {...body, asset: 'xmr'}; f.client.reply = envelope;
    const result = await readSettlementWowEvidence(scope, request);
    assert.deepEqual(result.data, body);
    assert.equal(Object.hasOwn(result.data!, 'asset'), false);
    assert.equal(envelope.asset, 'xmr');
    assert.equal(f.client.calls.at(-1)?.path, '/wallet/lws/xmr_evidence');
    const raw = await f.client.getPrivacyEvidence('xmr', request, f.client.calls.at(-1)!.read);
    assert.equal(raw.data, envelope);
    f.client.reply = {...envelope, unexpected: true};
    const extra = await readSettlementWowEvidence(scope, request);
    assert.deepEqual(extra.data, {...body, unexpected: true});
    for (const asset of [undefined, 'wow', 'btc']) {
      f.client.reply = {...body, ...(asset === undefined ? {} : {asset})};
      assert.ok((await readSettlementWowEvidence(scope, request)).error);
    }
    f.client.reply = envelope;
    assert.ok((await readSettlementWowEvidence(f.scope, request)).error);
    f.client.reply = body;
    assert.equal((await readSettlementWowEvidence(f.scope, request)).data, body);
    f.client.reply = envelope; f.client.track = false;
    assert.ok((await readSettlementWowEvidence(scope, request)).error);
    await assert.rejects(Promise.all(f.terminals));
  } finally { f.client.terminal.resolve(); }
});

test('XMR native Watch strips only its validated marker, keeps raw API acknowledgement and wipes caller buffers', async () => {
  const f = fixture(), request = {preparation_digest: hash('preparation'), address: '4'.repeat(95), restore_origin: 10};
  const body = {...request, start_height: 10, scanned_height: 20, tip_height: 20, tip_hash: hash('tip'), registration_id: hash('registration')};
  const scope = {...f.scope, pair: nativePairFromAssets('ltc', 'xmr')};
  f.client.allowLwsApiCacheDefault = true;
  const watch = async (selected: SettlementTransportScope) => {
    const view = randomBytes(32);
    const result = await registerSettlementWowWatch(selected, {...request, joint_view_key: view});
    assert.ok(view.every(byte => byte === 0)); return result;
  };
  try {
    const envelope = {...body, asset: 'xmr'}; f.client.reply = envelope;
    const result = await watch(scope);
    assert.deepEqual(result.data, body);
    assert.equal(Object.hasOwn(result.data!, 'asset'), false);
    assert.equal(envelope.asset, 'xmr');
    assert.equal(f.client.calls.at(-1)?.path, '/wallet/lws/xmr_watch');
    const raw = await f.client.registerPrivacySwapWatch('xmr', {...request, joint_view_key: '01'.repeat(32)}, f.client.calls.at(-1)!.read);
    assert.equal(raw.data, envelope);
    for (const asset of [undefined, 'wow', 'btc']) {
      f.client.reply = {...body, ...(asset === undefined ? {} : {asset})};
      assert.ok((await watch(scope)).error);
    }
    f.client.reply = {...envelope, scanned_height: 9}; assert.ok((await watch(scope)).error);
    f.client.reply = envelope; assert.ok((await watch(f.scope)).error);
    f.client.reply = body; assert.equal((await watch(f.scope)).data, body);
    f.client.reply = envelope; f.client.afterRequest = f.revoke;
    assert.ok((await watch(scope)).error);
  } finally { f.client.terminal.resolve(); }
});

function discoveryRequest(){return {preparation_digest:hash('preparation'),address:'W'.repeat(97),joint_view_key:new Uint8Array(32).fill(7),restore_origin:10};}
test('deposit discovery uses only selected bounded LWS read and returns deduplicated unverified IDs',async()=>{
 const f=fixture(),r=discoveryRequest();f.client.reply={outputs:[{tx_hash:hash('a')},{tx_hash:hash('a')},{tx_hash:hash('b')}]};
 const result=await discoverSettlementWowDeposits(f.scope,r);
 assert.deepEqual(result.data,{schema:1,preparationDigest32:r.preparation_digest,candidates:[hash('a'),hash('b')].sort(),verified:false});
 assert.ok(r.joint_view_key.every(n=>n===0));assert.equal(f.client.calls.length,1);
 const request=f.client.calls[0]!;assert.match(request.path,/unspent/);assert.deepEqual(request.body,{asset:'wow',address:r.address,view_key:'07'.repeat(32)});
 assert.equal(request.read.maxResponseBytes,64*1024);f.client.terminal.resolve();await Promise.all(f.terminals);
});
test('deposit discovery rejects invalid or excessive candidate metadata without admitting or dispatching',async()=>{
 for(const outputs of [[{}],[{tx_hash:'AB'.repeat(32)}],Array.from({length:65},()=>({tx_hash:hash('a')})),Array.from({length:17},(_,i)=>({tx_hash:hash(String(i))}))]){
  const f=fixture(),r=discoveryRequest();f.client.reply={outputs};assert.ok((await discoverSettlementWowDeposits(f.scope,r)).error);assert.ok(r.joint_view_key.every(n=>n===0));f.client.terminal.resolve();
 }
});
test('deposit discovery retires keys and refuses abort, changed scope, wrong asset, missing terminal or failed backend',async()=>{
 for(const mode of ['aborted','stale-before','stale-after','wrong-asset','missing-terminal','backend-error'] as const){
  const f=fixture(),r=discoveryRequest();f.client.reply={outputs:[{tx_hash:hash('a')}]};
  if(mode==='aborted')f.abort.abort();if(mode==='stale-before')f.revoke();if(mode==='stale-after')f.client.afterRequest=f.revoke;
  if(mode==='missing-terminal')f.client.track=false;if(mode==='backend-error')f.client.error='backend unavailable';
  const scope=mode==='wrong-asset'?{...f.scope,pair:{...nativePairFromAssets('ltc','xmr'),id:'ltc-wow' as const}}:f.scope;
  assert.ok((await discoverSettlementWowDeposits(scope,r)).error);assert.ok(r.joint_view_key.every(n=>n===0));
  assert.ok(f.client.calls.length<=1);f.client.terminal.resolve();await Promise.allSettled(f.terminals);
 }
});

test('BTC/XMR discovery keeps XMR selected through the same bounded native credential transport',async()=>{
 const f=fixture(),r=discoveryRequest();f.client.reply={outputs:[{tx_hash:hash('xmr-candidate')}]};
 const scope={...f.scope,pair:nativePairFromAssets('btc','xmr')};
 const response=await discoverSettlementWowDeposits(scope,r);
 assert.deepEqual(response.data?.candidates,[hash('xmr-candidate')]);assert.equal(response.data?.verified,false);
 assert.equal(f.client.calls[0]?.body.asset,'xmr');assert.equal(f.client.calls[0]?.body.address,r.address);assert.ok(r.joint_view_key.every(n=>n===0));
 f.client.terminal.resolve();await Promise.all(f.terminals);
});
