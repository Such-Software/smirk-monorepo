/** Structural inspector tests establish staging properties, not native cryptographic evidence. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {NativeFollowerInbox,acceptDigest,type NativeFollowerInboxOwner} from '../native-follower-inbox';
const enc=new TextEncoder(),digest=(wire:Uint8Array)=>bytesToHex(sha256(wire));
const h=(n:number,bytes=32)=>n.toString(16).padStart(bytes*2,'0');
function fixture(){let session=h(1),inspections=0,candidates=0;const known=new Map<string,any>(),until=String(Math.floor(Date.now()/1000)+3600);
 let hook:(()=>void)|undefined;
 const owner={observe:()=>({session32:session}),inspectLeaderMessage(wire:Uint8Array){inspections++;const meta=known.get(digest(wire));if(!meta)throw Error('Unverified input');return meta;},
  inspectAcceptCandidate(accept:Uint8Array,splits:readonly Uint8Array[]){candidates++;const result={schema:1,kind:'accept',digest32:acceptDigest(session,[accept,...splits]),graphDigest32:h(5),validUntil:until};hook?.();return result;}} as unknown as NativeFollowerInboxOwner;
 const inbox=new NativeFollowerInbox(owner);
 const frame=(sequence:number|null,id=sequence===null?100:101+sequence)=>{const wire=enc.encode(JSON.stringify({id:h(id),content:'synthetic ciphertext'}));const meta={kind:sequence===null?'accept':'split',frameDigest32:digest(wire),messageId28:sequence===null?h(9,28):h(id,28),bidId28:h(8,28),parentId28:h(9,28),sequence,validUntil:until};known.set(digest(wire),meta);return{wire,meta};};
 return {inbox,owner,known,frame,counts:()=>({inspections,candidates}),setSession:(v:string)=>{session=v;},hook:(v:()=>void)=>{hook=v;},until};
}
function complete(f:ReturnType<typeof fixture>){for(const n of [4,1,3,2,null])f.inbox.receive(f.frame(n).wire);}
test('construction is inert and reordered proof parts require full native acceptance validation',()=>{const f=fixture();assert.deepEqual(f.counts(),{inspections:0,candidates:0});complete(f);assert.equal(f.inbox.summaries()[0]!.state,'complete-unverified');assert.throws(()=>f.inbox.verifiedBundle(h(9,28)));f.inbox.verify(h(9,28));const value=f.inbox.verifiedBundle(h(9,28));assert.equal(value.receipt.kind,'accept');assert.equal(value.splits.length,4);assert.equal(f.counts().candidates,2);value.accept.fill(0);assert.ok(f.inbox.verifiedBundle(h(9,28)).accept.some(Boolean));f.inbox.close();});
test('unknown frames do not occupy authenticated group capacity',()=>{const f=fixture();for(let n=0;n<30;n++)assert.throws(()=>f.inbox.receive(enc.encode(JSON.stringify({id:h(n)}))));assert.equal(f.inbox.summaries().length,0);complete(f);assert.equal(f.inbox.summaries()[0]!.state,'complete-unverified');f.inbox.close();});
test('authenticated conflict poisons a slot instead of replacing original bytes',()=>{const f=fixture();complete(f);f.inbox.verify(h(9,28));f.inbox.receive(f.frame(1,999).wire);assert.equal(f.inbox.summaries()[0]!.state,'conflict');assert.throws(()=>f.inbox.verify(h(9,28)));f.inbox.close();});
test('different bid identities cannot be combined under one acceptance parent',()=>{const f=fixture();complete(f);const changed=f.frame(3);changed.meta.bidId28=h(55,28);f.known.set(digest(changed.wire),changed.meta);const other=fixture();const parts=[other.frame(null),...Array.from({length:4},(_,n)=>other.frame(n+1))];parts[2]!.meta.bidId28=h(55,28);for(const row of parts)other.inbox.receive(row.wire);assert.throws(()=>other.inbox.verify(h(9,28)));assert.equal(other.counts().candidates,0);other.inbox.close();f.inbox.close();});
test('session drift during native candidate inspection suppresses the returned receipt',()=>{const f=fixture();complete(f);f.hook(()=>f.setSession(h(77)));assert.throws(()=>f.inbox.verify(h(9,28)));assert.equal(f.inbox.summaries()[0]!.state,'complete-unverified');f.inbox.close();});
test('closed staging cannot expose cached bytes or accept another frame',()=>{const f=fixture();complete(f);f.inbox.verify(h(9,28));f.inbox.close();assert.throws(()=>f.inbox.summaries());assert.throws(()=>f.inbox.verifiedBundle(h(9,28)));assert.throws(()=>f.inbox.receive(f.frame(1).wire));});
