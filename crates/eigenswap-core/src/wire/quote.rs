//! The quote exchange: request body and response JSON (NET-50 to NET-55).
//!
//! The deposit ratio is kept as an exact decimal taken from the textual
//! token (NET-53); a binary float would make the deposit check of SET-31
//! reject an honest maker by one satoshi.

use serde::Deserialize;
use serde_json::value::RawValue;

use crate::{params::QUOTE_MAX_RESPONSE, wire::WireError};

/// The request body: the JSON value `null`, four bytes (NET-51).
pub const QUOTE_REQUEST_BODY: &[u8] = b"null";

/// Most significant digits kept from a ratio token. A ratio between 0 and
/// 0.2 with more digits than a 64-bit amount can resolve is refused.
///
/// SPEC-GAP(NET-53): the specification sets no precision bound on the ratio
/// token. A binary double prints with at most 17 significant digits, so 19
/// accepts everything a 5.0.4 maker can emit. See QUESTIONS.md.
const MAX_RATIO_DIGITS: usize = 19;
/// Largest decimal exponent magnitude accepted in a ratio token.
const MAX_RATIO_EXPONENT: i32 = 64;
/// Longest ratio token examined.
const MAX_RATIO_TOKEN: usize = 96;
/// Largest exponent magnitude printed as a plain decimal (RVW-14). Twice
/// the parse bound plus the digits of the mantissa, so every parsed value
/// prints plainly and nothing prints more than about 180 characters.
const DISPLAY_PLAIN_EXPONENT: u32 = 160;

/// A refusal raised while decoding a quote response.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum QuoteDecodeError {
    /// NET-79: the body exceeds the size cap.
    #[error(transparent)]
    Size(#[from] WireError),
    /// NET-52: the body is not the JSON object the protocol defines.
    #[error("quote refused (NET-52): body is not a valid quote object")]
    Malformed,
    /// NET-53: the refund policy has an unknown type or lacks its content.
    #[error("quote refused (NET-53): refund policy is not a known variant")]
    UnknownRefundPolicy,
    /// NET-53: the deposit ratio is not a non-negative decimal number.
    #[error("quote refused (NET-53): anti-spam deposit ratio is not a non-negative decimal")]
    InvalidRatio,
}

/// A non-negative decimal `mantissa * 10^exponent`, exact (NET-53, SET-31).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Decimal {
    mantissa: u64,
    exponent: i32,
}

impl Decimal {
    /// Zero.
    pub const ZERO: Self = Self {
        mantissa: 0,
        exponent: 0,
    };

    /// Parses a JSON number token in integer, fraction or exponent form
    /// (`0`, `0.05`, `1e-6`), exactly (NET-53). Refuses a sign, non-digits,
    /// and tokens whose precision or exponent is beyond any ratio a maker
    /// can configure.
    pub fn parse(token: &str) -> Result<Self, QuoteDecodeError> {
        let bad = QuoteDecodeError::InvalidRatio;
        if token.is_empty() || token.len() > MAX_RATIO_TOKEN {
            return Err(bad);
        }
        let (number, exponent) = match token.find(['e', 'E']) {
            Some(index) => {
                let exponent: i32 = token[index + 1..].parse().map_err(|_| bad.clone())?;
                (&token[..index], exponent)
            }
            None => (token, 0),
        };
        // RVW-14: by magnitude, so that the most negative value is refused
        // like any other instead of overflowing its own absolute value.
        if exponent.unsigned_abs() > MAX_RATIO_EXPONENT.unsigned_abs() {
            return Err(bad);
        }
        let (integer, fraction) = match number.split_once('.') {
            Some((integer, fraction)) if !fraction.is_empty() => (integer, fraction),
            Some(_) => return Err(bad),
            None => (number, ""),
        };
        if integer.is_empty()
            || !integer
                .bytes()
                .chain(fraction.bytes())
                .all(|byte| byte.is_ascii_digit())
        {
            return Err(bad);
        }
        // Digits with the decimal point removed; drop zeros that carry no value.
        let fraction = fraction.trim_end_matches('0');
        let digits: String = format!("{integer}{fraction}");
        let significant = digits.trim_start_matches('0');
        if significant.is_empty() {
            return Ok(Self::ZERO);
        }
        if significant.len() > MAX_RATIO_DIGITS {
            return Err(bad);
        }
        let mantissa: u64 = significant.parse().map_err(|_| bad.clone())?;
        let scale = i32::try_from(fraction.len()).map_err(|_| bad.clone())?;
        let exponent = exponent.checked_sub(scale).ok_or(bad)?;
        Ok(Self { mantissa, exponent }.normalized())
    }

    fn normalized(mut self) -> Self {
        while self.mantissa != 0 && self.mantissa.is_multiple_of(10) {
            self.mantissa /= 10;
            self.exponent += 1;
        }
        if self.mantissa == 0 {
            self.exponent = 0;
        }
        self
    }

    /// Whether the value is zero. "Full refund" is decided from this, not
    /// from the variant name (NET-53).
    #[must_use]
    pub const fn is_zero(&self) -> bool {
        self.mantissa == 0
    }

    /// Whether the value is at most `1 / divisor`, exactly (NET-60 item 4).
    #[must_use]
    pub fn at_most_one_over(&self, divisor: u64) -> bool {
        if self.mantissa == 0 {
            return true;
        }
        if self.exponent >= 0 {
            // An integer of at least one is above any proper fraction.
            return divisor == 1 && self.mantissa == 1 && self.exponent == 0;
        }
        let Some(scaled) = u128::from(self.mantissa).checked_mul(u128::from(divisor)) else {
            return false;
        };
        match pow10(self.exponent.unsigned_abs()) {
            Some(power) => scaled <= power,
            // 10^39 and above exceeds any 128-bit product.
            None => true,
        }
    }

    /// `floor(amount * self)` in exact decimal arithmetic (SET-31). Returns
    /// `None` when the result does not fit 64 bits.
    #[must_use]
    pub fn floor_mul(&self, amount: u64) -> Option<u64> {
        let product = u128::from(amount).checked_mul(u128::from(self.mantissa))?;
        if self.exponent >= 0 {
            let scaled = product.checked_mul(pow10(self.exponent.unsigned_abs())?)?;
            return u64::try_from(scaled).ok();
        }
        match pow10(self.exponent.unsigned_abs()) {
            Some(power) => u64::try_from(product / power).ok(),
            // The divisor exceeds any 128-bit product: the floor is zero.
            None => Some(0),
        }
    }
}

fn pow10(exponent: u32) -> Option<u128> {
    10u128.checked_pow(exponent)
}

/// The exact value as a plain decimal without an exponent (`0`, `0.05`,
/// `0.000001`, `20`), for display. Parsing the output gives the same value.
impl core::fmt::Display for Decimal {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        let digits = self.mantissa.to_string();
        // RVW-14: bounded output for any value of the type, not only for
        // the ones `parse` admits. Beyond the plain-decimal range the
        // exponent is written out instead of that many zeros.
        if self.exponent.unsigned_abs() > DISPLAY_PLAIN_EXPONENT {
            return write!(f, "{digits}e{}", self.exponent);
        }
        if self.exponent >= 0 {
            f.write_str(&digits)?;
            for _ in 0..self.exponent {
                f.write_str("0")?;
            }
            return Ok(());
        }
        let scale = usize::try_from(self.exponent.unsigned_abs()).unwrap_or(usize::MAX);
        if digits.len() > scale {
            let (integer, fraction) = digits.split_at(digits.len() - scale);
            write!(f, "{integer}.{fraction}")
        } else {
            f.write_str("0.")?;
            for _ in digits.len()..scale {
                f.write_str("0")?;
            }
            f.write_str(&digits)
        }
    }
}

/// The refund policy variant name. Informational: a default maker sends
/// `PartialRefund` with ratio zero (NET-53).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefundPolicyKind {
    /// `"FullRefund"`: no content, ratio zero.
    FullRefund,
    /// `"PartialRefund"` with an anti-spam deposit ratio.
    PartialRefund,
}

/// The refund policy of a quote (NET-53).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RefundPolicy {
    /// The variant name on the wire.
    pub kind: RefundPolicyKind,
    /// The anti-spam deposit ratio; zero for `FullRefund`.
    pub anti_spam_deposit_ratio: Decimal,
}

/// The optional reserve proof of a quote. Carried, never trusted (NET-54,
/// NET-61, XMR-103).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReserveProof {
    /// The maker wallet's primary Monero address.
    pub address: String,
    /// The reserve proof string.
    pub proof: String,
    /// The message bound into the proof. Not evidence (XMR-102 item 3).
    pub message: String,
}

/// A decoded quote response (NET-52). Decoding checks shape only; NET-60
/// is applied by [`crate::setup`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Quote {
    /// Satoshis the taker pays per 1 XMR.
    pub price: u64,
    /// Smallest BTC amount in sat.
    pub min_quantity: u64,
    /// Largest BTC amount in sat.
    pub max_quantity: u64,
    /// The refund policy.
    pub refund_policy: RefundPolicy,
    /// The reserve proof, when the maker supplied one.
    pub reserve_proof: Option<ReserveProof>,
}

#[derive(Deserialize)]
struct RawQuote<'a> {
    price: u64,
    min_quantity: u64,
    max_quantity: u64,
    #[serde(borrow)]
    refund_policy: RawPolicy<'a>,
    #[serde(default)]
    reserve_proof: Option<RawReserveProof>,
}

#[derive(Deserialize)]
struct RawPolicy<'a> {
    #[serde(rename = "type")]
    kind: String,
    #[serde(borrow, default)]
    content: Option<RawContent<'a>>,
}

#[derive(Deserialize)]
struct RawContent<'a> {
    #[serde(borrow)]
    anti_spam_deposit_ratio: &'a RawValue,
}

#[derive(Deserialize)]
struct RawReserveProof {
    address: String,
    proof: String,
    message: String,
}

/// Decodes a quote response body (NET-52, NET-53). Members may come in any
/// order and unknown members are ignored. `limit` is the caller's size cap,
/// itself capped at 10 MiB (NET-79).
pub fn decode_quote(body: &[u8], limit: usize) -> Result<Quote, QuoteDecodeError> {
    let limit = limit.min(QUOTE_MAX_RESPONSE);
    if body.len() > limit {
        return Err(WireError::TooLarge {
            what: "quote response body",
            actual: body.len(),
            limit,
        }
        .into());
    }
    let raw: RawQuote<'_> =
        serde_json::from_slice(body).map_err(|_| QuoteDecodeError::Malformed)?;
    let refund_policy = match (raw.refund_policy.kind.as_str(), raw.refund_policy.content) {
        ("FullRefund", _) => RefundPolicy {
            kind: RefundPolicyKind::FullRefund,
            anti_spam_deposit_ratio: Decimal::ZERO,
        },
        ("PartialRefund", Some(content)) => {
            let token = content.anti_spam_deposit_ratio.get().trim();
            // NET-53: the same value as a JSON string is also accepted.
            let token = token
                .strip_prefix('"')
                .and_then(|rest| rest.strip_suffix('"'))
                .unwrap_or(token);
            RefundPolicy {
                kind: RefundPolicyKind::PartialRefund,
                anti_spam_deposit_ratio: Decimal::parse(token)?,
            }
        }
        _ => return Err(QuoteDecodeError::UnknownRefundPolicy),
    };
    Ok(Quote {
        price: raw.price,
        min_quantity: raw.min_quantity,
        max_quantity: raw.max_quantity,
        refund_policy,
        reserve_proof: raw.reserve_proof.map(|proof| ReserveProof {
            address: proof.address,
            proof: proof.proof,
            message: proof.message,
        }),
    })
}

#[cfg(test)]
mod tests {
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};

    use super::*;

    const LIMIT: usize = 64 * 1024;

    fn ratio(token: &str) -> Decimal {
        Decimal::parse(token).expect("valid token")
    }

    #[test]
    fn exponents_of_every_magnitude_are_bounded() {
        // RVW-14: the bound holds in both directions and at the edges of
        // the integer type, where an absolute value overflows.
        for token in ["1e64", "1e-64", "1E64", "0.5e-64", "1e+64", "0e-64"] {
            assert!(Decimal::parse(token).is_ok(), "{token}");
        }
        for token in [
            "1e65",
            "1e-65",
            "1e2147483647",
            "1e-2147483647",
            "1e-2147483648",
            "1e2147483648",
            "1e-2147483649",
            "1e99999999999999999999",
            "1e-99999999999999999999",
            "0e-2147483648",
            "0.0000000000000000001e-2147483648",
        ] {
            assert_eq!(
                Decimal::parse(token),
                Err(QuoteDecodeError::InvalidRatio),
                "{token}"
            );
        }
        // The same through a whole quote body.
        let body = |ratio: &str| {
            format!(
                r#"{{"price":1,"min_quantity":1,"max_quantity":2,"refund_policy":{{"type":"PartialRefund","content":{{"anti_spam_deposit_ratio":{ratio}}}}}}}"#
            )
        };
        assert!(decode_quote(body("1e-2147483648").as_bytes(), 4096).is_err());
        assert!(decode_quote(body("1e-6").as_bytes(), 4096).is_ok());

        // Printing is bounded for every value of the type.
        for (mantissa, exponent) in [
            (1u64, i32::MIN),
            (1, i32::MAX),
            (u64::MAX, -161),
            (u64::MAX, 161),
            (u64::MAX, -160),
            (u64::MAX, 160),
            (7, -64),
            (7, 64),
        ] {
            let text = Decimal { mantissa, exponent }.to_string();
            assert!(
                text.len() <= 200,
                "{mantissa}e{exponent} prints {} characters",
                text.len()
            );
        }
        assert_eq!(
            Decimal {
                mantissa: 1,
                exponent: i32::MIN
            }
            .to_string(),
            "1e-2147483648"
        );
        // Every value the parser admits prints as a plain decimal.
        let smallest = Decimal::parse("0.0000000000000000001e-64").expect("within bounds");
        assert!(!smallest.to_string().contains('e'));
        assert_eq!(Decimal::parse(&smallest.to_string()), Ok(smallest));
    }

    #[test]
    fn decimal_displays_exactly_and_round_trips() {
        // NET-53: the textual value, never a binary float.
        for (token, shown) in [
            ("0", "0"),
            ("0.0", "0"),
            ("0.05", "0.05"),
            ("0.2", "0.2"),
            ("0.20", "0.2"),
            ("1e-6", "0.000001"),
            ("0.000001", "0.000001"),
            ("0.123456789", "0.123456789"),
            ("1", "1"),
            ("20", "20"),
            ("2e1", "20"),
            ("12.5", "12.5"),
            ("125e-1", "12.5"),
        ] {
            let value = Decimal::parse(token).expect("parses");
            assert_eq!(value.to_string(), shown, "{token}");
            assert_eq!(
                Decimal::parse(&value.to_string()).expect("parses"),
                value,
                "{token}"
            );
        }
    }

    #[test]
    fn request_body_is_json_null() {
        // NET-51.
        assert_eq!(QUOTE_REQUEST_BODY, &[0x6e, 0x75, 0x6c, 0x6c]);
    }

    #[test]
    fn default_maker_quote_decodes() {
        // NET-53: a default 5.0.4 maker sends PartialRefund with ratio 0.0.
        let body = br#"{"price":7000000,"min_quantity":100000,"max_quantity":5000000,"refund_policy":{"type":"PartialRefund","content":{"anti_spam_deposit_ratio":0.0}}}"#;
        let quote = decode_quote(body, LIMIT).expect("decodes");
        assert_eq!(
            (quote.price, quote.min_quantity, quote.max_quantity),
            (7_000_000, 100_000, 5_000_000)
        );
        assert_eq!(quote.refund_policy.kind, RefundPolicyKind::PartialRefund);
        assert!(quote.refund_policy.anti_spam_deposit_ratio.is_zero());
        assert_eq!(quote.reserve_proof, None);
    }

    #[test]
    fn zero_quote_and_member_order() {
        // NET-55: the zero quote uses FullRefund and no reserve proof.
        let zero = br#"{"price":0,"min_quantity":0,"max_quantity":0,"refund_policy":{"type":"FullRefund"}}"#;
        let quote = decode_quote(zero, LIMIT).expect("decodes");
        assert_eq!(quote.refund_policy.kind, RefundPolicyKind::FullRefund);
        assert!(quote.refund_policy.anti_spam_deposit_ratio.is_zero());

        // NET-52: any member order, unknown members ignored, reserve proof carried.
        let reordered = br#"{"future":[1,{"x":null}],"reserve_proof":{"message":"12D3KooWexample","proof":"ReserveProofV2abc","address":"4example"},"refund_policy":{"content":{"anti_spam_deposit_ratio":0.05,"extra":1},"type":"PartialRefund"},"max_quantity":3,"min_quantity":2,"price":1}"#;
        let quote = decode_quote(reordered, LIMIT).expect("decodes");
        assert_eq!(
            (quote.price, quote.min_quantity, quote.max_quantity),
            (1, 2, 3)
        );
        assert_eq!(quote.refund_policy.anti_spam_deposit_ratio, ratio("0.05"));
        let proof = quote.reserve_proof.expect("present");
        assert_eq!(
            (proof.address.as_str(), proof.message.as_str()),
            ("4example", "12D3KooWexample")
        );
    }

    #[test]
    fn integers_keep_full_precision() {
        // NET-52: unsigned 64-bit, no loss above 2^53.
        let body = format!(
            r#"{{"price":{},"min_quantity":9007199254740993,"max_quantity":2100000000000000,"refund_policy":{{"type":"FullRefund"}}}}"#,
            u64::MAX
        );
        let quote = decode_quote(body.as_bytes(), LIMIT).expect("decodes");
        assert_eq!(quote.price, u64::MAX);
        assert_eq!(quote.min_quantity, 9_007_199_254_740_993);
    }

    #[test]
    fn malformed_bodies_are_refused() {
        for body in [
            &b""[..],
            b"null",
            b"[]",
            b"{}",
            // NET-52: refund_policy is required.
            br#"{"price":1,"min_quantity":1,"max_quantity":1}"#,
            br#"{"price":1,"min_quantity":1,"refund_policy":{"type":"FullRefund"}}"#,
            // Integers only.
            br#"{"price":1.5,"min_quantity":1,"max_quantity":1,"refund_policy":{"type":"FullRefund"}}"#,
            br#"{"price":-1,"min_quantity":1,"max_quantity":1,"refund_policy":{"type":"FullRefund"}}"#,
            br#"{"price":"1","min_quantity":1,"max_quantity":1,"refund_policy":{"type":"FullRefund"}}"#,
            br#"{"price":18446744073709551616,"min_quantity":1,"max_quantity":1,"refund_policy":{"type":"FullRefund"}}"#,
            // A duplicate member.
            br#"{"price":1,"price":2,"min_quantity":1,"max_quantity":1,"refund_policy":{"type":"FullRefund"}}"#,
            // Trailing data.
            br#"{"price":1,"min_quantity":1,"max_quantity":1,"refund_policy":{"type":"FullRefund"}} x"#,
            // An incomplete reserve proof.
            br#"{"price":1,"min_quantity":1,"max_quantity":1,"refund_policy":{"type":"FullRefund"},"reserve_proof":{"address":"a"}}"#,
        ] {
            assert_eq!(decode_quote(body, LIMIT), Err(QuoteDecodeError::Malformed), "{:?}", core::str::from_utf8(body));
        }
        let policy = |policy: &str| {
            format!(r#"{{"price":1,"min_quantity":1,"max_quantity":1,"refund_policy":{policy}}}"#)
        };
        // NET-53: unknown variant, PartialRefund without content.
        for body in [
            policy(r#"{"type":"NoRefund"}"#),
            policy(r#"{"type":"PartialRefund"}"#),
        ] {
            assert_eq!(
                decode_quote(body.as_bytes(), LIMIT),
                Err(QuoteDecodeError::UnknownRefundPolicy)
            );
        }
        // NET-53: a ratio that is not a non-negative decimal.
        for token in [
            "-0.1",
            "true",
            "null",
            "[0.1]",
            r#""abc""#,
            "1e999",
            "0.12345678901234567890123",
        ] {
            let body = policy(&format!(
                r#"{{"type":"PartialRefund","content":{{"anti_spam_deposit_ratio":{token}}}}}"#
            ));
            assert_eq!(
                decode_quote(body.as_bytes(), LIMIT),
                Err(QuoteDecodeError::InvalidRatio),
                "{token}"
            );
        }
        // NET-79: the size cap, and the caller's lower cap.
        let big = vec![b' '; 2000];
        assert!(matches!(
            decode_quote(&big, 1000),
            Err(QuoteDecodeError::Size(_))
        ));
    }

    #[test]
    fn ratio_tokens_are_exact_decimals() {
        // NET-53: integer, fraction and exponent forms, and the string form.
        assert!(
            ratio("0").is_zero()
                && ratio("0.0").is_zero()
                && ratio("0e5").is_zero()
                && ratio("0.000").is_zero()
        );
        assert_eq!(ratio("0.05"), ratio("5e-2"));
        assert_eq!(ratio("0.05"), ratio("0.0500"));
        assert_eq!(ratio("0.05"), ratio("5E-2"));
        assert_eq!(ratio("0.05"), ratio("0.5e-1"));
        assert_eq!(ratio("1e-6"), ratio("0.000001"));
        assert_eq!(ratio("1"), ratio("1.0"));
        assert_eq!(ratio("10"), ratio("1e1"));
        assert_eq!(ratio("10"), ratio("1e+1"));
        for token in [
            "", ".", "1.", ".5", "+1", "-1", "1e", "1e1.5", "0x10", "1,5", " 1", "1 ", "NaN",
            "Infinity", "1e-99999",
        ] {
            assert_eq!(
                Decimal::parse(token),
                Err(QuoteDecodeError::InvalidRatio),
                "{token:?}"
            );
        }
        let body = br#"{"price":1,"min_quantity":1,"max_quantity":1,"refund_policy":{"type":"PartialRefund","content":{"anti_spam_deposit_ratio":"0.02"}}}"#;
        assert_eq!(
            decode_quote(body, LIMIT)
                .expect("decodes")
                .refund_policy
                .anti_spam_deposit_ratio,
            ratio("0.02")
        );
    }

    #[test]
    fn ratio_bound_is_exact() {
        // NET-60 item 4: 0 to 0.2 inclusive.
        for token in ["0", "0.2", "2e-1", "0.19999999", "0.0001", "1e-40"] {
            assert!(ratio(token).at_most_one_over(5), "{token}");
        }
        for token in ["0.2000001", "0.21", "1", "0.5", "2", "1e3"] {
            assert!(!ratio(token).at_most_one_over(5), "{token}");
        }
        assert!(ratio("1").at_most_one_over(1));
        assert!(!ratio("1.01").at_most_one_over(1));
    }

    #[test]
    fn deposit_product_is_exact_decimal_arithmetic() {
        // SET-31: floor(btc * ratio) on the decimal value. In binary floating
        // point 0.07 * 100 is 7.000000000000001 and 0.57 * 100 is 56.99999999999999.
        assert_eq!(ratio("0.07").floor_mul(100), Some(7));
        assert_eq!(ratio("0.57").floor_mul(100), Some(57));
        assert_eq!(ratio("0.02").floor_mul(1_000_000), Some(20_000));
        assert_eq!(ratio("0.015").floor_mul(1_000_001), Some(15_000));
        assert_eq!(
            ratio("0.2").floor_mul(2_100_000_000_000_000),
            Some(420_000_000_000_000)
        );
        assert_eq!(ratio("0.0001").floor_mul(9_999), Some(0));
        assert_eq!(ratio("0.0001").floor_mul(10_000), Some(1));
        assert_eq!(ratio("0").floor_mul(u64::MAX), Some(0));
        assert_eq!(ratio("1e-50").floor_mul(u64::MAX), Some(0));
        assert_eq!(ratio("1").floor_mul(u64::MAX), Some(u64::MAX));
        assert_eq!(ratio("2").floor_mul(u64::MAX), None);
        // Agreement with integer arithmetic for ratios k / 10000.
        let mut rng = ChaCha20Rng::from_seed([0x90; 32]);
        for _ in 0..2000 {
            let amount = rng.next_u64() >> 12;
            let k = u64::from(rng.next_u32() % 2001);
            let token = format!("{}.{:04}", k / 10_000, k % 10_000);
            let expected =
                u64::try_from(u128::from(amount) * u128::from(k) / 10_000).expect("fits");
            assert_eq!(
                ratio(&token).floor_mul(amount),
                Some(expected),
                "{token} x {amount}"
            );
        }
    }

    #[test]
    fn decoder_is_total_on_random_input() {
        let mut rng = ChaCha20Rng::from_seed([0x91; 32]);
        let good = br#"{"price":1,"min_quantity":1,"max_quantity":1,"refund_policy":{"type":"PartialRefund","content":{"anti_spam_deposit_ratio":0.05}}}"#;
        for _ in 0..3000 {
            let mut body = good.to_vec();
            let index = usize::try_from(rng.next_u32()).expect("fits") % body.len();
            body[index] = u8::try_from(rng.next_u32() & 0xff).expect("masked");
            let _ = decode_quote(&body, LIMIT);
            let mut noise = vec![0u8; usize::try_from(rng.next_u32() % 64).expect("small")];
            rng.fill_bytes(&mut noise);
            let _ = decode_quote(&noise, LIMIT);
            if let Ok(text) = core::str::from_utf8(&noise) {
                let _ = Decimal::parse(text);
            }
        }
    }
}
