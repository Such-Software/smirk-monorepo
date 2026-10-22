#![cfg(feature = "basicswap-proof-verification")]

use swap_core::basicswap::verification::{verify_dleag, verify_ecdsa_otves, DLEAG_PROOF_BYTES};

#[test]
fn dleag_rejects_an_identity_commitment_sum() {
    let data = include_bytes!("fixtures/basicswap-defensive/dleag-identity-sum.public.bin");
    assert!(verify_dleag(&data[..DLEAG_PROOF_BYTES], &data[..33], &data[33..65]).is_err());
}

#[test]
fn otves_rejects_an_identity_verification_point() {
    let data = include_bytes!("fixtures/basicswap-defensive/otves-identity-point.public.bin");
    let fields = &data[DLEAG_PROOF_BYTES..];
    assert!(verify_ecdsa_otves(
        &fields[..196],
        &fields[196..229],
        &fields[229..262],
        &fields[262..]
    )
    .is_err());
}
