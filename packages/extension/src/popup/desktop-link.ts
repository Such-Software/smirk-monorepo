import { parseLinkedOffer } from './linked-basicswap-offer';
import { linkedNote, type SmirkNostrSignedEvent, validLinkedWebsiteChallenge, type SmirkSignature } from '@such-software/smirk-dapp-api';
import { syncLinkedSockets } from '../linked-sockets';
import { blockLinkedEgress, allowLocalWalletEgress } from '../linked-egress';
import { secp256k1 } from '@noble/curves/secp256k1';
import { verifyNostrEventId, bitcoinMessageHash, btcAddress, bytesToHex, isValidBtcAddress } from '@smirk/core';
import { WALLET_SPEND_PROFILE_LOCK } from '@smirk/core/internal/wallet-authority';
import { DESKTOP_LINK_KEY, DESKTOP_LINK_ORIGIN, FIREFOX_LINK_ID, FIREFOX_LINK_IDENTITY, readDesktopLink } from '../desktop-link-state';
import { supportsDesktopStatus } from './desktop-status';

const HOST = 'cash.smirk.wallet_signer';
const TOKEN_KEY = 'smirk.desktopLink.bearer.v1';
const hex32 = /^[a-f0-9]{64}$/;

/** A refusal suitable for display while the user is choosing a wallet mode. */
export class DesktopLinkSetupError extends Error {}
export function currentDesktopLinkIdentity(): string | null {
  if (typeof chrome === 'undefined' || typeof navigator === 'undefined') return null;
  const { id } = chrome.runtime;
  const origin = globalThis.location?.origin;
  if (supportsDesktopStatus(navigator.platform, id, navigator.userAgent) && origin === DESKTOP_LINK_ORIGIN)
    return DESKTOP_LINK_ORIGIN;
  // Firefox gives each profile a random internal extension URL. Bind the page to
  // that URL locally and use Mozilla's persistent signed add-on ID on the wire.
  if (/^(Mac|Win|Linux)/.test(navigator.platform) && !/Android|Mobile/.test(navigator.userAgent)
    && /Firefox\//.test(navigator.userAgent) && id === FIREFOX_LINK_ID && origin?.startsWith('moz-extension://')
    && chrome.runtime.getURL('/') === origin + '/') return FIREFOX_LINK_IDENTITY;
  return null;
}

export function supportsDesktopLink(): boolean {
  return currentDesktopLinkIdentity() !== null;
}

function token(): string {
  const value = localStorage.getItem(TOKEN_KEY);
  if (!value || !hex32.test(value)) throw new Error('The saved desktop link credential is unavailable. Revoke this browser in Desktop.');
  return value;
}

function freshHex(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function pairingCode(): Promise<string> {
  const bytes = new TextEncoder().encode((currentDesktopLinkIdentity() === FIREFOX_LINK_IDENTITY ? 'smirk-desktop-pair-firefox-v1:' : 'smirk-desktop-pair-v1:') + token());
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).slice(0, 8);
}

export async function withLocalWalletMode<T>(work: () => Promise<T>): Promise<T> {
  if (!supportsDesktopLink()) return work();
  return navigator.locks.request(DESKTOP_LINK_KEY, async () => {
    if (await readDesktopLink()) throw new Error('Disconnect the desktop link before creating a local wallet.');
    return work();
  });
}

export async function startDesktopLink(assertEmptyProfile: () => Promise<void>): Promise<void> {
  if (!supportsDesktopLink()) throw new Error('Desktop pairing is unavailable in this browser.');
  await navigator.locks.request(DESKTOP_LINK_KEY, async () => {
    if (await readDesktopLink()) return;
    await navigator.locks.request(WALLET_SPEND_PROFILE_LOCK, { mode: 'exclusive', ifAvailable: true }, async lock => {
      if (!lock) throw new DesktopLinkSetupError('Finish wallet setup or recovery in the other window, then try again.');
      await assertEmptyProfile();
      try {
        await blockLinkedEgress();
        localStorage.setItem(TOKEN_KEY, freshHex());
        await chrome.storage.local.set({ [DESKTOP_LINK_KEY]: { stage: 'pending' } });
      } catch (error) {
        localStorage.removeItem(TOKEN_KEY);
        await allowLocalWalletEgress();
        await syncLinkedSockets();
        throw error;
      }
    });
  });
}

type Action = 'pair' | 'pairTor' | 'requireTor' | 'useDesktopNetwork' | 'status' | 'signProof' | 'receivePrimaryBtc' | 'openBtcPaymentDraft' | 'readSwapOffer' | 'reviewSwapOffer' | 'openSwap' | 'revoke' | 'readTorMarket' | 'readTorFeed';
type Reply = { state: 'paired' | 'pairedTor' | 'torRequired' | 'unpaired' | 'unavailable' | 'denied' | 'draftOpened' | 'swapOpened' | 'offerSelected' } |
  { state: 'nostrIdentity'; pubkey:string } | { state:'nostrSigned';pubkey:string;sig:string } |
  { state: 'swapOffer'; report:string } |
  { state: 'torRead'; report: string } |
  { state: 'signed' | 'receiveAddress'; address: string; signature: string };

function parseReply(value: unknown): Reply {
  if (value && typeof value === 'object') {
    const r = value as Record<string, unknown>;
    if (r.version===1 && typeof r.pubkey==='string' && hex32.test(r.pubkey)) {
      if (r.state==='nostrIdentity' && Object.keys(r).length===3) return {state:'nostrIdentity',pubkey:r.pubkey};
      if (r.state==='nostrSigned' && Object.keys(r).length===4 && typeof r.sig==='string' && /^[0-9a-f]{128}$/.test(r.sig))
        return {state:'nostrSigned',pubkey:r.pubkey,sig:r.sig};
    }
    if(r.version===1 && Object.keys(r).length===3 && r.state==='swapOffer' && typeof r.report==='string' && r.report.length<=1024)
      return {state:'swapOffer',report:r.report};
    if (r.version === 1 && Object.keys(r).length === 3 && r.state === 'torRead' &&
        typeof r.report === 'string' && r.report.length > 0 && new TextEncoder().encode(r.report).length <= 1024)
      return {state:'torRead',report:r.report};
    if (r.version === 1 && Object.keys(r).length === 2 &&
        (r.state === 'paired' || r.state === 'pairedTor' || r.state === 'torRequired' || r.state === 'unpaired' || r.state === 'unavailable' || r.state === 'denied' || r.state === 'draftOpened' || r.state === 'swapOpened' || r.state === 'offerSelected'))
      return { state: r.state };
    if (r.version === 1 && Object.keys(r).length === 5 && (r.state === 'signed' || r.state === 'receiveAddress') && r.asset === 'btc' &&
        typeof r.address === 'string' && /^bc1q[a-z0-9]{38}$/.test(r.address) &&
        typeof r.signature === 'string' && /^[A-Za-z0-9+/]{87}=$/.test(r.signature))
      return { state: r.state, address: r.address, signature: r.signature };
  }
  throw new Error('The desktop signer returned an invalid response.');
}

export function verifyLinkProof(challenge: string, address: string, signature: string, primaryReceive = false): boolean {
  const identity = currentDesktopLinkIdentity();
  if (!identity || !hex32.test(challenge)) return false;
  try {
    const bytes = Uint8Array.from(atob(signature), c => c.charCodeAt(0));
    const recovery = bytes[0]! - 31;
    if (bytes.length !== 65 || recovery < 0 || recovery > 3) return false;
    const message = primaryReceive ? 'Smirk desktop primary receive v1\nOrigin: ' + identity + '\nChallenge: ' + challenge + '\nAddress: ' + address : 'Smirk desktop link proof v1\nOrigin: ' + identity + '\nChallenge: ' + challenge;
    const key = secp256k1.Signature.fromCompact(bytes.subarray(1)).addRecoveryBit(recovery)
      .recoverPublicKey(bitcoinMessageHash(message)).toRawBytes(true);
    return btcAddress(key) === address;
  } catch { return false; }
}

function invoke(payload: object, signal: AbortSignal): Promise<Reply> {
  signal.throwIfAborted();
  if (typeof chrome.runtime.connectNative !== 'function')
    throw new Error('Reopen the extension after granting native application access.');
  const port = chrome.runtime.connectNative(HOST);
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      port.onMessage.removeListener(receive);
      port.onDisconnect.removeListener(disconnect);
      signal.removeEventListener('abort', abort);
      port.disconnect();
    };
    const receive = (value: unknown) => {
      cleanup();
      try { resolve(parseReply(value)); } catch (error) { reject(error); }
    };
    const disconnect = () => {
      void chrome.runtime.lastError;
      cleanup();
      reject(new Error('Open Smirk Desktop and enable the browser signer, then reconnect.'));
    };
    const abort = () => { cleanup(); reject(new Error('Desktop request canceled.')); };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Desktop did not confirm the request. Reconnect to check its status.'));
    }, 120_000);
    signal.addEventListener('abort', abort, { once: true });
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(disconnect);
    try { port.postMessage(payload); } catch { disconnect(); }
  });
}

export async function desktopLinkAction(action: Action, signal: AbortSignal, draft?: { recipient: string; amountSats: string }, offer?:string): Promise<string> {
  if (!supportsDesktopLink()) throw new Error('Desktop pairing is unavailable in this browser.');
  // Request optional browser permission inside the initiating click, before any storage read.
  const pairing = action === 'pair' || action === 'pairTor';
  const changeNetwork = action === 'requireTor' || action === 'useDesktopNetwork';
  if (pairing && !await chrome.permissions.request({ permissions: ['nativeMessaging'] }))
    throw new Error('Browser access to the desktop signer was denied.');
  const bearer = token();
  const validate = async () => {
    signal.throwIfAborted();
    const saved = await readDesktopLink();
    if (!saved || token() !== bearer) throw new Error('The desktop link changed. Reopen the extension.');
    return saved;
  };
  const offerAction = action==='readSwapOffer' || action==='reviewSwapOffer';
  if(action==='reviewSwapOffer') parseLinkedOffer(offer ?? '',Math.floor(Date.now()/1000));
  if(action==='readSwapOffer' && offer!==undefined && !hex32.test(offer)) throw Error('Invalid offer cursor.');
  const needsApproval = offerAction || action === 'openSwap' || action === 'signProof' || action === 'receivePrimaryBtc' || action === 'openBtcPaymentDraft';
  if (action === 'openBtcPaymentDraft') {
    if (!draft || draft.recipient.length > 90 || !isValidBtcAddress(draft.recipient))
      throw new Error('Enter a valid Bitcoin mainnet recipient address.');
    if (!/^[1-9][0-9]{0,15}$/.test(draft.amountSats) || BigInt(draft.amountSats) > 2_100_000_000_000_000n)
      throw new Error('Enter a positive whole number of satoshis within the Bitcoin supply.');
  }
  const torRead = action === 'readTorMarket' || action === 'readTorFeed';
  const challenge = needsApproval ? freshHex() : undefined;
  await navigator.locks.request(DESKTOP_LINK_KEY, async () => {
    const saved = await validate();
    if ((pairing && saved.stage !== 'pending') ||
        ((needsApproval || torRead || changeNetwork) && saved.stage !== 'paired') ||
        (saved.stage === 'revoking' && action !== 'revoke'))
      throw new Error('The saved desktop link is unavailable for this request.');
    if (action === 'revoke')
      await chrome.storage.local.set({ [DESKTOP_LINK_KEY]: { ...saved, stage: 'revoking' } });
  });
  const reply = await invoke({ version: 1, action, linkToken: bearer,
    ...(offerAction && offer ? {message:offer} : {}),
    ...(action === 'openBtcPaymentDraft' && draft ? { recipient: draft.recipient, amountSats: draft.amountSats } : {}),
    ...(challenge ? { origin: currentDesktopLinkIdentity(), challenge } : {}) }, signal);
  return navigator.locks.request(DESKTOP_LINK_KEY, async () => {
    const saved = await validate();
    if (reply.state === 'torRequired') throw new Error('This link requires Tor. Connect Tor in Desktop, then try again.');
    if (reply.state === 'denied') throw new Error('Desktop declined the request.');
    if (offerAction && reply.state==='unavailable') throw Error('This offer is unavailable. Refresh the Desktop offers.');
    if (torRead && reply.state === 'unavailable') throw new Error('Could not read through Tor. Check Desktop is unlocked, Tor is connected and the wallet server is available.');
    if (reply.state === 'unavailable') throw new Error('Open and unlock the linked wallet in Desktop, then reconnect.');
    if (action === 'revoke' && reply.state === 'unpaired') {
      await chrome.storage.local.remove(DESKTOP_LINK_KEY);
      localStorage.removeItem(TOKEN_KEY);
      await allowLocalWalletEgress();
      await syncLinkedSockets();
      return 'Desktop revoked this link.';
    }
    if (saved.stage === 'revoking') throw new Error('Revocation still needs confirmation from Desktop.');
    if (reply.state === 'unpaired')
      throw new Error('This desktop wallet has no active link. Check which wallet is unlocked or disconnect this browser.');
    if ((pairing || changeNetwork || action === 'status') && (reply.state === 'paired' || reply.state === 'pairedTor')) {
      const required = reply.state === 'pairedTor';
      if ((action === 'pairTor' || action === 'requireTor') && !required)
        throw new Error('Desktop did not confirm the Tor requirement. Reconnect to check this link.');
      if (action === 'useDesktopNetwork' && required)
        throw new Error('Desktop still requires Tor for this link.');
      if (saved.stage === 'pending' || Boolean(saved.requireTor) !== required) {
        const {requireTor: _old, ...unchanged} = saved;
        await chrome.storage.local.set({ [DESKTOP_LINK_KEY]: { ...unchanged, stage: 'paired', ...(required && {requireTor:true}) } });
      }
      return required ? 'Connected to Smirk Desktop. This link requires Tor.' : 'Connected to Smirk Desktop.';
    }
    if (action==='readSwapOffer' && saved.stage==='paired' && reply.state==='swapOffer'){
      if(reply.report)parseLinkedOffer(reply.report,Math.floor(Date.now()/1000));
      return reply.report;
    }
    if (action==='reviewSwapOffer' && saved.stage==='paired' && reply.state==='offerSelected')return 'Offer selected in Desktop. Review its terms there.';
    if (action === 'openSwap' && saved.stage === 'paired' && reply.state === 'swapOpened')
      return 'Swaps is open in Desktop.';
    if (torRead && saved.stage === 'paired' && reply.state === 'torRead') return reply.report;
    if (action === 'openBtcPaymentDraft' && saved.stage === 'paired' && reply.state === 'draftOpened')
      return 'Draft opened in Desktop. Review fees and confirm there.';
    if (challenge && saved.stage === 'paired' && ((action === 'signProof' && reply.state === 'signed') ||
        (action === 'receivePrimaryBtc' && reply.state === 'receiveAddress'))) {
      if (!verifyLinkProof(challenge, reply.address, reply.signature, action === 'receivePrimaryBtc') || (saved.address && saved.address !== reply.address))
        throw new Error('The proof does not match the linked desktop wallet.');
      await chrome.storage.local.set({ [DESKTOP_LINK_KEY]: { ...saved, address: reply.address } });
      return action === 'receivePrimaryBtc' ? reply.address : 'Desktop proved control of the BTC address.';
    }
    throw new Error('Desktop did not confirm the requested operation.');
  });
}

/** An explicit local reset leaves any still-live desktop grant for the owner to revoke there. */
export async function forgetDesktopLink(): Promise<void> {
  await navigator.locks.request(DESKTOP_LINK_KEY, async () => {
    await chrome.storage.local.remove(DESKTOP_LINK_KEY);
    localStorage.removeItem(TOKEN_KEY);
    await allowLocalWalletEgress();
    await syncLinkedSockets();
  });
}

export async function signLinkedWebsiteLogin(origin: string, message: string, signal: AbortSignal): Promise<SmirkSignature> {
  if (!supportsDesktopLink() || !validLinkedWebsiteChallenge(origin, message)) throw Error('Invalid desktop sign-in request.');
  const bearer = token();
  const current = async () => {
    signal.throwIfAborted();
    const link = await readDesktopLink();
    if (link?.stage !== 'paired' || token() !== bearer) throw Error('The paired wallet changed.');
    return link;
  };
  await current();
  const reply = await invoke({version:1,action:'signWebsiteLogin',origin,message,challenge:freshHex(),linkToken:bearer},signal);
  const link = await current();
  if (reply.state !== 'signed' || (link.address && link.address !== reply.address)) throw Error('Desktop did not approve this sign-in.');
  const bytes = Uint8Array.from(atob(reply.signature), c => c.charCodeAt(0));
  const recovery = bytes[0]! - 31;
  if (bytes.length !== 65 || recovery < 0 || recovery > 3) throw Error('Desktop returned an invalid signature.');
  const key = secp256k1.Signature.fromCompact(bytes.subarray(1)).addRecoveryBit(recovery)
    .recoverPublicKey(bitcoinMessageHash(message)).toRawBytes(true);
  if (btcAddress(key) !== reply.address) throw Error('Desktop signature did not match this wallet.');
  return {asset:'btc',signature:reply.signature,publicKey:bytesToHex(key)};
}

export async function linkedNostrRequest(origin:string,event:unknown,signal:AbortSignal):Promise<string|SmirkNostrSignedEvent>{
  if (!supportsDesktopLink() || new URL(origin).origin!==origin || !origin.startsWith('https://')) throw Error('Invalid Nostr site.');
  const bearer=token();
  const check=async()=>{
    signal.throwIfAborted();
    if ((await readDesktopLink())?.stage!=='paired' || token()!==bearer) throw Error('Desktop pairing changed.');
  };
  await check();
  // Scope website grants to this pairing. A fresh browser link gets a new token.
  const digest=async(text:string)=>bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));
  const key='smirk.linked-nostr.'+await digest(bearer+'\n'+origin);
  if(event===undefined){
    const reply=await invoke({version:1,action:'shareNostrIdentity',linkToken:bearer,origin,challenge:freshHex()},signal);
    await check();
    if(reply.state!=='nostrIdentity') throw Error('Desktop declined to share this identity.');
    await chrome.storage.session.set({[key]:reply.pubkey});
    return reply.pubkey;
  }
  const note=linkedNote(event,NaN);
  const expected=(await chrome.storage.session.get(key))[key];
  if(!note || typeof expected!=='string' || !hex32.test(expected) ||
    (event && typeof event==='object' && 'pubkey' in event && event.pubkey!==expected))
    throw Error('Share your Nostr public key with this site before signing.');
  const reply=await invoke({version:1,action:'signNostrNote',linkToken:bearer,origin,challenge:freshHex(),message:JSON.stringify([expected,note])},signal);
  await check();
  if(reply.state!=='nostrSigned' || reply.pubkey!==expected) throw Error('Desktop did not sign this event.');
  const id=await digest(JSON.stringify([0,expected,note.created_at,note.kind,note.tags,note.content]));
  if(!verifyNostrEventId(reply.sig,id,expected)) throw Error('The signature did not match the requested event.');
  return {...note,id,pubkey:expected,sig:reply.sig};
}
