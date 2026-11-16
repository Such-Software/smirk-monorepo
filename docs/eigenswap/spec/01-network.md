# Eigenswap network layer specification (NET)

> Status: draft, extracted from eigenwallet core 5.0.4 · Updated 2026-11-16 · Applies to: Smirk eigenswap taker

This document specifies the network behavior a taker ("Bob", pays BTC, receives XMR) needs
in order to find eigenwallet makers ("Alice", runs the `asb` daemon), connect to them and
obtain quotes. It stops where the swap setup handshake begins.

Other sections own the rest of the protocol and are referenced by prefix: **SET** (swap
setup handshake and its verification), **BTC** (Bitcoin transaction graph), **XMR**
(Monero keys and proofs), **FSM** (taker state machine and post-setup protocols).

## 0. Conventions

- MUST, SHOULD and MAY carry their usual requirement-level meaning.
- Role tags: **[taker]** is something our implementation does. **[maker-observed]** is
  behavior of a 5.0.4 maker (or of a rendezvous point) that we can rely on or must
  tolerate. **[safety]** is a check that protects the taker's funds or privacy.
- "Upstream taker" means the eigenwallet 5.0.4 GUI/CLI taker. Where we deliberately
  recommend something stricter than the upstream taker, the clause says so.
- All integers on the wire are unsigned unless stated. "uvarint" is the multiformats
  unsigned varint (7 bits per byte, least significant group first).
- Byte strings are written in hex. Text constants are ASCII and case sensitive.
- Facts marked *(dependency)* come from reading the public source of the pinned
  dependency version, not from eigenwallet's own tree. They are restated in section 16
  when a live vector should confirm them.

## 1. Stack overview

| Layer | Choice in 5.0.4 | Negotiated ID |
| --- | --- | --- |
| Base transport | TCP, DNS-resolved TCP, WebSocket (ws/wss), Tor onion service | none |
| Connection negotiation | multistream-select 1.0.0 | `/multistream/1.0.0` |
| Security | Noise XX, the only option offered | `/noise` |
| Multiplexer | Yamux, the only option offered | `/yamux/1.0.0` |
| Stream negotiation | multistream-select 1.0.0, once per stream | `/multistream/1.0.0` |
| Application | request-response protocols, Identify, Ping, Rendezvous | see NET-23 |

**NET-1** [maker-observed] The reference stack is rust-libp2p 0.54.1 with these component
versions: core 0.42.0, swarm 0.45.1, noise 0.45.0, yamux binding 0.46.0 (which carries
both yamux 0.12.1 and yamux 0.13.10), multistream-select 0.13.0, request-response 0.27.0,
identify 0.45.0, ping 0.45.0, rendezvous 0.15.0, relay 0.18.0, websocket 0.44.0, dns
0.42.0, tcp 0.42.0, identity 0.2.13, multiaddr 0.18.2. Any libp2p implementation that
matches the wire behavior in this document interoperates; the version list exists so
that ambiguities can be resolved against those exact releases.

**NET-2** [maker-observed] The following do NOT exist in 5.0.4 and a taker MUST NOT
depend on them: QUIC, WebRTC, WebTransport, the libp2p TLS security upgrade, mplex,
mDNS, Kademlia, gossipsub, AutoNAT, hole punching (DCUtR), UPnP. Circuit relay exists
only as a taker-side client (section 11).

## 2. Addresses and base transports

**NET-3** [maker-observed] A maker is reachable at one or more multiaddrs of these forms.
Addresses are normally advertised without a trailing `/p2p/<peer id>` component; the
peer ID comes from the signed record that carried the address (NET-42).

| Form | Meaning | Notes |
| --- | --- | --- |
| `/ip4/<a.b.c.d>/tcp/<port>` or `/ip6/<addr>/tcp/<port>` | plain TCP | default listen port 9939 on mainnet, 9839 on testnet |
| `/dns4/<host>/tcp/<port>` (also `/dns/`, `/dns6/`) | TCP after DNS resolution | |
| `/onion3/<56 base32 chars>:<port>` | Tor v3 onion service | the maker's automatic onion service always uses port 9939 |
| `/dns4/<host>/tcp/443/wss` | WebSocket over TLS | typically a TLS-terminating tunnel in front of the maker |
| `/ip4/.../tcp/<port>/ws`, `/dns4/.../tcp/<port>/ws` | plain WebSocket | |
| `<relay address>/p2p/<relay id>/p2p-circuit` | circuit relay v2 | taker-side support only, see section 11 |

**NET-4** [taker] To dial a TCP or DNS address the taker opens a TCP connection (the
upstream taker sets TCP_NODELAY and uses the system resolver) and then starts the
upgrade in section 3 directly on the byte stream.

**NET-5** [taker] To dial a WebSocket address the taker MUST accept the suffix forms
`/ws`, `/wss` and `/tls/ws`. `/wss` and `/tls/ws` mean TLS first. The host part MUST be
an IP or DNS component followed by `/tcp/<port>`; an onion host cannot carry a WebSocket
suffix in 5.0.4. Rules *(dependency)*:

- TLS uses the public WebPKI root set and the DNS name as server name. The upstream
  taker does not pin certificates.
- The HTTP upgrade request uses `Host: <host>:<port>` and request path `/` unless the
  multiaddr carries an explicit path (`/x-parity-ws/<percent-encoded path>` or
  `/x-parity-wss/...`). No WebSocket subprotocol is requested. Redirects are not followed.
- After the handshake the libp2p byte stream is carried in **binary** frames. Frame
  boundaries carry no meaning; a receiver MUST treat the concatenated payloads as one
  byte stream.
- The upgrade in section 3 then runs inside the WebSocket byte stream. TLS here protects
  only the hop to the TLS terminator; Noise still provides end-to-end authentication.

**NET-6** [taker] To dial `/onion3/<addr>:<port>` the taker opens a Tor stream to
`<addr>.onion` on `<port>` and runs the upgrade in section 3 directly on that stream. No
TLS and no WebSocket framing are used on onion addresses. The 56 character address is
the standard v3 form: base32 of 32 byte public key, 2 byte checksum, version byte 0x03.
Binary multiaddr form: protocol code 445 as uvarint (`BD 03`), 35 address bytes, 2 byte
big-endian port, 39 bytes in total.

**NET-7** [maker-observed] The maker's main onion service:

- accepts streams only for its own virtual port (9939); other ports are refused;
- has Tor onion-service proof of work enabled, so under load an introduction may
  require client effort. A taker's Tor client SHOULD support onion-service proof of work;
- allows at most 4 concurrent Tor streams per rendezvous circuit;
- processes at most 16 rendezvous requests concurrently by default (operator setting);
- uses 5 introduction points by default (operator setting).

**NET-8** [taker][safety] Transport selection in the upstream taker is all-or-nothing per
session: when its embedded Tor client is enabled, every dial whose first two components
are IP+TCP, DNS+TCP or onion3 goes through Tor (clearnet targets leave through an exit),
including the TCP leg of WebSocket addresses. When Tor is disabled, onion addresses
cannot be dialed at all. Our taker MUST NOT silently fall back from Tor to a direct
connection for any address, and MUST surface "Tor off" as a state in which every maker
and every rendezvous point it contacts learns its IP address (see NET-81).

**NET-9** [taker] The upstream taker paces Tor dials with three priority classes. This is
local policy with no wire effect; we SHOULD adopt something equivalent so that a large
maker list cannot starve the dials that matter.

| Class | Who | Max concurrent dials | Min spacing between dial starts |
| --- | --- | --- | --- |
| High | rendezvous points; makers with a swap in progress | 5 | 100 ms |
| Normal | makers discovered through rendezvous in this session | 2 | 1 s |
| Low | makers loaded from local storage at startup | 1, and only while no High or Normal dial is waiting | 4 s |

A peer's class only ever rises during a session.

## 3. Connection upgrade

**NET-10** [taker] Protocol negotiation uses multistream-select 1.0.0 *(dependency)*:

- every message is `uvarint(length) || payload`, and every payload ends with a newline
  byte (0x0A) that is included in the length;
- each side sends the header `/multistream/1.0.0` (framed: `13` then the 19 bytes);
- the dialer of the connection (or opener of the stream) proposes one protocol ID; the
  listener echoes it to accept or answers `na` to refuse;
- a single negotiation message is at most 16383 bytes;
- the 5.0.4 dialer waits for the listener's confirmation before sending protocol data
  on connection upgrades. A taker MAY pipeline the header with its first proposal.

**NET-11** [taker] The security upgrade MUST be `/noise`. A 5.0.4 maker offers nothing
else. Parameters *(dependency, identical to the libp2p Noise specification)*:

- Noise protocol name `Noise_XX_25519_ChaChaPoly_SHA256`, empty prologue;
- the connection dialer is the Noise initiator;
- message 1 (initiator): `e`, empty payload. Message 2 (responder): `e, ee, s, es` with
  a handshake payload. Message 3 (initiator): `s, se` with a handshake payload;
- every Noise message, handshake or transport, is framed as a 2 byte big-endian length
  followed by that many bytes.

**NET-12** [taker][safety] The handshake payload is a protobuf message with these fields:

| Field no. | Name | Type | Content |
| --- | --- | --- | --- |
| 1 | `identity_key` | bytes | the sender's libp2p public key in its protobuf encoding (NET-20) |
| 2 | `identity_sig` | bytes | signature by the identity key over the ASCII bytes `noise-libp2p-static-key:` followed by the sender's 32 byte Noise static public key |
| 4 | `extensions` | message, optional | not sent by 5.0.4; MUST be tolerated |

The taker MUST verify `identity_sig`, MUST derive the remote peer ID from
`identity_key`, and MUST abort the connection unless that peer ID equals the peer ID it
intended to dial (NET-22).

**NET-13** [taker] After the handshake, each transport frame is one ChaCha20-Poly1305
ciphertext (16 byte tag) of at most 65535 bytes including the tag. The 5.0.4 peers send
at most 64511 plaintext bytes per frame. A taker MUST accept frames up to 65535 bytes and
MUST NOT send larger ones.

**NET-14** [maker-observed] The multiplexer MUST be `/yamux/1.0.0` (standard Yamux:
12 byte header, version 0, initial stream window 256 KiB, the connection dialer uses odd
stream IDs). A 5.0.4 maker, and a 5.0.4 taker on direct connections, run it with these
non-default limits *(dependency for the mechanism)*:

| Parameter | Value |
| --- | --- |
| Maximum concurrent streams per connection, counting both directions together | **5** |
| Per-stream receive window | 262144 bytes, credit returned as the application reads |
| Per-stream receive buffer limit | 1048576 bytes |
| Data frame size used when sending | 16384 bytes |
| Reads after the remote closed the stream | not permitted |

When a new inbound stream arrives while 5 streams already exist, the maker does not
refuse that one stream: it **terminates the whole connection** with a Yamux GoAway
(internal error for a data frame, protocol error for a window update frame). A peer that
exceeds its send window is also terminated.

**NET-15** [taker] The taker MUST ensure that the total number of open streams on a
connection to a maker, counting streams opened by either side, never exceeds 5.
Budget guidance:

- The maker opens on its own initiative: 1 long-lived Ping stream; 1 short Identify
  stream at connect and every 300 s; 1 short wormhole stream after connect and every
  300 s (NET-66); transfer-proof streams during a swap (FSM). Worst case 4 at once.
- The upstream taker opens: 1 long-lived Ping stream; 1 short Identify stream at connect
  and every 300 s; 1 quote stream every 45 s; one long-lived setup stream during swap
  setup (SET); encrypted-signature and cooperative-redeem streams (FSM).
- We SHOULD hold at most one self-initiated application stream open per connection at
  any time, SHOULD NOT poll quotes on a connection while a swap setup stream is open on
  it, and MAY omit our own outbound Ping stream to makers to keep headroom (Ping is
  optional, NET-30).
- The taker SHOULD apply the same cap of 5 to inbound streams from a maker, but SHOULD
  reset the offending stream instead of dropping the connection.

**NET-16** [maker-observed] Upgrade deadlines. The maker abandons an inbound connection
whose transport accept, multistream-select, Noise and Yamux negotiation have not all
completed within **10 seconds**. (The source also configures a 15 s limit for the
security and multiplexing steps; the 10 s limit wraps it and is the effective one.) The
upstream taker applies the same 10 s to its outbound dials, and that budget includes
time spent waiting in the Tor pacing queue of NET-9. Our taker MUST complete its side of
the upgrade promptly and SHOULD use a longer local dial timeout for onion addresses (30 s
or more), because the maker's deadline only starts when the maker sees the stream.

**NET-17** [taker] Stream-level negotiation and request deadlines: an inbound or outbound
stream whose protocol negotiation does not finish within 10 s is dropped by default; the
request-response protocols replace this with their own request timeout (60 s for
quotes and wormholes, 10 s for rendezvous).

**NET-18** [maker-observed] Rendezvous points run the same Noise and Yamux upgrade but
with stock multiplexer settings (512 streams, yamux 0.13 flow control) and an idle
timeout of 600 s. The 10 s upgrade deadline of NET-16 applies there too.

## 4. Identity

**NET-19** [maker-observed] Makers use an Ed25519 libp2p identity. A maker derives it
deterministically from a 32 byte seed stored in its data directory:
`identity_secret = SHA-256( SHA-256(seed || "NETWORK") || "LIBP2P_IDENTITY" )`, where the
strings are ASCII without terminator and `identity_secret` is used as the 32 byte
Ed25519 secret seed (RFC 8032). A maker's peer ID is therefore stable for the lifetime of
its seed, and it is the key under which takers and rendezvous points know the maker.

The upstream taker uses the same derivation, with the seed being the 32 byte entropy of
the user's Monero wallet seed (or, in the legacy CLI path, a random 32 byte seed file).
Its peer ID is therefore a permanent function of the wallet.

**NET-20** [taker] The taker MUST use an Ed25519 identity key. It is the only key type a
taker can count on a 5.0.4 maker being able to decode. Encodings:

- public key protobuf: field 1 = key type (Ed25519 is 1), field 2 = the 32 byte key;
  the encoding is the 36 bytes `08 01 12 20 || key`;
- peer ID bytes: identity multihash of that encoding, `00 24 || 36 bytes` (38 bytes);
- peer ID text: base58btc of the 38 bytes with no multibase prefix. Ed25519 peer IDs
  start with `12D3KooW`. This text form is what appears in `/p2p/` components, in
  databases and in the reserve proof message (NET-54).

**NET-21** [taker][safety] Identity lifetime:

- The peer ID the taker used during swap setup with a maker MUST be used for every later
  connection to that maker until the swap is finished. The maker addresses transfer
  proofs, wormholes and its peer checks to that peer ID (FSM, section 10).
- The taker identity MUST NOT be derived from wallet spend or view keys or from the
  wallet seed, and SHOULD NOT be shared across wallets. This is stricter than upstream.
- The taker MAY use a fresh identity per swap, and a separate throwaway identity for
  discovery and quote polling, provided the first rule holds. Upstream does not exercise
  this; it MUST be covered by a regtest run before we rely on it (section 16).

**NET-22** [taker][safety] Every dial targets a specific expected peer ID. The taker MUST
close any connection whose Noise-authenticated peer ID differs from the expected one,
and MUST reject an address whose own `/p2p/` component names a different peer ID than
the one being dialed. The taker MUST NOT treat network location (IP, onion address, TLS
certificate) as identity.

## 5. Stream protocols

**NET-23** [taker] Protocol IDs, exact strings:

| Protocol ID | Purpose | Opened by | Codec | Owner |
| --- | --- | --- | --- | --- |
| `/ipfs/id/1.0.0` | Identify | both | protobuf, uvarint length prefix | NET-25 to NET-29 |
| `/ipfs/id/push/1.0.0` | Identify push | supported, not actively used | protobuf | NET-26 |
| `/ipfs/ping/1.0.0` | Ping | both | 32 raw bytes echoed | NET-30 |
| `/rendezvous/1.0.0` | Rendezvous register and discover | client to rendezvous point | protobuf, uvarint length prefix | section 8 |
| `/comit/xmr/btc/bid-quote/2.0.0` | Quote | taker | JSON, delimited by stream close | section 9 |
| `/comit/xmr/btc/wormhole/1.0.0` | Wormhole address push | maker | CBOR, delimited by stream close | section 10 |
| `/comit/xmr/btc/swap_setup/5.0.0` | Swap setup | taker | see SET | SET |
| `/comit/xmr/btc/transfer_proof/1.0.0` | Monero transfer proof | maker | CBOR | FSM |
| `/comit/xmr/btc/encrypted_signature/1.0.0` | Encrypted signature | taker | CBOR | FSM |
| `/comit/xmr/btc/cooperative_xmr_redeem_after_punish/1.0.0` | Cooperative redeem | taker | CBOR | FSM |
| `/libp2p/circuit/relay/0.2.0/hop`, `/libp2p/circuit/relay/0.2.0/stop` | Circuit relay v2 | taker to relay | protobuf | section 11 |

**NET-24** [taker] Every stream starts with multistream-select (NET-10). Support for an
optional protocol is signaled only in two ways: the outcome of that negotiation (the
listener answers `na` when it does not speak the protocol), and the `protocols` list in
Identify. There is no other capability or feature flag anywhere in the network layer.
The taker MUST answer `na` for protocol IDs it does not implement and MUST NOT leave
such a stream hanging.

All the request-response protocols above share one stream discipline *(dependency)*:
the requester opens a new stream, writes the whole request, closes its write side, and
reads until the responder closes; the responder reads until the requester's close,
writes the whole response and closes. There is no length prefix on JSON and CBOR
bodies. One stream carries exactly one request and one response. If the responder
closes without writing anything, the request failed.

## 6. Identify and Ping

**NET-25** [maker-observed] Identify strings in 5.0.4:

| Field | Maker | Upstream taker |
| --- | --- | --- |
| `protocolVersion` | `/comit/xmr/btc/1.0.0` | `/comit/xmr/btc/1.0.0` |
| `agentVersion` | `asb/<semver> (<namespace>)`, for example `asb/5.0.4 (xmr-btc-swap-mainnet)` | `cli/<semver> (<namespace>)` |

`<namespace>` is the rendezvous namespace string of NET-37. Neither side compares or
validates the other's `protocolVersion`, and the maker does not act on the taker's
`agentVersion` (it only feeds metrics).

**NET-26** [taker] Identify is standard libp2p Identify: the requester opens
`/ipfs/id/1.0.0` and the responder sends one uvarint-length-prefixed protobuf message
(at most 4096 bytes) with fields `publicKey` (1), `listenAddrs` (2, repeated binary
multiaddr), `protocols` (3, repeated string), `observedAddr` (4), `protocolVersion` (5),
`agentVersion` (6). Both 5.0.4 roles send a request when a connection is established and
every 300 s after. Identify is OPTIONAL for interoperability: a maker serves quotes and
swaps to a peer that never answers Identify.

**NET-27** [taker][safety] If the taker answers Identify it:

- MUST NOT include any listen address (the taker does not listen). The upstream taker
  additionally filters loopback, private, link-local and unspecified addresses out of
  what it would send;
- SHOULD send `protocolVersion` `/comit/xmr/btc/1.0.0`;
- SHOULD choose its `agentVersion` deliberately: an honest distinct agent string makes
  our takers trivially distinguishable from upstream takers; copying the upstream string
  misrepresents the software. Whatever is chosen, it MUST keep the shape
  `<name>/<semver> (<namespace>)` so that peers which parse it do not fail;
- SHOULD list in `protocols` exactly the inbound protocols it serves.

**NET-28** [taker] The taker reads the maker's software version from `agentVersion`:
take the text after the first `/`, cut it at the first whitespace, and parse it as a
semantic version. If that fails the version is unknown. The version is advisory input
for NET-76 and MUST NOT be treated as authenticated: the maker chooses the string.

**NET-29** [taker][safety] A maker's Identify message also contains addresses
(`listenAddrs`, which for a maker is the union of its listen and external addresses).
The upstream taker adds these to its address book for that peer after dropping
loopback, private, link-local and unspecified IP addresses. Our taker MUST apply the
full filter of NET-47 to them, and MUST only ever associate them with the sending peer's
own peer ID. `observedAddr` MUST be ignored.

**NET-30** [taker] Ping is standard libp2p Ping (32 random bytes, echoed) on a long-lived
stream. 5.0.4 peers ping every 15 s with a 60 s timeout. A failed or unsupported Ping
does **not** close the connection in this version, and Ping streams do not count as
activity for the idle timeout (NET-32). The taker MUST answer inbound pings or refuse the
protocol with `na`; sending pings is OPTIONAL.

## 7. Connection management

**NET-31** [maker-observed] Maker connection limits:

| Limit | Value |
| --- | --- |
| Inbound connections still in the upgrade phase | 256 |
| Established inbound connections, all peers | 512 |
| Established connections per peer ID | 4 |

Connections beyond a limit are refused. The taker MUST NOT hold more than one
connection to a maker on purpose and MUST never exceed 4.

**NET-32** [maker-observed] Idle timeout. Maker and upstream taker both close a
connection that has had no open stream other than Ping for **120 seconds**. A maker
never dials a taker: transfer proofs and wormhole updates are only delivered over a
connection the taker opened, and the maker buffers a transfer proof until the taker is
connected again (FSM). Consequences for the taker:

- the upstream quote poll every 45 s (NET-57) is what keeps maker connections alive;
- while a swap with a maker is in progress the taker MUST keep a connection to that
  maker established, or re-establish it per NET-33, independent of quote polling.

**NET-33** [taker] Redial policy of the upstream taker, which we SHOULD mirror:

- a peer is redialed when its last connection closes or a dial to it fails;
- a dial is only started when the peer is neither connected nor already being dialed;
- the delay follows NET-34 and resets when a connection is established;
- makers with a swap in progress are redialed forever. Makers known only for quotes are
  redialed forever too, unless they refused the quote protocol (NET-58). Rendezvous
  points are redialed forever;
- a user-triggered refresh resets all backoffs, redials everything that is
  disconnected, clears "unsupported" marks and requests fresh quotes and discovery.

**NET-34** [taker] Backoff parameters in 5.0.4. All use multiplier 1.5 and never give up.
"Jitter" means the delay is drawn uniformly from 0.5x to 1.5x of the current interval.

| Purpose | Initial | Cap | Jitter |
| --- | --- | --- | --- |
| Redial a maker with a swap in progress | 1 s | 30 s | no |
| Redial a maker for quotes | 1 s | 30 s | no |
| Redial a rendezvous point (taker) | 1 s | 10 s | no |
| Retry a failed quote request | 1 s | 30 s | no |
| Retry a failed discover request | 1 s | 180 s | yes |
| One-shot quote or cooperative redeem request in the swap flow | 0.5 s | 5 s between tries, give up after 60 s | yes |
| Maker: retry rendezvous registration | 1 s | 60 s | yes |
| Maker: wormhole push | 5 s | 300 s | yes |

The first delay after a failure is 1.5x the initial value for the rows without jitter.

**NET-35** [maker-observed] There is no application-level rate limiting on a 5.0.4 maker.
The component named "metered" only counts request-response events per protocol for a
Prometheus endpoint and has no wire effect. A maker's defenses are the connection
limits of NET-31, the stream cap of NET-14, the quote cache of NET-56 and Tor proof of
work (NET-7).

**NET-36** [taker] The component named "notice" is not a wire protocol. It watches the
set of protocols a remote peer is known to support (learned from Identify) and reports
when the quote protocol appears in it, which clears an earlier "does not support quotes"
mark for that peer.

## 8. Rendezvous discovery

**NET-37** [taker] Namespaces, exact strings:

| Network | Namespace |
| --- | --- |
| Bitcoin mainnet with Monero mainnet | `xmr-btc-swap-mainnet` |
| Bitcoin testnet with Monero stagenet | `xmr-btc-swap-testnet` |
| Rendezvous points registering themselves at each other | `rendezvous-point` |

**NET-38** [taker] Default rendezvous points compiled into 5.0.4 (maker defaults and taker
defaults are the same list). Each operator appears twice under one peer ID: once as
WebSocket over TLS and once as an onion service.

| # | Multiaddr |
| --- | --- |
| 1 | `/dns4/discovery.eigenwallet.org/tcp/443/wss/p2p/12D3KooWGRvf7qVQDrNR5nfYD6rKrbgeTi9x8RrbdxbmsPvxL4mw` |
| 2 | `/onion3/3xl2zfur4tpebogsrgn3l7l2illzkhwi3755jplmycmn4q77nxsrl6qd:8888/p2p/12D3KooWGRvf7qVQDrNR5nfYD6rKrbgeTi9x8RrbdxbmsPvxL4mw` |
| 3 | `/dns4/rendezvous.atomicworld.fun/tcp/443/wss/p2p/12D3KooWMc39w7bZz4RLmJKuUiK9YkbKoEHACZWcL71XNns5dPuD` |
| 4 | `/onion3/m2iuwp3fvdlqtlqqaz3egrzjl5uehmdhjgmzhznvjoudljl2xzjaomyd:8890/p2p/12D3KooWMc39w7bZz4RLmJKuUiK9YkbKoEHACZWcL71XNns5dPuD` |
| 5 | `/dns4/dht.stealthswap.ninja/tcp/443/wss/p2p/12D3KooWGjcxdpsEWspGGwkQJ9BRJQjtBQFsLk36zJxrXSBPQWov` |
| 6 | `/onion3/m6rboz5lv4wxldgybgox4pr4s6xci3h2exi5nogxaox762xji2gokuad:8891/p2p/12D3KooWGjcxdpsEWspGGwkQJ9BRJQjtBQFsLk36zJxrXSBPQWov` |
| 7 | `/dns4/discovery2.eigenwallet.org/tcp/443/wss/p2p/12D3KooWA6cnqJpVnreBVnoro8midDL9Lpzmg8oJPoAGi7YYaamE` |
| 8 | `/onion3/av2jauifny7dgpvzhsnhra3cwivf6ofaefxvwhhuh5y7hsolabehhaad:8888/p2p/12D3KooWA6cnqJpVnreBVnoro8midDL9Lpzmg8oJPoAGi7YYaamE` |

The upstream GUI ships one further entry,
`/dns4/p2p.myexchange.cash/tcp/443/wss/p2p/12D3KooWQQeUXdMkwJo8zESkKo7xek7NtVgqh1Q4RPnJCTmESX1Z`,
whose peer ID the GUI also highlights as a preferred maker. Whether that host runs a
rendezvous server is not settled by the source (section 16). The taker MUST let the
user edit the list and MUST treat every rendezvous point as untrusted (NET-43, NET-49).

**NET-39** [taker] Rendezvous is the standard libp2p rendezvous protocol on
`/rendezvous/1.0.0`. One stream carries one request message and one response message,
each a protobuf `Message` with a uvarint length prefix, at most 1 MiB each. Message
layout:

| Field no. | Name | Type |
| --- | --- | --- |
| 1 | `type` | enum: REGISTER 0, REGISTER_RESPONSE 1, UNREGISTER 2, DISCOVER 3, DISCOVER_RESPONSE 4 |
| 2 | `register` | `{ ns: string (1), signedPeerRecord: bytes (2), ttl: uint64 seconds (3) }` |
| 3 | `registerResponse` | `{ status (1), statusText: string (2), ttl: uint64 (3) }` |
| 4 | `unregister` | `{ ns: string (1), id: bytes (2) }` |
| 5 | `discover` | `{ ns: string (1), limit: uint64 (2), cookie: bytes (3) }` |
| 6 | `discoverResponse` | `{ registrations: repeated register (1), cookie: bytes (2), status (3), statusText: string (4) }` |

Status values: OK 0, E_INVALID_NAMESPACE 100, E_INVALID_SIGNED_PEER_RECORD 101,
E_INVALID_TTL 102, E_INVALID_COOKIE 103, E_NOT_AUTHORIZED 200, E_INTERNAL_ERROR 300,
E_UNAVAILABLE 400. Namespaces are at most 255 bytes.

**NET-40** [taker] The discover request MUST set `type` = DISCOVER and `discover.ns` to
the namespace of NET-37. The upstream taker sends **no `limit` and no `cookie`**, so every
response contains every current registration in the namespace. The taker is a pure
client: it never registers and never answers rendezvous requests.

**NET-41** [taker] Discovery cadence of the upstream taker:

- on startup, one discover request to each rendezvous point as soon as a connection to
  it exists;
- after every successful response, including an empty one, the next request to that
  rendezvous point is scheduled 60 s later;
- after a failed request (error status, timeout after 10 s, stream failure) the retry
  follows the "discover" row of NET-34;
- requests are only sent while connected; the connection itself is maintained by NET-33.

**NET-42** [taker] Each registration in a response has `ns`, `ttl` (required in
responses) and `signedPeerRecord`, a protobuf "signed envelope":

| Envelope field no. | Name | Content |
| --- | --- | --- |
| 1 | `public_key` | the registrant's public key, protobuf encoded (NET-20) |
| 2 | `payload_type` | the 28 ASCII bytes `/libp2p/routing-state-record` |
| 3 | `payload` | protobuf peer record: `peer_id` bytes (1), `seq` uint64 (2), repeated `addresses` (3), each `{ multiaddr: bytes (1) }` in binary multiaddr form |
| 5 | `signature` | signature by `public_key` over the buffer below |

Signed buffer: `uvarint(20) || "libp2p-routing-state" || uvarint(28) ||
"/libp2p/routing-state-record" || uvarint(len(payload)) || payload`.

This is the layout produced by rust-libp2p *(dependency)*. It is **not** the layout in
the current libp2p specification, which uses the domain string `libp2p-peer-record` and
the two byte payload type `03 01`. A library that only accepts the specification layout
will reject every registration made by a 5.0.4 maker. The taker MUST accept the
rust-libp2p layout above. `seq` is the registrant's Unix time in seconds when it built
the record.

**NET-43** [taker][safety] For every registration the taker MUST:

1. verify the envelope signature against `public_key` over the buffer of NET-42;
2. check that `payload_type` matches;
3. check that the record's `peer_id` equals the peer ID derived from `public_key`;
4. discard the registration if any check fails, without affecting the others.

A valid signature proves only that the holder of that key asked for those addresses to
be listed. It does not prove the addresses are reachable, belong to the registrant, or
that the registrant is a functioning maker. Anyone can register.

**NET-44** [taker] TTL and cookie handling. The upstream taker ignores the response
cookie and, in its own logic, the registration `ttl`: a (peer ID, address) pair, once
seen, is remembered for the rest of the session and is announced to the rest of the
taker exactly once. Our taker SHOULD instead expire a discovered address when it has
not been listed by any rendezvous point for the registration's `ttl`, clamped to the
range 2 h to 72 h, and MAY use cookies to fetch deltas. A cookie is only valid for the
namespace it was issued for.

**NET-45** [maker-observed] Maker registration behavior, which determines what the taker
sees:

- a maker registers its *external* addresses: the ones its operator configured plus its
  own onion address. Several addresses per maker are normal (onion, clearnet, wss);
- it requests no explicit TTL, which the rendezvous point treats as 7200 s; it
  re-registers after half the granted TTL and after reconnecting to the rendezvous point;
- stock rendezvous points accept TTLs from 7200 s to 259200 s and refuse a registration
  whose record peer ID differs from the connection's peer ID;
- a maker with no rendezvous point configured, or with no external address, is not
  discoverable and can only be reached through an address obtained out of band.

**NET-46** [taker] Several addresses for one peer. The upstream taker keeps the union of
every address learned for a peer ID from any source (all rendezvous points, Identify,
the wormhole store, local storage, manual entry) and, when it needs a connection, dials
up to 8 of them concurrently; the first that completes the upgrade wins and the rest
are abandoned. It records the address of the last successful outbound connection per
peer for display and for persistence. Our taker:

- MUST treat all addresses of a peer ID as alternatives for one logical peer and MUST
  keep at most one established connection per peer (NET-31);
- SHOULD prefer onion addresses when Tor is on, and SHOULD stagger attempts instead of
  dialing every address at once;
- MUST deduplicate addresses, and MUST apply NET-47 before storing or dialing one.

**NET-47** [taker][safety] Address filter. This is stricter than upstream, which filters
only Identify-sourced addresses and only by IP range. Before an address from any
untrusted source (rendezvous, Identify, wormhole) is stored or dialed, the taker MUST
reject it unless all of the following hold:

- it is one of the forms in NET-3;
- any IP literal in it is globally routable: not loopback, private, link-local,
  unique-local, unspecified, multicast or broadcast;
- a WebSocket component carries no explicit path (only the default `/`);
- a `/p2p/` component, if present, names the peer the address is filed under (for relay
  addresses: the destination component);
- it is at most 512 bytes in binary form.

DNS names that resolve to non-routable addresses SHOULD be rejected at connect time when
the taker resolves names itself. Addresses typed in by the user are exempt from the IP
range rule.

**NET-48** [taker] Persistence. The upstream taker stores the peer ID and the dialed
address of every maker it starts a swap with, loads all stored (peer, address) pairs at
startup, and treats them like discovered makers (dialed at Low priority, polled for
quotes). A stored maker therefore keeps being contacted even after it disappears from
all rendezvous points. Our taker MUST persist the maker's peer ID and at least one
working address with each swap (FSM needs them for resume), and SHOULD stop polling a
stored maker that has no unfinished swap and has been unreachable for a long time.

**NET-49** [taker][safety] Bounds. The upstream taker places no limit on the number of
registrations, peers or addresses it accepts, and connects to and polls every one of
them. Our taker MUST bound: registrations processed per response, addresses kept per
peer (SHOULD be 8 or fewer), distinct peers tracked per rendezvous point and overall,
and concurrent connections. When a bound is hit, peers with an unfinished swap MUST
never be evicted.

## 9. Quotes

**NET-50** [taker] There is exactly one quote protocol in 5.0.4:
`/comit/xmr/btc/bid-quote/2.0.0`, request-response, JSON, with the stream discipline of
NET-24. There is no batched, streaming or subscription quote protocol on the wire. The
names "quotes" and "cached quotes" in the upstream code are taker-local schedulers and
caches around this one protocol (NET-57).

**NET-51** [taker] The request body MUST be the four bytes `6E 75 6C 6C`, the JSON value
`null`. An empty body is not valid JSON and makes the maker drop the request without a
response. The request carries no amount, no asset and no taker information: every taker
receives the same quote.

**NET-52** [maker-observed] The response body is one JSON object. A 5.0.4 maker emits the
members in this order; a taker MUST accept any order and MUST ignore unknown members.

| Member | JSON type | Required | Unit and meaning |
| --- | --- | --- | --- |
| `price` | integer | yes | satoshis the taker pays per 1 XMR (per 10^12 piconero); the maker's ask including its spread |
| `min_quantity` | integer | yes | smallest BTC amount, in satoshis, the maker will accept for one swap |
| `max_quantity` | integer | yes | largest BTC amount, in satoshis, the maker will accept for one swap right now |
| `refund_policy` | object | yes | NET-53. A response without it MUST be rejected as invalid |
| `reserve_proof` | object | no | NET-54. The member is omitted, not null, when absent |

Integers are unsigned 64 bit on the maker. A taker written in a language with 53 bit
JSON numbers MUST parse them without precision loss or reject values above
2,100,000,000,000,000.

**NET-53** [maker-observed] `refund_policy` is an object with a `type` member and, for one
variant, a `content` member:

| `type` | `content` | Meaning |
| --- | --- | --- |
| `"FullRefund"` | absent | on refund the taker gets everything back; deposit ratio 0 |
| `"PartialRefund"` | `{ "anti_spam_deposit_ratio": <number> }` | that fraction of the swap amount goes to an anti-spam deposit output which the maker may withhold on refund (SET, BTC) |

- `anti_spam_deposit_ratio` is emitted as a JSON **number** produced from a binary
  double (expected forms: `0.0`, `0.05`, `1e-6`). The taker MUST accept integer, fraction and
  exponent forms, SHOULD also accept the same value as a JSON string, and MUST convert
  the textual token to an exact decimal instead of keeping a binary float.
- A 5.0.4 maker with default settings has ratio 0 and sends
  `{"type":"PartialRefund","content":{"anti_spam_deposit_ratio":0.0}}`. In 5.0.4 the
  `FullRefund` variant is produced only inside the all-zero error quote of NET-55, never
  for a normally configured maker. The taker MUST therefore decide "full refund" from
  the **ratio being zero**, not from the variant name.
- The maker's own configuration check limits the ratio to the range 0 to 0.2 inclusive.

**NET-54** [maker-observed] `reserve_proof` members, in emission order:

| Member | JSON type | Content |
| --- | --- | --- |
| `address` | string | the maker wallet's primary Monero address in standard base58 text |
| `proof` | string | a Monero wallet reserve proof string as produced by the reference wallet for "prove the whole balance" (XMR) |
| `message` | string | the message bound into the proof: the **maker's own peer ID** in base58 text (NET-20), with no prefix, suffix or newline |

The proof is made over the maker's wallet at quote computation time. It is not bound to
the taker, to an amount, to the quote's price, or to a point in time. If the maker
fails to produce a proof within 10 s the member is simply omitted and the quote is
still served.

**NET-55** [maker-observed] Quote semantics on the maker:

- `price` is the latest market rate plus the maker's spread;
- `max_quantity` = min(configured maximum, BTC value at `price` of the maker's unlocked
  XMR balance after subtracting XMR reserved for swaps in progress, the developer tip
  share and a conservative fee allowance);
- `min_quantity` = max(configured minimum, the smallest amount whose refund path can
  pay its own Bitcoin fees at the current fee rate with the maker's deposit ratio);
- if the smallest acceptable amount exceeds `max_quantity`, the maker sends the real
  `price` with `min_quantity` = `max_quantity` = 0;
- if the maker cannot compute a quote at all (rate feed stale, wallets unreachable or
  not synchronized) it sends the **zero quote**: `price` 0, `min_quantity` 0,
  `max_quantity` 0, `refund_policy` `{"type":"FullRefund"}`, no `reserve_proof`.

The taker MUST treat any quote with `max_quantity` = 0 or `price` = 0 as "maker has no
offer" and MUST NOT start a swap from it.

**NET-56** [maker-observed] Quote production:

- the maker caches the computed quote, including failures, for 120 s; a request during
  that window is answered immediately from the cache;
- on a cache miss the maker computes once and answers all waiting requests together.
  The computation can take tens of seconds;
- the maker keeps at most one waiting request per peer ID: a second request from the
  same peer while the first is waiting replaces it, and the first stream is closed
  without a response;
- the request timeout is 60 s on both sides.

**NET-57** [taker] Quote polling in the upstream taker:

- every peer for which any address is learned becomes a quote candidate and is dialed;
- a request is sent 1 s after a connection to a candidate is established, then 45 s
  after each successful response; failures follow NET-34;
- at most one background request per peer is scheduled at a time;
- the latest quote per peer is cached and **expires 180 s after it was received** unless
  replaced. An expired quote MUST NOT be offered to the user or used to start a swap;
- each cached quote is presented with the peer ID, the address of the last successful
  outbound connection to that peer, and the version of NET-28 if known.

Our taker SHOULD use the same 45 s and 180 s values, MUST have at most one quote request
in flight per maker (NET-56), and MUST treat a response stream closed without data as a
retryable failure.

**NET-58** [taker] If the maker answers `na` for the quote protocol, the upstream taker
marks the peer "does not support quotes", stops polling and redialing it for quotes,
and clears the mark on a user refresh or when Identify later lists the protocol. This
is how rendezvous points (which get polled like any other known peer) drop out of the
quote loop.

**NET-59** [taker] Immediately before swap setup the taker MAY request a fresh quote
with the same protocol (the upstream swap flow has this helper: retries per NET-34, 60 s
total). The values the user approved, not the newest ones, are what SET compares the
maker's setup offer against.

**NET-60** [taker][safety] Before a quote is shown or used the taker MUST check:

1. it came over a connection authenticated as the maker's peer ID (NET-22);
2. the body is at most the limit of NET-79 and parses per NET-52 and NET-53;
3. `price` > 0, `max_quantity` > 0 and `min_quantity` <= `max_quantity`, else "no offer";
4. the deposit ratio is within 0 to 0.2 inclusive; a larger ratio MUST be rejected even
   though only the maker's own configuration enforces that bound upstream;
5. `price` is plausible against an independent market reference when one is available;
   the taker SHOULD warn or refuse on large deviations;
6. the quote is younger than 180 s at the moment the user commits to it.

The swap amount is chosen by the taker within `min_quantity` to `max_quantity`; the XMR
the taker should expect for `b` satoshis is `floor(b * 10^12 / price)` piconero. How
the maker's setup offer is checked against these numbers and against the deposit ratio
is specified in SET.

**NET-61** [taker][safety] Reserve proof verification. The upstream 5.0.4 taker **does
not verify the reserve proof at all**; the field is carried and displayed only. If our
taker shows or uses the proof it MUST verify it as follows, and MUST otherwise present
the maker's liquidity as unverified:

1. `message` MUST equal the base58 text of the peer ID the connection was authenticated
   as. The taker MUST use its own rendering of that peer ID as the verification message
   and MUST NOT trust the `message` member;
2. `address` MUST parse as a standard primary address of the expected Monero network.
   The reference check refuses subaddresses; the upstream parser does not check the
   network at all, so this check is ours to make (details: XMR);
3. run the reference wallet's reserve proof check with (`address`, message from step 1,
   `proof`) against a synchronized Monero node. The check yields validity, a total
   amount and a spent amount (algorithm and string format: XMR);
4. the proof counts only if valid; proven funds = total minus spent;
5. the taker SHOULD compare proven funds with `floor(max_quantity * 10^12 / price)` and
   flag a quote whose `max_quantity` exceeds what is proven;
6. proofs can be large (they grow with the number of wallet outputs); the taker MAY skip
   verification above a size it chooses and then MUST show "unverified".

**NET-62** [taker][safety] Even a valid reserve proof MUST be presented as weak evidence:
it shows that the key behind `address` could spend that much at some past moment. It
does not show the funds are still unspent beyond the node's view, unlocked, reserved
for this taker, or that the proving wallet is the wallet the maker's daemon swaps from.
It is replayable until the outputs move. The check also tells the Monero node used
which outputs the taker is interested in. The taker's protection against a maker
without funds is the swap protocol itself (BTC, FSM), not this field.

**NET-63** [maker-observed] A quote is not an offer the maker is bound to. The rate and
amounts are recomputed during setup, and the quote is not signed beyond the transport
session. Binding the user's approval to what setup delivers is SET's job.

## 10. Wormholes

**NET-64** [maker-observed] A wormhole is a dedicated Tor onion service that a maker runs
for one specific taker peer ID, so that this taker can still reach the maker when the
maker's public onion service is being flooded. It is an *additional address* for the
same maker peer ID, nothing more: the same Noise identity, the same protocols.

**NET-65** [taker] Protocol `/comit/xmr/btc/wormhole/1.0.0`: request-response, CBOR,
stream discipline of NET-24, request timeout 60 s. **The maker is the requester**; the
taker serves it on a connection the taker opened.

Request: a CBOR map of definite length 2 with text keys, emitted in this order:

| Key | CBOR type | Content |
| --- | --- | --- |
| `address` | byte string | a multiaddr in **binary** form (not text). For a wormhole this is the 39 byte onion3 encoding of NET-6 with port 9939 |
| `active` | boolean | whether the maker is currently running the onion service for this taker |

Expected encoding of a typical request: `A2 67 "address" 58 27 <39 bytes> 66 "active"
F5` (or `F4`). The taker MUST accept the keys in either order and MUST ignore unknown
keys.

Response: the single byte `80` (a CBOR array of length 0, which is how the maker's codec
represents "no data"). The maker's decoder requires the first byte to be `80`; the
taker MUST send exactly that one byte.

**NET-66** [maker-observed] When a maker sends it:

- to **every** peer, a few seconds after each connection is established (first attempt
  after roughly 2.5 s to 7.5 s), if what it would send differs from what it last
  delivered to that peer. At that point `active` is normally false: the address is
  computed deterministically from the maker's identity and the taker's peer ID, but no
  service is running behind it;
- again when the state changes. The maker starts the service, and `active` becomes
  true, once the taker has a swap with that maker in which the Bitcoin lock has been
  seen or passed and whose last state change is at most 168 h old (operator setting;
  the maker re-evaluates every 60 s);
- as a heartbeat every 300 s after each acknowledged delivery, while connected;
- on failure it retries with the "wormhole push" backoff of NET-34. If the taker answers
  `na` the maker stops until the state changes or the taker reconnects.

Wormholes can be disabled by the maker's operator, and a maker without Tor has none.
The maker enforces that a connection arriving on a wormhole onion address is
authenticated as exactly the taker peer ID that wormhole belongs to; any other peer is
disconnected.

**NET-67** [taker] Support is OPTIONAL. A taker without Tor SHOULD refuse the protocol
with `na`. A taker that implements it MUST, for each request: validate it (NET-69),
store `(maker peer ID -> address, active)` replacing any previous entry for that peer,
persist it, and answer `80`. The upstream taker answers `80` for every decodable request
and persists with retries (1 s rising to 300 s) without blocking the response.

**NET-68** [taker] Use. On every later dial of that maker peer ID the stored wormhole
address is added to the candidate addresses (NET-46). The upstream taker does this
whether or not `active` is true and never removes an entry. Our taker SHOULD dial a
wormhole address only when its last stored `active` flag is true, or when a swap with
that maker is in progress and all other addresses have failed.

**NET-69** [taker][safety] Validation, stricter than upstream (which stores any multiaddr
from any connected peer without inspection):

- the request MUST arrive on a connection authenticated as peer P, and the entry is
  filed under P only. A peer can never set another peer's wormhole;
- `address` MUST be exactly one onion3 component, optionally followed by `/p2p/P`. Its
  port SHOULD be 9939. Anything else (IP, DNS, WebSocket, relay, several components)
  MUST be rejected and MUST NOT be stored or dialed;
- the taker SHOULD accept wormholes only from peers it has, or has had, a swap with,
  and MAY accept and ignore them from everyone else;
- a connection made through a wormhole address is subject to NET-22 like any other.

**NET-70** [taker] Freshness. The wire carries no expiry. The maker keeps a wormhole
alive only while the qualifying swap's last state change is within its freshness window
(default 168 h) and announces `active` = false afterwards, but only to a taker that is
connected. Our taker SHOULD stop using a stored wormhole when no unfinished swap with
that maker remains, and SHOULD delete it 168 h after the last request that confirmed it.

**NET-71** [taker] The wormhole address for a given (maker, taker peer ID) pair is stable
across maker restarts, and it is tied to the taker's peer ID. A taker that changes its
peer ID loses access to wormholes issued to the old one (see NET-21).

## 11. Circuit relay

**NET-72** [maker-observed] Since 4.15 the upstream taker contains a circuit relay v2
**client**, used only to dial out: it can reach a peer whose address has the form
`<relay address>/p2p/<relay peer ID>/p2p-circuit/p2p/<maker peer ID>`. In 5.0.4:

- there is no list of default relays, and no relay discovery;
- the 5.0.4 maker daemon has no relay client and cannot reserve a slot on a relay, and
  rendezvous points are not relays. A stock 5.0.4 maker is therefore never reachable
  through a relay;
- the taker never reserves a relay slot and never accepts relayed inbound connections.

Relay support is OPTIONAL and nothing in 5.0.4 requires it. A relay address can only
reach the taker through a registration, Identify, or manual entry.

**NET-73** [taker] If implemented, the procedure is standard circuit relay v2
*(dependency)*: connect to the relay as to any peer; open `/libp2p/circuit/relay/0.2.0/hop`
and send a CONNECT message naming the destination peer; on status OK (100) the stream
becomes the transport to the destination; run the upgrade of section 3 inside it (Noise
to the destination's peer ID, then Yamux). On relayed connections the upstream taker
uses stock Yamux settings, not the 5 stream cap. Relay messages are uvarint-prefixed
protobuf of at most 4096 bytes.

**NET-74** [taker][safety] A relay sees the taker's network address, both peer IDs and
the traffic volume and timing of the swap, and may impose duration and byte limits that
cut a swap off (stock relay limits are 2 minutes and 128 KiB per circuit). The taker
SHOULD NOT dial relay addresses that it did not get from the user, and MUST NOT prefer a
relay address over a direct or onion address of the same peer.

## 12. Version and capability gating

**NET-75** [maker-observed] There is no version handshake in the network layer. Three
things gate compatibility in practice:

1. **Protocol IDs.** A peer that does not speak an ID answers `na`. The swap setup ID
   carries the breaking-change version (`.../swap_setup/5.0.0` in 5.0.4), so a 4.x peer
   and a 5.x peer fail at the first setup stream, not earlier (SET).
2. **Message schemas.** A quote without `refund_policy` (makers before 4.0) fails to
   parse on the taker and shows up as a failed quote, not as an offer.
3. **Nothing else.** Identify `protocolVersion` is the constant `/comit/xmr/btc/1.0.0`
   on both sides and is never checked.

**NET-76** [taker] The upstream GUI adds an advisory layer on the maker version of
NET-28, using semantic-version precedence including prerelease ordering:

| Maker version | Upstream GUI treatment |
| --- | --- |
| unknown | sorted after makers with a known version; no warning |
| lower than `5.0.0-0` (hard floor) | labeled incompatible ("will not work"), sorted behind compatible makers, and covered by an overlay that blocks selection |
| at least the GUI's own version | labeled "latest version" |

The GUI also defines a soft floor of `4.13.0` ("outdated, may cause issues"). Because
the hard floor is higher, the soft label can no longer appear on its own in 5.0.4.

Our taker SHOULD hide or disable makers below `5.0.0-0`, MUST NOT rely on the version
string for any safety decision, and MUST still handle setup failing against a maker
that claims a compatible version.

**NET-77** [taker] Outcomes on mismatch, as seen by the taker:

| Situation | Observable result |
| --- | --- |
| Peer has no quote protocol | `na` on the quote stream; NET-58 |
| Peer's quote schema is older | JSON parse failure; retried with backoff forever |
| Peer has a different swap setup version | `na` on the setup stream; setup fails (SET) |
| Peer does not support Identify or Ping | no effect on quotes or swaps |
| Taker does not support wormhole | maker stops pushing; no other effect |

**NET-78** [taker][safety] Mainnet and testnet are separated only by the rendezvous
namespace and by what setup later verifies. The quote carries no network identifier. A
maker's `agentVersion` names its namespace but is not authenticated. The taker MUST NOT
mix peers discovered under different namespaces in one list, SHOULD drop a peer whose
`agentVersion` names another namespace, and MUST rely on SET, BTC and XMR checks for the
actual network binding.

## 13. Resource limits to mirror

**NET-79** [taker] Limits on inbound data. "5.0.4" is what the upstream taker enforces;
"ours" is what we MUST enforce at most (lower is fine where noted).

| Item | 5.0.4 | Ours |
| --- | --- | --- |
| multistream-select message | 16383 bytes | same |
| Noise frame | 65535 bytes | same |
| Yamux streams per connection, both directions | 5 on direct connections | 5 |
| Yamux per-stream receive window / buffer | 256 KiB / 1 MiB | same or lower |
| Identify message | 4096 bytes | same |
| Rendezvous message | 1 MiB | 1 MiB; plus the bounds of NET-49 |
| Quote response body | 10 MiB | 10 MiB hard cap; SHOULD be configurable lower; note NET-61 item 6 |
| Wormhole request body | 1 MiB | 4 KiB |
| Any CBOR/JSON request the taker serves | 1 MiB | per protocol (FSM) |
| WebSocket frame or message | 256 MiB | 1 MiB |
| Relay message | 4096 bytes | same |
| Quote and wormhole request timeout | 60 s | same |
| Rendezvous request timeout | 10 s | 10 s; MAY be longer over Tor |
| Stream negotiation timeout | 10 s | same |
| Connection upgrade timeout | 10 s | 10 s for clearnet; longer for onion dials per NET-16 |
| Idle connection timeout | 120 s | same |
| Cached quote lifetime | 180 s | same |

**NET-80** [taker][safety] Inbound requests. The only protocols a taker serves are
Identify, Ping, wormhole and the transfer proof (FSM). For each inbound request the
taker MUST know which peer ID the connection is authenticated as and MUST apply the
per-protocol authorization (NET-69 for wormholes; FSM for transfer proofs). A malformed,
oversized or unauthorized request MUST fail only that stream. No input from a peer may
terminate the taker's network loop or affect other peers' sessions.

## 14. Privacy requirements

**NET-81** [taker][safety] What the upstream design reveals, and what we require:

| Exposure in upstream 5.0.4 | Requirement for our taker |
| --- | --- |
| One permanent peer ID per wallet, shown to every rendezvous point and every maker, on every session | NET-21: identity independent of the wallet; rotation where the swap protocol allows |
| With Tor off, the taker's IP is shown to all rendezvous points and to every discovered maker, automatically, before the user picks one | Tor SHOULD be the default. With Tor off the taker SHOULD connect only to rendezvous points for discovery and SHOULD fetch quotes only from makers the user asks about, or MUST disclose the exposure clearly |
| Discovery every 60 s and quotes every 45 s give each operator a presence log for the peer ID | SHOULD poll only while the swap UI is open or a swap is in progress |
| `agentVersion` announces software, version and network | NET-27 |
| Clearnet rendezvous endpoints and many maker wss endpoints sit behind third-party TLS terminators that see connection metadata | SHOULD prefer the onion address of a rendezvous point or maker when Tor is on |
| Verifying a reserve proof queries a Monero node about the maker's outputs | use the user's own node or the same node policy as the wallet (XMR) |
| The embedded Tor client's guard state is discarded at every start | MUST NOT be copied; keep guard state across restarts |

## 15. Required and optional, in one table

| Capability | To interoperate with a 5.0.4 maker | How support is signaled |
| --- | --- | --- |
| At least one base transport the maker advertises (TCP, wss, or Tor onion) | REQUIRED | address form |
| multistream-select 1.0.0, Noise XX, Yamux with the 5 stream discipline | REQUIRED | negotiation |
| Ed25519 identity, peer ID verification | REQUIRED | Noise payload |
| Quote protocol as requester | REQUIRED | negotiation |
| Accepting inbound streams on the taker's outbound connection | REQUIRED (transfer proof, FSM) | negotiation |
| Rendezvous discovery client | OPTIONAL if maker addresses are supplied another way | negotiation |
| Identify responder and requester | OPTIONAL; needed only for NET-28 and NET-58 recovery | `na` if absent |
| Ping | OPTIONAL | `na` if absent |
| Wormhole responder | OPTIONAL; useful only with Tor | `na` if absent; Identify `protocols` |
| Reserve proof verification | OPTIONAL; not done upstream | none |
| Circuit relay client | OPTIONAL; unused by stock makers | address form |
| WebSocket transport | OPTIONAL per maker; needed for the default rendezvous points when Tor is off | address form |
| Tor onion transport | OPTIONAL per maker; many makers are onion-only | address form |

## 16. Unknowns and vectors to capture

Each item is a question the eigenwallet source does not settle on its own, with the
vector a regtest or controlled live run should record. Items 1 to 9 can change bytes on
the wire.

1. **Quote request bytes.** Is the request exactly `null` with no whitespace, and does
   the maker accept leading or trailing whitespace? *Vector:* raw bytes of one quote
   stream in both directions, including the multistream-select exchange, from an
   upstream taker against a 5.0.4 maker.
2. **Number formatting in quotes.** How does a maker print `anti_spam_deposit_ratio`
   for 0, 0.05, 0.2 and 0.000001 (`0.0`, `0.05`, `0.2`, `1e-6`?), and does the upstream
   taker parse a ratio given as a string? *Vector:* response bodies from makers
   configured with each value.
3. **Refund policy variants in the field.** Confirm that a default maker sends
   `PartialRefund` with ratio 0 and that `FullRefund` appears only in the zero quote.
   *Vector:* quote bodies from a default maker in normal state and with its price feed
   cut off.
4. **Wormhole CBOR.** Confirm the request bytes of NET-65 (map header, key order, byte
   string for the address, boolean encoding) and that `80` is the only accepted
   response. *Vector:* raw bytes of a wormhole stream before and after the Bitcoin lock
   of a regtest swap, plus the maker's reaction to `F6` and to an empty response.
5. **Yamux cap in practice.** Which streams does a 5.0.4 maker open by itself in the
   first 10 s of a connection and during a swap, and what exactly does the taker
   receive when a sixth stream is opened (GoAway code, or reset)? *Vector:* Yamux frame
   trace of connection start and of a complete swap, plus a deliberate sixth stream.
6. **Upgrade deadline.** Is the maker-side deadline 10 s (outer) as read from the
   dependency, or 15 s? *Vector:* stall the Noise handshake and record when the maker
   closes.
7. **Signed peer record layout.** Confirm the domain string and payload type of NET-42
   against a real DISCOVER_RESPONSE, and check whether any default rendezvous point or
   any registered peer produces the specification layout instead. *Vector:* raw
   DISCOVER_RESPONSE from each default rendezvous point and a signature check under
   both layouts.
8. **Reserve proof.** Exact string format, which outputs "whole balance" covers (all
   accounts? locked outputs?), and whether a proof from a live quote verifies with the
   reference wallet using the maker's base58 peer ID as message. Owned by XMR.
   *Vector:* one `reserve_proof` object with the maker's peer ID, and the output of the
   reference wallet's check for it; also the largest proof size seen in the field.
9. **WebSocket endpoints.** Request path, required Host header, maximum message size,
   and idle or ping behavior of the TLS terminators in front of the default rendezvous
   points and of tunnel-fronted makers. *Vector:* a wss session to each default
   rendezvous point held idle for 5 minutes, then one discover.
10. **Idle timing.** Does the maker close exactly 120 s after the last non-Ping stream,
    and do its own Identify refreshes (every 300 s) postpone that? *Vector:* timestamps
    of an otherwise silent connection.
11. **Per-peer connection limit.** With 4 connections from one peer ID established,
    is a fifth refused before or after Noise, and are existing ones affected?
    *Vector:* five parallel connections from one identity.
12. **Onion proof of work.** Do makers' onion services demand non-zero effort under
    normal load, and can a Tor client without proof-of-work support connect then?
    *Vector:* connection attempts with and without client-side proof of work.
13. **Agent string sensitivity.** No code path was found in which a maker treats a peer
    differently by `agentVersion` or by missing Identify. *Vector:* quotes and one
    regtest swap from a client with a custom agent string and with Identify disabled.
14. **Identity rotation.** Does anything outside the per-swap peer binding (FSM) break
    when the taker uses different peer IDs for discovery, quotes and each swap?
    *Vector:* regtest swap with a per-swap identity, including a wormhole push and a
    reconnect in the middle.
15. **Relays.** The tree names no relay and stock makers cannot use one. Do any live
    registrations contain `/p2p-circuit` addresses, and who operates those relays?
    *Vector:* address census over all default rendezvous points.
16. **The ninth GUI entry.** Does `p2p.myexchange.cash` answer `/rendezvous/1.0.0`, or
    is it a maker listed so that it is always contacted? *Vector:* multistream-select
    probe for the rendezvous and quote protocols.
17. **Registration volume.** How many registrations and how many addresses per peer do
    the default rendezvous points return today? Needed to set the bounds of NET-49.
    *Vector:* the census of item 15.
18. **Wormhole cadence.** Confirm the 300 s heartbeat, the 60 s activation poll and the
    `active` transition back to false after the freshness window. *Vector:* timestamps
    of wormhole requests across a regtest swap with a shortened freshness setting.
