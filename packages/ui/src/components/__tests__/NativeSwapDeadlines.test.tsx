import test from 'node:test';import assert from 'node:assert/strict';import {h} from 'preact';import render from 'preact-render-to-string';
import {NativeSwapDeadlines} from '../NativeSwapDeadlines';import type {NativeSwapDeadlineObservation} from '@smirk/core';
const row:NativeSwapDeadlineObservation={schema:1,source32:'11'.repeat(32),anchorHeight:'100',anchorHash32:'22'.repeat(32),chainMedianTime:'100000',observedAt:'100000',refundMaturesAtMtp:'115360',releaseBeforeMtp:'111760',peerRecoveryMaturesAtMtp:null,refundSpendMaturesAtHeight:'110',trust:'selected-backend-node',financialAuthority:false};

test('explicit Bitcoin presentation keeps the same observed timing without Litecoin labels',()=>{
 const html=render(h(NativeSwapDeadlines,{observation:row,utxoSymbol:'BTC'}));
 assert.ok(html.includes('Bitcoin block 110'));
 assert.ok(!html.includes('Litecoin'));
 assert.ok(html.includes('115360 Unix seconds'));
 assert.ok(html.includes('Fresh native checks'));
});
test('display separates time maturity, safety cutoff, block-height recovery and source trust',()=>{
 const html=render(h(NativeSwapDeadlines,{observation:row}));for(const value of ['115360 Unix seconds','111760 Unix seconds','Litecoin block 110','not independent chainwork verification','Fresh native checks'])assert.ok(html.includes(value));
 assert.ok(!html.includes('<button'));
});
test('missing and malformed historical timing never invents a maturity',()=>{
 for(const observation of [null,{...row,financialAuthority:true}as never]){const html=render(h(NativeSwapDeadlines,{observation}));assert.ok(html.includes('Chain timing is unknown'));assert.ok(!html.includes('115360'));}
 const html=render(h(NativeSwapDeadlines,{observation:{...row,refundMaturesAtMtp:null,releaseBeforeMtp:null}}));assert.ok(html.includes('Unknown until confirmed parent inclusion'));
});
