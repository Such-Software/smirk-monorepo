//! # smirk-wasm
//!
//! Monero/Wownero transaction construction for browser extensions.
//!
//! This crate provides WASM bindings for constructing and signing Monero and Wownero
//! transactions client-side, using data provided by a Light Wallet Server (LWS).
//!
//! ## Architecture
//!
//! The extension holds the spend key locally. The backend (via LWS) provides:
//! - Unspent outputs (`get_unspent_outs`)
//! - Decoy ring members (`get_random_outs`)
//! - Fee information
//!
//! This WASM module constructs and signs transactions without the spend key
//! ever leaving the client.
//!
//! ## Functions
//!
//! - [`test`] - Verify WASM is loaded
//! - [`version`] - Get library version
//! - [`validate_address`] - Validate Monero/Wownero addresses
//! - [`derive_key_image`] - Compute key images for spend detection
//! - [`parse_tx`] - Parse transaction from hex
//! - [`estimate_fee`] - Estimate transaction fees
//! - [`sign_transaction`] - Build and sign transactions
//! - [`derive_output_key_image`] - Derive key image for a specific output (requires output_key)
//! - [`compute_key_image`] - Compute key image from wallet keys and tx_pub_key (no output_key needed)
//! - [`prove_tip_key_image`] - Prove a tip output's key image for the sweep report

use wasm_bindgen::prelude::*;

mod address;
mod bitcoin;
mod ethereum;
mod grin;
mod keys;
mod output;
mod result;
mod signing;
mod tip_proof;
#[cfg(test)]
mod tests;
mod transaction;
// libsecp256k1-zkp's C code references malloc/free/etc. that
// wasm32-unknown-unknown doesn't ship. We provide Rust shims that
// route C allocations through Rust's global allocator, so the
// symbols resolve at link time and don't end up as env imports the
// JS host has to satisfy. Native builds (cargo test) use the real
// glibc; only wasm32 needs these.
#[cfg(target_arch = "wasm32")]
mod wasm_libc_shim;

// Re-export public functions
pub use address::validate_address;
pub use bitcoin::{btc_derive_address, btc_sign_psbt};
pub use grin::{
    grin_adaptor_complete, grin_adaptor_extract_secret, grin_adaptor_partial_sign,
    grin_adaptor_partial_verify, grin_blind_add, grin_blind_sub, grin_blind_sum,
    grin_bullet_proof_create, grin_bullet_proof_rewind, grin_bullet_proof_verify,
    grin_derive_extended_key, grin_derive_extended_key_legacy_bip39,
    grin_derive_keys, grin_ext_version, grin_kernel_features_bytes, grin_kernel_sig_msg,
    grin_pedersen_commit, grin_point_add, grin_point_sum, grin_schnorr_aggregate_partials,
    grin_schnorr_final_signature, grin_schnorr_partial_sign, grin_schnorr_partial_verify,
    grin_pubkey_to_commitment, grin_receiver_finalize_i3, grin_receiver_init_i1, grin_rewind_hash,
    grin_receiver_round_s2, grin_schnorr_sign, grin_schnorr_verify, grin_secp256k1_public_key,
    grin_sender_blind_excess, grin_sender_finalize_s3, grin_sender_init_s1, grin_sender_round_i2,
    grin_sign_payment_proof, grin_slate_round_trip, grin_slate_summary,
    grin_slate_to_transaction_bytes, grin_slatepack_address, grin_slatepack_address_secret,
    grin_slatepack_address_to_pubkey_hex,
    grin_slatepack_armor, grin_slatepack_bin_decode, grin_slatepack_bin_encode_plain,
    grin_slatepack_dearmor, grin_slatepack_decrypt, grin_slatepack_encrypt,
    grin_slatepack_pack_encrypted, grin_slatepack_pack_plain, grin_slatepack_unpack,
    grin_slatepack_unpack_with_secret, grin_verify_payment_proof,
    // High-level wallet orchestrators (Phase 1 → Phase 2 wasm exposure).
    grin_create_invoice, grin_create_send_transaction, grin_finalize_invoice,
    grin_finalize_send_slate, grin_identify_output, grin_verify_output, grin_verify_legacy_session, grin_random_secret_nonce,
    grin_prepare_finalize_send, grin_prepare_finalize_invoice, grin_quote_invoice_fee,
    grin_sign_incoming_send_slate, grin_sign_invoice, grin_slate_v4_from_bin_hex,
    grin_slate_v4_to_bin_hex,
    // Voucher tx: non-interactive UTXO transfer for social tipping.
    grin_create_grin_voucher, grin_sweep_grin_voucher,
};
pub use keys::derive_key_image;
pub use signing::{compute_key_image, derive_output_key_image, estimate_fee, quote_transaction, sign_transaction};
pub use tip_proof::prove_tip_key_image;
pub use transaction::parse_tx;

/// Simple test function to verify WASM is loaded.
#[wasm_bindgen]
pub fn test() -> String {
    "smirk-wasm ready".to_string()
}

/// Get the library version.
#[wasm_bindgen]
pub fn version() -> String {
    // Include build tag to verify new version is loaded
    // wow25: RctPrunable stores explicit rct_type for proper type 8 serialization
    format!("{}-wow25", env!("CARGO_PKG_VERSION"))
}

#[cfg(feature = "wallet-wow-spend-preparation")]
mod wow_spend;
#[cfg(feature = "wallet-wow-spend-preparation")]
pub use wow_spend::{prepare_wallet_wow_spend, validate_wallet_wow_spend_preparation, sign_wallet_wow_spend_exact, validate_wallet_wow_spend_signed,
    prepare_wallet_xmr_spend, validate_wallet_xmr_spend_preparation, sign_wallet_xmr_spend_exact, validate_wallet_xmr_spend_signed};
