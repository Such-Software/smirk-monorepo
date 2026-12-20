//! Update an existing signer only when both the browser registration and the
//! launcher match the wallet's install format. Never edit through a symlink.
use std::{
    fs,
    io::{self, Write},
    os::unix::fs::{symlink, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

#[cfg(any(target_os = "linux", test))]
pub(super) fn appimage_launcher(image: &Path) -> io::Result<String> {
    let path = image.to_str().ok_or_else(invalid)?;
    if !image.is_absolute() || path.chars().any(char::is_control) {
        return Err(invalid());
    }
    Ok(format!(
        "#!/bin/sh\nexec '{}' --desktop-signer-native \"$@\"\n",
        path.replace('\'', "'\\''")
    ))
}
fn invalid() -> io::Error {
    io::Error::other("Unexpected desktop signer launcher.")
}

fn owned(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.uid() == unsafe { libc::geteuid() } && meta.nlink() == 1 => Ok(Some(meta)),
        Ok(_) => Err(invalid()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn publish(tmp: &Path, path: &Path, prior: Option<fs::Metadata>) -> io::Result<()> {
    if let Some(previous) = prior {
        let current = owned(path)?.ok_or_else(invalid)?;
        if current.dev() != previous.dev() || current.ino() != previous.ino() {
            return Err(invalid());
        }
        fs::rename(tmp, path)
    } else {
        fs::hard_link(tmp, path)
    }
}

#[cfg(any(target_os = "linux", test))]
fn install_image(path: &Path, image: &Path, registered: bool) -> io::Result<()> {
    let content = appimage_launcher(image)?;
    let prior = owned(path)?;
    if let Some(meta) = prior.as_ref() {
        if !meta.is_file() || meta.mode() & 0o7777 != 0o700 || meta.len() > 16384 {
            return Err(invalid());
        }
        let old = fs::read_to_string(path)?;
        if old == content {
            return Ok(());
        }
        let encoded = old
            .strip_prefix("#!/bin/sh\nexec '")
            .and_then(|s| s.strip_suffix("' --desktop-signer-native \"$@\"\n"))
            .ok_or_else(invalid)?;
        let former = PathBuf::from(encoded.replace("'\\''", "'"));
        if !registered || appimage_launcher(&former)? != old {
            return Err(invalid());
        }
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o700)
        .open(&tmp)?;
    let result = file
        .write_all(content.as_bytes())
        .and_then(|()| file.sync_all())
        .and_then(|()| publish(&tmp, path, prior));
    let _ = fs::remove_file(tmp);
    result
}

fn install_link(path: &Path, exe: &Path, registered: bool) -> io::Result<()> {
    let prior = owned(path)?;
    if prior.is_none() {
        return symlink(exe, path);
    }
    let former = fs::read_link(path)?;
    if former == exe {
        return Ok(());
    }
    if !registered || !former.is_absolute() || former.file_name() != exe.file_name() {
        return Err(invalid());
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    symlink(exe, &tmp)?;
    let result = publish(&tmp, path, prior);
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

pub(super) fn install_launcher(path: &Path, registered: bool) -> io::Result<()> {
    #[cfg(target_os = "linux")]
    if let Some(image) = std::env::var_os("APPIMAGE") {
        let image = PathBuf::from(image);
        if !image.is_absolute() || !image.is_file() {
            return Err(invalid());
        }
        return install_image(path, &image.canonicalize()?, registered);
    }
    install_link(path, &std::env::current_exe()?.canonicalize()?, registered)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn moved_app_can_repair_registered_launcher_only() {
        let dir = tempfile::tempdir().unwrap();
        let host = dir.path().join("host");
        let old = dir.path().join("old/Smirk");
        let new = dir.path().join("new/Smirk");
        install_link(&host, &old, false).unwrap();
        assert!(install_link(&host, &new, false).is_err());
        assert_eq!(fs::read_link(&host).unwrap(), old);
        install_link(&host, &new, true).unwrap();
        assert_eq!(fs::read_link(&host).unwrap(), new);
        assert!(install_link(&host, Path::new("/other"), true).is_err());
    }
    #[test]
    fn appimage_renames_refresh_only_managed_wrappers() {
        let dir = tempfile::tempdir().unwrap();
        let host = dir.path().join("host");
        let old = dir.path().join("Wallet's 1.AppImage");
        let new = dir.path().join("Wallet 2.AppImage");
        install_image(&host, &old, false).unwrap();
        assert!(install_image(&host, &new, false).is_err());
        install_image(&host, &new, true).unwrap();
        assert_eq!(
            fs::read_to_string(&host).unwrap(),
            appimage_launcher(&new).unwrap()
        );
        fs::write(&host, "unrelated").unwrap();
        assert!(install_image(&host, &old, true).is_err());
        assert_eq!(fs::read_to_string(&host).unwrap(), "unrelated");
    }
}
