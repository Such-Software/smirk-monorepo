//! Separate sealed settlement records and exact retained effects, never an authoring reopen.
use super::leader_settlement::SettlementCapsule;
use super::*;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum EffectKind {
    Msg4,
    Msg5,
    Refund,
    RefundSpend,
    WowSweep,
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum EffectPhase {
    Prepared,
    Intent,
    Submitted,
    Unknown,
    Confirmed,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Effect {
    kind: EffectKind,
    phase: EffectPhase,
    bytes: Zeroizing<Vec<u8>>,
    digest: [u8; 32],
    local_id: [u8; 32],
    attempts: u32,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Record {
    schema: u8,
    pub(super) revision: u64,
    pub(super) capsule: SettlementCapsule,
    effects: Vec<Effect>,
    sweep_preparation: Option<Zeroizing<Vec<u8>>>,
    sweep_started: bool,
    stored_deposit: Option<Zeroizing<Vec<u8>>>,
    observed_claim: Option<Zeroizing<Vec<u8>>>,
    funding_seen: bool,
    funding_preflight: Option<FundingPreflight>,
    deposit_transaction: Option<[u8; 32]>,
    deposit_global_index: Option<u64>,
    ltc_anchor: Option<LtcAnchor>,
}
pub(super) enum Phase {
    Pending,
    Ready,
}
pub(super) struct Snapshot {
    pub(super) phase: Phase,
    pub(super) revision: u64,
    pub(super) digest: Option<[u8; 32]>,
    pub(super) ciphertext: Option<Vec<u8>>,
}
pub(super) mod sealed {
    pub trait Sealed {}
}
pub(super) trait SettlementStore: sealed::Sealed {
    fn check_live(&self) -> Result<()>;
    fn revoke(&self);
    async fn load(&self) -> Result<Snapshot>;
    async fn compare_replace(
        &self,
        expected_revision: u64,
        expected_digest: Option<[u8; 32]>,
        next_revision: u64,
        ciphertext: &[u8],
    ) -> Result<()>;
    async fn readback(&self) -> Result<Snapshot>;
    async fn close(&self) -> Result<()>;
}
impl Record {
    pub(super) fn new(capsule: SettlementCapsule) -> Result<Self> {
        capsule.validate()?;
        let mut record = Self {
            schema: 1,
            revision: 2,
            capsule,
            effects: Vec::new(),
            sweep_preparation: None,
            sweep_started: false,
            stored_deposit: None,
            observed_claim: None,
            funding_seen: false,
            funding_preflight: None,
            deposit_transaction: None,
            deposit_global_index: None,
            ltc_anchor: None,
        };
        for kind in [
            EffectKind::Msg4,
            EffectKind::Msg5,
            EffectKind::Refund,
            EffectKind::RefundSpend,
        ] {
            let bytes = match kind {
                EffectKind::Msg4 => record.capsule.frame(false, 0)?.to_vec(),
                EffectKind::Msg5 => record.capsule.frame(true, 0)?.to_vec(),
                EffectKind::Refund => record.capsule.refund(false).to_vec(),
                EffectKind::RefundSpend => record.capsule.refund(true).to_vec(),
                EffectKind::WowSweep => unreachable!(),
            };
            record.add_effect(kind, bytes)?;
        }
        Ok(record)
    }
    fn validate(&self) -> Result<()> {
        self.capsule.validate()?;
        if self.schema != 1 || self.revision < 2 || self.effects.len() > 5 {
            return Err(Failure::Identity);
        }
        let mut kinds = Vec::new();
        for effect in &self.effects {
            if kinds.contains(&effect.kind)
                || effect.bytes.is_empty()
                || effect.bytes.len() > checkpoint::MAX_CHECKPOINT_BYTES
                || hash(&effect.bytes) != effect.digest
                || effect.local_id == [0; 32]
                || (effect.phase == EffectPhase::Prepared && effect.attempts != 0)
                || (effect.phase != EffectPhase::Prepared && effect.attempts == 0)
            {
                return Err(Failure::Identity);
            }
            let expected = match effect.kind {
                EffectKind::Msg4 => Some(self.capsule.frame(false, 0)?),
                EffectKind::Msg5 => Some(self.capsule.frame(true, 0)?),
                EffectKind::Refund => Some(self.capsule.refund(false)),
                EffectKind::RefundSpend => Some(self.capsule.refund(true)),
                EffectKind::WowSweep => None,
            };
            if expected.is_some_and(|bytes| bytes != effect.bytes.as_slice()) {
                return Err(Failure::Identity);
            }
            match effect.kind {
                EffectKind::Msg4 | EffectKind::Msg5 => {
                    let event: crate::basicswap::envelope::Event =
                        serde_json::from_slice(&effect.bytes).map_err(|_| Failure::Encoding)?;
                    if crate::basicswap::envelope::event_digest(&event)
                        .map_err(Failure::Protocol)?
                        != effect.local_id
                    {
                        return Err(Failure::Identity);
                    }
                }
                EffectKind::Refund | EffectKind::RefundSpend => {
                    use bitcoin::hashes::Hash;
                    let tx: bitcoin::Transaction = bitcoin::consensus::deserialize(&effect.bytes)
                        .map_err(|_| Failure::Encoding)?;
                    if tx.compute_txid().to_byte_array() != effect.local_id {
                        return Err(Failure::Identity);
                    }
                }
                EffectKind::WowSweep => {
                    if !self.sweep_started {
                        return Err(Failure::Reserved);
                    }
                    let claim = self
                        .capsule
                        .claim(self.observed_claim.as_ref().ok_or(Failure::Reserved)?)?;
                    self.capsule.validate_cached_sweep(
                        &claim,
                        self.stored_deposit.as_ref().ok_or(Failure::Reserved)?,
                        self.sweep_preparation.as_ref().ok_or(Failure::Reserved)?,
                        &effect.bytes,
                        effect.local_id,
                    )?;
                }
            }
            kinds.push(effect.kind);
        }
        if self.sweep_started
            && (self.sweep_preparation.is_none()
                || self.stored_deposit.is_none()
                || self.observed_claim.is_none())
        {
            return Err(Failure::Reserved);
        }
        if self
            .stored_deposit
            .as_ref()
            .is_some_and(|v| v.len() > 1_001_000)
            || self
                .observed_claim
                .as_ref()
                .is_some_and(|v| v.len() > 400_000)
            || self
                .sweep_preparation
                .as_ref()
                .is_some_and(|v| v.len() > 256 * 1024)
        {
            return Err(Failure::Encoding);
        }
        if let Some(raw) = &self.observed_claim {
            self.capsule.claim(raw)?;
        }
        if let Some(preflight) = &self.funding_preflight {
            if preflight.digest == [0; 32] || self.ltc_anchor.is_none() {
                return Err(Failure::Identity);
            }
        }
        if let Some(anchor) = &self.ltc_anchor {
            if anchor.hash == [0; 32] || anchor.height == 0 {
                return Err(Failure::Identity);
            }
        }
        Ok(())
    }
    pub(super) fn encode(&self, key: &[u8; 32], rng: &mut impl CryptoRngCore) -> Result<Vec<u8>> {
        self.validate()?;
        checkpoint::encode(self, key, &self.capsule.association.aad(), rng)
            .map_err(|_| Failure::Encoding)
    }
    pub(super) fn decode(
        bytes: &[u8],
        key: &[u8; 32],
        association: &leader_settlement::Association,
    ) -> Result<Self> {
        let record: Self =
            checkpoint::decode(bytes, key, &association.aad()).map_err(|_| Failure::Encoding)?;
        if record.capsule.association.namespace() != association.namespace() {
            return Err(Failure::Identity);
        }
        record.validate()?;
        Ok(record)
    }
    pub(super) fn begin_exact(&mut self, kind: EffectKind) -> Result<([u8; 32], [u8; 32])> {
        let effect = self
            .effects
            .iter_mut()
            .find(|v| v.kind == kind)
            .ok_or(Failure::NotInitialized)?;
        if effect.phase != EffectPhase::Prepared {
            return Err(Failure::Reserved);
        }
        effect.phase = EffectPhase::Intent;
        effect.attempts = effect.attempts.checked_add(1).ok_or(Failure::Revision)?;
        Ok((effect.digest, effect.local_id))
    }
    pub(super) fn exact_wire(&self, kind: EffectKind, digest: [u8; 32]) -> Result<&[u8]> {
        let effect = self
            .effects
            .iter()
            .find(|v| v.kind == kind)
            .ok_or(Failure::NotInitialized)?;
        if effect.phase != EffectPhase::Intent
            || effect.digest != digest
            || hash(&effect.bytes) != digest
        {
            return Err(Failure::Identity);
        }
        Ok(&effect.bytes)
    }
    pub(super) fn mark_transport_unknown(&mut self, kind: EffectKind) -> Result<()> {
        let effect = self
            .effects
            .iter_mut()
            .find(|v| v.kind == kind)
            .ok_or(Failure::NotInitialized)?;
        if effect.phase != EffectPhase::Intent {
            return Err(Failure::Reserved);
        }
        effect.phase = EffectPhase::Unknown;
        Ok(())
    }
}
/// A read-back Ready row can be opened with fresh custody; Pending has no inner record.
pub(super) async fn open_ready<S: SettlementStore>(
    store: &S,
    key: &[u8; 32],
    association: &leader_settlement::Association,
) -> Result<(Record, [u8; 32])> {
    store.check_live()?;
    let snapshot = store.load().await?;
    store.check_live()?;
    if !matches!(snapshot.phase, Phase::Ready) {
        return Err(Failure::Reserved);
    }
    let bytes = snapshot.ciphertext.ok_or(Failure::Reserved)?;
    let digest = snapshot.digest.ok_or(Failure::Identity)?;
    if hash(&bytes) != digest {
        return Err(Failure::Readback);
    }
    let record = Record::decode(&bytes, key, association)?;
    if record.revision != snapshot.revision {
        return Err(Failure::Revision);
    }
    store.check_live()?;
    Ok((record, digest))
}
/// Caller retains the same candidate identity on any failed or unknown outcome.
pub(super) async fn persist<S: SettlementStore>(
    store: &S,
    record: &Record,
    key: &[u8; 32],
    expected_revision: u64,
    expected_digest: Option<[u8; 32]>,
    rng: &mut impl CryptoRngCore,
) -> Result<[u8; 32]> {
    if record.revision != expected_revision.checked_add(1).ok_or(Failure::Revision)? {
        return Err(Failure::Revision);
    }
    store.check_live()?;
    let raw = record.encode(key, rng)?;
    let digest = hash(&raw);
    store.check_live()?;
    store
        .compare_replace(expected_revision, expected_digest, record.revision, &raw)
        .await?;
    store.check_live()?;
    let actual = store.readback().await?;
    store.check_live()?;
    if actual.revision != record.revision
        || actual.digest != Some(digest)
        || actual.ciphertext.as_deref() != Some(raw.as_slice())
    {
        return Err(Failure::Readback);
    }
    let reopened = Record::decode(&raw, key, &record.capsule.association)?;
    if reopened.revision != record.revision || reopened.capsule.digest() != record.capsule.digest()
    {
        return Err(Failure::Identity);
    }
    store.check_live()?;
    Ok(digest)
}

/// A data copy cannot construct this native terminal Pending acknowledgement.
pub(super) struct PendingRegistration {
    association: leader_settlement::Association,
    descriptor: [u8; 32],
}
impl PendingRegistration {
    pub(super) fn into_parts(self) -> (leader_settlement::Association, [u8; 32]) {
        (self.association, self.descriptor)
    }
}
pub(super) async fn acknowledge_pending<S: SettlementStore>(
    store: &S,
    association: leader_settlement::Association,
    descriptor: [u8; 32],
) -> Result<PendingRegistration> {
    store.check_live()?;
    let actual = store.readback().await?;
    store.check_live()?;
    if !matches!(actual.phase, Phase::Pending)
        || actual.revision != 1
        || actual.digest.is_some()
        || actual.ciphertext.is_some()
        || descriptor == [0; 32]
    {
        return Err(Failure::Reserved);
    }
    Ok(PendingRegistration {
        association,
        descriptor,
    })
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct LtcAnchor {
    height: u64,
    hash: [u8; 32],
    source: [u8; 32],
}
struct LtcTip {
    height: String,
    median_time: String,
}
struct LtcTransaction {
    transaction_hex: String,
    block_height: Option<String>,
    block_hash32: Option<String>,
    previous_median_time: Option<String>,
    unspent: bool,
}
struct LtcObservation {
    tip: LtcTip,
    lock: LtcTransaction,
    refund: Option<LtcTransaction>,
    claim: Option<LtcTransaction>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawHeader {
    height: String,
    hex: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawTip {
    height: String,
    hash: String,
    headers: Vec<RawHeader>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawAnchor {
    height: String,
    hash: String,
    hex: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawInclusion {
    height: String,
    header: String,
    block_hash: String,
    position: String,
    merkle: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawTransaction {
    transaction: String,
    raw: String,
    inclusion: Option<RawInclusion>,
    birth_previous_headers: Vec<RawHeader>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawUnspentRow {
    transaction: String,
    index: String,
    value: String,
    height: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawUnspent {
    script_pubkey: String,
    rows: Vec<RawUnspentRow>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawUnspentPair {
    lock: RawUnspent,
    refund: RawUnspent,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawLtcObservation {
    schema_version: u8,
    source_id: String,
    tip: RawTip,
    prior_anchor: Option<RawAnchor>,
    lock: Option<RawTransaction>,
    refund: Option<RawTransaction>,
    claim: Option<RawTransaction>,
    unspent: RawUnspentPair,
}
fn inspect_ltc_source(
    raw: &[u8],
    prior: Option<&LtcAnchor>,
) -> Result<(RawLtcObservation, LtcAnchor, u64)> {
    if raw.is_empty() || raw.len() > 2 * 1024 * 1024 {
        return Err(Failure::Encoding);
    }
    let source: RawLtcObservation = serde_json::from_slice(raw).map_err(|_| Failure::Encoding)?;
    if source.schema_version != 1 {
        return Err(Failure::Identity);
    }
    let source_id = owner_keys::hex32(&source.source_id).map_err(Failure::Protocol)?;
    let height = decimal(&source.tip.height)?;
    let (tip, mtp) = headers(&source.tip.headers, height)?;
    if source_id == [0; 32] || tip.block_hash().to_string() != source.tip.hash {
        return Err(Failure::Identity);
    }
    use bitcoin::hashes::Hash;
    let hash = tip.block_hash().to_byte_array();
    if let Some(prior) = prior {
        let anchor = source.prior_anchor.as_ref().ok_or(Failure::Reserved)?;
        let h = header(&anchor.hex)?;
        if source_id != prior.source
            || height < prior.height
            || decimal(&anchor.height)? != prior.height
            || h.block_hash().to_byte_array() != prior.hash
            || h.block_hash().to_string() != anchor.hash
            || (height == prior.height && hash != prior.hash)
        {
            return Err(Failure::Protocol(crate::basicswap::Error(
                "LTC source reorg",
            )));
        }
    }
    Ok((
        source,
        LtcAnchor {
            height,
            hash,
            source: source_id,
        },
        mtp,
    ))
}
fn decimal(value: &str) -> Result<u64> {
    if value.is_empty()
        || value.len() > 20
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|v| v.is_ascii_digit())
    {
        return Err(Failure::Encoding);
    }
    value.parse().map_err(|_| Failure::Encoding)
}
fn bounded_hex(value: &str, maximum: usize) -> Result<Vec<u8>> {
    if value.is_empty()
        || value.len() > maximum * 2
        || !value.len().is_multiple_of(2)
        || !value
            .bytes()
            .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
    {
        return Err(Failure::Encoding);
    }
    hex::decode(value).map_err(|_| Failure::Encoding)
}
fn header(raw: &str) -> Result<bitcoin::block::Header> {
    let raw = bounded_hex(raw, 80)?;
    if raw.len() != 80 {
        return Err(Failure::Encoding);
    }
    bitcoin::consensus::deserialize(&raw).map_err(|_| Failure::Encoding)
}
fn headers(raw: &[RawHeader], last: u64) -> Result<(bitcoin::block::Header, u64)> {
    if raw.len() != 11 || last < 10 {
        return Err(Failure::Encoding);
    }
    let mut previous = None;
    let mut times = Vec::new();
    for (offset, item) in raw.iter().enumerate() {
        if decimal(&item.height)? != last - 10 + offset as u64 {
            return Err(Failure::Identity);
        }
        let h = header(&item.hex)?;
        if previous
            .as_ref()
            .is_some_and(|p: &bitcoin::block::Header| h.prev_blockhash != p.block_hash())
        {
            return Err(Failure::Identity);
        }
        times.push(u64::from(h.time));
        previous = Some(h);
    }
    times.sort_unstable();
    Ok((previous.ok_or(Failure::Identity)?, times[5]))
}
fn source_transaction(tx: &LtcTransaction) -> Result<bitcoin::Transaction> {
    let raw = bounded_hex(&tx.transaction_hex, 100_000)?;
    let tx: bitcoin::Transaction =
        bitcoin::consensus::deserialize(&raw).map_err(|_| Failure::Encoding)?;
    if bitcoin::consensus::serialize(&tx) != raw {
        return Err(Failure::Encoding);
    }
    Ok(tx)
}
fn raw_transaction(raw: &RawTransaction, tip_height: u64, parent: bool) -> Result<LtcTransaction> {
    use bitcoin::hashes::{sha256d, Hash};
    use std::str::FromStr;
    let bytes = bounded_hex(&raw.raw, 100_000)?;
    let tx: bitcoin::Transaction =
        bitcoin::consensus::deserialize(&bytes).map_err(|_| Failure::Encoding)?;
    if bitcoin::consensus::serialize(&tx) != bytes
        || tx.compute_txid().to_string() != raw.transaction
    {
        return Err(Failure::Identity);
    }
    let (height, block, mtp) = if let Some(inclusion) = &raw.inclusion {
        let height = decimal(&inclusion.height)?;
        if height == 0 || height > tip_height || inclusion.merkle.len() > 32 {
            return Err(Failure::Identity);
        }
        let h = header(&inclusion.header)?;
        if h.block_hash().to_string() != inclusion.block_hash {
            return Err(Failure::Identity);
        }
        let mut merkle = tx.compute_txid().to_byte_array();
        let mut position = decimal(&inclusion.position)?;
        for sibling in &inclusion.merkle {
            let sibling = bitcoin::TxMerkleNode::from_str(sibling)
                .map_err(|_| Failure::Encoding)?
                .to_byte_array();
            let mut pair = [0u8; 64];
            if position & 1 == 0 {
                pair[..32].copy_from_slice(&merkle);
                pair[32..].copy_from_slice(&sibling);
            } else {
                pair[..32].copy_from_slice(&sibling);
                pair[32..].copy_from_slice(&merkle);
            }
            merkle = sha256d::Hash::hash(&pair).to_byte_array();
            position >>= 1;
        }
        if position != 0 || merkle != h.merkle_root.to_byte_array() {
            return Err(Failure::Identity);
        }
        let mtp = if parent {
            let (previous, mtp) = headers(
                &raw.birth_previous_headers,
                height.checked_sub(1).ok_or(Failure::Clock)?,
            )?;
            if h.prev_blockhash != previous.block_hash() {
                return Err(Failure::Identity);
            }
            Some(mtp.to_string())
        } else {
            if !raw.birth_previous_headers.is_empty() {
                return Err(Failure::Identity);
            }
            None
        };
        (
            Some(height.to_string()),
            Some(inclusion.block_hash.clone()),
            mtp,
        )
    } else {
        if !raw.birth_previous_headers.is_empty() {
            return Err(Failure::Identity);
        }
        (None, None, None)
    };
    Ok(LtcTransaction {
        transaction_hex: raw.raw.clone(),
        block_height: height,
        block_hash32: block,
        previous_median_time: mtp,
        unspent: false,
    })
}
fn positive_unspent(raw: &RawUnspent, parent: &bitcoin::Transaction, index: u32) -> Result<bool> {
    let output = parent.output.get(index as usize).ok_or(Failure::Identity)?;
    if raw.script_pubkey != hex::encode(output.script_pubkey.as_bytes()) || raw.rows.len() > 64 {
        return Err(Failure::Identity);
    }
    let mut found = false;
    let mut seen = std::collections::BTreeSet::new();
    for row in &raw.rows {
        let transaction = owner_keys::hex32(&row.transaction).map_err(Failure::Protocol)?;
        let vout = decimal(&row.index)?;
        let value = decimal(&row.value)?;
        let _height = decimal(&row.height)?;
        if !seen.insert((transaction, vout)) {
            return Err(Failure::Identity);
        }
        if row.transaction == parent.compute_txid().to_string() && vout == u64::from(index) {
            if found || value != output.value.to_sat() {
                return Err(Failure::Identity);
            }
            found = true;
        }
    }
    Ok(found)
}
fn confirmed(tx: &LtcTransaction, tip: &LtcTip, minimum: u64) -> Result<(u64, u64)> {
    let height = decimal(tx.block_height.as_ref().ok_or(Failure::Reserved)?)?;
    let hash = owner_keys::hex32(tx.block_hash32.as_ref().ok_or(Failure::Reserved)?)
        .map_err(Failure::Protocol)?;
    let mtp = tx
        .previous_median_time
        .as_ref()
        .map(|v| decimal(v))
        .transpose()?
        .unwrap_or(0);
    let top = decimal(&tip.height)?;
    if hash == [0; 32]
        || height == 0
        || height > top
        || top - height + 1 < minimum
        || mtp > decimal(&tip.median_time)?
    {
        return Err(Failure::Clock);
    }
    Ok((height, mtp))
}
pub(super) fn csv_seconds(sequence: bitcoin::Sequence) -> Result<u64> {
    let raw = sequence.to_consensus_u32();
    if raw & (1 << 22) == 0 || raw & !((1 << 22) | 0xffff) != 0 {
        return Err(Failure::Identity);
    }
    u64::from(raw & 0xffff)
        .checked_mul(512)
        .ok_or(Failure::Clock)
}
impl Record {
    fn add_effect(&mut self, kind: EffectKind, bytes: Vec<u8>) -> Result<()> {
        if bytes.is_empty()
            || bytes.len() > checkpoint::MAX_CHECKPOINT_BYTES
            || self.effects.iter().any(|v| v.kind == kind)
        {
            return Err(Failure::Identity);
        }
        let digest = hash(&bytes);
        let local_id = match kind {
            EffectKind::Msg4 | EffectKind::Msg5 => {
                let event: crate::basicswap::envelope::Event =
                    serde_json::from_slice(&bytes).map_err(|_| Failure::Encoding)?;
                crate::basicswap::envelope::event_digest(&event).map_err(Failure::Protocol)?
            }
            EffectKind::WowSweep => digest,
            _ => {
                use bitcoin::hashes::Hash;
                let tx: bitcoin::Transaction =
                    bitcoin::consensus::deserialize(&bytes).map_err(|_| Failure::Encoding)?;
                tx.compute_txid().to_byte_array()
            }
        };
        self.effects.push(Effect {
            kind,
            phase: EffectPhase::Prepared,
            bytes: Zeroizing::new(bytes),
            digest,
            local_id,
            attempts: 0,
        });
        Ok(())
    }
    pub(super) fn metadata(&self, checkpoint: [u8; 32]) -> Result<String> {
        let details = self.capsule.public_funding_details()?;
        let effects:Vec<_>=self.effects.iter().map(|v|serde_json::json!({"kind":v.kind.name(),"digest32":hex::encode(v.digest),"attempts":v.attempts,"state":v.phase.name()})).collect();
        serde_json::to_string(&serde_json::json!({"schema":1,"tag":"leader-settlement","session32":hex::encode(self.capsule.association.session),"graphDigest32":hex::encode(self.capsule.association.graph),"preparationDigest32":hex::encode(self.capsule.preparation_digest()),"capsuleDigest32":hex::encode(self.capsule.digest()),"checkpointDigest32":hex::encode(checkpoint),"checkpointRevision":self.revision.to_string(),"fundingReady":false,"fundingObserved":self.funding_seen,"watchAcknowledged":self.capsule.has_watch(),"messageExpiresAt":{"msg4":details.msg4,"msg5":details.msg5},"fundingValidUntil":details.funding_until,"wowWatchAddress":details.wow_address,"wowRestoreOrigin":details.wow_origin,"unsignedLockTxid":details.lock_txid,"effects":effects})).map_err(|_|Failure::Encoding)
    }
    pub(super) fn next_revision(&mut self) -> Result<()> {
        self.revision = self.revision.checked_add(1).ok_or(Failure::Revision)?;
        Ok(())
    }
    pub(super) fn action_binding(&self, action: &str, input: &[u8]) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-leader/settlement-action/v1\0");
        h.update(self.capsule.digest());
        h.update(action.as_bytes());
        h.update(hash(input));
        h.finalize().into()
    }
    pub(super) fn effect_binding(&self, kind: EffectKind) -> Result<[u8; 32]> {
        let e = self
            .effects
            .iter()
            .find(|v| v.kind == kind)
            .ok_or(Failure::NotInitialized)?;
        Ok(self.action_binding(kind.action(), &e.digest))
    }
    /// Only a fresh consent on the exact retained effect may request an identical retry.
    pub(super) fn retry_exact(&mut self, kind: EffectKind) -> Result<([u8; 32], [u8; 32])> {
        let effect = self
            .effects
            .iter_mut()
            .find(|v| v.kind == kind)
            .ok_or(Failure::NotInitialized)?;
        if matches!(effect.phase, EffectPhase::Prepared | EffectPhase::Confirmed) {
            return Err(Failure::Reserved);
        }
        effect.phase = EffectPhase::Intent;
        effect.attempts = effect.attempts.checked_add(1).ok_or(Failure::Revision)?;
        Ok((effect.digest, effect.local_id))
    }
    pub(super) fn mark_submitted(&mut self, kind: EffectKind) -> Result<()> {
        let e = self
            .effects
            .iter_mut()
            .find(|v| v.kind == kind)
            .ok_or(Failure::NotInitialized)?;
        if e.phase != EffectPhase::Intent {
            return Err(Failure::Reserved);
        }
        e.phase = EffectPhase::Submitted;
        Ok(())
    }
    fn observe_ltc(&mut self, raw: &[u8]) -> Result<LtcObservation> {
        let (source, anchor, mtp) = inspect_ltc_source(raw, self.ltc_anchor.as_ref())?;
        let height = anchor.height;
        let mut lock =
            raw_transaction(source.lock.as_ref().ok_or(Failure::Reserved)?, height, true)?;
        let mut body = source_transaction(&lock)?;
        for input in &mut body.input {
            if !input.script_sig.is_empty() {
                return Err(Failure::Identity);
            }
            input.witness = bitcoin::Witness::new();
        }
        if bitcoin::consensus::serialize(&body) != self.capsule.unsigned_lock() {
            return Err(Failure::Identity);
        }
        let unsigned_claim: bitcoin::Transaction =
            bitcoin::consensus::deserialize(self.capsule.claim_body())
                .map_err(|_| Failure::Identity)?;
        lock.unspent = positive_unspent(
            &source.unspent.lock,
            &body,
            unsigned_claim.input[0].previous_output.vout,
        )?;
        let mut refund = source
            .refund
            .as_ref()
            .map(|v| raw_transaction(v, height, true))
            .transpose()?;
        if let Some(refund) = refund.as_mut() {
            let tx = source_transaction(refund)?;
            let expected: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.refund(false))
                    .map_err(|_| Failure::Identity)?;
            if tx.compute_txid() != expected.compute_txid() {
                return Err(Failure::Identity);
            }
            let spend: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.refund(true))
                    .map_err(|_| Failure::Identity)?;
            refund.unspent = positive_unspent(
                &source.unspent.refund,
                &tx,
                spend.input[0].previous_output.vout,
            )?;
        } else {
            let expected: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.refund(false))
                    .map_err(|_| Failure::Identity)?;
            let spend: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.refund(true))
                    .map_err(|_| Failure::Identity)?;
            if positive_unspent(
                &source.unspent.refund,
                &expected,
                spend.input[0].previous_output.vout,
            )? {
                return Err(Failure::Identity);
            }
        }
        let claim = source
            .claim
            .as_ref()
            .map(|v| raw_transaction(v, height, false))
            .transpose()?;
        if let Some(claim) = &claim {
            if source_transaction(claim)?.compute_txid() != unsigned_claim.compute_txid() {
                return Err(Failure::Identity);
            }
        }
        self.ltc_anchor = Some(anchor);
        self.funding_seen = true;
        Ok(LtcObservation {
            tip: LtcTip {
                height: height.to_string(),
                median_time: mtp.to_string(),
            },
            lock,
            refund,
            claim,
        })
    }
    pub(super) fn retain_deposit(&mut self, raw: &[u8]) -> Result<()> {
        let (stored, transaction, index) = self.capsule.deposit(raw)?;
        if self
            .deposit_transaction
            .is_some_and(|prior| prior != transaction)
            || self
                .deposit_global_index
                .is_some_and(|prior| prior != index)
        {
            return Err(Failure::Identity);
        }
        self.deposit_transaction = Some(transaction);
        self.deposit_global_index = Some(index);
        if self.sweep_preparation.is_none() {
            self.stored_deposit = Some(stored);
        }
        Ok(())
    }
    pub(super) fn authorize_frame(
        &mut self,
        msg5: bool,
        ltc: &[u8],
        wow: Option<&[u8]>,
        now: u64,
    ) -> Result<()> {
        self.capsule.frame(msg5, now)?;
        let o = self.observe_ltc(ltc)?;
        if !msg5 {
            return Ok(());
        }
        if self.observed_claim.is_some() {
            return Err(Failure::Reserved);
        }
        if !o.lock.unspent || o.claim.is_some() || o.refund.is_some() {
            return Err(Failure::Reserved);
        }
        let (_, mtp) = confirmed(&o.lock, &o.tip, 6)?;
        let tx: bitcoin::Transaction = bitcoin::consensus::deserialize(self.capsule.refund(false))
            .map_err(|_| Failure::Identity)?;
        let until = mtp
            .checked_add(csv_seconds(tx.input[0].sequence)?)
            .ok_or(Failure::Clock)?;
        if decimal(&o.tip.median_time)?
            .checked_add(leader_settlement::RELEASE_MARGIN_SECONDS)
            .ok_or(Failure::Clock)?
            >= until
        {
            return Err(Failure::Clock);
        }
        self.retain_deposit(wow.ok_or(Failure::Reserved)?)?;
        Ok(())
    }
    pub(super) fn authorize_refund(&mut self, spend: bool, ltc: &[u8]) -> Result<()> {
        let o = self.observe_ltc(ltc)?;
        if o.claim.is_some() || self.observed_claim.is_some() {
            return Err(Failure::Reserved);
        }
        if spend {
            let parent = o.refund.as_ref().ok_or(Failure::Reserved)?;
            if !parent.unspent {
                return Err(Failure::Reserved);
            }
            let tx = source_transaction(parent)?;
            let expected: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.refund(false))
                    .map_err(|_| Failure::Identity)?;
            if bitcoin::consensus::serialize(&tx) != bitcoin::consensus::serialize(&expected) {
                return Err(Failure::Identity);
            }
            let (height, _) = confirmed(parent, &o.tip, 6)?;
            let spendtx: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.refund(true))
                    .map_err(|_| Failure::Identity)?;
            let sequence = spendtx.input[0].sequence.to_consensus_u32();
            if sequence != 1
                || decimal(&o.tip.height)? < height.checked_add(1).ok_or(Failure::Clock)?
            {
                return Err(Failure::Clock);
            }
        } else {
            if !o.lock.unspent || o.refund.is_some() {
                return Err(Failure::Reserved);
            }
            let (_, mtp) = confirmed(&o.lock, &o.tip, 6)?;
            let tx: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.refund(false))
                    .map_err(|_| Failure::Identity)?;
            if decimal(&o.tip.median_time)?
                < mtp
                    .checked_add(csv_seconds(tx.input[0].sequence)?)
                    .ok_or(Failure::Clock)?
            {
                return Err(Failure::Clock);
            }
        }
        Ok(())
    }
    pub(super) fn retain_claim(&mut self, ltc: &[u8]) -> Result<()> {
        let o = self.observe_ltc(ltc)?;
        let claim = o.claim.as_ref().ok_or(Failure::Reserved)?;
        confirmed(claim, &o.tip, 6)?;
        let tx = source_transaction(claim)?;
        let raw = bitcoin::consensus::serialize(&tx);
        self.capsule.claim(&raw)?;
        if self
            .observed_claim
            .as_ref()
            .is_some_and(|prior| prior.as_slice() != raw)
        {
            return Err(Failure::Identity);
        }
        self.observed_claim = Some(Zeroizing::new(raw));
        Ok(())
    }
    pub(super) fn prepare_sweep(
        &mut self,
        evidence: &[u8],
        entropy: Zeroizing<[u8; 64]>,
    ) -> Result<()> {
        if self.sweep_preparation.is_some()
            || self.sweep_started
            || self.effects.iter().any(|v| v.kind == EffectKind::WowSweep)
        {
            return Err(Failure::Reserved);
        }
        let claim = self
            .capsule
            .claim(self.observed_claim.as_ref().ok_or(Failure::Reserved)?)?;
        self.retain_deposit(evidence)?;
        self.sweep_preparation = Some(self.capsule.prepare_sweep(&claim, evidence, entropy)?);
        Ok(())
    }
    /// The acknowledged complete preparation is the sole admitted deterministic replay source.
    pub(super) fn sign_retained_sweep(&mut self, acknowledged_revision: u64) -> Result<()> {
        if acknowledged_revision != self.revision
            || self.effects.iter().any(|v| v.kind == EffectKind::WowSweep)
        {
            return Err(Failure::Reserved);
        }
        let claim = self
            .capsule
            .claim(self.observed_claim.as_ref().ok_or(Failure::Reserved)?)?;
        let (bytes, local) = self.capsule.sign_sweep(
            &claim,
            self.stored_deposit.as_ref().ok_or(Failure::Reserved)?,
            self.sweep_preparation.as_ref().ok_or(Failure::Reserved)?,
            acknowledged_revision,
        )?;
        self.sweep_started = true;
        self.add_effect(EffectKind::WowSweep, bytes)?;
        self.effects
            .iter_mut()
            .find(|v| v.kind == EffectKind::WowSweep)
            .ok_or(Failure::Identity)?
            .local_id = local;
        Ok(())
    }
}
impl EffectKind {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Msg4 => "msg4",
            Self::Msg5 => "msg5",
            Self::Refund => "refund",
            Self::RefundSpend => "refund-spend",
            Self::WowSweep => "wow-sweep",
        }
    }
    pub(super) fn action(self) -> &'static str {
        match self {
            Self::Msg4 => "publish-msg4",
            Self::Msg5 => "release-msg5",
            Self::Refund => "publish-refund",
            Self::RefundSpend => "publish-refund-spend",
            Self::WowSweep => "publish-wow-sweep",
        }
    }
}
impl EffectPhase {
    fn name(&self) -> &'static str {
        match self {
            Self::Prepared => "prepared",
            Self::Intent => "intent",
            Self::Submitted => "submitted",
            Self::Unknown => "unknown",
            Self::Confirmed => "confirmed",
        }
    }
}

impl Record {
    pub(super) fn deposit_transaction(&self) -> Result<[u8; 32]> {
        self.deposit_transaction.ok_or(Failure::Reserved)
    }
    pub(super) fn has_sweep_preparation(&self) -> bool {
        self.sweep_preparation.is_some()
    }
    pub(super) fn has_sweep(&self) -> bool {
        self.effects.iter().any(|v| v.kind == EffectKind::WowSweep)
    }
}

impl Record {
    pub(super) fn ltc_request(&self) -> Result<String> {
        use bitcoin::hashes::Hash;
        let lock: bitcoin::Transaction =
            bitcoin::consensus::deserialize(self.capsule.unsigned_lock())
                .map_err(|_| Failure::Identity)?;
        let refund: bitcoin::Transaction =
            bitcoin::consensus::deserialize(self.capsule.refund(false))
                .map_err(|_| Failure::Identity)?;
        let spend: bitcoin::Transaction =
            bitcoin::consensus::deserialize(self.capsule.refund(true))
                .map_err(|_| Failure::Identity)?;
        let claim: bitcoin::Transaction =
            bitcoin::consensus::deserialize(self.capsule.claim_body())
                .map_err(|_| Failure::Identity)?;
        let mut request = serde_json::json!({"lock_txid":lock.compute_txid().to_string(),"lock_script_pubkey":hex::encode(lock.output.get(claim.input[0].previous_output.vout as usize).ok_or(Failure::Identity)?.script_pubkey.as_bytes()),
            "refund_txid":refund.compute_txid().to_string(),"refund_script_pubkey":hex::encode(refund.output.get(spend.input[0].previous_output.vout as usize).ok_or(Failure::Identity)?.script_pubkey.as_bytes()),"claim_txid":claim.compute_txid().to_string()});
        if let Some(anchor) = &self.ltc_anchor {
            request["prior_tip_height"] = anchor.height.to_string().into();
            request["prior_tip_hash"] = bitcoin::BlockHash::from_byte_array(anchor.hash)
                .to_string()
                .into();
        }
        serde_json::to_string(&request).map_err(|_| Failure::Encoding)
    }
}

impl Record {
    pub(super) fn deposit_global_index(&self) -> Result<u64> {
        self.deposit_global_index.ok_or(Failure::Reserved)
    }
}
#[cfg(test)]
impl Record {
    pub(super) fn fixture_claim_and_prepare(
        &mut self,
        raw_claim: &[u8],
        entropy: Zeroizing<[u8; 64]>,
    ) -> Result<()> {
        self.capsule.claim(raw_claim)?;
        self.observed_claim = Some(Zeroizing::new(raw_claim.to_vec()));
        let evidence = self.capsule.synthetic_evidence(true);
        self.prepare_sweep(&evidence, entropy)
    }
    pub(super) fn same_sweep(&self, other: &Self) -> bool {
        let a = self.effects.iter().find(|v| v.kind == EffectKind::WowSweep);
        let b = other
            .effects
            .iter()
            .find(|v| v.kind == EffectKind::WowSweep);
        match (a, b) {
            (Some(a), Some(b)) => {
                a.bytes == b.bytes && a.local_id == b.local_id && a.digest == b.digest
            }
            _ => false,
        }
    }
}
#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
impl Record {
    pub(super) fn fixture_refund_inclusion_height(&self) -> Result<u64> {
        let refund: bitcoin::Transaction = bitcoin::consensus::deserialize(self.capsule.refund(false))
            .map_err(|_| Failure::Encoding)?;
        // Candidate inclusion uses its predecessor MTP, one block after the first eligible tip.
        100u64.checked_add(csv_seconds(refund.input[0].sequence)?.div_ceil(150))
            .ok_or(Failure::Clock)
    }
    pub(super) fn fixture_ltc_source(
        &self,
        tip_height: u64,
        refund_seen: bool,
        claim_raw: Option<&[u8]>,
    ) -> Result<Vec<u8>> {
        let refund_height = self.fixture_refund_inclusion_height()?;
        if !(100..=2000).contains(&tip_height)
            || (refund_seen && tip_height < refund_height)
            || (claim_raw.is_some() && tip_height < 150)
            || self.ltc_anchor.as_ref().is_some_and(|anchor| anchor.height > tip_height)
        {
            return Err(Failure::Identity);
        }
        use bitcoin::{
            block,
            consensus::{deserialize, serialize},
            hashes::Hash,
            BlockHash, CompactTarget, TxMerkleNode,
        };
        let lock: bitcoin::Transaction = deserialize(self.capsule.unsigned_lock()).unwrap();
        let refund: bitcoin::Transaction = deserialize(self.capsule.refund(false)).unwrap();
        let spend: bitcoin::Transaction = deserialize(self.capsule.refund(true)).unwrap();
        let claim: bitcoin::Transaction = deserialize(self.capsule.claim_body()).unwrap();
        let mut all = Vec::new();
        let mut prior = BlockHash::all_zeros();
        for height in 0..=tip_height {
            let merkle = if height == 100 {
                lock.compute_txid().to_byte_array()
            } else if height == refund_height && refund_seen {
                refund.compute_txid().to_byte_array()
            } else if height == 150 && claim_raw.is_some() {
                claim.compute_txid().to_byte_array()
            } else {
                [0; 32]
            };
            let header = block::Header {
                version: block::Version::ONE,
                prev_blockhash: prior,
                merkle_root: TxMerkleNode::from_byte_array(merkle),
                time: u32::try_from(10_000 + height * 150).unwrap(),
                bits: CompactTarget::from_consensus(0x1e0ffff0),
                nonce: 0,
            };
            prior = header.block_hash();
            all.push(header);
        }
        let batch = |last: u64| {
            (last-10..=last).map(|height|serde_json::json!({"height":height.to_string(),"hex":hex::encode(serialize(&all[height as usize]))})).collect::<Vec<_>>()
        };
        let transaction = |tx: &bitcoin::Transaction, height: u64, parent: bool| serde_json::json!({"transaction":tx.compute_txid().to_string(),"raw":hex::encode(serialize(tx)),"inclusion":{"height":height.to_string(),"header":hex::encode(serialize(&all[height as usize])),"block_hash":all[height as usize].block_hash().to_string(),"position":"0","merkle":[]},"birth_previous_headers":if parent{batch(height-1)}else{Vec::new()}});
        let unspent = |tx: &bitcoin::Transaction, vout: u32, height: u64, present: bool| serde_json::json!({"script_pubkey":hex::encode(tx.output[vout as usize].script_pubkey.as_bytes()),"rows":if present{vec![serde_json::json!({"transaction":tx.compute_txid().to_string(),"index":vout.to_string(),"value":tx.output[vout as usize].value.to_sat().to_string(),"height":height.to_string()})]}else{Vec::new()}});
        let prior=self.ltc_anchor.as_ref().map(|anchor|serde_json::json!({"height":anchor.height.to_string(),"hash":BlockHash::from_byte_array(anchor.hash).to_string(),"hex":hex::encode(serialize(&all[anchor.height as usize]))}));
        serde_json::to_vec(&serde_json::json!({"schema_version":1,"source_id":hex::encode(hash(b"synthetic-selected-Fulcrum-source")),"tip":{"height":tip_height.to_string(),"hash":prior_hash(&all),"headers":batch(tip_height)},"prior_anchor":prior,
            "lock":transaction(&lock,100,true),"refund":if refund_seen{Some(transaction(&refund,refund_height,true))}else{None},"claim":claim_raw.map(|raw|transaction(&deserialize(raw).unwrap(),150,false)),
            "unspent":{"lock":unspent(&lock,claim.input[0].previous_output.vout,100,!refund_seen&&claim_raw.is_none()),"refund":unspent(&refund,spend.input[0].previous_output.vout,refund_height,refund_seen)}})).map_err(|_| Failure::Encoding)
    }
}
#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
fn prior_hash(headers: &[bitcoin::block::Header]) -> String {
    headers.last().unwrap().block_hash().to_string()
}

#[cfg(test)]
impl Record {
    pub(super) fn refuse_authenticated_inconsistent_cache(&self, key: &[u8; 32]) -> Result<()> {
        use bitcoin::hashes::Hash;
        let original = checkpoint::encode(
            self,
            key,
            &self.capsule.association.aad(),
            &mut rand_core::OsRng,
        )
        .map_err(|_| Failure::Encoding)?;
        let aad = self.capsule.association.aad();
        for kind in [EffectKind::Msg4, EffectKind::Refund, EffectKind::WowSweep] {
            let mut changed = Self::decode(&original, key, &self.capsule.association)?;
            let replacement = match kind {
                EffectKind::Msg4 => changed.capsule.frame(true, 0)?.to_vec(),
                EffectKind::Refund => changed.capsule.refund(true).to_vec(),
                EffectKind::WowSweep => {
                    let public = changed.capsule.synthetic_evidence(false);
                    let value: serde_json::Value =
                        serde_json::from_slice(&public).map_err(|_| Failure::Encoding)?;
                    hex::decode(
                        value["transaction_blob"]
                            .as_str()
                            .ok_or(Failure::Encoding)?,
                    )
                    .map_err(|_| Failure::Encoding)?
                }
                _ => unreachable!(),
            };
            let effect = changed
                .effects
                .iter_mut()
                .find(|v| v.kind == kind)
                .ok_or(Failure::Identity)?;
            effect.bytes = Zeroizing::new(replacement);
            effect.digest = hash(&effect.bytes);
            effect.local_id = match kind {
                EffectKind::Msg4 => {
                    let event: crate::basicswap::envelope::Event =
                        serde_json::from_slice(&effect.bytes).map_err(|_| Failure::Encoding)?;
                    crate::basicswap::envelope::event_digest(&event).map_err(Failure::Protocol)?
                }
                EffectKind::Refund => {
                    let tx: bitcoin::Transaction = bitcoin::consensus::deserialize(&effect.bytes)
                        .map_err(|_| Failure::Encoding)?;
                    tx.compute_txid().to_byte_array()
                }
                EffectKind::WowSweep => hash(&effect.bytes),
                _ => unreachable!(),
            };
            // Only this native test bypasses the validated encoder to model an authenticated internal inconsistency.
            let altered = checkpoint::encode(&changed, key, &aad, &mut rand_core::OsRng)
                .map_err(|_| Failure::Encoding)?;
            if Self::decode(&altered, key, &self.capsule.association).is_ok() {
                return Err(Failure::Identity);
            }
        }
        let mut changed = Self::decode(&original, key, &self.capsule.association)?;
        let effect = changed
            .effects
            .iter_mut()
            .find(|v| v.kind == EffectKind::WowSweep)
            .ok_or(Failure::Identity)?;
        effect.local_id = hash(b"different-public-sweep-id");
        let altered = checkpoint::encode(&changed, key, &aad, &mut rand_core::OsRng)
            .map_err(|_| Failure::Encoding)?;
        if Self::decode(&altered, key, &self.capsule.association).is_ok() {
            return Err(Failure::Identity);
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct FundingPreflight {
    digest: [u8; 32],
    now: u64,
    monotonic: u64,
    #[serde(default)]
    source_mtp: Option<u64>,
    #[serde(default)]
    lock_maturity: Option<u64>,
}
impl Record {
    pub(super) fn preflight_funding_source(
        &mut self,
        raw: &[u8],
        now: u64,
        monotonic: u64,
    ) -> Result<()> {
        let (source, anchor, source_mtp) = inspect_ltc_source(raw, self.ltc_anchor.as_ref())?;
        let mut lock_maturity = None;
        if source.lock.is_some() {
            let published = self.funding_seen;
            let observed = self.observe_ltc(raw)?;
            self.funding_seen = published;
            if observed.lock.block_height.is_some() {
                let (_, parent_mtp) = confirmed(&observed.lock, &observed.tip, 1)?;
                let refund: bitcoin::Transaction = bitcoin::consensus::deserialize(self.capsule.refund(false))
                    .map_err(|_| Failure::Identity)?;
                let delay = csv_seconds(refund.input.first().ok_or(Failure::Identity)?.sequence)?;
                lock_maturity = Some(parent_mtp.checked_add(delay).ok_or(Failure::Clock)?);
            }
        } else {
            // Null means unknown, never a proof that the transaction was not published.
            if source.refund.is_some() || source.claim.is_some() {
                return Err(Failure::Reserved);
            }
            let lock: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.unsigned_lock())
                    .map_err(|_| Failure::Identity)?;
            let claim: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.claim_body())
                    .map_err(|_| Failure::Identity)?;
            let refund: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.refund(false))
                    .map_err(|_| Failure::Identity)?;
            let spend: bitcoin::Transaction =
                bitcoin::consensus::deserialize(self.capsule.refund(true))
                    .map_err(|_| Failure::Identity)?;
            if positive_unspent(
                &source.unspent.lock,
                &lock,
                claim.input[0].previous_output.vout,
            )? || positive_unspent(
                &source.unspent.refund,
                &refund,
                spend.input[0].previous_output.vout,
            )? {
                return Err(Failure::Reserved);
            }
        }
        self.ltc_anchor = Some(anchor);
        self.funding_preflight = Some(FundingPreflight {
            digest: hash(raw),
            now,
            monotonic,
            source_mtp: Some(source_mtp),
            lock_maturity,
        });
        Ok(())
    }
    pub(super) fn funding_acknowledgement(
        &self,
        checkpoint: [u8; 32],
        now: u64,
        monotonic: u64,
    ) -> Result<String> {
        self.capsule.check_funding_window(now)?;
        let preflight = self.funding_preflight.as_ref().ok_or(Failure::Reserved)?;
        if now < preflight.now
            || monotonic < preflight.monotonic
            || now - preflight.now >= 30
            || monotonic - preflight.monotonic >= 30_000
            || preflight.digest == [0; 32]
        {
            return Err(Failure::Clock);
        }
        let source_mtp = preflight.source_mtp.ok_or(Failure::Reserved)?;
        if let Some(maturity) = preflight.lock_maturity {
            if source_mtp.checked_add(leader_settlement::MINIMUM_FUNDING_CSV_SECONDS)
                .ok_or(Failure::Clock)? >= maturity { return Err(Failure::Clock); }
        }
        self.capsule
            .acknowledgement(checkpoint, self.revision, preflight.digest)
    }
}

impl Record {
    pub(super) fn wow_prior_height(&self) -> Option<u64> {
        self.capsule.wow_prior_height()
    }
}
