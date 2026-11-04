//! Private raw WOW evidence. Only the concrete settlement capsule can call this module.
//! Chain membership is relative to the explicitly selected honest node, not SPV/PoW.
use super::{SettlementCapsule, WowAnchor};
use curve25519_dalek::{
    constants::ED25519_BASEPOINT_POINT, edwards::CompressedEdwardsY, traits::IsIdentity,
};
use monero_wallet::{
    block::Block,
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

#[derive(Debug, PartialEq, Eq)]
pub(in crate::basicswap::protocol_vault_async) enum EvidenceError {
    Bounds,
    Malformed,
    Unsupported,
    Binding,
    Ownership,
    Amount,
    Immature,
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
        hash.update(DOMAIN);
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
        let mut bytes = b"Smirk/stored-wow-deposit/v1\0".to_vec();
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
pub(in crate::basicswap::protocol_vault_async) fn parse_transaction(
    bytes: &[u8],
) -> Result<Transaction> {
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
            .any(|input| !matches!(input,Input::ToKey{key_offsets,..} if key_offsets.len()==22))
    {
        return Err(EvidenceError::Unsupported);
    }
    match &tx {
        Transaction::V2 {
            proofs: Some(proofs),
            ..
        } if proofs.rct_type() == RctType::WowneroClsagBulletproofPlus => (),
        _ => return Err(EvidenceError::Unsupported),
    }
    Ok(tx)
}
fn parse_block(source: &SourceBlock) -> Result<Block> {
    let bytes = decode_hex(&source.blob, MAX_BLOCK)?;
    let mut reader = bytes.as_slice();
    let block = Block::read(&mut reader).map_err(|_| EvidenceError::Malformed)?;
    if !reader.is_empty()
        || block.serialize() != bytes
        || block.hash() != hash32(&source.hash)?
        || u64::try_from(block.number()).map_err(|_| EvidenceError::Bounds)? != source.height
    {
        return Err(EvidenceError::Binding);
    }
    // The pinned first-cell mainnet schedule isHF20/type8. Future forks are unknown.
    if block.header.hardfork_version != 20 {
        return Err(EvidenceError::Unsupported);
    }
    Ok(block)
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
        // Legacy WOWtype8 writesC/8; daemonDB/get_outs storesC. Reject torsion/identity before scaling.
        let wire_commitment = point(
            proofs
                .base
                .commitments
                .get(index)
                .ok_or(EvidenceError::Malformed)?
                .to_bytes(),
        )?;
        if wire_commitment
            .into()
            .mul_by_cofactor()
            .compress()
            .to_bytes()
            != commitment.commit().compress().to_bytes()
        {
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
        || (!source.ring.0.is_empty() && source.ring.0.len() != 22)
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
        return Err(EvidenceError::Immature);
    }
    let mut blocks = Vec::new();
    for block in &source.blocks.0 {
        blocks.push(parse_block(block)?);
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
    if blocks[tip].header.previous != blocks[parent].hash() {
        return Err(EvidenceError::Reorg);
    }
    if let Some(anchor) = &capsule.wow_anchor {
        if source.tip_height < anchor.height || blocks[find(anchor.height)?].hash() != anchor.hash {
            return Err(EvidenceError::Reorg);
        }
    }
    let raw_transaction = decode_hex(&source.transaction_blob, MAX_TX)?;
    let tx = parse_transaction(&raw_transaction)?;
    let transaction = tx.hash();
    if transaction != hash32(&source.transaction)?
        || blocks[inclusion]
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
    if source.ring.0.len() != 22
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
        if !keys.insert(key.compress().to_bytes())
            || member.height == 0
            || member.height > deposit.tip.height
            || deposit.tip.height - member.height + 1 < 10
            || !member.unlocked_report
        {
            return Err(EvidenceError::Immature);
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
        if decoys.len() != 22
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
    let prefix = b"Smirk/stored-wow-deposit/v1\0";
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
    let tx = parse_transaction(&raw)?;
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
    use curve25519_dalek::scalar::Scalar as EdScalar;
    use monero_wallet::{
        address::{AddressType, MoneroAddress, Network},
        interface::FeeRate,
        send::{Change, SignableTransaction},
    };
    use rand_chacha::{rand_core::SeedableRng, ChaCha20Rng};

    // Synthetic wallet-produced full type8 bytes exercise the actual raw parser,
    // compact amount opening and legacy wireC/8 normalization independently.
    fn synthetic_type8(entropy: &Zeroizing<[u8; 64]>) -> (Transaction, Point, Zeroizing<Scalar>) {
        let scalar = |n: u64| Scalar::from(EdScalar::from(n));
        let point = |n: u64| Point::from(ED25519_BASEPOINT_POINT * EdScalar::from(n));
        let sender = Zeroizing::new(scalar(17));
        let offset = scalar(19);
        let input_key = point(36);
        let input_commitment = Commitment::new(scalar(23), 1_000_000_000_000);
        let mut members: Vec<[Point; 2]> =
            (0..22).map(|i| [point(100 + i), point(200 + i)]).collect();
        members[7] = [input_key, input_commitment.commit()];
        let ring = Decoys::new(vec![1; 22], 7, members).unwrap();
        let mut input = Vec::new();
        input.extend(input_key.compress().to_bytes());
        offset.write(&mut input).unwrap();
        input_commitment.write(&mut input).unwrap();
        ring.write(&mut input).unwrap();
        let input = OutputWithDecoys::read(&mut input.as_slice()).unwrap();
        let destination =
            MoneroAddress::new(Network::Mainnet, AddressType::Legacy, point(29), point(31));
        let intent = SignableTransaction::new(
            RctType::WowneroClsagBulletproofPlus,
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
    let mut members: Vec<[Point; 2]> = (0..22)
        .map(|i| [pubkey(100 + i), pubkey(200 + i)])
        .collect();
    members[7] = [input_key, input_commitment.commit()];
    let decoys = Decoys::new(vec![1; 22], 7, members).unwrap();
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
        RctType::WowneroClsagBulletproofPlus,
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

/// Synthetic selected-node evidence for an already-public exact transaction.
#[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
pub(in crate::basicswap::protocol_vault_async) fn synthetic_public_transaction_evidence(
    capsule: &SettlementCapsule,
    raw: &[u8],
    ring: bool,
) -> Result<Vec<u8>> {
    capsule.validate().map_err(|_| EvidenceError::Binding)?;
    let tx = parse_transaction(raw)?;
    let view = Zeroizing::new(Scalar::read(&mut capsule.wow_view.as_slice())
        .map_err(|_| EvidenceError::Malformed)?);
    let spend = point(capsule.wow_joint_spend32)?;
    let mut owned = false;
    for index in 0..tx.prefix().outputs.len() {
        if let Some(output) = owned_output(&tx, index, spend, &view)? {
            if owned { return Err(EvidenceError::Ownership); }
            if output.2.amount != capsule.wow_amount { return Err(EvidenceError::Amount); }
            owned = true;
        }
    }
    if !owned { return Err(EvidenceError::Ownership); }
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
    use monero_wallet::{block::BlockHeader, transaction::TransactionPrefix};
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
        Block::new(
            BlockHeader {
                hardfork_version: 20,
                hardfork_signal: 20,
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
        )
        .unwrap()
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
        let mut current = block(height, chain.last().unwrap().hash(), Vec::new());
        if changed_prior
            && capsule
                .wow_anchor
                .as_ref()
                .is_some_and(|anchor| anchor.height == height)
        {
            current.header.nonce = 1;
        }
        chain.push(current);
    }
    let parent = chain.get(chain.len() - 2).unwrap();
    let tip = chain.last().unwrap();
    if let Some(anchor) = &capsule.wow_anchor {
        assert_eq!(anchor.height, tip_height - 1);
        if changed_prior {
            assert_ne!(anchor.hash, parent.hash());
        } else {
            assert_eq!(anchor.hash, parent.hash());
        }
    } else {
        assert!(!changed_prior, "fork requires an actual retained anchor");
    }
    let blocks = vec![
        json!({"height":inclusion_height,"hash":hex::encode(inclusion.hash()),"blob":hex::encode(inclusion.serialize())}),
        json!({"height":tip_height-1,"hash":hex::encode(parent.hash()),"blob":hex::encode(parent.serialize())}),
        json!({"height":tip_height,"hash":hex::encode(tip.hash()),"blob":hex::encode(tip.serialize())}),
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
        assert!(parse_block(&source).is_ok(), "{label}");
    }
    let Transaction::V2 {
        proofs: Some(ref proofs),
        ..
    } = tx
    else {
        panic!("synthetic proofs unavailable")
    };
    let outputs:Vec<_>=tx.prefix().outputs.iter().enumerate().map(|(i,o)|json!({"global_index":1007+i,"key":hex::encode(o.key.to_bytes()),
        "commitment":hex::encode(point(proofs.base.commitments[i].to_bytes()).unwrap().into().mul_by_cofactor().compress().to_bytes()),"transaction":hex::encode(tx.hash()),"height":inclusion_height,"unlocked_report":true})).collect();
    let members: Vec<_> = if ring {
        (1000..1022).map(|index|if index==1007+owned.0 {outputs[owned.0].clone()}else{json!({"global_index":index,"key":hex::encode(pubkey(index as u64+100).compress().to_bytes()),
        "commitment":hex::encode(pubkey(index as u64+200).compress().to_bytes()),"transaction":hex::encode(Sha256::digest((index as u64).to_be_bytes())),"height":10,"unlocked_report":true})}).collect()
    } else {
        Vec::new()
    };
    let raw=serde_json::to_vec(&json!({"schema_version":1,"transaction":hex::encode(tx.hash()),"transaction_blob":hex::encode(tx.serialize()),"inclusion_height":inclusion_height,
        "output_indices":(0..outputs.len()).map(|i|1007+i).collect::<Vec<_>>(),"tip_height":tip_height,"tip_hash":hex::encode(tip.hash()),"blocks":blocks,"outputs":outputs,"ring":members})).unwrap();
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
