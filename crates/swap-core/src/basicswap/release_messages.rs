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
    #[cfg(any(test, feature = "browser-funded-leader-fixtures", feature = "basicswap-owned-follower"))]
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn follower_release_codec_is_exact_stock_kind10(){
        let message=LockReleaseMessage{bid:[3;28],adaptor:Zeroizing::new(vec![7;196])};let encoded=message.encode().unwrap();
        let decoded=LockReleaseMessage::decode(&encoded).unwrap();assert_eq!(decoded.bid,message.bid);assert_eq!(*decoded.adaptor,*message.adaptor);
        for variant in 0..6{let mut changed=encoded.to_vec();match variant{0=>changed[0]=9,1=>changed[2]=27,2=>changed[32]=195,3=>changed.push(0),4=>{changed.remove(34);},_=>{changed.splice(2..3,[156,0]);}}assert!(LockReleaseMessage::decode(&changed).is_err());}
    }
}
