fn main() {
    let digest = swap_core::basicswap::own_offer_fixture_digest();
    println!("{}", hex::encode(digest));
}
