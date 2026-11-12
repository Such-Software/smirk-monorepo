# swap-core

> Status: draft · Updated 2026-10-24 · Applies to: Smirk client source

`swap-core` contains experimental BasicSwap messaging, proof verification,
Litecoin transaction graphs and encrypted protocol and settlement records. All
optional capabilities are disabled by default. The separately gated native
LTC/WOW leader implements cached settlement and fixed recovery; ordinary messaging
artifacts do not enable it. Implemented library operations do not establish
wallet release qualification.

[Native settlement](SWAP_SETTLEMENT.md#implemented-leader-path) owns the current
leader scope, active-message timing, selected-backend trust assumption and
remaining activation criteria. Funded follower and reversed-role support require
separate implementations and qualification.

## Implemented scope

The current interoperability target is BasicSwap v0.19.2 at
`d9313b20fc131251b50a4cf1cbcabeefbb006656`, adaptor protocol 8. The v0.19.0
reference and protocol 7 details below describe the earlier implementation and
retained historical cases. A new stock operation still requires its own reviewed
source, runtime and admission evidence.

The original reference was [BasicSwap v0.19.0](https://github.com/basicswap/basicswap/tree/277b46b0278f1cc76199f7e847988647a1b36e38),
commit `277b46b0278f1cc76199f7e847988647a1b36e38`, distributed under the MIT license.
Message compatibility is limited to its Nostr transport and uncompressed SMSG
payload format 2. The separate public graph scope is described below.

| Component | Behavior |
| --- | --- |
| Nostr envelope | Verify kind 4859, `bsx` tag, canonical event ID, BIP340 signature and expiration |
| SMSG envelope | Verify bounds, ECDH-derived HMAC, AES-256-CBC padding, payload length and recoverable ECDSA sender signature |
| Message codec | Decode and canonically re-encode offers, offer revocations and Nostr connection requests/ACKs |
| Advertisements | Recognize BTC/LTC/XMR/WOW identifiers, supported protocol versions, nonzero amounts and basic lifetime/lock declarations |
| Observation cache | Bound storage, deduplicate SMSG identifiers, retain early revocations, reject clock rollback and refuse capacity exhaustion |
| Outbound advertisements | Prepare fixed-size privacy-chain adaptor offers with explicit fee declarations and maker-signed withdrawals |
| Outbound connections | Prepare encrypted requests and ACKs, bounded SMSG work and signed Nostr events with caller-supplied entropy |
| Durable outbox | Encrypt connection keys and exact events; reserve bounded retries before delivery; restore request/ACK progress |
| Browser custody | Dedicated regtest keys from fresh wallet unlock; session revocation erases owned key buffers |
| Browser bridge | Rust encryption, message preparation, retry reservation and authenticated ACK handling behind revocable WASM handles |
| Worker and relay runtime | Dedicated WASM worker, serialized foreground scheduling, bounded configured relay I/O and immediate pre-send custody checks |
| Browser storage | IndexedDB transaction completion, strict durability request and atomic checkpoint comparison |
| Unix storage | Exclusive file lease, checkpoint comparison, synchronized atomic replacement and private file modes |
| Route checks | Bind the announced key to the Nostr signature, SMSG sender, address namespace, offer and pending request; reject stale key replacement |

The codec preserves integer atomic amounts. It does not qualify chain-specific
amount limits, fee rates, funding scripts, output maturity, refund deadlines or
counterparty inventory. The raw codec retains all known offer fields; the typed
advertisement exposes only the inspected subset. Grin, ETH, two-scriptless-asset
pairs and settlement messages remain outside the ordinary interop and browser
surface. The separate [negotiation feature](#volatile-negotiation-codec-and-unverified-split-proofs)
adds bounded typed messages without settlement operations.

The receiver takes a dedicated messaging key supplied by its caller. It derives
no wallet or social identity keys and opens no Particl RPC connection. The Nostr
author and SMSG sender are separate identities. Public offer relay signatures do
not have to use the offer sender's key; direct-route announcements must use their
announced route key.

## Authentication and recovery boundaries

SMSG's sender signature authenticates the payload, not the envelope timestamp or
recipient. Its MAC covers the timestamp, IV and ciphertext. Because public offer
discovery uses a shared recipient key, an advertisement's envelope lifetime is
not independent proof of fresh maker consent. Rewrapping an old signed payload
can produce a different SMSG identifier. Deduplication and revocation here apply
to the original identifier, not every possible re-encryption of its payload.
A fresh authenticated negotiation and a fully validated transaction graph remain
necessary before funding.

Outgoing constructors require distinct caller-owned messaging and route keys.
Requests use the full advertised amount; partial fills and price negotiation are
not implemented. Entropy failures refuse preparation. SMSG work uses the pinned
reference target, at most 4096 attempts per call and a one-million-attempt total
budget. A worker can yield between calls. This is separate from Nostr NIP-13.

`prepare_offer` constructs a fresh offer from typed terms and explicit fee rates.
It does not reproduce negotiation or automation fields from an observed offer. It emits fixed-amount, fixed-rate adaptor offers for BTC/LTC paired with XMR/WOW,
preserves the commercial direction, declares Nostr transport and disables automatic
acceptance. Relative time locks are restricted to the reference default range of
two through 96 hours. Block-based locks and partial fills are excluded. Fee rates
remain integer declarations; their chain-specific limits, current adequacy and
available inventory require settlement admission.

`prepare_revoke` signs the original 28-byte SMSG offer identifier with the original
maker messaging key. The Nostr author may be a separate relay key. The caller
supplies the public discovery recipient. Withdrawal does not cancel existing
negotiations or discharge funded recovery obligations.

Publication envelope TTL is `max(3600, offer.time_valid)`. A short-lived offer can
therefore expire before its envelope. `MessageDraft::finish` refuses at the semantic
deadline, and `PreparedEnvelope::valid_until` exposes that delivery deadline
separately from envelope expiration. Publication persistence must retain that
deadline alongside the exact signed bytes. Request and ACK work also cannot extend the
underlying offer or request lifetime. `ConnectionDraft` remains a source-compatible
alias for the shared message worker.

The publication constructors are offline Rust APIs. They are not exposed by the
browser bridge or admitted by the connection-only durable outbox. Maker inventory
reservation, publication persistence, replacement tracking and wallet controls
remain prerequisites for a publisher.

`PreparedEnvelope` holds immutable signed bytes and their identifiers. Preparation
does not prove persistence, peer consent or funding authority. ACKs acknowledge a
route, not acceptance of a trade. See the proposed
[P2P interaction and recovery contract](P2P_SWAPS.md).

The observation cache and standalone route objects remain in memory. A
cache-capacity refusal must stop admission. Route expiration is scoped to this
unfunded handshake model, not to funded recovery obligations.

Parsing deliberately rejects duplicate fields, nonminimal or overflowing
varints, unknown message fields, non-boolean values, malformed UTF-8, truncated
length-delimited values and ambiguous connection data. It requires one expiration
tag matching the SMSG lifetime, rejects timestamps over ten minutes ahead of the
supplied clock, and limits offers to 48 hours. The Python reference accepts some
noncanonical inputs that this implementation refuses. Compression, legacy SMSG
payload format 1, paid messages, incoming SMSG PoW enforcement and SimpleX transport
are not implemented. Transport-level rate limiting remains a prerequisite for
any network adapter.

## Encrypted connection outbox

`basicswap::outbox::Outbox` stores request/ACK sessions behind the same disabled
Cargo feature. Each record contains the exact signed event, offer and peer
identifiers, separate messaging and route keys, expiration, retry state, relay
acceptance and any authenticated peer ACK. The caller supplies a dedicated
32-byte storage key, a stable public wallet/network scope identifier and a
cryptographically secure, fallible entropy source. The experimental browser custody adapter supplies
domain-separated keys to the experimental Rust/WASM bridge.

Checkpoints use XChaCha20-Poly1305 with a fresh 24-byte nonce per write. Associated
data binds the format version and scope. Secret fields and plaintext serialization
buffers use zeroizing storage. Checkpoints are limited to 2 MiB and 16 sessions;
live records are never evicted to admit new work. At-rest encryption does not
protect an unlocked process or detect rollback to an older authentic backup.

The adapter sequence is:

1. Use `Outbox::create` for explicit initialization and `Outbox::open` for recovery.
   Missing or damaged data refuses recovery; initialization refuses existing data.
2. Call `enqueue` with a prepared request or ACK and its matching session keys.
   The session and exact event commit together. Duplicate enqueue preserves state;
   another event using an existing route key is refused.
3. Call `next_delivery` when a retry is due. It durably reserves an attempt before
   returning bytes. Publish those exact bytes only before the returned deadline.
   Eight attempts are permitted, with exponential delays starting at five seconds.
   A crash after reservation consumes an attempt even if publication did not occur.
4. Record positive configured-relay receipts with `relay_accepted`. Requests
   retry within their budget and deadline until `accept_ack` verifies the authenticated peer, offer and
   requested route key. Relay acceptance stops ACK retries but does not establish
   peer consent. Conflicting peer ACKs refuse; duplicate matching ACKs are idempotent.
5. On restart, enumerate `session_ids`, inspect `status` and recover messaging
   credentials with `session_keys`. An exhausted retry budget retains the session.
   `prune_expired` removes only expired, unfunded handshakes.

Expiry and the attempt budget persist across retries. A backward clock refuses
processing. Any failed or uncertain checkpoint write invalidates the current
outbox object, including cancellation while awaiting storage. Discard it and
reopen the store before further processing. The asynchronous store contract
requires atomic comparison of the previous ciphertext digest and durable
replacement. A stale writer cannot overwrite a newer checkpoint.

`basicswap::FileStore` implements this contract on Unix. The caller provides a
dedicated mode-0700 directory under a trusted parent. The adapter holds an
exclusive lifetime file lock, requires mode-0600 regular files with one link,
synchronizes the candidate checkpoint, renames it and synchronizes the directory.
After a crash before rename, the previous checkpoint remains authoritative and
uncommitted encrypted residue is replaced on the next write. This assumes a local
filesystem that honors locking, atomic rename and synchronization, with all
writers using the adapter. Keep its directory and lock file in place while open.
File operations are synchronous and belong on a runtime worker. Tests cover
close/reopen and injected failures; physical power-loss behavior is
not qualified.

The browser adapter and worker are described below. A Windows file adapter is
not implemented. The encrypted checkpoint is not a funded-swap recovery vault or
a multiparty nonce ledger. Wallet activation remains closed.

## Verification

Run the native and browser-target checks from the repository root:

```sh
cargo test --locked -p swap-core --features basicswap-interop --all-targets
cargo clippy --locked -p swap-core --features basicswap-interop --all-targets --no-deps -- -D warnings
cargo check --locked -p swap-core --features basicswap-interop --target wasm32-unknown-unknown
cargo build --locked -p swap-core --features basicswap-interop --example basicswap_fixture
```

The differential runner requires Python 3.11 through 3.13, the pinned dependencies in
`crates/swap-core/tests/reference-requirements.txt`, and a clean BasicSwap checkout
at the reference commit:

```sh
PYTHONDONTWRITEBYTECODE=1 python crates/swap-core/tests/basicswap_reference.py \
  --reference /path/to/basicswap --binary target/debug/examples/basicswap_fixture
```

The runner uses BasicSwap's actual message serializer, SMSG encryption/decryption
and Nostr signing functions. Rust-decoded identifiers, sender keys and canonical
message bytes must agree; Rust re-encodings are decoded again by BasicSwap. The
reference connection-request constructor and ACK handler run unchanged with
in-memory send/database adapters. Rust-generated requests and ACKs are verified
by the reference event checker, SMSG decryptor, sender recovery, work checksum and
target checks, canonical decoder and ACK handler. Rust-generated maker offers and
withdrawals additionally exercise the reference lock/lifetime validators, Bitcoin
message-signature verifier and withdrawal handler with in-memory database adapters.
Both commercial directions of WOW/LTC and XMR/BTC are checked, including withdrawal
before offer observation and work crossing semantic expiry. These fixtures do not
run full `processOffer` admission or qualify coin fee policies. Negative cases
exercise altered signatures, recipient keys, payload lengths, MACs, padding, expirations, offer
bindings and replayed ACKs. Keys are random, unfunded
and process-local; they pass to the fixture executable over stdin and are never
written to fixtures or logs. No wallet daemon, relay or funded swap is involved.
CI runs this lane explicitly while the wallet feature remains disabled. Outbox
tests additionally cover restart restoration, retry exhaustion, duplicate delivery,
peer ACK binding, failures and canceled futures before and after commit, stale
writers, unavailable entropy, checkpoint authentication, capacity and Unix file
permissions/exclusion.

## Browser storage and custody

`packages/core/src/swaps/basicswap` contains standalone TypeScript adapters. They
are not exported through the core entry point or called by the wallet UI. Custody
requires explicit enablement, the `regtest` network and a fresh password unlock.
Grace-cache restoration cannot grant swap authority.

`BasicSwapCustody` derives separate checkpoint and messaging keys using
HKDF-SHA256 over the wallet seed. The public scope binds the wallet fingerprint
and network; purpose strings separate both keys from wallet and social keys.
The messaging scalar uses bounded rejection sampling. Keys remain in memory.
The session wrapper imports borrowed buffers synchronously into revocable Rust
custody. No independent JavaScript copies are retained. Lock, session
replacement, detected expiry, explicit closure or a failed key consumer erases
the owned buffers and revokes attached storage. An expiry timer also closes idle
custody when a session deadline is present. Timers can be delayed in suspended
browser contexts; every operation rechecks the original wallet session.
JavaScript buffer erasure does not guarantee removal of copies held by the engine
or a consumer. This authority covers unfunded messaging, not spending.

`IndexedDbCheckpointStore` stores only opaque checkpoint bytes, indexed by the
public scope. Database creation is explicit. Missing database, invalid schema,
corrupt encoding, stale revision, unavailable strict durability or revoked
session refuses the operation. An absent scope returns `null`; the bridge preserves the Rust distinction
between explicit creation and recovery.
The SHA-256 revision comparison and replacement run in one read/write transaction
without an intervening `await`. Success requires the transaction's `complete`
event. A successful `put` request alone is insufficient. Writes request
[`strict` IndexedDB durability](https://www.w3.org/TR/IndexedDB/#dom-idbtransactionoptions-durability).
This is a browser storage contract, not evidence of physical power-loss survival,
protection against browser data deletion, backup rollback or profile corruption.
After any uncertain write the caller must discard and reopen its Rust outbox.

Storage operations are bounded by checkpoint size, eight active transactions and
a ten-second timeout. Session revocation aborts pending transactions and closes
the connection. A transaction can commit just before revocation; the operation
then refuses and recovery must inspect the committed checkpoint. The adapter has
no plaintext fallback or automatic reset.

Run the fundless browser checks with:

```sh
npx playwright install chromium firefox
npm run test:basicswap-storage -w @smirk/e2e
```

The suite uses temporary profiles and synthetic opaque checkpoint bytes. It tests
cross-tab writers, mutation of caller buffers, abort after request success, quota
refusal, malformed storage, scope isolation, queued-write revocation, browser
restart and schema changes in Chromium and Firefox. Core unit tests exercise real
wallet derivation, fresh-unlock admission and key-buffer revocation with random,
process-local wallet material. These adapter checks are separate from the
compiled bridge checks below. The worker and configured-relay checks below cover loopback delivery.

## Browser WASM bridge

`crates/swap-core/src/browser.rs` connects the Rust outbox to an asynchronous
JavaScript checkpoint store. `BasicSwapSession` couples that handle to fresh
wallet custody and IndexedDB. The bridge requires explicit `regtest` admission;
its TypeScript wrapper remains outside the core public entry point and wallet UI.
The normal `make wasm` artifact does not include these bindings.

The bridge imports checkpoint and messaging keys into Rust-owned storage and
generates route keys with browser-backed cryptographic entropy. It exports public
metadata and reserved delivery bytes, never private keys. Incoming events pass
through the Rust Nostr/SMSG decoder before request or ACK construction. Offers,
route acknowledgments and relay receipts retain the authority limits above.

Operations reserve the handle before their first asynchronous poll. Concurrent
calls refuse. The handle owns an abort registration for its pending Rust future;
closure cancels that future even if a host Promise never resolves. Cancellation
drops the future's owned state on its next poll. The wallet wrapper checks the
same session before and after each operation. A lock cannot release a late
successful result to the caller. Already-returned delivery bytes cannot be
recalled; the relay adapter rechecks authority immediately before sending.

Malformed candidate messages and other non-mutating refusals return
`BasicSwapRejected` while retaining usable state. Failed initialization, uncertain
writes and a poisoned outbox close the handle and require explicit recovery.
Unfunded drafts can be discarded. Proof-of-work calls remain bounded to 4096
attempts; the runtime yields between batches and enforces a local work budget.
The dedicated worker and relay runtime are described below.

Build and test with the pinned `wasm-bindgen-cli` version from `Cargo.lock`, a
clean pinned BasicSwap reference checkout and the Python environment described
under reference verification:

```sh
CARGO_TARGET_DIR="$HOME/Build/smirk/swap-browser" make wasm-basicswap
npm run test:basicswap-wasm -w @smirk/e2e -- \
  --pkg "$HOME/Build/smirk/swap-browser/basicswap-browser" \
  --python /path/to/reference-venv/bin/python \
  --reference /path/to/basicswap-reference
```

The default test selection includes Chromium and Firefox. `--browsers chromium`
selects the local Chromium lane only. CI runs both engines. Tests use actual Rust
checkpoints and wallet custody, a temporary browser profile and a pipe-connected
reference fixture. Only the password-encrypted test keystore and encrypted outbox
persist in the profile. Runtime test keys and passwords are neither logged nor
checked in. Profiles are removed after the run.

Checks cover authenticated recovery, corrupt and absent checkpoints, stale Rust
writers, cancellation before and after commit, rejected commit receipts, pending
host Promises, wallet lock, exact retry bytes after browser restart and the
separation between relay receipt and peer ACK. The reference fixture uses pinned
BasicSwap serializers, SMSG crypto and Nostr verification to check both outgoing
connection roles. This qualifies message interoperability with those libraries,
not a running BasicSwap service, live relay, funded swap or complete peer state
machine. Physical power loss, backup rollback and browser suspension remain
outside the verified scope.

## Dedicated worker and configured relay runtime

`basicSwapWorkerModule` implements the browser ABI through a dedicated Web Worker.
The caller supplies local worker and WASM module URLs with the current protocol
and host; URL credentials, queries and fragments are refused. Neither URL is
selected from peer messages. The normal wallet bundle does not instantiate this
worker or enable the feature.

Custody copies its messaging and checkpoint keys into transferable buffers. The
worker imports them into Rust and clears those JavaScript buffers. The host owns
the IndexedDB adapter and answers bounded storage calls from the worker. Wallet
lock terminates the worker, closes storage and rejects pending calls. A late
storage result cannot release a delivery. Worker startup and each operation have
a 30-second deadline; an unresponsive worker requires explicit recovery. Worker
termination is not a claim that every engine or operating-system memory copy is
erased.

`BasicSwapRuntime` exclusively owns the session after construction. Callers must
not issue competing session operations. Its 250 ms foreground loop serializes
state access and processes at most one relay receipt and one candidate ACK per
iteration. Public progress snapshots remain separate from that operation stream;
a null snapshot means state has not yet been read. Snapshots describe the last
completed operation and are not evidence of current relay availability. Explicit
request/ACK preparation yields between 4096-attempt work batches, with a maximum
of 4096 batches or 60 seconds. Incoming requests never trigger automatic ACKs.

Relay endpoints are explicit, distinct and limited to three. WSS is required;
an explicit fixture option permits WS only on literal IPv4/IPv6 loopback.
Credential-bearing URLs, fallback relays and NIP-42 authentication are not
supported. The adapter uses NIP-01 frames with kind `4859` and topic `bsx`.
A separate transport handle is necessary because the existing shared Nostr pool
can defer a send until after connection establishment and cannot enforce this
path's immediate custody check.

Connection attempts stop after five failures or disconnects per endpoint.
Connection establishment times out after ten seconds; reconnect delay grows to
30 seconds. Reconnection does not republish buffered events. The outbox alone
owns delivery attempts, deadlines and exact event bytes. The scheduler checks
socket readiness and backpressure before reserving an attempt, then checks
custody, deadline and socket readiness again immediately before each send.
Readiness may change while a checkpoint commits; an unused reservation remains
consumed. Bytes already passed to `WebSocket.send` cannot be recalled by lock.

Positive relay receipts require a matching publication on the same active
socket. Unsolicited, negative and malformed receipts cannot acknowledge an
outbox entry. Relay acceptance remains distinct from an authenticated peer ACK.
Unverified event identifiers never suppress later copies. Incoming candidates
are limited to 72 KiB each, 32 queued events and 256 KiB total. A shared token
bucket admits a burst of 32 frames and four frames per second thereafter, before
JSON parsing. Rust verifies candidate ACKs against at most 16 stored connections.
Browser WebSockets allocate received frames before application filtering; these
limits do not establish a browser network-layer memory bound.

After installing the lockfile dependencies, build the explicit worker artifact:

```sh
CARGO_TARGET_DIR="$HOME/Build/smirk/swap-browser" make basicswap-worker
npm run test:basicswap-runtime -w @smirk/e2e -- \
  --pkg "$HOME/Build/smirk/swap-browser/basicswap-browser" \
  --python /path/to/reference-venv/bin/python \
  --reference /path/to/basicswap-reference
```

The default integration suite runs Chromium and Firefox with dedicated workers,
a temporary browser profile, a loopback WebSocket relay and the pinned BasicSwap
library fixture. It checks exact publication bytes after restart, lost receipts,
corrupt ACK redelivery, both outgoing message roles, lock after durable retry
reservation and worker termination while awaiting host storage. Unit checks cover
socket generation, receipt matching, queue bounds, backpressure, retry admission,
clock reversal and detached input buffers. These checks are fundless.

This is a foreground runtime. Popup closure, service-worker eviction, prolonged
browser suspension, extension/desktop packaging, public relay policy and a running
unmodified BasicSwap service remain unqualified. There is no funded recovery
service or background spend authority.

## Live upstream transport qualification

The separate `live_transport_peer.py` fixture starts the pinned upstream
`NostrClient` in a child process. Its WebSocket reader and publisher threads,
SMSG receive path, request constructor, maker request handler, ACK constructor
and ACK handler run unchanged. An in-memory SQLite database uses the upstream
schema and row mapping. Test adapters supply messaging keys, address conversion,
a synthetic offer, bounded command dispatch and a bid-dispatch observer. No
pending bid is actually sent.

```sh
npm run test:basicswap-live-transport -w @smirk/e2e -- \
  --pkg "$HOME/Build/smirk/swap-browser/basicswap-browser" \
  --python /path/to/reference-venv/bin/python \
  --reference /path/to/basicswap-reference
```

Chromium and Firefox connect through a bounded loopback relay using their real
subscriptions. Commands to the Python process contain only public setup data;
connection requests and ACKs enter through its upstream WebSocket receiver.
Initiating offers and requests are captured at the relay and supplied explicitly
to browser preparation. Automatic browser discovery is not qualified. The delayed
ACK enters through the browser's inbound relay queue and runtime. Negative
assertions wait for a matching pong after the tested frame, then drain the
upstream message queue before inspecting state.
The checks establish:

- A corrupted request signature does not reach the upstream message queue or
  create a route; the subsequent valid copy creates a route and publishes an ACK.
- Relay acceptance alone leaves the browser route unauthenticated. After browser
  restart, its exact request bytes are retried and the delayed upstream ACK binds
  the expected route key.
- An explicitly prepared browser ACK activates the upstream pending route.
  Duplicate socket delivery does not repeat its bid-dispatch callback.

Each role uses a new random identity, in-memory peer database and temporary
browser profile. Private peer material never leaves the process. Browser keys
persist only through its encrypted wallet and checkpoint. The Python process
receives a restricted environment and accepts only the designated literal
loopback socket destination. The relay neither forwards traffic externally nor
writes events to disk. Shutdown joins upstream transport threads and removes the
browser profile; failed shutdown fails the check.

This is transport and route-handler qualification, not a running
`BasicSwap.start()` service. The pinned service still performs Particl wallet RPC
during startup. Its wallet lookup, complete message dispatcher, offer admission,
coin interfaces and settlement state machine are outside this fixture. The ACK
scenario uses a synthetic offer identifier and does not establish maker offer
publication or trade consent. Extension/desktop packaging and funded recovery
remain unqualified.

## Volatile negotiation codec and unverified split proofs

The `basicswap-negotiation` feature is disabled by default. It adds a separate
`basicswap::negotiation` codec for pinned v7 Bid (5), Split (6), Accept (7),
reverse intent (12) and reverse intent accept (13). It stops before lock/release
messages 8, 9 and 10. Neither the ordinary `WireMessage` decoder nor `receive`
accepts these new kinds, even when the feature is enabled. Existing browser
bindings and their acceptance surface are unchanged.

Bid `kbvf`, accept `kbvl` and reverse intent accept `kbvf` are private view scalar
shares. The typed payload, view wrapper and authenticated frame implement no
`Debug`, `Serialize` or `Deserialize`. Shares use zeroizing 32-byte storage with
explicit borrowed exposure. Payload encoding returns bounded zeroizing plaintext
without reallocating private bytes. These are canonical byte shapes only, not
scalar, point, transaction, signature or DLEAG validity checks. Never store decoded
or encoded negotiation plaintext in a public transcript or `PeerMessage` effect
journal. Future public journaling may retain encrypted Nostr envelopes and public
commitments; private recovery custody requires a separate review.

The dedicated `receive_negotiation` path shares the existing real Nostr signature,
SMSG HMAC, sender-signature recovery, decryption and envelope lifetime checks.
Only that path constructs `AuthenticatedNegotiation`. Callers cannot construct an
authenticated frame from their own typed sender fields. The codec accepts positive
u64 amounts, protocol 7 and initial validity intervals from 600 through 86400
seconds. It rejects unknown or duplicate fields, wrong wire types, nonminimal or
overflowing varints, truncated lengths, invalid UTF-8 and payloads over 48 KiB.
IDs are 28 bytes, public-key encodings 33 bytes and private view encodings 32 bytes.
Destinations are opaque nonempty bytes up to 64 bytes; no destination script or
key-hash semantics are admitted. Network declarations are UTF-8 up to 256 bytes.
Accept transactions are individually nonempty and capped at 32768 bytes, scripts
at 10000 bytes and the refund signature at 80 bytes; the total payload cap still
applies to their combination.

`ExpectedContext` retains a caller-owned wallet/network scope, direction, offer
and bid IDs, expected sender, recipient and route signer, and a deadline.
`check_binding` compares authenticated identities and available wire links. Bid
and reverse intent bind their offer ID and their own authenticated message ID as
the bid ID. Accept and reverse intent accept bind their body bid ID. Later kinds
carry no offer ID, so their offer association comes from retained context. Scope
is also caller association: the wire has no wallet/network field, and reusing an
authenticated parent under another caller scope cannot be detected. These checks
do not admit an offer, price, transaction graph or available funds. For both initial
kinds, binding also refuses at send time plus body validity, with checked overflow,
even if the envelope and caller deadline are longer. Later accept messages have
no body validity field, so their semantic deadline must come from independently
retained caller context; a live envelope alone is insufficient.

`ProofAssembly` holds one authenticated parent and four fixed chunk slots. Its
strict Nostr profile requires a 9000-byte prefix and sequences 1 through 4 of
11000, 11000, 11000 and 6893 bytes, totaling exactly 48893 bytes. Ordinary bids,
reverse intent accepts and final accepts in either commercial direction may be
parents; an initial reverse intent cannot. Split subtype is 1 for bid material
and 2 for final accept material. Each split must bind the bid, the actual parent
message ID, sender, recipient and route signer. The actual parent is not generally
the bid ID. Split parent IDs are required; legacy missing-parent fallback, other
chunk profiles and arbitrary sequences are outside this subset.

The effective deadline never increases. It starts at the minimum of retained
context, parent envelope expiry and, for an ordinary bid, parent send time plus
body validity. Each accepted split may shorten it. Clock regression, expiry and
split send times before the parent refuse. Every operation retains observed time,
including refused binding and incomplete completion checks. Once expiry is
observed, supplying an earlier clock cannot revive the assembly. Reordered chunks
are accepted, exact
duplicates are idempotent and conflicting bytes for an occupied slot permanently
poison the assembler. Binding or shape refusals leave accepted pieces unchanged.
There is no orphan queue, parent replacement, persistence or dispatcher. Completion
returns only readonly `UnverifiedDleag` bytes and binding metadata. Completion does
not verify a proof or grant signing, funding, broadcast or settlement authority.

The upstream parser and split receiver are more permissive about several malformed
forms, missing parents and chunk sequences. This is an explicit strict v7 Nostr
subset, not a claim that stock BasicSwap rejects every refused input. The separate
`basicswap_negotiation_fixture` and `tests/negotiation_reference.py` compare actual
pinned upstream message classes using only invalid public scalar markers and
public proof/transaction markers. The oracle emits booleans, counts, lengths and
marker-payload digests, never raw payloads or valid private shares. Unit tests
exercise real envelope authentication, identity/link refusals, bounds, reordering,
deadlines and equivocation; compile-fail tests preserve the formatting and serde
trait exclusions. Native and WASM checks do not qualify proof verification,
physical crash recovery, funded swaps or a running mainnet peer.

Run this optional lane separately, using the same clean pinned reference checkout
and Python environment described under Verification:

```sh
cargo check --locked -p swap-core --no-default-features
cargo test --locked -p swap-core --features basicswap-negotiation --all-targets
cargo test --locked -p swap-core --features basicswap-negotiation --doc
cargo clippy --locked -p swap-core --features basicswap-negotiation --all-targets --no-deps -- -D warnings
cargo check --locked -p swap-core --features basicswap-negotiation --target wasm32-unknown-unknown
cargo clippy --locked -p swap-core --features basicswap-negotiation --target wasm32-unknown-unknown --no-deps -- -D warnings
cargo build --locked -p swap-core --features basicswap-negotiation --example basicswap_negotiation_fixture
PYTHONDONTWRITEBYTECODE=1 python crates/swap-core/tests/negotiation_reference.py \
  --reference /path/to/basicswap --binary target/debug/examples/basicswap_negotiation_fixture
```

## Encrypted effect journal

The separate `basicswap-settlement-state` Cargo feature is disabled by default.
It exposes `basicswap::effect_journal::EffectJournal`, an inert record of
caller-prepared effects and caller-reported receipts. It is not a settlement
coordinator, dispatcher, signer or wallet capability. There are no browser
bindings, dispatch permits, attempt counters, expiry, pruning, deletion, reset
or recovery-to-authoring promotion.

The caller supplies a dedicated storage key and a separate `CheckpointStore`
namespace for each opaque wallet/network scope and record ID. The deterministic
`checkpoint_namespace` locator confers no exclusivity. Do not share an outbox
checkpoint directory or IndexedDB key with a journal. The private bounded codec
preserves the existing outbox format; journal encryption has its own versioned
AAD domain bound to immutable context.

Creation accepts nonempty public transcript bytes and computes a length-bound,
domain-separated transcript digest. Context binds scope, record ID and that
digest. Effect IDs additionally bind the logical slot, an explicit closed kind
tag, byte length and exact prepared bytes. `PeerMessage` and `Transaction` are
metadata labels; no negotiation, signature, transaction or protocol state is
validated. Transcript and effect bytes are retained verbatim. Spending keys and
signing nonces do not belong in this journal.

- `create` initializes once and returns an `Authoring` handle. Existing data,
  including corrupt data, refuses initialization.
- `record_intent` atomically stores slot, kind and exact bytes, returning only
  the computed effect ID. An exact duplicate is idempotent; conflicting kind or
  bytes refuses. Even duplicates must pass store compare-and-replace.
- `open_recovery` requires independently retained `ExpectedContext`, authenticates
  it and recomputes all stored bindings. It always returns `RecoveryOnly`, even
  for an authentic current checkpoint. Recovery cannot author any intent.
- Both modes may `acknowledge` an existing slot and expected effect ID with a
  nonempty receipt. Acknowledgement is only an external caller report. Identical
  reports are idempotent; conflicting reports refuse. They never change context,
  kind or prepared bytes and establish no chain, relay or funding authority.
- `mode`, `context` and `snapshot` return results and refuse a poisoned handle.
  Snapshots are owned inert copies, cannot be revoked and provide no current-store
  freshness or dispatch authority. Authentic older backups remain possible;
  reopening them still cannot restore authoring.

Limits are 256 KiB of transcript, 128 KiB per effect, 4 KiB per receipt,
32 effects and 384 KiB across transcript, effects and receipts. Empty byte fields
refuse. Checkpoints remain capped at 2 MiB, including JSON expansion and AEAD
framing. Plaintext and owned payload buffers use zeroizing storage. Every restore
validates schema, bounds, context, recomputed IDs and slot/ID uniqueness. The
journal is poisoned before encoding and storage replacement; entropy errors,
failed or uncertain writes and cancelled persistence require reopening in
recovery mode. These rules record intent and reports, not exactly-once effects
or protection against an unlocked process or rollback of authentic storage.

Focused native checks use
`cargo test --locked -p swap-core --features basicswap-settlement-state --all-targets`
and strict Clippy with the same feature.
CI also checks the disabled default and the feature on `wasm32-unknown-unknown`.
Tests exercise injected errors and cancellation on both sides of commit,
stale-writer CAS including duplicate writes, authentic older recovery,
context/domain confusion, malformed authenticated state and every declared bound.
The private codec has independent bidirectional compatibility coverage for the
previous outbox envelope, AAD and schema. No physical power-loss, browser journal,
funded recovery or settlement execution is qualified by these checks.

## Settlement prerequisites

1. Follow the [mainnet settlement plan](https://git.such.software/such-gitea/smirk-monorepo/pulls/82):
   qualify direct Smirk-to-stock BasicSwap WOW/LTC mainnet swaps in both roles
   and commercial directions, including recovery. Stock-to-stock runs are
   diagnostic only, not a required baseline. Qualify extension/desktop lifecycle
   behavior and the full peer with its coin interfaces. The regtest transport
   fixture above and this inert journal do not satisfy that requirement or enable
   mainnet transport. Add durable publication state and inventory reservation
   around the offline offer/revocation constructors before enabling maker
   publication. Keep messaging, per-route signing and spending keys separate.
2. Specify the complete WOW/LTC transaction graph against the pinned BasicSwap
   adaptor protocol. Cover both commercial directions, proofs for secret release,
   refunds, compensation and split-proof message binding. Verify current
   mainnet consensus acceptance before wallet activation.
3. For interactive multiparty signatures, persist nonce consumption before
   releasing a signing response and prevent reuse across retries, tabs and
   restored backups. Existing Grin signing helpers do not provide this guarantee.
   Review WOW/LTC deterministic OtVES and restoration behavior for that protocol;
   its nonce requirements are distinct from Grin's interactive signing scheme.
4. Qualify Grin separately with current absolute-height kernels and preauthorized
   recovery transactions. NRD serialization does not establish mainnet support.
   Grin aggsig and Bitcoin Schnorr are distinct signature schemes despite sharing
   secp256k1. The ignored Grin adaptor round-trip requires resolution and reference
   verification before it can support funded swaps.
5. Add client-side chain observation, fee adjustment, reorganization handling,
   privacy-chain scanning and recovery sweeps. Ordinary wallet balance responses
   are insufficient evidence of a correctly funded swap.

No consensus change, trusted setup or legacy XMR/WOW `unlock_time` is required
for this message compatibility work. These checks establish a bounded codec and
handshake subset, not a completed BasicSwap peer or an atomic-swap implementation.

## Maintenance checklist

- [x] Implemented behavior is separated from settlement prerequisites.
- [x] Reference revision and reproducible checks are identified.
- [x] Parsing, authentication, capacity and recovery limits are explicit.
- [x] New wallet functionality remains disabled.
- [x] Documentation contains no credential values or private operational evidence.

## Disabled public-input cryptographic verification

`basicswap-proof-verification` is disabled by default and depends on
`basicswap-negotiation`. The ordinary browser allowlist does not expose it.
The offline Rust module `basicswap::verification` verifies two fixed public
statements from BasicSwap v0.19.0:

| API | Exact input and binding |
| --- | --- |
| `verify_dleag` | 48,893-byte DLEAG proof, 252 bits and pinned default generators; the proof prefix must equal the expected canonical 33-byte secp256k1 and 32-byte Ed25519 public keys |
| `verify_ecdsa_otves` | 196-byte encrypted ECDSA signature, expected 33-byte signing key, separate 33-byte encryption key, and exact 32-byte message |

The DLEAG secp prefix corresponds to the negotiation encryption keys `pkasf` or
`pkasl`, which are distinct from the signing keys `pkaf` or `pkal`. The pinned
refund-spend equation uses signer `pkaf` with encryption key `pkasl`; the ordinary
claim equation uses signer `pkal` with encryption key `pkasf`. This primitive API
cannot establish those role choices or the authenticated provenance of their
negotiation parent.

Ed25519 admission uses the pinned canonical, non-small-order, prime-subgroup
point predicate. Encrypted OtVES s is not subject to a low-S restriction.
The return types have private constructors and immutable getters. They retain
the exact public inputs and SHA-256 of the proof or ciphertext; they cannot be
deserialized into a verified result. Callers must reverify retained bytes.
These statements provide no session binding, peer authentication, authorization,
transaction validation, recovery guarantee or funding permission. The public Rust API
exposes no proving, signing, decryption, extraction or caller-selected C context,
generator or bit-count interface. The shared C translation units still contain
namespaced secret-side functions; those functions are not exposed by this Rust API.

The vendor tree and its licenses are preserved byte for byte. Build-time checks
validate every file against `SOURCE_MANIFEST.json`, copy it into Cargo `OUT_DIR`,
and apply `verification/guards.patch` only to the two reviewed files listed in
`guards-manifest.json`. The patch applier requires exact paths, positions,
contexts, hunk sizes and before/after SHA-256 hashes. The generator
`scripts/generate-basicswap-verifier-guards.py --check` validates these generated
review artifacts. Cargo builds need no download or network. A generated C macro
namespace covers secp256k1, Ed25519, sodium and associated public identifiers so
the pinned verifier can coexist with the existing Grin C library. Each verifier
call uses its own aligned, bounded preallocated context, without mutable global
state or entropy.

WASM C compilation requires clang and llvm-ar, supplied by the installed Rust
LLVM tools or the system LLVM package. The C build also uses the existing
`crates/secp256k1zkp/wasm-sysroot` stdio and stdlib declarations, alongside the
verifier-owned minimal string, inttypes and sys/types headers. Fundless
verification commands:

```sh
cargo check --locked -p swap-core --no-default-features
cargo test --locked -p swap-core --features basicswap-proof-verification --all-targets
cargo clippy --locked -p swap-core --features basicswap-proof-verification --all-targets --no-deps -- -D warnings
cargo clippy --locked -p swap-core --features basicswap-proof-verification --target wasm32-unknown-unknown --no-deps -- -D warnings
cargo build --locked --release --target wasm32-unknown-unknown --manifest-path crates/swap-core/tests/wasm-proof-verification/Cargo.toml
node scripts/basicswap-verification-wasm-smoke.mjs crates/swap-core/tests/wasm-proof-verification/target/wasm32-unknown-unknown/release/basicswap_verification_wasm_smoke.wasm
```

The retained public fixture exercises valid statements, individual argument
bounds, public-key/message bindings, native Grin coexistence and actual safe
Rust API execution in Node WebAssembly without imports. The test-only WASM
exports are fixed-fixture harness functions, not browser product APIs. Native
reference comparisons use `examples/basicswap_verification_fixture.rs` and the
independent Python oracle in `tests/proof_verification_reference.py`. Reference
wrapper hashes alone do not attest its loaded native library; the reference
setup must retain pinned forced-vendor build evidence.

Defensive regression fixtures cover an identity commitment sum and an identity
verification point. Both are rejected normally by the guarded build. The fixture
generator uses public point arithmetic and retains no private witness. These
checks do not establish comprehensive malformed-input safety or a cryptographic
audit. Exact embedded ref10 ancestry remains unresolved in the
[license inventory](../crates/swap-core/vendor/basicswap-secp256k1/LICENSE_INVENTORY.md);
source checks do not establish binary-distribution clearance.

## Litecoin public transaction graph

The separate `basicswap-ltc-graph` feature is disabled by default. It constructs
the ordinary native SegWit Litecoin lock script/output and four unsigned child
templates: refund, leader refund-spend, follower swipe and successful claim. It
strictly compares them against BasicSwap v0.19.0 commit `277b46b0278f1cc76199f7e847988647a1b36e38`.
The Rust module uses public keys, supplied lock transaction bytes, explicit
satoshi amounts, P2WPKH destinations, CSV delays and sat/kvB fee rates. It
also computes BIP143 SIGHASH_ALL digests for the four child transactions.
The successful claim fee is the refund fee plus the pinned 12-satoshi buffer.

`SuppliedLockTransaction` checks canonical encoding, bounded counts and size,
version, locktime, unique non-null input references, empty scriptSig and Litecoin
output ranges. `Graph::build` additionally requires a unique exact swap output
matching the public terms. Empty scriptSig does not prove that an input spends a
SegWit output. No authenticated funding prevouts,
input signatures, ownership, unspentness, actual funding fee, change ownership,
chain inclusion or deadline evidence is admitted here. Funding witnesses are
preserved as supplied data; their validity is outside this module.

`Graph::validate` compares unsigned transaction templates against a freshly
constructed canonical graph. It refuses witnesses and all changed child fields.
This strict subset may refuse encodings or fee variations an upstream individual
validator permits. It creates no signing or broadcast authorization. Refund-spend
and swipe outcomes are separate branches. A swipe is compensation in Litecoin,
and does not by itself prove recovery of the original Wownero deposit.

The two public CSV inputs may be unequal within one mode. This is a graph
primitive, not admission of an ordinary protocol-v7 LTC/WOW offer. Those offers
negotiate equal time-based delays, additional minima, and release margins.
The fixed one-block refund-spend delay starts from the refund transaction;
lock1 starts from the funding transaction and lock2 from the refund transaction.
Wall-clock expiry is insufficient evidence for any of those chain conditions.

Run the native tests, WASM checks and actual upstream differential with:

```sh
cargo test --locked -p swap-core --features basicswap-ltc-graph --all-targets
cargo clippy --locked -p swap-core --features basicswap-ltc-graph --all-targets --no-deps -- -D warnings
cargo clippy --locked -p swap-core --features basicswap-ltc-graph --target wasm32-unknown-unknown --no-deps -- -D warnings
cargo check --locked -p swap-core --no-default-features
cargo build --locked -p swap-core --features basicswap-ltc-graph --example basicswap_ltc_graph
python3 -m venv /tmp/smirk-ltc-reference
/tmp/smirk-ltc-reference/bin/pip install -r crates/swap-core/tests/ltc-reference-requirements.txt
PYTHONDONTWRITEBYTECODE=1 /tmp/smirk-ltc-reference/bin/python crates/swap-core/tests/basicswap_ltc_reference.py \
  --reference /path/to/clean/pinned/basicswap --binary target/debug/examples/basicswap_ltc_graph
```

The runner imports the actual pinned `LTCInterface` with BasicSwap's hash-pinned
coincurve fork. Its C dependency is the source commit and archive hash declared
inside that pinned fork. CI explicitly selects those values and disables system
library substitution. PEP517 build-tool dependencies remain governed by the fork's
build requirements. This lane compares protocol behavior and establishes no
binary reproducibility. It compares constructors, validators and BIP143 hashes over
public synthetic input references, with network and RPC attempts refused. It
checks time/block CSV encodings, integer fee rounding, nonzero lock-output
positions and tampered fields. It does not start BasicSwap, Litecoin, Wownero,
LWS or Electrum, and establishes no consensus acceptance or completed swap.
A full isolated regtest peer and the private-key/adaptor, persistent recovery,
funding admission and observation layers remain separate required work.


## Authenticated negotiated proof verification

`verification::verify_negotiated_dleag(&mut assembly, &parent, now)` joins the
existing volatile `ProofAssembly` to the authenticated parent and the pinned
DLEAG verifier. It completes the assembly at the supplied time before checking
that the parent still matches its retained context, exact parent identifier,
split subtype and proof prefix. Completion enforces the shortest accepted split
expiry, parent and retained deadlines, equivocation poison and the clock
watermark. A failed later parent or key check still advances that watermark.

The authenticated parent kind derives the role: ordinary bid kind 5 and reverse
intent acceptance kind 13 carry follower signing key `pkaf` and subtype 1;
acceptance kind 7 carries leader signing key `pkal` and subtype 2 in either trade
direction. The advertised signing key must be a canonical compressed secp256k1
point. The assembled proof must verify against the separate encryption and
Ed25519 spend-share public keys in that parent's authenticated prefix.

`VerifiedNegotiatedDleag` has private constructors and immutable public getters:
`binding`, `role`, `signing_public_key`, `encryption_public_key`,
`spend_public_key`, `proof_sha256` and `checked_at`. It retains no parent private
view share or transaction bytes and cannot be deserialized into verified state.
The binding records the caller's retained scope, direction, offer/bid links and
expected messaging identities; envelope authentication cannot independently
prove a scope or an offer association absent from its wire message. `checked_at`
is a historical observation, and later use must recheck the current retained
context and lifetime.

This step associates genuine cryptographic evidence with the exact authenticated
negotiation message. It does not validate private view-share scalars, a combined
spend key, transaction graphs, fees, timelocks, transaction signatures, recovery
custody or chain state. The result provides no funding permission. The Cargo
feature remains disabled by default, with browser allowlists unchanged.

## Disabled offline follower refund capsule

`basicswap-secret-capsule` is disabled by default and absent from browser/native
product activation. It adds only a volatile ordinary LTC/WOW follower policy:

1. `PreparedFollower` consumes fresh caller-owned, zeroizing session entropy and
   derives a dedicated KAF with HMAC-SHA256 rejection sampling. The derivation
   separates purpose, scope, offer, messaging peers, route and deadline. It has
   no bid ID: that ID depends on the later encrypted bid containing PKAF.
2. The prepared key exposes only public PKAF. A consuming bind later requires
   the caller-retained actual bid ID, an authenticated Accept, its exact
   verified negotiated leader DLEAG, retained
   context, canonical transaction graph and valid leader refund signature.
   The returned handle retains the earliest context/parent/proof-split expiry.
3. `RefundCapsule::sign_once` removes its signing key before checking the clock
   or signing. k256 produces a deterministic low-S DER SIGHASH_ALL signature for
   the canonical refund digest. There is no arbitrary-message signing API or
   caller-selected nonce. A failed attempt consumes that handle too.
4. Public `SignedRefund` can encode stock MSG3 only after an externally supplied
   OtVES ciphertext verifies against this session PKAF, the leader's separate
   DLEAG encryption key and the exact refund-spend digest.

The sealed secret producer has only a refusing implementation. DLEAG proving,
OtVES secret signing, decryption and extraction remain unavailable. Existing C
secret paths are not exposed: their variable-time operations, secret-bit control
flow and incomplete cleanup need separate cryptographic review. No wallet key
is imported, and no private view/spend share is generated by this slice.

Entropy/candidate buffers and retained k256 signing keys use their zeroizing
lifetimes. This is not a proof of complete erasure of compiler/library stack
copies, a side-channel audit or a durable nonce ledger. Recreating identical
entropy and context recreates the key. Fresh entropy and unique scope remain
caller obligations; no clone, serialization, import or restart-authoring API
exists for the secret handles. HMAC and RFC6979 are existing dependencies, with
no new cryptographic algorithm or prover dependency added.

This policy does not prove funding input ownership, prevouts, chain inclusion,
fee affordability, timeout margins, peer admission, recovery readiness or funds.
There is no persistence, dispatch, chain access, background scheduler or UI
activation. Successful stock handler verification is compatibility evidence,
not completed client-owned settlement.

The required source CI runs enabled/default checks, doctest refusal properties,
native/WASM Clippy and a separate actual-stock lane after the pinned reference
setup. The latter generates only transient synthetic test keys/proofs and
passes entropy through child stdin. It forbids network, disables core dumps,
returns no secret diagnostics and uses the unchanged stock MSG3 handler with
actual LTC cryptography plus inert storage/action hooks. A changed signature
must refuse. The Python/C test oracle has no real-secret erasure guarantee.

```sh
cargo check --locked -p swap-core --no-default-features
cargo test --locked -p swap-core --features basicswap-secret-capsule --all-targets
cargo test --locked -p swap-core --features basicswap-secret-capsule --doc
SMIRK_CAPSULE_REFERENCE_PYTHON=/path/to/pinned-venv/bin/python \
  SMIRK_CAPSULE_REFERENCE=/path/to/clean-basicswap-277b-reference \
  cargo test --locked -p swap-core --features basicswap-secret-capsule --lib \
  actual_stock_handler_accepts_capsule_msg3_and_rejects_changed_signature -- --ignored
```

`VerifiedNegotiatedDleag::checked_at` records the verification clock;
`valid_until` carries the assembly's actual shortest expiry. Neither value
means continuing authorization or runtime health.

## Internal asynchronous vault core

The default-off protocol-vault feature also compiles a private async core. It has
no application entrypoint, platform storage adapter, signing producer or funding
permission. The existing synchronous vault, B2 statements and platform stores are
unchanged. The async checkpoint has a separate format, with no migration or
authoring reopen. Authenticated observation cannot establish backup freshness.

Beginning an operation reserves the handle before returning its future. Dropping
that future without polling returns only the in-memory reservation, with no
entropy, context or store work. Revocation prevents that restoration. Once polled,
any cancellation or error poisons authoring. A successful operation requires an
operation-bound terminal commit acknowledgement, exact authenticated readback and
fresh session, generation, fence and clock checks before releasing any result.

The combined store contract owns an opaque nonclone grant and requires atomic
fence plus ciphertext-revision comparison. An adapter supervisor must retain
queued work independently of a canceled caller, and release only its own fence
after terminal outcomes. No-submission and terminal-abort evidence are distinct
from an uncertain commit. Dropping a future does not prove asynchronous cleanup.

The explicit non-release `basicswap-protocol-vault-async-fixtures` feature exposes
only fixed synthetic scenario IDs. Native tests and a no-import, memory-bounded
WASM fixture step through enqueue, effect, terminal callback and reply delivery.
They cover cancellation, stale fences, malformed acknowledgements, uncertain
writes and clock/session changes. They do not qualify filesystem or IndexedDB
durability, browser suspension, process recovery or packaged wallet custody.

The separate default-off `browser-protocol-store` feature binds that private core
in the same browser realm to the protocol storage supervisor. Fixed imported
host functions retain the actual JS grant; Rust imports its committed fence and
checks exact epoch, namespace, operation ID, digest and owned byte copies. Host
terminal cleanup outlives a canceled Rust await or outward cleanup timeout. The
explicit `browser-protocol-store-fixtures` feature exercises real async-v1
AEAD/CAS/readback with fixed Rust-only synthetic key material and public digests.
Its headless Chromium/Firefox lane covers abort, unknown commit, cancellation,
clock/session loss, two contexts and observation after restart. It does not admit
wallet entropy, approval, production worker isolation, physical durability,
authoring reopen, backup freshness or funding. Existing worker IPC and codecs are
unchanged; no application imports this bridge.

### Closed native follower custody integration

The optional `basicswap-native-follower` feature implements only the ordinary
Follower/LTC-for-WOW proof exchange. It validates a received offer and committed
CONNECT request with an authenticated ACK, freezes the approval and both routes,
and uses the existing asynchronous fenced storage core with an explicit v2
checkpoint. Sync-v1, async-v1 and B2 encodings remain unchanged.

A retained arithmetic workspace is allocated before fresh protocol secrets.
Independent signing, spend, view and proof-seed material stays in encrypted custody;
a finite alias check refuses obvious equal or opposite representations without
resampling. The proof computation requires a committed Started record. The proof
and then the actual encrypted Bid plus four Split envelopes are committed and read
back before any ciphertext is returned. Outbox alone owns the messaging keys and
pins the connection; this does not qualify durable key retention across restart.

The explicit fixture selector runs genuine encryption, peer decryption,
ProofAssembly and public DLEAG verification in native Rust and WASM. It emits only
a fixed public proof digest. Its instrumented store proves contract behavior, not
filesystem or IndexedDB durability. AEAD and fencing do not detect restored older
backups; v2 reopen is observation-only. Later encoding allocates bounded buffers;
the retained workspace bound is not a whole-session allocation or erasure claim.

This selector alone provides no reverse follower, leader, transaction signing,
networking or funding path. The separate owned follower preparation and its
remaining settlement requirements are described in
[native swap settlement](SWAP_SETTLEMENT.md#implemented-follower-preparation).
Application activation remains closed. The proof calculation completes
synchronously inside a polled operation; its result is suppressed on later guard
failure. Envelope work yields between bounded batches. Platform cancellation and
background survival still need separate implementation and qualification.

### Closed own-offer and responder custody prerequisite

The default-off `basicswap-own-offer` feature adds one owned ordinary LTC-for-WOW
maker offer and one responder ACK to the existing Outbox owner. Its explicit
own-offer-v2 format has separate authenticated associated data; legacy Outbox-v1,
follower-v2 and B2 encodings remain unchanged. It does not migrate or reopen an
authoring handle. Observation retains public IDs only.

Outbox generates and retains the maker messaging and route keys, invokes the
existing typed offer and ACK encoders, and checks the actual received CONNECT
request. Exact terms, both fee declarations, approval, scope, event identities,
keys and encrypted bytes are committed under CAS and authenticated readback before
the private checked products are returned. A separate responder-route constructor
consumes those products; locally created messages are never labeled received.

Every storage await and bounded work continuation checks the current approval,
scope, generation, monotonic clock and revocation context. Cancellation or an
uncertain write poisons the owner. A receive-time authority failure also poisons;
a malformed peer payload alone leaves a live offer usable. ACK expiry is checked
through final readback. A retained orphan cannot be recreated as fresh authority.
The fixed native/WASM fixture uses actual peer encryption and verification;
it does not qualify physical durability, queue supervision, backup freshness or a
platform lease adapter. No leader protocol shares, proof, signing, publication,
application activation or funding is enabled by this prerequisite.

### Public LTC lock observation, source only

`basicswap-ltc-graph` exposes `ltc_observation::LockObservationTarget::from_graph`.
The constructor first validates the complete canonical public graph, then derives
the lock outpoint, amount, P2WSH script and lowercase mainnet `ltc1` address. Its
target digest binds the existing graph digest, display-order txid bytes, big-endian
vout and value, script, and length-prefixed address padded to 90 bytes. Public
structure does not prove input ownership, funding, inclusion or unspentness.

The explicitly imported core `swaps/basicswap/ltc-observation` module performs one
cancellable observation through the existing SDK registry and Smirk UTXO provider.
It reads the tip, history and UTXOs for that one lock address, then the tip again:
at most four requests, with no retry, fallback, discovery or polling. Bounded reads
are opt-in; existing API and provider calls keep their absent-option behavior.
Success and error bodies are streamed and counted before parsing. Address reads
are limited to 1 MiB and 4096 rows, and tip reads to 16 KiB. Each request has at
most 10 seconds, clipped to the original 15-second observation deadline through
body consumption. Cancellation and registry/client routing generations are checked
across awaits and immediately before exposure, including A to B to A changes.
Wall-clock or monotonic-clock rollback refuses freshness. Serialized receipts do
not retain same-realm freshness, and no receipt grants authoring authority.

Evidence is `backend_relative`: the in-process client routing tuple identifies a
service URL, dialect and generations. It does not authenticate a saved user choice,
the operator's upstream Electrum connection or an independently verified best chain.
A future application integration must consume the actual resolved saved backend
configuration from its owner controller and explicitly review its operator/full-node
trust policy. Self-hosted service remains a viable choice; this slice introduces no
browser SPV or full-consensus requirement.

Negative history heights and zero UTXO heights mean backend-reported unconfirmed
state. Positive heights must agree when both target rows are listed. A missing row
is `not_listed_in_response`, with non-atomic incomplete coverage and no combined
depth conclusion. It never proves transaction absence or a spent output. Moving
tips produce `unstable_snapshot`; equal tips still cannot establish an atomic
snapshot or detect same-height block replacement because this API exposes no block
hash. Only coherent, complete observations with equal tips report a backend-relative
depth. The listing has no script field: script association comes from the local
graph and backend address query, not a remotely authenticated output script.

There is no app entrypoint or barrel import, startup action, activation selector,
wallet access, protocol state transition, signer, broadcast or funding capability.
This is an inactive source boundary with fixed public fixtures and fake-fetch tests.


## Closed foreground owned-journal prerequisite

`basicswap-fenced-outbox` adapts the unchanged owned-offer-v2 Outbox ciphertext
to the asynchronous fenced storage contract. `browser-protocol-owner` adds a
private one-use constructor shared by the trusted wallet foreground. Neither
selector is enabled by default, and no app entrypoint imports its controller.
It creates an initialized journal, observes a retained journal, or closes its
owner. It cannot enqueue an offer, generate messaging keys, deliver a message,
construct a protocol actor, sign a transaction or admit funding.

The controller captures the actual unlocked wallet object, raw session
generation and abort signal, resolved backend and operation-password policy.
Its foreground confirmation displays only fields committed by MakerApproval:
amounts, fees, offer and relative-lock durations, and deadline. Destination and
future graph fields are rejected. A separate nonzero owner generation supports
a fresh keystore whose raw generation is zero. Actual platform entropy and a
rollback-checked wall clock remain required; imported claim text or a descriptor
cannot substitute for the private approval capability.

Purpose-separated HKDF-SHA256 derives a stable wallet/network root in the
trusted wallet context. Only a scoped 32-byte root enters the fixed WASM import,
and both transfer copies are wiped. Rust derives the Outbox protector and owns
the unchanged authenticated codec. The opaque browser store acknowledges real
transaction completion and exact readback; uncertainty revokes the owner and
retains host work through actual terminal cleanup. It makes no physical disk
durability claim. Unpolled futures submit no storage work; dropping a polled
operation poisons authoring and preserves the current operation identity.

The bounded public descriptor is an explicit observation lookup hint. A fresh
unlock plus the descriptor recomputes its namespace and authenticates the record.
Missing descriptors remain unknown. Observation has a new bounded live window
without extending the original approval deadline, and its result confers no
authoring or freshness. Automatic descriptor discovery, durable funded-case
indexing, browser suspension recovery and cross-record atomicity remain absent.
The `browser-protocol-owner-fixtures` lane uses a disposable genuine wallet in
headless Linux Chromium and Firefox; packaged desktop and extension acceptance
and any financial activation require separate evidence.

### Disabled wallet-owned OFFER and responder bridge

The optional `basicswap-owned-messaging` module continues the original initialized
owned journal through one OFFER, one matching full-fill CONNECT and one committed
ACK. It pins the same Outbox into the existing `OwnedResponderMessaging` after
exact encrypted-record readback. It never creates a protocol actor or funding
approval. `browser-owned-messaging` adds methods to the fixed foreground owner
artifact; existing owner-only artifacts retain their previous method surface.
Defaults and `browser-interop` do not enable either selector.

The original handle requires fresh explicit foreground consent and the existing
operation-password policy before preparing these messages. Its private one-use
permit binds the original session, generation, descriptor, approval, public
discovery recipient and narrowed deadline. The old initialization prompt grants
no messaging permission. The original wallet object and cancellation signal remain
authoritative. Both JS and the retained shared Rust lifetime narrow their deadline;
they do not create a replacement owner or retain another wallet root.

Each operation reserves its phase before returning a future. Original owner,
clock, epoch, fence and applicable author grant are checked across awaits and
before exposure. Malformed peer traffic preserves the offer only after another
fresh owner and grant check. Authority loss, rollback, cancellation and uncertain
storage outcomes revoke it. Existing typed storage outcomes and terminal cleanup
remain distinct; lock release waits for actual outstanding storage completion.
The shared lifetime contains no journal or actor reference, avoiding an Rc cycle.

Only bounded committed public wire bytes and metadata return, with
`fundingReady:false`. A committed OFFER or ACK consumes its exposure slot even
when interruption suppresses the result. Exposure is not a physical send: bytes
can be copied, and this module has no sender. A later transport needs original
owner admission immediately before each send and separately reviewed exact-byte
retry/restart recovery. Reopen remains authenticated observation-only and returns
IDs, never a renewed author or resend capability. Mainnet discovery/relay policy,
funding input reservation, graph approval, signing and protocol actor creation
remain separate closed boundaries.

The fixture selector uses the same bridge and original phase scheduler. A bounded
ignored native test exchanges public frames only through private subprocess pipes
with pinned offline stock code, which validates OFFER/ACK and constructs CONNECT.
The actual WASM fixture consumes that same CONNECT and compares public transcript
digests. Disposable peer keys stay internal; frame bodies are not retained in logs
or evidence artifacts. The browser runner separately exercises an actual disposable
wallet, foreground/password flow and IndexedDB/Web Locks. Random wallet runs compare
custody properties, not byte parity. Python audit/source guards prohibit network
and service use; they are not an OS sandbox. Installed extension, desktop release,
transport delivery and funded operation require separate evidence.
