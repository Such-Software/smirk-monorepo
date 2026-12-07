//! Native wallet IPC and separately gated offline enrollment entry point.
#[cfg(all(
    feature = "native-first-leader",
    any(feature = "local-swap-engine", feature = "local-swap-enrollment")
))]
compile_error!("native first leader cannot share a build with legacy local swap qualification");

pub mod application;
pub mod egress;
pub mod browser_status;
pub mod desktop_signer;
pub mod local_swap;
#[cfg(all(unix, feature = "eigen-regtest"))]
pub mod eigen_regtest;

#[cfg(feature = "native-first-leader")]
pub mod native_first_leader;

#[cfg(feature = "native-ready-backup-file")]
pub mod native_ready_backup;

pub mod wallet_store;
#[cfg(feature = "private-transport")]
pub mod private_transport;
