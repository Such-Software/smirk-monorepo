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
