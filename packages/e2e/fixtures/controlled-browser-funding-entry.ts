/** Metadata startup does not construct the financial popup stores or wallet owner. */
import { currentControlledBrowserFundingSelection, selectControlledBrowserFundingPolicy } from '../../../scripts/lib/controlled-browser-funding-selection';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {fundingBridgeCanonical} from '../../../scripts/lib/controlled-browser-funding-wire';
export { inspectLockedStockFundingStorage, lockedStockFundingStorageFailure } from './controlled-browser-funding-storage';
let loaded: Promise<typeof import('./controlled-browser-stock-funding')> | undefined;
function owner(review:string) {
    if(typeof review!=='string'||review.length>65536)throw Error('browser_funding_review_bound');
    const value=JSON.parse(review);if(fundingBridgeCanonical(value)!==review)throw Error('browser_funding_canonical_review_required');
    selectControlledBrowserFundingPolicy(bytesToHex(sha256(new TextEncoder().encode('smirk-basicswap-funding-outbox-v1\0policy\0'+fundingBridgeCanonical(value.policy)))));
    currentControlledBrowserFundingSelection(); // CLOSED before importing any financial singleton.
    return loaded ??= import('./controlled-browser-stock-funding');
}
export function unlockControlledStockFunding(review: string, password: string) {
    return owner(review).then(value => value.unlockControlledStockFunding(review, password));
}
export function prepareControlledStockFunding(review: string, assessment: string) {
    return owner(review).then(value => value.prepareControlledStockFunding(review, assessment));
}
export async function controlledStockFundingLedgerReadback(){return loaded?(await loaded).controlledStockFundingLedgerReadback():null;}
export async function controlledStockFundingEnrollmentReadback(){return loaded?(await loaded).controlledStockFundingEnrollmentReadback():null;}
export async function controlledStockFundingView() {
    if (!loaded) return Object.freeze({ schema: 1, phase: 'not-started', busy: false, cause: 'none', reports: [], settlementVerified: false });
    return (await loaded).controlledStockFundingView();
}
export async function closeControlledStockFunding() {
    if (loaded) await (await loaded).closeControlledStockFunding();
}
