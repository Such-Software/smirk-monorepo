#[cfg(feature = "basicswap-proof-verification")]
#[path = "verification/build.rs"]
mod verification;

fn main() {
    #[cfg(feature = "basicswap-proof-verification")]
    verification::build();
}
