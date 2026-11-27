//! The CBOR subset the protocol uses (SET-8, SET-9, FSM-58): a canonical
//! encoder and a bounded pull decoder.
//!
//! The encoder emits exactly the forms of SET-8: shortest integers, definite
//! lengths, no tags. The decoder accepts what a general CBOR encoder could
//! produce for the same data (any map key order, wider integers) but refuses
//! indefinite lengths and tags, which no clause uses.
//!
//! SPEC-GAP(SET-10): SET-10 lists what the maker's decoder tolerates and
//! what the taker "SHOULD accept" (key order, unknown keys). It is silent on
//! indefinite-length items and tags arriving at the taker; both are refused
//! here. See QUESTIONS.md.

use crate::{
    crypto::{adaptor::AdaptorError, dleq::DleqRefusal, ecdsa::SignatureError},
    keys::KeyError,
    params::CBOR_MAX_DEPTH,
};

const MAJOR_UINT: u8 = 0;
const MAJOR_NEGATIVE: u8 = 1;
const MAJOR_BYTES: u8 = 2;
const MAJOR_TEXT: u8 = 3;
const MAJOR_ARRAY: u8 = 4;
const MAJOR_MAP: u8 = 5;
const MAJOR_TAG: u8 = 6;
const MAJOR_SIMPLE: u8 = 7;

const SIMPLE_FALSE: u8 = 20;
const SIMPLE_TRUE: u8 = 21;
const SIMPLE_NULL: u8 = 22;
const INFO_HALF: u8 = 25;
const INFO_SINGLE: u8 = 26;
const INFO_DOUBLE: u8 = 27;
const INFO_INDEFINITE: u8 = 31;

/// A refusal raised while decoding wire data. Decoding is total: every
/// malformed input maps to one of these (SET-10, SET-12, NET-80).
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum WireError {
    /// The input ended inside an item.
    #[error("wire decode refused: input is truncated")]
    Truncated,
    /// An item has another CBOR type than the layout requires (SET-10).
    #[error("wire decode refused: expected {expected}")]
    UnexpectedType {
        /// What the layout requires at this position.
        expected: &'static str,
    },
    /// A reserved additional-information value was used.
    #[error("wire decode refused: malformed CBOR item head")]
    MalformedHead,
    /// An indefinite-length item; no clause uses one (SET-8).
    #[error("wire decode refused: indefinite-length items are not accepted")]
    IndefiniteLength,
    /// A CBOR tag; no clause uses one (SET-8).
    #[error("wire decode refused: CBOR tags are not accepted")]
    Tag,
    /// A declared length exceeds the remaining input.
    #[error("wire decode refused: declared length exceeds the remaining input")]
    LengthOutOfBounds,
    /// Containers are nested deeper than any message of the protocol.
    #[error("wire decode refused: nesting is deeper than the protocol allows")]
    TooDeep,
    /// A text string is not valid UTF-8.
    #[error("wire decode refused: text is not valid UTF-8")]
    InvalidUtf8,
    /// A fixed-size value has the wrong number of elements (SET-10).
    #[error("wire decode refused: {what} has length {actual}, expected {expected}")]
    WrongLength {
        /// The field or type.
        what: &'static str,
        /// The required length.
        expected: usize,
        /// The length on the wire.
        actual: usize,
    },
    /// An element of a byte array is not an integer from 0 to 255 (SET-9).
    #[error("wire decode refused: byte array element is not an integer from 0 to 255")]
    NotAByte,
    /// A required key is missing from a record (SET-10).
    #[error("wire decode refused: required key `{0}` is missing")]
    MissingKey(&'static str),
    /// A key appears twice in a record.
    #[error("wire decode refused: key `{0}` appears more than once")]
    DuplicateKey(&'static str),
    /// An enumeration carries a variant name the layout does not define.
    #[error("wire decode refused: unknown variant of {0}")]
    UnknownVariant(&'static str),
    /// A value is outside the range its type allows (SET-13 to SET-15).
    #[error("wire decode refused: {0}")]
    InvalidValue(&'static str),
    /// Bytes follow the item that should have ended the payload.
    #[error("wire decode refused: bytes follow the end of the item")]
    TrailingBytes,
    /// The payload or frame exceeds its size limit (SET-5, FSM-58, NET-79).
    #[error("wire refused: {what} of {actual} bytes exceeds the limit of {limit}")]
    TooLarge {
        /// What was measured.
        what: &'static str,
        /// The measured size.
        actual: usize,
        /// The limit.
        limit: usize,
    },
    /// A frame length prefix is not a minimal varint (SET-4).
    #[error("wire refused: frame length is not a minimal varint")]
    NonMinimalFrameLength,
    /// A key or scalar violates its decode rule (SET-13, XMR-4).
    #[error(transparent)]
    Key(#[from] KeyError),
    /// A signature violates its decode rule (SET-13, XMR-46).
    #[error(transparent)]
    Signature(#[from] SignatureError),
    /// An adaptor signature violates its decode rule (SET-14, XMR-49).
    #[error(transparent)]
    Adaptor(#[from] AdaptorError),
    /// A cross-curve proof element violates its decode rule (SET-15, XMR-39).
    #[error(transparent)]
    Dleq(#[from] DleqRefusal),
}

/// Canonical CBOR encoder for the forms of SET-8.
#[derive(Clone, Debug, Default)]
pub struct Encoder {
    out: Vec<u8>,
}

impl Encoder {
    /// A new, empty encoder.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// The encoded bytes.
    #[must_use]
    pub fn finish(self) -> Vec<u8> {
        self.out
    }

    fn head(&mut self, major: u8, value: u64) {
        let major = major << 5;
        if value < 24 {
            self.out
                .push(major | u8::try_from(value).expect("below 24"));
        } else if let Ok(value) = u8::try_from(value) {
            self.out.extend_from_slice(&[major | 24, value]);
        } else if let Ok(value) = u16::try_from(value) {
            self.out.push(major | 25);
            self.out.extend_from_slice(&value.to_be_bytes());
        } else if let Ok(value) = u32::try_from(value) {
            self.out.push(major | 26);
            self.out.extend_from_slice(&value.to_be_bytes());
        } else {
            self.out.push(major | 27);
            self.out.extend_from_slice(&value.to_be_bytes());
        }
    }

    fn len(len: usize) -> u64 {
        u64::try_from(len).expect("usize fits in u64 on supported targets")
    }

    /// Unsigned integer in its shortest form (SET-8).
    pub fn uint(&mut self, value: u64) -> &mut Self {
        self.head(MAJOR_UINT, value);
        self
    }

    /// Signed integer in its shortest form: major type 0 or 1.
    pub fn int(&mut self, value: i64) -> &mut Self {
        match u64::try_from(value) {
            Ok(unsigned) => self.head(MAJOR_UINT, unsigned),
            // CBOR encodes a negative n as major type 1 with argument -1 - n.
            Err(_) => self.head(MAJOR_NEGATIVE, value.unsigned_abs() - 1),
        }
        self
    }

    /// Definite-length UTF-8 text (SET-8).
    pub fn text(&mut self, value: &str) -> &mut Self {
        self.head(MAJOR_TEXT, Self::len(value.len()));
        self.out.extend_from_slice(value.as_bytes());
        self
    }

    /// Definite-length byte string (SET-8).
    pub fn bytes(&mut self, value: &[u8]) -> &mut Self {
        self.head(MAJOR_BYTES, Self::len(value.len()));
        self.out.extend_from_slice(value);
        self
    }

    /// Header of a definite-length array of `len` items (SET-8).
    pub fn array(&mut self, len: usize) -> &mut Self {
        self.head(MAJOR_ARRAY, Self::len(len));
        self
    }

    /// Header of a definite-length map of `len` entries (SET-8).
    pub fn map(&mut self, len: usize) -> &mut Self {
        self.head(MAJOR_MAP, Self::len(len));
        self
    }

    /// `null`: an absent optional value or an empty record (SET-8).
    pub fn null(&mut self) -> &mut Self {
        self.out.push((MAJOR_SIMPLE << 5) | SIMPLE_NULL);
        self
    }

    /// A boolean.
    pub fn bool(&mut self, value: bool) -> &mut Self {
        self.out
            .push((MAJOR_SIMPLE << 5) | if value { SIMPLE_TRUE } else { SIMPLE_FALSE });
        self
    }

    /// A fixed-size byte array: an array of one unsigned integer per byte,
    /// not a byte string (SET-8, SET-9, XMR-6).
    pub fn byte_array(&mut self, value: &[u8]) -> &mut Self {
        self.array(value.len());
        for byte in value {
            self.head(MAJOR_UINT, u64::from(*byte));
        }
        self
    }

    /// A floating point value in the shortest of the half, single and double
    /// precision forms that represents it exactly (SET-83).
    pub fn float(&mut self, value: f64) -> &mut Self {
        if let Some(half) = exact_half(value) {
            self.out.push((MAJOR_SIMPLE << 5) | INFO_HALF);
            self.out.extend_from_slice(&half.to_be_bytes());
        } else if let Some(single) = exact_single(value) {
            self.out.push((MAJOR_SIMPLE << 5) | INFO_SINGLE);
            self.out.extend_from_slice(&single.to_bits().to_be_bytes());
        } else {
            self.out.push((MAJOR_SIMPLE << 5) | INFO_DOUBLE);
            self.out.extend_from_slice(&value.to_bits().to_be_bytes());
        }
        self
    }

    /// Appends bytes that are already one complete encoded item.
    pub fn raw(&mut self, item: &[u8]) -> &mut Self {
        self.out.extend_from_slice(item);
        self
    }
}

/// The single precision value equal to `value`, if there is one.
fn exact_single(value: f64) -> Option<f32> {
    // Narrowing is the point: the round trip below proves it lost nothing.
    #[allow(clippy::cast_possible_truncation)]
    let single = value as f32;
    (f64::from(single).to_bits() == value.to_bits()).then_some(single)
}

/// The half precision bit pattern equal to `value`, if there is one.
fn exact_half(value: f64) -> Option<u16> {
    let single = exact_single(value)?;
    let bits = single.to_bits();
    let sign = u16::try_from(bits >> 31).ok()? << 15;
    let exponent = i32::try_from((bits >> 23) & 0xff).ok()?;
    let mantissa = bits & 0x007f_ffff;
    if exponent == 0 {
        // Zero; single precision subnormals are far below the half range.
        return (mantissa == 0).then_some(sign);
    }
    if exponent == 0xff {
        // Infinity; NaN is sent as a double.
        return (mantissa == 0).then_some(sign | 0x7c00);
    }
    let unbiased = exponent - 127;
    if (-14..=15).contains(&unbiased) {
        if mantissa & 0x1fff != 0 {
            return None;
        }
        let exponent_bits = u16::try_from(unbiased + 15).ok()? << 10;
        return Some(sign | exponent_bits | u16::try_from(mantissa >> 13).ok()?);
    }
    if (-24..=-15).contains(&unbiased) {
        let shift = u32::try_from(-unbiased - 1).ok()?;
        let full = 0x0080_0000 | mantissa;
        if full & ((1 << shift) - 1) != 0 {
            return None;
        }
        return Some(sign | u16::try_from(full >> shift).ok()?);
    }
    None
}

fn half_to_f64(bits: u16) -> f64 {
    let negative = bits & 0x8000 != 0;
    let exponent = i32::from((bits >> 10) & 0x1f);
    let mantissa_bits = bits & 0x03ff;
    let mantissa = f64::from(mantissa_bits);
    let magnitude = match exponent {
        0 => mantissa * 2f64.powi(-24),
        31 => {
            if mantissa_bits == 0 {
                f64::INFINITY
            } else {
                f64::NAN
            }
        }
        _ => (mantissa + 1024.0) * 2f64.powi(exponent - 25),
    };
    if negative {
        -magnitude
    } else {
        magnitude
    }
}

/// A number that may arrive as a float of any width, an integer or text
/// (SET-83).
#[derive(Clone, Debug, PartialEq)]
pub enum WireNumber {
    /// A CBOR floating point value of any width.
    Float(f64),
    /// A CBOR unsigned integer.
    Integer(u64),
    /// A text number, kept as received.
    Text(String),
}

/// Bounded pull decoder over one payload.
#[derive(Clone, Debug)]
pub struct Decoder<'a> {
    rest: &'a [u8],
    depth: usize,
}

impl<'a> Decoder<'a> {
    /// A decoder over `input`. The caller has already bounded its length
    /// (SET-5, FSM-58).
    #[must_use]
    pub const fn new(input: &'a [u8]) -> Self {
        Self {
            rest: input,
            depth: 0,
        }
    }

    /// The bytes not yet decoded. Test helper for rewriting one field.
    #[cfg(test)]
    pub(crate) const fn rest(&self) -> &'a [u8] {
        self.rest
    }

    /// Requires that nothing follows the items decoded so far.
    ///
    /// SPEC-GAP(SET-10): the maker ignores bytes after the first item; the
    /// specification does not say what a taker does on receipt. This refuses
    /// them. See QUESTIONS.md.
    pub fn finish(self) -> Result<(), WireError> {
        if self.rest.is_empty() {
            Ok(())
        } else {
            Err(WireError::TrailingBytes)
        }
    }

    fn take(&mut self, len: usize) -> Result<&'a [u8], WireError> {
        if self.rest.len() < len {
            return Err(WireError::Truncated);
        }
        let (head, tail) = self.rest.split_at(len);
        self.rest = tail;
        Ok(head)
    }

    fn array_of<const N: usize>(&mut self) -> Result<[u8; N], WireError> {
        let mut out = [0u8; N];
        out.copy_from_slice(self.take(N)?);
        Ok(out)
    }

    /// Reads an item head: major type, additional information and argument.
    fn head(&mut self) -> Result<(u8, u8, u64), WireError> {
        let first = self.take(1)?[0];
        let (major, info) = (first >> 5, first & 0x1f);
        let argument = match info {
            0..=23 => u64::from(info),
            24 => u64::from(self.take(1)?[0]),
            25 => u64::from(u16::from_be_bytes(self.array_of::<2>()?)),
            26 => u64::from(u32::from_be_bytes(self.array_of::<4>()?)),
            27 => u64::from_be_bytes(self.array_of::<8>()?),
            INFO_INDEFINITE => return Err(WireError::IndefiniteLength),
            _ => return Err(WireError::MalformedHead),
        };
        Ok((major, info, argument))
    }

    fn peek_major(&self) -> Option<(u8, u8)> {
        self.rest.first().map(|first| (first >> 5, first & 0x1f))
    }

    /// Whether the next item is `null`.
    #[must_use]
    pub fn peek_null(&self) -> bool {
        self.peek_major() == Some((MAJOR_SIMPLE, SIMPLE_NULL))
    }

    /// Whether the next item is a text string.
    #[must_use]
    pub fn peek_text(&self) -> bool {
        matches!(self.peek_major(), Some((MAJOR_TEXT, _)))
    }

    fn expect(&mut self, major: u8, expected: &'static str) -> Result<u64, WireError> {
        let (found, _, argument) = self.head()?;
        if found == MAJOR_TAG {
            return Err(WireError::Tag);
        }
        if found != major {
            return Err(WireError::UnexpectedType { expected });
        }
        Ok(argument)
    }

    /// A length that must be satisfiable by the remaining input, where each
    /// counted unit occupies at least `min_unit` bytes.
    fn bounded_len(&self, declared: u64, min_unit: usize) -> Result<usize, WireError> {
        let len = usize::try_from(declared).map_err(|_| WireError::LengthOutOfBounds)?;
        let needed = len
            .checked_mul(min_unit)
            .ok_or(WireError::LengthOutOfBounds)?;
        if needed > self.rest.len() {
            return Err(WireError::LengthOutOfBounds);
        }
        Ok(len)
    }

    /// An unsigned integer of any width (SET-8, SET-10).
    pub fn uint(&mut self) -> Result<u64, WireError> {
        self.expect(MAJOR_UINT, "an unsigned integer")
    }

    /// A signed integer: major type 0 or 1.
    pub fn int(&mut self) -> Result<i64, WireError> {
        let (major, _, argument) = self.head()?;
        match major {
            MAJOR_UINT => {
                i64::try_from(argument).map_err(|_| WireError::InvalidValue("integer out of range"))
            }
            MAJOR_NEGATIVE => i64::try_from(argument)
                .map(|value| -1 - value)
                .map_err(|_| WireError::InvalidValue("integer out of range")),
            MAJOR_TAG => Err(WireError::Tag),
            _ => Err(WireError::UnexpectedType {
                expected: "an integer",
            }),
        }
    }

    /// A definite-length UTF-8 text string.
    pub fn text(&mut self) -> Result<&'a str, WireError> {
        let declared = self.expect(MAJOR_TEXT, "a text string")?;
        let len = self.bounded_len(declared, 1)?;
        core::str::from_utf8(self.take(len)?).map_err(|_| WireError::InvalidUtf8)
    }

    /// A definite-length byte string.
    pub fn bytes(&mut self) -> Result<&'a [u8], WireError> {
        let declared = self.expect(MAJOR_BYTES, "a byte string")?;
        let len = self.bounded_len(declared, 1)?;
        self.take(len)
    }

    /// A byte string of exactly `N` bytes (SET-13: swap identifier, view key).
    pub fn fixed_bytes<const N: usize>(
        &mut self,
        what: &'static str,
    ) -> Result<[u8; N], WireError> {
        let bytes = self.bytes()?;
        bytes.try_into().map_err(|_| WireError::WrongLength {
            what,
            expected: N,
            actual: bytes.len(),
        })
    }

    /// The header of a definite-length array; returns its item count.
    pub fn array(&mut self) -> Result<usize, WireError> {
        let declared = self.expect(MAJOR_ARRAY, "an array")?;
        self.bounded_len(declared, 1)
    }

    /// The header of an array that must have exactly `expected` items.
    pub fn array_exact(&mut self, expected: usize, what: &'static str) -> Result<(), WireError> {
        let actual = self.array()?;
        if actual == expected {
            Ok(())
        } else {
            Err(WireError::WrongLength {
                what,
                expected,
                actual,
            })
        }
    }

    /// The header of a definite-length map; returns its entry count.
    pub fn map(&mut self) -> Result<usize, WireError> {
        let declared = self.expect(MAJOR_MAP, "a map")?;
        self.bounded_len(declared, 2)
    }

    /// `null`.
    pub fn null(&mut self) -> Result<(), WireError> {
        let (major, info, _) = self.head()?;
        if major == MAJOR_SIMPLE && info == SIMPLE_NULL {
            Ok(())
        } else {
            Err(WireError::UnexpectedType { expected: "null" })
        }
    }

    /// A boolean.
    pub fn bool(&mut self) -> Result<bool, WireError> {
        let (major, info, _) = self.head()?;
        match (major, info) {
            (MAJOR_SIMPLE, SIMPLE_FALSE) => Ok(false),
            (MAJOR_SIMPLE, SIMPLE_TRUE) => Ok(true),
            _ => Err(WireError::UnexpectedType {
                expected: "a boolean",
            }),
        }
    }

    /// A fixed-size byte array: an array of exactly `N` unsigned integers,
    /// each 0 to 255 (SET-8, SET-9). A byte string in its place is refused.
    pub fn byte_array<const N: usize>(&mut self, what: &'static str) -> Result<[u8; N], WireError> {
        self.array_exact(N, what)?;
        let mut out = [0u8; N];
        for slot in &mut out {
            *slot = u8::try_from(self.uint()?).map_err(|_| WireError::NotAByte)?;
        }
        Ok(out)
    }

    /// A number in any of the forms of SET-83.
    pub fn number(&mut self) -> Result<WireNumber, WireError> {
        match self.peek_major() {
            Some((MAJOR_UINT, _)) => Ok(WireNumber::Integer(self.uint()?)),
            Some((MAJOR_TEXT, _)) => Ok(WireNumber::Text(self.text()?.to_owned())),
            Some((MAJOR_SIMPLE, INFO_HALF)) => {
                self.take(1)?;
                Ok(WireNumber::Float(half_to_f64(u16::from_be_bytes(
                    self.array_of::<2>()?,
                ))))
            }
            Some((MAJOR_SIMPLE, INFO_SINGLE)) => {
                self.take(1)?;
                Ok(WireNumber::Float(f64::from(f32::from_bits(
                    u32::from_be_bytes(self.array_of::<4>()?),
                ))))
            }
            Some((MAJOR_SIMPLE, INFO_DOUBLE)) => {
                self.take(1)?;
                Ok(WireNumber::Float(f64::from_bits(u64::from_be_bytes(
                    self.array_of::<8>()?,
                ))))
            }
            Some(_) => Err(WireError::UnexpectedType {
                expected: "a number",
            }),
            None => Err(WireError::Truncated),
        }
    }

    /// Skips one complete item of any type: the value of an unknown key
    /// (SET-10). Iterative and bounded by [`CBOR_MAX_DEPTH`].
    pub fn skip(&mut self) -> Result<(), WireError> {
        // Items still to skip at each open nesting level.
        let mut pending: Vec<usize> = vec![1];
        while let Some(top) = pending.last_mut() {
            if *top == 0 {
                pending.pop();
                continue;
            }
            *top -= 1;
            let (major, info, argument) = self.head()?;
            let nested = match major {
                MAJOR_UINT | MAJOR_NEGATIVE => 0,
                MAJOR_BYTES | MAJOR_TEXT => {
                    let len = self.bounded_len(argument, 1)?;
                    self.take(len)?;
                    0
                }
                MAJOR_ARRAY => self.bounded_len(argument, 1)?,
                MAJOR_MAP => self.bounded_len(argument, 2)? * 2,
                MAJOR_TAG => 1,
                _ => {
                    // Simple values and floats: the head consumed any payload,
                    // except that info 24 is a one-byte simple value already read.
                    let _ = info;
                    0
                }
            };
            if nested > 0 {
                if self.depth + pending.len() >= CBOR_MAX_DEPTH {
                    return Err(WireError::TooDeep);
                }
                pending.push(nested);
            }
        }
        Ok(())
    }

    /// Runs `body` one nesting level down; refuses nesting beyond
    /// [`CBOR_MAX_DEPTH`].
    pub fn nested<T>(
        &mut self,
        body: impl FnOnce(&mut Self) -> Result<T, WireError>,
    ) -> Result<T, WireError> {
        if self.depth >= CBOR_MAX_DEPTH {
            return Err(WireError::TooDeep);
        }
        self.depth += 1;
        let result = body(self);
        self.depth -= 1;
        result
    }

    /// Decodes a record: a map with text keys in any order. `on_entry` is
    /// called with each key and returns whether it consumed the value;
    /// values of unknown keys are skipped (SET-10, FSM-58).
    pub fn record(
        &mut self,
        mut on_entry: impl FnMut(&str, &mut Self) -> Result<bool, WireError>,
    ) -> Result<(), WireError> {
        let entries = self.map()?;
        self.nested(|decoder| {
            for _ in 0..entries {
                let key = decoder.text()?;
                if !on_entry(key, decoder)? {
                    decoder.skip()?;
                }
            }
            Ok(())
        })
    }
}

/// Stores a decoded field, refusing a second occurrence of its key.
pub(crate) fn set_once<T>(
    slot: &mut Option<T>,
    value: T,
    key: &'static str,
) -> Result<bool, WireError> {
    if slot.is_some() {
        return Err(WireError::DuplicateKey(key));
    }
    *slot = Some(value);
    Ok(true)
}

/// Unwraps a required field (SET-10).
pub(crate) fn required<T>(slot: Option<T>, key: &'static str) -> Result<T, WireError> {
    slot.ok_or(WireError::MissingKey(key))
}

#[cfg(test)]
mod tests {
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};

    use super::*;

    fn encoded(build: impl FnOnce(&mut Encoder)) -> Vec<u8> {
        let mut encoder = Encoder::new();
        build(&mut encoder);
        encoder.finish()
    }

    #[test]
    fn integers_use_the_shortest_form() {
        // SET-8: 1, 2, 3, 5 or 9 bytes.
        for (value, bytes) in [
            (0u64, vec![0x00]),
            (23, vec![0x17]),
            (24, vec![0x18, 24]),
            (255, vec![0x18, 0xff]),
            (256, vec![0x19, 0x01, 0x00]),
            (65_535, vec![0x19, 0xff, 0xff]),
            (65_536, vec![0x1a, 0, 1, 0, 0]),
            (1_000_000, vec![0x1a, 0x00, 0x0f, 0x42, 0x40]),
            (u64::from(u32::MAX) + 1, vec![0x1b, 0, 0, 0, 1, 0, 0, 0, 0]),
            (
                5_000_000_000_000,
                vec![0x1b, 0x00, 0x00, 0x04, 0x8c, 0x27, 0x39, 0x50, 0x00],
            ),
        ] {
            assert_eq!(
                encoded(|e| {
                    e.uint(value);
                }),
                bytes
            );
            let mut decoder = Decoder::new(&bytes);
            assert_eq!(decoder.uint(), Ok(value));
            decoder.finish().expect("consumed");
        }
        // SET-10: a wider-than-minimal integer is accepted on receipt.
        assert_eq!(Decoder::new(&[0x19, 0x00, 0x05]).uint(), Ok(5));
        assert_eq!(Decoder::new(&[0x1b, 0, 0, 0, 0, 0, 0, 0, 5]).uint(), Ok(5));
    }

    #[test]
    fn signed_integers() {
        for (value, bytes) in [
            (0i64, vec![0x00]),
            (2, vec![0x02]),
            (-1, vec![0x20]),
            (-25, vec![0x38, 24]),
            (
                i64::MIN,
                vec![0x3b, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
            ),
        ] {
            assert_eq!(
                encoded(|e| {
                    e.int(value);
                }),
                bytes
            );
            assert_eq!(Decoder::new(&bytes).int(), Ok(value));
        }
        assert!(
            Decoder::new(&[0x1b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
                .int()
                .is_err()
        );
        assert!(
            Decoder::new(&[0x3b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
                .int()
                .is_err()
        );
    }

    #[test]
    fn byte_arrays_are_arrays_of_integers() {
        // SET-9: recurring headers, and a byte of 24 or more takes two bytes.
        let header = |len: usize| {
            encoded(|e| {
                e.byte_array(&vec![0u8; len]);
            })[..2]
                .to_vec()
        };
        assert_eq!(header(33), vec![0x98, 0x21]);
        assert_eq!(header(64), vec![0x98, 0x40]);
        assert_eq!(header(162), vec![0x98, 0xa2]);
        assert_eq!(header(252), vec![0x98, 0xfc]);
        assert_eq!(header(31), vec![0x98, 0x1f]);
        assert_eq!(header(32), vec![0x98, 0x20]);
        assert_eq!(
            encoded(|e| {
                e.byte_array(&[0u8; 32]);
            })
            .len(),
            34
        );
        assert_eq!(
            encoded(|e| {
                e.byte_array(&[0xffu8; 32]);
            })
            .len(),
            66
        );
        assert_eq!(
            encoded(|e| {
                e.byte_array(&[23, 24]);
            }),
            vec![0x82, 0x17, 0x18, 0x18]
        );

        let bytes: Vec<u8> = (0..=255).collect();
        let wire = encoded(|e| {
            e.byte_array(&bytes);
        });
        let mut decoder = Decoder::new(&wire);
        assert_eq!(
            decoder.byte_array::<256>("test"),
            Ok(<[u8; 256]>::try_from(bytes.as_slice()).expect("256"))
        );

        // A byte string in place of the array, a wrong length and a wide element are refused.
        let as_string = encoded(|e| {
            e.bytes(&[1, 2, 3]);
        });
        assert_eq!(
            Decoder::new(&as_string).byte_array::<3>("test"),
            Err(WireError::UnexpectedType {
                expected: "an array"
            })
        );
        let wire = encoded(|e| {
            e.byte_array(&[1, 2, 3]);
        });
        assert_eq!(
            Decoder::new(&wire).byte_array::<4>("test"),
            Err(WireError::WrongLength {
                what: "test",
                expected: 4,
                actual: 3
            })
        );
        assert_eq!(
            Decoder::new(&[0x81, 0x19, 0x01, 0x00]).byte_array::<1>("test"),
            Err(WireError::NotAByte)
        );
        // And the reverse: an array where a byte string is required.
        assert_eq!(
            Decoder::new(&wire).fixed_bytes::<3>("test"),
            Err(WireError::UnexpectedType {
                expected: "a byte string"
            })
        );
        assert_eq!(
            Decoder::new(&as_string).fixed_bytes::<4>("test"),
            Err(WireError::WrongLength {
                what: "test",
                expected: 4,
                actual: 3
            })
        );
    }

    #[test]
    fn floats_use_the_shortest_exact_form() {
        // SET-83.
        assert_eq!(
            encoded(|e| {
                e.float(0.0);
            }),
            vec![0xf9, 0x00, 0x00]
        );
        assert_eq!(
            encoded(|e| {
                e.float(0.25);
            }),
            vec![0xf9, 0x34, 0x00]
        );
        assert_eq!(
            encoded(|e| {
                e.float(1.5);
            }),
            vec![0xf9, 0x3e, 0x00]
        );
        assert_eq!(
            encoded(|e| {
                e.float(-2.0);
            }),
            vec![0xf9, 0xc0, 0x00]
        );
        assert_eq!(
            encoded(|e| {
                e.float(100_000.0);
            }),
            vec![0xfa, 0x47, 0xc3, 0x50, 0x00]
        );
        assert_eq!(
            encoded(|e| {
                e.float(0.2);
            })
            .len(),
            9
        );
        assert_eq!(
            encoded(|e| {
                e.float(0.2);
            })[0],
            0xfb
        );
        // Smallest half subnormal and a value just outside the half range.
        assert_eq!(
            encoded(|e| {
                e.float(2f64.powi(-24));
            }),
            vec![0xf9, 0x00, 0x01]
        );
        assert_eq!(
            encoded(|e| {
                e.float(2f64.powi(-25));
            })[0],
            0xfa
        );
        assert_eq!(
            encoded(|e| {
                e.float(65_504.0);
            }),
            vec![0xf9, 0x7b, 0xff]
        );
        assert_eq!(
            encoded(|e| {
                e.float(65_536.0);
            })[0],
            0xfa
        );

        // Every width decodes, and the round trip is exact.
        for value in [
            0.0,
            0.25,
            1.5,
            -2.0,
            100_000.0,
            0.2,
            0.05,
            2f64.powi(-24),
            65_504.0,
            1e300,
        ] {
            let wire = encoded(|e| {
                e.float(value);
            });
            let mut decoder = Decoder::new(&wire);
            match decoder.number() {
                Ok(WireNumber::Float(decoded)) => assert_eq!(decoded.to_bits(), value.to_bits()),
                other => panic!("unexpected {other:?}"),
            }
            decoder.finish().expect("consumed");
        }
        // SET-83: an integer or a text number is also accepted.
        assert_eq!(Decoder::new(&[0x05]).number(), Ok(WireNumber::Integer(5)));
        assert_eq!(
            Decoder::new(&[0x63, b'0', b'.', b'2']).number(),
            Ok(WireNumber::Text("0.2".to_owned()))
        );
        assert!(Decoder::new(&[0xf6]).number().is_err());
    }

    #[test]
    fn records_accept_any_order_and_skip_unknown_keys() {
        // SET-10.
        let wire = encoded(|e| {
            e.map(4);
            e.text("unknown")
                .array(2)
                .map(1)
                .text("deep")
                .bytes(&[1, 2, 3])
                .null();
            e.text("b").uint(2);
            e.text("extra").float(1.5);
            e.text("a").uint(1);
        });
        let (mut a, mut b) = (None, None);
        let mut decoder = Decoder::new(&wire);
        decoder
            .record(|key, d| match key {
                "a" => set_once(&mut a, d.uint()?, "a"),
                "b" => set_once(&mut b, d.uint()?, "b"),
                _ => Ok(false),
            })
            .expect("decodes");
        decoder.finish().expect("consumed");
        assert_eq!((a, b), (Some(1), Some(2)));

        // A duplicate and a missing key are refused.
        let duplicate = encoded(|e| {
            e.map(2).text("a").uint(1).text("a").uint(2);
        });
        let mut slot = None;
        assert_eq!(
            Decoder::new(&duplicate).record(|key, d| match key {
                "a" => set_once(&mut slot, d.uint()?, "a"),
                _ => Ok(false),
            }),
            Err(WireError::DuplicateKey("a"))
        );
        assert_eq!(required::<u64>(None, "b"), Err(WireError::MissingKey("b")));
    }

    #[test]
    fn hostile_structure_is_refused() {
        // Indefinite lengths and tags.
        assert_eq!(
            Decoder::new(&[0x9f, 0x01, 0xff]).array(),
            Err(WireError::IndefiniteLength)
        );
        assert_eq!(
            Decoder::new(&[0xbf, 0xff]).map(),
            Err(WireError::IndefiniteLength)
        );
        assert_eq!(
            Decoder::new(&[0x5f, 0xff]).bytes(),
            Err(WireError::IndefiniteLength)
        );
        assert_eq!(Decoder::new(&[0xc0, 0x01]).uint(), Err(WireError::Tag));
        assert_eq!(Decoder::new(&[0x1c]).uint(), Err(WireError::MalformedHead));
        // Lengths beyond the input never allocate.
        assert_eq!(
            Decoder::new(&[0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]).array(),
            Err(WireError::LengthOutOfBounds)
        );
        assert_eq!(
            Decoder::new(&[0xba, 0x00, 0x10, 0x00, 0x00]).map(),
            Err(WireError::LengthOutOfBounds)
        );
        assert_eq!(
            Decoder::new(&[0x5a, 0x00, 0x10, 0x00, 0x00, 1, 2]).bytes(),
            Err(WireError::LengthOutOfBounds)
        );
        assert_eq!(
            Decoder::new(&[0x62, 0xff, 0xfe]).text(),
            Err(WireError::InvalidUtf8)
        );
        assert_eq!(Decoder::new(&[]).uint(), Err(WireError::Truncated));
        assert_eq!(
            Decoder::new(&[0x19, 0x01]).uint(),
            Err(WireError::Truncated)
        );
        // Trailing bytes.
        let mut decoder = Decoder::new(&[0x01, 0x02]);
        decoder.uint().expect("first");
        assert_eq!(decoder.finish(), Err(WireError::TrailingBytes));

        // Deep nesting inside a skipped value is bounded.
        let mut deep = vec![0x81; 64];
        deep.push(0x00);
        assert_eq!(Decoder::new(&deep).skip(), Err(WireError::TooDeep));
        let mut shallow = vec![0x81; 8];
        shallow.push(0x00);
        let mut decoder = Decoder::new(&shallow);
        decoder.skip().expect("within the bound");
        decoder.finish().expect("consumed");
    }

    #[test]
    fn skip_consumes_exactly_one_item() {
        let item = encoded(|e| {
            e.map(3);
            e.text("a").array(3).uint(1).int(-5).float(0.2);
            e.text("b").bytes(&[9; 40]);
            e.text("c").map(1).text("d").null();
        });
        let mut wire = item.clone();
        wire.push(0x07);
        let mut decoder = Decoder::new(&wire);
        decoder.skip().expect("skips");
        assert_eq!(decoder.uint(), Ok(7));
        decoder.finish().expect("consumed");
        for cut in 0..item.len() {
            assert!(Decoder::new(&item[..cut]).skip().is_err());
        }
    }

    #[test]
    fn decoder_is_total_on_random_input() {
        let mut rng = ChaCha20Rng::from_seed([0xcb; 32]);
        for _ in 0..5000 {
            let mut noise = vec![0u8; usize::try_from(rng.next_u32() % 64).expect("small")];
            rng.fill_bytes(&mut noise);
            let _ = Decoder::new(&noise).skip();
            let _ = Decoder::new(&noise).number();
            let _ = Decoder::new(&noise).byte_array::<33>("x");
            let _ = Decoder::new(&noise).record(|_, _| Ok(false));
            let _ = Decoder::new(&noise).text();
            let _ = Decoder::new(&noise).int();
            let _ = Decoder::new(&noise).bool();
        }
    }
}
