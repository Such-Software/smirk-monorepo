# Captured stream vectors for eigenswap-net

> Status: test data · Updated 2026-11-16 · Applies to: `crates/eigenswap-net` tests

`streams.json` is data captured from a run of the reference maker and taker
(eigenwallet core 5.0.4) against each other on an isolated regtest network.
It contains bytes only and no source code. It is a small subset of the
capture that `crates/eigenswap-core/tests/vectors` also draws from:

- the multistream-select bytes both sides sent when negotiating `/noise` and
  `/yamux/1.0.0` on the connection, and the lengths (not the bodies) of the
  first six Noise frames: the three handshake messages and the encrypted
  Yamux negotiation;
- for one stream of each protocol: the multistream-select bytes of the opener
  and the responder, and for the request-response protocols the complete
  bodies, named by sender (`taker_hex`, `maker_hex`);
- the order in which the streams of the happy path connection were opened,
  and by whom;
- how many encrypted signature requests the maker left unanswered in the
  punish scenario.

The setup frames are not repeated here: the replay test reads them from
`../../../eigenswap-core/tests/vectors/happy_path`.

Bytes inside Noise cannot be replayed (the handshake is keyed per connection),
so below the stream level the tests compare only what is visible on the raw
byte stream: the negotiation of `/noise` byte for byte, and the frame lengths
of the handshake and of the Yamux negotiation.

Field names are labels chosen by the capture tooling, not a specification.
Every key and address in the file belongs to a throwaway regtest setup.

## Documentation checklist

- [x] Each changed behavior has one owner and an implementation reference.
- [ ] Build, verification and failure paths are documented.
- [x] Implemented, planned and deployed status remain distinct.
- [x] Generated references come from their source definitions.
- [x] Private evidence and all credential values are absent.
