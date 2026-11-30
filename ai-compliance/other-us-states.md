# Other US states, and US federal law

How Journeyman 0.9.0 meets the other state AI laws and the federal rules that touch the mentor. State statuses are as
we read them on 2026-10-22. This is our own assessment as of 2026-11-27 and not legal advice.

| Requirement | Journeyman |
|---|---|
| AI companion laws in New York (GBL art. 47), Hawaii, Georgia, Oregon and Rhode Island (S 2195) | Does not apply. The mentor keeps nothing across sessions (`app/src/features/mentor/learnerContext.ts`), is told not to talk about feelings (`BASE_PROMPT` in `app/src/features/mentor/useMentor.ts`) and keeps to programming (`app/src/features/mentor/topicGate.ts`). |
| Companion laws in Connecticut (PA 26-15) and Washington (ESHB 2225) | Does not apply. No relationship across sessions (`learnerContext.ts`). |
| Conversational AI laws in Idaho (S 1297), Iowa (SF 2417) and Nebraska (LB 525) | Does not apply. The mentor is an optional feature inside another app (`app/src-tauri/src/mentor/enabled.rs`) on a narrow topic (`topicGate.ts`). |
| Bans on AI that offers therapy in Illinois (PA 104-0054), Nevada (AB 406), Tennessee (SB 1580) and Rhode Island (S 2197) | The self harm reply refers to 988 and says the mentor is not a counselor, therapist or mental health professional (`app/src/guard/statutory_floor.md`, `app/src/features/mentor/crisisReferral.test.ts`). |
| New York S 9051-B, unsafe AI companion features | Does not apply. Not signed when we last checked. The answer checks already remove flattery, opinions and claimed roles (`app/src/features/mentor/answerChecks.ts`). |
| Maine 10 M.R.S.A. s.1500-Y. AI disclosure in trade | Does not apply. Nothing is sold. The first message says it is an AI (`app/src/features/app/useAppMentor.ts`). |
| South Carolina H 3431 and Wyoming HB 102 | Does not apply. We are below the South Carolina thresholds, and Wyoming's crimes need intent. |
| COPPA Rule | Does not apply. The app collects no personal information online and has no account. |
| FTC Act s.5. Truthful claims | "Runs on your computer" holds because the model server listens on `127.0.0.1` (`app/src-tauri/src/lib.rs`, `mentor_server_args`). With Network connection unchecked the app makes no request (`app/src-tauri/src/offline.rs`). The first message says the mentor can be wrong (`useAppMentor.ts`). |
| FERPA | Does not apply. The app holds no education records. |
