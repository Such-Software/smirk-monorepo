//! What a provider is asked to reach: a host and a port (TRANSPORTS, "The
//! dial interface"), and the range rule for addresses from untrusted
//! sources (NET-47).

use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
};

/// Where an address came from. Decides whether the range rule of NET-47
/// applies.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AddressSource {
    /// Typed in or confirmed by the user. Exempt from the IP range rule
    /// (NET-47, last sentence), so a regtest maker on loopback can be dialed.
    User,
    /// Learned from a rendezvous point, Identify, a wormhole push or any
    /// other peer (NET-47, TRANSPORTS "Untrusted targets").
    Untrusted,
}

/// The address family a DNS name is restricted to (`/dns4`, `/dns6`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IpFamily {
    /// IPv4 only.
    V4,
    /// IPv6 only.
    V6,
}

/// The host part of a dial target.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TargetHost {
    /// An IP literal.
    Ip(IpAddr),
    /// A DNS name, optionally restricted to one address family.
    Dns {
        /// The name, lower case, without a trailing dot.
        name: String,
        /// `/dns4` or `/dns6`; `None` for `/dns`.
        family: Option<IpFamily>,
    },
    /// A Tor v3 onion service: the 56 base32 characters, without `.onion`
    /// (NET-6).
    Onion(String),
}

/// A host and port to open a byte stream to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DialTarget {
    host: TargetHost,
    port: u16,
    source: AddressSource,
}

/// A refusal to form a dial target. Says what was wrong.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum TargetRefusal {
    /// Port zero cannot be dialed.
    #[error("refused: port 0 is not a dialable port")]
    ZeroPort,
    /// NET-47: an IP literal from an untrusted source is not globally routable.
    #[error("refused (NET-47): {0} is not a globally routable address")]
    NotRoutable(IpAddr),
    /// The DNS name is empty, too long or contains a character outside
    /// letters, digits, hyphen and dot.
    #[error("refused: {0:?} is not a usable DNS name")]
    InvalidName(String),
    /// NET-3, NET-6: an onion service is named by an `/onion3` component,
    /// never by a DNS component, which a resolver would be asked about.
    #[error("refused (NET-6): an onion name must not appear as a DNS name")]
    OnionAsDnsName,
    /// NET-47: a name from an untrusted source that only ever resolves locally.
    #[error("refused (NET-47): {0:?} names this machine or its local network")]
    LocalName(String),
    /// NET-6: the onion address is not 56 base32 characters.
    #[error("refused (NET-6): not a version 3 onion address")]
    InvalidOnion,
}

impl DialTarget {
    /// A target with an IP literal. Applies the range rule to an untrusted
    /// source (NET-47).
    pub fn ip(ip: IpAddr, port: u16, source: AddressSource) -> Result<Self, TargetRefusal> {
        if port == 0 {
            return Err(TargetRefusal::ZeroPort);
        }
        if source == AddressSource::Untrusted && !is_globally_routable(ip) {
            return Err(TargetRefusal::NotRoutable(ip));
        }
        Ok(Self {
            host: TargetHost::Ip(ip),
            port,
            source,
        })
    }

    /// A target with a DNS name.
    ///
    /// A name that is really an IP literal is treated as one, so that the
    /// range rule cannot be sidestepped by spelling an address as a name. An
    /// onion name is refused for every source: resolving it would hand the
    /// name to a resolver (NET-6, NET-8).
    pub fn dns(
        name: &str,
        family: Option<IpFamily>,
        port: u16,
        source: AddressSource,
    ) -> Result<Self, TargetRefusal> {
        if port == 0 {
            return Err(TargetRefusal::ZeroPort);
        }
        let name = name.strip_suffix('.').unwrap_or(name).to_ascii_lowercase();
        if let Ok(ip) = name.parse::<IpAddr>() {
            let family_matches = match family {
                None => true,
                Some(IpFamily::V4) => ip.is_ipv4(),
                Some(IpFamily::V6) => ip.is_ipv6(),
            };
            if !family_matches {
                return Err(TargetRefusal::InvalidName(name));
            }
            return Self::ip(ip, port, source);
        }
        let well_formed = !name.is_empty()
            && name.len() <= 253
            && name.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && label
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
            });
        if !well_formed {
            return Err(TargetRefusal::InvalidName(name));
        }
        if name == "onion" || name.ends_with(".onion") {
            return Err(TargetRefusal::OnionAsDnsName);
        }
        let local = name == "localhost"
            || name.ends_with(".localhost")
            || name.ends_with(".local")
            || name.ends_with(".internal")
            || !name.contains('.');
        if source == AddressSource::Untrusted && local {
            return Err(TargetRefusal::LocalName(name));
        }
        Ok(Self {
            host: TargetHost::Dns { name, family },
            port,
            source,
        })
    }

    /// A target that is a Tor v3 onion service (NET-6). `address` is the 56
    /// base32 characters without the `.onion` suffix.
    ///
    /// SPEC-GAP(NET-6): length, alphabet and version byte are checked; the
    /// two checksum bytes are not, and are left to the Tor client. See
    /// QUESTIONS.md, round three, T7.
    pub fn onion(address: &str, port: u16, source: AddressSource) -> Result<Self, TargetRefusal> {
        if port == 0 {
            return Err(TargetRefusal::ZeroPort);
        }
        let address = address.to_ascii_lowercase();
        let valid = address.len() == 56
            && address
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || (b'2'..=b'7').contains(&byte))
            // The last character encodes the version byte 0x03 in its low
            // five bits: `d`.
            && address.ends_with('d');
        if !valid {
            return Err(TargetRefusal::InvalidOnion);
        }
        Ok(Self {
            host: TargetHost::Onion(address),
            port,
            source,
        })
    }

    /// The host.
    #[must_use]
    pub const fn host(&self) -> &TargetHost {
        &self.host
    }

    /// The port.
    #[must_use]
    pub const fn port(&self) -> u16 {
        self.port
    }

    /// Where the address came from.
    #[must_use]
    pub const fn source(&self) -> AddressSource {
        self.source
    }

    /// Whether the target is an onion service (NET-6, NET-16).
    #[must_use]
    pub const fn is_onion(&self) -> bool {
        matches!(self.host, TargetHost::Onion(_))
    }

    /// The host as a proxy is told it: an IP literal, a DNS name, or
    /// `<address>.onion`.
    #[must_use]
    pub fn host_text(&self) -> String {
        match &self.host {
            TargetHost::Ip(ip) => ip.to_string(),
            TargetHost::Dns { name, .. } => name.clone(),
            TargetHost::Onion(address) => format!("{address}.onion"),
        }
    }
}

impl fmt::Display for DialTarget {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.host {
            TargetHost::Ip(IpAddr::V6(ip)) => write!(f, "[{ip}]:{}", self.port),
            _ => write!(f, "{}:{}", self.host_text(), self.port),
        }
    }
}

/// NET-47: whether an IP address is globally routable: not loopback,
/// private, link-local, unique-local, unspecified, multicast or broadcast.
/// Carrier-grade NAT space, reserved and documentation ranges are refused
/// too, and an IPv6 address that embeds an IPv4 address is judged by it.
///
/// SPEC-GAP(NET-47): the clause lists seven classes. The additional ranges,
/// the embedded-address rule and the local names refused by
/// [`DialTarget::dns`] are this implementation's reading of "globally
/// routable". See QUESTIONS.md, round three, T6.
#[must_use]
pub fn is_globally_routable(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_routable_v4(ip),
        IpAddr::V6(ip) => is_routable_v6(ip),
    }
}

fn is_routable_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    let refused = a == 0 // "this network", includes the unspecified address
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
        || ip.is_documentation()
        || (a == 100 && (64..128).contains(&b)) // 100.64.0.0/10, carrier-grade NAT
        || (a == 192 && b == 0 && c == 0) // 192.0.0.0/24, protocol assignments
        || (a == 198 && (18..20).contains(&b)) // 198.18.0.0/15, benchmarking
        || a >= 240; // reserved, includes broadcast
    !refused
}

fn is_routable_v6(ip: Ipv6Addr) -> bool {
    let segments = ip.segments();
    // Addresses that carry an IPv4 address are judged by that address:
    // IPv4-mapped, IPv4-compatible, NAT64 and 6to4.
    let embedded = |high: u16, low: u16| {
        let [a, b] = high.to_be_bytes();
        let [c, d] = low.to_be_bytes();
        Ipv4Addr::new(a, b, c, d)
    };
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_routable_v4(mapped);
    }
    if segments[..6] == [0, 0, 0, 0, 0, 0] {
        // Unspecified, loopback and the deprecated IPv4-compatible form.
        return false;
    }
    if segments[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
        return is_routable_v4(embedded(segments[6], segments[7]));
    }
    if segments[0] == 0x2002 {
        return is_routable_v4(embedded(segments[1], segments[2]));
    }
    let refused = ip.is_multicast()
        || (segments[0] & 0xffc0) == 0xfe80 // link-local
        || (segments[0] & 0xfe00) == 0xfc00 // unique-local
        || (segments[0] == 0x2001 && segments[1] == 0x0db8) // documentation
        || (segments[0] & 0xffc0) == 0xfec0; // deprecated site-local
    !refused
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v4(text: &str) -> IpAddr {
        text.parse().expect("an address")
    }

    #[test]
    fn range_rule_refuses_every_non_routable_class() {
        // NET-47: loopback, private, link-local, unique-local, unspecified,
        // multicast, broadcast.
        for text in [
            "127.0.0.1",
            "127.255.0.3",
            "10.1.2.3",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "169.254.10.10",
            "0.0.0.0",
            "0.1.2.3",
            "224.0.0.1",
            "239.255.255.255",
            "255.255.255.255",
            "100.64.0.1",
            "198.18.0.1",
            "240.0.0.1",
            "192.0.2.5",
            "::1",
            "::",
            "fe80::1",
            "fc00::1",
            "fd12:3456::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::127.0.0.1",
            "64:ff9b::7f00:1",
            "2002:7f00:1::1",
            "2002:0a00:1::1",
        ] {
            assert!(!is_globally_routable(v4(text)), "{text} must be refused");
            assert_eq!(
                DialTarget::ip(v4(text), 9939, AddressSource::Untrusted),
                Err(TargetRefusal::NotRoutable(v4(text))),
                "{text}"
            );
            // NET-47, last sentence: the user may type any of them.
            assert!(DialTarget::ip(v4(text), 9939, AddressSource::User).is_ok());
        }
        for text in [
            "1.1.1.1",
            "8.8.4.4",
            "172.32.0.1",
            "100.63.0.1",
            "100.128.0.1",
            "198.20.0.1",
            "223.255.255.1",
            "2606:4700::1111",
            "::ffff:1.1.1.1",
            "64:ff9b::101:101",
            "2002:0101:0101::1",
        ] {
            assert!(is_globally_routable(v4(text)), "{text} must be accepted");
        }
    }

    #[test]
    fn a_name_cannot_smuggle_an_address_or_an_onion() {
        let untrusted = AddressSource::Untrusted;
        // An IP literal spelled as a name is judged as an address.
        assert_eq!(
            DialTarget::dns("127.0.0.1", None, 1, untrusted),
            Err(TargetRefusal::NotRoutable(v4("127.0.0.1")))
        );
        assert_eq!(
            DialTarget::dns("::1", None, 1, untrusted),
            Err(TargetRefusal::NotRoutable(v4("::1")))
        );
        assert_eq!(
            DialTarget::dns("1.1.1.1", Some(IpFamily::V4), 1, untrusted)
                .expect("routable")
                .host(),
            &TargetHost::Ip(v4("1.1.1.1"))
        );
        assert!(matches!(
            DialTarget::dns("1.1.1.1", Some(IpFamily::V6), 1, untrusted),
            Err(TargetRefusal::InvalidName(_))
        ));
        // Names that stay on this machine or network.
        for name in [
            "localhost",
            "LOCALHOST.",
            "db.localhost",
            "printer.local",
            "nas",
            "a.internal",
        ] {
            assert!(
                matches!(
                    DialTarget::dns(name, None, 1, untrusted),
                    Err(TargetRefusal::LocalName(_))
                ),
                "{name}"
            );
            assert!(
                DialTarget::dns(name, None, 1, AddressSource::User).is_ok(),
                "{name}"
            );
        }
        // An onion name never goes to a resolver, whoever supplied it.
        for source in [untrusted, AddressSource::User] {
            assert_eq!(
                DialTarget::dns("abcdef.onion", None, 1, source),
                Err(TargetRefusal::OnionAsDnsName)
            );
        }
        for name in [
            "",
            "a..b",
            "exa mple.org",
            "host/path",
            "a\u{e9}.org",
            "-.-/",
        ] {
            assert!(
                matches!(
                    DialTarget::dns(name, None, 1, AddressSource::User),
                    Err(TargetRefusal::InvalidName(_))
                ),
                "{name:?}"
            );
        }
        let target = DialTarget::dns("Maker.Example.ORG.", Some(IpFamily::V4), 9939, untrusted)
            .expect("an ordinary name");
        assert_eq!(target.host_text(), "maker.example.org");
        assert_eq!(target.to_string(), "maker.example.org:9939");
        assert_eq!(
            DialTarget::dns("example.org", None, 0, untrusted),
            Err(TargetRefusal::ZeroPort)
        );
    }

    #[test]
    fn onion_targets() {
        let address = "3xl2zfur4tpebogsrgn3l7l2illzkhwi3755jplmycmn4q77nxsrl6qd";
        let target = DialTarget::onion(address, 8888, AddressSource::Untrusted).expect("valid");
        assert!(target.is_onion());
        assert_eq!(target.host_text(), format!("{address}.onion"));
        for bad in [
            "",
            "short",
            // 56 characters with a digit outside base32.
            "3xl2zfur4tpebogsrgn3l7l2illzkhwi3755jplmycmn4q77nxsrl6q1",
            // 56 valid characters, wrong version.
            "3xl2zfur4tpebogsrgn3l7l2illzkhwi3755jplmycmn4q77nxsrl6qa",
        ] {
            assert_eq!(
                DialTarget::onion(bad, 8888, AddressSource::User),
                Err(TargetRefusal::InvalidOnion),
                "{bad:?}"
            );
        }
        assert_eq!(
            DialTarget::onion(address, 0, AddressSource::User),
            Err(TargetRefusal::ZeroPort)
        );
    }
}
