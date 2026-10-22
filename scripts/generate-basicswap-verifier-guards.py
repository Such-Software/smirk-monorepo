#!/usr/bin/env python3
"""Generate reviewed public-verifier guards against unchanged pinned source."""
import argparse
import difflib
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "crates/swap-core/vendor/basicswap-secp256k1"
DESTINATION = ROOT / "crates/swap-core/verification"


def replace_once(text, before, after):
    if text.count(before) != 1:
        raise ValueError("Pinned guard context is missing or ambiguous")
    return text.replace(before, after, 1)


def guarded(name, original):
    if name == "src/secp256k1.c":
        return replace_once(original,
            "    size_t point_ser_len = 33;\n\n    secp256k1_ge_set_gej(&pt, P);",
            "    size_t point_ser_len = 33;\n\n    if (secp256k1_gej_is_infinity(P)) {\n        return 0;\n    }\n    secp256k1_ge_set_gej(&pt, P);")
    text = replace_once(original,
        "    secp256k1_gej_add_ge(&pr, &pr, &ge);\n\n    secp256k1_scalar_get_b32(c, sigr);",
        "    secp256k1_gej_add_ge(&pr, &pr, &ge);\n    if (secp256k1_gej_is_infinity(&pr)) {\n        return 0;\n    }\n\n    secp256k1_scalar_get_b32(c, sigr);")
    text = replace_once(text,
        "    secp256k1_gej_serialize(ctx, tmp_bytes, &sumG);\n    if (0 != sodium_memcmp(proof, tmp_bytes, 33)) {",
        "    if (!secp256k1_gej_serialize(ctx, tmp_bytes, &sumG)) {\n        return 0;\n    }\n    if (0 != sodium_memcmp(proof, tmp_bytes, 33)) {")
    split = text.index("int secp256k1_dleag_verify(")
    before = ("                secp256k1_ge_set_gej(&s_pt, &spj2);\n"
              "                secp256k1_ge_neg_inplace(&s_pt);\n"
              "                secp256k1_gej_add_ge(&spj2, &spj1, &s_pt);")
    after = ("                secp256k1_gej_neg(&spj2, &spj2);\n"
             "                secp256k1_gej_add_var(&spj2, &spj1, &spj2, NULL);")
    verifier = text[split:]
    if verifier.count(before) != 2:
        raise ValueError("Pinned verifier subtraction contexts differ")
    return text[:split] + verifier.replace(before, after)


def outputs():
    patch, files = [], []
    for name in ["src/secp256k1.c", "src/modules/dleag/main_impl.h"]:
        raw = (VENDOR / name).read_bytes()
        original = raw.decode("utf-8")
        updated = guarded(name, original)
        files.append({"path": name, "original_sha256": hashlib.sha256(raw).hexdigest(),
                      "guarded_sha256": hashlib.sha256(updated.encode()).hexdigest()})
        patch.extend(difflib.unified_diff(original.splitlines(keepends=True),
            updated.splitlines(keepends=True), fromfile="a/" + name, tofile="b/" + name, n=0))
    content = "".join(patch).encode()
    manifest = {"upstream_commit": "98679b41ab5f03bcc87a0849405de7dc34be04c4",
        "scope": "Public verification error handling and equivalent Jacobian subtraction only. No signing or proving admission.",
        "generator": "scripts/generate-basicswap-verifier-guards.py",
        "patch_sha256": hashlib.sha256(content).hexdigest(), "files": files}
    return {"guards.patch": content,
            "guards-manifest.json": (json.dumps(manifest, indent=2) + "\n").encode()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true")
    mode.add_argument("--check", action="store_true")
    args = parser.parse_args()
    for name, content in outputs().items():
        path = DESTINATION / name
        if args.write:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
        elif not path.is_file() or path.read_bytes() != content:
            raise ValueError("Generated verifier guard differs: " + name)
    print("Verifier guard projections match." if args.check else "Verifier guard projections generated.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        raise SystemExit("Verifier guard generation refused: " + str(error)) from None
