use super::*;
use serde_json::json;

fn value() -> serde_json::Value {
    json!({"operation":"accept","case_id":"1".repeat(64),"review_id":"9".repeat(64),"offer_id":"5".repeat(56),"bid_id":"6".repeat(56)})
}

#[test]
fn acceptance_frame_is_bounded_exact_and_never_echoes_untrusted_content() {
    let mut good = serde_json::to_vec(&value()).unwrap();
    good.push(b'\n');
    assert!(Decision::parse(&good).is_ok());
    assert!(Decision::parse(&good[..good.len() - 1]).is_err());
    assert!(Decision::parse(&[]).is_err());
    for input in [
        b"invalid PUBLIC_PRIVATE_CANARY\n".to_vec(),
        vec![b'x'; INPUT_LIMIT + 1],
        b"{}\n{}\n".to_vec(),
    ] {
        let error = Decision::parse(&input).err().unwrap();
        assert!(!error.contains("PUBLIC_PRIVATE_CANARY"));
    }
    for change in 0..5 {
        let mut candidate = value();
        match change {
            0 => candidate["operation"] = json!("publish"),
            1 => candidate["credential"] = json!("PUBLIC_PRIVATE_CANARY"),
            2 => {
                candidate.as_object_mut().unwrap().remove("bid_id");
            }
            3 => candidate["bid_id"] = json!(7),
            _ => candidate["case_id"] = json!(null),
        }
        let mut bytes = serde_json::to_vec(&candidate).unwrap();
        bytes.push(b'\n');
        assert!(Decision::parse(&bytes).is_err());
    }
    let duplicate = String::from_utf8(good.clone())
        .unwrap()
        .replace("{", "{\"operation\":\"accept\", ");
    assert!(Decision::parse(duplicate.as_bytes()).is_err());
}

#[test]
fn input_channel_delivers_one_decision_then_refuses_and_never_blocks_when_empty() {
    let (sender, receiver) = mpsc::sync_channel(1);
    let input = StdinDecision { receiver };
    assert!(input.poll().unwrap().is_none());
    let mut data = serde_json::to_vec(&value()).unwrap();
    data.push(b'\n');
    sender.send(Decision::parse(&data)).unwrap();
    drop(sender);
    assert!(input.poll().unwrap().is_some());
    assert!(input.poll().is_err());
}

#[test]
fn actual_reader_handles_fragments_boundary_truncation_eof_and_io_cause() {
    use std::io::{BufReader, Cursor};
    let mut data = serde_json::to_vec(&value()).unwrap();
    data.push(b'\n');
    assert!(read_decision(BufReader::with_capacity(1, Cursor::new(&data))).is_ok());
    assert!(read_decision(Cursor::new(&data[..data.len() - 1])).is_err());
    assert!(read_decision(Cursor::new([])).is_err());
    let mut boundary = data[..data.len() - 1].to_vec();
    boundary.resize(INPUT_LIMIT - 1, b' ');
    boundary.push(b'\n');
    assert!(read_decision(Cursor::new(&boundary)).is_ok());
    boundary.insert(boundary.len() - 1, b' ');
    let mut stream = Cursor::new(boundary);
    assert!(read_decision(&mut stream).is_err());
    assert!(stream.position() <= (INPUT_LIMIT + 1) as u64);
    struct Broken;
    impl std::io::Read for Broken {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "PUBLIC_PRIVATE_CANARY",
            ))
        }
    }
    let error = read_decision(BufReader::new(Broken)).err().unwrap();
    assert!(error.contains(&format!("{:?}", std::io::ErrorKind::PermissionDenied)));
    assert!(!error.contains("PUBLIC_PRIVATE_CANARY"));
}
