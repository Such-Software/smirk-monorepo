//! Explicit non-release synthetic fixture API. Never selected by applications.
//! Entropy is transient test material, not a key import. No caller message or Y.
use super::{otves_arithmetic::fixture, Error, Result};
/// Produces only synthetic public artifacts, to be consumed in memory by the
/// test oracle. Do not persist a ciphertext/signature pair (extractable share).
pub fn synthetic_roundtrip(entropy: &[u8], stock_ciphertext: Option<&[u8]>) -> Result<Vec<u8>> {
    let seed: &[u8; 32] = entropy
        .try_into()
        .map_err(|_| Error("synthetic entropy length invalid"))?;
    fixture::run(seed, stock_ciphertext)
}
