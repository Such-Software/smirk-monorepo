//! Loopback-only interoperability probe for maker registration and bid quotes.
use std::{error::Error, time::Duration};

use futures::StreamExt;
use libp2p::{
    connection_limits, identify,
    identity::Keypair,
    multiaddr::Protocol,
    noise, ping, rendezvous,
    request_response::{self as rr, ProtocolSupport},
    swarm::{NetworkBehaviour, SwarmEvent},
    tcp, yamux, Multiaddr, PeerId, StreamProtocol, Swarm, SwarmBuilder,
};
use serde_json::{json, Value};
use tokio::time::timeout;

type Failure = Box<dyn Error + Send + Sync>;
const NS: &str = "xmr-btc-swap-testnet";
const QUOTE: StreamProtocol = StreamProtocol::new("/comit/xmr/btc/bid-quote/2.0.0");
const SETUP: StreamProtocol = StreamProtocol::new("/comit/xmr/btc/swap_setup/5.0.0");
const WAIT: Duration = Duration::from_secs(10);

#[derive(NetworkBehaviour)]
struct Maker {
    register: rendezvous::client::Behaviour,
    quotes: rr::json::Behaviour<(), Value>,
    identify: identify::Behaviour,
    ping: ping::Behaviour,
    limits: connection_limits::Behaviour,
}

fn no_offer() -> Value {
    json!({"price":0,"min_quantity":0,"max_quantity":0,"refund_policy":{"type":"FullRefund"}})
}

fn quotes(protocol: StreamProtocol, support: ProtocolSupport) -> rr::json::Behaviour<(), Value> {
    rr::json::Behaviour::new(
        [(protocol, support)],
        rr::Config::default()
            .with_request_timeout(WAIT)
            .with_max_concurrent_streams(5),
    )
}

fn swarm<B: NetworkBehaviour>(make: impl FnOnce(&Keypair) -> B) -> Result<Swarm<B>, Failure> {
    Ok(SwarmBuilder::with_new_identity()
        .with_tokio()
        .with_tcp(
            tcp::Config::default(),
            noise::Config::new,
            yamux::Config::default,
        )?
        .with_behaviour(make)?
        .with_swarm_config(|c| c.with_idle_connection_timeout(Duration::from_secs(90)))
        .build())
}

async fn listen<B: NetworkBehaviour>(s: &mut Swarm<B>) -> Result<Multiaddr, Failure> {
    s.listen_on("/ip4/127.0.0.1/tcp/0".parse()?)?;
    timeout(WAIT, async {
        loop {
            match s.select_next_some().await {
                SwarmEvent::NewListenAddr { address, .. } => return Ok(address),
                SwarmEvent::ListenerError { error, .. } => return Err(Failure::from(error)),
                _ => {}
            }
        }
    })
    .await?
}

fn directory_peer(addr: &Multiaddr) -> Result<PeerId, Failure> {
    let mut parts = addr.iter();
    let ip = matches!(parts.next(), Some(Protocol::Ip4(ip)) if ip.is_loopback());
    match (ip, parts.next(), parts.next(), parts.next()) {
        (true, Some(Protocol::Tcp(port)), Some(Protocol::P2p(id)), None) if port != 0 => Ok(id),
        _ => Err("rendezvous must be a pinned /ip4/loopback/tcp/PORT/p2p/PEER address".into()),
    }
}

async fn maker(directory: &Multiaddr) -> Result<Swarm<Maker>, Failure> {
    let peer = directory_peer(directory)?;
    let mut s = swarm(|key| Maker {
        register: rendezvous::client::Behaviour::new(key.clone()),
        quotes: quotes(QUOTE, ProtocolSupport::Inbound),
        identify: identify::Behaviour::new(
            identify::Config::new("/comit/xmr/btc/1.0.0".into(), key.public())
                .with_agent_version(format!("smirk/0.3.3 ({NS})")),
        ),
        ping: ping::Behaviour::new(ping::Config::new()),
        limits: connection_limits::Behaviour::new(
            connection_limits::ConnectionLimits::default()
                .with_max_established(Some(8))
                .with_max_pending_incoming(Some(4))
                .with_max_established_per_peer(Some(1)),
        ),
    })?;
    let local = listen(&mut s).await?;
    s.add_external_address(local);
    s.dial(directory.clone())?;
    timeout(WAIT, async {
        loop {
            match s.select_next_some().await {
                SwarmEvent::ConnectionEstablished { peer_id, .. } if peer_id == peer => s
                    .behaviour_mut()
                    .register
                    .register(rendezvous::Namespace::from_static(NS), peer, None)?,
                SwarmEvent::Behaviour(MakerEvent::Register(
                    rendezvous::client::Event::Registered {
                        rendezvous_node,
                        namespace,
                        ..
                    },
                )) if rendezvous_node == peer
                    && namespace == rendezvous::Namespace::from_static(NS) =>
                {
                    return Ok::<_, Failure>(())
                }
                SwarmEvent::Behaviour(MakerEvent::Register(
                    rendezvous::client::Event::RegisterFailed { error, .. },
                )) => {
                    return Err(format!("rendezvous refused maker registration: {error:?}").into())
                }
                SwarmEvent::OutgoingConnectionError { error, .. } => return Err(error.into()),
                _ => {}
            }
        }
    })
    .await??;
    Ok(s)
}

async fn answer(s: &mut Swarm<Maker>) {
    if let SwarmEvent::Behaviour(MakerEvent::Quotes(rr::Event::Message {
        message: rr::Message::Request { channel, .. },
        ..
    })) = s.select_next_some().await
    {
        let _ = s.behaviour_mut().quotes.send_response(channel, no_offer());
    }
}

#[derive(NetworkBehaviour)]
struct Consumer {
    discover: rendezvous::client::Behaviour,
    quote: rr::json::Behaviour<(), Value>,
    setup: rr::json::Behaviour<(), Value>,
}

async fn trace() -> Result<Value, Failure> {
    let mut directory =
        swarm(|_| rendezvous::server::Behaviour::new(rendezvous::server::Config::default()))?;
    let directory_id = *directory.local_peer_id();
    let addr = listen(&mut directory)
        .await?
        .with(Protocol::P2p(directory_id));
    // Each task owns its swarm. They terminate with this bounded runtime.
    tokio::spawn(async move {
        loop {
            directory.select_next_some().await;
        }
    });
    let mut advertiser = maker(&addr).await?;
    let expected = *advertiser.local_peer_id();
    tokio::spawn(async move {
        loop {
            answer(&mut advertiser).await;
        }
    });
    let mut consumer = swarm(|key| Consumer {
        discover: rendezvous::client::Behaviour::new(key.clone()),
        quote: quotes(QUOTE, ProtocolSupport::Outbound),
        setup: quotes(SETUP, ProtocolSupport::Outbound),
    })?;
    consumer.dial(addr)?;
    let mut registration = None;
    let mut quote = None;
    loop {
        match consumer.select_next_some().await {
            SwarmEvent::ConnectionEstablished { peer_id, .. } if peer_id == directory_id => {
                consumer.behaviour_mut().discover.discover(
                    Some(rendezvous::Namespace::from_static(NS)),
                    None,
                    None,
                    directory_id,
                )
            }
            SwarmEvent::Behaviour(ConsumerEvent::Discover(
                rendezvous::client::Event::Discovered { registrations, .. },
            )) => {
                let mut found = registrations.into_iter().filter(|r| {
                    r.namespace == rendezvous::Namespace::from_static(NS)
                        && r.record.peer_id() == expected
                });
                let record = found
                    .next()
                    .ok_or("the registered maker was absent from the namespace")?;
                if found.next().is_some() || record.record.addresses().len() != 1 {
                    return Err("unexpected duplicate maker or address".into());
                }
                let addr = record.record.addresses()[0]
                    .clone()
                    .with(Protocol::P2p(expected));
                directory_peer(&addr)?;
                registration = Some(
                    json!({"peer_id":expected.to_string(),"address":addr.to_string(),"ttl_seconds":record.ttl,"namespace":NS}),
                );
                consumer.dial(addr)?;
            }
            SwarmEvent::ConnectionEstablished { peer_id, .. } if peer_id == expected => {
                consumer.behaviour_mut().quote.send_request(&expected, ());
            }
            SwarmEvent::Behaviour(ConsumerEvent::Quote(rr::Event::Message {
                peer,
                message: rr::Message::Response { response, .. },
                ..
            })) if peer == expected => {
                if response != no_offer() {
                    return Err("maker returned unexpected quote terms".into());
                }
                quote = Some(response);
                consumer.behaviour_mut().setup.send_request(&expected, ());
            }
            SwarmEvent::Behaviour(ConsumerEvent::Setup(rr::Event::OutboundFailure {
                peer,
                error: rr::OutboundFailure::UnsupportedProtocols,
                ..
            })) if peer == expected && quote.is_some() => {
                return Ok(json!({"registration":registration,"quote":quote,"setup":"unsupported"}))
            }
            SwarmEvent::Behaviour(ConsumerEvent::Discover(
                rendezvous::client::Event::DiscoverFailed { error, .. },
            )) => return Err(format!("discovery failed: {error:?}").into()),
            SwarmEvent::Behaviour(
                ConsumerEvent::Quote(rr::Event::OutboundFailure { error, .. })
                | ConsumerEvent::Setup(rr::Event::OutboundFailure { error, .. }),
            ) => return Err(error.into()),
            SwarmEvent::OutgoingConnectionError { error, .. } => return Err(error.into()),
            _ => {}
        }
    }
}

async fn serve(address: Multiaddr) -> Result<(), Failure> {
    let peer = directory_peer(&address)?;
    let mut s = maker(&address).await?;
    println!(
        "{}",
        json!({"registered_peer_id":s.local_peer_id().to_string(),"namespace":NS,"session_seconds":60})
    );
    let _ = timeout(Duration::from_secs(60), async {
        loop {
            answer(&mut s).await;
        }
    })
    .await;
    s.behaviour_mut()
        .register
        .unregister(rendezvous::Namespace::from_static(NS), peer);
    // The unregister message has no acknowledgement.
    let _ = timeout(Duration::from_secs(1), async {
        loop {
            answer(&mut s).await;
        }
    })
    .await;
    Ok(())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Failure> {
    match std::env::args().skip(1).collect::<Vec<_>>().as_slice() {
        [command] if command == "trace" => { println!("{}", timeout(Duration::from_secs(20), trace()).await??); Ok(()) }
        [command, address] if command == "serve" => serve(address.parse()?).await,
        _ => Err("usage: eigenswap-maker-regtest trace | serve /ip4/127.0.0.1/tcp/PORT/p2p/RENDEZVOUS_PEER".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn signed_registration_quote_and_setup_refusal() {
        let result = timeout(Duration::from_secs(20), trace())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result["registration"]["namespace"], NS);
        assert_eq!(result["quote"], no_offer());
        assert_eq!(result["setup"], "unsupported");
    }

    #[test]
    fn only_a_pinned_loopback_directory_is_allowed() {
        let id = Keypair::generate_ed25519().public().to_peer_id();
        for address in [
            format!("/ip4/1.2.3.4/tcp/42/p2p/{id}"),
            format!("/dns/localhost/tcp/42/p2p/{id}"),
            "/ip4/127.0.0.1/tcp/42".into(),
        ] {
            assert!(directory_peer(&address.parse().unwrap()).is_err());
        }
    }
}
