# Review amendments

> Status: draft, from the independent review of 2026-11-16 · Updated 2026-11-16 · Applies to: Smirk eigenswap taker

Six independent reviewers read the implementation; one of them compared it
with the reference implementation. This section records the resulting
clauses. Clause prefix RVW for new safety clauses; the comparison items keep
their own numbering and name the clause they change. Where this section and
an earlier one disagree, this section governs.

Clauses marked "driver" cannot be met by the offline core alone. They bind
every program that drives the core, including a wallet integration.

## New safety clauses

**RVW-1** [safety] The taker's Bitcoin key MUST NOT produce a plain signature
on the redeem transaction or on either refund transaction through any public
interface. A plain taker signature on the redeem would let the maker take the
Bitcoin without revealing its key share. The taker's signatures on the refund
transactions exist only as completions of the maker's adaptor signatures.

**RVW-2** [safety] The encrypted signature MUST NOT be released unless the
same observation shows the Bitcoin lock confirmed and below the delivery
cutoff. An unseen or unconfirmed lock is not zero confirmations: it is no
evidence, and release waits.

**RVW-3** [safety] Every transmission of the encrypted signature before the
first acknowledgment MUST re-check, from a fresh observation, the Monero lock
depth, the delivery cutoff and the absence of an early refund. A driver MUST
drop a pending transmission when the machine no longer asks for it.

**RVW-4** [safety] A redeem reported as confirmed while the signature was
never released cannot be true. It MUST be treated as a faulty source: notify,
and continue the cancel and refund path.

**RVW-5** [safety] A view that cannot occur on one chain (for example the
redeem and the cancel both confirmed, or a punish confirmed while the cancel
has fewer confirmations than the punish timelock) MUST be refused as a faulty
observation. No irreversible step and no terminal state may rest on it.

**RVW-6** [safety] A punished state MUST be left again if a later observation
shows the punish is not final, and the refund path resumed. Refund, reclaim,
early refund, mercy and punish outcomes are provisional until they have 3
confirmations; until then the taker keeps observing and re-broadcasts its own
transaction if it drops out.

**RVW-7** [safety] When a redeem is seen in a mempool or a block and the
signature was released, the taker MUST fetch and evaluate it before revealing
anything. A refund MUST NOT be broadcast in the same step.

**RVW-8** [safety] The maker's key share MUST remain part of the stored swap
state after a sweep is built and after it is published, until the sweep is
final. On the cooperative redeem path the share exists nowhere else.

**RVW-9** [safety] A signed sweep that cannot be mined MUST be replaceable
under a stated rule: the transaction is absent from the chain and from every
queried pool for a stated number of blocks, and the lock output's key image
is unspent. A key image reported spent by another transaction is handled per
XMR-87 and never ignored.

**RVW-10** [safety] The sweep fee rate MUST be bounded as XMR-85 bounds it
(an estimate above 10,000,000 piconero per weight unit is refused), and the
fee MUST have a floor at the network minimum. The rounding unit a daemon
reports MUST be bounded: the fee is rounded up to a multiple of it, so an
unbounded unit is an unbounded fee. A fee above a stated threshold, in
absolute terms or as a fraction of the swept amount, MUST be shown to the
user, and the wallet MUST ask for approval before signing such a sweep; it
MUST NOT be refused outright. *Amended 2026-11-16 by owner decision:* the
first draft refused such fees, which strands the Monero of an honest small
swap at a fee spike. Once the sweep is due, only the taker can spend the
lock output, so waiting for approval costs time, never funds.

**RVW-11** [safety] The ring for a sweep MUST be selected once, stored with
the swap, and reused for every retry and rebuild. Requests that differ
between retries let the daemon identify the real output. Everything that can
fail is fetched before the ring is selected.

**RVW-12** [safety] Data a daemon supplies for ring selection MUST be
validated before use, and selection MUST be bounded in time and iterations.
A daemon MUST NOT be able to hang or crash the taker.

**RVW-13** [safety] The sweep destination MUST be part of the durable swap
record, and the signed sweep MUST be checked to pay that destination before
it is stored or submitted.

**RVW-14** [safety] A quote MUST be refused when its numbers cannot be
represented within stated bounds, including an exponent of any magnitude, and
printing any quoted value MUST produce a bounded number of characters.

**RVW-15** [safety] The terms of a swap attempt MUST carry the worst price
the user accepts. A quote or offer beyond it, or an expected Monero amount of
zero, MUST be refused before the setup stream is opened. A maker's offer is
otherwise checked only against that maker's own quote.

**RVW-16** [safety] The swap record MUST store the maker's peer identity, the
address dialed and the stream provider used. A transfer proof or any other
post-setup message MUST be checked against the stored peer identity and swap
identifier by library code, not by caller convention.

**RVW-17** [safety] Whether a swap identifier was used before MUST be answered
from durable storage that fails closed. Every identifier is recorded before
the first setup message that carries it, including attempts that fail.

**RVW-18** [safety, driver] Bitcoin observation and every timelock action
MUST NOT depend on the health of a Monero source or of the maker. An unknown
Monero view is no Monero evidence; it never stops a cancel or a refund.

**RVW-19** [safety, driver] The scripts and transactions a driver watches MUST
be the swap's own outpoints and transaction identifiers. A driver MUST NOT
query history for a script the maker chose, and a failure to read one item
MUST NOT discard the rest of the observation.

**RVW-20** [safety, driver] A re-sent transaction is not progress. A driver
re-broadcasts a given transaction at most once per new block or with backoff.

**RVW-21** [safety, driver] The state log MUST survive a partial write: a torn
tail is truncated before the next append, each entry carries a checksum, and
damage before the last entry is an error, never a silent return to an older
state. A swap whose record cannot be read is a hard stop that names the
cause. It is never archived, replaced or treated as a setup that did not
commit.

**RVW-22** [safety, driver] Only one process may drive a data directory at a
time, enforced by an exclusive lock held for the life of the process.

**RVW-23** [safety, driver] Every exit and every status report MUST state the
latest safe time for the user to return, as a block height and an estimated
time, whenever a timelock is running. Outcomes that mean funds are locked,
funds were lost, or sources were unreachable MUST be distinguishable from
success and from an ordinary wait. Advice derived from chain data MUST NOT be
given without a fresh observation.

**RVW-24** [safety] Secrets and values that act as secrets MUST NOT appear in
debug or display output. This includes the redeem adaptor signature before it
is released: whoever holds it and the maker's key can take the Bitcoin.

**RVW-25** [safety, driver] Files that hold keys, swap state or logs are
created readable by the owner only, including temporary files and
directories.

## From the comparison with the reference implementation

## Corrections to clauses

1. **BTC-14, SET-50 (lock fee).** The lock fee is not fixed before setup. The lock transaction is
   built after Message1, and a 5.0.x maker's proposed `fee_rate` is its own estimate multiplied by
   an operator factor between 1 and 3, so it is never below the rate behind the maker's lock fee
   floor. The taker MUST set the lock fee to at least the SET-50 estimate computed with
   `r = ceil(fee_rate / 1000)` and the SET-50 clamps, and to at least its own estimate. A fee
   chosen this way always meets the floor. A fee taken from the taker's estimate alone fails with
   `TransactionFeeTooLow` whenever the maker's rate is more than about twice the taker's, although
   SET-34 accepts up to three times, and it fails after Message2 disclosed the inputs.
2. **BTC-14 (lock confirmation).** The maker gives up on a lock transaction that is not final
   2 hours after it first saw it and then publishes the early refund. The lock fee SHOULD aim at
   confirmation well inside that window. A lock that is still unconfirmed after about an hour and
   has a change output SHOULD be bumped by spending the change. Never by replacement (BTC-17).
3. **SET-34 (the taker's estimate).** The maker's estimate is the largest of: its node's estimate
   for its configured confirmation target (default: the next block), an estimate from the depth
   of the mempool, optionally a public mempool service, and the minimum relay fee. A taker whose
   estimate comes from one source with a slower target sits below the maker in a rising mempool.
   The taker SHOULD form its estimate the same way: the largest of a next-block node estimate, a
   mempool-depth estimate and the relay minimum.
4. **XMR-116, XMR-69 (hard fork version).** The hard fork version of the block that contains the
   candidate is a claim by the daemon and is not covered by the transaction identifier. A version
   the taker does not support MUST be handled like the faulty-source cases of XMR-63 and XMR-114:
   notify, ask another source, repeat. It MUST NOT be a verdict on the candidate and MUST NOT end
   the happy path. The reference taker scans with a fixed version and retries every error.
5. **XMR-116 (new rule before commitment).** Before sending `Commit` the taker MUST check that the
   Monero network's current hard fork version and transaction format are ones it supports, and
   MUST refuse to start otherwise. An unsupported network must be discovered before the Bitcoin
   is locked, not after.
6. **FSM-67, FSM-26 (chain scan).** For a taker without Hermes and without wormhole addresses the
   scan is REQUIRED, not optional: it is the only way to learn of the Monero lock when the maker
   cannot reach the taker with the proof.
7. **NET-32, FSM-60 (connection during a swap).** Confirmed: the maker closes a connection that
   has had no open stream other than Ping for 120 seconds, never dials, and delivers the transfer
   proof only over a connection the taker opened under the identity used at setup. From the lock
   broadcast until delivery of the signature has ended the taker MUST keep that connection alive
   or redial at once on every close. A quote request at most every 45 seconds keeps it alive and
   is what the reference taker does. Redial alone costs a new circuit per attempt over Tor.
8. **FSM-69 (signature requests, clarification).** A request that reaches the maker before it is
   ready is held in its single slot and taken later, even if the requester already timed out.
   Further requests while the slot is held get no response. After the maker has taken the
   signature every repeat is acknowledged at once. In its failure states repeats get no response.
   None of these closes the connection or penalizes the peer, so the low-rate repeat of FSM-73 is
   safe.
9. **FSM-75 (clarification).** After `UnknownSwap`, a request from the wrong peer, and
   `SwapInvalidState`, the maker closes the connection. The taker redials before its next attempt.
10. **FSM-110, BTC-90, XMR-78 (which facts need two sources).** Three facts MUST NOT rest on one
    source: the Monero depth that releases the signature; a confirmed redeem, which suspends the
    cancel path; the cancel depth that triggers the refund. Each needs agreement of two
    independently operated sources or an inclusion proof against block headers.
11. **BTC-79 (addition).** While the redeem is reported confirmed and no fetched copy yields the
    key share, the taker MUST notify on every pass and MUST re-establish from an independent
    source that the lock outpoint is spent by the redeem. Reports that contradict each other
    (redeem confirmed and cancel confirmed) MUST be resolved against block headers or a second
    independent source before the taker either keeps waiting or refunds.
12. **FSM-13, BTC-87 (terminal states).** A refund, reclaim or early refund SHOULD be observed
    until it has 3 confirmations before the swap is closed, and the taker's own transaction
    re-broadcast if it drops out. Punish SHOULD be treated as final at 3 confirmations.
13. **XMR-64 (scanner).** The clause asks the scanner to skip an output whose one-time key is the
    identity. The vendored scanner has no such skip. Add it, or record in the clause why its
    absence is acceptable (such an output cannot be aimed at the joint key without `s_b`).

## Checks every driver must enforce

14. **NET-60 item 6.** Refuse a quote older than 180 seconds at the moment of `Commit`.
15. **FSM-78.** Warn or refuse when the cooperative redeem risk condition holds.
16. **XMR-16.** Answer "was this identifier used before" from durable storage, never a constant.
17. **XMR-75.** Keep the output keys already scanned for the lock address and pass them to the
    verification.
18. **BTC-57, BTC-45, BTC-63.** The refund emergency needs the fee bump, not only the notice.

## Maker behavior confirmed for mainnet, no change needed

19. Mainnet constants in the specification match release 5.0.4: timelocks 30, 144 and 2; finality
    1; redeem margin 12; Monero thresholds 10 and 10; all protocol identifiers; frame and size
    limits; fee floor, multiplier range, path budget, deposit limit; dust thresholds; setup timers.
20. Makers on 5.0.1, 5.0.2 and 5.0.3 apply the same maker-side setup rules and the same deposit
    rounding as 5.0.4. The 5.0.4 maker additionally quotes only amounts its setup accepts.
21. Answering `na` to Identify and to the wormhole protocol, using a fresh identity per swap and
    closing the connection after setup carry no penalty at the maker. The setup protocol
    identifier is the only version gate a maker applies.
22. The maker accepts lock inputs that are unconfirmed if its servers list them as unspent. A
    just-received output can yield `LockInputVerificationInconclusive` until they do. Inputs must
    be native P2WPKH; other input types cannot be used.
23. Maker timing after the lock is final: up to 30 minutes to fetch a Monero height, up to 30
    minutes to build its lock, 5 minutes spacing between the locks of different swaps, then the
    transfer proof after 1 Monero confirmation. Release of the signature normally falls at 3 to 6
    lock confirmations. The cutoffs of FSM-80 stay as they are.
24. With the path budget of 100,000 sat no setup succeeds above about 138 sat/vB when the maker
    asks for a deposit, or about 266 sat/vB without one at a multiplier of 2.50. This is a limit
    of the protocol, the same for every taker.

## Documentation checklist

- [x] Each changed behavior has one owner and an implementation reference.
- [ ] Build, verification and failure paths are documented.
- [x] Implemented, planned and deployed status remain distinct.
- [ ] Generated references come from their source definitions.
- [x] Private evidence and all credential values are absent.
