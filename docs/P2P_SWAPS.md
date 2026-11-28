# Peer-to-peer swap interaction design

> Status: draft · Updated 2026-10-17 · Applies to: Smirk extension and desktop clients

This document owns the proposed P2P interaction and recovery contract.
[Native settlement](SWAP_SETTLEMENT.md) owns the implementation sequence and
pair-specific qualification. The [protocol implementation](swap-core.md) provides disabled messaging, public
verification, transaction graph and persistence primitives. Public initial
settlement authoring is closed. Qualified historical recovery is selected
separately and must remain reachable from persisted saved-swap state. The
explicitly selected private desktop requester is a capped test cohort, not public
release authority. Compiled settlement WASM does not activate a role.
The initial design supports both taking and publishing offers. Browse offers
and My offers share the same settlement, progress and recovery contract.

## Compatibility and the default offer experience

The release target includes making and taking offers with unmodified BasicSwap
and eigenwallet peers. Record evidence separately for each protocol version,
network configuration, asset direction and role. A peer appearing in discovery,
receiving a bid, completing settlement and recovering after interruption are
four different observations. Each needs a named client on the other end.

Fresh entry should open **Browse** when the wallet can take in the selected
direction. An in-progress swap, an existing maker draft, or a recovery-only
installation takes precedence. **My offers** is one step away. For a new offer,
ask what the user pays, what they receive, and how long the offer lasts. Show
the runtime that will answer bids and the expiry before publishing. Keep
protocol and network controls in Advanced. Opening Browse alone does not scan
relays, reserve funds or start a trade.

| Peer | What qualifies default discovery |
| --- | --- |
| BasicSwap | A clean, unmodified client using the installation's default messaging network lists the exact offer on its active order book and returns a bid to Smirk. Also test Nostr-enabled peers directly. Current BasicSwap installations start with SMSG. An acknowledgement from a Nostr relay establishes publication on that relay. |
| eigenwallet | A stock GUI using ordinary rendezvous discovery finds Smirk without a manually pasted address. Its quote identifies the expected maker, network, price, usable amount range and refund policy. The maker answers through an address reachable by that taker. |

Use one reviewed inventory budget per wallet. Initially publish one offer on
one qualified protocol. Publishing overlapping offers on both protocols needs
shared reservations and a way to withdraw remaining capacity before another
fill can commit. Discovery services may relay announcements or coalesce wake-up
notifications until expiry. The wallet must independently authenticate a bid,
check the current offer and reserve its inventory before it can advance.
Keep spend keys, maker identity keys and settlement authority in the selected
wallet runtime. For a future linked desktop host, show **Desktop listening**
only after that host owns the offer and confirms its listener. Losing that
host pauses the offer locally. A separate monitoring arrangement is needed
once funds are locked.

### Standing offers on Desktop

Desktop is the planned host for standing offers on every integration that
supports an individual maker. A BasicSwap host would renew expiring advertisements;
an eigenwallet maker must stay reachable and answer quotes. Trocador and
THORChain remain quote-taking flows in Smirk. Extension-only, one-time offers
retain their own availability rules.

Use **One-time offer** by default. When someone chooses **Standing offer**,
show the host and the availability requirement before they approve:
“Keep Smirk Desktop running and your computer awake and online to receive bids.
You can close the browser once Desktop is listening.” Enable this option only
when the desktop runtime can own the offer independently of window focus.

Bind authorization to the protocol, pay and receive assets, rate or rate
limits, per-fill amount, total inventory and an explicit stop condition.
A fill consumes the authorized inventory across all enabled protocols.
Turning off a standing offer stops new fills while accepted swaps retain
their recovery and monitoring state.

If Desktop loses connectivity, sleeps or quits, reachability becomes unknown
to other devices. Old advertisements can remain visible until expiry. On
wake or restart, reconcile fills and pending requests, check the remaining
inventory and terms, then renew the listing or resume serving quotes.
Display **Desktop listening** only after registration or subscription and
a current host acknowledgement. The existing availability-only desktop link
does not satisfy this condition.

### Mobile watcher and in-app response

Mobile should work with a chosen watcher and the phone’s own wallet.
Desktop pairing is optional. Start with BasicSwap requests that can wait
for a human reply until their expiry. Show **Waiting for your review** when
a request is queued. On open or reconnect, fetch pending messages even when
push permission was declined. Authenticate the peer, check expiry, terms,
inventory and current chain evidence, and show the receive and pay amounts
before the user approves and signs on the phone.

The watcher retains the minimum routing data for the offer, coalesces
duplicate events, and expires the subscription with the offer. A push can
say **Swap request ready to review**. Keep addresses, amounts and peer
identifiers out of the notification. Direct signing and recovery keys stay
on the phone. A notification cannot meet an on-chain deadline. Enable a
funded mobile role only once its recovery path works through suspension
and missed alerts. An eigenwallet maker needs an immediate quote and setup
exchange; keep that listing unavailable when no capable host can respond.

The v0.3.3 internal mobile milestone is a test request that can be opened,
reviewed and answered on the phone. The decision and its expiry must survive
closing and reopening the app. Use synthetic amounts and a local response so
testers can explore both outcomes without putting money at risk. The first
device beta should replace that fixture with an authenticated request from a
test watcher and show whether the server acknowledged the response. Exercise
that round trip on a physical phone with alerts disabled, delayed and
duplicated before inviting external testers. Production signing, funded
recovery and public distribution remain later milestones.

For iOS, test foreground review first with notifications disabled, delayed
and duplicated. For App Review, supply a reproducible demo with test funds,
describe exactly who controls keys and executes each route, and identify the
territories and permissions for the swap features being submitted. The review
guidelines distinguish wallet storage and exchange functionality. They do
not explicitly resolve noncustodial peer-to-peer swap eligibility.
See [Apple’s background push guidance](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app)
and [App Review Guidelines, sections 3.1.5 and 4.5.4](https://developer.apple.com/app-store/review/guidelines/).

For BasicSwap, test both directions through an SMSG route, either native or
through a user-approved compatible bridge. For eigenwallet, prioritize a
reachable desktop maker. Later, an extension-only maker can use a reachable
transport service if it can relay inbound sessions to the wallet while the
wallet is online. A backend wake-up alone cannot answer a synchronous quote
or a setup exchange while the browser is closed.

See the upstream [BasicSwap message networks](https://basicswapdex.com/docs/user-guides/message-networks)
and [eigenwallet maker discovery](https://docs.eigenwallet.org/usage/market_maker_discovery).

## Chain-view dependency

Keys and signing remain in the wallet. Native swap safety also relies on the
selected backend's honest confirmation and unspent-state reports; current native
verification is not an independent consensus light client. The [settlement trust
model](SWAP_SETTLEMENT.md#chain-view-trust) defines this boundary. Wallet review
must identify the selected server and state this dependency before funding or
claim authorization. Relay acknowledgement alone never proves peer acceptance
or chain settlement.

## Entry and discovery

Present one **Peer-to-peer** choice inside Swap. Messaging transports belong in
connection settings and technical details. The existing separate native-swap
and Nostr-orderbook placeholders should become this single entry when the UI is
implemented. Remove their unqualified pair, release and Sybil-resistance claims.
Preserve provider-backed swap flows and their separate settlement models. Inside
Peer-to-peer, provide **Browse offers** and **My offers**, with active swaps
reachable from either view. Drafting an offer requires no relay connection.

Opening Swap must not initiate new relay connections. Offer discovery begins
with a deliberate action using configured, disclosed relays. Do not silently
fall back to other public relays. Explain that relays observe connection and
event metadata; public offers are not private discovery. Use dedicated swap
identities, independently of spending keys and the selected social identity.

The initial screen selects the assets and amount, then lists eligible offers.
Show only qualified combinations of protocol revision, pair, funding role,
network and platform. An authenticated advertisement does not prove reserved
inventory, maker availability or safe funding terms. Unknown, stale or
unreachable discovery must remain distinct from a reachable book with no offers.

| Offer field | Presentation |
| --- | --- |
| Amounts | Exact spend and receive amounts in native units; USD is an optional estimate |
| Fees | Identify network fees, fee assets and available fee bounds; unknown fees cannot appear as zero |
| Size | Indicate the accepted size; the current request constructor supports full advertised amounts only |
| Freshness | Show expiry and last observation without implying fresh maker consent |
| Availability | Distinguish an observed offer from an authenticated, responding peer |

Do not label a row executable or best-priced until its terms and fee basis are
comparable and currently validated. Offer selection reserves no funds. A changed
price, amount, fee ceiling or recovery policy requires a new review. A failed
P2P request must not silently select a provider-backed swap or another maker.

## Publishing and managing offers

**My offers** contains drafts, published offers, pending requests and closed
offers. **Create offer** selects the asset and amount to give, the asset and
amount to receive, and an expiry within the supported protocol bounds. Derive
the displayed price from integer amounts; an optional USD estimate never alters
the signed terms. The initial fill policy is one full-size fill per offer.
Partial fills and automatic replenishment require additional accounting and
protocol qualification before their controls become available.

Before **Publish offer**, show the exact terms, fee estimates, maximum local
inventory reservation, expiry, disclosed relays and availability requirements.
Publishing authorizes only the advertisement. It does not authorize spending,
automatic acceptance, wallet unlock extensions or unattended market making.
The initial maker flow requires explicit funding review for each accepted
request. A future unattended mode requires a separately reviewed, bounded
mandate covering amounts, fees, counterparties, deadlines and recovery authority.

Reserve inventory in the encrypted local engine before publication, including
fee headroom. This reservation is wallet bookkeeping, not an on-chain lock or
proof to a taker. Ordinary sends and other offers must consult it atomically.
A balance change or unavailable chain evidence stops new acceptance until the
reservation can be reconciled. Another copy of the wallet can still spend those
funds, so reserved inventory never replaces pre-funding verification.

| Maker state | Action and consequence |
| --- | --- |
| Draft | **Edit**, **Discard** or **Review offer**; no advertisement exists |
| Prepared; publication unconfirmed | **Retry publication** reuses persisted bytes; **Withdraw offer** closes local admission even if relay delivery is uncertain |
| Publication acknowledged by a relay | **Offer published** with expiry and connection status; delivery does not prove executable liquidity |
| New authenticated request | **Review request** or **Decline**; bind it to the local offer revision and reserve the fill before negotiation |
| Negotiating a fill | Prevent another request from consuming the same reservation; progress to the shared funding review |
| Full inventory allocated to a pending fill | **Reserved** closes competing admission; retain the separate swap's progress and recovery record |
| Full-size settlement confirmed | **Filled** with a link to the completed swap |
| Expired | Close new admission; **Create new offer** requires fresh terms and authorization |
| Withdrawal requested | Close new admission immediately and queue a signed revocation; show relay acknowledgement separately |

Only accept requests naming a locally active offer revision. An old relay copy
cannot recreate a withdrawn offer or funding authority. Offline expiry closes
admission when the engine resumes. Stopping discovery or hiding an asset must
not discard outstanding reservations or accepted requests.

Editing published terms creates a replacement offer with a new identifier after
closing the previous revision to new requests. It never mutates an accepted
swap's terms. Keep the old revision and withdrawal record durably; no relay
response proves that every copy was deleted. **Withdraw offer** affects unfilled
inventory only. Release a reservation only when no accepted request, funding
authorization, uncertain broadcast or funded swap still owns it. Requests
already in progress follow their own cancellation or recovery path.

Current Rust support can decode offer/revocation messages and prepare connection
requests/ACKs. It does not yet construct signed outgoing advertisements or
revocations, maintain inventory reservations or publish to relays. These are
explicit implementation requirements, alongside durable sessions and recovery.

## Review and authorization

```mermaid
flowchart TD
    M[Draft maker offer] --> N[Review and publish terms]
    N --> O[Review incoming request]
    O --> D[Negotiate and validate transactions]
    A[Choose pair and amount] --> B[Inspect offer]
    B --> C[Request peer connection]
    C --> D[Negotiate and validate transactions]
    D --> E[Persist recovery material]
    E --> F[Review amounts, fees and recovery]
    F --> G[Authorize funding]
    G --> H[Track settlement]
    H --> I[Completed]
    H --> J[Track and execute recovery]
```

A relay receipt means **Relayed**. An authenticated route ACK means **Peer
connected**. Neither accepts terms or authorizes funding. The client must
validate the complete protocol transaction graph and recovery material before
presenting an actionable funding review. Commercial offer direction does not
determine funding order; that is an explicit protocol role.

The review must show the following facts together, with technical identifiers
available in details:

- Exact assets, networks, amounts and destination ownership.
- Network fee estimates and authorized ceilings, including recovery fees.
- Funds that will become locked, settlement conditions and required monitoring.
- Each available failure path: original-asset refund, compensation in another
  asset, any cooperation requirement and the applicable response deadlines.
- Recovery backup readiness and the availability requirements of this platform.

Approval binds an immutable terms revision and transaction plan. Revalidate
expiry, peer state, chain observations and unlock authority at execution. A
stale screen, duplicate click or late ACK cannot create a second funding action.
Respect existing per-operation password settings. Lock revokes unapproved
signing authority; it does not reverse a transaction already broadcast.

## Progress and recovery

Every attempt has a persistent details page reachable from Swap and Home
activity. Inbox notifications link to that page; neither Inbox nor an open swap
wizard owns protocol state. Keep active and unresolved swaps visible when
users hide an asset, disable discovery or a capability is withdrawn.

| State and evidence | Primary action and copy |
| --- | --- |
| Request prepared or relayed; no funds committed | **Cancel request**; stopping locally does not promise remote deletion |
| Peer connected; transaction plan incomplete | **Preparing swap**; no funding action available |
| Validated terms and durable recovery material | **Review swap**, then explicit funding approval |
| Funding submission uncertain | **Checking transaction status**; reconcile the exact transaction before any replacement |
| Funding observed, insufficient confirmations | **Waiting for confirmations**; show actual confirmations and required threshold |
| Funds locked, settlement in progress | **View progress**; identify the next protocol action and deadline |
| Recovery not yet eligible | **Waiting for recovery**; show the chain condition and estimated time separately |
| Recovery eligible and validated | **Recover funds**, or show previously authorized recovery submission |
| Recovery broadcast | **Recovery submitted**; completion requires the protocol's confirmation evidence |
| Original asset recovered | **Refunded** with the received amount and fees |
| Alternate asset received under the failure path | **Compensation received** with its asset and amount |
| Terminal settlement verified | **Completed** with receipts from both sides |
| Chain or peer evidence unavailable | **Status needs checking**; retain known locked funds and block unsafe additional actions |

**Close view** changes navigation only. After funding, do not offer a generic
**Cancel swap** action or erase state through the provider wizard's cancellation
API. Claim/refund races require protocol validation; reaching a timeout alone
does not prove that recovery succeeded. If all available paths fail, preserve
the record and evidence for diagnosis without presenting a successful refund.

Distinguish offer/request expiry from on-chain recovery deadlines. Display
heights or other actual eligibility conditions alongside explicitly estimated
times. Notifications help users act but are not the recovery mechanism. Avoid
fixed completion-time promises or assurances that atomicity eliminates fees,
capital lockup or monitoring obligations.

## Durable state and platform availability

The settlement engine owns transitions; the UI renders typed snapshots and
submits commands carrying the expected revision. An encrypted transactional
store must commit session state, replay identifiers, exact outbound bytes and
consumed signing nonces before publication or signing responses. Persist validated
recovery material before funding. Storage failure blocks irreversible work.
Retries reuse the recorded message or transaction; they do not extend consent
or recreate multiparty nonces. Use one session writer with conflict detection
across tabs, windows and restarts.

The existing extension send journal intentionally allows receipt writes to fail
without blocking an ordinary send. It cannot be the P2P recovery authority.
An ordinary wallet seed does not reconstruct every swap transcript, presigned
transaction or route key. Define and test an encrypted recovery export and
restoration procedure before funding is available. Diagnostic exports exclude
private keys, secrets, plaintext transcripts and spendable recovery material.

Browser popup closure, extension worker suspension, browser exit and desktop
process exit are different availability events. Qualify monitoring and recovery
for each supported platform. Do not promise that users can close the browser or
remain offline until an implemented recovery arrangement proves that behavior.
A relay cannot recover funds merely by observing a deadline. Broadcasting a
presigned recovery transaction while locked requires explicit, bounded prior
authorization and durable material; it grants no general signing authority.
Restoration must prevent duplicate signing and concurrent use of old backups.

### User-selected recovery copies

The target experience is one optional **Choose backup folder** action plus a
manual export. Users can pick a local folder, removable storage, or a folder
managed by their sync provider. The wallet can then work offline and the
provider handles its own account credentials. On mobile, use the OS document
picker and keep the primary checkpoint in app-private storage. Folder access
and background runtime can expire. Resume pending copies when the wallet runs
again and request renewed access in response to a user action.

Copy each new recoverable revision after the local commit. Examples include
a completed refund transaction and the exact bytes prepared for broadcast.
Screen navigation, provider polling and additional confirmations only need a
new copy when they change the protocol's recovery information. A provider order
receipt can recover the user's tracking reference. It cannot substitute for a
BasicSwap or eigenswap recovery archive.

A verified local file earns **Saved to folder**. A sync client may still be
offline. A future direct provider integration can report **Uploaded** after a
remote acknowledgement. Show the last verified copy and make a failed write
retryable. Preserve the protocol's mandatory pre-funding backup check. Once
funded, a failed optional cloud copy must not strand time-sensitive recovery.

Before offering direct cloud upload, protect identifying headers as well as
the recovery payload and document the key needed on a replacement device.
The current eigenswap envelope authenticates a visible wallet fingerprint and
swap ID. A synced directory gives its provider access to file headers, sizes
and timing. Checking a file with the restored wallet proves it can be opened.
Resuming execution also requires current chain evidence and a single active
signer, particularly when the same backup reaches two devices.

## Integration boundaries

| Existing owner | Required integration |
| --- | --- |
| `packages/ui/src/components/SwapTab.tsx` | One P2P entry, Browse offers, My offers, request review, persistent progress and recovery views; keep provider deposit flows separate |
| `packages/extension/src/popup/routes/swap.tsx` | Typed commands to the persistent engine; do not keep settlement state only in component memory |
| `packages/core/src/payments/nostr-channel-io.ts` | Existing gift-wrap transport is a different protocol; introduce an explicit BasicSwap adapter |
| `crates/swap-core` | Validated terms, protocol transitions, immutable prepared messages and pair-specific recovery evidence |
| Platform runtime and encrypted store | Session ownership, outbox persistence, inventory reservations, restart reconciliation and qualified monitoring |

`PreparedEnvelope` proves only that offline message preparation succeeded. It
provides no durability, relay delivery, peer consent or funding authority.
`OfferBook` and route objects are currently in memory. No existing type should
be promoted to an executable quote or funded session by a UI cast.

## Qualification checklist

The [BasicSwap E2E qualification contract](../packages/e2e/README.md#basicswap-native-swaps-v032-qualification)
owns the source suite and required packaged-wallet release scenarios.

- [ ] Review the offer, funding and recovery screens at extension and desktop widths.
- [ ] Verify keyboard navigation, screen-reader status updates, balance masking and themes.
- [ ] Map every visible state and action to protocol evidence and a tested transition.
- [ ] Test cancelled requests, late ACKs, stale offers, changed terms and duplicate clicks.
- [ ] Test publication/revocation retries, replacement offers and restart after offline expiry.
- [ ] Test competing bids, concurrent sends, reservation release and withdrawal during negotiation or uncertain funding.
- [ ] Verify that publication never grants funding or unattended acceptance authority.
- [ ] Verify persistence failures, lost/duplicated messages, conflicting tabs and restored backups.
- [ ] Verify restart and suspension behavior with funds locked, including uncertain broadcasts.
- [ ] Complete both participant roles against the pinned peer implementation.
- [ ] Verify success, refund and compensation under fee pressure, reorganization and missed messages.
- [ ] Qualify each pair, protocol revision and platform before explicit activation.
- [ ] Retain recovery access when discovery or new-swap capability is disabled.

An unqualified pair remains disabled. Passing message compatibility tests alone
does not satisfy settlement or UI activation requirements.
