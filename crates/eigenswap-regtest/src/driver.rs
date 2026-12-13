//! Regtest implementations of the shared durable state driver.
pub use crate::live::{run, waiting_for, Live, Outcome, RunOptions, Snapshot, Standing};
use crate::store::{StoreError, SwapDir};
pub use eigenswap_core::driver::{advance, Actions, Journal, Position};
use eigenswap_core::machine::{Progress, State};

impl Journal for SwapDir {
    type Error = StoreError;
    fn persist(&mut self, state: &State, progress: &Progress) -> Result<(), StoreError> {
        self.append_state(state, progress).map(|_| ())
    }
}

/// The name of a state, as it appears in output and in `--stop-after`.
#[must_use]
pub fn state_name(state: &State) -> String {
    format!("{state:?}")
        .chars()
        .take_while(char::is_ascii_alphanumeric)
        .collect()
}

/// `BtcLocked` as `btc-locked`.
#[must_use]
pub fn kebab(name: &str) -> String {
    let mut out = String::new();
    for (index, character) in name.chars().enumerate() {
        if character.is_ascii_uppercase() && index > 0 {
            out.push('-');
        }
        out.push(character.to_ascii_lowercase());
    }
    out
}
