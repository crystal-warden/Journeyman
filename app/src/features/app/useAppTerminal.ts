import { typedCommand } from "../terminal/terminalRunner";
import { hasCodeMap } from "../codemap/codemap";
import { afterRun, frameSymbol, useMapFindings, worthFollowingUp } from "../codemap/diagnostics";
import { postmortemCommand, usePostmortem } from "../debugger/postmortem";
import { testSummary } from "../terminal/pythonOutput";
import { toWorkspaceFile } from "../codemap/pdb";
import { useLastRun, useRunChecking } from "../now/lastRun";
import { useFailMarker } from "../editor/failMarker";
import { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { useQaBuild } from "../../hooks/useQaBuild";
import { noteActiveDay } from "../../utils/activeDays";
import {
  describeRollback,
  isFullTestRun,
  packOwnedPaths,
  rollbackLabel,
  testRunPassed,
  type RollbackReport,
  type WorkingVersion,
} from "../../portfolio/rollback";
import { useTerminal } from "../terminal/useTerminal";
import { deliverOutcomeToLesson, deliverAll, type LessonStart } from "../../flows/observedEvents";
import {
  describeReport,
  fetchPortfolioFiles,
  gatePaths,
  lessonEntries,
  retiredPaths,
  type MaterializeReport,
  type PortfolioEntry,
} from "../../portfolio/portfolio";
import { type ErrorTranslation as ErrorTranslationT } from "../../content/errorTranslation";
import { recordedOutcome, stuckCards } from "../help/stuckCards";
import { parseDiagnostics, type Diagnostic } from "../../content/diagnostics";
import { storeSnapshot } from "../../ledger/snapshot";
import { packQualifiedChapterId, type LoadedPack } from "../../content/packLoader";
import { useUiStore } from "../../store/uiStore";
import { invoke } from "@tauri-apps/api/core";
import type { ToolchainManifest, ToolchainCommand } from "../../flows/toolchain";
import type { CapabilitiesManifest } from "../../hooks/useCapabilities";
import type { Chapter, LedgerWorkKind } from "../../types";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

const isNotFile = (path: string) => !path || path.endsWith("/") || path.includes("more files not shown");

export function useAppTerminal({
  capabilities,
  toolchain,
  pack,
  currentChapter,
  activeFile,
  guidedFlow,
  studySession,
  refreshWorkspaceFiles,
  saveActiveFile,
  saveDirtyFiles,
  openFile,
  handleStartDebug,
  workspaceReadyFor,
  onAdopted,
  workingLessonId,
  onFollowStop,
  lessonStart,
}: {
  capabilities: CapabilitiesManifest;
  toolchain: ToolchainManifest | null;
  pack: LoadedPack | null;
  currentChapter?: Chapter;
  activeFile: string;
  guidedFlow: { emit: (event: string) => Promise<string | null> };
  studySession: {
    record: (entry: { kind: LedgerWorkKind; detail?: string; artifactHash?: string; chapterId?: string }) => void;
  };
  refreshWorkspaceFiles: () => Promise<void>;
  saveActiveFile: () => Promise<void>;
  /** Writes every buffer with unsaved edits, not only the active one. */
  saveDirtyFiles?: () => Promise<void>;
  openFile: (path: string) => void;
  /** After `portfolio adopt`: the checkpoint adopted, so the app can move the learner to the lesson after it. */
  onAdopted?: (checkpointId: string) => void;
  /** The lesson whose files the workspace holds (src/portfolio/workingLesson.ts), not the page on screen. */
  workingLessonId?: string;
  /** Whether the lesson the panel shows has started (its files delivered), and its name. Absent means started. */
  lessonStart?: LessonStart;
  /** pdb stopped in a function of the learner's code: the dotted name the code map knows it by. */
  onFollowStop?: (symbol: string) => void;
  /** The pack whose workspace is ready; lesson files are written only into the active pack's workspace. */
  workspaceReadyFor: string | null;
  handleStartDebug: (pkg?: string, binName?: string) => Promise<void>;
}) {
  /** Plain-language explanations for the last failed compile's errors (the error-translator seam). */
  const [errorHelp, setErrorHelp] = useState<ErrorTranslationT[]>([]);
  // Read when a run ends, which may be after the learner has opened the lesson's page.
  const lessonStartRef = useRef(lessonStart);
  useEffect(() => {
    lessonStartRef.current = lessonStart;
  });
  /** Structured compiler/panic diagnostics for the editor. */
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  /** Location to reveal in the active editor. */
  const [revealTarget, setRevealTarget] = useState<{
    file: string;
    line: number;
    column: number;
    id: number;
  } | null>(null);

  const handleSelectLocation = useCallback(
    (file: string, line: number, column: number) => {
      openFile(file);
      setRevealTarget({ file, line, column, id: Date.now() });
    },
    [openFile],
  );

  const recordWork = (kind: LedgerWorkKind, detail?: string) => {
    // The day counts toward the Library's weekly rhythm, kept on this device only.
    noteActiveDay();
    studySession.record({
      kind,
      detail,
      chapterId: packQualifiedChapterId(pack, currentChapter?.id),
    });
  };

  const entryEvent = toolchain?.entry_event;

  const handleCompileCheckBtn = () => {
    // The compile runs immediately; the flow bookkeeping settles when the kernel answers. The
    // entry-file signal and the check command both come from the active toolchain (rust:
    // main_rs_opened + `cargo check`).
    if (entryEvent) {
      void guidedFlow.emit(entryEvent).then((advanced) => {
        if (advanced) recordWork("flow_step", advanced);
      });
    }
    const check = (toolchain?.commands ?? []).find((c: ToolchainCommand) => c.name === "check");
    // Typed the way the learner would type it, on the active file when the command takes arguments: the button
    // once typed `python check`, which ran a file named "check" (2026-10-13).
    if (toolchain?.binary && check) {
      // A cargo-style command (no program of its own) checks the whole package and takes no file.
      const ext = (f?: string) => f?.slice(f.lastIndexOf("."));
      const target = activeFile && ext(activeFile) === ext(toolchain.entry_file) ? activeFile : toolchain.entry_file;
      const file = check.program && check.passthrough_args && target ? ` ${target}` : "";
      terminal.executeTerminalCommand(`${typedCommand(toolchain.binary, check)}${file}`);
    }
  };

  // "Commit to Record": a workspace snapshot enters the practice ledger, chained like every other
  // entry. The design line that keeps it honest is the ledger's existing rule — it records what
  // the APP verified, not what the learner claims — so the verification result lives INSIDE the
  // hashed entry: a real `cargo check` outcome in the shell, and an explicit "unverified" where
  // no real compiler exists (the browser's string-matching simulation is not verification).
  // The chain proves "at time T this exact code existed and compiled", which git alone cannot.
  const commitWorkspace = async (message: string): Promise<{ manifestHash: string; compile: string }> => {
    // Every learner-visible workspace file enters the manifest — a commit of a multi-file
    // project that silently dropped files would be a partial claim wearing a whole one's hash.
    const files: Record<string, string> = {};
    if (isTauri) {
      const listed = await invoke<string[]>("list_workspace_files");
      for (const path of listed) {
        if (isNotFile(path)) continue;
        try {
          // Disk is what the sandbox compiles — the authoritative bytes.
          files[path] = await invoke<string>("read_workspace_file", {
            relativePath: path,
          });
          // A file that vanished mid-commit simply isn't part of the snapshot.
        } catch {
          /* vanish ignore */
        }
      }
    } else {
      for (const path of useUiStore.getState().workspaceFiles) {
        if (isNotFile(path)) continue;
        files[path] = useUiStore.getState().codeBuffers[path] ?? "";
      }
    }
    let compile: "ok" | "failed" | "unverified" = "unverified";
    if (isTauri && toolchain?.kind === "rust") {
      try {
        const res = await invoke<{ success: boolean }>("run_cargo_command", {
          subcommand: "check",
        });
        compile = res.success ? "ok" : "failed";
        // cargo never ran — the commit stays visibly unverified rather than guessed.
      } catch {
        /* cargo never ran */
      }
    }
    const manifestHash = await storeSnapshot(files);
    // Directly through the session, not recordWork: a commit carries an artifactHash.
    studySession.record({
      kind: "workspace_commit",
      artifactHash: manifestHash,
      detail: JSON.stringify({ message, files: Object.keys(files), compile }),
      chapterId: packQualifiedChapterId(pack, currentChapter?.id),
    });
    return { manifestHash, compile };
  };

  const runCompileCheck = (fileName: string): { success: boolean; output: string } => {
    // A string-matching SIMULATION for the browser dev build — it records nothing. Only the real
    // toolchain's verdict enters the practice ledger (see onCargoOutcome above); a fake that
    // writes compile evidence is a fake wearing the record's clothes.
    const editorBuffer =
      useUiStore.getState().codeBuffers[fileName] || useUiStore.getState().codeBuffers["src/main.rs"] || "";
    let output = "";
    let success = true;
    if (!editorBuffer.includes("fn main")) {
      success = false;
      output += `error: requires a main function in \`${fileName}\`\n\n`;
    }
    if (success) {
      output = `   Compiling journeyman_project v0.1.0 (/home/learner/project)
    Finished dev [unoptimized + debuginfo] target(s) in 0.38s\n`;
    } else {
      output += `error: could not compile \`journeyman_project\` due to previous errors\n`;
    }
    return { success, output };
  };

  // Lesson-delivered files (src/portfolio/portfolio.ts): what the working lesson brings into the
  // workspace, written through the backend, which validates paths, verifies digests, and applies the
  // mode, and removes the pack's tests the lesson does not run. Returns the lines worth telling the
  // learner (what was added, restored, archived, or removed). The working lesson, not the one on screen:
  // reading ahead or back never changes the workspace.
  const portfolio = pack?.portfolio ?? null;
  const lessonId = workingLessonId;
  const applyPortfolioFiles = useCallback(
    async (entries: PortfolioEntry[], archiveLabel: string | null, retire: string[] = []): Promise<string[]> => {
      if (!isTauri || !pack || (entries.length === 0 && retire.length === 0)) return [];
      const files = await fetchPortfolioFiles(pack.baseUrl, entries);
      const report = await invoke<MaterializeReport>("materialize_files", { files, archiveLabel, retire });
      const lines = describeReport(report);
      if (lines.length > 0) await refreshWorkspaceFiles();
      return lines;
    },
    [pack, refreshWorkspaceFiles],
  );
  const lessonGatePaths = useMemo(() => gatePaths(portfolio, lessonId), [portfolio, lessonId]);

  // Gate files go back to exactly what the lesson delivered before every test run, so the run that
  // completes a lesson always runs the lesson's own acceptance tests.
  // Every command first writes the active file, so a run started inside the auto-save's half second
  // compiles what is on screen, not the version before the last keystrokes.
  // A full test run also copies the learner's own files aside (src/portfolio/rollback.ts); if it passes, the copy is
  // the lesson's working version, which the "Stuck?" panel can put back.
  const packOwned = useMemo(() => packOwnedPaths(portfolio), [portfolio]);
  const stagedRun = useRef<{ token: string; lesson: string; args: string } | null>(null);
  const beforeToolchainRun = async (command: string, args: string[] = [], cwd?: string): Promise<string[]> => {
    // The last failure's mark goes as the next run starts: this run says where it stands now.
    useFailMarker.getState().clear();
    if (command === "test") useRunChecking.getState().start();
    await saveActiveFile();
    await saveDirtyFiles?.();
    const notes =
      portfolio && command === "test"
        ? await applyPortfolioFiles(
            lessonEntries(portfolio, lessonId, ["gate"]),
            null,
            retiredPaths(portfolio, lessonId),
          )
        : [];
    stagedRun.current = null;
    if (isTauri && lessonId && isFullTestRun(command, args, cwd)) {
      const lesson = lessonId;
      await invoke<string>("rollback_stage", { exclude: packOwned })
        .then((token) => {
          stagedRun.current = { token, lesson, args: args.join(" ") };
        })
        .catch((err) => console.warn("[rollback] the working version was not copied:", err));
    }
    return notes;
  };

  // The learner's most recent working version, for the "Stuck?" panel; null before any full test run has passed.
  // Held with the pack whose workspace it was read from, so another pack's never shows.
  const packId = pack?.manifest.id ?? null;
  const [working, setWorking] = useState<{ packId: string | null; version: WorkingVersion | null }>({
    packId: null,
    version: null,
  });
  const workingVersion = working.packId !== null && working.packId === packId ? working.version : null;
  const refreshWorkingVersion = useCallback(() => {
    if (!isTauri) return;
    const forPack = packId;
    void invoke<WorkingVersion | null>("rollback_latest")
      .then((version) => setWorking({ packId: forPack, version }))
      .catch(() => setWorking({ packId: forPack, version: null }));
  }, [packId, setWorking]);
  const settleStagedRun = (sub: string, args: string[], passed: boolean) => {
    const staged = stagedRun.current;
    if (sub !== "test" || !staged || staged.args !== args.join(" ")) return;
    stagedRun.current = null;
    if (passed) {
      void invoke<boolean>("rollback_commit", { token: staged.token, lesson: staged.lesson })
        .then(refreshWorkingVersion)
        .catch((err) => console.warn("[rollback] the working version was not kept:", err));
    } else {
      void invoke("rollback_discard", { token: staged.token }).catch(() => undefined);
    }
  };

  // Roll the learner's files back to their last working version: unsaved edits are written first, so they are
  // archived with the rest; every file the rollback replaces, and every file added since, goes to
  // `archive/rollback-<stamp>/`; the pack's tests are not touched. Then the working lesson's files are put in place
  // again (gates as delivered, starters only where absent). Not a practice-record event and no flow event: the
  // learner gets back what they wrote, nothing more.
  const rollBack = async (): Promise<{ report: RollbackReport; archive: string } | null> => {
    if (!isTauri || !workingVersion) return null;
    await saveActiveFile();
    await saveDirtyFiles?.();
    const label = rollbackLabel(stampNow());
    const report = await invoke<RollbackReport>("rollback_restore", {
      lesson: workingVersion.lesson,
      archiveLabel: label,
      exclude: packOwned,
    });
    const lessonLines = portfolio
      ? await applyPortfolioFiles(
          lessonEntries(portfolio, lessonId, ["gate", "starter"]),
          null,
          retiredPaths(portfolio, lessonId),
        )
      : [];
    await refreshWorkspaceFiles();
    const lines = describeRollback(report);
    terminal.setTerminalLines((prev) => [
      ...prev,
      lines.length > 0
        ? "rolled back to your last working version"
        : "your files already match your last working version",
      ...lines,
      ...lessonLines,
      "",
    ]);
    return { report, archive: `archive/${label}/` };
  };

  // The terminal's checkpoint commands hand over the course's reference code, so they exist in QA builds only.
  const qa = useQaBuild();
  const portfolioCommand = async (args: string[]): Promise<string[]> => {
    if (!portfolio) return ["this pack has no portfolio"];
    const ids = Object.keys(portfolio.checkpoints);
    if (args[0] === "checkpoints" || args.length === 0) {
      return ids.length === 0
        ? ["no checkpoints in this pack"]
        : ids.map((id) => `${id}  ${portfolio.checkpoints[id].title}`);
    }
    if (args[0] === "adopt" && args[1]) {
      const cp = portfolio.checkpoints[args[1]];
      if (!cp) return [`no checkpoint named ${args[1]}; try \`portfolio checkpoints\``];
      const lines = await applyPortfolioFiles(cp.files, `${args[1]}-${stampNow()}`);
      onAdopted?.(args[1]);
      return [`adopted ${args[1]} (${cp.title})`, ...lines];
    }
    return ["usage: portfolio checkpoints | portfolio adopt <id>"];
  };

  const terminal = useTerminal({
    capabilities,
    toolchain,
    onCargoOutcome: (subcommand, args, success, stdout, stderr) => {
      void refreshWorkspaceFiles();
      if (subcommand === "test") useRunChecking.getState().exited();
      settleStagedRun(subcommand, args, testRunPassed(toolchain, success, { args, stdout, stderr }));
      // A test run ends with one line that says how many ran and which failed (unittest's own closing lines).
      if (subcommand === "test") {
        const summary = testSummary(`${stdout ?? ""}\n${stderr ?? ""}`);
        if (summary) terminal.setTerminalLines((prev) => [...prev, summary, ""]);
      }
      // The REAL toolchain's verdict is the observed work the ledger exists to record. In the app the
      // backend records it itself when the command finishes (src-tauri/src/ledger/observed.rs) and
      // drops this claim; it is kept for the browser preview, which has no backend. `add` edits a
      // manifest — it is not compile evidence.
      if (subcommand !== "add") {
        recordWork(success ? "compile_ok" : "compile_failed", subcommand);
      }
      // The events carry the artifact (the file arg) and the result detail (stdout vs a command's
      // success_pattern), so a lesson advances only when the SPECIFIC required invocation occurred —
      // running an unrelated flow, or a run that exits 0 while stuck, does not complete the step.
      // A lesson that has not started (its page not opened) takes no outcome; the test command says how to start it.
      const lesson = lessonStartRef.current ?? { started: true };
      void (
        toolchain
          ? deliverOutcomeToLesson(guidedFlow.emit, toolchain, subcommand, success, { args, stdout, stderr }, lesson)
          : Promise.resolve({ advanced: [], hint: null })
      )
        .then(({ advanced, hint }) => {
          if (hint) terminal.setTerminalLines((prev) => [...prev, hint, ""]);
          for (const stepId of advanced) recordWork("flow_step", stepId);
          // For the Now card: a run the app saw that did not move the lesson is said so, not silently ignored.
          const spec = (toolchain?.commands ?? []).find((c: ToolchainCommand) => c.name === subcommand);
          const typed = spec ? typedCommand(toolchain?.binary, spec) : `${toolchain?.binary ?? ""} ${subcommand}`;
          // The line of the learner's own code the failure blames, never a gate file: marked in the editor's gutter.
          // Failed or not by the same verdict as the Stuck? cards: a pack's test run can exit 0 and print FAILED.
          const files = useUiStore.getState().workspaceFiles;
          const owned = new Set([...packOwned, ...lessonGatePaths]);
          const outcome = recordedOutcome(toolchain, subcommand, success, { args, stdout, stderr }, files, owned);
          useLastRun.getState().record({
            chapterId: currentChapter?.id ?? null,
            command: [typed, ...args].join(" "),
            advanced,
            ...outcome,
          });
        })
        .finally(() => {
          if (subcommand === "test") useRunChecking.getState().delivered();
        });
      // Compiler-error translation: a failed command's output, matched against the pack's error map, surfaces a
      // plain-language explanation (stderr, and a test run's stdout too: see stuckCards). A clean run clears it.
      setErrorHelp(stuckCards(toolchain, subcommand, success, { args, stdout, stderr }, pack?.errorMap ?? {}));
      // The code map's follow-up, for a pack that ships one: a test run is recorded (a green one too, which later
      // failures are compared against), a traceback explained, a failing test set against what changed since it
      // last passed. A clean run leaves nothing to show.
      // A failed run or test can be run again under the Python debugger's post-mortem, which keeps its values and the
      // lines that ran; the post-mortem run itself leaves the offer and the explanation as they are.
      if (toolchain?.debugger === "jmdebug/1" && subcommand !== "debug" && subcommand !== "codemap") {
        usePostmortem
          .getState()
          .offer(success ? null : postmortemCommand(subcommand, args), currentChapter?.id ?? null);
      }
      if (toolchain && hasCodeMap(toolchain) && subcommand !== "codemap" && subcommand !== "debug") {
        const output = `${stdout ?? ""}\n${stderr ?? ""}`;
        const findings = useMapFindings.getState();
        if (worthFollowingUp(output)) {
          const chapterId = currentChapter?.id ?? null;
          void afterRun(toolchain, output)
            .then((a) => (success ? findings.clear() : findings.set(chapterId, a)))
            .catch(() => findings.clear());
        } else if (success) {
          findings.clear();
        }
      }
      const declaredCmds = (toolchain?.commands ?? []).map((c: ToolchainCommand) => c.name);
      // Structured compiler diagnostics for editor linting
      if (toolchain?.diagnostics_format && declaredCmds.includes(subcommand)) {
        const text = (stderr ?? "") + "\n" + (stdout ?? "");
        const parsed = parseDiagnostics(text, toolchain.diagnostics_format);
        setDiagnostics(parsed);
      } else {
        setDiagnostics([]);
      }
    },
    // Invocation observations from the installation walkthrough — flow events only, no
    // compile-style ledger evidence: typing the command is real, its effect is rehearsed.
    onSetupEvent: (event) => {
      void deliverAll(guidedFlow.emit, [event]).then((advanced: string[]) => {
        for (const stepId of advanced) recordWork("flow_step", stepId);
      });
    },
    runCompileCheck,
    activeFile,
    beforeToolchainRun,
    portfolioCommand: portfolio && qa ? portfolioCommand : undefined,
    onCheckpointPause: (cp) => handleSelectLocation(cp.file, cp.line, 1),
    // pdb stopped in the learner's code: the editor follows; when the Code map tab is open it is asked about the
    // function too (the stop is what happened, the map what the code says).
    onDebuggerStop: (stop) => {
      void (async () => {
        // A file made since the tree last refreshed is not in its list yet: read the list once more before giving up.
        let file = toWorkspaceFile(stop.path, useUiStore.getState().workspaceFiles);
        if (!file && isTauri)
          file = toWorkspaceFile(stop.path, await invoke<string[]>("list_workspace_files").catch(() => []));
        if (!file) return;
        handleSelectLocation(file, stop.line, 1);
        const symbol = frameSymbol({ file, line: stop.line, function: stop.function });
        if (symbol && onFollowStop) onFollowStop(symbol);
      })();
    },
    onStartDebug: handleStartDebug,
  });

  // When a lesson becomes the working one (the previous one completed, or a checkpoint was adopted), bring in
  // its files: gate files (always as delivered) and starter files (only if absent), and remove the tests it
  // does not run. Waits for the pack's workspace to be the active one.
  useEffect(() => {
    if (!isTauri || !packId || workspaceReadyFor !== packId || !portfolio) return;
    const entries = lessonEntries(portfolio, lessonId, ["gate", "starter"]);
    const retire = retiredPaths(portfolio, lessonId);
    // Deferred a tick: the write and the tree refresh are async work, not render-time state.
    Promise.resolve()
      .then(() => applyPortfolioFiles(entries, null, retire))
      .then((lines) => {
        if (lines.length > 0) terminal.setTerminalLines((prev) => [...prev, ...lines, ""]);
      })
      .catch((err) => console.warn("[portfolio] lesson files:", err));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceReadyFor, packId, lessonId, portfolio]);
  // Each pack's workspace keeps its own working versions.
  useEffect(() => {
    if (workspaceReadyFor && workspaceReadyFor === packId) refreshWorkingVersion();
  }, [workspaceReadyFor, packId, refreshWorkingVersion]);

  return {
    errorHelp,
    setErrorHelp,
    diagnostics,
    setDiagnostics,
    revealTarget,
    setRevealTarget,
    handleSelectLocation,
    handleCompileCheckBtn,
    commitWorkspace,
    terminal,
    lessonGatePaths,
    portfolio,
    lessonId,
    applyPortfolioFiles,
    workingVersion,
    rollBack,
  };
}

/** `YYYYMMDD-HHMMSS` in UTC, for archive folder names. */
function stampNow(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
}
