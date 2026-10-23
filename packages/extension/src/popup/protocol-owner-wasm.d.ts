/** Handwritten fixed optional artifact boundary, not generated bindings. */
declare module '@smirk/internal/protocol-owner-wasm' {
  export default function initialize(): Promise<unknown>;
  export class PlatformOwnedJournal {
    constructor(capability: object);
    initialize(): Promise<unknown>;
    observe(): Promise<unknown>;
    close(): Promise<unknown>;
    free(): void;
  }
}
