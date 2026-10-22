//! Inert encrypted effect records. No operation grants dispatch or spending authority.
use super::{checkpoint, outbox::CheckpointStore, Error, Result};
use k256::elliptic_curve::rand_core::CryptoRngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub type Scope = [u8; 32];
pub type RecordId = [u8; 32];
pub type SlotId = [u8; 32];
pub type EffectId = [u8; 32];
pub const MAX_TRANSCRIPT_BYTES: usize = 256 * 1024;
pub const MAX_EFFECT_BYTES: usize = 128 * 1024;
pub const MAX_RECEIPT_BYTES: usize = 4 * 1024;
pub const MAX_EFFECTS: usize = 32;
pub const MAX_AGGREGATE_BYTES: usize = 384 * 1024;
const HEADER: &[u8] = b"smirk-basicswap-effect-journal-v1\0";

/// Caller-owned public binding. These fields assert no protocol validation.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExpectedContext {
    pub scope: Scope,
    pub record_id: RecordId,
    pub transcript_digest: [u8; 32],
}

/// Metadata only; neither variant validates bytes or authorizes their use.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum EffectKind {
    PeerMessage,
    Transaction,
}
impl EffectKind {
    fn tag(self) -> u8 {
        match self {
            Self::PeerMessage => 1,
            Self::Transaction => 2,
        }
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Authoring,
    RecoveryOnly,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    slot_id: SlotId,
    kind: EffectKind,
    effect_id: EffectId,
    bytes: Zeroizing<Vec<u8>>,
    reported_receipt: Option<Zeroizing<Vec<u8>>>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    version: u8,
    context: ExpectedContext,
    transcript: Zeroizing<Vec<u8>>,
    entries: Vec<Entry>,
}

/// An owned inert copy, potentially stale immediately. It cannot be revoked and
/// provides no current-store freshness, chain evidence or dispatch permission.
pub struct EffectSnapshot {
    pub slot_id: SlotId,
    pub kind: EffectKind,
    pub effect_id: EffectId,
    pub bytes: Zeroizing<Vec<u8>>,
    pub reported_receipt: Option<Zeroizing<Vec<u8>>>,
}
pub struct JournalSnapshot {
    pub context: ExpectedContext,
    pub mode: Mode,
    pub transcript: Zeroizing<Vec<u8>>,
    pub effects: Vec<EffectSnapshot>,
}

/// A separate checkpoint store is required for each wallet/network scope and
/// record. At-rest authentication does not detect an authentic older backup.
/// Every reopened handle is permanently RecoveryOnly, even for current bytes.
pub struct EffectJournal<S: CheckpointStore> {
    store: S,
    key: Zeroizing<[u8; 32]>,
    revision: Option<[u8; 32]>,
    state: State,
    mode: Mode,
    poisoned: bool,
}

fn hash(parts: &[&[u8]]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    hasher.finalize().into()
}
fn length(bytes: &[u8]) -> [u8; 8] {
    u64::try_from(bytes.len())
        .expect("bounded length fits u64")
        .to_be_bytes()
}
fn bounded(bytes: &[u8], maximum: usize) -> Result<()> {
    if bytes.is_empty() || bytes.len() > maximum {
        return Err(Error(
            "effect journal byte length is empty or exceeds its bound",
        ));
    }
    Ok(())
}
/// Derive a binding from public transcript bytes without validating negotiation.
pub fn expected_context(
    scope: Scope,
    record_id: RecordId,
    transcript: &[u8],
) -> Result<ExpectedContext> {
    bounded(transcript, MAX_TRANSCRIPT_BYTES)?;
    Ok(ExpectedContext {
        scope,
        record_id,
        transcript_digest: hash(&[
            b"smirk-basicswap-effect-transcript-v1\0",
            &length(transcript),
            transcript,
        ]),
    })
}
/// A deterministic locator only. The adapter still must provide a separate
/// namespace and atomic store; this value confers no exclusivity or authority.
pub fn checkpoint_namespace(scope: &Scope, record_id: &RecordId) -> [u8; 32] {
    hash(&[b"smirk-basicswap-effect-store-v1\0", scope, record_id])
}
fn context_id(context: &ExpectedContext) -> [u8; 32] {
    hash(&[
        b"smirk-basicswap-effect-context-v1\0",
        &context.scope,
        &context.record_id,
        &context.transcript_digest,
    ])
}
fn effect_id(context: &ExpectedContext, slot: &SlotId, kind: EffectKind, bytes: &[u8]) -> EffectId {
    hash(&[
        b"smirk-basicswap-effect-id-v1\0",
        &context_id(context),
        slot,
        &[kind.tag()],
        &length(bytes),
        bytes,
    ])
}
fn associated_data(context: &ExpectedContext) -> Vec<u8> {
    let mut aad = HEADER.to_vec();
    aad.extend_from_slice(&context_id(context));
    aad
}
fn codec_error(error: checkpoint::CodecError) -> Error {
    use checkpoint::CodecError;
    Error(match error {
        CodecError::Encoding => "effect journal encoding failed or checkpoint exceeds size limit",
        CodecError::LengthOverflow => "effect journal length overflow",
        CodecError::Entropy => "effect journal entropy unavailable",
        CodecError::Encryption => "effect journal encryption failed",
        CodecError::Length => "invalid effect journal checkpoint length",
        CodecError::Authentication => "effect journal authentication failed",
        CodecError::Decoding => "invalid effect journal checkpoint",
    })
}
fn aggregate(state: &State) -> Result<usize> {
    let mut total = state.transcript.len();
    for entry in &state.entries {
        total = total
            .checked_add(entry.bytes.len())
            .and_then(|n| n.checked_add(entry.reported_receipt.as_ref().map_or(0, |r| r.len())))
            .ok_or(Error("effect journal aggregate length overflow"))?;
    }
    if total > MAX_AGGREGATE_BYTES {
        return Err(Error("effect journal aggregate byte limit exceeded"));
    }
    Ok(total)
}
fn validate(state: &State, expected: &ExpectedContext) -> Result<()> {
    if state.version != 1
        || state.context != *expected
        || expected_context(expected.scope, expected.record_id, &state.transcript)? != *expected
        || state.entries.len() > MAX_EFFECTS
    {
        return Err(Error(
            "effect journal context, version or entry bound differs",
        ));
    }
    for (index, entry) in state.entries.iter().enumerate() {
        bounded(&entry.bytes, MAX_EFFECT_BYTES)?;
        if let Some(receipt) = &entry.reported_receipt {
            bounded(receipt, MAX_RECEIPT_BYTES)?;
        }
        if entry.effect_id != effect_id(expected, &entry.slot_id, entry.kind, &entry.bytes)
            || state.entries[..index]
                .iter()
                .any(|old| old.slot_id == entry.slot_id || old.effect_id == entry.effect_id)
        {
            return Err(Error(
                "effect journal has inconsistent or duplicate effect identity",
            ));
        }
    }
    aggregate(state)?;
    Ok(())
}

impl<S: CheckpointStore> EffectJournal<S> {
    /// Explicit initialization only. Existing data, including corrupt data, refuses.
    pub async fn create(
        mut store: S,
        key: Zeroizing<[u8; 32]>,
        scope: Scope,
        record_id: RecordId,
        transcript: &[u8],
        rng: &mut impl CryptoRngCore,
    ) -> Result<Self> {
        let context = expected_context(scope, record_id, transcript)?;
        if store.load().await?.is_some() {
            return Err(Error("effect journal already exists"));
        }
        let mut journal = Self {
            store,
            key,
            revision: None,
            state: State {
                version: 1,
                context,
                transcript: Zeroizing::new(transcript.to_vec()),
                entries: Vec::new(),
            },
            mode: Mode::Authoring,
            poisoned: true,
        };
        journal.persist(rng).await?;
        Ok(journal)
    }
    /// Authenticate against externally retained context. Never enables authoring.
    pub async fn open_recovery(
        mut store: S,
        key: Zeroizing<[u8; 32]>,
        expected: ExpectedContext,
    ) -> Result<Self> {
        let bytes = store
            .load()
            .await?
            .ok_or(Error("effect journal checkpoint is missing"))?;
        let state: State =
            checkpoint::decode(&bytes, &key, &associated_data(&expected)).map_err(codec_error)?;
        validate(&state, &expected)?;
        Ok(Self {
            store,
            key,
            revision: Some(hash(&[&bytes])),
            state,
            mode: Mode::RecoveryOnly,
            poisoned: false,
        })
    }
    fn check(&self) -> Result<()> {
        if self.poisoned {
            return Err(Error(
                "effect journal write is uncertain; reopen recovery required",
            ));
        }
        Ok(())
    }
    async fn persist(&mut self, rng: &mut impl CryptoRngCore) -> Result<()> {
        self.poisoned = true;
        let bytes = checkpoint::encode(
            &self.state,
            &self.key,
            &associated_data(&self.state.context),
            rng,
        )
        .map_err(codec_error)?;
        self.store.replace(self.revision, &bytes).await?;
        self.revision = Some(hash(&[&bytes]));
        self.poisoned = false;
        Ok(())
    }
    pub fn mode(&self) -> Result<Mode> {
        self.check()?;
        Ok(self.mode)
    }
    pub fn context(&self) -> Result<ExpectedContext> {
        self.check()?;
        Ok(self.state.context)
    }
    pub fn snapshot(&self) -> Result<JournalSnapshot> {
        self.check()?;
        Ok(JournalSnapshot {
            context: self.state.context,
            mode: self.mode,
            transcript: self.state.transcript.clone(),
            effects: self
                .state
                .entries
                .iter()
                .map(|entry| EffectSnapshot {
                    slot_id: entry.slot_id,
                    kind: entry.kind,
                    effect_id: entry.effect_id,
                    bytes: entry.bytes.clone(),
                    reported_receipt: entry.reported_receipt.clone(),
                })
                .collect(),
        })
    }
    /// Atomically record immutable prepared bytes. The returned ID is not a permit.
    /// Even an identical duplicate must pass store CAS before reporting success.
    pub async fn record_intent(
        &mut self,
        slot: SlotId,
        kind: EffectKind,
        bytes: &[u8],
        rng: &mut impl CryptoRngCore,
    ) -> Result<EffectId> {
        self.check()?;
        if self.mode != Mode::Authoring {
            return Err(Error("recovery journal cannot author new intents"));
        }
        bounded(bytes, MAX_EFFECT_BYTES)?;
        let id = effect_id(&self.state.context, &slot, kind, bytes);
        if let Some(entry) = self
            .state
            .entries
            .iter()
            .find(|entry| entry.slot_id == slot)
        {
            if entry.kind != kind || entry.bytes.as_slice() != bytes {
                return Err(Error("effect slot already has different kind or bytes"));
            }
        } else {
            if self.state.entries.len() >= MAX_EFFECTS {
                return Err(Error("effect journal entry limit reached"));
            }
            if aggregate(&self.state)?
                .checked_add(bytes.len())
                .is_none_or(|n| n > MAX_AGGREGATE_BYTES)
            {
                return Err(Error("effect journal aggregate byte limit exceeded"));
            }
            self.state.entries.push(Entry {
                slot_id: slot,
                kind,
                effect_id: id,
                bytes: Zeroizing::new(bytes.to_vec()),
                reported_receipt: None,
            });
        }
        self.persist(rng).await?;
        Ok(id)
    }
    /// Append only an external caller report, not proof of relay/chain acceptance.
    pub async fn acknowledge(
        &mut self,
        slot: SlotId,
        expected_id: EffectId,
        receipt: &[u8],
        rng: &mut impl CryptoRngCore,
    ) -> Result<()> {
        self.check()?;
        bounded(receipt, MAX_RECEIPT_BYTES)?;
        let index = self
            .state
            .entries
            .iter()
            .position(|entry| entry.slot_id == slot)
            .ok_or(Error("effect slot is missing"))?;
        let entry = &self.state.entries[index];
        if entry.effect_id != expected_id {
            return Err(Error("reported receipt effect identity differs"));
        }
        if let Some(previous) = &entry.reported_receipt {
            if previous.as_slice() != receipt {
                return Err(Error("effect already has a different reported receipt"));
            }
        } else {
            if aggregate(&self.state)?
                .checked_add(receipt.len())
                .is_none_or(|n| n > MAX_AGGREGATE_BYTES)
            {
                return Err(Error("effect journal aggregate byte limit exceeded"));
            }
            self.state.entries[index].reported_receipt = Some(Zeroizing::new(receipt.to_vec()));
        }
        self.persist(rng).await
    }
}

#[cfg(test)]
mod tests;
