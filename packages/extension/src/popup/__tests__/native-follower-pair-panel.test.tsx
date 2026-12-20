import './_chrome-stub';
import test from 'node:test';
import assert from 'node:assert/strict';
import {h,render} from 'preact';
import {nativePairFromAssets} from '@smirk/core';
import {NativeFollowerPanel,type NativeFollowerPanelProps} from '../native-follower-panel';
import {byTestId,isDisabled,installMiniDom,miniDocument} from '../../../../ui/src/components/__tests__/mini-dom';

for(const utxo of ['btc','ltc']as const)for(const privacy of ['xmr','wow']as const){
 test(`${utxo}/${privacy} offer and completed credit use their selected coin units`,()=>{
  const restore=installMiniDom(),root=miniDocument.createElement('div'),pair=nativePairFromAssets(utxo,privacy),u=utxo.toUpperCase(),q=privacy.toUpperCase();
  const view={busy:false,closed:false,taker:null,maker:null,takerAvailability:'unavailable',offerScan:'elapsed',offers:[{digest32:'11'.repeat(32),validUntil:'2000000000',sender33:'02'+'22'.repeat(32),proposal:{coin_from:pair.utxoCoinId,coin_to:pair.privacyCoinId,amount_from:'110000',amount_to:privacy==='xmr'?'110000000000':'11000000000',fee_from:'1000',fee_to:privacy==='xmr'?'1000000000':'100000000'}}]};
  const noop=()=>{},props={pair,sourceAvailable:false,availability:{state:'unavailable'},view,relays:[],maxFee:'0.01',canTake:true,onRelays:noop,onMaxFee:noop,onScan:noop,onStopScan:noop,onTake:noop,onAction:noop,onFile:noop,onSettings:noop,onUnlock:noop,onPersistent:noop}as unknown as NativeFollowerPanelProps;
  try{
   render(h(NativeFollowerPanel,props),root as never);
   assert.ok(root.textContent.includes(`You pay0.11 ${q}You receive0.00109838 ${u}`));
   assert.ok(root.textContent.includes(`0.00000162 ${u} claim fee at 1 sat/vB`));
   assert.ok(isDisabled(byTestId(root,'native-taker-select')!));
   const taker={phase:'completed',busy:false,listening:false,foregroundSuspended:false,messages:[],deliveries:[],acks:[],accepts:[],backupFile:{phase:'not-prepared'},backupVersion:'none',signedDeposit:null,economic:null,claimCredit:{state:'verified',receivedAtoms:'109000',feeAtoms:'1000',confirmations:6}};
   const selected = view.offers[0]!.proposal;
   const other = {...view.offers[0], proposal: {...selected, amount_to: '1', amount_from: '2'}};
   for (const offers of [[other, view.offers[0]], []]) {
    for (const reverseMaker of [false, true]) {
     const activeView = {...view, taker, offers, takerTerms: {payPrivacyAtoms: selected.amount_to, receiveUtxoAtoms: selected.amount_from},
      reverseMaker: reverseMaker ? {offerAmounts: {amountFrom: selected.amount_to, amountTo: selected.amount_from}} : null};
     render(h(NativeFollowerPanel, {...props, reverseMaker, view: activeView} as unknown as NativeFollowerPanelProps), root as never);
     assert.ok(root.textContent.includes(`You send 0.11 ${q}, you get 0.0011 ${u}.`));
    }
   }
   assert.match(root.textContent,new RegExp(`Received 0\\.00109 ${u}\\. Fee 0\\.00001 ${u}`));
   assert.match(root.textContent,new RegExp(`${u} received`));
   if(utxo==='btc')assert.doesNotMatch(root.textContent,/Litecoin|\bLTC\b/);
   if(privacy==='xmr')assert.doesNotMatch(root.textContent,/\bWOW\b/);
  }finally{render(null,root as never);restore();}
 });
}
