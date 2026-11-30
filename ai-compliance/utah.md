# Utah

How Journeyman 0.9.0 meets each Utah rule that touches the mentor. This is our own assessment as of 2026-11-27 and not
legal advice.

| Requirement | Journeyman |
|---|---|
| Utah Code 13-77-103. Disclose generative AI when asked, in a consumer transaction | Does not apply. Nothing is sold. The safe harbour is met anyway. |
| Utah Code 13-77-104. Safe harbour for disclosure at the outset and throughout | The first message says "I am an AI, not a person" before the reader types (`app/src/features/app/useAppMentor.ts`). Every answer has an "AI-generated" badge (`app/src/features/mentor/MentorPanel.tsx`), and the header chip stays in view (`app/src/components/TopBar.tsx`). |
| Utah Code 13-72a. Mental health chatbots | Does not apply. The mentor is not offered for therapy. The self harm reply says it is not a counselor or therapist (`app/src/guard/statutory_floor.md`). |
| App Store Accountability Act (SB 142) | Does not apply. Desktop only, and no app store build. |
