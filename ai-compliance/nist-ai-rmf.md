# NIST AI RMF 1.0

How the Journeyman 0.9.0 mentor stands against each category of the voluntary NIST AI Risk Management Framework 1.0.
We make no claim of substantial compliance with it or with the Generative AI Profile (NIST AI 600-1). This is our own
assessment as of 2026-11-27 and not legal advice.

| Category | Journeyman |
|---|---|
| GOVERN 1. Risk policies | The floor is a written rule file with a named owner (`app/src/guard/statutory_floor.md`). The acceptable use policy is in the AI notice (`app/src/content/legal/ai.md`). |
| GOVERN 1. One written AI risk policy | [`ai-risk-policy.md`](ai-risk-policy.md) states who is accountable, what the mentor must never do and the control for each, which changes need approval, the checks before a release, and how reports are handled. |
| GOVERN 2. Accountability | `SECURITY.md` names one coordinator per report. The floor file names its owner. |
| GOVERN 3. Diverse perspectives in risk decisions | Gap. No process, and the team is too small to run one. |
| GOVERN 4. A culture that names risk | The limits are written where people read them, in the first message (`app/src/features/app/useAppMentor.ts`) and the headers of `app/src/features/mentor/answerChecks.ts` and `topicGate.ts`. |
| GOVERN 5. Hearing from outside | Anyone can report a fault (`SECURITY.md`). The source is public. |
| GOVERN 6. Third party supply chain | Model files pinned by commit and SHA-256 (`app/src-tauri/src/mentor/model.rs`). Licence texts ship (`app/src-tauri/THIRD_PARTY_NOTICES.txt`). CI fails when the bills of materials drift (`scripts/release/test_ai_bom.py`). |
| MAP 1. Context | [`README.md`](README.md) and the [model cards](model-cards/) state the use and the out of scope uses. |
| MAP 2. Categorisation | Each law file here says whether the mentor is in scope and why. |
| MAP 3. Benefits and costs | The model cards list the limits. |
| MAP 4. Risks of each component | Gap. No threat model for the whole mentor path. |
| MAP 5. Impacts on people | Crisis referral (`statutory_floor.md`), no persona (`answerChecks.ts`), data stays on the computer (`app/src-tauri/src/offline.rs`). |
| MEASURE 1. Methods and metrics | Fixed vector tests for the floor (`app/src/guard/guard.conformance.test.ts`) and unit tests for each check (`app/src/features/mentor/answerChecks.cases.test.ts`). |
| MEASURE 2. Fairness and bias | Gap. Not measured. |
| MEASURE 2. Other trustworthy characteristics | Safety tests in `app/src/guard/self_harm.test.ts` and `sexual_content.test.ts`. AI disclosure tests in `app/src/features/mentor/aiDisclosure.test.tsx`. Privacy by design in `offline.rs` and `app/src-tauri/src/workspace/fs.rs`. |
| MEASURE 3. Tracking risk in the field | Gap. The app has no telemetry, so nothing counts refusals or referrals. |
| MEASURE 4. Feedback on measurement | Gap. No outside review of the tests. |
| MANAGE 1. Responding to found risks | Each failure found in testing became a case in `answerChecks.cases.test.ts`, `answerChecks.multiturn.test.ts` or `app/src/guard/self_harm.vectors.json`. |
| MANAGE 2. Limiting harm | Off by default (`app/src-tauri/src/mentor/enabled.rs`), local only (`offline.rs`), no model below the device floor (`app/src-tauri/src/mentor/capabilities.rs`). |
| MANAGE 3. Third party risk | Pinned downloads and licence notices as in GOVERN 6. |
| MANAGE 4. Incident response | `SECURITY.md` sets acknowledgement within five working days and a fix aimed at within 90 days. The reader can turn the mentor off at any time (`enabled.rs`). |
