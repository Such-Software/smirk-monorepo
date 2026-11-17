# Original browser password handoff

Status: closed source component. No operational password read or funding qualification.

The Linux parent owns only the original Alice browser password handoff and the fixed
public funding bridge. The Mac FundingOutbox remains the financial outcome authority.
The password, mnemonic and derived private keys never cross SSH. The existing Fleet
custody getter selects the original Alice logical fields and returns only the profile
password. The legacy cancellation getter keeps its separate source selection.

## Two windows

After independent source review and exact activation evidence, the Mac owner starts
this command over its existing public SSH connection, using the same fixed canonical
Linux checkout that contains the Node owner:

```text
ADMITTED_FLEET_PYTHON -I -B /ABS_CANONICAL_CHECKOUT/scripts/controlled-browser-stock-funding-remote-controller.py --run --review ABS --expect-review SHA
```

The parent checks source, tools, the original enrollment metadata, the remote review,
operator availability, protected source and the named Fleet custody gate outside
Vaultwarden. It runs the Node owner's public `--check`, then starts that owner with
`--fund --review ABS --expect-review SHA --password-fd 3`. Node READY proves metadata
admission and its original owner lock, not a launched browser or observed worker.
No browser starts while Node waits for the private frame. The public readiness wait is
bounded to 80 minutes, covering the two existing operator windows. EOF or an unsolicited
byte on the public connection cancels that wait. The Vault read remains five minutes,
and browser work remains at most five minutes; no review lifetime is extended.

Only after READY, the operator runs the matching command in a **local Linux terminal**:

```text
ADMITTED_FLEET_PYTHON -I -B /ABS_CANONICAL_CHECKOUT/scripts/controlled-browser-stock-funding-remote-controller.py --unlock-local --review ABS --expect-review SHA
```

These commands show the owning procedure's syntax. `ADMITTED_FLEET_PYTHON` denotes
its exact admitted interpreter and image, not an environment variable, PATH lookup
or caller-selected executable. `/ABS_CANONICAL_CHECKOUT` is the admitted absolute
checkout, not a caller-selected source. These labels do not change the fixed runtime,
source, profile or custody assertions enforced by the owner.
`ABS` and `SHA` are the exact same reviewed artifact and digest. They are public
operational references, not credential values. This command must not run through the
public JSON SSH pipe. It forks one owned session, confirms the live parent and Node
identities, and prepares the existing Fleet wrapper behind a private release gate.
The parent captures the local actor and wrapper PID, start identity and group before
releasing that gate. The operator then uses the existing hidden Vaultwarden prompt.
No gate, build or full preflight runs inside the Vault session.

The getter rechecks the captured live parent, Node, local operator and wrapper group,
then reopens only the fixed owner-only FIFO. This survives the existing portable
timeout closing nonstandard inherited descriptors. It writes one bounded BE32 length
plus UTF-8 password frame to that FIFO. The parent withholds it until the exact wrapper exits zero, the pinned wrapper's
cleanup has proven relock, and the parent independently observes its whole group gone.
Forced cleanup, an unknown group, a changed source or an extra writer refuses delivery.
The local actor remains live through the private delivery acknowledgement. Its launcher
then reaps it and the parent checks its group is absent. The Node owner receives the
frame only on local fd3 followed by EOF, then performs its separately bounded work.

## Boundaries and retained evidence

- `controlled-browser-stock-funding-password-selection.json` is NULL by default.
  The Node and renderer have independent closed selections. No environment override
  changes these selections, and cancellation admission does not grant this purpose.
- The original profile and protected Fleet clone paths are fixed in source. The review
  is at most 24 hours long and is not extended by waiting or by a retry.
- The parent permits only the existing `admit`, `prepare` and `outcome` request strings,
  sequence IDs 1 through 16, one request in flight, and bounded JSON replies. It never
  logs bridge payloads or child stderr. Public result rows contain only operation IDs,
  submission status and transaction IDs; they do not verify settlement.
- Public runtime records are create-only. They retain source, review, process identity
  and retirement facts, never the password or a password digest. Failed or partial runs
  remain present. There is no automatic reuse, takeover or retry after an unknown run.
- Process and FIFO proofs assume cooperative same-UID source execution. They do not
  attest arbitrary hostile code in the same process or defend against a hostile host.
- Parent cancellation withholds the frame or retires the Node if it was already
  delivered. A failed wrapper never qualifies delivery. An unknown browser retirement
  remains unknown even when the direct Node process has exited.

## Source checks

```text
python3 -I -B scripts/test_controlled_browser_stock_funding_remote_controller.py
```

The test uses disposable processes, a PTY, private FIFOs and a public synthetic password
literal. It executes the real handshake and cleanup bodies with source/profile admission
modeled. It proves both delivery after clean retirement and withholding after the wrapper
writes a frame but exits unsuccessfully. Linux additionally checks the real `/proc`
identity reader against its own test PID and rejects a wrong image or argv. The test
never opens an operational profile, Vault CLI or wallet. A passing component test does
not activate the consumer, qualify the original profile or authorize a financial action.
