use std::sync::OnceLock;
static DIGEST: OnceLock<[u8; 32]> = OnceLock::new();
#[no_mangle]
pub extern "C" fn synthetic_native_leader_recovery_digest_word(index: u32) -> u32 {
    if index >= 8 {
        return 0;
    }
    let digest = DIGEST.get_or_init(swap_core::basicswap::native_leader_recovery_fixture_digest);
    let start = usize::try_from(index).expect("bounded index") * 4;
    u32::from_be_bytes(digest[start..start + 4].try_into().expect("digest word"))
}
