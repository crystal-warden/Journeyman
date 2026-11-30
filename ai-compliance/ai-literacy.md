# AI literacy

How Crystal Warden Labs meets EU AI Act Article 4 for the people who change, test or answer reports about the mentor.
Article 4 asks for measures and sets no level. This is our own assessment as of 2026-11-27 and not legal advice.

| What they must know | Where it is written |
|---|---|
| The model can be wrong | The first message (`app/src/features/app/useAppMentor.ts`) and the [model cards](model-cards/). |
| A small model breaks its rules without checks. Qwen3-4B kept 19 of 30 questions inside them | The header of `app/src/features/mentor/answerChecks.ts`. |
| The topic gate is one question to the same model and can fail | The header of `app/src/features/mentor/topicGate.ts`. |
| The floor is narrow text patterns. Paraphrase falls to the semantic layer and the topic gate | `app/src/guard/statutory_floor.md` and `app/src/guard/semantic.ts`. |
| The model may follow instructions planted in pasted text | `BASE_PROMPT` in `app/src/features/mentor/useMentor.ts` and `answerChecks.ts`. |
| The watermark fails on short or reworded text | `app/src-tauri/src/mentor/watermark.rs` and [`eu-ai-act.md`](eu-ai-act.md). |
| The mentor never grades and is not a counselor | `statutory_floor.md` and `app/src/content/legal/ai.md`. |
| The mentor is off until the reader turns it on | `app/src-tauri/src/mentor/enabled.rs` and `app/src/features/mentor/mentorOffByDefault.test.tsx`. |
| A model change needs a licence check, the mentor evaluation and new bills of materials | The catalog in `app/src-tauri/src/mentor/model.rs` and `scripts/release/test_ai_bom.py`. |
