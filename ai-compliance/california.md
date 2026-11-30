# California

How Journeyman 0.9.0 meets each California rule that touches the mentor. This is our own assessment as of 2026-11-27
and not legal advice.

| Requirement | Journeyman |
|---|---|
| SB 942, AB 853, SB 1000. Latent disclosures and a detection tool | Does not apply. They cover image, video and audio, and the mentor writes text only. |
| AB 2013. Publish what the model was trained on | Each model's maker, licence and training data statement show before download (`app/src/features/mentor/ModelProvenance.tsx`, `training_data` in `app/src-tauri/src/mentor/model.rs`). The AI notice says we trained and changed no model (`app/src/content/legal/ai.md`). The [model cards](model-cards/) link each maker's documentation. |
| SB 243 and SB 1119. Companion chatbots | Does not apply. The mentor is a technical assistance tool with no persona (`BASE_PROMPT` in `app/src/features/mentor/useMentor.ts`, `app/src/features/mentor/answerChecks.ts`), no memory across sessions (`app/src/features/mentor/learnerContext.ts`) and a topic gate (`app/src/features/mentor/topicGate.ts`). |
| SB 243. Crisis protocol with referral | Not required, and done anyway. A self harm message gets a fixed reply that names 988 (`app/src/guard/statutory_floor.md`). The protocol is published in the AI notice (`ai.md`). |
| AB 1043 and AB 1856. Request an app store age signal | Does not apply. There is no app store build. |
| AB 2246. Age appropriate design code | Does not apply. We are not a CCPA business and collect nothing. |
| CCPA and the CPPA automated decision rules | Does not apply. We are not a CCPA business, and the mentor decides nothing about a person (`ai.md`). |
| AB 1159. Student data in school services | Does not apply to this release, which is not offered to schools and holds no student records. School use is a goal, and this row will apply when Journeyman is offered to schools. |
