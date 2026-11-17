//! Private raw WOW evidence. Only the concrete settlement capsule can call this module.
//! Chain membership is relative to the explicitly selected honest node, not SPV/PoW.
use super::{SettlementCapsule, WowAnchor};
use crate::basicswap::chain_pair::PrivacyAsset;
use curve25519_dalek::{
    constants::ED25519_BASEPOINT_POINT, edwards::CompressedEdwardsY, traits::IsIdentity,
};
use monero_wallet::{
    block::WowneroBlock,
    ed25519::{Commitment, Point, Scalar},
    extra::Extra,
    io::VarInt,
    primitives::keccak256,
    ringct::{clsag::Decoys, EncryptedAmount, RctType},
    transaction::{Input, Timelock, Transaction},
    OutputWithDecoys,
};
use serde::{
    de::{SeqAccess, Visitor},
    Deserialize, Deserializer,
};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const MAX_FRAME: usize = 8 * 1024 * 1024;
const MAX_TX: usize = 1_000_000;
const MAX_BLOCK: usize = 1_000_000;
const DOMAIN: &[u8] = b"Smirk/native-wow-deposit/v1\0";
// Wownero 5518c764, cryptonote_config.h and wallet2::is_transfer_unlocked.
// Node height is tip + 1. This is decoy spendability, not the deposit policy floor.
const WOWNERO_RING_SPENDABLE_AGE: u64 = 4;

#[derive(Debug, PartialEq, Eq)]
pub(in crate::basicswap::protocol_vault_async) enum EvidenceError {
    Bounds,
    Malformed,
    Unsupported,
    Binding,
    Ownership,
    Amount,
    DepositConfirmations,
    RingLocked,
    RingYoung,
    RingDuplicateKeys,
    Reorg,
    Unknown,
}
type Result<T> = core::result::Result<T, EvidenceError>;

struct BoundedVec<T, const N: usize>(Vec<T>);
impl<'de, T: Deserialize<'de>, const N: usize> Deserialize<'de> for BoundedVec<T, N> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> core::result::Result<Self, D::Error> {
        struct V<T, const N: usize>(core::marker::PhantomData<T>);
        impl<'de, T: Deserialize<'de>, const N: usize> Visitor<'de> for V<T, N> {
            type Value = BoundedVec<T, N>;
            fn expecting(&self, f: &mut core::fmt::Formatter) -> core::fmt::Result {
                write!(f, "bounded source array")
            }
            fn visit_seq<A: SeqAccess<'de>>(
                self,
                mut a: A,
            ) -> core::result::Result<Self::Value, A::Error> {
                let mut values = Vec::new();
                while let Some(value) = a.next_element()? {
                    if values.len() >= N {
                        return Err(serde::de::Error::custom("source array exceeds bound"));
                    }
                    values.push(value);
                }
                Ok(BoundedVec(values))
            }
        }
        d.deserialize_seq(V::<T, N>(core::marker::PhantomData))
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SourceBlock {
    height: u64,
    hash: String,
    blob: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::basicswap::protocol_vault_async) struct SourceOutput {
    pub(in crate::basicswap::protocol_vault_async) global_index: u64,
    pub(in crate::basicswap::protocol_vault_async) key: String,
    pub(in crate::basicswap::protocol_vault_async) commitment: String,
    pub(in crate::basicswap::protocol_vault_async) transaction: String,
    pub(in crate::basicswap::protocol_vault_async) height: u64,
    pub(in crate::basicswap::protocol_vault_async) unlocked_report: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SourceEvidence {
    schema_version: u32,
    transaction: String,
    transaction_blob: String,
    inclusion_height: u64,
    output_indices: BoundedVec<u64, 64>,
    tip_height: u64,
    tip_hash: String,
    blocks: BoundedVec<SourceBlock, 4>,
    outputs: BoundedVec<SourceOutput, 64>,
    ring: BoundedVec<SourceOutput, 22>,
}

/// No caller constructor, Serde, Debug or Clone. Fresh admission is not restored from labels.
pub(in crate::basicswap::protocol_vault_async) struct VerifiedWowDeposit {
    asset: PrivacyAsset,
    capsule: [u8; 32],
    transaction: [u8; 32],
    raw_transaction: Vec<u8>,
    output_index: u32,
    global_index: u64,
    key: Point,
    key_offset: Zeroizing<Scalar>,
    commitment: Commitment,
    inclusion: WowAnchor,
    tip: WowAnchor,
    source_digest: [u8; 32],
}
impl VerifiedWowDeposit {
    pub(in crate::basicswap::protocol_vault_async) fn digest(&self) -> [u8; 32] {
        let mut hash = Sha256::new();
        hash.update(match self.asset { PrivacyAsset::Wownero => DOMAIN, PrivacyAsset::Monero => b"Smirk/native-xmr-deposit/v1\0" });
        hash.update(self.capsule);
        hash.update(self.transaction);
        hash.update(self.output_index.to_be_bytes());
        hash.update(self.global_index.to_be_bytes());
        hash.update(self.key.compress().to_bytes());
        hash.update(self.commitment.commit().compress().to_bytes());
        hash.update(self.commitment.amount.to_be_bytes());
        hash.update(self.inclusion.hash);
        hash.update(self.inclusion.height.to_be_bytes());
        hash.update(self.tip.hash);
        hash.update(self.tip.height.to_be_bytes());
        hash.update(self.source_digest);
        hash.finalize().into()
    }
    pub(in crate::basicswap::protocol_vault_async) fn anchor(&self) -> WowAnchor {
        WowAnchor {
            hash: self.tip.hash,
            height: self.tip.height,
        }
    }
    pub(in crate::basicswap::protocol_vault_async) fn transaction(&self) -> [u8; 32] {
        self.transaction
    }
    pub(in crate::basicswap::protocol_vault_async) fn amount(&self) -> u64 {
        self.commitment.amount
    }
    pub(in crate::basicswap::protocol_vault_async) fn global_index(&self) -> u64 {
        self.global_index
    }
    pub(in crate::basicswap::protocol_vault_async) fn capsule(&self) -> [u8; 32] {
        self.capsule
    }
    pub(in crate::basicswap::protocol_vault_async) fn tip_height(&self) -> u64 {
        self.tip.height
    }
    pub(in crate::basicswap::protocol_vault_async) fn signing_input(
        &self,
        decoys: &Decoys,
    ) -> Result<OutputWithDecoys> {
        let mut bytes = Zeroizing::new(Vec::new());
        bytes.extend_from_slice(&self.key.compress().to_bytes());
        self.key_offset
            .write(&mut *bytes)
            .map_err(|_| EvidenceError::Malformed)?;
        self.commitment
            .write(&mut *bytes)
            .map_err(|_| EvidenceError::Malformed)?;
        decoys
            .write(&mut *bytes)
            .map_err(|_| EvidenceError::Malformed)?;
        let mut reader = bytes.as_slice();
        let value = OutputWithDecoys::read(&mut reader).map_err(|_| EvidenceError::Malformed)?;
        if !reader.is_empty() {
            return Err(EvidenceError::Malformed);
        }
        Ok(value)
    }
    /// Public source bytes and validated associations only, sealed inside the native case.
    /// Decoding this record must not mint a fresh VerifiedWowDeposit.
    pub(in crate::basicswap::protocol_vault_async) fn stored_bytes(&self) -> Vec<u8> {
        let mut bytes = match self.asset { PrivacyAsset::Wownero => b"Smirk/stored-wow-deposit/v1\0".as_slice(), PrivacyAsset::Monero => b"Smirk/stored-xmr-deposit/v1\0".as_slice() }.to_vec();
        bytes.extend(self.capsule);
        bytes.extend(self.transaction);
        bytes.extend(self.output_index.to_be_bytes());
        bytes.extend(self.global_index.to_be_bytes());
        bytes.extend(self.inclusion.height.to_be_bytes());
        bytes.extend(self.inclusion.hash);
        bytes.extend(self.tip.height.to_be_bytes());
        bytes.extend(self.tip.hash);
        bytes.extend(self.source_digest);
        bytes.extend(
            u32::try_from(self.raw_transaction.len())
                .expect("validated transaction length")
                .to_be_bytes(),
        );
        bytes.extend(&self.raw_transaction);
        bytes
    }
}

pub(in crate::basicswap::protocol_vault_async) fn decode_hex(
    value: &str,
    maximum: usize,
) -> Result<Vec<u8>> {
    if value.is_empty() || value.len() > maximum.saturating_mul(2) || !value.len().is_multiple_of(2)
    {
        return Err(EvidenceError::Bounds);
    }
    hex::decode(value).map_err(|_| EvidenceError::Malformed)
}
pub(in crate::basicswap::protocol_vault_async) fn hash32(value: &str) -> Result<[u8; 32]> {
    decode_hex(value, 32)?
        .try_into()
        .map_err(|_| EvidenceError::Malformed)
}
pub(in crate::basicswap::protocol_vault_async) fn point(bytes: [u8; 32]) -> Result<Point> {
    let value = CompressedEdwardsY(bytes)
        .decompress()
        .ok_or(EvidenceError::Malformed)?;
    if value.is_identity() || !value.is_torsion_free() || value.compress().to_bytes() != bytes {
        return Err(EvidenceError::Malformed);
    }
    Ok(Point::from(value))
}
#[cfg(test)]
pub(in crate::basicswap::protocol_vault_async) fn parse_transaction(
    bytes: &[u8],
) -> Result<Transaction> {
    parse_transaction_for(PrivacyAsset::Wownero, bytes)
}
pub(in crate::basicswap::protocol_vault_async) fn parse_transaction_for(asset: PrivacyAsset, bytes: &[u8]) -> Result<Transaction> {
    if bytes.is_empty() || bytes.len() > MAX_TX {
        return Err(EvidenceError::Bounds);
    }
    let mut reader = bytes;
    let tx = Transaction::<monero_wallet::transaction::NotPruned>::read(&mut reader)
        .map_err(|_| EvidenceError::Malformed)?;
    if !reader.is_empty() || tx.serialize() != bytes {
        return Err(EvidenceError::Malformed);
    }
    if tx.version() != 2
        || tx.prefix().additional_timelock != Timelock::None
        || tx.prefix().outputs.is_empty()
        || tx.prefix().outputs.len() > 64
        || tx.prefix().extra.len() > 4096
        || tx
            .prefix()
            .inputs
            .iter()
            .any(|input| !matches!(input,Input::ToKey{key_offsets,..} if key_offsets.len()==asset.ring_len()))
    {
        return Err(EvidenceError::Unsupported);
    }
    match &tx {
        Transaction::V2 {
            proofs: Some(proofs),
            ..
        } if proofs.rct_type() == super::privacy_rct(asset) => (),
        _ => return Err(EvidenceError::Unsupported),
    }
    Ok(tx)
}
fn parse_block(source: &SourceBlock) -> Result<WowneroBlock> {
    let bytes = decode_hex(&source.blob, MAX_BLOCK)?;
    let mut reader = bytes.as_slice();
    let block = WowneroBlock::read(&mut reader).map_err(|_| EvidenceError::Malformed)?;
    if !reader.is_empty()
        || block.serialize().map_err(|_| EvidenceError::Malformed)? != bytes
        || block.hash().map_err(|_| EvidenceError::Malformed)? != hash32(&source.hash)?
        || u64::try_from(block.block.number()).map_err(|_| EvidenceError::Bounds)? != source.height
    {
        return Err(EvidenceError::Binding);
    }
    // The pinned first-cell mainnet schedule isHF20/type8. Future forks are unknown.
    if block.block.header.hardfork_version != 20 {
        return Err(EvidenceError::Unsupported);
    }
    Ok(block)
}

struct SelectedBlock { block: monero_wallet::block::Block, id: [u8; 32] }
impl SelectedBlock { fn hash(&self) -> [u8; 32] { self.id } }
fn parse_selected_block(asset: PrivacyAsset, source: &SourceBlock) -> Result<SelectedBlock> {
    match asset {
        PrivacyAsset::Wownero => {
            let block = parse_block(source)?;
            let id = block.hash().map_err(|_| EvidenceError::Malformed)?;
            Ok(SelectedBlock { block: block.block, id })
        }
        PrivacyAsset::Monero => {
            let bytes = decode_hex(&source.blob, MAX_BLOCK)?;
            let mut reader = bytes.as_slice();
            let block = monero_wallet::block::Block::read(&mut reader).map_err(|_| EvidenceError::Malformed)?;
            if !reader.is_empty() || block.serialize() != bytes || block.hash() != hash32(&source.hash)?
                || u64::try_from(block.number()).map_err(|_| EvidenceError::Bounds)? != source.height {
                return Err(EvidenceError::Binding);
            }
            // The supported Monero CLSAG/Bulletproof+ mainnet generation is HF16.
            if block.header.hardfork_version != 16 { return Err(EvidenceError::Unsupported); }
            let id = block.hash();
            Ok(SelectedBlock { block, id })
        }
    }
}

fn owned_output(
    tx: &Transaction,
    index: usize,
    joint_spend: Point,
    view: &Zeroizing<Scalar>,
) -> Result<Option<(Point, Zeroizing<Scalar>, Commitment)>> {
    let output = tx
        .prefix()
        .outputs
        .get(index)
        .ok_or(EvidenceError::Bounds)?;
    if output.amount.is_some() {
        return Err(EvidenceError::Unsupported);
    }
    let output_key = point(output.key.to_bytes())?;
    let mut extra = tx.prefix().extra.as_slice();
    let extra = Extra::read(&mut extra).map_err(|_| EvidenceError::Malformed)?;
    let (primary, additional) = extra.keys().ok_or(EvidenceError::Ownership)?;
    if primary.is_empty()
        || primary.len() > 2
        || additional
            .as_ref()
            .is_some_and(|keys| keys.len() != tx.prefix().outputs.len())
    {
        return Err(EvidenceError::Malformed);
    }
    let mut keys = primary;
    if let Some(additional) = additional {
        keys.push(additional[index]);
    }
    keys.sort_by_key(|key| key.compress().to_bytes());
    keys.dedup_by_key(|key| key.compress().to_bytes());
    let Transaction::V2 {
        proofs: Some(proofs),
        ..
    } = tx
    else {
        return Err(EvidenceError::Unsupported);
    };
    let mut found = None;
    for key in keys {
        let key = point(key.compress().to_bytes())?;
        let ecdh = Zeroizing::new((key.into() * (**view).into()).mul_by_cofactor());
        let mut derivation = Zeroizing::new(ecdh.compress().to_bytes().to_vec());
        VarInt::write(&index, &mut *derivation).map_err(|_| EvidenceError::Malformed)?;
        let tag = keccak256([b"view_tag".as_slice(), derivation.as_slice()].concat())[0];
        if output.view_tag.is_some_and(|value| value != tag) {
            continue;
        }
        let offset = Zeroizing::new(Scalar::hash(&*derivation));
        let derived = ED25519_BASEPOINT_POINT * (*offset).into() + joint_spend.into();
        if derived.compress().to_bytes() != output.key.to_bytes() {
            continue;
        }
        let mut mask_input = Zeroizing::new(b"commitment_mask".to_vec());
        mask_input.extend(<[u8; 32]>::from(*offset));
        let mask = Scalar::hash(&*mask_input);
        let mut amount_input = Zeroizing::new(b"amount".to_vec());
        amount_input.extend(<[u8; 32]>::from(*offset));
        let amount_mask = Zeroizing::new(keccak256(&*amount_input));
        let EncryptedAmount::Compact { amount } = proofs
            .base
            .encrypted_amounts
            .get(index)
            .ok_or(EvidenceError::Malformed)?
        else {
            return Err(EvidenceError::Unsupported);
        };
        let mut opened = [0u8; 8];
        for i in 0..8 {
            opened[i] = amount[i] ^ amount_mask[i];
        }
        let commitment = Commitment::new(mask, u64::from_le_bytes(opened));
        // WOW type 8 writes C/8; Monero type 6 writes C directly.
        let wire_commitment = point(
            proofs
                .base
                .commitments
                .get(index)
                .ok_or(EvidenceError::Malformed)?
                .to_bytes(),
        )?;
        let expected = commitment.commit().compress().to_bytes();
        let actual = match proofs.rct_type() {
            RctType::WowneroClsagBulletproofPlus => wire_commitment.into().mul_by_cofactor().compress().to_bytes(),
            RctType::ClsagBulletproofPlus => wire_commitment.compress().to_bytes(),
            _ => return Err(EvidenceError::Unsupported),
        };
        if actual != expected {
            return Err(EvidenceError::Amount);
        }
        if found.is_some() {
            return Err(EvidenceError::Ownership);
        }
        found = Some((output_key, offset, commitment));
    }
    Ok(found)
}

pub(in crate::basicswap::protocol_vault_async) fn admit(
    capsule: &SettlementCapsule,
    raw: &[u8],
) -> Result<VerifiedWowDeposit> {
    capsule.validate().map_err(|_| EvidenceError::Binding)?;
    if raw.is_empty() || raw.len() > MAX_FRAME {
        return Err(EvidenceError::Bounds);
    }
    let source: SourceEvidence =
        serde_json::from_slice(raw).map_err(|_| EvidenceError::Malformed)?;
    if source.schema_version != 1
        || source.inclusion_height == 0
        || source.inclusion_height < capsule.wow_restore_origin
        || source.tip_height < source.inclusion_height
        || source.blocks.0.is_empty()
        || source
            .blocks
            .0
            .windows(2)
            .any(|pair| pair[0].height >= pair[1].height)
        || (!source.ring.0.is_empty() && source.ring.0.len() != capsule.chain_pair.privacy.ring_len())
        || source.output_indices.0.is_empty()
        || source
            .output_indices
            .0
            .windows(2)
            .any(|pair| pair[0] >= pair[1])
    {
        return Err(EvidenceError::Malformed);
    }
    let confirmations = source
        .tip_height
        .checked_sub(source.inclusion_height)
        .and_then(|n| n.checked_add(1))
        .ok_or(EvidenceError::Bounds)?;
    if confirmations < u64::from(capsule.wow_min_confirmations.max(10)) {
        return Err(EvidenceError::DepositConfirmations);
    }
    let mut blocks = Vec::new();
    for block in &source.blocks.0 {
        blocks.push(parse_selected_block(capsule.chain_pair.privacy, block)?);
    }
    let find = |height: u64| {
        source
            .blocks
            .0
            .iter()
            .position(|block| block.height == height)
            .ok_or(EvidenceError::Unknown)
    };
    let inclusion = find(source.inclusion_height)?;
    let tip = find(source.tip_height)?;
    if blocks[tip].hash() != hash32(&source.tip_hash)? {
        return Err(EvidenceError::Binding);
    }
    let parent = find(
        source
            .tip_height
            .checked_sub(1)
            .ok_or(EvidenceError::Bounds)?,
    )?;
    if blocks[tip].block.header.previous
        != blocks[parent].hash()
    {
        return Err(EvidenceError::Reorg);
    }
    if let Some(anchor) = &capsule.wow_anchor {
        if source.tip_height < anchor.height
            || blocks[find(anchor.height)?].hash() != anchor.hash
        {
            return Err(EvidenceError::Reorg);
        }
    }
    let raw_transaction = decode_hex(&source.transaction_blob, MAX_TX)?;
    let tx = parse_transaction_for(capsule.chain_pair.privacy, &raw_transaction)?;
    let transaction = tx.hash();
    if transaction != hash32(&source.transaction)?
        || blocks[inclusion]
            .block
            .transactions
            .iter()
            .filter(|hash| **hash == transaction)
            .count()
            != 1
    {
        return Err(EvidenceError::Binding);
    }
    if source.output_indices.0.len() != tx.prefix().outputs.len()
        || source.outputs.0.len() != tx.prefix().outputs.len()
    {
        return Err(EvidenceError::Unknown);
    }
    let joint = point(capsule.wow_joint_spend32)?;
    let view = Zeroizing::new(
        Scalar::read(&mut capsule.wow_view.as_slice()).map_err(|_| EvidenceError::Binding)?,
    );
    if (ED25519_BASEPOINT_POINT * (*view).into())
        .compress()
        .to_bytes()
        != capsule.wow_joint_view32
    {
        return Err(EvidenceError::Binding);
    }
    let mut found = None;
    for index in 0..tx.prefix().outputs.len() {
        let Some((key, key_offset, commitment)) = owned_output(&tx, index, joint, &view)? else {
            continue;
        };
        if commitment.amount != capsule.wow_amount {
            return Err(EvidenceError::Amount);
        }
        let report = &source.outputs.0[index];
        if report.global_index != source.output_indices.0[index]
            || hash32(&report.key)? != key.compress().to_bytes()
            || hash32(&report.commitment)? != commitment.commit().compress().to_bytes()
            || hash32(&report.transaction)? != transaction
            || report.height != source.inclusion_height
            || !report.unlocked_report
        {
            return Err(EvidenceError::Unknown);
        }
        if found.is_some() {
            return Err(EvidenceError::Ownership);
        }
        found = Some(VerifiedWowDeposit {
            asset: capsule.chain_pair.privacy,
            capsule: capsule.digest(),
            transaction,
            raw_transaction: raw_transaction.clone(),
            output_index: u32::try_from(index).map_err(|_| EvidenceError::Bounds)?,
            global_index: report.global_index,
            key,
            key_offset,
            commitment,
            inclusion: WowAnchor {
                height: source.inclusion_height,
                hash: blocks[inclusion].hash(),
            },
            tip: WowAnchor {
                height: source.tip_height,
                hash: blocks[tip].hash(),
            },
            source_digest: Sha256::digest(raw).into(),
        });
    }
    // A ring is only used by the later fixed sweep verifier, never a release permit.
    let _ = source.ring;
    found.ok_or(EvidenceError::Ownership)
}

/// Fixed read-only request for the exact retained sweep and its deposit anchor.
pub(in crate::basicswap::protocol_vault_async) fn retained_sweep_request(
    capsule: &SettlementCapsule, signed: &[u8],
) -> Result<serde_json::Value> {
    capsule.validate().map_err(|_| EvidenceError::Binding)?;
    let anchor = capsule.wow_anchor.as_ref().ok_or(EvidenceError::Unknown)?;
    if anchor.height == 0 || anchor.height > 9_007_199_254_740_991 {
        return Err(EvidenceError::Bounds);
    }
    let transaction = parse_transaction_for(capsule.chain_pair.privacy, signed)?.hash();
    Ok(serde_json::json!({"transaction":hex::encode(transaction),"prior_tip_height":anchor.height}))
}

/// Positive inclusion of a previously validated exact sweep, relative to the selected node.
/// This is not a cross-chain terminal permit and makes no chainwork claim.
pub(in crate::basicswap::protocol_vault_async) struct VerifiedSweepInclusion {
    pub(in crate::basicswap::protocol_vault_async) transaction: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) source_digest: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) tip_height: u64,
    pub(in crate::basicswap::protocol_vault_async) tip_hash: [u8; 32],
}

pub(in crate::basicswap::protocol_vault_async) fn verify_retained_sweep_inclusion(
    capsule: &SettlementCapsule, signed: &[u8], raw: &[u8],
) -> Result<VerifiedSweepInclusion> {
    capsule.validate().map_err(|_| EvidenceError::Binding)?;
    if signed.is_empty() || raw.is_empty() || raw.len() > MAX_FRAME {
        return Err(EvidenceError::Bounds);
    }
    let source: SourceEvidence = serde_json::from_slice(raw).map_err(|_| EvidenceError::Malformed)?;
    if source.schema_version != 1 || source.inclusion_height == 0
        || source.inclusion_height < capsule.wow_restore_origin
        || source.tip_height < source.inclusion_height || source.blocks.0.is_empty()
        || source.blocks.0.windows(2).any(|p| p[0].height >= p[1].height)
    { return Err(EvidenceError::Malformed); }
    let confirmations = source.tip_height.checked_sub(source.inclusion_height)
        .and_then(|n| n.checked_add(1)).ok_or(EvidenceError::Bounds)?;
    if confirmations < u64::from(capsule.wow_min_confirmations.max(10)) {
        return Err(EvidenceError::DepositConfirmations);
    }
    let wire = decode_hex(&source.transaction_blob, MAX_TX)?;
    if wire != signed { return Err(EvidenceError::Binding); }
    let tx = parse_transaction_for(capsule.chain_pair.privacy, &wire)?;
    if tx.hash() != hash32(&source.transaction)? { return Err(EvidenceError::Binding); }
    let blocks: Vec<_> = source.blocks.0.iter().map(|block| parse_selected_block(capsule.chain_pair.privacy, block)).collect::<Result<_>>()?;
    let find = |height| source.blocks.0.iter().position(|b| b.height == height).ok_or(EvidenceError::Unknown);
    let inclusion = find(source.inclusion_height)?;
    let tip = find(source.tip_height)?;
    let tip_hash = blocks[tip].hash();
    if tip_hash != hash32(&source.tip_hash)? { return Err(EvidenceError::Binding); }
    let parent = find(source.tip_height.checked_sub(1).ok_or(EvidenceError::Bounds)?)?;
    if blocks[tip].block.header.previous != blocks[parent].hash() {
        return Err(EvidenceError::Reorg);
    }
    let anchor = capsule.wow_anchor.as_ref().ok_or(EvidenceError::Unknown)?;
    if source.tip_height < anchor.height || blocks[find(anchor.height)?].hash() != anchor.hash {
        return Err(EvidenceError::Reorg);
    }
    if blocks[inclusion].block.transactions.iter().filter(|id| **id == tx.hash()).count() != 1 {
        return Err(EvidenceError::Binding);
    }
    Ok(VerifiedSweepInclusion { transaction: tx.hash(), source_digest: Sha256::digest(raw).into(),
        tip_height: source.tip_height, tip_hash })
}

/// Accept only the exact source frame which minted this native proof.
pub(in crate::basicswap::protocol_vault_async) fn ring_for_sweep(
    deposit: &VerifiedWowDeposit,
    raw: &[u8],
) -> Result<Decoys> {
    if raw.len() > MAX_FRAME || <[u8; 32]>::from(Sha256::digest(raw)) != deposit.source_digest {
        return Err(EvidenceError::Binding);
    }
    let source: SourceEvidence =
        serde_json::from_slice(raw).map_err(|_| EvidenceError::Malformed)?;
    if source.ring.0.len() != deposit.asset.ring_len()
        || source
            .ring
            .0
            .windows(2)
            .any(|pair| pair[0].global_index >= pair[1].global_index)
    {
        return Err(EvidenceError::Unknown);
    }
    let mut offsets = Vec::new();
    let mut points = Vec::new();
    let mut signer = None;
    let mut previous = 0;
    let mut keys = std::collections::BTreeSet::new();
    for (index, member) in source.ring.0.iter().enumerate() {
        let key = point(hash32(&member.key)?)?;
        let commitment = point(hash32(&member.commitment)?)?;
        let transaction = hash32(&member.transaction)?;
        if !keys.insert(key.compress().to_bytes()) {
            return Err(EvidenceError::RingDuplicateKeys);
        }
        if member.height == 0
            || member.height > deposit.tip.height
            || deposit.tip.height - member.height + 1 < match deposit.asset { PrivacyAsset::Wownero => WOWNERO_RING_SPENDABLE_AGE, PrivacyAsset::Monero => 10 }
        {
            return Err(EvidenceError::RingYoung);
        }
        if !member.unlocked_report {
            return Err(EvidenceError::RingLocked);
        }
        if member.global_index == deposit.global_index {
            if signer.is_some()
                || key != deposit.key
                || commitment != deposit.commitment.commit()
                || transaction != deposit.transaction
                || member.height != deposit.inclusion.height
            {
                return Err(EvidenceError::Binding);
            }
            signer = Some(u8::try_from(index).map_err(|_| EvidenceError::Bounds)?);
        }
        offsets.push(
            member
                .global_index
                .checked_sub(previous)
                .ok_or(EvidenceError::Malformed)?,
        );
        previous = member.global_index;
        points.push([key, commitment]);
    }
    Decoys::new(offsets, signer.ok_or(EvidenceError::Unknown)?, points)
        .ok_or(EvidenceError::Malformed)
}

/// Historical input reconstruction is deliberately a different type from a fresh deposit proof.
pub(in crate::basicswap::protocol_vault_async) struct StoredWowInput(VerifiedWowDeposit);
impl StoredWowInput {
    pub(in crate::basicswap::protocol_vault_async) fn global_index(&self) -> u64 {
        self.0.global_index
    }
    pub(in crate::basicswap::protocol_vault_async) fn transaction(&self) -> [u8; 32] {
        self.0.transaction
    }

    pub(in crate::basicswap::protocol_vault_async) fn digest(&self) -> [u8; 32] {
        self.0.digest()
    }
    pub(in crate::basicswap::protocol_vault_async) fn amount(&self) -> u64 {
        self.0.commitment.amount
    }
    pub(in crate::basicswap::protocol_vault_async) fn signing_input(
        &self,
        decoys: &Decoys,
    ) -> Result<OutputWithDecoys> {
        self.0.signing_input(decoys)
    }
    pub(in crate::basicswap::protocol_vault_async) fn validate_decoys(
        &self,
        decoys: &Decoys,
    ) -> Result<()> {
        if decoys.len() != self.0.asset.ring_len()
            || decoys
                .positions()
                .get(usize::from(decoys.signer_index()))
                .copied()
                != Some(self.0.global_index)
            || decoys.signer_ring_members() != [self.0.key, self.0.commitment.commit()]
        {
            return Err(EvidenceError::Binding);
        }
        for members in decoys.ring() {
            for member in members {
                point(member.compress().to_bytes())?;
            }
        }
        Ok(())
    }
    pub(in crate::basicswap::protocol_vault_async) fn key_image(
        &self,
        spend: &Zeroizing<Scalar>,
    ) -> Result<monero_wallet::ed25519::CompressedPoint> {
        let input = Zeroizing::new((**spend).into() + (*self.0.key_offset).into());
        if (ED25519_BASEPOINT_POINT * *input).compress().to_bytes()
            != self.0.key.compress().to_bytes()
        {
            return Err(EvidenceError::Binding);
        }
        Ok(
            Point::from(Point::biased_hash(self.0.key.compress().to_bytes()).into() * *input)
                .compress(),
        )
    }
}
pub(in crate::basicswap::protocol_vault_async) fn take<const N: usize>(
    reader: &mut &[u8],
) -> Result<[u8; N]> {
    if reader.len() < N {
        return Err(EvidenceError::Malformed);
    }
    let (value, rest) = reader.split_at(N);
    *reader = rest;
    value.try_into().map_err(|_| EvidenceError::Malformed)
}
pub(in crate::basicswap::protocol_vault_async) fn take_vec(
    reader: &mut &[u8],
    maximum: usize,
) -> Result<Vec<u8>> {
    let len = u32::from_be_bytes(take(reader)?) as usize;
    if len > maximum || reader.len() < len {
        return Err(EvidenceError::Bounds);
    }
    let (value, rest) = reader.split_at(len);
    *reader = rest;
    Ok(value.to_vec())
}
pub(in crate::basicswap::protocol_vault_async) fn restore_for_sweep(
    capsule: &SettlementCapsule,
    bytes: &[u8],
) -> Result<StoredWowInput> {
    let prefix: &[u8] = match capsule.chain_pair.privacy { PrivacyAsset::Wownero => b"Smirk/stored-wow-deposit/v1\0", PrivacyAsset::Monero => b"Smirk/stored-xmr-deposit/v1\0" };
    if bytes.len() > MAX_TX + 512 || !bytes.starts_with(prefix) {
        return Err(EvidenceError::Bounds);
    }
    capsule.validate().map_err(|_| EvidenceError::Binding)?;
    let mut reader = &bytes[prefix.len()..];
    let binding = take(&mut reader)?;
    let transaction = take(&mut reader)?;
    let output_index = u32::from_be_bytes(take(&mut reader)?);
    let global_index = u64::from_be_bytes(take(&mut reader)?);
    let inclusion_height = u64::from_be_bytes(take(&mut reader)?);
    let inclusion_hash = take(&mut reader)?;
    let tip_height = u64::from_be_bytes(take(&mut reader)?);
    let tip_hash = take(&mut reader)?;
    let source_digest = take(&mut reader)?;
    let raw = take_vec(&mut reader, MAX_TX)?;
    if !reader.is_empty()
        || binding != capsule.digest()
        || inclusion_height == 0
        || tip_height < inclusion_height
        || tip_height - inclusion_height + 1 < u64::from(capsule.wow_min_confirmations.max(10))
        || [transaction, inclusion_hash, tip_hash, source_digest].contains(&[0; 32])
    {
        return Err(EvidenceError::Binding);
    }
    let tx = parse_transaction_for(capsule.chain_pair.privacy, &raw)?;
    if tx.hash() != transaction {
        return Err(EvidenceError::Binding);
    }
    let view = Zeroizing::new(
        Scalar::read(&mut capsule.wow_view.as_slice()).map_err(|_| EvidenceError::Binding)?,
    );
    let (key, key_offset, commitment) = owned_output(
        &tx,
        output_index as usize,
        point(capsule.wow_joint_spend32)?,
        &view,
    )?
    .ok_or(EvidenceError::Ownership)?;
    if commitment.amount != capsule.wow_amount {
        return Err(EvidenceError::Amount);
    }
    Ok(StoredWowInput(VerifiedWowDeposit {
        asset: capsule.chain_pair.privacy,
        capsule: binding,
        transaction,
        raw_transaction: raw,
        output_index,
        global_index,
        key,
        key_offset,
        commitment,
        inclusion: WowAnchor {
            height: inclusion_height,
            hash: inclusion_hash,
        },
        tip: WowAnchor {
            height: tip_height,
            hash: tip_hash,
        },
        source_digest,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tracked_monero_clsag_vector_is_not_wownero() {
        let vector: serde_json::Value = serde_json::from_str(include_str!("../../../monero-oxide/monero-oxide/src/tests/vectors/clsag_tx.json")).unwrap();
        let raw = hex::decode(vector["hex"].as_str().unwrap()).unwrap();
        let tx = parse_transaction_for(PrivacyAsset::Monero, &raw).unwrap();
        assert_eq!(tx.serialize(), raw);
        assert!(parse_transaction_for(PrivacyAsset::Wownero, &raw).is_err());
        let wow: SourceEvidence = serde_json::from_slice(include_bytes!("../../tests/fixtures/wownero-hf20-public-evidence.json")).unwrap();
        let wire = decode_hex(&wow.transaction_blob, MAX_TX).unwrap();
        assert!(parse_transaction_for(PrivacyAsset::Wownero, &wire).is_ok());
        assert!(parse_transaction_for(PrivacyAsset::Monero, &wire).is_err());
    }
    #[test]
    fn monero_block_parser_binds_format_height_hash_and_fork() {
        use monero_wallet::{block::{Block, BlockHeader}, transaction::TransactionPrefix};
        let block = Block::new(BlockHeader { hardfork_version:16, hardfork_signal:16, timestamp:1, previous:[0;32], nonce:0 },
            Transaction::V2 { prefix:TransactionPrefix { additional_timelock:Timelock::None, inputs:vec![Input::Gen(1)], outputs:vec![], extra:vec![] }, proofs:None }, vec![]).unwrap();
        let source=SourceBlock { height:1, hash:hex::encode(block.hash()), blob:hex::encode(block.serialize()) };
        assert!(parse_selected_block(PrivacyAsset::Monero, &source).is_ok());
        assert!(parse_selected_block(PrivacyAsset::Wownero, &source).is_err());
        let wrong=SourceBlock {height:2,hash:source.hash.clone(),blob:source.blob.clone()};
        assert!(parse_selected_block(PrivacyAsset::Monero, &wrong).is_err());
        let wrong=SourceBlock {height:1,hash:hex::encode([2u8;32]),blob:source.blob.clone()};
        assert!(parse_selected_block(PrivacyAsset::Monero, &wrong).is_err());
    }
    use curve25519_dalek::scalar::Scalar as EdScalar;
    use monero_wallet::{
        address::{AddressType, MoneroAddress, Network},
        interface::FeeRate,
        send::{Change, SignableTransaction},
    };
    use rand_chacha::{rand_core::SeedableRng, ChaCha20Rng};

    // Public chain evidence from the actual Rust collector. No wallet keys or
    // custody data are needed to verify block parsing, IDs and positive membership.
    // SHA256: 1370647149c62323c503a063becfd998e87b419d6e4b1a35d5735b1939514728.
    const REAL_HF20: &[u8] =
        include_bytes!("../../tests/fixtures/wownero-hf20-public-evidence.json");

    #[test]
    fn actual_wownero_hf20_blocks_and_transaction_are_canonical() {
        let source: SourceEvidence = serde_json::from_slice(REAL_HF20).unwrap();
        let transaction =
            parse_transaction(&decode_hex(&source.transaction_blob, MAX_TX).unwrap()).unwrap();
        assert_eq!(transaction.hash(), hash32(&source.transaction).unwrap());
        assert_eq!(
            transaction.prefix().outputs.len(),
            source.output_indices.0.len()
        );
        assert_eq!(transaction.prefix().outputs.len(), source.outputs.0.len());
        let extra = Extra::read(&mut transaction.prefix().extra.as_slice()).unwrap();
        let (primary, additional) = extra.keys().unwrap();
        assert!(!primary.is_empty() && primary.len() <= 2);
        assert!(additional
            .as_ref()
            .is_none_or(|keys| keys.len() == transaction.prefix().outputs.len()));
        let Transaction::V2 {
            proofs: Some(proofs),
            ..
        } = &transaction
        else {
            panic!("full type8 proofs required")
        };
        for (index, (output, report)) in transaction
            .prefix()
            .outputs
            .iter()
            .zip(&source.outputs.0)
            .enumerate()
        {
            assert_eq!(
                point(output.key.to_bytes()).unwrap().compress().to_bytes(),
                hash32(&report.key).unwrap()
            );
            let commitment = point(proofs.base.commitments[index].to_bytes()).unwrap();
            assert_eq!(
                commitment.into().mul_by_cofactor().compress().to_bytes(),
                hash32(&report.commitment).unwrap()
            );
            assert_eq!(report.global_index, source.output_indices.0[index]);
            assert_eq!(report.height, source.inclusion_height);
            assert_eq!(hash32(&report.transaction).unwrap(), transaction.hash());
            assert!(report.unlocked_report);
            assert!(matches!(
                proofs.base.encrypted_amounts[index],
                EncryptedAmount::Compact { .. }
            ));
        }
        let blocks: Vec<_> = source
            .blocks
            .0
            .iter()
            .map(|b| parse_block(b).unwrap())
            .collect();
        let inclusion = source
            .blocks
            .0
            .iter()
            .position(|b| b.height == source.inclusion_height)
            .unwrap();
        assert_eq!(
            blocks[inclusion]
                .block
                .transactions
                .iter()
                .filter(|id| **id == transaction.hash())
                .count(),
            1
        );
        let tip = source
            .blocks
            .0
            .iter()
            .position(|b| b.height == source.tip_height)
            .unwrap();
        let parent = source
            .blocks
            .0
            .iter()
            .position(|b| b.height + 1 == source.tip_height)
            .unwrap();
        assert_eq!(
            blocks[tip].hash().unwrap(),
            hash32(&source.tip_hash).unwrap()
        );
        assert_eq!(
            blocks[tip].block.header.previous,
            blocks[parent].hash().unwrap()
        );
        for (block, supplied) in blocks.iter().zip(&source.blocks.0) {
            assert!(block.miner_signature.is_some());
            assert_eq!(
                block.serialize().unwrap(),
                decode_hex(&supplied.blob, MAX_BLOCK).unwrap()
            );
            let mut signature_changed = block.clone();
            signature_changed.miner_signature.as_mut().unwrap().0[0] ^= 1;
            assert_ne!(signature_changed.hash().unwrap(), block.hash().unwrap());
            let mut vote_changed = block.clone();
            vote_changed.miner_signature.as_mut().unwrap().1 ^= 1;
            assert_ne!(vote_changed.hash().unwrap(), block.hash().unwrap());
        }
    }

    #[test]
    fn actual_wownero_header_requires_complete_canonical_signed_fields() {
        let source: SourceEvidence = serde_json::from_slice(REAL_HF20).unwrap();
        for supplied in &source.blocks.0 {
            let raw = decode_hex(&supplied.blob, MAX_BLOCK).unwrap();
            // This is the production failure: the generic Monero parser cannot
            // consume a canonical HF20 Wownero block.
            let mut old = raw.as_slice();
            assert!(monero_wallet::block::Block::read(&mut old).is_err());
            let mut after_header = raw.as_slice();
            monero_wallet::block::BlockHeader::read(&mut after_header).unwrap();
            let header_length = raw.len() - after_header.len();
            for end in header_length..header_length + 66 {
                assert!(WowneroBlock::read(&mut &raw[..end]).is_err());
            }
            let mut changed = serde_json::json!({"height":supplied.height,"hash":supplied.hash,"blob":supplied.blob});
            let mut appended = raw.clone();
            appended.push(0);
            changed["blob"] = hex::encode(appended).into();
            assert!(matches!(
                parse_block(&serde_json::from_value(changed.clone()).unwrap()),
                Err(EvidenceError::Binding)
            ));
            let mut modified = raw.clone();
            modified[header_length] ^= 1;
            changed["blob"] = hex::encode(modified).into();
            assert!(matches!(
                parse_block(&serde_json::from_value(changed.clone()).unwrap()),
                Err(EvidenceError::Binding)
            ));
            let mut noncanonical = vec![0x94, 0x00];
            noncanonical.extend_from_slice(&raw[1..]);
            changed["blob"] = hex::encode(noncanonical).into();
            assert!(parse_block(&serde_json::from_value(changed).unwrap()).is_err());
        }
    }

    // Synthetic wallet-produced full type8 bytes exercise the actual raw parser,
    // compact amount opening and legacy wireC/8 normalization independently.
    fn synthetic_privacy(asset: PrivacyAsset, entropy: &Zeroizing<[u8; 64]>) -> (Transaction, Point, Zeroizing<Scalar>) {
        let scalar = |n: u64| Scalar::from(EdScalar::from(n));
        let point = |n: u64| Point::from(ED25519_BASEPOINT_POINT * EdScalar::from(n));
        let sender = Zeroizing::new(scalar(17));
        let offset = scalar(19);
        let input_key = point(36);
        let input_commitment = Commitment::new(scalar(23), 1_000_000_000_000);
        let mut members: Vec<[Point; 2]> =
            (0..asset.ring_len() as u64).map(|i| [point(100 + i), point(200 + i)]).collect();
        members[7] = [input_key, input_commitment.commit()];
        let ring = Decoys::new(vec![1; asset.ring_len()], 7, members).unwrap();
        let mut input = Vec::new();
        input.extend(input_key.compress().to_bytes());
        offset.write(&mut input).unwrap();
        input_commitment.write(&mut input).unwrap();
        ring.write(&mut input).unwrap();
        let input = OutputWithDecoys::read(&mut input.as_slice()).unwrap();
        let destination =
            MoneroAddress::new(Network::Mainnet, AddressType::Legacy, point(29), point(31));
        let intent = SignableTransaction::new(
            super::super::privacy_rct(asset),
            Zeroizing::new(entropy[..32].try_into().unwrap()),
            vec![input],
            vec![(destination, 1)],
            Change::fingerprintable(Some(destination)),
            Vec::new(),
            FeeRate::new(1, 1).unwrap(),
        )
        .unwrap();
        let tx = intent
            .sign(
                &mut ChaCha20Rng::from_seed(entropy[32..].try_into().unwrap()),
                &sender,
            )
            .unwrap();
        (tx, point(29), Zeroizing::new(scalar(31)))
    }
    fn synthetic_type8(entropy: &Zeroizing<[u8; 64]>) -> (Transaction, Point, Zeroizing<Scalar>) {
        synthetic_privacy(PrivacyAsset::Wownero, entropy)
    }

    #[test]
    fn monero_native_output_opening_uses_direct_commitment_and_sixteen_member_ring() {
        let entropy = Zeroizing::new([37; 64]);
        let (tx, spend, view) = synthetic_privacy(PrivacyAsset::Monero, &entropy);
        let parsed = parse_transaction_for(PrivacyAsset::Monero, &tx.serialize()).unwrap();
        assert!(parse_transaction_for(PrivacyAsset::Wownero, &tx.serialize()).is_err());
        let Transaction::V2 { proofs: Some(ref proofs), .. } = parsed else { panic!("missing proofs") };
        assert_eq!(proofs.rct_type(), RctType::ClsagBulletproofPlus);
        let mut sum = 0;
        for i in 0..parsed.prefix().outputs.len() {
            let (_, _, commitment) = owned_output(&parsed, i, spend, &view).unwrap().unwrap();
            assert_eq!(proofs.base.commitments[i].to_bytes(), commitment.commit().compress().to_bytes());
            sum += commitment.amount;
        }
        assert_eq!(sum + proofs.base.fee, 1_000_000_000_000);
    }

    #[test]
    fn full_raw_type8_opens_compact_amount_and_normalizes_commitment() {
        let mut entropy = Zeroizing::new([0; 64]);
        rand_core::RngCore::try_fill_bytes(&mut rand_core::OsRng, &mut *entropy)
            .expect("synthetic fixture entropy unavailable");
        let (tx, spend, view) = synthetic_type8(&entropy);
        let raw = tx.serialize();
        let (replay, _, _) = synthetic_type8(&entropy);
        assert_eq!(
            raw,
            replay.serialize(),
            "retained wallet entropy must reproduce exact proof and signature bytes"
        );
        let parsed = parse_transaction(&raw).unwrap();
        assert_eq!(parsed.hash(), tx.hash());
        let mut sum = 0u64;
        for index in 0..parsed.prefix().outputs.len() {
            let (_, _, opened) = owned_output(&parsed, index, spend, &view).unwrap().unwrap();
            sum += opened.amount;
            let Transaction::V2 {
                proofs: Some(ref proofs),
                ..
            } = parsed
            else {
                panic!("missing proofs")
            };
            let wire = point(proofs.base.commitments[index].to_bytes()).unwrap();
            assert_ne!(
                wire.compress().to_bytes(),
                opened.commit().compress().to_bytes()
            );
            assert_eq!(
                wire.into().mul_by_cofactor().compress().to_bytes(),
                opened.commit().compress().to_bytes()
            );
        }
        let Transaction::V2 {
            proofs: Some(ref proofs),
            ..
        } = parsed
        else {
            panic!("missing proofs")
        };
        assert_eq!(sum + proofs.base.fee, 1_000_000_000_000);
        assert!(
            owned_output(&parsed, 0, Point::from(ED25519_BASEPOINT_POINT), &view)
                .unwrap()
                .is_none()
        );
        let mut wrong = parsed.clone();
        let Transaction::V2 {
            proofs: Some(ref mut proofs),
            ..
        } = wrong
        else {
            panic!("missing proofs")
        };
        let full = point(proofs.base.commitments[0].to_bytes())
            .unwrap()
            .into()
            .mul_by_cofactor();
        proofs.base.commitments[0] = Point::from(full).compress();
        assert!(matches!(
            owned_output(&wrong, 0, spend, &view),
            Err(EvidenceError::Amount)
        ));
        let mut trailing = raw;
        trailing.push(0);
        assert!(parse_transaction(&trailing).is_err());
    }

    #[test]
    fn ring_maturity_and_duplicate_keys_keep_distinct_refusals() {
        let point = |n: u64| Point::from(ED25519_BASEPOINT_POINT * EdScalar::from(n));
        let commitment = Commitment::new(Scalar::from(EdScalar::from(23u64)), 1000);
        let mut source: serde_json::Value = serde_json::from_slice(REAL_HF20).unwrap();
        source["ring"] = serde_json::Value::Array((0..22).map(|i| serde_json::json!({
            "global_index":i+1,"key":hex::encode(point(100+i).compress().to_bytes()),
            "commitment":hex::encode(if i==0 {commitment.commit()} else {point(200+i)}.compress().to_bytes()),
            "transaction":hex::encode([7u8;32]),"height":100,"unlocked_report":true
        })).collect());
        let check = |value: &serde_json::Value, tip: u64| {
            let raw = serde_json::to_vec(value).unwrap();
            let deposit = VerifiedWowDeposit {asset:PrivacyAsset::Wownero,capsule:[1;32],transaction:[7;32],raw_transaction:vec![],
                output_index:0,global_index:1,key:point(100),key_offset:Zeroizing::new(Scalar::from(EdScalar::from(3u64))),
                commitment:commitment.clone(),inclusion:WowAnchor{height:100,hash:[2;32]},tip:WowAnchor{height:tip,hash:[3;32]},
                source_digest:Sha256::digest(&raw).into()};
            ring_for_sweep(&deposit,&raw)
        };
        assert!(check(&source,110).is_ok());
        let mut boundary=source.clone();boundary["ring"][1]["height"]=107.into();
        assert!(check(&boundary,110).is_ok(), "four confirmations is the Wownero spendable boundary");
        let sampled:serde_json::Value=serde_json::from_slice(include_bytes!("../../tests/fixtures/wownero-public-ring-sample.json")).unwrap();
        let mut actual=source.clone();
        let indices=sampled["indices"].as_array().unwrap();
        let outputs=sampled["outputs"]["outs"].as_array().unwrap();
        let tip=sampled["tipHeight"].as_u64().unwrap();
        assert_eq!(indices.len(),outputs.len());
        let mut ring:Vec<_>=indices.iter().zip(outputs).map(|(index,row)|serde_json::json!({
            "global_index":index,"key":row["key"],"commitment":row["mask"],"transaction":row["txid"],
            "height":row["height"],"unlocked_report":row["unlocked"]
        })).collect();
        // Preserve the exact public decoy records and tip, adding only a synthetic signer.
        // This checks ring admission, not deposit ownership or selected-node membership.
        assert!(indices.iter().all(|index|index.as_u64().unwrap()>1));
        ring.push(source["ring"][0].clone());ring.sort_by_key(|row|row["global_index"].as_u64().unwrap());
        actual["ring"]=ring.into();
        assert!(outputs.iter().any(|row|tip-row["height"].as_u64().unwrap()+1<10));
        assert!(check(&actual,tip).is_ok(), "real weighted decoys accepted under Wownero four-block age");
        let mut changed=source.clone();changed["ring"][1]["unlocked_report"]=false.into();
        assert!(matches!(check(&changed,110),Err(EvidenceError::RingLocked)));
        for height in [0,108,111] {
            let mut changed=source.clone();changed["ring"][1]["height"]=height.into();
            assert!(matches!(check(&changed,110),Err(EvidenceError::RingYoung)));
        }
        let mut changed=source.clone();changed["ring"][1]["key"]=source["ring"][0]["key"].clone();
        assert!(matches!(check(&changed,110),Err(EvidenceError::RingDuplicateKeys)));
        let mut changed=source.clone();changed["ring"][0]["transaction"]=hex::encode([8u8;32]).into();
        assert!(matches!(check(&changed,110),Err(EvidenceError::Binding)));
    }

    #[test]
    fn monero_ring_requires_sixteen_members_and_ten_confirmations() {
        let point = |n: u64| Point::from(ED25519_BASEPOINT_POINT * EdScalar::from(n));
        let commitment = Commitment::new(Scalar::from(EdScalar::from(23u64)), 1000);
        let mut source: serde_json::Value = serde_json::from_slice(REAL_HF20).unwrap();
        source["ring"] = serde_json::Value::Array((0..16).map(|i| serde_json::json!({
            "global_index":i+1,"key":hex::encode(point(100+i).compress().to_bytes()),
            "commitment":hex::encode(if i==0 {commitment.commit()} else {point(200+i)}.compress().to_bytes()),
            "transaction":hex::encode([7u8;32]),"height":100,"unlocked_report":true
        })).collect());
        let check = |value: &serde_json::Value, tip: u64| {
            let raw = serde_json::to_vec(value).unwrap();
            let deposit = VerifiedWowDeposit {asset:PrivacyAsset::Monero,capsule:[1;32],transaction:[7;32],raw_transaction:vec![],
                output_index:0,global_index:1,key:point(100),key_offset:Zeroizing::new(Scalar::from(EdScalar::from(3u64))),
                commitment:commitment.clone(),inclusion:WowAnchor{height:100,hash:[2;32]},tip:WowAnchor{height:tip,hash:[3;32]},
                source_digest:Sha256::digest(&raw).into()};
            ring_for_sweep(&deposit,&raw)
        };
        assert!(check(&source,109).is_ok());
        assert!(matches!(check(&source,108),Err(EvidenceError::RingYoung)));
        source["ring"].as_array_mut().unwrap().pop();
        assert!(matches!(check(&source,109),Err(EvidenceError::Unknown)));
    }

    #[test]
    fn identity_torsion_noncanonical_and_incomplete_sources_refuse() {
        assert!(point([0; 32]).is_err());
        let mut identity = [0; 32];
        identity[0] = 1;
        assert!(point(identity).is_err());
        assert!(point([255; 32]).is_err());
        assert!(decode_hex("00", 0).is_err());
        assert!(serde_json::from_str::<SourceEvidence>("{}").is_err());
    }
}

/// Test-only source producer for the genuine parent capsule fixture. No key
/// getter or caller-selected signing authority exists in product selectors.
#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
pub(in crate::basicswap::protocol_vault_async) fn synthetic_capsule_evidence(
    capsule: &SettlementCapsule,
    ring: bool,
) -> Vec<u8> {
    synthetic_capsule_evidence_inner(capsule, ring, false)
}
#[cfg(test)]
pub(in crate::basicswap::protocol_vault_async) fn synthetic_capsule_evidence_changed_prior(
    capsule: &SettlementCapsule,
    ring: bool,
) -> Vec<u8> {
    synthetic_capsule_evidence_inner(capsule, ring, true)
}
#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
fn synthetic_capsule_evidence_inner(
    capsule: &SettlementCapsule,
    ring: bool,
    changed_prior: bool,
) -> Vec<u8> {
    use curve25519_dalek::scalar::Scalar as EdScalar;
    use monero_wallet::{
        address::{AddressType, MoneroAddress, Network},
        interface::FeeRate,
        send::{Change, SignableTransaction},
    };
    use rand_chacha::{rand_core::SeedableRng, ChaCha20Rng};
    use std::{
        collections::BTreeMap,
        sync::{Mutex, OnceLock},
    };
    static ENTROPY: OnceLock<Mutex<BTreeMap<[u8; 32], Zeroizing<[u8; 64]>>>> = OnceLock::new();
    let entropy = {
        let mut cache = ENTROPY
            .get_or_init(|| Mutex::new(BTreeMap::new()))
            .lock()
            .unwrap();
        if !cache.contains_key(&capsule.digest()) {
            assert!(cache.len() < 32, "synthetic fixture cache bound");
            let mut bytes = Zeroizing::new([0; 64]);
            rand_core::RngCore::try_fill_bytes(&mut rand_core::OsRng, &mut *bytes)
                .expect("synthetic fixture entropy unavailable");
            cache.insert(capsule.digest(), bytes);
        }
        cache.get(&capsule.digest()).unwrap().clone()
    };
    let scalar = |n: u64| Scalar::from(EdScalar::from(n));
    let pubkey = |n: u64| Point::from(ED25519_BASEPOINT_POINT * EdScalar::from(n));
    let input_key = pubkey(36);
    let input_commitment = Commitment::new(
        scalar(23),
        capsule.wow_amount.checked_add(1_000_000_000_000).unwrap(),
    );
    let mut members: Vec<[Point; 2]> = (0..capsule.chain_pair.privacy.ring_len() as u64)
        .map(|i| [pubkey(100 + i), pubkey(200 + i)])
        .collect();
    members[7] = [input_key, input_commitment.commit()];
    let decoys = Decoys::new(vec![1; capsule.chain_pair.privacy.ring_len()], 7, members).unwrap();
    let mut input = Vec::new();
    input.extend(input_key.compress().to_bytes());
    scalar(19).write(&mut input).unwrap();
    input_commitment.write(&mut input).unwrap();
    decoys.write(&mut input).unwrap();
    let input = OutputWithDecoys::read(&mut input.as_slice()).unwrap();
    let destination = MoneroAddress::new(
        Network::Mainnet,
        AddressType::Legacy,
        point(capsule.wow_joint_spend32).unwrap(),
        point(capsule.wow_joint_view32).unwrap(),
    );
    let change = MoneroAddress::new(
        Network::Mainnet,
        AddressType::Legacy,
        pubkey(47),
        pubkey(53),
    );
    let tx = SignableTransaction::new(
        super::privacy_rct(capsule.chain_pair.privacy),
        Zeroizing::new(entropy[..32].try_into().unwrap()),
        vec![input],
        vec![(destination, capsule.wow_amount)],
        Change::fingerprintable(Some(change)),
        Vec::new(),
        FeeRate::new(1, 1).unwrap(),
    )
    .unwrap()
    .sign(
        &mut ChaCha20Rng::from_seed(entropy[32..].try_into().unwrap()),
        &Zeroizing::new(scalar(17)),
    )
    .unwrap();
    synthetic_transaction_evidence(capsule, ring, changed_prior, tx)
}

#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
enum FixtureBlock { Wow(WowneroBlock), Xmr(monero_wallet::block::Block) }
#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
impl FixtureBlock {
    fn read(asset: PrivacyAsset, source: &SourceBlock) -> Self {
        match asset {
            PrivacyAsset::Wownero => Self::Wow(parse_block(source).unwrap()),
            PrivacyAsset::Monero => {
                parse_selected_block(asset, source).unwrap();
                let bytes = decode_hex(&source.blob, MAX_BLOCK).unwrap();
                Self::Xmr(monero_wallet::block::Block::read(&mut bytes.as_slice()).unwrap())
            }
        }
    }
    fn inner_mut(&mut self) -> &mut monero_wallet::block::Block {
        match self { Self::Wow(b) => &mut b.block, Self::Xmr(b) => b }
    }
    fn hash(&self) -> Result<[u8; 32]> {
        match self { Self::Wow(b) => b.hash().map_err(|_| EvidenceError::Malformed), Self::Xmr(b) => Ok(b.hash()) }
    }
    fn serialize(&self) -> Result<Vec<u8>> {
        match self { Self::Wow(b) => b.serialize().map_err(|_| EvidenceError::Malformed), Self::Xmr(b) => Ok(b.serialize()) }
    }
}

/// Fixture-only inclusion source for an exact retained sweep. The remaining source
/// fields are unused by the inclusion verifier and do not attest recipient ownership.
#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
pub(in crate::basicswap::protocol_vault_async) fn synthetic_sweep_inclusion(
    capsule: &SettlementCapsule, signed: &[u8],
) -> Vec<u8> {
    let tx = parse_transaction_for(capsule.chain_pair.privacy, signed).unwrap();
    let mut source: serde_json::Value = serde_json::from_slice(&synthetic_capsule_evidence(capsule, false)).unwrap();
    let row = &mut source["blocks"][0];
    let block_source: SourceBlock = serde_json::from_value(row.clone()).unwrap();
    let mut block = FixtureBlock::read(capsule.chain_pair.privacy, &block_source);
    block.inner_mut().transactions = vec![tx.hash()];
    row["hash"] = hex::encode(block.hash().unwrap()).into();
    row["blob"] = hex::encode(block.serialize().unwrap()).into();
    source["transaction"] = hex::encode(tx.hash()).into();
    source["transaction_blob"] = hex::encode(signed).into();
    serde_json::to_vec(&source).unwrap()
}

/// Synthetic selected-node evidence for an already-public exact transaction.
#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
pub(in crate::basicswap::protocol_vault_async) fn synthetic_public_transaction_evidence(
    capsule: &SettlementCapsule,
    raw: &[u8],
    ring: bool,
) -> Result<Vec<u8>> {
    capsule.validate().map_err(|_| EvidenceError::Binding)?;
    let tx = parse_transaction_for(capsule.chain_pair.privacy, raw)?;
    let view = Zeroizing::new(
        Scalar::read(&mut capsule.wow_view.as_slice()).map_err(|_| EvidenceError::Malformed)?,
    );
    let spend = point(capsule.wow_joint_spend32)?;
    let mut owned = false;
    for index in 0..tx.prefix().outputs.len() {
        if let Some(output) = owned_output(&tx, index, spend, &view)? {
            if owned {
                return Err(EvidenceError::Ownership);
            }
            if output.2.amount != capsule.wow_amount {
                return Err(EvidenceError::Amount);
            }
            owned = true;
        }
    }
    if !owned {
        return Err(EvidenceError::Ownership);
    }
    Ok(synthetic_transaction_evidence(capsule, ring, false, tx))
}

#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
fn synthetic_transaction_evidence(
    capsule: &SettlementCapsule,
    ring: bool,
    changed_prior: bool,
    tx: Transaction,
) -> Vec<u8> {
    use curve25519_dalek::scalar::Scalar as EdScalar;
    use monero_wallet::{
        block::{Block, BlockHeader},
        transaction::TransactionPrefix,
    };
    use serde_json::json;
    let pubkey = |n: u64| Point::from(ED25519_BASEPOINT_POINT * EdScalar::from(n));
    let view = Zeroizing::new(Scalar::read(&mut capsule.wow_view.as_slice()).unwrap());
    let owned = (0..tx.prefix().outputs.len())
        .find_map(|i| {
            owned_output(&tx, i, point(capsule.wow_joint_spend32).unwrap(), &view)
                .unwrap()
                .map(|v| (i, v))
        })
        .unwrap();
    assert_eq!(owned.1 .2.amount, capsule.wow_amount);
    let block = |height: u64, previous: [u8; 32], transactions: Vec<[u8; 32]>| {
        let version=match capsule.chain_pair.privacy { PrivacyAsset::Wownero => 20, PrivacyAsset::Monero => 16 };
        let common = Block::new(
                BlockHeader {
                    hardfork_version: version,
                    hardfork_signal: version,
                    timestamp: height * 120,
                    previous,
                    nonce: 0,
                },
                Transaction::V2 {
                    prefix: TransactionPrefix {
                        additional_timelock: Timelock::None,
                        inputs: vec![Input::Gen(height as usize)],
                        outputs: Vec::new(),
                        extra: Vec::new(),
                    },
                    proofs: None,
                },
                transactions,
            ).unwrap();
        match capsule.chain_pair.privacy {
            PrivacyAsset::Wownero => FixtureBlock::Wow(WowneroBlock::new(common, Some(([0; 64], 0))).unwrap()),
            PrivacyAsset::Monero => FixtureBlock::Xmr(common),
        }
    };
    let inclusion_height = capsule.wow_restore_origin.checked_add(10).unwrap();
    let first_tip = inclusion_height.checked_add(20).unwrap();
    let tip_height = if let Some(anchor) = &capsule.wow_anchor {
        anchor.height.checked_add(1).unwrap()
    } else {
        first_tip
    };
    assert!(
        tip_height >= first_tip && tip_height - first_tip < 128,
        "synthetic chain window bound"
    );
    let inclusion = block(inclusion_height, [0; 32], vec![tx.hash()]);
    let mut chain = vec![block(first_tip - 1, [0; 32], Vec::new())];
    for height in first_tip..=tip_height {
        let mut current = block(height, chain.last().unwrap().hash().unwrap(), Vec::new());
        if changed_prior
            && capsule
                .wow_anchor
                .as_ref()
                .is_some_and(|anchor| anchor.height == height)
        {
            current.inner_mut().header.nonce = 1;
        }
        chain.push(current);
    }
    let parent = chain.get(chain.len() - 2).unwrap();
    let tip = chain.last().unwrap();
    if let Some(anchor) = &capsule.wow_anchor {
        assert_eq!(anchor.height, tip_height - 1);
        if changed_prior {
            assert_ne!(anchor.hash, parent.hash().unwrap());
        } else {
            assert_eq!(anchor.hash, parent.hash().unwrap());
        }
    } else {
        assert!(!changed_prior, "fork requires an actual retained anchor");
    }
    let blocks = vec![
        json!({"height":inclusion_height,"hash":hex::encode(inclusion.hash().unwrap()),"blob":hex::encode(inclusion.serialize().unwrap())}),
        json!({"height":tip_height-1,"hash":hex::encode(parent.hash().unwrap()),"blob":hex::encode(parent.serialize().unwrap())}),
        json!({"height":tip_height,"hash":hex::encode(tip.hash().unwrap()),"blob":hex::encode(tip.serialize().unwrap())}),
    ];
    for (label, value) in [
        "synthetic inclusion block",
        "synthetic tip parent block",
        "synthetic tip block",
    ]
    .into_iter()
    .zip(&blocks)
    {
        let source: SourceBlock =
            serde_json::from_value(value.clone()).expect("synthetic block source DTO");
        assert!(parse_selected_block(capsule.chain_pair.privacy, &source).is_ok(), "{label}");
    }
    let Transaction::V2 {
        proofs: Some(ref proofs),
        ..
    } = tx
    else {
        panic!("synthetic proofs unavailable")
    };
    let outputs:Vec<_>=tx.prefix().outputs.iter().enumerate().map(|(i,o)|{
        let point=point(proofs.base.commitments[i].to_bytes()).unwrap();
        let commitment=match capsule.chain_pair.privacy { PrivacyAsset::Wownero => point.into().mul_by_cofactor().compress().to_bytes(), PrivacyAsset::Monero => point.compress().to_bytes() };
        json!({"global_index":1007+i,"key":hex::encode(o.key.to_bytes()),
        "commitment":hex::encode(commitment),"transaction":hex::encode(tx.hash()),"height":inclusion_height,"unlocked_report":true})}).collect();
    let members: Vec<_> = if ring {
        (1000..1000+capsule.chain_pair.privacy.ring_len()).map(|index|if index==1007+owned.0 {outputs[owned.0].clone()}else{json!({"global_index":index,"key":hex::encode(pubkey(index as u64+100).compress().to_bytes()),
        "commitment":hex::encode(pubkey(index as u64+200).compress().to_bytes()),"transaction":hex::encode(Sha256::digest((index as u64).to_be_bytes())),"height":10,"unlocked_report":true})}).collect()
    } else {
        Vec::new()
    };
    let raw=serde_json::to_vec(&json!({"schema_version":1,"transaction":hex::encode(tx.hash()),"transaction_blob":hex::encode(tx.serialize()),"inclusion_height":inclusion_height,
        "output_indices":(0..outputs.len()).map(|i|1007+i).collect::<Vec<_>>(),"tip_height":tip_height,"tip_hash":hex::encode(tip.hash().unwrap()),"blocks":blocks,"outputs":outputs,"ring":members})).unwrap();
    if changed_prior {
        assert!(
            matches!(admit(capsule, &raw), Err(EvidenceError::Reorg)),
            "synthetic changed prior must refuse"
        );
    } else {
        admit(capsule, &raw).expect("synthetic complete source admission");
    }
    raw
}
