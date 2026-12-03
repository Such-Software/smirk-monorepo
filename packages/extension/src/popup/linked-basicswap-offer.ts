import { nativeChainPair } from '@smirk/core';
import type { NativeFollowerOffer } from './protocol-owner';
import type { NativeSwapSessionView } from './native-swap-session';
import { atomicToText } from './format';

/** Complete signed offer is indexed by its wire digest. Only public terms and
 * the random, per-session scope leave Desktop. */
export function describeLinkedOffer(scope: string, offer: NativeFollowerOffer) {
  const terms = offer.proposal;
  const {pair,utxoFirst} = nativeChainPair(terms.coin_from,terms.coin_to);
  if (!utxoFirst) throw Error('Unsupported offer direction.');
  return {
    protocol:'BasicSwap' as const, scope, digest:offer.digest32, eventId:offer.eventId32,
    offerId:offer.offerId28, expires:offer.validUntil, pay:pair.privacy, receive:pair.utxo,
    payAtoms:terms.amount_to, receiveAtoms:terms.amount_from, minimum:terms.min_bid_amount,
    feeFrom:terms.fee_from, feeTo:terms.fee_to, lockType:terms.lock_type, lockValue:terms.lock_value,
  };
}

export type LinkedOffer = ReturnType<typeof describeLinkedOffer>;

export function parseLinkedOffer(raw:string,now:number):LinkedOffer {
  if (raw.length>1024) throw Error('Invalid offer.');
  const row:LinkedOffer=JSON.parse(raw);
  const uint=(s:unknown)=>typeof s==='string'&&/^[1-9][0-9]{0,19}$/.test(s)&&BigInt(s)<=0xffffffffffffffffn;
  if (!row || typeof row!=='object' || Object.keys(row).length!==15 || row.protocol!=='BasicSwap' ||
      typeof row.scope!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.scope) ||
      ![row.digest,row.eventId].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)) ||
      typeof row.offerId!=='string' || !/^[a-f0-9]{56}$/.test(row.offerId) ||
      !['btc','ltc'].includes(row.receive) || !['xmr','wow'].includes(row.pay) ||
      ![row.expires,row.payAtoms,row.receiveAtoms,row.minimum,row.feeFrom,row.feeTo,row.lockValue].every(uint) ||
      row.lockType!=='2' || BigInt(row.minimum)>BigInt(row.receiveAtoms) ||
      !Number.isSafeInteger(Number(row.expires)) || Number(row.expires)<=now)
    throw Error('The BasicSwap offer changed or expired.');
  return row;
}

export function linkedOfferSummary(offer:LinkedOffer):string {
  return 'Pay '+atomicToText(offer.payAtoms,offer.pay)+' '+offer.pay.toUpperCase()+
    ' · Receive '+atomicToText(offer.receiveAtoms,offer.receive)+' '+offer.receive.toUpperCase();
}

type OfferBook={snapshot:()=>NativeSwapSessionView;select:(offer:LinkedOffer)=>void};
let currentBook:OfferBook|undefined;

/** Only the mounted, forward taker browse route registers its wallet owner. */
export function registerLinkedOfferBook(book:OfferBook):()=>void {
  currentBook=book;
  return ()=>{if(currentBook===book)currentBook=undefined;};
}

function rows(book:OfferBook):LinkedOffer[]{
  const view=book.snapshot();
  if(view.closed||view.busy||view.firstMaker?.active||view.privateContinuation||view.maker||view.taker||view.reverseMaker||view.reverseRequester||view.reverseLeader||
      view.settlement.state==='ready'||view.followerRecovery||view.fundedRecovery) return [];
  return view.offers.map(o=>describeLinkedOffer(view.scopeKey,o)).filter(o=>Number(o.expires)>Date.now()/1000);
}

export function nextLinkedOffer(after:string|undefined):string{
  if(!currentBook)return '';
  const offers=rows(currentBook);
  const index=offers.findIndex(o=>o.digest===after);
  return offers.length?JSON.stringify(offers[(index+1)%offers.length]):'';
}

export function currentLinkedOffer(raw:string):LinkedOffer {
  const requested=parseLinkedOffer(raw,Math.floor(Date.now()/1000));
  if(!currentBook)throw Error('Open the same offers in Desktop.');
  const match=rows(currentBook).find(o=>o.digest===requested.digest && o.scope===requested.scope);
  // Compare the exact serialization issued by Desktop, including every displayed term.
  if(!match||JSON.stringify(match)!==raw)throw Error('This offer is no longer available.');
  return match;
}

export function selectLinkedOffer(raw:string):void {
  const match=currentLinkedOffer(raw);
  currentBook!.select(match);
}
