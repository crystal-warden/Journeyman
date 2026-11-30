# Texas

How Journeyman 0.9.0 meets each Texas rule that touches the mentor. This is our own assessment as of 2026-11-27 and not
legal advice.

| Requirement | Journeyman |
|---|---|
| TRAIGA s.552.052. No AI meant to incite self harm, harm to others or crime | The floor refuses self harm, weapons, illicit synthesis and credential material on the question and on the answer (`app/src/guard/statutory_floor.md`, `app/src/guard/guard.ts`). A self harm message gets a referral to 988. |
| TRAIGA s.552.057. No AI for child sexual abuse material or sexual chat posing as a child | The floor refuses sexual content involving minors and sexually explicit content at any age (`statutory_floor.md`, `app/src/guard/sexual_content.test.ts`). |
| TRAIGA. No intentional unlawful discrimination or infringement of constitutional rights | The mentor makes no decision about a person (`app/src/content/legal/ai.md`). |
| TRAIGA s.552.051. Disclosure by a government agency | Does not apply. It binds agencies only. A school using the app has the disclosure in the first message and on every answer (`app/src/features/app/useAppMentor.ts`, `app/src/features/mentor/MentorPanel.tsx`). |
| TRAIGA s.552.103. Answer a civil investigative demand | The [model cards](model-cards/), the bills of materials ([`ai-bom.cdx.json`](ai-bom.cdx.json), [`ai-bom.spdx.json`](ai-bom.spdx.json)) and [`nist-ai-rmf.md`](nist-ai-rmf.md) hold the purpose, limits and safeguards it asks for. |
| Texas Data Privacy and Security Act | Does not apply. We are a small business and process no personal data. |
| SCOPE Act (HB 18) | Does not apply. The app has no social features. |
| App Store Accountability Act (SB 2420) | Does not apply. Desktop only, and no app store build. |
