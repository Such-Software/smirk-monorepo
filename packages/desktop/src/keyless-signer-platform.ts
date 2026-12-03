import {currentLinkedOffer,linkedOfferSummary,nextLinkedOffer,selectLinkedOffer} from '../../extension/src/popup/linked-basicswap-offer';
import { linkedTorRead, captureLinkedTorSession } from './private-transport';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openLinkedSwaps, type LinkedSwapDestination } from '../../extension/src/popup/linked-swap-navigation';
import { openSendOnDraft } from '../../extension/src/popup/send-handoff';
import { store, walletKeystore } from '../../extension/src/popup/singletons';
import { authorizeOperation } from '../../extension/src/popup/operation-auth';
import { resolveSignerRequest, type PairGrant, type SignerRequest } from './keyless-signer';

const key = 'smirk.desktop-signer.grant.v1';
function approve(req: SignerRequest, signal: AbortSignal, address?: string, chooseSwap?: (destination: LinkedSwapDestination) => void): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const pairing = req.action === 'pair' || req.action === 'pairTor';
    const network = req.action === 'requireTor' || req.action === 'useDesktopNetwork';
    const networkText = req.action === 'pairTor' || req.action === 'requireTor'
      ? 'Linked requests require a connected Desktop Tor route.' : 'Linked requests will follow your Desktop network setting.';
    const offer = req.action === 'reviewSwapOffer' ? currentLinkedOffer(req.message!) : null;
    const dialog = document.createElement('dialog');
    const heading = document.createElement('h2');
    heading.textContent = req.action === 'reviewSwapOffer' ? 'Review this BasicSwap offer?' : req.action === 'shareNostrIdentity' ? 'Share your main Nostr public key?' : req.action === 'signNostrNote' ? 'Sign this Nostr event?' : req.action === 'openSwap' ? 'Open Swaps in Desktop?' : req.action === 'signWebsiteLogin' ? 'Sign in with Bitcoin?' : pairing ? 'Pair this browser extension?' : network ? 'Change this browser’s network setting?' : req.action === 'openBtcPaymentDraft' ? 'Open a BTC payment draft in Desktop?' : address ? 'Share your primary BTC receive address?' : 'Sign a desktop identity proof?';
    heading.id = 'desktop-link-heading';
    dialog.setAttribute('aria-labelledby',heading.id);
    const terms = document.createElement('p');
    terms.id = 'desktop-link-terms';
    dialog.setAttribute('aria-describedby',terms.id);
    terms.textContent = pairing ? 'Match this code in your Smirk extension: ' + req.linkHash.slice(0,8) + (req.action === 'pairTor' ? '\n' + networkText : '')
      : network ? networkText
      : offer ? linkedOfferSummary(offer)+'\nOffer ID: '+offer.offerId
      : req.action === 'shareNostrIdentity' ? req.origin + '\nMain Nostr public key: ' + address
      : req.action === 'signNostrNote' ? req.origin + '\nMain Nostr public key: ' + address + '\nEvent: ' + JSON.stringify(JSON.parse(req.message!)[1],null,2)
      : req.action === 'signWebsiteLogin' ? req.origin + ' requests a Bitcoin signature to sign in.\n' + req.message
      : req.action === 'openSwap' ? 'Choose a swap and review its terms in this wallet.'
      : 'Origin: ' + req.origin + '\nChallenge: ' + req.challenge + (address ? '\nPrimary BTC receive address: ' + address : '') + (req.action === 'openBtcPaymentDraft' ? '\nRecipient: ' + req.recipient + '\nAmount: ' + req.amountSats + ' satoshis. Review fees and confirm in Send.' : '');
    terms.style.maxHeight='50vh'; terms.style.overflowY='auto';
    terms.style.whiteSpace = 'pre-wrap';
    terms.style.overflowWrap = 'anywhere';
    const cancel = document.createElement('button'), accept = document.createElement('button');
    cancel.textContent = 'Decline'; accept.textContent = req.action === 'reviewSwapOffer' ? 'Review offer' : req.action === 'shareNostrIdentity' ? 'Share public key' : req.action === 'signNostrNote' ? 'Sign event' : req.action === 'openSwap' ? 'Open Swaps' : req.action === 'signWebsiteLogin' ? 'Sign in' : pairing ? 'Pair extension' : network ? 'Change network setting' : req.action === 'openBtcPaymentDraft' ? 'Open payment draft' : address ? 'Share primary BTC address' : 'Sign identity proof';
    const complete = (approved: boolean) => {
      window.removeEventListener('blur', deny); signal.removeEventListener('abort',deny);
      dialog.remove(); resolve(approved);
    };
    const deny = () => complete(false);
    cancel.onclick = deny; dialog.oncancel = deny; accept.onclick = e => complete(e.isTrusted && document.hasFocus());
    signal.addEventListener('abort',deny,{once:true}); window.addEventListener('blur',deny,{once:true});
    dialog.append(heading,terms);
    if (req.action === 'openSwap' && chooseSwap) {
      const peer = document.createElement('button');
      peer.textContent = 'Open peer-to-peer swaps';
      peer.onclick = event => {
        if (!event.isTrusted || !document.hasFocus()) { complete(false); return; }
        chooseSwap('peer');
        complete(true);
      };
      dialog.append(peer);
    }
    dialog.append(cancel,accept); document.body.append(dialog); dialog.showModal(); cancel.focus();
  });
}
export async function installKeylessSigner() {
  const unlisten = await listen<SignerRequest>('desktop-signer-request', async ({payload}) => {
    let swapDestination: LinkedSwapDestination = 'all';
    const reply = await resolveSignerRequest(payload,{
      wallet:()=>walletKeystore.getUnlocked(),
      generation:()=>walletKeystore.captureSessionGeneration(),
      grant:async()=>(await chrome.storage.local.get(key))[key] as PairGrant | undefined,
      save:async grant=>{if(grant) await chrome.storage.local.set({[key]:grant}); else await chrome.storage.local.remove(key);},
      nextOffer:nextLinkedOffer, checkOffer:currentLinkedOffer, selectOffer:selectLinkedOffer,
      openSwap: current => openLinkedSwaps(swapDestination, current),
      captureTor: captureLinkedTorSession,
      torRead: linkedTorRead,
      openDraft: async(recipient,amountSats,current)=>{
        if (!document.querySelector('[data-testid="app-shell-root"]')) return false;
        const amount=BigInt(amountSats);
        const amountText=(amount/100000000n).toString()+'.'+(amount%100000000n).toString().padStart(8,'0');
        const handoff=await openSendOnDraft(store,{step:1,startedAt:Date.now(),fields:{fromAssetId:'btc',toAddress:recipient,amountText}},
          'the linked browser payment',()=>false,current);
        if (!handoff.opened) return false;
        for(let i=0;i<60;i++){
          current();
          const input=document.querySelector<HTMLTextAreaElement>('[data-testid="send-address-input"]');
          if(input?.value===recipient && input.getClientRects().length) return true;
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        return false;
      },
      approve: (req, signal, address) => approve(req, signal, address, value => { swapDestination = value; }),
      authorize:(wallet,message,signal)=>authorizeOperation('sign',wallet,message,signal),
    },AbortSignal.timeout(55000));
    await invoke('plugin:desktop-signer|finish',{id:payload.id,reply}).catch(()=>{});
  });
  try {
    await invoke('plugin:desktop-signer|listen');
    (globalThis as {__smirk_desktop_signer__?: import('../../extension/src/popup/desktop-signer-settings').DesktopSignerSettingsApi}).__smirk_desktop_signer__ = {
      register: browser=>invoke('plugin:desktop-signer|register_browser',{browser}),
      revoke: ()=>chrome.storage.local.remove(key),
    };
  }
  catch {unlisten();throw Error('Desktop signer unavailable.');}
}
