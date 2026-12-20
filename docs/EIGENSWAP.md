# Eigenwallet XMR/BTC swap interoperability

> Status: private-chain Desktop maker and taker settlement · Updated 2026-12-13 · Applies to: Smirk desktop and extension clients

This document covers taking XMR/BTC offers from eigenwallet makers and making
Smirk discoverable to eigenwallet takers on the same network. The behavioral specification
lives in [`eigenswap/spec/`](eigenswap/spec/README.md).
[Outbound streams](TRANSPORTS.md) owns how the wallet reaches a maker.
[Peer-to-peer swaps](P2P_SWAPS.md) owns the shared interaction and recovery
contract. The private-chain Desktop build runs both roles against the reference
5.0.4 peer. Mainnet settlement and offline deadline monitoring remain unverified.

## Decisions

- **Independent implementation.** Eigenwallet core is GPL-3.0 and this
  repository is MIT. We do not link or copy its code. We extract a behavioral
  specification from it, implement from the specification alone, then compare
  the two for mismatches and for weaknesses on either side.
- **Taker and maker roles.** The Smirk taker pays BTC and receives XMR. The
  maker pays XMR and receives BTC. A private Desktop maker opens a single
  fixed-amount offer, reserves its local wallet inventory during setup, and
  resumes from the encrypted order record after operator confirmation.
- **Desktop first.** Swaps, the Tor client and the timelock watcher live in
  the desktop app. The extension reaches them in connected mode. An
  extension-only mode through a backend stream gateway is a later, additive
  step with a stated privacy cost.
- **Primitives are reused, not rewritten.** Adaptor signatures and the
  cross-curve proof come from `ecdsa_fun` and `sigma_fun` (0BSD), at the
  versions upstream pins (0.10.0 and 0.7.0), because the encodings must match
  byte for byte.
- **Rust libp2p for networking.** Maker registrations at rendezvous points are
  signed in the layout Rust libp2p uses, which differs from the published
  libp2p specification. A different libp2p implementation would discover
  nothing.

## The protocol at release 5.0.4

Read from upstream source at release 5.0.4 (2026-11-16). Details and
exact encodings are in the specification.

- **Bitcoin locks first.** The taker funds a two-key output; the maker then
  locks XMR to an address whose spend key is split between the parties.
- **Timeline on mainnet.**

  | Event | Blocks after the lock confirms | Approximate time |
  | --- | --- | --- |
  | Maker stops redeeming | 18 | 3 hours |
  | Taker can cancel | 30 | 5 hours |
  | Maker can punish | 174 | 29 hours |

  Monero finality is taken at 10 confirmations, Bitcoin at 1.
- **Punish is total loss for the taker.** A taker absent from the cancel point
  through the punish point loses the BTC. Recovering the XMR afterwards
  depends on the maker cooperating.
- **Transaction family.** Lock, redeem, cancel, punish, full refund, partial
  refund, early refund, and an anti-spam deposit family (withhold, mercy,
  reclaim). A maker may require a deposit of up to 20% of the amount, which it
  can withhold on any refund.
- **Fees are fixed at setup.** Cancel and refund are version 3 transactions
  with no fee bumping implemented upstream. A sharp fee rise during a swap is
  a real risk to the refund path.
- **Not recoverable from the seed alone.** Part of the per-swap key material
  is random, and the maker's keys and signatures exist only in local state.
  Keep the original wallet profile and the latest encrypted execution backup.
- **Optional features.** Hermes (delivering the encrypted signature through a
  Monero transaction) and Apollo (an encrypted on-chain backup) are optional
  for a taker. A taker that implements neither still completes swaps.

## Network surface

- libp2p over TCP with Noise and Yamux; at most five streams per connection.
- Discovery through rendezvous points; makers listen on TCP and usually on an
  onion service.
- No version handshake. Compatibility is carried by protocol identifiers:
  `/comit/xmr/btc/bid-quote/2.0.0` for quotes and
  `/comit/xmr/btc/swap_setup/5.0.0` for setup.
- A browser cannot open TCP at all, which is why the desktop app carries the
  first implementation.

## Upstream moves quickly

The copy this work started from was release 3.7.0 (March 2026). By 5.0.4
there had been two breaking protocol releases (4.0.0 and 5.0.1) and security
fixes in 4.6.6 and 4.13.0, the second of which changed the cross-curve proof
so that older and newer peers reject each other. Interoperating means
tracking upstream releases: each new release is diffed against the
specification before our taker is allowed to talk to makers running it.

## Where our taker is deliberately stricter

The specification marks these as safety clauses. None changes what a maker
observes on the wire.

- Signatures from the maker are normalized or rejected if not low-S.
- Desktop uses one selected wallet backend for Bitcoin headers, transactions,
  heights and Monero data. It checks the network and Bitcoin Merkle inclusion
  against the supplied headers. It does not independently establish the best
  chain or corroborate these observations with a second server.
- Rendezvous and peer-supplied addresses are filtered before dialing.
- The network identity is independent of the wallet seed.
- Authenticated quotes bind the peer and offered terms. Desktop does not
  verify a reserve proof or establish current spendable liquidity.
- A redeem is watched for after a refund is published.

## What Smirk already has

- Monero transaction construction, signing and joint-address sweep in Rust
  (`crates/smirk-wasm`, vendored `monero-oxide`), exercised so far for
  Wownero.
- Bitcoin transaction building (`crates/btc-ext`).
- Durable swap storage, leases, the recovery file and consent dialogs.

## Desktop BTC to XMR swaps

The trading flow is experimental. Our end-to-end settlement tests use the
separate private-chain build described below. The offline video demonstrates
the Desktop interface with simulated responses.

Enable Tor in Desktop Settings. Open **Peer-to-peer swaps → Browse** and
choose BTC to pay and XMR to receive. Expand **EigenSwap**, enter the maker
multiaddress and peer ID, then select **Check quote over Tor**. This checks
the peer, price, limits and deposit. There is no direct network fallback.

Prepare for recovery before trading. On macOS, open **Saved swaps → Saved
EigenSwaps → Backup folder** and choose a private folder for this Desktop
session. Check for copy warnings. Linux and Windows have no external folder
writer. Preserve the original wallet profile. A seed alone cannot restore an
in-flight swap. On macOS, keep the latest encrypted execution file separately.

With an unlocked wallet and a supported connection, enter the BTC amount
in BTC and the lock fee in whole satoshis, then choose **Review swap**.
Desktop checks the minimum for the amount, then the negotiated rate and
the actual transaction size. Review can disclose selected inputs and ownership
proofs to the maker before lock confirmation. A refusal leaves your fee
unchanged. Verify the network, maker, amounts, each path fee, deposit and
refund deadlines. **Confirm lock** requests the wallet password when the
send or signing preference requires it. The XMR sweep fee reduces the payout.

A maker quote expires in three minutes. If review expires before signing,
request a new quote. This deadline applies to setup only. A funded order
follows Bitcoin block heights. Check the return height, since blocks can
arrive faster than the estimated time.

Keep Desktop open and online. The wallet can lock while the native monitor
continues the approved order. The server issues a settlement credential for
up to seven days, bounded by the current session. Signing out or replacing
that session can end monitoring earlier. Unlock and reconnect before the
displayed expiry to renew it. High payout fees require explicit approval.

Closing Desktop stops monitoring. After restart, unlock and check
**Saved swaps → Saved EigenSwaps**. Locally created orders resume when
connected. Open an imported swap explicitly after each restart. Never run
two copies of an order.

An abandoned unsigned review releases its inputs on the next exclusive
access by the same wallet on the original backend. A signed lock with no
verified execution record stays reserved. Match its swap ID and transaction
ID, then select **Check Bitcoin lock**. This checks inclusion without sending
anything. If confirmed, recover the latest matching execution backup
immediately. A missing confirmation does not rule out a broadcast. Preserve
the original profile and avoid another order. The wallet cannot reconstruct
a missing maker confirmation or safely release a signed lock on a timeout.

## Desktop checkpoint inspection

With the wallet fully unlocked, select **Saved swaps → Saved eigenswaps** to
verify an encrypted engine checkpoint and preview its saved stage and agreed
amounts. **Restore this swap** writes the verified archive to the wallet
store. Stop the original session before restoring. Choose the most recent
file because a fresh profile cannot detect a newer copy. Restoring leaves
the swap paused. Opening it may send transactions. Ordinary version 1 files
contain history only. Version 2 execution backups include the sealed context
and ring history. An offline preview cannot establish current chain state.

A native producer uses `eigenswap_core::checkpoint::wallet_key` and
`checkpoint::seal` with the same wallet and the swap's durable record, state
and progress. The encrypted envelope authenticates its version, wallet
fingerprint and swap ID. A second restore of identical bytes succeeds. A
different archive for the same slot is refused to preserve the saved copy.
Freshness requires independent chain observations before an execution owner
could resume the swap.

## Test the ordinary wallet against Bitcoin Core

From the repository root with the JS workspaces built, set
`SMIRK_EIGEN_REGTEST_BITCOIND` to the absolute path of a trusted Bitcoin Core
binary. The helper uses a new data directory, loopback RPC, disabled peer
connections and disposable wallets. The mining tests skip when the variable
is absent.

```sh
(
  : "${SMIRK_EIGEN_REGTEST_BITCOIND:?Set the path to bitcoind}"
  export SMIRK_EIGEN_REGTEST_BITCOIND
  cd packages/extension || exit 1
  node --import tsx --import ./src/popup/__tests__/browser-platform-loader.mjs \
    --test src/popup/__tests__/raw-utxo-sweep-custody.test.ts \
    src/popup/__tests__/eigenswap-*.test.ts src/popup/__tests__/eigenswap-*.test.tsx
)
```

Check that the two Desktop review cases and the two-input lock test ran.
Each review case declines the first order and reuses the released input for
a fresh order. The tests require recovery and relay receipts in order, one
transaction in the mempool, the correct mined lock and change, and a retained
input after a lost relay reply. They exercise the ordinary wallet setup and
encrypted ledger with in-memory storage. The native maker channel and Monero
read are simulated. Run the installed two-wallet exercise separately to check
native checkpoint storage, the actual peer exchange and the XMR payout.

## Private-chain desktop taker orders

The dedicated Linux and macOS regtest build can start and advance a BTC-to-XMR
taker order. Open **EigenSwap private-chain test order** on the welcome screen
or under the BTC-to-XMR Browse view. New profiles created by an unlocked
wallet use its Bitcoin BIP84 testnet receive key for funding, change and
refunds. A profile created on the welcome screen retains its local test key.
Electrum and the Monero daemon must be on loopback and identify Bitcoin
regtest and Monero fakechain. Choose either a loopback maker or a v3 onion
maker. An onion maker requires the configured Desktop Tor connection for
peer communication.

Review the authenticated maker quote, then approve the BTC principal, maximum
BTC fees, and Monero destination. Desktop rechecks the quote and fee cap inside
setup. It saves the order before transmitting the BTC lock and can reopen the
same order after restart. While the panel is mounted, Desktop advances the approved order automatically.
After restart, open the order in **Saved eigenswaps** and expand **Local order actions**, or reopen it in Browse. Opening the panel reads status. Select **Continue approved order**
to resume transaction submission under the same approved terms. The test payout is subject to the Monero sweep fee.

This flow is available only with `eigen-regtest` and
`packages/desktop/src-tauri/tauri.eigen-regtest.conf.json`. The regtest app
uses a separate local profile. The release build excludes these private-chain
controls.

## Private-chain Desktop maker offers

Open **Offer test XMR for BTC** on the welcome screen. Enter the XMR amount
in piconero, the BTC lock amount in satoshis, the Bitcoin redeem address, the
exclusive fakechain wallet address and the private service endpoints. Select
**Create offer** after reviewing both amounts. The maker checks wallet identity,
chain synchronization and unlocked inventory. Give the stock taker the displayed
loopback address. The peer must share the private network namespace.

One accepted setup consumes the offer. The maker persists the authenticated
setup before confirming it to the stock taker. Desktop checks the Bitcoin lock
before preparing the Monero payment. It saves exact signed chain effects before
broadcast. After a restart the saved order opens for inspection. **Continue
approved offer** resumes monitoring and the approved settlement or timeout
recovery. A complete maker order has three Bitcoin redeem confirmations.

On December 6 the Linux Desktop maker completed a 1 XMR for 1,000,000 sat order
with the reference 5.0.4 taker after reopening its saved order. The independent
Bitcoin wallet received 999,625 sat. The reference taker reported 992,917,100,000
piconero after its sweep. The Linux Desktop taker also completed the reverse
role against the reference maker and a separate recipient wallet confirmed
the payout. Both private profiles used the actual bundled Desktop UI.

At implementation commit 3f288408 one Linux executable completed both trade
directions and both timeout recoveries. With the private maker offline, Desktop
taker canceled its lock and recovered 999,700 sat. When a stock taker went
offline after the Monero lock, Desktop maker reopened the expired order, sent
the Bitcoin cancel and waited for the stock taker's full refund. The maker
then recovered 992,917,100,000 piconero to its original wallet. Independent
chain and receiving-wallet checks verified the returned outputs.

## Regtest execution checkpoints

The loopback harness seals the full swap record, state and progress in one of
two alternating files before committing the corresponding state log entry.
It syncs and reads back the ciphertext before releasing the transition's
effects. On restart the number of intact frames selects the committed slot.
A crash during preparation leaves the previous slot readable. Resume and
status authenticate the selected slot and compare it with the stored record
and progress. Status is read-only. The first drive of a legacy v2 log seals
its current state before atomically upgrading the log to v3.

Before funding or retrying a signed Bitcoin lock, the driver reconciles its
txid with Electrum history and verifies the raw transaction for a match.
When history lacks the lock, all original funding inputs must still appear
unspent before submission. A missing input pauses funding with an explanation.
Refund and sweep progression continue to follow the existing chain and
deadline rules.

The local execution journal derives its checkpoint keys from a private
profile key under a separate domain. The unlocked wallet owns a separately
encrypted recovery copy. For a wallet-funded profile, the signer returns a
purpose-bound ownership proof and a witness for the reviewed lock. Its BTC
private key stays in the wallet. Regtest still keeps its wallet key, legacy record, journal and
auxiliary data locally in owner-only files. The planned Monero sweep destination
and libp2p identity remain auxiliary inputs outside the encrypted record. A
production execution owner must authenticate the reviewed destination before
signing. An encrypted slot alone cannot
restore these auxiliary files or a lost wallet key. The harness trusts one
loopback source per chain and lacks an external rollback anchor. Recovery
from coordinated rollback, physical disk failure, or mainnet reorganization
is outside this regtest evidence.

## Smirk maker discovery on loopback

Run `cargo run --locked --manifest-path crates/eigenswap-maker-regtest/Cargo.toml -- trace`
to start an isolated registrar, Smirk advertiser and independent consumer.
The registrar and consumer use rust-libp2p 0.54.1 and its unmodified
rendezvous 0.15.0 implementation. The maker signs its loopback address with
an ephemeral identity and registers it under `xmr-btc-swap-testnet`. The
consumer discovers that signature-verified record, pins the maker identity,
requests the bid quote, then tests setup negotiation. The JSON result
contains the discovered address, granted TTL, zero price and quantities,
full-refund policy, and the setup refusal. No wallet, balance or chain
service participates.

For a private registrar with a known peer ID, the same binary accepts
`serve /ip4/127.0.0.1/tcp/PORT/p2p/RENDEZVOUS_PEER`. The maker stays up
for 60 seconds, then requests deregistration. A killed process can leave a
stale record until the registrar expires it. Both modes bind only loopback.
The discovery probe advertises no inventory and a stock UI may hide zero-capacity
makers.

The official 5.0.4 Linux registrar also accepted the signed Smirk maker
registration in an isolated network namespace. The official desktop GUI opened
on a private display with only that registrar configured, Tor disabled and an
unfunded testnet wallet. Its initial Bitcoin wallet scan stopped when its node
address could not resolve, and the Monero daemon was unreachable. The GUI
reported that it could not initialize its wallet. Its libp2p log contained no
private registrar ID, Smirk maker ID or bid-quote negotiation. A stock GUI
listing and a quote received by the GUI still require an isolated testnet
wallet backend that can finish initialization. Both stock executables came
from the [official 5.0.4 release](https://github.com/eigenwallet/core/releases/tag/5.0.4).

Release 5.0.5 changed rendezvous policy. TTL, address and onion acceptance
require a separate interoperability check against that release.

## Sequence

1. Specification extracted from upstream 5.0.4. Done.
2. Vectors captured: seven swaps between the reference maker and taker on
   regtest. Done; stock eigenwallet discovery captures, reserve proofs and reorganization
   behavior are still unverified.
3. Taker implemented from the specification by a session that has not read
   upstream source. Done for the offline core (`crates/eigenswap-core`),
   desktop networking (`crates/eigenswap-net`) and a regtest-only harness
   (`crates/eigenswap-regtest`). Not built: taker wallet discovery, wormholes, Hermes,
   reserve proof checks and the spend that invalidates an unbroadcast lock.
   Desktop wallet settlement on mainnet still needs verification.
4. Live runs against a reference 5.0.4 maker on regtest. Status:

   | Scenario | Result |
   | --- | --- |
   | Quote | Correct in eight of eight runs |
   | Happy path through the Monero sweep | Completed; lock, redeem and sweep confirmed on chain; a wallet at the destination received the swept amount; the sweep has the same structure as the reference taker's |
   | Cancel and full refund, zero deposit | Completed; 999,700 of 1,000,000 sat returned |
   | Partial refund and reclaim, 5% deposit | Completed; 999,457 of 1,000,000 sat returned |
   | Punish, then cooperative redeem and sweep | Completed; the maker granted the redeem |
   | Early refund | Completed twice; 999,850 of 1,000,000 sat returned |
   | Withhold, then mercy | Completed; 999,276 of 1,000,000 sat returned |
   | Cooperative redeem refused, sweep failure branches, reorganizations, fee bumping | Not run |

   Twice in twenty-one maker starts the reference maker stopped answering
   quotes and had to be restarted; the taker reported a retryable wait.

   These runs used one maker build on one host, at harness commit
   `ec355bc1`. They are not yet a CI lane, and none of the review fixes of
   step 5 has run against the maker yet.
5. Independent review by six reviewers, one of whom compared the
   implementation with upstream behavior. Done; findings are section 07 of
   the specification. Applied and tested against the harness's fakes: every
   RVW clause (RVW-18 and RVW-19 for one source per chain) and comparison
   items 1, 3 to 5, 7, 12 to 17; the record is
   `eigenswap/spec/QUESTIONS.md`, round seven. Open: bumping a slow lock
   (item 2), the chain scan (item 6), two independent sources per chain
   (items 10 and 11) and the refund fee bump (item 18). The vendored decoy
   selection is now bounded and takes Monero's or Wownero's chain constants.
   A second independent review of that work found no critical issue; its
   fixes and the owner's two decisions (sweep fee warning, 10 MiB quote
   default) are in `QUESTIONS.md` W13.
6. Rerun every path against the reference maker, a second independent review
   of the key and money paths, then one capped mainnet swap. Desktop 0.3.6
   exposes the experimental mainnet flow. Live settlement and unattended
   refunds remain unverified.

## Documentation checklist

- [x] Each changed behavior has one owner and an implementation reference.
- [ ] Build, verification and failure paths are documented.
- [x] Implemented, planned and deployed status remain distinct.
- [ ] Generated references come from their source definitions.
- [x] Private evidence and all credential values are absent.
