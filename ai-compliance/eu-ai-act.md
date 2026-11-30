# EU AI Act and related EU rules

How Journeyman 0.9.0 meets each EU rule that touches the mentor. We read ourselves as the provider of the mentor system
under Article 3(3). This is our own assessment as of 2026-11-27 and not legal advice.

| Requirement | Journeyman |
|---|---|
| Art. 50(1). Tell people they are talking to an AI, at the first interaction | The first message says "I am an AI, not a person" before the reader types (`app/src/features/app/useAppMentor.ts`, `mentorWelcome`). A header chip reads "AI-Disclosure Active" (`app/src/components/TopBar.tsx`). Every answer has an "AI-generated" badge (`app/src/features/mentor/MentorPanel.tsx`). |
| Art. 50(5). The notice is clear and accessible | The chip has an accessible name and each answer is announced in a status region (`MentorPanel.tsx`). A reminder comes after an hour (`app/src/features/mentor/useMentor.ts`, `AI_REMINDER_INTERVAL_MS`). |
| Art. 50(5). Accessibility tested with screen readers | Gap. The manual VoiceOver, Narrator, NVDA and Orca passes have not been run (`docs/ACCESSIBILITY.md`). |
| Art. 50(2). Output marked in a machine readable form | Each answer gets a signed SHA-256 record (`app/src-tauri/src/mentor/provenance.rs`), shown as `data-ai-*` attributes and carried in copied HTML (`app/src/features/mentor/aiMarking.ts`). |
| Art. 50(2). Output detectable as AI generated | A word watermark in the answers (`app/src-tauri/src/mentor/watermark.rs`). Help > Check AI-Generated Text checks pasted text on this computer (`app/src/features/app/CheckAiTextModal.tsx`). `checker/index.html` checks it anywhere. A text under 40 distinct words cannot be called. |
| Art. 50(3) and (4). Emotion recognition and deep fakes | Does not apply. The mentor writes text only and reads no emotion. |
| Art. 4. AI literacy of staff | [`ai-literacy.md`](ai-literacy.md). |
| Art. 5. Prohibited practices | Does not apply. No emotion inference. The floor refuses sexual content in both directions (`app/src/guard/statutory_floor.md`). |
| Annex III point 3. High risk use in education | Does not apply. The mentor grades no one and the 0.9.0 packs have no lessons (`app/src/App.tsx`, `showLesson`). The acceptable use policy forbids any decision about a person (`app/src/content/legal/ai.md`). |
| Art. 53. Duties of a general purpose model provider | Does not apply. We did not train or change any model. |
| GDPR and ePrivacy | Does not apply. We receive no personal data. No account, no analytics, no telemetry. Crash reports stay on the computer (`app/src-tauri/src/crash.rs`). Delete My Data removes the reader's work, records and the log of answers (`app/src-tauri/src/workspace/fs.rs`, `remove_learner_data`). |
| Cyber Resilience Act. Vulnerability handling | Reports go through `SECURITY.md`. |
| Supply chain transparency | Each model download is pinned by commit and SHA-256 (`app/src-tauri/src/mentor/model.rs`). The bills of materials list every model ([`ai-bom.cdx.json`](ai-bom.cdx.json), [`ai-bom.spdx.json`](ai-bom.spdx.json)). |
