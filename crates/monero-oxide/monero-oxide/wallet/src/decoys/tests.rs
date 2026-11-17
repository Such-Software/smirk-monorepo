use core::{
  future::Future,
  ops::{Bound, RangeBounds},
  pin::pin,
  task::{Context, Poll, Waker},
};
use std_shims::{vec, vec::Vec};

use rand_core::SeedableRng;
use rand_chacha::ChaCha20Rng;

use crate::{
  ed25519::{Scalar, Point, Commitment},
  transaction::Timelock,
  interface::{
    InterfaceError, TransactionsError, EvaluateUnlocked, ProvidesBlockchainMeta,
    ProvidesUnvalidatedDecoys,
  },
  output::{AbsoluteId, RelativeId, OutputData, Metadata},
  WalletOutput,
};

use super::*;

/// The fakes never wait on anything, so polling until ready is enough.
fn run<F: Future>(future: F) -> F::Output {
  let mut future = pin!(future);
  let mut context = Context::from_waker(Waker::noop());
  loop {
    if let Poll::Ready(value) = future.as_mut().poll(&mut context) {
      return value;
    }
  }
}

fn member(index: u64) -> [Point; 2] {
  let point = Commitment::new(Scalar::ONE, index).commit();
  [point, point]
}

const REAL_INDEX: u64 = 20_000;

fn real_output() -> WalletOutput {
  WalletOutput {
    absolute_id: AbsoluteId { transaction: [0; 32], index_in_transaction: 0 },
    relative_id: RelativeId { index_on_blockchain: REAL_INDEX },
    data: OutputData {
      key: member(REAL_INDEX)[0],
      key_offset: Scalar::ZERO,
      commitment: Commitment::new(Scalar::ONE, REAL_INDEX),
    },
    metadata: Metadata {
      additional_timelock: Timelock::None,
      subaddress: None,
      payment_id: None,
      arbitrary_data: vec![],
    },
  }
}

/// A daemon serving a fixed cumulative output distribution.
struct Daemon {
  distribution: Vec<u64>,
  every_decoy_locked: bool,
}

impl Daemon {
  /// `blocks` blocks of `per_block` outputs each.
  fn steady(blocks: u64, per_block: u64) -> Self {
    Daemon {
      distribution: (1 ..= blocks).map(|block| block * per_block).collect(),
      every_decoy_locked: false,
    }
  }

  fn tip(&self) -> usize {
    self.distribution.len() - 1
  }
}

impl ProvidesBlockchainMeta for Daemon {
  async fn latest_block_number(&self) -> Result<usize, InterfaceError> {
    Ok(self.tip())
  }
}

impl ProvidesUnvalidatedDecoys for Daemon {
  async fn ringct_output_distribution(
    &self,
    range: impl Send + RangeBounds<usize>,
  ) -> Result<Vec<u64>, InterfaceError> {
    let start = match range.start_bound() {
      Bound::Included(start) => *start,
      Bound::Excluded(start) => start + 1,
      Bound::Unbounded => 0,
    };
    let end = match range.end_bound() {
      Bound::Included(end) => end + 1,
      Bound::Excluded(end) => *end,
      Bound::Unbounded => self.distribution.len(),
    };
    Ok(self.distribution[start .. end.min(self.distribution.len())].to_vec())
  }

  async fn unlocked_ringct_outputs(
    &self,
    indexes: &[u64],
    _evaluate_unlocked: EvaluateUnlocked,
  ) -> Result<Vec<Option<[Point; 2]>>, TransactionsError> {
    Ok(
      indexes
        .iter()
        .map(|index| ((*index == REAL_INDEX) || !self.every_decoy_locked).then(|| member(*index)))
        .collect(),
    )
  }
}

fn select(
  daemon: &Daemon,
  parameters: DecoyParameters,
  ring_len: u8,
  seed: u8,
) -> Result<OutputWithDecoys, TransactionsError> {
  run(OutputWithDecoys::new_for_chain(
    &mut ChaCha20Rng::from_seed([seed; 32]),
    daemon,
    parameters,
    ring_len,
    daemon.tip(),
    real_output(),
  ))
}

/// The positions the selection made before it was bounded and parameterized, for this seed and
/// chain. Matching them shows the Monero path still samples exactly as before whenever it
/// succeeds, which also keeps deterministic selection agreeing across versions.
const MONERO_POSITIONS_BEFORE_THE_FIX: [u64; 16] = [
  3862, 10990, 20000, 20701, 23216, 23272, 28272, 29628, 30792, 33892, 35506, 36136, 36515, 36857,
  39127, 39802,
];

#[test]
fn monero_selection_is_unchanged_when_it_succeeds() {
  let daemon = Daemon::steady(2_000, 20);
  let monero = run(OutputWithDecoys::new(
    &mut ChaCha20Rng::from_seed([7; 32]),
    &daemon,
    16,
    daemon.tip(),
    real_output(),
  ))
  .unwrap();
  assert_eq!(monero.decoys().positions(), MONERO_POSITIONS_BEFORE_THE_FIX);
}

fn assert_well_formed(selected: &OutputWithDecoys, ring_len: u8) {
  let positions = selected.decoys().positions();
  assert_eq!(positions.len(), usize::from(ring_len));
  assert!(positions.windows(2).all(|pair| pair[0] < pair[1]), "positions repeat: {positions:?}");
  assert_eq!(positions[usize::from(selected.decoys().signer_index())], REAL_INDEX);
}

#[test]
fn both_chains_build_full_rings_of_distinct_members() {
  let daemon = Daemon::steady(2_000, 20);
  for seed in 0 .. 20 {
    assert_well_formed(&select(&daemon, DecoyParameters::MONERO, 16, seed).unwrap(), 16);
    assert_well_formed(&select(&daemon, DecoyParameters::WOWNERO, 22, seed).unwrap(), 22);
  }
}

#[test]
fn each_chain_keeps_to_its_own_spendable_age() {
  // Outputs 4 to 9 blocks old are spendable on Wownero and still locked on Monero.
  let daemon = Daemon::steady(2_000, 20);
  let monero_bound = daemon.distribution[daemon.distribution.len() - 10];
  let wownero_bound = daemon.distribution[daemon.distribution.len() - 4];

  let mut wownero_used_the_gap = false;
  for seed in 0 .. 100 {
    let monero = select(&daemon, DecoyParameters::MONERO, 16, seed).unwrap();
    assert!(monero.decoys().positions().iter().all(|position| *position < monero_bound));

    let wownero = select(&daemon, DecoyParameters::WOWNERO, 22, seed).unwrap();
    let positions = wownero.decoys().positions();
    assert!(positions.iter().all(|position| *position < wownero_bound));
    wownero_used_the_gap |= positions.iter().any(|position| *position >= monero_bound);
  }
  assert!(wownero_used_the_gap, "Wownero rings never reached outputs Monero would still lock");
}

/// Hostile or broken distributions must end in an error, never a spin. A test that hangs here is
/// the failure this guards against.
#[test]
fn a_distribution_with_no_recent_outputs_is_refused() {
  // Every output sits before the year this samples, so every draw maps to one position.
  let daemon = Daemon { distribution: vec![5_000; 2_000], every_decoy_locked: false };
  for parameters in [DecoyParameters::MONERO, DecoyParameters::WOWNERO] {
    assert!(select(&daemon, parameters, 16, 1).is_err());
  }
}

#[test]
fn a_distribution_offering_only_unusable_positions_is_refused() {
  // One recent output keeps the output rate positive, but it is so low that every draw lands on
  // the first block, whose outputs cannot be addressed. The unbounded loop spun here forever.
  let mut distribution = vec![5_000; 1_999];
  distribution.push(5_001);
  let daemon = Daemon { distribution, every_decoy_locked: false };
  for parameters in [DecoyParameters::MONERO, DecoyParameters::WOWNERO] {
    assert!(select(&daemon, parameters, 16, 1).is_err());
  }
}

#[test]
fn a_daemon_calling_every_decoy_locked_is_refused() {
  let daemon = Daemon { every_decoy_locked: true, ..Daemon::steady(2_000, 20) };
  for parameters in [DecoyParameters::MONERO, DecoyParameters::WOWNERO] {
    assert!(select(&daemon, parameters, 16, 1).is_err());
  }
}

#[test]
fn a_chain_too_small_for_the_ring_is_refused() {
  // 30 outputs cannot hold a 22 member ring once the newest blocks are excluded.
  let daemon = Daemon::steady(30, 1);
  for parameters in [DecoyParameters::MONERO, DecoyParameters::WOWNERO] {
    assert!(select(&daemon, parameters, 22, 1).is_err());
  }
}
