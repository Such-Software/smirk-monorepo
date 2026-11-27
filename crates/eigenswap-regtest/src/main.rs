//! `eigenswap-regtest`: a REGTEST-ONLY taker harness. See `RUNBOOK.md`.
#![forbid(unsafe_code)]

use std::process::ExitCode;

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            println!(
                "{}",
                serde_json::json!({"ok": false, "exit_code": 1, "error": error.to_string()})
            );
            return ExitCode::from(1);
        }
    };
    let (code, value) = runtime.block_on(eigenswap_regtest::commands::execute(&arguments));
    // Exactly one JSON object on stdout.
    println!("{value:#}");
    ExitCode::from(code)
}
