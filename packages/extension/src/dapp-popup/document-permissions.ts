import type {OriginPermissionStore} from '@such-software/smirk-dapp-api';
/** Desktop document authority precedes every permission mutation. */
export function documentPermissions(store:OriginPermissionStore,commit:()=>Promise<void>):OriginPermissionStore {
  return {get:origin=>store.get(origin),list:()=>store.list(),
    ...(store.replaceIfCurrent ? {replaceIfCurrent: async (...args: Parameters<NonNullable<OriginPermissionStore['replaceIfCurrent']>>) => {
      await commit();
      return store.replaceIfCurrent!(...args);
    }} : {}),
    async set(permission){await commit();await store.set(permission);},
    async remove(origin){await commit();await store.remove(origin);}};
}

type DocumentEffect=Readonly<{signal:AbortSignal;commit():Promise<void>}>;
type DocumentContext=Readonly<{url:string;generation:number;style:string;wallet:object|null;walletGeneration:number|null}>;
/** Bind silent reads and permission writes to the wallet/backend captured on arrival. */
export function bindDocumentEffect(effect:DocumentEffect,read:()=>DocumentContext):DocumentEffect {
  const captured=read();
  const current=()=>{const now=read();return now.url===captured.url && now.generation===captured.generation && now.style===captured.style && (!captured.wallet || (now.wallet===captured.wallet && now.walletGeneration===captured.walletGeneration));};
  return Object.freeze({signal:effect.signal,async commit(){if(effect.signal.aborted)throw Error('Document canceled.');if(!current())throw Error('Wallet or backend changed.');await effect.commit();if(effect.signal.aborted)throw Error('Document canceled.');if(!current())throw Error('Wallet or backend changed.');}});
}
