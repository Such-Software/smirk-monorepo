/** Source-owned public bindings. No caller flag, environment or receipt enables this. */
export interface ControlledBrowserFundingSelection {
    readonly policySha256: string;
    readonly inputAssessmentSha256: string;
    readonly backendReceiptSha256: string;
    readonly receiveTargetsReceiptSha256: string;
    readonly retainedProfileIdentitySha256: string;
    readonly originalExtensionDirectorySha256: string;
    readonly extensionId: string;
    readonly walletWasmSha256: string;
}
export const controlledBrowserFundingSelection: Readonly<ControlledBrowserFundingSelection> | null = null;
export function currentControlledBrowserFundingSelection(): Readonly<ControlledBrowserFundingSelection> {
    const selected = controlledBrowserFundingSelection;
    if (!selected) throw new Error('controlled_browser_funding_source_closed');
    if (!Object.isFrozen(selected) || !/^[a-p]{32}$/.test(selected.extensionId)
        || Object.entries(selected).some(([key, value]) => key !== 'extensionId' && (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value) || !/[1-9a-f]/.test(value))))
        throw new Error('controlled_browser_funding_selection_invalid');
    return selected;
}
