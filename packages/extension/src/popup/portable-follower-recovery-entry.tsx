/** Independent saved-file entry. It mounts before ordinary wallet bootstrap. */
import {useEffect,useRef,useState} from 'preact/hooks';
import {api,applyBackendConfig,type WalletApiStyle} from '@smirk/core';
import {MAX_NATIVE_SETTLEMENT_BACKUP_BYTES} from '../../../core/dist/swaps/basicswap/settlement-backup-format.js';
import {portableFollowerImportSource} from '../../../core/dist/internal/portable-follower-import-source.js';
import {NativeFollowerRecoveryController,type NativeFollowerRecoveryView} from './native-follower-recovery-controller';
import {NativeFollowerRecoveryPanel} from './native-follower-recovery-panel';
import {readNativeSwapSourcePolicy} from './native-swap-policy';
import {onBackendMovedElsewhere} from './backend-generation';
import {nativeMakerRelaySelection} from './native-maker-relay';
import type {FollowerEconomicAction} from '../../../core/dist/swaps/basicswap/protocol-bridge-host.js';

/** A query change forces a document load, so the ordinary App owner retires. */
export function PortableFollowerRecoveryLink() {
  return <details style={{ marginTop: 4, padding: '10px 0', textAlign: 'center', fontSize: 12, lineHeight: 1.5, color: 'var(--smirk-fg-muted)' }}>
    <summary style={{ cursor: 'pointer' }}>Swap recovery</summary>
    <a data-testid="portable-recovery-enter" href="popup.html?followerRecovery=1" style={{ display: 'inline-block', marginTop: 6, color: 'var(--smirk-fg)', textDecoration: 'underline', textUnderlineOffset: 3 }}>
      Open a swap recovery file
    </a>
  </details>;
}
export function isPortableFollowerRecoveryRoute(href:string):boolean{return new URL(href).searchParams.get('followerRecovery')==='1';}

export function PortableFollowerRecoveryEntry({backendReady}:{backendReady:Promise<void>}){
 const [ready,setReady]=useState(false),[selected,setSelected]=useState(false),[busy,setBusy]=useState(false);
 const [error,setError]=useState(''),[view,setView]=useState<NativeFollowerRecoveryView|null>(null);
 const [mode,setMode]=useState<'fresh-import'|'historical-reopen'>('fresh-import');
 const [relayText,setRelayText]=useState(''),[relays,setRelays]=useState<readonly string[]>([]);
 const [url,setUrl]=useState(''),[style,setStyle]=useState<WalletApiStyle>('namespaced');
 const password=useRef<HTMLInputElement>(null),owner=useRef<NativeFollowerRecoveryController|null>(null);
 const abort=useRef<AbortController|null>(null),retirement=useRef<Promise<void>>(Promise.resolve()),opening=useRef<Promise<void>|null>(null);
 const mounted=useRef(true),epoch=useRef(0);
 const available=readNativeSwapSourcePolicy().followerRecovery==='available'&&portableFollowerImportSource!==null;
 useEffect(()=>{
  mounted.current=true;
  void backendReady.then(()=>{if(mounted.current){setUrl(api.getBaseUrl());setStyle(api.getWalletApiStyle());setReady(true);}},()=>{if(mounted.current)setError('Saved backend selection could not be verified.');});
  const moved=onBackendMovedElsewhere(()=>{epoch.current++;setSelected(false);abort.current?.abort();setError('The selected backend changed. Review it again.');});
  const blur=()=>abort.current?.abort(),hidden=()=>{if(document.visibilityState!=='visible')blur();};
  window.addEventListener('blur',blur);document.addEventListener('visibilitychange',hidden);
  return()=>{mounted.current=false;epoch.current++;abort.current?.abort();void owner.current?.close().catch(()=>{});moved();
   window.removeEventListener('blur',blur);document.removeEventListener('visibilitychange',hidden);};
 },[backendReady]);
 const close=async()=>{epoch.current++;abort.current?.abort();abort.current=null;
  const active=owner.current;owner.current=null;setBusy(true);
  const done=Promise.allSettled([retirement.current,opening.current??Promise.resolve(),active?.close()??Promise.resolve()]).then(results=>{
   const failures=results.flatMap(result=>result.status==='rejected'?[result.reason]:[]);
   if(failures.length)throw new AggregateError(failures,'Recovery retirement did not settle. Keep this window open.');
  });retirement.current=done;
  try{await done;if(mounted.current){setView(null);setError('');}}catch(failure){if(mounted.current)setError(String(failure));throw failure;}
  finally{if(mounted.current)setBusy(false);}
 };
 const current=(token:number,signal:AbortSignal,route:{url:string;style:WalletApiStyle;generation:number})=>{
  if(!mounted.current||token!==epoch.current||signal.aborted||!selected||api.getBaseUrl()!==route.url
   ||api.getWalletApiStyle()!==route.style||api.getBackendGeneration()!==route.generation)throw Error('The recovery owner or selected backend changed.');
 };
 const open=async(file:File)=>{
  if(!available||!ready||!selected||busy||owner.current||opening.current||!(file instanceof File)||file.size<52||file.size>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES){setError('Recovery file or selected backend is unavailable.');return;}
  const secret=password.current?.value??'';if(password.current)password.current.value='';
  if(!secret){setError('Enter the encrypted recovery file password.');return;}
  setBusy(true);setError('');const token=++epoch.current,signalOwner=new AbortController();abort.current=signalOwner;
  const route={url:api.getBaseUrl(),style:api.getWalletApiStyle(),generation:api.getBackendGeneration()};
  let bytes:Uint8Array|undefined,controller:NativeFollowerRecoveryController|undefined;
  try{
   await retirement.current;current(token,signalOwner.signal,route);
   bytes=new Uint8Array(await file.arrayBuffer());current(token,signalOwner.signal,route);
   if(bytes.length!==file.size)throw Error('The selected file changed while it was read.');
   controller=await NativeFollowerRecoveryController.openPortable(secret,bytes,mode,{
    signal:signalOwner.signal,assertCurrent:()=>current(token,signalOwner.signal,route),
    trackTerminal:(terminal:Promise<void>)=>{void terminal.catch(()=>{if(mounted.current)setError('A recovery transport result is unknown.');});},
   });
   current(token,signalOwner.signal,route);owner.current=controller;setView(controller.view());
   controller.subscribe(next=>{if(mounted.current&&owner.current===controller)setView(next);});
  }catch(failure){
   let cleanupFailed=false,cleanup:unknown;
   if(controller)try{await controller.close();}catch(error){cleanupFailed=true;cleanup=error;}
   const unknown=cleanupFailed?new AggregateError([failure,cleanup],'Recovery opening cleanup failed. Keep this window open.')
    :failure instanceof AggregateError?failure:null;
   if(mounted.current&&token===epoch.current)setError(unknown?unknown.message:failure instanceof Error?failure.message:'Recovery opening refused.');
   if(unknown)throw unknown;
  }
  finally{bytes?.fill(0);if(mounted.current&&token===epoch.current)setBusy(false);}
 };
 const act=(action:FollowerEconomicAction,digest32?:string)=>{const active=owner.current;if(!active)return;
  void active.request(action,digest32).catch(failure=>{if(mounted.current)setError(failure instanceof Error?failure.message:'Recovery action refused.');});};
 return <main data-testid="portable-follower-recovery-entry" style={{padding:16,maxWidth:640,margin:'auto'}}>
  <h1>Saved swap recovery</h1>
  <p>This entry opens historical recovery without signing in or creating a wallet. Use the original encrypted file and wallet password. New funding stays unavailable.</p>
  {!available&&<p role="status">Opening a recovery file is not available on this screen. Use Saved swaps.</p>}
  <p><a data-testid="portable-recovery-return" href="popup.html" onClick={event=>{event.preventDefault();void close().then(()=>window.location.assign('popup.html')).catch(()=>{});}}>Return to wallet</a></p>
  <fieldset disabled={!available||!ready||busy||Boolean(view)}>
   <legend>Selected backend</legend>
   <label>Backend URL <input data-testid="portable-recovery-backend" type="url" value={url} onInput={event=>{setSelected(false);setUrl(event.currentTarget.value);}}/></label>
   <label>API style <select value={style} onChange={event=>{setSelected(false);setStyle(event.currentTarget.value as WalletApiStyle);}}><option value="namespaced">Namespaced</option><option value="flat">Flat</option></select></label>
   <button data-testid="portable-recovery-select-backend" type="button" onClick={()=>{
    if(!available||!ready||busy||view)return;
    try{const parsed=new URL(url);if(!['https:','http:'].includes(parsed.protocol)||!parsed.hostname||parsed.username||parsed.password||parsed.hash)throw Error('Select a valid backend URL.');
     applyBackendConfig({url:parsed.href,apiStyle:style});setSelected(true);setError('');}
    catch(failure){setSelected(false);setError(failure instanceof Error?failure.message:'Backend selection refused.');}
   }}>Use this backend</button>
  </fieldset>
  <fieldset disabled={!available||!ready||!selected||busy||Boolean(view)}>
   <legend>Recovery mode</legend>
   <label><input type="radio" name="portable-recovery-mode" checked={mode==='fresh-import'} onChange={()=>setMode('fresh-import')}/>Import into an empty profile</label>
   <label><input type="radio" name="portable-recovery-mode" checked={mode==='historical-reopen'} onChange={()=>setMode('historical-reopen')}/>Reopen an imported historical profile</label>
   <label>Wallet password <input ref={password} data-testid="portable-recovery-password" type="password" autoComplete="off"/></label>
  </fieldset>
  {error&&<p role="alert">{error}</p>}
  {view&&<label>Selected maker relays, one URL per line<textarea data-testid="portable-recovery-relays" value={relayText} onInput={event=>{
   setRelayText(event.currentTarget.value);try{setRelays(nativeMakerRelaySelection(event.currentTarget.value.split(/\s+/).filter(Boolean)));setError('');}
   catch(failure){setRelays([]);setError(failure instanceof Error?failure.message:'Relay selection refused.');}
  }}/></label>}
  <NativeFollowerRecoveryPanel available={available} ready={ready&&selected} busy={busy} activeSession={false} entryMode="portable" view={view} relays={relays}
   onOpen={file=>{const pending=open(file);opening.current=pending;void pending.then(()=>{if(opening.current===pending)opening.current=null;},()=>{});}} onAction={act} onMessage={text=>{try{owner.current?.addMessage(text);}catch(failure){setError(String(failure));}}}
   onScan={()=>{try{owner.current?.scanMessages(relays);}catch(failure){setError(String(failure));}}} onResume={()=>{try{owner.current?.resumeForeground();}catch(failure){setError(String(failure));}}} onClose={()=>{void close().catch(()=>{});}}/>
 </main>;
}
