"""What the fetch scripts share: the SHA-256 of a file, a download that retries, and the digest check that refuses an
artifact whose checksum is wrong. Each fetch script reads its expected digest from its own source and hands it here.

Not run by itself. The scripts import it from beside them, so a change here is a change to every fetch script
(prepare-bundle.mjs names this file among each step's inputs).
"""
from __future__ import annotations

import hashlib
import sys
import time
import urllib.error


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def download_with_retry(tag, what, attempt_once, attempts=5, delay=15):
    """Call `attempt_once()` until it works. GitHub's download host answers 502, 503 and 504 now and then, and a
    download is verified by digest afterwards, so trying again is safe. Gives up with a message after `attempts`."""
    for attempt in range(1, attempts + 1):
        try:
            return attempt_once()
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if attempt == attempts:
                sys.exit(f"[{tag}] could not download {what} after {attempt} attempts: {e}")
            print(f"[{tag}] download failed ({e}); trying again", flush=True)
            time.sleep(delay * attempt)


def refuse_unless_digest(tag, name, expected, actual, why="Refusing to install."):
    """Stop the script, and say why, unless `actual` is the digest `expected`. Both are lowercase hex."""
    if actual != expected:
        sys.exit(f"[{tag}] SECURITY: checksum MISMATCH for {name}\n"
                 f"  expected {expected}\n  actual   {actual}\n{why}")
