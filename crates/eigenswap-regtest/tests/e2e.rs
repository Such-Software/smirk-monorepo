//! The harness end to end, against fakes.
//!
//! SELF-CONSISTENCY ONLY, with one exception. The maker is the stub of
//! `eigenswap-net`'s tests, written from the same specification as the
//! taker; the chains are the fakes of `tests/fakes`, which check very
//! little. A pass here shows that the harness, the state machine and the
//! networking fit together and that the refusals fire. It is not evidence
//! about a real maker or about real nodes.
//!
//! The exception: the happy-path test runs both sides with the keys of the
//! captured swap, so the Monero transaction it verifies and proves control
//! of is the real one the reference maker locked in that capture.

#[path = "../../eigenswap-net/tests/common/mod.rs"]
mod common;
mod fakes;

use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};

use common::{quote_body, Behavior, MakerKeys, MakerStub};
use eigenswap_core::{
    bitcoin::graph::TxKind,
    crypto::{adaptor, dleq},
    keys::{BitcoinSecretKey, CrossCurveSecret, MoneroViewKey, SwapId},
    machine::{Effect, Event, Observation, Progress, State, TakerPolicy},
    wire::{
        post_setup::{
            decode_encrypted_signature_request, RejectReason, TransferProof, TransferProofRequest,
        },
        setup::{decode_message4, Envelope},
    },
};
use eigenswap_regtest::sweep::{
    fee_rate, fee_warning, parse_destination, scan_transaction, SweepError, MAX_QUANTIZATION_MASK,
    SWEEP_FEE_WARNING,
};
use eigenswap_regtest::{
    commands::{begin, execute, load_wallet},
    driver::{advance, run, state_name, Actions, Journal, Live, Outcome, Position, RunOptions},
    guard::{Endpoints, Environment, Loopback, REGTEST_GENESIS_HASH},
    hex,
    log::{now_secs, Log},
    store::{StoreError, SwapDir},
    swap::{SwapRequest, TestKeys},
};
use fakes::{
    Chain, Monero, MAINNET_GENESIS_HEADER, REGTEST_GENESIS_HEADER, TESTNET_GENESIS_HEADER,
};
use monero_wallet::{
    address::{AddressType, MoneroAddress, Network},
    ed25519::Point,
    ringct::RctType,
    transaction::{Input, NotPruned, Timelock, Transaction as MoneroTransaction},
};
use rand_chacha::ChaCha20Rng;
use rand_core::SeedableRng;
use serde_json::Value;
use tokio::net::TcpListener;

const XMR_ADDRESS: &str = "4AX9jwvLqmoCC87FgLP6iVdVZX2weUtna9uKkrer6gTUBkczCsVdQqWTqFs7jZccgX67Ht6SuVPLxdvuAKugHHRZHGihYLz";

struct Rig {
    data_dir: PathBuf,
    chain: Arc<Mutex<Chain>>,
    monero: Arc<Mutex<Monero>>,
    stub: MakerStub,
    endpoints: Endpoints,
    endpoint_args: Vec<String>,
}

impl Rig {
    async fn new(name: &str, behavior: Behavior, genesis: &'static str) -> Self {
        let data_dir =
            Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data_dir);
        let (electrum, chain) = fakes::electrum(genesis).await;
        let (monerod, monero) = fakes::monerod().await;
        let stub = MakerStub::start(behavior);
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("binds");
        let maker = listener.local_addr().expect("bound");
        let acceptor = stub.acceptor();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                acceptor.accept(stream);
            }
        });
        let endpoint_args = vec![
            "--electrum".to_owned(),
            electrum.to_string(),
            "--monerod".to_owned(),
            monerod.to_string(),
            "--maker".to_owned(),
            maker.to_string(),
            "--maker-peer-id".to_owned(),
            stub.peer_id.to_string(),
        ];
        Self {
            endpoints: Endpoints {
                electrum: Loopback::parse("Electrum", &electrum.to_string()).expect("loopback"),
                monerod: Loopback::parse("Monero daemon", &monerod.to_string()).expect("loopback"),
                maker: eigenswap_regtest::guard::MakerRoute::Local(
                    Loopback::parse("maker", &maker.to_string()).expect("loopback"),
                ),
                maker_peer: stub.peer_id,
            },
            data_dir,
            chain,
            monero,
            stub,
            endpoint_args,
        }
    }

    /// Runs one command the way the binary does.
    async fn cli(&self, command: &str, rest: &[&str]) -> (u8, Value) {
        let mut arguments = vec![
            command.to_owned(),
            "--data-dir".to_owned(),
            self.data_dir.display().to_string(),
        ];
        arguments.extend(rest.iter().map(|text| (*text).to_owned()));
        execute(&arguments).await
    }

    /// `init` with the endpoints, then coins for the wallet in a block.
    async fn init_and_fund(&self, sat: u64) {
        let rest: Vec<&str> = self.endpoint_args.iter().map(String::as_str).collect();
        let (code, out) = self.cli("init", &rest).await;
        assert_eq!(code, 0, "{out}");
        assert!(
            out["funding_address"]
                .as_str()
                .expect("an address")
                .starts_with("bcrt1q"),
            "{out}"
        );
        let wallet = load_wallet(&self.data_dir).expect("created");
        self.chain
            .lock()
            .expect("not poisoned")
            .fund(wallet.script(), sat);
    }

    fn mine(&self, blocks: u32) {
        self.chain.lock().expect("not poisoned").mine(blocks);
    }

    /// `resume` once per mined block until the swap completes.
    async fn resume_to_completion(&self, extra: &[&str], limit: usize) -> (Vec<String>, Value) {
        let mut states = Vec::new();
        let mut rest = vec!["--wait-secs", "0", "--poll-secs", "1"];
        rest.extend_from_slice(extra);
        for _ in 0..limit {
            let (code, out) = self.cli("resume", &rest).await;
            let state = out["state"].as_str().unwrap_or("?").to_owned();
            if states.last() != Some(&state) {
                states.push(state);
            }
            match code {
                0 => return (states, out),
                // RVW-23: 2 is a wait with nothing at stake, 5 a wait while
                // a timelock runs.
                2 | 5 => {
                    assert!(out["waiting_for"].is_string(), "{out}");
                    self.mine(1);
                }
                _ => panic!("resume failed: {out}"),
            }
        }
        panic!("the swap did not complete within {limit} blocks: {states:?}");
    }
}

// ---------------------------------------------------------------------------
// The regtest guard
// ---------------------------------------------------------------------------

#[tokio::test]
async fn the_guard_refuses_everything_but_a_loopback_regtest_environment() {
    let rig = Rig::new("guard", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    let with = |replace: &str, value: &str| -> Vec<String> {
        let mut arguments = rig.endpoint_args.clone();
        let index = arguments
            .iter()
            .position(|argument| argument == replace)
            .expect("present");
        arguments[index + 1] = value.to_owned();
        arguments
    };

    // An endpoint that is not on this machine, or is a name: refused before
    // anything is contacted or created.
    for (option, value) in [
        ("--electrum", "192.0.2.10:50001"),
        ("--electrum", "electrum.example.org:50001"),
        ("--electrum", "localhost:50001"),
        ("--monerod", "10.0.0.5:18081"),
        ("--maker", "203.0.113.9:9939"),
        ("--maker", "[2001:db8::1]:9939"),
    ] {
        let arguments = with(option, value);
        let rest: Vec<&str> = arguments.iter().map(String::as_str).collect();
        let (code, out) = rig.cli("init", &rest).await;
        assert_eq!(code, 3, "{option} {value}: {out}");
        assert_eq!(out["regtest_guard_refusal"], true, "{out}");
        assert!(
            out["error"]
                .as_str()
                .expect("text")
                .contains("regtest guard"),
            "{out}"
        );
        assert!(
            !rig.data_dir.exists(),
            "nothing may be created after a refusal"
        );
    }

    // There is no option that names a network or switches the guard off.
    for extra in [
        ["--network", "mainnet"],
        ["--allow-mainnet", "true"],
        ["--no-guard", "1"],
        ["--testnet", "1"],
    ] {
        let mut arguments = rig.endpoint_args.clone();
        arguments.extend(extra.iter().map(|text| (*text).to_owned()));
        let rest: Vec<&str> = arguments.iter().map(String::as_str).collect();
        let (code, out) = rig.cli("init", &rest).await;
        assert_eq!(code, 1, "{out}");
        assert!(
            out["error"]
                .as_str()
                .expect("text")
                .contains("unknown option"),
            "{out}"
        );
        assert!(!rig.data_dir.exists());
    }

    // A Monero daemon on a public network.
    {
        let mut monero = rig.monero.lock().expect("not poisoned");
        monero.nettype = "mainnet";
        monero.mainnet = true;
    }
    let rest: Vec<&str> = rig.endpoint_args.iter().map(String::as_str).collect();
    let (code, out) = rig.cli("init", &rest).await;
    assert_eq!(code, 3, "{out}");
    assert!(
        out["error"].as_str().expect("text").contains("mainnet"),
        "{out}"
    );
    assert!(!rig.data_dir.exists());
}

#[tokio::test]
async fn every_command_refuses_a_server_that_is_not_regtest() {
    for (genesis, hash) in [
        (
            MAINNET_GENESIS_HEADER,
            "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f",
        ),
        (
            TESTNET_GENESIS_HEADER,
            "000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943",
        ),
    ] {
        let rig = Rig::new("not-regtest", Behavior::default(), genesis).await;
        let mut rest: Vec<&str> = rig.endpoint_args.iter().map(String::as_str).collect();
        rest.extend_from_slice(&["--amount-sat", "100000", "--xmr-address", XMR_ADDRESS]);
        for command in ["init", "balance", "quote", "swap", "resume", "status"] {
            let (code, out) = rig.cli(command, &rest).await;
            assert_eq!(code, 3, "{command}: {out}");
            let error = out["error"].as_str().expect("text");
            // The refusal names the chain it found and the one it requires.
            assert!(
                error.contains(hash) && error.contains(REGTEST_GENESIS_HASH),
                "{command}: {error}"
            );
        }
        assert!(!rig.data_dir.exists(), "nothing may be created");
        // Nothing reached the maker and nothing was broadcast.
        assert!(rig.stub.log().taker_peers.is_empty());
        assert!(rig
            .chain
            .lock()
            .expect("not poisoned")
            .broadcasts
            .is_empty());
    }
}

// ---------------------------------------------------------------------------
// Cancel and refund, through the command line
// ---------------------------------------------------------------------------

#[tokio::test]
async fn cancel_and_full_refund_with_a_zero_deposit_maker() {
    let rig = Rig::new("refund", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;

    let (code, out) = rig.cli("balance", &[]).await;
    assert_eq!(
        (code, out["confirmed_sat"].as_u64()),
        (0, Some(5_000_000)),
        "{out}"
    );
    let (code, out) = rig.cli("quote", &[]).await;
    assert_eq!(
        (
            code,
            out["price_sat_per_xmr"].as_u64(),
            out["usable"].as_bool()
        ),
        (0, Some(1_000_000), Some(true)),
        "{out}"
    );
    let mut approved_quote = out;
    for key in ["command", "ok", "exit_code"] {
        approved_quote.as_object_mut().unwrap().remove(key);
    }
    let mut changed_quote = approved_quote.clone();
    changed_quote["price_sat_per_xmr"] = serde_json::json!(1_000_001);
    for (quote, fee_cap, refusal) in [
        (changed_quote, "100000", "quote changed"),
        (approved_quote.clone(), "1", "reviewed BTC fee cap"),
    ] {
        let (code, out) = rig
            .cli(
                "swap",
                &[
                    "--amount-sat",
                    "1000000",
                    "--xmr-address",
                    XMR_ADDRESS,
                    "--max-price-sat-per-xmr",
                    "1000000",
                    "--max-btc-fee-sat",
                    fee_cap,
                    "--reviewed-quote",
                    &quote.to_string(),
                ],
            )
            .await;
        assert_eq!(code, 1, "{out}");
        assert!(out["error"].as_str().unwrap().contains(refusal), "{out}");
        assert!(rig.chain.lock().unwrap().broadcasts.is_empty());
    }
    let (code, out) = rig.cli("status", &[]).await;
    assert_eq!((code, &out["swap"]), (0, &Value::Null), "{out}");
    let (code, out) = rig.cli("resume", &[]).await;
    assert_eq!(code, 1, "{out}");

    // Setup, lock broadcast, stop.
    let (code, out) = rig
        .cli(
            "swap",
            &[
                "--amount-sat",
                "1000000",
                "--xmr-address",
                XMR_ADDRESS,
                "--max-price-sat-per-xmr",
                "1000000",
                "--max-btc-fee-sat",
                "100000",
                "--reviewed-quote",
                &approved_quote.to_string(),
                "--stop-after",
                "btc-locked",
                "--wait-secs",
                "20",
                "--poll-secs",
                "1",
            ],
        )
        .await;
    assert_eq!(
        (code, out["outcome"].as_str(), out["state"].as_str()),
        (5, Some("stopped"), Some("BtcLocked")),
        "{out}"
    );
    let started = out["trade"].clone();
    assert_eq!(started["version"], 1);
    assert_eq!(started["btc_lock_sat"], "1000000");
    assert_eq!(started["stage"], "awaiting-maker-payment");
    let lock_txid = out["broadcast_this_run"]["lock"]["txid"]
        .as_str()
        .expect("the lock was broadcast")
        .to_owned();
    assert_eq!(rig.chain.lock().expect("not poisoned").broadcasts.len(), 1);
    assert_eq!(rig.stub.log().decisions.len(), 1);
    // Reopening the trade from two screens must only read the funded record.
    let dir = SwapDir::in_data_dir(&rig.data_dir);
    let entries = dir.state_count().expect("funded checkpoint");
    let submissions = rig.chain.lock().expect("not poisoned").submissions.len();
    for _ in 0..2 {
        let (code, observed) = rig.cli("status", &[]).await;
        assert_eq!(code, 0);
        assert_eq!(observed["swap"]["trade"], started);
        assert_eq!(dir.state_count().expect("same checkpoint"), entries);
        assert_eq!(
            rig.chain.lock().expect("not poisoned").submissions.len(),
            submissions
        );
    }
    // The record and the first states are on disk; a second swap is refused.
    let (code, out) = rig
        .cli(
            "swap",
            &["--amount-sat", "1000000", "--xmr-address", XMR_ADDRESS],
        )
        .await;
    assert_eq!(code, 1, "{out}");
    assert!(
        out["error"]
            .as_str()
            .expect("text")
            .contains("unfinished swap"),
        "{out}"
    );

    // The refund path, never talking to the maker again.
    let connections_before = rig.stub.log().taker_peers.len();
    let (code, out) = rig
        .cli("resume", &["--cancel-refund", "--wait-secs", "0"])
        .await;
    assert_eq!(code, 5, "{out}");
    assert!(
        out["waiting_for"]
            .as_str()
            .expect("text")
            .contains("mine-btc 1"),
        "{out}"
    );
    rig.mine(1);
    let (code, out) = rig
        .cli("resume", &["--cancel-refund", "--wait-secs", "0"])
        .await;
    assert_eq!(code, 5, "{out}");
    assert!(
        out["waiting_for"]
            .as_str()
            .expect("text")
            .contains("mine-btc 105"),
        "{out}"
    );
    // One block short of the timelock: cancel must not be broadcast.
    rig.mine(104);
    let (code, out) = rig
        .cli("resume", &["--cancel-refund", "--wait-secs", "0"])
        .await;
    assert_eq!(
        (
            code,
            rig.chain.lock().expect("not poisoned").broadcasts.len()
        ),
        (5, 1),
        "{out}"
    );

    // The timelock passes. One `resume` broadcasts cancel, and what it
    // waits for is the transaction that is actually in the mempool.
    rig.mine(1);
    let resume = ["--cancel-refund", "--wait-secs", "0"];
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(
        (
            code,
            rig.chain.lock().expect("not poisoned").broadcasts.len()
        ),
        (5, 2),
        "one resume must go from the expired timelock to a broadcast cancel: {out}"
    );
    assert_eq!(out["state"], "CancelPublished", "{out}");
    let waiting = out["waiting_for"].as_str().expect("text");
    assert!(
        waiting.contains("cancel")
            && waiting.contains("in the mempool")
            && waiting.contains("mine-btc 1"),
        "{waiting}"
    );
    // Nothing new without a block: the same answer, no second broadcast.
    let (_, again) = rig.cli("resume", &resume).await;
    assert_eq!(again["waiting_for"], out["waiting_for"]);
    assert_eq!(rig.chain.lock().expect("not poisoned").broadcasts.len(), 2);
    // RVW-20: a re-sent transaction is not progress. A run that polls for
    // seconds at one block height hands the cancel transaction to the node
    // at most once, although the node would accept it every time.
    let cancel_txid = *rig
        .chain
        .lock()
        .expect("not poisoned")
        .broadcasts
        .last()
        .expect("cancel");
    let sent = |rig: &Rig| {
        rig.chain
            .lock()
            .expect("not poisoned")
            .submissions
            .iter()
            .filter(|txid| **txid == cancel_txid)
            .count()
    };
    let before = sent(&rig);
    let (code, _) = rig
        .cli(
            "resume",
            &["--cancel-refund", "--wait-secs", "4", "--poll-secs", "1"],
        )
        .await;
    assert_eq!(code, 5);
    assert!(
        sent(&rig) <= before + 1,
        "the cancel transaction was submitted {} more times in one run",
        sent(&rig) - before
    );
    assert!(
        sent(&rig) <= 3,
        "one submission per process and block height at most"
    );

    // Cancel confirms. One `resume` broadcasts the refund.
    rig.mine(1);
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(
        (
            code,
            rig.chain.lock().expect("not poisoned").broadcasts.len()
        ),
        (5, 3),
        "one resume must go from a confirmed cancel to a broadcast refund: {out}"
    );
    assert_eq!(out["state"], "FullRefundPublished", "{out}");
    let refund_sent = out["trade"].clone();
    assert_eq!(refund_sent["stage"], "refund-sent");
    assert_eq!(refund_sent["terminal"], false);
    let waiting = out["waiting_for"].as_str().expect("text");
    assert!(
        waiting.contains("refund")
            && waiting.contains("in the mempool")
            && waiting.contains("mine-btc 1"),
        "{waiting}"
    );

    // RVW-6: one confirmation of the refund is not the outcome yet. The
    // swap stays open, nothing is sent again, and the wait names the depth.
    rig.mine(1);
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(
        (code, out["state"].as_str(), out["terminal"].as_bool()),
        (5, Some("FullRefundPublished"), Some(false)),
        "{out}"
    );
    assert!(
        out["waiting_for"]
            .as_str()
            .expect("text")
            .contains("mine-btc 2"),
        "{out}"
    );
    assert_eq!(rig.chain.lock().expect("not poisoned").broadcasts.len(), 3);
    // The refund reaches the outcome depth: done.
    rig.mine(2);
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(
        (code, out["state"].as_str()),
        (0, Some("Refunded")),
        "{out}"
    );
    assert_eq!(out["outcome"], "completed", "{out}");
    assert_eq!(out["terminal"], true, "{out}");
    assert_eq!(out["trade"]["stage"], "refunded");
    assert_eq!(out["trade"]["terminal"], true);
    for key in ["swap_id", "btc_lock_sat", "xmr_lock_piconero"] {
        assert!(out["trade"][key].is_string());
        assert_eq!(out["trade"][key], refund_sent[key]);
    }
    // Lock, cancel, refund: three broadcasts, each once.
    assert_eq!(rig.chain.lock().expect("not poisoned").broadcasts.len(), 3);
    // Two transactions at the base fee of the stub's rate came off the amount.
    assert_eq!(out["refund"]["locked_sat"], 1_000_000, "{out}");
    assert_eq!(
        out["refund"]["returned_to_wallet_sat"],
        1_000_000 - 2 * 1_200,
        "{out}"
    );
    assert_eq!(
        out["chain"]["transactions"]["lock"]["txid"],
        lock_txid.as_str(),
        "{out}"
    );
    assert_eq!(
        rig.stub.log().taker_peers.len(),
        connections_before,
        "the refund path never dials the maker"
    );

    // The finished swap is reported, and a new one may start.
    let (code, out) = rig.cli("status", &[]).await;
    assert_eq!(
        (
            code,
            out["swap"]["state"].as_str(),
            out["swap"]["terminal"].as_bool()
        ),
        (0, Some("Refunded"), Some(true)),
        "{out}"
    );
    assert_eq!(out["swap"]["trade"]["stage"], "refunded");
    assert_eq!(out["swap"]["trade"]["swap_id"], started["swap_id"]);
    assert_eq!(
        out["swap"]["trade"]["xmr_lock_piconero"],
        out["swap"]["meta"]["xmr_amount_piconero"]
            .as_u64()
            .unwrap()
            .to_string()
    );
    assert!(
        out["wallet"]["confirmed_sat"].as_u64().expect("a balance") > 4_990_000,
        "{out}"
    );
    let terminal_entries = dir.state_count().expect("refund checkpoint");
    let terminal_submissions = rig.chain.lock().expect("not poisoned").submissions.len();
    for _ in 0..2 {
        let (code, out) = rig.cli("resume", &["--wait-secs", "0"]).await;
        assert_eq!(
            (code, out["outcome"].as_str()),
            (0, Some("completed")),
            "{out}"
        );
        assert_eq!(out["trade"]["stage"], "refunded");
        assert_eq!(
            dir.state_count().expect("same checkpoint"),
            terminal_entries
        );
        assert_eq!(
            rig.chain.lock().expect("not poisoned").submissions.len(),
            terminal_submissions
        );
    }
}

#[tokio::test]
async fn partial_refund_and_reclaim_with_a_deposit() {
    let behavior = Behavior {
        deposit: 50_000,
        quote: common::QuoteBehavior::Body(quote_body("0.05")),
        ..Behavior::default()
    };
    let rig = Rig::new("reclaim", behavior, REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let (code, out) = rig
        .cli(
            "swap",
            &[
                "--amount-sat",
                "1000000",
                "--xmr-address",
                XMR_ADDRESS,
                "--stop-after",
                "btc-locked",
                "--wait-secs",
                "20",
                "--poll-secs",
                "1",
            ],
        )
        .await;
    assert_eq!(
        (code, out["state"].as_str()),
        (5, Some("BtcLocked")),
        "{out}"
    );
    rig.mine(105);
    let (states, out) = rig.resume_to_completion(&["--cancel-refund"], 24).await;
    assert_eq!(
        states.last().map(String::as_str),
        Some("ReclaimDone"),
        "{states:?}"
    );
    assert!(
        states
            .iter()
            .any(|state| state == "PartiallyRefunded" || state == "WaitReclaim"),
        "{states:?}"
    );
    // Lock, cancel, partial refund, reclaim.
    assert_eq!(rig.chain.lock().expect("not poisoned").broadcasts.len(), 4);
    let refund = &out["refund"];
    assert!(
        refund["by_transaction"]["partial_refund"]
            .as_u64()
            .expect("an amount")
            > 900_000,
        "{out}"
    );
    assert!(
        refund["by_transaction"]["reclaim"]
            .as_u64()
            .expect("an amount")
            > 40_000,
        "{out}"
    );
    assert!(
        refund["not_returned_sat"].as_u64().expect("an amount") < 10_000,
        "{out}"
    );
}

#[tokio::test]
async fn a_fee_disagreement_is_refused_and_the_window_is_not_widened() {
    // SET-34, VEC-19: the stub proposes 8000 sat/kvB, the fake Electrum
    // server estimates 1000. Outside the factor of three: refused.
    let rig = Rig::new("fees", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.chain.lock().expect("not poisoned").fee_btc_per_kvb = 0.00001;
    rig.init_and_fund(5_000_000).await;
    let swap = [
        "--amount-sat",
        "1000000",
        "--xmr-address",
        XMR_ADDRESS,
        "--stop-after",
        "btc-locked",
        "--wait-secs",
        "20",
        "--poll-secs",
        "1",
    ];
    let (code, out) = rig.cli("swap", &swap).await;
    assert_eq!(code, 1, "{out}");
    let error = out["error"].as_str().expect("text");
    assert!(
        error.contains("never widened") && error.contains("retryable"),
        "{error}"
    );
    assert!(rig
        .chain
        .lock()
        .expect("not poisoned")
        .broadcasts
        .is_empty());
    assert!(
        rig.stub.log().decisions.is_empty(),
        "the taker never reached the decision"
    );
    // The attempt left no swap behind.
    let (_, out) = rig.cli("status", &[]).await;
    assert_eq!(out["swap"], Value::Null, "{out}");
    // RVW-17: but its identifier is on record, although the attempt failed.
    let registry = eigenswap_regtest::registry::FileRegistry::in_data_dir(&rig.data_dir);
    let failed = registry.identifiers().expect("a readable registry");
    assert_eq!(
        failed.len(),
        1,
        "the refused attempt recorded its identifier"
    );

    // With the taker's own estimate from another source, the same maker is accepted.
    let mut with_estimate = swap.to_vec();
    with_estimate.extend_from_slice(&["--fee-estimate-sat-per-kvb", "8000"]);
    let (code, out) = rig.cli("swap", &with_estimate).await;
    assert_eq!(
        (code, out["state"].as_str()),
        (5, Some("BtcLocked")),
        "{out}"
    );
    // The second attempt used, and recorded, another identifier.
    let recorded = registry.identifiers().expect("a readable registry");
    assert_eq!(recorded.len(), 2);
    assert_eq!(recorded[0], failed[0]);
    assert_ne!(recorded[1], failed[0]);
    assert_eq!(
        out["swap_id"],
        format!("{:?}", recorded[1]),
        "the committed swap is the second identifier: {out}"
    );
}

#[tokio::test]
async fn the_lock_fee_meets_the_makers_floor_at_its_own_rate() {
    // Section 07 item 1, SET-50: the stub proposes 8000 sat/kvB, more than
    // twice the taker's own estimate of 3000. With twelve inputs a lock fee
    // from the taker's estimate alone would be below the maker's floor, a
    // refusal that comes after Message2 disclosed the inputs.
    let rig = Rig::new("lock-fee", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.chain.lock().expect("not poisoned").fee_btc_per_kvb = 0.00003;
    rig.init_and_fund(100_000).await;
    let wallet = load_wallet(&rig.data_dir).expect("created");
    for _ in 0..11 {
        rig.chain
            .lock()
            .expect("not poisoned")
            .fund(wallet.script(), 100_000);
    }
    rig.mine(1);
    let (code, out) = rig
        .cli(
            "swap",
            &[
                "--amount-sat",
                "1000000",
                "--xmr-address",
                XMR_ADDRESS,
                "--stop-after",
                "btc-locked",
            ],
        )
        .await;
    assert_eq!(
        (code, out["state"].as_str()),
        (5, Some("BtcLocked")),
        "{out}"
    );
    let meta: Value = serde_json::from_slice(
        &std::fs::read(rig.data_dir.join("swap").join("meta.json")).expect("written"),
    )
    .expect("json");
    let lock_fee = meta["lock_fee_sat"].as_u64().expect("a fee");
    let record = SwapDir::in_data_dir(&rig.data_dir)
        .read_record()
        .expect("a record");
    let lock = record.signed_lock();
    let inputs = lock.inputs.len();
    assert!(inputs >= 10, "{inputs} inputs");
    let scripts: Vec<usize> = lock
        .outputs
        .iter()
        .map(|output| output.script_pubkey.len())
        .collect();
    let floor =
        eigenswap_core::bitcoin::fees::maker_lock_fee_estimate(8, inputs, &scripts, 1_000_000)
            .map(eigenswap_core::bitcoin::fees::lock_fee_floor)
            .expect("an estimate");
    assert!(
        lock_fee >= floor,
        "lock fee {lock_fee} below the maker's floor {floor}"
    );
    // What the taker's own estimate alone would have paid: below the floor.
    let own = eigenswap_regtest::wallet::lock_fee(
        3_000,
        u64::try_from(inputs).expect("small"),
        scripts.len() > 1,
        1_000_000,
    );
    assert!(
        own < floor,
        "the test needs a case the old rule failed: {own} vs {floor}"
    );
}

#[tokio::test]
async fn a_swap_needs_confirmed_coins() {
    let rig = Rig::new("unfunded", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(500_000).await;
    let (code, out) = rig
        .cli(
            "swap",
            &["--amount-sat", "1000000", "--xmr-address", XMR_ADDRESS],
        )
        .await;
    assert_eq!(code, 1, "{out}");
    assert!(
        out["error"]
            .as_str()
            .expect("text")
            .contains("fund the address"),
        "{out}"
    );
    assert!(rig
        .chain
        .lock()
        .expect("not poisoned")
        .broadcasts
        .is_empty());
    // The maker saw no lock inputs: the stub logged the spot price request and Message0 only.
    assert_eq!(rig.stub.log().setup_frames.len(), 2);
}

// ---------------------------------------------------------------------------
// Persistence before effects
// ---------------------------------------------------------------------------

#[derive(Clone, Default)]
struct Order(Arc<Mutex<Vec<String>>>);

struct RecordingJournal {
    order: Order,
    inner: Option<SwapDir>,
}

impl Journal for RecordingJournal {
    type Error = StoreError;
    fn persist(&mut self, state: &State, progress: &Progress) -> Result<(), StoreError> {
        let Some(dir) = self.inner.as_mut() else {
            self.order
                .0
                .lock()
                .expect("not poisoned")
                .push("write failed".into());
            return Err(StoreError::Unexpected("the disk is full".into()));
        };
        dir.persist(state, progress)?;
        self.order
            .0
            .lock()
            .expect("not poisoned")
            .push(format!("written {}", state_name(state)));
        Ok(())
    }
}

struct RecordingActions(Order);

impl Actions for RecordingActions {
    async fn perform(&mut self, effect: Effect) -> Vec<Event> {
        let name: String = format!("{effect:?}")
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        self.0
             .0
            .lock()
            .expect("not poisoned")
            .push(format!("effect {name}"));
        match effect {
            Effect::BroadcastLock(_) => vec![Event::LockBroadcastAccepted],
            _ => Vec::new(),
        }
    }
}

#[tokio::test]
async fn a_state_is_written_and_read_back_before_its_effects() {
    let rig = Rig::new("ordering", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let mut env = Environment::open(rig.endpoints).await.expect("regtest");
    let wallet = load_wallet(&rig.data_dir).expect("created");
    let dir = SwapDir::in_data_dir(&rig.data_dir);
    let log = Log::new(None, false);
    let request = SwapRequest {
        recovery_ids: None,
        amount_sat: 1_000_000,
        xmr_address: XMR_ADDRESS.into(),
        fee_estimate_per_kvb: None,
        price_limit: None,
        reviewed: None,
        request_timeout: None,
        test_keys: None,
    };
    let (record, _identity, mut position) =
        begin(&mut env, &wallet, &rig.data_dir, &dir, &log, &request)
            .await
            .expect("setup against the stub");
    // FSM-9, FSM-19: record and first state are durable before anything else.
    assert_eq!(state_name(&position.state), "LockSigned");
    assert_eq!(dir.state_count().expect("readable"), 1);
    assert!(dir.read_record().is_ok());
    assert!(
        rig.chain
            .lock()
            .expect("not poisoned")
            .broadcasts
            .is_empty(),
        "nothing is broadcast by setup"
    );

    let observed = || {
        Event::Observed(Observation {
            now_secs: now_secs(),
            ..Observation::default()
        })
    };

    // A failing write: no effect of the unwritten state is performed.
    let order = Order::default();
    let mut failing = RecordingJournal {
        order: order.clone(),
        inner: None,
    };
    let mut before = position.clone();
    let outcome = advance(
        &record,
        &TakerPolicy::default(),
        &mut failing,
        &mut RecordingActions(order.clone()),
        &mut before,
        observed(),
    )
    .await;
    assert!(outcome.is_err());
    assert_eq!(*order.0.lock().expect("not poisoned"), ["write failed"]);
    assert_eq!(state_name(&before.state), "LockSigned");
    assert_eq!(dir.state_count().expect("readable"), 1);

    // A working journal: every effect comes after the write of its state,
    // and the event the effect produced is written before anything follows.
    let order = Order::default();
    let mut journal = RecordingJournal {
        order: order.clone(),
        inner: Some(dir.clone()),
    };
    advance(
        &record,
        &TakerPolicy::default(),
        &mut journal,
        &mut RecordingActions(order.clone()),
        &mut position,
        observed(),
    )
    .await
    .expect("writes succeed");
    assert_eq!(
        *order.0.lock().expect("not poisoned"),
        [
            "written LockSigned",
            "effect BroadcastLock",
            "written BtcLocked"
        ]
    );
    // The broadcast marker and the new state are in the log, in that order.
    assert_eq!(dir.state_count().expect("readable"), 3);
    let (state, _) = dir.last_state(&record).expect("decodes").expect("present");
    assert_eq!(state_name(&state), "BtcLocked");
}

// ---------------------------------------------------------------------------
// Maker-side transactions, built the way a maker would
// ---------------------------------------------------------------------------

/// A transaction only the maker can publish: its own signature plus the
/// taker's, which the taker handed over in Message4 (SET-56).
fn maker_transaction(
    rig: &Rig,
    kind: TxKind,
    maker: &MakerKeys,
) -> eigenswap_core::bitcoin::tx::Transaction {
    let record = SwapDir::in_data_dir(&rig.data_dir)
        .read_record()
        .expect("a stored swap");
    let frames = rig.stub.log().setup_frames;
    let Envelope::Ok(message4) = decode_message4(&frames[3]).expect("Message4 decodes") else {
        panic!("the stub logged an error in place of Message4");
    };
    let taker_signature = match kind {
        TxKind::Cancel => message4.tx_cancel_sig,
        TxKind::Punish => message4.tx_punish_sig,
        TxKind::EarlyRefund => message4.tx_early_refund_sig,
        TxKind::Withhold => message4.tx_withhold_sig.expect("sent with a deposit"),
        TxKind::Mercy => message4.tx_mercy_sig.expect("sent with a deposit"),
        other => panic!("{other:?} is not a maker transaction with a presigned taker signature"),
    };
    let graph = record.graph();
    graph
        .complete(
            kind,
            &taker_signature,
            &graph.sign(kind, &maker.bitcoin).expect("signs"),
        )
        .expect("a valid maker transaction")
}

fn publish(rig: &Rig, transaction: eigenswap_core::bitcoin::tx::Transaction) {
    rig.chain
        .lock()
        .expect("not poisoned")
        .accept(transaction)
        .expect("the fake chain accepts it");
}

const STOPPED_AT_LOCK: [&str; 10] = [
    "--amount-sat",
    "1000000",
    "--xmr-address",
    XMR_ADDRESS,
    "--stop-after",
    "btc-locked",
    "--wait-secs",
    "20",
    "--poll-secs",
    "1",
];
const ONCE: [&str; 4] = ["--wait-secs", "0", "--request-timeout-secs", "2"];

// ---------------------------------------------------------------------------
// Early refund, withhold and mercy: the maker's own transactions
// ---------------------------------------------------------------------------

#[tokio::test]
async fn an_early_refund_by_the_maker_ends_the_swap_with_the_coins_back() {
    // FSM-51 to FSM-53.
    let rig = Rig::new("early-refund", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let (code, out) = rig.cli("swap", &STOPPED_AT_LOCK).await;
    assert_eq!(
        (code, out["state"].as_str()),
        (5, Some("BtcLocked")),
        "{out}"
    );
    rig.mine(1);
    publish(
        &rig,
        maker_transaction(&rig, TxKind::EarlyRefund, common::maker_keys()),
    );

    // Seen in the mempool: a hint, not an end (FSM-110).
    let (code, out) = rig.cli("resume", &ONCE).await;
    assert_eq!(code, 5, "{out}");
    assert!(
        out["waiting_for"]
            .as_str()
            .expect("text")
            .contains("mine-btc 1"),
        "{out}"
    );
    assert_ne!(out["terminal"], true, "{out}");
    // RVW-6: provisional at one confirmation, the outcome at three.
    rig.mine(1);
    let (code, out) = rig.cli("resume", &ONCE).await;
    assert_eq!(
        (code, out["state"].as_str(), out["terminal"].as_bool()),
        (5, Some("EarlyRefundSeen"), Some(false)),
        "{out}"
    );
    rig.mine(2);
    let (code, out) = rig.cli("resume", &ONCE).await;
    assert_eq!(
        (code, out["state"].as_str(), out["terminal"].as_bool()),
        (0, Some("EarlyRefunded"), Some(true)),
        "{out}"
    );
    // Only the lock was ever broadcast by the taker; the maker paid the refund's fee from the amount.
    let returned = out["refund"]["by_transaction"]["early_refund"]
        .as_u64()
        .expect("an amount");
    assert!(returned > 990_000 && returned < 1_000_000, "{out}");
    assert_eq!(out["refund"]["returned_to_wallet_sat"], returned, "{out}");
    assert!(out["broadcast_this_run"]["cancel"].is_null(), "{out}");
}

#[tokio::test]
async fn withhold_then_mercy_with_the_deposit_profile() {
    // FSM-47, FSM-49, FSM-50.
    let behavior = Behavior {
        deposit: 50_000,
        quote: common::QuoteBehavior::Body(quote_body("0.05")),
        ..Behavior::default()
    };
    let rig = Rig::new("withhold", behavior, REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let (code, out) = rig.cli("swap", &STOPPED_AT_LOCK).await;
    assert_eq!(
        (code, out["state"].as_str()),
        (5, Some("BtcLocked")),
        "{out}"
    );
    let resume = ["--cancel-refund", "--wait-secs", "0"];
    rig.mine(106);
    let (_, out) = rig.cli("resume", &resume).await;
    assert_eq!(out["state"], "CancelPublished", "{out}");
    rig.mine(1);
    let (_, out) = rig.cli("resume", &resume).await;
    assert_eq!(out["state"], "PartialRefundPublished", "{out}");
    rig.mine(1);
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(code, 5, "{out}");
    // One confirmation on the partial refund: four more blocks, not five.
    let waiting = out["waiting_for"].as_str().expect("text");
    assert!(
        waiting.contains("reclaim timelock") && waiting.contains("mine-btc 4"),
        "{waiting}"
    );

    // The maker withholds the deposit before the reclaim timelock expires.
    publish(
        &rig,
        maker_transaction(&rig, TxKind::Withhold, common::maker_keys()),
    );
    // RVW-6: a withhold with one confirmation can still drop out and
    // reopen the reclaim, so the pass is a wait, not yet "needs maker".
    rig.mine(1);
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(
        (code, out["state"].as_str(), out["outcome"].as_str()),
        (6, Some("Withheld"), Some("waiting")),
        "{out}"
    );
    rig.mine(2);
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(
        (code, out["state"].as_str(), out["outcome"].as_str()),
        (6, Some("Withheld"), Some("needs-maker")),
        "{out}"
    );
    assert!(
        out["waiting_for"].as_str().expect("text").contains("mercy"),
        "{out}"
    );
    // The reclaim was never broadcast: its input is gone.
    assert_eq!(
        rig.chain.lock().expect("not poisoned").broadcasts.len(),
        4,
        "lock, cancel, partial refund, withhold"
    );
    let partial = out["refund"]["by_transaction"]["partial_refund"]
        .as_u64()
        .expect("an amount");
    assert_eq!(out["refund"]["returned_to_wallet_sat"], partial, "{out}");
    assert!(
        out["refund"]["not_returned_sat"]
            .as_u64()
            .expect("an amount")
            > 49_000,
        "{out}"
    );

    // Later the maker shows mercy.
    publish(
        &rig,
        maker_transaction(&rig, TxKind::Mercy, common::maker_keys()),
    );
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(
        (code, out["state"].as_str()),
        (2, Some("MercySeen")),
        "{out}"
    );
    assert!(
        out["waiting_for"]
            .as_str()
            .expect("text")
            .contains("mine-btc 1"),
        "{out}"
    );
    // RVW-6: the mercy is the outcome at three confirmations.
    rig.mine(3);
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(
        (code, out["state"].as_str(), out["terminal"].as_bool()),
        (0, Some("MercyDone"), Some(true)),
        "{out}"
    );
    let mercy = out["refund"]["by_transaction"]["mercy"]
        .as_u64()
        .expect("an amount");
    assert!(mercy > 40_000, "{out}");
    assert_eq!(
        out["refund"]["returned_to_wallet_sat"],
        partial + mercy,
        "{out}"
    );
}

#[tokio::test]
async fn the_reclaim_goes_out_as_soon_as_its_timelock_allows() {
    // The live run sent the reclaim at eleven confirmations and asked for
    // five blocks twice. With six confirmations on the partial refund one
    // resume must broadcast it.
    let behavior = Behavior {
        deposit: 50_000,
        quote: common::QuoteBehavior::Body(quote_body("0.05")),
        ..Behavior::default()
    };
    let rig = Rig::new("reclaim-timing", behavior, REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    rig.cli("swap", &STOPPED_AT_LOCK).await;
    let resume = ["--cancel-refund", "--wait-secs", "0"];
    rig.mine(106);
    rig.cli("resume", &resume).await;
    rig.mine(1);
    let (_, out) = rig.cli("resume", &resume).await;
    assert_eq!(out["state"], "PartialRefundPublished", "{out}");
    rig.mine(6);
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(
        (code, out["state"].as_str()),
        (2, Some("ReclaimPublished")),
        "{out}"
    );
    assert_eq!(rig.chain.lock().expect("not poisoned").broadcasts.len(), 4);
    let waiting = out["waiting_for"].as_str().expect("text");
    assert!(
        waiting.contains("reclaim")
            && waiting.contains("in the mempool")
            && waiting.contains("mine-btc 1"),
        "{waiting}"
    );
    // RVW-6: the reclaim is the outcome at three confirmations.
    rig.mine(3);
    let (code, out) = rig.cli("resume", &resume).await;
    assert_eq!(
        (code, out["state"].as_str()),
        (0, Some("ReclaimDone")),
        "{out}"
    );
}

// ---------------------------------------------------------------------------
// Punished: cooperative redeem refusals (no Monero involved)
// ---------------------------------------------------------------------------

/// Runs a swap to the point where the maker has punished an absent taker.
fn punished(rig: &Rig, maker: &MakerKeys) {
    rig.mine(106);
    publish(rig, maker_transaction(rig, TxKind::Cancel, maker));
    // The punish timelock of 50 blocks on the cancel transaction.
    rig.mine(50);
    publish(rig, maker_transaction(rig, TxKind::Punish, maker));
    // RVW-6: deep enough to be the outcome, so a pass may end as "needs maker".
    rig.mine(3);
}

#[tokio::test]
async fn a_punished_swap_asks_once_per_resume_and_reports_the_makers_refusal() {
    for (behavior, expected) in [
        (
            Behavior {
                cooperative_redeem: Some(RejectReason::SwapInvalidState),
                ..Behavior::default()
            },
            "CooperativeRedeemRejected(SwapInvalidState)",
        ),
        (
            // FSM-77: a share that does not open the maker's public share.
            Behavior {
                wrong_share: Some([7; 32]),
                ..Behavior::default()
            },
            "CooperativeRedeemInvalid",
        ),
    ] {
        let rig = Rig::new("punished-refusal", behavior, REGTEST_GENESIS_HEADER).await;
        rig.init_and_fund(5_000_000).await;
        rig.cli("swap", &STOPPED_AT_LOCK).await;
        punished(&rig, common::maker_keys());

        // Without the maker nothing can be done, and nothing is asked.
        let (code, out) = rig
            .cli("resume", &["--cancel-refund", "--wait-secs", "0"])
            .await;
        assert_eq!(
            (code, out["state"].as_str(), out["outcome"].as_str()),
            (6, Some("Punished"), Some("needs-maker")),
            "{out}"
        );
        assert!(rig.stub.log().redeem_requests.is_empty());

        // One request per resume; the refusal is a notice, not a state change.
        for round in 1..=2 {
            let (code, out) = rig
                .cli(
                    "resume",
                    &[
                        "--wait-secs",
                        "30",
                        "--poll-secs",
                        "1",
                        "--request-timeout-secs",
                        "2",
                    ],
                )
                .await;
            assert_eq!(
                (code, out["state"].as_str(), out["outcome"].as_str()),
                (6, Some("Punished"), Some("needs-maker")),
                "{out}"
            );
            let notices = out["notices"].to_string();
            assert!(notices.contains(expected), "{notices}");
            assert!(
                out["waiting_for"]
                    .as_str()
                    .expect("text")
                    .contains("cooperative redeem"),
                "{out}"
            );
            assert_eq!(
                rig.stub.log().redeem_requests.len(),
                round,
                "one request per resume (FSM-14)"
            );
        }
        // The taker never broadcast cancel or refund here, and lost the coins: reported as such.
        assert_eq!(
            rig.chain.lock().expect("not poisoned").broadcasts.len(),
            3,
            "lock by the taker, cancel and punish by the maker"
        );
    }
}

// ---------------------------------------------------------------------------
// A maker that goes silent, and an Electrum server that lags
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_silent_maker_is_a_wait_and_leaves_nothing_behind() {
    let behavior = Behavior {
        quote: common::QuoteBehavior::Hang,
        ..Behavior::default()
    };
    let mut rig = Rig::new("silent", behavior, REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;

    let started = std::time::Instant::now();
    let (code, out) = rig.cli("quote", &["--request-timeout-secs", "1"]).await;
    assert_eq!(
        (code, out["outcome"].as_str()),
        (2, Some("waiting")),
        "{out}"
    );
    let error = out["error"].as_str().expect("text");
    // The message names the request and the deadline, and says nothing changed.
    assert!(
        error.contains("the quote request")
            && error.contains("within 1 s")
            && error.contains("Nothing changed"),
        "{error}"
    );
    assert!(started.elapsed() < Duration::from_secs(10));
    // The stream and the connection were closed from the taker's side.
    let connection = rig.stub.next_connection().await;
    for _ in 0..50 {
        if connection.closed_reason().is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        connection.closed_reason().is_some(),
        "the taker left the connection open"
    );

    // The same silence at the start of a swap: a wait, no swap stored,
    // nothing broadcast, and the next attempt starts clean.
    let mut swap = STOPPED_AT_LOCK.to_vec();
    swap.extend_from_slice(&["--request-timeout-secs", "1"]);
    let (code, out) = rig.cli("swap", &swap).await;
    assert_eq!(
        (code, out["outcome"].as_str()),
        (2, Some("waiting")),
        "{out}"
    );
    assert!(
        out["error"]
            .as_str()
            .expect("text")
            .contains("the quote request"),
        "{out}"
    );
    let (_, status) = rig.cli("status", &[]).await;
    assert_eq!(status["swap"], Value::Null, "{status}");
    assert!(rig
        .chain
        .lock()
        .expect("not poisoned")
        .broadcasts
        .is_empty());
}

#[tokio::test]
async fn a_lagging_electrum_server_is_waited_for_with_a_bound() {
    let rig = Rig::new("lag", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let tip = rig.chain.lock().expect("not poisoned").tip;
    // The server has not indexed the funding block yet: for the next few
    // calls it reports the old tip and no coins, as the live server did.
    rig.chain.lock().expect("not poisoned").stale_answers = 6;
    let (code, stale) = rig.cli("balance", &[]).await;
    assert_eq!(
        (
            code,
            stale["confirmed_sat"].as_u64(),
            stale["bitcoin_tip_height"].as_u64()
        ),
        (0, Some(0), Some(u64::from(tip - 1))),
        "{stale}"
    );

    // Told the height the block was mined at, the command waits for it.
    rig.chain.lock().expect("not poisoned").stale_answers = 4;
    let height = tip.to_string();
    let (code, out) = rig
        .cli(
            "balance",
            &["--expect-height", &height, "--tip-wait-secs", "10"],
        )
        .await;
    assert_eq!(
        (
            code,
            out["confirmed_sat"].as_u64(),
            out["bitcoin_tip_height"].as_u64()
        ),
        (0, Some(5_000_000), Some(u64::from(tip))),
        "{out}"
    );

    // A height that never comes: a bounded wait, then "waiting", not a wrong balance.
    let never = (tip + 3).to_string();
    let started = std::time::Instant::now();
    let (code, out) = rig
        .cli(
            "balance",
            &["--expect-height", &never, "--tip-wait-secs", "1"],
        )
        .await;
    assert_eq!(
        (code, out["outcome"].as_str()),
        (2, Some("waiting")),
        "{out}"
    );
    assert!(
        out["error"].as_str().expect("text").contains(&never),
        "{out}"
    );
    assert!(
        out["confirmed_sat"].is_null(),
        "no balance is reported from a stale view"
    );
    assert!(started.elapsed() < Duration::from_secs(8));
}

#[cfg(unix)]
#[tokio::test]
async fn everything_in_the_data_directory_is_for_the_owner_only() {
    // RVW-25: keys, swap state and logs, the directories that hold them,
    // and what is left behind by an archive.
    use std::os::unix::fs::PermissionsExt;
    let rig = Rig::new("modes", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let (code, out) = rig.cli("swap", &STOPPED_AT_LOCK).await;
    assert_eq!(code, 5, "{out}");
    rig.cli("status", &[]).await;
    let mut pending = vec![rig.data_dir.clone()];
    let mut seen = Vec::new();
    while let Some(path) = pending.pop() {
        let mode = std::fs::metadata(&path)
            .expect("exists")
            .permissions()
            .mode();
        assert_eq!(
            mode & 0o077,
            0,
            "{} has mode {:o}",
            path.display(),
            mode & 0o777
        );
        if path.is_dir() {
            for entry in std::fs::read_dir(&path).expect("readable") {
                pending.push(entry.expect("an entry").path());
            }
        } else {
            seen.push(
                path.file_name()
                    .expect("a name")
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    for name in [
        "wallet.key",
        "config.json",
        "harness.log",
        "record.bin",
        "state.log",
        "identity.key",
        "meta.json",
    ] {
        assert!(
            seen.iter().any(|file| file == name),
            "{name} was not checked: {seen:?}"
        );
    }
    // No temporary file is left behind.
    assert!(seen.iter().all(|file| !file.ends_with(".tmp")), "{seen:?}");
    // RVW-23: an unfinished swap is archived only on explicit request,
    // because nothing drives it afterwards.
    let (code, out) = rig.cli("archive", &[]).await;
    assert_eq!(code, 1, "{out}");
    assert!(!rig.data_dir.join("archive").exists(), "{out}");
    // The archive is private too.
    let (code, out) = rig.cli("archive", &["--unfinished"]).await;
    assert_eq!(code, 0, "{out}");
    let archive = rig.data_dir.join("archive");
    let mode = std::fs::metadata(&archive)
        .expect("exists")
        .permissions()
        .mode();
    assert_eq!(mode & 0o077, 0, "archive has mode {:o}", mode & 0o777);
}

#[tokio::test]
async fn a_destination_the_sweep_could_not_pay_is_refused_before_the_maker_is_asked() {
    let rig = Rig::new("destination", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    for address in [
        "nonsense",
        "bcrt1qmv8f3d3r5z8tzjjwas6njsqyqy653tk98w998x",
        &XMR_ADDRESS[..94],
    ] {
        let (code, out) = rig
            .cli(
                "swap",
                &["--amount-sat", "1000000", "--xmr-address", address],
            )
            .await;
        assert_eq!(code, 1, "{address}: {out}");
        assert!(
            out["error"]
                .as_str()
                .expect("text")
                .contains("--xmr-address"),
            "{out}"
        );
    }
    assert!(
        rig.stub.log().taker_peers.is_empty(),
        "the maker was never dialed"
    );
}

#[tokio::test]
async fn a_swap_that_cannot_be_read_is_never_archived_or_replaced() {
    // RVW-21: a record that does not decode is a hard stop that names the
    // cause, not a setup that never committed.
    let rig = Rig::new("unreadable", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let swap_dir = rig.data_dir.join("swap");
    std::fs::create_dir_all(&swap_dir).expect("creates");
    std::fs::write(swap_dir.join("record.bin"), b"not a record").expect("writes");
    for (command, extra) in [
        (
            "swap",
            vec!["--amount-sat", "1000000", "--xmr-address", XMR_ADDRESS],
        ),
        ("archive", vec![]),
        ("resume", vec![]),
    ] {
        let (code, out) = rig.cli(command, &extra).await;
        assert_eq!(code, 1, "{command}: {out}");
        assert!(
            out["error"].as_str().expect("text").contains("record.bin"),
            "{command}: {out}"
        );
        assert!(
            swap_dir.join("record.bin").exists(),
            "{command} left it in place"
        );
    }
    assert!(
        !rig.data_dir.join("archive").exists(),
        "nothing was archived"
    );
    assert!(
        rig.stub.log().taker_peers.is_empty(),
        "the maker was never dialed"
    );
}

#[tokio::test]
async fn a_data_directory_is_driven_by_one_process_at_a_time() {
    // RVW-22.
    let rig = Rig::new("locked", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let held = eigenswap_regtest::store::DataDirLock::acquire(&rig.data_dir).expect("free");
    let (code, out) = rig
        .cli(
            "swap",
            &["--amount-sat", "1000000", "--xmr-address", XMR_ADDRESS],
        )
        .await;
    // A busy directory is a wait, not a failure.
    assert_eq!(code, 2, "{out}");
    assert_eq!(out["outcome"], "waiting", "{out}");
    assert!(
        out["error"].as_str().expect("text").contains("in use"),
        "{out}"
    );
    assert!(
        rig.stub.log().taker_peers.is_empty(),
        "the maker was never dialed"
    );
    // Reading needs no lock.
    let (code, out) = rig.cli("balance", &[]).await;
    assert_eq!(code, 0, "{out}");
    drop(held);
}

/// Runs the cancel and full refund path in offline mode. With `crash`, the
/// first process is killed before its `crash`-th effect and a second one
/// resumes from disk. Returns the final state, the effects the first
/// process reached (all of them without a crash), and how many of the lock
/// and refund transactions were handed to the chain.
async fn cancel_path_with_crash(crash: Option<u32>) -> (String, u32, usize) {
    let name = format!("crash-{}", crash.unwrap_or(0));
    let rig = Rig::new(&name, Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let mut env = Environment::open(rig.endpoints).await.expect("regtest");
    let wallet = load_wallet(&rig.data_dir).expect("created");
    let dir = SwapDir::in_data_dir(&rig.data_dir);
    let log = Arc::new(Log::new(Some(&rig.data_dir), false));
    let request = SwapRequest {
        recovery_ids: None,
        amount_sat: 1_000_000,
        xmr_address: XMR_ADDRESS.into(),
        fee_estimate_per_kvb: None,
        price_limit: None,
        reviewed: None,
        request_timeout: None,
        test_keys: None,
    };
    let (record, identity, mut position) =
        begin(&mut env, &wallet, &rig.data_dir, &dir, &log, &request)
            .await
            .expect("setup against the stub");
    let mut live = Live::new(
        env,
        record.clone(),
        dir.clone(),
        Arc::clone(&log),
        identity,
        true,
    )
    .with_crash_before_effect(crash);
    let mut reached = None;
    for _ in 0..60 {
        // Keep the clean run and every interrupted run on the same sequence
        // of chain observations. A timed poll can issue a different number
        // of effects at a given height depending on host load.
        run_for(&mut live, &mut position, 0).await;
        if live.crashed() {
            // The process is gone; a new one starts from what is on disk.
            reached = Some(live.effects_reached());
            drop(live);
            let env = Environment::open(rig.endpoints).await.expect("regtest");
            let (record, identity, stored) =
                eigenswap_regtest::commands::load(&dir).expect("a stored swap");
            position = stored;
            live = Live::new(env, record, dir.clone(), Arc::clone(&log), identity, true);
            continue;
        }
        if position.state.is_terminal() {
            break;
        }
        let blocks = match state_name(&position.state).as_str() {
            "BtcLocked" | "WaitCancel" => record.profile().cancel_timelock,
            _ => 1,
        };
        rig.mine(blocks);
    }
    let lock = record.signed_lock().txid();
    let refund = record
        .graph()
        .template(TxKind::FullRefund)
        .expect("exists")
        .txid();
    let on_chain = rig
        .chain
        .lock()
        .expect("not poisoned")
        .broadcasts
        .iter()
        .filter(|txid| **txid == lock || **txid == refund)
        .count();
    let reached = reached.unwrap_or_else(|| live.effects_reached());
    (state_name(&position.state), reached, on_chain)
}

#[tokio::test]
async fn a_lying_electrum_server_cannot_stop_the_cancel_and_refund() {
    // RVW-4, RVW-5 against a live driver: the server claims the maker's
    // redeem is confirmed although the signature never left the device,
    // and later shows a redeem and the cancel both confirmed.
    let rig = Rig::new("liar", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let mut env = Environment::open(rig.endpoints).await.expect("regtest");
    let wallet = load_wallet(&rig.data_dir).expect("created");
    let dir = SwapDir::in_data_dir(&rig.data_dir);
    let log = Arc::new(Log::new(Some(&rig.data_dir), false));
    let request = SwapRequest {
        recovery_ids: None,
        amount_sat: 1_000_000,
        xmr_address: XMR_ADDRESS.into(),
        fee_estimate_per_kvb: None,
        price_limit: None,
        reviewed: None,
        request_timeout: None,
        test_keys: None,
    };
    let (record, identity, mut position) =
        begin(&mut env, &wallet, &rig.data_dir, &dir, &log, &request)
            .await
            .expect("setup against the stub");
    let mut live = Live::new(env, record.clone(), dir, log, identity, true);
    run_for(&mut live, &mut position, 200).await;
    rig.mine(1);
    let redeem = record
        .graph()
        .template(TxKind::Redeem)
        .expect("exists")
        .txid();
    // A redeem "confirmed" at the current tip, never broadcast by anyone.
    let tip = rig.chain.lock().expect("not poisoned").tip;
    rig.chain
        .lock()
        .expect("not poisoned")
        .lies
        .push((redeem, tip));
    rig.mine(record.profile().cancel_timelock);
    let mut states = Vec::new();
    for _ in 0..12 {
        run_for(&mut live, &mut position, 150).await;
        let name = state_name(&position.state);
        if states.last() != Some(&name) {
            states.push(name);
        }
        if matches!(position.state, State::Canceled) || position.state.is_terminal() {
            break;
        }
        rig.mine(1);
    }
    assert!(
        states.iter().any(|name| name == "CancelPublished"),
        "the claimed redeem did not stop the cancel: {states:?}"
    );
    let notices = live.report(&position)["notices"].to_string();
    assert!(notices.contains("RedeemClaimedWithoutRelease"), "{notices}");

    // Once cancel is confirmed, the same lie makes a view of no chain: the
    // lock output spent twice. Nothing is decided from it.
    let before = state_name(&position.state);
    run_for(&mut live, &mut position, 300).await;
    assert_eq!(state_name(&position.state), before);
    let notices = live.report(&position)["notices"].to_string();
    assert!(notices.contains("ObservationFaulty"), "{notices}");

    // The lie stops; the refund goes out and the swap closes.
    rig.chain.lock().expect("not poisoned").lies.clear();
    for _ in 0..12 {
        run_for(&mut live, &mut position, 150).await;
        if position.state.is_terminal() {
            break;
        }
        rig.mine(1);
    }
    assert_eq!(state_name(&position.state), "Refunded");
}

#[tokio::test]
async fn a_crash_between_any_write_and_its_effect_is_recovered() {
    // FSM-10, FSM-54, FSM-55: every state is written before its effects,
    // and every effect is safe to repeat. A process killed after any write
    // and before the effect leaves a swap that the next process completes.
    let (clean, total, _) = cancel_path_with_crash(None).await;
    assert_eq!(clean, "Refunded");
    assert!(total >= 4, "the path has effects to crash before: {total}");
    for n in 1..=total {
        let (state, reached, on_chain) = cancel_path_with_crash(Some(n)).await;
        assert_eq!(reached, n, "the first process stopped before effect {n}");
        assert_eq!(state, "Refunded", "after a crash before effect {n}");
        assert!(
            on_chain >= 2,
            "lock and refund were handed over after a crash before effect {n}"
        );
    }
}

#[tokio::test]
async fn an_unsupported_monero_network_is_refused_before_the_maker_is_asked() {
    // Section 07 item 5, XMR-116: found before anything is locked.
    let rig = Rig::new("hardfork", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    for (version, untrusted) in [(17, false), (15, false), (16, true)] {
        {
            let mut monero = rig.monero.lock().expect("not poisoned");
            monero.hardfork_version = version;
            monero.untrusted = untrusted;
        }
        let (code, out) = rig
            .cli(
                "swap",
                &["--amount-sat", "1000000", "--xmr-address", XMR_ADDRESS],
            )
            .await;
        assert_eq!(code, 1, "version {version}: {out}");
        let error = out["error"].as_str().expect("text");
        assert!(error.contains("XMR-11"), "version {version}: {out}");
    }
    assert!(
        rig.stub.log().taker_peers.is_empty(),
        "the maker was never dialed"
    );
    assert!(
        !rig.data_dir.join("swap-ids.log").exists(),
        "no identifier was reserved"
    );
}

// ---------------------------------------------------------------------------
// The happy path and the punish path with the keys of the captured swap
// ---------------------------------------------------------------------------

fn vectors(path: &str) -> Value {
    let full = format!(
        "{}/../eigenswap-core/tests/vectors/happy_path/{path}",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_slice(&std::fs::read(&full).unwrap_or_else(|error| panic!("{full}: {error}")))
        .expect("json")
}

fn secrets(kind: &str) -> Value {
    vectors("crypto/setup_secrets_and_fees.json")
        .as_array()
        .expect("a list")
        .iter()
        .find(|entry| entry["kind"] == kind)
        .expect("present")
        .clone()
}

fn secret<const N: usize>(entry: &Value, key: &str) -> [u8; N] {
    hex::decode_array(entry[key].as_str().expect("text")).expect("hex of the right length")
}

/// The reference maker's keys of the captured swap, with a proof made here.
fn captured_maker_keys() -> &'static MakerKeys {
    static KEYS: OnceLock<MakerKeys> = OnceLock::new();
    KEYS.get_or_init(|| {
        let maker = secrets("maker_secrets");
        let spend_share = CrossCurveSecret::from_le_bytes(secret(&maker, "s_a_le")).expect("valid");
        MakerKeys {
            bitcoin: BitcoinSecretKey::from_be_bytes(secret(&maker, "a")).expect("valid"),
            view_share: MoneroViewKey::from_canonical_bytes(secret(&maker, "v_a")).expect("valid"),
            proof: dleq::prove(&spend_share, &mut ChaCha20Rng::from_seed([0x44; 32])),
            spend_share,
        }
    })
}

/// A destination wallet the test holds the keys of, so that it can look
/// for the sweep's output the way the recipient would.
struct Destination {
    address: String,
    spend_public: [u8; 32],
    view_private: [u8; 32],
}

fn destination() -> Destination {
    use curve25519_dalek::{edwards::EdwardsPoint, scalar::Scalar};
    let spend = Scalar::from_bytes_mod_order([0x51; 32]);
    let view = Scalar::from_bytes_mod_order([0x52; 32]);
    let (spend_point, view_point) = (
        EdwardsPoint::mul_base(&spend),
        EdwardsPoint::mul_base(&view),
    );
    let address = MoneroAddress::new(
        Network::Mainnet,
        AddressType::Legacy,
        Point::from(spend_point),
        Point::from(view_point),
    );
    Destination {
        address: address.to_string(),
        spend_public: spend_point.compress().to_bytes(),
        view_private: view.to_bytes(),
    }
}

/// A rig whose maker and taker hold the keys of the captured swap.
struct Captured {
    rig: Rig,
    swap_id: SwapId,
    request: SwapRequest,
    monero_txid: String,
    destination: Destination,
}

async fn captured(name: &str, change: impl FnOnce(&mut Behavior)) -> Captured {
    let lock = &vectors("monero/transactions.json")["lock"][0];
    let monero_txid = lock["txid"].as_str().expect("text").to_owned();
    let mut behavior = Behavior {
        keys: captured_maker_keys,
        lock_txid: hex::decode_array(&monero_txid).expect("a hash"),
        ..Behavior::default()
    };
    change(&mut behavior);
    let rig = Rig::new(name, behavior, REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let taker = secrets("taker_secrets");
    let swap_id = SwapId::from_bytes(
        hex::decode_array(&taker["swap_id"].as_str().expect("text").replace('-', ""))
            .expect("a uuid"),
    );
    let destination = destination();
    let request = SwapRequest {
        recovery_ids: None,
        amount_sat: 1_000_000,
        xmr_address: destination.address.clone(),
        fee_estimate_per_kvb: None,
        price_limit: None,
        reviewed: None,
        request_timeout: Some(Duration::from_secs(2)),
        test_keys: Some(TestKeys {
            swap_id,
            bitcoin: BitcoinSecretKey::from_be_bytes(secret(&taker, "b")).expect("valid"),
            spend_share: CrossCurveSecret::from_le_bytes(secret(&taker, "s_b_le")).expect("valid"),
            view_share: MoneroViewKey::from_canonical_bytes(secret(&taker, "v_b")).expect("valid"),
        }),
    };
    Captured {
        rig,
        swap_id,
        request,
        monero_txid,
        destination,
    }
}

impl Captured {
    /// The maker locks its Monero: the real transaction of the capture
    /// appears in block 137 of the fake daemon, with the global output
    /// indices the capture recorded.
    fn maker_locks_monero(&self, height: u64) {
        let lock = &vectors("monero/transactions.json")["lock"][0];
        let raw = lock["node_view"]["as_hex"]
            .as_str()
            .expect("text")
            .to_owned();
        let indices: Vec<u64> =
            serde_json::from_value(lock["node_view"]["output_indices"].clone()).expect("a list");
        let mut reader = hex::decode(&raw).expect("hex");
        let transaction =
            MoneroTransaction::<NotPruned>::read(&mut reader.as_slice()).expect("decodes");
        reader.clear();
        let MoneroTransaction::V2 {
            prefix,
            proofs: Some(proofs),
        } = &transaction
        else {
            panic!("the captured lock is a RingCT transaction");
        };
        let mut monero = self.rig.monero.lock().expect("not poisoned");
        for (position, index) in indices.iter().enumerate() {
            monero.outs.insert(
                *index,
                (
                    hex::encode(&prefix.outputs[position].key.to_bytes()),
                    hex::encode(&proofs.base.commitments[position].to_bytes()),
                ),
            );
        }
        monero
            .output_indices
            .insert(self.monero_txid.clone(), indices);
        monero
            .transactions
            .insert(self.monero_txid.clone(), (raw, 137));
        monero.height = height;
    }

    async fn start(&self) -> (Live, Position, eigenswap_core::machine::SwapRecord) {
        let mut env = Environment::open(self.rig.endpoints)
            .await
            .expect("regtest");
        let wallet = load_wallet(&self.rig.data_dir).expect("created");
        let dir = SwapDir::in_data_dir(&self.rig.data_dir);
        let log = Arc::new(Log::new(Some(&self.rig.data_dir), false));
        let (record, identity, position) = begin(
            &mut env,
            &wallet,
            &self.rig.data_dir,
            &dir,
            &log,
            &self.request,
        )
        .await
        .expect("setup against the stub");
        let live = Live::new(env, record.clone(), dir, log, identity, false)
            .with_request_timeout(Some(Duration::from_secs(2)));
        (live, position, record)
    }

    /// A new `Live` for the stored swap, as after a restart.
    async fn restart(&self) -> (Live, Position) {
        let env = Environment::open(self.rig.endpoints)
            .await
            .expect("regtest");
        let dir = SwapDir::in_data_dir(&self.rig.data_dir);
        let (record, identity, position) =
            eigenswap_regtest::commands::load(&dir).expect("a stored swap");
        let log = Arc::new(Log::new(Some(&self.rig.data_dir), false));
        (
            Live::new(env, record, dir, log, identity, false)
                .with_request_timeout(Some(Duration::from_secs(2))),
            position,
        )
    }
}

// Child of the following test. Exit skips destructors, including the data
// directory lock, after the real driver's pre-effect crash hook has fired.
#[tokio::test]
#[ignore = "launched by encrypted_funding_checkpoint_survives_process_exit"]
async fn exit_before_lock_broadcast() {
    let path =
        PathBuf::from(std::env::var_os("SMIRK_REGTEST_CRASH_DIR").expect("fixture directory"));
    let _lock = eigenswap_regtest::store::DataDirLock::acquire(&path).unwrap();
    let config = eigenswap_regtest::store::read_json(&path.join("config.json")).unwrap();
    let local = |name| {
        Loopback::parse(
            "test endpoint",
            config.get(name).and_then(Value::as_str).unwrap(),
        )
        .unwrap()
    };
    let endpoints = Endpoints {
        electrum: local("electrum"),
        monerod: local("monerod"),
        maker: eigenswap_regtest::guard::MakerRoute::Local(local("maker")),
        maker_peer: config["maker_peer_id"].as_str().unwrap().parse().unwrap(),
    };
    let env = Environment::open(endpoints).await.unwrap();
    let dir = SwapDir::in_data_dir(&path);
    let (record, identity, mut position) = eigenswap_regtest::commands::load(&dir).unwrap();
    let mut live = Live::new(
        env,
        record,
        dir,
        Arc::new(Log::new(Some(&path), false)),
        identity,
        true,
    )
    .with_crash_before_effect(Some(1));
    run_for(&mut live, &mut position, 0).await;
    assert!(
        live.crashed()
            && matches!(
                position.state,
                State::LockSigned {
                    broadcast_started: true
                }
            )
    );
    std::process::exit(73);
}

#[tokio::test]
async fn encrypted_funding_checkpoint_survives_process_exit() {
    for conflict in [false, true] {
        let capture = captured(
            if conflict {
                "checkpoint-conflict"
            } else {
                "checkpoint-replay"
            },
            |_| {},
        )
        .await;
        let (live, _, record) = capture.start().await;
        drop(live);
        let path = capture.rig.data_dir.clone();
        let child = tokio::task::spawn_blocking(move || {
            std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "exit_before_lock_broadcast", "--ignored"])
                .env("SMIRK_REGTEST_CRASH_DIR", path)
                .status()
                .unwrap()
        })
        .await
        .unwrap();
        assert_eq!(child.code(), Some(73));
        let dir = SwapDir::in_data_dir(&capture.rig.data_dir);
        assert_eq!(dir.state_count().unwrap(), 2);
        assert!(capture.rig.chain.lock().unwrap().submissions.is_empty());
        let (_, _, position) = eigenswap_regtest::commands::load(&dir).unwrap();
        assert!(matches!(
            position.state,
            State::LockSigned {
                broadcast_started: true
            }
        ));
        assert!(dir
            .append_state(&position.state, &position.progress)
            .is_err());

        // The active slot cannot be replaced by the valid prior slot, and
        // truncation must never turn into reconstruction from the plaintext.
        let active = dir.path("checkpoint-a.bin");
        let sealed = std::fs::read(&active).unwrap();
        let prior = std::fs::read(dir.path("checkpoint-b.bin")).unwrap();
        for invalid in [&prior[..], &sealed[..sealed.len() - 1]] {
            std::fs::write(&active, invalid).unwrap();
            let (code, _) = capture
                .rig
                .cli("resume", &["--cancel-refund", "--wait-secs", "0"])
                .await;
            assert_ne!(code, 0);
            assert!(eigenswap_regtest::commands::load(&dir).is_err());
            assert!(capture.rig.chain.lock().unwrap().submissions.is_empty());
        }
        std::fs::write(&active, &sealed).unwrap();
        let log = dir.path("state.log");
        let mut downgraded = zeroize::Zeroizing::new(std::fs::read(&log).unwrap());
        assert_eq!(downgraded[7], 3);
        downgraded[7] = 2;
        std::fs::write(&log, &*downgraded).unwrap();
        assert!(eigenswap_regtest::commands::load(&dir).is_err());
        downgraded[7] = 3;
        std::fs::write(&log, &*downgraded).unwrap();
        // A killed process can leave the other slot only partly prepared.
        // Restart still selects the complete committed slot.
        std::fs::write(dir.path("checkpoint-b.bin"), b"torn next slot").unwrap();
        assert!(eigenswap_regtest::commands::load(&dir).is_ok());
        let mut observed = record.signed_lock().clone();
        if conflict {
            // The fake node models spent outpoints. No real funds or keys
            // are used, and the fake deliberately does not check witnesses.
            observed.outputs[0].value -= 1;
        }
        capture.rig.chain.lock().unwrap().accept(observed).unwrap();
        for _ in 0..2 {
            let (mut live, mut position) = capture.restart().await;
            run_for(&mut live, &mut position, 0).await;
            if conflict {
                assert!(matches!(
                    position.state,
                    State::LockSigned {
                        broadcast_started: true
                    }
                ));
                assert!(live.report(&position)["observation_error"]
                    .as_str()
                    .unwrap()
                    .contains("missing or spent"));
                assert_eq!(std::fs::read(&active).unwrap(), sealed);
            } else {
                assert!(!matches!(position.state, State::LockSigned { .. }));
            }
            assert_eq!(capture.rig.chain.lock().unwrap().submissions.len(), 1);
        }
    }
}

async fn run_for(live: &mut Live, position: &mut Position, millis: u64) -> Outcome {
    let options = RunOptions {
        stop_after: None,
        wait: Duration::from_millis(millis),
        poll: Duration::from_millis(40),
    };
    run(live, &TakerPolicy::default(), position, &options)
        .await
        .expect("the journal works")
}

async fn run_until(live: &mut Live, position: &mut Position, state: &str, rounds: usize) {
    for _ in 0..rounds {
        if state_name(&position.state) == state {
            return;
        }
        run_for(live, position, 100).await;
    }
    assert_eq!(state_name(&position.state), state);
}

/// Checks a submitted sweep the way a recipient and an auditor would.
fn check_sweep(raw_hex: &str, destination: &Destination, summary: &Value) {
    let raw = hex::decode(raw_hex).expect("hex");
    let transaction =
        MoneroTransaction::<NotPruned>::read(&mut raw.as_slice()).expect("the sweep decodes");
    let MoneroTransaction::V2 {
        prefix,
        proofs: Some(proofs),
    } = &transaction
    else {
        panic!("the sweep is a RingCT transaction");
    };
    // XMR-83: one input with a ring of 16, two outputs, no unlock time.
    assert_eq!(proofs.rct_type(), RctType::ClsagBulletproofPlus);
    let [Input::ToKey {
        key_offsets,
        key_image,
        ..
    }] = prefix.inputs.as_slice()
    else {
        panic!("exactly one input");
    };
    assert_eq!(key_offsets.len(), 16);
    assert_eq!(prefix.outputs.len(), 2);
    assert_eq!(prefix.additional_timelock, Timelock::None);
    // The ring holds the real output, global index 158, among 15 others,
    // all distinct and all older than the unlock window.
    let mut index = 0u64;
    let ring: Vec<u64> = key_offsets
        .iter()
        .map(|offset| {
            index += offset;
            index
        })
        .collect();
    assert!(ring.contains(&158), "{ring:?}");
    assert!(ring.windows(2).all(|pair| pair[0] < pair[1]), "{ring:?}");
    // XMR-83: no extra data beyond the transaction keys and the dummy
    // payment identifier the wallet format expects.
    assert!(
        prefix.extra.len() < 100,
        "extra is {} bytes",
        prefix.extra.len()
    );
    // XMR-85: the fee in the transaction is the fee reported, and the
    // destination receives the input less that fee.
    assert_eq!(
        proofs.base.fee,
        summary["fee_piconero"].as_u64().expect("a fee")
    );
    assert_eq!(
        hex::encode(&key_image.to_bytes()),
        summary["key_image"].as_str().expect("text")
    );
    assert_eq!(
        hex::encode(&transaction.hash()),
        summary["txid"].as_str().expect("text")
    );
    let amount = summary["amount_piconero"].as_u64().expect("an amount");
    assert_eq!(amount + proofs.base.fee, 1_000_000_000_000);
    assert!(
        proofs.base.fee > 0 && proofs.base.fee < 100_000_000_000,
        "an implausible fee: {}",
        proofs.base.fee
    );
    // The recipient, scanning with its own view key, finds exactly that amount.
    let found = scan_transaction(
        &destination.spend_public,
        &destination.view_private,
        &raw,
        0,
        16,
    )
    .expect("scans");
    assert_eq!(found.len(), 1, "one output for the destination");
    assert_eq!(found[0].commitment().amount, amount);
}

/// Runs the swap until the maker's Monero lock is verified, while the stub
/// pushes its transfer proof on every connection the taker opens. Returns
/// the stub's side of those connections.
async fn until_xmr_seen(
    captured: &mut Captured,
    live: &mut Live,
    position: &mut Position,
) -> Vec<common::StubConnection> {
    let proof = TransferProofRequest {
        swap_id: captured.swap_id,
        tx_lock_proof: TransferProof {
            tx_hash: hex::decode_array(&captured.monero_txid).expect("a hash"),
            tx_key: [0x0a; 32],
        },
    };
    let pushed = Arc::new(Mutex::new(Vec::new()));
    let mut connections = Vec::new();
    // One run until the proof is verified; meanwhile the stub pushes the
    // proof on every connection the taker opens.
    let pusher = async {
        loop {
            let connection = captured.rig.stub.next_connection().await;
            connections.push(connection.clone());
            let (proof, pushed) = (proof.clone(), Arc::clone(&pushed));
            tokio::spawn(async move {
                if let Ok(answer) = connection.push_transfer_proof(&proof).await {
                    pushed.lock().expect("not poisoned").push(answer);
                }
            });
        }
    };
    let to_xmr_seen = RunOptions {
        stop_after: Some("xmr-seen".into()),
        wait: Duration::from_secs(10),
        poll: Duration::from_millis(40),
    };
    let policy = TakerPolicy::default();
    tokio::select! {
        outcome = run(live, &policy, position, &to_xmr_seen) => {
            assert_eq!(outcome.expect("the journal works"), Outcome::Stopped);
        }
        () = pusher => unreachable!(),
    }
    assert_eq!(state_name(&position.state), "XmrSeen");
    // FSM-65, FSM-66: acknowledged, and only after the state was stored.
    for _ in 0..50 {
        if !pushed.lock().expect("not poisoned").is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(pushed
        .lock()
        .expect("not poisoned")
        .iter()
        .any(|answer| answer == &[0x80]));

    connections
}

#[tokio::test]
async fn a_dead_monero_daemon_never_stops_the_cancel_and_the_refund() {
    // RVW-18: after the maker's Monero lock is known, the Monero daemon goes
    // away for good. Bitcoin is still observed, and the timelock actions go
    // ahead on the Bitcoin view alone.
    let mut captured = captured("monero-down", |behavior| {
        behavior.encsig = common::EncsigBehavior::Hang;
    })
    .await;
    let (mut live, mut position, record) = captured.start().await;
    run_for(&mut live, &mut position, 300).await;
    captured.rig.mine(1);
    captured.maker_locks_monero(138);
    until_xmr_seen(&mut captured, &mut live, &mut position).await;
    captured.rig.monero.lock().expect("not poisoned").down = true;

    captured.rig.mine(record.profile().cancel_timelock);
    let mut states = vec![state_name(&position.state)];
    for _ in 0..12 {
        run_for(&mut live, &mut position, 300).await;
        let name = state_name(&position.state);
        if states.last() != Some(&name) {
            states.push(name);
        }
        if position.state.is_terminal() {
            break;
        }
        captured.rig.mine(1);
    }
    assert!(
        position.state.is_terminal() && states.iter().any(|name| name == "CancelPublished"),
        "{states:?}"
    );
    assert!(
        !position.progress.signature_released,
        "nothing was released"
    );
    let text = std::fs::read_to_string(captured.rig.data_dir.join("harness.log")).expect("a log");
    assert!(
        text.contains("the Monero daemon could not be read"),
        "the log says the Monero daemon was not read"
    );

    // RVW-19: the only script ever asked about is the swap's shared one.
    let shared = eigenswap_regtest::electrum::script_hash(record.graph().shared().script_pubkey());
    let wallet_script = load_wallet(&captured.rig.data_dir)
        .expect("a wallet")
        .script()
        .to_vec();
    let wallet = eigenswap_regtest::electrum::script_hash(&wallet_script);
    let asked = captured
        .rig
        .chain
        .lock()
        .expect("not poisoned")
        .history_requests
        .clone();
    assert!(asked.contains(&shared));
    assert!(
        asked.iter().all(|hash| *hash == shared || *hash == wallet),
        "no script the maker chose: {asked:?}"
    );
}

#[tokio::test]
async fn a_fresh_resume_reaches_the_refund_while_the_monero_daemon_is_down() {
    // RVW-18: the daemon is already down when a new process starts, as after
    // a reboot. The guard must not stop `resume` on the Monero side: the
    // cancel and the refund go ahead on Bitcoin alone, and nothing is ever
    // sent to the daemon the guard could not check.
    let mut captured = captured("monero-down-at-start", |behavior| {
        behavior.encsig = common::EncsigBehavior::Hang;
    })
    .await;
    let (mut live, mut position, record) = captured.start().await;
    run_for(&mut live, &mut position, 300).await;
    captured.rig.mine(1);
    captured.maker_locks_monero(138);
    until_xmr_seen(&mut captured, &mut live, &mut position).await;
    drop(live);
    captured.rig.monero.lock().expect("not poisoned").down = true;

    // `status` reports instead of refusing, and says the daemon went unread.
    let (code, out) = captured.rig.cli("status", &[]).await;
    assert_ne!(code, 3, "status is not a guard refusal: {out}");
    assert!(out["swap"]["chain"]["monero_error"].is_string(), "{out}");

    captured.rig.mine(record.profile().cancel_timelock);
    let (states, out) = captured.rig.resume_to_completion(&[], 20).await;
    assert!(
        states.iter().any(|name| name == "CancelPublished") && out["terminal"] == true,
        "{states:?} {out}"
    );
    assert_eq!(out["signature_released"], false, "{out}");
}

#[tokio::test]
async fn delivery_keeps_the_connection_alive_and_trusts_no_untrusted_daemon() {
    let mut captured = captured("keepalive", |_| {}).await;
    let (live, mut position, _record) = captured.start().await;
    // Section 07 item 7: a quote at the keep-alive interval while the lock
    // waits for the maker. Shortened here from 45 s.
    let mut live = live.with_keepalive(Duration::from_millis(100));
    run_for(&mut live, &mut position, 300).await;
    captured.rig.mine(1);
    let before = captured.rig.stub.log().quote_requests.len();
    run_for(&mut live, &mut position, 1_000).await;
    assert_eq!(state_name(&position.state), "BtcLocked");
    assert!(
        captured.rig.stub.log().quote_requests.len() >= before + 2,
        "keep-alive quotes were sent"
    );

    captured.maker_locks_monero(138);
    until_xmr_seen(&mut captured, &mut live, &mut position).await;
    // XMR-75: the verified output key is kept for later checks.
    let keys = std::fs::read_to_string(
        captured
            .rig
            .data_dir
            .join("swap")
            .join("monero-output-keys.json"),
    )
    .expect("stored");
    assert!(keys.contains(&captured.monero_txid), "{keys}");

    // XMR-114: ten confirmations reported by a daemon that flags its answer
    // as untrusted release nothing.
    {
        let mut monero = captured.rig.monero.lock().expect("not poisoned");
        monero.untrusted = true;
        monero.height = 147;
    }
    run_for(&mut live, &mut position, 1_000).await;
    assert_eq!(state_name(&position.state), "XmrSeen");
    assert!(!position.progress.signature_released);
    captured.rig.monero.lock().expect("not poisoned").untrusted = false;
    run_until(&mut live, &mut position, "SigSent", 30).await;
}

#[tokio::test]
async fn a_maker_that_never_acknowledges_the_signature_changes_nothing() {
    // FSM-69 rule 3, FSM-71: the request is repeated; the state does not move.
    let mut captured = captured("silent-encsig", |behavior| {
        behavior.encsig = common::EncsigBehavior::Hang;
    })
    .await;
    let (mut live, mut position, _record) = captured.start().await;
    run_for(&mut live, &mut position, 300).await;
    captured.rig.mine(1);
    captured.maker_locks_monero(138);
    until_xmr_seen(&mut captured, &mut live, &mut position).await;
    captured.rig.monero.lock().expect("not poisoned").height = 150;
    let outcome = run_for(&mut live, &mut position, 5_000).await;
    assert_eq!(
        (outcome, state_name(&position.state).as_str()),
        (Outcome::Waiting, "SigReady")
    );
    // The signature left the device: a later refund waits for three confirmations (FSM-83).
    assert!(position.progress.signature_released);
    let requests = captured.rig.stub.log().encsig_requests;
    assert!(
        requests.len() >= 2,
        "the request was repeated: {}",
        requests.len()
    );
    assert!(
        requests.iter().all(|request| request == &requests[0]),
        "the same bytes on every attempt (FSM-72)"
    );
    let text = std::fs::read_to_string(captured.rig.data_dir.join("harness.log")).expect("a log");
    assert!(
        text.contains("the encrypted signature request was not acknowledged, will retry")
            && text.contains("did not finish within 2 s"),
        "the log names the request and its deadline"
    );
    // RVW-3: the Monero lock falls below the release depth (a reorganization
    // on the fake daemon). The machine stops asking, and the driver drops
    // the pending transmission instead of repeating it.
    captured.rig.monero.lock().expect("not poisoned").height = 140;
    run_for(&mut live, &mut position, 400).await;
    let before = captured.rig.stub.log().encsig_requests.len();
    assert_eq!(
        run_for(&mut live, &mut position, 4_500).await,
        Outcome::Waiting
    );
    assert_eq!(state_name(&position.state), "SigReady");
    assert_eq!(
        captured.rig.stub.log().encsig_requests.len(),
        before,
        "nothing may be sent while the Monero lock is too shallow"
    );
    captured.rig.monero.lock().expect("not poisoned").height = 150;
    run_for(&mut live, &mut position, 4_500).await;
    assert!(
        captured.rig.stub.log().encsig_requests.len() > before,
        "transmission resumes once the conditions hold again"
    );
    // What the operator is told names the maker, not a block.
    drop(live);
    let (code, out) = captured
        .rig
        .cli(
            "resume",
            &["--wait-secs", "0", "--request-timeout-secs", "1"],
        )
        .await;
    assert_eq!(
        (code, out["state"].as_str()),
        (5, Some("SigReady")),
        "{out}"
    );
    assert!(
        out["waiting_for"]
            .as_str()
            .expect("text")
            .contains("acknowledge the encrypted signature"),
        "{out}"
    );
}

#[tokio::test]
async fn the_happy_path_ends_with_the_sweep_confirmed() {
    let mut captured = captured("happy", |_| {}).await;
    let (mut live, mut position, record) = captured.start().await;

    // The desktop recovery producer consumes the real result of the local
    // Noise/setup handshake, before the first chain effect is driven.
    use eigenswap_core::checkpoint;
    let dir = SwapDir::in_data_dir(&captured.rig.data_dir);
    let (_, identity, _) = eigenswap_regtest::commands::load(&dir).unwrap();
    let (fingerprint, key) = checkpoint::wallet_key(&[0x38; 64], record.swap_id());
    let route = checkpoint::ExecutionContext {
        payout: captured.destination.address.clone(),
        transport_secret: identity.to_secret_bytes(),
    };
    let recovery =
        checkpoint::seal_funding(&fingerprint, &key, &record, &route, &mut rand_core::OsRng)
            .unwrap();
    let (prepared, saved_state, _) =
        checkpoint::open(&fingerprint, record.swap_id(), &key, &recovery.archive).unwrap();
    assert!(matches!(
        saved_state,
        State::LockSigned {
            broadcast_started: false
        }
    ));
    assert_eq!(
        prepared.signed_lock().serialize(),
        record.signed_lock().serialize()
    );
    let restored_route = checkpoint::open_context(
        &key,
        &recovery.archive,
        prepared.profile().monero,
        &recovery.context,
    )
    .unwrap();
    let session = eigenswap_net::identity::NetworkIdentity::from_stored_secret(
        restored_route.transport_secret.as_slice(),
    )
    .unwrap();
    assert_eq!(session.peer_id(), identity.peer_id());
    assert_eq!(restored_route.payout, captured.destination.address);

    drop(live);
    let env = Environment::open(captured.rig.endpoints).await.unwrap();
    let log = Arc::new(Log::new(Some(&captured.rig.data_dir), false));
    let (restored, initial) = Live::from_wallet_recovery(
        env,
        dir,
        log,
        &fingerprint,
        record.swap_id(),
        &key,
        &recovery,
        false,
    )
    .unwrap();
    live = restored.with_request_timeout(Some(Duration::from_secs(2)));
    assert_eq!(state_name(&initial.state), state_name(&position.state));
    position = initial;

    // (a) Lock broadcast, then one confirmation.
    assert_eq!(
        run_for(&mut live, &mut position, 300).await,
        Outcome::Waiting
    );
    assert_eq!(state_name(&position.state), "BtcLocked");
    // VEC-11: the lock's locktime is the height it was built at.
    assert_eq!(
        record.signed_lock().lock_time,
        captured.rig.chain.lock().expect("not poisoned").tip
    );
    captured.rig.mine(1);

    // (b) The maker locks Monero and sends its transfer proof on whichever
    // connection is alive.
    captured.maker_locks_monero(138);
    let mut connections = until_xmr_seen(&mut captured, &mut live, &mut position).await;

    // NET-32: the maker closes the connection after two idle minutes (here:
    // at once). That changes nothing; the driver dials again with the
    // identity of the setup.
    let before = live.connections();
    let closer = tokio::spawn({
        let mut stub_connections = Vec::new();
        std::mem::swap(&mut stub_connections, &mut connections);
        async move {
            tokio::time::sleep(Duration::from_millis(400)).await;
            stub_connections
        }
    });
    // One long run: it connects, the stub drops the connection under it,
    // and the same run dials again after the redial interval.
    let reconnect = async {
        let dropped = closer.await.expect("joins");
        loop {
            while let Ok(connection) = tokio::time::timeout(
                Duration::from_millis(5),
                captured.rig.stub.next_connection(),
            )
            .await
            {
                connection.close();
            }
            for connection in &dropped {
                connection.close();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::select! {
        outcome = run_for(&mut live, &mut position, 6_500) => assert_eq!(outcome, Outcome::Waiting),
        () = reconnect => unreachable!(),
    }
    assert!(
        live.connections() >= before + 2,
        "the driver did not reconnect within the run: {} connections before, {} after",
        before,
        live.connections()
    );
    assert_eq!(
        state_name(&position.state),
        "XmrSeen",
        "a closed connection is not a state change"
    );
    let peers = captured.rig.stub.log().taker_peers;
    assert!(
        peers.len() >= 3 && peers.iter().all(|peer| *peer == peers[0]),
        "one identity for the whole swap: {peers:?}"
    );

    // Ten confirmations: the encrypted signature goes out and is acknowledged.
    captured.rig.monero.lock().expect("not poisoned").height = 147;
    run_until(&mut live, &mut position, "SigSent", 30).await;
    let requests = captured.rig.stub.log().encsig_requests;
    let (sent_for, released) = decode_encrypted_signature_request(&requests[0]).expect("decodes");
    assert_eq!(sent_for, captured.swap_id);

    // The maker redeems with the decrypted signature.
    let maker = captured_maker_keys();
    let graph = record.graph();
    let redeem = graph
        .complete(
            TxKind::Redeem,
            &adaptor::decrypt(&maker.spend_share, &released),
            // The maker's own plain signature, made outside the taker's
            // library: the taker's signer refuses the redeem (RVW-1).
            &common::ecdsa_sign(
                &maker.bitcoin,
                graph.template(TxKind::Redeem).expect("exists").digest(),
            ),
        )
        .expect("a valid redeem");
    publish(&captured.rig, redeem);
    captured.rig.mine(1);

    // The taker extracts the maker's share, checks control of the output,
    // signs the sweep and stores it. The daemon refuses every submission
    // for now; nothing is signed again. It also fails the first ring
    // request after seeing it (RVW-11).
    {
        let mut monero = captured.rig.monero.lock().expect("not poisoned");
        monero.refuse_submissions = u32::MAX;
        monero.fail_outs = 1;
    }
    run_until(&mut live, &mut position, "SweepBuilt", 30).await;
    // RVW-11: the retried selection sent the same first request, the one
    // holding the real output, so the two cannot be intersected.
    {
        let monero = captured.rig.monero.lock().expect("not poisoned");
        let with_real: Vec<&Vec<u64>> = monero
            .requested_outs
            .iter()
            .filter(|indexes| indexes.contains(&158))
            .collect();
        assert!(
            with_real.len() >= 2,
            "the selection was retried: {with_real:?}"
        );
        assert!(
            with_real.iter().all(|indexes| *indexes == with_real[0]),
            "every request holding the real output is the same: {with_real:?}"
        );
    }
    let State::SweepBuilt { sweep: stored, .. } = position.state.clone() else {
        panic!("the signed sweep is in the stored state");
    };
    let dir = SwapDir::in_data_dir(&captured.rig.data_dir);
    assert_eq!(
        dir.last_state(&record)
            .expect("decodes")
            .map(|(state, _)| state_name(&state)),
        Some("SweepBuilt".into())
    );
    let control: Value =
        serde_json::from_slice(&std::fs::read(dir.path("control-proof.json")).expect("written"))
            .expect("json");
    assert_eq!(control["controls_lock_output"], true);
    let refused = {
        let mut monero = captured.rig.monero.lock().expect("not poisoned");
        assert!(!monero.submissions.is_empty());
        assert!(
            monero
                .submissions
                .iter()
                .all(|sent| *sent == hex::encode(&stored)),
            "the same signed bytes, never a second signature"
        );
        monero.refuse_submissions = 0;
        monero.submissions.len()
    };

    // A restart in between: the new process submits the stored bytes.
    drop(live);
    let (mut live, mut position) = captured.restart().await;
    run_until(&mut live, &mut position, "SweepPublished", 30).await;
    {
        let monero = captured.rig.monero.lock().expect("not poisoned");
        assert_eq!(monero.submissions.len(), refused + 1);
        assert_eq!(
            monero.submissions[0], monero.submissions[refused],
            "the same signed bytes, never a second signature"
        );
    }

    // XMR-88: the daemon forgets the transaction; it is submitted again.
    let txid = hex::encode(&eigenswap_regtest::sweep::transaction_hash(&stored).expect("decodes"));
    captured
        .rig
        .monero
        .lock()
        .expect("not poisoned")
        .transactions
        .remove(&txid);
    let mut live = live.with_sweep_resubmit(Duration::ZERO);
    for _ in 0..20 {
        run_for(&mut live, &mut position, 100).await;
        if captured
            .rig
            .monero
            .lock()
            .expect("not poisoned")
            .submissions
            .len()
            == refused + 2
        {
            break;
        }
    }
    {
        let monero = captured.rig.monero.lock().expect("not poisoned");
        assert_eq!(monero.submissions.len(), refused + 2);
        assert_eq!(monero.submissions[refused + 1], monero.submissions[0]);
        assert!(monero.transactions.contains_key(&txid));
    }
    assert_eq!(state_name(&position.state), "SweepPublished");

    // One Monero block: the sweep is in a block but not final (RVW-8). It
    // is observed, not submitted again, and the maker's share stays stored.
    captured.rig.monero.lock().expect("not poisoned").height += 1;
    for _ in 0..3 {
        assert_eq!(
            run_for(&mut live, &mut position, 100).await,
            Outcome::Waiting
        );
    }
    assert_eq!(state_name(&position.state), "SweepPublished");
    assert_eq!(
        captured
            .rig
            .monero
            .lock()
            .expect("not poisoned")
            .submissions
            .len(),
        refused + 2
    );
    assert!(matches!(
        dir.last_state(&record).expect("decodes"),
        Some((State::SweepPublished { .. }, _))
    ));

    // Reopen the durable published sweep one block short of finality.
    // Even with immediate resubmission enabled, only observe this mined payout.
    drop(live);
    captured.rig.monero.lock().expect("not poisoned").height += 8;
    let (live, mut position) = captured.restart().await;
    let mut live = live.with_sweep_resubmit(Duration::ZERO);
    assert_eq!(state_name(&position.state), "SweepPublished");
    assert_eq!(
        run_for(&mut live, &mut position, 300).await,
        Outcome::Waiting
    );
    assert_eq!(state_name(&position.state), "SweepPublished");
    {
        let node = captured.rig.monero.lock().expect("not poisoned");
        assert_eq!(node.submissions.len(), refused + 2);
        assert!(node.transactions.contains_key(&txid));
    }

    // Ten confirmations: the sweep is final and the swap is complete.
    captured.rig.monero.lock().expect("not poisoned").height += 1;
    let mut outcome = Outcome::Waiting;
    for _ in 0..20 {
        outcome = run_for(&mut live, &mut position, 100).await;
        if outcome == Outcome::Completed {
            break;
        }
    }
    assert_eq!(
        (outcome, state_name(&position.state).as_str()),
        (Outcome::Completed, "Redeemed")
    );
    let report = live.report(&position);
    assert_eq!(report["terminal"], true, "{report}");
    assert_eq!(report["sweep"]["status"], "confirmed", "{report}");
    assert_eq!(report["sweep"]["txid"], txid.as_str(), "{report}");
    assert_eq!(
        report["sweep"]["destination"],
        captured.destination.address.as_str(),
        "{report}"
    );
    check_sweep(
        &hex::encode(&stored),
        &captured.destination,
        &report["sweep"],
    );
    // The ring members were asked of the daemon together with the real one.
    assert!(captured
        .rig
        .monero
        .lock()
        .expect("not poisoned")
        .requested_outs
        .iter()
        .any(|indexes| indexes.contains(&158)));

    // What the operator sees afterwards: finished, with the stored results,
    // and no refund section on a swap that was never refunded.
    drop(live);
    let (code, out) = captured.rig.cli("status", &[]).await;
    assert_eq!(
        (
            code,
            out["swap"]["state"].as_str(),
            out["swap"]["terminal"].as_bool()
        ),
        (0, Some("Redeemed"), Some(true)),
        "{out}"
    );
    assert_eq!(
        out["swap"]["control_proof"]["controls_lock_output"], true,
        "{out}"
    );
    assert_eq!(out["swap"]["sweep"]["txid"], txid.as_str(), "{out}");
    assert_eq!(out["swap"]["refund"], Value::Null, "{out}");
    // Only the sweep is watched now: the lock's depth is unknown, not zero.
    assert_eq!(
        out["swap"]["chain"]["monero_lock_confirmations"],
        Value::Null,
        "{out}"
    );
    assert!(
        out["swap"]["chain"]["sweep_confirmations"]
            .as_u64()
            .is_some(),
        "{out}"
    );
    assert_eq!(out["swap"]["standing"], "done", "{out}");
    assert_eq!(out["swap"]["trade"]["stage"], "complete", "{out}");
    let (code, out) = captured.rig.cli("resume", &["--wait-secs", "0"]).await;
    assert_eq!(
        (code, out["outcome"].as_str(), out["refund"].is_null()),
        (0, Some("completed"), true),
        "{out}"
    );

    // No secret reached the log, and the transcript names every step.
    let text = std::fs::read_to_string(captured.rig.data_dir.join("harness.log")).expect("a log");
    let taker = secrets("taker_secrets");
    for name in ["b", "s_b_le", "v_b"] {
        assert!(
            !text.contains(taker[name].as_str().expect("text")),
            "{name} leaked into the log"
        );
    }
    for expected in [
        "effect: BroadcastLock",
        "effect: VerifyMoneroLock",
        "effect: SendEncryptedSignature",
        "effect: FetchRedeem",
        "effect: BuildSweep",
        "effect: PublishSweep",
        "the connection to the maker ended",
        "the Monero daemon did not take sweep",
        "sweep signed:",
        "chain: {",
    ] {
        assert!(text.contains(expected), "the log lacks {expected:?}");
    }
    // A finished swap makes room for the next one.
    let (code, out) = captured.rig.cli("archive", &[]).await;
    assert_eq!(
        (code, out["was_finished"].as_bool()),
        (0, Some(true)),
        "{out}"
    );
}

#[tokio::test]
async fn a_sweep_that_cannot_be_mined_is_rebuilt_on_the_same_ring() {
    // RVW-9: a signed sweep absent from the daemon for 30 blocks, with the
    // key image unspent, is given up and rebuilt from the stored share.
    // RVW-11: the rebuild reuses the stored ring; nothing is asked again.
    let mut captured = captured("rebuild", |_| {}).await;
    let (mut live, mut position, record) = captured.start().await;
    run_for(&mut live, &mut position, 300).await;
    captured.rig.mine(1);
    captured.maker_locks_monero(138);
    until_xmr_seen(&mut captured, &mut live, &mut position).await;
    captured.rig.monero.lock().expect("not poisoned").height = 147;
    run_until(&mut live, &mut position, "SigSent", 30).await;
    let requests = captured.rig.stub.log().encsig_requests;
    let (_, released) = decode_encrypted_signature_request(&requests[0]).expect("decodes");
    let maker = captured_maker_keys();
    let graph = record.graph();
    let redeem = graph
        .complete(
            TxKind::Redeem,
            &adaptor::decrypt(&maker.spend_share, &released),
            &common::ecdsa_sign(
                &maker.bitcoin,
                graph.template(TxKind::Redeem).expect("exists").digest(),
            ),
        )
        .expect("a valid redeem");
    publish(&captured.rig, redeem);
    captured.rig.mine(1);

    // The daemon never takes the sweep.
    captured
        .rig
        .monero
        .lock()
        .expect("not poisoned")
        .refuse_submissions = u32::MAX;
    run_until(&mut live, &mut position, "SweepBuilt", 30).await;
    let State::SweepBuilt { sweep: first, .. } = position.state.clone() else {
        panic!("a stored sweep");
    };
    let dir = SwapDir::in_data_dir(&captured.rig.data_dir);
    let ring = std::fs::read(dir.path(eigenswap_regtest::sweep::RING_FILE)).expect("stored");
    let asked = captured
        .rig
        .monero
        .lock()
        .expect("not poisoned")
        .requested_outs
        .len();

    // 29 blocks: not yet. The share and the lock reference stay (RVW-8).
    captured.rig.monero.lock().expect("not poisoned").height += 29;
    run_for(&mut live, &mut position, 300).await;
    assert_eq!(state_name(&position.state), "SweepBuilt");
    // 30 blocks: rebuilt.
    captured.rig.monero.lock().expect("not poisoned").height += 1;
    let mut rebuilt = None;
    for _ in 0..20 {
        run_for(&mut live, &mut position, 200).await;
        if let State::SweepBuilt { sweep, .. } = &position.state {
            if *sweep != first {
                rebuilt = Some(sweep.clone());
                break;
            }
        }
    }
    let rebuilt = rebuilt.unwrap_or_else(|| {
        let text =
            std::fs::read_to_string(captured.rig.data_dir.join("harness.log")).unwrap_or_default();
        let tail: Vec<_> = text.lines().rev().take(25).collect();
        panic!(
            "no second sweep; state {}: {:#?}",
            state_name(&position.state),
            tail
        )
    });
    assert!(live.report(&position)["notices"]
        .as_array()
        .expect("a list")
        .iter()
        .any(|notice| notice
            .as_str()
            .is_some_and(|text| text.contains("SweepReplaced"))));
    assert_eq!(
        std::fs::read(dir.path(eigenswap_regtest::sweep::RING_FILE)).expect("stored"),
        ring,
        "the ring file is unchanged"
    );
    assert_eq!(
        captured
            .rig
            .monero
            .lock()
            .expect("not poisoned")
            .requested_outs
            .len(),
        asked,
        "no ring member was asked for again"
    );
    // Same input, same ring: the same key image, so at most one of the two
    // sweeps can ever be mined.
    let key_image = |raw: &[u8]| {
        let transaction = MoneroTransaction::<NotPruned>::read(&mut &raw[..]).expect("decodes");
        match &transaction.prefix().inputs[0] {
            monero_wallet::transaction::Input::ToKey {
                key_image,
                key_offsets,
                ..
            } => (key_image.to_bytes(), key_offsets.clone()),
            other => panic!("not a key input: {other:?}"),
        }
    };
    assert_eq!(key_image(&first), key_image(&rebuilt));

    // Once the daemon takes it, the swap goes on as before.
    captured
        .rig
        .monero
        .lock()
        .expect("not poisoned")
        .refuse_submissions = 0;
    run_until(&mut live, &mut position, "SweepPublished", 30).await;
}

#[tokio::test]
async fn a_punished_taker_gets_the_share_from_the_maker_and_sweeps() {
    // FSM-48, FSM-74 to FSM-77, XMR-108.
    let mut captured = captured("punished-redeem", |_| {}).await;
    let (mut live, mut position, _record) = captured.start().await;
    run_for(&mut live, &mut position, 300).await;
    assert_eq!(state_name(&position.state), "BtcLocked");
    drop(live);
    captured.rig.mine(1);
    // The maker locked its Monero long ago; the taker never came back.
    captured.maker_locks_monero(160);
    punished(&captured.rig, captured_maker_keys());
    let _ = &mut captured;

    // One resume: punished is seen, the maker is asked and answers with its
    // share, the transaction it names is verified with the taker's own keys,
    // the sweep is signed, stored and submitted.
    let resume = [
        "--wait-secs",
        "4",
        "--poll-secs",
        "1",
        "--request-timeout-secs",
        "2",
    ];
    let (code, out) = captured.rig.cli("resume", &resume).await;
    assert_eq!(
        (code, out["state"].as_str()),
        (2, Some("SweepPublished")),
        "{out}"
    );
    assert!(
        out["waiting_for"]
            .as_str()
            .expect("text")
            .contains("mine-xmr 10"),
        "{out}"
    );
    assert_eq!(out["control_proof"]["controls_lock_output"], true, "{out}");
    assert_eq!(captured.rig.stub.log().redeem_requests.len(), 1);
    let submissions = captured
        .rig
        .monero
        .lock()
        .expect("not poisoned")
        .submissions
        .clone();
    assert_eq!(submissions.len(), 1);
    check_sweep(&submissions[0], &captured.destination, &out["sweep"]);

    // RVW-8: one block is not final; the share stays with the swap.
    captured.rig.monero.lock().expect("not poisoned").height += 1;
    let (code, out) = captured.rig.cli("resume", &resume).await;
    assert_eq!(
        (
            code,
            out["state"].as_str(),
            out["sweep"]["confirmations"].as_u64()
        ),
        (2, Some("SweepPublished"), Some(1)),
        "{out}"
    );
    assert!(
        out["waiting_for"]
            .as_str()
            .expect("text")
            .contains("mine-xmr 9"),
        "{out}"
    );
    captured.rig.monero.lock().expect("not poisoned").height += 9;
    let (code, out) = captured.rig.cli("resume", &resume).await;
    assert_eq!(
        (code, out["state"].as_str(), out["outcome"].as_str()),
        (0, Some("Redeemed"), Some("completed")),
        "{out}"
    );
    assert_eq!(out["sweep"]["status"], "confirmed", "{out}");
    // The Bitcoin is gone to the maker; the Monero arrived: no refund section.
    assert_eq!(out["refund"], Value::Null, "{out}");
    let text = std::fs::read_to_string(captured.rig.data_dir.join("harness.log")).expect("a log");
    assert!(
        text.contains("cooperative redeem answer") && text.contains("verified, output"),
        "the maker's claim was verified before the sweep"
    );
}

#[tokio::test]
async fn a_hostile_output_distribution_is_refused_before_ring_selection() {
    // RVW-12: data a daemon supplies for ring selection is checked before
    // use, at the RPC boundary, as well as inside the vendored selection.
    use monero_wallet::interface::ProvidesUnvalidatedDecoys;
    let rig = Rig::new("hostile", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    let env = Environment::open(rig.endpoints).await.expect("regtest");
    let honest = env
        .monerod
        .ringct_output_distribution(0..=100)
        .await
        .expect("the fake's own distribution");
    assert_eq!(honest.len(), 101);
    let mut falling = honest.clone();
    falling[50] = 0;
    for hostile in [vec![500u64; 101], falling] {
        rig.monero
            .lock()
            .expect("not poisoned")
            .distribution_override = Some(hostile);
        let refused = env.monerod.ringct_output_distribution(0..=100).await;
        assert!(refused.is_err(), "{refused:?}");
    }
}

#[tokio::test]
async fn the_sweep_fee_rate_and_destination_rules() {
    // XMR-85: priority 2 of four, or the single rate of an older daemon.
    assert!(fee_rate(&[1_200_000, 4_700_000, 19_000_000, 240_000_000], 10_000).is_ok());
    assert!(fee_rate(&[20_000], 10_000).is_ok());
    // Above ten million per weight unit: refused, not retried.
    assert!(matches!(
        fee_rate(&[1, 10_000_001], 10_000),
        Err(SweepError::Refused(_))
    ));
    assert!(matches!(
        fee_rate(&[10_000_001], 1),
        Err(SweepError::Refused(_))
    ));
    // A daemon without a fee: tried again later.
    assert!(matches!(fee_rate(&[], 1), Err(SweepError::Retry(_))));
    assert!(matches!(fee_rate(&[0, 0], 1), Err(SweepError::Retry(_))));
    // RVW-10: priority 2 is never below the daemon's minimum, priority 1;
    // estimates that fall with priority are not used.
    assert!(matches!(
        fee_rate(&[4_700_000, 1_200_000, 19_000_000, 240_000_000], 10_000),
        Err(SweepError::Retry(_))
    ));
    // RVW-10: the rounding unit is bounded, since the fee is rounded up to it.
    assert!(fee_rate(&[20_000, 80_000], MAX_QUANTIZATION_MASK).is_ok());
    assert!(matches!(
        fee_rate(&[20_000, 80_000], MAX_QUANTIZATION_MASK + 1),
        Err(SweepError::Refused(_))
    ));
    // RVW-10 (amended): a high total fee is a warning, never a refusal.
    assert!(
        fee_warning(7_082_900_000, 1_000_000_000_000).is_none(),
        "the test sweep"
    );
    assert!(fee_warning(SWEEP_FEE_WARNING, u64::MAX).is_none());
    assert!(fee_warning(SWEEP_FEE_WARNING + 1, u64::MAX).is_some());
    assert!(fee_warning(100, 10_000).is_none());
    assert!(fee_warning(101, 10_000).is_some());

    // XMR-84: standard addresses and subaddresses in mainnet format.
    assert!(parse_destination(XMR_ADDRESS).is_ok());
    assert!(parse_destination(&destination().address).is_ok());
    for bad in ["", "4AX9", "bcrt1qmv8f3d3r5z8tzjjwas6njsqyqy653tk98w998x"] {
        assert!(
            matches!(parse_destination(bad), Err(SweepError::Refused(_))),
            "{bad}"
        );
    }
}

#[tokio::test]
async fn desktop_onion_order_uses_its_selected_proxy_and_keeps_offline_recovery() {
    use eigenswap_regtest::commands::execute_desktop;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    const ONION: &str = "3xl2zfur4tpebogsrgn3l7l2illzkhwi3755jplmycmn4q77nxsrl6qd";
    let rig = Rig::new("desktop-onion", Behavior::default(), REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let maker_address = rig.endpoints.maker.address();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = Loopback::parse("test Tor", &listener.local_addr().unwrap().to_string()).unwrap();
    let (seen, mut connects) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let maker_address = maker_address.clone();
            let seen = seen.clone();
            tokio::spawn(async move {
                let mut greeting = [0; 3];
                stream.read_exact(&mut greeting).await.unwrap();
                assert_eq!(greeting, [5, 1, 2]);
                stream.write_all(&[5, 2]).await.unwrap();
                assert_eq!(stream.read_u8().await.unwrap(), 1);
                for _ in 0..2 {
                    let len = stream.read_u8().await.unwrap();
                    let mut ignored = vec![0; usize::from(len)];
                    stream.read_exact(&mut ignored).await.unwrap();
                }
                stream.write_all(&[1, 0]).await.unwrap();
                let mut request = [0; 4];
                if stream.read_exact(&mut request).await.is_err() {
                    return;
                } // readiness probe
                assert_eq!(request, [5, 1, 0, 3]);
                let mut host = vec![0; usize::from(stream.read_u8().await.unwrap())];
                stream.read_exact(&mut host).await.unwrap();
                assert_eq!(host, format!("{ONION}.onion").as_bytes());
                assert_eq!(stream.read_u16().await.unwrap(), 9939);
                let mut maker = tokio::net::TcpStream::connect(maker_address).await.unwrap();
                stream
                    .write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0])
                    .await
                    .unwrap();
                seen.send(()).unwrap();
                let _ = tokio::io::copy_bidirectional(&mut stream, &mut maker).await;
            });
        }
    });

    let args = |command: &str, extra: &[&str]| {
        let mut args = vec![
            command.into(),
            "--data-dir".into(),
            rig.data_dir.display().to_string(),
        ];
        args.extend(extra.iter().map(|s| (*s).to_string()));
        args
    };
    let onion = format!("/onion3/{ONION}:9939");
    let init = args("init", &["--maker", &onion]);
    assert_ne!(execute(&init).await.0, 0);
    let (code, out) = execute_desktop(&init, Some(proxy)).await;
    assert_eq!(code, 0, "{out}");
    let (code, out) = execute_desktop(&args("quote", &[]), None).await;
    assert_ne!(code, 0);
    assert!(out["error"]
        .as_str()
        .unwrap()
        .contains("Enable Desktop Tor"));
    let (code, out) = execute_desktop(
        &args(
            "swap",
            &[
                "--amount-sat",
                "1000000",
                "--xmr-address",
                XMR_ADDRESS,
                "--stop-after",
                "btc-locked",
                "--wait-secs",
                "20",
                "--poll-secs",
                "1",
            ],
        ),
        Some(proxy),
    )
    .await;
    assert_eq!(out["state"], "BtcLocked", "{code}: {out}");
    assert!(connects.try_recv().is_ok());
    let dir = SwapDir::in_data_dir(&rig.data_dir);
    let record = dir.read_record().unwrap();
    assert_eq!(record.maker().address(), onion);
    assert_eq!(rig.chain.lock().unwrap().broadcasts.len(), 1);
    let (code, out) = execute_desktop(
        &args("resume", &["--cancel-refund", "--wait-secs", "0"]),
        None,
    )
    .await;
    assert_eq!(code, 5, "{out}");
    assert!(out["waiting_for"].is_string());
}
