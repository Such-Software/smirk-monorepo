# Follower recovery V1 decoder oracle

`src/basicswap/protocol_vault_async/state_follower_recovery_v1_fixture.rs` is a test-only, verbatim copy of the V1 decoder from commit `daf8b4fa0a0008289bb2e851f1d3daceb254f3f3`. Its SHA-256 is `f4c26d5c26d88b8b5c82d3b5fc5541b226fe5aed2b1a05ed308f05558a43e972`. It runs with the current crate's shared dependencies, so it proves the prior state decoder's behavior, not execution of the complete old application binary.

From the repository root, regenerate without editing:

```sh
git show daf8b4fa0a0008289bb2e851f1d3daceb254f3f3:crates/swap-core/src/basicswap/protocol_vault_async/state_follower_recovery.rs > crates/swap-core/src/basicswap/protocol_vault_async/state_follower_recovery_v1_fixture.rs
```
