/** Browser build has no native desktop storage context. */
export const ORDINARY_LEADER_BUILD_SURFACE='browser' as const;
export async function initializeOrdinaryLeaderPlatform():Promise<void>{}
export function readOrdinaryLeaderPlatform():Readonly<{surface:'browser'}>{return Object.freeze({surface:'browser'});}
const refuse=():never=>{throw new Error('Native desktop runtime context is unavailable.');};
export function captureOrdinaryLeaderStorage(_storage:unknown,_signal:AbortSignal):object{return refuse();}
export function readOrdinaryLeaderStorage(_reference:object,_storage:unknown):never{return refuse();}
export function closeOrdinaryLeaderStorage(_reference:object):void{refuse();}
