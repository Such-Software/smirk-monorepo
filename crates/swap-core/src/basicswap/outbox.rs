//! Encrypted, bounded persistence for unfunded request/ACK exchanges.
use super::{
    outbound::{public, xonly, Binding},
    Connect, Error, PreparedEnvelope, Result, MAX_EVENT_BYTES,
};
use k256::{elliptic_curve::rand_core::CryptoRngCore, SecretKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::future::Future;
use zeroize::Zeroizing;

pub const MAX_SESSIONS: usize = 16;
pub const MAX_ATTEMPTS: u8 = 8;
pub use super::checkpoint::MAX_CHECKPOINT_BYTES;
const HEADER: &[u8] = b"smirk-basicswap-outbox-v1";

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
        })
    }
    fn check(&self, now: u64) -> Result<()> {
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
        self.state
            .entries
            .retain(|entry| now < entry.binding.deadline);
        self.state.clock = now;
        self.persist(rng).await
    }
}

#[cfg(test)]
mod tests;
