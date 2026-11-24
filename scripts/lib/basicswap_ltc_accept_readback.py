"""Authenticated readback for one already-dispatched, directly linked LTC/WOW bid."""
import os
from pathlib import Path
import sqlite3
import stat
import time
from urllib.parse import quote


def observe(m, channel, owner, journal, review, deadline, request, sender, history):
    """Resolve a lost accept response from the same live stock owner, using only GET and SQLite reads."""
    need = m.need
    case, action = review['case'], review['action']
    offer_id, bid_id = action['offer_id'], action['bid_id']
    need(channel.phase == 'spent' and channel.observe_bid and journal.uncertain
         and review['schema'] == 5 and case['peer'] == 'peer-a' and case['protocol'] == 8
         and case['stock_side'] == 'Maker' and case.get('pairId', 'ltc-wow') == 'ltc-wow'
         and case['direction'] == 'WowForLtc' and action['operation'] == 'accept',
         'private_p8_accept_readback_scope')
    record = acceptance_wire_record(m, owner, journal, review, deadline, request, sender, history, channel.review_digest)
    channel.check()
    journal.write('accept.readback.json', record)
    journal.uncertain = False
    return {'operation': 'accept', 'offer_id': offer_id, 'bid_id': bid_id,
            'bid_sender_address': sender, 'settlement_verified': False,
            'accept_readback_sha256': m.sha(m.canonical(record))}


def acceptance_wire_record(m, owner, journal, review, deadline, request, sender, history, review_sha):
    """Build a proof from the pinned stock DB node and the authenticated direct bid."""
    need = m.need
    case, action = review['case'], review['action']
    offer_id, bid_id = action['offer_id'], action['bid_id']
    endpoint = '/json/bids/' + bid_id
    intent = journal.read('accept.intent.json')
    need(intent['review_sha256'] == review_sha and intent['path'] == endpoint
         and intent['body'] == {'accept': True} and not journal.exists('accept.receipt.json'),
         'private_p8_accept_readback_intent')
    current = request('GET', endpoint)
    now = deadline.check()
    need(current.get('addr_from') == sender, 'private_p8_accept_readback_sender')
    m.bid_check(current, bid_id, offer_id, case, now, False)

    db = Path(owner.profile) / 'db.sqlite'
    m.no_links(db)
    node = db.lstat()
    expected = (history['device'], history['inode'])
    need((node.st_dev, node.st_ino) == expected and stat.S_ISREG(node.st_mode)
         and node.st_uid == os.getuid() and stat.S_IMODE(node.st_mode) == 0o600
         and node.st_nlink == 1 and 0 < node.st_size <= 512 * 1024 * 1024,
         'private_p8_accept_readback_database')
    for suffix in ('-journal', '-wal', '-shm'):
        need(not os.path.lexists(Path(str(db) + suffix)), 'private_p8_accept_readback_database_busy')
    bid = bytes.fromhex(bid_id)
    through = time.monotonic() + 2
    owner.check()
    connection = sqlite3.connect('file:' + quote(str(db), safe='/') + '?mode=ro', uri=True, timeout=.2)
    try:
        connection.execute('PRAGMA query_only=ON')
        connection.set_progress_handler(lambda: int(time.monotonic() > through), 1000)
        connection.execute('BEGIN')
        bid_row = connection.execute(
            'SELECT offer_id,state,was_received,was_sent,protocol_version,created_at,expire_at,bid_addr '
            'FROM bids WHERE bid_id=? LIMIT 2', (bid,)
        ).fetchall()
        need(len(bid_row) == 1 and bid_row[0][:3] == (bytes.fromhex(offer_id), 30, 1)
             and bid_row[0][3] in (0, None)
             and bid_row[0][4:] == (8, current['created_at'], current['expired_at'], sender),
             'private_p8_accept_readback_bid')
        # BasicSwap 0.19.2 writes the ADS_BID_ACCEPT_FL parent and four split
        # links after sending them to this bid's direct Nostr route.
        messages = connection.execute(
            'SELECT msg_sequence,msg_id,created_at FROM message_links '
            'WHERE linked_type=2 AND linked_id=? AND msg_type=13 AND active_ind=1 ORDER BY msg_sequence LIMIT 6', (bid,)
        ).fetchall()
        need([row[0] for row in messages] == [0, 1, 2, 3, 4]
             and len({row[1] for row in messages}) == 5
             and all(type(row[1]) is bytes and len(row[1]) in (28, 32)
                     and current['created_at'] <= row[2] <= now for row in messages),
             'private_p8_accept_readback_messages')
        routes = connection.execute(
            'SELECT network_id FROM direct_message_routes WHERE active_ind=1 AND network_id=3 '
            'AND smsg_addr_local=? AND smsg_addr_remote=? LIMIT 2', (case['local_messaging_address'], sender)
        ).fetchall()
        need(routes == [(3,)], 'private_p8_accept_readback_route')
    finally:
        connection.close()
    owner.check()
    current_node = db.lstat()
    need((current_node.st_dev, current_node.st_ino) == expected, 'private_p8_accept_readback_database')
    record = {'schema': 1, 'kind': 'owned-stock-accept-readback', 'case32': case['case_id'],
              'reviewSha256': review_sha, 'intentSha256': m.sha(m.canonical(intent)),
              'offerId28': offer_id, 'bidId28': bid_id, 'bidState': 30, 'observedAt': now,
              'wireIdsSha256': m.sha(m.canonical([row[1].hex() for row in messages])),
              'acknowledgementRetained': False, 'settlementVerified': False}
    return record


C09_TERMINAL_LOCK = ('000000006b04d9aedcf6964757d0073bcdb1e662e2bd642202997662', '9ba982d3238aab51f1b8c09e6c9c5cf6369550685cfa742235a71b24c33ad9bf')


def validate_terminal_snapshot(m, need, snapshot):
    refund_keys = ('refundedOfferId28', 'refundedBidId28')
    has_refund = any(key in snapshot for key in refund_keys)
    held_keys = ('retainedUnsignedBidId28', 'retainedUnsignedLockRowSha256')
    has_held = any(key in snapshot for key in held_keys)
    m.exact(snapshot, ('offerCount', 'bidCount', 'transactionCount', 'sha256')
            + (refund_keys if has_refund else ()) + (held_keys if has_held else ()))
    need(not has_held or has_refund and tuple(snapshot[key] for key in held_keys) == C09_TERMINAL_LOCK,
         'private_p8_terminal_retained_unsigned_identity')
    need(not has_refund or all(isinstance(snapshot[key], str) and m.ID.fullmatch(snapshot[key])
                               for key in refund_keys), 'private_p8_terminal_refund_identity')
    need(all(type(snapshot[key]) is int and 0 <= snapshot[key] <= 16
             for key in ('offerCount', 'bidCount', 'transactionCount'))
         and snapshot['offerCount'] > 0 and snapshot['bidCount'] > 0
         and isinstance(snapshot['sha256'], str) and m.HEX.fullmatch(snapshot['sha256']),
         'private_p8_terminal_snapshot_schema')


def terminal_snapshot(m, need, connection, offers, bids, now, snapshot):
    validate_terminal_snapshot(m, need, snapshot)
    offer_ids = {row[0] for row in offers}
    need(len(offers) == len(offer_ids) == snapshot['offerCount']
         and all(row[1:5] == (4, 1, 1, 8) and row[6] <= now for row in offers),
         'private_p8_history_not_terminal')
    timed_out = set()
    bid_ids = set()
    for row in bids:
        bid_id, offer_id, state, active, sent, received, in_progress, protocol, _, expires = row
        need(offer_id in offer_ids and (active, sent, received, protocol) == (1, 0, 1, 8)
             and state in (21, 22, 31) and in_progress in (0, None)
             and expires <= now, 'private_p8_history_not_terminal')
        bid_ids.add(bid_id)
        if state == 21:
            timed_out.add(bid_id)
    need(len(bids) == len(bid_ids) == snapshot['bidCount'], 'private_p8_history_inventory')
    if 'refundedBidId28' in snapshot:
        refund_bid = bytes.fromhex(snapshot['refundedBidId28'])
        refund_offer = bytes.fromhex(snapshot['refundedOfferId28'])
        need(refund_bid in timed_out and any(row[:2] == (refund_bid, refund_offer) for row in bids),
             'private_p8_terminal_refund_identity')

    held_bid = bytes.fromhex(snapshot['retainedUnsignedBidId28']) if 'retainedUnsignedBidId28' in snapshot else None
    need(held_bid is None or sum(row[0] == held_bid and row[2] == 22 for row in bids) == 1,
         'private_p8_terminal_retained_unsigned_bid')

    transactions = connection.execute(
        'SELECT bid_id, tx_type, state, txid, vout, script, tx_data, chain_height, conf, '
        'spend_txid, spend_n, block_hash, block_height, block_time, state_time, states, tx_fee '
        'FROM transactions ORDER BY bid_id, tx_type LIMIT 17'
    ).fetchall()
    normalized = lambda rows: [[value.hex() if isinstance(value, bytes) else value
                               for value in row] for row in rows]
    # Ordinary TX_NONE records still require state 21. Only the bound c09 row can be state 22.
    held_rows = [row for row in transactions if row[0] == held_bid]
    need(held_bid is None or len(held_rows) == 1 and
         m.sha(m.canonical(normalized([held_rows[0][1:]])[0])) == snapshot['retainedUnsignedLockRowSha256'],
         'private_p8_terminal_retained_unsigned_row')
    need(len(transactions) == snapshot['transactionCount']
         and len({row[0] for row in transactions}) == len(transactions)
         and all((row[0] in timed_out or (held_bid is not None and row[0] == held_bid)) and row[1:3] == (7, 1)
                 and all(row[index] is None for index in (7, 8, 9, 10, 11, 12, 13))
                 for row in transactions), 'private_p8_history_pending_work')
    digest = m.sha(m.canonical([normalized(rows) for rows in (offers, bids, transactions)]))
    need(digest == snapshot['sha256'], 'private_p8_history_rows_changed')
    return offer_ids, bid_ids
