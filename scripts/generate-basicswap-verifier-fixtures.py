#!/usr/bin/env python3
"""Regenerate two defensive fixtures using public point arithmetic only."""
import argparse
import hashlib
from pathlib import Path
from coincurve import PublicKey

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "crates/swap-core/tests/fixtures"
ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141


def outputs():
    original = (FIXTURES / "basicswap-verification/public-fixture.bin").read_bytes()
    if hashlib.sha256(original).hexdigest() != "86b8ef10b6ee823b3b21787ff142dcb425f79c0bad860ca29bf1fc3a2a552e30":
        raise ValueError("Pinned public fixture changed")
    base = PublicKey(original[:33])
    dleag = bytearray(original)
    for index in range(251):
        dleag[193 + 33 * index:193 + 33 * (index + 1)] = base.format()
    coefficient = (pow(pow(2, 251, ORDER), -1, ORDER) - 1) % ORDER
    dleag[193 + 33 * 251:193 + 33 * 252] = base.multiply(coefficient.to_bytes(32, "big")).format()
    ciphertext = original[48893:48893 + 196]
    r2x = PublicKey(ciphertext[33:66]).point()[0] % ORDER
    coefficient = (-int.from_bytes(original[-32:], "big") * pow(r2x, -1, ORDER)) % ORDER
    generator = PublicKey.from_point(
        55066263022277343669578718895168534326250603453777594175500187360389116729240,
        32670510020758816978083085130507043184471273380659243275938904335757337482424)
    otves = bytearray(original)
    otves[49089:49122] = generator.multiply(coefficient.to_bytes(32, "big")).format()
    return {"dleag-identity-sum.public.bin": bytes(dleag),
            "otves-identity-point.public.bin": bytes(otves)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true")
    mode.add_argument("--check", action="store_true")
    args = parser.parse_args()
    for name, data in outputs().items():
        path = FIXTURES / "basicswap-defensive" / name
        if args.write:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        elif not path.is_file() or path.read_bytes() != data:
            raise ValueError("Generated public fixture differs: " + name)
    print("Public defensive fixtures match." if args.check else "Public defensive fixtures generated.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        raise SystemExit("Fixture generation refused: " + str(error)) from None
