//! Effects and observations against the regtest environment, and the loop
//! that drives a stored swap.
//!
//! [`Live`] performs the machine's effects (broadcasts, verification,
//! delivery, the Monero sweep) and feeds the machine what it sees: the
//! chains, the maker's transfer proof, the results of its own requests.
//! Every event goes through [`advance`], so every state is durable before
//! its effects are performed.
//!
//! A silent or absent maker is never a state change. A request that times
//! out is logged with its name and tried again later; the swap's safety
//! rests on the chain, which is watched whether or not the maker answers.

use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
    time::Duration,
};

use eigenswap_core::{
    bitcoin::{
        graph::TxKind,
        tx::{Transaction, Txid},
    },
    machine::{
        outcome_is_provisional, wake_deadline, BitcoinView, Effect, Event, KeyImageEvidence,
        MinedHeights, MoneroLockRef, Observation, State, SwapRecord, SweepEvidence, TakerPolicy,
        TxStatus, WakeDeadline,
    },
    monero::{confirmations, LockEvidence, LockTransactionBytes, VerifiedLock},
    params::{
        MONERO_RELEASE_CONFIRMATIONS, MONERO_SPENDABLE_CONFIRMATIONS, OUTCOME_CONFIRMATIONS,
        SWEEP_FINAL_CONFIRMATIONS,
    },
    persist::encode_state,
    wire::post_setup::encode_encrypted_signature_request,
};
use eigenswap_net::{
    client::{peer_identity, MakerClient},
    connection::{PendingTransferProof, TransferProofs},
    identity::NetworkIdentity,
};
use serde_json::{json, Value};
use tokio::time::Instant;

use crate::{
    driver::{advance, kebab, state_name, Actions, Position},
    guard::Environment,
    hex,
    log::{now_secs, Log},
    store::{read_json, write_json, CheckpointJournal, StoreError, SwapDir},
    sweep::{self, SweepError},
};

/// FSM-73: how often the encrypted signature is sent again while the
/// maker's redeem is not seen.
const ENCSIG_REPEAT: Duration = Duration::from_secs(60);
/// FSM-76: how long one cooperative redeem pass keeps trying.
const REDEEM_PASS: Duration = Duration::from_secs(60);
/// XMR-88: how often a published sweep the daemon forgot is submitted again.
const SWEEP_RESUBMIT: Duration = Duration::from_secs(60);
/// NET-33, NET-34: the shortest time between two dials.
const REDIAL: Duration = Duration::from_secs(5);
/// Section 07 item 7: a quote at most this often keeps the connection the
/// transfer proof arrives on alive; the maker closes one idle for 120 s.
const KEEPALIVE: Duration = Duration::from_secs(45);
/// How often the same kind of effect is named in the log.
const EFFECT_LOG_INTERVAL: Duration = Duration::from_secs(60);
/// How long a keep-alive quote may hold up a poll.
const KEEPALIVE_TIMEOUT: Duration = Duration::from_secs(10);
/// The file in the swap directory with every Monero output key verified
/// for the lock address, by transaction (XMR-75).
const OUTPUT_KEYS_FILE: &str = "monero-output-keys.json";

/// What the chains looked like at the last poll, for output.
#[derive(Clone, Debug, Default)]
pub struct Snapshot {
    /// Bitcoin tip height.
    pub bitcoin_tip: u32,
    /// Status of each transaction of the graph that has been seen.
    pub transactions: BTreeMap<&'static str, (Txid, TxStatus)>,
    /// Number of Monero blocks.
    pub monero_height: u64,
    /// Confirmations of the Monero lock.
    pub monero_lock_confirmations: u64,
    /// Confirmations of the Monero sweep.
    pub sweep_confirmations: u64,
    /// Which Monero transaction this observation asked about, so that a
    /// figure that was not looked at is reported as unknown, not as zero.
    pub monero_tracked: Option<&'static str>,
    /// Why the Monero daemon could not be read in this observation; the
    /// Monero figures above are then zero, which is no evidence (RVW-18).
    pub monero_error: Option<String>,
}

fn status_text(status: TxStatus) -> String {
    match status {
        TxStatus::Unseen => "unseen".into(),
        TxStatus::InMempool => "in mempool".into(),
        TxStatus::Confirmed(count) => format!("{count} confirmations"),
    }
}

impl Snapshot {
    /// The status of a transaction of the graph by its name.
    #[must_use]
    pub fn status(&self, name: &str) -> TxStatus {
        self.transactions
            .get(name)
            .map_or(TxStatus::Unseen, |(_, status)| *status)
    }

    fn json(&self) -> Value {
        json!({
            "bitcoin_tip_height": self.bitcoin_tip,
            "transactions": self.transactions.iter().map(|(name, (txid, status))| {
                ((*name).to_owned(), json!({"txid": txid.to_string(), "status": status_text(*status)}))
            }).collect::<serde_json::Map<_, _>>(),
            // Zero means the daemon was not asked in this observation.
            "monero_height": (self.monero_height > 0).then_some(self.monero_height),
            "monero_lock_confirmations": (self.monero_tracked == Some("lock")).then_some(self.monero_lock_confirmations),
            "sweep_confirmations": (self.monero_tracked == Some("sweep")).then_some(self.sweep_confirmations),
            "monero_error": self.monero_error,
        })
    }
}

const GRAPH: [(&str, TxKind); 9] = [
    ("redeem", TxKind::Redeem),
    ("cancel", TxKind::Cancel),
    ("early_refund", TxKind::EarlyRefund),
    ("punish", TxKind::Punish),
    ("full_refund", TxKind::FullRefund),
    ("partial_refund", TxKind::PartialRefund),
    ("reclaim", TxKind::Reclaim),
    ("withhold", TxKind::Withhold),
    ("mercy", TxKind::Mercy),
];

/// The Monero lock whose confirmations the machine needs: the candidate
/// while it is being verified and delivered against, and the lock to sweep
/// once the maker's share is known (XMR-73, XMR-81).
fn candidate(position: &Position) -> Option<[u8; 32]> {
    match &position.state {
        State::XmrCandidate { tx_hash }
        | State::XmrSeen { tx_hash }
        | State::XmrConfirmed { tx_hash }
        | State::SigReady { tx_hash, .. }
        | State::SigSent { tx_hash, .. } => Some(*tx_hash),
        State::BtcRedeemed { lock_tx, .. } => match lock_tx {
            Some(MoneroLockRef::VerifiedByTaker(lock)) => Some(lock.txid),
            Some(MoneroLockRef::ClaimedByMaker(hash)) => Some(*hash),
            None => position.progress.verified_lock.map(|lock| lock.txid),
        },
        _ => None,
    }
}

const fn needs_maker(state: &State) -> bool {
    matches!(
        state,
        State::BtcLocked
            | State::XmrCandidate { .. }
            | State::XmrSeen { .. }
            | State::XmrConfirmed { .. }
            | State::SigReady { .. }
            | State::SigSent { .. }
            | State::Punished
    )
}

/// Effects and observations against the regtest environment.
pub struct Live {
    env: Environment,
    record: SwapRecord,
    dir: SwapDir,
    log: Arc<Log>,
    identity: NetworkIdentity,
    offline: bool,
    destination: Result<String, String>,
    request_timeout: Option<Duration>,
    client: Option<MakerClient>,
    proofs: Option<TransferProofs>,
    pending_proof: Option<PendingTransferProof>,
    last_dial: Option<Instant>,
    connections: u32,
    pending_verify: Option<[u8; 32]>,
    pending_encsig: Option<Vec<u8>>,
    encsig_sent_at: Option<Instant>,
    pending_redeem: Option<(Vec<u8>, Instant)>,
    redeem_pass_over: bool,
    sweep_requested: Option<Option<MoneroLockRef>>,
    sweep_refused: Option<String>,
    pending_publish: Option<Vec<u8>>,
    last_submit: Option<Instant>,
    sweep_resubmit: Duration,
    notices: Vec<String>,
    broadcasts: BTreeMap<&'static str, Transaction>,
    broadcast_count: u32,
    sent_at: HashMap<Txid, u32>,
    /// RVW-20: the height at which the server last refused a transaction it
    /// does not have, so a refusal is not repeated on every poll.
    refused_at: HashMap<Txid, u32>,
    snapshot: Snapshot,
    /// The Bitcoin side of the last observation, for RVW-6.
    last_view: BitcoinView,
    last_chain_log: String,
    /// RVW-23: whether this run made an observation, and why the last
    /// attempt failed if it did.
    observed_this_run: bool,
    observation_error: Option<String>,
    /// RVW-9: the stored sweep, and the Monero height at which it was
    /// first found absent from the daemon, in this run. Keyed by the sweep,
    /// so that a rebuilt one starts counting afresh.
    sweep_absent_since: Option<([u8; 32], u64)>,
    /// Section 07 item 7: when the maker last had a request from this side.
    last_keepalive: Option<Instant>,
    keepalive: Duration,
    /// When each kind of effect was last logged.
    effects_logged: HashMap<String, Instant>,
    /// Test hook: behave as a process killed just before this effect.
    crash_before_effect: Option<u32>,
    effects_performed: u32,
    crashed: bool,
}

/// Seconds per block assumed when a block height is turned into a time:
/// Bitcoin's target. Regtest blocks come when they are mined.
const ASSUMED_BLOCK_SECS: u64 = 600;

/// RVW-23: what an exit means for the user's funds. Each has its own exit
/// code, so a script can tell them apart from success and from an ordinary
/// wait.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Standing {
    /// Finished, or stopped where asked. Exit 0.
    Done,
    /// Waiting, and nothing is lost by coming back later. Exit 2.
    Waiting,
    /// The sources could not be read in this run, so nothing about the
    /// swap is known now. Exit 4.
    SourcesUnreachable,
    /// Waiting while a timelock runs: funds are locked and the user must be
    /// back by `return_by`. Exit 5.
    FundsLocked,
    /// The swap was punished, or the deposit withheld: those funds are the
    /// maker's unless it cooperates. Exit 6.
    FundsLost,
}

impl Standing {
    /// The exit code.
    #[must_use]
    pub const fn exit_code(self) -> u8 {
        match self {
            Self::Done => 0,
            Self::Waiting => 2,
            Self::SourcesUnreachable => 4,
            Self::FundsLocked => 5,
            Self::FundsLost => 6,
        }
    }

    /// The name in the report.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Waiting => "waiting",
            Self::SourcesUnreachable => "sources-unreachable",
            Self::FundsLocked => "funds-locked",
            Self::FundsLost => "funds-lost",
        }
    }
}

impl Live {
    /// Restore a wallet-owned execution checkpoint against an existing native journal.
    /// Refuse a stale checkpoint before a peer dial or transaction submission.
    pub fn from_wallet_recovery(
        env: Environment,
        dir: SwapDir,
        log: Arc<Log>,
        wallet: &[u8; 32],
        id: &eigenswap_core::keys::SwapId,
        key: &[u8; 32],
        recovery: &eigenswap_core::checkpoint::FundingRecovery,
        offline: bool,
    ) -> Result<(Self, crate::driver::Position), String> {
        use eigenswap_core::{
            checkpoint,
            persist::{encode_record, encode_state},
        };
        let (record, state, progress) =
            checkpoint::open(wallet, id, key, &recovery.archive).map_err(|e| e.to_string())?;
        if record.profile().network != eigenswap_core::params::SwapNetwork::Regtest {
            return Err("This driver requires a private regtest checkpoint.".into());
        }
        let current_record = dir.read_record().map_err(|e| e.to_string())?;
        let (current_state, current_progress) = dir
            .last_state(&current_record)
            .map_err(|e| e.to_string())?
            .ok_or("The native journal has no state.")?;
        if encode_record(&current_record) != encode_record(&record)
            || encode_state(&current_state, &current_progress) != encode_state(&state, &progress)
        {
            return Err("The native journal differs from the wallet recovery checkpoint.".into());
        }
        crate::store::CheckpointJournal::open(&dir, &record, &state, &progress, false)
            .map_err(|e| e.to_string())?;
        let ctx = checkpoint::open_context(
            key,
            &recovery.archive,
            record.profile().monero,
            &recovery.context,
        )
        .map_err(|e| e.to_string())?;
        let identity = NetworkIdentity::from_stored_secret(ctx.transport_secret.as_slice())
            .map_err(|e| e.to_string())?;
        let mut live = Self::new(env, record, dir, log, identity, offline);
        live.destination = Ok(ctx.payout);
        Ok((live, crate::driver::Position { state, progress }))
    }

    /// Start with the active archive supplied by a wallet journal that checks its
    /// current revision before every effect. No plaintext swap record is needed.
    pub fn from_wallet_journal(
        env: Environment,
        dir: SwapDir,
        log: Arc<Log>,
        record: SwapRecord,
        context: eigenswap_core::checkpoint::ExecutionContext,
    ) -> Result<Self, String> {
        if record.profile().network != eigenswap_core::params::SwapNetwork::Regtest
            || env.endpoints.maker.address() != record.maker().address()
            || env.endpoints.maker_peer.to_bytes() != record.maker().peer().as_bytes()
        {
            return Err("The selected maker or chain differs from the saved wallet record.".into());
        }
        let identity = NetworkIdentity::from_stored_secret(context.transport_secret.as_slice())
            .map_err(|e| e.to_string())?;
        let mut live = Self::new(env, record, dir, log, identity, false);
        live.destination = Ok(context.payout);
        Ok(live)
    }

    /// A live backend for the swap stored in `dir`. `offline` means the
    /// maker is never dialed: only the chains are watched.
    #[must_use]
    pub fn new(
        env: Environment,
        record: SwapRecord,
        dir: SwapDir,
        log: Arc<Log>,
        identity: NetworkIdentity,
        offline: bool,
    ) -> Self {
        // RVW-13: the destination comes only from the stored record. When it
        // cannot be read the sweep is held back with that cause; the
        // Bitcoin side, refunds included, does not depend on it.
        let destination = read_json(&dir.path("meta.json"))
            .map_err(|error| error.to_string())
            .and_then(|meta| {
                meta["xmr_address"]
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| "it has no xmr_address".to_owned())
            });
        Self {
            env,
            record,
            dir,
            log,
            identity,
            offline,
            destination,
            request_timeout: None,
            client: None,
            proofs: None,
            pending_proof: None,
            last_dial: None,
            connections: 0,
            pending_verify: None,
            pending_encsig: None,
            encsig_sent_at: None,
            pending_redeem: None,
            redeem_pass_over: false,
            sweep_requested: None,
            sweep_refused: None,
            pending_publish: None,
            last_submit: None,
            sweep_resubmit: SWEEP_RESUBMIT,
            notices: Vec::new(),
            broadcasts: BTreeMap::new(),
            broadcast_count: 0,
            sent_at: HashMap::new(),
            refused_at: HashMap::new(),
            snapshot: Snapshot::default(),
            last_view: BitcoinView::default(),
            last_chain_log: String::new(),
            observed_this_run: false,
            observation_error: None,
            sweep_absent_since: None,
            last_keepalive: None,
            keepalive: KEEPALIVE,
            effects_logged: HashMap::new(),
            crash_before_effect: None,
            effects_performed: 0,
            crashed: false,
        }
    }

    /// Test hook: from the `n`-th effect on (counting from 1) nothing is
    /// performed and the run ends, as if the process were killed after the
    /// state was written and before its effect.
    #[doc(hidden)]
    #[must_use]
    pub const fn with_crash_before_effect(mut self, n: Option<u32>) -> Self {
        self.crash_before_effect = n;
        self
    }

    /// Whether the crash hook fired.
    #[doc(hidden)]
    #[must_use]
    pub const fn crashed(&self) -> bool {
        self.crashed
    }

    /// Effects reached in this run, the one the crash hook stopped at
    /// included.
    #[doc(hidden)]
    #[must_use]
    pub const fn effects_reached(&self) -> u32 {
        self.effects_performed
    }

    /// Changes how often an idle connection to the maker is kept alive.
    /// For tests.
    #[doc(hidden)]
    #[must_use]
    pub const fn with_keepalive(mut self, interval: Duration) -> Self {
        self.keepalive = interval;
        self
    }

    /// Section 07 item 7, NET-32: from the lock until the signature's
    /// delivery has ended, a quote at most every 45 s keeps the connection
    /// the maker sends the transfer proof on alive. A slow answer is cut off
    /// after 10 s so that it never holds up the timelocks.
    async fn keep_alive(&mut self, state: &State) {
        let delivering = needs_maker(state) && !matches!(state, State::Punished);
        if self.offline || !delivering {
            return;
        }
        let Some(client) = self.client.as_mut() else {
            return;
        };
        if self
            .last_keepalive
            .is_some_and(|at| at.elapsed() < self.keepalive)
        {
            return;
        }
        self.last_keepalive = Some(Instant::now());
        match tokio::time::timeout(KEEPALIVE_TIMEOUT, client.quote()).await {
            Ok(Ok(_)) => self.log.info("keep-alive quote answered"),
            Ok(Err(error)) => self.log.warn(format!(
                "keep-alive quote failed, the connection may be redialed: {error}"
            )),
            Err(_elapsed) => self.log.warn(format!(
                "keep-alive quote not answered within {} s",
                KEEPALIVE_TIMEOUT.as_secs()
            )),
        }
    }

    /// XMR-75: output keys verified for the lock address in transactions
    /// other than `except`.
    fn earlier_output_keys(&self, except: &[u8; 32]) -> Vec<[u8; 32]> {
        read_json(&self.dir.path(OUTPUT_KEYS_FILE))
            .ok()
            .and_then(|stored| stored.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter(|entry| {
                entry["txid"]
                    .as_str()
                    .and_then(hex::decode_array::<32>)
                    .as_ref()
                    != Some(except)
            })
            .filter_map(|entry| {
                entry["output_key"]
                    .as_str()
                    .and_then(hex::decode_array::<32>)
            })
            .collect()
    }

    /// XMR-75: keeps the key of a verified lock output for later checks.
    fn remember_output_key(&self, lock: &VerifiedLock) {
        let path = self.dir.path(OUTPUT_KEYS_FILE);
        let mut stored = read_json(&path)
            .ok()
            .and_then(|stored| stored.as_array().cloned())
            .unwrap_or_default();
        let entry = json!({
            "txid": hex::encode(&lock.txid),
            "output_key": hex::encode(&lock.output_key),
        });
        if !stored.contains(&entry) {
            stored.push(entry);
            if let Err(error) = write_json(&path, &Value::Array(stored)) {
                self.log.warn(format!(
                    "the verified output key could not be stored: {error}"
                ));
            }
        }
    }

    /// Whether the next step waits on the Monero daemon and the last
    /// observation could not read it (RVW-18, RVW-23).
    fn monero_unreadable(&self, state: &State) -> bool {
        self.snapshot.monero_error.is_some()
            && matches!(
                state,
                State::BtcRedeemed { .. } | State::SweepBuilt { .. } | State::SweepPublished { .. }
            )
    }

    /// Whether this run has a fresh observation of the chains (RVW-23).
    #[must_use]
    pub const fn observed(&self) -> bool {
        self.observed_this_run && self.observation_error.is_none()
    }

    /// The heights the timelocks count from, as last observed.
    fn mined_heights(&self) -> MinedHeights {
        let tip = self.snapshot.bitcoin_tip;
        let mined = |name: &str| match self.snapshot.status(name) {
            TxStatus::Confirmed(count) => Some(tip.saturating_add(1).saturating_sub(count)),
            TxStatus::Unseen | TxStatus::InMempool => None,
        };
        MinedHeights {
            lock: mined("lock"),
            cancel: mined("cancel"),
            partial_refund: mined("partial_refund"),
        }
    }

    /// RVW-23: the latest safe time for the user to return, as a block
    /// height and an estimated time, while a timelock runs. `None` when
    /// nothing is lost by staying away.
    #[must_use]
    pub fn return_by(&self, position: &Position) -> Option<Value> {
        let deadline = wake_deadline(&self.record, &position.state, &self.mined_heights());
        if deadline == WakeDeadline::None {
            return None;
        }
        // Advice from chain data needs a fresh observation.
        if !self.observed() {
            return Some(json!({
                "known": false,
                "why": format!(
                    "no fresh observation of the chains in this run ({}); a timelock may be running. Come back as soon as the sources answer",
                    self.observation_error.as_deref().unwrap_or("none was made")
                ),
            }));
        }
        let tip = self.snapshot.bitcoin_tip;
        Some(match deadline {
            WakeDeadline::BeforeSecs(secs) => json!({
                "known": true,
                "before_unix_secs": secs,
                "why": "the signed lock goes out before the maker's publish deadline or never (SET-74)",
            }),
            WakeDeadline::Continuous {
                latest_safe,
                hard_limit,
            }
            | WakeDeadline::Height {
                latest_safe,
                hard_limit,
            } => {
                let blocks_left = latest_safe.saturating_sub(tip);
                json!({
                    "known": true,
                    "bitcoin_height": latest_safe,
                    "hard_limit_height": hard_limit,
                    "bitcoin_tip": tip,
                    "blocks_left": blocks_left,
                    "estimated_unix_secs": now_secs()
                        .saturating_add(u64::from(blocks_left) * ASSUMED_BLOCK_SECS),
                    "assumes_secs_per_block": ASSUMED_BLOCK_SECS,
                    "stay_running": matches!(deadline, WakeDeadline::Continuous { .. }),
                })
            }
            WakeDeadline::Unknown => json!({
                "known": false,
                "why": "the transaction the timelock counts from is not confirmed yet; stay running and check again",
            }),
            WakeDeadline::None => unreachable!("returned above"),
        })
    }

    /// RVW-23: what the end of a run means for the user's funds.
    #[must_use]
    pub fn standing(&self, position: &Position, outcome: Outcome) -> Standing {
        match outcome {
            Outcome::Completed => return Standing::Done,
            // RVW-23: stopping where asked is not "done" while a timelock
            // runs on locked funds.
            Outcome::Stopped => {
                return if self.return_by(position).is_some() {
                    Standing::FundsLocked
                } else {
                    Standing::Done
                };
            }
            Outcome::Waiting | Outcome::NeedsMaker => {}
        }
        if !self.observed() {
            return Standing::SourcesUnreachable;
        }
        if matches!(position.state, State::Punished | State::Withheld) {
            return Standing::FundsLost;
        }
        if self.return_by(position).is_some() {
            Standing::FundsLocked
        } else if self.monero_unreadable(&position.state) {
            // RVW-23: with no timelock running, the swap waits on Monero
            // alone, and Monero could not be read.
            Standing::SourcesUnreachable
        } else {
            Standing::Waiting
        }
    }

    /// Shortens the deadline of requests to the maker (never above 60 s).
    #[must_use]
    pub const fn with_request_timeout(mut self, timeout: Option<Duration>) -> Self {
        self.request_timeout = timeout;
        self
    }

    /// Changes how often a published sweep the daemon forgot is submitted
    /// again. For tests.
    #[doc(hidden)]
    #[must_use]
    pub const fn with_sweep_resubmit(mut self, interval: Duration) -> Self {
        self.sweep_resubmit = interval;
        self
    }

    /// The swap record.
    #[must_use]
    pub const fn record(&self) -> &SwapRecord {
        &self.record
    }

    /// The last chain snapshot.
    #[must_use]
    pub const fn snapshot(&self) -> &Snapshot {
        &self.snapshot
    }

    /// How many connections to the maker this run opened.
    #[must_use]
    pub const fn connections(&self) -> u32 {
        self.connections
    }

    /// Closes the connection to the maker, if one is open.
    pub async fn disconnect(&mut self) {
        self.proofs = None;
        self.pending_proof = None;
        // Closing on purpose is not a failed dial: the next run may dial at once.
        self.last_dial = None;
        if let Some(client) = self.client.take() {
            client.close().await;
        }
    }

    /// Hands the transaction to the network; a transaction the server
    /// already knows counts as handed over.
    async fn broadcast(&mut self, name: &'static str, transaction: Transaction) -> bool {
        let txid = transaction.txid();
        self.broadcasts.insert(name, transaction.clone());
        // RVW-20: a given transaction is handed to the network at most once
        // per block height. The machine asks again on every observation
        // until it is confirmed; a node accepts a transaction it already
        // has, so without this bound each poll would send it again.
        let tip = self.snapshot.bitcoin_tip;
        if self.sent_at.get(&txid) == Some(&tip) {
            return true;
        }
        if self.refused_at.get(&txid) == Some(&tip) {
            return false;
        }
        let first = !self.sent_at.contains_key(&txid);
        match self.env.electrum.broadcast(&transaction).await {
            Ok(()) => {
                self.sent_at.insert(txid, tip);
                // Only a first hand-over is progress worth another look
                // at the chain; a repeat is not.
                if first {
                    self.broadcast_count += 1;
                }
                self.log.info(format!(
                    "broadcast {name} {txid}: accepted{}",
                    if first {
                        ""
                    } else {
                        " again, after a new block"
                    }
                ));
                true
            }
            Err(error) => {
                // A refusal is normal when the transaction is already in a
                // block or in the mempool; ask the server whether it has it.
                let known = self.env.electrum.transaction(&txid).await.is_ok();
                if known {
                    self.sent_at.insert(txid, tip);
                } else {
                    self.refused_at.insert(txid, tip);
                }
                self.log.warn(format!(
                    "broadcast {name} {txid}: refused ({error}); the server {} this transaction",
                    if known {
                        "already has"
                    } else {
                        "does not have"
                    }
                ));
                known
            }
        }
    }

    async fn connect(&mut self, state: &State) {
        if self.offline || !needs_maker(state) {
            return;
        }
        if let Some(client) = &self.client {
            match client.connection().closed_reason() {
                None => return,
                Some(reason) => {
                    // NET-32: the maker closes an idle connection; that is
                    // ordinary, and the swap goes on with a new one.
                    self.log.info(format!(
                        "the connection to the maker ended ({reason}); it will be reopened"
                    ));
                    self.client = None;
                    self.proofs = None;
                    self.pending_proof = None;
                }
            }
        }
        if self.last_dial.is_some_and(|at| at.elapsed() < REDIAL) {
            return;
        }
        self.last_dial = Some(Instant::now());
        // NET-21, FSM-60: the identity of the setup, on every connection.
        match crate::swap::dial_saved(&self.env, &self.identity, Some(self.record.maker())).await {
            Ok(client) => {
                let mut client = match self.request_timeout {
                    Some(timeout) => client.with_request_timeout(timeout),
                    None => client,
                };
                self.connections += 1;
                // A new connection is activity in itself.
                self.last_keepalive = Some(Instant::now());
                self.log.info(format!(
                    "connected to the maker as {}",
                    self.identity.peer_id()
                ));
                self.proofs = client.take_transfer_proofs();
                self.client = Some(client);
            }
            Err(error) => self.log.warn(format!(
                "could not connect to the maker, will retry: {error}"
            )),
        }
    }

    /// A transfer proof from the maker, if one is waiting (FSM-61, FSM-63).
    async fn intake(&mut self) -> Option<Event> {
        let proofs = self.proofs.as_mut()?;
        let pending = tokio::time::timeout(Duration::from_millis(20), proofs.next())
            .await
            .ok()??;
        // FSM-63, RVW-16: the origin is compared with the stored record by
        // the library, here and again in the machine.
        let (peer, swap_id) = (peer_identity(pending.peer())?, pending.request().swap_id);
        let ours = self.record.accepts_message_from(&peer, &swap_id);
        self.log.info(format!(
            "transfer proof received: swap {:?}, Monero transaction {}, for this swap: {ours}",
            pending.request().swap_id,
            hex::encode(&pending.request().tx_lock_proof.tx_hash)
        ));
        let proof = pending.request().tx_lock_proof.clone();
        if ours {
            // Held until the machine has taken and stored it (FSM-65, FSM-66).
            self.pending_proof = Some(pending);
        }
        Some(Event::TransferProof {
            proof,
            swap_id,
            peer,
        })
    }

    async fn fetch_monero(
        &self,
        hash: &[u8; 32],
    ) -> Option<(Vec<u8>, Option<u64>, Option<u8>, bool)> {
        match self.env.monerod.transaction(hash).await {
            Ok(Some(found)) => {
                let version = match found.block_height {
                    Some(height) => self.env.monerod.hardfork_version(height).await.ok(),
                    None => None,
                };
                Some((found.raw, found.block_height, version, found.untrusted))
            }
            Ok(None) => {
                self.log.info(format!(
                    "Monero transaction {} is not known to the daemon yet",
                    hex::encode(hash)
                ));
                None
            }
            Err(error) => {
                self.log.warn(format!("Monero daemon: {error}"));
                None
            }
        }
    }

    /// Verifies a Monero transaction with this swap's own keys (FSM-30,
    /// FSM-64, XMR-108).
    async fn verify_lock(
        &self,
        hash: [u8; 32],
    ) -> Option<Result<VerifiedLock, eigenswap_core::monero::MoneroLockRefusal>> {
        let (raw, height, version, untrusted) = self.fetch_monero(&hash).await?;
        // XMR-75, section 07 item 17: output keys verified before, in other
        // transactions, are passed to the check.
        let earlier = self.earlier_output_keys(&hash);
        let verdict = self.record.verify_monero_lock(&LockEvidence {
            candidate_txid: hash,
            transaction: LockTransactionBytes::Full(&raw),
            source_flagged_untrusted: untrusted,
            block_hardfork_version: version,
            earlier_output_keys: &earlier,
        });
        if let Ok(lock) = &verdict {
            self.remember_output_key(lock);
        }
        self.log.info(format!(
            "Monero lock {} at block {height:?} (hard fork {version:?}): {}",
            hex::encode(&hash),
            match &verdict {
                Ok(lock) => format!(
                    "verified, output {} holds {} piconero, Hermes funding {:?}",
                    lock.output_index, lock.amount, lock.hermes_funding
                ),
                Err(refusal) => format!("refused: {refusal}"),
            }
        ));
        Some(verdict)
    }

    async fn verify(&mut self) -> Option<Event> {
        let hash = self.pending_verify?;
        let verdict = self.verify_lock(hash).await?;
        if verdict
            .as_ref()
            .map_or_else(|refusal| !refusal.is_source_fault(), |_| true)
        {
            self.pending_verify = None;
        }
        Some(Event::LockVerified(verdict))
    }

    /// One poll of clock and chains (FSM-2, FSM-109).
    ///
    /// SPEC-GAP(FSM-110): one Electrum server and one Monero daemon are the
    /// only sources, which a real wallet must not rely on; and the chain
    /// scan of FSM-26 is not done, so the maker's transfer proof is the only
    /// way the Monero lock is found. See QUESTIONS.md, round four, H3.
    async fn observe(
        &mut self,
        position: &Position,
        funding_script: Option<&[u8]>,
    ) -> Result<Observation, String> {
        // RVW-19: only the swap's own script is watched. The lock output,
        // the cancel output, the deposit output and the withheld output all
        // pay the one shared 2-of-2 script (BTC-4), so its history holds
        // every transaction of the graph, each identified by its own txid
        // below. No script the maker chose (redeem, punish) is ever asked
        // about.
        let graph = self.record.graph();
        let mut seen: HashMap<Txid, Option<u32>> = HashMap::new();
        for entry in self
            .env
            .electrum
            .history(graph.shared().script_pubkey())
            .await
            .map_err(|error| error.to_string())?
        {
            seen.insert(entry.txid, entry.height);
        }
        // The tip is read after the histories, so that it is never older
        // than a block a history entry names.
        let tip = self
            .env
            .electrum
            .tip_height()
            .await
            .map_err(|error| error.to_string())?;
        let status = |txid: &Txid| match seen.get(txid) {
            None => TxStatus::Unseen,
            Some(None) => TxStatus::InMempool,
            Some(Some(height)) => {
                TxStatus::Confirmed(tip.saturating_sub(*height).saturating_add(1))
            }
        };
        let mut transactions = BTreeMap::new();
        let lock_txid = self.record.signed_lock().txid();
        if matches!(position.state, State::LockSigned { .. }) {
            if seen.contains_key(&lock_txid) {
                // History alone cannot establish acceptance. The RPC client
                // recomputes the txid from the returned transaction bytes.
                self.env.electrum.transaction(&lock_txid).await.map_err(|_| {
                    "funding paused: the lock appears in history but its transaction could not be verified".to_owned()
                })?;
            } else if let Some(script) =
                funding_script.filter(|_| now_secs() <= self.record.publish_deadline_secs())
            {
                let coins = self
                    .env
                    .electrum
                    .unspent(script)
                    .await
                    .map_err(|e| e.to_string())?;
                if !self.record.signed_lock().inputs.iter().all(|input| {
                    coins
                        .iter()
                        .any(|coin| coin.outpoint == input.previous_output)
                }) {
                    return Err("funding paused: a lock input is missing or spent and the signed lock is absent from history".into());
                }
            }
        }
        if status(&lock_txid).is_seen() {
            transactions.insert("lock", (lock_txid, status(&lock_txid)));
        }
        let mut of = |name: &'static str, kind: TxKind| {
            graph.template(kind).map_or(TxStatus::Unseen, |template| {
                let txid = template.txid();
                let found = status(&txid);
                if found.is_seen() {
                    transactions.insert(name, (txid, found));
                }
                found
            })
        };
        let bitcoin = BitcoinView {
            lock: status(&lock_txid),
            redeem: of(GRAPH[0].0, GRAPH[0].1),
            cancel: of(GRAPH[1].0, GRAPH[1].1),
            early_refund: of(GRAPH[2].0, GRAPH[2].1),
            punish: of(GRAPH[3].0, GRAPH[3].1),
            full_refund: of(GRAPH[4].0, GRAPH[4].1),
            partial_refund: of(GRAPH[5].0, GRAPH[5].1),
            reclaim: of(GRAPH[6].0, GRAPH[6].1),
            withhold: of(GRAPH[7].0, GRAPH[7].1),
            mercy: of(GRAPH[8].0, GRAPH[8].1),
        };

        // XMR-71, XMR-73: re-read for every observation.
        //
        // RVW-18: the Monero side never holds up the Bitcoin side. A daemon
        // that cannot be read gives zero confirmations, which the machine
        // treats as no evidence: nothing is released or swept on it, and
        // cancel and refund go on from the Bitcoin view alone.
        let mut monero_height = self.snapshot.monero_height;
        let mut monero_lock_confirmations = 0;
        let mut sweep_confirmations = 0;
        // RVW-18: a daemon the guard could not check is reported on every
        // observation, whether or not this one would have asked it.
        let mut monero_error = self.env.monero_unavailable.clone();
        let sweep_txid = match &position.state {
            State::SweepBuilt { sweep, .. } | State::SweepPublished { sweep, .. } => {
                sweep::transaction_hash(sweep)
            }
            // The report of a finished swap still shows the sweep's depth.
            State::Redeemed => read_json(&self.dir.path("sweep.json"))
                .ok()
                .and_then(|summary| summary["txid"].as_str().and_then(hex::decode_array::<32>)),
            _ => None,
        };
        let monero_tracked = if candidate(position).is_some() {
            Some("lock")
        } else if sweep_txid.is_some() {
            Some("sweep")
        } else {
            None
        };
        if let Some(hash) = candidate(position).or(sweep_txid) {
            let read = async {
                let info = self.env.monerod.info().await?;
                let found = self.env.monerod.transaction(&hash).await?;
                Ok::<_, crate::monerod::MonerodError>((info, found))
            };
            match read.await {
                // XMR-114: an answer the daemon flags as untrusted (relayed
                // from a bootstrap daemon) is no evidence.
                Ok((info, found))
                    if info.untrusted || found.as_ref().is_some_and(|found| found.untrusted) =>
                {
                    monero_height = info.height;
                    self.log.warn(
                        "the Monero daemon flagged its answer as untrusted; no Monero evidence is taken from it (XMR-114)",
                    );
                    monero_error =
                        Some("the daemon flagged its answer as untrusted (XMR-114)".into());
                }
                Ok((info, found)) => {
                    monero_height = info.height;
                    if let Some(found) = found {
                        let depth =
                            confirmations(info.height.saturating_sub(1), found.block_height);
                        if monero_tracked == Some("sweep") {
                            sweep_confirmations = depth;
                        } else {
                            monero_lock_confirmations = depth;
                        }
                    }
                }
                Err(error) => {
                    self.log.warn(format!(
                        "the Monero daemon could not be read ({error}); the Bitcoin side is observed without it (RVW-18)"
                    ));
                    monero_error = Some(error.to_string());
                }
            }
        }
        let snapshot = Snapshot {
            bitcoin_tip: tip,
            transactions,
            monero_height,
            monero_lock_confirmations,
            sweep_confirmations,
            monero_tracked,
            monero_error,
        };
        // Logged when it changes, so a transcript shows what the machine saw.
        let text = snapshot.json().to_string();
        if text != self.last_chain_log {
            self.log.info(format!("chain: {text}"));
            self.last_chain_log = text;
        }
        self.snapshot = snapshot;
        self.last_view = bitcoin;
        self.observed_this_run = true;
        self.observation_error = None;
        Ok(Observation {
            now_secs: now_secs(),
            bitcoin,
            monero_lock_confirmations,
            sweep_confirmations,
        })
    }

    /// Builds and signs the sweep once (FSM-39, XMR-80 to XMR-85). The
    /// control of the output is checked before signing and stored. The
    /// signed bytes reach the network only after the machine has stored
    /// them (XMR-89).
    async fn build_sweep(&mut self, position: &Position) -> Option<Event> {
        let (Some(requested), State::BtcRedeemed { maker_share, .. }) =
            (self.sweep_requested, &position.state)
        else {
            return None;
        };
        if self.sweep_refused.is_some() {
            return None;
        }
        let destination = match &self.destination {
            Ok(destination) => destination.clone(),
            Err(error) => {
                self.refuse_sweep(format!(
                    "RVW-13: the stored destination in meta.json cannot be read ({error}); the sweep waits until the file is restored, the funds stay in the lock output that only this swap can spend"
                ));
                return None;
            }
        };
        let reference = requested.or(position
            .progress
            .verified_lock
            .map(MoneroLockRef::VerifiedByTaker));
        let verified = match reference {
            Some(MoneroLockRef::VerifiedByTaker(lock)) => lock,
            // XMR-108: a transaction only the maker named is verified with
            // the taker's own keys before it is swept.
            Some(MoneroLockRef::ClaimedByMaker(hash)) => match self.verify_lock(hash).await? {
                Ok(lock) => lock,
                Err(refusal) => {
                    if !refusal.is_source_fault() {
                        self.refuse_sweep(format!("the Monero transaction the maker named is not this swap's lock: {refusal}"));
                    }
                    return None;
                }
            },
            None => {
                // SPEC-GAP(XMR-62): without a lock transaction the chain
                // would have to be scanned from the restore height.
                self.refuse_sweep("the maker's key share is known but no Monero lock transaction is; a chain scan from the restore height would be needed (XMR-62), which this harness does not do".into());
                return None;
            }
        };
        match Box::pin(sweep::build(
            &self.env.monerod,
            &self.record,
            maker_share,
            &verified,
            &destination,
            &self.dir.path(sweep::RING_FILE),
        ))
        .await
        {
            Ok(built) => {
                if let Ok(spend_key) = self.record.spend_key(maker_share) {
                    self.log
                        .secret("joint Monero spend key (little-endian hex)", || {
                            hex::encode(&*spend_key.to_le_bytes())
                        });
                }
                let proof = json!({
                    "controls_lock_output": true,
                    "monero_lock_txid": hex::encode(&verified.txid),
                    "output_index": verified.output_index,
                    "output_key": hex::encode(&verified.output_key),
                    "amount_piconero": verified.amount,
                    "joint_spend_public": hex::encode(self.record.joint_keys().spend_public()),
                    "joint_view_public": hex::encode(self.record.joint_keys().view_public()),
                });
                let summary = json!({
                    "txid": hex::encode(&built.txid),
                    "fee_piconero": built.fee,
                    "amount_piconero": built.amount,
                    "input_piconero": verified.amount,
                    "destination": destination,
                    "key_image": hex::encode(&built.key_image),
                    "bytes": built.bytes.len(),
                    "fee_warning": built.fee_warning,
                });
                if let Some(warning) = &built.fee_warning {
                    self.log.warn(format!("{warning}; the sweep goes ahead"));
                }
                self.log
                    .info(format!("control of the Monero lock output: {proof}"));
                self.log.info(format!("sweep signed: {summary}"));
                for (name, value) in [("control-proof.json", &proof), ("sweep.json", &summary)] {
                    if let Err(error) = write_json(&self.dir.path(name), value) {
                        self.log.warn(error.to_string());
                    }
                }
                self.sweep_requested = None;
                Some(Event::SweepSigned(built.bytes))
            }
            Err(SweepError::Retry(reason)) => {
                self.log.info(format!(
                    "the sweep cannot be built yet, will retry: {reason}"
                ));
                None
            }
            Err(SweepError::Refused(reason)) => {
                self.refuse_sweep(reason);
                None
            }
        }
    }

    fn refuse_sweep(&mut self, reason: String) {
        self.log.warn(format!("the sweep was not built: {reason}"));
        self.notices.push(format!("sweep not built: {reason}"));
        self.sweep_refused = Some(reason);
        self.sweep_requested = None;
    }

    /// Submits the stored sweep unless the daemon knows it (FSM-40, XMR-86).
    /// A daemon that refuses or forgets it is asked again with the same
    /// bytes; nothing is ever signed a second time (XMR-88, XMR-89).
    async fn publish_sweep(&mut self, position: &Position) -> Option<Event> {
        let bytes = match (&position.state, self.pending_publish.as_ref()) {
            (State::SweepBuilt { sweep, .. }, Some(_)) => sweep.clone(),
            // XMR-88: published, and the daemon no longer knows it.
            (State::SweepPublished { sweep, .. }, _)
                if self.snapshot.sweep_confirmations == 0
                    && self
                        .last_submit
                        .is_none_or(|at| at.elapsed() >= self.sweep_resubmit) =>
            {
                sweep.clone()
            }
            _ => return None,
        };
        let txid = sweep::transaction_hash(&bytes)?;
        let known = matches!(self.env.monerod.transaction(&txid).await, Ok(Some(_)));
        let submitted = matches!(position.state, State::SweepBuilt { .. });
        if known {
            self.pending_publish = None;
            self.last_submit = Some(Instant::now());
            return submitted.then_some(Event::SweepSubmitted);
        }
        self.last_submit = Some(Instant::now());
        match self.env.monerod.submit(&bytes).await {
            Ok(None) => {
                self.log.info(format!(
                    "sweep {} submitted to the Monero daemon",
                    hex::encode(&txid)
                ));
                self.pending_publish = None;
                submitted.then_some(Event::SweepSubmitted)
            }
            Ok(Some(reason)) => {
                self.log.warn(format!(
                    "the Monero daemon did not take sweep {}: {reason}; the same bytes will be submitted again",
                    hex::encode(&txid)
                ));
                // XMR-87: say whether the output looks spent by another
                // transaction. SPEC-GAP(XMR-87): the search for that other
                // transaction, ten blocks deep, is not done; the swap is
                // not declared redeemed on this flag alone.
                let key_image = read_json(&self.dir.path("sweep.json"))
                    .ok()
                    .and_then(|summary| {
                        summary["key_image"]
                            .as_str()
                            .and_then(hex::decode_array::<32>)
                    });
                if let Some(key_image) = key_image {
                    if let Ok(1) = self.env.monerod.key_image_status(&key_image).await {
                        let text = "the lock output's key image is already spent on chain by another transaction (XMR-87)";
                        self.log.warn(text);
                        if !self.notices.iter().any(|notice| notice == text) {
                            self.notices.push(text.into());
                        }
                    }
                }
                None
            }
            Err(error) => {
                self.log.warn(format!(
                    "the Monero daemon could not be asked to take the sweep, will retry: {error}"
                ));
                None
            }
        }
    }

    /// Requests to the maker. A request that fails or times out is logged
    /// with its name and tried again; it never changes the state.
    async fn talk(&mut self, position: &Position) -> Option<Event> {
        // FSM-68, FSM-71: the same bytes on every attempt, until acknowledged.
        if !matches!(position.state, State::SigReady { .. }) {
            self.pending_encsig = None;
        }
        // FSM-73: after the acknowledgment, again at a low rate while the
        // redeem is not seen. The acknowledgment means "taken", not "valid".
        if let State::SigSent { released, .. } = &position.state {
            let due = self
                .encsig_sent_at
                .is_none_or(|at| at.elapsed() >= ENCSIG_REPEAT);
            if due && !self.snapshot.status("redeem").is_seen() {
                if let Some(client) = self.client.as_mut() {
                    let request =
                        encode_encrypted_signature_request(self.record.swap_id(), released);
                    self.encsig_sent_at = Some(Instant::now());
                    match client.send_encrypted_signature(&request).await {
                        Ok(()) => self
                            .log
                            .info("encrypted signature sent again and acknowledged (FSM-73)"),
                        Err(error) => self.log.info(format!(
                            "repeat of the encrypted signature was not acknowledged: {error}"
                        )),
                    }
                }
            }
            return None;
        }
        if let (Some(request), Some(client)) = (self.pending_encsig.clone(), self.client.as_mut()) {
            return match client.send_encrypted_signature(&request).await {
                Ok(()) => {
                    self.log
                        .info("encrypted signature acknowledged by the maker");
                    self.pending_encsig = None;
                    self.encsig_sent_at = Some(Instant::now());
                    Some(Event::EncryptedSignatureAcknowledged {
                        peer: peer_identity(client.peer())?,
                    })
                }
                Err(error) => {
                    self.log.warn(format!(
                        "the encrypted signature request was not acknowledged, will retry: {error}"
                    ));
                    None
                }
            };
        }
        // FSM-74, FSM-76: transport failures are retried for a minute,
        // then the pass is over until the next resume.
        if let Some((request, since)) = self.pending_redeem.clone() {
            if !matches!(position.state, State::Punished) {
                self.pending_redeem = None;
                return None;
            }
            if since.elapsed() > REDEEM_PASS {
                self.log.warn("the cooperative redeem request got no answer within 60 s; this pass is over (FSM-76)");
                self.pending_redeem = None;
                self.redeem_pass_over = true;
                return None;
            }
            let client = self.client.as_mut()?;
            return match client.request_cooperative_redeem(&request).await {
                Ok(response) => {
                    self.log
                        .info(format!("cooperative redeem answer: {response:?}"));
                    self.pending_redeem = None;
                    self.redeem_pass_over = true;
                    Some(Event::CooperativeRedeem {
                        peer: peer_identity(client.peer())?,
                        response,
                    })
                }
                Err(error) => {
                    self.log.warn(format!(
                        "the cooperative redeem request failed, will retry: {error}"
                    ));
                    None
                }
            };
        }
        None
    }

    /// One round: connect, take what the maker sent, verify, observe until
    /// the chain view changes nothing more, then talk to the maker and
    /// work on the sweep. Each event goes through [`advance`].
    pub async fn tick(
        &mut self,
        policy: &TakerPolicy,
        position: &mut Position,
    ) -> Result<(), StoreError> {
        let record = self.record.clone();
        let dir = self.dir.clone();
        let mut journal =
            CheckpointJournal::open(&dir, &record, &position.state, &position.progress, true)?;
        self.tick_with_journal(&mut journal, policy, position).await
    }

    async fn tick_with_journal(
        &mut self,
        journal: &mut impl crate::driver::Journal<Error = StoreError>,
        policy: &TakerPolicy,
        position: &mut Position,
    ) -> Result<(), StoreError> {
        if self.crashed {
            return Ok(());
        }
        let record = self.record.clone();
        self.connect(&position.state).await;
        if let Some(event) = Box::pin(self.intake()).await {
            Box::pin(advance(&record, policy, journal, self, position, event)).await?;
        }
        if let Some(event) = Box::pin(self.verify()).await {
            Box::pin(advance(&record, policy, journal, self, position, event)).await?;
        }
        // Observe again for as long as an observation moved the state or
        // caused a broadcast: one run goes as far as the chain allows.
        for _ in 0..16 {
            if self.crashed {
                return Ok(());
            }
            let before = (
                encode_state(&position.state, &position.progress),
                self.broadcast_count,
            );
            // RVW-3: a transmission is pending only while the machine asks
            // for it in the latest observation.
            self.pending_encsig = None;
            match Box::pin(self.observe(position, journal.funding_script())).await {
                Ok(observation) => {
                    advance(
                        &record,
                        policy,
                        journal,
                        self,
                        position,
                        Event::Observed(observation),
                    )
                    .await?;
                }
                Err(error) => {
                    self.log
                        .warn(format!("chain observation failed, will retry: {error}"));
                    self.observation_error = Some(error);
                    break;
                }
            }
            let after = (
                encode_state(&position.state, &position.progress),
                self.broadcast_count,
            );
            if *before.0 == *after.0 && before.1 == after.1 {
                break;
            }
        }
        if self.crashed {
            return Ok(());
        }
        // FSM-48: the cooperative redeem request belongs to entering
        // `Punished`; the machine issues it on a resume, once per pass.
        // SPEC-GAP(FSM-48): a run that discovers the punish feeds the
        // machine one resume event, so the request does not wait for the
        // next run. See QUESTIONS.md, round five, S6.
        if matches!(position.state, State::Punished)
            && self.pending_redeem.is_none()
            && !self.redeem_pass_over
            && !self.offline
        {
            Box::pin(advance(
                &record,
                policy,
                journal,
                self,
                position,
                Event::Resumed,
            ))
            .await?;
        }
        self.connect(&position.state).await;
        Box::pin(self.keep_alive(&position.state)).await;
        if let Some(event) = Box::pin(self.talk(position)).await {
            Box::pin(advance(&record, policy, journal, self, position, event)).await?;
        }
        if let Some(event) = Box::pin(self.build_sweep(position)).await {
            Box::pin(advance(&record, policy, journal, self, position, event)).await?;
        }
        if let Some(event) = Box::pin(self.publish_sweep(position)).await {
            Box::pin(advance(&record, policy, journal, self, position, event)).await?;
        }
        if let Some(event) = Box::pin(self.sweep_evidence(position)).await {
            Box::pin(advance(&record, policy, journal, self, position, event)).await?;
        }
        Ok(())
    }

    /// RVW-9, XMR-87: what the daemon says about a stored sweep it does not
    /// know. The machine decides from it whether to rebuild; nothing is
    /// sent while the daemon knows the sweep or cannot be read.
    ///
    /// SPEC-GAP(RVW-9): one daemon is "every queried pool", and the time of
    /// absence is counted within one run only, so a restart starts it again.
    /// Both err toward waiting. See QUESTIONS.md, round seven, W10.
    async fn sweep_evidence(&mut self, position: &Position) -> Option<Event> {
        let (State::SweepBuilt { sweep, .. } | State::SweepPublished { sweep, .. }) =
            &position.state
        else {
            self.sweep_absent_since = None;
            return None;
        };
        let txid = sweep::transaction_hash(sweep)?;
        let known = self.env.monerod.transaction(&txid).await.ok()?;
        let info = self.env.monerod.info().await.ok()?;
        // XMR-114: an answer relayed from a bootstrap daemon is no evidence,
        // here as in `observe`.
        if info.untrusted || known.as_ref().is_some_and(|found| found.untrusted) {
            return None;
        }
        let height = info.height;
        if known.is_some() {
            self.sweep_absent_since = None;
            return None;
        }
        let since = match self.sweep_absent_since {
            Some((absent, since)) if absent == txid => since,
            _ => {
                self.sweep_absent_since = Some((txid, height));
                height
            }
        };
        let key_image = read_json(&self.dir.path("sweep.json"))
            .ok()
            .and_then(|summary| {
                summary["key_image"]
                    .as_str()
                    .and_then(hex::decode_array::<32>)
            })?;
        let key_image = match self.env.monerod.key_image_status(&key_image).await {
            Ok(0) => KeyImageEvidence::Unspent,
            // The stored sweep is unknown to the daemon, so a spend in the
            // chain is another transaction. The search for it, ten blocks
            // deep, is not done here (XMR-87).
            Ok(1) => KeyImageEvidence::SpentByAnother {
                confirmations: None,
            },
            // A spend seen only in a pool decides nothing (XMR-87).
            Ok(_) | Err(_) => KeyImageEvidence::Unknown,
        };
        Some(Event::SweepEvidence(SweepEvidence {
            absent_for_blocks: height.saturating_sub(since),
            key_image,
        }))
    }

    /// Observes the chains for `status` without stepping the machine.
    pub async fn observe_only(&mut self, position: &Position) -> Result<(), String> {
        let observed = Box::pin(self.observe(position, None)).await.map(|_| ());
        if let Err(error) = &observed {
            self.observation_error = Some(error.clone());
        }
        observed
    }

    /// What a command reports about the swap.
    #[must_use]
    pub fn report(&self, position: &Position) -> Value {
        let sent = |name: &str| {
            self.broadcasts.get(name).map(|transaction| {
                json!({
                    "txid": transaction.txid().to_string(),
                    "outputs_sat": transaction.outputs.iter().map(|output| output.value).collect::<Vec<_>>(),
                })
            })
        };
        // Stored results are reported whether or not this run produced them.
        let stored = |name: &str| read_json(&self.dir.path(name)).ok();
        let sweep = stored("sweep.json").map(|mut sweep| {
            sweep["confirmations"] = json!(self.snapshot.sweep_confirmations);
            sweep["status"] = json!(match &position.state {
                State::Redeemed => "confirmed",
                State::SweepPublished { .. } => "submitted",
                State::SweepBuilt { .. } => "signed and stored, not yet submitted",
                _ => "signed",
            });
            sweep
        });
        let mut trade =
            eigenswap_core::trade_view::TradeView::from_record(&self.record, &position.state);
        let refund_kind = match position.state {
            State::FullRefundPublished => Some("full_refund"),
            State::PartialRefundPublished => Some("partial_refund"),
            _ => None,
        };
        if let Some(name) = refund_kind {
            let accepted = self
                .broadcasts
                .get("refund")
                .is_some_and(|tx| self.sent_at.contains_key(&tx.txid()));
            if accepted || (self.observed() && self.snapshot.status(name).is_seen()) {
                trade.observe_refund_submission();
            }
        }
        json!({
            "swap_id": format!("{:?}", self.record.swap_id()),
            "state": state_name(&position.state),
            "trade": trade,
            "terminal": position.state.is_terminal(),
            "signature_released": position.progress.signature_released,
            "monero_lock_verified": position.progress.verified_lock.map(|lock| hex::encode(&lock.txid)),
            "chain": self.snapshot.json(),
            "control_proof": stored("control-proof.json"),
            "sweep": sweep,
            "sweep_not_built": self.sweep_refused,
            "broadcast_this_run": {
                "lock": sent("lock"), "cancel": sent("cancel"),
                "refund": sent("refund"), "reclaim": sent("reclaim"),
            },
            "maker_connections_this_run": self.connections,
            "notices": self.notices,
            // RVW-23: whether the chain data above is fresh, and the latest
            // safe time to return while a timelock runs.
            "observed_this_run": self.observed(),
            "observation_error": self.observation_error,
            "return_by": self.return_by(position),
        })
    }
}

impl Actions for Live {
    async fn perform(&mut self, effect: Effect) -> Vec<Event> {
        self.effects_performed = self.effects_performed.saturating_add(1);
        if self.crashed
            || self
                .crash_before_effect
                .is_some_and(|n| self.effects_performed >= n)
        {
            self.crashed = true;
            return Vec::new();
        }
        // The variant name only: effects can carry transactions and requests.
        let name: String = format!("{effect:?}")
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        // The machine asks again on every observation for what is still
        // outstanding; the log names each kind of request once a minute,
        // and the actions themselves log what was actually done.
        let repeat = self
            .effects_logged
            .get(&name)
            .is_some_and(|at| at.elapsed() < EFFECT_LOG_INTERVAL);
        if !repeat {
            self.log.info(format!("effect: {name}"));
            self.effects_logged.insert(name, Instant::now());
        }
        match effect {
            Effect::BroadcastLock(transaction) => {
                if self.broadcast("lock", transaction).await {
                    return vec![Event::LockBroadcastAccepted];
                }
            }
            Effect::BroadcastCancel(transaction) => {
                self.broadcast("cancel", transaction).await;
            }
            Effect::BroadcastRefund(transaction) => {
                self.broadcast("refund", transaction).await;
            }
            Effect::BroadcastReclaim(transaction) => {
                self.broadcast("reclaim", transaction).await;
            }
            // SPEC-GAP(FSM-23): the invalidating spend is not built here. See
            // QUESTIONS.md, round four, H2.
            Effect::InvalidateLock => {
                self.log.warn("the machine asked to invalidate the unbroadcast lock transaction (FSM-23); this harness does not build that spend. Do not reuse the wallet's coins for another swap until this one is archived.");
            }
            Effect::AcknowledgeTransferProof => {
                if let Some(pending) = self.pending_proof.take() {
                    let sent = pending.acknowledge();
                    self.log
                        .info(format!("transfer proof acknowledged: {sent}"));
                }
            }
            // Verification, delivery and the sweep run in `tick`, once per
            // round, so a repeated request cannot spin.
            Effect::VerifyMoneroLock { tx_hash } => self.pending_verify = Some(tx_hash),
            Effect::SendEncryptedSignature(request) => {
                self.pending_encsig = Some(request.into_bytes());
            }
            Effect::RequestCooperativeRedeem(request) => {
                if self.pending_redeem.is_none() {
                    self.pending_redeem = Some((request, Instant::now()));
                }
            }
            Effect::BuildSweep { lock_tx } => self.sweep_requested = Some(lock_tx),
            Effect::PublishSweep(bytes) => self.pending_publish = Some(bytes),
            Effect::FetchRedeem(txid) => match self.env.electrum.transaction(&txid).await {
                Ok(transaction) => {
                    self.log.info(format!("fetched the maker's redeem {txid}"));
                    return vec![Event::RedeemCandidate(transaction)];
                }
                // RVW-7: the server that reported the redeem has no such
                // transaction. That is a verdict on the claim; a connection
                // failure is not, and is simply tried again.
                Err(error @ crate::electrum::ElectrumError::Server { .. }) => {
                    self.log.warn(format!(
                        "the reported redeem {txid} cannot be fetched: {error}"
                    ));
                    return vec![Event::RedeemUnavailable];
                }
                Err(error) => self
                    .log
                    .warn(format!("could not fetch redeem {txid}: {error}")),
            },
            Effect::Notify(notice) => {
                let text = format!("{notice:?}");
                self.log.warn(format!("notice: {text}"));
                if !self.notices.contains(&text) {
                    self.notices.push(text);
                }
            }
        }
        Vec::new()
    }
}

/// How a run ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The swap reached a terminal state.
    Completed,
    /// The state named by `--stop-after` was reached.
    Stopped,
    /// The wait budget ran out; `resume` continues.
    Waiting,
    /// Nothing more can be done without the maker: the swap is punished or
    /// the deposit is withheld, and this pass is over (FSM-14).
    NeedsMaker,
}

/// Options of a run.
#[derive(Clone, Debug)]
pub struct RunOptions {
    /// Stop when this state (in kebab case) is reached.
    pub stop_after: Option<String>,
    /// How long to keep polling.
    pub wait: Duration,
    /// Time between polls.
    pub poll: Duration,
}

/// What the swap is waiting for, in the operator's terms, computed from the
/// chain as last observed: a block is asked for only when a transaction is
/// actually waiting for one.
#[must_use]
pub fn waiting_for(live: &Live, position: &Position, offline: bool) -> String {
    // RVW-23: no advice from chain data without a fresh observation.
    if !live.observed() {
        return format!(
            "the chains could not be read in this run ({}); nothing is advised from older data. Check the Electrum server and the Monero daemon, then run resume again",
            live.observation_error.as_deref().unwrap_or("no observation was made")
        );
    }
    // RVW-18: a wait on Monero is not advised from a daemon that was not read.
    if live.monero_unreadable(&position.state) {
        return format!(
            "the Monero daemon, which could not be read in this run ({}); start it, then run resume again",
            live.snapshot().monero_error.as_deref().unwrap_or("no answer")
        );
    }
    let profile = live.record().profile();
    let chain = live.snapshot();
    let again = "run resume again";
    // "N more blocks" for a relative timelock of `need` on a parent with `have` confirmations.
    let blocks = |have: u32, need: u32| need.saturating_sub(have);
    // A transaction this run handed to the network that the Electrum
    // server does not list yet: it was sent, and it needs a block.
    let sent = |what: &str| {
        format!("the {what}, broadcast in this run and not yet listed by the Electrum server, to confirm: mine-btc 1")
    };
    // RVW-6: a confirmed outcome that is not yet deep enough to close the swap.
    let deepen = |what: &str, status: TxStatus| {
        let left = blocks(status.confirmations(), OUTCOME_CONFIRMATIONS).max(1);
        format!(
            "the {what} to reach {OUTCOME_CONFIRMATIONS} confirmations (it has {}): mine-btc {left}",
            status.confirmations()
        )
    };
    let lock = chain.status("lock");
    let to_cancel = blocks(lock.confirmations(), profile.cancel_timelock);
    let cancel_path = || match chain.status("cancel") {
        TxStatus::Unseen if !lock.is_seen() => {
            format!("the lock transaction to be seen by the Electrum server: {again}")
        }
        TxStatus::Unseen if to_cancel > 0 => {
            format!("the cancel timelock: {to_cancel} more Bitcoin blocks on the lock (mine-btc {to_cancel})")
        }
        TxStatus::Unseen if live.broadcasts.contains_key("cancel") => sent("cancel transaction"),
        TxStatus::Unseen => format!("the cancel transaction, which may be broadcast now: {again}"),
        TxStatus::InMempool => {
            "the cancel transaction, in the mempool, to confirm: mine-btc 1".into()
        }
        TxStatus::Confirmed(_) => {
            let refund = [chain.status("full_refund"), chain.status("partial_refund")]
                .into_iter()
                .find(|status| status.is_seen());
            match refund {
                None if live.broadcasts.contains_key("refund") => sent("refund"),
                None => format!("the refund, which may be broadcast now: {again}"),
                Some(TxStatus::InMempool) => {
                    "the refund, in the mempool, to confirm: mine-btc 1".into()
                }
                Some(status) => deepen("refund", status),
            }
        }
    };
    match &position.state {
        State::LockSigned { .. } => format!("the lock transaction to be accepted by the network: {again}"),
        State::BtcLocked
        | State::XmrCandidate { .. }
        | State::XmrSeen { .. }
        | State::XmrConfirmed { .. }
        | State::SigReady { .. }
        | State::SigSent { .. }
            if lock.confirmations() == 0 =>
        {
            "the Bitcoin lock to confirm: mine-btc 1".into()
        }
        _ if offline && needs_maker(&position.state) && !matches!(position.state, State::Punished) => cancel_path(),
        State::BtcLocked => "the maker's Monero lock and its transfer proof: about 30 s after the Bitcoin block, mine-xmr 1, and keep this command running or resume".into(),
        State::XmrCandidate { .. } | State::XmrSeen { .. } => format!(
            "the Monero lock to reach {MONERO_RELEASE_CONFIRMATIONS} confirmations, now {}: mine-xmr {}",
            chain.monero_lock_confirmations,
            MONERO_RELEASE_CONFIRMATIONS.saturating_sub(chain.monero_lock_confirmations)
        ),
        State::XmrConfirmed { .. } | State::SigReady { .. } => {
            format!("the maker to acknowledge the encrypted signature: {again}")
        }
        State::SigSent { .. } => match chain.status("redeem") {
            TxStatus::Unseen => format!("the maker's redeem transaction, not yet seen: {again}"),
            _ => "the maker's redeem transaction to confirm: mine-btc 1".into(),
        },
        State::BtcRedeemed { .. } => match &live.sweep_refused {
            Some(reason) => format!("nothing: the sweep was not built ({reason})"),
            None if chain.monero_lock_confirmations < MONERO_SPENDABLE_CONFIRMATIONS => format!(
                "the Monero lock to reach {MONERO_SPENDABLE_CONFIRMATIONS} confirmations before it can be swept, now {}: mine-xmr {}",
                chain.monero_lock_confirmations,
                MONERO_SPENDABLE_CONFIRMATIONS.saturating_sub(chain.monero_lock_confirmations)
            ),
            None => format!("the sweep to be built and signed: {again}"),
        },
        State::SweepBuilt { .. } => format!("the Monero daemon to take the sweep: {again}"),
        // RVW-8: the swap closes when the sweep is final, not at its first block.
        State::SweepPublished { .. } => {
            let have = chain.sweep_confirmations;
            let need = SWEEP_FINAL_CONFIRMATIONS;
            format!(
                "the sweep to reach {need} confirmations (it has {have}): mine-xmr {}",
                need.saturating_sub(have).max(1)
            )
        }
        State::WaitCancel | State::CancelDue | State::CancelPublished | State::Canceled | State::FullRefundPublished | State::PartialRefundPublished => {
            cancel_path()
        }
        State::PartiallyRefunded | State::WaitReclaim | State::ReclaimDue | State::ReclaimPublished => {
            let left = blocks(chain.status("partial_refund").confirmations(), profile.reclaim_timelock);
            match chain.status("reclaim") {
                TxStatus::Unseen if left > 0 => format!(
                    "the reclaim timelock: {left} more Bitcoin blocks on the partial refund (mine-btc {left})"
                ),
                TxStatus::Unseen if live.broadcasts.contains_key("reclaim") => sent("reclaim"),
                TxStatus::Unseen => format!("the reclaim, which may be broadcast now: {again}"),
                TxStatus::InMempool => "the reclaim, in the mempool, to confirm: mine-btc 1".into(),
                status @ TxStatus::Confirmed(_) => deepen("reclaim", status),
            }
        }
        State::EarlyRefundSeen => match chain.status("early_refund") {
            status @ TxStatus::Confirmed(_) => deepen("maker's early refund", status),
            _ => "the maker's early refund to confirm: mine-btc 1".into(),
        },
        State::WithholdSeen => "the maker's withhold transaction to confirm: mine-btc 1".into(),
        State::MercySeen => match chain.status("mercy") {
            status @ TxStatus::Confirmed(_) => deepen("maker's mercy transaction", status),
            _ => "the maker's mercy transaction to confirm: mine-btc 1".into(),
        },
        State::Punished => "the maker: the swap was punished, and only the maker's answer to a cooperative redeem request can still release the Monero. Run resume to ask again.".into(),
        State::Withheld => "the maker: it withheld the deposit and may or may not return it with a mercy transaction. Run resume to look again.".into(),
        other => format!("nothing this harness can do in state {}", state_name(other)),
    }
}

/// Polls until the swap is finished, stopped, out of wait budget, or in
/// need of the maker.
pub async fn run(
    live: &mut Live,
    policy: &TakerPolicy,
    position: &mut Position,
    options: &RunOptions,
) -> Result<Outcome, StoreError> {
    let record = live.record.clone();
    let dir = live.dir.clone();
    let mut journal =
        CheckpointJournal::open(&dir, &record, &position.state, &position.progress, true)?;
    run_with_wallet_journal(live, policy, position, options, &mut journal).await
}

/// Drive the same state machine with an external wallet's durable journal.
pub async fn run_with_wallet_journal(
    live: &mut Live,
    policy: &TakerPolicy,
    position: &mut Position,
    options: &RunOptions,
    journal: &mut impl crate::driver::Journal<Error = StoreError>,
) -> Result<Outcome, StoreError> {
    let record = live.record.clone();
    // FSM-55: every run starts by resuming.
    Box::pin(advance(
        &record,
        policy,
        journal,
        live,
        position,
        Event::Resumed,
    ))
    .await?;
    let deadline = Instant::now() + options.wait;
    let mut last_state = String::new();
    let outcome = loop {
        Box::pin(live.tick_with_journal(journal, policy, position)).await?;
        // Test hook: a killed process does nothing more.
        if live.crashed {
            break Outcome::Waiting;
        }
        let name = state_name(&position.state);
        if name != last_state {
            live.log.info(format!("state: {name}"));
            last_state.clone_from(&name);
        }
        if position.state.is_terminal() {
            break Outcome::Completed;
        }
        if options.stop_after.as_deref() == Some(kebab(&name).as_str()) {
            break Outcome::Stopped;
        }
        // FSM-14: one pass per run in the states that depend on the maker.
        let pass_over = match position.state {
            State::Punished => {
                live.offline || (live.redeem_pass_over && live.pending_redeem.is_none())
            }
            State::Withheld => true,
            _ => false,
        };
        // RVW-6: while the punish or the withhold is not deep enough to be
        // the outcome, the pass is not the end: a reorganization that
        // removes it puts the refund or the reclaim back in reach.
        if pass_over && !outcome_is_provisional(policy, &position.state, &live.last_view) {
            break Outcome::NeedsMaker;
        }
        if Instant::now() >= deadline {
            break Outcome::Waiting;
        }
        tokio::time::sleep(options.poll).await;
    };
    // Nothing is left open when the command returns.
    live.disconnect().await;
    Ok(outcome)
}
