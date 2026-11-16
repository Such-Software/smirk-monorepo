//! The data directory: the wallet key, the harness configuration and the
//! current swap with its record, its state log and its auxiliary files.
//!
//! Every file is written to a temporary name, synced, renamed and then read
//! back and compared before the caller goes on (FSM-9, FSM-10). The state
//! log is append-only: one length-prefixed entry per state, each synced and
//! read back before any effect of that state is performed.
//!
//! REGTEST ONLY: secrets are stored in the clear with owner-only
//! permissions. A real wallet must encrypt them at rest (XMR-20).

use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

use eigenswap_core::{
    machine::{Progress, State, SwapRecord},
    persist::{decode_record, decode_state, encode_record, encode_state, PersistError},
};
use serde_json::Value;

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

fn sync_dir(path: &Path) {
    if let Some(parent) = path.parent() {
        if let Ok(dir) = File::open(parent) {
            let _ = dir.sync_all();
        }
    }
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
    sync_dir(path);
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

    fn log_entries(&self) -> Result<Vec<Vec<u8>>, StoreError> {
        let path = self.path("state.log");
        let mut bytes = Vec::new();
        match File::open(&path) {
            Ok(mut file) => {
                file.read_to_end(&mut bytes).map_err(io(&path))?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(io(&path)(error)),
        }
        let mut entries = Vec::new();
        let mut rest = bytes.as_slice();
        // A torn last entry (a crash in the middle of an append) is ignored:
        // the state before it is the durable one.
        while rest.len() >= 4 {
            let length = usize::try_from(u32::from_be_bytes([rest[0], rest[1], rest[2], rest[3]]))
                .unwrap_or(usize::MAX);
            if rest.len() - 4 < length {
                break;
            }
            entries.push(rest[4..4 + length].to_vec());
            rest = &rest[4 + length..];
        }
        Ok(entries)
    }

    /// Appends a state entry, syncs it and reads it back (FSM-10). An entry
    /// identical to the last one is already durable and is not repeated.
    pub fn append_state(&self, state: &State, progress: &Progress) -> Result<bool, StoreError> {
        let entry = encode_state(state, progress);
        if self.log_entries()?.last().map(Vec::as_slice) == Some(entry.as_slice()) {
            return Ok(false);
        }
        let path = self.path("state.log");
        let mut options = OpenOptions::new();
        options.append(true).create(true);
        owner_only(&mut options);
        let mut file = options.open(&path).map_err(io(&path))?;
        let length = u32::try_from(entry.len())
            .map_err(|_| StoreError::Unexpected("state entry too large".into()))?;
        let mut framed = length.to_be_bytes().to_vec();
        framed.extend_from_slice(&entry);
        file.write_all(&framed).map_err(io(&path))?;
        file.sync_all().map_err(io(&path))?;
        drop(file);
        sync_dir(&path);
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

    /// Number of entries in the state log.
    pub fn state_count(&self) -> Result<usize, StoreError> {
        Ok(self.log_entries()?.len())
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

        // Archiving moves the swap aside and never overwrites.
        let first = dir.archive(&root, "label").expect("moves");
        assert!(first.ends_with("archive/label") && !dir.exists());
        dir.create().expect("creates");
        let second = dir.archive(&root, "label").expect("moves");
        assert!(second.ends_with("archive/label-2"));
        let _ = fs::remove_dir_all(root);
    }
}
