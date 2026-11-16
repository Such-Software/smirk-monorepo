# Runbook: the regtest taker harness against the reference maker

> Status: untested against a real maker · Updated 2026-11-16 · Applies to: `crates/eigenswap-regtest`, operator on the regtest host

`eigenswap-regtest` is a test tool. It runs one BTC to XMR swap as the taker
against the reference maker of the regtest environment, or takes the cancel
and refund path. It works on Bitcoin regtest only: it refuses to do anything
unless every endpoint is a loopback IP address, the Electrum server's block 0
is the regtest genesis block and the Monero daemon reports a private test
chain. No option changes that.

It has only run against a maker stub and fake chain servers so far. This
runbook is the plan for its first real run; expect surprises and send back
what the last section asks for.

Control script commands (`ctl.sh ...`) are the ones in
`regtest-maker/README.md`. They run on the host, outside the container.

## 1. Build

From the repository root, on the host or in the build container:

```
nice -n 15 cargo build --locked --release -j 4 \
  --manifest-path crates/eigenswap-regtest/Cargo.toml
```

The binary is `crates/eigenswap-regtest/target/release/eigenswap-regtest`.
Below it is called `ER`. The crate is its own workspace; nothing else in the
repository is built or changed. `--locked` fails if `Cargo.lock` would have to
change: send that message back instead of dropping the flag.

Optional, about 10 seconds, no network:

```
nice -n 15 cargo test --locked -j 4 --manifest-path crates/eigenswap-regtest/Cargo.toml
```

Expected: `10 passed` and `8 passed`.

## 2. How every command behaves

- One JSON object on stdout, at the end. Diagnostics on stderr and, once the
  data directory exists, in `<data-dir>/harness.log`.
- Exit codes: `0` done (finished, or stopped where asked), `2` still waiting
  (do what `waiting_for` says, then run `resume`), `1` failed (see `error`),
  `3` refused by the regtest guard.
- Every command is safe to repeat. `resume` continues from what is stored.
- One swap per data directory at a time. `ctl.sh start` makes a fresh chain,
  so use a new, empty `--data-dir` after every `ctl.sh start`.
- Secret keys are not printed or logged. Do not pass `--debug-secrets` unless
  asked to.
- The harness uses three of the four ports: maker 39939, Electrum 39302,
  Monero daemon 39089. It does not use the Bitcoin node's RPC port.

`ENDPOINTS` below stands for:

```
--electrum 127.0.0.1:39302 --monerod 127.0.0.1:39089 --maker 127.0.0.1:39939 \
--maker-peer-id 12D3KooWKtXPygoAE1oJjdYTjzdU5qXAULgzRzXYbphRvfj9pTga
```

They are stored by `init`; later commands need only `--data-dir`.

## 3. Happy path

| Step | Command | Expect |
| --- | --- | --- |
| 1 | `ctl.sh start zero` | maker ready, about 1 to 2 minutes |
| 2 | `ER init --data-dir D ENDPOINTS` | exit 0, `funding_address` starting `bcrt1q` |
| 3 | `ctl.sh fund-btc <funding_address> 0.1` | one block mined |
| 4 | `ER balance --data-dir D` | exit 0, `confirmed_sat` 10000000 |
| 5 | `ER quote --data-dir D` | exit 0, `price_sat_per_xmr` 1000000, `usable` true |
| 6 | `ctl.sh producer on 2` | blocks on both chains every 2 s |
| 7 | `ER swap --data-dir D --amount-sat 1000000 --xmr-address <any Monero address in mainnet format> --wait-secs 900` | exit 0, `outcome` `share-recovered` |
| 8 | `ctl.sh producer off` | |

Step 7 takes one to a few minutes. The address is recorded only: this harness
does not build the Monero sweep. A successful run ends with

```
"outcome": "share-recovered", "state": "BtcRedeemed",
"control_proof": { "controls_lock_output": true, "amount_piconero": 1000000000000, ... }
```

which means: the Bitcoin was locked, the maker's Monero lock was verified with
the taker's own keys, the encrypted signature was delivered, the maker
redeemed, the maker's key share was extracted from its redeem transaction, and
the joint key was shown to control the Monero output. The Monero stays in that
output.

Lines to look for on stderr, in this order:

```
setup committed and stored: lock <txid> ...
effect: BroadcastLock
broadcast lock <txid>: accepted
state: BtcLocked
transfer proof received: ... for this swap: true
Monero lock <hash> at block ...: verified, output N holds 1000000000000 piconero ...
state: XmrSeen
state: XmrConfirmed
encrypted signature acknowledged by the maker
state: SigSent
fetched the maker's redeem <txid>
state: BtcRedeemed
control of the Monero lock output: {"controls_lock_output":true, ...
```

If step 7 exits with 2, it ran out of `--wait-secs`. Read `waiting_for`, do
it, and run `ER resume --data-dir D --wait-secs 900`. Without the block
producer the same run works with manual mining: each exit 2 names the
`mine-btc` or `mine-xmr` call it needs.

Timing that matters: the maker gives up if it does not see the Bitcoin lock
within 30 seconds of the end of setup. The harness broadcasts at once, so this
only fails if the Electrum server is unreachable at that moment.

To run another swap in the same data directory afterwards:
`ER archive --data-dir D`, then `swap` again.

## 4. Cancel and refund

A fresh start and a new data directory. The block producer stays off.

| Step | Command | Expect |
| --- | --- | --- |
| 1 | `ctl.sh start zero`, then steps 2 to 4 of section 3 with a new `D` | funded wallet |
| 2 | `ER swap --data-dir D --amount-sat 1000000 --xmr-address <address> --stop-after btc-locked` | exit 0, `outcome` `stopped`, `state` `BtcLocked` |
| 3 | `ctl.sh mine-btc 1` | the lock confirms |
| 4 | `ER resume --data-dir D --cancel-refund --wait-secs 0` | exit 2, `waiting_for` says `mine-btc 105` |
| 5 | `ctl.sh mine-btc 105` | the cancel timelock of 106 blocks has passed |
| 6 | `ER resume --data-dir D --cancel-refund --wait-secs 0` | exit 2, stderr `broadcast cancel <txid>: accepted`, `waiting_for` says `mine-btc 1` |
| 7 | `ctl.sh mine-btc 1`, then step 6 again | exit 2, stderr `broadcast refund <txid>: accepted` |
| 8 | `ctl.sh mine-btc 1`, then step 6 again | exit 0, `outcome` `completed`, `state` `Refunded` |

`--cancel-refund` means: do not talk to the maker, only watch the chain and
act on the timelocks. It is how the unhappy path is forced. If a step exits 2
once more than the table says, do what `waiting_for` says and repeat; the
order of events never changes. Cancel is never broadcast before the lock has
106 confirmations.

The final object reports what came back:

```
"refund": { "locked_sat": 1000000, "returned_to_wallet_sat": 999700,
            "by_transaction": { "full_refund": 999700 }, "not_returned_sat": 300 }
```

With the stock fee mode the two transactions cost 150 sat each, so 999700 is
expected. `ER balance --data-dir D` then shows the coins back in the wallet.

Deposit profile: the same steps after `ctl.sh start deposit`. The refund is
then a partial refund followed, 5 blocks later, by a reclaim of the deposit.
It ends in `state` `ReclaimDone`, with `partial_refund` and `reclaim` under
`by_transaction`. Expect about three more rounds of step 6 with the mining
that `waiting_for` names (`mine-btc 1`, then `mine-btc 5`, then `mine-btc 1`).

## 5. Fee modes

In the stock fee mode nothing is needed. If the maker was started with a
pinned fee (`ctl.sh start PROFILE 2000`), it proposes 8000 sat/kvB while the
Electrum server of this chain estimates 1000. The taker accepts only a maker
rate between half and three times its own estimate, so `swap` then fails with
exit 1 and an `error` that mentions the fee disagreement. That refusal is
correct and is never loosened. To test the pinned mode, give the taker its own
estimate from another source:

```
ER swap ... --fee-estimate-sat-per-kvb 8000
```

## 6. Other commands

- `ER status --data-dir D`: the stored swap, the chain as the harness sees it
  and `waiting_for`. Changes nothing.
- `ER archive --data-dir D`: moves the stored swap to `D/archive/`. An
  unfinished swap that is archived is no longer driven.
- `--stop-after STATE` on `swap` or `resume` stops at any state, written in
  lower case with hyphens: `btc-locked`, `xmr-seen`, `xmr-confirmed`,
  `sig-sent`, `canceled`.

## 7. What does not work

- The Monero sweep is not built. The happy path ends when the maker's share
  is recovered and control of the output is shown.
- The harness finds the maker's Monero lock only through the maker's transfer
  proof. It does not scan the Monero chain.
- If the lock transaction could not be broadcast in time, the harness says so
  and does not build the spend that would make it permanently invalid.
- Punish and cooperative redeem are wired but were never run, not even
  against the stub with chain data.
- One Electrum server and one Monero daemon are trusted for chain data. That
  is acceptable on a private regtest chain and nowhere else.

## 8. What to send back when something fails

For the failing command and the ones before it in the same data directory:

1. The command line, its exit code, its stdout (the JSON object) and stderr.
2. `D/harness.log`.
3. `D/swap/meta.json` and, if present, `D/swap/control-proof.json`.
4. The output of `ER status --data-dir D`, if it still runs.
5. `ctl.sh info`, `ctl.sh status` and `ctl.sh logs 300` from the host.
6. The times and arguments of every `ctl.sh mine-btc`, `mine-xmr`, `fund-btc`
   and `producer` call made during the run.

Do not send `wallet.key`, `swap/identity.key`, `swap/record.bin` or
`swap/state.log` unless asked: they hold keys. The keys are worthless outside
this regtest chain, but the habit is worth keeping.

## Documentation checklist

- [x] Each changed behavior has one owner and an implementation reference.
- [x] Build, verification and failure paths are documented.
- [x] Implemented, planned and deployed status remain distinct.
- [ ] Generated references come from their source definitions.
- [x] Private evidence and all credential values are absent.
