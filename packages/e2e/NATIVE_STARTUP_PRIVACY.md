# Native startup privacy qualification

> Status: experimental, manual lane · Updated 2026-10-19 · Applies to: macOS desktop qualification

This lane observes an isolated desktop candidate through PKTAP on all interfaces,
including loopback and tunnels. It never loads a real wallet, authenticates,
registers a scan or sends funds. It remains off unless invoked explicitly.

## Candidate admission

A private case manifest binds the app bundle digest, declared source commit,
build configuration, native canary and Accessibility helper. Build the candidate
with a unique `cash.smirk.privacy.<suffix>` bundle identifier and matching
`smpv-<suffix>` executable. The suffix is eight hexadecimal characters. The
canary uses a separate `smpc-<suffix>` name. Production executable names refuse.
Retain the build commands and configuration beside the manifest; a digest alone
does not prove source provenance, signing or release status.

The app uses a fresh home with `HOME`, `CFFIXED_USER_HOME` and `TMPDIR` set only
for its child process. Admission requires a fresh app store and observed WebKit
data under that home. The app bundle, helpers and configuration must remain
unchanged. Runtime product code and network settings are not modified.

## Modes

Run `scripts/native-startup-privacy.mjs` with `--manifest` and `--ax` paths:

| Mode | Effect |
| --- | --- |
| `--plan` | Validate identities, files and Accessibility; print the exact capture command. |
| `--observe-ui` | Exercise native loopback controls and public desktop flows without capture. Packet coverage remains unknown. |
| `--run` | Require administrator access for the fixed tcpdump child, then collect the complete observation. |

The driver refuses to run as root. A fixed system-Perl watchdog and tcpdump
are the only elevated child processes. The watchdog enforces a monotonic
180-second limit and kills an unresponsive child after a two-second grace.
Authorize that operation locally in the launching terminal after reviewing the
plan. The tool changes no firewall, resolver, permission setting or service.
Administrator passwords never enter test inputs, arguments or evidence.

## Required witnesses

Native HTTP, IPv6 TCP, IPv4/IPv6 UDP and native and WebKit reserved-domain DNS queries
must produce attributable packet observations. The actual desktop's explicit
Check action must produce one credentialless capabilities GET to a loopback
server and matching WebKit packets. An absent witness refuses qualification.
Resolver traffic without the required process attribution remains unknown.

Cold startup, community-list display, community prefill, URL editing, saving the
checked selection, restarting with that selection and restarting with a locked
synthetic keystore must remain silent. The URL field is verified before Check.
The synthetic keystore is deliberately undecryptable; no recovery phrase exists.

Capture starts before the canaries or app. Its metadata filter admits only the
exact test process names and effective owners. Every matching packet counts;
unknown headers, capture loss, incomplete termination and unexpected traffic
refuse. Native controls use loopback. The DNS control uses a fresh random name
under `example.com`; it carries no wallet information.

## Evidence and limits

Each invocation writes a new owner-only observation directory. Evidence contains
artifact identity, phase witnesses, packet counters, loss counters and local
request counts. Packet payloads, DNS query text, request headers, bodies, raw
captures, screenshots and video are not retained. `--observe-ui` cannot produce
a packet qualification verdict. Failures remain retained observations.

A pass applies to the named candidate, machine and observation windows. It does
not establish a privacy score, perpetual silence or equivalence to a separately
signed release. Browser-owned or operating-system traffic outside the process
attribution is not silently treated as app evidence.

## Validation

`npm run test:native-startup-privacy-guards -w @smirk/e2e` runs the fundless,
platform-independent admission and evidence guards. Actual native collection
requires macOS, the built private case and local administrator authorization.

- [ ] Candidate, configuration and helpers match their reviewed digests.
- [ ] Fresh app and WebKit stores are observed outside owner wallet paths.
- [ ] All native, DNS and WebKit positive controls are witnessed.
- [ ] Every required startup window is silent and capture loss is zero.
- [ ] Failures, unsigned candidate limits and release status are recorded separately.
