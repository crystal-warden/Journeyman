import { invoke } from "@tauri-apps/api/core";
import { type ToolchainManifest, type ToolchainCommand, matchToolchainCommand } from "../../flows/toolchain";
import { isServeCommand, parseServeCommand } from "../../hooks/serveCommand";
import { executeBuiltInCommand } from "./terminalBuiltins";
import { parseAndValidateLearnerEnv } from "../../content/terminalEnv";
import { parseCheckpoint, formatNonInteractiveCheckpoint, type Checkpoint } from "../../content/checkpoints";
import type { CapabilitiesManifest } from "../../hooks/useCapabilities";
import { noticeIfStillRunning, STILL_RUNNING_LINE } from "./terminalStatus";
import {
  parseRedirection,
  hasHeredoc,
  formatPrompt,
  resolvePathFrontend,
  OUTSIDE_WORKSPACE_MSG,
  TERMINAL_PURPOSE_MSG,
  ECHO_UNSUPPORTED_MSG,
  HEREDOC_UNSUPPORTED_MSG,
  RUSTUP_TRANSCRIPT,
  isRustupInstallLine,
} from "./terminalParsers";

export interface TerminalRunnerContext {
  toolchain: ToolchainManifest | null;
  capabilities: CapabilitiesManifest;
  codeBuffers: Record<string, string>;
  activeFile: string;
  macReadiness: { ready: boolean; missing_reason?: string } | null;
  isTauri: boolean;
  onCargoOutcome: (sub: string, args: string[], success: boolean, stdout?: string, stderr?: string) => void;
  onSetupEvent: (event: string) => void;
  runCompileCheck: (code: string, fileName: string) => { success: boolean; output: string };
  /** Before a toolchain command runs: the command, the learner's arguments, and the terminal's directory. */
  beforeToolchainRun?: (command: string, args: string[], cwd: string) => Promise<string[]>;
  portfolioCommand?: (args: string[]) => Promise<string[]>;
  onStartDebug?: (pkg?: string, binName?: string) => void;
  onWorkspaceChange?: () => void;
  setCwd: (cwd: string) => void;
  setTerminalLines: (value: string[] | ((prev: string[]) => string[])) => void;
  refreshFiles: () => void;
  appendStream: (text: string) => void;
  setPausedCheckpoint: (cp: Checkpoint | null) => void;
  runningRef: React.MutableRefObject<{ sub: string; args: string[] } | null>;
  setRunning: (r: { sub: string; args: string[] } | null) => void;
  interactiveExitResolverRef: React.MutableRefObject<((res: { success: boolean }) => void) | null>;
  stderrStateRef: React.MutableRefObject<{ lines: string[]; open: boolean }>;
  stderrProcessedCountRef: React.MutableRefObject<number>;
  runId?: string;
}

interface ToolOutput {
  success: boolean;
  stdout: string;
  stderr: string;
  code: number;
  /** The learner stopped the run (Stop, Ctrl+C): not a failure of the program. */
  stopped?: boolean;
}

interface InteractiveStart {
  started: boolean;
  prepare: ToolOutput | null;
}

/**
 * The answer to "has the program this tab started ended", installed BEFORE the start call is made. A program that ends
 * before the start call has answered (or whose reply is slow) sent its exit event to nobody when the waiter was
 * installed after the call, so the command waited for ever and its tab stayed busy after "[process exited]".
 */
function expectProgramExit(
  ctx: Pick<TerminalRunnerContext, "interactiveExitResolverRef">,
  currentCwd: string,
): Promise<{ success: boolean; newCwd: string }> {
  return new Promise((resolve) => {
    ctx.interactiveExitResolverRef.current = (res) => {
      resolve({ success: res.success, newCwd: currentCwd });
    };
  });
}

export async function executeExecutableDirect(
  ctx: TerminalRunnerContext,
  mainCommand: string,
  parts: string[],
  targetRel: string,
  currentPrompt: string,
  rawCmd: string,
  currentCwd: string,
  redirect: ReturnType<typeof parseRedirection>["redirect"],
  redirectPathRes: ReturnType<typeof resolvePathFrontend> | null,
): Promise<{ success: boolean; newCwd: string }> {
  // The active pack's toolchain goes with the run: a program built inside a host-mode pack runs as that pack's
  // commands do (the backend attests the mode against the installed manifest), and the terminal's host-mode notice,
  // which reads the same toolchain, stays true for it.
  const {
    setTerminalLines,
    onWorkspaceChange,
    stderrStateRef,
    stderrProcessedCountRef,
    setPausedCheckpoint,
    runningRef,
    setRunning,
    interactiveExitResolverRef,
  } = ctx;
  const args = parts.slice(1);
  if (redirect && redirectPathRes?.valid) {
    try {
      const res = await invoke<{ stdout: string; stderr: string; success: boolean; code: number }>(
        "run_workspace_executable_direct",
        {
          relativePath: targetRel,
          args,
          cwd: currentCwd || null,
          toolchain: ctx.toolchain,
        },
      );
      const op = redirect.append ? "append_workspace_file" : "write_workspace_file";
      await invoke(op, { relativePath: redirectPathRes.path, content: res.stdout ?? "" });
      const errLines = res.stderr ? res.stderr.split(/\r?\n/) : [];
      setTerminalLines((prev) => [...prev, `${currentPrompt} ${rawCmd.trim()}`, ...errLines, ""]);
      onWorkspaceChange?.();
      return { success: res.success, newCwd: currentCwd };
    } catch (err) {
      setTerminalLines((prev) => [...prev, `${currentPrompt} ${rawCmd.trim()}`, `error: ${err}`, ""]);
      return { success: false, newCwd: currentCwd };
    }
  }
  setTerminalLines((prev) => [...prev, `${currentPrompt} ${rawCmd.trim()}`]);
  stderrStateRef.current = { lines: [], open: false };
  stderrProcessedCountRef.current = 0;
  setPausedCheckpoint(null);
  runningRef.current = { sub: mainCommand, args };
  setRunning({ sub: mainCommand, args });
  const exited = expectProgramExit(ctx, currentCwd);
  try {
    const start = await invoke<InteractiveStart>("run_workspace_executable", {
      relativePath: targetRel,
      args,
      cwd: currentCwd || null,
      runId: ctx.runId ?? null,
      toolchain: ctx.toolchain,
    });
    if (!start.started) {
      interactiveExitResolverRef.current = null;
      runningRef.current = null;
      setRunning(null);
      setTerminalLines((prev) => [...prev, ""]);
      return { success: false, newCwd: currentCwd };
    }
    const result = await exited;
    // A program the learner built themselves (the book's `rustc main.rs` then `./main`) is observable work too.
    const ranEvent = result.success ? "program_run_ok" : "program_run_failed";
    if (ctx.toolchain?.events?.includes(ranEvent)) ctx.onSetupEvent(ranEvent);
    return result;
  } catch (err) {
    interactiveExitResolverRef.current = null;
    runningRef.current = null;
    setRunning(null);
    setTerminalLines((prev) => [...prev, `error: ${err}`, ""]);
    return { success: false, newCwd: currentCwd };
  }
}

// ------------------------------------------------- the installation walkthrough (ch01)
// The book's own setup commands, accepted verbatim so the learner rehearses the real steps.
// The rustup installer is a transcript (nothing to install here — the output says so);
// the version checks run the REAL bundled binaries in the shell.
export async function executeWalkthroughAndSpecial(
  ctx: TerminalRunnerContext,
  cmd: string,
  parts: string[],
  mainCommand: string,
  currentPrompt: string,
  currentCwd: string,
): Promise<{ handled: boolean; result: { success: boolean; newCwd: string } }> {
  const { toolchain, isTauri, setTerminalLines, onSetupEvent, portfolioCommand } = ctx;
  const setupVerbs = new Set(toolchain?.events ?? []);

  const isRustupInstall = setupVerbs.has("rustup_install_invoked") && isRustupInstallLine(cmd);
  if (isRustupInstall) {
    setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, ...RUSTUP_TRANSCRIPT, ""]);
    onSetupEvent("rustup_install_invoked");
    return { handled: true, result: { success: true, newCwd: currentCwd } };
  }
  if (
    (cmd === "rustc --version" && setupVerbs.has("rustc_version_checked")) ||
    (cmd === "cargo --version" && setupVerbs.has("cargo_version_checked"))
  ) {
    const tool = parts[0];
    if (isTauri) {
      try {
        const line = await invoke<string>("tool_version", { tool });
        setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, line, ""]);
        onSetupEvent(tool === "rustc" ? "rustc_version_checked" : "cargo_version_checked");
        return { handled: true, result: { success: true, newCwd: currentCwd } };
      } catch (err) {
        setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, `error: ${err}`, ""]);
        return { handled: true, result: { success: false, newCwd: currentCwd } };
      }
    } else {
      // Browser preview has no binaries; the line names itself a preview rather than lying.
      setTerminalLines((prev) => [
        ...prev,
        `${currentPrompt} ${cmd}`,
        `${tool} 1.97.0 (journeyman browser preview)`,
        "",
      ]);
      onSetupEvent(tool === "rustc" ? "rustc_version_checked" : "cargo_version_checked");
      return { handled: true, result: { success: true, newCwd: currentCwd } };
    }
  }
  // `python --version` names the interpreter the course runs (the pack's, or the learner's own); a pack that declares
  // `python_version_checked` moves a step on it (the Python pack's first page, 2026-10-17).
  if (setupVerbs.has("python_version_checked") && /^(python3?) (--version|-V)$/.test(cmd)) {
    let line: string;
    let ok = true;
    if (isTauri) {
      try {
        line = await invoke<string>("tool_version", { toolchain });
      } catch (err) {
        line = `error: ${err}`;
        ok = false;
      }
    } else {
      line = "Python 3.15 (journeyman browser preview)";
    }
    setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, line, ""]);
    if (ok) onSetupEvent("python_version_checked");
    return { handled: true, result: { success: ok, newCwd: currentCwd } };
  }
  if (mainCommand === "rustup" && setupVerbs.has("rustup_install_invoked")) {
    const reply =
      parts[1] === "update"
        ? ["info: checking for self-update", "  stable unchanged - rustc 1.97.0", ""]
        : parts[1] === "doc"
          ? ["The book is already open beside you — the eReader panel IS `rustup doc --book`.", ""]
          : ["rustup 1.28.2 (bundled with Journeyman)", ""];
    setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, ...reply]);
    return { handled: true, result: { success: true, newCwd: currentCwd } };
  }
  if (cmd === "portfolio" || cmd.startsWith("portfolio ")) {
    // Adopting a checkpoint hands over the course's reference code, so the commands exist in QA builds only.
    if (!portfolioCommand) {
      setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, PORTFOLIO_UNAVAILABLE, ""]);
      return { handled: true, result: { success: false, newCwd: currentCwd } };
    }
    try {
      const lines = await portfolioCommand(cmd.trim().split(/\s+/).slice(1));
      setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, ...lines, ""]);
      return { handled: true, result: { success: true, newCwd: currentCwd } };
    } catch (err) {
      setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, `error: ${err}`, ""]);
      return { handled: true, result: { success: false, newCwd: currentCwd } };
    }
  }
  // Serve mode: the learner's server runs in the FULL sandbox and a real browser reaches it, one
  // server per port, so the ch17 intake service and the ch21 portal can run together. Desktop only.
  if (isServeCommand(cmd)) {
    if (!isTauri) {
      setTerminalLines((prev) => [
        ...prev,
        `${currentPrompt} ${cmd}`,
        "serve mode needs the desktop shell — the browser preview has no sandbox.",
        "",
      ]);
      return { handled: true, result: { success: false, newCwd: currentCwd } };
    }
    const parsed = parseServeCommand(cmd);
    const call =
      parsed.kind === "start"
        ? invoke<string>("serve_workspace", { package: parsed.package, port: parsed.port })
        : parsed.kind === "stop"
          ? invoke<string>("serve_stop", { port: parsed.port })
          : parsed.kind === "status"
            ? invoke<string>("serve_status")
            : Promise.reject(parsed.message);
    try {
      const msg = await call;
      setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, ...msg.split("\n"), ""]);
      return { handled: true, result: { success: true, newCwd: currentCwd } };
    } catch (err) {
      setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, `error: ${err}`, ""]);
      return { handled: true, result: { success: false, newCwd: currentCwd } };
    }
  }
  return { handled: false, result: { success: false, newCwd: currentCwd } };
}

/**
 * How a pack command is typed, for `help`: a command with a program of its own is that program and its leading
 * arguments (`python -m unittest`), not the toolchain binary and the command's name (`python test`, which
 * once ran a file named "test"). A command with `bare_argv` also lists its bare form.
 */
/** A command as the learner types it: `python -m py_compile` (program and leading arguments), or `cargo check`. */
export function typedCommand(
  binary: string | undefined,
  c: { name: string; program?: string; match_args?: string[]; aliases?: string[] },
): string {
  // A command typed by its own name (`debug`, `codemap`: the alias is the name) is shown that way, not as the
  // program that runs it (`python --postmortem …` for what the learner typed as `debug --postmortem …`).
  if (c.aliases?.includes(c.name)) return c.name;
  return c.program ? [c.program, ...(c.match_args ?? [])].join(" ") : `${binary} ${c.name}`;
}

/** `capabilities`: this computer as the app measured it, its device tier, and each feature with why it is off. */
export function capabilitiesReport(c: CapabilitiesManifest): string[] {
  const d = c.device;
  const machine = d
    ? `${d.ram_gb} GB memory, ${d.cpu_cores} cores, ${d.vram_gb > 0 ? `${d.vram_gb} GB ${d.unified ? "shared graphics memory" : "graphics memory"}` : "no graphics chip the mentor can use"}`
    : "not measured (the browser preview has no backend)";
  const reason = (id: string) => c.capabilities?.find((x) => x.id === id || x.id === `cap.${id}`)?.reason;
  return [
    `This computer: ${machine}.`,
    `Device tier: ${c.tier ?? "unknown"}${c.tier === "floor" ? " (no local model runs here)" : ""}.`,
    "",
    "On:",
    ...c.enabled.map((id) => `  ${id}`),
    "",
    "Off:",
    ...c.locked.map((id) => `  ${id}${reason(id) ? `: ${reason(id)}` : ""}`),
  ];
}

export function commandUsage(
  binary: string | undefined,
  c: { name: string; program?: string; match_args?: string[]; passthrough_args?: boolean; bare_argv?: string[] },
): string[] {
  if (!c.program) return [`  ${binary} ${c.name}`];
  const typed = typedCommand(binary, c);
  const lines = [`  ${typed}${c.passthrough_args ? " [ARGS]" : ""}`];
  if (c.bare_argv) lines.push(`  ${c.program}  - on its own: the interactive interpreter (exit() or Ctrl+D to leave)`);
  return lines;
}

/**
 * What the terminal says to `python -c "…"`. Code typed on the command line has no place in Journeyman: a line to
 * try belongs in the interactive interpreter, and anything longer in a file the learner can read back and change.
 * Applies to a pack's interpreter command (a program with an interactive form), whatever the program is called.
 */
export function inlineCodeRedirect(
  typed: string,
  spec: { program?: string; match_args?: string[]; bare_argv?: string[] },
  args: readonly string[],
): string[] | null {
  if (!spec.program || spec.match_args?.length || !spec.bare_argv || args[0] !== "-c") return null;
  return [
    `\`${typed} -c\` is not used in Journeyman.`,
    `To try a line of code, type \`${typed}\` on its own to open the interactive interpreter.`,
    `To run more than a line, save it in a file and type \`${typed} yourfile.py\`.`,
  ];
}

/** What `portfolio` says outside a QA build. */
export const PORTFOLIO_UNAVAILABLE =
  "portfolio is not available in this build: your workspace holds only the work you write (QA builds keep it for testing the course)";

// ------------------------------------------------- toolchain execution
export async function executeToolchainCommand(
  ctx: TerminalRunnerContext,
  sub: string,
  args: string[],
  rawCmd: string,
  currentPrompt: string,
  currentCwd: string,
  redirect: ReturnType<typeof parseRedirection>["redirect"],
  redirectPathRes: ReturnType<typeof resolvePathFrontend> | null,
  learnerEnv?: Record<string, string>,
): Promise<{ success: boolean; newCwd: string }> {
  const {
    toolchain,
    isTauri,
    setTerminalLines,
    stderrStateRef,
    stderrProcessedCountRef,
    setPausedCheckpoint,
    runningRef,
    setRunning,
    beforeToolchainRun,
    appendStream,
    onCargoOutcome,
    interactiveExitResolverRef,
    onWorkspaceChange,
    refreshFiles,
  } = ctx;

  if (sub === "doc" && args.includes("--open")) {
    setTerminalLines((prev) => [
      ...prev,
      `${currentPrompt} ${rawCmd.trim()}`,
      "`cargo doc --open` cannot open a browser from the sandbox.",
      "",
    ]);
    return { success: false, newCwd: currentCwd };
  }
  // `run` is interactive only when not redirected: the program may wait for typed input.
  // `debug` (the Python pack's own debugger) too: it waits on the panel's commands the same way.
  if (isTauri && (sub === "run" || (sub === "debug" && toolchain?.debugger === "jmdebug/1")) && !redirect) {
    setTerminalLines((prev) => [...prev, `${currentPrompt} ${rawCmd.trim()}`]);
    stderrStateRef.current = { lines: [], open: false };
    stderrProcessedCountRef.current = 0;
    setPausedCheckpoint(null);
    runningRef.current = { sub, args };
    setRunning({ sub, args });
    const exited = expectProgramExit(ctx, currentCwd);
    try {
      const notes = await (beforeToolchainRun ? beforeToolchainRun(sub, args, currentCwd) : Promise.resolve([])).catch(
        (err) => [`warning: could not prepare lesson files: ${err}`],
      );
      if (notes.length > 0) setTerminalLines((prev) => [...prev, ...notes]);
      const start = await invoke<InteractiveStart>("run_interactive", {
        toolchain: toolchain?.run ? toolchain : null,
        command: sub,
        args,
        learnerEnv,
        workingDir: currentCwd || null,
        runId: ctx.runId ?? null,
      });
      const p = start.prepare;
      if (p?.stderr) appendStream(p.stderr.endsWith("\n") ? p.stderr : `${p.stderr}\n`);
      // The compile failed: that output is the whole answer, and a failed run is observed.
      if (!start.started) {
        interactiveExitResolverRef.current = null;
        runningRef.current = null;
        setRunning(null);
        if (p?.stdout) setTerminalLines((prev) => [...prev, p.stdout]);
        setTerminalLines((prev) => [...prev, ""]);
        onCargoOutcome(sub, args, false, p?.stdout, p?.stderr);
        return { success: false, newCwd: currentCwd };
      }
      return await exited;
    } catch (err) {
      interactiveExitResolverRef.current = null;
      runningRef.current = null;
      setRunning(null);
      setTerminalLines((prev) => [...prev, `error: ${err}`, ""]);
      return { success: false, newCwd: currentCwd };
    }
  }
  // Real toolchain execution in the Tauri environment. The accepted grammar is the active
  // toolchain's declared commands (rust: `cargo check|build|run|test|add`) — the frontend list is
  // UX; the Rust side re-validates against the same declaration. A pack that declares its own
  // toolchain (`run` present) runs through the generic `run_toolchain` bridge with its spec; a
  // declaration without `run` still reaches the built-in Rust runner (`run_cargo_command`), the last
  // Rust default on this path. Every shipped pack declares `run`.
  if (isTauri) {
    // Set once the quiet-run notice has echoed the command, so the finished output does not echo it again.
    let echoed = false;
    const echo = (): string[] => (echoed ? [] : [`${currentPrompt} ${rawCmd.trim()}`]);
    try {
      const notes = await (beforeToolchainRun ? beforeToolchainRun(sub, args, currentCwd) : Promise.resolve([])).catch(
        (err) => [`warning: could not prepare lesson files: ${err}`],
      );
      const runId = ctx.runId ?? null;
      // A batch run's output arrives whole, at the end. After a few quiet seconds, say it is still going.
      const endWait = noticeIfStillRunning(() => {
        echoed = true;
        setTerminalLines((prev) => [...prev, `${currentPrompt} ${rawCmd.trim()}`, STILL_RUNNING_LINE]);
      });
      let res: ToolOutput;
      try {
        res = toolchain?.run
          ? await invoke<ToolOutput>("run_toolchain", {
              toolchain,
              command: sub,
              args,
              learnerEnv,
              workingDir: currentCwd || null,
              runId,
            })
          : await invoke<ToolOutput>("run_cargo_command", {
              subcommand: sub,
              args,
              learnerEnv,
              workingDir: currentCwd || null,
              runId,
            });
      } finally {
        endWait();
      }

      // Stopped by the learner (Ctrl+C or Stop reach a batch run by the tab's id): show what it printed and that it
      // was stopped. It is neither a pass nor a failure, so nothing is observed (a failing test routes the lesson to
      // its error-reading step).
      if (res.stopped) {
        const printed = [res.stderr, res.stdout].filter((t) => t && t.trim()).map((t) => t.trimEnd());
        setTerminalLines((prev) => [...prev, ...echo(), ...notes, ...printed, "[stopped]", ""]);
        return { success: false, newCwd: currentCwd };
      }

      const outLines: string[] = [...notes];
      const formatNonInteractiveOutput = (text: string | undefined): string => {
        if (!text || toolchain?.checkpoints !== "jm-checkpoint/1") return text || "";
        return text
          .split(/\r?\n/)
          .map((line) => {
            const cp = parseCheckpoint(line);
            return cp ? formatNonInteractiveCheckpoint(cp) : line;
          })
          .join("\n");
      };

      if (redirect && redirectPathRes?.valid) {
        const op = redirect.append ? "append_workspace_file" : "write_workspace_file";
        await invoke(op, { relativePath: redirectPathRes.path, content: res.stdout ?? "" });
        const stderrOut = formatNonInteractiveOutput(res.stderr);
        if (stderrOut) outLines.push(stderrOut);
        setTerminalLines((prev) => [...prev, ...echo(), ...outLines, ""]);
        onCargoOutcome(sub, args, res.success, res.stdout, res.stderr);
        onWorkspaceChange?.();
        return { success: res.success, newCwd: currentCwd };
      }

      // stderr FIRST: cargo writes its compile chatter (Compiling/Finished/Running) to
      // stderr and the program's output to stdout, and that is the order a real terminal
      // shows them in. Printing stdout first showed the learner their program's output
      // followed by "Compiling…", a sequence no real environment produces.
      const stderrOut = formatNonInteractiveOutput(res.stderr);
      const stdoutOut = formatNonInteractiveOutput(res.stdout);
      if (stderrOut) outLines.push(stderrOut);
      if (stdoutOut) outLines.push(stdoutOut);
      if (outLines.length === 0) outLines.push(`Process completed with exit code ${res.code}`);
      setTerminalLines((prev) => [...prev, ...echo(), ...outLines, ""]);
      if (sub === "new" && res.success) refreshFiles();
      // Success and failure are BOTH observations — a failing check is what routes the
      // lesson into its error-reading step. A bridge error (the .catch below) is neither:
      // cargo never ran, so there is no outcome to report.
      onCargoOutcome(sub, args, res.success, res.stdout, res.stderr);
      return { success: res.success, newCwd: currentCwd };
    } catch (err) {
      setTerminalLines((prev) => [...prev, ...echo(), `error: ${err}`, ""]);
      return { success: false, newCwd: currentCwd };
    }
  }
  return { success: false, newCwd: currentCwd };
}

export function executeFallbackCommand(
  ctx: TerminalRunnerContext,
  cmd: string,
  mainCommand: string,
  _parts: string[],
  currentPrompt: string,
  currentCwd: string,
  installedTools: string[],
): { success: boolean; newCwd: string } {
  const { toolchain, capabilities, codeBuffers, activeFile, runCompileCheck, portfolioCommand, setTerminalLines } = ctx;
  const replyLines: string[] = [`${currentPrompt} ${cmd}`];
  const currentFileCode = codeBuffers[activeFile] || "";
  const mainFileCode = codeBuffers["src/main.rs"] || "";
  const testFileCode = codeBuffers["tests/integration.rs"] || "";

  if (mainCommand === "help") {
    const commonCommands = [
      "  pwd             - Print current working directory",
      "  ls [path]       - List directory contents",
      "  cd [path]       - Change current working directory",
      "  mkdir [-p] path - Create directory",
      "  touch path      - Create or update timestamp of file",
      "  cat path        - Display file contents",
      "  head [-n N] path - Show the first N lines of a file (default 10)",
      "  tail [-n N] path - Show the last N lines of a file (default 10)",
      "  mv from to      - Move or rename file/directory",
      "  rm [-r] path    - Remove or archive file/directory",
      "  serve           - Run your server sandboxed; browse it at 127.0.0.1:7878",
      ...(toolchain?.kind === "rust"
        ? ["  serve -p PKG --port N - Serve one package of a multi-crate workspace (ports 7870-7899)"]
        : []),
      "  serve status    - List the servers that are running",
      "  serve stop [N]  - Stop one server (or all) and show its output",
      ...(portfolioCommand
        ? [
            "  portfolio checkpoints  - List the catch-up checkpoints for this pack",
            "  portfolio adopt ID     - Adopt a checkpoint (your files are archived first)",
          ]
        : []),
      "  capabilities    - Show what this computer can run, and why",
      "  clear           - Clear terminal scrollback",
      "  help            - Print this guide",
    ];
    const toolchainCmdLines =
      toolchain?.kind === "rust"
        ? [
            "  cargo check     - Type-check the workspace without producing a binary",
            "  cargo build     - Compile the workspace",
            "  cargo run       - Build and execute the workspace",
            "  cargo test      - Run the workspace's tests",
            "  cargo add X@V   - Add a dependency (resolved from the bundled sources)",
            "  cargo new PKG   - Create a new Cargo package",
            "  rustc FILE      - Compile a standalone Rust source file",
          ]
        : (toolchain?.commands ?? []).flatMap((c) => commandUsage(toolchain?.binary, c));
    const installedToolLines =
      installedTools.length > 0 ? ["Installed tools:", ...installedTools.map((t) => `  ${t}`)] : [];
    replyLines.push(
      "Journeyman Local-First Interactive Terminal",
      TERMINAL_PURPOSE_MSG,
      "Available commands:",
      ...toolchainCmdLines,
      ...commonCommands,
      ...installedToolLines,
    );
    setTerminalLines((prev) => [...prev, ...replyLines, ""]);
    return { success: true, newCwd: currentCwd };
  } else if (toolchain?.kind === "rust" && cmd === "cargo check") {
    const result = runCompileCheck(currentFileCode, activeFile);
    replyLines.push(result.output);
    setTerminalLines((prev) => [...prev, ...replyLines, ""]);
    return { success: result.success, newCwd: currentCwd };
  } else if (toolchain?.kind === "rust" && cmd === "cargo run") {
    const checkResult = runCompileCheck(mainFileCode, "src/main.rs");
    replyLines.push(checkResult.output);
    if (checkResult.success) {
      replyLines.push("    Running `target/debug/journeyman_project`");
      // Dynamic printing of println!("...") expressions found in code
      const printRegex = /println!\s*\(\s*"([^"]*)"\s*\)/g;
      let match;
      let printed = false;
      while ((match = printRegex.exec(mainFileCode)) !== null) {
        replyLines.push(match[1]);
        printed = true;
      }
      if (!printed) replyLines.push("[Process completed with no console stdout]");
    }
    setTerminalLines((prev) => [...prev, ...replyLines, ""]);
    return { success: checkResult.success, newCwd: currentCwd };
  } else if (toolchain?.kind === "rust" && cmd === "cargo test") {
    const checkResult = runCompileCheck(testFileCode, "tests/integration.rs");
    replyLines.push(checkResult.output);
    if (checkResult.success) {
      replyLines.push(
        "running 1 test",
        "test test_addition ... ok",
        "",
        "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out",
      );
    }
    setTerminalLines((prev) => [...prev, ...replyLines, ""]);
    return { success: checkResult.success, newCwd: currentCwd };
    // Real in the shell (see the Tauri branch above); the browser preview has no toolchain.
  } else if (toolchain?.kind === "rust" && (mainCommand === "cargo" || mainCommand === "rustc")) {
    replyLines.push(`${mainCommand} needs the desktop shell — the browser preview has no toolchain.`);
    setTerminalLines((prev) => [...prev, ...replyLines, ""]);
    return { success: false, newCwd: currentCwd };
  } else if (cmd === "capabilities") {
    replyLines.push(...capabilitiesReport(capabilities));
    setTerminalLines((prev) => [...prev, ...replyLines, ""]);
    return { success: true, newCwd: currentCwd };
  } else {
    replyLines.push(`command not found: ${mainCommand}. ${TERMINAL_PURPOSE_MSG}`);
    setTerminalLines((prev) => [...prev, ...replyLines, ""]);
    return { success: false, newCwd: currentCwd };
  }
}

export async function executeSingleCommand(
  ctx: TerminalRunnerContext,
  rawCmd: string,
  currentCwd: string,
): Promise<{ success: boolean; newCwd: string }> {
  const { toolchain, macReadiness, isTauri, setTerminalLines, setCwd, refreshFiles, onStartDebug } = ctx;
  const toolchainBinary = toolchain?.binary;
  const currentPrompt = formatPrompt(currentCwd);
  const envParsed = parseAndValidateLearnerEnv(rawCmd, toolchain?.run?.learner_env);
  if (!envParsed.valid) {
    setTerminalLines((prev) => [
      ...prev,
      `${currentPrompt} ${rawCmd}`,
      envParsed.error ?? "Invalid environment variable",
      "",
    ]);
    return { success: false, newCwd: currentCwd };
  }
  const learnerEnv = Object.keys(envParsed.env).length > 0 ? envParsed.env : undefined;
  const { baseCmd, redirect } = parseRedirection(envParsed.command);
  if (!baseCmd) return { success: true, newCwd: currentCwd };

  if (hasHeredoc(rawCmd) || hasHeredoc(baseCmd)) {
    setTerminalLines((prev) => [...prev, `${currentPrompt} ${rawCmd.trim()}`, HEREDOC_UNSUPPORTED_MSG, ""]);
    return { success: false, newCwd: currentCwd };
  }

  const redirectPathRes = redirect ? resolvePathFrontend(currentCwd, redirect.targetFile) : null;
  if (redirectPathRes && !redirectPathRes.valid) {
    setTerminalLines((prev) => [
      ...prev,
      `${currentPrompt} ${rawCmd.trim()}`,
      redirectPathRes.error || OUTSIDE_WORKSPACE_MSG,
      "",
    ]);
    return { success: false, newCwd: currentCwd };
  }

  const cmd = baseCmd;
  const parts = cmd.split(" ").filter(Boolean);
  const mainCommand = parts[0];

  if (cmd === "clear") {
    setTerminalLines([]);
    return { success: true, newCwd: currentCwd };
  }

  if (mainCommand === "echo") {
    setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, ECHO_UNSUPPORTED_MSG, ""]);
    return { success: false, newCwd: currentCwd };
  }

  // The Python pack's `debug` is a command of its own toolchain (jmdebug, inside the program): it runs below like any.
  if (mainCommand === "debug" && toolchain?.debugger !== "jmdebug/1") {
    setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`]);
    let pkg: string | undefined;
    let binName: string | undefined;
    for (let i = 1; i < parts.length; i++) {
      if (parts[i] === "-p" && i + 1 < parts.length) {
        pkg = parts[i + 1];
        i++;
      } else if (parts[i] === "--bin" && i + 1 < parts.length) {
        binName = parts[i + 1];
        i++;
      }
    }
    if (onStartDebug) {
      onStartDebug(pkg, binName);
    } else {
      setTerminalLines((prev) => [...prev, "error: Debugger is not available for this toolchain or device.", ""]);
    }
    return { success: true, newCwd: currentCwd };
  }

  // ------------------------------------------------- built-in terminal commands
  const builtIns = ["pwd", "ls", "cd", "mkdir", "touch", "cat", "head", "tail", "mv", "rm"];
  if (builtIns.includes(mainCommand)) {
    return executeBuiltInCommand({
      mainCommand,
      parts,
      cmd,
      currentPrompt,
      currentCwd,
      isTauri,
      setCwd,
      setTerminalLines,
      refreshFiles,
    });
  }

  // ------------------------------------------------- running a built program (./<path>)
  if (mainCommand.startsWith("./") || mainCommand.startsWith(".\\")) {
    const targetRel = mainCommand.slice(2);
    const pathRes = resolvePathFrontend(currentCwd, targetRel);
    if (!pathRes.valid) {
      setTerminalLines((prev) => [
        ...prev,
        `${currentPrompt} ${rawCmd.trim()}`,
        pathRes.error || OUTSIDE_WORKSPACE_MSG,
        "",
      ]);
      return { success: false, newCwd: currentCwd };
    }
    if (toolchain?.kind === "rust" && macReadiness && !macReadiness.ready) {
      setTerminalLines((prev) => [
        ...prev,
        `${currentPrompt} ${rawCmd.trim()}`,
        macReadiness.missing_reason || "Command Line Tools missing",
        "",
      ]);
      return { success: false, newCwd: currentCwd };
    }
    if (!isTauri) {
      setTerminalLines((prev) => [
        ...prev,
        `${currentPrompt} ${rawCmd.trim()}`,
        "./<path> execution needs the desktop shell.",
        "",
      ]);
      return { success: false, newCwd: currentCwd };
    }
    return executeExecutableDirect(
      ctx,
      mainCommand,
      parts,
      targetRel,
      currentPrompt,
      rawCmd,
      currentCwd,
      redirect,
      redirectPathRes,
    );
  }

  const walkthroughRes = await executeWalkthroughAndSpecial(ctx, cmd, parts, mainCommand, currentPrompt, currentCwd);
  if (walkthroughRes.handled) return walkthroughRes.result;

  let installedTools: string[] = [];
  if (isTauri) {
    try {
      installedTools = (
        await invoke<string[]>("list_workspace_dir", { relativePath: ".journeyman/tools/bin", cwd: "" })
      ).map((f) => f.replace(/\.exe$/, ""));
    } catch {
      installedTools = [];
    }
  }

  // No toolchain, no compile grammar: `cargo` is then an unknown command like any other.
  const isBinaryCall = !!toolchain && mainCommand === (toolchainBinary || "cargo");
  const subArg = isBinaryCall ? parts[1] : undefined;

  const matched = matchToolchainCommand(toolchain?.commands ?? [], toolchainBinary, parts);
  let matchingCmdSpec: ToolchainCommand | undefined = matched?.spec;

  let isInstalledCargoSub = false;
  if (isBinaryCall && !matchingCmdSpec && subArg && installedTools.includes(`cargo-${subArg}`)) {
    matchingCmdSpec = { name: subArg, argv: [subArg], passthrough_args: true, events: {} };
    isInstalledCargoSub = true;
  }

  if (isBinaryCall && !matchingCmdSpec && !isInstalledCargoSub) {
    const sub = parts[1];
    const availableList = (toolchain?.commands ?? []).map((c: ToolchainCommand) => c.name).join(", ");
    const msg = !sub
      ? `\`cargo\` requires a subcommand. Available subcommands: ${availableList}.`
      : `\`cargo ${sub}\` is not available in Journeyman. Available subcommands: ${availableList}.`;
    setTerminalLines((prev) => [...prev, `${currentPrompt} ${cmd}`, msg, ""]);
    return { success: false, newCwd: currentCwd };
  }

  if (!isBinaryCall && !matchingCmdSpec && isTauri && installedTools.includes(mainCommand)) {
    return executeExecutableDirect(
      ctx,
      mainCommand,
      parts,
      `.journeyman/tools/bin/${mainCommand}`,
      currentPrompt,
      rawCmd,
      currentCwd,
      redirect,
      redirectPathRes,
    );
  }

  const redirectLines = matched ? inlineCodeRedirect(mainCommand, matched.spec, matched.args) : null;
  if (redirectLines) {
    setTerminalLines((prev) => [...prev, `${currentPrompt} ${rawCmd.trim()}`, ...redirectLines, ""]);
    return { success: false, newCwd: currentCwd };
  }

  if (matchingCmdSpec) {
    if (toolchain?.kind === "rust" && macReadiness && !macReadiness.ready) {
      setTerminalLines((prev) => [
        ...prev,
        `${currentPrompt} ${rawCmd.trim()}`,
        macReadiness.missing_reason || "Command Line Tools missing",
        "",
      ]);
      return { success: false, newCwd: currentCwd };
    }
    // An installed `cargo-<name>` subcommand has no declaration; it runs by name with what follows.
    const sub = matched ? matched.spec.name : (parts[1] ?? matchingCmdSpec.name);
    const args = matched ? matched.args : parts.slice(2);
    return executeToolchainCommand(
      ctx,
      sub,
      args,
      rawCmd,
      currentPrompt,
      currentCwd,
      redirect,
      redirectPathRes,
      learnerEnv,
    );
  }

  return executeFallbackCommand(ctx, cmd, mainCommand, parts, currentPrompt, currentCwd, installedTools);
}
