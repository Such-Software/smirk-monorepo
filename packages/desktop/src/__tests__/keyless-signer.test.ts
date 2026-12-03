import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bitcoinMessageHash,deriveAddresses,deriveAllKeys,generateMnemonicPhrase,type UnlockedWallet } from '@smirk/core';
import { extensionOrigin,resolveSignerRequest,type PairGrant,type SignerRequest } from '../keyless-signer';
const keys=deriveAllKeys(generateMnemonicPhrase(),'',3);
const wallet={keys,addresses:deriveAddresses(keys),fingerprint:'disposable-wallet'} as UnlockedWallet;
function harness() {
  let grant:PairGrant|undefined;
  return {
    wallet:()=>wallet,generation:()=>1,grant:async()=>grant,save:async(value?:PairGrant)=>{grant=value;},
    approve:async()=>true,authorize:async()=>{},
  };
}
function request(action:SignerRequest['action'], linkHash:string):SignerRequest{
  return {action,linkHash,id:randomBytes(16).toString('hex'),origin:action==='signProof'?extensionOrigin:null,challenge:action==='signProof'?randomBytes(32).toString('hex'):null};
}
test('paired extension receives a verifiable proof for its exact origin and challenge, then revokes',async()=>{
  const deps=harness(), hash=randomBytes(32).toString('hex'),signal=new AbortController().signal;
  const proof=request('signProof',hash);
  assert.equal((await resolveSignerRequest(proof,deps,signal)).state,'unpaired');
  assert.equal((await resolveSignerRequest(request('pair',hash),deps,signal)).state,'paired');
  const result=await resolveSignerRequest(proof,deps,signal);
  assert.equal(result.state,'signed');
  if(result.state!=='signed') throw Error('Missing verified proof.');
  const raw=Buffer.from(result.signature,'base64'), formatted='Smirk desktop link proof v1\nOrigin: '+proof.origin+'\nChallenge: '+proof.challenge;
  assert.equal(result.address,wallet.addresses.btc);
  assert(secp256k1.verify(raw.subarray(1),bitcoinMessageHash(formatted),keys.btc.publicKey));
  assert(!secp256k1.verify(raw.subarray(1),bitcoinMessageHash(formatted+'!'),keys.btc.publicKey));
  assert.equal((await resolveSignerRequest(request('revoke',hash),deps,signal)).state,'unpaired');
  assert.equal((await resolveSignerRequest(proof,deps,signal)).state,'unpaired');
});
test('rejection, wallet switch, foreign token and unsupported origin cannot sign',async()=>{
  const deps=harness(), hash=randomBytes(32).toString('hex'),signal=new AbortController().signal;
  const pair=request('pair',hash),proof=request('signProof',hash);
  assert.equal((await resolveSignerRequest(pair,{...deps,approve:async()=>false},signal)).state,'denied');
  await resolveSignerRequest(pair,deps,signal);
  assert.equal((await resolveSignerRequest({...proof,origin:'http://example.org'},deps,signal)).state,'denied');
  assert.equal((await resolveSignerRequest({...proof,linkHash:randomBytes(32).toString('hex')},deps,signal)).state,'unpaired');
  assert.equal((await resolveSignerRequest(proof,{...deps,approve:async()=>false},signal)).state,'denied');
  let gen=1;
  assert.equal((await resolveSignerRequest(proof,{...deps,generation:()=>gen,authorize:async()=>{gen++;}},signal)).state,'unavailable');
});
