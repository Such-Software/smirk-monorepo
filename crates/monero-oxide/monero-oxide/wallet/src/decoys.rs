use std_shims::{io, vec::Vec, string::ToString, collections::HashSet};

use zeroize::{Zeroize, ZeroizeOnDrop};

use rand_core::{RngCore, CryptoRng};
use rand_distr::{Distribution, Gamma};
#[cfg(not(feature = "std"))]
use rand_distr::num_traits::Float;

use crate::{
  DEFAULT_LOCK_WINDOW, COINBASE_LOCK_WINDOW, BLOCK_TIME,
  ed25519::{Scalar, Point, Commitment},
  ringct::clsag::Decoys,
  interface::{InterfaceError, TransactionsError, EvaluateUnlocked, ProvidesDecoys},
  output::OutputData,
  WalletOutput,
};

/// How many blocks past the spendable age a gamma draw below that age is spread over
/// (`RECENT_SPEND_WINDOW` in wallet2, which both Monero and Wownero set to 15 blocks).
const RECENT_WINDOW: u64 = 15;

/// The most candidate positions one selection may draw before it gives up.
///
/// Each draw is a gamma sample and a binary search, so this bounds a failing selection to tens of
/// milliseconds. A healthy chain accepts most draws and a young regtest chain about a quarter of
/// them; a distribution which rejects more than 99.99% of draws is one we should refuse rather
/// than sample forever. Without this bound, a distribution whose outputs all sit in its first
/// block (or behind positions already tried) spun this loop indefinitely without reaching an
/// `await`, so no caller-side timeout could interrupt it.
const MAX_CANDIDATE_DRAWS: usize = 250_000;

/// The chain constants decoy selection depends on.
///
/// The sampling is wallet2's `gamma_picker` on both chains. Only these constants differ, and using
/// the wrong ones skews ring ages away from the chain's real spend pattern, a fingerprint, and
/// on Wownero excludes outputs between 4 and 10 blocks old which every native wallet selects.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct DecoyParameters {
  /// `DIFFICULTY_TARGET_V2`, in seconds.
  block_time: usize,
  /// `CRYPTONOTE_DEFAULT_TX_SPENDABLE_AGE`, in blocks.
  spendable_age: usize,
  /// The coinbase unlock window currently enforced by consensus, in blocks.
  coinbase_lock_window: usize,
}

impl DecoyParameters {
  /// Monero: 120 second blocks, a 10 block spendable age and a 60 block coinbase unlock.
  pub const MONERO: Self = Self {
    block_time: BLOCK_TIME,
    spendable_age: DEFAULT_LOCK_WINDOW,
    coinbase_lock_window: COINBASE_LOCK_WINDOW,
  };

  /// Wownero v0.11: 300 second blocks, a 4 block spendable age, and the 288 block coinbase unlock
  /// (`CRYPTONOTE_MINED_MONEY_UNLOCK_WINDOW_V2`) that `Blockchain::prevalidate_miner_transaction`
  /// enforces.
  pub const WOWNERO: Self = Self { block_time: 300, spendable_age: 4, coinbase_lock_window: 288 };

  fn blocks_per_year(self) -> usize {
    (365 * 24 * 60 * 60) / self.block_time
  }

  /// wallet2's `DEFAULT_UNLOCK_TIME`, in seconds.
  #[allow(clippy::cast_precision_loss)]
  fn tip_application(self) -> f64 {
    (self.spendable_age * self.block_time) as f64
  }

  /// wallet2's `RECENT_SPEND_WINDOW`, in seconds.
  fn recent_window(self) -> u64 {
    RECENT_WINDOW * u64::try_from(self.block_time).expect("block time exceeded u64::MAX")
  }
}

fn internal(reason: &str) -> TransactionsError {
  InterfaceError::InternalError(reason.to_string()).into()
}

async fn select_n(
  rng: &mut (impl RngCore + CryptoRng),
  rpc: &impl ProvidesDecoys,
  parameters: DecoyParameters,
  block_number: usize,
  output_being_spent: &WalletOutput,
  ring_len: u8,
  fingerprintable_deterministic: bool,
) -> Result<Vec<(u64, [Point; 2])>, TransactionsError> {
  let lock_window = parameters.spendable_age;
  if block_number <= lock_window {
    Err(InterfaceError::InternalError("not enough blocks to select decoys".to_string()))?;
  }
  if block_number > rpc.latest_block_number().await? {
    Err(InterfaceError::InternalError(
      "decoys being requested from blocks this node doesn't have".to_string(),
    ))?;
  }

  // Get the distribution, which the interface has checked never decreases
  let distribution = rpc.ringct_output_distribution(..= block_number).await?;
  if distribution.len() < lock_window {
    Err(InterfaceError::InternalError("not enough blocks to select decoys".to_string()))?;
  }
  let highest_output_exclusive_bound = distribution[distribution.len() - lock_window];
  // This assumes that each miner TX had one output (as sane) and checks we have sufficient
  // outputs even when excluding them (due to their own timelock requirements)
  // Considering this a temporal error for very new chains, it's sufficiently sane to have
  if highest_output_exclusive_bound.saturating_sub(
    u64::try_from(parameters.coinbase_lock_window).expect("coinbase lock window exceeds 2^{64}"),
  ) < u64::from(ring_len)
  {
    Err(InterfaceError::InternalError("not enough decoy candidates".to_string()))?;
  }

  // Determine the outputs per second
  #[allow(clippy::cast_precision_loss)]
  let per_second = {
    let blocks = distribution.len().min(parameters.blocks_per_year());
    let initial = distribution[distribution.len().saturating_sub(blocks + 1)];
    let outputs = distribution[distribution.len() - 1].saturating_sub(initial);
    (outputs as f64) / ((blocks * parameters.block_time) as f64)
  };
  // With no outputs in the window every draw maps to the same position, so selection could only
  // ever repeat itself. wallet2 refuses this too ("No rct outputs").
  if !(per_second.is_finite() && (per_second > 0.0)) {
    Err(internal("the output distribution shows no recent outputs to select decoys from"))?;
  }

  let output_being_spent_index = output_being_spent.relative_id.index_on_blockchain;

  // Don't select the real output
  let mut do_not_select = HashSet::new();
  do_not_select.insert(output_being_spent_index);

  let decoy_count = usize::from(ring_len - 1);
  let mut res = Vec::with_capacity(decoy_count);

  let mut first_iter = true;
  let mut iters = 0;
  let mut draws = 0;
  // Iterates until we have enough decoys
  // If an iteration only returns a partial set of decoys, the remainder will be obvious as decoys
  // to the RPC
  // The length of that remainder is expected to be minimal
  while res.len() != decoy_count {
    {
      iters += 1;
      #[cfg(not(test))]
      const MAX_ITERS: usize = 10;
      // When testing on fresh chains, increased iterations can be useful and we don't necessitate
      // reasonable performance
      #[cfg(test)]
      const MAX_ITERS: usize = 1000;
      // Ensure this isn't infinitely looping
      // We check both that we aren't at the maximum amount of iterations and that the not-yet
      // selected candidates exceed the amount of candidates necessary to trigger the next iteration
      if (iters == MAX_ITERS) ||
        (highest_output_exclusive_bound.saturating_sub(
          u64::try_from(do_not_select.len()).expect("amount of ignored decoys exceeds 2^{64}"),
        ) < u64::from(ring_len))
      {
        Err(InterfaceError::InternalError("hit decoy selection round limit".to_string()))?;
      }
    }

    let remaining = decoy_count - res.len();
    let mut candidates = Vec::with_capacity(remaining);
    while candidates.len() != remaining {
      draws += 1;
      if draws > MAX_CANDIDATE_DRAWS {
        Err(internal(
          "decoy selection rejected nearly every position the output distribution offered",
        ))?;
      }

      // Use a gamma distribution, as Monero does
      // https://github.com/monero-project/monero/blob/cc73fe71162d564ffda8e549b79a350bca53c45
      //   /src/wallet/wallet2.cpp#L142-L143
      let mut age = Gamma::<f64>::new(19.28, 1.0 / 1.61)
        .expect("constant Gamma distribution could no longer be created")
        .sample(rng)
        .exp();
      #[allow(clippy::cast_precision_loss)]
      if age > parameters.tip_application() {
        age -= parameters.tip_application();
      } else {
        // f64 does not have try_from available, which is why these are written with `as`
        age = (rng.next_u64() % parameters.recent_window()) as f64;
      }

      #[allow(clippy::cast_sign_loss, clippy::cast_possible_truncation)]
      let o = (age * per_second) as u64;
      if o < highest_output_exclusive_bound {
        // Find which block this points to
        let i = distribution.partition_point(|s| *s < (highest_output_exclusive_bound - 1 - o));
        let prev = i.saturating_sub(1);
        let n = distribution[i].checked_sub(distribution[prev]).ok_or_else(|| {
          InterfaceError::InternalError("RPC returned non-monotonic distribution".to_string())
        })?;
        if n != 0 {
          // Select an output from within this block
          let o = distribution[prev] + (rng.next_u64() % n);
          if !do_not_select.contains(&o) {
            candidates.push(o);
            // This output will either be used or is unusable
            // In either case, we should not try it again
            do_not_select.insert(o);
          }
        }
      }
    }

    // If this is the first time we're requesting these outputs, include the real one as well
    // Prevents the node we're connected to from having a list of known decoys and then seeing a
    // TX which uses all of them, with one additional output (the true spend)
    let real_index = if first_iter {
      first_iter = false;

      candidates.push(output_being_spent_index);
      // Sort candidates so the real spends aren't the ones at the end
      candidates.sort();
      Some(
        candidates
          .binary_search(&output_being_spent_index)
          .map_err(|_| internal("selected a ring which didn't include the real spend"))?,
      )
    } else {
      None
    };

    for (i, output) in rpc
      .unlocked_ringct_outputs(
        &candidates,
        if fingerprintable_deterministic {
          EvaluateUnlocked::FingerprintableDeterministic { block_number }
        } else {
          EvaluateUnlocked::Normal
        },
      )
      .await?
      .iter_mut()
      .enumerate()
    {
      // https://github.com/monero-oxide/monero-oxide/issues/56
      if real_index == Some(i) {
        if (Some(output_being_spent.key()) != output.map(|[key, _commitment]| key)) ||
          (Some(output_being_spent.commitment().commit()) !=
            output.map(|[_key, commitment]| commitment))
        {
          Err(InterfaceError::InvalidInterface(
            "node presented different view of output we're trying to spend".to_string(),
          ))?;
        }

        continue;
      }

      // If this is an unlocked output, push it to the result
      if let Some(output) = output.take() {
        // Unless torsion is present
        // https://github.com/monero-project/monero/blob/893916ad091a92e765ce3241b94e706ad012b62a
        //   /src/wallet/wallet2.cpp#L9050-L9060
        {
          let [key, commitment] = output;
          if !(key.into().is_torsion_free() && commitment.into().is_torsion_free()) {
            continue;
          }
        }
        res.push((candidates[i], output));
      }
    }
  }

  Ok(res)
}

async fn select_decoys<R: RngCore + CryptoRng>(
  rng: &mut R,
  rpc: &impl ProvidesDecoys,
  parameters: DecoyParameters,
  ring_len: u8,
  block_number: usize,
  input: &WalletOutput,
  fingerprintable_deterministic: bool,
) -> Result<Decoys, TransactionsError> {
  if ring_len == 0 {
    Err(InterfaceError::InternalError("requesting a ring of length 0".to_string()))?;
  }

  // Select all decoys for this transaction, assuming we generate a sane transaction
  // We should almost never naturally generate an insane transaction, hence why this doesn't
  // bother with an overage
  let decoys =
    select_n(rng, rpc, parameters, block_number, input, ring_len, fingerprintable_deterministic)
      .await?;

  // Form the complete ring
  let mut ring = decoys;
  ring.push((input.relative_id.index_on_blockchain, [input.key(), input.commitment().commit()]));
  ring.sort_by(|a, b| a.0.cmp(&b.0));

  /*
    Monero does have sanity checks which it applies to the selected ring.

    They're statistically unlikely to be hit and only occur when the transaction is published over
    the RPC (so they are not a relay rule). The RPC allows disabling them, which our RPC
    implementations do to ensure they don't pose a problem.

    They aren't worth the complexity to implement here, especially since they're non-deterministic.
  */

  // We need to convert our positional indexes to offset indexes. Every position is distinct, so
  // after sorting each offset is positive; a repeat would encode as zero, which `Decoys::new`
  // refuses rather than us panicking on it.
  let mut offsets = Vec::with_capacity(ring.len());
  {
    offsets.push(ring[0].0);
    for m in 1 .. ring.len() {
      offsets.push(ring[m].0 - ring[m - 1].0);
    }
  }

  let signer_index =
    u8::try_from(ring.partition_point(|x| x.0 < input.relative_id.index_on_blockchain))
      .map_err(|_| internal("ring of size <= u8::MAX had an index exceeding u8::MAX"))?;
  Decoys::new(offsets, signer_index, ring.into_iter().map(|output| output.1).collect())
    .ok_or_else(|| internal("selected a syntactically-invalid set of Decoys"))
}

/// An output with decoys selected.
///
/// The `Debug` implementation may reveal every value within its memory.
#[derive(Clone, Debug, Zeroize, ZeroizeOnDrop)]
pub struct OutputWithDecoys {
  output: OutputData,
  decoys: Decoys,
}

impl PartialEq for OutputWithDecoys {
  fn eq(&self, other: &Self) -> bool {
    bool::from(self.output.ct_eq(&other.output) & self.decoys.ct_eq(&other.decoys))
  }
}
impl Eq for OutputWithDecoys {}

impl OutputWithDecoys {
  /// Select decoys for this output.
  ///
  /// The methodology used to sample decoys SHOULD prevent an RPC controlled by a passive adversary
  /// from discovering the output actually being spent. An RPC controlled by an active adversary,
  /// one who deliberately yields non-standard responses and provides a malicious view of the
  /// Monero blockchain, may still be able to identify the output being spent. For privacy, please
  /// only connect to trusted RPCs.
  pub async fn new(
    rng: &mut (impl Send + Sync + RngCore + CryptoRng),
    rpc: &impl ProvidesDecoys,
    ring_len: u8,
    block_number: usize,
    output: WalletOutput,
  ) -> Result<OutputWithDecoys, TransactionsError> {
    Self::new_for_chain(rng, rpc, DecoyParameters::MONERO, ring_len, block_number, output).await
  }

  /// Select decoys for this output, sampling as the given chain's native wallet does.
  ///
  /// [`OutputWithDecoys::new`] is this with [`DecoyParameters::MONERO`]. The same privacy caveats
  /// apply: only connect to trusted RPCs.
  pub async fn new_for_chain(
    rng: &mut (impl Send + Sync + RngCore + CryptoRng),
    rpc: &impl ProvidesDecoys,
    parameters: DecoyParameters,
    ring_len: u8,
    block_number: usize,
    output: WalletOutput,
  ) -> Result<OutputWithDecoys, TransactionsError> {
    let decoys =
      select_decoys(rng, rpc, parameters, ring_len, block_number, &output, false).await?;
    Ok(OutputWithDecoys { output: output.data.clone(), decoys })
  }

  /// Select a set of decoys for this output with a deterministic process.
  ///
  /// This function will always output the same set of decoys when called with the same arguments.
  /// This makes it very useful in multisignature contexts, where instead of having one participant
  /// select the decoys, everyone can locally select the decoys while coming to the same result.
  ///
  /// The set of decoys selected may be fingerprintable as having been produced by this
  /// methodology.
  ///
  /// This samples with Monero's constants, and the RPC's deterministic unlock rule applies
  /// Monero's 10 block spendable age, so it is not suited to Wownero.
  ///
  /// The methodology used to sample decoys SHOULD prevent an RPC controlled by a passive adversary
  /// from discovering the output actually being spent. An RPC controlled by an active adversary,
  /// one who deliberately yields non-standard responses and provides a malicious view of the
  /// Monero blockchain, may still be able to identify the output being spent. For privacy, please
  /// only connect to trusted RPCs.
  pub async fn fingerprintable_deterministic_new(
    rng: &mut (impl Send + Sync + RngCore + CryptoRng),
    rpc: &impl ProvidesDecoys,
    ring_len: u8,
    block_number: usize,
    output: WalletOutput,
  ) -> Result<OutputWithDecoys, TransactionsError> {
    let decoys =
      select_decoys(rng, rpc, DecoyParameters::MONERO, ring_len, block_number, &output, true)
        .await?;
    Ok(OutputWithDecoys { output: output.data.clone(), decoys })
  }

  /// The key this output may be spent by.
  pub fn key(&self) -> Point {
    self.output.key()
  }

  /// The scalar to add to the private spend key for it to be the discrete logarithm of this
  /// output's key.
  pub fn key_offset(&self) -> Scalar {
    self.output.key_offset
  }

  /// The commitment this output created.
  pub fn commitment(&self) -> &Commitment {
    &self.output.commitment
  }

  /// The decoys this output selected.
  pub fn decoys(&self) -> &Decoys {
    &self.decoys
  }

  /// Write the OutputWithDecoys.
  ///
  /// This is not a Monero protocol defined struct, and this is accordingly not a Monero protocol
  /// defined serialization. This may run in time variable to its value.
  pub fn write<W: io::Write>(&self, w: &mut W) -> io::Result<()> {
    self.output.write(w)?;
    self.decoys.write(w)
  }

  /// Serialize the OutputWithDecoys to a `Vec<u8>`.
  ///
  /// This is not a Monero protocol defined struct, and this is accordingly not a Monero protocol
  /// defined serialization. This may run in time variable to its value.
  pub fn serialize(&self) -> Vec<u8> {
    let mut serialized = Vec::with_capacity(128);
    self.write(&mut serialized).expect("write failed but <Vec as io::Write> doesn't fail");
    serialized
  }

  /// Read an OutputWithDecoys.
  ///
  /// This is not a Monero protocol defined struct, and this is accordingly not a Monero protocol
  /// defined serialization. This may run in time variable to its value.
  pub fn read<R: io::Read>(r: &mut R) -> io::Result<Self> {
    Ok(Self { output: OutputData::read(r)?, decoys: Decoys::read(r)? })
  }
}

#[cfg(test)]
mod tests;
