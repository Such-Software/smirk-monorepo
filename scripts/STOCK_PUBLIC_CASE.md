# Explicit public stock counterpart cases

Schema 4 of the existing stock maker and taker controllers supports one reviewed
mainnet LTC/WOW case in either offer direction. The controllers default to
an offline public-source check. Both schema-4 execution entries refuse before
private authentication, journals or HTTP until a separately reviewed fixed
budget owner is implemented and admitted. A matching `--expect-review` digest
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
