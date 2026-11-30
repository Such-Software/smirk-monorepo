//! Fetches one quote from a maker and prints it as JSON.
//!
//! ```text
//! cargo run --example quote -- <multiaddr> <peer id> --allow-direct
//! cargo run --example quote -- <multiaddr> <peer id> --socks5 127.0.0.1:9050
//! ```
//!
//! One of the two flags is required, and there is no default. With
//! `--allow-direct` the maker sees this machine's network address (NET-8);
//! that is meant for a regtest maker. With `--socks5` the stream goes
//! through a SOCKS5 proxy on the loopback interface, which is assumed to be
//! a Tor SOCKS port; this program starts no Tor client.
//!
//! The address is treated as typed by the user (NET-47), so loopback and
//! private addresses are accepted. A fresh network identity is made for the
//! run (NET-21). Nothing is stored and no swap is started.

use std::{process::ExitCode, sync::Arc};

use eigenswap_core::wire::quote::RefundPolicyKind;
use eigenswap_net::{
    client::MakerClient,
    identity::NetworkIdentity,
    provider::{DirectAllowance, DirectTcp, Requirement, StreamProvider},
    socks5::Socks5Provider,
    target::AddressSource,
    transport::DialPlan,
};
use serde_json::json;

const USAGE: &str =
    "usage: quote <multiaddr> <peer id> (--allow-direct | --socks5 <loopback address:port>)";

fn provider(arguments: &[String]) -> Result<(Arc<dyn StreamProvider>, Vec<Requirement>), String> {
    match arguments {
        [flag] if flag == "--allow-direct" => Ok((
            Arc::new(DirectTcp::allowed(DirectAllowance::PeerLearnsUserAddress)),
            Vec::new(),
        )),
        [flag, proxy] if flag == "--socks5" => {
            let proxy = proxy
                .parse()
                .map_err(|_| format!("{proxy:?} is not an address:port"))?;
            let provider = Socks5Provider::local_tor(proxy).map_err(|error| error.to_string())?;
            Ok((
                Arc::new(provider),
                vec![Requirement::HideAddressFromPeer, Requirement::HidePeerFromOperator],
            ))
        }
        [] => Err(format!(
            "refused: no transport was chosen. --allow-direct shows this machine's network address to the maker; --socks5 uses a local Tor SOCKS port.\n{USAGE}"
        )),
        _ => Err(USAGE.to_owned()),
    }
}

async fn run(arguments: &[String]) -> Result<serde_json::Value, String> {
    let [address, peer, rest @ ..] = arguments else {
        return Err(USAGE.to_owned());
    };
    // Refusals that need no network come first.
    let (provider, requirements) = provider(rest)?;
    let address = address
        .parse()
        .map_err(|error| format!("{address:?} is not a multiaddr: {error}"))?;
    let expected_peer = peer
        .parse()
        .map_err(|error| format!("{peer:?} is not a peer ID: {error}"))?;
    let plan = DialPlan {
        provider,
        requirements,
        address,
        expected_peer,
        source: AddressSource::User,
        upgrade_timeout: None,
    };
    let identity = NetworkIdentity::generate();
    let client = MakerClient::connect(&plan, &identity)
        .await
        .map_err(|error| error.to_string())?;
    let (maker, received) = client
        .quote_and_close()
        .await
        .map_err(|error| error.to_string())?;
    let maker = maker.to_string();

    let quote = &received.quote;
    // NET-60 items 2 to 4. The price check against a market reference
    // (item 5) is not made here.
    let offer = match received.accept() {
        Ok(_) => json!({ "usable": true }),
        Err(refusal) => json!({ "usable": false, "reason": refusal.to_string() }),
    };
    Ok(json!({
        "maker_peer_id": maker,
        "address": plan.address.to_string(),
        "provider": plan.provider.id(),
        "disclosure": plan.provider.disclosure().summary,
        "taker_peer_id": identity.peer_id().to_string(),
        "received_at_secs": received.received_at_secs,
        "quote": {
            "price_sat_per_xmr": quote.price,
            "min_quantity_sat": quote.min_quantity,
            "max_quantity_sat": quote.max_quantity,
            "refund_policy": {
                "type": match quote.refund_policy.kind {
                    RefundPolicyKind::FullRefund => "FullRefund",
                    RefundPolicyKind::PartialRefund => "PartialRefund",
                },
                // The exact decimal as text, never a binary float (NET-53).
                "anti_spam_deposit_ratio": quote.refund_policy.anti_spam_deposit_ratio.to_string(),
            },
            "reserve_proof": quote.reserve_proof.as_ref().map(|proof| json!({
                "address": proof.address,
                "proof_bytes": proof.proof.len(),
                "message": proof.message,
                // NET-54, NET-61 item 1. The proof itself is not verified.
                "message_is_maker_peer_id": proof.message == maker,
                "verified": false,
            })),
        },
        "offer": offer,
    }))
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    match run(&arguments).await {
        Ok(quote) => {
            println!("{quote:#}");
            ExitCode::SUCCESS
        }
        Err(reason) => {
            eprintln!("{reason}");
            ExitCode::FAILURE
        }
    }
}
