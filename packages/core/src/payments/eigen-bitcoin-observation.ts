import { bech32 } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { smirkBackendBinding } from '../chain/smirk-backend';
import { chainProviders, utxoProviderGeneration } from '../chain/registry';
import type { ConfirmedBitcoinTransaction } from '../api/wallet-utxo';

const hash256 = (bytes: Uint8Array) => sha256(sha256(bytes));
const hashPattern = /^[0-9a-f]{64}$/;
const refuse = (): never => { throw Error('Bitcoin transaction inclusion could not be verified.'); };

/** Verify an observed spender against the separately selected block and saved funding outpoint. */
export function verifyEigenBitcoinSpend(
  proof: ConfirmedBitcoinTransaction,
  expected: {txid:string; height:number; blockHash:string; fundingTxid:string; vout:number},
): {inputIndex:number} {
  if (!proof || !hashPattern.test(expected.txid) || !hashPattern.test(expected.blockHash) ||
      !hashPattern.test(expected.fundingTxid) || !Number.isSafeInteger(expected.vout) ||
      expected.vout < 0 || expected.vout > 0xffffffff || !Number.isSafeInteger(expected.height) ||
      expected.height < 1 || proof.height !== expected.height || !/^[0-9a-f]{160}$/.test(proof.header) ||
      !Number.isSafeInteger(proof.position) || proof.position < 0 || proof.position > 0xffffffff ||
      !Array.isArray(proof.merkle) || proof.merkle.length > 32 ||
      typeof proof.raw !== 'string' || proof.raw.length > 8_000_000) return refuse();
  const header = hexToBytes(proof.header);
  if (bytesToHex(hash256(header).reverse()) !== expected.blockHash) return refuse();
  const tx = Transaction.fromRaw(hexToBytes(proof.raw), {allowUnknownInputs:true, allowUnknownOutputs:true});
  if (tx.id !== expected.txid) return refuse();
  let current = hexToBytes(tx.id).reverse();
  let position = proof.position;
  for (const sibling of proof.merkle) {
    if (typeof sibling !== 'string' || !hashPattern.test(sibling)) return refuse();
    const other = hexToBytes(sibling).reverse();
    current = hash256(position % 2 ? concatBytes(other,current) : concatBytes(current,other));
    position = Math.floor(position / 2);
  }
  if (position || bytesToHex(current) !== bytesToHex(header.subarray(36,68))) return refuse();
  for (let index=0; index<tx.inputsLength; index++) {
    const input=tx.getInput(index);
    if (input.index === expected.vout && input.txid && bytesToHex(input.txid) === expected.fundingTxid)
      return {inputIndex:index};
  }
  return refuse();
}

/** Read using the active wallet backend, retaining its routing epoch through validation. */
export async function readEigenBitcoinSpend(
  expected: Parameters<typeof verifyEigenBitcoinSpend>[1], signal: AbortSignal, assertWalletCurrent: () => void,
) {
  const provider = chainProviders.utxo('btc');
  const epoch = utxoProviderGeneration(chainProviders,'btc');
  const binding = smirkBackendBinding(provider);
  if (!binding || binding.asset !== 'btc' || epoch === undefined ||
      binding.client.getWalletApiStyle() !== 'namespaced') return refuse();
  const client = binding.client;
  const generation = client.getBackendGeneration();
  const assertCurrent = () => {
    assertWalletCurrent();
    if (signal.aborted || epoch !== utxoProviderGeneration(chainProviders,'btc') ||
        client.getBackendGeneration() !== generation) return refuse();
  };
  assertCurrent();
  const checkActiveBlock = async () => {
    const options = {signal,assertCurrent,timeoutMs:10000,maxResponseBytes:1024};
    const anchor = await client.getBitcoinHeader(expected.height,options);
    assertCurrent();
    if (anchor.status !== 200 || anchor.error || anchor.data?.height !== expected.height ||
        eigenBitcoinHeaderHash(anchor.data.header) !== expected.blockHash) return refuse();
  };
  await checkActiveBlock();
  const reply = await client.getConfirmedBitcoinTransaction(expected.txid,expected.height,{
    signal,assertCurrent,timeoutMs:10000,maxResponseBytes:8_004_096,
  });
  assertCurrent();
  if (reply.status !== 200 || reply.error || !reply.data) return refuse();
  // SegWit witnesses are outside the txid Merkle tree. The engine must independently
  // verify any signature from the supplied wire before using it to extract a secret.
  const result = { ...verifyEigenBitcoinSpend(reply.data,expected), raw:reply.data.raw };
  await checkActiveBlock();
  return result;
}

/** Read the selected node's active-chain header at a height. */
export function eigenBitcoinHeaderHash(header: unknown): string {
  if (typeof header !== 'string' || !/^[0-9a-f]{160}$/.test(header)) return refuse();
  return bytesToHex(hash256(hexToBytes(header)).reverse());
}

export interface EigenBitcoinGraphSpend { kind:string; txid:string; fundingTxid:string; vout:number }

/** Inspect only the shared script and transactions in the locally authenticated Bitcoin graph. */
export async function inspectEigenBitcoinGraph(
  script:string, spends:readonly EigenBitcoinGraphSpend[], signal:AbortSignal, assertWalletCurrent:()=>void,
  network: 'Mainnet'|'Regtest' = 'Mainnet',
) {
  if (network!=='Mainnet' && network!=='Regtest') return refuse();
  if (!/^0020[0-9a-f]{64}$/.test(script) || spends.length < 1 || spends.length > 9) return refuse();
  const provider=chainProviders.utxo('btc');
  const binding=smirkBackendBinding(provider);
  if (!binding || binding.asset!=='btc' || binding.client.getWalletApiStyle()!=='namespaced') return refuse();
  const client=binding.client, generation=client.getBackendGeneration(), epoch=utxoProviderGeneration(chainProviders,'btc');
  const check=()=>{
    assertWalletCurrent();
    if(signal.aborted || epoch===undefined || epoch!==utxoProviderGeneration(chainProviders,'btc') ||
       generation!==client.getBackendGeneration()) return refuse();
  };
  const options={signal,assertCurrent:check,timeoutMs:10000,maxResponseBytes:1024};
  check();
  const genesis=await client.getBitcoinHeader(0,options);
  check();
  if(genesis.status!==200 || genesis.error || genesis.data?.height!==0 ||
     eigenBitcoinHeaderHash(genesis.data.header)!==(network==='Mainnet'
       ? '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f'
       : '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206')) return refuse();
  const address=bech32.encode(network==='Mainnet'?'bc':'bcrt',[0,...bech32.toWords(hexToBytes(script.slice(4)))]);
  const historyOptions = {...options, maxResponseBytes:1_048_576};
  let history = await provider.getHistory(address, historyOptions);
  check();
  // The ordinary BTC wallet uses bc1 descriptors even when its qualification
  // backend indexes regtest. Both encodings identify the same witness program.
  if (network === 'Regtest' && (history.status === 400 || history.status === 422)) {
    const walletAddress = bech32.encode('bc', [0, ...bech32.toWords(hexToBytes(script.slice(4)))]);
    history = await provider.getHistory(walletAddress, historyOptions);
  }
  check();
  if(history.status!==200 || history.error || !Array.isArray(history.data?.transactions)) return refuse();
  const confirmed=[];
  for (const spend of spends) {
    const rows=history.data.transactions.filter(row=>row.txid===spend.txid);
    if(rows.length>1) return refuse();
    const row=rows[0];
    if(!row || row.height<=0) continue;
    if(!Number.isSafeInteger(row.height)) return refuse();
    const header=await client.getBitcoinHeader(row.height,options);
    check();
    if(header.status!==200 || header.error || header.data?.height!==row.height) return refuse();
    const blockHash=eigenBitcoinHeaderHash(header.data.header);
    await readEigenBitcoinSpend({...spend,height:row.height,blockHash},signal,check);
    check();
    confirmed.push({kind:spend.kind,height:row.height,txid:spend.txid,blockHash});
  }
  return confirmed;
}
