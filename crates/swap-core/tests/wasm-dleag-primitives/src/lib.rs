//! Fixed public mapping workload only. No secret inputs or proof generation.
use std::sync::atomic::{AtomicU32, Ordering};
static PUBLIC_DIGEST: [AtomicU32; 8] = [const { AtomicU32::new(0) }; 8];
#[no_mangle]
pub extern "C" fn run_mapping_workload() -> u32 {
    let digest = swap_core::basicswap::dleag252_fixture::public_mapping_workload();
    for (slot, bytes) in PUBLIC_DIGEST.iter().zip(digest.chunks_exact(4)) {
        slot.store(
            u32::from_le_bytes(bytes.try_into().expect("fixed word")),
            Ordering::Relaxed,
        );
    }
    PUBLIC_DIGEST.as_ptr() as u32
}
