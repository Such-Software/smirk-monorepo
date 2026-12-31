# Changelog

> Status: stable · Updated 2026-12-30 · Applies to: Smirk client source

All notable user-facing changes to Smirk Wallet.

The format loosely follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This monorepo packages the Smirk Wallet browser extension (Chrome MV3
+ Firefox), the Tauri desktop shell, and the shared core /
UI / asset / swap libraries that power both. Version numbers refer to
the public wallet build.

Backend changes that don't affect wallet behavior land separately in
the public `smirk-backend-core` repo and aren't echoed here.

## [0.3.8] - Candidate

- Pay a Nostr handle or a signed post's author with an encrypted tip. Review the recipient, fee and total debit first.
- Home keeps its total when one coin has not been read and names the coin it leaves out. A coin the server is still scanning says Scanning.
- A claimed tip reports the amount that arrived after the network fee. Bitcoin and Litecoin tips wait for their own funding acknowledgement.
- Import checks the selected server's policy before asking for recovery words. A pending check is distinct from a failed one.
- Reopening an interrupted Monero or Wownero payment explains what can be released and skips history reads it does not need.
- An older Monero or Wownero payment no longer blocks new payments and tips. The wallet re-proved every saved payment before each send, and that proof stopped working once the server's node pruned the transaction.
- A Grin reply waiting in the Inbox to be finalized shows the amount of the payment instead of 0.
- A Monero or Wownero tip that fails before signing frees its funds and cancels its empty draft. Any payment that was never signed can be released from saved payments.

## [0.3.7]

- Review saved WOW and XMR payments from the tip form. You can release an eligible unsigned reservation before starting a new tip. Signed payments stay protected.
- Check the recipient, maximum fee and total debit before sending. Follow preparation and submission on screen. Home brings unfinished payments, tips and swaps together.
- On compatible servers, request a new BTC or LTC address or a new XMR or WOW subaddress. Find earlier addresses in Receive. Labels stay on the device and the recovery phrase cannot restore them.
- BasicSwap can use funds received at additional BTC and LTC addresses. Check the offer minimum and deadlines before trading. Desktop shows EigenSwap settlement progress and recovery steps.
- Desktop users can opt in to local status sharing for monitoring. Locking the wallet stops sharing. The status file grants no spending access.

## [0.3.6]

- In Desktop, review a BTC-to-XMR EigenSwap over Tor. Check the maker, total Bitcoin cost, deposit and refund deadlines before confirming. Reopen a saved swap to follow settlement or check an uncertain lock.
- Ethereum keeps the payment saved if the result or fee changes while you acknowledge it. Sending ETH, USDC, USDT or DAI requires a transfer-enabled server.

## [0.3.5]

- Reopen an interrupted Monero or Wownero payment and release an unsigned reservation after reselecting the same server. Signed payments stay protected.
- Home and Settings fit the browser popup across all 12 themes. Game Boy uses pixel lettering for headings and tabs. Monero has copper rings and Wownero has a pink and gold sunset.
- Choose a balance equivalent in another currency or turn it off. New wallets can use a 24-word recovery phrase. The default remains 12 words.
- Check Ethereum, USDC, USDT and DAI balances on a compatible server.

## [0.3.4]

- Request a fresh Bitcoin or Litecoin address, or a Monero or Wownero subaddress, on a server that supports it. Wallets using the same server can request addresses from separate devices.
- Import can check saved Monero and Wownero scan origins or use an explicit block height when the backend advertises restore planning and its policy permits the height.
- BasicSwap discovery and relay selection support all five stock Nostr relays.
- Feed shows available author names and groups replies into conversations. The relay picker lets you choose a listed relay or enter your own.
- Desktop users can look up an EigenSwap maker’s BTC/XMR quote over Tor. EigenSwap trading is not available yet.
- Wallet themes apply to the desktop shell.
- Desktop setup offers built-in Tor, a local Tor proxy, or a direct connection. Connections shows when the selected local proxy goes offline.
- On Windows and Linux, allow Chrome or Brave in Desktop Connections to check Desktop from the extension before creating or importing a wallet. The extension signs payments locally. A separate grant lets it check supported chains through Desktop Tor.

## [0.3.3]

- Smirk accepts stock BasicSwap offers with a smaller minimum bid and bids the full amount. The offer form shows the minimum for each coin before review.
- LTC/WOW and BTC/XMR BasicSwap swaps are both in beta. Start with a small amount and keep your recovery file. The wallet checks Bitcoin confirmations and allows more time for Monero decoy selection.
- Before bidding, review the amounts and which backend can watch the swap deposit. The wallet handles the peer handshake and bid preparation. After verifying the peer lock, it shows the deadline to fund.
- Open a pending Grin send from Activity to resume that exact exchange. A send still waiting for a reply can be cancelled. A signed send shows whether it is ready to submit or a previous submission needs checking.
- Saved swaps shows the recovery steps in order. The original Chrome wallet can reopen a supported v0.3.2 funded forward-follower file for LTC/WOW or BTC/XMR.
- Direct messages can reach external recipients. The wallet asks permission before trying public relays, limits each relay wait to seven seconds and reports which relays accepted delivery.

- Feed can follow a relay, an author on that relay, or a hashtag. Personal feeds are read-only. A community post goes to the selected backend's feed relay and stays in the composer if that relay declines it.
- Open a public Nostr room from Feed, choose its relay, and read or reply using your active Nostr identity. Room messages are public.
- A delayed direct-message acknowledgement preserves any new text or recipient entered while the previous message was sending.

- Opening Peer-to-peer prioritizes the active swap, an unfinished maker draft, or available offers for the selected pay coin. A new trade from the extension popup opens in a persistent wallet tab.
- Publishing a BasicSwap offer starts listening until the signed offer expires, up to 15 minutes at a time. For longer offers, My offers shows when to select Listen again. My offers shows the expiry and whether a relay acknowledged the offer and confirmed its subscription. Keep the wallet window open and focused to receive bids.
- Chromium extension users taking a BasicSwap offer can choose a recovery folder for the active swap. The wallet writes and verifies separate recovery files before deposit signing and before broadcast. Manual save and reopen remain available.
- Desktop Saved eigenswaps can check a backup before importing it. On macOS, a folder selected for the current wallet receives a verified copy of existing and newly restored checkpoints for this desktop session. Upload status belongs to the user's sync client.
- Home and Swap can return to the existing peer-to-peer swap window for the selected wallet and backend. The follower session retains the agreed amounts and continues approved steps when you navigate to another wallet screen. Keep the wallet window open. Protected steps wait for focus, verified recovery files, and any password your wallet requires.
- Multiple wallet views can share a Trocador or THORChain status check for the same order. A provider outage leaves the agreed amounts and last known status on screen. The wallet retries expired checks.
- Desktop private-transport builds route Trocador and THORChain requests over Tor when you select it. A failed private connection pauses those requests until the route recovers or you turn it off.
- Open the full wallet in its own browser tab from the extension popup or the browser’s extension settings.
- On macOS, a registered Chrome or Brave extension can check whether Smirk Desktop is available. A separate Desktop permission lets the extension check which chains the selected backend supports through desktop Tor. Changing backends requires a new grant.
- The BTC-to-XMR eigenswap taker reports saved trade terms and recovery stages in regtest. On reconnect it checks the saved maker and route before dialing. Desktop can restore an authenticated checkpoint for the unlocked wallet and show its saved stage and amounts. Starting or taking an eigenswap in the standalone browser extension is planned for a later release.

## [0.3.2] - beta

### Release status and swap safety

- The v0.3.2 desktop beta was published on GitHub and distributed through the desktop updater.
- Native peer-to-peer swaps (LTC/WOW and BTC/XMR, against a stock BasicSwap
  peer) are open in builds that carry the native product. Admission is derived
  from the compiled product and wallet digests, so nothing is re-pinned per
  build; amount, fee, address, timelock and key-proof checks still apply to every
  trade. Chrome and Firefox are both supported. A swap that ends without
  broadcasting its lock releases its reserved inputs.
- Public release builds clear inherited private cohort selection, refuse private
  authority at admission, and verify the staged product and artifact provenance.
- The native settlement implementation targets BasicSwap 0.19.2, protocol 8.
  Legacy 0.19.0 compatibility remains a separate immutable reference. Fundless
  message-codec tests do not establish settlement, refund or swipe readiness.
- Keep the recovery file as well as the wallet seed for an admitted test swap.
  A swap requires chain observation and recovery through its timelock window;
  closing or locking the wallet can prevent required actions. Do not assume a
  background recovery service is running.

### Changed

- Swap choices show configured, usable providers. Retired providers cannot start
  new swaps; saved records remain available for status. The native engine uses
  the Peer-to-peer label and keeps its independent source admission checks.
- The account selector and refresh/lock actions share a compact, responsive
  sidebar toolbar.


### Added

- Five coin themes: Bitcoin Copper, Litecoin Glacier, Monero Graphite,
  Wownero Bloom and Grin Mint, available in both extension and desktop settings.

- Admitted saved swaps show chain-relative recovery timing and optional local
  reminders. Reminder status reports stale snapshots, suspension, offline state,
  clock changes and delivery failures; fresh chain checks still govern recovery.

- Older-address reminders: dismiss a reminder or snooze it until tomorrow for
  each address. Findings remain in Settings with their Move action and a
  Restore reminder button, including balances too small to cover a network fee.

### Fixed

- Restore controls keep their full size in the popup, with one setup scroll area
  and readable warnings in light and dark themes.
- Peer-to-peer forms, saved records and consent screens use consistent themed
  cards, wrapped identifiers, visible focus and comfortable desktop widths.
  Bitcoin swaps show Bitcoin recovery timing labels.

- Retain older LTC and WOW payment records without counting safely released or
  freshly verified payments against the active payment limit. Signed history and
  spent-input exclusions remain authenticated and included in recovery backups.
- Saved WOW payments remain available for current inclusion checks after they
  move into history. An uncertain submission can retry its exact saved signed
  transaction after fresh authorization.
- Saved swaps remain reachable after reopening a popup or unlocking through the
  grace period, with guidance to open the persistent wallet for recovery.
- Bind desktop embedded-browser approval requests to the actual native document
  and its current navigation state.
- Grin sends retain encryption to the typed recipient address; an unverified
  server registration cannot substitute a different recipient identity.
- Canceling a sweep fee approval leaves the payment unsigned and allows another
  attempt without treating cancellation as a submitted or successful payment.
- Swap recovery verifies valid replacement peer signatures against the agreed
  transaction body while preserving strict local and adaptor-signature checks.

- Monero and Wownero sends and sweeps: replenish duplicate-heavy decoy samples
  within a bounded number of requests, keeping every ring full and unique.
  Large input selections no longer fail solely because the initial reserve
  is exhausted by duplicate decoys. A balance below its sweep fee now says why
  no funds can be moved.


- Desktop: keep the wallet lock control inside the sidebar when the identity
  and refresh controls fill its width, preventing overlap with swap status and
  other page content.

- Send on Bitcoin and Litecoin: when the network fee rate is slow or fails to
  load, Review and Compose retry a few times and then say why, with a Retry
  button, instead of leaving Send or Continue disabled with no explanation. A
  rate that arrives after that, such as the wallet's standard fallback rate
  when the fee service does not reply at all, is still shown and used.
  Background refreshes no longer restart the fee request while you review.
- Send on Monero and Wownero: Max no longer turns Continue off each time the
  wallet refreshes in the background. If the fee estimate Max needs does not
  arrive, Compose says why and offers Retry.
- Swaps: "Open Send → pre-filled" on a swap's deposit step could open Send
  empty, on its coin chooser, instead of on the deposit amount with the
  deposit address and swap instruction filled in. The wallet's saved screen
  state could revert a change it had just made when several were saved in
  quick succession; it no longer does.
- Swaps: the same tap, with Trocador or THORChain, fills in Send and opens it
  in a single step, so Send can no longer open without the deposit. It also no
  longer asks to replace a Send draft when Send only holds the receipt of a
  send that already went out.
- Swaps: answering Cancel to "Replace your Send draft?" after that tap keeps
  the swap on its deposit step. It used to move on to the status screen, which
  has no way back and no way to pay, so the quoted deposit could no longer be
  paid from the wallet.
- Inbox: pasting a GoblinPay pay link asks before replacing a Send draft, as
  the swap tap does, and opens Send in a single step. Neither ever replaces a
  Grin payment waiting for the recipient's reply, which could not be finalized
  afterwards; they say so instead.
- Wallet open in more than one window: a change made in one window, such as
  auto-lock, hiding balances or a Send recipient, is no longer undone by
  another. A balance refresh in the other window could save its older copy
  over the change a moment after it was made.
- Wallet open in more than one window: a change one window saves while
  another is saving several in a row is kept. A payment approved in a site's
  approval window could drop out of the wallet's list of sends in flight that
  way, and the next send could then pick coins that payment had already
  spent.

## [0.3.1] - 2026-10-09

Signed downloads and store availability are verified separately from this
source release.

### Added

- Transaction details: tap any history entry on any coin to see amount, fee,
  time, confirmations, transaction id and, for your own sends, the recipient.
  Monero and Wownero sends also keep their transaction key, shown on request.
  The record of your sends is stored encrypted on your device.
- Funds at older Smirk addresses: the wallet now checks the addresses earlier
  versions used and offers to move anything it finds to your current address
  in one step. Tips that only the old Smirk server knows about can be claimed
  from the wallet, including claims that were left unfinished.
- Tips to a Nostr identity: send a tip to an npub, a name@domain handle or a
  Smirk username. The claim key is delivered privately over Nostr and only the
  recipient's wallet can open it. One tip composer replaces the old screens,
  and each tip has a detail view with its status.
- Swaps through THORChain for Bitcoin and Litecoin, with the provider's fees
  and any Smirk swap fee shown before you confirm. Monero swaps through
  THORChain stay off until our server enables them.
- Swaps through NonLogs where the wallet server offers them, with an estimate
  built from the live order book and a warning when an amount would move the
  price.
- USD value at the top of each coin's page.
- Premium plans are named, and payment is detected automatically.
- Optional password confirmation for sends and signing in Security settings.
  Both settings default off; confirmation preserves the unlock deadline.
- Approximate USD values on Send amount and review when a price is available.

### Changed

- Signing in to a website takes one approval, and with "lock every time" one
  password for the whole sign-in.
- Opening the Swap tab contacts no swap provider until you choose one.
- The privacy policy and store listing name every third party the wallet can
  contact.

### Fixed

- Firefox and privacy-hardened Firefox builds such as LibreWolf: the popup
  opened in the wide layout and the top buttons could not be clicked.
- Wallets created before v0.3 can sign in again and keep their existing
  account, handle and tips.
- Recipient addresses with unusable public keys are refused before signing.
- Websites can no longer obtain a signature over messages the Smirk server
  treats as proof of account ownership, and tip claim keys cannot be read
  through a website's Nostr access.
- The build stamp on the About screen is accurate, and the WebAssembly build
  is reproducible.
- Desktop swap quotes use the bundled native HTTP transport.
- Reopening an unlocked wallet restores the scoped keys needed for BTC, LTC,
  Grin, Nostr and app encryption, preserving the selected grace period.
  Upgrading an old incomplete session requires one password unlock.
- Lock revokes other wallet windows and pending session transfers.
- Send from a coin screen opens at destination entry. Completed receipts and
  fee estimates from another coin are cleared before starting a new send.
- A failed wallet-history lookup stops registration instead of assigning a
  new scan birthday that could hide earlier deposits.
- Unsupported Nostr signing grants are refused, and a missing selected
  identity cannot silently fall back to the primary identity.
- Claiming an XMR or WOW tip reports the key image of each tip output the
  sweep spent, with a proof only the tip's key can make. A backend that checks
  it settles the tip on the real sweep, so a stranger's report of a
  transaction that merely sampled the tip output cannot mark it claimed.

## [0.3.0] - 2026-09-22

Adds a desktop wallet, Nostr identity and messaging, and a self-hostable
backend, alongside broad reliability work across all five chains.

### Added

- **Desktop wallet.** A Tauri 2.x shell for Windows, macOS and Linux, sharing
  the extension's code and carrying the embedded dapp browser. Mobile is
  deferred to v0.4.
- **Nostr identity.** A NIP-07 `window.nostr` provider, so Nostr-native sites
  can request your key and have events signed without a second extension.
  Identities live in a switchable vault, with a per-origin picker and a header
  switcher; payment-capable actions sit behind a short-lived session so a
  signing grant cannot move funds. Identities can be backed up and restored as
  an encrypted blob.
- **NIP-05 handles.** Claiming a Smirk handle can publish a `name@domain`
  record, and links your primary identity automatically.
- **Messaging.** Encrypted direct messages share the Inbox with tips. Grin
  payments can travel as NIP-59 gift-wrapped messages, so a slatepack exchange
  needs no shared server.
- **Federation.** The backend host is configurable; nothing assumes
  `api.smirk.cash`. You can pay a NIP-05 address, with the counterparty's key
  pinned on first use so a later swap is flagged rather than trusted.
- **Self-hostable components.** A standalone Grin light-wallet-server
  (`grin-lws`, MIT) and a non-custodial BTC/LTC invoicing service, so an
  operator can run the full stack without the main backend.
- **Wallet controls.** A lock button, and the option to open the wallet in a
  browser tab as well as its own window.

### Changed

- **Grin is fully non-custodial.** The backend holds no Grin balances, outputs
  or transaction records, and the custodial endpoints and server-side wallets
  table are gone. The wallet derives a view-only rewind credential from your
  seed; scanning runs against a `grin-lws` instance that can read your outputs
  but cannot spend them, and in-flight sends are tracked client-side. See
  `docs/grin.md`.
- **Grin wallets restore from the seed phrase alone.** Outputs use the standard
  deterministic rewind-nonce scheme, so a restored wallet rediscovers them from
  the chain rather than from server records, matching how the other chains
  already restore. Outputs from earlier builds remain spendable.
- **Tips are encrypted to a key of the sending coin.** Each asset uses its own
  encryption target rather than a shared Bitcoin key, so a recipient who does
  not use Bitcoin is no longer sent funds locked behind one.
- **Balances load instantly.** Home paints the last known balance immediately,
  refreshes in the background and on refocus, and shows a freshness indicator
  when updates stall or the server is unreachable.
- **Dapp payments take decimal amounts.** A site passes `"9"` or `"9.5"`; the
  wallet converts using the asset's decimals. A malformed amount is refused
  with a clear error.
- **Store listings and the privacy policy describe what actually happens**, and
  the stated retention windows are enforced rather than configured.

### Fixed

- **Transaction history is correct on every chain.** Monero and Wownero listed
  transactions that were not yours: the light-wallet server reports candidate
  spends, which include your outputs appearing as decoys in other people's
  transactions, and these were shown as your own sends. They are now verified
  against your spend key. A send with change is reported as a send rather than
  as an incoming transfer of its change. Bitcoin and Litecoin show real amounts
  instead of zero, are no longer listed once per address, and read newest-first.
  Grin history is per-wallet rather than per-device.
- **Send opens on the coin you selected**, and no longer replays the previous
  transaction's receipt. The receipt returns home on its own.
- **Monero and Wownero sends no longer fail intermittently.** Rings could be
  built with a repeated member, which the signer rejects.
- **Taproot addresses are accepted** for sending, swapping and refunds.
- **Websites can talk to the wallet.** The dapp bridge reported the wallet as
  locked shortly after a connection was approved.
- **Firefox can create and restore a wallet.**
- **Signing in returns you to your account** instead of creating a second,
  empty one after a keep-unlocked session.
- **Your Nostr identity stops broadcasting when you stop using it**, including
  after locking, switching backend and forgetting a wallet.
- **Burner identities never fall back to your main identity** silently.
- **The fee you see is the fee you sign.** A rate below the relay minimum was
  displayed as typed and raised at broadcast.
- **Cross-chain sends are blocked.** A Monero address could be used as a
  Wownero destination, and the reverse.
- **Malformed Grin slates are rejected** rather than crashing or desynchronising
  the parser.
- **Connected sites are visible and revocable**, and a site cannot spam
  approval windows.
- **Chat and Nostr work after a keep-unlocked session.**
- **Public tip keys are encrypted at rest.**

## [0.3.0-rc1] - 2026-06-04

First v0.3 release candidate. Ground-up rewrite of the wallet
extension around a shared monorepo (`packages/core`, `packages/ui`,
`packages/assets`, `packages/swap`, `packages/dapp-api`) so the
Tauri desktop build and Capacitor mobile shell can share the same
code path as the extension. The legacy `smirk-extension` v0.2.x
codebase (currently in the Chrome Web Store + AMO) stays operational
through v0.3.0 release, existing users can upgrade in place using
their 12-word seed.

### Added

- **Desktop wallet with embedded dapp browser**: Tauri 2.x build
  for macOS, Windows, and Linux that runs the same Preact wallet
  UI as the extension via a `chrome.*` shim. New "Browse" tab opens
  an in-app browser with per-tab `window.smirk` injection so dapps
  that integrate with Smirk work without leaving the wallet. Each
  browser tab is its own borderless `WebviewWindow` positioned over
  the wallet UI's frame slot and locked to wallet movement via a
  window-event hook. Capability scope on embedded webviews is
  intentionally narrow, `event:emit`/`listen`/`unlisten` only, so
  a malicious page can't reach plugin-store, plugin-shell, or any
  other Tauri surface. See `docs/EMBEDDED_BROWSER.md` for the
  architecture write-up including the `add_child` → `WebviewWindow`
  pivot motivated by a Linux/WebKitGTK layout quirk.
- **Trocador swap surface**: in-wallet crypto swaps via Trocador's
  CEX aggregator. Non-custodial: the wallet talks directly to
  `api.trocador.app` with an affiliate key bundled in the build, so
  Smirk never holds your funds and the deposit address comes from
  the provider, not us. Top-level Swap tab; quote → deposit →
  status wizard; full BTC / LTC / XMR routing. WOW and GRIN are
  off-route at Trocador today and surface a clear "no route" state.
- **Asset-detail screen**: tap any asset on Home for a per-coin
  drill-down with a 2-week sparkline, Send / Receive / Tip
  shortcuts, and a unified Activity feed.
- **Tipping receive surface**: Inbox tab lists claimable social
  tips with per-tip Claim affordance. New "+ Paste tip link" entry
  point lets you claim from a `smirk.cash/tip/...#...` URL pasted
  directly into the wallet. Home shows a banner when one or more
  tips are ready to claim.
- **Public-tip share affordance**: when you send a public tip,
  the share URL is hidden on the success screen until funding has
  confirmed enough to be claimable. Home shows a "🔗 N public tips
  ready to share" banner as soon as the URL is safe to distribute;
  tapping routes to Settings → Sent Tips with a Copy-link button.
- **dapp adapter**: `window.smirk` API for sites that want to
  let users sign in, sign messages, request payments, or claim
  tips with their Smirk wallet. End-to-end wired this release; see
  `packages/dapp-api/README.md` for the protocol.
- **Sent Tips screen** (Settings → Sent Tips), cross-asset list
  of every tip you've sent with inline Clawback for unclaimed tips
  and Discard for drafts. Locally-backed-up tips render a 🔐
  badge so you know recovery is available even if the backend
  loses the row.
- **`window.smirk` injection toggle** in Settings, opt out of
  per-site detection of "Smirk is installed" if you don't want
  websites to know you're using the wallet. Breaks dapp
  integrations on that browser profile.
- **Per-asset hidden-assets** in Settings. Hidden assets stop
  polling the backend until you re-enable them; the wallet still
  owns the keys. Auto-unhides on tip claim so swept funds don't
  vanish.
- **DMG / N64 / Win95 / WinXP / Amiga / iOS Classic themes**
  alongside the default dark. Settings → Theme.
- **Activity feed for in-flight outgoing transactions**: sends,
  tip-funding broadcasts, and swap deposits all appear as a
  "pending" row at the top of the per-asset Activity feed until
  the chain catches up. Swap-deposit rows tap back to the swap
  status page.
- **Asset balance display caps**: Home shows BTC at 8 decimals,
  LTC and XMR at 4, WOW and GRIN at 2 to keep the row tight.
  AssetDetail hover and copy still show full precision.

### Pre-release hardening

v0.3.0 is the first v0.3 release, so these aren't regressions
from a shipped build, they're issues found during the release-
candidate dogfood cycle and squashed before any binary went out
publicly. Called out individually because the security-conscious
audience that reads CHANGELOGs cares.

- **Clawback now performs an on-chain sweep** *(CRITICAL during
  RC; never shipped publicly)*. Earlier dogfood builds of
  v0.3.0's Clawback button marked the tip as "clawed back" on
  the backend but did nothing on-chain, funds would have stayed
  at the tip address. Now the wallet decrypts your locally-stored
  tip key, sweeps the tip address back into your wallet on-chain,
  and only then notifies the backend. Applies to all 5 chains
  (BTC, LTC, XMR, WOW, Grin). v0.2.x in the public stores already
  has the correct flow; this only affected internal RC builds.
- **Tip claim retry hardening**: `confirm tip sweep` and
  `attach funding` round-trips now retry 3× with exponential
  backoff (1s / 3s / 9s) so a transient network glitch on either
  side of a broadcast doesn't leave your wallet's view out of
  sync with the chain.
- **Cross-chain dapp claim WASM init**: the approval popup
  (the standalone window that opens when a website calls
  `window.smirk.claimPublicTip(...)`) now ensures the
  cryptography WASM module is loaded before dispatching. Pure-JS
  paths (BTC / LTC payments) were already fine; Grin / XMR / WOW
  claims via the dapp adapter now work on first dispatch.
- **Trocador status backstop**: if the swap provider's status
  webhook doesn't reach our backend, the wallet polls the
  provider directly. Status field reflects on-chain reality even
  when our infrastructure misses an update.
- **Tip Sent share link gated on funding confirmations**: for
  confirmation-gated chains (XMR / WOW / GRIN), the share URL is
  hidden on the Tip Sent screen until funding has buried enough
  to be claimable. Home shows a banner the moment it's safe to
  share, replacing the previous "we trust you to time this
  yourself" model.
- **Home balance loads incrementally**: BTC / LTC / Grin
  balances now appear as each chain responds rather than blocking
  on the slowest (typically Monero LWS catching up). Snapshot
  cache surfaces the last-known headline number instantly on
  popup reopen.
- **JSON-safe balance snapshot**: explicit `BigInt → string`
  serialization at the storage boundary side-steps a Brave-
  specific structured-clone behaviour that could throw "Cannot
  mix BigInt and other types" on a subsequent balance read.
- **GRIN voucher recovery validated end-to-end** during the RC
  cycle, restoring a lost-then-recovered orphan tip via the
  URL-paste public-claim path landed funds in the recipient
  wallet as expected.

### Backend (announced for transparency)

The `smirk-backend-core` backend received seven hardening passes alongside the
wallet work. None of them changes the wire format you interact
with, but for the security-conscious:

- Trocador-status backup poller (so missed provider webhooks
  don't strand swaps on the backend's view).
- Tip-draft GC: abandoned `draft` tips get garbage-collected
  after 24 hours so LWS view-key registrations don't leak
  forever.
- Webhook token comparison now constant-time *and* padded
  against the length oracle (`subtle::ConstantTimeEq` was already
  there; this hardens the dispatch path around it).
- Confirmation-checker SQL has a regression test guarding the
  `pending` vs `pending_confirmation` status filter.
- Clawback race-fix: backend now accepts clawback from the
  `claiming` state too (was strictly `pending`) so a concurrent
  claim attempt by a recipient doesn't make the sender's
  Clawback button fail spuriously after the on-chain sweep
  already succeeded.
- Grin slatepack broadcast emits a log when no slatepack row
  matched the UPDATE, defensive against future DB inconsistency.
- Grin balance query filters out orphan unconfirmed outputs
  whose parent transaction never confirmed (a pre-v0.3 client
  pre-record artefact).

### Compatibility

- **Browser extension v0.2.x in-place upgrade**: installing the
  v0.3.0 build on top of an existing v0.2.x install keeps your
  wallet intact. Your 12-word seed continues to derive the same
  addresses; balances, sent-tips history, and your linked social
  accounts all come back. **Back up your seed before upgrading**
  if you don't already have a paper copy.
- **Backend v0.3 endpoints are additive over v0.2.x**: v0.2.x
  clients continue to work against the new backend during the
  upgrade rollout. There is no flag-day cutover.
- **Pre-v0.3 BIP44 key derivation** continues to work for users
  who imported their wallet in 2026-04 or later, when derivation
  moved to BIP84. If you imported earlier and see a public-key
  mismatch on upgrade, check `docs/MIGRATION.md` (backend, internal)
  for the audit context.

### Known issues

- The Tauri desktop shell is not yet shipped, extension is the
  only first-class surface in 0.3.0. Capacitor mobile is also
  deferred to a v0.3.x point release.
- Onboarding does not yet split between Quick (defaults) and
  Advanced (per-asset RPC override) flows; private-LWS mode
  toggle deferred to v0.3.x.
- Public-tip claims via the Inbox row (as opposed to URL paste)
  fail for tips that the dapp adapter previously attempted,
  the Inbox path doesn't have access to the URL fragment.
  Workaround: re-paste the tip URL via "+ Paste tip link"
  instead. Stale rows older than 2 minutes are hidden so this
  surface stays actionable for new claims.

### Migrating from v0.2.x

Most users won't need to do anything special. The extension auto-
upgrades the wallet's PBKDF2 KDF iterations from 100k → 600k on
first unlock; this happens silently. Your seed, addresses, and
linked socials carry over.

If you were on an early-2026 alpha (XMR/WOW v1 or v2 derivation),
you've likely already migrated via the legacy
`/auth/migrate-keys` flow in v0.2.x. v0.3 does not include the
in-wallet migration UI, see `docs/MIGRATION.md` in the backend
repo for the small-population recovery path.

Privacy posture is unchanged: optional LWS for XMR/WOW (Smirk-
operated default; private-LWS toggle landing in v0.3.x),
Smirk-published Electrum proxy for BTC/LTC, Smirk-operated Grin
node. Trocador swaps are off by default, only activated when
you tap into the Swap tab.

[Unreleased]: https://github.com/Such-Software/smirk-monorepo/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/Such-Software/smirk-monorepo/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/Such-Software/smirk-monorepo/releases/tag/v0.3.0

## Maintenance checklist

- [ ] Behavior and commands match the current source.
- [ ] Verification and failure conditions are described.
- [ ] Planned work is distinguished from available features.
- [ ] No private operational evidence or credential values are included.
