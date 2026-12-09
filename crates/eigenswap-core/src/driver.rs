//! Drives durable transitions without choosing a store or network transport.
use crate::machine::{
    step, Effect, Event, Progress, State, SwapRecord, TakerPolicy, WriteAcknowledged,
};
use std::{collections::VecDeque, future::Future};

/// Where a state is made durable before its effects are performed (FSM-10).
pub trait Journal {
    /// Storage error returned by the selected journal.
    type Error;
    /// An exclusively known funding script, when all lock inputs came from one script.
    fn funding_script(&self) -> Option<&[u8]> {
        None
    }
    /// Writes the entry and reads it back. Returns only when it is durable.
    fn persist(&mut self, state: &State, progress: &Progress) -> Result<(), Self::Error>;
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
) -> Result<(), J::Error> {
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
