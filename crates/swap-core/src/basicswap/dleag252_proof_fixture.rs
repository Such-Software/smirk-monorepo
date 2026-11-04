//! Explicit non-release synthetic proof harness. No real admission or custody.
use super::{dleag252_primitives::producer, Error, Result};
/// Complete synthetic public proof plus fixed-schedule resource counters.
/// Scenarios1..4 are publicly known test witnesses;0 derives a transient witness
/// internally from entropy. Context0..3 selects synthetic role/direction cases.
pub fn synthetic_proof(
    entropy: &[u8],
    scenario: u8,
    context: u8,
) -> Result<(Vec<u8>, usize, usize, usize)> {
    let entropy: &[u8; 32] = entropy
        .try_into()
        .map_err(|_| Error("synthetic entropy length invalid"))?;
    producer::fixture_proof(entropy, scenario, context)
}
