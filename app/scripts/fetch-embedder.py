#!/usr/bin/env python3
"""Fetch the bge-small embedding model, verified by digest.

The fourth downloaded artifact, alongside the model GGUF, the llama.cpp sidecar and the Rust
toolchain. Like those, it is checksum-verified before installation and never trusted on the strength
of the transport alone — this one is *loaded into our own process*, so a swapped file is code running
inside the app rather than beside it.

    python3 scripts/fetch-embedder.py            # download + verify + install
    python3 scripts/fetch-embedder.py --check    # report what is installed

Only three files are needed: the weights, the tokenizer, and the config. The rest of the repo
(ONNX exports, older pytorch bins, docs) is skipped — it would triple the download for nothing.

WHY fp32 AND NOT A QUANTIZED COPY: the P1 semantic layer's measured behaviour is defined against
fp32 vectors, and candle in fp32 reproduces the sentence-transformers reference exactly (pinned by
`embeds_match_the_python_reference`). A quantized copy would be a different numeric contract, would
fail the fingerprint check, and would silently invalidate every number in the bypass
measurement. The ~130 MB is the price of the measurement staying true.
"""

# `from __future__ import annotations` makes every annotation a lazy string, so the `str | None`
# below does not need PEP 604 at runtime. That matters: macOS ships **Python 3.9.6** as
# /usr/bin/python3, and a Mac user running the documented `python3 scripts/fetch-embedder.py`
# crashed with "unsupported operand type(s) for |: 'type' and 'NoneType'" before this line existed.
# The Homebrew python3 on the same machine is 3.11 — which is exactly why it went unnoticed: an
# interactive shell finds the newer one, a non-login shell finds the system one.
from __future__ import annotations

import argparse
import os
import sys
import urllib.request

from fetch_common import download_with_retry, refuse_unless_digest, sha256_file

REPO = "BAAI/bge-small-en-v1.5"
REVISION = "5c38ec7c405ec4b44b94cc5a9bb96e735b38267a"  # pinned; a moving ref is not reproducible

HERE = os.path.dirname(os.path.abspath(__file__))
DEST = os.path.join(HERE, "..", "src-tauri", "embedder")

#: sha256 of each file at the pinned revision. Recorded so the download is verified rather than
#: assumed; regenerate with --print-digests if the revision is ever intentionally moved.
FILES = {
    "model.safetensors": "3c9f31665447c8911517620762200d2245a2518d6e7208acc78cd9db317e21ad",
    "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
    "config.json": "094f8e891b932f2000c92cfc663bac4c62069f5d8af5b5278c4306aef3084750",
}


def url_for(name: str) -> str:
    return f"https://huggingface.co/{REPO}/resolve/{REVISION}/{name}"


def fetch(name: str, expected: str | None) -> str:
    os.makedirs(DEST, exist_ok=True)
    target = os.path.join(DEST, name)
    tmp = target + ".part"

    print(f"[fetch-embedder] {name} ...")
    download_with_retry("fetch-embedder", name, lambda: urllib.request.urlretrieve(url_for(name), tmp))
    digest = sha256_file(tmp)

    if expected is not None and digest != expected:
        os.remove(tmp)
        refuse_unless_digest("fetch-embedder", name, expected, digest,
                             "Refusing to install. This file is loaded into the app's own process.")

    os.replace(tmp, target)
    print(f"[fetch-embedder]   ok ({digest[:16]}..., {os.path.getsize(target) // 1024} KB)")
    return digest


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true", help="report what is installed")
    ap.add_argument("--print-digests", action="store_true",
                    help="fetch and print digests, for pinning a new revision")
    args = ap.parse_args()

    if args.check:
        missing = [n for n in FILES if not os.path.exists(os.path.join(DEST, n))]
        if missing:
            print(f"[fetch-embedder] not installed (missing: {', '.join(missing)})")
            print("  The app runs without it; the semantic layer stays disabled and fails to floor.")
            return 1
        for name in FILES:
            path = os.path.join(DEST, name)
            print(f"  {name}: {sha256_file(path)[:16]}... ({os.path.getsize(path) // 1024} KB)")
        return 0

    digests = {}
    for name, expected in FILES.items():
        digests[name] = fetch(name, None if args.print_digests else expected)

    if args.print_digests:
        print("\nPin these in FILES:")
        for name, digest in digests.items():
            print(f'    "{name}": "{digest}",')

    print(f"\n[fetch-embedder] installed to {os.path.normpath(DEST)}")
    print("  Run the src-tauri test `embeds_match_the_python_reference` to confirm numeric parity.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
