/**
 * The pack-declared TOOLCHAIN — the seam that lets a pack bring its own compile/run environment
 * instead of the shell baking in Rust.
 *
 * A pack declares its toolchain the same way it already declares its `embedder` and `tutor` scope:
 * the pack DECLARES, the shell PROBES the host, MATCHES, and GATES behavior, falling to a floor when
 * it can't be fulfilled. The declaration carries everything the generic shell needs to drive it — the
 * command grammar, how the sandbox invokes it, the entry file, the workspace scaffold, and the event
 * verbs its commands emit — so no toolchain-specific logic lives in the shell code.
 *
 * `kind: "none"` (PrismPath) means a reading/mentor/quiz pack with no compile loop: no commands, no
 * entry file — the shell simply shows no toolchain surface. This module is pure types + helpers;
 * consumption is wired in later stages (useTerminal, observedEvents, the native runner).
 */

/** How a delivered toolchain command maps to observable event verbs (see cargoOutcomeEvents). */
export interface ToolchainCommandEvents {
  /** Emitted FIRST on a re-run so a `read_error → retry → outcome` two-hop lands in one delivery. */
  rerun?: string;
  passed?: string;
  failed?: string;
  /** A single-outcome verb (e.g. `cargo_add_ok`) for commands without a pass/fail split. */
  ok?: string;
  /**
   * Exit 0 is not always the intended result: a PrismPath `run` can exit 0 while the flow stopped
   * "stuck" rather than reaching its terminal. When a command declares `success_pattern` and the
   * process exits 0 but its stdout does NOT match it, the outcome is `incomplete`, never `passed`, so
   * a lesson step that requires the flow to reach its expected terminal does not advance on a stuck run.
   */
  incomplete?: string;
}

/** One command the toolchain offers in the terminal (e.g. `check`, `run`, `test`). */
export interface ToolchainCommand {
  /** The subcommand the learner types / a button runs, e.g. "check". */
  name: string;
  /** argv template for the toolchain binary, e.g. ["check"] or ["-m", "py_compile", "main.py"]. */
  argv: string[];
  /** The binary program to execute for this command, if different from the toolchain's main `binary`. */
  program?: string;
  /** Whether extra positional args after the subcommand pass through (cargo run/test). */
  passthrough_args?: boolean;
  /**
   * Options allowed BEFORE `--`, by exact spelling: a `switch` stands alone, a `value` flag takes the
   * next argument (`-p qc-core`). Undeclared options are refused by the backend runner, which is the
   * enforcement point; this mirror exists so the terminal can list what a command accepts.
   */
  flags?: Record<string, "switch" | "value">;
  /**
   * A compile step run first under its own budget (e.g. `["build"]` before `run`), inheriting only the
   * declared flags, so the command itself keeps a tight budget for the learner's program.
   */
  prepare?: { argv: string[]; limits?: ToolchainCommand["limits"]; skip_with_flags?: string[] };
  /** Requested resource budget; the backend clamps it to the shell's ceilings. Absent = tight default. */
  limits?: {
    wall_secs?: number;
    cpu_secs?: number;
    address_space_mb?: number;
    file_mb?: number;
    /** What the run may leave in the workspace, all files together, in MiB (the native `CommandLimits.disk_mb`). */
    disk_mb?: number;
    /** How much of each of stdout and stderr is kept, in KiB, never below the default (`CommandLimits.output_kb`). */
    output_kb?: number;
  };
  /**
   * A regex the command's stdout must match, in addition to exit 0, for a `passed` outcome. Absent ⇒
   * exit 0 is a pass (the usual case). Present ⇒ "process exited successfully" and "reached the
   * expected terminal result" are distinguished (see ToolchainCommandEvents.incomplete).
   */
  success_pattern?: string;
  /**
   * A multiline regex over stdout with ONE capture group naming a result the learner achieved — e.g.
   * a named acceptance test: `^test (?:\S+::)?(gate_\w+) \.\.\. ok$`. Each match emits
   * `<passed>@<capture>`, so a lesson can require that SPECIFIC gate passed, however the learner
   * invoked the command (filtered or not). A named gate that passed is recorded even when an
   * unrelated test in the same run failed; a lesson that needs everything green gates on `passed`.
   */
  stdout_artifacts?: string;
  /**
   * The failing twin of `stdout_artifacts`: a multiline regex with ONE capture group naming a result that
   * FAILED, e.g. one unittest test: `^(test_\w+) \([\w.]+\) \.\.\. (?:FAIL|ERROR)$`. Each match emits
   * `<failed>@<capture>`, so a lesson can wait for the learner's OWN new test to fail first (red-first), and
   * that named failure, not the run's bare failure, moves the step.
   */
  failed_artifacts?: string;
  /**
   * Where the command writes its results: `stdout` (the default; `cargo test`) or `both`. Python's
   * `unittest -v` writes its per-test lines to stderr, so a pack that gates on them declares `both`,
   * and `success_pattern` and `stdout_artifacts` then read stdout and stderr together.
   */
  results_stream?: "stdout" | "both";
  /**
   * The leading arguments this command answers to when it is typed as its `program` (`python -m
   * unittest` is the `test` command, `python triage.py` the `run` command). The most specific match
   * wins; a command without `match_args` is the program's catch-all. They are not repeated in the
   * arguments passed on, because `argv` already carries them.
   */
  match_args?: string[];
  /** Other names the learner may type for `program` (`python3` for `python`). */
  aliases?: string[];
  /** The argv the native side runs instead of `argv` when the command is typed with no arguments (`python`
   *  alone opens the interpreter: `-i -u` over the terminal's pipe). Carried; read natively. */
  bare_argv?: string[];
  /** The command's programs may use TCP on the learner's loopback ports (7870 to 7899): servers and their
   *  clients in lessons and tests. Carried; read natively when the run is sandboxed. */
  loopback?: boolean;
  /** `background`: the command's processes run behind the learner's (nice 10, idle disk class), for work nobody waits
   *  on, such as the code map's index after a save. Carried; read natively. */
  priority?: "background" | "normal";
  /** Environment for this command alone, resolved like the run's (`${root}`, `${vendor}`, `${ws}`): a tool the
   *  pack ships for itself goes on its own PYTHONPATH without reaching the learner's programs. */
  env?: Record<string, string>;
  events: ToolchainCommandEvents;
}

/**
 * Which declared command a typed line runs, and the arguments it passes on. Three ways to match, most
 * specific first: the toolchain binary with the command's name as its subcommand (`cargo test`); the
 * command's own program, or an alias of it, followed by its `match_args` (`python -m unittest`), the
 * longest `match_args` winning; and, for a toolchain with no binary, the command's name alone.
 */
export function matchToolchainCommand(
  commands: readonly ToolchainCommand[],
  binary: string | undefined,
  parts: readonly string[],
): { spec: ToolchainCommand; args: string[] } | null {
  const [main, ...rest] = parts;
  if (!main) return null;
  if (binary && main === binary) {
    const bySub = commands.find((c) => c.name === rest[0] && !c.program);
    if (bySub) return { spec: bySub, args: rest.slice(1) };
  }
  let best: { spec: ToolchainCommand; args: string[]; len: number } | null = null;
  for (const c of commands) {
    if (!c.program || (main !== c.program && !(c.aliases ?? []).includes(main))) continue;
    const m = c.match_args ?? [];
    if (!m.every((a, i) => rest[i] === a)) continue;
    if (!best || m.length > best.len) best = { spec: c, args: rest.slice(m.length), len: m.length };
  }
  if (best) return { spec: best.spec, args: best.args };
  if (!binary) {
    const byName = commands.find((c) => c.name === main);
    if (byName) return { spec: byName, args: rest };
  }
  return null;
}

/** How the sandbox invokes the toolchain — env + extra read-only binds the toolchain needs. */
export interface ToolchainRunSpec {
  env?: Record<string, string>;
  learner_env?: Record<string, string[]>;
  /** Extra read-only binds (a bundled toolchain root, a vendored-deps dir). */
  ro_binds?: string[];
  // No `offline` field: every run is offline because the sandbox never grants network. A manifest
  // that still writes `offline: true` is accepted and the value ignored.
}

export interface ToolchainManifest {
  /** "none" | "rust" | "python" | … — a label; the shell's behavior comes from the fields below. */
  kind: string;
  /** Pinned identity, e.g. "rust-1.97.0", "cpython-3.12.7". */
  id?: string;
  diagnostics_format?: "rustc" | string;
  /** Supported value: "jm-checkpoint/1". Enables breakpoint/checkpoint debugging. */
  checkpoints?: "jm-checkpoint/1" | string;
  /** Supported value: "lldb-dap". Enables step debugging. */
  debugger?: "lldb-dap" | string;
  /** Content-addressed bundle sha256 — the sign-off. Absent for `none`/host-fulfilled toolchains. */
  hash?: string;
  /**
   * Provenance, for the honest-posture surfaces (#34). `source_url` is where the toolchain comes
   * from — the official install page a `host`-mode learner is pointed at, and what an all-in bundle
   * discloses. `min_version` is the floor the pack's lessons actually need (Rust edition-2024 ⇒
   * "1.85.0"); the version check warns, never blocks, when the resolved toolchain is older.
   * `sha256` is the OFFICIAL upstream artifact digest per target triple — a security-conscious buyer
   * verifies the bundled bytes against it (distinct from `hash`, which signs the whole bundle). Two
   * shapes, as the native `Sha256Spec`: a map of triple to digest for per-triple bundles (rust), or one
   * digest string for a single-artifact toolchain (the PrismPath wheel).
   */
  source_url?: string;
  min_version?: string;
  sha256?: string | Record<string, string>;
  /** Bundled-in-pack (content-addressed) or host-provided. Default: host. */
  fulfill?: "bundled" | "host";
  /** Pack-relative dir holding the per-triple toolchain bytes, for `fulfill: "bundled"`. */
  bundle_dir?: string;
  /** The toolchain binary the sandbox runs, e.g. "cargo" | "python3". */
  binary?: string;
  /** Generalizes src/main.rs — the file a learner edits and runs. */
  entry_file?: string;
  /** The observable event fired when `entry_file` is opened (rust: "main_rs_opened"). */
  entry_event?: string;
  /**
   * What a fresh workspace is scaffolded with (rust: Cargo.toml+main.rs; python: main.py). `content`
   * may reference `${root}`/`${vendor}`/`${ws}`; a file whose placeholders can't resolve is skipped.
   * `overwrite` rewrites on every scaffold (app-owned plumbing whose bytes track the install
   * location); the default is create-once, so learner-authored files are never clobbered.
   */
  workspace_scaffold?: { path: string; content: string; overwrite?: boolean }[];
  /**
   * The layout the workspace follows (e.g. "portfolio-1"). A change moves the learner's existing files
   * to `archive/` before the new scaffold is written, so a layout change never loses work.
   */
  workspace_layout?: string;
  /** The terminal command grammar this toolchain offers. Empty/absent ⇒ no compile loop. */
  commands?: ToolchainCommand[];
  /** How the sandbox invokes the toolchain. */
  run?: ToolchainRunSpec;
  /** Extra event verbs beyond the command events (e.g. setup/version verbs), for the vocabulary union. */
  events?: string[];
  /**
   * How the commands are confined. Absent means "confined", the full sandbox. "host" runs the pack's programs
   * directly on the computer; the backend honors it only for a pack that declares it in its own manifest.
   */
  sandbox?: { mode: "confined" | "host" };
}

/** What the app says, always, while the open pack runs the learner's programs without the sandbox. */
export const HOST_MODE_NOTICE = "This pack runs your programs directly on this computer, without the sandbox.";

/** Whether the toolchain runs without the sandbox (its manifest declares `sandbox.mode` "host"). */
export function runsInHostMode(toolchain?: ToolchainManifest | null): boolean {
  return toolchain?.sandbox?.mode === "host";
}

/**
 * The active pack's toolchain, or null for a bare shell / a pack that declares none. Null is the
 * toolchain-free path: no compile loop, no toolchain terminal grammar — the harm/mentor/quiz layers
 * are unaffected (they never depended on a toolchain).
 */
export function toolchainFrom(raw: ToolchainManifest | null | undefined): ToolchainManifest | null {
  if (!raw || !raw.kind || raw.kind === "none") return null;
  return raw;
}

/**
 * The toolchain the shell should drive for a pack, or null for no compile surface. The single place
 * the shell answers "which compile loop is active", so grammar, event mapping, and the entry file
 * all read one source. Three cases, deliberately distinct:
 *   - `kind: "none"`: an EXPLICIT opt-out → null, no terminal compile grammar at all.
 *   - a real declaration (bundled Rust in rust-book, host Python in PrismPath): that declaration.
 *   - no pack / no declaration → null. The shell names NO default language: an absent toolchain is
 *     an empty workspace and a disabled terminal, not a rust one. (rust-book and PrismPath both
 *     declare their own, so neither is affected.)
 */
export function activeToolchain(raw: ToolchainManifest | null | undefined): ToolchainManifest | null {
  if (raw && raw.kind === "none") return null;
  return toolchainFrom(raw);
}

/** The command matching `name` in a toolchain's grammar, or undefined — the frontend's gate. */
export function toolchainCommand(spec: ToolchainManifest, name: string): ToolchainCommand | undefined {
  return (spec.commands ?? []).find((c) => c.name === name);
}

/**
 * Every observable-event verb a toolchain emits — the set the validator and runtime must UNION into
 * the accepted vocabulary so a lesson may await a pack's toolchain outcomes (mirrors how the
 * `*_detour` exemption lets a pack name its own suggestion events). Deduped, stable.
 */
export function toolchainEvents(raw: ToolchainManifest | null | undefined): string[] {
  if (!raw) return [];
  const out = new Set<string>();
  if (raw.entry_event) out.add(raw.entry_event);
  for (const c of raw.commands ?? []) {
    for (const v of Object.values(c.events)) if (v) out.add(v);
  }
  for (const e of raw.events ?? []) out.add(e);
  return [...out];
}
