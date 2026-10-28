/** Fixed browser fallback: no native IPC or authority. */
export const FIRST_ORIGINAL_LEADER_SURFACE = 'browser' as const;
const refuse=():never=>{throw new Error('Native desktop enrollment is unavailable on this surface.');};
export function assertNativeFirstLeaderStorage(_storage:unknown):void {refuse();}
export async function beginNativeFirstLeaderEnrollment(_binding:unknown,_signal:AbortSignal):Promise<object> {return refuse();}
export async function checkNativeFirstLeaderEnrollment(_reference:object):Promise<void> {refuse();}
export async function closeNativeFirstLeaderEnrollment(_reference:object):Promise<void> {refuse();}
