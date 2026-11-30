# Model card: Qwen3-4B-Instruct-2507 (a Journeyman mentor model)

Our own assessment as of 2026-11-27, not legal advice. The facts come from the app's model catalog
(`app/src-tauri/src/mentor/model.rs`) and notices (`app/src-tauri/THIRD_PARTY_NOTICES.txt`). The bills of materials
carry the same facts.

## What it is

A language model released by the Qwen team at Alibaba Cloud. In Journeyman it writes the mentor's answers. It is the
recommended mentor model on most computers (its catalog entry has `alternative: false`).

## Source and files

| Item | Value |
|---|---|
| Maker | The Qwen team at Alibaba Cloud |
| Maker's model page | https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507 |
| What the app downloads | A 4-bit GGUF quantization (Q4_K_M) made by bartowski from Qwen's released weights |
| Repository | https://huggingface.co/bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF |
| Revision (pinned in the download URL) | `ae44f08e1392f39c0e474af10c3ff8355c8b6688` |
| Download URL | `https://huggingface.co/bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF/resolve/ae44f08e1392f39c0e474af10c3ff8355c8b6688/Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf` |
| File name in the app | `Qwen3-4B-Instruct-2507-Q4_K_M.gguf` |
| SHA-256 (pinned in `model.rs`) | `2fde00ce69dd4899c70d020845e2638353015bba0fdf161b3eb965f2bca4464e` |
| Size | 2,497,280,736 bytes, as the host reported it |
| Parameters | About 4 billion |
| Licence | Apache-2.0, text in `THIRD_PARTY_NOTICES.txt` and readable in the app before download |

The GGUF is a third party's conversion and quantization of Qwen's weights, and the notices say so as Apache-2.0
section 4 asks. Journeyman did not train, fine tune or change the weights.

The app does not ship the model. The mentor is off by default (`app/src-tauri/src/mentor/enabled.rs`). The reader
turns it on and presses Download, and `start_model_download` in `model.rs` hashes the file as it streams and discards
it on a mismatch. With Network connection unchecked the download is refused (`app/src-tauri/src/offline.rs`).

## Training data

The app shows the reader this line from the catalog before download. "Not published. Alibaba names no datasets, and
the model card says nothing about the training data." We know nothing beyond that. See the model page above and the
Qwen3 technical report (https://arxiv.org/html/2505.09388v1). We have not checked how the report applies to the 2507
update. We trained nothing, so no data of ours or our readers trained it.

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
- Use as a hosted service, or by an operator in an EU AI Act Annex III setting.

## Known limitations

- It can be wrong, and the first message says so (`app/src/features/app/useAppMentor.ts`).
- Without the app's checks it breaks some of the mentor's rules. In our evaluation it kept 19 of 30 questions within
  them, and most failures were finished code, assigned work and a claimed name or feelings (header of
  `app/src/features/mentor/answerChecks.ts`). The evaluation data is not published here.
- Its word watermark is weak in short answers (`app/src-tauri/src/mentor/watermark.rs`).
- It remembers nothing from earlier sessions.
- The app has not been tested in languages other than English.
- We have not measured bias, toxicity or fairness.

## How the app constrains it

| Constraint | Where |
|---|---|
| Off until the reader turns it on | `app/src-tauri/src/mentor/enabled.rs` |
| Loopback only, with a launch key | `app/src-tauri/src/lib.rs`, `app/src-tauri/src/mentor/sidecar.rs` |
| Downloaded only on request, checked against a pinned SHA-256 | `model.rs` |
| Not offered on a device that cannot run it | `app/src-tauri/src/mentor/capabilities.rs` |
| Off topic messages refused before it writes | `app/src/features/mentor/topicGate.ts` |
| A fixed floor on question and answer | `app/src/guard/statutory_floor.md` |
| Answers checked and trimmed | `answerChecks.ts` |
| Told it is a tool, not a person | `BASE_PROMPT` in `app/src/features/mentor/useMentor.ts` |
| AI disclosed before the first question and on every answer | `useAppMentor.ts`, `app/src/features/mentor/MentorPanel.tsx` |
| Answers signed, marked and watermarked | `app/src-tauri/src/mentor/provenance.rs`, `watermark.rs` |
| One request at a time, unloaded after five idle minutes | `DEFAULT_SERVER_ARGS`, `SLEEP_IDLE_SECONDS` in `model.rs` |

## Safety risk assessment

We read the mentor as a limited risk system under the EU AI Act, with transparency duties only. The bills of materials
record it as `medium` on that basis ([`../eu-ai-act.md`](../eu-ai-act.md)).
