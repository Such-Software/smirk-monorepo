// Private transport (v0.3.3 T2): the Tor controller the desktop shell
// installs on `globalThis.__smirk_private_transport__` at boot, in builds
// that carry the native plugin. `undefined` in the extension and in desktop
// builds without it; the Settings screen shows the Tor section only when it
// is present, so the extension build is unchanged.

/** What the user chose: the bundled Tor, or a Tor they already run. */
export type TorChoice = { mode: 'managed' } | { mode: 'adopt'; port: number };

export type TorStatusView =
  | { state: 'off' }
  | { state: 'starting'; fraction: number; blocked: string | null }
  | { state: 'ready'; adopted: boolean }
  | { state: 'failed'; reason: string };

export interface PrivateTransportController {
  status(): Promise<TorStatusView>;
  /** Ports of a Tor the user already runs (9050 tor, 9150 Tor Browser). */
  probeLocal(): Promise<number[]>;
  /** Turns Tor on for the wallet's backend traffic and remembers the choice. */
  enable(choice: TorChoice): Promise<TorStatusView>;
  /** Back to direct connections, and forgets the choice. */
  disable(): Promise<TorStatusView>;
  /** The remembered choice, if Tor is on. */
  choice(): Promise<TorChoice | null>;
}

export const privateTransport: PrivateTransportController | undefined = (
  globalThis as { __smirk_private_transport__?: PrivateTransportController }
).__smirk_private_transport__;
