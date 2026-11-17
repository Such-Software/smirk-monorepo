import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { WalletKeystore } from '../../keystore';
import { generateMnemonicPhrase } from '../../hd';
import { InMemoryStorage } from '../../state/platform';
import { privacyLedgerNamespace, wowLedgerNamespace } from '../wow-spend-ledger-record';
import { utxoLedgerNamespace, ltcLedgerNamespace, utxoLedgerDatabase, utxoLedgerLatchKey } from '../utxo-spend-ledger';
import { encodeSpendLedgerBackup, decodeSpendLedgerBackup, validateSpendLedgerBackup } from '../spend-ledger-backup';

test('actual wallet codecs separate assets and preserve legacy namespace and ciphertext interpretation', async () => {
  const owner = new WalletKeystore(new InMemoryStorage());
  const wallet = await owner.createWallet({mnemonic:generateMnemonicPhrase(),password:randomBytes(24).toString('hex')});
  try {
    const wow = await owner.captureWowLedgerCodec(wallet), xmr = await owner.capturePrivacyLedgerCodec(wallet,'xmr');
    const ltc = await owner.captureLtcLedgerCodec(wallet), btc = await owner.captureUtxoLedgerCodec(wallet,'btc');
    assert.equal(wow.namespace,wowLedgerNamespace(wallet.fingerprint));
    assert.equal(ltc.namespace,ltcLedgerNamespace(wallet.fingerprint));
    assert.notEqual(xmr.namespace,wow.namespace); assert.notEqual(btc.namespace,ltc.namespace);
    assert.equal(xmr.namespace,privacyLedgerNamespace(wallet.fingerprint,'xmr'));
    assert.equal(btc.namespace,utxoLedgerNamespace(wallet.fingerprint,'btc'));
    const common={schema:1 as const,genesis:'11'.repeat(32),revision:1,fence:'22'.repeat(32),operations:[]};
    const w=wow.seal({...common,namespace:wow.namespace}), x=xmr.seal({...common,asset:'xmr',namespace:xmr.namespace});
    const l=ltc.seal({...common,namespace:ltc.namespace}), b=btc.seal({...common,asset:'btc',namespace:btc.namespace});
    assert.equal(Object.hasOwn(w,'asset'),false); assert.equal(Object.hasOwn(l,'asset'),false);
    assert.equal(xmr.open(x).asset,'xmr'); assert.equal(btc.open(b).asset,'btc');
    assert.throws(()=>wow.open(x)); assert.throws(()=>ltc.open(b));
    assert.throws(()=>xmr.open({...w,asset:'xmr',namespace:xmr.namespace}));
    assert.throws(()=>btc.open({...l,asset:'btc',namespace:btc.namespace}));
    assert.throws(()=>wow.seal({...common,asset:'xmr',namespace:wow.namespace}));
    assert.throws(()=>ltc.seal({...common,asset:'btc',namespace:ltc.namespace}));
    assert.notEqual(WalletKeystore.privacySpendGateFor(wallet,'xmr'),WalletKeystore.wowSpendGateFor(wallet));
    assert.notEqual(WalletKeystore.utxoSpendGateFor(wallet,'btc'),WalletKeystore.ltcSpendGateFor(wallet));
    assert.throws(()=>WalletKeystore.privacySpendGateFor(wallet,'unknown' as never));
    assert.throws(()=>WalletKeystore.utxoSpendGateFor(wallet,'unknown' as never));
    assert.notEqual(utxoLedgerDatabase('btc'),utxoLedgerDatabase('ltc'));
    assert.notEqual(utxoLedgerLatchKey(wallet.fingerprint,'btc'),utxoLedgerLatchKey(wallet.fingerprint,'ltc'));
    await owner.lock(); assert.throws(()=>btc.open(b)); assert.throws(()=>xmr.open(x));
  } finally { await owner.lock(); }
});

test('backup transport retains explicit asset on every page and refuses mixed history', () => {
  const fail=(cause:string):never=>{throw new Error(cause);};
  for(const asset of ['btc','xmr'] as const){
    const page={asset,schema:1 as const,namespace:'33'.repeat(32),genesis:'11'.repeat(32),revision:1,fence:'22'.repeat(32),ciphertext:new Uint8Array(40)};
    const head={...page,schema:2 as const,revision:2,history:[page]};
    const encoded=encodeSpendLedgerBackup(head),checked=validateSpendLedgerBackup(encoded,head.namespace,4096,fail);
    assert.deepEqual(decodeSpendLedgerBackup(checked),head);
    assert.throws(()=>validateSpendLedgerBackup({...encoded,history:[{...encoded.history![0],asset:asset==='btc'?'xmr':'btc'}]},head.namespace,4096,fail));
    assert.throws(()=>validateSpendLedgerBackup({...encoded,asset:'wow'},head.namespace,4096,fail));
  }
});
