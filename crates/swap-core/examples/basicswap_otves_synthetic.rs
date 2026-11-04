//! Non-release bounded binary stdin harness. Never accepts key/message/Y inputs.
use std::io::{Read, Write};
use swap_core::basicswap::otves_fixture::synthetic_roundtrip;
fn run() -> Result<(), ()> {
    let mut input = zeroize::Zeroizing::new(Vec::new());
    std::io::stdin()
        .take(229)
        .read_to_end(&mut input)
        .map_err(|_| ())?;
    if !matches!(input.len(), 32 | 228) {
        return Err(());
    }
    let output = synthetic_roundtrip(&input[..32], (input.len() == 228).then(|| &input[32..]))
        .map_err(|_| ())?;
    std::io::stdout().write_all(&output).map_err(|_| ())
}
fn main() {
    if run().is_err() {
        eprintln!("synthetic fixture refused");
        std::process::exit(1);
    }
}
