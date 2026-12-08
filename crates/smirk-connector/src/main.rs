//! `smirk-connector`: the Tor sidecar of Smirk Desktop.
//!
//! ```text
//! smirk-connector tor --state DIR --cache DIR
//! ```
//!
//! Starts the embedded Tor client and its SOCKS5 port on 127.0.0.1, then
//! reports on stdout, one JSON object per line:
//!
//! ```text
//! {"event":"listening","socks":"127.0.0.1:PORT"}
//! {"event":"status","state":"starting","fraction":0.42,"blocked":null}
//! {"event":"status","state":"ready"}
//! {"event":"status","state":"failed","reason":"..."}
//! {"event":"error","reason":"..."}            (then exit status 1)
//! ```
//!
//! It runs until its stdin reaches end of file, which happens when the
//! desktop app closes the pipe or dies, so the sidecar never outlives the
//! app that started it. It never prints keys or addresses it connects to.

use std::{path::PathBuf, process::ExitCode};

use serde_json::json;
use smirk_connector::{Connector, Limits, TorDirectories, TorStatus};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

fn usage() -> ExitCode {
    eprintln!("usage: smirk-connector tor --state DIR --cache DIR");
    ExitCode::from(2)
}

fn status_line(status: &TorStatus) -> serde_json::Value {
    match status {
        TorStatus::Starting { fraction, blocked } => {
            json!({"event": "status", "state": "starting", "fraction": fraction, "blocked": blocked})
        }
        TorStatus::Ready => json!({"event": "status", "state": "ready"}),
        TorStatus::Failed(reason) => {
            json!({"event": "status", "state": "failed", "reason": reason})
        }
    }
}

async fn emit(line: serde_json::Value) {
    let mut stdout = tokio::io::stdout();
    let _ = stdout.write_all(format!("{line}\n").as_bytes()).await;
    let _ = stdout.flush().await;
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [mode, a, a_value, b, b_value] = args.as_slice() else {
        return usage();
    };
    if mode != "tor" {
        return usage();
    }
    let (mut state, mut cache) = (None, None);
    for (flag, value) in [(a, a_value), (b, b_value)] {
        match flag.as_str() {
            "--state" => state = Some(PathBuf::from(value)),
            "--cache" => cache = Some(PathBuf::from(value)),
            _ => return usage(),
        }
    }
    let (Some(state), Some(cache)) = (state, cache) else {
        return usage();
    };
    if !state.is_absolute() || !cache.is_absolute() {
        return usage();
    }

    let connector =
        match Connector::start(&TorDirectories { state, cache }, Limits::default()).await {
            Ok(connector) => connector,
            Err(error) => {
                emit(json!({"event": "error", "reason": error.to_string()})).await;
                return ExitCode::from(1);
            }
        };
    emit(json!({"event": "listening", "socks": connector.socks_address().to_string()})).await;

    let mut status = connector.status();
    let reporter = tokio::spawn(async move {
        loop {
            let now = status.borrow_and_update().clone();
            emit(status_line(&now)).await;
            if status.changed().await.is_err() {
                return;
            }
        }
    });

    let mut input = BufReader::new(tokio::io::stdin()).lines();
    let mut host: Option<(u64, tokio::task::JoinHandle<()>)> = None;
    while let Ok(Some(line)) = input.next_line().await {
        let fields: Vec<_> = line.split_ascii_whitespace().collect();
        match fields.as_slice() {
            ["host-maker", id, port] if host.is_none() => {
                let (Ok(id), Ok(port)) = (id.parse::<u64>(), port.parse::<u16>()) else {
                    continue;
                };
                match connector.host_maker(port) {
                    Ok((address, task)) => {
                        host = Some((id, task));
                        emit(json!({"event":"maker","id":id,"address":address})).await;
                    }
                    Err(_) => emit(json!({"event":"maker","id":id,"error":"Tor could not start the maker onion service."})).await,
                }
            }
            ["stop-maker", id]
                if host
                    .as_ref()
                    .is_some_and(|(current, _)| Some(*current) == id.parse().ok()) =>
            {
                if let Some((_, task)) = host.take() {
                    task.abort();
                    let _ = task.await;
                }
            }
            _ => {}
        }
    }
    if let Some((_, task)) = host {
        task.abort();
    }
    reporter.abort();
    drop(connector);
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_lines_carry_what_the_desktop_reads() {
        let starting = status_line(&TorStatus::Starting {
            fraction: 0.5,
            blocked: Some("no network".into()),
        });
        assert_eq!(starting["event"], "status");
        assert_eq!(starting["state"], "starting");
        assert_eq!(starting["fraction"], 0.5);
        assert_eq!(starting["blocked"], "no network");
        assert_eq!(status_line(&TorStatus::Ready)["state"], "ready");
        let failed = status_line(&TorStatus::Failed("why".into()));
        assert_eq!(
            (failed["state"].as_str(), failed["reason"].as_str()),
            (Some("failed"), Some("why"))
        );
    }
}
