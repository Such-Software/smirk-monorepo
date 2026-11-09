import assert from 'node:assert/strict';
import {test} from 'node:test';
import {h,render} from 'preact';
import {NativeSwapReceivedWow,type NativeSwapReceivedWowResult} from '../NativeSwapReceivedWow';
import {installMiniDom,miniDocument,byTestId,buttonsByText,click} from './mini-dom';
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
