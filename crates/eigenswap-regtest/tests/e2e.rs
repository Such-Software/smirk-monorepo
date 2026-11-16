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
    wire::post_setup::{decode_encrypted_signature_request, TransferProof, TransferProofRequest},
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
                maker: Loopback::parse("maker", &maker.to_string()).expect("loopback"),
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
                2 => {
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
        (0, Some("stopped"), Some("BtcLocked")),
        "{out}"
    );
    let lock_txid = out["broadcast_this_run"]["lock"]["txid"]
        .as_str()
        .expect("the lock was broadcast")
        .to_owned();
    assert_eq!(rig.chain.lock().expect("not poisoned").broadcasts.len(), 1);
    assert_eq!(rig.stub.log().decisions.len(), 1);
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
    assert_eq!(code, 2, "{out}");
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
    assert_eq!(code, 2, "{out}");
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
        (2, 1),
        "{out}"
    );

    let (states, out) = rig.resume_to_completion(&["--cancel-refund"], 12).await;
    assert_eq!(
        states.last().map(String::as_str),
        Some("Refunded"),
        "{states:?}"
    );
    assert_eq!(out["outcome"], "completed", "{out}");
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
    assert!(
        out["wallet"]["confirmed_sat"].as_u64().expect("a balance") > 4_990_000,
        "{out}"
    );
    let (code, out) = rig.cli("resume", &["--wait-secs", "0"]).await;
    assert_eq!(
        (code, out["outcome"].as_str()),
        (0, Some("completed")),
        "{out}"
    );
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
        (0, Some("BtcLocked")),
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

    // With the taker's own estimate from another source, the same maker is accepted.
    let mut with_estimate = swap.to_vec();
    with_estimate.extend_from_slice(&["--fee-estimate-sat-per-kvb", "8000"]);
    let (code, out) = rig.cli("swap", &with_estimate).await;
    assert_eq!(
        (code, out["state"].as_str()),
        (0, Some("BtcLocked")),
        "{out}"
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
        amount_sat: 1_000_000,
        xmr_address: XMR_ADDRESS.into(),
        fee_estimate_per_kvb: None,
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
// The happy path with the keys of the captured swap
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

#[tokio::test]
async fn the_happy_path_recovers_the_makers_share_and_proves_control_of_the_captured_lock() {
    let behavior = Behavior {
        keys: captured_maker_keys,
        ..Behavior::default()
    };
    let mut rig = Rig::new("happy", behavior, REGTEST_GENESIS_HEADER).await;
    rig.init_and_fund(5_000_000).await;
    let taker = secrets("taker_secrets");
    let swap_id = SwapId::from_bytes(
        hex::decode_array(&taker["swap_id"].as_str().expect("text").replace('-', ""))
            .expect("a uuid"),
    );
    let request = SwapRequest {
        amount_sat: 1_000_000,
        xmr_address: XMR_ADDRESS.into(),
        fee_estimate_per_kvb: None,
        test_keys: Some(TestKeys {
            swap_id,
            bitcoin: BitcoinSecretKey::from_be_bytes(secret(&taker, "b")).expect("valid"),
            spend_share: CrossCurveSecret::from_le_bytes(secret(&taker, "s_b_le")).expect("valid"),
            view_share: MoneroViewKey::from_canonical_bytes(secret(&taker, "v_b")).expect("valid"),
        }),
    };
    let mut env = Environment::open(rig.endpoints).await.expect("regtest");
    let wallet = load_wallet(&rig.data_dir).expect("created");
    let dir = SwapDir::in_data_dir(&rig.data_dir);
    let log = Arc::new(Log::new(Some(&rig.data_dir), false));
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
        false,
    );

    // (a) Lock broadcast, then one confirmation.
    assert_eq!(
        run_for(&mut live, &mut position, 300).await,
        Outcome::Waiting
    );
    assert_eq!(state_name(&position.state), "BtcLocked");
    let lock_txid = record.signed_lock().txid();
    assert_eq!(
        rig.chain
            .lock()
            .expect("not poisoned")
            .confirmations(&lock_txid),
        Some(0)
    );
    rig.mine(1);

    // (b) The maker locks Monero: the real transaction of the capture, in
    // block 137 of the fake daemon, and sends its transfer proof.
    let lock = &vectors("monero/transactions.json")["lock"][0];
    let monero_txid = lock["txid"].as_str().expect("text").to_owned();
    {
        let mut monero = rig.monero.lock().expect("not poisoned");
        monero.transactions.insert(
            monero_txid.clone(),
            (
                lock["node_view"]["as_hex"]
                    .as_str()
                    .expect("text")
                    .to_owned(),
                137,
            ),
        );
        monero.height = 138;
    }
    let proof = TransferProofRequest {
        swap_id,
        tx_lock_proof: TransferProof {
            tx_hash: hex::decode_array(&monero_txid).expect("a hash"),
            tx_key: [0x0a; 32],
        },
    };
    // The harness reconnects with the identity of the setup; the stub pushes
    // the proof on whichever connection is alive.
    let pushed = Arc::new(Mutex::new(Vec::new()));
    let mut acknowledged = false;
    for _ in 0..40 {
        while let Ok(connection) =
            tokio::time::timeout(Duration::from_millis(5), rig.stub.next_connection()).await
        {
            let (proof, pushed) = (proof.clone(), Arc::clone(&pushed));
            tokio::spawn(async move {
                if let Ok(answer) = connection.push_transfer_proof(&proof).await {
                    pushed.lock().expect("not poisoned").push(answer);
                }
            });
        }
        run_for(&mut live, &mut position, 100).await;
        acknowledged = pushed
            .lock()
            .expect("not poisoned")
            .iter()
            .any(|answer| answer == &[0x80]);
        if acknowledged && state_name(&position.state) == "XmrSeen" {
            break;
        }
    }
    assert!(
        acknowledged,
        "the transfer proof was acknowledged after it was stored"
    );
    assert_eq!(state_name(&position.state), "XmrSeen");
    let verified = position
        .progress
        .verified_lock
        .expect("verified by the taker's own keys");
    assert_eq!(hex::encode(&verified.txid), monero_txid);
    assert_eq!(verified.amount, 1_000_000_000_000);

    // Ten confirmations, then the encrypted signature goes out and is acknowledged.
    rig.monero.lock().expect("not poisoned").height = 147;
    for _ in 0..20 {
        run_for(&mut live, &mut position, 100).await;
        if state_name(&position.state) == "SigSent" {
            break;
        }
    }
    assert_eq!(state_name(&position.state), "SigSent");
    assert!(position.progress.signature_released);
    let requests = rig.stub.log().encsig_requests;
    assert!(!requests.is_empty());
    let (sent_for, released) = decode_encrypted_signature_request(&requests[0]).expect("decodes");
    assert_eq!(sent_for, swap_id);

    // The maker redeems: it decrypts the taker's signature with its share
    // and publishes the redeem transaction.
    let maker = captured_maker_keys();
    let graph = record.graph();
    let redeem = graph
        .complete(
            TxKind::Redeem,
            &adaptor::decrypt(&maker.spend_share, &released),
            &graph.sign(TxKind::Redeem, &maker.bitcoin).expect("signs"),
        )
        .expect("a valid redeem");
    rig.chain
        .lock()
        .expect("not poisoned")
        .accept(redeem)
        .expect("spends the lock");
    rig.mine(1);

    // The taker sees it, extracts the maker's share and shows that the
    // joint key controls the Monero output.
    let mut outcome = Outcome::Waiting;
    for _ in 0..20 {
        outcome = run_for(&mut live, &mut position, 100).await;
        if outcome != Outcome::Waiting {
            break;
        }
    }
    assert_eq!(outcome, Outcome::ShareRecovered);
    assert_eq!(state_name(&position.state), "BtcRedeemed");
    assert!(live.control_proven());
    let report = live.report(&position);
    assert_eq!(
        report["control_proof"]["controls_lock_output"], true,
        "{report}"
    );
    assert_eq!(
        report["control_proof"]["monero_lock_txid"],
        monero_txid.as_str(),
        "{report}"
    );
    assert_eq!(
        report["control_proof"]["amount_piconero"], 1_000_000_000_000u64,
        "{report}"
    );
    let stored: Value =
        serde_json::from_slice(&std::fs::read(dir.path("control-proof.json")).expect("written"))
            .expect("json");
    assert_eq!(stored["controls_lock_output"], true);

    // No secret reached the log without --debug-secrets.
    let text = std::fs::read_to_string(rig.data_dir.join("harness.log")).expect("a log");
    for name in ["b", "s_b_le", "v_b"] {
        assert!(
            !text.contains(taker[name].as_str().expect("text")),
            "{name} leaked into the log"
        );
    }
    assert!(!text.contains(&hex::encode(&*wallet.secret_bytes())));
    // A later run starts from the stored state and ends the same way.
    drop(live);
    let (code, out) = rig
        .cli("resume", &["--wait-secs", "5", "--poll-secs", "1"])
        .await;
    assert_eq!(
        (code, out["outcome"].as_str(), out["state"].as_str()),
        (0, Some("share-recovered"), Some("BtcRedeemed")),
        "{out}"
    );

    // The transcript names what the machine saw and did.
    let text = std::fs::read_to_string(rig.data_dir.join("harness.log")).expect("a log");
    for expected in [
        "effect: BroadcastLock",
        "effect: VerifyMoneroLock",
        "effect: SendEncryptedSignature",
        "effect: FetchRedeem",
        "effect: BuildSweep",
        "chain: {",
    ] {
        assert!(text.contains(expected), "the log lacks {expected:?}");
    }
    // A swap resting in BtcRedeemed blocks a new one until it is archived.
    let swap = [
        "--amount-sat",
        "100000",
        "--xmr-address",
        XMR_ADDRESS,
        "--stop-after",
        "btc-locked",
        "--wait-secs",
        "5",
        "--poll-secs",
        "1",
    ];
    let (code, out) = rig.cli("swap", &swap).await;
    assert_eq!(code, 1, "{out}");
    let (code, out) = rig.cli("archive", &[]).await;
    assert_eq!(
        (code, out["state"].as_str(), out["was_finished"].as_bool()),
        (0, Some("BtcRedeemed"), Some(false)),
        "{out}"
    );
    let (code, out) = rig.cli("status", &[]).await;
    assert_eq!((code, &out["swap"]), (0, &Value::Null), "{out}");
}
