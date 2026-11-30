# Colorado

How Journeyman 0.9.0 meets each Colorado rule that touches the mentor. This is our own assessment as of 2026-11-27 and
not legal advice.

| Requirement | Journeyman |
|---|---|
| SB 26-189. Automated decision technology in consequential decisions | Does not apply. The exclusion for a natural language tool holds on both limbs. The mentor is used in no decision (`app/src/App.tsx`, `showLesson`, and the 0.9.0 packs have no lessons). The acceptable use policy forbids using its output in any decision about a person (`app/src/content/legal/ai.md`). |
| HB26-1263. Conversational AI services | Does not apply. The mentor is an optional feature inside a reading app and is off by default (`app/src-tauri/src/mentor/enabled.rs`). It keeps to programming (`app/src/features/mentor/topicGate.ts`) and cannot keep up sexually explicit or self harm dialogue (`app/src/guard/statutory_floor.md`). |
| HB26-1263. AI disclosure, crisis referral, no claim to be a professional | Not required, and done anyway. The first message and every answer say it is an AI (`app/src/features/app/useAppMentor.ts`, `app/src/features/mentor/MentorPanel.tsx`). The self harm reply names 988 and says the mentor is not a counselor (`statutory_floor.md`). |
| SB 24-041. Minors in the Colorado Privacy Act | Does not apply. We process no personal data. |
