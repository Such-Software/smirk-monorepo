use std::io::{Read, Write};
use zeroize::Zeroizing;
fn main() {
    let mut input = Zeroizing::new(Vec::new());
    if std::io::stdin().take(35).read_to_end(&mut input).is_err() || input.len() != 34 {
        eprintln!("synthetic input framing refused");
        std::process::exit(1);
    }
    let Ok((proof, _, _, _)) = swap_core::basicswap::dleag252_proof_fixture::synthetic_proof(
        &input[2..],
        input[0],
        input[1],
    ) else {
        eprintln!("synthetic proof refused");
        std::process::exit(1);
    };
    if std::io::stdout().write_all(&proof).is_err() {
        eprintln!("synthetic public output write failed");
        std::process::exit(1);
    }
}
