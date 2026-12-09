//! The data directory: the wallet key, the harness configuration and the
//! current swap with its record, its state log and its auxiliary files.
//!
//! Every file is written to a temporary name, synced, renamed and then read
//! back and compared before the caller goes on (FSM-9, FSM-10). The state
//! log is append-only: one framed entry per state, each synced and read back
//! before any effect of that state is performed.
//!
//! RVW-21: the log starts with a version header, and every frame carries a
//! check of its length and a checksum of its entry. Only an incomplete last
//! frame is a torn write; it is truncated before the next append, and the
//! state before it is the durable one, because no effect of an unwritten
//! state was performed. Every other damage, including a complete last frame
//! whose checksum fails, is an error that names the cause, never a silent
//! return to an older state.
//!
//! REGTEST ONLY: secrets are stored in the clear with owner-only
//! permissions. A real wallet must encrypt them at rest (XMR-20).

use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

use eigenswap_core::{
    machine::{Progress, State, SwapRecord},
    persist::{decode_record, decode_state, encode_record, encode_state, PersistError},
};
use serde_json::Value;
use sha2::{Digest, Sha256, Sha512};
use zeroize::{Zeroize, Zeroizing};

/// The first bytes of a state log in the format this build writes.
const LOG_HEADER: &[u8; 8] = b"ESWLOG\x00\x02";
/// The same frame layout, with the committed checkpoint selected by frame count.
const SEALED_HEADER: &[u8; 8] = b"ESWLOG\x00\x03";
/// Length, length check and entry checksum.
const FRAME_HEAD: usize = 4 + 4 + 8;
/// The largest state entry accepted. The largest real one, a signed sweep
/// state, is a few kilobytes.
const MAX_ENTRY: usize = 1024 * 1024;

fn length_check(length: [u8; 4]) -> [u8; 4] {
    let digest = Sha256::new()
        .chain_update(b"eigenswap state log length")
        .chain_update(length)
        .finalize();
    [digest[0], digest[1], digest[2], digest[3]]
}

fn entry_checksum(entry: &[u8]) -> [u8; 8] {
    let digest = Sha256::new()
        .chain_update(b"eigenswap state log entry")
        .chain_update(entry)
        .finalize();
    let mut checksum = [0u8; 8];
    checksum.copy_from_slice(&digest[..8]);
    checksum
}

fn frame(entry: &[u8]) -> Result<Vec<u8>, StoreError> {
    if entry.len() > MAX_ENTRY {
        return Err(StoreError::Unexpected("state entry too large".into()));
    }
    let length = u32::try_from(entry.len())
        .map_err(|_| StoreError::Unexpected("state entry too large".into()))?
        .to_be_bytes();
    let mut framed = Vec::with_capacity(FRAME_HEAD + entry.len());
    framed.extend_from_slice(&length);
    framed.extend_from_slice(&length_check(length));
    framed.extend_from_slice(&entry_checksum(entry));
    framed.extend_from_slice(entry);
    Ok(framed)
}

/// The state log as read: its complete entries, and how many bytes of the
/// file they and the header take up. Bytes after that are a torn last frame.
struct ParsedLog {
    sealed: bool,
    entries: Vec<Vec<u8>>,
    valid_len: usize,
}

/// Parses a state log (RVW-21). `Err` carries the cause of damage.
fn parse_log(bytes: &[u8]) -> Result<ParsedLog, String> {
    if bytes.len() < LOG_HEADER.len() {
        // An empty log, or a header whose write was torn.
        return if LOG_HEADER.starts_with(bytes) {
            Ok(ParsedLog {
                sealed: false,
                entries: Vec::new(),
                valid_len: 0,
            })
        } else {
            Err("the file does not start with a state log header".into())
        };
    }
    if !bytes.starts_with(LOG_HEADER) && !bytes.starts_with(SEALED_HEADER) {
        return Err(
            "the header is not this build's state log format (an earlier build wrote it, or it is damaged)"
                .into(),
        );
    }
    let mut entries = Vec::new();
    let mut at = LOG_HEADER.len();
    while at < bytes.len() {
        let rest = &bytes[at..];
        if rest.len() < 8 {
            // The length and its check were not both written: torn.
            break;
        }
        let length = [rest[0], rest[1], rest[2], rest[3]];
        if rest[4..8] != length_check(length) {
            return Err(format!(
                "entry {} at byte {at}: its length does not pass its check",
                entries.len() + 1
            ));
        }
        let size = usize::try_from(u32::from_be_bytes(length)).unwrap_or(usize::MAX);
        if size > MAX_ENTRY {
            return Err(format!(
                "entry {} at byte {at}: a length of {size} bytes is beyond any state entry",
                entries.len() + 1
            ));
        }
        if rest.len() < FRAME_HEAD + size {
            // An intact length with an incomplete body: the last write was torn.
            break;
        }
        let entry = &rest[FRAME_HEAD..FRAME_HEAD + size];
        if rest[8..16] != entry_checksum(entry) {
            return Err(format!(
                "entry {} at byte {at}: its checksum fails",
                entries.len() + 1
            ));
        }
        entries.push(entry.to_vec());
        at += FRAME_HEAD + size;
    }
    Ok(ParsedLog {
        sealed: bytes.starts_with(SEALED_HEADER),
        entries,
        valid_len: at.min(bytes.len()),
    })
}

/// A failure of the data directory.
#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    /// A file operation failed.
    #[error("data directory: {path}: {source}")]
    Io {
        /// The file.
        path: PathBuf,
        /// The cause.
        source: std::io::Error,
    },
    /// What was read back is not what was written.
    #[error("data directory: {0} did not read back as written; nothing was done after this write")]
    ReadBackMismatch(PathBuf),
    /// Stored swap data did not decode.
    #[error("data directory: {path}: {source}")]
    Decode {
        /// The file.
        path: PathBuf,
        /// The codec's reason.
        source: PersistError,
    },
    /// A JSON file is malformed.
    #[error("data directory: {0} is not valid JSON")]
    Json(PathBuf),
    /// The directory is not in the state the command needs.
    #[error("{0}")]
    Unexpected(String),
    /// RVW-21: the state log is damaged somewhere other than a torn last
    /// write. Nothing is decided from it and nothing is appended to it.
    #[error("data directory: {path} is damaged: {reason}. The swap is not driven, archived or replaced; inspect it before doing anything else, since funds may be locked")]
    Damaged {
        /// The file.
        path: PathBuf,
        /// What is wrong, and where.
        reason: String,
    },
    /// RVW-22: another process holds the data directory.
    #[error("data directory {0} is in use by another eigenswap-regtest process; only one may drive it at a time")]
    InUse(PathBuf),
}

/// An exclusive hold on a data directory for the life of the process
/// (RVW-22). Released when dropped or when the process ends.
#[derive(Debug)]
pub struct DataDirLock {
    _file: File,
}

impl DataDirLock {
    /// Takes the lock, or refuses at once if another process holds it.
    pub fn acquire(data_dir: &Path) -> Result<Self, StoreError> {
        let path = data_dir.join(".lock");
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        owner_only(&mut options);
        let file = options.open(&path).map_err(io(&path))?;
        match file.try_lock() {
            Ok(()) => Ok(Self { _file: file }),
            Err(fs::TryLockError::WouldBlock) => Err(StoreError::InUse(data_dir.to_owned())),
            Err(fs::TryLockError::Error(source)) => Err(StoreError::Io { path, source }),
        }
    }
}

fn io(path: &Path) -> impl FnOnce(std::io::Error) -> StoreError + '_ {
    move |source| StoreError::Io {
        path: path.to_owned(),
        source,
    }
}

#[cfg(unix)]
fn owner_only(options: &mut OpenOptions) {
    use std::os::unix::fs::OpenOptionsExt;
    options.mode(0o600);
}

#[cfg(not(unix))]
fn owner_only(_options: &mut OpenOptions) {}

/// Creates a directory, and every missing parent, for the owner only
/// (RVW-25).
pub fn create_private_dir(path: &Path) -> Result<(), StoreError> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(io(path))
}

/// Opens a file for appending, created for the owner only (RVW-25).
pub fn append_private(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.append(true).create(true);
    owner_only(&mut options);
    options.open(path)
}

fn sync_dir(path: &Path) -> Result<(), StoreError> {
    if let Some(parent) = path.parent() {
        #[cfg(unix)]
        File::open(parent)
            .and_then(|dir| dir.sync_all())
            .map_err(io(parent))?;
    }
    Ok(())
}

/// Writes `bytes` to `path` atomically, then reads the file back and
/// requires the same bytes.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), StoreError> {
    let temporary = path.with_extension("tmp");
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    owner_only(&mut options);
    let mut file = options.open(&temporary).map_err(io(&temporary))?;
    file.write_all(bytes).map_err(io(&temporary))?;
    file.sync_all().map_err(io(&temporary))?;
    drop(file);
    fs::rename(&temporary, path).map_err(io(path))?;
    sync_dir(path)?;
    if fs::read(path).map_err(io(path))? != bytes {
        return Err(StoreError::ReadBackMismatch(path.to_owned()));
    }
    Ok(())
}

/// Reads a JSON file.
pub fn read_json(path: &Path) -> Result<Value, StoreError> {
    serde_json::from_slice(&fs::read(path).map_err(io(path))?)
        .map_err(|_| StoreError::Json(path.to_owned()))
}

/// Writes a JSON file atomically.
pub fn write_json(path: &Path, value: &Value) -> Result<(), StoreError> {
    write_atomic(path, format!("{value:#}\n").as_bytes())
}

/// The directory of the current swap.
#[derive(Clone, Debug)]
pub struct SwapDir {
    root: PathBuf,
}

impl SwapDir {
    /// The swap directory inside `data_dir`.
    #[must_use]
    pub fn in_data_dir(data_dir: &Path) -> Self {
        Self {
            root: data_dir.join("swap"),
        }
    }

    /// A file of the swap.
    #[must_use]
    pub fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    /// Whether a swap directory exists.
    #[must_use]
    pub fn exists(&self) -> bool {
        self.root.is_dir()
    }

    /// Creates the directory.
    pub fn create(&self) -> Result<(), StoreError> {
        create_private_dir(&self.root)
    }

    /// Moves the swap aside, into `archive/<label>`, so a new one can start.
    pub fn archive(&self, data_dir: &Path, label: &str) -> Result<PathBuf, StoreError> {
        let archive = data_dir.join("archive");
        create_private_dir(&archive)?;
        let mut target = archive.join(label);
        let mut suffix = 1;
        while target.exists() {
            suffix += 1;
            target = archive.join(format!("{label}-{suffix}"));
        }
        fs::rename(&self.root, &target).map_err(io(&target))?;
        Ok(target)
    }

    /// Writes the swap record and reads it back through the validating
    /// decoder, which completes every transaction the taker may need
    /// (FSM-9, SET-72 rule 3).
    pub fn write_record(&self, record: &SwapRecord) -> Result<(), StoreError> {
        let path = self.path("record.bin");
        write_atomic(&path, &encode_record(record))?;
        self.read_record().map(|_| ())
    }

    /// Loads the swap record.
    pub fn read_record(&self) -> Result<SwapRecord, StoreError> {
        let path = self.path("record.bin");
        let bytes = fs::read(&path).map_err(io(&path))?;
        decode_record(&bytes).map_err(|source| StoreError::Decode { path, source })
    }

    /// Reads and parses the state log: its entries and the length of its
    /// intact part. A missing log is an empty one.
    fn read_log(&self) -> Result<(ParsedLog, usize), StoreError> {
        let path = self.path("state.log");
        let mut bytes = Vec::new();
        match File::open(&path) {
            Ok(mut file) => {
                file.read_to_end(&mut bytes).map_err(io(&path))?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(io(&path)(error)),
        }
        let parsed = parse_log(&bytes).map_err(|reason| StoreError::Damaged {
            path: path.clone(),
            reason,
        })?;
        Ok((parsed, bytes.len()))
    }

    fn log_entries(&self) -> Result<Vec<Vec<u8>>, StoreError> {
        Ok(self.read_log()?.0.entries)
    }

    /// Any committed record, journal or checkpoint precludes automatic
    /// replacement, including when one component has been lost or damaged.
    #[must_use]
    pub fn has_record(&self) -> bool {
        [
            "record.bin",
            "state.log",
            "checkpoint-a.bin",
            "checkpoint-b.bin",
        ]
        .iter()
        .any(|name| !matches!(self.path(name).try_exists(), Ok(false)))
    }

    /// Appends a state entry, syncs it and reads it back (FSM-10). An entry
    /// identical to the last one is already durable and is not repeated.
    ///
    /// RVW-21: a torn last frame is cut off first, so the new entry never
    /// lands behind a partial one.
    pub fn append_state(&self, state: &State, progress: &Progress) -> Result<bool, StoreError> {
        self.append_frame(state, progress, false)
    }

    fn append_frame(
        &self,
        state: &State,
        progress: &Progress,
        sealed: bool,
    ) -> Result<bool, StoreError> {
        let entry = encode_state(state, progress);
        let (parsed, file_len) = self.read_log()?;
        if parsed.sealed != sealed {
            return Err(StoreError::Unexpected(
                "state log format does not match its checkpoint writer".into(),
            ));
        }
        if parsed.entries.last().map(Vec::as_slice) == Some(entry.as_slice()) {
            return Ok(false);
        }
        let path = self.path("state.log");
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(false);
        owner_only(&mut options);
        let mut file = options.open(&path).map_err(io(&path))?;
        // A torn header counts as no log at all.
        let keep = if parsed.valid_len < LOG_HEADER.len() {
            0
        } else {
            parsed.valid_len
        };
        if keep < file_len {
            let length = u64::try_from(keep)
                .map_err(|_| StoreError::Unexpected("state log too large".into()))?;
            file.set_len(length).map_err(io(&path))?;
            file.sync_all().map_err(io(&path))?;
        }
        let mut bytes = Vec::new();
        if keep == 0 {
            bytes.extend_from_slice(LOG_HEADER);
        }
        bytes.extend_from_slice(&frame(&entry)?);
        file.seek(SeekFrom::End(0)).map_err(io(&path))?;
        file.write_all(&bytes).map_err(io(&path))?;
        file.sync_all().map_err(io(&path))?;
        drop(file);
        sync_dir(&path)?;
        if self.log_entries()?.last().map(Vec::as_slice) != Some(entry.as_slice()) {
            return Err(StoreError::ReadBackMismatch(path));
        }
        Ok(true)
    }

    /// The last durable state, checked against the record.
    pub fn last_state(&self, record: &SwapRecord) -> Result<Option<(State, Progress)>, StoreError> {
        let path = self.path("state.log");
        self.log_entries()?
            .last()
            .map(|entry| {
                decode_state(entry, record).map_err(|source| StoreError::Decode { path, source })
            })
            .transpose()
    }

    /// Check a previously saved wallet position against this execution history.
    pub fn state_entry_matches(
        &self,
        count: usize,
        state: &State,
        progress: &Progress,
    ) -> Result<bool, StoreError> {
        let entries = self.log_entries()?;
        Ok(count
            .checked_sub(1)
            .and_then(|index| entries.get(index))
            .is_some_and(|entry| entry.as_slice() == encode_state(state, progress).as_slice()))
    }

    /// A two-slot authenticated execution checkpoint must already be enrolled
    /// before another wallet may save a recovery copy.
    pub fn authenticated_state_count(&self) -> Result<usize, StoreError> {
        let (log, _) = self.read_log()?;
        if !log.sealed || log.entries.is_empty() {
            return Err(StoreError::Unexpected(
                "No authenticated execution checkpoint is available.".into(),
            ));
        }
        Ok(log.entries.len())
    }

    /// Number of durable state entries.
    pub fn state_count(&self) -> Result<usize, StoreError> {
        Ok(self.log_entries()?.len())
    }
}

/// The log commits one of two encrypted slots by its durable frame count.
/// Preparing the other slot cannot overwrite the current committed position.
pub(crate) struct CheckpointJournal<'a> {
    dir: &'a SwapDir,
    record: &'a SwapRecord,
    wallet: [u8; 32],
    pub(crate) funding_script: Vec<u8>,
    key: Zeroizing<[u8; 32]>,
    entries: usize,
    last: Zeroizing<Vec<u8>>,
    archive: Vec<u8>,
}

impl<'a> CheckpointJournal<'a> {
    pub(crate) fn open(
        dir: &'a SwapDir,
        record: &'a SwapRecord,
        state: &State,
        progress: &Progress,
        enroll: bool,
    ) -> Result<Self, StoreError> {
        let log = dir.path("state.log");
        let bytes = Zeroizing::new(fs::read(&log).map_err(io(&log))?);
        let parsed = parse_log(&bytes).map_err(|reason| StoreError::Damaged {
            path: log.clone(),
            reason,
        })?;
        let current = encode_state(state, progress);
        if parsed.entries.last().map(Vec::as_slice) != Some(current.as_slice()) {
            return Err(StoreError::ReadBackMismatch(log));
        }
        // The local profile key seals the native journal, including when the
        // unlocked Desktop wallet signs the funding inputs separately.
        let data_dir = dir
            .root
            .parent()
            .ok_or_else(|| StoreError::Unexpected("swap directory has no parent".into()))?;
        let wallet = crate::commands::load_wallet(data_dir)
            .map_err(|e| StoreError::Unexpected(e.to_string()))?;
        if !wallet.owns_lock_inputs(record.signed_lock()) {
            return Err(StoreError::Unexpected(
                "the recorded lock inputs belong to a different wallet".into(),
            ));
        }
        let funding_script = wallet.script().to_vec();
        let mut digest = Sha512::new()
            .chain_update(b"Smirk/regtest/checkpoint-seed/v1")
            .chain_update(wallet.secret_bytes().as_slice())
            .finalize();
        let (wallet, key) =
            eigenswap_core::checkpoint::wallet_key(digest.as_ref(), record.swap_id());
        digest[..].zeroize();
        let mut journal = Self {
            dir,
            record,
            wallet,
            key,
            funding_script,
            entries: parsed.entries.len(),
            last: current,
            archive: Vec::new(),
        };
        let sealed = parsed.sealed;
        let path = journal.slot(journal.entries);
        // One prepared slot alongside v2 is possible if the process stopped
        // while enrolling. Two slots mean v3 had already committed.
        if !sealed
            && journal
                .slot(journal.entries + 1)
                .try_exists()
                .map_err(io(&log))?
        {
            return Err(StoreError::Damaged {
                path: log,
                reason: "legacy header conflicts with the stored encrypted checkpoints".into(),
            });
        }
        if sealed || path.try_exists().map_err(io(&path))? {
            let archive = Self::read_slot(&path)?;
            let (restored, s, p) =
                eigenswap_core::checkpoint::open(&wallet, record.swap_id(), &journal.key, &archive)
                    .map_err(|e| StoreError::Damaged {
                        path: path.clone(),
                        reason: e.to_string(),
                    })?;
            if encode_record(&restored) != encode_record(record)
                || encode_state(&s, &p) != journal.last
            {
                return Err(StoreError::ReadBackMismatch(path));
            }
            journal.archive = archive;
        } else if enroll {
            journal.archive = journal.write_slot(journal.entries, state, progress)?;
        }
        if !sealed && enroll {
            // Enroll a pre-checkpoint log only after the current slot is durable.
            let mut upgraded = bytes;
            upgraded[..SEALED_HEADER.len()].copy_from_slice(SEALED_HEADER);
            write_atomic(&log, &upgraded)?;
        }
        Ok(journal)
    }

    fn slot(&self, entries: usize) -> PathBuf {
        self.dir.path(if entries % 2 == 0 {
            "checkpoint-a.bin"
        } else {
            "checkpoint-b.bin"
        })
    }

    fn read_slot(path: &Path) -> Result<Vec<u8>, StoreError> {
        let mut bytes = Vec::new();
        File::open(path)
            .map_err(io(path))?
            .take(eigenswap_core::checkpoint::MAX_ARCHIVE as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(io(path))?;
        Ok(bytes)
    }

    fn write_slot(
        &self,
        entries: usize,
        state: &State,
        progress: &Progress,
    ) -> Result<Vec<u8>, StoreError> {
        let archive = eigenswap_core::checkpoint::seal(
            &self.wallet,
            &self.key,
            self.record,
            state,
            progress,
            &mut rand_core::OsRng,
        )
        .map_err(|e| StoreError::Unexpected(e.to_string()))?;
        write_atomic(&self.slot(entries), &archive)?;
        Ok(archive)
    }
}

impl crate::driver::Journal for CheckpointJournal<'_> {
    type Error = StoreError;
    fn funding_script(&self) -> Option<&[u8]> {
        Some(&self.funding_script)
    }
    fn persist(&mut self, state: &State, progress: &Progress) -> Result<(), StoreError> {
        // Repeated observations can release an effect without changing state.
        // Refuse if the committed files disappeared or changed while waiting.
        let (log, _) = self.dir.read_log()?;
        if !log.sealed
            || log.entries.len() != self.entries
            || log.entries.last().map(Vec::as_slice) != Some(self.last.as_slice())
        {
            return Err(StoreError::ReadBackMismatch(self.dir.path("state.log")));
        }
        let slot = self.slot(self.entries);
        if Self::read_slot(&slot)? != self.archive {
            return Err(StoreError::ReadBackMismatch(slot));
        }
        let next = encode_state(state, progress);
        if next != self.last {
            let count = self.entries + 1;
            let archive = self.write_slot(count, state, progress)?;
            if !self.dir.append_frame(state, progress, true)? {
                return Err(StoreError::ReadBackMismatch(self.dir.path("state.log")));
            }
            self.entries = count;
            self.last = next;
            self.archive = archive;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        // The system's temporary directory: nothing is left in the source tree.
        let path = std::env::temp_dir().join(format!(
            "eigenswap-regtest-store-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("creates");
        path
    }

    #[test]
    fn an_open_journal_rechecks_unchanged_state_before_releasing_effects() {
        use crate::driver::Journal;
        use eigenswap_core::{checkpoint, keys::SwapId};
        let archive =
            include_bytes!("../../eigenswap-core/tests/vectors/_codec/taker-checkpoint-v1.bin");
        let swap = SwapId::from_bytes(archive[40..56].try_into().unwrap());
        let (wallet, key) = checkpoint::wallet_key(&[0x38; 64], &swap);
        let (record, state, progress) = checkpoint::open(&wallet, &swap, &key, archive).unwrap();
        let root = scratch("unchanged-checkpoint");
        let dir = SwapDir::in_data_dir(&root);
        dir.create().unwrap();
        let last = encode_state(&state, &progress);
        let mut bytes = Zeroizing::new(SEALED_HEADER.to_vec());
        bytes.extend_from_slice(&frame(&last).unwrap());
        write_atomic(&dir.path("state.log"), &bytes).unwrap();
        let mut journal = CheckpointJournal {
            dir: &dir,
            record: &record,
            wallet,
            key,
            entries: 1,
            last,
            archive: archive.to_vec(),
            funding_script: Vec::new(),
        };
        let slot = journal.slot(1);
        write_atomic(&slot, archive).unwrap();
        journal.persist(&state, &progress).unwrap();
        assert_eq!(dir.state_count().unwrap(), 1);
        fs::write(&slot, &archive[..archive.len() - 1]).unwrap();
        assert!(journal.persist(&state, &progress).is_err());
        write_atomic(&slot, archive).unwrap();
        fs::write(dir.path("state.log"), SEALED_HEADER).unwrap();
        assert!(journal.persist(&state, &progress).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn one_process_at_a_time_drives_a_data_directory() {
        // RVW-22.
        let root = scratch("lock");
        let held = DataDirLock::acquire(&root).expect("free");
        assert!(matches!(
            DataDirLock::acquire(&root),
            Err(StoreError::InUse(_))
        ));
        drop(held);
        let _again = DataDirLock::acquire(&root).expect("released on drop");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn files_are_replaced_atomically_and_read_back() {
        let root = scratch("atomic");
        let path = root.join("value.json");
        write_json(&path, &serde_json::json!({"a": 1})).expect("writes");
        write_json(&path, &serde_json::json!({"a": 2})).expect("replaces");
        assert_eq!(read_json(&path).expect("reads")["a"], 2);
        assert!(
            !path.with_extension("tmp").exists(),
            "the temporary file is gone"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).expect("exists").permissions().mode();
            assert_eq!(mode & 0o077, 0, "owner only, mode {mode:o}");
        }
        assert!(matches!(
            read_json(&root.join("missing.json")),
            Err(StoreError::Io { .. })
        ));
        fs::write(&path, b"{").expect("writes");
        assert!(matches!(read_json(&path), Err(StoreError::Json(_))));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn the_state_log_appends_reads_back_and_ignores_a_torn_tail() {
        let root = scratch("log");
        let dir = SwapDir::in_data_dir(&root);
        dir.create().expect("creates");
        assert_eq!(dir.state_count().expect("empty"), 0);
        let progress = Progress::default();
        assert!(dir
            .append_state(&State::BtcLocked, &progress)
            .expect("appends"));
        // The same entry again is already durable.
        assert!(!dir
            .append_state(&State::BtcLocked, &progress)
            .expect("no change"));
        assert!(dir
            .append_state(&State::WaitCancel, &progress)
            .expect("appends"));
        assert_eq!(dir.state_count().expect("readable"), 2);

        // A crash in the middle of an append leaves a partial entry: the
        // last complete one stays the durable state.
        let path = dir.path("state.log");
        let mut file = OpenOptions::new().append(true).open(&path).expect("opens");
        file.write_all(&[0, 0, 0, 40, 1, 2, 3]).expect("writes");
        drop(file);
        assert_eq!(dir.state_count().expect("readable"), 2);
        let entries = dir.log_entries().expect("readable");
        assert_eq!(
            entries[1],
            encode_state(&State::WaitCancel, &progress).to_vec()
        );

        // RVW-21: the next append cuts the torn frame off first, so the new
        // entry is read back as the last one and nothing is lost.
        assert!(dir
            .append_state(&State::CancelDue, &progress)
            .expect("appends after a torn write"));
        let entries = dir.log_entries().expect("readable");
        assert_eq!(entries.len(), 3);
        assert_eq!(
            entries[2],
            encode_state(&State::CancelDue, &progress).to_vec()
        );

        // Damage that is not a torn last write is an error that names
        // where it is, whether in the middle or in a complete last frame.
        let intact = fs::read(&path).expect("reads");
        let first_body = LOG_HEADER.len() + FRAME_HEAD;
        for (at, what) in [
            (first_body, "checksum"),
            (intact.len() - 1, "checksum"),
            (LOG_HEADER.len() + 1, "length"),
            (0, "header"),
        ] {
            let mut damaged = intact.clone();
            damaged[at] ^= 0x01;
            fs::write(&path, &damaged).expect("writes");
            let error = dir.state_count().unwrap_err();
            assert!(
                matches!(&error, StoreError::Damaged { reason, .. } if reason.contains(what)),
                "byte {at}: {error}"
            );
            // Nothing is appended behind damage.
            assert!(dir.append_state(&State::WaitCancel, &progress).is_err());
            assert_eq!(fs::read(&path).expect("reads"), damaged);
        }
        // A log without the header, as an earlier build wrote it.
        fs::write(&path, &intact[LOG_HEADER.len()..]).expect("writes");
        assert!(matches!(dir.state_count(), Err(StoreError::Damaged { .. })));
        // A torn header is an empty log.
        fs::write(&path, &LOG_HEADER[..3]).expect("writes");
        assert_eq!(dir.state_count().expect("empty"), 0);
        assert!(dir
            .append_state(&State::BtcLocked, &progress)
            .expect("appends"));
        assert_eq!(dir.state_count().expect("readable"), 1);

        // Archiving moves the swap aside and never overwrites.
        let first = dir.archive(&root, "label").expect("moves");
        assert!(first.ends_with("archive/label") && !dir.exists());
        dir.create().expect("creates");
        let second = dir.archive(&root, "label").expect("moves");
        assert!(second.ends_with("archive/label-2"));
        let _ = fs::remove_dir_all(root);
    }
}
