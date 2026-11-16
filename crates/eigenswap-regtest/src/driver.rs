//! The driver around `eigenswap_core::machine::step`.
//!
//! [`advance`] is the whole discipline of FSM-9, FSM-10 and FSM-15 in one
//! place: compute the transition, write the next state and read it back,
//! and only then release and perform its effects. Events produced by
//! effects go through the same path, in order.
//!
//! [`Live`] performs effects against the regtest environment and feeds the
//! machine what it observes: the chains, the maker's transfer proof, the
//! results of verification and delivery.

use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    future::Future,
    sync::Arc,
    time::Duration,
};

use eigenswap_core::{
    bitcoin::{
        graph::TxKind,
        tx::{Transaction, Txid},
    },
    machine::{
        step, BitcoinView, Effect, Event, MoneroLockRef, Observation, Progress, State, SwapRecord,
        TakerPolicy, TxStatus, WriteAcknowledged,
    },
    monero::{confirmations, LockEvidence, LockTransactionBytes, VerifiedLock},
    params::MONERO_RELEASE_CONFIRMATIONS,
};
use eigenswap_net::{
    client::MakerClient,
    connection::{PendingTransferProof, TransferProofs},
    identity::NetworkIdentity,
    provider::{DirectAllowance, DirectTcp},
    target::AddressSource,
    transport::DialPlan,
};
use serde_json::{json, Value};

use crate::{
    guard::Environment,
    hex,
    log::{now_secs, Log},
    store::{write_json, StoreError, SwapDir},
};

/// Where a state is made durable before its effects are performed (FSM-10).
pub trait Journal {
    /// Writes the entry and reads it back. Returns only when it is durable.
    fn persist(&mut self, state: &State, progress: &Progress) -> Result<(), StoreError>;
}

impl Journal for SwapDir {
    fn persist(&mut self, state: &State, progress: &Progress) -> Result<(), StoreError> {
        self.append_state(state, progress).map(|_| ())
    }
}

/// Performs effects. Returns the events an effect produced at once.
pub trait Actions {
    /// Performs one effect. Every effect is safe to repeat (FSM-54).
    fn perform(&mut self, effect: Effect) -> impl Future<Output = Vec<Event>> + Send;
}

/// The durable position of a swap.
#[derive(Clone, Debug)]
pub struct Position {
    /// The current state.
    pub state: State,
    /// The progress stored with it.
    pub progress: Progress,
}

/// The name of a state, as it appears in output and in `--stop-after`.
#[must_use]
pub fn state_name(state: &State) -> String {
    format!("{state:?}")
        .chars()
        .take_while(char::is_ascii_alphanumeric)
        .collect()
}

/// `BtcLocked` as `btc-locked`.
#[must_use]
pub fn kebab(name: &str) -> String {
    let mut out = String::new();
    for (index, character) in name.chars().enumerate() {
        if character.is_ascii_uppercase() && index > 0 {
            out.push('-');
        }
        out.push(character.to_ascii_lowercase());
    }
    out
}

/// Feeds one event to the machine and everything that follows from it.
///
/// For each transition: the next state is written and read back, then the
/// transition is committed, then its effects are performed, in that order
/// and never in another (FSM-10, FSM-15). A failed write stops everything:
/// no effect of an unwritten state is ever performed.
pub async fn advance<J: Journal, A: Actions>(
    record: &SwapRecord,
    policy: &TakerPolicy,
    journal: &mut J,
    actions: &mut A,
    position: &mut Position,
    event: Event,
) -> Result<(), StoreError> {
    let mut queue = VecDeque::from([event]);
    while let Some(event) = queue.pop_front() {
        let transition = step(record, policy, &position.progress, &position.state, &event);
        journal.persist(transition.next_state(), &transition.next_progress())?;
        let (state, progress, effects) =
            transition.commit(WriteAcknowledged::state_was_written_and_read_back());
        position.state = state;
        position.progress = progress;
        for effect in effects {
            queue.extend(actions.perform(effect).await);
        }
    }
    Ok(())
}

/// What the chains looked like at the last poll, for output.
#[derive(Clone, Debug, Default)]
pub struct Snapshot {
    /// Bitcoin tip height.
    pub bitcoin_tip: u32,
    /// Status of each transaction of the graph that has been seen.
    pub transactions: BTreeMap<&'static str, (Txid, TxStatus)>,
    /// Number of Monero blocks.
    pub monero_height: u64,
    /// Confirmations of the Monero lock candidate.
    pub monero_lock_confirmations: u64,
}

fn status_text(status: TxStatus) -> String {
    match status {
        TxStatus::Unseen => "unseen".into(),
        TxStatus::InMempool => "in mempool".into(),
        TxStatus::Confirmed(count) => format!("{count} confirmations"),
    }
}

impl Snapshot {
    fn json(&self) -> Value {
        json!({
            "bitcoin_tip_height": self.bitcoin_tip,
            "transactions": self.transactions.iter().map(|(name, (txid, status))| {
                ((*name).to_owned(), json!({"txid": txid.to_string(), "status": status_text(*status)}))
            }).collect::<serde_json::Map<_, _>>(),
            "monero_height": self.monero_height,
            "monero_lock_confirmations": self.monero_lock_confirmations,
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

/// The Monero transaction whose confirmations the machine needs: the
/// candidate while it is being verified and delivered against, and the
/// lock to sweep once the maker's share is known (XMR-73, XMR-84).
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
    client: Option<MakerClient>,
    proofs: Option<TransferProofs>,
    pending_proof: Option<PendingTransferProof>,
    last_dial: Option<tokio::time::Instant>,
    pending_verify: Option<[u8; 32]>,
    pending_encsig: Option<Vec<u8>>,
    pending_redeem: Option<Vec<u8>>,
    sweep_requested: Option<Option<MoneroLockRef>>,
    control_proof: Option<Value>,
    notices: Vec<String>,
    broadcasts: BTreeMap<&'static str, Transaction>,
    snapshot: Snapshot,
    last_chain_log: String,
}

impl Live {
    /// A live backend for the swap stored in `dir`.
    #[must_use]
    pub fn new(
        env: Environment,
        record: SwapRecord,
        dir: SwapDir,
        log: Arc<Log>,
        identity: NetworkIdentity,
        offline: bool,
    ) -> Self {
        Self {
            env,
            record,
            dir,
            log,
            identity,
            offline,
            client: None,
            proofs: None,
            pending_proof: None,
            last_dial: None,
            pending_verify: None,
            pending_encsig: None,
            pending_redeem: None,
            sweep_requested: None,
            control_proof: None,
            notices: Vec::new(),
            broadcasts: BTreeMap::new(),
            snapshot: Snapshot::default(),
            last_chain_log: String::new(),
        }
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

    /// Hands the transaction to the network; a transaction the server
    /// already knows counts as handed over.
    async fn broadcast(&mut self, name: &'static str, transaction: Transaction) -> bool {
        let txid = transaction.txid();
        self.broadcasts.insert(name, transaction.clone());
        match self.env.electrum.broadcast(&transaction).await {
            Ok(()) => {
                self.log.info(format!("broadcast {name} {txid}: accepted"));
                true
            }
            Err(error) => {
                // A refusal is normal when the transaction is already in a
                // block or in the mempool; ask the server whether it has it.
                let known = self.env.electrum.transaction(&txid).await.is_ok();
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
        if self
            .client
            .as_ref()
            .is_some_and(|client| client.connection().closed_reason().is_none())
        {
            return;
        }
        // Redial at most every five seconds (NET-33, NET-34).
        if self
            .last_dial
            .is_some_and(|at| at.elapsed() < Duration::from_secs(5))
        {
            return;
        }
        self.last_dial = Some(tokio::time::Instant::now());
        let maker = self.env.endpoints.maker.address();
        let address = match maker.ip() {
            std::net::IpAddr::V4(ip) => format!("/ip4/{ip}/tcp/{}", maker.port()),
            std::net::IpAddr::V6(ip) => format!("/ip6/{ip}/tcp/{}", maker.port()),
        };
        let Ok(address) = address.parse() else {
            return;
        };
        let plan = DialPlan {
            provider: Arc::new(DirectTcp::allowed(DirectAllowance::PeerLearnsUserAddress)),
            requirements: Vec::new(),
            address,
            expected_peer: self.env.endpoints.maker_peer,
            source: AddressSource::User,
            upgrade_timeout: None,
        };
        // NET-21, FSM-60: the identity of the setup, on every connection.
        match MakerClient::connect(&plan, &self.identity).await {
            Ok(mut client) => {
                self.log.info(format!(
                    "connected to the maker as {}",
                    self.identity.peer_id()
                ));
                self.proofs = client.take_transfer_proofs();
                self.client = Some(client);
            }
            Err(error) => self
                .log
                .warn(format!("could not connect to the maker: {error}")),
        }
    }

    /// A transfer proof from the maker, if one is waiting (FSM-61, FSM-63).
    async fn intake(&mut self) -> Option<Event> {
        let proofs = self.proofs.as_mut()?;
        let pending = tokio::time::timeout(Duration::from_millis(20), proofs.next())
            .await
            .ok()??;
        let ours = pending.request().swap_id == *self.record.swap_id()
            && *pending.peer() == self.env.endpoints.maker_peer;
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
            from_maker_of_this_swap: ours,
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

    /// Verifies the candidate with this swap's own keys (FSM-30, FSM-64).
    async fn verify(&mut self) -> Option<Event> {
        let hash = self.pending_verify?;
        let (raw, height, version, untrusted) = self.fetch_monero(&hash).await?;
        let verdict = self.record.verify_monero_lock(&LockEvidence {
            candidate_txid: hash,
            transaction: LockTransactionBytes::Full(&raw),
            source_flagged_untrusted: untrusted,
            block_hardfork_version: version,
            earlier_output_keys: &[],
        });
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
    async fn observe(&mut self, position: &Position) -> Result<Observation, String> {
        let tip = self
            .env
            .electrum
            .tip_height()
            .await
            .map_err(|error| error.to_string())?;
        // Every script of the graph that holds a shared output: the lock
        // output, the cancel output and the deposit output.
        let graph = self.record.graph();
        let mut scripts: Vec<Vec<u8>> = vec![graph.shared().script_pubkey().to_vec()];
        for template in graph.templates() {
            for output in &template.unsigned().outputs {
                let shared_form = output.script_pubkey.len() == 34
                    && output.script_pubkey.starts_with(&[0x00, 0x20]);
                if shared_form && !scripts.contains(&output.script_pubkey) {
                    scripts.push(output.script_pubkey.clone());
                }
            }
        }
        let mut seen: HashMap<Txid, Option<u32>> = HashMap::new();
        for script in &scripts {
            for entry in self
                .env
                .electrum
                .history(script)
                .await
                .map_err(|error| error.to_string())?
            {
                seen.insert(entry.txid, entry.height);
            }
        }
        let status = |txid: &Txid| match seen.get(txid) {
            None => TxStatus::Unseen,
            Some(None) => TxStatus::InMempool,
            Some(Some(height)) => {
                TxStatus::Confirmed(tip.saturating_sub(*height).saturating_add(1))
            }
        };
        let mut transactions = BTreeMap::new();
        let lock_txid = self.record.signed_lock().txid();
        transactions.insert("lock", (lock_txid, status(&lock_txid)));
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
        let mut monero_height = self.snapshot.monero_height;
        let mut monero_lock_confirmations = 0;
        if let Some(hash) = candidate(position) {
            let info = self
                .env
                .monerod
                .info()
                .await
                .map_err(|error| error.to_string())?;
            monero_height = info.height;
            if let Ok(Some(found)) = self.env.monerod.transaction(&hash).await {
                monero_lock_confirmations =
                    confirmations(info.height.saturating_sub(1), found.block_height);
            }
        }
        let snapshot = Snapshot {
            bitcoin_tip: tip,
            transactions,
            monero_height,
            monero_lock_confirmations,
        };
        // Logged when it changes, so a transcript shows what the machine saw.
        let text = snapshot.json().to_string();
        if text != self.last_chain_log {
            self.log.info(format!("chain: {text}"));
            self.last_chain_log = text;
        }
        self.snapshot = snapshot;
        Ok(Observation {
            now_secs: now_secs(),
            bitcoin,
            monero_lock_confirmations,
            sweep_confirmations: 0,
        })
    }

    /// The Monero sweep is not built by this harness. In its place: show
    /// that the joint spend key controls the verified lock output (XMR-80,
    /// XMR-83) and store that result.
    ///
    /// SPEC-GAP(XMR-83): the swap therefore rests in `BtcRedeemed`; the
    /// Monero stays in the joint output until a sweep is built from the data
    /// directory. See QUESTIONS.md, round four, H1.
    async fn prove_control(&mut self, position: &Position) {
        let (Some(requested), State::BtcRedeemed { maker_share, .. }) =
            (self.sweep_requested, &position.state)
        else {
            return;
        };
        let reference = requested.or(position
            .progress
            .verified_lock
            .map(MoneroLockRef::VerifiedByTaker));
        let hash = match reference {
            Some(MoneroLockRef::VerifiedByTaker(lock)) => lock.txid,
            Some(MoneroLockRef::ClaimedByMaker(hash)) => hash,
            None => {
                self.log.warn("the maker's key share is known but no Monero lock transaction is; a chain scan from the restore height would be needed (XMR-62), which this harness does not do");
                self.sweep_requested = None;
                return;
            }
        };
        let Some((raw, height, version, untrusted)) = self.fetch_monero(&hash).await else {
            return;
        };
        let evidence = LockEvidence {
            candidate_txid: hash,
            transaction: LockTransactionBytes::Full(&raw),
            source_flagged_untrusted: untrusted,
            block_hardfork_version: version,
            earlier_output_keys: &[],
        };
        // XMR-108: a transaction only the maker named is verified first.
        let verified: Result<VerifiedLock, String> = match reference {
            Some(MoneroLockRef::VerifiedByTaker(lock)) => Ok(lock),
            _ => self
                .record
                .verify_monero_lock(&evidence)
                .map_err(|refusal| refusal.to_string()),
        };
        let outcome = verified.and_then(|lock| {
            self.record
                .check_lock_output_control(maker_share, &lock, &evidence)
                .map(|()| lock)
                .map_err(|refusal| refusal.to_string())
        });
        let proof = match outcome {
            Ok(lock) => {
                if let Ok(spend_key) = self.record.spend_key(maker_share) {
                    self.log
                        .secret("joint Monero spend key (little-endian hex)", || {
                            hex::encode(&*spend_key.to_le_bytes())
                        });
                }
                json!({
                    "controls_lock_output": true,
                    "monero_lock_txid": hex::encode(&lock.txid),
                    "monero_lock_block": height,
                    "output_index": lock.output_index,
                    "output_key": hex::encode(&lock.output_key),
                    "amount_piconero": lock.amount,
                    "joint_spend_public": hex::encode(self.record.joint_keys().spend_public()),
                    "joint_view_public": hex::encode(self.record.joint_keys().view_public()),
                    "sweep": "not built by this harness",
                })
            }
            Err(reason) => json!({"controls_lock_output": false, "reason": reason}),
        };
        self.log
            .info(format!("control of the Monero lock output: {proof}"));
        if let Err(error) = write_json(&self.dir.path("control-proof.json"), &proof) {
            self.log.warn(error.to_string());
        }
        self.control_proof = Some(proof);
        self.sweep_requested = None;
    }

    /// One round: connect, take what the maker sent, verify, observe,
    /// deliver. Each event goes through [`advance`].
    pub async fn tick(
        &mut self,
        policy: &TakerPolicy,
        position: &mut Position,
    ) -> Result<(), StoreError> {
        let record = self.record.clone();
        let mut dir = self.dir.clone();
        self.connect(&position.state).await;
        if let Some(event) = self.intake().await {
            advance(&record, policy, &mut dir, self, position, event).await?;
        }
        if let Some(event) = self.verify().await {
            advance(&record, policy, &mut dir, self, position, event).await?;
        }
        match self.observe(position).await {
            Ok(observation) => {
                advance(
                    &record,
                    policy,
                    &mut dir,
                    self,
                    position,
                    Event::Observed(observation),
                )
                .await?;
            }
            Err(error) => self
                .log
                .warn(format!("chain observation failed, will retry: {error}")),
        }
        // FSM-68, FSM-71: the same bytes on every attempt, until acknowledged.
        if !matches!(position.state, State::SigReady { .. }) {
            self.pending_encsig = None;
        }
        if let (Some(request), Some(client)) = (self.pending_encsig.clone(), self.client.as_mut()) {
            match client.send_encrypted_signature(&request).await {
                Ok(()) => {
                    self.log
                        .info("encrypted signature acknowledged by the maker");
                    self.pending_encsig = None;
                    advance(
                        &record,
                        policy,
                        &mut dir,
                        self,
                        position,
                        Event::EncryptedSignatureAcknowledged,
                    )
                    .await?;
                }
                Err(error) => self.log.warn(format!(
                    "encrypted signature not delivered, will retry: {error}"
                )),
            }
        }
        if let (Some(request), Some(client)) = (self.pending_redeem.take(), self.client.as_mut()) {
            match client.request_cooperative_redeem(&request).await {
                Ok(response) => {
                    self.log
                        .info(format!("cooperative redeem answer: {response:?}"));
                    advance(
                        &record,
                        policy,
                        &mut dir,
                        self,
                        position,
                        Event::CooperativeRedeem(response),
                    )
                    .await?;
                }
                Err(error) => self
                    .log
                    .warn(format!("cooperative redeem request failed: {error}")),
            }
        }
        self.prove_control(position).await;
        Ok(())
    }

    /// What a command reports about the swap.
    #[must_use]
    pub fn report(&self, position: &Position) -> Value {
        let returned = |name: &str| {
            self.broadcasts.get(name).map(|transaction| {
                json!({
                    "txid": transaction.txid().to_string(),
                    "outputs_sat": transaction.outputs.iter().map(|output| output.value).collect::<Vec<_>>(),
                })
            })
        };
        json!({
            "swap_id": format!("{:?}", self.record.swap_id()),
            "state": state_name(&position.state),
            "terminal": position.state.is_terminal(),
            "signature_released": position.progress.signature_released,
            "monero_lock_verified": position.progress.verified_lock.map(|lock| hex::encode(&lock.txid)),
            "chain": self.snapshot.json(),
            "control_proof": self.control_proof,
            "broadcast_this_run": {
                "lock": returned("lock"), "cancel": returned("cancel"),
                "refund": returned("refund"), "reclaim": returned("reclaim"),
            },
            "notices": self.notices,
        })
    }

    /// Whether control of the Monero output was shown in this run.
    #[must_use]
    pub fn control_proven(&self) -> bool {
        self.control_proof
            .as_ref()
            .is_some_and(|proof| proof["controls_lock_output"] == json!(true))
    }

    /// Observes the chains for `status` without stepping the machine.
    pub async fn observe_only(&mut self, position: &Position) -> Result<(), String> {
        self.observe(position).await.map(|_| ())
    }
}

impl Actions for Live {
    async fn perform(&mut self, effect: Effect) -> Vec<Event> {
        // The variant name only: effects can carry transactions and requests.
        let name: String = format!("{effect:?}")
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        self.log.info(format!("effect: {name}"));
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
            // Verification, delivery and the control proof run in `tick`,
            // once per round, so a repeated request cannot spin.
            Effect::VerifyMoneroLock { tx_hash } => self.pending_verify = Some(tx_hash),
            Effect::SendEncryptedSignature(request) => self.pending_encsig = Some(request),
            Effect::RequestCooperativeRedeem(request) => self.pending_redeem = Some(request),
            Effect::BuildSweep { lock_tx } => self.sweep_requested = Some(lock_tx),
            Effect::PublishSweep(_) => {}
            Effect::FetchRedeem(txid) => match self.env.electrum.transaction(&txid).await {
                Ok(transaction) => {
                    self.log.info(format!("fetched the maker's redeem {txid}"));
                    return vec![Event::RedeemCandidate(transaction)];
                }
                Err(error) => self
                    .log
                    .warn(format!("could not fetch redeem {txid}: {error}")),
            },
            Effect::Notify(notice) => {
                self.log.warn(format!("notice: {notice:?}"));
                self.notices.push(format!("{notice:?}"));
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
    /// The maker's key share is recovered and control of the Monero output
    /// is shown; the sweep is not built by this harness.
    ShareRecovered,
    /// The state named by `--stop-after` was reached.
    Stopped,
    /// The wait budget ran out; `resume` continues.
    Waiting,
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

/// What the swap is waiting for, in the operator's terms.
#[must_use]
pub fn waiting_for(live: &Live, position: &Position, offline: bool) -> String {
    let profile = live.record().profile();
    let confirmations = |name: &str| {
        live.snapshot()
            .transactions
            .get(name)
            .map_or(0, |(_, status)| status.confirmations())
    };
    let lock = confirmations("lock");
    let to_cancel = profile.cancel_timelock.saturating_sub(lock);
    let cancel_hint = format!(
        "the cancel timelock expires in {to_cancel} more Bitcoin blocks (mine-btc {to_cancel})"
    );
    match &position.state {
        State::LockSigned { .. } => "the lock transaction to be accepted by the network".into(),
        State::BtcLocked if lock == 0 => "the Bitcoin lock to confirm: mine-btc 1".into(),
        State::BtcLocked | State::WaitCancel if (offline || matches!(position.state, State::WaitCancel)) && to_cancel == 0 => {
            "the cancel transaction to be broadcast: run resume again".into()
        }
        State::BtcLocked if offline => cancel_hint,
        State::BtcLocked => "the maker's Monero lock and its transfer proof: mine-xmr 1, and keep this command running or resume".into(),
        State::XmrCandidate { .. } | State::XmrSeen { .. } => format!(
            "the Monero lock to reach {MONERO_RELEASE_CONFIRMATIONS} confirmations, now {}: mine-xmr {}",
            live.snapshot().monero_lock_confirmations,
            MONERO_RELEASE_CONFIRMATIONS.saturating_sub(live.snapshot().monero_lock_confirmations)
        ),
        State::XmrConfirmed { .. } | State::SigReady { .. } => "delivery of the encrypted signature to the maker".into(),
        State::SigSent { .. } => "the maker's redeem transaction: mine-btc 1".into(),
        State::WaitCancel => cancel_hint,
        State::CancelDue | State::CancelPublished => "the cancel transaction to confirm: mine-btc 1".into(),
        State::Canceled | State::FullRefundPublished | State::PartialRefundPublished => "the refund to confirm: mine-btc 1".into(),
        State::PartiallyRefunded | State::WaitReclaim | State::ReclaimDue => format!(
            "the reclaim timelock of {} blocks on the partial refund: mine-btc {}",
            profile.reclaim_timelock, profile.reclaim_timelock
        ),
        State::ReclaimPublished => "the reclaim to confirm: mine-btc 1".into(),
        other => format!("nothing this harness can do in state {}", state_name(other)),
    }
}

/// Polls until the swap is finished, stopped or the wait budget is used up.
pub async fn run(
    live: &mut Live,
    policy: &TakerPolicy,
    position: &mut Position,
    options: &RunOptions,
) -> Result<Outcome, StoreError> {
    let record = live.record.clone();
    let mut dir = live.dir.clone();
    // FSM-55: every run starts by resuming.
    advance(&record, policy, &mut dir, live, position, Event::Resumed).await?;
    let deadline = tokio::time::Instant::now() + options.wait;
    let mut last_state = String::new();
    loop {
        live.tick(policy, position).await?;
        let name = state_name(&position.state);
        if name != last_state {
            live.log.info(format!("state: {name}"));
            last_state.clone_from(&name);
        }
        if position.state.is_terminal() {
            return Ok(Outcome::Completed);
        }
        if options.stop_after.as_deref() == Some(kebab(&name).as_str()) {
            return Ok(Outcome::Stopped);
        }
        if matches!(position.state, State::BtcRedeemed { .. }) && live.control_proof.is_some() {
            return Ok(Outcome::ShareRecovered);
        }
        if tokio::time::Instant::now() >= deadline {
            return Ok(Outcome::Waiting);
        }
        tokio::time::sleep(options.poll).await;
    }
}
