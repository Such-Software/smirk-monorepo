# Eigenswap taker state machine: ordering, timing, persistence and recovery

> Status: draft, extracted from eigenwallet core 5.0.4 · Updated 2026-11-16 · Applies to: Smirk eigenswap taker

This document specifies the life cycle of a taker ("Bob": pays BTC, receives XMR) after swap
setup with an eigenwallet 5.0.4 maker ("Alice", the `asb` daemon). It owns ordering, timing,
persistence and recovery. Transport, discovery and quotes are in the NET clauses, the setup
handshake in SET, the Bitcoin transaction graph and adaptor signatures in BTC, and Monero keys,
lock verification and sweeping in XMR. Where this document needs a fact owned by another
prefix it names the prefix and does not restate the construction.

Role tags: **[taker]** is what a taker does, **[maker-observed]** is maker behavior a taker can
rely on or must tolerate, **[safety]** protects the taker's funds. MUST, SHOULD and MAY have
their usual meaning. A clause tagged [safety] that says "stricter than upstream" stays
interoperable: a 5.0.4 maker cannot tell the difference.

## 1. Conventions and parameters

**FSM-1 [taker]** Transaction names used here refer to the BTC clauses: the lock transaction
(taker funds the 2-of-2 output), the redeem transaction (maker takes the BTC, which reveals the
maker's Monero key share to the taker), the cancel transaction (moves the lock output to a second
2-of-2 after the cancel timelock), the full refund and partial refund transactions (taker takes
BTC back from the cancel output, which reveals the taker's Monero key share to the maker), the
early refund transaction (maker returns the lock output directly to the taker with no timelock),
the punish transaction (maker takes the cancel output after the punish timelock), the reclaim
transaction (taker takes the anti-spam deposit after the remaining refund timelock), the withhold
transaction (maker moves the deposit out of the taker's reach) and the mercy transaction (maker
returns a withheld deposit).

**FSM-2 [taker]** `conf(tx)` is the number of confirmations of `tx`: 0 while unseen or in the
mempool, 1 when included in the tip block, and so on. `H(tx)` is the height of the block that
includes `tx`. "Seen" means in the mempool or in a block. "Final" means `conf(tx)` is at least the
Bitcoin finality parameter `F_B` of FSM-3.

**FSM-3 [maker-observed]** Mainnet parameters of release 5.0.4. Both parties compute the
transaction graph from their own copy of these values, so a taker MUST use exactly these for a
mainnet swap (a mismatch makes the setup signatures fail, see SET and BTC).

| Parameter | Symbol | Mainnet value | Approximate time |
|---|---|---|---|
| Cancel timelock (relative, on the lock transaction) | `T_C` | 30 blocks | 5 h |
| Punish timelock (relative, on the cancel transaction) | `T_P` | 144 blocks | 24 h |
| Remaining refund timelock (relative, on the partial refund transaction) | `T_R` | 2 blocks | 20 min |
| Bitcoin finality confirmations (taker default, maker default) | `F_B` | 1 | 10 min |
| Maker margin: blocks that must remain before `T_C` for the maker to publish its redeem | `M_R` | 12 blocks | 2 h |
| Monero confirmations the taker requires before releasing the encrypted signature | `C_X` | 10 | 20 min |
| Monero confirmations before the lock output can be spent | `C_S` | 10 | 20 min |
| Maker wait for the lock transaction to reach its mempool | | 10 min | |
| Maker wait for the lock transaction to become final | | 2 h | |
| Maker budget to fetch a Monero height and to build its lock transaction, each | | 30 min | |
| Maker spacing between Monero lock constructions of different swaps (default, configurable) | | 5 min | |
| Assumed block times | | BTC 10 min, XMR 2 min | |

**FSM-4 [maker-observed]** `F_B` is the default. A maker operator can change the maker's own
Bitcoin and Monero finality counts in its configuration. The value is not signaled to the taker.
The only visible effect is that the maker locks Monero later.

**FSM-5 [maker-observed]** Test network parameters (Bitcoin testnet with Monero stagenet):
`T_C` = 42 blocks, `T_P` = 72 blocks, `T_R` = 2 blocks, lock final timeout 1 h, all other values as
on mainnet. These exist for integration tests only.

**FSM-6 [taker]** Timelock arithmetic. All three timelocks are relative block counts.

- The cancel timelock has expired when `conf(lock) >= T_C`. The cancel transaction can then be
  mined in block `H(lock) + T_C` at the earliest.
- A refund (full or partial) of a 5.0.x swap is valid once `conf(cancel) >= 1`, so it can be mined
  in block `H(cancel) + 1` at the earliest (see BTC for the reason).
- The punish transaction is valid once `conf(cancel) >= T_P`, so it can be mined in block
  `H(cancel) + T_P` at the earliest.
- The reclaim transaction is valid once `conf(partial refund) >= T_R`.
- The refund window is therefore blocks `H(cancel) + 1` through `H(cancel) + T_P - 1`: 143 blocks,
  about 23 h 50 min on mainnet.
- Because the maker publishes the cancel transaction itself as soon as it can (FSM-105), the worst
  case for a taker is `H(cancel) = H(lock) + 30` and the earliest punish block is
  `H(lock) + 174`, about 29 h after the lock transaction confirms.

**FSM-7 [taker]** Upstream polling intervals. A Smirk taker MAY poll faster and SHOULD NOT poll
slower while it is awake.

| What | Interval |
|---|---|
| Bitcoin script and transaction status refresh | 60 s (one tenth of the block time) |
| Forced lookup of the redeem transaction by its transaction ID | 120 s |
| Monero confirmation count and block scan | 10 s |
| Re-broadcast of a published Bitcoin refund while unconfirmed | 60 s |
| Re-publish of the Monero sweep while unconfirmed | 60 s |
| Re-publish of the Hermes transaction while unconfirmed | 120 s |
| Background refund check for swaps that are not actively driven | 30 s |
| Wait between failed reads of the transfer proof channel | 1 s |
| Redial of the maker while a swap is open | 1 s initial, factor 1.5, cap 30 s |

## 2. Swap record

**FSM-8 [taker]** Minimum durable data. Before the lock transaction is broadcast the taker MUST
hold, in durable storage, everything needed to cancel, refund, reclaim, redeem and identify the
swap without the maker's help:

- swap identifier (UUID), maker peer identity and at least one maker address, and the taker's own
  network identity key (the maker authenticates post-setup messages by peer identity, FSM-69);
- the taker's Bitcoin secret key `b` and Monero key share `s_b` for this swap, the shared
  private view key `v`, the maker's Bitcoin public key `A` and the maker's key share public keys
  on both curves;
- the agreed amounts (BTC lock amount, XMR amount, anti-spam deposit amount), the three timelocks,
  the refund, redeem and punish addresses, every fee of the transaction graph and the
  cancel/refund transaction format flag (see BTC);
- the fully signed lock transaction;
- the maker's signature on the cancel transaction and the maker's refund signature set: either
  the encrypted signature on the full refund, or the encrypted signature on the partial refund
  together with the plain signature on the reclaim transaction;
- the Monero chain height recorded before the lock transaction was broadcast (the scan start
  height);
- the Monero receive address or addresses with their split.

**FSM-9 [safety]** Losing `b` or `s_b` after the lock transaction is public makes every recovery
path impossible, including refund. A taker MUST NOT broadcast the lock transaction until the swap
record of FSM-8 has been written and read back. A taker SHOULD derive `b` and `s_b`
deterministically from its wallet seed and the swap identifier so that a seed backup restores
them (upstream does this from release 5.0.3, FSM-98). The proofs and nonces of the setup
handshake MUST still use fresh randomness, and a swap identifier MUST never be reused.

**FSM-10 [taker]** State changes are an append-only log: each transition appends the new state
with its data and a timestamp, and the latest entry is the current state. A taker MUST retry a
failed state write until it succeeds before taking any further step for that swap.

**FSM-11 [taker]** Persistence format. The upstream on-disk format (a local SQL database with one
JSON document per state entry) is private to upstream. Nothing in it is visible to the maker and
a Smirk taker has no obligation to read or write it. No migration path between upstream and Smirk
storage is specified.

## 3. States

**FSM-12 [taker]** State table. Names are Smirk's own. None of them appears on the wire.

| State | Meaning | Data added in this state | Class |
|---|---|---|---|
| `Started` | Setup not finished (SET) | amounts, refund address, accepted quote terms | pre-lock |
| `SetupDone` | Signatures exchanged, setup session with the maker still open, nothing broadcast | full swap record except lock signatures | pre-lock |
| `LockSigned` | User approved, maker confirmed it stored the swap, lock transaction signed | signed lock transaction, scan start height, publish deadline, `lock_broadcast_started` flag, optional signed Apollo transaction | pre-lock until the flag is set |
| `BtcLocked` | Lock transaction handed to the network, waiting for the maker's Monero | none | active |
| `XmrCandidate` | A Monero transaction is claimed or suspected to be the lock, not verified | Monero transaction hash, optional transaction key | active |
| `XmrSeen` | Candidate verified (right address, right amount), not yet `C_X` deep | Hermes funding amount if any | active |
| `XmrConfirmed` | Candidate has `C_X` confirmations | none | active |
| `SigReady` | Encrypted signature is being delivered | p2p delivered flag, Hermes progress (`none`, `constructing`, `constructed`, `published`, `confirmed`) with the signed Hermes transaction | active |
| `SigSent` | Delivery finished on every available channel | Hermes transaction if one was used | active |
| `BtcRedeemed` | Maker's redeem seen, maker key share extracted | maker key share `s_a` | success path, no deadline |
| `SweepBuilt` | Monero sweep signed, not yet published | signed sweep transaction | success path |
| `SweepPublished` | Monero sweep published, unconfirmed | same | success path |
| `Redeemed` | Sweep has 1 confirmation | Bitcoin lock transaction ID only | terminal |
| `WaitCancel` | Swap cannot succeed, waiting for `T_C` | none | active |
| `CancelDue` | `T_C` expired, cancel not yet known to be published | none | active |
| `CancelPublished` | Cancel transaction seen, not final | none | active, punish clock running once it confirms |
| `Canceled` | Cancel transaction final | none | active, punish clock running |
| `FullRefundPublished` | Full refund broadcast | none | active |
| `PartialRefundPublished` | Partial refund broadcast | none | active |
| `Refunded` | Full refund final | none | terminal |
| `EarlyRefundSeen` | Maker's early refund seen, not final | none | active |
| `EarlyRefunded` | Early refund final | none | terminal |
| `PartiallyRefunded` | Partial refund final | none | active |
| `WaitReclaim` | Waiting `T_R` blocks on the partial refund | none | active |
| `ReclaimDue` | `T_R` expired | none | active |
| `ReclaimPublished` | Reclaim broadcast | none | active |
| `ReclaimDone` | Reclaim final, deposit recovered | none | terminal |
| `WithholdSeen` | Maker's withhold transaction seen | none | active |
| `Withheld` | Withhold final, deposit out of reach | none | resumable, one pass |
| `MercySeen` | Maker's mercy transaction seen | none | active |
| `MercyDone` | Mercy final, deposit recovered | none | terminal |
| `Punished` | Punish transaction found after `T_P` | none | resumable, one pass |
| `Aborted` | Nothing was broadcast | none | terminal |

**FSM-13 [taker]** Terminal states are `Redeemed`, `Refunded`, `EarlyRefunded`, `ReclaimDone`,
`MercyDone` and `Aborted`. A swap in a terminal state never changes again.

**FSM-14 [taker]** `Punished` and `Withheld` are not terminal. Each resume performs exactly one
pass (FSM-48, FSM-46) and stops if nothing changed, so that a swap whose outcome depends on the
maker's goodwill does not loop. The user, or a low-frequency timer, MAY resume again later.

## 4. Transitions

**FSM-15 [taker]** In every state the taker waits for several events at once and takes the
transition of the first event that fires. Where a row lists ordered checks, they MUST be performed
in that order. After every transition the new state is persisted (FSM-10) before the next state
is entered.

### 4.1 Before the lock transaction is public (safe abort)

| Clause | From | Trigger | Checks and action | To |
|---|---|---|---|---|
| **FSM-16 [taker]** | `SetupDone` | Entered after a process restart, the setup session with the maker is gone | None. The maker releases an uncommitted swap by itself (SET). | `Aborted` |
| **FSM-17 [taker]** | `SetupDone` | Entered with the setup session open | Within a 60 s budget: sign the lock transaction, record the current Monero chain height as scan start height, optionally build the Apollo transaction (FSM-100). On failure or timeout send the setup abort to the maker (SET) and stop. A later resume lands in FSM-16. | stays, then FSM-18 or FSM-19 |
| **FSM-18 [taker]** | `SetupDone` | User declines, does not answer within 90 s, or the prompt fails | Send the setup abort to the maker. | `Aborted` |
| **FSM-19 [taker]** | `SetupDone` | User approves | Send the setup commit and wait for the maker's confirmation that it stored the swap (SET). If no confirmation arrives: do not lock. On confirmation set the publish deadline to now plus 5 minutes (half of the maker's 10 minute mempool wait). | `LockSigned` (flag clear), or `Aborted` without confirmation |
| **FSM-20 [safety]** | `LockSigned`, flag clear | Entry | If the local clock is past the publish deadline: the lock transaction never left the device, abort. Otherwise persist the same state with `lock_broadcast_started` set. | `Aborted`, or `LockSigned` (flag set) |
| **FSM-21 [taker]** | `LockSigned`, flag set | Entry | If Apollo is used, persist the signed Apollo transaction and reserve its input first. Broadcast the lock transaction unless it is already seen. Retry transient failures for up to 5 minutes. | `BtcLocked` |

**FSM-22 [safety]** The record of the scan start height (FSM-17) MUST be taken before the lock
transaction is broadcast. If it were taken later, a taker that went offline could record a height
past the maker's Monero lock and never find it.

**FSM-23 [safety]** Stricter than upstream. Upstream applies the publish deadline only while the
flag is clear. A process that dies between setting the flag and the broadcast, and is resumed
after the maker's 10 minute wait, broadcasts a lock transaction for a swap the maker has
abandoned. The BTC is then locked until `T_C` and the refund path costs fees and possibly the
deposit. A Smirk taker resuming in `LockSigned` with the flag set and the deadline passed MUST
first check whether the lock transaction is seen. If it is seen, continue to `BtcLocked`. If it
is not seen, it MUST NOT broadcast it. It SHOULD make the lock transaction permanently invalid by
spending one of its inputs back to the wallet, wait for that spend to be final, and only then
move to `Aborted`.

### 4.2 Lock, verification and encrypted signature

| Clause | From | Trigger | Checks and action | To |
|---|---|---|---|---|
| **FSM-24 [taker]** | `BtcLocked` | Entry, a transfer proof for this swap was stored while the swap was not running (FSM-65) | Use the stored proof. | `XmrCandidate` |
| **FSM-25 [taker]** | `BtcLocked` | Transfer proof received from the maker (section 6.1) | Peer and swap checks of FSM-63. Acknowledge per FSM-65 and FSM-66. | `XmrCandidate` |
| **FSM-26 [taker]** | `BtcLocked` | A scan of the Monero chain from the scan start height finds a confirmed output to the shared lock address whose amount equals the agreed XMR amount exactly and that has no additional unlock time | Take the containing transaction as candidate, without transaction key. | `XmrCandidate` |
| **FSM-27 [taker]** | `BtcLocked` | The maker's redeem transaction is found (looked up by transaction ID every 120 s). Only reachable when local state was lost and restored (FSM-100). | Extract `s_a` (BTC). Find the Monero lock by scanning with the full key pair. | `BtcRedeemed` |
| **FSM-28 [taker]** | `BtcLocked`, `XmrCandidate`, `XmrSeen`, `SigReady`, `SigSent`, `WaitCancel` | Early refund transaction seen | None. | `EarlyRefundSeen` |
| **FSM-29 [taker]** | `BtcLocked`, `XmrCandidate`, `XmrSeen`, `SigSent`, `WaitCancel` | `conf(lock) >= T_C` | None. | `CancelDue` |
| **FSM-30 [taker]** | `XmrCandidate` | Verification finished (XMR clauses: an output to the shared address with exactly the agreed amount and no additional unlock time; transient lookup errors are retried without limit) | If valid, also read the largest output of the same transaction that pays the Hermes address (FSM-87, FSM-88) and store its amount, or "none". | `XmrSeen` if valid, `WaitCancel` if invalid |
| **FSM-31 [taker]** | `XmrSeen` | Candidate reaches `C_X` confirmations | None. | `XmrConfirmed` |
| **FSM-32 [taker]** | `XmrConfirmed` | Immediately | Initialize delivery: p2p not delivered, Hermes progress `none`. | `SigReady` |
| **FSM-33 [taker]** | `SigReady` | The maker acknowledges the p2p request (section 6.2) | Set the p2p delivered flag. | `SigReady` |
| **FSM-34 [taker]** | `SigReady` | One Hermes step completes (FSM-92). Only if the Hermes funding is sufficient. | Store the new Hermes progress, including the signed transaction once it exists. | `SigReady` |
| **FSM-35 [taker]** | `SigReady` | Entry check: (p2p delivered and Hermes `confirmed`) or (p2p delivered and Hermes funding insufficient) | None. | `SigSent` |
| **FSM-36 [taker]** | `SigReady`, `SigSent` | Redeem transaction seen (subscription plus forced lookup every 120 s) | Extract `s_a` from the redeem transaction's witness (BTC). | `BtcRedeemed` |
| **FSM-37 [safety]** | `SigReady` | `conf(lock) >= T_C` | Look up the redeem transaction once more, retrying lookup errors without limit. | `BtcRedeemed` if found, else `CancelDue` |
| **FSM-38 [safety]** | `SigSent` | Entry | Look up the redeem transaction before subscribing to anything, retrying lookup errors without limit. A redeem that happened while the taker was offline MUST win over the timelock. | `BtcRedeemed` if found, else wait per FSM-28, FSM-29, FSM-36 |

### 4.3 Claiming the Monero

| Clause | From | Trigger | Checks and action | To |
|---|---|---|---|---|
| **FSM-39 [taker]** | `BtcRedeemed` | Monero lock transaction reaches `C_S` confirmations | Build and sign the sweep of the lock output to the receive address or addresses (XMR). Persist the signed transaction before publishing. | `SweepBuilt` |
| **FSM-40 [taker]** | `SweepBuilt` | Entry | If the daemon already knows the sweep, do not publish again. Otherwise publish. If publishing fails, check whether a different transaction that spends the lock output is confirmed at least `C_S` deep: then treat the swap as redeemed. Otherwise retry without limit. | `SweepPublished`, or `Redeemed` when already swept |
| **FSM-41 [taker]** | `SweepPublished` | Sweep reaches 1 confirmation | While waiting, every 60 s re-publish the stored sweep if the daemon no longer knows it. | `Redeemed` |

### 4.4 Cancel and refund

| Clause | From | Trigger | Checks and action | To |
|---|---|---|---|---|
| **FSM-42 [taker]** | `CancelDue` | Entry, repeated without limit until one branch succeeds | In order: (1) redeem transaction found: extract `s_a`. (2) Early refund transaction found. (3) Cancel transaction found (the maker publishes it too). (4) None of these: broadcast the cancel transaction, completed with the stored maker signature. | (1) `BtcRedeemed`, (2) `EarlyRefundSeen`, (3) and (4) `CancelPublished` |
| **FSM-43 [taker]** | `CancelPublished` | Entry check, then first of three events | Entry: look up the redeem transaction (cancel and redeem spend the same output and can race). Then wait for: cancel final; early refund final; redeem found (lookup every 120 s). | `Canceled`; `EarlyRefunded`; `BtcRedeemed` |
| **FSM-44 [taker]** | `Canceled` | Entry, repeated without limit | Evaluate chain status in this order: (a) `conf(cancel) >= T_P`: if the punish transaction is found, go to `Punished`, otherwise still attempt the refund. (b) Partial refund confirmed with `conf >= T_R`: `PartiallyRefunded`. (c) Partial refund confirmed with fewer confirmations: `WaitReclaim`. (d) Otherwise build the best refund (FSM-82), complete it and broadcast it unless already seen. | `Punished`; `PartiallyRefunded`; `WaitReclaim`; `FullRefundPublished` or `PartialRefundPublished` |
| **FSM-45 [taker]** | `FullRefundPublished`, `PartialRefundPublished` | Refund final, or early refund final | While waiting, re-broadcast the refund every 60 s if it is not seen (a reorganization that unconfirms the cancel transaction evicts the refund). | `Refunded` or `PartiallyRefunded`; `EarlyRefunded` |
| **FSM-46 [taker]** | `PartiallyRefunded`, `WaitReclaim`, `ReclaimDue`, `ReclaimPublished`, `WithholdSeen`, `Withheld`, `MercySeen` | Deposit outcome, see checks | `PartiallyRefunded` goes straight to `WaitReclaim`. `WaitReclaim`: first of `conf(partial refund) >= T_R` (to `ReclaimDue`) and withhold seen (to `WithholdSeen`). `ReclaimDue`: if the withhold transaction is seen go to `WithholdSeen`, else complete the reclaim with the stored maker signature and broadcast it. `ReclaimPublished`: reclaim final. `WithholdSeen`: withhold final. `Withheld`: one pass, mercy transaction seen or not. `MercySeen`: mercy final. | `ReclaimPublished`, `ReclaimDone`, `Withheld`, `MercySeen`, `MercyDone` as described |
| **FSM-47 [taker]** | `EarlyRefundSeen` | Early refund final, or `conf(lock) >= T_C` | The early refund is not guaranteed to confirm before `T_C`. | `EarlyRefunded`; `CancelDue` |
| **FSM-48 [taker]** | `Punished` | Entry, one pass | Request the cooperative redeem (section 6.3). On a fulfilled and validated response (FSM-77): wait for `C_S` confirmations of the Monero lock, build the sweep (retry up to 5 minutes). On rejection, network failure or an invalid key: stop, stay in `Punished`. | `SweepBuilt`, or stays |
| **FSM-49 [taker]** | Any state from `BtcLocked` to `ReclaimPublished` except the success path | User requests "cancel and refund", or the background task of FSM-50 runs | Refuse if the redeem transaction is found (the swap must be resumed to claim the Monero). Otherwise take the next step of: publish or find cancel, wait for it to be final, publish refund, record it when final, then reclaim. Each call takes one step and persists the result. | as in FSM-42 to FSM-46 |
| **FSM-50 [taker]** | Any non-terminal swap that no task is driving | Every 30 s | If the chain status is "cancel timelock expired, punish timelock not expired" or "remaining refund timelock expired", or the state is a published refund or reclaim: take one step of FSM-49 unless a transaction published earlier is seen but not yet final. | as in FSM-49 |

**FSM-51 [safety]** Stricter than upstream. In every state from `CancelPublished` through
`ReclaimPublished` a Smirk taker MUST also watch for the punish transaction, and in `WaitReclaim`,
`ReclaimDue` and `ReclaimPublished` for the withhold transaction, and move to `Punished` or
`WithholdSeen` when one is final. Upstream waits only for its own transaction in
`FullRefundPublished`, `PartialRefundPublished` and `ReclaimPublished`, so a refund that loses to
a punish, or a reclaim that loses to a withhold, leaves the swap waiting forever until the user
runs the manual command.

**FSM-52 [safety]** Stricter than upstream. Timelock expiry alone MUST NOT be treated as
punishment. While the punish transaction is not final the taker MUST keep trying to get its
refund mined, whatever `conf(cancel)` says. (Upstream's manual cancel and refund command records
the punished state as soon as `conf(cancel) >= T_P`, without looking for the punish
transaction.)

**FSM-53 [safety]** Stricter than upstream. If the early refund transaction is seen but not final
after `T_C`, upstream alternates between `EarlyRefundSeen` and `CancelDue` without pause,
appending a state entry each time, and never broadcasts the cancel transaction. A Smirk taker
MUST poll at the FSM-7 interval in this situation, MUST still try to broadcast the cancel
transaction on each pass, and MUST treat "conflicts with a mempool transaction" as "wait", not
as an error.

## 5. Persistence, idempotence and resume

**FSM-54 [taker]** General rule. An action is performed while the taker is in the state that
leads to it, and the resulting state is persisted afterwards. Every action MUST therefore be
safe to repeat after a crash. The three cases where "persist first" is mandatory are FSM-20 (flag
before first broadcast), FSM-39 (signed sweep before publishing) and FSM-34 (signed Hermes
transaction before publishing).

**FSM-55 [taker]** Per state: what must be durable before the action, whether the action can be
repeated, and what a restart does.

| State | Durable before the action | Repeat after crash | On resume |
|---|---|---|---|
| `SetupDone` | Swap record without lock signatures | Nothing irreversible happens here | `Aborted` (FSM-16) |
| `LockSigned`, flag clear | Signed lock transaction, scan start height, deadline | Yes, nothing was broadcast | Deadline check (FSM-20) |
| `LockSigned`, flag set | The flag itself, and the Apollo transaction if used | Broadcast is "only if not already seen". The same signed transaction is used every time. | Re-broadcast if unseen, subject to FSM-23 |
| `BtcLocked` | Complete record of FSM-8 | Waiting only | Re-subscribe, restart the Monero scan from the scan start height, use a stored proof if present |
| `XmrCandidate` | Candidate transaction hash | Verification is a read | Verify again |
| `XmrSeen` | Hash and Hermes funding amount | Waiting only | Wait again |
| `XmrConfirmed`, `SigReady` | p2p flag and Hermes progress after each sub-step | Upstream's encrypted signature is a deterministic function of the record, so re-sending sends identical bytes and it is never stored (see FSM-72 for a randomized signer). A second Hermes transaction built after a crash in `constructing` replaces nothing, because none was published. A stored Hermes transaction is published only if the daemon does not know it. | Continue delivery from the stored flags |
| `SigSent` | As above | Waiting only | Redeem lookup first (FSM-38) |
| `BtcRedeemed` | `s_a` (also recoverable from the Bitcoin chain at any time) | A sweep built twice before publishing is harmless | Wait for `C_S`, build again |
| `SweepBuilt`, `SweepPublished` | The signed sweep | Publish is "only if unknown", plus the already-swept check | Publish or wait again |
| `WaitCancel`, `CancelDue` | Record of FSM-8 | Cancel broadcast is "only if not seen" | Ordered checks of FSM-42 |
| `CancelPublished`, `Canceled` | Same | Refund broadcast is "only if not seen" | Redeem check, then FSM-43 or FSM-44 |
| `FullRefundPublished`, `PartialRefundPublished` | Same | Re-broadcast is idempotent | Wait and re-broadcast |
| `WaitReclaim` to `MercySeen` | Same | Reclaim broadcast is "only if not seen" | Re-evaluate from chain status |
| `Punished` | Same | The request can be repeated, the maker answers statelessly | One pass of FSM-48 |

**FSM-56 [safety]** The cooperative redeem path of upstream keeps `s_a` in memory until the sweep
is built. A Smirk taker MUST persist a validated `s_a` immediately on receipt (as `BtcRedeemed`
with the transaction hash it already holds), because the maker may not answer a second time.

**FSM-57 [safety]** Everything the state machine needs after a restart is derivable from the
record of FSM-8 plus the chain. A taker MUST treat the chain as the source of truth on resume:
before acting in any state after `BtcLocked` it MUST look for the redeem, early refund, cancel,
refund, punish, withhold and mercy transactions that are possible in that state, and jump to the
state the chain implies.

## 6. Post-setup peer protocols

All three protocols are libp2p request-response exchanges on a fresh substream per request, with
CBOR bodies (framing, stream negotiation and connection handling: NET). Facts common to all three:

**FSM-58 [maker-observed]** Encoding. The body is one CBOR item and nothing else. There is no
length prefix: the sender writes the item and closes its write side, the receiver reads to end of
stream. A request is limited to 1 MiB and a response to 10 MiB. Records are CBOR maps of definite
length with text keys, in the field order given below. The encoder is not "human readable", which
fixes these representations:

| Value | CBOR representation |
|---|---|
| Swap identifier | byte string of 16 bytes (the UUID in network byte order) |
| Monero transaction hash | text string, 64 lowercase hexadecimal characters |
| Monero transaction key | byte string of 32 bytes |
| ECDSA adaptor ("encrypted") signature | array of 162 unsigned integers, one per byte (not a byte string). Byte layout: BTC clauses. |
| Monero scalar `s_a` | array of 32 unsigned integers, one per byte, little-endian canonical scalar |
| Empty acknowledgment | empty array, the single byte `0x80` |
| Enumeration variant with fields | map with one entry: variant name as text key, map of fields as value |
| Enumeration variant without fields | text string with the variant name |

A decoder SHOULD accept map keys in any order and SHOULD ignore unknown keys.

**FSM-59 [maker-observed]** Each request times out after 60 s on both sides.

**FSM-60 [maker-observed]** The maker never dials the taker. Every post-setup exchange, in both
directions, runs over a connection the taker opened. While a swap is not terminal the taker MUST
keep redialing the maker (FSM-7) and MUST present the same network identity it used during setup.

### 6.1 Transfer proof (maker to taker)

**FSM-61 [maker-observed]** Protocol identifier: `/comit/xmr/btc/transfer_proof/1.0.0`. The
maker is the requester, the taker the responder.

Request: map with two entries.

| Key | Value |
|---|---|
| `swap_id` | swap identifier |
| `tx_lock_proof` | map with two entries: `tx_hash` (Monero transaction hash of the maker's lock transaction) and `tx_key` (the transaction private key for the lock output) |

Response: the empty acknowledgment.

**FSM-62 [maker-observed]** The maker sends the proof once its Monero lock transaction has 1
confirmation. If no connection to the taker exists it holds the request and sends it when the
taker connects. It repeats the request, with exponential backoff capped at 60 s and no overall
limit, until it receives the acknowledgment, the cancel timelock expires, or the encrypted
signature arrives by any channel. After one acknowledgment it never sends the proof again. A
maker restarted before the acknowledgment sends again.

**FSM-63 [taker]** Before acting on a transfer proof the taker MUST check that the request arrived
on a connection authenticated as the maker of that swap and that the swap identifier is known.
Otherwise it MUST drop the request without acknowledging.

**FSM-64 [taker]** The proof is a hint, not evidence. The taker MUST verify the named transaction
on chain with its own keys (FSM-30) and MUST NOT rely on the transaction key. Upstream 5.0.4
ignores `tx_key` for verification.

**FSM-65 [taker]** Acknowledgment and duplicates (the behavior fixed in 4.16.1):

1. Swap already past verification (`XmrSeen`, `XmrConfirmed`, `SigReady`, `SigSent`, `BtcRedeemed`,
   `SweepBuilt`, `SweepPublished`, `Redeemed`): acknowledge at once and discard. This covers a
   maker that never received the first acknowledgment.
2. Swap in `BtcLocked` and actively driven: hand the proof to the state machine and acknowledge
   only when the state machine has taken it.
3. Swap known but not actively driven (suspended, failed, finished without success) or in any
   other state: store the proof durably for that swap and do not acknowledge. The maker keeps
   retrying. When the swap is resumed FSM-24 picks the stored proof up, and a later retry is
   acknowledged under rule 1.
4. A proof the state machine never read MUST NOT be acknowledged.

**FSM-66 [safety]** Stricter than upstream. Under rule 2 upstream acknowledges when the state
machine receives the proof, before `XmrCandidate` is persisted. A crash in between loses the
proof, and the maker will not resend. Upstream recovers because it also scans the chain (FSM-26).
A Smirk taker MUST persist the proof before acknowledging, or MUST implement the scan.

**FSM-67 [taker]** A taker MAY decline to implement this protocol only if it implements the
chain scan of FSM-26. The maker tolerates a missing acknowledgment: it keeps listening for the
encrypted signature while it retries.

### 6.2 Encrypted signature (taker to maker)

**FSM-68 [maker-observed]** Protocol identifier: `/comit/xmr/btc/encrypted_signature/1.0.0`. The
taker is the requester, the maker the responder.

Request: map with two entries.

| Key | Value |
|---|---|
| `swap_id` | swap identifier |
| `tx_redeem_encsig` | the taker's adaptor signature on the redeem transaction, encrypted under the maker's key share public key on secp256k1 (BTC), 162 bytes in the array form of FSM-58 |

Response: the empty acknowledgment.

**FSM-69 [maker-observed]** Maker handling, in order:

1. Unknown swap identifier, or the request did not come from the peer recorded for the swap: no
   response, and the maker closes the connection to the sender.
2. The maker has already taken an encrypted signature for this swap (it is redeeming or has
   redeemed): immediate acknowledgment.
3. The maker is not currently running the swap, or its single slot for this swap is already
   filled by an earlier request: the request is dropped with no response. The taker sees a
   failure or the 60 s timeout.
4. Otherwise the signature is queued for the swap and acknowledged when the maker's swap task
   takes it, which happens only while the maker has its Monero locked with 1 confirmation and
   the cancel timelock has not expired.

**FSM-70 [maker-observed]** The acknowledgment means "taken", not "valid" and not "stored". The
maker verifies the signature only afterwards, when it builds the redeem. A signature that fails
is not requested again: the maker waits for the cancel timelock. A maker that crashes between
acknowledging and storing has no signature after its restart.

**FSM-71 [taker]** Retry policy. The taker repeats the request with exponential backoff capped at
5 s between attempts, without an overall limit, until acknowledged or until the state changes
(FSM-36, FSM-37, FSM-28). Requests are idempotent for the maker (rules 2 and 3 of FSM-69).

**FSM-72 [safety]** Before sending, the taker MUST verify its own encrypted signature against
its own public key, the maker's key share public key and the redeem transaction digest (BTC),
because a single invalid signature ends the success path (FSM-70). Extracting `s_a` from the
maker's redeem transaction needs the exact encrypted signature that was released (BTC). Upstream
recomputes it, which works because its signer is deterministic. A taker whose signer is
randomized MUST persist the encrypted signature before it first leaves the device and MUST send
the same bytes on every channel and every retry.

**FSM-73 [safety]** Stricter than upstream. Upstream stops sending over p2p after the first
acknowledgment. Because of FSM-70 a Smirk taker SHOULD repeat the request at a low rate (for
example once per minute) while it is in `SigReady` or `SigSent`, the redeem transaction is not
seen and FSM-80 still allows sending. This is the only protection against a lost signature when
Hermes is not funded.

### 6.3 Cooperative Monero redeem after punish (taker to maker)

**FSM-74 [maker-observed]** Protocol identifier:
`/comit/xmr/btc/cooperative_xmr_redeem_after_punish/1.0.0`. The taker is the requester.

Request: map with one entry, `swap_id`.

Response: one of two variants. The first variant name is spelled with a double "l" on the wire.

| Variant name | Fields |
|---|---|
| `Fullfilled` | `swap_id`; `s_a` (the maker's Monero key share, array form of FSM-58); `lock_transfer_proof` (same map as in FSM-61) |
| `Rejected` | `swap_id`; `reason`, one of the text strings `UnknownSwap`, `MaliciousRequest`, `SwapInvalidState` |

**FSM-75 [maker-observed]** Maker handling, in order:

1. Swap not found: `Rejected` with `UnknownSwap`, then the maker closes the connection.
2. Sender is not the peer recorded for the swap: `Rejected` with `MaliciousRequest`, then the
   connection is closed.
3. The maker's state for the swap is not "punished, with a known Monero lock transaction":
   `Rejected` with `SwapInvalidState`, then the connection is closed. The maker enters the
   punished state only after its punish transaction is final, so a request sent while the punish
   transaction is unconfirmed is rejected.
4. The "malicious swap" rule (since 4.7.9): if the BTC the maker receives on either the redeem
   path or the punish path is less than three quarters of the lock amount, that is if
   `lock amount - min(redeem output, punish output) > floor(lock amount / 4)`: `Rejected` with
   `MaliciousRequest`. The connection stays open.
5. Otherwise `Fullfilled`. The maker answers from stored state every time it is asked.

**FSM-76 [taker]** The taker makes the request when it enters `Punished` (FSM-48). It retries
transport failures for at most 60 s with at most 5 s between attempts, then gives up for this
pass. After `SwapInvalidState` it SHOULD try again once the punish transaction has more
confirmations.

**FSM-77 [safety]** Before using a `Fullfilled` response the taker MUST check that
`s_a` times the Ed25519 base point equals the maker's Monero key share public key stored at
setup. Stricter than upstream: it MUST also check that `swap_id` matches the request, and it
SHOULD use the lock transaction hash it already holds in preference to the one in the response,
using the response only when it holds none.

**FSM-78 [safety]** Consequence of rule 4 for the taker: the setup rules (SET, BTC) allow a
spending path to cost up to one third of the lock amount, but cooperative redeem is refused
above one quarter. For such a swap a punish is unrecoverable even with an honest maker. At setup
the taker SHOULD compute `max(redeem fee, cancel fee + punish fee)` and warn or refuse when it
exceeds `floor(lock amount / 4)`.

## 7. Decision rules

**FSM-79 [taker]** Release of the encrypted signature. The taker MUST NOT release it before all
of the following hold: the candidate passed FSM-30; the candidate has `C_X` = 10 Monero
confirmations as reported by a daemon the taker trusts to the degree stated in XMR; the cancel
timelock has not expired; no early refund transaction is seen.

**FSM-80 [safety]** Latest safe release, stricter than upstream. An honest 5.0.4 maker publishes
its redeem only while `T_C - conf(lock) >= M_R`, that is while `conf(lock) <= 18` on mainnet,
about 2 h 50 min after the first confirmation. Upstream takers release at any time before `T_C`.
A release after the maker's cutoff cannot complete the swap with an honest maker and only gives
a dishonest maker an option. A Smirk taker MUST NOT start delivery when `conf(lock) >= 18`
(fewer than `M_R + 1` blocks left) and SHOULD NOT start when `conf(lock) >= 16`. If the cutoff
passes before delivery started it moves to `WaitCancel`. A delivery already in progress SHOULD
stop its p2p retries once `conf(lock) > 18`. A Hermes transaction that was already published
cannot be recalled, so the taker stays in `SigReady` or `SigSent` and keeps watching for the
redeem (FSM-36 to FSM-38).

**FSM-81 [taker]** There is no way to cancel before `T_C`. Until then a taker whose swap cannot
succeed waits (`WaitCancel`). The taker gives up and cancels exactly when `conf(lock) >= T_C`,
after the redeem lookup of FSM-37 and FSM-42.

**FSM-82 [taker]** Refund variant. The choice is fixed at setup by what the maker signed: a
maker that asks for no deposit sends an encrypted signature for the full refund; a maker with a
deposit sends one for the partial refund plus a signature for the reclaim. A 5.0.4 maker sends
one set or the other, never both. If a record holds both, the taker MUST prefer the full refund.
The deposit amount and policy are signaled in the quote and fixed in the setup messages (NET,
SET).

**FSM-83 [safety]** Stricter than upstream. Broadcasting a refund reveals `s_b` to the maker. If
the encrypted signature was ever released for this swap, a reorganization that removes the
cancel transaction lets the maker confirm its redeem instead and then hold both key shares. A
Smirk taker that has released the encrypted signature SHOULD wait for `conf(cancel) >= 3` before
broadcasting the refund, while respecting the deadlines of FSM-112. A taker that never released
it MAY refund at `conf(cancel) >= 1`. In all post-cancel states the taker MUST keep watching for
the redeem transaction and claim the Monero at once if it appears.

**FSM-84 [taker]** A redeem transaction that is only in the mempool is sufficient to extract
`s_a` and proceed to claim the Monero. The taker MUST NOT then also refund.

**FSM-85 [taker]** Reaction when the maker goes silent.

| Maker stops after | Taker observes | Taker does | Outcome for the taker |
|---|---|---|---|
| Setup commit, before the lock is seen | Nothing | Nothing if the lock was never broadcast. If it was broadcast late, as below. | No loss, or as below |
| Lock seen, no Monero lock | No candidate by `T_C`, possibly an early refund | Wait for early refund or `T_C`, then cancel and refund | BTC back minus fees, deposit at the maker's discretion (FSM-107) |
| Monero lock published, fewer than `C_X` confirmations by the cutoff of FSM-80 | Candidate too shallow | `WaitCancel`, cancel, refund | Same |
| Encrypted signature delivered, no redeem by `T_C` | No redeem transaction | Redeem lookup, cancel, watch for a late redeem, refund per FSM-83 | Same |
| Cancel confirmed | Nothing more needed from the maker | Refund | Same |
| Partial refund confirmed | Possibly a withhold transaction | Reclaim after `T_R` | Deposit back unless withheld |
| Punish confirmed | Rejection or no answer to the cooperative redeem | Retry later | All BTC lost unless the maker cooperates |

## 8. Hermes: encrypted signature through a Monero transaction

Added in 4.11.0, enabled by default on makers since 4.11.5. It lets the encrypted signature reach
the maker with no live connection.

**FSM-86 [maker-observed]** Funding and signaling. There is no negotiation and no message that
announces Hermes. A maker with Hermes enabled adds one extra output to its Monero lock
transaction when the swap's BTC amount is at least its configured minimum (default 0.001 BTC,
operator configurable). The default funding amount is 100,000,000 piconero (0.0001 XMR). Support
is signaled only by the presence of that output.

**FSM-87 [maker-observed]** The Hermes wallet. The funding output pays the standard (non
subaddress) Monero address whose public spend key is the taker's key share public key `S_b` on
Ed25519 and whose view key is the shared private view key `v`. Only the taker can spend it (it
alone knows `s_b` until a refund). Both parties can see it.

**FSM-88 [taker]** Decision to use Hermes. During FSM-30 the taker scans the lock transaction
with the Hermes view pair and takes the largest output that has no additional unlock time. Hermes
is used if and only if that amount is strictly greater than 50,000,000 piconero. Otherwise only
p2p delivery is used.

**FSM-89 [taker]** Message and encryption.

1. Message: the 162 byte adaptor signature in its raw byte form (the same 162 bytes as in FSM-58,
   with no length prefix).
2. Blob, 259 bytes: one marker byte `0x7E`, the message length as an unsigned 16 bit
   little-endian integer (`0xA2 0x00`), the message, then zero bytes up to 256 message bytes.
3. Key: Keccak-256 of the 32 byte little-endian encoding of the scalar `v`.
4. Cipher: ChaCha20 with a 96 bit nonce and initial block counter 0, no authentication tag. The
   nonce is 12 fresh random bytes.
5. Payload, 271 bytes: nonce followed by the encrypted blob.

**FSM-90 [taker]** Transaction.

- Input: the funding output selected in FSM-88. It is spendable only when the lock transaction
  has `C_S` confirmations.
- Outputs: exactly two. One of 1 piconero to the Hermes address (this is what lets the maker's
  view-key scan find the transaction). One of 0 piconero to a freshly generated throwaway
  address. Everything else is fee. No change.
- Ring signature and range proof types: the current standard ones (CLSAG, Bulletproofs+).
- `tx_extra`: besides the usual transaction public key (and the dummy encrypted payment
  identifier that two-output transactions carry), the payload split into two "extra nonce"
  fields in order: the first with 254 payload bytes, the second with 17. Each field is the tag
  byte `0x02`, the varint length of what follows, the marker byte `0x7F`, then the chunk. The
  encoded fields are therefore `02 FF 01 7F` plus 254 bytes and `02 12 7F` plus 17 bytes.

**FSM-91 [maker-observed]** Reception. While it waits for the encrypted signature the maker scans
confirmed blocks from its own scan start height with the Hermes view pair, polling every 10 s. For
every output it finds (ignoring outputs with an additional unlock time) it concatenates the
payloads of all extra nonce fields that begin with `0x7F` within the first 1060 bytes of
`tx_extra`. The result must be exactly 271 bytes, must decrypt to a blob that starts with `0x7E`
and whose length field is at most 256, and the message must verify as the taker's adaptor
signature on the redeem transaction. Anything else is skipped and scanning continues. The first
message that verifies is used exactly like one received over p2p. The maker reads confirmed
blocks only, so the Hermes transaction needs 1 confirmation.

**FSM-92 [taker]** Steps and their persistence: `none` to `constructing` (decision recorded);
`constructing` to `constructed` (wait for `C_S` on the lock, build and sign, store the signed
transaction); `constructed` to `published` (publish unless the daemon already knows it);
`published` to `confirmed` (wait for 1 confirmation, re-publish every 120 s if the daemon no
longer knows it). Every step retries without limit with at most 60 s between attempts. Delivery
over p2p runs concurrently and is not skipped when Hermes is funded.

**FSM-93 [taker]** With sufficient funding upstream leaves `SigReady` only when both channels
have completed, but a redeem seen at any time ends delivery (FSM-36). The taker pays nothing for
Hermes: the fee comes out of the maker's funding output.

**FSM-94 [taker]** Hermes is OPTIONAL for interoperability. A 5.0.4 maker listens on both
channels at once and accepts whichever delivers first, so a taker that implements only the p2p
protocol of section 6.2 completes swaps. Such a taker cannot complete a swap if its connection to
the maker fails between the Monero lock and the cutoff of FSM-80. An unused funding output stays
spendable by the taker.

**FSM-95 [safety]** Hermes links the Monero lock transaction to a recognizable follow-up
transaction (fixed 271 byte payload, whole input burnt as fee). This is a privacy cost to
disclose, not a risk to funds.

## 9. Apollo: opt-in encrypted on-chain backup

Added in 5.0.3, off by default, applies only to swaps started after it is enabled.

**FSM-96 [taker]** Apollo is taker-local and OPTIONAL for interoperability. The maker takes no
part in it. The only thing the maker can see is one extra ordinary output in the lock transaction
it reviews during setup (BTC, SET).

**FSM-97 [taker]** What it stores. The backup contains: swap identifier; maker peer identity;
Monero scan start height; up to three Monero receive addresses with their split; the maker's
Bitcoin public key and key share public keys; the shared private view key `v`; XMR amount and
deposit amount; the three timelocks; refund, redeem and punish addresses; the maker's cancel
signature and refund signature set; all fees and the transaction format flag. It does not contain
`b` or `s_b`, which are re-derived from the wallet seed and the swap identifier, and it does not
contain the lock transaction, which is found as the parent of the backup transaction.

**FSM-98 [taker]** Where and how. The lock transaction gets a dedicated output to an address of
the taker's own Bitcoin wallet. The Apollo transaction spends exactly that output and has exactly
one output: a zero-value data carrier (OP_RETURN) holding the blob. Blob layout: version byte
`0x01`, 12 random nonce bytes, then ChaCha20-Poly1305 ciphertext with its 16 byte tag, no
associated data. Maximum blob size 1500 bytes. The plaintext is a compact fixed-width binary
encoding of the fields of FSM-97 that is private to upstream. Its byte layout is not specified
here, because a Smirk taker has no need to read upstream backups.

Keys. The encryption key is SHA-256 of the 32 byte wallet seed followed by the ASCII label
`SWAP_BACKUP_ENCRYPTION_KEY`. It is the same for all swaps of that seed. The per-swap secrets are
derived with HKDF-SHA256: salt is the ASCII string `eigenwallet/bob-swap-keys/v1`, input key
material is SHA-256 of the seed followed by the ASCII label `BOB_SWAP_SECRET_KEYS_V1`, and the
info string is the 16 swap identifier bytes followed by `BITCOIN` (32 output bytes, read as a
big-endian integer and reduced modulo the secp256k1 group order, giving `b`) or by `MONERO` (64
output bytes, read as a little-endian integer and reduced modulo the Ed25519 group order, giving
`s_b`). The view key share is not derived this way. It is random,
and the backup stores the combined view key instead.

**FSM-99 [taker]** Cost. The value of the dedicated output is the fee estimate, taken once when
the swap starts, for a transaction of 6,374 weight units (about 1,594 vbytes, the size with a
maximal blob) at a 3 block confirmation target. All of it is burnt as the Apollo transaction's
fee. The lock transaction also grows by one output.

**FSM-100 [taker]** Life cycle. The Apollo transaction is built and signed before user approval,
stored before the lock transaction is broadcast (FSM-21), broadcast once the lock transaction is
seen, re-broadcast every 60 s until it has 3 confirmations, and abandoned only if a conflicting
transaction replaced the lock transaction and is itself that deep. Recovery scans the wallet's own
spending transactions for data carriers that decrypt under the seed key, rebuilds the record,
verifies every maker signature against the re-derived keys, requires the lock transaction to be
seen, and restores the swap in `BtcLocked`. This is why FSM-27, FSM-42 and FSM-43 look for a
redeem that happened while the state was lost.

**FSM-101 [safety]** A data carrier larger than 80 bytes is not relayed by older or restrictive
Bitcoin nodes, so the backup may confirm late or not at all. A taker MUST NOT present Apollo, or
any equivalent, as a substitute for the local record of FSM-8. The transaction also publicly
marks its parent as a swap lock.

## 10. Maker behavior a taker observes

**FSM-102 [maker-observed]** Before the Monero lock. The maker stores the swap when the taker
commits. It waits 10 minutes for the lock transaction to be seen and forgets the swap if it is
not. It then waits up to 2 hours for the lock transaction to be final (FSM-4). If that fails, or
if it cannot fetch a Monero height or build its lock transaction within 30 minutes each, it
publishes the early refund. After a failed build it does so only if a scan shows that the shared
Monero address has received nothing; otherwise it waits for the cancel timelock. It retries the
early refund broadcast for up to 6 hours and stops if it sees a cancel transaction. If the cancel
timelock expires before it has locked Monero it simply stops.

**FSM-103 [maker-observed]** Monero lock. The maker locks after the lock transaction is final,
subject to a queue that spaces constructions (default 5 minutes apart across all its swaps). One
transaction carries the lock output, optionally the Hermes funding output and optionally a
developer tip output. It never publishes a lock transaction after the cancel timelock expired.

**FSM-104 [maker-observed]** Redeem. On receiving the encrypted signature by either channel the
maker completes and broadcasts the redeem only if `conf(lock) < T_C` and
`T_C - conf(lock) >= M_R`. If the broadcast itself fails it retries (backoff capped at 60 s) and
re-evaluates the condition each time. If the condition does not hold it gives up on redeeming at
once and waits for the cancel timelock. It does not come back to the signature later. An
operator can also force a redeem by hand at any time while the maker holds the signature, so a
taker MUST tolerate a redeem that appears later than the cutoff.

**FSM-105 [maker-observed]** Cancel. When `conf(lock) >= T_C` and the maker has, or may have,
Monero at stake, it broadcasts the cancel transaction itself unless it is already seen, retrying
without limit with at most 10 minutes between attempts. The punish clock therefore starts at
about `H(lock) + 30` whether or not the taker is online.

**FSM-106 [maker-observed]** After cancel. The maker watches for the taker's full or partial
refund, extracts `s_b` from it as soon as it is seen, and sweeps its Monero back after `C_S`
confirmations of the lock. When `conf(cancel) >= T_P` it checks once more for a refund and, if
there is none, broadcasts the punish transaction and waits for it to be final. Punishing is
automatic, not an operator decision.

**FSM-107 [maker-observed]** Anti-spam deposit. The deposit ratio is the operator's setting
(default 0, at most 0.2 of the lock amount, enforced by both sides at setup). Withholding is off
by default and is switched on per swap by an operator command that must arrive before the maker
finishes its Monero refund. If on, the maker broadcasts the withhold transaction right after its
Monero refund has 1 confirmation. The withhold transaction has no timelock, while the taker's
reclaim must wait `T_R` blocks, so a maker that decides to withhold wins. Mercy is a separate
operator command, possible only after the withhold transaction is final, and pays the deposit
(minus fees) straight to the taker's refund address.

**FSM-108 [safety]** The maker holds the taker's signatures for the punish, withhold and mercy
transactions from setup. A maker running modified software can therefore cancel at `T_C`, punish
at `T_P` and withhold a deposit regardless of whether it ever locked Monero and regardless of
the default policies above. The taker's protection is its own timely refund and nothing else.

## 11. Monitoring and wake-up deadlines

**FSM-109 [taker]** What to watch in each state while awake.

| State | Bitcoin | Monero | Peer |
|---|---|---|---|
| `BtcLocked` | lock confirmations, early refund, redeem by ID | scan for the lock output | transfer proof |
| `XmrCandidate`, `XmrSeen` | lock confirmations, early refund | candidate verification, confirmations | transfer proof duplicates |
| `SigReady` | lock confirmations, early refund, redeem | Hermes transaction status | encrypted signature acknowledgment |
| `SigSent` | lock confirmations, early refund, redeem | none | none |
| `BtcRedeemed` to `SweepPublished` | none | lock confirmations, sweep status | none |
| `WaitCancel` | lock confirmations, early refund | none | none |
| `CancelDue`, `CancelPublished` | redeem, early refund, cancel | none | none |
| `Canceled` to `PartialRefundPublished` | cancel confirmations, refund, early refund, punish, redeem | none | none |
| `PartiallyRefunded` to `ReclaimPublished` | partial refund confirmations, withhold, reclaim | none | none |
| `Withheld` | mercy | none | none |
| `Punished` | none | lock confirmations after a fulfilled request | cooperative redeem |

**FSM-110 [safety]** A taker MUST obtain Bitcoin transaction status from sources a single
dishonest server cannot forge in the direction that hurts it: a claim that the early refund or
the cancel transaction "is seen" stops the taker from broadcasting its own cancel, and a hidden
redeem or punish transaction misleads it. Confirmed status SHOULD be checked against block
headers, and "seen in mempool" claims SHOULD be cross-checked or treated as hints that never
suppress the taker's own broadcast.

**FSM-111 [safety]** Dangerous windows for a taker that is offline, mainnet values.
`H_L = H(lock)`, `H_C = H(cancel)`.

| Window | From | To | Length | If the taker is absent for all of it |
|---|---|---|---|---|
| A. Lock broadcast | setup commit | commit + 5 min | 5 min | Swap aborts, no loss. With FSM-23 violated: BTC locked for 5 h and more, fees lost. |
| B. Delivery | maker's Monero lock at `C_X` | `conf(lock) = 18` | at most 17 blocks, about 2 h 50 min after the first confirmation, usually much less remains | Swap fails. Refund path: fees lost, deposit at the maker's discretion. |
| C. Refund | `H_L + 30` (earliest cancel) | `H_L + 173` (last block before the earliest punish) | 143 blocks, about 23 h 50 min | Maker punishes: the whole BTC amount is lost. Monero only through the maker's cooperation (section 6.3). |
| D. Own cancel | the taker broadcasts cancel | `H_C + 143` | 143 blocks | Same as C. A taker that broadcasts cancel starts this clock itself. |
| E. Reclaim | `H(partial refund) + 2` | until the reclaim is final | open ended | Each block of delay is another block in which a withhold can be mined. Deposit lost if withheld. |
| F. After redeem | redeem seen | no limit | none | Nothing is lost. `s_a` stays on the Bitcoin chain and only the taker can combine it with `s_b`. |

**FSM-112 [safety]** Latest safe wake-up per state, as tip heights. `m` is a safety margin for
propagation, fee pressure and block variance. A Smirk taker MUST use `m >= 24` blocks (about
4 h).

| State when the taker went to sleep | Must be awake and acting no later than tip height | Approximate wall clock |
|---|---|---|
| `LockSigned` | before the publish deadline | 5 min after commit |
| `BtcLocked`, `XmrCandidate`, `XmrSeen` (to complete the swap) | continuously awake | until the encrypted signature is delivered |
| `BtcLocked` through `CancelDue`, and `EarlyRefundSeen` (to stay whole) | `H_L + 174 - m` = `H_L + 150` | 25 h after the lock confirmed. Hard limit `H_L + 173`. |
| `SigReady`, `SigSent` | same: the taker cannot know offline whether the maker redeemed | same |
| `CancelPublished`, `Canceled`, `FullRefundPublished`, `PartialRefundPublished` | `H_C + 144 - m` = `H_C + 120` | 20 h after the cancel confirmed. Hard limit `H_C + 143`. |
| `PartiallyRefunded`, `WaitReclaim`, `ReclaimDue` | `H(partial refund) + 2` | 20 min after the partial refund confirmed |
| `BtcRedeemed`, `SweepBuilt`, `SweepPublished`, `ReclaimPublished`, `WithholdSeen`, `Withheld`, `MercySeen`, `Punished` | no deadline | |

Block production is random and can run fast. Deadlines MUST be evaluated in block heights. Where
only a wall clock is available (a timer that wakes a suspended extension) the taker MUST schedule
against the shorter figure of "18 h after the lock confirmed" for the refund and SHOULD wake at
least once per hour from `H_L + 30` until a terminal state or window F is reached.

**FSM-113 [safety]** A taker that cannot stay awake MUST NOT broadcast the cancel transaction
unless it can also stay awake, or be woken, until the refund is broadcast (one confirmation of the
cancel transaction later, three under FSM-83). Broadcasting cancel and then sleeping converts
window C into window D with nobody watching.

**FSM-114 [taker]** A taker that runs in an environment that can be suspended (a browser
extension whose page or worker may be closed) MUST, for every swap past `LockSigned` with the
flag set: persist the record and the next deadline of FSM-112; register a wake-up timer that
survives closing the page; on every wake perform the chain-first resume of FSM-57; and show the
user the remaining time. It MAY additionally export the fully signed cancel, refund and reclaim
transactions to a device of the same user that stays online, to be broadcast at the heights of
FSM-6. Such a device MUST apply FSM-83 and FSM-84 (never broadcast a refund when a redeem is
seen).

## 12. User-facing disclosures

A wallet that offers these swaps MUST tell the user, before the user approves the lock:

**FSM-115 [safety]** Online requirement. The device must stay on and connected from approval
until the wallet reports that the encrypted signature was delivered, typically 30 to 60 minutes
and up to about 3 hours. If the swap does not complete, the device must come back between about
5 hours and, at the very latest, 24 hours after the Bitcoin was locked, to take the refund. The
wallet should aim for 18 hours.

**FSM-116 [safety]** Worst-case loss. (a) If the device is absent through the whole refund
window, the maker takes the entire Bitcoin amount. The Monero can then be obtained only if the
maker chooses to cooperate, and not at all for swaps whose fees exceed a quarter of the amount
(FSM-78). (b) If the swap fails for any reason and the user refunds in time, the user pays the
Bitcoin network fees of the lock, cancel and refund transactions (and of the reclaim), and a
maker that required an anti-spam deposit can keep that deposit out of the user's reach: up to
20 percent of the amount, at the level the offer showed. (c) If the wallet's swap data and seed
are both lost while Bitcoin is locked, nothing can be recovered.

**FSM-117 [safety]** Time to refund. A failed swap returns the Bitcoin no sooner than 30 blocks
after the lock confirmed, about 5 hours, plus two confirmations, and a deposit a further 2
blocks later: about 5.5 to 6 hours in total. An early refund by the maker can be faster but is
the maker's choice.

**FSM-118 [safety]** Privacy and cost notes: the maker learns the refund address and sees the
lock transaction; if Hermes is used the Monero lock is linkable to a recognizable follow-up
transaction; if an on-chain backup is enabled it costs an extra Bitcoin fee and marks the lock
transaction publicly.

## 13. Required and optional features

**FSM-119 [taker]** Summary for interoperability with a 5.0.4 maker.

| Feature | Status | How support is signaled |
|---|---|---|
| Full state machine of section 4 including cancel, refund, early refund detection and punish detection | REQUIRED | not applicable |
| Partial refund, reclaim, withhold and mercy handling | REQUIRED for any offer whose refund policy has a deposit; such offers MAY be declined | quote refund policy and the deposit amount in setup (NET, SET) |
| Encrypted signature protocol (6.2) | REQUIRED | protocol identifier |
| Transfer proof protocol (6.1) | REQUIRED unless the chain scan of FSM-26 is implemented; RECOMMENDED in any case | protocol identifier |
| Chain scan for the Monero lock (FSM-26) | OPTIONAL if 6.1 is implemented with FSM-66 | none |
| Cooperative redeem (6.3) | OPTIONAL, strongly RECOMMENDED | protocol identifier |
| Hermes (section 8) | OPTIONAL | presence of the funding output in the Monero lock transaction |
| Apollo (section 9) | OPTIONAL, taker-local | none, invisible to the maker except for one extra lock output |
| Deterministic derivation of swap keys from the seed | OPTIONAL, RECOMMENDED | none |

## 14. Unknowns and vectors to capture

1. Byte-exact CBOR captures of all three exchanges against a real 5.0.4 maker: the request and
   the one-byte acknowledgment of 6.1 and 6.2, and both variants of 6.3. Confirm the 16 byte
   swap identifier, the array-of-integers form of the adaptor signature and of `s_a`, and the
   `Fullfilled` spelling.
2. The internal order of the 162 adaptor signature bytes (two points, one scalar, one proof of
   64 bytes) and a test vector, to be agreed with the BTC clauses.
3. What a requester observes when the maker drops a request without responding (FSM-69 rule 3):
   stream reset, connection close or the full 60 s timeout.
4. Whether a maker that receives the encrypted signature before it reached "Monero locked"
   really holds it in its slot and uses it later, as the queue size suggests.
5. A real Hermes transaction from mainnet or stagenet: exact `tx_extra` bytes, position of the
   dummy payment identifier field relative to the two data fields, and confirmation that a
   transaction built by a different Monero library (same fields, same split) is accepted by a
   5.0.4 maker. The arbitrary data constants were read from a nearby revision of the Monero
   library, not the exact pinned one.
6. Whether a maker accepts a Hermes payload split differently from 254 plus 17 bytes (the reader
   concatenates, so it should) and whether the 1 piconero output is strictly needed for
   detection.
7. The maker's actual finality settings in the field (FSM-4): how long popular makers wait
   before locking Monero.
8. The exact block at which a 5.0.4 maker's punish transaction is first relayed and mined
   relative to `H(cancel)`, measured on testnet, to validate the hard limits of FSM-112.
9. Relay and fee-bumping behavior of the cancel and refund transactions under the current
   format (BTC): whether a stuck cancel or refund can be accelerated inside window C.
10. Behavior of both sides when the cancel transaction is reorganized out after the refund was
    broadcast (FSM-83), on regtest.
11. Whether any deployed maker runs with withholding switched on by default through an
    out-of-tree change, and how often mercy is granted in practice.
12. Monero daemon trust for the `C_X` rule and reorganization handling of the lock scan (owned
    by XMR, needed for FSM-79).
13. Whether the maker's wormhole addresses (NET) are needed for the reconnect of FSM-60 when the
    maker's public address is under load.
14. The time a mainstream browser keeps extension timers alive across sleep, restart and update,
    which bounds how far FSM-114 can be trusted without a second device.
