# Explicit public stock counterpart cases

Schema 4 of the existing stock maker and taker controllers supports one reviewed
mainnet LTC/WOW case in either offer direction. The controllers default to
an offline public-source check. Both schema-4 execution entries refuse before
private authentication, journals or HTTP until a separately reviewed fixed
budget owner is explicitly admitted. The new ordinary parent profile remains NULL. A matching `--expect-review` digest
selects bytes; it is not that authority. This source change selects no case,
starts no peer and grants no new live spending authorization.

| Offer direction | Stock side | Stock protocol role | Smirk protocol role |
| --- | --- | --- | --- |
| LTC for WOW | Maker | Leader | Follower |
| LTC for WOW | Taker | Follower | Leader |
| WOW for LTC | Maker | Follower | Leader |
| WOW for LTC | Taker | Leader | Follower |

The review retains the schema-2 source, peer, engine, dedicated directory,
addresses, original cutoff, chain-named amounts, fee rates and limits. It adds
`direction`, `stock_side`, `stock_role`, `native_role`, `network`, `protocol`,
`wow_fee_reserve_atoms`, `max_ltc_exposure_atoms` and `max_wow_exposure_atoms`.
Protocol is exactly 7 and network is mainnet. The stock engine remains pinned to
its existing immutable v0.19.0 reference. The HTTP offer projection has no protocol
version field; its checked wire shape alone is not a separate protocol-version
attestation.

Amounts and fee fields in stock offer/bid requests and responses follow offer
order. Reverse database bids store LTC in `amount` and WOW in `amount_to`; the
owning stock serializer reverses those fields for the public response. The
controller validates that actual public shape, reverse flag, exact peer, amounts,
expiry and role-specific state. Received reverse bids become state 30 after
acceptance. An initial taker acknowledgement may be state 29 or the retained
connection-request state 34. Neither proves funding, peer receipt or settlement.

Maker publication and acceptance keep their existing durable separate intents.
The prepared schema-4 taker action uses a new dedicated case slot and writes its
exact bid intent before the only POST; this helper is exercised fundlessly and
is unreachable from the closed schema-4 CLI execution entry. Failed or ambiguous submission retains that intent and
cannot replay. Source, accepted socket ownership, deadline and exact review
remain checked before credential borrowing and request bytes. No generic RPC,
wallet maintenance, refund, balance return or historical reuse is added.

Each chain's current unlocked dedicated-wallet balance must be at most its
explicit reviewed exposure cap, with zero locked or unconfirmed balance. The
funding role also needs its principal plus reviewed fee reserve available. These
checks bound current inventory only: stock chooses its internal actual WOW fee,
and future deposits, external writers and the final outcome are not capped by
this controller. An existing dedicated wallet need not be drained; its actual
exposure must be explicitly reviewed before execution.

A schema-4 taker requires a fresh stock view with exactly one received offer and
no previous bids, active swaps or watched outputs. It needs no historical forward
profile. The reviewed owner must establish the dedicated pinned stock peer and
its public wallet/address/readiness facts through the existing procedures before
execution. Source checks and fundless tests do not establish that live state.

Historical schema-1/2/3 readers keep their original hashes. A current source tree
is not authorized to reinterpret a retained old review. Those operations require
their retained original source checkout. Inert historical tests use generated
exact original controller bytes from canonical commit
`71f44a34e5842b92f7cb0e90ddd744d4a7b7d00d`, with a manifest and unchanged
dependency hashes. Runtime readers never import that test fixture. New tests also
verify that a historical reader refuses the changed current controller.

The owning CI runs the new reverse fixture generator against the exact stock
reference and tests schema 4 alongside the retained historical suites. The
generator uses only in-memory stock tables and its real public serializer;
network, engine construction and operational database access are prohibited.


## Closed ordinary parent scope

`packages/e2e/scripts/basicswap-native-mainnet-leader.mjs` owns the new
`PUBLIC_ADMISSION` alongside the separate original first-leader selection. Both
are NULL. The ordinary profile selects immutable child, maker, observer, lifecycle
and stock-plan bytes, the actual budget/comparison module bytes, fixed interpreters, native product/client evidence,
the existing campaign location and scope, and maximum per-wallet exposure.
It contains no future offer or bid ID. The existing protected-source Phase A runs
before the runtime operation review is constructed. Source readiness is not
runtime case approval, stock health or funding permission.

The canonical runtime envelope is schema 3, kind `ordinary-stock-operation`:
`controller` references exact schema-4 review bytes; `nativeFacts` is a checked
reference or the explicit pre-publication null; `valid_until` is the original
controller review cutoff. A matching review digest selects immutable bytes and
is not independent provenance for caller-authored facts. The owning reviewed
operator obtains the actual Session `publicOrdinaryStockCase()` result and
compares it before admission. No input can enable a NULL parent selector.

| Operation | Required native facts | Durable stock intent |
| --- | --- | --- |
| Stock maker publish, either direction | Explicit null; the offer does not exist yet | `publish.intent.json` |
| Stock maker accept, either direction | Native-inspected exact offer and native submitted bid or reverse intent | `accept.intent.json` |
| Reverse stock taker take | Native maker's submitted offer; no already accepted bid | `take.intent.json` |

The parent validates offer-order terms against chain-named principal and fee
fields, client/source evidence, and exact operation identities. Existing child
source, PID/session identity, private socketpair, durable intent digest and
one-use GO readback remain the boundary. The same child entry uses the existing
accepted-socket runtime and credential borrower. Every operation has at most one
POST, with no reconnect/replay. A maker acceptance must also authenticate its
retained acknowledged publication. Acknowledgements remain explicitly unverified
as settlement; the stock engine retains its ordinary continuation duties.

Before child acquisition, the actual campaign owner reserves each asset's full
reviewed stock-wallet exposure envelope, not just swap principal or an estimated
WOW fee. The child independently checks that the entire current unlocked wallet
inventory fits this envelope, with zero locked/unconfirmed amount. These rows
remain charged after parent close. A budget storage fault revokes operations but
retains the actual writer lease until explicit retirement; unknown child cleanup
cannot silently release that lease. Acceptance reuses the original exact rows.
No company topup or competing writer is authorized. Other company-origin funds,
including the native counterparty principal, require their own accounting.
Stock can consume later external deposits; this mechanism neither fences
third-party donations nor claims a lifetime bound on all future wallet receipts.

## Required custody reconciliation before live activation

A different case that shares either stock wallet identity or the reviewed engine
plan currently refuses `public-stock-custody-reconciliation-required`. This is
missing qualified custody evidence, not released campaign capacity. Reopening a
campaign, reporting a transaction, a stock acknowledgement, a process exit, or an
HTTP health response cannot clear it. Neither profile replacement nor a new
campaign directory is the supported remedy. Positive schema-4 reuse remains an
explicit dependency before activating this lane.

The narrow successor belongs to the existing stock retirement/completed-case
owners, not a new spending proxy. Its reviewed check must bind the predecessor's
exact controller review, case binding, all retained operation intents/receipts,
wallet addresses, engine/profile identity and original campaign rows. It must
perform the owners' existing bounded, query-only SQLite snapshot plus matching
public summary, including full pending-action and prefunded-transaction tables.
An API summary of only active rows is insufficient.

Two positive proof kinds can clear only the wallet/engine exclusion:

1. Strictly unsigned/unbid retirement: no accept/take submission intent, no bid,
   transaction, swap, prefunded transaction or pending action for the case; the
   exact non-auto-accept offer is demonstrably revoked or past the reviewed expiry
   margin. Unknown publication, signing or submission is not this proof.
2. Confirmed terminal reconciliation: exact predecessor bid and role/direction,
   terminal state with no continuation work, all recorded transaction identities
   and the qualified chain/recipient evidence required by that terminal outcome.
   A terminal label alone is insufficient. Refund variants need their own
   concrete proof before being supported.

The resulting receipt must be create-only and reference original bytes. A future
case may consume that exact source-qualified receipt under the actual campaign
lease after fresh readback. The original reservations stay charged, and the old
case retains its one-attempt barrier. The next wallet observation must still fit
its separately reviewed exposure. Same-owner rollback of journals/campaigns and
uncontrolled external writers remain outside this local custody fence.

Existing `archive-basicswap-completed-case.py` and
`retire-basicswap-unstarted-case.py` already implement the bounded historical
snapshot/readback patterns, but their fixed old case/source bindings do not
admit this new schema. We do not relabel those receipts or silently turn them
into a generic terminal verifier. No positive custody-clearance API is exposed
by this tranche.
