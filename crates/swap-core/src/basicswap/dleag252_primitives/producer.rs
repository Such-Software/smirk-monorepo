//! Private DLEAG arithmetic with synthetic fixtures and a separately gated
//! custody-only StartedProof adapter. No generic secret import or transport API.
//! Fixed source schedules are not a whole-library compiled constant-time proof.
//! Owned buffers are zeroized; local scalar/point/encoded copies, SHA/HMAC
//! state, spills and host-readable WASM memory are not comprehensively erased.
use super::super::verification::verify_dleag;
use super::*;
use hmac::{Hmac, Mac};
use k256::elliptic_curve::{bigint::U256, scalar::IsHigh};
use sha2::Sha512;
use zeroize::Zeroize;

const HEAP_LIMIT: usize = 256 * 1024;
struct SyntheticShare {
    bytes: Zeroizing<[u8; 32]>,
    secp: Zeroizing<Scalar>,
    ed: Zeroizing<EdScalar>,
}
struct SyntheticIntent {
    share: SyntheticShare,
    seed: Zeroizing<[u8; 32]>,
    context: [u8; 32],
    #[cfg(test)]
    fault: Option<Fault>,
}
struct ComputedProof {
    bytes: Zeroizing<Vec<u8>>,
    _share: SyntheticShare,
    metrics: Metrics,
}
#[derive(Default, Clone, Copy)]
struct Metrics {
    mapping_pairs: usize,
    expansions: usize,
    workspace_bytes: usize,
}
struct Workspace {
    proof: Zeroizing<Vec<u8>>,
    r: Zeroizing<Vec<Scalar>>,
    s: Zeroizing<Vec<EdScalar>>,
    cg: Zeroizing<Vec<ProjectivePoint>>,
    cb: Zeroizing<Vec<EdwardsPoint>>,
    metrics: Metrics,
}
fn allocated<T: Clone + Zeroize>(length: usize, value: T) -> Result<Zeroizing<Vec<T>>> {
    let mut v = Vec::new();
    v.try_reserve_exact(length)
        .map_err(|_| Error("synthetic workspace allocation failed"))?;
    v.resize(length, value);
    Ok(Zeroizing::new(v))
}
impl Workspace {
    fn new() -> Result<Self> {
        // Every heap reservation precedes fixture share/seed derivation.
        let mut w = Self {
            proof: allocated(PROOF_LEN, 0)?,
            r: allocated(RINGS, Scalar::ZERO)?,
            s: allocated(RINGS, EdScalar::ZERO)?,
            cg: allocated(RINGS, ProjectivePoint::IDENTITY)?,
            cb: allocated(RINGS, EdwardsPoint::default())?,
            metrics: Metrics::default(),
        };
        w.metrics.workspace_bytes = w.proof.capacity()
            + w.r.capacity() * std::mem::size_of::<Scalar>()
            + w.s.capacity() * std::mem::size_of::<EdScalar>()
            + w.cg.capacity() * std::mem::size_of::<ProjectivePoint>()
            + w.cb.capacity() * std::mem::size_of::<EdwardsPoint>();
        if w.metrics.workspace_bytes > HEAP_LIMIT {
            return Err(Error("synthetic workspace exceeds bound"));
        }
        Ok(w)
    }
}
fn expanded(
    input: &SyntheticIntent,
    label: u8,
    index: usize,
    metrics: &mut Metrics,
) -> Zeroizing<[u8; 64]> {
    let mut h = Hmac::<Sha512>::new_from_slice(input.seed.as_ref()).expect("fixed HMAC key size");
    h.update(b"Smirk/DLEAG252/expand/v1\0");
    h.update(&input.context);
    h.update(&[label]);
    h.update(
        &u32::try_from(index)
            .expect("fixed public index")
            .to_be_bytes(),
    );
    metrics.expansions += 1;
    Zeroizing::new(h.finalize().into_bytes().into())
}
#[cfg(test)]
#[derive(Clone, Copy, PartialEq)]
enum Fault {
    QLane(u8),
    ELane(u8),
    Map(usize),
    LastBlind,
    Commitment,
    FirstEndpoint,
    SecondEndpoint,
    SignatureR,
    SignatureS,
    RealQResponse,
    RealEResponse,
}
struct Attempt {
    workspace: Workspace,
    input: SyntheticIntent,
    valid: Choice,
}
fn q_lane(
    input: &SyntheticIntent,
    label: u8,
    index: usize,
    metrics: &mut Metrics,
) -> Zeroizing<Scalar> {
    let value = q_wide(&expanded(input, label, index, metrics));
    #[cfg(test)]
    if index == 0 && input.fault == Some(Fault::QLane(label)) {
        return Zeroizing::new(Scalar::ZERO);
    }
    value
}
fn e_lane(
    input: &SyntheticIntent,
    label: u8,
    index: usize,
    metrics: &mut Metrics,
) -> Zeroizing<EdScalar> {
    let value = ed_wide(&expanded(input, label, index, metrics));
    #[cfg(test)]
    if index == 0 && input.fault == Some(Fault::ELane(label)) {
        return Zeroizing::new(if matches!(label, 2 | 4 | 10) {
            EdScalar::ZERO
        } else {
            EdScalar::from(65535u64)
        });
    }
    value
}
fn mapped(
    _input: &SyntheticIntent,
    digest: &[u8; 32],
    metrics: &mut Metrics,
) -> (MappedQ, MappedE) {
    metrics.mapping_pairs += 1;
    let pair = map_pair(digest);
    #[cfg(test)]
    {
        let (mut q, mut e) = pair;
        if _input.fault == Some(Fault::Map(metrics.mapping_pairs - 1)) {
            q.found = Choice::from(0);
            e.found = Choice::from(0);
        }
        (q, e)
    }
    #[cfg(not(test))]
    pair
}
fn bit(input: &SyntheticIntent, i: usize) -> Choice {
    Choice::from((input.share.bytes[31 - i / 8] >> (i % 8)) & 1)
}
fn selected(a: Choice, b: Choice, choice: Choice) -> Choice {
    (a & !choice) | (b & choice)
}
fn signature_bytes(
    input: &SyntheticIntent,
    g: &Generators,
    proof: &mut [u8],
    metrics: &mut Metrics,
) -> Choice {
    let message: [u8; 32] = Sha256::digest(b"dleag message").into();
    let m = <Scalar as Reduce<U256>>::reduce_bytes(&message.into());
    let k = q_lane(input, 9, 0, metrics);
    let t = e_lane(input, 10, 0, metrics);
    let (rpoint, point_valid) = secp_encode(&(g.g * *k));
    let r = Zeroizing::new(<Scalar as Reduce<U256>>::reduce_bytes(
        &(*<&[u8; 32]>::try_from(&rpoint[1..]).expect("fixed coordinate")).into(),
    ));
    #[cfg(test)]
    let r = if input.fault == Some(Fault::SignatureR) {
        Zeroizing::new(Scalar::ZERO)
    } else {
        r
    };
    let inverse = k.invert();
    let safe_inverse = Zeroizing::new(inverse.unwrap_or(Scalar::ONE));
    let s = Zeroizing::new(*safe_inverse * (m + *r * *input.share.secp));
    #[cfg(test)]
    let s = if input.fault == Some(Fault::SignatureS) {
        Zeroizing::new(Scalar::ZERO)
    } else {
        s
    };
    let low_s = Zeroizing::new(Scalar::conditional_select(&s, &-*s, s.is_high()));
    proof[65..97].copy_from_slice(&q_be(&r));
    proof[97..129].copy_from_slice(&q_be(&low_s));
    let er = Zeroizing::new(g.b * *t);
    let er_bytes = ed_encode(&er);
    let mut h = Sha512::new();
    h.update(er_bytes);
    h.update(&proof[Q]);
    h.update(message);
    let digest = Zeroizing::new(<[u8; 64]>::from(h.finalize()));
    // The custom Edwards signature hash is LE512, unlike BE512 PRF lanes.
    let challenge = Zeroizing::new(EdScalar::from_bytes_mod_order_wide(&digest));
    let response = Zeroizing::new(*t + *challenge * *input.share.ed);
    proof[129..161].copy_from_slice(&er_bytes);
    proof[161..193].copy_from_slice(&ed_signature_le(&response));
    point_valid & inverse.is_some() & !r.is_zero() & !s.is_zero() & !t.ct_eq(&EdScalar::ZERO)
}
fn compute(mut w: Workspace, input: SyntheticIntent, g: &Generators) -> Attempt {
    let (p, p_valid) = secp_encode(&(g.g * *input.share.secp));
    let q_point = Zeroizing::new(g.b * *input.share.ed);
    let q = ed_encode(&q_point);
    w.proof[P].copy_from_slice(&p);
    w.proof[Q].copy_from_slice(&q);
    let mut valid =
        share_range(&input.share.bytes) & p_valid & !q_point.ct_eq(&EdwardsPoint::default());
    valid &= signature_bytes(&input, g, &mut w.proof, &mut w.metrics);
    let mut qr = Zeroizing::new(Scalar::ZERO);
    let mut es = Zeroizing::new(EdScalar::ZERO);
    let mut qweight = Zeroizing::new(Scalar::ONE);
    let mut eweight = Zeroizing::new(EdScalar::ONE);
    for i in 0..RINGS - 1 {
        w.r[i] = *q_lane(&input, 1, i, &mut w.metrics);
        w.s[i] = *e_lane(&input, 2, i, &mut w.metrics);
        *qr += *qweight * w.r[i];
        *es += *eweight * w.s[i];
        *qweight = *qweight + *qweight;
        *eweight = *eweight + *eweight;
    }
    // These powers/inverses depend only on the fixed public252-bit schedule.
    w.r[RINGS - 1] = -*qr * qweight.invert().unwrap_or(Scalar::ONE);
    w.s[RINGS - 1] = -*es * eweight.invert();
    #[cfg(test)]
    if input.fault == Some(Fault::LastBlind) {
        w.r[RINGS - 1] = Scalar::ZERO;
        w.s[RINGS - 1] = EdScalar::ZERO;
    }
    let mut transcript_hash = Sha256::new();
    transcript_hash.update(p);
    transcript_hash.update(q);
    *qr = Scalar::ZERO;
    *es = EdScalar::ZERO;
    *qweight = Scalar::ONE;
    *eweight = EdScalar::ONE;
    for i in 0..RINGS {
        let xi = bit(&input, i);
        valid &= !w.r[i].is_zero() & !w.s[i].ct_eq(&EdScalar::ZERO);
        w.cg[i] = g.hg * w.r[i]
            + ProjectivePoint::conditional_select(&ProjectivePoint::IDENTITY, &g.g, xi);
        w.cb[i] =
            g.hb * w.s[i] + EdwardsPoint::conditional_select(&EdwardsPoint::default(), &g.b, xi);
        #[cfg(test)]
        if i == 0 && input.fault == Some(Fault::Commitment) {
            w.cg[i] = ProjectivePoint::IDENTITY;
            w.cb[i] = EdwardsPoint::default();
        }
        let (cg, cg_valid) = secp_encode(&w.cg[i]);
        let cb = ed_encode(&w.cb[i]);
        valid &= cg_valid & !w.cb[i].ct_eq(&EdwardsPoint::default());
        transcript_hash.update(cg);
        transcript_hash.update(cb);
        w.proof[CG.start + i * 33..CG.start + (i + 1) * 33].copy_from_slice(&cg);
        w.proof[CB.start + i * 32..CB.start + (i + 1) * 32].copy_from_slice(&cb);
        *qr += *qweight * w.r[i];
        *es += *eweight * w.s[i];
        *qweight = *qweight + *qweight;
        *eweight = *eweight + *eweight;
    }
    valid &= qr.is_zero() & es.ct_eq(&EdScalar::ZERO);
    let transcript: [u8; 32] = transcript_hash.finalize().into();
    let mut hash_j = Sha256::new();
    let mut hash_k = Sha256::new();
    for i in 0..RINGS {
        let xi = bit(&input, i);
        let j = q_lane(&input, 3, i, &mut w.metrics);
        let k = e_lane(&input, 4, i, &mut w.metrics);
        let a1 = q_lane(&input, 7, i, &mut w.metrics);
        let b1 = e_lane(&input, 8, i, &mut w.metrics);
        valid &= !j.is_zero() & !k.ct_eq(&EdScalar::ZERO);
        let (uj, uj_valid) = secp_encode(&(g.hg * *j));
        let uk = ed_encode(&(g.hb * *k));
        let digest = ring_hash(
            &transcript,
            &uj,
            &uk,
            u32::try_from(i).expect("fixed ring"),
            1,
        )
        .expect("fixed shape");
        let (e1, f1) = mapped(&input, &digest, &mut w.metrics);
        let v0 = g.hg * *a1 - (w.cg[i] - g.g) * *e1.value;
        #[cfg(test)]
        let v0 = if i == 0 && input.fault == Some(Fault::FirstEndpoint) {
            ProjectivePoint::IDENTITY
        } else {
            v0
        };
        let (v0j, v0_valid) = secp_encode(&v0);
        let v0k = ed_encode(&(g.hb * *b1 - (w.cb[i] - g.b) * *f1.value));
        let mut bj = Zeroizing::new([0; 33]);
        let mut bk = Zeroizing::new([0; 32]);
        for n in 0..33 {
            bj[n] = u8::conditional_select(&v0j[n], &uj[n], xi);
        }
        for n in 0..32 {
            bk[n] = u8::conditional_select(&v0k[n], &uk[n], xi);
        }
        valid &= selected(v0_valid & e1.found & f1.found, uj_valid, xi);
        hash_j.update(bj.as_slice());
        hash_k.update(bk.as_slice());
    }
    let jhash: [u8; 32] = hash_j.finalize().into();
    let khash: [u8; 32] = hash_k.finalize().into();
    w.proof[J_HASH].copy_from_slice(&jhash);
    w.proof[K_HASH].copy_from_slice(&khash);
    for i in 0..RINGS {
        let xi = bit(&input, i);
        let j = q_lane(&input, 3, i, &mut w.metrics);
        let k = e_lane(&input, 4, i, &mut w.metrics);
        let a0 = q_lane(&input, 5, i, &mut w.metrics);
        let b0 = e_lane(&input, 6, i, &mut w.metrics);
        let a1 = q_lane(&input, 7, i, &mut w.metrics);
        let b1 = e_lane(&input, 8, i, &mut w.metrics);
        let digest = ring_hash(
            &transcript,
            &jhash,
            &khash,
            u32::try_from(i).expect("fixed ring"),
            0,
        )
        .expect("fixed shape");
        let (e0, f0) = mapped(&input, &digest, &mut w.metrics);
        valid &= e0.found & f0.found;
        let v1 = g.hg * *a0 - w.cg[i] * *e0.value;
        #[cfg(test)]
        let v1 = if i == 0 && input.fault == Some(Fault::SecondEndpoint) {
            ProjectivePoint::IDENTITY
        } else {
            v1
        };
        let (v1j, v1_valid) = secp_encode(&v1);
        let v1k = ed_encode(&(g.hb * *b0 - w.cb[i] * *f0.value));
        let digest = ring_hash(
            &transcript,
            &v1j,
            &v1k,
            u32::try_from(i).expect("fixed ring"),
            1,
        )
        .expect("fixed shape");
        let (e1, f1) = mapped(&input, &digest, &mut w.metrics);
        valid &= selected(Choice::from(1), v1_valid & e1.found & f1.found, xi);
        let qa0 = Zeroizing::new(Scalar::conditional_select(
            &(*j + *e0.value * w.r[i]),
            &a0,
            xi,
        ));
        let qa1 = Zeroizing::new(Scalar::conditional_select(
            &a1,
            &(*j + *e1.value * w.r[i]),
            xi,
        ));
        let eb0 = Zeroizing::new(EdScalar::conditional_select(
            &(*k + *f0.value * w.s[i]),
            &b0,
            xi,
        ));
        let eb1 = Zeroizing::new(EdScalar::conditional_select(
            &b1,
            &(*k + *f1.value * w.s[i]),
            xi,
        ));
        #[cfg(test)]
        let (qa0, qa1, eb0, eb1) = {
            let qfault = Choice::from(u8::from(
                i == 0 && input.fault == Some(Fault::RealQResponse),
            ));
            let efault = Choice::from(u8::from(
                i == 0 && input.fault == Some(Fault::RealEResponse),
            ));
            (
                Zeroizing::new(Scalar::conditional_select(
                    &qa0,
                    &Scalar::ZERO,
                    qfault & !xi,
                )),
                Zeroizing::new(Scalar::conditional_select(&qa1, &Scalar::ZERO, qfault & xi)),
                Zeroizing::new(EdScalar::conditional_select(
                    &eb0,
                    &EdScalar::from(65535u64),
                    efault & !xi,
                )),
                Zeroizing::new(EdScalar::conditional_select(
                    &eb1,
                    &EdScalar::from(65535u64),
                    efault & xi,
                )),
            )
        };
        let a0bytes = Zeroizing::new(q_be(&qa0));
        let a1bytes = Zeroizing::new(q_be(&qa1));
        let b0bytes = Zeroizing::new(ed_be(&eb0));
        let b1bytes = Zeroizing::new(ed_be(&eb1));
        valid &= q_response(&a0bytes).found
            & q_response(&a1bytes).found
            & ed_response(&b0bytes).found
            & ed_response(&b1bytes).found;
        for (range, bytes) in [
            (A0, a0bytes.as_ref()),
            (A1, a1bytes.as_ref()),
            (B0, b0bytes.as_ref()),
            (B1, b1bytes.as_ref()),
        ] {
            w.proof[range.start + i * 32..range.start + (i + 1) * 32].copy_from_slice(bytes);
        }
    }
    Attempt {
        workspace: w,
        input,
        valid,
    }
}
fn produce(w: Workspace, input: SyntheticIntent, g: &Generators) -> Result<ComputedProof> {
    let Attempt {
        mut workspace,
        input,
        valid,
    } = compute(w, input, g);
    // Single selected-invariant declassification, after the complete schedule.
    if !bool::from(valid) {
        return Err(Error("synthetic DLEAG selected invariant refused"));
    }
    // Complete public-proof boundary only. No witness reaches C.
    verify_dleag(&workspace.proof, &workspace.proof[P], &workspace.proof[Q])?;
    Ok(ComputedProof {
        bytes: std::mem::take(&mut workspace.proof),
        _share: input.share,
        metrics: workspace.metrics,
    })
}

#[cfg(any(test, feature = "basicswap-dleag-proof-fixtures"))]
mod fixture;
#[cfg(feature = "basicswap-dleag-proof-fixtures")]
pub(crate) fn fixture_proof(
    entropy: &[u8; 32],
    scenario: u8,
    context: u8,
) -> Result<(Vec<u8>, usize, usize, usize)> {
    let w = Workspace::new()?;
    let g = generators()?;
    let input = fixture::input(entropy, scenario, context)?;
    let mut proof = produce(w, input, &g)?;
    let bytes = std::mem::take(&mut *proof.bytes);
    Ok((
        bytes,
        proof.metrics.workspace_bytes,
        proof.metrics.mapping_pairs,
        proof.metrics.expansions,
    ))
}
#[cfg(test)]
mod tests;

/// Private retained workspace. Construction accepts no secret inputs.
#[cfg(any(
    feature = "basicswap-native-follower",
    feature = "basicswap-native-leader"
))]
pub(in crate::basicswap) struct PreparedDleagWorkspace {
    workspace: Workspace,
    generators: Generators,
}
#[cfg(any(
    feature = "basicswap-native-follower",
    feature = "basicswap-native-leader"
))]
impl PreparedDleagWorkspace {
    pub(in crate::basicswap) fn new() -> Result<Self> {
        #[cfg(test)]
        {
            WORKSPACE_ATTEMPTS.with(|n| n.set(n.get() + 1));
            if FAIL_WORKSPACE.with(|f| f.replace(false)) {
                return Err(Error("custody workspace allocation failed"));
            }
        }
        Ok(Self {
            workspace: Workspace::new()?,
            generators: generators()?,
        })
    }
    #[cfg(feature = "basicswap-native-follower")]
    pub(in crate::basicswap) fn produce(
        self,
        input: super::super::protocol_vault_async::state_v2::StartedProof,
    ) -> Result<Zeroizing<Vec<u8>>> {
        let (bytes, seed, context) = input.into_parts();
        let secp = q_response(&bytes);
        let ed = ed_candidate(&bytes);
        if !bool::from(share_range(&bytes) & secp.found & ed.found) {
            return Err(Error("custody share range refused"));
        }
        let input = SyntheticIntent {
            share: SyntheticShare {
                bytes,
                secp: secp.value,
                ed: ed.value,
            },
            seed,
            context,
            #[cfg(test)]
            fault: None,
        };
        // Only the complete validated public proof crosses the public verifier boundary.
        let mut proof = produce(self.workspace, input, &self.generators)?;
        Ok(std::mem::take(&mut proof.bytes))
    }
    #[cfg(feature = "basicswap-native-leader")]
    pub(in crate::basicswap) fn produce_leader(
        self,
        input: super::super::protocol_vault_async::state_leader::StartedLeaderProof,
    ) -> Result<Zeroizing<Vec<u8>>> {
        let (bytes, seed, context) = input.into_parts();
        let secp = q_response(&bytes);
        let ed = ed_candidate(&bytes);
        if !bool::from(share_range(&bytes) & secp.found & ed.found) {
            return Err(Error("custody share range refused"));
        }
        let input = SyntheticIntent {
            share: SyntheticShare {
                bytes,
                secp: secp.value,
                ed: ed.value,
            },
            seed,
            context,
            #[cfg(test)]
            fault: None,
        };
        // Only the complete validated public proof crosses the public verifier boundary.
        let mut proof = produce(self.workspace, input, &self.generators)?;
        Ok(std::mem::take(&mut proof.bytes))
    }
}

#[cfg(all(
    test,
    any(
        feature = "basicswap-native-follower",
        feature = "basicswap-native-leader"
    )
))]
thread_local! {static WORKSPACE_ATTEMPTS:std::cell::Cell<usize>=const {std::cell::Cell::new(0)};static FAIL_WORKSPACE:std::cell::Cell<bool>=const {std::cell::Cell::new(false)};}
#[cfg(all(
    test,
    any(
        feature = "basicswap-native-follower",
        feature = "basicswap-native-leader"
    )
))]
pub(in crate::basicswap) fn workspace_attempts() -> usize {
    WORKSPACE_ATTEMPTS.with(std::cell::Cell::get)
}
#[cfg(all(
    test,
    any(
        feature = "basicswap-native-follower",
        feature = "basicswap-native-leader"
    )
))]
pub(in crate::basicswap) fn fail_next_workspace() {
    FAIL_WORKSPACE.with(|f| f.set(true));
}
