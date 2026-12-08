//! The driver around `eigenswap_core::machine::step`.
//!
//! [`advance`] is the whole discipline of FSM-9, FSM-10 and FSM-15 in one
//! place: compute the transition, write the next state and read it back,
//! and only then release and perform its effects. Events produced by
//! effects go through the same path, in order.
//!
//! [`Live`], in `crate::live`, performs effects against the regtest
//! environment and feeds the machine what it observes.

use std::{collections::VecDeque, future::Future};

use eigenswap_core::machine::{
    step, Effect, Event, Progress, State, SwapRecord, TakerPolicy, WriteAcknowledged,
};

pub use crate::live::{run, waiting_for, Live, Outcome, RunOptions, Snapshot, Standing};
use crate::store::{StoreError, SwapDir};

/// Where a state is made durable before its effects are performed (FSM-10).
pub trait Journal {
    /// An exclusively known funding script, when all lock inputs came from one script.
    fn funding_script(&self) -> Option<&[u8]> {
        None
    }
    /// Writes the entry and reads it back. Returns only when it is durable.
    fn persist(&mut self, state: &State, progress: &Progress) -> Result<(), StoreError>;
}

impl Journal for SwapDir {
    fn persist(&mut self, state: &State, progress: &Progress) -> Result<(), StoreError> {
        self.append_state(state, progress).map(|_| ())
    }
}

/// Performs effects. Returns the events an effect produced at once.
pub trait Actions {
    /// Performs one effect. Every effect is safe to repeat (FSM-54).
    fn perform(&mut self, effect: Effect) -> impl Future<Output = Vec<Event>> + Send;
}

/// The durable position of a swap.
#[derive(Clone, Debug)]
pub struct Position {
    /// The current state.
    pub state: State,
    /// The progress stored with it.
    pub progress: Progress,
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

/// Feeds one event to the machine and everything that follows from it.
///
/// For each transition: the next state is written and read back, then the
/// transition is committed, then its effects are performed, in that order
/// and never in another (FSM-10, FSM-15). A failed write stops everything:
/// no effect of an unwritten state is ever performed.
pub async fn advance<J: Journal, A: Actions>(
    record: &SwapRecord,
    policy: &TakerPolicy,
    journal: &mut J,
    actions: &mut A,
    position: &mut Position,
    event: Event,
) -> Result<(), StoreError> {
    let mut queue = VecDeque::from([event]);
    while let Some(event) = queue.pop_front() {
        let transition = step(record, policy, &position.progress, &position.state, &event);
        journal.persist(transition.next_state(), &transition.next_progress())?;
        let (state, progress, effects) =
            transition.commit(WriteAcknowledged::state_was_written_and_read_back());
        position.state = state;
        position.progress = progress;
        for effect in effects {
            queue.extend(actions.perform(effect).await);
        }
    }
    Ok(())
}
