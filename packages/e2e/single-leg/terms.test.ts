import test from 'node:test';
import assert from 'node:assert/strict';
import { isConfirmed, relayGate, verifyFee } from './terms.js';

for (const [asset, amount, cap, total, excess, path] of [
  ['ltc','0.001','0.00005','0.00105','0.00005001','utxo/broadcast'],
  ['wow','0.1','0.01','0.11','0.01000000001','lws/submit_tx'],
  ['xmr','0.001','0.0005','0.0015','0.000500000001','lws/submit_tx'],
] as const) {
  const ticker = asset.toUpperCase();
  const url = 'https://api.smirk.cash/api/v1/wallet/' + path;
  test(asset + ' final review binds every field and caps fees', () => {
    const text = `Send ${amount} ${ticker} to receiver\nMaximum network fee: ${cap} ${ticker}\nTotal debit: ${total} ${ticker}`;
    assert.equal(verifyFee(asset,'receiver',text), asset === 'ltc' ? 5000n : asset === 'xmr' ? 500000000n : 1000000000n);
    for (const changed of [text.replace('receiver','receiver-more'), text.replace(cap,excess), text.replace(cap,'0'),
      text.replace(amount,'1'), text.replace(total,'9'), text.replace(ticker,'BTC'), text+'\nextra'])
      assert.throws(()=>verifyFee(asset,'receiver',changed));
  });
  test(asset + ' dry, early and mismatched attempts never open the gate', () => {
    const early = relayGate(asset);
    early.verify(0);
    assert.equal(early.permit('alice','POST',url,asset),false);
    assert.throws(()=>early.arm());
    for (const args of [['bob','POST',url,asset], ['alice','POST',url+'?changed',asset],
      ['alice','POST',url,'btc'], ['alice','GET',url,asset]] as const) {
      const gate = relayGate(asset);
      gate.arm();
      assert.equal(gate.permit(args[0],args[1],args[2],args[3]),false);
      assert.equal(gate.permit('alice','POST',url,asset),false);
      assert.throws(()=>gate.verify(1));
    }
  });
  test(asset + ' only a single authorized relay can pass', () => {
    const gate = relayGate(asset);
    gate.arm();
    assert.equal(gate.permit('alice','POST',url,asset),true);
    gate.verify(1);
    assert.throws(()=>gate.arm());
    assert.equal(gate.permit('alice','POST',url,asset),false);
    assert.throws(()=>gate.verify(1));
  });
}

test('only a mined LTC height or sufficient explicit depth proves receipt', () => {
  assert.ok(isConfirmed('ltc','Block #321'));
  assert.ok(isConfirmed('ltc','1 confirmation (block #321)'));
  assert.ok(isConfirmed('wow','4 confirmations (block #321)'));
  assert.ok(!isConfirmed('wow','Block #321'));
  assert.ok(!isConfirmed('wow','3 confirmations (block #321)'));
  for (const status of [undefined,'Block #0','Unconfirmed (in mempool)','Broadcast, waiting for confirmation'])
    assert.ok(!isConfirmed('ltc',status));
});
