/** Handwritten fixed optional artifact boundary, not generated bindings. */
declare module '@smirk/internal/protocol-owner-wasm' {
  export default function initialize(): Promise<unknown>;
  export class PlatformOwnedFollower {
    constructor(capability:object);
    static inspectOffer(wire:Uint8Array):string;
    static createInitialActive(capability:object):PlatformOwnedFollower;
    observe():string;
    prepareConnectOnce(capability:object):Promise<string>;
    inspectAck(wire:Uint8Array):string;
    acceptAckOnce(capability:object,wire:Uint8Array):Promise<string>;
    materializeBid(capability:object):Promise<string>;
    inspectLeaderMessage(wire:Uint8Array):string;
    inspectAcceptCandidate(accept:Uint8Array,splits:readonly Uint8Array[]):string;
    prepareRefundOnce(capability:object,accept:Uint8Array,splits:readonly Uint8Array[]):Promise<string>;
    retainLockSpend(capability:object,wire:Uint8Array):Promise<string>;
    ltcLockEvidenceRequest():string;
    retainLtcLockEvidenceOnce(capability:object,raw:string):Promise<string>;
    recoveryPreparation(policyJson:string):string;
    recoveryLtcRequest():string;
    recoveryWatchRequest(policyJson:string):Promise<string>;
    issueRecovery(capability:object,policyJson:string,ackJson:string,rawLtc:string):Promise<PlatformFollowerRecoveryIssued>;
    close():Promise<void>;
    free():void;
  }
  export class PlatformFollowerFundingOrigin {
    consumeWithActor(actor:PlatformOwnedFollower,parent:unknown):string;
    free():void;
  }
  export function consumeFollowerFundingOrigin(origin:unknown,actor:unknown,parent:unknown):string;
  export function retireFollowerFundingOrigin(origin:unknown):void;
  export function assertNativeFollowerOriginal(actor:unknown):void;
  export function assertNativeFollowerIssued(issued:unknown):void;
  export function assertNativeFollowerRecovery(recovery:unknown):void;
  export class PlatformFollowerRecoveryIssued {
    locator():string;
    create(host:object):Promise<PlatformFollowerRecovery>;
    free():void;
  }
  export class PlatformFollowerRecovery {
    static restore(capability:unknown):Promise<PlatformFollowerRecovery>;
    previewAction(action:string,frame?:Uint8Array):string;
    ltcRequest():string;
    observeClaimCredit(raw:string):string;
    observeDeposit(capability:unknown):Promise<string>;
    prepareClaim(capability:unknown,frame:Uint8Array):Promise<string>;
    prepareSwipe(capability:unknown):Promise<string>;
    prepareSweep(capability:unknown):Promise<string>;
    signSweep(capability:unknown):Promise<string>;
    dispatchPreparedRecovery(capability:unknown,kind:string):Promise<string>;
    metadata():string;
    archive():Readonly<{schema:1;locatorJson:string;checkpoint:Uint8Array;metadataJson:string}>;
    authenticateArchive(locatorJson:string,checkpoint:Uint8Array):Promise<string>;
    fundingLtcRequest():string;
    recheckFunding(raw:string):Promise<string>;
    fundingCurrent():void;
    fundingMetadata():string;
    reserveOnce(reservationJson:string):Promise<string>;
    signedDepositOnce(depositJson:string):Promise<string>;
    close():Promise<void>;
    free():void;
  }
  export class PlatformOwnedJournal {
    constructor(capability: object);
    initialize(): Promise<unknown>;
    observe(): Promise<unknown>;
    prepareOfferOnce?(capability:object):Promise<unknown>;
    answerConnectOnce?(wire:Uint8Array):Promise<unknown>;
    inspectConnect?(wire:Uint8Array):string;
    inspectFollowerCandidate?(bid:Uint8Array,splits:readonly Uint8Array[]):string;
    inspectFollowerMessage?(frame:Uint8Array):string;
    inspectLeaderRecovery?(wire:Uint8Array):string;
    prepareLeaderOnce?(capability:object,bid:Uint8Array,splits:readonly Uint8Array[]):Promise<unknown>;
    observeLeaderPreparation?():Promise<unknown>;
    completeInitialLeader?(reference:object):void;
    materializeLeader?():Promise<unknown>;
    prepareLeaderRecovery?(frame:Uint8Array):Promise<unknown>;
    recoveryCatalogSupported?():boolean;
    previewFundedLeader?(policyJson:string):string;
    prepareFundedLeader?(capability:object):Promise<PlatformLeaderSettlement>;
    close(): Promise<unknown>;
    free(): void;
  }
  export class PlatformLeaderSettlement {
    static open(capability:object):Promise<PlatformLeaderSettlement>;
    assertFundingWindow():string;
    previewExactFundingRetry():string;
    metadata():string;
    ltcEvidenceRequest():string;
    retainedWowSweep():string;
    previewAction(action:string,input32?:string):string;
    takeFundingBinding():object;
    registerWowWatch(capability:object):Promise<string>;
    admitObservedWowDeposit(capability:object,transaction:string):Promise<string>;
    publishCachedMsg4(capability:object,retry?:boolean):Promise<string>;
    releaseCachedMsg5(capability:object,retry?:boolean):Promise<string>;
    observeClaimAndPrepareWowSweep(capability:object):Promise<string>;
    dispatchPreparedRecovery(capability:object,kind:string,retry?:boolean):Promise<string>;
    close():Promise<unknown>;
    free():void;
  }
  export class PlatformHistoricalPrepared {
    static open(capability:object):Promise<PlatformHistoricalPrepared>;
    metadata():string;
    close():Promise<unknown>;
    free():void;
  }
}
