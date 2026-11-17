//! A live check against the real Tor network. Not run in CI: it starts a
//! Tor client and fetches about 2 MB of directory data on first use.
//!
//! ```text
//! cargo run --release --example live -- [HOST [PORT [PATH]]]
//! ```
//!
//! Defaults to `check.torproject.org 80 /api/ip`, whose answer says whether
//! the request arrived over Tor. Give an onion host to test onion access.
//! State and cache go to a fresh temporary directory, removed afterwards.

use std::time::{Duration, Instant};

use smirk_connector::{Connector, Limits, TorDirectories, TorStatus};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

#[tokio::main(flavor = "multi_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let host = args.next().unwrap_or_else(|| "check.torproject.org".into());
    let port: u16 = args.next().map_or(Ok(80), |port| port.parse())?;
    let path = args.next().unwrap_or_else(|| "/api/ip".into());

    let root = std::env::temp_dir().join(format!("smirk-connector-live-{}", std::process::id()));
    let directories = TorDirectories {
        state: root.join("state"),
        cache: root.join("cache"),
    };
    let started = Instant::now();
    let connector = Connector::start(&directories, Limits::default()).await?;
    println!("SOCKS5 on {}", connector.socks_address());

    let mut status = connector.status();
    loop {
        let now = status.borrow_and_update().clone();
        match now {
            TorStatus::Ready => break,
            TorStatus::Failed(reason) => return Err(format!("bootstrap failed: {reason}").into()),
            TorStatus::Starting { fraction, blocked } => {
                println!(
                    "bootstrap {:>3.0}%{}",
                    fraction * 100.0,
                    blocked
                        .map(|why| format!(" (blocked: {why})"))
                        .unwrap_or_default()
                );
            }
        }
        tokio::time::timeout(Duration::from_secs(120), status.changed()).await??;
    }
    println!("ready after {:.1} s", started.elapsed().as_secs_f32());

    // A SOCKS5 CONNECT by name with isolation credentials, as eigenswap-net does.
    let mut stream = TcpStream::connect(connector.socks_address()).await?;
    stream.write_all(&[5, 1, 2]).await?;
    let mut choice = [0u8; 2];
    stream.read_exact(&mut choice).await?;
    stream
        .write_all(&[1, 4, b'l', b'i', b'v', b'e', 1, b'1'])
        .await?;
    let mut auth = [0u8; 2];
    stream.read_exact(&mut auth).await?;
    let mut request = vec![5, 1, 0, 3, u8::try_from(host.len())?];
    request.extend_from_slice(host.as_bytes());
    request.extend_from_slice(&port.to_be_bytes());
    stream.write_all(&request).await?;
    let mut reply = [0u8; 10];
    stream.read_exact(&mut reply).await?;
    if reply[1] != 0 {
        return Err(format!("SOCKS reply {:#04x}", reply[1]).into());
    }
    let connected = Instant::now();
    stream
        .write_all(
            format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n").as_bytes(),
        )
        .await?;
    let mut answer = Vec::new();
    stream.read_to_end(&mut answer).await?;
    let text = String::from_utf8_lossy(&answer);
    println!("{}", text.lines().next().unwrap_or_default());
    if let Some(body) = text.split("\r\n\r\n").nth(1) {
        println!("{}", body.trim());
    }
    println!("request took {:.1} s", connected.elapsed().as_secs_f32());
    drop(connector);
    let _ = std::fs::remove_dir_all(&root);
    Ok(())
}
