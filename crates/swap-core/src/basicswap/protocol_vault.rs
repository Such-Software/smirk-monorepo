//! Default-off custody/store contract, not a platform durable-store adapter.
//!
//! AEAD and CAS do not detect authentic older backups or cloned stores. Every
//! reopen is observation-only and funding readiness is always false. No signing,
//! proof production, wallet import, network or financial dispatch exists here.
use super::{
    checkpoint,
    negotiation::Direction,
    otves_statement::{BoundStatement, Purpose, PROFILE_VERSION},
    Error, Result,
};
use k256::{ecdsa::SigningKey, elliptic_curve::rand_core::CryptoRngCore, PublicKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SignerRole {
    Leader,
    Follower,
}
impl SignerRole {
    pub(crate) fn tag(self) -> u8 {
        match self {
            Self::Leader => 1,
            Self::Follower => 2,
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Network {
    Mainnet,
}
/// Immutable pre-bid identity. Scope and wallet scope are caller-retained
/// associations, not wallet ownership or authenticated offer admission proofs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImmutableSession {
    wallet_scope: [u8; 32],
    pub(crate) scope: [u8; 32],
    pub(crate) direction: Direction,
    pub(crate) role: SignerRole,
    pub(crate) offer_id: [u8; 28],
    pub(crate) leader_messaging: [u8; 33],
    pub(crate) follower_messaging: [u8; 33],
    pub(crate) leader_route: [u8; 32],
    pub(crate) follower_route: [u8; 32],
    pub(crate) deadline: u64,
}
impl ImmutableSession {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        wallet_scope: [u8; 32],
        scope: [u8; 32],
        network: Network,
        direction: Direction,
        role: SignerRole,
        offer_id: [u8; 28],
        leader_messaging: [u8; 33],
        follower_messaging: [u8; 33],
        leader_route: [u8; 32],
        follower_route: [u8; 32],
        deadline: u64,
    ) -> Result<Self> {
        let Network::Mainnet = network;
        if wallet_scope == [0; 32]
            || scope == [0; 32]
            || offer_id == [0; 28]
            || deadline == 0
            || leader_messaging == follower_messaging
        {
            return Err(Error("vault session identity invalid"));
        }
        for bytes in [leader_messaging, follower_messaging] {
            let key = PublicKey::from_sec1_bytes(&bytes)
                .map_err(|_| Error("vault messaging key invalid"))?;
            use k256::elliptic_curve::sec1::ToEncodedPoint;
            if key.to_encoded_point(true).as_bytes() != bytes {
                return Err(Error("vault messaging key noncanonical"));
            }
        }
        for route in [leader_route, follower_route] {
            k256::schnorr::VerifyingKey::from_bytes(&route)
                .map_err(|_| Error("vault route invalid"))?;
        }
        Ok(Self {
            wallet_scope,
            scope,
            direction,
            role,
            offer_id,
            leader_messaging,
            follower_messaging,
            leader_route,
            follower_route,
            deadline,
        })
    }
    pub(crate) fn direction_tag(&self) -> u8 {
        match self.direction {
            Direction::LtcForWow => 1,
            Direction::WowForLtc => 2,
        }
    }
    pub fn digest(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/BasicSwap/v7/mainnet/protocol-vault/session/v2\0");
        for value in [
            &self.wallet_scope[..],
            &self.scope,
            &[self.direction_tag(), self.role.tag()],
            &self.offer_id,
            &self.leader_messaging,
            &self.follower_messaging,
            &self.leader_route,
            &self.follower_route,
            &self.deadline.to_be_bytes(),
        ] {
            h.update(value);
        }
        h.finalize().into()
    }
}
/// Public descriptor is released only after committed ciphertext readback.
/// It is never funding readiness or a signature/proof capability.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionDescriptor {
    pub(crate) session: ImmutableSession,
    pub(crate) signing_public_key: [u8; 33],
    pub(crate) created_at: u64,
}
impl SessionDescriptor {
    pub fn signing_public_key(&self) -> &[u8; 33] {
        &self.signing_public_key
    }
    pub fn session(&self) -> &ImmutableSession {
        &self.session
    }
    pub fn funding_ready(&self) -> bool {
        false
    }
}
/// In-memory wrapping capability only. No serialization, clone, debug or JS API.
/// This is not the dedicated signing scalar, which has no import/export API.
pub struct Protector(Zeroizing<[u8; 32]>);
impl Protector {
    pub fn new(key: Zeroizing<[u8; 32]>) -> Self {
        Self(key)
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StoreFailure {
    Unavailable,
    Conflict,
    Ambiguous,
}
/// Adapter contract: namespace is exclusive to this session; load is bounded;
/// CAS is atomic and durably commits before Ok, including crash persistence.
/// A test in-memory implementation proves ordering only, not platform durability.
/// None means absent, Some is SHA256 of exact prior ciphertext. Unknown outcomes
/// MUST return Ambiguous. CAS must atomically check the writer fencing token
/// against the same store lease at its commit point. No adapter is supplied.
pub trait StoreAdapter {
    fn load(&mut self) -> std::result::Result<Option<Vec<u8>>, StoreFailure>;
    fn compare_replace(
        &mut self,
        writer: [u8; 32],
        expected: Option<[u8; 32]>,
        next: &[u8],
    ) -> std::result::Result<(), StoreFailure>;
}
/// A separate platform-owned exclusive writer lease must cover the same store.
/// check must detect lease loss/replacement; release must acknowledge completion.
/// Implementations own crash/drop cleanup. No process-global or mock lease is
/// claimed as a production platform freshness anchor.
pub trait WriterLease {
    /// Stable, nonzero adapter-issued fencing token for this acquisition.
    fn token(&self) -> [u8; 32];
    fn check(&mut self) -> std::result::Result<(), StoreFailure>;
    fn release(&mut self) -> std::result::Result<(), StoreFailure>;
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum OperationState {
    Reserved,
    Materialized,
    EffectUnknown,
    Observed,
    Retired,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    slot: Purpose,
    statement: Vec<u8>,
    statement_digest: [u8; 32],
    key_reference: [u8; 32],
    profile: u8,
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
    // Private bounded serialization DTO. Neither the opaque key nor public API
    // implements serde; codec plaintext and decoded scalar buffers are zeroized.
    secret: Zeroizing<Vec<u8>>,
    public: Vec<u8>,
    entries: Vec<Entry>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OperationSnapshot {
    pub slot: Purpose,
    pub statement_digest: [u8; 32],
    pub key_reference: [u8; 32],
    pub profile: u8,
    pub state: OperationState,
    pub public_bytes: Vec<u8>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Observation {
    pub session: SessionDescriptor,
    pub operations: Vec<OperationSnapshot>,
    pub revision: u64,
}
impl Observation {
    pub fn funding_ready(&self) -> bool {
        false
    }
    pub fn recovery_required(&self) -> bool {
        true
    }
}
/// Dedicated session signing key stays inside this non-exportable vault, even
/// after reservation. No production method accesses it for signing.
/// ```compile_fail
/// use swap_core::basicswap::protocol_vault::{ProtocolVault,StoreAdapter,WriterLease};
/// fn forbidden<S:StoreAdapter,L:WriterLease>(v:&ProtocolVault<S,L>){ let _=format!("{v:?}"); }
/// ```
/// ```compile_fail
/// use swap_core::basicswap::protocol_vault::{ProtocolVault,StoreAdapter,WriterLease};
/// fn forbidden<S:StoreAdapter,L:WriterLease>(v:ProtocolVault<S,L>){ let _:ProtocolVault<S,L>=v.clone(); }
/// ```
/// ```compile_fail
/// use swap_core::basicswap::protocol_vault::{ProtocolVault,StoreAdapter,WriterLease};
/// fn forbidden<S:StoreAdapter,L:WriterLease>(v:&ProtocolVault<S,L>){ let _=serde_json::to_vec(v); }
/// ```
/// ```compile_fail
/// use swap_core::basicswap::protocol_vault::{ProtocolVault,StoreAdapter,WriterLease};
/// fn forbidden<S:StoreAdapter,L:WriterLease>(v:&ProtocolVault<S,L>){ let _=v.export_key(); }
/// ```
/// ```compile_fail
/// use swap_core::basicswap::protocol_vault::{ProtocolVault,StoreAdapter,WriterLease};
/// fn forbidden<S:StoreAdapter,L:WriterLease>() { let _: ProtocolVault<S,L>=serde_json::from_str("{}").unwrap(); }
/// ```
pub struct ProtocolVault<S: StoreAdapter, L: WriterLease> {
    store: S,
    lease: L,
    protector: Protector,
    descriptor: SessionDescriptor,
    signing: SigningKey,
    writer: [u8; 32],
    revision: Option<[u8; 32]>,
    state: State,
    poisoned: bool,
    last_now: u64,
}
fn hash(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}
fn aad(session: &ImmutableSession) -> Vec<u8> {
    let mut v = b"Smirk/BasicSwap/v7/mainnet/protocol-vault/checkpoint/v1\0".to_vec();
    v.extend_from_slice(&session.digest());
    v
}
fn storage(e: StoreFailure) -> Error {
    Error(match e {
        StoreFailure::Unavailable => "vault storage unavailable",
        StoreFailure::Conflict => "vault revision or lease conflict",
        StoreFailure::Ambiguous => "vault commit or lease outcome unknown",
    })
}
fn codec(e: checkpoint::CodecError) -> Error {
    use checkpoint::CodecError;
    Error(match e {
        CodecError::Authentication => "vault checkpoint authentication failed",
        CodecError::Decoding => "vault checkpoint encoding invalid",
        CodecError::Length => "vault checkpoint length invalid",
        CodecError::Entropy => "vault entropy unavailable",
        CodecError::Encoding | CodecError::LengthOverflow => "vault checkpoint exceeds bound",
        CodecError::Encryption => "vault encryption failed",
    })
}
fn bounded_load<S: StoreAdapter>(store: &mut S) -> Result<Option<Vec<u8>>> {
    let bytes = store.load().map_err(storage)?;
    if bytes
        .as_ref()
        .is_some_and(|b| b.len() > checkpoint::MAX_CHECKPOINT_BYTES)
    {
        return Err(Error("vault checkpoint exceeds bound"));
    }
    Ok(bytes)
}
fn decode(bytes: &[u8], p: &Protector, s: &ImmutableSession) -> Result<(State, SigningKey)> {
    let state: State = checkpoint::decode(bytes, &p.0, &aad(s)).map_err(codec)?;
    if state.version != 1 {
        return Err(Error("vault checkpoint version unsupported"));
    }
    if state.session != s.digest() || state.revision == 0 || state.created_at >= s.deadline {
        return Err(Error("vault checkpoint session invalid"));
    }
    let signing = SigningKey::from_slice(&state.secret)
        .map_err(|_| Error("vault checkpoint role key invalid"))?;
    if signing.verifying_key().to_encoded_point(true).as_bytes() != state.public {
        return Err(Error("vault checkpoint public key differs"));
    }
    if state.entries.len() > 1 {
        return Err(Error("vault operation slots exceed role matrix"));
    }
    for e in &state.entries {
        if e.slot.role() != s.role
            || e.profile != PROFILE_VERSION
            || e.key_reference != hash(&state.public)
            || hash(&e.statement) != e.statement_digest
            || !super::otves_statement::stored_shape(&e.statement)
            || e.bytes.len() > 128 * 1024
            || (e.state == OperationState::Reserved && !e.bytes.is_empty())
            || (matches!(
                e.state,
                OperationState::Materialized | OperationState::Observed
            ) && e.bytes.is_empty())
        {
            return Err(Error("vault checkpoint operation invalid"));
        }
    }
    Ok((state, signing))
}
fn snapshot(state: &State, session: &ImmutableSession) -> Observation {
    Observation {
        session: SessionDescriptor {
            session: session.clone(),
            signing_public_key: state
                .public
                .as_slice()
                .try_into()
                .expect("validated compressed key"),
            created_at: state.created_at,
        },
        revision: state.revision,
        operations: state
            .entries
            .iter()
            .map(|e| OperationSnapshot {
                slot: e.slot,
                statement_digest: e.statement_digest,
                key_reference: e.key_reference,
                profile: e.profile,
                state: e.state,
                public_bytes: e.bytes.clone(),
            })
            .collect(),
    }
}
impl<S: StoreAdapter, L: WriterLease> ProtocolVault<S, L> {
    pub fn create(
        mut store: S,
        mut lease: L,
        protector: Protector,
        session: ImmutableSession,
        rng: &mut impl CryptoRngCore,
        now: u64,
    ) -> Result<Self> {
        if now >= session.deadline {
            return Err(Error("vault session expired"));
        }
        lease.check().map_err(storage)?;
        if bounded_load(&mut store)?.is_some() {
            return Err(Error("vault create requires absent checkpoint"));
        }
        let writer = lease.token();
        if writer == [0; 32] {
            return Err(Error("vault writer fence invalid"));
        }
        let mut secret = Zeroizing::new([0u8; 32]);
        let mut signing = None;
        for _ in 0..1024 {
            rng.try_fill_bytes(secret.as_mut())
                .map_err(|_| Error("vault key entropy unavailable"))?;
            if let Ok(key) = SigningKey::from_slice(secret.as_ref()) {
                signing = Some(key);
                break;
            }
        }
        let signing = signing.ok_or(Error("vault key generation exhausted"))?;
        let public = signing
            .verifying_key()
            .to_encoded_point(true)
            .as_bytes()
            .to_vec();
        let session_id = session.digest();
        let descriptor = SessionDescriptor {
            session,
            signing_public_key: public.as_slice().try_into().expect("compressed key"),
            created_at: now,
        };
        let state = State {
            version: 1,
            session: session_id,
            revision: 0,
            created_at: now,
            secret: Zeroizing::new(secret.to_vec()),
            public,
            entries: Vec::new(),
        };
        let mut v = Self {
            store,
            lease,
            protector,
            descriptor,
            signing,
            writer,
            revision: None,
            state,
            poisoned: true,
            last_now: now,
        };
        v.persist(rng)?;
        Ok(v)
    }
    /// Copies/restores return only this inert observation. There is deliberately
    /// no resume-authoring constructor, even with the original valid protector.
    pub fn open_observation(
        store: &mut S,
        protector: &Protector,
        expected: &ImmutableSession,
    ) -> Result<Observation> {
        let raw = bounded_load(store)?.ok_or(Error("vault checkpoint missing"))?;
        let (state, _key) = decode(&raw, protector, expected)?;
        Ok(snapshot(&state, expected))
    }
    pub fn descriptor(&self) -> Result<SessionDescriptor> {
        if self.poisoned {
            return Err(Error("vault handle poisoned; observation only"));
        }
        Ok(self.descriptor.clone())
    }
    pub fn funding_ready(&self) -> bool {
        false
    }
    #[cfg(test)]
    pub(crate) fn fixture_refund_signature(&self, digest: &[u8; 32]) -> Vec<u8> {
        use k256::ecdsa::{signature::hazmat::PrehashSigner, Signature};
        let signature: Signature = self
            .signing
            .sign_prehash(digest)
            .expect("synthetic fixture digest");
        let mut bytes = signature.to_der().as_bytes().to_vec();
        bytes.push(1);
        bytes
    }

    fn check_lease(&mut self) -> Result<()> {
        self.lease.check().map_err(storage)?;
        if self.lease.token() != self.writer {
            return Err(Error("vault writer fence changed"));
        }
        Ok(())
    }
    fn guard(&mut self, now: u64) -> Result<()> {
        if self.poisoned {
            return Err(Error("vault handle poisoned; observation only"));
        }
        self.poisoned = true;
        if now < self.last_now || now >= self.descriptor.session.deadline {
            return Err(Error("vault operation clock invalid"));
        }
        self.check_lease()?;
        if bounded_load(&mut self.store)?.as_deref().map(hash) != self.revision {
            return Err(Error("vault retained revision changed"));
        }
        self.last_now = now;
        self.poisoned = false;
        Ok(())
    }
    fn persist(&mut self, rng: &mut impl CryptoRngCore) -> Result<()> {
        self.poisoned = true;
        self.check_lease()?;
        if bounded_load(&mut self.store)?.as_deref().map(hash) != self.revision {
            return Err(Error("vault retained revision changed"));
        }
        self.state.revision = self
            .state
            .revision
            .checked_add(1)
            .ok_or(Error("vault revision overflow"))?;
        let raw = checkpoint::encode(
            &self.state,
            &self.protector.0,
            &aad(&self.descriptor.session),
            rng,
        )
        .map_err(codec)?;
        self.check_lease()?;
        self.store
            .compare_replace(self.writer, self.revision, &raw)
            .map_err(storage)?;
        self.check_lease()?;
        let actual =
            bounded_load(&mut self.store)?.ok_or(Error("vault committed checkpoint missing"))?;
        if actual != raw {
            return Err(Error("vault committed checkpoint readback differs"));
        }
        let (state, key) = decode(&actual, &self.protector, &self.descriptor.session)?;
        if key.verifying_key() != self.signing.verifying_key()
            || state.revision != self.state.revision
        {
            return Err(Error("vault committed identity differs"));
        }
        self.check_lease()?;
        self.revision = Some(hash(&actual));
        self.poisoned = false;
        Ok(())
    }
    pub fn reserve_operation<'a>(
        &'a mut self,
        slot: Purpose,
        statement: &BoundStatement,
        rng: &mut impl CryptoRngCore,
        now: u64,
    ) -> Result<Reservation<'a, S, L>> {
        self.guard(now)?;
        if statement.session != self.descriptor.session.digest()
            || statement.key != self.descriptor.signing_public_key
            || slot != statement.purpose
            || slot.role() != self.descriptor.session.role
            || now >= statement.deadline
            || now < statement.checked_at
        {
            self.poisoned = true;
            return Err(Error(
                "vault statement differs from immutable session or slot",
            ));
        }
        if let Some(e) = self.state.entries.first() {
            self.poisoned = true;
            return Err(Error(if e.slot == slot && e.statement == statement.bytes {
                "vault operation already reserved; observation only"
            } else {
                "vault slot statement conflict"
            }));
        }
        self.state.entries.push(Entry {
            slot,
            statement: statement.bytes.clone(),
            statement_digest: statement.digest(),
            key_reference: hash(&self.state.public),
            profile: PROFILE_VERSION,
            state: OperationState::Reserved,
            bytes: Vec::new(),
        });
        self.persist(rng)?;
        Ok(Reservation {
            vault: self,
            finished: false,
        })
    }
    /// Explicit cancellation consumes authority. Failed release is reported,
    /// never turned into a usable handle. The platform still owns crash cleanup.
    pub fn cancel(mut self) -> Result<()> {
        self.poisoned = true;
        self.lease.release().map_err(storage)
    }
}
/// Inert borrowed reservation. Dropping/cancelling it poisons the author handle.
/// Production has no materializer, signer, scalar access or transport method.
pub struct Reservation<'a, S: StoreAdapter, L: WriterLease> {
    vault: &'a mut ProtocolVault<S, L>,
    finished: bool,
}
impl<S: StoreAdapter, L: WriterLease> Drop for Reservation<'_, S, L> {
    fn drop(&mut self) {
        if !self.finished {
            self.vault.poisoned = true;
        }
    }
}
impl<S: StoreAdapter, L: WriterLease> Reservation<'_, S, L> {
    pub fn snapshot(&self) -> OperationSnapshot {
        snapshot(&self.vault.state, &self.vault.descriptor.session)
            .operations
            .remove(0)
    }
    #[cfg(test)]
    fn materialize(
        mut self,
        produce: impl FnOnce() -> Vec<u8>,
        rng: &mut impl CryptoRngCore,
    ) -> Result<Vec<u8>> {
        // Inert test seam only. A durable unknown marker precedes the synthetic
        // computation, then exact public bytes commit before exposure.
        self.vault.state.entries[0].state = OperationState::EffectUnknown;
        self.vault.persist(rng)?;
        let bytes = produce();
        if bytes.is_empty() || bytes.len() > 128 * 1024 {
            return Err(Error("vault synthetic effect length invalid"));
        }
        self.vault.state.entries[0].bytes = bytes.clone();
        self.vault.state.entries[0].state = OperationState::Materialized;
        self.vault.persist(rng)?;
        self.finished = true;
        Ok(bytes)
    }
}
#[cfg(test)]
mod tests;
