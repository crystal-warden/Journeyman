# Model card: bge-small-en-v1.5 (the Journeyman embedding model)

Our own assessment as of 2026-11-27, not legal advice. The facts come from the app's fetch script
(`app/scripts/fetch-embedder.py`), its embedding code (`app/src-tauri/src/mentor/embed.rs`) and its notices
(`app/src-tauri/THIRD_PARTY_NOTICES.txt`). The bills of materials carry the same facts.

## What it is

An English text embedding model released by BAAI (the Beijing Academy of Artificial Intelligence). In Journeyman it
turns text into vectors. It writes no text and talks to no one.

## Source and files

| Item | Value |
|---|---|
| Maker | BAAI |
| Model page | https://huggingface.co/BAAI/bge-small-en-v1.5 |
| Revision (pinned in `fetch-embedder.py`) | `5c38ec7c405ec4b44b94cc5a9bb96e735b38267a` |
| `model.safetensors` SHA-256 | `3c9f31665447c8911517620762200d2245a2518d6e7208acc78cd9db317e21ad` |
| `tokenizer.json` SHA-256 | `d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66` |
| `config.json` SHA-256 | `094f8e891b932f2000c92cfc663bac4c62069f5d8af5b5278c4306aef3084750` |
| Licence | MIT. The model has no licence file, so the text in the notices is from BAAI's FlagEmbedding repository |
| Precision | 32-bit floating point, because the app's thresholds were measured on these vectors |
| Runtime | candle (`candle-transformers`) inside the app's own process, with no network |

The app build bundles the three files. The fetch script downloads them from the pinned revision and refuses a file
whose SHA-256 differs. The model is not modified, and Journeyman did not train or fine tune it.

## Training data

The training data is BAAI's. See the model page above. We have not checked what it says and make no claim about it.

## Intended use

- Embedding the pack's reading and a reader's question to find the passage that best matches (`embed_query` and
  `embed_texts` in `embed.rs`).
- Scoring whether a question is about the reading, as one input to the mentor's scope handling
  (`app/src/guard/semantic.ts`).
- Queries carry bge's instruction prefix, and vectors are pooled on the CLS token and L2 normalised (`embed.rs`). Output
  has 384 dimensions, and input is cut at 512 positions.

## Out of scope

- Any decision about a person.
- Languages other than English.
- Any use outside the app's retrieval and scope checks.

## Known limitations

- A match is a similarity score and not a fact. A displayed passage means an answer was drawn from it, not that the
  answer is correct.
- With no embedding model installed the app falls back to a lexical signal (`app/src-tauri/src/mentor/embedder.rs`).
- The app checks the embedder's fingerprint (`embedder_identity` in `embedder.rs`), so a different model is caught and
  the semantic layer falls back to the floor.
- We have not measured bias or fairness of the embeddings.

## Safety risk assessment

We read it as a low risk component, and the bills of materials record it as `low`. It writes no text and decides
nothing about a person. It is part of the mentor system covered in [`../eu-ai-act.md`](../eu-ai-act.md).
