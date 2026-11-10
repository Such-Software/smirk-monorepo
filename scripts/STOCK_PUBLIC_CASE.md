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
wallet maintenance, refund, balance return or generic terminal reuse is added.

Each chain's current unlocked dedicated-wallet balance must be at most its
explicit reviewed exposure cap, with zero locked or unconfirmed balance. The
funding role also needs its principal plus reviewed fee reserve available. These
checks bound current inventory only: stock chooses its internal actual WOW fee,
and future deposits, external writers and the final outcome are not capped by
this controller. An existing dedicated wallet need not be drained; its actual
exposure must be explicitly reviewed before execution.

A schema-4 taker requires a stock view with exactly one current received offer and
no unexplained bids, active swaps or watched outputs. A source-selected completed
history successor may retain its exact independently reviewed terminal predecessors;
the original current-source closed selector admits no such successor by default.
A new taker needs no historical forward profile. The reviewed owner must establish the dedicated pinned stock peer and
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
| Stock taker take, either direction | Native maker's submitted offer; no already accepted bid | `take.intent.json` |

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

### Closed native exposure precharge

`PUBLIC_NATIVE_PRECHARGE_ADMISSION` is a separate source selection and defaults
NULL. Its reviewed profile fixes four distinct case IDs and roles, native wallet
and backend identity, the two actual native address hashes, chain-named principal,
positive per-asset fee caps and maximum exposures. Each native address must differ
from the corresponding actual stock address. No amount or fee is selected by
default. These are maximum exposure envelopes, not fabricated transfers or proof
of an actual fee.

After an exact profile is independently reviewed and admitted under protected
source, the same stock parent accepts a canonical four-field public review:
`schema`, `kind` equal to `ordinary-native-exposure-precharge`,
`selectionSha256` of the selected profile, and `valid_until`. The fixed invocation
is:

```sh
<absolute-reviewed-node> <absolute-reviewed-source>/packages/e2e/scripts/basicswap-native-mainnet-leader.mjs \
  --review <absolute-review-path> --expect-review <review-sha256>
```

A digest selects exact bytes; it does not itself establish independent review.

Before the first batch write, the parent requires all four stock case IDs to be
unstarted and conservatively checks that the existing cumulative charges plus
all eight native rows plus four times each selected stock per-case maximum fit
the original campaign caps. This can refuse a plan that might fit at smaller
case-specific stock amounts. It then writes the eight positive native-asset rows
in one checkpoint replacement under the existing budget lease. Mixed or changed
batches refuse. A repeated complete exact batch returns reconciliation-only;
failed persistence or readback is unknown until the existing owner safely
reconciles it. No reservations are released or refunded. An expired original
review may inspect and reconcile an already complete batch; it cannot add rows
or authorize a new stock action. Each stock action has its own current review.

The accounting result binds the selected profile, exact review, canonical full
campaign snapshot digest and cumulative totals. Before publish, accept or take,
the parent checks the entire batch and the selected case. Actual native wallet,
backend and source facts are additionally checked for accept and take; a stock
maker publication occurs before native facts exist. The operator must hold native
financial actions until the exact full precharge and separate native admission
are verified. The native signer does not consult this budget: these records are
operational accounting, not a signer-enforced cap, wallet custody proof,
transaction confirmation or settlement authority.

## Required custody reconciliation before live activation

A different case that shares either stock wallet identity or the reviewed engine
plan refuses `public-stock-custody-reconciliation-required` unless its exact
strictly unsigned predecessor is qualified through the successor below. This
clears only continuation custody, not charged campaign capacity. Reopening a
campaign, reporting a transaction, a stock acknowledgement, a process exit, or an
HTTP health response cannot clear it. Profile replacement and a new campaign
directory are not supported remedies. Terminal or ambiguous predecessors still
need their separate positive reconciliation implementation before live reuse.

Reconciliation belongs to the existing stock retirement/completed-case
owners, not a new spending proxy. Its reviewed check must bind the predecessor's
exact controller review, case binding, all retained operation intents/receipts,
wallet addresses, engine/profile identity and original campaign rows. It must
perform the owners' existing bounded, query-only SQLite snapshot plus matching
public summary, including full pending-action and prefunded-transaction tables.
An API summary of only active rows is insufficient.

The two proof categories are distinct:

1. Strictly unsigned/unbid retirement: no accept/take submission intent, no bid,
   transaction, swap, prefunded transaction or pending action for the case; the
   exact non-auto-accept offer is demonstrably revoked or past the reviewed expiry
   margin. Unknown publication, signing or submission is not this proof.
2. Confirmed terminal reconciliation, source-prepared but not live-qualified for schema 4: exact predecessor bid and role/direction,
   terminal state with no continuation work, all recorded transaction identities
   and the qualified chain/recipient evidence required by that terminal outcome.
   A terminal label alone is insufficient. The finite source can compare up to three
   distinct prior roles, retaining their complete rows and charged reservations.
   Refund variants need their own concrete proof before being supported.

The resulting receipt must be create-only and reference original bytes. A future
case may consume that exact source-qualified receipt under the actual campaign
lease after fresh readback. The original reservations stay charged, and the old
case retains its one-attempt barrier. The next wallet observation must still fit
its separately reviewed exposure. Same-owner rollback of journals/campaigns and
uncontrolled external writers remain outside this local custody fence.

Existing `archive-basicswap-completed-case.py` and
`retire-basicswap-unstarted-case.py` already implement the bounded historical
snapshot/readback patterns. Their old case/source bindings remain unchanged;
the unsigned successor below is separate and never relabels those receipts or
turns the completed-case owner into a generic terminal verifier.


## Strictly unsigned custody successor

The source-selected parent may additionally pin `retirementSha256`. Its runtime
operation envelope must then contain `retired: {source, prior}`. The source path
is the existing `retire-basicswap-unstarted-case.py`, not an arbitrary verifier.
Use `prior: []` on the original publication to retain `runtime-owner.json` before
any POST. Missing original runtime evidence cannot be reconstructed from a later
caller assertion. This source remains closed until the parent profile and exact
runtime scope receive independent review.

A prior entry references the exact original controller and parent envelope,
original journal node and every retained journal file hash. The positive case is
only an acknowledged maker publication with no accept, take, lease or unknown
file. It requires the same wallets, source-pinned stock plan and profile, the
exact expired offer, and complete query-only SQLite history. Every old bid,
action, swap continuation, transaction, pending wallet transaction or locked
output refuses. Only the current operation's exact offer and bid may coexist.
There is no terminal-success or uncertain-submission clearance in this tranche.

The actual owned child captures the engine and supervisor metadata and their
three groups from the selected supervisor's child PID list. The fixed lifecycle
starts engine, wallet RPC and inhibitor as session leaders. At the next case all
captured groups and old engine/supervisor must be absent; the genuine successor
engine and supervisor must have started after the old offer expired plus the
600-second margin. The pinned stock receivers reject expired offers, but a live
quiet snapshot alone cannot exclude work admitted earlier. This successor does
not stop, restart or take over any process. Use the owning reviewed lifecycle.
Unknown retirement refuses.

The group fence relies on the exact pinned lifecycle and stock reference. Stock's
prepared PART configuration contains `daemon=0`, retained by the lifecycle;
only PART is engine-managed, and its normal child inherits the engine group.
WOW RPC has its separate owned group, with daemon management disabled. Existing
runtime checks validate the retained configuration. Arbitrary external writers,
configuration replacement and escaped processes outside this cooperative owner
are not claimed to be fenced.

Before GO, the existing source/PID/socket-bound child rechecks the complete old
journal and DB, writes a create-only `<operation>.custody.json`, and sends its
exact digest with the existing durable intent. The parent compares the proof,
actual campaign snapshot, all prior rows and immutable input bytes under its
held lease. Parsed proof JSON is not a bearer permission and cannot authorize a
standalone controller. The readiness projection subtracts only the exact proven
expired sent offers; all other current counters and current offer/bid checks
remain strict.

New reservations may be charged while this reconciliation is pending, but GO is
withheld until it passes. Prior reservations never decrease, including on failed
reconciliation. Original one-attempt intents and receipts remain intact. Known
unsigned reuse requires the new owning child and process/snapshot qualification;
source tests, a quiet endpoint, a claimed terminal label or an old receipt alone
are insufficient. Accepted/take/terminal variants remain separate reviewed work.

### Exact case retry before any operation intent

The ordinary parent retains a separate private, create-only attempt directory for each
case and operation. It binds the unchanged review, original cutoff, source selection,
campaign and both charged reservation rows. A retry requires its latest fsynced,
read-back retirement record: the previous actual child was joined, its entire process
group was absent, child cleanup was clean, no GO was sent, and the operation journal
contained no operation intent or author lease. The exact journal identity and bytes
must still match under the next actual budget lease. A missing writer lock or an
absent intent alone proves none of these facts.

The retry consumes that proof with a new retained attempt intent before spawning a
child. It neither appends nor releases reservations, extends a cutoff, nor retries a
financial operation. Any operation intent, incomplete marker, unknown retirement,
changed source/review, or changed journal refuses. A parent crash before durable
retirement requires separately reviewed recovery. The original maker one-attempt
journal remains the POST barrier; only the authenticated ordinary parent channel can
allow the equivalent strictly unsigned taker journal reopen. Historical taker and
maker runtime bindings remain unchanged. These cooperative local custody records do
not protect against an arbitrary same-UID writer deleting or replacing all history.

### Fresh plan and pre-funding inventory

The retained public observer and its legacy `PLAN_SHA` remain unchanged. Its
`ConnectedOwner` already supports a plan supplied by an independently admitted
owner: it binds the actual profile and supervisor lease, process image and start
identity, and accepted loopback socket. Only the observer's historical CLI and
legacy controller callers enforce that historical plan constant.

Schema 4 now requires the actual fixed child module and current `OwnedStockChannel`,
the identical journal/currentness scope, and the plan digest sent by the source-selected
parent on its existing private channel. Source bytes are read, checked and executed
once. A caller-supplied digest, callback or environment value cannot substitute for
that channel. The legacy schemas retain their original constant comparison.

A separate `PUBLIC_INVENTORY_ADMISSION = null` in the existing parent owns first-use
read-only qualification. Its exact runtime envelope has schema 3, kind
`ordinary-stock-inventory`, source references, peer, engine PID and the original
bounded cutoff. The source selection also requires an immutable `notAfter` cutoff,
checked before reading the runtime envelope or acquiring a lease. It can explicitly
admit both peers of the exact plan and their genuine current owned engine, including
a restarted PID; each runtime review remains separate and cannot outlive that cutoff.
Same-host wall and monotonic checks bound the child read to 30 seconds;
the reported observation must fall within that admitted window. Backward clocks,
expired reads and stale or future results refuse. It needs no invented trade, principal or wallet identity. With a
separately reviewed source selection, the parent holds the existing campaign lease
without reserving rows; the same child and socket owner issue only `/json`,
`/json/networks`, `/json/wallets/LTC` and `/json/wallets/WOW` GETs. Credentials remain
in the existing child-owned authorization path and are sent only after accepted
socket ownership. No journal, financial GO, funding, signing or mutation route is
available. The source selections remain closed here.

The bounded result contains public counters, relay status and wallet amount/address
hash projections. It explicitly reports `financialAuthority: false`,
`custodyVerified: false` and unknown settlement. It does not turn a successful HTTP
request into wallet recovery or independent chain proof. First-use and cold-restart
identity checks are separate operational evidence. The old standalone observer CLI
still admits only its original plan; never alter its constant to inspect a new one.


### Optional existing WOW primary address

A separately reviewed inventory source profile may select the existing WOW
mainnet primary address projection. The ordinary four owned GET responses are
unchanged; the existing WOW wallet-status response already contains the cached
primary address. The child requires the expected-seed assertion and validates
the address as a canonical standard address with the pinned stock codecs. The
parent independently hashes the returned public address. The selection is
absent by default, and an unselected or mismatched channel refuses.

This is a public identity observation, not a private-view-key read, wallet
custody proof, spend authority or chain confirmation. The existing deposit
address may be a distinct subaddress; neither address is generated here.

### Closed stock-leader WOW recipient proof preparation

The stock leader publishes its own WOW sweep. The stock database retains the
sweep transaction ID in the accepted bid's lock transaction row. The existing
wallet interface does not retain the signed sweep bytes there. A future owner
must bind the exact accepted case and lock graph, request that transaction from
its reviewed daemon, and independently verify its canonical hash and block
membership. The daemon wire digest is not a stock-retained signing receipt.

The account-zero primary recipient is distinct from the wallet's public deposit
address. Any eventual private view-key query must use the already accepted
wallet RPC socket, bracket the query with account-zero primary-address checks,
verify the derived public view key against that same address, and observe the
expected-seed and engine identity before and after. Wallet RPC can switch its
open wallet during ordinary stock operation, so a changed or ambiguous scope
refuses. The key is never returned, logged, stored or passed in arguments or
JSON. It may cross only a bounded private pipe to the short-lived, core-disabled
verification process. Clearing byte arrays cannot erase JavaScript or Python
immutable intermediates, so the private owner and verifier must both retire.

The closed stock credit path joins the existing fixed parent and child, the
retained campaign lease, current `ConnectedOwner`, unique owned wallet process,
and accepted-socket `WalletOwner`. The fixed sequence permits at most 16 wallet
and daemon HTTP requests, including Digest challenges, plus three stock wallet
status GETs. The 30-second outer deadline is restored after each stock GET. It
compares the original publication and acceptance journals with the retained
forward claim. It checks the actual
stock lock and sweep row, and accepts an explicit stock sweep destination only
when it equals the verified primary address. It then verifies the selected
daemon's transaction, block membership and owned output commitments. Foreign
output amounts remain unknown. The parent retains the lease if the child or its
whole process group cannot be proven retired.

The connection is SQL query-only. SQLite may open its WAL read/write and perform
normal shared-memory locking and bookkeeping. The reader checks the actual
opened database, WAL and SHM objects and their retirement, within the isolated
cooperative process. It does not claim a general no-write guarantee. Source
selection remains closed. Synthetic tests do not establish a live wallet,
stock operation or genuine native Session capture. The receipt retains false
native-causality, stock-custody, settlement and financial-authority flags. Full
wallet and outstanding-work checks and explicit reviewed evidence are still
required. The verifier accepts only its bounded two-output type-8 wire shape;
other stock sweep shapes remain unknown.


### Optional existing public receive targets

The default inventory envelope and result remain hash-only. A separately reviewed
inventory source profile may explicitly select `receiveTargets: "existing-ltc-wow-mainnet"`.
Only then may a runtime envelope include `expectedReceiveAddressSha256` for exactly
LTC and WOW, copied from the independently observed inventory for that same peer.
The hashes are comparison inputs, not proof that a caller's JSON authenticates itself.

The same four GET responses supply the existing `deposit_address`; there is no
additional request, address generation, configuration reader or seed access. The
actual same-plan `ConnectedOwner` still proves the profile, supervisor, engine and
accepted socket before the existing credential closure. Each address must match its
expected bytes hash and the wallet's expected-seed assertion. Exact pure codecs from
the pinned stock source verify canonical Litecoin mainnet witness-v0 key-hash and
Wownero standard or subaddress encoding and checksum. Only the two prefixes in
the hash-checked stock mainnet parameters are allowed; integrated addresses are
excluded. Wownero uses the same prefixes on test networks, so mainnet scope also
depends on the reviewed plan and engine summary.
The parent independently compares the bounded coin, network, address bytes and hash.

Only explicit target requests return `receiveTargets`. They retain false financial
and custody authority and unknown settlement. A wallet GET can perform the stock
engine's normal cache maintenance; this is not a claim of no internal wallet writes.
No retry or additional GET is introduced. Target disclosure does not authorize a
payment, reserve funds or change either financial selector.

The fundless receive-target test also accepts `--wallet-package <physical-pkg>`
and `--node <node-binary>` to check both formats against the actual production
wallet WASM. This explicit lane requires the WOW preparation export and records
both artifact hashes. It verifies the send parser, then deliberately refuses at
the wrong-change guard before preparation or signing. It is not a funding proof.
