import { test } from 'node:test';
import assert from 'node:assert/strict';
import { descriptorSha256, NIP98_KIND, requestDescriptor } from '@smirk/core';
import { btc, LoginGate, nostr } from './login';

const api = 'https://127.0.0.1:19837/api/v1';
const wallet = {fingerprint:'fixture',keys:[{asset:'btc',public_key:'fixture'}]};
const pub = 'fixture-nostr';
const exists = {exists:true,keys_valid:true};
const fresh = async () => exists;
const reply = {is_new:false,user:{id:'fixture',nostr_pubkey:pub}};
const base = {seed_fingerprint:wallet.fingerprint,keys:wallet.keys,onboarding_intent:'import'};
const legacy = {...base,signature:'unsigned-fixture'};

function proof(nonce = 'fixture', key = pub, origin = api) {
  const event = {kind:NIP98_KIND,pubkey:key,content:'',tags:[
    ['u',origin+nostr],['method','POST'],['purpose','nostr_register'],['challenge',nonce],
    ['payload', descriptorSha256(requestDescriptor('POST','/api/v1'+nostr,'',''))],
  ]};
  return {...base,nonce,nostr_token:'Nostr '+Buffer.from(JSON.stringify(event)).toString('base64')};
}

function gate(native = true) {
  const g = new LoginGate(api,native,wallet,pub);
  g.restored(exists);
  if (native) {
    g.beginChallenge();
    g.acceptChallenge({nonce:'fixture'});
  }
  return g;
}

test('missing account and mismatched public keys never reach challenge or either login', async () => {
  for (const native of [true,false]) {
    for (const bad of [undefined,{exists:false},{exists:true,keys_valid:false},{...exists,error:true}]) {
      const g = new LoginGate(api,native,wallet,pub);
      assert.throws(()=>g.restored(bad));
      assert.throws(()=>g.beginChallenge());
      await assert.rejects(g.begin(nostr,proof(),fresh));
      await assert.rejects(g.begin(btc,legacy,fresh));
      const changed = gate(native);
      await assert.rejects(changed.begin(native?nostr:btc,native?proof():legacy,async()=>bad));
      assert.equal(changed.authenticated,false);
    }
  }
});

test('Nostr restore pins the original identity, selected QA URL and unrepeated challenge', async () => {
  const g = gate();
  for (const bad of [proof('other'),proof('fixture','wrong'),proof('fixture',pub,'https://other.invalid'),
    {...proof(),wallet_birthday:1},{...proof(),keys:[]},{...proof(),seed_fingerprint:'other'}]) {
    await assert.rejects(g.begin(nostr,bad,fresh));
  }
  await assert.rejects(g.begin(btc,legacy,fresh));
  await g.begin(nostr,proof(),fresh);
  assert.equal(g.authenticated,false);
  await assert.rejects(g.begin(nostr,proof(),fresh));
  g.finish(nostr,200,reply);
  assert.equal(g.authenticated,true);
  g.restored(exists);
  g.beginChallenge();
  assert.throws(()=>g.acceptChallenge({nonce:'fixture'}));
});

test('only a known-account collision or explicit PoW rejection permits BTC fallback', async () => {
  for (const status of [400,409]) {
    const g = gate();
    await g.begin(nostr,proof(),fresh);
    g.finish(nostr,status,status===400?{code:'POW_REQUIRED'}:{});
    assert.equal(g.authenticated,false);
    await g.begin(btc,legacy,fresh);
    g.finish(btc,200,{...reply,user:{id:'fixture'}});
    assert.equal(g.authenticated,true);
  }
  const refused = gate();
  await refused.begin(nostr,proof(),fresh);
  assert.throws(()=>refused.finish(nostr,401,{}));
  await assert.rejects(refused.begin(btc,legacy,fresh));
});

test('BTC-only canary blocks Nostr and rejects newly created or changed accounts', async () => {
  const g = gate(false);
  assert.throws(()=>g.beginChallenge());
  await assert.rejects(g.begin(nostr,proof(),fresh));
  await assert.rejects(g.begin(btc,{...legacy,invite_code:'fixture'},fresh));
  await g.begin(btc,legacy,fresh);
  g.finish(btc,200,reply);
  assert.equal(g.authenticated,true);
  g.restored(exists);
  await g.begin(btc,legacy,fresh);
  assert.throws(()=>g.finish(btc,200,{...reply,user:{id:'other'}}));
  assert.equal(g.authenticated,false);
  const created = gate(false);
  await created.begin(btc,legacy,fresh);
  assert.throws(()=>created.finish(btc,200,{...reply,is_new:true}));
  assert.equal(created.authenticated,false);
});

test('BTC import only admits the paired legacy proof on the same hardened wallet',async()=>{
  const proof={...legacy,rotation_public_key:'prior',rotation_signature:'fixture'};
  await assert.rejects(gate(false).begin(btc,proof,fresh));
  const g=new LoginGate(api,false,wallet,pub,'prior');
  g.restored(exists);
  await assert.rejects(g.begin(btc,{...proof,rotation_public_key:'wrong'},fresh));
  await assert.rejects(g.begin(btc,{...proof,rotation_signature:undefined},fresh));
  await g.begin(btc,proof,fresh);
  g.finish(btc,200,reply);
  assert.equal(g.authenticated,true);
});
