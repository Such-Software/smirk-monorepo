fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.is_empty() {
        println!(
            "{}",
            hex::encode(swap_core::basicswap::native_leader_fixture_digest())
        );
    } else if args.len() == 1 && args[0] == "--stock-public" {
        let packet = swap_core::basicswap::native_leader_stock_public();
        assert!(packet.len() <= 256 * 1024);
        println!("{packet}");
    } else {
        eprintln!("Expected no arguments or --stock-public");
        std::process::exit(2);
    }
}
