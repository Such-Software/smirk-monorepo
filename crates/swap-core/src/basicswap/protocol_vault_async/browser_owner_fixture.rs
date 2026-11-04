//! Public constant vectors only. This fixture cannot mint an owner capability.
use super::owner_keys::hkdf;
use wasm_bindgen::prelude::*;
#[wasm_bindgen]
pub fn protocol_owner_hkdf_fixture() -> bool {
    let key = hkdf(
        &[0x0b; 22],
        &hex::decode("000102030405060708090a0b0c").expect("vector"),
        &hex::decode("f0f1f2f3f4f5f6f7f8f9").expect("vector"),
    );
    hex::encode(&key[..]) == "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf"
}

#[wasm_bindgen]
pub fn protocol_owner_transfer_checks() -> bool {
    super::browser_owner::transfer_checks()
}
