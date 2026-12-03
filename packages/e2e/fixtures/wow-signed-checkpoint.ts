import { initializeWithArtifactDigest, walletWasmArtifactDigest } from '@smirk/wasm';
import { api, generateMnemonicPhrase, writeBackendConfig } from '@smirk/core';
import { ed25519 } from '@noble/curves/ed25519';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { send } from '../../extension/src/popup/send-handler';
import { storage, walletKeystore } from '../../extension/src/popup/singletons';

const point = ed25519.ExtendedPoint;
const {n} = ed25519.CURVE;
const little = (bytes: Uint8Array) => BigInt('0x'+bytesToHex(new Uint8Array(bytes).reverse()));
const scalar = (bytes: Uint8Array) => little(keccak_256(bytes)) % n;
const pack = (value: bigint) => hexToBytes(value.toString(16).padStart(64,'0')).reverse();
const H = point.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
const asHex = (p: typeof point.BASE) => bytesToHex(p.toRawBytes());
const amount = 1_000_000_000_000n;
let wallet, recipient;
let submitFetches = 0;
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (url.pathname.endsWith('/submit_tx')) submitFetches++;
  return nativeFetch(input, init);
};
Object.assign(window,{probe:{
  async prepare(password) {
    await initializeWithArtifactDigest(new Uint8Array(await fetch('/wallet.wasm').then(r=>r.arrayBuffer())));
    if(walletWasmArtifactDigest().state!=='ready') throw Error('WASM did not pin');
    const config = { url:location.origin+'/api/v1', apiStyle:'namespaced' as const, chosenAt:Date.now() };
    api.setBaseUrl(config.url);
    api.setWalletApiStyle(config.apiStyle);
    await writeBackendConfig(storage,config);
    wallet = await walletKeystore.createWallet({mnemonic:generateMnemonicPhrase(),password});
    recipient = wallet.addresses;
    const source = {};
    for (const asset of ['wow'] as const) {
      await walletKeystore.installPrivacySpendLedger(wallet,asset);
      const txPub = point.BASE.multiply(57n);
      const shared = scalar(concatBytes(txPub.multiply(little(wallet.keys[asset].privateViewKey)*8n%n).toRawBytes(),Uint8Array.of(0)));
      const mask = scalar(concatBytes(new TextEncoder().encode('commitment_mask'),pack(shared)));
      const pub = point.BASE.multiply(shared).add(point.fromHex(wallet.keys[asset].publicSpendKey));
      const commit = point.BASE.multiply(mask).add(H.multiply(amount));
      source[asset] = { per_byte_fee:1, fee_mask:1,outputs:[{amount:amount.toString(),public_key:asHex(pub),tx_pub_key:asHex(txPub),index:0,global_index:7,height:1,
        rct:asHex(commit),spend_key_images:[],subaddr_index:{major:0,minor:0}}]};
    }
    const decoys = [100,300,500].map(start => Array.from({length:70},(_,i)=>({global_index:i+start,public_key:asHex(point.BASE.multiply(BigInt(i+start))),rct:asHex(point.BASE.multiply(BigInt(i+start+1000)))})));
    await fetch('/fixtures',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source,decoys})});
  },
  async inspect(wire, password) {
    if (!wallet) {
      await initializeWithArtifactDigest(new Uint8Array(await fetch('/wallet.wasm').then(r=>r.arrayBuffer())));
      wallet = await walletKeystore.unlock(password);
    }
    const codec = await walletKeystore.captureWowLedgerCodec(wallet);
    const db = await new Promise((resolve,reject) => {
      const r = indexedDB.open('smirk-wallet-wow-spend-ledger-v1');
      r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    try {
      const envelope = await new Promise((resolve,reject) => {
        const tx = db.transaction('wallets', 'readonly');
        const r = tx.objectStore('wallets').get(codec.namespace);
        tx.oncomplete = () => resolve(r.result); tx.onabort = () => reject(tx.error);
      });
      const rows = codec.open(envelope).operations;
      if(rows.length !== 1) throw Error('Unexpected operation count.');
      const [row] = rows;
      return {phase:row.phase, wireMatches:row.signed?.wireHex === wire, attempts:row.signed?.attempts.map(a=>a.state)};
    } finally { db.close(); }
  },
  send(asset) {return send(wallet,{fromAssetId:asset,amountAtomic:1_000_000n,toAddress:recipient[asset],feeRateSatPerVb:1,sweep:false});},
  submitFetches() { return submitFetches; },
}});
