use monero_ed25519::Point;

mod hex;

#[test]
fn biased_hash() {
  let reader = include_str!("./tests.txt");

  for line in reader.lines() {
    let mut words = line.split_whitespace();

    let command = words.next().unwrap();
    match command {
      "check_key" => {}
      "hash_to_ec" => {
        let preimage = hex::decode(words.next().unwrap());
        let actual = Point::biased_hash(preimage);
        let expected = hex::decode(words.next().unwrap());
        assert_eq!(actual.compress().to_bytes(), expected);
      }
      _ => unreachable!("unknown command"),
    }
  }
}

#[test]
fn edge_preimages_preserve_legacy_mapping_and_canonical_encoding() {
  // Retained outputs from the unchanged mapping with crypto-bigint 0.5.5.
  for (input, expected) in [
    (
      "0000000000000000000000000000000000000000000000000000000000000000",
      "2d2c4d74df05ba930eaab01825af274eaabcd217bf99dfd54fdf2efe574033f3",
    ),
    (
      "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      "d5f621577bc45b56cef6f458dc44736ad34918a1be22268b54ad21c8075ed83a",
    ),
    (
      "0000000000000000000000000000000000000000000000000000000000000080",
      "aa268aec3bce91209b51dc8ff81902aa465b8d619da8a5f4e6ebac4b8fdaf8da",
    ),
    (
      "8000000000000000000000000000000000000000000000000000000000000000",
      "d63528432aad839ec2ef796651865994b29bd5e9507051cc9c452620a07a2ef1",
    ),
    (
      "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
      "65086be3f38f51f44da7242e88928370239675df7bc573f9519b803c283ded3a",
    ),
    (
      "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
      "c9bccbab124834cd61146b969b72b493695902f824d93d34734b2c38c97451f0",
    ),
  ] {
    let point = Point::biased_hash(hex::decode(input));
    let compressed = point.compress();
    assert_eq!(compressed.to_bytes(), hex::decode(expected));
    assert_eq!(compressed.decompress(), Some(point));
  }
}
