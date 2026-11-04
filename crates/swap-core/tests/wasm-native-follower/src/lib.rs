use std::sync::OnceLock;
static DIGEST: OnceLock<[u8; 32]> = OnceLock::new();
// Fixed synthetic flow only. No entropy, key, message or storage input API.
#[no_mangle]
pub extern "C" fn synthetic_follower_digest_word(index: u32) -> u32 {
    if index >= 8 {
        return 0;
    }
    let digest = DIGEST.get_or_init(swap_core::basicswap::native_follower_fixture_digest);
    let offset = index as usize * 4;
    u32::from_be_bytes(
        digest[offset..offset + 4]
            .try_into()
            .expect("public digest word"),
    )
}
