# Outbound streams to swap counterparties

> Status on the v0.3.4 branch · Updated 2026-11-29 · Applies to Smirk desktop and extension clients

This document owns one thing: how wallet code obtains a byte stream to a swap
counterparty that only listens on TCP or a Tor onion service. Its first
consumer is [eigenwallet interoperability](EIGENSWAP.md).

It does not own how a wallet reaches its backend. That belongs to the Smirk
Deck linking design (`smirk-deck`, `docs/architecture/linking.md`), which
already decides the routes (LAN, Tor onion, own domain, own overlay, Nostr
address updates, then Reticulum and I2P), the rule of one canonical API URL
with the route changed below `fetch`, the connection card, and the order of
Tor routes for the extension. This document builds on those decisions and
reuses their work items; it does not restate them.

## Extension wallet setup

**Create separate wallet** generates new keys in the extension. **Import recovery phrase** restores an existing wallet into the extension. Either choice lets the extension sign locally. Importing a desktop wallet gives both installations spending authority.

**Link to Smirk Desktop** keeps the wallet keys in Desktop. In Desktop, open **Connections** and choose **Enable pairing**. In the extension, choose **Link to Smirk Desktop**. Compare the codes and approve the link in Desktop.

- Bitcoin payments open in Desktop for fee review and signing. Sharing the primary receive address requires Desktop approval.
- Opening Swaps returns to an active Desktop swap when available. New trades and recovery use the normal Desktop screens.
- A paired website can request a Bitcoin sign-in challenge or a Nostr public key. Desktop can also approve individual Nostr text notes (kind 1) and reactions (kind 7). Approval applies to the requesting site and action.

Select **Require Desktop Tor** when pairing to pause linked wallet actions whenever Desktop's Tor route is unavailable. Desktop saves this preference with its pairing grant and checks the route again after approval. An existing link can change the setting under **Network**, with confirmation in Desktop. Payments and swaps that the user continues in Desktop follow Desktop’s network setting.

A linked browser can read market prices and public relay notes under **Read through Desktop Tor**. Desktop uses its selected backend for prices and relay discovery, then reads signed kind-1 notes over a native Tor WebSocket. These reads require an unlocked, paired Desktop wallet with Tor connected. The extension blocks direct wallet HTTP requests and relay sockets while linked. Websites opened in ordinary browser tabs use the browser's normal connection.

The optional **Chrome and Brave diagnostics** in Connections let those browsers check whether Desktop is running. Pairing works with diagnostics off.

## Current reach

Desktop private-transport builds can send Trocador and THORChain HTTP reads
through Tor. Smirk Desktop can register the Chrome Web Store extension in
Chrome or Brave on macOS, Windows, and Linux. Status sharing lasts for the
desktop session. A separate grant lets the extension check chain capabilities
on the selected backend through desktop Tor. These controls are independent of wallet pairing. Swap execution and signing stay in the wallet that
started the trade.

Extension-only swaps remain a supported product path. For an eigenswap maker reachable only through Tor, the proposed backend stream can run on Smirk’s backend or a compatible backend the user selects. The gateway can observe the client address, requested peer and connection timing. The wallet must authenticate the maker end to end. Production gateway service and browser protocol interoperability still need verification.

## Why a second seam is needed

The linking design adds a request-level transport hook to the API client
(its item W4): method, path, headers and body go to the backend over a chosen
route. A swap with an eigenwallet maker is not a request to our backend. It
is a long-lived libp2p session with a third party, so it needs a lower seam:
an ordered, reliable byte stream to a host and port.

Other networks do not change this. Makers listen on TCP and onion services
only, so Reticulum or I2P can carry the wallet-to-backend hop, or a link
between a user's own devices, but the last hop to a maker is Tor or clearnet.

## The dial interface

```ts
// Sketch only. Names are not final.
type DialTarget = { host: string; port: number };   // DNS name, IP, or .onion

type Requirement =
  | 'hide-address-from-peer'     // the peer must not learn the user's address
  | 'hide-peer-from-operator';   // no server may learn the destination

interface ByteStream {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): Promise<void>;
}

interface StreamProvider {
  id: string;
  disclosure(): Disclosure;                 // who learns what, shown to the user
  satisfies(requirements: Requirement[]): boolean;
  status(): Promise<'ready' | 'needs-consent' | 'unavailable'>;
  dial(target: DialTarget, signal: AbortSignal): Promise<ByteStream>;
}
```

Protocol code names requirements, never a provider. Rules:

- **Fail closed.** If the selected provider cannot dial, the dial fails. There
  is no silent fallback to a provider that discloses more.
- **Consent on first use** for anything that starts a daemon or contacts a new
  operator.
- **Sticky per swap.** A swap keeps the provider it started with.
- **Untrusted targets.** Addresses learned from rendezvous points or peers are
  filtered before dialing: no loopback, private or link-local ranges, and
  bounded counts per peer. The upstream taker does not do this.

## Providers, in build order

| # | Provider | Surface | Built on | Operator learns | Peer learns |
| --- | --- | --- | --- | --- | --- |
| 1 | `desktop-tor` | Desktop | The connector crate planned in the linking design (W7: loopback SOCKS5 over an embedded Tor client) | Nothing | A Tor circuit |
| 2 | `desktop-bridge` | Extension with the desktop app running | The native-messaging host planned in the linking design (W8) | Nothing | A Tor circuit |
| 3 | `backend-stream` | Extension alone | A stream gateway in the backend, dialing out over Tor | User address and the destination peer | A Tor circuit |
| 4 | `tor-wasm` | Extension alone | The Tor-in-WebAssembly spike in the linking design (W15) | A relay gateway learns the user address and that Tor is in use | A Tor circuit |

1 and 2 are the critical path. 3 and 4 are additive and sit behind the same
interface.

Notes:

- **`desktop-tor`.** A native libp2p stack dials through the connector's
  SOCKS5 port. `crates/smirk-connector` (its own Cargo workspace, branch
  `feat/smirk-connector-20261117`) is that connector:
  - arti-client 0.48.0, pinned exactly, with rustls, bundled SQLite, the
    onion-service client and vanguards;
  - a random loopback SOCKS5 port, where credentials name isolation groups,
    so `eigenswap-net`'s per-swap credentials get separate circuits;
  - no local name resolution, no local addresses through Tor, and no
    clearnet dialer;
  - `socks::probe` checks a Tor the user already runs before the app adopts
    it. The connector is the same component the linking design uses to
  reach a Deck's onion address, so there is one Tor client per desktop app.
- **`desktop-bridge`.** Browser native messaging reaches only the installed
  extension, which a loopback socket does not. The linking design notes that
  `nativeMessaging` must be an optional permission and that host-to-extension
  messages are capped at 1 MB, so streams are chunked.
- **`backend-stream`.** Default closed. Targets are eigenwallet peer IDs that
  the backend resolves from its own rendezvous view, so the gateway is not an
  open proxy. The libp2p session inside the stream is authenticated end to end
  by the maker's identity; the backend relays ciphertext.
- **`tor-wasm`.** The linking design recommends private bridges run by the
  operator behind a WebSocket front end, and against using the public
  Snowflake bridge directly. A published port of the Tor client to
  WebAssembly now ships its own relay gateway with onion-service support;
  whether its WebRTC link works from an extension origin is untested.

## Proposed connected mode

A desktop app that stays on can do more than carry streams.

- **Watcher.** It holds the swap, watches the timelocks and publishes a cancel
  or refund while the browser is closed. This is the main defense against the
  punish path in [EIGENSWAP](EIGENSWAP.md).
- **Keyless extension.** An extension set up in connected mode holds no keys.
  It injects the dapp API and forwards requests over native messaging; the
  desktop app shows the approval and signs. Approvals must happen in the
  desktop window, or a compromised extension could still spend.

The first version is a connector only: dapp bridge plus a status popup. A full
remote popup is a later step.

## Relation to the gateway and browser projects

The Adaptive Multi-Protocol Gateway defines a signed service manifest
(`amp.service-manifest.v1`) that binds one service identity to its endpoints
per network, and a route manifest that tiers what each network may carry. The
Deck connection card solves the same problem for a personal backend. If the
default public backend is later published on several networks, the service
manifest is the candidate format, and the two should converge on one signed
endpoint list. That decision belongs to the linking design.

The Adaptive Multi-Protocol Browser's transport rules (adopt a healthy local
daemon before managing one, consent before setup, fail closed, never stop a
daemon the app did not start) apply to the desktop app unchanged.

## Open questions

- Whether the connector exposes SOCKS5 only or also an in-process stream API
  to the swap engine.
- Stream chunking and backpressure over native messaging.
- Whether the watcher role needs spend keys or only pre-signed transactions
  when the extension holds the keys.

## Documentation checklist

- [x] Each changed behavior has one owner and an implementation reference.
- [ ] Build, verification and failure paths are documented.
- [x] Implemented, planned and deployed status remain distinct.
- [ ] Generated references come from their source definitions.
- [x] Private evidence and all credential values are absent.
