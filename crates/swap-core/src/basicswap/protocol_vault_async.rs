//! Internal async custody with separately gated follower and ordinary leader producers.
//! No platform adapter, application entrypoint, authoring reopen or funding capability.
//! Sync-v1, async-v1 and B2 encodings are unchanged.
use rand_core::CryptoRngCore;
#[cfg(any(feature="basicswap-owned-follower",feature="basicswap-funded-leader"))]
pub(super) mod ltc_evidence;
#[cfg(any(feature="basicswap-owned-follower-recovery",feature="basicswap-funded-leader"))]
mod observed_witness;
// Stock active-bid transport lifetime, separate from negotiation and on-chain CSV.
pub(in crate::basicswap) const ACTIVE_BID_MESSAGE_TTL_SECONDS: u32 = 172_800;
#[cfg(feature = "basicswap-funded-leader")]
pub(super) use state_leader::leader_settlement;
#[cfg(feature = "basicswap-funded-leader")]
mod state_leader_settlement;
#[cfg(feature = "basicswap-native-follower")]
pub(super) mod admission;
#[cfg(all(feature = "browser-protocol-store-fixtures", target_arch = "wasm32"))]
mod browser_fixture;
#[cfg(all(feature = "browser-protocol-store", target_arch = "wasm32"))]
mod browser_store;
#[cfg(any(
    test,
    feature = "basicswap-protocol-vault-async-fixtures",
    feature = "basicswap-native-follower-fixtures",
    feature = "basicswap-native-leader-fixtures",
    feature = "browser-owned-messaging-fixtures"
))]
pub(super) mod fixture;
#[cfg(feature = "basicswap-native-leader")]
pub(super) mod leader_admission;
#[cfg(feature = "basicswap-native-leader")]
pub(super) mod leader_approval;
#[cfg(feature = "basicswap-native-lock-spend")]
pub(super) mod leader_lock_spend;
#[cfg(feature = "basicswap-native-leader")]
pub(super) mod leader_materializer;
#[cfg(feature = "basicswap-native-leader-recovery")]
pub(super) mod leader_recovery;
#[cfg(feature = "basicswap-native-follower")]
pub(super) mod materializer;
#[cfg(feature = "basicswap-own-offer")]
pub(super) mod own_offer_admission;
#[cfg(feature = "basicswap-owned-reverse")]
pub(super) mod reverse_admission;
#[cfg(feature = "basicswap-owned-reverse")]
mod reverse_owner_keys;
#[cfg(feature="basicswap-owned-reverse")]
mod reverse_import;
#[cfg(any(
    feature = "basicswap-native-leader",
    feature = "basicswap-native-refund"
))]
pub(super) mod plain_refund;
#[cfg(feature = "basicswap-native-refund")]
pub(super) mod refund_admission;
#[cfg(feature = "basicswap-native-refund")]
pub(super) mod refund_materializer;
#[cfg(feature="basicswap-owned-follower")]
pub(super) mod follower_claim;
#[cfg(feature="basicswap-owned-follower")]
pub(super) mod follower_funding;
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) mod follower_recovery;
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) mod state_follower_recovery;
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) mod owned_follower_recovery;
#[cfg(feature = "basicswap-native-leader")]
pub(super) mod state_leader;
#[cfg(feature = "basicswap-native-lock-spend")]
pub(super) mod state_leader_lock_spend;
#[cfg(feature = "basicswap-native-leader-recovery")]
pub(super) mod state_leader_recovery;
#[cfg(feature = "basicswap-native-refund")]
pub(super) mod state_refund_bundle;
#[cfg(feature = "basicswap-native-follower")]
pub(super) mod state_v2;
#[cfg(feature = "basicswap-fenced-outbox")]
mod owner_keys;
#[cfg(feature = "basicswap-fenced-outbox")]
pub(super) use owner_keys::InitialTradePolicy;
#[cfg(feature = "basicswap-fenced-outbox")]
mod fenced_outbox;
#[cfg(feature = "basicswap-owned-messaging")]
mod owned_messaging;
#[cfg(feature = "basicswap-owned-follower")]
pub(super) mod requester_owner_keys;
#[cfg(feature = "basicswap-owned-follower")]
pub(super) mod owned_follower;
#[cfg(feature="basicswap-owned-follower")]
mod follower_origin;
#[cfg(all(feature = "browser-owned-follower",target_arch = "wasm32"))]
mod browser_follower;
#[cfg(feature = "basicswap-owned-leader-preparation")]
mod owned_leader_preparation;
#[cfg(feature = "basicswap-owned-leader-recovery")]
mod owned_leader_recovery;
#[cfg(all(feature = "browser-protocol-owner", target_arch = "wasm32"))]
mod browser_owner;
#[cfg(all(feature = "browser-protocol-owner-fixtures", target_arch = "wasm32"))]
mod browser_owner_fixture;
#[cfg(all(feature = "basicswap-fenced-outbox", test))]
mod owner_tests;
mod store;
#[cfg(test)]
mod tests;

use super::{
    checkpoint,
    otves_statement::{BoundStatement, Purpose, PROFILE_VERSION},
    protocol_vault::{
        ImmutableSession, Observation, OperationSnapshot, OperationState, SessionDescriptor,
    },
};
use k256::{ecdsa::SigningKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    cell::{Cell, RefCell},
    future::Future,
    pin::Pin,
    rc::Rc,
    task::{Context, Poll},
};
use store::{AsyncFencedStore, LeaseGrant, Namespace, NextRecord, OperationId, StoreError};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Failure {
    Busy,
    Poisoned,
    Revoked,
    NotInitialized,
    AlreadyInitialized,
    Identity,
    Clock,
    Statement,
    Reserved,
    Revision,
    Encoding,
    Entropy,
    #[cfg(any(
        feature = "basicswap-native-follower",
        feature = "basicswap-native-leader"
    ))]
    RoleAlias,
    #[cfg(any(
        feature = "basicswap-native-follower",
        feature = "basicswap-native-leader"
    ))]
    Protocol(super::Error),
    Readback,
    Ack,
    OperationFinished,
    Storage(StoreError),
}
type Result<T> = std::result::Result<T, Failure>;

#[derive(Clone, Copy)]
struct LiveObservation {
    session: [u8; 32],
    generation: u64,
    now: u64,
}
trait LiveContext {
    fn observe(&self) -> Result<LiveObservation>;
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    purpose: Purpose,
    statement: Vec<u8>,
    digest: [u8; 32],
    checked_at: u64,
    deadline: u64,
    state: OperationState,
    bytes: Vec<u8>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    version: u8,
    session: [u8; 32],
    revision: u64,
    created_at: u64,
    secret: Zeroizing<Vec<u8>>,
    public: Vec<u8>,
    entries: Vec<Entry>,
}
enum StateEngine {
    #[cfg(feature = "basicswap-native-leader-recovery")]
    LeaderRecoveryV5(Box<state_leader_recovery::V5Engine>),
    #[cfg(feature = "basicswap-native-lock-spend")]
    LeaderLockSpendV6(Box<state_leader_lock_spend::V6Engine>),
    #[cfg(feature = "basicswap-native-refund")]
    FollowerRefundV4(Box<state_refund_bundle::V4Engine>),
    #[cfg(feature = "basicswap-native-leader")]
    LeaderV3(Box<state_leader::V3Engine>),
    LegacyAsyncV1,
    #[cfg(feature = "basicswap-native-follower")]
    ProtocolV2(Box<state_v2::V2Engine>),
}
struct Engine<R> {
    flavor: StateEngine,
    session: ImmutableSession,
    generation: u64,
    protector: Zeroizing<[u8; 32]>,
    rng: R,
    grant: Option<LeaseGrant>,
    state: Option<State>,
    revision: Option<[u8; 32]>,
    last_now: u64,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Status {
    Idle,
    Reserved,
    Poisoned,
    Revoked,
}
struct Authority<S, C, R> {
    store: S,
    context: C,
    engine: RefCell<Option<Engine<R>>>,
    status: Cell<Status>,
    sequence: Cell<u64>,
}
#[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CandidateInspection {
    digest: [u8; 32],
    valid_until: u64,
}
struct AsyncVault<S: AsyncFencedStore, C, R>(Rc<Authority<S, C, R>>);
impl<S: AsyncFencedStore, C, R> Drop for AsyncVault<S, C, R> {
    fn drop(&mut self) {
        self.0.status.set(Status::Revoked);
        self.0.store.revoke();
        self.0.engine.borrow_mut().take();
    }
}
enum Request {
    #[cfg(feature="basicswap-owned-follower-recovery")]
    CaptureFollowerRecovery(Box<follower_recovery::CaptureRequest>),
    #[cfg(feature="basicswap-owned-follower-recovery")]
    FreshFollowerLtc {raw:String},
    #[cfg(feature = "basicswap-owned-leader-continuation")]
    ObserveLeaderCommitted,
    #[cfg(feature = "basicswap-owned-leader-continuation")]
    ObserveLeaderPrepared,
    #[cfg(feature = "basicswap-native-leader-recovery")]
    AdmitLeaderRecovery {
        frame: Vec<u8>,
    },
    #[cfg(feature = "basicswap-native-leader-recovery")]
    MaterializeLeaderRecovery,
    #[cfg(feature = "basicswap-native-lock-spend")]
    AdmitLockSpend,
    #[cfg(feature = "basicswap-funded-leader")]
    PrepareSettlementMessages { pending: Box<state_leader_settlement::PendingRegistration> },
    #[cfg(feature = "basicswap-native-lock-spend")]
    MaterializeLockSpend,
    #[cfg(feature = "basicswap-native-lock-spend")]
    ObserveLockSpend {
        frame: Vec<u8>,
    },
    #[cfg(feature = "basicswap-owned-follower")]
    RetainFollowerLockSpend { frame: Vec<u8> },
    #[cfg(feature="basicswap-owned-follower")]
    RetainFollowerLtcLockEvidence { raw: String },
    #[cfg(feature="basicswap-owned-follower")]
    MaterializeFollowerClaim { frame: Vec<u8> },
    #[cfg(feature = "basicswap-native-refund")]
    AdmitFollowerRefund {
        approval: Box<refund_admission::FollowerRefundApproval>,
        host: Rc<dyn refund_admission::RefundHostContext>,
        frames: Vec<Vec<u8>>,
    },
    #[cfg(feature = "basicswap-native-refund")]
    MaterializeFollowerRefund,
    #[cfg(feature = "basicswap-native-leader")]
    CreateV3,
    #[cfg(feature = "basicswap-owned-leader-preparation")]
    LeaderPreview,
    #[cfg(feature = "basicswap-native-leader")]
    MaterializeLeader,
    #[cfg(feature = "basicswap-native-follower")]
    CreateV2,
    #[cfg(feature = "basicswap-native-follower")]
    ReserveDleag,
    #[cfg(feature = "basicswap-native-follower")]
    MaterializeFollower,
    Create,
    Reserve {
        purpose: Purpose,
        statement_purpose: Purpose,
        bytes: Vec<u8>,
        session: [u8; 32],
        key: [u8; 33],
        checked_at: u64,
        deadline: u64,
    },
    #[cfg(any(
        test,
        feature = "basicswap-protocol-vault-async-fixtures",
        feature = "basicswap-native-follower-fixtures"
    ))]
    Synthetic,
}
enum PublicResult {
    #[cfg(feature="basicswap-owned-follower-recovery")]
    RecoveryIssued(Box<owned_follower_recovery::Issued>),
    #[cfg(feature="basicswap-owned-follower-recovery")]
    FreshFollowerLtc(Box<follower_funding::FreshLtcProof>),
    #[cfg(feature = "basicswap-owned-leader-preparation")]
    LeaderPreview(owned_leader_preparation::FundingPreview),
    #[cfg(feature = "basicswap-native-lock-spend")]
    LockSpendReserved,
    #[cfg(feature = "basicswap-funded-leader")]
    SettlementMessagesPrepared,
    #[cfg(feature = "basicswap-native-lock-spend")]
    LockSpendPrepared(leader_lock_spend::Metadata),
    #[cfg(feature = "basicswap-native-lock-spend")]
    LockSpendObserved(Option<[u8; 28]>),
    #[cfg(feature = "basicswap-native-leader-recovery")]
    LeaderRecoveryReserved,
    #[cfg(feature = "basicswap-native-leader-recovery")]
    LeaderRecoveryPrepared(leader_recovery::RecoveryMetadata),
    #[cfg(feature = "basicswap-owned-follower")]
    FollowerLockSpendRetained(refund_materializer::LockSpendProjection),
    #[cfg(feature="basicswap-owned-follower")]
    FollowerClaimSigned(follower_claim::Projection),
    #[cfg(feature="basicswap-owned-follower")]
    FollowerLtcLockEvidenceRetained(follower_funding::Projection),
    #[cfg(feature = "basicswap-native-refund")]
    RefundReserved,
    #[cfg(feature = "basicswap-native-refund")]
    RefundCommitted(refund_materializer::CommittedRefund),
    #[cfg(feature = "basicswap-native-leader")]
    LeaderCreated {
        signing_public_key: Vec<u8>,
    },
    #[cfg(feature = "basicswap-native-leader")]
    LeaderCommitted(leader_materializer::CommittedLeaderAccept),
    #[cfg(feature = "basicswap-native-follower")]
    FollowerCreated {
        signing_public_key: Vec<u8>,
    },
    #[cfg(feature = "basicswap-native-follower")]
    FollowerReserved,
    #[cfg(feature = "basicswap-native-follower")]
    FollowerCommitted(materializer::CommittedOutboundNegotiation),
    Created(SessionDescriptor),
    Reserved(OperationSnapshot),
    #[cfg(any(
        test,
        feature = "basicswap-protocol-vault-async-fixtures",
        feature = "basicswap-native-follower-fixtures"
    ))]
    Synthetic(Vec<u8>),
}
type Running<R> = Pin<Box<dyn Future<Output = (Engine<R>, Result<PublicResult>)>>>;
struct Operation<S: AsyncFencedStore, C, R> {
    authority: Rc<Authority<S, C, R>>,
    engine: Option<Engine<R>>,
    request: Option<Request>,
    running: Option<Running<R>>,
    started: bool,
    finished: bool,
}
// Only the boxed future is pinned. Moving this owner never moves its allocation.
impl<S: AsyncFencedStore, C, R> Unpin for Operation<S, C, R> {}

fn hash(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}
fn aad(session: &ImmutableSession) -> Vec<u8> {
    // Separate storage format. This is not a change to B2 or a protocol nonce domain.
    let mut bytes = b"Smirk/BasicSwap/v7/mainnet/protocol-vault/async-checkpoint/v1\0".to_vec();
    bytes.extend_from_slice(&session.digest());
    bytes
}
fn bounded(bytes: Vec<u8>) -> Result<Vec<u8>> {
    if !(40..=checkpoint::MAX_CHECKPOINT_BYTES).contains(&bytes.len()) {
        return Err(Failure::Encoding);
    }
    Ok(bytes)
}
fn decode(bytes: &[u8], key: &[u8; 32], session: &ImmutableSession) -> Result<State> {
    let state: State =
        checkpoint::decode(bytes, key, &aad(session)).map_err(|_| Failure::Encoding)?;
    if state.version != 1
        || state.session != session.digest()
        || state.revision == 0
        || state.created_at >= session.deadline
        || state.entries.len() > 1
    {
        return Err(Failure::Identity);
    }
    let signing = SigningKey::from_slice(&state.secret).map_err(|_| Failure::Identity)?;
    if signing.verifying_key().to_sec1_point(true).as_bytes() != state.public {
        return Err(Failure::Identity);
    }
    for entry in &state.entries {
        if entry.purpose.role() != session.role
            || entry.digest != hash(&entry.statement)
            || !super::otves_statement::stored_shape(&entry.statement)
            || entry.checked_at < state.created_at
            || entry.deadline > session.deadline
            || entry.checked_at >= entry.deadline
            || entry.bytes.len() > 128 * 1024
            || (entry.state == OperationState::Reserved && !entry.bytes.is_empty())
            || (matches!(
                entry.state,
                OperationState::Materialized | OperationState::Observed
            ) && entry.bytes.is_empty())
        {
            return Err(Failure::Identity);
        }
    }
    Ok(state)
}
fn descriptor(state: &State, session: &ImmutableSession) -> SessionDescriptor {
    SessionDescriptor {
        session: session.clone(),
        signing_public_key: state.public.as_slice().try_into().expect("validated key"),
        created_at: state.created_at,
    }
}
fn snapshot(state: &State, entry: &Entry) -> OperationSnapshot {
    OperationSnapshot {
        slot: entry.purpose,
        statement_digest: entry.digest,
        key_reference: hash(&state.public),
        profile: PROFILE_VERSION,
        state: entry.state,
        public_bytes: entry.bytes.clone(),
    }
}
impl<S: AsyncFencedStore, C: LiveContext, R> Authority<S, C, R> {
    fn id(&self) -> Result<OperationId> {
        let next = self
            .sequence
            .get()
            .checked_add(1)
            .ok_or(Failure::Revision)?;
        self.sequence.set(next);
        Ok(OperationId(next))
    }
    fn guard(&self, engine: &mut Engine<R>) -> Result<u64> {
        if self.status.get() == Status::Revoked {
            return Err(Failure::Revoked);
        }
        #[allow(unused_mut)]
        let mut observed = self.context.observe()?;
        if observed.session != engine.session.digest() || observed.generation != engine.generation {
            return Err(Failure::Identity);
        }
        if observed.now < engine.last_now || observed.now >= engine.session.deadline {
            return Err(Failure::Clock);
        }
        #[cfg(feature = "basicswap-native-follower")]
        if let StateEngine::ProtocolV2(v) = &engine.flavor {
            if engine.session.role != super::protocol_vault::SignerRole::Follower
                || engine.session.direction != if v.admission.reverse_bid().is_some() {super::negotiation::Direction::WowForLtc} else {super::negotiation::Direction::LtcForWow}
                || engine.session != v.admission.session
            {
                return Err(Failure::Identity);
            }
            if observed.now < v.admission.checked_at || observed.now >= v.admission.negotiation_deadline() {
                return Err(Failure::Clock);
            }
        }
        #[cfg(feature = "basicswap-native-leader")]
        if let StateEngine::LeaderV3(v) = &mut engine.flavor {
            if engine.session.role != super::protocol_vault::SignerRole::Leader
                || engine.session.direction != if v.admission.public.maker.reverse() {super::negotiation::Direction::WowForLtc} else {super::negotiation::Direction::LtcForWow}
                || engine.session != v.admission.session
                || observed.now < v.admission.public.checked_at
            {
                return Err(Failure::Identity);
            }
            let owner_now = v
                .messaging
                .guard(engine.session.digest())
                .map_err(Failure::Protocol)?;
            if owner_now < observed.now || owner_now >= engine.session.deadline {
                return Err(Failure::Clock);
            }
            observed.now = owner_now;
        }
        #[cfg(feature = "basicswap-native-leader-recovery")]
        if let StateEngine::LeaderRecoveryV5(v) = &mut engine.flavor {
            if engine.session != v.original.admission.session
                || observed.now < v.state.binding.checked_at
                || observed.now >= v.state.binding.deadline
            {
                return Err(Failure::Clock);
            }
            let now = v
                .original
                .messaging
                .guard(engine.session.digest())
                .map_err(Failure::Protocol)?;
            if now < observed.now || now >= v.state.binding.deadline {
                return Err(Failure::Clock);
            }
            observed.now = now;
        }
        #[cfg(feature = "basicswap-native-lock-spend")]
        if let StateEngine::LeaderLockSpendV6(v) = &mut engine.flavor {
            if engine.session != v.original.admission.session {
                return Err(Failure::Identity);
            }
            v.state.binding.live(observed.now)?;
            let now = v
                .original
                .messaging
                .guard(engine.session.digest())
                .map_err(Failure::Protocol)?;
            if now < observed.now {
                return Err(Failure::Clock);
            }
            v.state.binding.live(now)?;
            observed.now = now;
        }
        #[cfg(feature = "basicswap-native-refund")]
        if let StateEngine::FollowerRefundV4(v) = &engine.flavor {
            if engine.session != v.original.admission.session
                || observed.now < v.state.bound.checked_at
                || observed.now >= v.live_deadline()
            {
                return Err(Failure::Clock);
            }
            v.original
                .messaging
                .guard_refund(engine.session.digest(), observed.now)
                .map_err(Failure::Protocol)?;
        }
        if let Some(entry) = engine.state.as_ref().and_then(|s| s.entries.first()) {
            if observed.now < entry.checked_at || observed.now >= entry.deadline {
                return Err(Failure::Clock);
            }
        }
        if let Some(grant) = &engine.grant {
            if grant.namespace() != engine.namespace() {
                return Err(Failure::Identity);
            }
            self.store.check_live(grant).map_err(Failure::Storage)?;
        }
        #[cfg(feature = "basicswap-native-leader")]
        if engine.is_leader() {
            // Observe the coherent owner/plan snapshot after every external
            // owner/store callback, before the final actor-revocation check.
            let final_observed = self.context.observe()?;
            if final_observed.session != engine.session.digest()
                || final_observed.generation != engine.generation
            {
                return Err(Failure::Identity);
            }
            if final_observed.now < observed.now || final_observed.now >= engine.session.deadline {
                return Err(Failure::Clock);
            }
            observed = final_observed;
        }
        #[cfg(feature = "basicswap-native-refund")]
        if let StateEngine::FollowerRefundV4(v) = &engine.flavor {
            // Last external observation after messaging and store callbacks.
            let snap = v.host.observe_refund()?;
            if !snap.active
                || snap.session != engine.session.digest()
                || snap.outbox_scope != v.state.own.outbox_scope
                || snap.connection != v.state.own.connection
                || snap.approval != v.state.bound.approval
                || snap.generation != engine.generation
            {
                return Err(Failure::Identity);
            }
            if snap.now < observed.now
                || snap.now < engine.last_now
                || snap.now >= v.live_deadline()
            {
                return Err(Failure::Clock);
            }
            observed.now = snap.now;
        }
        #[cfg(feature = "basicswap-native-leader-recovery")]
        if let StateEngine::LeaderRecoveryV5(v) = &engine.flavor {
            if observed.now < v.state.binding.checked_at || observed.now >= v.state.binding.deadline
            {
                return Err(Failure::Clock);
            }
        }
        #[cfg(feature = "basicswap-native-lock-spend")]
        if let StateEngine::LeaderLockSpendV6(v) = &engine.flavor {
            v.state.binding.live(observed.now)?;
        }
        // A context or supervisor callback may revoke synchronously. Never let
        // its successful return turn a revoked handle back into an idle one.
        if self.status.get() == Status::Revoked {
            return Err(Failure::Revoked);
        }
        engine.last_now = observed.now;
        Ok(observed.now)
    }
    fn fail(&self) {
        if self.status.get() != Status::Revoked {
            self.status.set(Status::Poisoned);
        }
        self.store.revoke();
    }
    fn resumed<T>(
        &self,
        engine: &mut Engine<R>,
        id: OperationId,
        response: store::StoreResult<T>,
    ) -> Result<T> {
        // Observe every continuation, including failures. A failed operation's
        // own storage cause stays intact; it still poisons the authoring handle.
        let live = self.guard(engine);
        let value = response.map_err(|error| {
            Failure::Storage(match error {
                StoreError::ConfirmedNotWritten(other, _) | StoreError::OutcomeUnknown(other)
                    if other != id =>
                {
                    StoreError::OutcomeUnknown(id)
                }
                other => other,
            })
        })?;
        live?;
        Ok(value)
    }
}
impl<S: AsyncFencedStore + 'static, C: LiveContext + 'static, R: CryptoRngCore + 'static>
    AsyncVault<S, C, R>
{
    fn new(
        store: S,
        context: C,
        session: ImmutableSession,
        generation: u64,
        protector: Zeroizing<[u8; 32]>,
        rng: R,
    ) -> Self {
        Self(Rc::new(Authority {
            store,
            context,
            engine: RefCell::new(Some(Engine {
                flavor: StateEngine::LegacyAsyncV1,
                session,
                generation,
                protector,
                rng,
                grant: None,
                state: None,
                revision: None,
                last_now: 0,
            })),
            status: Cell::new(Status::Idle),
            sequence: Cell::new(0),
        }))
    }
    /// Peer inspection excludes concurrent operations without creating an operation or lease.
    #[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
    fn inspect_leader_recovery(&self, frame: &[u8]) -> Result<CandidateInspection> {
        match self.0.status.get() {
            Status::Reserved => return Err(Failure::Busy),
            Status::Poisoned => return Err(Failure::Poisoned),
            Status::Revoked => return Err(Failure::Revoked),
            Status::Idle => {}
        }
        // Temporarily retain the same engine locally so an imported cancellation
        // can revoke the authority without reentering a live RefCell borrow.
        let mut engine = self.0.engine.try_borrow_mut().map_err(|_| Failure::Busy)?
            .take().ok_or(Failure::Busy)?;
        self.0.status.set(Status::Reserved);
        let mut authority_failed = false;
        let result = (|| {
            let now = self.0.guard(&mut engine).inspect_err(|_| {
                authority_failed = true;
            })?;
            let checked = match &mut engine.flavor {
                StateEngine::LeaderV3(original) => match engine.revision {
                    Some(source) => leader_recovery::inspect_candidate(original, source, frame, now),
                    None => Err(Failure::NotInitialized),
                },
                _ => Err(Failure::NotInitialized),
            };
            let final_now = self.0.guard(&mut engine).inspect_err(|_| {
                authority_failed = true;
            })?;
            let inspected = checked?;
            if final_now >= inspected.valid_until { return Err(Failure::Clock); }
            Ok(inspected)
        })();
        if authority_failed {
            self.0.status.set(Status::Revoked);
            self.0.store.revoke();
        }
        if self.0.status.get() == Status::Reserved {
            self.0.engine.replace(Some(engine));
            self.0.status.set(Status::Idle);
        }
        result
    }
    fn begin(&self, request: Request) -> Result<Operation<S, C, R>> {
        match self.0.status.get() {
            Status::Reserved => return Err(Failure::Busy),
            Status::Poisoned => return Err(Failure::Poisoned),
            Status::Revoked => return Err(Failure::Revoked),
            Status::Idle => {}
        }
        let engine = self.0.engine.borrow_mut().take().ok_or(Failure::Busy)?;
        self.0.status.set(Status::Reserved);
        Ok(Operation {
            authority: Rc::clone(&self.0),
            engine: Some(engine),
            request: Some(request),
            running: None,
            started: false,
            finished: false,
        })
    }
    fn create(&self) -> Result<Operation<S, C, R>> {
        self.begin(Request::Create)
    }
    fn reserve(&self, purpose: Purpose, statement: &BoundStatement) -> Result<Operation<S, C, R>> {
        self.begin(Request::Reserve {
            purpose,
            statement_purpose: statement.purpose,
            bytes: statement.bytes.clone(),
            session: statement.session,
            key: statement.key,
            checked_at: statement.checked_at,
            deadline: statement.deadline,
        })
    }
    fn revoke(&self) {
        self.0.status.set(Status::Revoked);
        self.0.store.revoke();
        self.0.engine.borrow_mut().take();
    }
    async fn quiesce_and_release(&self) -> Result<()> {
        self.revoke();
        self.0
            .store
            .quiesce_and_release()
            .await
            .map_err(Failure::Storage)
    }
    fn funding_ready() -> bool {
        false
    }
}
impl<S: AsyncFencedStore, C, R> Drop for Operation<S, C, R> {
    fn drop(&mut self) {
        if self.finished {
            return;
        }
        if !self.started && self.authority.status.get() == Status::Reserved {
            // Never-polled cancellation performed no entropy, store or context work.
            self.authority.engine.replace(self.engine.take());
            self.authority.status.set(Status::Idle);
        } else {
            if self.authority.status.get() != Status::Revoked {
                self.authority.status.set(Status::Poisoned);
            }
            self.authority.store.revoke();
        }
    }
}
impl<S: AsyncFencedStore + 'static, C: LiveContext + 'static, R: CryptoRngCore + 'static> Future
    for Operation<S, C, R>
{
    type Output = Result<PublicResult>;
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let this = self.get_mut();
        if this.finished {
            return Poll::Ready(Err(Failure::OperationFinished));
        }
        if !this.started {
            this.started = true;
            if this.authority.status.get() != Status::Revoked {
                this.authority.status.set(Status::Poisoned);
            }
            let authority = Rc::clone(&this.authority);
            let mut engine = this.engine.take().expect("operation owns engine");
            let request = this.request.take().expect("operation owns request");
            this.running = Some(Box::pin(async move {
                let result = execute(&authority, &mut engine, request).await;
                (engine, result)
            }));
        }
        match this
            .running
            .as_mut()
            .expect("started future")
            .as_mut()
            .poll(cx)
        {
            Poll::Pending => Poll::Pending,
            Poll::Ready((mut engine, result)) => {
                this.finished = true;
                this.running = None;
                let result = result.and_then(|value| {
                    let now = this.authority.guard(&mut engine)?;
                    #[cfg(feature = "basicswap-owned-follower")]
                    if let PublicResult::FollowerLtcLockEvidenceRetained(out) = &value {
                        out.check_return(now)?;
                    }
                    #[cfg(not(feature = "basicswap-owned-follower"))]
                    let _ = now;
                    #[cfg(feature = "basicswap-native-refund")]
                    if matches!(&value, PublicResult::RefundCommitted(_)) {
                        let v = engine.v4_mut()?;
                        if v.state.stage != state_refund_bundle::Stage::Committed { return Err(Failure::Identity); }
                        v.authoring_completed = true;
                    }
                    Ok(value)
                });
                match result {
                    Ok(value) => {
                        this.authority.engine.replace(Some(engine));
                        this.authority.status.set(Status::Idle);
                        Poll::Ready(Ok(value))
                    }
                    Err(error) => {
                        this.authority.fail();
                        Poll::Ready(Err(error))
                    }
                }
            }
        }
    }
}

async fn load_current<S: AsyncFencedStore,C:LiveContext,R>(a:&Authority<S,C,R>,e:&mut Engine<R>)->Result<()> {
    load_current_record(a,e).await.map(|_|())
}
async fn load_current_record<S: AsyncFencedStore, C: LiveContext, R>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
) -> Result<Option<Vec<u8>>> {
    a.guard(e)?;
    let id = a.id()?;
    let response = a
        .store
        .load_under_grant(e.grant.as_ref().ok_or(Failure::NotInitialized)?, id)
        .await;
    let raw = a.resumed(e, id, response)?;
    let raw = raw.map(bounded).transpose()?;
    if raw.as_deref().map(hash) != e.revision {
        return Err(Failure::Revision);
    }
    Ok(raw)
}
async fn persist<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
) -> Result<()> {
    load_current(a, e).await?;
    let (raw, revision) = match &mut e.flavor {
        #[cfg(feature = "basicswap-native-lock-spend")]
        StateEngine::LeaderLockSpendV6(v) => {
            state_leader_lock_spend::encode(v, &e.protector, &mut e.rng)?
        }
        #[cfg(feature = "basicswap-native-leader-recovery")]
        StateEngine::LeaderRecoveryV5(v) => {
            state_leader_recovery::encode(v, &e.protector, &mut e.rng)?
        }
        #[cfg(feature = "basicswap-native-refund")]
        StateEngine::FollowerRefundV4(v) => {
            state_refund_bundle::encode(v, &e.protector, &mut e.rng)?
        }
        StateEngine::LegacyAsyncV1 => {
            let state = e.state.as_mut().ok_or(Failure::NotInitialized)?;
            state.revision = state.revision.checked_add(1).ok_or(Failure::Revision)?;
            (
                checkpoint::encode(state, &e.protector, &aad(&e.session), &mut e.rng)
                    .map_err(|_| Failure::Encoding)?,
                state.revision,
            )
        }
        #[cfg(feature = "basicswap-native-follower")]
        StateEngine::ProtocolV2(v) => state_v2::encode(v, &e.protector, &mut e.rng)?,
        #[cfg(feature = "basicswap-native-leader")]
        StateEngine::LeaderV3(v) => state_leader::encode(v, &e.protector, &mut e.rng)?,
    };
    let expected = hash(&raw);
    let next = NextRecord::new(raw.clone()).ok_or(Failure::Encoding)?;
    a.guard(e)?;
    let id = a.id()?;
    let response = a
        .store
        .compare_replace(
            e.grant.as_ref().ok_or(Failure::NotInitialized)?,
            id,
            e.revision,
            next,
        )
        .await;
    let ack = a.resumed(e, id, response)?;
    if !ack.matches(
        e.grant.as_ref().ok_or(Failure::NotInitialized)?,
        id,
        expected,
    ) {
        return Err(Failure::Ack);
    }
    let id = a.id()?;
    let response = a
        .store
        .readback_under_grant(e.grant.as_ref().ok_or(Failure::NotInitialized)?, id)
        .await;
    let actual = a.resumed(e, id, response)?;
    let actual = bounded(actual)?;
    if actual != raw {
        return Err(Failure::Readback);
    }
    #[cfg(feature = "basicswap-native-follower")]
    if let StateEngine::ProtocolV2(v) = &mut e.flavor {
        let verified = state_v2::decode(&actual, &e.protector, v)?;
        if verified.revision != revision
            || verified.public != v.state.as_ref().ok_or(Failure::NotInitialized)?.public
        {
            return Err(Failure::Identity);
        }
        v.state = Some(verified);
        e.revision = Some(expected);
        return Ok(());
    }
    #[cfg(feature = "basicswap-native-leader")]
    if let StateEngine::LeaderV3(v) = &mut e.flavor {
        let verified = state_leader::decode(&actual, &e.protector, v)?;
        if verified.revision != revision
            || verified.public != v.state.as_ref().ok_or(Failure::NotInitialized)?.public
        {
            return Err(Failure::Identity);
        }
        v.state = Some(verified);
        e.revision = Some(expected);
        return Ok(());
    }
    #[cfg(feature = "basicswap-native-refund")]
    if let StateEngine::FollowerRefundV4(v) = &mut e.flavor {
        let verified = {
            #[cfg(feature="basicswap-owned-follower")]
            { state_refund_bundle::decode_with_messages(&actual,&e.protector,&v.original.admission,v.original.messaging.as_ref())? }
            #[cfg(not(feature="basicswap-owned-follower"))]
            { state_refund_bundle::decode(&actual,&e.protector,&v.original.admission)? }
        };
        if verified.revision != revision
            || verified.source_v2 != v.state.source_v2
            || verified.intent != v.state.intent
            || verified.bound != v.state.bound
            || {
                #[cfg(feature = "basicswap-owned-follower")]
                { verified.lock_spend != v.state.lock_spend || verified.follower_claim != v.state.follower_claim || verified.ltc_lock_evidence != v.state.ltc_lock_evidence }
                #[cfg(not(feature = "basicswap-owned-follower"))]
                { false }
            }
        {
            return Err(Failure::Identity);
        }
        v.state = verified;
        e.revision = Some(expected);
        return Ok(());
    }
    #[cfg(feature = "basicswap-native-leader-recovery")]
    if let StateEngine::LeaderRecoveryV5(v) = &mut e.flavor {
        let verified = state_leader_recovery::decode(&actual, &e.protector, &v.original.admission)?;
        if verified.revision != revision
            || verified.intent != v.state.intent
            || verified.binding != v.state.binding
        {
            return Err(Failure::Identity);
        }
        v.state = verified;
        e.revision = Some(expected);
        return Ok(());
    }
    #[cfg(feature = "basicswap-native-lock-spend")]
    if let StateEngine::LeaderLockSpendV6(v) = &mut e.flavor {
        let verified =
            state_leader_lock_spend::decode(&actual, &e.protector, &v.original.admission)?;
        if verified.revision != revision
            || verified.intent != v.state.intent
            || verified.binding != v.state.binding
        {
            return Err(Failure::Identity);
        }
        v.state = verified;
        e.revision = Some(expected);
        return Ok(());
    }
    let verified = decode(&actual, &e.protector, &e.session)?;
    if verified.revision != revision
        || verified.public != e.state.as_ref().ok_or(Failure::NotInitialized)?.public
    {
        return Err(Failure::Identity);
    }
    e.state = Some(verified);
    e.revision = Some(expected);
    Ok(())
}
async fn execute<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
    request: Request,
) -> Result<PublicResult> {
    a.guard(e)?;
    match request {
        #[cfg(feature="basicswap-owned-follower-recovery")]
        Request::CaptureFollowerRecovery(request)=>follower_recovery::capture(a,e,*request).await,
        #[cfg(feature="basicswap-owned-follower-recovery")]
        Request::FreshFollowerLtc{raw}=>follower_funding::fresh(a,e,&raw).await,
        #[cfg(feature = "basicswap-owned-leader-continuation")]
        Request::ObserveLeaderCommitted => leader_materializer::committed(a, e).await,
        #[cfg(feature = "basicswap-owned-leader-continuation")]
        Request::ObserveLeaderPrepared => leader_recovery::prepared(a, e).await,
        #[cfg(feature = "basicswap-native-leader-recovery")]
        Request::AdmitLeaderRecovery { frame } => leader_recovery::admit(a, e, frame).await,
        #[cfg(feature = "basicswap-native-leader-recovery")]
        Request::MaterializeLeaderRecovery => leader_recovery::materialize(a, e).await,
        #[cfg(feature = "basicswap-native-lock-spend")]
        Request::AdmitLockSpend => leader_lock_spend::admit(a, e).await,
        #[cfg(feature = "basicswap-funded-leader")]
        Request::PrepareSettlementMessages { pending } => leader_settlement::prepare_messages(a,e,*pending).await,
        #[cfg(feature = "basicswap-native-lock-spend")]
        Request::MaterializeLockSpend => leader_lock_spend::materialize(a, e).await,
        #[cfg(feature = "basicswap-native-lock-spend")]
        Request::ObserveLockSpend { frame } => {
            refund_materializer::observe_lock_spend(a, e, frame).await
        }
        #[cfg(feature = "basicswap-owned-follower")]
        Request::RetainFollowerLockSpend { frame } => refund_materializer::retain_lock_spend(a, e, frame).await,
        #[cfg(feature="basicswap-owned-follower")]
        Request::MaterializeFollowerClaim { frame } => follower_claim::materialize(a,e,frame).await,
        #[cfg(feature="basicswap-owned-follower")]
        Request::RetainFollowerLtcLockEvidence { raw } => follower_funding::retain(a,e,raw).await,
        #[cfg(feature = "basicswap-native-refund")]
        Request::AdmitFollowerRefund {
            approval,
            host,
            frames,
        } => refund_materializer::admit(a, e, *approval, host, frames).await,
        #[cfg(feature = "basicswap-native-refund")]
        Request::MaterializeFollowerRefund => refund_materializer::materialize(a, e).await,
        #[cfg(feature = "basicswap-native-leader")]
        Request::CreateV3 => {
            if e.grant.is_some() {
                return Err(Failure::AlreadyInitialized);
            }
            e.v3_mut()?;
            let id = a.id()?;
            let response = a.store.acquire_create(e.namespace(), id).await;
            e.grant = Some(a.resumed(e, id, response)?);
            let now = a.guard(e)?;
            load_current(a, e).await?;
            let StateEngine::LeaderV3(v) = &mut e.flavor else {
                return Err(Failure::Identity);
            };
            state_leader::create(v, now, &mut e.rng)?;
            persist(a, e).await?;
            Ok(PublicResult::LeaderCreated {
                signing_public_key: e
                    .v3_mut()?
                    .state
                    .as_ref()
                    .ok_or(Failure::NotInitialized)?
                    .public
                    .clone(),
            })
        }
        #[cfg(feature = "basicswap-owned-leader-preparation")]
        Request::LeaderPreview => {
            load_current(a, e).await?;
            let session = e.session.clone();
            let checkpoint = e.revision.ok_or(Failure::NotInitialized)?;
            let preview = state_leader::funding_preview(e.v3_mut()?, &session, checkpoint)?;
            Ok(PublicResult::LeaderPreview(preview))
        }
        #[cfg(feature = "basicswap-native-leader")]
        Request::MaterializeLeader => leader_materializer::materialize(a, e).await,
        #[cfg(feature = "basicswap-native-follower")]
        Request::CreateV2 => {
            if e.grant.is_some() {
                return Err(Failure::AlreadyInitialized);
            }
            e.v2_mut()?;
            let id = a.id()?;
            let response = a.store.acquire_create(e.namespace(), id).await;
            e.grant = Some(a.resumed(e, id, response)?);
            let now = a.guard(e)?;
            load_current(a, e).await?;
            let StateEngine::ProtocolV2(v) = &mut e.flavor else {
                return Err(Failure::Identity);
            };
            state_v2::create(v, now, &mut e.rng)?;
            persist(a, e).await?;
            Ok(PublicResult::FollowerCreated {
                signing_public_key: e
                    .v2_mut()?
                    .state
                    .as_ref()
                    .ok_or(Failure::NotInitialized)?
                    .public
                    .clone(),
            })
        }
        #[cfg(feature = "basicswap-native-follower")]
        Request::ReserveDleag => {
            load_current(a, e).await?;
            let s = e.v2_mut()?.state.as_mut().ok_or(Failure::NotInitialized)?;
            if s.stage != state_v2::Stage::Created {
                return Err(Failure::Reserved);
            }
            s.stage = state_v2::Stage::Reserved;
            persist(a, e).await?;
            Ok(PublicResult::FollowerReserved)
        }
        #[cfg(feature = "basicswap-native-follower")]
        Request::MaterializeFollower => materializer::materialize(a, e).await,
        Request::Create => {
            if !matches!(e.flavor, StateEngine::LegacyAsyncV1) {
                return Err(Failure::Identity);
            }
            if e.state.is_some() || e.grant.is_some() {
                return Err(Failure::AlreadyInitialized);
            }
            let id = a.id()?;
            let response = a
                .store
                .acquire_create(Namespace(e.session.digest()), id)
                .await;
            let grant = a.resumed(e, id, response)?;
            e.grant = Some(grant);
            let created_at = a.guard(e)?;
            load_current(a, e).await?;
            let mut secret = Zeroizing::new([0; 32]);
            let mut public = None;
            for _ in 0..1024 {
                e.rng
                    .try_fill_bytes(secret.as_mut())
                    .map_err(|_| Failure::Entropy)?;
                if let Ok(key) = SigningKey::from_slice(secret.as_ref()) {
                    public = Some(
                        key.verifying_key()
                            .to_sec1_point(true)
                            .as_bytes()
                            .to_vec(),
                    );
                    break;
                }
            }
            e.state = Some(State {
                version: 1,
                session: e.session.digest(),
                revision: 0,
                created_at,
                secret: Zeroizing::new(secret.to_vec()),
                public: public.ok_or(Failure::Entropy)?,
                entries: Vec::new(),
            });
            persist(a, e).await?;
            Ok(PublicResult::Created(descriptor(
                e.state.as_ref().ok_or(Failure::NotInitialized)?,
                &e.session,
            )))
        }
        Request::Reserve {
            purpose,
            statement_purpose,
            bytes,
            session,
            key,
            checked_at,
            deadline,
        } => {
            load_current(a, e).await?;
            let state = e.state.as_mut().ok_or(Failure::NotInitialized)?;
            if session != e.session.digest()
                || key.as_slice() != state.public
                || purpose != statement_purpose
                || purpose.role() != e.session.role
                || checked_at > e.last_now
                || e.last_now >= deadline
                || deadline > e.session.deadline
                || checked_at < state.created_at
                || !super::otves_statement::stored_shape(&bytes)
            {
                return Err(Failure::Statement);
            }
            if !state.entries.is_empty() {
                return Err(Failure::Reserved);
            }
            state.entries.push(Entry {
                purpose,
                digest: hash(&bytes),
                statement: bytes,
                checked_at,
                deadline,
                state: OperationState::Reserved,
                bytes: Vec::new(),
            });
            persist(a, e).await?;
            let state = e.state.as_ref().ok_or(Failure::NotInitialized)?;
            Ok(PublicResult::Reserved(snapshot(state, &state.entries[0])))
        }
        #[cfg(any(
            test,
            feature = "basicswap-protocol-vault-async-fixtures",
            feature = "basicswap-native-follower-fixtures"
        ))]
        Request::Synthetic => {
            let entry = e
                .state
                .as_mut()
                .and_then(|s| s.entries.first_mut())
                .ok_or(Failure::NotInitialized)?;
            if entry.state != OperationState::Reserved {
                return Err(Failure::Reserved);
            }
            entry.state = OperationState::EffectUnknown;
            persist(a, e).await?;
            // Fixed inert bytes only. There is no closure, signer or producer API.
            let bytes = b"async storage fixture, not a protocol message".to_vec();
            let entry = &mut e.state.as_mut().ok_or(Failure::NotInitialized)?.entries[0];
            entry.bytes = bytes.clone();
            entry.state = OperationState::Materialized;
            persist(a, e).await?;
            Ok(PublicResult::Synthetic(bytes))
        }
    }
}
async fn open_observation<S: AsyncFencedStore>(
    store: &S,
    protector: &Zeroizing<[u8; 32]>,
    expected: &ImmutableSession,
) -> Result<Observation> {
    let bytes = bounded(
        store
            .open_observation(Namespace(expected.digest()), OperationId(1))
            .await
            .map_err(Failure::Storage)?,
    )?;
    let state = decode(&bytes, protector, expected)?;
    Ok(Observation {
        session: descriptor(&state, expected),
        revision: state.revision,
        operations: state.entries.iter().map(|e| snapshot(&state, e)).collect(),
    })
}

impl<R> Engine<R> {
    #[cfg(feature = "basicswap-native-lock-spend")]
    fn v6_mut(&mut self) -> Result<&mut state_leader_lock_spend::V6Engine> {
        match &mut self.flavor {
            StateEngine::LeaderLockSpendV6(v) => Ok(v),
            _ => Err(Failure::Identity),
        }
    }
    #[cfg(feature = "basicswap-native-leader")]
    fn is_leader(&self) -> bool {
        match &self.flavor {
            StateEngine::LeaderV3(_) => true,
            #[cfg(feature = "basicswap-native-leader-recovery")]
            StateEngine::LeaderRecoveryV5(_) => true,
            #[cfg(feature = "basicswap-native-lock-spend")]
            StateEngine::LeaderLockSpendV6(_) => true,
            _ => false,
        }
    }
    #[cfg(feature = "basicswap-native-leader-recovery")]
    fn v5_mut(&mut self) -> Result<&mut state_leader_recovery::V5Engine> {
        match &mut self.flavor {
            StateEngine::LeaderRecoveryV5(v) => Ok(v),
            _ => Err(Failure::Identity),
        }
    }

    #[cfg(feature = "basicswap-native-refund")]
    fn v4_mut(&mut self) -> Result<&mut state_refund_bundle::V4Engine> {
        match &mut self.flavor {
            StateEngine::FollowerRefundV4(v) => Ok(v),
            _ => Err(Failure::Identity),
        }
    }
    #[cfg(feature = "basicswap-native-leader")]
    fn v3_mut(&mut self) -> Result<&mut state_leader::V3Engine> {
        match &mut self.flavor {
            StateEngine::LeaderV3(v) => Ok(v),
            _ => Err(Failure::Identity),
        }
    }

    fn namespace(&self) -> Namespace {
        match &self.flavor {
            StateEngine::LegacyAsyncV1 => Namespace(self.session.digest()),
            #[cfg(feature = "basicswap-native-leader-recovery")]
            StateEngine::LeaderRecoveryV5(_) => state_leader::namespace(&self.session),
            #[cfg(feature = "basicswap-native-lock-spend")]
            StateEngine::LeaderLockSpendV6(_) => state_leader::namespace(&self.session),
            #[cfg(feature = "basicswap-native-refund")]
            StateEngine::FollowerRefundV4(_) => state_v2::namespace(&self.session),
            #[cfg(feature = "basicswap-native-follower")]
            StateEngine::ProtocolV2(_) => state_v2::namespace(&self.session),
            #[cfg(feature = "basicswap-native-leader")]
            StateEngine::LeaderV3(_) => state_leader::namespace(&self.session),
        }
    }
    #[cfg(feature = "basicswap-native-follower")]
    fn v2_mut(&mut self) -> Result<&mut state_v2::V2Engine> {
        match &mut self.flavor {
            StateEngine::ProtocolV2(v) => Ok(v),
            _ => Err(Failure::Identity),
        }
    }
}
#[cfg(feature = "basicswap-native-follower")]
impl<S: AsyncFencedStore + 'static, C: LiveContext + 'static, R: CryptoRngCore + 'static>
    AsyncVault<S, C, R>
{
    fn new_follower(
        store: S,
        context: C,
        admission: admission::AdmittedPreBid,
        messaging: Box<dyn materializer::ProtocolMessaging>,
        generation: u64,
        protector: Zeroizing<[u8; 32]>,
        rng: R,
    ) -> Self {
        let vault = Self::new(
            store,
            context,
            admission.session.clone(),
            generation,
            protector,
            rng,
        );
        vault
            .0
            .engine
            .borrow_mut()
            .as_mut()
            .expect("new owner")
            .flavor = StateEngine::ProtocolV2(Box::new(state_v2::V2Engine {
            admission,
            messaging,
            workspace: None,
            state: None,
        }));
        vault
    }
}

impl std::fmt::Debug for PublicResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PublicResult")
    }
}

#[cfg(feature = "basicswap-native-leader")]
impl<
        S: AsyncFencedStore + 'static,
        H: leader_admission::LeaderHostContext + 'static,
        R: CryptoRngCore + 'static,
    > AsyncVault<S, leader_admission::LeaderLiveContext<H>, R>
{
    fn new_leader(
        store: S,
        host: Rc<H>,
        admission: leader_admission::AdmittedLeaderBid,
        messaging: Box<dyn leader_materializer::LeaderProtocolMessaging>,
        generation: u64,
        protector: Zeroizing<[u8; 32]>,
        rng: R,
    ) -> Self {
        let context = leader_admission::LeaderLiveContext::new(host, &admission, generation);
        let vault = Self::new(
            store,
            context,
            admission.session.clone(),
            generation,
            protector,
            rng,
        );
        vault
            .0
            .engine
            .borrow_mut()
            .as_mut()
            .expect("new owner")
            .flavor = StateEngine::LeaderV3(Box::new(state_leader::V3Engine {
            admission,
            messaging,
            workspace: None,
            state: None,
        }));
        vault
    }
}

#[cfg(any(feature="basicswap-funded-leader",feature="basicswap-owned-follower-recovery"))]
#[path="wow_settlement.rs"]
mod wow_settlement;
