//! Diagnostics: one line per event on stderr and in `harness.log` of the
//! data directory. Stdout carries only the final JSON object of a command.
//!
//! Secret keys are never logged unless the caller passed `--debug-secrets`;
//! [`Log::secret`] is the only way a secret reaches a log line.

use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

/// Seconds since the Unix epoch.
#[must_use]
pub fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

/// The harness log.
#[derive(Debug)]
pub struct Log {
    file: Option<PathBuf>,
    debug_secrets: bool,
    lock: Mutex<()>,
}

impl Log {
    /// A log that also appends to `harness.log` in `data_dir`, when given.
    #[must_use]
    pub fn new(data_dir: Option<&Path>, debug_secrets: bool) -> Self {
        Self {
            file: data_dir.map(|dir| dir.join("harness.log")),
            debug_secrets,
            lock: Mutex::new(()),
        }
    }

    fn line(&self, level: &str, message: &str) {
        let line = format!("{} {level} {message}\n", now_secs());
        let _guard = self.lock.lock();
        eprint!("{line}");
        if let Some(path) = &self.file {
            // RVW-25: the log names transactions, amounts and peers.
            if let Ok(mut file) = crate::store::append_private(path) {
                let _ = file.write_all(line.as_bytes());
            }
        }
    }

    /// Something that happened.
    pub fn info(&self, message: impl AsRef<str>) {
        self.line("INFO", message.as_ref());
    }

    /// Something that went wrong and was handled or will be retried.
    pub fn warn(&self, message: impl AsRef<str>) {
        self.line("WARN", message.as_ref());
    }

    /// A secret, logged only with `--debug-secrets`.
    pub fn secret(&self, name: &str, value: impl FnOnce() -> String) {
        if self.debug_secrets {
            self.line("SECRET", &format!("{name} = {}", value()));
        }
    }
}
