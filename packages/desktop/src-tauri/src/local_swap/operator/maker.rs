//! One publication and one separately supplied acceptance in the same session.

use super::*;
use serde::Deserialize;
use std::io::BufRead;
use std::sync::mpsc::{self, Receiver, TryRecvError};

const INPUT_LIMIT: usize = 512;
const INPUT_POLL: Duration = Duration::from_millis(100);

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum DecisionOperation {
    Accept,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Decision {
    operation: DecisionOperation,
    case_id: String,
    review_id: String,
    offer_id: String,
    bid_id: String,
}

impl Decision {
    fn parse(data: &[u8]) -> Result<Self> {
        if data.len() > INPUT_LIMIT || data.last() != Some(&b'\n') {
            return Err(
                "maker acceptance requires one bounded newline-terminated public command".into(),
            );
        }
        serde_json::from_slice(data)
            .map_err(|_| "maker acceptance command has invalid or unexpected public fields".into())
    }

    fn bind(self, options: &Options, offer: MessageId) -> Result<MessageId> {
        let DecisionOperation::Accept = self.operation;
        if self.case_id != options.binding.case_id
            || self.review_id != options.binding.review_id
            || self.offer_id != offer.to_hex()
        {
            return Err(
                "maker acceptance differs from the exact published case, review or offer".into(),
            );
        }
        MessageId::from_hex(&self.bid_id)
            .map_err(|_| "maker acceptance requires one canonical nonzero bid identifier".into())
    }
}

fn read_decision(input: impl BufRead) -> Result<Decision> {
    // At most 513 public bytes are read. A blocked worker never delays the
    // main watch bound and cannot access custody or reopen a controller.
    let mut data = Vec::new();
    input
        .take((INPUT_LIMIT + 1) as u64)
        .read_until(b'\n', &mut data)
        .map_err(|error| {
            format!(
                "maker acceptance input failed ({:?}, OS {:?})",
                error.kind(),
                error.raw_os_error()
            )
        })?;
    if data.is_empty() {
        return Err("maker acceptance input closed; no bid was accepted".into());
    }
    Decision::parse(&data)
}

pub(super) struct StdinDecision {
    receiver: Receiver<Result<Decision>>,
}

impl StdinDecision {
    pub(super) fn start() -> Result<Self> {
        Self::spawn(|| read_decision(std::io::stdin().lock()))
    }

    pub(super) fn spawn(read: impl FnOnce() -> Result<Decision> + Send + 'static) -> Result<Self> {
        let (sender, receiver) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("public-maker-decision".into())
            .spawn(move || {
                let _ = sender.send(read());
            })
            .map_err(|error| {
                format!(
                    "maker acceptance reader failed ({:?}, OS {:?})",
                    error.kind(),
                    error.raw_os_error()
                )
            })?;
        Ok(Self { receiver })
    }

    pub(super) fn poll(&self) -> Result<Option<Decision>> {
        match self.receiver.try_recv() {
            Ok(decision) => decision.map(Some),
            Err(TryRecvError::Empty) => Ok(None),
            Err(TryRecvError::Disconnected) => {
                Err("maker acceptance reader closed; no retry is permitted".into())
            }
        }
    }
}

pub(super) fn publish_and_accept(
    options: &Options,
    host: &mut impl Host,
    opened: &Review,
    report: &mut impl FnMut(&Review) -> Result<()>,
) -> Result<Option<MessageId>> {
    if opened.control != "authoring" || opened.offer_id.is_some() || opened.bid_id.is_some() {
        return Err(
            "make requires a fresh authoring session; a retained case cannot republish".into(),
        );
    }
    if host.elapsed() >= options.watch {
        return Ok(None);
    }
    // A failed or uncertain publication never starts acceptance input.
    let published = host.publish(&options.binding)?;
    check_view(&published, options)?;
    if published.bid_id.is_some() {
        return Err("maker publication unexpectedly includes a bid".into());
    }
    let offer = MessageId::from_hex(
        published
            .offer_id
            .as_deref()
            .ok_or("maker publication has no retained offer receipt")?,
    )
    .map_err(|_| "maker publication has an invalid retained offer identifier")?;
    report(&published)?;
    if published.control != "authoring" {
        return Err("maker publication is retained but its acceptance window is closed".into());
    }
    loop {
        if host.elapsed() >= options.watch {
            return Ok(None);
        }
        if let Some(decision) = host.acceptance()? {
            let bid = decision.bind(options, offer)?;
            if host.elapsed() >= options.watch {
                return Ok(None);
            }
            // Re-read the public binding and expiry after the separate decision.
            // The live controller still checks exact peer, terms and state 3.
            let checked = host.inspect(options)?;
            check_view(&checked, options)?;
            if host.elapsed() >= options.watch {
                return Ok(None);
            }
            let accepted = host.accept(&options.binding, bid)?;
            check_view(&accepted, options)?;
            if !matches!(accepted.control, "authoring" | "disabled")
                || accepted.offer_id.as_deref() != Some(offer.to_hex().as_str())
                || accepted.bid_id.as_deref() != Some(bid.to_hex().as_str())
            {
                return Err("maker acceptance has no exact retained offer and bid receipt".into());
            }
            report(&accepted)?;
            return Ok(Some(bid));
        }
        let remaining = options.watch.saturating_sub(host.elapsed());
        if !remaining.is_zero() {
            host.sleep(INPUT_POLL.min(remaining));
        }
    }
}

#[cfg(test)]
mod tests;
