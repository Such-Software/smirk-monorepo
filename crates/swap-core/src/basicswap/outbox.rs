//! Encrypted, bounded persistence for unfunded request/ACK exchanges.
use rand_core::CryptoRngCore;
use super::{
    outbound::{public, xonly, Binding},
    Connect, Error, PreparedEnvelope, Result, MAX_EVENT_BYTES,
};
use k256::{SecretKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::future::Future;
use zeroize::Zeroizing;

// Stock277 mainnet Particl messaging-address namespace, not a daemon or funding address.
#[cfg(any(feature = "basicswap-own-offer", feature = "basicswap-owned-follower"))]
pub(in crate::basicswap) const MAINNET_MESSAGING_ADDRESS_PREFIX: u8 = 56;
#[cfg(any(feature = "basicswap-own-offer", feature = "basicswap-owned-follower"))]
pub(in crate::basicswap) fn checked_mainnet_connection(
    received: &super::ReceivedMessage,
    now: u64,
) -> Result<super::messages::CheckedConnect> {
    super::messages::CheckedConnect::from_received(received, MAINNET_MESSAGING_ADDRESS_PREFIX, now)
}

pub const MAX_SESSIONS: usize = 16;
pub const MAX_ATTEMPTS: u8 = 8;
pub use super::checkpoint::MAX_CHECKPOINT_BYTES;
const HEADER: &[u8] = b"smirk-basicswap-outbox-v1";
#[cfg(feature = "basicswap-own-offer")]
#[allow(dead_code)] // Closed private maker prerequisite, no application caller.
pub(super) mod owned_offer;
#[cfg(feature = "basicswap-owned-follower")]
pub(super) mod owned_requester;
#[cfg(feature = "basicswap-owned-reverse")]
pub(super) mod reverse_requester;
#[cfg(feature = "basicswap-own-offer")]
use owned_offer::OwnerFormat;

/// Implementations must atomically compare the current ciphertext digest and
/// durably replace it. A success includes data and directory/transaction commit.
/// Read failures must never be translated into an absent checkpoint. An error
/// may mean a write committed; callers must reload before any further delivery.
/// Cancellation while awaiting replacement also requires reload.
/// Browser adapters require a transactional store, not best-effort preferences.
pub trait CheckpointStore {
    fn load(&mut self) -> impl Future<Output = Result<Option<Vec<u8>>>>;
    fn replace(
        &mut self,
        expected: Option<[u8; 32]>,
        ciphertext: &[u8],
    ) -> impl Future<Output = Result<()>>;
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    binding: Binding,
    messaging: Zeroizing<[u8; 32]>,
    route: Zeroizing<[u8; 32]>,
    event: String,
    event_id: [u8; 32],
    attempts: u8,
    next_attempt: u64,
    relay_accepted: bool,
    peer_key: Option<[u8; 32]>,
    #[cfg(feature = "basicswap-owned-reverse")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reverse_intent: Option<reverse_requester::ReverseIntentRecord>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    clock: u64,
    entries: Vec<Entry>,
}

/// Owns the caller-provided storage key. The stable, public scope identifies a
/// wallet/profile and network; using a different scope refuses restoration.
/// Neither this journal nor a filesystem lock protects against restored backups.
pub struct Outbox<S: CheckpointStore> {
    store: S,
    key: Zeroizing<[u8; 32]>,
    scope: [u8; 32],
    revision: Option<[u8; 32]>,
    state: State,
    poisoned: bool,
    #[cfg(feature = "basicswap-own-offer")]
    owner_format: OwnerFormat,
    #[cfg(feature = "basicswap-native-follower")]
    #[allow(dead_code)] // Closed private integration; application callers remain absent.
    protocol_pins: Vec<[u8; 32]>,
}

/// A retry reservation already committed to storage. A crash before publication
/// consumes an attempt. Publish only these bytes, before `deadline`.
pub struct Delivery {
    pub event_id: [u8; 32],
    pub bytes: Vec<u8>,
    pub deadline: u64,
}

/// Messaging credentials only. Spending keys and multiparty nonces are excluded.
pub struct SessionKeys {
    pub messaging: SecretKey,
    pub route: SecretKey,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionStatus {
    pub offer_id: [u8; 28],
    pub deadline: u64,
    pub remote_sender: [u8; 33],
    pub requested_key: Option<[u8; 32]>,
    pub attempts: u8,
    pub next_attempt: u64,
    pub relay_accepted: bool,
    /// Set only by a matching authenticated ACK, never by a relay receipt.
    pub peer_key: Option<[u8; 32]>,
    pub is_ack: bool,
}

fn digest(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}
fn associated_data(scope: &[u8; 32]) -> Vec<u8> {
    let mut aad = HEADER.to_vec();
    aad.extend_from_slice(scope);
    aad
}
fn codec_error(error: super::checkpoint::CodecError) -> Error {
    use super::checkpoint::CodecError;
    Error(match error {
        CodecError::Encoding => "outbox encoding failed or checkpoint exceeds size limit",
        CodecError::LengthOverflow => "outbox length overflow",
        CodecError::Entropy => "outbox entropy unavailable",
        CodecError::Encryption => "outbox encryption failed",
        CodecError::Length => "invalid outbox checkpoint length",
        CodecError::Authentication => "outbox authentication failed",
        CodecError::Decoding => "invalid outbox checkpoint",
    })
}
fn encode(
    state: &State,
    key: &[u8; 32],
    scope: &[u8; 32],
    rng: &mut impl CryptoRngCore,
) -> Result<Vec<u8>> {
    super::checkpoint::encode(state, key, &associated_data(scope), rng).map_err(codec_error)
}
fn decode(bytes: &[u8], key: &[u8; 32], scope: &[u8; 32]) -> Result<State> {
    let state: State =
        super::checkpoint::decode(bytes, key, &associated_data(scope)).map_err(codec_error)?;
    if state.entries.len() > MAX_SESSIONS {
        return Err(Error("outbox session limit exceeded"));
    }
    for (index, entry) in state.entries.iter().enumerate() {
        #[cfg(feature = "basicswap-owned-reverse")]
        if let Some(intent) = &entry.reverse_intent { intent.validate(entry, state.clock)?; }
        let messaging = SecretKey::from_slice(entry.messaging.as_ref())
            .map_err(|_| Error("invalid stored messaging key"))?;
        let route = SecretKey::from_slice(entry.route.as_ref())
            .map_err(|_| Error("invalid stored route key"))?;
        if public(&messaging).as_slice() != entry.binding.sender
            || xonly(&route) != entry.binding.route_key
            || xonly(&messaging) == xonly(&route)
            || entry.event.len() > MAX_EVENT_BYTES
            || entry.attempts > MAX_ATTEMPTS
            || entry.binding.sent >= entry.binding.deadline
            || state.entries[..index]
                .iter()
                .any(|old| old.event_id == entry.event_id)
        {
            return Err(Error("inconsistent outbox session"));
        }
    }
    Ok(state)
}

impl<S: CheckpointStore> Outbox<S> {
    /// Create once. Existing data is never overwritten by initialization.
    pub async fn create(
        mut store: S,
        key: Zeroizing<[u8; 32]>,
        scope: [u8; 32],
        now: u64,
        rng: &mut impl CryptoRngCore,
    ) -> Result<Self> {
        if store.load().await?.is_some() {
            return Err(Error("outbox already exists"));
        }
        let mut outbox = Self {
            store,
            key,
            scope,
            revision: None,
            state: State {
                clock: now,
                entries: Vec::new(),
            },
            poisoned: false,
            #[cfg(feature = "basicswap-own-offer")]
            owner_format: OwnerFormat::LegacyV1,
            #[cfg(feature = "basicswap-native-follower")]
#[allow(dead_code)] // Closed private integration; application callers remain absent.
            protocol_pins: Vec::new(),
        };
        outbox.persist(rng).await?;
        Ok(outbox)
    }
    /// Missing, damaged or unauthenticated data requires explicit recovery.
    pub async fn open(mut store: S, key: Zeroizing<[u8; 32]>, scope: [u8; 32]) -> Result<Self> {
        let bytes = store
            .load()
            .await?
            .ok_or(Error("outbox checkpoint is missing"))?;
        let state = decode(&bytes, &key, &scope)?;
        Ok(Self {
            store,
            key,
            scope,
            revision: Some(digest(&bytes)),
            state,
            poisoned: false,
            #[cfg(feature = "basicswap-own-offer")]
            owner_format: OwnerFormat::LegacyV1,
            #[cfg(feature = "basicswap-native-follower")]
#[allow(dead_code)] // Closed private integration; application callers remain absent.
            protocol_pins: Vec::new(),
        })
    }
    fn check(&self, now: u64) -> Result<()> {
        #[cfg(feature = "basicswap-own-offer")]
        if !matches!(self.owner_format, OwnerFormat::LegacyV1) {
            return Err(Error("owned offer cannot use legacy outbox authoring"));
        }
        #[cfg(feature = "basicswap-owned-reverse")]
        if self.state.entries.iter().any(|entry| entry.reverse_intent.is_some()) {
            return Err(Error("reverse intent cannot use legacy outbox authoring"));
        }
        if self.poisoned {
            return Err(Error("outbox write failed; reload required"));
        }
        if now < self.state.clock {
            return Err(Error("outbox clock moved backwards"));
        }
        Ok(())
    }
    async fn persist(&mut self, rng: &mut impl CryptoRngCore) -> Result<()> {
        self.poisoned = true;
        let bytes = encode(&self.state, &self.key, &self.scope, rng)?;
        self.store.replace(self.revision, &bytes).await?;
        self.revision = Some(digest(&bytes));
        self.poisoned = false;
        Ok(())
    }
    /// Commit exact signed bytes and their keys together. Re-enqueueing an event
    /// is idempotent and cannot reset its attempt budget or acknowledgment.
    pub async fn enqueue(
        &mut self,
        envelope: &PreparedEnvelope,
        keys: &SessionKeys,
        now: u64,
        rng: &mut impl CryptoRngCore,
    ) -> Result<[u8; 32]> {
        self.check(now)?;
        let binding = envelope
            .binding
            .as_ref()
            .ok_or(Error("outgoing connection binding is missing"))?;
        if public(&keys.messaging).as_slice() != binding.sender
            || xonly(&keys.route) != binding.route_key
        {
            return Err(Error("session keys differ from prepared connection"));
        }
        if now >= binding.deadline || binding.sent > now {
            return Err(Error("outgoing connection is not currently valid"));
        }
        let id = *envelope.event_id();
        if !self.state.entries.iter().any(|entry| entry.event_id == id) {
            if self
                .state
                .entries
                .iter()
                .any(|entry| entry.binding.route_key == binding.route_key)
            {
                return Err(Error(
                    "route key already belongs to another stored connection",
                ));
            }
            if self.state.entries.len() >= MAX_SESSIONS {
                return Err(Error("outbox session limit reached"));
            }
            let event = String::from_utf8(envelope.as_bytes().to_vec())
                .map_err(|_| Error("invalid outgoing event encoding"))?;
            self.state.entries.push(Entry {
                binding: binding.clone(),
                messaging: Zeroizing::new(keys.messaging.to_bytes().into()),
                route: Zeroizing::new(keys.route.to_bytes().into()),
                event,
                event_id: id,
                attempts: 0,
                next_attempt: now,
                relay_accepted: false,
                peer_key: None,
                #[cfg(feature = "basicswap-owned-reverse")]
                reverse_intent: None,
            });
        }
        self.state.clock = now;
        self.persist(rng).await?;
        Ok(id)
    }
    /// Reserve one due delivery durably before returning it. A relay acceptance
    /// stops ACK retries; a request waits for an authenticated peer ACK.
    pub async fn next_delivery(
        &mut self,
        now: u64,
        rng: &mut impl CryptoRngCore,
    ) -> Result<Option<Delivery>> {
        self.check(now)?;
        let index = self.state.entries.iter().position(|entry| {
            entry.attempts < MAX_ATTEMPTS
                && now < entry.binding.deadline
                && now >= entry.next_attempt
                && entry.peer_key.is_none()
                && !(entry.binding.requested_key.is_some() && entry.relay_accepted)
        });
        self.state.clock = now;
        if let Some(index) = index {
            let entry = &mut self.state.entries[index];
            entry.attempts += 1;
            entry.next_attempt = now.saturating_add(5 * (1u64 << (entry.attempts - 1)));
            self.persist(rng).await?;
            let entry = &self.state.entries[index];
            return Ok(Some(Delivery {
                event_id: entry.event_id,
                bytes: entry.event.as_bytes().to_vec(),
                deadline: entry.binding.deadline,
            }));
        }
        self.persist(rng).await?;
        Ok(None)
    }
    /// Call only for a positive receipt from a configured relay after publication.
    /// This receipt provides no evidence of peer consent or funding authority.
    pub async fn relay_accepted(
        &mut self,
        id: &[u8; 32],
        now: u64,
        rng: &mut impl CryptoRngCore,
    ) -> Result<()> {
        self.check(now)?;
        let entry = self.entry_mut(id)?;
        if entry.attempts == 0 {
            return Err(Error("relay receipt precedes delivery reservation"));
        }
        entry.relay_accepted = true;
        self.state.clock = now;
        self.persist(rng).await
    }
    pub async fn accept_ack(
        &mut self,
        id: &[u8; 32],
        ack: &Connect,
        now: u64,
        rng: &mut impl CryptoRngCore,
    ) -> Result<()> {
        self.check(now)?;
        let entry = self.entry_mut(id)?;
        let binding = &entry.binding;
        if entry.attempts == 0
            || binding.requested_key.is_some()
            || ack.offer_id != binding.offer_id
            || ack.sender.as_slice() != binding.recipient
            || ack.recipient.as_slice() != binding.sender
            || ack.requested_key != Some(binding.route_key)
            || now >= binding.deadline
            || now >= ack.expires
            || ack.sent > now
            || entry.peer_key.is_some_and(|key| key != ack.route_key)
        {
            return Err(Error("ACK does not match stored request"));
        }
        entry.peer_key = Some(ack.route_key);
        self.state.clock = now;
        self.persist(rng).await
    }
    fn entry_mut(&mut self, id: &[u8; 32]) -> Result<&mut Entry> {
        self.state
            .entries
            .iter_mut()
            .find(|entry| &entry.event_id == id)
            .ok_or(Error("outbox session is missing"))
    }
    fn entry(&self, id: &[u8; 32]) -> Result<&Entry> {
        self.check(self.state.clock)?;
        self.state
            .entries
            .iter()
            .find(|entry| &entry.event_id == id)
            .ok_or(Error("outbox session is missing"))
    }
    pub fn session_ids(&self) -> Result<Vec<[u8; 32]>> {
        self.check(self.state.clock)?;
        Ok(self
            .state
            .entries
            .iter()
            .map(|entry| entry.event_id)
            .collect())
    }
    pub fn status(&self, id: &[u8; 32]) -> Result<SessionStatus> {
        let e = self.entry(id)?;
        Ok(SessionStatus {
            offer_id: e.binding.offer_id,
            deadline: e.binding.deadline,
            remote_sender: e
                .binding
                .recipient
                .as_slice()
                .try_into()
                .map_err(|_| Error("invalid stored peer identity"))?,
            requested_key: e.binding.requested_key,
            attempts: e.attempts,
            next_attempt: e.next_attempt,
            relay_accepted: e.relay_accepted,
            peer_key: e.peer_key,
            is_ack: e.binding.requested_key.is_some(),
        })
    }
    pub fn session_keys(&self, id: &[u8; 32]) -> Result<SessionKeys> {
        #[cfg(feature = "basicswap-native-follower")]
        #[allow(dead_code)]
        // Closed private integration; application callers remain absent.
        if self.protocol_pins.contains(id) {
            return Err(Error("protocol connection keys cannot be exported"));
        }
        let e = self.entry(id)?;
        Ok(SessionKeys {
            messaging: SecretKey::from_slice(e.messaging.as_ref())
                .map_err(|_| Error("invalid stored messaging key"))?,
            route: SecretKey::from_slice(e.route.as_ref())
                .map_err(|_| Error("invalid stored route key"))?,
        })
    }
    /// Delete only expired, unfunded handshakes. Live records, including those
    /// with exhausted retries, retain their keys and deduplication state.
    pub async fn prune_expired(&mut self, now: u64, rng: &mut impl CryptoRngCore) -> Result<()> {
        self.check(now)?;
        #[cfg(feature = "basicswap-native-follower")]
        #[allow(dead_code)]
        // Closed private integration; application callers remain absent.
        if !self.protocol_pins.is_empty() {
            return Err(Error("protocol connection is pinned"));
        }
        self.state
            .entries
            .retain(|entry| now < entry.binding.deadline);
        self.state.clock = now;
        self.persist(rng).await
    }
}

#[cfg(test)]
mod tests;

#[cfg(feature = "basicswap-native-follower")]
#[allow(dead_code)] // Closed private integration; application callers remain absent.
pub(super) struct CommittedConnection {
    pub(super) binding: Binding,
    pub(super) scope: [u8; 32],
    pub(super) event_id: [u8; 32],
    pub(super) offer_event: [u8; 32],
    pub(super) terms: super::Offer,
}
#[cfg(feature = "basicswap-native-follower")]
#[allow(dead_code)] // Closed private integration; application callers remain absent.
impl<S: CheckpointStore> Outbox<S> {
    pub(super) async fn enqueue_checked_connection(
        &mut self,
        envelope: &PreparedEnvelope,
        keys: SessionKeys,
        offer: &super::messages::CheckedOffer,
        now: u64,
        rng: &mut impl CryptoRngCore,
    ) -> Result<CommittedConnection> {
        let b = envelope
            .binding
            .as_ref()
            .ok_or(Error("checked request binding missing"))?;
        if b.requested_key.is_some()
            || b.offer_id != offer.advertisement.id
            || b.recipient.as_slice() != offer.advertisement.sender
            || envelope.request_terms
                != Some((
                    offer.advertisement.terms.amount_from,
                    offer.advertisement.terms.amount_to,
                ))
        {
            return Err(Error("checked request differs from authenticated offer"));
        }
        let event_id = self.enqueue(envelope, &keys, now, rng).await?;
        self.verify_protocol_checkpoint().await?;
        let e = self.entry(&event_id)?;
        if e.event.as_bytes() != envelope.as_bytes() {
            self.poisoned = true;
            return Err(Error("checked request readback differs"));
        }
        Ok(CommittedConnection {
            binding: e.binding.clone(),
            scope: self.scope,
            event_id,
            offer_event: offer.event_id,
            terms: offer.advertisement.terms.clone(),
        })
    }
    async fn verify_protocol_checkpoint(&mut self) -> Result<()> {
        self.poisoned = true;
        let raw = self
            .store
            .load()
            .await?
            .ok_or(Error("protocol outbox checkpoint missing"))?;
        if Some(digest(&raw)) != self.revision {
            return Err(Error("protocol outbox readback differs"));
        }
        let restored = decode(&raw, &self.key, &self.scope)?;
        // Equality of exact authenticated bytes binds all retained fields.
        if restored.entries.len() != self.state.entries.len() || restored.clock != self.state.clock
        {
            return Err(Error("protocol outbox state differs"));
        }
        self.poisoned = false;
        Ok(())
    }
    pub(super) async fn pin_protocol_connection(
        mut self,
        request: &CommittedConnection,
        admission: &super::protocol_vault_async::admission::AdmittedPreBid,
        now: u64,
    ) -> Result<ProtocolOutbox<S>> {
        self.check(now)?;
        self.verify_protocol_checkpoint().await?;
        let r = &admission.route;
        let e = self.entry(&request.event_id)?;
        if request.event_id != r.connection
            || self.scope != r.scope
            || request.scope != r.scope
            || e.peer_key != Some(r.remote_route)
            || e.binding.route_key != r.local_route
            || e.binding.sender.as_slice() != r.local
            || e.binding.recipient.as_slice() != r.remote
            || now >= r.deadline
        {
            return Err(Error("protocol pin transcript differs"));
        }
        let entry_identity=protocol_entry_identity(e)?;
        self.protocol_pins.push(request.event_id);
        Ok(ProtocolOutbox {
            outbox: self,
            connection: r.connection,
            session: admission.session.digest(),
            remote: r.remote,
            local_route: r.local_route,
            deadline: r.deadline,
            active_until: admission.active_policy().map(super::protocol_vault_async::admission::ActiveFollowerPolicy::until),
            entry_identity,
        })
    }
}
#[cfg(feature = "basicswap-native-follower")]
#[allow(dead_code)] // Closed private integration; application callers remain absent.
pub(super) struct ProtocolOutbox<S: CheckpointStore> {
    outbox: Outbox<S>,
    connection: [u8; 32],
    session: [u8; 32],
    remote: [u8; 33],
    local_route: [u8; 32],
    deadline: u64,
    active_until: Option<u64>,
    entry_identity: [u8;32],
}
#[cfg(feature = "basicswap-native-follower")]
fn protocol_entry_identity(entry:&Entry)->Result<[u8;32]> {
    let bytes=Zeroizing::new(serde_json::to_vec(entry).map_err(|_|Error("protocol entry encoding differs"))?);
    Ok(digest(&bytes))
}
#[cfg(feature = "basicswap-native-follower")]
#[allow(dead_code)] // Closed private integration; application callers remain absent.
impl<S: CheckpointStore> ProtocolOutbox<S> {
    #[cfg(feature="basicswap-owned-follower")]
    fn stored_entry(&self,original:&super::protocol_vault_async::admission::AdmittedPreBid)->Result<&Entry>{
        let route=&original.route;let session=&original.session;
        if self.session!=session.digest() || self.connection!=route.connection || self.outbox.scope!=route.scope
            || self.deadline!=route.deadline || self.active_until!=original.active_policy().map(super::protocol_vault_async::admission::ActiveFollowerPolicy::until)
            || self.remote!=route.remote || self.local_route!=route.local_route
            || !self.outbox.protocol_pins.contains(&self.connection)
            || route.local!=session.follower_messaging || route.remote!=session.leader_messaging
            || route.remote_route!=session.leader_route || route.local_route!=session.follower_route {
            return Err(Error("stored follower messaging context differs"));
        }
        let entry=self.outbox.entry(&self.connection)?;
        if protocol_entry_identity(entry)?!=self.entry_identity || entry.binding.sender.as_slice()!=route.local || entry.binding.recipient.as_slice()!=route.remote
            || entry.binding.route_key!=route.local_route || entry.peer_key!=Some(route.remote_route) {
            return Err(Error("stored follower messaging entry differs"));
        }
        Ok(entry)
    }
    fn guarded_entry(&self, session: [u8; 32], now: u64) -> Result<&Entry> {
        self.guarded_until(session,now,self.deadline)
    }
    fn guarded_continuation_entry(&self,session:[u8;32],now:u64)->Result<&Entry> {
        self.guarded_until(session,now,self.active_until.unwrap_or(self.deadline))
    }
    fn guarded_until(&self,session:[u8;32],now:u64,deadline:u64)->Result<&Entry> {
        self.outbox.check(now)?;
        if session != self.session
            || now >= deadline
            || !self.outbox.protocol_pins.contains(&self.connection)
        {
            return Err(Error("protocol messaging pin expired or changed"));
        }
        let e = self.outbox.entry(&self.connection)?;
        if protocol_entry_identity(e)? != self.entry_identity || e.binding.route_key != self.local_route || e.binding.recipient.as_slice() != self.remote
        {
            return Err(Error("protocol messaging identity changed"));
        }
        Ok(e)
    }
}
#[cfg(feature = "basicswap-native-follower")]
#[allow(dead_code)] // Closed private integration; application callers remain absent.
impl<S: CheckpointStore> super::protocol_vault_async::materializer::sealed::Sealed
    for ProtocolOutbox<S>
{
}
#[cfg(feature = "basicswap-native-follower")]
#[allow(dead_code)] // Closed private integration; application callers remain absent.
impl<S: CheckpointStore> super::protocol_vault_async::materializer::ProtocolMessaging
    for ProtocolOutbox<S>
{
    #[cfg(all(test,feature="basicswap-owned-follower"))]
    fn test_signed_refund_header(&self,original:&super::protocol_vault_async::admission::AdmittedPreBid,bytes:&[u8],variant:u8)->Result<Vec<u8>> {
        use base64::Engine;
        let entry=self.stored_entry(original)?;
        let key=SecretKey::from_slice(entry.route.as_ref()).map_err(|_|Error("stored route key invalid"))?;
        let mut event:super::envelope::Event=serde_json::from_slice(bytes).map_err(|_|Error("fixture event invalid"))?;
        let mut data=base64::engine::general_purpose::STANDARD.decode(&event.content).map_err(|_|Error("fixture content invalid"))?;
        match variant {0=>data[11]^=1,1=>data[19]^=1,2=>data[8]^=1,3=>data[104]^=1,4=>data[108]^=1,_=>return Err(Error("fixture header variant invalid"))}
        event.content=base64::engine::general_purpose::STANDARD.encode(&data);
        let digest=super::envelope::event_digest(&event)?;
        let bytes=Zeroizing::new(key.to_bytes());
        let signer=k256::schnorr::SigningKey::from_bytes(&bytes).map_err(|_|Error("fixture route key invalid"))?;
        event.id=hex::encode(digest);event.sig=hex::encode(signer.sign_raw(&digest,&[0;32]).map_err(|_|Error("fixture event signing failed"))?.to_bytes());
        serde_json::to_vec(&event).map_err(|_|Error("fixture event encoding failed"))
    }
    #[cfg(feature="basicswap-owned-follower")]
    fn verify_stored_refund_parent(&self,original:&super::protocol_vault_async::admission::AdmittedPreBid,bytes:&[u8],instant:u64)->Result<super::negotiation::AuthenticatedNegotiation>{
        let entry=self.stored_entry(original)?;let key=SecretKey::from_slice(entry.messaging.as_ref()).map_err(|_|Error("stored messaging key invalid"))?;
        super::negotiation::receive_negotiation(bytes,&key,instant)
    }
    #[cfg(feature="basicswap-owned-follower")]
    fn verify_stored_lock_spend(&self,original:&super::protocol_vault_async::admission::AdmittedPreBid,bytes:&[u8],instant:u64)->Result<super::envelope::Authenticated<super::lock_spend_messages::LockSpendMessage>>{
        let entry=self.stored_entry(original)?;let key=SecretKey::from_slice(entry.messaging.as_ref()).map_err(|_|Error("stored messaging key invalid"))?;
        super::envelope::receive_with(bytes,&key,instant,super::lock_spend_messages::LockSpendMessage::decode)
    }
    #[cfg(feature="basicswap-owned-follower")]
    fn verify_stored_release(&self,original:&super::protocol_vault_async::admission::AdmittedPreBid,bytes:&[u8],instant:u64)->Result<super::envelope::Authenticated<super::release_messages::LockReleaseMessage>>{
        let entry=self.stored_entry(original)?;let key=SecretKey::from_slice(entry.messaging.as_ref()).map_err(|_|Error("stored messaging key invalid"))?;
        super::envelope::receive_with(bytes,&key,instant,super::release_messages::LockReleaseMessage::decode)
    }
    #[cfg(feature = "basicswap-owned-follower")]
    fn receive_release(&mut self,session:[u8;32],bytes:&[u8],now:u64)->Result<super::envelope::Authenticated<super::release_messages::LockReleaseMessage>> {
        let result=(||{let e=self.guarded_continuation_entry(session,now)?;
            let key=SecretKey::from_slice(e.messaging.as_ref()).map_err(|_|Error("stored messaging key invalid"))?;
            super::envelope::receive_with(bytes,&key,now,super::release_messages::LockReleaseMessage::decode)
        })();self.guarded_continuation_entry(session,now)?;result
    }
    #[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
    fn receive_lock_spend(
        &mut self,
        session: [u8; 32],
        bytes: &[u8],
        now: u64,
    ) -> Result<super::envelope::Authenticated<super::lock_spend_messages::LockSpendMessage>> {
        let result = (|| {
            let e = self.guarded_continuation_entry(session, now)?;
            let key = SecretKey::from_slice(e.messaging.as_ref())
                .map_err(|_| Error("stored messaging key invalid"))?;
            super::envelope::receive_with(
                bytes,
                &key,
                now,
                super::lock_spend_messages::LockSpendMessage::decode,
            )
        })();
        self.guarded_continuation_entry(session, now)?;
        result
    }
    #[cfg(feature = "basicswap-native-refund")]
    fn guard_refund(&self, session: [u8; 32], now: u64) -> Result<()> {
        self.guarded_continuation_entry(session, now).map(|_| ())
    }
    #[cfg(feature = "basicswap-native-refund")]
    fn receive_refund_parent(
        &mut self,
        session: [u8; 32],
        bytes: &[u8],
        now: u64,
    ) -> Result<super::negotiation::AuthenticatedNegotiation> {
        let e = self.guarded_entry(session, now)?;
        let key = SecretKey::from_slice(e.messaging.as_ref())
            .map_err(|_| Error("stored messaging key invalid"))?;
        let parent = super::negotiation::receive_negotiation(bytes, &key, now)?;
        match parent.payload() {
            super::negotiation::NegotiationPayload::Accept(_) => Ok(parent),
            super::negotiation::NegotiationPayload::Split(s) if s.subtype == 2 => Ok(parent),
            _ => Err(Error("refund admission requires Accept or subtype-2 Split")),
        }
    }
    #[cfg(feature = "basicswap-native-refund")]
    fn prepare_refund(
        &mut self,
        request: &super::protocol_vault_async::refund_materializer::ReservedRefundEnvelope,
        now: u64,
        rng: &mut dyn CryptoRngCore,
    ) -> Result<super::MessageDraft> {
        let e = self.guarded_entry(request.session(), now)?;
        if request.sent() > now
            || request.sent() >= request.deadline()
            || request.deadline() > self.deadline
            || request.valid_until() != self.active_until.unwrap_or(request.deadline())
            || request.ttl() != if self.active_until.is_some() { super::protocol_vault_async::ACTIVE_BID_MESSAGE_TTL_SECONDS } else { 3600 }
        {
            return Err(Error("refund envelope time differs"));
        }
        let messaging = SecretKey::from_slice(e.messaging.as_ref())
            .map_err(|_| Error("stored messaging key invalid"))?;
        let route = SecretKey::from_slice(e.route.as_ref())
            .map_err(|_| Error("stored route key invalid"))?;
        let recipient = k256::PublicKey::from_sec1_bytes(&self.remote)
            .map_err(|_| Error("stored peer key invalid"))?;
        let context = super::MessageContext {
            sender: &messaging,
            event_signer: &route,
            recipient: &recipient,
            address_prefix: 118,
            sent: request.sent(),
            ttl_seconds: request.ttl(),
        };
        let mut draft = super::outbound::encrypt_refund(
            request,
            &context,
            &mut super::protocol_vault_async::materializer::BorrowedRng(rng),
        )?;
        draft.valid_until = draft.valid_until.min(request.valid_until());
        Ok(draft)
    }
    fn prepare(
        &mut self,
        request: &super::protocol_vault_async::materializer::ReservedProtocolEnvelope,
        now: u64,
        rng: &mut dyn CryptoRngCore,
    ) -> Result<super::MessageDraft> {
        let e = self.guarded_entry(request.session(), now)?;
        if request.sent() > now || request.sent() >= self.deadline {
            return Err(Error("reserved protocol timestamp differs"));
        }
        let messaging = SecretKey::from_slice(e.messaging.as_ref())
            .map_err(|_| Error("stored messaging key invalid"))?;
        let route = SecretKey::from_slice(e.route.as_ref())
            .map_err(|_| Error("stored route key invalid"))?;
        let recipient = k256::PublicKey::from_sec1_bytes(&self.remote)
            .map_err(|_| Error("stored peer key invalid"))?;
        let context = super::MessageContext {
            sender: &messaging,
            event_signer: &route,
            recipient: &recipient,
            address_prefix: 118,
            sent: request.sent(),
            ttl_seconds: 3600,
        };
        let mut rng = super::protocol_vault_async::materializer::BorrowedRng(rng);
        let mut draft = super::outbound::encrypt_protocol(request, &context, &mut rng)?;
        draft.valid_until = draft.valid_until.min(self.deadline);
        Ok(draft)
    }
    fn finish(
        &mut self,
        session: [u8; 32],
        draft: super::MessageDraft,
        now: u64,
        rng: &mut dyn CryptoRngCore,
    ) -> Result<PreparedEnvelope> {
        let e = self.guarded_entry(session, now)?;
        let route = SecretKey::from_slice(e.route.as_ref())
            .map_err(|_| Error("stored route key invalid"))?;
        draft.finish(
            &route,
            now,
            &mut super::protocol_vault_async::materializer::BorrowedRng(rng),
        )
    }
}

/// Capsule-only messaging custody, captured from the actual acknowledged entry.
#[cfg(feature="basicswap-owned-follower-recovery")]
#[derive(Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::basicswap) struct RecoveryMessagingRecord {
    #[cfg(feature="basicswap-owned-reverse")]
    #[serde(default,skip_serializing_if="Option::is_none")]
    reverse_codec:Option<String>,
    #[serde(with="super::protocol_vault_async::follower_recovery::sealed_bytes")]
    entry:Zeroizing<Vec<u8>>,
    #[serde(with="super::protocol_vault_async::follower_recovery::sealed_bytes")]
    checkpoint_raw:Zeroizing<Vec<u8>>,
    identity:[u8;32], checkpoint:[u8;32], session:[u8;32], scope:[u8;32], connection:[u8;32],
}
#[cfg(feature="basicswap-owned-follower-recovery")]
impl<S:CheckpointStore> ProtocolOutbox<S> {
    pub(super) async fn capture_recovery(&mut self,original:&super::protocol_vault_async::admission::AdmittedPreBid)->Result<RecoveryMessagingRecord>{
        self.outbox.verify_protocol_checkpoint().await?;
        let raw=self.outbox.store.load().await?.ok_or(Error("recovery requester checkpoint missing"))?;
        if Some(digest(&raw))!=self.outbox.revision{self.outbox.poisoned=true;return Err(Error("recovery requester readback changed"));}
        let e=self.stored_entry(original)?;
        Ok(RecoveryMessagingRecord{
            #[cfg(feature="basicswap-owned-reverse")] reverse_codec:None,
            entry:Zeroizing::new(serde_json::to_vec(e).map_err(|_|Error("recovery messaging encoding"))?),
            checkpoint_raw:Zeroizing::new(raw),identity:self.entry_identity,checkpoint:self.outbox.revision.ok_or(Error("recovery original checkpoint missing"))?,session:self.session,scope:self.outbox.scope,connection:self.connection})
    }
}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(in crate::basicswap) struct RecoveryMessaging<'a> { record:&'a RecoveryMessagingRecord, entry:RecoveryMessagingEntry }
#[cfg(feature="basicswap-owned-follower-recovery")]
enum RecoveryMessagingEntry {
    Forward(Box<Entry>),
    #[cfg(feature="basicswap-owned-reverse")]
    Reverse(Box<owned_offer::reverse::HistoricalReverse>),
}
#[cfg(feature="basicswap-owned-follower-recovery")]
impl RecoveryMessagingRecord {
    pub(in crate::basicswap) fn restore(&self,original:&super::protocol_vault_async::admission::AdmittedPreBid)->Result<RecoveryMessaging<'_>>{
        if self.entry.is_empty() || self.entry.len()>256*1024{return Err(Error("recovery messaging bounds"));}
        #[cfg(feature="basicswap-owned-reverse")]
        if let Some(codec)=&self.reverse_codec {
            if codec!="reverse-maker-follower-messaging-v1" {return Err(Error("reverse recovery messaging codec differs"));}
            let entry=owned_offer::reverse::HistoricalReverse::restore(&self.entry,original,self.identity)?;
            let out=RecoveryMessaging {record:self,entry:RecoveryMessagingEntry::Reverse(Box::new(entry))};
            out.messaging_key(original)?;return Ok(out);
        }
        if original.reverse_bid().is_some() {return Err(Error("recovery messaging direction differs"));}
        let entry:Entry=serde_json::from_slice(&self.entry).map_err(|_|Error("recovery messaging decoding"))?;
        let out=RecoveryMessaging{record:self,entry:RecoveryMessagingEntry::Forward(Box::new(entry))};out.messaging_key(original)?;Ok(out)
    }
}
#[cfg(feature="basicswap-owned-follower-recovery")]
impl RecoveryMessaging<'_> {
    fn messaging_key(&self,a:&super::protocol_vault_async::admission::AdmittedPreBid)->Result<SecretKey>{
        let r=&a.route;let s=&a.session;
        if self.record.session!=s.digest() || self.record.scope!=r.scope || self.record.connection!=r.connection {
            return Err(Error("recovery original messaging differs"));
        }
        // Reverse recovery uses a distinct authenticated original entry.
        #[cfg_attr(not(feature="basicswap-owned-reverse"),allow(clippy::infallible_destructuring_match))]
        let e=match &self.entry {
            RecoveryMessagingEntry::Forward(e)=>e,
            #[cfg(feature="basicswap-owned-reverse")]
            RecoveryMessagingEntry::Reverse(e)=>return e.messaging_key(a),
        };
        if self.record.session!=s.digest() || self.record.scope!=r.scope || self.record.connection!=r.connection
            || protocol_entry_identity(e)?!=self.record.identity || e.event_id!=r.connection
            || e.binding.sender!=r.local || e.binding.recipient!=r.remote || e.binding.route_key!=r.local_route
            || e.peer_key!=Some(r.remote_route) || s.leader_messaging!=r.remote || s.follower_messaging!=r.local
            || s.leader_route!=r.remote_route || s.follower_route!=r.local_route
            || public(&SecretKey::from_slice(e.messaging.as_ref()).map_err(|_|Error("recovery messaging key"))?).as_slice()!=r.local
            || xonly(&SecretKey::from_slice(e.route.as_ref()).map_err(|_|Error("recovery route key"))?)!=r.local_route {
            return Err(Error("recovery original messaging differs"));
        }SecretKey::from_slice(e.messaging.as_ref()).map_err(|_|Error("recovery messaging key"))
    }
}
#[cfg(feature="basicswap-owned-follower-recovery")]
impl super::protocol_vault_async::materializer::sealed::Sealed for RecoveryMessaging<'_> {}
#[cfg(feature="basicswap-owned-follower-recovery")]
impl super::protocol_vault_async::materializer::ProtocolMessaging for RecoveryMessaging<'_> {
    fn verify_stored_refund_parent(&self,a:&super::protocol_vault_async::admission::AdmittedPreBid,b:&[u8],t:u64)->Result<super::negotiation::AuthenticatedNegotiation>{
        let k=self.messaging_key(a)?;
        super::negotiation::receive_negotiation(b,&k,t)
    }
    fn verify_stored_lock_spend(&self,a:&super::protocol_vault_async::admission::AdmittedPreBid,b:&[u8],t:u64)->Result<super::envelope::Authenticated<super::lock_spend_messages::LockSpendMessage>>{
        let k=self.messaging_key(a)?;
        super::envelope::receive_with(b,&k,t,super::lock_spend_messages::LockSpendMessage::decode)
    }
    fn verify_stored_release(&self,a:&super::protocol_vault_async::admission::AdmittedPreBid,b:&[u8],t:u64)->Result<super::envelope::Authenticated<super::release_messages::LockReleaseMessage>>{
        let k=self.messaging_key(a)?;
        super::envelope::receive_with(b,&k,t,super::release_messages::LockReleaseMessage::decode)
    }
    fn receive_release(&mut self,_s:[u8;32],_b:&[u8],_t:u64)->Result<super::envelope::Authenticated<super::release_messages::LockReleaseMessage>>{Err(Error("recovery messaging is historical only"))}
    fn receive_lock_spend(&mut self,_s:[u8;32],_b:&[u8],_t:u64)->Result<super::envelope::Authenticated<super::lock_spend_messages::LockSpendMessage>>{Err(Error("recovery messaging is historical only"))}
    fn receive_refund_parent(&mut self,_s:[u8;32],_b:&[u8],_t:u64)->Result<super::negotiation::AuthenticatedNegotiation>{Err(Error("recovery cannot admit a refund"))}
    fn guard_refund(&self,_s:[u8;32],_t:u64)->Result<()>{Err(Error("recovery cannot author MSG3"))}
    fn prepare_refund(&mut self,_r:&super::protocol_vault_async::refund_materializer::ReservedRefundEnvelope,_t:u64,_rng:&mut dyn CryptoRngCore)->Result<super::MessageDraft>{Err(Error("recovery cannot author MSG3"))}
    fn prepare(&mut self,_r:&super::protocol_vault_async::materializer::ReservedProtocolEnvelope,_t:u64,_rng:&mut dyn CryptoRngCore)->Result<super::MessageDraft>{Err(Error("recovery cannot author a Bid"))}
    fn finish(&mut self,_s:[u8;32],_d:super::MessageDraft,_t:u64,_rng:&mut dyn CryptoRngCore)->Result<PreparedEnvelope>{Err(Error("recovery cannot finish a protocol frame"))}
}

#[cfg(feature="basicswap-owned-follower-recovery")]
impl RecoveryMessagingRecord {
    pub(in crate::basicswap) fn authenticate_current(&self,raw:&[u8],key:&[u8;32],a:&super::protocol_vault_async::admission::AdmittedPreBid)->Result<()>{
        if digest(raw)!=self.checkpoint || raw!=self.checkpoint_raw.as_slice(){return Err(Error("recovery requester checkpoint changed"));}
        #[cfg(feature="basicswap-owned-reverse")]
        if self.reverse_codec.is_some() {
            owned_offer::reverse::authenticate_historical(raw,key,&self.scope,&self.entry)?;
            self.restore(a)?;return Ok(());
        }
        let state=decode(raw,key,&self.scope)?;let entry=state.entries.iter().find(|e|e.event_id==self.connection).ok_or(Error("recovery requester entry missing"))?;
        if protocol_entry_identity(entry)?!=self.identity{return Err(Error("recovery requester entry changed"));}self.restore(a)?;Ok(())
    }
}

#[cfg(feature="basicswap-owned-follower-recovery")]
impl RecoveryMessagingRecord{
    pub(in crate::basicswap) fn authenticate_archived(&self,key:&[u8;32],a:&super::protocol_vault_async::admission::AdmittedPreBid)->Result<()>{self.authenticate_current(&self.checkpoint_raw,key,a)}
}
