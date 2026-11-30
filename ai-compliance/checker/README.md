# Watermark checker

`index.html` is a single page that checks a piece of text for Journeyman's mentor word watermark. It needs no app, no
server and no network.

## Use

Open `index.html` in any browser, straight from disk. Paste the text and press Check. The result says the text carries the
watermark (with its score, the threshold and the number of distinct words counted), that it does not, or that it is too
short to tell (fewer than 40 distinct words).

The page sends nothing anywhere. It has no external scripts, fonts or requests, and a content security policy in the page
forbids them. The scheme and its key are public, so anyone can run this check. It is not a signature, and a negative result
does not show that a person wrote the text, since paraphrasing, heavy editing and short length all defeat a statistical mark.

## How it is kept equal to the app

The detector in the page is a port of `detect` in `app/src-tauri/src/mentor/watermark.rs`, with its own SHA-256 so it runs
offline in any browser. `vectors.json` holds texts and the Rust detector's answers for them. They include text made of green words,
ordinary prose, texts under the minimum length, code blocks, upper case, punctuation and non-ASCII letters. Two tests hold
both sides to it.

- The Rust test `the_checker_fixture_matches_the_detector` fails when the file no longer matches the detector. After a
  change to the scheme, run `JM_WM_WRITE_VECTORS=1 cargo test --lib watermark` in `app/src-tauri` to rewrite it.
- `python3 scripts/release/test_watermark_checker.py` runs the page's detector under Node on every text and checks the
  word count, green count, score and decision against the file. It runs with the other release tests.
