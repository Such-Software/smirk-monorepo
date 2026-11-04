//! Fixed public synthetic fixture, no caller messages or credentials.
fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.is_empty() {
        println!(
            "{}",
            hex::encode(swap_core::basicswap::native_refund_fixture_digest())
        );
    } else if args == ["--stock-public"] {
        println!("{}", swap_core::basicswap::native_refund_stock_public());
    } else {
        eprintln!("fixed_native_refund_arguments_required");
        std::process::exit(2);
    }
}
