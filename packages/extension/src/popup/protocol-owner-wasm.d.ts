/** Handwritten fixed optional artifact boundary, not generated bindings. */
declare module '@smirk/internal/protocol-owner-wasm' {
  export default function initialize(): Promise<unknown>;
  export class PlatformOwnedJournal {
    constructor(capability: object);
    initialize(): Promise<unknown>;
    observe(): Promise<unknown>;
    prepareOfferOnce?(capability:object):Promise<unknown>;
    answerConnectOnce?(wire:Uint8Array):Promise<unknown>;
    prepareLeaderOnce?(capability:object,bid:Uint8Array,splits:readonly Uint8Array[]):Promise<unknown>;
    observeLeaderPreparation?():Promise<unknown>;
    completeInitialLeader?(reference:object):void;
    materializeLeader?():Promise<unknown>;
    prepareLeaderRecovery?(frame:Uint8Array):Promise<unknown>;
    close(): Promise<unknown>;
    free(): void;
  }
}
