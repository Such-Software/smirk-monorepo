# Fixed public-origin authentication acceptance

This separate, default-closed lane checks the released Chrome extension against
`https://play.wowne.ro`. It uses a fresh unfunded wallet and private local backend.
It does not import an owner wallet or profile, approve an invoice, pay, send, mine,
or qualify any financial capability. Local fundless lanes retain their own contracts.

Before execution, review a complete source freeze and run `test:public-auth-guards`
in `@smirk/e2e`. Required source CI additionally runs `test:public-auth-portable-guards`
for pure policy/transport and owning-reader regressions on Linux; that subset does
not claim the Mac native or actual-process qualifications. Source checks do not admit production. Require a completed owning
Fleet free/auth deployment of the exact candidate named in `public-auth-policy.mjs`,
with every financial capability closed. Retain its original canonical plan and
actual completion receipt privately, with their independently reviewed SHA-256
values and exact protected Fleet source. `deployment.py` reads that evidence through
its owning contracts; a fabricated success file or an incomplete apply refuses.

The only outer entry is:

```sh
node packages/e2e/scripts/public-auth-release.mjs --run-public-auth < PRIVATE_INPUT
```

The private JSON input has exactly these fields:

| Field | Meaning |
| --- | --- |
| `sourceSha256` | Reviewed `publicAuthSourceProof().sha256` for the complete local source freeze |
| `releaseZip` | Exact run11979 Chrome ZIP named by the release contract |
| `backendSource` | Clean separate backend checkout at the fixed release-contract commit |
| `pgBin` | Canonical local PostgreSQL binary directory |
| `gameSource` | Clean exact game checkout used to derive committed public static assets |
| `fleetSource` | Clean canonical protected Fleet checkout matching the deployment plan |
| `deploymentPlan`, `completion` | Original private canonical deployment evidence files |
| `planSha256`, `completionSha256` | Independently reviewed evidence digests |
| `fleetCommit` | Exact Fleet commit in that deployment plan |

The reader selects one of two fixed schemas from the canonical plan itself:
`wownerogue-free-auth-update-v3` uses its normal `complete.json` receipt, while
`wownerogue-forward-entropy-repair/v1` uses Fleet's pure forward-repair completion
verifier. For the repair plan, `completion` names `complete.json` in a private
directory containing all seven adjacent records: `admitted.json`,
`policy_intent.json`, `policy_applied.json`, `candidate_started.json`,
`verified.json`, `reopen_intent.json`, and `complete.json`. Each record must be
canonical JSON in a single-link owner-only mode-0600 file. `completionSha256`
independently binds the exact `complete.json` bytes. Fleet's verified target
commit and full protected source-tree proof must include both the repair source
and its fixed historical predecessor. The reader checks the exact candidate,
artifact, reopened state, installed tree hash, and corrected policy-file hash;
it does not synthesize a normal v3 completion from the older plan.

Do not place input or runtime evidence in source, Build or Seafile. The runner has
no Vault session. Its read-only Fleet source fetch may use the existing enrolled SSH
agent. Capability values exist only in memory and child environments, never files,
command arguments, reports or logs. Builds and all other preflight work occur before
public browser access; neither child inherits a general workstation environment.

Before either proxy or runtime starts, the outer runner asks only the fixed public
host through two independent fixed DNS peers, `1.1.1.1` and `8.8.8.8`. Each answer
must pass the existing public-IPv4 guard, and their normalized address sets must
agree within one three-second admission deadline. Both resolvers are canceled on exit,
and settlement uses the same deadline; any resolution or cleanup failure refuses. There is no workstation-resolver fallback or caller address or
resolver override. Agreement admits the pinned addresses only; normal TLS,
source, health and closed-policy checks still apply.

The runtime inherits the existing loopback-only native sandbox. A separately owned
proxy may connect only to the fixed public host's admitted literal IPv4 addresses on
port443; Chromium retains normal host and certificate verification. Direct browser
public networking, WebSockets, unrelated hosts and financial routes remain denied.
The proxy begins closed. One actual Playwright CLI setup-to-worker handoff, a live
owned worker, strict request/worker guards and an explicit one-shot IPC activation
are required before the public page can load. A marker file cannot grant access.

Completion requires the denial/retry flow, explicit authentication approvals,
linked reload continuity and account return, followed by proxy revocation, browser
closure, clean CLI/runtime exits, stopped local PostgreSQL, drained owned processes
and private fixture removal. Unknown cleanup retains the fixture and refuses a pass.
The proxy and runtime entry points accept only their exact internal flags and a live
owned parent IPC bootstrap. They are not standalone execution alternatives.

Normal public account/session rows may remain after this UI-only check. The result
states that retention explicitly and never claims server erasure. No public database
or administrator cleanup is performed. A passed source check, local worker proof,
public auth result and financial qualification are separate evidence.
