# Smirk documentation

> Status: stable · Updated 2026-10-17 · Applies to: Smirk v0.3 client source

## Build and release

- [Build clients and collect source-bound candidates](BUILD.md)
- [Run unit, interoperability and release integration checks](TESTING.md)
- [BasicSwap browser suite and native-swap release qualification](../packages/e2e/README.md#basicswap-native-swaps-v032-qualification)
- [Package and submit the extension](../packages/extension/RELEASE.md)
- [Desktop release requirements](../packages/desktop/RELEASE.md)
- [Store copy and disclosures](../packages/extension/store/LISTING.md)

## Use and integrate

- [Send, receive and recover chain transactions](SEND_FLOW.md)
- [Integrate a dapp](DAPP_INTEGRATION.md) and [API package reference](../packages/dapp-api/README.md)
- [Interaction and copy principles](UI_DESIGN.md)
- [Proposed P2P swap interaction and recovery](P2P_SWAPS.md)
- [Proposed eigenwallet XMR/BTC interoperability](EIGENSWAP.md), its [taker specification](eigenswap/spec/README.md), and [outbound streams to counterparties](TRANSPORTS.md)
- [Native swap settlement milestones and qualification](SWAP_SETTLEMENT.md)
- [Accessibility requirements](ACCESSIBILITY.md)
- [Privacy and light-wallet data boundaries](../PRIVACY.md)

## Understand and extend

- [Architecture and unlocked-session lifetime](ARCHITECTURE.md)
- [Developer and repository guide](../MONOREPO.md)
- [Asset registry and per-family adapters](MULTI_ASSET_ARCHITECTURE.md)
- [Embedded browser boundaries](EMBEDDED_BROWSER.md)
- [Monero and Wownero](monero-wownero.md), [Grin](grin.md), and [native swap protocols](swap-core.md)
- [Core state, key and identity APIs](../packages/core/README.md)
- [Shared UI](../packages/ui/README.md), [Trocador swaps](../packages/swap/README.md), and [WASM bindings](../packages/wasm/README.md)

## Feature owners

| Surface | Behavior owner | Implementation |
| --- | --- | --- |
| Create/import, unlock, lock and grace period | [Architecture](ARCHITECTURE.md#wallet-unlock-lifetime) | core keystore; extension session cache/lock |
| Send, receive, estimates, tips and Grin exchange | [Send flow](SEND_FLOW.md) | shared UI and extension send/tip handlers |
| Optional send/sign password confirmation | [UI principles](UI_DESIGN.md#unlock-and-operation-confirmation) | extension operation-auth policy and gates |
| Backend selection and capability gating | [Architecture](ARCHITECTURE.md#backend-federation) | backend boot, core API and capability registry |
| Nostr identities, Feed, encrypted messages and app crypto | [Core package](../packages/core/README.md) and [dapp integration](DAPP_INTEGRATION.md) | core Nostr/messaging; extension routes |
| Per-origin website permissions | [Dapp API](../packages/dapp-api/README.md) | shared handler and platform approval executors |
| Provider swaps | [Swap package](../packages/swap/README.md) | Provider adapters and native desktop transport |
| Proposed P2P swaps | [Interaction and recovery](P2P_SWAPS.md), [protocol scope](swap-core.md) | Disabled `swap-core` and browser transport experiments; wallet settlement pending |
| Themes and asset visibility | [UI principles](UI_DESIGN.md) | shared theme/asset registries |

The backend runtime belongs to the separate `smirk-backend-core` repository.
Infrastructure and production operations belong to Fleet. Private release
receipts, operational state and strategy belong in the journal. These client
docs describe source behavior; they do not establish production deployment.

## Documentation checklist

- [ ] Each changed behavior has one owner and an implementation reference.
- [ ] Build, verification and failure paths are documented.
- [ ] Implemented, planned and deployed status remain distinct.
- [ ] Generated references come from their source definitions.
- [ ] Private evidence and all credential values are absent.
