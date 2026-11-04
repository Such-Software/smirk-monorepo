//! Fixed synthetic public digests only, never signed recovery bytes.
fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.is_empty() {
        println!(
            "{}",
            hex::encode(swap_core::basicswap::native_leader_recovery_fixture_digest())
        );
    } else if args == ["--stock-public"] {
        println!(
            "{}",
            swap_core::basicswap::native_leader_recovery_stock_public()
        );
    } else {
        eprintln!("fixed_recovery_fixture_arguments_required");
        std::process::exit(2);
    }
}
