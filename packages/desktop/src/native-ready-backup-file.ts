/** Private desktop adapter. Its result is ciphertext, never backup/funding admission. */
import { invoke, Channel, isTauri } from '@tauri-apps/api/core';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from '../../core/src/swaps/basicswap/settlement-backup-format';

let busy = false;
class FileRefusal extends Error {
  constructor(stage: string) { super('Native encrypted backup file refused: ' + stage + '.'); }
}
function copyReadback(input: unknown): Uint8Array {
  if (input instanceof ArrayBuffer) {
    if (input.byteLength === 0 || input.byteLength > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) throw new FileRefusal('readback-bounds');
    return new Uint8Array(input).slice();
  }
  const size=Array.isArray(input)?Object.getOwnPropertyDescriptor(input,'length'):undefined;
  if (!size || !('value' in size) || !Number.isSafeInteger(size.value) || size.value<=0 || size.value>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES
    || Reflect.ownKeys(input as object).length!==size.value+1) throw new FileRefusal('readback-shape');
  const length=size.value as number, output = new Uint8Array(length);
  try {
    for (let index=0;index<length;index++) {
      const field=Object.getOwnPropertyDescriptor(input,String(index));
      if (!field || !('value' in field) || !Number.isInteger(field.value) || field.value<0 || field.value>255) throw new FileRefusal('readback-shape');
      output[index]=field.value;
    }
    return output;
  } catch(error) { output.fill(0);throw error; }
}
function wipeReadback(input: unknown): void {
  if (input instanceof ArrayBuffer) new Uint8Array(input).fill(0);
  else if (Array.isArray(input)) {
    // Do not invoke hostile accessors while retiring an untrusted IPC response.
    const size=Object.getOwnPropertyDescriptor(input,'length');
    if (!size || !('value' in size) || !Number.isSafeInteger(size.value) || size.value<0 || size.value>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return;
    for (let index=0;index<size.value;index++) {
      const field=Object.getOwnPropertyDescriptor(input,String(index));
      if (field && 'value' in field && field.writable) Object.defineProperty(input,String(index),{...field,value:0});
    }
  }
}
type ChannelRetirement = (this: Channel<string>)=>void;
function channelRetirement(): ChannelRetirement {
  // Pinned @tauri-apps/api 2.11.0 owns callback deletion in this runtime method.
  // Its TypeScript declaration is private; refuse an absent/accessor replacement.
  const field=Object.getOwnPropertyDescriptor(Channel.prototype,'cleanupCallback');
  if (!field || !('value' in field) || typeof field.value!=='function') throw new FileRefusal('channel-api');
  return field.value as ChannelRetirement;
}
/** No path, callback, global installation or capability setter. Original owner supplies its real abort signal. */
export async function saveNativeReadyBackupFile(archive: Uint8Array, signal: AbortSignal): Promise<Uint8Array> {
  if (busy) throw new FileRefusal('operation-pending');
  if (!isTauri() || !(signal instanceof AbortSignal) || signal.aborted || !(archive instanceof Uint8Array)
    || !(archive.buffer instanceof ArrayBuffer) || archive.byteLength===0 || archive.byteLength>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) throw new FileRefusal('input');
  busy=true;
  const owned=new Uint8Array(archive);let returned:Uint8Array|undefined,raw:unknown,started=false,canceled=false,attached=false,terminal=false;
  let cancel:Promise<unknown>|undefined,save:Promise<unknown>|undefined,primary:unknown,caught=false,ackFault=false;
  const cleanup:unknown[]=[];
  const requestCancel=()=>{
    if(terminal)return;
    canceled=true;
    if (started&&!cancel) {
      // Publish before invoke so a reentrant callback cannot issue another cancellation.
      cancel=Promise.resolve().then(()=>invoke('plugin:native-ready-backup|cancel_readback'));
      void cancel.catch(()=>{});
    }
  };
  let channel:Channel<string>|undefined,retireChannel:ChannelRetirement|undefined;
  try {
    retireChannel=channelRetirement();
    channel=new Channel<string>(value=>{
      if(terminal)return;
      if (value!=='active'||started) {ackFault=true;requestCancel();return;}
      started=true;if (canceled||signal.aborted) requestCancel();
    });
    const id=Object.getOwnPropertyDescriptor(channel,'id');
    if(Object.getPrototypeOf(channel)!==Channel.prototype || !id || !('value' in id)
      || !Number.isInteger(id.value) || id.value<0 || id.value>0xffffffff)throw new FileRefusal('channel-identity');
    Object.defineProperty(channel,'id',{...id,writable:false,configurable:false});
    attached=true;signal.addEventListener('abort',requestCancel,{once:true});
    if (signal.aborted) throw new FileRefusal('canceled');
    // The channel is an internal ordering acknowledgement, not application authority.
    save=invoke('plugin:native-ready-backup|save_readback',owned,{headers:{'Smirk-Backup-Started':channel.toJSON()}});
    raw=await save;
    if (!started||ackFault) throw new FileRefusal('active-acknowledgement');
    if (canceled||signal.aborted) throw new FileRefusal('canceled');
    returned=copyReadback(raw);
    if (returned.length!==owned.length||returned.some((byte,index)=>byte!==owned[index])) throw new FileRefusal('readback-changed');
  } catch(error) {caught=true;primary=error;}
  finally {
    try{if(signal.aborted)requestCancel();}catch(error){cleanup.push(error);}
    // A pending picker is not canceled by a Promise race. Join its actual IPC first.
    if (save) try {await save;} catch(error) {if(!caught){caught=true;primary=error;}}
    if (cancel) try {await cancel;} catch(error) {cleanup.push(error);}
    // Publish terminal before any reentrant cleanup callback or later operation.
    terminal=true;
    const attempt=(work:()=>void)=>{try{work();}catch(error){cleanup.push(error);}};
    attempt(()=>{if(channel)channel.onmessage=()=>{};});
    attempt(()=>{if(channel&&retireChannel)Reflect.apply(retireChannel,channel,[]);});
    attempt(()=>{if(attached)signal.removeEventListener('abort',requestCancel);});
    attempt(()=>owned.fill(0));
    attempt(()=>wipeReadback(raw));
    attempt(()=>{if(canceled||signal.aborted){if(!caught){caught=true;primary=new FileRefusal('canceled');}}});
    if(caught||cleanup.length)attempt(()=>returned?.fill(0));
    busy=false;
  }
  if (cleanup.length) throw new AggregateError([...(caught?[primary]:[]),...cleanup],'Native backup file or retirement failed.');
  if (caught) throw primary;
  if (!returned) throw new FileRefusal('readback-missing');
  return returned;
}
