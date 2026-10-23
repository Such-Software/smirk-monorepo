fn main() {
    let start = std::time::Instant::now();
    let digest = swap_core::basicswap::dleag252_fixture::public_mapping_workload();
    println!("{{\"digest\":\"{}\",\"mapping_pairs\":756,\"rounds_per_lane\":1000,\"elapsed_ns\":{},\"producer\":false}}", hex::encode(digest), start.elapsed().as_nanos());
}
