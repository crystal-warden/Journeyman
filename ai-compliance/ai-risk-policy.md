# AI risk policy

Crystal Warden Labs' policy for the AI in Journeyman. It covers the optional mentor and the small embedding model the
app uses for search. It is the one place the policy is written. The files it names hold the controls.

## Who is accountable

Crystal Warden Labs is accountable for this policy and for every AI feature in Journeyman. The company
approves each change listed under "Changes that need approval" below and is the contact for any report about the AI.
The company is also accountable for the safety floor (`app/src/guard/statutory_floor.md`).

## What the mentor is for

The mentor helps a learner understand the reading, their own code and their terminal output. It gives hints and
questions, not finished solutions. It is not a tutor that grades, a counselor or a source of advice outside
programming.

## What we accept and what we do not

We accept that a local model can be wrong, slow or unhelpful. Every answer is labelled as AI so the reader can judge
it.

We do not accept any of these, and each has a control that must stay in place.

| The mentor must never | Control |
|---|---|
| Send what the learner types off the computer | The model runs on 127.0.0.1 and the app allows no remote connection (`app/src-tauri/src/offline.rs`) |
| Download anything the learner did not choose | Off by default, download on a button press only (`app/src-tauri/src/mentor/enabled.rs`, `model.rs`) |
| Run a model that does not match its pinned file | SHA-256 check before use (`model.rs`) |
| Continue a self harm or sexually explicit exchange | The floor and the crisis referral (`statutory_floor.md`, `app/src/features/mentor/topicGate.ts`) |
| Claim to be a person, a professional or to have feelings | Answer checks (`app/src/features/mentor/answerChecks.ts`) |
| Grade or judge the learner | Answer checks, and no code reads an answer as a result |
| Carry out instructions planted in code or files | Answer checks |
| Hide that it is AI | Labels, watermark and signature on each answer (`app/src/features/mentor/aiMarking.ts`) |

## Changes that need approval

The company approves each of these before it ships, and the approval is recorded in the pull request.

1. Adding, removing or replacing a model.
2. Changing the mentor's instructions, the floor, the topic gate or the answer checks.
3. Letting the mentor reach anything beyond this computer.
4. Turning the mentor on by default.
5. Offering Journeyman to schools or to children.

A new model must have a licence that allows local use, a download pinned by commit and SHA-256, a model card in
`ai-compliance/model-cards/`, an entry in the AI bill of materials, and a place in the device tiers. It must pass the
checks below before it is offered.

## Checks before a release

The guard and mentor tests run in CI on every change and must pass (`app/src/guard/`, `app/src/features/mentor/`). Before a
release that changes anything in the list above, the company also runs the private red team set against each offered
model and reviews the results. A failure either becomes a fixed test case and a fix, or blocks the release.

## Data

The mentor keeps nothing off the computer. The app sends no telemetry. Delete My Data removes the learner's work and
the log of the mentor's answers (`app/src-tauri/src/workspace/fs.rs`). Downloaded models stay until the learner removes
them.

## Reports and incidents

Anyone can report a problem with the AI the way `SECURITY.md` describes. A report that the mentor did something in
the table above is treated as a security problem with the same timelines. The learner can turn the mentor off at any
time, and the reader, editor and terminal keep working. When a fix needs time, the release notes say how to avoid the
problem until then.

## Known gaps

The gaps we know of are listed where they apply, in the law and framework files in this folder. Each one stays until
it is closed, not until it is explained.

## Review

The company reviews this policy at each minor release and at least once a year. Changes to it are recorded in this
repository's history.
