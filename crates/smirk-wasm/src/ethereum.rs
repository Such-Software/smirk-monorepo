//! Thin bindings for the offline Ethereum wallet. Take ownership of the WASM
//! seed copy so it can be wiped even when parsing or signing fails.
use eth_ext::Transfer;
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn transfer(json: &str) -> Result<Transfer, JsValue> {
    if json.len() > 1024 {
        return Err("Oversized ETH transfer.".into());
    }
    serde_json::from_str(json).map_err(|_| JsValue::from_str("Invalid ETH transfer fields."))
}

#[wasm_bindgen]
pub fn eth_address(seed: Vec<u8>) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    eth_ext::address(&seed).map_err(JsValue::from_str)
}

#[wasm_bindgen]
pub fn eth_review_transfer(json: &str) -> Result<String, JsValue> {
    let result = transfer(json)?.review().map_err(JsValue::from_str)?;
    serde_json::to_string(&result).map_err(|_| "ETH review encoding failed.".into())
}

#[wasm_bindgen]
pub fn eth_sign_transfer(
    seed: Vec<u8>,
    json: &str,
    from: &str,
    reviewed: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let result = transfer(json)?
        .sign(&seed, from, reviewed)
        .map_err(JsValue::from_str)?;
    serde_json::to_string(&result).map_err(|_| "ETH transaction encoding failed.".into())
}
