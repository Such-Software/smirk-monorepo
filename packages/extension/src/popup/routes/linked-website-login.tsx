import {useEffect, useState} from 'preact/hooks';
import {approvalPopupBridge} from '../../background/dapp/approval';
import {linkedNostrRequest,signLinkedWebsiteLogin} from '../desktop-link';

export function LinkedWebsiteLogin({id}: {id:string}) {
  const [status,setStatus] = useState('Waiting for Desktop approval…');
  useEffect(() => {
    const controller = new AbortController();
    const heartbeat = setInterval(() => { void chrome.runtime.sendMessage({type:'PING'}).catch(() => {}); },15000);
    const complete = async () => {
      const pending = await approvalPopupBridge.readPending(id,true);
      if (!pending?.desktopSignIn || Date.now() - pending.createdAt > 120000) throw Error('This sign-in request has expired.');
      const req=pending.request;
      const {origin} = req;
      const current = async () => {
        controller.signal.throwIfAborted();
        if (origin.tabId === undefined || new URL((await chrome.tabs.get(origin.tabId)).url ?? 'about:blank').origin !== origin.origin)
          throw Error('The requesting tab changed.');
      };
      await current();
      if(req.kind==='nostrGrant' || req.kind==='signNostrEvent'){
        const value=await linkedNostrRequest(origin.origin,req.kind==='nostrGrant'?undefined:req.event,controller.signal);
        await current();
        if(req.kind==='nostrGrant' && typeof value==='string')
          return approvalPopupBridge.writeResult(id,{kind:'nostrGrant',approved:true,nostrPubkey:value});
        if(req.kind==='signNostrEvent' && typeof value==='object')
          return approvalPopupBridge.writeResult(id,{kind:'signNostrEvent',approved:true,result:value});
        throw Error('Unexpected desktop reply.');
      }
      if(req.kind!=='signIn') throw Error('Unsupported website request.');
      const {message}=req;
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
  return <main style={{padding:20}}><h1>Website request</h1><p role="status">{status}</p></main>;
}
