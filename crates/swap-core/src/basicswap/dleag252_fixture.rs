//! Non-release fixed public workload, no caller share, seed, point or proof API.
/// Digest of exactly756 public mapping pairs, each lane always1000 rounds.
pub fn public_mapping_workload() -> [u8; 32] {
    super::dleag252_primitives::mapping_workload()
}
