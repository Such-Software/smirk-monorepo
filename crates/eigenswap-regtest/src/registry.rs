//! The durable registry of swap identifiers (RVW-17, XMR-16, SET-79).
//!
//! One file in the data directory, outside the directory of the current
//! swap, so that archiving a swap never forgets its identifier. Each line
//! is one identifier in hexadecimal. An identifier is appended, synced and
//! read back before `eigenswap-core` hands out the reservation that the
//! terms of an attempt need, so every identifier is on disk before the
//! first setup message that carries it, whether or not the attempt
//! succeeds.
//!
//! The registry fails closed: a file that cannot be read, or that holds a
//! line this module did not write, is an error and not "never seen".
//!
//! REGTEST ONLY, like the rest of the data directory. It covers one data
//! directory on one device. A wallet that derives `b` and `s_b` from a seed
//! needs an answer that holds across every device and restore of that seed
//! (XMR-16), which no local file can give.

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use eigenswap_core::{
    keys::SwapId,
    setup::{RegistryAnswer, SwapIdRegistry},
};

use crate::{hex, store::append_private};

/// The file name of the registry inside the data directory.
pub const REGISTRY_FILE: &str = "swap-ids.log";

/// Why the registry could not answer.
#[derive(Debug, thiserror::Error)]
pub enum RegistryError {
    /// The file could not be read, written or synced.
    #[error("swap identifier registry {path}: {source}")]
    Io {
        /// The registry file.
        path: PathBuf,
        /// The cause.
        source: std::io::Error,
    },
    /// The file holds something that is not a list of identifiers.
    #[error("swap identifier registry {path}: line {line} is not a swap identifier; the file is damaged and no identifier can be shown to be new")]
    Damaged {
        /// The registry file.
        path: PathBuf,
        /// The line, counted from one.
        line: usize,
    },
    /// An identifier was appended and is not there when the file is read again.
    #[error(
        "swap identifier registry {path}: the identifier did not read back after it was written"
    )]
    NotReadBack {
        /// The registry file.
        path: PathBuf,
    },
}

/// A file-backed registry of every swap identifier this data directory used.
#[derive(Clone, Debug)]
pub struct FileRegistry {
    path: PathBuf,
}

impl FileRegistry {
    /// The registry of a data directory.
    #[must_use]
    pub fn in_data_dir(data_dir: &Path) -> Self {
        Self {
            path: data_dir.join(REGISTRY_FILE),
        }
    }

    /// The registry file.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    fn io(&self, source: std::io::Error) -> RegistryError {
        RegistryError::Io {
            path: self.path.clone(),
            source,
        }
    }

    /// Every identifier on file. A missing file is an empty registry; any
    /// other failure to read, and any foreign line, is an error.
    pub fn identifiers(&self) -> Result<Vec<SwapId>, RegistryError> {
        let text = match fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(self.io(error)),
        };
        text.lines()
            .enumerate()
            .map(|(index, line)| {
                hex::decode_array::<16>(line)
                    .map(SwapId::from_bytes)
                    .ok_or_else(|| RegistryError::Damaged {
                        path: self.path.clone(),
                        line: index + 1,
                    })
            })
            .collect()
    }
}

impl SwapIdRegistry for FileRegistry {
    type Error = RegistryError;

    fn record(&mut self, swap_id: &SwapId) -> Result<RegistryAnswer, Self::Error> {
        if self.identifiers()?.contains(swap_id) {
            return Ok(RegistryAnswer::SeenBefore);
        }
        let mut file = append_private(&self.path).map_err(|error| self.io(error))?;
        file.write_all(format!("{}\n", hex::encode(swap_id.as_bytes())).as_bytes())
            .map_err(|error| self.io(error))?;
        file.sync_all().map_err(|error| self.io(error))?;
        drop(file);
        if let Some(parent) = self.path.parent() {
            // The directory entry of a new file is part of what must survive.
            if let Ok(dir) = fs::File::open(parent) {
                dir.sync_all().map_err(|error| self.io(error))?;
            }
        }
        // "Recorded" means it reads back.
        if self.identifiers()?.contains(swap_id) {
            Ok(RegistryAnswer::RecordedNew)
        } else {
            Err(RegistryError::NotReadBack {
                path: self.path.clone(),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use eigenswap_core::setup::{ReservedSwapId, SetupRefusal};

    use super::*;

    fn data_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "eigenswap-registry-{name}-{}-{}",
            std::process::id(),
            crate::log::now_secs()
        ));
        let _ = fs::remove_dir_all(&dir);
        crate::store::create_private_dir(&dir).expect("a directory");
        dir
    }

    #[test]
    fn an_identifier_is_new_once_and_the_answer_survives_a_restart() {
        // RVW-17, XMR-16.
        let dir = data_dir("once");
        let (first, second) = (SwapId::from_bytes([1; 16]), SwapId::from_bytes([2; 16]));
        let mut registry = FileRegistry::in_data_dir(&dir);
        assert_eq!(
            registry.record(&first).expect("stored"),
            RegistryAnswer::RecordedNew
        );
        assert_eq!(
            registry.record(&first).expect("read"),
            RegistryAnswer::SeenBefore
        );
        assert_eq!(
            registry.record(&second).expect("stored"),
            RegistryAnswer::RecordedNew
        );
        // Another process, later: the answer comes from the file.
        let mut reopened = FileRegistry::in_data_dir(&dir);
        assert_eq!(
            reopened.record(&first).expect("read"),
            RegistryAnswer::SeenBefore
        );
        assert_eq!(reopened.identifiers().expect("read"), vec![first, second]);
        // The core turns "seen before" into a refusal; a reservation whose
        // attempt never happened stays recorded all the same.
        assert_eq!(
            ReservedSwapId::reserve(&mut reopened, second).unwrap_err(),
            SetupRefusal::SwapIdReused
        );
        let third = SwapId::from_bytes([3; 16]);
        let reservation = ReservedSwapId::reserve(&mut reopened, third).expect("new");
        assert_eq!(reservation.swap_id(), &third);
        assert!(reopened.identifiers().expect("read").contains(&third));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(registry.path())
                .expect("exists")
                .permissions()
                .mode();
            assert_eq!(mode & 0o077, 0, "RVW-25: owner only, got {mode:o}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_registry_that_cannot_answer_fails_closed() {
        // RVW-17: unreadable or damaged storage is never "not seen".
        let dir = data_dir("closed");
        let mut registry = FileRegistry::in_data_dir(&dir);
        let id = SwapId::from_bytes([7; 16]);
        fs::write(registry.path(), "not an identifier\n").expect("written");
        assert!(matches!(
            registry.record(&id).unwrap_err(),
            RegistryError::Damaged { line: 1, .. }
        ));
        assert!(matches!(
            ReservedSwapId::reserve(&mut registry, id).unwrap_err(),
            SetupRefusal::SwapIdRegistryUnavailable(_)
        ));
        // A truncated last line is damage too, not an empty registry.
        fs::write(registry.path(), format!("{}\n0707", hex::encode(&[7; 16]))).expect("written");
        assert!(matches!(
            registry.record(&id).unwrap_err(),
            RegistryError::Damaged { line: 2, .. }
        ));
        // A path that cannot be read as a file.
        fs::remove_file(registry.path()).expect("removed");
        fs::create_dir(registry.path()).expect("a directory in the way");
        assert!(matches!(
            registry.record(&id).unwrap_err(),
            RegistryError::Io { .. }
        ));
        let _ = fs::remove_dir_all(&dir);
    }
}
