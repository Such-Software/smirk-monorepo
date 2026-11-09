import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deriveReverseMakerDescriptor,deriveReverseRequesterDescriptor,createReverseMakerOwnerCapability,createReverseRequesterOwnerCapability,claimReverseMakerOwner,claimReverseRequesterOwner,createReverseMakerStageCapability,createReverseLeaderPreparationCapability,claimReverseStage,claimReverseLeaderPreparation,retireReverseOwnerCapability,reverseOwnerChild} from '../protocol-reverse-owner';
const bytes=(n:number,length=32)=>n.toString(16).padStart(2,'0').repeat(length);
const proposal={protocol_version:'7',coin_from:'9',coin_to:'3',amount_from:'50000000000',amount_to:'101000',min_bid_amount:'50000000000',time_valid:'3600',lock_type:'2',lock_value:'7680',swap_type:'5',message_nets:'nostr',fee_from:'260000000',fee_to:'1000',deadline:'5000'};
const maker={schema:1,mode:'create-reverse-maker',walletScope32:bytes(1),approvalID32:bytes(2),backendIdentity32:bytes(20),session32:bytes(78),generation:'1',deadline:'5000',proposal,destination20:bytes(5,20),offerWireHex:null,offerDigest32:null};
const requester={...maker,mode:'create-reverse-requester',walletScope32:bytes(7),approvalID32:bytes(8),session32:bytes(79),destination20:null,offerWireHex:'00',offerDigest32:bytes(9)};
test('reverse deterministic public descriptors preserve separate native commitment domains and offer-order units',()=>{
 const m=deriveReverseMakerDescriptor(JSON.stringify(maker)),r=deriveReverseRequesterDescriptor(JSON.stringify(requester));
 assert.equal(m.codec,'owned-reverse-offer-v1');assert.equal(m.role,'follower');assert.equal(m.direction,'wow-for-ltc');
 assert.equal(m.approvalCommitment32,'f19f5fec03b6624d2efe606a93e288fe6e0b9cb9b5d501bc836ce36b9ce7ee5d');assert.equal(m.storeNamespace32,'c74ead2840443001509347c08d9c41fbccb150435c729fda863aeb27cca12888');
 assert.equal(r.codec,'owned-reverse-request-v1');assert.equal(r.role,'leader');assert.equal(r.approvalCommitment32,'1ae844d3b32356ebfee2eb359570f1509325e90c94585e9a9ecd304cd581937c');assert.equal(r.storeNamespace32,'3c5852c612f188702d8ab59ca1b790fd2eaa807ab488e0eeacce51bbbfc8df13');
 assert.ok(Object.isFrozen(m)&&Object.isFrozen(r));
 assert.throws(()=>deriveReverseMakerDescriptor(JSON.stringify(requester)));assert.throws(()=>deriveReverseRequesterDescriptor(JSON.stringify(maker)));
 for(const field of ['amount_from','amount_to','fee_from','fee_to']){const changed=deriveReverseMakerDescriptor(JSON.stringify({...maker,proposal:{...proposal,[field]:String(BigInt(proposal[field as keyof typeof proposal])+1n),...(field==='amount_from'?{min_bid_amount:String(BigInt(proposal.amount_from)+1n)}:{})}}));assert.notEqual(changed.approvalCommitment32,m.approvalCommitment32);}
});
test('reverse source closure refuses before wallet, root, stage or IO access',()=>{
 let invoked=false;const capture=Object.defineProperties({surface:'browser'},{wallet:{get(){invoked=true;throw Error('private canary');}},root:{get(){invoked=true;throw Error('private canary');}}});
 assert.throws(()=>createReverseMakerOwnerCapability(capture as never));assert.throws(()=>createReverseRequesterOwnerCapability(capture as never));assert.equal(invoked,false);
});
test('copied owner and one-use stage labels do not invoke callbacks or return custody',()=>{
 let invoked=false;const cap=Object.defineProperty({type:'native-reverse-owner'},'claimStage',{get(){invoked=true;throw Error('private canary');}});
 assert.throws(()=>reverseOwnerChild(cap as never));assert.throws(()=>claimReverseMakerOwner(cap));assert.throws(()=>claimReverseRequesterOwner(cap));assert.throws(()=>createReverseMakerStageCapability(cap as never,{}));assert.throws(()=>createReverseLeaderPreparationCapability(cap as never,{}));
 assert.throws(()=>claimReverseStage({type:'native-reverse-maker-stage'},'prepare-offer',bytes(1)));assert.throws(()=>claimReverseLeaderPreparation({type:'native-reverse-leader-preparation'}));assert.doesNotThrow(()=>retireReverseOwnerCapability(cap as never));assert.equal(invoked,false);
});
test('public reverse descriptor refuses forward order, extra authority labels and noncanonical numbers',()=>{
 for(const value of [{...maker,role:'leader'},{...maker,proposal:{...proposal,coin_from:'3',coin_to:'9'}},{...maker,proposal:{...proposal,fee_from:'01'}},{...maker,deadline:'5001'}])assert.throws(()=>deriveReverseMakerDescriptor(JSON.stringify(value)));
});
