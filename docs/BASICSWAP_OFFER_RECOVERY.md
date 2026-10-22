# One replacement stock offer

Status: source contract, default closed. Updated: 2026-10-21.
Scope: the dedicated stock LTC maker and enrolled Smirk WOW taker, mainnet.

`scripts/recover-basicswap-stock-offer.py` admits one separately reviewed
replacement publication after an uncertain or refused original publication.
The original cause remains unknown. A replacement is not promised to succeed.
The wrapper never deletes, renames, adopts or rewrites the predecessor intent,
lease or review. It does not release funding reservations, change the native
case, extend its expiry, or create another native command slot.

Check is the default. It reads bounded public reviews, source/evidence hashes
and the public native profile; it opens no HTTP connection, command journal or
Keychain entry. It can refuse before the expiry margin has elapsed. Execute
requires `--execute --expect-review SHA256` for the exact canonical review bytes.
Canonical JSON uses the maker helper's sorted, compact ASCII encoding, without
a trailing newline. No operational example or approved financial values are
included here.

## Review schema

The outer object has exactly these fields. The synthetic fixture in
`scripts/tests/test_basicswap_offer_recovery.py` supplies a complete example
using temporary files and public fictional values.

| Field | Required content |
| --- | --- |
| `schema` | Integer `1`. |
| `self_sha256` | Exact wrapper source SHA-256. |
| `maker` | Existing schema-2 maker review, with its original canonical base directory. Selected `ltc_fee_rate` and `wow_fee_rate` are explicit and cannot exceed their unchanged ceilings. Only the wrapper derives the replacement directory. |
| `predecessor.review` | `{path, sha256}` of the exact original canonical maker review. Historical schema 1 means its selected rates were its ceilings; it does not supply defaults for a replacement. |
| `predecessor.maker_source` | `{path, sha256}` of the original source bytes. These bytes are hashed, never imported. |
| `predecessor.binding_sha256`, `intent_sha256`, `lease_sha256` | Raw hashes of the fixed original `binding.json`, `publish.intent.json` and `author.lease`. The original directory must contain exactly these records. |
| `predecessor.directory_node` | Original `{device, inode}`, canonical decimal strings. |
| `predecessor.refusal` | `{path, sha256}` of the retained public execution result. It must contain schema, UTC completion `at`, `automatic_retry:false`, nonzero integer `exit_code`, exact original `review_sha256`, and `result:{cause,ok:false,settlement_verified:false}`. The cause is never echoed by this wrapper. |
| `native` | `{profile_sha256, root_node:{device,inode}, exposure:{ltc,wow}}`. The public profile path is fixed under the qualification application's AppData `local-swap-engine/active-case.json`. |
| `peers` | Exactly `peer-a` and `peer-b`, each with the fields below. |
| `evidence` | Exactly `funding` and `budget`, each `{path,sha256}` referencing retained public evidence. These references do not mint new budget or independently attest its accounting. |

Each peer contains `engine`, `supervisor`, `profile_node`,
`ltc_address_sha256`, `wow_address_sha256`, `ltc_atoms`, `wow_atoms`, and
`identity_inventory_sha256`. Each process identity contains exactly `pid`,
`ppid`, `uid`, `ruid`, `started_seconds`, `started_micros`, `executable`, and
`executable_sha256`. The engine must be the reviewed supervisor's child.
Profile paths derive only from the unchanged source-pinned stock plan.

The messaging inventory digest covers the canonical array of all public
`{addr,pubkey,use_type,active_ind}` rows, ordered by address. Exactly one active
shared network row (type 1), local receive-offer row (type 3), and imported peer
send-offer row (type 4) must remain. The shared key may be null. Dedicated keys
must be compressed public keys, and both peers must agree on the address/key
mapping. No private-key column is queried.

This first-case restriction preserves the admitted dedicated capital exactly:
A holds only WOW and B only LTC. Their balances equal the corresponding immutable
native exposure values. B's LTC covers the original amount plus its original
LTC fee reserve, and A retains a positive WOW margin above the original amount.
This does not establish an upper bound on stock's future WOW transaction fees.
The existing native funded-readiness review remains an operator assertion.

## Admission and retained state

The earliest replacement second is strictly later than the retained completion
plus the original full offer TTL plus 600 seconds. The original expiry, case,
review, amounts, identities, durations, fee ceilings, source pins and process
lifetimes remain bound. There is no inferred old-error classification, shortened
waiting period, expiry extension or attempt counter. A live or reused original
helper PID denies recovery; permission or inspection uncertainty also denies it.

Before publication, the native `case-<case_id>` directory must not exist. Both
live dedicated databases are opened with SQLite `mode=ro` and `query_only`,
without `immutable=1`, so committed WAL rows are visible. Fixed bounded queries
require database/data versions 40/10, no offers or bids of any age, and no active
including future actions. Existing rollback journals or unsafe sidecars refuse.
HTTP summaries separately require no swaps or watched outputs. Runtime watcher
collections not exposed by stock are not introspected or attested.

Both peers must pass genuine wallet, chain height, stock version, isolated Nostr,
identity and dedicated balance checks. The accepted TCP owner check still
precedes reading authentication. The maker's owned deadline additionally checks
source, predecessor, evidence and native profile binding before each HTTP write,
including after authentication. The public native endpoint must match peer A.

Publication atomically claims the single directory named by appending
`-replacement` to the original directory. A failed initialization or readiness
check leaves that slot claimed. The existing maker Journal supplies exclusive
intent/lease files and durable acknowledgement handling. A POST refusal, timeout
or invalid acknowledgement retains its uncertain intent and lease; no retry or
alternate directory follows. Original files remain byte-for-byte unchanged.

A separately reviewed acceptance must name the replacement's acknowledged offer
and exact received bid. Both databases must then contain only those identifiers,
with the expected sent/received roles and preaccept states. Only the documented
inactive Bid role/progress fields may be null rather than zero. The native
original case directory must now exist; its encrypted contents are not read.
The ordinary native controller retains its original one-shot take slot.

## Limits and validation

This is a local same-owner filesystem fence, not a defense against whole-profile
rollback or another independently started author racing admission. Operational
review must retain exclusive use of both dedicated profiles and the native case.
Read-only snapshots do not lock the stock engines against later state changes.
No missing inventory is interpreted as healthy, and no old offer is ignored.

Focused fundless validation:

- `PYTHONDONTWRITEBYTECODE=1 python3 scripts/tests/test_basicswap_offer_recovery.py`
- `node --test scripts/__tests__/basicswap-offer-recovery.test.mjs`

Tests use public synthetic records, temporary SQLite databases including a
committed WAL-only pending action, the actual maker Journal and command logic,
and inert runtime adapters. They do not start peers, authenticate, contact a
network, sign, enroll custody or publish an offer. Source qualification is
separate from any operational review, execution, stock acknowledgement or trade.

## Generated bid-role evidence

`scripts/generate-basicswap-bid-role-fixtures.py --reference /ABSOLUTE/REFERENCE
--write` owns `crates/basicswap-desktop-engine/tests/fixtures/stock-bid-roles.json`.
Use `--check` instead of `--write` to compare without modifying it. A mode is
mandatory, and the reference must be clean at the exact pinned commit. Required
Python dependencies belong to the operator's separately qualified reference
interpreter; the generator never installs or downloads them.

The generator AST-selects the normal `postXmrBid` constructor by its
`amount=amount` argument, excluding the reversed `amount_to` constructor. It
selects `processXmrBid` separately and extracts only literal role/progress
keywords actually present. It does not invent inactive flags. The unchanged
AST-extracted `saveBidInSession`, actual `DBMethods.queryOne` and `describeBid`
run on independent `:memory:` databases. The artifact includes source, generator
and persistence-method hashes, raw constructed/roundtrip roles and the required
public wire projection. Explicit null values remain null. No BasicSwap instance,
wallet, operational state or network is used.

The recovery acceptance regression consumes the generated received-bid wire
object. It adjusts only public timestamps to the synthetic command window and
binds the fixture's exact amounts, identities and IDs. The inactive null remains
unchanged through the preaccept check and mocked acknowledgement. Missing
active/inactive fields, a null active role and missing/null generic reverse flags
refuse before an acceptance POST. This is serialization compatibility evidence,
not a native executable qualification or permission to act on any live case.
