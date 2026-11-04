//! Synthetic constructors only. Named witnesses are publicly known test values.
//! Entropy is expanded internally, never imported as a wallet share/proof seed.
use super::*;
fn derived(entropy: &[u8; 32], label: u8) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk DLEAG synthetic fixture/v1\0");
    h.update(entropy);
    h.update([label]);
    h.finalize().into()
}
struct SyntheticContext {
    session: [u8; 32],
    offer: [u8; 32],
    operation: [u8; 32],
    phase: u8,
    parent_present: u8,
    parent: [u8; 28],
    signing: [u8; 33],
}
impl SyntheticContext {
    fn digest(&self, p: &[u8; 33], q: &[u8; 32]) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/dleag252/intent/v1\0");
        h.update(self.session);
        h.update(self.offer);
        h.update([self.phase, self.parent_present]);
        h.update(self.parent);
        h.update(self.operation);
        h.update(self.signing);
        h.update(p);
        h.update(q);
        h.finalize().into()
    }
}
fn context(entropy: &[u8; 32], kind: u8) -> Result<SyntheticContext> {
    let (role, direction, phase, present) = match kind {
        0 => (2, 1, 1, 0),
        1 => (2, 2, 2, 1),
        2 => (1, 1, 3, 1),
        3 => (1, 2, 3, 1),
        _ => return Err(Error("synthetic context selector invalid")),
    };
    // Deliberately synthetic association, never an AuthenticatedOffer/session token.
    // Distinct routes and both roles/directions enter this synthetic session digest.
    let mut s = Sha256::new();
    s.update(b"Smirk synthetic session/v2\0");
    s.update([role, direction]);
    s.update(derived(entropy, 10));
    s.update(derived(entropy, 11));
    let mut parent = [0; 28];
    if present == 1 {
        parent.copy_from_slice(&derived(entropy, 12)[..28]);
    }
    Ok(SyntheticContext {
        session: s.finalize().into(),
        offer: derived(entropy, 13),
        operation: derived(entropy, 14),
        phase,
        parent_present: present,
        parent,
        signing: hex_array(G)?,
    })
}
pub(super) fn input(entropy: &[u8; 32], scenario: u8, kind: u8) -> Result<SyntheticIntent> {
    let ctx = context(entropy, kind)?;
    let mut first = Zeroizing::new(derived(entropy, 1));
    let mut second = Zeroizing::new(derived(entropy, 2));
    first[0] &= 0x0f;
    second[0] &= 0x0f;
    let first_ok = share_range(&first);
    let second_ok = share_range(&second);
    let mut bytes = Zeroizing::new([0; 32]);
    for i in 0..32 {
        bytes[i] = u8::conditional_select(&second[i], &first[i], first_ok);
    }
    if !bool::from(first_ok | second_ok) {
        return Err(Error("synthetic entropy candidates refused"));
    }
    // These branches choose public named vectors, never a hidden witness bit.
    match scenario {
        0 => {}
        1 => {
            bytes.fill(0);
            bytes[29] = 1;
        }
        2 => {
            bytes.fill(255);
            bytes[0] = 0x0f;
        }
        3 => {
            bytes.fill(0x55);
            bytes[0] = 0x05;
        }
        4 => {
            bytes.fill(0xaa);
            bytes[0] = 0x0a;
        }
        _ => return Err(Error("synthetic witness selector invalid")),
    }
    let secp = q_response(&bytes);
    let ed = ed_candidate(&bytes);
    if !bool::from(share_range(&bytes) & secp.found & ed.found) {
        return Err(Error("synthetic witness range refused"));
    }
    let g = generators()?;
    let p = secp_encode(&(g.g * *secp.value)).0;
    let q = ed_encode(&(g.b * *ed.value));
    Ok(SyntheticIntent {
        share: SyntheticShare {
            bytes,
            secp: secp.value,
            ed: ed.value,
        },
        seed: Zeroizing::new(derived(entropy, 3)),
        context: ctx.digest(&p, &q),
        #[cfg(test)]
        fault: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dleag_synthetic_context_fields_are_bound_without_authentication_claim() {
        let p = hex_array(G).unwrap();
        let q = hex_array(B).unwrap();
        let base = context(&[42; 32], 2).unwrap().digest(&p, &q);
        for field in 0..7 {
            let mut c = context(&[42; 32], 2).unwrap();
            match field {
                0 => c.session[0] ^= 1,
                1 => c.offer[0] ^= 1,
                2 => c.operation[0] ^= 1,
                3 => c.phase ^= 1,
                4 => c.parent_present ^= 1,
                5 => c.parent[0] ^= 1,
                _ => c.signing[0] ^= 1,
            }
            assert!(base != c.digest(&p, &q));
        }
        let c = context(&[42; 32], 2).unwrap();
        let mut changed = p;
        changed[1] ^= 1;
        assert!(base != c.digest(&changed, &q));
        let mut changed = q;
        changed[1] ^= 1;
        assert!(base != c.digest(&p, &changed));
        assert!(context(&[42; 32], 4).is_err());
    }
}

#[cfg(test)]
#[test]
fn dleag_synthetic_context_has_exact_fixed_width_encoding() {
    let p = hex_array(G).unwrap();
    let q = hex_array(B).unwrap();
    for kind in 0..4 {
        let ctx = context(&[42; 32], kind).unwrap();
        let encoded = [
            b"Smirk/BasicSwap/v7/ltc-wow-mainnet/dleag252/intent/v1\0".as_slice(),
            &ctx.session,
            &ctx.offer,
            &[ctx.phase],
            &[ctx.parent_present],
            &ctx.parent,
            &ctx.operation,
            &ctx.signing,
            &p,
            &q,
        ]
        .concat();
        assert!(ctx.digest(&p, &q).as_slice() == &Sha256::digest(encoded)[..]);
        assert!(ctx.parent_present == 1 || ctx.parent == [0; 28]);
    }
}
