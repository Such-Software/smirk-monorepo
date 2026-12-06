//! Direct loopback Noise transport for private maker setup. This behaviour
//! publishes no inventory and is not registered by the maker probe binary.
use std::{
    io,
    task::{Context, Poll},
    time::Duration,
};

use eigenswap_core::params::SETUP_PROTOCOL_ID;
use libp2p::{
    core::{transport::PortUse, upgrade::ReadyUpgrade, Endpoint},
    identity::Keypair,
    multiaddr::Protocol,
    noise,
    swarm::{
        behaviour::FromSwarm,
        handler::{OneShotHandler, OneShotHandlerConfig},
        ConnectionDenied, ConnectionId, NetworkBehaviour, Stream, SubstreamProtocol, THandler,
        THandlerInEvent, THandlerOutEvent, ToSwarm,
    },
    tcp, yamux, Multiaddr, PeerId, StreamProtocol, Swarm, SwarmBuilder,
};

type Upgrade = ReadyUpgrade<StreamProtocol>;

#[derive(Debug)]
pub struct AuthenticatedSetupStream {
    peer: PeerId,
    stream: Stream,
}

impl AuthenticatedSetupStream {
    pub async fn setup_until_persisted(
        &mut self,
        env: &mut eigenswap_regtest::guard::Environment,
        inventory: &mut crate::inventory::Inventory,
        wallet: &eigenswap_regtest::wallet_rpc::WalletObserver,
        custody_key: &[u8; 32],
        terms: crate::stream::SessionTerms,
    ) -> Result<crate::stream::ExchangeOutcome, crate::stream::ExchangeError> {
        crate::stream::setup_until_persisted(
            &mut self.stream,
            &self.peer,
            env,
            inventory,
            wallet,
            custody_key,
            terms,
        )
        .await
    }

    pub fn into_parts(self) -> (PeerId, Stream) {
        (self.peer, self.stream)
    }
}

/// A private fixture for one explicitly selected Noise-authenticated peer.
pub struct SetupTransport {
    expected_peer: Option<PeerId>,
    next: Option<AuthenticatedSetupStream>,
    #[cfg(test)]
    open: bool,
}

/// Start a Noise/Yamux maker setup listener on a private IPv4 TCP port.
pub fn listen_loopback(
    identity: Keypair,
    expected_peer: PeerId,
    port: u16,
) -> Result<Swarm<SetupTransport>, Box<dyn std::error::Error + Send + Sync>> {
    let mut swarm = new_swarm(identity, expected_peer)?;
    swarm.listen_on(format!("/ip4/127.0.0.1/tcp/{port}").parse()?)?;
    Ok(swarm)
}

fn new_swarm(
    identity: Keypair,
    expected_peer: PeerId,
) -> Result<Swarm<SetupTransport>, Box<dyn std::error::Error + Send + Sync>> {
    Ok(SwarmBuilder::with_existing_identity(identity)
        .with_tokio()
        .with_tcp(
            tcp::Config::default(),
            noise::Config::new,
            yamux::Config::default,
        )?
        .with_behaviour(|_| SetupTransport::pinned_to(expected_peer))?
        .with_swarm_config(|config| config.with_idle_connection_timeout(Duration::from_secs(90)))
        .build())
}

impl SetupTransport {
    /// Accept a counterparty on loopback for an explicitly opened offer.
    /// The setup transcript binds each reservation to its Noise identity.
    pub(crate) fn for_local_offer() -> Self {
        Self {
            expected_peer: None,
            next: None,
            #[cfg(test)]
            open: false,
        }
    }

    fn pinned_to(peer: PeerId) -> Self {
        Self {
            expected_peer: Some(peer),
            next: None,
            #[cfg(test)]
            open: false,
        }
    }

    fn accept(
        &self,
        peer: PeerId,
        address: &Multiaddr,
    ) -> Result<THandler<Self>, ConnectionDenied> {
        if self.expected_peer.is_some_and(|expected| expected != peer) || !loopback_tcp(address) {
            return Err(denied());
        }
        let protocol =
            SubstreamProtocol::new(Upgrade::new(StreamProtocol::new(SETUP_PROTOCOL_ID)), ())
                .with_timeout(Duration::from_secs(10));
        Ok(OneShotHandler::new(
            protocol,
            OneShotHandlerConfig::default(),
        ))
    }
}

fn denied() -> ConnectionDenied {
    ConnectionDenied::new(io::Error::new(
        io::ErrorKind::PermissionDenied,
        "private maker setup requires a pinned peer on loopback TCP",
    ))
}

fn loopback_tcp(address: &Multiaddr) -> bool {
    let mut parts = address.iter();
    let loopback = match parts.next() {
        Some(Protocol::Ip4(ip)) => ip.is_loopback(),
        Some(Protocol::Ip6(ip)) => ip.is_loopback(),
        _ => false,
    };
    loopback
        && matches!(parts.next(), Some(Protocol::Tcp(port)) if port != 0)
        && parts.next().is_none()
}

impl NetworkBehaviour for SetupTransport {
    type ConnectionHandler = OneShotHandler<Upgrade, Upgrade, Stream>;
    type ToSwarm = AuthenticatedSetupStream;

    fn handle_pending_inbound_connection(
        &mut self,
        _: ConnectionId,
        local: &Multiaddr,
        remote: &Multiaddr,
    ) -> Result<(), ConnectionDenied> {
        if loopback_tcp(local) && loopback_tcp(remote) {
            Ok(())
        } else {
            Err(denied())
        }
    }

    fn handle_established_inbound_connection(
        &mut self,
        _: ConnectionId,
        peer: PeerId,
        local: &Multiaddr,
        remote: &Multiaddr,
    ) -> Result<THandler<Self>, ConnectionDenied> {
        if !loopback_tcp(local) {
            return Err(denied());
        }
        self.accept(peer, remote)
    }

    fn handle_pending_outbound_connection(
        &mut self,
        _: ConnectionId,
        peer: Option<PeerId>,
        addresses: &[Multiaddr],
        _: Endpoint,
    ) -> Result<Vec<Multiaddr>, ConnectionDenied> {
        if self
            .expected_peer
            .is_some_and(|expected| peer.is_some_and(|actual| actual != expected))
            || addresses.is_empty()
            || addresses.iter().any(|address| !loopback_tcp(address))
        {
            return Err(denied());
        }
        Ok(Vec::new())
    }

    fn handle_established_outbound_connection(
        &mut self,
        _: ConnectionId,
        peer: PeerId,
        remote: &Multiaddr,
        _: Endpoint,
        _: PortUse,
    ) -> Result<THandler<Self>, ConnectionDenied> {
        self.accept(peer, remote)
    }

    fn on_swarm_event(&mut self, _: FromSwarm) {}

    fn on_connection_handler_event(
        &mut self,
        peer: PeerId,
        _: ConnectionId,
        event: THandlerOutEvent<Self>,
    ) {
        if let Ok(stream) = event {
            if self.next.is_none() {
                self.next = Some(AuthenticatedSetupStream { peer, stream });
            }
        }
    }

    fn poll(&mut self, _: &mut Context<'_>) -> Poll<ToSwarm<Self::ToSwarm, THandlerInEvent<Self>>> {
        #[cfg(test)]
        if std::mem::take(&mut self.open) {
            return Poll::Ready(ToSwarm::NotifyHandler {
                peer_id: self.expected_peer.expect("test peer is pinned"),
                handler: libp2p::swarm::NotifyHandler::Any,
                event: Upgrade::new(StreamProtocol::new(SETUP_PROTOCOL_ID)),
            });
        }
        match self.next.take() {
            Some(event) => Poll::Ready(ToSwarm::GenerateEvent(event)),
            None => Poll::Pending,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use eigenswap_core::wire::{
        frame::encode_frame,
        setup::{encode_decision, Decision},
    };
    use futures::{AsyncReadExt, AsyncWriteExt, StreamExt};
    use libp2p::swarm::SwarmEvent;

    #[tokio::test]
    async fn maker_receives_setup_stream_with_the_noise_authenticated_taker() {
        let maker_key = Keypair::generate_ed25519();
        let taker_key = Keypair::generate_ed25519();
        let maker_id = maker_key.public().to_peer_id();
        let taker_id = taker_key.public().to_peer_id();
        let mut maker = listen_loopback(maker_key, taker_id, 0).unwrap();
        let mut taker = new_swarm(taker_key, maker_id).unwrap();
        let address = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let SwarmEvent::NewListenAddr { address, .. } = maker.select_next_some().await {
                    break address;
                }
            }
        })
        .await
        .unwrap();
        taker.dial(address).unwrap();

        let frame = encode_frame(&encode_decision(Decision::Abort)).unwrap();
        let mut taker_io = None;
        let mut maker_io = None;
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if taker_io.is_some() && maker_io.is_some() {
                    break;
                }
                tokio::select! {
                    event = maker.select_next_some() => {
                        match event {
                            SwarmEvent::Behaviour(stream) => {
                                let (peer, io) = stream.into_parts();
                                assert_eq!(peer, taker_id);
                                maker_io = Some(io);
                            }
                            SwarmEvent::IncomingConnectionError { error, .. } => panic!("{error}"),
                            _ => {}
                        }
                    }
                    event = taker.select_next_some() => match event {
                        SwarmEvent::ConnectionEstablished { peer_id, .. } => {
                            assert_eq!(peer_id, maker_id);
                            taker.behaviour_mut().open = true;
                        }
                        SwarmEvent::OutgoingConnectionError { error, .. } => panic!("{error}"),
                        SwarmEvent::Behaviour(stream) => {
                            assert_eq!(stream.peer, maker_id);
                            taker_io = Some(stream.stream);
                        }
                        _ => {}
                    }
                }
            }
        })
        .await
        .unwrap();

        let mut maker_io = maker_io.unwrap();
        let mut taker_io = taker_io.unwrap();
        let exchanged = async {
            taker_io.write_all(&frame).await.unwrap();
            taker_io.flush().await.unwrap();
            let mut bytes = vec![0; frame.len()];
            maker_io.read_exact(&mut bytes).await.unwrap();
            assert_eq!(frame, bytes);
        };
        tokio::time::timeout(Duration::from_secs(3), async {
            tokio::select! {
                () = exchanged => {}
                _ = async { loop { maker.select_next_some().await; } } => unreachable!(),
                _ = async { loop { taker.select_next_some().await; } } => unreachable!(),
            }
        })
        .await
        .unwrap();
    }
}
