//! Fixed private WOW sweep. A prepared/native-readback seal is required before the signer.
#[path = "wow_deposit_evidence.rs"]
pub(in crate::basicswap::protocol_vault_async) mod wow_deposit_evidence;
use super::Failure;
use crate::basicswap::chain_pair::{ChainPair, PrivacyAsset};
use curve25519_dalek::{constants::ED25519_BASEPOINT_POINT, scalar::Scalar as EdScalar};
use hmac::{Hmac, Mac};
use monero_wallet::{
    address::{AddressType, MoneroAddress, Network},
    ed25519::Scalar,
    interface::FeeRate,
    ringct::{clsag::Decoys, RctType},
    send::{Change, SignableTransaction},
    transaction::Transaction,
};
use rand_core::SeedableRng;
use sha2::{Digest, Sha256};
use wow_deposit_evidence::{self as evidence, EvidenceError, VerifiedWowDeposit};
use zeroize::Zeroizing;

type Result<T> = core::result::Result<T, EvidenceError>;
const MAGIC: &[u8] = b"Smirk/exact-wow-sweep-preparation/v1\0";
fn preparation_magic(asset: PrivacyAsset) -> &'static [u8] {
    match asset { PrivacyAsset::Wownero => MAGIC, PrivacyAsset::Monero => b"Smirk/exact-xmr-sweep-preparation/v1\0" }
}
const MAX_PREP: usize = 140_000;
const MAX_BODY: usize = 64 * 1024;
const MAX_UNSIGNED: usize = 64 * 1024;
fn privacy_rct(asset: PrivacyAsset) -> RctType {
    match asset { PrivacyAsset::Wownero => RctType::WowneroClsagBulletproofPlus, PrivacyAsset::Monero => RctType::ClsagBulletproofPlus }
}
fn privacy_domain<'a>(asset: PrivacyAsset, wow: &'a [u8], xmr: &'a [u8]) -> &'a [u8] {
    match asset { PrivacyAsset::Wownero => wow, PrivacyAsset::Monero => xmr }
}

/// Internal canonical preparation only. Parent encrypts it before returning any bytes to JS.
pub(in crate::basicswap::protocol_vault_async) struct PreparedWowSweep {
    asset: PrivacyAsset,
    capsule: [u8; 32],
    claim: [u8; 32],
    deposit: [u8; 32],
    context: [u8; 32],
    fee: u64,
    stored_input: Vec<u8>,
    decoys: Vec<u8>,
    body: Zeroizing<Vec<u8>>,
    unsigned: Vec<u8>,
    outgoing: Zeroizing<[u8; 32]>,
    signing: Zeroizing<[u8; 32]>,
}
/// Exact signature output, never a key/share pair.
pub(in crate::basicswap::protocol_vault_async) struct SignedWowSweep {
    pub(in crate::basicswap::protocol_vault_async) transaction: [u8; 32],
    pub(in crate::basicswap::protocol_vault_async) bytes: Vec<u8>,
    pub(in crate::basicswap::protocol_vault_async) fee: u64,
}

fn derive(master: &[u8; 32], domain: &[u8], context: &[u8; 32]) -> Zeroizing<[u8; 32]> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(master).expect("fixed HMAC key length");
    mac.update(domain);
    mac.update(context);
    Zeroizing::new(mac.finalize().into_bytes().into())
}
pub(in crate::basicswap::protocol_vault_async) fn parse_destination_for(
    asset: PrivacyAsset,
    value: &str,
) -> Result<MoneroAddress> {
    if value.len() > 256 {
        return Err(EvidenceError::Bounds);
    }
    let bytes = monero_base58::decode_check(value).ok_or(EvidenceError::Malformed)?;
    if monero_base58::encode_check(bytes.clone()) != value {
        return Err(EvidenceError::Malformed);
    }
    let (kind, prefix) = match (asset, bytes.as_slice()) {
        (PrivacyAsset::Wownero, [0xb2, 0x20, ..]) if bytes.len() == 66 => (AddressType::Legacy, 2),
        (PrivacyAsset::Wownero, [0xb0, 0x5f, ..]) if bytes.len() == 66 => (AddressType::Subaddress, 2),
        (PrivacyAsset::Monero, [18, ..]) if bytes.len() == 65 => (AddressType::Legacy, 1),
        (PrivacyAsset::Monero, [42, ..]) if bytes.len() == 65 => (AddressType::Subaddress, 1),
        _ => return Err(EvidenceError::Unsupported),
    };
    Ok(MoneroAddress::new(
        Network::Mainnet,
        kind,
        evidence::point(
            bytes[prefix..prefix + 32]
                .try_into()
                .map_err(|_| EvidenceError::Malformed)?,
        )?,
        evidence::point(
            bytes[prefix + 32..prefix + 64]
                .try_into()
                .map_err(|_| EvidenceError::Malformed)?,
        )?,
    ))
}
#[cfg(test)]
fn parse_destination(value: &str) -> Result<MoneroAddress> {
    parse_destination_for(PrivacyAsset::Wownero, value)
}
pub(in crate::basicswap::protocol_vault_async) fn joint_watch_address(
    capsule: &SettlementCapsule,
) -> Result<String> {
    capsule.validate().map_err(|_| EvidenceError::Binding)?;
    let mut bytes = match capsule.chain_pair.privacy { PrivacyAsset::Wownero => vec![0xb2, 0x20], PrivacyAsset::Monero => vec![18] };
    bytes.extend(capsule.wow_joint_spend32);
    bytes.extend(capsule.wow_joint_view32);
    Ok(monero_base58::encode_check(bytes))
}
fn joint_spend(capsule: &SettlementCapsule, claim: &VerifiedClaim) -> Result<Zeroizing<Scalar>> {
    capsule.validate().map_err(|_| EvidenceError::Binding)?;
    if claim.capsule != capsule.digest()
        || claim.claim_txid == [0; 32]
        || claim.claim_digest == [0; 32]
    {
        return Err(EvidenceError::Binding);
    }
    let own = Zeroizing::new(
        Option::<EdScalar>::from(EdScalar::from_canonical_bytes(**capsule.wow_spend))
            .ok_or(EvidenceError::Binding)?,
    );
    let peer = Zeroizing::new(
        Option::<EdScalar>::from(EdScalar::from_canonical_bytes(**claim.peer_spend))
            .ok_or(EvidenceError::Binding)?,
    );
    if (ED25519_BASEPOINT_POINT * *peer).compress().to_bytes() != capsule.wow_peer_spend32 {
        return Err(EvidenceError::Binding);
    }
    let joint = Zeroizing::new(*own + *peer);
    if (ED25519_BASEPOINT_POINT * *joint).compress().to_bytes() != capsule.wow_joint_spend32 {
        return Err(EvidenceError::Binding);
    }
    Ok(Zeroizing::new(Scalar::from(*joint)))
}
fn builder(
    capsule: &SettlementCapsule,
    stored: &[u8],
    decoys: &[u8],
    outgoing: &Zeroizing<[u8; 32]>,
) -> Result<SignableTransaction> {
    let deposit = evidence::restore_for_sweep(capsule, stored)?;
    let mut reader = decoys;
    let ring = Decoys::read(&mut reader).map_err(|_| EvidenceError::Malformed)?;
    if !reader.is_empty() || ring.serialize() != decoys {
        return Err(EvidenceError::Malformed);
    }
    deposit.validate_decoys(&ring)?;
    let destination = parse_destination_for(capsule.chain_pair.privacy, capsule.wow_destination)?;
    let rate =
        FeeRate::new(capsule.wow_fee_rate, capsule.wow_fee_mask).ok_or(EvidenceError::Bounds)?;
    // Two outputs are required. Both are paid to the one approved destination.
    let tx = SignableTransaction::new(
        privacy_rct(capsule.chain_pair.privacy),
        outgoing.clone(),
        vec![deposit.signing_input(&ring)?],
        vec![(destination, 1)],
        Change::fingerprintable(Some(destination)),
        Vec::new(),
        rate,
    )
    .map_err(|_| EvidenceError::Bounds)?;
    let fee = tx.necessary_fee();
    if fee == 0
        || fee > capsule.wow_max_fee
        || fee
            .checked_add(1)
            .is_none_or(|cost| cost >= deposit.amount())
    {
        return Err(EvidenceError::Bounds);
    }
    Ok(tx)
}
fn unsigned_transaction(
    capsule: &SettlementCapsule,
    claim: &VerifiedClaim,
    stored: &[u8],
    tx: &SignableTransaction,
) -> Result<Transaction> {
    let input = evidence::restore_for_sweep(capsule, stored)?;
    let key = joint_spend(capsule, claim)?;
    tx.clone()
        .unsigned_transaction(vec![input.key_image(&key)?])
        .ok_or(EvidenceError::Binding)
}
fn unsigned(
    capsule: &SettlementCapsule,
    claim: &VerifiedClaim,
    stored: &[u8],
    tx: &SignableTransaction,
) -> Result<Vec<u8>> {
    Ok(unsigned_transaction(capsule, claim, stored, tx)?.serialize())
}
fn context(
    capsule: &SettlementCapsule,
    claim: &VerifiedClaim,
    deposit: [u8; 32],
    decoys: &[u8],
    body: &[u8],
    unsigned: &[u8],
) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update(privacy_domain(capsule.chain_pair.privacy, b"Smirk/WOW/mainnet/complete-unsigned-context/v1\0", b"Smirk/XMR/mainnet/complete-unsigned-context/v1\0"));
    hash.update(capsule.digest());
    hash.update(capsule.session);
    hash.update(capsule.graph);
    hash.update(claim.claim_digest);
    hash.update(claim.claim_txid);
    hash.update(deposit);
    hash.update(capsule.wow_destination.as_bytes());
    hash.update(capsule.wow_amount.to_be_bytes());
    hash.update(capsule.wow_fee_rate.to_be_bytes());
    hash.update(capsule.wow_fee_mask.to_be_bytes());
    hash.update(capsule.wow_max_fee.to_be_bytes());
    for bytes in [decoys, body, unsigned] {
        hash.update((bytes.len() as u64).to_be_bytes());
        hash.update(bytes);
    }
    hash.finalize().into()
}
// Consuming zeroizing entropy prevents accidental reuse after preparation.
#[allow(clippy::needless_pass_by_value)]
pub(in crate::basicswap::protocol_vault_async) fn prepare(
    capsule: &SettlementCapsule,
    claim: &VerifiedClaim,
    deposit: &VerifiedWowDeposit,
    raw_ring_evidence: &[u8],
    entropy: Zeroizing<[u8; 64]>,
) -> Result<PreparedWowSweep> {
    let _ = joint_spend(capsule, claim)?;
    if deposit.capsule() != capsule.digest() {
        return Err(EvidenceError::Binding);
    }
    let anchor = deposit.anchor();
    if capsule
        .wow_anchor
        .as_ref()
        .is_none_or(|value| value.height != anchor.height || value.hash != anchor.hash)
    {
        return Err(EvidenceError::Binding);
    }
    let decoys = evidence::ring_for_sweep(deposit, raw_ring_evidence)?.serialize();
    let stored = deposit.stored_bytes();
    let mut pre = Sha256::new();
    pre.update(privacy_domain(capsule.chain_pair.privacy, b"Smirk/WOW/mainnet/sweep-precontext/v1\0", b"Smirk/XMR/mainnet/sweep-precontext/v1\0"));
    pre.update(capsule.digest());
    pre.update(capsule.session);
    pre.update(capsule.graph);
    pre.update(claim.claim_digest);
    pre.update(claim.claim_txid);
    pre.update(deposit.digest());
    pre.update(&decoys);
    pre.update(capsule.wow_destination.as_bytes());
    pre.update(capsule.wow_amount.to_be_bytes());
    pre.update(capsule.wow_fee_rate.to_be_bytes());
    pre.update(capsule.wow_fee_mask.to_be_bytes());
    pre.update(capsule.wow_max_fee.to_be_bytes());
    let pre: [u8; 32] = pre.finalize().into();
    let master_out = Zeroizing::new(
        entropy[..32]
            .try_into()
            .map_err(|_| EvidenceError::Bounds)?,
    );
    let master_sign = Zeroizing::new(
        entropy[32..]
            .try_into()
            .map_err(|_| EvidenceError::Bounds)?,
    );
    let outgoing = derive(&master_out, privacy_domain(capsule.chain_pair.privacy, b"Smirk/WOW/outgoing-view/v1\0", b"Smirk/XMR/outgoing-view/v1\0"), &pre);
    let tx = builder(capsule, &stored, &decoys, &outgoing)?;
    let fee = tx.necessary_fee();
    let body = Zeroizing::new(tx.serialize());
    let unsigned = unsigned(capsule, claim, &stored, &tx)?;
    let complete = context(capsule, claim, deposit.digest(), &decoys, &body, &unsigned);
    let signing = derive(
        &master_sign,
        privacy_domain(capsule.chain_pair.privacy, b"Smirk/WOW/exact-signing-stream/v1\0", b"Smirk/XMR/exact-signing-stream/v1\0"),
        &complete,
    );
    Ok(PreparedWowSweep {
        asset: capsule.chain_pair.privacy,
        capsule: capsule.digest(),
        claim: claim.claim_digest,
        deposit: deposit.digest(),
        context: complete,
        fee,
        stored_input: stored,
        decoys,
        body,
        unsigned,
        outgoing,
        signing,
    })
}
impl PreparedWowSweep {
    pub(in crate::basicswap::protocol_vault_async) fn digest(&self) -> [u8; 32] {
        Sha256::digest(self.encode().as_slice()).into()
    }
    pub(in crate::basicswap::protocol_vault_async) fn encode(&self) -> Zeroizing<Vec<u8>> {
        let mut bytes = Zeroizing::new(preparation_magic(self.asset).to_vec());
        for value in [self.capsule, self.claim, self.deposit, self.context] {
            bytes.extend(value);
        }
        bytes.extend(self.fee.to_be_bytes());
        bytes.extend(*self.outgoing);
        bytes.extend(*self.signing);
        for value in [&self.decoys, &*self.body, &self.unsigned] {
            bytes.extend(
                u32::try_from(value.len())
                    .expect("bounded preparation field length")
                    .to_be_bytes(),
            );
            bytes.extend(value);
        }
        bytes
    }
    pub(in crate::basicswap::protocol_vault_async) fn decode(
        capsule: &SettlementCapsule,
        claim: &VerifiedClaim,
        stored_deposit_bytes: &[u8],
        bytes: &[u8],
    ) -> Result<Self> {
        if bytes.len() > MAX_PREP
            || stored_deposit_bytes.len() > 1_001_000
            || !bytes.starts_with(preparation_magic(capsule.chain_pair.privacy))
        {
            return Err(EvidenceError::Bounds);
        }
        let mut reader = &bytes[preparation_magic(capsule.chain_pair.privacy).len()..];
        let binding = evidence::take(&mut reader)?;
        let claim_digest = evidence::take(&mut reader)?;
        let deposit = evidence::take(&mut reader)?;
        let expected = evidence::take(&mut reader)?;
        let fee = u64::from_be_bytes(evidence::take(&mut reader)?);
        let outgoing = Zeroizing::new(evidence::take(&mut reader)?);
        let signing = Zeroizing::new(evidence::take(&mut reader)?);
        let stored_input = stored_deposit_bytes.to_vec();
        let decoys = evidence::take_vec(&mut reader, 4096)?;
        let body = Zeroizing::new(evidence::take_vec(&mut reader, MAX_BODY)?);
        let unsigned_bytes = evidence::take_vec(&mut reader, MAX_UNSIGNED)?;
        if !reader.is_empty() || binding != capsule.digest() || claim_digest != claim.claim_digest {
            return Err(EvidenceError::Binding);
        }
        let input = evidence::restore_for_sweep(capsule, &stored_input)?;
        if input.digest() != deposit {
            return Err(EvidenceError::Binding);
        }
        let tx = builder(capsule, &stored_input, &decoys, &outgoing)?;
        if tx.serialize() != *body
            || tx.necessary_fee() != fee
            || unsigned(capsule, claim, &stored_input, &tx)? != unsigned_bytes
            || context(capsule, claim, deposit, &decoys, &body, &unsigned_bytes) != expected
        {
            return Err(EvidenceError::Binding);
        }
        let prepared = Self {
            asset: capsule.chain_pair.privacy,
            capsule: binding,
            claim: claim_digest,
            deposit,
            context: expected,
            fee,
            stored_input,
            decoys,
            body,
            unsigned: unsigned_bytes,
            outgoing,
            signing,
        };
        if prepared.encode().as_slice() != bytes {
            return Err(EvidenceError::Malformed);
        }
        Ok(prepared)
    }
}
// Consuming the private preparation preserves the one-use signer boundary.
#[allow(clippy::needless_pass_by_value)]
pub(in crate::basicswap::protocol_vault_async) fn sign_exact(
    capsule: &SettlementCapsule,
    claim: &VerifiedClaim,
    seal: &PreparedSweepSeal,
    prepared: PreparedWowSweep,
) -> Result<SignedWowSweep> {
    if seal.capsule != capsule.digest()
        || seal.prep_digest != prepared.digest()
        || seal.revision == 0
    {
        return Err(EvidenceError::Binding);
    }
    let prepared = PreparedWowSweep::decode(
        capsule,
        claim,
        &prepared.stored_input,
        prepared.encode().as_slice(),
    )?;
    let tx = builder(
        capsule,
        &prepared.stored_input,
        &prepared.decoys,
        &prepared.outgoing,
    )?;
    // The wallet's unsigned object deliberately omits CLSAGs and pseudo-outs.
    // Rebuild it from the retained recipe instead of parsing it as a full tx.
    let unsigned = unsigned_transaction(capsule, claim, &prepared.stored_input, &tx)?;
    if unsigned.serialize() != prepared.unsigned {
        return Err(EvidenceError::Binding);
    }
    let spend = joint_spend(capsule, claim)?;
    let mut rng = rand_chacha::ChaCha20Rng::from_seed(*prepared.signing);
    let signed = tx
        .sign(&mut rng, &spend)
        .map_err(|_| EvidenceError::Binding)?;
    if signed.prefix() != unsigned.prefix() {
        return Err(EvidenceError::Binding);
    }
    match (&signed, &unsigned) {
        (
            Transaction::V2 {
                proofs: Some(actual),
                ..
            },
            Transaction::V2 {
                proofs: Some(expected),
                ..
            },
        ) if actual.rct_type() == privacy_rct(capsule.chain_pair.privacy)
            && actual.base == expected.base
            && actual.base.fee == prepared.fee => {}
        _ => return Err(EvidenceError::Binding),
    }
    let bytes = signed.serialize();
    if bytes.len() > 1_000_000 {
        return Err(EvidenceError::Bounds);
    }
    Ok(SignedWowSweep {
        transaction: signed.hash(),
        bytes,
        fee: prepared.fee,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn monero_and_wownero_addresses_and_preparation_domains_stay_separate() {
        // The tracked monero-oxide standard-address vector supplies public points only.
        let tracked = "4B33mFPMq6mKi7Eiyd5XuyKRVMGVZz1Rqb9ZTyGApXW5d1aT7UBDZ89ewmnWFkzJ5wPd2SFbn313vCT8a4E2Qf4KQH4pNey";
        let parsed = parse_destination_for(PrivacyAsset::Monero, tracked).unwrap();
        assert_eq!(parsed.to_string(), tracked);
        assert!(parse_destination_for(PrivacyAsset::Wownero, tracked).is_err());
        let spend = (ED25519_BASEPOINT_POINT * EdScalar::from(7u64)).compress().to_bytes();
        let view = (ED25519_BASEPOINT_POINT * EdScalar::from(11u64)).compress().to_bytes();
        for (asset, prefixes) in [(PrivacyAsset::Monero, vec![vec![18],vec![42]]),
            (PrivacyAsset::Wownero, vec![vec![0xb2,0x20],vec![0xb0,0x5f]])] {
            for mut bytes in prefixes {
                bytes.extend(spend);bytes.extend(view);
                let text=monero_base58::encode_check(bytes);
                assert!(parse_destination_for(asset,&text).is_ok());
                let other=if asset==PrivacyAsset::Monero { PrivacyAsset::Wownero } else { PrivacyAsset::Monero };
                assert!(parse_destination_for(other,&text).is_err());
            }
        }
        assert_ne!(preparation_magic(PrivacyAsset::Monero),preparation_magic(PrivacyAsset::Wownero));
    }
    #[test]
    fn retained_master_never_reuses_a_stream_for_a_changed_context_or_domain() {
        let mut master = Zeroizing::new([0; 32]);
        rand_core::RngCore::try_fill_bytes(&mut rand_core::OsRng, &mut *master)
            .expect("synthetic fixture entropy unavailable");
        let original = Sha256::digest(b"complete canonical unsigned sweep context").into();
        let changed = Sha256::digest(b"changed canonical ring or target context").into();
        let first = derive(&master, b"Smirk/WOW/exact-signing-stream/v1\0", &original);
        assert_eq!(
            *first,
            *derive(&master, b"Smirk/WOW/exact-signing-stream/v1\0", &original)
        );
        assert_ne!(
            *first,
            *derive(&master, b"Smirk/WOW/exact-signing-stream/v1\0", &changed)
        );
        assert_ne!(
            *first,
            *derive(&master, b"Smirk/WOW/outgoing-view/v1\0", &original)
        );
    }
    #[test]
    fn destination_decoding_refuses_identity_noncanonical_and_other_networks() {
        for prefix in [[0xb2, 0x20], [0xb0, 0x5f], [0, 0]] {
            let mut bytes = prefix.to_vec();
            bytes.extend([0; 64]);
            assert!(parse_destination(&monero_base58::encode_check(bytes)).is_err());
        }
        let spend = (ED25519_BASEPOINT_POINT * EdScalar::from(7u64))
            .compress()
            .to_bytes();
        let view = (ED25519_BASEPOINT_POINT * EdScalar::from(11u64))
            .compress()
            .to_bytes();
        for prefix in [[0xb2, 0x20], [0xb0, 0x5f]] {
            let mut bytes = prefix.to_vec();
            bytes.extend(spend);
            bytes.extend(view);
            assert!(parse_destination(&monero_base58::encode_check(bytes)).is_ok());
        }
    }
}

/// Historical cache validation is read-only. It never builds a transaction,
/// samples entropy, signs, or regenerates the retained Bulletproof.
pub(in crate::basicswap::protocol_vault_async) fn validate_cached(
    capsule: &SettlementCapsule,
    claim: &VerifiedClaim,
    stored_deposit: &[u8],
    prep_bytes: &[u8],
    signed_wire: &[u8],
    local_txid: &[u8; 32],
) -> Result<()> {
    if prep_bytes.len() > MAX_PREP
        || stored_deposit.len() > 1_001_000
        || !prep_bytes.starts_with(preparation_magic(capsule.chain_pair.privacy))
        || signed_wire.is_empty()
        || signed_wire.len() > 1_000_000
    {
        return Err(EvidenceError::Bounds);
    }
    let mut reader = &prep_bytes[preparation_magic(capsule.chain_pair.privacy).len()..];
    let binding = evidence::take(&mut reader)?;
    let claim_digest = evidence::take(&mut reader)?;
    let deposit = evidence::take(&mut reader)?;
    let expected = evidence::take(&mut reader)?;
    let fee = u64::from_be_bytes(evidence::take(&mut reader)?);
    let outgoing = Zeroizing::new(evidence::take(&mut reader)?);
    let signing = Zeroizing::new(evidence::take(&mut reader)?);
    let decoys = evidence::take_vec(&mut reader, 4096)?;
    let body = Zeroizing::new(evidence::take_vec(&mut reader, MAX_BODY)?);
    let unsigned_bytes = evidence::take_vec(&mut reader, MAX_UNSIGNED)?;
    if !reader.is_empty()
        || binding != capsule.digest()
        || claim_digest != claim.claim_digest
        || fee == 0
        || fee > capsule.wow_max_fee
        || context(capsule, claim, deposit, &decoys, &body, &unsigned_bytes) != expected
    {
        return Err(EvidenceError::Binding);
    }
    let input = evidence::restore_for_sweep(capsule, stored_deposit)?;
    if input.digest() != deposit {
        return Err(EvidenceError::Binding);
    }
    let mut ring_reader = decoys.as_slice();
    let ring = Decoys::read(&mut ring_reader).map_err(|_| EvidenceError::Malformed)?;
    if !ring_reader.is_empty() || ring.serialize() != decoys {
        return Err(EvidenceError::Malformed);
    }
    input.validate_decoys(&ring)?;
    let retained = PreparedWowSweep {
        asset: capsule.chain_pair.privacy,
        capsule: binding,
        claim: claim_digest,
        deposit,
        context: expected,
        fee,
        stored_input: stored_deposit.to_vec(),
        decoys,
        body,
        unsigned: unsigned_bytes,
        outgoing,
        signing,
    };
    if retained.encode().as_slice() != prep_bytes {
        return Err(EvidenceError::Malformed);
    }
    // The retained unsigned form contains prefix, RingCT base and the complete
    // saved Bulletproof, followed by no CLSAG or pseudo-out signatures.
    let mut unsigned_reader = retained.unsigned.as_slice();
    let unsigned = Transaction::<monero_wallet::transaction::Pruned>::read(&mut unsigned_reader)
        .map_err(|_| EvidenceError::Malformed)?;
    let prefix_len = retained
        .unsigned
        .len()
        .checked_sub(unsigned_reader.len())
        .ok_or(EvidenceError::Bounds)?;
    if unsigned_reader.is_empty()
        || unsigned.serialize() != retained.unsigned[..prefix_len]
        || !signed_wire.starts_with(&retained.unsigned)
    {
        return Err(EvidenceError::Binding);
    }
    let spend = joint_spend(capsule, claim)?;
    let image = input.key_image(&spend)?;
    match unsigned.prefix().inputs.as_slice() {
        [monero_wallet::transaction::Input::ToKey {
            amount: None,
            key_offsets,
            key_image,
        }] if key_offsets.as_slice() == ring.offsets() && *key_image == image => {}
        _ => return Err(EvidenceError::Binding),
    }
    let mut signed_reader = signed_wire;
    let signed = Transaction::<monero_wallet::transaction::NotPruned>::read(&mut signed_reader)
        .map_err(|_| EvidenceError::Malformed)?;
    if !signed_reader.is_empty()
        || signed.serialize() != signed_wire
        || signed.hash() != *local_txid
        || signed.prefix() != unsigned.prefix()
    {
        return Err(EvidenceError::Binding);
    }
    match (&signed, &unsigned) {
        (
            Transaction::V2 {
                proofs: Some(actual),
                ..
            },
            Transaction::V2 {
                proofs: Some(expected),
                ..
            },
        ) if actual.rct_type() == privacy_rct(capsule.chain_pair.privacy)
            && expected.rct_type == privacy_rct(capsule.chain_pair.privacy)
            && actual.base == expected.base
            && actual.base.fee == fee =>
        {
            Ok(())
        }
        _ => Err(EvidenceError::Binding),
    }
}

impl From<wow_deposit_evidence::EvidenceError> for Failure {
    fn from(error: wow_deposit_evidence::EvidenceError) -> Self {
        use wow_deposit_evidence::EvidenceError as E;
        Self::Protocol(super::super::Error(match error {
            E::Bounds => "WOW evidence bounds",
            E::Malformed => "WOW evidence malformed",
            E::Unsupported => "WOW evidence unsupported",
            E::Binding => "WOW evidence binding differs",
            E::Ownership => "WOW output ownership differs",
            E::Amount => "WOW output amount differs",
            E::DepositConfirmations => "WOW deposit confirmations insufficient",
            E::RingLocked => "WOW ring output locked",
            E::RingYoung => "WOW ring output confirmations insufficient",
            E::RingDuplicateKeys => "WOW ring output keys duplicate",
            E::Reorg => "WOW source reorg",
            E::Unknown => "WOW evidence unknown",
        }))
    }
}

// Only the two concrete native custody owners can supply these borrowed views.
pub(super) enum Capsule<'a> {
    #[cfg(feature = "basicswap-funded-leader")]
    LeaderClaim(&'a super::leader_settlement::SettlementCapsule),
    #[cfg(feature = "basicswap-owned-follower-recovery")]
    FollowerRefundSpend(&'a super::follower_recovery::RecoveryCapsule),
}
pub(super) struct WowAnchor {
    pub(super) height: u64,
    pub(super) hash: [u8; 32],
}
pub(super) struct SettlementCapsule<'a> {
    original: Capsule<'a>,
    chain_pair: ChainPair,
    session: [u8; 32],
    graph: [u8; 32],
    wow_amount: u64,
    wow_fee_rate: u64,
    wow_fee_mask: u64,
    wow_max_fee: u64,
    wow_min_confirmations: u32,
    wow_restore_origin: u64,
    wow_joint_spend32: [u8; 32],
    wow_joint_view32: [u8; 32],
    wow_peer_spend32: [u8; 32],
    wow_view: &'a Zeroizing<[u8; 32]>,
    wow_spend: &'a Zeroizing<[u8; 32]>,
    wow_destination: &'a String,
    wow_anchor: Option<WowAnchor>,
}
macro_rules! capsule_field {
    ($v:expr,$f:ident) => {
        match &$v {
            #[cfg(feature = "basicswap-funded-leader")]
            Capsule::LeaderClaim(c) => c.$f,
            #[cfg(feature = "basicswap-owned-follower-recovery")]
            Capsule::FollowerRefundSpend(c) => c.$f,
        }
    };
    ($v:expr,ref $f:ident) => {
        match &$v {
            #[cfg(feature = "basicswap-funded-leader")]
            Capsule::LeaderClaim(c) => &c.$f,
            #[cfg(feature = "basicswap-owned-follower-recovery")]
            Capsule::FollowerRefundSpend(c) => &c.$f,
        }
    };
}
impl<'a> Capsule<'a> {
    pub(super) fn view(self) -> SettlementCapsule<'a> {
        let wow_anchor = match &self {
            #[cfg(feature = "basicswap-funded-leader")]
            Capsule::LeaderClaim(c) => c.wow_anchor.as_ref().map(|a| WowAnchor {
                height: a.height,
                hash: a.hash,
            }),
            #[cfg(feature = "basicswap-owned-follower-recovery")]
            Capsule::FollowerRefundSpend(c) => c.wow_anchor.as_ref().map(|a| WowAnchor {
                height: a.height,
                hash: a.hash,
            }),
        };
        SettlementCapsule {
            chain_pair: match &self {
                #[cfg(feature = "basicswap-funded-leader")]
                Capsule::LeaderClaim(c) => c.chain_pair(),
                #[cfg(feature = "basicswap-owned-follower-recovery")]
                Capsule::FollowerRefundSpend(c) => c.chain_pair(),
            },
            session: capsule_field!(self, session),
            graph: capsule_field!(self, graph),
            wow_amount: capsule_field!(self, wow_amount),
            wow_fee_rate: capsule_field!(self, wow_fee_rate),
            wow_fee_mask: capsule_field!(self, wow_fee_mask),
            wow_max_fee: capsule_field!(self, wow_max_fee),
            wow_min_confirmations: capsule_field!(self, wow_min_confirmations),
            wow_restore_origin: capsule_field!(self, wow_restore_origin),
            wow_joint_spend32: capsule_field!(self, wow_joint_spend32),
            wow_joint_view32: capsule_field!(self, wow_joint_view32),
            wow_peer_spend32: capsule_field!(self, wow_peer_spend32),
            wow_view: capsule_field!(self, ref wow_view),
            wow_spend: capsule_field!(self, ref wow_spend),
            wow_destination: capsule_field!(self, ref wow_destination),
            wow_anchor,
            original: self,
        }
    }
}
impl SettlementCapsule<'_> {
    fn digest(&self) -> [u8; 32] {
        match &self.original {
            #[cfg(feature = "basicswap-funded-leader")]
            Capsule::LeaderClaim(c) => c.digest(),
            #[cfg(feature = "basicswap-owned-follower-recovery")]
            Capsule::FollowerRefundSpend(c) => c.digest(),
        }
    }
    fn validate(&self) -> super::Result<()> {
        match &self.original {
            #[cfg(feature = "basicswap-funded-leader")]
            Capsule::LeaderClaim(c) => c.validate(),
            #[cfg(feature = "basicswap-owned-follower-recovery")]
            Capsule::FollowerRefundSpend(c) => c.validate(),
        }
    }
}
pub(super) enum Share<'a> {
    #[cfg(feature = "basicswap-funded-leader")]
    LeaderClaim(&'a super::leader_settlement::VerifiedClaim),
    #[cfg(feature = "basicswap-owned-follower-recovery")]
    FollowerRefundSpend(&'a super::follower_recovery::VerifiedRefundSpend),
}
pub(super) struct VerifiedClaim<'a> {
    _original: Share<'a>,
    capsule: [u8; 32],
    claim_digest: [u8; 32],
    claim_txid: [u8; 32],
    peer_spend: &'a Zeroizing<[u8; 32]>,
}
impl<'a> Share<'a> {
    pub(super) fn view(self) -> VerifiedClaim<'a> {
        VerifiedClaim {
            capsule: match &self {
                #[cfg(feature = "basicswap-funded-leader")]
                Share::LeaderClaim(c) => c.capsule,
                #[cfg(feature = "basicswap-owned-follower-recovery")]
                Share::FollowerRefundSpend(c) => c.capsule,
            },
            claim_digest: match &self {
                #[cfg(feature = "basicswap-funded-leader")]
                Share::LeaderClaim(c) => c.claim_digest,
                #[cfg(feature = "basicswap-owned-follower-recovery")]
                Share::FollowerRefundSpend(c) => c.claim_digest,
            },
            claim_txid: match &self {
                #[cfg(feature = "basicswap-funded-leader")]
                Share::LeaderClaim(c) => c.claim_txid,
                #[cfg(feature = "basicswap-owned-follower-recovery")]
                Share::FollowerRefundSpend(c) => c.claim_txid,
            },
            peer_spend: match &self {
                #[cfg(feature = "basicswap-funded-leader")]
                Share::LeaderClaim(c) => &c.peer_spend,
                #[cfg(feature = "basicswap-owned-follower-recovery")]
                Share::FollowerRefundSpend(c) => &c.peer_spend,
            },
            _original: self,
        }
    }
}
pub(super) enum Seal<'a> {
    #[cfg(feature = "basicswap-funded-leader")]
    LeaderClaim(&'a super::leader_settlement::PreparedSweepSeal),
    #[cfg(feature = "basicswap-owned-follower-recovery")]
    FollowerRefundSpend(&'a super::follower_recovery::PreparedSweepSeal),
}
pub(super) struct PreparedSweepSeal<'a> {
    _original: Seal<'a>,
    capsule: [u8; 32],
    prep_digest: [u8; 32],
    revision: u64,
}
impl<'a> Seal<'a> {
    pub(super) fn view(self) -> PreparedSweepSeal<'a> {
        PreparedSweepSeal {
            capsule: match &self {
                #[cfg(feature = "basicswap-funded-leader")]
                Seal::LeaderClaim(c) => c.capsule,
                #[cfg(feature = "basicswap-owned-follower-recovery")]
                Seal::FollowerRefundSpend(c) => c.capsule,
            },
            prep_digest: match &self {
                #[cfg(feature = "basicswap-funded-leader")]
                Seal::LeaderClaim(c) => c.prep_digest,
                #[cfg(feature = "basicswap-owned-follower-recovery")]
                Seal::FollowerRefundSpend(c) => c.prep_digest,
            },
            revision: match &self {
                #[cfg(feature = "basicswap-funded-leader")]
                Seal::LeaderClaim(c) => c.revision,
                #[cfg(feature = "basicswap-owned-follower-recovery")]
                Seal::FollowerRefundSpend(c) => c.revision,
            },
            _original: self,
        }
    }
}
