/** Real wallet encryption around synthetic public descriptors, not a native capsule qualification. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex,concatBytes,hexToBytes} from '@noble/hashes/utils';
import {fixture} from './backup-archive-fixtures';
import {validateRecoveryDescriptor,nativeRecoveryLocatorId,NativeRecoveryRefusal} from '../protocol-recovery';
import {decodeNativeBackup,encodeNativeBackup,nativeSettlementBackupDirection,NativeSettlementBackupRefusal} from '../settlement-backup';
const enc=new TextEncoder();
const namespace=(domain:string,session:string)=>bytesToHex(sha256(concatBytes(enc.encode(domain+'\0'),hexToBytes(session))));

test('reverse recovery requires its exact codec, origin, direction and namespace without changing forward records',async()=>{
 const f=await fixture(undefined,true);
 try{
  const text=JSON.parse(f.bundle.selected.descriptorJson).recoveryDescriptorJson,raw=JSON.parse(text);
  assert.deepEqual(validateRecoveryDescriptor(text),raw);
  assert.equal(nativeSettlementBackupDirection(f.bundle),'wow-for-ltc');
  for(const change of [(v:any)=>v.schema=1,(v:any)=>delete v.session.reverseOrigin,(v:any)=>v.session.reverseOrigin='reverse-maker-follower-v1',
   (v:any)=>{const owner=JSON.parse(v.ownerDescriptorJson);owner.codec='owned-offer-v2';v.ownerDescriptorJson=JSON.stringify(owner);},
   (v:any)=>{const owner=JSON.parse(v.ownerDescriptorJson);owner.direction='ltc-for-wow';v.ownerDescriptorJson=JSON.stringify(owner);},
   (v:any)=>v.protocolNamespace32=namespace('Smirk/protocol-vault/async-namespace/v3',v.session32)]){
   const changed=structuredClone(raw);change(changed);assert.throws(()=>validateRecoveryDescriptor(JSON.stringify(changed)),NativeRecoveryRefusal);
  }
  const forward=structuredClone(raw);forward.schema=1;delete forward.session.reverseOrigin;
  const owner=JSON.parse(forward.ownerDescriptorJson);owner.codec='owned-offer-v2';owner.direction='ltc-for-wow';forward.ownerDescriptorJson=JSON.stringify(owner);
  forward.protocolNamespace32=namespace('Smirk/protocol-vault/async-namespace/v3',forward.session32);
  const forwardText=JSON.stringify(forward);assert.deepEqual(validateRecoveryDescriptor(forwardText),forward);
  assert.notEqual(nativeRecoveryLocatorId(text),nativeRecoveryLocatorId(forwardText));
  forward.session.reverseOrigin='reverse-requester-leader-v1';assert.throws(()=>validateRecoveryDescriptor(JSON.stringify(forward)),NativeRecoveryRefusal);
 }finally{f.close();}
});

test('authenticated reverse backup derives its header direction and refuses relabeling with unchanged ciphertext',async()=>{
 for(const reverse of [false,true]){
  const f=await fixture(undefined,reverse);
  try{
   const wire=f.codec.seal(f.bundle),{header,ciphertext}=decodeNativeBackup(wire);
   assert.equal(header.direction,reverse?'wow-for-ltc':'ltc-for-wow');assert.deepEqual(f.codec.open(wire),f.bundle);
   const changed=encodeNativeBackup({...header,direction:reverse?'ltc-for-wow':'wow-for-ltc'},ciphertext);
   assert.throws(()=>f.codec.open(changed),NativeSettlementBackupRefusal);
  }finally{f.close();}
 }
});

test('recovery descriptors preserve the native direction tag for each nonlegacy owner', async () => {
 for (const reverse of [true, false]) {
  const f = await fixture(undefined, reverse);
  try {
   const original = JSON.parse(JSON.parse(f.bundle.selected.descriptorJson).recoveryDescriptorJson);
   const directions = reverse
    ? [['xmr-for-btc', 4], ['wow-for-btc', 6], ['xmr-for-ltc', 8]] as const
    : [['btc-for-xmr', 3], ['btc-for-wow', 5], ['ltc-for-xmr', 7]] as const;
   const owner = JSON.parse(original.ownerDescriptorJson);
   const decode = (value: typeof original) => validateRecoveryDescriptor(JSON.stringify(value));
   for (const [direction, tag] of directions) {
    const tagged = { ...original, ownerDescriptorJson: JSON.stringify({ ...owner, direction }),
     session: { ...original.session, direction: tag } };
    assert.deepEqual(decode(tagged), tagged);
    assert.equal(decode(tagged).ownerDescriptorJson, tagged.ownerDescriptorJson);
    for (const wrong of [undefined, null, String(tag), tag === 4 ? 3 : 4, 1, 9]) {
     assert.throws(() => decode({ ...tagged, session: { ...tagged.session, direction: wrong } }), NativeRecoveryRefusal);
    }
   }
   assert.deepEqual(decode(original), original);
   assert.throws(() => decode({ ...original, session: { ...original.session, direction: reverse ? 2 : 1 } }), NativeRecoveryRefusal);
  } finally { f.close(); }
 }
});


test('follower recovery locator selects one exact origin domain and preserves forward encoding',async()=>{
 const {nativeFollowerRecoveryLocator:parse,nativeFollowerOriginalNamespace:original}=await import('../follower-backup');
 const forward={wallet32:'11'.repeat(32),scope32:'22'.repeat(32),session32:'33'.repeat(32),capsule32:'44'.repeat(32),namespace32:'55'.repeat(32)};
 assert.equal(JSON.stringify(parse(forward)),JSON.stringify(forward));
 assert.equal(original(forward),namespace('Smirk/protocol-vault/async-namespace/v2',forward.session32));
 const reverse={...forward,reverseOrigin:'reverse-maker-follower-v1'};
 assert.equal(original(reverse),namespace('Smirk/reverse-maker-follower/protocol-namespace/v1',forward.session32));
 assert.notEqual(original(reverse),original(forward));
 for(const reverseOrigin of [null,undefined,'reverse-requester-leader-v1',''])assert.throws(()=>parse({...forward,reverseOrigin}));
 let invoked=false;assert.throws(()=>parse(Object.defineProperty({...forward},'reverseOrigin',{get(){invoked=true;return 'reverse-maker-follower-v1';},enumerable:true})));
 assert.equal(invoked,false);
});
