use super::*;
use std::{
    ffi::CString,
    fs::File,
    io::{Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{ffi::OsStrExt, fs::MetadataExt},
    },
};

pub(super) struct Disk {
    path: PathBuf,
    directory: File,
    lock: File,
    strict: bool,
    process_id: libc::pid_t,
    #[cfg(test)]
    pub fault: std::sync::atomic::AtomicU8,
}
impl Drop for Disk {
    fn drop(&mut self) {
        self.release_owner_lock();
    }
}
fn name(v: &std::ffi::OsStr) -> Result<CString> {
    CString::new(v.as_bytes()).map_err(|_| fail("wallet-store-path-nul"))
}
fn fixed(v: &str) -> CString {
    CString::new(v).expect("fixed store name")
}
fn stamp(m: &std::fs::Metadata) -> Vec<u64> {
    vec![
        m.dev(),
        m.ino(),
        m.len(),
        m.mtime() as u64,
        m.mtime_nsec() as u64,
        m.ctime() as u64,
        m.ctime_nsec() as u64,
        u64::from(m.uid()),
        u64::from(m.mode()),
        m.nlink(),
    ]
}
fn node(
    parent: &File,
    n: &std::ffi::OsStr,
    create: bool,
    leaf: bool,
    strict: bool,
) -> Result<File> {
    let n = name(n)?;
    let open = || unsafe {
        libc::openat(
            parent.as_raw_fd(),
            n.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    let mut fd = open();
    if fd < 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ENOENT) && create {
        let owner = parent
            .metadata()
            .map_err(|e| io("wallet-profile-parent-stat", e))?;
        if owner.uid() != unsafe { libc::geteuid() } {
            return Err(fail("wallet-profile-create-parent-not-owned"));
        }
        if unsafe { libc::mkdirat(parent.as_raw_fd(), n.as_ptr(), 0o700) } != 0 {
            let e = std::io::Error::last_os_error();
            if e.raw_os_error() != Some(libc::EEXIST) {
                return Err(io("wallet-profile-create", e));
            }
        } else {
            durable_sync(parent, "wallet-profile-parent-sync")?;
        }
        fd = open();
    }
    if fd < 0 {
        return Err(io("wallet-profile-open", std::io::Error::last_os_error()));
    }
    let f = unsafe { File::from_raw_fd(fd) };
    let m = f.metadata().map_err(|e| io("wallet-profile-stat", e))?;
    let uid = unsafe { libc::geteuid() };
    let trusted = m.is_dir()
        && (if leaf {
            m.uid() == uid && m.mode() & 0o022 == 0 && (!strict || m.mode() & 0o077 == 0)
        } else {
            (m.uid() == 0 || m.uid() == uid) && m.mode() & 0o022 == 0
                || m.uid() == 0 && m.mode() & libc::S_ISVTX as u32 != 0
        });
    if !trusted {
        return Err(fail("wallet-profile-custody"));
    }
    acl_safe(&f, leaf && strict)?;
    Ok(f)
}
fn directory(path: &Path, create: bool, strict: bool) -> Result<File> {
    if !path.is_absolute() {
        return Err(fail("wallet-profile-absolute-path-required"));
    }
    let parts: Vec<_> = path.components().collect();
    if parts.len() < 2
        || parts
            .iter()
            .skip(1)
            .any(|p| !matches!(p, std::path::Component::Normal(_)))
    {
        return Err(fail("wallet-profile-normalized-path-required"));
    }
    let mut f = File::open("/").map_err(|e| io("wallet-profile-root", e))?;
    for (i, p) in parts.iter().enumerate().skip(1) {
        let std::path::Component::Normal(n) = p else {
            unreachable!()
        };
        f = node(&f, n, create, i == parts.len() - 1, strict)?
    }
    Ok(f)
}
fn durable_sync(file: &File, cause: &'static str) -> Result<()> {
    file.sync_all().map_err(|e| io(cause, e))?;
    #[cfg(target_os = "macos")]
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_FULLFSYNC) } != 0 {
        return Err(io(cause, std::io::Error::last_os_error()));
    }
    Ok(())
}
fn private_file(f: &File, strict: bool) -> Result<std::fs::Metadata> {
    let m = f.metadata().map_err(|e| io("wallet-store-stat", e))?;
    if !m.is_file()
        || m.uid() != unsafe { libc::geteuid() }
        || m.nlink() != 1
        || m.mode() & 0o022 != 0
        || (strict && m.mode() & 0o777 != 0o600)
    {
        return Err(fail("wallet-store-file-custody"));
    }
    acl_safe(f, strict)?;
    Ok(m)
}
impl Disk {
    pub(super) fn release_owner_lock(&self) {
        // flock follows the open-file description across fork. Closing our
        // descriptor alone may leave a retired owner's lock held until an
        // unrelated child execs. Release explicitly, but never from a child
        // that inherited this owner: it must not unlock its live parent.
        if self.process_id == unsafe { libc::getpid() } {
            unsafe {
                libc::flock(self.lock.as_raw_fd(), libc::LOCK_UN);
            }
        }
    }
    pub(super) fn open(path: &Path, strict: bool) -> Result<Self> {
        let directory = directory(path, true, strict)?;
        let n = fixed(".smirk-storage.lock");
        let fd = unsafe {
            libc::openat(
                directory.as_raw_fd(),
                n.as_ptr(),
                libc::O_RDWR
                    | libc::O_NONBLOCK
                    | libc::O_CREAT
                    | libc::O_NOFOLLOW
                    | libc::O_CLOEXEC,
                0o600,
            )
        };
        if fd < 0 {
            return Err(io(
                "wallet-profile-lock-open",
                std::io::Error::last_os_error(),
            ));
        }
        let lock = unsafe { File::from_raw_fd(fd) };
        private_file(&lock, true)?;
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(io(
                "wallet-profile-already-owned-or-lock-failed",
                std::io::Error::last_os_error(),
            ));
        }
        let d = Self {
            path: path.into(),
            directory,
            lock,
            strict,
            process_id: unsafe { libc::getpid() },
            #[cfg(test)]
            fault: std::sync::atomic::AtomicU8::new(0),
        };
        d.current()?;
        Ok(d)
    }
    fn current(&self) -> Result<()> {
        if self.process_id != unsafe { libc::getpid() } {
            return Err(fail("wallet-profile-owner-process-changed"));
        }
        let current = directory(&self.path, false, self.strict)?;
        let a = current
            .metadata()
            .map_err(|e| io("wallet-profile-stat", e))?;
        let b = self
            .directory
            .metadata()
            .map_err(|e| io("wallet-profile-stat", e))?;
        if (a.dev(), a.ino()) != (b.dev(), b.ino()) {
            return Err(fail("wallet-profile-replaced"));
        }
        let n = fixed(".smirk-storage.lock");
        let fd = unsafe {
            libc::openat(
                self.directory.as_raw_fd(),
                n.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(io(
                "wallet-profile-lock-recheck",
                std::io::Error::last_os_error(),
            ));
        }
        let f = unsafe { File::from_raw_fd(fd) };
        let a = private_file(&f, true)?;
        let b = private_file(&self.lock, true)?;
        if (a.dev(), a.ino()) != (b.dev(), b.ino()) {
            return Err(fail("wallet-profile-lock-replaced"));
        }
        Ok(())
    }
    pub(super) fn read(&self) -> Result<Option<Snapshot>> {
        self.current()?;
        let n = fixed(STORE_NAME);
        let fd = unsafe {
            libc::openat(
                self.directory.as_raw_fd(),
                n.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            let e = std::io::Error::last_os_error();
            return if e.raw_os_error() == Some(libc::ENOENT) {
                self.current()?;
                Ok(None)
            } else {
                Err(io("wallet-store-read-open", e))
            };
        }
        let mut f = unsafe { File::from_raw_fd(fd) };
        let before = private_file(&f, self.strict)?;
        if before.len() > MAX_BYTES as u64 {
            return Err(fail("wallet-store-size-limit"));
        }
        let mut bytes = Vec::new();
        (&mut f)
            .take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| io("wallet-store-read", e))?;
        let after = private_file(&f, self.strict)?;
        if bytes.len() > MAX_BYTES
            || bytes.len() as u64 != before.len()
            || stamp(&before) != stamp(&after)
        {
            return Err(fail("wallet-store-read-changed"));
        }
        let linked = std::fs::symlink_metadata(self.path.join(STORE_NAME))
            .map_err(|e| io("wallet-store-link-recheck", e))?;
        if stamp(&linked) != stamp(&after) {
            return Err(fail("wallet-store-link-replaced"));
        }
        self.current()?;
        Ok(Some(Snapshot {
            identity: stamp(&after),
            bytes,
        }))
    }
    fn checkpoint(&self, _point: u8) -> Result<()> {
        #[cfg(test)]
        if self.fault.load(std::sync::atomic::Ordering::SeqCst) == _point + 10 {
            unsafe { libc::_exit(72) }
        }
        #[cfg(test)]
        if self.fault.load(std::sync::atomic::Ordering::SeqCst) == _point {
            return Err(fail("synthetic-storage-fault"));
        }
        Ok(())
    }
    pub(super) fn commit(&self, expected: Option<&Snapshot>, bytes: &[u8]) -> Result<Snapshot> {
        if self.read()?.as_ref() != expected {
            return Err(fail("wallet-store-external-change"));
        }
        let mut entropy = [0u8; 16];
        OsRng
            .try_fill_bytes(&mut entropy)
            .map_err(|_| fail("wallet-store-entropy"))?;
        let suffix: String = entropy.iter().map(|b| format!("{b:02x}")).collect();
        let temp = fixed(&format!(".smirk-storage-{suffix}.tmp"));
        let fd = unsafe {
            libc::openat(
                self.directory.as_raw_fd(),
                temp.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600,
            )
        };
        if fd < 0 {
            return Err(io(
                "wallet-store-temp-create",
                std::io::Error::last_os_error(),
            ));
        }
        let mut f = unsafe { File::from_raw_fd(fd) };
        private_file(&f, true)?;
        let mut replaced = false;
        let result = (|| {
            self.checkpoint(1)?;
            f.write_all(bytes)
                .map_err(|e| io("wallet-store-temp-write", e))?;
            self.checkpoint(2)?;
            durable_sync(&f, "wallet-store-file-sync")?;
            self.checkpoint(3)?;
            if self.read()?.as_ref() != expected {
                return Err(fail("wallet-store-external-change"));
            }
            let dest = fixed(STORE_NAME);
            if unsafe {
                libc::renameat(
                    self.directory.as_raw_fd(),
                    temp.as_ptr(),
                    self.directory.as_raw_fd(),
                    dest.as_ptr(),
                )
            } != 0
            {
                return Err(io("wallet-store-replace", std::io::Error::last_os_error()));
            }
            replaced = true;
            self.checkpoint(4)?;
            durable_sync(&self.directory, "wallet-store-directory-sync")?;
            self.checkpoint(5)?;
            let committed = self
                .read()?
                .ok_or_else(|| fail("wallet-store-committed-file-absent"))?;
            let m = private_file(&f, true)?;
            if committed.bytes != bytes || committed.identity[0..2] != [m.dev(), m.ino()] {
                return Err(fail("wallet-store-commit-readback"));
            }
            Ok(committed)
        })();
        match result {
            Ok(v) => Ok(v),
            Err(mut e) => {
                if replaced {
                    e.outcome_unknown = true
                } else {
                    // This invocation owns this exclusive temp name. Never sweep older temp files.
                    let _ = unsafe { libc::unlinkat(self.directory.as_raw_fd(), temp.as_ptr(), 0) };
                }
                Err(e)
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn acl_safe(file: &File, private: bool) -> Result<()> {
    use std::ffi::c_void;
    unsafe extern "C" {
        fn filesec_init() -> *mut c_void;
        fn filesec_free(value: *mut c_void);
        fn filesec_query_property(value: *mut c_void, property: i32, present: *mut i32) -> i32;
        fn filesec_get_property(value: *mut c_void, property: i32, out: *mut c_void) -> i32;
        #[cfg_attr(target_arch = "x86_64", link_name = "fstatx_np$INODE64")]
        fn fstatx_np(fd: i32, stat: *mut libc::stat, security: *mut c_void) -> i32;
        fn acl_valid(acl: *mut c_void) -> i32;
        fn acl_free(value: *mut c_void) -> i32;
        fn acl_get_entry(acl: *mut c_void, index: i32, out: *mut *mut c_void) -> i32;
        fn acl_get_tag_type(entry: *mut c_void, out: *mut i32) -> i32;
        fn acl_get_permset_mask_np(entry: *mut c_void, out: *mut u64) -> i32;
        fn acl_get_qualifier(entry: *mut c_void) -> *mut c_void;
        fn mbr_uuid_to_id(uuid: *const u8, id: *mut u32, kind: *mut i32) -> i32;
    }
    struct A(*mut c_void);
    impl Drop for A {
        fn drop(&mut self) {
            unsafe {
                acl_free(self.0);
            }
        }
    }
    // acl_get_fd_np conflates absent ACL and failed metadata reads. Query the
    // successful descriptor-bound security snapshot for explicit presence instead.
    struct Security(*mut c_void);
    impl Drop for Security {
        fn drop(&mut self) {
            unsafe {
                filesec_free(self.0);
            }
        }
    }
    let security = Security(unsafe { filesec_init() });
    if security.0.is_null() {
        return Err(io(
            "wallet-custody-acl-allocation",
            std::io::Error::last_os_error(),
        ));
    }
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    if unsafe { fstatx_np(file.as_raw_fd(), stat.as_mut_ptr(), security.0) } != 0 {
        return Err(io(
            "wallet-custody-acl-stat",
            std::io::Error::last_os_error(),
        ));
    }
    let mut present = -1;
    if unsafe { filesec_query_property(security.0, 5, &mut present) } != 0 {
        return Err(io(
            "wallet-custody-acl-presence",
            std::io::Error::last_os_error(),
        ));
    }
    if present == 0 {
        return Ok(());
    }
    // The API returns a nonzero validity mask, not necessarily the integer one.
    let mut acl: *mut c_void = std::ptr::null_mut();
    if unsafe { filesec_get_property(security.0, 5, (&mut acl as *mut *mut c_void).cast()) } != 0
        || acl as usize <= 1
    {
        return Err(io(
            "wallet-custody-acl-read",
            std::io::Error::last_os_error(),
        ));
    }
    let acl = A(acl);
    if unsafe { acl_valid(acl.0) } != 0 {
        return Err(fail("wallet-custody-acl-invalid"));
    }
    for index in 0..=256 {
        let mut entry = std::ptr::null_mut();
        if unsafe { acl_get_entry(acl.0, index, &mut entry) } != 0 {
            if std::io::Error::last_os_error().raw_os_error() == Some(libc::EINVAL) {
                return Ok(());
            }
            return Err(io(
                "wallet-custody-acl-entry",
                std::io::Error::last_os_error(),
            ));
        }
        let mut tag = 0;
        let mut mask = 0;
        if unsafe { acl_get_tag_type(entry, &mut tag) } != 0
            || unsafe { acl_get_permset_mask_np(entry, &mut mask) } != 0
        {
            return Err(fail("wallet-custody-acl-entry-invalid"));
        }
        if tag == 2 {
            continue;
        }
        if tag != 1 {
            return Err(fail("wallet-custody-acl-tag-unknown"));
        }
        let dangerous = (1 << 2)
            | (1 << 4)
            | (1 << 5)
            | (1 << 6)
            | (1 << 8)
            | (1 << 10)
            | (1 << 12)
            | (1 << 13);
        if !private && mask & dangerous == 0 {
            continue;
        }
        let q = unsafe { acl_get_qualifier(entry) };
        if q.is_null() {
            return Err(fail("wallet-custody-acl-principal-unknown"));
        }
        let q = A(q);
        let mut id = 0;
        let mut kind = -1;
        if unsafe { mbr_uuid_to_id(q.0.cast(), &mut id, &mut kind) } != 0
            || kind != 0
            || (id != 0 && id != unsafe { libc::geteuid() })
        {
            return Err(fail("wallet-custody-acl-other-principal"));
        }
    }
    Err(fail("wallet-custody-acl-bound"))
}
#[cfg(target_os = "linux")]
fn acl_safe(file: &File, _private: bool) -> Result<()> {
    // A mode-only conclusion is invalid with an extended POSIX access ACL.
    // Refuse rather than assume unknown named-user/group grants are harmless.
    let n = fixed("system.posix_acl_access");
    let result = unsafe { libc::fgetxattr(file.as_raw_fd(), n.as_ptr(), std::ptr::null_mut(), 0) };
    if result >= 0 {
        if result == 0 {
            return Ok(());
        }
        return Err(fail("wallet-custody-extended-acl-unsupported"));
    }
    let e = std::io::Error::last_os_error();
    if matches!(e.raw_os_error(), Some(libc::ENODATA) | Some(libc::ENOTSUP)) {
        Ok(())
    } else {
        Err(io("wallet-custody-acl-read", e))
    }
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn acl_safe(_file: &File, _private: bool) -> Result<()> {
    Err(fail("wallet-custody-platform-unsupported"))
}
