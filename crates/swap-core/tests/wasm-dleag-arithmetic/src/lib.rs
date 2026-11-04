//! Non-release synthetic proof fixture. Entropy only, no imported share or seed.
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicU32, Ordering};
static PUBLIC_RESULT: [AtomicU32; 11] = [const { AtomicU32::new(0) }; 11];
#[no_mangle]
pub extern "C" fn synthetic_proof_digest(
    a: u64,
    b: u64,
    c: u64,
    d: u64,
    scenario: u32,
    context: u32,
) -> u32 {
    let (Ok(scenario), Ok(context)) = (u8::try_from(scenario), u8::try_from(context)) else {
        return 0;
    };
    let mut entropy = zeroize::Zeroizing::new([0; 32]);
    for (chunk, value) in entropy.chunks_exact_mut(8).zip([a, b, c, d]) {
        chunk.copy_from_slice(&value.to_be_bytes());
    }
    let Ok((public, workspace, pairs, expansions)) =
        swap_core::basicswap::dleag252_proof_fixture::synthetic_proof(
            entropy.as_ref(),
            scenario,
            context,
        )
    else {
        return 0;
    };
    let digest = Sha256::digest(public);
    for (slot, bytes) in PUBLIC_RESULT.iter().take(8).zip(digest.chunks_exact(4)) {
        slot.store(
            u32::from_le_bytes(bytes.try_into().expect("fixed word")),
            Ordering::Relaxed,
        );
    }
    for (slot, value) in PUBLIC_RESULT[8..]
        .iter()
        .zip([workspace, pairs, expansions])
    {
        slot.store(value as u32, Ordering::Relaxed);
    }
    PUBLIC_RESULT.as_ptr() as u32
}
