//! Unix checkpoint adapter with an exclusive lifetime lease and durable rename.
use super::{
    outbox::{CheckpointStore, MAX_CHECKPOINT_BYTES},
    Error, Result,
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

/// The caller creates a dedicated mode-0700 directory under a trusted parent.
/// All users of this directory must honor the lock. Keep the directory in place
/// for the lease lifetime; deleting/replacing it invalidates filesystem locking.
pub struct FileStore {
    directory: PathBuf,
    _lease: File,
}
impl FileStore {
    pub fn open(directory: &Path) -> Result<Self> {
        let metadata = fs::symlink_metadata(directory)
            .map_err(|_| Error("outbox directory is unavailable"))?;
        if !metadata.is_dir() || metadata.permissions().mode() & 0o777 != 0o700 {
            return Err(Error("outbox requires a private mode-0700 directory"));
        }
        let directory = fs::canonicalize(directory)
            .map_err(|_| Error("outbox directory cannot be resolved"))?;
        let path = directory.join("lock");
        validate_file(&path)?;
        let lease = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(&path)
            .map_err(|_| Error("outbox lock cannot be opened"))?;
        lease
            .try_lock()
            .map_err(|_| Error("outbox is already open or locking is unavailable"))?;
        Ok(Self {
            directory,
            _lease: lease,
        })
    }
}
fn validate_file(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta)
            if meta.is_file()
                && meta.nlink() == 1
                && meta.permissions().mode() & 0o777 == 0o600 =>
        {
            Ok(())
        }
        Ok(_) => Err(Error(
            "outbox file must be private, regular and unlinked elsewhere",
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(Error("outbox file metadata is unavailable")),
    }
}
impl CheckpointStore for FileStore {
    async fn load(&mut self) -> Result<Option<Vec<u8>>> {
        let path = self.directory.join("checkpoint");
        validate_file(&path)?;
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Error("outbox checkpoint cannot be read")),
        };
        let mut bytes = Vec::new();
        file.take(u64::try_from(MAX_CHECKPOINT_BYTES).expect("checkpoint bound fits u64") + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| Error("outbox checkpoint read failed"))?;
        if bytes.len() > MAX_CHECKPOINT_BYTES {
            return Err(Error("outbox checkpoint exceeds size limit"));
        }
        Ok(Some(bytes))
    }
    async fn replace(&mut self, expected: Option<[u8; 32]>, ciphertext: &[u8]) -> Result<()> {
        if ciphertext.len() > MAX_CHECKPOINT_BYTES {
            return Err(Error("outbox checkpoint exceeds size limit"));
        }
        let current = self.load().await?;
        let revision = current
            .as_ref()
            .map(|bytes| <[u8; 32]>::from(Sha256::digest(bytes)));
        if revision != expected {
            return Err(Error("outbox checkpoint changed; reload required"));
        }
        let temporary = self.directory.join("pending");
        validate_file(&temporary)?;
        // A crash before rename may leave encrypted pending bytes. The committed
        // checkpoint remains authoritative; the next writer replaces the residue.
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&temporary)
            .map_err(|_| Error("outbox pending file cannot be opened"))?;
        file.write_all(ciphertext)
            .map_err(|_| Error("outbox checkpoint write failed"))?;
        file.sync_all()
            .map_err(|_| Error("outbox checkpoint sync failed"))?;
        fs::rename(&temporary, self.directory.join("checkpoint"))
            .map_err(|_| Error("outbox checkpoint rename failed"))?;
        File::open(&self.directory)
            .and_then(|directory| directory.sync_all())
            .map_err(|_| Error("outbox directory sync failed"))
    }
}
