import { describe, it, expect } from "vitest";
import { parse, eventTarget } from "../prismpath/prismpath.mjs";
import type { FlowGraph } from "../prismpath/prismpath.mjs";
import flowText from "./__fixtures__/guided_path.md?raw";
// The installation lesson is PACK data — loaded via glob so a pack-less shell checkout
// (the acid test) skips the ritual suite instead of failing to import.
const installationLessons = import.meta.glob<string>("../../public/packs/rust-book/lessons/ch01-01-installation.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
const installationFlow = Object.values(installationLessons)[0];
import { OBSERVABLE_EVENTS, toolchainOutcomeEvents, observableEventsFor, deliverAll } from "./observedEvents";
import type { ToolchainManifest } from "./toolchain";
import { cargoOutcomeEvents } from "./__fixtures__/rustToolchain";
import componentSources from "../a11y/component-sources";
import appFileSrc from "../App.tsx?raw";
import useAppGuidedFlowSrc from "../features/app/useAppGuidedFlow.ts?raw";
import useAppTerminalSrc from "../features/app/useAppTerminal.ts?raw";
const appSrc = appFileSrc + "\n" + useAppGuidedFlowSrc + "\n" + useAppTerminalSrc;
import useTerminalFeatureSrc from "../features/terminal/useTerminal.ts?raw";
import terminalRunnerSrc from "../features/terminal/terminalRunner.ts?raw";
const useTerminalSrc = useTerminalFeatureSrc + "\n" + terminalRunnerSrc;
import useMentorSrc from "../features/mentor/useMentor.ts?raw";

/**
 * The observable-event contract: flow events come from real outcomes, and from nothing else.
 *
 * The routing tests drive the REAL vendored kernel over the real lesson document — the same pair
 * the app runs — because the property under test is "one finished cargo command moves the lesson
 * where the lesson says it moves", and restating the transitions here would test the restatement.
 *
 * The source pins at the bottom hold the demolition: the tick-to-advance path (`updateGuidedStep`)
 * let a checkbox emit whatever the current step awaited, so every flow_step record downstream was
 * a self-report. These pins are the same trade as markup.test.ts — source analysis, not a
 * rendered tree — so they catch the cheap regression (the identifier coming back), not every
 * conceivable disguise.
 */

/** An emitter with the same position-tracking shape useGuidedFlow gives deliverAll. */
function kernelEmitter(graph: FlowGraph, startAt: string) {
  let position = startAt;
  return {
    emit: async (event: string): Promise<string | null> => {
      const next = eventTarget(graph, position, event);
      if (!next) return null;
      position = next;
      return next;
    },
    at: () => position,
  };
}

describe("cargoOutcomeEvents", () => {
  it("maps each cargo subcommand outcome to its truthful events", () => {
    expect(cargoOutcomeEvents("check", true)).toEqual(["cargo_check_rerun", "cargo_check_passed"]);
    expect(cargoOutcomeEvents("check", false)).toEqual(["cargo_check_rerun", "cargo_check_failed"]);
    expect(cargoOutcomeEvents("run", true)).toEqual(["cargo_run_rerun", "cargo_run_passed"]);
    expect(cargoOutcomeEvents("run", false)).toEqual(["cargo_run_rerun", "cargo_run_failed"]);
    expect(cargoOutcomeEvents("test", true)).toEqual(["cargo_test_rerun", "cargo_test_passed"]);
    expect(cargoOutcomeEvents("test", false)).toEqual(["cargo_test_rerun", "cargo_test_failed"]);
  });

  it("produces nothing for a subcommand no lesson can await", () => {
    expect(cargoOutcomeEvents("bench", true)).toEqual([]);
  });

  it("add reports its outcome without a rerun two-hop", () => {
    // Retrying an add IS another add — there is no error-reading loop to route through.
    expect(cargoOutcomeEvents("add", true)).toEqual(["cargo_add_ok"]);
    expect(cargoOutcomeEvents("add", false)).toEqual(["cargo_add_failed"]);
  });

  it("build gets the same rerun-first shape as check/run/test", () => {
    // Servers and other never-exiting programs gate on the BUILD — the artifact the learner
    // would run outside the sandbox — so build outcomes must be flow events too.
    expect(cargoOutcomeEvents("build", true)).toEqual(["cargo_build_rerun", "cargo_build_passed"]);
    expect(cargoOutcomeEvents("build", false)).toEqual(["cargo_build_rerun", "cargo_build_failed"]);
  });

  it("emits only vocabulary events", () => {
    for (const sub of ["check", "build", "run", "test", "add"]) {
      for (const ok of [true, false]) {
        for (const event of cargoOutcomeEvents(sub, ok)) {
          expect(OBSERVABLE_EVENTS).toContain(event);
        }
      }
    }
  });
});

describe("toolchainOutcomeEvents — outcomes read from a pack's declared event map", () => {
  const python: ToolchainManifest = {
    kind: "python",
    binary: "python3",
    commands: [
      {
        name: "run",
        argv: ["main.py"],
        events: {
          rerun: "python_run_rerun",
          passed: "python_run_passed",
          failed: "python_run_failed",
        },
      },
      {
        name: "check",
        argv: ["-m", "py_compile", "main.py"],
        events: { ok: "python_check_ok", failed: "python_check_failed" },
      },
    ],
  };

  it("delivers rerun-first, then the pass/fail outcome — a pack's own verbs", () => {
    expect(toolchainOutcomeEvents(python, "run", true)).toEqual(["python_run_rerun", "python_run_passed"]);
    expect(toolchainOutcomeEvents(python, "run", false)).toEqual(["python_run_rerun", "python_run_failed"]);
  });

  it("a single-outcome command (ok/failed) reports the outcome alone", () => {
    expect(toolchainOutcomeEvents(python, "check", true)).toEqual(["python_check_ok"]);
    expect(toolchainOutcomeEvents(python, "check", false)).toEqual(["python_check_failed"]);
  });

  it("an undeclared command yields nothing to await", () => {
    expect(toolchainOutcomeEvents(python, "bench", true)).toEqual([]);
  });
});

describe("observableEventsFor — the emitter/validator union", () => {
  it("adds a pack's toolchain verbs to the agnostic core, deduped", () => {
    const python: ToolchainManifest = {
      kind: "python",
      entry_event: "python_file_opened",
      commands: [
        {
          name: "run",
          argv: ["main.py"],
          events: { passed: "python_run_passed", failed: "python_run_failed" },
        },
      ],
      events: ["python_version_checked"],
    };
    const vocab = observableEventsFor(python);
    for (const core of ["mentor_replied", "quiz_graded", "flow_ran"]) {
      expect(vocab).toContain(core);
    }
    for (const v of ["python_file_opened", "python_run_passed", "python_run_failed", "python_version_checked"]) {
      expect(vocab).toContain(v);
    }
    expect(new Set(vocab).size).toBe(vocab.length);
  });

  it("is exactly the core vocabulary for a toolchain-free pack", () => {
    expect(observableEventsFor(null)).toBe(OBSERVABLE_EVENTS);
  });
});

describe("delivering real cargo outcomes to the real lesson", () => {
  const graph = parse(flowText) as FlowGraph;

  it("a passing check at the compile step advances to the mentor step", async () => {
    const flow = kernelEmitter(graph, "compiler_check");
    const advanced = await deliverAll(flow.emit, cargoOutcomeEvents("check", true));
    // The rerun event does not apply at compiler_check; the kernel ignores it and the outcome
    // lands. Exactly one advance, so exactly one flow_step record.
    expect(advanced).toEqual(["ask_mentor"]);
    expect(flow.at()).toBe("ask_mentor");
  });

  it("a failing check at the compile step routes into the error-reading step", async () => {
    const flow = kernelEmitter(graph, "compiler_check");
    const advanced = await deliverAll(flow.emit, cargoOutcomeEvents("check", false));
    expect(advanced).toEqual(["read_error"]);
    expect(flow.at()).toBe("read_error");
  });

  it("re-checking from the error step is the two-hop: back to the check, then the outcome", async () => {
    const flow = kernelEmitter(graph, "read_error");
    const advanced = await deliverAll(flow.emit, cargoOutcomeEvents("check", true));
    // rerun-first ordering is what makes this a single delivery: the rerun re-enters
    // compiler_check, and the outcome applies from there.
    expect(advanced).toEqual(["compiler_check", "ask_mentor"]);
    expect(flow.at()).toBe("ask_mentor");
  });

  it("a still-failing re-check loops back to the error step", async () => {
    const flow = kernelEmitter(graph, "read_error");
    const advanced = await deliverAll(flow.emit, cargoOutcomeEvents("check", false));
    expect(advanced).toEqual(["compiler_check", "read_error"]);
    expect(flow.at()).toBe("read_error");
  });

  it("a stray cargo outcome before the file is opened advances nothing", async () => {
    const flow = kernelEmitter(graph, "inspect_main");
    for (const ok of [true, false]) {
      const advanced = await deliverAll(flow.emit, cargoOutcomeEvents("check", ok));
      expect(advanced).toEqual([]);
    }
    expect(flow.at()).toBe("inspect_main");
  });
});

describe("the event vocabulary", () => {
  it("is non-empty and duplicate-free", () => {
    expect(OBSERVABLE_EVENTS.length).toBeGreaterThan(0);
    expect(new Set(OBSERVABLE_EVENTS).size).toBe(OBSERVABLE_EVENTS.length);
  });

  it("covers every event the shipped lesson awaits", () => {
    // A lesson awaiting an event outside the vocabulary is awaiting something no code path can
    // truthfully emit — the step would be unreachable by observation.
    const graph = parse(flowText) as FlowGraph;
    for (const node of Object.values(graph.nodes)) {
      for (const [, condition] of node.edges) {
        const event = condition.replace(/^on event\s+/, "");
        expect(OBSERVABLE_EVENTS).toContain(event);
      }
    }
  });
});

describe.skipIf(!installationFlow)("the installation ritual", () => {
  const graph = installationFlow
    ? (parse(installationFlow) as FlowGraph)
    : ({ nodes: {}, start: "", name: "" } as unknown as FlowGraph);

  it("the terminal's setup sequence walks the lesson to completion", async () => {
    // The exact events useTerminal emits for the install rehearsal and both version checks, then the
    // lesson's question set: the same commands a fresh machine needs, and a check on what each is for.
    const flow = kernelEmitter(graph, graph.start);
    const advanced = await deliverAll(flow.emit, [
      "rustup_install_invoked",
      "rustc_version_checked",
      "cargo_version_checked",
      "quiz_set_complete",
    ]);
    expect(advanced).toEqual(["check_rustc", "check_cargo", "quiz", "complete"]);
  });

  it("a learner who skips the rehearsal is never asked to repeat a check", async () => {
    // Each real check moves the lesson past the step it satisfies, so skipping the rehearsal (or the
    // rustc check) costs nothing and no command has to be typed twice.
    const flow = kernelEmitter(graph, graph.start);
    expect(await flow.emit("rustc_version_checked")).toBe("check_cargo");
    expect(await flow.emit("cargo_version_checked")).toBe("quiz");
    const fromRustc = kernelEmitter(graph, "check_rustc");
    expect(await fromRustc.emit("cargo_version_checked")).toBe("quiz");
  });

  it("the terminal emits every setup event the lesson awaits", () => {
    // Source pin on the thin mapping the kernel cannot see: each walkthrough command must call
    // onSetupEvent with the vocabulary name the lesson keys on.
    for (const event of ["rustup_install_invoked", "rustc_version_checked", "cargo_version_checked"]) {
      expect(OBSERVABLE_EVENTS).toContain(event);
      expect(useTerminalSrc).toContain(`"${event}"`);
    }
  });
});

describe("the tick-to-advance path stays demolished", () => {
  it("no component or the app shell references updateGuidedStep", () => {
    for (const [file, src] of Object.entries(componentSources)) {
      expect(src, `${file} resurrects updateGuidedStep`).not.toContain("updateGuidedStep");
    }
    expect(appSrc).not.toContain("updateGuidedStep");
  });

  it("the terminal reports real outcomes and has no hardcoded step ids", () => {
    expect(useTerminalSrc).toContain("onCargoOutcome");
    // The dead ids ("step1"…"step3") pointed at steps that never existed in the flow — the bug
    // that left real cargo outcomes advancing nothing.
    expect(useTerminalSrc).not.toMatch(/"step[0-9]+"/);
  });

  it("only the real toolchain's verdict enters the ledger as compile evidence", () => {
    // The inversion this pins against: the browser simulation used to record compile_ok /
    // compile_failed while the real cargo outcome recorded nothing.
    expect(appSrc).toContain('recordWork(success ? "compile_ok" : "compile_failed"');
    expect(appSrc, "the simulated compile records again").not.toContain("noteResult");
  });

  it("the mentor reply callback has exactly one call site (the success path)", () => {
    const calls = useMentorSrc.match(/onMentorReplied\?\.\(\)/g) ?? [];
    expect(calls).toHaveLength(1);
  });
});

/**
 * Artifact- and result-correlated completion (review round 3): a completion event identifies the
 * file and the actual result, so a lesson advances only on the specific invocation it requires — not on
 * an unrelated flow, and not on a process that exited 0 without reaching its terminal.
 */
describe("completion events correlate the artifact and the result", () => {
  const spec: ToolchainManifest = {
    kind: "python",
    files: { corpus: "corpus.json" },
    commands: [
      {
        name: "run",
        argv: ["-m", "prismpath", "run"],
        passthrough_args: true,
        success_pattern: "Stopped Reason:\\s*terminal",
        events: {
          rerun: "prismpath_run_rerun",
          passed: "prismpath_run_passed",
          failed: "prismpath_run_failed",
          incomplete: "prismpath_run_incomplete",
        },
      },
    ],
  } as unknown as ToolchainManifest;

  const TERMINAL = "Path: ['triage', 'shelve']\nStopped Reason: terminal\n";
  const STUCK = "Path: ['classify']\nStopped Reason: stuck\n";

  it("a clean run of a file emits the bare AND the artifact-qualified passed event", () => {
    const events = toolchainOutcomeEvents(spec, "run", true, {
      args: ["intake.md"],
      stdout: TERMINAL,
    });
    expect(events).toContain("prismpath_run_passed");
    expect(events).toContain("prismpath_run_passed@intake.md");
  });

  it("running an UNRELATED flow does not satisfy a step that requires another file", () => {
    const events = toolchainOutcomeEvents(spec, "run", true, {
      args: ["other.md"],
      stdout: TERMINAL,
    });
    // A capstone step gated on `prismpath_run_passed@chargeback.md` must not be completed by this.
    expect(events).not.toContain("prismpath_run_passed@chargeback.md");
    expect(events).toContain("prismpath_run_passed@other.md");
  });

  it("the file is named as a lesson names it, whatever the shell's completion typed", () => {
    for (const typed of ["./intake.md", ".\\intake.md", "flows\\intake.md"]) {
      const events = toolchainOutcomeEvents(spec, "run", true, { args: [typed], stdout: TERMINAL });
      expect(events).toContain(
        typed.startsWith("flows") ? "prismpath_run_passed@flows/intake.md" : "prismpath_run_passed@intake.md",
      );
    }
  });

  it("a run that exits 0 but stopped STUCK is incomplete, never passed", () => {
    const events = toolchainOutcomeEvents(spec, "run", true, {
      args: ["chargeback.md"],
      stdout: STUCK,
    });
    expect(events).not.toContain("prismpath_run_passed");
    expect(events).not.toContain("prismpath_run_passed@chargeback.md");
    expect(events).toContain("prismpath_run_incomplete");
    expect(events).toContain("prismpath_run_incomplete@chargeback.md");
  });

  it("a command with no success_pattern still treats exit 0 as passed (back-compat)", () => {
    const plain: ToolchainManifest = {
      kind: "python",
      files: { corpus: "corpus.json" },
      commands: [
        {
          name: "portable",
          argv: ["-m", "prismpath", "portable"],
          passthrough_args: true,
          events: { passed: "prismpath_portable_p0", failed: "prismpath_portable_notp0" },
        },
      ],
    } as unknown as ToolchainManifest;
    const events = toolchainOutcomeEvents(plain, "portable", true, {
      args: ["intake.md"],
    });
    expect(events).toContain("prismpath_portable_p0");
    expect(events).toContain("prismpath_portable_p0@intake.md");
  });
});

/**
 * Code gates (a stakeholder's acceptance test the learner's code must pass). Fixtures are REAL cargo
 * 1.97 output. Two traps: a filter that matches no test exits 0 ("0 passed"), and the gate must be
 * identified by name however the learner invoked `cargo test`.
 */
describe("code gates read the gate's own result from cargo test output", () => {
  const spec = {
    kind: "rust",
    files: { corpus: "corpus.json" },
    commands: [
      {
        name: "test",
        argv: ["test"],
        passthrough_args: true,
        success_pattern: "test result: ok\\. [1-9]",
        stdout_artifacts: "^test (?:\\S+::)?(gate_\\w+) \\.\\.\\. ok$",
        events: {
          rerun: "cargo_test_rerun",
          passed: "cargo_test_passed",
          failed: "cargo_test_failed",
          incomplete: "cargo_test_incomplete",
        },
      },
    ],
  } as unknown as ToolchainManifest;

  const NO_MATCH =
    "running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n" +
    "running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 2 filtered out; finished in 0.00s\n";
  const ONE_GATE =
    "running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n" +
    "running 1 test\ntest gate_ch04_charge_threshold ... ok\n\n" +
    "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 1 filtered out; finished in 0.00s\n";
  const ONE_FAILS =
    "running 2 tests\ntest gate_ch04_charge_threshold ... ok\ntest gate_ch04_not_yet ... FAILED\n\n" +
    "test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n";

  it("a filter that matched no test (exit 0, 0 passed) is incomplete, never passed", () => {
    const ev = toolchainOutcomeEvents(spec, "test", true, { args: ["nosuchgate"], stdout: NO_MATCH });
    expect(ev).not.toContain("cargo_test_passed");
    expect(ev).toContain("cargo_test_incomplete");
    expect(ev.some((e) => e.startsWith("cargo_test_passed@gate_"))).toBe(false);
  });

  it("a passing gate is identified by name", () => {
    const ev = toolchainOutcomeEvents(spec, "test", true, { args: ["gate_ch04_charge"], stdout: ONE_GATE });
    expect(ev).toContain("cargo_test_passed");
    expect(ev).toContain("cargo_test_passed@gate_ch04_charge_threshold");
  });

  it("names only the gates that passed, even when the run as a whole failed", () => {
    const ev = toolchainOutcomeEvents(spec, "test", false, { args: [], stdout: ONE_FAILS });
    expect(ev).toContain("cargo_test_failed");
    expect(ev).not.toContain("cargo_test_passed");
    expect(ev).toContain("cargo_test_passed@gate_ch04_charge_threshold");
    expect(ev).not.toContain("cargo_test_passed@gate_ch04_not_yet");
  });

  it("a module-scoped unit test gate is named without its module path", () => {
    const ev = toolchainOutcomeEvents(spec, "test", true, {
      stdout: "test billing::tests::gate_ch05_invoice ... ok\n\ntest result: ok. 1 passed; 0 failed\n",
    });
    expect(ev).toContain("cargo_test_passed@gate_ch05_invoice");
  });
});
