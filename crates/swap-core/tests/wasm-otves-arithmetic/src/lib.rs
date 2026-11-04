//! Non-release, no-import fixture, no raw key/message/Y entrypoint.
use sha2::{Digest, Sha256};
use swap_core::basicswap::otves_fixture::synthetic_roundtrip;
// A packed entropy buffer only. The synthetic core derives its own fixed inputs.
#[no_mangle]
pub extern "C" fn synthetic_hash_word(a: u64, b: u64, c: u64, d: u64, index: u32) -> u32 {
    if index >= 8 {
        return 0;
    }
    let mut entropy = zeroize::Zeroizing::new([0; 32]);
    for (chunk, value) in entropy.chunks_exact_mut(8).zip([a, b, c, d]) {
        chunk.copy_from_slice(&value.to_be_bytes());
    }
    let Ok(public) = synthetic_roundtrip(entropy.as_ref(), None) else {
        return 0;
    };
    let hash = Sha256::digest(public);
    let offset = index as usize * 4;
    u32::from_be_bytes(hash[offset..offset + 4].try_into().expect("fixed word"))
}
