//! Fixed stock kind-10 release payload. No key-share or generic message API.
use super::{Error, Result};
use zeroize::Zeroizing;

pub(super) struct LockReleaseMessage {
    pub(super) bid: [u8; 28],
    pub(super) adaptor: Zeroizing<Vec<u8>>,
}
impl LockReleaseMessage {
    pub(super) fn encode(&self) -> Result<Zeroizing<Vec<u8>>> {
        if self.bid == [0; 28] || self.adaptor.len() != 196 {
            return Err(Error("MSG5 fixed field bounds"));
        }
        let mut bytes = Zeroizing::new(Vec::with_capacity(230));
        bytes.extend_from_slice(&[10, 10, 28]);
        bytes.extend_from_slice(&self.bid);
        bytes.extend_from_slice(&[18, 196, 1]);
        bytes.extend_from_slice(&self.adaptor);
        Ok(bytes)
    }
    #[cfg(any(test, feature = "browser-funded-leader-fixtures"))]
    pub(super) fn decode(bytes: &[u8]) -> Result<Self> {
        if bytes.len() != 230 || bytes[..3] != [10, 10, 28] || bytes[31..34] != [18, 196, 1] {
            return Err(Error("MSG5 canonical fixed encoding"));
        }
        let value = Self {
            bid: bytes[3..31]
                .try_into()
                .map_err(|_| Error("MSG5 Bid length"))?,
            adaptor: Zeroizing::new(bytes[34..].to_vec()),
        };
        if value.encode()?.as_slice() != bytes {
            return Err(Error("MSG5 canonical encoding"));
        }
        Ok(value)
    }
}
