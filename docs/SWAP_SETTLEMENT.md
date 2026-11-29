# Native swap settlement

> Status: draft · Updated 2026-11-08 · Applies to: Smirk native P2P settlement and qualification

This document owns the settlement implementation sequence and admission criteria. [P2P
interaction and recovery](P2P_SWAPS.md) owns wallet behavior; [swap-core](swap-core.md)
owns implemented protocol scope. Public initial settlement authoring remains closed until the relevant
pair, protocol revision and platform pass their complete qualification. Historical
recovery retains its separate qualified source rows. An explicitly selected private
requester test does not enable the public desktop cohort. Release numbers and
compiled settlement WASM do not establish readiness.

## Target and reference

The current interoperability target is BasicSwap v0.19.2 at
`d9313b20fc131251b50a4cf1cbcabeefbb006656`, adaptor protocol 8. The v0.19.0
and protocol 7 material below documents the earlier qualification and retained
historical cases. Those records keep their original reference and do not authorize
a new protocol 8 stock operation. A modern stock operation requires its own
reviewed source, configuration, database and runtime evidence.

v0.3.2 requires native Rust/WASM settlement in both the desktop application and
the browser extension. The local BasicSwap engine is an interoperability and
qualification harness, not a substitute release implementation.

The first complete target is WOW/LTC against an unmodified BasicSwap peer, including
both offer directions and both Smirk participant roles. The current target is adaptor protocol version 8. The earlier protocol 7
settlement remains historical evidence; observing either offer version does not
admit a new settlement operation. Use ordinary Litecoin SegWit outputs and current Wownero consensus.
No Wownero `unlock_time`, FCMP++, Grin NRD, sidechain or new consensus predicate is
required by this target. This does not establish a direct WOW/Grin or WOW/XMR protocol.

The original target pinned BasicSwap v0.19.0 source `277b46b0278f1cc76199f7e847988647a1b36e38`. Its
[ordinary](https://github.com/basicswap/basicswap/blob/277b46b0278f1cc76199f7e847988647a1b36e38/doc/protocols/adaptor_sig.md)
and
[reversed](https://github.com/basicswap/basicswap/blob/277b46b0278f1cc76199f7e847988647a1b36e38/doc/protocols/adaptor_sig_reversed.md)
protocols determine the message and transaction order. Match its ECDSA OtVES and
cross-group key proofs; Grin adaptor operations are a different scheme. Record the
native dependency revisions and build inputs separately from the application pin. Any
reference upgrade requires differential requalification.

The script-chain participant is the **leader** and funds LTC first. The WOW participant
is the **follower** and funds the shared WOW address only after the required LTC
confirmation and recovery checks. Offer maker/taker does not determine funding order.

| Maker offers | Smirk is maker | Smirk is taker |
| --- | --- | --- |
| LTC for WOW | Leader, gives LTC | Follower, gives WOW |
| WOW for LTC | Follower, gives WOW | Leader, gives LTC |

All four cells require qualification. A successful trade in one cell does not admit
another. Start the integrated development case with Smirk as leader making an
LTC-for-WOW offer, then complete the other three before wallet activation.

## Implemented leader path

The optional `basicswap-funded-leader` and `browser-funded-leader` selectors
implement the ordinary LTC-for-WOW maker/leader cell. They retain one original
wallet owner through OFFER, CONNECT/ACK, BID/proof validation, Accept, MSG3 and
recovery preparation. The maker coordinator authenticates incoming candidates
before grouping or admission. Receiving a message cannot start a producer or
fund a transaction. Publication uses fresh consent and exact cached signed bytes.

The settlement capsule retains the fixed LTC contract, cached MSG4/MSG5 and
recovery material. Funding intent precedes broadcast; uncertain results retain
the original bytes. Historical opening permits fixed settlement and recovery
operations with fresh wallet custody, without reopening protocol authoring.
Existing recovery stores require authenticated reads; explicit initialization is
create-only and cannot repair missing or corrupt history.

The product artifact loader, source-owned build admission, App route wiring and
maker coordinator are implemented. Ledger activation, complete recovery navigation,
demonstrated isolated restoration, monitoring and packaged qualification remain
release requirements. Funded follower settlement and the reversed offer cells
are not implemented by the leader selector. Default builds remain closed.

### Maker policy and dispatch boundary

The normal pinned stock LTC-for-WOW maker path captures the selected WOW daemon
height before ACCEPT is materialized, converting its block count to a tip index.
That origin remains associated with the original wallet Session, terminal V3
readback, unsigned reservation and graph. Later policy reads can check progress
within 32 blocks; they cannot replace the origin or renew the owner lifetime.

The application accepts a separate maximum total WOW sweep fee, not arbitrary
settlement JSON. An explicit read approval permits the selected LWS to receive
the ordinary wallet address and private view credential for its current fee
quote. Empty owned-output lists are valid because the maker does not select or
spend ordinary WOW outputs. The policy fixes the actual wallet return address,
quote, cap, origin and funding cutoff. A cap below the negotiated WOW amount is
structural validation, not proof of remaining case budget.

The manager retains the settlement handle and dispatches only closed, explicit
requests bound to the current case and view revision. Source action admission
remains closed. A new maker LTC signature or funding intent requires a complete
current archive, user-selected durable backup save and fresh readback, and actual
wallet-codec authentication. Initial verification binds the exact source, complete native metadata and unsigned
reservation; only the specific observed successors below may follow it. A private backup-ready admission must bind that
evidence to the live original controller before normal informed funding consent.
Inventory, monitoring, chain-window, case-budget and 48-hour refund guards still
apply. After saved-file authentication, private continuity permits exactly one observed
Watch grant and its case/index CAS, readback and checked acknowledgement. The saved
archive stamp is immutable; the observed successor is separate. A genuine acquired
LTC lease must prove that its predecessor is the archived ledger and that acquisition
changed only the fence and revision. Under its already-held locks, two complete
inventory reads must match every other archived component and the observed Watch
successor. No profile lock is reacquired inside that funding lease.

Initial consumption spends this file-associated path before one signer invocation.
The private ledger cursor can follow only this exact signed intent and its Submitted
or Unknown outcome after authenticated readback. Unrelated mutations, uncertain
writes or submission cannot rearm it. The independent Core source/platform release table separates closed initial
public authoring from qualified historical recovery. The private test requester
requires its own exact build selection. No policy row is inferred from this file
association. These source checks do not establish an activated funding path. They neither rewrite
the saved archive nor qualify later MSG5, WOW sweep or refund-state backup barriers.
Unknown funding outcomes permit only the retained exact intent retry.
Complete backup is not required merely to publish ACCEPT in the normal stock flow: stock sends MSG3, then waits for authenticated
MSG4 and the required LTC depth before scheduling WOW funding. This does not
claim recovery for an arbitrary peer deposit made prematurely. Native watch,
confirmation, CSV/MTP and exact-byte recovery checks remain mandatory; missing
release-qualified restore coverage or required operator PoW cannot produce initial
funding binding. No ordinary-wallet WOW signer is introduced by this maker path.

### Ordinary browser and desktop custody

Ordinary maker/leader funding uses separate source-owned initial and historical
support selectors for the browser extension and desktop application. Public
initial authoring selectors are closed. Browser historical support retains its
reviewed source and identity; ordinary desktop historical rows remain closed.
The private desktop requester has a separately selected initial/historical pair. Parsing a policy or presenting runtime metadata grants no financial
authority. Initial policy limits apply to new intent; fixed historical recovery
must remain available independently of those new-trade limits.

Core binds initial admission to the genuine unlocked wallet, native artifact and
wallet module, original reservation, acknowledged watch, and saved archive
readback. The browser path requires its actual persistent MV3 identity. The desktop
path additionally captures a bounded native runtime identity read and the wallet's
actual persistent storage adapter. Lock, session replacement, storage changes or
native runtime replacement retire that context. A copied context or UI assertion
cannot substitute for the Core-owned association. Build-time aliases select the
platform implementation; browser fallback code cannot capture a desktop context.

Desktop application identity, version, main-window label and bundle type are
routing checks. In particular, Tauri's macOS `app` result does not prove packaging
or signing. A compiled frontend or modeled native IPC test does not qualify a
signed desktop artifact. Each platform still requires actual packaged lifecycle,
backup, cold recovery and complete role/direction qualification before activation.

The forward WOW-paying follower has distinct browser and desktop initial and
historical source selectors. Public initial authoring is closed; qualified browser
historical support remains separate. Core accepts funding only after its
actual native requester consumes a one-use origin tied to that exact actor and
protocol parent. Core rechecks the retained wallet, backend, artifact and initial
limits before new signing. The original owner's continuation uses separately
selected historical support without new-trade limits. Cold recovery retains its
own existing source admission. Desktop follower custody has its own
wallet-bound context and uses the fixed desktop storage and runtime adapter.
Runtime identity routes to a reviewed source row; it does not prove package
signing, packaging, a complete swap or a particular chain's accumulated work.

### Encrypted recovery snapshots

The original settlement handle can export an encrypted prefunding archive of at
most 32 MiB. Export requires full wallet custody, explicit confirmation and
password, an acknowledged WOW watch, unchanged complete native metadata and a
genuine unsigned LTC reservation. It captures the ledger, installation marker,
address book, recovery catalog, settlement ciphertext and released protocol record
under a profile lease. Wallet-owned codecs authenticate the complete associations.
Source identifiers record the admitted native build and actual initialized wallet
module; they confer no restoration or funding authority.

Create-only restore primitives stage the original encrypted keystore and import
authenticated records into a quarantined target. They preserve recorded genesis,
revision and fence values, refuse occupied application stores, and retain partial imports
after uncertainty. Captured local-area emptiness is distinct from whole-profile,
session and process isolation. An authentic older archive remains historical
state and cannot authorize new funding or an unfinished signing round.

The create-only import and read-only restart primitives are implemented. Full R0
import, a cold process restart and R1a historical-native verification remain release
qualification for each admitted source, schema, artifact and storage-platform tuple.
Normal browser and desktop users do not operate that qualification subprocess, and
an external original-host evidence bridge is not a per-case product requirement.

Each case instead requires the current original Ready archive and its durable
save/readback and authentication checks before a private backup-ready admission can
exist. The product admission and its runtime evidence are still missing. Synthetic
product evidence demonstrates authenticated original-maker archive export using an
IDB-backed local adapter. Privileged cold restore and storage-platform qualification
remain pending. Source compilation or a
decoded archive alone satisfies neither gate. Historical restored actors never mint
initial funding capability, new preparation entropy or an unfinished signing round.

### Wallet WOW spend storage

The wallet WOW ledger format covers encrypted, bounded input plans, preparation
recipes, exact signed transactions and broadcast attempts under a wallet-specific
namespace.
Enrollment requires an acknowledged installation marker, sealed genesis and exact
readback. Missing, corrupt or orphaned enrolled state refuses spending. A positively
absent ledger permits the existing ordinary-send path while installation remains
closed. The generic tip sweep rejects the current wallet's spend-key identity,
including equivalent scalar encodings.

The optional `wallet-wow-spend-preparation` wallet module implements bounded
transaction preparation, exact signing and authenticated validation. The Core
ledger commits and reads back preparation and signing phases before exposing
results. Reopening a Signed row validates its cached transaction instead of
signing again. The synthetic browser case exercises an actual cold process
boundary with an isolated wallet and retained ledger.

These checks do not activate ordinary sends or follower funding. Protocol
reservation acknowledgements, current owned-input evidence, production storage
qualification and complete recovery remain separate requirements. The synthetic
case establishes neither mainnet input ownership nor consensus inclusion.

The closed ordinary recovery path lists authenticated wallet rows and requires an
explicit gesture before releasing an unsigned reservation, continuing exact
preparation or signing, broadcasting a cached signed wire, or checking a prior
submission. A preparation interrupted before the durable signing phase may be
released only for an ordinary wallet row. A submitted or conflicting wire must
match locally parsed transaction and block membership data from the selected
backend. Each later admission checks that source again; missing evidence or a
changed chain view remains unknown. This does not verify network chainwork or
independently validate a conflicting transaction's ring signature. Controlled
unsigned rows still require their original owner. The ledger retains at most 256
operations and has no qualified compaction path; once full it refuses new payments
without discarding saved history. Production storage qualification and actual
crash-reopen testing remain required before enabling ordinary WOW ledger
installation or the ordinary producer.

### Chain-view trust

Native settlement relies on the selected backend's honest chain view. The wallet
checks raw transaction identity, contracts, output ownership and amounts. LTC
verification includes Merkle branches and linked median-time windows; WOW depth
uses supplied block and tip metadata. These paths do not independently establish
PoW, cumulative chainwork or canonical consensus membership. Route identity,
endpoint generation, anchors and freshness bind a source, not its truth.

A backend colluding with the counterparty can fabricate confirmation metadata
for a valid but unmined or conflicting WOW deposit. Consistent fabricated evidence
can satisfy deposit and MSG5 checks and induce a freshly consented LTC claim
authorization. Keeping spending keys in the wallet does not remove this dependency.
The separate public reconciliation fixtures do not establish native verification
properties that the product does not implement.

A dedicated funded case must independently observe the canonical LTC lock,
unspent state, six confirmations and CSV median-time margin, plus a
consensus-accepted joint WOW deposit with ten confirmations immediately before
MSG5. Completion requires independent claim and intended sweep receipts with
fee accounting. Such a case tests operation with honest sources; it does not
establish resistance to a malicious backend.

### Active messages and refund timing

Funded MSG4 and MSG5 use the reference's 172,800-second active-bid lifetime.
Wallet, original authoring, peer-semantic, short approval and initial funding
deadlines remain separate. Cached messages are never re-signed to extend expiry.
The nonfunded private lock-spend preparation selector retains its one-hour
prototype lifetime.

Initial funding requires more than 11,400 seconds remaining on both cached
messages and a canonical decoded time-based CSV delay above 15,000 seconds.
Included-lock retries also require that remaining CSV margin against freshly
verified source median times. These are admission allowances, not proof-of-work
confirmation guarantees. Existing release guards retain their separate one-hour
margin. Historical observation and fixed recovery remain available after the
initial funding cutoff.

The first qualification requests a 172,800-second refund delay, encoded by BIP68
as 173,056 seconds. Eligibility is measured against the current tip's median time
for inclusion in the following block. Confirmation counts apply to the actual
included transaction, not the earlier broadcast-eligibility tip.

## Implemented follower preparation

The optional `basicswap-owned-follower` selector retains the original requester
through proof exchange and committed refund preparation. It authenticates and
retains MSG4, then processes MSG5 into a durable Started/Signed LTC claim under
the same encrypted V4 checkpoint and owner. Exact retries reuse the cached claim;
they do not invoke a second signer or reserve fresh protocol entropy.

Historical MSG4 and MSG5 reads require the original read-only messaging verifier.
The verifier decrypts each signed frame and compares its complete payload with
the stored transaction fields. An encrypted checkpoint or a matching frame hash
alone does not establish that association.

The signed claim remains private because publishing it can release the shared
WOW spending secret to the leader. The public result contains identifiers and
digests with `fundingReady:false`. WOW input reservation and funding, confirmation
tracking, claim release, the remaining recovery paths and application activation
are not supplied by this preparation path. Synthetic tests do not qualify a
funded follower trade, restored wallet or packaged release.

## Public LTC reconciliation fixtures

`packages/e2e/fixtures/basicswap-ltc-reconciliation-v2.py` provides pure bounded
legacy/SegWit decoding, transaction identity, input-derived fees, intended P2WPKH
destination matching and Merkle plus Litecoin scrypt header checks. Callers supply
the exact reviewed transaction, destination and trade amount. Missing previous
transactions leave fees unknown. A stored or presigned transaction identifier
does not establish broadcast. Matching a trade amount does not validate the
contract script; a local destination assertion does not independently prove
wallet custody. Header PoW and a Merkle branch do not establish canonical chain
membership or cumulative chainwork. No result marks a swap settled.

The library performs no I/O and contains no case identifiers, endpoints, custody
or live database adapter. Operational wrappers must independently bind their
source, peer, case and public inputs. Existing admitted wrappers remain immutable;
this reusable extraction does not replace them during a funded case. Raw decoded
scripts and witness data stay in memory and never enter the public projection.
The v2 reader accepts duplicated-right siblings for odd-width Merkle levels.
The original reader remains byte-identical for historical wrappers that pin it;
their reviewed dependencies and authority are unchanged.

Portable tests run through `test:basicswap-suite-guards`. The separate
`basicswap-ltc-reconciliation-reference.py --reference <checkout>` lane is required
in the existing reference compatibility CI job. It refuses a missing, dirty or
wrong pinned reference, source hash mismatch or missing dependency; it has no
skip/fallback path. It compares actual upstream constructors/parsers and the
public Litecoin block 29255 PoW fixture. These are fundless evidence checks, not
mainnet, recovery, packaged UI or overall settlement qualification.

## Public WOW reconciliation fixtures

`packages/e2e/fixtures/basicswap-wow-reconciliation.py` provides pure bounded
projections of daemon transaction assertions and a cached incoming wallet receipt.
`assert_wow_receipt` requires caller-bound lock and sweep IDs, the reviewed primary
wallet address hash, the trade amount, a confirmation floor and separate fee
ceilings. It checks both supplied primary-address observations, the exact incoming
sweep row, unlocked status, matching inclusion height, reported sweep fee, and net
received amount plus sweep fee. A deposit subaddress is a separate identity and
must not substitute for the intended primary recipient.

Absent transactions or recipient records remain unknown. Explicit null, malformed
scalars, ambiguous matches, outgoing rows, pool-only inclusion, double-spend reports
and exceeded bounds refuse. The strict receipt assertion also rejects a daemon
response marked untrusted; its raw projection still preserves that flag. Returned projections contain no raw transaction JSON,
addresses, notes, payment IDs or private fields. Portable tests run through the
existing `test:basicswap-suite-guards` lane without wallets, databases or network.

The library does not perform RPC calls or prove their order, authenticated owner,
freshness or exclusivity. Callers must bind those properties and bracket a cached
`get_transfers` read with `pool=false`; the helper cannot establish that an external
collector did so. Daemon inclusion, fee and transaction-hash assertions are not
independent canonical-chain proof. Private lock value, key-image spend linkage,
wallet custody, spendability and whole-swap settlement remain unverified. No
result grants financial authority or changes an admitted operational reader.

## Transaction graph

Let `Kal` and `Kaf` be the leader and follower LTC keys, in that order. The negotiated
relative sequences are `lock1` and `lock2`. Names below describe protocol roles, not
wallet accounts.

| Transaction | Spends | Output or condition |
| --- | --- | --- |
| LTC lock | Validated wallet funding inputs | P2WSH `2 Kal Kaf 2 CHECKMULTISIG` |
| LTC refund | Lock output, sequence `lock1` | P2WSH conditional refund script |
| LTC success | Lock output, sequence 0 | Agreed follower destination |
| Leader refund-spend | Refund output, sequence 1 | Agreed leader destination, cooperative branch |
| Follower swipe | Refund output, sequence `lock2` | Agreed follower destination, delayed branch |
| WOW lock | Follower wallet inputs | Exact negotiated shared-address deposit |
| WOW sweep | Verified shared-address outputs | Agreed recovery or settlement destination after key recovery |

The refund script is `IF 1 CSV DROP 2 Kal Kaf 2 CHECKMULTISIG ELSE lock2 CSV DROP Kaf
CHECKSIG ENDIF`. Child LTC transactions are version 2, locktime zero, one input and one
output. The success fee is the refund fee plus the pinned reference buffer, 12 atomic
units. Preserve reference rounding, weight estimates, key order, witnesses and BIP143
SIGHASH_ALL digests. Validate negotiated terms independently of bytes received from the
peer. A transaction hash alone is insufficient.

On success, the follower decrypts the leader's OtVES using its WOW key share. The
published completed LTC signature lets the leader recover that share and sweep WOW. On
refund-spend, the leader decrypts the follower's OtVES using the leader's WOW share;
publication lets the follower recover that share and sweep WOW. The delayed follower
swipe supplies LTC compensation but does not itself release the other WOW share.
Optional peer cooperation is a separate recovery path and cannot be assumed.

`lock1` ages from LTC funding confirmation; `lock2` ages from refund confirmation. The
successful claim does not expire at `lock1`: it competes until the lock outpoint is
spent. Before releasing a refund-spend signature, require a confirmed refund,
satisfaction of its one-block CSV and a conservative reorganization policy. Negotiate
conservative funding/release margins and test their actual chain-time semantics. The
pinned reference uses a one-hour release margin; accelerated block-lock tests alone do
not qualify median-time-past boundaries.

The graph does not guarantee that WOW always returns to its original owner. Some failure
paths require timely LTC recovery or compensation. Record the asset, amount, fees,
eligibility evidence and deadline for every terminal or recoverable outcome. Do not
present compensation as an original-asset refund.

## Implementation milestones

| Milestone | Deliverable | Required evidence |
| --- | --- | --- |
| 1. Public LTC graph | Exact scripts, unsigned child transactions, sighashes and strict validators | Native/WASM checks; byte-identical comparisons with real pinned upstream constructors; adversarial graph mutations |
| 2. Signing and key linkage | Reference-compatible OtVES, DLEAG, canonical key/scalar validation and extraction | Positive/negative differential vectors; malformed proofs; canonical encoding; independent protocol review; reproducible dependency build |
| 3. Durable funded state | Typed protocol transitions, encrypted recovery records, inventory reservations and idempotent effects | Failure at every persistence/signing/broadcast boundary; concurrent writers; rollback/restore and uncertain-broadcast reconciliation |
| 4. Full peer and chains | Unmodified BasicSwap plus LTC/WOW mainnet observation and Smirk adapters | Both roles and offer directions; real transaction acceptance, confirmations, key release, WOW sweep and balance/fee reconciliation |
| 5. Wallet lifecycle and UI | Take/publish flows, durable progress/recovery views and qualified monitoring | Exact packaged clients; popup/worker/browser/desktop lifecycle; locked-wallet behavior; accessibility and informed funding review |
| 6. Pair admission | Explicit reviewed activation for one qualified protocol/pair/platform tuple | Complete release result and recovery evidence; unsupported tuples remain closed |

The pinned C crypto implementation is a compatibility reference. Its secret
signer/prover paths contain secret-dependent control flow and variable-time scalar
operations and remain outside wallet custody. Product secret producers use the
separately gated [OtVES](../crates/swap-core/src/basicswap/otves_arithmetic.rs) and
[DLEAG](../crates/swap-core/src/basicswap/dleag252_primitives/producer.rs) Rust
arithmetic, selected by the [Cargo feature map](../crates/swap-core/Cargo.toml).
Their fixed source schedules and zeroizing lifetimes do not establish compiled
constant-time execution or complete erasure. Secret-bearing wallet use requires
independent review of the exact product producer and its threat model. Native/WASM
compilation and matching proof bytes do not replace protocol, custody and
durable-state qualification.

Milestones 2 and 3 may develop in parallel after their shared transcript contract is
reviewed. No signing response or funding effect may bypass durable-state requirements. A
pure graph validator accepts a supplied public prevout; it does not establish wallet
input ownership, chain inclusion, maturity, available inventory, signature validity or
safe funding.

## Durable authority and recovery

The funding gate binds an immutable graph hash and terms revision, exact owned LTC
inputs/change with established nonmalleability, and a fee reserve. It requires validated
terms, the complete pair-specific recovery graph, required counterparty
signatures/proofs, current chain observations, reserved inventory and committed
encrypted recovery material. Fresh wallet authorization must bind amounts, assets, fee
bounds, destinations and policy. Publishing an offer or acknowledging a route grants no
spending authority.

Each funded record binds wallet/network scope, reference/protocol version, role,
offer/bid identifiers, peer keys, full transcript digest, transaction bytes and
identifiers, expected outputs, fee policy, chain observations, recovery transactions,
key material and durable effect receipts. Secret-bearing types must redact Debug and
logging output and erase owned buffers when released. Retain these records independently
of offer expiry and discovery settings.

Persist the transcript, signing context and single-use reservation before computing a
signing response. A crash after reservation consumes that round. Commit the result,
nonce-consumed marker and exact outbound bytes before release. Persist an immutable
effect intent before an irreversible broadcast. A retry returns the exact prepared
bytes. A timeout or lost reply is an uncertain result: query the chain and retained
intent before replacement. Do not release a funding reservation merely because
broadcasting timed out. Any uncertain durable write invalidates the active engine handle
until reopen and reconciliation.

Checkpoint comparison protects concurrent local writers; encryption alone does not
detect an authentic old backup or coordinate cloned devices. Restore enters
recovery-only mode: use recorded exact messages and authorized recovery transactions,
rescan chains and quarantine ambiguous signing rounds. No unfinished interactive
signature or new funding is authorized by restoration. Full resumption requires a
separately reviewed non-rollback authority or a proved transfer that fences the old
signer, with explicit availability assumptions. Do not claim rollback protection from a
local sequence counter. A fresh random epoch isolates new work; it does not certify
missing history for an existing signing key. Never reuse a multiparty nonce after
uncertain publication. A restored transcript must not authorize a new signature
challenge with old nonce material. The ordinary wallet seed is not a substitute for
active-swap recovery records. Require release-qualified restore coverage and a saved, freshly read back and
authenticated current archive for each case before funding.

## Observation and availability

LTC observation needs the raw transactions, script history, inclusion proof and
validated header/tip policy, funding prevouts, fee information and exact witness
signature used for extraction. State whether header-chain validity is checked locally or
supplied by an explicitly trusted node. Proof syntax alone does not authenticate its
chain view. Define reorganization depth, confirmation margins, endpoint disagreement and
replacement behavior. A relay ACK is not chain evidence.

WOW observation must identify the particular shared-address deposit, recompute its
ownership and amount/commitment, check its actual unlock restrictions and required
maturity, and follow its confirmation/reorganization state. Ordinary LWS balance or
aggregate scan height cannot establish all these predicates. The current unspent-output
DTO lacks explicit transaction identity and unlock metadata; specify the additional
evidence and verify it client-side before using that interface for settlement.
Disclosing the shared private view key to LWS is an explicit privacy trust choice.
Endpoint omission and chain-tip trust remain observation assumptions even though
spending authority stays client-side. Register scanning before funding and retain an
explicit restore boundary without rewinding ordinary wallet accounts.

The foreground messaging worker is not an available deadline monitor during browser
suspension or application exit. Initial funded platform admission must name a tested
monitoring arrangement, its availability assumptions and recovery windows. A desktop
process that must remain open must say so. Any delegated watcher receives only narrowly
preauthorized effects, never general spending authority. Do not claim browser background
availability until it is tested.

## Local desktop execution

The controlled desktop qualification harness may reuse the pinned full BasicSwap
engine in a dedicated local process. Its database, coin interfaces, action queue,
chain watchers and recovery procedures remain intact. Smirk controls only named,
bounded operations through a native adapter. The engine uses dedicated local swap
wallets, never the Smirk master seed or a server-held signer. The adapter and its
activation remain disabled until their source and funded lane are qualified.

This route establishes upstream-engine interoperability. It does not clear the
native DLEAG/OtVES implementation gate or qualify native browser settlement.
The native Rust/WASM implementation continues independently. A local engine must
remain available after the UI closes; stopping or upgrading it with unresolved
funds requires retained recovery state and a tested resume procedure.

Bind each case to the selected Smirk backend identity and URL. A backend label
alone proves no use of that backend's data providers. Initial funding, destination
ownership, final receipt and balance reconciliation must exercise the actual
selected Smirk wallet before that backend combination is qualified. Engine RPC
observations and Smirk LWS observations retain their separate trust assumptions.
Relays are configured explicitly, independently of backend selection.

The native adapter persists exact command intent before each mutating request.
Unknown submission or a failed receipt write quarantines that operation. It must
not repeat a create or accept request based on an HTTP timeout. Offer publication
cannot imply automatic acceptance, renewal or a funding mandate. An explicit
per-case mandate bounds the assets, amounts, role, counterparties, destinations,
expiry and fee policy. API fields cannot independently attest source revisions,
dedicated custody, total fees or chain network. Required evidence remains unknown
until the owning native/operator admission establishes it.

The desktop UI exposes one reviewed case at a time. The review identifies the
network, counterparty messaging address, wallet/backend scope, exact amounts,
dedicated-wallet exposure, advertised fee rates and command/admission expiries.
Approval binds that complete view, operation and target identifier. Replacing
handlers, changing terms or refreshing status requires renewed approval; delayed
responses cannot replace a newer case. Expiry closes new commands and does not
cancel offers, refund funds or stop recovery. Peer terminal reports remain claims
until independent chain and balance reconciliation.

New native Maker publications require a reviewed `selected_fee_rates` pair in
atomic units per kB, positive and no greater than the separate LTC/WOW ceilings.
The public review displays the requested rates before publication. Incoming
Taker offers remain constrained by the ceilings, not these selections. Pinned
BasicSwap honors the from-asset override but ignores `fee_rate_to`; returned own
offers must match the selected from rate and remain within both ceilings. The
requested to rate is not a guarantee of the returned rate or total fees.

The optional pair is omitted when absent, preserving legacy mandate bytes,
review/profile hashes and journal bindings. Legacy cases remain readable for
observation and recovery; missing selections close new publication before probes
or intent. Do not add selections to an enrolled case, rewrite its journal or
replace its running binary. Newly reviewed selected rates bind a fresh review,
profile and journal context. Older binaries do not accept the added field.

The desktop bridge installs only when the named native capability reports exact
availability. Constructing a handler does not open a case or access a peer. The
browser extension has no default local-engine adapter. Native custody must retain
pending command results, quarantines and recovery independently of panel lifetime.

The default-off `local-swap-engine` desktop feature currently supports macOS.
The bundled main wallet window may invoke availability, open, command and refresh
only. It supplies public wallet/backend selection and case/review bindings, never
paths, credentials or admission assertions. The native worker retains controller
and journal ownership for the application lifetime. No close or enrollment IPC
is exposed.

A fixed private profile and non-synchronizing Keychain seal bind the reviewed
case. Before sending HTTP bytes, the native transport verifies the reviewed
process lifetime and executable, then matches its accepted TCP socket to the
actual connection's endpoint tuple. The full command deadline includes peer,
mandate and admission expiry and is checked after connection and native guards,
immediately before writes. Unknown socket ownership refuses without sending
credentials. These checks do not establish imported Python source, exclusive
wallet custody, bounded balances, recovery backups or supervision; those require
the separate reviewed local enrollment procedure. A profile's presence is not
funded readiness. Whole-backup rollback and cloned cases are not fenced by the
local lease alone.

The independent `local-swap-enrollment` feature builds the native
`smirk-local-swap-enroll` operator tool. Default check mode reads the bounded
public manifest and measurable process/binary metadata without opening custody
storage or Keychain. Fresh apply requires the exact reviewed digest and an
inherited credential descriptor. It fsyncs public intent before insert-only
Keychain storage, verifies the seal and publishes the profile atomically without
replacement. Explicit resume retains the original admission and profile bytes;
it accepts no credential, creates no replacement key and refuses an absent seal.

Enrollment binds operator assertions about custody, funding, connection modes,
backups, budget allocation and supervision. It does not establish those facts.
The giving-wallet observation must cover the amount plus allocated source fee
within dedicated exposure. Only local daemon modes require local daemon binaries;
Particl and WOW wallet RPC remain required. No financial operation follows from
enrollment itself. One active case is supported per application-data directory.
Engine restart invalidates its sealed process lifetime; enrollment resume cannot
rebind that process. Native UI recovery after engine restart and routine case
replacement require separate implementation and qualification.

A stock maker can publish an offer before a native wallet has received it. At that
point there is no native trade case. Ordinary public-case facts become available only
from the retained native owner and its verified offer, and do not admit a budget,
signature, publication or financial action. A later stock acceptance still needs the
separately admitted intent bound to the actual native bid and owner.

The separate default-off `local-swap-operator` feature composes enrollment and
engine control in that same executable. Its named `operator take` action binds
one exact reviewed stock offer and retains the controller while observing the
resulting bid. Default check reads public profile data only. Native open rechecks
the expected case and review before Keychain access. `operator observe` requires
an existing recovery-only case. Exit, watch expiry or lost output does not cancel
the engine; an uncertain command is not retried. Enroll and operate with one
unchanged final executable. Source qualification does not establish actual
Keychain authorization, wallet readiness, GUI behavior or settlement.

`scripts/retire-basicswap-unstarted-case.py` is a separate, default-closed
retirement lane for a reviewed case without a financial bid. It does not replace an
executable underneath its enrollment. Default `--check --review <file>` validates
bounded public evidence offline, with no API authentication, live database reads,
Keychain access or journal writes. It does not attest live readiness. Explicit
`--execute --expect-review <sha256>` additionally requires unchanged peer engine
and supervisor lifetimes, dedicated profile inodes, identity inventories and
capital, zero complete offer/bid/action history on both live databases, and zero
reported swap/offer/bid/watched-output summary counters. Unavailable facts refuse.
It reads only the reviewed GET endpoints through the existing accepted-socket
owner guard. The original refused offer's completion time plus its original TTL
and another 600 seconds must have elapsed. Historical financial expiry remains
unchanged; retirement has its own bounded admission and conveys no command or
financial authority.

Schema 1 requires exactly the four acknowledged enrollment files and no command
directory, with the empty histories described above. The operator must quiesce native launches. The helper holds
the existing enrollment lock read-only and checks same-user kernel executable
paths before and after the move. One optional exclusion can identify the exact
released v0.3.1 production app at `/Applications/Smirk Wallet.app`. It requires
matching executable and plist hashes, the production application identifier,
and a public reviewed admission binding release provenance, archive-member
identity and retained source evidence showing no qualification author code.
These bindings are rechecked at every census. The review also binds the
`/Applications` directory inode. Only the two fixed production-artifact reads
allow its standard root-owned, admin-group 0775 installation boundary. Retained
directory FDs, strict nonwritable children and leaves, before/after metadata and
exact hashes protect these reads; shared file guards remain unchanged.
A plist or filename alone never
admits an exclusion; qualification author paths and hashes cannot overlap it.
Artifact-to-source correspondence relies on the reviewed release provenance,
not an independent reproducible build. No application is stopped or contacted.
The helper fsyncs a new deterministic sibling retirement
intent before one kernel nonreplacement rename of the entire native root into a
deterministic sibling archive. It then verifies the original directory and file
inodes and hashes. It never rewrites original enrollment files, reads or deletes
the old Keychain entry, changes stock state, or releases budget reservations.
Any uncertain phase leaves the slot, intent or archive for reconciliation.
Duplicates cannot rename again. Explicit `--recognize --expect-review <sha256>`
can only inspect an exact retained move, including one without a completion
receipt; it cannot restore the root or grant authoring. An incomplete pre-rename
intent has no automated retry path.

Schema 2 is an explicit pre-bid refusal lane. It binds the acknowledged stock
publication, exact offer ID and terms, and a separately reviewed execution-order
receipt establishing refusal before native command intent or bid submission.
The receipt pins the operator, engine and wire source plus retained launch,
exit, stdout and stderr evidence. The later of the two exact reviewed peer expiries plus 600 seconds must
have strictly elapsed. Each peer view binds its own creation and expiry times
and the persisted amount-negotiable integer, with at most 600 seconds between
creation timestamps. Relay and local timestamps are never normalized. A true
amount-negotiable flag does not relax the exact full-amount minimum bid check. Both complete databases must contain exactly that one
offer, matching public identities, amounts, protocol, lock terms and fee bounds;
all bids, actions, transactions, prefunded transactions and XMR swaps must be
absent. Current summary activity remains zero except the maker's one historical
sent offer. No database record is removed or marked inactive.

This lane permits exactly one case journal directory with reviewed `checkpoint`
and `lock` hashes and inodes. It holds both enrollment and journal locks, and
archives those bytes with the enrollment unchanged. It neither decrypts the
checkpoint nor infers an authenticated empty history from its size or contents.
The execution-order review and fresh complete peer history are separate evidence;
the archived journal remains opaque and uncertain, with no resume authority.
Default check still refuses before any auth or network operation when these
public bindings, inventory or expiry conditions are absent.

A separately reviewed stock-maker schema 3 may bind one completed schema-2
retirement through `case.retired_offer` source, review, intent and completion
references. It requires new case and review IDs, unchanged economic terms,
identities, process lifetimes and deposit bindings, and rechecks the archive.
This history admission changes only the historical sent-offer baseline by one.
Before publication it requires exactly the expired offer and no bid or swap
history. Before acceptance it additionally permits only the new explicitly
reviewed offer and bid, with its one XMR swap row, and no transaction, prefunding
or action records. The existing live offer/bid checks still apply. Schema 2
maker reviews retain their original empty-history behavior. Another retained
expired offer requires a new reviewed source extension; this is not a generic
history allowlist or an automatic case-retry mechanism.

These checks depend on cooperative launch quiescence and the reviewed dedicated
peers. They do not atomically fence the running stock databases, arbitrary
same-owner launch, renamed executable copies, filesystem rollback or root
privileges. Unreported watcher types are not attested. Original files and the
retirement archive remain private local data. New enrollment requires a separate
new case, review, Keychain account and conservative reservation; it is outside
this helper. Synthetic tests use disposable public fixtures only:
`node --test scripts/__tests__/basicswap-unstarted-retirement.test.mjs`.

Controlled funding has an optional pre-broadcast boundary in the existing send
handler. A fresh durable admission must precede signing; a fresh prepared record
must retain exact signed bytes, local transaction identity, inputs and public
spend context before one submission. Wallet, provider, asset, backend and deadline
bindings are checked again before submission. Unknown outcomes retain the intent
and prevent success history. Ordinary sends retain their existing behavior when
the controlled option is absent.

`scripts/fund-basicswap-from-smirk.ts` provides a separate default-closed operator
lane. Its reviewed manifest binds exact deposits, cumulative budget, wallet and
backend identity, expiry, source files and executed dependency bytes. The default
check reads public review inputs only. Explicit execution uses existing-account
authentication and the production keystore, WASM signer and send handler. One live
encrypted outbox retains reservations and exact signed wire before each permitted
submission; reopening permits recovery only. Unknown outcomes retain intent and
cannot retry or rebuild automatically. The Node operator lane cannot provide the
browser storage required by WOW inventory admission. Execution rejects any policy
containing WOW before custody or dispatch, including mixed LTC/WOW batches. The
metadata-only check remains available. Synthetic unit storage adapters do not
qualify operator execution.

The manifest also binds a reviewed input assessment. Its source addresses,
backend receipt, amounts, maturity evidence and full input-row commitments must
match. The provider boundary refuses new, missing, duplicate or changed rows
before exposing inputs to the signer. WOW listings retain the complete observed
inventory commitment but expose only reviewed spendable candidates. Fee and
reported fork metadata remain exact; a reported fork value of zero is unknown
metadata and does not select a signing protocol. This check does not lock inputs
or establish chain inclusion, finality or financial admission.

This lane does not persist normal wallet send history or private payment-proof
keys. Reconcile each known transaction against independently observed dedicated
recipient outputs. Synthetic integration tests establish local signing and durable
submission ordering, not chain acceptance, funded recovery or packaged UI behavior.
Actual funding, engine-to-wallet returns and campaign admission remain separate.

`scripts/control-basicswap-stock-maker.py` provides separate explicit publish and
accept operations for the stock counterpart. It binds one directed full-amount
LTC-for-WOW offer, authenticated messaging identities, advertised fee ceilings and
the actual accepted socket owner. Durable intent precedes each POST; uncertain
responses retain the author lease. Taking the offer still requires the Smirk
native controller. Stock acknowledgements do not establish settlement.

Stock-maker review schema 2 requires explicit `ltc_fee_rate` and `wow_fee_rate`
values, in atomic units per kilobyte, separately from their `max_*` ceilings.
The selected rates must not exceed either ceiling. A ceiling is a budget limit,
not an estimate: stock BasicSwap can reject it when it exceeds its estimated fee
range. Some relay-minimum paths defer high-fee rejection until bid validation.
Returned LTC rates must match the selected value. The pinned upstream
parser ignores the requested WOW override; the returned WOW rate must still fit
the reviewed ceiling. This does not bound the future total WOW sweep fee.

Recognized fee refusals report the actual rate, limit and public estimate source.
Other peer errors expose only a response digest. Every refused or uncertain POST
retains its intent and lease. This patch provides no replay, journal clearing,
case replacement or recovery authority for an earlier attempt.

Pinned stock bid constructors leave the opposite participant role unset. Their
serializer emits explicit `null`, which the controller treats as an inactive
role only for `was_sent` and `was_received`. Both fields remain required; the
expected active role must be true. Missing, malformed or conflicting roles
refuse, and unrelated protocol flags continue to reject null.

`scripts/prepare-basicswap-messaging.py` creates a distinct stock receive-offer
identity. A separately reviewed operation imports the counterpart's public
send-offer identity, bound to both retained creation receipts. Each mutation has
its own durable intent and one-shot slot; uncertain responses freeze the slot.
The accepted socket owner is checked before authentication. These acknowledgements
do not establish peer connectivity. Refresh profile backups after identity changes
and before funding.

`scripts/return-basicswap-mainnet-funds.py` defaults to public review checks. Its
unfunded probe exercises stock startup with disabled messaging/listeners and zero
wallet balances. Operational admission first makes one bounded, unauthenticated
height request to the reviewed numeric daemon endpoint, before leases,
reservations or services. An answer establishes momentary RPC availability only;
it does not prove daemon identity, network, synchronization or wallet readiness.
A separately reviewed return can cover one or two distinct asset
pools under one supervisor. Actual campaign reservations precede preparation;
reviewed LTC prevout values determine the fee basis. The WOW pilot requires one
complete transaction and forbids private transaction-key or metadata exports.
Exact signed wire precedes one logical publication; stock may retry identical
bytes internally. Submitted and uncertain outcomes retain the profile freeze and
reservations pending independent recipient, chain and wallet reconciliation.
A return before any bid requires explicit abort-review evidence, an empty bid
history and no active offers, actions or runtime watchers. Empty probe evidence
cannot authorize that return. Terminal-evidence hashes bind operator review; the
helper does not validate them independently. Public wire and amount/input
associations remain privacy-sensitive
in owner-only profile files, without an encryption-at-rest claim.

Native-feature builds require one of the two fixed checked-in overlays:
`tauri.swap-qualification.conf.json` or
`tauri.swap-qualification-peer-b.conf.json`. The original overlay and its profile
identity remain unchanged. Peer B has a separate compiled application identifier,
product name and explicit WebKit store. GUI and enrollment/operator must use the
same overlay. Existing native OS-account path and Keychain-service derivation
then keep each domain's single active case separate. No runtime profile path,
`HOME` override or cross-domain profile adoption is accepted.

Both overlays disable updates and require macOS 14 or later. Startup refuses an
unknown or mixed native identity before opening windows or custody. Ordinary
feature-off release configuration remains separate; native features remain off by
default. These source guards do not establish actual dual-instance GUI/storage,
Keychain interoperability, custody enrollment or Smirk-to-Smirk settlement.
Existing cases retain their original executable and identity; the new domain
requires its own exact artifact and reviewed admission before use. Linux native
custody remains closed.

The default-off native operator also supports `make`. It publishes once, then
waits for one bounded public JSON command on standard input, in the same live
session. Acceptance requires `operation: "accept"` and exact `case_id`,
`review_id`, `offer_id` and `bid_id` fields. The published offer must first be
acknowledged, and the exact incoming bid requires a separate review before the
operator supplies that command. The controller rechecks its peer, terms and
received state before acceptance. No bid is selected or accepted automatically.

Malformed input, closed input, publication uncertainty, expired authority or a
failed acceptance stops the operator without retrying. The watch bound also
applies while waiting for input. Process exit leaves the engine and durable
records intact; reopening remains recovery-only. These source controls do not
qualify a funded Maker case or packaged-wallet execution.

Native host verification uses its separate Tauri manifest on macOS in both
feature modes. The root Linux source job tests the portable controller; it does
not qualify macOS kernel behavior or packaged wallet lifecycle. Admission retains
those results separately at exact source hashes.

## Full-peer qualification

Qualify Smirk directly against an unmodified, pinned BasicSwap peer on LTC/WOW
mainnet. BasicSwap supplies the existing protocol implementation; a separate
stock-to-stock campaign is not a prerequisite. Use a stock-to-stock reproduction
only when a concrete interoperability failure requires distinguishing upstream
behavior from Smirk behavior. No testnet or regtest deployment is required.

Use dedicated swap wallets and bounded trade amounts and fee exposure. Retain the
actual database, coin interfaces and required Particl dependency of the stock peer.
Pin source, binary digests, protocol version and network parameters. Preserve exact
recovery state on interruption and reconcile both assets and fees after every run.
First complete one Smirk-to-stock success, then qualify both roles, both offer
directions, refunds and compensation using controlled counterparties.

The default-check `scripts/run-basicswap-mainnet-peer.py` helper binds an exact
reviewed source and private operator-plan digest before preparing, initializing
or running dedicated local peers. It retains initialization intent, refuses
initialization replay and supervises owned engine, wallet RPC and sleep-inhibitor
processes. Private configuration and wallet state remain in application data;
secret output is discarded. It exposes no funding operation. Successful source
checks do not establish peer startup, recovery, backups or funding readiness.

`scripts/observe-demo-balances.ts` defaults to source/artifact checks. Explicit
observation requires a private custody-file path and uses existing-account NIP98
login plus fixed default-backend balance routes. It cannot register, link, rescan
or send. Authentication creates session/login and restore-audit records. WOW
availability requires complete scan coverage and verified key-image accounting;
LTC observations cover the primary address and do not assess maturity or fees.
Neither observation grants funding authority or qualifies a packaged wallet.

Routine source checks remain fundless: protocol vectors, graph mutations, storage
faults and recorded or synthetic chain observations. Exercise reorganization and
malformed-state handling there. Mainnet runs establish actual funding, confirmation,
key release, sweep and operational recovery behavior. Keep credential values and
secret material out of fixtures, logs and evidence.

Pinned upstream WOW tests use PART/WOW, not this target pair. Some reverse-refund
tests return before reconciliation, and existing swipe tests stop before WOW funding.
These coverage gaps inform Smirk's assertions; they do not make requalifying the
entire upstream implementation a separate milestone. Reconcile both assets in every
role/direction cell, including compensation after WOW funding, peer outages and
runs without optional recovery cooperation.

The existing transport fixture substitutes service components and does not start the
complete peer. Pure message or graph differential tests do not replace full-service
settlement qualification. The production discovery observer is patched and cannot serve
as the unmodified settlement reference.

Required source and controlled-peer fault cases include duplicate/reordered/lost negotiation and split-proof
messages, changed keys or terms, proof assembly limits, competing bids/sends, storage
failure, process exit at every irreversible boundary, authentic stale backups, uncertain
broadcasts, fee pressure, chain reorganizations, peer loss before and after each funding
step, and both refund/compensation races. Reconcile actual outputs, recovered assets and
fees. A skipped or unavailable case is incomplete qualification. Integrate these cases
with the [E2E release suite](../packages/e2e/README.md). The native-swap release
contract is proposed in [PR
#63](https://git.such.software/such-gitea/smirk-monorepo/pulls/63); its existing
fundless source suite does not satisfy packaged-wallet admission.

## Subsequent pairs

BTC/XMR and LTC/XMR or BTC/WOW require their own parameters, observation and recovery
results. Continue BTC/LTC versus Grin as a separate protocol using current
absolute-height rules and a complete nonce/recovery analysis. BasicSwap v0.19.0 has no
Grin or ETH peer support. ETH follows L1 wallet support and contract review. Direct
WOW/Grin and WOW/XMR remain research. Sequential swaps introduce intermediate-asset
exposure and are not one atomic route.

## Review checklist

- [ ] Validate every graph edge and canonical sighash against pinned reference behavior.
- [ ] Review crypto dependencies, key linkage, extraction and nonce custody independently.
- [ ] Prove durable preauthorization, inventory exclusion and recovery after uncertain writes.
- [ ] Specify authentic-backup rollback and cloned-device behavior without unsupported guarantees.
- [ ] Qualify exact WOW deposit evidence, LTC inclusion and reorganization handling.
- [ ] Complete full-peer success/refund/compensation in all four role/direction cells.
- [ ] Qualify monitoring, wallet lifecycle and packaged UI per platform.
- [ ] Admit each enabled tuple explicitly and retain funded recovery access when disabled.


### Completed controlled-case archive, disabled without an exact review

`scripts/archive-basicswap-completed-case.py` is a separate nonfinancial lane for
one ordinary completed native Taker/stock Maker WOW/LTC case and its retained
prebid predecessor. It does not relax unstarted/prebid retirement. Default
`--check` validates bounded public evidence and source bindings without API,
credential, live database, process-census or durable-write access. Only an explicit
`--execute --expect-review <exact digest>` can attempt an independently reviewed
archive; no actual archive is qualified by source tests alone.

Admission requires asset-specific qualified projection receipts, exact successful
lock/redemption or lock/sweep IDs and intended recipient/fee equations, both peer
histories at state8/in_progress0, no queued actions or active work, unchanged
process/profile identities and conservative campaign reservations. The native
natural exit is retained as author-lifecycle evidence, not settlement proof.
LTC Merkle/header-PoW evidence does not establish canonical chainwork. WOW daemon
and cached recipient evidence retains its endpoint, wallet and private-link limits.
A peer terminal label or a caller-supplied success boolean cannot replace these
receipts. Presigned refund IDs are not promoted to broadcast evidence.

The source holds existing native locks, records an exclusive external intent and
performs one non-overwriting whole-root rename. Ciphertext, enrollment files,
Keychain entries, all stock histories and budget reservations remain intact.
Interrupted results have read-only recognition; no replay, deletion, rollback,
journal promotion or new-authority recovery is provided. Fresh peer guards use
only `/json` and fixed public SQL columns, never wallet maintenance endpoints.
The process fence retains the existing cooperative same-owner limitation.

Residual inventory remains explicitly **unknown**. Archival grants no credits,
release, affordability, return, funding, reuse, enrollment or successor authority.
Fresh source-derived four-wallet inventories and a separately reviewed financial
case are required before future financial admission. The current maker schema3
still accepts only prebid history; completed-history consumption needs its own
reviewed source change. No existing mandate or recovery timestamp is rewritten.

Fundless coverage is in `scripts/tests/test_basicswap_completed_case.py` and its
Node guard. The explicit `--reference <checkout>` lane requires the exact pinned
BasicSwap commit and schema hashes and uses only an in-memory database. Missing
or mismatching reference inputs refuse rather than silently skip.

### Completed history beside a separately enrolled controlled case

`scripts/verify-basicswap-completed-history.py` is a read-only admission primitive,
not a financial controller. Its default CLI checks four exact retained references
(source, canonical archive review, intent and completion) and a distinct public
native enrollment. It loads the original archive source and its exact retirement
and stock-maker pair at their retained locations. The original archive command
and recognition rule are unchanged: recognition still refuses a new active root.
The new validator checks the archived opaque inode/hash snapshot without requiring
that distinct current root to be absent. It never reads the new journal or changes
old records, Keychain entries, reservations or financial deadlines.

The first supported successor is native Maker peer A, LTC for WOW, against stock
Taker peer B on the same reviewed processes, profiles and identities. New case and
review IDs, root inode, public profile and enrollment intent/receipt chain are
explicit. `load_completed(refs, successor, home)` returns the validated profile and
old baseline; it does not replace fresh native admission, wallet inventory,
conservative campaign allocation, custody review or the operator's own checks.

`snapshot(baseline, peer)` reuses the unchanged public SQL projection. Its caller
must separately admit the read and prove the current process/profile owner.
`check_delta` requires every old row to remain byte-equivalent under canonical
public JSON, then admits only a named stage: `baseline_only`, `new_offer_only`,
`new_sent_bid` on B, or `new_received_bid` on A. Exact new IDs, per-peer offer times,
full amounts, addresses, CSV locks and observed fee rates are bound to the new
profile. LTC must equal its selected rate; WOW remains capped because the pinned
stock parser ignores its advertised fee selection. Unknown rows, transactions,
actions including inactive/future actions, prefunding and altered old rows refuse.
A B sent acknowledgment never establishes receipt by A. Initial inactive role and
progress NULLs are accepted only in those two narrow bid stages; all public swap
transaction fields must still be NULL.

Portable tests exercise archived-file preservation, new enrollment separation and
strict stage deltas. The explicit `--reference` lane requires the clean pinned
BasicSwap source and executes its actual constructor-field extraction,
`saveBidInSession`, SQLite schema/query and public projection with synthetic
in-memory data. Missing or changed reference input refuses rather than skipping.
No test starts a stock instance, signs, contacts a peer or grants financial authority.

### Fixed stock taker, disabled without an exact review

`scripts/control-basicswap-stock-taker.py` is limited to one LTC-for-WOW bid
from stock peer B to a separately enrolled native Maker peer A. Default `--check`
reads bounded public evidence only. Execution requires an exact canonical review
digest, a matching native publication acknowledgement, unchanged enrolled scope
and process lifetimes, and the completed-history validator. Prior rows remain
exact; only the reviewed one-time offer and exact initial sent bid may be added.
The native Maker must separately review the received bid and explicitly accept it.

The adapter issues no wallet GETs. It consumes the exact qualified inventory
source, review, one-shot intent and completion, including both WOW peer receipts.
All four original-case/profile identity pairs and their observation times must
match. The reviewed maximum age is bounded to one hour and is checked at admission
and before POST writes; each observation must lie within the producer review
window and the observation span remains at most 90 seconds. Expired evidence
refuses, without restarting collection or granting new authority.

Giving funds use known locally unreserved confirmed LTC and reported unlocked
WOW. Unresolved LTC reservations and unconfirmed outputs refuse. Pending cache
rows also refuse unless the review explicitly supplies `inventory.pending_reconciliation`
with qualified producer source and observation references. The current producer
policy admits only the reviewed public SQL observer digest, not arbitrary JSON
or a general pending-transaction repair service. Its exact inventory completion
and per-peer database snapshot must match. The sole pending transaction must be
the archived A redemption or B lock with verified Merkle/scrypt inclusion and
matching confirmed outputs in the fresh derived-wallet UTXO observation. Other
pending transactions, refunds, changed heights, missing proofs and duplicate
outputs refuse. Separately named reconciled availability leaves the original
null inventory value and database rows unchanged; it does not extend freshness,
refresh wallets, prove in-memory reservations, or grant new authority.

Gross scoped totals across both
peers, including reserved LTC and locked WOW, remain within the new native case
exposure, so historical residuals are not excluded or released. The allocation
reference is reviewed evidence, not an independent ledger proof. LTC covers only
the enumerated derived addresses and retains Electrum endpoint/unspentness limits;
watch-only and in-memory reservations are unproved. WOW relies on the earlier
explicit stock wallet refresh and its main-wallet reports. These records prove
neither complete inventory, canonical chain, private control nor affordability.
A positive cached wallet balance or height is not substituted for this evidence.

A new fixed per-case directory holds an exclusive lease and a durable intent before
one `/json/bids/new` POST. Its accepted socket is bound to the reviewed process
before authentication is read. Expiry, source, native enrollment, archived evidence,
inventory freshness and lease guards run before request writes. Any existing
operation directory, uncertain response, changed history or unexpected bid state
refuses further authoring. Original maker/archive sources and slots stay unchanged.
There is no retry, resume, arbitrary RPC, fee bypass or allowance release.

The public receipt establishes only the stock sender's initial acknowledgement.
It proves neither delivery to the maker, acceptance nor settlement. Source tests
and the pinned parser/serializer lane are fundless; no live counterpart operation
or packaged financial flow is qualified by them.

### Separate inventory event for an unbid Maker offer

`scripts/observe-basicswap-offer-inventory.py` adds a default-closed, separately
reviewed observation event. It leaves the original known-wallet inventory
source and one-shot slot unchanged. Its namespace contains the current case
and exact review digest; an interrupted or uncertain event cannot be replayed.
Only a new independently reviewed event can authorize another observation.

The event binds a completed historical archive, distinct current enrollment,
exact public native publication, both peer offer views, and one live native
Maker's exact image and process lifetime. The operator must withhold acceptance
and all other case authoring during observation. This is cooperative exclusion,
not an atomic cross-process lock. Current public SQL must preserve all archived
rows plus exactly the reviewed unbid offer. Exact summary counts also exclude
in-memory swaps and watched outputs. These guards precede credential borrowing
and stock request writes; original accepted-owner transport remains unchanged.

Explicit observation consumes one durable event intent, then one durable peer
intent before each `/json/wallets/WOW` maintenance call. WOW maintenance can
open, refresh, store, close/reopen or repair caches; uncertain results stay
incomplete. LTC uses the existing bounded derived-address, pinned Electrum and
raw-parent projections. Four fresh observations retain their original limits.
The completion includes public pending LTC IDs from the same read-only SQL
snapshots, never private columns or raw transaction payloads.

The stock Taker accepts only the separately pinned event producer and exact
receipt chain. It preserves the original inventory branch. Current-event
pending identities are checked against the already reviewed completed-role
inclusion proof and fresh UTXOs; an old pending-observer receipt cannot be
adopted. Raw unknown availability and database pending records remain unchanged.
Gross capital caps, giving principal plus fee coverage, and freshness still
apply. Freshness limits only the local command deadline, never remote bid TTL.
No event authorizes a bid, acceptance, new funding, budget release or recovery.
A new concrete Taker review and source check are required for execution.

Fresh native enrollment and new financial commands also enforce the pinned
stock's strict amount intervals: `100000 < LTC atoms < 10^15` and
`10^8 < WOW atoms < 10^18`. Existing serialized recovery and resume inputs remain
readable; these bounds do not rewrite a prior case or renew its authority.

### Funded quiescent same-directory recovery verification

`backup-basicswap-mainnet-profile.py` keeps schema1 admission restricted to
never-funded profiles. Schema2 is a separate reviewed recovery class for a
funded, quiescent pair. It binds the exact accumulated completed and expired
unbid history, both profile nodes, source and provider, fresh backup identity
and salt, and explicit cooperative exclusion. It never adopts an old backup
receipt or advances its verification timestamp.

Stopping is a separate reviewed operation. Before borrowing a key and again
under its profile lease, the backup helper requires both reviewed stock
engines, supervisors and admitted process groups to be absent, no native author,
and exact bounded public SQL history for both peers. Both profile leases must
be absent, except the selected profile may hold this operation's exact lease
inode and PID while the other remains absent. The helper does not send
signals, access wallet RPC or grant new financial authority. The default check
reads public admission metadata and checks stopped owners; it does not read
wallet contents, query databases or borrow a key.

The unchanged authenticated content procedure writes an encrypted archive and
then tests same-directory restoration, preserving the root inode and retaining
original children in quarantine. Schema2 receipts link actual backup and restore
times, admission, archive, manifest and backup receipt. They state
`funded-quiescent-same-directory-content-only` and
`cold_restore_qualified: false`. Disk-loss restore, hostile-owner rollback,
cloned profiles and Python/library memory erasure remain outside this evidence.
Restarted stock owners need a separate additive epoch review binding these
receipts, unchanged profile/source/public identities and exact current history;
old enrollment and process receipts remain immutable.

### Quiet-history inventory before the next enrollment

`scripts/observe-basicswap-quiet-inventory.py` adds a separate observation event
for an accumulated completed and expired-unbid history with a reviewed process
epoch. Prepare source, artifact, recovery, epoch, proposal, budget and consumer
reviews first. Run the fresh inventory last, then separately review and enroll
the concrete case, publish, observe its exact offer and admit the stock Taker.
Neither this source nor the history validator stops or restarts stock peers.

The event binds a distinct proposed case ID, both assets' principal, fee
allowances, gross exposure, selected rates and ceilings, backend, wallet
fingerprint, peer identities, lock and TTL. Native review, offer and bid IDs
remain null. It grants no enrollment or financial authority. A later consumer
compares every proposed field with the independently enrolled profile and
current epoch; original history and recovery receipts are never rewritten.

Default check reads only public evidence and requires the fixed native root
absent. Explicit observation rechecks that absence and requires absent native
authors, exact accumulated public SQL rows, accepted stock owners and
zero active summary counters including swaps and watched outputs. It uses a
case-and-review-digest slot, one retained overall intent and one intent before
each peer's single WOW maintenance GET. Unknown outcomes retain the slot;
there is no retry or automatic cleanup. The existing bounded LTC derivation,
Electrum, raw-parent and WOW projections retain their source and trust limits.
Fresh public pending IDs belong to this event's snapshots, not an old receipt.

All four observation times remain unchanged. Actual event completion must
precede the separately bound enrollment intent admission time; retained receipt
reads remain valid after enrollment. The stock Taker enforces the
reviewed age, at most one hour, gross caps and giving principal plus fees before
every write. It preserves unknown raw availability and admits only the
existing narrowly checked completed-transaction reconciliation. Expiry after
publication closes that command path. The older active-offer producer does
not support the new epoch or accumulated history, so it is not a fallback;
separate reviewed support or retirement is required. This workflow never
extends an offer, command deadline, inventory receipt or budget allowance.

## Closed protocol vault and B2 statement

The default-off `basicswap-protocol-vault` feature defines a dedicated session
ECDSA key vault and immutable public B2 statement encoding. It does not implement
OtVES nonce production, DLEAG production, signing dispatch or funding. Both roles
and directions derive the statement from the authenticated initial negotiation,
follower parent, Accept, the counterparty's verified DLEAG and a canonical graph.
The statement fixes the mainnet/protocol/role/purpose, session and message IDs,
messaging identities, both sender-specific route keys, shortest retained deadline, committed signing key,
counterparty encryption key, original sighash and graph digest. The graph digest
covers length-prefixed consensus lock, refund, refund-spend, swipe and claim
transactions followed by both scripts. This freezes encoding B2 only, not a nonce
profile implementation or a claim of generic stock DLEQ soundness. B2 explicitly
replaces the proposed single-route B1 encoding: its statement domain is `statement/v2`,
encoding version is 2, and it binds leader then follower route keys. Each authenticated
parent is checked against its sender's route. The graph domain stays `graph/v1`.
Future nonce tags and vectors require separate review against B2.

The vault generates its own dedicated role key from cryptographic entropy and
commits an authenticated versioned checkpoint with exact readback before returning
a public descriptor. Its separate store contract requires atomic revision CAS and
an adapter-issued writer fencing token checked atomically at commit. The lease
must cover that store, detect replacement and report release uncertainty. This
slice supplies **no platform store/lease adapter**. Disposable memory tests prove
ordering and refusal properties, not physical durability or crash-safe ownership.
A wrapping protector is memory-only; dedicated role keys have no import/export,
clone, debug or serialization API. Private checkpoint DTO buffers are zeroized;
this is not a blanket compiler/register or operating-system erasure guarantee.

A reservation durably binds one role-fixed slot, exact statement, key reference
and encoding profile before returning an inert handle. There is no production
materializer. Tests alone exercise unknown-before-computation and exact public
bytes committed before exposure. Cancellation, stale revisions, lost leases and
ambiguous commit/readback poison the active handle. The key remains internal for
future separately reviewed claim/swipe support, not tied to a transient MSG3
handle. Reopen always returns observation/recovery requirements, never authoring.
The existing EffectJournal RecoveryOnly rule and ephemeral capsule are unchanged.

AEAD, fencing and same-store CAS do not detect a valid older backup or a second
cloned store. Every public descriptor and observation reports funding readiness
false. Platform freshness, rollback/restore reconciliation, durable leases,
operation-specific resume and recovery producers still require independent review
before either desktop or extension funding can be admitted.

## Closed B2 arithmetic qualification

The default-off `basicswap-otves-arithmetic` module implements stock196 arithmetic
privately. It has no production constructor, vault-key access, materializer, IPC,
transport or funding path. The separately named `basicswap-otves-fixtures` feature
is solely an inert harness: it derives fixed synthetic inputs from transient test
entropy and is not selected by either application. Native and Node/WASM execution
are qualified separately from compilation. The standalone WASM harness has no host
imports and a 32 MiB memory ceiling. Its exact exports are a synthetic digest
function and four inherited secp256k1 context/callback helpers. Its linear memory
is host-readable synthetic material, not a secret-isolation boundary. Public
artifact pairs remain in test pipes and memory, because a ciphertext and completed
signature permit extraction.

The B2 commitment is SHA256 of the exact 448 statement bytes. Independent RFC6979
HMAC-DRBG instances use the 16-byte NUL-terminated `SmirkOtVES-k-v2` and
`SmirkOtVES-w-v2` tags. Each canonical nonzero candidate uses one 32-byte draw,
with a 1024-draw limit; candidates are not reduced. Equal or opposite nonces
refuse without internal retry. Pure arithmetic records no consumed intent; a
future caller must consume its reservation on failure. The stock challenge,
196-byte layout and unnormalized adaptor s remain unchanged. The public equations
and the pinned C public verifier
check fixture output before exposure. Recipient completion matches its established
share to Y and verifies the resulting signature; extraction checks rho, DER,
sighash and both signs without returning scalar bytes.

Bounded rejection is secret-dependent control flow. Scalar copies, compiler
spills and the pinned HMAC-DRBG internal state are not comprehensively erased.
Neither a blanket constant-time claim nor a cryptographic audit follows from the
tests. The known-y joint-choice counterexample remains a stock-verifier acceptance
boundary, not a generic DLEQ soundness guarantee. Future MSG3 integration needs a
separately reviewed two-sighash refund bundle, durable consumed intent and complete
output commit; this arithmetic feature grants none of those capabilities.

## Closed DLEAG primitives

The default-off `basicswap-dleag-primitives` feature contains only phase-one
constants, scalar ranges, serializers, transcript layout and challenge mappings.
It does not create cross-curve shares, proof seeds, signatures, commitments or
proofs. It has no vault, protocol admission, transport or application entrypoint.
The optional dependency uses the already locked dalek 4.1.3 implementation with
ordinary Edwards arithmetic, without clamping or Ristretto substitution.

Both challenge mappings always perform 1000 hash rounds and retain the first
valid candidate with conditional selection. The Edwards lane hashes the masked
candidate after a refusal and permits zero challenges; wire responses retain
their separate minimum of 65536. A secret secp identity is serialized through a
fixed generator substitute with a retained invalid mask. No caller may mistake
that placeholder for an admissible endpoint. Public generators are checked
against the pinned C affine/Edwards constants; generator-format residue tags are
distinct from SEC1 parity.

The separate `basicswap-dleag-fixtures` feature exposes only a fixed public-input
mapping workload. Native and Node/WASM release harnesses compare its digest and
measure 756 pairs, covering the proposed 1,512,000 challenge-chain rounds. This
does not measure a complete proof, secret-bit timing families, heap allocation
counts or stack high-water, and admits no runtime budget. The WASM fixture has no
host imports and a 16 MiB memory ceiling. Fixed source schedules do not prove
compiled constant-time execution or comprehensive erasure. Full proof arithmetic,
authenticated pre-bid context, durable cross-curve custody and every funding path
remain separately closed.

## Closed synthetic DLEAG arithmetic

The additional default-off `basicswap-dleag-arithmetic` feature implements private
proof arithmetic for synthetic inputs only. It does not change the phase-one
mapping schedule. A complete proof contains 48,893 bytes: the two public points,
compact low-S ECDSA and custom unclamped Edwards signatures, 252 commitments on
each curve, aggregate endpoint hashes and four response arrays. Both ring
branches execute, with validity selected alongside the responses. Shared or
selected failures refuse only after all 756 mapping pairs complete; an invalid
unused counterfactual must not invalidate the selected proof.

The version-one expansion is HMAC-SHA512 over the fixed context, lane and public
index. It uses separate lanes for blinds, real nonces, simulated responses and
signature nonces. Wide reductions have negligible bias; they do not reproduce
the stock prover's RNG. Actual blinds and real nonces must be nonzero. Wire
responses retain the pinned stock scalar ranges. This finite refusal policy is
not an exact stock-prover acceptance or formal zero-knowledge claim.

The explicit non-release `basicswap-dleag-proof-fixtures` feature accepts only
transient entropy and named synthetic scenario selectors. It internally derives
a synthetic share, seed and context. Named minimum, maximum and alternating-bit
witnesses are publicly known test values, never wallet credentials. Context
fixtures cover both roles and directions, but create no authenticated offer or
session token. A mathematically valid proof is context-free at the stock
verifier; production replay protection and authenticated parent binding remain
unimplemented here. No raw scalar, proof seed, message or generator import API,
vault access, materializer, completion, key release or transport is added.

Only the complete synthetic public proof crosses the fixed C verifier and
separately pinned stock public verifier. No C secret producer is called. Native
and Node/WASM release harnesses compare complete-proof digests for matching
transient inputs and measure the full computation, separately from the mapping
workload. The WASM fixture has one synthetic digest entrypoint, no host imports
and a 32 MiB memory ceiling. Its linear memory is host-readable test material.

Fixed-capacity workspaces are allocated before share and seed derivation. The
reported capacity sum is bounded by 256 KiB; it excludes allocator overhead,
verifier allocations and stack. Whole-heap peak, stack high-water and compiled
side-channel assurance are not established by this measurement. Timing families
are diagnostic evidence, not a constant-time proof or a runtime budget. Owned
buffers are zeroized, but scalar, point and encoded-byte copies, hash/HMAC state,
compiler spills and host-readable WASM memory are not comprehensively erased.
The pure function has no durable consumed-intent state; a future caller must
consume its reservation on any computation failure. Production entropy,
authenticated context, persistent cross-curve custody, cancellation/recovery,
platform freshness and all funding paths remain closed.

### Closed native ordinary leader pre-Accept custody

The default-off `basicswap-native-leader` feature consumes the live owned-offer
responder, receives the actual encrypted ordinary follower Bid and proof splits,
and verifies their retained route, parent and DLEAG bindings. A separate immutable
template approval binds the asserted lock inputs, change, fee bound and destination.
Those assertions do not establish input ownership, unspentness or chain suitability.

LeaderV3 uses the existing async authority and fenced store contract. Its distinct
checkpoint retains generated signing, spend, view and proof material. The proof
workspace is allocated before secret draws. ProofStarted and RefundStarted each
require authenticated commit/readback before their respective producer runs; the
complete encrypted Accept and four subtype-2 splits require another exact readback
before output. Cancellation, stale acknowledgements and revoked owner or plan state
poison authoring. Reopening is observation-only. Legacy codecs and B2 stay unchanged.
The coherent host snapshot and store fencing are platform contracts, not evidence
of physical durability or protection against an old backup or cloned installation.

The plain refund signature uses reduced-message RFC6979, bounded canonical nonce
rejection, low-S DER and SIGHASH_ALL. It does not grind for low R. Its private typed
input is available only after RefundStarted readback. Remote view shares obey the
stock big-endian scalar bounds. Joint view and equal-key checks match stock; refusing
an identity combined spend point is an additional local safety policy. No resampling
follows a joint-key refusal. Existing internal role-alias checks still apply.

The separate fixed fixture executes the owned maker, accepted follower-v2 and
leader-v3 wire flow in native Rust and WASM, then independently decrypts and verifies
the peer proof and graph. Its public-only stock mode checks the complete proof,
actual refund signature and graph through the pinned reference implementation. The
72-byte other-party witness placeholder is for size accounting only. It does not
create a completed signed refund or establish chain acceptance. No generic raw-key,
producer, payload or signing API is exposed. Apps, publication and funding remain
closed. The separately gated MSG3 continuation is described below; recovery and
platform custody remain separate work. Secret-dependent bounded rejection, scalar
copies, DRBG state, compiler spills and JIT memory prevent a blanket constant-time
or complete-erasure claim.

### Closed same-follower MSG3 custody

The default-off `basicswap-native-refund` feature continues the original ordinary
follower actor. It verifies the leader's encrypted Accept and four proof splits
through the retained Outbox owner. Authenticated original offer fees and a distinct
local graph/destination approval constrain the exact graph and leader signature.
No received-message token is fabricated, and no peer decryption key is borrowed.

The live v2 record moves once into FollowerRefundV4 under the same namespace,
lease and expected ciphertext digest. Its original KAF and messaging custody remain
owned. One Started commit and authenticated readback precede both the plain refund
and refund-spend adaptor signatures. The B2 nonce domains and wire equations stay
unchanged; both adaptor nonces are checked against each other and both signs of
the effective low-S plain nonce. Collision or any uncertain/cancelled operation
poisons the actor without resampling or partial output. The complete encrypted
MSG3 is exposed only after exact bundle commit/readback. Reopen is observation-only.

The fixed native/WASM fixture executes the full encrypted exchange with both
original owners. The pinned stock decoder and public transaction signature checks
are separate from the transient synthetic completion/extraction oracle. Neither
proves broadcast, chain acceptance or funded recovery. No generic secret, signer,
plaintext payload or producer API is exposed. The coherent host snapshot and atomic
store remain platform contracts, not physical durability or rollback protection.
Scalar copies, DRBG state, compiler spills and host-readable WASM memory prevent
complete-erasure or blanket constant-time claims. Application activation and funds
remain closed.

### Private original active-follower lifetime

The ordinary import and browser constructor retain the prototype policy. The
separate `createInitialActiveOwnedFollower` factory is disabled by a fixed source
selector. It requires a finite captured wallet expiry, caps its original cutoff
at 172800 seconds, and refuses insufficient completion headroom before prompts.
It never extends custody or adopts an existing prototype actor. The source session
is fixed before hashing its active policy, approval and namespace.

Negotiation remains short. BID, Split, Accept, B2 and the first MSG3 commit/readback
retain their authenticated negotiation bound. The native owner, Rust facade and
controller preserve the checked Accept cutoff through their final first-result
callbacks. Private pending state prevents early reentry. Only that original
successful engine continues; serialized Committed data cannot recreate it. Newly
authored active MSG3 has the stock 172800-second TTL. An accepted exact retry
compares the original input without admitting an expired Accept again.

The same handle authenticates MSG4 with `retainLockSpend`, derives query data with
`ltcLockEvidenceRequest`, and retains a historical snapshot with
`retainLtcLockEvidenceOnce`. Existing parent readback, sibling, fenced storage,
30-second stages and close ownership remain in force. No provider, signer, spend,
broadcast, claim or UI action is added. A qualified product artifact and genuine
browser original-follower test remain integration requirements.

### Same-follower verified MSG4 receipt

The default-off `basicswap-owned-follower` continuation authenticates MSG4 through
its original V4 messaging owner. It checks the original sender, recipient, route,
Bid, Accept-derived LTC graph, unsigned claim, compact ownership signature and
transport/semantic deadlines before reserving a durable operation. The original
MSG3, KAF, namespace and fenced lease remain unchanged.

A versioned optional child receipt retains the exact encrypted parent V4 record
and binds its digest, revision, session, graph and message identities to MSG4 and checked
public transaction/signature material. Its single compare-and-replace and full
authenticated readback precede the IDs/digests/deadline projection. An exact repeat
validates the retained record without another write or entropy draw; a changed
frame is refused before mutation. Cancellation, uncertain storage, failed readback
or lease loss retire the operation without rearming it. Legacy V4 records omit
the child field and remain readable. Readback authenticates the parent with the
same protector, forbids an existing child receipt in that parent, and compares
every parent field except the one revision increment and new child. The fixed
checkpoint size bound remains unchanged. Cold observation can validate a receipt,
but cannot reconstruct an authoring owner.

This receipt reports `fundingReady: false`. It proves neither LTC publication nor
confirmation depth, WOW funding, settlement, browser custody or recovery after
whole-profile loss. Existing MSG4 observation and stock public graph-oracle packet
formats remain unchanged. The browser method returns the same nonfinancial receipt.


### Historical follower LTC lock snapshot

The private original follower can derive a fixed LTC evidence request and a
standard mainnet WOW address from its authenticated V4 and MSG4 graph. The
requested WOW amount and negotiated fee-rate ceiling are data, not a fee quote,
wallet reservation or funding consent. No joint private view or spend scalar is
returned or retained in the public target.

One optional flat V4 sibling retains bounded source evidence after MSG4 and before
claim preparation. It checks the exact unsigned lock after witness stripping,
empty scriptSig, its reported unspent output, six confirmations, Merkle inclusion,
linked eleven-header MTP windows and matching overlapping headers. Refund and
claim observations, or a positive refund UTXO, refuse this prerequisite. The
unchanged 11400-second completion allowance must fit strictly inside MSG4's
lifetime, and tip MTP plus 15000 seconds must precede the lock's encoded CSV
maturity. These checks are relative to the selected backend source, not independent
PoW, script validation, consensus or proof of global absence. Its source ID is not
the Core backend identity.

The snapshot binds its raw UTF-8 evidence, source and tip anchor, original
association, derived target and captured revision. Source input is limited to
256 KiB and the existing checkpoint bound remains unchanged. Exact historical
retry needs no new write or entropy; changed evidence refuses. The same encrypted
childless MSG4 parent remains the sole ancestor through the snapshot and later
claim transitions. Cold validation recomputes the complete observation with the
original messaging verifier and cannot recreate a live owner.

Every result reports `fundingReady: false` and `requiresFreshEvidence: true`.
Later financial work must obtain fresh evidence under its original source and
anchor, actual wallet admission, consent and release policy. The browser
projection remains historical data, not a wallet or funding operation.

### Closed same-follower MSG5 and LTC claim

The optional ordinary follower continues its original V4 actor only after the
verified MSG4 receipt. Kind 10 MSG5 is authenticated using the retained messaging
owner and binds the same sender, route, Bid, graph and claim sighash. Its fixed
196-byte OTVES signature is verified against the original KAL and KBSF public key
before the actor is reserved. It is not a raw key-share payload.

An authenticated Started CAS and readback precede the private custody handoff.
The original KBSF completes the leader signature; the original KAF signs the exact
claim with the existing deterministic RFC6979 implementation. Signed CAS and full
readback precede any result. The complete four-element witness is validated against
the canonical graph and both signatures. Raw signed claim bytes remain encrypted
and native-private: their publication reveals the follower WOW share to the leader.
No transaction or component signature getter is added.

The optional version 1 claim is a flat V4 sibling. It retains the sole MSG4 parent
anchor and admits only its fixed Started and Signed revision offsets. Cold reads
validate the exact graph, transcript, witness and OTVES extraction relation without
signing. Ordinary cold observation cannot resume Started signing; its Signed result exposes
only status, IDs, digests and txid. The separate recovery owner may replay the
identical acknowledged Started input as described below. Exact live cache repeats use no RNG, signing or
CAS; changed ciphertext and uncertain outcomes cannot rearm. The 2 MiB checkpoint
limit remains unchanged. Both stored MSG4 and MSG5 require the original read-only
messaging context to decrypt and compare all authenticated metadata and complete
fixed payloads. A decoder without that context refuses child receipts. The context
keeps its original outbox key private and exposes no authoring or key getter.
Historical cryptographic validation uses the last instant before the retained
semantic deadline after validating all bounds. That instant is not an observed
receive time, evidence of current freshness or a new live grant. Live receive and
owner guards remain unchanged.

This source slice grants no publication, submission, real-wallet funding, chain
acceptance or browser authority. Existing product and shipping gates remain closed.

### Closed same-follower economic recovery

The default-off `basicswap-owned-follower-recovery` feature issues a flat encrypted
checkpoint from the actual original follower after MSG4, its historical LTC lock
snapshot and a fresh check against the retained source anchor. Issuance binds the
wallet return address, native source/artifact, per-weight WOW fee quote, fee mask,
absolute recovery cap and positive joint-WOW Watch acknowledgement. The base
capsule preparation digest precedes that acknowledgement. Original-parent checks
and the strict completion margin cover the final issuer callbacks. Later C1
operation/plan/purpose and Signed deposit associations are immutable, one-use steps.

Follower deposit preparation reads the selected chains, reserves wallet inputs,
signs one exact deposit and records its identity in native custody. Broadcasting
is a separate action after verification of the updated recovery file. If
preparation stops after reserving inputs, the ledger can contain a reservation
or signed wire even though preparation never sent the transaction.

On BTC/XMR, an XMR decoy lookup can consume up to 30 seconds. The foreground
funding approval, ledger admission and native UTXO proof each have their own
30-second lifetime, and preceding work reduces the time available. A slow
successful lookup can therefore leave too little time for signing and native
readback. Supporting longer lookups requires a separate read-only sampling
stage and renewed authorization and chain evidence for the same wallet, swap,
inputs and selected transaction before it can be signed. A stopped preparation
retires its owner and directs the user to Saved swaps with the recovery file.

Recovery reconstructs the original admission and read-only requester messaging;
it verifies the full Accept, MSG3 and MSG4 history and canonical graph. It cannot
create CONNECT, BID, MSG3 or a new deposit. Original message deadlines authenticate
history only. A separate current same-wallet recovery lease and fresh selected-source
branch evidence authorize the exact economic action after protocol expiry. Native
dispatch expires after 30 seconds; LTC claim release also preserves the original
lock CSV window and release margin.

A confirmed canonical refund-spend witness completes the original KAF adaptor
signature. Native extraction checks both its secp256k1 point and the leader's
original DLEAG Ed25519 point before combining the share with KBSF. The existing
WOW evidence and transaction builder then recover the exact recorded deposit to
the bound wallet destination. Preparation, decoys and entropy are committed and
read back before signing. Cached Signed outputs are validated without signing or
sampling entropy. An uncertain preparation never generates a replacement recipe.

The alternative compensation path signs only the canonical LTC swipe to the
original follower destination. Its confirmed refund must satisfy CSV2 by source
MTP and remain positively unspent. Refund-spend and swipe have distinct evidence
roles; null reports are unknown. KAF refund, claim and swipe signatures undergo
pairwise effective-nonce checks.

Only an authenticated same-record Started readback can issue a private recovery
signing seal. Claim replay uses the same RFC6979 input and OTVES completion;
WOW replay uses the exact retained preparation and signing seed. Changed inputs,
fees, destinations, frames or graph refuse. Transport intent precedes submission,
and submitted or unknown attempts do not rearm.

The recovery archive contains canonical locator and metadata JSON plus bounded
ciphertext. Native authenticates all three current requester, V4 and recovery-state
ciphertexts before acquiring successor fences, then requires unchanged load/readback
under every actual platform grant.
The portable follower file uses a separate version 2 header and includes the encrypted
wallet header, complete authenticated WOW spend ledger and enrollment latch, and exact
held-fence observations for the outbox, original protocol and recovery records. Export
reads each live grant without advancing its native operation sequence and compares two
complete snapshots before sealing and again after file readback. Version 1 remains a
same-profile restart format. The portable import source selector is null in this
build and refuses before password or storage work. Once a reviewed fixed-source
build selects it, a fresh profile import authenticates the outer file and
full WOW ledger before writing a durable follower-only marker, then inserts all three
protocol ciphertexts with new local released fences and imports the full WOW ledger
without merging or filtering operations. Existing native R6 authenticates all three
records before acquiring successors. A failed or unknown import retains quarantine;
ordinary unlock, ledger installation and new funding stay closed after import. The
Core historical reopen path requires the same authenticated version 2 file and
password, the exact historical-only marker and saved wallet/backend, three complete
current protocol pairs and the authenticated current WOW ledger. It calls R6 again
without reimporting archived rows, and returns a bounded public-metadata and
password-approved historical-action handle. Idle expiry retires its native owner;
close waits for password checks and native actions to settle before releasing custody.
No app entry uses that handle yet.
The captured source fence is an observation, not proof that another device stopped, and
an old file cannot prove global freshness or exclusive ownership across devices.
Observation alone cannot promote a record. An older archive cannot replace a
current record or prove that no later effect occurred. Platform takeover, the
original Core/C1 association, archive restore and fixed dispatch integration remain
separately checked dependencies; the native checkpoint is not funding readiness.

### Closed same-leader recovery construction

The default-off `basicswap-native-leader-recovery` feature consumes the same live
LeaderV3 after receiving the follower's actual encrypted MSG3. Its sealed receipt
binds the retained maker route and Bid; the one retained Accept and graph are local
bindings, since MSG3 does not name an Accept on the wire. Both refund signatures
and the adaptor are verified before reserving the continuation.

LeaderRecoveryV5 retains the original KAL/KBSL, namespace, lease and expected
ciphertext digest. Reserved and one Started each require authenticated readback
before completion or signing. The new plain signature uses the unchanged reduced
RFC6979 profile, refuses either sign of the retained effective refund nonce, and
never resamples on collision. Exact recovery witnesses remain in encrypted custody;
only operation, graph and prepared digests are returned. Polled cancellation,
uncertain commit, stale context or failed readback poisons the actor. Reopen observes
metadata only and cannot resume authoring or export recovery transactions.

A separate fixed synthetic native/WASM exchange exercises this construction. Its
pinned reference process reconstructs only documented, publicly known fixture
streams internally, verifies the signatures and witness stacks, and compares signed
transaction hashes. Completed adaptor signatures and signed recovery bytes never
cross child output or enter retained reports. This proves source interoperability,
not broadcast, chain acceptance, funded recovery or platform durability. The host
snapshot, fencing and freshness remain platform contracts. Existing scalar-copy,
DRBG and host-readable-memory erasure limits remain. Apps and all funding paths
stay closed; future exact-byte recovery broadcast needs separate admission.

### Private lock-spend preparation

The default-off `basicswap-native-lock-spend` feature continues the original live
leader V5 owner into a version 6 checkpoint under the same storage grant and
ciphertext CAS. It retains the approved graph, authenticated Bid/Accept/MSG3,
original KAL and maker messaging custody. Reserved and Started readbacks precede
compact ownership and lock-spend adaptor production. The three effective ordinary
signature nonces and both adaptor nonces must differ modulo sign; any collision
consumes the attempt without resampling. The existing B2 domains remain unchanged.

In this nonfunded preparation selector, a fixed 3600-second transport lifetime
starts at the checked MSG4 sent time. The separately gated funded selector uses
the [active-message policy](#active-messages-and-refund-timing). Transport may
outlast the unchanged semantic execution deadline, as transport retention
does not extend signing authority. Reservation requires sent before that deadline;
every later live guard, including final persistence and metadata exposure, requires
now before both deadlines. The ordinary fixture advances original host clocks
between MSG3 and MSG4. The receiver accepts authenticated transport lifetimes from
3600 seconds through the stock 48-hour bound while enforcing the original semantic
deadline. A separate native test covers that stock lifetime and semantic expiry.
The prepared encrypted kind 9 MSG4 contains the unsigned claim and compact ownership signature. It remains
private, with no delivery token or Outbox enqueue. Only public digests are returned.
Observation-only reopen does not restore authoring or prove historical storage
freshness. Live construction and exact readback bind the candidate plaintext;
standalone envelope validation does not independently decrypt that association.

The separately gated fixed native/WASM fixture retains both original owners and
validates MSG4 through the actual follower V4 receiver in memory. Its bounded
reference uses public B2 and unsigned graph data, reconstructs known synthetic
arithmetic internally, and emits only verification results and digests. Parent and
route fields are supplied oracle inputs; actual encrypted exchange tests establish
provenance. Complete prepared/candidate hashes are native/WASM parity evidence.
No producer bytes, completed signature pair or recovery witness leave the fixture.

This slice provides no LTC publication evidence, deliverable MSG4, MSG5 key
release, WOW deposit admission, funding or broadcast capability. Storage guarantees
remain those of the reviewed store contract; synthetic tests do not establish
platform durability or freshness after restoring an old backup.

### Same-owner preparation, disabled

The optional `browser-owned-leader-continuation` selector retains the original
wallet actor, messaging owner, immutable session, keys, graph, namespace and
unsigned reservation. Its private completion handoff requires the terminal
Created checkpoint, exact reservation CAS/readback, original consumed creation
grant and final lease cleanup and preview checks. An uncertain reservation cannot
authorize continuation.

Fresh, consumed action consent guards Accept/proof materialization and authenticated
MSG3 recovery preparation for at most 30 seconds through final readback and public
exposure. The original aggregate admission bound and all Bid, template, proof and
current wire constraints remain live. Completing initial setup does not extend any
peer deadline. Cached encrypted messages and Prepared metadata require exact
committed readback and do not invoke producers again.

Public results contain encrypted protocol frames or copied metadata and digests,
with `fundingReady: false`. Internal protocol signatures are necessary to prepare
these checkpoints; no ordinary-wallet signing, transaction dispatch, relay dial,
input release or raw recovery pair is exposed. Durable authenticated discovery and
producer-disabled Prepared recovery remain a separate prerequisite before funding.
The new selector and its fixture selector are absent from default and prior feature
closures. This is source-only, fundless preparation, not packaged or funded assurance.


### Historical Prepared locator, disabled

The separate `smirk-native-recovery-catalog-v1` database binds a wallet-wide sealed
index to immutable original session, owner, graph and unsigned reservation facts.
Explicit enrollment is create-only. Missing or corrupt authority is unavailable,
not an empty history. Discovery is bounded to 256 retained entries and pages of 32;
named reads remain available at capacity. No history pruning is implemented.

The original actor registers and reads back Pending before V5 admission or any
recovery producer. Ready requires terminal Prepared readback and an atomic catalog
update with exact readback. The stores are separate: an interrupted Pending remains
diagnostic even if a Prepared checkpoint exists. An unknown original Ready write
never yields success to that caller. A later fresh authenticated Ready read is a new
observation and can validate the exact saved checkpoint without rewriting that result.

Historical reopening requires fresh full wallet custody and a short read-only
observation grant. It validates the original session, complete state, graph, proof,
message provenance and retained signatures. Original deadlines are historical;
current custody and both clocks remain live. The loader keeps only private zeroizing
Prepared material and copied metadata, then drops producer keys and the protector.
It has no authoring, messaging, signing, dispatch, input-release or raw-pair surface.
The original backend remains an immutable historical association; a different current
selection cannot retarget a read-only observation into a future dispatch permission.

The native and browser recovery features remain separate disabled selectors. Export,
restore primitives and synthetic checks do not activate product backup-ready or
funding admission. Full cold-process recovery qualifies the reviewed release tuple;
current-case durable backup checks remain mandatory on the live original controller.
Installed-app recovery, physical crash durability, profile rollback, funded settlement
and production recovery remain unqualified.

## Public release and private qualification boundary

The release workflow explicitly selects public mode and clears inherited
`SMIRK_PRIVATE_DESKTOP_CANDIDATE`. Admission and the product plugin reject a
private selection in public mode before expensive build work. The staged frontend
must have public provenance, no initial authoring roles or private candidate
fields, and matching JavaScript/WASM digests. The artifact receipt hashes that
public provenance; collected-candidate staging checks it again. The public packer
requires explicit public mode and refuses ambient private selection before builds.
Provenance must name the actual selected Builds wrapper, not merely its canonical
source parent or a prior public build, and must match the selected sealed native
product and wallet tuple. Chrome and Firefox each carry their own internal public
provenance, checked against a separate variant sidecar and the archive's actual
JavaScript/WASM bytes. A last-built sibling does not attest the other archive.

These checks bind build inputs and artifact bytes. They are not independent role
activation, native binary consensus verification or a completed swap. When a
standalone artifact verification has no selected native bundle, it checks source
identity and cross-platform tuple consistency; collected-candidate qualification
requires and validates the selected native transport before staging.

The full reverse-settlement ABI includes leader, follower and recovery code.
Its dependency closure is checked independently of role authority. Historical
browser tuples must match the sealed product; retaining history is not permission
to open initial authoring. The private cohort currently retains its existing
application identity. A future distinct private identity needs a reviewed custody
and recovery migration plan, not a packaging-only substitution.

CI checks immutable 0.19.0 and 0.19.2 stock message codecs using their actual
upstream classes and the native Rust codec. These are fundless codec comparisons,
not complete stock state-machine, proof, settlement, refund or swipe tests. No
completed protocol 8 settlement in either participant role is claimed here.
