---
name: guided_path_rust_intro
start: inspect_main
---

<!--
  Journeyman's Guided Path, authored as a PrismPath P0 flow.

  This file IS the lesson. An educator edits Markdown — headings are steps, arrows are
  transitions — the same way an analyst authors a triage flow. No React, no TypeScript, no
  rebuild: the curriculum is data.

  Every edge is deterministic (`on event …`), so the flow runs on the floor tier with no model
  and no embeddings. That is not a limitation worked around; it is the P0 tier's design point,
  and `portabilityViolations()` enforces it mechanically — a semantic edge added here makes the
  kernel refuse the flow rather than silently requiring a GPU.

  Events are emitted by the app: opening a file, a cargo run finishing, the mentor replying.
  They are the terminal/editor signals the old hand-coded checklist already had; here they are
  declared instead of buried in component state.
-->

## inspect_main

**Step 1 — Inspect the main function.**

Open `src/main.rs` and find `fn main()`. This is where every Rust program starts: the compiler
looks for exactly this signature to know what to run first.

-> compiler_check: on event main_rs_opened

## compiler_check

**Step 2 — Ask the compiler.**

Run `cargo check` (or press _Run / Compile Check_). `cargo check` type-checks without producing
a binary, so it is the fastest way to ask Rust whether your code is valid.

-> ask_mentor: on event cargo_check_passed
-> read_error: on event cargo_check_failed

## read_error

**The compiler found a problem — good.**

Rust's errors are a teaching tool, not a scolding. Read the `error[EXXXX]` code and the `help:`
line beneath it, fix the issue, and check again. Looping here is expected; it is the core skill.

-> compiler_check: on event cargo_check_rerun

## ask_mentor

**Step 3 — Ask your local mentor.**

Ask the AI mentor about Rust's ownership rules. The mentor runs entirely on this machine — no
network, no account, and nothing you type leaves the device.

-> complete: on event mentor_replied

## complete

**Path complete.**

You have read a program, had the compiler check it, and consulted the mentor — the full loop you
will repeat for every chapter that follows.
