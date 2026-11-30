# Model card: Gemma 4 31B (a Journeyman mentor model)

Our own assessment as of 2026-11-27, not legal advice. The facts come from the app's model catalog
(`app/src-tauri/src/mentor/model.rs`) and notices (`app/src-tauri/THIRD_PARTY_NOTICES.txt`), and from the maker's
Hugging Face pages read on 2026-11-09 through a page reader that summarises. The bills of materials carry the catalog
facts.

## What it is

A language model released by Google DeepMind. In Journeyman it writes the mentor's answers on a computer with a
graphics card of 24 GB or more of dedicated memory, where it is the recommended model (`min_discrete_vram_gb: 24` and
`fits_budget` in `model.rs`). A unified memory computer counts as having no dedicated graphics memory, so it is not
offered this model.

## Source and files

| Item | Value |
|---|---|
| Maker | Google DeepMind |
| Maker's model page | https://huggingface.co/google/gemma-4-31B-it |
| What the app downloads | Google's own 4-bit quantization aware trained build (Q4_0) in GGUF form |
| Repository | https://huggingface.co/google/gemma-4-31B-it-qat-q4_0-gguf |
| Revision (pinned in the download URL) | `59dde24573e7e61570dba08b18a2e1fe246955ed` |
| Download URL | `https://huggingface.co/google/gemma-4-31B-it-qat-q4_0-gguf/resolve/59dde24573e7e61570dba08b18a2e1fe246955ed/gemma-4-31B_q4_0-it.gguf` |
| File name in the app | `gemma-4-31B_q4_0-it.gguf` |
| SHA-256 (pinned in `model.rs`) | `179cfb99212709597eae5929112cfca677e1bbf566178b479ae1da0c4772874b` |
| Size | 17,651,001,568 bytes in the catalog (`approx_bytes`). The repository page lists 17.7 GB |
| Parameters | 31 billion in the catalog. The model page gives 30.7 billion |
| Context length | 256K tokens per the model page. The app uses far less |
| Licence | Apache-2.0, text in `THIRD_PARTY_NOTICES.txt` and readable in the app before download |

Google made this quantized build from its own `gemma-4-31B-it` weights. Journeyman did not train, fine tune or change
the weights.

The app does not ship the model. The mentor is off by default (`app/src-tauri/src/mentor/enabled.rs`). The reader
turns it on and presses Download, and `start_model_download` in `model.rs` hashes the file as it streams and discards
it on a mismatch. With Network connection unchecked the download is refused (`app/src-tauri/src/offline.rs`). At 17.7
GB it is the largest file the app fetches, and `fits_in_memory` in `model.rs` refuses a test of it on a computer
without room.

## Training data

The app shows the reader this line from the catalog before download. "Google's model card describes the data by kind
(web documents in over 140 languages, code, mathematics and images, to January 2025) and names no datasets." The page
reader's summary also said Google filtered the data for child sexual abuse material and sensitive personal data. We
have not read Google's technical report. See the model page above. We trained nothing, so no data of ours or our
readers trained it.

## Intended use

- Answering a reader's questions about the reading on screen, their code and their terminal output, with hints in place
  of finished solutions.
- Running only on the reader's computer, served by llama.cpp on `127.0.0.1` (`mentor_server_args` in
  `app/src-tauri/src/lib.rs`).
- Seeing the reading on screen, a passage the search found, the open file, the latest terminal output and the last two
  exchanges (`app/src/features/mentor/learnerContext.ts`).

## Out of scope

- Grading, admission, certification or any decision about a person (`app/src/content/legal/ai.md`).
- Companionship, emotional support, or health, legal or mental health advice.
- Conversation outside programming and the reading.
- Image or audio input. The app sends it text only.
- Use as a hosted service, or by an operator in an EU AI Act Annex III setting.

## Known limitations

- It can be wrong, and the first message says so (`app/src/features/app/useAppMentor.ts`). Google's page says it can
  state false things and miss nuance.
- In our evaluation it kept every one of the mentor's rules on the 30 questions (the comment above `MENTOR_MODELS` in
  `model.rs`). The evaluation data is not published here.
- It answers briefly, so its word watermark is seldom enough to call (`app/src-tauri/src/mentor/watermark.rs`).
- It remembers nothing from earlier sessions.
- The app has not been tested in languages other than English.
- It needs a large graphics card. Other computers are offered a smaller model.
- We have not measured bias, toxicity or fairness.
- We have not checked the pinned digest against the live file. The app checks it on every download.

## How the app constrains it

The same constraints as the [Qwen3-4B card](qwen3-4b-instruct-2507.md#how-the-app-constrains-it), with the same server
settings.

## Safety risk assessment

We read the mentor as a limited risk system under the EU AI Act, with transparency duties only. The bills of materials
record it as `medium` on that basis ([`../eu-ai-act.md`](../eu-ai-act.md)).
