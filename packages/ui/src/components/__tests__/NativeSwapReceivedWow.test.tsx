import assert from 'node:assert/strict';
import {test} from 'node:test';
import {h,render} from 'preact';
import {NativeSwapReceivedWow,nativeReceivedWowPublicReceipt,type NativeSwapReceivedWowResult} from '../NativeSwapReceivedWow';
import {installMiniDom,miniDocument,byTestId,buttonsByText,click} from './mini-dom';

function publicReceipt(){
 const fields=['session32','transaction32','wireDigest32','recipientAddressSha256','tipHash32','settlementCaseId32','descriptorDigest32','openedCheckpointDigest32','checkpointDigest32','graphDigest32','sourceV5Digest32','backendIdentity32','operation32','planDigest32','authorityHistory32','fundingTxid32','fundingWireDigest32','capsuleDigest32'];
 return {...Object.fromEntries(fields.map(key=>[key,'a'.repeat(64)])),schema:1,kind:'historical-native-wow-recipient-credit',asset:'wow',pairId:'ltc-wow',receivedAtoms:'100',feeAtoms:'0',principalAtoms:'100',fundingAsset:'ltc',fundingPrincipalAtoms:'110000',fundingFeeAtoms:'0',confirmations:10,inclusionHeight:100,tipHeight:109,recipientOwnershipVerified:true,amountCommitmentsVerified:true,canonicalTransactionHashVerified:true,nativeSignedWireMatched:true,chainTrust:'selected-backend-daemon',chainworkVerified:false,canFund:false,financialAuthority:false};
}
test('public receipt accepts a genuine zero-fee shape and exposes only finite public fields',()=>{
 let privateReads=0;const receipt={...publicReceipt(),privateViewKey:'synthetic-private-material'};
 Object.defineProperty(receipt,'secret',{enumerable:true,get(){privateReads++;throw Error('must not read');}});
 const projected=nativeReceivedWowPublicReceipt(receipt);assert.ok(projected);
 const decoded=JSON.parse(projected);assert.equal(decoded.feeAtoms,'0');assert.equal(decoded.chainTrust,'selected-backend-daemon');assert.equal(decoded.chainworkVerified,false);
 assert.equal(decoded.privateViewKey,undefined);assert.equal(decoded.secret,undefined);assert.equal(privateReads,0);
 assert.equal(projected.includes('synthetic-private-material'),false);
});
test('public receipt rejects malformed amounts, missing proof and accessor-backed public evidence',()=>{
 for(const patch of [{asset:'xmr'},{fundingFeeAtoms:'-1'},{fundingPrincipalAtoms:'0'},{fundingFeeAtoms:'18446744073709551616'},{feeAtoms:'00'},{feeAtoms:'-1'},{receivedAtoms:'0'},{principalAtoms:'99'},{confirmations:9,tipHeight:108},{nativeSignedWireMatched:false},{chainworkVerified:true},{fundingTxid32:'0'.repeat(64)}])assert.equal(nativeReceivedWowPublicReceipt({...publicReceipt(),...patch}),null);
 let reads=0;const receipt=publicReceipt();Object.defineProperty(receipt,'transaction32',{get(){reads++;return 'b'.repeat(64);}});
 assert.equal(nativeReceivedWowPublicReceipt(receipt),null);assert.equal(reads,0);
});
test('only a verified receipt renders received amounts; waiting and unknown never claim completion or run actions',()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div');let checks=0,closes=0;
 try{
  const show=(result:NativeSwapReceivedWowResult,busy=false)=>render(h(NativeSwapReceivedWow,{result,backendLabel:'Selected backend',busy,onCheck:()=>checks++,onClose:()=>closes++}),root as unknown as Element);
  for(const result of [{state:'checking'},{state:'waiting',reason:'confirmations',observedConfirmations:9,minimumConfirmations:10},{state:'unknown',reason:'evidence-unavailable'},{state:'unknown',reason:'verification-refused'}] as const){show(result);assert.equal(byTestId(root,'native-received-wow-verified'),null);assert.equal(checks,0);assert.equal(closes,0);}
  show({state:'verified',receipt:{transaction32:'a'.repeat(64),receivedAtoms:'900',feeAtoms:'100',confirmations:10,chainTrust:'selected-backend-daemon',chainworkVerified:false,financialAuthority:false}});
  assert.ok(byTestId(root,'native-received-wow-verified'));assert.match(root.textContent,/chain is not independently verified/);
  click(buttonsByText(root,/Check again/)[0]!);assert.equal(checks,1);assert.equal(closes,0);
  show({state:'unknown',reason:'evidence-unavailable'},true);const disabled=buttonsByText(root,/Check again/)[0]!;disabled.removeAttribute('disabled');click(disabled);assert.equal(checks,1);
 }finally{render(null,root as unknown as Element);restore();}
});

test('WOW display uses registry precision and exact integers through the full amount range',()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div');
 try{for(const[atoms,display]of [['1','0.00000000001 WOW'],['10551500000','0.105515 WOW'],['18446744073709551615','184467440.73709551615 WOW']]){
  render(h(NativeSwapReceivedWow,{result:{state:'verified',receipt:{transaction32:'a'.repeat(64),receivedAtoms:atoms,feeAtoms:'448500000',confirmations:10,chainTrust:'selected-backend-daemon',chainworkVerified:false,financialAuthority:false}},backendLabel:'Selected backend',busy:false,onCheck(){},onClose(){}}),root as unknown as Element);
  assert(root.textContent.includes(display));assert(root.textContent.includes('0.004485 WOW'));assert(!root.textContent.includes('atomic units'));
 }}finally{render(null,root as unknown as Element);restore();}
});

test('private BTC/XMR receipt preserves actual asset identity and twelve-decimal amounts',()=>{
 const value={...publicReceipt(),asset:'xmr' as const,pairId:'btc-xmr',fundingAsset:'btc',receivedAtoms:'999999999',principalAtoms:'1000000000',feeAtoms:'1',fundingPrincipalAtoms:'100000',fundingFeeAtoms:'10000'};
 const publicValue=nativeReceivedWowPublicReceipt(value);assert.ok(publicValue);assert.equal(JSON.parse(publicValue).asset,'xmr');assert.equal(JSON.parse(publicValue).fundingAsset,'btc');
 assert.equal(nativeReceivedWowPublicReceipt({...value,fundingAsset:'ltc'}),null);assert.equal(nativeReceivedWowPublicReceipt({...value,asset:'wow'}),null);
 const restore=installMiniDom(),root=miniDocument.createElement('div');try{render(h(NativeSwapReceivedWow,{result:{state:'verified',receipt:value},backendLabel:'Selected backend',busy:false,onCheck(){},onClose(){}}),root as unknown as Element);assert(root.textContent.includes('Received XMR'));assert(root.textContent.includes('0.000000000001 XMR'));}finally{render(null,root as unknown as Element);restore();}
});
