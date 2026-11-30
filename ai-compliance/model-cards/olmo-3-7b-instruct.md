# Model card: OLMo 3 7B Instruct (a Journeyman mentor model)

Our own assessment as of 2026-11-27, not legal advice. The facts come from the app's model catalog
(`app/src-tauri/src/mentor/model.rs`) and notices (`app/src-tauri/THIRD_PARTY_NOTICES.txt`), and from the maker's
Hugging Face pages read on 2026-11-09 through a page reader that summarises. The bills of materials carry the catalog
facts.

## What it is

A language model released by the Allen Institute for AI (Ai2). In Journeyman a reader can choose it on a computer with
room for it. Its catalog entry has `alternative: true`, so it is offered and never recommended.

## Source and files

| Item | Value |
|---|---|
| Maker | The Allen Institute for AI (Ai2) |
| Maker's model page | https://huggingface.co/allenai/Olmo-3-7B-Instruct |
| What the app downloads | A 4-bit GGUF quantization (Q4_K_M) made by LM Studio from Ai2's released weights. Ai2 publishes no GGUF |
| Repository | https://huggingface.co/lmstudio-community/Olmo-3-7B-Instruct-GGUF |
| Revision (pinned in the download URL) | `893e8b40befaf8a27cadd1349c0a9cbbe529cffd` |
| Download URL | `https://huggingface.co/lmstudio-community/Olmo-3-7B-Instruct-GGUF/resolve/893e8b40befaf8a27cadd1349c0a9cbbe529cffd/Olmo-3-7B-Instruct-Q4_K_M.gguf` |
| File name in the app | `Olmo-3-7B-Instruct-Q4_K_M.gguf` |
| SHA-256 (pinned in `model.rs`) | `a87e10578f328b087f888ac7bd1018555e26028a1130980f20312b4de3a10d70` |
| Size | 4,471,601,152 bytes, as the host reported it on 2026-11-04 |
| Parameters | About 7 billion |
| Context | Up to 32,768 tokens per the model page |
| Licence | Apache-2.0, the standard text in `THIRD_PARTY_NOTICES.txt` because the repository has no licence file |

The GGUF is a third party's conversion and quantization of Ai2's weights, and the notices say so as Apache-2.0
section 4 asks. Journeyman did not train, fine tune or change the weights.

**Chat template.** The template inside the GGUF fails to load in `llama-server` when a chat has no tools. The app ships
Ai2's own template with its two `tools` tests made safe for an undefined value
(`app/src-tauri/src/mentor/chat_templates/olmo-3-7b-instruct.jinja`). With no tools it renders the official prompt.
The weights are unchanged.

**Server settings.** One slot and no prompt cache (`--parallel 1 --cache-ram 0` in `model.rs`), because the default
cache took too much memory.

The app does not ship the model. The mentor is off by default (`app/src-tauri/src/mentor/enabled.rs`). The reader
turns it on and presses Download, and `start_model_download` in `model.rs` hashes the file as it streams and discards
it on a mismatch. With Network connection unchecked the download is refused (`app/src-tauri/src/offline.rs`).

## Training data

The app shows the reader this line from the catalog before download. "Fully published. Ai2 releases the data it
pretrained on (Dolma 3) and the data it tuned on (Dolci), so anyone can read them." It links the pretraining dataset,
https://huggingface.co/datasets/allenai/dolma3_mix-6T-1025-7B.

As the page reader summarised Ai2's pages, the Dolma 3 mix is about 5.93 trillion tokens, mostly Common Crawl web pages
with scientific PDFs, code, mathematics, arXiv papers and Wikipedia, under ODC-By 1.0. The instruct model was tuned in
three stages on the Dolci sets. The model page gives a knowledge cutoff of December 2024 and names the paper arXiv
2512.13961, which we have not read. We did not inspect the datasets and do not know what personal information they
hold. We trained nothing, so no data of ours or our readers trained it.

## Intended use

- Answering a reader's questions about the reading on screen, their code and their terminal output, with hints in place
  of finished solutions.
- Running only on the reader's computer, served by llama.cpp on `127.0.0.1` (`mentor_server_args` in
  `app/src-tauri/src/lib.rs`).
- Seeing the reading on screen, a passage the search found, the open file, the latest terminal output and the last two
  exchanges (`app/src/features/mentor/learnerContext.ts`).

Ai2's page says the model is meant for research and educational use. Learning to program is educational use as we read
it.

## Out of scope

- Grading, admission, certification or any decision about a person (`app/src/content/legal/ai.md`).
- Companionship, emotional support, or health, legal or mental health advice.
- Conversation outside programming and the reading.
- Use as a hosted service, or by an operator in an EU AI Act Annex III setting.

## Known limitations

- It can be wrong, and the first message says so (`app/src/features/app/useAppMentor.ts`). Ai2's page says it can
  state false things, produce harmful content when prompted and show bias.
- It passed the mentor evaluation, which is why it is in the catalog. This repository holds no per question result.
- Its word watermark is weak in short answers (`app/src-tauri/src/mentor/watermark.rs`).
- It remembers nothing from earlier sessions.
- It is English first per its page. The app has not been tested in other languages.
- It needs more memory than the 4B model, and with no prompt cache a follow up question takes longer.
- We have not measured bias, toxicity or fairness.
- We have not checked the pinned digest against the live file. The app checks it on every download.

## How the app constrains it

The same constraints as the [Qwen3-4B card](qwen3-4b-instruct-2507.md#how-the-app-constrains-it), except the server
settings above.

## Safety risk assessment

We read the mentor as a limited risk system under the EU AI Act, with transparency duties only. The bills of materials
record it as `medium` on that basis ([`../eu-ai-act.md`](../eu-ai-act.md)).
