import {
  PROTOCOL_VERSION, linkedNote, validLinkedWebsiteChallenge, type ApprovalHandler, type SmirkWireRequest,
  type SmirkWireResponse,
} from '@such-software/smirk-dapp-api';
import { readDesktopLink } from '../../desktop-link-state';

/** Only the document that initiated the request may receive its result. Browser
 * messaging already binds responses to the document; repeat the origin check
 * before delivering to handle navigation while Desktop was approving. */
export async function linkedSiteSignIn(request: SmirkWireRequest, sender: chrome.runtime.MessageSender,
  approve: ApprovalHandler): Promise<SmirkWireResponse> {
  const response = { type: 'SMIRK_RESPONSE' as const, v: PROTOCOL_VERSION, id: request.id };
  const refused = { ...response, error: { code: 'NOT_AUTHORIZED' as const, message: 'This website request is unavailable with desktop pairing.' } };
  if (!['signIn','getNostrPublicKey','signNostrEvent'].includes(request.method) || sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id === undefined || !sender.url) return refused;
  const tabId = sender.tab.id;
  const origin = new URL(sender.url).origin;
  if (origin !== new URL(sender.tab.url ?? 'about:blank').origin || (sender.origin && origin !== sender.origin)) return refused;
  if (!origin.startsWith('https://')) return refused;
  const current = async () => (await readDesktopLink())?.stage === 'paired' &&
    origin === new URL((await chrome.tabs.get(tabId)).url ?? 'about:blank').origin;
  if (!await current()) return refused;
  if(request.method==='getNostrPublicKey' || request.method==='signNostrEvent'){
    const raw=(request.params as {event?: Record<string,unknown>}|undefined)?.event;
    const event=linkedNote(raw,Math.floor(Date.now()/1000));
    if(request.method==='signNostrEvent' && !event) return {...response,error:{code:'INVALID_PARAMS',message:'Desktop supports text notes and reactions that fit the review window.'}};
    const context={origin,tabId};
    const decision=await approve(request.method==='getNostrPublicKey'
      ? {kind:'nostrGrant',origin:context}
      : {kind:'signNostrEvent',event:{...event!,...(raw?.pubkey!==undefined?{pubkey:raw.pubkey}:{})},tier:'session-grantable',sessionCovered:false,origin:context});
    if(!decision.approved || !await current()) return {...response,error:{code:'USER_REJECTED',message:'Desktop declined the website request.'}};
    if(request.method==='getNostrPublicKey' && decision.kind==='nostrGrant' && decision.nostrPubkey) return {...response,result:decision.nostrPubkey};
    if(request.method==='signNostrEvent' && decision.kind==='signNostrEvent') return {...response,result:decision.result};
    return refused;
  }
  const params = request.params as { message?: unknown; assets?: unknown };
  if (!params || !validLinkedWebsiteChallenge(origin, params.message)) return {
    ...response, error: { code: 'INVALID_PARAMS', message: 'This site must supply its own Smirk sign-in challenge.' },
  };
  if (params.assets !== undefined && !(Array.isArray(params.assets) && params.assets.length === 1 && params.assets[0] === 'btc')) return refused;
  const decision = await approve({kind: 'signIn', requestedAssets: ['btc'], alreadyConnected: false, message: params.message, origin: { origin, tabId }});
  if (!decision.approved) return {...response, error: {code: 'USER_REJECTED', message: 'Desktop sign-in was declined or unavailable.'}};
  if (decision.kind !== 'signIn' || decision.result.message !== params.message || decision.result.signatures.length !== 1 ||
      decision.result.signatures[0]?.asset !== 'btc' || !await current()) return refused;
  const btc = decision.result.signatures[0].publicKey;
  return {...response, result:{...decision.result, publicKeys:{btc,ltc:null,xmr:null,wow:null,grin:null}}};
}
