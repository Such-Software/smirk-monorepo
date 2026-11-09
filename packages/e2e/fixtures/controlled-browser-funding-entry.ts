/** Metadata startup does not construct the financial popup stores or wallet owner. */
import { currentControlledBrowserFundingSelection } from '../../../scripts/lib/controlled-browser-funding-selection';
export { inspectLockedStockFundingStorage, lockedStockFundingStorageFailure } from './controlled-browser-funding-storage';
let loaded: Promise<typeof import('./controlled-browser-stock-funding')> | undefined;
function owner() {
    currentControlledBrowserFundingSelection(); // CLOSED before importing any financial singleton.
    return loaded ??= import('./controlled-browser-stock-funding');
}
export function unlockControlledStockFunding(review: string, password: string) {
    return owner().then(value => value.unlockControlledStockFunding(review, password));
}
export function prepareControlledStockFunding(review: string, assessment: string) {
    return owner().then(value => value.prepareControlledStockFunding(review, assessment));
}
export async function controlledStockFundingView() {
    if (!loaded) return Object.freeze({ schema: 1, phase: 'not-started', busy: false, cause: 'none', reports: [], settlementVerified: false });
    return (await loaded).controlledStockFundingView();
}
export async function closeControlledStockFunding() {
    if (loaded) await (await loaded).closeControlledStockFunding();
}
