//! Cryptographic constructions of the swap: plain ECDSA, ECDSA adaptor
//! signatures and the cross-curve discrete log equality proof (XMR sections 4
//! and 5).
//!
//! The primitives are `ecdsa_fun` 0.10.0 and `sigma_fun` 0.7.0 (XMR-7); this
//! module only wraps them with the byte encodings, the fixed generators and
//! the validity checks the specification requires. It reimplements none of
//! their arithmetic.

pub mod adaptor;
pub mod dleq;
pub mod ecdsa;
