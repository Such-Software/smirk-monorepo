import { invoke } from '@tauri-apps/api/core';

const PRIVATE_CSP =
  "connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost; frame-src 'none'; form-action 'none'; object-src 'none'; media-src 'self'";

export interface DesktopEgress {
  enter(): Promise<void>;
  restartRequired(): boolean;
  restartDirect(): Promise<void>;
  restartPrivate?(): Promise<void>;
}

/**
 * Additional policy for a document that starts in Direct and enters Tor.
 * The native process has a matching startup CSP when a Tor choice was saved.
 */
export function createDesktopEgress(
  document: Document,
  call: (command: string) => Promise<unknown> = invoke,
): DesktopEgress {
  let fenced = false;
  let retiring: Promise<void> | undefined;
  return {
    enter() {
      if (!fenced) {
        const policy = document.createElement('meta');
        policy.httpEquiv = 'Content-Security-Policy';
        policy.content = PRIVATE_CSP;
        document.head.prepend(policy);
        fenced = true;
      }
      retiring ??= call('smirk_wallet_enter_private_egress').then(() => undefined).catch(error => {
        retiring = undefined;
        throw error;
      });
      return retiring;
    },
    restartRequired: () => fenced,
    async restartDirect() {
      if (fenced) await call('smirk_wallet_restart_direct');
    },
    async restartPrivate() {
      if (!fenced) throw new Error('Close direct connections before restarting into Tor.');
      await call('smirk_wallet_restart_private');
    },
  };
}
