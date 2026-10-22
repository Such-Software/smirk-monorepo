//! Native effects are reachable only after explicit apply admission. Tests use
//! fake Platform and Keychain implementations, never this Keychain adapter.
use super::*;
use core_foundation::{
    base::{kCFAllocatorDefault, kCFAllocatorNull, TCFType},
    boolean::CFBoolean,
    data::{CFData, CFDataCreateWithBytesNoCopy},
    dictionary::CFDictionary,
    string::CFString,
};
use rand_core::{OsRng, RngCore};
use security_framework_sys::{item::*, keychain_item::SecItemAdd};
use std::{
    ffi::CStr,
    fs::OpenOptions,
    io::Read,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::Path,
    time::{Duration, Instant},
};

pub(super) trait Platform {
    fn check_public(&mut self, prepared: &Prepared) -> Result<()>;
    fn credential(&mut self, fd: i32) -> Result<Zeroizing<Vec<u8>>>;
    fn journal_key(&mut self) -> Result<Zeroizing<[u8; 32]>>;
}
pub(super) struct NativePlatform;
impl Platform for NativePlatform {
    fn check_public(&mut self, prepared: &Prepared) -> Result<()> {
        check_process(&prepared.profile.process)?;
        for binary in &prepared.evidence.binaries {
            check_binary(&binary.path, &binary.sha256)?;
        }
        // The executable and PID lifetime are measurable here. Python modules,
        // custody, balances, versions and receipts remain reviewed assertions.
        check_process(&prepared.profile.process)?;
        Ok(())
    }
    fn credential(&mut self, fd: i32) -> Result<Zeroizing<Vec<u8>>> {
        read_credential(fd)
    }
    fn journal_key(&mut self) -> Result<Zeroizing<[u8; 32]>> {
        let mut key = Zeroizing::new([0; 32]);
        OsRng
            .try_fill_bytes(&mut key[..])
            .map_err(|_| "native journal key entropy is unavailable")?;
        if *key == [0; 32] {
            return Err("native journal key entropy produced an invalid key".into());
        }
        Ok(key)
    }
}

fn check_binary(path: &Path, expected: &str) -> Result<()> {
    let expected = hash_id(expected)?;
    no_symlink_components(path)?;
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK)
        .open(path)
        .map_err(|error| io_error("reviewed binary open", &error))?;
    let meta = file
        .metadata()
        .map_err(|error| io_error("reviewed binary metadata", &error))?;
    if !meta.is_file()
        || ![0, uid()].contains(&meta.uid())
        || meta.mode() & 0o022 != 0
        || meta.mode() & 0o111 == 0
        || meta.len() == 0
        || meta.len() > 512 * 1024 * 1024
    {
        return Err("reviewed binary owner, permissions, type or size is invalid".into());
    }
    let mut hash = Sha256::new();
    let mut buffer = [0; 8192];
    let mut total = 0u64;
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|error| io_error("reviewed binary read", &error))?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > 512 * 1024 * 1024 {
            return Err("reviewed binary exceeds its size bound".into());
        }
        hash.update(&buffer[..n]);
    }
    let after = file
        .metadata()
        .map_err(|error| io_error("reviewed binary final metadata", &error))?;
    if identity(&meta) != identity(&after)
        || meta.len() != after.len()
        || meta.mtime() != after.mtime()
        || meta.mtime_nsec() != after.mtime_nsec()
        || <[u8; 32]>::from(hash.finalize()) != expected
    {
        return Err("reviewed binary bytes changed or differ from their public digest".into());
    }
    Ok(())
}

pub(super) fn io_error(action: &'static str, error: &std::io::Error) -> String {
    match error.raw_os_error() {
        Some(code) => format!("{action} failed (OS error {code})"),
        None => format!("{action} failed ({:?})", error.kind()),
    }
}

pub(super) struct NativeKeychain;
impl Keychain for NativeKeychain {
    fn get(&mut self, account: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
        keychain_blob(account)
    }
    fn add(&mut self, account: &str, blob: &[u8]) -> Result<()> {
        let service = crate::application::keychain_service()?;
        // The caller keeps a bounded zeroizing buffer alive through this call.
        // No second Rust/CF secret copy is needed. CF never owns these bytes.
        let raw = unsafe {
            CFDataCreateWithBytesNoCopy(
                kCFAllocatorDefault,
                blob.as_ptr(),
                blob.len() as isize,
                kCFAllocatorNull,
            )
        };
        if raw.is_null() {
            return Err("native Keychain data allocation failed".into());
        }
        let data = unsafe { CFData::wrap_under_create_rule(raw) };
        let query = unsafe {
            CFDictionary::from_CFType_pairs(&[
                (
                    CFString::wrap_under_get_rule(kSecClass),
                    CFString::wrap_under_get_rule(kSecClassGenericPassword).into_CFType(),
                ),
                (
                    CFString::wrap_under_get_rule(kSecAttrService),
                    CFString::new(&service).into_CFType(),
                ),
                (
                    CFString::wrap_under_get_rule(kSecAttrAccount),
                    CFString::new(account).into_CFType(),
                ),
                (
                    CFString::wrap_under_get_rule(kSecAttrSynchronizable),
                    CFBoolean::false_value().into_CFType(),
                ),
                (
                    CFString::wrap_under_get_rule(kSecValueData),
                    data.into_CFType(),
                ),
            ])
        };
        // SecItemAdd is deliberately used directly. The high-level setter
        // calls SecItemUpdate on duplicates, which is forbidden for this key.
        let status = unsafe { SecItemAdd(query.as_concrete_TypeRef(), std::ptr::null_mut()) };
        if status != 0 {
            return Err(format!(
                "insert-only Keychain operation failed (OS status {status})"
            ));
        }
        Ok(())
    }
}

pub(super) fn fixed_app_data() -> Result<PathBuf> {
    let identifier = crate::application::native_identity()?;
    // Native account lookup, not HOME, argv or a webview-supplied custody path.
    if unsafe { libc::getuid() } != uid() {
        return Err("enrollment refuses a changed effective UID".into());
    }
    let mut record = std::mem::MaybeUninit::<libc::passwd>::zeroed();
    let mut buffer = [0i8; 16 * 1024];
    let mut result = std::ptr::null_mut();
    let status = unsafe {
        libc::getpwuid_r(
            uid(),
            record.as_mut_ptr(),
            buffer.as_mut_ptr(),
            buffer.len(),
            &mut result,
        )
    };
    if status != 0 || result.is_null() {
        return Err(format!(
            "native account home is unavailable (OS status {status})"
        ));
    }
    let record = unsafe { record.assume_init() };
    if record.pw_dir.is_null() {
        return Err("native account home is missing".into());
    }
    let home = unsafe { CStr::from_ptr(record.pw_dir) }
        .to_str()
        .map_err(|_| "native account home is not UTF-8")?;
    let parent = Path::new(home).join("Library/Application Support");
    directory(&parent, false)?;
    Ok(parent.join(identifier))
}

fn read_credential(fd: i32) -> Result<Zeroizing<Vec<u8>>> {
    if fd < 3 {
        return Err("credential must arrive on an inherited nonstandard descriptor".into());
    }
    let duplicate = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 3) };
    if duplicate < 0 {
        return Err(io_error(
            "credential descriptor duplicate",
            &std::io::Error::last_os_error(),
        ));
    }
    let mut file = unsafe { std::fs::File::from_raw_fd(duplicate) };
    let meta = file
        .metadata()
        .map_err(|error| io_error("credential descriptor metadata", &error))?;
    let kind = meta.mode() & u32::from(libc::S_IFMT);
    if kind != u32::from(libc::S_IFIFO) && kind != u32::from(libc::S_IFSOCK) {
        return Err(
            "credential descriptor must be a pipe or local socket, never a file or terminal".into(),
        );
    }
    if kind == u32::from(libc::S_IFSOCK) {
        let mut address = std::mem::MaybeUninit::<libc::sockaddr_storage>::zeroed();
        let mut length = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
        if unsafe { libc::getsockname(duplicate, address.as_mut_ptr().cast(), &mut length) } != 0
            || unsafe { address.assume_init() }.ss_family as i32 != libc::AF_UNIX
        {
            return Err("credential socket must be local Unix IPC".into());
        }
    }
    let flags = unsafe { libc::fcntl(duplicate, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(duplicate, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(io_error(
            "credential descriptor nonblocking mode",
            &std::io::Error::last_os_error(),
        ));
    }
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut bytes = Zeroizing::new(Vec::with_capacity(1025));
    let mut buffer = Zeroizing::new([0; 256]);
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("credential descriptor timed out before bounded EOF".into());
        }
        let mut poll = libc::pollfd {
            fd: file.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        let result = unsafe { libc::poll(&mut poll, 1, remaining.as_millis().min(100) as i32) };
        if result < 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return Err(io_error("credential descriptor wait", &error));
        }
        if result == 0 {
            continue;
        }
        match file.read(&mut buffer[..]) {
            Ok(0) => break,
            Ok(n) if bytes.len() + n <= 1024 => bytes.extend_from_slice(&buffer[..n]),
            Ok(_) => return Err("credential exceeds its native bound".into()),
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(error) => return Err(io_error("credential descriptor read", &error)),
        }
    }
    drop(
        basicswap_desktop_engine::Credentials::from_password(bytes.clone())
            .map_err(|error| error.to_string())?,
    );
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::Write,
        os::unix::{fs::PermissionsExt, net::UnixStream},
    };

    #[test]
    fn native_input_accepts_only_bounded_inherited_public_test_pipe_material() {
        for bytes in [
            b"PUBLIC INVALID AUTH MARKER".as_slice(),
            b"PUBLIC INVALID\n",
            &[],
            &[b'X'; 1025],
        ] {
            let (reader, mut writer) = UnixStream::pair().unwrap();
            writer.write_all(bytes).unwrap();
            drop(writer);
            let result = read_credential(reader.as_raw_fd());
            assert!(result.is_ok() == (bytes == b"PUBLIC INVALID AUTH MARKER"));
        }
        let file = tempfile::tempfile().unwrap();
        assert!(read_credential(file.as_raw_fd()).is_err());
        assert!(read_credential(0).is_err());
    }

    #[test]
    fn public_binary_hash_check_never_executes_and_refuses_changed_bytes_or_modes() {
        let temp = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(temp.path()).unwrap();
        let path = root.join("public-binary-marker");
        std::fs::write(&path, b"PUBLIC NONEXECUTABLE TEST CONTENT").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let hash = hex::encode(Sha256::digest(b"PUBLIC NONEXECUTABLE TEST CONTENT"));
        assert!(check_binary(&path, &hash).is_ok());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o722)).unwrap();
        assert!(check_binary(&path, &hash).is_err());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::fs::write(&path, b"CHANGED PUBLIC CONTENT").unwrap();
        assert!(check_binary(&path, &hash).is_err());
        let link = root.join("alias");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(check_binary(&link, &hash).is_err());
    }
}
