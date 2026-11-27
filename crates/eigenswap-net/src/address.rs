//! From a maker's multiaddr to a dial target (NET-3, NET-22, NET-47).
//!
//! This pass dials TCP, DNS-resolved TCP and onion addresses. WebSocket and
//! relay forms are valid addresses of NET-3 that are refused here with a
//! reason of their own, so a caller can tell "not supported yet" from
//! "malformed".

use std::net::IpAddr;

use libp2p_identity::PeerId;
use multiaddr::{Multiaddr, Protocol};

use crate::{
    limits::MAX_ADDRESS_BYTES,
    target::{AddressSource, DialTarget, IpFamily, TargetRefusal},
};

/// A refusal to dial an address. Says which rule it broke.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum AddressRefusal {
    /// NET-47: longer than 512 bytes in binary form.
    #[error("refused (NET-47): the address is {0} bytes in binary form, more than 512")]
    TooLong(usize),
    /// NET-22: the address names another peer than the one being dialed.
    #[error("refused (NET-22): the address names peer {named}, not the peer being dialed")]
    PeerMismatch {
        /// The peer the address names.
        named: PeerId,
    },
    /// NET-3: not one of the address forms a maker is reachable at.
    #[error("refused (NET-3): not an address form a maker can be reached at: {0}")]
    UnknownForm(&'static str),
    /// NET-5: a WebSocket address. Valid, not dialed by this implementation yet.
    #[error("refused: WebSocket addresses (NET-5) are not supported by this implementation yet")]
    WebSocketUnsupported,
    /// NET-72: a relay address. Valid, not dialed by this implementation.
    #[error("refused: circuit relay addresses (NET-72) are not supported by this implementation")]
    RelayUnsupported,
    /// The host and port were refused.
    #[error(transparent)]
    Target(#[from] TargetRefusal),
}

/// Base32 (RFC 4648, lower case, no padding) of the 35 bytes of an onion3
/// address: 56 characters (NET-6).
fn onion_text(bytes: &[u8; 35]) -> String {
    const ALPHABET: &[u8; 32] = b"abcdefghijklmnopqrstuvwxyz234567";
    let mut text = String::with_capacity(56);
    for chunk in bytes.chunks_exact(5) {
        let wide = chunk
            .iter()
            .fold(0u64, |wide, byte| (wide << 8) | u64::from(*byte));
        for position in (0..8).rev() {
            // Five bits at a time; the mask keeps the index below 32.
            let index = usize::try_from((wide >> (position * 5)) & 0x1f).unwrap_or(0);
            text.push(char::from(ALPHABET[index]));
        }
    }
    text
}

/// Turns a maker address into a dial target, applying NET-22 and NET-47.
///
/// Accepted forms: `/ip4|ip6/<addr>/tcp/<port>`, `/dns|dns4|dns6/<name>/tcp/<port>`
/// and `/onion3/<addr>:<port>`, each optionally followed by `/p2p/<peer>`,
/// which must name `expected_peer`. Nothing may follow.
pub fn dial_target(
    address: &Multiaddr,
    expected_peer: &PeerId,
    source: AddressSource,
) -> Result<DialTarget, AddressRefusal> {
    // Cheapest first.
    let length = address.as_ref().len();
    if length > MAX_ADDRESS_BYTES {
        return Err(AddressRefusal::TooLong(length));
    }
    let mut components = address.iter();
    let first = components
        .next()
        .ok_or(AddressRefusal::UnknownForm("the address is empty"))?;

    let tcp_port = |components: &mut multiaddr::Iter<'_>| match components.next() {
        Some(Protocol::Tcp(port)) => Ok(port),
        _ => Err(AddressRefusal::UnknownForm(
            "an IP or DNS component must be followed by /tcp/<port>",
        )),
    };
    // The target is formed after the whole address was looked at, so that a
    // peer mismatch or an unsupported suffix is reported as such.
    enum Host<'a> {
        Ip(IpAddr),
        Dns(std::borrow::Cow<'a, str>, Option<IpFamily>),
        Onion([u8; 35]),
    }
    let (host, port) = match first {
        Protocol::Ip4(ip) => (Host::Ip(IpAddr::V4(ip)), tcp_port(&mut components)?),
        Protocol::Ip6(ip) => (Host::Ip(IpAddr::V6(ip)), tcp_port(&mut components)?),
        Protocol::Dns(name) => (Host::Dns(name, None), tcp_port(&mut components)?),
        Protocol::Dns4(name) => (
            Host::Dns(name, Some(IpFamily::V4)),
            tcp_port(&mut components)?,
        ),
        Protocol::Dns6(name) => (
            Host::Dns(name, Some(IpFamily::V6)),
            tcp_port(&mut components)?,
        ),
        Protocol::Onion3(onion) => (Host::Onion(*onion.hash()), onion.port()),
        _ => {
            return Err(AddressRefusal::UnknownForm(
                "the address must start with an IP, DNS or onion3 component",
            ))
        }
    };

    let mut named_peer = None;
    for component in components {
        match component {
            Protocol::P2p(peer) if named_peer.is_none() => named_peer = Some(peer),
            Protocol::Ws(_) | Protocol::Wss(_) | Protocol::Tls => {
                return Err(AddressRefusal::WebSocketUnsupported)
            }
            Protocol::P2pCircuit => return Err(AddressRefusal::RelayUnsupported),
            _ => {
                return Err(AddressRefusal::UnknownForm(
                    "unexpected component after the host and port",
                ))
            }
        }
    }
    // NET-22: for every source, the user's included.
    if let Some(named) = named_peer {
        if named != *expected_peer {
            return Err(AddressRefusal::PeerMismatch { named });
        }
    }

    Ok(match host {
        Host::Ip(ip) => DialTarget::ip(ip, port, source)?,
        Host::Dns(name, family) => DialTarget::dns(&name, family, port, source)?,
        Host::Onion(bytes) => DialTarget::onion(&onion_text(&bytes), port, source)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::target::TargetHost;

    const MAKER: &str = "12D3KooWGRvf7qVQDrNR5nfYD6rKrbgeTi9x8RrbdxbmsPvxL4mw";
    const OTHER: &str = "12D3KooWMc39w7bZz4RLmJKuUiK9YkbKoEHACZWcL71XNns5dPuD";

    fn peer(text: &str) -> PeerId {
        text.parse().expect("a peer id")
    }

    fn parse(text: &str, source: AddressSource) -> Result<DialTarget, AddressRefusal> {
        dial_target(&text.parse().expect("a multiaddr"), &peer(MAKER), source)
    }

    #[test]
    fn the_dialable_forms_of_net_3() {
        let untrusted = AddressSource::Untrusted;
        let target = parse("/ip4/1.2.3.4/tcp/9939", untrusted).expect("accepted");
        assert_eq!(target.to_string(), "1.2.3.4:9939");
        let target = parse("/ip6/2606:4700::1111/tcp/9939", untrusted).expect("accepted");
        assert_eq!(target.to_string(), "[2606:4700::1111]:9939");
        for (form, family) in [
            ("dns", None),
            ("dns4", Some(IpFamily::V4)),
            ("dns6", Some(IpFamily::V6)),
        ] {
            let target =
                parse(&format!("/{form}/maker.example.org/tcp/9939"), untrusted).expect("accepted");
            assert_eq!(
                target.host(),
                &TargetHost::Dns {
                    name: "maker.example.org".into(),
                    family
                }
            );
        }
        // NET-6, with the first default rendezvous point of NET-38 as the vector.
        let onion = "3xl2zfur4tpebogsrgn3l7l2illzkhwi3755jplmycmn4q77nxsrl6qd";
        let target = parse(&format!("/onion3/{onion}:8888"), untrusted).expect("accepted");
        assert_eq!(target.host(), &TargetHost::Onion(onion.into()));
        assert_eq!(target.port(), 8888);
        assert!(target.is_onion());
        // With the peer's own /p2p suffix.
        assert!(parse(&format!("/onion3/{onion}:8888/p2p/{MAKER}"), untrusted).is_ok());
        assert!(parse(&format!("/ip4/1.2.3.4/tcp/9939/p2p/{MAKER}"), untrusted).is_ok());
    }

    #[test]
    fn an_address_naming_another_peer_is_refused_for_every_source() {
        // NET-22.
        for source in [AddressSource::Untrusted, AddressSource::User] {
            assert_eq!(
                parse(&format!("/ip4/1.2.3.4/tcp/9939/p2p/{OTHER}"), source),
                Err(AddressRefusal::PeerMismatch { named: peer(OTHER) })
            );
        }
        // Two /p2p components are not a form of NET-3.
        assert!(matches!(
            parse(
                &format!("/ip4/1.2.3.4/tcp/9939/p2p/{MAKER}/p2p/{MAKER}"),
                AddressSource::User
            ),
            Err(AddressRefusal::UnknownForm(_))
        ));
    }

    #[test]
    fn untrusted_addresses_must_be_routable_and_the_user_is_exempt() {
        // NET-47.
        for text in [
            "/ip4/127.0.0.1/tcp/9939",
            "/ip4/10.0.0.5/tcp/9939",
            "/ip4/192.168.1.10/tcp/9939",
            "/ip4/169.254.1.1/tcp/9939",
            "/ip4/0.0.0.0/tcp/9939",
            "/ip4/224.0.0.1/tcp/9939",
            "/ip4/255.255.255.255/tcp/9939",
            "/ip6/::1/tcp/9939",
            "/ip6/fe80::1/tcp/9939",
            "/ip6/fd00::1/tcp/9939",
            "/ip6/::ffff:127.0.0.1/tcp/9939",
            "/dns4/127.0.0.1/tcp/9939",
            "/dns/localhost/tcp/9939",
        ] {
            assert!(
                matches!(
                    parse(text, AddressSource::Untrusted),
                    Err(AddressRefusal::Target(
                        TargetRefusal::NotRoutable(_) | TargetRefusal::LocalName(_)
                    ))
                ),
                "{text}"
            );
            assert!(parse(text, AddressSource::User).is_ok(), "{text}");
        }
        assert_eq!(
            parse("/ip4/1.2.3.4/tcp/0", AddressSource::User),
            Err(AddressRefusal::Target(TargetRefusal::ZeroPort))
        );
        assert_eq!(
            parse("/dns4/abcdef.onion/tcp/9939", AddressSource::User),
            Err(AddressRefusal::Target(TargetRefusal::OnionAsDnsName))
        );
    }

    #[test]
    fn other_forms_are_refused_with_their_reason() {
        let user = AddressSource::User;
        for text in [
            "/dns4/discovery.example.org/tcp/443/wss",
            "/dns4/discovery.example.org/tcp/443/tls/ws",
            "/ip4/1.2.3.4/tcp/80/ws",
            "/ip4/1.2.3.4/tcp/80/x-parity-ws/%2Fpath",
        ] {
            assert_eq!(
                parse(text, user),
                Err(AddressRefusal::WebSocketUnsupported),
                "{text}"
            );
        }
        assert_eq!(
            parse(
                &format!("/ip4/1.2.3.4/tcp/4001/p2p/{MAKER}/p2p-circuit"),
                user
            ),
            Err(AddressRefusal::RelayUnsupported)
        );
        for text in [
            "/ip4/1.2.3.4",
            "/ip4/1.2.3.4/udp/9939",
            "/ip4/1.2.3.4/udp/9939/quic-v1",
            "/tcp/9939",
            "/memory/7",
            "/ip4/1.2.3.4/tcp/9939/tcp/1",
            "/dnsaddr/example.org",
        ] {
            assert!(
                matches!(parse(text, user), Err(AddressRefusal::UnknownForm(_))),
                "{text}"
            );
        }
        assert!(matches!(
            dial_target(&Multiaddr::empty(), &peer(MAKER), user),
            Err(AddressRefusal::UnknownForm(_))
        ));
    }

    #[test]
    fn an_over_long_address_is_refused_first() {
        // NET-47: 512 bytes in binary form. A DNS name of 253 bytes fits; the
        // bound is reached with a chain of components.
        let mut address: Multiaddr = "/ip4/1.2.3.4/tcp/9939".parse().expect("a multiaddr");
        while address.as_ref().len() <= MAX_ADDRESS_BYTES {
            address.push(Protocol::P2p(peer(OTHER)));
        }
        assert!(matches!(
            dial_target(&address, &peer(MAKER), AddressSource::User),
            Err(AddressRefusal::TooLong(length)) if length > MAX_ADDRESS_BYTES
        ));
    }
}
