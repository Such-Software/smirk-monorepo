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
test('primary receive disclosure uses the wallet address, binds the separate challenge and requires specific consent',async()=>{
  const deps=harness(),hash=randomBytes(32).toString('hex'),signal=new AbortController().signal;
  await resolveSignerRequest(request('pair',hash),deps,signal);
  const base=request('signProof',hash),req:SignerRequest={...base,action:'receivePrimaryBtc'};
  assert.equal((await resolveSignerRequest({...req,origin:'https://example.org'},deps,signal)).state,'denied');
  assert.equal((await resolveSignerRequest(req,{...deps,approve:async()=>false},signal)).state,'denied');
  const result=await resolveSignerRequest(req,{...deps,approve:async(_r,_s,address)=>address===wallet.addresses.btc},signal);
  assert.equal(result.state,'receiveAddress');
  if(result.state!=='receiveAddress')throw Error('Missing receive disclosure.');
  const msg='Smirk desktop primary receive v1\nOrigin: '+req.origin+'\nChallenge: '+req.challenge+'\nAddress: '+result.address;
  assert(secp256k1.verify(Buffer.from(result.signature,'base64').subarray(1),bitcoinMessageHash(msg),keys.btc.publicKey));
  assert(!secp256k1.verify(Buffer.from(result.signature,'base64').subarray(1),bitcoinMessageHash(msg+'!'),keys.btc.publicKey));
});
test('payment handoff requires matching trusted origin, valid BTC recipient, canonical satoshis and explicit approval',async()=>{
  const deps=harness(),hash=randomBytes(32).toString('hex'),signal=new AbortController().signal;
  await resolveSignerRequest(request('pair',hash),deps,signal);
  const req:SignerRequest={...request('signProof',hash),action:'openBtcPaymentDraft',recipient:wallet.addresses.btc,amountSats:'1200'};
  let opened=0;
  const adapter={...deps,authorize:async()=>{throw Error('draft must never sign');},openDraft:async(to:string,sats:string,check:()=>void)=>{
    check();assert.equal(to,wallet.addresses.btc);assert.equal(sats,'1200');opened++;return true;
  }};
  for(const change of [{recipient:'wrong'},{amountSats:'0'},{amountSats:'01'},{amountSats:'2100000000000001'},{origin:'https://example.org'}]){
    assert.equal((await resolveSignerRequest({...req,...change},adapter,signal)).state,'denied');
  }
  assert.equal((await resolveSignerRequest(req,{...adapter,approve:async()=>false},signal)).state,'denied');
  assert.equal(opened,0);
  assert.deepEqual(await resolveSignerRequest(req,adapter,signal),{version:1,state:'draftOpened'});
  assert.equal(opened,1);
});

test('desktop signs only a canonical challenge for the displayed website and wallet',async()=>{
  const deps=harness(),hash=randomBytes(32).toString('hex'),signal=new AbortController().signal;
  await resolveSignerRequest(request('pair',hash),deps,signal);
  const origin='https://example.org', message='Smirk Authentication Challenge\nNonce: '+ '55'.repeat(32)+'\nOrigin: '+origin+'\nTimestamp: 1790000000';
  const req:SignerRequest={...request('signProof',hash),action:'signWebsiteLogin',origin,message};
  const result=await resolveSignerRequest(req,{...deps,approve:async r=>r.message===message&&r.origin===origin},signal);
  assert(result.state==='signed');
  assert(secp256k1.verify(Buffer.from(result.signature,'base64').subarray(1),bitcoinMessageHash(message),keys.btc.publicKey));
  for(const changed of [{origin:'https://other.example'},{message:message+'\nOther'},{message:'sign me'}])
    assert.equal((await resolveSignerRequest({...req,...changed},deps,signal)).state,'denied');
  assert.equal((await resolveSignerRequest(req,{...deps,approve:async()=>false},signal)).state,'denied');
  let generation=1;
  assert.equal((await resolveSignerRequest(req,{...deps,generation:()=>generation,authorize:async()=>{generation++;}},signal)).state,'unavailable');
});
test('open swaps is a paired desktop navigation requiring user consent',async()=>{
  const deps=harness(),hash=randomBytes(32).toString('hex'),signal=new AbortController().signal;
  const req:SignerRequest={...request('signProof',hash),action:'openSwap'};
  let opened=0;
  const real={...deps,openSwap:async(current:()=>void)=>{current();opened++;return true;}};
  assert.equal((await resolveSignerRequest(req,real,signal)).state,'unpaired');
  await resolveSignerRequest(request('pair',hash),real,signal);
  assert.equal((await resolveSignerRequest(req,{...real,approve:async()=>false},signal)).state,'denied');
  assert.equal((await resolveSignerRequest({...req,origin:'https://site.example'},real,signal)).state,'denied');
  assert.equal((await resolveSignerRequest(req,real,signal)).state,'swapOpened');
  assert.equal(opened,1);
});

test('NIP-07 main identity and exact note are approved separately',async()=>{
  const deps=harness(),hash=randomBytes(32).toString('hex'),signal=new AbortController().signal;
  await resolveSignerRequest(request('pair',hash),deps,signal);
  const origin='https://notes.example',base={...request('signProof',hash),origin};
  const key=await resolveSignerRequest({...base,action:'shareNostrIdentity'},deps,signal);
  assert(key.state==='nostrIdentity');
  const note={kind:1,content:'A test note',tags:[['t','demo']],created_at:1790000000};
  const message=JSON.stringify([key.pubkey,note]);
  const req:SignerRequest={...base,action:'signNostrNote',message};
  assert.equal((await resolveSignerRequest(req,{...deps,approve:async()=>false},signal)).state,'denied');
  const signed=await resolveSignerRequest(req,{...deps,approve:async (r,_s,pk)=>r.message===message&&pk===key.pubkey&&r.origin===origin},signal);
  assert(signed.state==='nostrSigned');
  const {createHash}=await import('node:crypto');
  const {verifyNostrEventId}=await import('@smirk/core');
  const digest=(content:string)=>createHash('sha256').update(JSON.stringify([0,key.pubkey,note.created_at,note.kind,note.tags,content])).digest('hex');
  assert(verifyNostrEventId(signed.sig,digest(note.content),key.pubkey));
  assert(!verifyNostrEventId(signed.sig,digest(note.content+'!'),key.pubkey));
  for (const changed of [JSON.stringify(['ab'.repeat(32),note]),JSON.stringify([key.pubkey,{...note,kind:27235}])])
    assert.equal((await resolveSignerRequest({...req,message:changed},deps,signal)).state,'denied');
});

test('only the paired and unchanged wallet may return a bounded Tor read', async () => {
  const deps = harness(), hash = randomBytes(32).toString('hex'), signal = new AbortController().signal;
  const req = request('readTorMarket', hash);
  let reads = 0;
  const adapter = {...deps, torRead: async () => { reads++; return 'BTC $50,000'; }};
  assert.equal((await resolveSignerRequest(req, adapter, signal)).state, 'unpaired');
  assert.equal(reads, 0);
  await resolveSignerRequest(request('pair',hash), adapter, signal);
  assert.deepEqual(await resolveSignerRequest(req, adapter, signal), {version:1,state:'torRead',report:'BTC $50,000'});
  assert.equal((await resolveSignerRequest({...req,origin:'https://example.org'}, adapter, signal)).state, 'denied');
  assert.equal((await resolveSignerRequest(req, {...adapter,torRead:async()=>{ throw Error('Tor off'); }}, signal)).state, 'unavailable');
  assert.equal((await resolveSignerRequest(req, {...adapter,torRead:async()=>{ await deps.save(); return 'X'; }}, signal)).state, 'unpaired');
});

test('Desktop persists the browser Tor requirement and rechecks it through authorization', async () => {
  const deps = harness(), hash = randomBytes(32).toString('hex'), signal = new AbortController().signal;
  const strictPair = request('pairTor',hash);
  assert.equal((await resolveSignerRequest(strictPair,deps,signal)).state,'pairedTor');
  assert.equal((await deps.grant())?.requireTor,true);
  assert.equal((await resolveSignerRequest(request('status',hash),deps,signal)).state,'pairedTor');
  const proof = request('signProof',hash);
  let approved = 0, authorized = 0;
  let epoch = 1, connected = false;
  const adapter = {...deps,
    approve:async()=>{approved++;return true;},
    authorize:async()=>{authorized++;},
    captureTor:()=> {
      const captured=epoch;
      return {assertCurrent(){if(captured!==epoch) throw Error('route changed');},
        async ready(){if(!connected) throw Error('Tor offline');}};
    },
  };
  assert.equal((await resolveSignerRequest(proof,adapter,signal)).state,'torRequired');
  assert.equal((await resolveSignerRequest({...proof,action:'openSwap'},adapter,signal)).state,'torRequired');
  assert.equal((await resolveSignerRequest({...proof,action:'shareNostrIdentity',origin:'https://notes.example'},adapter,signal)).state,'torRequired');
  assert.equal(approved,0);
  connected=true;
  assert.equal((await resolveSignerRequest(proof,{...adapter,approve:async()=>{approved++;epoch++;return true;}},signal)).state,'torRequired');
  assert.equal(authorized,0);
  assert.equal((await resolveSignerRequest(proof,{...adapter,authorize:async()=>{authorized++;connected=false;}},signal)).state,'torRequired');
  connected=true;
  assert.equal((await resolveSignerRequest(proof,adapter,signal)).state,'signed');
  const relax = request('useDesktopNetwork',hash);
  assert.equal((await resolveSignerRequest(relax,{...adapter,approve:async()=>false},signal)).state,'denied');
  assert.equal((await deps.grant())?.requireTor,true);
  assert.equal((await resolveSignerRequest(relax,adapter,signal)).state,'paired');
  assert.deepEqual(await deps.grant(),{linkHash:hash,fingerprint:wallet.fingerprint});
});

test('a linked offer can only be selected from the current Desktop taker, after consent',async()=>{
  const { registerLinkedOfferBook, selectLinkedOffer, currentLinkedOffer, nextLinkedOffer } =
    await import('../../../extension/src/popup/linked-basicswap-offer');
  const original = {
    digest32:'11'.repeat(32), eventId32:'22'.repeat(32), offerId28:'33'.repeat(28),
    validUntil:String(Math.floor(Date.now()/1000)+600),
    proposal:{coin_from:'2',coin_to:'6',amount_from:'100000',amount_to:'45000000000',
      min_bid_amount:'50000',fee_from:'1000',fee_to:'10000',lock_type:'2',lock_value:'7200'},
  };
  let snapshot = {scopeKey:crypto.randomUUID(), settlement:{state:'idle'}, offers:[original], busy:false};
  const selected:string[]=[];
  const unregister=registerLinkedOfferBook({
    snapshot:()=>snapshot as unknown as ReturnType<import('../../../extension/src/popup/native-swap-session').NativeSwapSession['view']>,
    select:offer=>{selected.push(offer.digest);},
  });
  try {
    const deps={...harness(),nextOffer:nextLinkedOffer,checkOffer:currentLinkedOffer,selectOffer:selectLinkedOffer,
      authorize:async()=>{assert.fail('A swap offer review must never authorize a spend.');}};
    const hash=randomBytes(32).toString('hex'),signal=new AbortController().signal;
    await resolveSignerRequest(request('pair',hash),deps,signal);
    const req={...request('signProof',hash),action:'readSwapOffer' as const};
    const read=await resolveSignerRequest(req,deps,signal);
    assert.equal(read.state,'swapOffer');
    if(read.state!=='swapOffer') throw Error('Missing public offer.');
    const row=JSON.parse(read.report);
    assert.deepEqual([row.protocol,row.pay,row.receive,row.payAtoms,row.receiveAtoms],['BasicSwap','xmr','btc','45000000000','100000']);
    const review={...req,action:'reviewSwapOffer' as const,message:read.report};
    assert.equal((await resolveSignerRequest({...review,origin:'https://site.example'},deps,signal)).state,'denied');
    assert.equal((await resolveSignerRequest(review,{...deps,approve:async()=>false},signal)).state,'denied');
    for(const change of [{payAtoms:'2'},{receiveAtoms:'1'},{protocol:'EigenSwap'},{scope:crypto.randomUUID()},{offerId:'00'.repeat(28)},{feeFrom:'9'},{expires:'1'}]){
      assert.notEqual((await resolveSignerRequest({...review,message:JSON.stringify({...row,...change})},deps,signal)).state,'offerSelected');
    }
    const moved={...deps,approve:async()=>{snapshot={...snapshot,scopeKey:crypto.randomUUID()};return true;}};
    assert.notEqual((await resolveSignerRequest(review,moved,signal)).state,'offerSelected');
    snapshot={...snapshot,scopeKey:row.scope,busy:true};
    assert.equal(nextLinkedOffer(undefined),'');
    assert.notEqual((await resolveSignerRequest(review,deps,signal)).state,'offerSelected');
    assert.deepEqual(selected,[]);
    snapshot={...snapshot,busy:false};
    assert.equal((await resolveSignerRequest(review,deps,signal)).state,'offerSelected');
    assert.deepEqual(selected,[original.digest32]);
  }finally{unregister();}
});
