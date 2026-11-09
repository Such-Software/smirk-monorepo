/** Rendered control checks with modeled public Session state; no native qualification claim. */
import { beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { NativeOrdinaryPublicDetails } from '../native-ordinary-public-details';
import type { NativeSwapSession, NativeSwapSessionView } from '../native-swap-session';
import { installMiniDom, miniDocument, byTestId, click, type MiniElement } from '../../../../ui/src/components/__tests__/mini-dom';

let root: MiniElement, restore: () => void;
const flush = () => act(() => new Promise(resolve => setTimeout(resolve, 0)));
const event = '12'.repeat(32);
type Role = 'forward-maker-leader' | 'forward-requester-follower' | 'reverse-maker-follower' | 'reverse-requester-leader';
function fixture(role: Role = 'forward-requester-follower') {
 const view = { availability: {state:role === 'forward-maker-leader' ? 'ready' : 'unavailable'}, maker: role === 'forward-maker-leader' ? {phase:'awaiting-connect',busy:false,foregroundSuspended:false} : null, scopeKey: 'original', revision: 1, closed: false, busy: false, notice: null, captureCase32: event,
  reverseAvailability: { maker: role === 'reverse-maker-follower', requester: role === 'reverse-requester-leader' },
  takerAvailability: role === 'forward-requester-follower' ? 'available' : 'unavailable',
  taker: role === 'forward-requester-follower' ? { phase: 'awaiting-accept', busy: false, foregroundSuspended: false } : null,
  reverseMaker: role === 'reverse-maker-follower' ? { phase: 'awaiting-connect', busy: false, foregroundSuspended: false } : null,
  reverseRequester: role === 'reverse-requester-leader' ? { phase: 'awaiting-accept', busy: false, foregroundSuspended: false } : null,
 } as unknown as NativeSwapSessionView;
 let reads = 0, hold: Promise<void> | undefined;
 const value = { schema: 1, kind: 'native-ordinary-stock-case', role, direction: role === 'forward-requester-follower' || role === 'forward-maker-leader' ? 'LtcForWow' : 'WowForLtc',
  offer: { eventId32: event, validUntil: String(Math.floor(Date.now() / 1000) + 3600) }, financialAuthority: false, stockReceiptVerified: false };
 const manager = { view: () => ({ ...view }), async publicOrdinaryStockCase() {
  assert.equal(arguments.length, 0); reads++;
  Object.assign(view, { busy: true, revision: view.revision + 1 });
  try { if (hold) await hold; return value; }
  finally { Object.assign(view, { busy: false, revision: view.revision + 1 }); }
 } } as unknown as NativeSwapSession;
 const props = { manager, view, route: role === 'reverse-maker-follower' || role === 'forward-maker-leader' ? 'swap/native/my-offers' : 'swap/native/browse', unlocking: false, walletExpiryMs: Date.now() + 7200000 };
 return { view, value, manager, get props() { return { ...props, view: { ...view } }; }, get reads() { return reads; }, hold() { let finish!: () => void; hold = new Promise<void>(resolve => { finish = resolve; }); return finish; } };
}
const show = (props: Parameters<typeof NativeOrdinaryPublicDetails>[0]) => act(() => { render(h(NativeOrdinaryPublicDetails, props), root as unknown as Element); });
function text() { const area = byTestId(root, 'native-ordinary-public-json'); return area?.getAttribute('value') ?? (area as unknown as { value?: string } | null)?.value; }
function clipboard(writeText: (value: string) => Promise<void>) {
 const old = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
 Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText } } });
 return () => { if (old) Object.defineProperty(globalThis, 'navigator', old); else Reflect.deleteProperty(globalThis, 'navigator'); };
}
beforeEach(() => { restore = installMiniDom(); root = miniDocument.createElement('div'); });
afterEach(() => { render(null, root as unknown as Element); restore(); });

for (const role of ['forward-maker-leader', 'forward-requester-follower', 'reverse-maker-follower', 'reverse-requester-leader'] as const) {
 test(`public details use the no-argument ${role} Session read only after a click`, async () => {
  const f = fixture(role); show(f.props); await flush(); assert.equal(f.reads, 0); assert.equal(text(), undefined);
  click(byTestId(root, 'native-ordinary-public-show')!); await flush();
  assert.equal(f.reads, 1); assert.deepEqual(JSON.parse(text()!), f.value);
  const area = byTestId(root, 'native-ordinary-public-json')!;
  assert(area.hasAttribute('readonly') || area.hasAttribute('readOnly') || (area as unknown as { readOnly?: boolean }).readOnly === true);
  assert.equal(JSON.parse(text()!).financialAuthority, false); assert.equal(JSON.parse(text()!).stockReceiptVerified, false);
 });
}
test('forward maker details require a current submitted owner and copy only on gesture', async () => {
 const f=fixture('forward-maker-leader');let copied:string|undefined,inClick=false;
 const reset=clipboard(async value=>{assert(inClick);copied=value;});
 try{show(f.props);await flush();click(byTestId(root,'native-ordinary-public-show')!);await flush();
  assert.deepEqual(JSON.parse(text()!),f.value);inClick=true;click(byTestId(root,'native-ordinary-public-copy')!);inClick=false;
  await flush();assert.deepEqual(JSON.parse(copied!),f.value);
  Object.assign(f.view,{maker:{phase:'awaiting-bid',busy:false,foregroundSuspended:false},revision:f.view.revision+1});
  show(f.props);await flush();assert.equal(text(),undefined);assert.equal(byTestId(root,'native-ordinary-public-show'),null);
 }finally{reset();}
});

test('closed, default-unavailable, busy, suspended, unpublished, Saved and unlock views expose no details', async () => {
 for (const patch of [{ closed: true }, { busy: true }, { notice: 'unavailable' }, { captureCase32: null },
  { takerAvailability: 'unavailable' }, { taker: { phase: 'awaiting-ack' } }, { taker: { phase: 'awaiting-accept', foregroundSuspended: true } }]) {
  const f = fixture(); Object.assign(f.view, patch); show(f.props); await flush(); assert.equal(byTestId(root, 'native-ordinary-public-show'), null); assert.equal(f.reads, 0);
 }
 for (const patch of [{ route: 'swap/native/saved' }, { unlocking: true }, { walletExpiryMs: undefined }, { walletExpiryMs: Date.now() - 1 }]) {
  const f = fixture(); show({ ...f.props, ...patch }); await flush(); assert.equal(byTestId(root, 'native-ordinary-public-show'), null); assert.equal(f.reads, 0);
 }
});
test('a stale rendered show control rechecks the current revision and phase before reading', async () => {
 for (const change of ['revision', 'phase']) {
  const f = fixture(); show(f.props); await flush(); const old = byTestId(root, 'native-ordinary-public-show')!;
  if (change === 'revision') Object.assign(f.view, { revision: f.view.revision + 1 });
  else Object.assign(f.view, { closed: true });
  click(old); await flush(); assert.equal(f.reads, 0); assert.equal(text(), undefined);
 }
});
test('late public reads cannot expose facts after navigation, unlock, replacement or offer change', async () => {
 for (const change of ['route', 'unlock', 'manager', 'offer']) {
  const f = fixture(), finish = f.hold(); show(f.props); await flush(); click(byTestId(root, 'native-ordinary-public-show')!); await flush();
  if (change === 'route') show({ ...f.props, route: 'swap/native/saved' });
  else if (change === 'unlock') show({ ...f.props, unlocking: true });
  else if (change === 'manager') show(fixture().props);
  else Object.assign(f.view, { captureCase32: '34'.repeat(32) });
  finish(); await flush(); assert.equal(text(), undefined);
 }
});
test('completed facts are invalidated by a newer revision and a detached copy cannot write them', async () => {
 const f = fixture(); let writes = 0; const reset = clipboard(async () => { writes++; });
 try {
  show(f.props); await flush(); click(byTestId(root, 'native-ordinary-public-show')!); await flush(); const old = byTestId(root, 'native-ordinary-public-copy')!;
  Object.assign(f.view, { revision: f.view.revision + 1 }); show({ ...f.props }); await flush();
  assert.equal(text(), undefined); click(old); await flush(); assert.equal(writes, 0);
 } finally { reset(); }
});
test('clipboard writes stay on the explicit gesture and late completion cannot claim a stale copy', async () => {
 const f = fixture(); let inClick = false, finish!: () => void, copied: string | undefined;
 const reset = clipboard(value => { assert(inClick); copied = value; return new Promise<void>(resolve => { finish = resolve; }); });
 try {
  show(f.props); await flush(); click(byTestId(root, 'native-ordinary-public-show')!); await flush();
  inClick = true; click(byTestId(root, 'native-ordinary-public-copy')!); inClick = false;
  assert.deepEqual(JSON.parse(copied!), f.value); assert(!root.textContent.includes('details copied.'));
  show({ ...f.props, route: 'swap/native/saved' }); finish(); await flush(); assert(!root.textContent.includes('details copied.'));
 } finally { reset(); }
});
test('expired or unverified producer results are never rendered and exceptions use fixed copy', async () => {
 for (const patch of [{ offer: { eventId32: event, validUntil: '1' } }, { financialAuthority: true }, { stockReceiptVerified: true }, { role: 'other' }]) {
  const f = fixture(); Object.assign(f.value, patch); show(f.props); await flush(); click(byTestId(root, 'native-ordinary-public-show')!); await flush(); assert.equal(text(), undefined);
 }
 const f = fixture(); Object.assign(f.manager, { async publicOrdinaryStockCase() { throw Error('PRIVATE_CANARY'); } });
 show(f.props); await flush(); click(byTestId(root, 'native-ordinary-public-show')!); await flush();
 assert(!root.textContent.includes('PRIVATE_CANARY')); assert(root.textContent.includes('Public swap details are unavailable.'));
});

test('a completed clipboard status disappears with the facts it described', async () => {
 const f = fixture(), reset = clipboard(async () => {});
 try {
  show(f.props); await flush(); click(byTestId(root, 'native-ordinary-public-show')!); await flush();
  click(byTestId(root, 'native-ordinary-public-copy')!); await flush(); assert(root.textContent.includes('Public swap details copied.'));
  Object.assign(f.view, { revision: f.view.revision + 1 }); show(f.props); await flush();
  assert.equal(text(), undefined); assert(!root.textContent.includes('Public swap details copied.'));
 } finally { reset(); }
});

test('the expanded details shell survives its own actual pending busy view', async () => {
 const f = fixture(), finish = f.hold(); show(f.props); await flush();
 const shell = byTestId(root, 'native-ordinary-public-details')!; shell.setAttribute('open', '');
 click(byTestId(root, 'native-ordinary-public-show')!); await flush();
 show(f.props); await flush(); assert.equal(f.view.busy, true);
 assert.equal(byTestId(root, 'native-ordinary-public-details'), shell); assert(shell.hasAttribute('open')); assert.equal(text(), undefined);
 finish(); await flush();
 assert.equal(byTestId(root, 'native-ordinary-public-details'), shell); assert(shell.hasAttribute('open')); assert.deepEqual(JSON.parse(text()!), f.value);
 show(f.props); await flush(); assert.equal(byTestId(root, 'native-ordinary-public-details'), shell); assert(shell.hasAttribute('open'));
});

function claimFixture() {
 const f=fixture(),tx='56'.repeat(32);
 Object.assign(f.view,{captureCase32:null,takerAvailability:'unavailable',publicFollowerClaimAvailable:true,
  taker:{phase:'completed',busy:false,foregroundSuspended:false,claimCredit:{state:'verified',transaction32:tx}}});
 const value={schema:1,kind:'native-ordinary-follower-claim-observation',role:'forward-requester-follower',direction:'LtcForWow',
  offerEventId32:event,observation:{observedAt:Math.floor(Date.now()/1000),claim:{state:'verified',transaction32:tx,chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false},financialAuthority:false,stockReceiptVerified:false},
  financialAuthority:false,stockReceiptVerified:false,completedStockCustody:false};
 let reads=0,hold:Promise<void>|undefined;
 Object.assign(f.manager,{async publicOrdinaryFollowerClaimObservation(){assert.equal(arguments.length,0);reads++;
  Object.assign(f.view,{busy:true,revision:f.view.revision+1});try{if(hold)await hold;return value;}finally{Object.assign(f.view,{busy:false,revision:f.view.revision+1});}}});
 return {...f,value,get props(){return f.props;},get readsClaim(){return reads;},holdClaim(){let finish!:()=>void;hold=new Promise<void>(yes=>{finish=yes;});return finish;}};
}
function claimText(){const area=byTestId(root,'native-ordinary-claim-json');return area?.getAttribute('value')??(area as unknown as {value?:string}|null)?.value;}
test('completed forward claim uses an explicit read and copy even when the offer and initial admission are unavailable',async()=>{
 const f=claimFixture();let copied:string|undefined,inClick=false;const reset=clipboard(async value=>{assert(inClick);copied=value;});
 try{show(f.props);await flush();assert.equal(f.readsClaim,0);assert.equal(claimText(),undefined);
  assert(root.textContent.includes('selected backend'));assert(root.textContent.includes('do not confirm the other payment'));
  click(byTestId(root,'native-ordinary-claim-show')!);await flush();assert.equal(f.readsClaim,1);assert.deepEqual(JSON.parse(claimText()!),f.value);
  inClick=true;click(byTestId(root,'native-ordinary-claim-copy')!);inClick=false;await flush();assert.deepEqual(JSON.parse(copied!),f.value);
 }finally{reset();}
});
test('completed claim details disappear on reorg, historical source loss, unlock or navigation',async()=>{
 for(const change of ['reorg','source','unlock','route','expired']){
  const f=claimFixture();show(f.props);await flush();click(byTestId(root,'native-ordinary-claim-show')!);await flush();assert.ok(claimText());
  if(change==='reorg')Object.assign(f.view,{taker:{phase:'claim-submitted',busy:false,foregroundSuspended:false,claimCredit:{state:'unknown'}}});
  else if(change==='source')Object.assign(f.view,{publicFollowerClaimAvailable:false});
  else if(change==='expired')Object.assign(f.view,{closed:true});
  if(change==='unlock')show({...f.props,unlocking:true});else if(change==='route')show({...f.props,route:'swap/native/saved'});else show(f.props);
  await flush();assert.equal(claimText(),undefined);
 }
});
test('a stale, changed or non-claim result cannot render and pending claim reads retain their shell',async()=>{
 for(const change of ['expired','future','transaction','authority','chain']){
  const f=claimFixture();if(change==='expired')f.value.observation.observedAt-=31;
  else if(change==='future')f.value.observation.observedAt+=60;
  else if(change==='transaction')f.value.observation.claim.transaction32='78'.repeat(32);
  else if(change==='chain')f.value.observation.claim.chainTrust='unknown';
  else f.value.completedStockCustody=true;
  show(f.props);await flush();click(byTestId(root,'native-ordinary-claim-show')!);await flush();assert.equal(claimText(),undefined);
 }
 const f=claimFixture(),finish=f.holdClaim();show(f.props);await flush();const shell=byTestId(root,'native-ordinary-public-details')!;shell.setAttribute('open','');
 click(byTestId(root,'native-ordinary-claim-show')!);await flush();show(f.props);await flush();
 assert.equal(byTestId(root,'native-ordinary-public-details'),shell);assert(shell.hasAttribute('open'));assert.equal(claimText(),undefined);
 finish();await flush();assert.deepEqual(JSON.parse(claimText()!),f.value);assert.equal(byTestId(root,'native-ordinary-public-details'),shell);
});
test('claim details refuse wrong role, unknown credit and a stale pre-click Session view',async()=>{
 for(const patch of [{publicFollowerClaimAvailable:false},{reverseMaker:{phase:'completed'}},
  {taker:{phase:'claim-submitted',claimCredit:{state:'unknown'}}}]){
  const f=claimFixture();Object.assign(f.view,patch);show(f.props);await flush();assert.equal(byTestId(root,'native-ordinary-claim-show'),null);assert.equal(f.readsClaim,0);
 }
 const f=claimFixture();show(f.props);await flush();const old=byTestId(root,'native-ordinary-claim-show')!;
 Object.assign(f.view,{revision:f.view.revision+1});click(old);await flush();assert.equal(f.readsClaim,0);
});

test('a late completed-claim read and a detached copy cannot survive reorg or source revocation',async()=>{
 for(const change of ['reorg','source','route']){
  const f=claimFixture(),finish=f.holdClaim();show(f.props);await flush();click(byTestId(root,'native-ordinary-claim-show')!);await flush();
  if(change==='reorg')Object.assign(f.view,{taker:{phase:'claim-submitted',busy:false,foregroundSuspended:false,claimCredit:{state:'unknown'}}});
  else if(change==='source')Object.assign(f.view,{publicFollowerClaimAvailable:false});
  if(change==='route')show({...f.props,route:'swap/native/saved'});else show(f.props);
  finish();await flush();assert.equal(claimText(),undefined);
 }
 const f=claimFixture();let writes=0;const reset=clipboard(async()=>{writes++;});
 try{show(f.props);await flush();click(byTestId(root,'native-ordinary-claim-show')!);await flush();const old=byTestId(root,'native-ordinary-claim-copy')!;
  Object.assign(f.view,{publicFollowerClaimAvailable:false,revision:f.view.revision+1});show(f.props);await flush();click(old);await flush();assert.equal(writes,0);
 }finally{reset();}
});
