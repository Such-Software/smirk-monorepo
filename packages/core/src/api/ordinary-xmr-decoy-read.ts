import type { BoundedReadOptions } from './client';

// Identity stays private to the owned ledger and survives the LWS transport.
const ownedReads = new WeakSet<BoundedReadOptions>();

export function ownOrdinaryXmrDecoyRead(options: BoundedReadOptions): void {
  ownedReads.add(Object.freeze(options));
}

export function isOwnedOrdinaryXmrDecoyRead(options: BoundedReadOptions): boolean {
  return ownedReads.has(options);
}
