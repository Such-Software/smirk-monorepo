# Runbook: the regtest taker harness against the reference maker

> Status: every section ran live at bd2bd769 (`regtest-maker/live-swap-3/`), and the changed behavior again at 536c1594 (`live-swap-4/`) · Updated 2026-11-17 · Applies to: `crates/eigenswap-regtest`, operator on the regtest host

`eigenswap-regtest` is a test tool. It runs BTC to XMR swaps as the taker
against the reference maker of the regtest environment, including the paths
where the swap does not complete. It works on Bitcoin regtest only: it refuses
to do anything unless every endpoint is a loopback IP address, the Electrum
server's block 0 is the regtest genesis block and the Monero daemon reports a
private test chain. No option changes that.

Control script commands (`ctl.sh ...`) are the ones in
`regtest-maker/README.md`. They run on the host, outside the container.

What changed since the first live run: the happy path now ends with the Monero
sweep confirmed; one `resume` goes as far as the chain allows; `waiting_for` is
computed from the chain; the lock transaction's locktime is the current height.
Sections 3 and 4 are rewritten accordingly. Sections 5 to 7 are new.

## 1. Build

From the repository root:

```
nice -n 15 cargo build --locked --release -j 4 \
  --manifest-path crates/eigenswap-regtest/Cargo.toml
```

The binary is `eigenswap-regtest` under the target directory's `release`
folder. Below it is called `ER`. `--locked` fails if `Cargo.lock` would have to
change: send that message back instead of dropping the flag.

Optional, about 40 seconds, loopback only:

```
nice -n 15 cargo test --locked -j 4 --manifest-path crates/eigenswap-regtest/Cargo.toml
```

Expected: every test passes (15 unit tests and 30 end-to-end tests at the
time of writing). The tests write only under the target directory and the
system's temporary directory.

### Read a stock quote before creating a wallet

Start the reference maker and both private chains with the fixture operator.
Give the harness explicit loopback endpoints and pin the peer ID from the
fixture. The data directory may be a path that does not exist.

```sh
ER quote --data-dir "$quote_dir" --electrum "$electrum_loopback" \
  --monerod "$monerod_loopback" --maker "$maker_loopback" \
  --maker-peer-id "$fixture_peer_id" --request-timeout-secs 10
```

The command returns the Noise-authenticated `maker_peer_id`, the local
receipt time in Unix seconds (`received_at_secs`), and the terms in satoshis.
Only a response with `usable: true` passed the harness's structural quote
checks. A maker's reserve proof still needs independent verification.
This command closes its connection after the quote. It creates no wallet and
starts no setup or transaction.

## 2. How every command behaves

- One JSON object on stdout, at the end. Diagnostics on stderr and in
  `<data-dir>/harness.log`.
- Exit codes (RVW-23). `swap` and `resume` name theirs in `standing`;
  `status` reports the swap's `standing` as `resume` would, while `status`
  itself exits 0, or 4 when the sources cannot be read:
  - `0` done: finished, or stopped where asked.
  - `1` failed. The `error` names the cause.
  - `2` waiting, with nothing at stake in the wait: do what `waiting_for` or
    `error` says, then run the command again (`resume` for a swap).
  - `3` refused by the regtest guard: an endpoint that is not loopback, or a
    server that answers for another network.
  - `4` the Electrum server or the Monero daemon could not be read in this
    run, including a server that does not answer the guard at all. Nothing is
    advised from older chain data. A swap waiting only on Monero (after the
    Bitcoin redeem) also exits 4 while the Monero daemon cannot be read.
  - `5` waiting while a timelock runs: funds are locked. Be back by
    `return_by` (a Bitcoin height and an estimate at 600 s per block).
  - `6` funds lost unless the maker cooperates: punished, or the deposit
    withheld.
- `outcome` is `completed`, `stopped`, `waiting`, `needs-maker` or `failed`.
  `needs-maker` (exit 6) means the swap was punished or the deposit withheld:
  only the maker can change that, and each `resume` asks or looks once.
- `return_by` is in every swap report while a timelock runs, and `null`
  otherwise. Without a fresh observation it says so instead of giving a height.
- One process at a time drives a data directory (RVW-22). A second `swap`,
  `resume`, `init` or `archive` on the same directory is refused at once
  with exit 2 (a wait: try again when the other has finished);
  `status`, `balance` and `quote` only read and need no lock.
- A stored swap whose record or state log cannot be read is a hard stop that
  names the file and the cause (RVW-21). It is never archived or replaced; a
  torn last write is the only damage repaired, by cutting it off.
- `swap` without `--max-price-sat-per-xmr` or `--min-xmr-piconero` logs "no
  price limit was given; using the quoted price plus five percent". That is
  expected in these runs; the limit protects a real user against a worse
  price at setup (RVW-15).
- Every command is safe to repeat. One `resume` does everything the chain
  allows at that moment, so a step needs one call, not several.
- `waiting_for` names a block only when a transaction is actually waiting for
  one. "run resume again" means there is something to do right now.
- A maker that does not answer is a wait, never a failure of the swap. The
  message names the request and its deadline. If it keeps happening on
  `quote`, the maker may have stalled: `ctl.sh stop`, `ctl.sh start`, new data
  directory.
- One swap per data directory. `ctl.sh start` makes a fresh chain, so use a
  new, empty `--data-dir` after every `ctl.sh start`. A data directory written
  by an earlier build is refused: the state log format changed (it now starts
with a version header and every entry carries a checksum).
- The data directory, everything in it and the log are readable by the owner
  only.
- A transaction is handed to the node at most once per block height, however
  long a command polls.
- Secret keys are not printed or logged. Do not pass `--debug-secrets` unless
  asked to.
- The harness uses three ports: maker 39939, Electrum 39302, Monero daemon
  39089. It does not use the Bitcoin node's RPC port.

Useful options on every command:

- `--expect-height N`: first wait, up to `--tip-wait-secs` (default 30), until
  the Electrum server's tip is at least N. The server learns of a block a few
  seconds after it is mined. If `ctl.sh` already waits for the server, this is
  not needed; if a balance or a confirmation count looks one block behind, pass
  the height `ctl.sh` printed.
- `--request-timeout-secs N`: give up on a request to the maker after N
  seconds instead of 60.

`ENDPOINTS` below stands for:

```
--electrum 127.0.0.1:39302 --monerod 127.0.0.1:39089 --maker 127.0.0.1:39939 \
--maker-peer-id 12D3KooWKtXPygoAE1oJjdYTjzdU5qXAULgzRzXYbphRvfj9pTga
```

They are stored by `init`; later commands need only `--data-dir`.
`--xmr-address` must be a standard Monero address or subaddress in mainnet
format; the regtest environment's own mining address works. It is where the
sweep pays.

## 3. Happy path, ending with the sweep

| Step | Command | Expect |
| --- | --- | --- |
| 1 | `ctl.sh start zero` | maker ready |
| 2 | `ER init --data-dir D ENDPOINTS` | exit 0, `funding_address` starting `bcrt1q` |
| 3 | `ctl.sh fund-btc <funding_address> 0.1` | one block mined |
| 4 | `ER balance --data-dir D` | exit 0, `confirmed_sat` 10000000 |
| 5 | `ER quote --data-dir D` | exit 0, `price_sat_per_xmr` 1000000, `usable` true |
| 6 | `ctl.sh producer on 2` | blocks on both chains every 2 s |
| 7 | `ER swap --data-dir D --amount-sat 1000000 --xmr-address <address> --wait-secs 900` | exit 0, `outcome` `completed`, `state` `Redeemed` |
| 8 | `ctl.sh producer off` | |
| 9 | `ER status --data-dir D` | `terminal` true, `sweep.status` `confirmed`. `status` nests the swap's fields under `swap` and the wallet's under `wallet` |

A successful run ends with

```
"outcome": "completed", "state": "Redeemed", "terminal": true,
"control_proof": { "controls_lock_output": true, ... },
"sweep": { "txid": "...", "fee_piconero": ..., "amount_piconero": ...,
           "input_piconero": 1000000000000, "destination": "<address>",
           "status": "confirmed", "confirmations": 10 },
"refund": null
```

`amount_piconero` plus `fee_piconero` equals `input_piconero`. Please check
the sweep on the Monero node: the transaction exists, has one input with a
ring of 16 and two outputs, and the destination wallet sees `amount_piconero`.

Lines to look for on stderr, in this order:

```
setup committed and stored: lock <txid> ...
broadcast lock <txid>: accepted
state: BtcLocked
transfer proof received: ... for this swap: true
Monero lock <hash> at block ...: verified, output N holds 1000000000000 piconero ...
encrypted signature acknowledged by the maker
fetched the maker's redeem <txid>
control of the Monero lock output: {"amount_piconero":1000000000000,"controls_lock_output":true, ...
sweep signed: {"amount_piconero": ...
sweep <txid> submitted to the Monero daemon
state: Redeemed
```

The sweep is new and has only run against a fake daemon. What can go wrong
only here, and what the log then says:

- `the sweep cannot be built yet, will retry: ring selection failed: ...`: the
  daemon's answers to `get_output_distribution` or `get_outs` are not what the
  harness expects, or the chain has too few spendable outputs. The swap stays
  in `BtcRedeemed`, exit 2. Send the log.
- `the Monero daemon did not take sweep <txid>: {...}`: the daemon refused the
  transaction and its flags say why. The same signed bytes are submitted again
  on every poll; nothing is signed twice. Send the log and the reason.
- `the sweep was not built: ...` with `sweep_not_built` in the output: a
  refusal that retrying will not cure (a fee rate above 10,000,000 piconero
  per weight unit, an unreadable stored destination, a key that does not
  control the output).
- `RVW-10: the sweep fee of ... is above ...; the sweep goes ahead`, and
  `fee_warning` in `sweep.json`: the fee is above 0.01 XMR or 1 percent of
  the input. This is a warning, not a refusal (owner decision, 2026-11-16).
  On this chain a sweep of less than about 0.71 XMR shows it.

In all three cases the Monero is still in the joint output and nothing is
lost. Without the block producer the run needs, in order, the `mine-btc` and
`mine-xmr` calls each exit names; after the sweep is submitted that is
`mine-xmr 10`: the swap closes when the sweep is final (RVW-8).

## 4. Cancel and refund

A fresh start and a new data directory. The block producer stays off.
`R` stands for `ER resume --data-dir D --cancel-refund --wait-secs 0`.

| Step | Command | Expect |
| --- | --- | --- |
| 1 | `ctl.sh start zero`, then steps 2 to 4 of section 3 with a new `D` | funded wallet |
| 2 | `ER swap --data-dir D --amount-sat 1000000 --xmr-address <address> --stop-after btc-locked` | exit 5 (stopped where asked, funds locked), `stopped`, `BtcLocked` |
| 3 | `ctl.sh mine-btc 1`, then `R` | exit 5, `waiting_for` "the cancel timelock: 105 more Bitcoin blocks on the lock (mine-btc 105)" |
| 4 | `ctl.sh mine-btc 105`, then `R` | exit 5, `CancelPublished`, stderr `broadcast cancel <txid>: accepted`, `waiting_for` names the cancel and `mine-btc 1` |
| 5 | `ctl.sh mine-btc 1`, then `R` | exit 5, `FullRefundPublished`, stderr `broadcast refund <txid>: accepted` |
| 6 | `ctl.sh mine-btc 1`, then `R` | exit 5, `FullRefundPublished`: the refund has 1 of the 3 confirmations that make it the outcome (RVW-6) |
| 7 | `ctl.sh mine-btc 2`, then `R` | exit 0, `completed`, `Refunded`, `refund.returned_to_wallet_sat` 999700 |

Four `R` calls after the timelock and 110 blocks after the lock went out.
`--cancel-refund` means: never talk to the maker, only watch the chain and act
on the timelocks. Cancel is never broadcast before the lock has 106
confirmations.

If the Electrum server has not listed a transaction the harness just sent, the
state may read `CancelDue` instead of `CancelPublished` (or `Canceled` instead
of `FullRefundPublished`) and `waiting_for` says the transaction was
"broadcast in this run and not yet listed". That is the same step; mine the
block.

Deposit profile: the same after `ctl.sh start deposit`, with two more steps.

| Step | Command | Expect |
| --- | --- | --- |
| 5 | `ctl.sh mine-btc 1`, then `R` | exit 5, `PartialRefundPublished` |
| 6 | `ctl.sh mine-btc 1`, then `R` | exit 5, `waiting_for` "the reclaim timelock: 4 more Bitcoin blocks on the partial refund (mine-btc 4)" |
| 7 | `ctl.sh mine-btc 4`, then `R` | exit 2, `ReclaimPublished`, stderr `broadcast reclaim <txid>: accepted` |
| 8 | `ctl.sh mine-btc 3`, then `R` | exit 0, `ReclaimDone` (the reclaim needs 3 confirmations, RVW-6), `refund.by_transaction` with `partial_refund` and `reclaim` |

## 5. Punished, then cooperative redeem and sweep

The taker locks, goes away, and comes back after the maker has punished.

What the maker has to do by itself: lock its Monero, see the cancel timelock
expire and publish the cancel transaction, wait the punish timelock of 50
blocks on it and publish the punish transaction. The harness publishes
nothing in this scenario.

| Step | Command | Expect |
| --- | --- | --- |
| 1 | `ctl.sh start zero`, init, fund | funded wallet |
| 2 | `ER swap --data-dir D --amount-sat 1000000 --xmr-address <address> --stop-after btc-locked` | `BtcLocked` |
| 3 | `ctl.sh mine-btc 1`, wait about 30 s, then `ctl.sh mine-xmr 12` | the maker reports its Monero locked (`ctl.sh logs`). The maker sends its lock about 5 s after the Bitcoin block; Monero blocks mined before that come too early |
| 4 | `ctl.sh mine-btc 106`, wait about 10 s | the maker's log shows the cancel timelock expired and its cancel transaction published |
| 5 | `ctl.sh mine-btc 51`, wait about 10 s | the maker's log shows its punish transaction published |
| 6 | `ctl.sh mine-btc 1` | the maker's log shows the swap punished |
| 7 | `ER resume --data-dir D --wait-secs 60` | see below |
| 8 | `ctl.sh mine-xmr 10`, then `ER resume --data-dir D --wait-secs 60` | exit 0, `completed`, `Redeemed` |

Step 7, if the maker cooperates: stderr `cooperative redeem answer:
Fullfilled ...`, then the Monero transaction the maker named is verified with
the taker's own keys (`Monero lock ...: verified`), then the sweep lines of
section 3; exit 2 with `state` `SweepPublished` and `waiting_for` "the sweep
to reach 10 confirmations (it has 0): mine-xmr 10". The Bitcoin is the maker's; the taker gets the Monero.

Step 7, if the maker refuses: exit 6, `outcome` `needs-maker`, `state`
`Punished`, and `notices` holds `CooperativeRedeemRejected(<reason>)`.
`SwapInvalidState` means the maker does not yet consider the swap punished:
mine a few more Bitcoin blocks and run step 7 again. Each `resume` asks once.
While the punish transaction has fewer than 3 confirmations the outcome is
`waiting`, not `needs-maker` (RVW-6): a reorganization could still put the
refund back in reach, so the harness keeps watching.

Please report what the reference maker actually does in steps 4 to 6: whether
it publishes cancel and punish without being asked, and after how many blocks.
If it needs something the control script does not offer, say what.

## 6. Early refund by the maker

The maker gives the Bitcoin back before any timelock, with a transaction only
it can publish. It does this when it cannot lock its Monero.

What is needed from the maker: after it has seen the Bitcoin lock, its Monero
lock must fail for the 60 seconds it keeps retrying, for example because it
cannot reach the Monero daemon or has no spendable balance. The control
script has no command for that. Two ways that may work, for the operator to
judge: stop or pause only the Monero daemon for about 90 seconds right after
step 2, or start the maker with less spendable Monero than the swap needs. If
neither is possible, say so; the path is then covered by stub tests only.

| Step | Command | Expect |
| --- | --- | --- |
| 1 | start, init, fund | funded wallet |
| 2 | `ER swap --data-dir D --amount-sat 1000000 --xmr-address <address> --stop-after btc-locked`, `ctl.sh mine-btc 1` | `BtcLocked` |
| 3 | make the maker's Monero lock fail as above | the maker's log shows an early refund published |
| 4 | `ER resume --data-dir D --wait-secs 0` | exit 5, `EarlyRefundSeen`, `waiting_for` "the maker's early refund to confirm: mine-btc 1" |
| 5 | `ctl.sh mine-btc 3`, then step 4 again | exit 0, `completed`, `EarlyRefunded` (at 3 confirmations, RVW-6), `refund.by_transaction.early_refund` close to 1000000 |

Note for step 3: while the Monero daemon is paused, `resume` and `status` go
on without it (RVW-18): the daemon is not used for the rest of that run and
`chain.monero_error` says why. `swap`, `init`, `balance`, `quote` and
`archive` exit 4 until it is back. Running step 4 after the daemon is back
gives the full picture.

## 7. Withhold, and mercy (deposit profile)

After the taker's partial refund the maker may take the deposit with a
withhold transaction instead of letting the taker reclaim it, and may later
return it with a mercy transaction.

What is needed from the maker: the `deposit-withhold` profile for the
withhold. For mercy, the maker's operator has to decide to grant it; the
control script has no command for that. If the maker has one, please say
which; if not, mercy stays covered by stub tests only.

| Step | Command | Expect |
| --- | --- | --- |
| 1 | `ctl.sh start deposit-withhold`, init, fund | funded wallet |
| 2 | `ER swap ... --stop-after btc-locked`, `ctl.sh mine-btc 1`, wait about 30 s, `ctl.sh mine-xmr 12` | `BtcLocked`, maker has locked (see section 5, step 3, for the wait) |
| 3 | `ctl.sh mine-btc 105`, then `R` | `CancelPublished` |
| 4 | `ctl.sh mine-btc 1`, then `R` | `PartialRefundPublished` |
| 5 | `ctl.sh mine-btc 1`, wait about 10 s, `ctl.sh mine-xmr 1`, wait about 10 s for the maker | the maker's log shows a withhold transaction published. The maker publishes its own Monero refund about 6 s after it sees the partial refund, and withholds only after a Monero block confirms that refund, so the Monero block must come after the wait (live-swap-3: mined back to back, no withhold followed) |
| 6 | `ctl.sh mine-btc 1`, then `R` | exit 6, `Withheld`, `outcome` `waiting`: the withhold is provisional until it has 3 confirmations (RVW-6); `refund.by_transaction.partial_refund` about 949638, `not_returned_sat` about 50000 |
| 7 | `ctl.sh mine-btc 2`, then `R` | exit 6, `needs-maker`, `Withheld` |
| 8 | if the maker grants mercy: `ctl.sh mine-btc 3`, then `R` | exit 0, `MercyDone` (at 3 confirmations), `refund.by_transaction.mercy` |

Mercy: `ctl.sh grant-mercy SWAP_ID` with the maker's UUID for the swap, as
in `regtest-maker/README.md`.

If the maker's withhold is not published within the 5 blocks of the reclaim
timelock, the harness reclaims the deposit as in section 4; that is the
correct outcome too, and worth reporting.

## 8. Fee modes

In the stock fee mode nothing is needed. With a pinned maker fee
(`ctl.sh start PROFILE 2000`) the maker proposes 8000 sat/kvB while the
Electrum server estimates 1000. The taker accepts only a maker rate between
half and three times its own estimate, so `swap` does not start and its
`error` names the fee disagreement. That refusal is correct and is never
loosened. To test the pinned mode, give the taker its own estimate from
another source: `ER swap ... --fee-estimate-sat-per-kvb 8000`.

## 9. Other commands

The `trade` object in `swap` and `resume` output, also available at
`swap.trade` in `status`, carries the durable swap ID, agreed BTC and XMR
lock amounts as decimal strings in atomic units, stage, and finality.
The XMR lock amount is before the sweep fee. A full refund passes through
`refund-pending` until the node acknowledges it or sees the transaction,
then `refund-sent` until it reaches the required confirmation depth. Read
`observed_this_run`, `chain.monero_error`, and `return_by` alongside the
stage for current chain availability and the time to return.

- `ER status --data-dir D`: the stored swap, the chain as the harness sees it,
  `waiting_for`, the stored control proof and sweep. Changes nothing.
- `ER archive --data-dir D`: moves a finished swap, or a setup that never
  committed, to `D/archive/`. An unfinished swap is refused unless
  `--unfinished` is given, because nothing drives it afterwards, refunds
  included.
- `--stop-after STATE` on `swap` or `resume`: any state in lower case with
  hyphens, for example `btc-locked`, `sig-sent`, `canceled`. A run that passes
  through a state without pausing there does not stop at it. Stopping while
  funds are locked exits 5 with `return_by`, not 0.

## 10. What does not work

- One Electrum server and one Monero daemon are trusted for chain data, and
  keys are stored in the clear. Acceptable on a private regtest chain only.
- A `resume` dialed to an endpoint whose peer is not the maker stored with the
  swap sends nothing to it and logs the peer it found.
- The harness finds the maker's Monero lock only through the maker's transfer
  proof or its cooperative redeem answer. It does not scan the Monero chain.
- If the lock transaction could not be broadcast in time, the harness says so
  and does not build the spend that would make it permanently invalid.
- If the daemon keeps refusing the sweep because the lock output was already
  spent by another transaction, the harness says so in `notices` and keeps
  the swap open; it does not search the chain for that other transaction.

## 11. What to send back

For the failing command and the ones before it in the same data directory:

1. The command line, its exit code, its stdout (the JSON object) and stderr.
2. `D/harness.log`.
3. `D/swap/meta.json`, and if present `D/swap/control-proof.json` and
   `D/swap/sweep.json`.
4. The output of `ER status --data-dir D`, if it still runs.
5. `ctl.sh info`, `ctl.sh status` and `ctl.sh logs 300` from the host.
6. The times and arguments of every `ctl.sh` call made during the run.
7. For the sweep: what the Monero node says about the sweep transaction.

Do not send `wallet.key`, `swap/identity.key`, `swap/record.bin` or
`swap/state.log` unless asked: they hold keys.

## Documentation checklist

- [x] Each changed behavior has one owner and an implementation reference.
- [x] Build, verification and failure paths are documented.
- [x] Implemented, planned and deployed status remain distinct.
- [ ] Generated references come from their source definitions.
- [x] Private evidence and all credential values are absent.
