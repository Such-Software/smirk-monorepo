//! Setup stream framing: an unsigned LEB128 length followed by that many
//! payload bytes (SET-4 to SET-6).

use crate::{params::SETUP_MAX_FRAME_PAYLOAD, wire::WireError};

/// Longest length prefix of a legitimate frame: 307,200 needs three bytes.
const MAX_LENGTH_PREFIX: usize = 3;

/// Most bytes the reader holds between calls: two maximal frames. A caller
/// that drains complete frames after each push never reaches it.
const MAX_BUFFERED: usize = 2 * (SETUP_MAX_FRAME_PAYLOAD + MAX_LENGTH_PREFIX);

/// Frames one payload: minimal varint length, then the payload (SET-4).
/// Refuses a payload above 307,200 bytes (SET-5).
pub fn encode_frame(payload: &[u8]) -> Result<Vec<u8>, WireError> {
    if payload.len() > SETUP_MAX_FRAME_PAYLOAD {
        return Err(WireError::TooLarge {
            what: "setup frame payload",
            actual: payload.len(),
            limit: SETUP_MAX_FRAME_PAYLOAD,
        });
    }
    let mut out = Vec::with_capacity(payload.len() + MAX_LENGTH_PREFIX);
    let mut remaining = payload.len();
    loop {
        let low = u8::try_from(remaining & 0x7f).expect("masked to seven bits");
        remaining >>= 7;
        if remaining == 0 {
            out.push(low);
            break;
        }
        out.push(low | 0x80);
    }
    out.extend_from_slice(payload);
    Ok(out)
}

/// Reassembles frames from transport reads. One reader lives for the whole
/// stream, so a frame read ahead of the one being processed is kept (SET-6).
#[derive(Clone, Debug, Default)]
pub struct FrameReader {
    buffer: Vec<u8>,
}

impl FrameReader {
    /// A reader with an empty buffer.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Appends bytes read from the transport. Refuses to buffer more than
    /// two maximal frames; call [`Self::next_frame`] until it returns `None`
    /// after every push.
    pub fn push(&mut self, bytes: &[u8]) -> Result<(), WireError> {
        let total = self.buffer.len().saturating_add(bytes.len());
        if total > MAX_BUFFERED {
            return Err(WireError::TooLarge {
                what: "buffered setup stream data",
                actual: total,
                limit: MAX_BUFFERED,
            });
        }
        self.buffer.extend_from_slice(bytes);
        Ok(())
    }

    /// Bytes buffered and not yet returned as a frame.
    #[must_use]
    pub fn buffered(&self) -> usize {
        self.buffer.len()
    }

    /// Returns the next complete frame payload, or `None` when more bytes
    /// are needed. Fails the stream when the announced length exceeds
    /// 307,200 bytes or the prefix is not a minimal varint (SET-4, SET-5).
    pub fn next_frame(&mut self) -> Result<Option<Vec<u8>>, WireError> {
        let mut length: usize = 0;
        let mut prefix_len = None;
        for (index, byte) in self.buffer.iter().take(MAX_LENGTH_PREFIX).enumerate() {
            length |= usize::from(byte & 0x7f) << (7 * index);
            if byte & 0x80 == 0 {
                if index > 0 && *byte == 0 {
                    return Err(WireError::NonMinimalFrameLength);
                }
                prefix_len = Some(index + 1);
                break;
            }
        }
        let Some(prefix_len) = prefix_len else {
            if self.buffer.len() >= MAX_LENGTH_PREFIX {
                // A fourth length byte means at least 2^21 bytes.
                return Err(WireError::TooLarge {
                    what: "announced setup frame",
                    actual: 1 << 21,
                    limit: SETUP_MAX_FRAME_PAYLOAD,
                });
            }
            return Ok(None);
        };
        if length > SETUP_MAX_FRAME_PAYLOAD {
            return Err(WireError::TooLarge {
                what: "announced setup frame",
                actual: length,
                limit: SETUP_MAX_FRAME_PAYLOAD,
            });
        }
        let end = prefix_len + length;
        if self.buffer.len() < end {
            return Ok(None);
        }
        let payload = self.buffer[prefix_len..end].to_vec();
        self.buffer.drain(..end);
        Ok(Some(payload))
    }
}

#[cfg(test)]
mod tests {
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};

    use super::*;

    #[test]
    fn length_prefix_is_a_minimal_varint() {
        // SET-4; SET-17 gives 0x41 for a 65-byte payload.
        assert_eq!(encode_frame(&[]).expect("fits"), vec![0x00]);
        assert_eq!(encode_frame(&[7; 65]).expect("fits")[..1], [0x41]);
        assert_eq!(encode_frame(&[7; 127]).expect("fits")[..1], [0x7f]);
        assert_eq!(encode_frame(&[7; 128]).expect("fits")[..2], [0x80, 0x01]);
        assert_eq!(encode_frame(&[7; 300]).expect("fits")[..2], [0xac, 0x02]);
        assert_eq!(
            encode_frame(&vec![7; 16_384]).expect("fits")[..3],
            [0x80, 0x80, 0x01]
        );
        // SET-5: 307,200 inclusive.
        let largest = encode_frame(&vec![1; SETUP_MAX_FRAME_PAYLOAD]).expect("at the limit");
        assert_eq!(largest[..3], [0x80, 0xe0, 0x12]);
        assert!(matches!(
            encode_frame(&vec![1; SETUP_MAX_FRAME_PAYLOAD + 1]).unwrap_err(),
            WireError::TooLarge { .. }
        ));
    }

    #[test]
    fn frames_round_trip_across_arbitrary_read_boundaries() {
        // SET-6: frames may arrive back to back or split anywhere.
        let payloads: Vec<Vec<u8>> = vec![
            vec![],
            vec![1],
            vec![2; 127],
            vec![3; 128],
            vec![4; 20_000],
            vec![5; 3],
        ];
        let mut stream = Vec::new();
        for payload in &payloads {
            stream.extend_from_slice(&encode_frame(payload).expect("fits"));
        }
        let mut rng = ChaCha20Rng::from_seed([0xf1; 32]);
        for _ in 0..20 {
            let mut reader = FrameReader::new();
            let mut received = Vec::new();
            let mut offset = 0;
            while offset < stream.len() {
                let step = 1 + usize::try_from(rng.next_u32() % 5000).expect("small");
                let end = (offset + step).min(stream.len());
                reader
                    .push(&stream[offset..end])
                    .expect("within the buffer bound");
                offset = end;
                while let Some(frame) = reader.next_frame().expect("valid stream") {
                    received.push(frame);
                }
            }
            assert_eq!(received, payloads);
            assert_eq!(reader.buffered(), 0);
        }
        // Two frames in one read: the second is not lost.
        let mut reader = FrameReader::new();
        reader.push(&stream).expect("fits");
        assert_eq!(reader.next_frame(), Ok(Some(payloads[0].clone())));
        assert_eq!(reader.next_frame(), Ok(Some(payloads[1].clone())));
    }

    #[test]
    fn oversized_and_malformed_prefixes_fail_the_stream() {
        // SET-5: one byte above the limit.
        let mut reader = FrameReader::new();
        reader.push(&[0x81, 0xe0, 0x12]).expect("fits");
        assert!(matches!(
            reader.next_frame().unwrap_err(),
            WireError::TooLarge {
                actual: 307_201,
                ..
            }
        ));
        // The limit itself is accepted and waits for its payload.
        let mut reader = FrameReader::new();
        reader.push(&[0x80, 0xe0, 0x12]).expect("fits");
        assert_eq!(reader.next_frame(), Ok(None));
        // A fourth length byte.
        let mut reader = FrameReader::new();
        reader.push(&[0xff, 0xff, 0xff, 0x01]).expect("fits");
        assert!(matches!(
            reader.next_frame().unwrap_err(),
            WireError::TooLarge { .. }
        ));
        // SET-4: non-minimal varints.
        for prefix in [vec![0x80, 0x00], vec![0x85, 0x80, 0x00]] {
            let mut reader = FrameReader::new();
            reader.push(&prefix).expect("fits");
            assert_eq!(reader.next_frame(), Err(WireError::NonMinimalFrameLength));
        }
        // An incomplete prefix is not an error yet.
        let mut reader = FrameReader::new();
        reader.push(&[0x80]).expect("fits");
        assert_eq!(reader.next_frame(), Ok(None));
        reader.push(&[0x80]).expect("fits");
        assert_eq!(reader.next_frame(), Ok(None));
        // The buffer itself is bounded.
        let mut reader = FrameReader::new();
        reader
            .push(&vec![0x80; MAX_BUFFERED])
            .expect("at the bound");
        assert!(matches!(
            reader.push(&[0]).unwrap_err(),
            WireError::TooLarge { .. }
        ));
    }

    #[test]
    fn reader_is_total_on_random_input() {
        let mut rng = ChaCha20Rng::from_seed([0xf2; 32]);
        for _ in 0..2000 {
            let mut noise = vec![0u8; usize::try_from(rng.next_u32() % 40).expect("small")];
            rng.fill_bytes(&mut noise);
            let mut reader = FrameReader::new();
            reader.push(&noise).expect("small");
            while let Ok(Some(_)) = reader.next_frame() {}
        }
    }
}
