//! Fixed WOW preparation and replay. These functions confer no spending authority.
//! Secret recipes stay opaque to callers and must be sealed by the owning ledger.
//! Owned scratch/state is erased; constructor, compiler and vendored internal copies
//! remain outside this finite memory-lifetime guarantee.
use crate::signing::{
    build_output_with_decoys, parse_address, Coin, LwsDecoy, LwsOutput, SubaddrIndex, TxInput,
};
use curve25519_dalek::{
    constants::ED25519_BASEPOINT_POINT as G,
    traits::{Identity, IsIdentity},
};
use hmac::{Hmac, Mac};
use monero_oxide::{
    ed25519::{Commitment, CompressedPoint, Point, Scalar},
    ringct::{bulletproofs::Bulletproof, RctProofs, RctPrunable, RctType},
    transaction::{Input, NotPruned, Pruned, Timelock, Transaction},
};
use monero_wallet::{
    address::{AddressType, MoneroAddress, Network},
    interface::FeeRate,
    send::{Change, Eventuality, SignableTransaction},
    OutputWithDecoys,
};
use rand_chacha::ChaCha20Rng;
use rand_core::{RngCore, SeedableRng};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::io::Write as _;
use std::mem::{needs_drop, MaybeUninit};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

const MAGIC: &[u8] = b"Smirk/wallet/WOW/mainnet/spend-preparation/v1\0";
const ALGORITHM: &[u8] = b"Smirk/wallet/WOW/mainnet/type8-ring22/CLSAG-BPplus/signable-v1/ChaCha20/wow-C8-normalize-v1/single-plus-verify-v1\0";
const XMR_MAGIC: &[u8] = b"Smirk/wallet/XMR/mainnet/spend-preparation/v1\0";
const XMR_ALGORITHM: &[u8] = b"Smirk/wallet/XMR/mainnet/type6-ring16/CLSAG-BPplus/signable-v1/ChaCha20/monero-C-direct-v1/single-plus-verify-v1\0";
fn domain<'a>(asset: Coin, wow: &'a [u8], xmr: &'a [u8]) -> &'a [u8] { match asset { Coin::Wow => wow, Coin::Xmr => xmr } }
fn algorithm(asset: Coin) -> &'static [u8] { domain(asset, ALGORITHM, XMR_ALGORITHM) }
fn magic(asset: Coin) -> &'static [u8] { domain(asset, MAGIC, XMR_MAGIC) }
fn ring_len(asset: Coin) -> usize { match asset { Coin::Wow => 22, Coin::Xmr => 16 } }
fn rct(asset: Coin) -> RctType { match asset { Coin::Wow => RctType::WowneroClsagBulletproofPlus, Coin::Xmr => RctType::ClsagBulletproofPlus } }
fn asset_name(asset: Coin) -> &'static str { match asset { Coin::Wow => "wow", Coin::Xmr => "xmr" } }
const MAX_CONTEXT: usize = 1_048_576;
const MAX_BODY: usize = 2_097_152;
const MAX_WIRE: usize = 1_000_000;
const MAX_PREP: usize = 4_194_304;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Refusal(&'static str);
type Result<T> = std::result::Result<T, Refusal>;
fn require(ok: bool, cause: &'static str) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(Refusal(cause))
    }
}
fn sha(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}
fn domain_hash(domain: &[u8], bytes: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(domain);
    h.update(bytes);
    h.finalize().into()
}
const _: () = assert!(!needs_drop::<ChaCha20Rng>());
const _: () = assert!(!needs_drop::<Hmac<Sha256>>());
fn hmac(key: &[u8], domain: &[u8], bytes: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut storage = Zeroizing::new(MaybeUninit::<Hmac<Sha256>>::uninit());
    storage.write(<Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC accepts any key length"));
    // SAFETY: initialized exactly once above, never extracted or moved while live.
    // The no-Drop assertion permits erasing this owned storage without a destructor.
    let h = unsafe { storage.assume_init_mut() };
    h.update(domain);
    h.update(bytes);
    let mut output = Zeroizing::new([0u8; 32]);
    let target: &mut hmac::digest::Output<Hmac<Sha256>> = (&mut *output).into();
    hmac::digest::FixedOutputReset::finalize_into_reset(h, target);
    output
}
fn hex32(s: &str) -> Result<[u8; 32]> {
    require(
        s.len() == 64
            && s.bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)),
        "canonical hex required",
    )?;
    let mut out = [0; 32];
    hex::decode_to_slice(s, &mut out).map_err(|_| Refusal("hex decoding failed"))?;
    Ok(out)
}
fn decimal(s: &str, positive: bool) -> Result<u64> {
    require(
        !s.is_empty()
            && s.len() <= 20
            && s.bytes().all(|b| b.is_ascii_digit())
            && (s.len() == 1 || !s.starts_with('0')),
        "canonical u64 required",
    )?;
    let n = s.parse::<u64>().map_err(|_| Refusal("u64 overflow"))?;
    require(!positive || n > 0, "positive amount required")?;
    Ok(n)
}
fn point(bytes: [u8; 32]) -> Result<Point> {
    let p = CompressedPoint::from(bytes)
        .decompress()
        .ok_or(Refusal("point decoding failed"))?;
    let d: curve25519_dalek::EdwardsPoint = p.into();
    require(
        !d.is_identity() && d.is_torsion_free() && d.compress().to_bytes() == bytes,
        "prime-order nonidentity point required",
    )?;
    Ok(p)
}
fn scalar(bytes: &[u8; 32]) -> Result<Scalar> {
    let s = Option::<curve25519_dalek::Scalar>::from(
        curve25519_dalek::Scalar::from_canonical_bytes(*bytes),
    )
    .ok_or(Refusal("canonical scalar required"))?;
    require(
        s != curve25519_dalek::Scalar::ZERO,
        "nonzero scalar required",
    )?;
    Ok(Scalar::from(s))
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Subaddress {
    major: u32,
    minor: u32,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Source {
    transaction32: String,
    height: String,
    block_hash32: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Member {
    global_index: String,
    key32: String,
    commitment32: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Selected {
    public_key32: String,
    transaction_public_key32: String,
    output_index: u32,
    global_index: String,
    amount: String,
    commitment32: String,
    subaddress: Subaddress,
    key_image32: String,
    source: Option<Source>,
    ring: Vec<Member>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Recipient {
    address: String,
    amount: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct OwnedChange {
    address: String,
    subaddress: Subaddress,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Plan {
    schema: u8,
    asset: String,
    network: String,
    algorithm32: String,
    wallet_public_spend32: String,
    wallet_public_view32: String,
    inputs: Vec<Selected>,
    recipient: Recipient,
    change: OwnedChange,
    fee_rate: String,
    fee_mask: String,
    max_fee: String,
    unlock_time: String,
    memo: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Context {
    schema: u8,
    algorithm32: String,
    namespace32: String,
    genesis32: String,
    operation32: String,
    plan_digest32: String,
    wallet_public_identity32: String,
    plan: Plan,
}
fn canonical<T: Serialize>(value: &T) -> Result<Vec<u8>> {
    // Sort recursively even if a future dependency enables preserve_order.
    let mut value =
        serde_json::to_value(value).map_err(|_| Refusal("canonical conversion failed"))?;
    value.sort_all_objects();
    serde_json::to_vec(&value).map_err(|_| Refusal("canonical encoding failed"))
}
struct Checked {
    asset: Coin,
    context: Context,
    pre: [u8; 32],
    inputs: Vec<OutputWithDecoys>,
    images: Vec<CompressedPoint>,
    recipient: MoneroAddress,
    change: MoneroAddress,
    fee_rate: FeeRate,
    spend: Zeroizing<Scalar>,
}
fn checked(context: &str, view: &[u8; 32], spend: &[u8; 32]) -> Result<Checked> { checked_for(Coin::Wow, context, view, spend) }
fn checked_for(asset: Coin, context: &str, view: &[u8; 32], spend: &[u8; 32]) -> Result<Checked> {
    require(
        !context.is_empty() && context.len() <= MAX_CONTEXT && context.is_ascii(),
        "context bounds or encoding",
    )?;
    let c: Context =
        serde_json::from_str(context).map_err(|_| Refusal("closed context decoding failed"))?;
    require(
        canonical(&c)?
            == canonical(
                &serde_json::from_str::<serde_json::Value>(context)
                    .map_err(|_| Refusal("context JSON invalid"))?,
            )?,
        "missing or noncanonical context fields",
    )?;
    let p = &c.plan;
    let algorithm = hex::encode(sha(algorithm(asset)));
    require(
        c.schema == 1
            && p.schema == 1
            && c.algorithm32 == algorithm
            && p.algorithm32 == algorithm
            && p.asset == asset_name(asset)
            && p.network == "mainnet"
            && p.unlock_time == "0"
            && p.memo.is_none(),
        "fixed context differs",
    )?;
    for id in [&c.namespace32, &c.genesis32, &c.operation32] {
        require(hex32(id)? != [0; 32], "nonzero context identity required")?;
    }
    let view_s = Zeroizing::new(scalar(view)?);
    let spend_s = Zeroizing::new(scalar(spend)?);
    let spend_d: Zeroizing<curve25519_dalek::Scalar> = Zeroizing::new((*spend_s).into());
    let view_d: Zeroizing<curve25519_dalek::Scalar> = Zeroizing::new((*view_s).into());
    let pub_spend = Point::from(*spend_d * G);
    let pub_view = Point::from(*view_d * G);
    require(
        hex32(&p.wallet_public_spend32)? == pub_spend.compress().to_bytes()
            && hex32(&p.wallet_public_view32)? == pub_view.compress().to_bytes(),
        "ordinary wallet identity differs",
    )?;
    let identity = domain_hash(
        domain(asset, b"Smirk/wallet/WOW/mainnet/public-identity/v1\0", b"Smirk/wallet/XMR/mainnet/public-identity/v1\0"),
        &[
            pub_spend.compress().to_bytes(),
            pub_view.compress().to_bytes(),
        ]
        .concat(),
    );
    require(
        hex32(&c.wallet_public_identity32)? == identity
            && hex32(&c.plan_digest32)?
                == domain_hash(domain(asset, b"Smirk/wallet/WOW/mainnet/spend-plan/v1\0", b"Smirk/wallet/XMR/mainnet/spend-plan/v1\0"), &canonical(p)?),
        "plan or wallet digest differs",
    )?;
    require(!p.inputs.is_empty() && p.inputs.len() <= 64, "input bounds")?;
    let parse = |address: &str| {
        require(address.len() <= 256 && address.is_ascii(), "address bounds")?;
        let a = parse_address(address, Network::Mainnet, asset)
            .map_err(|_| Refusal(match asset { Coin::Wow => "WOW address invalid", Coin::Xmr => "XMR address invalid" }))?;
        require(
            matches!(a.kind(), AddressType::Legacy | AddressType::Subaddress),
            "integrated or featured address refused",
        )?;
        Ok(a)
    };
    let recipient = parse(&p.recipient.address)?;
    let change = parse(&p.change.address)?;
    let sub = &p.change.subaddress;
    let b = &spend_d;
    let a = &view_d;
    let is_primary = sub.major == 0 && sub.minor == 0;
    let m = Zeroizing::new(if is_primary {
        curve25519_dalek::Scalar::ZERO
    } else {
        crate::output::subaddress_secret(view, sub.major, sub.minor).into()
    });
    let expected_spend = G * (**b + *m);
    let expected_view = if is_primary {
        G * **a
    } else {
        expected_spend * **a
    };
    require(
        change.spend().compress().to_bytes() == expected_spend.compress().to_bytes()
            && change.view().compress().to_bytes() == expected_view.compress().to_bytes()
            && matches!(change.kind(), AddressType::Legacy) == is_primary,
        "change is not exact owned subaddress",
    )?;
    let fee_rate = decimal(&p.fee_rate, true)?;
    let fee_mask = decimal(&p.fee_mask, true)?;
    let max_fee = decimal(&p.max_fee, true)?;
    let fee = FeeRate::new(fee_rate, fee_mask).ok_or(Refusal("fee overflow"))?;
    require(
        fee_rate
            .checked_mul(MAX_WIRE as u64)
            .and_then(|v| v.checked_add(fee_mask - 1))
            .is_some(),
        "fee arithmetic overflow",
    )?;
    let amount = decimal(&p.recipient.amount, true)?;
    let mut total = 0u64;
    let mut inputs = Vec::with_capacity(p.inputs.len());
    let mut images = Vec::new();
    let mut seen = BTreeSet::new();
    let mut seen_images = BTreeSet::new();
    for selected in &p.inputs {
        let key = hex32(&selected.public_key32)?;
        point(key)?;
        point(hex32(&selected.transaction_public_key32)?)?;
        point(hex32(&selected.commitment32)?)?;
        require(seen.insert(key), "duplicate input")?;
        let global = decimal(&selected.global_index, false)?;
        let atoms = decimal(&selected.amount, true)?;
        total = total
            .checked_add(atoms)
            .ok_or(Refusal("input total overflow"))?;
        if let Some(source) = &selected.source {
            hex32(&source.transaction32)?;
            hex32(&source.block_hash32)?;
            decimal(&source.height, false)?;
        }
        require(selected.ring.len() == ring_len(asset), "ring length differs")?;
        let mut previous = None;
        let mut real = 0;
        let mut decoys = Vec::with_capacity(ring_len(asset) - 1);
        for member in &selected.ring {
            let index = decimal(&member.global_index, false)?;
            require(
                previous.is_none_or(|last| index > last),
                "ring order or duplicate",
            )?;
            previous = Some(index);
            point(hex32(&member.key32)?)?;
            point(hex32(&member.commitment32)?)?;
            if index == global {
                real += 1;
                require(
                    member.key32 == selected.public_key32
                        && member.commitment32 == selected.commitment32,
                    "real ring member differs",
                )?;
            } else {
                decoys.push(LwsDecoy {
                    global_index: index,
                    public_key: member.key32.clone(),
                    rct: member.commitment32.clone(),
                });
            }
        }
        require(real == 1, "exact real ring member required")?;
        let input = TxInput {
            output: LwsOutput {
                amount: atoms,
                public_key: selected.public_key32.clone(),
                tx_pub_key: selected.transaction_public_key32.clone(),
                index: selected.output_index,
                global_index: global,
                height: 0,
                rct: selected.commitment32.clone(),
                subaddr_index: Some(SubaddrIndex {
                    major: selected.subaddress.major,
                    minor: selected.subaddress.minor,
                }),
            },
            decoys,
        };
        let output = build_output_with_decoys(&input, view, &spend_s)
            .map_err(|_| Refusal("owned output or commitment differs"))?;
        let offset: Zeroizing<curve25519_dalek::Scalar> =
            Zeroizing::new(output.key_offset().into());
        let one = Zeroizing::new(*spend_d + *offset);
        let image = Point::from(Point::biased_hash(key).into() * *one).compress();
        require(
            hex32(&selected.key_image32)? == image.to_bytes()
                && seen_images.insert(image.to_bytes()),
            "key image differs or duplicates",
        )?;
        inputs.push(output);
        images.push(image);
    }
    require(
        amount.checked_add(max_fee).is_some() && amount < total,
        "insufficient exact payment and fee cap",
    )?;
    let raw = canonical(&c)?;
    let mut pre = Sha256::new();
    pre.update(domain(asset, b"Smirk/wallet/WOW/mainnet/spend-precontext/v1\0", b"Smirk/wallet/XMR/mainnet/spend-precontext/v1\0"));
    pre.update(
        u64::try_from(raw.len())
            .map_err(|_| Refusal("context bound"))?
            .to_be_bytes(),
    );
    pre.update(raw);
    Ok(Checked {
        asset,
        context: c,
        pre: pre.finalize().into(),
        inputs,
        images,
        recipient,
        change,
        fee_rate: fee,
        spend: spend_s,
    })
}
#[cfg(test)]
fn complete(pre: &[u8; 32], body: &[u8], unsigned: &[u8]) -> [u8; 32] { complete_for(Coin::Wow, pre, body, unsigned) }
fn complete_for(asset: Coin, pre: &[u8; 32], body: &[u8], unsigned: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(domain(asset, b"Smirk/wallet/WOW/mainnet/complete-spend-context/v1\0", b"Smirk/wallet/XMR/mainnet/complete-spend-context/v1\0"));
    h.update(pre);
    for bytes in [body, unsigned] {
        h.update(
            u64::try_from(bytes.len())
                .expect("bounded slice")
                .to_be_bytes(),
        );
        h.update(bytes);
    }
    h.finalize().into()
}
struct Prepared {
    asset: Coin,
    ids: [[u8; 32]; 6],
    context: [u8; 32],
    fee: u64,
    signing: Zeroizing<[u8; 32]>,
    body: Zeroizing<Vec<u8>>,
    unsigned: Vec<u8>,
}
fn ids(c: &Context) -> Result<[[u8; 32]; 6]> {
    Ok([
        hex32(&c.algorithm32)?,
        hex32(&c.namespace32)?,
        hex32(&c.genesis32)?,
        hex32(&c.operation32)?,
        hex32(&c.plan_digest32)?,
        hex32(&c.wallet_public_identity32)?,
    ])
}
impl Prepared {
    fn encode(&self) -> Result<Zeroizing<Vec<u8>>> {
        require(
            self.body.len() <= MAX_BODY && self.unsigned.len() <= MAX_WIRE,
            "preparation bounds",
        )?;
        let length = magic(self.asset)
            .len()
            .checked_add(1 + 6 * 32 + 32 + 8 + 32 + 8)
            .and_then(|n| n.checked_add(self.body.len()))
            .and_then(|n| n.checked_add(self.unsigned.len()))
            .ok_or(Refusal("preparation length overflow"))?;
        require(length <= MAX_PREP, "preparation total bound")?;
        let mut out = Zeroizing::new(vec![0u8; length]);
        let mut writer = out.as_mut_slice();
        writer
            .write_all(magic(self.asset))
            .map_err(|_| Refusal("preparation writer bound"))?;
        writer
            .write_all(&[1])
            .map_err(|_| Refusal("preparation writer bound"))?;
        for id in &self.ids {
            writer
                .write_all(id)
                .map_err(|_| Refusal("preparation writer bound"))?;
        }
        for bytes in [&self.context[..], &self.fee.to_be_bytes(), &*self.signing] {
            writer
                .write_all(bytes)
                .map_err(|_| Refusal("preparation writer bound"))?;
        }
        for bytes in [&*self.body, &self.unsigned] {
            writer
                .write_all(
                    &u32::try_from(bytes.len())
                        .map_err(|_| Refusal("length overflow"))?
                        .to_be_bytes(),
                )
                .map_err(|_| Refusal("preparation writer bound"))?;
            writer
                .write_all(bytes)
                .map_err(|_| Refusal("preparation writer bound"))?;
        }
        require(writer.is_empty(), "preparation encoded size differs")?;
        Ok(out)
    }
    fn decode(bytes: &[u8], checked: &Checked) -> Result<Self> {
        require(
            bytes.len() <= MAX_PREP && bytes.starts_with(magic(checked.asset)),
            "preparation framing",
        )?;
        let mut r = Reader(&bytes[magic(checked.asset).len()..]);
        require(r.byte()? == 1, "preparation version")?;
        let mut header = [[0; 32]; 6];
        for id in &mut header {
            *id = r.array()?;
        }
        let context = r.array()?;
        let fee = u64::from_be_bytes(r.array()?);
        let signing = Zeroizing::new(r.array()?);
        let body = Zeroizing::new(r.blob(MAX_BODY)?.to_vec());
        let unsigned = r.blob(MAX_WIRE)?.to_vec();
        require(r.0.is_empty(), "trailing preparation bytes")?;
        require(
            header == ids(&checked.context)?
                && fee > 0
                && fee <= decimal(&checked.context.plan.max_fee, true)?
                && complete_for(checked.asset, &checked.pre, &body, &unsigned) == context,
            "preparation binding differs",
        )?;
        let p = Self {
            asset: checked.asset,
            ids: header,
            context,
            fee,
            signing,
            body,
            unsigned,
        };
        require(p.encode()?.as_slice() == bytes, "noncanonical preparation")?;
        Ok(p)
    }
}
struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        require(n <= self.0.len(), "truncated bytes")?;
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }
    fn array<const N: usize>(&mut self) -> Result<[u8; N]> {
        self.take(N)?
            .try_into()
            .map_err(|_| Refusal("fixed byte length"))
    }
    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    fn blob(&mut self, max: usize) -> Result<&'a [u8]> {
        let n = usize::try_from(u32::from_be_bytes(self.array()?))
            .map_err(|_| Refusal("length overflow"))?;
        require(n > 0 && n <= max, "bounded length required")?;
        self.take(n)
    }
    fn var(&mut self) -> Result<u64> {
        let mut out = 0u64;
        for i in 0..10 {
            let b = self.byte()?;
            require(i < 9 || b <= 1, "varint overflow")?;
            out |= u64::from(b & 127) << (i * 7);
            if b < 128 {
                require(i == 0 || b != 0, "noncanonical varint")?;
                return Ok(out);
            }
        }
        Err(Refusal("varint overflow"))
    }
}
struct BoundedWriter<'a>(&'a mut [u8]);
impl std_shims::io::Write for BoundedWriter<'_> {
    fn flush(&mut self) -> std_shims::io::Result<()> {
        Ok(())
    }

    fn write(&mut self, bytes: &[u8]) -> std_shims::io::Result<usize> {
        if bytes.len() > self.0.len() {
            return Err(std_shims::io::Error::other("private writer bound"));
        }
        let (target, remaining) = std::mem::take(&mut self.0).split_at_mut(bytes.len());
        target.copy_from_slice(bytes);
        self.0 = remaining;
        Ok(bytes.len())
    }
}
fn varint_len(mut value: u64) -> usize {
    let mut length = 1;
    while value >= 128 {
        value >>= 7;
        length += 1;
    }
    length
}
fn input_length(input: &OutputWithDecoys) -> Result<usize> {
    let ring = input.decoys();
    require(matches!(ring.len(), 16 | 22), "unsupported ring input encoding")?;
    104usize
        .checked_add(varint_len(
            u64::try_from(ring.len()).map_err(|_| Refusal("ring length"))?,
        ))
        .and_then(|n| {
            n.checked_add(
                ring.offsets()
                    .iter()
                    .map(|offset| varint_len(*offset))
                    .sum::<usize>(),
            )
        })
        .and_then(|n| n.checked_add(1 + ring.len() * 64))
        .ok_or(Refusal("input encoded size overflow"))
}
fn write_input(input: &OutputWithDecoys) -> Result<Zeroizing<Vec<u8>>> {
    let mut bytes = Zeroizing::new(vec![0u8; input_length(input)?]);
    let mut writer = BoundedWriter(bytes.as_mut_slice());
    input
        .write(&mut writer)
        .map_err(|_| Refusal("bounded input encoding failed"))?;
    require(writer.0.is_empty(), "input encoded size differs")?;
    Ok(bytes)
}
fn body_length(c: &Checked) -> Result<usize> {
    let mut length = 33usize
        .checked_add(varint_len(
            u64::try_from(c.inputs.len()).map_err(|_| Refusal("input length"))?,
        ))
        .ok_or(Refusal("body length"))?;
    for input in &c.inputs {
        length = length
            .checked_add(input_length(input)?)
            .ok_or(Refusal("body length"))?;
    }
    let payment = c.recipient.to_string().len();
    let change = c.change.to_string().len();
    for address in [payment, change] {
        length = length
            .checked_add(
                1 + varint_len(u64::try_from(address).map_err(|_| Refusal("address length"))?)
                    + address,
            )
            .ok_or(Refusal("body length"))?;
    }
    length = length
        .checked_add(1 + 8 + 1 + 16)
        .ok_or(Refusal("body length"))?;
    require(length <= MAX_BODY, "body encoding bound")?;
    Ok(length)
}
fn write_body(tx: &SignableTransaction, length: usize) -> Result<Zeroizing<Vec<u8>>> {
    require(length <= MAX_BODY, "body encoding bound")?;
    let mut bytes = Zeroizing::new(vec![0u8; length]);
    let mut writer = BoundedWriter(bytes.as_mut_slice());
    tx.write(&mut writer)
        .map_err(|_| Refusal("bounded body encoding failed"))?;
    require(writer.0.is_empty(), "body encoded size differs")?;
    Ok(bytes)
}
// Preflight every upstream collection before the upstream reader can allocate it.
// The complete input bytes must equal locally re-derived ownership/ring data.
fn read_body(p: &Prepared, c: &Checked) -> Result<SignableTransaction> {
    let mut r = Reader(&p.body);
    require(r.byte()? == match c.asset { Coin::Wow => 8, Coin::Xmr => 6 }, "recipe type differs")?;
    r.take(32)?;
    require(
        r.var()? == u64::try_from(c.inputs.len()).map_err(|_| Refusal("input count"))?,
        "recipe inputs differ",
    )?;
    for input in &c.inputs {
        let bytes = write_input(input)?;
        require(
            r.take(bytes.len())? == bytes.as_slice(),
            "recipe owned input differs",
        )?;
    }
    require(r.var()? == 2, "exact payment and change required")?;
    let mut payment = false;
    let mut change = false;
    for _ in 0..2 {
        let kind = r.byte()?;
        require(kind <= 1, "private change form refused")?;
        let length = usize::try_from(r.var()?).map_err(|_| Refusal("address length"))?;
        require(length > 0 && length <= 256, "address bounds")?;
        let address = r.take(length)?;
        if kind == 0 {
            require(
                !payment
                    && address == c.recipient.to_string().as_bytes()
                    && u64::from_le_bytes(r.array()?)
                        == decimal(&c.context.plan.recipient.amount, true)?,
                "recipe payment differs",
            )?;
            payment = true;
        } else {
            require(
                !change && address == c.change.to_string().as_bytes(),
                "recipe change differs",
            )?;
            change = true;
        }
    }
    require(payment && change && r.var()? == 0, "recipe data refused")?;
    let rate = u64::from_le_bytes(r.array()?);
    let mask = u64::from_le_bytes(r.array()?);
    require(
        rate == decimal(&c.context.plan.fee_rate, true)?
            && mask == decimal(&c.context.plan.fee_mask, true)?
            && r.0.is_empty(),
        "recipe fees or trailing bytes differ",
    )?;
    let mut reader = p.body.as_slice();
    let body =
        SignableTransaction::read(&mut reader).map_err(|_| Refusal("recipe decode failed"))?;
    require(
        reader.is_empty()
            && write_body(&body, body_length(c)?)?.as_slice() == p.body.as_slice()
            && body.necessary_fee() == p.fee,
        "recipe canonical bytes or actual fee differs",
    )?;
    Ok(body)
}
fn raw_tx_bounds(asset: Coin, bytes: &[u8], inputs: usize, signed: bool) -> Result<()> {
    require(
        !bytes.is_empty() && bytes.len() <= MAX_WIRE,
        "transaction bounds",
    )?;
    let mut r = Reader(bytes);
    require(
        r.var()? == 2
            && r.var()? == 0
            && r.var()? == u64::try_from(inputs).map_err(|_| Refusal("input count"))?,
        "transaction prefix differs",
    )?;
    for _ in 0..inputs {
        require(
            r.byte()? == 2 && r.var()? == 0 && r.var()? == ring_len(asset) as u64,
            "transaction ring shape differs",
        )?;
        for _ in 0..ring_len(asset) {
            r.var()?;
        }
        r.take(32)?;
    }
    require(r.var()? == 2, "transaction output count differs")?;
    for _ in 0..2 {
        require(r.var()? == 0, "explicit output amount refused")?;
        let target = r.byte()?;
        require(target == 2 || target == 3, "output target differs")?;
        r.take(32)?;
        if target == 3 {
            r.byte()?;
        }
    }
    let extra = usize::try_from(r.var()?).map_err(|_| Refusal("extra length"))?;
    require(extra <= 2048, "extra bounds")?;
    r.take(extra)?;
    require(r.byte()? == match asset { Coin::Wow => 8, Coin::Xmr => 6 }, "transaction type differs")?;
    r.var()?;
    r.take(16 + 64)?;
    require(r.var()? == 1, "single Plus proof required")?;
    r.take(192)?;
    for _ in 0..2 {
        require(r.var()? == 7, "two-output Plus proof dimension differs")?;
        r.take(224)?;
    }
    if signed {
        r.take(inputs.checked_mul(ring_len(asset) * 32 + 96).ok_or(Refusal("signature bounds"))?)?;
    }
    require(r.0.is_empty(), "transaction trailing or missing signatures")
}
fn normalized(asset: Coin, pruned: &Transaction<Pruned>) -> Result<Transaction<Pruned>> {
    let mut copy = pruned.clone();
    let Transaction::V2 {
        proofs: Some(proofs),
        ..
    } = &mut copy
    else {
        return Err(Refusal("type8 base missing"));
    };
    require(
        proofs.rct_type == rct(asset)
            && proofs.base.commitments.len() == 2,
        "type8 output commitments required",
    )?;
    for commitment in &mut proofs.base.commitments {
        let valid = point(commitment.to_bytes())?;
        if asset == Coin::Wow { *commitment = Point::from(valid.into().mul_by_cofactor()).compress(); }
    }
    Ok(copy)
}
fn parse_unsigned(
    p: &Prepared,
    c: &Checked,
    body: &SignableTransaction,
) -> Result<(Transaction<Pruned>, Bulletproof)> {
    raw_tx_bounds(c.asset, &p.unsigned, c.inputs.len(), false)?;
    let mut reader = p.unsigned.as_slice();
    let tx = Transaction::<Pruned>::read(&mut reader)
        .map_err(|_| Refusal("unsigned transaction decode failed"))?;
    let base_len = p.unsigned.len() - reader.len();
    let mut proof_reader = Reader(reader);
    let count = proof_reader.var()?;
    reader = proof_reader.0;
    require(
        tx.serialize() == p.unsigned[..base_len] && count == 1,
        "unsigned canonical base or proof count",
    )?;
    // read_plus is bounded by the exact raw dimension check above.
    let proof =
        Bulletproof::read_plus(&mut reader).map_err(|_| Refusal("Plus proof decoding failed"))?;
    require(reader.is_empty(), "unsigned proof trailing bytes")?;
    let Transaction::V2 {
        prefix,
        proofs: Some(base),
    } = &tx
    else {
        return Err(Refusal("unsigned type8 missing"));
    };
    let reconstructed = Transaction::<NotPruned>::V2 {
        prefix: prefix.clone(),
        proofs: Some(RctProofs {
            base: base.base.clone(),
            prunable: RctPrunable::Clsag {
                rct_type: rct(c.asset),
                bulletproof: proof.clone(),
                clsags: vec![],
                pseudo_outs: vec![],
            },
        }),
    };
    require(
        reconstructed.serialize() == p.unsigned
            && prefix.additional_timelock == Timelock::None
            && base.base.fee == p.fee,
        "unsigned representation differs",
    )?;
    let mut order: Vec<_> = c.images.iter().copied().zip(c.inputs.iter()).collect();
    order.sort_by_key(|entry| std::cmp::Reverse(entry.0.to_bytes()));
    require(prefix.inputs.len() == order.len(), "unsigned input count")?;
    for (actual, (image, input)) in prefix.inputs.iter().zip(&order) {
        require(
            matches!(actual,Input::ToKey{amount:None,key_offsets,key_image} if key_offsets.as_slice()==input.decoys().offsets()&&key_image==image),
            "unsigned key image or ring differs",
        )?;
    }
    let n = normalized(c.asset, &tx)?;
    require(
        Eventuality::from(body.clone()).matches(&n),
        "unsigned outputs differ from exact recipe",
    )?;
    let Transaction::V2 {
        proofs: Some(norm), ..
    } = &n
    else {
        return Err(Refusal("normalized base missing"));
    };
    let mut material = proof.serialize();
    for commitment in &norm.base.commitments {
        material.extend_from_slice(&commitment.to_bytes());
    }
    let bind = [p.ids[0], p.context, sha(&material)].concat();
    let seed = hmac(
        &*p.signing,
        domain(c.asset, b"Smirk/wallet/WOW/mainnet/type8-plus-verifier/v1\0", b"Smirk/wallet/XMR/mainnet/type6-plus-verifier/v1\0"),
        &bind,
    );
    let mut rng_storage = Zeroizing::new(MaybeUninit::<ChaCha20Rng>::uninit());
    rng_storage.write(ChaCha20Rng::from_seed(*seed));
    // SAFETY: initialized once above; only this live mutable borrow is exposed.
    // Never extract the RNG; storage erasure is valid because it has no destructor.
    let rng = unsafe { rng_storage.assume_init_mut() };
    require(
        matches!(proof, Bulletproof::Plus(_)) && proof.verify(rng, &norm.base.commitments),
        "Plus proof verification failed",
    )?;
    Ok((tx, proof))
}
fn validate_prepared(context: &str, bytes: &[u8], view: &[u8; 32], spend: &[u8; 32]) -> Result<(Checked, Prepared, SignableTransaction)> {
    validate_prepared_for(Coin::Wow, context, bytes, view, spend)
}
fn validate_prepared_for(asset: Coin, context: &str, bytes: &[u8], view: &[u8; 32], spend: &[u8; 32]) -> Result<(Checked, Prepared, SignableTransaction)> {
    let c = checked_for(asset, context, view, spend)?;
    let p = Prepared::decode(bytes, &c)?;
    let body = read_body(&p, &c)?;
    parse_unsigned(&p, &c, &body)?;
    Ok((c, p, body))
}
fn prepare(context: &str, view: &[u8; 32], spend: &[u8; 32]) -> Result<Prepared> {
    prepare_using(context, view, spend, &mut rand_core::OsRng)
}
fn prepare_using(context: &str, view: &[u8; 32], spend: &[u8; 32], entropy: &mut (impl RngCore + rand_core::CryptoRng)) -> Result<Prepared> {
    prepare_using_for(Coin::Wow, context, view, spend, entropy)
}
fn prepare_using_for(asset: Coin, context: &str, view: &[u8; 32], spend: &[u8; 32], entropy: &mut (impl RngCore + rand_core::CryptoRng)) -> Result<Prepared> {
    let c = checked_for(asset, context, view, spend)?;
    let mut master = Zeroizing::new([0; 64]);
    entropy
        .try_fill_bytes(&mut *master)
        .map_err(|_| Refusal("transaction entropy unavailable"))?;
    let outgoing = hmac(
        &master[..32],
        domain(asset, b"Smirk/wallet/WOW/mainnet/outgoing-view/v1\0", b"Smirk/wallet/XMR/mainnet/outgoing-view/v1\0"),
        &c.pre,
    );
    let encoded_length = body_length(&c)?;
    let tx = SignableTransaction::new(
        rct(asset),
        outgoing,
        c.inputs,
        vec![(
            c.recipient,
            decimal(&c.context.plan.recipient.amount, true)?,
        )],
        Change::fingerprintable(Some(c.change)),
        vec![],
        c.fee_rate,
    )
    .map_err(|_| Refusal("transaction preparation failed"))?;
    let fee = tx.necessary_fee();
    require(
        fee > 0 && fee <= decimal(&c.context.plan.max_fee, true)?,
        "actual fee exceeds cap",
    )?;
    let body = write_body(&tx, encoded_length)?;
    let unsigned = tx
        .unsigned_transaction(c.images)
        .ok_or(Refusal("unsigned inputs differ"))?
        .serialize();
    require(
        body.len() <= MAX_BODY && unsigned.len() <= MAX_WIRE,
        "prepared byte bounds",
    )?;
    let context = complete_for(asset, &c.pre, &body, &unsigned);
    let signing = hmac(
        &master[32..],
        domain(asset, b"Smirk/wallet/WOW/mainnet/exact-signing-stream/v1\0", b"Smirk/wallet/XMR/mainnet/exact-signing-stream/v1\0"),
        &context,
    );
    Ok(Prepared {
        asset,
        ids: ids(&c.context)?,
        context,
        fee,
        signing,
        body,
        unsigned,
    })
}
fn verify_signed(
    c: &Checked,
    p: &Prepared,
    body: &SignableTransaction,
    wire: &[u8],
    txid: &str,
) -> Result<()> {
    raw_tx_bounds(c.asset, wire, c.inputs.len(), true)?;
    require(
        wire.starts_with(&p.unsigned),
        "signed wire differs from saved unsigned proof",
    )?;
    let mut reader = wire;
    let signed = Transaction::<NotPruned>::read(&mut reader)
        .map_err(|_| Refusal("signed transaction decoding failed"))?;
    require(
        reader.is_empty() && signed.serialize() == wire && signed.hash() == hex32(txid)?,
        "signed canonical bytes or txid differs",
    )?;
    let (unsigned, _) = parse_unsigned(p, c, body)?;
    require(
        signed.prefix() == unsigned.prefix(),
        "signed prefix differs",
    )?;
    let Transaction::V2 {
        proofs: Some(proofs),
        ..
    } = &signed
    else {
        return Err(Refusal("signed type8 missing"));
    };
    let Transaction::V2 {
        proofs: Some(expected),
        ..
    } = &unsigned
    else {
        return Err(Refusal("unsigned type8 missing"));
    };
    require(
        proofs.base == expected.base && proofs.rct_type() == rct(c.asset),
        "signed base differs",
    )?;
    let RctPrunable::Clsag {
        clsags,
        pseudo_outs,
        ..
    } = &proofs.prunable
    else {
        return Err(Refusal("CLSAG signatures missing"));
    };
    require(
        clsags.len() == c.inputs.len() && pseudo_outs.len() == c.inputs.len(),
        "CLSAG signature count differs",
    )?;
    let hash = signed
        .signature_hash()
        .ok_or(Refusal("signature hash unavailable"))?;
    let mut order: Vec<_> = c.images.iter().copied().zip(c.inputs.iter()).collect();
    order.sort_by_key(|entry| std::cmp::Reverse(entry.0.to_bytes()));
    for ((sig, pseudo), (image, input)) in clsags.iter().zip(pseudo_outs).zip(order) {
        sig.verify(
            input
                .decoys()
                .ring()
                .iter()
                .map(|pair| [pair[0].compress(), pair[1].compress()])
                .collect(),
            &image,
            pseudo,
            &hash,
        )
        .map_err(|_| Refusal("CLSAG verification failed"))?;
    }
    let lhs = pseudo_outs
        .iter()
        .try_fold(curve25519_dalek::EdwardsPoint::identity(), |sum, p| {
            Ok::<_, Refusal>(sum + point(p.to_bytes())?.into())
        })?;
    let n = normalized(c.asset, &unsigned)?;
    let Transaction::V2 {
        proofs: Some(base), ..
    } = n
    else {
        return Err(Refusal("normalized base missing"));
    };
    let rhs = base
        .base
        .commitments
        .iter()
        .try_fold(curve25519_dalek::EdwardsPoint::identity(), |sum, p| {
            Ok::<_, Refusal>(sum + point(p.to_bytes())?.into())
        })?
        + Commitment::new(Scalar::ZERO, p.fee).commit().into();
    require(lhs == rhs, "normalized commitment balance differs")
}
fn summary(
    c: &Checked,
    p: &Prepared,
    encoded: &[u8],
    wire: Option<(&[u8], &str)>,
) -> Result<String> {
    let mut v = serde_json::json!({"schema":1,"algorithm32":c.context.algorithm32,"namespace32":c.context.namespace32,"genesis32":c.context.genesis32,"operation32":c.context.operation32,"planDigest32":c.context.plan_digest32,"walletPublicIdentity32":c.context.wallet_public_identity32,"completeContext32":hex::encode(p.context),"preparationDigest32":hex::encode(domain_hash(domain(c.asset, b"Smirk/wallet/WOW/mainnet/preparation-digest/v1\0", b"Smirk/wallet/XMR/mainnet/preparation-digest/v1\0"),encoded)),"unsignedDigest32":hex::encode(sha(&p.unsigned)),"fee":p.fee.to_string(),"keyImages32":c.images.iter().map(|p|hex::encode(p.to_bytes())).collect::<Vec<_>>()});
    if let Some((bytes, id)) = wire {
        v["txid32"] = id.into();
        v["wireDigest32"] = hex::encode(sha(bytes)).into();
    }
    serde_json::to_string(&v).map_err(|_| Refusal("summary encoding failed"))
}
fn sign_exact(context: &str, bytes: &[u8], view: &[u8; 32], spend: &[u8; 32]) -> Result<(String, Vec<u8>, Zeroizing<Vec<u8>>)> {
    sign_exact_for(Coin::Wow, context, bytes, view, spend)
}
fn sign_exact_for(asset: Coin, context: &str, bytes: &[u8], view: &[u8; 32], spend: &[u8; 32]) -> Result<(String, Vec<u8>, Zeroizing<Vec<u8>>)> {
    let (c, p, body) = validate_prepared_for(asset, context, bytes, view, spend)?;
    // Proof production is permitted only in prepare and this exact retained replay.
    require(
        body.clone()
            .unsigned_transaction(c.images.clone())
            .ok_or(Refusal("replay inputs differ"))?
            .serialize()
            == p.unsigned,
        "deterministic unsigned replay differs",
    )?;
    let receipt = Zeroizing::new(p.body[1..33].to_vec());
    let mut rng_storage = Zeroizing::new(MaybeUninit::<ChaCha20Rng>::uninit());
    rng_storage.write(ChaCha20Rng::from_seed(*p.signing));
    // SAFETY: initialized once above, never extracted, and borrowed only here.
    // The compile-time no-Drop assertion permits wiping its complete owned storage.
    let rng = unsafe { rng_storage.assume_init_mut() };
    let signed = body
        .sign(rng, &c.spend)
        .map_err(|_| Refusal("exact signature failed"))?;
    let wire = signed.serialize();
    let txid = hex::encode(signed.hash());
    verify_signed(&c, &p, &read_body(&p, &c)?, &wire, &txid)?;
    // The outgoing key is sufficient to reconstruct payment proofs, never a master wallet key.
    Ok((summary(&c, &p, bytes, Some((&wire, &txid)))?, wire, receipt))
}
fn js_error(error: Refusal) -> JsValue {
    JsValue::from_str(&format!("Wallet WOW spend refused: {}.", error.0))
}
fn js_error_xmr(error: Refusal) -> JsValue {
    JsValue::from_str(&format!("Wallet XMR spend refused: {}.", error.0))
}
fn js_key(value: &js_sys::Uint8Array) -> Result<Zeroizing<[u8; 32]>> {
    require(
        value.length() == 32 && value.buffer().is_instance_of::<js_sys::ArrayBuffer>(),
        "unshared32 key bytes required",
    )?;
    let mut out = Zeroizing::new([0; 32]);
    value.copy_to(&mut *out);
    Ok(out)
}
fn js_bytes(value: &js_sys::Uint8Array, max: usize) -> Result<Zeroizing<Vec<u8>>> {
    require(
        value.length() > 0
            && usize::try_from(value.length()).is_ok_and(|n| n <= max)
            && value.buffer().is_instance_of::<js_sys::ArrayBuffer>(),
        "unshared bounded bytes required",
    )?;
    Ok(Zeroizing::new(value.to_vec()))
}
fn object(
    summary: &str,
    bytes: &[u8],
    name: &str,
    receipt: Option<&[u8]>,
) -> std::result::Result<JsValue, JsValue> {
    let out = js_sys::Object::new();
    js_sys::Reflect::set(&out, &"summary".into(), &summary.into())?;
    js_sys::Reflect::set(&out, &name.into(), &js_sys::Uint8Array::from(bytes))?;
    if let Some(receipt) = receipt {
        js_sys::Reflect::set(
            &out,
            &"paymentReceipt".into(),
            &js_sys::Uint8Array::from(receipt),
        )?;
    }
    Ok(out.into())
}
#[wasm_bindgen]
pub fn prepare_wallet_wow_spend(
    context_json: &str,
    view_key: &js_sys::Uint8Array,
    spend_key: &js_sys::Uint8Array,
) -> std::result::Result<JsValue, JsValue> {
    let work = || {
        let view = js_key(view_key)?;
        let spend = js_key(spend_key)?;
        let p = prepare(context_json, &view, &spend)?;
        let bytes = p.encode()?;
        let c = checked(context_json, &view, &spend)?;
        Ok::<_, Refusal>((summary(&c, &p, &bytes, None)?, bytes))
    };
    let (summary, bytes) = work().map_err(js_error)?;
    object(&summary, &bytes, "prepared", None)
}
#[wasm_bindgen]
pub fn validate_wallet_wow_spend_preparation(
    context_json: &str,
    prepared: &js_sys::Uint8Array,
    view_key: &js_sys::Uint8Array,
    spend_key: &js_sys::Uint8Array,
) -> std::result::Result<String, JsValue> {
    (|| {
        let view = js_key(view_key)?;
        let spend = js_key(spend_key)?;
        let bytes = js_bytes(prepared, MAX_PREP)?;
        let (c, p, _) = validate_prepared(context_json, &bytes, &view, &spend)?;
        summary(&c, &p, &bytes, None)
    })()
    .map_err(js_error)
}
#[wasm_bindgen]
pub fn sign_wallet_wow_spend_exact(
    context_json: &str,
    prepared: &js_sys::Uint8Array,
    view_key: &js_sys::Uint8Array,
    spend_key: &js_sys::Uint8Array,
) -> std::result::Result<JsValue, JsValue> {
    let (summary, wire, receipt) = (|| {
        let view = js_key(view_key)?;
        let spend = js_key(spend_key)?;
        let bytes = js_bytes(prepared, MAX_PREP)?;
        sign_exact(context_json, &bytes, &view, &spend)
    })()
    .map_err(js_error)?;
    object(&summary, &wire, "wire", Some(&receipt))
}
#[wasm_bindgen]
pub fn validate_wallet_wow_spend_signed(
    context_json: &str,
    prepared: &js_sys::Uint8Array,
    wire: &js_sys::Uint8Array,
    txid32: &str,
    view_key: &js_sys::Uint8Array,
    spend_key: &js_sys::Uint8Array,
) -> std::result::Result<String, JsValue> {
    (|| {
        let view = js_key(view_key)?;
        let spend = js_key(spend_key)?;
        let bytes = js_bytes(prepared, MAX_PREP)?;
        let wire = js_bytes(wire, MAX_WIRE)?;
        let (c, p, body) = validate_prepared(context_json, &bytes, &view, &spend)?;
        verify_signed(&c, &p, &body, &wire, txid32)?;
        summary(&c, &p, &bytes, Some((&wire, txid32)))
    })()
    .map_err(js_error)
}

#[wasm_bindgen]
pub fn prepare_wallet_xmr_spend(context_json: &str, view_key: &js_sys::Uint8Array, spend_key: &js_sys::Uint8Array) -> std::result::Result<JsValue, JsValue> {
    let (summary, bytes) = (|| {
        let view = js_key(view_key)?; let spend = js_key(spend_key)?;
        let p = prepare_using_for(Coin::Xmr, context_json, &view, &spend, &mut rand_core::OsRng)?;
        let bytes = p.encode()?; let c = checked_for(Coin::Xmr, context_json, &view, &spend)?;
        Ok::<_, Refusal>((summary(&c, &p, &bytes, None)?, bytes))
    })().map_err(js_error_xmr)?;
    object(&summary, &bytes, "prepared", None)
}
#[wasm_bindgen]
pub fn validate_wallet_xmr_spend_preparation(context_json: &str, prepared: &js_sys::Uint8Array, view_key: &js_sys::Uint8Array, spend_key: &js_sys::Uint8Array) -> std::result::Result<String, JsValue> {
    (|| { let view=js_key(view_key)?; let spend=js_key(spend_key)?; let bytes=js_bytes(prepared, MAX_PREP)?;
        let (c,p,_) = validate_prepared_for(Coin::Xmr, context_json, &bytes, &view, &spend)?;
        summary(&c,&p,&bytes,None) })().map_err(js_error_xmr)
}
#[wasm_bindgen]
pub fn sign_wallet_xmr_spend_exact(context_json: &str, prepared: &js_sys::Uint8Array, view_key: &js_sys::Uint8Array, spend_key: &js_sys::Uint8Array) -> std::result::Result<JsValue, JsValue> {
    let (summary,wire,receipt) = (|| { let view=js_key(view_key)?; let spend=js_key(spend_key)?; let bytes=js_bytes(prepared, MAX_PREP)?;
        sign_exact_for(Coin::Xmr, context_json, &bytes, &view, &spend) })().map_err(js_error_xmr)?;
    object(&summary,&wire,"wire",Some(&receipt))
}
#[wasm_bindgen]
pub fn validate_wallet_xmr_spend_signed(context_json: &str, prepared: &js_sys::Uint8Array, wire: &js_sys::Uint8Array, txid32: &str, view_key: &js_sys::Uint8Array, spend_key: &js_sys::Uint8Array) -> std::result::Result<String, JsValue> {
    (|| { let view=js_key(view_key)?; let spend=js_key(spend_key)?; let bytes=js_bytes(prepared, MAX_PREP)?; let wire=js_bytes(wire,MAX_WIRE)?;
        let (c,p,body)=validate_prepared_for(Coin::Xmr,context_json,&bytes,&view,&spend)?;
        verify_signed(&c,&p,&body,&wire,txid32)?; summary(&c,&p,&bytes,Some((&wire,txid32))) })().map_err(js_error_xmr)
}

/// Recover the stock maker's transfer proof from its retained ordinary spend.
/// Verify the complete signed transaction before releasing its per-payment key.
fn xmr_transfer_proof(context: &str, prepared: &[u8], wire: &[u8], txid: &str,
    view: &[u8; 32], spend: &[u8; 32]) -> Result<Zeroizing<[u8; 32]>> {
    let (checked, recipe, body) = validate_prepared_for(Coin::Xmr, context, prepared, view, spend)?;
    verify_signed(&checked, &recipe, &body, wire, txid)?;
    let outgoing = Zeroizing::new(recipe.body[1..33].try_into().map_err(|_| Refusal("missing outgoing key"))?);
    let inputs = checked.inputs.iter().map(|input| (input.key(), input.commitment().commit())).collect();
    let key = crate::signing::derive_tx_key(&outgoing, inputs);
    let mut reader = wire;
    let tx = Transaction::<NotPruned>::read(&mut reader).map_err(|_| Refusal("invalid signed payment"))?;
    crate::signing::verified_tx_key_bytes(&key, &tx.prefix().extra)
        .ok_or(Refusal("transfer proof differs from signed payment"))
}

#[wasm_bindgen]
pub fn recover_wallet_xmr_transfer_proof(context_json: &str, prepared: &js_sys::Uint8Array,
    wire: &js_sys::Uint8Array, txid32: &str, view_key: &js_sys::Uint8Array,
    spend_key: &js_sys::Uint8Array) -> std::result::Result<js_sys::Uint8Array, JsValue> {
    (|| {
        let key = xmr_transfer_proof(context_json, &js_bytes(prepared, MAX_PREP)?,
            &js_bytes(wire, MAX_WIRE)?, txid32, &*js_key(view_key)?, &*js_key(spend_key)?)?;
        Ok(js_sys::Uint8Array::from(key.as_slice()))
    })().map_err(js_error_xmr)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn random_scalar() -> Zeroizing<[u8; 32]> {
        let mut bytes = Zeroizing::new([0; 64]);
        rand_core::OsRng
            .try_fill_bytes(&mut *bytes)
            .expect("synthetic entropy");
        Zeroizing::new(curve25519_dalek::Scalar::from_bytes_mod_order_wide(&bytes).to_bytes())
    }
    fn wow(
        spend: curve25519_dalek::EdwardsPoint,
        view: curve25519_dalek::EdwardsPoint,
        sub: bool,
    ) -> String {
        let mut bytes = if sub {
            vec![0xb0, 0x5f]
        } else {
            vec![0xb2, 0x20]
        };
        bytes.extend_from_slice(&spend.compress().to_bytes());
        bytes.extend_from_slice(&view.compress().to_bytes());
        monero_base58::encode_check(bytes)
    }
    fn fixture(sub: bool) -> (String, Zeroizing<[u8; 32]>, Zeroizing<[u8; 32]>) {
        let view = random_scalar();
        let spend = random_scalar();
        let a = curve25519_dalek::Scalar::from_canonical_bytes(*view).unwrap();
        let b = curve25519_dalek::Scalar::from_canonical_bytes(*spend).unwrap();
        let tx_secret = random_scalar();
        let tx_scalar = curve25519_dalek::Scalar::from_canonical_bytes(*tx_secret).unwrap();
        let tx_key = (G * tx_scalar).compress().to_bytes();
        let subaddress = Subaddress {
            major: if sub { 2 } else { 0 },
            minor: if sub { 3 } else { 0 },
        };
        let offset = crate::output::derive_key_offset(
            &view,
            &tx_key,
            0,
            Some((subaddress.major, subaddress.minor)),
        )
        .expect("owned offset");
        let off: curve25519_dalek::Scalar = offset.into();
        let key = (G * (b + off)).compress().to_bytes();
        let commitment =
            crate::output::derive_commitment_mask(&view, &tx_key, 0).expect("owned mask");
        let commitment = Commitment::new(commitment, 1_000_000_000_000)
            .commit()
            .compress()
            .to_bytes();
        let image = Point::from(Point::biased_hash(key).into() * (b + off))
            .compress()
            .to_bytes();
        let mut ring = Vec::new();
        for i in 0..22u64 {
            let (k, c) = if i == 7 {
                (key, commitment)
            } else {
                let scalar = random_scalar();
                let s = curve25519_dalek::Scalar::from_canonical_bytes(*scalar).unwrap();
                (
                    (G * s).compress().to_bytes(),
                    Commitment::new(Scalar::from(s), 3_000_000)
                        .commit()
                        .compress()
                        .to_bytes(),
                )
            };
            ring.push(Member {
                global_index: i.to_string(),
                key32: hex::encode(k),
                commitment32: hex::encode(c),
            });
        }
        let receiver = random_scalar();
        let rv = curve25519_dalek::Scalar::from_canonical_bytes(*receiver).unwrap();
        let receiver2 = random_scalar();
        let rs = curve25519_dalek::Scalar::from_canonical_bytes(*receiver2).unwrap();
        let m: curve25519_dalek::Scalar = if sub {
            crate::output::subaddress_secret(&view, subaddress.major, subaddress.minor).into()
        } else {
            curve25519_dalek::Scalar::ZERO
        };
        let d = G * (b + m);
        let change = wow(d, if sub { d * a } else { G * a }, sub);
        let p = Plan {
            schema: 1,
            asset: "wow".into(),
            network: "mainnet".into(),
            algorithm32: hex::encode(sha(ALGORITHM)),
            wallet_public_spend32: hex::encode((G * b).compress().to_bytes()),
            wallet_public_view32: hex::encode((G * a).compress().to_bytes()),
            inputs: vec![Selected {
                public_key32: hex::encode(key),
                transaction_public_key32: hex::encode(tx_key),
                output_index: 0,
                global_index: "7".into(),
                amount: "1000000000000".into(),
                commitment32: hex::encode(commitment),
                subaddress: subaddress.clone(),
                key_image32: hex::encode(image),
                source: None,
                ring,
            }],
            recipient: Recipient {
                address: wow(G * rs, G * rv, false),
                amount: "500000000000".into(),
            },
            change: OwnedChange {
                address: change,
                subaddress,
            },
            fee_rate: "1".into(),
            fee_mask: "1".into(),
            max_fee: "1000000000".into(),
            unlock_time: "0".into(),
            memo: None,
        };
        let c = Context {
            schema: 1,
            algorithm32: hex::encode(sha(ALGORITHM)),
            namespace32: hex::encode(sha(b"synthetic namespace")),
            genesis32: hex::encode(sha(b"synthetic genesis")),
            operation32: hex::encode(sha(b"synthetic operation")),
            plan_digest32: hex::encode(domain_hash(
                b"Smirk/wallet/WOW/mainnet/spend-plan/v1\0",
                &canonical(&p).unwrap(),
            )),
            wallet_public_identity32: hex::encode(domain_hash(
                b"Smirk/wallet/WOW/mainnet/public-identity/v1\0",
                &[(G * b).compress().to_bytes(), (G * a).compress().to_bytes()].concat(),
            )),
            plan: p,
        };
        (
            String::from_utf8(canonical(&c).unwrap()).unwrap(),
            view,
            spend,
        )
    }
    #[test]
    fn xmr_exact_owner_prepare_sign_validate_and_cross_asset_refusals() {
      for subaddress in [false, true] {
        let (wow_context, view, spend) = fixture(subaddress);
        let mut c: Context = serde_json::from_str(&wow_context).unwrap();
        c.plan.asset = "xmr".into();
        c.plan.algorithm32 = hex::encode(sha(XMR_ALGORITHM));
        c.algorithm32 = c.plan.algorithm32.clone();
        c.plan.inputs[0].ring.truncate(16);
        for (address, prefix) in [(&mut c.plan.recipient.address, 18), (&mut c.plan.change.address, if subaddress { 42 } else { 18 })] {
            let mut raw = monero_base58::decode_check(address).unwrap();
            raw.drain(..2); raw.insert(0, prefix); *address = monero_base58::encode_check(raw);
        }
        c.plan_digest32 = hex::encode(domain_hash(b"Smirk/wallet/XMR/mainnet/spend-plan/v1\0", &canonical(&c.plan).unwrap()));
        let public = [hex32(&c.plan.wallet_public_spend32).unwrap(), hex32(&c.plan.wallet_public_view32).unwrap()].concat();
        c.wallet_public_identity32 = hex::encode(domain_hash(b"Smirk/wallet/XMR/mainnet/public-identity/v1\0", &public));
        let context = String::from_utf8(canonical(&c).unwrap()).unwrap();
        assert!(checked(&context, &view, &spend).is_err());
        assert!(checked_for(Coin::Xmr, &wow_context, &view, &spend).is_err());
        let prep = prepare_using_for(Coin::Xmr, &context, &view, &spend, &mut rand_core::OsRng).unwrap();
        let bytes = prep.encode().unwrap();
        assert!(bytes.starts_with(XMR_MAGIC));
        assert!(validate_prepared(&context, &bytes, &view, &spend).is_err());
        let (_, wire, _) = sign_exact_for(Coin::Xmr, &context, &bytes, &view, &spend).unwrap();
        let (checked, prep, body) = validate_prepared_for(Coin::Xmr, &context, &bytes, &view, &spend).unwrap();
        let mut reader = wire.as_slice();
        let tx = Transaction::<NotPruned>::read(&mut reader).unwrap();
        assert!(reader.is_empty());
        let proof = xmr_transfer_proof(&context, &bytes, &wire, &hex::encode(tx.hash()), &view, &spend);
        assert!(proof.is_ok());
        assert!(xmr_transfer_proof(&context, &bytes, &wire, &hex::encode([1; 32]), &view, &spend).is_err());
        verify_signed(&checked, &prep, &body, &wire, &hex::encode(tx.hash())).unwrap();
        assert!(verify_signed(&checked, &prep, &body, &wire, &hex::encode([1; 32])).is_err());
        let mut changed = wire.clone(); let last = changed.len() - 1; changed[last] ^= 1;
        assert!(verify_signed(&checked, &prep, &body, &changed, &hex::encode(tx.hash())).is_err());
        let (_, replay, _) = sign_exact_for(Coin::Xmr, &context, &bytes, &view, &spend).unwrap();
        assert_eq!(wire, replay);
      }
    }
    #[test]
    fn ordinary_exact_quote_and_fee_limit_precede_signatures() {
        use std::sync::atomic::Ordering;
        for coin in ["xmr", "wow"] {
            let (context, view, spend) = fixture(false);
            let context: Context = serde_json::from_str(&context).unwrap();
            let selected = &context.plan.inputs[0];
            let address = |value: &str| {
                if coin == "wow" {return value.to_string();}
                let mut bytes = monero_base58::decode_check(value).unwrap();
                bytes.drain(..2);bytes.insert(0,18);monero_base58::encode_check(bytes)
            };
            let decoys: Vec<_> = selected.ring.iter().filter(|member| member.global_index != selected.global_index)
                .take(if coin == "wow" {21} else {15}).map(|member| serde_json::json!({
                    "global_index":member.global_index.parse::<u64>().unwrap(),"public_key":member.key32,"rct":member.commitment32})).collect();
            let mut request = serde_json::json!({"inputs":[{"output":{"amount":selected.amount,"public_key":selected.public_key32,
                "tx_pub_key":selected.transaction_public_key32,"index":0,"global_index":selected.global_index.parse::<u64>().unwrap(),"height":1,"rct":selected.commitment32},"decoys":decoys}],
                "destinations":[{"address":address(&context.plan.recipient.address),"amount":context.plan.recipient.amount}],
                "change_address":address(&context.plan.change.address),"fee_per_byte":1,"fee_mask":1,"view_key":hex::encode(*view),"spend_key":hex::encode(*spend),"coin":coin,"network":"mainnet"});
            let before = crate::signing::SIGNATURE_ATTEMPTS.load(Ordering::SeqCst);
            let quote:serde_json::Value=serde_json::from_str(&crate::signing::quote_transaction(&request.to_string())).unwrap();
            assert_eq!(quote["success"],true);assert_eq!(crate::signing::SIGNATURE_ATTEMPTS.load(Ordering::SeqCst),before);
            assert_eq!(quote["data"]["input_atomic"],selected.amount);assert_eq!(quote["data"]["recipient_atomic"],context.plan.recipient.amount);
            let fee=quote["data"]["fee_atomic"].as_str().unwrap().parse::<u64>().unwrap();assert!(fee>0);
            let missing:serde_json::Value=serde_json::from_str(&crate::signing::sign_transaction(&request.to_string())).unwrap();assert_eq!(missing["success"],false);
            request["max_fee"]=serde_json::json!((fee-1).to_string());
            let denied:serde_json::Value=serde_json::from_str(&crate::signing::sign_transaction(&request.to_string())).unwrap();assert_eq!(denied["success"],false);assert!(denied["error"].as_str().unwrap().contains("approved maximum"));
            assert_eq!(crate::signing::SIGNATURE_ATTEMPTS.load(Ordering::SeqCst),before);
            request["max_fee"]=serde_json::json!(fee.to_string());
            let signed:serde_json::Value=serde_json::from_str(&crate::signing::sign_transaction(&request.to_string())).unwrap();assert_eq!(signed["success"],true);assert_eq!(signed["data"]["fee"].as_u64(),Some(fee));
            assert_eq!(crate::signing::SIGNATURE_ATTEMPTS.load(Ordering::SeqCst),before+1);
            for (rate,mask) in [(u64::MAX,1),(1,u64::MAX),(0,1),(1,0)] {
                request["fee_per_byte"]=serde_json::json!(rate);request["fee_mask"]=serde_json::json!(mask);
                let denied:serde_json::Value=serde_json::from_str(&crate::signing::quote_transaction(&request.to_string())).unwrap();assert_eq!(denied["success"],false);
                assert_eq!(crate::signing::SIGNATURE_ATTEMPTS.load(Ordering::SeqCst),before+1);
            }
        }
    }
    #[test]
    fn wow_exact_replay_and_nonproducing_validation() {
        for sub in [false, true] {
            let (context, view, spend) = fixture(sub);
            let p = prepare(&context, &view, &spend).expect("synthetic preparation");
            let bytes = p.encode().expect("private encoding");
            let (summary1, wire1, receipt) =
                sign_exact(&context, &bytes, &view, &spend).expect("exact first sign");
            for _ in 0..2 {
                let (c, p, body) = validate_prepared(&context, &bytes, &view, &spend)
                    .expect("readonly preparation");
                let value: serde_json::Value = serde_json::from_str(&summary1).unwrap();
                verify_signed(&c, &p, &body, &wire1, value["txid32"].as_str().unwrap())
                    .expect("readonly signed");
            }
            let (summary2, wire2, receipt2) =
                sign_exact(&context, &bytes, &view, &spend).expect("fresh decode exact replay");
            assert!(wire1 == wire2 && summary1 == summary2 && *receipt == *receipt2);
            let value: serde_json::Value = serde_json::from_str(&summary1).unwrap();
            assert!(
                value.get("signingStream32").is_none() && value.get("outgoingViewKey").is_none()
            );
            let (c, p, body) = validate_prepared(&context, &bytes, &view, &spend).unwrap();
            let id = value["txid32"].as_str().unwrap();
            let mut parsed = Transaction::<NotPruned>::read(&mut wire1.as_slice()).unwrap();
            if let Transaction::V2 {
                proofs: Some(ref mut proofs),
                ..
            } = parsed
            {
                if let RctPrunable::Clsag { ref mut clsags, .. } = proofs.prunable {
                    let scalar: curve25519_dalek::Scalar = clsags[0].s[0].into();
                    clsags[0].s[0] = Scalar::from(scalar + curve25519_dalek::Scalar::ONE);
                }
            }
            let altered = parsed.serialize();
            let altered_id = hex::encode(parsed.hash());
            assert!(verify_signed(&c, &p, &body, &altered, &altered_id).is_err());
            let mut bad = wire1.clone();
            let last = bad.len() - 1;
            bad[last] ^= 1;
            assert!(verify_signed(&c, &p, &body, &bad, id).is_err());
            assert!(
                verify_signed(&c, &p, &body, &wire1, &hex::encode(sha(b"wrong txid"))).is_err()
            );
        }
    }
    #[test]
    fn wow_context_and_private_recipe_mutations_refuse() {
        let (context, view, spend) = fixture(false);
        let p = prepare(&context, &view, &spend).unwrap();
        let bytes = p.encode().unwrap();
        for name in [
            "namespace32",
            "genesis32",
            "operation32",
            "algorithm32",
            "planDigest32",
            "walletPublicIdentity32",
        ] {
            let mut value: serde_json::Value = serde_json::from_str(&context).unwrap();
            value[name] = hex::encode(sha(name.as_bytes())).into();
            assert!(validate_prepared(&value.to_string(), &bytes, &view, &spend).is_err());
        }
        for offset in [
            MAGIC.len(),
            MAGIC.len() + 1,
            MAGIC.len() + 193,
            bytes.len() - 1,
        ] {
            let mut bad = Zeroizing::new(bytes.to_vec());
            bad[offset] ^= 1;
            assert!(validate_prepared(&context, &bad, &view, &spend).is_err());
        }
        let mut changed_proof =
            Prepared::decode(&bytes, &checked(&context, &view, &spend).unwrap()).unwrap();
        let last = changed_proof.unsigned.len() - 1;
        changed_proof.unsigned[last] ^= 1;
        changed_proof.context = complete(
            &checked(&context, &view, &spend).unwrap().pre,
            &changed_proof.body,
            &changed_proof.unsigned,
        );
        assert!(
            validate_prepared(&context, &changed_proof.encode().unwrap(), &view, &spend).is_err()
        );
        let mut bad = Zeroizing::new(bytes.to_vec());
        bad.push(0);
        assert!(validate_prepared(&context, &bad, &view, &spend).is_err());
        assert!(checked(&context, &[0; 32], &spend).is_err());
        for field in ["memo", "source"] {
            let mut v: serde_json::Value = serde_json::from_str(&context).unwrap();
            if field == "memo" {
                v["plan"].as_object_mut().unwrap().remove(field);
            } else {
                v["plan"]["inputs"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove(field);
            }
            assert!(checked(&v.to_string(), &view, &spend).is_err());
        }
    }
    #[test]
    fn wow_bounds_and_point_normalization_refuse_invalid_inputs() {
        assert!(Reader(&[0x80, 0]).var().is_err());
        assert!(Reader(&[0xff; 10]).var().is_err());
        assert!(point(CompressedPoint::IDENTITY.to_bytes()).is_err());
        assert!(point([0xff; 32]).is_err());
        let (context, view, spend) = fixture(false);
        let c = checked(&context, &view, &spend).unwrap();
        let p = prepare(&context, &view, &spend).unwrap();
        let body = read_body(&p, &c).unwrap();
        let (unsigned, _) = parse_unsigned(&p, &c, &body).unwrap();
        let mut wrong = unsigned.clone();
        if let Transaction::V2 {
            proofs: Some(ref mut base),
            ..
        } = wrong
        {
            base.base.commitments[0] = CompressedPoint::IDENTITY;
        }
        assert!(normalized(Coin::Wow, &wrong).is_err());
        let once = normalized(Coin::Wow, &unsigned).unwrap();
        assert!(!Eventuality::from(body.clone()).matches(&unsigned));
        assert!(Eventuality::from(body.clone()).matches(&once));
        assert!(!Eventuality::from(body).matches(&normalized(Coin::Wow, &once).unwrap()));
    }
    struct DeniedEntropy {
        called: bool,
    }
    impl rand_core::CryptoRng for DeniedEntropy {}
    impl RngCore for DeniedEntropy {
        fn next_u32(&mut self) -> u32 {
            panic!("unexpected entropy word")
        }
        fn next_u64(&mut self) -> u64 {
            panic!("unexpected entropy word")
        }
        fn fill_bytes(&mut self, _: &mut [u8]) {
            panic!("unchecked entropy call")
        }
        fn try_fill_bytes(&mut self, _: &mut [u8]) -> std::result::Result<(), rand_core::Error> {
            self.called = true;
            Err(rand_core::Error::from(
                std::num::NonZeroU32::new(rand_core::Error::CUSTOM_START).unwrap(),
            ))
        }
    }
    fn recanonical(mut c: Context) -> String {
        c.plan_digest32 = hex::encode(domain_hash(
            b"Smirk/wallet/WOW/mainnet/spend-plan/v1\0",
            &canonical(&c.plan).unwrap(),
        ));
        String::from_utf8(canonical(&c).unwrap()).unwrap()
    }
    #[test]
    fn wow_integrated_recipient_stays_outside_fixed_spend_policy() {
        let (context, view, spend) = fixture(false);
        let mut c: Context = serde_json::from_str(&context).unwrap();
        let mut raw = monero_base58::decode_check(&c.plan.recipient.address).unwrap();
        raw.extend_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
        for (prefix, cause) in [
            ([0x9A, 0x35], "integrated or featured address refused"),
            ([0xB4, 0x20], "WOW address invalid"),
        ] {
            raw[..2].copy_from_slice(&prefix);
            c.plan.recipient.address = monero_base58::encode_check(raw.clone());
            let mut rng = DeniedEntropy { called: false };
            let result = prepare_using(&recanonical(c.clone()), &view, &spend, &mut rng);
            assert_eq!(result.err().expect("integrated spend must refuse").0, cause);
            assert!(!rng.called);
        }
    }
    #[test]
    fn wow_invalid_plans_refuse_before_checked_entropy_and_failure_has_no_recipe() {
        let (context, view, spend) = fixture(false);
        let c: Context = serde_json::from_str(&context).unwrap();
        let mut variants = Vec::new();
        let mut bad = c.clone();
        bad.plan.inputs[0].ring.swap(0, 1);
        variants.push(bad);
        let mut bad = c.clone();
        bad.plan.inputs.push(bad.plan.inputs[0].clone());
        variants.push(bad);
        let mut bad = c.clone();
        bad.plan.inputs[0].amount = "01".into();
        variants.push(bad);
        let mut bad = c.clone();
        bad.plan.inputs[0].subaddress.minor = 1;
        variants.push(bad);
        let mut bad = c.clone();
        bad.plan.change.address = bad.plan.recipient.address.clone();
        variants.push(bad);
        let mut bad = c.clone();
        bad.plan.fee_rate = u64::MAX.to_string();
        variants.push(bad);
        let mut bad = c.clone();
        bad.plan.inputs[0].ring[7].commitment32 = bad.plan.inputs[0].ring[6].commitment32.clone();
        variants.push(bad);
        let mut bad = c.clone();
        bad.plan.inputs[0].key_image32 = hex::encode(CompressedPoint::IDENTITY.to_bytes());
        variants.push(bad);
        let mut bad = c.clone();
        bad.plan.inputs[0].transaction_public_key32 = hex::encode([0xff; 32]);
        variants.push(bad);
        for bad in variants {
            let mut rng = DeniedEntropy { called: false };
            assert!(prepare_using(&recanonical(bad), &view, &spend, &mut rng).is_err());
            assert!(!rng.called);
        }
        let mut rng = DeniedEntropy { called: false };
        assert!(prepare_using(&context, &view, &spend, &mut rng).is_err());
        assert!(rng.called);
    }
    #[test]
    fn wow_shared_public_canonical_vectors() {
        let v: serde_json::Value = serde_json::from_str(include_str!(
            "../tests/fixtures/wow-spend-canonical-v1.json"
        ))
        .unwrap();
        let c = &v["contextInput"];
        assert!(
            canonical(&c["plan"]).unwrap() == v["canonicalPlanUtf8"].as_str().unwrap().as_bytes()
        );
        assert!(canonical(c).unwrap() == v["canonicalContextUtf8"].as_str().unwrap().as_bytes());
        assert!(hex::encode(sha(ALGORITHM)) == v["algorithm32"].as_str().unwrap());
        assert!(
            hex::encode(domain_hash(
                b"Smirk/wallet/WOW/mainnet/spend-plan/v1\0",
                &canonical(&c["plan"]).unwrap()
            )) == v["planDigest32"].as_str().unwrap()
        );
        let raw = hex::decode(v["publicDummyHex"].as_str().unwrap()).unwrap();
        assert!(
            hex::encode(domain_hash(
                b"Smirk/wallet/WOW/mainnet/preparation-digest/v1\0",
                &raw
            )) == v["publicDummyPreparationDigest32"].as_str().unwrap()
        );
        for (bytes, digest) in [
            ("unsignedDummyHex", "unsignedDigest32"),
            ("wireDummyHex", "wireDigest32"),
        ] {
            assert!(
                hex::encode(sha(&hex::decode(v[bytes].as_str().unwrap()).unwrap()))
                    == v[digest].as_str().unwrap()
            );
        }
    }
    #[test]
    fn wow_private_writers_refuse_growth_and_roundtrip_exact_sizes() {
        let mut storage = Zeroizing::new(vec![0u8; 3]);
        let pointer = storage.as_ptr();
        let mut writer = BoundedWriter(storage.as_mut_slice());
        std_shims::io::Write::write_all(&mut writer, &[1, 2]).unwrap();
        let remaining_pointer = writer.0.as_ptr();
        std_shims::io::Write::flush(&mut writer).unwrap();
        assert!(writer.0.len() == 1 && writer.0.as_ptr() == remaining_pointer);
        assert!(std_shims::io::Write::write_all(&mut writer, &[3, 4]).is_err());
        std_shims::io::Write::write_all(&mut writer, &[3]).unwrap();
        let remaining = writer.0.len();
        std_shims::io::Write::flush(&mut writer).unwrap();
        assert!(writer.0.len() == remaining && writer.0.is_empty());
        assert!(storage.as_ptr() == pointer && storage.capacity() == storage.len());
        assert!(storage.as_slice() == [1, 2, 3]);
        let (context, view, spend) = fixture(false);
        let c = checked(&context, &view, &spend).unwrap();
        for input in &c.inputs {
            let bytes = write_input(input).unwrap();
            assert!(bytes.len() == input_length(input).unwrap() && bytes.capacity() == bytes.len());
            let mut reader = bytes.as_slice();
            let restored = OutputWithDecoys::read(&mut reader).unwrap();
            assert!(reader.is_empty() && restored == *input);
        }
        let p = prepare(&context, &view, &spend).unwrap();
        let encoded = p.encode().unwrap();
        assert!(encoded.capacity() == encoded.len());
        let body = read_body(&p, &c).unwrap();
        let bytes = write_body(&body, body_length(&c).unwrap()).unwrap();
        assert!(bytes.as_slice() == p.body.as_slice() && bytes.capacity() == bytes.len());
    }
}
