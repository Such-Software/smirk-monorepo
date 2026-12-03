import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { walletKeystore } from '../../extension/src/popup/singletons';
import { authorizeOperation } from '../../extension/src/popup/operation-auth';
import { resolveSignerRequest, type PairGrant, type SignerRequest } from './keyless-signer';

const key = 'smirk.desktop-signer.grant.v1';
function approve(req: SignerRequest, signal: AbortSignal, address?: string): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    const heading = document.createElement('h2');
    heading.textContent = req.action === 'pair' ? 'Pair this browser extension?' : address ? 'Share your primary BTC receive address?' : 'Sign a desktop identity proof?';
    const terms = document.createElement('p');
    terms.textContent = req.action === 'pair' ? 'Match this code in your Smirk extension: ' + req.linkHash.slice(0,8)
      : 'Origin: ' + req.origin + '\nChallenge: ' + req.challenge + (address ? '\nPrimary BTC receive address: ' + address : '');
    terms.style.whiteSpace = 'pre-wrap';
    terms.style.overflowWrap = 'anywhere';
    const cancel = document.createElement('button'), accept = document.createElement('button');
    cancel.textContent = 'Decline'; accept.textContent = req.action === 'pair' ? 'Pair extension' : address ? 'Share primary BTC address' : 'Sign identity proof';
    const complete = (approved: boolean) => {
      window.removeEventListener('blur', deny); signal.removeEventListener('abort',deny);
      dialog.remove(); resolve(approved);
    };
    const deny = () => complete(false);
    cancel.onclick = deny; dialog.oncancel = deny; accept.onclick = e => complete(e.isTrusted && document.hasFocus());
    signal.addEventListener('abort',deny,{once:true}); window.addEventListener('blur',deny,{once:true});
    dialog.append(heading,terms,cancel,accept); document.body.append(dialog); dialog.showModal(); cancel.focus();
  });
}
export async function installKeylessSigner() {
  const unlisten = await listen<SignerRequest>('desktop-signer-request', async ({payload}) => {
    const reply = await resolveSignerRequest(payload,{
      wallet:()=>walletKeystore.getUnlocked(),
      generation:()=>walletKeystore.captureSessionGeneration(),
      grant:async()=>(await chrome.storage.local.get(key))[key] as PairGrant | undefined,
      save:async grant=>{if(grant) await chrome.storage.local.set({[key]:grant}); else await chrome.storage.local.remove(key);},
      approve,authorize:(wallet,message,signal)=>authorizeOperation('sign',wallet,message,signal),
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
