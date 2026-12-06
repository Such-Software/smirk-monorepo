use crate::transport::SetupTransport;
use async_trait::async_trait;
use eigenswap_core::params::{
    ENCRYPTED_SIGNATURE_PROTOCOL_ID, POST_SETUP_MAX_REQUEST, QUOTE_PROTOCOL_ID,
    TRANSFER_PROOF_PROTOCOL_ID,
};
use futures::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use libp2p::{
    identify, identity::Keypair, noise, ping, request_response as rr, swarm::NetworkBehaviour, tcp,
    yamux, StreamProtocol, Swarm, SwarmBuilder,
};
use serde_json::Value;
use std::{io, time::Duration};

#[derive(Default, Clone)]
pub(super) struct Bytes;
async fn bounded<T: AsyncRead + Unpin>(io: &mut T, limit: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    io.take(limit as u64 + 1).read_to_end(&mut bytes).await?;
    if bytes.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "oversized EigenSwap message",
        ));
    }
    Ok(bytes)
}
#[async_trait]
impl rr::Codec for Bytes {
    type Protocol = StreamProtocol;
    type Request = Vec<u8>;
    type Response = Vec<u8>;
    async fn read_request<T: AsyncRead + Unpin + Send>(
        &mut self,
        _: &StreamProtocol,
        io: &mut T,
    ) -> io::Result<Vec<u8>> {
        bounded(io, POST_SETUP_MAX_REQUEST).await
    }
    async fn read_response<T: AsyncRead + Unpin + Send>(
        &mut self,
        _: &StreamProtocol,
        io: &mut T,
    ) -> io::Result<Vec<u8>> {
        bounded(io, 8).await
    }
    async fn write_request<T: AsyncWrite + Unpin + Send>(
        &mut self,
        _: &StreamProtocol,
        io: &mut T,
        data: Vec<u8>,
    ) -> io::Result<()> {
        io.write_all(&data).await
    }
    async fn write_response<T: AsyncWrite + Unpin + Send>(
        &mut self,
        _: &StreamProtocol,
        io: &mut T,
        data: Vec<u8>,
    ) -> io::Result<()> {
        io.write_all(&data).await
    }
}
#[derive(NetworkBehaviour)]
pub(super) struct Network {
    pub setup: SetupTransport,
    pub quotes: rr::json::Behaviour<(), Value>,
    pub proofs: rr::Behaviour<Bytes>,
    pub signatures: rr::Behaviour<Bytes>,
    identify: identify::Behaviour,
    ping: ping::Behaviour,
    limits: libp2p::connection_limits::Behaviour,
}
pub(super) async fn listen(key: Keypair, port: u16) -> Result<Swarm<Network>, super::Failure> {
    let config = rr::Config::default()
        .with_request_timeout(Duration::from_secs(30))
        .with_max_concurrent_streams(5);
    let mut swarm = SwarmBuilder::with_existing_identity(key)
        .with_tokio()
        .with_tcp(
            tcp::Config::default(),
            noise::Config::new,
            yamux::Config::default,
        )?
        .with_behaviour(|key| Network {
            setup: SetupTransport::for_local_offer(),
            quotes: rr::json::Behaviour::new(
                [(
                    StreamProtocol::new(QUOTE_PROTOCOL_ID),
                    rr::ProtocolSupport::Inbound,
                )],
                config.clone(),
            ),
            proofs: rr::Behaviour::new(
                [(
                    StreamProtocol::new(TRANSFER_PROOF_PROTOCOL_ID),
                    rr::ProtocolSupport::Outbound,
                )],
                config.clone(),
            ),
            signatures: rr::Behaviour::new(
                [(
                    StreamProtocol::new(ENCRYPTED_SIGNATURE_PROTOCOL_ID),
                    rr::ProtocolSupport::Inbound,
                )],
                config,
            ),
            identify: identify::Behaviour::new(identify::Config::new(
                "/comit/xmr/btc/1.0.0".into(),
                key.public(),
            )),
            ping: ping::Behaviour::default(),
            limits: libp2p::connection_limits::Behaviour::new(
                libp2p::connection_limits::ConnectionLimits::default()
                    .with_max_established(Some(8))
                    .with_max_pending_incoming(Some(4)),
            ),
        })?
        .with_swarm_config(|c| c.with_idle_connection_timeout(Duration::from_secs(120)))
        .build();
    swarm.listen_on(format!("/ip4/127.0.0.1/tcp/{port}").parse()?)?;
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            match swarm.select_next_some().await {
                SwarmEvent::NewListenAddr { .. } => return Ok::<(), Failure>(()),
                SwarmEvent::ListenerError { error, .. } => return Err(error.into()),
                SwarmEvent::ListenerClosed { .. } => {
                    return Err("Private maker listener closed before opening.".into())
                }
                _ => {}
            }
        }
    })
    .await??;
    Ok(swarm)
}

use super::Failure;
use futures::StreamExt;
use libp2p::{swarm::SwarmEvent, PeerId};
use tokio::sync::mpsc;

pub(super) enum Incoming {
    Quote(rr::ResponseChannel<Value>),
    Setup(crate::transport::AuthenticatedSetupStream),
    Signature(PeerId, Vec<u8>, rr::ResponseChannel<Vec<u8>>),
    ProofAck(PeerId),
}
pub(super) enum Outgoing {
    Quote(rr::ResponseChannel<Value>, Value),
    Proof(PeerId, Vec<u8>),
    Ack(rr::ResponseChannel<Vec<u8>>),
}
pub(super) async fn pump(
    mut swarm: Swarm<Network>,
    incoming: mpsc::Sender<Incoming>,
    mut outgoing: mpsc::Receiver<Outgoing>,
) -> Result<(), Failure> {
    use eigenswap_core::wire::post_setup::ACKNOWLEDGMENT;
    loop {
        let message = tokio::select! {
            Some(cmd)=outgoing.recv()=>{match cmd{
                Outgoing::Quote(channel,value)=>{let _=swarm.behaviour_mut().quotes.send_response(channel,value);}
                Outgoing::Proof(peer,bytes)=>{swarm.behaviour_mut().proofs.send_request(&peer,bytes);}
                Outgoing::Ack(channel)=>{let _=swarm.behaviour_mut().signatures.send_response(channel,ACKNOWLEDGMENT.to_vec());}
            }continue;}
            event=swarm.select_next_some()=>match event{
                SwarmEvent::Behaviour(NetworkEvent::Setup(stream))=>Incoming::Setup(stream),
                SwarmEvent::Behaviour(NetworkEvent::Quotes(rr::Event::Message{message:rr::Message::Request{channel,..},..}))=>Incoming::Quote(channel),
                SwarmEvent::Behaviour(NetworkEvent::Signatures(rr::Event::Message{peer,message:rr::Message::Request{request,channel,..},..}))=>Incoming::Signature(peer,request,channel),
                SwarmEvent::Behaviour(NetworkEvent::Proofs(rr::Event::Message{peer,message:rr::Message::Response{response,..},..})) if response==ACKNOWLEDGMENT=>Incoming::ProofAck(peer),
                SwarmEvent::ListenerError{error,..}=>return Err(error.into()),
                SwarmEvent::ListenerClosed{..}=>return Err("Private maker listener closed.".into()),
                _=>continue
            }
        };
        // Overload drops a substream without acknowledging it. Polling the
        // swarm must keep going while the owner negotiates an earlier setup.
        match incoming.try_send(message) {
            Ok(()) | Err(mpsc::error::TrySendError::Full(_)) => {}
            Err(mpsc::error::TrySendError::Closed(_)) => return Ok(()),
        }
    }
}
