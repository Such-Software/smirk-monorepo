//! Session-only grant to mirror authenticated, insert-only eigenswap checkpoints.
use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderStatus {
    enabled: bool,
    needs_attention: bool,
}

#[cfg(all(test, target_os = "macos", feature = "private-transport"))]
pub(super) use mac::attach_fixture;
#[cfg(target_os = "macos")]
pub(super) use mac::Folder;
#[cfg(target_os = "macos")]
pub(super) fn disconnect(state: &mut State) {
    state.folder_revision = state.folder_revision.wrapping_add(1);
    if let Some(folder) = state.folder.take() {
        folder.revoke();
    }
}

#[tauri::command]
pub async fn smirk_eigenswap_backup_folder(
    webview: tauri::Webview,
    store: tauri::State<'_, Arc<WalletStore>>,
    action: String,
    fingerprint: String,
) -> Result<FolderStatus> {
    caller(&webview)?;
    #[cfg(target_os = "macos")]
    return mac::command(&webview, store.inner(), &action, &fingerprint).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (store, action, fingerprint);
        Err(fail("eigenswap-backup-folder-unavailable"))
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use crate::wallet_store::portable::MAX_EXECUTION_BACKUP;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use eigenswap_core::checkpoint::MAX_ARCHIVE;
    use sha2::{Digest, Sha256};
    use std::{
        ffi::{CStr, CString},
        fs::{File, OpenOptions},
        io::{Read, Write},
        os::unix::{
            fs::{MetadataExt, OpenOptionsExt},
            io::{AsRawFd, FromRawFd},
        },
        sync::atomic::{AtomicBool, Ordering},
    };

    const SLOTS: usize = 32;

    pub(in crate::wallet_store) struct Folder {
        directory: File,
        path: PathBuf,
        prefix: String,
        active: AtomicBool,
        publication: Mutex<()>,
        attention: AtomicBool,
        writing: Mutex<()>,
    }

    impl Folder {
        fn open(path: &Path, wallet: &str) -> Result<Self> {
            if !path.is_absolute()
                || std::fs::symlink_metadata(path)
                    .map_err(|e| io("backup-folder-open", e))?
                    .file_type()
                    .is_symlink()
            {
                return Err(fail("backup-folder-directory-required"));
            }
            let path = path
                .canonicalize()
                .map_err(|e| io("backup-folder-open", e))?;
            let directory = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
                .open(&path)
                .map_err(|e| io("backup-folder-open", e))?;
            Ok(Self {
                directory,
                path,
                prefix: format!(
                    "smirk-eigenswap-{}",
                    hex::encode(&Sha256::digest(wallet.as_bytes())[..12])
                ),
                active: AtomicBool::new(true),
                publication: Mutex::new(()),
                attention: AtomicBool::new(false),
                writing: Mutex::new(()),
            })
        }

        pub(super) fn revoke(&self) {
            self.active.store(false, Ordering::Release);
            // Join only the final exclusive rename, not cloud reads or file synchronization.
            drop(
                self.publication
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()),
            );
        }
        fn current(&self) -> Result<()> {
            if !self.active.load(Ordering::Acquire) {
                return Err(fail("backup-folder-disconnected"));
            }
            let held = self
                .directory
                .metadata()
                .map_err(|e| io("backup-folder-changed", e))?;
            let named = std::fs::symlink_metadata(&self.path)
                .map_err(|e| io("backup-folder-changed", e))?;
            if !named.is_dir() || (held.dev(), held.ino()) != (named.dev(), named.ino()) {
                return Err(fail("backup-folder-changed"));
            }
            Ok(())
        }

        fn open_at(&self, name: &CStr, flags: i32) -> std::io::Result<File> {
            let fd = unsafe {
                libc::openat(
                    self.directory.as_raw_fd(),
                    name.as_ptr(),
                    flags | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
                    0o600,
                )
            };
            if fd < 0 {
                Err(std::io::Error::last_os_error())
            } else {
                Ok(unsafe { File::from_raw_fd(fd) })
            }
        }

        // Only regular, single-link numbered files in this wallet's namespace can be read.
        fn matches(&self, name: &CStr, archive: &[u8]) -> Result<Option<bool>> {
            let mut file = match self.open_at(name, libc::O_RDONLY) {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(io("backup-folder-readback", e)),
            };
            let meta = file
                .metadata()
                .map_err(|e| io("backup-folder-readback", e))?;
            if !meta.is_file() || meta.nlink() != 1 || meta.uid() != unsafe { libc::geteuid() } {
                return Err(fail("backup-folder-foreign-entry"));
            }
            if meta.len() != archive.len() as u64 {
                return Ok(Some(false));
            }
            // Compare the public wallet/swap header first. Equal-sized files for
            // other swaps need only that header, even on a synced mount.
            let (header, body) = archive.split_at(archive.len().min(56));
            let mut scratch = [0u8; 8192];
            for chunk in std::iter::once(header).chain(body.chunks(scratch.len())) {
                file.read_exact(&mut scratch[..chunk.len()])
                    .map_err(|e| io("backup-folder-readback", e))?;
                if &scratch[..chunk.len()] != chunk {
                    return Ok(Some(false));
                }
            }
            let reopened = self
                .open_at(name, libc::O_RDONLY)
                .and_then(|file| file.metadata())
                .map_err(|e| io("backup-folder-readback", e))?;
            if (
                meta.dev(),
                meta.ino(),
                meta.mtime(),
                meta.mtime_nsec(),
                meta.ctime(),
                meta.ctime_nsec(),
            ) != (
                reopened.dev(),
                reopened.ino(),
                reopened.mtime(),
                reopened.mtime_nsec(),
                reopened.ctime(),
                reopened.ctime_nsec(),
            ) {
                return Err(fail("backup-folder-entry-changed"));
            }
            Ok(Some(true))
        }

        fn publish(&self, archive: &[u8]) -> Result<()> {
            let _serial = self
                .writing
                .lock()
                .map_err(|_| fail("backup-folder-lock"))?;
            self.current()?;
            if archive.is_empty() || archive.len() > MAX_EXECUTION_BACKUP {
                return Err(fail("backup-folder-size"));
            }
            let mut available = None;
            for i in 1..=SLOTS {
                let name = CString::new(format!("{}-{i:02}.eigenswap", self.prefix)).unwrap();
                match self.matches(&name, archive)? {
                    Some(true) => return self.current(),
                    None if available.is_none() => available = Some(name),
                    _ => {}
                }
            }
            // Preserve numbered archives. Beyond them use immutable content
            // names so an active swap never runs out of revisions.
            let digest_name = CString::new(format!("{}-{}.eigenswap", self.prefix,
                hex::encode(Sha256::digest(archive)))).map_err(|_| fail("backup-folder-name"))?;
            match self.matches(&digest_name, archive)? {
                Some(true) => return self.current(),
                Some(false) => return Err(fail("backup-folder-entry-changed")),
                None => {}
            }
            let name = available.unwrap_or(digest_name);
            let mut random = [0u8; 16];
            OsRng
                .try_fill_bytes(&mut random)
                .map_err(|_| fail("backup-folder-entropy"))?;
            let temp = CString::new(format!(".smirk-{}.partial", hex::encode(random))).unwrap();
            let dir = self.directory.as_raw_fd();
            let mut writer = self
                .open_at(&temp, libc::O_CREAT | libc::O_EXCL | libc::O_WRONLY)
                .map_err(|e| io("backup-folder-create", e))?;
            let outcome = (|| {
                writer
                    .write_all(archive)
                    .and_then(|_| writer.sync_all())
                    .map_err(|e| io("backup-folder-write", e))?;
                {
                    let _publication = self
                        .publication
                        .lock()
                        .map_err(|_| fail("backup-folder-lock"))?;
                    self.current()?;
                    // Darwin's exclusive rename publishes complete bytes without replacing an earlier version.
                    if unsafe {
                        libc::renameatx_np(
                            dir,
                            temp.as_ptr(),
                            dir,
                            name.as_ptr(),
                            libc::RENAME_EXCL,
                        )
                    } != 0
                    {
                        return Err(io("backup-folder-publish", std::io::Error::last_os_error()));
                    }
                }
                self.directory
                    .sync_all()
                    .map_err(|e| io("backup-folder-sync", e))?;
                if self.matches(&name, archive)? != Some(true) {
                    return Err(fail("backup-folder-readback"));
                }
                self.current()
            })();
            if outcome.is_err() {
                unsafe { libc::unlinkat(dir, temp.as_ptr(), 0) };
            }
            outcome
        }
        pub(in crate::wallet_store) fn mark_incomplete(&self) {
            self.attention.store(true, Ordering::Release);
        }

        pub(in crate::wallet_store) fn copy_one(&self, archive: &[u8]) {
            if self.publish(archive).is_err() {
                self.mark_incomplete();
            }
        }
    }

    fn wallet<'a>(
        store: &'a WalletStore,
        fingerprint: &str,
    ) -> Result<std::sync::MutexGuard<'a, State>> {
        let mut state = store.locked()?;
        state.current()?;
        if fingerprint.len() != 64
            || !fingerprint
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || state
                .values
                .get(HEADER_KEY)
                .and_then(|v| v.get("fingerprint"))
                .and_then(Value::as_str)
                != Some(fingerprint)
        {
            return Err(fail("eigenswap-wallet-changed"));
        }
        Ok(state)
    }

    fn status(state: &State) -> FolderStatus {
        FolderStatus {
            enabled: state.folder.is_some(),
            needs_attention: state
                .folder
                .as_ref()
                .is_some_and(|f| f.attention.load(Ordering::Acquire)),
        }
    }

    #[cfg(all(test, feature = "private-transport"))]
    pub(in crate::wallet_store) fn attach_fixture(store: &WalletStore, dir: &Path, fp: &str) {
        std::fs::create_dir(dir).unwrap();
        let (epoch, revision) = {
            let s = store.locked().unwrap();
            (s.header_epoch, s.folder_revision)
        };
        let grant = Arc::new(Folder::open(dir, fp).unwrap());
        let result = replay(store, fp, epoch, revision, Some(grant)).unwrap();
        assert!(result.enabled && !result.needs_attention);
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::unix::fs::{symlink, PermissionsExt};

        const ARCHIVE: &[u8] = include_bytes!(
            "../../../../../crates/eigenswap-core/tests/vectors/_codec/taker-checkpoint-v1.bin"
        );

        #[test]
        fn immutable_slots_survive_retry_holes_and_capacity() {
            let tmp = tempfile::tempdir().unwrap();
            let folder = Folder::open(tmp.path(), "fixture").unwrap();
            for i in 0..SLOTS {
                folder.publish(&[i as u8]).unwrap();
            }
            folder.publish(&[254]).unwrap();
            folder.publish(&[254]).unwrap();
            assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), SLOTS + 1);
            let path = |n| {
                tmp.path()
                    .join(format!("{}-{n:02}.eigenswap", folder.prefix))
            };
            assert_eq!(
                std::fs::metadata(path(1)).unwrap().permissions().mode() & 0o777,
                0o600
            );
            std::fs::remove_file(path(1)).unwrap();
            folder.publish(&[254]).unwrap();
            folder.publish(&[1]).unwrap();
            assert!(!path(1).exists());
            folder.publish(&[255]).unwrap();
            assert_eq!(std::fs::read(path(2)).unwrap(), vec![1]);
            assert_eq!(std::fs::read(path(1)).unwrap(), vec![255]);
        }

        #[test]
        fn moved_folder_and_foreign_entries_fail_closed() {
            let tmp = tempfile::tempdir().unwrap();
            let path = tmp.path().join("sync");
            std::fs::create_dir(&path).unwrap();
            let folder = Folder::open(&path, "fixture").unwrap();
            let trap = tmp.path().join("untouched");
            std::fs::write(&trap, b"untouched").unwrap();
            symlink(&trap, path.join(format!("{}-01.eigenswap", folder.prefix))).unwrap();
            assert!(folder.publish(b"ciphertext").is_err());
            assert_eq!(std::fs::read(trap).unwrap(), b"untouched");
            std::fs::rename(&path, tmp.path().join("moved")).unwrap();
            std::fs::create_dir(&path).unwrap();
            assert_eq!(
                folder.publish(b"ciphertext").unwrap_err().cause,
                "backup-folder-changed"
            );
            assert_eq!(std::fs::read_dir(path).unwrap().count(), 0);
        }

        #[test]
        fn validated_import_mirrors_once_and_folder_failure_preserves_local_restore() {
            use eigenswap_core::{checkpoint, keys::SwapId};
            let tmp = tempfile::tempdir().unwrap();
            let profile = tmp.path().canonicalize().unwrap().join("profile");
            let store = WalletStore::open(&profile, false).unwrap();
            let fp = hex::encode(&ARCHIVE[8..40]);
            let header = Mutation::Set {
                items: Map::from_iter([(HEADER_KEY.into(), serde_json::json!({"fingerprint":fp}))]),
            };
            store.mutate(header).unwrap();
            let dir = tmp.path().join("copies");
            std::fs::create_dir(&dir).unwrap();
            let grant = Arc::new(Folder::open(&dir, &fp).unwrap());
            store.locked().unwrap().folder = Some(grant.clone());
            let mut request = vec![2];
            request.extend_from_slice(&ARCHIVE[8..56]);
            let id = SwapId::from_bytes(ARCHIVE[40..56].try_into().unwrap());
            let (_, key) = checkpoint::wallet_key(&[0x38; 64], &id);
            request.extend_from_slice(&key[..]);
            request.extend_from_slice(ARCHIVE);
            let mut malformed = request.clone();
            *malformed.last_mut().unwrap() ^= 1;
            assert!(eigenswap::checkpoint_command(&store, &malformed).is_err());
            assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
            for _ in 0..2 {
                eigenswap::checkpoint_command(&store, &request).unwrap();
            }
            let files = std::fs::read_dir(&dir)
                .unwrap()
                .collect::<std::io::Result<Vec<_>>>()
                .unwrap();
            assert_eq!(files.len(), 1);
            assert_eq!(std::fs::read(files[0].path()).unwrap(), ARCHIVE);
            std::fs::rename(&dir, tmp.path().join("moved")).unwrap();
            eigenswap::checkpoint_command(&store, &request).unwrap();
            assert!(grant.attention.load(Ordering::Acquire));
            let mut read = request[..81].to_vec();
            read[0] = 1;
            assert!(eigenswap::checkpoint_command(&store, &read).is_ok());
            store
                .mutate(Mutation::Remove {
                    keys: vec![HEADER_KEY.into()],
                })
                .unwrap();
            assert!(!grant.active.load(Ordering::Acquire));
            assert!(store.locked().unwrap().folder.is_none());
            store
                .mutate(Mutation::Set {
                    items: Map::from_iter([(
                        HEADER_KEY.into(),
                        serde_json::json!({"fingerprint":fp}),
                    )]),
                })
                .unwrap();
            assert!(store.locked().unwrap().folder.is_none());
            assert!(replay(&store, &fp, 1, 0, None).is_err());
            let second = tmp.path().join("second");
            std::fs::create_dir(&second).unwrap();
            let (epoch, revision) = {
                let state = store.locked().unwrap();
                (state.header_epoch, state.folder_revision)
            };
            let selected = Arc::new(Folder::open(&second, &fp).unwrap());
            let status = replay(&store, &fp, epoch, revision, Some(selected)).unwrap();
            assert!(status.enabled && !status.needs_attention);
            let saved = std::fs::read_dir(&second)
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
            assert_eq!(std::fs::read(&saved).unwrap(), ARCHIVE);
            std::fs::remove_file(&saved).unwrap();
            let revision = store.locked().unwrap().folder_revision;
            assert!(
                !replay(&store, &fp, epoch, revision, None)
                    .unwrap()
                    .needs_attention
            );
            assert_eq!(std::fs::read(&saved).unwrap(), ARCHIVE);
        }
    }

    pub(super) async fn command(
        webview: &tauri::Webview,
        store: &Arc<WalletStore>,
        action: &str,
        fingerprint: &str,
    ) -> Result<FolderStatus> {
        store.current(
            &webview
                .app_handle()
                .path()
                .app_data_dir()
                .map_err(|_| fail("wallet-store-resolver"))?,
        )?;
        let (epoch, revision) = {
            let mut state = wallet(store, fingerprint)?;
            match action {
                "status" => return Ok(status(&state)),
                "disconnect" => {
                    disconnect(&mut state);
                    return Ok(status(&state));
                }
                "choose" => {
                    state.folder_revision = state.folder_revision.wrapping_add(1);
                }
                "retry" => {}
                _ => return Err(fail("backup-folder-action")),
            }
            (state.header_epoch, state.folder_revision)
        };

        let selected = if action == "choose" {
            let selected = rfd::AsyncFileDialog::new()
                .set_parent(&webview.window())
                .set_title("Choose a folder for this wallet’s eigenswap backups")
                .pick_folder()
                .await
                .ok_or_else(|| fail("backup-folder-canceled"))?;
            Some(Arc::new(Folder::open(selected.path(), fingerprint)?))
        } else {
            None
        };
        caller(webview)?;
        let store = store.clone();
        let fp = fingerprint.to_owned();
        tauri::async_runtime::spawn_blocking(move || replay(&store, &fp, epoch, revision, selected))
            .await
            .map_err(|_| fail("backup-folder-task"))?
    }

    fn replay(
        store: &WalletStore,
        fp: &str,
        epoch: u64,
        revision: u64,
        selected: Option<Arc<Folder>>,
    ) -> Result<FolderStatus> {
        let (folder, names) = {
            let mut state = wallet(store, fp)?;
            if state.header_epoch != epoch || state.folder_revision != revision {
                return Err(fail("backup-folder-choice-changed"));
            }
            if let Some(grant) = selected {
                disconnect(&mut state);
                state.folder = Some(grant);
            }
            let folder = state
                .folder
                .clone()
                .ok_or_else(|| fail("backup-folder-disconnected"))?;
            folder.attention.store(false, Ordering::Release);
            let prefix = format!("{}{fp}.", eigenswap::PREFIX);
            let names: Vec<String> = state
                .values
                .keys()
                // The initial funding, context and ring records are not
                // independent backups. A journal with no portable copy below
                // must show a warning rather than export its initial state.
                .filter(|k| {
                    k.starts_with(&prefix)
                        && !k.ends_with(".context")
                        && !k.ends_with(".wire_checked")
                        && !state.values.contains_key(&format!("{k}.context"))
                        && !k.ends_with(".execution.backup")
                        && !k.contains(".execution.ring.")
                        && !state.values.contains_key(&format!("{k}.execution"))
                })
                .cloned()
                .collect();
            (folder, names)
        };
        for name in names {
            let bytes = {
                let state = wallet(store, fp)?;
                if !state
                    .folder
                    .as_ref()
                    .is_some_and(|f| Arc::ptr_eq(f, &folder))
                {
                    return Err(fail("backup-folder-choice-changed"));
                }
                let Some(value) = state.values.get(&name) else {
                    continue;
                };
                let execution = name.ends_with(".execution");
                let (magic, limit) = if execution {
                    (b"SMIRKEI2", MAX_EXECUTION_BACKUP)
                } else {
                    (b"SMIRKEI1", MAX_ARCHIVE)
                };
                (if execution {
                    state
                        .values
                        .get(&format!("{name}.backup"))
                        .and_then(Value::as_str)
                } else if name.ends_with(".live") {
                    value.get("archive").and_then(Value::as_str)
                } else {
                    value.as_str()
                })
                .filter(|v| v.len() <= limit.div_ceil(3) * 4)
                .and_then(|v| STANDARD.decode(v).ok())
                .filter(|bytes| {
                    let Some(id) = name
                        .strip_prefix(&format!("{}{fp}.", eigenswap::PREFIX))
                        .and_then(|v| v.split_once('.'))
                        .map(|v| v.0)
                    else {
                        return false;
                    };
                    bytes.len() <= limit
                        && bytes.starts_with(magic)
                        && bytes.get(8..40).is_some_and(|v| hex::encode(v) == fp)
                        && bytes.get(40..56).is_some_and(|v| hex::encode(v) == id)
                })
            };
            match bytes {
                Some(bytes) => folder.copy_one(&bytes),
                None => folder.attention.store(true, Ordering::Release),
            }
            if folder.attention.load(Ordering::Acquire) {
                break;
            }
        }
        let state = wallet(store, fp)?;
        Ok(status(&state))
    }
}
