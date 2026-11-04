//! Durable public intent and nonreplacement publication. No secrets enter any
//! file here. The local file lock is not backup rollback or clone fencing.
use super::platform::io_error;
use super::*;
use std::{
    ffi::CString,
    fs::{self, File, OpenOptions},
    io::Write,
    os::{
        fd::AsRawFd,
        unix::{
            ffi::OsStrExt,
            fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
        },
    },
    path::Path,
};

const INTENT: &str = "enrollment-intent.json";
const ACTIVE: &str = "active-case.json";
const PENDING: &str = "enrollment-profile.pending";
const RECEIPT: &str = "enrollment-receipt.json";
const LOCK: &str = "enrollment.lock";
const INTENT_LIMIT: u64 = 96 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Phase {
    IntentWritten,
    IntentDurable,
    SealAdded,
    ProfileStaged,
    ProfilePublished,
    DirectorySynced,
    ReceiptDurable,
}
pub(super) trait Fault {
    fn after(&mut self, phase: Phase) -> Result<()>;
}
pub(super) struct NoFault;
impl Fault for NoFault {
    fn after(&mut self, _: Phase) -> Result<()> {
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Intent {
    schema: u32,
    case_id: String,
    review_id: String,
    account: String,
    profile_sha256: String,
    profile_bytes: String,
    admitted_at: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Receipt<'a> {
    schema: u32,
    status: &'static str,
    intent_sha256: String,
    case_id: &'a str,
    review_id: &'a str,
}

pub(super) struct Store {
    app: PathBuf,
    app_id: FileIdentity,
    root: PathBuf,
    root_id: FileIdentity,
    lock: File,
    lock_id: FileIdentity,
    fault: Box<dyn Fault>,
    bound: Option<(Intent, [u8; 32])>,
}
impl Store {
    pub(super) fn open(app: &Path, fault: Box<dyn Fault>) -> Result<Self> {
        let parent = app.parent().ok_or("native application parent is missing")?;
        directory(parent, false)?;
        create_directory(app)?;
        let app_id = directory(app, false)?;
        let root = app.join("local-swap-engine");
        create_directory(&root)?;
        let root_id = directory(&root, true)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK)
            .open(root.join(LOCK))
            .map_err(|error| io_error("native enrollment lock open", &error))?;
        let meta = lock
            .metadata()
            .map_err(|error| io_error("native enrollment lock metadata", &error))?;
        if !meta.is_file()
            || meta.uid() != uid()
            || meta.nlink() != 1
            || meta.mode() & 0o777 != 0o600
            || meta.len() != 0
        {
            return Err(
                "native enrollment lock must be owned, empty, regular and mode-0600".into(),
            );
        }
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(io_error(
                "native enrollment exclusive lock",
                &std::io::Error::last_os_error(),
            ));
        }
        let store = Self {
            app: app.to_owned(),
            app_id,
            root,
            root_id,
            lock,
            lock_id: identity(&meta),
            fault,
            bound: None,
        };
        store.check()?;
        Ok(store)
    }
    pub(super) fn check(&self) -> Result<()> {
        if directory(&self.app, false)? != self.app_id
            || directory(&self.root, true)? != self.root_id
        {
            return Err("native enrollment directory changed while held".into());
        }
        let path = self.root.join(LOCK);
        no_symlink_components(&path)?;
        let meta = fs::symlink_metadata(path)
            .map_err(|error| io_error("native enrollment lock identity", &error))?;
        let held = self
            .lock
            .metadata()
            .map_err(|error| io_error("native enrollment held lock", &error))?;
        if identity(&meta) != self.lock_id
            || identity(&held) != self.lock_id
            || meta.nlink() != 1
            || meta.uid() != uid()
            || meta.mode() & 0o777 != 0o600
            || meta.len() != 0
        {
            return Err("native enrollment lock changed while held".into());
        }
        Ok(())
    }
    pub(super) fn after(&mut self, phase: Phase) -> Result<()> {
        self.fault.after(phase)
    }

    fn read(&self, name: &str, limit: u64) -> Result<Option<Vec<u8>>> {
        self.check()?;
        let path = self.root.join(name);
        match fs::symlink_metadata(&path) {
            Ok(_) => Ok(Some(read_private_file(&path, limit)?)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(io_error("native enrollment file inspection", &error)),
        }
    }
    fn sync_root(&self) -> Result<()> {
        self.check()?;
        File::open(&self.root)
            .and_then(|file| file.sync_all())
            .map_err(|error| io_error("native enrollment directory fsync", &error))
    }
    fn write_new(&self, name: &str, bytes: &[u8]) -> Result<File> {
        self.check()?;
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(self.root.join(name))
            .map_err(|error| io_error("native enrollment nonreplacement file create", &error))?;
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|error| io_error("native enrollment file mode", &error))?;
        file.write_all(bytes)
            .map_err(|error| io_error("native enrollment file write", &error))?;
        Ok(file)
    }

    pub(super) fn bind(&mut self, p: &Prepared, resume: bool, admitted_at: u64) -> Result<()> {
        if self.bound.is_some() {
            return Err("enrollment handle already used; reopen and explicitly resume after any uncertainty".into());
        }
        self.check()?;
        let active = self.read(ACTIVE, PROFILE_LIMIT)?;
        if active.as_ref().is_some_and(|bytes| bytes != &p.bytes) {
            return Err(
                "another active profile exists; active-case replacement is forbidden".into(),
            );
        }
        let retained = self.read(INTENT, INTENT_LIMIT)?;
        let bytes = if resume {
            retained.ok_or("resume requires the original durable enrollment intent")?
        } else {
            if retained.is_some()
                || active.is_some()
                || self.read(PENDING, PROFILE_LIMIT)?.is_some()
                || self.read(RECEIPT, INTENT_LIMIT)?.is_some()
            {
                return Err(
                    "enrollment state already exists; fresh enrollment cannot replace it".into(),
                );
            }
            let case = self
                .root
                .join(format!("case-{}", hex::encode(p.profile.mandate.case_id)));
            match fs::symlink_metadata(case) {
                Ok(_) => {
                    return Err(
                        "case recovery directory already exists; fresh enrollment is forbidden"
                            .into(),
                    )
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
                Err(error) => return Err(io_error("case recovery directory inspection", &error)),
            }
            let intent = Intent {
                schema: 1,
                case_id: hex::encode(p.profile.mandate.case_id),
                review_id: p.profile.review_id.clone(),
                account: p.profile.keychain_account(),
                profile_sha256: hex::encode(p.hash),
                profile_bytes: String::from_utf8(p.bytes.clone())
                    .map_err(|_| "native profile is not UTF-8")?,
                admitted_at,
            };
            let bytes = serde_json::to_vec(&intent)
                .map_err(|_| "public enrollment intent encoding failed")?;
            if bytes.len() as u64 > INTENT_LIMIT {
                return Err("public enrollment intent exceeds its bound".into());
            }
            let file = self.write_new(INTENT, &bytes)?;
            self.after(Phase::IntentWritten)?;
            file.sync_all()
                .map_err(|error| io_error("enrollment intent fsync", &error))?;
            self.sync_root()?;
            self.after(Phase::IntentDurable)?;
            bytes
        };
        let intent: Intent = serde_json::from_slice(&bytes)
            .map_err(|_| "retained enrollment intent is incomplete or has invalid fields")?;
        if intent.schema != 1
            || intent.case_id != hex::encode(p.profile.mandate.case_id)
            || intent.review_id != p.profile.review_id
            || intent.account != p.profile.keychain_account()
            || intent.profile_sha256 != hex::encode(p.hash)
            || intent.profile_bytes.as_bytes() != p.bytes
            || intent.admitted_at < p.evidence.reviewed_at
            || intent.admitted_at - p.evidence.reviewed_at > DAY
            || intent.admitted_at >= p.profile.mandate.valid_until
            || intent.admitted_at >= p.profile.admission.valid_until
        {
            return Err("retained intent does not bind this exact case, review, account, profile and original admission".into());
        }
        // Re-establish durability before using an intent left by an interrupted
        // fsync. Partial or altered records above refuse, never get repaired.
        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(self.root.join(INTENT))
            .and_then(|file| file.sync_all())
            .map_err(|error| io_error("retained intent fsync", &error))?;
        self.sync_root()?;
        self.bound = Some((intent, Sha256::digest(&bytes).into()));
        Ok(())
    }

    pub(super) fn publish(&mut self, p: &Prepared) -> Result<()> {
        if self.bound.is_none() {
            return Err(
                "profile publication requires bound durable intent and a verified seal".into(),
            );
        }
        self.check()?;
        match self.read(ACTIVE, PROFILE_LIMIT)? {
            Some(bytes) if bytes == p.bytes => (),
            Some(_) => return Err("active profile differs; replacement is forbidden".into()),
            None => {
                let pending = match self.read(PENDING, PROFILE_LIMIT)? {
                    Some(bytes) if bytes == p.bytes => OpenOptions::new().read(true)
                        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC).open(self.root.join(PENDING))
                        .map_err(|error| io_error("retained profile stage open", &error))?,
                    Some(_) => return Err("retained profile stage is incomplete or differs; no overwrite is permitted".into()),
                    None => self.write_new(PENDING, &p.bytes)?,
                };
                pending
                    .sync_all()
                    .map_err(|error| io_error("staged profile fsync", &error))?;
                self.after(Phase::ProfileStaged)?;
                self.check()?;
                let from = CString::new(self.root.join(PENDING).as_os_str().as_bytes())
                    .map_err(|_| "native stage path contains NUL")?;
                let to = CString::new(self.root.join(ACTIVE).as_os_str().as_bytes())
                    .map_err(|_| "native active path contains NUL")?;
                if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } != 0 {
                    return Err(io_error(
                        "atomic nonreplacement profile publication",
                        &std::io::Error::last_os_error(),
                    ));
                }
                self.after(Phase::ProfilePublished)?;
            }
        }
        if self.read(ACTIVE, PROFILE_LIMIT)?.as_deref() != Some(&p.bytes) {
            return Err("published profile changed or disappeared".into());
        }
        self.sync_root()?;
        self.after(Phase::DirectorySynced)?;
        let (intent, digest) = self.bound.as_ref().ok_or("enrollment intent was lost")?;
        let receipt = serde_json::to_vec(&Receipt {
            schema: 1,
            status: "enrolled-not-financially-qualified",
            intent_sha256: hex::encode(digest),
            case_id: &intent.case_id,
            review_id: &intent.review_id,
        })
        .map_err(|_| "public enrollment receipt encoding failed")?;
        match self.read(RECEIPT, INTENT_LIMIT)? {
            Some(bytes) if bytes == receipt => (),
            Some(_) => {
                return Err("retained enrollment receipt differs; no overwrite is permitted".into())
            }
            None => self
                .write_new(RECEIPT, &receipt)?
                .sync_all()
                .map_err(|error| io_error("enrollment receipt fsync", &error))?,
        }
        self.sync_root()?;
        self.after(Phase::ReceiptDurable)
    }
}

fn create_directory(path: &Path) -> Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {
            fs::set_permissions(path, fs::Permissions::from_mode(0o700))
                .map_err(|error| io_error("native directory permissions", &error))?;
            File::open(path.parent().ok_or("native directory parent is missing")?)
                .and_then(|file| file.sync_all())
                .map_err(|error| io_error("native directory creation fsync", &error))?;
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(io_error("native private directory create", &error)),
    }
}
