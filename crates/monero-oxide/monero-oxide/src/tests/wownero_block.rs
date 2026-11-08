use crate::{
  block::{Block, BlockHeader, WowneroBlock},
  transaction::{Input, Timelock, Transaction, TransactionPrefix},
};

fn block(version: u8) -> Block {
  Block::new(
    BlockHeader {
      hardfork_version: version,
      hardfork_signal: version,
      timestamp: 1,
      previous: [0; 32],
      nonce: 0,
    },
    Transaction::V2 {
      prefix: TransactionPrefix {
        additional_timelock: Timelock::None,
        inputs: vec![Input::Gen(1)],
        outputs: vec![],
        extra: vec![],
      },
      proofs: None,
    },
    vec![],
  )
  .unwrap()
}

#[test]
fn signed_header_is_explicit_and_does_not_change_monero() {
  for version in [17, 18, 20] {
    let monero = block(version);
    let raw = monero.serialize();
    let decoded = Block::read(&mut raw.as_slice()).unwrap();
    assert_eq!(decoded, monero);
    assert_eq!(decoded.hash(), monero.hash());
    let signature = (version >= 18).then_some(([7; 64], 0x1234));
    assert!(WowneroBlock::new(
      monero.clone(),
      if signature.is_some() { None } else { Some(([0; 64], 0)) }
    )
    .is_none());
    let wow = WowneroBlock::new(monero.clone(), signature).unwrap();
    let bytes = wow.serialize().unwrap();
    let parsed = WowneroBlock::read(&mut bytes.as_slice()).unwrap();
    assert_eq!(parsed, wow);
    assert_eq!(parsed.hash().unwrap(), wow.hash().unwrap());
    if version < 18 {
      assert_eq!(bytes, raw);
      assert_eq!(wow.hash().unwrap(), monero.hash());
    } else {
      let header_length = monero.header.serialize().len();
      assert_eq!(&bytes[header_length..header_length + 64], &[7; 64]);
      assert_eq!(&bytes[header_length + 64..header_length + 66], &[0x34, 0x12]);
      assert_ne!(wow.hash().unwrap(), monero.hash());
    }
    let mut invalid = wow;
    invalid.block.header.hardfork_version = if version < 18 { 18 } else { 17 };
    assert!(invalid.serialize().is_err());
    assert!(invalid.hash().is_err());
  }
}
