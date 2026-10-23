//! Non-release, no-import deterministic scheduler. No caller-supplied secrets,
//! identities, protocol bytes, clocks, store callbacks or authoring capability.
#[no_mangle]
pub extern "C" fn synthetic_async_case(case: u32) -> u32 {
    u32::from(swap_core::basicswap::async_vault_synthetic_case(case))
}
