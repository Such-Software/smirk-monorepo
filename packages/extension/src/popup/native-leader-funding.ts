import {Address, OutScript} from '@scure/btc-signer';
import {bytesToHex} from '@noble/hashes/utils';
import {
  bip84MasterPath, nextRestorableChange, parseBip84MasterPath, utxoAddressAt,
  type LtcSpendLease, type UnlockedWallet, type UtxoBookAsset,
} from '@smirk/core';
import {utxoLedgerNetwork} from '../../../core/dist/payments/utxo-spend-ledger.js';
import type {UtxoEntry, UtxoAddressRef} from '../../../core/dist/chain/types.js';
import type {readUtxoScan} from './receive-utxo';

type Scan = Awaited<ReturnType<typeof readUtxoScan>>;
export type LeaderCoin = Readonly<{
  txid: string; vout: number; value: number; address: string; masterPath: string; ownerScript: string;
}>;
export type LeaderOwnership = Readonly<{
  coins: readonly LeaderCoin[];
  changeAddress: string;
  changeIndex?: number;
}>;

function requireFunding(condition: unknown): asserts condition {
  if (!condition) throw Error('Swap inputs could not be matched to the current wallet. Refresh and check the wallet server.');
}

// The native graph names only outpoints and values. Keep wallet paths on this
// device and bind each prevout to its independently derived script in the ledger.
export function leaderCoins(
  asset: UtxoBookAsset, primary: string, xpub: string | undefined,
  refs: readonly UtxoAddressRef[] | undefined, rows: readonly UtxoEntry[], held: ReadonlySet<string>,
): readonly LeaderCoin[] {
  const paths = new Map<string,string>();
  if (refs) {
    requireFunding(xpub && refs.length);
    for (const ref of refs) {
      requireFunding(!paths.has(ref.address));
      paths.set(ref.address,ref.masterPath);
    }
    requireFunding(paths.get(primary) === bip84MasterPath(asset,0,0));
  }
  const seen = new Set<string>();
  const coins: Array<Omit<LeaderCoin,'ownerScript'>> = [];
  const maximum = asset === 'btc' ? 2100000000000000n : 8400000000000000n;
  let total = 0n;
  for (const {txid,vout,value,height,address,masterPath} of rows) {
    const id = txid + ':' + vout;
    requireFunding(typeof txid === 'string' && /^[0-9a-f]{64}$/.test(txid) && !/^0+$/.test(txid) &&
      Number.isSafeInteger(vout) && vout >= 0 && vout <= 0xffffffff && !seen.has(id) &&
      Number.isSafeInteger(value) && value > 0 && Number.isSafeInteger(height) && height >= 0);
    seen.add(id);
    total += BigInt(value);
    requireFunding(total <= maximum);
    if (held.has(id)) continue;
    const owner = refs ? address : primary;
    requireFunding(owner && (refs || address === undefined || address === primary));
    const path = refs ? paths.get(owner) : bip84MasterPath(asset,0,0);
    requireFunding(path && (refs ? masterPath === path : masterPath === undefined || masterPath === path));
    const leaf = parseBip84MasterPath(path);
    requireFunding(leaf && leaf.index < 0x80000000 && path === bip84MasterPath(asset,leaf.change,leaf.index));
    coins.push({txid,vout,value,address:owner,masterPath:path});
  }
  // Inspect the complete listing, then derive only the native graph's largest
  // 256 eligible inputs. A busy address may own hundreds of outputs.
  coins.sort((a,b) => b.value - a.value || a.txid.localeCompare(b.txid) || a.vout - b.vout);
  const scripts = new Map<string,string>();
  return Object.freeze(coins.slice(0,256).map(coin => {
    let ownerScript = scripts.get(coin.address);
    if (!ownerScript) {
      const leaf = parseBip84MasterPath(coin.masterPath)!;
      if (xpub) requireFunding(utxoAddressAt(asset,xpub,leaf.change,leaf.index) === coin.address);
      ownerScript = bytesToHex(OutScript.encode(Address(utxoLedgerNetwork(asset)).decode(coin.address)));
      requireFunding(/^0014[0-9a-f]{40}$/.test(ownerScript));
      scripts.set(coin.address,ownerScript);
    }
    return Object.freeze({...coin,ownerScript});
  }));
}

export async function readLeaderFunding(
  wallet: UnlockedWallet, lease: LtcSpendLease, signal: AbortSignal, assertCurrent: () => void,
  remainingMs: () => number,
) {
  const {asset} = lease;
  const current = () => {
    signal.throwIfAborted();
    assertCurrent();
    lease.assertCurrent();
    requireFunding(lease.mode === 'ledger' && wallet.fingerprint === lease.walletFingerprint);
  };
  current();
  const primary = wallet.addresses[asset];
  const xpub = wallet.keys[asset]?.accountXpub;
  const terminals = new Set<Promise<void>>();
  const options = {
    signal, timeoutMs:Math.min(10000,remainingMs()), maxResponseBytes:256*1024, assertCurrent:current,
    trackTerminal(task:Promise<void>) { terminals.add(task); void task.catch(()=>{}); },
  };
  try {
    const scanner = xpub ? await import('./receive-utxo') : undefined;
    current();
    const scan = await scanner?.readUtxoScan(wallet,asset,lease,options);
    current();
    requireFunding(!xpub || (scan?.xpub === xpub && utxoAddressAt(asset,xpub,0,0) === primary));
    const refs = scan?.refs;
    const listing = refs
      ? await lease.provider.listOutputsMulti(refs.map(ref=>({...ref})),options)
      : await lease.provider.listOutputs(primary,options);
    current();
    requireFunding(!listing.error && listing.data?.asset === asset && (refs || listing.data.address === primary)
      && Array.isArray(listing.data.utxos));
    const coins = leaderCoins(asset,primary,xpub,refs,listing.data.utxos,lease.excludedInputs());
    current();
    return {coins,scan};
  } finally {
    const outcomes = await Promise.allSettled([...terminals]);
    requireFunding(outcomes.every(result=>result.status==='fulfilled'));
    current();
  }
}

/** The same eligible set as graph construction. No reservation or signing. */
export async function availableLeaderFunding(
  wallet: UnlockedWallet, lease: LtcSpendLease, signal: AbortSignal, assertCurrent: () => void,
): Promise<bigint> {
  const {coins} = await readLeaderFunding(wallet,lease,signal,assertCurrent,()=>10000);
  return coins.reduce((sum,coin)=>sum + BigInt(coin.value),0n);
}

/** Reserve only the reviewed change leaf, after local graph validation and before exposure. */
export async function leaderOwnership(
  asset: UtxoBookAsset, primary: string, coins: readonly LeaderCoin[], scan: Scan, hasChange: boolean,
) {
  const changeIndex = hasChange && scan?.freshChange ? nextRestorableChange(await scan.book.read()) : undefined;
  const changeAddress = changeIndex === undefined ? primary : utxoAddressAt(asset,scan!.xpub,1,changeIndex);
  const ownership: LeaderOwnership = Object.freeze({
    coins:Object.freeze(coins.slice()),changeAddress,...(changeIndex === undefined ? {} : {changeIndex}),
  });
  return {ownership, async commitChange(current: () => void) {
    current();
    if (changeIndex !== undefined) await scan!.book.commitChange(changeIndex,current);
    current();
  }};
}
