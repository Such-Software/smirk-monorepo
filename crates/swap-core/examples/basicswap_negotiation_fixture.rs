//! Pure codec oracle for public non-key markers only. No raw payload output.
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{self, Read};
use swap_core::basicswap::{negotiation::NegotiationPayload, MAX_PAYLOAD_BYTES};
use zeroize::Zeroizing;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    operation: String,
    payload_hex: Zeroizing<String>,
}
fn run(input: &str) -> Result<Value, String> {
    let request: Input = serde_json::from_str(input).map_err(|_| "invalid_input")?;
    if request.operation != "roundtrip" || request.payload_hex.len() > MAX_PAYLOAD_BYTES * 2 {
        return Err("invalid_operation_or_size".into());
    }
    let bytes =
        Zeroizing::new(hex::decode(request.payload_hex.as_str()).map_err(|_| "invalid_encoding")?);
    let payload = NegotiationPayload::decode(&bytes).map_err(|error| error.to_string())?;
    // All-ff is a fixed public INVALID scalar in either byte order. Real private
    // shares are forbidden even as in-memory inputs to this differential oracle.
    let share = match &payload {
        NegotiationPayload::Bid(b) => Some(b.kbvf.expose_view_share()),
        NegotiationPayload::Accept(a) => Some(a.kbvl.expose_view_share()),
        NegotiationPayload::ReverseIntentAccept(a) => Some(a.kbvf.expose_view_share()),
        _ => None,
    };
    if share.is_some_and(|bytes| bytes != &[255; 32]) {
        return Err("non_key_marker_required".into());
    }
    let canonical = payload.encode().map_err(|error| error.to_string())?;
    Ok(
        json!({"ok":true,"kind":payload.kind(),"payload_len":canonical.len(),
        "canonical_matches":canonical.as_slice()==bytes.as_slice(),"canonical_sha256":hex::encode(Sha256::digest(&canonical))}),
    )
}
fn main() {
    let mut input = Zeroizing::new(String::new());
    let output = match io::stdin()
        .take(u64::try_from(MAX_PAYLOAD_BYTES * 2 + 1025).expect("fixed bound"))
        .read_to_string(&mut input)
    {
        Ok(_) if input.len() <= MAX_PAYLOAD_BYTES * 2 + 1024 => match run(&input) {
            Ok(output) => output,
            Err(reason) => json!({"ok":false,"reason":reason}),
        },
        _ => json!({"ok":false,"reason":"input_unreadable_or_size"}),
    };
    println!("{output}");
}
