import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { ProtocolStoreError } from '../protocol-indexeddb';
import * as transport from '../settlement-transport';

// Actual host bodies and WeakMaps with inert native, store and SDK dependencies.
// This proves Core ordering and ownership, not native authority or browser storage.
const sourceUrl = new URL('../protocol-bridge-host.ts', import.meta.url);
const hash = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const bytes = (n: number) => new Uint8Array(32).fill(n);
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function gate() {
  let resolve!: () => void, reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  void promise.catch(() => {}); return { promise, resolve, reject };
}
function selectedBodies(source: string): string {
  const tree = ts.createSourceFile('host.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const functions = new Set(['followerAction', 'followerHash', 'followerJson', 'actualRecovery', 'wowEconomicRequest',
    'captureFollowerRecoveryAction', 'retainFollowerClaimReadReceipt', 'observeFollowerClaimCredit', 'claimFollowerRecoveryAction', 'observeFollowerRecoveryAction',
    'observeFollowerEconomicLtc', 'readFollowerRecoveryWowEvidence', 'dispatchFollowerRecoveryEffect',
    'executeFollowerRecoveryAction', 'ownFollowerWatchTerminals', 'followerWatchRefusal', 'ownedFollowerJob',
    'consumeFollowerRecoveryIssued']);
  const nodes = tree.statements.filter(node =>
    ts.isClassDeclaration(node) && node.name?.text === 'UnrelatedFollowerRelease'
    || ts.isFunctionDeclaration(node) && node.name && (functions.has(node.name.text) || node.name.text.startsWith('economic') || node.name.text.startsWith('followerEconomic'))
    || ts.isVariableStatement(node) && node.declarationList.declarations.some(row => ts.isIdentifier(row.name)
      && (row.name.text.startsWith('followerEconomic') || row.name.text === 'followerActionPins')));
  return ts.transpileModule(nodes.map(node => node.getText(tree).replace(/^export /, '')).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
}

type Action = 'observe-claim-credit' | 'observe-deposit' | 'prepare-claim' | 'dispatch-claim' | 'dispatch-wow-sweep' | 'retry-claim' | 'dispatch-refund' | 'prepare-refund';
async function model(kind: Action = 'dispatch-claim') {
  const source = await readFile(sourceUrl, 'utf8'), code = selectedBodies(source);
  const tree = ts.createSourceFile('host.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let previewKeys: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'settlementObject'
      && node.arguments[1] && ts.isArrayLiteralExpression(node.arguments[1])) {
      const keys = node.arguments[1].elements.filter(ts.isStringLiteral).map(value => value.text);
      if (keys.includes('bindingDigest32') && keys.includes('wowRequestJson')) previewKeys = keys;
    }
    ts.forEachChild(node, visit);
  }
  visit(tree); assert.ok(previewKeys.includes('metadataDigest32'));
  const originalHost = {}, childHost = {}, walletAbort = new AbortController(), actionAbort = new AbortController();
  let wall = 1000, mono = 1000, live = true, posts = 0, reads = 0;
  let finalHook: (() => void) | undefined, childHook: (() => void) | undefined;
  let bodyMode: 'resolved' | 'held' | 'missing' | 'terminal-reject' = 'resolved';
  let requestSignal: AbortSignal | undefined, grant: object | undefined;
  const terminal = gate(), entered = gate(), parentTerminals = new Set<Promise<void>>(), copies: Uint8Array[] = [];
  const wire = new Uint8Array([1, 2, 3, 4]), wireDigest = bytesToHex(sha256(wire)), localId = hash(8);
  const metadata = JSON.stringify({ c1: { operation32: hash(1) }, signedDeposit: { transaction32: hash(2), wireDigest32: hash(3) } });
  const wowRequest = JSON.stringify({ transaction32: hash(2), realGlobalIndex: null, priorHeight: null });
  const original: any = { stopped: false, claimed: true, lastOperation: 1n, generation: 1n, session: bytes(4),
    admission: { signal: walletAbort.signal }, follower: { parent: { stopped: false } }, followerJobs: new Set<Promise<unknown>>() };
  const child: any = { stopped: false, claimed: true, grant: {}, fence: bytes(5), generation: 1n,
    session: bytes(4), now: 1, deadline: 1000n, committedDigest: bytes(6), readbackDigest: bytes(6), recoveryGroup: { original },
    admission: { signal: walletAbort.signal, assertCurrent() { childHook?.(); if (child.stopped) throw new Error('child closed'); } },
    supervisor: {
      assertPublicReceiptOwner(value: object) { if (value !== child.grant || !live) throw new Error('lease lost'); },
      checkLive(value: object) { this.assertPublicReceiptOwner(value); if (BigInt(Math.floor(wall / 1000)) >= child.deadline) throw new Error('lease expired'); }
    } };
  const states = new WeakMap([[originalHost, original], [childHost, child]]);
  const newAction = (kind: Action, until: number) => Object.freeze({ kind, signal: actionAbort.signal, deadline: until, monotonicDeadline: until,
    assertCurrent() { if (actionAbort.signal.aborted || original.stopped || wall >= until || mono >= until) throw new Error('action closed'); } });
  let action = newAction(kind, 31000);
  const checkWallet = () => { if (original.stopped || walletAbort.signal.aborted) throw new Error('wallet closed'); };
  const sdk = async (read: any) => {
    assert.ok(original.followerJobs.size > 0, 'host ownership precedes SDK invocation');
    requestSignal = read.signal; entered.resolve();
    if (bodyMode !== 'missing') read.trackTerminal(bodyMode === 'terminal-reject' ? Promise.reject(new Error('PRIVATE_TERMINAL')) : bodyMode === 'held' ? terminal.promise : Promise.resolve());
  };
  const client: any = { getWalletApiStyle: () => 'namespaced',
    async request(_path: string, options: any) { posts++; await sdk(options.boundedRead); return { data: { txid: localId, ok: true } }; },
    async getWowEvidence(request: any, read: any) { reads++; await sdk(read); return { data: { transaction: request.transaction } }; } };
  const terms: any = { action: () => action, transport: { client, signal: walletAbort.signal,
    assertCurrent() { checkWallet(); const work = finalHook; finalHook = undefined; work?.(); },
    trackTerminal(p: Promise<void>) { parentTerminals.add(p); void p.catch(() => {}); } } };
  let api: any;
  const native: any = { metadata: () => metadata, ltcRequest: () => JSON.stringify({ fixed: 'ltc' }),
    previewAction(actionName: string, frame?: Uint8Array) { const value: any = { schema: 1, action: actionName,
      bindingDigest32: hash(7), metadataDigest32: bytesToHex(sha256(new TextEncoder().encode(metadata))),
      frameDigest32: frame ? bytesToHex(sha256(frame)) : null, wowRequestJson: wowRequest,
      wireDigest32: (actionName.startsWith('dispatch-') || actionName.startsWith('retry-')) ? wireDigest : null, localId: (actionName.startsWith('dispatch-') || actionName.startsWith('retry-')) ? localId : null }; return JSON.stringify(Object.fromEntries(previewKeys.map(key => [key, value[key]]))); },
    observeClaimCredit() { return JSON.stringify({schema:1,kind:'follower-ltc-claim-credit',status:'verified',transaction32:localId,wireDigest32:wireDigest,receivedAtoms:'100',feeAtoms:'1',confirmations:6,minimumConfirmations:6,chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false}); },
    async observeDeposit(cap: object) { grant = api.claimFollowerRecoveryAction(childHost, cap, kind, hash(7));
      await api.readFollowerRecoveryWowEvidence(childHost, grant, wowRequest); return metadata; },
    async prepareClaim(cap: object) { grant = api.claimFollowerRecoveryAction(childHost, cap, kind, hash(7)); return metadata; },
    async prepareRefund(cap: object) { grant = api.claimFollowerRecoveryAction(childHost, cap, kind, hash(7)); return metadata; },
    async dispatchPreparedRecovery(cap: object, name: string) { grant = api.claimFollowerRecoveryAction(childHost, cap, kind, hash(7));
      const effectKind=name.startsWith('retry-')?name.slice(6):name;
      const result = await api.dispatchFollowerRecoveryEffect(childHost, grant, effectKind, wire, wireDigest, localId); return JSON.stringify(result); },
  };
  const recovery: any = { original, host: childHost, native, signed: hash(3), busy: false };
  original.followerRecovery = recovery;
  const issuedObjects=new WeakSet<object>();
  const dependencies = {
    followerOriginVerifier:{issued(value:object){assert.ok(issuedObjects.has(value),'Only registered fixture issuance may reach cleanup work');}},
    owner(value: object) { const state = states.get(value); if (!state) throw new Error('foreign host'); return state; },
    followerTerms(state: object) { assert.equal(state, original); checkWallet(); return terms; },
    refused: () => new ProtocolStoreError('ConfirmedNotWritten', 1n, 'arguments', 'NotSubmitted'), ProtocolStoreError,
    nativeFollowerRecoveryMetadata: (value: unknown) => value,
    settlementObject(value: any, keys: string[]) {
      assert.ok(value && typeof value === 'object');
      assert.deepEqual(Object.keys(value).sort(), [...keys].sort()); return value;
    },
    canonicalJson: JSON.stringify, sha256, bytesToHex,
    sameBytes: (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]),
    copyBytes(value: Uint8Array, minimum: number, maximum = minimum) {
      assert.ok(value instanceof Uint8Array && value.length >= minimum && value.length <= maximum);
      const copy = new Uint8Array(value); copies.push(copy); return copy;
    },
    transportLtc: async (scope:any, request:any) => { if(action.kind!=='observe-claim-credit')return transport.readSettlementLtcEvidence(scope,request);reads++;scope.assertCurrent();scope.trackTerminal(Promise.resolve());scope.assertCurrent();return {data:{schema_version:1}}; }, transportWow: transport.readSettlementWowEvidence,
    sampleSettlementWowRingIndices: transport.sampleSettlementWowRingIndices,
    broadcastSettlementLtc: transport.broadcastSettlementLtc, broadcastSettlementWow: transport.broadcastSettlementWow,
    stop(state: any) { state.stopped = true; },
    Date: { now: () => wall }, performance: { now: () => mono },
  };
  api = new Function(...Object.keys(dependencies), code + `\nreturn {captureFollowerRecoveryAction,observeFollowerClaimCredit,executeFollowerRecoveryAction,
    claimFollowerRecoveryAction,dispatchFollowerRecoveryEffect,readFollowerRecoveryWowEvidence,observeFollowerRecoveryAction,
    consumeFollowerRecoveryIssued,economicIo,followerEconomicCapabilities,followerEconomicGrants};`)(...Object.values(dependencies));
  const capture = () => api.captureFollowerRecoveryAction(originalHost, kind, kind === 'prepare-claim' ? new Uint8Array([9]) : undefined);
  const start = () => { const prepared = capture(); const p: Promise<string> = api.executeFollowerRecoveryAction(originalHost, prepared.reference); void p.catch(() => {}); return p; };
  return { api, original, child, recovery, native, terms, action, originalHost, childHost, wire, wireDigest, localId,
    start, capture, terminal, entered, parentTerminals, copies, actionAbort, walletAbort,
    issued<T extends object>(value:T):T{issuedObjects.add(value);return value;},
    counts: () => ({ posts, reads }), requestSignal: () => requestSignal,
    final(work: () => void) { finalHook = work; }, childCallback(work: () => void) { childHook = work; },
    revokeChild() { live = false; }, nextAction(next: Action, at: number) { wall=mono=at; action=newAction(next,at+30000); }, advance() { wall = 31000; mono = 31000; },
    hold(mode: typeof bodyMode) { bodyMode = mode; } };
}

test('actual economic capture, capability, transport and one-shot POST preserve the original operation', async () => {
  const f = await model(); const result = JSON.parse(await f.start());
  assert.equal(result.outcome, 'submitted'); assert.equal(result.wireDigest32, f.wireDigest);
  assert.equal(f.counts().posts, 1); assert.equal(f.original.followerJobs.size, 0);
  assert.ok(f.copies.some(copy => copy.length === f.wire.length && copy.every(n => n === 0)));
});

test('third recovery writer revocation in the final transport callback prevents POST', async () => {
  const f = await model(); f.final(() => f.revokeChild());
  await assert.rejects(f.start()); assert.equal(f.counts().posts, 0);
});

test('the last dependency callback cannot cross the captured deadline and still submit', async () => {
  const f = await model(); f.final(() => f.advance());
  await assert.rejects(f.start()); assert.equal(f.counts().posts, 0);
});

test('a held economic read receives the actual action abort and stays owned until its terminal', async () => {
  const f = await model('observe-deposit'); f.hold('held');
  const pending = f.start(); await Promise.race([f.entered.promise, pending.then(() => { throw new Error('operation ended before SDK entry'); })]);
  let ended = false; void pending.then(() => { ended = true; }, () => { ended = true; });
  try {
    f.actionAbort.abort(); await turn();
    assert.equal(f.requestSignal()?.aborted, true); assert.equal(f.walletAbort.signal.aborted, false);
    assert.equal(ended, false); assert.ok(f.original.followerJobs.size > 0);
  } finally { f.terminal.resolve(); await pending.catch(() => {}); }
  await assert.rejects(pending); await turn(); assert.equal(f.original.followerJobs.size, 0);
});

test('rejected and missing terminal proofs cannot report clean economic retirement', async () => {
  for (const mode of ['terminal-reject', 'missing'] as const) {
    const f = await model('observe-deposit'); f.hold(mode); const pending = f.start();
    await Promise.race([f.entered.promise, pending.then(() => { throw new Error('operation ended before SDK entry'); })]); await turn();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await assert.rejects(Promise.race([pending, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Operation did not return its finite refusal')), 1000);
      })]), (error: unknown) => {
        assert.ok(error instanceof AggregateError);
        assert.ok(error.errors.length > 0);
        assert.ok(error.errors.every((cause: unknown) => cause instanceof ProtocolStoreError));
        // The synthetic evidence can also retain its primary validation refusal.
        // Cleanup must still add UNKNOWN, never a NotWritten retirement claim.
        const cleanup = error.errors.at(-1);
        assert.equal(cleanup.kind, 'OutcomeUnknown');
        assert.equal(cleanup.notWritten, undefined);
        assert.ok(!String(error).includes('PRIVATE_TERMINAL'));
        return true;
      });
    } finally { if (timer !== undefined) clearTimeout(timer); }
    assert.deepEqual(f.counts(), { posts: 0, reads: 1 });
    assert.equal(f.requestSignal()?.aborted, true);
    assert.ok(f.original.followerJobs.size > 0);
    for (const job of f.original.followerJobs) assert.ok(f.parentTerminals.has(job));
    // A finite outward refusal is not evidence that uncertain SDK I/O retired.
    let retired = false;
    void Promise.allSettled([...f.original.followerJobs]).then(() => { retired = true; });
    f.original.stopped = true; f.actionAbort.abort();
    await turn(); assert.equal(retired, false);
    assert.ok(f.original.followerJobs.size > 0);
  }
});

test('dispatch rejects a different retained wire or native local ID before transport', async () => {
  for (const change of ['wire', 'id'] as const) {
    const f = await model();
    f.native.dispatchPreparedRecovery = async (cap: object, name: string) => {
      const grant = f.api.claimFollowerRecoveryAction(f.childHost, cap, f.action.kind, hash(7));
      const wire = change === 'wire' ? new Uint8Array([5, 6, 7]) : f.wire;
      return f.api.dispatchFollowerRecoveryEffect(f.childHost, grant, name, wire, bytesToHex(sha256(wire)), change === 'id' ? hash(9) : f.localId);
    };
    await assert.rejects(f.start()); assert.equal(f.counts().posts, 0);
  }
});

test('owned wire copy is wiped even when synchronous digest validation refuses', async () => {
  const f = await model();
  f.native.dispatchPreparedRecovery = async (cap: object, name: string) => {
    const grant = f.api.claimFollowerRecoveryAction(f.childHost, cap, f.action.kind, hash(7));
    return f.api.dispatchFollowerRecoveryEffect(f.childHost, grant, name, f.wire, 'invalid', f.localId);
  };
  await assert.rejects(f.start()); assert.equal(f.counts().posts, 0);
  const copied = f.copies.filter(copy => copy.length === f.wire.length);
  assert.ok(copied.length > 0); assert.ok(copied.every(copy => copy.every(n => n === 0)));
});


test('a consumed dispatch grant still allows observation but never a second transaction POST', async () => {
  const f = await model();
  f.native.dispatchPreparedRecovery = async (cap: object, name: string) => {
    const grant = f.api.claimFollowerRecoveryAction(f.childHost, cap, f.action.kind, hash(7));
    const result = await f.api.dispatchFollowerRecoveryEffect(f.childHost, grant, name, f.wire, f.wireDigest, f.localId);
    f.api.observeFollowerRecoveryAction(f.childHost, grant);
    await assert.rejects(async () => f.api.dispatchFollowerRecoveryEffect(f.childHost, grant, name, f.wire, f.wireDigest, f.localId));
    return JSON.stringify(result);
  };
  assert.equal(JSON.parse(await f.start()).outcome, 'submitted'); assert.equal(f.counts().posts, 1);
});

test('the final dependency callback cannot replace an admitted native method', async () => {
  const f = await model(); f.final(() => { f.native.metadata = () => '{}'; });
  await assert.rejects(f.start()); assert.equal(f.counts().posts, 0);
});

test('issued wrapper cleanup preserves issue, late-return, locator and create failures', async () => {
  const f = await model(); const primary = new Error('PRIMARY'), cleanup = new Error('CLEANUP');
  let freed = 0, used = 0;
  await assert.rejects(f.api.consumeFollowerRecoveryIssued(async () => { throw primary; }, async () => { used++; }), error => error === primary);
  assert.equal(freed, 0); assert.equal(used, 0);
  for (const phase of ['late', 'locator', 'create'] as const) {
    freed = 0; const issued = { free() { freed++; }, locator() { if (phase === 'locator') throw primary; return 'fixed'; }, async create() { throw primary; } };
    await assert.rejects(f.api.consumeFollowerRecoveryIssued(async () => f.issued(issued), async (value: typeof issued) => {
      if (phase === 'late') throw primary; value.locator(); return value.create();
    }), error => error === primary); assert.equal(freed, 1);
  }
  await assert.rejects(f.api.consumeFollowerRecoveryIssued(async () => f.issued({ free() { throw cleanup; } }), async () => { throw primary; }), (error: any) => {
    assert.ok(error instanceof AggregateError); assert.deepEqual(error.errors, [primary, cleanup]); return true;
  });
});

test('successful issuance returns its exact native result and reports a free failure separately', async () => {
  const f = await model(); const created = {}, cleanup = new Error('CLEANUP'); let freed = 0;
  assert.equal(await f.api.consumeFollowerRecoveryIssued(async () => f.issued({ free() { freed++; } }), async () => created), created);
  assert.equal(freed, 1);
  await assert.rejects(f.api.consumeFollowerRecoveryIssued(async () => f.issued({ free() { throw cleanup; } }), async () => created), (error: any) => {
    assert.ok(error instanceof AggregateError); assert.deepEqual(error.errors, [cleanup]); return true;
  });
});

test('foreign issuance never reaches use or a caller-provided native free method',async()=>{
 const f=await model();let used=false,freed=false;
 await assert.rejects(f.api.consumeFollowerRecoveryIssued(async()=>({free(){freed=true;}}),async()=>{used=true;}));
 assert.equal(used,false);assert.equal(freed,false);
});

test('actual follower host derives a claim result only from its captured native owner without dispatch',async()=>{
 const f=await model('observe-claim-credit');const result=await f.api.observeFollowerClaimCredit(f.originalHost);
 assert.equal(result.state,'verified');assert.equal(result.transaction32,f.localId);assert.equal(result.financialAuthority,false);
 assert.deepEqual(f.counts(),{posts:0,reads:1});assert.equal(f.original.followerJobs.size,0);assert.equal(f.recovery.busy,false);
});
test('claim observation refuses native identity substitution and stale owners',async()=>{
 const f=await model('observe-claim-credit');const original=f.native.observeClaimCredit;f.native.observeClaimCredit=()=>original().replace(f.localId,hash(99));
 const result=await f.api.observeFollowerClaimCredit(f.originalHost);assert.equal(result.state,'unknown');assert.equal(f.counts().posts,0);
 const g=await model('observe-claim-credit');g.final(()=>g.revokeChild());await assert.rejects(g.api.observeFollowerClaimCredit(g.originalHost));assert.equal(g.counts().posts,0);
});

test('exact follower retry passes one captured wire to its fixed transport',async()=>{
 const f=await model('retry-claim');const result=JSON.parse(await f.start());assert.equal(result.wireDigest32,f.wireDigest);assert.equal(f.counts().posts,1);
});
test('refund preparation claims its fixed action without a POST',async()=>{
 const f=await model('prepare-refund');await f.start();assert.equal(f.counts().posts,0);
});
test('refund broadcast accepts only the fixed captured transaction',async()=>{
 const f=await model('dispatch-refund');const result=JSON.parse(await f.start());assert.equal(result.wireDigest32,f.wireDigest);assert.equal(f.counts().posts,1);
});

test('late retry transport completion cannot start another POST or report success after owner abort',async()=>{
 const f=await model('retry-claim');f.hold('held');const pending=f.start();await Promise.race([f.entered.promise,pending.then(()=>{throw Error('early');})]);
 f.actionAbort.abort();await turn();assert.equal(f.counts().posts,1);assert.ok(f.original.followerJobs.size>0);f.terminal.resolve();await assert.rejects(pending);await turn();assert.equal(f.counts().posts,1);assert.equal(f.original.followerJobs.size,0);
});

test('an unrelated native claim preview produces no capability or chain read and leaves the owner usable',async()=>{
 const f=await model('prepare-claim'), preview=f.native.previewAction;
 f.native.previewAction=()=> 'unrelated-release';
 assert.throws(f.capture,/does not match/);assert.equal(f.original.stopped,false);
 assert.deepEqual(f.counts(),{posts:0,reads:0});assert.ok(f.copies.at(-1)!.every(byte=>byte===0));
 f.native.previewAction=preview;await f.start();assert.equal(f.original.stopped,false);
});

test('the original signed BTC claim remains observable after the one-hour recovery writer expires', async () => {
  const f = await model('dispatch-claim');
  f.child.deadline = 3601n;
  await f.start();
  f.nextAction('dispatch-claim', 3602000);
  assert.throws(() => f.capture());
  f.nextAction('observe-claim-credit', 3602000);
  f.native.previewAction = () => { throw new Error('Expired economic actor'); };
  const result = await f.api.observeFollowerClaimCredit(f.originalHost);
  assert.equal(result.state, 'verified');
  assert.equal(result.transaction32, f.localId);
  assert.equal(result.financialAuthority, false);
  assert.deepEqual(f.counts(), { posts: 1, reads: 1 });
  f.walletAbort.abort();
  await assert.rejects(async () => f.api.observeFollowerClaimCredit(f.originalHost));
  assert.equal(f.counts().reads, 1);
});
