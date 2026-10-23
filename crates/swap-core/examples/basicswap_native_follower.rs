fn main() {
    let digest = swap_core::basicswap::native_follower_fixture_digest();
    for b in digest {
        print!("{b:02x}");
    }
    println!();
}
