//! Test-only exports exercise the safe Rust API with retained public evidence.
use swap_core::basicswap::verification::{verify_dleag, verify_ecdsa_otves};
const PUBLIC: &[u8] = include_bytes!("../../fixtures/basicswap-verification/public-fixture.bin");

#[no_mangle]
pub extern "C" fn verify_retained_public_fixture() -> u32 {
    let proof = &PUBLIC[..48_893];
    let signer = &PUBLIC[49_089..49_122];
    let encryption = &PUBLIC[49_122..49_155];
    let message = &PUBLIC[49_155..];
    let Ok(dleag) = verify_dleag(proof, &proof[..33], &proof[33..65]) else {
        return 0;
    };
    let Ok(otves) = verify_ecdsa_otves(&PUBLIC[48_893..49_089], signer, encryption, message) else {
        return 0;
    };
    u32::from(
        dleag.secp_public_key().as_slice() == &proof[..33]
            && dleag.ed_public_key().as_slice() == &proof[33..65]
            && otves.signing_public_key().as_slice() == signer
            && otves.encryption_public_key().as_slice() == encryption
            && otves.message().as_slice() == message,
    )
}

#[no_mangle]
pub extern "C" fn refuse_wrong_public_inputs() -> u32 {
    let proof = &PUBLIC[..48_893];
    let ciphertext = &PUBLIC[48_893..49_089];
    let signer = &PUBLIC[49_089..49_122];
    let encryption = &PUBLIC[49_122..49_155];
    let mut message = [0; 32];
    message.copy_from_slice(&PUBLIC[49_155..]);
    message[0] ^= 1;
    u32::from(
        verify_dleag(&proof[..48_892], &proof[..33], &proof[33..65]).is_err()
            && verify_dleag(proof, signer, &proof[33..65]).is_err()
            && verify_ecdsa_otves(ciphertext, signer, encryption, &message).is_err()
            && verify_ecdsa_otves(ciphertext, signer, signer, &PUBLIC[49_155..]).is_err(),
    )
}
