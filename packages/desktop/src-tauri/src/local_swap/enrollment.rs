//! Offline enrollment, separate from financial admission and IPC.
//!
//! `--manifest PATH` defaults to check-only. The owned mode-0600 public-data
//! manifest uses the host Profile schema with the compiled applicationIdentifier,
//! empty reviewId and zero
//! evidence_digest. These derived fields are excluded from canonical hashing.
//! Apply needs `--apply --expect-review HEX --credential-fd N`. Resume instead
//! needs `--apply --resume --expect-review HEX` and forbids a credential FD.
//! Nothing here launches or queries an engine, wallet, daemon or remote service.
//! Digests bind independently reviewed operator assertions, not machine proof
//! of financial readiness. Enrollment does not fund, trade, reserve a campaign
//! budget or qualify the selected Smirk backend.

use super::{custody::*, Selection};
use basicswap_desktop_engine::{Direction, LocalSide};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{ffi::OsString, path::PathBuf};
use zeroize::Zeroizing;

mod platform;
mod store;
use platform::{NativePlatform, Platform};
use store::{NoFault, Phase, Store};

const MANIFEST_LIMIT: u64 = 64 * 1024;
const REVIEW_DOMAIN: &[u8] = b"smirk-local-engine-enrollment-review-v1\0";
const DAY: u64 = 86_400;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    schema: u32,
    profile: Profile,
    evidence: Evidence,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Evidence {
    reviewer: String,
    reviewed_at: u64,
    review_receipt_sha256: String,
    source_environment_receipt_sha256: String,
    peer_network_protocol_receipt_sha256: String,
    budget: Budget,
    ltc_wallet: Wallet,
    wow_wallet: Wallet,
    ltc_connection: Connection,
    wow_connection: Connection,
    binaries: Vec<Binary>,
    recovery: Recovery,
    supervision: Supervision,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Budget {
    approved_by: String,
    approved_at: u64,
    // Allocates this case including fees from the total campaign allowance.
    // A digest is not an aggregate counter or a fresh per-case allowance.
    case_allocation_receipt_sha256: String,
    ltc_fee_atoms: String,
    wow_fee_atoms: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Wallet {
    wallet_id: String,
    deposit_address: String,
    return_address: String,
    observed_atoms: String,
    network: String,
    block_height: u64,
    block_hash: String,
    observed_at: u64,
    custody_funding_receipt_sha256: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
enum BinaryRole {
    ParticlDaemon,
    LtcDaemon,
    WowDaemon,
    WowWalletRpc,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
enum ConnectionMode {
    Electrum,
    LocalDaemon,
    RemoteDaemon,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Connection {
    mode: ConnectionMode,
    endpoint: String,
    source_identity_sha256: String,
    configuration_receipt_sha256: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Binary {
    role: BinaryRole,
    path: PathBuf,
    sha256: String,
    version: String,
    release_or_build_receipt_sha256: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Recovery {
    storage_reference: String,
    backup_receipt_sha256: String,
    restore_receipt_sha256: String,
    verified_at: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Supervision {
    operator: String,
    coverage_until: u64,
    until_resolved: bool,
    exclusive_case_receipt_sha256: String,
    recovery_runbook_sha256: String,
}

struct Prepared {
    profile: Profile,
    bytes: Vec<u8>,
    hash: [u8; 32],
    evidence: Evidence,
}

fn public_text(value: &str, bound: usize) -> Result<()> {
    if value.is_empty() || value.len() > bound || !value.bytes().all(|b| (33..=126).contains(&b)) {
        return Err(
            "required public evidence text is missing, non-ASCII or exceeds its bound".into(),
        );
    }
    Ok(())
}

fn evidence_time(value: u64, reviewed: u64) -> Result<()> {
    if value == 0 || value > reviewed || reviewed - value > DAY {
        return Err("wallet, budget or recovery evidence is missing, future-dated or older than its review window".into());
    }
    Ok(())
}

fn validate_evidence(manifest: &Manifest, now: u64, fresh: bool) -> Result<()> {
    let p = &manifest.profile;
    let e = &manifest.evidence;
    if manifest.schema != 1
        || e.reviewed_at == 0
        || e.reviewed_at > now
        || (fresh
            && (now - e.reviewed_at > DAY
                || now >= p.mandate.valid_until
                || now >= p.admission.valid_until))
    {
        return Err(
            "independent review is missing, future-dated or expired for fresh enrollment".into(),
        );
    }
    public_text(&e.reviewer, 128)?;
    for receipt in [
        &e.review_receipt_sha256,
        &e.source_environment_receipt_sha256,
        &e.peer_network_protocol_receipt_sha256,
        &e.budget.case_allocation_receipt_sha256,
        &e.recovery.backup_receipt_sha256,
        &e.recovery.restore_receipt_sha256,
        &e.supervision.exclusive_case_receipt_sha256,
        &e.supervision.recovery_runbook_sha256,
    ] {
        hash_id(receipt)?;
    }
    public_text(&e.budget.approved_by, 128)?;
    public_text(&e.recovery.storage_reference, 256)?;
    public_text(&e.supervision.operator, 128)?;
    evidence_time(e.budget.approved_at, e.reviewed_at)?;
    evidence_time(e.recovery.verified_at, e.reviewed_at)?;
    let ltc_max = atoms(&p.exposure.ltc)?;
    let wow_max = atoms(&p.exposure.wow)?;
    let ltc_fee = atoms(&e.budget.ltc_fee_atoms)?;
    let wow_fee = atoms(&e.budget.wow_fee_atoms)?;
    let gives_ltc = matches!(
        (p.mandate.direction, p.mandate.side),
        (Direction::LtcForWow, LocalSide::Maker) | (Direction::WowForLtc, LocalSide::Taker)
    );
    let required = if gives_ltc {
        p.mandate.ltc_atoms.checked_add(ltc_fee)
    } else {
        p.mandate.wow_atoms.checked_add(wow_fee)
    }
    .ok_or("case amount plus source fee overflow")?;
    if ltc_fee > ltc_max
        || wow_fee > wow_max
        || required > if gives_ltc { ltc_max } else { wow_max }
    {
        return Err("case exposure does not cover its reviewed amount and fee allowance".into());
    }
    for (wallet, maximum, giving) in [
        (&e.ltc_wallet, ltc_max, gives_ltc),
        (&e.wow_wallet, wow_max, !gives_ltc),
    ] {
        public_text(&wallet.wallet_id, 128)?;
        public_text(&wallet.deposit_address, 256)?;
        public_text(&wallet.return_address, 256)?;
        hash_id(&wallet.block_hash)?;
        hash_id(&wallet.custody_funding_receipt_sha256)?;
        evidence_time(wallet.observed_at, e.reviewed_at)?;
        // Explicit zero is an observation. Missing data cannot become zero.
        let balance = if wallet.observed_atoms == "0" {
            0
        } else {
            atoms(&wallet.observed_atoms)?
        };
        if wallet.network != "mainnet" || wallet.block_height == 0 || balance > maximum {
            return Err("wallet network, chain observation or bounded funding differs".into());
        }
        if giving && balance < required {
            return Err("giving wallet observation does not cover the trade amount and allocated source fee".into());
        }
    }
    if e.ltc_wallet.wallet_id == e.wow_wallet.wallet_id {
        return Err("distinct dedicated LTC and WOW wallet identities are required".into());
    }
    validate_connection(&e.ltc_connection, true)?;
    validate_connection(&e.wow_connection, false)?;
    let mut roles = vec![BinaryRole::ParticlDaemon, BinaryRole::WowWalletRpc];
    if e.ltc_connection.mode == ConnectionMode::LocalDaemon {
        roles.push(BinaryRole::LtcDaemon);
    }
    if e.wow_connection.mode == ConnectionMode::LocalDaemon {
        roles.push(BinaryRole::WowDaemon);
    }
    for role in &roles {
        if e.binaries.iter().filter(|b| b.role == *role).count() != 1 {
            return Err(
                "each configured local daemon or wallet-RPC binary must appear exactly once".into(),
            );
        }
    }
    for binary in &e.binaries {
        if !roles.contains(&binary.role) {
            return Err(
                "binary evidence claims a local daemon not used by the reviewed connection mode"
                    .into(),
            );
        }
        public_text(&binary.version, 64)?;
        hash_id(&binary.sha256)?;
        hash_id(&binary.release_or_build_receipt_sha256)?;
        if !binary.path.is_absolute() || binary.path.as_os_str().len() > 4096 {
            return Err("reviewed binary path is missing or unbounded".into());
        }
    }
    let coverage = p
        .mandate
        .valid_until
        .checked_add(u64::from(p.mandate.lock_secs) * 2)
        .and_then(|n| n.checked_add(u64::from(p.mandate.offer_ttl_secs)))
        .ok_or("reviewed supervision interval overflow")?;
    if !e.supervision.until_resolved || e.supervision.coverage_until < coverage {
        return Err(
            "supervision must cover the recovery interval and continue until resolution".into(),
        );
    }
    Ok(())
}

fn validate_connection(connection: &Connection, ltc: bool) -> Result<()> {
    hash_id(&connection.source_identity_sha256)?;
    hash_id(&connection.configuration_receipt_sha256)?;
    public_text(&connection.endpoint, 1024)?;
    let url = url::Url::parse(&connection.endpoint)
        .map_err(|_| "reviewed public node endpoint is invalid")?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.host_str().is_none()
        || !matches!(url.path(), "" | "/")
    {
        return Err("reviewed node endpoint must be public and contain no credentials, query, fragment or RPC path".into());
    }
    let valid = match connection.mode {
        ConnectionMode::Electrum => ltc && url.scheme() == "ssl" && url.port().is_some(),
        ConnectionMode::LocalDaemon => {
            matches!(url.scheme(), "http" | "https")
                && url
                    .host_str()
                    .and_then(|h| h.trim_matches(['[', ']']).parse::<std::net::IpAddr>().ok())
                    .is_some_and(|ip| ip.is_loopback())
        }
        ConnectionMode::RemoteDaemon => !ltc && matches!(url.scheme(), "http" | "https"),
    };
    if !valid {
        return Err("reviewed LTC/WOW connection mode, transport or endpoint differs".into());
    }
    Ok(())
}

// Sorted object keys, serde_json string/integer encoding, no whitespace.
// Independent of serde_json's preserve_order feature.
fn canonical(value: &serde_json::Value, out: &mut Vec<u8>) -> Result<()> {
    match value {
        serde_json::Value::Object(map) => {
            out.push(b'{');
            let mut keys: Vec<_> = map.keys().collect();
            keys.sort();
            for (index, key) in keys.into_iter().enumerate() {
                if index != 0 {
                    out.push(b',');
                }
                serde_json::to_writer(&mut *out, key)
                    .map_err(|_| "public review key encoding failed")?;
                out.push(b':');
                canonical(&map[key], out)?;
            }
            out.push(b'}');
        }
        serde_json::Value::Array(items) => {
            out.push(b'[');
            for (index, item) in items.iter().enumerate() {
                if index != 0 {
                    out.push(b',');
                }
                canonical(item, out)?;
            }
            out.push(b']');
        }
        _ => {
            serde_json::to_writer(out, value).map_err(|_| "public review value encoding failed")?
        }
    }
    Ok(())
}

fn review_digest(manifest: &Manifest) -> Result<[u8; 32]> {
    let mut value = serde_json::to_value(manifest).map_err(|_| "public review encoding failed")?;
    value["profile"]
        .as_object_mut()
        .ok_or("public profile encoding failed")?
        .remove("reviewId");
    value["profile"]["admission"]
        .as_object_mut()
        .ok_or("public admission encoding failed")?
        .remove("evidence_digest");
    let mut encoded = Vec::new();
    canonical(&value, &mut encoded)?;
    if encoded.len() as u64 > MANIFEST_LIMIT {
        return Err("public review exceeds its bound".into());
    }
    let mut hash = Sha256::new();
    hash.update(REVIEW_DOMAIN);
    hash.update(&encoded);
    Ok(hash.finalize().into())
}

fn prepare(mut manifest: Manifest, now: u64, fresh: bool) -> Result<Prepared> {
    if !manifest.profile.review_id.is_empty()
        || manifest.profile.admission.evidence_digest != [0; 32]
    {
        return Err(
            "review input must leave derived reviewId empty and evidence_digest zero".into(),
        );
    }
    if fresh {
        manifest
            .profile
            .mandate
            .validate_stock_amounts()
            .map_err(|error| error.to_string())?;
    }
    let review = review_digest(&manifest)?;
    manifest.profile.review_id = hex::encode(review);
    manifest.profile.admission.evidence_digest = review;
    manifest.profile.validate(&Selection {
        backend: manifest.profile.mandate.backend_base_url.clone(),
        wallet_fingerprint: manifest.profile.wallet_fingerprint.clone(),
    })?;
    validate_evidence(&manifest, now, fresh)?;
    let bytes =
        serde_json::to_vec(&manifest.profile).map_err(|_| "native profile encoding failed")?;
    if bytes.len() as u64 > PROFILE_LIMIT {
        return Err("native profile exceeds its bound".into());
    }
    Ok(Prepared {
        hash: Sha256::digest(&bytes).into(),
        bytes,
        profile: manifest.profile,
        evidence: manifest.evidence,
    })
}

trait Keychain {
    fn get(&mut self, account: &str) -> Result<Option<Zeroizing<Vec<u8>>>>;
    /// Insert only. Every error may follow a committed insert. Never update.
    fn add(&mut self, account: &str, blob: &[u8]) -> Result<()>;
}

fn enroll<K: Keychain, P: Platform>(
    prepared: &Prepared,
    store: &mut Store,
    keychain: &mut K,
    platform: &mut P,
    resume: bool,
    credential_fd: Option<i32>,
    admitted_at: u64,
) -> Result<()> {
    if resume && credential_fd.is_some() {
        return Err("resume cannot accept new credentials or generate a replacement key".into());
    }
    let account = prepared.profile.keychain_account();
    store.bind(prepared, resume, admitted_at)?;
    let mut inserted = None;
    if !resume {
        // After intent, every failure requires explicit resume. A missing seal
        // on resume refuses even when interruption preceded insertion.
        let password = platform.credential(
            credential_fd.ok_or("fresh enrollment needs an inherited credential FD")?,
        )?;
        let secrets = Secrets {
            password,
            journal_key: platform.journal_key()?,
        };
        let blob = encode_seal(prepared.hash, &prepared.profile, &secrets)?;
        store.check()?;
        keychain.add(&account, &blob).map_err(|cause| {
            format!("Keychain insert is uncertain; resume the same intent only: {cause}")
        })?;
        store.after(Phase::SealAdded)?;
        inserted = Some(blob);
    }
    let blob = keychain
        .get(&account)?
        .ok_or("retained intent has no seal; no replacement key or insert is permitted")?;
    if inserted
        .as_ref()
        .is_some_and(|expected| expected.as_slice() != blob.as_slice())
    {
        return Err(
            "inserted Keychain seal changed before verification; publication refused".into(),
        );
    }
    drop(parse_seal(blob, prepared.hash, &prepared.profile)?);
    store.publish(prepared)
}

#[derive(Default)]
struct Options {
    manifest: Option<PathBuf>,
    apply: bool,
    resume: bool,
    expected: Option<String>,
    fd: Option<i32>,
    help: bool,
}
fn parse(args: Vec<OsString>) -> Result<Options> {
    let mut options = Options::default();
    let mut args = args.into_iter();
    let mut check = false;
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--manifest") if options.manifest.is_none() => { options.manifest = Some(args.next().ok_or("--manifest requires a public file path")?.into()); }
            Some("--expect-review") if options.expected.is_none() => { options.expected = Some(args.next().and_then(|a| a.into_string().ok()).ok_or("--expect-review requires a public digest")?); }
            Some("--credential-fd") if options.fd.is_none() => { options.fd = Some(args.next().and_then(|a| a.to_str().and_then(|s| s.parse().ok())).filter(|n| *n >= 3).ok_or("credential FD must be an inherited descriptor numbered at least 3")?); }
            Some("--apply") if !options.apply && !check => options.apply = true,
            Some("--check") if !options.apply && !check => check = true,
            Some("--resume") if !options.resume => options.resume = true,
            Some("--help") if !options.help => options.help = true,
            _ => return Err("unknown or repeated enrollment argument; credential values are never accepted as arguments".into()),
        }
    }
    if options.help {
        return Ok(options);
    }
    if options.manifest.is_none()
        || (!options.apply && (options.resume || options.fd.is_some()))
        || (options.apply
            && (options.expected.is_none() || (options.resume == options.fd.is_some())))
    {
        return Err("use --manifest for check; fresh --apply needs --expect-review and --credential-fd; --resume forbids a credential FD".into());
    }
    if let Some(expected) = &options.expected {
        hash_id(expected)?;
    }
    Ok(options)
}

#[cfg(feature = "local-swap-operator")]
pub(super) fn fixed_app_data() -> Result<PathBuf> {
    platform::fixed_app_data()
}

pub(super) fn run(args: Vec<OsString>) -> Result<()> {
    let options = parse(args)?;
    if options.help {
        println!("smirk-local-swap-enroll --manifest PUBLIC_JSON [--check]\n  --apply --expect-review PUBLIC_SHA256 --credential-fd INHERITED_FD\n  --apply --resume --expect-review PUBLIC_SHA256\nCheck reads public evidence only. Enrollment binds operator assertions; it does not prove funded readiness or execute a swap.");
        return Ok(());
    }
    // This reads compiled configuration and a public OS version only. Missing
    // isolation refuses before reading a manifest or resolving custody paths.
    crate::application::native_identity()?;
    let bytes = read_private_file(
        options
            .manifest
            .as_deref()
            .ok_or("public manifest is missing")?,
        MANIFEST_LIMIT,
    )?;
    let manifest: Manifest = serde_json::from_slice(&bytes)
        .map_err(|_| "public manifest has missing, duplicate, unknown or invalid fields")?;
    let apply = options.apply;
    let prepared = execute(
        options,
        manifest,
        &mut NativePlatform,
        &mut platform::NativeKeychain,
        now,
        platform::fixed_app_data,
    )?;
    // Fixed status and public identifiers only. Never raw system errors,
    // manifests, credentials, paths, seals or wallet recovery material.
    println!("{} case={} review={} profile={}; operator assertions bound, financial readiness not proven",
        if apply { "enrolled" } else { "check-only" }, hex::encode(prepared.profile.mandate.case_id),
        prepared.profile.review_id, hex::encode(prepared.hash));
    Ok(())
}

fn execute<P: Platform, K: Keychain>(
    options: Options,
    manifest: Manifest,
    platform: &mut P,
    keychain: &mut K,
    mut clock: impl FnMut() -> Result<u64>,
    app_data: impl FnOnce() -> Result<PathBuf>,
) -> Result<Prepared> {
    let prepared = prepare(manifest, clock()?, !options.resume)?;
    if options
        .expected
        .as_ref()
        .is_some_and(|id| id != &prepared.profile.review_id)
    {
        return Err("expected review does not bind this exact public case and evidence".into());
    }
    if !options.resume {
        platform.check_public(&prepared)?;
    }
    if options.apply {
        let admitted_at = clock()?;
        if !options.resume
            && (admitted_at >= prepared.profile.mandate.valid_until
                || admitted_at >= prepared.profile.admission.valid_until
                || admitted_at.saturating_sub(prepared.evidence.reviewed_at) > DAY)
        {
            return Err("fresh enrollment review expired during public preflight".into());
        }
        let app = app_data()?;
        let mut store = Store::open(&app, Box::new(NoFault))?;
        enroll(
            &prepared,
            &mut store,
            keychain,
            platform,
            options.resume,
            options.fd,
            admitted_at,
        )?;
    }
    Ok(prepared)
}

#[cfg(test)]
mod tests;
