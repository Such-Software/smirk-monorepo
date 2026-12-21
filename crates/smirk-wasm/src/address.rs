//! Address validation and parsing.
//!
//! Supports both Monero and Wownero addresses with their different prefix schemes.

use serde::Serialize;
use wasm_bindgen::prelude::*;

use monero_ed25519::CompressedPoint;
use monero_wallet::address::{AddressType, MoneroAddress, Network};
use crate::result::WasmResult;

/// Address validation result.
#[derive(Serialize)]
pub struct AddressInfo {
    pub valid: bool,
    pub network: String,
    pub is_subaddress: bool,
    pub has_payment_id: bool,
    pub spend_key: String,
    pub view_key: String,
}

/// Wownero mainnet uses two-byte varints, unlike monero-oxide's single
/// prefix byte. Keep the validator and transaction parser on one mapping.
/// Source: wownero/wownero@0447e27d8, src/cryptonote_config.h, mainnet.
pub(crate) fn parse_wownero_address(address: &str, network: Network) -> Result<MoneroAddress, String> {
    let raw = monero_base58::decode_check(address).ok_or("Invalid base58 encoding")?;
    let (prefix, payload) = raw.split_first_chunk::<2>().ok_or("Address too short")?;
    let (keys, suffix) = payload.split_first_chunk::<64>().ok_or("Address too short")?;

    // Match exact wire bytes to reject overlong prefixes. Only integrated
    // addresses carry an eight-byte payment ID, never a subaddress.
    let kind = match prefix {
        [0xB2, 0x20] if suffix.is_empty() => AddressType::Legacy,     // 4146
        [0xB0, 0x5F] if suffix.is_empty() => AddressType::Subaddress, // 12208
        [0x9A, 0x35] => AddressType::LegacyIntegrated(                // 6810
            suffix.try_into().map_err(|_| "Invalid payment ID length")?,
        ),
        _ => return Err("Invalid Wownero prefix or address length".to_string()),
    };

    let spend_bytes: [u8; 32] = keys[..32].try_into().map_err(|_| "Invalid spend key length")?;
    let view_bytes: [u8; 32] = keys[32..].try_into().map_err(|_| "Invalid view key length")?;
    let spend = CompressedPoint::from(spend_bytes)
        .decompress()
        .ok_or("Invalid spend key - not on curve")?;
    let view = CompressedPoint::from(view_bytes)
        .decompress()
        .ok_or("Invalid view key - not on curve")?;
    Ok(MoneroAddress::new(network, kind, spend, view))
}

fn validate_wownero_address(address: &str) -> Result<AddressInfo, String> {
    let addr = parse_wownero_address(address, Network::Mainnet)?;
    Ok(AddressInfo {
        valid: true,
        network: "mainnet".to_string(),
        is_subaddress: addr.is_subaddress(),
        has_payment_id: addr.payment_id().is_some(),
        spend_key: hex::encode(addr.spend().compress().to_bytes()),
        view_key: hex::encode(addr.view().compress().to_bytes()),
    })
}

/// Validate a Monero or Wownero address and return its components.
///
/// Automatically detects the address type based on prefix.
///
/// Returns JSON with address info or error.
#[wasm_bindgen]
pub fn validate_address(address: &str) -> String {
    // Try Monero first (single-byte prefixes: 4, 18, 19, 42, etc.)
    if let Ok(addr) = MoneroAddress::from_str_with_unchecked_network(address) {
        let network = match addr.network() {
            Network::Mainnet => "mainnet",
            Network::Testnet => "testnet",
            Network::Stagenet => "stagenet",
        };

        return WasmResult::ok(AddressInfo {
            valid: true,
            network: network.to_string(),
            is_subaddress: addr.is_subaddress(),
            has_payment_id: addr.payment_id().is_some(),
            spend_key: hex::encode(addr.spend().compress().to_bytes()),
            view_key: hex::encode(addr.view().compress().to_bytes()),
        });
    }

    // Try Wownero (multi-byte varint prefixes)
    match validate_wownero_address(address) {
        Ok(info) => WasmResult::ok(info),
        Err(e) => WasmResult::err(&format!("Invalid address: {}", e)),
    }
}

#[cfg(test)]
mod wownero_prefix_tests {
    use super::*;
    use monero_base58::encode_check;

    // Standard ed25519 basepoint (compressed): a valid curve point, reused for
    // both spend and view keys in synthetic test addresses.
    const POINT: [u8; 32] = [
        0x58, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66,
        0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66,
        0x66, 0x66,
    ];

    /// Base58check Wownero address: varint `prefix` + spend + view (+ 8-byte
    /// payment id when integrated).
    fn wow_addr(prefix: &[u8], has_payment_id: bool) -> String {
        let mut raw = Vec::from(prefix);
        raw.extend_from_slice(&POINT);
        raw.extend_from_slice(&POINT);
        if has_payment_id {
            raw.extend_from_slice(&[0u8; 8]);
        }
        encode_check(raw)
    }

    #[test]
    fn mainnet_address_kinds_match_upstream() {
        let integrated = validate_wownero_address(&wow_addr(&[0x9A, 0x35], true))
            .expect("6810 integrated must validate");
        assert!(integrated.has_payment_id && !integrated.is_subaddress);
        let standard = validate_wownero_address(&wow_addr(&[0xB2, 0x20], false))
            .expect("4146 standard must validate");
        assert!(!standard.has_payment_id && !standard.is_subaddress);
        let sub = validate_wownero_address(&wow_addr(&[0xB0, 0x5F], false))
            .expect("12208 subaddress must validate");
        assert!(sub.is_subaddress && !sub.has_payment_id);
    }

    #[test]
    fn reject_obsolete_prefix_and_mismatched_payment_id_lengths() {
        for address in [
            wow_addr(&[0xB4, 0x20], true), // Former Smirk value 4148
            wow_addr(&[0xB4, 0x20], false),
            wow_addr(&[0x9A, 0x35], false),
            wow_addr(&[0x9A, 0xB5, 0x00], true), // Overlong 6810
            wow_addr(&[0xB2, 0x20], true),
            wow_addr(&[0xB0, 0x5F], true),
        ] {
            assert!(validate_wownero_address(&address).is_err());
        }
    }
}
