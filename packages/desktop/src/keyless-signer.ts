import { parseLinkedOffer } from '../../extension/src/popup/linked-basicswap-offer';
import { linkedNote } from '../../dapp-api/src/linked-nostr';
import { nostrIdentityFromPrivkey, signNostrEvent } from '@smirk/core';
import { validLinkedWebsiteChallenge } from '../../dapp-api/src/linked-website-challenge';
import { isDesktopExtensionIdentity } from '../../extension/src/desktop-link-state';
import { LinkedTorUnavailable, requireLinkedTor, type LinkedTorSession } from './linked-tor-policy';
import type { LinkedTorRead } from './linked-tor-reads';
import { primaryAddressForAsset } from '../../extension/src/popup/address';
import { isValidBtcAddress, signBitcoinMessage, type UnlockedWallet } from '@smirk/core';

export type SignerRequest = Readonly<{
  id: string; action: 'pair'|'pairTor'|'requireTor'|'useDesktopNetwork'|'status'|'revoke'|'signProof'|'receivePrimaryBtc'|'openBtcPaymentDraft'|'openSwap'|'readSwapOffer'|'reviewSwapOffer'|'signWebsiteLogin'|'shareNostrIdentity'|'signNostrNote'|LinkedTorRead;
  message?: string | null; recipient?: string | null; amountSats?: string | null;
  linkHash: string; origin: string | null; challenge: string | null;
}>;
export type PairGrant = Readonly<{ linkHash: string; fingerprint: string; requireTor?: true }>;
export type SignerReply = {version: 1; state: 'unpaired'|'paired'|'pairedTor'|'torRequired'|'denied'|'unavailable'|'draftOpened'|'swapOpened'|'offerSelected'} |
  {version: 1; state: 'nostrIdentity'; pubkey:string} |
  {version: 1; state:'nostrSigned';pubkey:string;sig:string} |
  {version: 1; state:'swapOffer';report:string} |
  {version: 1; state: 'torRead'; report: string} |
  {version: 1; state: 'signed'|'receiveAddress'; asset: 'btc'; address: string; signature: string};
type Dependencies = {
  wallet(): UnlockedWallet;
  generation(): number;
  grant(): Promise<PairGrant | undefined>;
  save(grant?: PairGrant): Promise<void>;
  approve(request: SignerRequest, signal: AbortSignal, address?: string): Promise<boolean>;
  nextOffer?(after:string|undefined):string;
  checkOffer?(serialized:string):void;
  selectOffer?(serialized:string):void;
  openSwap?(assertCurrent:()=>void):Promise<boolean>;
  captureTor?(): LinkedTorSession | undefined;
  torRead?(action: LinkedTorRead, signal: AbortSignal): Promise<string>;
  openDraft?(recipient:string, amountSats:string, assertCurrent:()=>void):Promise<boolean>;
  authorize(wallet: UnlockedWallet, message: string, signal: AbortSignal): Promise<void>;
};
export const extensionOrigin = 'chrome-extension://mbohhckapcchfmanheggbkekofhajnci';
function validOrigin(s: string): boolean {
  if (isDesktopExtensionIdentity(s)) return true;
  try { const url = new URL(s); return url.protocol === 'https:' && url.origin === s && s.length <= 255; }
  catch { return false; }
}
export async function resolveSignerRequest(request: SignerRequest, deps: Dependencies, signal: AbortSignal): Promise<SignerReply> {
  const state = (state: 'unpaired'|'paired'|'pairedTor'|'torRequired'|'denied'|'unavailable'|'draftOpened'|'swapOpened'|'offerSelected'): SignerReply => ({version:1,state});
  if (!/^[0-9a-f]{32}$/.test(request.id) || !/^[0-9a-f]{64}$/.test(request.linkHash)) return state('denied');
  const {action, origin, challenge} = request;
  if (!['pair','pairTor','requireTor','useDesktopNetwork','status','revoke','signProof','receivePrimaryBtc','openBtcPaymentDraft','openSwap','readSwapOffer','reviewSwapOffer','signWebsiteLogin','shareNostrIdentity','signNostrNote','readTorMarket','readTorFeed'].includes(action)) return state('denied');
  if (action === 'openBtcPaymentDraft') {
    const {recipient,amountSats}=request;
    if (typeof recipient !== 'string' || recipient.length>90 || !/^[A-Za-z0-9]+$/.test(recipient) || !isValidBtcAddress(recipient) ||
      typeof amountSats !== 'string' || !/^[1-9][0-9]{0,15}$/.test(amountSats) || BigInt(amountSats)>2100000000000000n) return state('denied');
  } else if (request.recipient != null || request.amountSats != null) return state('denied');
  let note: ReturnType<typeof linkedNote> = null;
  let expectedKey: string | undefined;
  if (action === 'shareNostrIdentity' || action === 'signNostrNote') {
    if (!origin?.startsWith('https://') || !validOrigin(origin)) return state('denied');
    if (action === 'shareNostrIdentity' && request.message != null) return state('denied');
    if (action === 'signNostrNote') {
      try {
        const pair:unknown = JSON.parse(request.message ?? '');
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !/^[a-f0-9]{64}$/.test(pair[0])) return state('denied');
        expectedKey = pair[0];
        note = linkedNote(pair[1],NaN);
        if (!note || JSON.stringify([expectedKey,note])!==request.message) return state('denied');
      } catch {return state('denied');}
    }
  } else if (action==='readSwapOffer') {
    if (request.message!=null && !/^[a-f0-9]{64}$/.test(request.message)) return state('denied');
  } else if (action==='reviewSwapOffer') {
    try {parseLinkedOffer(request.message ?? '',Math.floor(Date.now()/1000));} catch {return state('denied');}
  } else if (action === 'signWebsiteLogin') {
    if (!validLinkedWebsiteChallenge(origin, request.message)) return state('denied');
  } else if (request.message != null) return state('denied');
  if ((action === 'readSwapOffer' || action === 'reviewSwapOffer' || action === 'openSwap' || action === 'receivePrimaryBtc' || action === 'openBtcPaymentDraft') && !isDesktopExtensionIdentity(origin)) return state('denied');
  if ((action === 'shareNostrIdentity' || action === 'signNostrNote' || action === 'readSwapOffer' || action === 'reviewSwapOffer' || action === 'openSwap' || action === 'signWebsiteLogin' || action === 'signProof' || action === 'receivePrimaryBtc' || action === 'openBtcPaymentDraft') ? !(origin && validOrigin(origin) && challenge && /^[0-9a-f]{64}$/.test(challenge)) :
    origin !== null || challenge !== null) return state('denied');
  try {
    signal.throwIfAborted();
    const grant = await deps.grant();
    signal.throwIfAborted();
    if (action === 'revoke') {
      if (grant?.linkHash === request.linkHash) await deps.save();
      return state('unpaired');
    }
    if (grant && 'requireTor' in grant && grant.requireTor !== true) return state('torRequired');
    const generation = deps.generation(), wallet = deps.wallet();
    let route: ReturnType<typeof requireLinkedTor> | undefined;
    const current = () => {
      signal.throwIfAborted();
      route?.assertCurrent();
      if (deps.generation() !== generation || deps.wallet() !== wallet) throw Error('Wallet changed.');
    };
    const paired = grant?.linkHash === request.linkHash && grant.fingerprint === wallet.fingerprint;
    const pairedState = grant?.requireTor ? 'pairedTor' : 'paired';
    if (action === 'status') return state(paired ? pairedState : 'unpaired');
    if (action === 'pair' || action === 'pairTor') {
      if (paired) return state(pairedState);
      if (grant || !await deps.approve(request,signal)) return state('denied');
      current();
      const required = action === 'pairTor';
      await deps.save({linkHash:request.linkHash,fingerprint:wallet.fingerprint,...(required && {requireTor:true as const})});
      return state(required ? 'pairedTor' : 'paired');
    }
    if (!paired) return state('unpaired');
    if (action === 'requireTor' || action === 'useDesktopNetwork') {
      const required = action === 'requireTor';
      if (Boolean(grant.requireTor) === required) return state(pairedState);
      if (!await deps.approve(request,signal)) return state('denied');
      const last = await deps.grant(); current();
      if (last?.linkHash !== grant.linkHash || last.fingerprint !== grant.fingerprint) return state('unpaired');
      await deps.save({linkHash:grant.linkHash,fingerprint:grant.fingerprint,...(required && {requireTor:true as const})});
      return state(required ? 'pairedTor' : 'paired');
    }

    // Every action below, including site signatures and swap handoffs, must
    // recheck the same Tor route after any user prompt and at grant readback.
    if (grant.requireTor === true) {
      route = requireLinkedTor(deps.captureTor);
      const required = route;
      await required.ready();
      current();
      const underlying = deps;
      deps = {...underlying,
        grant: async () => { const saved = await underlying.grant(); await required.ready(); return saved; },
        approve: async (...args) => { const accepted = await underlying.approve(...args); if (accepted) await required.ready(); return accepted; },
        authorize: async (...args) => { await required.ready(); await underlying.authorize(...args); await required.ready(); },
      };
    }
    if (action === 'openSwap') {
      if (!deps.openSwap || !await deps.approve(request,signal)) return state('denied');
      const last = await deps.grant(); current();
      if (last?.fingerprint !== wallet.fingerprint || last.linkHash !== request.linkHash) return state('unpaired');
      return state(await deps.openSwap(current) ? 'swapOpened' : 'denied');
    }
    if (action==='readSwapOffer' || action==='reviewSwapOffer') {
      const last=await deps.grant(); current();
      if(last?.linkHash!==grant.linkHash || last.fingerprint!==grant.fingerprint) return state('unpaired');
      if(action==='readSwapOffer') return {version:1,state:'swapOffer',report:deps.nextOffer?.(request.message ?? undefined) ?? ''};
      if(!deps.checkOffer || !deps.selectOffer) return state('unavailable');
      deps.checkOffer(request.message!);
      if(!await deps.approve(request,signal)) return state('denied');
      const final=await deps.grant();current();
      if(final?.linkHash!==grant.linkHash || final.fingerprint!==grant.fingerprint)return state('unpaired');
      deps.selectOffer(request.message!);
      return state('offerSelected');
    }
    if (action === 'readTorMarket' || action === 'readTorFeed') {
      if (!deps.torRead) return state('unavailable');
      const report = await deps.torRead(action,signal);
      const last = await deps.grant(); current();
      if (last?.fingerprint !== wallet.fingerprint || last.linkHash !== request.linkHash) return state('unpaired');
      if (!report || new TextEncoder().encode(report).length > 1024) return state('unavailable');
      return {version:1,state:'torRead',report};
    }
    if (action === 'openBtcPaymentDraft') {
      if (!deps.openDraft || !await deps.approve(request,signal)) return state('denied');
      const last = await deps.grant(); current();
      if (last?.fingerprint !== wallet.fingerprint || last.linkHash !== request.linkHash) return state('unpaired');
      return state(await deps.openDraft(request.recipient!,request.amountSats!,current) ? 'draftOpened' : 'denied');
    }
    if (action==='shareNostrIdentity' || action==='signNostrNote') {
      const identity=nostrIdentityFromPrivkey(wallet.keys.nostr.privateKey);
      if (expectedKey && expectedKey !== identity.pubkeyHex) return state('denied');
      if (!await deps.approve(request,signal,identity.pubkeyHex)) return state('denied');
      current();
      if (note) await deps.authorize(wallet,'Sign a Nostr event for '+origin,signal);
      const last=await deps.grant();current();
      if (last?.fingerprint !== wallet.fingerprint || last.linkHash !== request.linkHash) return state('unpaired');
      if (!note) return {version:1,state:'nostrIdentity',pubkey:identity.pubkeyHex};
      const signed=signNostrEvent(note,identity);
      return {version:1,state:'nostrSigned',pubkey:signed.pubkey,sig:signed.sig};
    }
    const address = primaryAddressForAsset(wallet,'btc');
    if (!await deps.approve(request,signal,action === 'receivePrimaryBtc' ? address : undefined)) return state('denied');
    current();
    await deps.authorize(wallet, (action === 'receivePrimaryBtc' ? 'Share this primary BTC receive address with ' : 'Approve a desktop identity proof for ') + origin, signal);
    const last = await deps.grant();
    current();
    if (last?.fingerprint !== wallet.fingerprint || last.linkHash !== request.linkHash) return state('unpaired');
    if (address !== primaryAddressForAsset(wallet,'btc')) return state('unavailable');
    if (action === 'receivePrimaryBtc') {
      const text = 'Smirk desktop primary receive v1\nOrigin: ' + origin + '\nChallenge: ' + challenge + '\nAddress: ' + address;
      return {version:1,state:'receiveAddress',asset:'btc',address,signature:signBitcoinMessage(text,wallet.keys.btc.privateKey)};
    }
    if (action === 'signWebsiteLogin') {
      return {version:1,state:'signed',asset:'btc',address:wallet.addresses.btc,signature:signBitcoinMessage(request.message!,wallet.keys.btc.privateKey)};
    }
    const text = 'Smirk desktop link proof v1\nOrigin: ' + origin + '\nChallenge: ' + challenge;
    return {version:1,state:'signed',asset:'btc',address:wallet.addresses.btc,signature:signBitcoinMessage(text,wallet.keys.btc.privateKey)};
  } catch (error) { return state(error instanceof LinkedTorUnavailable ? 'torRequired' : 'unavailable'); }
}
