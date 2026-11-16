//! Every protocol constant in one place.
//!
//! The specification under `docs/eigenswap/spec` was extracted by static
//! reading and its vectors are still being captured. Constants are therefore
//! provisional: a correction should be a one-line edit here, never a search
//! through the crate. Wire layouts live in [`crate::wire`]; this module holds
//! numbers, labels and identifiers only.

// ---------------------------------------------------------------------------
// Protocol identifiers
// ---------------------------------------------------------------------------

/// Quote protocol identifier (NET-23, NET-50).
pub const QUOTE_PROTOCOL_ID: &str = "/comit/xmr/btc/bid-quote/2.0.0";
/// Swap setup protocol identifier (SET-1).
pub const SETUP_PROTOCOL_ID: &str = "/comit/xmr/btc/swap_setup/5.0.0";
/// Transfer proof protocol identifier (FSM-61).
pub const TRANSFER_PROOF_PROTOCOL_ID: &str = "/comit/xmr/btc/transfer_proof/1.0.0";
/// Encrypted signature protocol identifier (FSM-68).
pub const ENCRYPTED_SIGNATURE_PROTOCOL_ID: &str = "/comit/xmr/btc/encrypted_signature/1.0.0";
/// Cooperative redeem protocol identifier (FSM-74).
pub const COOPERATIVE_REDEEM_PROTOCOL_ID: &str =
    "/comit/xmr/btc/cooperative_xmr_redeem_after_punish/1.0.0";

// ---------------------------------------------------------------------------
// Size limits
// ---------------------------------------------------------------------------

/// Largest setup frame payload, inclusive, in both directions (SET-5).
pub const SETUP_MAX_FRAME_PAYLOAD: usize = 300 * 1024;
/// Largest post-setup request body the taker accepts (FSM-58).
pub const POST_SETUP_MAX_REQUEST: usize = 1024 * 1024;
/// Largest post-setup response body the taker accepts (FSM-58).
pub const POST_SETUP_MAX_RESPONSE: usize = 10 * 1024 * 1024;
/// Hard cap on a quote response body (NET-79).
pub const QUOTE_MAX_RESPONSE: usize = 10 * 1024 * 1024;
/// Deepest container nesting the CBOR reader follows. The deepest legitimate
/// item is a proof leaf inside Message0 or Message1 (SET-15), well below this.
pub const CBOR_MAX_DEPTH: usize = 16;

// ---------------------------------------------------------------------------
// Cross-curve proof (XMR-28 to XMR-43)
// ---------------------------------------------------------------------------

/// Number of bit commitments in the cross-curve proof (XMR-29).
pub const PROOF_BITS: usize = 252;
/// Length of a cross-curve proof sub-challenge in bytes (XMR-29).
pub const PROOF_CHALLENGE_LEN: usize = 31;
/// x-coordinate of the second secp256k1 generator `H_P`, even `y` (XMR-29).
pub const H_P_X_HEX: &str = "50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0";
/// Compressed encoding of the second ed25519 generator `H_Q` (XMR-29).
pub const H_Q_COMPRESSED_HEX: &str =
    "8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94";
/// Domain separation name of the composite proof (XMR-33).
pub const CROSS_CURVE_PROOF_NAME: &str = "and(all(252,or(and(DLG(secp256k1),DLG(ed25519)),and(DLG(secp256k1),DLG(ed25519)))),and(eq(DLG(secp256k1),DL(secp256k1)),eq(DLG(ed25519),DL(ed25519))))";
/// SHA-256 of [`CROSS_CURVE_PROOF_NAME`] as stated by the specification (XMR-33).
pub const CROSS_CURVE_PROOF_TAG_HEX: &str =
    "47ea9ff9adc1c4ce0b4d222e40a7edb971f85de8d7d84b39b9dfe590bf3c3edd";

// ---------------------------------------------------------------------------
// Adaptor signatures (XMR-45 to XMR-56, SET-14)
// ---------------------------------------------------------------------------

/// Serialized adaptor signature length (XMR-49, SET-14).
pub const ENCRYPTED_SIGNATURE_LEN: usize = 162;
/// Name hashed into the adaptor proof tag (XMR-48).
pub const ADAPTOR_DLEQ_NAME: &str = "DLEQ";
/// SHA-256 of [`ADAPTOR_DLEQ_NAME`] as stated by the specification (XMR-48).
pub const ADAPTOR_DLEQ_TAG_HEX: &str =
    "4ba8f2d94f2cbc10e555e8befa96b62f14cd7396aff9cdaf0f638c673166d527";

// ---------------------------------------------------------------------------
// Upstream key derivation (XMR-12, XMR-13). Informative: only needed to read
// or write upstream backups; a maker cannot tell derived keys from random ones.
// ---------------------------------------------------------------------------

/// Scope label of the per-swap key seed (XMR-12).
pub const UPSTREAM_SWAP_KEYS_SCOPE: &[u8] = b"BOB_SWAP_SECRET_KEYS_V1";
/// HKDF salt of the per-swap key derivation (XMR-13).
pub const UPSTREAM_SWAP_KEYS_SALT: &[u8] = b"eigenwallet/bob-swap-keys/v1";
/// HKDF info suffix for `b` (XMR-13).
pub const UPSTREAM_INFO_BITCOIN: &[u8] = b"BITCOIN";
/// HKDF info suffix for `s_b` (XMR-13).
pub const UPSTREAM_INFO_MONERO: &[u8] = b"MONERO";

// ---------------------------------------------------------------------------
// Monero side
// ---------------------------------------------------------------------------

/// Standard address network byte, mainnet (XMR-23).
pub const MONERO_MAINNET_ADDRESS_BYTE: u8 = 18;
/// Standard address network byte, stagenet (XMR-23).
pub const MONERO_STAGENET_ADDRESS_BYTE: u8 = 24;
/// Standard address network byte, testnet (XMR-23).
pub const MONERO_TESTNET_ADDRESS_BYTE: u8 = 53;
/// Confirmations of the Monero lock before the redeem adaptor signature may
/// leave the device (XMR-70, FSM-3 `C_X`). XMR-72: a maker or a quote must
/// never lower this; it is a reviewed constant.
pub const MONERO_RELEASE_CONFIRMATIONS: u64 = 10;
/// Confirmations before the Monero lock output can be spent (XMR-81, FSM-3 `C_S`).
pub const MONERO_SPENDABLE_CONFIRMATIONS: u64 = 10;
/// Hermes funding at or below this many piconero is insufficient (XMR-76, FSM-88).
pub const HERMES_MIN_FUNDING_EXCLUSIVE_PICONERO: u64 = 50_000_000;

// ---------------------------------------------------------------------------
// Bitcoin graph (BTC-21, BTC-49, SET-88)
// ---------------------------------------------------------------------------

/// Sequence of an input without a relative lock (BTC-21).
pub const SEQUENCE_FINAL: u32 = 0xFFFF_FFFF;
/// Sequence of both refund transactions: one block on the cancel output (BTC-21, BTC-42).
pub const REFUND_SEQUENCE: u32 = 1;
/// Version of cancel, full refund and partial refund (BTC-21, BTC-42).
pub const TRUC_VERSION: u32 = 3;
/// Version of every other presigned transaction (BTC-21).
pub const STANDARD_VERSION: u32 = 2;
/// `SIGHASH_ALL` (BTC-5).
pub const SIGHASH_ALL: u8 = 0x01;
/// Length of the shared witness script (BTC-2).
pub const SHARED_WITNESS_SCRIPT_LEN: usize = 70;
/// Length of the shared output script (BTC-3).
pub const SHARED_SCRIPT_PUBKEY_LEN: usize = 34;
/// Worst-case signature size, including the sighash byte, assumed when sizing
/// templates for the fee schedule (BTC-66, SET-35).
pub const FEE_SCHEDULE_SIGNATURE_LEN: u64 = 73;
/// BIP 68 disable flag; must be clear in a block timelock (BTC-51).
pub const SEQUENCE_DISABLE_FLAG: u32 = 1 << 31;
/// BIP 68 time-type flag; must be clear in a block timelock (BTC-51).
pub const SEQUENCE_TYPE_FLAG: u32 = 1 << 22;
/// Bitcoin finality depth on every network (BTC-49, BTC-87, FSM-3 `F_B`).
pub const BITCOIN_FINALITY_CONFIRMATIONS: u32 = 1;
/// Maker redeem safety margin in blocks (BTC-49, FSM-3 `M_R`).
pub const MAKER_REDEEM_MARGIN_BLOCKS: u32 = 12;

// ---------------------------------------------------------------------------
// Lock transaction limits (BTC-10 to BTC-12, SET-44)
// ---------------------------------------------------------------------------

/// Largest number of lock inputs (BTC-11, SET-44).
pub const MAX_LOCK_INPUTS: usize = 25;
/// Largest number of lock outputs (BTC-10, SET-44).
pub const MAX_LOCK_OUTPUTS: usize = 5;
/// Largest BIP 174 serialization of the reduced lock PSBT (BTC-12, SET-44).
pub const MAX_REDUCED_PSBT_BYTES: usize = 10_000;
/// Witness weight the maker assumes per P2WPKH lock input, plus its base
/// bytes, in weight units (SET-50).
pub const LOCK_INPUT_WEIGHT: u64 = 272;

// ---------------------------------------------------------------------------
// Fee schedule and limits (BTC-64 to BTC-72, SET-34 to SET-39)
// ---------------------------------------------------------------------------

/// Absolute fee rate floor in sat per 1,000 vB (BTC-72, SET-34).
pub const FEE_RATE_FLOOR: u64 = 1_000;
/// Smallest redeem multiplier in hundredths (BTC-69, SET-13).
pub const REDEEM_MULTIPLIER_MIN: u64 = 200;
/// Largest redeem multiplier in hundredths (BTC-69, SET-13).
pub const REDEEM_MULTIPLIER_MAX: u64 = 400;
/// Absolute cap on the fees of one spending path in sat (BTC-68, SET-34).
pub const MAX_PATH_FEE_CAP: u64 = 100_000;
/// A spending path may cost at most `btc / PATH_FEE_DIVISOR` (BTC-68, SET-34).
pub const PATH_FEE_DIVISOR: u64 = 3;
/// The accepted rate is at most this multiple of the taker's own estimate (SET-34).
pub const MAX_RATE_MULTIPLE: u64 = 3;
/// The deposit is at most `btc / DEPOSIT_RATIO_DIVISOR` (BTC-61, SET-32).
pub const DEPOSIT_RATIO_DIVISOR: u64 = 5;
/// Largest Bitcoin amount in sat (BTC-69, SET-29).
pub const MAX_BTC_SAT: u64 = 2_100_000_000_000_000;
/// The maker refuses a cooperative redeem when a path cost it more than
/// `btc / COOPERATIVE_REDEEM_DIVISOR` (XMR-111, FSM-75, FSM-78).
pub const COOPERATIVE_REDEEM_DIVISOR: u64 = 4;
/// Dust relay rate in sat per vB times the spend size model (BTC-93, SET-39).
pub const DUST_RATE: u64 = 3;
/// Dust size constant for witness programs, before the script (SET-39).
pub const DUST_WITNESS_BASE: u64 = 75;
/// Dust size constant for other scripts, before the script (SET-39).
pub const DUST_LEGACY_BASE: u64 = 156;
/// Lock fee floor clamp, lower bound in sat (BTC-70, SET-50).
pub const LOCK_FEE_ESTIMATE_MIN: u64 = 1_000;
/// Lock fee floor clamp, upper bound in sat (BTC-70, SET-50).
pub const LOCK_FEE_ESTIMATE_MAX: u64 = 100_000;
/// The maker's lock fee estimate needs `btc` above this (SET-50).
pub const LOCK_FEE_MIN_BTC_EXCLUSIVE: u64 = 546;
/// Piconero per XMR (SET-0, NET-52).
pub const PICONERO_PER_XMR: u128 = 1_000_000_000_000;

// ---------------------------------------------------------------------------
// Setup timers in seconds (SET-80)
// ---------------------------------------------------------------------------

/// Negotiation timer covering steps 1 to 7 (SET-80).
pub const SETUP_NEGOTIATION_TIMEOUT_SECS: u64 = 120;
/// The maker forgets the setup this long after the negotiation ends (SET-65).
pub const SETUP_DECISION_TIMEOUT_SECS: u64 = 180;
/// Upstream budget for local preparation before the decision (SET-66, FSM-17).
pub const SETUP_PREPARATION_BUDGET_SECS: u64 = 60;
/// Upstream budget for user approval (SET-66, FSM-18).
pub const SETUP_APPROVAL_BUDGET_SECS: u64 = 90;
/// The taker waits this long for the persistence confirmation (SET-69).
pub const SETUP_CONFIRMATION_TIMEOUT_SECS: u64 = 60;
/// Quote lifetime after receipt (NET-57, NET-60).
pub const QUOTE_LIFETIME_SECS: u64 = 180;

// ---------------------------------------------------------------------------
// Taker policy stricter than upstream (FSM-80, FSM-83, FSM-112)
// ---------------------------------------------------------------------------

/// Delivery of the adaptor signature should not start at or above this many
/// lock confirmations on mainnet figures: `T_C - M_R - 2` (FSM-80 SHOULD).
pub const DELIVERY_SOFT_MARGIN_EXTRA_BLOCKS: u32 = 2;
/// Cancel confirmations to wait for before a refund when the adaptor
/// signature was ever released (FSM-83, BTC-82).
pub const REFUND_CANCEL_DEPTH_AFTER_RELEASE: u32 = 3;
/// Cancel confirmations before a refund when nothing was released (FSM-83, BTC-44).
pub const REFUND_CANCEL_DEPTH_DEFAULT: u32 = 1;
/// Smallest wake-up safety margin in blocks (FSM-112).
pub const WAKE_MARGIN_BLOCKS: u32 = 24;
/// Unconfirmed refund with fewer blocks than this left is an emergency (BTC-57).
pub const REFUND_EMERGENCY_BLOCKS: u32 = 36;
/// Confirmations after which a refund, reclaim, early refund, mercy or
/// punish is treated as the outcome of the swap (RVW-6, section 07 item 12).
/// Below this depth the outcome is provisional and the taker keeps observing.
pub const OUTCOME_CONFIRMATIONS: u32 = 3;
/// Monero blocks a signed sweep must be absent from the chain and from every
/// queried pool, with the lock output's key image unspent, before it may be
/// rebuilt (RVW-9). The clause asks for a stated number and names none.
pub const SWEEP_REBUILD_AFTER_BLOCKS: u64 = 30;
/// Confirmations after which the sweep is final and the maker's key share
/// may leave the swap state (RVW-8). XMR-88 completes the swap at one
/// confirmation; RVW-8 governs, because on the cooperative redeem path the
/// share exists nowhere else and a reorganization that drops the sweep
/// would need it for a rebuild (RVW-9). Ten is the depth at which Monero
/// itself treats an output as spendable (XMR-81).
pub const SWEEP_FINAL_CONFIRMATIONS: u64 = 10;
/// A refund held back for an unevaluated redeem sighting (RVW-7) goes out
/// once this many or fewer blocks remain before the punish timelock expires
/// (QUESTIONS.md, answers to round six, V1).
pub const REDEEM_HOLD_END_BLOCKS: u32 = 36;

/// The three network profiles a 5.0.4 maker compiles in (SET-88, BTC-49).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SwapNetwork {
    /// Bitcoin mainnet with Monero mainnet.
    Mainnet,
    /// Bitcoin testnet with Monero stagenet.
    Testnet,
    /// Bitcoin regtest with Monero mainnet address format.
    Regtest,
}

/// Monero address network (XMR-23).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MoneroNetwork {
    /// Monero mainnet.
    Mainnet,
    /// Monero stagenet.
    Stagenet,
    /// Monero testnet.
    Testnet,
}

impl MoneroNetwork {
    /// Network byte of a standard address (XMR-23).
    #[must_use]
    pub const fn standard_address_byte(self) -> u8 {
        match self {
            Self::Mainnet => MONERO_MAINNET_ADDRESS_BYTE,
            Self::Stagenet => MONERO_STAGENET_ADDRESS_BYTE,
            Self::Testnet => MONERO_TESTNET_ADDRESS_BYTE,
        }
    }

    /// Serialized network name (SET-13).
    #[must_use]
    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::Mainnet => "Mainnet",
            Self::Stagenet => "Stagenet",
            Self::Testnet => "Testnet",
        }
    }
}

/// Constants both parties take from the network profile; none is transmitted
/// (SET-88, BTC-49, BTC-50, FSM-3, FSM-5).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NetworkProfile {
    /// Which profile this is.
    pub network: SwapNetwork,
    /// Serialized Bitcoin network name (SET-13, SET-17).
    pub bitcoin_wire_name: &'static str,
    /// Paired Monero network (XMR-23, SET-17).
    pub monero: MoneroNetwork,
    /// `T_cancel` in blocks (BTC-49).
    pub cancel_timelock: u32,
    /// `T_punish` in blocks (BTC-49).
    pub punish_timelock: u32,
    /// `T_reclaim` in blocks (BTC-49).
    pub reclaim_timelock: u32,
    /// Maker lock-mempool timeout in seconds (SET-88).
    pub maker_lock_mempool_timeout_secs: u64,
    /// Taker publish deadline after the confirmation, in seconds (SET-74, SET-88).
    pub publish_deadline_secs: u64,
    /// bech32 human-readable part of the Bitcoin network (BTC-92).
    pub bech32_hrp: &'static str,
    /// base58 version byte of P2PKH addresses (BTC-92).
    pub p2pkh_version: u8,
    /// base58 version byte of P2SH addresses (BTC-92).
    pub p2sh_version: u8,
}

// One row per profile so a correction is a one-line edit.
//
// SPEC-GAP(SET-88): the specification gives the network names and timelocks
// of each profile but not the address prefixes. The rows below assume the
// standard ones: `bc`, `tb` (testnet3) and `bcrt`, with the usual base58
// version bytes. See QUESTIONS.md.
#[allow(clippy::match_same_arms)]
impl SwapNetwork {
    /// The profile of this network (SET-88, BTC-49).
    #[must_use]
    pub const fn profile(self) -> NetworkProfile {
        match self {
            Self::Mainnet => NetworkProfile {
                network: self,
                bitcoin_wire_name: "Mainnet",
                monero: MoneroNetwork::Mainnet,
                cancel_timelock: 30,
                punish_timelock: 144,
                reclaim_timelock: 2,
                maker_lock_mempool_timeout_secs: 600,
                publish_deadline_secs: 300,
                bech32_hrp: "bc",
                p2pkh_version: 0x00,
                p2sh_version: 0x05,
            },
            Self::Testnet => NetworkProfile {
                network: self,
                bitcoin_wire_name: "Testnet",
                monero: MoneroNetwork::Stagenet,
                cancel_timelock: 42,
                punish_timelock: 72,
                reclaim_timelock: 2,
                maker_lock_mempool_timeout_secs: 600,
                publish_deadline_secs: 300,
                bech32_hrp: "tb",
                p2pkh_version: 0x6f,
                p2sh_version: 0xc4,
            },
            Self::Regtest => NetworkProfile {
                network: self,
                bitcoin_wire_name: "Regtest",
                monero: MoneroNetwork::Mainnet,
                cancel_timelock: 106,
                punish_timelock: 50,
                reclaim_timelock: 5,
                maker_lock_mempool_timeout_secs: 30,
                publish_deadline_secs: 15,
                bech32_hrp: "bcrt",
                p2pkh_version: 0x6f,
                p2sh_version: 0xc4,
            },
        }
    }
}

/// Decodes a fixed-length lowercase or uppercase hex constant.
///
/// Returns `None` when the text is not exactly `2 * N` hex digits. Used for
/// the constants above so each stays readable next to the clause that states it.
#[must_use]
pub fn hex_array<const N: usize>(text: &str) -> Option<[u8; N]> {
    let bytes = text.as_bytes();
    if bytes.len() != N * 2 {
        return None;
    }
    let mut out = [0u8; N];
    for (slot, pair) in out.iter_mut().zip(bytes.chunks_exact(2)) {
        let hi = hex_digit(pair[0])?;
        let lo = hex_digit(pair[1])?;
        *slot = (hi << 4) | lo;
    }
    Some(out)
}

const fn hex_digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_match_the_published_tables() {
        // BTC-49 and SET-88 state the same three rows; both must agree here.
        let main = SwapNetwork::Mainnet.profile();
        assert_eq!(
            (
                main.cancel_timelock,
                main.punish_timelock,
                main.reclaim_timelock
            ),
            (30, 144, 2)
        );
        let test = SwapNetwork::Testnet.profile();
        assert_eq!(
            (
                test.cancel_timelock,
                test.punish_timelock,
                test.reclaim_timelock
            ),
            (42, 72, 2)
        );
        let reg = SwapNetwork::Regtest.profile();
        assert_eq!(
            (
                reg.cancel_timelock,
                reg.punish_timelock,
                reg.reclaim_timelock
            ),
            (106, 50, 5)
        );
        for profile in [main, test, reg] {
            // SET-74: the publish deadline is half the maker's mempool wait.
            assert_eq!(
                profile.publish_deadline_secs * 2,
                profile.maker_lock_mempool_timeout_secs
            );
            // BTC-51: block timelocks keep both BIP 68 flags clear.
            for lock in [
                profile.cancel_timelock,
                profile.punish_timelock,
                profile.reclaim_timelock,
            ] {
                assert_eq!(lock & (SEQUENCE_DISABLE_FLAG | SEQUENCE_TYPE_FLAG), 0);
                assert!(lock > 0 && lock <= 0xFFFF);
            }
        }
        assert_eq!(main.monero.standard_address_byte(), 18);
        assert_eq!(test.monero.standard_address_byte(), 24);
        assert_eq!(MoneroNetwork::Testnet.standard_address_byte(), 53);
    }

    #[test]
    fn hex_array_is_total() {
        assert_eq!(hex_array::<2>("0aF1"), Some([0x0a, 0xf1]));
        assert_eq!(hex_array::<2>("0aF"), None);
        assert_eq!(hex_array::<2>("0aFg"), None);
        assert_eq!(hex_array::<2>("0aF100"), None);
        assert!(hex_array::<32>(H_P_X_HEX).is_some());
        assert!(hex_array::<32>(H_Q_COMPRESSED_HEX).is_some());
        assert!(hex_array::<32>(CROSS_CURVE_PROOF_TAG_HEX).is_some());
        assert!(hex_array::<32>(ADAPTOR_DLEQ_TAG_HEX).is_some());
    }
}
