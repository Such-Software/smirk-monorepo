//! The taker state machine after setup (FSM), as a pure transition function.
//!
//! [`step`] takes the durable [`SwapRecord`], the current [`State`] and one
//! [`Event`], and returns a [`Transition`]: the next state and the effects to
//! perform. It performs nothing itself, reads no clock and no chain: times,
//! confirmation counts and peer messages arrive inside events.
//!
//! Persistence is expressed in types. The effects of a transition can only
//! be taken out with a [`WriteAcknowledged`] token, whose single constructor
//! states the obligation: the next state was appended to the log and read
//! back (FSM-9, FSM-10, FSM-15). The three "persist first" cases of FSM-54
//! follow from that rule, because the thing to persist is part of the state
//! the effect is attached to: the broadcast flag (FSM-20), the released
//! adaptor signature (FSM-72) and the signed sweep (FSM-39).
//!
//! Facts that outlive a state, the verified Monero lock and whether the
//! adaptor signature was released, travel in [`Progress`], which is stored
//! with every state.
//!
//! The machine is chain-first (FSM-57): every observation is evaluated
//! against the whole set of transactions possible in the current state, so
//! a restart needs no special path beyond [`Event::Resumed`].
//!
//! Not implemented here, both optional for interoperability: Hermes delivery
//! (FSM-86 to FSM-95) and the Apollo backup (FSM-96 to FSM-101). Delivery of
//! the adaptor signature is over the peer protocol only.

use crate::{
    bitcoin::{
        extract::{extract_maker_share, ExtractError},
        fees::FeeSchedule,
        graph::{GraphError, GraphParams, TransactionGraph, TxKind},
        lock::LockRefusal,
        script::{ScriptError, ScriptPubkey},
        timelock::{blocks_left, is_expired},
        tx::{OutPoint, Transaction, Txid},
    },
    crypto::{adaptor::EncryptedSignature, ecdsa::Signature},
    keys::{
        BitcoinSecretKey, CrossCurveSecret, JointMoneroKeys, KeyError, MakerSpendShare,
        MoneroPublicShare, MoneroSpendKey, MoneroViewKey, PeerIdentity, SecpPublicKey, SwapId,
    },
    monero::{
        check_output_control, verify_lock, ControlRefusal, LockEvidence, MoneroLockRefusal,
        VerifiedLock,
    },
    params::{
        NetworkProfile, BITCOIN_FINALITY_CONFIRMATIONS, DELIVERY_SOFT_MARGIN_EXTRA_BLOCKS,
        MAKER_REDEEM_MARGIN_BLOCKS, MONERO_RELEASE_CONFIRMATIONS, MONERO_SPENDABLE_CONFIRMATIONS,
        OUTCOME_CONFIRMATIONS, REDEEM_HOLD_END_BLOCKS, REFUND_CANCEL_DEPTH_AFTER_RELEASE,
        REFUND_CANCEL_DEPTH_DEFAULT, REFUND_EMERGENCY_BLOCKS, REFUND_SEQUENCE,
        SWEEP_FINAL_CONFIRMATIONS, SWEEP_REBUILD_AFTER_BLOCKS, WAKE_MARGIN_BLOCKS,
    },
    setup::{CommittedSetup, RefundSignatures, SetupTerms, TakerSecrets},
    wire::post_setup::{
        encode_cooperative_redeem_request, encode_encrypted_signature_request,
        CooperativeRedeemResponse, RejectReason, TransferProof,
    },
};

// ---------------------------------------------------------------------------
// The durable swap record (FSM-8, SET-73, BTC-34, XMR-18)
// ---------------------------------------------------------------------------

/// A refusal to form the swap record, at setup or when it is loaded again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum RecordRefusal {
    /// BTC-17, BTC-97: the signed lock transaction is not the one sent in setup.
    #[error(transparent)]
    Lock(#[from] LockRefusal),
    /// BTC-92, SET-73: a stored address is not usable on the swap's network.
    #[error(transparent)]
    Address(#[from] ScriptError),
    /// XMR-24, SET-73: the stored view key and key shares do not form a lock address.
    #[error(transparent)]
    Keys(#[from] KeyError),
    /// BTC-18, BTC-34, XMR-50: the record cannot produce a transaction the
    /// taker needs to cancel, refund, reclaim or redeem, for example because
    /// the secrets are not the ones the setup was run with.
    #[error("refused (BTC-18, BTC-34): the swap record cannot complete its own transactions: {0}")]
    Unusable(GraphError),
    /// RVW-16, FSM-8: the maker's address or the provider identifier is
    /// empty, too long or holds control characters.
    #[error("refused (RVW-16): the maker endpoint cannot be stored: {0}")]
    Endpoint(&'static str),
}

/// Who the maker is and how it was reached at setup (RVW-16, FSM-8): the
/// peer identity the connection authenticated as, the address dialed and
/// the identifier of the stream provider that carried it.
///
/// The peer identity is what every post-setup message is checked against
/// (FSM-63). The address and the provider are what a later connection for
/// this swap uses: a swap is not moved to another provider behind the
/// user's back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MakerEndpoint {
    peer: PeerIdentity,
    address: String,
    provider: String,
}

impl MakerEndpoint {
    /// Longest address text stored. A multiaddr with an onion host is far below this.
    pub const MAX_ADDRESS_LEN: usize = 512;
    /// Longest provider identifier stored.
    pub const MAX_PROVIDER_LEN: usize = 64;

    /// Forms the endpoint from what the connection of the setup was made
    /// with. Refuses empty, oversized or unprintable text, so the stored
    /// record stays bounded and can be shown.
    pub fn new(peer: PeerIdentity, address: &str, provider: &str) -> Result<Self, RecordRefusal> {
        let printable = |text: &str| !text.chars().any(char::is_control);
        if address.is_empty() || address.len() > Self::MAX_ADDRESS_LEN || !printable(address) {
            return Err(RecordRefusal::Endpoint(
                "the address dialed is empty, longer than 512 bytes or not printable",
            ));
        }
        if provider.is_empty() || provider.len() > Self::MAX_PROVIDER_LEN || !printable(provider) {
            return Err(RecordRefusal::Endpoint(
                "the provider identifier is empty, longer than 64 bytes or not printable",
            ));
        }
        Ok(Self {
            peer,
            address: address.to_owned(),
            provider: provider.to_owned(),
        })
    }

    /// The peer identity the maker authenticated as (NET-22).
    #[must_use]
    pub const fn peer(&self) -> &PeerIdentity {
        &self.peer
    }

    /// The address that was dialed, as text.
    #[must_use]
    pub fn address(&self) -> &str {
        &self.address
    }

    /// The identifier of the stream provider that carried the connection.
    #[must_use]
    pub fn provider(&self) -> &str {
        &self.provider
    }
}

/// The stored fields of a swap record: exactly what SET-73, BTC-34 and
/// XMR-18 list. Everything else in a [`SwapRecord`] is derived from these.
#[derive(Clone, Debug)]
pub(crate) struct RecordParts {
    pub(crate) swap_id: SwapId,
    pub(crate) maker: MakerEndpoint,
    pub(crate) profile: NetworkProfile,
    pub(crate) bitcoin_key: BitcoinSecretKey,
    pub(crate) spend_share: CrossCurveSecret,
    pub(crate) maker_key: SecpPublicKey,
    pub(crate) maker_share_secp: SecpPublicKey,
    pub(crate) maker_share_ed25519: MoneroPublicShare,
    pub(crate) view_key: MoneroViewKey,
    pub(crate) lock_outpoint: OutPoint,
    pub(crate) lock_amount: u64,
    pub(crate) deposit: u64,
    pub(crate) fees: FeeSchedule,
    pub(crate) redeem_address: String,
    pub(crate) punish_address: String,
    pub(crate) refund_address: String,
    pub(crate) signed_lock: Transaction,
    pub(crate) cancel_sig: Signature,
    pub(crate) refund: RefundSignatures,
    pub(crate) xmr_amount: u64,
    pub(crate) monero_scan_start_height: u64,
    pub(crate) publish_deadline_secs: u64,
}

/// Everything needed to cancel, refund, reclaim, redeem and identify the
/// swap without the maker's help (FSM-8, SET-73, BTC-34, XMR-18).
///
/// It can only be formed from a [`CommittedSetup`], or loaded from bytes a
/// record wrote (`crate::persist`), so it exists only for a swap whose every
/// setup check passed and whose persistence the maker confirmed (SET-72
/// rules 1 and 2). It must be written and read back before the first
/// transition's effects are taken (FSM-9).
#[derive(Clone, Debug)]
pub struct SwapRecord {
    parts: RecordParts,
    joint: JointMoneroKeys,
    graph: TransactionGraph,
}

impl SwapRecord {
    /// Forms the record after the persistence confirmation was read.
    ///
    /// `signed_lock` is checked once more against the transaction sent in
    /// setup (BTC-17, BTC-97). `monero_scan_start_height` is the Monero chain
    /// tip recorded before any broadcast (XMR-26, FSM-22). The publish
    /// deadline is half the maker's lock-mempool timeout after the
    /// confirmation (SET-74).
    ///
    /// `maker` is the endpoint of the connection the setup ran on (RVW-16):
    /// the networking layer hands it out from an authenticated connection.
    pub fn new(
        setup: &CommittedSetup,
        terms: &SetupTerms,
        secrets: &TakerSecrets<'_>,
        maker: MakerEndpoint,
        signed_lock: Transaction,
        intended_lock_fee: u64,
        monero_scan_start_height: u64,
    ) -> Result<Self, RecordRefusal> {
        setup
            .plan()
            .lock()
            .check_signed(&signed_lock, intended_lock_fee)?;
        let message1 = setup.message1();
        let (redeem_address, punish_address) = message1.maker_addresses();
        Self::from_parts(RecordParts {
            swap_id: *terms.swap_id(),
            maker,
            profile: *terms.profile(),
            bitcoin_key: secrets.bitcoin.clone(),
            spend_share: secrets.spend_share.clone(),
            maker_key: *message1.maker_key(),
            maker_share_secp: *message1.maker_share_secp(),
            maker_share_ed25519: *message1.maker_share_ed25519(),
            view_key: message1.joint_keys().view_private().clone(),
            lock_outpoint: setup.plan().lock().outpoint(),
            lock_amount: terms.btc(),
            deposit: message1.deposit(),
            fees: *message1.fees(),
            redeem_address: redeem_address.to_owned(),
            punish_address: punish_address.to_owned(),
            refund_address: terms.refund_address().to_owned(),
            signed_lock,
            cancel_sig: setup.message3().cancel_sig().clone(),
            refund: setup.message3().refund().clone(),
            xmr_amount: message1.offered_xmr().piconero(),
            monero_scan_start_height,
            publish_deadline_secs: setup.publish_deadline_secs(terms.profile()),
        })
    }

    /// Derives the graph and the joint keys from the stored fields and
    /// proves the record usable: every transaction the taker may later need
    /// is completed once, from the record alone (BTC-18, XMR-50, FSM-9).
    ///
    /// This is the one way a record comes into being, at setup and on load,
    /// so a record that was damaged in storage is refused instead of
    /// failing at the moment the refund is due.
    pub(crate) fn from_parts(parts: RecordParts) -> Result<Self, RecordRefusal> {
        let joint = JointMoneroKeys::from_view_key(
            &parts.maker_share_ed25519,
            &parts.spend_share.public_ed25519(),
            &parts.view_key,
        )?;
        let script = |address: &str| ScriptPubkey::from_address(address, &parts.profile);
        let graph = TransactionGraph::build(&GraphParams {
            profile: parts.profile,
            maker_key: parts.maker_key,
            taker_key: parts.bitcoin_key.public_key(),
            lock_outpoint: parts.lock_outpoint,
            lock_amount: parts.lock_amount,
            deposit: parts.deposit,
            fees: parts.fees,
            redeem_script: script(&parts.redeem_address)?,
            punish_script: script(&parts.punish_address)?,
            refund_script: script(&parts.refund_address)?,
        })
        .map_err(RecordRefusal::Unusable)?;

        // BTC-17: the stored lock transaction is the one the graph is built on,
        // and its shared output is where and what the graph expects (BTC-97).
        if parts.signed_lock.txid() != parts.lock_outpoint.txid {
            return Err(LockRefusal::SignedTxidMismatch.into());
        }
        let shared_output = usize::try_from(parts.lock_outpoint.vout)
            .ok()
            .and_then(|index| parts.signed_lock.outputs.get(index));
        match shared_output {
            Some(output) if output.script_pubkey != graph.shared().script_pubkey() => {
                // Also what a key other than the swap's `b` leads to.
                return Err(LockRefusal::SharedOutputCount(0).into());
            }
            Some(output) if output.value == parts.lock_amount => {}
            _ => return Err(LockRefusal::SharedOutputValue.into()),
        }

        let record = Self {
            parts,
            joint,
            graph,
        };
        record.signed_cancel().map_err(RecordRefusal::Unusable)?;
        record.signed_refund().map_err(RecordRefusal::Unusable)?;
        if !record.has_full_refund() {
            record.signed_reclaim().map_err(RecordRefusal::Unusable)?;
        }
        record.redeem_encsig().map_err(RecordRefusal::Unusable)?;
        Ok(record)
    }

    /// The stored fields, for the persistence codec.
    pub(crate) const fn parts(&self) -> &RecordParts {
        &self.parts
    }

    /// The swap identifier.
    #[must_use]
    pub const fn swap_id(&self) -> &SwapId {
        &self.parts.swap_id
    }

    /// The maker's peer identity, the address dialed and the stream
    /// provider used at setup (RVW-16, FSM-8).
    #[must_use]
    pub const fn maker(&self) -> &MakerEndpoint {
        &self.parts.maker
    }

    /// Whether a post-setup message belongs to this swap: it arrived on a
    /// connection authenticated as the maker stored at setup, and it names
    /// this swap (FSM-63, RVW-16). The state machine applies this to every
    /// message from a peer; a driver uses it only to decide what to keep
    /// for the acknowledgment.
    #[must_use]
    pub fn accepts_message_from(&self, peer: &PeerIdentity, swap_id: &SwapId) -> bool {
        peer == self.parts.maker.peer() && swap_id == &self.parts.swap_id
    }

    /// The network profile with the three timelocks (BTC-49).
    #[must_use]
    pub const fn profile(&self) -> &NetworkProfile {
        &self.parts.profile
    }

    /// The transaction graph; its identifiers are what to watch (BTC-32).
    #[must_use]
    pub const fn graph(&self) -> &TransactionGraph {
        &self.graph
    }

    /// The joint Monero keys, for scanning and verifying the lock (XMR-64).
    #[must_use]
    pub const fn joint_keys(&self) -> &JointMoneroKeys {
        &self.joint
    }

    /// The exact XMR amount the lock output must carry, in piconero (XMR-66).
    #[must_use]
    pub const fn xmr_amount(&self) -> u64 {
        self.parts.xmr_amount
    }

    /// The anti-spam deposit in sat (BTC-61).
    #[must_use]
    pub const fn deposit(&self) -> u64 {
        self.parts.deposit
    }

    /// The Monero height to scan from (XMR-26, XMR-62).
    #[must_use]
    pub const fn monero_scan_start_height(&self) -> u64 {
        self.parts.monero_scan_start_height
    }

    /// No first lock broadcast after this time, in seconds (SET-74).
    #[must_use]
    pub const fn publish_deadline_secs(&self) -> u64 {
        self.parts.publish_deadline_secs
    }

    /// The signed lock transaction, the same bytes on every broadcast (FSM-21).
    #[must_use]
    pub const fn signed_lock(&self) -> &Transaction {
        &self.parts.signed_lock
    }

    /// The maker's Monero key share `S_a^Q` (XMR-18).
    #[must_use]
    pub const fn maker_share_ed25519(&self) -> &MoneroPublicShare {
        &self.parts.maker_share_ed25519
    }

    /// Whether the maker signed the full refund (FSM-82).
    #[must_use]
    pub const fn has_full_refund(&self) -> bool {
        matches!(self.parts.refund, RefundSignatures::Full { .. })
    }

    /// The cancel transaction, completed with the stored maker signature (FSM-42).
    pub fn signed_cancel(&self) -> Result<Transaction, GraphError> {
        let own = self.graph.sign(TxKind::Cancel, &self.parts.bitcoin_key)?;
        self.graph
            .complete(TxKind::Cancel, &own, &self.parts.cancel_sig)
    }

    /// The best refund the record allows, completed: the full refund when
    /// the maker signed it, otherwise the partial refund (FSM-82, BTC-81).
    ///
    /// Handing the result to anyone reveals `s_b` (XMR-57, BTC-82).
    pub fn signed_refund(&self) -> Result<(TxKind, Transaction), GraphError> {
        let (kind, encsig) = match &self.parts.refund {
            RefundSignatures::Full { encsig } => (TxKind::FullRefund, encsig),
            RefundSignatures::Partial { encsig, .. } => (TxKind::PartialRefund, encsig),
        };
        let tx = self.graph.complete_refund(
            kind,
            &self.parts.bitcoin_key,
            &self.parts.spend_share,
            encsig,
        )?;
        Ok((kind, tx))
    }

    /// The reclaim transaction, completed with the stored maker signature.
    /// Exists only for the partial refund variant (FSM-46, BTC-28).
    pub fn signed_reclaim(&self) -> Result<Transaction, GraphError> {
        let RefundSignatures::Partial { reclaim_sig, .. } = &self.parts.refund else {
            return Err(GraphError::NoSuchTemplate(TxKind::Reclaim));
        };
        let own = self.graph.sign(TxKind::Reclaim, &self.parts.bitcoin_key)?;
        self.graph.complete(TxKind::Reclaim, &own, reclaim_sig)
    }

    /// The taker's adaptor signature on redeem, verified against its own key
    /// before it is returned (FSM-72). Deterministic: every call returns the
    /// same bytes (XMR-55).
    pub fn redeem_encsig(&self) -> Result<EncryptedSignature, GraphError> {
        self.graph
            .encrypted_sign_redeem(&self.parts.bitcoin_key, &self.parts.maker_share_secp)
    }

    /// Extracts `s_a` from a candidate redeem transaction (BTC-76, XMR-79).
    pub fn extract_maker_share(
        &self,
        candidate: &Transaction,
        released: &EncryptedSignature,
    ) -> Result<MakerSpendShare, ExtractError> {
        extract_maker_share(
            candidate,
            &self.graph,
            released,
            &self.parts.maker_share_secp,
            &self.parts.maker_share_ed25519,
        )
    }

    /// Verifies a candidate Monero lock transaction with this swap's own
    /// keys and agreed amount (XMR-63 to XMR-68, XMR-75, FSM-30, FSM-64). The
    /// result is what [`Event::LockVerified`] carries.
    pub fn verify_monero_lock(
        &self,
        evidence: &LockEvidence<'_>,
    ) -> Result<VerifiedLock, MoneroLockRefusal> {
        verify_lock(
            &self.joint,
            &self.parts.spend_share.public_ed25519(),
            self.parts.xmr_amount,
            evidence,
        )
    }

    /// Shows that this swap's shares, with the maker's revealed share,
    /// control the verified lock output (XMR-80, XMR-83). `evidence` is the
    /// lock transaction as fetched again.
    pub fn check_lock_output_control(
        &self,
        maker_share: &MakerSpendShare,
        verified: &VerifiedLock,
        evidence: &LockEvidence<'_>,
    ) -> Result<(), ControlRefusal> {
        let spend_key = self
            .spend_key(maker_share)
            .map_err(|_| ControlRefusal::KeyMismatch)?;
        check_output_control(&self.joint, &spend_key, verified, evidence)
    }

    /// The full Monero spend key once `s_a` is known (XMR-80).
    pub fn spend_key(&self, maker_share: &MakerSpendShare) -> Result<MoneroSpendKey, KeyError> {
        MoneroSpendKey::combine(maker_share, &self.parts.spend_share, &self.joint)
    }
}

// ---------------------------------------------------------------------------
// Observations, events, effects
// ---------------------------------------------------------------------------

/// What the chain data sources report about one transaction (FSM-2, BTC-84).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TxStatus {
    /// Not seen anywhere.
    #[default]
    Unseen,
    /// Seen in a mempool only. A hint: it never suppresses the taker's own
    /// broadcast (FSM-110).
    InMempool,
    /// Included in the best chain with this many confirmations, at least one.
    Confirmed(u32),
}

impl TxStatus {
    /// `conf(tx)` (FSM-2).
    #[must_use]
    pub const fn confirmations(self) -> u32 {
        match self {
            Self::Confirmed(count) => count,
            Self::Unseen | Self::InMempool => 0,
        }
    }

    /// In a mempool or in a block (FSM-2).
    #[must_use]
    pub const fn is_seen(self) -> bool {
        !matches!(self, Self::Unseen)
    }

    /// `conf(tx) >= F_B` (FSM-2, BTC-87).
    #[must_use]
    pub const fn is_final(self) -> bool {
        self.confirmations() >= BITCOIN_FINALITY_CONFIRMATIONS
    }
}

/// Status of every transaction of the graph, looked up by identifier
/// (BTC-32, BTC-86, FSM-109).
///
/// The driver assembles this from sources a single dishonest server cannot
/// forge in the direction that hurts the taker (FSM-110, BTC-90). The
/// machine in turn never lets an unconfirmed sighting stop a cancel, refund
/// or reclaim broadcast.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BitcoinView {
    /// The lock transaction.
    pub lock: TxStatus,
    /// The maker's redeem.
    pub redeem: TxStatus,
    /// The cancel transaction.
    pub cancel: TxStatus,
    /// The maker's early refund.
    pub early_refund: TxStatus,
    /// The maker's punish.
    pub punish: TxStatus,
    /// The taker's full refund.
    pub full_refund: TxStatus,
    /// The taker's partial refund.
    pub partial_refund: TxStatus,
    /// The reclaim of the deposit.
    pub reclaim: TxStatus,
    /// The maker's withhold.
    pub withhold: TxStatus,
    /// The maker's mercy.
    pub mercy: TxStatus,
}

/// One poll of clock and chains.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Observation {
    /// Wall clock in seconds. Used only for the publish deadline (SET-74);
    /// every other deadline is in block heights (FSM-112).
    pub now_secs: u64,
    /// The Bitcoin side.
    pub bitcoin: BitcoinView,
    /// Confirmations of the Monero lock candidate as counted by XMR-71,
    /// re-read for this observation (XMR-73); zero when unknown.
    pub monero_lock_confirmations: u64,
    /// Confirmations of the Monero sweep; zero when unknown.
    pub sweep_confirmations: u64,
}

/// Capabilities and choices of the environment the taker runs in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TakerPolicy {
    /// An imported journal can predate a signature released by the original
    /// wallet. Use the longer refund delay and inspect actual redeem evidence.
    pub release_history_incomplete: bool,
    /// Whether the taker can stay awake, or be woken, from broadcasting
    /// cancel until the refund is broadcast. When false the taker never
    /// broadcasts cancel itself (FSM-113).
    pub can_follow_cancel_with_refund: bool,
    /// Apply the earlier of the two delivery cutoffs of FSM-80.
    pub soft_delivery_cutoff: bool,
    /// Confirmations a refund, reclaim, early refund, mercy or punish needs
    /// before it is the outcome of the swap (RVW-6, section 07 item 12).
    /// Values below the Bitcoin finality count are raised to it.
    pub outcome_confirmations: u32,
    /// Monero blocks a signed sweep must be absent from the chain and from
    /// every queried pool before it may be rebuilt (RVW-9).
    pub sweep_rebuild_after_blocks: u64,
    /// Monero confirmations after which the sweep is final and the swap is
    /// `Redeemed` (RVW-8). Until then the maker's key share stays in the
    /// state. Values below one are raised to one.
    pub sweep_final_confirmations: u64,
}

impl Default for TakerPolicy {
    fn default() -> Self {
        Self {
            release_history_incomplete: false,
            can_follow_cancel_with_refund: true,
            soft_delivery_cutoff: true,
            outcome_confirmations: OUTCOME_CONFIRMATIONS,
            sweep_rebuild_after_blocks: SWEEP_REBUILD_AFTER_BLOCKS,
            sweep_final_confirmations: SWEEP_FINAL_CONFIRMATIONS,
        }
    }
}

impl TakerPolicy {
    /// RVW-6: whether a transaction is deep enough to be the outcome.
    const fn is_settled(&self, status: TxStatus) -> bool {
        let needed = if self.outcome_confirmations < BITCOIN_FINALITY_CONFIRMATIONS {
            BITCOIN_FINALITY_CONFIRMATIONS
        } else {
            self.outcome_confirmations
        };
        status.confirmations() >= needed
    }
}

/// Whether the state rests on a maker transaction that is confirmed but not
/// yet deep enough to be the outcome (RVW-6, section 07 item 12).
///
/// `Punished` and `Withheld` perform one pass per resume (FSM-14). While
/// this returns true a driver MUST NOT treat that pass as the end: it keeps
/// observing, because a reorganization that removes the transaction puts
/// the refund or the reclaim back in reach and the machine then leaves the
/// state. Terminal states need no such check: they are entered only at the
/// policy depth.
///
/// SPEC-GAP(RVW-6): the clause lists refund, reclaim, early refund, mercy
/// and punish. A withhold is treated the same way here, because a withhold
/// that drops out reopens the reclaim. See QUESTIONS.md, round seven.
#[must_use]
pub const fn outcome_is_provisional(
    policy: &TakerPolicy,
    state: &State,
    chain: &BitcoinView,
) -> bool {
    match state {
        State::Punished => !policy.is_settled(chain.punish),
        State::Withheld => !policy.is_settled(chain.withhold),
        _ => false,
    }
}

/// Which Monero transaction holds the lock output, and how far it is trusted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MoneroLockRef {
    /// The taker verified this transaction itself (XMR-63 to XMR-68). The
    /// output to sweep is named by transaction and index (XMR-75).
    VerifiedByTaker(VerifiedLock),
    /// Only the maker named this transaction, in a cooperative redeem
    /// answer. It MUST pass XMR-63 to XMR-67 before it is swept (XMR-108).
    ClaimedByMaker([u8; 32]),
}

/// Facts about a swap that outlive individual states. They are persisted
/// with every state entry (FSM-10) and only ever grow.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Progress {
    /// The Monero lock the taker verified itself, once it has one. Kept
    /// through the cancel path so that a later redeem or cooperative redeem
    /// sweeps the verified output (XMR-75, XMR-108, FSM-77).
    pub verified_lock: Option<VerifiedLock>,
    /// Whether the redeem adaptor signature ever left the device. Decides
    /// how deep cancel must be before a refund is revealed (FSM-83).
    pub signature_released: bool,
    /// Whether what a source presented as the maker's redeem was fetched
    /// and yielded no key share, or could not be fetched at all. Cleared
    /// when an observation no longer shows a redeem. While a redeem is
    /// seen and this is false, nothing is revealed (RVW-7).
    pub redeem_claim_rejected: bool,
}

/// Something that happened.
#[derive(Clone, Debug)]
pub enum Event {
    /// The process restarted or the swap was resumed (FSM-55).
    Resumed,
    /// A poll of clock and chains.
    Observed(Observation),
    /// A broadcast call for the lock transaction was accepted (FSM-21).
    LockBroadcastAccepted,
    /// The spend that makes an unbroadcast lock transaction permanently
    /// invalid is final (FSM-23).
    LockInvalidated,
    /// A transfer proof request arrived (FSM-61). The machine compares its
    /// origin with the swap record (FSM-63, RVW-16).
    TransferProof {
        /// The proof.
        proof: TransferProof,
        /// The swap identifier in the request.
        swap_id: SwapId,
        /// The peer the connection it arrived on is authenticated as.
        peer: PeerIdentity,
    },
    /// The chain scan found a candidate lock output (FSM-26, XMR-62).
    LockFoundByScan {
        /// The containing transaction.
        tx_hash: [u8; 32],
    },
    /// Verification of the candidate finished (FSM-30).
    LockVerified(Result<VerifiedLock, MoneroLockRefusal>),
    /// The encrypted signature request was acknowledged (FSM-33).
    EncryptedSignatureAcknowledged {
        /// The peer the connection the acknowledgment arrived on is
        /// authenticated as (RVW-16).
        peer: PeerIdentity,
    },
    /// A transaction claimed to be the maker's redeem, with witness data,
    /// from any source (BTC-76, BTC-78).
    RedeemCandidate(Transaction),
    /// The redeem a source reported could not be obtained from it: there
    /// is no transaction to evaluate (RVW-7).
    RedeemUnavailable,
    /// The Monero sweep was built and signed (FSM-39).
    SweepSigned(Vec<u8>),
    /// The daemon accepted or already knew the sweep (FSM-40).
    SweepSubmitted,
    /// What the Monero sources report about a stored sweep that is not
    /// confirmed (RVW-9, FSM-40, XMR-87). The machine decides from it
    /// whether the swap is redeemed by an earlier sweep, whether the sweep
    /// may be rebuilt, or neither.
    SweepEvidence(SweepEvidence),
    /// A cooperative redeem request was answered (FSM-74).
    CooperativeRedeem {
        /// The peer the connection the answer arrived on is authenticated
        /// as (RVW-16).
        peer: PeerIdentity,
        /// The answer.
        response: CooperativeRedeemResponse,
    },
}

/// What the sources say about the key image of the lock output (RVW-9, XMR-87).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyImageEvidence {
    /// No source answered, or the answers disagree. This is no evidence:
    /// nothing is decided from it.
    Unknown,
    /// Every queried source reports the key image unspent, in the chain
    /// and in its pool.
    Unspent,
    /// A source reports the key image spent in the chain by a transaction
    /// other than the stored sweep. A spend seen only in a pool is not
    /// this (XMR-87).
    SpentByAnother {
        /// Confirmations of that other transaction, when it was found by
        /// searching from the restore height; `None` when it was not found.
        confirmations: Option<u64>,
    },
}

/// Evidence about a stored, unconfirmed sweep, gathered by the driver from
/// its Monero sources (RVW-9).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SweepEvidence {
    /// Monero blocks mined since the stored sweep was last in a block or
    /// in the pool of any queried source. Zero while any source knows it.
    pub absent_for_blocks: u64,
    /// The key image of the lock output.
    pub key_image: KeyImageEvidence,
}

/// A condition the user or operator should see.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    /// FSM-23: the lock must not be broadcast any more and should be made invalid.
    LockMustNotBeBroadcast,
    /// FSM-113: cancel is due but the taker cannot follow it with a refund.
    CancelWithheldCannotStayAwake,
    /// BTC-57: the refund is unconfirmed with few blocks left before punish.
    RefundEmergency {
        /// Blocks left before the punish timelock expires.
        blocks_left: u32,
    },
    /// XMR-69: the transaction the maker pointed to is not a valid lock.
    MoneroLockInvalid(MoneroLockRefusal),
    /// XMR-63, XMR-114: a source served unusable data for the candidate; the
    /// verification is repeated with another source.
    MoneroSourceFaulty(MoneroLockRefusal),
    /// FSM-80: the delivery cutoff passed before delivery could start.
    DeliveryCutoffPassed,
    /// BTC-79: a redeem candidate did not yield the maker's key share.
    RedeemExtractionFailed(ExtractError),
    /// FSM-76: the maker refused the cooperative redeem.
    CooperativeRedeemRejected(RejectReason),
    /// FSM-77: the cooperative redeem answer failed validation.
    CooperativeRedeemInvalid,
    /// The record could not produce a transaction it should hold.
    RecordInconsistent(GraphError),
    /// RVW-4: a source reports the redeem although the adaptor signature
    /// never left this device. That cannot be true; the source is faulty and
    /// the cancel and refund path goes on.
    RedeemClaimedWithoutRelease,
    /// RVW-5: the observation shows something that cannot occur on one
    /// chain. Nothing was decided from it.
    ObservationFaulty(ViewFault),
    /// RVW-6: the punish transaction is no longer confirmed. The swap left
    /// `Punished` and the refund path goes on.
    PunishNoLongerConfirmed,
    /// RVW-6: the lock transaction is on chain although this device has no
    /// record of having broadcast it. The swap continues as locked.
    LockSeenWithoutBroadcastRecord,
    /// RVW-16: an acknowledgment or an answer arrived on a connection that
    /// is not authenticated as the maker stored with the swap. It was
    /// dropped; nothing was decided from it.
    MessageFromUnexpectedPeer,
    /// RVW-9: the stored sweep was absent from the chain and from every
    /// queried pool for this many blocks with the key image unspent. It is
    /// given up and a new one is built from the stored key share.
    SweepReplaced {
        /// Blocks the sweep was absent for.
        absent_for_blocks: u64,
    },
    /// RVW-9, XMR-87: the lock output's key image is spent in the chain by
    /// a transaction that is not the stored sweep, and that transaction is
    /// not yet known to be `C_S` deep. Nothing is rebuilt and the swap is
    /// not closed; the driver keeps looking for that transaction.
    LockOutputSpentElsewhere {
        /// Confirmations of the other transaction, when it was found.
        confirmations: Option<u64>,
    },
}

/// Why an observation cannot be a view of one chain (RVW-5).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewFault {
    /// Two transactions that spend the same output are both confirmed.
    ConflictingSpendsConfirmed,
    /// A transaction is confirmed while the one it spends is not, or is
    /// confirmed less deeply than its child.
    ChildDeeperThanParent,
    /// A transaction with a relative timelock is confirmed although its
    /// parent does not have the confirmations the timelock requires.
    TimelockNotMet,
}

/// RVW-5: `None` when the view could be one chain. Every transaction of
/// the graph spends one known output, so the checks are local: no two
/// confirmed spends of one output, no confirmed child of an unconfirmed
/// parent, and every relative timelock met by the parent's depth.
#[must_use]
pub fn view_fault(profile: &NetworkProfile, chain: &BitcoinView) -> Option<ViewFault> {
    let confirmed = |status: TxStatus| matches!(status, TxStatus::Confirmed(_));
    let count = |spends: &[TxStatus]| spends.iter().filter(|status| confirmed(**status)).count();
    // Spends of the lock output, of the cancel output, of the deposit
    // output and of the withhold output.
    if count(&[chain.redeem, chain.cancel, chain.early_refund]) > 1
        || count(&[chain.punish, chain.full_refund, chain.partial_refund]) > 1
        || count(&[chain.reclaim, chain.withhold]) > 1
    {
        return Some(ViewFault::ConflictingSpendsConfirmed);
    }
    // (parent, child, blocks the parent must have before the child's block)
    let edges = [
        (chain.lock, chain.redeem, 0),
        (chain.lock, chain.early_refund, 0),
        (chain.lock, chain.cancel, profile.cancel_timelock),
        (chain.cancel, chain.punish, profile.punish_timelock),
        (chain.cancel, chain.full_refund, REFUND_SEQUENCE),
        (chain.cancel, chain.partial_refund, REFUND_SEQUENCE),
        (
            chain.partial_refund,
            chain.reclaim,
            profile.reclaim_timelock,
        ),
        (chain.partial_refund, chain.withhold, 0),
        (chain.withhold, chain.mercy, 0),
    ];
    for (parent, child, timelock) in edges {
        let TxStatus::Confirmed(child_depth) = child else {
            continue;
        };
        let TxStatus::Confirmed(parent_depth) = parent else {
            return Some(ViewFault::ChildDeeperThanParent);
        };
        // A child mined `t` blocks after its parent has `t` fewer
        // confirmations; without a timelock both may share a block.
        if timelock == 0 {
            if parent_depth < child_depth {
                return Some(ViewFault::ChildDeeperThanParent);
            }
        } else if parent_depth < child_depth.saturating_add(timelock) {
            return Some(ViewFault::TimelockNotMet);
        }
    }
    None
}

/// The encoded encrypted signature request (FSM-68). It carries the redeem
/// adaptor signature, which acts as a secret: whoever holds it and the
/// maker's key can take the Bitcoin (RVW-24). Debug output shows its length
/// only.
#[derive(Clone, PartialEq, Eq)]
pub struct SignatureRequest(Vec<u8>);

impl SignatureRequest {
    /// The bytes to write to the stream.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }

    /// The bytes, by value.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.0
    }
}

impl core::fmt::Debug for SignatureRequest {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "SignatureRequest(<redacted, {} bytes>)", self.0.len())
    }
}

/// Something to do. Every effect is safe to repeat (FSM-54).
#[derive(Clone, Debug)]
pub enum Effect {
    /// Broadcast the signed lock transaction unless it is already seen (FSM-21).
    BroadcastLock(Transaction),
    /// Spend one input of the lock transaction back to the wallet (FSM-23).
    InvalidateLock,
    /// Answer the transfer proof request with the empty acknowledgment (FSM-65).
    AcknowledgeTransferProof,
    /// Verify the candidate with the taker's own keys (FSM-30, FSM-64).
    VerifyMoneroLock {
        /// The transaction to examine.
        tx_hash: [u8; 32],
    },
    /// Send the encrypted signature request (FSM-68). The same bytes on
    /// every retry (FSM-72).
    SendEncryptedSignature(SignatureRequest),
    /// Fetch the redeem transaction with its witness, from more than one
    /// source if the first yields nothing (BTC-76, BTC-79).
    FetchRedeem(Txid),
    /// Broadcast the cancel transaction unless confirmed (FSM-42, BTC-89).
    BroadcastCancel(Transaction),
    /// Broadcast the refund transaction. Reveals `s_b` (FSM-44, BTC-82).
    BroadcastRefund(Transaction),
    /// Broadcast the reclaim transaction (FSM-46).
    BroadcastReclaim(Transaction),
    /// Build and sign the Monero sweep once (FSM-39, XMR-83).
    BuildSweep {
        /// The lock transaction to spend from. `None` after a restored
        /// state: scan from the restore height (XMR-62), or take the verified
        /// hash from an earlier entry of the swap's log (XMR-75).
        lock_tx: Option<MoneroLockRef>,
    },
    /// Submit the stored sweep unless the daemon knows it (FSM-40).
    PublishSweep(Vec<u8>),
    /// Ask the maker for `s_a` after a punish (FSM-74).
    RequestCooperativeRedeem(Vec<u8>),
    /// Show a condition to the user.
    Notify(Notice),
}

// ---------------------------------------------------------------------------
// States (FSM-12)
// ---------------------------------------------------------------------------

/// The state of a swap. Names are local; none appears on the wire (FSM-12).
#[derive(Clone, Debug)]
pub enum State {
    /// Signatures exchanged, the setup session still open, nothing broadcast.
    SetupDone,
    /// Lock transaction signed and the maker confirmed it stored the swap.
    LockSigned {
        /// The durable "broadcast attempted" marker (FSM-20, SET-75).
        broadcast_started: bool,
    },
    /// Lock transaction handed to the network.
    BtcLocked,
    /// A Monero transaction is claimed or suspected to be the lock.
    XmrCandidate {
        /// The candidate.
        tx_hash: [u8; 32],
    },
    /// The candidate is verified, not yet deep enough.
    XmrSeen {
        /// The verified lock transaction.
        tx_hash: [u8; 32],
    },
    /// The candidate has `C_X` confirmations.
    XmrConfirmed {
        /// The verified lock transaction.
        tx_hash: [u8; 32],
    },
    /// The encrypted signature is being delivered.
    SigReady {
        /// The verified lock transaction.
        tx_hash: [u8; 32],
        /// The exact adaptor signature released, stored before it first
        /// leaves the device (FSM-72, BTC-41).
        released: EncryptedSignature,
    },
    /// Delivery finished.
    SigSent {
        /// The verified lock transaction.
        tx_hash: [u8; 32],
        /// The adaptor signature that was released.
        released: EncryptedSignature,
    },
    /// The maker's key share is known; no deadline any more (FSM-111 F).
    BtcRedeemed {
        /// `s_a`, validated against `S_a^Q`.
        maker_share: MakerSpendShare,
        /// The Monero lock transaction, when known.
        lock_tx: Option<MoneroLockRef>,
    },
    /// The sweep is signed and stored, not yet known to be published.
    SweepBuilt {
        /// The signed sweep transaction.
        sweep: Vec<u8>,
        /// `s_a`, kept until the sweep is final: on the cooperative redeem
        /// path it exists nowhere else (RVW-8).
        maker_share: MakerSpendShare,
        /// The Monero lock transaction, when known, for a rebuild (RVW-9).
        lock_tx: Option<MoneroLockRef>,
    },
    /// The sweep is published, unconfirmed.
    SweepPublished {
        /// The signed sweep transaction.
        sweep: Vec<u8>,
        /// `s_a`, kept until the sweep is final (RVW-8).
        maker_share: MakerSpendShare,
        /// The Monero lock transaction, when known, for a rebuild (RVW-9).
        lock_tx: Option<MoneroLockRef>,
    },
    /// The sweep is final: `TakerPolicy::sweep_final_confirmations`, ten by
    /// default (RVW-8), or an earlier sweep of the output is that deep
    /// (XMR-87). Terminal.
    Redeemed,
    /// The swap cannot succeed; waiting for the cancel timelock.
    WaitCancel,
    /// The cancel timelock expired.
    CancelDue,
    /// The cancel transaction is seen, not final.
    CancelPublished,
    /// The cancel transaction is final; the punish clock is running.
    Canceled,
    /// The full refund was broadcast.
    FullRefundPublished,
    /// The partial refund was broadcast.
    PartialRefundPublished,
    /// The full refund has the outcome depth of RVW-6. Terminal.
    Refunded,
    /// The maker's early refund is seen, not final.
    EarlyRefundSeen,
    /// The early refund has the outcome depth of RVW-6. Terminal.
    EarlyRefunded,
    /// The partial refund is final.
    PartiallyRefunded,
    /// Waiting `T_reclaim` blocks on the partial refund.
    WaitReclaim,
    /// The reclaim timelock expired.
    ReclaimDue,
    /// The reclaim was broadcast.
    ReclaimPublished,
    /// The reclaim has the outcome depth of RVW-6. Terminal.
    ReclaimDone,
    /// The maker's withhold is confirmed.
    WithholdSeen,
    /// The withhold is final; the deposit is out of reach.
    Withheld,
    /// The maker's mercy is seen.
    MercySeen,
    /// The mercy has the outcome depth of RVW-6. Terminal.
    MercyDone,
    /// The punish transaction is final.
    Punished,
    /// Nothing was broadcast. Terminal.
    Aborted,
}

impl State {
    /// Whether the swap will never change again (FSM-13).
    #[must_use]
    pub const fn is_terminal(&self) -> bool {
        matches!(
            self,
            Self::Redeemed
                | Self::Refunded
                | Self::EarlyRefunded
                | Self::ReclaimDone
                | Self::MercyDone
                | Self::Aborted
        )
    }

    /// Whether the outcome depends on the maker's goodwill and each resume
    /// performs exactly one pass (FSM-14).
    #[must_use]
    pub const fn is_one_pass(&self) -> bool {
        matches!(self, Self::Punished | Self::Withheld)
    }

    /// The adaptor signature released for this swap, if the state holds it.
    const fn released(&self) -> Option<&EncryptedSignature> {
        match self {
            Self::SigReady { released, .. } | Self::SigSent { released, .. } => Some(released),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// Transitions and the persistence token
// ---------------------------------------------------------------------------

/// Proof that the next state of a transition is durable.
#[derive(Debug)]
pub struct WriteAcknowledged(());

impl WriteAcknowledged {
    /// Call only after the state returned by [`Transition::next_state`] and
    /// the progress returned by [`Transition::next_progress`] were appended
    /// to the swap's log and read back, and, for the first
    /// transition, after the [`SwapRecord`] was written and read back too
    /// (FSM-9, FSM-10). A failed write is retried until it succeeds before
    /// any further step for the swap.
    #[must_use]
    pub const fn state_was_written_and_read_back() -> Self {
        Self(())
    }
}

/// The result of one step: the state to persist and, behind the
/// persistence token, the effects to perform (FSM-15).
#[derive(Debug)]
pub struct Transition {
    next: State,
    /// `None` until [`step`] fills in the unchanged progress.
    progress: Option<Progress>,
    effects: Vec<Effect>,
}

impl Transition {
    fn to(next: State, effects: Vec<Effect>) -> Self {
        Self {
            next,
            progress: None,
            effects,
        }
    }

    fn stay(state: &State, effects: Vec<Effect>) -> Self {
        Self::to(state.clone(), effects)
    }

    /// Attaches progress that this transition changes.
    fn with_progress(mut self, progress: Progress) -> Self {
        self.progress = Some(progress);
        self
    }

    /// The progress to store with the next state (FSM-10).
    #[must_use]
    pub fn next_progress(&self) -> Progress {
        self.progress.unwrap_or_default()
    }

    /// The state to append to the log before anything else happens (FSM-10).
    #[must_use]
    pub const fn next_state(&self) -> &State {
        &self.next
    }

    /// Releases the next state, its progress and its effects once the write
    /// is acknowledged.
    #[must_use]
    pub fn commit(self, _acknowledged: WriteAcknowledged) -> (State, Progress, Vec<Effect>) {
        let progress = self.next_progress();
        (self.next, progress, self.effects)
    }
}

/// The first state of a swap whose setup was committed: lock signed, flag
/// clear, nothing broadcast (FSM-19).
#[must_use]
pub fn start() -> Transition {
    Transition::to(
        State::LockSigned {
            broadcast_started: false,
        },
        Vec::new(),
    )
    .with_progress(Progress::default())
}

// ---------------------------------------------------------------------------
// Decision helpers
// ---------------------------------------------------------------------------

/// The last lock confirmation count at which delivery of the adaptor
/// signature may start (FSM-80).
///
/// An honest maker redeems only while `T_C - conf(lock) >= M_R`. Delivery
/// must not start at `conf(lock) >= T_C - M_R` (18 on mainnet) and, under
/// the soft cutoff, should not start at two blocks less (16 on mainnet).
#[must_use]
pub const fn delivery_cutoff(profile: &NetworkProfile, soft: bool) -> u32 {
    let hard = profile
        .cancel_timelock
        .saturating_sub(MAKER_REDEEM_MARGIN_BLOCKS);
    if soft {
        hard.saturating_sub(DELIVERY_SOFT_MARGIN_EXTRA_BLOCKS)
    } else {
        hard
    }
}

/// Cancel confirmations required before the refund is revealed: three when
/// the adaptor signature was ever released, one otherwise, and never more
/// than the punish deadline leaves room for (FSM-83, BTC-82, FSM-112).
#[must_use]
pub const fn refund_cancel_depth(
    profile: &NetworkProfile,
    released: bool,
    cancel_confirmations: u32,
) -> u32 {
    let wanted = if released {
        REFUND_CANCEL_DEPTH_AFTER_RELEASE
    } else {
        REFUND_CANCEL_DEPTH_DEFAULT
    };
    // Inside the wake margin of the punish deadline the refund goes out at the first confirmation.
    if blocks_left(profile.punish_timelock, cancel_confirmations) <= WAKE_MARGIN_BLOCKS {
        REFUND_CANCEL_DEPTH_DEFAULT
    } else {
        wanted
    }
}

/// When a sleeping taker must be awake and acting again (FSM-112).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WakeDeadline {
    /// Nothing can be lost by sleeping.
    None,
    /// Before this wall clock time in seconds (the publish deadline).
    BeforeSecs(u64),
    /// The taker must stay awake to complete the swap, and in any case be
    /// acting by `latest_safe`.
    Continuous {
        /// Latest safe tip height.
        latest_safe: u32,
        /// Last block before the earliest punish.
        hard_limit: u32,
    },
    /// At or before a tip height.
    Height {
        /// Latest safe tip height.
        latest_safe: u32,
        /// The hard limit; beyond it funds are at the maker's discretion.
        hard_limit: u32,
    },
    /// The height is not known yet (the parent transaction is unconfirmed);
    /// stay awake.
    Unknown,
}

/// Heights at which the parents of the timelocks were mined, when known.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MinedHeights {
    /// `H(lock)`.
    pub lock: Option<u32>,
    /// `H(cancel)`.
    pub cancel: Option<u32>,
    /// `H(partial refund)`.
    pub partial_refund: Option<u32>,
}

/// The latest safe wake-up for a state, in block heights, with the margin
/// of FSM-112 (24 blocks).
#[must_use]
pub fn wake_deadline(record: &SwapRecord, state: &State, heights: &MinedHeights) -> WakeDeadline {
    let profile = record.profile();
    let from_lock = |continuous: bool| match heights.lock {
        None => WakeDeadline::Unknown,
        Some(lock) => {
            let punish = lock
                .saturating_add(profile.cancel_timelock)
                .saturating_add(profile.punish_timelock);
            let (latest_safe, hard_limit) = (
                punish.saturating_sub(WAKE_MARGIN_BLOCKS),
                punish.saturating_sub(1),
            );
            if continuous {
                WakeDeadline::Continuous {
                    latest_safe,
                    hard_limit,
                }
            } else {
                WakeDeadline::Height {
                    latest_safe,
                    hard_limit,
                }
            }
        }
    };
    match state {
        State::SetupDone | State::LockSigned { .. } => {
            WakeDeadline::BeforeSecs(record.publish_deadline_secs())
        }
        State::BtcLocked
        | State::XmrCandidate { .. }
        | State::XmrSeen { .. }
        | State::XmrConfirmed { .. } => from_lock(true),
        State::SigReady { .. }
        | State::SigSent { .. }
        | State::WaitCancel
        | State::CancelDue
        | State::EarlyRefundSeen => from_lock(false),
        State::CancelPublished
        | State::Canceled
        | State::FullRefundPublished
        | State::PartialRefundPublished => match heights.cancel {
            None => from_lock(false),
            Some(cancel) => {
                let punish = cancel.saturating_add(profile.punish_timelock);
                WakeDeadline::Height {
                    latest_safe: punish.saturating_sub(WAKE_MARGIN_BLOCKS),
                    hard_limit: punish.saturating_sub(1),
                }
            }
        },
        State::PartiallyRefunded | State::WaitReclaim | State::ReclaimDue => {
            match heights.partial_refund {
                None => WakeDeadline::Unknown,
                Some(partial) => {
                    let due = partial.saturating_add(profile.reclaim_timelock);
                    WakeDeadline::Height {
                        latest_safe: due,
                        hard_limit: due,
                    }
                }
            }
        }
        State::BtcRedeemed { .. }
        | State::SweepBuilt { .. }
        | State::SweepPublished { .. }
        | State::ReclaimPublished
        | State::WithholdSeen
        | State::Withheld
        | State::MercySeen
        | State::Punished
        | State::Redeemed
        | State::Refunded
        | State::EarlyRefunded
        | State::ReclaimDone
        | State::MercyDone
        | State::Aborted => WakeDeadline::None,
    }
}

// ---------------------------------------------------------------------------
// The transition function
// ---------------------------------------------------------------------------

/// One step of the taker state machine (FSM-15 to FSM-53).
///
/// Total: every state and event pair yields a transition; pairs the tables
/// do not define leave the state unchanged with no effects.
#[must_use]
pub fn step(
    record: &SwapRecord,
    policy: &TakerPolicy,
    progress: &Progress,
    state: &State,
    event: &Event,
) -> Transition {
    let mut transition = dispatch(record, policy, progress, state, event);
    // Progress only changes where a transition says so.
    let next = transition.progress.get_or_insert(*progress);
    // RVW-7: a rejected redeem claim is forgotten once no redeem is
    // reported any more, so that a later sighting is evaluated afresh.
    if let Event::Observed(observation) = event {
        if !observation.bitcoin.redeem.is_seen() {
            next.redeem_claim_rejected = false;
        }
    }
    transition
}

fn dispatch(
    record: &SwapRecord,
    policy: &TakerPolicy,
    progress: &Progress,
    state: &State,
    event: &Event,
) -> Transition {
    // FSM-13: a terminal state never changes again.
    if state.is_terminal() {
        return Transition::stay(state, Vec::new());
    }
    match event {
        Event::Resumed => on_resumed(record, state),
        Event::Observed(observation) => on_observed(record, policy, progress, state, observation),
        Event::LockBroadcastAccepted => match state {
            State::LockSigned {
                broadcast_started: true,
            } => Transition::to(State::BtcLocked, Vec::new()),
            _ => Transition::stay(state, Vec::new()),
        },
        Event::LockInvalidated => match state {
            // FSM-23: only now is it certain that nothing can reach the chain.
            State::LockSigned {
                broadcast_started: true,
            } => Transition::to(State::Aborted, Vec::new()),
            _ => Transition::stay(state, Vec::new()),
        },
        Event::TransferProof {
            proof,
            swap_id,
            peer,
        } => on_transfer_proof(record, state, proof, swap_id, peer),
        Event::LockFoundByScan { tx_hash } => match state {
            // FSM-26.
            State::BtcLocked => Transition::to(
                State::XmrCandidate { tx_hash: *tx_hash },
                vec![Effect::VerifyMoneroLock { tx_hash: *tx_hash }],
            ),
            _ => Transition::stay(state, Vec::new()),
        },
        Event::LockVerified(verification) => match (state, verification) {
            // FSM-30: the verified lock is recorded for the rest of the swap.
            (State::XmrCandidate { tx_hash }, Ok(lock)) if lock.txid == *tx_hash => {
                Transition::to(State::XmrSeen { tx_hash: *tx_hash }, Vec::new()).with_progress(
                    Progress {
                        verified_lock: Some(*lock),
                        ..*progress
                    },
                )
            }
            // XMR-63, XMR-114: bad data from a source says nothing about the
            // candidate. Verify again; a lying daemon cannot end the happy path.
            //
            // SPEC-GAP(XMR-69): the clause does not sort refusals into source
            // faults and verdicts. See QUESTIONS.md, round two, R7.
            (State::XmrCandidate { tx_hash }, Err(refusal)) if refusal.is_source_fault() => {
                Transition::stay(
                    state,
                    vec![
                        Effect::Notify(Notice::MoneroSourceFaulty(*refusal)),
                        Effect::VerifyMoneroLock { tx_hash: *tx_hash },
                    ],
                )
            }
            // XMR-69: an invalid candidate ends the happy path; no second proof is accepted.
            (State::XmrCandidate { .. }, Err(refusal)) => Transition::to(
                State::WaitCancel,
                vec![Effect::Notify(Notice::MoneroLockInvalid(*refusal))],
            ),
            // A verdict about another transaction, or in another state, is ignored.
            _ => Transition::stay(state, Vec::new()),
        },
        // RVW-16: only the maker of this swap can acknowledge or answer.
        Event::EncryptedSignatureAcknowledged { peer } | Event::CooperativeRedeem { peer, .. }
            if peer != record.maker().peer() =>
        {
            Transition::stay(
                state,
                vec![Effect::Notify(Notice::MessageFromUnexpectedPeer)],
            )
        }
        Event::EncryptedSignatureAcknowledged { .. } => match state {
            // FSM-33, FSM-35: without Hermes, the peer acknowledgment completes delivery.
            State::SigReady { tx_hash, released } => Transition::to(
                State::SigSent {
                    tx_hash: *tx_hash,
                    released: released.clone(),
                },
                Vec::new(),
            ),
            _ => Transition::stay(state, Vec::new()),
        },
        Event::RedeemCandidate(candidate) => {
            on_redeem_candidate(record, policy, progress, state, candidate)
        }
        // RVW-7: nothing to evaluate. The claim no longer holds the refund back.
        Event::RedeemUnavailable => Transition::stay(state, Vec::new()).with_progress(Progress {
            redeem_claim_rejected: progress.signature_released,
            ..*progress
        }),
        Event::SweepSigned(sweep) => match state {
            // FSM-39: the signed sweep is part of the state the publish effect hangs on.
            // RVW-8: the maker's share and the lock reference stay with it.
            State::BtcRedeemed {
                maker_share,
                lock_tx,
            } => Transition::to(
                State::SweepBuilt {
                    sweep: sweep.clone(),
                    maker_share: maker_share.clone(),
                    lock_tx: *lock_tx,
                },
                vec![Effect::PublishSweep(sweep.clone())],
            ),
            _ => Transition::stay(state, Vec::new()),
        },
        Event::SweepSubmitted => match state {
            State::SweepBuilt {
                sweep,
                maker_share,
                lock_tx,
            } => Transition::to(
                State::SweepPublished {
                    sweep: sweep.clone(),
                    maker_share: maker_share.clone(),
                    lock_tx: *lock_tx,
                },
                Vec::new(),
            ),
            _ => Transition::stay(state, Vec::new()),
        },
        Event::SweepEvidence(evidence) => on_sweep_evidence(policy, state, evidence),
        Event::CooperativeRedeem { response, .. } => {
            on_cooperative_redeem(record, progress, state, response)
        }
    }
}

/// RVW-9, FSM-40, XMR-87: what follows from evidence about a stored sweep.
fn on_sweep_evidence(policy: &TakerPolicy, state: &State, evidence: &SweepEvidence) -> Transition {
    let (State::SweepBuilt {
        maker_share,
        lock_tx,
        ..
    }
    | State::SweepPublished {
        maker_share,
        lock_tx,
        ..
    }) = state
    else {
        return Transition::stay(state, Vec::new());
    };
    match evidence.key_image {
        KeyImageEvidence::SpentByAnother { confirmations } => match confirmations {
            // FSM-40, XMR-87: an earlier sweep redeemed the output and is
            // as deep as a spendable output must be, and as deep as our own
            // sweep would have to be before the share is dropped (RVW-8).
            Some(depth)
                if depth
                    >= MONERO_SPENDABLE_CONFIRMATIONS.max(policy.sweep_final_confirmations) =>
            {
                Transition::to(State::Redeemed, Vec::new())
            }
            // RVW-9: never ignored and never a reason to sign again; a
            // second sweep of a spent output could not be mined.
            _ => Transition::stay(
                state,
                vec![Effect::Notify(Notice::LockOutputSpentElsewhere {
                    confirmations,
                })],
            ),
        },
        // RVW-9: the rebuild rule. The share and the lock reference were
        // kept for this (RVW-8); the next observation asks for the build.
        KeyImageEvidence::Unspent
            if evidence.absent_for_blocks >= policy.sweep_rebuild_after_blocks.max(1) =>
        {
            Transition::to(
                State::BtcRedeemed {
                    maker_share: maker_share.clone(),
                    lock_tx: *lock_tx,
                },
                vec![Effect::Notify(Notice::SweepReplaced {
                    absent_for_blocks: evidence.absent_for_blocks,
                })],
            )
        }
        // Absent evidence decides nothing, and neither does an absence
        // that is still short.
        KeyImageEvidence::Unknown | KeyImageEvidence::Unspent => {
            Transition::stay(state, Vec::new())
        }
    }
}

fn on_resumed(record: &SwapRecord, state: &State) -> Transition {
    match state {
        // FSM-16, SET-76: the setup session is gone; nothing was broadcast.
        State::SetupDone => Transition::to(State::Aborted, Vec::new()),
        // FSM-48, FSM-76: one cooperative redeem pass per resume.
        State::Punished => Transition::stay(
            state,
            vec![Effect::RequestCooperativeRedeem(
                encode_cooperative_redeem_request(record.swap_id()),
            )],
        ),
        // FSM-55: a verification that was in flight is run again.
        State::XmrCandidate { tx_hash } => {
            Transition::stay(state, vec![Effect::VerifyMoneroLock { tx_hash: *tx_hash }])
        }
        // FSM-55: the stored sweep is published only if unknown.
        State::SweepBuilt { sweep, .. } => {
            Transition::stay(state, vec![Effect::PublishSweep(sweep.clone())])
        }
        // Everything else re-evaluates from the next observation (FSM-57).
        _ => Transition::stay(state, Vec::new()),
    }
}

fn on_transfer_proof(
    record: &SwapRecord,
    state: &State,
    proof: &TransferProof,
    swap_id: &SwapId,
    peer: &PeerIdentity,
) -> Transition {
    // FSM-63, RVW-16: a request from another peer or for another swap is
    // dropped without acknowledging.
    if !record.accepts_message_from(peer, swap_id) {
        return Transition::stay(state, Vec::new());
    }
    match state {
        // FSM-25, FSM-66: the proof is part of the next state, so the
        // acknowledgment is released only after that state is durable.
        State::BtcLocked => Transition::to(
            State::XmrCandidate {
                tx_hash: proof.tx_hash,
            },
            vec![
                Effect::AcknowledgeTransferProof,
                Effect::VerifyMoneroLock {
                    tx_hash: proof.tx_hash,
                },
            ],
        ),
        // FSM-65 rule 1, XMR-74: a repeated proof for a swap that has
        // processed one is acknowledged at once and discarded.
        //
        // SPEC-GAP(FSM-65): rule 1 does not list `XmrCandidate`. The proof
        // was persisted on entry (FSM-66), so a repeat is acknowledged here
        // too. See QUESTIONS.md.
        State::XmrCandidate { .. }
        | State::XmrSeen { .. }
        | State::XmrConfirmed { .. }
        | State::SigReady { .. }
        | State::SigSent { .. }
        | State::BtcRedeemed { .. }
        | State::SweepBuilt { .. }
        | State::SweepPublished { .. } => {
            Transition::stay(state, vec![Effect::AcknowledgeTransferProof])
        }
        // FSM-65 rules 3 and 4: any other state never acknowledges.
        _ => Transition::stay(state, Vec::new()),
    }
}

fn on_redeem_candidate(
    record: &SwapRecord,
    policy: &TakerPolicy,
    progress: &Progress,
    state: &State,
    candidate: &Transaction,
) -> Transition {
    // The success path already holds the share; before the lock nothing can be redeemed.
    if matches!(
        state,
        State::SetupDone
            | State::LockSigned { .. }
            | State::BtcRedeemed { .. }
            | State::SweepBuilt { .. }
            | State::SweepPublished { .. }
    ) {
        return Transition::stay(state, Vec::new());
    }
    // RVW-4: a redeem needs the adaptor signature, which never left this
    // device. Nothing is evaluated and nothing is regenerated for it.
    // A portable copy may predate delivery. Require the verified Monero
    // lock as well as the cryptographic extraction check in that case.
    if !(progress.signature_released
        || (policy.release_history_incomplete && progress.verified_lock.is_some()))
    {
        return Transition::stay(
            state,
            vec![Effect::Notify(Notice::RedeemClaimedWithoutRelease)],
        );
    }
    // XMR-55: recovery needs the exact adaptor signature that was released.
    // The signer is deterministic, so the record regenerates it bit for bit
    // when the state does not hold it (after a lost and restored state).
    let released = match state.released() {
        Some(released) => Ok(released.clone()),
        None => record.redeem_encsig(),
    };
    let released = match released {
        Ok(released) => released,
        Err(error) => {
            return Transition::stay(
                state,
                vec![Effect::Notify(Notice::RecordInconsistent(error))],
            );
        }
    };
    match record.extract_maker_share(candidate, &released) {
        // FSM-36, FSM-84: a redeem only in the mempool is sufficient, and the
        // taker must not then also refund. `s_a` is persisted with the state (FSM-56).
        Ok(maker_share) => Transition::to(
            State::BtcRedeemed {
                maker_share,
                lock_tx: progress.verified_lock.map(MoneroLockRef::VerifiedByTaker),
            },
            Vec::new(),
        ),
        // BTC-79, RVW-7: the claim was evaluated and is not the maker's
        // redeem. From the next step on it no longer holds the refund back.
        Err(error) => Transition::stay(
            state,
            vec![Effect::Notify(Notice::RedeemExtractionFailed(error))],
        )
        .with_progress(Progress {
            redeem_claim_rejected: true,
            ..*progress
        }),
    }
}

fn on_cooperative_redeem(
    record: &SwapRecord,
    progress: &Progress,
    state: &State,
    response: &CooperativeRedeemResponse,
) -> Transition {
    if !matches!(state, State::Punished) {
        return Transition::stay(state, Vec::new());
    }
    match response {
        CooperativeRedeemResponse::Rejected { reason, .. } => {
            // FSM-48: stop, stay in Punished.
            Transition::stay(
                state,
                vec![Effect::Notify(Notice::CooperativeRedeemRejected(*reason))],
            )
        }
        CooperativeRedeemResponse::Fullfilled {
            swap_id,
            s_a,
            lock_transfer_proof,
        } => {
            // FSM-77: the identifier must match and the scalar must open S_a^Q (XMR-107).
            let share = (swap_id == record.swap_id())
                .then(|| {
                    MakerSpendShare::from_revealed_ed25519(s_a, record.maker_share_ed25519()).ok()
                })
                .flatten();
            match share {
                // FSM-56: persisted immediately; the maker may not answer twice.
                // FSM-77, XMR-108: the lock the taker verified itself is preferred;
                // the maker's claim is used only when there is none, marked as unverified.
                Some(maker_share) => Transition::to(
                    State::BtcRedeemed {
                        maker_share,
                        lock_tx: Some(progress.verified_lock.map_or(
                            MoneroLockRef::ClaimedByMaker(lock_transfer_proof.tx_hash),
                            MoneroLockRef::VerifiedByTaker,
                        )),
                    },
                    Vec::new(),
                ),
                None => Transition::stay(
                    state,
                    vec![Effect::Notify(Notice::CooperativeRedeemInvalid)],
                ),
            }
        }
    }
}

/// Builds a broadcast effect from the record, or a notice when the record
/// cannot produce the transaction.
fn broadcast<T>(built: Result<T, GraphError>, effect: impl FnOnce(T) -> Effect) -> Effect {
    match built {
        Ok(value) => effect(value),
        Err(error) => Effect::Notify(Notice::RecordInconsistent(error)),
    }
}

#[allow(clippy::too_many_lines)]
fn on_observed(
    record: &SwapRecord,
    policy: &TakerPolicy,
    progress: &Progress,
    state: &State,
    observation: &Observation,
) -> Transition {
    let profile = record.profile();
    let chain = &observation.bitcoin;
    let stay = |effects: Vec<Effect>| Transition::stay(state, effects);
    let redeem_txid = record
        .graph()
        .template(TxKind::Redeem)
        .map(crate::bitcoin::graph::Template::txid);

    // Before the lock is public (FSM-20, FSM-21, FSM-23).
    match state {
        State::SetupDone => return stay(Vec::new()),
        State::LockSigned {
            broadcast_started: false,
        } => {
            return if chain.lock.is_seen() {
                // RVW-6: the chain is asked before the deadline is applied.
                // A lock that is public binds the taker whatever the flag
                // says; aborting here would walk away from locked funds.
                Transition::to(
                    State::BtcLocked,
                    vec![Effect::Notify(Notice::LockSeenWithoutBroadcastRecord)],
                )
            } else if observation.now_secs > record.publish_deadline_secs() {
                // FSM-20: the lock transaction never left the device.
                Transition::to(State::Aborted, Vec::new())
            } else {
                // FSM-20, SET-75: the flag is persisted before the first broadcast call.
                Transition::to(
                    State::LockSigned {
                        broadcast_started: true,
                    },
                    vec![Effect::BroadcastLock(record.signed_lock().clone())],
                )
            };
        }
        // SPEC-GAP(FSM-21): the table moves to `BtcLocked` after the
        // broadcast without saying what proves it. Here: the lock is seen, or
        // a broadcast call was accepted (`Event::LockBroadcastAccepted`).
        State::LockSigned {
            broadcast_started: true,
        } => {
            return if chain.lock.is_seen() {
                Transition::to(State::BtcLocked, Vec::new())
            } else if observation.now_secs > record.publish_deadline_secs() {
                // FSM-23: the maker has abandoned the swap; never broadcast now.
                stay(vec![
                    Effect::InvalidateLock,
                    Effect::Notify(Notice::LockMustNotBeBroadcast),
                ])
            } else {
                stay(vec![Effect::BroadcastLock(record.signed_lock().clone())])
            };
        }
        _ => {}
    }

    // The success path has no Bitcoin deadline (FSM-111 F).
    match state {
        State::BtcRedeemed { lock_tx, .. } => {
            // FSM-39, XMR-81: the output is spendable at C_S confirmations.
            return if observation.monero_lock_confirmations >= MONERO_SPENDABLE_CONFIRMATIONS {
                stay(vec![Effect::BuildSweep { lock_tx: *lock_tx }])
            } else {
                stay(Vec::new())
            };
        }
        State::SweepBuilt { sweep, .. } => {
            return stay(vec![Effect::PublishSweep(sweep.clone())]);
        }
        State::SweepPublished { sweep, .. } => {
            // FSM-41, XMR-88, RVW-8: the swap is redeemed when the sweep is
            // final. In a block but not yet final, it is observed and not
            // sent again; if it drops out, it is published again.
            return if observation.sweep_confirmations >= policy.sweep_final_confirmations.max(1) {
                Transition::to(State::Redeemed, Vec::new())
            } else if observation.sweep_confirmations >= 1 {
                stay(Vec::new())
            } else {
                stay(vec![Effect::PublishSweep(sweep.clone())])
            };
        }
        _ => {}
    }

    // RVW-5: a view that cannot be one chain decides nothing.
    if let Some(fault) = view_fault(profile, chain) {
        return stay(vec![Effect::Notify(Notice::ObservationFaulty(fault))]);
    }
    // From here on the lock is public.
    let mut effects = Vec::new();
    // RVW-4: without a released signature there is no redeem. A report of
    // one is a fault of the source; cancel and refund go on as if unseen.
    let redeem = if progress.signature_released || policy.release_history_incomplete {
        chain.redeem
    } else {
        if chain.redeem.is_seen() {
            effects.push(Effect::Notify(Notice::RedeemClaimedWithoutRelease));
        }
        TxStatus::Unseen
    };
    // A redeem that is seen anywhere is fetched for extraction in every
    // state (XMR-79, FSM-83, BTC-48).
    if redeem.is_seen() {
        if let Ok(txid) = redeem_txid {
            effects.push(Effect::FetchRedeem(txid));
        }
    }
    // BTC-79: the lock outpoint is spent by redeem on chain. Nothing on the
    // cancel path can ever confirm; wait for the extraction.
    if matches!(redeem, TxStatus::Confirmed(_)) && !matches!(state, State::Punished) {
        return stay(effects);
    }
    // RVW-7: a redeem seen in a mempool is fetched and evaluated before
    // anything is revealed. The refund waits for that verdict; cancel,
    // which reveals nothing, does not (FSM-110).
    //
    // QUESTIONS.md, answers to round six, V1: the hold also ends when few
    // blocks remain before the punish point, whatever the fetch returned.
    // Missing the refund window is the larger loss.
    let hold_refund = redeem.is_seen()
        && !progress.redeem_claim_rejected
        && blocks_left(profile.punish_timelock, chain.cancel.confirmations())
            > REDEEM_HOLD_END_BLOCKS;
    // FSM-51, FSM-52: only a final punish transaction is punishment.
    //
    // SPEC-GAP(FSM-44): FSM-44 (a) moves to `Punished` when the punish
    // transaction is "found", FSM-51 when it is final. The stricter FSM-51
    // and FSM-52 are followed. See QUESTIONS.md.
    let punished = chain.punish.is_final();
    let cancel_due = is_expired(profile.cancel_timelock, chain.lock.confirmations());
    let cancel_tx = || broadcast(record.signed_cancel(), Effect::BroadcastCancel);
    let refund_tx = || {
        broadcast(record.signed_refund(), |(_, tx)| {
            Effect::BroadcastRefund(tx)
        })
    };
    let reclaim_tx = || broadcast(record.signed_reclaim(), Effect::BroadcastReclaim);
    let with = |mut effects: Vec<Effect>, more: Effect| {
        effects.push(more);
        effects
    };

    // RVW-6: `Punished` is left again when the punish transaction is no
    // longer confirmed. `Canceled` re-evaluates everything from the chain:
    // it broadcasts cancel again if that dropped out too, and the refund.
    if matches!(state, State::Punished) {
        return if punished {
            stay(effects)
        } else {
            Transition::to(
                State::Canceled,
                with(effects, Effect::Notify(Notice::PunishNoLongerConfirmed)),
            )
        };
    }
    // RVW-6, FSM-47: a confirmed early refund spends the lock output, so
    // nothing else of the graph can confirm while it stands. It is the
    // outcome once it has the policy depth; until then the taker waits and
    // keeps observing, and goes on from `EarlyRefundSeen` if it drops out.
    if matches!(chain.early_refund, TxStatus::Confirmed(_)) {
        return if policy.is_settled(chain.early_refund) {
            Transition::to(State::EarlyRefunded, effects)
        } else {
            Transition::to(State::EarlyRefundSeen, effects)
        };
    }

    match state {
        // ----- Lock, verification and delivery (FSM-24 to FSM-38) -----
        State::BtcLocked
        | State::XmrCandidate { .. }
        | State::XmrSeen { .. }
        | State::XmrConfirmed { .. }
        | State::SigReady { .. }
        | State::SigSent { .. }
        | State::WaitCancel
        | State::EarlyRefundSeen => {
            // FSM-28, FSM-47, BTC-62: a confirmed early refund was handled above.
            // FSM-29, FSM-37, FSM-47, FSM-81.
            if cancel_due {
                return Transition::to(State::CancelDue, effects);
            }
            if chain.early_refund.is_seen() && !matches!(state, State::EarlyRefundSeen) {
                return Transition::to(State::EarlyRefundSeen, effects);
            }
            let lock_confirmations = chain.lock.confirmations();
            match state {
                // FSM-80: the cutoff passed before delivery could start.
                State::BtcLocked
                | State::XmrCandidate { .. }
                | State::XmrSeen { .. }
                | State::XmrConfirmed { .. }
                    if lock_confirmations
                        >= delivery_cutoff(profile, policy.soft_delivery_cutoff) =>
                {
                    Transition::to(
                        State::WaitCancel,
                        with(effects, Effect::Notify(Notice::DeliveryCutoffPassed)),
                    )
                }
                // FSM-31, XMR-70.
                State::XmrSeen { tx_hash }
                    if observation.monero_lock_confirmations >= MONERO_RELEASE_CONFIRMATIONS =>
                {
                    Transition::to(State::XmrConfirmed { tx_hash: *tx_hash }, effects)
                }
                // FSM-32, FSM-79, XMR-73: every release condition is read
                // again from this observation before the signature leaves.
                State::XmrConfirmed { tx_hash } => {
                    if observation.monero_lock_confirmations < MONERO_RELEASE_CONFIRMATIONS {
                        // A reorganization dropped the lock below the threshold: wait again.
                        return Transition::to(State::XmrSeen { tx_hash: *tx_hash }, effects);
                    }
                    // RVW-2: an unseen or unconfirmed lock is no evidence that
                    // the cutoff has not passed. Release waits for a confirmed
                    // lock below the cutoff in this same observation.
                    if !matches!(chain.lock, TxStatus::Confirmed(_)) {
                        return stay(effects);
                    }
                    match record.redeem_encsig() {
                        Ok(released) => {
                            let request =
                                encode_encrypted_signature_request(record.swap_id(), &released);
                            // FSM-83: from here on the signature counts as released.
                            Transition::to(
                                State::SigReady {
                                    tx_hash: *tx_hash,
                                    released,
                                },
                                with(
                                    effects,
                                    Effect::SendEncryptedSignature(SignatureRequest(request)),
                                ),
                            )
                            .with_progress(Progress {
                                signature_released: true,
                                ..*progress
                            })
                        }
                        Err(error) => stay(with(
                            effects,
                            Effect::Notify(Notice::RecordInconsistent(error)),
                        )),
                    }
                }
                // RVW-3: before the first acknowledgment every transmission
                // rests on this observation: the lock confirmed and below the
                // maker's cutoff, the Monero lock still deep enough, no early
                // refund (handled above) and no redeem.
                State::SigReady { released, .. }
                    if !redeem.is_seen()
                        && matches!(chain.lock, TxStatus::Confirmed(_))
                        && lock_confirmations <= delivery_cutoff(profile, false)
                        && observation.monero_lock_confirmations
                            >= MONERO_RELEASE_CONFIRMATIONS =>
                {
                    let request = encode_encrypted_signature_request(record.swap_id(), released);
                    stay(with(
                        effects,
                        Effect::SendEncryptedSignature(SignatureRequest(request)),
                    ))
                }
                // FSM-73, FSM-80: after the acknowledgment, at a low rate,
                // until the maker's cutoff has passed.
                State::SigSent { released, .. }
                    if !redeem.is_seen()
                        && matches!(chain.lock, TxStatus::Confirmed(_))
                        && lock_confirmations <= delivery_cutoff(profile, false) =>
                {
                    let request = encode_encrypted_signature_request(record.swap_id(), released);
                    stay(with(
                        effects,
                        Effect::SendEncryptedSignature(SignatureRequest(request)),
                    ))
                }
                _ => stay(effects),
            }
        }

        // ----- Cancel (FSM-42, FSM-43, FSM-53) -----
        State::CancelDue => {
            if chain.cancel.is_final() {
                return Transition::to(State::CancelPublished, effects);
            }
            // FSM-113: never start the punish clock without being able to follow through.
            if !policy.can_follow_cancel_with_refund {
                let effects = with(
                    effects,
                    Effect::Notify(Notice::CancelWithheldCannotStayAwake),
                );
                return if chain.cancel.is_seen() {
                    Transition::to(State::CancelPublished, effects)
                } else {
                    stay(effects)
                };
            }
            let effects = with(effects, cancel_tx());
            // FSM-53, FSM-110: an early refund seen only in a mempool is a
            // hint. Cancel is still attempted on every pass; a conflict means wait.
            if chain.early_refund.is_seen() && !chain.cancel.is_seen() {
                stay(effects)
            } else {
                Transition::to(State::CancelPublished, effects)
            }
        }
        State::CancelPublished => {
            if punished {
                return Transition::to(State::Punished, effects);
            }
            if chain.cancel.is_final() {
                return Transition::to(State::Canceled, effects);
            }
            // BTC-89: cancel is broadcast again until it is confirmed.
            if policy.can_follow_cancel_with_refund {
                stay(with(effects, cancel_tx()))
            } else {
                stay(effects)
            }
        }

        // ----- Refund (FSM-44, FSM-45, FSM-51, FSM-52, FSM-83) -----
        State::Canceled | State::FullRefundPublished | State::PartialRefundPublished => {
            if punished {
                return Transition::to(State::Punished, effects);
            }
            // RVW-6: the full refund is the outcome at the policy depth.
            // Confirmed below it, it is observed and not sent again; if it
            // drops out, the broadcast below is issued again.
            if policy.is_settled(chain.full_refund) {
                return Transition::to(State::Refunded, effects);
            }
            if matches!(chain.full_refund, TxStatus::Confirmed(_)) {
                return Transition::to(State::FullRefundPublished, effects);
            }
            // The deposit states watch the partial refund from its first
            // confirmation and broadcast it again if it drops out.
            if chain.partial_refund.is_final() {
                return Transition::to(State::PartiallyRefunded, effects);
            }
            let cancel_confirmations = chain.cancel.confirmations();
            if cancel_confirmations == 0 {
                // BTC-89: a reorganization unconfirmed cancel. Nothing is
                // revealed until it is confirmed again (BTC-82).
                return if policy.can_follow_cancel_with_refund {
                    stay(with(effects, cancel_tx()))
                } else {
                    stay(effects)
                };
            }
            let left = blocks_left(profile.punish_timelock, cancel_confirmations);
            let mut effects = effects;
            if left < REFUND_EMERGENCY_BLOCKS {
                // BTC-57.
                effects.push(Effect::Notify(Notice::RefundEmergency {
                    blocks_left: left,
                }));
            }
            let already_revealed = !matches!(state, State::Canceled);
            // FSM-83: three confirmations of cancel when the adaptor signature
            // was ever released, one when it never left the device.
            let depth = refund_cancel_depth(
                profile,
                progress.signature_released || policy.release_history_incomplete,
                cancel_confirmations,
            );
            if hold_refund {
                // RVW-7: not in the step that sees a redeem unevaluated.
                stay(effects)
            } else if already_revealed || cancel_confirmations >= depth {
                let next = if already_revealed {
                    state.clone()
                } else if record.has_full_refund() {
                    State::FullRefundPublished
                } else {
                    State::PartialRefundPublished
                };
                Transition::to(next, with(effects, refund_tx()))
            } else {
                stay(effects)
            }
        }

        // ----- Deposit (FSM-46, FSM-51) -----
        State::PartiallyRefunded => Transition::to(State::WaitReclaim, effects),
        State::WaitReclaim | State::ReclaimDue | State::ReclaimPublished => {
            // FSM-51, RVW-6: a reorganization can remove the partial refund
            // and let the maker's punish confirm in its place.
            if punished {
                return Transition::to(State::Punished, effects);
            }
            // RVW-6: the reclaim is the outcome at the policy depth.
            if policy.is_settled(chain.reclaim) {
                return Transition::to(State::ReclaimDone, effects);
            }
            // FSM-51: only a final withhold ends the reclaim.
            //
            // SPEC-GAP(FSM-46): FSM-46 moves to `WithholdSeen` when the
            // withhold is seen, FSM-51 when it is final. FSM-51 is followed,
            // so an unconfirmed sighting never stops the reclaim (FSM-110).
            // See QUESTIONS.md.
            if chain.withhold.is_final() {
                return Transition::to(State::WithholdSeen, effects);
            }
            let partial_confirmations = chain.partial_refund.confirmations();
            if partial_confirmations == 0 {
                // BTC-88, BTC-89: the partial refund dropped out; broadcast it
                // again first, and cancel before it if that dropped out too (BTC-82).
                return if hold_refund {
                    stay(effects)
                } else if chain.cancel.confirmations() >= 1 {
                    stay(with(effects, refund_tx()))
                } else if policy.can_follow_cancel_with_refund {
                    stay(with(effects, cancel_tx()))
                } else {
                    stay(effects)
                };
            }
            if matches!(chain.reclaim, TxStatus::Confirmed(_)) {
                // RVW-6: confirmed below the policy depth; observed, not sent again.
                Transition::to(State::ReclaimPublished, effects)
            } else if is_expired(profile.reclaim_timelock, partial_confirmations) {
                // FSM-110: a withhold seen only in a mempool does not stop the reclaim.
                // RVW-6: issued again for as long as the reclaim is not in a block.
                Transition::to(State::ReclaimPublished, with(effects, reclaim_tx()))
            } else {
                Transition::to(State::WaitReclaim, effects)
            }
        }
        State::WithholdSeen | State::Withheld | State::MercySeen => {
            // FSM-51, RVW-6: as in the reclaim states.
            if punished {
                Transition::to(State::Punished, effects)
            } else if !chain.withhold.is_final() {
                // The withhold dropped out of the chain: the deposit is in play again.
                Transition::to(State::WaitReclaim, effects)
            } else if policy.is_settled(chain.mercy) {
                // RVW-6: the mercy is the outcome at the policy depth.
                Transition::to(State::MercyDone, effects)
            } else if chain.mercy.is_seen() {
                Transition::to(State::MercySeen, effects)
            } else {
                // FSM-14, FSM-46: one pass; no mercy, or it dropped out again.
                Transition::to(State::Withheld, effects)
            }
        }

        // `Punished` was handled above; its request is sent on resume
        // (FSM-14, FSM-112). The rest was handled above or is terminal.
        State::Punished
        | State::SetupDone
        | State::LockSigned { .. }
        | State::BtcRedeemed { .. }
        | State::SweepBuilt { .. }
        | State::SweepPublished { .. }
        | State::Redeemed
        | State::Refunded
        | State::EarlyRefunded
        | State::ReclaimDone
        | State::MercyDone
        | State::Aborted => stay(effects),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};

    use super::*;
    use crate::{
        bitcoin::lock::tests::sign_lock,
        crypto::adaptor,
        params::SwapNetwork,
        setup::tests::{committed, maker, Taker},
        wire::post_setup::decode_encrypted_signature_request,
    };

    const LOCK_FEE: u64 = 1_500;
    const TX_HASH: [u8; 32] = [0x77; 32];

    pub(crate) fn record(ratio: &str) -> (Taker, SwapRecord) {
        let (taker, setup, wallet_keys) = committed(ratio);
        let lock = setup.plan().lock();
        let signed = sign_lock(lock.unsigned(), lock.prevouts(), &wallet_keys);
        let record = SwapRecord::new(
            &setup,
            &taker.terms,
            &taker.secrets(),
            endpoint(),
            signed,
            LOCK_FEE,
            3_000_000,
        )
        .expect("the signed lock is the one sent in setup");
        (taker, record)
    }

    /// The identity the test maker's connection authenticated as.
    pub(crate) fn maker_peer() -> PeerIdentity {
        PeerIdentity::from_bytes(&[0x4d; 38]).expect("a peer identity")
    }

    /// Another peer, authenticated just as well, that is not the maker.
    fn other_peer() -> PeerIdentity {
        PeerIdentity::from_bytes(&[0x4e; 38]).expect("a peer identity")
    }

    /// How the test maker was reached at setup.
    pub(crate) fn endpoint() -> MakerEndpoint {
        MakerEndpoint::new(maker_peer(), "/ip4/203.0.113.7/tcp/9939", "direct-tcp")
            .expect("a storable endpoint")
    }

    fn acknowledged() -> Event {
        Event::EncryptedSignatureAcknowledged { peer: maker_peer() }
    }

    /// The maker's share as the taker holds it once revealed.
    pub(crate) fn revealed_share(record: &SwapRecord) -> MakerSpendShare {
        MakerSpendShare::from_revealed_ed25519(
            &maker().spend_share.to_le_bytes(),
            record.maker_share_ed25519(),
        )
        .expect("the maker's share opens its public share")
    }

    fn sweep_built(record: &SwapRecord, sweep: Vec<u8>) -> State {
        State::SweepBuilt {
            sweep,
            maker_share: revealed_share(record),
            lock_tx: Some(MoneroLockRef::VerifiedByTaker(verified_lock())),
        }
    }

    fn sweep_published(record: &SwapRecord, sweep: Vec<u8>) -> State {
        State::SweepPublished {
            sweep,
            maker_share: revealed_share(record),
            lock_tx: Some(MoneroLockRef::VerifiedByTaker(verified_lock())),
        }
    }

    fn ack() -> WriteAcknowledged {
        WriteAcknowledged::state_was_written_and_read_back()
    }

    /// The lock a taker verified for the candidate `TX_HASH`.
    fn verified_lock() -> VerifiedLock {
        VerifiedLock {
            txid: TX_HASH,
            output_index: 1,
            output_key: [0x55; 32],
            amount: 2_000_000_000_000,
            hermes_funding: None,
        }
    }

    /// Progress of a swap that verified its lock and released its signature:
    /// the case with the most to lose, used wherever a test does not say otherwise.
    fn advanced() -> Progress {
        Progress {
            verified_lock: Some(verified_lock()),
            signature_released: true,
            ..Progress::default()
        }
    }

    /// One step with explicit progress, committed as a correct driver would.
    fn run(
        record: &SwapRecord,
        policy: &TakerPolicy,
        progress: &Progress,
        state: &State,
        event: &Event,
    ) -> (State, Progress, Vec<Effect>) {
        step(record, policy, progress, state, event).commit(ack())
    }

    /// Applies one event with the default policy and advanced progress.
    #[allow(clippy::needless_pass_by_value)]
    fn apply(record: &SwapRecord, state: &State, event: Event) -> (State, Vec<Effect>) {
        let (state, _, effects) = run(record, &TakerPolicy::default(), &advanced(), state, &event);
        (state, effects)
    }

    fn observe(
        record: &SwapRecord,
        state: &State,
        edit: impl FnOnce(&mut Observation),
    ) -> (State, Vec<Effect>) {
        let mut observation = Observation {
            now_secs: 2_100,
            ..Observation::default()
        };
        edit(&mut observation);
        plausible(record, &mut observation.bitcoin);
        apply(record, state, Event::Observed(observation))
    }

    /// Fills in the parents a test left unset, at the least depth that
    /// makes its view one a single chain could show (RVW-5). A parent the
    /// test did set as confirmed is left alone.
    fn plausible(record: &SwapRecord, view: &mut BitcoinView) {
        let profile = record.profile();
        let is_confirmed = |status: TxStatus| matches!(status, TxStatus::Confirmed(_));
        let needs = |child: TxStatus, timelock: u32| match child {
            TxStatus::Confirmed(depth) => depth + timelock,
            _ => 0,
        };
        if !is_confirmed(view.withhold) && is_confirmed(view.mercy) {
            view.withhold = view.mercy;
        }
        let partial = needs(view.reclaim, profile.reclaim_timelock).max(needs(view.withhold, 0));
        if partial > 0 && !is_confirmed(view.partial_refund) {
            view.partial_refund = TxStatus::Confirmed(partial);
        }
        let cancel = needs(view.punish, profile.punish_timelock)
            .max(needs(view.full_refund, 1))
            .max(needs(view.partial_refund, 1));
        if cancel > 0 && !is_confirmed(view.cancel) {
            view.cancel = TxStatus::Confirmed(cancel);
        }
        let lock = needs(view.redeem, 0)
            .max(needs(view.early_refund, 0))
            .max(needs(view.cancel, profile.cancel_timelock));
        if lock > 0 && !is_confirmed(view.lock) {
            view.lock = TxStatus::Confirmed(lock);
        }
    }

    fn confirmed(count: u32) -> TxStatus {
        TxStatus::Confirmed(count)
    }

    fn has<F: Fn(&Effect) -> bool>(effects: &[Effect], predicate: F) -> bool {
        effects.iter().any(predicate)
    }

    /// The identifier of every test record: the first draw of the test taker.
    fn test_swap_id() -> SwapId {
        SwapId::random(&mut ChaCha20Rng::from_seed([0xa0; 32]))
    }

    /// A transfer proof for the test swap, from the maker or from another peer.
    fn proof_event(from_maker: bool) -> Event {
        Event::TransferProof {
            proof: TransferProof {
                tx_hash: TX_HASH,
                tx_key: [9; 32],
            },
            swap_id: test_swap_id(),
            peer: if from_maker {
                maker_peer()
            } else {
                other_peer()
            },
        }
    }

    /// The maker's completed redeem transaction for a released adaptor signature.
    fn maker_redeem(record: &SwapRecord, released: &EncryptedSignature) -> Transaction {
        let taker_signature = adaptor::decrypt(&maker().spend_share, released);
        let maker_signature = record
            .graph()
            .sign_any(TxKind::Redeem, &maker().bitcoin)
            .expect("exists");
        record
            .graph()
            .complete(TxKind::Redeem, &taker_signature, &maker_signature)
            .expect("valid")
    }

    /// Drives a swap to `SigSent` and returns the state.
    fn to_sig_sent(record: &SwapRecord) -> State {
        let (state, _, _) = start().commit(ack());
        let (state, _) = observe(record, &state, |_| {});
        let (state, _) = apply(record, &state, Event::LockBroadcastAccepted);
        let (state, _) = apply(record, &state, proof_event(true));
        let (state, _) = apply(record, &state, Event::LockVerified(Ok(verified_lock())));
        let (state, _) = observe(record, &state, |o| {
            o.bitcoin.lock = confirmed(3);
            o.monero_lock_confirmations = 10;
        });
        let (state, _) = observe(record, &state, |o| {
            o.bitcoin.lock = confirmed(3);
            o.monero_lock_confirmations = 10;
        });
        let (state, _) = apply(record, &state, acknowledged());
        assert!(matches!(state, State::SigSent { .. }));
        state
    }

    #[test]
    fn debug_output_never_shows_signatures_or_key_shares() {
        // RVW-24: secrets, and values that act as secrets, stay out of
        // debug output, in every form a byte string can take there.
        let (taker, record) = record("0.02");
        let released = record.redeem_encsig().expect("signs");
        let request = encode_encrypted_signature_request(record.swap_id(), &released);
        let share = revealed_share(&record);
        let printed = [
            format!("{record:?}"),
            format!("{:?}", taker.secrets()),
            format!(
                "{:?}",
                Effect::SendEncryptedSignature(SignatureRequest(request.clone()))
            ),
            format!(
                "{:?}",
                State::SigReady {
                    tx_hash: TX_HASH,
                    released: released.clone(),
                }
            ),
            format!(
                "{:?}",
                State::SweepPublished {
                    sweep: vec![1, 2, 3],
                    maker_share: share.clone(),
                    lock_tx: None,
                }
            ),
        ]
        .join("\n");
        let encodings = |bytes: &[u8]| {
            let window = &bytes[..12];
            [
                window
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>(),
                window
                    .iter()
                    .map(|b| format!("{b:02X}"))
                    .collect::<String>(),
                format!("{window:?}").trim_matches(['[', ']']).to_owned(),
            ]
        };
        let secrets: [(&str, Vec<u8>); 5] = [
            (
                "redeem adaptor signature",
                released.to_bytes()[1..].to_vec(),
            ),
            ("signature request", request[4..].to_vec()),
            ("maker share", share.to_le_bytes().to_vec()),
            ("s_b", taker.spend_share.to_le_bytes().to_vec()),
            ("b", taker.bitcoin.to_be_bytes().to_vec()),
        ];
        for (name, bytes) in secrets {
            for encoded in encodings(&bytes) {
                assert!(
                    !printed.contains(&encoded),
                    "{name} appears in debug output as {encoded}"
                );
            }
        }
        assert!(printed.contains("redacted"));
    }

    #[test]
    fn record_requires_the_lock_sent_in_setup() {
        // BTC-17, BTC-97: a rebuilt or re-funded lock transaction is refused.
        let (taker, setup, wallet_keys) = committed("0");
        let lock = setup.plan().lock();
        let signed = sign_lock(lock.unsigned(), lock.prevouts(), &wallet_keys);
        let mut rebuilt = signed.clone();
        rebuilt.outputs[1].value -= 1;
        assert_eq!(
            SwapRecord::new(
                &setup,
                &taker.terms,
                &taker.secrets(),
                endpoint(),
                rebuilt,
                LOCK_FEE,
                1
            )
            .unwrap_err(),
            RecordRefusal::Lock(LockRefusal::SignedTxidMismatch)
        );
        assert_eq!(
            SwapRecord::new(
                &setup,
                &taker.terms,
                &taker.secrets(),
                endpoint(),
                signed.clone(),
                LOCK_FEE + 1,
                1
            )
            .unwrap_err(),
            RecordRefusal::Lock(LockRefusal::FeeMismatch)
        );
        // BTC-18, XMR-50: secrets that cannot complete cancel or refund are
        // refused before a record exists, so nothing can be broadcast with them.
        let mut rng = ChaCha20Rng::from_seed([0xee; 32]);
        let foreign_key = BitcoinSecretKey::random(&mut rng);
        let foreign_share = CrossCurveSecret::random(&mut rng);
        let wrong_key = TakerSecrets {
            bitcoin: &foreign_key,
            ..taker.secrets()
        };
        assert_eq!(
            SwapRecord::new(
                &setup,
                &taker.terms,
                &wrong_key,
                endpoint(),
                signed.clone(),
                LOCK_FEE,
                1
            )
            .unwrap_err(),
            RecordRefusal::Lock(LockRefusal::SharedOutputCount(0))
        );
        let wrong_share = TakerSecrets {
            spend_share: &foreign_share,
            ..taker.secrets()
        };
        assert!(matches!(
            SwapRecord::new(
                &setup,
                &taker.terms,
                &wrong_share,
                endpoint(),
                signed.clone(),
                LOCK_FEE,
                1
            )
            .unwrap_err(),
            RecordRefusal::Unusable(GraphError::Adaptor(_))
        ));
        let record = SwapRecord::new(
            &setup,
            &taker.terms,
            &taker.secrets(),
            endpoint(),
            signed,
            LOCK_FEE,
            42,
        )
        .expect("valid");
        // SET-74: half of the maker's ten minutes after the confirmation at t = 2010.
        assert_eq!(record.publish_deadline_secs(), 2_310);
        assert_eq!(record.monero_scan_start_height(), 42);
        assert_eq!(record.xmr_amount(), 2_000_000_000_000);
    }

    #[test]
    fn happy_path_reaches_redeemed_with_effects_in_order() {
        let (_, record) = record("0");
        let (state, _, effects) = start().commit(ack());
        assert!(
            matches!(
                state,
                State::LockSigned {
                    broadcast_started: false
                }
            ) && effects.is_empty()
        );

        // FSM-20: the flag is the state the broadcast effect is attached to.
        let transition = step(
            &record,
            &TakerPolicy::default(),
            &advanced(),
            &state,
            &Event::Observed(Observation {
                now_secs: 2_100,
                ..Observation::default()
            }),
        );
        assert!(matches!(
            transition.next_state(),
            State::LockSigned {
                broadcast_started: true
            }
        ));
        let (state, _, effects) = transition.commit(ack());
        assert!(
            matches!(effects.as_slice(), [Effect::BroadcastLock(tx)] if tx.txid() == record.graph().template(TxKind::Cancel).expect("exists").spends().txid)
        );

        // FSM-21.
        let (state, _) = observe(&record, &state, |o| o.bitcoin.lock = TxStatus::InMempool);
        assert!(matches!(state, State::BtcLocked));

        // FSM-25, FSM-66: acknowledgment and verification are released with the persisted candidate.
        let (state, effects) = apply(&record, &state, proof_event(true));
        assert!(matches!(state, State::XmrCandidate { tx_hash } if tx_hash == TX_HASH));
        assert!(matches!(
            effects.as_slice(),
            [Effect::AcknowledgeTransferProof, Effect::VerifyMoneroLock { tx_hash }] if *tx_hash == TX_HASH
        ));

        // FSM-30, FSM-31.
        let (state, _) = apply(&record, &state, Event::LockVerified(Ok(verified_lock())));
        assert!(matches!(state, State::XmrSeen { .. }));
        let (state, _) = observe(&record, &state, |o| {
            o.bitcoin.lock = confirmed(2);
            o.monero_lock_confirmations = 9;
        });
        assert!(matches!(state, State::XmrSeen { .. }));
        let (state, _) = observe(&record, &state, |o| {
            o.bitcoin.lock = confirmed(2);
            o.monero_lock_confirmations = 10;
        });
        assert!(matches!(state, State::XmrConfirmed { .. }));

        // FSM-32, FSM-72: the released signature is in the state before it is sent.
        let transition = step(
            &record,
            &TakerPolicy::default(),
            &advanced(),
            &state,
            &Event::Observed(Observation {
                now_secs: 2_100,
                bitcoin: BitcoinView {
                    lock: confirmed(2),
                    ..BitcoinView::default()
                },
                monero_lock_confirmations: 10,
                sweep_confirmations: 0,
            }),
        );
        let State::SigReady { released, .. } = transition.next_state().clone() else {
            panic!("expected SigReady");
        };
        let (state, _, effects) = transition.commit(ack());
        let [Effect::SendEncryptedSignature(request)] = effects.as_slice() else {
            panic!("expected exactly the send effect");
        };
        let (swap_id, sent) =
            decode_encrypted_signature_request(request.as_bytes()).expect("decodes");
        assert_eq!(&swap_id, record.swap_id());
        assert_eq!(sent, released);
        // The maker's own verification of what was sent passes (BTC-39).
        adaptor::verify_encrypted(
            record.graph().shared().taker_key(),
            &maker().spend_share.public_secp(),
            record
                .graph()
                .template(TxKind::Redeem)
                .expect("exists")
                .digest(),
            &sent,
        )
        .expect("valid for the maker");

        // FSM-33, FSM-35.
        let (state, _) = apply(&record, &state, acknowledged());
        assert!(matches!(state, State::SigSent { .. }));

        // FSM-36: the redeem is seen, fetched, and yields s_a.
        let (state, effects) = observe(&record, &state, |o| {
            o.bitcoin.lock = confirmed(4);
            o.bitcoin.redeem = TxStatus::InMempool;
        });
        assert!(has(&effects, |e| matches!(e, Effect::FetchRedeem(_))));
        let redeem = maker_redeem(&record, &released);
        let (state, _) = apply(&record, &state, Event::RedeemCandidate(redeem));
        let State::BtcRedeemed {
            maker_share,
            lock_tx,
        } = &state
        else {
            panic!("expected BtcRedeemed");
        };
        assert_eq!(
            *maker_share.to_le_bytes(),
            *maker().spend_share.to_le_bytes()
        );
        assert_eq!(
            *lock_tx,
            Some(MoneroLockRef::VerifiedByTaker(verified_lock()))
        );
        // XMR-80: the combined key opens the lock address.
        record.spend_key(maker_share).expect("opens the address");

        // FSM-39 to FSM-41.
        let (state, effects) = observe(&record, &state, |o| o.monero_lock_confirmations = 9);
        assert!(effects.is_empty() && matches!(state, State::BtcRedeemed { .. }));
        let (state, effects) = observe(&record, &state, |o| o.monero_lock_confirmations = 10);
        assert!(matches!(
            effects.as_slice(),
            [Effect::BuildSweep { lock_tx: Some(MoneroLockRef::VerifiedByTaker(lock)) }] if lock.txid == TX_HASH
        ));
        let transition = step(
            &record,
            &TakerPolicy::default(),
            &advanced(),
            &state,
            &Event::SweepSigned(vec![1, 2, 3]),
        );
        assert!(
            matches!(transition.next_state(), State::SweepBuilt { sweep, .. } if sweep == &[1, 2, 3])
        );
        let (state, _, effects) = transition.commit(ack());
        assert!(matches!(effects.as_slice(), [Effect::PublishSweep(bytes)] if bytes == &[1, 2, 3]));
        let (state, _) = apply(&record, &state, Event::SweepSubmitted);
        assert!(matches!(state, State::SweepPublished { .. }));
        let (state, effects) = observe(&record, &state, |_| {});
        assert!(
            matches!(effects.as_slice(), [Effect::PublishSweep(_)])
                && matches!(state, State::SweepPublished { .. })
        );
        // RVW-8: one confirmation is not final; the share stays in the state.
        let (state, effects) = observe(&record, &state, |o| o.sweep_confirmations = 1);
        assert!(effects.is_empty() && matches!(state, State::SweepPublished { .. }));
        let (state, effects) = observe(&record, &state, |o| o.sweep_confirmations = 9);
        assert!(effects.is_empty() && matches!(state, State::SweepPublished { .. }));
        // A reorganization drops it: published again.
        let (state, effects) = observe(&record, &state, |o| o.sweep_confirmations = 0);
        assert!(matches!(effects.as_slice(), [Effect::PublishSweep(_)]));
        let (state, _) = observe(&record, &state, |o| o.sweep_confirmations = 10);
        assert!(matches!(state, State::Redeemed) && state.is_terminal());
    }

    #[test]
    fn publish_deadline_before_the_flag_aborts() {
        // FSM-20: past the deadline with the flag clear, nothing left the device.
        let (_, record) = record("0");
        let (state, _, _) = start().commit(ack());
        let (state, effects) = observe(&record, &state, |o| o.now_secs = 2_311);
        assert!(matches!(state, State::Aborted) && effects.is_empty());
        // At the deadline itself the broadcast may still start.
        let (state, _, _) = start().commit(ack());
        let (state, effects) = observe(&record, &state, |o| o.now_secs = 2_310);
        assert!(matches!(
            state,
            State::LockSigned {
                broadcast_started: true
            }
        ));
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastLock(_))));
    }

    #[test]
    fn publish_deadline_after_the_flag_never_broadcasts() {
        // FSM-23: flag set, deadline passed, lock unseen.
        let (_, record) = record("0");
        let state = State::LockSigned {
            broadcast_started: true,
        };
        let (next, effects) = observe(&record, &state, |o| o.now_secs = 5_000);
        assert!(matches!(
            next,
            State::LockSigned {
                broadcast_started: true
            }
        ));
        assert!(!has(&effects, |e| matches!(e, Effect::BroadcastLock(_))));
        assert!(has(&effects, |e| matches!(e, Effect::InvalidateLock)));
        // Only a final invalidating spend makes the swap abortable again (SET-75).
        let (aborted, _) = apply(&record, &next, Event::LockInvalidated);
        assert!(matches!(aborted, State::Aborted));
        // If the lock is seen after all, the swap continues.
        let (locked, _) = observe(&record, &state, |o| {
            o.now_secs = 5_000;
            o.bitcoin.lock = TxStatus::InMempool;
        });
        assert!(matches!(locked, State::BtcLocked));
        // Before the deadline a repeat broadcasts the same transaction.
        let (_, effects) = observe(&record, &state, |_| {});
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastLock(_))));
        // The flag cannot be cleared by an invalidation event that arrives without it.
        let (unchanged, _) = apply(
            &record,
            &State::LockSigned {
                broadcast_started: false,
            },
            Event::LockInvalidated,
        );
        assert!(matches!(
            unchanged,
            State::LockSigned {
                broadcast_started: false
            }
        ));
    }

    #[test]
    fn setup_done_aborts_on_resume() {
        // FSM-16, SET-76.
        let (_, record) = record("0");
        let (state, effects) = apply(&record, &State::SetupDone, Event::Resumed);
        assert!(matches!(state, State::Aborted) && effects.is_empty());
    }

    #[test]
    fn transfer_proof_rules() {
        let (_, record) = record("0");
        // FSM-63: a proof from another peer is dropped without acknowledgment.
        let (state, effects) = apply(&record, &State::BtcLocked, proof_event(false));
        assert!(matches!(state, State::BtcLocked) && effects.is_empty());
        // FSM-65 rule 1: a repeat after processing is acknowledged and discarded.
        for state in [
            State::XmrSeen { tx_hash: TX_HASH },
            State::XmrConfirmed { tx_hash: TX_HASH },
            sweep_built(&record, vec![]),
        ] {
            let (next, effects) = apply(&record, &state, proof_event(true));
            assert!(matches!(
                effects.as_slice(),
                [Effect::AcknowledgeTransferProof]
            ));
            assert_eq!(format!("{next:?}"), format!("{state:?}"));
        }
        // FSM-65 rules 3 and 4: other states never acknowledge.
        for state in [
            State::WaitCancel,
            State::CancelDue,
            State::Canceled,
            State::Punished,
            State::LockSigned {
                broadcast_started: true,
            },
        ] {
            let (_, effects) = apply(&record, &state, proof_event(true));
            assert!(effects.is_empty());
        }
        // XMR-69: only the first proof is examined; a second hash does not replace it.
        let (state, _) = apply(&record, &State::BtcLocked, proof_event(true));
        let other = Event::TransferProof {
            proof: TransferProof {
                tx_hash: [0x88; 32],
                tx_key: [0; 32],
            },
            swap_id: test_swap_id(),
            peer: maker_peer(),
        };
        let (state, _) = apply(&record, &state, other);
        assert!(matches!(state, State::XmrCandidate { tx_hash } if tx_hash == TX_HASH));
        // FSM-26: the scan is an alternative source of the candidate.
        let (state, effects) = apply(
            &record,
            &State::BtcLocked,
            Event::LockFoundByScan { tx_hash: TX_HASH },
        );
        assert!(matches!(state, State::XmrCandidate { .. }));
        assert!(matches!(
            effects.as_slice(),
            [Effect::VerifyMoneroLock { .. }]
        ));
    }

    #[test]
    fn invalid_candidate_ends_the_happy_path() {
        // XMR-69, FSM-30.
        let (_, record) = record("0");
        let (state, effects) = apply(
            &record,
            &State::XmrCandidate { tx_hash: TX_HASH },
            Event::LockVerified(Err(MoneroLockRefusal::NoOutputToLockAddress)),
        );
        assert!(matches!(state, State::WaitCancel));
        assert!(has(&effects, |e| matches!(
            e,
            Effect::Notify(Notice::MoneroLockInvalid(
                MoneroLockRefusal::NoOutputToLockAddress
            ))
        )));
        // No second proof is accepted.
        let (state, effects) = apply(&record, &state, proof_event(true));
        assert!(matches!(state, State::WaitCancel) && effects.is_empty());
    }

    #[test]
    fn release_conditions() {
        // FSM-79, FSM-80, XMR-70, XMR-73.
        let (_, record) = record("0");
        let ready = State::XmrConfirmed { tx_hash: TX_HASH };
        let sends =
            |effects: &[Effect]| has(effects, |e| matches!(e, Effect::SendEncryptedSignature(_)));

        // Released at 15 lock confirmations; refused at 16 under the soft cutoff.
        let (state, effects) = observe(&record, &ready, |o| {
            o.bitcoin.lock = confirmed(15);
            o.monero_lock_confirmations = 10;
        });
        assert!(matches!(state, State::SigReady { .. }) && sends(&effects));
        let (state, effects) = observe(&record, &ready, |o| {
            o.bitcoin.lock = confirmed(16);
            o.monero_lock_confirmations = 10;
        });
        assert!(matches!(state, State::WaitCancel) && !sends(&effects));
        // Without the soft cutoff: released at 17, never at 18.
        let hard = TakerPolicy {
            soft_delivery_cutoff: false,
            ..TakerPolicy::default()
        };
        let at = |lock: u32| {
            let observation = Observation {
                now_secs: 2_100,
                bitcoin: BitcoinView {
                    lock: confirmed(lock),
                    ..BitcoinView::default()
                },
                monero_lock_confirmations: 10,
                sweep_confirmations: 0,
            };
            {
                let (state, _, effects) = step(
                    &record,
                    &hard,
                    &advanced(),
                    &ready,
                    &Event::Observed(observation),
                )
                .commit(ack());
                (state, effects)
            }
        };
        assert!(matches!(at(17).0, State::SigReady { .. }));
        let (state, effects) = at(18);
        assert!(matches!(state, State::WaitCancel) && !sends(&effects));
        assert_eq!(delivery_cutoff(&SwapNetwork::Mainnet.profile(), false), 18);
        assert_eq!(delivery_cutoff(&SwapNetwork::Mainnet.profile(), true), 16);

        // XMR-73: the count is read again; a reorganized lock is not released.
        let (state, effects) = observe(&record, &ready, |o| {
            o.bitcoin.lock = confirmed(5);
            o.monero_lock_confirmations = 9;
        });
        assert!(matches!(state, State::XmrSeen { .. }) && !sends(&effects));
        // FSM-79: not when an early refund is seen, not after the cancel timelock.
        let (state, effects) = observe(&record, &ready, |o| {
            o.bitcoin.lock = confirmed(5);
            o.bitcoin.early_refund = TxStatus::InMempool;
            o.monero_lock_confirmations = 10;
        });
        assert!(matches!(state, State::EarlyRefundSeen) && !sends(&effects));
        let (state, effects) = observe(&record, &ready, |o| {
            o.bitcoin.lock = confirmed(30);
            o.monero_lock_confirmations = 10;
        });
        assert!(matches!(state, State::CancelDue) && !sends(&effects));
        // FSM-80: the cutoff also ends the wait for a candidate.
        for state in [
            State::BtcLocked,
            State::XmrCandidate { tx_hash: TX_HASH },
            State::XmrSeen { tx_hash: TX_HASH },
        ] {
            let (next, _) = observe(&record, &state, |o| o.bitcoin.lock = confirmed(16));
            assert!(matches!(next, State::WaitCancel));
        }
    }

    #[test]
    fn delivery_retries_stop_at_the_makers_cutoff() {
        // FSM-71, FSM-73, FSM-80.
        let (_, record) = record("0");
        let state = to_sig_sent(&record);
        let sends =
            |effects: &[Effect]| has(effects, |e| matches!(e, Effect::SendEncryptedSignature(_)));
        let (_, effects) = observe(&record, &state, |o| o.bitcoin.lock = confirmed(18));
        assert!(sends(&effects));
        let (next, effects) = observe(&record, &state, |o| o.bitcoin.lock = confirmed(19));
        assert!(!sends(&effects) && matches!(next, State::SigSent { .. }));
        // Never while the redeem is seen.
        let (_, effects) = observe(&record, &state, |o| {
            o.bitcoin.lock = confirmed(5);
            o.bitcoin.redeem = TxStatus::InMempool;
        });
        assert!(!sends(&effects));
        // The same bytes on every retry (FSM-72).
        let (_, first) = observe(&record, &state, |o| o.bitcoin.lock = confirmed(5));
        let (_, second) = observe(&record, &state, |o| o.bitcoin.lock = confirmed(6));
        let bytes = |effects: &[Effect]| match effects {
            [Effect::SendEncryptedSignature(bytes)] => bytes.clone(),
            other => panic!("unexpected {other:?}"),
        };
        assert_eq!(bytes(&first), bytes(&second));
    }

    #[test]
    fn cancel_and_full_refund_path() {
        let (_, record) = record("0");
        let cancel_txid = record
            .graph()
            .template(TxKind::Cancel)
            .expect("exists")
            .txid();
        let refund_txid = record
            .graph()
            .template(TxKind::FullRefund)
            .expect("exists")
            .txid();

        // FSM-29, FSM-81.
        let (state, _) = observe(&record, &State::BtcLocked, |o| {
            o.bitcoin.lock = confirmed(30)
        });
        assert!(matches!(state, State::CancelDue));
        // FSM-42 branch 4.
        let (state, effects) = observe(&record, &state, |o| o.bitcoin.lock = confirmed(30));
        assert!(matches!(state, State::CancelPublished));
        assert!(
            matches!(effects.as_slice(), [Effect::BroadcastCancel(tx)] if tx.txid() == cancel_txid)
        );
        // BTC-89: broadcast again while unconfirmed.
        let (state, effects) = observe(&record, &state, |o| {
            o.bitcoin.lock = confirmed(31);
            o.bitcoin.cancel = TxStatus::InMempool;
        });
        assert!(
            matches!(state, State::CancelPublished)
                && has(&effects, |e| matches!(e, Effect::BroadcastCancel(_)))
        );
        // FSM-43.
        let (state, effects) = observe(&record, &state, |o| o.bitcoin.cancel = confirmed(1));
        assert!(matches!(state, State::Canceled) && effects.is_empty());

        // FSM-83, BTC-82: no refund is revealed before cancel is three deep.
        for depth in [1, 2] {
            let (next, effects) = observe(&record, &state, |o| o.bitcoin.cancel = confirmed(depth));
            assert!(matches!(next, State::Canceled));
            assert!(!has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
        }
        let (state, effects) = observe(&record, &state, |o| o.bitcoin.cancel = confirmed(3));
        assert!(matches!(state, State::FullRefundPublished));
        assert!(
            matches!(effects.as_slice(), [Effect::BroadcastRefund(tx)] if tx.txid() == refund_txid)
        );
        // FSM-45: re-broadcast while not final.
        let (state, effects) = observe(&record, &state, |o| o.bitcoin.cancel = confirmed(4));
        assert!(
            matches!(state, State::FullRefundPublished)
                && has(&effects, |e| matches!(e, Effect::BroadcastRefund(_)))
        );
        // RVW-6: one confirmation is not the outcome yet; nothing is sent again.
        let (state, effects) = observe(&record, &state, |o| {
            o.bitcoin.cancel = confirmed(5);
            o.bitcoin.full_refund = confirmed(1);
        });
        assert!(matches!(state, State::FullRefundPublished) && effects.is_empty());
        let (state, _) = observe(&record, &state, |o| {
            o.bitcoin.cancel = confirmed(7);
            o.bitcoin.full_refund = confirmed(OUTCOME_CONFIRMATIONS);
        });
        assert!(matches!(state, State::Refunded) && state.is_terminal());
    }

    #[test]
    fn refund_is_never_broadcast_while_cancel_is_unconfirmed() {
        // BTC-44, BTC-82, BTC-89: a reorganization that unconfirms cancel.
        let (_, record) = record("0");
        for state in [State::Canceled, State::FullRefundPublished] {
            for cancel in [TxStatus::Unseen, TxStatus::InMempool] {
                let (next, effects) = observe(&record, &state, |o| o.bitcoin.cancel = cancel);
                assert!(!has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
                assert!(has(&effects, |e| matches!(e, Effect::BroadcastCancel(_))));
                assert_eq!(format!("{next:?}"), format!("{state:?}"));
            }
        }
    }

    #[test]
    fn refund_depth_yields_to_the_punish_deadline() {
        // FSM-83 with FSM-112: inside the 24-block margin the refund goes out at once.
        let profile = SwapNetwork::Mainnet.profile();
        assert_eq!(refund_cancel_depth(&profile, true, 1), 3);
        assert_eq!(refund_cancel_depth(&profile, false, 1), 1);
        assert_eq!(refund_cancel_depth(&profile, true, 119), 3);
        assert_eq!(refund_cancel_depth(&profile, true, 120), 1);
        // BTC-57: an emergency notice when fewer than 36 blocks are left.
        let (_, record) = record("0");
        let (state, effects) = observe(&record, &State::FullRefundPublished, |o| {
            o.bitcoin.cancel = confirmed(109)
        });
        assert!(matches!(state, State::FullRefundPublished));
        assert!(has(&effects, |e| matches!(
            e,
            Effect::Notify(Notice::RefundEmergency { blocks_left: 35 })
        )));
        let (_, effects) = observe(&record, &State::FullRefundPublished, |o| {
            o.bitcoin.cancel = confirmed(108)
        });
        assert!(!has(&effects, |e| matches!(
            e,
            Effect::Notify(Notice::RefundEmergency { .. })
        )));
    }

    #[test]
    fn timelock_expiry_alone_is_not_punishment() {
        // FSM-52, BTC-58: past T_punish the refund is still attempted until punish is final.
        let (_, record) = record("0");
        let (state, effects) = observe(&record, &State::Canceled, |o| {
            o.bitcoin.cancel = confirmed(200)
        });
        assert!(matches!(state, State::FullRefundPublished));
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
        // A punish seen only in a mempool does not stop it either (FSM-51, FSM-110).
        let (state, effects) = observe(&record, &State::FullRefundPublished, |o| {
            o.bitcoin.cancel = confirmed(200);
            o.bitcoin.punish = TxStatus::InMempool;
        });
        assert!(matches!(state, State::FullRefundPublished));
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
        // A final punish is punishment, from every post-cancel state.
        for state in [
            State::CancelPublished,
            State::Canceled,
            State::FullRefundPublished,
            State::PartialRefundPublished,
        ] {
            let (next, effects) = observe(&record, &state, |o| {
                o.bitcoin.cancel = confirmed(150);
                o.bitcoin.punish = confirmed(1);
            });
            assert!(matches!(next, State::Punished));
            assert!(!has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
        }
    }

    #[test]
    fn partial_refund_and_deposit_paths() {
        let (_, record) = record("0.02");
        assert!(!record.has_full_refund());
        let partial_txid = record
            .graph()
            .template(TxKind::PartialRefund)
            .expect("exists")
            .txid();
        let reclaim_txid = record
            .graph()
            .template(TxKind::Reclaim)
            .expect("exists")
            .txid();

        let (state, effects) = observe(&record, &State::Canceled, |o| {
            o.bitcoin.cancel = confirmed(3)
        });
        assert!(matches!(state, State::PartialRefundPublished));
        assert!(
            matches!(effects.as_slice(), [Effect::BroadcastRefund(tx)] if tx.txid() == partial_txid)
        );
        let (state, _) = observe(&record, &state, |o| {
            o.bitcoin.cancel = confirmed(4);
            o.bitcoin.partial_refund = confirmed(1);
        });
        assert!(matches!(state, State::PartiallyRefunded));
        // FSM-46.
        let (state, _) = observe(&record, &state, |o| o.bitcoin.partial_refund = confirmed(1));
        assert!(matches!(state, State::WaitReclaim));
        let (state, effects) =
            observe(&record, &state, |o| o.bitcoin.partial_refund = confirmed(1));
        assert!(matches!(state, State::WaitReclaim) && effects.is_empty());
        let (state, effects) =
            observe(&record, &state, |o| o.bitcoin.partial_refund = confirmed(2));
        assert!(matches!(state, State::ReclaimPublished));
        assert!(
            matches!(effects.as_slice(), [Effect::BroadcastReclaim(tx)] if tx.txid() == reclaim_txid)
        );
        // RVW-6: one confirmation is not the outcome yet; nothing is sent again.
        let (state, effects) = observe(&record, &state, |o| {
            o.bitcoin.partial_refund = confirmed(3);
            o.bitcoin.reclaim = confirmed(1);
        });
        assert!(matches!(state, State::ReclaimPublished) && effects.is_empty());
        let (done, _) = observe(&record, &state, |o| {
            o.bitcoin.partial_refund = confirmed(5);
            o.bitcoin.reclaim = confirmed(OUTCOME_CONFIRMATIONS);
        });
        assert!(matches!(done, State::ReclaimDone) && done.is_terminal());

        // FSM-110: a withhold seen only in a mempool does not stop the reclaim.
        let (next, effects) = observe(&record, &State::WaitReclaim, |o| {
            o.bitcoin.partial_refund = confirmed(2);
            o.bitcoin.withhold = TxStatus::InMempool;
        });
        assert!(
            matches!(next, State::ReclaimPublished)
                && has(&effects, |e| matches!(e, Effect::BroadcastReclaim(_)))
        );
        // FSM-51: a final withhold ends it, from each deposit state.
        for state in [
            State::WaitReclaim,
            State::ReclaimDue,
            State::ReclaimPublished,
        ] {
            let (next, effects) = observe(&record, &state, |o| {
                o.bitcoin.partial_refund = confirmed(3);
                o.bitcoin.withhold = confirmed(1);
            });
            assert!(matches!(next, State::WithholdSeen));
            assert!(!has(&effects, |e| matches!(e, Effect::BroadcastReclaim(_))));
        }
        let (withheld, _) = observe(&record, &State::WithholdSeen, |o| {
            o.bitcoin.withhold = confirmed(1)
        });
        assert!(
            matches!(withheld, State::Withheld)
                && withheld.is_one_pass()
                && !withheld.is_terminal()
        );
        // FSM-14: one pass, no loop.
        let (still, effects) = observe(&record, &withheld, |o| o.bitcoin.withhold = confirmed(9));
        assert!(matches!(still, State::Withheld) && effects.is_empty());
        let (mercy, _) = observe(&record, &withheld, |o| {
            o.bitcoin.withhold = confirmed(9);
            o.bitcoin.mercy = TxStatus::InMempool;
        });
        assert!(matches!(mercy, State::MercySeen));
        // RVW-6: provisional below the policy depth.
        let (mercy, _) = observe(&record, &mercy, |o| o.bitcoin.mercy = confirmed(1));
        assert!(matches!(mercy, State::MercySeen));
        let (done, _) = observe(&record, &mercy, |o| {
            o.bitcoin.mercy = confirmed(OUTCOME_CONFIRMATIONS);
        });
        assert!(matches!(done, State::MercyDone) && done.is_terminal());

        // BTC-88: a partial refund that dropped out is broadcast again before any reclaim.
        let (next, effects) = observe(&record, &State::ReclaimDue, |o| {
            o.bitcoin.cancel = confirmed(10);
            o.bitcoin.partial_refund = TxStatus::Unseen;
        });
        assert!(matches!(next, State::ReclaimDue));
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
        assert!(!has(&effects, |e| matches!(e, Effect::BroadcastReclaim(_))));
        // And cancel first when that dropped out as well (BTC-82).
        let (_, effects) = observe(&record, &State::ReclaimDue, |_| {});
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastCancel(_))));
        assert!(!has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
    }

    #[test]
    fn early_refund_paths() {
        let (_, record) = record("0");
        // FSM-28.
        for state in [
            State::BtcLocked,
            State::XmrCandidate { tx_hash: TX_HASH },
            State::XmrSeen { tx_hash: TX_HASH },
            State::WaitCancel,
            to_sig_sent(&record),
        ] {
            let (next, _) = observe(&record, &state, |o| {
                o.bitcoin.lock = confirmed(2);
                o.bitcoin.early_refund = TxStatus::InMempool;
            });
            assert!(matches!(next, State::EarlyRefundSeen));
            // RVW-6: provisional below the policy depth.
            let (seen, _) = observe(&record, &state, |o| {
                o.bitcoin.lock = confirmed(2);
                o.bitcoin.early_refund = confirmed(1);
            });
            assert!(matches!(seen, State::EarlyRefundSeen));
            let (done, _) = observe(&record, &seen, |o| {
                o.bitcoin.lock = confirmed(4);
                o.bitcoin.early_refund = confirmed(OUTCOME_CONFIRMATIONS);
            });
            assert!(matches!(done, State::EarlyRefunded) && done.is_terminal());
        }
        // FSM-47: not guaranteed to confirm before T_C.
        let (state, _) = observe(&record, &State::EarlyRefundSeen, |o| {
            o.bitcoin.lock = confirmed(30);
            o.bitcoin.early_refund = TxStatus::InMempool;
        });
        assert!(matches!(state, State::CancelDue));
        // FSM-53: still seen in a mempool after T_C: cancel is attempted on
        // every pass and the state does not flap.
        for _ in 0..3 {
            let (next, effects) = observe(&record, &state, |o| {
                o.bitcoin.lock = confirmed(31);
                o.bitcoin.early_refund = TxStatus::InMempool;
            });
            assert!(matches!(next, State::CancelDue));
            assert!(has(&effects, |e| matches!(e, Effect::BroadcastCancel(_))));
        }
        // BTC-63: it proceeds once the early refund disappears, or completes when it confirms.
        let (next, _) = observe(&record, &state, |o| o.bitcoin.lock = confirmed(32));
        assert!(matches!(next, State::CancelPublished));
        let (next, _) = observe(&record, &state, |o| {
            o.bitcoin.lock = confirmed(34);
            o.bitcoin.early_refund = confirmed(OUTCOME_CONFIRMATIONS);
        });
        assert!(matches!(next, State::EarlyRefunded));
    }

    #[test]
    fn a_released_swap_waits_for_a_confirmed_redeem_and_extracts_from_it() {
        // XMR-79, FSM-38, FSM-83, FSM-84, BTC-48, BTC-79.
        let (_, record) = record("0");
        let sent = to_sig_sent(&record);
        let State::SigSent { released, .. } = &sent else {
            panic!("expected SigSent")
        };
        let redeem = maker_redeem(&record, released);
        for state in [
            sent.clone(),
            State::WaitCancel,
            State::CancelDue,
            State::EarlyRefundSeen,
            State::BtcLocked,
        ] {
            // The lock outpoint is spent by the redeem: nothing on the cancel
            // path is broadcast, and the transaction is fetched.
            let (next, effects) = observe(&record, &state, |o| {
                o.bitcoin.lock = confirmed(40);
                o.bitcoin.redeem = confirmed(1);
            });
            assert!(
                has(&effects, |e| matches!(e, Effect::FetchRedeem(_))),
                "{state:?}"
            );
            assert!(
                !has(&effects, |e| matches!(
                    e,
                    Effect::BroadcastCancel(_) | Effect::BroadcastRefund(_)
                )),
                "{state:?}"
            );
            assert_eq!(state_tag(&next), state_tag(&state));
            // The deterministic signer regenerates the released signature when the state lost it.
            let (next, _) = apply(&record, &state, Event::RedeemCandidate(redeem.clone()));
            assert!(matches!(next, State::BtcRedeemed { .. }), "{state:?}");
        }
        // FSM-84: once redeemed, no refund is ever produced.
        let (redeemed, _) = apply(&record, &sent, Event::RedeemCandidate(redeem));
        let (next, effects) = observe(&record, &redeemed, |o| {
            o.bitcoin.lock = confirmed(60);
            o.bitcoin.redeem = confirmed(10);
        });
        assert!(matches!(next, State::BtcRedeemed { .. }) && effects.is_empty());
    }

    fn state_tag(state: &State) -> String {
        format!("{state:?}")
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect()
    }

    #[test]
    fn a_view_that_cannot_be_one_chain_decides_nothing() {
        // RVW-5.
        let (_, record) = record("0");
        let faulty = |edit: &dyn Fn(&mut BitcoinView)| {
            let mut view = BitcoinView {
                lock: confirmed(200),
                ..BitcoinView::default()
            };
            edit(&mut view);
            view
        };
        let cases: Vec<(BitcoinView, ViewFault)> = vec![
            // The redeem and the cancel both spend the lock output.
            (
                faulty(&|v| {
                    v.cancel = confirmed(5);
                    v.redeem = confirmed(1);
                }),
                ViewFault::ConflictingSpendsConfirmed,
            ),
            (
                faulty(&|v| {
                    v.cancel = confirmed(100);
                    v.punish = confirmed(2);
                    v.full_refund = confirmed(1);
                }),
                ViewFault::ConflictingSpendsConfirmed,
            ),
            // A punish needs 144 blocks on the cancel transaction (mainnet).
            (
                faulty(&|v| {
                    v.cancel = confirmed(144);
                    v.punish = confirmed(1);
                }),
                ViewFault::TimelockNotMet,
            ),
            // A cancel needs 30 blocks on the lock.
            (
                faulty(&|v| {
                    v.lock = confirmed(30);
                    v.cancel = confirmed(1);
                }),
                ViewFault::TimelockNotMet,
            ),
            // A refund in the same block as the cancel it spends.
            (
                faulty(&|v| {
                    v.cancel = confirmed(3);
                    v.full_refund = confirmed(3);
                }),
                ViewFault::TimelockNotMet,
            ),
            // A child of a transaction that is not confirmed.
            (
                faulty(&|v| v.punish = confirmed(1)),
                ViewFault::ChildDeeperThanParent,
            ),
            (
                faulty(&|v| {
                    v.lock = TxStatus::InMempool;
                    v.redeem = confirmed(1);
                }),
                ViewFault::ChildDeeperThanParent,
            ),
            (
                faulty(&|v| {
                    v.lock = confirmed(2);
                    v.early_refund = confirmed(3);
                }),
                ViewFault::ChildDeeperThanParent,
            ),
        ];
        for (view, fault) in &cases {
            assert_eq!(view_fault(record.profile(), view), Some(*fault), "{view:?}");
            for state in [
                to_sig_sent(&record),
                State::BtcLocked,
                State::WaitCancel,
                State::CancelDue,
                State::CancelPublished,
                State::Canceled,
                State::FullRefundPublished,
            ] {
                let event = Event::Observed(Observation {
                    now_secs: 2_100,
                    bitcoin: *view,
                    ..Observation::default()
                });
                let (next, progress, effects) = run(
                    &record,
                    &TakerPolicy::default(),
                    &advanced(),
                    &state,
                    &event,
                );
                // No state change, no broadcast, no fetch: only the notice.
                assert_eq!(state_tag(&next), state_tag(&state), "{view:?}");
                assert_eq!(progress, advanced());
                assert!(
                    matches!(
                        effects.as_slice(),
                        [Effect::Notify(Notice::ObservationFaulty(found))] if found == fault
                    ),
                    "{state:?} {view:?}: {effects:?}"
                );
            }
        }
        // The boundary on the other side: these are possible chains.
        for view in [
            faulty(&|v| {
                v.cancel = confirmed(145);
                v.punish = confirmed(1);
            }),
            faulty(&|v| {
                v.lock = confirmed(31);
                v.cancel = confirmed(1);
            }),
            faulty(&|v| {
                v.cancel = confirmed(4);
                v.full_refund = confirmed(3);
            }),
            faulty(&|v| {
                v.lock = confirmed(3);
                v.redeem = confirmed(3);
            }),
        ] {
            assert_eq!(view_fault(record.profile(), &view), None, "{view:?}");
        }
    }

    #[test]
    fn an_unreleased_swap_ignores_a_redeem_claim() {
        // RVW-4: the signature never left the device, so there is no redeem.
        let (_, record) = record("0");
        let unreleased = Progress {
            verified_lock: Some(verified_lock()),
            ..Progress::default()
        };
        let policy = TakerPolicy::default();
        let claim = |cancel: TxStatus, redeem: TxStatus, lock: u32| {
            Event::Observed(Observation {
                now_secs: 2_100,
                bitcoin: BitcoinView {
                    lock: confirmed(lock),
                    redeem,
                    cancel,
                    ..BitcoinView::default()
                },
                ..Observation::default()
            })
        };
        let noticed = |effects: &[Effect]| {
            has(effects, |e| {
                matches!(e, Effect::Notify(Notice::RedeemClaimedWithoutRelease))
            })
        };
        let fetched = |effects: &[Effect]| has(effects, |e| matches!(e, Effect::FetchRedeem(_)));
        // The cancel timelock expired: cancel goes out although a source
        // claims a confirmed redeem.
        let (state, _, effects) = run(
            &record,
            &policy,
            &unreleased,
            &State::CancelDue,
            &claim(TxStatus::Unseen, confirmed(3), 40),
        );
        assert!(noticed(&effects) && !fetched(&effects));
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastCancel(_))));
        assert!(matches!(state, State::CancelDue | State::CancelPublished));
        // Cancel is confirmed: the refund goes out, claim or not.
        for redeem in [TxStatus::InMempool, TxStatus::Unseen] {
            let (state, _, effects) = run(
                &record,
                &policy,
                &unreleased,
                &State::Canceled,
                &claim(confirmed(2), redeem, 40),
            );
            assert!(matches!(state, State::FullRefundPublished), "{redeem:?}");
            assert!(has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
            assert_eq!(noticed(&effects), redeem.is_seen());
        }
        // A transaction handed over as the redeem is not evaluated at all.
        let sent = to_sig_sent(&record);
        let State::SigSent { released, .. } = &sent else {
            panic!("expected SigSent")
        };
        let redeem = maker_redeem(&record, released);
        let (state, progress, effects) = run(
            &record,
            &policy,
            &unreleased,
            &State::WaitCancel,
            &Event::RedeemCandidate(redeem),
        );
        assert!(matches!(state, State::WaitCancel) && noticed(&effects));
        assert_eq!(progress, unreleased);
    }

    #[test]
    fn restored_history_never_assumes_a_signature_was_withheld() {
        let (_, record) = record("0");
        let policy = TakerPolicy {
            release_history_incomplete: true,
            ..TakerPolicy::default()
        };
        let progress = Progress {
            verified_lock: Some(verified_lock()),
            ..Progress::default()
        };
        for depth in 1..=3 {
            let observation = Event::Observed(Observation {
                now_secs: 2100,
                bitcoin: BitcoinView {
                    lock: confirmed(40),
                    cancel: confirmed(depth),
                    ..BitcoinView::default()
                },
                ..Observation::default()
            });
            let (_, _, effects) = run(&record, &policy, &progress, &State::Canceled, &observation);
            assert_eq!(
                has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))),
                depth == 3
            );
        }
        let State::SigSent { released, .. } = to_sig_sent(&record) else {
            panic!("expected a signed fixture")
        };
        let seen = Event::RedeemCandidate(maker_redeem(&record, &released));
        let (state, _, _) = run(&record, &policy, &progress, &State::WaitCancel, &seen);
        assert!(matches!(state, State::BtcRedeemed { .. }));
        let (missing, _, _) = run(
            &record,
            &policy,
            &Progress::default(),
            &State::WaitCancel,
            &seen,
        );
        assert!(matches!(missing, State::WaitCancel));
    }

    #[test]
    fn a_redeem_in_a_mempool_is_evaluated_before_the_refund_is_revealed() {
        // RVW-7.
        let (_, record) = record("0");
        let policy = TakerPolicy::default();
        let view = |redeem: TxStatus| {
            Event::Observed(Observation {
                now_secs: 2_100,
                bitcoin: BitcoinView {
                    lock: confirmed(60),
                    cancel: confirmed(10),
                    redeem,
                    ..BitcoinView::default()
                },
                ..Observation::default()
            })
        };
        let refunds =
            |effects: &[Effect]| has(effects, |e| matches!(e, Effect::BroadcastRefund(_)));
        // The step that sees the claim fetches it and reveals nothing.
        let (state, progress, effects) = run(
            &record,
            &policy,
            &advanced(),
            &State::Canceled,
            &view(TxStatus::InMempool),
        );
        assert!(matches!(state, State::Canceled));
        assert!(has(&effects, |e| matches!(e, Effect::FetchRedeem(_))) && !refunds(&effects));
        assert!(!progress.redeem_claim_rejected);
        // The same view again decides the same: the verdict is what moves it.
        let (_, _, effects) = run(
            &record,
            &policy,
            &progress,
            &state,
            &view(TxStatus::InMempool),
        );
        assert!(!refunds(&effects));

        // Verdict one: the source has no such transaction.
        let (state, rejected, effects) = run(
            &record,
            &policy,
            &progress,
            &state,
            &Event::RedeemUnavailable,
        );
        assert!(matches!(state, State::Canceled) && effects.is_empty());
        assert!(rejected.redeem_claim_rejected);
        let (next, kept, effects) = run(
            &record,
            &policy,
            &rejected,
            &state,
            &view(TxStatus::InMempool),
        );
        assert!(matches!(next, State::FullRefundPublished) && refunds(&effects));
        assert!(kept.redeem_claim_rejected);

        // Verdict two: a transaction that is not the maker's redeem.
        let sent = to_sig_sent(&record);
        let State::SigSent { released, .. } = &sent else {
            panic!("expected SigSent")
        };
        let mut stripped = maker_redeem(&record, released);
        stripped.inputs[0].witness.clear();
        let (_, rejected, _) = run(
            &record,
            &policy,
            &advanced(),
            &State::Canceled,
            &Event::RedeemCandidate(stripped),
        );
        assert!(rejected.redeem_claim_rejected);

        // The verdict belongs to that sighting: once no redeem is reported
        // it is forgotten, and a later sighting is evaluated afresh.
        let (_, cleared, effects) = run(
            &record,
            &policy,
            &rejected,
            &State::Canceled,
            &view(TxStatus::Unseen),
        );
        assert!(!cleared.redeem_claim_rejected && refunds(&effects));
        let (_, _, effects) = run(
            &record,
            &policy,
            &cleared,
            &State::Canceled,
            &view(TxStatus::InMempool),
        );
        assert!(!refunds(&effects));
        // Cancel reveals nothing and is not held back by the claim (FSM-110).
        let due = Event::Observed(Observation {
            now_secs: 2_100,
            bitcoin: BitcoinView {
                lock: confirmed(40),
                redeem: TxStatus::InMempool,
                ..BitcoinView::default()
            },
            ..Observation::default()
        });
        let (_, _, effects) = run(&record, &policy, &advanced(), &State::CancelDue, &due);
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastCancel(_))));
    }

    #[test]
    fn release_needs_a_confirmed_lock_below_the_cutoff_in_the_same_observation() {
        // RVW-2, RVW-3.
        let (_, record) = record("0");
        let policy = TakerPolicy::default();
        let verified = Progress {
            verified_lock: Some(verified_lock()),
            ..Progress::default()
        };
        let confirmed_state = State::XmrConfirmed { tx_hash: TX_HASH };
        let at = |lock: TxStatus, monero: u64| {
            Event::Observed(Observation {
                now_secs: 2_100,
                bitcoin: BitcoinView {
                    lock,
                    ..BitcoinView::default()
                },
                monero_lock_confirmations: monero,
                ..Observation::default()
            })
        };
        let sends =
            |effects: &[Effect]| has(effects, |e| matches!(e, Effect::SendEncryptedSignature(_)));
        // An unseen or unconfirmed lock is no evidence: nothing is released.
        for lock in [TxStatus::Unseen, TxStatus::InMempool] {
            let (state, progress, effects) =
                run(&record, &policy, &verified, &confirmed_state, &at(lock, 10));
            assert!(matches!(state, State::XmrConfirmed { .. }), "{lock:?}");
            assert!(!sends(&effects) && !progress.signature_released, "{lock:?}");
        }
        // Confirmed and below the cutoff: released, and recorded as such.
        let (ready, released, effects) = run(
            &record,
            &policy,
            &verified,
            &confirmed_state,
            &at(confirmed(3), 10),
        );
        assert!(matches!(ready, State::SigReady { .. }) && sends(&effects));
        assert!(released.signature_released);

        // Before the first acknowledgment every transmission is re-checked,
        // including the first one after a restart in `SigReady`.
        let (resumed, _, effects) = run(&record, &policy, &released, &ready, &Event::Resumed);
        assert!(matches!(resumed, State::SigReady { .. }) && effects.is_empty());
        for (lock, monero) in [
            (TxStatus::Unseen, 10),
            (TxStatus::InMempool, 10),
            // The Monero lock fell below the release depth.
            (confirmed(3), 9),
            (confirmed(3), 0),
            // The maker's cutoff has passed (30 - 12 on mainnet).
            (confirmed(19), 10),
        ] {
            let (state, _, effects) = run(&record, &policy, &released, &ready, &at(lock, monero));
            assert!(!sends(&effects), "{lock:?} {monero}");
            assert!(matches!(state, State::SigReady { .. }), "{lock:?} {monero}");
        }
        // An early refund in sight: no transmission.
        let early = Event::Observed(Observation {
            now_secs: 2_100,
            bitcoin: BitcoinView {
                lock: confirmed(3),
                early_refund: TxStatus::InMempool,
                ..BitcoinView::default()
            },
            monero_lock_confirmations: 10,
            ..Observation::default()
        });
        let (_, _, effects) = run(&record, &policy, &released, &ready, &early);
        assert!(!sends(&effects));
        // All conditions met again: the same bytes go out.
        let (_, _, effects) = run(&record, &policy, &released, &ready, &at(confirmed(4), 12));
        assert!(sends(&effects));
    }

    #[test]
    fn failed_extraction_never_blocks_the_cancel_path() {
        // BTC-79: a served transaction with the right id and a stripped witness.
        let (_, record) = record("0");
        let sent = to_sig_sent(&record);
        let State::SigSent { released, .. } = &sent else {
            panic!("expected SigSent")
        };
        let mut stripped = maker_redeem(&record, released);
        stripped.inputs[0].witness.clear();
        let (state, effects) = apply(&record, &State::CancelDue, Event::RedeemCandidate(stripped));
        assert!(matches!(state, State::CancelDue));
        assert!(has(&effects, |e| matches!(
            e,
            Effect::Notify(Notice::RedeemExtractionFailed(
                ExtractError::NoTakerSignature
            ))
        )));
        // With the redeem claimed in a mempool only, cancel still goes out.
        let (state, effects) = observe(&record, &state, |o| {
            o.bitcoin.lock = confirmed(30);
            o.bitcoin.redeem = TxStatus::InMempool;
        });
        assert!(matches!(state, State::CancelPublished));
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastCancel(_))));
        assert!(has(&effects, |e| matches!(e, Effect::FetchRedeem(_))));
    }

    #[test]
    fn cannot_stay_awake_means_no_cancel_broadcast() {
        // FSM-113.
        let (_, record) = record("0");
        let policy = TakerPolicy {
            can_follow_cancel_with_refund: false,
            ..TakerPolicy::default()
        };
        let observation = |edit: &dyn Fn(&mut Observation)| {
            let mut observation = Observation {
                now_secs: 2_100,
                ..Observation::default()
            };
            edit(&mut observation);
            plausible(&record, &mut observation.bitcoin);
            Event::Observed(observation)
        };
        let (state, _, effects) = step(
            &record,
            &policy,
            &advanced(),
            &State::CancelDue,
            &observation(&|o| o.bitcoin.lock = confirmed(30)),
        )
        .commit(ack());
        assert!(matches!(state, State::CancelDue));
        assert!(!has(&effects, |e| matches!(e, Effect::BroadcastCancel(_))));
        assert!(has(&effects, |e| matches!(
            e,
            Effect::Notify(Notice::CancelWithheldCannotStayAwake)
        )));
        // The maker cancels by itself (FSM-105); the taker then follows.
        let (state, _, effects) = step(
            &record,
            &policy,
            &advanced(),
            &state,
            &observation(&|o| {
                o.bitcoin.lock = confirmed(31);
                o.bitcoin.cancel = confirmed(1);
            }),
        )
        .commit(ack());
        assert!(matches!(state, State::CancelPublished));
        assert!(!has(&effects, |e| matches!(e, Effect::BroadcastCancel(_))));
    }

    #[test]
    fn cooperative_redeem() {
        // FSM-48, FSM-56, FSM-74 to FSM-77, XMR-105 to XMR-108.
        let (_, record) = record("0");
        let punished = State::Punished;
        // One pass per resume.
        let (state, effects) = apply(&record, &punished, Event::Resumed);
        assert!(matches!(state, State::Punished));
        assert!(
            matches!(effects.as_slice(), [Effect::RequestCooperativeRedeem(body)] if *body == encode_cooperative_redeem_request(record.swap_id()))
        );
        let (state, effects) = observe(&record, &punished, |o| {
            o.bitcoin.cancel = confirmed(300);
            o.bitcoin.punish = confirmed(OUTCOME_CONFIRMATIONS);
        });
        assert!(matches!(state, State::Punished) && effects.is_empty());

        let answer = |swap_id: SwapId, s_a: [u8; 32]| Event::CooperativeRedeem {
            peer: maker_peer(),
            response: CooperativeRedeemResponse::Fullfilled {
                swap_id,
                s_a,
                lock_transfer_proof: TransferProof {
                    tx_hash: [0x99; 32],
                    tx_key: [0; 32],
                },
            },
        };
        let good = *maker().spend_share.to_le_bytes();
        // Valid: persisted at once, and the hash the taker verified itself is kept.
        let (state, _) = apply(&record, &punished, answer(*record.swap_id(), good));
        assert!(matches!(
            &state,
            State::BtcRedeemed { lock_tx: Some(MoneroLockRef::VerifiedByTaker(lock)), .. } if lock.txid == TX_HASH
        ));
        // Without a verified hash the answer's hash is used, marked as unverified (XMR-108).
        let (state, _, _) = run(
            &record,
            &TakerPolicy::default(),
            &Progress::default(),
            &State::Punished,
            &answer(*record.swap_id(), good),
        );
        assert!(matches!(
            &state,
            State::BtcRedeemed { lock_tx: Some(MoneroLockRef::ClaimedByMaker(hash)), .. } if *hash == [0x99; 32]
        ));

        // FSM-77: another swap's identifier, a wrong scalar, a non-canonical scalar.
        let mut wrong = good;
        wrong[0] ^= 1;
        for event in [
            answer(SwapId::from_bytes([0; 16]), good),
            answer(*record.swap_id(), wrong),
            answer(*record.swap_id(), [0xff; 32]),
        ] {
            let (state, effects) = apply(&record, &punished, event);
            assert!(matches!(state, State::Punished));
            assert!(has(&effects, |e| matches!(
                e,
                Effect::Notify(Notice::CooperativeRedeemInvalid)
            )));
        }
        // A rejection leaves the swap resumable (XMR-112).
        let rejected = Event::CooperativeRedeem {
            peer: maker_peer(),
            response: CooperativeRedeemResponse::Rejected {
                swap_id: *record.swap_id(),
                reason: RejectReason::SwapInvalidState,
            },
        };
        let (state, effects) = apply(&record, &punished, rejected.clone());
        assert!(matches!(state, State::Punished));
        assert!(has(&effects, |e| matches!(
            e,
            Effect::Notify(Notice::CooperativeRedeemRejected(
                RejectReason::SwapInvalidState
            ))
        )));
        // An answer in any other state is ignored.
        let (state, effects) = apply(&record, &State::Canceled, answer(*record.swap_id(), good));
        assert!(matches!(state, State::Canceled) && effects.is_empty());
        let _ = rejected;
    }

    #[test]
    fn already_swept_output_completes_the_swap() {
        // FSM-40, XMR-87.
        let (_, record) = record("0");
        let spent = |confirmations| {
            Event::SweepEvidence(SweepEvidence {
                absent_for_blocks: 0,
                key_image: KeyImageEvidence::SpentByAnother { confirmations },
            })
        };
        for state in [
            sweep_built(&record, vec![1]),
            sweep_published(&record, vec![1]),
        ] {
            let (next, _) = apply(&record, &state, spent(Some(MONERO_SPENDABLE_CONFIRMATIONS)));
            assert!(matches!(next, State::Redeemed));
            // RVW-9, XMR-87: a spend that is not ten deep, or whose
            // transaction was not found, closes nothing, is reported, and
            // is never answered with a second sweep.
            for shallow in [None, Some(0), Some(MONERO_SPENDABLE_CONFIRMATIONS - 1)] {
                let (next, effects) = apply(&record, &state, spent(shallow));
                assert_eq!(state_tag(&next), state_tag(&state));
                assert!(matches!(
                    effects.as_slice(),
                    [Effect::Notify(Notice::LockOutputSpentElsewhere { confirmations })]
                        if *confirmations == shallow
                ));
            }
        }
        // RVW-8: under a policy deeper than ten, an earlier sweep must be as
        // deep as our own would before the share is dropped.
        let deeper = TakerPolicy {
            sweep_final_confirmations: MONERO_SPENDABLE_CONFIRMATIONS + 5,
            ..TakerPolicy::default()
        };
        let state = sweep_published(&record, vec![1]);
        for (depth, closes) in [
            (MONERO_SPENDABLE_CONFIRMATIONS, false),
            (MONERO_SPENDABLE_CONFIRMATIONS + 5, true),
        ] {
            let (next, _, _) = run(&record, &deeper, &advanced(), &state, &spent(Some(depth)));
            assert_eq!(matches!(next, State::Redeemed), closes, "depth {depth}");
        }
        // FSM-55: a restart publishes the stored sweep again, never a new one.
        let (state, effects) = apply(&record, &sweep_built(&record, vec![7, 7]), Event::Resumed);
        assert!(matches!(state, State::SweepBuilt { .. }));
        assert!(matches!(effects.as_slice(), [Effect::PublishSweep(bytes)] if bytes == &[7, 7]));
    }

    #[test]
    fn wake_deadlines() {
        // FSM-112 on mainnet with m = 24.
        let (_, record) = record("0.02");
        let heights = MinedHeights {
            lock: Some(800_000),
            cancel: Some(800_040),
            partial_refund: Some(800_050),
        };
        assert_eq!(
            wake_deadline(
                &record,
                &State::LockSigned {
                    broadcast_started: false
                },
                &heights
            ),
            WakeDeadline::BeforeSecs(2_310)
        );
        assert_eq!(
            wake_deadline(&record, &State::BtcLocked, &heights),
            WakeDeadline::Continuous {
                latest_safe: 800_150,
                hard_limit: 800_173
            }
        );
        for state in [
            State::WaitCancel,
            State::CancelDue,
            State::EarlyRefundSeen,
            to_sig_sent(&record),
        ] {
            assert_eq!(
                wake_deadline(&record, &state, &heights),
                WakeDeadline::Height {
                    latest_safe: 800_150,
                    hard_limit: 800_173
                }
            );
        }
        for state in [
            State::CancelPublished,
            State::Canceled,
            State::FullRefundPublished,
            State::PartialRefundPublished,
        ] {
            assert_eq!(
                wake_deadline(&record, &state, &heights),
                WakeDeadline::Height {
                    latest_safe: 800_160,
                    hard_limit: 800_183
                }
            );
        }
        for state in [
            State::PartiallyRefunded,
            State::WaitReclaim,
            State::ReclaimDue,
        ] {
            assert_eq!(
                wake_deadline(&record, &state, &heights),
                WakeDeadline::Height {
                    latest_safe: 800_052,
                    hard_limit: 800_052
                }
            );
        }
        for state in [
            State::ReclaimPublished,
            State::Withheld,
            State::Punished,
            State::Redeemed,
            sweep_built(&record, vec![]),
        ] {
            assert_eq!(wake_deadline(&record, &state, &heights), WakeDeadline::None);
        }
        // Unknown parents mean "stay awake"; a cancel not yet mined falls back to the lock bound.
        assert_eq!(
            wake_deadline(&record, &State::BtcLocked, &MinedHeights::default()),
            WakeDeadline::Unknown
        );
        assert_eq!(
            wake_deadline(
                &record,
                &State::CancelPublished,
                &MinedHeights {
                    lock: Some(800_000),
                    ..MinedHeights::default()
                }
            ),
            WakeDeadline::Height {
                latest_safe: 800_150,
                hard_limit: 800_173
            }
        );
    }

    #[test]
    fn terminal_states_never_change_and_every_pair_is_total() {
        // FSM-13, and totality over a broad sample of states and events.
        let (_, record) = record("0.02");
        let sent = to_sig_sent(&record);
        let State::SigSent { released, .. } = &sent else {
            panic!("expected SigSent")
        };
        let redeem = maker_redeem(&record, released);
        let share = record
            .extract_maker_share(&redeem, released)
            .expect("extracts");
        let states = vec![
            State::SetupDone,
            State::LockSigned {
                broadcast_started: false,
            },
            State::LockSigned {
                broadcast_started: true,
            },
            State::BtcLocked,
            State::XmrCandidate { tx_hash: TX_HASH },
            State::XmrSeen { tx_hash: TX_HASH },
            State::XmrConfirmed { tx_hash: TX_HASH },
            State::SigReady {
                tx_hash: TX_HASH,
                released: released.clone(),
            },
            sent.clone(),
            State::BtcRedeemed {
                maker_share: share,
                lock_tx: None,
            },
            sweep_built(&record, vec![1]),
            sweep_published(&record, vec![1]),
            State::Redeemed,
            State::WaitCancel,
            State::CancelDue,
            State::CancelPublished,
            State::Canceled,
            State::FullRefundPublished,
            State::PartialRefundPublished,
            State::Refunded,
            State::EarlyRefundSeen,
            State::EarlyRefunded,
            State::PartiallyRefunded,
            State::WaitReclaim,
            State::ReclaimDue,
            State::ReclaimPublished,
            State::ReclaimDone,
            State::WithholdSeen,
            State::Withheld,
            State::MercySeen,
            State::MercyDone,
            State::Punished,
            State::Aborted,
        ];
        let mut rng = ChaCha20Rng::from_seed([0x5e; 32]);
        let mut status = move || match rng.next_u32() % 4 {
            0 => TxStatus::Unseen,
            1 => TxStatus::InMempool,
            2 => confirmed(1),
            _ => confirmed(1 + rng.next_u32() % 300),
        };
        let mut events = vec![
            Event::Resumed,
            Event::LockBroadcastAccepted,
            Event::LockInvalidated,
            proof_event(true),
            proof_event(false),
            Event::LockFoundByScan { tx_hash: TX_HASH },
            Event::LockVerified(Ok(verified_lock())),
            Event::LockVerified(Err(MoneroLockRefusal::NoOutputToLockAddress)),
            acknowledged(),
            Event::RedeemCandidate(redeem.clone()),
            Event::RedeemCandidate(record.signed_cancel().expect("exists")),
            Event::SweepSigned(vec![1]),
            Event::SweepSubmitted,
            Event::SweepEvidence(SweepEvidence {
                absent_for_blocks: u64::MAX,
                key_image: KeyImageEvidence::Unspent,
            }),
            Event::SweepEvidence(SweepEvidence {
                absent_for_blocks: 0,
                key_image: KeyImageEvidence::SpentByAnother {
                    confirmations: Some(u64::MAX),
                },
            }),
            Event::CooperativeRedeem {
                peer: maker_peer(),
                response: CooperativeRedeemResponse::Rejected {
                    swap_id: *record.swap_id(),
                    reason: RejectReason::UnknownSwap,
                },
            },
        ];
        for index in 0..200u64 {
            events.push(Event::Observed(Observation {
                now_secs: 2_000 + index * 7,
                bitcoin: BitcoinView {
                    lock: status(),
                    redeem: status(),
                    cancel: status(),
                    early_refund: status(),
                    punish: status(),
                    full_refund: status(),
                    partial_refund: status(),
                    reclaim: status(),
                    withhold: status(),
                    mercy: status(),
                },
                monero_lock_confirmations: index % 13,
                sweep_confirmations: index % 2,
            }));
        }
        for state in &states {
            for event in &events {
                let (next, progress, effects) =
                    step(&record, &TakerPolicy::default(), &advanced(), state, event).commit(ack());
                // Progress never shrinks; only the redeem claim flag moves (RVW-7).
                assert_eq!(
                    Progress {
                        redeem_claim_rejected: false,
                        ..progress
                    },
                    advanced()
                );
                if state.is_terminal() {
                    assert_eq!(format!("{next:?}"), format!("{state:?}"));
                    assert!(effects.is_empty());
                }
                // A refund is only ever broadcast while cancel is confirmed, and never
                // once the redeem is confirmed.
                if let Event::Observed(observation) = event {
                    if has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))) {
                        assert!(
                            matches!(observation.bitcoin.cancel, TxStatus::Confirmed(_)),
                            "{state:?}"
                        );
                        assert!(
                            !matches!(observation.bitcoin.redeem, TxStatus::Confirmed(_)),
                            "{state:?}"
                        );
                    }
                    // The lock is only ever broadcast from LockSigned before the deadline.
                    if has(&effects, |e| matches!(e, Effect::BroadcastLock(_))) {
                        assert!(matches!(state, State::LockSigned { .. }));
                        assert!(observation.now_secs <= record.publish_deadline_secs());
                    }
                    // The adaptor signature is only ever sent from the release states.
                    if has(&effects, |e| matches!(e, Effect::SendEncryptedSignature(_))) {
                        assert!(matches!(
                            state,
                            State::XmrConfirmed { .. }
                                | State::SigReady { .. }
                                | State::SigSent { .. }
                        ));
                        assert!(
                            observation.bitcoin.lock.confirmations()
                                < record.profile().cancel_timelock
                        );
                        assert!(!observation.bitcoin.early_refund.is_seen());
                    }
                }
            }
        }
    }

    #[test]
    fn lock_verification_verdicts() {
        // FSM-30, XMR-69, and the typed verdict of `monero::verify_lock`.
        let (_, record) = record("0");
        let candidate = State::XmrCandidate { tx_hash: TX_HASH };
        let fresh = Progress::default();
        let policy = TakerPolicy::default();

        // Valid: the verified lock is recorded in the progress stored with XmrSeen.
        let transition = step(
            &record,
            &policy,
            &fresh,
            &candidate,
            &Event::LockVerified(Ok(verified_lock())),
        );
        assert!(
            matches!(transition.next_state(), State::XmrSeen { tx_hash } if *tx_hash == TX_HASH)
        );
        assert_eq!(
            transition.next_progress().verified_lock,
            Some(verified_lock())
        );
        assert!(!transition.next_progress().signature_released);

        // A verdict about another transaction is not about this candidate.
        let other = VerifiedLock {
            txid: [0x12; 32],
            ..verified_lock()
        };
        let (state, progress, effects) = run(
            &record,
            &policy,
            &fresh,
            &candidate,
            &Event::LockVerified(Ok(other)),
        );
        assert!(matches!(state, State::XmrCandidate { .. }) && effects.is_empty());
        assert_eq!(progress, fresh);

        // XMR-63, XMR-114: a faulty source does not end the happy path; verify again.
        // Section 07 item 4: neither does a block version the taker does not know.
        for refusal in [
            MoneroLockRefusal::SourceUntrusted,
            MoneroLockRefusal::Undecodable,
            MoneroLockRefusal::IdentifierMismatch,
            MoneroLockRefusal::UnsupportedHardFork(17),
        ] {
            assert!(refusal.is_source_fault());
            let (state, progress, effects) = run(
                &record,
                &policy,
                &fresh,
                &candidate,
                &Event::LockVerified(Err(refusal)),
            );
            assert!(matches!(state, State::XmrCandidate { tx_hash } if tx_hash == TX_HASH));
            assert_eq!(progress.verified_lock, None);
            assert!(has(
                &effects,
                |e| matches!(e, Effect::VerifyMoneroLock { tx_hash } if *tx_hash == TX_HASH)
            ));
            assert!(has(&effects, |e| matches!(
                e,
                Effect::Notify(Notice::MoneroSourceFaulty(_))
            )));
        }
        // XMR-69: a verdict about the transaction itself ends the happy path.
        for refusal in [
            MoneroLockRefusal::NotVersion2,
            MoneroLockRefusal::UnsupportedRingCtType,
            MoneroLockRefusal::UnlockTime,
            MoneroLockRefusal::NoOutputToLockAddress,
            MoneroLockRefusal::AmountMismatch {
                expected: 2,
                largest_found: 1,
            },
            MoneroLockRefusal::DuplicateOutputKey,
        ] {
            assert!(!refusal.is_source_fault());
            let (state, progress, effects) = run(
                &record,
                &policy,
                &fresh,
                &candidate,
                &Event::LockVerified(Err(refusal)),
            );
            assert!(matches!(state, State::WaitCancel));
            assert_eq!(progress.verified_lock, None);
            assert!(has(
                &effects,
                |e| matches!(e, Effect::Notify(Notice::MoneroLockInvalid(r)) if *r == refusal)
            ));
        }
    }

    #[test]
    fn release_is_recorded_and_sets_the_refund_depth() {
        // FSM-83: three confirmations of cancel once the signature was released, one otherwise.
        let (_, record) = record("0");
        let policy = TakerPolicy::default();
        let verified = Progress {
            verified_lock: Some(verified_lock()),
            ..Progress::default()
        };
        let observation = |edit: &dyn Fn(&mut Observation)| {
            let mut observation = Observation {
                now_secs: 2_100,
                ..Observation::default()
            };
            edit(&mut observation);
            plausible(&record, &mut observation.bitcoin);
            Event::Observed(observation)
        };

        // Entering SigReady is what marks the release, in the same durable write (FSM-72).
        let transition = step(
            &record,
            &policy,
            &verified,
            &State::XmrConfirmed { tx_hash: TX_HASH },
            &observation(&|o| {
                o.bitcoin.lock = confirmed(3);
                o.monero_lock_confirmations = 10;
            }),
        );
        assert!(matches!(transition.next_state(), State::SigReady { .. }));
        let released = transition.next_progress();
        assert!(released.signature_released);
        assert_eq!(released.verified_lock, Some(verified_lock()));

        // Never released: the refund goes out at the first confirmation of cancel.
        let at_one = observation(&|o| o.bitcoin.cancel = confirmed(1));
        let (state, _, effects) = run(&record, &policy, &verified, &State::Canceled, &at_one);
        assert!(matches!(state, State::FullRefundPublished));
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
        // Released: not before three.
        for depth in [1, 2] {
            let event = observation(&|o| o.bitcoin.cancel = confirmed(depth));
            let (state, _, effects) = run(&record, &policy, &released, &State::Canceled, &event);
            assert!(matches!(state, State::Canceled));
            assert!(!has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
        }
        let at_three = observation(&|o| o.bitcoin.cancel = confirmed(3));
        let (state, _, _) = run(&record, &policy, &released, &State::Canceled, &at_three);
        assert!(matches!(state, State::FullRefundPublished));
    }

    #[test]
    fn verified_lock_survives_the_cancel_path() {
        // XMR-75, XMR-108, FSM-77: a swap that verified its lock, was then
        // canceled and punished, sweeps the output it verified itself.
        let (_, record) = record("0");
        let policy = TakerPolicy::default();
        let observation = |edit: &dyn Fn(&mut Observation)| {
            let mut observation = Observation {
                now_secs: 2_100,
                ..Observation::default()
            };
            edit(&mut observation);
            plausible(&record, &mut observation.bitcoin);
            Event::Observed(observation)
        };
        let mut state = State::XmrCandidate { tx_hash: TX_HASH };
        let mut progress = Progress::default();
        let mut visited = Vec::new();
        for event in [
            Event::LockVerified(Ok(verified_lock())),
            // The delivery cutoff passes before the lock is deep enough.
            observation(&|o| o.bitcoin.lock = confirmed(20)),
            observation(&|o| o.bitcoin.lock = confirmed(30)),
            observation(&|o| o.bitcoin.lock = confirmed(30)),
            observation(&|o| {
                o.bitcoin.lock = confirmed(31);
                o.bitcoin.cancel = confirmed(1);
            }),
            // The taker was away: the maker's punish is final.
            observation(&|o| {
                o.bitcoin.cancel = confirmed(150);
                o.bitcoin.punish = confirmed(1);
            }),
        ] {
            let (next, next_progress, _) = run(&record, &policy, &progress, &state, &event);
            // The verified lock is never dropped once recorded.
            assert!(next_progress.verified_lock.is_some());
            let debug = format!("{next:?}");
            visited.push(
                debug
                    .split([' ', '{'])
                    .next()
                    .expect("non-empty")
                    .to_owned(),
            );
            state = next;
            progress = next_progress;
        }
        assert_eq!(
            visited,
            [
                "XmrSeen",
                "WaitCancel",
                "CancelDue",
                "CancelPublished",
                "Canceled",
                "Punished"
            ]
        );
        assert!(!progress.signature_released);

        let answer = Event::CooperativeRedeem {
            peer: maker_peer(),
            response: CooperativeRedeemResponse::Fullfilled {
                swap_id: *record.swap_id(),
                s_a: *maker().spend_share.to_le_bytes(),
                // The maker names another transaction; the taker's own verified lock wins.
                lock_transfer_proof: TransferProof {
                    tx_hash: [0x99; 32],
                    tx_key: [0; 32],
                },
            },
        };
        let (state, progress, _) = run(&record, &policy, &progress, &state, &answer);
        assert!(matches!(
            &state,
            State::BtcRedeemed { lock_tx: Some(MoneroLockRef::VerifiedByTaker(lock)), .. } if *lock == verified_lock()
        ));
        let spendable = observation(&|o| o.monero_lock_confirmations = 10);
        let (_, _, effects) = run(&record, &policy, &progress, &state, &spendable);
        assert!(matches!(
            effects.as_slice(),
            [Effect::BuildSweep { lock_tx: Some(MoneroLockRef::VerifiedByTaker(lock)) }]
                if lock.txid == TX_HASH && lock.output_index == 1
        ));
    }

    #[test]
    fn a_punish_that_is_not_final_is_left_again() {
        // RVW-6, FSM-52.
        let (_, record) = record("0");
        let refund_txid = record
            .graph()
            .template(TxKind::FullRefund)
            .expect("full refund template")
            .txid();
        // One confirmation of the punish is punishment, and provisional.
        let (punished, effects) = observe(&record, &State::FullRefundPublished, |o| {
            o.bitcoin.punish = confirmed(1);
        });
        assert!(matches!(punished, State::Punished));
        // The refund conflicts with a confirmed punish; revealing it again gains nothing.
        assert!(!has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
        let view = |punish: TxStatus| BitcoinView {
            punish,
            ..BitcoinView::default()
        };
        let policy = TakerPolicy::default();
        assert!(outcome_is_provisional(
            &policy,
            &punished,
            &view(confirmed(1))
        ));
        assert!(outcome_is_provisional(
            &policy,
            &punished,
            &view(TxStatus::InMempool)
        ));
        assert!(!outcome_is_provisional(
            &policy,
            &punished,
            &view(confirmed(OUTCOME_CONFIRMATIONS))
        ));
        // While the punish stands, the state stands.
        let (still, effects) = observe(&record, &punished, |o| o.bitcoin.punish = confirmed(2));
        assert!(matches!(still, State::Punished) && effects.is_empty());

        // A reorganization removes the punish: the refund path resumes, and
        // the taker's own refund is issued again in the next step.
        for gone in [TxStatus::Unseen, TxStatus::InMempool] {
            let (resumed, effects) = observe(&record, &punished, |o| {
                o.bitcoin.cancel = confirmed(150);
                o.bitcoin.punish = gone;
            });
            assert!(matches!(resumed, State::Canceled) && !resumed.is_one_pass());
            assert!(has(&effects, |e| matches!(
                e,
                Effect::Notify(Notice::PunishNoLongerConfirmed)
            )));
            let (state, effects) = observe(&record, &resumed, |o| {
                o.bitcoin.cancel = confirmed(150);
                o.bitcoin.punish = gone;
            });
            assert!(matches!(state, State::FullRefundPublished));
            assert!(has(
                &effects,
                |e| matches!(e, Effect::BroadcastRefund(tx) if tx.txid() == refund_txid)
            ));
        }
        // Cancel itself dropped out with the punish: cancel first, nothing revealed.
        let (resumed, _) = observe(&record, &punished, |_| {});
        assert!(matches!(resumed, State::Canceled));
        let (_, effects) = observe(&record, &resumed, |o| o.bitcoin.lock = confirmed(200));
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastCancel(_))));
        assert!(!has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
    }

    #[test]
    fn outcomes_are_provisional_below_the_policy_depth() {
        // RVW-6, section 07 item 12.
        let (_, record) = record("0");
        // The taker's own refund dropped out after one confirmation: it is
        // issued again, from the state that was kept.
        let (state, _) = observe(&record, &State::FullRefundPublished, |o| {
            o.bitcoin.cancel = confirmed(6);
            o.bitcoin.full_refund = confirmed(2);
        });
        assert!(matches!(state, State::FullRefundPublished) && !state.is_terminal());
        let (state, effects) = observe(&record, &state, |o| o.bitcoin.cancel = confirmed(5));
        assert!(matches!(state, State::FullRefundPublished));
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
        // An early refund that drops out after one confirmation leaves the
        // swap on the cancel path, not closed.
        let (seen, _) = observe(&record, &State::BtcLocked, |o| {
            o.bitcoin.lock = confirmed(3);
            o.bitcoin.early_refund = confirmed(1);
        });
        assert!(matches!(seen, State::EarlyRefundSeen) && !seen.is_terminal());
        let (next, _) = observe(&record, &seen, |o| o.bitcoin.lock = confirmed(30));
        assert!(matches!(next, State::CancelDue));
        // The policy number is a parameter; it never drops below finality.
        for (depth, closes_at) in [(0, 1), (1, 1), (6, 6)] {
            let policy = TakerPolicy {
                outcome_confirmations: depth,
                ..TakerPolicy::default()
            };
            let at = |count: u32| {
                let mut observation = Observation::default();
                observation.bitcoin.full_refund = confirmed(count);
                plausible(&record, &mut observation.bitcoin);
                run(
                    &record,
                    &policy,
                    &advanced(),
                    &State::FullRefundPublished,
                    &Event::Observed(observation),
                )
                .0
            };
            assert!(matches!(at(closes_at), State::Refunded));
            if closes_at > 1 {
                assert!(matches!(at(closes_at - 1), State::FullRefundPublished));
            }
        }
    }

    #[test]
    fn a_punish_after_a_partial_refund_is_seen_from_the_deposit_states() {
        // FSM-51, RVW-6: the partial refund was reorganized out and the
        // maker's punish confirmed in its place.
        let (_, record) = record("0.05");
        for state in [
            State::WaitReclaim,
            State::ReclaimDue,
            State::ReclaimPublished,
            State::WithholdSeen,
            State::Withheld,
            State::MercySeen,
        ] {
            let (next, effects) = observe(&record, &state, |o| o.bitcoin.punish = confirmed(1));
            assert!(matches!(next, State::Punished), "{}", state_tag(&state));
            assert!(!has(&effects, |e| matches!(
                e,
                Effect::BroadcastRefund(_) | Effect::BroadcastReclaim(_)
            )));
        }
        // A reclaim that drops out is issued again; a mercy that drops out
        // returns to the one-pass state; a withhold that drops out reopens
        // the reclaim.
        let (state, effects) = observe(&record, &State::ReclaimPublished, |o| {
            o.bitcoin.partial_refund = confirmed(4);
        });
        assert!(matches!(state, State::ReclaimPublished));
        assert!(has(&effects, |e| matches!(e, Effect::BroadcastReclaim(_))));
        let (state, _) = observe(&record, &State::MercySeen, |o| {
            o.bitcoin.withhold = confirmed(2);
        });
        assert!(matches!(state, State::Withheld));
        let (state, _) = observe(&record, &State::MercySeen, |o| {
            o.bitcoin.partial_refund = confirmed(2);
        });
        assert!(matches!(state, State::WaitReclaim));
        let policy = TakerPolicy::default();
        let view = BitcoinView {
            withhold: confirmed(1),
            ..BitcoinView::default()
        };
        assert!(outcome_is_provisional(&policy, &State::Withheld, &view));
        assert!(!outcome_is_provisional(&policy, &State::WaitReclaim, &view));
    }

    #[test]
    fn a_lock_on_chain_is_never_aborted_at_the_deadline() {
        // RVW-6, FSM-20: the chain is asked before the deadline is applied.
        let (_, record) = record("0");
        let unflagged = State::LockSigned {
            broadcast_started: false,
        };
        let late = record.publish_deadline_secs() + 1;
        for lock in [TxStatus::InMempool, confirmed(1)] {
            let (state, effects) = observe(&record, &unflagged, |o| {
                o.now_secs = late;
                o.bitcoin.lock = lock;
            });
            assert!(matches!(state, State::BtcLocked));
            assert!(!has(&effects, |e| matches!(e, Effect::BroadcastLock(_))));
            assert!(has(&effects, |e| matches!(
                e,
                Effect::Notify(Notice::LockSeenWithoutBroadcastRecord)
            )));
        }
        // Unseen and late is still the safe abort.
        let (state, _) = observe(&record, &unflagged, |o| o.now_secs = late);
        assert!(matches!(state, State::Aborted));
    }

    #[test]
    fn a_redeem_sighting_stops_holding_the_refund_near_the_punish_point() {
        // RVW-7 with the bound of QUESTIONS.md, answers to round six, V1.
        let (_, record) = record("0");
        let punish_timelock = record.profile().punish_timelock;
        let at = |cancel: u32| {
            observe(&record, &State::Canceled, |o| {
                o.bitcoin.cancel = confirmed(cancel);
                o.bitcoin.redeem = TxStatus::InMempool;
            })
        };
        // More than 36 blocks left and no verdict: held.
        let (state, effects) = at(punish_timelock - REDEEM_HOLD_END_BLOCKS - 1);
        assert!(matches!(state, State::Canceled));
        assert!(!has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
        assert!(has(&effects, |e| matches!(e, Effect::FetchRedeem(_))));
        // 36 or fewer left: the refund goes out although the claim was never evaluated.
        for left in [REDEEM_HOLD_END_BLOCKS, 1] {
            let (state, effects) = at(punish_timelock - left);
            assert!(matches!(state, State::FullRefundPublished), "{left}");
            assert!(has(&effects, |e| matches!(e, Effect::BroadcastRefund(_))));
            // The claim is still fetched and evaluated.
            assert!(has(&effects, |e| matches!(e, Effect::FetchRedeem(_))));
        }
    }

    #[test]
    fn the_makers_share_stays_with_the_sweep_and_allows_a_rebuild() {
        // RVW-8, RVW-9.
        let (_, record) = record("0");
        let share = revealed_share(&record);
        let lock_tx = Some(MoneroLockRef::ClaimedByMaker([0x42; 32]));
        // The cooperative redeem path: the share exists nowhere else.
        let redeemed = State::BtcRedeemed {
            maker_share: share.clone(),
            lock_tx,
        };
        let (built, _) = apply(&record, &redeemed, Event::SweepSigned(vec![1, 2, 3]));
        let (published, _) = apply(&record, &built, Event::SweepSubmitted);
        for state in [&built, &published] {
            let (State::SweepBuilt {
                maker_share,
                lock_tx: kept,
                ..
            }
            | State::SweepPublished {
                maker_share,
                lock_tx: kept,
                ..
            }) = state
            else {
                panic!("expected a sweep state, got {}", state_tag(state));
            };
            assert_eq!(*maker_share.to_le_bytes(), *share.to_le_bytes());
            assert_eq!(*kept, lock_tx);
        }

        let policy = TakerPolicy::default();
        let evidence = |absent_for_blocks, key_image| {
            Event::SweepEvidence(SweepEvidence {
                absent_for_blocks,
                key_image,
            })
        };
        let needed = policy.sweep_rebuild_after_blocks;
        for state in [&built, &published] {
            // Absent long enough and the key image unspent: back to the
            // state that builds, with the same share and lock reference.
            let (next, effects) =
                apply(&record, state, evidence(needed, KeyImageEvidence::Unspent));
            let State::BtcRedeemed {
                maker_share,
                lock_tx: kept,
            } = &next
            else {
                panic!("expected BtcRedeemed, got {}", state_tag(&next));
            };
            assert_eq!(*maker_share.to_le_bytes(), *share.to_le_bytes());
            assert_eq!(*kept, lock_tx);
            assert!(has(&effects, |e| matches!(
                e,
                Effect::Notify(Notice::SweepReplaced { .. })
            )));
            // The build is asked for by the next observation, as on the first pass.
            let (_, effects) = observe(&record, &next, |o| {
                o.monero_lock_confirmations = MONERO_SPENDABLE_CONFIRMATIONS;
            });
            assert!(
                matches!(effects.as_slice(), [Effect::BuildSweep { lock_tx: kept }] if *kept == lock_tx)
            );
            // Not long enough, or no evidence about the key image: nothing.
            for event in [
                evidence(needed - 1, KeyImageEvidence::Unspent),
                evidence(u64::MAX, KeyImageEvidence::Unknown),
            ] {
                let (next, effects) = apply(&record, state, event);
                assert_eq!(state_tag(&next), state_tag(state));
                assert!(effects.is_empty());
            }
            // A spent key image is never a reason to rebuild, however long the absence.
            let (next, _) = apply(
                &record,
                state,
                evidence(
                    u64::MAX,
                    KeyImageEvidence::SpentByAnother {
                        confirmations: None,
                    },
                ),
            );
            assert_eq!(state_tag(&next), state_tag(state));
        }
        // A policy of zero blocks does not turn every poll into a rebuild.
        let eager = TakerPolicy {
            sweep_rebuild_after_blocks: 0,
            ..policy
        };
        let (next, _, _) = run(
            &record,
            &eager,
            &advanced(),
            &published,
            &evidence(0, KeyImageEvidence::Unspent),
        );
        assert!(matches!(next, State::SweepPublished { .. }));
        // Evidence about a sweep means nothing in a state without one.
        let (next, effects) = apply(
            &record,
            &State::Canceled,
            evidence(u64::MAX, KeyImageEvidence::Unspent),
        );
        assert!(matches!(next, State::Canceled) && effects.is_empty());
    }

    #[test]
    fn post_setup_messages_are_checked_against_the_stored_maker() {
        // RVW-16, FSM-63: the origin is compared in the machine, with the
        // peer identity and swap identifier of the record.
        let (_, record) = record("0");
        assert_eq!(record.swap_id(), &test_swap_id());
        assert_eq!(record.maker(), &endpoint());
        let proof = |swap_id: SwapId, peer: PeerIdentity| Event::TransferProof {
            proof: TransferProof {
                tx_hash: TX_HASH,
                tx_key: [9; 32],
            },
            swap_id,
            peer,
        };
        let another_swap = SwapId::from_bytes([0x11; 16]);
        // The right peer naming another swap, and another peer naming this
        // one, are both dropped without an acknowledgment.
        for event in [
            proof(another_swap, maker_peer()),
            proof(test_swap_id(), other_peer()),
            proof(another_swap, other_peer()),
        ] {
            for state in [State::BtcLocked, State::XmrSeen { tx_hash: TX_HASH }] {
                let (next, effects) = apply(&record, &state, event.clone());
                assert_eq!(state_tag(&next), state_tag(&state));
                assert!(effects.is_empty());
            }
        }
        let (next, effects) = apply(
            &record,
            &State::BtcLocked,
            proof(test_swap_id(), maker_peer()),
        );
        assert!(matches!(next, State::XmrCandidate { .. }));
        assert!(has(&effects, |e| matches!(
            e,
            Effect::AcknowledgeTransferProof
        )));

        // An acknowledgment from another peer does not end the delivery.
        let ready = State::SigReady {
            tx_hash: TX_HASH,
            released: record.redeem_encsig().expect("signs"),
        };
        let (next, effects) = apply(
            &record,
            &ready,
            Event::EncryptedSignatureAcknowledged { peer: other_peer() },
        );
        assert!(matches!(next, State::SigReady { .. }));
        assert!(matches!(
            effects.as_slice(),
            [Effect::Notify(Notice::MessageFromUnexpectedPeer)]
        ));
        let (next, _) = apply(&record, &ready, acknowledged());
        assert!(matches!(next, State::SigSent { .. }));

        // A valid key share from another peer is not taken either.
        let answer = |peer: PeerIdentity| Event::CooperativeRedeem {
            peer,
            response: CooperativeRedeemResponse::Fullfilled {
                swap_id: *record.swap_id(),
                s_a: *maker().spend_share.to_le_bytes(),
                lock_transfer_proof: TransferProof {
                    tx_hash: [0x99; 32],
                    tx_key: [0; 32],
                },
            },
        };
        let (next, effects) = apply(&record, &State::Punished, answer(other_peer()));
        assert!(matches!(next, State::Punished));
        assert!(matches!(
            effects.as_slice(),
            [Effect::Notify(Notice::MessageFromUnexpectedPeer)]
        ));
        let (next, _) = apply(&record, &State::Punished, answer(maker_peer()));
        assert!(matches!(next, State::BtcRedeemed { .. }));

        // What cannot be stored is refused when the endpoint is formed.
        for (address, provider) in [
            ("", "direct-tcp"),
            ("/ip4/203.0.113.7/tcp/9939", ""),
            ("/dns4/maker\n.example/tcp/9939", "direct-tcp"),
        ] {
            assert!(matches!(
                MakerEndpoint::new(maker_peer(), address, provider).unwrap_err(),
                RecordRefusal::Endpoint(_)
            ));
        }
        let long = "a".repeat(MakerEndpoint::MAX_ADDRESS_LEN + 1);
        assert!(MakerEndpoint::new(maker_peer(), &long, "direct-tcp").is_err());
        assert!(PeerIdentity::from_bytes(&[]).is_err());
        assert!(PeerIdentity::from_bytes(&[1; PeerIdentity::MAX_LEN + 1]).is_err());
    }
}
