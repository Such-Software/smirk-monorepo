#!/usr/bin/env python3
"""Pinned BasicSwap negotiation codec oracle with public invalid markers only.

Imports actual upstream message classes for kinds 5/6/7/12/13. No signing,
scalar generation, proof generation, envelope authentication, full handlers,
services, wallet, network, or funds. Named divergences compare the upstream raw
codec, not peer admission. Every private-view field uses ONLY the
fixed public NON_KEY_VIEW_MARKER, which is not a valid Edwards scalar in either
byte order. Payloads stay in process memory and child stdin. Neither payloads
nor their decoded fields are returned, logged, or written to fixture files.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

REFERENCES = {'legacy-0190': '277b46b0278f1cc76199f7e847988647a1b36e38',
              'modern-0192': 'd9313b20fc131251b50a4cf1cbcabeefbb006656'}
# Deliberately outside the Edwards scalar range. This is a public codec marker,
# never a usable view share or semantic-key-validation fixture.
NON_KEY_VIEW_MARKER = bytes([255]) * 32
PUBLIC_PROOF_MARKER = (b'PUBLIC_INVALID_DLEAG_CODEC_MARKER|' * 1600)[:48893]
PUBLIC_POINT_MARKER = bytes([2]) + b'PUBLIC_POINT_SHAPE_MARKER_ONLY!!!'[:32].ljust(32, b'!')
PUBLIC_POINT_MARKER_2 = bytes([3]) + PUBLIC_POINT_MARKER[1:]
PUBLIC_OFFER_ID = bytes([79]) * 28
PUBLIC_BID_ID = bytes([66]) * 28
PUBLIC_PARENT_ID = bytes([80]) * 28
PUBLIC_DESTINATION = bytes([68]) * 20
PRIVATE_FIELD = {5: 'kbvf', 7: 'kbvl', 13: 'kbvf'}


class OracleFailure(Exception):
    """Messages are static classifications, never copied from input or children."""


def require(value, code):
    if not value:
        raise OracleFailure(code)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference', required=True, type=Path)
    parser.add_argument('--reference-id', choices=tuple(REFERENCES), default='legacy-0190')
    parser.add_argument('--binary', required=True, type=Path)
    args = parser.parse_args()
    reference = args.reference.resolve()
    binary = args.binary.resolve()
    require(binary.is_file(), 'fixture_binary_unavailable')
    try:
        head = subprocess.check_output(['git', '-C', str(reference), 'rev-parse', 'HEAD'], text=True).strip()
        dirty = subprocess.check_output(['git', '-C', str(reference), 'status', '--porcelain'], text=True)
    except (OSError, subprocess.SubprocessError):
        raise OracleFailure('reference_authority_unavailable') from None
    require(head == REFERENCES[args.reference_id] and not dirty, 'reference_must_be_clean_at_pinned_commit')

    def audit(event, _arguments):
        if event in ('socket.connect', 'socket.bind'):
            raise OracleFailure('network_attempt_forbidden')
    sys.addaudithook(audit)
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(reference))
    from basicswap.messages_npb import (
        XmrBidMessage, XmrSplitMessage, XmrBidAcceptMessage,
        ADSBidIntentMessage, ADSBidIntentAcceptMessage,
    )
    from basicswap.db import XmrSwap
    from basicswap.util.integer import encode_varint
    classes = {5: XmrBidMessage, 6: XmrSplitMessage, 7: XmrBidAcceptMessage,
               12: ADSBidIntentMessage, 13: ADSBidIntentAcceptMessage}
    stats = {'checks': 0, 'canonical_vectors': 0, 'strict_refusals': 0,
             'canonicalizations': 0, 'upstream_divergences': 0,
             'public_split_vectors': 0, 'fixture_marker_refusals': 0}

    def check(value, code):
        require(value, code)
        stats['checks'] += 1

    def payload(kind, fields):
        # Marker admission precedes serialization. A future accidental real-share
        # caller must fail before any child process or payload diagnostics.
        if kind in PRIVATE_FIELD:
            private = fields.get(PRIVATE_FIELD[kind], b'')
            require(private in (b'', NON_KEY_VIEW_MARKER), 'non_marker_private_field_forbidden')
        return bytes([kind]) + classes[kind](**fields).to_bytes()

    def upstream_roundtrip(value):
        try:
            message = classes[value[0]](init_all=False)
            message.from_bytes(value[1:])
            return bytes([value[0]]) + message.to_bytes()
        except (ValueError, KeyError, IndexError, UnicodeError):
            return None

    def invoke(value):
        try:
            process = subprocess.run([str(binary)], input=json.dumps({
                'operation': 'roundtrip', 'payload_hex': value.hex(),
            }), text=True, capture_output=True, timeout=10)
        except (OSError, subprocess.SubprocessError):
            raise OracleFailure('fixture_execution_failed') from None
        require(process.returncode == 0, 'fixture_process_failed')
        require(len(process.stdout) <= 2048, 'fixture_output_exceeds_public_metadata_bound')
        try:
            result = json.loads(process.stdout)
        except (ValueError, TypeError):
            raise OracleFailure('fixture_output_not_public_metadata_json') from None
        require(isinstance(result, dict) and isinstance(result.get('ok'), bool), 'fixture_result_schema_invalid')
        require(set(result) <= {'ok', 'kind', 'payload_len', 'canonical_matches', 'canonical_sha256', 'reason'},
                'fixture_output_contains_unapproved_fields')
        if result['ok']:
            require(isinstance(result.get('canonical_matches'), bool), 'fixture_canonical_flag_missing')
            require(isinstance(result.get('canonical_sha256'), str) and len(result['canonical_sha256']) == 64,
                    'fixture_canonical_digest_missing')
        else:
            require(isinstance(result.get('reason'), str), 'fixture_refusal_cause_missing')
        return result

    def canonical(kind, fields, split=False):
        value = payload(kind, fields)
        check(upstream_roundtrip(value) == value, 'upstream_canonical_roundtrip_disagrees')
        result = invoke(value)
        check(result['ok'], 'canonical_public_marker_vector_refused')
        check(result['kind'] == kind and result['payload_len'] == len(value), 'canonical_public_shape_disagrees')
        check(result['canonical_matches'] and result['canonical_sha256'] == hashlib.sha256(value).hexdigest(),
              'canonical_serialization_digest_disagrees')
        stats['canonical_vectors'] += 1
        if split:
            stats['public_split_vectors'] += 1
        return value

    def refused(value, divergence=False):
        result = invoke(value)
        check(not result['ok'], 'strict_invalid_vector_accepted')
        stats['strict_refusals'] += 1
        if divergence:
            check(upstream_roundtrip(value) is not None, 'expected_upstream_divergence_not_observed')
            stats['upstream_divergences'] += 1

    def noncanonical(value):
        expected = upstream_roundtrip(value)
        require(expected is not None and expected != value, 'upstream_noncanonical_vector_invalid')
        result = invoke(value)
        check(not result['ok'] or not result['canonical_matches'], 'noncanonical_input_silently_preserved')
        if result['ok']:
            check(result['canonical_sha256'] == hashlib.sha256(expected).hexdigest(), 'canonicalized_digest_disagrees')
            stats['canonicalizations'] += 1
        else:
            stats['strict_refusals'] += 1
        stats['upstream_divergences'] += 1

    base = {
        5: dict(protocol_version=7, offer_msg_id=PUBLIC_OFFER_ID, time_valid=600,
                amount=100_000_000, amount_to=200_000_000_000, pkaf=PUBLIC_POINT_MARKER,
                kbvf=NON_KEY_VIEW_MARKER, kbsf_dleag=PUBLIC_PROOF_MARKER[:9000],
                dest_af=PUBLIC_DESTINATION, message_nets='nostr'),
        6: dict(msg_id=PUBLIC_BID_ID, msg_type=1, sequence=1,
                dleag=PUBLIC_PROOF_MARKER[9000:20000], parent_msg_id=PUBLIC_PARENT_ID),
        7: dict(bid_msg_id=PUBLIC_BID_ID, pkal=PUBLIC_POINT_MARKER_2,
                kbvl=NON_KEY_VIEW_MARKER, kbsl_dleag=PUBLIC_PROOF_MARKER[:9000],
                a_lock_tx=b'PUBLIC_LOCK_TX_MARKER', a_lock_tx_script=b'PUBLIC_LOCK_SCRIPT_MARKER',
                a_lock_refund_tx=b'PUBLIC_REFUND_TX_MARKER',
                a_lock_refund_tx_script=b'PUBLIC_REFUND_SCRIPT_MARKER',
                a_lock_refund_spend_tx=b'PUBLIC_REFUND_SPEND_TX_MARKER',
                al_lock_refund_tx_sig=b'PUBLIC_SIGNATURE_MARKER'),
        12: dict(protocol_version=7, offer_msg_id=PUBLIC_OFFER_ID, time_valid=600,
                 amount_from=200_000_000_000, amount_to=100_000_000, message_nets='nostr'),
        13: dict(bid_msg_id=PUBLIC_BID_ID, pkaf=PUBLIC_POINT_MARKER,
                 kbvf=NON_KEY_VIEW_MARKER, kbsf_dleag=PUBLIC_PROOF_MARKER[:9000], dest_af=PUBLIC_DESTINATION),
    }

    # Fixed non-key markers qualify only shape/codec behavior. Ordinary and
    # reverse commercial directions are represented without generating secrets.
    for kind, fields in base.items():
        canonical(kind, fields)
        defaults = classes[kind]()
        check(defaults.to_bytes() == b'', 'upstream_default_omission_disagrees')
        refused(bytes([kind]), divergence=True)
        for name, wire_type, field_type in classes[kind]._map.values():
            expected_default = 0 if wire_type == 0 else ('' if field_type == 1 else b'')
            check(getattr(defaults, name) == expected_default, 'upstream_missing_field_default_disagrees')
        if 'message_nets' in fields:
            canonical(kind, dict(fields, message_nets=''))
            network_field = 10 if kind == 5 else 6
            empty_network = payload(kind, dict(fields, message_nets=''))
            noncanonical(empty_network + encode_varint((network_field << 3) | 2) + b'\x00')
            refused(empty_network + encode_varint((network_field << 3) | 2) + b'\x01\xff')
        if 'time_valid' in fields:
            canonical(kind, dict(fields, time_valid=86400))
            for invalid in (599, 86401):
                refused(payload(kind, dict(fields, time_valid=invalid)), divergence=True)
            canonical(kind, dict(fields, protocol_version=8))
            for invalid in (0, 6, 9):
                refused(payload(kind, dict(fields, protocol_version=invalid)), divergence=True)
        # Every required field is omitted independently. Optional network default
        # omission is the sole allowed absence in these fully populated vectors.
        for name in fields:
            if name == 'message_nets':
                continue
            changed = {key: item for key, item in fields.items() if key != name}
            refused(payload(kind, changed), divergence=True)

    # Public shape mismatches, never alternate valid private material.
    for kind in (5, 7, 13):
        name = PRIVATE_FIELD[kind]
        changed = dict(base[kind], **{name: b''})
        refused(payload(kind, changed), divergence=True)
        key_name = 'pkal' if kind == 7 else 'pkaf'
        refused(payload(kind, dict(base[kind], **{key_name: b'PUBLIC_BAD_POINT_SHAPE'})), divergence=True)
        proof_name = 'kbsl_dleag' if kind == 7 else 'kbsf_dleag'
        for size in (8999, 9001, 16000):
            refused(payload(kind, dict(base[kind], **{proof_name: PUBLIC_PROOF_MARKER[:size]})), divergence=True)
    for kind in (5, 13):
        # Destinations are bounded opaque bytes in this codec. Litecoin output
        # script/address admission is a later semantic check.
        for size in (1, 64):
            canonical(kind, dict(base[kind], dest_af=bytes([68]) * size))
        for size in (0, 65):
            refused(payload(kind, dict(base[kind], dest_af=bytes([68]) * size)), divergence=True)
    for kind in (5, 12):
        for declaration in ('n' * 256, '\u00e9' * 128):
            canonical(kind, dict(base[kind], message_nets=declaration))
        for declaration in ('n' * 257, '\u00e9' * 129):
            refused(payload(kind, dict(base[kind], message_nets=declaration)), divergence=True)
    # Public accept fields are bounded opaque bytes here, not signed or valid
    # transactions. Check every independent storage/transport boundary.
    for name, maximum in (('a_lock_tx', 32768), ('a_lock_refund_tx', 32768),
                          ('a_lock_refund_spend_tx', 32768), ('a_lock_tx_script', 10000),
                          ('a_lock_refund_tx_script', 10000), ('al_lock_refund_tx_sig', 80)):
        canonical(7, dict(base[7], **{name: bytes([77]) * maximum}))
        refused(payload(7, dict(base[7], **{name: bytes([77]) * (maximum + 1)})), divergence=True)
    for kind, names in ((5, ('amount', 'amount_to')), (12, ('amount_from', 'amount_to'))):
        for name in names:
            refused(payload(kind, dict(base[kind], **{name: 0})), divergence=True)
        # Upstream decoder handles at most nine varint bytes. Rust u64 behavior
        # is a separately named integer-boundary lane, not an upstream equality.
        boundary = payload(kind, dict(base[kind], **{names[0]: (1 << 64) - 1}))
        check(upstream_roundtrip(boundary) is None, 'upstream_varint_boundary_changed')
        result = invoke(boundary)
        check(result['ok'] and result['canonical_matches'], 'rust_u64_boundary_refused')
        check(result['canonical_sha256'] == hashlib.sha256(boundary).hexdigest(), 'rust_u64_boundary_digest_disagrees')

    # Exact public Nostr profile and ordered concatenation. This uses the actual
    # XmrSwap profile helper and actual XmrSplitMessage class, not send/receive handlers.
    swap = XmrSwap(msg_split_info='9000:11000')
    initial, following = swap.getMsgSplitInfo()
    check((initial, following) == (9000, 11000), 'upstream_nostr_profile_disagrees')
    for subtype in (1, 2):
        rebuilt = bytearray(PUBLIC_PROOF_MARKER[:initial])
        sequence = 1
        for offset in range(initial, len(PUBLIC_PROOF_MARKER), following):
            chunk = PUBLIC_PROOF_MARKER[offset:offset + following]
            fields = dict(base[6], msg_type=subtype, sequence=sequence, dleag=chunk)
            canonical(6, fields, split=True)
            decoded = XmrSplitMessage()
            decoded.from_bytes(classes[6](**fields).to_bytes())
            rebuilt.extend(decoded.dleag)
            sequence += 1
        check(bytes(rebuilt) == PUBLIC_PROOF_MARKER, 'public_proof_slicing_disagrees')
        for sequence, size in ((1, 10999), (2, 11001), (3, 6893), (4, 11000), (0, 11000), (5, 6893), (6, 6893)):
            fields = dict(base[6], msg_type=subtype, sequence=sequence, dleag=PUBLIC_PROOF_MARKER[:size])
            refused(payload(6, fields), divergence=True)
        for parent in (b'', bytes([80]) * 27, bytes([80]) * 29):
            refused(payload(6, dict(base[6], msg_type=subtype, parent_msg_id=parent)), divergence=True)
    for subtype in (0, 3):
        refused(payload(6, dict(base[6], msg_type=subtype)), divergence=True)

    # Adapter admission is separate from runtime shape validation. The alternate
    # public ff31/fe marker is also outside the Edwards scalar range in either
    # byte order, but MUST NOT reach the fixture's canonical-digest output path.
    # Bypass payload() only for these explicit invalid-marker guard probes.
    alternate_non_key_marker = bytes([255]) * 31 + bytes([254])
    for kind, private_name in PRIVATE_FIELD.items():
        fields = dict(base[kind], **{private_name: alternate_non_key_marker})
        value = bytes([kind]) + classes[kind](**fields).to_bytes()
        result = invoke(value)
        check(not result['ok'], 'fixture_alternate_non_key_marker_accepted')
        check(result.get('reason') == 'non_key_marker_required', 'fixture_non_key_marker_guard_not_reached')
        check(set(result) <= {'ok', 'reason'}, 'fixture_marker_refusal_exposes_canonical_metadata')
        stats['fixture_marker_refusals'] += 1

    # Raw malformed protobuf inputs: no valid key material is introduced.
    for kind, fields in base.items():
        value = payload(kind, fields)
        first_field, (_, wire, _) = next(iter(classes[kind]._map.items()))
        tag = encode_varint((first_field << 3) | wire)
        # Duplicates and nonminimal varints MUST refuse even though upstream's
        # raw decoder accepts them. Mere field ordering has a distinct explicit
        # normalization check and must never weaken these refusal properties.
        refused(value + classes[kind](**{next(iter(fields)): fields[next(iter(fields))]}).to_bytes(), divergence=True)
        refused(bytes([kind]) + bytes([tag[0] | 128, 0]) + value[2:], divergence=True)
        reversed_fields = b''.join(classes[kind](**{name: item}).to_bytes()
                                   for name, item in reversed(list(fields.items())))
        noncanonical(bytes([kind]) + reversed_fields)
        # Unknown field/wire and incomplete integer/length must refuse.
        for changed in (value + encode_varint((99 << 3) | 0) + b'\x01',
                        bytes([kind]) + encode_varint((first_field << 3) | (2 if wire == 0 else 0)) + b'\x01',
                        value + b'\x80', value + b'\x00'):
            refused(changed)
        refused(value[:-1])
    for value in (b'', b'\x00', b'\x01', b'\x0e', b'\x05' + b'\x80' * 12,
                  b'\x05' + b'\x12\xff\xff\xff\xff\x0f', b'\x05' + bytes(50_000)):
        refused(value)
    # Truncated last LEN is accepted by upstream slicing. Record this exact
    # divergence using a public isolated split field, not private view bytes.
    truncated = b'\x06\x22\x05AB'
    check(upstream_roundtrip(truncated) is not None, 'upstream_truncated_length_behavior_changed')
    refused(truncated, divergence=True)

    print(json.dumps(dict(reference=REFERENCES[args.reference_id], reference_id=args.reference_id, **stats,
                          private_view_material='invalid_public_marker_only',
                          scope='actual_message_classes_and_public_slicing_no_full_handlers_or_crypto'), sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except OracleFailure as error:
        print('negotiation_reference: ' + str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print('negotiation_reference: unexpected_oracle_failure_without_input_diagnostics', file=sys.stderr)
        sys.exit(1)
