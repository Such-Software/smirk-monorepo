//! Verify observed P2WSH signatures without imposing our local signing policy.
//! Callers first bind the complete non-witness transaction and exact script branch.
use super::{Failure, Result};
use bitcoin::{
    consensus::serialize,
    hashes::{sha256d, Hash},
    sighash::{EcdsaSighashType, SighashCache},
    Script, Transaction, TxOut, Witness,
};
use k256::ecdsa::{signature::hazmat::PrehashVerifier, Signature, VerifyingKey};

/// An observed witness-v0 OP_IF selects by consensus CastToBool, not relay
/// MINIMALIF policy. The stack element still has the consensus 520-byte bound.
/// A sole final sign bit with all preceding bytes zero is negative zero.
pub(super) fn true_branch_selector(bytes: &[u8]) -> bool {
    bytes.len() <= bitcoin::blockdata::constants::MAX_SCRIPT_ELEMENT_SIZE
        && bytes.iter().enumerate().any(|(index, byte)| {
            *byte != 0 && !(index + 1 == bytes.len() && *byte == 0x80)
        })
}

pub(super) fn same_body(observed: &Transaction, expected: &Transaction) -> bool {
    let strip = |tx: &Transaction| {
        let mut tx = tx.clone();
        for input in &mut tx.input {
            input.witness = Witness::new();
        }
        serialize(&tx)
    };
    strip(observed) == strip(expected)
}

fn signature_hash(
    tx: &Transaction,
    script: &Script,
    prevout: &TxOut,
    flag: u8,
) -> Result<[u8; 32]> {
    if tx.input.len() != 1
        || !tx.input[0].script_sig.is_empty()
        || script.to_p2wsh() != prevout.script_pubkey
    {
        return Err(Failure::Identity);
    }
    let mut preimage = Vec::new();
    SighashCache::new(tx)
        .segwit_v0_encode_signing_data_to(
            &mut preimage,
            0,
            script,
            prevout.value,
            EcdsaSighashType::from_consensus(u32::from(flag)),
        )
        .map_err(|_| Failure::Identity)?;
    // from_consensus selects BIP143 branches but does not preserve nonstandard
    // flag bytes. The final uint32 commits the ORIGINAL flag, including bits
    // which do not select a branch. Never hash its normalized enum instead.
    let end = preimage.len().checked_sub(4).ok_or(Failure::Identity)?;
    preimage[end..].copy_from_slice(&u32::from(flag).to_le_bytes());
    Ok(sha256d::Hash::hash(&preimage).to_byte_array())
}

pub(super) fn verify_peer(
    tx: &Transaction,
    script: &Script,
    prevout: &TxOut,
    public: &[u8],
    bytes: &[u8],
) -> Result<()> {
    if !(9..=73).contains(&bytes.len()) {
        return Err(Failure::Identity);
    }
    let (flag, der) = bytes.split_last().ok_or(Failure::Identity)?;
    let signature = Signature::from_der(der).map_err(|_| Failure::Identity)?;
    if signature.to_der().as_bytes() != der {
        return Err(Failure::Identity);
    }
    let message = signature_hash(tx, script, prevout, *flag)?;
    // Low-S is our production/relay policy, not a reason to reject a valid
    // already-observed spend. Do not change the retained or adaptor bytes.
    VerifyingKey::from_sec1_bytes(public)
        .map_err(|_| Failure::Identity)?
        .verify_prehash(&message, &signature.normalize_s())
        .map_err(|_| Failure::Identity)
}

#[cfg(test)]
pub(super) fn test_signature(
    tx: &Transaction,
    script: &Script,
    prevout: &TxOut,
    key: &[u8],
    flag: u8,
) -> Vec<u8> {
    use k256::{
        elliptic_curve::{ops::Reduce, sec1::ToSec1Point, PrimeField},
        ProjectivePoint, Scalar,
    };
    // Deliberately different fixed nonce in TEST-ONLY synthetic actors. Never
    // expose this signer in a fixture feature or production build.
    let k = Scalar::from(12345u64);
    let point = (ProjectivePoint::GENERATOR * k)
        .to_affine()
        .to_sec1_point(false);
    let r = <Scalar as Reduce<k256::FieldBytes>>::reduce(&(*point.x().unwrap()).into());
    let key: [u8; 32] = key.try_into().unwrap();
    let x = Option::<Scalar>::from(Scalar::from_repr(key.into())).unwrap();
    let message = signature_hash(tx, script, prevout, flag).unwrap();
    let m = <Scalar as Reduce<k256::FieldBytes>>::reduce(&message.into());
    let s = Option::<Scalar>::from(k.invert()).unwrap() * (m + r * x);
    let sig = Signature::from_scalars(r.to_bytes(), s.to_bytes()).unwrap();
    let mut bytes = sig.normalize_s().to_der().as_bytes().to_vec();
    bytes.push(flag);
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::{consensus::deserialize, Amount, ScriptBuf};
    use sha2::{Digest, Sha256};

    #[test]
    fn observed_true_branch_uses_consensus_boolean_and_stack_bound() {
        for bytes in [vec![1], vec![2], vec![1, 0], vec![0x80, 0], vec![1, 0x80],
            vec![0, 1], vec![1; 520], [vec![0; 519], vec![1]].concat()]
        {
            assert!(true_branch_selector(&bytes));
        }
        for bytes in [vec![], vec![0], vec![0x80], vec![0, 0x80], vec![0; 520],
            [vec![0; 519], vec![0x80]].concat(), vec![1; 521]]
        {
            assert!(!true_branch_selector(&bytes));
        }
        for byte in 0..=255u8 {
            assert_eq!(true_branch_selector(&[byte]), byte != 0 && byte != 0x80);
        }
    }

    #[test]
    fn all_raw_flags_match_independent_stock_bip143_oracle() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/observed-witness/bip143.json"
        )))
        .unwrap();
        for vector in fixture["vectors"].as_array().unwrap() {
            let tx: Transaction =
                deserialize(&hex::decode(vector["transactionHex"].as_str().unwrap()).unwrap())
                    .unwrap();
            let script = ScriptBuf::from_bytes(
                hex::decode(vector["witnessScriptHex"].as_str().unwrap()).unwrap(),
            );
            let prevout = TxOut {
                value: Amount::from_sat(vector["prevoutAmount"].as_u64().unwrap()),
                script_pubkey: script.to_p2wsh(),
            };
            let mut all = Sha256::new();
            for flag in 0..=255u8 {
                let message = signature_hash(&tx, &script, &prevout, flag).unwrap();
                all.update(message);
                if let Some(expected) = vector["standardHashes"][flag.to_string()].as_str() {
                    assert_eq!(hex::encode(message), expected);
                }
            }
            assert_eq!(hex::encode(all.finalize()), vector["all256HashesSha256"]);
        }
    }

    #[test]
    fn observed_peer_signatures_keep_flags_and_reject_wrong_context() {
        use k256::ecdsa::SigningKey;
        let fixture: serde_json::Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/observed-witness/bip143.json"
        )))
        .unwrap();
        let vector = &fixture["vectors"][0];
        let tx: Transaction =
            deserialize(&hex::decode(vector["transactionHex"].as_str().unwrap()).unwrap()).unwrap();
        let script = ScriptBuf::from_bytes(
            hex::decode(vector["witnessScriptHex"].as_str().unwrap()).unwrap(),
        );
        let prevout = TxOut {
            value: Amount::from_sat(110000),
            script_pubkey: script.to_p2wsh(),
        };
        let mut key = [0u8; 32];
        key[31] = 1; // Public generator fixture key, never a wallet key.
        let signer = SigningKey::from_slice(&key).unwrap();
        let public = signer.verifying_key().to_sec1_point(true);
        for flag in 0..=255u8 {
            let bytes = test_signature(&tx, &script, &prevout, &key, flag);
            verify_peer(&tx, &script, &prevout, public.as_bytes(), &bytes).unwrap();
            // Independent libsecp256k1 verifies the k256-produced signature.
            // The BIP143 message is separately checked against the stock oracle.
            let message = bitcoin::secp256k1::Message::from_digest(
                signature_hash(&tx, &script, &prevout, flag).unwrap(),
            );
            let peer = bitcoin::secp256k1::PublicKey::from_slice(public.as_bytes()).unwrap();
            let signature =
                bitcoin::secp256k1::ecdsa::Signature::from_der(&bytes[..bytes.len() - 1]).unwrap();
            bitcoin::secp256k1::Secp256k1::verification_only()
                .verify_ecdsa(&message, &signature, &peer)
                .unwrap();
            let low = Signature::from_der(&bytes[..bytes.len() - 1]).unwrap();
            let high = Signature::from_scalars(low.r().to_bytes(), (-*low.s()).to_bytes()).unwrap();
            let mut high_bytes = high.to_der().as_bytes().to_vec();
            high_bytes.push(flag);
            verify_peer(&tx, &script, &prevout, public.as_bytes(), &high_bytes).unwrap();
            let mut wrong_amount = prevout.clone();
            wrong_amount.value = Amount::from_sat(110001);
            assert!(verify_peer(&tx, &script, &wrong_amount, public.as_bytes(), &bytes).is_err());
            let mut wrong_flag = bytes.clone();
            *wrong_flag.last_mut().unwrap() ^= 0x40;
            assert!(verify_peer(&tx, &script, &prevout, public.as_bytes(), &wrong_flag).is_err());
        }
        let bytes = test_signature(&tx, &script, &prevout, &key, 1);
        let other = SigningKey::from_slice(&[8u8; 32]).unwrap();
        assert!(verify_peer(
            &tx,
            &script,
            &prevout,
            other.verifying_key().to_sec1_point(true).as_bytes(),
            &bytes
        )
        .is_err());
        assert!(verify_peer(&tx, &ScriptBuf::new(), &prevout, public.as_bytes(), &bytes).is_err());
        assert!(verify_peer(&tx, &script, &prevout, public.as_bytes(), &[0; 9]).is_err());
        let mut changed = tx.clone();
        changed.output[0].value = Amount::from_sat(1);
        assert!(!same_body(&tx, &changed));
        changed = tx.clone();
        changed.input[0].witness = Witness::from_slice(&[bytes]);
        assert!(same_body(&tx, &changed));
        assert_eq!(tx.compute_txid(), changed.compute_txid());
        assert_ne!(tx.compute_wtxid(), changed.compute_wtxid());
    }
}
