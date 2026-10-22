#![cfg(feature = "basicswap-proof-verification")]

use sha2::{Digest, Sha256};
use swap_core::basicswap::verification::{
    verify_dleag, verify_ecdsa_otves, DLEAG_PROOF_BYTES, ECDSA_OTVES_BYTES,
};

const PUBLIC: &[u8] = include_bytes!("fixtures/basicswap-verification/public-fixture.bin");
fn proof() -> &'static [u8] {
    &PUBLIC[..DLEAG_PROOF_BYTES]
}
fn ciphertext() -> &'static [u8] {
    &PUBLIC[DLEAG_PROOF_BYTES..DLEAG_PROOF_BYTES + ECDSA_OTVES_BYTES]
}
fn signer() -> &'static [u8] {
    &PUBLIC[49_089..49_122]
}
fn encryption() -> &'static [u8] {
    &PUBLIC[49_122..49_155]
}
fn message() -> &'static [u8] {
    &PUBLIC[49_155..]
}

#[test]
fn retained_public_vectors_bind_immutable_statements() {
    let dleag = verify_dleag(proof(), &proof()[..33], &proof()[33..65]).unwrap();
    assert_eq!(dleag.secp_public_key().as_slice(), &proof()[..33]);
    assert_eq!(dleag.ed_public_key().as_slice(), &proof()[33..65]);
    assert_eq!(
        dleag.proof_sha256().as_slice(),
        &Sha256::digest(proof())[..]
    );
    let otves = verify_ecdsa_otves(ciphertext(), signer(), encryption(), message()).unwrap();
    assert_eq!(otves.signing_public_key().as_slice(), signer());
    assert_eq!(otves.encryption_public_key().as_slice(), encryption());
    assert_eq!(otves.message().as_slice(), message());
    assert_eq!(
        otves.ciphertext_sha256().as_slice(),
        &Sha256::digest(ciphertext())[..]
    );
}

#[test]
fn every_argument_refuses_short_and_long_inputs() {
    for length in [0, DLEAG_PROOF_BYTES - 1, DLEAG_PROOF_BYTES + 1] {
        assert!(verify_dleag(&vec![0; length], &proof()[..33], &proof()[33..65]).is_err());
    }
    for length in [0, 32, 34] {
        assert!(verify_dleag(proof(), &vec![0; length], &proof()[33..65]).is_err());
        assert!(
            verify_ecdsa_otves(ciphertext(), &vec![0; length], encryption(), message()).is_err()
        );
        assert!(verify_ecdsa_otves(ciphertext(), signer(), &vec![0; length], message()).is_err());
    }
    for length in [0, 31, 33] {
        assert!(verify_dleag(proof(), &proof()[..33], &vec![0; length]).is_err());
        assert!(
            verify_ecdsa_otves(ciphertext(), signer(), encryption(), &vec![0; length]).is_err()
        );
    }
    for length in [0, ECDSA_OTVES_BYTES - 1, ECDSA_OTVES_BYTES + 1] {
        assert!(verify_ecdsa_otves(&vec![0; length], signer(), encryption(), message()).is_err());
    }
}

#[test]
fn expected_public_keys_and_message_are_bound() {
    let public_generator =
        hex::decode("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798").unwrap();
    assert_ne!(public_generator.as_slice(), &proof()[..33]);
    assert!(verify_dleag(proof(), &public_generator, &proof()[33..65]).is_err());
    let mut other_ed = [0x66; 32];
    other_ed[0] = 0x58;
    assert_ne!(other_ed.as_slice(), &proof()[33..65]);
    assert!(verify_dleag(proof(), &proof()[..33], &other_ed).is_err());
    assert!(verify_ecdsa_otves(ciphertext(), &public_generator, encryption(), message()).is_err());
    assert!(verify_ecdsa_otves(ciphertext(), signer(), &public_generator, message()).is_err());
    assert!(verify_ecdsa_otves(ciphertext(), encryption(), signer(), message()).is_err());
    let mut other_message = message().to_vec();
    other_message[0] ^= 1;
    assert!(verify_ecdsa_otves(ciphertext(), signer(), encryption(), &other_message).is_err());
}

#[cfg(unix)]
#[test]
fn grin_and_basicswap_c_libraries_coexist() {
    let grin = secp256k1zkp::Secp256k1::with_caps(secp256k1zkp::ContextFlag::VerifyOnly);
    let point = secp256k1zkp::key::PublicKey::from_slice(&grin, signer()).unwrap();
    assert_eq!(point.serialize_vec(&grin, true).as_slice(), signer());
    assert!(verify_ecdsa_otves(ciphertext(), signer(), encryption(), message()).is_ok());
    assert!(verify_dleag(proof(), &proof()[..33], &proof()[33..65]).is_ok());
}
