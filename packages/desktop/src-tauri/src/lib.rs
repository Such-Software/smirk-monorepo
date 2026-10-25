//! Native wallet IPC and separately gated offline enrollment entry point.
pub mod application;
pub mod local_swap;

#[cfg(feature = "native-ready-backup-file")]
pub mod native_ready_backup;
