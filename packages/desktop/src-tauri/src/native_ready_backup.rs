//! Purpose-only encrypted archive save and fresh readback. No path crosses IPC.
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::Manager;

include!(concat!(env!("OUT_DIR"), "/native_backup_format.rs"));

#[derive(Debug, Clone, Serialize)]
pub struct Cause {
    stage: &'static str,
    errno: Option<i32>,
}
#[derive(Debug, Serialize)]
pub struct Failure {
    primary: Cause,
    cleanup: Vec<Cause>,
}
fn fail(stage: &'static str) -> Failure {
    Failure {
        primary: Cause { stage, errno: None },
        cleanup: vec![],
    }
}
fn io_fail(stage: &'static str, error: std::io::Error) -> Failure {
    Failure {
        primary: Cause {
            stage,
            errno: error.raw_os_error(),
        },
        cleanup: vec![],
    }
}
type Result<T> = std::result::Result<T, Failure>;

fn encrypted_archive_supported(bytes: &[u8]) -> bool {
    bytes.len() <= MAX_ARCHIVE
        && [
            ARCHIVE_MAGIC,
            FOLLOWER_ARCHIVE_MAGIC,
            PORTABLE_FOLLOWER_ARCHIVE_MAGIC,
        ]
        .iter()
        .any(|prefix| bytes.len() > prefix.len() && bytes.starts_with(prefix))
}

fn archive_from_ipc(body: &tauri::ipc::InvokeBody) -> Result<zeroize::Zeroizing<Vec<u8>>> {
    use tauri::ipc::InvokeBody;
    use zeroize::Zeroizing;
    let bytes = match body {
        InvokeBody::Raw(raw) if raw.len() <= MAX_ARCHIVE => Zeroizing::new(raw.clone()),
        // Tauri's postMessage transport serializes a Uint8Array as an array of integers.
        InvokeBody::Json(serde_json::Value::Array(values)) if values.len() <= MAX_ARCHIVE => {
            let mut bytes = Zeroizing::new(Vec::with_capacity(values.len()));
            for value in values {
                let byte = value
                    .as_u64()
                    .and_then(|n| u8::try_from(n).ok())
                    .ok_or_else(|| fail("raw-archive-required"))?;
                bytes.push(byte);
            }
            bytes
        }
        _ => return Err(fail("raw-archive-required")),
    };
    if !encrypted_archive_supported(&bytes) {
        return Err(fail("archive-bounds"));
    }
    Ok(bytes)
}

fn origin(label: &str, window_label: &str, url: &url::Url) -> Result<()> {
    if label != "main"
        || window_label != "main"
        || !crate::application::is_bundled_main_document(url)
    {
        return Err(fail("bundled-main-required"));
    }
    Ok(())
}
fn caller(webview: &tauri::Webview) -> Result<()> {
    let url = webview.url().map_err(|_| fail("origin-unavailable"))?;
    origin(webview.label(), webview.window().label(), &url)
}
struct Operation {
    canceled: AtomicBool,
}
#[derive(Default)]
struct Inner {
    active: Mutex<Option<Arc<Operation>>>,
}
#[derive(Default)]
struct Owner(Arc<Inner>);
struct Lease {
    inner: Arc<Inner>,
    operation: Arc<Operation>,
    finished: bool,
}
impl Owner {
    fn begin(&self) -> Result<Lease> {
        let mut active = self.0.active.lock().map_err(|_| fail("owner-unknown"))?;
        if active.is_some() {
            return Err(fail("operation-pending"));
        }
        let operation = Arc::new(Operation {
            canceled: AtomicBool::new(false),
        });
        *active = Some(operation.clone());
        Ok(Lease {
            inner: self.0.clone(),
            operation,
            finished: false,
        })
    }
    fn cancel(&self) -> Result<()> {
        let active = self.0.active.lock().map_err(|_| fail("owner-unknown"))?;
        if let Some(operation) = active.as_ref() {
            operation.canceled.store(true, Ordering::SeqCst);
        }
        Ok(())
    }
}
impl Lease {
    fn current(&self) -> Result<()> {
        if self.operation.canceled.load(Ordering::SeqCst) {
            Err(fail("canceled"))
        } else {
            Ok(())
        }
    }
    fn finish(&mut self) -> Result<()> {
        let mut active = self
            .inner
            .active
            .lock()
            .map_err(|_| fail("owner-unknown"))?;
        if !active
            .as_ref()
            .is_some_and(|value| Arc::ptr_eq(value, &self.operation))
        {
            return Err(fail("owner-changed"));
        }
        *active = None;
        self.finished = true;
        Ok(())
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        // A detached command keeps this lease until its actual dialog/file task ends.
        if !self.finished {
            let _ = self.finish();
        }
    }
}

#[tauri::command]
fn cancel_readback(webview: tauri::Webview, state: tauri::State<'_, Owner>) -> Result<()> {
    caller(&webview)?;
    state.cancel()
}
#[tauri::command]
async fn save_readback(
    webview: tauri::Webview,
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, Owner>,
) -> Result<tauri::ipc::Response> {
    caller(&webview)?;
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (request, state);
        Err(fail("platform-unavailable"))
    }
    #[cfg(any(unix, windows))]
    {
        use std::str::FromStr;
        use tauri_plugin_dialog::DialogExt;
        let mut lease = state.begin()?;
        let bytes = archive_from_ipc(request.body())?;
        let id = request
            .headers()
            .get("Smirk-Backup-Started")
            .and_then(|value| value.to_str().ok())
            .filter(|value| value.len() <= 32)
            .ok_or_else(|| fail("active-channel"))?;
        let channel = tauri::ipc::JavaScriptChannelId::from_str(id)
            .map_err(|_| fail("active-channel"))?
            .channel_on::<_, &'static str>(webview.clone());
        // Cancellation is ordered only after the native operation exists.
        channel
            .send("active")
            .map_err(|_| fail("active-acknowledgement"))?;
        let task = tauri::async_runtime::spawn(async move {
            let work = async {
                caller(&webview)?;
                lease.current()?;
                let parent = webview.window();
                let (sender, selected) = futures::channel::oneshot::channel();
                webview
                    .app_handle()
                    .dialog()
                    .file()
                    .set_parent(&parent)
                    .set_title("Save encrypted native settlement backup")
                    .set_file_name("smirk-native-settlement-backup.smkbackup")
                    .add_filter("Encrypted Smirk settlement backup", &["smkbackup"])
                    .save_file(move |path| {
                        let _ = sender.send(path);
                    });
                // No timeout pretends that a native picker or its callback was retired.
                let selected = selected
                    .await
                    .map_err(|_| fail("picker-terminal-unknown"))?
                    .ok_or_else(|| fail("picker-canceled"))?;
                caller(&webview)?;
                lease.current()?;
                let path = match selected {
                    tauri_plugin_dialog::FilePath::Path(path) => path,
                    _ => return Err(fail("local-file-required")),
                };
                let operation = lease.operation.clone();
                let returned = tauri::async_runtime::spawn_blocking(move || {
                    let current = || {
                        caller(&webview)?;
                        if operation.canceled.load(Ordering::SeqCst) {
                            return Err(fail("canceled"));
                        }
                        Ok(())
                    };
                    file_io::save(&path, &bytes, &current)
                })
                .await
                .map_err(|_| fail("file-terminal-unknown"))??;
                lease.current()?;
                Ok(returned)
            }
            .await;
            // Failed finish never exposes a successful file response.
            let finished = lease.finish();
            match (work, finished) {
                (Ok(mut bytes), Ok(())) => {
                    Ok(tauri::ipc::Response::new(std::mem::take(&mut *bytes)))
                }
                (Err(mut primary), Err(cleanup)) => {
                    primary.cleanup.push(cleanup.primary);
                    primary.cleanup.extend(cleanup.cleanup);
                    Err(primary)
                }
                (Err(primary), _) | (_, Err(primary)) => Err(primary),
            }
        });
        // Dropping the caller's wait does not cancel the owned native task/lease.
        task.await.map_err(|_| fail("operation-terminal-unknown"))?
    }
}

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("native-ready-backup")
        .setup(|app, _| {
            app.manage(Owner::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![save_readback, cancel_readback])
        .build()
}

#[cfg(unix)]
use unix as file_io;
#[cfg(windows)]
#[path = "native_ready_backup_windows.rs"]
mod windows;
#[cfg(windows)]
use windows as file_io;

#[cfg(unix)]
mod unix {
    use super::*;
    use std::{
        ffi::CString,
        fs::{File, Metadata},
        io::{Read, Write},
        os::{
            fd::{AsRawFd, FromRawFd, IntoRawFd},
            unix::{
                ffi::OsStrExt,
                fs::{MetadataExt, OpenOptionsExt},
            },
        },
        path::{Path, PathBuf},
    };
    use zeroize::Zeroizing;
    #[derive(Clone, Debug, PartialEq, Eq)]
    struct Stamp {
        dev: u64,
        ino: u64,
        uid: u32,
        links: u64,
        mode: u32,
        bytes: u64,
        modified: (i64, i64),
        changed: (i64, i64),
    }
    fn stamp(value: Metadata) -> Stamp {
        Stamp {
            dev: value.dev(),
            ino: value.ino(),
            uid: value.uid(),
            links: value.nlink(),
            mode: value.mode(),
            bytes: value.len(),
            modified: (value.mtime(), value.mtime_nsec()),
            changed: (value.ctime(), value.ctime_nsec()),
        }
    }
    fn same_file(left: &Stamp, right: &Stamp) -> bool {
        left.dev == right.dev
            && left.ino == right.ino
            && left.uid == right.uid
            && right.links == 1
            && left.mode == right.mode
    }
    fn private_file(value: &Stamp) -> bool {
        value.mode & libc::S_IFMT as u32 == libc::S_IFREG as u32 && value.mode & 0o777 == 0o600 && value.links==1
            // This is the actual local process owner, not a caller-provided identity.
            && value.uid == unsafe { libc::geteuid() }
    }
    fn close_once(file: &mut Option<File>, stage: &'static str) -> Result<()> {
        let Some(file) = file.take() else {
            return Ok(());
        };
        let fd = file.into_raw_fd();
        // close errors have indeterminate descriptor state. Never retry or reuse fd.
        if unsafe { libc::close(fd) } == 0 {
            Ok(())
        } else {
            Err(io_fail(stage, std::io::Error::last_os_error()))
        }
    }
    fn open_at(parent: &File, name: &CString, flags: i32, stage: &'static str) -> Result<File> {
        // The held parent and no-follow basename prevent reopening a substituted path.
        let fd = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                flags | libc::O_CLOEXEC | libc::O_NOFOLLOW,
                0o600,
            )
        };
        if fd < 0 {
            Err(io_fail(stage, std::io::Error::last_os_error()))
        } else {
            Ok(unsafe { File::from_raw_fd(fd) })
        }
    }
    // Unix stat field widths differ between Darwin and Linux.
    #[allow(clippy::unnecessary_cast)]
    fn path_stamp(parent: &File, name: &CString) -> Result<Stamp> {
        let mut value = std::mem::MaybeUninit::<libc::stat>::uninit();
        if unsafe {
            libc::fstatat(
                parent.as_raw_fd(),
                name.as_ptr(),
                value.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } != 0
        {
            return Err(io_fail("readback-path", std::io::Error::last_os_error()));
        }
        let value = unsafe { value.assume_init() };
        #[cfg(target_os = "macos")]
        let (modified, changed) = (
            (value.st_mtime, value.st_mtime_nsec),
            (value.st_ctime, value.st_ctime_nsec),
        );
        #[cfg(not(target_os = "macos"))]
        let (modified, changed) = (
            (value.st_mtime, value.st_mtime_nsec),
            (value.st_ctime, value.st_ctime_nsec),
        );
        Ok(Stamp {
            dev: value.st_dev as u64,
            ino: value.st_ino as u64,
            uid: value.st_uid,
            links: value.st_nlink as u64,
            mode: value.st_mode as u32,
            bytes: value.st_size as u64,
            modified,
            changed,
        })
    }
    fn directory_current(path: &Path, parent: &File, identity: &(u64, u64)) -> Result<()> {
        let disk =
            std::fs::symlink_metadata(path).map_err(|error| io_fail("parent-path", error))?;
        let held = parent
            .metadata()
            .map_err(|error| io_fail("parent-identity", error))?;
        if !disk.is_dir()
            || !held.is_dir()
            || (disk.dev(), disk.ino()) != *identity
            || (held.dev(), held.ino()) != *identity
        {
            return Err(fail("parent-changed"));
        }
        Ok(())
    }
    pub(super) fn save(
        selected: &Path,
        bytes: &[u8],
        current: &impl Fn() -> Result<()>,
    ) -> Result<Zeroizing<Vec<u8>>> {
        current()?;
        if !selected.is_absolute() || bytes.is_empty() || bytes.len() > MAX_ARCHIVE {
            return Err(fail("file-input"));
        }
        let name = selected.file_name().ok_or_else(|| fail("file-name"))?;
        let name = CString::new(name.as_bytes()).map_err(|_| fail("file-name"))?;
        let parent_path: PathBuf = selected
            .parent()
            .ok_or_else(|| fail("file-parent"))?
            .canonicalize()
            .map_err(|error| io_fail("parent-resolve", error))?;
        let opened = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&parent_path)
            .map_err(|error| io_fail("parent-open", error))?;
        let mut parent = Some(opened);
        let mut writer = None;
        let mut reader = None;
        let work = (|| {
            let parent = parent.as_ref().ok_or_else(|| fail("parent-identity"))?;
            let metadata = parent
                .metadata()
                .map_err(|error| io_fail("parent-identity", error))?;
            let identity = (metadata.dev(), metadata.ino());
            directory_current(&parent_path, parent, &identity)?;
            current()?;
            writer = Some(open_at(
                parent,
                &name,
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
                "create-new",
            )?);
            let original = stamp(
                writer
                    .as_ref()
                    .unwrap()
                    .metadata()
                    .map_err(|error| io_fail("created-identity", error))?,
            );
            if !private_file(&original) || original.bytes != 0 {
                return Err(fail("created-identity"));
            }
            let mut offset = 0;
            while offset < bytes.len() {
                current()?;
                match writer.as_mut().unwrap().write(&bytes[offset..]) {
                    Ok(0) => return Err(fail("write-zero")),
                    Ok(count) => offset += count,
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(error) => return Err(io_fail("write", error)),
                }
            }
            current()?;
            writer
                .as_ref()
                .unwrap()
                .sync_all()
                .map_err(|error| io_fail("file-sync", error))?;
            current()?;
            let written = stamp(
                writer
                    .as_ref()
                    .unwrap()
                    .metadata()
                    .map_err(|error| io_fail("written-identity", error))?,
            );
            if !same_file(&original, &written)
                || !private_file(&written)
                || written.bytes != bytes.len() as u64
            {
                return Err(fail("written-identity"));
            }
            close_once(&mut writer, "write-close")?;
            current()?;
            parent
                .sync_all()
                .map_err(|error| io_fail("parent-sync", error))?;
            directory_current(&parent_path, parent, &identity)?;
            current()?;
            reader = Some(open_at(parent, &name, libc::O_RDONLY, "readback-open")?);
            if stamp(
                reader
                    .as_ref()
                    .unwrap()
                    .metadata()
                    .map_err(|error| io_fail("readback-identity", error))?,
            ) != written
            {
                return Err(fail("readback-identity"));
            }
            let mut returned = Zeroizing::new(Vec::with_capacity(bytes.len()));
            let mut chunk = Zeroizing::new([0u8; 8192]);
            loop {
                current()?;
                let count = match reader.as_mut().unwrap().read(&mut *chunk) {
                    Ok(value) => value,
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(error) => return Err(io_fail("readback-read", error)),
                };
                if count == 0 {
                    break;
                }
                if returned.len().saturating_add(count) > bytes.len() {
                    return Err(fail("readback-bounds"));
                }
                returned.extend_from_slice(&chunk[..count]);
            }
            current()?;
            if returned.as_slice() != bytes
                || stamp(
                    reader
                        .as_ref()
                        .unwrap()
                        .metadata()
                        .map_err(|error| io_fail("readback-identity", error))?,
                ) != written
                || path_stamp(parent, &name)? != written
            {
                return Err(fail("readback-changed"));
            }
            directory_current(&parent_path, parent, &identity)?;
            close_once(&mut reader, "readback-close")?;
            current()?;
            Ok(returned)
        })();
        let mut cleanup = vec![];
        for (file, stage) in [
            (&mut writer, "write-close"),
            (&mut reader, "readback-close"),
            (&mut parent, "parent-close"),
        ] {
            if let Err(error) = close_once(file, stage) {
                cleanup.push(error.primary);
                cleanup.extend(error.cleanup);
            }
        }
        match work {
            Err(mut primary) => {
                primary.cleanup.extend(cleanup);
                Err(primary)
            }
            Ok(value) if cleanup.is_empty() => Ok(value),
            Ok(_) => {
                let primary = cleanup.remove(0);
                Err(Failure { primary, cleanup })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fallback_transport_accepts_only_exact_bounded_archive_bytes() {
        use serde_json::json;
        use tauri::ipc::InvokeBody;
        let mut archive = PORTABLE_FOLLOWER_ARCHIVE_MAGIC.to_vec();
        archive.push(42);
        let body = InvokeBody::Json(json!(archive));
        assert_eq!(archive_from_ipc(&body).unwrap().as_slice(), archive);
        for wrong in [
            json!({"bytes": archive}),
            json!([256]),
            json!([-1]),
            json!([2.5]),
            json!(["1"]),
            json!([1, 2]),
        ] {
            assert!(archive_from_ipc(&InvokeBody::Json(wrong)).is_err());
        }
    }

    #[test]
    fn actual_bundled_main_only_never_debug_or_embedded_origin() {
        for url in [
            "tauri://localhost",
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "https://tauri.localhost/index.html",
            "http://tauri.localhost/",
        ] {
            assert!(origin("main", "main", &url::Url::parse(url).unwrap()).is_ok());
            assert!(origin("smirk-browser-1", "main", &url::Url::parse(url).unwrap()).is_err());
            assert!(origin("main", "foreign", &url::Url::parse(url).unwrap()).is_err());
        }
        for url in [
            "http://localhost:1420/",
            "https://foreign.invalid/",
            "tauri://localhost/other",
            "tauri://localhost/?path=x",
            "tauri://localhost/#x",
            "tauri://user@localhost/",
        ] {
            assert!(origin("main", "main", &url::Url::parse(url).unwrap()).is_err());
        }
    }
    #[test]
    fn cancellation_never_releases_owned_work_or_poisons_future_operation() {
        let owner = Owner::default();
        owner.cancel().unwrap();
        let mut first = owner.begin().unwrap();
        first.current().unwrap();
        owner.cancel().unwrap();
        assert!(first.current().is_err());
        assert!(owner.begin().is_err());
        first.finish().unwrap();
        owner.cancel().unwrap();
        let mut second = owner.begin().unwrap();
        second.current().unwrap();
        second.finish().unwrap();
    }
    #[test]
    fn save_accepts_only_the_supported_leader_and_follower_archive_prefixes() {
        for prefix in [
            ARCHIVE_MAGIC,
            FOLLOWER_ARCHIVE_MAGIC,
            PORTABLE_FOLLOWER_ARCHIVE_MAGIC,
        ] {
            assert!(!encrypted_archive_supported(prefix));
            let mut bytes = prefix.to_vec();
            bytes.push(0);
            assert!(encrypted_archive_supported(&bytes));
            bytes[7] = 3;
            assert!(!encrypted_archive_supported(&bytes));
        }
        assert!(!encrypted_archive_supported(b"unrelated data"));
    }

    #[cfg(unix)]
    #[test]
    fn synthetic_ciphertext_save_is_new_private_and_fresh_readback_matches() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("synthetic.smkbackup");
        let mut bytes = ARCHIVE_MAGIC.to_vec();
        bytes.extend_from_slice(b"synthetic encrypted test payload");
        let returned = unix::save(&path, &bytes, &|| Ok(())).unwrap();
        assert_eq!(*returned, bytes);
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let error = unix::save(&path, b"replacement", &|| Ok(())).unwrap_err();
        assert_eq!(error.primary.stage, "create-new");
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }
    #[cfg(unix)]
    #[test]
    fn existing_symlink_and_hardlink_are_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("existing");
        std::fs::write(&source, b"untouched").unwrap();
        let link = dir.path().join("symlink");
        std::os::unix::fs::symlink(&source, &link).unwrap();
        let hard = dir.path().join("hardlink");
        std::fs::hard_link(&source, &hard).unwrap();
        for selected in [&link, &hard] {
            assert!(unix::save(selected, b"synthetic encrypted replacement", &|| Ok(())).is_err());
        }
        assert_eq!(std::fs::read(source).unwrap(), b"untouched");
    }
    #[cfg(unix)]
    #[test]
    fn canceled_partial_synthetic_file_stays_owned_by_user_and_no_readback_exposes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("partial");
        let bytes = b"synthetic encrypted payload";
        let error = unix::save(&path, bytes, &|| {
            if std::fs::metadata(&path).is_ok_and(|value| value.len() > 0) {
                Err(fail("canceled"))
            } else {
                Ok(())
            }
        })
        .unwrap_err();
        assert_eq!(error.primary.stage, "canceled");
        assert_eq!(std::fs::read(path).unwrap(), bytes);
    }
    #[cfg(unix)]
    #[test]
    fn replacement_or_new_hardlink_before_readback_never_exposes_bytes() {
        use std::{cell::Cell, io::Write, os::unix::fs::OpenOptionsExt};
        for hardlink in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("selected");
            let kept = dir.path().join("retained");
            let changed = Cell::new(false);
            let bytes = b"synthetic encrypted archive";
            let failure = unix::save(&path, bytes, &|| {
                if !changed.get() && std::fs::metadata(&path).is_ok_and(|value| value.len() > 0) {
                    changed.set(true);
                    if hardlink {
                        std::fs::hard_link(&path, &kept).unwrap();
                    } else {
                        std::fs::rename(&path, &kept).unwrap();
                        let mut replacement = std::fs::OpenOptions::new()
                            .write(true)
                            .create_new(true)
                            .mode(0o600)
                            .open(&path)
                            .unwrap();
                        replacement.write_all(bytes).unwrap();
                    }
                }
                Ok(())
            })
            .unwrap_err();
            assert!(changed.get());
            assert!(matches!(
                failure.primary.stage,
                "written-identity" | "readback-identity" | "readback-changed"
            ));
            assert_eq!(std::fs::read(&kept).unwrap(), bytes);
        }
    }
}
