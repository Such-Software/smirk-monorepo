//! Fixed private profile ownership. The lock inode is never unlinked.

use std::{fs::File, path::Path};

pub const STORE_NAME: &str = "smirk-storage.json";

#[cfg(unix)]
use std::{
    ffi::CString,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{ffi::OsStrExt, fs::MetadataExt},
    },
};

pub struct ProfileLock {
    #[cfg(unix)]
    directory: File,
    #[cfg(unix)]
    lock: File,
}

pub struct StoreFile {
    #[cfg(unix)]
    file: File,
    #[cfg(unix)]
    device: u64,
    #[cfg(unix)]
    inode: u64,
}

impl StoreFile {
    pub fn same_inode(&self, other: &Self) -> bool {
        #[cfg(unix)]
        {
            self.file
                .metadata()
                .ok()
                .is_some_and(|meta| meta.dev() == self.device && meta.ino() == self.inode)
                && other
                    .file
                    .metadata()
                    .ok()
                    .is_some_and(|meta| meta.dev() == other.device && meta.ino() == other.inode)
                && self.device == other.device
                && self.inode == other.inode
        }
        #[cfg(not(unix))]
        {
            let _ = other;
            false
        }
    }
}

#[cfg(unix)]
fn component(name: &std::ffi::OsStr) -> Result<CString, String> {
    CString::new(name.as_bytes()).map_err(|_| "profile path contains a NUL byte".into())
}

#[cfg(unix)]
fn private_directory(file: &File) -> Result<(), String> {
    let meta = file
        .metadata()
        .map_err(|error| format!("profile directory stat failed: {error}"))?;
    if !meta.is_dir() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
        return Err("profile directory is not private to this user".into());
    }
    Ok(())
}

#[cfg(unix)]
fn open_directory(parent: &File, name: &std::ffi::OsStr, create: bool) -> Result<File, String> {
    let name = component(name)?;
    if create {
        let result = unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) };
        if result != 0 && std::io::Error::last_os_error().raw_os_error() != Some(libc::EEXIST) {
            return Err(format!(
                "profile directory creation failed: {}",
                std::io::Error::last_os_error()
            ));
        }
    }
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(format!(
            "profile directory open failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    let file = unsafe { File::from_raw_fd(fd) };
    if create {
        private_directory(&file)?;
    } else {
        let meta = file
            .metadata()
            .map_err(|error| format!("profile parent stat failed: {error}"))?;
        let uid = unsafe { libc::geteuid() };
        let trusted_parent = meta.mode() & 0o022 == 0 && (meta.uid() == uid || meta.uid() == 0);
        let sticky_root = meta.uid() == 0 && meta.mode() & libc::S_ISVTX as u32 != 0;
        if !trusted_parent && !sticky_root {
            return Err("profile parent has untrusted ownership or write permissions".into());
        }
    }
    Ok(file)
}

#[cfg(unix)]
pub fn lock_at(path: &Path) -> Result<ProfileLock, String> {
    if !path.is_absolute() {
        return Err("profile path is not absolute".into());
    }
    let mut directory =
        File::open("/").map_err(|error| format!("filesystem root open failed: {error}"))?;
    let parts: Vec<_> = path.components().collect();
    if parts.len() < 2
        || parts
            .iter()
            .skip(1)
            .any(|part| !matches!(part, std::path::Component::Normal(_)))
    {
        return Err("profile path is not normalized".into());
    }
    for (index, part) in parts.iter().enumerate().skip(1) {
        let std::path::Component::Normal(name) = part else {
            unreachable!()
        };
        directory = open_directory(&directory, name, index == parts.len() - 1)?;
    }
    let name = CString::new(".native-first-leader.lock").unwrap();
    let fd = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDWR | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            0o600,
        )
    };
    if fd < 0 {
        return Err(format!(
            "profile lock open failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    let lock = unsafe { File::from_raw_fd(fd) };
    let meta = lock
        .metadata()
        .map_err(|error| format!("profile lock stat failed: {error}"))?;
    if !meta.is_file()
        || meta.mode() & 0o777 != 0o600
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.nlink() != 1
    {
        return Err("profile lock has unsafe ownership, mode, or links".into());
    }
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(format!(
            "profile is already owned or lock failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    let linked = std::fs::symlink_metadata(path.join(".native-first-leader.lock"))
        .map_err(|error| format!("profile lock recheck failed: {error}"))?;
    if linked.dev() != meta.dev() || linked.ino() != meta.ino() || linked.nlink() != 1 {
        return Err("profile lock changed after acquisition".into());
    }
    Ok(ProfileLock { directory, lock })
}

#[cfg(unix)]
impl ProfileLock {
    pub fn store_file(&self, required: bool) -> Result<Option<StoreFile>, String> {
        let name = CString::new(STORE_NAME).unwrap();
        let fd = unsafe {
            libc::openat(
                self.directory.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_NONBLOCK | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            let error = std::io::Error::last_os_error();
            if !required && error.raw_os_error() == Some(libc::ENOENT) {
                return Ok(None);
            }
            return Err(format!("wallet store file open failed: {error}"));
        }
        let file = unsafe { File::from_raw_fd(fd) };
        let meta = file
            .metadata()
            .map_err(|error| format!("wallet store file stat failed: {error}"))?;
        if !meta.is_file()
            || meta.uid() != unsafe { libc::geteuid() }
            || meta.mode() & 0o777 != 0o600
            || meta.nlink() != 1
        {
            return Err("wallet store file has unsafe ownership, mode, or links".into());
        }
        let mut linked = unsafe { std::mem::zeroed::<libc::stat>() };
        if unsafe {
            libc::fstatat(
                self.directory.as_raw_fd(),
                name.as_ptr(),
                &mut linked,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } != 0
        {
            return Err(format!(
                "wallet store file recheck failed: {}",
                std::io::Error::last_os_error()
            ));
        }
        if meta.dev() != linked.st_dev as u64
            || meta.ino() != linked.st_ino as u64
            || linked.st_nlink != 1
            || linked.st_mode & libc::S_IFMT != libc::S_IFREG
        {
            return Err("wallet store file changed during inspection".into());
        }
        Ok(Some(StoreFile {
            file,
            device: meta.dev(),
            inode: meta.ino(),
        }))
    }

    pub fn current(&self, path: &Path) -> Result<(), String> {
        private_directory(&self.directory)?;
        let directory = self
            .directory
            .metadata()
            .map_err(|error| format!("held profile directory stat failed: {error}"))?;
        let linked_directory = std::fs::symlink_metadata(path)
            .map_err(|error| format!("profile directory path stat failed: {error}"))?;
        if directory.dev() != linked_directory.dev() || directory.ino() != linked_directory.ino() {
            return Err("profile directory path changed".into());
        }
        let held = self
            .lock
            .metadata()
            .map_err(|error| format!("held profile lock stat failed: {error}"))?;
        if !held.is_file()
            || held.mode() & 0o777 != 0o600
            || held.uid() != unsafe { libc::geteuid() }
            || held.nlink() != 1
        {
            return Err("held profile lock ownership changed".into());
        }
        let linked = std::fs::symlink_metadata(path.join(".native-first-leader.lock"))
            .map_err(|error| format!("profile lock path stat failed: {error}"))?;
        if held.dev() != linked.dev() || held.ino() != linked.ino() || held.nlink() != 1 {
            return Err("profile lock path changed".into());
        }
        Ok(())
    }
}

#[cfg(not(unix))]
impl ProfileLock {
    pub fn store_file(&self, _required: bool) -> Result<Option<StoreFile>, String> {
        Err("wallet store file ownership is unavailable on this platform".into())
    }
}

#[cfg(not(unix))]
pub fn lock_at(_path: &Path) -> Result<ProfileLock, String> {
    Err("native first leader profile ownership is unavailable on this platform".into())
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    fn private_store(path: &std::path::Path) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(path, b"{}").unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn lock_is_exclusive_and_retains_inode() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("case");
        let first = super::lock_at(&path).unwrap();
        let inode = std::fs::metadata(path.join(".native-first-leader.lock")).unwrap();
        assert!(super::lock_at(&path).is_err());
        first.current(&path).unwrap();
        drop(first);
        // A parallel test may fork while the first descriptor is held. Its
        // copy closes at exec, so allow that short inherited-lock window.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        let second = loop {
            match super::lock_at(&path) {
                Ok(lock) => break lock,
                Err(error) if std::time::Instant::now() < deadline => {
                    let _ = error;
                    std::thread::sleep(std::time::Duration::from_millis(1));
                }
                Err(error) => panic!("profile lock did not retire: {error}"),
            }
        };
        let reopened = std::fs::metadata(path.join(".native-first-leader.lock")).unwrap();
        use std::os::unix::fs::MetadataExt;
        assert_eq!(inode.ino(), reopened.ino());
        drop(second);
    }

    #[cfg(unix)]
    #[test]
    fn substituted_lock_and_profile_are_refused() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("case");
        let first = super::lock_at(&path).unwrap();
        let lock = path.join(".native-first-leader.lock");
        std::fs::rename(&lock, path.join("old-lock")).unwrap();
        symlink("old-lock", &lock).unwrap();
        assert!(first.current(&path).is_err());
        drop(first);
        std::fs::remove_file(&lock).unwrap();
        std::fs::remove_file(path.join("old-lock")).unwrap();
        let second = super::lock_at(&path).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(second.current(&path).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn lock_hardlink_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("case");
        let first = super::lock_at(&path).unwrap();
        std::fs::hard_link(path.join(".native-first-leader.lock"), path.join("alias")).unwrap();
        assert!(first.current(&path).is_err());
        drop(first);
        assert!(super::lock_at(&path).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn profile_directory_replacement_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("case");
        let owner = super::lock_at(&path).unwrap();
        std::fs::rename(&path, root.path().join("moved")).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(owner.current(&path).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn another_process_cannot_claim_the_profile() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("case");
        let owner = super::lock_at(&path).unwrap();
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "native_first_leader::profile::tests::profile_lock_child",
            ])
            .env("SMIRK_TEST_PROFILE_LOCK_PATH", &path)
            .output()
            .unwrap();
        assert!(
            child.status.success(),
            "{}",
            String::from_utf8_lossy(&child.stderr)
        );
        owner.current(&path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn profile_lock_child() {
        if let Some(path) = std::env::var_os("SMIRK_TEST_PROFILE_LOCK_PATH") {
            assert!(super::lock_at(std::path::Path::new(&path)).is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn store_absence_only_precedes_provisioning() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("case");
        let owner = super::lock_at(&path).unwrap();
        assert!(owner.store_file(false).unwrap().is_none());
        assert!(owner.store_file(true).is_err());
        private_store(&path.join("smirk-storage.json"));
        assert!(owner.store_file(true).unwrap().is_some());
    }

    #[cfg(unix)]
    #[test]
    fn store_symlink_hardlink_and_unsafe_mode_are_refused() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("case");
        let owner = super::lock_at(&path).unwrap();
        let store = path.join("smirk-storage.json");
        let outside = root.path().join("outside.json");
        private_store(&outside);
        symlink(&outside, &store).unwrap();
        assert!(owner.store_file(false).is_err());
        std::fs::remove_file(&store).unwrap();
        private_store(&store);
        std::fs::hard_link(&store, path.join("alias.json")).unwrap();
        assert!(owner.store_file(true).is_err());
        std::fs::remove_file(path.join("alias.json")).unwrap();
        std::fs::set_permissions(&store, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(owner.store_file(true).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn same_bytes_in_replaced_store_have_a_new_inode() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("case");
        let owner = super::lock_at(&path).unwrap();
        let store = path.join("smirk-storage.json");
        private_store(&store);
        let original = owner.store_file(true).unwrap().unwrap();
        std::fs::rename(&store, path.join("old-store.json")).unwrap();
        private_store(&store);
        let replacement = owner.store_file(true).unwrap().unwrap();
        assert!(!original.same_inode(&replacement));
    }

    #[cfg(unix)]
    #[test]
    fn fifo_store_leaf_refuses_without_blocking() {
        use std::{
            ffi::CString,
            os::unix::ffi::OsStrExt,
            process::{Command, Stdio},
            time::{Duration, Instant},
        };
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("case");
        drop(super::lock_at(&path).unwrap());
        let leaf = path.join(super::STORE_NAME);
        let name = CString::new(leaf.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "native_first_leader::profile::tests::store_fifo_child",
            ])
            .env("SMIRK_TEST_FIFO_PROFILE", &path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                assert!(status.success(), "FIFO store inspection did not refuse");
                break;
            }
            if Instant::now() >= deadline {
                child.kill().unwrap();
                child.wait().unwrap();
                panic!("FIFO store inspection blocked");
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[cfg(unix)]
    #[test]
    fn store_fifo_child() {
        if let Some(path) = std::env::var_os("SMIRK_TEST_FIFO_PROFILE") {
            let owner = super::lock_at(std::path::Path::new(&path)).unwrap();
            assert!(owner.store_file(false).is_err());
        }
    }
}
