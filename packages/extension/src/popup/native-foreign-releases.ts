/** Release messages from other swaps share the relay; remember the ones that failed authentication for a swap. */
/** The envelope did not authenticate for this swap's key: a release message from another swap on the same relay. */
export function releaseNotForThisSwap(error:unknown):boolean{
 const row=error&&typeof error==='object'?error as {cause?:unknown;message?:unknown;diagnosticCause?:unknown}:null;
 const text=[row?.cause,row?.message,row?.diagnosticCause].filter((v):v is string=>typeof v==='string').join(' ');
 return /SMSG authentication failed/.test(text);
}
/** Per swap session, in memory only: release digests that failed authentication. Public digests, no content. */
const foreignReleases=new Map<string,Set<string>>();
export function rememberForeignRelease(session32:string,digest32:string):void{let set=foreignReleases.get(session32);if(!set){set=new Set();foreignReleases.set(session32,set);}if(set.size<256)set.add(digest32);}
export function isForeignRelease(session32:string,digest32:string):boolean{return foreignReleases.get(session32)?.has(digest32)??false;}
