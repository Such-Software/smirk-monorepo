import {useEffect, useState} from 'preact/hooks';
import {approvalPopupBridge} from '../../background/dapp/approval';
import {signLinkedWebsiteLogin} from '../desktop-link';

export function LinkedWebsiteLogin({id}: {id:string}) {
  const [status,setStatus] = useState('Waiting for Desktop approval…');
  useEffect(() => {
    const controller = new AbortController();
    const heartbeat = setInterval(() => { void chrome.runtime.sendMessage({type:'PING'}).catch(() => {}); },15000);
    const complete = async () => {
      const pending = await approvalPopupBridge.readPending(id,true);
      if (!pending?.desktopSignIn || Date.now() - pending.createdAt > 120000 || pending.request.kind !== 'signIn') throw Error('This sign-in request has expired.');
      const {message,origin} = pending.request;
      const current = async () => {
        controller.signal.throwIfAborted();
        if (origin.tabId === undefined || new URL((await chrome.tabs.get(origin.tabId)).url ?? 'about:blank').origin !== origin.origin)
          throw Error('The requesting tab changed.');
      };
      await current();
      const signature = await signLinkedWebsiteLogin(origin.origin,message,controller.signal);
      await current();
      await approvalPopupBridge.writeResult(id,{kind:'signIn',approved:true,approvedAssets:['btc'],result:{message, signatures:[signature]}});
    };
    void navigator.locks.request('smirk.linked-login.'+id,{ifAvailable:true}, async lock => {
      if (!lock) { setStatus('This request is open in another window.'); return; }
      try { await complete(); }
      catch {
        if (!controller.signal.aborted) await approvalPopupBridge.writeResult(id,{approved:false});
      }
    }).catch(() => setStatus('Desktop sign-in is unavailable.'));
    return () => {clearInterval(heartbeat);controller.abort();};
  },[id]);
  return <main style={{padding:20}}><h1>Website sign-in</h1><p role="status">{status}</p></main>;
}
