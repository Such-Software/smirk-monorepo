/** Exact-wire membership in source-provided Wownero blocks. No chainwork claim. */
import { hexToBytes } from '@noble/hashes/utils';
import { inspectPrivacyCreditBlock } from '../swaps/basicswap/native-wow-recipient-credit';
import { wowLedgerDigest, wowLedgerFail as fail, WOW_LEDGER_MAX_WIRE } from './wow-spend-ledger-record';
import type { WowChainEvidence } from '../api/wallet-lws';

/** The owner must separately authenticate the saved signed transaction and txid. */
export function verifyWowOrdinaryInclusion(
  saved: Readonly<{transaction32:string;wireDigest32:string;wireHex:string}>, evidence: WowChainEvidence,
): Readonly<{transaction32:string;sourceAnchor32:string;confirmations:number;chainworkVerified:false}> {
  return verifyPrivacyOrdinaryInclusion('wow',saved,evidence);
}
export function verifyPrivacyOrdinaryInclusion(
  asset:'wow'|'xmr', saved: Readonly<{transaction32:string;wireDigest32:string;wireHex:string}>, evidence: WowChainEvidence,
): Readonly<{transaction32:string;sourceAnchor32:string;confirmations:number;chainworkVerified:false}> {
  if(!/^[0-9a-f]{64}$/.test(saved.transaction32)||!/^[0-9a-f]{64}$/.test(saved.wireDigest32)
    ||typeof saved.wireHex!=='string'||!saved.wireHex.length||saved.wireHex.length>WOW_LEDGER_MAX_WIRE*2
    ||!/^(?:[0-9a-f]{2})+$/.test(saved.wireHex)||wowLedgerDigest(hexToBytes(saved.wireHex))!==saved.wireDigest32)
    return fail('ordinary_confirmation_wire');
  // A pruned node drops a mined transaction's full bytes about 5,500 blocks behind the
  // tip and the server then reports an empty blob. The caller has already derived this
  // transaction id from the saved bytes, so block membership by id is the proof.
  // Bytes that are present must still match exactly.
  if(!evidence||typeof evidence.transaction_blob!=='string'
    ||(evidence.transaction_blob!==''&&evidence.transaction_blob!==saved.wireHex))return fail('ordinary_confirmation_source');
  return verifyPrivacyOrdinaryBlockMembership(asset,saved.transaction32,evidence);
}
/** The parsed source blocks prove membership only within the selected node's chain view. */
export function verifyWowOrdinaryBlockMembership(transaction32:string,evidence:WowChainEvidence):Readonly<{transaction32:string;sourceAnchor32:string;confirmations:number;chainworkVerified:false}> {
  return verifyPrivacyOrdinaryBlockMembership('wow',transaction32,evidence);
}
export function verifyPrivacyOrdinaryBlockMembership(asset:'wow'|'xmr',transaction32:string,evidence:WowChainEvidence):Readonly<{transaction32:string;sourceAnchor32:string;confirmations:number;chainworkVerified:false}> {
  if(!['wow','xmr'].includes(asset)||!evidence||(asset==='xmr'?evidence.asset!=='xmr':evidence.asset!==undefined)||!/^[0-9a-f]{64}$/.test(transaction32)||evidence.schema_version!==1||evidence.transaction!==transaction32
    ||!Number.isSafeInteger(evidence.inclusion_height)||evidence.inclusion_height<=0
    ||!Number.isSafeInteger(evidence.tip_height)||evidence.tip_height<evidence.inclusion_height
    ||!/^[0-9a-f]{64}$/.test(evidence.tip_hash)||!Array.isArray(evidence.blocks)||evidence.blocks.length>4)
    return fail('ordinary_confirmation_source');
  const confirmations=evidence.tip_height-evidence.inclusion_height+1;
  if(confirmations<10)return fail('ordinary_confirmation_depth');
  const select=(height:number)=>{
    const rows=evidence.blocks.filter(row=>row?.height===height);
    if(rows.length!==1||!/^[0-9a-f]{64}$/.test(rows[0]!.hash))return fail('ordinary_confirmation_block');
    const block=inspectPrivacyCreditBlock(asset,rows[0]!.blob);
    if(block.height!==height||block.hash!==rows[0]!.hash)return fail('ordinary_confirmation_block');
    return block;
  };
  const inclusion=select(evidence.inclusion_height),tip=select(evidence.tip_height);
  if(tip.hash!==evidence.tip_hash||inclusion.transactions.filter(value=>value===transaction32).length!==1)
    return fail('ordinary_confirmation_membership');
  return Object.freeze({transaction32,sourceAnchor32:tip.hash,confirmations,chainworkVerified:false as const});
}
