//! Shared native custody schema and validation. Review digests bind operator
//! assertions; they do not prove wallet custody, readiness or financial safety.

use super::{Binding, CoinAmounts, Selection};
use basicswap_desktop_engine::{Direction, EngineAdmission, LocalSide, Mandate};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use zeroize::Zeroizing;

pub(super) const PROFILE_LIMIT: u64 = 32 * 1024;
pub(super) const SEAL_MAGIC: &[u8] = b"SMIRK-LOCAL-ENGINE-SEAL-1\0";
pub(super) type Result<T> = std::result::Result<T, String>;
pub(super) type GuardResult<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ProcessIdentity {
    pub(super) pid: i32,
    pub(super) uid: u32,
    pub(super) started_seconds: u64,
    pub(super) started_micros: u64,
    pub(super) executable: PathBuf,
    pub(super) executable_sha256: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReviewedAssertions {
    pub(super) funded_readiness_reviewed: bool,
    pub(super) bounded_dedicated_wallet_funding: bool,
    pub(super) recovery_backups_verified: bool,
    pub(super) continuous_engine_supervision: bool,
    pub(super) exact_process_source_and_listener: bool,
    pub(super) peer_network_and_protocol: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Profile {
    pub(super) schema: u32,
    pub(super) application_identifier: String,
    pub(super) review_id: String,
    pub(super) wallet_fingerprint: String,
    pub(super) mandate: Mandate,
    pub(super) admission: EngineAdmission,
    pub(super) exposure: CoinAmounts,
    pub(super) process: ProcessIdentity,
    pub(super) reviewed: ReviewedAssertions,
}

pub(super) fn hash_id(value: &str) -> GuardResult<[u8; 32]> {
    if value.len() != 64
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("native case binding is not a canonical public identifier");
    }
    let mut out = [0; 32];
    hex::decode_to_slice(value, &mut out).map_err(|_| "native case identifier is invalid")?;
    if out == [0; 32] {
        return Err("native case binding is unknown");
    }
    Ok(out)
}

pub(super) fn atoms(value: &str) -> Result<u64> {
    if value.is_empty()
        || value.len() > 19
        || value.starts_with('0')
        || !value.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("reviewed wallet exposure is missing or not canonical positive atoms".into());
    }
    let value: u64 = value
        .parse()
        .map_err(|_| "reviewed wallet exposure exceeds its bound")?;
    if value > i64::MAX as u64 {
        return Err("reviewed wallet exposure exceeds its bound".into());
    }
    Ok(value)
}

impl Profile {
    pub(super) fn keychain_account(&self) -> String {
        format!("{}/{}", hex::encode(self.mandate.case_id), self.review_id)
    }
    pub(super) fn binding(&self) -> Binding {
        Binding {
            case_id: hex::encode(self.mandate.case_id),
            review_id: self.review_id.clone(),
        }
    }
    #[cfg(feature = "local-swap-engine")]
    pub(super) fn validate_binding(&self, binding: &Binding) -> Result<()> {
        hash_id(&binding.case_id)?;
        hash_id(&binding.review_id)?;
        if self.binding() != *binding {
            return Err("expected case or review binding differs from the native profile".into());
        }
        Ok(())
    }
    pub(super) fn validate(&self, selection: &Selection) -> Result<()> {
        if self.application_identifier != crate::application::compiled_config().identifier {
            return Err(
                "native reviewed application identity differs from this compiled build".into(),
            );
        }
        basicswap_desktop_engine::validate_public_context(
            &self.mandate,
            &self.admission,
            self.admission.endpoint,
        )
        .map_err(|error| error.to_string())?;
        let review = hash_id(&self.review_id)?;
        let ltc = atoms(&self.exposure.ltc)?;
        let wow = atoms(&self.exposure.wow)?;
        let local_gives_ltc = matches!(
            (self.mandate.direction, self.mandate.side),
            (Direction::LtcForWow, LocalSide::Maker) | (Direction::WowForLtc, LocalSide::Taker)
        );
        if self.schema != 1
            || self.admission.evidence_digest != review
            || self.mandate.case_id == [0; 32]
            || self.admission.case_id != self.mandate.case_id
            || self.mandate.valid_until > 9_007_199_254_740_991
            || self.admission.valid_until > 9_007_199_254_740_991
            || self.wallet_fingerprint.is_empty()
            || self.wallet_fingerprint.len() > 128
            || !self
                .wallet_fingerprint
                .bytes()
                .all(|b| (33..=126).contains(&b))
            || self.wallet_fingerprint != selection.wallet_fingerprint
            || self.mandate.backend_base_url != selection.backend
            || (local_gives_ltc && ltc < self.mandate.ltc_atoms)
            || (!local_gives_ltc && wow < self.mandate.wow_atoms)
            || ltc > 8_400_000_000_000_000
        {
            return Err("native reviewed case differs from the selected backend, wallet, exposure or review".into());
        }
        let r = &self.reviewed;
        if !(r.funded_readiness_reviewed
            && r.bounded_dedicated_wallet_funding
            && r.recovery_backups_verified
            && r.continuous_engine_supervision
            && r.exact_process_source_and_listener
            && r.peer_network_and_protocol)
        {
            return Err(
                "native reviewed financial, custody or process assertions are incomplete".into(),
            );
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct FileIdentity {
    pub(super) device: u64,
    pub(super) inode: u64,
}
pub(super) fn identity(meta: &fs::Metadata) -> FileIdentity {
    FileIdentity {
        device: meta.dev(),
        inode: meta.ino(),
    }
}
pub(super) fn uid() -> u32 {
    // No credentials, process environment or command line are inspected.
    unsafe { libc::geteuid() }
}

pub(super) fn no_symlink_components(path: &Path) -> GuardResult<()> {
    if !path.is_absolute() {
        return Err("native custody path must be absolute");
    }
    let mut prefix = PathBuf::new();
    for component in path.components() {
        match component {
            Component::RootDir | Component::Normal(_) => prefix.push(component),
            _ => return Err("native custody path contains an unsupported component"),
        }
        let meta =
            fs::symlink_metadata(&prefix).map_err(|_| "native custody path is unavailable")?;
        if meta.file_type().is_symlink() {
            return Err("native custody path contains a symlink");
        }
    }
    Ok(())
}

pub(super) fn directory(path: &Path, private: bool) -> GuardResult<FileIdentity> {
    no_symlink_components(path)?;
    let meta = fs::symlink_metadata(path).map_err(|_| "native custody directory is unavailable")?;
    if !meta.is_dir()
        || meta.uid() != uid()
        || meta.mode() & 0o022 != 0
        || (private && meta.mode() & 0o777 != 0o700)
    {
        return Err("native custody directory must be owned, private and not writable by others");
    }
    Ok(identity(&meta))
}

pub(super) fn read_profile(app_data: &Path) -> GuardResult<(Profile, [u8; 32], FileIdentity)> {
    directory(app_data, false)?;
    let root = app_data.join("local-swap-engine");
    let root_id = directory(&root, true)?;
    let path = root.join("active-case.json");
    let bytes = read_private_file(&path, PROFILE_LIMIT)?;
    let digest = Sha256::digest(&bytes).into();
    let profile = serde_json::from_slice(&bytes)
        .map_err(|_| "native active-case profile has missing, unknown or invalid fields")?;
    if directory(&root, true)? != root_id {
        return Err("native custody directory changed during profile read");
    }
    Ok((profile, digest, root_id))
}

pub(super) fn read_private_file(path: &Path, limit: u64) -> GuardResult<Vec<u8>> {
    no_symlink_components(path)?;
    let before = fs::symlink_metadata(path).map_err(|_| "reviewed native file is missing")?;
    if !before.is_file()
        || before.file_type().is_symlink()
        || before.uid() != uid()
        || before.mode() & 0o777 != 0o600
        || before.nlink() != 1
        || before.len() > limit
    {
        return Err("native file must be owned, bounded, mode-0600 and regular");
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| "native active-case profile cannot be opened safely")?;
    let opened = file
        .metadata()
        .map_err(|_| "native active-case profile metadata is unavailable")?;
    if identity(&before) != identity(&opened)
        || opened.uid() != uid()
        || opened.nlink() != 1
        || opened.mode() & 0o777 != 0o600
    {
        return Err("native active-case profile changed while opening");
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "native active-case profile read failed")?;
    if bytes.len() as u64 > limit {
        return Err("native active-case profile exceeds its bound");
    }
    Ok(bytes)
}

/// Only the already-enrolled Keychain entry carries these bytes. No serializer,
/// Debug implementation or field is exposed outside the native module.
pub(super) struct Secrets {
    pub(super) password: Zeroizing<Vec<u8>>,
    pub(super) journal_key: Zeroizing<[u8; 32]>,
}

pub(super) fn parse_seal(
    blob: Zeroizing<Vec<u8>>,
    profile_hash: [u8; 32],
    profile: &Profile,
) -> Result<Secrets> {
    let start = SEAL_MAGIC.len();
    let header = start + 32 * 4 + 2;
    if blob.len() < header
        || blob.len() > header + 1024
        || !blob.starts_with(SEAL_MAGIC)
        || blob[start..start + 32] != profile_hash
        || blob[start + 32..start + 64] != profile.admission.evidence_digest
        || blob[start + 64..start + 96] != profile.mandate.case_id
    {
        return Err(
            "native Keychain seal does not bind this exact profile, review and case".into(),
        );
    }
    let size = usize::from(u16::from_be_bytes([blob[header - 2], blob[header - 1]]));
    if size == 0 || size > 1024 || blob.len() != header + size {
        return Err("native Keychain seal has an invalid bounded credential frame".into());
    }
    let mut journal_key = Zeroizing::new([0; 32]);
    journal_key.copy_from_slice(&blob[start + 96..start + 128]);
    if *journal_key == [0; 32] {
        return Err("native Keychain journal key is unknown".into());
    }
    Ok(Secrets {
        password: Zeroizing::new(blob[header..].to_vec()),
        journal_key,
    })
}

pub(super) fn load_secrets(profile_hash: [u8; 32], profile: &Profile) -> Result<Secrets> {
    let blob = keychain_blob(&profile.keychain_account())?
        .ok_or("native enrolled Keychain entry is missing")?;
    parse_seal(blob, profile_hash, profile)
}

pub(super) fn keychain_blob(account: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
    let service = crate::application::keychain_service()?;
    let mut options =
        security_framework::passwords::PasswordOptions::new_generic_password(&service, account);
    options.set_access_synchronized(Some(false));
    match security_framework::passwords::generic_password(options) {
        Ok(blob) => Ok(Some(Zeroizing::new(blob))),
        // errSecItemNotFound, distinct from denied or uncertain access.
        Err(error) if error.code() == -25300 => Ok(None),
        Err(error) => Err(format!(
            "native enrolled Keychain entry is unavailable (OS status {})",
            error.code()
        )),
    }
}

#[cfg(feature = "local-swap-enrollment")]
pub(super) fn encode_seal(
    profile_hash: [u8; 32],
    profile: &Profile,
    secrets: &Secrets,
) -> Result<Zeroizing<Vec<u8>>> {
    drop(
        basicswap_desktop_engine::Credentials::from_password(secrets.password.clone())
            .map_err(|error| error.to_string())?,
    );
    if *secrets.journal_key == [0; 32] {
        return Err("native journal key is unknown".into());
    }
    let mut blob = Zeroizing::new(Vec::with_capacity(
        SEAL_MAGIC.len() + 130 + secrets.password.len(),
    ));
    blob.extend_from_slice(SEAL_MAGIC);
    blob.extend_from_slice(&profile_hash);
    blob.extend_from_slice(&profile.admission.evidence_digest);
    blob.extend_from_slice(&profile.mandate.case_id);
    blob.extend_from_slice(&secrets.journal_key[..]);
    blob.extend_from_slice(&(secrets.password.len() as u16).to_be_bytes());
    blob.extend_from_slice(&secrets.password);
    Ok(blob)
}

pub(super) fn process_info(pid: i32) -> GuardResult<libc::proc_bsdinfo> {
    if pid <= 0 {
        return Err("reviewed engine PID is missing");
    }
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    // libproc writes only the fixed public BSD process record. Never request
    // KERN_PROCARGS, environment, task memory or a process command line.
    let size = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            std::mem::size_of::<libc::proc_bsdinfo>() as i32,
        )
    };
    if size != std::mem::size_of::<libc::proc_bsdinfo>() as i32 {
        return Err("reviewed engine process is absent or cannot be inspected");
    }
    Ok(unsafe { info.assume_init() })
}

pub(super) fn check_process(expected: &ProcessIdentity) -> GuardResult<()> {
    let first = process_info(expected.pid)?;
    check_process_record(expected, &first)?;
    let mut bytes = [0u8; 4096];
    let len =
        unsafe { libc::proc_pidpath(expected.pid, bytes.as_mut_ptr().cast(), bytes.len() as u32) };
    if len <= 0 || len as usize >= bytes.len() {
        return Err("reviewed engine executable identity is unavailable");
    }
    let path_bytes = bytes
        .split(|b| *b == 0)
        .next()
        .ok_or("reviewed engine executable path is invalid")?;
    let actual = std::str::from_utf8(path_bytes)
        .map_err(|_| "reviewed engine executable path is not UTF-8")?;
    if expected.executable != Path::new(actual) {
        return Err("reviewed engine executable path differs");
    }
    no_symlink_components(&expected.executable)?;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK)
        .open(&expected.executable)
        .map_err(|_| "reviewed engine executable cannot be read")?;
    let meta = file
        .metadata()
        .map_err(|_| "reviewed engine executable metadata is unavailable")?;
    if !meta.is_file()
        || meta.len() > 128 * 1024 * 1024
        || meta.mode() & 0o022 != 0
        || ![0, uid()].contains(&meta.uid())
    {
        return Err("reviewed engine executable ownership, mode or size is invalid");
    }
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 8192];
    let mut total = 0usize;
    let mut file = file;
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| "reviewed engine executable hash read failed")?;
        if n == 0 {
            break;
        }
        total += n;
        if total > 128 * 1024 * 1024 {
            return Err("reviewed engine executable exceeds its bound");
        }
        hash.update(&buffer[..n]);
    }
    if <[u8; 32]>::from(hash.finalize()) != hash_id(&expected.executable_sha256)? {
        return Err("reviewed engine executable digest differs");
    }
    check_process_record(expected, &process_info(expected.pid)?)
}

pub(super) fn check_process_record(
    expected: &ProcessIdentity,
    record: &libc::proc_bsdinfo,
) -> GuardResult<()> {
    if expected.uid != uid()
        || record.pbi_uid != expected.uid
        || record.pbi_ruid != expected.uid
        || record.pbi_pid != expected.pid as u32
        || record.pbi_start_tvsec != expected.started_seconds
        || record.pbi_start_tvusec != expected.started_micros
        || expected.started_seconds == 0
        || expected.started_micros >= 1_000_000
        || !matches!(record.pbi_status, libc::SRUN | libc::SSLEEP)
    {
        return Err("reviewed engine owner, lifetime or running state differs");
    }
    Ok(())
}

pub(super) fn now() -> Result<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|v| v.as_secs())
        .map_err(|_| "native clock is before the Unix epoch".into())
}
