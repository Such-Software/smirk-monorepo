//! BasicSwap v8 leader key ownership proof. This module does not authorize a swap.
use k256::ecdsa::{signature::hazmat::PrehashVerifier, Signature, VerifyingKey};
use k256::elliptic_curve::scalar::IsHigh;
use sha2::{Digest, Sha256};

use super::{Error, Result};

const MESSAGE: &[u8] = b"proof key owned for swap";
const KEY_BYTES: usize = 33;
const SIGNATURE_BYTES: usize = 64;

/// The upstream v8 proof binds the compressed key and authenticated bid ID.
pub(super) fn digest(key: &[u8; KEY_BYTES], bid: &[u8; 28]) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update(MESSAGE);
    hash.update(key);
    hash.update(bid);
    hash.finalize().into()
}

/// Accept only the exact key retained by the authenticated negotiation.
pub(super) fn verify(key: &[u8; KEY_BYTES], bid: &[u8; 28], proof: &[u8]) -> Result<()> {
    if proof.len() != KEY_BYTES + SIGNATURE_BYTES || &proof[..KEY_BYTES] != key {
        return Err(Error("invalid v8 leader key proof"));
    }
    let public = VerifyingKey::from_sec1_bytes(key).map_err(|_| Error("invalid v8 leader key"))?;
    let signature = Signature::from_slice(&proof[KEY_BYTES..])
        .map_err(|_| Error("invalid v8 leader signature"))?;
    if bool::from(signature.s().is_high()) {
        return Err(Error("noncanonical v8 leader signature"));
    }
    public.verify_prehash(&digest(key, bid), &signature)
        .map_err(|_| Error("v8 leader proof verification failed"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use k256::ecdsa::{signature::hazmat::PrehashSigner, SigningKey};

    #[test]
    fn v8_digest_and_proof_bind_key_and_bid() {
        // Public test key 1 and bid 0x11; the digest is independently calculated
        // from BasicSwap v0.19.2's exact signKeyProof concatenation.
        let mut scalar = [0u8; 32];
        scalar[31] = 1;
        let signing = SigningKey::from_slice(&scalar).unwrap();
        let key: [u8; 33] = signing.verifying_key().to_sec1_point(true).as_bytes().try_into().unwrap();
        let bid = [0x11; 28];
        assert_eq!(hex::encode(digest(&key, &bid)), "bddc5cb6d2976120d863c30ad9370cfa6005b163aee1ee008aea5110f280589d");
        let signature: Signature = signing.sign_prehash(&digest(&key, &bid)).unwrap();
        let mut proof = key.to_vec();
        proof.extend_from_slice(&signature.to_bytes());
        assert!(verify(&key, &bid, &proof).is_ok());
        assert!(verify(&key, &[0x12; 28], &proof).is_err());
        let mut other_key = key;
        other_key[1] ^= 1;
        assert!(verify(&other_key, &bid, &proof).is_err());
        proof[40] ^= 1;
        assert!(verify(&key, &bid, &proof).is_err());
        assert!(verify(&key, &bid, &proof[..64]).is_err());
    }

    #[test]
    fn v8_accepts_actual_upstream_coincurve_proof() {
        // Public synthetic vector generated and verified by the exact v0.19.2
        // BTCInterface methods with its coincurve implementation.
        let bid: [u8; 28] = hex::decode("46bbe4c2049124b8ed77f230968fec9aff7e57f7dbe7cf0269f7242d").unwrap().try_into().unwrap();
        let key: [u8; 33] = hex::decode("02b2c30c0e6fcacf8f765a70b277f4bf7666c4ae8f227484f8f07114e8c8655857").unwrap().try_into().unwrap();
        let proof = hex::decode("02b2c30c0e6fcacf8f765a70b277f4bf7666c4ae8f227484f8f07114e8c8655857ea37fb2fc3091a4200907e47f9934dfd5f73fe462380848b023ebc4e04797b06734948729ea64f8a8b8bbb45de50988c598f1f963e9b10b04e18070efb5b3664").unwrap();
        assert_eq!(hex::encode(digest(&key, &bid)), "184aa692ad05bf5124eb79b8919eaab9add4c12fa4b20fffc00c0dafb380d3dc");
        assert!(verify(&key, &bid, &proof).is_ok());
        let mut other_bid = bid;
        other_bid[0] ^= 1;
        assert!(verify(&key, &other_bid, &proof).is_err());
    }
}
