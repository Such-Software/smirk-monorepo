import test from 'node:test';
import assert from 'node:assert/strict';
import {primary,checkPrice,checkQuote,readFee} from './thor-self-check.mjs';
const url=primary+'quote/swap?from_asset=BTC.BTC&to_asset=LTC.LTC&amount=49500&affiliate=suchsoftware&affiliate_bps=25&tolerance_bps=300&destination=self';
const quote={expected_amount_out:'49000000',fees:{asset:'LTC.LTC',affiliate:'123000',total:'1000000'},expiry:Math.floor(Date.now()/1000)+1200,memo:'=:L:self:47530000/1/0:suchsoftware:25'};
const prompt='Send 0.000495 BTC to vault\nMaximum network fee: 0.000005 BTC\nTotal debit: 0.0005 BTC';
const btc={balance_asset:'10000',balance_rune:'5000',status:'Available'};
const ltc={...btc,balance_asset:'10000000'};
test('quote verifies the affiliate and exact self destination',()=>{
  checkQuote(url,quote,'self');
  checkQuote(url,{...quote,memo:'=:l:self:47530000:suchsoftware:25'},'self');
  checkQuote(url.replace('&destination=self',''),quote);
  for(const bad of [url+'&affiliate=other',url.replace('49500','99500'),url.replace('self','other'),url.replace('25','50')])
    assert.throws(()=>checkQuote(bad,quote,'self'));
  for(const bad of ['=:L:else:47530000:suchsoftware:25','=:L:self:47529999:suchsoftware:25','=:L:self:47530000:other:25','=:L:self:47530000','=:L:self:47530000:suchsoftware:26'])
    assert.throws(()=>checkQuote(url,{...quote,memo:bad},'self'));
  assert.throws(()=>checkQuote(url,{...quote,expiry:0},'self'));
});
test('combined debit capped even when network fee changes',()=>{
  assert.equal(readFee(prompt,'vault'),500n);
  for(const bad of [prompt.replace('vault','unrelated'),prompt.replace('005 BTC','00501 BTC'),prompt.replace('495','496'),prompt.replace('0.0005 BTC','0.0004 BTC'),prompt+'\nextra'])
    assert.throws(()=>readFee(bad,'vault'));
});
test('quoted all-in price includes the maximum network fee',()=>{
  checkPrice(quote,btc,ltc);
  checkPrice({...quote,expected_amount_out:'47500000'},btc,ltc);
  assert.throws(()=>checkPrice({...quote,expected_amount_out:'47499999'},btc,ltc));
  assert.throws(()=>checkPrice(quote,btc,{...ltc,status:'Suspended'}));
});
