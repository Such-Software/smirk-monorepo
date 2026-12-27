# Wallet browser integration tests

> Status: active · Updated 2026-12-13 · Applies to: Smirk client source

Playwright drives the real MV3 extension against an explicitly selected backend.
The suite supplies release evidence for the scenarios that execute. It does not
prove live chain behavior, desktop integration or store readiness by itself.
Gitea CI runs fundless lane guards and the BasicSwap browser suite described
below. It excludes the ordinary backend-dependent browser suite, packaged-wallet
release suite and live financial lanes. Historical GitHub E2E workflows are not
evidence that the current release passed integration.

## Desktop EigenSwap

Run `node packages/e2e/demo/eigenswap.mjs --check` for the offline quote,
review, cancellation, uncertain relay and settlement screens. Run
`node packages/e2e/demo/eigenswap-layout.mjs` to check keyboard interaction,
hit targets and recovery across themes and window sizes. The layout test
also checks that previewing a file does not start settlement.

Use `node packages/e2e/demo/eigenswap.mjs --capture` for a labeled simulation
with the real controls. The recorder accepts no wallet or network input.
It uses fixed examples and checks each frame before recording. The video
does not establish that a trade settled. Check the maker and taker against
the [private chains](../../docs/EIGENSWAP.md) separately.

## Previous release upgrade

Run from the candidate checkout with the old release commit available locally.
Use the published Chrome ZIP for 0.3.5, 0.3.6 or 0.3.7 and a strictly newer
candidate matching the checkout's extension manifest. For example

```sh
node packages/e2e/scripts/privacy-unsigned.mjs --upgrade-from /path/to/smirk-wallet-chrome-v0.3.6.zip /path/to/unpacked-0.3.7
```

The script checks the published ZIP digest and loads the matching historical
source for fault injection. For each interruption it closes Chromium, replaces
the extension at the same path, checks the extension ID and both runtime
versions, and repeats the recovery checks below. It deletes only its temporary
profiles and copies. A wrong archive, missing source or unchanged version fails
the test. See [Ethereum upgrade and recovery](ETHEREUM.md) for the Anvil run.

## Packaged themes

Run `npm run test:packaged-themes -w @smirk/e2e` on a built Chrome extension.
Set `EXTENSION_DIST` to check an unpacked release. The test opens a disposable
wallet at 380 × 600, selects each registered theme, checks Home and Settings
for overflow and visits every Settings panel, including Connection options.

## Onboarding on an unreliable connection

Run `npm run test:onboarding-policy -w @smirk/e2e` against a built Chrome
extension. Set `EXTENSION_DIST` to an unpacked candidate to test that build.
The offline test delays the first response, simulates DNS failure, HTTP 503,
a timeout and an invalid policy, then succeeds after one manual retry. Only
anonymous reads of the selected server's capabilities are permitted. The
test stops before entering recovery words. It cannot diagnose an ISP block.

## Interrupted XMR and WOW payments

Run `npm run test:privacy-release -w @smirk/e2e` against a built Chrome
extension. Set `EXTENSION_DIST` to the unpacked release directory to test that
candidate. For local builds use `make wasm WASM_WOW_SPEND_PREPARATION=1`
followed by `npm run build:ext -w @smirk/e2e`. The combined `e2e` script
runs this regression before the backend suite.

Each case uses a fresh Chromium profile and fictional outputs. A test bundle
on an inert page writes a real encrypted reservation, stops at a specific
checkpoint and checks that another send is blocked. After restarting Chromium,
the packaged popup handles unlock, review, cancellation and release. Another restart
must show an empty recovery list. Cancel a new fee review, then interrupt
again at the other checkpoint in the same profile. After the second release,
the test bundle runs the checkout's send handler with the candidate WASM.
A replacement must reach the pre-broadcast callback exactly once. The test
stops there. After restart that signed payment must still block a new send
and refuse release. A separate signed control checks the packaged popup
never offers a release button. Neither case exercises live settlement.

For each coin, the clean-profile run also simulates one earlier successful
submission entirely in memory. It closes the popup before consenting to a
second payment's release and checks that both records survive. Three manual
lock cycles must clear the session, hide the payment controls, and restore
the identity header after unlock. The fixture supplies a new mock sign-in
after each lock. Close again immediately after approving release. On restart
the hold must be gone or still block duplicate sends until explicitly released.
The earlier receipt must survive and the next replacement must sign once.
The receipt simulates submission only. The separate core tests cover
previously observed blocks.

The tip fixture opens the “Release hold” dialog with the candidate CSS. It
checks the dialog and controls across eight window sizes in each theme
before testing cancellation and explicit release.

The test covers both coins with a normal reservation, an interruption before
signing after reselecting the same endpoint, and a signed payment. It checks
that a different endpoint and a stale plan cannot release the reservation.
It does not need a live backend, a funded wallet or an existing profile.
A successful click or a duplicate refusal alone is insufficient evidence.

## Native startup privacy

The [manual macOS lane](NATIVE_STARTUP_PRIVACY.md) uses an isolated, unfunded
candidate and process-scoped PKTAP capture. Native, DNS and WebKit positive
controls are mandatory. Its UI-only mode cannot qualify network silence.

## Run the fundless release check

Use a disposable local `smirk-backend-core` instance with its own PostgreSQL
database. Allow unfunded registration, disable payment/invite gates and external
chain services, and generate its authentication secrets in the launching process.
The backend must not load a production `.env`. Runtime-generated values remain
in child-process environment or memory, never command arguments or output.

```sh
npx playwright install chromium

# Build and test against the same local API. The API mount is required.
VITE_SMIRK_BACKEND_URL=http://127.0.0.1:8080/api/v1 npm run build:ext -w @smirk/e2e
BACKEND_URL=http://127.0.0.1:8080/api/v1 E2E_MIN_EXECUTED=1 \
  npm run test -w @smirk/e2e -- tests/fundless-release-review.spec.ts
```

`fundless-release-review` generates a fresh phrase and password at runtime,
registers against the real local backend, verifies the coin-detail Send shortcut,
checks password-setting cancellation and wrong-password refusal, reopens the
wallet within its grace period, and checks that Lock revokes another open window.
It neither imports a funded wallet nor broadcasts a transaction. A focused pass
proves this scenario only; the explicit execution floor is not the full-suite gate.

`build:ext` builds workspace dependencies before bundling the extension. Changes
to UI test IDs need a rebuild. Preflight checks that the bundle targets the same
backend as the tests and that its capabilities endpoint answers. A network error
or wrong build refuses; it does not become a skipped success.

## Fixed public-origin authentication lane

[The separate public-auth procedure](public-auth/README.md) owns the exact source,
completed Fleet deployment, explicit execution input, private process handoff and
cleanup requirements. Its supported source check is `test:public-auth-guards`.
A local fundless result does not admit that public lane or any financial action.

## Exact-release disposable permission lane, macOS

`scripts/fundless-release.mjs` selects the reviewed replacement run 11979 Chrome
zip by its fixed SHA-256. It extracts into a new private temporary directory and
reuses `proveBuild`; it never imports or edits the generated live candidate.
The ordinary compiled-backend preflight remains unchanged. This separate lane
instead drives the released pre-wallet Backend picker and verifies its stored
loopback selection before creating a wallet.

The source guard command includes a generic fresh Chromium cleanup regression,
with no extension or wallet. `--check` launches no browser, backend or wallet:

```sh
npm run test:fundless-guards -w @smirk/e2e
node packages/e2e/scripts/fundless-release.mjs --check /absolute/path/to/smirk-wallet-chrome-v0.3.1.zip
```

After source/privacy/cleanup review, use `--browser-check ZIP BACKEND_SOURCE PG_BIN`
to build the clean pinned backend offline, start a private PostgreSQL cluster and
exercise the real release's worker and pre-wallet backend selection. Its database
must still have zero identities. `--permissions` with the same arguments adds
fresh runtime wallet generation, Nostr denial/approval, explicit WOW
denial/approval and same-origin return. It imports no mnemonic, seeds no origin
grant and calls no payment or signing API. These scenarios do not establish
Wowngeon login, account recovery, payments or Firefox compatibility.

The separately reviewed `--game-browser-check ZIP BACKEND_SOURCE PG_BIN GAME_SOURCE`
starts actual Wowngeon from the fixed clean source pin in `fixtures/fundless-game.mjs`,
after an offline locked `npm ci` in its isolated `src`, with its own database in the new private cluster.
The existing public `~/.npm` cache is an explicit build input. User/global npm
configuration is disabled, project `.npmrc` refuses, installation output is
withheld and any temporary npm logs are private and discarded. Source and lockfile
remain unchanged; the result records the game source pin, lock SHA-256 and successful
offline installation. A preexisting `node_modules` directory alone proves nothing.
It replaces the synthetic origin with the game at the same selected local port,
checks financially closed readiness and follows the real Tavern account link to
the normally visible lobby Smirk control,
then stops before wallet generation. `--game-login` with those arguments adds a
fresh wallet and actual game button clicks: WOW denial, Nostr login-proof denial,
explicit retry and successful NIP-98 verification, same-account reload, then
wallet account adoption after removing only the new game session token.
Signed events, bearer tokens and identity values stay in the page or private DB;
only equality/count booleans leave them. No payment or payout is enabled. These
game stages require their own source/privacy review before wallet execution.
The independent child `--invoice-browser-check ZIP BACKEND_SOURCE PG_BIN GAME_SOURCE`
uses the same exact release and backend, with its own fixed game source for standalone-invoice
restoration. `GAME_SOURCE` and `assertGameSource` retain the original free/auth pin `6fca516`;
`INVOICE_GAME_SOURCE` and `assertInvoiceGameSource` admit only reviewed invoice source `65a5f962`.
Both wrappers share one private clean-source, lockfile, dotenv and npm-configuration guard. The
operator supplies a directory, never an expected source commit. All child source checks and its
runtime source evidence use the child wrapper; the original auth environment and zero-financial
SQL remain unchanged. The explicit source-only cross-lane regression runs against local source
fixtures, cloning them privately so it never dirties either reviewed worktree:

```sh
FUNDLESS_AUTH_GAME_SOURCE=/absolute/path/to/clean-auth-game \
FUNDLESS_INVOICE_GAME_SOURCE=/absolute/path/to/clean-invoice-game \
node --test packages/e2e/fixtures/fundless-game-source.test.mjs
```

The child explicitly selects a local credits-only
checkout with a visible “Local invoice-denial fixture, not an official service” hosted-by label.
It does not set an operated-product profile or use a public production origin. Its extra sandbox
port belongs only to a refusing loopback RPC double. The double permits one fixed public recipient
allocation and empty balance/receipt reads, rejects and counts unknown or send/relay methods, and
has no wallet, node or transaction implementation. Its recipient comes from the existing public
`dapp-payment.spec.ts` fixture at the release's declared source. Neither the double's validation
response nor this scenario proves checksum validity, recipient ownership or real subaddress creation.
The browser-check child uses normal game checkout and paid-play acknowledgement controls to create
one actual pending database invoice, then stops before wallet generation.

After separate source review, `--invoice-denial` with those arguments generates a new unfunded
wallet, selects the local backend through supported onboarding and links it through the existing
typed game-auth flow. It creates the invoice through the real credits checkout, requires the released
“Send WOW?” heading, fixture origin, exact eleven-decimal amount, complete recipient and memo, then
clicks only **Deny**. It checks the durable cancellation and same-invoice reload/reconnect without
new wallet prompts. No origin grant is seeded; explicit WOW access from real login is required.
“No grant” here means no purchased entitlement, not absence of the necessary origin permission.
Only this child permits one pending invoice. It still requires zero credits, purchased grants,
paid games, payouts and outbox rows, one RPC allocation and zero observed send/relay/refused calls.
The original auth stages and their zero-financial SQL remain unchanged. This independent local
fixture does not qualify official paused production, payment approval, broadcast, real receipt
monitoring, confirmation, credit fulfillment or a live receiving wallet. Production stays closed.
Proxy counters describe only proxy-observed traffic; native connection containment and disabled
backend financial features are separate controls. All normal capture, process ownership and cleanup
guards remain required. Neither child is admitted for wallet execution merely by adding its source.

Official operated-profile production preflight is a separate source check. This
loopback fixture uses its own local origin and does not sign as a public deployment.
Every consent or signing popup must show its expected request heading and the
exact public fixture origin before Approve or Deny; WOW consent also shows WOW.
The existing refusing proxy leaves Socket.IO's real polling fallback available;
it does not admit WebSocket upgrades. Backend and game liveness are checked before
and after the browser and final bounded read-only DB assertions. Cleanup of both
servers, browser descendants, private PostgreSQL and the fixture remains required.

The declared approved client source is provenance metadata; matching the zip
hash does not independently verify that source claim or a release signature.
The backend pin is declared beside the release hash in
`fixtures/fundless-release.mjs`. Provide a separate clean worktree at that pin,
the PostgreSQL binary directory, the locked Node dependencies and installed
Playwright Chromium. Cargo uses its existing dependency cache with `--offline`;
missing cached inputs refuse rather than downloading inside the fixture. The
shared Cargo/Rust toolchain caches are build inputs; the browser profile,
database and backend working environment are fresh and private.
The fixed owner-only compiler target cache is
`~/Build/smirk-fundless/backend-d40bc7039ad9/target`; source cleanliness and locked
offline Cargo validation run each time, then the regular backend binary is hashed.
Only compiler output enters this cache. Runtime secrets, profiles and databases
stay in the disposable directory or child environment.

The backend, database and browser run under one inherited `sandbox-exec` policy:
only the selected loopback TCP ports and Unix sockets under the new private
fixture directory are permitted. `MAC_CHROMIUM_TMPDIR` keeps Chromium's
Singleton/IPC sockets within that directory. A grandchild verifies allowed loopback plus denied unlisted TCP,
external IPv4/IPv6 TCP, UDP and the resolver Unix socket. A launch-time proxy
forwards only the fixture origins, refuses selected financial-path patterns and
records only proxy-observed counters. It is secondary accounting, not proof of
universal broadcast absence. Disabled backend features and private database
assertions are separate evidence.
Chromium resolver flags are secondary controls. Delegated DNS through system
services is not qualified, so the proof claims connection containment, not zero
public-hostname DNS queries. No production connection or registration is allowed.

All child output is withheld. Existing capture guards and private reporters stay
active. Profiles and sanitized test results remain in the disposable directory;
raw backend/browser output is discarded. Fresh secrets exist only in memory, the child environment and the new
wallet's own temporary storage. A pass is emitted after cleanup. Unknown owned
process or database cleanup retains the fixture and refuses. Do not invoke
this lane with an owner profile, existing-wallet inputs or a production environment.

## Grin transfers

The fundless Grin persistence lane uses actual wallet custody, IndexedDB and
Web Locks in Chromium and Firefox. It covers competing tabs, namespace isolation,
exact signed-artifact retention, duplicate submission suppression, uncertain
commits and native transaction aborts. It also covers sealed active-reservation
migration, histories exceeding active capacity, interrupted cache cleanup and
exact cached recovery while new authoring is blocked. Historical records remain
retained. It uses fresh synthetic wallets and makes no backend or chain calls:

```sh
E2E_MIN_EXECUTED=selected npx playwright test -c packages/e2e/playwright.grin-session.config.ts
```

After `make wasm`, the actual wallet WASM checker exercises standard and invoice
ceremonies, validation-only finalization, omitted invoice fees, deterministic
payer replay and required explicit offset input:

```sh
node scripts/grin-wallet-flows-wasm.mjs --pkg crates/smirk-wasm/pkg
```

It uses synthetic in-memory inputs and makes no backend or chain calls. Genuine
independent peer production and consensus validation are covered by
[the native reference tests](../../crates/grin-ext/tests/README.md).

The controller lane runs the actual wallet WASM, encrypted session custody,
Chrome storage, IndexedDB and Web Locks in isolated Chromium extension profiles.
Two loopback API doubles model separate backend routes. It exercises standard
sends and invoices in both directions, cached responder replies, competing valid
responses, backend/provider revocation, browser interruption between durable
preparation and input-hold writes, clean restart and exact-byte retry
after an uncertain broadcast. Cached backend replies retain their original route
across reopen; changing backends preserves manual armor and refuses automatic
delivery through the new backend. A stalled response body must drain when the wallet
locks without losing the durable submission intent. The fixture resolves compiled
core and WASM packages from the current worktree. A genuine priced scan can retire
selection holds when every expected own output is present and prior inputs are
absent, while preserving the submitted phase and signed bytes. A backend change
during the tip request prevents the subsequent credential scan and retirement.
This selected-backend observation does not establish chain confirmation; a
no-change transaction remains held without separate affirmative evidence:

```sh
E2E_MIN_EXECUTED=selected npx playwright test -c packages/e2e/playwright.grin-ceremony.config.ts
```

This lane uses synthetic outputs that have never existed on a chain. It does not
render the wallet UI, start a full backend or LWS, or qualify a packaged wallet,
Grim build, Tor delivery or funded transfer. The storage lane separately covers
Chromium and Firefox; the controller lane requires Chromium extension APIs.
Complete-transfer acceptance requires standard sends and invoices in both
directions between the default and moon.vote backends, plus a pinned independent
wallet peer. Manual Slatepacks can cross backend boundaries. Automatic Tor
receipt requires a compatible receiver; Tor connectivity alone is insufficient.
Failed delivery must preserve the original exchange for fallback and exact-byte
retry. Public-backend funded execution is separate from this CI lane.

## BasicSwap native swaps: v0.3.2 qualification

BasicSwap has two separate gates: implemented fundless source integration, and
planned packaged-wallet settlement qualification. The v0.3.1 provider-swap lane
does not cover native P2P swaps. Its run selection and existing evidence remain
version-specific. The v0.3.2 target does not activate an unqualified pair.

### Fundless browser suite

Install the locked JavaScript dependencies and Chromium/Firefox. Build the assets
package and the separate experimental WASM artifact, then prepare the clean
reference checkout and Python environment specified in
[swap-core](../../docs/swap-core.md#verification). Use absolute paths:

```sh
npm ci
npm run build -w @smirk/assets
npx playwright install chromium firefox
CARGO_TARGET_DIR="$HOME/Build/smirk/swap-browser" make basicswap-worker
npm run test:basicswap -w @smirk/e2e -- \
  --pkg "$HOME/Build/smirk/swap-browser/basicswap-browser" \
  --python /path/to/reference-venv/bin/python \
  --reference /path/to/basicswap-reference
```

`scripts/basicswap-suite.mjs` is the suite entry point used by required source CI.
`--list` lists checks without running them. Each browser layer runs in a separate
process, with Chromium and Firefox required. The suite checks artifact access,
Python execution and reference admission before starting browsers. It stops at
the first failed check and imposes a five-minute deadline per process. On timeout
or interruption it sends SIGTERM, allows five seconds for Playwright cleanup,
then kills remaining members of the owned process group and fails the run. Forced
termination cannot prove cleanup of independently detached browsers; those
processes and disposable profiles may require local cleanup. Debug logging and
capture are refused by the wallet E2E capture policy before peers or browsers start.
The suite runner requires a POSIX host; CI uses Linux. Its offline guards run through
`npm run test:basicswap-suite-guards -w @smirk/e2e`.

| Implemented layer | Evidence supplied |
| --- | --- |
| Storage | IndexedDB persistence, concurrent writers, revocation and restart |
| WASM bridge | Real encrypted Rust checkpoints, custody cancellation and reference message compatibility |
| Worker and relay | Dedicated worker execution, bounded delivery, pre-send lock checks and exact retries |
| Live upstream transport | Pinned BasicSwap WebSocket client and route handlers, both connection roles, corrupted/duplicate messages and delayed ACK recovery |

The individual `test:basicswap-*` commands remain available for diagnosis.
A partial run does not satisfy this suite. These tests use temporary browser
profiles, random unfunded keys, in-memory peer state and loopback relays. They
load source fixtures, not release extensions or desktop packages. Full BasicSwap
service startup, automatic wallet offer discovery and settlement are outside the
implemented suite. The precise adapter boundaries are owned by
[swap-core](../../docs/swap-core.md#live-upstream-transport-qualification).

### Native settlement controller regression

The separate `basicswap-native-settlement-wallet.mjs` runner exercises the actual
wallet keystore, IndexedDB, foreground password approval and Rust/WASM settlement
controller. Build the paired native product and `browser-funded-leader-fixtures`
artifacts with product admission, plus the wallet WASM package, then run:

```sh
node packages/e2e/scripts/basicswap-native-settlement-wallet.mjs \
  --pkg /absolute/path/to/funded-fixture \
  --wallet-pkg /absolute/path/to/wallet-wasm \
  --out /absolute/path/to/new-results-directory --browser chromium \
  --admission /absolute/path/to/admission.json --expect-admission ADMISSION_SHA256
```

Required source CI runs both Chromium and Firefox. The eleven cases cover sealed
capsule creation, funding and exact retries after restart, physical MSG4/MSG5
relay delivery, deposit and claim validation, WOW sweep, fixed refunds, missing
service capabilities, delayed I/O cleanup and expired operation approval. Each
case uses a fresh browser profile and loopback sources. A distinct, default-closed
synthetic qualification binds fresh wallet custody to the admitted artifact tuple
and exact loopback origin. Initial funding requires the original handle's real
encrypted recovery-file download, file chooser readback and fresh password
verification. The runner records the disposable source projection; it does not
activate a production release row or qualify external file-picker focus behavior.
An owned Node worker retains the synthetic counterparty and produces CONNECT,
BID/splits, MSG3 and its real cryptographic claim. Only bounded public protocol
inputs and outputs cross the browser binding. The genuine leader, wallet, saved
file, funding and recovery operations stay in the selected browser. This does not
qualify Firefox follower performance; chain observations remain synthetic. A passing result
qualifies source integration, not a packaged wallet or funded mainnet trade.

### Native follower funding regression

`basicswap-native-follower-wallet.mjs` uses two isolated Chromium profiles with
actual wallet keystores, protocol owners, native recovery and the WOW spend
ledger. The maker uses a fixture artifact for synthetic chain evidence; the
taker uses the separately admitted product artifact. Both share one Core source
cohort. The maker uses fresh synthetic enrollment and its dedicated installer;
the taker uses the declared ledger selectors. A separate, default-closed funding
qualification binds the disposable maker to the exact loopback origin and
artifact tuple. Each projection is recorded. Ordinary WOW transaction
production remains disabled.

The runner checks encrypted recovery-file save and reopen, durable signing and
submission intent, an ambiguous submission without retry, and cancellation of a
pending Watch request. It requires the exact artifact hashes embedded in the
runner and a clean source checkout. Linux execution verifies the Chromium
namespace and seccomp sandboxes. The loopback-only cases use fresh disposable
wallets; they do not contact a public chain or move funds.

```sh
node packages/e2e/scripts/basicswap-native-follower-wallet.mjs \
  --admission /absolute/path/to/admission.json \
  --admission-sha256 ADMISSION_SHA256 \
  --fixture-pkg /absolute/path/to/maker-fixture \
  --wallet-pkg /absolute/path/to/wow-signing-wallet \
  --out /absolute/path/to/new-results-directory
```

A relocated admission is a separate descriptor with retained original evidence
and unchanged artifact hashes. This regression covers follower funding and
resource cleanup. It does not qualify settlement, cold recovery, a packaged
wallet or a funded mainnet trade. Required source CI runs its offline guards
and checks the fixture types; the artifact-bound browser run is separate.

### Native follower redemption and restart recovery

`basicswap-native-follower-economic.mjs` uses the same arguments, artifact
admission and Linux sandbox as the follower funding runner. Its live case
continues the exact signed WOW deposit through the native LTC claim and maker
WOW redemption. Its restart case first submits an invalid maker release, checks
that committed recovery ciphertext is unchanged, retires the original owner,
restarts the browser profile and opens the saved file through `NativeSwapSession`.
The restored controller must refuse new funding and accept the authenticated
release before claiming. HTTP arrival counters retain refused duplicate attempts.

The maker fixture constructs synthetic selected-node evidence for the actual
public deposit bytes. Product admission and transaction validation remain in
the native consumers. These cases use loopback chain sources and disposable
wallets. They do not establish mainnet acceptance, a complete BasicSwap peer,
packaged wallet behavior or standalone recovery after losing the wallet profile.
Required CI runs the source guards and fixture type checks; a completed browser
run requires its separate artifact-bound result.

### Ordinary forward follower Session and UI

`basicswap-ordinary-follower-session.mjs` uses the same fixed CLI as the follower
funding runner. Its artifact association remains closed in
`ordinary-forward-session-profile.mjs` until the coherent producer's exact
product, fixture and wallet receipts are reviewed. It accepts no runtime pin,
selector or browser override.

The follower mounts the actual `NativeSwapSession`, route and panel. The driver
scans the selected relay, selects the real offer and uses rendered controls for
consent, protocol messages, encrypted recovery-file save/reopen/verification,
WOW deposit signing and LTC claim submission. The admitted product glue is
unchanged before its normal production seal; the new follower fixture installs
no native, wallet or storage-write hooks. Read-only ledger facts bind the actual
WOW POST to its retained signing and submission intent.

The counterparty deliberately retains the instrumented synthetic maker and its
authenticated evidence fixture. Credit checks exercise waiting, unavailable,
verified and a synthetic reported-anchor change that removes completion, then
restore valid evidence without another claim POST. These are synthetic selected
source observations. They do not qualify live chainwork or a live reorganization,
two ordinary product roles, packaged clients, production activation or release
video. Reports retain those boundaries and each source projection explicitly.

Offline guards run with `node --test packages/e2e/scripts/ordinary-forward-session.test.mjs`.
After the workspace libraries are built, typecheck the fixture with
`npx tsc -p packages/e2e/tsconfig.ordinary-follower.json`. The artifact-bound Linux
Chromium execution remains a separate result from those source checks.

### Required before native swaps are enabled

The following release scenarios are planned and are not implemented by the
fundless command. Start with WOW/LTC in both commercial directions and both
participant roles. Qualify BTC and XMR separately; this BasicSwap lane does not
establish Grin or ETH peer support. Every enabled pair, protocol revision and
platform needs its own complete result.

| Required scenario | Acceptance evidence |
| --- | --- |
| Packaged wallet | Run the exact Chrome/Firefox extension or desktop candidate, bind its digest to source, and exercise the P2P UI without test-only preparation calls |
| Full peer and discovery | Start the pinned unmodified BasicSwap service and required coin interfaces; discover real offers over an isolated relay and verify terms before negotiation |
| Take and publish | Take an offer and publish, replace, expire and withdraw an offer; reserve inventory across competing requests and ordinary sends; publication grants no funding authority |
| Settlement | Validate the complete transaction graph, fund each role, observe chain acceptance and confirmation, and reconcile both final assets and fees |
| Refund and compensation | Exercise every reachable cancellation, refund and compensation branch; verify the actual recovered asset and amount, including peer loss, fee pressure and reorganizations |
| Persistence and lifecycle | Reopen after popup closure, lock, worker suspension, browser/desktop exit and interrupted writes; recover uncertain broadcasts without duplicate signing or funding |
| Concurrency and hostile messages | Refuse conflicting tabs, stale backups, changed terms, malformed/split proofs, repeated accepts and unavailable chain evidence |
| User recovery | Show persistent progress and the correct recovery action; retain funded records and recovery access when discovery or new swaps are disabled |

The release run must bind the client artifact, test source, peer revision, coin
binaries, network parameters and selected cases. Record actual case outcomes,
public transaction identifiers, chain observations and reconciliation. An absent
peer, unsupported role, missing recovery path or skipped required case is
incomplete qualification. Message ACKs, a rendered balance and elapsed time alone
do not establish settlement or refund eligibility.

Use fundless fixtures for protocol and fault regressions. Funded native-swap
qualification uses mainnet directly, with a separate reviewed financial lane,
explicit custody enrollment and bounded spending admission. Its durable in-flight ledger and recovery records must survive failed
runs; cleanup must not delete profiles with unresolved funds. The current
fundless suite's disposable-profile cleanup is unsuitable for that lane. Keep
capture and secret logging closed, and retain private run evidence in the journal.
The public peer adapter reads only the stock bid endpoint's default projection.
It never requests private extra fields, follows redirects or promotes a peer's
terminal label to settlement confirmation. Its loopback HTTP regressions run with
`test:basicswap-suite-guards`; they do not start a complete peer or move funds.
No funded-wallet enrollment or activation is established by those checks.


`fixtures/basicswap-mainnet-budget.mjs` retains a campaign's immutable mainnet
scope, review digest and operator-supplied LTC/WOW caps. Each intent reserves its
full amount plus maximum source fee before acknowledgement. Reservations remain
cumulative across restart; duplicate intents require reconciliation, and reported
transaction IDs or refunds never release capacity. The exclusive local writer
lease has no automatic stale takeover. Missing, unsafe or uncertain storage
refuses further writes. This is public accounting evidence, with no sender or
funding authority. Whole-directory rollback, cloned campaigns and hostile writers
under the same owner require independent custody and intent reconciliation;
the helper does not establish those protections or qualify the financial lane.

The separate `fixtures/basicswap-settlement-transactions.py` observer accepts only
an externally quiesced, standalone, owner-only SQLite snapshot. It neither reads
a live peer database nor creates or copies a snapshot. It verifies the pinned
source and public schema profile, then selects only bid-linked public transaction
IDs and public state/height metadata through a read-only connection and column
allowlist. It does not select credential data, key shares, signatures or raw
transactions. Snapshot producer authenticity remains external evidence. A recorded
ID may precede broadcast, and database state or height proves neither chain
inclusion nor confirmation. Missing IDs and ambiguous WOW spender purpose remain
unknown. The allowlist includes normal adaptor types 7 through 14, plus LTC
mercy (16) and swipe-sweep (18) public IDs; other transaction types refuse.
Mercy transaction data may contain a private key share and is never selected.
Those IDs establish no recovery proof. Synthetic SQL regressions run in
`test:basicswap-suite-guards`; they do
not establish a funded trade or full peer operation.

The UI and recovery semantics remain owned by
[P2P swaps](../../docs/P2P_SWAPS.md). A candidate without the required evidence
keeps native swaps disabled.

### Stock peer dependencies only

`scripts/setup-basicswap-full-peer.py` prepares dependencies for the clean pinned
BasicSwap reference on a POSIX host, using an explicit Python 3.12 or 3.13 interpreter and a fresh
private absolute directory. The default `--check` is a local preflight with no
writes or network. Explicit `--prepare` creates a new venv, preserves all upstream
non-coincurve requirement hashes, installs public-index binary dependencies with
`--require-hashes`, and reuses the reviewed forced-C source-build helper for the
pinned coincurve fork. Occupied targets refuse; failed attempts retain their
owned logs and require a different fresh directory for another attempt.

The final diagnostic imports BasicSwap, LTCInterface, WOWInterface and prepare
without instantiation. It caches the public stdlib architecture probe before
blocking later Python-mediated process, network and filesystem-write attempts;
context blinding during coincurve import is permitted. Private-key constructors
and secret-side signer/prover entrypoints remain refused in that diagnostic.
The public receipt records source/requirement/helper/archive/native artifact and
log hashes. PEP517 build dependencies resolve separately, so this is not a
reproducible artifact-build attestation or cryptographic audit. Preparation does
not create wallet, config or runtime data, access Keychain, start a peer/daemon,
enroll custody, authorize funding or establish any swap result. Service capability
stays closed. Offline policy tests run through `scripts/__tests__/*.test.mjs`;
required CI does not perform the dependency build by default.

The separately opted-in [native public UI recorder](NATIVE_PUBLIC_RECORDING.md)
observes the genuine staged Chromium extension after unlock, with fixed case and
per-frame secret restrictions. Its footage does not establish a swap result.

### Mainnet native-swap matrix

Qualify WOW/LTC under both offer directions and both participant roles against
an unmodified, pinned BasicSwap peer. Also qualify two independent Smirk wallets
on each ordered backend combination: default/default, default/moon.vote,
moon.vote/default and moon.vote/moon.vote. Backend selection is retained per
participant and cannot silently change for an in-flight swap. A local-engine
result is labelled as such; it does not establish native Rust/WASM execution.

Every required case reconciles both assets, transaction relationships, confirmed
chain receipts and actual fees. Cover success, each reachable refund and
compensation branch, and interruption before and after funding. Missing custody,
a peer, chain evidence or a required case is incomplete qualification. Preserve
unresolved profiles and the durable in-flight ledger across failure or restart.

Recording is optional. With footage off, the same settlement assertions still
run. With `FOOTAGE=guarded`, use the existing guarded recorder and encoder, with
normal Playwright capture, traces and HAR disabled. Import, unlock, custody and
raw peer-response screens are never recorded. Public progress and reconciliation
frames require explicit surface admission and secret-canary checks. Recording
failure cannot discard an unresolved swap or turn its result into a pass. Retain
original qualification evidence independently of any edited promotional clip.

## Run the v0.3.1 release run (every live area, recorded)

`npm run test:live-v031 -w @smirk/e2e` runs every live area against the staged
release candidate (run 11204: the Chrome zip for Chromium, the Firefox zip for
Firefox) and production, one lane at a time, in the order of the release
survey. It spends real funds among the demo wallets alice, bob and carol.
`scripts/live-v031.mjs` holds the order, every gate and every path; `--list`
prints the plan without touching anything.

| Step | Phase | Lane config | What it proves |
| --- | --- | --- | --- |
| 0 | preflight | (runner) | Zip hashes, unpack, capabilities and prices, every offline guard, privacy, disk, custody, decisions. |
| 1 | baseline | `B-send-receive-history.live.config.ts` | Every balance held 25 s and the funding check, before money moves. |
| 2 | A | `playwright.live.config.ts` | Onboarding, lock policy, website sign-in, identity. |
| 3a, 4b, 7, 8 | E | `E-swaps.live.config.ts` | THORChain both ways for real, quotes, Trocador, NonLogs, Where to trade. |
| 3b, 6, 9, 10 | B | `B-send-receive-history.live.config.ts` | Three hops per coin and every history sheet. |
| 4b | D | `D-messaging-federation.live.config.ts` | Messaging, background delivery, burners, outside Nostr, backend B. |
| 3c to 5 | C | `C-tips.live.config.ts` | Link, npub, name and federated tips, forged wraps, claims, clawbacks. |
| 4b, 11 | G | `G-premium.live.config.ts` | Plan labels, invoices, checking; the purchase when approved. |
| 4b, 12 | F | `F-legacy-recovery.live.config.ts` | Older addresses, old-server claims; seeded moves when approved. |
| 13 | H-firefox, H-macos | `tests/live/h-firefox.live.mjs`, `scripts/desktop-smoke-macos.sh` | Firefox, Firefox with RFP prefs, Chromium; the macOS app (on the Mac). |
| 14 | closeout | `B-send-receive-history.live.config.ts` | Every final balance held 25 s, for reconciliation. |

Each lane stays whole (its own ledger, rescue and teardown), so the survey's
interleaving becomes this order. The run refuses, naming the cause, unless
`E2E_LIVE=1`, `E2E_LIVE_MONEY=1`, `ALLOW_PROD_WRITES=1`, `E2E_LIVE_RELAY=1`,
`FOOTAGE=guarded` and `E2E_WALLET_FILE` (the custody file's path) are set and
the owner has answered yes or no to each decision: `V031_IDENTITY_WRITES`,
`V031_FEDERATION_B`, `V031_NONLOGS_SWAP`, `V031_PREMIUM_PURCHASE`,
`V031_LEGACY_FIXTURE` and `V031_FEED_POST`. None has a default. The macOS
smoke runs only on the Mac: elsewhere pass `--except H-macos`, then run
`--only H-macos` there.

Footage, video, ledgers and evidence go to `~/Build/smirk-e2e/v031-run/<UTC
date>/`, one directory per area, with `run.json`, per-phase attempt records,
logs and `summary.json`. Each lane's encoder runs after its phase and refuses a
hold shorter than the owner's policy. A failed phase stops the run; `--resume`
continues it and never repeats a phase that passed. Reconciling the final
balances against the baseline, the fees, the swap spread and the premium
payment, and the evidence note in `~/journal`, remain step 14 by hand.

Every lane's offline guards (recorders on sentinel pages, hold policies,
encoders, ledgers, spec lints and this runner) run with no wallet or funds,
and so does a check that no lane's recorder holds less than the owner's video
policy (6 s before a tap, 12 s settled, 25 s on a key result):

```sh
npm run test:live-v031-guards -w @smirk/e2e
```

## Secret output policy

Playwright capture is closed for the wallet suite and every lane, including
failed tests. The only footage comes from the separately guarded recorders
described below (demo capture, and the guarded recorder of each live lane,
areas A to H):

- Trace, screenshots and video are off. CLI and per-test capture overrides refuse.
- Accessibility snapshots are suppressed, and error values/call logs are sanitized
  before failure artifacts are built. A generated phrase can appear in a DOM
  snapshot even when the screenshot setting is off.
- The private reporter prints source locations and outcomes. It does not forward
  browser stdout, assertion values, attachments, steps or HTML reports.
- Each failure is explained, by shape only, in a private log (JSON lines, 0600
  in a 0700 directory): the error class (its class name, the Playwright call or
  matcher, a fixed category such as action timeout, and the file and line of
  the `at` frame that threw), the lane step label that was running, the test ids
  on every wallet screen with id-like parts replaced by `*`, and recent requests
  as method, host, route words and status. Never a message, page text, input
  value, query, header or body. A step label or test title is kept only when
  every token has an allowed shape (plain words, acronyms, short numbers) and it
  holds no run of six recovery-phrase words; otherwise it is withheld whole.
  Footage helpers check a label before they note it as the running step. `E2E_PRIVATE_LOG` names the file (the v0.3.1 runner puts it
  beside each phase log); otherwise it goes under `~/Build/smirk-e2e/private-logs`.
  `fixtures/failure-record.mjs` defines the shapes, and the reporter re-shapes
  everything a worker hands it before writing.
- Playwright traces stay off even with screenshots and snapshots off: a trace
  still records what `fill` typed, what `textContent` read and the console, and
  its network log exists only with snapshots on, where it keeps request headers.
  `scripts/test-private-capture.mjs` proves both against the installed version.
- A lane that reopens a kept wallet profile brings it back to Home's root from
  whatever screen it restored (`fixtures/wallet-recovery.ts`): a result's own
  close control, Back through a Send draft that holds no funds in flight, a
  coin screen's Back, then the Home tab, within a minute. It never cancels a
  swap or a Grin exchange, never answers a password prompt, and logs where it
  started and the moves it made.
- Footage markers retain no values, URLs or sidecar files. `CAPTURE_VIDEO` and
  `MARKETING_SHOTS` no longer activate capture. The old marketing spec stays closed.
- Debug logging and generic reporter overrides refuse because they can print
  inputs or authentication values. `HEADED=1` remains available for local observation.

Do not paste phrases, passwords, tokens or keys into shell commands, assertions,
test titles, console logs, screenshots or reports. Never source a secret-bearing
file for an ordinary fundless run. Existing returning-wallet scenarios require a
separately authorized credential injection procedure; this README supplies no
funded-wallet enrollment or secret-export recipe. Do not inspect funded secret
files to make a skipped scenario pass.

Demo capture lives in its own lane, `demo/capture-demo.mjs`, outside this suite.
It records an unpacked release artifact with a disposable demo wallet: import and
unlock happen before any capture, Settings' root is never recorded, and a guard
(`demo/guard.mjs`, tested by `node --test demo/guard.test.mjs`) refuses any frame
showing a password, phrase, recovery, export or nsec surface. Output stays in
`~/Build/smirk-marketing`; nothing is promoted automatically. Re-enabling
full-suite capture or cropping a completed recording is still not admitted.

### E-swaps live lane capture (pending owner review)

`E-swaps.live.config.ts` runs `tests/live/e-swaps.live.spec.ts` against a real
backend with the demo wallets alice, bob and carol, and can record the run for
the owner's release review (`FOOTAGE=guarded`). Its gates, paths and outputs
are listed in `fixtures/E-swaps-live.ts`. It differs from demo capture in one
reviewed way, and that difference needs the owner's explicit approval before
its footage is treated as admitted release evidence:

- **Mask and continue, not refuse.** A long live run meets the lock screen,
  the operation password prompt and the NonLogs private status link during
  ordinary swaps, so a guard that refuses the whole run on any such surface
  cannot record one. `fixtures/E-swaps-guard.mjs` classifies every frame
  instead: clean; masked (password fields, tx key, tip share URL, pasted tips,
  nsec surfaces are covered by screenshot masks, and the frame is kept only if
  two guard passes agree); or a redaction card (recovery phrase screens,
  private key text, tip claim links: no screenshot is taken at all). A canary
  holds only hashes of each phrase's three-word runs, the run's random wallet
  password and any registered bearer link, and turns a frame showing one into
  a card.
- **Same start as demo capture.** A wallet's recorder starts on Home, after
  the import and unlock and two clean guard passes; the import is a card in
  the timeline and is never captured. A reopened popup records from its lock
  screen with the password field masked. Typing a password happens only
  inside a secret scope, with the recorder paused and frames already in
  flight dropped.
- **Dead air by rule.** `fixtures/E-swaps-policy.mjs` holds the owner's video
  policy: 6 s still before every tap or typed field, 12 s settled on every
  screen an action leads to, 25 s on key results. The recorder applies it to
  every action, and `scripts/E-swaps-encode.mjs` refuses a timeline with a
  short hold or with a screen that was never held. The one reviewed exception
  is Send's done screen, which closes itself after 12 s: "Stay on this screen"
  is tapped after its 6 s hold and the kept screen is then held 25 s.
- **One run, one proved build.** A recorded run (and any test that spends)
  requires `EXTENSION_ZIP`; every file of that release zip must match the
  unpacked build byte for byte. The run's directory holds its evidence (the
  zip's SHA-256, the test source commit, public results) and its timelines,
  and the encoder reads only the run it is told to (`--run <id>` or
  `--latest`), never an earlier one.

Footage and evidence stay under `~/Build/smirk-e2e` (0700 directories, 0600
files); nothing is uploaded or promoted. The lane's guards run in CI with no
backend or wallet:

```sh
npm run test:e-swaps-guards -w @smirk/e2e
```

Real swaps are entered in an in-flight ledger (`fixtures/E-swaps-ledger.mjs`,
`~/Build/smirk-e2e/E-swaps-inflight.json`) just before their Send tap and leave
it only when the provider finishes them. While an entry is open no run starts
that swap again; clear one with `E_SWAPS_CLEAR_INFLIGHT=<provider:from-to>`
only after checking the swap at the provider.

The capture regression deliberately fails a browser assertion with a generated
sentinel in the input and page. It checks output and files without printing that
value, then removes its temporary files:

```sh
npm run test:privacy -w @smirk/e2e
```

This regression also exercises the installed Playwright failure-artifact behavior.
Keep it when upgrading Playwright; screenshot settings alone are insufficient.

## Configuration and coverage

| Variable | Default | Meaning |
| --- | --- | --- |
| `BACKEND_URL` | `http://127.0.0.1:8080/api/v1` | Runtime test target, including API mount. |
| `VITE_SMIRK_BACKEND_URL` | Same local URL | Backend compiled into the extension build. |
| `VITE_SMIRK_API_STYLE` | `namespaced` | Dialect used by `smirk-backend-core`. |
| `EXTENSION_DIST` | `packages/extension/dist` | Built extension to load. |
| `HEADED` | Unset | Set to `1` for a visible local browser. |
| `E2E_MIN_EXECUTED` | `21` | Execution floor enforced by the skip guard. |

Run the broader suite through `npm run e2e -w @smirk/e2e` after its reviewed
backend and wallet prerequisites are available. The skip guard fails unexpected
skips and runs below the execution floor. Capability-dependent scenarios prove
only the configuration exercised. Their exceptions are owned by
`skip-guard-reporter.ts`; a skip is never a pass. Reporter overrides are refused.

| Scenario group | Evidence |
| --- | --- |
| Cold launch and onboarding | Initial surface, popup-to-tab creation and pre-interaction network behavior. |
| Fundless release review | Real registration, Send navigation, confirmation settings, grace restore and cross-window Lock. |
| Import, restore and migration | Returning-wallet and historical scan behavior, with separately supplied test-wallet prerequisites. |
| Receive, send composition and swaps | Client derivation, navigation and reviewed fixtures; quote stubs do not prove provider uptime. |
| Identity, messaging and federation | Real configured backend/relay behavior when the required services exist. |
| Live spend | Separate explicitly reviewed financial lane; not part of a fundless pass. |

Do not infer authentication from an offscreen `waitForResponse`: extension
background traffic is not necessarily visible to page listeners. Use the
scenario's actual application or backend evidence. A rendered zero balance alone
does not prove authentication or scan completeness.

## C-tips live lane

`C-tips.live.config.ts` runs `tests/live/c-targeted-tips` and `c-tips` against a
real backend with the alice, bob and carol demo wallets: link tips, person tips by
npub, `@name`, `name` and `name@domain`, federated tips (a foreign NIP-05 domain
and a second backend), forged gift wraps, a blocked delivery, claims, clawbacks
and settlement on BTC, LTC, XMR, WOW and GRIN. The main config ignores
`tests/live`. Every gate is closed by default and the global setup prints why it
refused. The command and every variable are in the config's header.

- **Release binding.** The setup checks the candidate zip's SHA-256 and manifest
  version, unpacks it into the run's state directory and loads only that.
- **Funds safety.** Each tip enters `C-tips-state/ledger.json` as soon as the
  backend names it (ids only, never a link). Tests are independent, a restarted
  worker reopens the same browser profiles, and each file ends with a rescue that
  reclaims any tip still holding funds. The teardown deletes the profiles only
  when every tip is claimed or clawed back; otherwise it keeps them and writes
  `RECOVERY.md` with the rescue command.
- **Skips.** Only an optional rehearsal, an acknowledged gap
  (`E2E_LIVE_ACK_GAPS=federation`) or a rescue run may skip. Any other skip, such
  as a demo wallet that needs a top-up, fails the run with its reason.
- **Video.** `FOOTAGE=guarded` is required, so the run cannot finish unrecorded.
  Each hold must keep the recorded frame unchanged for 6 s before a tap, 12 s on a
  settled screen and 25 s on a key result. A changing screen restarts the hold.
  The teardown runs `scripts/C-tips-encode.mjs`, which writes per-wallet and
  side-by-side MP4s in real time and checks every hold against the encoded
  frames. Do not run `process-footage.mjs` on this footage: it trims dead air.
- **Capture policy.** The recorder is a new capture lane over live wallet
  sessions. Recovery phrases, password fields and protected screens become
  cards. Claim links and key material are masked, and a frame whose mask target
  changed during capture is dropped. This still conflicts with the
  no-capture-lane statement in `capture-policy.mjs` and `fixtures/footage.ts`.
  The owner must sign off before its output is used.

Offline checks (no wallet, no funds):

```sh
node --import tsx --test fixtures/C-tips-guard.test.mjs fixtures/C-tips-encode.test.mjs \
  fixtures/C-tips-forge.test.mjs fixtures/C-tips-lane.test.mjs
```

## Release evidence checklist

- [ ] Record the exact client/backend source, build and scenario selection.
- [ ] Keep secrets out of command arguments, logs, failure output and artifacts.
- [ ] Confirm the expected tests executed and disclose skips or missing services.
- [ ] Separate fundless browser evidence from live-chain, desktop and store checks.
- [ ] For native swaps, qualify every enabled pair, role, recovery path and packaged platform.
- [ ] Record private operational evidence under `~/journal`.
