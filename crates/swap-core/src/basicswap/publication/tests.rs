use super::*;
use crate::basicswap::{receive, Admission, OfferBook, Revoke, WorkProgress};
use k256::{elliptic_curve::rand_core::OsRng, SecretKey};

fn terms() -> Offer {
    Offer {
        protocol_version: 7,
        coin_from: 9,
        coin_to: 3,
        amount_from: 10_000_000_000,
        amount_to: 100_000_000,
        min_bid_amount: 10_000_000_000,
        time_valid: 600,
        lock_type: 2,
        lock_value: 7200,
        swap_type: 5,
        message_nets: "nostr".into(),
    }
}
fn ready(mut draft: MessageDraft) -> MessageDraft {
    while draft.advance_work(4096).unwrap() != WorkProgress::Ready {}
    draft
}

#[test]
fn publication_preserves_fees_and_revocation_binds_the_maker() {
    let maker = SecretKey::random(&mut OsRng);
    let route = SecretKey::random(&mut OsRng);
    let discovery = SecretKey::random(&mut OsRng);
    let recipient = discovery.public_key();
    let context = MessageContext {
        sender: &maker,
        event_signer: &route,
        recipient: &recipient,
        address_prefix: 118,
        sent: 1000,
        ttl_seconds: 3600,
    };
    let terms = terms();
    let publication = OfferPublication {
        terms: &terms,
        fee_rate_from: 1000,
        fee_rate_to: 2000,
    };
    let prepared = ready(prepare_offer(&publication, &context, &mut OsRng).unwrap())
        .finish(&route, 1000, &mut OsRng)
        .unwrap();
    assert_eq!(prepared.valid_until(), 1600);
    assert_eq!(prepared.expires(), 4600);
    let received = receive(prepared.as_bytes(), &discovery, 1000).unwrap();
    assert_eq!(received.message().integer(15).unwrap(), 1000);
    assert_eq!(received.message().integer(16).unwrap(), 2000);
    assert_eq!(received.message().integer(17).unwrap(), 0);
    assert_eq!(received.message().integer(18).unwrap(), 0);
    assert_eq!(received.message().integer(20).unwrap(), 0);
    let offer = Advertisement::from_received(&received, 1000).unwrap();
    assert_eq!(offer.terms(), &terms);
    assert_eq!(offer.id(), prepared.id());
    let wrong = MessageContext {
        sender: &route,
        ..context
    };
    assert!(prepare_revoke(&offer, &wrong, &mut OsRng).is_err());
    let expired = MessageContext {
        sent: 1600,
        ..context
    };
    assert!(prepare_revoke(&offer, &expired, &mut OsRng).is_err());
    let prepared = ready(prepare_revoke(&offer, &context, &mut OsRng).unwrap())
        .finish(&route, 1000, &mut OsRng)
        .unwrap();
    assert_eq!(prepared.valid_until(), offer.expires());
    let received = receive(prepared.as_bytes(), &discovery, 1000).unwrap();
    let revoke = Revoke::from_received(&received, 1000).unwrap();
    assert_eq!(revoke.offer_id, *offer.id());
    assert_eq!(revoke.sender, public(&maker));
    let mut book = OfferBook::new(2).unwrap();
    assert_eq!(book.admit(offer.clone(), 1000).unwrap(), Admission::Added);
    book.revoke(&revoke, 1000).unwrap();
    assert_eq!(book.admit(offer, 1000).unwrap(), Admission::Revoked);
}

#[test]
fn publication_refuses_unsupported_terms_before_work() {
    let maker = SecretKey::random(&mut OsRng);
    let route = SecretKey::random(&mut OsRng);
    let recipient = SecretKey::random(&mut OsRng).public_key();
    let context = MessageContext {
        sender: &maker,
        event_signer: &route,
        recipient: &recipient,
        address_prefix: 118,
        sent: 1000,
        ttl_seconds: 3600,
    };
    let terms = terms();
    for change in 0..11 {
        let mut terms = terms.clone();
        match change {
            0 => terms.coin_to = 6,
            1 => terms.coin_to = 99,
            2 => terms.protocol_version = 8,
            3 => terms.swap_type = 1,
            4 => terms.min_bid_amount -= 1,
            5 => terms.amount_to = 0,
            6 => terms.message_nets = "smsg".into(),
            7 => terms.lock_type = 1,
            8 => terms.lock_value = 7199,
            9 => terms.lock_value = 345601,
            _ => terms.time_valid = 599,
        }
        let publication = OfferPublication {
            terms: &terms,
            fee_rate_from: 1000,
            fee_rate_to: 1000,
        };
        assert!(prepare_offer(&publication, &context, &mut OsRng).is_err());
    }
    for (fee_rate_from, fee_rate_to) in [(0, 1000), (1000, 0)] {
        let publication = OfferPublication {
            terms: &terms,
            fee_rate_from,
            fee_rate_to,
        };
        assert!(prepare_offer(&publication, &context, &mut OsRng).is_err());
    }
    let publication = OfferPublication {
        terms: &terms,
        fee_rate_from: 1000,
        fee_rate_to: 1000,
    };
    let short = MessageContext {
        ttl_seconds: 600,
        ..context
    };
    assert!(prepare_offer(&publication, &short, &mut OsRng).is_err());
    let overflow = MessageContext {
        sent: u64::MAX - 500,
        ..context
    };
    assert!(prepare_offer(&publication, &overflow, &mut OsRng).is_err());
}

#[test]
fn work_cannot_extend_offer_or_revocation_validity() {
    let maker = SecretKey::random(&mut OsRng);
    let route = SecretKey::random(&mut OsRng);
    let recipient = SecretKey::random(&mut OsRng).public_key();
    let context = MessageContext {
        sender: &maker,
        event_signer: &route,
        recipient: &recipient,
        address_prefix: 118,
        sent: 1000,
        ttl_seconds: 3600,
    };
    let terms = terms();
    let publication = OfferPublication {
        terms: &terms,
        fee_rate_from: 1000,
        fee_rate_to: 1000,
    };
    let draft = ready(prepare_offer(&publication, &context, &mut OsRng).unwrap());
    assert!(draft.finish(&route, 1600, &mut OsRng).is_err());
    let mut id = [0; 28];
    id[..8].copy_from_slice(&context.sent.to_be_bytes());
    let offer = Advertisement {
        id,
        sender: public(&maker),
        expires: 1600,
        terms,
    };
    let draft = ready(prepare_revoke(&offer, &context, &mut OsRng).unwrap());
    assert!(draft.finish(&route, 1600, &mut OsRng).is_err());
}
