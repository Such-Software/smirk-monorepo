//! Bounded public-input verification adapter for the independent reference oracle.
use std::io::{self, Read};
use swap_core::basicswap::verification::{verify_dleag, verify_ecdsa_otves, DLEAG_PROOF_BYTES};

fn run(input: &[u8]) -> Result<(), &'static str> {
    match input.first() {
        Some(1) if input.len() == 1 + DLEAG_PROOF_BYTES + 33 + 32 => {
            let fields = &input[1..];
            verify_dleag(
                &fields[..DLEAG_PROOF_BYTES],
                &fields[DLEAG_PROOF_BYTES..DLEAG_PROOF_BYTES + 33],
                &fields[DLEAG_PROOF_BYTES + 33..],
            )
            .map_err(|_| "DLEAG verification failed")?;
        }
        Some(2) if input.len() == 1 + 196 + 33 + 33 + 32 => {
            let fields = &input[1..];
            verify_ecdsa_otves(
                &fields[..196],
                &fields[196..229],
                &fields[229..262],
                &fields[262..],
            )
            .map_err(|_| "OtVES verification failed")?;
        }
        _ => return Err("invalid public fixture operation or length"),
    }
    Ok(())
}

fn main() {
    let mut input = Vec::new();
    let result = io::stdin()
        .take(50_001)
        .read_to_end(&mut input)
        .map_err(|_| "public fixture input read failed")
        .and_then(|_| run(&input));
    match result {
        Ok(()) => println!("{{\"ok\":true}}"),
        Err(reason) => println!("{{\"ok\":false,\"reason\":\"{reason}\"}}"),
    }
}
