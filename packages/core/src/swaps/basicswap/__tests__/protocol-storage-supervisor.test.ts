import assert from 'node:assert/strict';
import test from 'node:test';
import { ProtocolStorageSupervisor, parseStorageRequest, type ProtocolAdmission } from '../protocol-storage-supervisor';
import { ProtocolDatabase, ProtocolStoreError } from '../protocol-indexeddb';

const bytes = (value = 1): Uint8Array => new Uint8Array(32).fill(value);
function fixture() {
  const controller = new AbortController();
  let now = 100;
  let current = true;
  const admission: ProtocolAdmission = { signal: controller.signal, validUntil: 1000,
    now: () => now, assertCurrent() { if (!current) throw new Error('PRIVATE_CANARY'); } };
  return { controller, admission, time(value: number) { now = value; }, stale() { current = false; } };
}
function installNavigator(value: unknown): () => void {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value });
  return () => { if (old) Object.defineProperty(globalThis, 'navigator', old); else Reflect.deleteProperty(globalThis, 'navigator'); };
}
const refusal = (operation: bigint, cause?: string) => (error: unknown): boolean => {
  assert.ok(error instanceof ProtocolStoreError);
  assert.equal(error.operation, operation);
  if (cause) assert.equal(error.cause, cause);
  assert.ok(!error.message.includes('PRIVATE_CANARY'));
  return true;
};

test('storage envelope copies opaque inputs and preserves exact u64 IDs', () => {
  const input = { schema: 1, epoch: bytes(), namespace: bytes(2), operation: (1n << 64n) - 1n,
    kind: 'replace', grant: 'a'.repeat(64), expected: bytes(3), ciphertext: new Uint8Array(64).fill(4) };
  const accepted = parseStorageRequest(input);
  input.epoch.fill(9); input.namespace.fill(9); input.expected.fill(9); input.ciphertext.fill(9);
  assert.equal(accepted.operation, (1n << 64n) - 1n);
  assert.equal(accepted.epoch[0], 1); assert.equal(accepted.namespace[0], 2);
  assert.equal(accepted.expected?.[0], 3); assert.equal(accepted.ciphertext?.[0], 4);
});

test('unknown methods, fields, lossy IDs and malformed record lengths refuse', () => {
  const request = { schema: 1, epoch: bytes(), namespace: bytes(2), operation: 1n, kind: 'create' };
  for (const bad of [{ ...request, operation: 1 }, { ...request, operation: 0n },
    { ...request, operation: 1n << 64n }, { ...request, kind: 'sign' }, { ...request, key: 'PRIVATE_CANARY' },
    { ...request, namespace: new Uint8Array(31) }, { ...request, epoch: 'PRIVATE_CANARY' },
    { ...request, kind: 'replace', grant: 'a'.repeat(64), expected: null, ciphertext: new Uint8Array(39) }]) {
    assert.throws(() => parseStorageRequest(bad), ProtocolStoreError);
  }
});

test('clock/session admission fails closed without propagating caller errors', () => {
  const f = fixture(); f.stale();
  assert.throws(() => new ProtocolStorageSupervisor(bytes(), f.admission), refusal(0n, 'session'));
  for (const value of [NaN, Infinity, 1000]) {
    const g = fixture(); g.time(value);
    assert.throws(() => new ProtocolStorageSupervisor(bytes(), g.admission), ProtocolStoreError);
  }
});

test('synchronous reservation rejects overlap before lock or database work', async () => {
  let contacts = 0;
  const restore = installNavigator({ locks: { request() { contacts++; throw new Error('must not start'); } } });
  try {
    const f = fixture(); const store = new ProtocolStorageSupervisor(bytes(), f.admission);
    const first = assert.rejects(store.acquireCreate(1n), refusal(1n));
    const second = assert.rejects(store.acquireCreate(2n), refusal(2n, 'busy'));
    await Promise.all([first, second]); await store.quiesceAndRelease();
    assert.equal(contacts, 0);
  } finally { restore(); }
});

test('explicit cancellation before scheduled work has no lock, fence or nonce work', async () => {
  let contacts = 0;
  const restore = installNavigator({ locks: { request() { contacts++; throw new Error('must not start'); } } });
  try {
    const f = fixture(); const store = new ProtocolStorageSupervisor(bytes(), f.admission);
    const pending = assert.rejects(store.acquireCreate(1n), (error) => {
      assert.ok(refusal(1n)(error));
      assert.ok(error instanceof ProtocolStoreError);
      assert.equal(error.kind, 'ConfirmedNotWritten'); assert.equal(error.notWritten, 'NotSubmitted'); return true;
    });
    f.controller.abort(); await pending; await store.quiesceAndRelease();
    assert.equal(contacts, 0);
    await assert.rejects(store.acquireCreate(2n), refusal(2n));
  } finally { restore(); }
});

test('a late lock callback after cancellation cannot start database work', async () => {
  let callback!: (lock: unknown) => Promise<void>;
  let contacted!: () => void;
  const ready = new Promise<void>((resolve) => { contacted = resolve; });
  let finished!: () => void;
  const restore = installNavigator({ locks: { request(_name: string, options: object, next: typeof callback) {
    assert.deepEqual(options, { mode: 'exclusive', ifAvailable: true });
    callback = next; contacted(); return new Promise<void>((resolve) => { finished = resolve; });
  } } });
  try {
    const f = fixture(); const store = new ProtocolStorageSupervisor(bytes(), f.admission);
    const pending = assert.rejects(store.acquireCreate(1n), refusal(1n));
    await ready; f.controller.abort(); await pending;
    let drained = false;
    const draining = store.quiesceAndRelease().then(() => { drained = true; });
    await Promise.resolve(); assert.equal(drained, false);
    await callback({ name: 'fixture' }); finished(); await draining;
  } finally { restore(); }
});

test('fresh clock and session checks occur after the asynchronous lock boundary', async () => {
  for (const invalidate of ['clock', 'session'] as const) {
    const f = fixture();
    const restore = installNavigator({ locks: { request(_name: string, _options: object,
      callback: (lock: unknown) => Promise<void>) {
      if (invalidate === 'clock') f.time(99); else f.stale();
      return Promise.resolve().then(() => callback({ name: 'fixture' }));
    } } });
    try {
      const store = new ProtocolStorageSupervisor(bytes(), f.admission);
      await assert.rejects(store.acquireCreate(1n), refusal(1n, invalidate));
      await store.quiesceAndRelease();
    } finally { restore(); }
  }
});

test('invalid IDs and foreign grants cannot touch storage', async () => {
  const restore = installNavigator(undefined);
  try {
    for (const id of [0n, -1n, 1n << 64n]) {
      const f = fixture(); const store = new ProtocolStorageSupervisor(bytes(), f.admission);
      await assert.rejects(store.acquireCreate(id), ProtocolStoreError); await store.quiesceAndRelease();
    }
    const f = fixture(); const store = new ProtocolStorageSupervisor(bytes(), f.admission);
    await assert.rejects(store.compareReplace({ type: 'protocol-grant' }, 1n, null, new Uint8Array(64)), refusal(1n, 'fence'));
    await store.quiesceAndRelease();
  } finally { restore(); }
});

test('clock regression on a public binding poisons rather than permitting later revival', async () => {
  const f = fixture(); const store = new ProtocolStorageSupervisor(bytes(), f.admission);
  f.time(99); assert.throws(() => store.binding(), refusal(0n, 'clock'));
  f.time(101); assert.throws(() => store.binding(), refusal(0n, 'revoked'));
  await store.quiesceAndRelease();
});

test('a normally returning admission callback cannot revive a synchronously revoked grant', async (t) => {
  let revokeDuringCheck = false;
  let writes = 0;
  let store!: ProtocolStorageSupervisor;
  const f = fixture();
  f.admission.assertCurrent = () => { if (revokeDuringCheck) store.revoke(); };
  // Controlled platform methods isolate the supervisor's granted-session contract.
  t.mock.method(ProtocolDatabase.prototype, 'open', async () => {});
  t.mock.method(ProtocolDatabase.prototype, 'create', async () => { writes++; });
  t.mock.method(ProtocolDatabase.prototype, 'replace', async () => { writes++; return bytes(); });
  t.mock.method(ProtocolDatabase.prototype, 'release', async () => {});
  const restore = installNavigator({ locks: { request(_name: string, _options: object,
    callback: (lock: unknown) => Promise<void>) { return callback({ name: 'fixture' }); } } });
  try {
    store = new ProtocolStorageSupervisor(bytes(), f.admission);
    const grant = await store.acquireCreate(1n);
    store.checkLive(grant);
    revokeDuringCheck = true;
    assert.throws(() => store.checkLive(grant), refusal(1n, 'revoked'));
    revokeDuringCheck = false;
    assert.throws(() => store.checkLive(grant), refusal(1n, 'revoked'));
    await assert.rejects(store.compareReplace(grant, 2n, null, new Uint8Array(64)), refusal(2n, 'revoked'));
    await store.quiesceAndRelease();
    assert.equal(writes, 1, 'Only the admitted initial fence operation may reach storage.');
  } finally { restore(); }
});

test('an expired writer may confirm its public receipt identity without acquiring another lease', async (t) => {
  const f = fixture();
  t.mock.method(ProtocolDatabase.prototype, 'open', async () => {});
  t.mock.method(ProtocolDatabase.prototype, 'create', async () => {});
  t.mock.method(ProtocolDatabase.prototype, 'release', async () => {});
  const restore = installNavigator({ locks: { request(_name: string, _options: object,
    callback: (lock: unknown) => Promise<void>) { return callback({ name: 'fixture' }); } } });
  try {
    const store = new ProtocolStorageSupervisor(bytes(), f.admission);
    const grant = await store.acquireCreate(1n);
    f.time(4001);
    store.assertPublicReceiptOwner(grant);
    assert.throws(() => store.assertPublicReceiptOwner({} as typeof grant));
    assert.throws(() => store.checkLive(grant), refusal(1n, 'clock'));
    assert.throws(() => store.assertPublicReceiptOwner(grant), refusal(1n, 'revoked'));
    await store.quiesceAndRelease();
  } finally { restore(); }
});

test('throwing clock callbacks have a typed cause and cannot revive binding or a granted session', async (t) => {
  const clockError = new Error('PRIVATE_CANARY');
  const failClock = (): never => { throw clockError; };
  const denied = (operation: bigint) => (error: unknown): boolean => {
    assert.notEqual(error, clockError);
    return refusal(operation, 'clock')(error);
  };
  const unopened = fixture(); unopened.admission.now = failClock;
  assert.throws(() => new ProtocolStorageSupervisor(bytes(), unopened.admission), denied(0n));

  const binding = fixture(); const bound = new ProtocolStorageSupervisor(bytes(), binding.admission);
  binding.admission.now = failClock;
  assert.throws(() => bound.binding(), denied(0n));
  binding.admission.now = () => 101;
  assert.throws(() => bound.binding(), refusal(0n, 'revoked'));
  await bound.quiesceAndRelease();

  let writes = 0;
  t.mock.method(ProtocolDatabase.prototype, 'open', async () => {});
  t.mock.method(ProtocolDatabase.prototype, 'create', async () => { writes++; });
  t.mock.method(ProtocolDatabase.prototype, 'replace', async () => { writes++; return bytes(); });
  t.mock.method(ProtocolDatabase.prototype, 'release', async () => {});
  const restore = installNavigator({ locks: { request(_name: string, _options: object,
    callback: (lock: unknown) => Promise<void>) { return callback({ name: 'fixture' }); } } });
  try {
    const granted = fixture(); const store = new ProtocolStorageSupervisor(bytes(), granted.admission);
    const grant = await store.acquireCreate(1n);
    granted.admission.now = failClock;
    assert.throws(() => store.checkLive(grant), denied(1n));
    granted.admission.now = () => 101;
    assert.throws(() => store.checkLive(grant), refusal(1n, 'revoked'));
    await assert.rejects(store.compareReplace(grant, 2n, null, new Uint8Array(64)), refusal(2n, 'revoked'));
    await store.quiesceAndRelease();
    assert.equal(writes, 1, 'A clock exception must prevent subsequent authoring.');
  } finally { restore(); }
});

test('controlled complete callback followed by lost admission reports unknown, not an abort', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  let committed = false;
  const gets: { result?: unknown; onsuccess?: () => void }[] = [];
  const tx = { durability: 'strict', onabort: undefined as (() => void) | undefined,
    onerror: undefined as (() => void) | undefined, oncomplete: undefined as (() => void) | undefined,
    objectStore() { return { get() { const request = {}; gets.push(request); return request; }, put() {} }; },
    abort() { queueMicrotask(() => tx.onabort?.()); } };
  const database = { version: 1, objectStoreNames: { length: 2, contains: () => true },
    close() {}, transaction() {
      queueMicrotask(() => {
        for (const request of gets) request.onsuccess?.();
        committed = true; tx.oncomplete?.();
      });
      return tx;
    } };
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: { open() {
    const request = { result: database, onsuccess: undefined as (() => void) | undefined };
    queueMicrotask(() => request.onsuccess?.()); return request;
  } } });
  try {
    const store = new ProtocolDatabase(bytes(), () => {
      if (committed) throw new ProtocolStoreError('LeaseLost', 7n, 'clock');
    }, () => {});
    const operation = { id: 7n, submitted: false };
    await store.open(true, operation);
    await assert.rejects(store.create(operation, bytes(2)), (error) => {
      assert.ok(error instanceof ProtocolStoreError); assert.equal(error.kind, 'OutcomeUnknown');
      assert.equal(error.operation, 7n); assert.equal(error.cause, 'clock'); assert.equal(error.notWritten, undefined);
      return true;
    });
    assert.ok(committed); await store.drain(); store.close();
  } finally {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original); else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

function recoverySnapshot(){return {predecessorFence:bytes(4),predecessorReleased:true,ciphertext:new Uint8Array(64).fill(7)};}
function recoveryLocks(){
 const held=new Set<string>();
 const restore=installNavigator({locks:{async request(name:string,options:unknown,callback:(lock:unknown)=>Promise<void>){
  assert.deepEqual(options,{mode:'exclusive',ifAvailable:true});
  if(held.has(name))return callback(null);
  held.add(name);try{return await callback({name});}finally{held.delete(name);}
 }}});
 return {held,restore};
}
function gate(){let resolve!:()=>void;const promise=new Promise<void>(yes=>{resolve=yes;});return {promise,resolve};}

test('held owner backup observation leaves its grant, fence and operation sequence unchanged', async t => {
 const lock=recoveryLocks(),f=fixture(),waiting=gate();let entered=false,reads=0,writes=0;
 t.mock.method(ProtocolDatabase.prototype,'open',async()=>{});
 t.mock.method(ProtocolDatabase.prototype,'create',async()=>{});
 t.mock.method(ProtocolDatabase.prototype,'snapshotOwnedForBackup',async function(token:Uint8Array){
  entered=true;await waiting.promise;reads++;
  return {namespace32:Buffer.from(bytes()).toString('hex'),fence:{version:1 as const,token32:Buffer.from(token).toString('hex'),state:'held' as const},ciphertext:new Uint8Array(64).fill(7)};
 });
 t.mock.method(ProtocolDatabase.prototype,'load',async()=>new Uint8Array(64).fill(7));
 t.mock.method(ProtocolDatabase.prototype,'replace',async()=>{writes++;return bytes(4);});
 t.mock.method(ProtocolDatabase.prototype,'release',async()=>{});
 const store=new ProtocolStorageSupervisor(bytes(),f.admission);
 try {
  const grant=await store.acquireCreate(1n),before=store.grantBinding(grant);
  const pending=store.snapshotOwnedForBackup(grant);
  while(!entered)await Promise.resolve();
  assert.equal(lock.held.size,1);assert.equal(writes,0);
  waiting.resolve();const snapshot=await pending;
  assert.equal(snapshot.fence.token32,Buffer.from(before.fence).toString('hex'));
  assert.equal(reads,1);assert.deepEqual(store.grantBinding(grant),before);
  assert.equal((await store.loadUnderGrant(grant,2n))?.[0],7);
  await store.quiesceAndRelease();assert.equal(lock.held.size,0);
 } finally {waiting.resolve();await store.quiesceAndRelease();lock.restore();}
});

test('successor candidate is non-authoring and exact original identity survives copied data mutation',async t=>{
 const lock=recoveryLocks(),f=fixture(),snap=recoverySnapshot();let rotations=0,readbacks=0,draws=0;const getRandom=crypto.getRandomValues.bind(crypto);
 t.mock.method(crypto,'getRandomValues',(array:Uint8Array)=>{draws++;return getRandom(array);});
 t.mock.method(ProtocolDatabase.prototype,'open',async()=>{});
 t.mock.method(ProtocolDatabase.prototype,'snapshotSuccessor',async()=>snap);
 t.mock.method(ProtocolDatabase.prototype,'rotateSuccessor',async(_op,snapshot)=>{rotations++;assert.equal(snapshot.ciphertext[0],7);assert.equal(snapshot.predecessorFence[0],4);});
 t.mock.method(ProtocolDatabase.prototype,'readbackSuccessor',async()=>{readbacks++;});
 t.mock.method(ProtocolDatabase.prototype,'release',async()=>{});
 const store=new ProtocolStorageSupervisor(bytes(),f.admission);
 try{
  const initialDraws=draws,candidate=await store.beginSuccessor(1n);
  assert.equal(draws,initialDraws,'candidate inspection has no successor-token draw');assert.equal(rotations,0);assert.equal(readbacks,0);
  const exposed=store.successorSnapshot(candidate);exposed.ciphertext.fill(31);exposed.predecessorFence.fill(31);snap.ciphertext.fill(22);snap.predecessorFence.fill(22);
  assert.equal(store.successorSnapshot(candidate).ciphertext[0],7);
  const grant=await store.acquireSuccessor(candidate,2n);assert.equal(rotations,1);assert.equal(readbacks,1);assert.equal(draws,initialDraws+1);store.checkLive(grant);
  assert.throws(()=>store.successorSnapshot(candidate),ProtocolStoreError,'consumed candidate cannot become a new attempt');
  await store.quiesceAndRelease();assert.equal(lock.held.size,0);
 }finally{await store.quiesceAndRelease();lock.restore();}
});

test('observation and foreign candidate labels cannot promote to a successor',async t=>{
 const lock=recoveryLocks();let rotations=0;
 t.mock.method(ProtocolDatabase.prototype,'open',async()=>{});t.mock.method(ProtocolDatabase.prototype,'load',async()=>new Uint8Array(64).fill(7));
 t.mock.method(ProtocolDatabase.prototype,'snapshotSuccessor',async()=>recoverySnapshot());
 t.mock.method(ProtocolDatabase.prototype,'rotateSuccessor',async()=>{rotations++;});t.mock.method(ProtocolDatabase.prototype,'release',async()=>{});
 try{
  const observed=new ProtocolStorageSupervisor(bytes(),fixture().admission);await observed.openObservation(1n);await assert.rejects(observed.beginSuccessor(2n),ProtocolStoreError);await observed.quiesceAndRelease();
  const a=new ProtocolStorageSupervisor(bytes(),fixture().admission),b=new ProtocolStorageSupervisor(bytes(2),fixture().admission);
  const candidate=await a.beginSuccessor(1n);await b.beginSuccessor(1n);
  await assert.rejects(b.acquireSuccessor(candidate,2n),ProtocolStoreError);await b.quiesceAndRelease();
  assert.throws(()=>a.successorSnapshot({type:'protocol-successor-candidate'}),ProtocolStoreError);await a.quiesceAndRelease();
  assert.equal(rotations,0);assert.equal(lock.held.size,0);
 }finally{lock.restore();}
});

test('unknown successor keeps the one token and actual lock until pending work retires',async t=>{
 const lock=recoveryLocks(),f=fixture(),write=gate();let entered=false,draws=0,readbacks=0,releases=0;const getRandom=crypto.getRandomValues.bind(crypto);
 t.mock.method(crypto,'getRandomValues',(array:Uint8Array)=>{draws++;return getRandom(array);});
 t.mock.method(ProtocolDatabase.prototype,'open',async()=>{});t.mock.method(ProtocolDatabase.prototype,'snapshotSuccessor',async()=>recoverySnapshot());
 t.mock.method(ProtocolDatabase.prototype,'rotateSuccessor',async(op)=>{op.submitted=true;entered=true;await write.promise;});
 t.mock.method(ProtocolDatabase.prototype,'readbackSuccessor',async()=>{readbacks++;});t.mock.method(ProtocolDatabase.prototype,'release',async()=>{releases++;});
 const store=new ProtocolStorageSupervisor(bytes(),f.admission);
 try{
  const candidate=await store.beginSuccessor(1n),initial=draws;
  const operation=store.acquireSuccessor(candidate,2n),refused=assert.rejects(operation,(error:unknown)=>{assert.ok(error instanceof ProtocolStoreError);assert.equal(error.kind,'OutcomeUnknown');return true;});
  for(let i=0;i<20&&!entered;i++)await Promise.resolve();assert.ok(entered);f.controller.abort();await refused;
  let retired=false;const closing=store.quiesceAndRelease().then(()=>{retired=true;});await Promise.resolve();assert.equal(retired,false);assert.equal(lock.held.size,1);assert.equal(releases,0);
  await assert.rejects(store.acquireSuccessor(candidate,3n),ProtocolStoreError);await assert.rejects(store.beginSuccessor(4n),ProtocolStoreError);assert.equal(draws,initial+1);
  write.resolve();await closing;assert.equal(readbacks,0);assert.equal(releases,1);assert.equal(lock.held.size,0);
 }finally{write.resolve();await store.quiesceAndRelease();lock.restore();}
});

test('normally returning final recovery callback cannot expose an expired successor grant',async t=>{
 const lock=recoveryLocks(),f=fixture();let afterReadback=false,exposed=false;
 f.admission.assertCurrent=()=>{if(afterReadback)f.time(1000);};
 t.mock.method(ProtocolDatabase.prototype,'open',async()=>{});t.mock.method(ProtocolDatabase.prototype,'snapshotSuccessor',async()=>recoverySnapshot());
 t.mock.method(ProtocolDatabase.prototype,'rotateSuccessor',async op=>{op.submitted=true;});t.mock.method(ProtocolDatabase.prototype,'readbackSuccessor',async()=>{afterReadback=true;});t.mock.method(ProtocolDatabase.prototype,'release',async()=>{});
 const store=new ProtocolStorageSupervisor(bytes(),f.admission);
 try{const candidate=await store.beginSuccessor(1n);await assert.rejects(store.acquireSuccessor(candidate,2n).then(value=>{exposed=true;return value;}),(error:unknown)=>{assert.ok(error instanceof ProtocolStoreError);assert.equal(error.kind,'OutcomeUnknown');assert.equal(error.cause,'clock');return true;});assert.equal(exposed,false);await store.quiesceAndRelease();assert.equal(lock.held.size,0);}
 finally{await store.quiesceAndRelease();lock.restore();}
});

test('all three fixed recovery namespaces can remain read-only candidates and a held third refuses',async t=>{
 const lock=recoveryLocks();let writes=0;
 t.mock.method(ProtocolDatabase.prototype,'open',async()=>{});t.mock.method(ProtocolDatabase.prototype,'snapshotSuccessor',async()=>recoverySnapshot());
 t.mock.method(ProtocolDatabase.prototype,'rotateSuccessor',async()=>{writes++;});t.mock.method(ProtocolDatabase.prototype,'release',async()=>{});
 const namespaces=[bytes(10),bytes(11),bytes(12)],stores=namespaces.map(namespace=>new ProtocolStorageSupervisor(namespace,fixture().admission));
 const thirdName=`smirk-protocol-ciphertext-v1:${Buffer.from(namespaces[2]!).toString('hex')}`;lock.held.add(thirdName);
 try{await stores[0]!.beginSuccessor(1n);await stores[1]!.beginSuccessor(1n);await assert.rejects(stores[2]!.beginSuccessor(1n),ProtocolStoreError);assert.equal(writes,0);await Promise.all(stores.map(store=>store.quiesceAndRelease()));assert.deepEqual([...lock.held],[thirdName]);}
 finally{await Promise.all(stores.map(store=>store.quiesceAndRelease()));lock.held.delete(thirdName);lock.restore();}
});
